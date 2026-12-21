// Tree App Money Map charts, using Tree App dialogs, permissions and live records.
import { changes, saveEdits } from '../edits.js';
import { html, esc, money2 as money, today, uid, toCents, centsInput } from '../util.js';
import { db, state, save, isOwner, isOffice } from '../store.js';
import { openSheet, closeSheet, busy, toast, confirmBox, COMES_BACK } from '../ui.js';
import { icon as glyph } from '../icons.js';
import { moneyBook, moneyActivity, moneyRange, periods, sumRows } from '../moneyBook.js';
import { openJob } from './job.js';
import { openInvoice } from './invoice.js';

const fmt = opts => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...opts });
const short = fmt({ month: 'short', day: 'numeric' });
const full = fmt({ month: 'short', day: 'numeric', year: 'numeric' });
const month = fmt({ month: 'short' });
const showDate = (s, f = full) => s ? f.format(new Date(s + 'T00:00:00Z')) : 'No date';
const span = (a,b) => a === b ? showDate(a) : showDate(a, a.slice(0,4) === b.slice(0,4) ? short : full) + ' – ' + showDate(b);
const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
const icons = { 'chevron-right': 'right', 'file-text': 'estimate', receipt: 'invoice', 'credit-card': 'cash', briefcase: 'building', activity: 'stats', calendar: 'schedule' };
const icon = name => glyph(icons[name], 17, 'map-icon map-icon-' + name);
const arrow = icon('chevron-right');
const width = (a,b) => b ? Math.min(100, Math.abs(a / b) * 100) : 0;
const signed = amount => (amount > 0 ? '+' : '') + money(amount);

// One source splitting into disjoint due windows. Use a common pixels-per-cent
// ratio even when a single branch dominates. Labels stay readable at any share.
function ribbons(groups, total) {
  if (!total) return '';
  const height = groups.length * 64;
  const scale = Math.min(130 / total, 54 / Math.max(...groups.map(g => g.amount)));
  let y = (height - scale * total) / 2;
  return `<svg class="mm-ribbons" aria-hidden="true" viewBox="0 0 240 ${height}" preserveAspectRatio="none">
    ${groups.map(({amount, key, action}, i) => {
      if (!amount) return '';
      const h = amount * scale, src = y, dest = i*64 + (64-h)/2;
      y += h;
      return `<g class="mm-${key}" ${action}>
        <linearGradient id="mm-flow-${key}"><stop stop-color="#81afa2" stop-opacity=".38"/><stop offset="1" stop-color="currentColor" stop-opacity=".48"/></linearGradient>
        <path fill="url(#mm-flow-${key})" d="M6 ${src} C112 ${src} 128 ${dest} 234 ${dest} v${h} C128 ${dest+h} 112 ${src+h} 6 ${src+h}Z"/>
        <rect fill="currentColor" x="233" y="${dest}" width="7" height="${h}" rx="2"/>
      </g>`;
    }).join('')}
    <rect fill="#1b4738" x="0" y="${(height-scale*total)/2}" width="7" height="${total*scale}" rx="2"/>
  </svg>`;
}

