// Settings → Import and backup → Print all data (owner): every record on paper or as one PDF,
// in plain tables. Passwords are never included; photos are counted but come with the ZIP backup.
import { html, raw, docNo, fmtDate, fmtClock, fmtHours, iso, money2, placeFull, plural, today, totals } from '../util.js';
import { db, state, services, crews, clients, placesOf, prices, userName, clientName, photosOf, photosOfClient, placeOfJob, invoiceBalance } from '../store.js';
import { jobLabel, roleName, ic, secIcon, toast } from '../ui.js';
import { payState, payLabel } from './job.js';
import { priceText } from './prices.js';

const sorted = (rows, key) => [...rows].sort((a, b) => String(key(a)).localeCompare(String(key(b)), undefined, { numeric: true }));
const names = (list) => (list || []).map((id) => db.users.get(id)?.name).filter(Boolean).join(', ');
const lines = (rec) => html`${(rec.items || []).map((it) => html`<div>${it.d || 'No description'} · ${it.q} × ${money2(it.p)} = ${money2(Math.round(it.q * it.p))}</div>`)}`;
const table = (head, rows) => html`<table><thead><tr>${head.map((h) => html`<th>${h}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${r.map((c) => html`<td>${c ?? ''}</td>`)}</tr>`)}</tbody></table>`;

const PARTS = {
  company: ['Company and settings', () => 1, () => {
    const s = state.settings;
    const facts = [['Company', s.company], ['Address', s.address], ['Phone', s.phone], ['Email', s.email], ['Website', s.website], ['License or tag line', s.license], ['Sales tax', `${s.tax || 0}%`], ['Sales tax outside town', s.tax_out == null ? '' : `${s.tax_out}%`], ['Days to pay', s.due_days], ['Estimates good for', s.estimate_days ? `${s.estimate_days} days` : ''], ['How to pay', s.pay_note], ['Terms', s.terms], ['Invoice message', s.invoice_note], ['Estimate message', s.estimate_note]];
    return html`${table(['Setting', 'Value'], facts.filter(([, v]) => v !== '' && v != null))}
      <h3>Services</h3><p>${services().map((x) => x.name).join(', ')}</p>`;
  }],
  team: ['Team and crews', () => db.users.size, () => html`${table(['Name', 'Username', 'Role', 'Phone', 'Can sign in'], sorted(db.users.values(), (u) => u.name).map((u) => [u.name, u.username, roleName(u.role), u.phone, u.active ? 'Yes' : 'No']))}
      ${crews().length ? html`<h3>Crews</h3>${table(['Crew', 'Members'], crews().map((c) => [c.name, names(c.members)]))}` : ''}`],
  prices: ['Price list', () => db.prices.size, () => table(['Price', 'Service', 'Charge', 'Note'], prices().map((p) => [p.name, db.services.get(p.service_id)?.name || 'Any', priceText(p), p.notes]))],
  clients: ['Clients', () => db.clients.size, () => table(['Client', 'Contact', 'Addresses', 'Services', 'Notes'], clients().map((c) => [
    html`<b>${c.name}</b>${c.status === 'inactive' ? ' (inactive)' : ''}`,
    html`<div>${c.phone}</div><div>${c.email}</div>`,
    html`${placesOf(c.id).map((p) => html`<div>${placeFull(p) || 'No street address'}${p.notes ? ` · ${p.notes}` : ''}</div>`)}`,
    (c.tags || []).map((id) => db.services.get(id)?.name).filter(Boolean).join(', '),
    html`${c.notes}${photosOfClient(c.id).length ? html`<div>${plural(photosOfClient(c.id).length, 'photo')}</div>` : ''}`,
  ]))],
  jobs: ['Jobs and estimates', () => db.jobs.size, () => table(['Job', 'Client and address', 'Work', 'Stage', 'Crew', 'Total'], sorted(db.jobs.values(), (j) => j.no).map((j) => [
    docNo(j.no),
    html`<b>${clientName(j.client_id)}</b><div>${placeFull(placeOfJob(j))}</div>`,
    html`<b>${j.title || db.services.get(j.service_id)?.name || 'Job'}</b>${j.title && j.service_id ? html`<div>${db.services.get(j.service_id)?.name}</div>` : ''}${lines(j)}${j.notes ? html`<div>Note: ${j.notes}</div>` : ''}${photosOf(j.id).length ? html`<div>${plural(photosOf(j.id).length, 'photo')}</div>` : ''}`,
    html`<div>${jobLabel(j)}</div>${j.est_sent ? html`<div>Estimate sent ${fmtDate(j.est_sent)}</div>` : ''}${j.date ? html`<div>${fmtDate(j.date)}${j.time ? ` ${j.time}` : ''}${j.hours ? `, ${j.hours} h` : ''}</div>` : ''}${j.done ? html`<div>Done ${fmtDate(j.done)}</div>` : ''}`,
    names(j.people),
    html`${j.tax ? html`<div>Tax ${j.tax}%</div>` : ''}<b>${money2(j.total)}</b>`,
  ]))],
  invoices: ['Invoices', () => db.invoices.size, () => table(['Invoice', 'Client', 'Lines', 'Dates', 'Status', 'Total'], sorted(db.invoices.values(), (i) => i.no).map((i) => [
    html`${docNo(i.no)}${i.job_id && db.jobs.get(i.job_id) ? html`<div>Job ${docNo(db.jobs.get(i.job_id).no)}</div>` : ''}`,
    clientName(i.client_id),
    html`${lines(i)}${i.notes ? html`<div>Note: ${i.notes}</div>` : ''}${(i.edits || []).map((e) => html`<div>Changed after payment ${fmtDate(iso(new Date(e.at)))} by ${userName(e.by)}: ${e.why} (${money2(e.from)} → ${money2(e.to)})</div>`)}`,
    html`<div>${fmtDate(i.issued)}</div>${i.due ? html`<div>Due ${fmtDate(i.due)}</div>` : ''}`,
    html`<div>${payLabel(i)}</div>${i.status === 'paid' ? html`<div>${i.paid ? fmtDate(i.paid) : ''} ${i.paid_how}</div>` : ''}${payState(i) !== 'paid' && invoiceBalance(i) ? html`<div>Owes ${money2(invoiceBalance(i))}</div>` : ''}`,
    html`${i.tax ? html`<div>Tax ${i.tax}% (${money2(totals(i.items, i.tax).tax)})</div>` : ''}<b>${money2(i.total)}</b>`,
  ]))],
  money: ['Payments brought in and expenses', () => db.receipts.size + db.expenses.size, () => html`
    ${db.receipts.size ? html`<h3>Payments from the old app</h3>${table(['Date', 'Client', 'Invoice', 'Method', 'Amount', 'Fee'], sorted(db.receipts.values(), (r) => r.date || '').map((r) => [r.date ? fmtDate(r.date) : 'No date', r.client_id ? clientName(r.client_id) : '', r.invoice_id ? docNo(db.invoices.get(r.invoice_id)?.no) : '', `${r.method}${r.type === 'refund' ? ' (refund)' : ''}${r.reference ? ` ${r.reference}` : ''}`, money2(r.amount), r.fee ? money2(r.fee) : '']))}` : ''}
    ${db.expenses.size ? html`<h3>Expenses</h3>${table(['Date', 'Category', 'Vendor', 'Note', 'Amount'], sorted(db.expenses.values(), (e) => e.date).map((e) => [fmtDate(e.date), e.category, e.vendor, e.notes, money2(e.amount)]))}` : ''}`],
  hours: ['Hours', () => db.times.size, () => table(['Person', 'Day', 'In', 'Out', 'Hours', 'Note'], sorted(db.times.values(), (t) => `${userName(t.user_id)} ${String(t.start).padStart(15, '0')}`).map((t) => [userName(t.user_id), fmtDate(iso(new Date(t.start))), fmtClock(t.start), t.end ? fmtClock(t.end) : 'Still on the clock', t.end ? fmtHours(t.end - t.start) : '', t.note]))],
};

