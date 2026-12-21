// Screen plumbing: update the page without losing typing or scroll (morph),
// side sheets, confirm boxes, toasts, and small shared pieces.
import { html, raw, esc, initials } from './util.js';
import { icon } from './icons.js';
import { db } from './store.js';

// ---- morph: change only what differs, so focus, scroll and typing survive ----
export function morph(target, markup) {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(markup);
  patchChildren(target, tpl.content);
}

function patchChildren(a, b) {
  const keyed = new Map();
  for (const c of a.children) {
    const k = c.getAttribute('data-key');
    if (k) keyed.set(k, c);
  }
  const list = [...b.childNodes];
  for (let i = 0; i < list.length; i++) {
    const nb = list[i];
    let na = a.childNodes[i];
    const k = nb.nodeType === 1 ? nb.getAttribute('data-key') : null;
    if (k) {
      const match = keyed.get(k);
      if (!match) {
        a.insertBefore(nb, na || null);
        continue;
      }
      keyed.delete(k);
      if (match !== na) {
        a.insertBefore(match, na || null);
        na = match;
      }
    }
    if (!na) {
      a.appendChild(nb);
      continue;
    }
    if (na.nodeType !== nb.nodeType || na.nodeName !== nb.nodeName || (na.nodeType === 1 && na.getAttribute('data-key') !== k)) {
      a.replaceChild(nb, na);
      continue;
    }
    if (na.nodeType !== 1) {
      if (na.nodeValue !== nb.nodeValue) na.nodeValue = nb.nodeValue;
      continue;
    }
    // Kept elements belong to the code that filled them (maps, notices): leave them alone,
    // attributes too, or a map would lose its keyboard focus and touch handling on a redraw.
    if (na.hasAttribute('data-keep')) continue;
    // Form fields: only overwrite what the person typed or picked when the screen's own
    // value for that field changed (for example after a save), never just because it re-drew.
    const tag = na.nodeName;
    const before = tag === 'INPUT' ? [na.getAttribute('value'), na.hasAttribute('checked')]
      : tag === 'TEXTAREA' ? na.defaultValue
        : tag === 'SELECT' ? na.querySelector('option[selected]')?.value : null;
    patchAttrs(na, nb);
    if (tag === 'TEXTAREA') {
      if (before !== nb.value) {
        na.defaultValue = nb.value;
        if (na !== document.activeElement) na.value = nb.value;
      }
      continue;
    }
    patchChildren(na, nb);
    if (tag === 'INPUT') {
      if (na.type === 'checkbox' || na.type === 'radio') {
        if (before[1] !== nb.hasAttribute('checked')) na.checked = nb.hasAttribute('checked');
      } else if (before[0] !== nb.getAttribute('value') && na !== document.activeElement) {
        na.value = nb.getAttribute('value') ?? '';
      }
    } else if (tag === 'SELECT') {
      const chosen = nb.querySelector('option[selected]');
      if (before !== chosen?.value && na !== document.activeElement) na.value = chosen ? chosen.value : (nb.querySelector('option')?.value ?? '');
    } else if (tag === 'DETAILS') {
      na.open = nb.hasAttribute('open') || na.open;
    }
  }
  while (a.childNodes.length > list.length) a.lastChild.remove();
}

function patchAttrs(a, b) {
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name) && name !== 'open') a.removeAttribute(name);
  for (const { name, value } of b.attributes) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
}

// ---- side sheet (one at a time): a <dialog> that slides in from the right, full screen on phones
const dlg = document.createElement('dialog');
dlg.className = 'sheet';
dlg.setAttribute('aria-labelledby', 'sheet-title');
let sheet = null;
let opener = null;
let steppingBack = null;
let lastFocus = null; // the control last focused in the sheet

export const currentSheet = () => sheet;
export const inSheet = (el) => dlg.contains(el);

export function openSheet(next) {
  if (!dlg.isConnected) document.body.append(dlg);
  const replacing = Boolean(sheet);
  if (sheet) sheet.onClose?.();
  if (!replacing) opener = document.activeElement;
  sheet = next;
  next.update = paintSheet;
  dlg.innerHTML = '';
  paintSheet();
  // Kept when a sheet is reopened, so its earlier changes still count.
  if (next.track) next.clean ??= snap(next.track());
  if (!dlg.open) dlg.showModal();
  if (!replacing) history.pushState({ sheet: 1 }, '');
  dlg.scrollTop = 0;
  const body = dlg.querySelector('.sheet-body');
  if (body) body.scrollTop = 0;
  const first = dlg.querySelector('[autofocus]');
  (first || dlg.querySelector('.sheet-head h2')).focus({ preventScroll: true });
}