function receivables(book, drill) {
  const { today, open, overdue, ready, ages } = book;
  const total = sumRows(open);
  const due = [
    ['late', 'Overdue'], ['soon', 'Due within 7 days'], ['later', 'Due later'], ['undated', 'No due date']
  ].map(([key, label]) => {
    const rows = open.filter(r => r.bucket === key);
    return { key, label, rows, amount: sumRows(rows) };
  }).filter(g => g.key !== 'undated' || g.rows.length);
  const peak = Math.max(...ages.map(g => sumRows(g.rows)));
  const top = overdue[0];
  const asOf = 'As of ' + showDate(today);
  const target = (title, rows) => drill(title, rows, asOf, 'open');
  for (const group of due) group.action = target(group.label, group.rows);
  return `<div class="mm-grid">
    <section class="mm-panel mm-owed">
      <div class="mm-head"><h2>Owed to you</h2><span>${asOf}</span></div>
      ${total ? `<div class="mm-flow">
        <button type="button" class="mm-source" ${target('Open invoices', open)}>
          <strong>${money(total)}</strong>
          <span>${plural(open.length, 'open invoice')} ${arrow}</span>
        </button>
        ${ribbons(due, total)}
        <div class="mm-targets">${due.map(g => `
          <button type="button" class="mm-target mm-${g.key}" ${g.action} aria-label="${g.label}, ${plural(g.rows.length, 'invoice')}, ${money(g.amount)}">
            <span><span class="mm-caption">${g.label} <b>· ${g.rows.length}</b></span><strong>${money(g.amount)}</strong></span>${arrow}
          </button>`).join('')}</div>
      </div>` : '<div class="mm-empty">No open invoices. New balances will appear here.</div>'}
      <button type="button" class="mm-foot mm-ready" ${drill('Ready to invoice', ready, 'Completed job value before invoicing', 'jobs')}>
        ${icon('file-text')}<span>Ready to invoice <small>· ${plural(ready.length, 'job')}</small></span>
        <strong>${money(sumRows(ready))}</strong>${arrow}
      </button>
    </section>
    <section class="mm-panel mm-aging">
      <div class="mm-head"><h2>Overdue by age</h2><button type="button" class="mm-link" ${target('Overdue invoices', overdue)}>View all ${overdue.length} ${arrow}</button></div>
      <div class="mm-ages">${ages.map(({rows,label}) => `
        <button type="button" class="mm-age" ${target(label + ' overdue', rows)}>
          <span>${label}</span><span class="mm-track"><span style="width:${width(sumRows(rows),peak)}%"></span></span><strong>${money(sumRows(rows))}</strong>
        </button>`).join('')}</div>
      ${top ? `<button type="button" class="mm-foot mm-priority" ${target('Largest overdue invoice', [top])}>
        <span><small>Largest overdue invoice</small><b>${esc(top.party)}</b></span><strong>${money(top.amount)}</strong>${arrow}
      </button>` : '<div class="mm-foot">No overdue invoices</div>'}
    </section>
  </div>`;
}

function metricCards(a, drill, costs) {
  const metrics = [
    ['revenue','Billed revenue','receipt'], ['receipts','Collected','credit-card'],
    ...(costs ? [['spending','Expenses & fees','briefcase'],['net','Net cash flow','activity']] : [])
  ];
  return `<div class="mm-metrics">${metrics.map(([key, title, glyph]) => {
    const rows = a.current[key];
    const amount = sumRows(rows), prior = sumRows(a.previous[key]);
    const diff = amount - prior;
    const delta = prior > 0 ? (diff > 0 ? '+' : '') + (diff / prior * 100).toLocaleString('en-US', {maximumFractionDigits:1}) + '%' : signed(diff);
    const desc = key === 'revenue' ? plural(rows.length, 'invoice') + ' · before tax' : key === 'receipts' ? 'After refunds' : key === 'spending' ? 'Recorded expenses and payment fees' : 'Collected less expenses & fees';
    const priorText = a.previous[key].length ? 'Prior period · ' + span(a.previousStart,a.previousEnd) + ' · ' + money(prior) : '';
    return `<button type="button" class="mm-card mm-${key}" ${drill(title, rows, span(a.start,a.end) + ' · ' + desc, key, priorText)}>
      <span class="mm-meta">${icon(glyph)}${title}${arrow}</span>
      <strong>${money(amount)}</strong>
      <span class="mm-delta" title="${span(a.previousStart,a.previousEnd)} · ${money(prior)}">${a.previous[key].length ? `<b>${delta}</b> vs prior period` : 'No prior records'}</span>
    </button>`;
  }).join('')}</div>`;
}

