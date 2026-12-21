// Clients: a fast searchable list beside the selected client's record.
import { changes, saveEdits, update } from '../edits.js';
import {
  docNo,
  html, raw, uid, clientSearch, relDay, fmtDay, money, placeLine, placeFull, mapsLink, phoneLink, plural,
} from '../util.js';
import {
  db, save, isOffice, clients, placesOf, jobsOf, invoicesOf, invoiceBalance, clientStage, clientServices, services, changed, photosOfClient,
 isLead,
} from '../store.js';
import {
  openSheet, closeSheet, busy, toast, confirmBox, COMES_BACK, stageDot, svcDot, jobLabel, empty, ic, STAGE, go, secIcon,
} from '../ui.js';
import { geocode } from '../geo.js';
import { photoGrid } from '../photos.js';
import { payState, payLabel } from './job.js';

const ui = { filters: false, q: '', stage: '', service: '', inactive: false, limit: 60, past: false };
const PAGE = 60;

export default {
  title: (p) => (p.id && db.clients.get(p.id) ? db.clients.get(p.id).name : 'Clients'),
  heading: () => 'Clients',
  count: () => ui.found,
  actions: () => (isLead() ? html`<button class="btn primary add" type="button" data-act="new-lead" aria-label="New lead" title="New lead">${ic('addPerson', 22)}<span>New lead</span></button>` : isOffice() ? html`<button class="btn primary add" type="button" data-act="new-client" aria-label="New client" title="New client">${ic('addPerson', 22)}<span>New client</span></button>` : ''),
  enter: () => {
    ui.limit = PAGE;
  },
  render: (p) => {
    const record = p.id ? db.clients.get(p.id) : null;
    return html`<div class="dir ${p.id ? 'has-record' : ''}">
      <div class="dir-list">${list(p.id)}</div>
      ${p.id ? html`<div class="dir-record">${record ? clientRecord(record) : empty('Client unavailable.', '', html`<a class="btn sm" href="#/clients">Back to clients</a>`)}</div>` : ''}
    </div>`;
  },
  on: {
    'new-client': () => openSheet(clientSheet(null)),
    'edit-client': (el) => openSheet(clientSheet(el.dataset.id)),
    'toggle-filters': () => { ui.filters = !ui.filters; changed(); },
    'stage-filter': (el) => {
      ui.stage = ui.stage === el.dataset.v ? '' : el.dataset.v;
      ui.limit = PAGE;
      changed();
    },
    'more-rows': () => {
      ui.limit += PAGE;
      changed();
    },
    'toggle-past': () => {
      ui.past = !ui.past;
      changed();
    },
    'add-place': (el) => openSheet(placeSheet(el.dataset.client, null)),
    'edit-place': (el) => openSheet(placeSheet(el.dataset.client, el.dataset.id)),
    'find-place': (el) => busy(el, async () => {
      const place = db.places.get(el.dataset.id);
      const hit = await geocode(place);
      if (!hit) return toast('Couldn’t find that address. Use “Set on map” instead.', { kind: 'bad' });
      if (await update('places', place.id, hit)) toast('Found it. It’s on the map now.');
    }),
    'pin-place': async (el) => {
      const { pickLocation } = await import('./map.js');
      pickLocation(db.places.get(el.dataset.id));
    },
    'open-invoice': async (el) => {
      const { openInvoice } = await import('./invoice.js');
      openInvoice(el.dataset.id);
    },
    'show-on-map': (el) => go(`#/map?place=${el.dataset.id}`),
  },
  input: {
    q: (el) => {
      ui.q = el.value;
      ui.limit = PAGE;
      changed();
    },
  },
  change: {
    service: (el) => {
      ui.service = el.value;
      ui.limit = PAGE;
      changed();
    },
    inactive: (el) => {
      ui.inactive = el.checked;
      changed();
    },
  },
};

// ---- the list ----
function matches() {
  const matchesProperty = clientSearch(ui.q);
  return clients().filter((c) => {
    if (!ui.inactive && c.status === 'inactive') return false;
    if (ui.stage && clientStage(c.id) !== ui.stage) return false;
    if (ui.service && !clientServices(c.id).has(ui.service)) return false;
    return !ui.q || matchesProperty(c) || placesOf(c.id).some(place => matchesProperty(c, place));
  });
}

function monogram(c) {
  return c.name.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
}

