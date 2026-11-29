/* =========================================================
   Estabelecimentos: entrada de cada usuário e o que o dono da
   plataforma faz (criar, ver, editar, suspender, excluir e
   trocar a senha do admin dono de cada bar)
   ========================================================= */

const crypto = require('crypto');
const Auth = require('./auth.js');
const V = require('./validar.js');
const U = require('./usuarios.js');
const Utils = require('../assets/js/utils.js');
const Billing = require('../assets/js/billing.js');

const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const PLATFORM_TTL_MS = 12 * 3600 * 1000;

const iso = (d) => (d ? new Date(d).toISOString() : null);

/** O que a tela do bar pode saber do estabelecimento. */
const publicInfo = (r) => ({
  id: r.id,
  nome: r.nome,
  login: r.login,
  ativo: r.ativo,
  criadoEm: iso(r.criado_em),
  ultimoAcesso: iso(r.ultimo_acesso)
});

/** O que o painel do dono vê: o público mais o cadastro (contato e documento). */
const ownerInfo = (r) => ({
  ...publicInfo(r),
  responsavel: r.responsavel,
  telefone: r.telefone,
  email: r.email,
  documento: r.documento,
  endereco: r.endereco
});

/** CPF (11 números) ou CNPJ (14, também o alfanumérico), guardado sem pontuação. */
function validDocument(value) {
  const doc = V.text(value, { field: 'CNPJ ou CPF', max: 30 }).toUpperCase().replace(/[\s./-]/g, '');
  if (!doc) return '';
  if (/^\d{11}$/.test(doc)) {
    if (!Utils.isValidCPF(doc)) V.fail(400, 'CPF inválido.');
  } else if (!Utils.isValidCNPJ(doc)) {
    V.fail(400, doc.length === 14 ? 'CNPJ inválido.' : 'Digite um CPF (11 números) ou um CNPJ (14 caracteres).');
  }
  return doc;
}

const CONTACT = {
  responsavel: (v) => V.text(v, { field: 'Responsável', max: 80 }),
  telefone: (v) => V.phone(v),
  email: V.email,
  documento: validDocument,
  endereco: (v) => V.text(v, { field: 'Endereço', max: 200 })
};

/** Campos de cadastro enviados (os que não vieram ficam como estão, ou vazios ao criar). */
function contactFields(body, current = {}) {
  return Object.fromEntries(Object.entries(CONTACT).map(([name, check]) => [
    name, body[name] === undefined ? (current[name] ?? '') : check(body[name])
  ]));
}

