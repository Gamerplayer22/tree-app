// Invoices and estimates: create, edit, take payment, and print (or save as PDF).
import { changes, saveEdits, update } from '../edits.js';
import {
  docNo,
  html, raw, uid, iso, today, addDays, fmtDate, money2, totals, toCents, centsInput, toQty, placeFull,
} from '../util.js';
import { db, state, save, sync, placeOfJob, firstPlace, invoiceBalance, invoicesOfJob, photosOf, userName } from '../store.js';
import { openSheet, closeSheet, busy, toast, confirmBox, COMES_BACK, ic, empty, snap, confirmDiscard, focusIn, askWhy, secIcon } from '../ui.js';
import { payState, payLabel } from './job.js';
import { taxChoice } from './tax.js';

const METHODS = ['Cash', 'Check', 'Card', 'Bank transfer', 'Other'];

const making = new Map(); // job id → id of the invoice being made, kept until it's surely saved
const currentInvoices = (jobId) => invoicesOfJob(jobId).filter(i => i.status !== 'void');

export async function createInvoice(job) {
  if (!job) return;
  const known = currentInvoices(job.id).length;
  // Get the latest first: someone else, or a try whose answer got lost, may have made it already.
  await sync();
  const prior = currentInvoices(job.id);
  const openMade = () => {
    making.delete(job.id);
    toast('This job’s invoice was already made. Here it is.');
    openInvoice(currentInvoices(job.id)[0].id);
  };
  if (!known && prior.length) return openMade();
  job = db.jobs.get(job.id) || job;
  if (prior.length && !(await confirmBox('This job already has an invoice.', {
    detail: 'Review previous invoices and deposits. Enter only the remaining billable work on the new invoice.',
    yes: 'Start blank invoice'
  }))) return;
  const items = prior.length ? [] : job.items || [];
  const id = making.get(job.id) || uid();
  making.set(job.id, id);
  const days = Number(state.settings.due_days);
  try {
    await save({
      t: 'invoices', id, new: true, first: !prior.length,
      set: {
        job_id: job.id, client_id: job.client_id, items, tax: job.tax ?? (Number(state.settings.tax) || 0),
        issued: today(), due: days ? addDays(today(), days) : null, status: 'unpaid',
      },
    });
  } catch (err) {
    if (err.status !== 409) throw err;
    making.delete(job.id);
    await sync();
    if (!prior.length && currentInvoices(job.id).length) return openMade();
    throw err;
  }
  making.delete(job.id);
  toast(items.length ? 'Invoice created.' : 'Invoice created. Add what the work cost.');
  openInvoice(id, !items.length);
}

export function openInvoice(id, edit = false) {
  openSheet(invoiceSheet(id, edit));
}

// Changing a paid invoice takes a warning and a written reason, which is kept with it.
const askPaidEdit = (i) => askWhy(`Change paid invoice ${docNo(i.no)}?`, {
  yes: 'Change anyway', no: 'Leave it',
  detail: `It was marked paid${i.paid ? ` on ${fmtDate(i.paid)}` : ''} for ${money2(i.total)}. If the total changes, it will still show as paid in full. Your name and reason are kept with the invoice, and never printed.`,
  label: 'Why are you changing it?', placeholder: 'Wrong price typed in, client agreed to…',
});

const CHANGED = { items: 'lines', tax: 'tax', issued: 'invoice date', due: 'due date', notes: 'note', client_id: 'client', job_id: 'job' };
const editLog = (i) => ((i.edits || []).length ? html`<section class="paid-edits">
    <h3>${secIcon('edit', 'amber')}Changed after payment</h3>
    <ul>${[...i.edits].reverse().map((e) => html`<li><b>${e.why}</b>
      <span class="muted">${userName(e.by)} · ${fmtDate(iso(new Date(e.at)))} · ${(e.what || []).map((k) => CHANGED[k] || k).join(', ')}${e.from !== e.to ? ` · ${money2(e.from)} → ${money2(e.to)}` : ''}</span></li>`)}</ul>
    <p class="muted small">Only the office sees this. It isn’t printed.</p>
  </section>` : '');

