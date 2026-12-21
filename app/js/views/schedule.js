// Schedule: the week (who goes where each day) or the whole month at once.
// The office can drag a job to another day; anyone can open a job to see it.
import { update } from '../edits.js';
import {
  html, raw, today, addDays, addMonths, weekStart, parseDay, iso, fmtDay, fmtTime, relDay, plural,
} from '../util.js';
import { db, state, isOffice, isLead, jobsOn, team, clientName, changed, placeOfJob, userName } from '../store.js';
import { firstOverlap, overlapMessage } from '../visits.js';
import { confirmBox, svcDot, people, jobLabel, empty, ic, toast, fail } from '../ui.js';

const ui = { mode: 'week', d: today(), who: null, day: null, pool: false };

function who() {
  if (!isOffice() && !isLead()) return 'me';
  if (ui.who == null) ui.who = '';
  return ui.who;
}

function filterJob(job) {
  const w = who();
  if (!w) return true;
  const id = w === 'me' ? state.me.id : w;
  return (job.people || []).includes(id);
}

const dayJobs = (day) => jobsOn(day).filter(filterJob);

function toSchedule() {
  return [...db.jobs.values()].filter((j) => j.status === 'scheduled' && !j.date).sort((a, b) => (a.created || 0) - (b.created || 0));
}

export default {
  title: () => 'Schedule',
  actions: () => {
    if (!isOffice()) return '';
    const count = toSchedule().length;
    return html`${count ? html`<button type="button" class="waiting-jobs" data-act="pool" aria-expanded="${ui.pool}">
      ${ic('calplus', 18)}<span>To schedule</span> <b>${count}</b>
    </button>` : ''}
    <button class="btn primary add" type="button" aria-label="New job" data-act="new-job" data-date="${ui.d}">${ic('plus', 20)}<span>New job</span><span class="short">Job</span></button>`;
  },
  enter: (p) => {
    if (p.q.d && /^\d{4}-\d{2}-\d{2}$/.test(p.q.d)) {
      ui.d = p.q.d;
      ui.pool = false;
      ui.who = null;
    }
    if (p.q.view === 'month' || p.q.view === 'week') ui.mode = p.q.view;
    ui.day = ui.mode === 'month' ? ui.d : null;
    document.addEventListener('dragstart', onDragStart);
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('dragleave', onDragLeave);
    document.addEventListener('drop', onDrop);
    document.addEventListener('dragend', clearDrop);
  },
  leave: () => {
    document.removeEventListener('dragstart', onDragStart);
    document.removeEventListener('dragover', onDragOver);
    document.removeEventListener('dragleave', onDragLeave);
    document.removeEventListener('drop', onDrop);
    document.removeEventListener('dragend', clearDrop);
  },
  render: () => {
    const pool = isOffice() ? toSchedule() : [];
    return html`<div class="sched ${pool.length && ui.pool ? 'pool-open' : ''}">
      <div class="sched-bar">
        <div class="day-bar">
          <p class="day-date">${rangeTitle()}</p>
          <div class="day-step" role="group" aria-label="Change ${ui.mode}">
            <button type="button" class="icon-btn" data-act="step" data-v="-1" aria-label="Previous ${ui.mode}">${ic('left', 20)}</button>
            <button type="button" class="btn sm" data-act="today">Today</button>
            <button type="button" class="icon-btn" data-act="step" data-v="1" aria-label="Next ${ui.mode}">${ic('right', 20)}</button>
          </div>
        </div>
        <div class="seg seg-row" role="group" aria-label="View">
          <button type="button" data-act="mode" data-v="week" aria-pressed="${ui.mode === 'week'}">Week</button>
          <button type="button" data-act="mode" data-v="month" aria-pressed="${ui.mode === 'month'}">Month</button>
        </div>
        ${isOffice() || isLead() ? html`<div class="list-tools sched-tools">
          <label class="search">${ic('team', 18)}<select aria-label="Whose jobs" data-change="who">
            <option value=""${raw(who() === '' ? ' selected' : '')}>Everyone</option>
            <option value="me"${raw(who() === 'me' ? ' selected' : '')}>Just me</option>
            ${team().filter((u) => u.id !== state.me.id).map((u) => html`<option value="${u.id}"${raw(who() === u.id ? ' selected' : '')}>${u.name}</option>`)}
          </select></label>
        </div>` : ''}
      </div>
      <div class="sched-body">
        ${ui.mode === 'week' ? week() : month()}
        ${pool.length && ui.pool ? poolPanel(pool) : ''}
      </div>
    </div>`;
  },
  on: {
    'week-day': (el) => {
      ui.d = el.dataset.day;
      changed();
    },
    mode: (el) => {
      if (ui.day) ui.d = ui.day;
      ui.mode = el.dataset.v;
      ui.day = ui.mode === 'month' ? ui.d : null;
      changed();
    },
    step: (el) => {
      const n = Number(el.dataset.v);
      ui.d = ui.mode === 'week' ? addDays(ui.d, 7 * n) : addMonths(ui.d, n);
      ui.day = ui.mode === 'month' ? ui.d : null;
      changed();
    },
    today: () => {
      ui.d = today();
      ui.day = ui.mode === 'month' ? today() : null;
      changed();
    },
    pool: () => {
      ui.pool = !ui.pool;
      changed();
    },
    'pick-day': (el) => {
      ui.day = el.dataset.day;
      ui.d = ui.day;
      changed();
    },
    'open-week': (el) => {
      ui.mode = 'week';
      ui.d = el.dataset.day;
      ui.day = null;
      changed();
    },
  },
  change: {
    who: (el) => {
      ui.who = el.value;
      changed();
    },
  },
};

