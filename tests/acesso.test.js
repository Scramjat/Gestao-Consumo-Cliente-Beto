/* Acesso: dono da plataforma, usuários de cada bar (admin e colaborador) e limites */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, OWNER, uuid } = require('./apoio.js');

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

const BASE = '/api/plataforma/estabelecimentos';
const login = (usuario, senha) => app.call('POST', '/api/login', { body: { usuario, senha } });

test('a plataforma cria o bar com a senha do dono; a senha fica com hash e criptografada', async () => {
  const token = await app.ownerToken();
  const created = await app.ok('POST', BASE, {
    token, body: { nome: 'Bar do Zé', login: '  Ze-Do-Bar ', senha: 'senha-do-ze' }
  });
  assert.equal(created.estabelecimento.login, 'ze-do-bar');
  assert.ok(!('senha' in created) && !('pin' in created));

  const list = JSON.stringify(await app.ok('GET', BASE, { token }));
  assert.ok(!list.includes('senha-do-ze') && !list.includes('scrypt'));

  const [row] = await app.query('SELECT * FROM funcionarios WHERE login = $1', ['ze-do-bar']);
  assert.equal(row.admin, true);
  assert.match(row.senha_hash, /^scrypt\$/);
  assert.match(row.senha_cripto, /^v1\$/);
  assert.ok(!JSON.stringify(row).includes('senha-do-ze'));

  // Ver a senha do dono (suporte) e entrar com ela
  const details = await app.ok('GET', `${BASE}/${created.estabelecimento.id}`, { token });
  assert.deepEqual([details.dono.login, details.dono.senha], ['ze-do-bar', 'senha-do-ze']);
  const entrada = await app.ok('POST', '/api/login', { body: { usuario: 'ZE-DO-BAR', senha: 'senha-do-ze' } });
  assert.deepEqual([entrada.usuario.admin, entrada.usuario.dono], [true, true]);

  assert.equal((await app.call('POST', BASE, { token, body: { nome: 'Outro', login: 'ZE-DO-BAR', senha: 'senha-123' } })).status, 409);
  assert.equal((await app.call('POST', BASE, { token, body: { nome: 'Outro', login: 'outro-bar', senha: '12345' } })).status, 400);
  assert.equal((await app.call('POST', BASE, { token, body: { nome: 'Outro', login: 'outro-bar' } })).status, 400);
  for (const ruim of ['ab', 'com espaço', 'ç-bar', '-bar']) {
    assert.equal((await app.call('POST', BASE, { token, body: { nome: 'Outro', login: ruim, senha: 'senha-123' } })).status, 400, ruim);
  }
});

test('o painel do dono não aceita o token de um bar (nem o contrário)', async () => {
  const bar = await app.newEstablishment('bar-tokens');
  const owner = await app.ownerToken();
  for (const token of [undefined, 'abc.def', bar.token, bar.employees[0].token]) {
    assert.equal((await app.call('GET', BASE, { token })).status, 401);
    assert.equal((await app.call('GET', `${BASE}/${bar.id}`, { token })).status, 401);
    assert.equal((await app.call('POST', BASE, { token, body: { nome: 'Invasor', login: 'invasor', senha: 'senha-123' } })).status, 401);
  }
  for (const token of [undefined, owner]) {
    assert.equal((await app.call('GET', '/api/dados', { token })).status, 401);
  }
});

