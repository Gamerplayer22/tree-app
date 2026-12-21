// Settings: your account, and (owner) company details, team, crews, services,
// importing from CanopyPin, and backups.
import { html, raw, uid, plural, mapApp } from '../util.js';
import { api } from '../api.js';
import {
  db, state, save, isOwner, team, crews, services, changed, resync, sync, me,
} from '../store.js';
import { ic, openSheet, closeSheet, busy, toast, confirmBox, avatar, roleName, fail } from '../ui.js';

const COLORS = ['#1e6a4b', '#257de0', '#c2569b', '#94601c', '#6a4ce2', '#0e7c86', '#b5482b', '#5f6b66', '#8a6d00', '#2f4858'];
const SERVICE_COLORS = ['#94601c', '#c2569b', '#257de0', '#00b894', '#f2a600', '#6a4ce2', '#0e7c86', '#5f6b66'];
const TABS = [['account', 'Your account', 'user'], ['company', 'Company', 'building', true], ['team', 'Team and crews', 'team', true], ['services', 'Services', 'tag', true], ['data', 'Import and backup', 'database', true]];
const imp = { file: null, plan: null, people: [], copyCompany: true, running: '', done: null, error: '' };

const visibleTabs = () => TABS.filter(([, , , owner]) => !owner || isOwner());
const currentTab = (p) => visibleTabs().find(([k]) => k === p.id);