function invoiceSheet(id, startEditing) {
  const s = { wide: true, editing: startEditing, paying: false, d: null, pay: { how: 'Check', date: today() } };
  const inv = () => db.invoices.get(id);
  const startEdit = () => {
    const i = inv();
    s.d = { items: i.items.map((it) => ({ ...it })), tax: i.tax, issued: i.issued, due: i.due || '', notes: i.notes || '' };
    s.start = snap(s.d);
    s.base = structuredClone(s.d);
    s.editing = true;
  };
  if (startEditing) startEdit();
  s.dirty = () => (s.editing ? snap(s.d) !== s.start : s.paying && snap(s.pay) !== s.start);

  s.title = () => (inv() ? `Invoice ${docNo(inv().no)}` : 'Invoice');
  s.headExtra = () => (inv() ? html`<span class="pay pay-${payState(inv())}">${payLabel(inv())}</span>` : '');
  s.render = () => {
    const i = inv();
    if (!i) return empty('This invoice was removed.');
    if (s.editing) return editForm(s);
    return html`${s.paying ? payForm(s, i) : ''}<div class="paper">${doc('invoice', i)}</div>${editLog(i)}`;
  };
  s.foot = () => {
    const i = inv();
    if (!i) return '';
    if (s.editing) return html`<button class="btn" type="button" data-act="cancel">Cancel</button><button class="btn primary" type="button" data-act="save">Save invoice</button>`;
    if (s.paying) return '';
    return html`<button class="btn ghost danger" type="button" data-act="delete">${ic('trash', 18)}<span>Delete</span></button>
      <button class="btn" type="button" data-act="edit">${ic('edit', 18)}<span>Edit</span></button>
      ${i.status === 'void' || i.ledger_paid ? '' : i.status === 'paid' ? html`<button class="btn" type="button" data-act="unpay">${ic('undo', 18)}<span>Mark unpaid</span></button>` : html`<button class="btn" type="button" data-act="pay">${ic('cash', 18)}<span>Mark paid</span></button>`}
      <button class="btn primary" type="button" data-act="print">${ic('print', 18)}<span>Print</span></button>`;
  };
  s.on = {
    print: () => printDoc('invoice', id),
    edit: async () => {
      s.why = '';
      if (inv().status === 'paid') {
        s.why = await askPaidEdit(inv());
        if (!s.why) return;
      }
      startEdit();
      s.update();
    },
    cancel: async () => {
      if (!(await confirmDiscard())) return;
      s.editing = false;
      s.update();
      focusIn('.sheet-foot [data-act=edit]');
    },
    'add-item': () => {
      s.d.items.push({ d: '', q: 1, p: 0 });
      s.update();
      requestAnimationFrame(() => document.getElementById(`inv-d-${s.d.items.length - 1}`)?.focus());
    },
    'remove-item': (el) => {
      const i = Number(el.dataset.i);
      s.d.items.splice(i, 1);
      s.update();
      const left = s.d.items.length;
      focusIn(left ? `[data-act=remove-item][data-i="${Math.min(i, left - 1)}"]` : '[data-act=add-item]');
    },
    'tax-pick': (el) => {
      s.d.tax = Number(el.dataset.v);
      s.update();
    },
    save: (el) => busy(el, async () => {
      const d = s.d;
      const fields = (x) => ({ items: x.items.filter((it) => it.d.trim() || it.p), tax: Number(x.tax) || 0, issued: x.issued || today(), due: x.due || null, notes: x.notes });
      const edit = changes(fields(s.base), fields(d));
      const send = () => (Object.keys(edit.set).length ? saveEdits({ t: 'invoices', id, reason: s.why, ...edit }) : true);
      try {
        if (!await send()) return;
      } catch (err) {
        // Someone marked it paid while it was being edited: ask now, and keep the edits.
        if (err.status !== 409 || s.why) throw err;
        await sync();
        if (inv()?.status !== 'paid') throw err;
        s.why = await askPaidEdit(inv());
        if (!s.why) return;
        if (!await send()) return;
      }
      s.editing = false;
      toast('Invoice saved.');
    }),
    pay: () => {
      s.start = snap(s.pay);
      s.paying = true;
      s.update();
      focusIn('[name=how]');
    },
    'pay-cancel': () => {
      s.paying = false;
      s.update();
      focusIn('.sheet-foot [data-act=pay]');
    },
    'pay-save': (el) => busy(el, async () => {
      if (s.pay.date > today()) return toast('Choose today or an earlier payment date.');
      if (!await update('invoices', id, { status: 'paid', paid: s.pay.date || today(), paid_how: s.pay.how })) return;
      s.paying = false;
      toast('Marked paid.');
    }),
    unpay: (el) => busy(el, async () => {
      if (await update('invoices', id, { status: 'unpaid', paid: null, paid_how: '' })) toast('Marked unpaid.');
    }),
    delete: async (el) => {
      if (!(await confirmBox(`Delete invoice ${docNo(inv().no)}?`, { yes: 'Delete', danger: true, detail: 'The job stays. You can make a new invoice from it. ' + COMES_BACK }))) return;
      await busy(el, async () => {
        await save({ t: 'invoices', id, del: true });
        closeSheet();
        toast('Invoice deleted.');
      });
    },
  };
  s.input = {
    f: (el) => {
      s.d[el.name] = el.value;
      if (el.name === 'tax') s.update();
    },
    item: (el) => {
      const it = s.d.items[Number(el.dataset.i)];
      const k = el.dataset.k;
      it[k] = k === 'p' ? toCents(el.value) : k === 'q' ? toQty(el.value) : el.value;
      s.update();
    },
    pay: (el) => {
      s.pay[el.name] = el.value;
    },
  };
  return s;
}