function chart(a, drill, costs) {
  const { bins, monthly } = a;
  const values = bins.flatMap(b => [b.a,b.b]);
  const high = Math.max(0,...values), low = Math.min(0,...values);
  const range = high - low || 400;
  const magnitude = 10 ** Math.floor(Math.log10(range / 4));
  const tick = Math.max(1, Math.ceil([1,1.5,2,2.5,3,4,5,6,8,10].find(n => n*magnitude >= range/4) * magnitude));
  const max = Math.ceil(high/tick)*tick || (low ? 0 : 400), min = Math.floor(low/tick)*tick;
  const pct = n => (n - min) / (max - min) * 100;
  const ticks = [];
  const axis = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD', notation:'compact', maximumSignificantDigits:4});
  for (let v=min;v<=max+0.001;v+=tick) ticks.push(`<div class="mm-tick ${Math.abs(v)<.001 ? 'mm-zero':''}" style="bottom:${pct(v)}%"><span>${axis.format(v / 100)}</span></div>`);
  const other = costs ? 'Expenses & fees' : 'Billed revenue';
  const bar = (v, k) => `<span class="mm-bar mm-bar-${k}" style="height:${Math.abs(v)*100/(max-min)}%;bottom:${pct(Math.min(0,v))}%"></span>`;
  return `<section class="mm-panel mm-trend">
    <div class="mm-head"><h2>${costs ? 'Cash in and out' : 'Billing and collections'}</h2>
      <div class="mm-legend"><span>Collected</span><span>${other}</span></div>
    </div>
    <div class="mm-chart ${bins.length>6?'mm-dense':''}">
      <div class="mm-gridlines" aria-hidden="true">${ticks.join('')}</div>
      ${bins.map((b,i) => {
        const dates = span(b.from,b.to);
        const label = showDate(b.from, monthly ? month : short);
        const accessible = dates + '. Collected ' + money(b.a) + '. ' + other + ' ' + money(b.b);
        return `<button type="button" class="mm-column" aria-label="${esc(accessible)}"
          ${drill(dates, b.first.map(r=>({...r, series:'Collected'})).concat(b.second.map(r=>({...r, series:other}))), 'Collected ' + money(b.a) + ' · ' + other + ' ' + money(b.b), 'bin')}>
          ${bar(b.a,1)}${bar(b.b,2)}
          <span class="mm-x">${label}</span>
          <span class="mm-tooltip ${i < 3 ? 'mm-left' : i >= bins.length-3 ? 'mm-right':''}" aria-hidden="true">
            <b>${dates}</b><span>Collected <b>${money(b.a)}</b></span><span>${other} <b>${money(b.b)}</b></span>
            ${costs ? `<span>Net <b>${money(b.a-b.b)}</b></span>` : ''}
          </span>
        </button>`;
      }).join('')}
    </div>
    <div class="mm-chart-note">${a.bins.some(b=>b.first.length||b.second.length) ? 'Select a bar to see transactions.' : 'No activity in this period.'}</div>
  </section>`;
}

function categories(a, drill, costs) {
  const peak = Math.max(0,...a.groups.map(g=>Math.abs(g.amount)));
  const title = costs ? 'Spending by category' : 'Top billed clients';
  const kind = costs ? 'spending' : 'revenue';
  const range = span(a.start,a.end);
  return `<section class="mm-panel mm-categories">
    <div class="mm-head"><h2>${title}</h2><button type="button" class="mm-link" ${drill(title,a.groups.flatMap(g => g.rows), range, kind)}>View all ${arrow}</button></div>
    ${a.groups.length ? a.groups.slice(0,5).map(g => `
      <button type="button" class="mm-rank" ${drill(g.label,g.rows,range,kind)}>
        <span>${esc(g.label)}</span><strong>${money(g.amount)}</strong>
        <span class="mm-track"><span style="width:${width(g.amount,peak)}%"></span></span>
      </button>`).join('') : '<div class="mm-empty">No records for these dates.</div>'}
  </section>`;
}

