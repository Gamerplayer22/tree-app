import assert from 'node:assert/strict';
import test from 'node:test';
import { firstOverlap, overlapMessage, repeatVisits } from '../app/js/visits.js';
import { clientSearch } from '../app/js/util.js';
import { shiftMs } from '../app/js/shifts.js';

const visit = {
  date: '2026-12-28', time: '09:30', hours: 1.5, status: 'scheduled',
  client_id: 'client', place_id: 'second', service_id: 'trim',
  title: 'Maple', people: ['a', 'b'], items: [{ d: 'Prune', p: 32000, q: 1 }],
};
test('repeat series counts the first visit and keeps the work, price, site and crew', () => {
  assert.deepEqual(repeatVisits(visit, 0, 2), []);
  assert.deepEqual(repeatVisits({ ...visit, date: '' }, 1, 2), []);
  assert.deepEqual(repeatVisits(visit, 2, 3), [
    { ...visit, date: '2027-01-11' }, { ...visit, date: '2027-01-25' },
  ]);
  assert.equal(repeatVisits(visit, 4, 2)[0].date, '2027-01-25');
});
test('detects conflicts on later visits and describes the shared people', () => {
  const visits = repeatVisits(visit, 1, 3);
  const conflict = { ...visits[1], people: ['b', 'c'], time: '10:15' };
  const hit = firstOverlap(visits, [conflict]);
  assert.deepEqual(hit.shared, ['b']);
  assert.match(overlapMessage(hit, id => 'Crew '+id, () => 'House'), /Crew b · House/);
});
test('ignores the edited job, adjacent times, completed work and unrelated people', () => {
  const others = [
    { id: 'self' }, { time: '11:00' }, { time: '08:00' }, { status: 'done' },
    { status: 'canceled' }, { people: ['c'] }, { time: '' }, { date: '' },
  ].map(row => ({ ...visit, ...row }));
  assert.equal(firstOverlap([visit], others, 'self'), null);
});
test('covers overnight shifts and simultaneous starts without duration', () => {
  const overnight = { ...visit, date: '2026-12-27', time: '23:30', hours: 2 };
  const next = { ...visit, time: '01:00', hours: null };
  assert.ok(firstOverlap([next], [overnight]));
  assert.ok(firstOverlap([next], [next]));
  assert.equal(firstOverlap([{ ...next, time: '01:30' }], [overnight]), null);
});
test('time reports count only the part of a shift in the selected interval', () => {
  const hour = 3600000;
  const shift = {start: 22 * hour, end: 30 * hour};
  assert.equal(shiftMs(shift, 0, 24 * hour), 2 * hour);
  assert.equal(shiftMs(shift, 24 * hour, 48 * hour), 6 * hour);
  assert.equal(shiftMs(shift, 30 * hour, 48 * hour), 0);
  assert.equal(shiftMs({start: 0, end: null}, hour, 2 * hour), hour);
});
test('client, map and job searches resolve the same property and formatted phone', () => {
  const client = { name: 'José Hill', phone: '(605) 555-0134' };
  const matches = clientSearch('jose river');
  assert.equal(matches(client, { address: '87 Pine St' }), false);
  assert.equal(matches(client, { address: '9 River Lane' }), true);
  assert.equal(clientSearch('6055550134')(client), true);
  assert.equal(clientSearch('555 River')(client, { address: '87 Pine St' }), false);
});
