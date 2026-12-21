// Price list: what the company charges for each kind of work ("EAB injection, $9 per inch").
// Settings → Prices manages it (the owner edits, supervisors read). Pricing a job picks from it.
import { html, raw, uid, money, toCents, centsInput } from '../util.js';
import { db, save, isOwner, services, prices, changed } from '../store.js';
import { changes, saveEdits } from '../edits.js';
import { openSheet, closeSheet, busy, toast, confirmBox, COMES_BACK, ic, empty, secIcon } from '../ui.js';

// Keep in step with PRICE_UNITS in src/data.js.
export const UNITS = {
  each: { per: 'each', qty: 'How many', short: '' },
  inch: { per: 'per inch (DBH)', qty: 'Inches (DBH)', short: 'in' },
  foot: { per: 'per foot', qty: 'Feet', short: 'ft' },
  hour: { per: 'per hour', qty: 'Hours', short: 'h' },
  sqft: { per: 'per square foot', qty: 'Square feet', short: 'sq ft' },
  yard: { per: 'per cubic yard', qty: 'Cubic yards', short: 'yd³' },
  visit: { per: 'per visit', qty: 'Visits', short: 'visits' },
};
const unit = (p) => UNITS[p.unit] || UNITS.each;

// "$9 per inch (DBH) · $150 minimum"
export const priceText = (p) => (p.price ? `${money(p.price)} ${unit(p).per}` : 'No price yet') + (p.min ? ` · ${money(p.min)} minimum` : '');

// The line a price becomes on a job for a quantity. A minimum charge wins when the work comes to less.
export function priceItem(p, qty) {
  const q = Math.max(0, Math.round((Number(qty) || 0) * 100) / 100);
  const u = unit(p);
  const what = u.short ? `${p.name} — ${q} ${u.short}` : p.name;
  if (p.min && q * p.price < p.min) return { d: `${what} (minimum charge)`, q: 1, p: p.min };
  return { d: what, q: q || 1, p: p.price };
}

// Common tree-care items to start from. The owner fills in the prices.
const STARTERS = [
  ['EAB injection', 'inch', /eab|ash/i], ['Tree removal', 'inch', /tree work|removal|tree/i], ['Stump grinding', 'inch', /tree work|stump|tree/i],
  ['Pruning / trimming', 'hour', /tree work|prun|trim|tree/i], ['Deep-root fertilization', 'inch', /treat|health|fert/i],
  ['Insect / disease spray', 'visit', /treat|spray|health/i], ['Lawn mowing', 'visit', /lawn/i], ['Mulch installed', 'yard', /landscap|mulch/i],
];

const starterIds = {}; // kept between tries, so a retry can't add them twice

function serviceFor(re) {
  return services().find((s) => re.test(s.name))?.id || null;
}

// ---- Settings → Prices ----
const ui = { q: '' };

export function pricesTab() {
  const list = prices();
  const owner = isOwner();
  const q = ui.q.trim().toLowerCase();
  const shown = q ? list.filter((p) => `${p.name} ${p.notes} ${db.services.get(p.service_id)?.name || ''}`.toLowerCase().includes(q)) : list;
  const groups = [...services().map((s) => [s, shown.filter((p) => p.service_id === s.id)]), [null, shown.filter((p) => !db.services.get(p.service_id))]]
    .filter(([, rows]) => rows.length);
  return html`<section class="panel narrow price-book">
    <header class="panel-head"><h2>${secIcon('tag', 'amber')}Price list <span class="count">${list.length}</span></h2></header>
    <p class="muted sec-note">What you charge for each kind of work. When you price a job or estimate, pick from this list and type the inches, hours or visits; the line fills itself in.${owner ? '' : ' Only the owner can change prices.'}</p>
    ${list.length > 8 ? html`<label class="search price-search">${ic('search', 18)}<input type="search" placeholder="Search prices" value="${ui.q}" data-in="price-q" aria-label="Search prices"></label>` : ''}
    ${!list.length ? empty('No prices yet.', owner ? 'Add what you charge, or start from common tree-care items and fill in your prices.' : 'The owner hasn’t added prices yet.',
      owner ? html`<button class="btn" type="button" data-act="price-starters">${ic('list', 18)}<span>Start with common items</span></button>` : '')
    : !shown.length ? empty('No prices match.') : groups.map(([sv, rows]) => html`<div class="price-group">
        <h3><i class="dot" style="--c:${sv?.color || '#8b958f'}"></i>${sv?.name || 'Any service'}</h3>
        <ul class="rows">${rows.map((p) => html`<li data-key="${p.id}">${owner
          ? html`<button class="row-btn" type="button" data-act="edit-price" data-id="${p.id}">${priceRow(p)}${ic('edit', 16)}</button>`
          : html`<div class="row-btn static">${priceRow(p)}</div>`}</li>`)}</ul>
      </div>`)}
  </section>`;
}

