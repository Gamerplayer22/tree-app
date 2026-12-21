// Starts the app: sign-in, the frame around every screen, switching screens,
// and the clicks/typing that every screen shares.
import { html, raw, fmtHours, fmtClock, today } from './util.js';
import { icon } from './icons.js';
import { api, whenSignedOut } from './api.js';
import {
  db, state, sync, onChange, changed, isOffice, openTime, clock,
} from './store.js';
import { morph, openSheet, closeSheet, requestClose, currentSheet, inSheet, toast, fail, busy, avatar, roleName, go } from './ui.js';
import { showLogin, showFirstPassword } from './views/login.js';
import { APP_NAME } from './brand.js';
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
    // If sign-out started without a signal, revoke the cookie before
    // restoring any session. No personal data is stored in this flag.
    if (localStorage.getItem('signout-pending')) {
      try { await api.post('logout'); } catch (err) { if (err.status !== 401) throw err; }
      localStorage.removeItem('signout-pending');
    }
    const res = await api.get('me');
    if (res.me) return enter(res.me);
    showLogin(root, res, enter);
  } catch (err) {
    root.innerHTML = String(html`<main class="auth"><div class="auth-card"><h1>Can’t reach the app</h1><p class="muted">${err.message}</p><button class="btn primary big" data-act="retry">Try again</button></div></main>`);
  }
}

async function enter(me) {
  if (me.mustChange) return showFirstPassword(root, me, () => enter({ ...me, mustChange: false }), signedOut);
  state.me = me;
  if (!started) {
    started = true;
    onChange(() => {
      const viewer = document.querySelector('dialog.viewer[open]');
      if (viewer && !db.photos.has(viewer.dataset.photo)) viewer.close();
      paint();
      currentSheet()?.update();
    });
    window.addEventListener('hashchange', route);
    let day = today();
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      const now = today();
      if (day !== now) {
        day = now;
        changed();
      } else paintTop();
      sync();
    };
    setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', () => sync());
    window.addEventListener('offline', () => {
      state.offline = true;
      paintTop();
    });
    if ('serviceWorker' in navigator && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }
  shell();
  await route();
  await sync();
}

const sessions = typeof BroadcastChannel === 'function' ? new BroadcastChannel('tree-session') : null;
sessions?.addEventListener('message', resetSessionPage);

function resetSessionPage() {
  history.replaceState(null, '', '/');
  location.reload();
}
window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

function signedOut() {
  sessions?.postMessage('logout');
  resetSessionPage();
}

// ---- top navigation ----
function navLinks(cls) {
  return NAV.filter(([, , , office]) => !office || isOffice()).map(([name, label, ic]) => html`<a class="${cls}" href="#/${name === 'home' ? '' : name}" data-nav="${name}">${raw(icon(ic, 20))}<span>${label}</span></a>`);
}

function shell() {
  root.innerHTML = String(html`<div class="shell">
    <header class="toolbar">
      <div class="toolbar-in">
        <a class="brand" href="#/"><span class="brand-plate"><img src="/logo.png" alt="" width="938" height="294"></span><span id="brand" class="sr"></span></a>
        <nav aria-label="Main">${navLinks('nav-link')}</nav>
        <div class="account" id="account"></div>
      </div>
    </header>
    <div class="main">
      <div id="top"></div>
      <main id="view" class="view" tabindex="-1"></main>
    </div>
  </div>`);
}

function shiftButton() {
  const open = openTime();
  if (open) {
    return html`<button class="clock on" type="button" data-act="clock" title="On the clock since ${fmtClock(open.start)}">
      <i class="pulse" aria-hidden="true"></i><span>Clock out</span><small>${fmtHours(Date.now() - open.start)}</small></button>`;
  }
  return html`<button class="clock" type="button" ${raw(state.ready ? '' : 'disabled')} data-act="clock">${raw(icon('clock', 24))}<span>Clock in</span></button>`;
}

function paintTop() {
  const top = document.getElementById('top');
  if (!top || !current.view) return;
  const v = current.view;
  morph(document.getElementById('account'), html`${shiftButton()}
    <a href="#/settings" aria-label="Your account" title="${state.me.name} · ${roleName(state.me.role)}">${avatar(state.me.id, 42)}</a>`);
  // One compact heading for every screen: title, a muted count, and the add action on the right.
  const heading = !v.noHeading?.(current.p);
  const count = state.ready ? v.count?.(current.p) : null;
  morph(top, html`${state.offline ? html`<div class="offline" role="status">Offline · Changes can’t be saved. Reconnect and try again.</div>` : ''}
    ${heading ? html`<div class="page-heading"><h1>${v.heading ? v.heading(current.p) : v.title(current.p)}${count != null && count !== '' ? html`<span class="h-count">${count}</span>` : ''}</h1>
      ${v.actions ? html`<div class="h-acts">${v.actions(current.p)}</div>` : ''}</div>` : ''}`);
}

function paint() {
  if (!current.view) return;
  const brand = document.getElementById('brand');
  if (brand) brand.textContent = state.settings.company || APP_NAME;
  document.title = `${current.view.title(current.p)} · ${state.settings.company || APP_NAME}`;
  const el = document.getElementById('view');
  if (!state.ready) {
    paintTop();
    morph(el, html`<div class="empty" role="status">Loading your work…<button class="btn" data-act="refresh">Retry</button></div>`);
    return;
  }
  morph(el, current.view.render(current.p));
  // The heading comes after the screen so it can show counts the screen just worked out.
  paintTop();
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

// A slower screen import must not win after another navigation.
let navigation = 0;
async function route() {
  const request = ++navigation;
  const p = parseHash();
  let load = VIEWS[p.name];
  if (!load || (p.name === 'stats' && !isOffice())) {
    location.replace('#/');
    return;
  }
  let view;
  try {
    view = await load();
    if (request !== navigation) return;
    sessionStorage.removeItem('reloaded');
  } catch {
    if (request !== navigation) return;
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
  const detailChanged = same && current.p.id !== p.id;
  if (detailChanged && (p.name === 'clients' || p.name === 'settings')) window.scrollTo(0, 0);
  if (!same) current.view?.leave?.();
  current = { name: p.name, view, p };
  if (!same) {
    document.getElementById('view').innerHTML = '';
    window.scrollTo(0, 0);
    view.enter?.(p);
  } else if (view.route) {
    view.route(p);
  }
  paint();
  if (!same) document.getElementById('view')?.focus({ preventScroll: true });
}

// ---- clicks, typing and forms, for every screen and sheet ----
const GLOBAL = {
  retry: () => location.reload(),
  'close-sheet': () => requestClose(),
  job: (el) => openJob(el.dataset.id),
  'job-note': (el) => openJob(el.dataset.id, true),
  'new-job': (el) => newJob({ client_id: el.dataset.client || '', place_id: el.dataset.place || '', date: el.dataset.date || '', service_id: el.dataset.service || '' }),
  go: (el) => go(el.dataset.href),
  'new-lead': async () => (await import('./views/lead.js')).newLead(),
  clock: (el) => clockAction(el),
  'clock-out': (el) => busy(el, async () => {
    await clock('out');
    closeSheet();
    toast('Clocked out. Nice work.');
  }),
  logout: (el) => busy(el, async () => {
    try {
      await api.post('logout');
    } catch (err) {
      if (err.status === 401) return signedOut();
      if (err.status !== 0) throw err;
      localStorage.setItem('signout-pending', '1');
    }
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
  const tab = e.target.closest('[data-nav]');
  if (tab?.dataset.nav === current.name) window.scrollTo(0, 0);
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
