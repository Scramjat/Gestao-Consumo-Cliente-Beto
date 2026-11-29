/* Painel do dono: editar e excluir estabelecimentos */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, OWNER, uuid } = require('./apoio.js');

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

const BASE = '/api/plataforma/estabelecimentos';

test('o dono edita nome e login; os aparelhos continuam conectados', async () => {
  const bar = await app.newEstablishment('bar-editar');
  const outro = await app.newEstablishment('bar-ocupado');
  const owner = await app.ownerToken();

  const { estabelecimento } = await app.ok('PATCH', `${BASE}/${bar.id}`, {
    token: owner, body: { nome: 'Bar Novo', login: ' Bar-Renomeado ' }
  });
  assert.equal(estabelecimento.nome, 'Bar Novo');
  assert.equal(estabelecimento.login, 'bar-renomeado');

  await app.ok('GET', '/api/dados', { token: bar.token });
  assert.equal((await app.call('POST', '/api/login', { body: { usuario: 'bar-editar', senha: bar.senha } })).status, 401);
  await app.ok('POST', '/api/login', { body: { usuario: 'bar-renomeado', senha: bar.senha } });

  const taken = await app.call('PATCH', `${BASE}/${bar.id}`, { token: owner, body: { login: outro.login } });
  assert.equal(taken.status, 409);
  assert.equal((await app.call('PATCH', `${BASE}/${bar.id}`, { token: owner, body: { login: 'a b' } })).status, 400);
  assert.equal((await app.call('PATCH', `${BASE}/${bar.id}`, { token: bar.token, body: { nome: 'X' } })).status, 401);
});

test('cadastro do cliente: opcional, conferido e visto só pelo painel do dono', async () => {
  const owner = await app.ownerToken();
  const vazio = (await app.ok('POST', BASE, { token: owner, body: { nome: 'Bar Vazio', login: 'bar-vazio', senha: 'senha-vazio' } })).estabelecimento;
  for (const f of ['responsavel', 'telefone', 'email', 'documento', 'endereco']) assert.equal(vazio[f], '');

  const created = await app.ok('POST', BASE, {
    token: owner,
    body: {
      nome: 'Bar Cadastro', login: 'bar-cadastro', senha: 'senha-cadastro', responsavel: '  Roberto  Silva ', telefone: '+55 (11) 98765-4321',
      email: 'Contato@Bar.com.br', documento: '11.222.333/0001-81', endereco: 'Rua A, 10'
    }
  });
  const e = created.estabelecimento;
  assert.deepEqual(
    [e.responsavel, e.telefone, e.email, e.documento, e.endereco],
    ['Roberto Silva', '11987654321', 'contato@bar.com.br', '11222333000181', 'Rua A, 10']
  );

  // Só o que veio muda; CPF e o CNPJ alfanumérico valem; vazio apaga
  const patch = (body) => app.call('PATCH', `${BASE}/${e.id}`, { token: owner, body });
  let r = await patch({ documento: '529.982.247-25', telefone: '' });
  assert.equal(r.status, 200);
  assert.equal(r.data.estabelecimento.documento, '52998224725');
  assert.equal(r.data.estabelecimento.telefone, '');
  assert.equal(r.data.estabelecimento.email, 'contato@bar.com.br');
  r = await patch({ documento: '12.ABC.345/01DE-35' });
  assert.equal(r.data.estabelecimento.documento, '12ABC34501DE35');

  for (const body of [
    { documento: '11.222.333/0001-82' }, { documento: '529.982.247-24' }, { documento: '123' },
    { telefone: '987654321' }, { telefone: '(01) 98765-4321' }, { email: 'sem-arroba' }, { endereco: 'x'.repeat(201) }
  ]) {
    assert.equal((await patch(body)).status, 400, JSON.stringify(body));
  }

  const listed = (await app.ok('GET', BASE, { token: owner })).estabelecimentos.find((x) => x.id === e.id);
  assert.equal(listed.responsavel, 'Roberto Silva');

  // O aparelho do bar não recebe o cadastro
  const entrada = await app.ok('POST', '/api/login', { body: { usuario: 'bar-cadastro', senha: 'senha-cadastro' } });
  const sessao = await app.ok('GET', '/api/sessao', { token: entrada.token });
  for (const info of [entrada.estabelecimento, sessao.estabelecimento]) {
    assert.ok(!('responsavel' in info) && !('documento' in info) && !('telefone' in info));
  }
});

