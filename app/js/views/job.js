import { changes, saveEdits, update } from '../edits.js';
import { repeatVisits, firstOverlap, overlapMessage } from '../visits.js';
import { finalInvoice } from '../balances.js';
// One job, from request to estimate, schedule, work, done and invoice.
// Opens as a dialog from anywhere (Home, a client, the map, the schedule).
import {
  docNo,
  html, raw, uid, today, addDays, relDay, fmtTime, fmtDay, money, totals, toCents, centsInput, toQty,
  placeLine, mapsLink, phoneLink, clientSearch,
} from '../util.js';
import {
  db, state, save, isOffice, services, team, crews, clients, placesOf, invoicesOfJob, placeOfJob, userName, clientName, isMine, photosOf,
 canWork,
} from '../store.js';
import { openSheet, closeSheet, busy, toast, confirmBox, COMES_BACK, jobLabel, svcDot, people, avatar, ic, empty, sheetTop, snap, confirmDiscard, requestClose, focusIn } from '../ui.js';
import { photoGrid } from '../photos.js';
import { pricePicker, priceItem } from './prices.js';
import { taxChoice } from './tax.js';

const STEPS = [
  ['request', 'Lead'],
  ['estimate', 'Estimate'],
  ['scheduled', 'Scheduled'],
  ['in_progress', 'Working'],
  ['done', 'Done'],
];

export function openJob(id, editNote = false) {
  const job = db.jobs.get(id);
  if (!job) {
    toast('That job was removed.');
    return;
  }
  const sheet = jobSheet(id);
  openSheet(sheet);
  if (editNote) sheet.on['note-edit']();
}

export function newJob(prefill = {}) {
  openSheet(jobSheet(null, prefill));
}

function blankDraft(prefill) {
  const clientId = prefill.client_id || '';
  return {
    client_id: clientId,
    place_id: clientId ? prefill.place_id || placesOf(clientId)[0]?.id || '' : '',
    service_id: prefill.service_id || '',
    title: prefill.title || '',
    notes: '',
    items: [],
    tax: Number(state.settings.tax) || 0,
    date: prefill.date || '',
    time: '',
    hours: '',
    people: [],
    status: prefill.date ? 'scheduled' : 'request',
  };
}

function draftFrom(job) {
  return {
    client_id: job.client_id,
    place_id: job.place_id || '',
    service_id: job.service_id || '',
    title: job.title,
    notes: job.notes,
    items: (job.items || []).map((it) => ({ ...it })),
    tax: job.tax ?? (Number(state.settings.tax) || 0),
    date: job.date || '',
    time: job.time || '',
    hours: job.hours || '',
    people: [...(job.people || [])],
    status: job.status,
  };
}

