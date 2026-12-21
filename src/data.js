// Records: what each table may hold, who may change it, and how changes reach
// every device (sync), get saved (save), clocked (clock), imported and exported.
import { randomId, hashPassword, passwordProblem } from './auth.js';

export class Bad extends Error {
  constructor(message, status = 400, more = {}) {
    super(message);
    this.status = status;
    this.more = more; // goes along with the message to the screen
  }
}

export const TABLES = ['users', 'services', 'crews', 'clients', 'places', 'jobs', 'invoices', 'times', 'photos', 'expenses', 'receipts', 'prices'];
export const JOB_STATUS = ['request', 'estimate', 'scheduled', 'in_progress', 'done', 'canceled'];
export const JSON_COLS = { clients: ['tags'], crews: ['members'], jobs: ['items', 'people'], invoices: ['items', 'edits'] };
const OFFICE = ['owner', 'supervisor'];
export const REV = "(SELECT v FROM meta WHERE k = 'rev')";

export const DEFAULT_SERVICES = [
  ['Tree work', '#94601c'],
  ['Tree treatments', '#c2569b'],
  ['EAB injections', '#257de0'],
  ['Lawn', '#00b894'],
  ['Landscaping', '#f2a600'],
];

// ---- field rules -----------------------------------------------------------
const ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const USER_RE = /^[A-Za-z0-9._-]{2,40}$/;

