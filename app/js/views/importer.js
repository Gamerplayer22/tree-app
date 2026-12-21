// Turns a full backup file from the old app (Settings → Download full backup) into Tree App's
// records. Ids are kept, so importing the same file twice updates instead of duplicating.
import { signedPayment } from '../balances.js';
import { iso, totals } from '../util.js';

const PALETTE = ['#1e6a4b', '#257de0', '#c2569b', '#94601c', '#6a4ce2', '#0e7c86', '#b5482b', '#5f6b66', '#8a6d00', '#2f4858'];

const RULES = [
  ['eab', /\beab\b|emerald ash|emamectin|tree-?age|ash (tree )?inject|trunk inject/],
  ['lawn', /lawn|mow|turf|aerat|overseed|grass|dethatch|weed control/],
  ['landscaping', /landscap|mulch|planting|install|shrub bed|hardscape|\bsod\b|edging|bed clean|retaining|paver|irrigation/],
  ['treatments', /phc|plant health|treatment|spray|inject|fertiliz|insect|disease|deep[- ]root|mite|fungicide|soil|dormant oil|growth regulator/],
];

// Which of Tree App's services an imported job belongs to, from its words.
export function serviceMatcher(services) {
  const find = (re) => services.find((s) => re.test(s.name.toLowerCase()))?.id;
  const ids = {
    eab: find(/eab|ash/),
    lawn: find(/lawn|turf|grass/),
    landscaping: find(/landscap/),
    treatments: find(/treat|phc|health|spray/),
    tree: find(/tree work|removal|prun|trim|tree service/) || find(/tree/) || services[0]?.id,
  };
  return (text) => {
    const t = String(text || '').toLowerCase();
    for (const [key, re] of RULES) if (re.test(t) && ids[key]) return ids[key];
    return ids.tree || null;
  };
}