function jobSheet(id, prefill = {}) {
  const s = {
    id,
    editing: !id,
    focus: '',
    draft: id ? null : blankDraft(prefill),
    clientQ: '',
    repeat: { every: 0, times: 6 },
    noteDraft: null,
    // Ids for what this form adds: kept between tries, so a retry can't add it twice.
    newId: uid(),
    visitIds: [],
    pick: { open: false, id: '', q: '' },
  };
  // Viewing a job uses the big window (two columns); editing uses a narrower one.
  s.wide = () => !s.editing;
  const job = () => (s.id ? db.jobs.get(s.id) : null);

  // What an edit can change, compared with how it looked when editing started.
  const edits = () => snap([s.draft, s.clientQ, s.repeat, s.pick.open ? s.pick.q : '']);
  const editDirty = () => s.editing && edits() !== s.start;
  const noteDirty = () => s.noteDraft != null && s.noteDraft !== (job()?.notes || '');
  s.start = edits();
  s.dirty = () => editDirty() || noteDirty();
  s.title = () => {
    if (s.editing) return s.id ? 'Edit job' : 'New job';
    const j = job();
    return j ? (j.title || db.services.get(j.service_id)?.name || 'Job') : 'Job removed';
  };
  s.headExtra = () => {
    const j = !s.editing && job();
    if (!j) return '';
    const bits = [j.no ? `Job ${docNo(j.no)}` : '', db.clients.get(j.client_id)?.name || ''].filter(Boolean).join(' · ');
    return bits ? html`<span class="sheet-sub">${bits}</span>` : '';
  };
  s.render = () => {
    const j = job();
    if (s.id && !j) return empty('This job was removed.', 'Someone else may have deleted it.');
    return s.editing ? editForm(s) : viewJob(s, j);
  };
  s.foot = () => {
    if (s.editing) {
      return html`<button class="btn" type="button" data-act="cancel-edit">Cancel</button>
        <button class="btn primary" type="button" data-act="save-job">${s.id ? 'Save changes' : 'Add job'}</button>`;
    }
    const j = job();
    if (!j || !isOffice()) return '';
    return html`<button class="btn ghost danger" type="button" data-act="delete-job">${ic('trash', 18)}<span>Delete</span></button>
      <button class="btn" type="button" data-act="edit-job">${ic('edit', 18)}<span>Edit</span></button>`;
  };

  const set = (patch) => {
    Object.assign(s.draft, patch);
    s.update();
  };
  const persist = async (el, patch, message) => busy(el, async () => {
    if (!await update('jobs', s.id, patch)) return false;
    if (message) toast(message);
    return true;
  });

  s.on = {
    'edit-job': (el) => {
      s.draft = draftFrom(job());
      s.base = draftFrom(job());
      s.start = edits();
      s.editing = true;
      s.focus = el.dataset.focus || '';
      s.update();
      sheetTop();
      requestAnimationFrame(() => {
        const target = document.getElementById(s.focus ? `jf-${s.focus}` : 'jf-title');
        target?.scrollIntoView({ block: 'center' });
        (target?.matches('input, textarea, select') ? target : target?.querySelector('input, button'))?.focus({ preventScroll: true });
      });
    },
    'cancel-edit': async () => {
      if (!s.id) return requestClose();
      if (!(await confirmDiscard(editDirty()))) return;
      s.editing = false;
      s.repeat = { every: 0, times: 6 };
      s.pick = { open: false, id: '', q: '' };
      s.update();
      sheetTop();
      focusIn('[data-act=edit-job]:not([data-focus])');
    },
    'pick-client': (el) => {
      set({ client_id: el.dataset.id, place_id: el.dataset.place || '' });
      s.clientQ = '';
    },
    'change-client': () => set({ client_id: '', place_id: '' }),
    'new-client': async () => {
      const { clientSheet } = await import('./clients.js');
      const next = clientSheet(null, {
        name: s.clientQ,
        onSaved: (clientId) => {
          Object.assign(s.draft, { client_id: clientId, place_id: placesOf(clientId)[0]?.id || '' });
          s.clientQ = '';
          openSheet(s);
        },
      });
      next.back = () => openSheet(s);
      openSheet(next);
    },
    'pick-service': (el) => set({ service_id: s.draft.service_id === el.dataset.id ? '' : el.dataset.id }),
    'toggle-person': (el) => {
      const list = s.draft.people;
      const i = list.indexOf(el.dataset.id);
      if (i >= 0) list.splice(i, 1);
      else list.push(el.dataset.id);
      s.update();
    },
    'add-crew': (el) => {
      const crew = db.crews.get(el.dataset.id);
      const list = s.draft.people;
      const all = crew.members.every((m) => list.includes(m));
      s.draft.people = all ? list.filter((m) => !crew.members.includes(m)) : [...new Set([...list, ...crew.members.filter((m) => db.users.get(m)?.active)])];
      s.update();
    },
    'add-item': () => {
      s.draft.items.push({ d: '', q: 1, p: 0 });
      s.update();
      requestAnimationFrame(() => document.getElementById(`item-d-${s.draft.items.length - 1}`)?.focus());
    },
    'price-open': () => {
      s.pick = { open: true, id: '', q: '' };
      s.update();
      requestAnimationFrame(() => document.getElementById('price-qty')?.focus());
    },
    'price-close': () => {
      s.pick.open = false;
      s.update();
      focusIn('[data-act=price-open]');
    },
    'price-add': (el) => {
      const p = db.prices.get(el.dataset.id);
      if (!p) return;
      // Replace an empty first line instead of adding after it.
      const items = s.draft.items.filter((it) => it.d.trim() || it.p);
      s.draft.items = [...items, priceItem(p, s.pick.q)];
      s.pick = { open: false, id: '', q: '' };
      s.update();
      focusIn('[data-act=price-open]');
    },
    'remove-item': (el) => {
      const i = Number(el.dataset.i);
      s.draft.items.splice(i, 1);
      s.update();
      const left = s.draft.items.length;
      focusIn(left ? `[data-act=remove-item][data-i="${Math.min(i, left - 1)}"]` : '[data-act=add-item]');
    },
    'tax-pick': (el) => set({ tax: Number(el.dataset.v) }),
    'quick-date': (el) => set({ date: el.dataset.date }),
    'save-job': (el) => busy(el, () => saveDraft(s)),
    'delete-job': async (el) => {
      const j = job();
      if (invoicesOfJob(j.id).length) return toast('This job has an invoice. Delete the invoice first.', { kind: 'bad' });
      if (!(await confirmBox('Delete this job?', { yes: 'Delete', danger: true, detail: COMES_BACK }))) return;
      await busy(el, async () => {
        await save({ t: 'jobs', id: j.id, del: true });
        closeSheet();
        toast('Job deleted.');
      });
    },
    // next steps
    'send-estimate': async (el) => {
      const j = job();
      if (!(j.items || []).length) {
        s.on['edit-job']({ dataset: { focus: 'price' } });
        toast('Add what the work costs first.');
        return;
      }
      if (await persist(el, { status: 'estimate', est_sent: today() }, 'Estimate marked as sent.')) await printEstimate(j.id);
    },
    'print-estimate': () => printEstimate(s.id),
    approve: async (el) => {
      if (await persist(el, { status: 'scheduled' }, 'Approved. Now pick a day.')) {
        s.on['edit-job']({ dataset: { focus: 'date' } });
      }
    },
    decline: async (el) => {
      if (await confirmBox('Mark this job as canceled?', { yes: 'Cancel job', no: 'Keep job', danger: true })) await persist(el, { status: 'canceled' }, 'Job canceled.');
    },
    reopen: (el) => persist(el, { status: 'request' }, 'Job reopened.'),
    start: (el) => persist(el, { status: 'in_progress' }, 'Job started.'),
    finish: (el) => persist(el, { status: 'done', done: today() }, 'Marked done.'),
    'not-done': (el) => persist(el, { status: 'in_progress', done: null }),
    'create-invoice': async (el) => {
      if (!(await confirmDiscard())) return;
      const { createInvoice } = await import('./invoice.js');
      await busy(el, () => createInvoice(job()));
    },
    'open-invoice': async (el) => {
      if (!(await confirmDiscard())) return;
      const { openInvoice } = await import('./invoice.js');
      openInvoice(el.dataset.id);
    },
    'note-edit': () => {
      s.noteDraft = job().notes || '';
      s.noteWas = s.noteDraft;
      s.update();
      const field = document.getElementById('jf-note');
      field?.focus();
      field?.scrollIntoView({ block: 'center' });
    },
    'note-cancel': async () => {
      if (!(await confirmDiscard(noteDirty()))) return;
      s.noteDraft = null;
      s.update();
      focusIn('[data-act=note-edit]');
    },
    'note-save': (el) => busy(el, async () => {
      if (!await saveEdits({ t: 'jobs', id: s.id, set: { notes: s.noteDraft }, was: { notes: s.noteWas } })) return;
      s.noteDraft = null;
      s.update();
      focusIn('[data-act=note-edit]');
      toast('Note saved.');
    }),
  };

  s.input = {
    field: (el) => {
      const v = el.type === 'checkbox' ? el.checked : el.value;
      s.draft[el.name] = v;
      if (['tax', 'date', 'status', 'place_id'].includes(el.name)) s.update();
    },
    item: (el) => {
      const it = s.draft.items[Number(el.dataset.i)];
      const k = el.dataset.k;
      it[k] = k === 'p' ? toCents(el.value) : k === 'q' ? toQty(el.value) : el.value;
      s.update();
    },
    'price-qty': (el) => {
      s.pick.q = el.value;
      s.update();
    },
    'client-q': (el) => {
      s.clientQ = el.value;
      s.update();
    },
    note: (el) => {
      s.noteDraft = el.value;
    },
    times: (el) => {
      s.repeat.times = Number(el.value);
    },
  };
  s.change = {
    'price-pick': (el) => {
      s.pick.id = el.value;
      s.update();
    },
    every: (el) => {
      s.repeat.every = Number(el.value);
      s.update();
    },
  };
  return s;
}

