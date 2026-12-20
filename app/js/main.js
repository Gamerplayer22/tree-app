// Starts the app: sign-in, the frame around every screen, switching screens,
// and the clicks/typing that every screen shares.
import { html, raw, fmtHours, fmtClock } from './util.js';
import { icon } from './icons.js';
import { api, whenSignedOut } from './api.js';
import {
  state, sync, loadCache, forget, onChange, isOffice, openTime, clock,
} from './store.js';
import { morph, openSheet, closeSheet, currentSheet, inSheet, toast, fail, busy, avatar, roleName, go } from './ui.js';
import { showLogin } from './views/login.js';
import home from './views/home.js';
import clients from './views/clients.js';
import { openJob, newJob } from './views/job.js';
import { addPhotos, openViewer } from './photos.js';

const VIEWS = {
  home: async () => home,
  clients: async () => clients,
  map: () => import('./views/map.js').then((m) => m.default),
  schedule: () => import('./views/schedule.js').then((m) => m.default),
  stats: () => import('./views/stats.js').then((m) => m.default),
  settings: () => import('./views/settings.js').then((m) => m.default),
};

const NAV = [
  ['home', 'Home', 'home'],
  ['clients', 'Clients', 'clients'],
  ['map', 'Map', 'map'],
  ['schedule', 'Schedule', 'schedule'],
  ['stats', 'Stats', 'stats', true],
  ['settings', 'Settings', 'settings'],
];

const root = document.getElementById('app');
let current = { name: '', view: null, p: null };
let started = false;

// ---- start ----
whenSignedOut(() => signedOut());
boot();

async function boot() {
  try {
    const res = await api.get('me');
    if (res.me) return enter(res.me);
    showLogin(root, res, enter);
  } catch (err) {
    // Offline: open with what this device saved last time.
    if (err.status === 0 && (await loadCache(null))) return enter(state.me, true);
    root.innerHTML = String(html`<main class="auth"><div class="auth-card"><h1>Can’t reach the app</h1><p class="muted">${err.message}</p><button class="btn primary big" onclick="location.reload()">Try again</button></div></main>`);
  }
}

async function enter(me, offline = false) {
  if (!offline) {
    state.me = me;
    await loadCache(me);
  }
  if (!started) {
    started = true;
    onChange(() => {
      paint();
      currentSheet()?.update();
    });
    window.addEventListener('hashchange', route);
    setInterval(() => document.visibilityState === 'visible' && sync(), 30000);
    setInterval(() => document.visibilityState === 'visible' && paintTop(), 30000);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && sync());
    window.addEventListener('online', () => sync());
    if ('serviceWorker' in navigator && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }
  shell();
  await route();
  if (!offline) await sync();
}

async function signedOut() {
  closeSheet(true);
  current.view?.leave?.();
  current = { name: '', view: null, p: null };
  await forget();
  const res = await api.get('me').catch(() => ({ me: null, setup: false }));
  showLogin(root, res, enter);
}

// ---- the frame: sidebar on wide screens, tab bar on phones ----
function navLinks(cls) {
  return NAV.filter(([, , , office]) => !office || isOffice()).map(([name, label, ic]) => html`<a class="${cls}" href="#/${name === 'home' ? '' : name}" data-nav="${name}">${raw(icon(ic, 20))}<span>${label}</span></a>`);
}

function shell() {
  root.innerHTML = String(html`<div class="shell">
    <aside class="side">
      <div class="brand"><span class="brand-mark">${raw(icon('tree', 18))}</span><span class="brand-name" id="brand"></span></div>
      <nav class="side-nav" aria-label="Main">${navLinks('nav-link')}</nav>
      <a class="side-me" id="side-me" href="#/settings"></a>
    </aside>
    <div class="main">
      <header class="top" id="top"></header>
      <main id="view" class="view" tabindex="-1"></main>
    </div>
    <nav class="tabs" aria-label="Main">${navLinks('tab')}</nav>
  </div>`);
}

function clockPill() {
  const open = openTime();
  if (open) {
    return html`<button class="clock on" type="button" data-act="clock" title="On the clock since ${fmtClock(open.start)}">
      <i class="pulse" aria-hidden="true"></i><span>${fmtHours(Date.now() - open.start)} h</span><span class="sr"> on the clock. Clock out</span></button>`;
  }
  return html`<button class="clock" type="button" data-act="clock">${raw(icon('clock', 16))}<span>Clock in</span></button>`;
}

function paintTop() {
  const top = document.getElementById('top');
  if (!top || !current.view) return;
  const v = current.view;
  morph(top, html`<div class="top-title">
      <h1>${v.title(current.p)}</h1>
      ${state.offline ? html`<span class="offline" title="Changes can’t be saved until you’re back online">Offline</span>` : ''}
    </div>
    <div class="top-actions">${v.actions?.(current.p) || ''}${clockPill()}</div>`);
}