const day = (v) => {
  if (!v) return null;
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const t = Date.parse(s);
  return Number.isFinite(t) ? (s.length > 10 && s.includes('T') ? iso(new Date(t)) : s.slice(0, 10)) : null;
};
const ms = (v) => {
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const hhmm = (v) => {
  const m = String(v || '').match(/(\d{1,2}):(\d{2})/);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
};
const text = (v) => (typeof v === 'string' ? v : v == null ? '' : typeof v === 'number' ? '' : String(v));
const cents = (v) => Math.round((Number(v) || 0) * 100);

function lines(list, fallback) {
  return (Array.isArray(list) ? list : []).map((l) => ({
    d: text(l.description) || text(l.name) || fallback || 'Work',
    q: Number(l.qty) > 0 ? Number(l.qty) : 1,
    p: cents(l.unitPrice ?? l.price ?? l.amount ?? 0),
  }));
}

export function readBackup(raw) {
  let bundle;
  try {
    bundle = JSON.parse(raw);
  } catch {
    throw new Error('That file isn’t a backup file (it isn’t JSON).');
  }
  const data = bundle?.data || bundle;
  if (!data || !Array.isArray(data.clients)) throw new Error('That file doesn’t look like a full backup. In your old app open Settings and choose “Download full backup”.');
  return { company: bundle.company || {}, data };
}

const ROLE = { owner: 'owner', admin: 'supervisor', manager: 'supervisor', office: 'supervisor', billing: 'supervisor', estimator: 'supervisor', lead: 'crew', worker: 'crew' };

// People in the backup, with a suggested role. "me" means: that's the person importing.
export function peopleIn({ data }, me) {
  const users = (data.users || []).filter((u) => !u.deletedAt);
  const myName = (me.name || '').trim().toLowerCase();
  const owners = users.filter((u) => u.role === 'owner');
  return users.map((u) => {
    const isMe = (u.name || '').trim().toLowerCase() === myName || (owners.length === 1 && owners[0].id === u.id && !users.some((x) => (x.name || '').trim().toLowerCase() === myName));
    return { id: u.id, name: u.name || 'Teammate', phone: text(u.phone), oldRole: u.role, choice: isMe ? 'me' : ROLE[u.role] || 'crew', active: u.active !== false };
  });
}

export function convert({ company, data }, { services, people, me }) {
  const svcOf = serviceMatcher(services);
  const live = (rows) => (Array.isArray(rows) ? rows.filter((r) => r && r.id && !r.deletedAt) : []);
  const userMap = new Map();
  for (const p of people) {
    if (p.choice === 'me') userMap.set(p.id, me.id);
    else if (p.choice !== 'skip') userMap.set(p.id, p.id);
  }
  const mapUsers = (ids) => [...new Set((ids || []).map((id) => userMap.get(id)).filter(Boolean))];
  const crewsById = new Map(live(data.crews).map((c) => [c.id, c]));
  const crewPeople = (crewId) => mapUsers(crewsById.get(crewId)?.memberIds || []);
  const out = { users: [], crews: [], clients: [], places: [], jobs: [], invoices: [], expenses: [], receipts: [], times: [], settings: {}, skipped: {} };
  const skip = (what) => { out.skipped[what] = (out.skipped[what] || 0) + 1; };

  // people
  const usedNames = new Set();
  people.forEach((p, i) => {
    if (p.choice === 'me' || p.choice === 'skip') return;
    let base = (p.name.split(/\s+/)[0] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (base.length < 2) base = `${base}user`;
    let username = base;
    for (let n = 2; usedNames.has(username); n++) username = `${base}${n}`;
    usedNames.add(username);
    out.users.push({ id: p.id, username, name: p.name, role: p.choice, phone: p.phone, color: PALETTE[i % PALETTE.length], active: p.active ? 1 : 0 });
  });
  for (const c of live(data.crews)) out.crews.push({ id: c.id, name: text(c.name) || 'Crew', color: /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : '', members: mapUsers(c.memberIds) });

  // clients and their addresses
  const contacts = live(data.contacts);
  for (const c of live(data.clients)) {
    const mine = contacts.filter((x) => x.clientId === c.id);
    const main = mine.find((x) => x.isBillingContact) || mine[0];
    const phone = (main?.phones || []).find((p) => p.primary) || (main?.phones || [])[0];
    const email = (main?.emails || []).find((e) => e.primary) || (main?.emails || [])[0];
    const name = text(c.displayName) || text(c.companyName) || [text(c.firstName), text(c.lastName)].filter(Boolean).join(' ') || text(main?.name) || 'Client';
    const tags = (c.tags || []).filter((t) => typeof t === 'string');
    out.clients.push({
      id: c.id, name,
      phone: text(phone?.display) || text(phone?.number),
      email: text(email?.address),
      notes: [text(c.notes), tags.length ? `Tags: ${tags.join(', ')}` : ''].filter(Boolean).join('\n'),
      tags: [],
      status: c.status === 'inactive' ? 'inactive' : 'active',
      created: ms(c.createdAt) || Date.now(),
    });
  }
  const clientIds = new Set(out.clients.map((c) => c.id));
  for (const p of live(data.properties)) {
    if (!clientIds.has(p.clientId)) { skip('addresses without a client'); continue; }
    const a = p.address || {};
    const lat = Number(a.lat ?? p.lat);
    const lng = Number(a.lng ?? p.lng);
    out.places.push({
      id: p.id, client_id: p.clientId,
      address: [text(a.line1), text(a.line2)].filter(Boolean).join(' '),
      city: text(a.city), state: text(a.region || a.state), zip: text(a.postalCode || a.zip),
      lat: Number.isFinite(lat) && lat !== 0 ? lat : null,
      lng: Number.isFinite(lng) && lng !== 0 ? lng : null,
      notes: [text(p.accessNotes), p.gateCode && !text(p.accessNotes).includes(String(p.gateCode)) ? `Gate code ${p.gateCode}` : '', p.dogOnSite ? 'Dog on site' : '', p.overheadLines ? 'Overhead lines' : '', /^none\b/i.test(text(p.hazards).trim()) ? '' : text(p.hazards)]
        .map((x) => x.trim().replace(/\.+$/, '')).filter(Boolean).join('. '),
    });
  }
  const placeIds = new Set(out.places.map((p) => p.id));
  const placeOk = (id) => (placeIds.has(id) ? id : null);
  const tax = Number(company.taxRate) || 0;

  // jobs
  const quotes = new Map(live(data.quotes).map((q) => [q.id, q]));
  const JOB = { unscheduled: 'scheduled', scheduled: 'scheduled', in_progress: 'in_progress', needs_invoice: 'done', invoiced: 'done', completed: 'done', done: 'done', canceled: 'canceled', cancelled: 'canceled' };
  for (const j of live(data.jobs)) {
    if (!clientIds.has(j.clientId)) { skip('jobs without a client'); continue; }
    const visits = (j.visits || []).filter((v) => v && v.date).sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const status = JOB[j.status] || 'scheduled';
    const next = status === 'done' ? visits[visits.length - 1] : visits.find((v) => v.status !== 'done') || visits[visits.length - 1];
    const others = visits.filter((v) => v !== next).map((v) => day(v.date)).filter(Boolean);
    const items = lines(j.lines, text(j.title));
    const words = [text(j.title), ...(j.lines || []).map((l) => `${text(l.name)} ${text(l.description)}`)].join(' ');
    const quote = quotes.get(j.quoteId);
    out.jobs.push({
      id: j.id, no: text(j.number), client_id: j.clientId, place_id: placeOk(j.propertyId),
      service_id: svcOf(words), title: text(j.title),
      notes: [text(j.notes), others.length ? `Other visit days: ${others.join(', ')}` : ''].filter(Boolean).join('\n'),
      status, items, tax: Number(quote?.taxRate ?? tax) || 0,
      date: day(next?.date), time: hhmm(next?.start), hours: Number(j.estHours) || 0,
      people: mapUsers([...(crewsById.get(next?.crewId)?.memberIds || []), ...(j.assignedUserIds || [])]),
      est_sent: day(quote?.sentAt), done: status === 'done' ? day(next?.date || j.updatedAt) : null,
      created: ms(j.createdAt) || Date.now(),
    });
  }

  // open estimates and new requests become jobs at the start of the line
  const turnedIntoJobs = new Set(live(data.jobs).map((j) => j.quoteId).filter(Boolean));
  for (const q of live(data.quotes)) {
    if (!['draft', 'sent', 'viewed', 'approved'].includes(q.status) || turnedIntoJobs.has(q.id)) continue;
    if (!clientIds.has(q.clientId)) { skip('estimates without a client'); continue; }
    const items = lines(q.lines);
    const words = (q.lines || []).map((l) => `${text(l.name)} ${text(l.description)}`).join(' ');
    out.jobs.push({
      id: q.id, no: text(q.number), client_id: q.clientId, place_id: placeOk(q.propertyId), service_id: svcOf(words),
      title: items[0]?.d || 'Estimate', notes: text(q.notes),
      status: q.status === 'approved' ? 'scheduled' : q.status === 'draft' ? 'request' : 'estimate',
      items, tax: Number(q.taxRate ?? tax) || 0, date: null, time: null, hours: 0, people: [],
      est_sent: day(q.sentAt), done: null, created: ms(q.createdAt) || Date.now(),
    });
  }
  for (const r of live(data.requests)) {
    if (!['new', 'contacted', 'visit_scheduled'].includes(r.status)) continue;
    if (!clientIds.has(r.clientId)) { skip('requests without a client'); continue; }
    const wanted = (r.servicesWanted || []).filter((x) => typeof x === 'string');
    const desc = text(r.description);
    out.jobs.push({
      id: r.id, no: text(r.number), client_id: r.clientId, place_id: placeOk(r.propertyId),
      service_id: svcOf(`${wanted.join(' ')} ${desc}`), title: wanted.join(', ') || desc.slice(0, 80) || 'Request',
      notes: desc, status: 'request', items: [], tax, date: null, time: null, hours: 0, people: [],
      est_sent: null, done: null, created: ms(r.createdAt) || Date.now(),
    });
  }

  // program visits (EAB rounds, plant health care) that aren't part of a job
  const programs = new Map(live(data.programs).map((p) => [p.id, p]));
  for (const v of live(data.visits)) {
    if (v.jobId || v.status === 'skipped' || v.skipped) continue;
    if (!clientIds.has(v.clientId)) { skip('visits without a client'); continue; }
    const prog = programs.get(v.programId);
    const done = v.status === 'done' || Boolean(v.completedAt);
    out.jobs.push({
      id: v.id, no: '', client_id: v.clientId, place_id: placeOk(v.propertyId),
      service_id: svcOf(`${text(v.title)} ${text(prog?.name)} ${text(prog?.serviceLine)}`), title: text(v.title) || text(prog?.name) || 'Visit',
      notes: [text(v.notes), !v.date && v.windowStart ? `Do between ${day(v.windowStart)} and ${day(v.windowEnd)}` : ''].filter(Boolean).join('\n'),
      status: done ? 'done' : 'scheduled', items: v.price ? [{ d: text(v.title) || 'Visit', q: 1, p: cents(v.price) }] : [], tax,
      date: day(v.date), time: hhmm(v.start), hours: Number(v.durationHrs) || 0, people: crewPeople(v.crewId),
      est_sent: null, done: done ? day(v.completedAt || v.date) : null, created: ms(v.createdAt) || Date.now(),
    });
  }
  const jobIds = new Set(out.jobs.map((j) => j.id));

  // The old app may mirror payments on both an invoice and the payments ledger.
  // Match one mirror per entry, preserving separate identical receipts.
  const mirrors = new Map(), ids = new Set(), byInvoice = new Map();
  function payment(p, inv, index) {
    const id = p.id || `legacy_${inv.id}_${index}`;
    const invoice_id = inv?.id || p.invoiceId || null;
    const amount = p.amountCents != null ? Math.round(Number(p.amountCents)) : cents(p.amount);
    const date = day(p.date || p.at || p.createdAt || inv?.paidAt);
    const method = text(p.method || 'manual');
    const type = text(p.type || (amount < 0 ? 'refund' : 'payment'));
    const key = JSON.stringify([invoice_id, date, amount, method, type]);
    const count = mirrors.get(key) || 0;
    if (!inv) mirrors.set(key, count + 1);
    else if (count) { mirrors.set(key, count - 1); return; }
    if (ids.has(id)) return;
    ids.add(id);
    const row = { id, invoice_id, client_id: p.clientId || inv?.clientId || null, date,
      amount, method, type, fee: p.feeCents != null ? Math.round(Number(p.feeCents)) : cents(p.fee), reference: text(p.reference) };
    out.receipts.push(row);
    if (!byInvoice.has(invoice_id)) byInvoice.set(invoice_id, []);
    byInvoice.get(invoice_id).push(row);
  }
  for (const p of live(data.payments)) payment(p);
  for (const e of live(data.expenses)) {
    const date = day(e.date);
    if (!date) { skip('expenses without a date'); continue; }
    out.expenses.push({ id: e.id, date, category: text(e.category || 'Other'), vendor: text(e.vendor),
      amount: e.amountCents != null ? Math.round(Number(e.amountCents)) : cents(e.amount), notes: text(e.notes) });
  }

  // invoices: totals must match the backup to the cent
  const METHOD = { cash: 'Cash', check: 'Check', cheque: 'Check', card: 'Card', credit: 'Card', ach: 'Bank transfer', bank: 'Bank transfer', transfer: 'Bank transfer' };
  const taxExempt = new Set(live(data.clients).filter(c => c.taxExempt).map(c => c.id));
  for (const inv of live(data.invoices)) {
    if (!clientIds.has(inv.clientId)) { skip('invoices without a client'); continue; }
    let items = lines(inv.lines);
    let itax = inv.kind === 'deposit' || taxExempt.has(inv.clientId) ? 0 : Number(inv.taxRate ?? tax) || 0;
    const t = totals(items, itax);
    const discount = inv.discountCents ?? cents(inv.discount);
    const surcharge = inv.surchargeCents ?? cents(inv.surcharge);
    const beforeTax = t.sub - Number(discount) + Number(surcharge);
    const lineTax = items.reduce((sum, line, n) => sum + (inv.lines[n].taxable === false ? 0
      : Math.round(Math.round(line.q * line.p) * itax / 100)), 0);
    const want = inv.totalCents != null && Number.isFinite(Number(inv.totalCents)) ? Math.round(Number(inv.totalCents))
      : inv.total == null ? beforeTax + Number(inv.taxCents ?? lineTax) : cents(inv.total);
    const sourceTax = inv.taxCents != null ? Number(inv.taxCents) : lineTax ? Math.max(0, want - beforeTax) : 0;
    if (discount || surcharge || want !== t.total || sourceTax !== t.tax) {
      if (discount) items.push({ d: 'Discount', q: 1, p: -Number(discount) });
      if (surcharge) items.push({ d: 'Surcharge', q: 1, p: Number(surcharge) });
      if (sourceTax) items.push({ d: 'Sales tax', q: 1, p: sourceTax });
      const diff = want - beforeTax - sourceTax;
      if (diff) items.push({ d: items.length ? 'Adjustment' : 'Work', q: 1, p: diff });
      itax = 0;
    }
    (inv.payments || []).forEach((p, i) => { if (p && !p.deletedAt) payment(p, inv, i); });
    const entries = byInvoice.get(inv.id) || [];
    const paidSoFar = entries.reduce((s, p) => s + signedPayment(p), 0);
    const paid = entries.length ? paidSoFar >= want : inv.status === 'paid';
    const pay = entries.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))[0];
    out.invoices.push({
      id: inv.id, no: text(inv.number), job_id: jobIds.has(inv.jobId) ? inv.jobId : null, client_id: inv.clientId,
      items, tax: itax, issued: day(inv.issueDate || inv.createdAt) || iso(), due: day(inv.dueDate),
      kind: inv.status === 'draft' ? 'draft' : inv.kind || 'final',
      source_tax: sourceTax,
      ledger_paid: paid && entries.length ? 1 : 0,
      status: ['draft', 'void', 'voided', 'canceled', 'cancelled'].includes(inv.status) ? 'void' : paid ? 'paid' : 'unpaid',
      paid: paid ? day(inv.paidAt || pay?.date) : null,
      paid_how: paid ? METHOD[String(pay?.method || '').toLowerCase()] || (typeof pay?.method === 'string' ? pay.method : '') : '',
      notes: '',
    });
  }

  // clocked hours
  for (const te of live(data.timeEntries)) {
    const userId = userMap.get(te.userId);
    const start = ms(te.clockInAt);
    if (!userId || !start) { skip('time entries'); continue; }
    let end = ms(te.clockOutAt);
    if (!end && Date.now() - start > 20 * 36e5) end = Number(te.hours) > 0 ? start + Number(te.hours) * 36e5 : null;
    if (!end && Date.now() - start > 20 * 36e5) { skip('time entries'); continue; }
    out.times.push({ id: te.id, user_id: userId, job_id: jobIds.has(te.jobId) ? te.jobId : null, start, end, note: text(te.note) });
  }

  // company details
  const s = out.settings;
  if (company.name) s.company = text(company.name);
  if (company.phone) s.phone = text(company.phone);
  if (company.email) s.email = text(company.email);
  if (company.address) s.address = text(company.address);
  if (Number.isFinite(Number(company.taxRate))) s.tax = Number(company.taxRate);
  if (company.termsText) s.terms = text(company.termsText).slice(0, 1500);
  if (typeof company.logo === 'string' && company.logo.startsWith('data:image/') && company.logo.length < 140000) s.logo = company.logo;
  return out;
}