// ---- view mode ----
function stepTrack(job) {
  if (job.status === 'canceled') return html`<p class="banner">This job was canceled.</p>`;
  const at = STEPS.findIndex(([k]) => k === job.status);
  return html`<ol class="steps" aria-label="Progress">
    ${STEPS.map(([key, label], i) => html`<li class="${i < at ? 'past' : i === at ? 'now' : ''}"${raw(i === at ? ' aria-current="step"' : '')}><i>${i < at ? ic('check', 14) : i + 1}</i><span>${label}</span></li>`)}
  </ol>`;
}

function nextAction(job) {
  const office = isOffice();
  const mine = canWork(job);
  const inv = invoicesOfJob(job.id).filter((i) => i.status !== 'void');
  const btn = (act, label, icn, kind = 'primary') => html`<button class="btn ${kind}" type="button" data-act="${act}">${icn ? ic(icn, 18) : ''}<span>${label}</span></button>`;
  const lines = [];
  if (office) {
    switch (job.status) {
      case 'request':
        lines.push((job.items || []).length
          ? btn('send-estimate', 'Mark sent & print', 'print')
          : html`<button class="btn primary" type="button" data-act="edit-job" data-focus="price">${ic('estimate', 18)}<span>Write estimate</span></button>`);
        lines.push(btn('approve', 'Skip estimate, schedule it', '', ''));
        break;
      case 'estimate':
        lines.push(btn('approve', 'Client approved', 'check'));
        lines.push(btn('print-estimate', 'Print estimate', 'print', ''));
        lines.push(btn('decline', 'Declined', '', 'ghost'));
        break;
      case 'scheduled':
        if (!job.date) lines.push(html`<button class="btn primary" type="button" data-act="edit-job" data-focus="date">${ic('schedule', 18)}<span>Pick a day</span></button>`);
        else {
          lines.push(btn('start', 'Start job', 'play'));
          lines.push(html`<button class="btn" type="button" data-act="edit-job" data-focus="date">${ic('schedule', 18)}Reschedule</button>`);
        }
        break;
      case 'in_progress':
        lines.push(btn('finish', 'Mark done', 'check'));
        break;
      case 'done':
        if (!inv.some(finalInvoice)) lines.push(btn('create-invoice', 'Create invoice', 'invoice'));
        else {
          const final = inv.find(finalInvoice);
          lines.push(html`<button class="btn primary" type="button" data-act="open-invoice" data-id="${final.id}">${ic('invoice', 18)}Open invoice ${docNo(final.no)}</button>`);
        }
        lines.push(btn('not-done', 'Undo completion', 'undo', 'ghost'));
        break;
      case 'canceled':
        lines.push(btn('reopen', 'Reopen job', 'undo', ''));
        break;
    }
  } else if (mine) {
    if (job.status === 'scheduled' && job.date) lines.push(btn('start', 'Start job', 'play'));
    if (job.status === 'in_progress') lines.push(btn('finish', 'Mark done', 'check'));
    if (job.status === 'done') lines.push(btn('not-done', 'Undo completion', 'undo', 'ghost'));
  }
  return lines.length ? html`<div class="next">${lines}</div>` : '';
}

