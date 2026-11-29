/* =========================================================
   Rotas da API e o nível de acesso de cada uma
     publico  ninguém precisa entrar
     dono     dono da plataforma
     equipe   qualquer usuário logado do bar
     admin    usuário logado que é administrador do bar

   Nas ações da operação, quem fez é sempre o usuário logado
   (o `garcomId` mandado pelo aparelho é ignorado).
   ========================================================= */

const V = require('./validar.js');

/* Máximo de erros a cada 10 minutos */
const MAX_PER_DEVICE_AND_LOGIN = 8;
const MAX_PER_DEVICE = 30;
const MAX_PER_LOGIN = 50;
const MAX_OWNER_PER_DEVICE = 5;
const MAX_OWNER_TOTAL = 30;

const TOO_MANY = 'Muitas tentativas. Aguarde alguns minutos e tente de novo.';

function createRoutes({ establishments, operation, owner, limiter }) {
  const wait = () => new Promise((r) => setTimeout(r, 400));

  /** Confere uma senha respeitando o limite de erros. */
  async function guarded(rules, wrongMessage, check, wrongStatus = 401) {
    if (limiter.blocked(rules)) V.fail(429, TOO_MANY);
    limiter.hit(rules);
    let result;
    try {
      result = await check();
    } catch (e) {
      // Acesso suspenso (a senha está certa) ou falha do servidor: não conta como senha errada
      limiter.forgive(rules);
      throw e;
    }
    if (!result) {
      await wait();
      V.fail(wrongStatus, wrongMessage);
    }
    limiter.forgive(rules);
    return result;
  }

  const routes = [];
  const route = (method, path, access, handler) => {
    const pattern = new RegExp(`^${path.replace(/:(\w+)/g, '(?<$1>[A-Za-z0-9_-]{1,64})')}$`);
    routes.push({ method, pattern, access, handler });
  };

  /* ---------- Público ---------- */
  route('GET', '/api/saude', 'publico', () => ({ ok: true }));

  route('POST', '/api/login', 'publico', ({ body, ip }) => {
    const login = String(body.usuario || '').trim().toLowerCase().slice(0, 40);
    const pair = `par:${ip}:${login}`;
    return guarded(
      [[pair, MAX_PER_DEVICE_AND_LOGIN], [`ip:${ip}`, MAX_PER_DEVICE], [`login:${login}`, MAX_PER_LOGIN]],
      'Usuário ou senha incorretos.',
      () => establishments.login(login, body.senha)
    );
  });

  route('POST', '/api/plataforma/login', 'publico', ({ body, ip }) => {
    if (!owner) V.fail(503, 'O painel está desligado: defina PLATAFORMA_SENHA no servidor.');
    return guarded(
      [[`dono:${ip}`, MAX_OWNER_PER_DEVICE], ['dono', MAX_OWNER_TOTAL]],
      'Usuário ou senha incorretos.',
      () => owner.login(body.usuario, body.senha)
    );
  });

  /* ---------- Dono da plataforma ---------- */
  route('GET', '/api/plataforma/estabelecimentos', 'dono', async () => ({
    estabelecimentos: await establishments.list(),
    ultimaCopia: await establishments.lastCopy()
  }));
  route('POST', '/api/plataforma/estabelecimentos', 'dono', ({ body }) => establishments.create(body));
  route('PATCH', '/api/plataforma/estabelecimentos/:id', 'dono', async ({ params, body }) => ({
    estabelecimento: await establishments.update(params.id, body)
  }));
  // Sem volta: pede de novo a senha do dono, com o mesmo limite de erros da entrada dele
  route('DELETE', '/api/plataforma/estabelecimentos/:id', 'dono', async ({ params, body, ip }) => {
    await guarded(
      [[`dono:${ip}`, MAX_OWNER_PER_DEVICE], ['dono', MAX_OWNER_TOTAL]],
      'Senha do painel incorreta.',
      () => owner.checkPassword(body.senha),
      403 // 401 faria a tela achar que a sessão do dono terminou
    );
    return establishments.remove(params.id, body.confirmacao);
  });
  route('GET', '/api/plataforma/estabelecimentos/:id', 'dono', ({ params }) => establishments.details(params.id));
  route('PUT', '/api/plataforma/estabelecimentos/:id/senha', 'dono',
    ({ params, body }) => establishments.setOwnerPassword(params.id, body.senha));

  /* ---------- Equipe (qualquer usuário logado) ---------- */
  route('GET', '/api/sessao', 'equipe', ({ est, user }) => ({
    estabelecimento: establishments.publicInfo(est),
    usuario: { id: user.id, nome: user.nome, login: user.login, admin: user.admin, dono: est.dono_id === user.id }
  }));

  route('GET', '/api/dados', 'equipe', ({ est, query }) => {
    const since = query.get('revisao');
    return operation.data(est.id, /^\d{1,15}$/.test(since || '') ? Number(since) : null);
  });

  // Consulta de eventos encerrados (filtro de meses) e das comandas de um evento antigo
  route('GET', '/api/eventos/encerrados', 'equipe',
    ({ est, query }) => operation.closedEvents(est.id, query.get('de'), query.get('ate')));
  route('GET', '/api/eventos/:id/comandas', 'equipe', ({ est, params }) => operation.eventTabs(est.id, params.id));

  route('GET', '/api/minha-senha', 'equipe', ({ user }) => establishments.ownPassword(user));
  route('PUT', '/api/minha-senha', 'equipe', ({ est, user, body }) => establishments.setOwnPassword(est, user, body.senha));

  // Quem fez a ação é sempre quem está logado
  const as = (user, body) => ({ ...body, garcomId: user.id });
  route('POST', '/api/comandas', 'equipe', ({ est, user, body }) => operation.openTab(est.id, as(user, body)));
  route('PATCH', '/api/comandas/:id', 'equipe',
    ({ est, user, params, body }) => operation.updateTab(est.id, params.id, as(user, body)));
  route('DELETE', '/api/comandas/:id', 'equipe',
    ({ est, user, params, body }) => operation.removeTab(est.id, params.id, as(user, body)));
  route('POST', '/api/comandas/:id/pedidos', 'equipe',
    ({ est, user, params, body }) => operation.addOrder(est.id, params.id, as(user, body)));
  route('POST', '/api/comandas/:id/pedidos/:pedido/cancelar', 'equipe',
    ({ est, user, params, body }) => operation.cancelOrder(est.id, params.id, params.pedido, as(user, body)));
  route('POST', '/api/comandas/:id/encerrar', 'equipe',
    ({ est, user, params, body }) => operation.closeTab(est.id, params.id, as(user, body)));
  route('POST', '/api/comandas/:id/reabrir', 'equipe',
    ({ est, user, params, body }) => operation.reopenTab(est.id, params.id, as(user, body)));

  /* ---------- Administradores do bar ---------- */
  route('GET', '/api/usuarios', 'admin', ({ est }) => operation.listUsers(est.id));
  route('POST', '/api/funcionarios', 'admin', ({ est, body }) => operation.addEmployee(est.id, body));
  route('PATCH', '/api/funcionarios/:id', 'admin', async ({ est, user, params, body }) => {
    const result = await operation.updateEmployee(est.id, params.id, body, user.id);
    // Trocou a própria senha: a sessão antiga caiu, então devolve uma nova
    if (params.id === user.id && body.senha !== undefined) result.token = await establishments.freshToken(est, user.id);
    return result;
  });

  route('POST', '/api/eventos', 'admin', ({ est, user, body }) => operation.addEvent(est.id, body, user.id));
  route('PATCH', '/api/eventos/:id', 'admin', ({ est, params, body }) => operation.updateEvent(est.id, params.id, body));
  route('DELETE', '/api/eventos/:id', 'admin', ({ est, params }) => operation.removeEvent(est.id, params.id));
  route('POST', '/api/eventos/:id/encerrar', 'admin',
    ({ est, user, params }) => operation.closeEvent(est.id, params.id, user.id));
  route('POST', '/api/eventos/:id/reabrir', 'admin', ({ est, params }) => operation.reopenEvent(est.id, params.id));

  route('GET', '/api/clientes', 'admin', ({ est }) => operation.listCustomers(est.id));
  route('POST', '/api/clientes', 'admin', ({ est, body }) => operation.addCustomer(est.id, body));
  route('PATCH', '/api/clientes/:id', 'admin',
    ({ est, params, body }) => operation.updateCustomer(est.id, params.id, body));

  route('POST', '/api/produtos', 'admin', ({ est, body }) => operation.addProduct(est.id, body));
  route('PATCH', '/api/produtos/:id', 'admin',
    ({ est, params, body }) => operation.updateProduct(est.id, params.id, body));
  route('DELETE', '/api/produtos/:id', 'admin', ({ est, params }) => operation.removeProduct(est.id, params.id));

  route('GET', '/api/gerencia/historico', 'admin',
    ({ est, query }) => operation.history(est.id, query.get('de'), query.get('ate'), query.get('abertas') === '1'));

  return routes;
}

module.exports = { createRoutes };
