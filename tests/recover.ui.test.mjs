// Settings → Import and backup in a real browser: saving a ZIP, restoring it into another app,
// damaged files, dropped connections, undo, and bringing back deleted records.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { apiClient, findBrowser, startApp, startBrowser, tempDir, until } from './browser.mjs';

const skip = typeof WebSocket !== 'function' ? 'needs Node 22 or newer'
  : !findBrowser() ? 'no Chrome, Brave, Edge or Chromium found (set BROWSER=/path)' : false;
const P = 'test-only-pass-1';
const DATA = '#/settings/data';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const FILE = 'input[data-change=restore-file]';
const ERROR = '#restore-error';

describe('restoring in the browser', { skip, timeout: 240000 }, () => {
  let from; let to; let browser; let a; let b; let phone; let laptop; let dir; let bytes; let shot;
  before(async () => {
    const all = await Promise.allSettled([startApp().then((x) => { from = x; }), startApp().then((x) => { to = x; }), startBrowser().then((x) => { browser = x; })]);
    for (const { reason } of all) if (reason) throw reason;
    dir = await tempDir('tree-app-restore-');
    a = apiClient(from.base);
    b = apiClient(to.base);
    await a.ok('POST', 'setup', { company: 'Test Tree Co', name: 'Olive Owner', username: 'owner', password: P });
    await b.ok('POST', 'setup', { company: 'Second App', name: 'Olive Owner', username: 'owner', password: P });
    await a.save(
      { t: 'users', id: 'ucasey', new: true, set: { username: 'casey', name: 'Casey Crew', role: 'crew' }, password: P },
      { t: 'clients', id: 'c1', new: true, set: { name: 'Ann Client' } },
      { t: 'jobs', id: 'j1', new: true, set: { client_id: 'c1', title: 'Prune the oak', status: 'done', items: [{ d: 'Oak', q: 2.5, p: 12345 }], tax: 6.2, people: ['ucasey'] } },
      { t: 'invoices', id: 'i1', new: true, set: { client_id: 'c1', job_id: 'j1', issued: '2026-05-02', items: [{ d: 'Oak', q: 2.5, p: 12345 }], tax: 6.2 } },
    );
    for (let i = 0; i < 3; i++) {
      const form = new FormData();
      for (const [k, v] of [['owner', 'jobs'], ['owner_id', 'j1'], ['w', 1], ['h', 1]]) form.set(k, v);
      for (const k of ['full', 'thumb']) form.set(k, new Blob([PNG], { type: 'image/png' }), 'p.png');
      assert.equal((await fetch(`${from.base}/api/photos`, { method: 'POST', headers: { 'x-app': '1', cookie: a.cookie }, body: form })).status, 200);
    }
    phone = await browser.page(from.base, a, { width: 390, height: 844, mobile: true });
    laptop = await browser.page(to.base, b);
    const shots = process.env.SHOTS; // a folder for pictures of the main steps, to look at
    shot = async (p, name) => { if (shots) await writeFile(join(shots, `${name}.png`), await p.screenshot()); };
  });
  after(async () => {
    await browser?.close();
    await Promise.all([from?.close(), to?.close()]);
  });
  const text = (p, s) => p.run((q) => document.querySelector(q)?.textContent.trim() || '', s);
  const choose = async (p, name, data) => {
    const path = join(dir, name);
    await writeFile(path, data);
    await p.wait('the file button', (s) => Boolean(document.querySelector(s)), FILE);
    await p.upload(FILE, path);
  };
  const error = (p, re) => until(async () => { const t = await text(p, ERROR); return re.test(t) && t; }, `an error like ${re}`);
  const sum = async (c) => (await c.ok('GET', 'export')).sum;

  test('saves a ZIP with records and photos', async () => {
    await phone.open(DATA);
    await phone.run(() => {
      window.showSaveFilePicker = undefined;
      URL.createObjectURL = (blob) => { window.saved = blob; return '#'; };
      HTMLAnchorElement.prototype.click = () => {};
    });
    await phone.click('[data-act=backup]');
    await phone.wait('the ZIP', () => Boolean(window.saved));
    bytes = Buffer.from(await phone.run(async () => {
      let s = '';
      for (const x of new Uint8Array(await window.saved.arrayBuffer())) s += String.fromCharCode(x);
      return btoa(s);
    }), 'base64');
    assert.ok(bytes.includes('records.json') && bytes.length > 1000);
    await phone.wait('word that it is checked', () => /saved and checked/.test(document.body.innerText));
  });

  test('refuses damaged, cut-off and foreign files, and changes nothing', async () => {
    const was = await sum(b);
    const change = (at) => { const x = Buffer.from(bytes); x[at] ^= 1; return x; };
    const damagedPhoto = change(bytes.lastIndexOf(PNG) + 40);
    const files = [
      ['flipped.zip', change(bytes.indexOf('Prune the oak')), /damaged/], ['cut.zip', bytes.subarray(0, bytes.length - 40), /damaged/],
      ['half.zip', bytes.subarray(0, bytes.length / 2), /damaged/], ['photo.zip', damagedPhoto, /damaged/],
      ['notes.txt', 'hello', /isn’t a backup/], ['old.json', JSON.stringify({ clients: [] }), /isn’t a backup/],
      ['empty.zip', '', /isn’t a backup/], ['records.json', JSON.stringify(await a.ok('GET', 'export')), /records only/],
    ];
    for (const [name, data, message] of files) {
      await laptop.open(DATA); // so no earlier message can pass for this one
      await choose(laptop, name, data);
      await error(laptop, message);
    }
    // A second file right behind the first: only the last one counts.
    await laptop.open(DATA);
    await laptop.wait('the file button', (q) => Boolean(document.querySelector(q)), FILE);
    await laptop.run((q, zip) => {
      const el = document.querySelector(q);
      for (const file of [new File([Uint8Array.from(atob(zip), (c) => c.charCodeAt(0))], 'photo.zip'), new File(['hello'], 'notes.txt')]) {
        const picked = new DataTransfer();
        picked.items.add(file);
        el.files = picked.files;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }, FILE, damagedPhoto.toString('base64'));
    await error(laptop, /isn’t a backup/);
    await new Promise((r) => setTimeout(r, 300)); // the first one finishes; its result is dropped
    assert.match(await text(laptop, ERROR), /isn’t a backup/);
    assert.equal(await laptop.has('[data-act=restore-go]'), false, 'nothing to press');
    assert.equal(await sum(b), was);
  });

  test('restores the ZIP into an empty app, through a dropped photo and a lost answer', async () => {
    const was = await sum(b);
    await laptop.open(DATA);
    await choose(laptop, 'good.zip', bytes);
    await laptop.wait('the comparison', () => Boolean(document.querySelector('.restore-table')));
    await laptop.run(() => document.querySelector('.import-plan').scrollIntoView());
    await shot(laptop, 'review-laptop');
    const seen = await text(laptop, '.import-plan');
    assert.match(seen, /Accounts, roles and passwords stay/);
    assert.match(seen, /added without access: Casey Crew/);
    assert.match(seen, /3 photos will be put back/);
    assert.deepEqual(await laptop.lowContrast('#view'), []);
    assert.deepEqual(await laptop.faintFields('#view'), []);
    assert.deepEqual((await laptop.controls()).filter((c) => !c.name), []);

    await laptop.click('[data-act=restore-go]');
    await error(laptop, /Type RESTORE/);
    assert.equal(await laptop.run(() => document.activeElement.id), 'restore-word');
    assert.equal(await sum(b), was);

    await laptop.fill('#restore-word', 'restore');
    laptop.failNext = { 'restore-photo': 'offline' };
    await laptop.click('[data-act=restore-go]');
    await error(laptop, /None of your records have changed/);
    assert.equal(await sum(b), was);
    assert.equal(await laptop.run(() => document.getElementById('restore-word').value), 'restore', 'what was typed stays');

    laptop.failNext = { restore: 'lost' };
    await laptop.click('[data-act=restore-go]');
    await laptop.wait('the restore', () => /Backup restored/.test(document.body.innerText));
    assert.equal(laptop.lostStatus, 200, 'the first try worked, though its answer was lost');
    const [old, now] = [await a.ok('GET', 'export'), await b.ok('GET', 'export')];
    // The same person owns both apps, so the old owner's records now belong to the one here.
    const [oldMe, me] = [old, now].map((f) => f.data.users.find((u) => u.username === 'owner').id);
    const mine = JSON.parse(JSON.stringify(old.data).replaceAll(oldMe, me));
    for (const t of ['clients', 'jobs', 'invoices', 'services', 'photos']) assert.deepEqual(now.data[t], mine[t], t);
    for (const { id } of old.data.photos) {
      const res = await fetch(`${to.base}/api/photo/${id}/f`, { headers: { cookie: b.cookie } });
      assert.ok(Buffer.from(await res.arrayBuffer()).equals(PNG));
    }
    await laptop.open('#/clients/c1');
    assert.match(await text(laptop, '#view'), /Ann Client/);

    await laptop.open(DATA);
    await laptop.click('[data-act=restore-undo]');
    assert.match(await text(laptop, 'dialog.confirm'), /Undo this restore/);
    await laptop.key('Escape');
    assert.notEqual(await sum(b), was, 'Escape means no');
    await laptop.click('[data-act=restore-undo]');
    await laptop.click('dialog.confirm button[value=yes]');
    await until(async () => await sum(b) === was, 'the data from before');
    // Switching back and forth: the panel always says which data is showing.
    const panel = (words) => laptop.wait(words, (w) => document.querySelector('.restore-last')?.innerText.includes(w), words);
    await panel('Put the restored data back');
    await laptop.click('[data-act=restore-undo]');
    await laptop.click('dialog.confirm button[value=yes]');
    await panel('Undo this restore');
    assert.ok(await b.row('clients', 'c1'), 'the restored data is showing');
    await laptop.click('[data-act=restore-undo]');
    await laptop.click('dialog.confirm button[value=yes]');
    await panel('Put the restored data back');
    assert.equal(await sum(b), was);
    assert.deepEqual(laptop.errors, []);
  });

  test('someone else’s change during the review gives a new comparison instead of a restore', async () => {
    await phone.open(DATA);
    await choose(phone, 'mine.zip', bytes);
    await phone.wait('the comparison', () => Boolean(document.querySelector('.restore-table')));
    await a.save({ t: 'clients', id: 'c2', new: true, set: { name: 'Just called' } });
    await phone.fill('#restore-word', 'RESTORE');
    await phone.click('[data-act=restore-go]');
    await error(phone, /changed something.*new comparison/);
    await phone.run(() => document.querySelector('.import-plan').scrollIntoView());
    await shot(phone, 'review-phone');
    assert.match(await text(phone, '.import-plan'), /1 record added since then is set aside/);
    assert.equal(await phone.run(() => document.getElementById('restore-word').value), '', 'it has to be confirmed again');
    assert.ok(await a.row('clients', 'c2'));
    assert.ok(await phone.run(() => document.documentElement.scrollWidth <= innerWidth), 'fits the phone');
    await phone.click('[data-act=restore-cancel]');
  });

  test('a deleted job is easy to bring back, with the keyboard too', async () => {
    const was = await a.row('jobs', 'j1');
    await a.save({ t: 'invoices', id: 'i1', del: true });
    await a.save({ t: 'jobs', id: 'j1', del: true });
    await phone.open(DATA);
    const mine = '[data-act=bring-back][data-id=j1]';
    await phone.wait('the list', (s) => Boolean(document.querySelector(s)), mine);
    await phone.run((q) => document.querySelector(q).scrollIntoView({ block: 'center' }), mine);
    await shot(phone, 'deleted-phone');
    assert.ok((await phone.controls()).some((c) => /^Bring back job #\d+ Prune the oak$/.test(c.name)));
    assert.ok(await phone.run((s) => document.querySelector(s).getBoundingClientRect().height >= 44, mine), 'big enough to tap');
    await phone.run((s) => document.querySelector(s).focus(), mine);
    await phone.key('Enter');
    await phone.wait('the job to leave the list', (s) => !document.querySelector(s), mine);
    assert.deepEqual(await a.row('jobs', 'j1'), was);
    assert.equal(await phone.run(() => document.activeElement.id), 'deleted-title', 'the keyboard stays nearby');
    assert.deepEqual(phone.errors, []);
  });

  test('crew and supervisors don’t see any of it', async () => {
    await a.save({ t: 'users', id: 'usam', new: true, set: { username: 'sam', name: 'Sam Super', role: 'supervisor' }, password: P });
    for (const name of ['sam', 'casey']) {
      const c = apiClient(from.base);
      await c.signIn(name, P);
      const p = await browser.page(from.base, c);
      await p.open(DATA);
      assert.equal(await p.has(`${FILE}, [data-act=bring-back], [data-act=backup]`), false, name);
      await p.dispose();
    }
  });
});
