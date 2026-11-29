/* =========================================================
   Administração do bar (só para administradores)
   Usuários (login, senha, admin, quem está online), produtos e
   preços, e relatórios. Quem confere a permissão é o servidor:
   a tela só esconde o que a pessoa não pode usar.
   ========================================================= */

const Manage = (() => {
  const $ = (sel) => document.querySelector(sel);
  const esc = Utils.escapeHTML;
  const USERS_REFRESH_MS = 10000;

  const els = {
    dialog: $('#manageDialog'),
    tabs: $('#manageTabs'),
    teamForm: $('#teamForm'),
    teamName: $('#teamName'),
    teamLogin: $('#teamLogin'),
    teamPassword: $('#teamPassword'),
    teamAdmin: $('#teamAdmin'),
    teamError: $('#teamError'),
    teamList: $('#teamList'),
    productForm: $('#productForm'),
    productName: $('#productName'),
    productPrice: $('#productPrice'),
    productError: $('#productFormError'),
    productSearch: $('#productSearch'),
    productList: $('#productList')
  };

  let view = 'team';
  let editing = null;          // id da linha em edição
  const newIds = {};           // identificador do cadastro em andamento
  let shown = {};              // último desenho de cada lista
  let users = null;            // usuários vindos do servidor (só admin)
  const revealed = new Set();  // senhas que o admin pediu para ver
  let usersTimer = null;

  const priceText = (cents) => (cents / 100).toFixed(2).replace('.', ',');

  const parseCents = (text) => {
    const reais = Billing.parsePrice(text);
    return reais == null ? null : Billing.toCents(reais);
  };

  /** O mesmo cadastro reenviado leva o mesmo identificador. */
  function idFor(form, ...values) {
    const key = JSON.stringify(values);
    if (newIds[form]?.key !== key) newIds[form] = { key, id: Api.newId() };
    return newIds[form].id;
  }

  /**
   * Roda uma ação e mostra o erro no lugar certo. Se a pessoa deixou de ser
   * admin, fecha a janela. Devolve true quando deu certo.
   */
  async function run(errorEl, action) {
    errorEl.textContent = '';
    try {
      await action();
      return true;
    } catch (e) {
      if (e.status === 403) {
        expired(e.message);
      } else {
        errorEl.textContent = e.message;
        if (!errorEl.offsetParent) UI.toast(e.message, { type: 'error' });
      }
      return false;
    }
  }

  /* ---------- Desenho ---------- */
  function paint(key, list, html) {
    if (shown[key] === html) return;
    list.innerHTML = html;
    shown[key] = html;
  }

  const when = (iso) => new Date(iso).toLocaleString('pt-BR', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
  });

  function presence(u) {
    if (!u.ativo) return '';
    if (u.online) return '<span class="presence is-on">Online agora</span>';
    if (u.ultimaAtividade) return `<span class="presence">Visto em ${when(u.ultimaAtividade)}</span>`;
    return '<span class="presence">Nunca entrou</span>';
  }

  function secretText(u) {
    if (!u.login) return '<span class="user__muted">Sem acesso: edite para dar login e senha</span>';
    if (u.senha == null) return '<span class="user__muted">Senha antiga, não dá para ver. Edite para definir outra.</span>';
    const open = revealed.has(u.id);
    return `<span class="user__secret">${open ? esc(u.senha) : '••••••'}</span>
      <button type="button" class="acting__change" data-act="reveal">${open ? 'Ocultar' : 'Mostrar'}</button>`;
  }

  function teamRow(u) {
    const me = u.id === Api.user()?.id;
    const locked = u.dono || me;   // não dá para tirar o próprio acesso nem o do dono
    if (u.id === editing) {
      return `<li class="prod user is-editing" data-id="${u.id}">
        <input class="prod__input prod__input--name" value="${esc(u.nome)}" maxlength="40" autocomplete="off" aria-label="Nome" placeholder="Nome">
        <input class="prod__input user__input" data-field="login" value="${esc(u.login || '')}" maxlength="40" autocomplete="off" autocapitalize="none" spellcheck="false" aria-label="Login" placeholder="Login">
        <input class="prod__input user__input" data-field="password" type="text" maxlength="64" autocomplete="off" autocapitalize="none" spellcheck="false" aria-label="Nova senha" placeholder="${u.temSenha ? 'Nova senha (vazio mantém)' : 'Senha'}">
        <label class="user__check"><input type="checkbox" data-field="admin"${u.admin ? ' checked' : ''}${locked ? ' disabled' : ''}> Administrador</label>
        <span class="prod__actions">
          <button type="button" class="btn btn--primary btn--sm" data-act="save">Salvar</button>
          <button type="button" class="btn btn--ghost btn--sm" data-act="cancel">Cancelar</button>
        </span>
        <small class="field__error prod__error"></small>
      </li>`;
    }
    const tags = [
      u.dono ? '<span class="tag tag--role">Dono</span>' : u.admin ? '<span class="tag tag--role">Admin</span>' : '',
      me ? '<span class="tag">você</span>' : '',
      u.ativo ? '' : '<span class="tag">desativado</span>'
    ].join(' ');
    return `<li class="prod user${u.ativo ? '' : ' is-off'}" data-id="${u.id}">
      <span class="user__main">
        <span class="prod__name">${esc(u.nome)} ${tags}</span>
        <span class="user__line">${u.login ? `Login: <strong>${esc(u.login)}</strong> · ` : ''}${secretText(u)}</span>
        ${presence(u)}
      </span>
      <span class="prod__actions">
        <button type="button" class="icon-btn icon-btn--sm" data-act="edit" aria-label="Editar ${esc(u.nome)}">${Icons.svg('edit')}</button>
        ${locked ? '' : `<button type="button" class="btn btn--ghost btn--sm" data-act="toggle">${u.ativo ? 'Desativar' : 'Reativar'}</button>`}
      </span>
    </li>`;
  }

  function productRow(p) {
    if (p.id === editing) {
      return `<li class="prod is-editing" data-id="${p.id}">
        <input class="prod__input prod__input--name" value="${esc(p.name)}" maxlength="80" autocomplete="off" aria-label="Nome do produto">
        <input class="prod__input prod__input--price" value="${priceText(p.priceCents)}" inputmode="decimal" autocomplete="off" aria-label="Preço">
        <span class="prod__actions">
          <button type="button" class="btn btn--primary btn--sm" data-act="save">Salvar</button>
          <button type="button" class="btn btn--ghost btn--sm" data-act="cancel">Cancelar</button>
        </span>
        <small class="field__error prod__error"></small>
      </li>`;
    }
    return `<li class="prod" data-id="${p.id}">
      <span class="prod__name">${esc(p.name)}</span>
      <span class="prod__price">${Billing.money(p.priceCents)}</span>
      <span class="prod__actions">
        <button type="button" class="icon-btn icon-btn--sm" data-act="edit" aria-label="Editar ${esc(p.name)}">${Icons.svg('edit')}</button>
        <button type="button" class="icon-btn icon-btn--sm icon-btn--danger" data-act="delete" aria-label="Excluir ${esc(p.name)}">${Icons.svg('trash')}</button>
      </span>
    </li>`;
  }

  function renderTeam() {
    if (!users) {
      paint('team', els.teamList, '<li class="prod-empty">Carregando…</li>');
      return;
    }
    paint('team', els.teamList, users.length
      ? users.map(teamRow).join('')
      : '<li class="prod-empty">Cadastre quem vai atender, no formulário acima.</li>');
  }

  function renderProducts() {
    const all = Store.products().slice().sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    const q = Billing.norm(els.productSearch.value);
    const found = q ? all.filter((p) => Billing.norm(p.name).includes(q)) : all;
    paint('products', els.productList, found.length
      ? found.map(productRow).join('')
      : `<li class="prod-empty">${all.length ? 'Nenhum produto encontrado.' : 'Cadastre o primeiro produto no campo acima.'}</li>`);
  }

  /** Não redesenha a lista enquanto há uma linha sendo editada. */
  function render() {
    if (editing) return;
    if (view === 'team') renderTeam();
    if (view === 'products') renderProducts();
  }

  function redraw() {
    shown = {};
    if (view === 'team') renderTeam();
    if (view === 'products') renderProducts();
  }

  /* ---------- Usuários: buscados do servidor (têm senha e quem está online) ---------- */
  async function loadUsers() {
    try {
      users = (await Store.users()).usuarios;
      render();
    } catch (e) {
      if (e.status === 403) expired(e.message);
    }
  }

  function watchUsers(on) {
    clearInterval(usersTimer);
    usersTimer = null;
    if (on) {
      loadUsers();
      usersTimer = setInterval(() => { if (!document.hidden) loadUsers(); }, USERS_REFRESH_MS);
    }
  }

  function setView(next) {
    view = next;
    editing = null;
    els.tabs.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('is-active', b.dataset.view === next));
    els.dialog.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== next; });
    UI.moveThumb(els.tabs);
    watchUsers(next === 'team');
    redraw();
  }

  function show() {
    [els.teamForm, els.productForm].forEach((f) => f.reset());
    [els.teamError, els.productError].forEach((el) => { el.textContent = ''; });
    els.productSearch.value = '';
    users = null;
    revealed.clear();
    UI.Modal.open(els.dialog);
    setView(view);
    requestAnimationFrame(() => UI.moveThumb(els.tabs));
  }

  /* ---------- Usuários ---------- */
  function addEmployee(e) {
    e.preventDefault();
    const fields = {
      name: els.teamName.value.trim(),
      login: els.teamLogin.value.trim().toLowerCase(),
      password: els.teamPassword.value.trim(),
      admin: els.teamAdmin.checked
    };
    if (!fields.name || !fields.login || !fields.password) {
      els.teamError.textContent = 'Preencha nome, login e senha.';
      return;
    }
    UI.whileBusy(els.teamForm.querySelector('[type="submit"]'), async () => {
      const id = idFor('team', fields.name, fields.login, fields.password, fields.admin);
      if (await run(els.teamError, () => Store.addEmployee(id, fields))) {
        delete newIds.team;
        els.teamForm.reset();
        UI.toast(`${fields.name} já pode entrar com o login ${fields.login}.`, { type: 'success' });
        await loadUsers();
        els.teamName.focus();
      }
    });
  }

  async function toggleEmployee(person, button) {
    if (person.ativo) {
      const open = Store.get().clients.filter((c) => !c.closedAt && c.waiterId === person.id).length;
      const ok = await UI.confirm({
        title: `Desativar ${person.nome}?`,
        message: `A pessoa sai do sistema na hora e não consegue entrar de novo. O histórico continua com o nome.${open ? ` Há ${Utils.plural(open, 'conta aberta', 'contas abertas')} sob sua responsabilidade: troque o responsável em cada uma.` : ''}`,
        confirmText: 'Desativar'
      });
      if (!ok) return;
    }
    UI.whileBusy(button, async () => {
      if (await run(els.teamError, () => Store.updateEmployee(person.id, { active: !person.ativo }))) await loadUsers();
    });
  }

  /* ---------- Produtos ---------- */
  function addProduct(e) {
    e.preventDefault();
    const name = els.productName.value.trim();
    const cents = parseCents(els.productPrice.value);
    if (cents == null) {
      els.productError.textContent = 'Digite um preço válido, por exemplo 5,00.';
      els.productPrice.focus();
      return;
    }
    UI.whileBusy(els.productForm.querySelector('[type="submit"]'), async () => {
      if (await run(els.productError, () => Store.addProduct(idFor('product', name, cents), name, cents))) {
        delete newIds.product;
        els.productForm.reset();
        els.productSearch.value = '';
        redraw();
        els.productName.focus();
      }
    });
  }

  async function removeProduct(product, button) {
    const ok = await UI.confirm({
      title: `Excluir ${product.name}?`,
      message: 'Contas já encerradas não mudam. Contas abertas deste produto ficam sem preço.',
      confirmText: 'Excluir'
    });
    if (ok) UI.whileBusy(button, () => run(els.productError, () => Store.removeProduct(product.id)));
  }

  /* ---------- Edição de uma linha ---------- */
  async function saveRow(row, button) {
    const id = row.dataset.id;
    const errorEl = row.querySelector('.prod__error');
    const name = row.querySelector('.prod__input--name').value.trim();
    let action;
    if (view === 'team') {
      const current = users.find((u) => u.id === id);
      const login = row.querySelector('[data-field="login"]').value.trim().toLowerCase();
      const password = row.querySelector('[data-field="password"]').value.trim();
      const admin = row.querySelector('[data-field="admin"]').checked;
      const changes = { name };
      if (login !== (current.login || '')) changes.login = login;
      if (password) changes.password = password;
      if (admin !== current.admin) changes.admin = admin;
      action = async () => {
        await Store.updateEmployee(id, changes);
        if (id === Api.user()?.id) await Api.refreshUser();
        await loadUsers();
      };
    } else {
      const cents = parseCents(row.querySelector('.prod__input--price').value);
      if (cents == null) {
        errorEl.textContent = 'Digite um preço válido, por exemplo 5,00.';
        return;
      }
      action = () => Store.updateProduct(id, name, cents);
    }
    await UI.whileBusy(button, async () => {
      if (await run(errorEl, action)) {
        editing = null;
        redraw();
      }
    });
  }

  function onListClick(e) {
    const button = e.target.closest('[data-act]');
    if (!button) return;
    const row = button.closest('.prod');
    const id = row.dataset.id;
    switch (button.dataset.act) {
      case 'edit':
        editing = id;
        redraw();
        e.currentTarget.querySelector('.is-editing .prod__input--name')?.focus();
        break;
      case 'cancel': editing = null; redraw(); break;
      case 'save': saveRow(row, button); break;
      case 'reveal':
        if (revealed.has(id)) revealed.delete(id); else revealed.add(id);
        redraw();
        break;
      case 'toggle': toggleEmployee(users.find((u) => u.id === id), button); break;
      case 'delete': removeProduct(Store.products().find((p) => p.id === id), button); break;
    }
  }

  function onListKey(e) {
    const row = e.target.closest('.is-editing');
    if (!row) return;
    if (e.key === 'Enter' && e.target.matches('input:not([type="checkbox"])')) {
      e.preventDefault();
      saveRow(row, row.querySelector('[data-act="save"]'));
    }
    // Esc cancela só a edição (sem fechar a janela)
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      editing = null;
      redraw();
    }
  }

  function bind() {
    UI.Modal.bind(els.dialog);
    els.dialog.addEventListener('close', () => {
      watchUsers(false);
      editing = null;
      users = null;
      revealed.clear();
      shown = {};
    });
    els.tabs.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-view]');
      if (btn) setView(btn.dataset.view);
    });

    els.teamForm.addEventListener('submit', addEmployee);
    els.teamForm.addEventListener('input', () => { els.teamError.textContent = ''; });
    els.productForm.addEventListener('submit', addProduct);
    els.productSearch.addEventListener('input', () => { editing = null; renderProducts(); });
    [els.teamList, els.productList].forEach((list) => {
      list.addEventListener('click', onListClick);
      list.addEventListener('keydown', onListKey);
    });
    // Preço: só números, vírgula e ponto
    els.dialog.addEventListener('input', (e) => {
      if (e.target.matches('#productPrice, .prod__input--price')) e.target.value = e.target.value.replace(/[^\d.,]/g, '');
    });

    Store.subscribe(() => {
      if (!els.dialog.open) return;
      // Deixou de ser admin enquanto estava com a janela aberta
      if (!Api.isAdmin()) expired('Você não é mais administrador deste bar.');
      else render();
    });
  }

  /** Perdeu a permissão de admin: fecha a janela e avisa. */
  function expired(message) {
    UI.Modal.close(els.dialog);
    UI.toast(message, { type: 'warning' });
  }

  bind();

  return {
    expired,
    /** Abre a administração (na aba pedida). Só para administradores. */
    open(tab = 'team') {
      if (!Api.isAdmin()) {
        UI.toast('Só um administrador do bar pode abrir a administração.', { type: 'warning' });
        return;
      }
      view = tab;
      show();
    }
  };
})();
