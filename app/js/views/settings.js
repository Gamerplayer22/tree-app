// Settings: your account, and (owner) company details, team, crews, services,
// importing from the old app (dataImport.js), exports and backups.
import { html, raw, uid, plural, mapApp } from '../util.js';
import { api } from '../api.js';
import {
  db, state, save, isOwner, isOffice, team, crews, services, prices, changed, sync, me,
} from '../store.js';
import { importPanel, importActs, importChanges } from './dataImport.js';
import { printAllPanel, printAllActs, printAllChanges } from './printAll.js';
import { recoverPanels, recoverActs, recoverChanges, recoverInputs } from './recover.js';
import { pricesTab, pricesActs, pricesInputs } from './prices.js';
import { invoiceEditorTab, invoiceEditorActs, invoiceEditorInputs, invoiceEditorForms } from './invoiceEditor.js';
import { changes, saveEdits } from '../edits.js';
import { ic, openSheet, closeSheet, busy, toast, confirmBox, COMES_BACK, avatar, roleName, fail, secIcon } from '../ui.js';

const COLORS = ['#1e6a4b', '#257de0', '#c2569b', '#94601c', '#6a4ce2', '#0e7c86', '#b5482b', '#5f6b66', '#8a6d00', '#2f4858'];
const SERVICE_COLORS = ['#94601c', '#c2569b', '#257de0', '#00b894', '#f2a600', '#6a4ce2', '#0e7c86', '#5f6b66'];
const TABS = [['account', 'Your account', 'user'], ['company', 'Invoice editor', 'invoice', true], ['prices', 'Prices', 'cash', 'office'], ['team', 'Team and crews', 'team', 'office'], ['services', 'Services', 'tag', true], ['data', 'Import and backup', 'database', true]];

const visibleTabs = () => TABS.filter(([, , , who]) => !who || (who === 'office' ? isOffice() : isOwner()));
const currentTab = (p) => visibleTabs().find(([k]) => k === p.id);

