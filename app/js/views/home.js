// Home: today's projects, then what's waiting on an estimate or an invoice.
// Crews see their own day, what's coming up, and their hours.
import {
  docNo,
  html, today, addDays, relDay, fmtTime, fmtDay, money, placeLine, mapsLink, fmtHours, fmtClock,
  plural, weekStart, parseDay, totals,
} from '../util.js';
import {
  db, state, isOffice, jobsOn, visibleJob, invoicesOfJob, placeOfJob, clientName, save, isMine, changed,
} from '../store.js';
import { svcDot, people, jobLabel, empty, ic, avatar, busy, toast } from '../ui.js';
import { payState, payLabel } from './job.js';

const show = { est: false, inv: false };

export default {
  title: () => 'Home',
  actions: () => (isOffice() ? html`<button class="btn primary" type="button" data-act="new-job">${ic('plus', 18)}<span class="hide-sm">New job</span></button>` : ''),
  render: () => (isOffice() ? officeHome() : crewHome()),
  on: {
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

function greeting() {
  const h = new Date().getHours();
  const part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  return html`<p class="hello"><b>${part}, ${state.me.name.split(' ')[0]}.</b> <span class="muted">${fmtDay(today(), { weekday: 'long', month: 'long', day: 'numeric' })}</span></p>`;
}

function todayJobs() {
  return jobsOn(today()).filter(visibleJob);
}

function jobCard(job, { actions = false } = {}) {
  const place = placeOfJob(job);
  const dir = mapsLink(place);
  return html`<article class="job-card ${job.status === 'done' ? 'is-done' : ''}" data-key="${job.id}">
    <button class="job-open" type="button" data-act="job" data-id="${job.id}">
      <span class="job-time">${job.time ? fmtTime(job.time) : 'Any time'}</span>
      <span class="job-main">
        <span class="job-l1">${svcDot(job.service_id)}<b>${clientName(job.client_id)}</b></span>
        <span class="job-l2">${job.title || db.services.get(job.service_id)?.name || 'Job'}</span>
        ${place ? html`<span class="job-l3">${placeLine(place)}</span>` : ''}
      </span>
      <span class="job-side">${people(job.people || [], 3)}<span class="state state-${job.status}">${jobLabel(job)}</span></span>
    </button>
    ${actions ? html`<div class="job-acts">
      ${dir ? html`<a class="btn" href="${dir}" target="_blank" rel="noopener">${ic('directions', 18)}<span>Directions</span></a>` : ''}
      ${job.status === 'scheduled' && isMine(job) ? html`<button class="btn primary" type="button" data-act="start" data-id="${job.id}">${ic('play', 18)}<span>Start</span></button>` : ''}
      ${job.status === 'in_progress' && isMine(job) ? html`<button class="btn primary" type="button" data-act="finish" data-id="${job.id}">${ic('check', 18)}<span>Mark done</span></button>` : ''}
    </div>` : ''}
  </article>`;
}

function section(title, count, body, extra = '') {
  return html`<section class="panel">
    <header class="panel-head"><h2>${title}${count != null ? html` <span class="count">${count}</span>` : ''}</h2>${extra}</header>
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
  const tj = todayJobs();
  const needEstimate = jobs.filter((j) => j.status === 'request').sort((a, b) => (a.created || 0) - (b.created || 0));
  const waiting = jobs.filter((j) => j.status === 'estimate').sort((a, b) => String(a.est_sent || '').localeCompare(String(b.est_sent || '')));
  const ready = jobs.filter((j) => j.status === 'done' && !invoicesOfJob(j.id).some((i) => i.status !== 'void')).sort((a, b) => String(a.done || '').localeCompare(String(b.done || '')));
  const unpaid = [...db.invoices.values()].filter((i) => i.status === 'unpaid').sort((a, b) => String(a.due || a.issued).localeCompare(String(b.due || b.issued)));
  const unpaidTotal = unpaid.reduce((sum, i) => sum + (i.total || 0), 0);
  const lim = (which) => (show[which] ? 1000 : 5);
  const estRows = [...needEstimate.map((j) => ['need', j]), ...waiting.map((j) => ['wait', j])];
  const invRows = [...ready.map((j) => ['ready', j]), ...unpaid.map((i) => ['unpaid', i])];

  return html`${greeting()}${onTheClock()}
  <div class="home-grid">
    ${section('Today’s projects', tj.length, tj.length
      ? html`<div class="job-list">${tj.map((j) => jobCard(j))}</div>`
      : empty('Nothing scheduled today.', '', html`<a class="btn sm" href="#/schedule">Open the schedule</a>`),
    html`<a class="link" href="#/schedule">Schedule ${ic('arrow', 16)}</a>`)}

    <div class="stack">
      ${section('Awaiting estimates', estRows.length, estRows.length ? html`<ul class="rows">
        ${estRows.slice(0, lim('est')).map(([kind, j]) => html`<li data-key="${j.id}"><button class="row-btn" type="button" data-act="job" data-id="${j.id}">
          ${svcDot(j.service_id)}
          <span class="grow"><b>${clientName(j.client_id)}</b><span class="muted">${j.title || db.services.get(j.service_id)?.name || 'Request'}</span></span>
          <span class="row-meta">${kind === 'need'
            ? html`<span class="state state-request">Needs estimate</span><small>${ageText(j.created)}</small>`
            : html`<span class="state state-estimate">Sent, waiting</span><small>${j.est_sent ? relDay(j.est_sent) : ''}${j.total ? ` · ${money(j.total)}` : ''}</small>`}</span>
        </button></li>`)}
      </ul>${moreButton('est', estRows.length, 5)}` : empty('No estimates waiting.'))}

      ${section('Awaiting invoices', invRows.length, invRows.length ? html`<ul class="rows">
        ${invRows.slice(0, lim('inv')).map(([kind, x]) => (kind === 'ready'
          ? html`<li data-key="${x.id}"><div class="row-split">
              <button class="row-btn" type="button" data-act="job" data-id="${x.id}">${svcDot(x.service_id)}
                <span class="grow"><b>${clientName(x.client_id)}</b><span class="muted">${x.title || 'Job'} · done ${relDay(x.done)}</span></span>
                <span class="row-meta"><span class="state state-done">Ready to invoice</span><small>${money(totals(x.items, x.tax).total)}</small></span>
              </button>
              <button class="btn sm" type="button" data-act="invoice" data-id="${x.id}">${ic('invoice', 16)}<span>Invoice</span></button>
            </div></li>`
          : html`<li data-key="${x.id}"><button class="row-btn" type="button" data-act="open-invoice" data-id="${x.id}">${ic('invoice', 18)}
              <span class="grow"><b>${clientName(x.client_id)}</b><span class="muted">Invoice ${docNo(x.no)} · ${fmtDay(x.issued)}</span></span>
              <span class="row-meta"><span class="pay pay-${payState(x)}">${payLabel(x)}</span><small>${money(x.total)}${x.due ? ` · due ${relDay(x.due)}` : ''}</small></span>
            </button></li>`))}
      </ul>${moreButton('inv', invRows.length, 5)}` : empty('No invoices waiting.'),
      unpaidTotal ? html`<span class="muted">Unpaid ${money(unpaidTotal)}</span>` : '')}
    </div>
  </div>`;
}

function ageText(ms) {
  if (!ms) return '';
  const days = Math.floor((Date.now() - ms) / 864e5);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

function crewHome() {
  const tj = todayJobs();
  const upcoming = [];
  for (let i = 1; i <= 7; i++) {
    const day = addDays(today(), i);
    for (const j of jobsOn(day)) if (isMine(j)) upcoming.push(j);
  }
  const monday = parseDay(weekStart(today())).getTime();
  const mine = [...db.times.values()].filter((t) => t.user_id === state.me.id && t.start >= monday);
  const ms = mine.reduce((sum, t) => sum + ((t.end || Date.now()) - t.start), 0);

  return html`${greeting()}
  <div class="home-grid">
    ${section('Today', tj.length, tj.length
      ? html`<div class="job-list">${tj.map((j) => jobCard(j, { actions: true }))}</div>`
      : empty('No jobs for you today.', 'Check the schedule or ask your supervisor.'))}
    <div class="stack">
      ${section('Coming up', upcoming.length, upcoming.length ? html`<ul class="rows">
        ${upcoming.map((j) => html`<li data-key="${j.id}"><button class="row-btn" type="button" data-act="job" data-id="${j.id}">${svcDot(j.service_id)}
          <span class="grow"><b>${clientName(j.client_id)}</b><span class="muted">${j.title || 'Job'}</span></span>
          <span class="row-meta"><b>${relDay(j.date)}</b><small>${j.time ? fmtTime(j.time) : ''}</small></span></button></li>`)}
      </ul>` : empty('Nothing else this week.'))}
      ${section('My hours this week', null, html`<p class="big-num">${fmtHours(ms)}<small> h</small></p>
        <p class="muted">${plural(mine.length, 'shift')} since Monday</p>`)}
    </div>
  </div>`;
}