function rangeTitle() {
  if (ui.mode === 'month') return fmtDay(ui.d, { month: 'long', year: 'numeric' });
  const start = weekStart(ui.d);
  const end = addDays(start, 6);
  const a = parseDay(start);
  const b = parseDay(end);
  const sameMonth = a.getMonth() === b.getMonth();
  return `${fmtDay(start, { month: 'short', day: 'numeric' })} – ${fmtDay(end, sameMonth ? { day: 'numeric' } : { month: 'short', day: 'numeric' })}, ${b.getFullYear()}`;
}

function card(job, compact = false) {
  const office = isOffice() && job.status === 'scheduled';
  const svc = db.services.get(job.service_id);
  const place = placeOfJob(job);
  return html`<button type="button" class="sj is-${job.status}" data-act="job" data-id="${job.id}" data-key="${job.id}"${raw(office ? ' draggable="true"' : '')} style="--c:${svc?.color || '#8a938e'}">
    <span class="sj-top"><span class="sj-time">${job.time ? fmtTime(job.time) : ''}</span>${job.status === 'done' ? html`<span class="sj-done">${ic('check', 14)}Done</span>` : job.status === 'in_progress' ? html`<span class="sj-work">Working</span>` : ['request', 'estimate'].includes(job.status) ? html`<span class="sj-req">${jobLabel(job)}</span>` : ''}</span>
    <b class="sj-name">${clientName(job.client_id)}</b>
    ${compact ? '' : html`<span class="sj-what">${job.title || svc?.name || 'Job'}</span>`}
    ${compact || !(place?.address || place?.city) ? '' : html`<span class="sj-where">${place.address || place.city}</span>`}
    ${(job.people || []).length ? html`<span class="sj-people">${people(job.people, 4)}<span class="sj-names">${job.people.map((id) => userName(id).split(' ')[0]).slice(0, 3).join(', ')}${job.people.length > 3 ? ` +${job.people.length - 3}` : ''}</span></span>` : html`<span class="sj-nobody">Nobody yet</span>`}
  </button>`;
}

function week() {
  const start = weekStart(ui.d);
  const t = today();
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  return html`<div class="week">
    <div class="week-picker" role="group" aria-label="Choose a day">
      ${days.map(day => html`<button type="button" data-act="week-day" data-day="${day}" aria-pressed="${day === ui.d}" aria-label="${fmtDay(day)}, ${plural(dayJobs(day).length, 'job')}">
        ${fmtDay(day, { weekday: 'short' })}<b>${parseDay(day).getDate()}</b>
        <i class="${dayJobs(day).length ? 'has-jobs' : ''}"></i>
      </button>`)}
    </div>
    ${days.map((day) => {
      const jobs = dayJobs(day);
      return html`<section class="wday ${day === ui.d ? 'is-selected' : ''} ${day === t ? 'is-today' : ''} ${day < t ? 'is-past' : ''}" data-drop="${day}" data-key="${day}" aria-label="${fmtDay(day, { weekday: 'long', month: 'long', day: 'numeric' })}">
        <header class="wday-head"><span class="wday-name">${fmtDay(day, { weekday: 'short' })}</span><span class="wday-num">${parseDay(day).getDate()}</span>
          ${jobs.length ? html`<span class="muted small">${plural(jobs.length, 'job')}</span>` : ''}</header>
        <div class="wday-jobs">${jobs.length ? jobs.map((j) => card(j)) : html`<p class="muted week-empty">No jobs scheduled</p>`}</div>
        ${isOffice() ? html`<button type="button" class="wday-add" data-act="new-job" data-date="${day}" aria-label="Add a job on ${fmtDay(day)}">${ic('plus', 16)}<span>Add</span></button>` : ''}
      </section>`;
    })}
  </div>`;
}