test('colaborador opera o dia, mas não mexe em usuários, preços, relatórios', async () => {
  const bar = await app.newEstablishment('bar-colab');
  const ana = bar.employees[0];
  const rotas = [
    ['GET', '/api/usuarios'], ['POST', '/api/funcionarios'], ['PATCH', `/api/funcionarios/${bar.employees[1].id}`],
    ['POST', '/api/produtos'], ['PATCH', `/api/produtos/${uuid()}`], ['DELETE', `/api/produtos/${uuid()}`],
    ['GET', '/api/gerencia/historico?de=2026-01-01&ate=2026-02-01'],
    ['POST', '/api/eventos'], ['PATCH', `/api/eventos/${uuid()}`], ['DELETE', `/api/eventos/${uuid()}`],
    ['POST', `/api/eventos/${uuid()}/encerrar`], ['POST', `/api/eventos/${uuid()}/reabrir`],
    ['GET', '/api/clientes'], ['POST', '/api/clientes'], ['PATCH', `/api/clientes/${uuid()}`]
  ];
  for (const [method, path] of rotas) {
    const body = method === 'GET' ? undefined : { ativo: false, admin: true };
    const r = await app.call(method, path, { token: ana.token, body });
    assert.equal(r.status, 403, `${method} ${path}`);
    assert.equal(r.data.semPermissao, true);
  }
  const noite = await app.nightOf(bar);
  const customer = await app.customerOf(bar);
  const { comanda } = await app.ok('POST', '/api/comandas', {
    token: ana.token, body: { id: uuid(), eventoId: noite.id, clienteId: customer.id, mesa: '1' }
  });
  assert.deepEqual([comanda.garcomId, comanda.abertaPor], [ana.id, ana.id]);
  const sessao = await app.ok('GET', '/api/sessao', { token: ana.token });
  assert.deepEqual([sessao.usuario.nome, sessao.usuario.admin], ['Ana', false]);
  // As rotas do PIN não existem mais
  assert.equal((await app.call('POST', '/api/gerencia', { token: bar.token, body: { pin: '123456' } })).status, 404);
});

test('admin vê os usuários com a senha, cria outro admin com o mesmo poder', async () => {
  const bar = await app.newEstablishment('bar-admins');
  const { usuarios } = await app.ok('GET', '/api/usuarios', bar.auth);
  const ana = usuarios.find((u) => u.nome === 'Ana');
  assert.deepEqual([ana.login, ana.senha, ana.admin, ana.online], [bar.employees[0].login, 'senha-func', false, true]);
  assert.equal(usuarios.find((u) => u.dono).login, bar.login);

  // Login é único entre todos os bares
  const outro = await app.newEstablishment('bar-admins-2');
  const repetido = await app.call('POST', '/api/funcionarios', {
    ...bar.auth, body: { id: uuid(), nome: 'Repetido', login: outro.employees[0].login, senha: 'senha-123' }
  });
  assert.equal(repetido.status, 409);

  await app.ok('POST', '/api/funcionarios', {
    ...bar.auth, body: { id: uuid(), nome: 'Gerente', login: 'gerente-admins', senha: 'senha-ger', admin: true }
  });
  const gerente = await app.ok('POST', '/api/login', { body: { usuario: 'gerente-admins', senha: 'senha-ger' } });
  await app.ok('POST', '/api/produtos', { token: gerente.token, body: { id: uuid(), nome: 'Água', precoCentavos: 500 } });
  // O novo admin promove a Ana e troca a senha dela; a Ana cai e entra com a nova
  await app.ok('PATCH', `/api/funcionarios/${ana.id}`, { token: gerente.token, body: { admin: true, senha: 'nova-da-ana' } });
  assert.equal((await app.call('GET', '/api/dados', { token: bar.employees[0].token })).status, 401);
  const anaDeNovo = await app.ok('POST', '/api/login', { body: { usuario: ana.login, senha: 'nova-da-ana' } });
  assert.equal(anaDeNovo.usuario.admin, true);
  await app.ok('GET', '/api/usuarios', { token: anaDeNovo.token });
});

