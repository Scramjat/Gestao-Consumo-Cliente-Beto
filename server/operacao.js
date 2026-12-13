/* =========================================================
   Operação do dia a dia: equipe, produtos, comandas e pedidos

   Cada ação grava só o que ela mudou. Preços, totais e
   permissões são decididos aqui, nunca no aparelho.

   Toda gravação passa por mutate(), que primeiro aumenta a
   revisão do estabelecimento. Isso trava a linha dele até o fim
   da transação: as gravações de um mesmo estabelecimento entram
   em fila (dois garçons nunca se sobrescrevem) e os aparelhos
   sabem que precisam atualizar a tela.

   TODA consulta filtra por estabelecimento_id, que vem sempre da
   sessão e nunca do que o aparelho mandou.
   ========================================================= */

const Billing = require('../assets/js/billing.js');
const Utils = require('../assets/js/utils.js');
const V = require('./validar.js');
const U = require('./usuarios.js');
const Audit = require('./auditoria.js');

const RECENT_CLOSED_MS = 24 * 3600 * 1000;
const MAX_HISTORY_MS = 367 * 24 * 3600 * 1000;
const MAX_PRICE_CENTS = 10000000;   // R$ 100.000,00
const MAX_QTY = 999;
const MAX_EVENT_MS = 48 * 3600 * 1000;    // um evento dura no máximo 2 dias
const PENDING_MS = 24 * 3600 * 1000;      // 24h depois do início (ou da criação, sem horário): pendente
const CLOSED_SHOWN_MS = 30 * 24 * 3600 * 1000;   // encerrados que a tela mostra sem filtro
const MAX_ARCHIVE_MS = 25 * 31 * 24 * 3600 * 1000;   // filtro de encerrados: até uns 2 anos

const iso = (d) => (d ? new Date(d).toISOString() : null);
const json = (value) => (typeof value === 'string' ? JSON.parse(value) : value);

const toEmployee = (r) => ({ id: r.id, nome: r.nome, ativo: r.ativo, admin: r.admin });
const toProduct = (r) => ({ id: r.id, nome: r.nome, precoCentavos: r.preco_centavos });
const toOrder = (r) => ({
  id: r.id,
  produto: r.produto,
  quantidade: r.quantidade,
  cancelada: r.cancelada,
  garcomId: r.garcom_id,
  criadoEm: iso(r.criado_em)
});
const toEvent = (r) => ({
  id: r.id,
  nome: r.nome,
  inicio: iso(r.inicio),
  fim: iso(r.fim),
  criadaEm: iso(r.criada_em),
  criadaPor: r.criada_por,
  encerradaEm: iso(r.encerrada_em),
  encerradaPor: r.encerrada_por || null,
  comandas: r.total ?? 0,
  abertas: r.abertas ?? 0
});

/** Evento com quantas comandas tem e quantas estão abertas. */
const NIGHTS = `SELECT n.*,
    (SELECT count(*) FROM comandas t WHERE t.estabelecimento_id = n.estabelecimento_id AND t.noite_id = n.id)::int AS total,
    (SELECT count(*) FROM comandas t WHERE t.estabelecimento_id = n.estabelecimento_id AND t.noite_id = n.id
       AND t.encerrada_em IS NULL)::int AS abertas
  FROM noites n`;
const toCustomer = (r) => ({
  id: r.id,
  nome: r.nome,
  cpf: r.cpf,
  telefone: r.telefone,
  email: r.email,
  observacao: r.observacao,
  ativo: r.ativo
});
const toTab = (r, orders) => ({
  id: r.id,
  eventoId: r.noite_id,
  clienteId: r.cliente_id,
  cliente: r.cliente,
  cpf: r.cpf,
  mesa: r.mesa,
  garcomId: r.garcom_id,
  abertaPor: r.aberta_por,
  criadaEm: iso(r.criada_em),
  encerradaEm: iso(r.encerrada_em),
  encerradaPor: r.encerrada_por || null,
  pagamento: r.pagamento ? json(r.pagamento) : null,
  pedidos: orders
});

const tableField = (value) => V.text(value, { field: 'Mesa', max: 20 });

function cpfField(value) {
  const cpf = Utils.onlyDigits(V.text(value, { field: 'CPF', max: 20 }));
  if (cpf && !Utils.isValidCPF(cpf)) V.fail(400, 'CPF inválido.');
  return cpf;
}

/** Cadastro de cliente: só o nome é obrigatório. */
function customerFields(body, current = {}) {
  const pick = (key, check) => (body[key] === undefined ? current[key] ?? '' : check(body[key]));
  return {
    nome: pick('nome', (v) => V.text(v, { field: 'Nome do cliente', min: 2, max: 80 })),
    cpf: pick('cpf', cpfField),
    telefone: pick('telefone', (v) => V.phone(v)),
    email: pick('email', V.email),
    observacao: pick('observacao', (v) => V.text(v, { field: 'Observação', max: 200 }))
  };
}

