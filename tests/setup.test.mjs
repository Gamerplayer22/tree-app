// Setting up the real company from a file (npm run accounts), on a temporary empty copy.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { copyFile, cp, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apiClient, startApp, tempDir } from './browser.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const START = 'made up start 1';
const people = [
  { name: 'Olive Owner', username: 'olive', role: 'owner' }, { name: 'Sam Super', username: 'sam', role: 'supervisor' },
  { name: 'Lee Lead', username: 'lee', role: 'lead' }, { name: 'Casey Crew', username: 'casey', role: 'crew' },
];

describe('npm run accounts', { timeout: 120000 }, () => {
  let app;
  let dir;
  const run = async (company) => {
    await writeFile(join(dir, 'company.local.json'), JSON.stringify(company));
    return spawnSync(process.execPath, [join(dir, 'scripts/accounts.mjs'), app.base], { encoding: 'utf8' });
  };
  const company = { company: 'Test Tree Co', startingPassword: START, logo: 'app/invoice-logo.png', settings: { phone: '(605) 555-0100' }, people };
  before(async () => {
    app = await startApp();
    dir = await tempDir('tree-app-setup-');
    await cp(join(root, 'scripts'), join(dir, 'scripts'), { recursive: true });
    await mkdir(join(dir, 'app'));
    await copyFile(join(root, 'app/invoice-logo.png'), join(dir, 'app/invoice-logo.png'));
  });
  after(() => app?.close());

  test('a mistake in the file changes nothing', async () => {
    for (const [bad, message] of [
      [{ ...company, people: [...people, { name: 'Twin', username: 'SAM', role: 'crew' }] }, /same username/],
      [{ ...company, people: [...people, { name: 'Boss', username: 'boss', role: 'king' }] }, /Pick one of/],
      [{ ...company, settings: { nonsense: 1 } }, /Unknown setting/],
    ]) {
      const r = await run(bad);
      assert.equal(r.status, 1);
      assert.match(r.stderr, message);
      assert.equal((await apiClient(app.base).ok('GET', 'me')).setup, true, 'still empty');
    }
  });

  test('it makes every account, each with the starting password to replace', async () => {
    const r = await run(company);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.stdout.includes(START), 'the password is not shown');
    for (const p of people) {
      const me = apiClient(app.base);
      const { me: who } = await me.ok('POST', 'login', { username: p.username, password: START });
      assert.deepEqual([who.name, who.role, who.mustChange], [p.name, p.role, true]);
      assert.equal((await me.call('GET', 'sync?since=0')).status, 403);
      await me.ok('POST', 'password', { password: `${p.username} own words 7` });
      assert.equal((await me.call('GET', 'sync?since=0')).status, 200);
      if (p.role !== 'owner') continue;
      const { data } = await me.ok('GET', 'sync?since=0');
      assert.deepEqual([data.settings.company, data.settings.phone, data.users.length, data.clients.length], ['Test Tree Co', '(605) 555-0100', people.length, 0]);
      assert.match(data.settings.logo, /^data:image\/png/);
    }
  });

  test('running it again is refused and changes nothing', async () => {
    const r = await run({ ...company, company: 'Other', startingPassword: 'different start 2' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /already set up/);
    assert.equal((await apiClient(app.base).call('POST', 'login', { username: 'olive', password: 'different start 2' })).status, 401);
  });
});
