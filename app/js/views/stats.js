import { shiftMs } from '../shifts.js';
// Stats (owner and supervisors): money, work done, and everyone's hours.
import { uid,
  html, raw, today, addDays, addMonths, parseDay, iso, fmtDay, money, fmtHours, pad, fmtClock, plural,
} from '../util.js';
import { moneyBook, sumRows } from '../moneyBook.js';
import { renderMoneyMap, expenseSheet } from './moneyMap.js';
import { db, isOwner, save, services, team, clientName, changed, userName, isOffice } from '../store.js';
import { changes, saveEdits } from '../edits.js';
import { ic, openSheet, closeSheet, busy, toast, confirmBox, COMES_BACK, empty, avatar } from '../ui.js';

const TABS = [['map', 'Money Map'], ['money', 'Invoices'], ['work', 'Work'], ['hours', 'Hours']];
let detail = '';
const ui = { period: 'month', tab: 'map', person: '', month: '' };
// Short names for the period switch: the actual month and year, so the four fit on a phone.
function shortPeriod(k) {
  const now = new Date();
  const mon = (d) => d.toLocaleString('en-US', { month: 'short' });
  if (k === 'month') return mon(now);
  if (k === 'last') return mon(new Date(now.getFullYear(), now.getMonth() - 1, 1));
  if (k === 'year') return String(now.getFullYear());
  return '12 months';
}
const PERIODS = [['month', 'This month'], ['last', 'Last month'], ['year', 'This year'], ['12m', 'Last 12 months']];

function range() {
  const t = parseDay(today());
  const first = iso(new Date(t.getFullYear(), t.getMonth(), 1));
  switch (ui.period) {
    case 'last': return [addMonths(first, -1), first];
    case 'year': return [`${t.getFullYear()}-01-01`, `${t.getFullYear() + 1}-01-01`];
    case '12m': return [addMonths(first, -11), addMonths(first, 1)];
    default: return [first, addMonths(first, 1)];
  }
}
const inRange = (day, [a, b]) => day && day >= a && day < b;

export default {
  title: () => 'Stats',
  route: p => { if (p.q.tab && TABS.some(([id]) => id === p.q.tab)) ui.tab = p.q.tab; },
  enter: (p) => {
    detail = p.q.show === 'ready' ? '.mm-ready' : p.q.show === 'open' ? '.mm-source' : '';
    ui.tab = TABS.some(([id]) => id === p.q.tab) ? p.q.tab : 'map';
  },
  actions: () => ui.tab === 'map' && isOwner() ? html`<button class="btn primary add" type="button" aria-label="Add expense" data-act="expense">${ic('plus', 20)}<span>Add expense</span><span class="short">Expense</span></button>` : '',
  after: el => {
    renderMoneyMap(el);
    if (detail) {
      const selector = detail;
      detail = '';
      history.replaceState(history.state, '', '#/stats');
      el.querySelector(selector)?.click();
    }
  },
  render: () => {
    if (!isOffice()) return empty('Stats are for the office.');
    const r = range();
    return html`<div class="stats">
      <div class="stats-bar">
        <div class="seg seg-row stats-tabs" role="tablist" aria-label="Stats">
          ${TABS.map(([k, l]) => html`<button type="button" role="tab" data-act="tab" data-v="${k}" aria-selected="${ui.tab === k}" aria-pressed="${ui.tab === k}">${l}</button>`)}
        </div>
        ${ui.tab === 'map' ? '' : html`<div class="seg seg-row period-seg" role="group" aria-label="Period">
          ${PERIODS.map(([k, l]) => html`<button type="button" data-act="period" data-v="${k}" aria-pressed="${ui.period === k}" aria-label="${l}">${shortPeriod(k)}</button>`)}
        </div>
        <span class="muted small">${fmtDay(r[0], { month: 'short', day: 'numeric', year: 'numeric' })} – ${fmtDay(addDays(r[1], -1), { month: 'short', day: 'numeric', year: 'numeric' })}</span>`}
      </div>
      ${ui.tab === 'map' ? html`<div class="mm-map" data-key="money-map" data-keep></div>` : ui.tab === 'money' ? moneyTab(r) : ui.tab === 'work' ? workTab(r) : hoursTab(r)}
    </div>`;
  },
  on: {
    expense: () => expenseSheet(),
    tab: (el) => {
      ui.tab = el.dataset.v;
      history.replaceState(history.state, '', '#/stats?tab=' + ui.tab);
      changed();
    },
    'chart-month': el => { ui.month = el.dataset.month; changed(); },
    period: (el) => {
      ui.period = el.dataset.v;
      changed();
    },
    person: (el) => {
      ui.person = ui.person === el.dataset.id ? '' : el.dataset.id;
      changed();
    },
    'edit-time': (el) => openSheet(timeSheet(el.dataset.id)),
    'add-time': () => openSheet(timeSheet(null, ui.person)),
  },
};

