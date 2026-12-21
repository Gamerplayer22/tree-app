// Settings → Import and backup (owner): restoring a backup, and bringing back deleted records.
// The server decides what is allowed and does each restore in one step (src/recover.js).
import { html, raw, uid, plural, fmtDate, fmtHours, iso, money2 } from '../util.js';
import { api } from '../api.js';
import { state, changed, resync, sync } from '../store.js';
import { ic, toast, busy, secIcon, confirmBox } from '../ui.js';

const KIND = {
  clients: 'Client', places: 'Address', jobs: 'Job', invoices: 'Invoice', photos: 'Photo', times: 'Shift',
  expenses: 'Expense', prices: 'Price', crews: 'Crew', services: 'Service', users: 'Employee',
};
const moment = (when) => {
  const d = new Date(when);
  return Number.isNaN(d.getTime()) ? 'an unknown date' : d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};

// ---- restoring a backup ----
const blank = () => ({ file: null, opened: null, check: null, id: '', word: '', running: '', error: '' });
let r = blank();

async function check(again = '') {
  const mine = r; // if another file is chosen meanwhile, what this one finds is dropped with it
  Object.assign(mine, { check: null, word: '', error: '', running: 'Checking the backup…' });
  changed();
  try {
    const { openBackup } = await import('../restoreFile.js');
    mine.opened = await openBackup(mine.file);
    const res = await api.post('restore-check', { file: mine.opened.records });
    // Make sure every photo that has to go back is really in the file, before offering anything.
    for (const [i, id] of (res.missingPhotos || []).entries()) {
      mine.running = `Checking photo ${i + 1} of ${res.missingPhotos.length}…`;
      if (i % 10 === 0) changed();
      const { f } = await mine.opened.photo(id);
      if (f.length !== mine.opened.records.data.photos.find((p) => p.id === id).size) throw new Error('A photo in this backup is damaged. Try another copy. Nothing was changed.');
    }
    mine.check = res;
    mine.id = uid(16); // the same id on every try, so a repeated request can't restore twice
    mine.error = again;
  } catch (err) {
    mine.error = err.message;
  }
  mine.running = '';
  changed();
}

async function restore() {
  if (r.word.trim().toUpperCase() !== 'RESTORE') {
    r.error = 'Type RESTORE in the box first.';
    changed();
    document.getElementById('restore-word')?.focus();
    return;
  }
  r.error = '';
  const { missingPhotos, rev } = r.check;
  let step = 'photos';
  try {
    for (const [i, id] of missingPhotos.entries()) {
      r.running = `Putting back photo ${i + 1} of ${missingPhotos.length}. Nothing else has changed yet.`;
      changed();
      const { f, t } = await r.opened.photo(id);
      const form = new FormData();
      form.set('id', id);
      form.set('f', new Blob([f]));
      form.set('t', new Blob([t]));
      await api.post('restore-photo', form);
    }
    step = 'records';
    r.running = 'Restoring. Keep this open for a moment…';
    changed();
    const send = () => api.post('restore', { file: r.opened.records, id: r.id, rev, confirm: 'RESTORE' });
    // If the answer gets lost, asking again only finds out how it went.
    await send().catch((err) => { if (err.status) throw err; return send(); });
  } catch (err) {
    r.running = '';
    if (err.status === 409) return check(`${err.message} Here is the new comparison.`);
    r.error = err.status ? err.message
      : step === 'photos' ? `${err.message} None of your records have changed. Try again to go on from here.`
        : 'The connection dropped, so it isn’t clear whether the restore finished. Connect and press Restore again: it can’t happen twice.';
    return changed();
  }
  r = blank();
  await resync();
  changed();
  toast('Backup restored. Everyone now sees this data.', { ms: 6000 });
}

// ---- deleted records and the latest restore ----
const bin = { list: null, more: false, restore: null, rev: null, error: '' };
async function load() {
  bin.rev = state.rev;
  try {
    const res = await api.get('recoverable');
    Object.assign(bin, { list: res.deleted, more: res.more, restore: res.restore, error: '' });
  } catch (err) {
    bin.error = err.message;
  }
  changed();
}

export const recoverChanges = {
  'restore-file': (el) => {
    const file = el.files?.[0];
    if (!file) return undefined;
    r = blank();
    r.file = file;
    return check();
  },
};
export const recoverInputs = { 'restore-word': (el) => { r.word = el.value; } };
export const recoverActs = {
  'restore-cancel': () => { r = blank(); changed(); },
  'restore-go': (el) => busy(el, restore),
  'restore-undo': async (el) => {
    const { id, source } = bin.restore;
    if (!await confirmBox(source === 'undo' ? 'Put the restored data back?' : 'Undo this restore?', {
      yes: source === 'undo' ? 'Put it back' : 'Undo restore', danger: true,
      detail: 'Everything goes back to how it was just before. What was added or changed since then is set aside, and you can switch back again.',
    })) return undefined;
    return busy(el, async () => {
      await api.post('restore-undo', { id: uid(16), restore: id });
      await resync();
      toast('Done. Everyone now sees the earlier data.', { ms: 6000 });
    });
  },
  'bring-back': (el) => busy(el, async () => {
    const { t, id } = el.dataset;
    await api.post('bring-back', { t, id });
    await sync();
    await load();
    document.getElementById('deleted-title')?.focus();
    toast(t === 'users' ? 'They’re back, but can’t sign in yet. Turn that on in Team and crews.' : 'It’s back.');
  }),
  'deleted-retry': (el) => busy(el, load),
};