function paint() {
  if (!current.view) return;
  const brand = document.getElementById('brand');
  if (brand) brand.textContent = state.settings.company || 'Tree App';
  const meLink = document.getElementById('side-me');
  if (meLink) morph(meLink, html`${avatar(state.me.id, 30)}<span><b>${state.me.name}</b><small>${roleName(state.me.role)}</small></span>`);
  document.title = `${current.view.title(current.p)} · ${state.settings.company || 'Tree App'}`;
  paintTop();
  const el = document.getElementById('view');
  morph(el, current.view.render(current.p));
  current.view.after?.(el, current.p);
  for (const a of document.querySelectorAll('[data-nav]')) {
    if (a.dataset.nav === current.name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

// ---- screens: #/clients/abc?x=1 → { name: 'clients', id: 'abc', q: {x: '1'} }
function parseHash() {
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, id] = path.split('/');
  return { name: name || 'home', id: id ? decodeURIComponent(id) : '', q: Object.fromEntries(new URLSearchParams(query || '')) };
}

async function route() {
  const p = parseHash();
  let load = VIEWS[p.name];
  if (!load || (p.name === 'stats' && !isOffice())) {
    location.replace('#/');
    return;
  }
  let view;
  try {
    view = await load();
    sessionStorage.removeItem('reloaded');
  } catch {
    // After an update the old screen files are gone: reload once to get the new ones.
    if (navigator.onLine && !sessionStorage.getItem('reloaded')) {
      sessionStorage.setItem('reloaded', '1');
      location.reload();
      return;
    }
    toast('Couldn’t open that screen. Check your connection.', { kind: 'bad' });
    return;
  }
  if (currentSheet()) closeSheet(true);
  const same = current.name === p.name;
  if (!same) current.view?.leave?.();
  current = { name: p.name, view, p };
  if (!same) {
    document.getElementById('view').innerHTML = '';
    window.scrollTo(0, 0);
    view.enter?.(p);
  }
  paint();
  if (!same) document.getElementById('view')?.focus({ preventScroll: true });
}

// ---- clicks, typing and forms, for every screen and sheet ----
const GLOBAL = {
  'close-sheet': () => closeSheet(),
  job: (el) => openJob(el.dataset.id),
  'new-job': (el) => newJob({ client_id: el.dataset.client || '', date: el.dataset.date || '', service_id: el.dataset.service || '' }),
  go: (el) => go(el.dataset.href),
  clock: (el) => clockAction(el),
  'clock-out': (el) => busy(el, async () => {
    await clock('out');
    closeSheet();
    toast('Clocked out. Nice work.');
  }),
  logout: (el) => busy(el, async () => {
    await api.post('logout');
    signedOut();
  }),
  refresh: () => sync(),
  'photo-open': (el) => openViewer(el.closest('[data-ids]').dataset.ids.split(','), Number(el.dataset.i)),
};
const GLOBAL_CHANGE = { 'photo-add': (el) => addPhotos(el) };

async function clockAction(el) {
  const open = openTime();
  if (!open) {
    await busy(el, async () => {
      const rows = await clock('in');
      const t = rows?.times?.[0];
      toast(`Clocked in at ${fmtClock(t?.start || Date.now())}.`);
    });
    return;
  }
  const { clockSheet } = await import('./views/clock.js');
  openSheet(clockSheet());
}

// A screen file that vanished after an update: reload to get the new version.
function oops(err) {
  if (/dynamically imported module|Importing a module script|error loading dynamically/i.test(String(err?.message)) && navigator.onLine) {
    location.reload();
    return;
  }
  fail(err);
}

function handlerFor(kind, name, el) {
  const sheet = currentSheet();
  const global = kind === 'on' ? GLOBAL[name] : kind === 'change' ? GLOBAL_CHANGE[name] : null;
  if (sheet && inSheet(el)) return sheet[kind]?.[name] || global;
  return current.view?.[kind]?.[name] || global;
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = handlerFor('on', el.dataset.act, el);
  if (!fn) return;
  e.preventDefault();
  Promise.resolve(fn(el, e, current.p)).catch(oops);
});

for (const type of ['input', 'change']) {
  document.addEventListener(type, (e) => {
    const el = e.target.closest(type === 'input' ? '[data-in]' : '[data-change]');
    if (!el) return;
    const fn = handlerFor(type === 'input' ? 'input' : 'change', type === 'input' ? el.dataset.in : el.dataset.change, el);
    if (fn) Promise.resolve(fn(el, e, current.p)).catch(oops);
  });
}

document.addEventListener('submit', (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const fn = handlerFor('forms', form.dataset.form, form);
  if (fn) Promise.resolve(fn(form, e, current.p)).catch(oops);
});