function priceRow(p) {
  return html`<span class="grow"><b>${p.name}</b><span class="muted">${p.notes || unit(p).per.replace(/^per /, 'Charged per ')}</span></span>
    <span class="row-meta"><b class="${p.price ? '' : 'warn-text'}">${p.price ? money(p.price) : 'Set price'}</b><small>${p.price ? unit(p).per : ''}${p.min ? ` · min ${money(p.min)}` : ''}</small></span>`;
}

export const pricesActs = {
  'add-price': () => openSheet(priceSheet(null)),
  'edit-price': (el) => openSheet(priceSheet(el.dataset.id)),
  'price-starters': (el) => busy(el, async () => {
    const have = new Set(prices().map((p) => p.name.toLowerCase()));
    const ops = STARTERS.filter(([name]) => !have.has(name.toLowerCase()))
      .map(([name, u, re], i) => ({ t: 'prices', id: starterIds[name] ||= uid(), new: true, set: { name, unit: u, price: 0, min: 0, service_id: serviceFor(re), sort: prices().length + i } }));
    if (ops.length) await save(ops);
    toast('Added common items. Tap each one to set your price.');
  }),
};
export const pricesInputs = {
  'price-q': (el) => {
    ui.q = el.value;
    changed();
  },
};

function priceSheet(id) {
  const p = id ? db.prices.get(id) : null;
  const d = {
    name: p?.name || '', unit: p?.unit || 'inch', price: centsInput(p?.price), min: centsInput(p?.min),
    service_id: p?.service_id || '', notes: p?.notes || '', example: 16,
  };
  const opened = { ...d }; // to send only what gets changed
  const newId = uid(); // kept between tries
  const s = { title: () => (p ? 'Edit price' : 'Add a price'), track: () => ({ ...d, example: 0 }) };
  const draft = () => ({ name: d.name.trim() || 'This', unit: d.unit, price: toCents(d.price), min: toCents(d.min) });
  s.render = () => {
    const u = UNITS[d.unit] || UNITS.each;
    const line = priceItem(draft(), d.example);
    return html`<form class="form" data-form="noop">
      <label class="field"><span>Name</span><input name="name" value="${d.name}" maxlength="80" placeholder="EAB injection" data-in="f" autofocus></label>
      <label class="field"><span>Service</span><select name="service_id" data-change="f">
        <option value="">Any service</option>
        ${services().map((sv) => html`<option value="${sv.id}"${raw(sv.id === d.service_id ? ' selected' : '')}>${sv.name}</option>`)}
      </select></label>
      <div class="grid2">
        <label class="field"><span>Price ($)</span><input name="price" inputmode="decimal" value="${d.price}" placeholder="0" data-in="f"></label>
        <label class="field"><span>Charged</span><select name="unit" data-change="f">
          ${Object.entries(UNITS).map(([k, v]) => html`<option value="${k}"${raw(k === d.unit ? ' selected' : '')}>${v.per}</option>`)}
        </select></label>
      </div>
      <label class="field"><span>Minimum charge ($, optional)</span><input name="min" inputmode="decimal" value="${d.min}" placeholder="None" data-in="f"></label>
      <label class="field"><span>Note (optional)</span><input name="notes" value="${d.notes}" maxlength="300" placeholder="Measured at chest height" data-in="f"></label>
      ${d.unit !== 'each' ? html`<div class="price-example" aria-live="polite">
        <label class="inline">Example: <input type="number" inputmode="decimal" min="0" step="any" value="${d.example}" data-in="example" aria-label="${u.qty}"> ${u.short}</label>
        <span>→ <b>${money(Math.round(line.q * line.p))}</b>${line.d.endsWith('(minimum charge)') ? ' (minimum)' : ''}</span>
      </div>` : ''}
    </form>`;
  };
  s.foot = () => html`${p ? html`<button class="btn ghost danger" type="button" data-act="delete">${ic('trash', 18)}<span>Delete</span></button>` : ''}
    <button class="btn" type="button" data-act="close-sheet">Cancel</button>
    <button class="btn primary" type="button" data-act="save">Save</button>`;
  s.input = {
    f: (el) => { d[el.name] = el.value; s.update(); },
    example: (el) => { d.example = el.value; s.update(); },
  };
  s.change = { f: (el) => { d[el.name] = el.value; s.update(); } };
  s.on = {
    save: (el) => busy(el, async () => {
      if (!d.name.trim()) throw new Error('Give the price a name.');
      const fields = (x) => ({ name: x.name.trim(), unit: x.unit, price: toCents(x.price), min: toCents(x.min), service_id: x.service_id || null, notes: x.notes.trim() });
      if (p) {
        const edit = changes(fields(opened), fields(d), p);
        if (Object.keys(edit.set).length && !await saveEdits({ t: 'prices', id, ...edit })) return;
      } else await save({ t: 'prices', id: newId, new: true, set: { ...fields(d), sort: prices().length } });
      closeSheet();
      toast('Price saved.');
    }),
    delete: async (el) => {
      if (!(await confirmBox(`Delete ${p.name}?`, { yes: 'Delete', danger: true, detail: 'Jobs already priced with it keep their lines. ' + COMES_BACK }))) return;
      await busy(el, async () => {
        await save({ t: 'prices', id, del: true });
        closeSheet();
      });
    },
  };
  return s;
}