test('ninguém tira o acesso do dono nem o próprio; trocar a própria senha devolve sessão nova', async () => {
  const bar = await app.newEstablishment('bar-protege');
  const gerente = await app.ok('POST', '/api/funcionarios', {
    ...bar.auth, body: { id: uuid(), nome: 'Gerente', login: 'gerente-protege', senha: 'senha-ger', admin: true }
  });
  const { token } = await app.ok('POST', '/api/login', { body: { usuario: 'gerente-protege', senha: 'senha-ger' } });
  const donoId = bar.dono.id;
  for (const body of [{ ativo: false }, { admin: false }]) {
    assert.equal((await app.call('PATCH', `/api/funcionarios/${donoId}`, { token, body })).status, 400);
    assert.equal((await app.call('PATCH', `/api/funcionarios/${gerente.funcionario.id}`, { token, body })).status, 400);
  }
  // O admin troca a própria senha pela tela de usuários: recebe a sessão nova
  const r = await app.ok('PATCH', `/api/funcionarios/${gerente.funcionario.id}`, { token, body: { senha: 'outra-ger' } });
  assert.equal((await app.call('GET', '/api/dados', { token })).status, 401);
  await app.ok('GET', '/api/dados', { token: r.token });

  // Qualquer um vê e troca a própria senha
  const ana = bar.employees[0];
  assert.deepEqual(await app.ok('GET', '/api/minha-senha', { token: ana.token }), { senha: 'senha-func' });
  assert.equal((await app.call('PUT', '/api/minha-senha', { token: ana.token, body: { senha: '123' } })).status, 400);
  const nova = await app.ok('PUT', '/api/minha-senha', { token: ana.token, body: { senha: 'nova-senha-ana' } });
  assert.equal((await app.call('GET', '/api/dados', { token: ana.token })).status, 401);
  await app.ok('GET', '/api/dados', { token: nova.token });
  await app.ok('POST', '/api/login', { body: { usuario: ana.login, senha: 'nova-senha-ana' } });
  assert.equal((await app.ok('GET', '/api/minha-senha', { token: nova.token })).senha, 'nova-senha-ana');
  assert.equal((await app.call('GET', '/api/minha-senha')).status, 401);
});

test('suspender corta o acesso de todos na hora; reativar devolve', async () => {
  const bar = await app.newEstablishment('bar-suspenso');
  const owner = await app.ownerToken();
  await app.ok('PATCH', `${BASE}/${bar.id}`, { token: owner, body: { ativo: false } });
  for (const token of [bar.token, bar.employees[0].token]) {
    assert.equal((await app.call('GET', '/api/dados', { token })).status, 403);
  }
  assert.equal((await login(bar.login, bar.senha)).status, 403);
  assert.equal((await login(bar.login, 'senha-errada')).status, 401);   // não revela a suspensão
  await app.ok('PATCH', `${BASE}/${bar.id}`, { token: owner, body: { ativo: true } });
  await app.ok('GET', '/api/dados', { token: bar.token });
});

test('a plataforma troca a senha do dono: desconecta só o dono', async () => {
  const bar = await app.newEstablishment('bar-suporte');
  const owner = await app.ownerToken();
  assert.equal((await app.call('PUT', `${BASE}/${bar.id}/senha`, { token: owner, body: { senha: '123' } })).status, 400);
  const r = await app.ok('PUT', `${BASE}/${bar.id}/senha`, { token: owner, body: { senha: 'senha-nova-dono' } });
  assert.equal(r.dono.senha, 'senha-nova-dono');
  assert.equal((await app.call('GET', '/api/dados', { token: bar.token })).status, 401);
  await app.ok('GET', '/api/dados', { token: bar.employees[0].token });
  assert.equal((await login(bar.login, bar.senha)).status, 401);
  await app.ok('POST', '/api/login', { body: { usuario: bar.login, senha: 'senha-nova-dono' } });
});

test('bar da versão anterior: o login do bar vira o dono admin, com a mesma senha', async () => {
  const Auth = require('../server/auth.js');
  const id = uuid();
  await app.query(
    `INSERT INTO estabelecimentos (id, nome, login, senha_hash, pin_hash) VALUES ($1, 'Bar Antigo', 'bar-antigo', $2, 'x')`,
    [id, await Auth.hashPassword('senha-antiga')]
  );
  await app.query(
    `INSERT INTO funcionarios (estabelecimento_id, id, nome, nome_chave) VALUES ($1, $2, 'Dono', 'dono')`, [id, uuid()]
  );
  await app.restart();   // a migração roda ao ligar
  const entrada = await app.ok('POST', '/api/login', { body: { usuario: 'bar-antigo', senha: 'senha-antiga' } });
  assert.deepEqual([entrada.usuario.nome, entrada.usuario.admin, entrada.usuario.dono], ['Dono (bar-antigo)', true, true]);
  const owner = await app.ownerToken();
  assert.equal((await app.ok('GET', `${BASE}/${id}`, { token: owner })).dono.senha, null);
  const [est] = await app.query('SELECT senha_hash, pin_hash FROM estabelecimentos WHERE id = $1', [id]);
  assert.deepEqual([est.senha_hash, est.pin_hash], [null, null]);
  await app.restart();   // rodar de novo não duplica
  assert.equal((await app.query('SELECT count(*)::int AS n FROM funcionarios WHERE estabelecimento_id = $1 AND admin', [id]))[0].n, 1);
});

