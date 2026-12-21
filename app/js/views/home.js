import { update } from '../edits.js';
import { shiftMs } from '../shifts.js';
import { finalInvoice } from '../balances.js';
// Home: today's projects, then what's waiting on an estimate or an invoice.
// Crews see their own day, what's coming up, and their hours.
import {
  docNo,
  html, raw, today, addDays, relDay, fmtTime, fmtDay, money, phoneLink, placeLine, mapsLink, fmtHours, fmtClock,
  plural, weekStart, parseDay, totals,
} from '../util.js';
import {
  db, state, isOwner, isOffice, jobsOn, visibleJob, invoiceBalance, invoicesOfJob, placeOfJob, clientName, userName, isMine, changed,
  canWork, isLead, shop,
} from '../store.js';
import { svcDot, people, jobLabel, empty, ic, avatar, busy, toast, secIcon } from '../ui.js';
import { payState, payLabel } from './job.js';

const show = { lead: false, est: false, inv: false };
let nextWatch = null;
let selectedDay = '';
let queue = 'jobs';
let billing = 'ready';
let status = '';
const filters = [['', 'All jobs'], ['scheduled', 'Scheduled'], ['in_progress', 'Working'], ['done', 'Done']];

const viewDay = () => (selectedDay && selectedDay !== today() ? selectedDay : today());
function dayName(day) {
  const rel = relDay(day);
  return ['Today', 'Tomorrow', 'Yesterday'].includes(rel) ? rel : fmtDay(day, { weekday: 'long' });
}

