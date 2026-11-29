/* =========================================================
   Painel da plataforma: criar, ver, editar, suspender e excluir
   bares, e ver ou trocar a senha do dono (admin) de cada um.
   A sessão vale só enquanto a aba estiver aberta. Textos vindos
   do servidor entram com textContent (nunca como HTML).
   ========================================================= */

(() => {
  const TOKEN_KEY = 'comanda:dono';
  const BASE = '/api/plataforma/estabelecimentos';
  const $ = (selector) => document.querySelector(selector);

  const els = {
    message: $('#message'),
    loginView: $('#loginView'),
    loginForm: $('#loginForm'),
    panelView: $('#panelView'),
    logout: $('#logout'),
    createForm: $('#createForm'),
    empty: $('#empty'),
    copyStatus: $('#copyStatus'),
    list: $('#list'),

    viewDialog: $('#viewDialog'),
    viewTitle: $('#viewTitle'),
    viewMessage: $('#viewMessage'),
    viewDetails: $('#viewDetails'),
    viewNome: $('#viewNome'),
    viewLogin: $('#viewLogin'),
    viewSenha: $('#viewSenha'),
    passwordForm: $('#passwordForm'),
    viewResponsavel: $('#viewResponsavel'),
    viewTelefone: $('#viewTelefone'),
    viewEmail: $('#viewEmail'),
    viewDocumento: $('#viewDocumento'),
    viewEndereco: $('#viewEndereco'),
    viewSituacao: $('#viewSituacao'),
    viewCriado: $('#viewCriado'),
    viewAcesso: $('#viewAcesso'),
    viewEdit: $('#viewEdit'),
    viewClose: $('#viewClose'),
    editForm: $('#editForm'),
    editCancel: $('#editCancel'),

    deleteDialog: $('#deleteDialog'),
    deleteTitle: $('#deleteTitle'),
    deleteLogin: $('#deleteLogin'),
    deleteMessage: $('#deleteMessage'),
    deleteForm: $('#deleteForm'),
    deleteCancel: $('#deleteCancel')
  };

  const token = {
    get: () => sessionStorage.getItem(TOKEN_KEY),
    set: (value) => sessionStorage.setItem(TOKEN_KEY, value),
    drop: () => sessionStorage.removeItem(TOKEN_KEY)
  };

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  // Com uma janela aberta, o erro aparece dentro dela (a mensagem da página fica escondida atrás)
  let messageBox = null;

  function showMessage(text, ok = false) {
    const box = messageBox || els.message;
    box.textContent = text || '';
    box.className = ok ? 'message is-ok' : 'message';
    box.hidden = !text;
    if (text) box.scrollIntoView({ block: 'nearest' });
  }


  function showView(logged) {
    els.loginView.hidden = logged;
    els.panelView.hidden = !logged;
    if (!logged) {
      closeDialogs();
      els.list.replaceChildren();
    }
  }

  async function api(method, url, body) {
    let res;
    try {
      res = await fetch(url, {
        method,
        cache: 'no-store',
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(token.get() ? { Authorization: `Bearer ${token.get()}` } : {})
        },
        body: body ? JSON.stringify(body) : undefined
      });
    } catch {
      throw new Error('Não consegui falar com o servidor.');
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && token.get()) {
      token.drop();
      showView(false);
      throw new Error('Sua sessão terminou. Entre de novo.');
    }
    if (!res.ok) throw new Error(data.erro || 'Não foi possível concluir.');
    return data;
  }

  /** Roda uma ação com o botão travado (evita clique duplo) e mostra o erro. */
  async function run(button, action) {
    button.disabled = true;
    showMessage('');
    try {
      await action();
    } catch (e) {
      showMessage(e.message);
    } finally {
      button.disabled = false;
    }
  }

  function actionButton(label, className, action) {
    const button = el('button', label, className);
    button.type = 'button';
    button.addEventListener('click', () => run(button, action));
    return button;
  }

  const when = (value) => (value ? new Date(value).toLocaleString('pt-BR') : 'nunca');

  const CONTACT = ['responsavel', 'telefone', 'email', 'documento', 'endereco'];

  /** 11987654321 -> "(11) 98765-4321" */
  function formatPhone(d) {
    if (!d) return '';
    const m = d.match(/^(\d{2})(\d{4,5})(\d{4})$/);
    return m ? `(${m[1]}) ${m[2]}-${m[3]}` : d;
  }

  /** CPF 000.000.000-00, CNPJ 00.000.000/0000-00 (também o alfanumérico) */
  function formatDocument(d) {
    if (d.length === 11) return d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
    if (d.length === 14) return d.replace(/^(\w{2})(\w{3})(\w{3})(\w{4})(\d{2})$/, '$1.$2.$3/$4-$5');
    return d;
  }

  const SHOW = { telefone: formatPhone, documento: formatDocument };

  function showField(dd, value) {
    dd.textContent = value || 'Não informado';
    dd.classList.toggle('empty', !value);
  }

  const SVG = 'http://www.w3.org/2000/svg';

  /** Ícone de lixeira (desenhado aqui: a página não carrega nada de fora). */
  function trashIcon() {
    const svg = document.createElementNS(SVG, 'svg');
    const attrs = {
      viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'
    };
    for (const [name, value] of Object.entries(attrs)) svg.setAttribute(name, value);
    for (const d of ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6', 'M10 11v6', 'M14 11v6']) {
      const path = document.createElementNS(SVG, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }

  /* ---------- Janelas: visualizar/editar e excluir ---------- */
  let current = null;

  function openDialog(dialog, box) {
    messageBox = box;
    showMessage('');
    dialog.showModal();
  }

  function closeDialogs() {
    for (const dialog of [els.viewDialog, els.deleteDialog]) if (dialog.open) dialog.close();
  }

  function showDetails(e) {
    current = e;
    els.viewTitle.textContent = e.nome;
    els.viewNome.textContent = e.nome;
    els.viewLogin.textContent = e.login;
    showField(els.viewResponsavel, e.responsavel);
    showField(els.viewTelefone, formatPhone(e.telefone));
    showField(els.viewEmail, e.email);
    showField(els.viewDocumento, formatDocument(e.documento || ''));
    showField(els.viewEndereco, e.endereco);
    els.viewSituacao.textContent = e.ativo ? 'Ativo' : 'Suspenso';
    els.viewCriado.textContent = when(e.criadoEm);
    els.viewAcesso.textContent = when(e.ultimoAcesso);
    els.viewDetails.hidden = false;
    els.editForm.hidden = true;
    showPassword();
  }

  /* Senha do dono: chega só ao abrir o Visualizar, e some ao fechar */
  let ownerPassword = null;
  let passwordShown = false;

  function showPassword() {
    els.viewSenha.replaceChildren();
    els.viewSenha.classList.remove('empty');
    if (ownerPassword === undefined) {
      els.viewSenha.textContent = 'Carregando…';
      return;
    }
    if (ownerPassword === null) {
      els.viewSenha.textContent = 'Senha antiga, de antes desta versão: não dá para ver. Defina uma nova abaixo.';
      els.viewSenha.classList.add('empty');
      return;
    }
    const value = el('span', passwordShown ? ownerPassword : '••••••', 'secret');
    const toggle = el('button', passwordShown ? 'Ocultar' : 'Mostrar', 'link');
    toggle.type = 'button';
    toggle.addEventListener('click', () => { passwordShown = !passwordShown; showPassword(); });
    els.viewSenha.append(value, ' ', toggle);
  }

  async function loadDetails(e) {
    ownerPassword = undefined;
    showPassword();
    try {
      const r = await api('GET', `${BASE}/${e.id}`);
      if (current?.id !== e.id) return;
      ownerPassword = r.dono.senha;
      showDetails(r.estabelecimento);
    } catch (err) {
      ownerPassword = null;
      showMessage(err.message);
    }
    showPassword();
  }

  function openView(e) {
    passwordShown = false;
    ownerPassword = undefined;
    els.passwordForm.reset();
    showDetails(e);
    openDialog(els.viewDialog, els.viewMessage);
    loadDetails(e);
  }

  els.passwordForm.addEventListener('submit', (event) => {
    event.preventDefault();
    run(event.submitter, async () => {
      const { senha } = Object.fromEntries(new FormData(els.passwordForm));
      if (!confirm(`Trocar a senha do dono de "${current.nome}"? Os aparelhos dele serão desconectados.`)) return;
      const r = await api('PUT', `${BASE}/${current.id}/senha`, { senha });
      els.passwordForm.reset();
      ownerPassword = r.dono.senha;
      passwordShown = true;
      showPassword();
      showMessage('Senha trocada. Passe a nova senha ao dono.', true);
    });
  });

  function openDelete(e) {
    current = e;
    els.deleteForm.reset();
    els.deleteTitle.textContent = `Excluir ${e.nome}?`;
    els.deleteLogin.textContent = e.login;
    openDialog(els.deleteDialog, els.deleteMessage);
  }

  // O evento "close" chega depois: só limpa o que é desta janela, não o da que abriu em seguida
  els.viewDialog.addEventListener('close', () => {
    if (messageBox === els.viewMessage) messageBox = null;
  });
  els.deleteDialog.addEventListener('close', () => {
    if (messageBox === els.deleteMessage) messageBox = null;
    els.deleteForm.reset();
  });

  els.viewClose.addEventListener('click', () => els.viewDialog.close());
  els.deleteCancel.addEventListener('click', () => els.deleteDialog.close());

  els.viewEdit.addEventListener('click', () => {
    els.editForm.elements.nome.value = current.nome;
    els.editForm.elements.login.value = current.login;
    for (const name of CONTACT) {
      els.editForm.elements[name].value = (SHOW[name] || String)(current[name] || '');
    }
    els.viewDetails.hidden = true;
    els.editForm.hidden = false;
    showMessage('');
    els.editForm.elements.nome.focus();
  });

  els.editCancel.addEventListener('click', () => {
    showMessage('');
    showDetails(current);
  });

  els.editForm.addEventListener('submit', (event) => {
    event.preventDefault();
    run(event.submitter, async () => {
      const r = await api('PATCH', `${BASE}/${current.id}`, Object.fromEntries(new FormData(els.editForm)));
      showDetails(r.estabelecimento);
      await load();
    });
  });

  els.deleteForm.addEventListener('submit', (event) => {
    event.preventDefault();
    run(event.submitter, async () => {
      const { confirmacao, senha } = Object.fromEntries(new FormData(els.deleteForm));
      if (confirmacao.trim().toLowerCase() !== current.login) throw new Error('O login digitado não confere.');
      const { nome } = current;
      await api('DELETE', `${BASE}/${current.id}`, { confirmacao, senha });
      els.deleteDialog.close();
      await load();
      showMessage(`"${nome}" foi excluído.`, true);
    });
  });

  function item(e) {
    const li = el('li');
    const title = el('h3', e.nome);
    if (!e.ativo) title.append(el('span', 'Suspenso', 'badge'));

    const remove = el('button', '', 'icon');
    remove.type = 'button';
    remove.title = 'Excluir';
    remove.setAttribute('aria-label', `Excluir ${e.nome}`);
    remove.append(trashIcon());
    remove.addEventListener('click', () => openDelete(e));

    const head = el('div', '', 'item-head');
    head.append(title, remove);

    const actions = el('div', '', 'actions');
    actions.append(
      actionButton(e.ativo ? 'Suspender' : 'Reativar', e.ativo ? 'danger' : 'secondary', async () => {
        if (e.ativo && !confirm(`Suspender "${e.nome}"? Ninguém dele consegue usar o sistema até reativar.`)) return;
        await api('PATCH', `${BASE}/${e.id}`, { ativo: !e.ativo });
        await load();
      })
    );
    const view = el('button', 'Visualizar', 'secondary push-right');
    view.type = 'button';
    view.addEventListener('click', () => openView(e));
    actions.append(view);

    li.append(head, el('p', `Login do dono: ${e.login} · Último acesso: ${when(e.ultimoAcesso)}`, 'muted'), actions);
    return li;
  }

  // Uma cópia por dia, com folga para o computador ter ficado desligado à noite
  const COPY_LATE_MS = 36 * 3600 * 1000;

  function showCopy(copy) {
    const late = !copy || Date.now() - new Date(copy.criadaEm).getTime() > COPY_LATE_MS;
    let text;
    if (!copy) text = 'Nenhuma cópia de segurança foi registrada. Se o banco se perder, não há como recuperar.';
    else if (late) text = `Cópia de segurança atrasada: a última é de ${when(copy.criadaEm)}.`;
    else if (!copy.conferida) text = `Última cópia: ${when(copy.criadaEm)}, sem teste de restauração.`;
    else text = `Última cópia: ${when(copy.criadaEm)}, com restauração testada.`;
    els.copyStatus.textContent = text;
    els.copyStatus.className = `copy-status ${late ? 'is-late' : copy.conferida ? 'is-ok' : 'is-warn'}`;
    els.copyStatus.hidden = false;
  }

  async function load() {
    const { estabelecimentos, ultimaCopia } = await api('GET', BASE);
    showCopy(ultimaCopia);
    els.list.replaceChildren(...estabelecimentos.map(item));
    els.empty.hidden = estabelecimentos.length > 0;
  }

  els.loginForm.addEventListener('submit', (event) => {
    event.preventDefault();
    run(event.submitter, async () => {
      const data = Object.fromEntries(new FormData(els.loginForm));
      token.set((await api('POST', '/api/plataforma/login', data)).token);
      els.loginForm.reset();
      showView(true);
      await load();
    });
  });

  els.createForm.addEventListener('submit', (event) => {
    event.preventDefault();
    run(event.submitter, async () => {
      const r = await api('POST', BASE, Object.fromEntries(new FormData(els.createForm)));
      els.createForm.reset();
      await load();
      showMessage(`"${r.estabelecimento.nome}" criado. O dono entra com o login ${r.estabelecimento.login} e a senha que você definiu.`, true);
    });
  });


  els.logout.addEventListener('click', () => {
    token.drop();
    showMessage('');
    showView(false);
  });

  if (token.get()) {
    showView(true);
    load().catch((e) => showMessage(e.message));
  }
})();