test('o login bloqueia depois de muitos erros, só para aquele usuário no aparelho', async () => {
  const a = await app.newEstablishment('bar-erros');
  const b = await app.newEstablishment('bar-outro');
  const codes = [];
  for (let i = 0; i < 9; i++) codes.push((await login(a.login, `errada-${i}`)).status);
  assert.deepEqual(codes, [401, 401, 401, 401, 401, 401, 401, 401, 429]);
  assert.equal((await login(a.login, a.senha)).status, 429);
  assert.equal((await login(b.login, b.senha)).status, 200);
});

test('chutes simultâneos não furam o limite', async () => {
  const bar = await app.newEstablishment('bar-rajada');
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => login(bar.login, `errada-${i}`)));
  assert.equal(results.filter((r) => r.status === 401).length, 8);
  assert.equal(results.filter((r) => r.status === 429).length, 12);
});

test('trocar o X-Forwarded-For não escapa do limite', async () => {
  await app.restart();
  const codes = [];
  for (let i = 0; i < 6; i++) {
    codes.push((await app.call('POST', '/api/plataforma/login', {
      body: { usuario: OWNER.usuario, senha: 'errada' }, headers: { 'X-Forwarded-For': `10.0.0.${i}` }
    })).status);
  }
  assert.deepEqual(codes, [401, 401, 401, 401, 401, 429]);
  await app.restart();
});

test('painel desligado sem senha forte; trocar a senha do dono encerra a sessão dele', async () => {
  const before = await app.ownerToken();
  await app.restart();
  await app.ok('GET', BASE, { token: before });   // reiniciar não derruba ninguém

  await app.restart({ ownerPassword: 'outra-senha-bem-longa' });
  assert.equal((await app.call('GET', BASE, { token: before })).status, 401);

  await app.restart({ ownerPassword: 'curta' });
  assert.equal((await app.call('POST', '/api/plataforma/login', { body: { usuario: 'dono', senha: 'curta' } })).status, 503);
  await app.restart();
});

test('as telas e todos os arquivos que elas pedem são entregues', async () => {
  for (const page of ['/', '/plataforma']) {
    const r = await app.call('GET', page);
    assert.equal(r.status, 200, page);
    const files = [...r.data.matchAll(/(?:href|src)="\/?((?:assets\/|manifest)[^"]+)"/g)].map((m) => `/${m[1]}`);
    assert.ok(files.length > 2, `${page} deveria pedir arquivos`);
    for (const file of files) assert.equal((await app.call('GET', file)).status, 200, `${page} pede ${file}`);
  }
  const manifest = JSON.parse(JSON.stringify((await app.call('GET', '/manifest.webmanifest')).data));
  for (const icon of manifest.icons) assert.equal((await app.call('GET', `/${icon.src}`)).status, 200, icon.src);
});

test('arquivos internos não são entregues; corpo inválido é recusado', async () => {
  for (const path of ['/server/auth.js', '/server/operacao.js', '/render.yaml', '/package.json', '/tests/apoio.js', '/README.md', '/.gitignore', '/__proto__', '/constructor', '/assets/%2e%2e/package.json']) {
    assert.equal((await app.call('GET', path)).status, 404, path);
  }
  assert.match((await app.call('GET', '/plataforma')).headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal((await app.call('POST', '/api/login', { body: { usuario: 'a\u0000b', senha: 'x' } })).status, 401);
  for (const raw of ['{', '[]', 'null', '"texto"']) {
    assert.equal((await app.call('POST', '/api/login', { raw })).status, 400, raw);
  }
  assert.equal((await app.call('POST', '/api/login', { raw: `{"a":"${'x'.repeat(70000)}"}` })).status, 413);
});
