// The money path, through the real screens: client → job → estimate → done → invoice → paid.
// Checks that details and amounts carry through, and that lost connections, retries, double
// taps and two people working at once never lose a draft or duplicate a record.
// Runs with `npm run test:ui`; see tests/browser.mjs for how it stays away from your data.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { apiClient, findBrowser, startApp, startBrowser, until } from './browser.mjs';

const skip = typeof WebSocket !== 'function' ? 'needs Node 22 or newer'
  : !findBrowser() ? 'no Chrome, Brave, Edge or Chromium found (set BROWSER=/path)' : false;
const PASS = 'test-only-pass-1';
const id = (p) => p + Math.random().toString(36).slice(2, 10);
const pad = (n) => String(n).padStart(2, '0');
const day = (add = 0) => { const d = new Date(); d.setDate(d.getDate() + add); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const SIZES = { laptop: {}, phone: { width: 390, height: 844, mobile: true } };

describe('client to paid invoice', { skip, timeout: 600000 }, () => {
  let app;
  let browser;
  let owner;
  let boss; // a supervisor on another device
  let services;
  const casey = id('u');

  before(async () => {
    app = await startApp();
    owner = apiClient(app.base);
    await owner.ok('POST', 'setup', { company: 'Test Tree Co', name: 'Olive Owner', username: 'owner', password: PASS });
    services = await owner.rows('services');
    await owner.save({ t: 'users', id: casey, new: true, set: { username: 'casey', name: 'Casey Crew', role: 'crew' }, password: PASS });
    await owner.save({ t: 'users', id: id('u'), new: true, set: { username: 'sam', name: 'Sam Supervisor', role: 'supervisor' }, password: PASS });
    await owner.save(
      { t: 'settings', set: { address: '1 Yard Road, Testville', phone: '(605) 555-0100', tax: 6.2, due_days: 15, estimate_days: 45, invoice_note: 'Thanks from the test crew.', pay_note: 'Checks to Test Tree Co' } },
      { t: 'prices', id: id('pr'), new: true, set: { name: 'EAB injection', unit: 'inch', price: 900, min: 15000 } },
    );
    boss = apiClient(app.base);
    await boss.signIn('sam', PASS);
    browser = await startBrowser();
  });
  after(async () => {
    await browser?.close();
    await app?.close();
  });

  // ---- steps ----
  const newPage = async (client = owner, size = 'laptop') => {
    const p = await browser.page(app.base, client, SIZES[size]);
    p.stay = false;
    return p;
  };
  const text = (p, s) => p.run((sel) => document.querySelector(sel)?.innerText.replace(/\s+/g, ' ').trim() || '', s);
  const heading = (p, t) => p.wait(`the “${t}” window`, (w) => document.querySelector('dialog.sheet[open] h2')?.textContent.startsWith(w), t);
  const says = (p, t) => p.wait(`“${t}”`, (w) => [...document.querySelectorAll('.toast, .form-error')].some((e) => e.textContent.includes(w)), t);
  const action = (p, act) => p.click(`dialog.sheet .next [data-act=${act}]`);
  const fine = (p) => assert.deepEqual(p.errors, [], 'no errors in the page');
  async function closed(p) {
    await p.wait('the window to close', () => !document.querySelector('dialog.sheet[open]') && !history.state?.sheet);
  }
  // A finished job, ready to invoice: 1 × $500.00 + 2 × $125.50 = $751.00, 6.2% tax $46.56, total $797.56.
  async function doneJob() {
    const made = { client: id('c'), job: id('j'), name: `Client ${id('n')}` };
    await owner.save(
      { t: 'clients', id: made.client, new: true, set: { name: made.name } },
      { t: 'jobs', id: made.job, new: true, set: { client_id: made.client, title: 'Remove ash', status: 'done', done: day(), items: [{ d: 'Remove ash', q: 1, p: 50000 }, { d: 'Stump', q: 2, p: 12550 }], tax: 6.2 } },
    );
    made.invoices = async () => (await owner.rows('invoices')).filter((i) => i.job_id === made.job);
    return made;
  }
  async function openJob(p, job) {
    await p.open(`#/clients/${job.client}`);
    await p.click(`[data-act=job][data-id="${job.job}"]`);
    await heading(p, 'Remove ash');
  }
  // One invoice for the job, with the job's amounts, showing on screen.
  async function oneInvoice(p, job) {
    await heading(p, 'Invoice');
    await p.wait('the invoice', () => document.querySelector('dialog.sheet .doc'));
    const list = await job.invoices();
    assert.equal(list.length, 1, 'exactly one invoice');
    assert.equal(list[0].total, 79756);
    assert.deepEqual(list[0].items, [{ d: 'Remove ash', q: 1, p: 50000 }, { d: 'Stump', q: 2, p: 12550 }]);
    assert.match(await text(p, 'dialog.sheet .doc-items .total'), /\$797\.56/);
    assert.match(await text(p, 'dialog.sheet .doc-title'), new RegExp(`#${list[0].no}\\b`));
    fine(p);
    return list[0];
  }

  // ---- the whole path ----
  for (const size of Object.keys(SIZES)) {
    test(`everything carries through from a new client to a paid invoice, ${size}`, async () => {
      const p = await newPage(owner, size);
      const name = `Ada ${id('n')}`;
      p.geo = { lat: '43.5', lon: '-96.7' };

      // client
      await p.open('#/clients');
      await p.click('[data-act=new-client]');
      await p.fill('dialog.sheet [name=name]', name);
      await p.fill('dialog.sheet [name=phone]', '(605) 555-0123');
      await p.fill('dialog.sheet [name=email]', 'ada@example.com');
      await p.fill('dialog.sheet [name=address]', '100 Test Street');
      await p.fill('dialog.sheet [name=city]', 'Testville');
      await p.fill('dialog.sheet [name=state]', 'SD');
      await p.fill('dialog.sheet [name=zip]', '57000');
      await p.click('.sheet-foot [data-act=save]');
      await p.wait('the client page', (n) => document.querySelector('.rec-head h2')?.textContent === n, name);
      await p.wait('the browser to settle', () => !history.state?.sheet);
      const client = (await owner.rows('clients')).filter((c) => c.name === name);
      assert.equal(client.length, 1);

      // job with four kinds of line: per inch, minimum charge, part quantity, discount
      await p.click('.rec-actions [data-act=new-job]');
      await heading(p, 'New job');
      assert.equal(await text(p, '.picked b'), name, 'the client is filled in');
      await p.click('[data-act=pick-service]', 'EAB');
      await p.fill('#jf-title', 'Treat two ash trees');
      await p.fill('dialog.sheet [name=notes]', 'Gate code 4321');
      for (const inches of ['22', '10']) {
        await p.click('[data-act=price-open]');
        await p.fill('#price-qty', inches);
        await p.click('[data-act=price-add]');
      }
      for (const [i, d, q, price] of [[2, 'Haul brush', '2.5', '45.10'], [3, 'Returning client discount', '1', '-25']]) {
        await p.click('[data-act=add-item]');
        await p.fill(`#item-d-${i}`, d);
        await p.fill(`[data-k=q][data-i="${i}"]`, q);
        await p.fill(`[data-k=p][data-i="${i}"]`, price);
      }
      // 22 × 9.00 = 198.00; 10 × 9.00 is under the 150.00 minimum; 2.5 × 45.10 = 112.75; −25.00
      // subtotal 435.75; 6.2% tax 27.0165 → 27.02; total 462.77
      const items = [
        { d: 'EAB injection — 22 in', q: 22, p: 900 },
        { d: 'EAB injection — 10 in (minimum charge)', q: 1, p: 15000 },
        { d: 'Haul brush', q: 2.5, p: 4510 },
        { d: 'Returning client discount', q: 1, p: -2500 },
      ];
      assert.equal(await p.run(() => document.querySelector('dialog.sheet [name=tax]').value), '6.2', 'the company’s tax rate');
      assert.match(await text(p, 'dialog.sheet .sum-row'), /\$462\.77/, 'the total while typing');
      await p.click('[data-act=save-job]');
      await heading(p, 'Treat two ash trees');
      const jobs = (await owner.rows('jobs')).filter((j) => j.client_id === client[0].id);
      assert.equal(jobs.length, 1);
      const saved = () => owner.row('jobs', jobs[0].id);
      const job = await saved();
      assert.deepEqual(job.items, items);
      assert.deepEqual([job.tax, job.total, job.status, job.notes], [6.2, 46277, 'request', 'Gate code 4321']);
      assert.equal(job.service_id, services.find((s) => /EAB/.test(s.name)).id);
      const money = await text(p, 'dialog.sheet table.items');
      for (const part of ['$198', '$150', '$112.75', '-$25', '$27.02', '$462.77']) assert.ok(money.includes(part), `${part} in ${money}`);

      // estimate
      await p.run(() => { window.print = () => { window.printed = document.querySelector('#print').innerText.replace(/\s+/g, ' '); }; });
      await action(p, 'send-estimate');
      await says(p, 'Estimate marked as sent.');
      const estimate = await p.wait('the printed estimate', () => window.printed);
      for (const part of ['Estimate', name, '100 Test Street, Testville, SD 57000', '(605) 555-0123', 'ada@example.com', 'Treat two ash trees', ...items.map((it) => it.d), '$45.10', '$435.75', 'Tax (6.2%)', '$27.02', '$462.77']) assert.ok(estimate.includes(part), `estimate shows ${part}`);
      assert.ok(!estimate.includes('Gate code'), 'job notes stay internal');
      assert.deepEqual([(await saved()).status, (await saved()).est_sent], ['estimate', day()]);

      // approve, schedule, work
      await action(p, 'approve');
      await heading(p, 'Edit job');
      await p.click('[data-act=quick-date]', 'Today');
      await p.click('[data-act=toggle-person]', 'Casey');
      await p.click('[data-act=save-job]');
      await action(p, 'start');
      await says(p, 'Job started.');
      await action(p, 'finish');
      await says(p, 'Marked done.');
      const done = await saved();
      assert.deepEqual([done.status, done.date, done.done, done.people], ['done', day(), day(), [casey]]);
      assert.deepEqual([done.items, done.total], [items, 46277], 'amounts untouched along the way');

      // invoice
      await action(p, 'create-invoice');
      await heading(p, 'Invoice');
      await p.wait('the invoice', () => document.querySelector('dialog.sheet .doc'));
      const invoices = async () => (await owner.rows('invoices')).filter((i) => i.client_id === client[0].id);
      let [inv, ...more] = await invoices();
      assert.equal(more.length, 0);
      assert.deepEqual([inv.job_id, inv.items, inv.tax, inv.total, inv.status, inv.issued, inv.due], [job.id, items, 6.2, 46277, 'unpaid', day(), day(15)]);
      const onScreen = await text(p, 'dialog.sheet .doc');
      for (const part of [`#${inv.no}`, 'Test Tree Co', '1 Yard Road, Testville', name, '100 Test Street, Testville, SD 57000', 'Treat two ash trees', ...items.map((it) => it.d), '$435.75', '$27.02', '$462.77', 'Checks to Test Tree Co', 'Thanks from the test crew.']) assert.ok(onScreen.includes(part), `invoice shows ${part}`);
      const lines = await p.run(() => [...document.querySelectorAll('dialog.sheet .doc-items tbody tr')].map((r) => [...r.cells].slice(1).map((c) => c.textContent)));
      assert.deepEqual(lines, [['22', '$9.00', '$198.00'], ['1', '$150.00', '$150.00'], ['2.5', '$45.10', '$112.75'], ['1', '-$25.00', '-$25.00']]);
      await p.click('.sheet-foot [data-act=print]');
      await p.wait('the printed invoice', (n) => window.printed?.includes('Invoice') && window.printed.includes(n), `#${inv.no}`);

      // paid
      await p.click('.sheet-foot [data-act=pay]');
      assert.match(await text(p, '.pay-box'), /\$462\.77/);
      await p.choose('[name=how]', 'Cash');
      await p.click('[data-act=pay-save]');
      await says(p, 'Marked paid.');
      [inv, ...more] = await invoices();
      assert.equal(more.length, 0);
      assert.deepEqual([inv.status, inv.paid, inv.paid_how, inv.total], ['paid', day(), 'Cash', 46277]);
      assert.match(await text(p, 'dialog.sheet .doc .paid'), /Paid .*Cash.*\$462\.77/);

      // the rest of the app agrees
      await p.key('Escape');
      await closed(p);
      assert.match(await text(p, `[data-act=open-invoice][data-id="${inv.id}"]`), /Paid.*\$462\.77/);
      assert.ok(!(await text(p, '.rec-head')).includes('Owes'), 'nothing owed');
      fine(p);
      await p.dispose();
    });
  }

  // ---- invoices are never duplicated ----
  for (const size of Object.keys(SIZES)) {
    for (const [where, start] of Object.entries({
      'the job': async (p, job) => { await openJob(p, job); return 'dialog.sheet .next [data-act=create-invoice]'; },
      Home: async (p, job) => {
        await p.open('#/');
        if (size === 'phone') await p.click('[data-act=queue][data-queue=invoice]');
        await p.click('[data-act=billing-list][data-list=ready]');
        if (!(await p.has(`[data-act=invoice][data-id="${job.job}"]`))) await p.click('[data-act=show-more][data-which=inv]');
        return `[data-act=invoice][data-id="${job.job}"]`;
      },
    })) {
      test(`creating an invoice from ${where} survives failures and retries, ${size}`, async () => {
        const job = await doneJob();
        const p = await newPage(owner, size);
        const button = await start(p, job);
        for (const [kind, message] of [['offline', 'No connection'], ['server', 'the server had a problem']]) {
          p.failSaves = kind;
          await p.click(button);
          await says(p, message);
          assert.equal((await job.invoices()).length, 0, `${kind}: nothing was made`);
        }
        p.failSaves = 'lost'; // the server made it, but the phone never heard
        await p.click(button);
        await until(() => p.lostStatus === 200, 'the server to save it');
        await p.wait('the button to work again', (s) => { const b = document.querySelector(s); return !b || !b.disabled || document.querySelector('dialog.sheet .doc'); }, button);
        p.failSaves = '';
        if (!(await p.has('dialog.sheet .doc'))) await p.click(button);
        await oneInvoice(p, job);
        await p.dispose();
      });
    }

    test(`double and triple taps make one invoice, ${size}`, async () => {
      const job = await doneJob();
      const p = await newPage(owner, size);
      await openJob(p, job);
      p.saveDelay = 400;
      const { x, y } = await p.spot('dialog.sheet .next [data-act=create-invoice]');
      for (let i = 0; i < 3; i++) await p.clickAt(x, y);
      await p.key('Enter');
      await oneInvoice(p, job);
      await p.dispose();
    });
  }

  test('a screen that is behind sees the other person’s invoice instead of making a second', async () => {
    const job = await doneJob();
    const p = await newPage();
    await openJob(p, job);
    await boss.save({ t: 'invoices', id: id('i'), new: true, set: { job_id: job.job, client_id: job.client, issued: day(), items: [{ d: 'Remove ash', q: 1, p: 50000 }, { d: 'Stump', q: 2, p: 12550 }], tax: 6.2 } });
    await action(p, 'create-invoice');
    await p.wait('an answer', () => document.querySelector('dialog.confirm[open], dialog.sheet .doc'));
    assert.equal((await job.invoices()).length, 1);
    fine(p);
    await p.dispose();
  });

  test('two people creating the same invoice at the same moment make one', async () => {
    const job = await doneJob();
    const [a, b] = [await newPage(owner), await newPage(boss)];
    for (const p of [a, b]) { await openJob(p, job); p.saveDelay = 300; }
    await Promise.all([a, b].map((p) => action(p, 'create-invoice')));
    for (const p of [a, b]) await p.wait('an invoice or a question', () => document.querySelector('dialog.confirm[open], dialog.sheet .doc'));
    assert.equal((await job.invoices()).length, 1);
    await a.dispose();
    await b.dispose();
  });

  test('a second invoice on purpose still works, and starts blank', async () => {
    const job = await doneJob();
    await owner.save({ t: 'invoices', id: id('i'), new: true, set: { job_id: job.job, client_id: job.client, issued: day(), items: [{ d: 'Deposit', q: 1, p: 10000 }], tax: 0 } });
    // The job shows "Open invoice" now; Home's list is the way another one starts, from a screen opened before.
    const r = await owner.save({ t: 'invoices', id: id('i'), new: true, set: { job_id: job.job, client_id: job.client, issued: day(), items: [], tax: 6.2 } });
    assert.equal(r.rows.invoices[0].total, 0);
    assert.equal((await job.invoices()).length, 2);
  });

  async function paidInvoice(set = {}) {
    const job = await doneJob();
    const inv = id('i');
    await owner.save({ t: 'invoices', id: inv, new: true, set: { job_id: job.job, client_id: job.client, issued: day(), items: [{ d: 'Work', q: 1, p: 10000 }], tax: 0, status: 'paid', paid: day(), paid_how: 'Cash', ...set } });
    return { ...job, inv, row: () => owner.row('invoices', inv) };
  }
  const openInvoice = async (p, made) => {
    await p.open(`#/clients/${made.client}`);
    await p.click(`[data-act=open-invoice][data-id="${made.inv}"]`);
    await p.wait('the invoice', () => document.querySelector('dialog.sheet .doc'));
  };
  const question = (p) => p.wait('the paid question', () => document.querySelector('dialog.confirm[open] [name=why]'));
  const gone = (p) => p.wait('the question to go', () => !document.querySelector('dialog.confirm'));

  for (const size of Object.keys(SIZES)) {
    test(`changing a paid invoice warns, needs a reason, and keeps it, ${size}`, async () => {
      const made = await paidInvoice();
      const before = await made.row();
      const p = await newPage(boss, size);
      await openInvoice(p, made);
      const edit = '.sheet-foot [data-act=edit]';

      // backing out leaves it alone
      for (const out of [() => p.click('dialog.confirm button', 'Leave it'), () => p.key('Escape')]) {
        await p.click(edit);
        await question(p);
        await out();
        await gone(p);
        assert.equal(await p.has('dialog.sheet [name=notes]'), false, 'not editing');
      }
      // the warning, and no way on without a reason
      await p.click(edit);
      await question(p);
      const said = await text(p, 'dialog.confirm');
      for (const part of ['Change paid invoice', '$100.00', 'still show as paid in full', 'Why are you changing it?']) assert.ok(said.includes(part), part);
      const box = (await p.controls()).find((c) => c.role === 'alertdialog');
      assert.match(box.name, /Change paid invoice/);
      assert.ok((await p.controls()).some((c) => c.role === 'textbox' && c.name === 'Why are you changing it?'));
      assert.deepEqual([await p.lowContrast('dialog.confirm'), await p.faintFields('dialog.confirm')], [[], []]);
      for (const reason of ['', '   ']) {
        if (reason) await p.fill('dialog.confirm [name=why]', reason);
        await p.click('dialog.confirm button', 'Change anyway');
        await says(p, 'Write a short reason first.');
        assert.equal(await p.has('dialog.confirm[open]'), true);
      }
      await p.fill('dialog.confirm [name=why]', 'Client added a <b>stump</b>');
      await p.click('dialog.confirm button', 'Change anyway');
      await gone(p);
      await p.wait('the editor', () => document.querySelector('dialog.sheet [name=notes]'));
      assert.match(await text(p, 'dialog.sheet .banner'), /This invoice is paid.*stump/);
      assert.deepEqual(await made.row(), before, 'nothing saved yet');

      // a failed save and a lost answer keep the edits and write the reason once
      await p.fill('[data-k=p][data-i="0"]', '150');
      for (const kind of ['offline', 'lost']) {
        p.failSaves = kind;
        await p.click('.sheet-foot [data-act=save]');
        await says(p, 'No connection');
        assert.equal(await p.run(() => document.querySelector('[data-k=p]').value), '150');
        await p.wait('the message to go', () => !document.querySelector('.toast'));
      }
      p.failSaves = '';
      await p.click('.sheet-foot [data-act=save]');
      await says(p, 'Invoice saved.');
      const row = await made.row();
      assert.deepEqual([row.total, row.status, row.paid, row.edits.length], [15000, 'paid', day(), 1]);
      assert.deepEqual([row.edits[0].why, row.edits[0].from, row.edits[0].to], ['Client added a <b>stump</b>', 10000, 15000]);

      // shown to the office, never on the printed page
      const log = await text(p, '.paid-edits');
      for (const part of ['Client added a <b>stump</b>', 'Sam Supervisor', '$100.00 → $150.00']) assert.ok(log.includes(part), `${part} in ${log}`);
      await p.run(() => { window.print = () => { window.printed = document.querySelector('#print').innerText; }; });
      await p.click('.sheet-foot [data-act=print]');
      const printed = await p.wait('the printed page', () => window.printed);
      assert.ok(printed.includes('$150.00') && !printed.includes('stump') && !printed.includes('Changed after payment'));
      fine(p);
      await p.dispose();
    });
  }

  test('an unpaid invoice is edited without questions', async () => {
    const made = await paidInvoice({ status: 'unpaid', paid: null, paid_how: '' });
    const p = await newPage();
    await openInvoice(p, made);
    await p.click('.sheet-foot [data-act=edit]');
    await p.fill('[data-k=p][data-i="0"]', '120');
    assert.equal(await p.has('dialog.confirm, dialog.sheet .banner'), false);
    await p.click('.sheet-foot [data-act=save]');
    await says(p, 'Invoice saved.');
    const row = await made.row();
    assert.deepEqual([row.total, row.edits], [12000, []]);
    await p.dispose();
  });

  test('an invoice someone marks paid while it is being edited asks before saving, and keeps the edits', async () => {
    const made = await paidInvoice({ status: 'unpaid', paid: null, paid_how: '' });
    const p = await newPage();
    await openInvoice(p, made);
    await p.click('.sheet-foot [data-act=edit]');
    await p.fill('[data-k=p][data-i="0"]', '175');
    await boss.save({ t: 'invoices', id: made.inv, set: { status: 'paid', paid: day(), paid_how: 'Check' } });
    await p.click('.sheet-foot [data-act=save]');
    await question(p);
    await p.click('dialog.confirm button', 'Leave it');
    await gone(p);
    assert.equal((await made.row()).total, 10000, 'not changed');
    assert.equal(await p.run(() => document.querySelector('[data-k=p]').value), '175', 'the edits are still there');
    await p.click('.sheet-foot [data-act=save]');
    await question(p);
    await p.fill('dialog.confirm [name=why]', 'Agreed on the phone');
    await p.click('dialog.confirm button', 'Change anyway');
    await says(p, 'Invoice saved.');
    const row = await made.row();
    assert.deepEqual([row.total, row.status, row.paid_how, row.edits.map((e) => e.why)], [17500, 'paid', 'Check', ['Agreed on the phone']]);
    fine(p);
    await p.dispose();
  });

  for (const size of Object.keys(SIZES)) {
    test(`sales tax starts at the town rate, one tap makes it the outside rate, any other can be typed, ${size}`, async () => {
      await owner.save({ t: 'settings', set: { tax: 6.2, tax_out: 4.2 } });
      const p = await newPage(boss, size);
      const made = { client: id('c'), title: id('Taxed ') };
      await owner.save({ t: 'clients', id: made.client, new: true, set: { name: `Client ${made.client}` } }, { t: 'places', id: id('p'), new: true, set: { client_id: made.client, address: '1 Test Street', city: 'Harrisburg', state: 'SD' } });
      const pressed = () => p.run(() => [...document.querySelectorAll('.tax-pick [aria-pressed=true]')].map((b) => b.textContent));
      const total = () => text(p, 'dialog.sheet .sum-row span');
      const hint = () => text(p, '.tax-pick [role=status]');
      const rateIs = (v) => p.wait(`tax ${v}`, (x) => document.querySelector('dialog.sheet [name=tax]').value === x, v);
      await p.open(`#/clients/${made.client}`);
      await p.click('.rec-actions [data-act=new-job]');
      await p.fill('#jf-title', made.title);
      await p.click('[data-act=add-item]');
      await p.fill('#item-d-0', 'Prune');
      await p.fill('[data-k=p][data-i="0"]', '1000');
      await rateIs('6.2');
      assert.deepEqual(await pressed(), ['Sioux Falls 6.2%']);
      assert.match(await total(), /\$1,062/);
      assert.match(await hint(), /in Harrisburg, not Sioux Falls\. Check the rate/, 'points it out');
      assert.equal(await p.run(() => document.querySelector('dialog.sheet [name=tax]').value), '6.2', 'but never changes it by itself');
      await p.click('[data-act=tax-pick]', 'Outside');
      await rateIs('4.2');
      assert.deepEqual(await pressed(), ['Outside Sioux Falls 4.2%']);
      assert.match(await total(), /\$1,042/);
      await p.fill('dialog.sheet [name=tax]', '5.7');
      assert.deepEqual(await pressed(), []);
      assert.match(await hint(), /5\.7%, typed by hand/);
      assert.match(await total(), /\$1,057/);
      assert.deepEqual([await p.lowContrast('.tax-pick'), await p.run(() => document.documentElement.scrollWidth > innerWidth)], [[], false]);
      await p.click('[data-act=tax-pick]', 'Outside');
      await p.click('[data-act=save-job]');
      await heading(p, made.title);
      const job = (await owner.rows('jobs')).find((j) => j.title === made.title);
      assert.deepEqual([job.tax, job.total], [4.2, 104200]);

      // the invoice takes the job's rate, also after the company's rates change
      await owner.save({ t: 'settings', set: { tax: 6.5, tax_out: 4.5 } }, { t: 'jobs', id: job.id, set: { status: 'done', done: day() } });
      await p.open(`#/clients/${made.client}`);
      await p.click(`[data-act=job][data-id="${job.id}"]`);
      await action(p, 'create-invoice');
      await p.wait('the invoice', () => document.querySelector('dialog.sheet .doc'));
      assert.match(await text(p, 'dialog.sheet .doc'), /Tax \(4\.2%\) \$42\.00/);
      await p.click('.sheet-foot [data-act=edit]');
      await p.click('[data-act=tax-pick]', 'Sioux Falls 6.5%');
      await rateIs('6.5');
      await p.click('.sheet-foot [data-act=save]');
      await says(p, 'Invoice saved.');
      const inv = (await owner.rows('invoices')).find((i) => i.job_id === job.id);
      assert.deepEqual([inv.tax, inv.total], [6.5, 106500]);
      assert.equal((await owner.row('jobs', job.id)).tax, 4.2, 'the job keeps its own');
      await owner.save({ t: 'settings', set: { tax: 6.2, tax_out: null } });
      fine(p);
      await p.dispose();
    });
  }

  test('marking paid survives a lost answer and a retry', async () => {
    const job = await doneJob();
    const inv = id('i');
    await owner.save({ t: 'invoices', id: inv, new: true, set: { job_id: job.job, client_id: job.client, issued: day(), items: [{ d: 'Work', q: 1, p: 10000 }], tax: 0 } });
    const p = await newPage();
    await p.open(`#/clients/${job.client}`);
    await p.click(`[data-act=open-invoice][data-id="${inv}"]`);
    await p.click('.sheet-foot [data-act=pay]');
    await p.choose('[name=how]', 'Card');
    p.failSaves = 'lost';
    await p.click('[data-act=pay-save]');
    await says(p, 'No connection');
    p.failSaves = '';
    assert.equal(await p.run(() => document.querySelector('[name=how]').value), 'Card', 'the choice is kept');
    await p.click('[data-act=pay-save]');
    await says(p, 'Marked paid.');
    const row = await owner.row('invoices', inv);
    assert.deepEqual([row.status, row.paid_how, row.total], ['paid', 'Card', 10000]);
    fine(p);
    await p.dispose();
  });

  // ---- new records are never duplicated by a retry ----
  // Saved on the server, answer lost, then changed a little and saved again.
  const NEW = {
    client: { t: 'clients', open: async (p) => { await p.open('#/clients'); await p.click('[data-act=new-client]'); }, field: 'dialog.sheet [name=name]', find: 'name', save: '.sheet-foot [data-act=save]' },
    lead: { t: 'clients', also: 'jobs', open: async (p) => { await p.open('#/'); await p.click('[data-act=new-lead]'); }, field: 'dialog.sheet [name=name]', find: 'name', save: '.sheet-foot [type=submit]' },
    price: { t: 'prices', open: async (p) => { await p.open('#/settings/prices'); await p.click('[data-act=add-price]'); }, field: 'dialog.sheet [name=name]', find: 'name', save: '.sheet-foot [data-act=save]' },
    crew: { t: 'crews', open: async (p) => { await p.open('#/settings/team'); await p.click('[data-act=add-crew]'); }, field: 'dialog.sheet [name=name]', find: 'name', save: '.sheet-foot [data-act=save]' },
    service: { t: 'services', open: async (p) => { await p.open('#/settings/services'); await p.click('[data-act=add-service]'); }, field: 'dialog.sheet [name=name]', find: 'name', save: '.sheet-foot [data-act=save]' },
    expense: { t: 'expenses', open: async (p) => { await p.open('#/stats'); await p.click('[data-act=expense]'); await p.fill('dialog.sheet [name=amount]', '12.34'); await p.fill('dialog.sheet [name=category]', 'Fuel'); }, field: 'dialog.sheet [name=vendor]', find: 'vendor', save: '.sheet-foot [type=submit]' },
    shift: { t: 'times', open: async (p) => { await p.open('#/stats?tab=hours'); await p.click('[data-act=add-time]'); }, field: 'dialog.sheet [name=note]', find: 'note', save: '.sheet-foot [data-act=save]' },
  };
  for (const [name, form] of Object.entries(NEW)) {
    test(`retrying a new ${name} after a lost answer keeps one, with the latest text`, async () => {
      const p = await newPage();
      const key = id('zz');
      await form.open(p);
      await p.fill(form.field, `${key} first`);
      const jobs = form.also && (await owner.rows(form.also)).length;
      p.failSaves = 'lost';
      await p.click(form.save);
      await says(p, 'No connection');
      assert.equal(p.lostStatus, 200, 'the server had saved it');
      p.failSaves = '';
      await p.fill(form.field, `${key} second`);
      await p.click(form.save);
      await closed(p);
      const rows = (await owner.rows(form.t)).filter((r) => r[form.find].startsWith(key));
      assert.deepEqual(rows.map((r) => r[form.find]), [`${key} second`]);
      if (form.also) assert.equal((await owner.rows(form.also)).length, jobs + 1, `one new ${form.also}`);
      fine(p);
      await p.dispose();
    });
  }

  test('retrying a new repeating job after a lost answer keeps one of each visit', async () => {
    const p = await newPage();
    const job = await doneJob();
    const title = id('Repeat ');
    await p.open(`#/clients/${job.client}`);
    await p.click('.rec-actions [data-act=new-job]');
    await p.fill('#jf-title', title);
    await p.click('[data-act=add-item]');
    await p.fill('#item-d-0', 'Mow');
    await p.fill('[data-k=p][data-i="0"]', '40');
    await p.click('[data-act=quick-date]', 'Tomorrow');
    await p.choose('[data-change=every]', '1');
    await p.fill('[data-in=times]', '3');
    p.failSaves = 'lost';
    await p.click('[data-act=save-job]');
    await says(p, 'No connection');
    assert.equal(p.lostStatus, 200);
    p.failSaves = '';
    await p.fill('[data-k=p][data-i="0"]', '45');
    await p.click('[data-act=save-job]');
    await says(p, 'Scheduled 3 visits.');
    const rows = (await owner.rows('jobs')).filter((j) => j.title === title).sort((x, y) => x.date.localeCompare(y.date));
    assert.deepEqual(rows.map((j) => [j.date, j.items[0].p, j.status]), [[day(1), 4500, 'scheduled'], [day(8), 4500, 'scheduled'], [day(15), 4500, 'scheduled']]);
    fine(p);
    await p.dispose();
  });

  test('the total while typing is the total that is saved, also for long decimals', async () => {
    const p = await newPage();
    const job = await doneJob();
    await p.open(`#/clients/${job.client}`);
    await p.click('.rec-actions [data-act=new-job]');
    await p.fill('#jf-title', 'Decimals');
    await p.click('[data-act=add-item]');
    await p.fill('#item-d-0', 'Part of a yard');
    await p.fill('[data-k=q][data-i="0"]', '0.333');
    await p.fill('[data-k=p][data-i="0"]', '100');
    const typed = (await text(p, 'dialog.sheet .sum-row span')).match(/\$[\d.,]+/)[0];
    await p.click('[data-act=save-job]');
    await heading(p, 'Decimals');
    assert.equal((await text(p, 'dialog.sheet table.items .total')).match(/\$[\d.,]+/)[0], typed);
    await p.dispose();
  });
});
