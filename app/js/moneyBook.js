// Tree App Money Map: open balances, billed, collected and cash flow. All amounts are integer cents.
import { signedPayment, appliedAmounts, settlement, finalInvoice } from './balances.js';
import { iso as localISODate, docNo, totals } from './util.js';

// Use calendar days, so a DST change never moves a record into a different aging bucket.
const day = date => Date.parse(date + 'T00:00:00Z') / 86400000;
const offset = (date, n) => new Date((day(date) + n) * 86400000).toISOString().slice(0, 10);
function dateOf(value) {
  const s = String(value || '');
  if (s.includes('T') && Number.isFinite(Date.parse(s))) return localISODate(new Date(s));
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(day(s)) && offset(s, 0) === s ? s : '';
}
export const sumRows = rows => rows.reduce((total, row) => total + row.amount, 0);
const byDate = (a, b) => b.date.localeCompare(a.date);
const byAmount = (a, b) => b.amount - a.amount;

export function moneyBook(db, today) {
  const client = id => db.clients.get(id)?.name || 'Unknown client';
  const open = [], ready = [], revenue = [], receipts = [], spending = [], states = new Map();
  const billedJobs = new Set(), applied = appliedAmounts(db.receipts.values(), today);
  const transaction = (invoice, payment) => {
    const date = dateOf(payment.date);
    if (date > today) return;
    const amount = signedPayment(payment);
    if (['writeoff','credit'].includes(payment.type) || payment.method === 'deposit') return;
    const label = amount < 0 ? 'Refund' : invoice?.kind === 'deposit' ? 'Deposit' : 'Payment';
    const row = { invoiceId: invoice?.id, date, amount, party: client(payment.client_id || invoice?.client_id),
      ref: invoice ? docNo(invoice.no) : payment.reference,
      detail: [label, payment.method, invoice?.status === 'void' ? 'Voided invoice' : ''].filter(Boolean).join(' · ') };
    receipts.push(row);
    if (payment.fee) spending.push({ ...row, amount: payment.fee, detail: 'Processing fees' });
  };

  for (const p of db.receipts.values()) transaction(db.invoices.get(p.invoice_id), p);
  for (const i of db.invoices.values()) {
    if (i.status === 'void' || i.kind === 'draft') continue;
    if (i.job_id && finalInvoice(i)) billedJobs.add(i.job_id);
    // A native mark-paid event covers only the amount left after imported payments.
    const gross = i.total;
    const { payment, paid, amount } = settlement(i, applied, today);
    if (payment) transaction(i, { amount: payment, date: i.paid, method: i.paid_how });
    const date = dateOf(i.issued);
    if (date > today) continue;
    const tax = i.source_tax ?? totals(i.items, i.tax).tax;
    const due = dateOf(i.due);
    const late = due ? day(today) - day(due) : null;
    const row = { invoiceId: i.id, party: client(i.client_id), ref: docNo(i.no), date, gross, paid, tax };
    states.set(i.id, { gross, paid, amount, late });
    if (i.kind !== 'deposit') revenue.push({ ...row, amount: gross - tax, detail: i.kind === 'progress' ? 'Progress invoice' : 'Service invoice' });
    if (amount) open.push({ ...row, amount, due, late,
      bucket: late == null ? 'undated' : late > 0 ? 'late' : late >= -7 ? 'soon' : 'later' });
  }
  for (const j of db.jobs.values()) {
    if (j.status !== 'done' || billedJobs.has(j.id)) continue;
    ready.push({ jobId: j.id, date: j.done, party: client(j.client_id), ref: docNo(j.no),
      amount: j.total ?? totals(j.items, j.tax).total, detail: j.title || 'Completed job' });
  }
  for (const e of db.expenses.values()) {
    if (e.date <= today) spending.push({ expenseId: e.id, date: e.date, amount: e.amount,
      party: e.vendor || 'Expense', detail: e.category, ref: e.notes });
  }
  ready.sort(byAmount);
  open.sort(byAmount);
  const overdue = open.filter(r => r.bucket === 'late');
  const ages = [
    ['1–30 days', 1, 30], ['31–60 days', 31, 60], ['61–90 days', 61, 90], ['91+ days', 91, Infinity]
  ].map(([label, min, max]) => ({ label, rows: overdue.filter(r => r.late >= min && r.late <= max) }));
  return { today, open, states, overdue, ages, ready, revenue: revenue.sort(byDate),
    receipts: receipts.sort(byDate), spending: spending.sort(byDate) };
}

export const periods = [
  ['weeks', 'Last 12 weeks'], ['month', 'This month'], ['last', 'Last month'], ['quarter', 'This quarter'],
  ['year', 'Year to date'], ['annual', 'Last 12 months'], ['custom', 'Custom dates']
];

export function moneyRange(today, key, start, end) {
  const [y, m] = today.split('-').map(Number);
  const monthStart = delta => localISODate(new Date(y, m - 1 + delta, 1));
  switch (key) {
    case 'month': return [monthStart(0), today];
    case 'last': return [monthStart(-1), offset(monthStart(0), -1)];
    case 'quarter': return [monthStart(-((m - 1) % 3)), today];
    case 'year': return [today.slice(0, 4) + '-01-01', today];
    case 'annual': return [monthStart(-11), today];
    case 'custom':
      if (dateOf(start) && dateOf(end) && start <= end && end <= today) return [start, end];
  }
  return [offset(today, -83), today];
}

function groupRows(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const name = row[key];
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(row);
  }
  return [...groups].map(([label, list]) => ({ label, rows: list, amount: sumRows(list) })).sort(byAmount);
}

export function moneyActivity(book, start, end, costs) {
  const days = day(end) - day(start) + 1;
  const previousStart = offset(start, -days);
  const previousEnd = offset(start, -1);
  const between = (from, to) => {
    const included = r => r.date >= from && r.date <= to;
    const revenue = book.revenue.filter(included);
    const receipts = book.receipts.filter(included);
    const spending = costs ? book.spending.filter(included) : [];
    return { revenue, receipts, spending, net: costs ? receipts.concat(spending.map(r => ({ ...r, amount: -r.amount }))).sort(byDate) : [] };
  };
  const current = between(start, end);
  const previous = between(previousStart, previousEnd);
  const bins = [];
  // At most twelve groups. Use actual calendar months for longer spans.
  const months = (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(end.slice(5, 7)) - Number(start.slice(5, 7)) + 1;
  const monthly = days > 92 && months <= 12;
  const step = days <= 12 ? 1 : days <= 36 ? 3 : days <= 84 ? 7 : Math.ceil(days / 12);
  for (let from = start; from <= end;) {
    const last = monthly ? new Date(Date.UTC(+from.slice(0, 4), +from.slice(5, 7), 0)).toISOString().slice(0, 10) : offset(from, step - 1);
    const to = last > end ? end : last;
    const within = r => r.date >= from && r.date <= to;
    const first = current.receipts.filter(within);
    const second = (costs ? current.spending : current.revenue).filter(within);
    bins.push({ from, to, first, second, a: sumRows(first), b: sumRows(second) });
    from = offset(to, 1);
  }
  return { start, end, previousStart, previousEnd, current, previous, bins, monthly,
    groups: costs ? groupRows(current.spending, 'detail') : groupRows(current.revenue, 'party') };
}
