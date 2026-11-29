/* Eventos (a noite de trabalho) e clientes fixos do bar */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, uuid } = require('./apoio.js');

let app;
let seq = 0;
before(async () => { app = await startApp(); });
after(() => app.stop());

const HOUR = 3600e3;
const at = (offset) => new Date(Date.now() + offset).toISOString();

async function setup() {
  const bar = await app.newEstablishment(`bar-ev-${++seq}`);
  const ana = bar.employees[0];
  await app.ok('POST', '/api/produtos', { ...bar.auth, body: { id: uuid(), nome: 'Cerveja', precoCentavos: 750 } });
  const newEvent = (body) => app.call('POST', '/api/eventos', { ...bar.auth, body: { id: uuid(), nome: 'Sexta', ...body } });
  const open = (noite, cliente, token = ana.token) => app.call('POST', '/api/comandas', {
    token, body: { id: uuid(), eventoId: noite.id, clienteId: cliente.id, mesa: '1' }
  });
  const order = (tab) => app.ok('POST', `/api/comandas/${tab.id}/pedidos`, {
    token: ana.token, body: { id: uuid(), produto: 'Cerveja', quantidade: 1 }
  });
  const pay = (tab) => app.ok('POST', `/api/comandas/${tab.id}/encerrar`, {
    token: ana.token, body: { forma: 'pix', totalEsperadoCentavos: 750 }
  });
  const read = () => app.ok('GET', '/api/dados', { token: ana.token });
  return { ...bar, ana, newEvent, open, order, pay, read };
}

test('só admin cria evento; nome, data e horas são conferidos', async () => {
  const bar = await setup();
  const colaborador = await app.call('POST', '/api/eventos', {
    token: bar.ana.token, body: { id: uuid(), nome: 'Sexta', inicio: at(0), fim: at(HOUR) }
  });
  assert.equal(colaborador.status, 403);
  for (const body of [
    { nome: ' ', inicio: at(0), fim: at(HOUR) },
    { inicio: 'ontem', fim: at(HOUR) },
    { inicio: at(HOUR), fim: at(0) },
    { inicio: at(0), fim: at(49 * HOUR) },
    { inicio: at(0) },                       // início sem fim
    { semHorario: 'sim' }
  ]) {
    assert.equal((await bar.newEvent(body)).status, 400, JSON.stringify(body));
  }
  const ok = await bar.newEvent({ inicio: at(-HOUR), fim: at(5 * HOUR) });
  assert.equal(ok.status, 200);
  const { eventos } = await bar.read();
  assert.deepEqual(eventos.map((e) => [e.nome, e.encerradaEm]), [['Sexta', null]]);
  assert.ok(Date.now() - Date.parse(eventos[0].criadaEm) < 60e3);   // a criação é sempre gravada
});

test('data e horário são opcionais; sem eles o evento já recebe comandas', async () => {
  const bar = await setup();
  const { data: { evento } } = await bar.newEvent({ nome: 'Sem hora', semHorario: true });
  assert.deepEqual([evento.inicio, evento.fim], [null, null]);
  assert.ok(evento.criadaEm);
  assert.equal((await bar.open(evento, await app.customerOf(bar))).status, 200);

  // Dá para informar depois, e tirar de novo
  const withTime = await app.ok('PATCH', `/api/eventos/${evento.id}`, { ...bar.auth, body: { inicio: at(-HOUR), fim: at(HOUR) } });
  assert.ok(withTime.evento.inicio);
  const without = await app.ok('PATCH', `/api/eventos/${evento.id}`, { ...bar.auth, body: { semHorario: true } });
  assert.deepEqual([without.evento.inicio, without.evento.fim], [null, null]);
});

