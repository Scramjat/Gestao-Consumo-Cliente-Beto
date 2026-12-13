/* Relatórios: contas por garçom e planilha, com números conferidos à mão */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const WaiterStats = require('../assets/js/waiter-stats.js');
const Excel = require('../assets/js/excel.js');

const START = Date.parse('2026-11-10T00:00:00.000Z');
const BEFORE = '2026-11-09T23:00:00.000Z';
const at = (hour) => `2026-11-10T${String(hour).padStart(2, '0')}:00:00.000Z`;

const order = (waiterId, qty, when) => ({ waiterId, qty, at: when });
const item = (product, ...orders) => ({
  key: product.toLowerCase(), product, qty: orders.reduce((s, o) => s + o.qty, 0), orders
});
const tab = (id, fields) => ({
  id, name: id, cpf: '', table: '', waiterId: 'ana', createdAt: at(10), closedAt: null, closedBy: null,
  payment: null, items: [], ...fields
});
const paid = (totalCents, lines) => ({
  method: 'pix', totalCents, missing: lines.filter((l) => l[2] == null).length,
  items: lines.map(([product, qty, unitCents]) => ({
    product, qty, unitCents, totalCents: unitCents == null ? null : unitCents * qty
  }))
});

/*
  paga:    Ana responsável. Pagou 5 × 7,00 (preço da época). Ana lançou 2, Bruno 3.
  aberta:  Bruno responsável. Ana lançou 1 cerveja (preço atual 10,00) e Bruno 2 itens sem preço.
  virada:  paga no período, mas pedida antes dele: conta no faturamento, não nos itens.
  antiga:  encerrada antes do período: não entra em nada.
*/
const state = {
  employees: [
    { id: 'ana', name: 'Ana', active: true },
    { id: 'bruno', name: 'Bruno', active: false },
    { id: 'caio', name: 'Caio sem movimento', active: true }
  ],
  products: [{ id: 'p1', name: 'Cerveja', price: 10 }],
  clients: [
    tab('paga', {
      table: '5', closedAt: at(12), closedBy: 'bruno', payment: paid(3500, [['Cerveja', 5, 700]]),
      items: [item('Cerveja', order('ana', 2, at(10)), order('bruno', 3, at(11)))]
    }),
    tab('aberta', {
      waiterId: 'bruno',
      items: [item('Cerveja', order('ana', 1, at(13))), item('Fritas', order('bruno', 2, at(14)))]
    }),
    tab('virada', {
      createdAt: BEFORE, closedAt: at(1), closedBy: 'ana', payment: paid(1400, [['Cerveja', 2, 700]]),
      items: [item('Cerveja', order('ana', 2, BEFORE))]
    }),
    tab('antiga', {
      createdAt: BEFORE, closedAt: BEFORE, closedBy: 'ana', payment: paid(9900, [['Cerveja', 9, 1100]]),
      items: [item('Cerveja', order('ana', 9, BEFORE))]
    })
  ]
};

const pick = (row, ...keys) => Object.fromEntries(keys.map((k) => [k, row[k]]));
const FIELDS = ['paidTabs', 'revenueCents', 'avgTicketCents', 'openTabs', 'items', 'tabsServed', 'launchedCents', 'unpricedItems'];

test('faturamento vai para o responsável; itens, para quem lançou', () => {
  const rows = WaiterStats.compute(state, START);
  assert.deepEqual(rows.map((r) => r.name), ['Ana', 'Bruno']);
  assert.deepEqual(pick(rows[0], ...FIELDS), {
    paidTabs: 2, revenueCents: 4900, avgTicketCents: 2450, openTabs: 0,
    items: 3, tabsServed: 2, launchedCents: 2 * 700 + 1000, unpricedItems: 0
  });
  assert.deepEqual(pick(rows[1], ...FIELDS), {
    paidTabs: 0, revenueCents: 0, avgTicketCents: null, openTabs: 1,
    items: 5, tabsServed: 2, launchedCents: 3 * 700, unpricedItems: 2
  });
  assert.equal(rows[1].active, false);
});

