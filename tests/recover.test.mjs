// Getting data back: backups, restores (valid, invalid, incomplete, interrupted), undo, deleted
// records and a locked-out owner. Runs on throwaway copies with made-up records only.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { apiClient, startApp } from './browser.mjs';
import { crc32, deflateRawSync } from 'node:zlib';
import { openBackup } from '../app/js/restoreFile.js';
import { checksum, seal, COLUMNS } from '../src/recover.js';
import { TABLES } from '../src/data.js';

const P = 'test-only-pass-1';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const copy = (x) => structuredClone(x);
const signed = async (file) => { const f = { ...file, sum: await checksum(file.data) }; return { ...f, seal: await seal(f) }; }; // a changed file with a matching checksum
let n = 0;
const fresh = () => `testrun${String(++n).padStart(6, '0')}`;

async function picture(c, base, path, fields, bytes = PNG) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  for (const k of path === 'photos' ? ['full', 'thumb'] : ['f', 't']) form.set(k, new Blob([bytes], { type: 'image/png' }), 'p.png');
  const res = await fetch(`${base}/api/${path}`, { method: 'POST', headers: { 'x-app': '1', cookie: c.cookie }, body: form });
  return { status: res.status, data: await res.json().catch(() => null) };
}

async function company() {
  const app = await startApp();
  try {
    return { app, ...await fill(app) };
  } catch (err) {
    await app.close(); // or the run would wait for it forever
    throw err;
  }
}
async function fill(app) {
  const o = apiClient(app.base);
  await o.ok('POST', 'setup', { company: 'Test Tree Co', name: 'Olive Owner', username: 'owner', password: P });
  const [sv] = await o.rows('services');
  for (const [u, role] of [['sam', 'supervisor'], ['lee', 'lead'], ['casey', 'crew']]) {
    await o.save({ t: 'users', id: `u${u}`, new: true, set: { username: u, name: `${u} Tester`, role }, password: P });
  }
  await o.save(
    { t: 'settings', set: { tax: 6.2, tax_out: 4.2, address: '1 Test St', shop_lat: 43.6, shop_lng: -96.7, start_password: 'made-up-start-1', terms: 'Line one\nLine “two” – é' } },
    { t: 'clients', id: 'c1', new: true, set: { name: 'Ann O’Neil & Söhne "Trees"', phone: '605-555-0101', notes: 'Gate <b>code</b>\nbig dog', tags: [sv.id] } },
    { t: 'clients', id: 'c2', new: true, set: { name: 'Bo Client' } },
    { t: 'places', id: 'p1', new: true, set: { client_id: 'c1', address: '2 Test St', city: 'Testville', state: 'SD', zip: '01234', lat: 43.5123456, lng: -96.7654321 } },
    { t: 'places', id: 'a-later-one', new: true, set: { client_id: 'c1', address: '3 Second St' } },
    { t: 'jobs', id: 'j1', new: true, set: { client_id: 'c1', place_id: 'p1', service_id: sv.id, title: 'Prune', status: 'done', items: [{ d: 'Oak', q: 2.5, p: 12345 }, { d: 'Discount', q: 1, p: -500 }], tax: 6.2, date: '2026-05-01', time: '08:30', hours: 2.5, people: ['ucasey', 'ulee'] } },
    { t: 'jobs', id: 'j2', new: true, set: { client_id: 'c2', title: 'Look at ash', status: 'request' } },
    { t: 'invoices', id: 'i1', new: true, set: { client_id: 'c1', job_id: 'j1', issued: '2026-05-02', due: '2026-05-17', items: [{ d: 'Oak', q: 2.5, p: 12345 }], tax: 4.2, status: 'paid', paid: '2026-05-03', paid_how: 'Check' } },
    { t: 'crews', id: 'r1', new: true, set: { name: 'Crew A', members: ['ucasey', 'ulee'] } },
    { t: 'prices', id: 'e1', new: true, set: { name: 'EAB', unit: 'inch', price: 900, min: 15000 } },
    { t: 'times', id: 't1', new: true, set: { user_id: 'ucasey', job_id: 'j1', start: 1777600000000, end: 1777610000000 } },
    { t: 'expenses', id: 'x1', new: true, set: { date: '2026-05-01', category: 'Fuel', amount: 4200 } },
  );
  await o.save({ t: 'invoices', id: 'i1', set: { notes: 'Thank you' }, reason: 'Asked for a note' });
  const photo = (await picture(o, app.base, 'photos', { owner: 'jobs', owner_id: 'j1', w: 1, h: 1 })).data.rows.photos[0].id;
  return { o, photo };
}
const check = (o, file) => o.ok('POST', 'restore-check', { file });
const restore = async (o, file, extra = {}) => o.call('POST', 'restore', { file, id: fresh(), rev: (await o.ok('GET', 'sync?since=0')).rev, confirm: 'RESTORE', ...extra });
const now = async (o) => { const f = await o.ok('GET', 'export'); return { sum: f.sum, counters: JSON.stringify(f.counters) }; };