// Move keyboard focus to a control in the sheet, or to its title when there's none to go to.
export const focusIn = (selector) => {
  (dlg.querySelector(selector) || dlg.querySelector('.sheet-head h2'))?.focus({ preventScroll: true });
};
const controlKey = (el) => [el.dataset.act, el.name, el.id].join('|');

function paintSheet() {
  if (!sheet) return;
  // The control in use (a button that is saving is disabled, which drops its focus).
  const at = dlg.contains(document.activeElement) ? document.activeElement : lastFocus?.disabled ? lastFocus : null;
  const key = at && controlKey(at);
  const foot = sheet.foot ? String(sheet.foot()).trim() : '';
  dlg.classList.toggle('wide', Boolean(typeof sheet.wide === 'function' ? sheet.wide() : sheet.wide));
  morph(dlg, html`<div class="sheet-in">
    <header class="sheet-head">
      <div class="sheet-t"><h2 id="sheet-title" tabindex="-1">${sheet.title()}</h2>${sheet.headExtra?.() || ''}</div>
      <button class="icon-btn" type="button" data-act="close-sheet" aria-label="Close">${raw(icon('x'))}</button>
    </header>
    <div class="sheet-body">${sheet.render()}</div>
    <div class="sheet-notices" role="status" aria-live="polite" data-key="notices" data-keep></div>
    ${foot ? html`<footer class="sheet-foot">${raw(foot)}</footer>` : ''}
  </div>`);
  // If that control is gone, or its element now is a different button, go to the title:
  // otherwise the keyboard is left nowhere, or on Delete where Cancel used to be.
  if (at && (!at.isConnected || controlKey(at) !== key)) focusIn('#sheet-title');
}

// Back to the top of the open sheet (after switching between viewing and editing).
export function sheetTop() {
  const body = dlg.querySelector('.sheet-body');
  if (body) body.scrollTop = 0;
}

export function closeSheet(fromHistory = false) {
  if (!sheet) return;
  const was = sheet;
  sheet = null;
  was.onClose?.();
  dlg.close();
  if (!fromHistory && history.state?.sheet) {
    // The step back happens a moment later; go() waits for it, or it would undo the move.
    steppingBack = new Promise((done) => {
      window.addEventListener('popstate', done, { once: true });
      setTimeout(done, 500);
    }).then(() => { steppingBack = null; });
    history.back();
  }
  if (opener?.isConnected) opener.focus({ preventScroll: true });
  opener = null;
}

// ---- unsaved changes ----
// A sheet with something to lose says so in one of two ways:
//   track()  returns its draft; it's compared with how the draft looked when the sheet opened.
//   dirty()  answers directly, for sheets that switch between viewing and editing.
// Comparing the draft (not listening for typing) also catches chips and buttons, and going
// back to the original value counts as unchanged. Sheets with neither close freely.
export const snap = (v) => JSON.stringify(v, (k, x) => (typeof x === 'number' ? String(x) : x)) ?? '';
const isDirty = () => Boolean(sheet && (sheet.dirty ? sheet.dirty() : sheet.track && snap(sheet.track()) !== sheet.clean));

let asking = false;
// True when it's fine to throw away what's typed: nothing changed, or the person said so.
export async function confirmDiscard(dirty = isDirty()) {
  if (!dirty) return true;
  if (asking) return false;
  asking = true;
  try {
    return await confirmBox('Discard your changes?', {
      yes: 'Discard', no: 'Keep editing', danger: true,
      detail: 'What you changed here hasn’t been saved.',
    });
  } finally {
    asking = false;
  }
}