function viewJob(s, job) {
  const client = db.clients.get(job.client_id);
  const place = placeOfJob(job);
  const office = isOffice();
  const t = totals(job.items, job.tax);
  const inv = invoicesOfJob(job.id);
  const dir = mapsLink(place);
  const tel = phoneLink(client?.phone);
  return html`
    <div class="job-progress">${stepTrack(job)}
    <div class="job-plan">
    <p class="job-when">${ic('schedule', 18)}${jobLabel(job)}${job.date ? html` · <b>${relDay(job.date)}</b>${job.time ? ` · ${fmtTime(job.time)}` : ''}${job.hours ? ` · ${job.hours} h` : ''}` : ''}</p>
    ${nextAction(job)}</div></div>

    <div class="job-cols">
    <section class="facts">
      <div class="fact">
        <span class="fact-k">Client</span>
        <div class="fact-v">
          ${client ? html`<a href="#/clients/${client.id}" data-act="go" data-href="#/clients/${client.id}"><b>${client.name}</b></a>` : 'Unknown client'}
          ${place ? html`<div class="muted">${placeLine(place)}</div>` : ''}
          ${place?.notes ? html`<div class="note-inline">${place.notes}</div>` : ''}
          <div class="link-row">
            ${dir ? html`<a class="btn sm" href="${dir}" target="_blank" rel="noopener">${ic('directions', 16)}<span>Directions</span></a>` : ''}
            ${tel ? html`<a class="btn sm" href="${tel}">${ic('phone', 16)}<span>Call</span></a>
              <a class="btn sm" href="${tel.replace('tel:', 'sms:')}">Text</a>` : ''}
          </div>
        </div>
      </div>
      <div class="fact"><span class="fact-k">Service</span><div class="fact-v">${svcDot(job.service_id, true)}</div></div>
      <div class="fact">
        <span class="fact-k">Crew</span>
        <div class="fact-v">${(job.people || []).length ? html`<span class="names">${job.people.map((pid) => html`<span class="name-chip">${people([pid])} ${userName(pid)}</span>`)}</span>` : html`<span class="muted">Nobody yet</span>`}</div>
      </div>
      <div class="fact">
        <span class="fact-k">Notes</span>
        <div class="fact-v">
          ${s.noteDraft != null ? html`<textarea id="jf-note" aria-label="Job note" rows="4" data-in="note">${s.noteDraft}</textarea>
            <div class="link-row"><button class="btn sm primary" type="button" data-act="note-save">Save note</button><button class="btn sm ghost" type="button" data-act="note-cancel">Cancel</button></div>`
            : html`${job.notes ? html`<p class="pre">${job.notes}</p>` : html`<span class="muted">No notes</span>`}
              ${office || canWork(job) ? html`<button class="link" type="button" data-act="note-edit">${job.notes ? 'Edit note' : 'Add a note'}</button>` : ''}`}
        </div>
      </div>
    </section>

    <div class="job-side-col">
    <section class="block">
      <h3>${office ? 'Work and price' : 'Work'}</h3>
      ${(job.items || []).length ? html`<table class="items">
        <tbody>${job.items.map((it) => html`<tr><td>${it.d || '—'}${it.q !== 1 ? html` <span class="muted">× ${it.q}</span>` : ''}</td>${office ? html`<td class="num">${money(Math.round(it.q * it.p))}</td>` : ''}</tr>`)}</tbody>
        ${office ? html`<tfoot>
          ${job.tax ? html`<tr><td>Tax ${job.tax}%</td><td class="num">${money(t.tax)}</td></tr>` : ''}
          <tr class="total"><td>Total</td><td class="num">${money(t.total)}</td></tr></tfoot>` : ''}
      </table>` : html`<p class="muted">${office ? 'No price yet.' : 'No work list.'}</p>`}
      ${office ? html`<div class="link-row">
        <button class="btn sm" type="button" data-act="edit-job" data-focus="price">${ic('edit', 16)}<span>${(job.items || []).length ? 'Change price' : 'Add price'}</span></button>
        ${(job.items || []).length ? html`<button class="btn sm" type="button" data-act="print-estimate">${ic('print', 16)}<span>Print estimate</span></button>` : ''}
      </div>` : ''}
      ${job.est_sent && office ? html`<p class="muted small">Estimate sent ${relDay(job.est_sent)}</p>` : ''}
    </section>

    <section class="block">
      <h3>Photos ${photosOf(job.id).length ? html`<span class="count">${photosOf(job.id).length}</span>` : ''}</h3>
      ${photoGrid(photosOf(job.id), { owner: 'jobs', ownerId: job.id, canAdd: office || canWork(job) })}
      ${office && ['request', 'estimate'].includes(job.status) ? html`<p class="muted small">Photos print on the estimate (up to 6) so the client sees what you saw.</p>` : ''}
    </section>

    ${office && inv.length ? html`<section class="block">
      <h3>Invoice</h3>
      ${inv.map((i) => html`<button class="row-btn" type="button" data-act="open-invoice" data-id="${i.id}">
        ${ic('invoice', 18)}<span class="grow"><b>Invoice ${docNo(i.no)}</b> <span class="muted">${fmtDay(i.issued)}</span></span>
        <span class="pay pay-${payState(i)}">${payLabel(i)}</span><b>${money(i.total)}</b></button>`)}
    </section>` : ''}
    </div>
    </div>
  `;
}