export default {
  title: () => 'Settings',
  // Inside a section the heading names it, with a back arrow to the list (phones and small laptops).
  heading: (p) => {
    const tab = visibleTabs().length > 1 && currentTab(p);
    return tab ? html`<a class="h-back" href="#/settings" aria-label="All settings">${ic('left', 24)}</a>${tab[1]}` : 'Settings';
  },
  count: (p) => ({ services: services().length, prices: prices().length })[currentTab(p)?.[0]] ?? null,
  actions: (p) => {
    const tab = currentTab(p)?.[0];
    if (tab === 'team') return html`<button class="btn primary add" type="button" data-act="add-user" aria-label="Add employee" title="Add employee">${ic('addPerson', 22)}<span>Add employee</span></button>`;
    if (tab === 'prices' && isOwner()) return html`<button class="btn primary add" type="button" data-act="add-price" aria-label="Add a price" title="Add a price">${ic('plus', 22)}<span>Add a price</span><span class="short">Price</span></button>`;
    if (tab === 'services') return html`<button class="btn primary add" type="button" data-act="add-service" aria-label="Add a service" title="Add a service">${ic('plus', 22)}<span>Add a service</span><span class="short">Service</span></button>`;
    return '';
  },
  render: (p) => {
    const tabs = visibleTabs();
    const tab = tabs.some(([k]) => k === p.id) ? p.id : 'account';
    const root = tabs.length > 1 && !tabs.some(([k]) => k === p.id);
    return html`<div class="settings${root ? ' at-root' : ''}">
      ${tabs.length > 1 ? html`<ul class="set-list" aria-label="Settings sections">
        ${tabs.map(([k, l, i]) => html`<li><a class="set-row" href="#/settings/${k}">${ic(i, 20)}<span>${l}</span>${ic('right', 18)}</a></li>`)}
      </ul>` : ''}
      ${tabs.length > 1 ? html`<select class="set-picker" aria-label="Settings section" data-change="settings-tab">
        ${tabs.map(([k, l]) => html`<option value="${k}"${raw(k === tab ? ' selected' : '')}>${l}</option>`)}
      </select>` : ''}
      <nav class="set-nav" aria-label="Settings">${tabs.map(([k, l, i]) => html`<a href="#/settings/${k}"${raw(k === tab ? ' aria-current="page"' : '')}>${ic(i, 18)}<span>${l}</span></a>`)}</nav>
      <div class="set-body">${{ account, company: invoiceEditorTab, prices: pricesTab, team: teamTab, services: servicesTab, data: dataTab }[tab]()}</div>
    </div>`;
  },
  on: {
    ...pricesActs,
    ...invoiceEditorActs,
    backup: (el) => busy(el, async () => {
      const { backup } = await import('../backup.js');
      toast('Preparing backup. Keep this tab open.');
      try {
        const { problems = [] } = await backup() || {};
        if (problems.length) toast(`The backup is saved, but it can’t be restored until this is fixed: ${problems[0]}`, { kind: 'bad', ms: 12000 });
        else toast('Backup saved and checked.');
      } catch (err) {
        if (err.name !== 'AbortError') throw err;
      }
    }),
    'review-request': (el) => {
      const request = state.accountRequests.find(r => r.id === el.dataset.id);
      if (request) openSheet(userSheet(null, request));
    },
    'dismiss-request': async (el) => {
      const id = el.dataset.id;
      if (!await confirmBox('Dismiss this account request?', { yes: 'Dismiss' })) return;
      await busy(el, async () => {
        await api.post('dismiss-request', { id });
        await sync();
      });
    },
    'add-user': () => openSheet(userSheet(null)),
    'edit-user': (el) => openSheet(isOwner() ? userSheet(el.dataset.id) : passwordSheet(el.dataset.id)),
    'reset-pass': (el) => openSheet(passwordSheet(el.dataset.id)),
    'dismiss-pass': async (el) => {
      const id = el.dataset.id;
      if (!await confirmBox('Dismiss this password request?', { yes: 'Dismiss' })) return;
      await busy(el, async () => {
        await api.post('dismiss-password-request', { id });
        await sync();
      });
    },
    'export-csv': (el) => exportCsv(el.dataset.v),
    'add-crew': () => openSheet(crewSheet(null)),
    'edit-crew': (el) => openSheet(crewSheet(el.dataset.id)),
    'add-service': () => openSheet(serviceSheet(null)),
    'edit-service': (el) => openSheet(serviceSheet(el.dataset.id)),
    'move-service': (el) => busy(el, async () => {
      const list = services();
      const i = list.findIndex((s) => s.id === el.dataset.id);
      const j = i + Number(el.dataset.dir);
      if (j < 0 || j >= list.length) return;
      const order = [...list];
      [order[i], order[j]] = [order[j], order[i]];
      await save(order.map((s, n) => ({ t: 'services', id: s.id, set: { sort: n } })));
    }),
    'pick-logo': () => document.getElementById('logo-file')?.click(),
    'clear-logo': (el) => busy(el, () => save({ t: 'settings', set: { logo: '' } })),
    ...importActs,
    ...printAllActs,
    ...recoverActs,
  },
  input: { ...pricesInputs, ...invoiceEditorInputs, ...recoverInputs },
  change: {
    'settings-tab': (el) => { location.hash = '#/settings/' + el.value; },
    'directions-app': (el) => {
      localStorage.setItem('directions-app', el.value);
      toast('Directions app saved.', { ms: 1600 });
    },
    'logo-file': (el) => readLogo(el.files?.[0]),
    ...importChanges,
    ...printAllChanges,
    ...recoverChanges,
  },
  forms: {
    me: (form) => busy(form.querySelector('[type=submit]'), async () => {
      const f = new FormData(form);
      await save({ t: 'users', id: me().id, set: { name: f.get('name'), phone: f.get('phone'), color: f.get('color') || null } });
      state.me = { ...state.me, name: String(f.get('name')) };
      toast('Saved.');
    }),
    password: (form) => busy(form.querySelector('[type=submit]'), async () => {
      const f = new FormData(form);
      if (f.get('password') !== f.get('again')) throw new Error('The two new passwords don’t match.');
      await api.post('password', { current: f.get('current'), password: f.get('password') });
      form.reset();
      toast('Password changed. Other devices were signed out.');
    }),
    ...invoiceEditorForms,
    'start-pass': (form) => busy(form.querySelector('[type=submit]'), async () => {
      await save({ t: 'settings', set: { start_password: form.elements.start_password.value } });
      toast('Starting password saved.');
    }),
  },
};

