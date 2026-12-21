// Two saves at exactly the wrong moment: the second lands after the first has looked at the
// records and before it writes. A real server rarely does this on cue, so the server's own code
// runs here on an in-memory database that lets the test step in right then.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { save } from '../src/data.js';

const folder = new URL('../migrations/', import.meta.url);
async function database() {
  const sql = new DatabaseSync(':memory:');
  for (const f of (await readdir(folder)).filter((x) => x.endsWith('.sql')).sort()) sql.exec(await readFile(new URL(f, folder), 'utf8'));
  let between = null;
  const statement = (text, args = []) => ({
    bind: (...a) => statement(text, a),
    all: async () => ({ results: sql.prepare(text).all(...args) }),
    first: async (col) => { const row = sql.prepare(text).get(...args); return row === undefined ? null : col ? row[col] : row; },
    now: () => ({ results: sql.prepare(text).all(...args) }),
  });
  const DB = {
    prepare: (text) => statement(text),
    // Like D1: all of it or none of it.
    async batch(list) {
      const step = between;
      between = null;
      await step?.();
      sql.exec('BEGIN');
      try {
        const out = list.map((s) => s.now());
        sql.exec('COMMIT');
        return out;
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    },
  };
  const boss = { id: 'uboss', role: 'owner' };
  const put = (...ops) => save({ DB }, boss, ops);
  await put({ t: 'clients', id: 'c1', new: true, set: { name: 'Ann', phone: '1' } }, { t: 'clients', id: 'c2', new: true, set: { name: 'Bo' } },
    { t: 'jobs', id: 'j1', new: true, set: { client_id: 'c2', title: 'Prune' } },
    { t: 'invoices', id: 'i1', new: true, set: { client_id: 'c1', issued: '2026-05-01', items: [{ d: 'Oak', q: 1, p: 10000 }], tax: 0 } });
  return { put, meanwhile: (fn) => { between = fn; }, get: (t, id) => sql.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(id) };
}
const refused = (what, re) => assert.rejects(what, (err) => { assert.equal(err.status, 409); assert.match(err.message, re); return true; });

test('someone else saves the same detail in between: the later one is asked, not obeyed', async () => {
  const { put, meanwhile, get } = await database();
  meanwhile(() => put({ t: 'clients', id: 'c1', set: { phone: 'theirs' } }));
  await assert.rejects(put({ t: 'clients', id: 'c1', set: { phone: 'mine' }, was: { phone: '1' } }), (err) => {
    assert.equal(err.more.conflict.fields[0].value, 'theirs');
    return true;
  });
  assert.equal(get('clients', 'c1').phone, 'theirs');
});

test('someone else saves another detail in between: both are kept', async () => {
  const { put, meanwhile, get } = await database();
  meanwhile(() => put({ t: 'clients', id: 'c1', set: { notes: 'theirs' } }));
  await put({ t: 'clients', id: 'c1', set: { phone: 'mine' }, was: { phone: '1' } });
  assert.deepEqual([get('clients', 'c1').phone, get('clients', 'c1').notes], ['mine', 'theirs']);
});

test('an invoice is marked paid in between: changing it still needs a reason', async () => {
  const { put, meanwhile, get } = await database();
  meanwhile(() => put({ t: 'invoices', id: 'i1', set: { status: 'paid', paid: '2026-05-02' } }));
  await refused(put({ t: 'invoices', id: 'i1', set: { items: [{ d: 'Oak', q: 1, p: 1 }] } }), /paid/);
  assert.equal(get('invoices', 'i1').total, 10000);
});

test('the record is deleted in between: nothing is written to it', async () => {
  const { put, meanwhile, get } = await database();
  meanwhile(() => put({ t: 'jobs', id: 'j1', del: true }));
  await refused(put({ t: 'jobs', id: 'j1', set: { title: 'Typed meanwhile' } }), /removed/);
  assert.equal(get('jobs', 'j1').title, 'Prune');
});

test('the client is deleted in between: nothing is added to them', async () => {
  const { put, meanwhile, get } = await database();
  meanwhile(() => put({ t: 'clients', id: 'c2', del: true }));
  await refused(put({ t: 'places', id: 'p9', new: true, set: { client_id: 'c2', address: '1 Test St' } }), /deleted/);
  assert.equal(get('places', 'p9'), undefined);
});

test('an invoice is made in between: its client and job can’t be deleted', async () => {
  const { put, meanwhile, get } = await database();
  const invoice = (id, more = {}) => ({ t: 'invoices', id, new: true, set: { client_id: 'c2', issued: '2026-05-01', items: [], ...more } });
  meanwhile(() => put(invoice('i2', { job_id: 'j1' })));
  await assert.rejects(put({ t: 'jobs', id: 'j1', del: true }), /has an invoice/);
  assert.equal(get('jobs', 'j1').deleted, 0);
  const again = await database();
  again.meanwhile(() => again.put(invoice('i3')));
  await assert.rejects(again.put({ t: 'clients', id: 'c2', del: true }), /has invoices/);
  assert.equal(again.get('clients', 'c2').deleted, 0);
});
