// Getting data back (owner only): restoring a backup, undoing a restore, and bringing back
// deleted records.
//
// What a restore promises, and how:
// - All or nothing. Everything it writes is one D1 batch (one transaction), which ends by
//   counting the records and adding up the amounts; any mismatch cancels all of it.
// - A safety copy first. The same batch starts by copying what is about to be replaced into
//   restore_rows, so there is never a restore without one. "Undo" puts that copy back.
// - Nothing is erased. Records that aren't in the backup are marked deleted, like any deletion.
//   Photo files go into storage before the batch, and are never overwritten or removed.
// - Accounts stay as they are now. A file can't give anyone access, change a role or a password,
//   or lock anyone out. People missing here are added switched off and without a password.
import { Bad, TABLES, RULES, SETTINGS, JSON_COLS, REQUIRED, REV, kinds, has, parse, must, broke } from './data.js';

export const FORMAT = 2; // backups made before this had no checksum or counters
const { str, int, id, oneOf } = kinds;
const REPLACED = TABLES.filter((t) => t !== 'users');
const PRIVATE_SETTINGS = ['start_password']; // never in a backup, so never changed by one
const LABEL = {
  users: 'Team', services: 'Services', crews: 'Crews', clients: 'Clients', places: 'Addresses', jobs: 'Jobs', invoices: 'Invoices',
  times: 'Hours', photos: 'Photos', expenses: 'Expenses', receipts: 'Payments', prices: 'Prices',
};

// ---- what a backup may hold: every column, checked by the same rules as saving -------------
const when = int(0, 1e14);
const flag = oneOf(0, 1);
const editLog = (v) => {
  if (!Array.isArray(v) || v.some((e) => !e || typeof e !== 'object' || !Number.isFinite(e.at) || typeof e.why !== 'string')) throw new Bad('Bad change log.');
  return JSON.stringify(v);
};
const MORE = {
  users: { must_change: flag },
  clients: { created: when },
  jobs: { no: str(40), total: int(-1e12, 1e12), created: when, created_by: id(true) },
  invoices: {
    no: str(40), total: int(-1e12, 1e12), kind: oneOf('final', 'deposit', 'progress', 'draft'),
    source_tax: int(-1e12, 1e12, true), ledger_paid: flag, edits: editLog,
  },
  photos: {
    owner: oneOf('jobs', 'clients'), owner_id: id(), client_id: id(), w: int(0, 20000), h: int(0, 20000),
    size: int(0, 4e6), by: id(true), created: when,
  },
};
export const COLUMNS = Object.fromEntries(TABLES.map((t) => [t, { id: id(), ...RULES[t], ...MORE[t] }]));
// A column added by a later migration goes here with its default, so older backups still restore:
// ADDED = { jobs: { new_column: '' } }
const ADDED = {};
// The record each of these belongs to has to be in the backup too.
const PARENT = { places: () => ['clients', 'client_id'], jobs: () => ['clients', 'client_id'], invoices: () => ['clients', 'client_id'], photos: (r) => [r.owner, 'owner_id'] };

const trimmed = (v) => JSON.stringify(v, (_, x) => (typeof x === 'string' ? x.trim() : x));

// Rules tidy what people type (cut, round, trim). In a backup nothing may need tidying.
function exact(t, col, rule, value) {
  const list = JSON_COLS[t]?.includes(col);
  const clean = rule(value);
  return trimmed(list ? JSON.parse(clean) : clean) === trimmed(value);
}