// ---- picking from the list while pricing a job ----
// `pick` lives on the job sheet: { open, id, q }. Returns the picker's HTML.
export function pricePicker(pick, serviceId) {
  const list = prices();
  if (!list.length) return '';
  if (!pick.open) return html`<button type="button" class="btn sm" data-act="price-open">${ic('tag', 16)}<span>From price list</span></button>`;
  // This job's service first, then the rest.
  const mine = list.filter((p) => p.service_id && p.service_id === serviceId);
  const rest = list.filter((p) => !mine.includes(p));
  const sel = db.prices.get(pick.id) || mine[0] || list[0];
  const u = unit(sel);
  const line = priceItem(sel, pick.q);
  const opt = (p) => html`<option value="${p.id}"${raw(p.id === sel.id ? ' selected' : '')}>${p.name} · ${priceText(p)}</option>`;
  return html`<div class="price-pick" role="group" aria-label="Add from price list">
    <label class="field"><span>Price list</span><select data-change="price-pick">
      ${mine.length ? html`<optgroup label="${db.services.get(serviceId)?.name || 'This service'}">${mine.map(opt)}</optgroup><optgroup label="Everything else">${rest.map(opt)}</optgroup>` : list.map(opt)}
    </select></label>
    <div class="price-pick-row">
      <label class="field"><span>${u.qty}</span><input id="price-qty" type="number" inputmode="decimal" min="0" step="any" value="${pick.q}" data-in="price-qty"></label>
      <span class="price-pick-sum">${sel.price || sel.min ? html`<b>${money(Math.round(line.q * line.p))}</b><small>${line.d.endsWith('(minimum charge)') ? 'minimum charge' : priceText(sel)}</small>` : html`<small>No price set yet</small>`}</span>
    </div>
    <div class="row-end">
      <button type="button" class="btn" data-act="price-close">Cancel</button>
      <button type="button" class="btn primary" data-act="price-add" data-id="${sel.id}">${ic('plus', 16)}<span>Add line</span></button>
    </div>
  </div>`;
}
