/* =========================================================
   Dados na tela
   O servidor é a única fonte. A cada poucos segundos o aparelho
   pergunta se houve novidade (pelo número da revisão); depois de
   cada ação, busca os dados na hora.

   Quem atende é quem está logado neste aparelho. O evento em que o
   aparelho está trabalhando fica guardado nele.
   ========================================================= */

const Store = (() => {
  const POLL_MS = 4000;
  const USER_EVERY = 15;          // a cada tantas atualizações, confere o próprio usuário

  const listeners = new Set();
  const blank = () => ({ revision: null, employees: [], products: [], events: [], customers: [], clients: [] });
  const eventKey = () => `comanda:evento:${Api.establishment()?.id}`;
  let eventId = null;           // evento aberto neste aparelho (null = lista de eventos)
  // Encerrados mais antigos: os achados pelo filtro de meses e as comandas de quem entrou num deles
  const archive = { events: null, tabs: new Map(), loaded: new Map() };
  let state = blank();
  let timer = null;
  let ticks = 0;
  let generation = 0;           // muda ao sair: descarta respostas atrasadas
  let pending = Promise.resolve();

  const emit = () => listeners.forEach((fn) => fn(state));

  /* ---------- Do formato do servidor para o da tela ---------- */
  function toItems(orders) {
    const items = new Map();
    for (const o of orders) {
      const qty = o.quantidade - o.cancelada;
      if (!qty) continue;
      const key = Billing.norm(o.produto);
      if (!items.has(key)) items.set(key, { key, product: o.produto, qty: 0, orders: [] });
      const item = items.get(key);
      item.qty += qty;
      item.orders.push({ id: o.id, qty, at: o.criadoEm, waiterId: o.garcomId });
    }
    return [...items.values()];
  }

  const toPayment = (p) => p && {
    method: p.forma,
    totalCents: p.totalCentavos,
    missing: p.semPreco,
    items: p.itens.map((i) => ({
      product: i.produto, qty: i.quantidade, unitCents: i.unitarioCentavos, totalCents: i.totalCentavos
    }))
  };

  const toEvent = (e) => ({
    id: e.id, name: e.nome, start: e.inicio, end: e.fim, createdAt: e.criadaEm,
    closedAt: e.encerradaEm, closedBy: e.encerradaPor, total: e.comandas, open: e.abertas
  });
  const toCustomer = (c) => ({
    id: c.id, name: c.nome, cpf: c.cpf, phone: c.telefone, email: c.email, note: c.observacao, active: c.ativo
  });

  const toClient = (c) => ({
    id: c.id,
    eventId: c.eventoId,
    customerId: c.clienteId,
    name: c.cliente,
    cpf: c.cpf,
    table: c.mesa,
    waiterId: c.garcomId,
    createdAt: c.criadaEm,
    closedAt: c.encerradaEm,
    closedBy: c.encerradaPor,
    payment: toPayment(c.pagamento),
    items: toItems(c.pedidos)
  });

  const toAudit = (e) => ({
    id: e.id, at: e.quando, waiterId: e.garcomId, tabId: e.comandaId,
    name: e.cliente, table: e.mesa, removed: e.excluida
  });
  const toCancel = (e) => ({ ...toAudit(e), product: e.produto, qty: e.quantidade });
  const toReopen = (e) => ({
    ...toAudit(e),
    beforeCents: e.totalAntes,
    beforeMethod: e.formaAntes,
    afterCents: e.totalDepois,
    afterMethod: e.formaDepois,
    closedAgainAt: e.encerradaDeNovoEm,
    closedAgainBy: e.encerradaDeNovoPor
  });

  /** Equipe, preços e contas, vindos de /api/dados ou do histórico. */
  const fromServer = (data) => ({
    employees: data.funcionarios.map((f) => ({ id: f.id, name: f.nome, active: f.ativo, admin: !!f.admin })),
    products: data.produtos.map((p) => ({ id: p.id, name: p.nome, priceCents: p.precoCentavos, price: p.precoCentavos / 100 })),
    events: (data.eventos || []).map(toEvent),
    customers: (data.clientes || []).map(toCustomer),
    clients: data.comandas.map(toClient),
    // Só o histórico da gerência traz o que foi cancelado e reaberto
    cancels: (data.cancelamentos || []).map(toCancel),
    reopens: (data.reaberturas || []).map(toReopen)
  });

  function apply(data) {
    if (data.semMudancas || (state.revision !== null && data.revisao < state.revision)) return;
    state = { revision: data.revisao, ...fromServer(data) };
    emit();
  }

  /** Busca as novidades. As buscas entram em fila, para uma resposta antiga não passar na frente. */
  function refresh() {
    const run = pending.catch(() => {}).then(async () => {
      if (!Api.hasSession()) return;
      const mine = generation;
      const since = state.revision === null ? '' : `?revisao=${state.revision}`;
      try {
        const data = await Api.request('GET', `/api/dados${since}`);
        if (mine === generation) apply(data);
      } catch (e) {
        if (e.status === 403 && mine === generation) Api.block(e.message);
        throw e;
      }
    });
    pending = run;
    return run;
  }

  const quietRefresh = () => refresh().catch(() => {});

  function schedule() {
    clearTimeout(timer);
    const mine = generation;
    timer = setTimeout(async () => {
      if (!document.hidden) await quietRefresh();
      // O admin pode ter mudado o nome ou o papel desta pessoa
      if (!document.hidden && ++ticks % USER_EVERY === 0 && mine === generation) {
        const before = Api.isAdmin();
        await Api.refreshUser().catch(() => {});
        if (before !== Api.isAdmin()) emit();
      }
      if (mine === generation) schedule();
    }, POLL_MS);
  }

  /* ---------- Ações ---------- */

  /**
   * Envia uma ação e atualiza a tela, tenha dado certo ou não (um erro costuma
   * significar que outro aparelho mudou a conta).
   */
  async function send(method, url, body, options = {}) {
    try {
      return await Api.request(method, url, { body, retry: 2, ...options });
    } catch (e) {
      if (e.status === 403 && !e.noPermission) Api.block(e.message);
      throw e;
    } finally {
      await quietRefresh();
    }
  }

  const tabUrl = (id, rest = '') => `/api/comandas/${id}${rest}`;
  // O servidor usa quem está logado; o garcomId vai só para o formato antigo continuar igual
  const asWaiter = (body = {}) => ({ ...body, garcomId: Api.user()?.id });

  const tabBody = ({ customerId, table, responsibleId }) => asWaiter({
    clienteId: customerId, mesa: table, responsavelId: responsibleId
  });
  const eventBody = ({ name, start, end, noTime }) => (noTime
    ? { nome: name, semHorario: true }
    : { nome: name, inicio: start, fim: end });
  const customerBody = ({ name, cpf, phone, email, note, active }) => ({
    nome: name, cpf, telefone: phone, email, observacao: note, ativo: active
  });

  const findEmployee = (id) => state.employees.find((e) => e.id === id);

  return {
    fromServer,
    subscribe: (fn) => { listeners.add(fn); },
    get: () => state,
    isLoaded: () => state.revision !== null,
    getClient: (id) => state.clients.find((c) => c.id === id),
    products: () => state.products,

    /** Conta com valores (aberta: preços de agora; encerrada: os do pagamento). */
    billOf: (client) => Billing.bill(client, state.products),

    start() {
      ticks = 0;
      eventId = null;
      archive.events = null;
      archive.tabs.clear();
      archive.loaded.clear();
      try { eventId = localStorage.getItem(eventKey()); } catch { /* ignora */ }
      schedule();
      Api.refreshUser().then(emit, () => {});
      return quietRefresh();
    },

    stop() {
      generation += 1;
      clearTimeout(timer);
      state = blank();
      eventId = null;
      emit();
    },

    refresh: quietRefresh,

    /* ---------- Quem está atendendo: quem está logado ---------- */
    activeEmployees: () => state.employees.filter((e) => e.active),
    employeeName: (id) => findEmployee(id)?.name || '—',
    waiter: () => {
      const user = Api.user();
      if (!user) return null;
      return findEmployee(user.id) || { id: user.id, name: user.nome, active: true, admin: user.admin };
    },

    /* ---------- Eventos ---------- */
    events: () => state.events,
    /** O evento aberto neste aparelho (da lista ou de um encerrado antigo que foi carregado). */
    currentEvent: () => state.events.find((e) => e.id === eventId) || archive.loaded.get(eventId) || null,
    eventId: () => eventId,
    /** Só as comandas do evento aberto. Encerrado: as carregadas ao entrar nele. */
    eventClients() {
      const ev = state.events.find((e) => e.id === eventId) || archive.loaded.get(eventId);
      if (ev?.closedAt && archive.tabs.has(eventId)) return archive.tabs.get(eventId);
      return state.clients.filter((c) => c.eventId === eventId);
    },
    /** Busca as comandas de um evento (encerrado há mais de 24 horas não vem na atualização). */
    async loadEvent(id) {
      const data = await Api.request('GET', `/api/eventos/${id}/comandas`, { retry: 1 });
      archive.loaded.set(id, toEvent(data.evento));
      archive.tabs.set(id, data.comandas.map(toClient));
      emit();
    },
    /** Encerrados num período de meses (null = volta para o último mês). */
    async searchClosed(de, ate) {
      if (!de) {
        archive.events = null;
        emit();
        return null;
      }
      const params = new URLSearchParams({ de, ate });
      const data = await Api.request('GET', `/api/eventos/encerrados?${params}`, { retry: 1 });
      archive.events = data.eventos.map(toEvent);
      emit();
      return archive.events;
    },
    archivedEvents: () => archive.events,
    hasEventTabs: (id) => archive.tabs.has(id),
    setEvent(id) {
      eventId = id;
      try {
        if (id) localStorage.setItem(eventKey(), id);
        else localStorage.removeItem(eventKey());
      } catch { /* ignora */ }
      emit();
    },
    addEvent: (id, fields) => send('POST', '/api/eventos', { id, ...eventBody(fields) }),
    updateEvent: (id, fields) => send('PATCH', `/api/eventos/${id}`, eventBody(fields), { retry: 0 }),
    closeEvent: (id) => send('POST', `/api/eventos/${id}/encerrar`),
    async reopenEvent(id) {
      // Reaberto: as comandas voltam a vir na atualização
      archive.tabs.delete(id);
      archive.loaded.delete(id);
      if (archive.events) archive.events = archive.events.filter((e) => e.id !== id);
      return send('POST', `/api/eventos/${id}/reabrir`);
    },
    removeEvent: (id) => send('DELETE', `/api/eventos/${id}`, undefined, { retry: 0 }),

    /* ---------- Clientes fixos ---------- */
    customers: () => state.customers,
    listCustomers: () => Api.request('GET', '/api/clientes', { retry: 1 }),
    addCustomer: (id, fields) => send('POST', '/api/clientes', { id, ...customerBody(fields) }),
    updateCustomer: (id, fields) => send('PATCH', `/api/clientes/${id}`, customerBody(fields), { retry: 0 }),

    /* ---------- Contas e pedidos ---------- */
    openTab: (id, fields) => send('POST', '/api/comandas', { id, eventoId: eventId, ...tabBody(fields) }),
    updateTab: (id, fields) => send('PATCH', tabUrl(id), tabBody(fields)),
    removeTab: (id) => send('DELETE', tabUrl(id), asWaiter(), { retry: 0 }),

    addOrder: (tabId, id, product, qty) => send(
      'POST', tabUrl(tabId, '/pedidos'), asWaiter({ id, produto: product, quantidade: qty })
    ),
    cancelUnit: (tabId, orderId) => send(
      'POST', tabUrl(tabId, `/pedidos/${orderId}/cancelar`), asWaiter({ id: Api.newId(), quantidade: 1 })
    ),

    closeTab: (id, method, totalCents) => send(
      'POST', tabUrl(id, '/encerrar'), asWaiter({ forma: method, totalEsperadoCentavos: totalCents })
    ),
    reopenTab: (id) => send('POST', tabUrl(id, '/reabrir'), asWaiter()),

    /* ---------- Administração ---------- */
    users: () => Api.request('GET', '/api/usuarios', { retry: 1 }),
    addEmployee: (id, { name, login, password, admin }) => send(
      'POST', '/api/funcionarios', { id, nome: name, login, senha: password, admin }
    ),
    async updateEmployee(id, { name, login, password, admin, active }) {
      const data = await send('PATCH', `/api/funcionarios/${id}`, {
        nome: name, login, senha: password, admin, ativo: active
      }, { retry: 0 });
      // Trocou a própria senha: o servidor manda a sessão nova
      if (data.token) Api.setToken(data.token);
      return data;
    },
    addProduct: (id, name, priceCents) => send(
      'POST', '/api/produtos', { id, nome: name, precoCentavos: priceCents }
    ),
    updateProduct: (id, name, priceCents) => send(
      'PATCH', `/api/produtos/${id}`, { nome: name, precoCentavos: priceCents }
    ),
    removeProduct: (id) => send('DELETE', `/api/produtos/${id}`, undefined, { retry: 0 })
  };
})();