function csvCell(value) {
  let s = String(value ?? '');
  if (/^\s*[=+@-]|^[\r\t\n]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}

function showRows({ title, rows, note, kind, priorText }) {
  const open = kind === 'open';
  let order = 'balance';
  const sorted = () => {
    if (order === 'due') return [...rows].sort((a,b) => (a.due || 'z').localeCompare(b.due || 'z'));
    if (order === 'client') return [...rows].sort((a,b) => a.party.localeCompare(b.party));
    return rows;
  };
  function detail(r) {
    if (open) {
      const when = r.late == null ? 'No due date' : r.late > 0 ? plural(r.late,'day') + ' late' : !r.late ? 'Due today' : 'Upcoming';
      return r.paid ? when + ' · ' + money(r.paid) + ' applied of ' + money(r.gross) : when;
    }
    if (kind === 'revenue') return r.detail + ' · ' + money(r.tax) + ' tax';
    return kind === 'bin' ? r.series + ' · ' + r.detail : r.detail;
  }
  const sheet = {
    title: () => title, wide: true,
    render: () => html`<div class="mm-details">
      <div class="mm-summary"><strong>${kind === 'bin' ? note : money(sumRows(rows)) + ' · ' + note}</strong>
      ${open && rows.length > 1 ? html`<select data-change="sort" aria-label="Sort invoices">
        <option value="balance">Highest balance</option><option value="due">Earliest due date</option><option value="client">Client name</option>
      </select>` : ''}
      ${isOwner() && rows.length ? html`<button class="btn" data-act="export">Export CSV</button>` : ''}</div>
      ${priorText ? html`<p>${priorText}</p>` : ''}
      ${kind === 'jobs' ? html`<p>Select a job to review it and create an invoice.</p>` : ''}
      <div class="mm-lines">${rows.length ? sorted().map((r,i) => html`<button type="button" class="mm-line" data-act="open-record" data-i="${i}">
        <span><b>${r.party}</b><small>${[r.ref,detail(r)].filter(Boolean).join(' · ')}</small></span>
        <span><b>${money(r.amount)}</b><small>${open ? r.due ? 'Due ' + showDate(r.due) : 'No due date' : showDate(r.date)}</small></span>
        ${r.invoiceId || r.jobId || r.expenseId ? '›' : ''}
      </button>`) : html`<p>No matching records.</p>`}</div>
    </div>`,
    change: { sort: el => { order = el.value; sheet.update(); } },
    on: {
      'open-record': el => {
        const r = sorted()[Number(el.dataset.i)];
        if (r.jobId) openJob(r.jobId);
        else if (r.expenseId) expenseSheet(r.expenseId);
        else if (r.invoiceId && db.invoices.has(r.invoiceId)) openInvoice(r.invoiceId);
        else toast('No linked invoice.');
      },
      export: () => {
        if (!isOwner()) return;
        const csv = [['Name','Reference','Description',open ? 'Due' : 'Date','USD'],
          ...sorted().map(r => [r.party,r.ref,detail(r),open ? r.due : r.date,(r.amount/100).toFixed(2)])]
          .map(cells => cells.map(csvCell).join(',')).join('\r\n');
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([csv],{ type:'text/csv;charset=utf-8' }));
        link.download = 'Tree-App-' + kind + '-' + today() + '.csv';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      },
    },
  };
  openSheet(sheet);
}

