/* =========================================================
   Eventos: a noite (ou o dia) de trabalho do bar
   A primeira tela lista os eventos. Entrar num evento mostra as
   comandas dele. Só administradores criam, editam, encerram e
   reabrem; o evento só encerra com todas as comandas pagas.
   ========================================================= */

const Events = (() => {
  const $ = (sel) => document.querySelector(sel);
  const esc = Utils.escapeHTML;

  const els = {
    home: $('#eventsView'),
    tabs: $('#tabsView'),
    list: $('#eventList'),
    empty: $('#eventsEmpty'),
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
    error: $('#eventError')
  };

  const busy = new Set();
  let editingId = null;
  let newId = null;
  let shown = '';

  /* ---------- Situação e textos ---------- */
  function status(ev, now = Date.now()) {
    if (ev.closedAt) return 'closed';
    if (now < Date.parse(ev.start)) return 'scheduled';
    if (now > Date.parse(ev.end)) return 'late';
    return 'running';
  }

  const BADGES = {
    scheduled: ['Agendado', 'badge--soon'],
    running: ['Em andamento', 'badge--on'],
    late: ['Passou do horário', 'badge--late'],
    closed: ['Encerrado', 'badge--done']
  };

  const two = (n) => String(n).padStart(2, '0');
  const hour = (iso) => { const d = new Date(iso); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
  const day = (iso) => new Date(iso).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' });

  /** "sex., 29/11 · 21:00 às 03:00" */
  function when(ev) {
    const crosses = new Date(ev.start).toDateString() !== new Date(ev.end).toDateString();
    return `${day(ev.start)} · ${hour(ev.start)} às ${hour(ev.end)}${crosses ? ' (dia seguinte)' : ''}`;
  }

  function counts(ev) {
    const tabs = Store.get().clients.filter((c) => c.eventId === ev.id);
    const open = tabs.filter((c) => !c.closedAt).length;
    return { total: tabs.length, open };
  }

  const isAdmin = () => Api.isAdmin();

  /** Comandas só abrem num evento que começou e não foi encerrado. */
  function canOpenTabs(ev = Store.currentEvent()) {
    const s = ev && status(ev);
    return s === 'running' || s === 'late';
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

  /** Em andamento primeiro, depois os agendados (o mais próximo antes), depois os encerrados. */
  function sorted(events) {
    const rank = { running: 0, late: 0, scheduled: 1, closed: 2 };
    return events.slice().sort((a, b) => {
      const ra = rank[status(a)];
      const rb = rank[status(b)];
      if (ra !== rb) return ra - rb;
      return ra === 2 ? b.closedAt.localeCompare(a.closedAt) : a.start.localeCompare(b.start);
    });
  }

  /* ---------- Desenho ---------- */
  function renderHome() {
    const loaded = Store.isLoaded();
    const events = Store.events();
    els.add.hidden = !isAdmin();
    els.emptyAdd.hidden = !isAdmin();
    els.emptyText.textContent = isAdmin()
      ? 'Crie o evento da noite para começar a abrir comandas.'
      : 'Peça a um administrador para criar o evento da noite.';
    const html = loaded ? sorted(events).map(card).join('') : '<p class="item-empty">Carregando…</p>';
    // Só redesenha se mudou, para não tirar o botão debaixo do dedo
    if (html !== shown) {
      els.list.innerHTML = html;
      shown = html;
    }
    els.empty.hidden = !loaded || events.length > 0;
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
          message: 'Todas as comandas já foram pagas. O evento sai da lista em 24 horas e pode ser reaberto até lá.',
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
    els.date.value = dateInput(ev ? new Date(ev.start) : new Date());
    els.start.value = ev ? hour(ev.start) : '18:00';
    els.end.value = ev ? hour(ev.end) : '02:00';
    els.error.textContent = '';
    UI.Modal.open(els.dialog);
    els.name.focus();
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
    const times = readTimes();
    if (name.length < 2) { els.error.textContent = 'Digite o nome do evento.'; els.name.focus(); return; }
    if (!times) { els.error.textContent = 'Preencha a data, o início e o fim.'; return; }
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
    const ev = host
      ? Store.events().find((x) => x.id === host.dataset.eventId)
      : Store.currentEvent();
    if (!ev) return;
    if (button) {
      if (!button.disabled) act(ev, button.dataset.eventAction);
    } else if (host) {
      enter(ev.id);   // clicar em qualquer parte do card entra no evento
    }
  }

  function bind() {
    UI.Modal.bind(els.dialog);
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