// ---- pieces ----
const tile = (label, value, note = '') => html`<div class="tile"><span class="tile-k">${label}</span><b class="tile-v">${value}</b>${note ? html`<span class="muted small">${note}</span>` : ''}</div>`;

// Horizontal bars, each labeled with its name and value (no legend needed).
function hbars(rows, fmt) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return html`<p class="muted">Nothing in this period.</p>`;
  return html`<ul class="hbars">${rows.map((r) => html`<li>
    <span class="hb-name">${r.color ? html`<i class="dot" style="--c:${r.color}"></i>` : ''}${r.name}</span>
    <span class="hb-track"><span class="hb-bar" style="width:${Math.max(1, (r.value / max) * 100).toFixed(1)}%;--c:${r.color || 'var(--brand)'}"></span></span>
    <span class="hb-val">${fmt(r.value)}</span>
  </li>`)}</ul>`;
}

// Keep amounts outside the plot so even adjacent months have room on a phone.
function columns(cols, fmt) {
  const peak = cols.reduce((best, c) => c.value > best.value ? c : best);
  const selected = cols.find(c => c.start === ui.month) || cols[cols.length - 1];
  return html`<div class="month-chart">
    <div class="chart-values">
      <span aria-live="polite">${selected.label}<b>${fmt(selected.value)}</b></span>
      ${peak.value > 0 && peak !== selected ? html`<span>Peak · ${peak.short}<b>${fmt(peak.value)}</b></span>` : ''}
    </div>
    <div class="cols" role="group" aria-label="Select a month">
      ${cols.map(c => html`<button type="button" class="col" data-act="chart-month" data-month="${c.start}"
        aria-pressed="${c === selected}" aria-label="${c.label}, ${fmt(c.value)}" title="${c.label} · ${fmt(c.value)}">
        <span class="col-bar" style="height:${(100 * c.value / Math.max(1, peak.value)).toFixed(1)}%"></span>
        <span class="col-label">${c.short}</span>
      </button>`)}
    </div>
  </div>`;
}

function monthsBack(n) {
  const t = parseDay(today());
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(t.getFullYear(), t.getMonth() - (n - 1 - i), 1);
    return { start: iso(d), end: iso(new Date(d.getFullYear(), d.getMonth() + 1, 1)), short: d.toLocaleDateString('en-US', { month: 'short' }), label: d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) };
  });
}

// ---- money ----
function moneyTab(r) {
  const book = moneyBook(db, today());
  const invs = [...db.invoices.values()].filter(i => book.states.has(i.id));
  const issued = invs.filter((i) => inRange(i.issued, r));
  const invoiced = issued.reduce((s, i) => s + i.total, 0);
  const collected = sumRows(book.receipts.filter(i => inRange(i.date, r)));
  const unpaid = book.open;
  const unpaidSum = sumRows(unpaid);
  const late = book.overdue;

  const bySvc = new Map();
  const byClient = new Map();
  for (const i of issued) {
    const svc = db.jobs.get(i.job_id)?.service_id || '';
    bySvc.set(svc, (bySvc.get(svc) || 0) + i.total);
    const c = byClient.get(i.client_id) || { value: 0, n: 0 };
    c.value += i.total;
    c.n += 1;
    byClient.set(i.client_id, c);
  }
  const svcRows = services().map((s) => ({ name: s.name, color: s.color, value: bySvc.get(s.id) || 0 })).filter((x) => x.value);
  const other = [...bySvc.entries()].filter(([id]) => !db.services.get(id)).reduce((s, [, v]) => s + v, 0);
  if (other) svcRows.push({ name: 'Other', color: '#8a938e', value: other });
  const months = monthsBack(12).map((m) => ({ ...m, value: invs.filter((i) => i.issued >= m.start && i.issued < m.end).reduce((s, i) => s + i.total, 0) }));
  const topClients = [...byClient.entries()].sort((a, b) => b[1].value - a[1].value).slice(0, 8);

  return html`<div class="tiles">
      ${tile('Invoiced', money(invoiced), plural(issued.length, 'invoice') + ' · incl. tax')}
      ${tile('Collected', money(collected))}
      ${tile('Unpaid now', money(unpaidSum), late.length ? `${late.length} overdue` : plural(unpaid.length, 'invoice'))}
      ${tile('Average invoice', issued.length ? money(Math.round(invoiced / issued.length)) : '—')}
    </div>
    <div class="stat-grid">
      <section class="panel"><header class="panel-head"><h2>Invoiced by month</h2><span class="muted small">Last 12 months</span></header>${columns(months, money)}</section>
      <section class="panel"><header class="panel-head"><h2>By service</h2></header>${hbars(svcRows.sort((a, b) => b.value - a.value), money)}</section>
      <section class="panel"><header class="panel-head"><h2>Top clients</h2></header>
        ${topClients.length ? html`<table class="table"><thead><tr><th>Client</th><th class="num">Invoices</th><th class="num">Invoiced</th></tr></thead>
          <tbody>${topClients.map(([id, c]) => html`<tr><td><a href="#/clients/${id}">${clientName(id)}</a></td><td class="num">${c.n}</td><td class="num">${money(c.value)}</td></tr>`)}</tbody></table>`
          : html`<p class="muted">Nothing in this period.</p>`}
      </section>
    </div>`;
}

