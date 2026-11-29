/* =========================================================
   Banco de dados (Postgres)
   Cada linha pertence a um estabelecimento. As chaves compostas
   (estabelecimento_id, id) fazem o próprio banco recusar qualquer
   ligação entre dados de estabelecimentos diferentes.

   Dinheiro é sempre guardado em centavos (inteiro).
   ========================================================= */

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS estabelecimentos (
     id text PRIMARY KEY,
     nome text NOT NULL,
     login text NOT NULL UNIQUE,
     senha_hash text NOT NULL,
     pin_hash text NOT NULL,
     ativo boolean NOT NULL DEFAULT true,
     versao_sessao integer NOT NULL DEFAULT 1,
     versao_pin integer NOT NULL DEFAULT 1,
     revisao bigint NOT NULL DEFAULT 0,
     criado_em timestamptz NOT NULL DEFAULT now(),
     ultimo_acesso timestamptz
   )`,
  // Cadastro do cliente da plataforma (todos opcionais). Só o painel do dono vê.
  `ALTER TABLE estabelecimentos
     ADD COLUMN IF NOT EXISTS responsavel text NOT NULL DEFAULT '',
     ADD COLUMN IF NOT EXISTS telefone text NOT NULL DEFAULT '',
     ADD COLUMN IF NOT EXISTS email text NOT NULL DEFAULT '',
     ADD COLUMN IF NOT EXISTS documento text NOT NULL DEFAULT '',
     ADD COLUMN IF NOT EXISTS endereco text NOT NULL DEFAULT ''`,
  `CREATE TABLE IF NOT EXISTS funcionarios (
     estabelecimento_id text NOT NULL REFERENCES estabelecimentos (id),
     id text NOT NULL,
     nome text NOT NULL,
     nome_chave text NOT NULL,
     ativo boolean NOT NULL DEFAULT true,
     criado_em timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (estabelecimento_id, id)
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS funcionarios_nome_ativo
     ON funcionarios (estabelecimento_id, nome_chave) WHERE ativo`,
  `CREATE TABLE IF NOT EXISTS produtos (
     estabelecimento_id text NOT NULL REFERENCES estabelecimentos (id),
     id text NOT NULL,
     nome text NOT NULL,
     nome_chave text NOT NULL,
     preco_centavos integer NOT NULL CHECK (preco_centavos >= 0),
     ativo boolean NOT NULL DEFAULT true,
     PRIMARY KEY (estabelecimento_id, id)
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS produtos_nome_ativo
     ON produtos (estabelecimento_id, nome_chave) WHERE ativo`,
  `CREATE TABLE IF NOT EXISTS comandas (
     estabelecimento_id text NOT NULL REFERENCES estabelecimentos (id),
     id text NOT NULL,
     cliente text NOT NULL,
     cpf text NOT NULL DEFAULT '',
     mesa text NOT NULL DEFAULT '',
     garcom_id text NOT NULL,
     aberta_por text NOT NULL,
     criada_em timestamptz NOT NULL DEFAULT now(),
     encerrada_em timestamptz,
     encerrada_por text,
     pagamento jsonb,
     PRIMARY KEY (estabelecimento_id, id),
     FOREIGN KEY (estabelecimento_id, garcom_id) REFERENCES funcionarios (estabelecimento_id, id),
     FOREIGN KEY (estabelecimento_id, aberta_por) REFERENCES funcionarios (estabelecimento_id, id),
     FOREIGN KEY (estabelecimento_id, encerrada_por) REFERENCES funcionarios (estabelecimento_id, id)
   )`,
  // Cada pessoa da equipe entra com o próprio login. O login é único entre todos os bares.
  // senha_hash confere a entrada; senha_cripto deixa o admin ver a senha (suporte).
  `ALTER TABLE funcionarios
     ADD COLUMN IF NOT EXISTS login text,
     ADD COLUMN IF NOT EXISTS senha_hash text,
     ADD COLUMN IF NOT EXISTS senha_cripto text,
     ADD COLUMN IF NOT EXISTS admin boolean NOT NULL DEFAULT false,
     ADD COLUMN IF NOT EXISTS versao_sessao integer NOT NULL DEFAULT 1,
     ADD COLUMN IF NOT EXISTS ultimo_acesso timestamptz,
     ADD COLUMN IF NOT EXISTS ultima_atividade timestamptz`,
  `CREATE UNIQUE INDEX IF NOT EXISTS funcionarios_login ON funcionarios (login) WHERE login IS NOT NULL`,
  // O dono do bar: o admin criado pela plataforma. A senha e o PIN do bar saíram de uso.
  `ALTER TABLE estabelecimentos ADD COLUMN IF NOT EXISTS dono_id text`,
  `ALTER TABLE estabelecimentos ALTER COLUMN senha_hash DROP NOT NULL`,
  `ALTER TABLE estabelecimentos ALTER COLUMN pin_hash DROP NOT NULL`,
  `CREATE INDEX IF NOT EXISTS comandas_encerradas ON comandas (estabelecimento_id, encerrada_em)`,
  `CREATE TABLE IF NOT EXISTS pedidos (
     estabelecimento_id text NOT NULL,
     id text NOT NULL,
     comanda_id text NOT NULL,
     produto text NOT NULL,
     produto_chave text NOT NULL,
     quantidade integer NOT NULL CHECK (quantidade > 0),
     cancelada integer NOT NULL DEFAULT 0 CHECK (cancelada >= 0 AND cancelada <= quantidade),
     garcom_id text NOT NULL,
     criado_em timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (estabelecimento_id, id),
     FOREIGN KEY (estabelecimento_id, comanda_id) REFERENCES comandas (estabelecimento_id, id) ON DELETE CASCADE,
     FOREIGN KEY (estabelecimento_id, garcom_id) REFERENCES funcionarios (estabelecimento_id, id)
   )`,
  `CREATE INDEX IF NOT EXISTS pedidos_comanda ON pedidos (estabelecimento_id, comanda_id)`,
  // Histórico do que desfaz ou apaga algo (cancelar, encerrar, reabrir, excluir, trocar garçom)
  `CREATE TABLE IF NOT EXISTS eventos (
     estabelecimento_id text NOT NULL REFERENCES estabelecimentos (id),
     id text NOT NULL,
     tipo text NOT NULL,
     comanda_id text,
     garcom_id text,
     detalhes jsonb,
     criado_em timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (estabelecimento_id, id)
   )`,
  `CREATE INDEX IF NOT EXISTS eventos_periodo ON eventos (estabelecimento_id, criado_em)`,
  // Evento: a noite (ou o dia) de trabalho. Toda comanda pertence a um evento.
  // (A tabela "eventos" já é o histórico de cancelamentos; por isso o nome "noites".)
  `CREATE TABLE IF NOT EXISTS noites (
     estabelecimento_id text NOT NULL REFERENCES estabelecimentos (id),
     id text NOT NULL,
     nome text NOT NULL,
     inicio timestamptz NOT NULL,
     fim timestamptz NOT NULL CHECK (fim > inicio),
     criada_por text NOT NULL,
     criada_em timestamptz NOT NULL DEFAULT now(),
     encerrada_em timestamptz,
     encerrada_por text,
     PRIMARY KEY (estabelecimento_id, id),
     FOREIGN KEY (estabelecimento_id, criada_por) REFERENCES funcionarios (estabelecimento_id, id),
     FOREIGN KEY (estabelecimento_id, encerrada_por) REFERENCES funcionarios (estabelecimento_id, id)
   )`,
  `CREATE INDEX IF NOT EXISTS noites_encerradas ON noites (estabelecimento_id, encerrada_em)`,
  // Data e horário são opcionais; a hora da criação (criada_em) é sempre gravada
  `ALTER TABLE noites ALTER COLUMN inicio DROP NOT NULL, ALTER COLUMN fim DROP NOT NULL`,
  // Clientes fixos do bar: a comanda só abre para quem está aqui
  `CREATE TABLE IF NOT EXISTS clientes (
     estabelecimento_id text NOT NULL REFERENCES estabelecimentos (id),
     id text NOT NULL,
     nome text NOT NULL,
     nome_chave text NOT NULL,
     cpf text NOT NULL DEFAULT '',
     telefone text NOT NULL DEFAULT '',
     email text NOT NULL DEFAULT '',
     observacao text NOT NULL DEFAULT '',
     ativo boolean NOT NULL DEFAULT true,
     criado_em timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (estabelecimento_id, id)
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS clientes_cpf_ativo ON clientes (estabelecimento_id, cpf) WHERE ativo AND cpf <> ''`,
  `ALTER TABLE comandas ADD COLUMN IF NOT EXISTS noite_id text, ADD COLUMN IF NOT EXISTS cliente_id text`,
  `CREATE INDEX IF NOT EXISTS comandas_noite ON comandas (estabelecimento_id, noite_id)`,
  `DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'comandas_noite_fk') THEN
       ALTER TABLE comandas ADD CONSTRAINT comandas_noite_fk
         FOREIGN KEY (estabelecimento_id, noite_id) REFERENCES noites (estabelecimento_id, id);
     END IF;
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'comandas_cliente_fk') THEN
       ALTER TABLE comandas ADD CONSTRAINT comandas_cliente_fk
         FOREIGN KEY (estabelecimento_id, cliente_id) REFERENCES clientes (estabelecimento_id, id);
     END IF;
   END $$`,
  // Anotada pela ferramenta de cópia de segurança (scripts/backup.js)
  `CREATE TABLE IF NOT EXISTS copias (
     id text PRIMARY KEY,
     criada_em timestamptz NOT NULL DEFAULT now(),
     tamanho bigint NOT NULL,
     conferida boolean NOT NULL
   )`
];

// O Neon "dorme" quando fica parado: a primeira conexão depois disso pode falhar uma vez
const retriable = (e) => /terminat|ECONNRESET|ETIMEDOUT|EPIPE|57P01|08006|08003/i.test(`${e.code} ${e.message}`);

function createDb({ pool, log = () => {} }) {
  pool.on('error', (e) => log(`Banco: conexão ociosa caiu (${e.message})`));

  /** Abre uma conexão e começa a transação. Só o começo é repetido: nada foi gravado ainda. */
  async function begin(mode) {
    for (let attempt = 1; ; attempt++) {
      let client;
      try {
        client = await pool.connect();
        await client.query(`BEGIN ${mode}`);
        return client;
      } catch (e) {
        if (client) client.release(e);
        if (attempt > 1 || !retriable(e)) throw e;
        await new Promise((r) => setTimeout(r, 1200));
      }
    }
  }

  async function run(mode, work) {
    const client = await begin(mode);
    let broken;
    try {
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) { broken = rollbackError; }
      throw e;
    } finally {
      client.release(broken);
    }
  }

  return {
    /** Várias gravações que valem todas ou nenhuma. */
    tx: (work) => run('ISOLATION LEVEL READ COMMITTED', work),
    /** Várias leituras que enxergam o banco num mesmo instante. */
    snapshot: (work) => run('ISOLATION LEVEL REPEATABLE READ READ ONLY', work),

    async query(text, params) {
      return run('', (c) => c.query(text, params));
    },

    /** Cria as tabelas e roda `migrate(c)` na mesma transação (dados que precisam mudar de formato). */
    async init(migrate = async () => {}) {
      await run('', async (c) => {
        // Impede que dois servidores criem as tabelas ao mesmo tempo
        await c.query('SELECT pg_advisory_xact_lock(727001)');
        for (const sql of SCHEMA) await c.query(sql);
        await migrate(c);
      });
    },

    close: () => pool.end()
  };
}

/** `PGSSL=disable` desliga o SSL (só para um Postgres local). */
function createPool(databaseUrl) {
  const { Pool } = require('pg');
  const ssl = process.env.PGSSL === 'disable' ? false : { rejectUnauthorized: true };
  return new Pool({
    connectionString: databaseUrl,
    ssl,
    max: 5,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 20000
  });
}

module.exports = { createDb, createPool };