function list(selected) {
  const found = matches();
  const matchesProperty = clientSearch(ui.q);
  ui.found = found.length;
  const active = [ui.service, ui.stage, ui.inactive].filter(Boolean).length;
  const counts = { request: 0, estimate: 0, process: 0, good: 0 };
  for (const c of clients()) if (ui.inactive || c.status !== 'inactive') counts[clientStage(c.id)]++;
  return html`<div class="list-tools">
      <label class="search">${ic('search', 18)}
        <input type="search" placeholder="Search clients" aria-label="Search clients by name, address or phone" value="${ui.q}" data-in="q" autocomplete="off"></label>
      <button class="btn filter-toggle${active ? ' has-filter' : ''}" type="button" aria-expanded="${ui.filters}" aria-controls="stage-filters service-filters" data-act="toggle-filters">
        ${ic('tune', 18)}Filters${active ? ' (' + active + ')' : ''}
      </button>
      <div id="stage-filters" class="chips" role="group" aria-label="Show">
        ${['request', 'estimate', 'process', 'good'].map((k) => html`<button type="button" class="chip" data-act="stage-filter" data-v="${k}" aria-pressed="${ui.stage === k}">
          <i class="dot stage-${k}" aria-hidden="true"></i>${STAGE[k].label} <span class="muted">${counts[k]}</span></button>`)}
      </div>
      <div id="service-filters" class="tool-row">
        <select aria-label="Service" data-change="service">
          <option value="">All services</option>
          ${services().map((s) => html`<option value="${s.id}"${raw(ui.service === s.id ? ' selected' : '')}>${s.name}</option>`)}
        </select>
        <label class="check"><input type="checkbox" data-change="inactive"${raw(ui.inactive ? ' checked' : '')}> Include inactive</label>
      </div>
      <p class="muted small found" aria-live="polite">${plural(found.length, 'client')}</p>
    </div>
    ${found.length ? html`<div class="directory-head" aria-hidden="true"><span>Client</span><span>Phone</span><span>Services</span><span>Status</span></div><ul class="client-list">
      ${found.slice(0, ui.limit).map((c) => {
        const place = placesOf(c.id).find(p => matchesProperty(c, p));
        const svc = [...clientServices(c.id)];
        const tel = phoneLink(c.phone);
        return html`<li data-key="${c.id}"><a class="client-row" href="#/clients/${c.id}"${raw(c.id === selected ? ' aria-current="true"' : '')}>
          <span class="client-monogram">${monogram(c)}</span>
          <span class="grow"><b>${c.name}</b><span class="muted">${placeLine(place) || c.phone || ''}</span></span>
          <span class="dir-phone">${c.phone || '—'}</span>
          <span class="dir-service">${svc.length ? svcDot(svc[0], true) : '—'}${svc.length > 1 ? html`<small>+${svc.length - 1}</small>` : ''}</span>
          <span class="dir-status">${stageDot(clientStage(c.id))}</span>${ic('right', 17)}
        </a>${tel ? html`<a class="directory-call" href="${tel}" aria-label="Call ${c.name}">${ic('phone', 19)}</a>` : ''}</li>`;
      })}
    </ul>
    ${found.length > ui.limit ? html`<button class="btn wide" type="button" data-act="more-rows">Show ${Math.min(PAGE, found.length - ui.limit)} more</button>` : ''}`
    : empty(ui.q || ui.stage || ui.service ? 'No clients match.' : 'No clients yet.', ui.q ? 'Try fewer letters, or a street name.' : isOffice() && !clients().length ? 'Add your first client, or import your old data in Settings.' : '')}`;
}