// A person closing the sheet by its X, Cancel, Escape, a click outside or the Back button
// (the app closing it after a save calls closeSheet directly). `back` reopens the sheet
// this one was opened from, so adding a client from a half-written job returns to that job.
export async function requestClose(fromHistory = false) {
  if (!sheet) return;
  const { back, busy: saving } = sheet;
  const ask = !saving && isDirty();
  // Back already removed the sheet's history entry; put it back if the dialog stays open.
  if (fromHistory && (saving || ask || back)) history.pushState({ sheet: 1 }, '');
  if (saving || (ask && !(await confirmDiscard(true)))) return;
  if (back) back();
  else closeSheet(fromHistory && !ask);
}

// Escape is handled as a key, not only through the dialog's own 'cancel' event: browsers let
// a page refuse 'cancel' once per click or keystroke, then close the dialog regardless.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.isComposing) return;
  const top = [...document.querySelectorAll('dialog[open]')].at(-1);
  if (top === dlg && sheet) {
    e.preventDefault();
    requestClose();
  } else if (top?.matches('.confirm')) {
    e.preventDefault();
    top.close(); // same as its "no" button
  }
});
dlg.addEventListener('cancel', (e) => {
  e.preventDefault();
  requestClose();
});
// The browser closed the dialog by itself anyway (Android's Back gesture can). The form is
// still there, so show it again and close it the normal way, which asks first if needed.
dlg.addEventListener('focusin', (e) => { lastFocus = e.target; });
dlg.addEventListener('close', () => {
  if (!sheet || dlg.open) return;
  const focus = lastFocus;
  dlg.showModal();
  if (focus?.isConnected) focus.focus({ preventScroll: true });
  requestClose();
});
dlg.addEventListener('mousedown', (e) => {
  if (e.target === dlg) requestClose();
});
window.addEventListener('popstate', () => {
  if (sheet) requestClose(true);
});
// A link inside a changed sheet (to a client, the schedule…) asks before leaving too.
dlg.addEventListener('click', async (e) => {
  const a = e.target.closest('a[href^="#/"]');
  if (!a || a.dataset.act || !isDirty()) return;
  e.preventDefault();
  await go(a.getAttribute('href'));
});
// Reloading or closing the tab with a changed sheet open asks the browser to warn.
window.addEventListener('beforeunload', (e) => {
  if (isDirty()) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// ---- confirm box ----
// Enter presses the focused button: "yes" for ordinary questions, "no" when "yes" would
// delete or throw something away (danger).
// Said when deleting something. True for everyone who may delete: only the owner can undo it.
export const COMES_BACK = 'The owner can bring it back in Settings, Import and backup.';

export function confirmBox(message, { yes = 'Yes', no = 'Cancel', danger = false, detail = '' } = {}) {
  return new Promise((resolve) => {
    const box = document.createElement('dialog');
    box.className = 'confirm';
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-labelledby', 'confirm-q');
    if (detail) box.setAttribute('aria-describedby', 'confirm-detail');
    box.innerHTML = String(html`<form method="dialog">
      <p class="confirm-q" id="confirm-q">${message}</p>
      ${detail ? html`<p class="muted" id="confirm-detail">${detail}</p>` : ''}
      <div class="row-end">
        <button class="btn" value="no"${raw(danger ? ' autofocus' : '')}>${no}</button>
        <button class="btn ${danger ? 'danger-fill' : 'primary'}" value="yes"${raw(danger ? '' : ' autofocus')}>${yes}</button>
      </div>
    </form>`);
    document.body.append(box);
    box.addEventListener('close', () => {
      resolve(box.returnValue === 'yes');
      box.remove();
    });
    box.showModal();
  });
}

// A question that needs a written reason. Gives the reason, or '' when they decide against it.
export function askWhy(message, { yes = 'Continue', no = 'Cancel', detail = '', label = 'Why?', placeholder = '' } = {}) {
  return new Promise((resolve) => {
    const box = document.createElement('dialog');
    box.className = 'confirm';
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-labelledby', 'confirm-q');
    if (detail) box.setAttribute('aria-describedby', 'confirm-detail');
    box.innerHTML = String(html`<form novalidate>
      <p class="confirm-q" id="confirm-q">${message}</p>
      ${detail ? html`<p class="muted" id="confirm-detail">${detail}</p>` : ''}
      <label class="field"><span>${label}</span><textarea name="why" rows="3" maxlength="500" required aria-describedby="why-error" placeholder="${placeholder}" autofocus></textarea></label>
      <p class="form-error" id="why-error" role="alert"></p>
      <div class="row-end">
        <button class="btn" type="button">${no}</button>
        <button class="btn danger-fill" type="submit">${yes}</button>
      </div>
    </form>`);
    let why = '';
    const field = box.querySelector('textarea');
    box.querySelector('button[type=button]').addEventListener('click', () => box.close());
    box.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      why = field.value.trim();
      if (why) return box.close();
      box.querySelector('.form-error').textContent = 'Write a short reason first.';
      field.focus();
    });
    box.addEventListener('close', () => {
      resolve(why);
      box.remove();
    });
    document.body.append(box);
    box.showModal();
  });
}