export default {
  title: () => 'Settings',
  // Inside a section the heading names it, with a back arrow to the list (phones and small laptops).
  heading: (p) => {
    const tab = visibleTabs().length > 1 && currentTab(p);
    return tab ? html`<a class="h-back" href="#/settings" aria-label="All settings">${ic('left', 24)}</a>${tab[1]}` : 'Settings';
  },
  count: (p) => (currentTab(p)?.[0] === 'services' ? services().length : null),
  actions: (p) => {
    const tab = currentTab(p)?.[0];
    if (tab === 'team') return html`<button class="btn primary add" type="button" data-act="add-user" aria-label="Add employee" title="Add employee">${ic('addPerson', 22)}<span>Add employee</span></button>`;
    if (tab === 'services') return html`<button class="btn primary add" type="button" data-act="add-service" aria-label="Add a service" title="Add a service">${ic('plus', 22)}<span>Add a service</span><span class="short">Service</span></button>`;
    return '';
  },
  render: (p) => {
    const tabs = TABS.filter(([, , , owner]) => !owner || isOwner());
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
      <div class="set-body">${{ account, company, team: teamTab, services: servicesTab, data: dataTab }[tab]()}</div>
    </div>`;
  },
  on: {
    backup: (el) => busy(el, async () => {
      const { backup } = await import('../backup.js');
      toast('Preparing backup. Keep this tab open.');
      try {
        await backup();
        toast('Backup prepared.');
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
    'edit-user': (el) => openSheet(userSheet(el.dataset.id)),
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
    'run-import': (el) => busy(el, () => runImport()),
    'reset-import': () => {
      Object.assign(imp, { file: null, plan: null, people: [], running: '', done: null, error: '' });
      changed();
    },
  },
  change: {
    'settings-tab': (el) => { location.hash = '#/settings/' + el.value; },
    'directions-app': (el) => {
      localStorage.setItem('directions-app', el.value);
      toast('Directions app saved.', { ms: 1600 });
    },
    'logo-file': (el) => readLogo(el.files?.[0]),
    'cp-file': (el) => readImport(el.files?.[0]),
    'import-role': (el) => {
      const person = imp.people.find((x) => x.id === el.dataset.id);
      if (person) person.choice = el.value;
    },
    'copy-company': (el) => {
      imp.copyCompany = el.checked;
    },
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
    company: (form) => busy(form.querySelector('[type=submit]'), async () => {
      const f = Object.fromEntries(new FormData(form));
      await save({ t: 'settings', set: { company: f.company, phone: f.phone, email: f.email, address: f.address, tax: Number(f.tax) || 0, due_days: Number(f.due_days) || 0, pay_note: f.pay_note, terms: f.terms } });
      toast('Company details saved.');
    }),
  },
};

// ---- your account ----
function account() {
  const u = db.users.get(me().id) || me();
  return html`<section class="panel narrow">
    <header class="panel-head"><h2>Your details</h2><span class="muted small">${roleName(me().role)} · signs in as <b>${me().username}</b></span></header>
    <form class="form" data-form="me">
      <label class="field"><span>Name</span><input name="name" value="${u.name}" required maxlength="80"></label>
      <label class="field"><span>Phone</span><input name="phone" type="tel" value="${u.phone || ''}" maxlength="40"></label>
      ${swatches('color', COLORS, u.color, 'Your color on the schedule')}
      <div class="row-end"><button class="btn primary" type="submit">Save</button></div>
    </form>
  </section>
  <section class="panel narrow">
    <header class="panel-head"><h2>Directions</h2></header>
    <label class="field"><span>Open routes on this device with</span>
      <select data-change="directions-app">
        ${[['google', 'Google Maps'], ['apple', 'Apple Maps']].map(([v, name]) => html`<option value="${v}"${raw(mapApp() === v ? ' selected' : '')}>${name}</option>`)}
      </select>
    </label>
  </section>
  <section class="panel narrow">
    <header class="panel-head"><h2>Change password</h2></header>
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
  return html`<fieldset class="field"><legend>${label}</legend><div class="swatches">
    ${list.map((c) => html`<label class="swatch" style="--c:${c}"><input type="radio" name="${name}" value="${c}"${raw(c === current ? ' checked' : '')} data-in="f"><span class="sr">${c}</span></label>`)}
  </div></fieldset>`;
}

// ---- company ----
function company() {
  const s = state.settings;
  return html`<section class="panel narrow">
    <header class="panel-head"><h2>Company details</h2><span class="muted small">Shown on invoices and estimates</span></header>
    <form class="form" data-form="company">
      <label class="field"><span>Company name</span><input name="company" value="${s.company || ''}" required maxlength="100"></label>
      <div class="grid2">
        <label class="field"><span>Phone</span><input name="phone" value="${s.phone || ''}" maxlength="40"></label>
        <label class="field"><span>Email</span><input name="email" type="email" value="${s.email || ''}" maxlength="120"></label>
      </div>
      <label class="field"><span>Address</span><input name="address" value="${s.address || ''}" maxlength="200"></label>
      <div class="grid2">
        <label class="field"><span>Sales tax %</span><input name="tax" type="number" step="any" min="0" max="30" value="${s.tax ?? ''}" placeholder="0"></label>
        <label class="field"><span>Invoices due after (days)</span><input name="due_days" type="number" min="0" max="120" value="${s.due_days ?? 15}"></label>
      </div>
      <label class="field"><span>How to pay (printed on invoices)</span><input name="pay_note" value="${s.pay_note || ''}" maxlength="500" placeholder="Checks to … · Card by phone …"></label>
      <label class="field"><span>Terms (printed at the bottom)</span><textarea name="terms" rows="3" maxlength="1500">${s.terms || ''}</textarea></label>
      <div class="row-end"><button class="btn primary" type="submit">Save</button></div>
    </form>
  </section>
  <section class="panel narrow">
    <header class="panel-head"><h2>Logo</h2><span class="muted small">PNG or JPG, shown on printed invoices</span></header>
    <div class="logo-row">
      ${s.logo ? html`<img class="logo-prev" src="${s.logo}" alt="Company logo">` : html`<span class="muted">No logo yet.</span>`}
      <input id="logo-file" type="file" accept="image/png,image/jpeg,image/webp" hidden data-change="logo-file">
      <button class="btn" type="button" data-act="pick-logo">${ic('upload', 18)}<span>${s.logo ? 'Change logo' : 'Add logo'}</span></button>
      ${s.logo ? html`<button class="btn ghost" type="button" data-act="clear-logo">Remove</button>` : ''}
    </div>
  </section>`;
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
  return html`<span class="muted">Can sign in</span>`;
}

function teamTab() {
  const everyone = [...db.users.values()].sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name));
  return html`${state.accountRequests.length ? html`<section class="panel">
    <header class="panel-head"><h2>Account requests <span class="count">${state.accountRequests.length}</span></h2></header>
    <p class="muted small">Confirm each name with the employee before creating an account.</p>
    <ul class="rows">${state.accountRequests.map(r => html`<li class="request-row" data-key="${r.id}">
      <div class="grow"><b>${r.first_name} ${r.last_name}</b><small class="muted">${new Date(r.created).toLocaleDateString()}</small></div>
      <button type="button" class="btn ghost" data-act="dismiss-request" data-id="${r.id}">Dismiss</button>
      <button type="button" class="btn primary" data-act="review-request" data-id="${r.id}">Review</button>
    </li>`)}</ul>
  </section>` : ''}
  <section class="panel">
    <header class="panel-head"><h2>People <span class="count">${everyone.filter((u) => u.active).length}</span></h2></header>
    <ul class="rows team-list">${everyone.map((u) => html`<li data-key="${u.id}"><button class="row-btn" type="button" data-act="edit-user" data-id="${u.id}">
      <i class="dot" style="--c:${u.color || '#5f6b66'}" title="Schedule color"></i>
      <span class="grow"><b>${u.name}${u.id === me().id ? ' (you)' : ''}</b><span class="muted">${roleName(u.role)} · ${u.username}</span></span>
      <span class="row-meta">${status(u)}</span>${ic('right', 17)}
    </button></li>`)}</ul>
    <dl class="roles">
      <div><dt>Owner</dt><dd>Everything, including company settings, team and import.</dd></div>
      <div><dt>Supervisor</dt><dd>Clients, jobs, schedule, estimates, invoices, stats and hours.</dd></div>
      <div><dt>Crew</dt><dd>Their schedule, clock in and out, start and finish their jobs, notes. No prices.</dd></div>
    </dl>
  </section>
  <section class="panel">
    <header class="panel-head"><h2>Crews <span class="count">${crews().length}</span></h2>
      <button class="btn" type="button" data-act="add-crew">${ic('plus', 18)}<span>Add a crew</span></button></header>
    <p class="muted small">A crew is a group you can add to a job with one tap.</p>
    ${crews().length ? html`<ul class="rows">${crews().map((c) => html`<li data-key="${c.id}"><button class="row-btn" type="button" data-act="edit-crew" data-id="${c.id}">
      <i class="dot" style="--c:${c.color || '#5f6b66'}"></i><span class="grow"><b>${c.name}</b><span class="muted">${c.members.map((m) => db.users.get(m)?.name).filter(Boolean).join(', ') || 'Nobody yet'}</span></span>${ic('edit', 16)}</button></li>`)}</ul>` : ''}
  </section>`;
}