// ---- your account ----
function account() {
  const u = db.users.get(me().id) || me();
  return html`<section class="panel narrow">
    <header class="panel-head"><h2>${secIcon('user', 'green')}Your details</h2><span class="muted small">${roleName(me().role)} · signs in as <b>${me().username}</b></span></header>
    <form class="form" data-form="me">
      <label class="field"><span>Name</span><input name="name" value="${u.name}" required maxlength="80"></label>
      <label class="field"><span>Phone</span><input name="phone" type="tel" value="${u.phone || ''}" maxlength="40"></label>
      ${swatches('color', COLORS, u.color, 'Your color on the schedule')}
      <div class="row-end"><button class="btn primary" type="submit">Save</button></div>
    </form>
  </section>
  <section class="panel narrow">
    <header class="panel-head"><h2>${secIcon('directions', 'blue')}Directions</h2></header>
    <label class="field"><span>Open routes on this device with</span>
      <select data-change="directions-app">
        ${[['google', 'Google Maps'], ['apple', 'Apple Maps']].map(([v, name]) => html`<option value="${v}"${raw(mapApp() === v ? ' selected' : '')}>${name}</option>`)}
      </select>
    </label>
  </section>
  <section class="panel narrow">
    <header class="panel-head"><h2>${secIcon('key', 'gray')}Change password</h2></header>
    <form class="form" data-form="password">
      <label class="field"><span>Current password</span><input name="current" type="password" autocomplete="current-password" required></label>
      <div class="grid2">
        <label class="field"><span>New password</span><input name="password" type="password" autocomplete="new-password" minlength="8" required></label>
        <label class="field"><span>New password again</span><input name="again" type="password" autocomplete="new-password" minlength="8" required></label>
      </div>
      <div class="row-end"><button class="btn primary" type="submit">Change password</button></div>
    </form>
  </section>
  <section class="panel narrow">
    <button class="btn" type="button" data-act="logout">${ic('logout', 18)}<span>Sign out</span></button>
  </section>`;
}

function swatches(name, list, current, label) {
  const colors = current && !list.includes(current) ? [current, ...list] : list;
  return html`<fieldset class="field"><legend>${label}</legend><div class="swatches">
    ${colors.map((c) => html`<label class="swatch" style="--c:${c}"><input type="radio" name="${name}" value="${c}"${raw(c === current ? ' checked' : '')} data-in="f"><span class="sr">${c}</span></label>`)}
  </div></fieldset>`;
}