test('excluir pede a senha do dono e o login, e apaga tudo só daquele estabelecimento', async () => {
  const bar = await app.newEstablishment('bar-excluir');
  const vizinho = await app.newEstablishment('bar-vizinho');
  const owner = await app.ownerToken();

  // Dados em todas as tabelas: produto, conta, pedido, cancelamento (evento)
  for (const b of [bar, vizinho]) {
    await app.ok('POST', '/api/produtos', { ...b.auth, body: { id: uuid(), nome: 'Cerveja', precoCentavos: 750 } });
    const garcomId = b.employees[0].id;
    const noite = await app.nightOf(b);
    const customer = await app.customerOf(b);
    const { comanda } = await app.ok('POST', '/api/comandas', {
      token: b.token, body: { id: uuid(), garcomId, eventoId: noite.id, clienteId: customer.id, mesa: '1' }
    });
    const { comanda: comPedido } = await app.ok('POST', `/api/comandas/${comanda.id}/pedidos`, {
      token: b.token, body: { id: uuid(), garcomId, produto: 'Cerveja', quantidade: 2 }
    });
    await app.ok('POST', `/api/comandas/${comanda.id}/pedidos/${comPedido.pedidos[0].id}/cancelar`, {
      token: b.token, body: { id: uuid(), garcomId, quantidade: 1 }
    });
  }

  const del = (body, token = owner) => app.call('DELETE', `${BASE}/${bar.id}`, { token, body });
  // Senha errada: 403 (não 401, que a tela trataria como sessão encerrada)
  assert.equal((await del({ senha: 'errada', confirmacao: bar.login })).status, 403);
  assert.equal((await del({ senha: OWNER.senha, confirmacao: 'outro-login' })).status, 400);
  assert.equal((await del({ senha: OWNER.senha, confirmacao: bar.login }, bar.token)).status, 401);
  await app.ok('GET', '/api/dados', { token: bar.token });

  await app.ok('DELETE', `${BASE}/${bar.id}`, { token: owner, body: { senha: OWNER.senha, confirmacao: 'BAR-EXCLUIR' } });

  for (const table of ['estabelecimentos', 'funcionarios', 'produtos', 'noites', 'clientes', 'comandas', 'pedidos', 'eventos']) {
    const column = table === 'estabelecimentos' ? 'id' : 'estabelecimento_id';
    const count = async (id) => (await app.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1`, [id]))[0].n;
    assert.equal(await count(bar.id), 0, `${table} do excluído`);
    assert.ok((await count(vizinho.id)) > 0, `${table} do vizinho`);
  }

  assert.equal((await app.call('GET', '/api/dados', { token: bar.token })).status, 401);
  assert.equal((await app.call('POST', '/api/login', { body: { usuario: bar.login, senha: bar.senha } })).status, 401);
  assert.equal((await del({ senha: OWNER.senha, confirmacao: bar.login })).status, 404);
  await app.ok('GET', '/api/dados', { token: vizinho.token });
});

test('errar a senha do dono ao excluir conta no mesmo limite da entrada dele', async () => {
  await app.restart();   // zera o limite (o teste anterior já errou a senha uma vez)
  const bar = await app.newEstablishment('bar-limite');
  const owner = await app.ownerToken();
  const codes = [];
  for (let i = 0; i < 6; i++) {
    codes.push((await app.call('DELETE', `${BASE}/${bar.id}`, {
      token: owner, body: { senha: `errada-${i}`, confirmacao: bar.login }
    })).status);
  }
  assert.deepEqual(codes, [403, 403, 403, 403, 403, 429]);
  // Bloqueado até a senha certa
  assert.equal((await app.call('DELETE', `${BASE}/${bar.id}`, {
    token: owner, body: { senha: OWNER.senha, confirmacao: bar.login }
  })).status, 429);
});