function month() {
  const first = parseDay(ui.d);
  first.setDate(1);
  const startDay = weekStart(iso(first));
  const month = first.getMonth();
  const t = today();
  const weeks = [];
  for (let d = startDay; weeks.length < 6; d = addDays(d, 7)) {
    if (weeks.length >= 4 && parseDay(d).getMonth() !== month) break;
    weeks.push(d);
  }
  const sel = ui.day && ui.day.slice(0, 7) === ui.d.slice(0, 7) ? ui.day : null;
  const selJobs = sel ? dayJobs(sel) : [];
  return html`<div class="month" role="grid" aria-label="${fmtDay(ui.d, { month: 'long', year: 'numeric' })}">
    <div class="mhead" role="row">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((n) => html`<span role="columnheader">${n}</span>`)}</div>
    ${weeks.map((ws) => html`<div class="mweek" role="row">
      ${Array.from({ length: 7 }, (_, i) => addDays(ws, i)).map((day) => {
        const jobs = dayJobs(day);
        const out = parseDay(day).getMonth() !== month;
        return html`<div class="mday ${out ? 'is-out' : ''} ${day === t ? 'is-today' : ''} ${day === sel ? 'is-sel' : ''}" role="gridcell" data-drop="${day}" data-key="${day}">
          <button type="button" class="mday-num" data-act="pick-day" data-day="${day}" aria-label="${fmtDay(day, { weekday: 'long', month: 'long', day: 'numeric' })}, ${plural(jobs.length, 'job')}">${parseDay(day).getDate()}</button>
          <div class="mday-jobs">
            ${jobs.slice(0, 3).map((j) => html`<button type="button" class="mjob ${j.status === 'done' ? 'is-done' : ''}" data-act="job" data-id="${j.id}" data-key="${j.id}"${raw(isOffice() && j.status === 'scheduled' ? ' draggable="true"' : '')} style="--c:${db.services.get(j.service_id)?.color || '#8a938e'}"><i></i><span>${clientName(j.client_id)}</span></button>`)}
            ${jobs.length > 3 ? html`<button type="button" class="mmore" data-act="pick-day" data-day="${day}">+${jobs.length - 3} more</button>` : ''}
          </div>
          <span class="mdots" aria-hidden="true">${jobs.slice(0, 5).map((j) => html`<i style="--c:${db.services.get(j.service_id)?.color || '#8a938e'}"></i>`)}</span>
        </div>`;
      })}
    </div>`)}
  </div>
  ${sel ? html`<section class="panel day-panel">
    <header class="panel-head"><h2>${relDay(sel)} <span class="count">${selJobs.length}</span></h2>
      <div class="link-row">${isOffice() ? html`<button class="btn sm" type="button" data-act="new-job" data-date="${sel}">${ic('plus', 16)}<span>Add</span></button>` : ''}
      <button class="btn sm" type="button" data-act="open-week" data-day="${sel}">See week</button></div></header>
    ${selJobs.length ? html`<div class="day-jobs">${selJobs.map((j) => card(j))}</div>` : html`<p class="muted pad">Nothing this day.</p>`}
  </section>` : ''}`;
}

function poolPanel(pool) {
  return html`<aside class="pool" data-drop="">
    <h3>To schedule <span class="count">${pool.length}</span></h3>
    <p class="muted small">Open an approved job to set its day and crew.</p>
    <div class="pool-jobs">${pool.map((j) => card(j))}</div>
  </aside>`;
}

// ---- drag a job to another day (office, mouse) ----
let dragId = null;
function onDragStart(e) {
  const el = e.target.closest?.('[data-act=job][draggable=true]');
  if (!el) return;
  dragId = el.dataset.id;
  e.dataTransfer.setData('text/plain', dragId);
  e.dataTransfer.effectAllowed = 'move';
  el.classList.add('dragging');
}
function onDragOver(e) {
  if (!dragId) return;
  const zone = e.target.closest?.('[data-drop]');
  if (!zone) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('.drop-on').forEach((n) => n !== zone && n.classList.remove('drop-on'));
  zone.classList.add('drop-on');
}
function onDragLeave(e) {
  const zone = e.target.closest?.('[data-drop]');
  if (zone && !zone.contains(e.relatedTarget)) zone.classList.remove('drop-on');
}
function clearDrop() {
  dragId = null;
  document.querySelectorAll('.drop-on, .dragging').forEach((n) => n.classList.remove('drop-on', 'dragging'));
}
async function onDrop(e) {
  const zone = e.target.closest?.('[data-drop]');
  const id = dragId;
  clearDrop();
  if (!zone || !id) return;
  e.preventDefault();
  const job = db.jobs.get(id);
  const day = zone.dataset.drop || null;
  if (!isOffice() || job?.status !== 'scheduled' || job.date === day) return;
  const set = { date: day };
  const hit = firstOverlap([{ ...job, ...set }], db.jobs.values(), id);
  if (hit && !await confirmBox('Overlapping crew assignment', {
    detail: overlapMessage(hit, userName, clientName), yes: 'Move anyway', no: 'Keep original day'
  })) return;
  try {
    if (await update('jobs', id, set)) toast(day ? `Moved to ${relDay(day)}.` : 'Moved back to “To schedule”.');
  } catch (err) {
    fail(err);
  }
}