// Everything wrong with the records in a backup, in plain words. Empty means it can be restored.
export function problemsIn(data) {
  const problems = [];
  const seen = {};
  for (const t of TABLES) {
    if (!Array.isArray(data?.[t])) problems.push(`${LABEL[t]}: missing from the file`);
    seen[t] = new Set();
  }
  if (!data?.settings || typeof data.settings !== 'object' || Array.isArray(data.settings)) problems.push('Settings: missing from the file');
  if (problems.length) return problems;
  for (const t of Object.keys(data)) if (t !== 'settings' && !TABLES.includes(t)) problems.push(`Unknown kind of record: ${t}`);

  const names = new Set();
  for (const t of TABLES) {
    data[t].forEach((row, i) => {
      const at = `${LABEL[t]}, record ${i + 1}${row?.no || row?.name || row?.title ? ` (${String(row.no || row.name || row.title).slice(0, 40)})` : ''}`;
      if (!row || typeof row !== 'object' || Array.isArray(row)) return problems.push(`${at}: not a record`);
      for (const [col, value] of Object.entries(ADDED[t] || {})) if (!has(row, col)) row[col] = value;
      for (const col of Object.keys(row)) if (!has(COLUMNS[t], col)) problems.push(`${at}: unknown “${col}”`);
      for (const [col, rule] of Object.entries(COLUMNS[t])) {
        if (!has(row, col)) {
          problems.push(`${at}: “${col}” is missing`);
          continue;
        }
        let ok = false;
        try { ok = exact(t, col, rule, row[col]); } catch { /* the rule refused it */ }
        if (!ok) problems.push(`${at}: “${col}” isn’t valid`);
      }
      for (const col of REQUIRED[t]) if (row[col] == null || row[col] === '') problems.push(`${at}: “${col}” is empty`);
      if (seen[t].has(row.id)) problems.push(`${at}: the same record is in the file twice`);
      seen[t].add(row.id);
      if (t === 'users') {
        const name = String(row.username).toLowerCase();
        if (names.has(name)) problems.push(`${at}: two people have the username ${row.username}`);
        names.add(name);
      }
    });
  }
  for (const [t, parentOf] of Object.entries(PARENT)) {
    data[t].forEach((row, i) => {
      const [kind, col] = parentOf(row || {});
      if (row && seen[kind] && !seen[kind].has(row[col])) problems.push(`${LABEL[t]}, record ${i + 1}: belongs to a ${kind === 'jobs' ? 'job' : 'client'} that isn’t in the file`);
    });
  }
  for (const [k, v] of Object.entries(data.settings)) {
    let ok = false;
    try { ok = has(SETTINGS, k) && !PRIVATE_SETTINGS.includes(k) && trimmed(SETTINGS[k](v)) === trimmed(v); } catch { /* refused */ }
    if (!ok) problems.push(`Settings: “${k.slice(0, 40)}” isn’t valid`);
  }
  return problems;
}

export async function checksum(data) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(data)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// The rest of what a restore relies on: when it was saved and the numbering.
export const seal = ({ exported, sum, counters }) => checksum([exported, sum, counters?.job_no, counters?.inv_no]);

export function ownerOnly(user) {
  if (user.role !== 'owner') throw new Bad('Only the owner can bring data back.', 403);
}

const upToDate = (db) => db.prepare('SELECT 1 FROM restores LIMIT 1').first().catch(() => {
  throw new Bad('The database needs its latest update before this works. Restart the app, or see the README.', 503);
});

// The whole file, as it was saved. Stops with a plain sentence; never changes anything.
async function readable(file) {
  if (!file || typeof file !== 'object' || file.app !== 'tree-app' || !file.data) throw new Bad('This isn’t a backup from this app. Choose a ZIP or JSON saved in Settings, Import and backup.');
  if (!file.format) throw new Bad('This backup was made by an older version of the app, without the checks a restore needs. Nothing was changed.');
  if (file.format !== FORMAT) throw new Bad('This backup was made by a newer version of the app. Update the app first. Nothing was changed.');
  if (typeof file.sum !== 'string' || await checksum(file.data) !== file.sum || await seal(file) !== file.seal) throw new Bad('This backup is damaged or was edited, so it can’t be trusted. Try another copy. Nothing was changed.');
  const { counters } = file;
  if (!counters || ![counters.job_no, counters.inv_no].every((n) => Number.isSafeInteger(n) && n >= 0 && n < 1e12)) throw new Bad('This backup has no job and invoice numbering. Nothing was changed.');
  const problems = problemsIn(file.data);
  return { data: file.data, counters, problems };
}

// What is in photo storage now: id → size, for full pictures and thumbnails.
async function stored(env, prefix) {
  const found = new Map();
  let cursor;
  do {
    const page = await env.PHOTOS.list({ prefix, cursor });
    for (const o of page.objects) found.set(o.key.slice(prefix.length), o.size);
    cursor = page.truncated ? page.cursor : null;
  } while (cursor);
  return found;
}
async function photoState(env, photos) {
  if (!photos.length) return { missing: [], different: 0 };
  if (!env.PHOTOS) throw new Bad('Photo storage isn’t set up yet. See the README (R2 bucket).', 503);
  const [full, thumb] = [await stored(env, 'f/'), await stored(env, 't/')];
  return {
    missing: photos.filter((p) => !full.has(p.id) || !thumb.has(p.id)).map((p) => p.id),
    different: photos.filter((p) => full.has(p.id) && full.get(p.id) !== p.size).length,
  };
}