test('a soma do faturamento por garçom é o faturamento total do período', () => {
  const total = state.clients
    .filter((c) => c.closedAt && Date.parse(c.closedAt) >= START)
    .reduce((s, c) => s + c.payment.totalCents, 0);
  assert.equal(WaiterStats.compute(state, START).reduce((s, r) => s + r.revenueCents, 0), total);
});

const sheets = () => Object.fromEntries(Excel.buildSheets(state, START).map((s) => [s.name, s]));
const column = (sheet, header) => {
  const i = sheet.headers.indexOf(header);
  assert.ok(i >= 0, `coluna ${header}`);
  return sheet.rows.map((r) => r[i].v);
};

test('planilha: abas, colunas de garçom e recorte do período', () => {
  const all = sheets();
  assert.deepEqual(Object.keys(all), ['Consumo por cliente', 'Contas', 'Pedidos', 'Produtos', 'Garçons', 'Reaberturas', 'Cancelamentos']);
  for (const sheet of Object.values(all)) {
    assert.equal(sheet.widths.length, sheet.headers.length, sheet.name);
    for (const row of sheet.rows) assert.equal(row.length, sheet.headers.length, sheet.name);
  }

  assert.deepEqual(column(all['Garçons'], 'Faturamento (responsável)'), [49, 0]);

  const contas = all.Contas;
  assert.deepEqual(column(contas, 'Cliente'), ['virada', 'paga', 'aberta']);
  assert.deepEqual(column(contas, 'Garçom responsável'), ['Ana', 'Ana', 'Bruno']);
  assert.deepEqual(column(contas, 'Lançaram pedidos'), ['Ana', 'Ana, Bruno', 'Ana, Bruno']);
  assert.deepEqual(column(contas, 'Encerrada por'), ['Ana', 'Bruno', '']);

  assert.deepEqual(column(all.Pedidos, 'Lançado por'), ['Ana', 'Bruno', 'Ana', 'Bruno']);
  assert.deepEqual(column(all.Pedidos, 'Valor total'), [14, 21, 10, '']);

  assert.deepEqual(column(all.Produtos, 'Produto'), ['Cerveja', 'Fritas']);
  assert.deepEqual(column(all.Produtos, 'Quantidade total'), [6, 2]);
  assert.deepEqual(column(all.Produtos, 'Valor total'), [45, '']);
});

test('planilha: consumo por cliente, produto a produto, com o total de cada comanda', () => {
  const withEvent = structuredClone(state);
  withEvent.events = [{ id: 'e1', name: 'Sexta' }];
  withEvent.clients[0].eventId = 'e1';
  withEvent.clients.push(tab('vazia', {}));
  const sheet = Excel.buildSheets(withEvent, START)[0];
  assert.equal(sheet.name, 'Consumo por cliente');
  for (const row of sheet.rows) assert.equal(row.length, sheet.headers.length);

  const headers = ['Cliente', 'Garçom responsável', 'Produto', 'Quantidade', 'Valor unitário', 'Valor total'];
  const table = headers.map((h) => column(sheet, h));
  assert.deepEqual(sheet.rows.map((_, r) => table.map((c) => c[r])), [
    ['virada', 'Ana', 'Cerveja', 2, 7, 14],
    ['Total virada', 'Ana', '', 2, '', 14],
    ['paga', 'Ana', 'Cerveja', 5, 7, 35],
    ['Total paga', 'Ana', '', 5, '', 35],
    ['aberta', 'Bruno', 'Cerveja', 1, 10, 10],
    ['aberta', 'Bruno', 'Fritas', 2, 'sem preço', 'sem preço'],
    ['Total aberta', 'Bruno', 'Total incompleto: 2 itens sem preço', 3, '', 10],
    ['vazia', 'Ana', 'Sem consumo', 0, '', '']
  ]);
  assert.deepEqual(column(sheet, 'Evento').slice(2, 4), ['Sexta', 'Sexta']);
});

