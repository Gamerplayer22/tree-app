// Sales tax on a job or invoice: one tap for the two usual rates (Settings → Invoice editor),
// or any other rate typed in the box beside them.
import { html, fold } from '../util.js';
import { state } from '../store.js';
import { HOME_TOWN } from '../brand.js';

const rates = () => {
  const { tax, tax_out: out } = state.settings;
  return out == null || out === '' ? [] : [[Number(tax) || 0, HOME_TOWN], [Number(out), `Outside ${HOME_TOWN}`]];
};

// `place` (the job's address) only adds a hint when the rate and the town don't match;
// it never changes the rate by itself.
export function taxChoice(current, place = null) {
  const list = rates();
  if (!list.length) return '';
  const now = Number(current) || 0;
  const [[home], [out]] = list;
  const town = place?.city?.trim() || '';
  const inTown = fold(town) === fold(HOME_TOWN);
  const hint = home === out || !town ? ''
    : now === home && !inTown ? `This address is in ${town}, not ${HOME_TOWN}. Check the rate: some towns add their own tax.`
      : now === out && inTown ? `This address is in ${HOME_TOWN}, where the rate is ${home}%.` : '';
  return html`<div class="tax-pick" role="group" aria-label="Sales tax rate">
    <div class="chips">${list.map(([rate, name]) => html`<button type="button" class="chip" data-act="tax-pick" data-v="${rate}" aria-pressed="${rate === now}">${name} ${rate}%</button>`)}</div>
    <p class="muted small" role="status">${hint || (list.some(([rate]) => rate === now) ? 'Somewhere else? Type its rate below.' : `Using ${now}%, typed by hand.`)}</p>
  </div>`;
}