function moment(value, field) {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  if (Number.isNaN(ms)) V.fail(400, `${field}: data e hora inválidas.`);
  return new Date(ms);
}

/**
 * Nome e, se informados, início e fim. `semHorario: true` apaga a data e os
 * horários. O fim é depois do início, no máximo 2 dias.
 */
function eventFields(body, current = {}) {
  const nome = body.nome === undefined ? current.nome : V.text(body.nome, { field: 'Nome do evento', min: 2, max: 80 });
  if (!nome) V.fail(400, 'Digite o nome do evento.');
  if (body.semHorario !== undefined && typeof body.semHorario !== 'boolean') V.fail(400, 'Horário: valor inválido.');
  if (body.semHorario === true) return { nome, inicio: null, fim: null };
  const inicio = body.inicio === undefined ? current.inicio ?? null : moment(body.inicio, 'Início');
  const fim = body.fim === undefined ? current.fim ?? null : moment(body.fim, 'Fim');
  if (!inicio !== !fim) V.fail(400, 'Informe o início e o fim, ou marque que não quer informar.');
  if (inicio && fim <= inicio) V.fail(400, 'O fim precisa ser depois do início.');
  if (inicio && fim - inicio > MAX_EVENT_MS) V.fail(400, 'Um evento dura no máximo 2 dias.');
  return { nome, inicio, fim };
}

/** 24 horas depois do início (sem horário, da criação) o evento aberto vira pendente. */
const isPending = (night, now = Date.now()) => !night.encerrada_em
  && now - new Date(night.inicio || night.criada_em).getTime() > PENDING_MS;

const productName = (value) => V.text(value, { field: 'Produto', min: 2, max: 80 });
const employeeName = (value) => V.text(value, { field: 'Nome do funcionário', min: 2, max: 40 });
const price = (value) => V.integer(value, { field: 'Preço em centavos', min: 0, max: MAX_PRICE_CENTS });

