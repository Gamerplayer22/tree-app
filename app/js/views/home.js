import { finalInvoice } from '../balances.js';
// Home: today's projects, then what's waiting on an estimate or an invoice.
// Crews see their own day, what's coming up, and their hours.
import {
  docNo,
  html, today, addDays, relDay, fmtTime, fmtDay, money, phoneLink, placeLine, mapsLink, fmtHours, fmtClock,
  plural, weekStart, parseDay, totals,
} from '../util.js';
import {
  db, state, isOwner, isOffice, jobsOn, visibleJob, invoiceBalance, invoicesOfJob, placeOfJob, clientName, userName, save, isMine, changed,
} from '../store.js';
import { svcDot, people, jobLabel, empty, ic, avatar, busy, toast } from '../ui.js';
import { payState, payLabel } from './job.js';

const show = { est: false, inv: false };
let selectedDay = '';
let status = '';
const filters = [['', 'All jobs'], ['scheduled', 'Scheduled'], ['in_progress', 'Working'], ['done', 'Done']];

export default {
  title: () => 'Home',
  render: () => (isOffice() ? officeHome() : crewHome()),
  enter: () => { selectedDay = status = ''; },
  on: {
    'day-step': (el) => {
      const delta = Number(el.dataset.delta);
      selectedDay = delta ? addDays(selectedDay || today(), delta) : '';
      if (selectedDay === today()) selectedDay = '';
      status = '';
      changed();
    },
    'day-filter': (el) => {
      status = el.dataset.status;
      changed();
    },
    'show-more': (el) => {
      show[el.dataset.which] = !show[el.dataset.which];
      changed();
    },
    start: (el) => busy(el, async () => {
      await save({ t: 'jobs', id: el.dataset.id, set: { status: 'in_progress' } });
      toast('Job started.');
    }),
    finish: (el) => busy(el, async () => {
      await save({ t: 'jobs', id: el.dataset.id, set: { status: 'done', done: today() } });
      toast('Marked done.');
    }),
    invoice: async (el) => {
      const { createInvoice } = await import('./invoice.js');
      await busy(el, () => createInvoice(db.jobs.get(el.dataset.id)));
    },
    'open-invoice': async (el) => {
      const { openInvoice } = await import('./invoice.js');
      openInvoice(el.dataset.id);
    },
  },
};

function dayHeader(day, jobs) {
  return html`<div class="workday-head">
    <div class="day-selector">
      <button aria-label="Previous day" data-act="day-step" data-delta="-1">${ic('left')}</button>
      <button aria-label="Next day" data-act="day-step" data-delta="1">${ic('right')}</button>
    </div>
    <div class="day-title">
      ${selectedDay ? html`<h1>${fmtDay(day)}</h1>
        <button class="link" data-act="day-step" data-delta="0">${ic('undo', 16)}Today</button>`
        : html`<h1>Today<small>${fmtDay(day, { weekday: 'long', month: 'short', day: 'numeric' })}</small></h1>`}
    </div>
    <div class="day-filters" role="group" aria-label="Filter jobs by status">
      ${filters.map(([value, label]) => html`<button data-act="day-filter" data-status="${value}" aria-pressed="${value === status}">
        ${label}<span>${value ? jobs.filter(j => j.status === value).length : jobs.length}</span>
      </button>`)}
    </div>
    <button class="btn primary add-job" type="button" data-act="new-job" data-date="${selectedDay}">${ic('plus', 21)}New job</button>
  </div>`;
}

