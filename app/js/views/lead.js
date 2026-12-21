// New lead: someone wants work done. One short form for the office and for crew leads in the field.
// Saves the client (or reuses one with the same phone), their address and a job at the Lead stage;
// the office writes the estimate from there.
import { html, uid } from '../util.js';
import { db, save, services } from '../store.js';
import { openSheet, closeSheet, busy, toast, ic } from '../ui.js';
import { geocode } from '../geo.js';

const digits = (v) => String(v || '').replace(/\D/g, '').slice(-10);

// The town most clients live in, to prefill city and state.
function usualTown() {
  const count = new Map();
  for (const p of db.places.values()) {
    if (!p.city) continue;
    const key = `${p.city}|${p.state || ''}`;
    count.set(key, (count.get(key) || 0) + 1);
  }
  const [best] = [...count.entries()].sort((a, b) => b[1] - a[1]);
  const [city = '', state = ''] = best ? best[0].split('|') : [];
  return { city, state };
}

export function newLead() {
  const town = usualTown();
  const s = { title: () => 'New lead' };
  s.render = () => html`<form class="form lead-form" id="lead-form" data-form="lead" novalidate>
    <p class="muted">Someone wants work done. Save who they are and what they need; the office writes the estimate.</p>
    <label class="field"><span>Name</span><input name="name" autocomplete="off" required maxlength="200" placeholder="Jane Smith"></label>
    <label class="field"><span>Phone</span><input name="phone" type="tel" inputmode="tel" autocomplete="off" maxlength="40" placeholder="(605) 555-0100"></label>
    <label class="field"><span>Address</span><input name="address" autocomplete="off" maxlength="200" placeholder="123 Main St"></label>
    <div class="grid2">
      <label class="field"><span>City</span><input name="city" value="${town.city}" maxlength="80"></label>
      <label class="field"><span>State</span><input name="state" value="${town.state}" maxlength="40"></label>
    </div>
    <label class="field"><span>Service</span><select name="service">
      <option value="">Not sure yet</option>
      ${services().map((sv) => html`<option value="${sv.id}">${sv.name}</option>`)}
    </select></label>
    <label class="field"><span>What do they need?</span><textarea name="what" rows="3" maxlength="4000" placeholder="Big maple over the garage, wants it trimmed before spring"></textarea></label>
    <p class="form-error" role="alert"></p>
  </form>`;
  s.foot = () => html`<button class="btn" type="button" data-act="close-sheet">Cancel</button>
    <button class="btn primary" type="submit" form="lead-form">${ic('check', 18)}<span>Save lead</span></button>`;
  s.forms = {
    lead: (form) => busy(form.querySelector('[type=submit]') || form, async () => {
      const f = Object.fromEntries(new FormData(form));
      const err = form.querySelector('.form-error');
      const name = String(f.name || '').trim();
      if (!name) {
        err.textContent = 'Add the person’s name.';
        form.elements.name.focus();
        return;
      }
      const phone = String(f.phone || '').trim();
      const what = String(f.what || '').trim();
      const known = digits(phone).length >= 7 ? [...db.clients.values()].find((c) => digits(c.phone) === digits(phone)) : null;
      const ops = [];
      const clientId = known?.id || uid();
      if (!known) ops.push({ t: 'clients', id: clientId, new: true, set: { name, phone } });
      let placeId = '';
      const address = String(f.address || '').trim();
      if (address) {
        placeId = uid();
        const set = { client_id: clientId, address, city: String(f.city || '').trim(), state: String(f.state || '').trim() };
        const hit = await geocode(set);
        ops.push({ t: 'places', id: placeId, new: true, set: hit ? { ...set, ...hit } : set });
      }
      const job = { client_id: clientId, status: 'request', title: what.slice(0, 200) || 'New request' };
      if (placeId) job.place_id = placeId;
      if (f.service) job.service_id = f.service;
      if (what.length > 200) job.notes = what;
      ops.push({ t: 'jobs', id: uid(), new: true, set: job });
      await save(ops);
      closeSheet();
      toast(known ? `Lead added to ${known.name}.` : 'Lead saved. The office will write the estimate.');
    }),
  };
  openSheet(s);
}

export const leadButton = (label = 'Lead') => html`<button class="btn primary add" type="button" data-act="new-lead" aria-label="New lead" title="New lead">${ic('addPerson', 22)}<span>New lead</span><span class="short">${label}</span></button>`;
