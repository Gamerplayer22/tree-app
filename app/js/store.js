// All company data lives here, in memory, so screens
// open instantly. sync() asks the server only for what changed since last time.
import { appliedAmounts, settlement, finalInvoice } from './balances.js';
import { api } from './api.js';
import { today, byText } from './util.js';

export const TABLES = ['users', 'services', 'crews', 'clients', 'places', 'jobs', 'invoices', 'times', 'photos', 'expenses', 'receipts', 'prices'];
export const state = { me: null, rev: 0, accountRequests: [], passwordRequests: [], settings: {}, v: 0, ready: false, offline: false };
export const db = Object.fromEntries(TABLES.map((t) => [t, new Map()]));

// ---- change notifications ----
const listeners = new Set();
const memo = new Map();
let queued = false;
export const onChange = (fn) => listeners.add(fn);
export function changed() {
  state.v++;
  memo.clear();
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    listeners.forEach((fn) => fn());
  });
}
const cached = (key, make) => {
  if (!memo.has(key)) memo.set(key, make());
  return memo.get(key);
};

// Keep working data in this authenticated tab only. Remove legacy snapshots.
try { indexedDB.deleteDatabase('tree-app'); } catch { /* storage disabled */ }

// ---- talking to the server ----
function apply(data = {}) {
  for (const t of TABLES) {
    for (const row of data[t] || []) {
      if (row.deleted) db[t].delete(row.id);
      else db[t].set(row.id, row);
    }
  }
  if (data.accountRequests) state.accountRequests = data.accountRequests;
  if (data.passwordRequests) state.passwordRequests = data.passwordRequests;
  if (data.settings) Object.assign(state.settings, data.settings);
}

let syncing = null;
let again = false;
export function sync() {
  if (syncing) {
    again = true;
    return syncing;
  }
  syncing = (async () => {
    try {
      const res = await api.get(`sync?since=${state.rev}`);
      const wasOffline = state.offline;
      state.offline = false;
      // A different person, or a new role, sees different data: start over with a full download.
      if (res.me && state.me && (res.me.id !== state.me.id || res.me.role !== state.me.role)) {
        location.reload();
        return;
      }
      if (res.me) state.me = res.me;
      if (res.data) {
        if (res.full) {
          for (const t of TABLES) db[t].clear();
          state.settings = {};
        }
        apply(res.data);
      }
      state.rev = res.rev;
      const first = !state.ready;
      state.ready = true;
      if (res.data || wasOffline || first) {
        changed();
      }
    } catch (err) {
      if (err.status === 0 && !state.offline) {
        state.offline = true;
        changed();
      }
    } finally {
      syncing = null;
      if (again) {
        again = false;
        sync();
      }
    }
  })();
  return syncing;
}

// Throw away what this device has and download everything again (after an import).
export function resync() {
  state.rev = 0;
  return sync();
}

// Saves whose answer never came: they may have worked. Sent along with the next try, so the
// server can tell this person's own earlier version from a change someone else made.
const unsure = new Map();
const keyOf = (op) => `${op.t}/${op.id}`;

export async function save(ops) {
  const list = Array.isArray(ops) ? ops : [ops];
  let res;
  try {
    res = await api.post('save', { ops: list.map((op) => (unsure.has(keyOf(op)) ? { ...op, tried: unsure.get(keyOf(op)) } : op)) });
  } catch (err) {
    if (!err.status || err.status >= 500) {
      for (const op of list) if (op.id && op.set) unsure.set(keyOf(op), [...(unsure.get(keyOf(op)) || []), structuredClone(op.set)].slice(-5));
    }
    throw err;
  }
  for (const op of list) unsure.delete(keyOf(op));
  apply(res.rows);
  changed();
  sync();
  return res.rows;
}

export async function uploadPhoto(form) {
  const res = await api.post('photos', form);
  apply(res.rows);
  changed();
  return res.rows;
}

export async function clock(action, jobId = null) {
  const res = await api.post('clock', { action, job_id: jobId });
  apply(res.rows);
  changed();
  return res.rows;
}

// ---- who am I ----
export const me = () => state.me;
export const role = () => state.me?.role;
export const isOwner = () => state.me?.role === 'owner';
export const isOffice = () => state.me?.role === 'owner' || state.me?.role === 'supervisor';
// Crew lead: runs the day for the whole team (sees every job, starts and finishes any), never prices.
export const isLead = () => state.me?.role === 'lead';
// Who may start, finish and add notes or photos to a job in the field.
export const canWork = (job) => isLead() || isMine(job);

// ---- lookups ----
function groupBy(rows, key, sort) {
  const map = new Map();
  for (const row of rows) {
    const k = row[key];
    if (k == null) continue;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(row);
  }
  if (sort) for (const list of map.values()) list.sort(sort);
  return map;
}
const byDateDesc = (a, b) => String(b.date || '9999').localeCompare(String(a.date || '9999')) || (b.created || 0) - (a.created || 0);
export const byTime = (a, b) => String(a.time || '99').localeCompare(String(b.time || '99')) || String(a.title).localeCompare(String(b.title));