export function expenseSheet(id) {
  if (!isOwner()) return;
  const row = id ? db.expenses.get(id) : null;
  if (id && !row) return toast('Expense no longer available.');
  const newId = uid(); // kept between tries
  const d = { date: row?.date || today(), vendor: row?.vendor || '', category: row?.category || '', amount: centsInput(row?.amount), notes: row?.notes || '' };
  const opened = { ...d }; // to send only what gets changed
  openSheet({
    title: () => row ? 'Edit expense' : 'Add expense',
    track: () => d,
    render: () => html`<form id="expense" data-form="expense" class="form">
      <div class="grid2">
        <label class="field"><span>Date</span><input required type="date" name="date" data-in="field" max="${today()}" value="${d.date}"></label>
        <label class="field"><span>Amount ($)</span><input required type="number" step="0.01" inputmode="decimal" data-in="field" name="amount" value="${d.amount}" autofocus></label>
      </div>
      <label class="field"><span>Category</span><input required name="category" data-in="field" maxlength="80" list="categories" value="${d.category}" placeholder="Fuel, supplies, equipment…"></label>
      <datalist id="categories">${[...new Set(['Fuel','Equipment','Payroll','Supplies','Processing fees','Insurance','Other', ...[...db.expenses.values()].map(e => e.category)])].map(c => html`<option value="${c}"></option>`)}</datalist>
      <label class="field"><span>Vendor</span><input name="vendor" data-in="field" maxlength="160" value="${d.vendor}"></label>
      <label class="field"><span>Notes</span><textarea name="notes" data-in="field" maxlength="1000">${d.notes}</textarea></label>
    </form>`,
    foot: () => html`${row ? html`<button class="btn ghost danger" data-act="remove-expense">Delete</button>` : ''}
      <button class="btn" data-act="close-sheet">Cancel</button><button type="submit" form="expense" class="btn primary">Save expense</button>`,
    input: { field: el => { d[el.name] = el.value; } },
    forms: { expense: (form) => busy(document.querySelector('[form="expense"]'), async () => {
      const set = Object.fromEntries(new FormData(form));
      set.amount = toCents(set.amount);
      if (!set.category.trim() || !set.amount) return toast('Add a category and a nonzero amount.');
      if (row) {
        const edit = changes({ ...opened, amount: toCents(opened.amount) }, set, row);
        if (Object.keys(edit.set).length && !await saveEdits({ t: 'expenses', id, ...edit })) return;
      } else await save({ t: 'expenses', id: newId, new: true, set });
      closeSheet();
      toast('Expense saved.');
    }) },
    on: { 'remove-expense': async el => {
      if (await confirmBox('Delete this expense?', { yes: 'Delete', danger: true, detail: COMES_BACK })) await busy(el, async () => {
        await save({ t: 'expenses', id, del: true });
        closeSheet();
      });
    } },
  });
}

const filters = {};
let lastHost, version, lastDay;
export function renderMoneyMap(el) {
  const host = el.querySelector('.mm-map');
  if (!host || !isOffice()) { lastHost = null; return; }
  if (host === lastHost && version === state.v && lastDay === today()) return;
  lastHost = host;
  version = state.v;
  lastDay = today();
  const book = moneyBook(db, lastDay);
  mountMoneyMap(host, book, { state: filters, costs: isOwner() });
}