function createOperation({ db, secret }) {
  function mutate(est, work) {
    return db.tx(async (c) => {
      const { rows } = await c.query(
        'UPDATE estabelecimentos SET revisao = revisao + 1 WHERE id = $1 RETURNING revisao', [est]
      );
      const result = await work(c);
      return { revisao: Number(rows[0].revisao), ...result };
    });
  }

  const one = async (c, sql, params) => (await c.query(sql, params)).rows[0] || null;

  const findEmployee = (c, est, id) => one(
    c, 'SELECT * FROM funcionarios WHERE estabelecimento_id = $1 AND id = $2', [est, id]
  );

  /** O funcionário que está fazendo a ação (ou ficando responsável) precisa estar ativo. */
  async function activeEmployee(c, est, id, field = 'Quem está atendendo') {
    const found = await findEmployee(c, est, V.id(id, field));
    if (!found || !found.ativo) V.fail(400, `${field}: escolha um funcionário ativo.`);
    return found;
  }

  const findTab = (c, est, id) => one(c, 'SELECT * FROM comandas WHERE estabelecimento_id = $1 AND id = $2', [est, id]);

  const requiredTab = async (c, est, id) => (await findTab(c, est, id)) || V.fail(404, 'Conta não encontrada.');

  /** A conta, desde que ainda esteja aberta. */
  async function stillOpen(c, est, id) {
    const tab = await requiredTab(c, est, id);
    if (tab.encerrada_em) V.fail(409, 'Essa conta já foi encerrada.');
    return tab;
  }

  const tabOrders = async (c, est, tabId) => (await c.query(
    'SELECT * FROM pedidos WHERE estabelecimento_id = $1 AND comanda_id = $2 ORDER BY criado_em, id', [est, tabId]
  )).rows;

  const productRows = async (c, est) => (await c.query(
    'SELECT * FROM produtos WHERE estabelecimento_id = $1 AND ativo ORDER BY nome_chave', [est]
  )).rows;

  const tabView = async (c, est, id) => toTab(await requiredTab(c, est, id), (await tabOrders(c, est, id)).map(toOrder));

  const record = (c, est, { id = V.newId(), tipo, comandaId = null, garcomId = null, detalhes = null }) => c.query(
    // clock_timestamp: hora da gravação, já na vez dela na fila, para a ordem ser a real
    `INSERT INTO eventos (estabelecimento_id, id, tipo, comanda_id, garcom_id, detalhes, criado_em)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, clock_timestamp())`,
    [est, id, tipo, comandaId, garcomId, JSON.stringify(detalhes)]
  );

  /** Conta aberta: uma linha por produto, com os preços de agora. */
  async function billFor(c, est, tabId) {
    const items = new Map();
    for (const o of await tabOrders(c, est, tabId)) {
      const qty = o.quantidade - o.cancelada;
      if (!qty) continue;
      const item = items.get(o.produto_chave) || { product: o.produto, qty: 0 };
      item.qty += qty;
      items.set(o.produto_chave, item);
    }
    const products = (await productRows(c, est)).map((p) => ({ name: p.nome, price: p.preco_centavos / 100 }));
    return Billing.bill({ items: [...items.values()] }, products);
  }

  /** Nomes (ou logins) repetidos viram um erro claro. */
  async function unique(message, work) {
    try {
      return await work();
    } catch (e) {
      if (e.code === '23505' && /login/.test(e.constraint || '')) U.loginTaken(e);
      if (e.code === '23505') V.fail(409, message);
      throw e;
    }
  }

  /* ---------- Leitura ---------- */

  /**
   * O que a tela precisa: equipe, preços, contas abertas e as encerradas nas
   * últimas 24 horas. Se nada mudou desde `since`, devolve só a revisão.
   */
  function data(est, since) {
    return db.snapshot(async (c) => {
      const revisao = Number((await one(c, 'SELECT revisao FROM estabelecimentos WHERE id = $1', [est])).revisao);
      if (since !== null && since === revisao) return { revisao, semMudancas: true };

      // Eventos abertos e os encerrados no último mês (com as contagens). As comandas vêm só dos
      // abertos e dos encerrados nas últimas 24 horas; as dos mais antigos, quando alguém entra nele.
      const cutoff = new Date(Date.now() - RECENT_CLOSED_MS).toISOString();
      const shownSince = new Date(Date.now() - CLOSED_SHOWN_MS).toISOString();
      const visible = 'n.estabelecimento_id = $1 AND (n.encerrada_em IS NULL OR n.encerrada_em >= $2)';
      const inVisible = `JOIN noites n ON n.estabelecimento_id = t.estabelecimento_id AND n.id = t.noite_id WHERE ${visible}`;
      const employees = await c.query(
        'SELECT * FROM funcionarios WHERE estabelecimento_id = $1 ORDER BY nome_chave', [est]
      );
      const products = await productRows(c, est);
      const nights = await c.query(`${NIGHTS} WHERE ${visible} ORDER BY n.criada_em, n.id`, [est, shownSince]);
      const tabs = await c.query(`SELECT t.* FROM comandas t ${inVisible} ORDER BY t.criada_em, t.id`, [est, cutoff]);
      const orders = await c.query(
        `SELECT p.* FROM pedidos p
           JOIN comandas t ON t.estabelecimento_id = p.estabelecimento_id AND t.id = p.comanda_id
           ${inVisible} ORDER BY p.criado_em, p.id`,
        [est, cutoff]
      );
      const customers = await c.query(
        'SELECT * FROM clientes WHERE estabelecimento_id = $1 AND ativo ORDER BY nome_chave, id', [est]
      );
      return {
        revisao,
        funcionarios: employees.rows.map(toEmployee),
        produtos: products.map(toProduct),
        eventos: nights.rows.map(toEvent),
        clientes: customers.rows.map(toCustomer),
        comandas: groupTabs(tabs.rows, orders.rows)
      };
    });
  }

  function groupTabs(tabs, orders) {
    const byTab = new Map(tabs.map((t) => [t.id, []]));
    for (const o of orders) byTab.get(o.comanda_id)?.push(toOrder(o));
    return tabs.map((t) => toTab(t, byTab.get(t.id)));
  }

  /**
   * Gerência: contas encerradas num período (base do faturamento). Com
   * `includeOpen`, traz também as abertas, na mesma leitura, para uma conta
   * encerrada nesse instante não sumir nem aparecer duas vezes no relatório.
   */
  function history(est, de, ate, includeOpen = false) {
    const from = Date.parse(de);
    const to = Date.parse(ate);
    if (Number.isNaN(from) || Number.isNaN(to) || to <= from) V.fail(400, 'Período inválido.');
    if (to - from > MAX_HISTORY_MS) V.fail(400, 'Escolha um período de no máximo 1 ano.');
    const params = [est, new Date(from).toISOString(), new Date(to).toISOString()];
    const closed = '(t.encerrada_em >= $2 AND t.encerrada_em < $3)';
    const where = `t.estabelecimento_id = $1 AND (${closed}${includeOpen ? ' OR t.encerrada_em IS NULL' : ''})`;
    return db.snapshot(async (c) => {
      const employees = await c.query(
        'SELECT * FROM funcionarios WHERE estabelecimento_id = $1 ORDER BY nome_chave', [est]
      );
      const products = await productRows(c, est);
      const tabs = await c.query(`SELECT t.* FROM comandas t WHERE ${where} ORDER BY t.criada_em, t.id`, params);
      const orders = await c.query(
        `SELECT p.* FROM pedidos p
           JOIN comandas t ON t.estabelecimento_id = p.estabelecimento_id AND t.id = p.comanda_id
          WHERE ${where} ORDER BY p.criado_em, p.id`,
        params
      );
      const events = await c.query(Audit.SQL, params);
      // Nome do evento de cada comanda, para a planilha
      const nights = await c.query(
        `SELECT n.id, n.nome FROM noites n
          WHERE n.estabelecimento_id = $1 AND n.id IN (SELECT t.noite_id FROM comandas t WHERE ${where})`,
        params
      );
      return {
        funcionarios: employees.rows.map(toEmployee),
        produtos: products.map(toProduct),
        eventos: nights.rows.map((n) => ({ id: n.id, nome: n.nome })),
        comandas: groupTabs(tabs.rows, orders.rows),
        ...Audit.summarize(events.rows)
      };
    });
  }

  /* ---------- Equipe e usuários (só admin) ---------- */
  const DUPLICATE_EMPLOYEE = 'Já existe um funcionário ativo com esse nome.';

  const flag = (value, field) => {
    if (value !== undefined && typeof value !== 'boolean') V.fail(400, `${field}: valor inválido.`);
    return value;
  };

  /** A equipe com login, senha (para o admin ver) e quem está online. */
  function listUsers(est) {
    return db.snapshot(async (c) => {
      const owner = await one(c, 'SELECT dono_id FROM estabelecimentos WHERE id = $1', [est]);
      const { rows } = await c.query(
        'SELECT * FROM funcionarios WHERE estabelecimento_id = $1 ORDER BY ativo DESC, nome_chave', [est]
      );
      return { usuarios: rows.map((r) => U.adminView(r, owner, secret)) };
    });
  }

  /** Cria um usuário com login e senha. Admin tem o mesmo poder do dono. */
  async function addEmployee(est, body) {
    const id = V.id(body.id);
    const nome = employeeName(body.nome);
    const login = U.validLogin(body.login);
    const { hash, cripto } = await U.credentials(U.validPassword(body.senha), secret);
    const admin = flag(body.admin, 'Administrador') === true;
    return unique(DUPLICATE_EMPLOYEE, () => mutate(est, async (c) => {
      let found = await findEmployee(c, est, id);
      if (!found) {
        await c.query(
          `INSERT INTO funcionarios (estabelecimento_id, id, nome, nome_chave, login, senha_hash, senha_cripto, admin)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [est, id, nome, Billing.norm(nome), login, hash, cripto, admin]
        );
        found = await findEmployee(c, est, id);
      }
      return { funcionario: toEmployee(found) };
    }));
  }

  /**
   * Muda nome, login, senha, admin ou situação. Funcionário nunca é apagado, só
   * desativado: o histórico continua com o nome dele. Trocar a senha (ou
   * desativar) desconecta a pessoa. Ninguém tira o próprio acesso nem o do dono.
   */
  async function updateEmployee(est, id, body, actorId) {
    const ativo = flag(body.ativo, 'Situação');
    const admin = flag(body.admin, 'Administrador');
    const login = body.login === undefined ? undefined : U.validLogin(body.login);
    const creds = body.senha === undefined ? null : await U.credentials(U.validPassword(body.senha), secret);
    return unique(DUPLICATE_EMPLOYEE, () => mutate(est, async (c) => {
      const found = (await findEmployee(c, est, id)) || V.fail(404, 'Funcionário não encontrado.');
      const { dono_id: ownerId } = await one(c, 'SELECT dono_id FROM estabelecimentos WHERE id = $1', [est]);
      const losing = ativo === false || admin === false;
      if (losing && id === ownerId) V.fail(400, 'O dono do bar não pode ser desativado nem deixar de ser administrador.');
      if (losing && id === actorId) V.fail(400, 'Você não pode desativar nem tirar o administrador de você mesmo.');
      if (login && !found.senha_hash && !creds) V.fail(400, 'Defina também uma senha para esse login.');

      const next = {
        nome: body.nome === undefined ? found.nome : employeeName(body.nome),
        login: login ?? found.login,
        ativo: ativo ?? found.ativo,
        admin: admin ?? found.admin
      };
      await c.query(
        `UPDATE funcionarios SET nome = $3, nome_chave = $4, ativo = $5, login = $6, admin = $7,
           senha_hash = COALESCE($8, senha_hash), senha_cripto = COALESCE($9, senha_cripto),
           versao_sessao = versao_sessao + $10
         WHERE estabelecimento_id = $1 AND id = $2`,
        [
          est, id, next.nome, Billing.norm(next.nome), next.ativo, next.login, next.admin,
          creds?.hash ?? null, creds?.cripto ?? null, creds || (found.ativo && !next.ativo) ? 1 : 0
        ]
      );
      // O login do dono é também o identificador do bar no painel da plataforma
      if (id === ownerId && next.login !== found.login) {
        await c.query('UPDATE estabelecimentos SET login = $2 WHERE id = $1', [est, next.login]);
      }
      return { funcionario: toEmployee(await findEmployee(c, est, id)) };
    }));
  }

  /* ---------- Produtos e preços (gerência) ---------- */
  const DUPLICATE_PRODUCT = 'Já existe um produto com esse nome.';

  const findProduct = (c, est, id) => one(c, 'SELECT * FROM produtos WHERE estabelecimento_id = $1 AND id = $2', [est, id]);

  async function requiredProduct(c, est, id) {
    const found = await findProduct(c, est, id);
    if (!found || !found.ativo) V.fail(404, 'Produto não encontrado.');
    return found;
  }

  function addProduct(est, body) {
    const id = V.id(body.id);
    const nome = productName(body.nome);
    const cents = price(body.precoCentavos);
    return unique(DUPLICATE_PRODUCT, () => mutate(est, async (c) => {
      let found = await findProduct(c, est, id);
      if (!found) {
        await c.query(
          'INSERT INTO produtos (estabelecimento_id, id, nome, nome_chave, preco_centavos) VALUES ($1, $2, $3, $4, $5)',
          [est, id, nome, Billing.norm(nome), cents]
        );
        found = await findProduct(c, est, id);
      }
      return { produto: toProduct(found) };
    }));
  }

  function updateProduct(est, id, body) {
    return unique(DUPLICATE_PRODUCT, () => mutate(est, async (c) => {
      const found = await requiredProduct(c, est, id);
      const nome = body.nome === undefined ? found.nome : productName(body.nome);
      const cents = body.precoCentavos === undefined ? found.preco_centavos : price(body.precoCentavos);
      await c.query(
        `UPDATE produtos SET nome = $3, nome_chave = $4, preco_centavos = $5
          WHERE estabelecimento_id = $1 AND id = $2`,
        [est, id, nome, Billing.norm(nome), cents]
      );
      return { produto: toProduct(await findProduct(c, est, id)) };
    }));
  }

  function removeProduct(est, id) {
    return mutate(est, async (c) => {
      await requiredProduct(c, est, id);
      await c.query('UPDATE produtos SET ativo = false WHERE estabelecimento_id = $1 AND id = $2', [est, id]);
      return {};
    });
  }

  /* ---------- Comandas (contas dos clientes) ---------- */

  /** O evento precisa existir, ter começado e não estar encerrado. */
  async function runningNight(c, est, id) {
    const night = (await one(c, 'SELECT * FROM noites WHERE estabelecimento_id = $1 AND id = $2', [est, id]))
      || V.fail(404, 'Evento não encontrado.');
    if (night.encerrada_em) V.fail(409, 'Este evento está encerrado.');
    if (night.inicio && new Date(night.inicio) > new Date()) V.fail(409, 'Este evento ainda não começou. Abra as comandas a partir do horário de início.');
    if (isPending(night)) V.fail(409, 'Este evento passou de 24 horas e está pendente: não abre comanda nova. Encerre as contas e o evento, ou crie um evento novo.');
    return night;
  }

  /** Só cliente cadastrado (e ativo) recebe comanda, uma aberta por evento. */
  async function customerForTab(c, est, customerId, nightId, tabId = null) {
    const customer = await one(
      c, 'SELECT * FROM clientes WHERE estabelecimento_id = $1 AND id = $2', [est, V.id(customerId, 'Cliente')]
    );
    if (!customer || !customer.ativo) V.fail(400, 'Escolha um cliente cadastrado.');
    const other = await one(
      c,
      `SELECT 1 FROM comandas WHERE estabelecimento_id = $1 AND noite_id = $2 AND cliente_id = $3
          AND encerrada_em IS NULL AND id <> $4`,
      [est, nightId, customer.id, tabId || '']
    );
    if (other) V.fail(409, `${customer.nome} já tem uma comanda aberta neste evento.`);
    return customer;
  }

  /** Abre uma conta. O responsável é quem abriu, a menos que escolham outro. */
  function openTab(est, body) {
    const id = V.id(body.id);
    const mesa = tableField(body.mesa);
    const nightId = V.id(body.eventoId, 'Evento');
    return mutate(est, async (c) => {
      if (!(await findTab(c, est, id))) {
        const actor = await activeEmployee(c, est, body.garcomId);
        const night = await runningNight(c, est, nightId);
        const customer = await customerForTab(c, est, body.clienteId, night.id);
        const waiter = body.responsavelId === undefined
          ? actor
          : await activeEmployee(c, est, body.responsavelId, 'Garçom responsável');
        await c.query(
          `INSERT INTO comandas (estabelecimento_id, id, cliente, cpf, mesa, garcom_id, aberta_por, noite_id, cliente_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [est, id, customer.nome, customer.cpf, mesa, waiter.id, actor.id, night.id, customer.id]
        );
      }
      return { comanda: await tabView(c, est, id) };
    });
  }

  function updateTab(est, id, body) {
    return mutate(est, async (c) => {
      const tab = await stillOpen(c, est, id);
      const actor = await activeEmployee(c, est, body.garcomId);
      const f = { cliente: tab.cliente, cpf: tab.cpf, mesa: body.mesa === undefined ? tab.mesa : tableField(body.mesa) };
      let customerId = tab.cliente_id;
      if (body.clienteId !== undefined && body.clienteId !== tab.cliente_id) {
        const customer = await customerForTab(c, est, body.clienteId, tab.noite_id, id);
        Object.assign(f, { cliente: customer.nome, cpf: customer.cpf });
        customerId = customer.id;
      }
      let waiterId = tab.garcom_id;
      if (body.responsavelId !== undefined && body.responsavelId !== waiterId) {
        waiterId = (await activeEmployee(c, est, body.responsavelId, 'Garçom responsável')).id;
        await record(c, est, {
          tipo: 'responsavel', comandaId: id, garcomId: actor.id, detalhes: { de: tab.garcom_id, para: waiterId }
        });
      }
      await c.query(
        `UPDATE comandas SET cliente = $3, cpf = $4, mesa = $5, garcom_id = $6, cliente_id = $7
          WHERE estabelecimento_id = $1 AND id = $2`,
        [est, id, f.cliente, f.cpf, f.mesa, waiterId, customerId]
      );
      return { comanda: await tabView(c, est, id) };
    });
  }

  /** Só dá para excluir quem não consumiu nada. */
  function removeTab(est, id, body) {
    return mutate(est, async (c) => {
      const tab = await stillOpen(c, est, id);
      const actor = await activeEmployee(c, est, body.garcomId);
      if ((await tabOrders(c, est, id)).some((o) => o.quantidade > o.cancelada)) {
        V.fail(409, 'Só é possível excluir uma conta sem consumo.');
      }
      await record(c, est, {
        tipo: 'excluir', comandaId: id, garcomId: actor.id, detalhes: { cliente: tab.cliente, mesa: tab.mesa }
      });
      await c.query('DELETE FROM comandas WHERE estabelecimento_id = $1 AND id = $2', [est, id]);
      return {};
    });
  }

  /* ---------- Pedidos ---------- */
  function addOrder(est, tabId, body) {
    const id = V.id(body.id);
    const nome = productName(body.produto);
    const qty = V.integer(body.quantidade, { field: 'Quantidade', min: 1, max: MAX_QTY });
    return mutate(est, async (c) => {
      const previous = await one(c, 'SELECT comanda_id FROM pedidos WHERE estabelecimento_id = $1 AND id = $2', [est, id]);
      if (previous) {
        // Reenvio do mesmo pedido: já está gravado
        if (previous.comanda_id !== tabId) V.fail(409, 'Esse identificador já foi usado em outra conta.');
      } else {
        await stillOpen(c, est, tabId);
        const actor = await activeEmployee(c, est, body.garcomId);
        await c.query(
          `INSERT INTO pedidos (estabelecimento_id, id, comanda_id, produto, produto_chave, quantidade, garcom_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [est, id, tabId, nome, Billing.norm(nome), qty, actor.id]
        );
      }
      return { comanda: await tabView(c, est, tabId) };
    });
  }

  /** Corrige um pedido. Nada é apagado: fica registrado quem cancelou. */
  function cancelOrder(est, tabId, orderId, body) {
    const id = V.id(body.id);
    const qty = V.integer(body.quantidade, { field: 'Quantidade', min: 1, max: MAX_QTY });
    return mutate(est, async (c) => {
      const previous = await one(c, 'SELECT * FROM eventos WHERE estabelecimento_id = $1 AND id = $2', [est, id]);
      if (previous) {
        if (previous.tipo !== 'cancelar' || json(previous.detalhes).pedidoId !== orderId) {
          V.fail(409, 'Esse identificador já foi usado.');
        }
      } else {
        await stillOpen(c, est, tabId);
        const actor = await activeEmployee(c, est, body.garcomId);
        const order = (await one(
          c, 'SELECT * FROM pedidos WHERE estabelecimento_id = $1 AND comanda_id = $2 AND id = $3', [est, tabId, orderId]
        )) || V.fail(404, 'Pedido não encontrado.');
        if (qty > order.quantidade - order.cancelada) V.fail(409, 'Esse pedido não tem essa quantidade para cancelar.');
        await c.query(
          'UPDATE pedidos SET cancelada = cancelada + $3 WHERE estabelecimento_id = $1 AND id = $2', [est, orderId, qty]
        );
        await record(c, est, {
          id, tipo: 'cancelar', comandaId: tabId, garcomId: actor.id,
          detalhes: { pedidoId: orderId, produto: order.produto, quantidade: qty }
        });
      }
      return { comanda: await tabView(c, est, tabId) };
    });
  }

  /* ---------- Encerrar e reabrir ---------- */

  /**
   * O aparelho manda o total que mostrou na tela. Se outro garçom lançou algo
   * (ou o preço mudou) nesse meio tempo, a conta não é encerrada.
   */
  function closeTab(est, id, body) {
    if (!Billing.METHODS.some((m) => m.id === body.forma)) V.fail(400, 'Escolha a forma de pagamento.');
    const expected = V.integer(body.totalEsperadoCentavos, {
      field: 'Total', min: 0, max: Number.MAX_SAFE_INTEGER
    });
    return mutate(est, async (c) => {
      const tab = await requiredTab(c, est, id);
      if (tab.encerrada_em) {
        const paid = json(tab.pagamento);
        if (paid.forma !== body.forma || paid.totalCentavos !== expected) V.fail(409, 'Essa conta já foi encerrada.');
        return { comanda: await tabView(c, est, id) };
      }
      const actor = await activeEmployee(c, est, body.garcomId);
      const bill = await billFor(c, est, id);
      if (!bill.lines.length) V.fail(409, 'Não dá para encerrar uma conta sem consumo.');
      if (bill.totalCents !== expected) V.fail(409, 'O valor da conta mudou. Confira o novo total antes de encerrar.');

      // Os valores ficam guardados: mudar o preço depois não altera esta conta
      const payment = {
        forma: body.forma,
        totalCentavos: bill.totalCents,
        semPreco: bill.missing,
        itens: bill.lines.map((l) => ({
          produto: l.product, quantidade: l.qty, unitarioCentavos: l.unitCents, totalCentavos: l.totalCents
        }))
      };
      await c.query(
        `UPDATE comandas SET encerrada_em = now(), encerrada_por = $3, pagamento = $4::jsonb
          WHERE estabelecimento_id = $1 AND id = $2`,
        [est, id, actor.id, JSON.stringify(payment)]
      );
      await record(c, est, { tipo: 'encerrar', comandaId: id, garcomId: actor.id, detalhes: payment });
      return { comanda: await tabView(c, est, id) };
    });
  }

  /** Reabrir apaga o pagamento da conta, mas ele continua no histórico de eventos. */
  function reopenTab(est, id, body) {
    return mutate(est, async (c) => {
      const tab = await requiredTab(c, est, id);
      if (tab.encerrada_em) {
        const night = await one(c, 'SELECT encerrada_em FROM noites WHERE estabelecimento_id = $1 AND id = $2', [est, tab.noite_id]);
        if (night?.encerrada_em) V.fail(409, 'Este evento está encerrado. Um administrador precisa reabrir o evento antes.');
        const actor = await activeEmployee(c, est, body.garcomId);
        await record(c, est, {
          tipo: 'reabrir', comandaId: id, garcomId: actor.id, detalhes: json(tab.pagamento)
        });
        await c.query(
          `UPDATE comandas SET encerrada_em = NULL, encerrada_por = NULL, pagamento = NULL
            WHERE estabelecimento_id = $1 AND id = $2`,
          [est, id]
        );
      }
      return { comanda: await tabView(c, est, id) };
    });
  }

  /* ---------- Eventos: a noite de trabalho (só admin) ---------- */
  const findNight = (c, est, id) => one(c, `${NIGHTS} WHERE n.estabelecimento_id = $1 AND n.id = $2`, [est, id]);
  const requiredNight = async (c, est, id) => (await findNight(c, est, id)) || V.fail(404, 'Evento não encontrado.');

  function addEvent(est, body, actorId) {
    const id = V.id(body.id);
    const f = eventFields(body);
    return mutate(est, async (c) => {
      if (!(await findNight(c, est, id))) {
        await c.query(
          'INSERT INTO noites (estabelecimento_id, id, nome, inicio, fim, criada_por) VALUES ($1, $2, $3, $4, $5, $6)',
          [est, id, f.nome, f.inicio, f.fim, actorId]
        );
      }
      return { evento: toEvent(await findNight(c, est, id)) };
    });
  }

  function updateEvent(est, id, body) {
    return mutate(est, async (c) => {
      const night = await requiredNight(c, est, id);
      if (night.encerrada_em) V.fail(409, 'Reabra o evento para editar.');
      const f = eventFields(body, {
        nome: night.nome, inicio: night.inicio && new Date(night.inicio), fim: night.fim && new Date(night.fim)
      });
      await c.query(
        'UPDATE noites SET nome = $3, inicio = $4, fim = $5 WHERE estabelecimento_id = $1 AND id = $2',
        [est, id, f.nome, f.inicio, f.fim]
      );
      return { evento: toEvent(await findNight(c, est, id)) };
    });
  }

  /** Só encerra quando todas as comandas do evento já foram pagas (encerradas). */
  function closeEvent(est, id, actorId) {
    return mutate(est, async (c) => {
      const night = await requiredNight(c, est, id);
      if (!night.encerrada_em) {
        const { n } = await one(
          c, 'SELECT count(*)::int AS n FROM comandas WHERE estabelecimento_id = $1 AND noite_id = $2 AND encerrada_em IS NULL',
          [est, id]
        );
        if (n) V.fail(409, `Ainda há ${n === 1 ? '1 comanda aberta' : `${n} comandas abertas`} neste evento. Encerre todas antes.`);
        await c.query(
          'UPDATE noites SET encerrada_em = now(), encerrada_por = $3 WHERE estabelecimento_id = $1 AND id = $2',
          [est, id, actorId]
        );
      }
      return { evento: toEvent(await findNight(c, est, id)) };
    });
  }

  function reopenEvent(est, id) {
    return mutate(est, async (c) => {
      await requiredNight(c, est, id);
      await c.query(
        'UPDATE noites SET encerrada_em = NULL, encerrada_por = NULL WHERE estabelecimento_id = $1 AND id = $2', [est, id]
      );
      return { evento: toEvent(await findNight(c, est, id)) };
    });
  }

  /** Excluir só um evento sem nenhuma comanda (criado por engano). */
  function removeEvent(est, id) {
    return mutate(est, async (c) => {
      await requiredNight(c, est, id);
      const used = await one(c, 'SELECT 1 FROM comandas WHERE estabelecimento_id = $1 AND noite_id = $2 LIMIT 1', [est, id]);
      if (used) V.fail(409, 'Só dá para excluir um evento sem comandas.');
      await c.query('DELETE FROM noites WHERE estabelecimento_id = $1 AND id = $2', [est, id]);
      return {};
    });
  }

  /**
   * Encerrados cuja data do evento (o início, ou a criação sem horário) cai no
   * período do filtro da tela. Mais recentes primeiro.
   */
  function closedEvents(est, de, ate) {
    const from = Date.parse(de);
    const to = Date.parse(ate);
    if (Number.isNaN(from) || Number.isNaN(to) || to <= from) V.fail(400, 'Período inválido.');
    if (to - from > MAX_ARCHIVE_MS) V.fail(400, 'Escolha um período de no máximo 2 anos.');
    return db.snapshot(async (c) => ({
      eventos: (await c.query(
        `${NIGHTS} WHERE n.estabelecimento_id = $1 AND n.encerrada_em IS NOT NULL
            AND coalesce(n.inicio, n.criada_em) >= $2 AND coalesce(n.inicio, n.criada_em) < $3
          ORDER BY coalesce(n.inicio, n.criada_em) DESC, n.id LIMIT 500`,
        [est, new Date(from).toISOString(), new Date(to).toISOString()]
      )).rows.map(toEvent)
    }));
  }

  /** Todas as comandas de um evento (para entrar num encerrado há mais de 24 horas). */
  function eventTabs(est, id) {
    return db.snapshot(async (c) => {
      const night = await requiredNight(c, est, id);
      const tabs = await c.query(
        'SELECT * FROM comandas WHERE estabelecimento_id = $1 AND noite_id = $2 ORDER BY criada_em, id', [est, id]
      );
      const orders = await c.query(
        `SELECT p.* FROM pedidos p
           JOIN comandas t ON t.estabelecimento_id = p.estabelecimento_id AND t.id = p.comanda_id
          WHERE t.estabelecimento_id = $1 AND t.noite_id = $2 ORDER BY p.criado_em, p.id`,
        [est, id]
      );
      return { evento: toEvent(night), comandas: groupTabs(tabs.rows, orders.rows) };
    });
  }

  /* ---------- Clientes fixos (só admin cadastra) ---------- */
  const DUPLICATE_CUSTOMER = 'Já existe um cliente ativo com esse CPF.';
  const findCustomer = (c, est, id) => one(c, 'SELECT * FROM clientes WHERE estabelecimento_id = $1 AND id = $2', [est, id]);

  function listCustomers(est) {
    return db.snapshot(async (c) => ({
      clientes: (await c.query(
        'SELECT * FROM clientes WHERE estabelecimento_id = $1 ORDER BY ativo DESC, nome_chave, id', [est]
      )).rows.map(toCustomer)
    }));
  }

  function addCustomer(est, body) {
    const id = V.id(body.id);
    const f = customerFields(body);
    return unique(DUPLICATE_CUSTOMER, () => mutate(est, async (c) => {
      if (!(await findCustomer(c, est, id))) {
        await c.query(
          `INSERT INTO clientes (estabelecimento_id, id, nome, nome_chave, cpf, telefone, email, observacao)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [est, id, f.nome, Billing.norm(f.nome), f.cpf, f.telefone, f.email, f.observacao]
        );
      }
      return { cliente: toCustomer(await findCustomer(c, est, id)) };
    }));
  }

  /** Cliente nunca é apagado (as comandas antigas apontam para ele): só desativado. */
  function updateCustomer(est, id, body) {
    if (body.ativo !== undefined && typeof body.ativo !== 'boolean') V.fail(400, 'Situação inválida.');
    return unique(DUPLICATE_CUSTOMER, () => mutate(est, async (c) => {
      const found = (await findCustomer(c, est, id)) || V.fail(404, 'Cliente não encontrado.');
      const f = customerFields(body, found);
      await c.query(
        `UPDATE clientes SET nome = $3, nome_chave = $4, cpf = $5, telefone = $6, email = $7, observacao = $8, ativo = $9
          WHERE estabelecimento_id = $1 AND id = $2`,
        [est, id, f.nome, Billing.norm(f.nome), f.cpf, f.telefone, f.email, f.observacao, body.ativo ?? found.ativo]
      );
      return { cliente: toCustomer(await findCustomer(c, est, id)) };
    }));
  }

  return {
    addEvent, updateEvent, closeEvent, reopenEvent, removeEvent, closedEvents, eventTabs,
    listCustomers, addCustomer, updateCustomer,
    data, history,
    listUsers, addEmployee, updateEmployee,
    addProduct, updateProduct, removeProduct,
    openTab, updateTab, removeTab,
    addOrder, cancelOrder,
    closeTab, reopenTab
  };
}

module.exports = { createOperation };
