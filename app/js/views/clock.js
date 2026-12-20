// The clock sheet: how long you've worked, and Clock out.
import { html, fmtHours, fmtClock, weekStart, today, parseDay } from '../util.js';
import { db, state, openTime, isOffice } from '../store.js';
import { ic } from '../ui.js';

export function clockSheet() {
  const s = { title: () => 'On the clock' };
  s.render = () => {
    const open = openTime();
    if (!open) return html`<p class="muted">You’re clocked out.</p>`;
    const dayStart = parseDay(today()).getTime();
    const monday = parseDay(weekStart(today())).getTime();
    const mine = [...db.times.values()].filter((t) => t.user_id === state.me.id);
    const sum = (from) => mine.filter((t) => t.start >= from).reduce((ms, t) => ms + ((t.end || Date.now()) - t.start), 0);
    const job = open.job_id ? db.jobs.get(open.job_id) : null;
    return html`<p class="big-num">${fmtHours(Date.now() - open.start)}<small> h</small></p>
      <p>Since <b>${fmtClock(open.start)}</b>${job ? html` · ${job.title}` : ''}</p>
      ${Date.now() - open.start > 14 * 36e5 ? html`<p class="banner">That’s a long shift. If you forgot to clock out, clock out now and ask the office to fix the time.</p>` : ''}
      <dl class="stats-mini">
        <div><dt>Today</dt><dd>${fmtHours(sum(dayStart))} h</dd></div>
        <div><dt>This week</dt><dd>${fmtHours(sum(monday))} h</dd></div>
      </dl>
      ${isOffice() ? html`<a class="link" href="#/stats?tab=hours" data-act="go" data-href="#/stats?tab=hours">Everyone’s hours ${ic('arrow', 16)}</a>` : ''}`;
  };
  s.foot = () => (openTime() ? html`<button class="btn" type="button" data-act="close-sheet">Keep working</button>
    <button class="btn primary" type="button" data-act="clock-out">${ic('clock', 18)}<span>Clock out</span></button>` : '');
  return s;
}
