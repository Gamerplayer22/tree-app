// End-to-end check of the server API. `npm test` runs it on a temporary copy of the app with
// its own empty database, so it never writes to your local data.
// To test a server that is already running, name it: BASE=http://127.0.0.1:8794 npm test
// (it adds test records there). Uses owner "owner" / "testpass123".
import assert from 'node:assert/strict';
import { startApp } from './browser.mjs';

const BASE = process.env.BASE || (await startApp()).base; // the copy is removed on exit
const results = [];

function client() {
  let cookie = '';
  return async function call(method, path, body) {
    const form = body instanceof FormData;
    const res = await fetch(`${BASE}/api/${path}`, {
      method,
      headers: { 'x-app': '1', ...(body && !form ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
      body: form ? body : body ? JSON.stringify(body) : undefined,
    });
    if (!(res.headers.get('content-type') || '').includes('json')) return { status: res.status, data: null, bytes: (await res.arrayBuffer()).byteLength };
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    return { status: res.status, data };
  };
}

// Signs in with a password someone else set: picks an own one, then goes back to `password`
// so the rest of the tests can keep using it.
async function firstLogin(who, username, password) {
  const r = await who('POST', 'login', { username, password });
  if (r.data?.me?.mustChange) {
    assert.equal((await who('POST', 'password', { password: `${password}-own` })).status, 200);
    assert.equal((await who('POST', 'password', { current: `${password}-own`, password })).status, 200);
  }
  return r;
}

async function step(name, fn) {
  try {
    await fn();
    results.push(['ok', name]);
  } catch (err) {
    results.push(['FAIL', name, err.message]);
  }
}

const owner = client();
const crew = client();
const stranger = client();
const id = (p) => `${p}${Math.random().toString(36).slice(2, 10)}`;
const ids = { client: id('c'), place: id('p'), job: id('j'), crewUser: id('u'), inv: id('i') };
let crewName = `crew${Date.now() % 100000}`;

await step('setup or sign in as owner', async () => {
  const me = await owner('GET', 'me');
  if (me.data.setup) {
    const r = await owner('POST', 'setup', { company: 'Test Tree Co', name: 'Olive Owner', username: 'owner', password: 'testpass123' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  } else {
    const r = await owner('POST', 'login', { username: 'owner', password: 'testpass123' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
});

await step('wrong password is refused', async () => {
  const r = await stranger('POST', 'login', { username: 'owner', password: 'nope-nope' });
  assert.equal(r.status, 401);
});

await step('signed-out sync is refused', async () => {
  const r = await stranger('GET', 'sync?since=0');
  assert.equal(r.status, 401);
});

await step('POST without the app header is blocked', async () => {
  const res = await fetch(`${BASE}/api/login`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
  assert.equal(res.status, 403);
});

let rev0 = 0;
await step('full sync has default services', async () => {
  const r = await owner('GET', 'sync?since=0');
  assert.equal(r.status, 200);
  assert.ok(r.data.data.services.length >= 5, 'five default services');
  assert.equal(r.data.me.role, 'owner');
  rev0 = r.data.rev;
});

let services = [];
await step('add client, address and scheduled job in one save', async () => {
  const s = await owner('GET', 'sync?since=0');
  services = s.data.data.services;
  const r = await owner('POST', 'save', {
    ops: [
      { t: 'clients', id: ids.client, new: true, set: { name: 'Jamie Rivera', phone: '(605) 555-0101', tags: [services[2].id] } },
      { t: 'places', id: ids.place, new: true, set: { client_id: ids.client, address: '1850 S Cleveland Ave', city: 'Sioux Falls', state: 'SD', lat: 43.529, lng: -96.69 } },
      { t: 'jobs', id: ids.job, new: true, set: { client_id: ids.client, place_id: ids.place, service_id: services[0].id, title: 'Remove ash', status: 'request', items: [{ d: 'Remove 24 in ash', q: 1, p: 85000 }, { d: 'Stump', q: 2, p: 12550 }], tax: 6.2 } },
    ],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const job = r.data.rows.jobs[0];
  assert.equal(job.total, Math.round((85000 + 25100) * 1.062), 'server computes the total');
  assert.match(job.no, /^\d+$/);
});

await step('incremental sync returns only changes', async () => {
  const r = await owner('GET', `sync?since=${rev0}`);
  assert.ok(r.data.data.jobs.some((j) => j.id === ids.job));
  assert.ok(!r.data.full);
  const again = await owner('GET', `sync?since=${r.data.rev}`);
  assert.equal(again.data.data, undefined, 'nothing new');
});

await step('owner adds a crew member with a password', async () => {
  const r = await owner('POST', 'save', { ops: [{ t: 'users', id: ids.crewUser, new: true, set: { username: crewName, name: 'Casey Crew', role: 'crew' }, password: 'crewpass123' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
});

await step('duplicate username is refused', async () => {
  const r = await owner('POST', 'save', { ops: [{ t: 'users', new: true, set: { username: crewName.toUpperCase(), name: 'Dup', role: 'crew' } }] });
  assert.equal(r.status, 409);
});

await step('schedule the job for the crew member', async () => {
  const r = await owner('POST', 'save', { ops: [{ t: 'jobs', id: ids.job, set: { status: 'scheduled', date: '2030-01-15', time: '08:00', people: [ids.crewUser] } }] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.rows.jobs[0].people, [ids.crewUser]);
});

await step('crew signs in and sees no prices or invoices', async () => {
  const login = await firstLogin(crew, crewName, 'crewpass123');
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const r = await crew('GET', 'sync?since=0');
  const job = r.data.data.jobs.find((j) => j.id === ids.job);
  assert.ok(job, 'crew sees the job');
  assert.equal(job.total, undefined);
  assert.equal(job.items[0].p, undefined);
  assert.equal(r.data.data.invoices, undefined);
  assert.equal(r.data.data.users.find((u) => u.id === ids.crewUser).username, undefined, 'usernames are owner-only');
});

await step('crew can start their job but not change its price', async () => {
  const ok = await crew('POST', 'save', { ops: [{ t: 'jobs', id: ids.job, set: { status: 'in_progress' } }] });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const bad = await crew('POST', 'save', { ops: [{ t: 'jobs', id: ids.job, set: { items: [] } }] });
  assert.equal(bad.status, 403);
  const bad2 = await crew('POST', 'save', { ops: [{ t: 'clients', id: ids.client, set: { name: 'x' } }] });
  assert.equal(bad2.status, 403);
});

await step('crew clocks in and out; server sets the time', async () => {
  const a = await crew('POST', 'clock', { action: 'in' });
  assert.equal(a.status, 200);
  const t = a.data.rows.times[0];
  assert.ok(Math.abs(t.start - Date.now()) < 60000);
  const twice = await crew('POST', 'clock', { action: 'in' });
  assert.equal(twice.data.rows.times[0].id, t.id, 'clocking in twice keeps one shift');
  const b = await crew('POST', 'clock', { action: 'out' });
  assert.ok(b.data.rows.times[0].end >= t.start);
});

await step('crew cannot reach owner-only things', async () => {
  assert.equal((await crew('GET', 'export')).status, 403);
  assert.equal((await crew('POST', 'import', { t: 'clients', rows: [] })).status, 403);
  assert.equal((await crew('POST', 'save', { ops: [{ t: 'settings', set: { company: 'Hacked' } }] })).status, 403);
  assert.equal((await crew('POST', 'save', { ops: [{ t: 'users', id: ids.crewUser, set: { role: 'owner' } }] })).status, 403);
});

await step('crew can change their own name', async () => {
  const r = await crew('POST', 'save', { ops: [{ t: 'users', id: ids.crewUser, set: { name: 'Casey C.' } }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
});

await step('invoice gets a number and totals', async () => {
  await owner('POST', 'save', { ops: [{ t: 'jobs', id: ids.job, set: { status: 'done', done: '2030-01-15' } }] });
  const r = await owner('POST', 'save', { ops: [{ t: 'invoices', id: ids.inv, new: true, set: { job_id: ids.job, client_id: ids.client, items: [{ d: 'Work', q: 1, p: 10000 }], tax: 0, issued: '2030-01-15' } }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.rows.invoices[0].total, 10000);
  assert.match(r.data.rows.invoices[0].no, /^\d+$/);
});

await step('a job with an invoice cannot be deleted', async () => {
  const r = await owner('POST', 'save', { ops: [{ t: 'jobs', id: ids.job, del: true }] });
  assert.equal(r.status, 400);
});

await step('import upserts by id (second import updates)', async () => {
  const rows = [{ id: 'cp-cli-1', name: 'Imported One', phone: '1', tags: [], status: 'active', created: Date.now() }];
  const a = await owner('POST', 'import', { t: 'clients', rows });
  assert.equal(a.data.imported, 1);
  const b = await owner('POST', 'import', { t: 'clients', rows: [{ ...rows[0], name: 'Imported Uno' }] });
  assert.equal(b.data.imported, 1);
  const s = await owner('GET', 'sync?since=0');
  const found = s.data.data.clients.filter((c) => c.id === 'cp-cli-1');
  assert.equal(found.length, 1);
  assert.equal(found[0].name, 'Imported Uno');
});

await step('imported jobs keep numbers and push the counter past them', async () => {
  const r = await owner('POST', 'import', { t: 'jobs', rows: [{ id: 'cp-job-1', no: 'J-5000', client_id: 'cp-cli-1', status: 'done', items: [{ d: 'x', q: 1, p: 100 }], tax: 0, people: [] }] });
  assert.equal(r.data.imported, 1);
  const n = await owner('POST', 'save', { ops: [{ t: 'jobs', new: true, set: { client_id: 'cp-cli-1', title: 'after import' } }] });
  assert.ok(Number(n.data.rows.jobs[0].no) > 5000, `got ${n.data.rows.jobs[0].no}`);
});

await step('export has data and no passwords', async () => {
  const r = await owner('GET', 'export');
  assert.equal(r.status, 200);
  assert.ok(r.data.data.clients.length >= 2);
  assert.ok(r.data.data.users.every((u) => u.pass === undefined));
});

await step('nobody can change their own password without the current one', async () => {
  const r = await crew('POST', 'save', { ops: [{ t: 'users', id: ids.crewUser, set: {}, password: 'takeover123' }] });
  assert.equal(r.status, 403);
  const bad = await crew('POST', 'password', { current: 'wrong-one', password: 'takeover123' });
  assert.equal(bad.status, 403);
});

await step('editing a teammate’s phone keeps them signed in', async () => {
  await owner('POST', 'save', { ops: [{ t: 'users', id: ids.crewUser, set: { phone: '555-0199', role: 'crew' } }] });
  const r = await crew('GET', 'sync?since=0');
  assert.equal(r.status, 200);
});

await step('saving your details with no color works', async () => {
  const me = (await owner('GET', 'me')).data.me;
  const r = await owner('POST', 'save', { ops: [{ t: 'users', id: me.id, set: { name: me.name, phone: '', color: null } }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
});

await step('one odd field doesn’t stop an import', async () => {
  const r = await owner('POST', 'import', { t: 'jobs', rows: [
    { id: 'cp-job-odd', client_id: 'cp-cli-1', status: 'done', tax: 99, items: [], people: [] },
    { id: 'cp-job-ok', client_id: 'cp-cli-1', status: 'scheduled', tax: 5, items: [], people: [] },
  ] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.imported, 2);
});

await step('importing again keeps deletions and paid invoices', async () => {
  const inv = { id: 'cp-inv-1', no: 'INV-9', client_id: 'cp-cli-1', items: [{ d: 'x', q: 1, p: 500 }], tax: 0, issued: '2030-01-01', status: 'unpaid' };
  await owner('POST', 'import', { t: 'invoices', rows: [inv] });
  await owner('POST', 'save', { ops: [{ t: 'invoices', id: 'cp-inv-1', set: { status: 'paid', paid: '2030-01-02' } }, { t: 'jobs', id: 'cp-job-ok', del: true }] });
  await owner('POST', 'import', { t: 'invoices', rows: [inv] });
  await owner('POST', 'import', { t: 'jobs', rows: [{ id: 'cp-job-ok', client_id: 'cp-cli-1', status: 'scheduled', items: [], people: [] }] });
  const s = await owner('GET', 'sync?since=0');
  assert.equal(s.data.data.invoices.find((i) => i.id === 'cp-inv-1').status, 'paid');
  assert.equal(s.data.data.jobs.some((j) => j.id === 'cp-job-ok'), false);
});

const jpeg = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9])], { type: 'image/jpeg' });
const photoForm = (owner, ownerId) => {
  const f = new FormData();
  f.set('owner', owner);
  f.set('owner_id', ownerId);
  f.set('full', jpeg(), 'photo.jpg');
  f.set('thumb', jpeg(), 'thumb.jpg');
  f.set('w', '1600');
  f.set('h', '1200');
  return f;
};
let crewPhoto = '';

await step('crew adds a photo to their own job, not to others', async () => {
  const ok = await crew('POST', 'photos', photoForm('jobs', ids.job));
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  crewPhoto = ok.data.rows.photos[0].id;
  assert.equal(ok.data.rows.photos[0].client_id, ids.client, 'photo is linked to the client too');
  const other = await crew('POST', 'photos', photoForm('jobs', 'cp-job-1'));
  assert.equal(other.status, 403);
  const toClient = await crew('POST', 'photos', photoForm('clients', ids.client));
  assert.equal(toClient.status, 403);
});

await step('photos are served to signed-in people only', async () => {
  const pic = await owner('GET', `photo/${crewPhoto}/t`);
  assert.equal(pic.status, 200);
  assert.ok(pic.bytes > 0);
  assert.equal((await stranger('GET', `photo/${crewPhoto}/f`)).status, 401);
});

await step('crew data and photo access follow assignments in both directions', async () => {
  const other = await owner('POST', 'photos', photoForm('jobs', 'cp-job-1'));
  const otherId = other.data.rows.photos[0].id;
  const residence = await owner('POST', 'photos', photoForm('clients', ids.client));
  const residenceId = residence.data.rows.photos[0].id;
  const extra = await owner('POST', 'save', { ops: [
    { t: 'places', new: true, set: { client_id: ids.client, address: 'Another property' } },
    { t: 'jobs', new: true, set: { client_id: ids.client, title: 'Office only', status: 'request' } },
  ] });
  assert.equal(extra.status, 200);
  assert.equal((await crew('GET', `photo/${residenceId}/t`)).status, 404);
  assert.equal((await crew('POST', 'clock', { action: 'in', job_id: 'cp-job-1' })).status, 403);
  const first = (await crew('GET', 'sync?since=0')).data;
  assert.deepEqual(first.data.jobs.map(j => j.id), [ids.job]);
  assert.deepEqual(first.data.clients.map(c => c.id), [ids.client]);
  assert.deepEqual(first.data.places.map(p => p.id), [ids.place]);
  assert.deepEqual(first.data.photos.map(p => p.id), [crewPhoto]);
  for (const size of ['f', 't']) {
    assert.equal((await crew('GET', `photo/${otherId}/${size}`)).status, 404);
    assert.equal((await crew('GET', `photo/${crewPhoto}/${size}`)).status, 200);
  }
  const assign = people => owner('POST', 'save', { ops: [{ t: 'jobs', id: ids.job, set: { people } }] });
  await assign([]);
  const next = (await crew('GET', `sync?since=${first.rev}`)).data;
  assert.equal(next.full, true);
  for (const t of ['jobs', 'clients', 'places', 'photos']) assert.deepEqual(next.data[t], []);
  assert.equal((await crew('GET', `photo/${crewPhoto}/f`)).status, 404);
  assert.equal((await crew('POST', 'save', { ops: [{ t: 'photos', id: crewPhoto, del: true }] })).status, 403);
  await assign([ids.crewUser]);
  const back = (await crew('GET', `sync?since=${next.rev}`)).data;
  assert.equal(back.data.photos[0].id, crewPhoto);
  assert.equal(back.data.clients[0].id, ids.client);
});

await step('only the office or the photographer can delete a photo', async () => {
  const mine = await owner('POST', 'photos', photoForm('clients', ids.client));
  const ownerPhoto = mine.data.rows.photos[0].id;
  assert.equal((await crew('POST', 'save', { ops: [{ t: 'photos', id: ownerPhoto, del: true }] })).status, 403);
  assert.equal((await crew('POST', 'save', { ops: [{ t: 'photos', id: crewPhoto, del: true }] })).status, 200);
  assert.equal((await owner('GET', `photo/${crewPhoto}/f`)).status, 404, 'deleted photos are gone');
});

await step('requests need both names, stay private and do not grant access', async () => {
  const submit = data => stranger('POST', 'account-request', data);
  assert.equal((await submit({ first: 'Sky', last: '  ' })).status, 400);
  const before = (await owner('GET', 'sync?since=0')).data;
  for (const first of ['Sky', 'sky']) {
    const r = await submit({ first, last: 'Lee', role: 'owner', username: 'sky' });
    assert.deepEqual(r.data, { ok: true });
  }
  assert.equal((await stranger('GET', 'sync?since=0')).status, 401);
  const after = (await owner('GET', 'sync?since=' + before.rev)).data.data;
  assert.equal(after.accountRequests.length, 1);
  assert.equal(after.users.length, 0);
  assert.equal((await crew('GET', 'sync?since=0')).data.data.accountRequests, undefined);
  ids.request = after.accountRequests[0].id;
  assert.equal((await crew('POST', 'dismiss-request', { id: ids.request })).status, 403);
});

await step('only one employee account can consume a request, with rollback on duplicate username', async () => {
  const approve = (who, username) => who('POST', 'save', { ops: [{ t: 'users', new: true,
    requestId: ids.request, password: 'testpass123', set: { username, name: 'Sky Lee', role: 'crew' } }] });
  assert.equal((await approve(crew, 'sky.lee')).status, 403);
  assert.equal((await approve(owner, 'owner')).status, 409);
  assert.equal((await approve(owner, 'sky.lee')).status, 200);
  assert.equal((await approve(owner, 'sky.lee2')).status, 409);
  const roster = (await owner('GET', 'sync?since=0')).data.data;
  assert.equal(roster.accountRequests.length, 0);
  assert.equal(roster.users.filter(u => u.name === 'Sky Lee').length, 1);
  assert.equal((await client()('POST', 'login', { username: 'sky.lee', password: 'testpass123' })).data.me.role, 'crew');
});

await step('owner can dismiss a request without creating a user', async () => {
  await stranger('POST', 'account-request', { first: 'Pat', last: 'Jones' });
  const req = (await owner('GET', 'sync?since=0')).data.data.accountRequests[0];
  assert.equal((await owner('POST', 'dismiss-request', { id: req.id })).status, 200);
  const data = (await owner('GET', 'sync?since=0')).data.data;
  assert.equal(data.accountRequests.length, 0);
  assert.ok(!data.users.some(u => u.name === 'Pat Jones'));
});

await step('Money Map keeps costs owner-only and imported payments out of crew data', async () => {
  const supervisor = client();
  const login = { username: id('manager'), password: crypto.randomUUID() };
  const save = (who, op) => who('POST', 'save', { ops: [op] });
  assert.equal((await save(owner, { t: 'users', new: true, password: login.password,
    set: { username: login.username, name: 'Office', role: 'supervisor' } })).status, 200);
  assert.equal((await firstLogin(supervisor, login.username, login.password)).status, 200);
  const expense = { t: 'expenses', id: id('exp'), new: true, set: { category: 'Fuel', date: '2026-11-01', amount: 100 } };
  assert.equal((await save(owner, expense)).status, 200);
  assert.equal((await save(owner, { ...expense, new: false, set: { amount: 101 } })).status, 200);
  const payment = { t: 'receipts', rows: [{ id: id('pay'), amount: 501, fee: 25, date: '2026-11-01', invoice_id: ids.inv }] };
  for (let n = 0; n < 2; n++) assert.equal((await owner('POST', 'import', payment)).data.imported, 1);
  assert.equal((await save(owner, { t: 'receipts', id: payment.rows[0].id, del: true })).status, 403);
  const backup = (await owner('GET', 'export')).data.data;
  assert.equal(backup.receipts.length, 1);
  assert.equal(backup.receipts[0].fee, 25);
  assert.equal(backup.expenses[0].amount, 101);
  for (const who of [supervisor, crew]) {
    assert.equal((await save(who, expense)).status, 403);
    assert.equal((await save(who, { t: 'expenses', id: expense.id, del: true })).status, 403);
    assert.equal((await who('POST', 'import', payment)).status, 403);
    assert.equal((await who('GET', 'export')).status, 403);
    const data = (await who('GET', 'sync?since=0')).data.data;
    assert.equal(data.expenses, undefined);
    if (who === crew) assert.equal(data.receipts, undefined);
    else {
      assert.equal(data.receipts[0].amount, 501);
      assert.equal(data.receipts[0].fee, undefined);
    }
  }
  assert.equal((await save(owner, { t: 'expenses', id: expense.id, del: true })).status, 200);
});

await step('reimporting refunded payments can reopen an imported settlement', async () => {
  const inv = { id: id('inv'), client_id: ids.client, issued: '2026-12-01', items: [{ d: 'Work', q: 1, p: 200 }] };
  for (const status of ['paid','unpaid']) {
    const row = { ...inv, status, ledger_paid: status === 'paid' ? 1 : 0 };
    assert.equal((await owner('POST', 'import', { t: 'invoices', rows: [row] })).data.imported, 1);
    const data = (await owner('GET', 'sync?since=0')).data.data;
    assert.equal(data.invoices.find(i => i.id === inv.id).status, status);
  }
});

await step('turning a person off signs them out', async () => {
  await owner('POST', 'save', { ops: [{ t: 'users', id: ids.crewUser, set: { active: false } }] });
  const r = await crew('GET', 'sync?since=0');
  assert.equal(r.status, 401);
});

// ---- crew lead, supervisor password resets, "Forgot password?" requests ----
const lead = client();
const sup2 = client();
const leadName = `lead${Date.now() % 100000}`;
const supName = `sup${Date.now() % 100000}`;
const ids2 = { lead: id('u'), sup: id('u'), client: id('c'), place: id('p'), job: id('j'), other: id('j') };

await step('owner creates a crew lead and a supervisor', async () => {
  const r = await owner('POST', 'save', { ops: [
    { t: 'users', id: ids2.lead, new: true, set: { username: leadName, name: 'Lee Lead', role: 'lead' }, password: 'leadpass123' },
    { t: 'users', id: ids2.sup, new: true, set: { username: supName, name: 'Sue Super', role: 'supervisor' }, password: 'suppass1234' },
    { t: 'clients', id: ids2.client, new: true, set: { name: 'Lead Test Client', phone: '605-555-0199' } },
    { t: 'places', id: ids2.place, new: true, set: { client_id: ids2.client, address: '1 Oak St', city: 'Sioux Falls' } },
    { t: 'jobs', id: ids2.job, new: true, set: { client_id: ids2.client, place_id: ids2.place, title: 'Prune oak', status: 'scheduled', date: '2030-02-01', items: [{ d: 'Prune', q: 1, p: 50000 }] } },
  ] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await firstLogin(lead, leadName, 'leadpass123')).status, 200);
  assert.equal((await firstLogin(sup2, supName, 'suppass1234')).status, 200);
});

await step('a crew lead sees every job but no prices or invoices', async () => {
  const data = (await lead('GET', 'sync?since=0')).data.data;
  const job = data.jobs.find((j) => j.id === ids2.job);
  assert.ok(job, 'unassigned job is visible to the lead');
  assert.equal(job.total, undefined);
  assert.equal(job.items[0].p, undefined);
  assert.equal(data.invoices, undefined);
});

await step('a crew lead can move any job along but not change its price', async () => {
  assert.equal((await lead('POST', 'save', { ops: [{ t: 'jobs', id: ids2.job, set: { status: 'in_progress', notes: 'Started' } }] })).status, 200);
  assert.equal((await lead('POST', 'save', { ops: [{ t: 'jobs', id: ids2.job, set: { items: [] } }] })).status, 403);
  assert.equal((await lead('POST', 'save', { ops: [{ t: 'jobs', id: ids2.job, set: { date: '2030-03-01' } }] })).status, 403);
});

await step('a crew lead can add a lead (client, address, request) but not a priced job', async () => {
  const c = id('c'); const pl = id('p');
  const ok = await lead('POST', 'save', { ops: [
    { t: 'clients', id: c, new: true, set: { name: 'Field Lead', phone: '605-555-0123' } },
    { t: 'places', id: pl, new: true, set: { client_id: c, address: '9 Elm St' } },
    { t: 'jobs', id: id('j'), new: true, set: { client_id: c, place_id: pl, title: 'Big maple', status: 'request' } },
  ] });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const priced = await lead('POST', 'save', { ops: [{ t: 'jobs', id: id('j'), new: true, set: { client_id: c, status: 'scheduled', items: [{ d: 'x', q: 1, p: 1 }] } }] });
  assert.equal(priced.status, 403);
  assert.equal((await lead('POST', 'save', { ops: [{ t: 'clients', id: c, set: { name: 'Renamed' } }] })).status, 403);
});

await step('forgot password: same answer for real and unknown usernames', async () => {
  const a = await stranger('POST', 'password-request', { username: leadName });
  const b = await stranger('POST', 'password-request', { username: 'nobody-here-123' });
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.deepEqual(a.data, b.data);
  await stranger('POST', 'password-request', { username: 'owner' });
});

await step('owner and supervisor see the request; the lead does not; owner requests are ignored', async () => {
  const mine = (await owner('GET', 'sync?since=0')).data.data.passwordRequests;
  const sups = (await sup2('GET', 'sync?since=0')).data.data.passwordRequests;
  assert.ok(mine.some((r) => r.user_id === ids2.lead));
  assert.ok(sups.some((r) => r.user_id === ids2.lead));
  assert.ok(!mine.some((r) => r.role === 'owner'));
  assert.equal((await lead('GET', 'sync?since=0')).data.data.passwordRequests, undefined);
});

await step('a supervisor resets a crew lead password, which clears the request', async () => {
  const r = await sup2('POST', 'password', { id: ids2.lead, password: 'newleadpass9' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await lead('GET', 'sync?since=0')).status, 401, 'old sessions end');
  assert.equal((await firstLogin(lead, leadName, 'newleadpass9')).status, 200);
  const left = (await sup2('GET', 'sync?since=0')).data.data.passwordRequests;
  assert.ok(!left.some((r) => r.user_id === ids2.lead));
});

await step('a supervisor cannot reset the owner, change roles, or reset through save', async () => {
  const ownerId = (await owner('GET', 'me')).data.me.id;
  assert.equal((await sup2('POST', 'password', { id: ownerId, password: 'hacked12345' })).status, 403);
  assert.equal((await sup2('POST', 'save', { ops: [{ t: 'users', id: ids2.lead, set: { role: 'owner' } }] })).status, 403);
  assert.equal((await sup2('POST', 'save', { ops: [{ t: 'users', id: ownerId, set: {}, password: 'hacked12345' }] })).status, 403);
  assert.equal((await lead('POST', 'password', { id: ids2.sup, password: 'hacked12345' })).status, 403);
});

await step('price list: owner edits, supervisor reads, crew leads and crews never see it', async () => {
  const pid = id('pr');
  const r = await owner('POST', 'save', { ops: [{ t: 'prices', id: pid, new: true, set: { name: 'EAB injection', unit: 'inch', price: 900, min: 15000, notes: 'DBH' } }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.rows.prices[0].price, 900);
  assert.equal((await owner('POST', 'save', { ops: [{ t: 'prices', id: id('pr'), new: true, set: { name: 'Bad', unit: 'acre', price: 1 } }] })).status, 400, 'unknown unit');
  assert.ok((await sup2('GET', 'sync?since=0')).data.data.prices.some((p) => p.id === pid), 'supervisor reads prices');
  assert.equal((await sup2('POST', 'save', { ops: [{ t: 'prices', id: pid, set: { price: 1 } }] })).status, 403, 'supervisor cannot edit');
  assert.equal((await lead('GET', 'sync?since=0')).data.data.prices, undefined, 'crew lead gets no prices');
  assert.equal((await lead('POST', 'save', { ops: [{ t: 'prices', id: pid, set: { price: 1 } }] })).status, 403);
  assert.equal((await owner('POST', 'save', { ops: [{ t: 'prices', id: pid, del: true }] })).status, 200);
});

await step('invoice editor wording is saved for the office and hidden from field roles', async () => {
  const set = { website: 'www.example.com', license: 'Licensed and insured', invoice_note: 'Thanks!', estimate_note: 'Sign to approve.', estimate_days: 45 };
  const r = await owner('POST', 'save', { ops: [{ t: 'settings', set }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.rows.settings.estimate_days, 45);
  assert.equal(r.data.rows.settings.invoice_note, 'Thanks!');
  assert.equal((await sup2('POST', 'save', { ops: [{ t: 'settings', set: { invoice_note: 'x' } }] })).status, 403);
  const field = (await lead('GET', 'sync?since=0')).data.data.settings;
  assert.equal(field.invoice_note, undefined);
  assert.equal(field.website, undefined);
});

await step('a repeated "new" (lost answer, then a retry) updates one record, for every kind', async () => {
  const c = id('c');
  const j = id('j');
  const make = (name, title) => [
    { t: 'clients', id: c, new: true, set: { name } },
    { t: 'jobs', id: j, new: true, set: { client_id: c, title, status: 'request', items: [{ d: 'Work', q: 1, p: 1000 }], tax: 6 } },
  ];
  const first = await owner('POST', 'save', { ops: make('Repeat', 'One') });
  const same = await owner('POST', 'save', { ops: make('Repeat', 'One') });
  // Corrected before trying again: the app says what it sent the first time.
  const sent = make('Repeat', 'One').map((op) => op.set);
  const changed = await owner('POST', 'save', { ops: make('Repeat 2', 'Two').map((op, i) => ({ ...op, tried: [sent[i]] })) });
  for (const r of [first, same, changed]) assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(same.data.rows.jobs[0].no, first.data.rows.jobs[0].no, 'the number stays');
  assert.deepEqual([changed.data.rows.jobs[0].title, changed.data.rows.clients[0].name, changed.data.rows.jobs[0].total], ['Two', 'Repeat 2', 1060]);
  const all = (await owner('GET', 'sync?since=0')).data.data;
  assert.equal(all.jobs.filter((x) => x.client_id === c).length, 1);

  const u = { t: 'users', id: id('u'), new: true, set: { username: id('rep'), name: 'Rep Eat', role: 'crew' }, password: 'repeatpass1' };
  for (let i = 0; i < 2; i++) assert.equal((await owner('POST', 'save', { ops: [u] })).status, 200);
  assert.equal((await client()('POST', 'login', { username: u.set.username, password: 'repeatpass1' })).status, 200);
  assert.equal((await owner('POST', 'save', { ops: [{ ...u, id: id('u') }] })).status, 409, 'a different person still can\u2019t take the username');
});

await step('repeating a "new" gives nobody extra access', async () => {
  const c = id('c');
  const inv = id('i');
  const price = id('pr');
  const j = id('j');
  await owner('POST', 'save', { ops: [
    { t: 'clients', id: c, new: true, set: { name: 'Private' } },
    { t: 'jobs', id: j, new: true, set: { client_id: c, title: 'Priced', status: 'scheduled', items: [{ d: 'Work', q: 1, p: 99900 }], tax: 0 } },
    { t: 'invoices', id: inv, new: true, set: { client_id: c, issued: '2026-01-02', items: [{ d: 'Work', q: 1, p: 99900 }], tax: 0 } },
    { t: 'prices', id: price, new: true, set: { name: 'Secret', unit: 'each', price: 777 } },
  ] });
  for (const who of [lead, crew]) {
    for (const op of [{ t: 'invoices', id: inv }, { t: 'prices', id: price }, { t: 'jobs', id: j }, { t: 'invoices', id: inv, first: true }]) {
      const r = await who('POST', 'save', { ops: [{ ...op, new: true, set: {} }] });
      assert.ok([401, 403].includes(r.status), `${op.t}: ${r.status}`);
      assert.equal(r.data.rows, undefined);
    }
  }
  const mine = { client: id('c'), job: id('j') };
  const ops = (title) => [
    { t: 'clients', id: mine.client, new: true, set: { name: 'From the field' } },
    { t: 'jobs', id: mine.job, new: true, set: { client_id: mine.client, title, status: 'request' } },
  ];
  assert.equal((await lead('POST', 'save', { ops: ops('Big maple') })).status, 200);
  assert.equal((await lead('POST', 'save', { ops: ops('Big maple') })).status, 200, 'a crew lead can retry');
  const later = await lead('POST', 'save', { ops: ops('Changed') });
  assert.equal(later.status, 409);
  assert.match(later.data.error, /already saved/);
  assert.equal((await owner('GET', 'sync?since=0')).data.data.jobs.filter((x) => x.client_id === mine.client).length, 1);
});

await step('one "first" invoice per job, also when two arrive together; another on purpose is fine', async () => {
  const c = id('c');
  const j = id('j');
  await owner('POST', 'save', { ops: [{ t: 'clients', id: c, new: true, set: { name: 'Once' } }, { t: 'jobs', id: j, new: true, set: { client_id: c, title: 'Once', status: 'done' } }] });
  const make = (extra) => ({ ops: [{ t: 'invoices', id: id('i'), new: true, ...extra, set: { job_id: j, client_id: c, issued: '2026-01-02', items: [{ d: 'Work', q: 1, p: 1000 }], tax: 0 } }] });
  const both = await Promise.all([owner('POST', 'save', make({ first: true })), sup2('POST', 'save', make({ first: true })), owner('POST', 'save', make({ first: true }))]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409, 409]);
  const list = async () => (await owner('GET', 'sync?since=0')).data.data.invoices.filter((i) => i.job_id === j);
  assert.equal((await list()).length, 1);
  assert.equal((await owner('POST', 'save', make({}))).status, 200, 'a second one on purpose');
  assert.equal((await list()).length, 2);
  for (const i of await list()) await owner('POST', 'save', { ops: [{ t: 'invoices', id: i.id, set: { status: 'void' } }] });
  assert.equal((await owner('POST', 'save', make({ first: true }))).status, 200, 'after voiding them all, a new first one');
});

await step('a paid invoice changes only with a reason, which is written down', async () => {
  const c = id('c');
  const i = id('i');
  await owner('POST', 'save', { ops: [
    { t: 'clients', id: c, new: true, set: { name: 'Paid' } },
    { t: 'invoices', id: i, new: true, set: { client_id: c, issued: '2026-01-02', items: [{ d: 'Work', q: 1, p: 10000 }], tax: 6 } },
  ] });
  const put = (who, op) => who('POST', 'save', { ops: [{ t: 'invoices', id: i, ...op }] });
  const row = async () => (await owner('GET', 'sync?since=0')).data.data.invoices.find((x) => x.id === i);
  const lines = (p) => [{ d: 'Work', q: 1, p }];
  assert.equal((await put(owner, { set: { items: lines(11000) } })).status, 200, 'unpaid: free to change');
  assert.deepEqual((await row()).edits, []);
  assert.equal((await put(owner, { set: { status: 'paid', paid: '2026-01-03', paid_how: 'Cash' } })).status, 200, 'marking paid needs no reason');
  const paid = await row();
  for (const [name, op] of Object.entries({
    lines: { set: { items: lines(30000) } }, tax: { set: { tax: 0 } }, 'invoice date': { set: { issued: '2026-01-01' } }, 'due date': { set: { due: '2026-02-01' } }, note: { set: { notes: 'x' } },
    'blank reason': { reason: '   ', set: { items: lines(30000) } },
    'unpaid in the same save': { set: { status: 'unpaid', items: lines(30000) } },
    'sent as new': { new: true, tried: [paid], set: { client_id: c, issued: '2026-01-02', items: lines(30000), tax: 6 } },
    'writing the record itself': { set: { edits: [], items: lines(30000) } },
  })) {
    const r = await put(sup2, op);
    assert.equal(r.status, 409, name);
    assert.match(r.data.error, /paid/, name);
  }
  assert.deepEqual(await row(), paid, 'nothing changed');
  assert.equal((await put(owner, { set: { items: lines(11000), tax: 6, issued: '2026-01-02', due: null, notes: '' } })).status, 200, 'saving it unchanged is fine');
  assert.deepEqual((await row()).edits, []);
  for (let n = 0; n < 2; n++) assert.equal((await put(sup2, { reason: ' Wrong price ', set: { items: lines(20000) } })).status, 200); // and a retry
  let now = await row();
  assert.equal(now.edits.length, 1, 'a retry is not written twice');
  assert.deepEqual([now.edits[0].why, now.edits[0].what, now.edits[0].from, now.edits[0].to, now.total, now.status], ['Wrong price', ['items'], 11660, 21200, 21200, 'paid']);
  assert.equal(now.edits[0].by, (await sup2('GET', 'me')).data.me.id, 'who really did it');
  assert.equal((await put(owner, { reason: 'Added a note', set: { notes: 'Hello', edits: [] } })).status, 200);
  now = await row();
  assert.deepEqual(now.edits.map((e) => e.why), ['Wrong price', 'Added a note'], 'earlier reasons stay');
  assert.equal((await lead('GET', 'sync?since=0')).data.data.invoices, undefined);
});

await step('a first password opens nothing until it is replaced', async () => {
  const username = id('new');
  await owner('POST', 'save', { ops: [
    { t: 'settings', set: { start_password: 'testtreeco1' } },
    { t: 'users', id: id('u'), new: true, set: { username, name: 'New Person', role: 'supervisor' }, password: 'testtreeco1' },
  ] });
  const me = client();
  const r = await me('POST', 'login', { username, password: 'testtreeco1' });
  assert.deepEqual([r.status, r.data.me.mustChange], [200, true]);
  for (const [method, path, body] of [['GET', 'sync?since=0'], ['GET', 'export'], ['GET', 'photo/abc/f'], ['POST', 'save', { ops: [] }], ['POST', 'clock', { action: 'in' }], ['POST', 'import', { t: 'clients', rows: [] }]]) {
    const no = await me(method, path, body);
    assert.deepEqual([no.status, no.data?.mustChange], [403, true], path);
  }
  const someone = (await owner('GET', 'sync?since=0')).data.data.users.find((u) => u.role === 'crew');
  assert.equal((await me('POST', 'password', { id: someone.id, password: 'another-pass-1' })).status, 403, 'not someone else’s either');
  for (const bad of ['testtreeco1', 'short', 'TestTreeCo', 'Test Tree Co 2026', 'testtreeco99', `${username}1`]) assert.equal((await me('POST', 'password', { password: bad })).status, 400, bad);
  assert.equal((await me('POST', 'password', { password: 'my own words 7' })).status, 200);
  assert.equal((await me('GET', 'me')).data.me.mustChange, false);
  assert.equal((await me('GET', 'sync?since=0')).status, 200);
  assert.equal((await client()('POST', 'login', { username, password: 'testtreeco1' })).status, 401, 'the first password stops working');
  assert.equal((await me('POST', 'password', { password: 'something else 8' })).status, 403, 'later changes need the current password');
  const row = (await owner('GET', 'sync?since=0')).data.data.users.find((u) => u.username === username);
  assert.equal(row.must_change, 0);
  await owner('POST', 'password', { id: row.id, password: 'given again 9' });
  assert.equal((await client()('POST', 'login', { username, password: 'given again 9' })).data.me.mustChange, true, 'also after a reset');
});

await step('a whole company can be set up once, and never on top of an existing one', async () => {
  const body = { company: 'Second', name: 'Someone', username: id('own'), password: 'starting-1', temporary: true, team: [{ name: 'A', username: id('a'), role: 'owner' }], settings: { company: 'Taken over', start_password: 'starting-1' } };
  assert.equal((await stranger('POST', 'setup', body)).status, 409);
  const now = (await owner('GET', 'sync?since=0')).data.data;
  assert.ok(!now.users.some((u) => u.username === body.team[0].username) && now.settings.company !== 'Taken over');
});

await step('supervisors create crew and crew leads, nobody higher', async () => {
  const make = (role, extra = {}) => ({ ops: [{ t: 'users', id: id('u'), new: true, set: { username: id('by'), name: 'Made By Sup', ...(role ? { role } : {}) }, password: 'starting-1', ...extra }] });
  for (const role of ['crew', 'lead']) assert.equal((await sup2('POST', 'save', make(role))).status, 200, role);
  for (const role of ['supervisor', 'owner', undefined]) assert.equal((await sup2('POST', 'save', make(role))).status, 403, String(role));
  for (const who of [lead, crew]) assert.ok([401, 403].includes((await who('POST', 'save', make('crew'))).status));
  const op = make('crew').ops[0];
  assert.equal((await sup2('POST', 'save', { ops: [op] })).status, 200);
  assert.equal((await sup2('POST', 'save', { ops: [{ t: 'users', id: op.id, set: { role: 'owner' } }] })).status, 403, 'cannot raise them later');
  assert.equal((await sup2('POST', 'save', { ops: [{ t: 'users', id: op.id, new: true, set: { ...op.set, role: 'lead', name: 'X' }, password: 'starting-1' }] })).status, 409, 'nor by sending "new" again');
  assert.equal((await sup2('POST', 'save', { ops: [{ t: 'users', id: op.id, del: true }] })).status, 403);
  assert.equal((await client()('POST', 'login', { username: op.set.username, password: 'starting-1' })).data.me.role, 'crew');
});

await step('the starting password is for the office only and stays out of backups', async () => {
  assert.equal((await owner('GET', 'sync?since=0')).data.data.settings.start_password, 'testtreeco1');
  assert.equal((await sup2('GET', 'sync?since=0')).data.data.settings.start_password, 'testtreeco1');
  assert.equal((await lead('GET', 'sync?since=0')).data.data.settings.start_password, undefined);
  assert.ok(!JSON.stringify((await owner('GET', 'export')).data).includes('testtreeco1'));
  assert.equal((await owner('POST', 'save', { ops: [{ t: 'settings', set: { start_password: 'short' } }] })).status, 400);
  assert.equal((await sup2('POST', 'save', { ops: [{ t: 'settings', set: { start_password: 'another-one-1' } }] })).status, 403);
});

await step('of many people changing the same thing at the same moment, one wins and the rest are told', async () => {
  const c = `c${Date.now().toString(36)}race`;
  assert.equal((await owner('POST', 'save', { ops: [{ t: 'clients', id: c, new: true, set: { name: 'Race', phone: '1' } }] })).status, 200);
  const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => owner('POST', 'save', { ops: [{ t: 'clients', id: c, set: { phone: `phone ${i}` }, was: { phone: '1' } }] })));
  assert.deepEqual(answers.map((r) => r.status).sort(), [200, ...Array(11).fill(409)]);
  const now = (await owner('GET', 'sync?since=0')).data.data.clients.find((x) => x.id === c).phone;
  assert.equal(now, `phone ${answers.findIndex((r) => r.status === 200)}`, 'the one that was told “saved” is what’s there');
  for (const r of answers.filter((x) => x.status === 409)) assert.equal(r.data.conflict?.fields[0].value, now);
});

await step('sending a new record again never undoes what someone else added to it', async () => {
  const c = `c${Date.now().toString(36)}again`;
  const j = `j${Date.now().toString(36)}again`;
  const job = { client_id: c, title: 'Prune', status: 'request', notes: '' };
  const send = (set, extra = {}) => owner('POST', 'save', { ops: [{ t: 'jobs', id: j, new: true, set, ...extra }] });
  const row = async () => (await owner('GET', 'sync?since=0')).data.data.jobs.find((x) => x.id === j);
  await owner('POST', 'save', { ops: [{ t: 'clients', id: c, new: true, set: { name: 'Again' } }] });
  assert.equal((await send(job)).status, 200);
  assert.equal((await send(job)).status, 200, 'the very same thing twice is fine');
  assert.equal((await send({ ...job, title: 'Prune oak' }, { tried: [job] })).status, 200, 'their own correction after a lost answer');
  assert.equal((await row()).title, 'Prune oak');
  assert.equal((await sup2('POST', 'save', { ops: [{ t: 'jobs', id: j, set: { date: '2026-05-05', status: 'scheduled', notes: 'Gate 12' } }] })).status, 200);
  const r = await send({ ...job, title: 'Prune oak' }, { tried: [job] });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /already added/);
  const now = await row();
  assert.deepEqual([now.date, now.status, now.notes], ['2026-05-05', 'scheduled', 'Gate 12']);
});

await step('an invoice marked paid at the same moment as an edit ends up paid, with the total its editor was told', async () => {
  for (let i = 0; i < 8; i++) {
    const c = `c${Date.now().toString(36)}pay${i}`;
    const inv = `i${Date.now().toString(36)}pay${i}`;
    await owner('POST', 'save', { ops: [{ t: 'clients', id: c, new: true, set: { name: 'Race' } }, { t: 'invoices', id: inv, new: true, set: { client_id: c, issued: '2026-05-01', items: [{ d: 'Oak', q: 1, p: 10000 }], tax: 0 } }] });
    const [pay, edit] = await Promise.all([
      owner('POST', 'save', { ops: [{ t: 'invoices', id: inv, set: { status: 'paid', paid: '2026-05-02', paid_how: 'Check' } }] }),
      owner('POST', 'save', { ops: [{ t: 'invoices', id: inv, set: { items: [{ d: 'Oak', q: 1, p: 5000 }] } }] }),
    ]);
    assert.equal(pay.status, 200);
    assert.ok([200, 409].includes(edit.status));
    const row = (await owner('GET', 'sync?since=0')).data.data.invoices.find((x) => x.id === inv);
    assert.deepEqual([row.status, row.total], ['paid', edit.status === 200 ? 5000 : 10000]);
  }
});

for (const [s, name, msg] of results) console.log(`${s === 'ok' ? '✓' : '✗'} ${name}${msg ? ` — ${msg}` : ''}`);
const failed = results.filter(([s]) => s !== 'ok').length;
console.log(failed ? `\n${failed} failed` : `\nall ${results.length} passed`);
process.exit(failed ? 1 : 0);
