// tree-app server: serves the app files and a small JSON API under /api/.
import {
  sessionUser, createSession, endSession, sessionCookie, hashPassword, checkPassword,
  passwordProblem, ownPasswordProblem, throttled, noteFailure, clearFailures, randomId,
} from './auth.js';
import { sync, save, clock, importRows, meShape, setupStatements, setupTeam, rules, Bad, addPhoto, photoFile } from './data.js';
import { ownerOnly, exportAll, checkBackup, restoreBackup, restorePhoto, undoRestore, recoverable, bringBack } from './recover.js';

const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { ...HEADERS, ...headers } });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      return await api(req, env, url);
    } catch (err) {
      if (err instanceof Bad) return json({ error: err.message, ...err.more }, err.status);
      console.error(err);
      return json({ error: 'Something went wrong on the server. Try again.' }, 500);
    }
  },
};

async function readBody(req, max = 6e6) {
  const size = Number(req.headers.get('content-length') || 0);
  if (size > max) throw new Bad('That is too much data at once.', 413);
  try {
    return await req.json();
  } catch {
    throw new Bad('Bad request.');
  }
}

async function api(req, env, url) {
  const path = url.pathname.slice(5);
  const post = req.method === 'POST';
  if (post) {
    const origin = req.headers.get('origin');
    if ((origin && origin !== url.origin) || req.headers.get('x-app') !== '1') return json({ error: 'Blocked.' }, 403);
  } else if (req.method !== 'GET') {
    return json({ error: 'Not allowed.' }, 405);
  }
  // Photo uploads arrive as a form (the picture file), everything else as JSON.
  const upload = post && (path === 'photos' || path === 'restore-photo');
  if ((path === 'account-request' || path === 'password-request') && Number(req.headers.get('content-length')) > 2048) throw new Bad('Request too large.', 413);
  // A backup is far bigger than anything else, so it's read only once we know it's the owner.
  const backup = path === 'restore' || path === 'restore-check';
  const body = post && !upload && !backup ? await readBody(req) : null;

  if (path === 'account-request' && post) return requestAccount(req, env, body);
  if (path === 'password-request' && post) return requestPassword(req, env, body);
  if (path === 'login' && post) return login(req, env, body);
  if (path === 'setup' && post) return setup(req, env, body);

  const user = await sessionUser(env, req);
  if (!user && path === 'me') {
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first('n');
    const company = await env.DB.prepare("SELECT v FROM settings WHERE k = 'company'").first('v');
    return json({ me: null, setup: count === 0, needsKey: Boolean(env.SETUP_KEY) || !isLocal(url), company: company ? JSON.parse(company) : '' });
  }
  if (!user) return json({ error: 'Please sign in again.' }, 401);
  const res = await signedIn(req, env, url, path, post, body, user);
  if (user.refresh && path !== 'logout') res.headers.append('set-cookie', sessionCookie(req, user.refresh));
  return res;
}

const isLocal = (url) => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);