test('24 horas depois do início (sem horário, da criação) o evento fica pendente e não abre comanda nova', async () => {
  const bar = await setup();
  const semHora = (await bar.newEvent({ nome: 'Sem hora', semHorario: true })).data.evento;
  const antiga = await app.customerOf(bar, 'Antiga');
  const aberta = (await bar.open(semHora, antiga)).data.comanda;
  await app.query("UPDATE noites SET criada_em = now() - interval '25 hours' WHERE id = $1", [semHora.id]);
  const pending = await bar.open(semHora, await app.customerOf(bar, 'Nova'));
  assert.equal(pending.status, 409);
  assert.match(pending.data.erro, /pendente/);
  // As comandas que já estavam abertas continuam: lança, paga, e o evento encerra
  await bar.order(aberta);
  await bar.pay(aberta);
  await app.ok('POST', `/api/eventos/${semHora.id}/encerrar`, bar.auth);

  const comHora = (await bar.newEvent({ nome: 'Ontem', inicio: at(-25 * HOUR), fim: at(-20 * HOUR) })).data.evento;
  assert.equal((await bar.open(comHora, await app.customerOf(bar, 'Outra'))).status, 409);
  // Agendado longe: criado há mais de 24h, mas conta a partir do início
  const agendado = (await bar.newEvent({ nome: 'Sábado', inicio: at(-HOUR), fim: at(5 * HOUR) })).data.evento;
  await app.query("UPDATE noites SET criada_em = now() - interval '10 days' WHERE id = $1", [agendado.id]);
  assert.equal((await bar.open(agendado, await app.customerOf(bar, 'Mais uma'))).status, 200);
});

test('evento agendado não recebe comanda antes do início', async () => {
  const bar = await setup();
  const { data: { evento } } = await bar.newEvent({ inicio: at(2 * HOUR), fim: at(8 * HOUR) });
  const cliente = await app.customerOf(bar);
  const early = await bar.open(evento, cliente);
  assert.equal(early.status, 409);
  assert.match(early.data.erro, /ainda não começou/);
  // O admin adianta o início: agora abre
  await app.ok('PATCH', `/api/eventos/${evento.id}`, { ...bar.auth, body: { inicio: at(-60e3) } });
  assert.equal((await bar.open(evento, cliente)).status, 200);
});

test('comanda só para cliente cadastrado e ativo, uma aberta por evento', async () => {
  const bar = await setup();
  const { data: { evento } } = await bar.newEvent({ inicio: at(-HOUR), fim: at(5 * HOUR) });
  const carlos = await app.customerOf(bar, 'Carlos', { cpf: '529.982.247-25', telefone: '(11) 98765-4321' });
  assert.deepEqual([carlos.cpf, carlos.telefone], ['52998224725', '11987654321']);

  // Cliente de outro bar não vale
  const outro = await setup();
  const alheio = await app.customerOf(outro, 'Alheio');
  assert.equal((await bar.open(evento, alheio)).status, 400);

  const first = await bar.open(evento, carlos);
  assert.equal(first.status, 200);
  assert.deepEqual([first.data.comanda.cliente, first.data.comanda.cpf, first.data.comanda.clienteId],
    ['Carlos', '52998224725', carlos.id]);
  assert.equal((await bar.open(evento, carlos)).status, 409);   // já tem uma aberta

  await bar.order(first.data.comanda);
  await bar.pay(first.data.comanda);
  assert.equal((await bar.open(evento, carlos)).status, 200);   // a anterior foi paga

  // Desativado não recebe comanda nova; o admin vê todos, a equipe só os ativos
  await app.ok('PATCH', `/api/clientes/${carlos.id}`, { ...bar.auth, body: { ativo: false } });
  const segunda = await bar.newEvent({ nome: 'Sábado', inicio: at(-HOUR), fim: at(5 * HOUR) });
  assert.equal((await bar.open(segunda.data.evento, carlos)).status, 400);
  assert.ok(!(await bar.read()).clientes.some((c) => c.id === carlos.id));
  const { clientes } = await app.ok('GET', '/api/clientes', bar.auth);
  assert.equal(clientes.find((c) => c.id === carlos.id).ativo, false);

  // Editar o cadastro: só muda o que veio
  const edit = await app.ok('PATCH', `/api/clientes/${carlos.id}`, { ...bar.auth, body: { observacao: 'Mesa da varanda', ativo: true } });
  assert.deepEqual([edit.cliente.nome, edit.cliente.cpf, edit.cliente.observacao, edit.cliente.ativo],
    ['Carlos', '52998224725', 'Mesa da varanda', true]);
});