function userSheet(id, request = null) {
  const u = id ? db.users.get(id) : null;
  const self = id === me().id;
  const d = { name: u?.name || '', username: u?.username || '', role: u?.role || 'crew', phone: u?.phone || '', color: u?.color || COLORS[(db.users.size + 1) % COLORS.length], active: u ? Boolean(u.active) : true, password: '' };
  if (request) {
    d.name = request.first_name + ' ' + request.last_name;
    d.username = d.name.normalize('NFKD').toLowerCase().replace(/\s+/g, '.').replace(/[^a-z0-9.]/g, '').slice(0, 40);
    if (!/[a-z0-9]/.test(d.username)) d.username = '';
  }
  const s = { title: () => (u ? u.name : 'Create employee account'), newPass: !u };
  s.render = () => html`<form class="form" data-form="noop" autocomplete="off">
    <label class="field"><span>Name</span><input name="name" value="${d.name}" maxlength="80" data-in="f" autofocus></label>
    <div class="grid2">
      <label class="field"><span>Username</span><input name="username" value="${d.username}" maxlength="40" autocapitalize="none" spellcheck="false" data-in="f"><small class="muted">What they type to sign in.</small></label>
      <label class="field"><span>Role</span><select name="role" data-in="f"${raw(self ? ' disabled' : '')}>${['crew', 'supervisor', 'owner'].map((r) => html`<option value="${r}"${raw(r === d.role ? ' selected' : '')}>${roleName(r)}</option>`)}</select></label>
    </div>
    <label class="field"><span>Phone</span><input name="phone" type="tel" value="${d.phone}" maxlength="40" data-in="f"></label>
    ${swatches('color', COLORS, d.color, 'Color on the schedule')}
    ${s.newPass ? html`<label class="field"><span>${u ? 'New password' : 'Password'} (8 or more characters)</span><input name="password" type="password" autocomplete="new-password" minlength="8" value="${d.password}" data-in="f"><small class="muted">Tell them this password. They can change it in Settings.</small></label>`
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
      const set = { name: d.name.trim(), username: d.username.trim(), phone: d.phone, color: d.color };
      if (!self) {
        set.role = d.role;
        set.active = d.active;
      }
      if (!set.name || !set.username) throw new Error('Add a name and a username.');
      if (!u) {
        if (d.password.length < 8) throw new Error('Give them a password with 8 or more characters.');
        await save({ t: 'users', id: uid(), new: true, set, password: d.password, requestId: request?.id });
        toast(`${set.name} can sign in now as “${set.username}”.`);
      } else {
        await save({ t: 'users', id, set });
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
      if (!(await confirmBox(`Delete ${u.name}?`, { yes: 'Delete', danger: true, detail: 'Their past jobs and hours stay. To only stop them signing in, turn off “Can sign in” instead.' }))) return;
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
  const s = { title: () => (c ? c.name : 'Add a crew') };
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
      await save({ t: 'crews', id: id || uid(), new: !id, set: { name: d.name, color: d.color, members: d.members } });
      closeSheet();
      toast('Crew saved.');
    }),
    delete: async (el) => {
      if (!(await confirmBox(`Delete ${c.name}?`, { yes: 'Delete', danger: true, detail: 'The people stay on the team.' }))) return;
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
  const s = { title: () => (sv ? 'Edit service' : 'Add a service') };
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
      await save({ t: 'services', id: id || uid(), new: !id, set: { name: d.name, color: d.color, sort: sv ? sv.sort : services().length } });
      closeSheet();
      toast('Service saved.');
    }),
    delete: async (el) => {
      const n = [...db.jobs.values()].filter((j) => j.service_id === id).length;
      if (!(await confirmBox(`Delete ${sv.name}?`, { yes: 'Delete', danger: true, detail: n ? `${plural(n, 'job')} will show as “Other”.` : '' }))) return;
      await busy(el, async () => {
        await save({ t: 'services', id, del: true });
        closeSheet();
      });
    },
  };
  return s;
}

// ---- import from CanopyPin, and backups ----
async function readImport(file) {
  if (!file) return;
  imp.error = '';
  imp.done = null;
  try {
    const { readBackup, peopleIn } = await import('./importer.js');
    const plan = readBackup(await file.text());
    imp.file = file.name;
    imp.plan = plan;
    imp.people = peopleIn(plan, me());
  } catch (err) {
    imp.error = err.message;
    imp.plan = null;
  }
  changed();
}

async function runImport() {
  imp.error = '';
  try {
    await importAll();
  } catch (err) {
    imp.error = `The import stopped: ${err.message} What came over so far is kept; importing the same file again finishes it.`;
    imp.running = '';
    changed();
  }
}

async function importAll() {
  const { convert } = await import('./importer.js');
  const out = convert(imp.plan, { services: services(), people: imp.people, me: me() });
  const order = [['users', 'people'], ['crews', 'crews'], ['clients', 'clients'], ['places', 'addresses'], ['jobs', 'jobs'], ['invoices', 'invoices'], ['receipts', 'payment entries'], ['expenses', 'expenses'], ['times', 'clocked shifts']];
  const result = {};
  for (const [t, label] of order) {
    const rows = out[t];
    result[label] = { imported: 0, skipped: 0 };
    for (let i = 0; i < rows.length; i += 400) {
      imp.running = `Importing ${label}… ${Math.min(i + 400, rows.length)} of ${rows.length}`;
      changed();
      const res = await api.post('import', { t, rows: rows.slice(i, i + 400) });
      result[label].imported += res.imported;
      result[label].skipped += res.skipped;
    }
  }
  if (imp.copyCompany && Object.keys(out.settings).length) await api.post('import', { t: 'settings', rows: [out.settings] });
  imp.running = 'Loading everything…';
  changed();
  await resync();
  imp.running = '';
  imp.done = { result, skipped: out.skipped, needPass: out.users.length };
  changed();
  toast('Import finished.');
}

function dataTab() {
  const p = imp.plan;
  let preview = '';
  if (p) {
    const d = p.data;
    const live = (rows) => (rows || []).filter((r) => r && !r.deletedAt);
    const props = live(d.properties);
    const onMap = props.filter((x) => Number(x.address?.lat ?? x.lat)).length;
    const open = live(d.jobs).filter((j) => !['invoiced', 'needs_invoice', 'completed', 'done', 'canceled', 'cancelled'].includes(j.status)).length;
    preview = html`<div class="import-plan">
      <p><b>${imp.file}</b>${p.company?.name ? html` from <b>${p.company.name}</b>` : ''}</p>
      <ul class="plan-list">
        <li><b>${live(d.clients).length}</b> clients, <b>${props.length}</b> addresses (${onMap} already on the map)</li>
        <li><b>${live(d.jobs).length}</b> jobs (${open} still open), plus open estimates and new requests</li>
        <li><b>${live(d.invoices).length}</b> invoices, totals kept to the cent</li>
        <li><b>${live(d.expenses).length}</b> expenses, plus payment history</li>
        <li><b>${live(d.timeEntries).length}</b> clocked shifts, <b>${live(d.crews).length}</b> crews</li>
      </ul>
      ${imp.people.length ? html`<h3>People</h3>
        <p class="muted small">They’ll need a password before they can sign in (Team and crews → Edit).</p>
        <table class="table"><tbody>${imp.people.map((x) => html`<tr><td><b>${x.name}</b> <span class="muted small">${x.oldRole || ''}</span></td>
          <td><select data-change="import-role" data-id="${x.id}" aria-label="Role for ${x.name}">
            ${[['me', 'This is me'], ['owner', 'Owner'], ['supervisor', 'Supervisor'], ['crew', 'Crew'], ['skip', 'Don’t import']].map(([v, l]) => html`<option value="${v}"${raw(v === x.choice ? ' selected' : '')}>${l}</option>`)}
          </select></td></tr>`)}</tbody></table>` : ''}
      <label class="check"><input type="checkbox" data-change="copy-company"${raw(imp.copyCompany ? ' checked' : '')}> Also copy company details (name, phone, address, tax, terms)</label>
      <p class="muted small">Services are matched by their words: EAB, lawn, landscaping, treatments, and everything else goes to “${services().find((s) => /tree/i.test(s.name))?.name || services()[0]?.name || 'the first service'}”. Importing the same file again updates instead of duplicating.</p>
      <div class="row-end">
        <button class="btn" type="button" data-act="reset-import">Choose another file</button>
        <button class="btn primary" type="button" data-act="run-import"${raw(imp.running ? ' disabled' : '')}>${ic('upload', 18)}<span>Import everything</span></button>
      </div>
      ${imp.running ? html`<p class="progress" role="status">${imp.running}</p>` : ''}
      ${imp.error ? html`<p class="form-error" role="alert">${imp.error}</p>` : ''}
    </div>`;
  }
  const done = imp.done;
  return html`<section class="panel narrow">
    <header class="panel-head"><h2>Move your CanopyPin data here</h2></header>
    ${done ? html`<div class="import-done">
        <p><b>Done.</b> Here’s what came over:</p>
        <ul class="plan-list">${Object.entries(done.result).map(([k, v]) => html`<li><b>${v.imported}</b> ${k}${v.skipped ? html` <span class="muted">(${v.skipped} skipped)</span>` : ''}</li>`)}</ul>
        ${Object.keys(done.skipped).length ? html`<p class="muted small">Left out: ${Object.entries(done.skipped).map(([k, v]) => `${v} ${k}`).join(', ')}.</p>` : ''}
        ${done.needPass ? html`<p>Next: give your team passwords in <a href="#/settings/team">Team and crews</a>.</p>` : ''}
        <div class="row-end"><button class="btn" type="button" data-act="reset-import">Import another file</button></div>
      </div>`
      : html`<ol class="steps-list">
        <li>In CanopyPin, open <b>Settings</b> and choose <b>Download full backup (.json)</b>.</li>
        <li>Choose that file here. You’ll see what will come over before anything changes.</li>
      </ol>
      ${p ? '' : html`<label class="btn file-btn">${ic('upload', 18)}<span>Choose the backup file</span><input type="file" accept=".json,application/json" data-change="cp-file"></label>`}
      ${imp.error && !p ? html`<p class="form-error" role="alert">${imp.error}</p>` : ''}
      ${preview}`}
  </section>
  <section class="panel narrow">
    <header class="panel-head"><h2>Backup</h2></header>
    <p class="muted">The ZIP includes records, photos and thumbnails. Passwords are excluded. Store it securely. For large backups use desktop Chrome or Edge.</p>
    <button type="button" class="btn primary" data-act="backup">${ic('download', 18)}<span>Save ZIP with photos</span></button> <a class="btn" href="/api/export" download>Records only (JSON)</a>
  </section>`;
}