// ---- work ----
function workTab(r) {
  const jobs = [...db.jobs.values()];
  const done = jobs.filter((j) => j.status === 'done' && inRange(j.done, r));
  const created = jobs.filter((j) => j.created && inRange(iso(new Date(j.created)), r));
  const sent = jobs.filter((j) => inRange(j.est_sent, r));
  const waiting = jobs.filter((j) => j.status === 'scheduled' && !j.date);
  const bySvc = services().map((s) => ({ name: s.name, color: s.color, value: done.filter((j) => j.service_id === s.id).length })).filter((x) => x.value);
  const otherDone = done.filter((j) => !db.services.get(j.service_id)).length;
  if (otherDone) bySvc.push({ name: 'Other', color: '#8a938e', value: otherDone });
  const months = monthsBack(12).map((m) => ({ ...m, value: jobs.filter((j) => j.status === 'done' && j.done >= m.start && j.done < m.end).length }));
  const n = (v) => String(v);
  return html`<div class="tiles">
      ${tile('Jobs done', done.length)}
      ${tile('New requests', created.length)}
      ${tile('Estimates sent', sent.length)}
      ${tile('Waiting for a day', waiting.length)}
    </div>
    <div class="stat-grid">
      <section class="panel"><header class="panel-head"><h2>Jobs done by month</h2><span class="muted small">Last 12 months</span></header>${columns(months, n)}</section>
      <section class="panel"><header class="panel-head"><h2>Jobs done by service</h2></header>${hbars(bySvc.sort((a, b) => b.value - a.value), n)}</section>
    </div>`;
}

// ---- hours ----
function hoursTab(r) {
  const from = parseDay(r[0]).getTime();
  const to = parseDay(r[1]).getTime();
  const entries = [...db.times.values()].filter((t) => t.start < to && (t.end ?? Date.now()) > from).sort((a, b) => b.start - a.start);
  const per = new Map();
  for (const t of entries) {
    const p = per.get(t.user_id) || { ms: 0, days: new Set(), open: false };
    p.ms += shiftMs(t, from, to);
    const last = iso(new Date(Math.min(to, t.end ?? Date.now()) - 1));
    for (let day = iso(new Date(Math.max(from, t.start))); day <= last; day = addDays(day, 1)) p.days.add(day);
    if (!t.end) p.open = true;
    per.set(t.user_id, p);
  }
  const rows = [...per.entries()].sort((a, b) => b[1].ms - a[1].ms);
  const list = ui.person ? entries.filter((t) => t.user_id === ui.person) : entries;
  const total = rows.reduce((s, [, p]) => s + p.ms, 0);
  return html`<div class="tiles time-totals">
      ${tile('Hours worked', fmtHours(total), plural(rows.length, 'person', 'people'))}
      ${tile('Shifts', entries.length)}
      ${tile('On the clock now', [...db.times.values()].filter((t) => !t.end).length)}
    </div>
    <div class="stat-grid">
      <section class="panel"><header class="panel-head"><h2>By person</h2><span class="muted small">Pick someone to see their shifts</span></header>
        ${rows.length ? html`<table class="table"><thead><tr><th>Name</th><th class="num">Days</th><th class="num">Hours</th></tr></thead><tbody>
          ${rows.map(([id, p]) => html`<tr class="${ui.person === id ? 'is-sel' : ''}"><td><button type="button" class="link name-chip" data-act="person" data-id="${id}" aria-pressed="${ui.person === id}"><i class="dot" style="--c:${db.users.get(id)?.color || '#5f6b66'}"></i> ${userName(id)}</button>${p.open ? html` <span class="muted small">· on the clock</span>` : ''}</td>
            <td class="num">${p.days.size}</td><td class="num"><b>${fmtHours(p.ms)}</b></td></tr>`)}
        </tbody></table>` : html`<p class="muted">No hours in this period.</p>`}
      </section>
      <section class="panel"><header class="panel-head"><h2>${ui.person ? `${userName(ui.person)}’s shifts` : 'All shifts'}</h2>
        <button type="button" class="btn sm" data-act="add-time">${ic('plus', 16)}<span>Add time</span></button></header>
        ${list.length ? html`<ul class="rows shift-list">
          ${list.slice(0, 200).map(t => html`<li data-key="${t.id}">
            <button type="button" class="row-btn" data-act="edit-time" data-id="${t.id}">
              <span class="grow"><b>${ui.person ? '' : userName(t.user_id) + ' · '}${fmtDay(iso(new Date(t.start)))}</b>
                <span class="muted">${fmtClock(t.start)} – ${t.end ? fmtClock(t.end) : 'now'}</span>
              </span>
              <b class="num">${fmtHours(shiftMs(t, from, to))} h</b>${ic('edit', 17)}
            </button>
          </li>`)}
        </ul>` : html`<p class="muted">No shifts.</p>`}
      </section>
    </div>`;
}

