/* =========================================================
   Quem está logado neste aparelho
   Cada pedido sai no nome de quem entrou. O botão do topo mostra
   a pessoa e abre "Minha conta" (trocar a própria senha, sair).
   ========================================================= */

const Waiter = (() => {
  const $ = (sel) => document.querySelector(sel);

  const els = {
    dialog: $('#waiterDialog'),
    chip: $('#btnWaiter'),
    chipName: $('#waiterName'),
    name: $('#accountName'),
    login: $('#accountLogin'),
    role: $('#accountRole'),
    form: $('#accountForm'),
    password: $('#accountPassword'),
    error: $('#accountError'),
    toggle: $('#accountToggle'),
    secret: $('#accountSecret'),
    reveal: $('#accountReveal'),
    manage: $('#btnManage')
  };

  let secret;           // a própria senha, só enquanto a janela está aberta (undefined = ainda não veio)
  let secretShown = false;

  function paintSecret() {
    els.reveal.hidden = secret === null;
    if (secret === null) {
      els.secret.textContent = 'Senha antiga: não dá para ver. Troque abaixo para poder ver depois.';
      return;
    }
    els.secret.textContent = secretShown && secret !== undefined ? secret : '••••••';
    els.reveal.textContent = secretShown ? 'Ocultar' : 'Mostrar';
  }

  async function loadSecret() {
    secret = undefined;
    secretShown = false;
    paintSecret();
    try {
      secret = await Api.ownPassword();
    } catch {
      secret = undefined;
    }
    paintSecret();
  }

  const roleText = (u) => (u.dono ? 'Dono (administrador)' : u.admin ? 'Administrador' : 'Colaborador');

  function render() {
    const user = Api.user();
    els.chipName.textContent = user ? user.nome : '—';
    els.chip.classList.toggle('is-empty', !user);
    // A administração só aparece para quem é admin
    els.manage.hidden = !user?.admin;
    if (els.dialog.open && user) fill(user);
  }

  function fill(user) {
    els.name.textContent = user.nome;
    els.login.textContent = user.login;
    els.role.textContent = roleText(user);
  }

  /** Abre "Minha conta". */
  function choose() {
    const user = Api.user();
    if (!user) return Promise.resolve(null);
    fill(user);
    els.form.reset();
    els.password.type = 'password';
    els.toggle.textContent = 'Mostrar';
    els.error.textContent = '';
    loadSecret();
    UI.Modal.open(els.dialog);
    return Promise.resolve(Store.waiter());
  }

  /** Antes de uma ação: quem atende é sempre quem está logado. */
  const ensure = async () => Store.waiter();

  function bind() {
    UI.Modal.bind(els.dialog);
    els.chip.addEventListener('click', () => { choose(); });
    els.reveal.addEventListener('click', () => {
      secretShown = !secretShown;
      paintSecret();
    });
    // Ao fechar, a senha some da tela
    els.dialog.addEventListener('close', () => {
      secret = undefined;
      secretShown = false;
      paintSecret();
    });
    els.toggle.addEventListener('click', () => {
      const show = els.password.type === 'password';
      els.password.type = show ? 'text' : 'password';
      els.toggle.textContent = show ? 'Ocultar' : 'Mostrar';
      els.password.focus();
    });
    els.password.addEventListener('input', () => { els.error.textContent = ''; });
    els.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const value = els.password.value.trim();
      if (value.length < 6) {
        els.error.textContent = 'A senha precisa ter pelo menos 6 caracteres.';
        return;
      }
      UI.whileBusy(els.form.querySelector('[type="submit"]'), async () => {
        try {
          await Api.changeOwnPassword(value);
        } catch (err) {
          els.error.textContent = err.message;
          return;
        }
        els.form.reset();
        UI.Modal.close(els.dialog);
        UI.toast('Senha trocada. Seus outros aparelhos precisam entrar de novo.', { type: 'success', duration: 6000 });
      });
    });
    Store.subscribe(render);
  }

  bind();

  return { choose, ensure, render };
})();