// ---- one client ----
function clientRecord(c) {
  const office = isOffice();
  const places = placesOf(c.id);
  const jobs = jobsOf(c.id);
  const open = jobs.filter((j) => !['done', 'canceled'].includes(j.status));
  const past = jobs.filter((j) => ['done', 'canceled'].includes(j.status));
  const history = [...past].sort((a, b) => String(b.done || b.date || '').localeCompare(String(a.done || a.date || '')));
  const lifetime = office ? past.filter((j) => j.status === 'done').reduce((sum, j) => sum + (j.total || 0), 0) : 0;
  const since = history.length ? String(history[history.length - 1].done || history[history.length - 1].date || '').slice(0, 4) : '';
  const invs = office ? invoicesOf(c.id) : [];
  const tel = phoneLink(c.phone);
  const svc = [...clientServices(c.id)];
  const owed = invs.reduce((s, i) => s + invoiceBalance(i), 0);

  const jobRow = (j) => html`<li data-key="${j.id}"><button class="row-btn" type="button" data-act="job" data-id="${j.id}">${svcDot(j.service_id)}
    <span class="grow"><b>${j.title || db.services.get(j.service_id)?.name || 'Job'}</b><span class="muted">${j.date ? relDay(j.date) : j.status === 'request' ? 'Requested' : 'No day yet'}${j.no ? ` · ${docNo(j.no)}` : ''}</span></span>
    <span class="row-meta"><span class="state state-${j.status}">${jobLabel(j)}</span>${office && j.total ? html`<small>${money(j.total)}</small>` : ''}</span></button></li>`;

  return html`<article class="record" data-key="rec-${c.id}">
    <a class="back" href="#/clients">${ic('left', 18)}<span>All clients</span></a>
    <header class="rec-head">
      <div>
        <h2>${c.name}</h2>
        <p>${stageDot(clientStage(c.id))}${c.status === 'inactive' ? html` <span class="muted">· Inactive</span>` : ''}${owed ? html` <span class="muted">· Owes ${money(owed)}</span>` : ''}</p>
      </div>
      <div class="rec-actions">
        ${office ? html`<button class="btn" type="button" data-act="edit-client" data-id="${c.id}">${ic('edit', 18)}<span>Edit</span></button>
        <button class="btn primary" type="button" data-act="new-job" data-client="${c.id}">${ic('plus', 18)}<span>New job</span></button>` : ''}
      </div>
    </header>

    <section class="facts">
      ${c.phone || c.email ? html`<div class="fact"><span class="fact-k">Contact</span><div class="fact-v">
        ${c.phone ? html`<div>${tel ? html`<a href="${tel}">${c.phone}</a>` : c.phone}${tel ? html`<a class="text-client" href="${tel.replace('tel:', 'sms:')}">Text</a>` : ''}</div>` : ''}
        ${c.email ? html`<div><a href="mailto:${c.email}">${c.email}</a></div>` : ''}
      </div></div>` : ''}
      <div class="fact"><span class="fact-k">${places.length > 1 ? 'Addresses' : 'Address'}</span><div class="fact-v">
        ${places.length ? places.map((p) => html`<div class="place">
          <div>${placeFull(p) || html`<span class="muted">No street address</span>`}</div>
          ${p.notes ? html`<div class="note-inline">${p.notes}</div>` : ''}
          <div class="link-row">
            ${mapsLink(p) ? html`<a class="btn sm" href="${mapsLink(p)}" target="_blank" rel="noopener">${ic('directions', 16)}<span>Directions</span></a>` : ''}
            ${p.lat != null ? html`<button class="btn sm" type="button" data-act="show-on-map" data-id="${p.id}">${ic('map', 16)}<span>On the map</span></button>`
              : office ? html`<span class="muted small">Not on the map yet</span>
                ${p.address ? html`<button class="btn sm" type="button" data-act="find-place" data-id="${p.id}">Find it</button>` : ''}
                <button class="btn sm" type="button" data-act="pin-place" data-id="${p.id}">${ic('pin', 16)}<span>Set on map</span></button>` : ''}
            ${office && places.length > 1 ? html`<button class="btn sm" type="button" data-act="new-job" data-client="${c.id}" data-place="${p.id}">${ic('plus', 16)}Job here</button>` : ''}
            ${office ? html`<button class="btn sm ghost" type="button" data-act="edit-place" data-client="${c.id}" data-id="${p.id}">Edit</button>` : ''}
          </div>
        </div>`) : html`<span class="muted">No address yet</span>`}
        ${office ? html`<button class="link" type="button" data-act="add-place" data-client="${c.id}">${places.length ? '+ Another address' : '+ Add an address'}</button>` : ''}
      </div></div>
      <div class="fact"><span class="fact-k">Services</span><div class="fact-v">${svc.length ? html`<span class="names">${svc.map((id) => svcDot(id, true))}</span>` : html`<span class="muted">None yet</span>`}</div></div>
      ${c.notes ? html`<div class="fact"><span class="fact-k">Notes</span><div class="fact-v"><p class="pre">${c.notes}</p></div></div>` : ''}
    </section>

    <section class="block">
      <h3>${secIcon('schedule', 'green')}Open jobs <span class="count">${open.length}</span></h3>
      ${open.length ? html`<ul class="rows">${open.map(jobRow)}</ul>` : html`<p class="muted">Nothing open.</p>`}
    </section>
    <section class="block job-history">
      <h3>${secIcon('done', 'gray')}Job history <span class="count">${past.length}</span></h3>
      ${office && lifetime ? html`<p class="muted small">${money(lifetime)} of finished work${since ? ` since ${since}` : ''}</p>` : ''}
      ${past.length ? html`<ul class="rows">${(ui.past ? history : history.slice(0, 5)).map((j) => html`<li data-key="${j.id}"><button class="row-btn" type="button" data-act="job" data-id="${j.id}">${svcDot(j.service_id)}
        <span class="grow"><b>${j.title || db.services.get(j.service_id)?.name || 'Job'}</b><span class="muted">${j.status === 'done' ? `Done ${fmtDay(j.done || j.date, { month: 'short', day: 'numeric', year: 'numeric' })}` : 'Canceled'}${j.no ? ` · ${docNo(j.no)}` : ''}${(j.people || []).length ? ` · ${(j.people || []).map((id) => db.users.get(id)?.name.split(' ')[0]).filter(Boolean).join(', ')}` : ''}</span></span>
        <span class="row-meta"><span class="state state-${j.status}">${jobLabel(j)}</span>${office && j.total ? html`<small>${money(j.total)}</small>` : ''}</span></button></li>`)}</ul>
        ${history.length > 5 ? html`<button class="link more" type="button" data-act="toggle-past" aria-expanded="${ui.past}">${ui.past ? 'Show less' : `View all ${history.length}`}</button>` : ''}`
      : html`<p class="muted">No finished jobs yet.</p>`}
    </section>
    <section class="block">
      <h3>${secIcon('camera', 'blue')}Photos ${photosOfClient(c.id).length ? html`<span class="count">${photosOfClient(c.id).length}</span>` : ''}</h3>
      ${photoGrid(photosOfClient(c.id), { owner: 'clients', ownerId: c.id, canAdd: office, labels: true })}
      ${office ? html`<p class="muted small">Add house or tree photos here. Photos added to a job show up here too.</p>` : ''}
    </section>
    ${office && invs.length ? html`<section class="block">
      <h3>${secIcon('invoice', 'amber')}Invoices <span class="count">${invs.length}</span></h3>
      <ul class="rows">${invs.map((i) => html`<li data-key="${i.id}"><button class="row-btn" type="button" data-act="open-invoice" data-id="${i.id}">
        <span class="grow"><b>${docNo(i.no)}</b><span class="muted">${fmtDay(i.issued)}</span></span>
        <span class="row-meta"><span class="pay pay-${payState(i)}">${payLabel(i)}</span><small>${money(invoiceBalance(i) || i.total)}</small></span></button></li>`)}</ul>
    </section>` : ''}
  </article>`;
}