// Fix a shift (forgot to clock out) or add one by hand.
function timeSheet(id, personId = '') {
  const t = id ? db.times.get(id) : null;
  const hm = (ms) => {
    const d = new Date(ms);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const d = {
    user_id: t?.user_id || personId || team()[0]?.id || '',
    day: t ? iso(new Date(t.start)) : today(),
    start: t ? hm(t.start) : '07:00',
    end: t?.end ? hm(t.end) : t ? '' : '15:30',
    note: t?.note || '',
  };
  const opened = { ...d }; // to send only what gets changed, so a clock-out meanwhile stays
  const newId = uid(); // kept between tries
  const s = { title: () => (t ? 'Fix a shift' : 'Add time'), track: () => d };
  s.render = () => html`<form class="form" data-form="noop">
    <label class="field"><span>Who</span><select name="user_id" data-in="f"${raw(t ? ' disabled' : '')}>${team().map((u) => html`<option value="${u.id}"${raw(u.id === d.user_id ? ' selected' : '')}>${u.name}</option>`)}</select></label>
    <div class="grid3">
      <label class="field"><span>Day</span><input type="date" name="day" value="${d.day}" data-in="f"></label>
      <label class="field"><span>In</span><input type="time" name="start" value="${d.start}" data-in="f"></label>
      <label class="field"><span>Out</span><input type="time" name="end" value="${d.end}" data-in="f"></label>
    </div>
    <label class="field"><span>Note</span><input name="note" value="${d.note}" maxlength="500" data-in="f"></label>
    ${t && !t.end ? html`<p class="muted small">Leave “Out” empty to keep the clock running.</p>` : ''}
  </form>`;
  s.foot = () => html`${t ? html`<button class="btn ghost danger" type="button" data-act="delete">${ic('trash', 18)}<span>Delete</span></button>` : ''}
    <button class="btn" type="button" data-act="close-sheet">Cancel</button>
    <button class="btn primary" type="button" data-act="save">Save</button>`;
  s.input = { f: (el) => { d[el.name] = el.value; } };
  s.on = {
    save: (el) => busy(el, async () => {
      const shift = (x) => {
        const start = new Date(`${x.day}T${x.start || '00:00'}`).getTime();
        let end = x.end ? new Date(`${x.day}T${x.end}`).getTime() : null;
        if (end != null && end <= start) end = new Date(`${addDays(x.day, 1)}T${x.end}`).getTime();
        return { start, end, note: x.note };
      };
      const set = shift(d);
      if (!Number.isFinite(set.start)) throw new Error('Pick a day and a start time.');
      if (t) {
        const edit = changes(shift(opened), set, t);
        if (Object.keys(edit.set).length && !await saveEdits({ t: 'times', id, ...edit })) return;
      } else await save({ t: 'times', id: newId, new: true, set: { user_id: d.user_id, ...set } });
      closeSheet();
      toast('Shift saved.');
    }),
    delete: async (el) => {
      if (!(await confirmBox('Delete this shift?', { yes: 'Delete', danger: true, detail: COMES_BACK }))) return;
      await busy(el, async () => {
        await save({ t: 'times', id, del: true });
        closeSheet();
      });
    },
  };
  return s;
}