async function signedIn(req, env, url, path, post, body, user) {
  if (path === 'me') return json({ me: meShape(user) });
  // Until they've chosen their own password, that's the only thing they can do.
  if (user.must_change && path !== 'password' && path !== 'logout') return json({ error: 'Choose your own password first.', mustChange: true }, 403);

  if (post) {
    switch (path) {
      case 'logout':
        await endSession(env, req);
        return json({ ok: true }, 200, { 'set-cookie': sessionCookie(req, '', 0) });
      case 'dismiss-request':
        if (user.role !== 'owner') throw new Bad('Only the owner can manage account requests.', 403);
        if (typeof body?.id !== 'string') throw new Bad('Choose a request.');
        await env.DB.prepare('DELETE FROM account_requests WHERE id = ?').bind(body.id).run();
        return json({ ok: true });
      case 'dismiss-password-request': {
        if (user.role !== 'owner' && user.role !== 'supervisor') throw new Bad('Only the owner or a supervisor can handle password requests.', 403);
        if (typeof body?.id !== 'string') throw new Bad('Choose a request.');
        const scope = user.role === 'supervisor' ? " AND user_id IN (SELECT id FROM users WHERE role IN ('crew', 'lead'))" : '';
        await env.DB.prepare(`DELETE FROM password_requests WHERE id = ?${scope}`).bind(body.id).run();
        return json({ ok: true });
      }
      case 'save': return json(await save(env, user, body?.ops));
      case 'clock': return json(await clock(env, user, body));
      case 'password': return json(await changePassword(env, user, body));
      case 'import': return json(await importRows(env, user, body));
      case 'restore-check':
      case 'restore':
        ownerOnly(user);
        return json(await (path === 'restore' ? restoreBackup : checkBackup)(env, user, await readBody(req, 25e6)));
      case 'restore-undo': return json(await undoRestore(env, user, body));
      case 'bring-back': return json(await bringBack(env, user, body));
      case 'restore-photo':
        ownerOnly(user); // before reading the picture
        if (Number(req.headers.get('content-length') || 0) > 5e6) throw new Bad('That picture is too big.', 413);
        return json(await restorePhoto(env, user, await req.formData()));
      case 'photos': {
        if (Number(req.headers.get('content-length') || 0) > 5e6) throw new Bad('That picture is too big.', 413);
        return json(await addPhoto(env, user, await req.formData()));
      }
    }
  } else {
    const pic = path.match(/^photo\/([A-Za-z0-9]+)\/([ft])$/);
    if (pic) {
      const obj = await photoFile(env, user, pic[1], pic[2]);
      if (!obj) return new Response('Not found', { status: 404 });
      return new Response(obj.body, {
        headers: { 'content-type': obj.httpMetadata?.contentType || 'image/jpeg', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
      });
    }
    switch (path) {
      case 'sync': return json(await sync(env, user, Math.max(0, Number(url.searchParams.get('since')) || 0)));
      case 'recoverable': return json(await recoverable(env, user));
      case 'export': return json(await exportAll(env, user), 200, {
        'content-disposition': `attachment; filename="prairiescapes-backup-${new Date().toISOString().slice(0, 10)}.json"`,
      });
    }
  }
  return json({ error: 'Not found.' }, 404);
}

async function requestAccount(req, env, body) {
  const keys = [`request:${req.headers.get('cf-connecting-ip') || 'local'}`];
  if (await throttled(env, keys)) throw new Bad('Too many requests. Please try again in 15 minutes.', 429);
  const name = value => {
    if (typeof value !== 'string') throw new Bad('Enter your first and last name.');
    const text = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
    if (text.length > 40 || !/\p{L}/u.test(text) || /[\p{Cc}\p{Cf}<>]/u.test(text)) {
      throw new Bad('Use a first and last name of up to 40 characters each.');
    }
    return text;
  };
  const first = name(body?.first);
  const last = name(body?.last);
  if ((first + ' ' + last).length > 80) throw new Bad('Shorten your name to 80 characters.');
  await noteFailure(env, keys);
  // A repeat submission gets the same response without exposing the pending list.
  await env.DB.prepare(`INSERT OR IGNORE INTO account_requests (id, first_name, last_name, created)
    SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE role = 'owner' AND active = 1 AND deleted = 0)`)
    .bind(randomId(), first, last, Date.now()).run();
  return json({ ok: true });
}

// "Forgot password?": records a request the owner or a supervisor sees in Settings → Team.
// The answer is the same whether or not the username exists, so it reveals nothing.
async function requestPassword(req, env, body) {
  const keys = [`pwreq:${req.headers.get('cf-connecting-ip') || 'local'}`];
  if (await throttled(env, keys)) throw new Bad('Too many requests. Please try again in 15 minutes.', 429);
  const username = typeof body?.username === 'string' ? body.username.trim().toLowerCase().slice(0, 40) : '';
  if (!username) throw new Bad('Enter your username.');
  await noteFailure(env, keys);
  await env.DB.prepare(`INSERT OR IGNORE INTO password_requests (id, user_id, created)
    SELECT ?, id, ? FROM users WHERE lower(username) = ? AND active = 1 AND deleted = 0 AND role != 'owner'`)
    .bind(randomId(), Date.now(), username).run();
  return json({ ok: true });
}

async function login(req, env, body) {
  const username = String(body?.username || '').trim().slice(0, 60);
  const password = String(body?.password || '');
  if (!username || !password) return json({ error: 'Type your username and password.' }, 400);
  const keys = [`u:${username.toLowerCase()}`, `ip:${req.headers.get('cf-connecting-ip') || 'local'}`];
  const wait = await throttled(env, keys);
  if (wait) return json({ error: `Too many wrong tries. Wait ${wait} minute${wait === 1 ? '' : 's'} and try again.` }, 429);

  const row = await env.DB.prepare('SELECT * FROM users WHERE username = ? AND deleted = 0').bind(username).first();
  const ok = await checkPassword(password, row?.pass || 'pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$x');
  if (!row || !ok) {
    await noteFailure(env, keys);
    return json({ error: row && !row.pass ? 'This account has no password yet. Ask the owner to set one.' : 'Wrong username or password.' }, 401);
  }
  if (!row.active) return json({ error: 'This account is turned off. Ask the owner.' }, 403);
  await clearFailures(env, keys);
  const token = await createSession(env, row.id);
  return json({ me: meShape(row) }, 200, { 'set-cookie': sessionCookie(req, token) });
}

async function setup(req, env, body) {
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first('n');
  if (count > 0) return json({ error: 'This app is already set up. Sign in instead.' }, 409);
  // Online, the first person to set up becomes the owner, so a setup code is required there.
  if (!env.SETUP_KEY && !isLocal(new URL(req.url))) return json({ error: 'Add a setup code first: run “npx wrangler secret put SETUP_KEY”, then try again (see the README).' }, 403);
  if (env.SETUP_KEY && body?.key !== env.SETUP_KEY) return json({ error: 'That setup code is wrong.' }, 403);
  const company = rules.str(100)(body?.company);
  const name = rules.str(80)(body?.name);
  const user = rules.username(body?.username);
  if (!company || !name) throw new Bad('Add the company name and your name.');
  const problem = passwordProblem(body?.password);
  if (problem) throw new Bad(problem);
  const ownerId = randomId();
  // `temporary`: someone is setting the app up for the owner, who then picks their own password.
  const temporary = body?.temporary === true ? 1 : 0;
  const pass = await hashPassword(body.password);
  try {
    await env.DB.batch([
      ...setupStatements(env.DB, { company, name, user, pass, ownerId, temporary }),
      ...(temporary ? setupTeam(env.DB, { ownerId, pass, team: body.team || [], settings: body.settings }) : []),
    ]);
  } catch (err) {
    if (/UNIQUE.*username/.test(String(err?.message))) throw new Bad('Two people have the same username.', 409);
    throw err;
  }
  const row = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(ownerId).first();
  if (!row) return json({ error: 'This app is already set up. Sign in instead.' }, 409);
  if (temporary) return json({ ok: true }); // whoever set it up isn't the owner: no session
  const token = await createSession(env, row.id);
  return json({ me: meShape(row) }, 200, { 'set-cookie': sessionCookie(req, token) });
}

// Your own password needs the current one. The owner can set anyone else's.
async function changePassword(env, user, body) {
  const problem = passwordProblem(body?.password);
  if (problem) throw new Bad(problem);
  const targetId = body?.id || user.id;
  if (user.must_change && targetId !== user.id) throw new Bad('Choose your own password first.', 403);
  if (targetId === user.id) {
    // At the first sign-in they have just proved they know the password they were given.
    if (!user.must_change && !(await checkPassword(String(body?.current || ''), user.pass))) throw new Bad('Your current password is wrong.', 403);
    if (await checkPassword(body.password, user.pass)) throw new Bad('Pick a password different from the one you have now.');
    const known = await env.DB.prepare("SELECT v FROM settings WHERE k IN ('company', 'start_password')").all();
    const easy = ownPasswordProblem(body.password, [user.username, ...known.results.map((r) => JSON.parse(r.v))]);
    if (easy) throw new Bad(easy);
  } else if (user.role !== 'owner' && user.role !== 'supervisor') {
    throw new Bad('Only the owner or a supervisor can set someone else’s password.', 403);
  }
  const target = await env.DB.prepare('SELECT id, role FROM users WHERE id = ? AND deleted = 0').bind(targetId).first();
  if (!target) throw new Bad('That person isn’t on the team anymore.', 404);
  // Supervisors reset crew and crew leads; only the owner resets supervisors and owners.
  if (targetId !== user.id && user.role === 'supervisor' && !['crew', 'lead'].includes(target.role)) {
    throw new Bad('Only the owner can set this person’s password.', 403);
  }
  const hash = await hashPassword(body.password);
  await env.DB.batch([
    env.DB.prepare("UPDATE meta SET v = v + 1 WHERE k = 'rev'"),
    env.DB.prepare("UPDATE users SET pass = ?, must_change = ?, rev = (SELECT v FROM meta WHERE k = 'rev') WHERE id = ?").bind(hash, targetId === user.id ? 0 : 1, targetId),
    env.DB.prepare('DELETE FROM password_requests WHERE user_id = ?').bind(targetId),
    targetId === user.id
      ? env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(targetId, user.sid)
      : env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId),
  ]);
  return { ok: true };
}