export const services = () => cached('services', () => [...db.services.values()].sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name)));
export const team = () => cached('team', () => [...db.users.values()].filter((u) => u.active).sort(byText('name')));
export const prices = () => cached('prices', () => [...db.prices.values()].sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name)));
export const crews = () => cached('crews', () => [...db.crews.values()].sort(byText('name')));
export const clients = () => cached('clients', () => [...db.clients.values()].sort(byText('name')));
export const placesOf = (clientId) => cached('placesBy', () => groupBy(db.places.values(), 'client_id')).get(clientId) || [];
export const jobsOf = (clientId) => cached('jobsBy', () => groupBy(db.jobs.values(), 'client_id', byDateDesc)).get(clientId) || [];
export function invoiceBalance(i) {
  const now = today();
  if (i.status === 'void' || i.issued > now) return 0;
  const amounts = cached('payments-' + now, () => appliedAmounts(db.receipts.values(), now));
  return settlement(i, amounts, now).amount;
}
export const invoicesOf = (clientId) => cached('invBy', () => groupBy(db.invoices.values(), 'client_id', (a, b) => b.issued.localeCompare(a.issued))).get(clientId) || [];
export const invoicesOfJob = (jobId) => cached('invByJob', () => groupBy(db.invoices.values(), 'job_id')).get(jobId) || [];
export const jobsOn = (day) => cached('jobsByDay', () => groupBy([...db.jobs.values()].filter((j) => j.date && j.status !== 'canceled'), 'date', byTime)).get(day) || [];
const byCreated = (a, b) => (a.created || 0) - (b.created || 0);
export const photosOf = (ownerId) => cached('photosBy', () => groupBy(db.photos.values(), 'owner_id', byCreated)).get(ownerId) || [];
// A client's photos: their own, then every job's (newest job first), skipping removed jobs.
export const photosOfClient = (clientId) => cached(`photosClient:${clientId}`, () => [...db.photos.values()]
  .filter((p) => p.client_id === clientId && (p.owner === 'clients' || db.jobs.has(p.owner_id)))
  .sort((a, b) => (a.owner === 'clients' ? 0 : 1) - (b.owner === 'clients' ? 0 : 1) || b.created - a.created));
export const firstPlace = (clientId) => placesOf(clientId)[0] || null;
export const placeOfJob = (job) => (job.place_id && db.places.get(job.place_id)) || firstPlace(job.client_id);
// The shop: the company's address, where everyone meets and jobs start.
export const shop = () => {
  const { address, shop_lat: lat, shop_lng: lng } = state.settings;
  return address ? { address, lat: lat ?? null, lng: lng ?? null } : null;
};
export const clientName = (id) => db.clients.get(id)?.name || 'Unknown client';
export const userName = (id) => db.users.get(id)?.name || 'Former teammate';
export const openTime = (userId = state.me?.id) => cached(`open:${userId}`, () => [...db.times.values()].find((t) => t.user_id === userId && !t.end) || null);

export function isMine(job) {
  return (job.people || []).includes(state.me?.id);
}

// Jobs this person should see on Home / Schedule: the office sees all, crews see their own.
export function visibleJob(job) {
  return isOffice() || isMine(job);
}

// ---- where each job and client stands: request (red), in process (orange), good (green)
export function jobStage(job) {
  switch (job.status) {
    case 'request':
      return 'request';
    case 'estimate':
      return 'estimate';
    case 'scheduled':
    case 'in_progress':
      return 'process';
    case 'done': {
      if (!isOffice()) return 'good';
      const invs = invoicesOfJob(job.id).filter((i) => i.status !== 'void');
      return !invs.some(finalInvoice) || invs.some(invoiceBalance) ? 'process' : 'good';
    }
    default:
      return null;
  }
}
const RANK = { request: 4, estimate: 3, process: 2, good: 1 };
const worse = (a, b) => (!a || (b && RANK[b] > RANK[a]) ? b : a);

function stages() {
  return cached('stages', () => {
    const byClient = new Map();
    const byPlace = new Map();
    for (const job of db.jobs.values()) {
      const s = jobStage(job);
      if (!s) continue;
      byClient.set(job.client_id, worse(byClient.get(job.client_id), s));
      const place = placeOfJob(job);
      if (place) byPlace.set(place.id, worse(byPlace.get(place.id), s));
    }
    for (const inv of db.invoices.values()) {
      if (!invoiceBalance(inv) || inv.job_id) continue;
      byClient.set(inv.client_id, worse(byClient.get(inv.client_id), 'process'));
      const place = firstPlace(inv.client_id);
      if (place) byPlace.set(place.id, worse(byPlace.get(place.id), 'process'));
    }
    return { byClient, byPlace };
  });
}
export const clientStage = (id) => stages().byClient.get(id) || 'good';
export const placeStage = (id) => stages().byPlace.get(id) || 'good';

// Services a client uses: the ones tagged on the client plus every service of their jobs.
export function clientServices(clientId) {
  return cached('clientSvc', () => {
    const map = new Map();
    for (const c of db.clients.values()) map.set(c.id, new Set(c.tags || []));
    for (const job of db.jobs.values()) {
      if (!job.service_id || job.status === 'canceled') continue;
      if (!map.has(job.client_id)) map.set(job.client_id, new Set());
      map.get(job.client_id).add(job.service_id);
    }
    return map;
  }).get(clientId) || new Set();
}

export function placeServices(place) {
  return cached(`placeSvc`, () => {
    const map = new Map();
    for (const job of db.jobs.values()) {
      if (!job.service_id || job.status === 'canceled') continue;
      const p = placeOfJob(job);
      if (!p) continue;
      if (!map.has(p.id)) map.set(p.id, new Set());
      map.get(p.id).add(job.service_id);
    }
    return map;
  }).get(place.id) || new Set();
}

export const todayKey = () => today();