function jobCard(job, { actions = false } = {}) {
  const place = placeOfJob(job);
  const dir = mapsLink(place);
  const call = phoneLink(db.clients.get(job.client_id)?.phone);
  const service = db.services.get(job.service_id);
  const team = job.people || [];
  const names = team.map(id => userName(id).split(' ')[0]);
  return html`<article class="job-card" data-stage="${job.status}" data-key="${job.id}">
    <button class="job-open" type="button" data-act="job" data-id="${job.id}">
      <span class="job-time">${job.time ? fmtTime(job.time) : 'Any time'}</span>
      <span class="job-customer"><b>${clientName(job.client_id)}</b>
        ${place ? html`<span>${ic('pin', 15)}${placeLine(place)}</span>` : ''}
      </span>
      <span class="job-work"><b>${job.title || service?.name || 'Job'}</b>
        ${service && job.title ? svcDot(job.service_id, true) : ''}
      </span>
      <span class="job-team">${people(team, 3)}<span>${team.length ? names.slice(0, 2).join(' & ') + (team.length > 2 ? ' +' + (team.length - 2) : '') : 'Unassigned'}</span></span>
      <span class="state state-${job.status}">${jobLabel(job)}</span>
      ${ic('right', 19)}
    </button>
    ${actions && place?.notes ? html`<p class="site-info">${ic('alert', 19)}${place.notes}</p>` : ''}
    ${actions ? html`<div class="job-acts">
      ${call ? html`<a class="btn" href="${call}" aria-label="Call ${clientName(job.client_id)}">${ic('phone', 21)}</a>` : ''}
      ${dir ? html`<a class="btn" href="${dir}" target="_blank" rel="noopener">${ic('directions', 19)}Directions</a>` : ''}
      ${job.status === 'scheduled' && isMine(job) ? html`<button class="btn primary" type="button" data-act="start" data-id="${job.id}">${ic('play', 19)}Start job</button>` : ''}
      ${job.status === 'in_progress' && isMine(job) ? html`<button class="btn primary" type="button" data-act="finish" data-id="${job.id}">${ic('check', 20)}Mark done</button>` : ''}
    </div>
    <div class="field-tools">
      <button type="button" class="link" data-act="job-note" data-id="${job.id}">${ic('edit', 17)}${job.notes ? 'Edit note' : 'Add note'}</button>
      <label class="link file-btn">${ic('camera', 19)}Add photo<input type="file" accept="image/*" multiple data-change="photo-add" data-owner="jobs" data-id="${job.id}"></label>
    </div>` : ''}
  </article>`;
}

function section(title, count, body, extra = '', symbol = 'schedule') {
  return html`<section class="panel">
    <header class="panel-head"><h2>${ic(symbol, 20)}${title}${count != null ? html` <span class="count">${count}</span>` : ''}</h2>${extra}</header>
    ${body}
  </section>`;
}

function moreButton(which, total, limit) {
  if (total <= limit) return '';
  return html`<button class="link more" type="button" data-act="show-more" data-which="${which}">${show[which] ? 'Show less' : `Show all ${total}`}</button>`;
}

function onTheClock() {
  const open = [...db.times.values()].filter((t) => !t.end);
  if (!open.length) return '';
  return html`<p class="on-clock">${ic('timer', 16)}<span>On the clock:</span>
    ${open.map((t) => html`<span class="name-chip">${avatar(t.user_id, 22)} ${db.users.get(t.user_id)?.name.split(' ')[0] || '?'} <span class="muted">since ${fmtClock(t.start)}</span></span>`)}
  </p>`;
}