export function payState(inv) {
  if (inv.status === 'paid') return 'paid';
  if (inv.status === 'void') return 'void';
  return inv.due && inv.due < today() ? 'late' : 'open';
}
export const payLabel = (inv) => ({ paid: 'Paid', void: 'Void', late: 'Overdue', open: 'Unpaid' })[payState(inv)];

// ---- edit mode ----
function clientPicker(s) {
  const d = s.draft;
  if (d.client_id) {
    const c = db.clients.get(d.client_id);
    const places = placesOf(d.client_id);
    return html`<div class="field">
      <span>Client</span>
      <div class="picked"><b>${c?.name || 'Unknown client'}</b>${s.id ? '' : html`<button class="link" type="button" data-act="change-client">Change</button>`}</div>
      ${places.length > 1 ? html`<label class="field"><span>Address</span><select name="place_id" data-in="field">
        ${places.map((p) => html`<option value="${p.id}"${raw(p.id === d.place_id ? ' selected' : '')}>${placeLine(p) || 'No address'}</option>`)}
      </select></label>` : places.length ? html`<p class="muted">${placeLine(places[0])}</p>` : ''}
    </div>`;
  }
  const q = s.clientQ.trim();
  const matches = clientSearch(q);
  const found = [];
  if (q) {
    for (const client of clients()) {
      const places = placesOf(client.id);
      if (!places.length && matches(client)) found.push({ client });
      for (const place of places) {
        if (matches(client, place)) found.push({ client, place });
        if (found.length >= 6) break;
      }
      if (found.length >= 6) break;
    }
  }
  return html`<div class="field">
    <label for="jf-client">Client</label>
    <input id="jf-client" type="search" placeholder="Name, phone or address" autocomplete="off" value="${s.clientQ}" data-in="client-q" autofocus>
    ${q ? html`<div class="pick-list">
      ${found.map(({ client: c, place }) => html`<button type="button" class="row-btn" data-act="pick-client" data-id="${c.id}" data-place="${place?.id || ''}"><b>${c.name}</b><span class="muted">${placeLine(place) || c.phone}</span></button>`)}
      <button type="button" class="row-btn add" data-act="new-client">${ic('plus', 18)}<span>New client “${s.clientQ.trim()}”</span></button>
    </div>` : ''}
  </div>`;
}

