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
    // Form fields: only overwrite what the person typed or picked when the screen's own
    // value for that field changed (for example after a save), never just because it re-drew.
    const tag = na.nodeName;
    const before = tag === 'INPUT' ? [na.getAttribute('value'), na.hasAttribute('checked')]
      : tag === 'TEXTAREA' ? na.defaultValue
        : tag === 'SELECT' ? na.querySelector('option[selected]')?.value : null;
    patchAttrs(na, nb);
    if (na.hasAttribute('data-keep')) continue;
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
  if (!dlg.open) dlg.showModal();
  if (!replacing) history.pushState({ sheet: 1 }, '');
  dlg.scrollTop = 0;
  const body = dlg.querySelector('.sheet-body');
  if (body) body.scrollTop = 0;
  const first = dlg.querySelector('[autofocus]');
  (first || dlg.querySelector('.sheet-head h2')).focus({ preventScroll: true });
}

function paintSheet() {
  if (!sheet) return;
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
  if (!fromHistory && history.state?.sheet) history.back();
  if (opener?.isConnected) opener.focus({ preventScroll: true });
  opener = null;
}

dlg.addEventListener('cancel', (e) => {
  e.preventDefault();
  if (!sheet?.busy) closeSheet();
});
dlg.addEventListener('mousedown', (e) => {
  if (e.target === dlg && !sheet?.busy) closeSheet();
});
window.addEventListener('popstate', () => {
  if (sheet) closeSheet(true);
});

// ---- confirm box ----
export function confirmBox(message, { yes = 'Yes', no = 'Cancel', danger = false, detail = '' } = {}) {
  return new Promise((resolve) => {
    const box = document.createElement('dialog');
    box.className = 'confirm';
    box.innerHTML = String(html`<form method="dialog">
      <p class="confirm-q">${message}</p>
      ${detail ? html`<p class="muted">${detail}</p>` : ''}
      <div class="row-end">
        <button class="btn" value="no">${no}</button>
        <button class="btn ${danger ? 'danger-fill' : 'primary'}" value="yes" autofocus>${yes}</button>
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
export function go(hash) {
  closeSheet(true);
  if (location.hash === hash || (hash === '#/' && !location.hash)) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
}

// A small colored square with an icon that marks what a card is about (jobs, estimates, invoices…).
export const secIcon = (name, tone = 'green') => html`<span class="sec-ic tone-${tone}" aria-hidden="true">${raw(icon(name, 18))}</span>`;