// ---- add / edit a client (with their main address) ----
function commonPlace() {
  const count = new Map();
  for (const p of db.places.values()) {
    const key = `${p.city}|${p.state}`;
    if (p.city) count.set(key, (count.get(key) || 0) + 1);
  }
  const [best] = [...count.entries()].sort((a, b) => b[1] - a[1]);
  const [city = '', st = ''] = best ? best[0].split('|') : [];
  return { city, state: st };
}

export function clientSheet(id, { name = '', onSaved } = {}) {
  const c = id ? db.clients.get(id) : null;
  const place = id ? placesOf(id)[0] : null;
  const d = c
    ? { name: c.name, phone: c.phone, email: c.email, notes: c.notes, tags: [...(c.tags || [])], status: c.status, ...pickPlace(place) }
    : { name, phone: '', email: '', notes: '', tags: [], status: 'active', address: '', ...commonPlace(), zip: '', pnotes: '' };
  const start = { ...d, tags: [...d.tags] }; // to send only what gets changed
  const newIds = { client: uid(), place: uid() }; // kept between tries, so a retry can't add them twice
  const s = { title: () => (id ? 'Edit client' : 'New client'), track: () => d };
  s.render = () => html`<form class="form" data-form="save" autocomplete="off">
    <label class="field"><span>Name</span><input name="name" value="${d.name}" required maxlength="200" data-in="f" autofocus></label>
    <div class="grid2">
      <label class="field"><span>Phone</span><input name="phone" type="tel" value="${d.phone}" maxlength="40" data-in="f"></label>
      <label class="field"><span>Email</span><input name="email" type="email" value="${d.email}" maxlength="120" data-in="f"></label>
    </div>
    <fieldset class="field"><legend>Address</legend>
      <label class="field"><span>Street</span><input name="address" value="${d.address}" maxlength="200" data-in="f" autocomplete="off"></label>
      <div class="grid3">
        <label class="field"><span>City</span><input name="city" value="${d.city}" maxlength="80" data-in="f"></label>
        <label class="field"><span>State</span><input name="state" value="${d.state}" maxlength="40" data-in="f"></label>
        <label class="field"><span>ZIP</span><input name="zip" value="${d.zip}" maxlength="20" inputmode="numeric" data-in="f"></label>
      </div>
      <label class="field"><span>Gate code, dog, parking</span><input name="pnotes" value="${d.pnotes}" maxlength="2000" data-in="f"></label>
    </fieldset>
    <fieldset class="field"><legend>Services they use</legend>
      <div class="chips">${services().map((sv) => html`<button type="button" class="chip" data-act="tag" data-id="${sv.id}" aria-pressed="${d.tags.includes(sv.id)}"><i class="dot" style="--c:${sv.color}"></i>${sv.name}</button>`)}</div>
      <small class="muted">Services from their jobs are added on their own.</small>
    </fieldset>
    <label class="field"><span>Notes</span><textarea name="notes" rows="3" maxlength="4000" data-in="f">${d.notes}</textarea></label>
    ${id ? html`<label class="check"><input type="checkbox" name="inactive" data-in="f"${raw(d.status === 'inactive' ? ' checked' : '')}> Inactive (hidden from the list and map)</label>` : ''}
  </form>`;
  s.foot = () => html`${id ? html`<button class="btn ghost danger" type="button" data-act="delete">${ic('trash', 18)}<span>Delete</span></button>` : ''}
    <button class="btn" type="button" data-act="close-sheet">Cancel</button>
    <button class="btn primary" type="button" data-act="save">${id ? 'Save' : 'Add client'}</button>`;
  s.input = {
    f: (el) => {
      if (el.name === 'inactive') d.status = el.checked ? 'inactive' : 'active';
      else d[el.name] = el.value;
    },
  };
  const submit = (el) => busy(el, async () => {
    if (!d.name.trim()) {
      toast('Add the client’s name.', { kind: 'bad' });
      return;
    }
    const clientId = id || newIds.client;
    const details = (x) => ({ name: x.name.trim(), phone: x.phone, email: x.email, notes: x.notes, tags: x.tags, status: x.status });
    const ops = [];
    if (!id) ops.push({ t: 'clients', id: clientId, new: true, set: details(d) });
    else {
      const edit = changes(details(start), details(d));
      if (Object.keys(edit.set).length) ops.push({ t: 'clients', id, ...edit });
    }
    const addr = placeSet(d);
    const hasAddr = d.address.trim() || d.pnotes.trim();
    const moved = !place || movedFrom(start, d);
    let placeId = place?.id;
    if (place) {
      const edit = changes(placeSet(start), addr);
      if (moved) Object.assign(edit.set, { lat: null, lng: null });
      if (Object.keys(edit.set).length) ops.push({ t: 'places', id: place.id, ...edit });
    } else if (hasAddr) {
      placeId = newIds.place;
      ops.push({ t: 'places', id: placeId, new: true, set: { client_id: clientId, ...addr } });
    }
    if (ops.length && !await saveEdits(ops)) return;
    if (!onSaved) closeSheet(); // onSaved opens the next sheet in its place
    toast(id ? 'Client saved.' : 'Client added.');
    if (onSaved) onSaved(clientId);
    else if (!id) go(`#/clients/${clientId}`);
    if (placeId && moved && d.address.trim()) locate(placeId);
  });
  s.on = {
    tag: (el) => {
      const i = d.tags.indexOf(el.dataset.id);
      if (i >= 0) d.tags.splice(i, 1);
      else d.tags.push(el.dataset.id);
      s.update();
    },
    save: submit,
    delete: async (el) => {
      if (invoicesOf(id).length) return toast('This client has invoices, so it can’t be deleted. Mark them inactive instead.', { kind: 'bad', ms: 6000 });
      if (!(await confirmBox(`Delete ${c.name}?`, { yes: 'Delete', danger: true, detail: `Their ${plural(jobsOf(id).length, 'job')} and addresses go too. ${COMES_BACK}` }))) return;
      await busy(el, async () => {
        await save({ t: 'clients', id, del: true });
        closeSheet();
        go('#/clients');
        toast('Client deleted.');
      });
    },
  };
  s.forms = { save: (form) => submit(form.closest('dialog')?.querySelector('[data-act=save]')) };
  return s;
}

