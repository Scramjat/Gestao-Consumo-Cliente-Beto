/* =========================================================
   Segurança: senhas, sessão e limite de tentativas
   A entrada confere a senha pelo HASH (scrypt), que não dá para
   desfazer. Para o admin do bar e o dono da plataforma poderem
   VER a senha (suporte), ela também fica criptografada (AES-GCM)
   com uma chave tirada do SESSION_SECRET, que não está no banco
   nem nas cópias de segurança.
   ========================================================= */

const crypto = require('crypto');

const scrypt = (password, salt) => new Promise((resolve, reject) => {
  crypto.scrypt(String(password), salt, 64, (err, key) => (err ? reject(err) : resolve(key)));
});

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(password, stored) {
  const [alg, saltB64, keyB64] = String(stored || '').split('$');
  if (alg !== 'scrypt' || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scrypt(password, Buffer.from(saltB64, 'base64'));
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

/* ---------- Senha que dá para ver (criptografada) ---------- */
const cipherKey = (secret) => Buffer.from(crypto.hkdfSync('sha256', String(secret), '', 'comanda:senhas', 32));

/** "v1$iv$tag$texto", tudo em base64. */
function encrypt(text, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', cipherKey(secret), iv);
  const data = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), data].map((p) => (typeof p === 'string' ? p : p.toString('base64'))).join('$');
}

/** A senha, ou null se não houver (ou se o SESSION_SECRET mudou). */
function decrypt(stored, secret) {
  const [version, iv, tag, data] = String(stored || '').split('$');
  if (version !== 'v1' || !iv || !tag || !data) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', cipherKey(secret), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/* ---------- Sessão (token assinado) ---------- */
const sign = (payload, secret) => crypto.createHmac('sha256', secret).update(payload).digest('base64url');

/** `tipo` separa os acessos: um token de um tipo nunca vale no lugar de outro. */
function createToken(tipo, data, ttlMs, secret) {
  const payload = Buffer.from(JSON.stringify({ ...data, t: tipo, exp: Date.now() + ttlMs })).toString('base64url');
  return `${payload}.${sign(payload, secret)}`;
}

function verifyToken(tipo, token, secret) {
  const [payload, signature] = String(token || '').split('.');
  if (!payload || !signature) return null;
  const expected = Buffer.from(sign(payload, secret));
  const received = Buffer.from(signature);
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return data.t === tipo && data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}

/* ---------- Limite de tentativas ---------- */
/**
 * Conta erros por chave (aparelho, login...). Cada chave tem o seu limite, assim
 * os erros de um estabelecimento não bloqueiam os outros.
 */
function createLimiter({ windowMs = 10 * 60 * 1000 } = {}) {
  const entries = new Map();
  const current = (key) => {
    const entry = entries.get(key);
    if (entry && entry.resetAt > Date.now()) return entry;
    entries.delete(key);
    return null;
  };
  const sweep = setInterval(() => { for (const key of entries.keys()) current(key); }, windowMs);
  sweep.unref();

  return {
    /** rules: [[chave, máximo de erros], ...] */
    blocked: (rules) => rules.some(([key, max]) => (current(key)?.count || 0) >= max),
    /** Conta a tentativa antes de conferir a senha, para pedidos simultâneos não furarem o limite. */
    hit(rules) {
      for (const [key] of rules) {
        const entry = current(key);
        if (entry) entry.count += 1;
        else entries.set(key, { count: 1, resetAt: Date.now() + windowMs });
      }
    },
    /** A senha estava certa: esta tentativa não conta como erro. */
    forgive(rules) {
      for (const [key] of rules) {
        const entry = current(key);
        if (entry) entry.count -= 1;
      }
    },
    clear: (key) => { entries.delete(key); }
  };
}

const digest = (value) => crypto.createHash('sha256').update(String(value)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));

module.exports = {
  hashPassword, verifyPassword, encrypt, decrypt,
  createToken, verifyToken, createLimiter, safeEqual
};