test('o evento só encerra com todas as comandas pagas; encerrado trava a reabertura', async () => {
  const bar = await setup();
  const { data: { evento } } = await bar.newEvent({ inicio: at(-HOUR), fim: at(5 * HOUR) });
  const tab = (await bar.open(evento, await app.customerOf(bar))).data.comanda;
  await bar.order(tab);

  const close = (token = bar.token) => app.call('POST', `/api/eventos/${evento.id}/encerrar`, { token });
  assert.equal((await close(bar.ana.token)).status, 403);        // colaborador não encerra
  const blocked = await close();
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.erro, /1 comanda aberta/);

  await bar.pay(tab);
  const done = await app.ok('POST', `/api/eventos/${evento.id}/encerrar`, bar.auth);
  assert.ok(done.evento.encerradaEm);
  assert.equal(done.evento.encerradaPor, bar.dono.id);

  // Com o evento encerrado: não reabre comanda, não abre comanda nova
  const reopen = await app.call('POST', `/api/comandas/${tab.id}/reabrir`, { token: bar.ana.token, body: {} });
  assert.equal(reopen.status, 409);
  assert.equal((await bar.open(evento, await app.customerOf(bar, 'Novo'))).status, 409);

  await app.ok('POST', `/api/eventos/${evento.id}/reabrir`, bar.auth);
  await app.ok('POST', `/api/comandas/${tab.id}/reabrir`, { token: bar.ana.token, body: {} });
});

test('só exclui evento sem comandas', async () => {
  const bar = await setup();
  const vazio = (await bar.newEvent({ inicio: at(HOUR), fim: at(3 * HOUR) })).data.evento;
  const usado = (await bar.newEvent({ inicio: at(-HOUR), fim: at(3 * HOUR) })).data.evento;
  await bar.open(usado, await app.customerOf(bar));
  assert.equal((await app.call('DELETE', `/api/eventos/${usado.id}`, bar.auth)).status, 409);
  await app.ok('DELETE', `/api/eventos/${vazio.id}`, bar.auth);
  assert.deepEqual((await bar.read()).eventos.map((e) => e.id), [usado.id]);
});

