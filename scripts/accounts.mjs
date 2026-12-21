// `npm run accounts`: sets up an empty app from company.local.json: the company's details and
// everyone's account. Works once, on an app that has no accounts yet.
//   npm run accounts                                  this computer (npm run prairiescapes)
//   SETUP_KEY=… npm run accounts https://address      the real server (its setup code)
// company.local.json holds names and the starting password, so git ignores it.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const base = (process.argv[2] || 'http://localhost:8788').replace(/\/$/, '');
const root = new URL('../', import.meta.url);
const file = fileURLToPath(new URL('company.local.json', root));
const c = JSON.parse(await readFile(file, 'utf8').catch(() => { throw new Error(`Missing ${file}`); }));
const owners = c.people.filter((p) => p.role === 'owner');
if (!owners.length) throw new Error('company.local.json needs one person with the role "owner".');
const [first] = owners;
const settings = { ...c.settings, start_password: c.startingPassword };
if (c.logo) settings.logo = `data:image/png;base64,${(await readFile(new URL(c.logo, root))).toString('base64')}`;

const res = await fetch(`${base}/api/setup`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-app': '1' },
  body: JSON.stringify({
    company: c.company, name: first.name, username: first.username, password: c.startingPassword, key: process.env.SETUP_KEY,
    temporary: true, team: c.people.filter((p) => p !== first), settings,
  }),
});
const data = await res.json().catch(() => ({}));
if (!res.ok) {
  console.error(`Not set up: ${data.error || res.status}`);
  process.exit(1);
}
console.log(`${c.company} is ready at ${base} with ${c.people.length} accounts:`);
for (const p of c.people) console.log(`  ${p.username.padEnd(10)} ${p.role.padEnd(11)} ${p.name}`);
console.log('Everyone starts with the starting password and must choose their own at the first sign-in.');