// People in the backup: who is already here (same record, or same username on a new server).
async function matchPeople(db, users) {
  const now = (await db.prepare('SELECT id, username, deleted = 1 AND active = 0 AND pass IS NULL AS unused FROM users').all()).results;
  const byId = new Map(now.map((u) => [u.id, u]));
  const byName = new Map(now.map((u) => [u.username.toLowerCase(), u.id]));
  const alias = new Map();
  const add = [];
  for (const u of users) {
    if (byId.has(u.id)) {
      if (byId.get(u.id).unused) add.push(u); // added by an earlier restore that was undone
      continue;
    }
    const same = byName.get(u.username.toLowerCase());
    if (same) alias.set(u.id, same);
    else add.push(u);
  }
  return { alias, add };
}

const revNow = (db) => db.prepare("SELECT v FROM meta WHERE k = 'rev'").first('v');

// ---- the backup itself: everything in use, without passwords ---------------------------------
export async function exportAll(env, user) {
  if (user.role !== 'owner') throw new Bad('Only the owner can download a backup.', 403);
  const db = env.DB;
  const results = await db.batch([
    // In the order they were added: a client's first address is the one used by default.
    ...TABLES.map((t) => db.prepare(`SELECT * FROM ${t} WHERE deleted = 0 ORDER BY rowid`)),
    db.prepare('SELECT k, v FROM settings ORDER BY k'),
    db.prepare("SELECT k, v FROM meta WHERE k IN ('job_no', 'inv_no')"),
  ]);
  const data = {};
  TABLES.forEach((t, i) => {
    data[t] = results[i].results.map((row) => {
      for (const col of JSON_COLS[t] || []) row[col] = parse(row[col], []);
      delete row.pass;
      delete row.rev;
      delete row.deleted;
      return row;
    });
  });
  data.settings = Object.fromEntries(results[TABLES.length].results.map(({ k, v }) => [k, parse(v, v)]));
  delete data.settings.start_password;
  // `sum` shows a restore that the file is complete and unchanged. `problems` is what would stop
  // this backup from being restored, found now, while the records are still here to fix.
  const file = {
    app: 'tree-app', format: FORMAT, exported: new Date().toISOString(), sum: await checksum(data), seal: '',
    counters: Object.fromEntries(results.at(-1).results.map(({ k, v }) => [k, v])), problems: problemsIn(data).slice(0, 12), data,
  };
  file.seal = await seal(file);
  return file;
}

// ---- step 1: check the file and say what would happen. Changes nothing. --------------------
export async function checkBackup(env, user, body) {
  ownerOnly(user);
  const db = env.DB;
  await upToDate(db);
  const { data, problems } = await readable(body?.file);
  const rev = await revNow(db);
  if (problems.length) return { ok: false, problems: problems.slice(0, 12), problemCount: problems.length };
  const people = await matchPeople(db, data.users);
  const live = await db.batch(REPLACED.map((t) => db.prepare(`SELECT id FROM ${t} WHERE deleted = 0`)));
  const tables = REPLACED.map((t, i) => {
    const file = new Set(data[t].map((r) => r.id));
    const now = live[i].results.map((r) => r.id);
    return { t, label: LABEL[t], backup: file.size, now: now.length, removed: now.filter((x) => !file.has(x)).length };
  });
  const { missing, different } = await photoState(env, data.photos);
  if (different) throw new Bad(`${different} stored photo ${different === 1 ? 'file doesn’t' : 'files don’t'} match this backup. Nothing was changed.`, 409);
  return { ok: true, rev, exported: String(body.file.exported || ''), tables, people: { kept: data.users.length - people.add.length, added: people.add.map((u) => u.name) }, missingPhotos: missing };
}

