// Keep future visits independent of the patch used to edit the first visit.
import { addDays, fmtDay, fmtTime } from './util.js';

export function repeatVisits(fields, every, times) {
  if (!every || !fields.date) return [];
  return Array.from({ length: times - 1 }, (_, i) => ({
    ...fields, date: addDays(fields.date, 7 * every * (i + 1)), status: 'scheduled',
  }));
}

// Compare local calendar times, including work crossing midnight. An unknown
// duration only flags a simultaneous start or a start inside a booked interval.
function span(job) {
  if (!job.date || !job.time || !['scheduled', 'in_progress'].includes(job.status)) return null;
  const start = Date.parse(job.date + 'T' + job.time + ':00Z');
  return [start, start + Math.max(1, (Number(job.hours) || 0) * 3600000)];
}

export function firstOverlap(visits, existing, ignoreId) {
  const booked = [];
  function remember(job) {
    const interval = span(job);
    if (interval && job.people?.length) booked.push({ job, interval });
  }
  for (const job of existing) if (!ignoreId || job.id !== ignoreId) remember(job);
  for (const visit of visits) {
    const range = span(visit);
    if (!range || !visit.people?.length) continue;
    for (const { job, interval } of booked) {
      if (range[0] >= interval[1] || interval[0] >= range[1]) continue;
      const shared = visit.people.filter(id => job.people.includes(id));
      if (shared.length) return { job, shared };
    }
    remember(visit);
  }
  return null;
}

export function overlapMessage(hit, person, client) {
  const { job, shared } = hit;
  return shared.map(person).join(', ') + ' · ' + client(job.client_id) + ' · ' +
    fmtDay(job.date) + ' at ' + fmtTime(job.time) + (job.hours ? ' (' + job.hours + ' h)' : '');
}
