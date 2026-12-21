// Two people working on the same record: nobody's change is overwritten without a word.
// Changes to different things are both kept; for the same thing the person saving is asked.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { apiClient, findBrowser, startApp, startBrowser, until } from './browser.mjs';

const skip = typeof WebSocket !== 'function' ? 'needs Node 22 or newer'
  : !findBrowser() ? 'no Chrome, Brave, Edge or Chromium found (set BROWSER=/path)' : false;
const PASS = 'test-only-pass-1';
const id = (p) => p + Math.random().toString(36).slice(2, 10);

describe('two people, one record', { skip, timeout: 240000 }, () => {
  let app; let browser; let owner; let casey; let office; let crew;
  before(async () => {
    const all = await Promise.allSettled([startApp().then((x) => { app = x; }), startBrowser().then((x) => { browser = x; })]);
    for (const { reason } of all) if (reason) throw reason;
    owner = apiClient(app.base);
    await owner.ok('POST', 'setup', { company: 'Test Tree Co', name: 'Olive Owner', username: 'owner', password: PASS });
    await owner.save({ t: 'users', id: 'ucasey', new: true, set: { username: 'casey', name: 'Casey Crew', role: 'crew' }, password: PASS });
    casey = apiClient(app.base);
    await casey.signIn('casey', PASS);
    office = await browser.page(app.base, owner);
    crew = await browser.page(app.base, casey, { width: 390, height: 844, mobile: true });
    office.stay = false;
    crew.stay = false;
  });
  after(async () => {
    await browser?.close();
    await app?.close();
  });

  async function record() {
    const r = { client: id('c'), place: id('p'), job: id('j'), invoice: id('i') };
    await owner.save(
      { t: 'clients', id: r.client, new: true, set: { name: `Client ${r.client}`, phone: '605-555-0100', notes: 'Old note' } },
      { t: 'places', id: r.place, new: true, set: { client_id: r.client, address: '1 Test St', city: 'Testville', notes: 'Gate 1' } },
      { t: 'jobs', id: r.job, new: true, set: { client_id: r.client, place_id: r.place, title: 'Prune', notes: 'Bring the lift', status: 'scheduled', date: '2026-05-01', people: ['ucasey'] } },
      { t: 'invoices', id: r.invoice, new: true, set: { client_id: r.client, issued: '2026-05-01', items: [{ d: 'Oak', q: 1, p: 10000 }], tax: 6.2, notes: 'Thanks' } },
    );
    return r;
  }
  const question = (p) => p.wait('the question', () => document.querySelector('dialog.confirm[open]')?.innerText);
  const answer = (p, value) => p.click(`dialog.confirm button[value=${value}]`);
  const saved = (t, rowId, col, value) => until(async () => (await owner.row(t, rowId))[col] === value, `${col} to be “${value}”`);
  const editClient = async (r) => {
    await office.open(`#/clients/${r.client}`);
    await office.click('[data-act=edit-client]');
    await office.wait('the form', () => Boolean(document.querySelector('dialog.sheet[open] [name=email]')));
  };

  test('a crew note doesn’t wipe out what the office wrote meanwhile', async () => {
    const r = await record();
    await crew.open(`#/clients/${r.client}`);
    await crew.click(`[data-act=job][data-id="${r.job}"]`);
    await crew.click('[data-act=note-edit]');
    await crew.fill('#jf-note', 'Bring the lift. Dog in yard.');
    await owner.save({ t: 'jobs', id: r.job, set: { notes: 'Bring the lift. GAS LINE on the left!' } });
    await crew.click('[data-act=note-save]');
    const asked = await question(crew);
    assert.match(asked, /notes/);
    assert.match(asked, /GAS LINE on the left!/, 'shows what the other person wrote');
    await answer(crew, 'no');
    assert.equal((await owner.row('jobs', r.job)).notes, 'Bring the lift. GAS LINE on the left!');
    assert.equal(await crew.run(() => document.querySelector('#jf-note').value), 'Bring the lift. Dog in yard.', 'the draft is still there');
    await crew.click('[data-act=note-save]');
    await question(crew);
    await answer(crew, 'yes');
    await saved('jobs', r.job, 'notes', 'Bring the lift. Dog in yard.');
    assert.deepEqual(crew.errors, []);
  });

  test('changes to different parts of a client are both kept, without a question', async () => {
    const r = await record();
    await editClient(r);
    await office.fill('dialog.sheet [name=email]', 'ann@example.com');
    await owner.save({ t: 'clients', id: r.client, set: { phone: '605-555-0199', notes: 'Call first' } }, { t: 'places', id: r.place, set: { notes: 'Gate 2' } });
    await office.click('.sheet-foot [data-act=save]');
    await saved('clients', r.client, 'email', 'ann@example.com');
    const c = await owner.row('clients', r.client);
    assert.deepEqual([c.phone, c.notes, (await owner.row('places', r.place)).notes], ['605-555-0199', 'Call first', 'Gate 2']);
  });

  test('the same detail of a client changed twice asks first', async () => {
    const r = await record();
    await editClient(r);
    await office.fill('dialog.sheet [name=phone]', '605-555-0111');
    await owner.save({ t: 'clients', id: r.client, set: { phone: '605-555-0199' } });
    await office.click('.sheet-foot [data-act=save]');
    assert.match(await question(office), /phone[\s\S]*605-555-0199/);
    await answer(office, 'yes');
    await saved('clients', r.client, 'phone', '605-555-0111');
    await office.wait('the form to close', () => !document.querySelector('dialog.sheet[open]') && !history.state?.sheet);
  });

  test('an invoice keeps the other person’s message and asks about the same lines', async () => {
    const r = await record();
    await office.open(`#/clients/${r.client}`);
    await office.click(`[data-act=open-invoice][data-id="${r.invoice}"]`);
    await office.click('.sheet-foot [data-act=edit]');
    await office.fill('#inv-d-0', 'Oak, two stems');
    await owner.save({ t: 'invoices', id: r.invoice, set: { notes: 'Thanks, see you in spring' } });
    await office.click('.sheet-foot [data-act=save]');
    await until(async () => (await owner.row('invoices', r.invoice)).items[0].d === 'Oak, two stems', 'the line');
    assert.equal((await owner.row('invoices', r.invoice)).notes, 'Thanks, see you in spring');
    await office.click('.sheet-foot [data-act=edit]');
    await office.fill('#inv-d-0', 'Oak, three stems');
    await owner.save({ t: 'invoices', id: r.invoice, set: { items: [{ d: 'Oak', q: 1, p: 99900 }] } });
    await office.click('.sheet-foot [data-act=save]');
    assert.match(await question(office), /lines/);
    await answer(office, 'no');
    assert.equal((await owner.row('invoices', r.invoice)).total, 106094, 'their amount stands');
    assert.deepEqual(office.errors, []);
  });

  test('a job title changed twice asks; a retry after a lost answer doesn’t', async () => {
    const r = await record();
    await office.open(`#/clients/${r.client}`);
    await office.click(`[data-act=job][data-id="${r.job}"]`);
    await office.click('.sheet-foot [data-act=edit-job]');
    await office.fill('#jf-title', 'Prune oak');
    await owner.save({ t: 'jobs', id: r.job, set: { title: 'Prune the elm', status: 'in_progress' } });
    await office.click('[data-act=save-job]');
    assert.match(await question(office), /title[\s\S]*Prune the elm/);
    office.failSaves = 'lost';
    await answer(office, 'yes');
    await saved('jobs', r.job, 'title', 'Prune oak');
    await office.wait('the connection message', () => /No connection/.test(document.body.innerText));
    office.failSaves = '';
    await office.click('[data-act=save-job]');
    await office.wait('the job view', () => Boolean(document.querySelector('.sheet-foot [data-act=edit-job]')));
    assert.equal(await office.has('dialog.confirm[open]'), false);
    assert.equal((await owner.row('jobs', r.job)).status, 'in_progress');
  });

  test('fixing a running shift keeps the clock-out made meanwhile', async () => {
    const shift = id('t');
    const start = Date.now() - 3 * 36e5;
    const end = Date.now();
    await owner.save({ t: 'times', id: shift, new: true, set: { user_id: 'ucasey', start } });
    await office.open('#/stats?tab=hours');
    await office.click(`[data-act=edit-time][data-id="${shift}"]`);
    await office.fill('dialog.sheet [name=note]', 'Loaded the chipper first');
    await owner.save({ t: 'times', id: shift, set: { end } });
    await office.click('.sheet-foot [data-act=save]');
    await saved('times', shift, 'note', 'Loaded the chipper first');
    const row = await owner.row('times', shift);
    assert.deepEqual([row.start, row.end], [start, end], 'to the second, and still clocked out');
    assert.deepEqual(office.errors, []);
  });

  test('invoice wording saved here doesn’t put back a tax rate changed elsewhere', async () => {
    const setting = async (k) => (await owner.ok('GET', 'export')).data.settings[k];
    await owner.save({ t: 'settings', set: { tax: 6.2, pay_note: 'Checks please' } });
    await office.open('#/settings/company');
    await office.fill('.inv-form [name=invoice_note]', 'Thank you!');
    await owner.save({ t: 'settings', set: { tax: 6.5, pay_note: 'Checks or card' } });
    await office.click('.inv-save [type=submit]');
    await until(async () => String(await setting('invoice_note')).includes('Thank you!'), 'the message');
    assert.match(String(await setting('tax')), /^"?6\.5"?$/);
    assert.match(String(await setting('pay_note')), /Checks or card/);
    await office.wait('saved', () => /All changes saved/.test(document.querySelector('.inv-save')?.innerText || ''));
    await office.fill('.inv-form [name=pay_note]', 'Cash only');
    await owner.save({ t: 'settings', set: { pay_note: 'Card only' } });
    await office.click('.inv-save [type=submit]');
    assert.match(await question(office), /Card only/);
    await answer(office, 'no');
    assert.match(String(await setting('pay_note')), /Card only/);
    assert.equal(await office.run(() => document.querySelector('.inv-form [name=pay_note]').value), 'Cash only', 'the draft is still there');
    await office.click('[data-act=inv-reset]');
  });

  test('a price and a teammate: only what was changed is sent', async () => {
    const price = id('r');
    await owner.save({ t: 'prices', id: price, new: true, set: { name: 'Stump', unit: 'inch', price: 500, min: 10000 } });
    await office.open('#/settings/prices');
    await office.click(`[data-act=edit-price][data-id="${price}"]`);
    await office.fill('dialog.sheet [name=name]', 'Stump grinding');
    await owner.save({ t: 'prices', id: price, set: { price: 650 } });
    await office.click('.sheet-foot [data-act=save]');
    await saved('prices', price, 'name', 'Stump grinding');
    assert.equal((await owner.row('prices', price)).price, 650);
    await owner.save({ t: 'users', id: 'uremy', new: true, set: { username: 'remy', name: 'Remy Crew', role: 'crew' }, password: PASS });
    await office.open('#/settings/team');
    await office.click('[data-act=edit-user][data-id=uremy]');
    await office.fill('dialog.sheet [name=phone]', '605-555-0142');
    await owner.save({ t: 'users', id: 'uremy', set: { role: 'lead' } });
    await office.click('.sheet-foot [data-act=save]');
    await saved('users', 'uremy', 'phone', '605-555-0142');
    assert.equal((await owner.row('users', 'uremy')).role, 'lead', 'the new role stays');
  });

  test('faint text and headings found in the audit stay fixed', async () => {
    await office.open('#/schedule?view=month');
    await office.wait('the month', () => document.querySelector('.mday.is-out .mday-num'));
    assert.deepEqual(await office.lowContrast('.mday.is-out .mday-num'), []);
    assert.deepEqual(await office.lowContrast('#view'), []);
    await office.open('#/settings/team');
    await office.run(() => document.querySelectorAll('#view details').forEach((d) => { d.open = true; }));
    assert.equal(await office.run(() => Boolean(document.querySelector('.roles-table .no'))), true);
    assert.deepEqual(await office.lowContrast('.roles-table'), []);
    await office.open('#/settings/company');
    assert.equal(await office.run(() => [...document.querySelectorAll('h1')].filter((h) => h.getAttribute('aria-level') !== '2').length), 1);
  });

  test('“Start” on a job the office canceled meanwhile asks first', async () => {
    const r = await record();
    await crew.open(`#/clients/${r.client}`);
    await crew.click(`[data-act=job][data-id="${r.job}"]`);
    await crew.wait('Start', () => document.querySelector('dialog.sheet [data-act=start]'));
    await owner.save({ t: 'jobs', id: r.job, set: { status: 'canceled' } });
    await crew.click('dialog.sheet [data-act=start]');
    assert.match(await question(crew), /stage[\s\S]*Canceled/);
    await answer(crew, 'no');
    assert.equal((await owner.row('jobs', r.job)).status, 'canceled');
    await crew.wait('the real stage', () => /Canceled/.test(document.querySelector('dialog.sheet').innerText));
    assert.deepEqual(crew.errors, []);
  });

  test('a new job sent again after a lost answer keeps what a colleague added meanwhile', async () => {
    const r = await record();
    const title = `Grind ${r.job}`;
    const mine = async () => (await owner.rows('jobs')).filter((j) => j.title.startsWith(title));
    await office.open(`#/clients/${r.client}`);
    await office.click('.rec-actions [data-act=new-job]');
    await office.fill('#jf-title', title);
    office.failSaves = 'lost';
    await office.click('[data-act=save-job]');
    await office.wait('the connection message', () => /No connection/.test(document.body.innerText));
    // Correcting your own typing before trying again is fine.
    await office.fill('#jf-title', `${title} today`);
    await office.click('[data-act=save-job]');
    await until(async () => (await mine()).length === 1, 'one job');
    office.failSaves = '';
    const [job] = await mine();
    await owner.save({ t: 'jobs', id: job.id, set: { notes: 'Gate code 12' } });
    await office.fill('#jf-title', `${title} now`);
    await office.click('[data-act=save-job]');
    await office.wait('the job view', () => Boolean(document.querySelector('.sheet-foot [data-act=edit-job]')) || /already added/.test(document.body.innerText));
    const after = await mine();
    assert.deepEqual([after.length, after[0].notes], [1, 'Gate code 12']);
  });
});