const placeSet = (d) => ({ address: d.address.trim(), city: d.city.trim(), state: d.state.trim(), zip: d.zip.trim(), notes: d.pnotes });
const movedFrom = (was, d) => ['address', 'city', 'state', 'zip'].some((k) => was[k].trim() !== d[k].trim());
const pickPlace = (p) => ({ address: p?.address || '', city: p?.city || '', state: p?.state || '', zip: p?.zip || '', pnotes: p?.notes || '' });

async function locate(placeId) {
  const at = db.places.get(placeId);
  const hit = await geocode(at);
  if (hit) {
    // Someone may have set the spot by hand, or changed the address, while it was looked up: theirs stays.
    const { address, city, state: st, zip } = at;
    await save({ t: 'places', id: placeId, set: { ...hit, address, city, state: st, zip }, was: { lat: null, lng: null, address, city, state: st, zip } }).catch(() => {});
  } else {
    toast('Couldn’t find that address on the map. Open the client and use “Set on map”.', { ms: 6000 });
  }
}

// ---- another address for a client ----
function placeSheet(clientId, placeId) {
  const p = placeId ? db.places.get(placeId) : null;
  const d = p ? pickPlace(p) : { address: '', ...commonPlace(), zip: '', pnotes: '' };
  const start = { ...d }; // to send only what gets changed
  const newId = uid(); // kept between tries
  const s = { title: () => (p ? 'Edit address' : 'Add an address'), track: () => d };
  s.render = () => html`<form class="form" data-form="save" autocomplete="off">
    <label class="field"><span>Street</span><input name="address" value="${d.address}" maxlength="200" data-in="f" autofocus></label>
    <div class="grid3">
      <label class="field"><span>City</span><input name="city" value="${d.city}" maxlength="80" data-in="f"></label>
      <label class="field"><span>State</span><input name="state" value="${d.state}" maxlength="40" data-in="f"></label>
      <label class="field"><span>ZIP</span><input name="zip" value="${d.zip}" maxlength="20" data-in="f"></label>
    </div>
    <label class="field"><span>Gate code, dog, parking</span><input name="pnotes" value="${d.pnotes}" maxlength="2000" data-in="f"></label>
  </form>`;
  s.foot = () => html`${p && placesOf(clientId).length > 1 ? html`<button class="btn ghost danger" type="button" data-act="delete">${ic('trash', 18)}<span>Remove</span></button>` : ''}
    <button class="btn" type="button" data-act="close-sheet">Cancel</button>
    <button class="btn primary" type="button" data-act="save">Save</button>`;
  s.input = { f: (el) => { d[el.name] = el.value; } };
  const submit = (el) => busy(el, async () => {
    const set = placeSet(d);
    const moved = !p || movedFrom(start, d);
    const pid = p?.id || newId;
    if (p) {
      const edit = changes(placeSet(start), set);
      if (moved) Object.assign(edit.set, { lat: null, lng: null });
      if (Object.keys(edit.set).length && !await saveEdits({ t: 'places', id: pid, ...edit })) return;
    } else await save({ t: 'places', id: pid, new: true, set: { client_id: clientId, ...set } });
    closeSheet();
    toast('Address saved.');
    if (moved && d.address.trim()) locate(pid);
  });
  s.on = {
    save: submit,
    delete: async (el) => {
      if (!(await confirmBox('Remove this address?', { yes: 'Remove', danger: true, detail: COMES_BACK }))) return;
      await busy(el, async () => {
        await save({ t: 'places', id: p.id, del: true });
        closeSheet();
      });
    },
  };
  s.forms = { save: (form) => submit(form.closest('dialog')?.querySelector('[data-act=save]')) };
  return s;
}