function mountMoneyMap(host, book, options) {
  const state = options.state;
  const costs = options.costs;
  const drilldowns = [];
  const drill = (title, rows, note, kind, priorText) => {
    const id = drilldowns.push({ title, rows, note, kind, priorText }) - 1;
    return 'data-mm-detail="' + id + '"';
  };
  const key = state.mmRange || 'weeks';
  const [start, end] = moneyRange(book.today, key, state.mmStart, state.mmEnd);
  host.innerHTML = `
    ${receivables(book, drill)}
    <div class="mm-section">
      <h2>Business activity</h2>
      <div class="mm-period">
        <span id="mm-period-label" aria-live="polite"></span>
        <label>${icon('calendar')}<select id="mm-range" aria-label="Activity period">
          ${periods.map(([value,label]) => `<option value="${value}" ${key===value?'selected':''}>${label}</option>`).join('')}
        </select></label>
      </div>
    </div>
    <form id="mm-custom" ${key==='custom'?'':'hidden'}>
      <label>From <input type="date" required name="start" value="${start}" min="1900-01-01" max="${book.today}"></label>
      <label>To <input type="date" required name="end" value="${end}" min="1900-01-01" max="${book.today}"></label>
      <button class="btn primary" type="submit">Apply</button>
    </form>
    <div class="mm-activity"></div>
    <details class="mm-notes">
      <summary>How these numbers work</summary>
      <p>Open invoices include tax and deposit requests. Overdue starts the day after the due date. Due within 7 days includes today. The bands show each share of the open balance. Completed jobs stay separate until billed.</p>
      <p>Billed revenue uses the issue date of service and progress invoices, before sales tax. Deposit requests, drafts and voids are excluded. Billed revenue can differ from earned revenue.</p>
      <p>Collected uses the payment date, including tax and deposits received, less refunds. Applying an earlier deposit or writing off a balance adds no cash. Payments can relate to older invoices.</p>
      ${costs ? '<p>Net cash flow subtracts logged expenses and payment fees from collections. It covers only recorded costs in this app. Bank balances, unpaid vendor bills and unrecorded costs are outside this view.</p>' : ''}
      <p>Payments without a date reduce the open balance but are excluded from period totals. Older imports may lack payment history. Review your backup before reimporting.</p>
      <p id="mm-compare"></p>
    </details>`;
  if (costs && !book.spending.length) {
    host.querySelector('.mm-activity').insertAdjacentHTML('beforebegin', '<p class="mm-warning">No expenses recorded yet. Add or import costs to see what you spent.</p>');
  }
  const stable = drilldowns.length;
  const custom = host.querySelector('#mm-custom');
  const activity = host.querySelector('.mm-activity');
  function update(from,to) {
    drilldowns.length = stable;
    const a = moneyActivity(book, from, to, costs);
    host.querySelector('#mm-period-label').textContent = span(from,to);
    host.querySelector('#mm-compare').textContent = 'The prior period covers the same number of days, ' + span(a.previousStart, a.previousEnd) + '.';
    const cash = costs && state.mmPlot !== 'billing';
    const plot = cash === costs ? a : moneyActivity(book, from, to, false);
    const switcher = costs ? `<div class="mm-switch" role="group" aria-label="Compare collections with">
      <button type="button" data-mm-plot="cash" aria-pressed="${cash}">Cash flow</button>
      <button type="button" data-mm-plot="billing" aria-pressed="${!cash}">Billing</button>
    </div>` : '';
    activity.innerHTML = `${metricCards(a,drill,costs)}<div class="mm-grid">${chart(plot,drill,cash)}${categories(plot,drill,cash)}</div>`;
    if (costs) {
      activity.querySelector('.mm-trend .mm-head').insertAdjacentHTML('beforeend', switcher);
      activity.querySelectorAll('[data-mm-plot]').forEach(btn => btn.addEventListener('click', () => {
        state.mmPlot = btn.dataset.mmPlot;
        update(from, to);
        activity.querySelector('[data-mm-plot][aria-pressed="true"]').focus({preventScroll:true});
      }));
    }

  }
  host.querySelector('#mm-range').addEventListener('change', e => {
    state.mmRange = e.target.value;
    custom.hidden = state.mmRange !== 'custom';
    if (custom.hidden) {
      const [from,to] = moneyRange(book.today,state.mmRange);
      custom.elements.start.value = from;
      custom.elements.end.value = to;
      update(from,to);
    } else {
      state.mmStart = custom.elements.start.value;
      state.mmEnd = custom.elements.end.value;
      custom.elements.start.focus();
    }
  });
  custom.addEventListener('input', () => custom.elements.end.setCustomValidity(''));
  custom.addEventListener('submit', e => {
    e.preventDefault();
    const { start, end } = custom.elements;
    if (start.value > end.value) {
      end.setCustomValidity('Choose an end date on or after the start date.');
      return end.reportValidity();
    }
    state.mmStart = start.value;
    state.mmEnd = end.value;
    update(state.mmStart, state.mmEnd);
  });
  host.onclick = e => {
    const btn = e.target.closest('[data-mm-detail]');
    if (!btn) return;
    if (btn.closest('.mm-ribbons')) {
      host.querySelector('button[data-mm-detail="' + btn.dataset.mmDetail + '"]')?.focus({preventScroll:true});
    }
    showRows(drilldowns[+btn.dataset.mmDetail]);
  };

  update(start,end);
}