test('a tela recebe os eventos abertos e os encerrados nas últimas 24h, com as comandas deles', async () => {
  const bar = await setup();
  const antigo = (await bar.newEvent({ nome: 'Antigo', inicio: at(-HOUR), fim: at(HOUR) })).data.evento;
  const tab = (await bar.open(antigo, await app.customerOf(bar, 'Velho'))).data.comanda;
  await bar.order(tab);
  await bar.pay(tab);
  await app.ok('POST', `/api/eventos/${antigo.id}/encerrar`, bar.auth);
  const atual = (await bar.newEvent({ nome: 'Atual', inicio: at(-HOUR), fim: at(HOUR) })).data.evento;
  await bar.open(atual, await app.customerOf(bar, 'Novo'));

  let data = await bar.read();
  assert.deepEqual(data.eventos.map((e) => e.nome).sort(), ['Antigo', 'Atual']);
  assert.equal(data.comandas.length, 2);

  // Encerrado há mais de 24 horas: o evento continua na lista (com a contagem), as comandas não vêm
  const bump = () => app.query('UPDATE estabelecimentos SET revisao = revisao + 1 WHERE id = $1', [bar.id]);
  await app.query("UPDATE noites SET encerrada_em = now() - interval '25 hours' WHERE id = $1", [antigo.id]);
  await bump();
  data = await bar.read();
  assert.deepEqual(data.eventos.map((e) => e.nome).sort(), ['Antigo', 'Atual']);
  assert.deepEqual(data.eventos.find((e) => e.nome === 'Antigo').comandas, 1);
  assert.deepEqual(data.comandas.map((c) => c.cliente), ['Novo']);
  // Ao entrar nele, as comandas vêm à parte
  const tabs = await app.ok('GET', `/api/eventos/${antigo.id}/comandas`, { token: bar.ana.token });
  assert.deepEqual(tabs.comandas.map((c) => [c.cliente, c.pedidos.length]), [['Velho', 1]]);

  // Encerrado há mais de um mês: sai da lista; o filtro acha pela data do evento (o início)
  await app.query(
    `UPDATE noites SET inicio = now() - interval '41 days', fim = now() - interval '41 days' + interval '5 hours',
       encerrada_em = now() - interval '40 days' WHERE id = $1`,
    [antigo.id]
  );
  await bump();
  data = await bar.read();
  assert.deepEqual(data.eventos.map((e) => e.nome), ['Atual']);
  const range = (from, to) => `/api/eventos/encerrados?de=${at(from)}&ate=${at(to)}`;
  const found = await app.ok('GET', range(-60 * 24 * HOUR, 0), { token: bar.ana.token });
  assert.deepEqual(found.eventos.map((e) => [e.nome, e.comandas, e.abertas]), [['Antigo', 1, 0]]);
  assert.equal((await app.ok('GET', range(-20 * 24 * HOUR, 0), { token: bar.ana.token })).eventos.length, 0);
  // Um dia só: o dia do evento
  assert.equal((await app.ok('GET', range(-41.5 * 24 * HOUR, -40.5 * 24 * HOUR), { token: bar.ana.token })).eventos.length, 1);
  // Sem horário: vale o dia da criação
  await app.query("UPDATE noites SET inicio = NULL, fim = NULL, criada_em = now() - interval '50 days' WHERE id = $1", [antigo.id]);
  assert.equal((await app.ok('GET', range(-51 * 24 * HOUR, -49 * 24 * HOUR), { token: bar.ana.token })).eventos.length, 1);
  assert.equal((await app.ok('GET', range(-42 * 24 * HOUR, -40 * 24 * HOUR), { token: bar.ana.token })).eventos.length, 0);
  assert.equal((await app.call('GET', range(0, -HOUR), { token: bar.ana.token })).status, 400);
  assert.equal((await app.call('GET', range(-800 * 24 * HOUR, 0), { token: bar.ana.token })).status, 400);

  // Outro bar não vê nem entra
  const outro = await setup();
  assert.equal((await app.ok('GET', range(-60 * 24 * HOUR, 0), { token: outro.ana.token })).eventos.length, 0);
  assert.equal((await app.call('GET', `/api/eventos/${antigo.id}/comandas`, { token: outro.ana.token })).status, 404);
});

test('comandas da versão anterior vão para eventos e os nomes viram clientes', async () => {
  const bar = await setup();
  const ana = bar.ana.id;
  await app.query('ALTER TABLE comandas ALTER COLUMN noite_id DROP NOT NULL');
  const legacy = (cliente, cpf, closed) => app.query(
    `INSERT INTO comandas (estabelecimento_id, id, cliente, cpf, garcom_id, aberta_por, encerrada_em, encerrada_por, pagamento)
     VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8)`,
    [bar.id, uuid(), cliente, cpf, ana, closed ? new Date() : null, closed ? ana : null,
      closed ? JSON.stringify({ forma: 'pix', totalCentavos: 0, semPreco: 0, itens: [] }) : null]
  );
  await legacy('Zé', '52998224725', true);
  await legacy('José', '52998224725', true);     // mesmo CPF: mesmo cliente
  await legacy('Maria', '', true);
  await legacy('maria', '', false);              // mesmo nome: mesmo cliente
  await app.restart();

  const nights = await app.query('SELECT nome, encerrada_em FROM noites WHERE estabelecimento_id = $1 ORDER BY nome', [bar.id]);
  assert.deepEqual(nights.map((n) => [n.nome, !!n.encerrada_em]),
    [['Antes dos eventos', true], ['Contas abertas da versão anterior', false]]);
  const customers = await app.query('SELECT nome, cpf FROM clientes WHERE estabelecimento_id = $1 ORDER BY nome', [bar.id]);
  assert.deepEqual(customers.map((c) => [c.nome, c.cpf]), [['Maria', ''], ['Zé', '52998224725']]);
  const loose = await app.query('SELECT count(*)::int AS n FROM comandas WHERE noite_id IS NULL OR cliente_id IS NULL');
  assert.equal(loose[0].n, 0);
  const [col] = await app.query(
    "SELECT is_nullable FROM information_schema.columns WHERE table_name = 'comandas' AND column_name = 'noite_id'"
  );
  assert.equal(col.is_nullable, 'NO');
});