function editForm(s) {
  const d = s.draft;
  const office = isOffice();
  const t = totals(d.items, d.tax);
  const teamList = team();
  return html`<form class="form job-form" data-form="noop" autocomplete="off">
    ${clientPicker(s)}

    <fieldset class="field">
      <legend>Service</legend>
      <div class="chips">${services().map((sv) => html`<button type="button" class="chip" data-act="pick-service" data-id="${sv.id}" aria-pressed="${sv.id === d.service_id}"><i class="dot" style="--c:${sv.color}"></i>${sv.name}</button>`)}</div>
    </fieldset>

    <label class="field"><span>What needs doing?</span>
      <input id="jf-title" name="title" value="${d.title}" maxlength="200" placeholder="Remove 2 ash trees by the garage" data-in="field">
    </label>
    <label class="field"><span>Notes</span>
      <textarea name="notes" rows="3" maxlength="4000" placeholder="Gate code, dog, where to park…" data-in="field">${d.notes}</textarea>
    </label>

    ${office ? html`<fieldset class="field" id="jf-price">
      <legend>Estimate</legend>
      ${d.items.length ? html`<div class="item-rows">
        <div class="item-head" aria-hidden="true"><span>Description</span><span>Qty</span><span>Price</span><span></span></div>
        ${d.items.map((it, i) => html`<div class="item-row">
          <label class="item-field"><span>Description</span><input id="item-d-${i}" aria-label="Description, line ${i + 1}" value="${it.d}" data-in="item" data-i="${i}" data-k="d" maxlength="300"></label>
          <label class="item-field"><span>Quantity</span><input aria-label="Quantity, line ${i + 1}" type="number" inputmode="decimal" step="any" min="0" value="${it.q}" data-in="item" data-i="${i}" data-k="q"></label>
          <label class="item-field"><span>Price each ($)</span><input aria-label="Price each in dollars, line ${i + 1}" inputmode="decimal" value="${centsInput(it.p)}" placeholder="0" data-in="item" data-i="${i}" data-k="p"></label>
          <button type="button" class="icon-btn" data-act="remove-item" data-i="${i}" aria-label="Remove line ${i + 1}">${ic('x', 18)}</button>
        </div>`)}
      </div>` : ''}
      <div class="item-adds">
        <button type="button" class="btn sm" data-act="add-item">${ic('plus', 16)}<span>Add a line</span></button>
        ${s.pick.open ? '' : pricePicker(s.pick, d.service_id)}
      </div>
      ${s.pick.open ? pricePicker(s.pick, d.service_id) : ''}
      ${taxChoice(d.tax, db.places.get(d.place_id) || placesOf(d.client_id)[0])}
      <div class="sum-row">
        <label class="inline">Tax % <input name="tax" type="number" inputmode="decimal" step="any" min="0" max="30" value="${d.tax}" data-in="field"></label>
        <span>Total <b>${money(t.total)}</b></span>
      </div>
    </fieldset>` : ''}

    <fieldset class="field">
      <legend>Schedule</legend>
      <div class="grid3">
        <label class="field"><span>Day</span><input id="jf-date" name="date" type="date" value="${d.date}" data-in="field"></label>
        <label class="field"><span>Start</span><input name="time" type="time" value="${d.time}" data-in="field"></label>
        <label class="field"><span>Hours</span><input name="hours" type="number" inputmode="decimal" min="0" step="0.5" value="${d.hours}" placeholder="—" data-in="field"></label>
      </div>
      <div class="chips quick">
        <button type="button" class="chip" data-act="quick-date" data-date="${today()}">Today</button>
        <button type="button" class="chip" data-act="quick-date" data-date="${addDays(today(), 1)}">Tomorrow</button>
        ${d.date ? html`<button type="button" class="chip" data-act="quick-date" data-date="">No day yet</button>` : ''}
      </div>
      <div class="who" role="group" aria-labelledby="jf-who"><p class="label-sm" id="jf-who">Who’s going</p>
      ${crews().length ? html`<div class="chips">${crews().map((c) => html`<button type="button" class="chip" data-act="add-crew" data-id="${c.id}">${ic('team', 16)}${c.name}</button>`)}</div>` : ''}
      <div class="chips">${teamList.map((u) => html`<button type="button" class="chip person" data-act="toggle-person" data-id="${u.id}" aria-pressed="${d.people.includes(u.id)}">${avatar(u.id, 20)}${u.name}</button>`)}</div></div>
      ${!s.id || !hasDate(s) ? html`<div class="grid2 repeat">
        <label class="field"><span>Repeat</span><select data-change="every">
          ${[[0, 'Doesn’t repeat'], [1, 'Every week'], [2, 'Every 2 weeks'], [4, 'Every 4 weeks']].map(([v, l]) => html`<option value="${v}"${raw(v === s.repeat.every ? ' selected' : '')}>${l}</option>`)}
        </select></label>
        ${s.repeat.every ? html`<label class="field"><span>Visits including the first</span><input type="number" min="2" max="26" value="${s.repeat.times}" data-in="times"></label>` : ''}
      </div>` : ''}
    </fieldset>

    ${s.id && office ? html`<label class="field"><span>Stage</span><select name="status" data-in="field">
      ${[...STEPS, ['canceled', 'Canceled']].map(([k, l]) => html`<option value="${k}"${raw(k === d.status ? ' selected' : '')}>${l}</option>`)}
    </select></label>` : ''}
  </form>`;
}