async function readLogo(file) {
  if (!file) return;
  try {
    const img = await createImageBitmap(file);
    const scale = Math.min(1, 480 / img.width, 160 / img.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    let url = canvas.toDataURL('image/png');
    if (url.length > 130000) url = canvas.toDataURL('image/jpeg', 0.85);
    await save({ t: 'settings', set: { logo: url } });
    toast('Logo saved.');
  } catch (err) {
    fail(err?.message ? err : new Error('Couldn’t read that picture.'));
  }
}

// ---- team ----
function status(u) {
  if (!u.active) return html`<span class="muted">Turned off</span>`;
  if (!u.has_pass) return html`<span class="state state-request">No password yet</span>`;
  if (u.must_change) return html`<span class="muted">Not used yet</span>`;
  return html`<span class="muted">Can sign in</span>`;
}

// Who can do what — shown to everyone on the Team page so it's never a mystery.
const ABILITIES = [
  ['See today’s jobs, clock in and out, directions, call, “On my way” text', 1, 1, 1, 1],
  ['Start and finish jobs, add notes and photos', 'any job', 'any job', 'any job', 'their jobs'],
  ['See the whole team’s schedule and map', 1, 1, 1, 0],
  ['Add a new lead from the field', 1, 1, 1, 0],
  ['Clients, estimates, prices, scheduling, invoices', 1, 1, 0, 0],
  ['See the price list and price jobs from it', 1, 1, 0, 0],
  ['Stats and hours for everyone', 1, 1, 0, 0],
  ['Create crew and crew lead accounts, and reset their passwords', 1, 1, 0, 0],
  ['Supervisor and owner accounts, roles, invoice editor, price list, services, import, backup and printing all data', 1, 0, 0, 0],
];
function whoCanDoWhat() {
  const cell = (v) => (v === 1 ? html`<span class="yes" aria-label="Yes">${ic('check', 16)}</span>` : v === 0 ? html`<span class="no" aria-label="No">—</span>` : html`<span class="some">${v}</span>`);
  return html`<section class="panel roles-card">
    <header class="panel-head"><h2>${secIcon('key', 'violet')}Who can do what</h2></header>
    <div class="roles-scroll"><table class="table roles-table">
      <thead><tr><th></th><th>Owner</th><th>Supervisor</th><th>Crew lead</th><th>Crew</th></tr></thead>
      <tbody>${ABILITIES.map(([what, ...who]) => html`<tr><th scope="row">${what}</th>${who.map((v) => html`<td>${cell(v)}</td>`)}</tr>`)}</tbody>
    </table></div>
    <p class="muted small">Crew and crew leads never see prices, invoices or company money. Forgot a password? Tap “Forgot password?” on the sign-in screen; the owner or a supervisor sets a new one here.</p>
  </section>`;
}

function teamTab() {
  const owner = isOwner();
  const everyone = [...db.users.values()].sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name));
  const order = { owner: 0, supervisor: 1, lead: 2, crew: 3 };
  everyone.sort((a, b) => (b.active - a.active) || (order[a.role] - order[b.role]) || a.name.localeCompare(b.name));
  const resettable = (u) => owner ? u.id !== me().id : ['crew', 'lead'].includes(u.role);
  return html`${state.passwordRequests.length ? html`<section class="panel">
    <header class="panel-head"><h2>${secIcon('key', 'red')}Password requests <span class="count">${state.passwordRequests.length}</span></h2></header>
    <p class="muted small">They tapped “Forgot password?”. Check it’s really them, set a new password and tell them in person.</p>
    <ul class="rows">${state.passwordRequests.map((r) => html`<li class="request-row" data-key="${r.id}">
      <div class="grow"><b>${r.name}</b><small class="muted">${roleName(r.role)} · asked ${new Date(r.created).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</small></div>
      <button type="button" class="btn ghost" data-act="dismiss-pass" data-id="${r.id}">Dismiss</button>
      <button type="button" class="btn primary" data-act="reset-pass" data-id="${r.user_id}">${ic('key', 16)}<span>Set password</span></button>
    </li>`)}</ul>
  </section>` : ''}
  ${owner && state.accountRequests.length ? html`<section class="panel">
    <header class="panel-head"><h2>${secIcon('team', 'amber')}Account requests <span class="count">${state.accountRequests.length}</span></h2></header>
    <p class="muted small">Confirm each name with the employee before creating an account.</p>
    <ul class="rows">${state.accountRequests.map(r => html`<li class="request-row" data-key="${r.id}">
      <div class="grow"><b>${r.first_name} ${r.last_name}</b><small class="muted">${new Date(r.created).toLocaleDateString()}</small></div>
      <button type="button" class="btn ghost" data-act="dismiss-request" data-id="${r.id}">Dismiss</button>
      <button type="button" class="btn primary" data-act="review-request" data-id="${r.id}">Review</button>
    </li>`)}</ul>
  </section>` : ''}
  <section class="panel">
    <header class="panel-head"><h2>${secIcon('team', 'green')}People <span class="count">${everyone.filter((u) => u.active).length}</span></h2></header>
    ${owner ? '' : html`<p class="muted small">You can add crew and crew leads and set new passwords for them. The owner manages everyone else.</p>`}
    <ul class="rows team-list">${everyone.map((u) => {
      const can = owner || resettable(u);
      const inner = html`<i class="dot" style="--c:${u.color || '#5f6b66'}" title="Schedule color"></i>
        <span class="grow"><b>${u.name}${u.id === me().id ? ' (you)' : ''}</b><span class="muted">${roleName(u.role)}${owner && u.username ? ` · ${u.username}` : ''}</span></span>
        <span class="row-meta">${status(u)}</span>${can ? ic('right', 17) : ''}`;
      return html`<li data-key="${u.id}">${can
        ? html`<button class="row-btn" type="button" data-act="edit-user" data-id="${u.id}">${inner}</button>`
        : html`<div class="row-btn is-static">${inner}</div>`}</li>`;
    })}</ul>
  </section>
  <section class="panel">
    <header class="panel-head"><h2>${secIcon('team', 'blue')}Crews <span class="count">${crews().length}</span></h2>
      ${owner ? html`<button class="btn sm" type="button" data-act="add-crew">${ic('plus', 16)}<span>Add a crew</span></button>` : ''}</header>
    <p class="muted small">A crew is a group you can add to a job with one tap.</p>
    ${crews().length ? html`<ul class="rows">${crews().map((c) => {
      const inner = html`<i class="dot" style="--c:${c.color || '#5f6b66'}"></i><span class="grow"><b>${c.name}</b><span class="muted">${c.members.map((m) => db.users.get(m)?.name).filter(Boolean).join(', ') || 'Nobody yet'}</span></span>`;
      return html`<li data-key="${c.id}">${owner ? html`<button class="row-btn" type="button" data-act="edit-crew" data-id="${c.id}">${inner}${ic('right', 17)}</button>` : html`<div class="row-btn is-static">${inner}</div>`}</li>`;
    })}</ul>` : ''}
  </section>
  ${owner ? html`<section class="panel">
    <header class="panel-head"><h2>${secIcon('key', 'amber')}Starting password</h2></header>
    <form class="form start-pass" data-form="start-pass">
      <label class="field"><span>Password new accounts start with</span><input name="start_password" value="${state.settings.start_password || ''}" minlength="8" maxlength="200" autocomplete="off" spellcheck="false" placeholder="Type one each time instead"></label>
      <p class="muted small">Everyone must replace it the first time they sign in. Until then, anyone who knows it and their username could sign in as them, so ask new people to sign in the same day.</p>
      <div class="row-end"><button class="btn primary" type="submit">Save</button></div>
    </form>
  </section>` : ''}
  ${whoCanDoWhat()}`;
}