function payForm(s, i) {
  return html`<div class="pay-box">
    <p><b>Record a payment of ${money2(invoiceBalance(i))}</b></p>
    <div class="grid2">
      <label class="field"><span>Payment method</span><select name="how" data-in="pay">${METHODS.map((m) => html`<option${raw(m === s.pay.how ? ' selected' : '')}>${m}</option>`)}</select></label>
      <label class="field"><span>Paid on</span><input type="date" name="date" max="${today()}" value="${s.pay.date}" data-in="pay"></label>
    </div>
    <div class="row-end"><button class="btn" type="button" data-act="pay-cancel">Cancel</button><button class="btn primary" type="button" data-act="pay-save">Mark paid</button></div>
  </div>`;
}

function editForm(s) {
  const d = s.d;
  const t = totals(d.items, d.tax);
  return html`<form class="form" data-form="noop" autocomplete="off">
    ${s.why ? html`<p class="banner">This invoice is paid. Kept with your change: “${s.why}”</p>` : ''}
    <div class="grid2">
      <label class="field"><span>Invoice date</span><input type="date" name="issued" value="${d.issued}" data-in="f"></label>
      <label class="field"><span>Due</span><input type="date" name="due" value="${d.due}" data-in="f"></label>
    </div>
    <fieldset class="field"><legend>Work</legend>
      ${d.items.length ? html`<div class="item-rows">
        <div class="item-head" aria-hidden="true"><span>Description</span><span>Qty</span><span>Price</span><span></span></div>
        ${d.items.map((it, i) => html`<div class="item-row">
          <label class="item-field"><span>Description</span><input id="inv-d-${i}" aria-label="Description, line ${i + 1}" value="${it.d}" data-in="item" data-i="${i}" data-k="d" maxlength="300"></label>
          <label class="item-field"><span>Quantity</span><input aria-label="Quantity, line ${i + 1}" type="number" inputmode="decimal" step="any" min="0" value="${it.q}" data-in="item" data-i="${i}" data-k="q"></label>
          <label class="item-field"><span>Price each ($)</span><input aria-label="Price each in dollars, line ${i + 1}" inputmode="decimal" value="${centsInput(it.p)}" placeholder="0" data-in="item" data-i="${i}" data-k="p"></label>
          <button type="button" class="icon-btn" data-act="remove-item" data-i="${i}" aria-label="Remove line ${i + 1}">${ic('x', 18)}</button>
        </div>`)}
      </div>` : ''}
      <button type="button" class="btn sm" data-act="add-item">${ic('plus', 16)}<span>Add a line</span></button>
      ${taxChoice(d.tax)}
      <div class="sum-row">
        <label class="inline">Tax % <input name="tax" type="number" inputmode="decimal" step="any" min="0" max="30" value="${d.tax}" data-in="f"></label>
        <span>Total <b>${money2(t.total)}</b></span>
      </div>
    </fieldset>
    <label class="field"><span>Note on this invoice</span><textarea name="notes" rows="2" maxlength="2000" data-in="f">${d.notes}</textarea></label>
  </form>`;
}

