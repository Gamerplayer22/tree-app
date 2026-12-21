// `npm run owner-password -- USERNAME`: for an owner who forgot their password and can't get in.
// Gives that owner a new one-time password, which they must replace at their next sign-in.
//
//   npm run owner-password -- USERNAME                         this computer (npm run prairiescapes)
//   npm run owner-password -- USERNAME --folder .wrangler/state   the samples of npm run dev
//   npm run owner-password -- USERNAME --online                the real server
//
// It changes the database directly, so it works only for someone who already has this computer,
// or (--online) is signed in to the company's Cloudflare account. There is no way to do this from
// the app itself. Everyone else's password is reset in the app: Settings, Team and crews.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword, randomId } from '../src/auth.js';

const args = process.argv.slice(2);
const folderAt = args.indexOf('--folder');
const folder = folderAt >= 0 ? args.splice(folderAt, 2)[1] : '.wrangler/prairiescapes';
const online = args.includes('--online');
const [username, ...rest] = args.filter((a) => a !== '--online');
const stop = (message) => { console.error(message); process.exit(1); };
if (!/^[A-Za-z0-9._-]{2,40}$/.test(username || '') || rest.length || !folder) stop('Say whose password: npm run owner-password -- USERNAME (add --online for the real server).');

const password = randomId(14);
const who = `(SELECT id FROM users WHERE username = '${username}' AND role = 'owner' AND active = 1 AND deleted = 0)`;
const sql = [
  `DELETE FROM sessions WHERE user_id IN ${who}`,
  `DELETE FROM throttle WHERE k = 'u:${username.toLowerCase()}' AND EXISTS ${who}`,
  `UPDATE meta SET v = v + 1 WHERE k = 'rev' AND EXISTS ${who}`,
  `UPDATE users SET pass = '${await hashPassword(password)}', must_change = 1, rev = (SELECT v FROM meta WHERE k = 'rev') WHERE id IN ${who} RETURNING username`,
].join('; ');
const cwd = fileURLToPath(new URL('..', import.meta.url));
const run = spawnSync(process.execPath, [join('node_modules', 'wrangler', 'bin', 'wrangler.js'), 'd1', 'execute', 'DB', '--json', '--yes',
  ...(online ? ['--remote'] : ['--local', '--persist-to', folder]), '--command', sql], { cwd, encoding: 'utf8', env: { ...process.env, CI: '1' } });
if (run.status) stop(`Nothing was changed. The database said:\n${(run.stderr || run.stdout).slice(-800)}`);
let changed = [];
try { changed = JSON.parse(run.stdout.slice(run.stdout.indexOf('['))).at(-1).results; } catch { stop('Couldn’t read the answer. Try signing in with the old password, then run this again.'); }
if (changed.length !== 1) stop(`Nothing was changed: there is no active owner with the username “${username}” there.`);
console.log(`New one-time password for ${changed[0].username}: ${password}\nThey sign in with it once and then choose their own. Tell them in person.`);