export default {
  title: () => 'Home',
  heading: () => (isOffice() ? 'Home' : 'My day'),
  count: () => (isOffice() ? null : plural(jobsOn(today()).filter(visibleJob).length, 'job')),
  actions: () => (isOffice()
    ? html`<button class="btn primary add home-add" type="button" aria-label="New job" data-act="new-job" data-date="${viewDay()}">${ic('plus', 20)}<span>New job</span><span class="short">Job</span></button>
      ${queue === 'addPerson' ? html`<button class="btn primary add queue-add" type="button" aria-label="New lead" data-act="new-lead">${ic('plus', 20)}<span>New lead</span><span class="short">Lead</span></button>` : ''}
      ${queue === 'invoice' ? html`<a class="billing-link" href="#/stats">Money Map ${ic('right', 16)}</a>` : ''}`
    : isLead() ? html`<button class="btn primary add" type="button" aria-label="New lead" data-act="new-lead">${ic('addPerson', 22)}<span>New lead</span><span class="short">Lead</span></button>` : ''),
  render: () => (isOffice() ? officeHome() : crewHome()),
  // The pinned "Start next job" button only shows once that job's own Start button has scrolled away.
  after: (el) => {
    nextWatch?.disconnect();
    const bar = el.querySelector('.next-bar');
    const target = bar && el.querySelector(`.job-card[data-key="${bar.dataset.for}"] [data-act="start"]`);
    if (!target || typeof IntersectionObserver !== 'function') return bar?.classList.remove('away');
    nextWatch = new IntersectionObserver(([e]) => bar.classList.toggle('away', e.isIntersecting), { rootMargin: '0px 0px -90px 0px' });
    nextWatch.observe(target);
  },
  leave: () => nextWatch?.disconnect(),
  enter: () => { selectedDay = status = ''; queue = 'jobs'; },
  on: {
    queue: el => { queue = el.dataset.queue; changed(); },
    'day-step': (el) => {
      const delta = Number(el.dataset.delta);
      selectedDay = delta ? addDays(selectedDay || today(), delta) : '';
      if (selectedDay === today()) selectedDay = '';
      status = '';
      changed();
    },
    summary: el => {
      const target = el.dataset.target;
      if (target === 'hours') { location.hash = '#/stats?tab=hours'; return; }
      if (target === 'ready' || target === 'open') { location.hash = '#/stats?show=' + target; return; }
      status = target === 'unassigned' ? 'unassigned' : '';
      queue = 'jobs';
      changed();
    },
    'day-filter': (el) => {
      status = el.dataset.status;
      changed();
    },
    'billing-list': el => {
      billing = el.dataset.list;
      show.inv = false;
      changed();
    },
    'show-more': (el) => {
      show[el.dataset.which] = !show[el.dataset.which];
      changed();
    },
    start: (el) => busy(el, async () => {
      if (await update('jobs', el.dataset.id, { status: 'in_progress' })) toast('Job started.');
    }),
    finish: (el) => busy(el, async () => {
      if (await update('jobs', el.dataset.id, { status: 'done', done: today() })) toast('Marked done.');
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

function dayHeader(day) {
  const rel = dayName(day);
  const date = fmtDay(day, ['Today', 'Tomorrow', 'Yesterday'].includes(rel) ? { weekday: 'long', month: 'long', day: 'numeric' } : { month: 'long', day: 'numeric', year: 'numeric' });
  return html`<div class="day-bar">
      <p class="day-date">${date}</p>
      <div class="day-step" role="group" aria-label="Change day">
        <button class="icon-btn" type="button" aria-label="Previous day" data-act="day-step" data-delta="-1">${ic('left', 20)}</button>
        <button class="btn sm" type="button" data-act="day-step" data-delta="0" aria-pressed="${!selectedDay}">Today</button>
        <button class="icon-btn" type="button" aria-label="Next day" data-act="day-step" data-delta="1">${ic('right', 20)}</button>
      </div>
    </div>`;
}

function dayFilters(jobs) {
  return html`<div class="seg day-filters" role="group" aria-label="Filter jobs by status">
      ${filters.map(([value, label]) => html`<button type="button" data-act="day-filter" data-status="${value}" aria-pressed="${value === status}">
        ${value ? label : 'All'}<span>${value ? jobs.filter(j => j.status === value).length : jobs.length}</span>
      </button>`)}
    </div>`;
}

function jobCard(job, { actions = false } = {}) {
  const place = placeOfJob(job);
  const dir = mapsLink(place);
  const call = phoneLink(db.clients.get(job.client_id)?.phone);
  // Housecall Pro's "On my way": one tap opens a ready-made text to the client (the phone sends it, no extra service).
  const omw = actions && call && job.status === 'scheduled' && canWork(job)
    ? `${call.replace('tel:', 'sms:')}?&body=${encodeURIComponent(`Hi, this is ${state.me.name.split(' ')[0]} from ${state.settings.company || 'the tree crew'}. I'm on my way to ${place ? placeLine(place).split(',')[0] : 'your place'}.`)}`
    : '';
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
      <span class="job-team${team.length ? '' : ' nobody'}">${people(team, 3)}<span>${team.length ? names.slice(0, 2).join(' & ') + (team.length > 2 ? ' +' + (team.length - 2) : '') : 'Unassigned'}</span></span>
      <span class="state state-${job.status}">${jobLabel(job)}</span>
      ${ic('right', 19)}
    </button>
    ${actions && place?.notes ? html`<p class="site-info">${ic('alert', 19)}${place.notes}</p>` : ''}
    ${actions ? html`<footer class="visit-actions">
      <div class="job-acts">
        ${call ? html`<a class="btn" href="${call}" aria-label="Call ${clientName(job.client_id)}">${ic('phone', 20)}Call</a>` : ''}
        ${dir ? html`<a class="btn" href="${dir}" target="_blank" rel="noopener">${ic('directions', 19)}Directions</a>` : ''}
        ${job.status === 'scheduled' && canWork(job) ? html`<button class="btn primary" type="button" data-act="start" data-id="${job.id}">${ic('play', 19)}Start job</button>` : ''}
        ${job.status === 'in_progress' && canWork(job) ? html`<button class="btn primary" type="button" data-act="finish" data-id="${job.id}">${ic('check', 20)}Mark done</button>` : ''}
      </div>
      <div class="field-tools">
        ${omw ? html`<a class="link" href="${omw}">${ic('send', 17)}On my way</a>` : ''}
        <button type="button" class="link" data-act="job-note" data-id="${job.id}">${ic('edit', 17)}Note</button>
        <label class="link file-btn">${ic('camera', 19)}Photo<input type="file" accept="image/*" multiple data-change="photo-add" data-owner="jobs" data-id="${job.id}"></label>
      </div>
    </footer>` : ''}
  </article>`;
}

function section(title, count, body, extra = '', symbol = 'schedule', tone = 'green') {
  return html`<section class="panel list-sec" data-section="${symbol}">
    <header class="panel-head"><h2>${secIcon(symbol, tone)}${title}${count != null ? html` <span class="count">${count}</span>` : ''}</h2>${extra}</header>
    ${body}
  </section>`;
}

function moreButton(which, total, limit) {
  if (total <= limit) return '';
  return html`<button class="link more" type="button" data-act="show-more" data-which="${which}" aria-expanded="${show[which]}">${show[which] ? 'Show less' : `View all ${total}`}</button>`;
}

function onTheClock() {
  const open = [...db.times.values()].filter((t) => !t.end).sort((a, b) => a.start - b.start);
  if (!open.length) return '';
  return section('On the clock', open.length, html`<ul class="rows">
    ${open.map((t) => html`<li data-key="${t.id}" class="row-btn clock-row">
      <span class="grow"><b>${db.users.get(t.user_id)?.name || 'Someone'}</b><span class="muted">Since ${fmtClock(t.start)}</span></span>
      <span class="row-meta"><b>${fmtHours(Date.now() - t.start)} h</b></span>
    </li>`)}
  </ul>`, '', 'timer', 'blue');
}

function officeHome() {
  const jobs = [...db.jobs.values()];
  if (selectedDay === today()) selectedDay = '';
  const day = selectedDay || today();
  const daily = jobsOn(day).filter(visibleJob);
  const unassigned = j => !j.people?.length && !['done','canceled'].includes(j.status);
  const tj = daily.filter(j => status === 'unassigned' ? unassigned(j) : !status || j.status === status);
  const needEstimate = jobs.filter((j) => j.status === 'request').sort((a, b) => (a.created || 0) - (b.created || 0));
  const waiting = jobs.filter((j) => j.status === 'estimate').sort((a, b) => String(a.est_sent || '').localeCompare(String(b.est_sent || '')));
  const ready = jobs.filter((j) => j.status === 'done' && !invoicesOfJob(j.id).some(finalInvoice)).sort((a, b) => String(a.done || '').localeCompare(String(b.done || '')));
  const unpaid = [...db.invoices.values()].filter(invoiceBalance).sort((a, b) => Number(payState(b) === 'late') - Number(payState(a) === 'late') || String(a.due || a.issued).localeCompare(String(b.due || b.issued)));
  const unpaidTotal = unpaid.reduce((sum, i) => sum + invoiceBalance(i), 0);
  const lim = (which) => (show[which] ? Infinity : 5);
  const invoiceCount = ready.length + unpaid.length;
  const showReady = (billing === 'ready' && ready.length > 0) || !unpaid.length;
  const invRows = showReady ? ready : unpaid;

  const readyTotal = ready.reduce((sum, j) => sum + totals(j.items, j.tax).total, 0);
  const overdue = unpaid.filter((i) => payState(i) === 'late').length;
  const nobody = daily.filter(unassigned).length;
  const clocked = [...db.times.values()].filter((t) => !t.end).length;
  const fact = (label, value, note = '', tone = '', action = '') => html`<div class="${tone}"><dt>${action ? html`<button type="button" data-act="summary" data-target="${action}">${label}</button>` : label}</dt><dd>${value}</dd>${note ? html`<small>${note}</small>` : ''}</div>`;

  const queues = [['jobs', 'Jobs', daily.length], ['addPerson', 'Leads', needEstimate.length],
    ['estimate', 'Estimates', waiting.length], ['invoice', 'Invoices', invoiceCount]];
  return html`<div class="home-grid office-day" data-show="${queue}">
    <div class="day-main">
    ${isOwner() && state.accountRequests.length ? html`<a class="pending-link" href="#/settings/team">
      ${ic('team', 20)}${plural(state.accountRequests.length, 'account request')} pending <span>Review ${ic('right', 17)}</span>
    </a>` : ''}
    ${state.passwordRequests.length ? html`<a class="pending-link" href="#/settings/team">
      ${ic('key', 20)}${plural(state.passwordRequests.length, 'password request')} <span>Set a new one ${ic('right', 17)}</span>
    </a>` : ''}
    <div class="work-queues" role="group" aria-label="Office lists">
      ${queues.map(([id, label, count]) => html`<button type="button" data-act="queue" data-queue="${id}" aria-pressed="${queue === id}">${label} <span>${count}</span></button>`)}
    </div>
    ${dayHeader(day)}
    <dl class="day-stats" aria-label="This day at a glance">
      ${fact(selectedDay ? 'Jobs' : 'Jobs today', daily.length, `${daily.filter((j) => j.status === 'in_progress').length} working · ${daily.filter((j) => j.status === 'done').length} done`, '', 'all')}
      ${fact('Unassigned', nobody, nobody ? 'need a crew' : 'none waiting', nobody ? 'warn' : '', 'unassigned')}
      ${fact('On the clock', clocked, clocked === 1 ? 'person' : 'people', '', 'hours')}
      ${fact('Ready to invoice', money(readyTotal), plural(ready.length, 'job'), '', 'ready')}
      ${fact('Unpaid', money(unpaidTotal), overdue ? `${overdue} overdue` : 'none overdue', overdue ? 'warn' : '', 'open')}
    </dl>
    <section aria-label="Jobs for ${fmtDay(day)}" class="agenda">
      <header class="panel-head"><h2>${secIcon('schedule', 'green')}Jobs <span class="count">${daily.length}</span></h2>${dayFilters(daily)}</header>
      ${status === 'unassigned' ? html`<button type="button" class="link clear-queue" data-act="day-filter" data-status="">Unassigned only · Show all jobs</button>` : ''}
      ${tj.length ? html`<div class="agenda-labels"><span>Time</span><span>Client & location</span><span>Work</span><span>Crew</span><span>Status</span></div>
        <div class="job-list">${tj.map(j => jobCard(j))}</div>`
        : status ? empty('No matching jobs.', '', html`<button class="btn" data-act="day-filter" data-status="">Show all jobs</button>`)
        : empty('No jobs scheduled for this day.', '', html`<a class="btn" href="#/schedule?view=week&d=${day}">Open week</a>`)}
    </section>
    </div>
    <div class="stack">
      ${section('Leads', needEstimate.length, needEstimate.length ? html`<ul class="rows">
        ${needEstimate.slice(0, lim('lead')).map((j) => html`<li data-key="${j.id}"><button class="row-btn" type="button" data-act="job" data-id="${j.id}">
          <span class="grow"><b>${clientName(j.client_id)}</b><span class="muted">${j.title || db.services.get(j.service_id)?.name || 'New request'}</span></span>
          <span class="row-meta"><span class="state state-request">Needs estimate</span><small>${ageText(j.created)}</small></span>
        </button></li>`)}
      </ul>${moreButton('lead', needEstimate.length, 5)}` : empty('No new leads.'),
      html`<button class="btn sm" type="button" data-act="new-lead">${ic('plus', 16)}<span>New lead</span></button>`, 'addPerson', 'red')}

      ${section('Estimates sent', waiting.length, waiting.length ? html`<ul class="rows">
        ${waiting.slice(0, lim('est')).map((j) => html`<li data-key="${j.id}"><button class="row-btn" type="button" data-act="job" data-id="${j.id}">
          <span class="grow"><b>${clientName(j.client_id)}</b><span class="muted">${j.title || db.services.get(j.service_id)?.name || 'Estimate'}</span></span>
          <span class="row-meta">${j.total ? html`<b>${money(j.total)}</b>` : ''}<span class="state state-estimate">${j.est_sent ? `Sent ${relDay(j.est_sent)}` : 'Waiting'}</span></span>
        </button></li>`)}
      </ul>${moreButton('est', waiting.length, 5)}` : empty('No estimates waiting for an answer.'), '', 'estimate', 'violet')}

      ${section('Invoices', invoiceCount, invoiceCount ? html`
      <div class="billing-lists" role="group" aria-label="Invoice lists">
        <button type="button" data-act="billing-list" data-list="ready" aria-pressed="${showReady}"${ready.length ? '' : raw(' disabled')}>To invoice <span>${ready.length}</span></button>
        <button type="button" data-act="billing-list" data-list="unpaid" aria-pressed="${!showReady}"${unpaid.length ? '' : raw(' disabled')}>Unpaid <span>${unpaid.length}</span></button>
      </div>
      <ul class="rows">
        ${invRows.slice(0, lim('inv')).map(x => (showReady
          ? html`<li data-key="${x.id}"><div class="row-split">
              <button class="row-btn" type="button" data-act="job" data-id="${x.id}">${svcDot(x.service_id)}
                <span class="grow"><b>${clientName(x.client_id)}</b><span class="muted">${x.title || 'Job'}</span></span>
                <span class="row-meta"><b>${money(totals(x.items, x.tax).total)}</b><small>${x.done ? relDay(x.done) : 'Done'}</small></span>
              </button>
              <button class="btn sm" type="button" data-act="invoice" aria-label="Create invoice for ${clientName(x.client_id)}" data-id="${x.id}">${ic('invoice', 16)}<span>Create</span></button>
            </div></li>`
          : html`<li data-key="${x.id}"><button class="row-btn" type="button" data-act="open-invoice" data-id="${x.id}">
              <span class="grow"><b>${clientName(x.client_id)}</b><span class="muted">Invoice ${docNo(x.no)}${x.due ? ` · due ${relDay(x.due)}` : ` · ${fmtDay(x.issued)}`}</span></span>
              <span class="row-meta"><b>${money(invoiceBalance(x))}</b><span class="pay pay-${payState(x)}">${payLabel(x)}</span></span>
            </button></li>`))}
      </ul>${moreButton('inv', invRows.length, 5)}` : empty('No invoices waiting.'),
      unpaidTotal ? html`<span class="muted">Unpaid ${money(unpaidTotal)}</span>` : '', 'invoice', 'amber')}
      ${onTheClock()}
    </div>
  </div>`;
}

function ageText(ms) {
  if (!ms) return '';
  const days = Math.floor((Date.now() - ms) / 864e5);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

// Straight-line distance between two addresses, in miles (a rough "how far is the next stop").
function milesBetween(a, b) {
  if (a?.lat == null || b?.lat == null) return null;
  const r = (d) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

// When nothing is underway, one big pinned button starts the next job (the working job already sits first, with its own button).
function nextBar(jobs) {
  const mine = jobs.filter(isMine);
  if (mine.some((j) => j.status === 'in_progress')) return '';
  const next = mine.filter((j) => j.status === 'scheduled').sort((a, b) => String(a.time || '99').localeCompare(String(b.time || '99')))[0];
  if (!next) return '';
  return html`<div class="next-bar away" data-for="${next.id}"><button class="btn primary" type="button" data-act="start" data-id="${next.id}">${ic('play', 19)}<span>Start next job · ${clientName(next.client_id)}${next.time ? `, ${fmtTime(next.time)}` : ''}</span></button></div>`;
}

// Crew lead: everyone else's jobs today, so they can run the whole day.
function teamToday() {
  const others = jobsOn(today()).filter((j) => !isMine(j) && j.status !== 'canceled').sort((a, b) => String(a.time || '99').localeCompare(String(b.time || '99')));
  return section('Team today', others.length, others.length ? html`<ul class="rows">
    ${others.map((j) => html`<li data-key="${j.id}"><button class="row-btn" type="button" data-act="job" data-id="${j.id}">
      <span class="grow"><b>${clientName(j.client_id)}</b><span class="muted">${j.time ? fmtTime(j.time) + ' · ' : ''}${(j.people || []).map((id) => userName(id).split(' ')[0]).join(', ') || 'Nobody assigned'}</span></span>
      <span class="row-meta"><span class="state state-${j.status}">${jobLabel(j)}</span></span>
    </button></li>`)}
  </ul>` : empty('Nobody else is working today.'), '', 'team', 'blue');
}

function crewHome() {
  const priority = (j) => j.status === 'in_progress' ? 0 : j.status === 'done' ? 2 : 1;
  const tj = jobsOn(today()).filter(visibleJob).sort((a, b) => priority(a) - priority(b));
  const completed = tj.filter(j => j.status === 'done').length;
  const upcoming = [];
  for (let i = 1; i <= 7; i++) {
    const day = addDays(today(), i);
    for (const j of jobsOn(day)) if (isMine(j)) upcoming.push(j);
  }
  const monday = parseDay(weekStart(today())).getTime();
  const nextMonday = parseDay(addDays(weekStart(today()), 7)).getTime();
  const mine = [...db.times.values()].filter((t) => t.user_id === state.me.id && t.start < nextMonday && (t.end ?? Date.now()) > monday);
  const ms = mine.reduce((sum, t) => sum + shiftMs(t, monday, nextMonday), 0);

  return html`<div class="home-grid field-day">
    <section class="assignments panel" aria-label="My jobs today">
      <header class="panel-head">
        <h2 class="day-date">${secIcon('schedule')}${fmtDay(today(), { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
        ${tj.length ? html`<div class="day-progress">
          <span><b>${completed}</b> of ${tj.length} done</span>
          <progress max="${tj.length}" value="${completed}" aria-label="Jobs done today"></progress>
        </div>` : ''}
      </header>
      ${shop() ? html`<p class="shop-row">${ic('building', 18)}<span class="grow"><b>Meet at the shop</b><span class="muted">${shop().address}</span></span>
        <a class="btn sm" href="${mapsLink(shop())}" target="_blank" rel="noopener" aria-label="Directions to the shop">${ic('directions', 16)}<span>Directions</span></a></p>` : ''}
      ${tj.length
      ? html`<div class="job-list">${tj.map((j, i) => {
        const prev = tj[i - 1];
        const from = !prev && j.status === 'scheduled' ? shop() : prev && prev.status !== 'done' && j.status !== 'done' ? placeOfJob(prev) : null;
        const mi = from ? milesBetween(from, placeOfJob(j)) : null;
        return html`${mi != null ? html`<p class="leg" data-key="leg-${j.id}">${ic('directions', 15)}About ${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi from the ${prev ? 'job above' : 'shop'}</p>` : ''}${jobCard(j, { actions: true })}`;
      })}</div>${nextBar(tj)}`
      : empty('No jobs for you today.', 'Check the schedule or ask your supervisor.')}
    </section>
    <div class="stack">
      ${isLead() ? teamToday() : ''}
      ${section('Coming up', upcoming.length, upcoming.length ? html`<ul class="rows">
        ${upcoming.map((j) => html`<li data-key="${j.id}"><button class="row-btn" type="button" data-act="job" data-id="${j.id}">${svcDot(j.service_id)}
          <span class="grow"><b>${clientName(j.client_id)}</b><span class="muted">${j.title || 'Job'}</span></span>
          <span class="row-meta"><b>${relDay(j.date)}</b><small>${j.time ? fmtTime(j.time) : ''}</small></span></button></li>`)}
      </ul>` : empty('Nothing else this week.'), '', 'calplus', 'green')}
      ${section('My hours this week', null, html`<div class="week-total">
        <strong>${fmtHours(ms)}<small> h</small></strong>
        <span class="muted">${plural(mine.length, 'shift')} since Monday</span>
      </div>`, '', 'clock', 'blue')}
    </div>
  </div>`;
}