function hasDate(s) {
  return Boolean(db.jobs.get(s.id)?.date);
}

async function saveDraft(s) {
  const d = s.draft;
  if (!d.client_id) {
    toast('Pick a client first.', { kind: 'bad' });
    document.getElementById('jf-client')?.focus();
    return;
  }
  if (s.repeat.every && !d.date) {
    document.getElementById('jf-date')?.focus();
    return toast('Pick the first day for repeating work.', { kind: 'bad' });
  }
  if (s.repeat.every && (!Number.isInteger(s.repeat.times) || s.repeat.times < 2 || s.repeat.times > 26)) {
    document.querySelector('[data-in=times]')?.focus();
    return toast('Choose 2 to 26 visits including the first one.', { kind: 'bad' });
  }
  const fields = fieldsOf(d);
  const set = { ...fields };
  const before = s.id ? db.jobs.get(s.id) : null;
  let status = d.status;
  // Giving a request a day means it was approved: it moves to Scheduled
  // (unless the stage was changed by hand in this same edit).
  if (d.date && ['request', 'estimate'].includes(status) && (!before || (!before.date && before.status === status))) status = 'scheduled';
  set.status = status;
  if (status === 'done' && s.base?.status !== 'done') set.done = today();
  if (status !== 'done' && s.base?.status === 'done') set.done = null;

  const ops = [];
  const firstId = s.id || s.newId;
  if (s.id) {
    // Send only what was changed in this edit, so a crew's "Mark done" or note made
    // meanwhile isn't overwritten with the old values.
    const { done } = set;
    delete set.done;
    const edit = changes({ ...fieldsOf(s.base), status: s.base.status }, set);
    if (done !== undefined) edit.set.done = done;
    for (const k of Object.keys(set)) delete set[k];
    Object.assign(set, edit.set);
    if (Object.keys(set).length) ops.push({ t: 'jobs', id: s.id, ...edit });
  } else {
    ops.push({ t: 'jobs', id: firstId, new: true, set });
  }
  const repeats = repeatVisits(fields, s.repeat.every, s.repeat.times);
  repeats.forEach((visit, i) => ops.push({ t: 'jobs', id: s.visitIds[i] ||= uid(), new: true, set: visit }));
  if (repeats.length || ['date','time','hours','people','status'].some(key => key in set)) {
    const hit = firstOverlap([{ ...before, ...set }, ...repeats], db.jobs.values(), s.id);
    if (hit && !await confirmBox('Overlapping crew assignment', {
      detail: overlapMessage(hit, userName, clientName), yes: 'Schedule anyway', no: 'Review times'
    })) return;
  }
  if (ops.length && !await saveEdits(ops)) return;
  toast(repeats.length ? `Scheduled ${repeats.length + 1} visits.` : !ops.length ? 'Nothing changed.' : s.id ? 'Job saved.' : 'Job added.');
  s.id = firstId;
  s.visitIds = [];
  s.editing = false;
  s.repeat.every = 0;
  s.update();
  sheetTop();
}

function fieldsOf(d) {
  const set = {
    client_id: d.client_id,
    place_id: d.place_id || null,
    service_id: d.service_id || null,
    title: d.title.trim(),
    notes: d.notes,
    date: d.date || null,
    time: d.time || null,
    hours: d.hours === '' ? 0 : Number(d.hours) || 0,
    people: d.people,
  };
  if (isOffice()) {
    set.items = d.items.filter((it) => it.d.trim() || it.p);
    set.tax = Number(d.tax) || 0;
  }
  return set;
}

async function printEstimate(jobId) {
  const { printDoc } = await import('./invoice.js');
  printDoc('estimate', jobId);
}