function createEstablishments({ db, secret, log = () => {} }) {
  let dummyHash = null;
  const lastTouch = new Map();   // usuário -> última vez que a atividade foi gravada

  async function find(id) {
    const { rows } = await db.query('SELECT * FROM estabelecimentos WHERE id = $1', [id]);
    return rows[0] || null;
  }

  async function required(id) {
    return (await find(id)) || V.fail(404, 'Estabelecimento não encontrado.');
  }

  async function ownerOf(est) {
    const { rows } = await db.query(
      'SELECT * FROM funcionarios WHERE estabelecimento_id = $1 AND id = $2', [est.id, est.dono_id]
    );
    return rows[0] || V.fail(500, 'O dono deste estabelecimento não foi encontrado.');
  }

  /**
   * Bares da versão com login único do bar e PIN: o login e a senha do bar
   * viram o usuário admin "dono" (a mesma senha continua valendo). Funcionários
   * antigos ficam sem login até um admin dar um a eles.
   */
  async function migrate(c) {
    const { rows } = await c.query('SELECT * FROM estabelecimentos WHERE dono_id IS NULL AND senha_hash IS NOT NULL');
    for (const est of rows) {
      const taken = await c.query(
        'SELECT 1 FROM funcionarios WHERE estabelecimento_id = $1 AND nome_chave = $2 AND ativo', [est.id, 'dono']
      );
      const nome = taken.rows.length ? `Dono (${est.login})` : 'Dono';
      const id = V.newId();
      await c.query(
        `INSERT INTO funcionarios (estabelecimento_id, id, nome, nome_chave, login, senha_hash, admin)
         VALUES ($1, $2, $3, $4, $5, $6, true)`,
        [est.id, id, nome, Billing.norm(nome), est.login, est.senha_hash]
      );
      await c.query('UPDATE estabelecimentos SET dono_id = $2, senha_hash = NULL, pin_hash = NULL WHERE id = $1', [est.id, id]);
      log(`Estabelecimento ${est.login}: login do bar virou o usuário admin dono`);
    }
    await migrateTabs(c);
  }

  /**
   * Comandas de antes dos eventos e do cadastro de clientes: as encerradas vão
   * para um evento encerrado, as abertas para um evento aberto, e cada nome (ou
   * CPF) vira um cliente cadastrado. Roda uma vez; depois não acha mais nada.
   */
  async function migrateTabs(c) {
    const { rows: bars } = await c.query(
      `SELECT DISTINCT e.id, e.login, e.dono_id FROM estabelecimentos e
         JOIN comandas t ON t.estabelecimento_id = e.id
        WHERE (t.noite_id IS NULL OR t.cliente_id IS NULL) AND e.dono_id IS NOT NULL`
    );
    for (const est of bars) {
      const groups = [
        ['encerrada_em IS NOT NULL', 'Antes dos eventos', true],
        ['encerrada_em IS NULL', 'Contas abertas da versão anterior', false]
      ];
      for (const [where, nome, closed] of groups) {
        const { rows: [span] } = await c.query(
          `SELECT count(*)::int AS n, min(criada_em) AS de, max(coalesce(encerrada_em, criada_em)) AS ate
             FROM comandas WHERE estabelecimento_id = $1 AND noite_id IS NULL AND ${where}`,
          [est.id]
        );
        if (!span.n) continue;
        const id = V.newId();
        const de = new Date(span.de);
        const ate = new Date(Math.max(new Date(span.ate).getTime(), de.getTime()) + (closed ? 1000 : 12 * 3600 * 1000));
        await c.query(
          `INSERT INTO noites (estabelecimento_id, id, nome, inicio, fim, criada_por, encerrada_em, encerrada_por)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [est.id, id, nome, de, ate, est.dono_id, closed ? ate : null, closed ? est.dono_id : null]
        );
        await c.query(
          `UPDATE comandas SET noite_id = $2 WHERE estabelecimento_id = $1 AND noite_id IS NULL AND ${where}`, [est.id, id]
        );
      }

      // Um cliente por CPF; sem CPF, um por nome
      const { rows: tabs } = await c.query(
        `SELECT id, cliente, cpf FROM comandas WHERE estabelecimento_id = $1 AND cliente_id IS NULL ORDER BY criada_em`,
        [est.id]
      );
      const known = new Map();
      for (const tab of tabs) {
        const key = tab.cpf ? `cpf:${tab.cpf}` : `nome:${Billing.norm(tab.cliente)}`;
        if (!known.has(key)) {
          const id = V.newId();
          await c.query(
            `INSERT INTO clientes (estabelecimento_id, id, nome, nome_chave, cpf) VALUES ($1, $2, $3, $4, $5)`,
            [est.id, id, tab.cliente, Billing.norm(tab.cliente), tab.cpf]
          );
          known.set(key, { id, tabs: [] });
        }
        known.get(key).tabs.push(tab.id);
      }
      for (const { id, tabs: ids } of known.values()) {
        await c.query(
          'UPDATE comandas SET cliente_id = $2 WHERE estabelecimento_id = $1 AND id = ANY($3)', [est.id, id, ids]
        );
      }
      log(`Estabelecimento ${est.login}: comandas antigas ligadas a eventos e ${known.size} clientes cadastrados`);
    }
    // Daqui em diante, toda comanda tem evento
    const { rows: [left] } = await c.query('SELECT count(*)::int AS n FROM comandas WHERE noite_id IS NULL');
    if (!left.n) await c.query('ALTER TABLE comandas ALTER COLUMN noite_id SET NOT NULL');
  }

  /* ---------- Entrada de cada usuário ---------- */
  const sessionToken = (user, est) => Auth.createToken(
    'usr', { sub: user.id, e: est.id, v: user.versao_sessao, s: est.versao_sessao }, SESSION_TTL_MS, secret
  );

  async function login(usuario, senha) {
    const { rows } = await db.query(
      'SELECT * FROM funcionarios WHERE login = $1', [U.normalizeLogin(usuario)]
    );
    const found = rows[0];
    // A conta do hash sempre roda, mesmo sem usuário, para o tempo de resposta não revelar nada
    dummyHash ||= await Auth.hashPassword('sem-conta');
    const ok = await Auth.verifyPassword(String(senha || '').trim(), found?.senha_hash || dummyHash);
    if (!found || !found.senha_hash || !ok) return null;
    const est = await required(found.estabelecimento_id);
    if (!est.ativo) V.fail(403, 'O acesso deste estabelecimento está suspenso.');
    if (!found.ativo) V.fail(403, 'Seu acesso foi desativado. Fale com um administrador do bar.');
    await db.query('UPDATE funcionarios SET ultimo_acesso = now(), ultima_atividade = now() WHERE estabelecimento_id = $1 AND id = $2', [est.id, found.id]);
    await db.query('UPDATE estabelecimentos SET ultimo_acesso = now() WHERE id = $1', [est.id]);
    return { token: sessionToken(found, est), estabelecimento: publicInfo(est), usuario: U.sessionUser(found, est) };
  }

  /**
   * Usuário e estabelecimento do token. Confere no banco: desativar, trocar a
   * senha ou suspender o bar vale na hora.
   */
  async function fromToken(token) {
    const data = Auth.verifyToken('usr', token, secret);
    if (!data) return null;
    const { rows } = await db.query(
      `SELECT f.*, e.ativo AS est_ativo, e.versao_sessao AS est_versao
         FROM funcionarios f JOIN estabelecimentos e ON e.id = f.estabelecimento_id
        WHERE f.estabelecimento_id = $1 AND f.id = $2`,
      [data.e, data.sub]
    );
    const user = rows[0];
    if (!user || !user.ativo || !user.senha_hash || user.versao_sessao !== data.v || user.est_versao !== data.s) return null;
    if (!user.est_ativo) V.fail(403, 'O acesso deste estabelecimento está suspenso.');
    touch(user);
    return { est: await required(data.e), user };
  }

  /** Guarda que o usuário está em atividade (no máximo uma gravação por minuto). */
  function touch(user) {
    const now = Date.now();
    if (now - (lastTouch.get(user.id) || 0) < 60 * 1000) return;
    lastTouch.set(user.id, now);
    db.query(
      'UPDATE funcionarios SET ultima_atividade = now() WHERE estabelecimento_id = $1 AND id = $2',
      [user.estabelecimento_id, user.id]
    ).catch((e) => log(`Atividade de ${user.login}: ${e.message}`));
  }

  /** Troca a própria senha. Desconecta os outros aparelhos da pessoa e devolve uma sessão nova. */
  async function setOwnPassword(est, user, value) {
    const { hash, cripto } = await U.credentials(U.validPassword(value), secret);
    const { rows } = await db.query(
      `UPDATE funcionarios SET senha_hash = $3, senha_cripto = $4, versao_sessao = versao_sessao + 1
        WHERE estabelecimento_id = $1 AND id = $2 RETURNING *`,
      [est.id, user.id, hash, cripto]
    );
    return { token: sessionToken(rows[0], est) };
  }

  /** A própria senha, para a pessoa ver em Minha conta (null se for antiga, de antes de dar para ver). */
  const ownPassword = (user) => ({ senha: Auth.decrypt(user.senha_cripto, secret) });

  /** Sessão nova para quem acabou de trocar a própria senha pela tela de usuários. */
  const freshToken = async (est, userId) => {
    const { rows } = await db.query(
      'SELECT * FROM funcionarios WHERE estabelecimento_id = $1 AND id = $2', [est.id, userId]
    );
    return sessionToken(rows[0], await required(est.id));
  };

  /* ---------- Dono da plataforma ---------- */
  async function list() {
    const { rows } = await db.query('SELECT * FROM estabelecimentos ORDER BY lower(nome), login');
    return rows.map(ownerInfo);
  }

  /** Detalhes de um bar, com a senha do admin dono (para dar suporte). */
  async function details(id) {
    const est = await required(id);
    const owner = await ownerOf(est);
    return {
      estabelecimento: ownerInfo(est),
      dono: { nome: owner.nome, login: owner.login, senha: Auth.decrypt(owner.senha_cripto, secret) }
    };
  }

  /** A cópia de segurança mais recente, ou null se nunca houve uma. */
  async function lastCopy() {
    const { rows } = await db.query('SELECT criada_em, conferida FROM copias ORDER BY criada_em DESC LIMIT 1');
    return rows[0] ? { criadaEm: iso(rows[0].criada_em), conferida: rows[0].conferida } : null;
  }

  /** Cria o bar e o usuário admin dono, com o login e a senha escolhidos pela plataforma. */
  async function create(body) {
    const name = V.text(body.nome, { field: 'Nome', min: 2, max: 80 });
    const newLogin = U.validLogin(body.login);
    const { hash, cripto } = await U.credentials(U.validPassword(body.senha), secret);
    const contact = contactFields(body);
    const ownerName = contact.responsavel || 'Dono';
    const id = V.newId();
    const ownerId = V.newId();
    try {
      await db.tx(async (c) => {
        await c.query(
          `INSERT INTO estabelecimentos
             (id, nome, login, dono_id, responsavel, telefone, email, documento, endereco)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [id, name, newLogin, ownerId, contact.responsavel, contact.telefone, contact.email, contact.documento, contact.endereco]
        );
        await c.query(
          `INSERT INTO funcionarios (estabelecimento_id, id, nome, nome_chave, login, senha_hash, senha_cripto, admin)
           VALUES ($1, $2, $3, $4, $5, $6, $7, true)`,
          [id, ownerId, ownerName.slice(0, 40), Billing.norm(ownerName.slice(0, 40)), newLogin, hash, cripto]
        );
      });
    } catch (e) {
      U.loginTaken(e);
    }
    log(`Estabelecimento criado: ${newLogin}`);
    return { estabelecimento: ownerInfo(await required(id)) };
  }

  /**
   * Muda nome, login do dono, situação ou cadastro; o que não vier fica como está.
   * Trocar o login não desconecta os aparelhos (a sessão é pelo id).
   */
  async function update(id, body) {
    const { nome, login: usuario, ativo } = body;
    const found = await required(id);
    const contact = contactFields(body, found);
    const name = nome === undefined ? found.nome : V.text(nome, { field: 'Nome', min: 2, max: 80 });
    const newLogin = usuario === undefined ? found.login : U.validLogin(usuario);
    if (ativo !== undefined && typeof ativo !== 'boolean') V.fail(400, 'Situação inválida.');
    const active = ativo === undefined ? found.ativo : ativo;
    try {
      await db.tx(async (c) => {
        await c.query(
          `UPDATE estabelecimentos SET nome = $2, login = $3, ativo = $4,
             responsavel = $5, telefone = $6, email = $7, documento = $8, endereco = $9
           WHERE id = $1`,
          [
            id, name, newLogin, active,
            contact.responsavel, contact.telefone, contact.email, contact.documento, contact.endereco
          ]
        );
        await c.query(
          'UPDATE funcionarios SET login = $3 WHERE estabelecimento_id = $1 AND id = $2', [id, found.dono_id, newLogin]
        );
      });
    } catch (e) {
      U.loginTaken(e);
    }
    if (active !== found.ativo) log(`Estabelecimento ${found.login}: ${active ? 'reativado' : 'suspenso'}`);
    if (newLogin !== found.login) log(`Estabelecimento ${found.login}: login do dono trocado para ${newLogin}`);
    return ownerInfo(await required(id));
  }

  /** A plataforma troca a senha do dono (suporte). Desconecta os aparelhos dele. */
  async function setOwnerPassword(id, value) {
    const est = await required(id);
    const { hash, cripto } = await U.credentials(U.validPassword(value), secret);
    await db.query(
      `UPDATE funcionarios SET senha_hash = $3, senha_cripto = $4, versao_sessao = versao_sessao + 1
        WHERE estabelecimento_id = $1 AND id = $2`,
      [est.id, est.dono_id, hash, cripto]
    );
    log(`Senha do dono trocada pela plataforma: ${est.login}`);
    return details(id);
  }

  /**
   * Apaga o estabelecimento e tudo dele (equipe, produtos, contas, pedidos, histórico).
   * Não tem volta: só restaurando uma cópia de segurança do banco inteiro.
   * `confirmacao` precisa ser o login do dono, para não apagar o errado.
   */
  async function remove(id, confirmacao) {
    const found = await required(id);
    if (U.normalizeLogin(confirmacao) !== found.login) {
      V.fail(400, 'Digite o login do dono do estabelecimento para confirmar.');
    }
    await db.tx(async (c) => {
      // Trava a linha: ninguém grava nele enquanto apaga
      await c.query('SELECT id FROM estabelecimentos WHERE id = $1 FOR UPDATE', [id]);
      for (const table of ['eventos', 'pedidos', 'comandas', 'noites', 'clientes', 'funcionarios', 'produtos']) {
        await c.query(`DELETE FROM ${table} WHERE estabelecimento_id = $1`, [id]);
      }
      await c.query('DELETE FROM estabelecimentos WHERE id = $1', [id]);
    });
    log(`Estabelecimento excluído pelo dono da plataforma: ${found.login}`);
    return { ok: true };
  }

  /* A sessão do dono carrega uma marca da senha atual: trocar a senha encerra as sessões antigas */
  const platform = ({ login: ownerLogin, password }) => {
    const version = crypto.createHmac('sha256', secret).update(`dono:${password}`).digest('base64url');
    return {
      login(usuario, senha) {
        // As duas comparações sempre rodam
        const sameLogin = Auth.safeEqual(U.normalizeLogin(usuario), U.normalizeLogin(ownerLogin));
        const samePassword = Auth.safeEqual(String(senha || ''), password);
        return sameLogin && samePassword
          ? { token: Auth.createToken('dono', { v: version }, PLATFORM_TTL_MS, secret) }
          : null;
      },
      /** Confere de novo a senha do dono (para ações sem volta, como excluir). */
      checkPassword(senha) {
        return Auth.safeEqual(String(senha || ''), password);
      },
      isOwner(token) {
        const data = Auth.verifyToken('dono', token, secret);
        return !!data && data.v === version;
      }
    };
  };

  return {
    publicInfo, migrate, login, fromToken, setOwnPassword, ownPassword, freshToken,
    list, details, lastCopy, create, update, setOwnerPassword, remove, platform
  };
}

module.exports = { createEstablishments };
