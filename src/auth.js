// Passwords (PBKDF2-SHA256) and login sessions (random token in an HttpOnly cookie;
// only its SHA-256 hash is stored, so a leaked database can't be used to log in).

const enc = new TextEncoder();
const ITERATIONS = 100000;
const DAY = 864e5;
const SESSION_DAYS = 30;

const toB64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function randomId(len = 12) {
  const abc = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let out = '';
  for (const b of bytes) out += abc[b % abc.length];
  return out;
}

export async function hashPassword(password, salt = crypto.getRandomValues(new Uint8Array(16)), iterations = ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return `pbkdf2$${iterations}$${toB64(salt)}$${toB64(bits)}`;
}

export async function checkPassword(password, stored) {
  if (!stored || typeof password !== 'string') return false;
  const [kind, iterations, salt] = stored.split('$');
  if (kind !== 'pbkdf2') return false;
  const again = await hashPassword(password, fromB64(salt), Number(iterations));
  if (again.length !== stored.length) return false;
  let diff = 0;
  for (let i = 0; i < again.length; i++) diff |= again.charCodeAt(i) ^ stored.charCodeAt(i);
  return diff === 0;
}

export function passwordProblem(password) {
  if (typeof password !== 'string' || password.length < 8) return 'Use at least 8 characters.';
  if (password.length > 200) return 'That password is too long.';
  return '';
}

// A password someone picks for themselves: also not the one they were given, and not the
// company's name, their username or the starting password (with or without numbers added).
export function ownPasswordProblem(password, easy = []) {
  const problem = passwordProblem(password);
  if (problem) return problem;
  const plain = (v) => String(v || '').toLowerCase().replace(/\b(llc|inc|co|company)\b/g, '').replace(/[^a-z0-9]/g, '').replace(/^\d+|\d+$/g, '');
  const mine = plain(password);
  if (easy.some((v) => plain(v) && plain(v) === mine)) return 'That’s too easy to guess. Pick something only you would know.';
  return '';
}

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function readCookie(req, name) {
  const raw = req.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

export function sessionCookie(req, token, maxAgeDays = SESSION_DAYS) {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.round(maxAgeDays * 86400)}${secure}`;
}

export async function createSession(env, userId) {
  const token = toB64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' })[c]);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(now),
    env.DB.prepare('INSERT INTO sessions (id, user_id, expires) VALUES (?, ?, ?)').bind(await sha256(token), userId, now + SESSION_DAYS * DAY),
  ]);
  return token;
}

export async function endSession(env, req) {
  const token = readCookie(req, 'sid');
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256(token)).run();
}

// Returns the signed-in user (full row) or null. Sessions slide: an active
// user stays signed in; 30 days without opening the app signs them out.
export async function sessionUser(env, req) {
  const token = readCookie(req, 'sid');
  if (!token || token.length > 100) return null;
  const sid = await sha256(token);
  const row = await env.DB.prepare(
    'SELECT s.expires, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?'
  ).bind(sid).first();
  const now = Date.now();
  if (!row || row.expires < now || !row.active || row.deleted) return null;
  if (row.expires - now < (SESSION_DAYS - 1) * DAY) {
    await env.DB.prepare('UPDATE sessions SET expires = ? WHERE id = ?').bind(now + SESSION_DAYS * DAY, sid).run();
    row.refresh = token; // the cookie gets a fresh 30 days too
  }
  row.sid = sid;
  return row;
}

// Login throttle: 8 wrong tries for one username, or 40 from one address (a whole
// crew can share the shop wifi), lock it for 15 minutes.
const WINDOW = 15 * 60 * 1000;
const limitFor = (k) => (k.startsWith('ip:') ? 40 : 8);

export async function throttled(env, keys) {
  const now = Date.now();
  for (const k of keys) {
    const row = await env.DB.prepare('SELECT n, until FROM throttle WHERE k = ?').bind(k).first();
    if (row && row.until > now && row.n >= limitFor(k)) return Math.ceil((row.until - now) / 60000);
  }
  return 0;
}

export async function noteFailure(env, keys) {
  const now = Date.now();
  await env.DB.batch(keys.map((k) => env.DB.prepare(
    `INSERT INTO throttle (k, n, until) VALUES (?1, 1, ?2)
     ON CONFLICT(k) DO UPDATE SET n = CASE WHEN until < ?3 THEN 1 ELSE n + 1 END, until = ?2`
  ).bind(k, now + WINDOW, now)));
}

export async function clearFailures(env, keys) {
  await env.DB.batch(keys.map((k) => env.DB.prepare('DELETE FROM throttle WHERE k = ?').bind(k)));
}
