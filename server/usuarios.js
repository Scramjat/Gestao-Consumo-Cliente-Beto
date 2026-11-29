/* =========================================================
   Usuários dos bares: login, senha e papel (admin ou não)

   Cada pessoa da equipe é uma linha de `funcionarios`. Quem tem
   login entra no sistema; quem é admin vê e muda tudo do bar,
   inclusive a equipe e as senhas. O "dono" é o admin criado pela
   plataforma: ninguém do bar consegue desativá-lo nem tirar o
   admin dele (só o painel da plataforma muda a senha dele).
   ========================================================= */

const Auth = require('./auth.js');
const V = require('./validar.js');

const MIN_PASSWORD = 6;
const MAX_PASSWORD = 64;
// Sem atividade há mais que isso: deixa de aparecer como "online"
const ONLINE_MS = 3 * 60 * 1000;

const iso = (d) => (d ? new Date(d).toISOString() : null);

// O banco não aceita o caractere nulo
const normalizeLogin = (value) => String(value || '').replaceAll('\u0000', '').trim().toLowerCase();

function validLogin(value) {
  const login = normalizeLogin(value);
  if (!/^[a-z0-9](?:[a-z0-9._-]{1,38})[a-z0-9]$/.test(login)) {
    V.fail(400, 'Login: use de 3 a 40 letras sem acento, números, ponto, hífen ou _.');
  }
  return login;
}

function validPassword(value) {
  if (value !== undefined && value !== null && typeof value !== 'string') V.fail(400, 'Senha inválida.');
  const password = String(value || '').trim();
  if (password.length < MIN_PASSWORD) V.fail(400, `A senha precisa ter pelo menos ${MIN_PASSWORD} caracteres.`);
  if (password.length > MAX_PASSWORD) V.fail(400, `A senha pode ter no máximo ${MAX_PASSWORD} caracteres.`);
  return password;
}

/** Hash (para conferir a entrada) e cópia criptografada (para o admin ver). */
async function credentials(password, secret) {
  return { hash: await Auth.hashPassword(password), cripto: Auth.encrypt(password, secret) };
}

const isOnline = (r) => !!r.ultima_atividade && Date.now() - new Date(r.ultima_atividade).getTime() < ONLINE_MS;

/** Quem está logado, como o próprio aparelho vê. */
const sessionUser = (r, est) => ({
  id: r.id,
  nome: r.nome,
  login: r.login,
  admin: r.admin,
  dono: !!est && est.dono_id === r.id
});

/** A tela de usuários do admin: inclui a senha (se der para ver) e quem está online. */
const adminView = (r, est, secret) => ({
  ...sessionUser(r, est),
  ativo: r.ativo,
  senha: Auth.decrypt(r.senha_cripto, secret),
  temSenha: !!r.senha_hash,
  online: r.ativo && isOnline(r),
  ultimoAcesso: iso(r.ultimo_acesso),
  ultimaAtividade: iso(r.ultima_atividade)
});

/** Erro de login repetido (índice único) vira uma mensagem clara. */
function loginTaken(e) {
  if (e.code === '23505' && /login/.test(e.constraint || '')) V.fail(409, 'Esse login já está em uso. Escolha outro.');
  throw e;
}

module.exports = {
  MIN_PASSWORD, normalizeLogin, validLogin, validPassword, credentials, sessionUser, adminView, loginTaken
};