function officeHome() {
  const jobs = [...db.jobs.values()];
  if (selectedDay === today()) selectedDay = '';
  const day = selectedDay || today();
  const daily = jobsOn(day).filter(visibleJob);
  const tj = daily.filter(j => !status || j.status === status);
  const needEstimate = jobs.filter((j) => j.status === 'request').sort((a, b) => (a.created || 0) - (b.created || 0));
  const waiting = jobs.filter((j) => j.status === 'estimate').sort((a, b) => String(a.est_sent || '').localeCompare(String(b.est_sent || '')));
  const ready = jobs.filter((j) => j.status === 'done' && !invoicesOfJob(j.id).some(finalInvoice)).sort((a, b) => String(a.done || '').localeCompare(String(b.done || '')));
  const unpaid = [...db.invoices.values()].filter(invoiceBalance).sort((a, b) => String(a.due || a.issued).localeCompare(String(b.due || b.issued)));
  const unpaidTotal = unpaid.reduce((sum, i) => sum + invoiceBalance(i), 0);
  const lim = (which) => (show[which] ? Infinity : 5);
  const estRows = [...needEstimate.map((j) => ['need', j]), ...waiting.map((j) => ['wait', j])];
  const invRows = [...ready.map((j) => ['ready', j]), ...unpaid.map((i) => ['unpaid', i])];

  return html`<div class="home-grid office-day">
    ${isOwner() && state.accountRequests.length ? html`<a class="pending-link" href="#/settings/team">
      ${ic('team', 20)}${plural(state.accountRequests.length, 'account request')} pending <span>Review ${ic('right', 17)}</span>
    </a>` : ''}
    ${dayHeader(day, daily)}
    <section aria-label="Daily schedule" class="agenda">
      ${tj.length ? html`<div class="agenda-labels"><span>Time</span><span>Client & location</span><span>Work</span><span>Crew</span><span>Status</span></div>
        <div class="job-list">${tj.map(j => jobCard(j))}</div>`
        : status ? empty('No matching jobs.', '', html`<button class="btn" data-act="day-filter" data-status="">Show all jobs</button>`)
        : empty('No jobs scheduled for this day.', '', html`<a class="btn" href="#/schedule?view=week&d=${day}">Open week</a>`)}
    </section>
    ${onTheClock()}
    <div class="stack">
      ${section('Estimates', estRows.length, estRows.length ? html`<ul class="rows">
        ${estRows.slice(0, lim('est')).map(([kind, j]) => html`<li data-key="${j.id}"><button class="row-btn" type="button" data-act="job" data-id="${j.id}">
          ${svcDot(j.service_id)}
          <span class="grow"><b>${clientName(j.client_id)}</b><span class="muted">${j.title || db.services.get(j.service_id)?.name || 'Request'}</span></span>
          <span class="row-meta">${kind === 'need'
            ? html`<span class="state state-request">Needs estimate</span><small>${ageText(j.created)}</small>`
            : html`<span class="state state-estimate">Sent, waiting</span><small>${j.est_sent ? relDay(j.est_sent) : ''}${j.total ? ` · ${money(j.total)}` : ''}</small>`}</span>
        </button></li>`)}
      </ul>${moreButton('est', estRows.length, 5)}` : empty('No estimates waiting.'), '', 'estimate')}

      ${section('Invoices', invRows.length, invRows.length ? html`<ul class="rows">
        ${invRows.slice(0, lim('inv')).map(([kind, x]) => (kind === 'ready'
          ? html`<li data-key="${x.id}"><div class="row-split">
              <button class="row-btn" type="button" data-act="job" data-id="${x.id}">${svcDot(x.service_id)}
                <span class="grow"><b>${clientName(x.client_id)}</b><span class="muted">${x.title || 'Job'} · done ${relDay(x.done)}</span></span>
                <span class="row-meta"><small>${money(totals(x.items, x.tax).total)}</small></span>
              </button>
              <button class="btn sm" type="button" data-act="invoice" aria-label="Create invoice for ${clientName(x.client_id)}" data-id="${x.id}">${ic('invoice', 16)}<span>Create</span></button>
            </div></li>`
          : html`<li data-key="${x.id}"><button class="row-btn" type="button" data-act="open-invoice" data-id="${x.id}">${ic('invoice', 18)}
              <span class="grow"><b>${clientName(x.client_id)}</b><span class="muted">Invoice ${docNo(x.no)} · ${fmtDay(x.issued)}</span></span>
              <span class="row-meta"><span class="pay pay-${payState(x)}">${payLabel(x)}</span><small>${money(invoiceBalance(x))}${x.due ? ` · due ${relDay(x.due)}` : ''}</small></span>
            </button></li>`))}
      </ul>${moreButton('inv', invRows.length, 5)}` : empty('No invoices waiting.'),
      unpaidTotal ? html`<span class="muted">Unpaid ${money(unpaidTotal)}</span>` : '', 'invoice')}
    </div>
  </div>`;
}

function ageText(ms) {
  if (!ms) return '';
  const days = Math.floor((Date.now() - ms) / 864e5);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

function crewHome() {
  const priority = (j) => j.status === 'in_progress' ? 0 : j.status === 'done' ? 2 : 1;
  const tj = jobsOn(today()).filter(visibleJob).sort((a, b) => priority(a) - priority(b));
  const upcoming = [];
  for (let i = 1; i <= 7; i++) {
    const day = addDays(today(), i);
    for (const j of jobsOn(day)) if (isMine(j)) upcoming.push(j);
  }
  const monday = parseDay(weekStart(today())).getTime();
  const mine = [...db.times.values()].filter((t) => t.user_id === state.me.id && t.start >= monday);
  const ms = mine.reduce((sum, t) => sum + ((t.end || Date.now()) - t.start), 0);

  return html`<div class="home-grid field-day">
    <section class="assignments">
      <header><h1>My day</h1><span>${fmtDay(today(), { weekday: 'long', month: 'short', day: 'numeric' })}</span></header>
      ${tj.length
      ? html`<div class="job-list">${tj.map((j) => jobCard(j, { actions: true }))}</div>`
      : empty('No jobs for you today.', 'Check the schedule or ask your supervisor.')}
    </section>
    <div class="stack">
      ${section('Coming up', upcoming.length, upcoming.length ? html`<ul class="rows">
        ${upcoming.map((j) => html`<li data-key="${j.id}"><button class="row-btn" type="button" data-act="job" data-id="${j.id}">${svcDot(j.service_id)}
          <span class="grow"><b>${clientName(j.client_id)}</b><span class="muted">${j.title || 'Job'}</span></span>
          <span class="row-meta"><b>${relDay(j.date)}</b><small>${j.time ? fmtTime(j.time) : ''}</small></span></button></li>`)}
      </ul>` : empty('Nothing else this week.'))}
      ${section('My hours this week', null, html`<p class="big-num">${fmtHours(ms)}<small> h</small></p>
        <p class="muted">${plural(mine.length, 'shift')} since Monday</p>`, '', 'clock')}
    </div>
  </div>`;
}
