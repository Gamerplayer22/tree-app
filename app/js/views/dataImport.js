// Import screen: moves a full backup (.json) from the company's old app into Tree App.
// The file reading and conversion live in importer.js; this file is the screen and its steps.
import { html, raw } from '../util.js';
import { api } from '../api.js';
import { services, changed, resync, me } from '../store.js';
import { ic, toast, busy, secIcon } from '../ui.js';

const imp = { file: null, plan: null, people: [], copyCompany: true, running: '', done: null, error: '' };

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

export const importActs = {
  'run-import': (el) => busy(el, () => runImport()),
  'reset-import': () => {
    Object.assign(imp, { file: null, plan: null, people: [], running: '', done: null, error: '' });
    changed();
  },
};

export const importChanges = {
  'import-file': (el) => readImport(el.files?.[0]),
  'import-role': (el) => {
    const person = imp.people.find((x) => x.id === el.dataset.id);
    if (person) person.choice = el.value;
  },
  'copy-company': (el) => {
    imp.copyCompany = el.checked;
  },
};

export function importPanel() {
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
            ${[['me', 'This is me'], ['owner', 'Owner'], ['supervisor', 'Supervisor'], ['lead', 'Crew lead'], ['crew', 'Crew'], ['skip', 'Don’t import']].map(([v, l]) => html`<option value="${v}"${raw(v === x.choice ? ' selected' : '')}>${l}</option>`)}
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
    <header class="panel-head"><h2>${secIcon('upload', 'violet')}Move data from your old app</h2></header>
    ${done ? html`<div class="import-done">
        <p><b>Done.</b> Here’s what came over:</p>
        <ul class="plan-list">${Object.entries(done.result).map(([k, v]) => html`<li><b>${v.imported}</b> ${k}${v.skipped ? html` <span class="muted">(${v.skipped} skipped)</span>` : ''}</li>`)}</ul>
        ${Object.keys(done.skipped).length ? html`<p class="muted small">Left out: ${Object.entries(done.skipped).map(([k, v]) => `${v} ${k}`).join(', ')}.</p>` : ''}
        ${done.needPass ? html`<p>Next: give your team passwords in <a href="#/settings/team">Team and crews</a>.</p>` : ''}
        <div class="row-end"><button class="btn" type="button" data-act="reset-import">Import another file</button></div>
      </div>`
      : html`<ol class="steps-list">
        <li>In your old app, open <b>Settings</b> and choose <b>Download full backup (.json)</b>.</li>
        <li>Choose that file here. You’ll see what will come over before anything changes.</li>
      </ol>
      ${p ? '' : html`<label class="btn file-btn">${ic('upload', 18)}<span>Choose the backup file</span><input type="file" accept=".json,application/json" data-change="import-file"></label>`}
      ${imp.error && !p ? html`<p class="form-error" role="alert">${imp.error}</p>` : ''}
      ${preview}`}
  </section>`;
}
