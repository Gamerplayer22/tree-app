// Work only counts inside the local reporting window, even on overnight shifts.
export function shiftMs(shift, from, to = Date.now()) {
  return Math.max(0, Math.min(shift.end ?? Date.now(), to) - Math.max(shift.start, from));
}