const chosen = new Set(Object.keys(PARTS));

export function printAllPanel() {
  return html`<section class="panel narrow print-all">
    <header class="panel-head"><h2>${secIcon('print', 'blue')}Print all data</h2></header>
    <p class="muted">Everything in the app, in plain tables. Print it, or choose “Save as PDF” in the print window. Passwords are never included, and photos come with the ZIP backup below.</p>
    <fieldset class="field print-parts"><legend class="sr">What to print</legend>
      ${Object.entries(PARTS).map(([k, [label, count]]) => html`<label class="check"><input type="checkbox" value="${k}" data-change="print-part"${raw(chosen.has(k) ? ' checked' : '')}> ${label}${k === 'company' ? '' : html` <span class="muted">${count()}</span>`}</label>`)}
    </fieldset>
    <button type="button" class="btn primary" data-act="print-all">${ic('print', 18)}<span>Print all data</span></button>
  </section>`;
}

export const printAllChanges = {
  'print-part': (el) => { if (el.checked) chosen.add(el.value); else chosen.delete(el.value); },
};

export const printAllActs = {
  'print-all': () => {
    const parts = Object.entries(PARTS).filter(([k]) => chosen.has(k));
    if (!parts.length) return toast('Tick at least one thing to print.', { kind: 'bad' });
    const host = document.getElementById('print');
    host.innerHTML = String(html`<article class="book">
      <header><h1>${state.settings.company}</h1><p>${parts.length === Object.keys(PARTS).length ? 'All data' : 'Part of the data'}, printed ${fmtDate(today())} by ${state.me.name}. Private: contains client and money details.</p></header>
      ${parts.map(([, [label, count, body]]) => html`<section><h2>${label}${count() > 1 ? ` (${count()})` : ''}</h2>${count() ? body() : html`<p>None yet.</p>`}</section>`)}
    </article>`);
    const title = document.title;
    document.title = `${state.settings.company} - all data ${today()}`;
    window.addEventListener('afterprint', () => {
      host.innerHTML = '';
      document.title = title;
    }, { once: true });
    requestAnimationFrame(() => window.print());
  },
};