// ---- toasts ----
export function toast(message, { kind = '', ms = 3500 } = {}) {
  const host = dlg.open ? dlg.querySelector('.sheet-notices') : document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  host.append(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 300);
  }, ms);
}

export function fail(err) {
  toast(err?.message || 'Something went wrong. Try again.', { kind: 'bad', ms: 5000 });
}

// Run an async save with the button disabled, then report problems as a toast.
export async function busy(button, task) {
  if (button?.disabled) return undefined;
  if (button) button.disabled = true;
  if (sheet) sheet.busy = true;
  try {
    return await task();
  } catch (err) {
    fail(err);
    return undefined;
  } finally {
    if (button) button.disabled = false;
    if (sheet) sheet.busy = false;
    // Disabling the button dropped its focus; give it back (after a failed save, say).
    if (button?.isConnected && document.activeElement === document.body) button.focus({ preventScroll: true });
  }
}

// ---- shared pieces ----
export const STAGE = {
  request: { label: 'Lead', hint: 'New request: needs an estimate' },
  estimate: { label: 'Estimate sent', hint: 'Estimate sent: waiting for the client to approve' },
  process: { label: 'Active', hint: 'Approved work: scheduled, being worked, or waiting on payment' },
  good: { label: 'Customer', hint: 'Nothing open right now' },
};

export const JOB_LABEL = {
  request: 'Lead',
  estimate: 'Estimate sent',
  scheduled: 'Scheduled',
  in_progress: 'Working',
  done: 'Done',
  canceled: 'Canceled',
};

export function jobLabel(job) {
  if (job.status === 'scheduled' && !job.date) return 'To schedule';
  return JOB_LABEL[job.status] || job.status;
}

export const stageDot = (stage, label = true) => html`<span class="stage stage-${stage}"><i aria-hidden="true"></i>${label ? STAGE[stage]?.label : ''}</span>`;

export function svcDot(serviceId, withName = false) {
  const s = db.services.get(serviceId);
  if (!s) return withName ? html`<span class="svc"><i style="--c:#8a938e"></i>Other</span>` : '';
  return html`<span class="svc"${raw(withName ? '' : ` title="${esc(s.name)}"`)}><i style="--c:${s.color}"></i>${withName ? s.name : ''}</span>`;
}

export function avatar(userId, size = 24) {
  const u = db.users.get(userId);
  const name = u?.name || '?';
  return html`<span class="av" style="--c:${u?.color || '#56625c'};--s:${size}px" title="${name}">${initials(name)}</span>`;
}

export const people = (ids = [], max = 4) => html`<span class="avs">${ids.slice(0, max).map((id) => avatar(id))}${ids.length > max ? html`<span class="av more" style="--s:24px">+${ids.length - max}</span>` : ''}</span>`;

export const empty = (title, text = '', action = '') => html`<div class="empty"><p class="empty-t">${title}</p>${text ? html`<p class="muted">${text}</p>` : ''}${action}</div>`;

export const ic = (name, size) => raw(icon(name, size));

export const roleName = (r) => ({ owner: 'Owner', supervisor: 'Supervisor', lead: 'Crew lead', crew: 'Crew' })[r] || r;

// Go to a screen (closing any open sheet). Same address again re-opens it.
export async function go(hash) {
  if (isDirty() && !(await confirmDiscard())) return;
  if (steppingBack) await steppingBack;
  closeSheet(true);
  if (location.hash === hash || (hash === '#/' && !location.hash)) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
}

// A small colored square with an icon that marks what a card is about (jobs, estimates, invoices…).
export const secIcon = (name, tone = 'green') => html`<span class="sec-ic tone-${tone}" aria-hidden="true">${raw(icon(name, 18))}</span>`;
