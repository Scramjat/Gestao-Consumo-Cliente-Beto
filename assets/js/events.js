/* =========================================================
   Eventos: a noite (ou o dia) de trabalho do bar
   A primeira tela lista os eventos, separados em Em andamento,
   Agendados, Pendentes (24h depois do início, ou da criação, sem
   encerrar) e Encerrados (último mês, ou os meses do filtro).
   Entrar num evento mostra as comandas dele. Só administradores
   criam, editam, encerram e reabrem; o evento só encerra com todas
   as comandas pagas.
   ========================================================= */

const Events = (() => {
  const $ = (sel) => document.querySelector(sel);
  const esc = Utils.escapeHTML;

  const els = {
    home: $('#eventsView'),
    tabs: $('#tabsView'),
    list: $('#eventList'),
    empty: $('#eventsEmpty'),
    none: $('#eventsNone'),
    noneTitle: $('#eventsNoneTitle'),
    noneText: $('#eventsNoneText'),
    stats: $('#eventStats'),
    counts: {
      running: $('#evCountRunning'), scheduled: $('#evCountScheduled'),
      pending: $('#evCountPending'), closed: $('#evCountClosed')
    },
    closedHint: $('#evClosedHint'),
    archiveForm: $('#eventArchive'),
    archiveFrom: $('#archiveFrom'),
    archiveTo: $('#archiveTo'),
    archiveReset: $('#archiveReset'),
    archiveError: $('#archiveError'),
    emptyText: $('#eventsEmptyText'),
    add: $('#btnAddEvent'),
    emptyAdd: $('#btnEmptyEvent'),
    back: $('#btnBackEvents'),
    barName: $('#eventBarName'),
    barMeta: $('#eventBarMeta'),
    barBadge: $('#eventBarBadge'),
    barTools: $('#eventBarTools'),
    note: $('#eventNote'),
    dialog: $('#eventDialog'),
    form: $('#eventForm'),
    title: $('#eventDialogTitle'),
    name: $('#eventName'),
    date: $('#eventDate'),
    start: $('#eventStart'),
    end: $('#eventEnd'),
    noTime: $('#eventNoTime'),
    times: $('#eventTimes'),
    error: $('#eventError')
  };

  const busy = new Set();
  let editingId = null;
  let newId = null;
  let shown = '';
  let filter = 'running';
  const loading = new Set();       // eventos encerrados com comandas a caminho

  /* ---------- Situação e textos ---------- */
  const PENDING_MS = 24 * 3600 * 1000;

  /** Pendente: 24h depois do início (sem horário, da criação) e ainda não encerrado. */
  function status(ev, now = Date.now()) {
    if (ev.closedAt) return 'closed';
    if (ev.start && now < Date.parse(ev.start)) return 'scheduled';
    if (now - Date.parse(ev.start || ev.createdAt) > PENDING_MS) return 'pending';
    return 'running';
  }

  const BADGES = {
    scheduled: ['Agendado', 'badge--soon'],
    running: ['Em andamento', 'badge--on'],
    pending: ['Pendente', 'badge--late'],
    closed: ['Encerrado', 'badge--done']
  };

  const two = (n) => String(n).padStart(2, '0');
  const hour = (iso) => { const d = new Date(iso); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
  /** "sex., 29/11" ou, com o ano, "sex., 29/11/2026" */
  const day = (iso, year = false) => new Date(iso).toLocaleDateString('pt-BR', {
    weekday: 'short', day: '2-digit', month: '2-digit', ...(year ? { year: 'numeric' } : {})
  });

  /**
   * "sex., 29/11 · 21:00 às 03:00" ou, sem horário, "Sem horário · criado sex., 29/11 às 20:10".
   * Encerrado: com o ano, pois pode ser de outro ano.
   */
  function when(ev) {
    const year = !!ev.closedAt;
    if (!ev.start) return `Sem horário · criado ${day(ev.createdAt, year)} às ${hour(ev.createdAt)}`;
    const crosses = new Date(ev.start).toDateString() !== new Date(ev.end).toDateString();
    return `${day(ev.start, year)} · ${hour(ev.start)} às ${hour(ev.end)}${crosses ? ' (dia seguinte)' : ''}`;
  }

  /** "Encerrado em 29/11/2026 às 03:10" */
  const closedWhen = (ev) => `Encerrado em ${new Date(ev.closedAt).toLocaleDateString('pt-BR')} às ${hour(ev.closedAt)}`;

  /** Quantas comandas o evento tem (o servidor conta, inclusive as dos encerrados antigos). */
  function counts(ev) {
    const tabs = Store.get().clients.filter((c) => c.eventId === ev.id);
    // As comandas que estão na tela são mais novas que a contagem (que só muda com a atualização)
    if (!ev.closedAt && tabs.length) return { total: tabs.length, open: tabs.filter((c) => !c.closedAt).length };
    return { total: ev.total || 0, open: ev.open || 0 };
  }

  const isAdmin = () => Api.isAdmin();

  /** Comandas só abrem num evento em andamento (começou, não passou de 24h, não foi encerrado). */
  function canOpenTabs(ev = Store.currentEvent()) {
    return !!ev && status(ev) === 'running';
  }

  /* ---------- Botões de admin (no card e na barra) ---------- */
  function tools(ev, { inBar = false } = {}) {
    if (!isAdmin()) return '';
    const s = status(ev);
    const { open, total } = counts(ev);
    if (s === 'closed') {
      return `<button class="btn btn--ghost btn--sm" data-event-action="reopen">${Icons.svg('undo')} Reabrir</button>`;
    }
    const closeTip = open ? `Ainda há ${Utils.plural(open, 'comanda aberta', 'comandas abertas')}` : 'Todas as comandas foram pagas';
    return `
      <span class="tip-wrap" data-tip="${closeTip}">
        <button class="btn btn--done btn--sm" data-event-action="close" ${open ? 'disabled' : ''}>${Icons.svg('receipt')} Encerrar${inBar ? ' evento' : ''}</button>
      </span>
      <button class="icon-btn icon-btn--sm" data-event-action="edit" data-tip="Editar" aria-label="Editar ${esc(ev.name)}">${Icons.svg('edit')}</button>
      ${!inBar && !total ? `<button class="icon-btn icon-btn--sm icon-btn--danger" data-event-action="delete" data-tip="Excluir" aria-label="Excluir ${esc(ev.name)}">${Icons.svg('trash')}</button>` : ''}`;
  }

  function card(ev) {
    const s = status(ev);
    const [label, cls] = BADGES[s];
    const { total, open } = counts(ev);
    const people = total
      ? `${Utils.plural(open, 'comanda aberta', 'comandas abertas')} · ${total} no total`
      : 'Nenhuma comanda ainda';
    return `
      <article class="client-card event-card${s === 'closed' ? ' is-closed' : ''}" data-event-id="${ev.id}" style="--hue:${Utils.hue(ev.name)}" tabindex="0" role="button" aria-label="Entrar no evento ${esc(ev.name)}">
        <header class="client-card__head">
          <div class="avatar" aria-hidden="true">${esc(Utils.initials(ev.name))}</div>
          <div class="client-card__info">
            <h3 class="client-card__name" title="${esc(ev.name)}">${esc(ev.name)}</h3>
            <div class="client-card__meta">
              <span class="meta">${Icons.svg('clock')} ${esc(when(ev))}</span>
              ${ev.closedAt ? `<span class="meta">${Icons.svg('check')} ${esc(closedWhen(ev))}</span>` : ''}
              <span class="meta">${Icons.svg('user')} ${esc(people)}</span>
            </div>
          </div>
          <span class="badge ${cls}">${label}</span>
        </header>
        <footer class="client-card__foot">
          <button class="btn btn--soft btn--sm" data-event-action="enter">Entrar</button>
          <span class="client-card__tools">${tools(ev)}</span>
        </footer>
      </article>`;
  }

  /** Encerrados: o mais recente primeiro. Os outros: pelo início (ou criação), o mais próximo primeiro. */
  function sorted(events, kind) {
    const key = (e) => e.start || e.createdAt;
    return events.slice().sort((a, b) => (kind === 'closed'
      ? b.closedAt.localeCompare(a.closedAt)
      : kind === 'scheduled' ? key(a).localeCompare(key(b)) : key(b).localeCompare(key(a))));
  }

  const EMPTY = {
    running: ['Nenhum evento em andamento', 'Crie o evento da noite ou entre num agendado quando ele começar.'],
    scheduled: ['Nenhum evento agendado', 'Eventos com data e horário no futuro aparecem aqui.'],
    pending: ['Nenhum evento pendente', 'Aqui ficam os eventos que passaram de 24 horas sem ser encerrados.'],
    closed: ['Nenhum evento encerrado', 'Aqui aparecem os encerrados no último mês. Para outros dias, use o filtro acima.']
  };

  /** Encerrados mostrados: os do filtro de meses, ou os do último mês. */
  const closedList = () => Store.archivedEvents() || Store.events().filter((e) => e.closedAt);

  function setFilter(next) {
    filter = next;
    els.stats.querySelectorAll('[data-event-filter]').forEach((b) => b.classList.toggle('is-active', b.dataset.eventFilter === next));
    shown = null;   // força redesenhar, mesmo que a aba nova esteja vazia
    renderHome();
  }

  /* ---------- Desenho ---------- */
  function renderHome() {
    const loaded = Store.isLoaded();
    const events = Store.events();
    const groups = { running: [], scheduled: [], pending: [], closed: closedList() };
    for (const ev of events) if (!ev.closedAt) groups[status(ev)].push(ev);
    for (const [kind, el] of Object.entries(els.counts)) UI.setStat(el, groups[kind].length);
    els.closedHint.textContent = Store.archivedEvents() ? 'Nos dias do filtro' : 'No último mês';

    els.add.hidden = !isAdmin();
    els.emptyAdd.hidden = !isAdmin();
    els.emptyText.textContent = isAdmin()
      ? 'Crie o evento da noite para começar a abrir comandas.'
      : 'Peça a um administrador para criar o evento da noite.';
    els.archiveForm.hidden = filter !== 'closed';
    els.archiveReset.hidden = !Store.archivedEvents();

    const list = groups[filter];
    const html = loaded ? sorted(list, filter).map(card).join('') : '<p class="item-empty">Carregando…</p>';
    // Só redesenha se mudou, para não tirar o botão debaixo do dedo
    if (html !== shown) {
      els.list.innerHTML = html;
      shown = html;
    }
    // Nenhum evento na casa: convite para criar o primeiro. Aba vazia: explica o que entra nela.
    const nothing = loaded && !events.length && !Store.archivedEvents();
    els.empty.hidden = !nothing;
    els.stats.hidden = nothing;
    els.none.hidden = !loaded || nothing || list.length > 0;
    [els.noneTitle.textContent, els.noneText.textContent] = EMPTY[filter];
  }

  /** Evento encerrado: as comandas vêm do servidor ao entrar (as de mais de 24h não vêm na atualização). */
  function ensureTabs() {
    const id = Store.eventId();
    if (!id || !Store.isLoaded() || loading.has(id) || Store.hasEventTabs(id)) return;
    const ev = Store.currentEvent();
    if (ev && !ev.closedAt) return;
    loading.add(id);
    Store.loadEvent(id)
      .catch((e) => {
        // Evento excluído (ou de outro bar): volta para a lista
        if (e.status === 404) Store.setEvent(null);
      })
      .finally(() => loading.delete(id));
  }

  function renderBar(ev) {
    const s = status(ev);
    const [label, cls] = BADGES[s];
    els.barName.textContent = ev.name;
    els.barMeta.textContent = when(ev);
    els.barBadge.textContent = label;
    els.barBadge.className = `badge ${cls}`;
    const html = tools(ev, { inBar: true });
    if (els.barTools.innerHTML !== html) els.barTools.innerHTML = html;
    let note = '';
    if (s === 'pending') note = 'Este evento passou de 24 horas sem ser encerrado: está pendente e não abre comanda nova. Encerre as contas que faltam e o evento.';
    if (s === 'scheduled') note = `Este evento começa ${day(ev.start)} às ${hour(ev.start)}. As comandas abrem a partir desse horário.`;
    if (s === 'closed') note = isAdmin()
      ? 'Evento encerrado. Para mexer nas comandas, reabra o evento.'
      : 'Evento encerrado. Para mexer nas comandas, um administrador precisa reabrir o evento.';
    els.note.textContent = note;
    els.note.hidden = !note;
  }

  /** Mostra a lista de eventos ou o evento aberto. Devolve o evento aberto (ou null). */
  function render() {
    const logged = Api.hasSession();
    if (logged) ensureTabs();
    const ev = logged ? Store.currentEvent() : null;
    els.home.hidden = !logged || !!ev;
    els.tabs.hidden = !ev;
    if (ev) renderBar(ev);
    else if (logged) renderHome();
    return ev;
  }

  /* ---------- Ações ---------- */
  async function run(id, action) {
    if (busy.has(id)) return false;
    busy.add(id);
    try {
      await action();
      return true;
    } catch (e) {
      if (Api.hasSession()) UI.toast(e.message, { type: 'error' });
      return false;
    } finally {
      busy.delete(id);
    }
  }

  function enter(id) {
    Store.setEvent(id);
    window.scrollTo({ top: 0 });
  }

  /** Eventos da lista atual (inclui os encerrados do filtro de meses). */
  const findEvent = (id) => Store.events().find((x) => x.id === id) || (Store.archivedEvents() || []).find((x) => x.id === id);

  function leave() {
    Store.setEvent(null);
    window.scrollTo({ top: 0 });
  }

  async function act(ev, action) {
    switch (action) {
      case 'enter': enter(ev.id); break;
      case 'edit': openDialog(ev); break;
      case 'close': {
        const ok = await UI.confirm({
          title: `Encerrar ${ev.name}?`,
          message: 'Todas as comandas já foram pagas. O evento vai para Encerrados e pode ser reaberto depois.',
          confirmText: 'Encerrar evento',
          tone: 'primary',
          icon: 'receipt'
        });
        if (ok && await run(ev.id, () => Store.closeEvent(ev.id))) UI.toast(`${ev.name} encerrado`, { type: 'success' });
        break;
      }
      case 'reopen':
        if (await run(ev.id, () => Store.reopenEvent(ev.id))) UI.toast(`${ev.name} reaberto`, { type: 'success' });
        break;
      case 'delete': {
        const ok = await UI.confirm({
          title: `Excluir ${ev.name}?`,
          message: 'O evento não tem nenhuma comanda e será removido.',
          confirmText: 'Excluir'
        });
        if (ok && await run(ev.id, () => Store.removeEvent(ev.id))) UI.toast(`${ev.name} foi excluído`, { type: 'info' });
        break;
      }
    }
  }

  /* ---------- Janela de novo evento / editar ---------- */
  const dateInput = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

  function openDialog(ev = null) {
    if (!isAdmin()) return;
    editingId = ev?.id || null;
    newId = ev ? null : Api.newId();
    els.title.textContent = ev ? 'Editar evento' : 'Novo evento';
    els.name.value = ev ? ev.name : '';
    els.noTime.checked = !!ev && !ev.start;
    els.date.value = dateInput(ev?.start ? new Date(ev.start) : new Date());
    els.start.value = ev?.start ? hour(ev.start) : '18:00';
    els.end.value = ev?.end ? hour(ev.end) : '02:00';
    syncTimes();
    els.error.textContent = '';
    UI.Modal.open(els.dialog);
    els.name.focus();
  }

  /** "Não quero informar": trava a data e os horários. */
  function syncTimes() {
    const off = els.noTime.checked;
    [els.date, els.start, els.end].forEach((input) => { input.disabled = off; });
    els.times.classList.toggle('is-off', off);
  }

  /** Data e horas do formulário em início e fim (o fim antes do início é no dia seguinte). */
  function readTimes() {
    const { value: date } = els.date;
    if (!date || !els.start.value || !els.end.value) return null;
    const start = new Date(`${date}T${els.start.value}`);
    const end = new Date(`${date}T${els.end.value}`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
    if (end <= start) end.setDate(end.getDate() + 1);
    return { start: start.toISOString(), end: end.toISOString() };
  }

  async function save(e) {
    e.preventDefault();
    const name = els.name.value.trim();
    const noTime = els.noTime.checked;
    const times = noTime ? { noTime } : readTimes();
    if (name.length < 2) { els.error.textContent = 'Digite o nome do evento.'; els.name.focus(); return; }
    if (!times) { els.error.textContent = 'Preencha a data, o início e o fim, ou marque que não quer informar.'; return; }
    await UI.whileBusy(els.form.querySelector('[type="submit"]'), async () => {
      try {
        if (editingId) await Store.updateEvent(editingId, { name, ...times });
        else await Store.addEvent(newId, { name, ...times });
      } catch (err) {
        els.error.textContent = err.message;
        return;
      }
      UI.Modal.close(els.dialog);
      UI.toast(editingId ? 'Evento atualizado' : `Evento ${name} criado`, { type: 'success' });
    });
  }

  function onClick(e) {
    const button = e.target.closest('[data-event-action]');
    const host = e.target.closest('[data-event-id]');
    const ev = host ? findEvent(host.dataset.eventId) : Store.currentEvent();
    if (!ev) return;
    if (button) {
      if (!button.disabled) act(ev, button.dataset.eventAction);
    } else if (host) {
      enter(ev.id);   // clicar em qualquer parte do card entra no evento
    }
  }

  /* ---------- Encerrados de outros dias ---------- */
  // "2026-11-29" no fuso do aparelho
  const dayStart = (value) => { const [y, m, d] = value.split('-').map(Number); return new Date(y, m - 1, d); };

  /** Busca pela data do evento: o início, ou a criação quando não tem horário. */
  async function searchArchive(e) {
    e.preventDefault();
    els.archiveError.textContent = '';
    const from = els.archiveFrom.value;
    const to = els.archiveTo.value || from;
    if (!from) { els.archiveError.textContent = 'Escolha o dia inicial.'; return; }
    if (to < from) { els.archiveError.textContent = 'O dia final precisa ser igual ou depois do inicial.'; return; }
    const end = dayStart(to);
    end.setDate(end.getDate() + 1);   // até o fim do dia final
    await UI.whileBusy(els.archiveForm.querySelector('[type="submit"]'), async () => {
      try {
        const found = await Store.searchClosed(dayStart(from).toISOString(), end.toISOString());
        UI.toast(`${Utils.plural(found.length, 'evento encerrado', 'eventos encerrados')} no período`, { type: 'info' });
      } catch (err) {
        els.archiveError.textContent = err.message;
      }
    });
  }

  function bind() {
    UI.Modal.bind(els.dialog);
    els.noTime.addEventListener('change', () => { syncTimes(); els.error.textContent = ''; });
    els.stats.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-event-filter]');
      if (btn) setFilter(btn.dataset.eventFilter);
    });
    els.archiveForm.addEventListener('submit', searchArchive);
    els.archiveReset.addEventListener('click', () => {
      els.archiveForm.reset();
      els.archiveError.textContent = '';
      Store.searchClosed(null);
    });
    els.form.addEventListener('submit', save);
    els.form.addEventListener('input', () => { els.error.textContent = ''; });
    [els.add, els.emptyAdd].forEach((b) => b.addEventListener('click', () => openDialog()));
    els.back.addEventListener('click', leave);
    els.list.addEventListener('click', onClick);
    els.list.addEventListener('keydown', (e) => {
      const host = e.target.closest('[data-event-id]');
      if (host && e.target === host && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        enter(host.dataset.eventId);
      }
    });
    els.barTools.addEventListener('click', onClick);
  }

  bind();

  return { render, openDialog, canOpenTabs, status, leave };
})();
