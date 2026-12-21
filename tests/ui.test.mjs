// Real-browser checks that typed work is never lost by accident, for every form and role.
// Run `npm run test:ui`. Needs Node 22+ and an installed Chrome, Brave, Edge or Chromium;
// see tests/browser.mjs for how it stays away from your data and the internet.
// UI_PART=1/3 runs only the first third, so parts can run side by side.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test as nodeTest } from 'node:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { apiClient, findBrowser, startApp, startBrowser, tempDir, until } from './browser.mjs';

const skip = typeof WebSocket !== 'function' ? 'needs Node 22 or newer'
  : !findBrowser() ? 'no Chrome, Brave, Edge or Chromium found (set BROWSER=/path)' : false;

const [part, parts] = (process.env.UI_PART || '1/1').split('/').map(Number);
let count = 0;
const test = (name, fn) => { if (count++ % parts === part - 1) nodeTest(name, fn); };

const id = (p) => p + Math.random().toString(36).slice(2, 10);
const PASS = 'test-only-pass-1';
const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const TODAY = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const NOTE = '#jf-note';
const TITLE = '#jf-title';
const X = '.sheet-head [data-act=close-sheet]';

describe('unsaved changes', { skip, timeout: 600000 }, () => {
  let app;
  let browser;
  let files;
  let photo;
  let p; // the page under test
  let owner; // API session of the owner
  const ids = { crew: id('u'), mate: id('u'), lead: id('u'), boss: id('u'), team: id('cr'), price: id('pr') };
  const pages = {};
  let services;

  before(async () => {
    app = await startApp();
    owner = apiClient(app.base);
    await owner.ok('POST', 'setup', { company: 'Test Tree Co', name: 'Olive Owner', username: 'owner', password: PASS });
    services = await owner.rows('services');
    const user = (uid, username, name, role) => ({ t: 'users', id: uid, new: true, set: { username, name, role }, password: PASS });
    await owner.save(user(ids.crew, 'casey', 'Casey Crew', 'crew'));
    await owner.save(user(ids.mate, 'morgan', 'Morgan Mate', 'crew'));
    await owner.save(user(ids.lead, 'lee', 'Lee Lead', 'lead'));
    await owner.save(user(ids.boss, 'sam', 'Sam Supervisor', 'supervisor'));
    await owner.save(
      { t: 'crews', id: ids.team, new: true, set: { name: 'Crew A', members: [ids.crew, ids.mate] } },
      { t: 'prices', id: ids.price, new: true, set: { name: 'EAB injection', unit: 'inch', price: 900, min: 15000 } },
    );
    files = await tempDir('tree-app-files-');
    photo = join(files, 'ash.png');
    await writeFile(photo, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    browser = await startBrowser();
    pages.owner = await browser.page(app.base, owner);
  });
  after(async () => {
    await browser?.close();
    await app?.close();
  });
  beforeEach(() => { use(pages.owner); });

  function use(page) {
    p = page;
    if (!p) return;
    p.failSaves = '';
    p.geo = null;
    p.errors.length = 0;
    p.stay = false; // moving on to the next test may leave a form open
  }

  // ---- steps ----
  // Everything a test needs is made fresh through the API, so tests don't depend on each other.
  async function makeJob(set = {}, place = {}) {
    const made = { client: id('c'), place: id('p'), job: id('j') };
    await owner.save(
      { t: 'clients', id: made.client, new: true, set: { name: `Client ${made.client}`, phone: '(605) 555-0101' } },
      { t: 'places', id: made.place, new: true, set: { client_id: made.client, address: '100 Test Street', city: 'Testville', state: 'SD', lat: 43.5, lng: -96.7, ...place } },
      { t: 'jobs', id: made.job, new: true, set: { client_id: made.client, place_id: made.place, title: 'Remove ash', notes: 'Gate code 1', items: [{ d: 'Remove ash', q: 1, p: 50000 }, { d: 'Stump', q: 1, p: 10000 }], tax: 6, ...set } },
    );
    made.row = () => owner.row('jobs', made.job);
    return made;
  }
  const sheetOpen = () => p.has('dialog.sheet[open]');
  const asked = () => p.has('dialog.confirm[open]');
  const heading = () => p.run(() => document.querySelector('dialog.sheet[open] h2')?.textContent || '');
  const value = (s) => p.run((sel) => document.querySelector(sel)?.value, s);
  async function openJob(job) {
    await p.open(`#/clients/${job.client}`);
    await p.click(`[data-act=job][data-id="${job.job}"]`);
    await p.wait('the job window', () => document.querySelector('dialog.sheet[open]'));
  }
  async function editJob(job) {
    await openJob(job);
    await p.click('.sheet-foot [data-act=edit-job]');
    await p.wait('the job editor', () => document.querySelector('#jf-title') === document.activeElement);
  }
  // The window closed, and no question was asked on the way.
  async function closesQuietly() {
    await until(async () => (await asked()) || !(await sheetOpen()), 'the window to close');
    assert.equal(await asked(), false, 'must not ask when nothing is unsaved');
    await p.wait('the browser history to settle', () => !history.state?.sheet);
  }
  async function asks() {
    await p.wait('the discard question', () => document.querySelector('dialog.confirm[open]'));
    assert.match(await p.run(() => document.querySelector('dialog.confirm[open]').textContent), /Discard your changes\?/);
  }
  async function answer(text) {
    await p.click('dialog.confirm[open] button', text);
    await p.wait('the question to go', () => !document.querySelector('dialog.confirm'));
  }
  const says = (text) => p.wait(`“${text}”`, (t) => [...document.querySelectorAll('.toast, .form-error')].some((e) => e.textContent.includes(t)), text);
  const noErrors = () => assert.deepEqual(p.errors, [], 'no errors in the page');
  async function outside() {
    const at = await p.run(() => {
      const r = document.querySelector('dialog.sheet').getBoundingClientRect();
      return r.left > 20 ? { x: r.left / 2, y: innerHeight / 2 } : null;
    });
    assert.ok(at, 'there is room to click outside the window');
    await p.clickAt(at.x, at.y);
  }
  const CLOSE = {
    'the X': () => p.click(X),
    Cancel: () => p.click('.sheet-foot button', 'Cancel'),
    Escape: () => p.key('Escape'),
    'a click outside': outside,
    'the Back button': () => p.back(),
  };

  // ---- the job editor ----
  for (const [name, close] of Object.entries(CLOSE)) {
    test(`job editor, ${name}: quiet when unchanged, asks when changed`, async () => {
      const job = await makeJob();
      const left = () => until(async () => (await asked()) || !(await p.has(TITLE)) || !(await sheetOpen()), 'the editor to close');

      await editJob(job);
      await close();
      await left();
      assert.equal(await asked(), false, 'unchanged');

      await editJob(job);
      await p.fill(TITLE, 'Something else');
      await p.fill(TITLE, 'Remove ash');
      await close();
      await left();
      assert.equal(await asked(), false, 'typed, then put back');

      await editJob(job);
      const sent = p.saves;
      await p.fill(TITLE, 'Half typed');
      await close();
      await asks();
      await answer('Keep editing');
      assert.equal(await value(TITLE), 'Half typed', 'the text is still there');
      await close();
      await asks();
      await answer('Discard');
      await left();
      assert.equal(p.saves, sent, 'nothing was saved');
      assert.equal((await job.row()).title, 'Remove ash');
      assert.match(await p.run(() => location.hash), /^#\/clients\//, 'still on the same screen');
      noErrors();
    });
  }

  const EDITS = {
    'picking a service': () => p.click('[data-act=pick-service]'),
    'picking a person': () => p.click('[data-act=toggle-person]', 'Morgan'),
    'picking a crew': () => p.click('[data-act=add-crew]', 'Crew A'),
    'the Tomorrow button': () => p.click('[data-act=quick-date]', 'Tomorrow'),
    'the date field': () => p.choose('#jf-date', '2030-05-01'),
    'the stage list': () => p.choose('[name=status]', 'canceled'),
    'the repeat list': () => p.choose('[data-change=every]', '2'),
    'adding a line': () => p.click('[data-act=add-item]'),
    'removing a line': () => p.click('[data-act=remove-item]'),
    'a line’s price': () => p.fill('[data-k=p]', '725'),
    'a price-list line': async () => {
      await p.click('[data-act=price-open]');
      await p.fill('#price-qty', '20');
      await p.click('[data-act=price-add]');
    },
  };
  for (const [name, edit] of Object.entries(EDITS)) {
    test(`job editor counts ${name} as a change`, async () => {
      const job = await makeJob();
      const saved = await job.row();
      await editJob(job);
      await edit();
      await p.key('Escape');
      await asks();
      await answer('Discard');
      await p.wait('the window to close', () => !document.querySelector('dialog.sheet[open]'));
      assert.deepEqual(await job.row(), saved, 'the saved job is unchanged');
      noErrors();
    });
  }

  test('picking a service and unpicking it leaves nothing to ask about', async () => {
    await editJob(await makeJob());
    await p.click('[data-act=pick-service]');
    await p.click('[data-act=pick-service]');
    await p.key('Escape');
    await closesQuietly();
  });

  test('the discard question is safe with the keyboard and gives focus back', async () => {
    await editJob(await makeJob());
    await p.fill(TITLE, 'Half typed');
    for (const key of ['Enter', 'Escape']) {
      await p.key('Escape');
      await asks();
      assert.equal(await p.run(() => document.activeElement.textContent), 'Keep editing', 'the safe button is focused');
      await p.key(key);
      await p.wait('the question to go', () => !document.querySelector('dialog.confirm'));
      assert.equal(await value(TITLE), 'Half typed', `${key} keeps the work`);
      assert.equal(await p.run(() => document.activeElement.id), 'jf-title', `focus is back after ${key}`);
    }
  });

  test('pressing Escape again and again never closes a changed form', async () => {
    // Browsers force a dialog shut when Escape is refused twice without a click or typing between.
    await editJob(await makeJob());
    await p.fill(TITLE, 'Half typed');
    for (let i = 0; i < 4; i++) {
      await p.key('Escape');
      await asks();
      assert.equal(await sheetOpen(), true, `the editor is still open behind question ${i + 1}`);
      await p.key('Escape');
      await p.wait('the question to go', () => !document.querySelector('dialog.confirm'));
      assert.equal(await value(TITLE), 'Half typed');
    }
    noErrors();
  });

  test('a form the browser closes by itself comes back and asks', async () => {
    const job = await makeJob();
    await editJob(job);
    await p.fill(TITLE, 'Half typed');
    await p.run(() => document.querySelector('dialog.sheet').close());
    await asks();
    assert.equal(await sheetOpen(), true);
    await answer('Keep editing');
    assert.equal(await value(TITLE), 'Half typed');
    assert.equal(await p.run(() => document.activeElement.id), 'jf-title');
    await p.click('[data-act=cancel-edit]');
    await asks();
    await answer('Discard');
    await p.run(() => document.querySelector('dialog.sheet').close());
    await closesQuietly(); // also checks that Back still works normally
    noErrors();
  });

  for (const [name, close] of Object.entries(CLOSE).filter(([n]) => n !== 'Cancel')) {
    test(`after a save, ${name} closes without asking`, async () => {
      const job = await makeJob();
      await editJob(job);
      await p.fill(TITLE, 'Saved title');
      await p.click('[data-act=save-job]');
      await p.wait('the saved job', () => document.querySelector('.sheet-foot [data-act=edit-job]'));
      assert.equal((await job.row()).title, 'Saved title');
      await close();
      await closesQuietly();
      noErrors();
    });
  }

  for (const [kind, message] of [['server', 'the server had a problem'], ['offline', 'No connection']]) {
    test(`a failed save (${kind}) keeps the work, still asks, and can be retried`, async () => {
      const job = await makeJob();
      await editJob(job);
      await p.fill(TITLE, 'Try to save');
      await p.click('[data-act=pick-service]');
      p.failSaves = kind;
      await p.click('[data-act=save-job]');
      await says(message);
      assert.equal(await value(TITLE), 'Try to save');
      assert.equal((await job.row()).title, 'Remove ash', 'nothing reached the server');
      await p.key('Escape');
      await asks();
      await answer('Keep editing');
      p.failSaves = '';
      await p.click('[data-act=save-job]');
      await p.wait('the saved job', () => document.querySelector('.sheet-foot [data-act=edit-job]'));
      const row = await job.row();
      assert.equal(row.title, 'Try to save');
      assert.equal(row.service_id, services[0].id);
      await p.key('Escape');
      await closesQuietly();
    });
  }

  test('reloading warns only while something is unsaved', async () => {
    const job = await makeJob();
    await editJob(job);
    let warned = p.leaveWarnings;
    await p.open(`#/clients/${job.client}`);
    assert.equal(p.leaveWarnings, warned, 'no warning when unchanged');
    await editJob(job);
    await p.fill(TITLE, 'Half typed');
    warned = p.leaveWarnings;
    p.stay = true;
    p.send('Page.reload').catch(() => {});
    await until(() => p.leaveWarnings === warned + 1, 'the browser’s warning');
    p.stay = false;
    assert.equal(await value(TITLE), 'Half typed', 'staying keeps the work');
  });

  // ---- a new client from inside a new job ----
  async function newJobThenClient(name) {
    await p.open('#/schedule');
    await p.click('[data-act=new-job]');
    await p.wait('the new job', () => document.querySelector('#jf-client'));
    await p.fill(TITLE, 'Draft job');
    await p.click('[data-act=toggle-person]', 'Morgan');
    await p.fill('#jf-client', name);
    await p.click('[data-act=new-client]');
    await p.wait('the client form', () => document.querySelector('dialog.sheet h2').textContent === 'New client');
    assert.equal(await value('dialog.sheet [name=name]'), name);
  }
  async function jobDraftIsBack() {
    await p.wait('the job draft', () => document.querySelector('dialog.sheet h2').textContent === 'New job');
    assert.equal(await value(TITLE), 'Draft job');
    assert.equal(await p.run(() => document.querySelector('[data-act=toggle-person][aria-pressed=true]')?.textContent.includes('Morgan')), true, 'the crew choice is kept');
  }

  test('an untouched new job closes quietly', async () => {
    await p.open('#/schedule');
    await p.click('[data-act=new-job]');
    await p.wait('the new job', () => document.querySelector('#jf-client'));
    await p.key('Escape');
    await closesQuietly();
  });

  for (const [name, close] of Object.entries(CLOSE)) {
    test(`new client inside a new job, ${name}: returns to the job draft`, async () => {
      const clientName = `Nobody ${id('n')}`;
      await newJobThenClient(clientName);
      await close();
      await jobDraftIsBack();
      assert.equal(await asked(), false, 'the prefilled client form has nothing to lose');
      await p.click('[data-act=new-client]');
      await p.wait('the client form', () => document.querySelector('dialog.sheet h2').textContent === 'New client');
      await p.fill('dialog.sheet [name=phone]', '6055550199');
      await close();
      await asks();
      await answer('Discard');
      await jobDraftIsBack();
      await close();
      await asks(); // the job itself is still unsaved
      await answer('Discard');
      await p.wait('the window to close', () => !document.querySelector('dialog.sheet[open]'));
      assert.ok(!(await owner.rows('clients')).some((c) => c.name === clientName), 'no client was made');
      assert.equal(await p.run(() => location.hash), '#/schedule');
      noErrors();
    });
  }

  test('saving a new client inside a new job fills it in, and the job saves once', async () => {
    const clientName = `Zed ${id('n')}`;
    const title = `Nested ${id('t')}`;
    await newJobThenClient(clientName);
    p.failSaves = 'server';
    await p.click('.sheet-foot [data-act=save]');
    await says('the server had a problem');
    assert.equal(await heading(), 'New client', 'a failed save stays on the client');
    p.failSaves = '';
    await p.click('.sheet-foot [data-act=save]');
    await jobDraftIsBack();
    assert.equal(await p.run(() => document.querySelector('.picked b').textContent), clientName);
    await p.fill(TITLE, title);
    await p.click('[data-act=save-job]');
    await p.wait('the saved job', () => document.querySelector('.sheet-foot [data-act=edit-job]'));
    const made = (await owner.rows('clients')).filter((c) => c.name === clientName);
    const jobs = (await owner.rows('jobs')).filter((j) => j.title === title);
    assert.equal(made.length, 1);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].client_id, made[0].id);
    assert.deepEqual(jobs[0].people, [ids.mate]);
    await p.back();
    await closesQuietly();
    assert.equal(await p.run(() => location.hash), '#/schedule', 'Back closed only the window');
    noErrors();
  });

  // ---- other actions must not lose a half-typed note ----
  async function halfNote(job) {
    await openJob(job);
    await p.click('[data-act=note-edit]');
    await p.fill(NOTE, 'Half typed note');
  }
  async function noteSurvives() {
    assert.equal(await value(NOTE), 'Half typed note', 'the note is still there');
    await p.key('Escape');
    await asks();
    await answer('Keep editing');
    assert.equal(await value(NOTE), 'Half typed note');
  }

  test('adding a photo keeps a half-typed note', async () => {
    const job = await makeJob();
    await halfNote(job);
    await p.upload('dialog.sheet input[type=file]', photo);
    await says('Photo added.');
    assert.equal((await owner.rows('photos')).filter((x) => x.owner_id === job.job).length, 1);
    await noteSurvives();
    await p.click('[data-act=note-save]');
    await says('Note saved.');
    assert.equal((await job.row()).notes, 'Half typed note');
    await p.key('Escape');
    await closesQuietly();
  });

  test('starting and finishing a job keeps a half-typed note', async () => {
    const job = await makeJob({ status: 'scheduled', date: TODAY });
    await halfNote(job);
    await p.click('[data-act=start]');
    await says('Job started.');
    await noteSurvives();
    await p.click('[data-act=finish]');
    await says('Marked done.');
    await noteSurvives();
    const row = await job.row();
    assert.equal(row.status, 'done');
    assert.equal(row.notes, 'Gate code 1', 'the half-typed note was not saved by accident');
  });

  test('a failed status change keeps a half-typed note', async () => {
    const job = await makeJob({ status: 'scheduled', date: TODAY });
    await halfNote(job);
    p.failSaves = 'offline';
    await p.click('[data-act=start]');
    await says('No connection');
    await noteSurvives();
  });

  test('changes arriving from someone else keep the draft', async () => {
    const job = await makeJob();
    await editJob(job);
    await p.fill(TITLE, 'My draft');
    await owner.save({ t: 'jobs', id: job.job, set: { notes: 'Changed on another phone' } });
    await p.run(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.click('[data-act=pick-service]'); // redraws the form
    assert.equal(await value(TITLE), 'My draft');
    await p.click('[data-act=save-job]');
    await p.wait('the saved job', () => document.querySelector('.sheet-foot [data-act=edit-job]'));
    const row = await job.row();
    assert.equal(row.title, 'My draft');
    assert.equal(row.notes, 'Changed on another phone', 'their change is not overwritten');
  });

  test('leaving by a link or an invoice asks about a half-typed note', async () => {
    const job = await makeJob({ status: 'done', done: TODAY });
    const inv = id('i');
    await owner.save({ t: 'invoices', id: inv, new: true, set: { job_id: job.job, client_id: job.client, issued: TODAY, items: [{ d: 'Work', q: 1, p: 1000 }], tax: 0 } });
    await halfNote(job);
    for (const leave of ['dialog.sheet .fact-v a[data-act=go]', 'dialog.sheet .row-btn[data-act=open-invoice]']) {
      await p.click(leave);
      await asks();
      await answer('Keep editing');
      assert.equal(await value(NOTE), 'Half typed note');
    }
    await p.click('[data-act=note-cancel]');
    await asks();
    await answer('Discard');
    assert.equal(await p.has(NOTE), false);
    await p.key('Escape');
    await closesQuietly();
  });

  // ---- invoices ----
  async function openInvoice(edit = true) {
    const job = await makeJob({ status: 'done', done: TODAY });
    const inv = id('i');
    await owner.save({ t: 'invoices', id: inv, new: true, set: { job_id: job.job, client_id: job.client, issued: TODAY, items: [{ d: 'Remove ash', q: 1, p: 50000 }], tax: 0 } });
    await p.open(`#/clients/${job.client}`);
    await p.click(`[data-act=open-invoice][data-id="${inv}"]`);
    await p.wait('the invoice', () => document.querySelector('dialog.sheet .doc'));
    if (edit) {
      await p.click('.sheet-foot [data-act=edit]');
      await p.wait('the invoice editor', () => document.querySelector('dialog.sheet [name=notes]'));
    }
    return () => owner.row('invoices', inv);
  }

  test('invoice editor: every way out, a removed line, and saves', async () => {
    const row = await openInvoice();
    await p.click('.sheet-foot [data-act=cancel]');
    await p.wait('the invoice again', () => document.querySelector('dialog.sheet .doc'));
    assert.equal(await asked(), false, 'unchanged');
    await p.click('.sheet-foot [data-act=edit]');
    await p.click('[data-act=remove-item]');
    for (const close of Object.values(CLOSE)) {
      await close();
      await asks();
      await answer('Keep editing');
      assert.equal(await p.has('[data-act=remove-item]'), false, 'the change is still there');
    }
    await p.click('[data-act=add-item]');
    await p.fill('#inv-d-0', 'New line');
    p.failSaves = 'server';
    await p.click('.sheet-foot [data-act=save]');
    await says('the server had a problem');
    assert.equal(await value('#inv-d-0'), 'New line');
    p.failSaves = '';
    await p.click('.sheet-foot [data-act=save]');
    await p.wait('the invoice again', () => document.querySelector('dialog.sheet .doc'));
    assert.equal((await row()).items[0].d, 'New line');
    await p.key('Escape');
    await closesQuietly();
    noErrors();
  });

  test('payment details on an invoice are guarded too', async () => {
    const row = await openInvoice(false);
    await p.click('.sheet-foot [data-act=pay]');
    await p.key('Escape');
    await closesQuietly();
    await openInvoice(false);
    await p.click('.sheet-foot [data-act=pay]');
    await p.choose('[name=how]', 'Cash');
    await p.key('Escape');
    await asks();
    await answer('Discard');
    assert.equal((await row()).status, 'unpaid');
  });

  test('Settings → Invoice editor warns before a reload, and Undo restores it', async () => {
    await p.open('#/settings/company');
    const saved = await value('[name=invoice_note]');
    await p.fill('[name=invoice_note]', 'Unsaved wording');
    const warned = p.leaveWarnings;
    p.stay = true;
    p.send('Page.reload').catch(() => {});
    await until(() => p.leaveWarnings === warned + 1, 'the browser’s warning');
    p.stay = false;
    assert.equal(await value('[name=invoice_note]'), 'Unsaved wording');
    await p.click('[data-act=inv-reset]');
    await p.wait('the saved wording', (v) => document.querySelector('[name=invoice_note]').value === v, saved);
  });

  // ---- every other form: quiet when unchanged, asks when changed ----
  const FORMS = {
    client: ['#/clients', '[data-act=new-client]', () => p.click('[data-act=tag]')],
    lead: ['#/', '[data-act=new-lead]', () => p.fill('[name=what]', 'Trim the maple')],
    price: ['#/settings/prices', '[data-act=add-price]', () => p.fill('dialog [name=name]', 'Removal')],
    employee: ['#/settings/team', '[data-act=add-user]', () => p.fill('dialog [name=name]', 'Pat')],
    crew: ['#/settings/team', '[data-act=add-crew]', () => p.click('[data-act=member]')],
    service: ['#/settings/services', '[data-act=add-service]', () => p.fill('dialog [name=name]', 'Mulch')],
    shift: ['#/stats?tab=hours', '[data-act=add-time]', () => p.fill('dialog [name=note]', 'Forgot')],
    expense: ['#/stats', '[data-act=expense]', () => p.fill('dialog [name=vendor]', 'Fuel stop')],
  };
  for (const [name, [hash, button, change]] of Object.entries(FORMS)) {
    test(`${name} form is guarded`, async () => {
      await p.open(hash);
      await p.click(button);
      await p.wait('the form', () => document.querySelector('dialog.sheet[open] form'));
      await p.key('Escape');
      await closesQuietly();
      await p.click(button);
      await p.wait('the form', () => document.querySelector('dialog.sheet[open] form'));
      const sent = p.saves;
      await change();
      await p.key('Escape');
      await asks();
      await answer('Discard');
      await p.wait('the form to close', () => !document.querySelector('dialog.sheet[open]'));
      assert.equal(p.saves, sent);
      noErrors();
    });
  }

  test('the price form’s example calculator is not an unsaved change', async () => {
    await p.open('#/settings/prices');
    await p.click('[data-act=add-price]');
    await p.fill('dialog [data-in=example]', '30');
    await p.key('Escape');
    await closesQuietly();
  });

  test('address form: guard, failed save, and a real save with a made-up map answer', async () => {
    const job = await makeJob();
    const open = async () => {
      await p.open(`#/clients/${job.client}`);
      await p.click(`[data-act=edit-place][data-id="${job.place}"]`);
      await p.wait('the address form', () => document.querySelector('dialog.sheet [name=address]'));
    };
    await open();
    await p.click(X);
    await closesQuietly();
    await open();
    await p.fill('dialog.sheet [name=pnotes]', 'Dog in the yard');
    for (const close of Object.values(CLOSE)) {
      await close();
      await asks();
      await answer('Keep editing');
      assert.equal(await value('dialog.sheet [name=pnotes]'), 'Dog in the yard');
    }
    await p.fill('dialog.sheet [name=address]', '200 Made Up Road');
    p.failSaves = 'offline';
    await p.click('.sheet-foot [data-act=save]');
    await says('No connection');
    assert.equal(await value('dialog.sheet [name=address]'), '200 Made Up Road');
    p.failSaves = '';
    p.geo = { lat: '44.123456', lon: '-97.654321' };
    await p.click('.sheet-foot [data-act=save]');
    await closesQuietly();
    const row = await until(async () => {
      const r = await owner.row('places', job.place);
      return r.lat != null && r;
    }, 'the map spot to be saved');
    assert.equal(row.address, '200 Made Up Road');
    assert.equal(row.notes, 'Dog in the yard');
    assert.deepEqual([row.lat, row.lng], [44.123456, -97.654321]);
    noErrors();
  });

  test('Set on map: guard, failed save, and a saved spot', async () => {
    const job = await makeJob({}, { lat: null, lng: null });
    const open = async () => {
      await p.open(`#/clients/${job.client}`);
      await p.click('[data-act=pin-place]');
      await p.wait('the map', () => document.querySelector('#pick-map canvas, #pick-map .mm, #pick-map.mm'));
    };
    const tapMap = async () => {
      const at = await p.run(() => {
        const r = document.querySelector('#pick-map').getBoundingClientRect();
        return { x: r.x + r.width * 0.4, y: r.y + r.height * 0.6 };
      });
      await p.clickAt(at.x, at.y);
      await p.wait('a spot to be picked', () => !document.querySelector('[data-act=save-spot]').disabled);
    };
    await open();
    assert.equal(await p.run(() => document.querySelector('[data-act=save-spot]').disabled), true);
    await p.key('Escape');
    await closesQuietly();
    await open();
    await tapMap();
    for (const close of Object.values(CLOSE)) {
      await close();
      await asks();
      await answer('Keep editing');
    }
    p.failSaves = 'server';
    await p.click('[data-act=save-spot]');
    await says('the server had a problem');
    assert.equal((await owner.row('places', job.place)).lat, null);
    p.failSaves = '';
    await p.click('[data-act=save-spot]');
    await closesQuietly();
    const row = await owner.row('places', job.place);
    assert.ok(Number.isFinite(row.lat) && Number.isFinite(row.lng));
    noErrors();
  });

  test('Set on map works with the keyboard alone', async () => {
    const job = await makeJob({}, { lat: null, lng: null });
    await p.open(`#/clients/${job.client}`);
    await p.click('[data-act=pin-place]');
    await p.wait('the map', () => document.querySelector('#pick-map.mm'));
    const map = (await p.controls()).length && await p.run(() => {
      const m = document.querySelector('#pick-map');
      return { name: m.getAttribute('aria-label'), help: document.getElementById(m.getAttribute('aria-describedby')).textContent };
    });
    assert.equal(map.name, 'Map for choosing the house');
    assert.match(map.help, /Enter puts the pin/);
    for (let i = 0; i < 6 && !(await p.run(() => document.activeElement.id === 'pick-map')); i++) await p.key('Tab');
    assert.equal(await p.run(() => document.activeElement.id), 'pick-map', 'Tab reaches the map');
    assert.notEqual(await p.run(() => getComputedStyle(document.querySelector('#pick-map'), '::after').content), 'none', 'the cross shows');
    const said = () => p.run(() => document.querySelector('dialog.sheet .sr[role=status]').textContent);
    const place = async () => {
      const old = await said();
      await p.key('Enter');
      await p.wait('the new spot to be read out', (o) => { const t = document.querySelector('dialog.sheet .sr[role=status]').textContent; return t && t !== o; }, old);
      return (await said()).match(/-?\d+\.\d+/g).map(Number);
    };
    const [lat1, lng1] = await place();
    await p.key('ArrowUp');
    await p.key('ArrowRight');
    const [lat2, lng2] = await place();
    assert.ok(lat2 > lat1 && lng2 > lng1, 'up is north, right is east');
    await p.key('ArrowRight', { shift: true });
    const [lat3, lng3] = await place();
    assert.equal(lat3, lat2);
    assert.ok(lng3 > lng2 && lng3 - lng2 < (lng2 - lng1) / 5, 'Shift makes small steps');
    assert.equal(await p.run(() => document.activeElement.id), 'pick-map', 'focus stays on the map');
    await p.key('Escape');
    await asks();
    await p.key('Enter'); // keep editing
    await p.wait('the question to go', () => !document.querySelector('dialog.confirm'));
    for (let i = 0; i < 4 && (await focused()) !== 'save-spot'; i++) await p.key('Tab');
    await p.key('Enter');
    await closesQuietly();
    const row = await owner.row('places', job.place);
    assert.ok(Math.abs(row.lat - lat3) < 1e-4 && Math.abs(row.lng - lng3) < 1e-4, 'the last spot was saved');
    noErrors();
  });

  test('the Map screen keeps working after it redraws', async () => {
    const job = await makeJob();
    await p.open('#/map');
    const map = () => p.run(() => {
      const m = document.querySelector('#mm');
      const s = getComputedStyle(m);
      return { focusable: m.tabIndex === 0, role: m.getAttribute('role'), touch: s.touchAction, label: m.getAttribute('aria-label') };
    });
    await p.wait('the map', () => document.querySelector('#mm.mm'));
    const before = await map();
    assert.deepEqual([before.focusable, before.role, before.touch], [true, 'application', 'none']);
    await p.click('.map-list [data-act=list-pick]');
    await p.wait('the house card', () => document.querySelector('#map-pop:not([hidden])'));
    await owner.save({ t: 'jobs', id: job.job, set: { title: 'Changed elsewhere' } });
    await p.run(() => document.dispatchEvent(new Event('visibilitychange'))); // fetches it and redraws
    await p.click('.map-mode button', 'Service');
    await p.wait('the redraw', () => document.querySelector('.map-mode button[aria-pressed=true]').textContent.includes('Service'));
    assert.deepEqual(await map(), before);
    await p.click('[data-act=pop-close]');
    await p.wait('the house card to close', () => document.querySelector('#map-pop').hidden);
    noErrors();
  });

  // ---- questions before deleting ----
  test('Enter never deletes: every destructive question starts on its safe button', async () => {
    const job = await makeJob({ status: 'estimate' });
    const extra = { place: id('p'), crew: id('cr'), service: id('s'), price: id('pr'), expense: id('e'), shift: id('t'), user: id('u'), inv: id('i') };
    await owner.save(
      { t: 'places', id: extra.place, new: true, set: { client_id: job.client, address: '2 Second Street' } },
      { t: 'crews', id: extra.crew, new: true, set: { name: `Crew ${extra.crew}` } },
      { t: 'services', id: extra.service, new: true, set: { name: `Service ${extra.service}`, color: '#126449', sort: 90 } },
      { t: 'prices', id: extra.price, new: true, set: { name: `Price ${extra.price}`, unit: 'each', price: 100 } },
      { t: 'expenses', id: extra.expense, new: true, set: { date: TODAY, category: 'Fuel', amount: 1234 } },
      { t: 'times', id: extra.shift, new: true, set: { user_id: ids.crew, start: Date.now() - 7200000, end: Date.now() - 3600000 } },
      { t: 'users', id: extra.user, new: true, set: { username: extra.user, name: 'To Keep', role: 'crew' } },
    );
    const finished = await makeJob({ status: 'done', done: TODAY });
    await owner.save({ t: 'invoices', id: extra.inv, new: true, set: { job_id: finished.job, client_id: finished.client, issued: TODAY, items: [{ d: 'Work', q: 1, p: 1000 }], tax: 0 } });
    const cases = [
      ['job', job.job, `#/clients/${job.client}`, [`[data-act=job][data-id="${job.job}"]`, '[data-act=delete-job]'], 'jobs'],
      ['cancel job', job.job, `#/clients/${job.client}`, [`[data-act=job][data-id="${job.job}"]`, '[data-act=decline]'], 'jobs'],
      ['client', job.client, `#/clients/${job.client}`, ['[data-act=edit-client]', '.sheet-foot [data-act=delete]'], 'clients'],
      ['address', extra.place, `#/clients/${job.client}`, [`[data-act=edit-place][data-id="${extra.place}"]`, '.sheet-foot [data-act=delete]'], 'places'],
      ['invoice', extra.inv, `#/clients/${finished.client}`, [`[data-act=open-invoice][data-id="${extra.inv}"]`, '.sheet-foot [data-act=delete]'], 'invoices'],
      ['price', extra.price, '#/settings/prices', [`[data-act=edit-price][data-id="${extra.price}"]`, '.sheet-foot [data-act=delete]'], 'prices'],
      ['service', extra.service, '#/settings/services', [`[data-act=edit-service][data-id="${extra.service}"]`, '.sheet-foot [data-act=delete]'], 'services'],
      ['crew', extra.crew, '#/settings/team', [`[data-act=edit-crew][data-id="${extra.crew}"]`, '.sheet-foot [data-act=delete]'], 'crews'],
      ['employee', extra.user, '#/settings/team', [`[data-act=edit-user][data-id="${extra.user}"]`, '.sheet-foot [data-act=delete]'], 'users'],
      ['shift', extra.shift, '#/stats?tab=hours', [`[data-act=edit-time][data-id="${extra.shift}"]`, '.sheet-foot [data-act=delete]'], 'times'],
    ];
    for (const [name, row, hash, clicks, table] of cases) {
      await p.open(hash);
      const before = await owner.row(table, row);
      assert.ok(before, `${name} exists`);
      for (const c of clicks) await p.click(c);
      await p.wait(`the ${name} question`, () => document.querySelector('dialog.confirm[open]'));
      const button = await p.run(() => document.activeElement.value);
      assert.equal(button, 'no', `${name}: the safe button is focused`);
      const sent = p.saves;
      await p.key('Enter');
      await p.wait('the question to go', () => !document.querySelector('dialog.confirm'));
      assert.equal(p.saves, sent, `${name}: Enter saved nothing`);
      assert.deepEqual(await owner.row(table, row), before, `${name} is still there`);
    }
    // and "Delete" still deletes
    await p.open('#/settings/prices');
    await p.click(`[data-act=edit-price][data-id="${extra.price}"]`);
    await p.click('.sheet-foot [data-act=delete]');
    await answer('Delete');
    await closesQuietly();
    assert.equal(await owner.row('prices', extra.price), undefined);
    noErrors();
  });

  test('password form: guard, mistakes keep the form, and only the new password works', async () => {
    const uid = id('u');
    const username = id('pw');
    await owner.save({ t: 'users', id: uid, new: true, set: { username, name: 'Synthetic Person', role: 'crew' }, password: PASS });
    const person = apiClient(app.base);
    await person.ok('POST', 'login', { username, password: PASS });
    await person.ok('POST', 'password-request', { username });
    const open = async () => {
      await p.open('#/settings/team');
      await p.click(`[data-act=reset-pass][data-id="${uid}"]`);
      await p.wait('the password form', () => document.querySelector('#pw-form'));
    };
    await open();
    await p.key('Escape');
    await closesQuietly();
    await open();
    await p.fill('#pw-form [name=password]', 'second-pass-2');
    for (const close of Object.values(CLOSE)) {
      await close();
      await asks();
      await answer('Keep editing');
      assert.equal(await value('#pw-form [name=password]'), 'second-pass-2');
    }
    await p.fill('#pw-form [name=again]', 'different-2');
    await p.click('.sheet-foot [type=submit]');
    await says('don’t match');
    assert.equal(await sheetOpen(), true);
    await p.fill('#pw-form [name=again]', 'second-pass-2');
    await p.click('.sheet-foot [type=submit]');
    await closesQuietly();
    assert.equal((await person.call('GET', 'sync?since=0')).status, 401, 'signed out everywhere');
    assert.equal((await person.call('POST', 'login', { username, password: PASS })).status, 401, 'the old password stops working');
    assert.equal((await person.call('POST', 'login', { username, password: 'second-pass-2' })).status, 200);
    noErrors();
  });

  // ---- accessibility of the editors and the question box ----
  const focused = () => p.run(() => {
    const a = document.activeElement;
    return a.dataset.act || a.name || a.id || a.tagName;
  });
  const focusGoesTo = (what, why) => until(async () => (await focused()) === what, `focus on ${what} ${why}`, 3000)
    .catch(async (err) => { throw new Error(`${err.message}; it is on ${await focused()}`); });
  async function accessible(selector) {
    const unnamed = (await p.controls()).filter((c) => !c.name).map((c) => c.role);
    assert.deepEqual(unnamed, [], 'every control and dialog has a name');
    assert.deepEqual(await p.lowContrast(selector), [], 'text has enough contrast');
    assert.deepEqual(await p.faintFields(selector), [], 'fields have a clear outline');
    assert.equal(await p.run((s) => {
      const el = document.querySelector(s);
      return el.scrollWidth > el.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1;
    }, selector), false, 'nothing is cut off sideways');
  }

  // 320 pixels wide is also what a laptop shows at 400% zoom.
  for (const [size, options] of [['laptop', {}], ['phone', { width: 390, height: 844, mobile: true }], ['narrow (400% zoom)', { width: 320, height: 640 }]]) {
    test(`names, contrast and dialog roles, ${size}`, async () => {
      const job = await makeJob({ status: 'scheduled', date: TODAY, service_id: services[0].id });
      const page = await browser.page(app.base, owner, options);
      use(page);
      await openJob(job);
      await accessible('dialog.sheet');
      await p.click('[data-act=note-edit]');
      assert.ok((await p.controls()).some((c) => c.role === 'textbox' && c.name === 'Job note'));
      await p.click('[data-act=note-cancel]');
      await p.click('.sheet-foot [data-act=edit-job]');
      await p.click('[data-act=price-open]');
      await accessible('dialog.sheet');
      const names = (await p.controls()).map((c) => c.name);
      for (const n of ['Description, line 1', 'Quantity, line 2', 'Price each in dollars, line 2', 'Remove line 2']) assert.ok(names.includes(n), n);
      await p.fill(TITLE, 'Half typed');
      await p.key('Escape');
      await asks();
      await accessible('dialog.confirm');
      const question = (await p.controls()).find((c) => c.role === 'alertdialog');
      assert.equal(question?.name, 'Discard your changes?');
      assert.match(question.description, /hasn’t been saved/);
      await answer('Discard');
      await openInvoice(false);
      await accessible('dialog.sheet');
      await p.click('.sheet-foot [data-act=pay]');
      await accessible('dialog.sheet');
      await p.click('[data-act=pay-cancel]');
      await p.click('.sheet-foot [data-act=edit]');
      await p.wait('the invoice editor', () => document.querySelector('dialog.sheet [name=notes]'));
      await accessible('dialog.sheet');
      await p.open('#/settings/company');
      await accessible('.inv-editor');
      await page.dispose();
    });
  }

  test('keyboard focus is never lost in the job editor, and never lands on Delete', async () => {
    const job = await makeJob();
    await openJob(job);
    await p.click('[data-act=note-edit]');
    await focusGoesTo('jf-note', 'when editing the note');
    await p.click('[data-act=note-cancel]');
    await focusGoesTo('note-edit', 'after cancelling the note');
    await p.click('.sheet-foot [data-act=edit-job]');
    await focusGoesTo('title', 'when editing');
    await p.click('[data-act=price-open]');
    await focusGoesTo('price-qty', 'in the price list');
    await p.click('[data-act=price-close]');
    await focusGoesTo('price-open', 'after closing the price list');
    await p.click('[data-act=remove-item]');
    await focusGoesTo('remove-item', 'on the line that moved up');
    await p.click('[data-act=remove-item]');
    await focusGoesTo('add-item', 'after removing the last line');
    p.failSaves = 'server';
    await p.click('[data-act=save-job]');
    await says('the server had a problem');
    await focusGoesTo('save-job', 'after a failed save, to try again');
    p.failSaves = '';
    await p.click('[data-act=cancel-edit]');
    await asks();
    await answer('Discard');
    await focusGoesTo('edit-job', 'after discarding');
    await p.click('.sheet-foot [data-act=edit-job]');
    await p.fill(TITLE, 'New title');
    await p.click('[data-act=save-job]');
    await p.wait('the saved job', () => document.querySelector('.sheet-foot [data-act=edit-job]'));
    await focusGoesTo('sheet-title', 'after saving');
    await p.key('Escape');
    await closesQuietly();
    await focusGoesTo('job', 'back on what opened the window');
    noErrors();
  });

  test('keyboard focus is never lost in the invoice editor', async () => {
    await openInvoice(false);
    await p.click('.sheet-foot [data-act=pay]');
    await focusGoesTo('how', 'when marking paid');
    await p.click('[data-act=pay-cancel]');
    await focusGoesTo('pay', 'after cancelling the payment');
    await p.click('.sheet-foot [data-act=edit]');
    await focusGoesTo('sheet-title', 'when editing');
    await p.click('[data-act=remove-item]');
    await focusGoesTo('add-item', 'after removing the last line');
    await p.click('.sheet-foot [data-act=cancel]');
    await asks();
    await answer('Discard');
    await focusGoesTo('edit', 'after discarding');
    noErrors();
  });

  test('Tab stays inside the job editor and always shows where it is', async () => {
    await editJob(await makeJob());
    const count = await p.run(() => document.querySelectorAll('dialog.sheet :is(button, input, select, textarea, a[href]):not(:disabled)').length);
    const reached = new Set();
    for (let i = 0; i < count + 12; i++) { // date and time fields take several stops each
      await p.key('Tab');
      const at = await p.run(() => {
        const a = document.activeElement;
        const s = getComputedStyle(a);
        const native = a.matches('input[type=date], input[type=time]'); // the browser marks its parts itself
        const all = [...document.querySelectorAll('dialog.sheet :is(button, input, select, textarea, a[href]):not(:disabled)')];
        return { inside: Boolean(a.closest('dialog.sheet')) || a === document.body, n: all.indexOf(a), ring: native || a === document.body || (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 1) || s.boxShadow !== 'none', what: a.outerHTML.slice(0, 80) };
      });
      assert.ok(at.inside, `Tab left the window: ${at.what}`);
      assert.ok(at.ring, `no visible focus on ${at.what}`);
      if (at.n >= 0) reached.add(at.n);
    }
    assert.equal(reached.size, count, 'every control can be reached with Tab');
  });

  // ---- crew and crew leads, on a phone ----
  for (const [role, username, uid] of [['crew', 'casey', ids.crew], ['crew lead', 'lee', ids.lead]]) {
    test(`${role} on a phone: notes, photos and status, and no office controls`, async () => {
      const me = apiClient(app.base);
      await me.signIn(username, PASS);
      const mine = await makeJob({ status: 'scheduled', date: TODAY, people: [uid] });
      const other = await makeJob({ status: 'scheduled', date: TODAY, people: [ids.mate] });
      const page = await browser.page(app.base, me, { width: 390, height: 844, mobile: true });
      use(page);
      await p.open('#/');
      assert.equal(await p.has(`.job-card[data-key="${mine.job}"]`), true, 'sees their own job');
      assert.equal(await p.has(`[data-id="${other.job}"]`), role === 'crew lead', 'only a crew lead sees other people’s jobs');
      assert.equal(await p.has('[data-act=new-job]'), false);

      await p.click(`[data-act=job-note][data-id="${mine.job}"]`);
      await p.wait('the note', () => document.querySelector('#jf-note'));
      await p.key('Escape');
      await closesQuietly();
      await p.click(`[data-act=job-note][data-id="${mine.job}"]`);
      await p.wait('the note', () => document.querySelector('#jf-note'));
      assert.equal(await p.has('[data-act=edit-job]'), false, 'no Edit');
      assert.equal(await p.run(() => /\$\d/.test(document.querySelector('dialog.sheet').textContent)), false, 'no prices');
      await p.fill(NOTE, 'Half typed note');
      await p.upload('dialog.sheet input[type=file]', photo);
      await says('Photo added.');
      await noteSurvives();
      await p.click('dialog.sheet [data-act=start]');
      await says('Job started.');
      await noteSurvives();
      for (const close of ['the X', 'the Back button']) {
        await CLOSE[close]();
        await asks();
        await answer('Keep editing');
        assert.equal(await value(NOTE), 'Half typed note');
      }
      p.failSaves = 'offline';
      await p.click('[data-act=note-save]');
      await says('No connection');
      assert.equal(await value(NOTE), 'Half typed note');
      p.failSaves = '';
      await p.click('[data-act=note-save]');
      await says('Note saved.');
      await p.click('dialog.sheet [data-act=finish]');
      await says('Marked done.');
      await p.back();
      await closesQuietly();
      const row = await mine.row();
      assert.deepEqual([row.notes, row.status], ['Half typed note', 'done']);
      noErrors();
      await page.dispose();
    });
  }

  // ---- supervisor ----
  for (const [size, options] of [['laptop', {}], ['phone', { width: 390, height: 844, mobile: true }]]) {
    test(`supervisor on a ${size}: runs the office, but not the owner’s settings`, async () => {
      const me = apiClient(app.base);
      await me.signIn('sam', PASS);
      const page = await browser.page(app.base, me, options);
      use(page);
      const job = await makeJob();

      // edits and prices a job, with the same protection as the owner
      await editJob(job);
      await p.fill(TITLE, 'Priced by Sam');
      await p.key('Escape');
      await asks();
      await answer('Keep editing');
      await p.click('[data-act=price-open]');
      await p.choose('[data-change=price-pick]', ids.price);
      await p.fill('#price-qty', '20');
      await p.click('[data-act=price-add]');
      await p.click('[data-act=save-job]');
      await p.wait('the saved job', () => document.querySelector('.sheet-foot [data-act=edit-job]'));
      const row = await job.row();
      assert.equal(row.title, 'Priced by Sam');
      assert.deepEqual(row.items.at(-1), { d: 'EAB injection — 20 in', q: 20, p: 900 });
      await p.key('Escape');
      await closesQuietly();

      // makes and edits an invoice
      await owner.save({ t: 'jobs', id: job.job, set: { status: 'done', done: TODAY } });
      await openJob(job);
      await p.click('dialog.sheet [data-act=create-invoice]');
      await p.wait('the invoice', () => /^Invoice/.test(document.querySelector('dialog.sheet h2')?.textContent) && document.querySelector('.sheet-foot [data-act=edit]'));
      await p.click('.sheet-foot [data-act=edit]');
      await p.fill('dialog.sheet [name=notes]', 'Half typed');
      await p.click(X);
      await asks();
      await answer('Discard');
      const inv = (await owner.rows('invoices')).find((i) => i.job_id === job.job);
      assert.equal(inv.notes, '');
      assert.equal(inv.total, row.total);

      // reads prices but can't change them; no owner-only settings
      await p.open('#/settings/prices');
      assert.equal(await p.run(() => document.querySelector('.price-book').textContent.includes('EAB injection')), true);
      for (const s of ['[data-act=add-price]', '[data-act=edit-price]', '.set-nav a[href="#/settings/company"]', '.set-nav a[href="#/settings/services"]', '.set-nav a[href="#/settings/data"]']) assert.equal(await p.has(s), false, `no ${s}`);
      for (const tab of ['company', 'services', 'data']) {
        await p.open(`#/settings/${tab}`);
        assert.equal(await p.has('.inv-editor, [data-act=add-service], [data-act=backup]'), false, `${tab} stays closed when opened by its address`);
      }
      assert.equal((await me.call('POST', 'save', { ops: [{ t: 'prices', id: ids.price, set: { price: 1 } }] })).status, 403);
      assert.equal((await me.call('POST', 'save', { ops: [{ t: 'settings', set: { company: 'Mine' } }] })).status, 403);

      // may set passwords for crew and crew leads only
      await p.open('#/settings/team');
      assert.equal(await p.has(`[data-act=edit-user][data-id="${ids.crew}"]`), true);
      assert.equal(await p.has(`[data-act=edit-user][data-id="${ids.lead}"]`), true);
      assert.equal(await p.run(() => [...document.querySelectorAll('.team-list [data-act=edit-user]')].some((b) => /Olive Owner|Sam Supervisor/.test(b.textContent))), false, 'not the owner or themselves');
      for (const s of ['[data-act=add-crew]', '[data-act=edit-crew]', '[name=start_password]']) assert.equal(await p.has(s), false, `no ${s}`);
      const person = { id: id('u'), username: id('sp') };
      await owner.save({ t: 'users', id: person.id, new: true, set: { username: person.username, name: 'Reset Me', role: 'crew' }, password: PASS });
      await p.open('#/settings/team');
      await p.click(`[data-act=edit-user][data-id="${person.id}"]`);
      await p.fill('#pw-form [name=password]', 'from-supervisor-3');
      await p.key('Escape');
      await asks();
      await answer('Keep editing');
      await p.fill('#pw-form [name=again]', 'from-supervisor-3');
      await p.click('.sheet-foot [type=submit]');
      await closesQuietly();
      assert.equal((await apiClient(app.base).call('POST', 'login', { username: person.username, password: 'from-supervisor-3' })).status, 200);
      noErrors();
      await page.dispose();
    });
  }

  // ---- accounts ----
  for (const [size, options] of [['laptop', {}], ['phone', { width: 390, height: 844, mobile: true }]]) {
    test(`a supervisor adds a crew member, who must choose a password at the first sign-in, ${size}`, async () => {
      await owner.save({ t: 'settings', set: { start_password: 'starting-pass-1' } });
      const me = apiClient(app.base);
      await me.signIn('sam', PASS);
      const office = await browser.page(app.base, me, options);
      use(office);
      const username = id('newbie');
      await p.open('#/settings/team');
      await p.click('[data-act=add-user]');
      await p.wait('the form', () => document.querySelector('dialog.sheet [name=username]'));
      assert.deepEqual(await p.run(() => [...document.querySelectorAll('dialog.sheet [name=role] option')].map((o) => o.value)), ['crew', 'lead']);
      assert.equal(await value('dialog.sheet [name=password]'), 'starting-pass-1', 'the starting password is filled in');
      await p.fill('dialog.sheet [name=name]', 'Newbie Nine');
      await p.fill('dialog.sheet [name=username]', username);
      await p.click('.sheet-foot [data-act=save]');
      await closesQuietly();
      assert.match(await p.run(() => document.querySelector('.team-list').innerText), /Newbie Nine[^]*Not used yet/);
      noErrors();
      await office.dispose();

      const page = await browser.page(app.base, null, options);
      use(page);
      await p.send('Page.navigate', { url: `${app.base}/` });
      const signIn = async (password) => {
        await p.wait('the sign-in screen', () => document.querySelector('.auth-card [name=username]:not([hidden])') && document.querySelector('.auth-company')?.naturalWidth > 0);
        await p.fill('[name=username]', username);
        await p.fill('[name=password]', password);
        await p.click('[type=submit]');
      };
      await signIn('starting-pass-1');
      const choosing = () => p.wait('the password step', () => /Choose your own password/.test(document.querySelector('h1')?.textContent));
      await choosing();
      await accessible('.auth');
      // nothing else opens: not by address, not by reloading
      await p.send('Page.navigate', { url: `${app.base}/?again#/clients` });
      await choosing();
      assert.equal(await p.has('.toolbar'), false);
      for (const [first, second, message] of [['short', 'short', '8 or more'], ['my own words 7', 'my own words 8', 'don’t match'], ['starting-pass-1', 'starting-pass-1', 'different from the one'], ['Test Tree Co', 'Test Tree Co', 'too easy to guess']]) {
        await p.fill('.auth-card [name=password]', first);
        await p.fill('.auth-card [name=again]', second);
        await p.click('[type=submit]');
        await says(message);
      }
      await p.fill('.auth-card [name=password]', 'my own words 7');
      await p.fill('.auth-card [name=again]', 'my own words 7');
      await p.key('Enter');
      await p.wait('the app', () => document.querySelector('.toolbar nav') && document.querySelector('#view > *'));
      assert.equal(await p.run(() => document.querySelector('.brand-plate img').naturalWidth > 0), true, 'the logo shows');
      noErrors();
      const again = apiClient(app.base);
      assert.equal((await again.call('POST', 'login', { username, password: 'starting-pass-1' })).status, 401);
      assert.equal((await again.call('POST', 'login', { username, password: 'my own words 7' })).data.me.mustChange, false);
      await page.dispose();
      await owner.save({ t: 'settings', set: { start_password: '' } });
    });
  }

  // ---- the shop: the company address, where jobs start ----
  test('the shop’s address is found on the map, can be moved by hand, and crews start their day there', async () => {
    const saveAddress = async (address) => {
      await p.open('#/settings/company');
      await p.fill('[name=address]', address);
      await p.click('.inv-save [type=submit]');
    };
    const spot = async () => { const s = (await owner.ok('GET', 'sync?since=0')).data.settings; return [s.address, s.shop_lat, s.shop_lng]; };
    await saveAddress('9 Nowhere Road');
    await says('wasn’t found on the map');
    assert.deepEqual(await spot(), ['9 Nowhere Road', null, null]);
    p.geo = { lat: '43.6', lon: '-96.7' };
    await saveAddress('1 Shop Road, Testville');
    await says('Invoice wording saved');
    assert.deepEqual(await spot(), ['1 Shop Road, Testville', 43.6, -96.7]);

    // by hand
    await p.click('[data-act=shop-spot]');
    await p.wait('the map', () => document.querySelector('#pick-map.mm'));
    await p.run(() => document.querySelector('#pick-map').focus());
    await p.key('ArrowUp');
    await p.key('Enter');
    await p.click('[data-act=save-spot]');
    await closesQuietly();
    const [, lat, lng] = await spot();
    assert.ok(lat > 43.6 && lat < 43.61 && Math.abs(lng + 96.7) < 1e-4, 'moved a little north');
    p.geo = null; // saving other wording must not look the address up again
    await p.fill('[name=phone]', '(605) 555-0177');
    await p.click('.inv-save [type=submit]');
    await says('Invoice wording saved');
    assert.deepEqual(await spot(), ['1 Shop Road, Testville', lat, lng], 'the spot set by hand stays');
    await p.open('#/map');
    await p.click('[data-act=to-shop]');
    noErrors();

    // a crew member's day
    await owner.save({ t: 'settings', set: { shop_lat: 43.6, shop_lng: -96.7 } });
    const me = apiClient(app.base);
    const uid = id('u');
    const username = id('walk');
    await owner.save({ t: 'users', id: uid, new: true, set: { username, name: 'Walker', role: 'crew' }, password: PASS });
    await me.signIn(username, PASS);
    const job = (time, place) => makeJob({ status: 'scheduled', date: TODAY, time, people: [uid] }, place);
    await job('08:00', { lat: 43.6 + 5 / 69.09, lng: -96.7 });
    await job('10:00', { lat: 43.6 + 7 / 69.09, lng: -96.7 });
    const page = await browser.page(app.base, me, { width: 390, height: 844, mobile: true });
    use(page);
    await p.open('#/');
    assert.deepEqual(await p.run(() => [...document.querySelectorAll('.leg')].map((l) => l.textContent.trim())), ['About 5.0 mi from the shop', 'About 2.0 mi from the job above']);
    assert.match(await p.run(() => document.querySelector('.shop-row').innerText), /Meet at the shop\s+1 Shop Road, Testville/);
    assert.match(await p.run(() => decodeURIComponent(document.querySelector('.shop-row a').href)), /destination=1 Shop Road, Testville/);
    await accessible('.shop-row');
    noErrors();
    await page.dispose();
    await owner.save({ t: 'settings', set: { address: '', shop_lat: null, shop_lng: null } });
  });

  // ---- print all data ----
  test('Print all data has every record and total, and no passwords', async () => {
    const job = await makeJob({ notes: 'Printed <b>note</b>' });
    await owner.save(
      { t: 'settings', set: { start_password: 'never-print-me-1' } },
      { t: 'invoices', id: id('i'), new: true, set: { job_id: job.job, client_id: job.client, issued: TODAY, items: [{ d: 'Printed line', q: 2.5, p: 4510 }], tax: 6.2 } },
      { t: 'expenses', id: id('e'), new: true, set: { date: TODAY, category: 'Printed fuel', amount: 4321 } },
      { t: 'times', id: id('t'), new: true, set: { user_id: ids.crew, start: Date.now() - 7200000, end: Date.now() - 3600000, note: 'Printed shift' } },
    );
    const all = (await owner.ok('GET', 'sync?since=0')).data;
    await p.open('#/settings/data');
    await p.run(() => { window.print = () => { window.printed = { text: document.querySelector('#print').innerText, rows: [...document.querySelectorAll('#print section')].map((s) => [s.querySelector('h2').textContent, s.querySelectorAll('table:first-of-type tbody tr').length]) }; window.dispatchEvent(new Event('afterprint')); }; });
    await p.click('[data-act=print-all]');
    const printed = await p.wait('the printout', () => window.printed);
    const rows = Object.fromEntries(printed.rows.map(([h, n]) => [h.replace(/ \(.*/, ''), n]));
    assert.deepEqual([rows.Clients, rows['Jobs and estimates'], rows.Invoices, rows.Hours, rows['Price list']], [all.clients.length, all.jobs.length, all.invoices.length, all.times.length, all.prices.length]);
    for (const c of all.clients) assert.ok(printed.text.includes(c.name), c.name);
    for (const part of ['Test Tree Co', 'Printed <b>note</b>', 'Printed line · 2.5 × $45.10 = $112.75', '$119.74', 'Printed fuel', '$43.21', 'Printed shift', 'EAB injection', 'casey', 'Crew A']) assert.ok(printed.text.includes(part), part);
    assert.ok(!printed.text.includes('never-print-me-1') && !/pbkdf2/.test(printed.text));
    assert.equal(await p.run(() => document.querySelector('#print').innerHTML), '', 'cleared afterwards');
    // choosing parts
    await p.run(() => { window.printed = null; document.querySelectorAll('.print-parts input:checked').forEach((c) => { if (c.value !== 'clients') c.click(); }); });
    await p.click('[data-act=print-all]');
    assert.deepEqual((await p.wait('the printout', () => window.printed)).rows.map(([h]) => h.replace(/ \(.*/, '')), ['Clients']);
    await owner.save({ t: 'settings', set: { start_password: '' } });
    noErrors();
  });

  for (const [size, options] of [['laptop', {}], ['phone', { width: 390, height: 844, mobile: true }]]) {
    test(`fields have a clear outline on every screen, ${size}`, async () => {
      const page = await browser.page(app.base, owner, options);
      use(page);
      for (const hash of ['#/', '#/clients', '#/map', '#/schedule', '#/stats', '#/stats?tab=hours', '#/settings/account', '#/settings/company', '#/settings/prices', '#/settings/team']) {
        await p.open(hash);
        if (hash === '#/clients' && !(await p.has('.tool-row select'))) await p.click('.filter-toggle');
        assert.deepEqual(await p.faintFields('#view'), [], hash);
        assert.deepEqual(p.errors, [], hash);
      }
      await page.dispose();
    });
  }

  nodeTest('nothing left the test copy except the made-up map services', () => {
    const hosts = new Set(pages.owner.outside);
    for (const h of hosts) assert.match(h, /^(nominatim\.openstreetmap\.org|tile\.openstreetmap\.org|server\.arcgisonline\.com)$/);
  });
});