test('planilha: número inválido vira célula vazia, sem corromper o arquivo', () => {
  const broken = structuredClone(state);
  broken.clients[0].createdAt = 'data ruim';
  broken.clients[0].payment.totalCents = undefined;
  const text = Buffer.from(Excel.build(broken, START)).toString('utf8');
  assert.doesNotMatch(text, /<v>(NaN|undefined|Infinity)<\/v>/);
});

test('planilha: gera um arquivo .xlsx e trata texto perigoso como texto', () => {
  const hostile = structuredClone(state);
  hostile.employees[0].name = '=1+1 <b>"&';
  const bytes = Excel.build(hostile, START);
  assert.deepEqual([...bytes.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const text = Buffer.from(bytes).toString('utf8');   // o zip não usa compressão
  assert.ok(text.includes('=1+1 &lt;b&gt;&quot;&amp;'));
  assert.ok(!text.includes('<f>'), 'nenhuma célula pode virar fórmula');
});

const reopened = (fields) => ({
  at: at(15), waiterId: 'bruno', name: 'João', table: '8', removed: false,
  beforeCents: 10000, beforeMethod: 'pix', afterCents: 10000, afterMethod: 'pix',
  closedAgainAt: at(16), closedAgainBy: 'ana', ...fields
});

test('reabertura: só pede conferência quando o registrado fica menor que o pago', () => {
  const cases = [
    [{ afterCents: 6000 }, 'Valor diminuiu', true],
    [{ afterCents: 12000 }, 'Valor aumentou', false],
    [{}, 'Mesmo valor', false],
    [{ afterMethod: 'debito' }, 'Mesmo valor, outra forma', false],
    [{ afterCents: null }, 'Ainda aberta', false],
    [{ afterCents: null, removed: true }, 'Comanda excluída', true],
    [{ afterCents: null, removed: true, beforeCents: 0 }, 'Comanda excluída', false],
    // Foi encerrada de novo e só depois excluída: vale o que foi registrado
    [{ removed: true }, 'Mesmo valor', false]
  ];
  for (const [fields, text, lowered] of cases) {
    assert.deepEqual(WaiterStats.reopenResult(reopened(fields)), { text, lowered }, JSON.stringify(fields));
  }
});

test('planilha: abas de reaberturas e cancelamentos, só do período', () => {
  const withAudit = {
    ...state,
    reopens: [reopened({ at: BEFORE }), reopened({ afterCents: 6000 }), reopened({ afterCents: null, closedAgainAt: null, closedAgainBy: null })],
    cancels: [
      { at: BEFORE, waiterId: 'ana', name: 'Antigo', table: '', removed: false, product: 'Cerveja', qty: 9 },
      { at: at(15), waiterId: 'bruno', name: 'João', table: '8', removed: true, product: 'Cerveja', qty: 2 }
    ]
  };
  const all = Object.fromEntries(Excel.buildSheets(withAudit, START).map((s) => [s.name, s]));
  for (const sheet of Object.values(all)) {
    for (const row of sheet.rows) assert.equal(row.length, sheet.headers.length, sheet.name);
    assert.equal(sheet.widths.length, sheet.headers.length, sheet.name);
  }
  const r = all.Reaberturas;
  assert.deepEqual(column(r, 'Reaberta por'), ['Bruno', 'Bruno']);
  assert.deepEqual(column(r, 'Pago antes'), [100, 100]);
  assert.deepEqual(column(r, 'Valor depois'), [60, '']);
  assert.deepEqual(column(r, 'Diferença'), [-40, '']);
  assert.deepEqual(column(r, 'Encerrada de novo por'), ['Ana', '']);
  assert.deepEqual(column(r, 'Conferir'), ['Sim', 'Não']);
  const c = all.Cancelamentos;
  assert.deepEqual(column(c, 'Cliente'), ['João']);
  assert.deepEqual(column(c, 'Quantidade'), [2]);
  assert.deepEqual(column(c, 'Comanda excluída'), ['Sim']);
});
