// Settings → Invoice editor: what invoices and estimates say (company, messages, payment, terms),
// with a live preview of the printed page. The owner edits; changes apply to every invoice.
import { html, raw, today, addDays } from '../util.js';
import { state, save, changed, prices } from '../store.js';
import { busy, toast, ic, secIcon } from '../ui.js';
import { doc } from './invoice.js';
import { priceItem } from './prices.js';

const FIELDS = ['company', 'address', 'phone', 'email', 'website', 'license', 'invoice_note', 'estimate_note', 'pay_note', 'terms', 'tax', 'due_days', 'estimate_days'];
const DEFAULTS = { invoice_note: 'Thank you for your business.', due_days: 15, estimate_days: 30 };
// `touched`: the owner has typed something. Until then the form follows saved settings (also from other devices).
const ui = { ed: null, touched: false, kind: 'invoice', view: 'edit' };

const fromSettings = () => Object.fromEntries(FIELDS.map((k) => [k, state.settings[k] ?? DEFAULTS[k] ?? '']));
const dirty = () => ui.ed && FIELDS.some((k) => String(ui.ed[k] ?? '') !== String(state.settings[k] ?? DEFAULTS[k] ?? ''));

// What the preview prints: the draft's wording, the saved logo, and a sample client and job.
function sample(ed) {
  const st = { ...state.settings, ...ed, tax: Number(ed.tax) || 0 };
  const list = prices().filter((p) => p.price).slice(0, 2);
  const items = list.length
    ? list.map((p) => priceItem(p, { inch: 16, hour: 3, foot: 40, sqft: 200, yard: 4 }[p.unit] || 1))
    : [{ d: 'Remove green ash by the garage — 24 in', q: 1, p: 120000 }, { d: 'Stump grinding — 24 in', q: 24, p: 500 }];
  const issued = today();
  const days = Number(ed.due_days) || 0;
  const rec = { id: 'sample', no: 1042, client_id: 'sample', items, tax: st.tax, issued, due: days ? addDays(issued, days) : null, status: 'sample', est_sent: issued };
  const o = {
    st,
    client: { name: 'Sample client', phone: '(555) 010-0100', email: 'client@example.com' },
    place: { address: '1234 Oak Street', city: 'Your town', state: '', zip: '' },
    job: ui.kind === 'estimate' ? { ...rec, title: 'Remove one ash tree and grind the stump' } : { title: 'Remove one ash tree and grind the stump' },
  };
  return doc(ui.kind, rec, o);
}

const field = (k, label, attrs = '', hint = '') => html`<label class="field"><span>${label}</span><input name="${k}" value="${ui.ed[k]}" data-in="inv"${raw(attrs)}>${hint ? html`<small class="muted">${hint}</small>` : ''}</label>`;
const area = (k, label, rows, max, hint = '') => html`<label class="field"><span>${label}</span><textarea name="${k}" rows="${rows}" maxlength="${max}" data-in="inv">${ui.ed[k]}</textarea>${hint ? html`<small class="muted">${hint}</small>` : ''}</label>`;

