// Small helpers shared by every screen: safe HTML, dates, money, names.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

class Raw {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
export const raw = (s) => new Raw(String(s ?? ''));

function show(v) {
  if (v == null) return '';
  if (typeof v === 'boolean') return String(v);
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(show).join('');
  return esc(v);
}

// html`<p>${name}</p>` escapes every value, except raw() and nested html`` results.
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += show(values[i]) + strings[i + 1];
  return new Raw(out);
}

export const attr = (cond, name, value = '') => (cond ? raw(value === '' ? ` ${name}` : ` ${name}="${esc(value)}"`) : '');

// ---- dates (always the device's local day, never UTC) ----
export const pad = (n) => String(n).padStart(2, '0');
export const iso = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => iso();
export function parseDay(s) {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function addDays(s, n) {
  const d = parseDay(s);
  d.setDate(d.getDate() + n);
  return iso(d);
}
export function addMonths(s, n) {
  const d = parseDay(s);
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  return iso(d);
}
export function weekStart(s) {
  const d = parseDay(s);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return iso(d);
}
export const dayDiff = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 864e5);
export const fmtDay = (s, opts = { weekday: 'short', month: 'short', day: 'numeric' }) => (s ? parseDay(s).toLocaleDateString('en-US', opts) : '');
export const fmtDate = (s) => fmtDay(s, { month: 'short', day: 'numeric', year: 'numeric' });
export function relDay(s) {
  if (!s) return '';
  const diff = dayDiff(today(), s);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  if (diff > 1 && diff < 7) return fmtDay(s, { weekday: 'long' });
  return fmtDay(s, parseDay(s).getFullYear() === new Date().getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}
export function fmtTime(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  return `${h % 12 || 12}${m ? ':' + pad(m) : ''} ${h < 12 ? 'am' : 'pm'}`;
}
export function fmtClock(ms) {
  const d = new Date(ms);
  return fmtTime(`${pad(d.getHours())}:${pad(d.getMinutes())}`);
}
export function fmtHours(ms) {
  const mins = Math.max(0, Math.round(ms / 60000));
  return `${Math.floor(mins / 60)}:${pad(mins % 60)}`;
}
export const hoursNum = (ms) => Math.round((ms / 36e5) * 10) / 10;

// ---- money (stored as whole cents) ----
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
export const money = (cents) => (cents == null ? '' : (cents % 100 ? usd : usd0).format(cents / 100));
export const money2 = (cents) => usd.format((cents || 0) / 100);
export const toCents = (dollars) => Math.round((parseFloat(String(dollars).replace(/[$,\s]/g, '')) || 0) * 100);
// Quantities keep two decimals, the same as the server saves, so totals match while typing.
export const toQty = (v) => Math.round((Number(v) || 0) * 100) / 100;
export const centsInput = (cents) => (cents ? (cents / 100).toFixed(2).replace(/\.00$/, '') : '');

export function totals(items = [], tax = 0) {
  const sub = items.reduce((sum, it) => sum + Math.round((Number(it.q) || 0) * (Number(it.p) || 0)), 0);
  const taxAmt = Math.round((sub * (Number(tax) || 0)) / 100);
  return { sub, tax: taxAmt, total: sub + taxAmt };
}

// ---- names & misc ----
export function uid(len = 12) {
  const abc = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (const b of crypto.getRandomValues(new Uint8Array(len))) out += abc[b % abc.length];
  return out;
}
export function initials(name = '') {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}
export const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
export const byText = (key) => (a, b) => String(a[key] || '').localeCompare(String(b[key] || ''), undefined, { sensitivity: 'base' });
export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}
export const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export const digits = (s) => String(s || '').replace(/\D/g, '');
export function phoneLink(phone) {
  const d = digits(phone);
  return d.length >= 7 ? `tel:${d.length === 10 ? '+1' + d : '+' + d}` : '';
}
export const mapApp = () => localStorage.getItem('directions-app') || 'google';

export function mapsLink(place) {
  if (!place) return '';
  const q = place.lat != null && !(place.address || place.city) ? `${place.lat},${place.lng}` : [place.address, place.city, place.state, place.zip].filter(Boolean).join(', ');
  if (q && mapApp() === 'apple') return `https://maps.apple.com/?daddr=${encodeURIComponent(q)}&dirflg=d`;
  return q ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(q)}` : '';
}
export const placeLine = (p) => (p ? [p.address, p.city].filter(Boolean).join(', ') : '');
export const docNo = (no) => (/^\d+$/.test(String(no)) ? `#${no}` : String(no || ''));
export const placeFull = (p) => (p ? [p.address, [p.city, [p.state, p.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ') : '');

// Resolve the actual property on a search hit, including multi-address clients.
export function clientSearch(query) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const number = /^[+()\d.\s-]+$/.test(query) ? digits(query) : '';
  return (client, place) => {
    if (!words.length) return true;
    if (number.length >= 3 && digits(client.phone).includes(number)) return true;
    const text = fold([client.name, client.email, client.phone, placeFull(place)].join(' '));
    return words.every(word => text.includes(word));
  };
}