// Set a new password for someone else (owner: anyone; supervisor: crew and crew leads).
function passwordSheet(id) {
  const u = db.users.get(id);
  const d = { password: state.settings.start_password || '', again: state.settings.start_password || '' };
  const s = { title: () => (u ? `New password for ${u.name}` : 'New password'), track: () => d };
  s.render = () => (u ? html`<form class="form" id="pw-form" data-form="pw" autocomplete="off" novalidate>
    <p class="muted">${roleName(u.role)}. Make sure it’s really them, then tell them the new password in person. Their phones are signed out, and they choose their own password when they sign in.</p>
    <label class="field"><span>New password (8 or more characters)</span><input name="password" type="password" autocomplete="new-password" minlength="8" value="${d.password}" data-in="p" autofocus>${state.settings.start_password ? html`<small class="muted">Filled in with the starting password.</small>` : ''}</label>
    <label class="field"><span>Type it again</span><input name="again" type="password" autocomplete="new-password" minlength="8" value="${d.again}" data-in="p"></label>
    <p class="form-error" role="alert"></p>
  </form>` : html`<p class="muted">This person isn’t on the team anymore.</p>`);
  s.foot = () => html`<button class="btn" type="button" data-act="close-sheet">Cancel</button>${u ? html`<button class="btn primary" type="submit" form="pw-form">${ic('key', 18)}<span>Set password</span></button>` : ''}`;
  s.input = { p: (el) => { d[el.name] = el.value; } };
  s.forms = {
    pw: (form) => busy(form.ownerDocument.querySelector('[form="pw-form"]'), async () => {
      const err = form.querySelector('.form-error');
      if (d.password.length < 8) { err.textContent = 'Use 8 or more characters.'; return; }
      if (d.password !== d.again) { err.textContent = 'The two passwords don’t match.'; return; }
      await api.post('password', { id, password: d.password });
      await sync();
      closeSheet();
      toast(`New password set for ${u.name}. Tell them in person.`);
    }),
  };
  return s;
}