function review() {
  const c = r.check;
  if (!c.ok) {
    return html`<div class="import-plan" role="alert">
      <p><b>This backup can’t be restored.</b> ${plural(c.problemCount, 'record')} in it ${c.problemCount === 1 ? 'has a problem' : 'have problems'}. Nothing was changed.</p>
      <ul class="plan-list">${c.problems.map((x) => html`<li>${x}</li>`)}</ul>
      <div class="row-end"><button class="btn" type="button" data-act="restore-cancel">Choose another file</button></div>
    </div>`;
  }
  const aside = c.tables.reduce((n, t) => n + t.removed, 0);
  return html`<div class="import-plan">
    <p>This backup was saved <b>${moment(c.exported)}</b>. Restoring makes the app match it: anything changed since then goes back to how it was${aside ? html`, and <b>${plural(aside, 'record')}</b> added since then ${aside === 1 ? 'is' : 'are'} set aside` : ''}.</p>
    <table class="table restore-table"><thead><tr><th scope="col">Records</th><th scope="col">Now</th><th scope="col">Backup</th><th scope="col">Set aside</th></tr></thead>
      <tbody>${c.tables.filter((t) => t.now || t.backup).map((t) => html`<tr><th scope="row">${t.label}</th><td>${t.now}</td><td>${t.backup}</td><td>${t.removed || '–'}</td></tr>`)}</tbody></table>
    <ul class="plan-list">
      <li>Accounts, roles and passwords stay as they are now.${c.people.added.length ? html` Not in the app, so added without access: ${c.people.added.join(', ')}.` : ''}</li>
      ${c.missingPhotos.length ? html`<li>${plural(c.missingPhotos.length, 'photo')} will be put back from the file first.</li>` : ''}
      <li>The app keeps a copy of today’s records, so you can undo this.</li>
      <li>Everyone sees the change right away. Ask them to finish what they’re typing first.</li>
    </ul>
    <div class="backup-actions"><button type="button" class="btn" data-act="backup">${ic('download', 18)}<span>Save a backup of today first</span></button></div>
    <label class="field"><span>Type RESTORE to confirm</span><input id="restore-word" data-in="restore-word" value="${r.word}" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="20" aria-describedby="restore-error"></label>
    <div class="row-end">
      <button class="btn" type="button" data-act="restore-cancel"${raw(r.running ? ' disabled' : '')}>Cancel</button>
      <button class="btn danger-fill" type="button" data-act="restore-go"${raw(r.running ? ' disabled' : '')}>Restore this backup</button>
    </div>
  </div>`;
}

const detail = (d) => [
  d.t === 'times' ? `${fmtDate(iso(new Date(d.start)))}${d.end ? `, ${fmtHours(d.end - d.start)}` : ''}` : d.client,
  d.date && fmtDate(d.date), d.created && fmtDate(iso(new Date(d.created))), d.total != null && money2(d.total), d.jobs && `with ${plural(d.jobs, 'job')}`,
].filter(Boolean).join(' · ');
const title = (d) => (d.t === 'times' ? d.client : String(d.name || '').trim()) || KIND[d.t];

export function recoverPanels() {
  if (bin.rev !== state.rev) load();
  const last = bin.restore;
  return html`<section class="panel narrow">
    <header class="panel-head"><h2>${secIcon('undo', 'blue')}Restore a backup</h2></header>
    ${last ? html`<div class="restore-last"><p>${last.source === 'undo' ? html`The restore was undone ${moment(last.created)}` : html`Backup from ${moment(last.exported)} restored ${moment(last.created)}`}${last.by ? ` by ${last.by}` : ''}.</p>
      <button type="button" class="btn" data-act="restore-undo">${ic('undo', 18)}<span>${last.source === 'undo' ? 'Put the restored data back' : 'Undo this restore'}</span></button></div>` : ''}
    <p class="muted">Makes the app match a backup you saved. You’ll see what would change before anything does.</p>
    ${r.check || r.running ? '' : html`<label class="btn file-btn">${ic('upload', 18)}<span>Choose a backup to restore</span><input type="file" accept=".zip,.json,application/zip,application/json" data-change="restore-file"></label>`}
    ${r.check ? review() : ''}
    <p class="progress" role="status">${r.running}</p>
    <p class="form-error" id="restore-error" role="alert">${r.error}</p>
  </section>
  <section class="panel narrow">
    <header class="panel-head"><h2 id="deleted-title" tabindex="-1">${secIcon('trash', 'gray')}Deleted records</h2></header>
    <p class="muted">Deleted something by mistake? Bring it back here. A client comes back with the addresses, jobs and photos that went with it.</p>
    ${bin.error ? html`<p class="form-error" role="alert">${bin.error}</p><button type="button" class="btn" data-act="deleted-retry">Try again</button>`
    : !bin.list ? html`<p class="muted" role="status">Loading…</p>`
      : bin.list.length ? html`<ul class="deleted-list">${bin.list.map((d) => html`<li><div><b>${title(d)}</b><span class="muted small">${KIND[d.t]}${detail(d) ? ` · ${detail(d)}` : ''}</span></div>
          <button type="button" class="btn" data-act="bring-back" data-t="${d.t}" data-id="${d.id}" aria-label="Bring back ${KIND[d.t].toLowerCase()} ${title(d)}">Bring back</button></li>`)}</ul>
          ${bin.more ? html`<p class="muted small">Showing the 100 deleted most recently.</p>` : ''}`
        : html`<p class="muted">Nothing deleted.</p>`}
  </section>`;
}