describe('restoring a backup', { timeout: 240000 }, () => {
  let app; let o; let photo; let backup; let casey; let sam;
  before(async () => {
    ({ app, o, photo } = await company());
    backup = await o.ok('GET', 'export');
    casey = apiClient(app.base);
    await casey.signIn('casey', P);
    sam = apiClient(app.base);
    await sam.signIn('sam', P);
  });
  after(() => app?.close());
  // Whatever a test does, nothing in the app may be different afterwards.
  const unchanged = async (fn) => {
    const [was, copies] = [await now(o), (await o.ok('GET', 'recoverable')).restore?.id];
    await fn();
    assert.deepEqual(await now(o), was, 'the records changed');
    assert.equal((await o.ok('GET', 'recoverable')).restore?.id, copies, 'a restore was recorded');
  };

  test('every column in the database is in the restore, so none can be dropped quietly', async () => {
    const columns = await app.sql("SELECT m.name AS t, c.name FROM sqlite_master m JOIN pragma_table_info(m.name) c WHERE m.type = 'table'");
    for (const t of TABLES) {
      const real = columns.filter((c) => c.t === t && !['rev', 'deleted', 'pass'].includes(c.name)).map((c) => c.name);
      assert.deepEqual(Object.keys(COLUMNS[t]).sort(), real.sort(), `${t}: a new column needs a rule in src/recover.js (and a default in ADDED)`);
    }
  });

  test('a new backup has no problems, no passwords and a matching checksum', async () => {
    assert.deepEqual(backup.problems, []);
    assert.equal(await checksum(backup.data), backup.sum);
    assert.ok(!/pbkdf2|made-up-start-1/.test(JSON.stringify(backup)));
  });

  test('only the owner can check, restore, undo, or see and bring back deleted records', async () => {
    const lee = apiClient(app.base);
    await lee.signIn('lee', P);
    await unchanged(async () => {
      for (const c of [sam, lee, casey, apiClient(app.base)]) {
        const no = c.cookie ? 403 : 401;
        assert.equal((await c.call('POST', 'restore-check', { file: backup })).status, no);
        assert.equal((await c.call('POST', 'restore', { file: backup, id: fresh(), rev: 1, confirm: 'RESTORE' })).status, no);
        assert.equal((await c.call('POST', 'restore-undo', { id: fresh(), restore: 'x' })).status, no);
        assert.equal((await c.call('POST', 'bring-back', { t: 'clients', id: 'c1' })).status, no);
        assert.equal((await c.call('GET', 'recoverable')).status, no);
        assert.equal((await picture(c, app.base, 'restore-photo', { id: 'sneaky1234' })).status, no);
      }
    });
  });

  test('checking a backup changes nothing, and it needs the typed word', () => unchanged(async () => {
    const c = await check(o, backup);
    assert.equal(c.ok, true);
    assert.deepEqual(c.missingPhotos, []);
    assert.equal((await restore(o, backup, { confirm: '' })).status, 400);
    assert.equal((await restore(o, backup, { confirm: 'yes' })).status, 400);
  }));

  test('damaged, edited, foreign and incomplete files are refused', () => unchanged(async () => {
    const edited = copy(backup);
    edited.data.invoices[0].total += 1;
    const files = {
      nothing: null, 'another app': { app: 'other', data: {} }, 'old format': { app: 'tree-app', exported: backup.exported, data: backup.data },
      'newer format': { ...backup, format: 99 }, 'edited amount': edited, 'no checksum': { ...backup, sum: undefined }, 'no numbering': { ...backup, counters: undefined },
      'changed numbering': { ...backup, counters: { ...backup.counters, inv_no: 999999999999 } }, 'changed date': { ...backup, exported: '2020-01-01T00:00:00.000Z' }, 'no seal': { ...backup, seal: undefined },
    };
    for (const [name, file] of Object.entries(files)) {
      assert.equal((await o.call('POST', 'restore-check', { file })).status, 400, name);
      const r = await restore(o, file);
      assert.equal(r.status, 400, name);
      assert.ok(r.data.error, name);
    }
  }));

  test('records that break the rules are refused and named, even with a matching checksum', () => unchanged(async () => {
    const bad = {
      'a whole table missing': (d) => { delete d.jobs; },
      'a column missing': (d) => { delete d.jobs[0].total; },
      'an unknown column': (d) => { d.users[0].pass = 'pbkdf2$1$x$y'; },
      'the wrong type': (d) => { d.jobs[0].tax = '6.2'; },
      'a tax over the limit': (d) => { d.invoices[0].tax = 99; },
      'an unknown status': (d) => { d.jobs[0].status = 'maybe'; },
      'an unknown role': (d) => { d.users[0].role = 'king'; },
      'a fraction of a cent': (d) => { d.invoices[0].total = 10.5; },
      'a record twice': (d) => { d.clients.push(copy(d.clients[0])); },
      'a job without its client': (d) => { d.clients = d.clients.filter((c) => c.id !== 'c2'); },
      'a photo without its job': (d) => { d.photos[0].owner_id = 'nowhere'; },
      'two people with one username': (d) => { d.users.push({ ...d.users[0], id: 'other', username: d.users[0].username.toUpperCase() }); },
      'an unknown setting': (d) => { d.settings.nonsense = 1; },
      'a starting password': (d) => { d.settings.start_password = 'sneaky-pass-1'; },
      'not a record': (d) => { d.prices[0] = 'hello'; },
      'SQL in an id': (d) => { d.prices[0].id = "x'); DROP TABLE jobs;--"; },
    };
    for (const [name, change] of Object.entries(bad)) {
      const file = copy(backup);
      change(file.data);
      const c = await check(o, await signed(file));
      assert.equal(c.ok, false, name);
      assert.ok(c.problems.length && c.problems[0].length > 5, name);
      assert.equal((await restore(o, await signed(file))).status, 400, name);
    }
  }));

  test('a restore stops if anything changed since the check', async () => {
    const { rev } = await check(o, backup);
    await o.save({ t: 'clients', id: 'c2', set: { notes: 'Changed meanwhile' } });
    await unchanged(async () => {
      const r = await restore(o, backup, { rev });
      assert.equal(r.status, 409);
      assert.match(r.data.error, /changed something/);
    });
    await o.save({ t: 'clients', id: 'c2', set: { notes: '' } });
  });

  test('a restore that fails partway leaves everything as it was', async () => {
    await o.save({ t: 'clients', id: 'late', new: true, set: { name: 'Added after the backup' } });
    // The database itself refuses one of the last records, after most of the restore has been written.
    await app.sql("CREATE TRIGGER boom BEFORE UPDATE ON prices WHEN NEW.deleted = 0 BEGIN SELECT RAISE(ABORT, 'boom'); END");
    await unchanged(async () => {
      const r = await restore(o, backup);
      assert.equal(r.status, 500);
      assert.match(r.data.error, /as it was before/);
    });
    await app.sql('DROP TRIGGER boom');
    // And when a record is silently lost, the count at the end catches it.
    await app.sql("CREATE TRIGGER lose BEFORE INSERT ON expenses WHEN NEW.id = 'x1' BEGIN SELECT RAISE(IGNORE); END");
    await unchanged(async () => assert.equal((await restore(o, backup)).status, 500));
    await app.sql('DROP TRIGGER lose');
    // Or an amount.
    await app.sql("CREATE TRIGGER skim AFTER UPDATE ON invoices WHEN NEW.deleted = 0 AND NEW.total > 100 BEGIN UPDATE invoices SET total = 100 WHERE id = NEW.id; END");
    await unchanged(async () => assert.equal((await restore(o, backup)).status, 500));
    await app.sql('DROP TRIGGER skim');
  });

  test('restores every field and amount, sets newer records aside, and never touches accounts', async () => {
    await o.save(
      { t: 'clients', id: 'c1', set: { name: 'Changed', notes: '' } }, { t: 'jobs', id: 'j2', del: true },
      { t: 'jobs', id: 'j1', set: { items: [], tax: 0, people: [] } }, { t: 'settings', set: { tax: 1, website: 'new.example' } },
      { t: 'users', id: 'usam', set: { name: 'Sam Renamed', active: 0 } }, { t: 'users', id: 'unew', new: true, set: { username: 'newbie', name: 'New Person', role: 'crew' }, password: P },
      { t: 'jobs', id: 'j9', new: true, set: { client_id: 'late', title: 'New work', status: 'request' } },
    );
    const before = await o.ok('GET', 'export');
    const c = await check(o, backup);
    assert.equal(c.tables.find((t) => t.t === 'clients').removed, 1);
    const id = fresh();
    const { rev } = await o.ok('GET', 'sync?since=0');
    assert.equal((await restore(o, backup, { id })).status, 200);

    const after = await o.ok('GET', 'export');
    for (const t of TABLES.filter((x) => x !== 'users')) {
      assert.deepEqual(after.data[t], backup.data[t], t); // the order too: the first address is the default one
    }
    assert.deepEqual(after.data.settings, backup.data.settings);
    assert.equal((await o.ok('GET', 'sync?since=0')).data.settings.start_password, 'made-up-start-1');
    assert.deepEqual(after.data.users, before.data.users, 'accounts are as they were just before');
    assert.equal((await apiClient(app.base).call('POST', 'login', { username: 'sam', password: P })).status, 403, 'still switched off');
    assert.equal((await casey.call('GET', 'me')).data.me.role, 'crew', 'still signed in, same role');
    // Numbers are never used twice.
    assert.equal(after.counters.job_no, before.counters.job_no);
    // A device that was up to date before is told to start over.
    const update = await o.ok('GET', `sync?since=${rev}`);
    assert.equal(update.full, true);
    assert.ok(!update.data.clients.some((x) => x.id === 'late') && update.data.settings.website === undefined);

    // The same request again (its answer got lost) does nothing more.
    const same = await now(o);
    assert.equal((await restore(o, backup, { id })).status, 200);
    assert.deepEqual(await now(o), same);

    // Undo brings back exactly what was there, and undoing that goes forward again.
    const undo = async () => o.ok('POST', 'restore-undo', { id: fresh(), restore: (await o.ok('GET', 'recoverable')).restore.id });
    await undo();
    assert.equal((await now(o)).sum, before.sum);
    // The screen says what is true now: undone, or back to the restored data. However often it's switched.
    const says = async () => (await o.ok('GET', 'recoverable')).restore.source;
    assert.equal(await says(), 'undo');
    for (const [source, sum] of [['redo', after.sum], ['undo', before.sum], ['redo', after.sum]]) {
      await undo();
      assert.deepEqual([await says(), (await now(o)).sum], [source, sum]);
    }
    assert.equal((await o.call('POST', 'restore-undo', { id: fresh(), restore: id })).status, 409, 'only the latest');
  });

  test('nothing can be added to a deleted client, so a backup always restores', async () => {
    await o.save({ t: 'clients', id: 'cgone', new: true, set: { name: 'Gone soon' } }, { t: 'clients', id: 'cstay', new: true, set: { name: 'Stays' } }, { t: 'jobs', id: 'jstay', new: true, set: { client_id: 'cstay', title: 'Stays' } });
    await o.save({ t: 'clients', id: 'cgone', del: true });
    for (const op of [
      { t: 'jobs', id: 'jgone', new: true, set: { client_id: 'cgone', title: 'Typed meanwhile' } },
      { t: 'places', id: 'pgone', new: true, set: { client_id: 'cgone', address: '9 Test St' } },
      { t: 'invoices', id: 'igone', new: true, set: { client_id: 'cgone', issued: '2026-05-01', items: [] } },
      { t: 'jobs', id: 'jstay', set: { client_id: 'cgone' } },
    ]) {
      const r = await o.call('POST', 'save', { ops: [op] });
      assert.equal(r.status, 409, op.id);
      assert.match(r.data.error, /client was deleted/);
    }
    // The same, at the very same moment.
    for (let i = 0; i < 6; i++) {
      await o.save({ t: 'clients', id: `crace${i}`, new: true, set: { name: 'Race' } });
      await Promise.all([
        o.call('POST', 'save', { ops: [{ t: 'clients', id: `crace${i}`, del: true }] }),
        o.call('POST', 'save', { ops: [{ t: 'invoices', id: `irace${i}`, new: true, set: { client_id: `crace${i}`, issued: '2026-05-01', items: [] } }] }),
        o.call('POST', 'save', { ops: [{ t: 'places', id: `prace${i}`, new: true, set: { client_id: `crace${i}`, address: '1 Test St' } }] }),
        picture(o, app.base, 'photos', { owner: 'clients', owner_id: `crace${i}`, w: 1, h: 1 }),
      ]);
    }
    assert.deepEqual((await o.ok('GET', 'export')).problems, []);
  });

  test('a backup that was unpacked and zipped again as a folder still opens', async () => {
    const head = (sig, name, data, packed, at) => {
      const central = at !== undefined;
      const b = Buffer.alloc(central ? 46 : 30);
      const o2 = central ? 2 : 0;
      b.writeUInt32LE(sig, 0);
      b.writeUInt16LE(8, 8 + o2);
      b.writeUInt32LE(crc32(data), 14 + o2);
      b.writeUInt32LE(packed.length, 18 + o2);
      b.writeUInt32LE(data.length, 22 + o2);
      b.writeUInt16LE(name.length, 26 + o2);
      if (central) b.writeUInt32LE(at, 42);
      return Buffer.concat([b, Buffer.from(name)]);
    };
    const zip = (files) => {
      const [body, list] = [[], []];
      let at = 0;
      for (const [name, text] of Object.entries(files)) {
        const data = Buffer.from(text);
        const packed = deflateRawSync(data);
        list.push(head(0x02014b50, name, data, packed, at));
        body.push(head(0x04034b50, name, data, packed), packed);
        at += 30 + name.length + packed.length;
      }
      const names = Buffer.concat(list);
      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0);
      end.writeUInt16LE(list.length, 10);
      end.writeUInt32LE(names.length, 12);
      end.writeUInt32LE(at, 16);
      return new Blob([...body, names, end]);
    };
    const inFolder = { 'my backup/': '', 'my backup/.DS_Store': 'x', 'my backup/records.json': '{"app":"tree-app"}', 'my backup/f/abc': PNG, 'my backup/t/abc': PNG, '__MACOSX/._records.json': 'x' };
    const { records, photo: get } = await openBackup(zip(inFolder));
    assert.equal(records.app, 'tree-app');
    assert.ok(PNG.equals((await get('abc')).f));
    await assert.rejects(openBackup(zip({ 'a/records.json': '{"app":"tree-app"}', 'b/records.json': '{"app":"tree-app"}' })), /isn’t a backup/);
  });

  test('two restores at the same moment: one happens, the other is refused', async () => {
    const { rev } = await check(o, backup);
    const both = await Promise.all([restore(o, backup, { rev }), restore(o, backup, { rev })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  });

  test('photo files are kept when a photo is deleted, and needed before a restore', async () => {
    await o.save({ t: 'photos', id: photo, del: true });
    assert.equal((await fetch(`${app.base}/api/photo/${photo}/f`, { headers: { cookie: o.cookie } })).status, 404, 'nobody can open it');
    const moved = copy(backup);
    moved.data.photos.push({ ...moved.data.photos[0], id: 'lostphoto1' });
    const file = await signed(moved);
    await unchanged(async () => {
      assert.deepEqual((await check(o, file)).missingPhotos, ['lostphoto1']);
      assert.equal((await restore(o, file)).status, 409);
      assert.equal((await picture(o, app.base, 'restore-photo', { id: 'lostphoto1' }, Buffer.from('<script>'))).status, 400, 'pictures only');
      assert.equal((await picture(o, app.base, 'restore-photo', { id: '../users' })).status, 400);
    });
    assert.equal((await picture(o, app.base, 'restore-photo', { id: 'lostphoto1' })).status, 200);
    // An existing file is never replaced.
    await picture(o, app.base, 'restore-photo', { id: photo }, Buffer.concat([PNG, PNG]));
    assert.equal((await restore(o, file)).status, 200);
    for (const id of [photo, 'lostphoto1']) {
      const res = await fetch(`${app.base}/api/photo/${id}/f`, { headers: { cookie: o.cookie } });
      assert.deepEqual([res.status, res.headers.get('content-type'), Buffer.from(await res.arrayBuffer()).equals(PNG)], [200, 'image/png', true]);
    }
  });
});

describe('the server stops in the middle of a restore', { timeout: 240000 }, () => {
  let app; let o;
  before(async () => { ({ app, o } = await company()); });
  after(() => app?.close());

  test('it is always all of the old records or all of the new ones', async () => {
    const big = await o.ok('GET', 'export');
    for (let i = 0; i < 6000; i++) big.data.clients.push({ ...big.data.clients[0], id: `big${i}`, name: `Client ${i}`, notes: 'x'.repeat(300) });
    const file = await signed(big);
    const old = (await now(o)).sum;
    const seen = [];
    for (const wait of [5, 60, 120, 180, 240, 320]) {
      const id = fresh();
      const { rev } = await o.ok('GET', 'sync?since=0');
      const going = restore(o, file, { id, rev }).catch(() => null);
      await new Promise((r) => setTimeout(r, wait));
      await app.crash();
      await going;
      await app.serve();
      const clients = (await o.rows('clients')).length;
      const recorded = (await o.ok('GET', 'recoverable')).restore?.id === id;
      assert.ok(clients === 2 || clients === 6002, `a mix: ${clients} clients`);
      assert.equal(recorded, clients === 6002, 'there is a safety copy exactly when the restore happened');
      seen.push(clients);
      if (clients === 6002) {
        await o.ok('POST', 'restore-undo', { id: fresh(), restore: id });
        assert.equal((await now(o)).sum, old);
      }
    }
    console.log(`  stopped at 6 moments; clients afterwards: ${seen.join(', ')}`);
  });
});

describe('a new server, deleted records, and a locked-out owner', { timeout: 240000 }, () => {
  let old; let app; let o; let backup;
  before(async () => {
    const both = await Promise.allSettled([company().then((x) => { old = x; }), startApp().then((x) => { app = x; })]);
    for (const { reason } of both) if (reason) throw reason; // `after` closes whichever did start
    backup = await old.o.ok('GET', 'export');
    o = apiClient(app.base);
    await o.ok('POST', 'setup', { company: 'Empty', name: 'Olive Owner', username: 'OWNER', password: 'another-pass-2' });
  });
  after(() => Promise.all([old?.app.close(), app?.close()]));

  test('a backup moves to an empty app: work stays with the right people, and nobody gains access', async () => {
    const file = copy(backup);
    file.data.jobs[0].people.push(backup.data.users.find((u) => u.username === 'owner').id);
    const good = await signed(file);
    const c = await check(o, good);
    assert.equal(c.people.kept, 1);
    assert.equal(c.people.added.length, 3);
    for (const id of c.missingPhotos) assert.equal((await picture(o, app.base, 'restore-photo', { id })).status, 200);
    assert.equal((await restore(o, good)).status, 200);
    const mine = (await o.ok('GET', 'me')).me;
    assert.deepEqual((await o.ok('GET', 'export')).data.places, backup.data.places, 'same addresses, in the same order');
    const people = await o.rows('users');
    assert.deepEqual(people.filter((u) => u.active).map((u) => u.id), [mine.id]);
    assert.ok(people.filter((u) => !u.active).every((u) => !u.has_pass));
    assert.deepEqual((await o.row('jobs', 'j1')).people, ['ucasey', 'ulee', mine.id], 'the owner’s old record became the one here');
    assert.equal((await o.row('invoices', 'i1')).edits[0].by, mine.id);
    assert.equal((await apiClient(app.base).call('POST', 'login', { username: 'casey', password: P })).status, 401);
    // Undoing takes the added people away again, and undoing that adds them back, still switched off.
    const undo = async () => o.ok('POST', 'restore-undo', { id: fresh(), restore: (await o.ok('GET', 'recoverable')).restore.id });
    await undo();
    assert.deepEqual((await o.rows('users')).map((u) => u.id), [mine.id]);
    assert.equal((await o.rows('jobs')).length, 0);
    await undo();
    assert.deepEqual((await o.rows('users')).map((u) => u.active).sort(), [0, 0, 0, 1]);
    // The next numbers carry on from the old app.
    await o.save({ t: 'jobs', id: 'j3', new: true, set: { client_id: 'c1', title: 'Next', status: 'request' } });
    assert.equal(Number((await o.row('jobs', 'j3')).no), Math.max(...backup.data.jobs.map((j) => Number(j.no))) + 1);
  });

  test('a deleted client comes back with what went with it, but not what was deleted before', async () => {
    const c = old.o;
    await c.save({ t: 'clients', id: 'c5', new: true, set: { name: 'Cy Client' } }, { t: 'places', id: 'p5', new: true, set: { client_id: 'c5', address: '5 Test St' } },
      ...['j5', 'j6'].map((id) => ({ t: 'jobs', id, new: true, set: { client_id: 'c5', title: id, status: 'request' } })));
    await c.save({ t: 'jobs', id: 'j6', del: true });
    const was = await c.row('jobs', 'j5');
    await c.save({ t: 'clients', id: 'c5', del: true });
    const { deleted } = await c.ok('GET', 'recoverable');
    assert.deepEqual(deleted.slice(0, 2).map((d) => [d.t, d.id]), [['clients', 'c5'], ['jobs', 'j6']], 'its job and address aren’t listed separately');
    assert.equal(deleted[0].jobs, 1);
    assert.equal((await c.call('POST', 'bring-back', { t: 'jobs', id: 'j6' })).status, 409, 'its client first');
    for (let i = 0; i < 2; i++) await c.ok('POST', 'bring-back', { t: 'clients', id: 'c5' }); // twice is fine
    assert.ok(await c.row('clients', 'c5') && await c.row('places', 'p5'));
    assert.deepEqual(await c.row('jobs', 'j5'), was);
    assert.equal(await c.row('jobs', 'j6'), undefined);
    await c.ok('POST', 'bring-back', { t: 'jobs', id: 'j6' });
    assert.ok(await c.row('jobs', 'j6'));
  });

  test('photos, invoices and people come back safely', async () => {
    const c = old.o;
    await c.save({ t: 'photos', id: old.photo, del: true });
    await c.ok('POST', 'bring-back', { t: 'photos', id: old.photo });
    assert.equal((await fetch(`${old.app.base}/api/photo/${old.photo}/f`, { headers: { cookie: c.cookie } })).status, 200);
    const was = await c.row('invoices', 'i1');
    await c.save({ t: 'invoices', id: 'i1', del: true });
    await c.save({ t: 'invoices', id: 'i2', new: true, set: { client_id: 'c1', job_id: 'j1', issued: '2026-06-01', items: [{ d: 'Oak', q: 1, p: 100 }] } });
    assert.equal((await c.call('POST', 'bring-back', { t: 'invoices', id: 'i1' })).status, 409, 'the job has another one');
    await c.save({ t: 'invoices', id: 'i2', del: true });
    await c.ok('POST', 'bring-back', { t: 'invoices', id: 'i1' });
    assert.deepEqual(await c.row('invoices', 'i1'), was);
    await c.save({ t: 'users', id: 'ucasey', del: true });
    await c.ok('POST', 'bring-back', { t: 'users', id: 'ucasey' });
    assert.equal((await c.row('users', 'ucasey')).active, 0);
    assert.equal((await apiClient(old.app.base).call('POST', 'login', { username: 'casey', password: P })).status, 403, 'no access until it’s turned on');
    for (const body of [{ t: 'sessions', id: 'x' }, { t: 'clients', id: 'nope' }, {}]) assert.ok([400, 404].includes((await c.call('POST', 'bring-back', body)).status));
  });

  test('npm run owner-password gives an owner a one-time password, and only an owner', async () => {
    const run = (...args) => spawnSync(process.execPath, [join(old.app.dir, 'scripts/owner-password.mjs'), ...args, '--folder', '.wrangler/state'], { encoding: 'utf8' });
    for (const name of ['sam', 'nobody', "x' OR '1'='1"]) {
      const r = run(name);
      assert.equal(r.status, 1, name);
      assert.ok(!/one-time password for/.test(r.stdout));
    }
    assert.equal((await old.o.call('GET', 'me')).data.me.username, 'owner', 'still signed in, nothing changed');
    const r = run('owner');
    assert.equal(r.status, 0, r.stderr);
    const password = r.stdout.match(/for owner: (\S+)/)[1];
    assert.equal((await old.o.call('GET', 'sync?since=0')).status, 401, 'old devices are signed out');
    const c = apiClient(old.app.base);
    assert.equal((await c.call('POST', 'login', { username: 'owner', password: P })).status, 401);
    assert.equal((await c.ok('POST', 'login', { username: 'owner', password })).me.mustChange, true);
    assert.equal((await c.call('GET', 'export')).status, 403, 'only after choosing a new one');
    await c.ok('POST', 'password', { password: 'my-very-own-3' });
    assert.ok((await c.ok('GET', 'export')).data.clients.length);
  });
});