// Spreadsheet export (CSV opens in Excel, Numbers and Google Sheets).
function csvCell(v) {
  const t = v == null ? '' : String(v);
  return /[",\n\r]/.test(t) || /^[=+\-@]/.test(t) ? `"${(/^[=+\-@]/.test(t) ? "'" : '') + t.replace(/"/g, '""')}"` : t;
}
function exportCsv(kind) {
  const money = (c) => (c == null ? '' : (c / 100).toFixed(2));
  const place = (id) => db.places.get(id);
  const firstPlace = (cid) => [...db.places.values()].find((p) => p.client_id === cid);
  const client = (id) => db.clients.get(id)?.name || '';
  let head = [];
  let rows = [];
  if (kind === 'clients') {
    head = ['Name', 'Phone', 'Email', 'Address', 'City', 'State', 'ZIP', 'Status', 'Notes'];
    rows = [...db.clients.values()].map((c) => { const p = firstPlace(c.id) || {}; return [c.name, c.phone, c.email, p.address, p.city, p.state, p.zip, c.status, c.notes]; });
  } else if (kind === 'jobs') {
    head = ['Job', 'Client', 'Address', 'Service', 'What', 'Status', 'Date', 'Time', 'Crew', 'Total', 'Done', 'Notes'];
    rows = [...db.jobs.values()].map((j) => { const p = place(j.place_id) || firstPlace(j.client_id) || {}; return [j.no, client(j.client_id), [p.address, p.city].filter(Boolean).join(', '), db.services.get(j.service_id)?.name, j.title, j.status, j.date, j.time, (j.people || []).map((id) => db.users.get(id)?.name).filter(Boolean).join('; '), money(j.total), j.done, j.notes]; });
  } else {
    head = ['Invoice', 'Client', 'Issued', 'Due', 'Status', 'Total', 'Paid on', 'Paid how'];
    rows = [...db.invoices.values()].map((i) => [i.no, client(i.client_id), i.issued, i.due, i.status, money(i.total), i.paid, i.paid_how]);
  }
  const text = [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }));
  a.download = `${kind}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  toast(`${rows.length} ${kind} saved as a spreadsheet.`);
}

function userSheet(id, request = null) {
  const u = id ? db.users.get(id) : null;
  const self = id === me().id;
  const d = { name: u?.name || '', username: u?.username || '', role: u?.role || 'crew', phone: u?.phone || '', color: u?.color || COLORS[(db.users.size + 1) % COLORS.length], active: u ? Boolean(u.active) : true, password: u ? '' : state.settings.start_password || '' };
  if (request) {
    d.name = request.first_name + ' ' + request.last_name;
    d.username = d.name.normalize('NFKD').toLowerCase().replace(/\s+/g, '.').replace(/[^a-z0-9.]/g, '').slice(0, 40);
    if (!/[a-z0-9]/.test(d.username)) d.username = '';
  }
  const s = { title: () => (u ? u.name : 'Create employee account'), newPass: !u, track: () => d };
  const opened = { ...d }; // to send only what gets changed
  const newId = uid(); // kept between tries
  s.render = () => html`<form class="form" data-form="noop" autocomplete="off">
    <label class="field"><span>Name</span><input name="name" value="${d.name}" maxlength="80" data-in="f" autofocus></label>
    <div class="grid2">
      <label class="field"><span>Username</span><input name="username" value="${d.username}" maxlength="40" autocapitalize="none" spellcheck="false" data-in="f"><small class="muted">What they type to sign in.</small></label>
      <label class="field"><span>Role</span><select name="role" data-in="f"${raw(self ? ' disabled' : '')}>${(isOwner() ? ['crew', 'lead', 'supervisor', 'owner'] : ['crew', 'lead']).map((r) => html`<option value="${r}"${raw(r === d.role ? ' selected' : '')}>${roleName(r)}</option>`)}</select></label>
    </div>
    <label class="field"><span>Phone</span><input name="phone" type="tel" value="${d.phone}" maxlength="40" data-in="f"></label>
    ${swatches('color', COLORS, d.color, 'Color on the schedule')}
    ${s.newPass ? html`<label class="field"><span>${u ? 'New password' : 'Password'} (8 or more characters)</span><input name="password" type="password" autocomplete="new-password" minlength="8" value="${d.password}" data-in="f"><small class="muted">${!u && state.settings.start_password ? 'Filled in with the starting password. ' : ''}Tell them this password. They choose their own the first time they sign in.</small></label>`
      : html`<button class="btn" type="button" data-act="new-pass">${ic('key', 18)}<span>${u?.has_pass ? 'Set a new password' : 'Set a password'}</span></button>`}
    ${u && !self ? html`<label class="check"><input type="checkbox" name="active" data-in="f"${raw(d.active ? ' checked' : '')}> Can sign in (turn off when someone leaves)</label>` : ''}
  </form>`;
  s.foot = () => html`${u && !self ? html`<button class="btn ghost danger" type="button" data-act="delete">${ic('trash', 18)}<span>Delete</span></button>` : ''}
    <button class="btn" type="button" data-act="close-sheet">Cancel</button>
    <button class="btn primary" type="button" data-act="save">${u ? 'Save' : 'Create account'}</button>`;
  s.input = {
    f: (el) => {
      d[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    },
  };
  s.on = {
    'new-pass': () => {
      s.newPass = true;
      s.update();
    },
    save: (el) => busy(el, async () => {
      const fields = (x) => ({ name: x.name.trim(), username: x.username.trim(), phone: x.phone, color: x.color, ...(self ? {} : { role: x.role, active: x.active }) });
      const set = fields(d);
      if (!set.name || !set.username) throw new Error('Add a name and a username.');
      if (!u) {
        if (d.password.length < 8) throw new Error('Give them a password with 8 or more characters.');
        await save({ t: 'users', id: newId, new: true, set, password: d.password, requestId: request?.id });
        toast(`${set.name} can sign in now as “${set.username}”.`);
      } else {
        const edit = changes(fields(opened), set, u);
        if (Object.keys(edit.set).length && !await saveEdits({ t: 'users', id, ...edit })) return;
        if (s.newPass && d.password) {
          await api.post('password', { id, password: d.password });
          toast('Saved, with the new password.');
        } else {
          toast('Saved.');
        }
      }
      closeSheet();
    }),
    delete: async (el) => {
      if (!(await confirmBox(`Delete ${u.name}?`, { yes: 'Delete', danger: true, detail: 'Their past jobs and hours stay. To only stop them signing in, turn off “Can sign in” instead. ' + COMES_BACK }))) return;
      await busy(el, async () => {
        await save({ t: 'users', id, del: true });
        closeSheet();
      });
    },
  };
  return s;
}

function crewSheet(id) {
  const c = id ? db.crews.get(id) : null;
  const d = { name: c?.name || '', color: c?.color || COLORS[(db.crews.size + 2) % COLORS.length], members: [...(c?.members || [])] };
  const newId = uid(); // kept between tries
  const opened = structuredClone(d);
  const s = { title: () => (c ? c.name : 'Add a crew'), track: () => d };
  s.render = () => html`<form class="form" data-form="noop">
    <label class="field"><span>Crew name</span><input name="name" value="${d.name}" maxlength="60" placeholder="Crew 1" data-in="f" autofocus></label>
    ${swatches('color', COLORS, d.color, 'Color')}
    <fieldset class="field"><legend>Who’s on it</legend>
      <div class="chips">${team().map((u) => html`<button type="button" class="chip person" data-act="member" data-id="${u.id}" aria-pressed="${d.members.includes(u.id)}">${avatar(u.id, 20)}${u.name}</button>`)}</div>
    </fieldset>
  </form>`;
  s.foot = () => html`${c ? html`<button class="btn ghost danger" type="button" data-act="delete">${ic('trash', 18)}<span>Delete</span></button>` : ''}
    <button class="btn" type="button" data-act="close-sheet">Cancel</button>
    <button class="btn primary" type="button" data-act="save">Save</button>`;
  s.input = { f: (el) => { d[el.name] = el.value; } };
  s.on = {
    member: (el) => {
      const i = d.members.indexOf(el.dataset.id);
      if (i >= 0) d.members.splice(i, 1);
      else d.members.push(el.dataset.id);
      s.update();
    },
    save: (el) => busy(el, async () => {
      if (!d.name.trim()) throw new Error('Give the crew a name.');
      if (c) {
        const edit = changes(opened, d, c);
        if (Object.keys(edit.set).length && !await saveEdits({ t: 'crews', id, ...edit })) return;
      } else await save({ t: 'crews', id: newId, new: true, set: { ...d } });
      closeSheet();
      toast('Crew saved.');
    }),
    delete: async (el) => {
      if (!(await confirmBox(`Delete ${c.name}?`, { yes: 'Delete', danger: true, detail: 'The people stay on the team. ' + COMES_BACK }))) return;
      await busy(el, async () => {
        await save({ t: 'crews', id, del: true });
        closeSheet();
      });
    },
  };
  return s;
}

// ---- services ----
function servicesTab() {
  const list = services();
  return html`<section class="panel narrow">
    <p class="muted small sec-note">Each job has one service. The map can show one service at a time, or color houses by service.</p>
    <ul class="rows">${list.map((s, i) => html`<li data-key="${s.id}"><div class="row-split">
      <button class="row-btn" type="button" data-act="edit-service" data-id="${s.id}"><i class="dot big" style="--c:${s.color}"></i><span class="grow"><b>${s.name}</b></span>${ic('edit', 16)}</button>
      <button class="icon-btn" type="button" data-act="move-service" data-id="${s.id}" data-dir="-1" aria-label="Move ${s.name} up"${raw(i === 0 ? ' disabled' : '')}>${ic('up', 18)}</button>
      <button class="icon-btn" type="button" data-act="move-service" data-id="${s.id}" data-dir="1" aria-label="Move ${s.name} down"${raw(i === list.length - 1 ? ' disabled' : '')}>${ic('down', 18)}</button>
    </div></li>`)}</ul>
  </section>`;
}

function serviceSheet(id) {
  const sv = id ? db.services.get(id) : null;
  const used = new Set(services().map((x) => x.color));
  const d = { name: sv?.name || '', color: sv?.color || SERVICE_COLORS.find((c) => !used.has(c)) || SERVICE_COLORS[0] };
  const newId = uid(); // kept between tries
  const opened = { ...d };
  const s = { title: () => (sv ? 'Edit service' : 'Add a service'), track: () => d };
  s.render = () => html`<form class="form" data-form="noop">
    <label class="field"><span>Name</span><input name="name" value="${d.name}" maxlength="60" placeholder="Stump grinding" data-in="f" autofocus></label>
    ${swatches('color', SERVICE_COLORS, d.color, 'Color')}
    <p class="muted small">These colors are picked so they stay easy to tell apart, also for color-blind people.</p>
  </form>`;
  s.foot = () => html`${sv ? html`<button class="btn ghost danger" type="button" data-act="delete">${ic('trash', 18)}<span>Delete</span></button>` : ''}
    <button class="btn" type="button" data-act="close-sheet">Cancel</button>
    <button class="btn primary" type="button" data-act="save">Save</button>`;
  s.input = { f: (el) => { d[el.name] = el.value; } };
  s.on = {
    save: (el) => busy(el, async () => {
      if (!d.name.trim()) throw new Error('Give the service a name.');
      if (sv) {
        const edit = changes(opened, d, sv);
        if (Object.keys(edit.set).length && !await saveEdits({ t: 'services', id, ...edit })) return;
      } else await save({ t: 'services', id: newId, new: true, set: { ...d, sort: services().length } });
      closeSheet();
      toast('Service saved.');
    }),
    delete: async (el) => {
      const n = [...db.jobs.values()].filter((j) => j.service_id === id).length;
      if (!(await confirmBox(`Delete ${sv.name}?`, { yes: 'Delete', danger: true, detail: (n ? `${plural(n, 'job')} will show as “Other”. ` : '') + COMES_BACK }))) return;
      await busy(el, async () => {
        await save({ t: 'services', id, del: true });
        closeSheet();
      });
    },
  };
  return s;
}

function dataTab() {
  return html`${importPanel()}
  <section class="panel narrow">
    <header class="panel-head"><h2>${secIcon('download', 'green')}Export to a spreadsheet</h2></header>
    <p class="muted">CSV files open in Excel, Numbers or Google Sheets. Good for your accountant or a mailing list.</p>
    <div class="link-row export-row">
      <button type="button" class="btn" data-act="export-csv" data-v="clients">${ic('clients', 18)}<span>Clients</span></button>
      <button type="button" class="btn" data-act="export-csv" data-v="jobs">${ic('schedule', 18)}<span>Jobs</span></button>
      <button type="button" class="btn" data-act="export-csv" data-v="invoices">${ic('invoice', 18)}<span>Invoices</span></button>
    </div>
  </section>
  ${printAllPanel()}
  <section class="panel narrow">
    <header class="panel-head"><h2>${secIcon('database', 'gray')}Full backup</h2></header>
    <p class="muted">The ZIP includes records, photos and thumbnails. Passwords are excluded. Store it securely. For large backups use desktop Chrome or Edge.</p>
    <div class="backup-actions"><button type="button" class="btn primary" data-act="backup">${ic('download', 18)}<span>Save ZIP with photos</span></button> <a class="btn" href="/api/export" download>Records only (JSON)</a></div>
  </section>
  ${recoverPanels()}`;
}