// ---- step 2: put missing photo files into storage. Existing files are left alone. -----------
const magic = (b) => (b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg'
  : b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 ? 'image/png'
    : String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP' ? 'image/webp' : '');

export async function restorePhoto(env, user, form) {
  ownerOnly(user);
  if (!env.PHOTOS) throw new Bad('Photo storage isn’t set up yet. See the README (R2 bucket).', 503);
  const photoId = String(form.get('id'));
  if (!/^[A-Za-z0-9]{6,40}$/.test(photoId)) throw new Bad('Bad photo reference.');
  const files = [];
  for (const [size, max] of [['f', 4e6], ['t', 4e5]]) {
    const file = form.get(size);
    if (!(file instanceof File) || !file.size || file.size > max) throw new Bad('A photo in the backup is missing or too big.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const contentType = magic(bytes);
    if (!contentType) throw new Bad('A photo in the backup isn’t a picture.');
    files.push([`${size}/${photoId}`, bytes, contentType]);
  }
  for (const [key, bytes, contentType] of files) {
    if (!(await env.PHOTOS.head(key))) await env.PHOTOS.put(key, bytes, { httpMetadata: { contentType } });
  }
  return { ok: true };
}

// ---- step 3: the restore, in one transaction ------------------------------------------------
// A row as JSON, in pieces because D1 allows 32 arguments per function.
function rowJson(cols) {
  const parts = [];
  for (let i = 0; i < cols.length; i += 12) parts.push(`json_object(${cols.slice(i, i + 12).map((c) => `'${c}', ${c}`).join(', ')})`);
  return parts.reduce((all, part) => `json_patch(${all}, ${part})`);
}
const columnsOf = (t) => Object.keys(COLUMNS[t]);

// The start of every restore: stop if anything changed since the check, then copy what's here.
function safetyCopy(db, { id: restoreId, rev, user, source, exported, added }) {
  const counts = `json_object(${REPLACED.map((t) => `'${t}', (SELECT COUNT(*) FROM ${t} WHERE deleted = 0)`).join(', ')})`;
  return [
    // v can't be NULL, so a different number here cancels the whole batch.
    db.prepare("UPDATE meta SET v = CASE WHEN v = ? THEN v + 1 END WHERE k = 'rev'").bind(rev),
    db.prepare(`INSERT INTO restores (id, created, by, source, exported, added, counts) SELECT ?, ?, ?, ?, ?, ?, ${counts}`)
      .bind(restoreId, Date.now(), user.id, source, exported, added),
    ...REPLACED.map((t) => db.prepare(`INSERT INTO restore_rows (restore_id, t, id, row) SELECT ?, '${t}', id, ${rowJson(columnsOf(t))} FROM ${t} WHERE deleted = 0`).bind(restoreId)),
    db.prepare(`INSERT INTO restore_rows (restore_id, t, id, row) SELECT ?, 'settings', k, json_object('v', v) FROM settings WHERE k NOT IN (${PRIVATE_SETTINGS.map((k) => `'${k}'`)})`).bind(restoreId),
  ];
}
const clear = (db) => [
  ...REPLACED.map((t) => db.prepare(`UPDATE ${t} SET deleted = 1, rev = ${REV} WHERE deleted = 0`)),
  db.prepare(`DELETE FROM settings WHERE k NOT IN (${PRIVATE_SETTINGS.map((k) => `'${k}'`)})`),
];
// The end of every restore: every device downloads everything again, and the result has to add up.
const everyDevice = (db) => db.prepare(`INSERT INTO meta (k, v) VALUES ('full', ${REV}) ON CONFLICT(k) DO UPDATE SET v = excluded.v`);
function mustMatch(db, restoreId, facts) {
  return facts.map(([sql, ...want]) => db.prepare(`UPDATE restores SET created = CASE WHEN (${sql}) THEN created END WHERE id = ?`).bind(...want, restoreId));
}

async function commit(db, restoreId, stmts) {
  try {
    await db.batch(stmts);
  } catch (err) {
    const message = String(err?.message);
    if (await done(db, restoreId)) return; // the same request, sent twice: the other one did it
    if (/meta\.v/.test(message)) throw new Bad('Someone changed something since you checked the file. Check it again. Nothing was changed.', 409);
    console.error(err);
    throw new Bad('The restore didn’t finish, so all of it was canceled. Everything is as it was before.', 500);
  }
}
const done = (db, restoreId) => db.prepare('SELECT 1 AS ok FROM restores WHERE id = ?').bind(restoreId).first('ok');

export async function restoreBackup(env, user, body) {
  ownerOnly(user);
  const db = env.DB;
  const restoreId = id()(body?.id);
  if (await done(db, restoreId)) return { ok: true, id: restoreId }; // its answer got lost on the way
  if (body.confirm !== 'RESTORE') throw new Bad('Type RESTORE to confirm.');
  if (!Number.isSafeInteger(body.rev)) throw new Bad('Check the backup first.');
  const { data, counters, problems } = await readable(body.file);
  if (problems.length) throw new Bad(`This backup has ${problems.length} problem${problems.length === 1 ? '' : 's'}, starting with: ${problems[0]}. Nothing was changed.`);
  const { missing, different } = await photoState(env, data.photos);
  if (missing.length || different) throw new Bad(`${missing.length + different} photo files aren’t in place. Nothing was changed.`, 409);

  const { alias, add } = await matchPeople(db, data.users);
  const who = (v) => alias.get(v) ?? v;
  const many = (list) => [...new Set(list.map(who))];
  const remap = {
    jobs: (r) => ({ ...r, people: many(r.people), created_by: who(r.created_by) }),
    crews: (r) => ({ ...r, members: many(r.members) }),
    times: (r) => ({ ...r, user_id: who(r.user_id) }),
    photos: (r) => ({ ...r, by: who(r.by) }),
    invoices: (r) => ({ ...r, edits: r.edits.map((e) => ({ ...e, by: who(e.by) })) }),
  };
  const ready = (t) => data[t].map((r) => {
    const row = remap[t] ? remap[t](r) : { ...r };
    for (const col of JSON_COLS[t] || []) row[col] = JSON.stringify(row[col]);
    return row;
  });

  const stmts = safetyCopy(db, { id: restoreId, rev: body.rev, user, source: 'backup', exported: String(body.file.exported || '').slice(0, 40), added: JSON.stringify(add.map((u) => u.id)) });
  stmts.push(...clear(db));
  for (const u of add) {
    stmts.push(db.prepare(`INSERT INTO users (id, username, name, role, phone, color, active, must_change, rev) VALUES (?, ?, ?, ?, ?, ?, 0, 1, ${REV})
      ON CONFLICT(id) DO UPDATE SET deleted = 0, rev = excluded.rev`)
      .bind(u.id, u.username, u.name, u.role, u.phone, u.color));
  }
  for (const t of REPLACED) stmts.push(...upserts(db, t, ready(t)));
  for (const [k, v] of Object.entries(data.settings)) stmts.push(db.prepare(`INSERT INTO settings (k, v, rev) VALUES (?, ?, ${REV})`).bind(k, JSON.stringify(v)));
  // Numbers only go up, so a number that's already on paper is never used again.
  for (const [k, t] of [['job_no', 'jobs'], ['inv_no', 'invoices']]) {
    const top = data[t].reduce((max, r) => Math.max(max, Number(String(r.no).replace(/\D/g, '').slice(-9)) || 0), counters[k]);
    stmts.push(db.prepare(`UPDATE meta SET v = MAX(v, ?) WHERE k = '${k}'`).bind(top));
  }
  stmts.push(everyDevice(db), ...mustMatch(db, restoreId, [
    ...REPLACED.map((t) => [`(SELECT COUNT(*) FROM ${t} WHERE deleted = 0) = ?`, data[t].length]),
    ...['jobs', 'invoices'].map((t) => [`(SELECT COALESCE(SUM(total), 0) FROM ${t} WHERE deleted = 0) = ?`, data[t].reduce((n, r) => n + r.total, 0)]),
    ...['expenses', 'receipts'].map((t) => [`(SELECT COALESCE(SUM(amount), 0) FROM ${t} WHERE deleted = 0) = ?`, data[t].reduce((n, r) => n + r.amount, 0)]),
  ]));
  await commit(db, restoreId, stmts);
  return { ok: true, id: restoreId };
}

// Writes rows as JSON lists; one bound value may hold at most 2 MB.
function upserts(db, t, rows) {
  const cols = columnsOf(t);
  const sql = `INSERT INTO ${t} (${cols.join(', ')}, rev, deleted)
    SELECT ${cols.map((c) => `json_extract(value, '$.${c}')`).join(', ')}, ${REV}, 0 FROM json_each(?) WHERE true
    ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}, rev = excluded.rev, deleted = 0`;
  const out = [];
  let part = [];
  let size = 0;
  const flush = () => { if (part.length) out.push(db.prepare(sql).bind(`[${part.join(',')}]`)); part = []; size = 0; };
  const bytes = new TextEncoder();
  for (const row of rows) {
    const text = JSON.stringify(row);
    const n = bytes.encode(text).length;
    if (size + n > 1e6 || part.length >= 500) flush();
    part.push(text);
    size += n + 1;
  }
  flush();
  return out;
}

// ---- undo a restore: put its safety copy back (which first makes a safety copy of its own) ---
export async function undoRestore(env, user, body) {
  ownerOnly(user);
  const db = env.DB;
  const restoreId = id()(body?.id);
  if (await done(db, restoreId)) return { ok: true, id: restoreId };
  const target = await db.prepare('SELECT * FROM restores WHERE id = ?').bind(id()(body.restore)).first();
  if (!target) throw new Bad('That safety copy isn’t here anymore.', 404);
  const latest = await db.prepare('SELECT id FROM restores ORDER BY created DESC, rowid DESC LIMIT 1').first('id');
  if (latest !== target.id) throw new Bad('Only the latest restore can be undone. Refresh to see it.', 409);
  const counts = parse(target.counts, {});
  const stmts = safetyCopy(db, { id: restoreId, rev: await revNow(db), user, source: target.source === 'undo' ? 'redo' : 'undo', exported: target.exported, added: target.added });
  stmts.push(...clear(db));
  // People the restore added go again, unless someone has given them access since. Undoing an undo adds them back.
  stmts.push(db.prepare(`UPDATE users SET deleted = ?, rev = ${REV} WHERE active = 0 AND pass IS NULL AND id IN (SELECT value FROM json_each(?))`)
    .bind(target.source === 'undo' ? 0 : 1, target.added));
  for (const t of REPLACED) {
    const cols = columnsOf(t);
    stmts.push(db.prepare(`INSERT INTO ${t} (${cols.join(', ')}, rev, deleted)
      SELECT ${cols.map((c) => `json_extract(row, '$.${c}')`).join(', ')}, ${REV}, 0 FROM restore_rows WHERE restore_id = ? AND t = '${t}'
      ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}, rev = excluded.rev, deleted = 0`).bind(target.id));
  }
  stmts.push(db.prepare(`INSERT INTO settings (k, v, rev) SELECT id, json_extract(row, '$.v'), ${REV} FROM restore_rows WHERE restore_id = ? AND t = 'settings'`).bind(target.id));
  stmts.push(everyDevice(db), ...mustMatch(db, restoreId, REPLACED.map((t) => [`(SELECT COUNT(*) FROM ${t} WHERE deleted = 0) = ?`, counts[t]])));
  await commit(db, restoreId, stmts);
  return { ok: true, id: restoreId };
}

// ---- deleted records ------------------------------------------------------------------------
const CAN_RETURN = ['clients', 'places', 'jobs', 'invoices', 'photos', 'times', 'expenses', 'prices', 'crews', 'services', 'users'];
const SHOWN = 100;

// Deleting a client or a job takes its addresses, jobs and photos along in the same change, so
// they share its `rev`. They come back with it, and aren't listed on their own.
const WITH = {
  clients: ['places', 'jobs', 'photos'].map((t) => [t, 'client_id']),
  jobs: [['photos', 'owner_id']],
};

export async function recoverable(env, user) {
  ownerOnly(user);
  const db = env.DB;
  const sql = {
    clients: 'name', places: "address || CASE WHEN city != '' THEN ', ' || city ELSE '' END", jobs: "'#' || no || ' ' || title", invoices: "'#' || no",
    photos: 'note', times: 'id', expenses: "category || ' ' || vendor", prices: 'name', crews: 'name', services: 'name', users: 'name',
  };
  const alone = {
    places: 'NOT EXISTS (SELECT 1 FROM clients c WHERE c.id = x.client_id AND c.deleted = 1 AND c.rev = x.rev)',
    jobs: 'NOT EXISTS (SELECT 1 FROM clients c WHERE c.id = x.client_id AND c.deleted = 1 AND c.rev = x.rev)',
    photos: `NOT EXISTS (SELECT 1 FROM clients c WHERE c.id = x.client_id AND c.deleted = 1 AND c.rev = x.rev)
      AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = x.owner_id AND j.deleted = 1 AND j.rev = x.rev)`,
  };
  const extra = {
    clients: `, (SELECT COUNT(*) FROM jobs j WHERE j.client_id = x.id AND j.deleted = 1 AND j.rev = x.rev) AS jobs`,
    places: ', (SELECT name FROM clients c WHERE c.id = x.client_id) AS client', jobs: ', (SELECT name FROM clients c WHERE c.id = x.client_id) AS client, date',
    invoices: ', (SELECT name FROM clients c WHERE c.id = x.client_id) AS client, total, issued AS date', photos: ', (SELECT name FROM clients c WHERE c.id = x.client_id) AS client, created',
    times: ', (SELECT name FROM users u WHERE u.id = x.user_id) AS client, start, end', expenses: ', amount AS total, date',
  };
  await upToDate(db);
  const results = await db.batch([
    ...CAN_RETURN.map((t) => db.prepare(`SELECT id, rev, ${sql[t]} AS name${extra[t] || ''} FROM ${t} x WHERE deleted = 1${alone[t] ? ` AND ${alone[t]}` : ''} ORDER BY rev DESC, rowid DESC LIMIT ${SHOWN + 1}`)),
    db.prepare('SELECT r.id, r.created, r.source, r.exported, r.counts, u.name AS by FROM restores r LEFT JOIN users u ON u.id = r.by ORDER BY r.created DESC, r.rowid DESC LIMIT 1'),
  ]);
  const all = CAN_RETURN.flatMap((t, i) => results[i].results.map((r) => ({ t, ...r }))).sort((a, b) => b.rev - a.rev);
  const last = results.at(-1).results[0];
  return {
    deleted: all.slice(0, SHOWN).map(({ rev, ...r }) => r), more: all.length > SHOWN,
    restore: last ? { ...last, counts: parse(last.counts, {}) } : null,
  };
}

export async function bringBack(env, user, body) {
  ownerOnly(user);
  const db = env.DB;
  const t = body?.t;
  if (!CAN_RETURN.includes(t)) throw new Bad('Choose something to bring back.');
  const row = await db.prepare(`SELECT * FROM ${t} WHERE id = ?`).bind(id()(body.id)).first();
  if (!row) throw new Bad('That isn’t here anymore.', 404);
  if (!row.deleted) return { ok: true }; // already back
  const live = (kind, rowId) => db.prepare(`SELECT 1 AS ok FROM ${kind} WHERE id = ? AND deleted = 0`).bind(rowId).first('ok');
  if (row.client_id && ['places', 'jobs', 'invoices', 'photos'].includes(t) && !await live('clients', row.client_id)) throw new Bad('Its client is deleted too. Bring the client back first.', 409);
  if (t === 'photos') {
    if (!await live(row.owner, row.owner_id)) throw new Bad('Its job is deleted too. Bring the job back first.', 409);
    if (!env.PHOTOS || !await env.PHOTOS.head(`f/${row.id}`)) throw new Bad('This picture was erased from storage, so only a backup has it.', 410);
  }
  const back = (kind, where, ...args) => db.prepare(`UPDATE ${kind} SET deleted = 0, rev = ${REV} WHERE deleted = 1 AND ${where}`).bind(...args);
  const stmts = [db.prepare("UPDATE meta SET v = v + 1 WHERE k = 'rev'")];
  for (const [kind, col] of WITH[t] || []) stmts.push(back(kind, `${col} = ? AND rev = ?`, row.id, row.rev));
  if (t === 'invoices' && row.job_id) {
    if (!await live('jobs', row.job_id)) throw new Bad('Its job is deleted too. Bring the job back first.', 409);
    // A job has one invoice in use at a time unless someone chose otherwise when making it.
    if (row.status !== 'void' && row.kind === 'final' && await db.prepare("SELECT 1 AS ok FROM invoices WHERE job_id = ? AND deleted = 0 AND status != 'void' AND kind = 'final'").bind(row.job_id).first('ok')) {
      throw new Bad('This job has another invoice now. Delete or void that one first.', 409);
    }
  }
  stmts.push(back(t, 'id = ?', row.id)); // people come back switched off: deleting did that
  // Its client, job or people may be deleted at this very moment: then nothing comes back.
  for (const [kind, rowId] of [['clients', t !== 'clients' && row.client_id], [t === 'photos' ? row.owner : 'jobs', t === 'photos' ? row.owner_id : t === 'invoices' && row.job_id]]) {
    if (rowId) stmts.push(must(db, `EXISTS (SELECT 1 FROM ${kind} WHERE id = ? AND deleted = 0)`, rowId));
  }
  await db.batch(stmts).catch((err) => { throw broke(err) ? new Bad('Something else changed at the same moment. Try again.', 409) : err; });
  return { ok: true };
}

