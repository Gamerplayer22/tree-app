// Saving an edit without undoing what someone else changed while the form was open.
// changes() picks out what this person really changed, with what it said when they started (`was`).
// The server refuses to replace something newer; saveEdits() then asks, showing the newer text.
import { db, save, sync } from './store.js';
import { fmtDate } from './util.js';
import { confirmBox } from './ui.js';

const NAMES = {
  notes: 'notes', title: 'title', items: 'lines', tax: 'tax', people: 'crew', date: 'day', time: 'time', hours: 'hours', status: 'stage',
  client_id: 'client', place_id: 'address', service_id: 'service', name: 'name', phone: 'phone number', email: 'email', tags: 'services',
  start: 'start time', end: 'end time', note: 'note', price: 'price', min: 'minimum charge', unit: 'unit', username: 'username', role: 'role', active: 'sign-in switch', color: 'color',
  lat: 'map spot', lng: 'map spot', done: 'finish date', paid: 'payment date', paid_how: 'payment method', members: 'crew', category: 'category', amount: 'amount', vendor: 'vendor',
  address: 'street', city: 'city', state: 'state', zip: 'ZIP', issued: 'invoice date', due: 'due date',
};
const STAGES = { request: 'Request', estimate: 'Estimate', scheduled: 'Scheduled', in_progress: 'Working', done: 'Done', canceled: 'Canceled', paid: 'Paid', unpaid: 'Unpaid', void: 'Void' };
const shown = ({ k, value, now }) => (now != null ? now : k === 'status' ? STAGES[value] : ['date', 'due', 'issued', 'done', 'paid'].includes(k) && value ? fmtDate(value) : null);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// `record`: the saved record, for forms that show a value differently from how it's kept (14:05, 9.50).
export function changes(before, after, record = before) {
  const keys = Object.keys(after).filter((k) => !same(before[k], after[k]));
  const pick = (from) => Object.fromEntries(keys.map((k) => [k, from[k] ?? null]));
  return { set: pick(after), was: pick(record) };
}

// True once saved; false if they chose to go back to the form (which stays as it is).
export async function saveEdits(ops) {
  for (;;) {
    try {
      await save(ops);
      return true;
    } catch (err) {
      const hit = err.data?.conflict;
      const op = hit && (Array.isArray(ops) ? ops : [ops]).find((o) => o.t === hit.t && o.id === hit.id && o.was);
      if (!op) throw err;
      const what = [...new Set(hit.fields.map((f) => NAMES[f.k] || f.k))].join(' and ');
      const now = hit.fields.filter((f) => shown(f) != null).map((f) => (shown(f) ? `Now: “${shown(f)}”` : `The ${NAMES[f.k] || f.k} is now empty.`)).join('\n');
      const mine = await confirmBox(`Someone else changed the ${what} while you had this open.`, {
        yes: 'Replace with mine', no: 'Go back', danger: true, detail: now || 'Go back and reopen this to see their version.',
      });
      if (!mine) {
        sync(); // show theirs
        return false;
      }
      // They've seen exactly this version. If it changes yet again, ask again.
      for (const f of hit.fields) op.was[f.k] = f.value;
    }
  }
}

// One-tap changes (Start, Mark paid, a new day): asks if the record isn't what this screen shows.
export function update(t, id, set) {
  const row = db[t].get(id) || {};
  return saveEdits({ t, id, set, was: Object.fromEntries(Object.keys(set).map((k) => [k, row[k] ?? null])) });
}