// ---- the printed page (also shown as the preview) ----
// `o` lets Settings → Invoice editor preview unsaved wording with a sample client.
export function doc(kind, rec, o = {}) {
  const st = o.st || state.settings;
  const client = o.client || db.clients.get(rec.client_id);
  const job = 'job' in o ? o.job : kind === 'estimate' ? rec : db.jobs.get(rec.job_id);
  const place = o.place || (job ? placeOfJob(job) : firstPlace(rec.client_id));
  const thanks = st.invoice_note ?? 'Thank you for your business.';
  const t = totals(rec.items || [], rec.tax);
  const est = kind === 'estimate';
  const date = est ? rec.est_sent || today() : rec.issued;
  return html`<article class="doc">
    <header class="doc-head">
      <div class="doc-from">
        ${st.logo ? html`<img class="doc-logo" src="${st.logo}" alt="">` : ''}
        <b>${st.company || ''}</b>
        ${st.address ? html`<span>${st.address}</span>` : ''}
        <span>${[st.phone, st.email].filter(Boolean).join(' · ')}</span>
        ${st.website ? html`<span>${st.website}</span>` : ''}
        ${st.license ? html`<span class="doc-license">${st.license}</span>` : ''}
      </div>
      <div class="doc-title">
        <h1 role="heading" aria-level="2">${est ? 'Estimate' : 'Invoice'}</h1>
        <dl>
          <dt>Number</dt><dd>${docNo(rec.no)}</dd>
          <dt>Date</dt><dd>${fmtDate(date)}</dd>
          ${est ? html`<dt>Good until</dt><dd>${fmtDate(addDays(date, Number(st.estimate_days) || 30))}</dd>` : rec.due ? html`<dt>Due</dt><dd>${fmtDate(rec.due)}</dd>` : ''}
        </dl>
      </div>
    </header>
    <section class="doc-to">
      <h2>${est ? 'For' : 'Bill to'}</h2>
      <b>${client?.name || ''}</b>
      ${place ? html`<span>${placeFull(place)}</span>` : ''}
      <span>${[client?.phone, client?.email].filter(Boolean).join(' · ')}</span>
      ${job?.title ? html`<p class="doc-job">${job.title}</p>` : ''}
    </section>
    <table class="doc-items">
      <thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Amount</th></tr></thead>
      <tbody>${(rec.items || []).length ? rec.items.map((it) => html`<tr><td>${it.d}</td><td class="num">${it.q}</td><td class="num">${money2(it.p)}</td><td class="num">${money2(Math.round(it.q * it.p))}</td></tr>`)
        : html`<tr><td colspan="4" class="muted">No lines yet.</td></tr>`}</tbody>
      <tfoot>
        ${rec.tax ? html`<tr><td colspan="3">Subtotal</td><td class="num">${money2(t.sub)}</td></tr><tr><td colspan="3">Tax (${rec.tax}%)</td><td class="num">${money2(t.tax)}</td></tr>` : ''}
        <tr class="total"><td colspan="3">Total</td><td class="num">${money2(t.total)}</td></tr>
        ${!est && rec.status === 'unpaid' && invoiceBalance(rec) < t.total && rec.issued <= today() ? html`
          <tr><td colspan="3">Payments and credits</td><td class="num">${money2(t.total - invoiceBalance(rec))}</td></tr>
          <tr class="total"><td colspan="3">Balance due</td><td class="num">${money2(invoiceBalance(rec))}</td></tr>` : ''}
        ${!est && rec.status === 'paid' ? html`<tr class="paid"><td colspan="3">Paid ${fmtDate(rec.paid)}${rec.paid_how ? ` · ${rec.paid_how}` : ''}</td><td class="num">${money2(t.total)}</td></tr>` : ''}
      </tfoot>
    </table>
    ${rec.notes && !est ? html`<p class="doc-note">${rec.notes}</p>` : ''}
    ${est && job && photosOf(job.id).length ? html`<section class="doc-photos">
      <h2>Photos</h2>
      <div class="doc-photo-grid">${photosOf(job.id).slice(0, 6).map((ph) => html`<figure><img src="/api/photo/${ph.id}/f?v=2" alt="">${ph.note ? html`<figcaption>${ph.note}</figcaption>` : ''}</figure>`)}</div>
    </section>` : ''}
    <footer class="doc-foot">
      ${est && st.estimate_note ? html`<p class="doc-msg">${st.estimate_note}</p>` : ''}
      ${est ? html`<div class="sign"><span>Approved by</span><span>Date</span></div>` : st.pay_note ? html`<p><b>How to pay:</b> ${st.pay_note}</p>` : ''}
      ${st.terms ? html`<p class="muted">${st.terms}</p>` : ''}
      ${!est && thanks ? html`<p class="thanks doc-msg">${thanks}</p>` : ''}
    </footer>
  </article>`;
}

export function printDoc(kind, id) {
  const rec = kind === 'estimate' ? db.jobs.get(id) : db.invoices.get(id);
  if (!rec) return;
  const host = document.getElementById('print');
  host.innerHTML = String(doc(kind, rec));
  const title = document.title;
  document.title = `${kind === 'estimate' ? 'Estimate' : 'Invoice'} ${rec.no} - ${db.clients.get(rec.client_id)?.name || ''}`;
  const done = () => {
    host.innerHTML = '';
    document.title = title;
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  // Wait for estimate photos to load (at most 4 seconds) so they make it onto the page.
  const pics = [...host.querySelectorAll('img')].filter((im) => !im.complete);
  const loaded = Promise.all(pics.map((im) => new Promise((r) => { im.onload = im.onerror = r; })));
  Promise.race([loaded, new Promise((r) => setTimeout(r, 4000))]).then(() => requestAnimationFrame(() => window.print()));
}
