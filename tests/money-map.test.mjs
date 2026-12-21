import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../app/js/util.js';
import { moneyBook, moneyActivity, moneyRange, sumRows } from '../app/js/moneyBook.js';
import { convert } from '../app/js/views/importer.js';

const today = '2026-12-20';
const invoice = { id: 'i', client_id: 'c', status: 'unpaid', issued: today, total: 1000, items: [], tax: 0 };
function report(data) {
  const db = {};
  for (const t of ['clients', 'invoices', 'jobs', 'expenses', 'receipts']) {
    db[t] = new Map((data[t] || []).map((row, n) => [row.id ?? n, row]));
  }
  return moneyBook(db, today);
}

test('all due windows and aging boundaries reconcile, including undated and older invoices', () => {
  const invoices = [null,-8,-7,0,1,30,31,60,61,90,91].map((days,id) => ({
    ...invoice, id: String(id), issued: '2025-01-01', due: days == null ? null : addDays(today, -days)
  }));
  const book = report({ invoices });
  assert.deepEqual(book.ages.map(a => a.rows.length), [2,2,2,1]);
  assert.equal(sumRows(book.ages.flatMap(a => a.rows)), sumRows(book.overdue));
  assert.deepEqual(['late','soon','later','undated'].map(bucket => sumRows(book.open.filter(r => r.bucket === bucket))), [7000,2000,1000,1000]);
  assert.equal(moneyActivity(book, today, today, true).current.revenue.length, 0);
  assert.equal(sumRows(book.open), 11000);
});

test('only a live final invoice takes a finished job off the review list', () => {
  const invoices = ['progress','deposit','draft','final','final'].map((kind,id) =>
    ({ ...invoice, id, kind, job_id: 'j' + id, status: id === 3 ? 'void' : 'unpaid' }));
  const jobs = invoices.map(i => ({ id: i.job_id, status: 'done', total: 5000 }));
  const book = report({ invoices, jobs });
  assert.equal(sumRows(book.ready), 20000);
  assert.equal(sumRows(book.open), 3000);
  assert.equal(sumRows(book.revenue), 2000);
});

test('cash follows settlement dates, service revenue excludes tax and deposits, costs stay private', () => {
  const invoices = [{ ...invoice, issued: addDays(today,-1), source_tax: 100, status: 'paid', paid: today },
    { ...invoice, id: 'dep', kind: 'deposit' }, { ...invoice, id: 'void', status: 'void' }];
  const receipts = [
    { invoice_id: 'i', amount: 300, date: addDays(today,-1) },
    { invoice_id: 'i', amount: 100, date: today, type: 'writeoff' },
    { invoice_id: 'i', amount: 200, date: today, method: 'deposit' },
    { invoice_id: 'dep', amount: 200, fee: 10, date: today },
    { invoice_id: 'dep', amount: 50, type: 'refund', date: today },
    { invoice_id: 'dep', amount: 25, type: 'credit', date: null },
    { invoice_id: 'dep', amount: 50, date: addDays(today, 1) },
    { invoice_id: 'void', amount: 70, date: today }
  ];
  const book = report({ invoices, receipts, expenses: [{ category: 'Fuel', amount: 800, date: today }] });
  assert.equal(sumRows(book.open), 825);
  const { current, previous, bins } = moneyActivity(book, today, today, true);
  assert.equal(sumRows(previous.revenue), 900);
  assert.equal(sumRows(previous.receipts), 300);
  assert.equal(sumRows(current.revenue), 0);
  assert.equal(sumRows(current.receipts), 620);
  assert.equal(sumRows(current.spending), 810);
  assert.equal(sumRows(current.net), -190);
  assert.equal(bins[0].a - bins[0].b, -190);
  const office = moneyActivity(book, today, today, false);
  assert.deepEqual(office.current.net, []);
  assert.deepEqual(office.current.spending, []);
  assert.equal(office.bins[0].b, 0);
});

test('CanopyPin preserves distinct equal payments, removes mirrors, and respects refunds', () => {
  const payment = { invoiceId: 'i', date: today, amountCents: 500, method: 'card', feeCents: 12 };
  const data = convert({ company: {}, data: {
    clients: [{ id: 'c', displayName: 'Test' }],
    invoices: [{ id: 'i', clientId: 'c', totalCents: 1000, issueDate: today, status: 'paid', taxCents: 40,
      payments: [payment, payment, { ...payment, deletedAt: today }] }],
    payments: [{ ...payment, id: 'p' }, { ...payment, id: 'r', type: 'refund', amountCents: 80, feeCents: 0 }],
    expenses: [{ id: 'e', category: 'Fuel', date: today, amount: 2.50 }]
  } }, { services: [], people: [], me: { id: 'm' } });
  assert.equal(data.receipts.length, 3);
  assert.equal(data.invoices[0].status, 'unpaid');
  data.invoices[0].total = 1000;
  const book = report(data);
  assert.equal(sumRows(book.revenue), 960);
  assert.equal(sumRows(book.receipts), 920);
  assert.equal(sumRows(book.spending), 274);
  assert.equal(sumRows(book.open), 80);
});

test('84 calendar days, leap months and custom date ranges have continuous bins', () => {
  assert.deepEqual(moneyRange(today,'weeks'), ['2026-09-28', today]);
  assert.deepEqual(moneyRange('2024-03-02','last'), ['2024-02-01','2024-02-29']);
  assert.deepEqual(moneyRange(today,'custom','2026-12-21',today), moneyRange(today,'weeks'));
  for (const key of ['weeks','month','quarter','last','annual','year','custom']) {
    const [start,end] = moneyRange(today,key,'2024-02-02',today);
    const { bins } = moneyActivity(report({}), start, end, true);
    assert.ok(bins.length <= 12);
    assert.equal(bins[0].from, start);
    assert.equal(bins.at(-1).to, end);
    bins.slice(1).forEach((bin,n) => assert.equal(bin.from, addDays(bins[n].to,1)));
  }
});

test('import keeps mixed taxable lines and discounts separate from sales tax', () => {
  const { invoices } = convert({ company: { taxRate: 5 }, data: {
    clients: [{ id: 'c' }],
    invoices: [{ id: 'i', clientId: 'c', issueDate: today, total: 145, discount: 10,
      lines: [{ unitPrice: 100 }, { unitPrice: 50, taxable: false }] }]
  } }, { services: [], people: [], me: { id: 'm' } });
  assert.equal(invoices[0].source_tax, 500);
  assert.equal(invoices[0].items.reduce((s, i) => s + i.p * i.q, 0), 14500);
});