export function invoiceEditorTab() {
  if (!ui.ed || !ui.touched) ui.ed = fromSettings();
  const s = state.settings;
  const changedNow = dirty();
  return html`<div class="inv-editor" data-view="${ui.view}">
    <div class="seg seg-row inv-switch" role="group" aria-label="Edit or preview">
      ${[['edit', 'Edit'], ['preview', 'Preview']].map(([k, l]) => html`<button type="button" data-act="inv-view" data-v="${k}" aria-pressed="${ui.view === k}">${l}</button>`)}
    </div>
    <form class="inv-form" data-form="invoice-settings" autocomplete="off">
      <section class="panel narrow">
        <header class="panel-head"><h2>${secIcon('building', 'green')}Your company</h2><span class="muted small">Top of every invoice and estimate</span></header>
        <div class="form">
          ${field('company', 'Company name', ' required maxlength="100"')}
          ${field('address', 'Address', ' maxlength="200" placeholder="Street, town, state, zip"')}
          <div class="grid2">
            ${field('phone', 'Phone', ' type="tel" maxlength="40"')}
            ${field('email', 'Email', ' type="email" maxlength="120"')}
          </div>
          <div class="grid2">
            ${field('website', 'Website (optional)', ' maxlength="120" placeholder="www.example.com"')}
            ${field('license', 'License or tag line (optional)', ' maxlength="80" placeholder="Licensed and insured · ISA certified"')}
          </div>
          <div class="logo-row">
            ${s.logo ? html`<img class="logo-prev" src="${s.logo}" alt="Company logo">` : html`<span class="muted">No logo yet.</span>`}
            <input id="logo-file" type="file" accept="image/png,image/jpeg,image/webp" hidden data-change="logo-file">
            <button class="btn sm" type="button" data-act="pick-logo">${ic('upload', 16)}<span>${s.logo ? 'Change logo' : 'Add logo'}</span></button>
            ${s.logo ? html`<button class="btn sm ghost" type="button" data-act="clear-logo">Remove</button>` : ''}
          </div>
        </div>
      </section>
      <section class="panel narrow">
        <header class="panel-head"><h2>${secIcon('edit', 'violet')}Messages</h2><span class="muted small">Leave one empty to leave it off</span></header>
        <div class="form">
          ${area('invoice_note', 'Message on invoices', 2, 1000, 'Printed at the bottom, e.g. “Thank you for your business.”')}
          ${area('estimate_note', 'Message on estimates', 2, 1000, 'Printed above the signature, e.g. what’s included or how to approve.')}
          ${field('pay_note', 'How to pay (invoices)', ' maxlength="500" placeholder="Checks to … · Card by phone …"')}
          ${area('terms', 'Terms (both)', 3, 1500)}
        </div>
      </section>
      <section class="panel narrow">
        <header class="panel-head"><h2>${secIcon('cash', 'amber')}Numbers</h2></header>
        <div class="form grid3">
          ${field('tax', 'Sales tax %', ' type="number" step="any" min="0" max="30" inputmode="decimal" placeholder="0"')}
          ${field('due_days', 'Days to pay', ' type="number" min="0" max="120" inputmode="numeric"')}
          ${field('estimate_days', 'Estimates good for (days)', ' type="number" min="1" max="365" inputmode="numeric"')}
        </div>
      </section>
      <div class="inv-save${changedNow ? ' is-dirty' : ''}">
        <span class="muted small" role="status">${changedNow ? 'Unsaved changes' : 'All changes saved'}</span>
        ${changedNow ? html`<button class="btn" type="button" data-act="inv-reset">Undo</button>` : ''}
        <button class="btn primary" type="submit"${raw(changedNow ? '' : ' disabled')}>Save</button>
      </div>
    </form>
    <section class="inv-preview" aria-label="Preview">
      <div class="inv-preview-head">
        <div class="seg seg-row" role="group" aria-label="Preview which">
          ${[['invoice', 'Invoice'], ['estimate', 'Estimate']].map(([k, l]) => html`<button type="button" data-act="inv-kind" data-v="${k}" aria-pressed="${ui.kind === k}">${l}</button>`)}
        </div>
        <span class="muted small">Sample client · ${changedNow ? 'not saved yet' : 'as printed'}</span>
      </div>
      <div class="paper">${sample(ui.ed)}</div>
    </section>
  </div>`;
}

export const invoiceEditorActs = {
  'inv-kind': (el) => { ui.kind = el.dataset.v; changed(); },
  'inv-view': (el) => { ui.view = el.dataset.v; changed(); },
  'inv-reset': () => { ui.ed = fromSettings(); ui.touched = false; changed(); },
};

export const invoiceEditorInputs = {
  inv: (el) => { ui.ed[el.name] = el.value; ui.touched = true; changed(); },
};

export const invoiceEditorForms = {
  'invoice-settings': (form) => busy(form.querySelector('[type=submit]'), async () => {
    const e = ui.ed;
    if (!String(e.company).trim()) throw new Error('Add your company name.');
    await save({ t: 'settings', set: {
      company: e.company, address: e.address, phone: e.phone, email: e.email, website: e.website, license: e.license,
      invoice_note: e.invoice_note, estimate_note: e.estimate_note, pay_note: e.pay_note, terms: e.terms,
      tax: Number(e.tax) || 0, due_days: Number(e.due_days) || 0, estimate_days: Number(e.estimate_days) || 30,
    } });
    ui.ed = fromSettings();
    ui.touched = false;
    toast('Invoice wording saved. New and reprinted invoices use it.');
  }),
};