const str = (max) => (v) => (v == null ? '' : String(v).trim().slice(0, max));
const num = (min, max, optional = false) => (v) => {
  if (v === '' || v == null) {
    if (optional) return null;
    v = 0;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new Bad('A number is out of range.');
  return n;
};
const int = (min, max, optional = false) => (v) => {
  const n = num(min, max, optional)(v);
  return n == null ? n : Math.round(n);
};
const oneOf = (...values) => Object.assign((v) => {
  if (!values.includes(v)) throw new Bad(`Pick one of: ${values.join(', ')}.`);
  return v;
}, { fallback: values[0] });
const id = (optional = false) => (v) => {
  if (v == null || v === '') {
    if (optional) return null;
    throw new Bad('Something is missing. Refresh and try again.');
  }
  v = String(v);
  if (!ID_RE.test(v)) throw new Bad('Bad reference.');
  return v;
};
const pattern = (re, message, optional = true) => (v) => {
  if (v == null || v === '') {
    if (optional) return null;
    throw new Bad(message);
  }
  if (!re.test(String(v))) throw new Bad(message);
  return String(v);
};
const date = (optional = true) => pattern(/^\d{4}-\d{2}-\d{2}$/, 'Use a real date.', optional);
const time = pattern(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 08:30.');
// Colors are stored as '' when not set (the columns don't allow NULL).
const color = (optional = true) => (v) => pattern(/^#[0-9a-fA-F]{6}$/, 'Pick a color.', optional)(v) ?? '';
const bool = (v) => (v === false || v === 0 || v === '0' ? 0 : 1);
export const has = (obj, key) => typeof key === 'string' && Object.hasOwn(obj, key);
const ids = (v) => {
  const list = Array.isArray(v) ? v : [];
  if (list.length > 60) throw new Bad('Too many selected.');
  return JSON.stringify([...new Set(list.map(String).filter((x) => ID_RE.test(x)))]);
};
const items = (v) => {
  const list = Array.isArray(v) ? v : [];
  if (list.length > 100) throw new Bad('Too many line items.');
  return JSON.stringify(list.map((it) => {
    const q = Number(it?.q);
    const p = Number(it?.p);
    return {
      d: String(it?.d ?? '').trim().slice(0, 300),
      q: Number.isFinite(q) ? Math.round(q * 100) / 100 : 1,
      p: Number.isFinite(p) ? Math.max(-1e9, Math.min(1e9, Math.round(p))) : 0,
    };
  }));
};
const username = (v) => {
  v = String(v ?? '').trim();
  if (!USER_RE.test(v)) throw new Bad('Usernames are 2–40 letters or numbers (no spaces).');
  return v;
};

// What a price is charged per. Keep in step with UNITS in app/js/views/prices.js.
export const PRICE_UNITS = ['each', 'inch', 'foot', 'hour', 'sqft', 'yard', 'visit'];

export const RULES = {
  users: { username, name: str(80), role: oneOf('owner', 'supervisor', 'lead', 'crew'), phone: str(40), color: color(), active: bool },
  services: { name: str(60), color: color(false), sort: int(0, 1000) },
  crews: { name: str(60), color: color(), members: ids },
  clients: { name: str(200), phone: str(40), email: str(120), notes: str(4000), tags: ids, status: oneOf('active', 'inactive') },
  places: { client_id: id(), address: str(200), city: str(80), state: str(40), zip: str(20), lat: num(-90, 90, true), lng: num(-180, 180, true), notes: str(2000) },
  jobs: {
    client_id: id(), place_id: id(true), service_id: id(true), title: str(200), notes: str(4000),
    status: oneOf(...JOB_STATUS), items, tax: num(0, 30), date: date(), time, hours: num(0, 2000),
    people: ids, est_sent: date(), done: date(),
  },
  invoices: {
    job_id: id(true), client_id: id(), items, tax: num(0, 30), issued: date(false), due: date(),
    status: oneOf('unpaid', 'paid', 'void'), paid: date(), paid_how: str(40), notes: str(2000),
  },
  times: { user_id: id(), job_id: id(true), start: int(0, 1e14), end: int(0, 1e14, true), note: str(500) },
  photos: { note: str(300) },
  expenses: { date: date(false), vendor: str(160), category: str(80), amount: int(-1e12, 1e12), notes: str(1000) },
  receipts: { invoice_id: id(true), client_id: id(true), date: date(), amount: int(-1e12, 1e12),
    fee: int(-1e12, 1e12), method: str(60), type: str(40), reference: str(100) },
  prices: { name: str(80), unit: oneOf(...PRICE_UNITS), price: int(0, 1e9), min: int(0, 1e9), service_id: id(true), notes: str(300), sort: int(0, 10000) },
};

export const REQUIRED = {
  users: ['username', 'name', 'role'], services: ['name', 'color'], crews: ['name'], clients: ['name'],
  places: ['client_id'], jobs: ['client_id'], invoices: ['client_id', 'issued'], times: ['user_id', 'start'], photos: [],
  expenses: ['date', 'category', 'amount'], receipts: ['amount'], prices: ['name', 'unit'],
};

export const SETTINGS = {
  company: str(100), phone: str(40), email: str(120), address: str(200), tax: num(0, 30),
  tax_out: num(0, 30, true), // the usual rate outside the home town
  terms: str(1500), pay_note: str(500), due_days: int(0, 120),
  // Invoice editor: extra lines and messages printed on invoices and estimates.
  // Where the shop is on the map: the company address, where everyone meets and jobs start.
  shop_lat: num(-90, 90, true), shop_lng: num(-180, 180, true),
  // What a new account's password starts as; everyone must replace it at their first sign-in.
  start_password: (v) => {
    v = str(200)(v);
    if (v && v.length < 8) throw new Bad('Use at least 8 characters for the starting password.');
    return v;
  },
  website: str(120), license: str(80), invoice_note: str(1000), estimate_note: str(1000), estimate_days: int(1, 365),
  logo: (v) => {
    v = String(v ?? '');
    if (v && !/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(v)) throw new Bad('Use a PNG, JPG, WebP or SVG logo.');
    if (v.length > 140000) throw new Bad('That logo is too big. Use one under 100 KB.');
    return v;
  },
};
const PUBLIC_SETTINGS = ['company', 'phone', 'address', 'email', 'shop_lat', 'shop_lng'];

function cleanFields(t, set) {
  const rules = RULES[t];
  const out = {};
  for (const [key, value] of Object.entries(set || {})) {
    if (!has(rules, key)) continue;
    out[key] = rules[key](value);
  }
  return out;
}

function lineTotal(itemsJson, tax) {
  const list = JSON.parse(itemsJson || '[]');
  const sub = list.reduce((sum, it) => sum + Math.round((Number(it.q) || 0) * (Number(it.p) || 0)), 0);
  return sub + Math.round((sub * (Number(tax) || 0)) / 100);
}

// ---- shaping rows for the person asking ------------------------------------
export function parse(text, fallback) {
  try { return JSON.parse(text); } catch { return fallback; }
}

export function meShape(u) {
  return { id: u.id, username: u.username, name: u.name, role: u.role, phone: u.phone, color: u.color, mustChange: Boolean(u.must_change) };
}

// Crew and crew leads work in the field: no prices, invoices or company money.
export const fieldRole = (u) => u.role === 'crew' || u.role === 'lead';

function shape(t, row, user) {
  if (row.deleted) return { id: row.id, deleted: 1 };
  for (const col of JSON_COLS[t] || []) row[col] = parse(row[col], []);
  if (t === 'users') {
    const out = { id: row.id, name: row.name, role: row.role, phone: row.phone, color: row.color, active: row.active, has_pass: row.pass ? 1 : 0 };
    if (user.role === 'owner') out.username = row.username;
    if (!fieldRole(user)) out.must_change = row.must_change;
    return out;
  }
  if (t === 'receipts' && user.role !== 'owner') delete row.fee;
  if (t === 'jobs' && fieldRole(user)) {
    row.items = row.items.map(({ d, q }) => ({ d, q }));
    delete row.total;
    delete row.tax;
  }
  delete row.rev;
  delete row.deleted;
  return row;
}

// Assigning a crew expands its members into jobs.people. Use the same scope
// for sync, photo reads, and replies to edits, including after reassignment.
const assigned = "SELECT * FROM jobs WHERE deleted = 0 AND EXISTS (SELECT 1 FROM json_each(jobs.people) WHERE value = ?)";
const crewScope = {
  jobs: 'id IN (SELECT id FROM mine)',
  clients: 'id IN (SELECT client_id FROM mine)',
  places: `EXISTS (SELECT 1 FROM mine WHERE mine.client_id = places.client_id
    AND (mine.place_id = places.id OR (mine.place_id IS NULL AND places.id =
      (SELECT p.id FROM places p WHERE p.client_id = mine.client_id AND p.deleted = 0 ORDER BY p.rowid LIMIT 1))))`,
  photos: "owner = 'jobs' AND owner_id IN (SELECT id FROM mine)",
};

function scoped(db, t, user, filter = '1', args = []) {
  if (user.role === 'crew' && crewScope[t]) {
    return db.prepare(`WITH mine AS (${assigned}) SELECT * FROM ${t} WHERE ${crewScope[t]} AND ${filter}`).bind(user.id, ...args);
  }
  return db.prepare(`SELECT * FROM ${t} WHERE ${filter}`).bind(...args);
}

// ---- sync: everything that changed since the device last asked -------------
export async function sync(env, user, since) {
  const db = env.DB;
  const marks = Object.fromEntries((await db.prepare("SELECT k, v FROM meta WHERE k IN ('rev', 'full')").all()).results.map((r) => [r.k, r.v]));
  const { rev } = marks;
  let reset = false;
  // After a restore every device starts over, so nothing it held before stays on screen.
  if (since && since < (marks.full || 0)) since = 0;
  if (since > rev) {
    since = 0;
    reset = true;
  }
  if (since === rev && since > 0) return { rev, me: meShape(user) };
  const crew = user.role === 'crew';
  const field = fieldRole(user);
  // A replacement snapshot drops former assignments and includes previously
  // unchanged addresses when a new job is assigned.
  if (crew) since = 0;
  const tables = TABLES.filter(t => {
    if (t === 'expenses') return user.role === 'owner';
    if (t === 'receipts' || t === 'invoices' || t === 'prices') return !field;
    return true;
  });
  const stmts = tables.map((t) => (field && t === 'times'
    ? db.prepare('SELECT * FROM times WHERE rev > ? AND user_id = ?').bind(since, user.id)
    : scoped(db, t, user, since ? 'rev > ?' : 'deleted = 0', since ? [since] : [])));
  stmts.push(db.prepare('SELECT k, v FROM settings WHERE rev > ?').bind(since));
  const extra = {};
  if (user.role === 'owner') extra.accountRequests = stmts.push(db.prepare('SELECT * FROM account_requests ORDER BY created')) - 1;
  if (user.role === 'owner' || user.role === 'supervisor') {
    extra.passwordRequests = stmts.push(db.prepare(`SELECT r.id, r.user_id, r.created, u.name, u.role FROM password_requests r
      JOIN users u ON u.id = r.user_id WHERE u.deleted = 0 AND u.active = 1 AND u.id != ?
      ${user.role === 'supervisor' ? "AND u.role IN ('crew', 'lead')" : ''} ORDER BY r.created`).bind(user.id)) - 1;
  }
  const results = await db.batch(stmts);
  const out = { rev, me: meShape(user), full: since === 0, reset, data: {} };
  tables.forEach((t, i) => {
    out.data[t] = results[i].results.map((row) => shape(t, row, user));
  });
  const settings = {};
  for (const { k, v } of results[tables.length].results) {
    if (field && !PUBLIC_SETTINGS.includes(k)) continue;
    settings[k] = parse(v, v);
  }
  for (const [key, i] of Object.entries(extra)) out.data[key] = results[i].results;
  out.data.settings = settings;
  return out;
}

// ---- permissions -------------------------------------------------------------
function permit(user, t, action, existing, set, rowId) {
  const role = user.role;
  if (t === 'users') {
    const self = rowId === user.id;
    if (self && action === 'edit') {
      const keys = Object.keys(set);
      if (role === 'owner' && keys.every((k) => ['name', 'phone', 'color', 'username'].includes(k))) return;
      if (keys.every((k) => ['name', 'phone', 'color'].includes(k))) return;
      throw new Bad('You can’t change your own role or turn off your own account.', 403);
    }
    // A supervisor may only set a new password for crew and crew leads (handled in save).
    if (role === 'supervisor' && action === 'add') {
      if (['crew', 'lead'].includes(set.role)) return;
      throw new Bad('Supervisors can add crew and crew leads. Ask the owner to add anyone else.', 403);
    }
    if (role === 'supervisor' && action === 'edit' && !Object.keys(set).length && ['crew', 'lead'].includes(existing?.role)) return;
    if (role !== 'owner') throw new Bad('Only the owner can change the team.', 403);
    if (self && action === 'del') throw new Bad('You can’t delete your own account.', 403);
    return;
  }
  if (t === 'photos') {
    if (action === 'add') throw new Bad('Add photos with the Add photos button.', 403);
    if (!fieldRole(user) || existing?.by === user.id) return;
    throw new Bad('Only the office or whoever took a photo can change it.', 403);
  }
  if (role === 'owner') return;
  if (role === 'supervisor') {
    if (['clients', 'places', 'jobs', 'invoices', 'times'].includes(t)) return;
    throw new Bad('Only the owner can change this.', 403);
  }
  // crew lead: runs the day for the whole team and can log new leads from the field (never prices).
  if (role === 'lead') {
    const keys = Object.keys(set);
    if (t === 'jobs' && action === 'edit' && existing) {
      if (!keys.every((k) => ['status', 'notes', 'done'].includes(k))) throw new Bad('Ask a supervisor to change that.', 403);
      if (set.status && !['scheduled', 'in_progress', 'done'].includes(set.status)) throw new Bad('Ask a supervisor to change that.', 403);
      return;
    }
    if (t === 'jobs' && action === 'add') {
      if (set.status !== 'request' || !keys.every((k) => ['client_id', 'place_id', 'service_id', 'title', 'notes', 'status'].includes(k))) {
        throw new Bad('Crew leads can add a new lead; the office prices and schedules it.', 403);
      }
      return;
    }
    if ((t === 'clients' || t === 'places') && action === 'add') return;
    throw new Bad('Ask a supervisor to change that.', 403);
  }
  // crew: may move their own jobs along (start, finish) and add notes.
  if (t === 'jobs' && action === 'edit' && existing) {
    const people = parse(existing.people, []);
    const keys = Object.keys(set);
    if (!people.includes(user.id)) throw new Bad('That job isn’t assigned to you.', 403);
    if (!keys.every((k) => ['status', 'notes', 'done'].includes(k))) throw new Bad('Ask a supervisor to change that.', 403);
    if (set.status && !['scheduled', 'in_progress', 'done'].includes(set.status)) throw new Bad('Ask a supervisor to change that.', 403);
    return;
  }
  throw new Bad('Ask a supervisor to change that.', 403);
}

const HAS_INVOICE = 'This job already has an invoice.';
// What can't change on a paid invoice without saying why (`reason`), and is then written down.
const PAID_LOCKED = ['items', 'tax', 'issued', 'due', 'notes', 'client_id', 'job_id'];

// ---- save: a list of changes, applied together or not at all ----------------
// Cancels the whole batch it's in unless `sql` holds at that moment: meta.v can't be empty.
export const must = (db, sql, ...args) => db.prepare(`UPDATE meta SET v = CASE WHEN (${sql}) THEN v END WHERE k = 'rev'`).bind(...args);
export const broke = (err) => /NOT NULL.*meta\.v/.test(String(err?.message));
const LIVE_CLIENT = 'EXISTS (SELECT 1 FROM clients WHERE id = ? AND deleted = 0)';

export async function save(env, user, ops, tries = 0) {
  if (!Array.isArray(ops) || !ops.length) throw new Bad('Nothing to save.');
  if (ops.length > 60) throw new Bad('Too many changes at once.');
  const db = env.DB;
  const stmts = [db.prepare("UPDATE meta SET v = v + 1 WHERE k = 'rev'")];
  const touched = {};
  const touch = (t, rowId) => (touched[t] ||= new Set()).add(rowId);
  const firstInvoices = [];
  let approval = null;
  let settingsTouched = false;
  const atEnd = []; // what has to be true once everything is written

  for (const op of ops) {
    const t = op?.t;
    if (t === 'settings') {
      if (user.role !== 'owner') throw new Bad('Only the owner can change company settings.', 403);
      for (const [k, v] of Object.entries(op.set || {})) {
        if (!has(SETTINGS, k)) continue;
        stmts.push(db.prepare(`INSERT INTO settings (k, v, rev) VALUES (?, ?, ${REV}) ON CONFLICT(k) DO UPDATE SET v = excluded.v, rev = excluded.rev`)
          .bind(k, JSON.stringify(SETTINGS[k](v))));
      }
      settingsTouched = true;
      continue;
    }
    if (!has(RULES, t)) throw new Bad('Unknown kind of record.');
    if (t === 'receipts') throw new Bad('Imported transactions are read-only.', 403);
    if (t === 'expenses' && user.role !== 'owner') throw new Bad('Only the owner can manage expenses.', 403);
    const rowId = op.id ? id()(op.id) : randomId();
    const existing = !op.new || op.id ? await scoped(db, t, user, 'id = ? AND deleted = 0', [rowId]).first() : null;
    // "New" with an id that's already here is the same form sent again: the first save worked but
    // its answer got lost on the way. Update that record instead of adding a second one.
    const again = Boolean(op.new && existing);
    const isNew = op.new && !existing;
    if (!op.new && !existing && user.role === 'crew') throw new Bad('This record is unavailable.', 403);
    if (!op.new && !existing) throw new Bad('That was changed or removed by someone else. Refresh and try again.', 409);

    if (op.del) {
      permit(user, t, 'del', existing, {}, rowId);
      stmts.push(...(await deleteStatements(db, t, rowId)));
      touch(t, rowId);
      continue;
    }

    const set = cleanFields(t, op.set);
    if (t === 'invoices' && 'status' in set) set.ledger_paid = 0;
    if (t === 'expenses' && (set.category === '' || set.amount === 0)) throw new Bad('Enter a category and a nonzero amount.');
    if (again) {
      permit(user, t, 'add', null, set, rowId); // only for someone who may add this at all
      for (const k of Object.keys(set)) if (set[k] === existing[k]) delete set[k];
      if (!Object.keys(set).length && op.password == null) {
        touch(t, rowId); // nothing left to change: just answer with the record
        continue;
      }
      try {
        permit(user, t, 'edit', existing, set, rowId);
      } catch {
        throw new Bad('This was already saved. Close this form, and ask the office if something needs changing.', 409);
      }
    } else permit(user, t, isNew ? 'add' : 'edit', existing, set, rowId);

    // `was`: what the form said when it was opened. If someone has changed that since, don't
    // replace their version without asking. (Already the same as mine: a retry, or they agree.)
    // `tried`: what this same form sent before, when no answer came back. That's theirs, not someone else's.
    const was = op.was && typeof op.was === 'object' ? op.was : null;
    if (existing && (was || again)) {
      const lists = JSON_COLS[t] || [];
      const mine = [was, ...(Array.isArray(op.tried) ? op.tried.slice(-10) : [])].filter((x) => x && typeof x === 'object');
      const knew = (k) => mine.some((x) => {
        try { return has(x, k) && RULES[t][k](x[k]) === existing[k]; } catch { return false; }
      });
      const newer = Object.keys(set).filter((k) => (again || has(was, k)) && set[k] !== existing[k] && !knew(k));
      if (newer.length && again) throw new Bad('This was already added, and someone has changed it since. Close this form and open the saved one.', 409);
      if (newer.length) {
        const fields = newer.map((k) => ({
          k, value: lists.includes(k) ? parse(existing[k], []) : existing[k],
          now: ['notes', 'title', 'name', 'phone', 'email', 'address', 'city', 'state', 'zip'].includes(k) ? existing[k] : null,
        }));
        throw new Bad('Someone else changed this while you had it open. Reopen it to see their version.', 409, { conflict: { t, id: rowId, fields } });
      }
    }

    if ('name' in set && !set.name && ['clients', 'services', 'crews', 'users', 'prices'].includes(t)) throw new Bad('Add a name.');
    if (t === 'jobs' || t === 'invoices') {
      if (isNew || 'items' in set || 'tax' in set) {
        if (t === 'invoices' && existing?.source_tax != null &&
          (set.items !== undefined && set.items !== existing.items || set.tax !== undefined && set.tax !== existing.tax)) set.source_tax = null;
        set.total = lineTotal(set.items ?? existing?.items ?? '[]', set.tax ?? existing?.tax ?? 0);
      }
    }
    if (t === 'invoices' && existing?.status === 'paid') {
      const what = PAID_LOCKED.filter((k) => k in set && set[k] !== existing[k]);
      if (what.length) {
        const why = str(500)(op.reason);
        if (!why) throw new Bad('This invoice is paid. Say why you’re changing it.', 409);
        const entry = { at: Date.now(), by: user.id, why, what, from: existing.total, to: set.total ?? existing.total };
        stmts.push(db.prepare("UPDATE invoices SET edits = json_insert(edits, '$[#]', json(?)) WHERE id = ?").bind(JSON.stringify(entry), rowId));
      }
    }
    if (t === 'users') {
      if (op.password != null) {
        // Your own password changes only through /api/password, which asks for the current one.
        if (rowId === user.id) throw new Bad('Change your password in Settings → Your account.', 403);
        const canReset = user.role === 'owner' || (user.role === 'supervisor' && ['crew', 'lead'].includes(isNew ? set.role : existing?.role) && (isNew || !set.role));
        if (!canReset) throw new Bad('Only the owner can set this person’s password.', 403);
        const problem = passwordProblem(op.password);
        if (problem) throw new Bad(problem);
        set.pass = await hashPassword(op.password);
        set.must_change = 1; // they choose their own the first time they sign in
        stmts.push(db.prepare('DELETE FROM password_requests WHERE user_id = ?').bind(rowId));
      }
      const turnedOff = set.active === 0 && existing?.active;
      const newRole = set.role && existing && set.role !== existing.role;
      if (turnedOff || newRole) stmts.push(db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(rowId));
    }

    // Nothing may be added to, or moved to, a client who was deleted meanwhile: it would be on no screen.
    if (['places', 'jobs', 'invoices'].includes(t) && set.client_id && (isNew || set.client_id !== existing.client_id)) {
      const here = ops.some((o) => o?.t === 'clients' && o.id === set.client_id && !o.del);
      if (!here && !await db.prepare(`SELECT ${LIVE_CLIENT} AS ok`).bind(set.client_id).first('ok')) throw new Bad('That client was deleted. The owner can bring them back in Settings, Import and backup.', 409);
      atEnd.push(must(db, LIVE_CLIENT, set.client_id));
    }

    if (isNew) {
      for (const key of REQUIRED[t]) if (set[key] == null || set[key] === '') throw new Bad(`Missing ${key.replace('_id', '')}.`);
      if (t === 'clients') set.created = Date.now();
      if (t === 'jobs') {
        set.created = Date.now();
        set.created_by = user.id;
      }
      const cols = Object.keys(set);
      const values = cols.map((c) => set[c]);
      let extraCols = '';
      let extraVals = '';
      // `first`: the person was told this job has no invoice yet. If someone else has just made
      // one, don't make a second (checked again inside the save, for two at the same moment).
      const noInvoiceYet = "NOT EXISTS (SELECT 1 FROM invoices WHERE job_id = ? AND deleted = 0 AND status != 'void')";
      const first = t === 'invoices' && op.first && set.job_id ? set.job_id : null;
      if (first) {
        firstInvoices.push(rowId);
        if (!(await db.prepare(`SELECT ${noInvoiceYet} AS ok`).bind(first).first('ok'))) throw new Bad(HAS_INVOICE, 409);
      }
      if (t === 'jobs' || t === 'invoices') {
        const counter = t === 'jobs' ? 'job_no' : 'inv_no';
        stmts.push(first
          ? db.prepare(`UPDATE meta SET v = v + 1 WHERE k = '${counter}' AND ${noInvoiceYet}`).bind(first)
          : db.prepare(`UPDATE meta SET v = v + 1 WHERE k = '${counter}'`));
        extraCols = ', no';
        extraVals = `, CAST((SELECT v FROM meta WHERE k = '${counter}') AS TEXT)`;
      }
      const insert = `INSERT INTO ${t} (id, ${cols.join(', ')}${extraCols}, rev)`;
      const params = `?, ${cols.map(() => '?').join(', ')}${extraVals}, ${REV}`;
      if (t === 'users' && op.requestId != null) {
        if (ops.length !== 1 || !set.pass) throw new Bad('Set a password and approve one request at a time.');
        if (user.role !== 'owner') throw new Bad('Only the owner can approve account requests.', 403);
        approval = id()(op.requestId);
        // Create and consume together. A stale or dismissed request cannot create a user.
        stmts.push(db.prepare(`${insert} SELECT ${params} WHERE EXISTS (SELECT 1 FROM account_requests WHERE id = ?)`)
          .bind(rowId, ...values, approval));
        stmts.push(db.prepare('DELETE FROM account_requests WHERE id = ? RETURNING id').bind(approval));
      } else if (first) {
        stmts.push(db.prepare(`${insert} SELECT ${params} WHERE ${noInvoiceYet}`).bind(rowId, ...values, first));
      } else {
        stmts.push(db.prepare(`${insert} VALUES (${params})`).bind(rowId, ...values));
      }
    } else {
      const cols = Object.keys(set);
      if (!cols.length) continue;
      // The checks above looked at `existing`. If it was deleted or one of those fields was saved in
      // the meantime, the whole save stops here and is checked again from the start.
      const seen = cols.filter((k) => has(RULES[t], k) && (again || (was && has(was, k))));
      if (t === 'invoices' && cols.some((k) => PAID_LOCKED.includes(k)) && !seen.includes('status')) seen.push('status');
      stmts.push(must(db, `EXISTS (SELECT 1 FROM ${t} WHERE id = ? AND deleted = 0${seen.map((k) => ` AND ${k} IS ?`).join('')})`, rowId, ...seen.map((k) => existing[k])));
      stmts.push(db.prepare(
        `UPDATE ${t} SET ${cols.map((c) => `${c} = ?`).join(', ')}, rev = ${REV} WHERE id = ?`
      ).bind(...cols.map((c) => set[c]), rowId));
    }
    touch(t, rowId);
  }

  try {
    const result = await db.batch([...stmts, ...atEnd]);
    if (approval && !result.at(-1).results.length) throw new Bad('This request was already handled.', 409);
  } catch (err) {
    const message = String(err?.message);
    if (broke(err)) {
      if (tries < 4) return save(env, user, ops, tries + 1);
      throw new Bad('Someone else is changing this right now. Try again.', 409);
    }
    if (/UNIQUE/.test(message)) throw new Bad(/username/.test(message) ? 'That username is already taken.' : 'This was already saved. Refresh to see it.', 409);
    throw err;
  }
  for (const invoice of firstInvoices) {
    if (!(await db.prepare('SELECT 1 AS ok FROM invoices WHERE id = ?').bind(invoice).first('ok'))) throw new Bad(HAS_INVOICE, 409);
  }
  return readBack(db, user, touched, settingsTouched);
}

async function deleteStatements(db, t, rowId) {
  const out = [db.prepare(`UPDATE ${t} SET deleted = 1, rev = ${REV} WHERE id = ?`).bind(rowId)];
  if (t === 'clients') {
    const n = await db.prepare('SELECT COUNT(*) AS n FROM invoices WHERE client_id = ? AND deleted = 0').bind(rowId).first('n');
    if (n) throw new Bad('This client has invoices, so it can’t be deleted. Mark the client inactive instead.');
    out.push(must(db, 'NOT EXISTS (SELECT 1 FROM invoices WHERE client_id = ? AND deleted = 0)', rowId)); // also not one made this instant
    out.push(db.prepare(`UPDATE places SET deleted = 1, rev = ${REV} WHERE client_id = ? AND deleted = 0`).bind(rowId));
    out.push(db.prepare(`UPDATE jobs SET deleted = 1, rev = ${REV} WHERE client_id = ? AND deleted = 0`).bind(rowId));
    out.push(db.prepare(`UPDATE photos SET deleted = 1, rev = ${REV} WHERE client_id = ? AND deleted = 0`).bind(rowId));
  }
  if (t === 'jobs') {
    const n = await db.prepare('SELECT COUNT(*) AS n FROM invoices WHERE job_id = ? AND deleted = 0').bind(rowId).first('n');
    if (n) throw new Bad('This job has an invoice. Delete or void the invoice first.');
    out.push(must(db, 'NOT EXISTS (SELECT 1 FROM invoices WHERE job_id = ? AND deleted = 0)', rowId));
    out.push(db.prepare(`UPDATE photos SET deleted = 1, rev = ${REV} WHERE owner_id = ? AND deleted = 0`).bind(rowId));
  }
  if (t === 'users') {
    out.push(db.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(rowId));
    out.push(db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(rowId));
  }
  return out;
}

async function readBack(db, user, touched, settingsTouched) {
  const rows = {};
  for (const [t, set] of Object.entries(touched)) {
    const list = [...set];
    const res = await scoped(db, t, user, `id IN (${list.map(() => '?').join(', ')})`, list).all();
    rows[t] = res.results.map((row) => shape(t, row, user));
  }
  if (settingsTouched) {
    const res = await db.prepare('SELECT k, v FROM settings').all();
    rows.settings = Object.fromEntries(res.results.map(({ k, v }) => [k, parse(v, v)]));
  }
  const rev = await db.prepare("SELECT v FROM meta WHERE k = 'rev'").first('v');
  return { rev, rows };
}

// ---- photos: upload (shrunk on the phone first) and view -------------------
const IMAGE = /^image\/(jpeg|webp|png)$/;

export async function addPhoto(env, user, form) {
  if (!env.PHOTOS) throw new Bad('Photo storage isn’t set up yet. See the README (R2 bucket).', 503);
  const owner = form.get('owner');
  const ownerId = id()(form.get('owner_id'));
  if (owner !== 'jobs' && owner !== 'clients') throw new Bad('Add photos to a job or a client.');
  const row = await env.DB.prepare(`SELECT * FROM ${owner} WHERE id = ? AND deleted = 0`).bind(ownerId).first();
  if (!row) throw new Bad('That was removed. Refresh and try again.', 404);
  if (fieldRole(user) && !(owner === 'jobs' && (user.role === 'lead' || parse(row.people, []).includes(user.id)))) {
    throw new Bad('You can add photos to your own jobs.', 403);
  }
  const full = form.get('full');
  const thumb = form.get('thumb');
  if (!(full instanceof File) || !(thumb instanceof File)) throw new Bad('No picture came through. Try again.');
  if (!IMAGE.test(full.type) || !IMAGE.test(thumb.type)) throw new Bad('Use a JPG, PNG or WebP picture.');
  if (full.size > 4e6 || thumb.size > 4e5) throw new Bad('That picture is too big.', 413);
  const photoId = randomId();
  await env.PHOTOS.put(`f/${photoId}`, full.stream(), { httpMetadata: { contentType: full.type } });
  await env.PHOTOS.put(`t/${photoId}`, thumb.stream(), { httpMetadata: { contentType: thumb.type } });
  const n = (v) => Math.max(0, Math.min(20000, Math.round(Number(v) || 0)));
  await env.DB.batch([
    env.DB.prepare("UPDATE meta SET v = v + 1 WHERE k = 'rev'"),
    must(env.DB, `EXISTS (SELECT 1 FROM ${owner} WHERE id = ? AND deleted = 0)`, ownerId), // deleted while the picture was on its way
    env.DB.prepare(`INSERT INTO photos (id, owner, owner_id, client_id, w, h, size, note, by, created, rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${REV})`)
      .bind(photoId, owner, ownerId, owner === 'jobs' ? row.client_id : row.id, n(form.get('w')), n(form.get('h')), full.size, str(300)(form.get('note')), user.id, Date.now()),
  ]).catch(async (err) => {
    await env.PHOTOS.delete([`f/${photoId}`, `t/${photoId}`]); // the two files just added above
    throw broke(err) ? new Bad('That was removed. Refresh and try again.', 404) : err;
  });
  return readBack(env.DB, user, { photos: new Set([photoId]) });
}

export async function photoFile(env, user, photoId, size) {
  if (!env.PHOTOS || !/^[A-Za-z0-9]{6,40}$/.test(photoId) || !['f', 't'].includes(size)) return null;
  const row = await scoped(env.DB, 'photos', user, 'id = ? AND deleted = 0', [photoId]).first();
  if (!row) return null;
  return env.PHOTOS.get(`${size}/${photoId}`);
}

// ---- clock in / out (the server's clock decides the time) ------------------
export async function clock(env, user, body) {
  const db = env.DB;
  const open = await db.prepare('SELECT * FROM times WHERE user_id = ? AND end IS NULL AND deleted = 0 ORDER BY start DESC LIMIT 1').bind(user.id).first();
  const bump = db.prepare("UPDATE meta SET v = v + 1 WHERE k = 'rev'");
  let rowId;
  if (body?.action === 'in') {
    if (open) return readBack(db, user, { times: new Set([open.id]) });
    rowId = randomId();
    const jobId = id(true)(body.job_id);
    if (jobId && user.role === 'crew' && !await scoped(db, 'jobs', user, 'id = ?', [jobId]).first()) {
      throw new Bad('Choose an assigned job.', 403);
    }
    await db.batch([bump, db.prepare(`INSERT INTO times (id, user_id, job_id, start, rev) VALUES (?, ?, ?, ?, ${REV})`).bind(rowId, user.id, jobId, Date.now())]);
  } else if (body?.action === 'out') {
    if (!open) throw new Bad('You aren’t clocked in.');
    rowId = open.id;
    await db.batch([bump, db.prepare(`UPDATE times SET end = ?, rev = ${REV} WHERE id = ?`).bind(Date.now(), rowId)]);
  } else {
    throw new Bad('Clock in or out?');
  }
  return readBack(db, user, { times: new Set([rowId]) });
}

// A value that passes its rule, else the rule's empty value, so one odd field never stops an import.
function safe(rule, v) {
  try { return rule(v); } catch { /* fall through */ }
  try { return rule(undefined); } catch { return rule.fallback; }
}

// ---- import (owner): many rows at once, keeping their ids so a second import updates instead of duplicating
const IMPORT_EXTRA = { jobs: { no: str(40), created: int(0, 1e14) }, invoices: { no: str(40), kind: v => ['deposit', 'progress', 'draft'].includes(v) ? v : 'final',
  ledger_paid: v => v === 1 ? 1 : 0, source_tax: v => v == null ? null : int(0, 1e12)(v) }, clients: { created: int(0, 1e14) } };

export async function importRows(env, user, body) {
  if (user.role !== 'owner') throw new Bad('Only the owner can import.', 403);
  const db = env.DB;
  const t = body?.t;
  const list = body?.rows;
  if (!Array.isArray(list) || list.length > 1000) throw new Bad('Send at most 1000 rows at a time.');
  if (t === 'settings') return save(env, user, [{ t: 'settings', set: list[0] || {} }]);
  if (!has(RULES, t)) throw new Bad('Unknown kind of record.');

  const rules = { ...RULES[t], ...(IMPORT_EXTRA[t] || {}) };
  const cols = Object.keys(rules);
  let taken = null;
  if (t === 'users') {
    const res = await db.prepare('SELECT id, username FROM users').all();
    taken = new Map(res.results.map((r) => [r.username.toLowerCase(), r.id]));
  }
  let skipped = 0;
  let maxNo = 0;
  const rows = [];
  for (const raw of list) {
    try {
      const row = { id: id()(raw.id) };
      for (const c of cols) row[c] = safe(rules[c], raw[c]);
      for (const key of REQUIRED[t]) if (row[key] == null || row[key] === '') throw new Error('missing');
      if (t === 'jobs' || t === 'invoices') {
        row.total = lineTotal(row.items || '[]', row.tax || 0);
        const digits = Number(String(row.no || '').replace(/\D/g, '').slice(-9));
        if (digits > maxNo) maxNo = digits;
      }
      if (t === 'users') {
        let name = row.username;
        for (let n = 2; taken.has(name.toLowerCase()) && taken.get(name.toLowerCase()) !== row.id; n++) name = `${row.username}${n}`;
        row.username = name;
        taken.set(name.toLowerCase(), row.id);
      }
      rows.push(row);
    } catch {
      skipped++;
    }
  }
  if (!rows.length) return { imported: 0, skipped };

  const allCols = ['id', ...cols, ...(t === 'jobs' || t === 'invoices' ? ['total'] : [])];
  const update = allCols.filter((c) => c !== 'id' && !(t === 'users' && c === 'active'));
  // Preserve local settlements on reimport. Imported settlements can be reversed by a refund.
  const sticky = (c) => (t === 'invoices' && ['status', 'paid', 'paid_how', 'ledger_paid'].includes(c)
    ? `${c} = CASE WHEN invoices.status = 'paid' AND invoices.ledger_paid = 0 THEN invoices.${c} ELSE excluded.${c} END`
    : `${c} = excluded.${c}`);
  const stmts = [db.prepare("UPDATE meta SET v = v + 1 WHERE k = 'rev'")];
  // json_each lets one statement insert hundreds of rows; values already passed the rules above.
  const chunk = 250;
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const present = allCols.filter((c) => part.some((r) => r[c] !== undefined));
    stmts.push(db.prepare(
      `INSERT INTO ${t} (${present.join(', ')}, rev, deleted)
       SELECT ${present.map((c) => `json_extract(value, '$.${c}')`).join(', ')}, ${REV}, 0 FROM json_each(?) WHERE true
       ON CONFLICT(id) DO UPDATE SET ${update.filter((c) => present.includes(c)).map(sticky).join(', ')}, rev = excluded.rev`
    ).bind(JSON.stringify(part)));
  }
  if (maxNo) stmts.push(db.prepare(`UPDATE meta SET v = MAX(v, ?) WHERE k = '${t === 'jobs' ? 'job_no' : 'inv_no'}'`).bind(maxNo));
  await db.batch(stmts);
  return { imported: rows.length, skipped };
}

export function setupStatements(db, { company, name, user, pass, ownerId, temporary = 0 }) {
  return [
    db.prepare("UPDATE meta SET v = v + 1 WHERE k = 'rev'"),
    db.prepare(`INSERT INTO users (id, username, name, role, pass, must_change, rev) SELECT ?, ?, ?, 'owner', ?, ?, ${REV} WHERE NOT EXISTS (SELECT 1 FROM users)`)
      .bind(ownerId, user, name, pass, temporary),
    db.prepare(`INSERT INTO settings (k, v, rev) VALUES ('company', ?, ${REV}), ('due_days', '15', ${REV}) ON CONFLICT(k) DO NOTHING`)
      .bind(JSON.stringify(company)),
    db.prepare(
      `INSERT INTO services (id, name, color, sort, rev)
       SELECT column1, column2, column3, column4, ${REV} FROM (VALUES ${DEFAULT_SERVICES.map(() => '(?, ?, ?, ?)').join(', ')})
       WHERE NOT EXISTS (SELECT 1 FROM services)`
    ).bind(...DEFAULT_SERVICES.flatMap(([label, hex], i) => [randomId(), label, hex, i])),
  ];
}

// Setting the app up for a company in one go: its details and everyone's accounts, all starting
// with the same password, which each person must replace. Only alongside a new owner.
export function setupTeam(db, { ownerId, pass, team, settings }) {
  if (!Array.isArray(team) || team.length > 60) throw new Bad('List up to 60 people.');
  const when = 'WHERE EXISTS (SELECT 1 FROM users WHERE id = ?)';
  const people = team.map((p) => {
    const set = cleanFields('users', { username: p?.username, name: p?.name, role: p?.role });
    if (!set.username || !set.name || !set.role) throw new Bad('Everyone needs a name, a username and a role.');
    return db.prepare(`INSERT INTO users (id, username, name, role, pass, must_change, rev) SELECT ?, ?, ?, ?, ?, 1, ${REV} ${when}`)
      .bind(randomId(), set.username, set.name, set.role, pass, ownerId);
  });
  const facts = Object.entries(settings || {}).map(([k, v]) => {
    if (!has(SETTINGS, k)) throw new Bad(`Unknown setting: ${k}.`);
    return db.prepare(`INSERT INTO settings (k, v, rev) SELECT ?, ?, ${REV} ${when} ON CONFLICT(k) DO UPDATE SET v = excluded.v, rev = excluded.rev`)
      .bind(k, JSON.stringify(SETTINGS[k](v)), ownerId);
  });
  return [...people, ...facts];
}

export const rules = { username, str };
export const kinds = { str, int, id, oneOf };
