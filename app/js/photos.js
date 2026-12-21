// Photos of a job or a client: a grid of small pictures with an Add button, and a
// full-size viewer. Pictures are shrunk on the phone before upload (about 1600 px,
// a few hundred KB), so they're quick to send even on a weak signal.
import { html, fmtDate, iso } from './util.js';
import { db, state, isOffice, uploadPhoto, save, changed, userName, clientName } from './store.js';
import { ic, toast, fail, confirmBox, COMES_BACK } from './ui.js';

const uploading = new Map(); // ownerId → pictures still on their way

// list: photo rows. owner: 'jobs' or 'clients'. canAdd: show the Add button.
export function photoGrid(list, { owner, ownerId, canAdd, labels = false }) {
  const waiting = uploading.get(ownerId) || 0;
  if (!list.length && !canAdd) return html`<p class="muted">No photos yet.</p>`;
  return html`<div class="ph-grid" data-ids="${list.map((p) => p.id).join(',')}">
    ${list.map((p, i) => html`<button type="button" class="ph" data-act="photo-open" data-i="${i}" data-key="${p.id}" aria-label="Photo ${i + 1} of ${list.length}">
      <img src="/api/photo/${p.id}/t?v=2" alt="" loading="lazy" decoding="async">
      ${labels && p.owner === 'jobs' ? html`<span class="ph-tag">${db.jobs.get(p.owner_id)?.title || 'Job'}</span>` : ''}
    </button>`)}
    ${Array.from({ length: waiting }, () => html`<div class="ph ph-wait" role="status"><span class="spin" aria-hidden="true"></span><span class="sr">Uploading</span></div>`)}
    ${canAdd ? html`<label class="ph ph-add">${ic('camera', 22)}<span>Add photos</span>
      <input type="file" accept="image/*" multiple data-change="photo-add" data-owner="${owner}" data-id="${ownerId}"></label>` : ''}
  </div>`;
}

export async function addPhotos(input) {
  const files = [...(input.files || [])];
  const { owner, id: ownerId } = input.dataset;
  input.value = '';
  if (!files.length) return;
  uploading.set(ownerId, (uploading.get(ownerId) || 0) + files.length);
  changed();
  let added = 0;
  for (const file of files) {
    try {
      const [full, thumb, w, h] = await shrink(file);
      const form = new FormData();
      form.set('owner', owner);
      form.set('owner_id', ownerId);
      form.set('full', full, 'photo.jpg');
      form.set('thumb', thumb, 'thumb.jpg');
      form.set('w', String(w));
      form.set('h', String(h));
      await uploadPhoto(form);
      added++;
    } catch (err) {
      fail(err);
    } finally {
      uploading.set(ownerId, Math.max(0, (uploading.get(ownerId) || 1) - 1));
      changed();
    }
  }
  if (added) toast(added === 1 ? 'Photo added.' : `${added} photos added.`);
}

async function shrink(file) {
  if (file.type && !file.type.startsWith('image/')) throw new Error(`${file.name} isn’t a picture.`);
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error(`Couldn’t read ${file.name}. Try a JPG or PNG.`);
  }
  const make = (max, quality) => {
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * k);
    canvas.height = Math.round(bmp.height * k);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve, reject) => canvas.toBlob(
      (blob) => (blob ? resolve([blob, canvas.width, canvas.height]) : reject(new Error('Couldn’t shrink that picture.'))),
      'image/jpeg', quality,
    ));
  };
  const [full, w, h] = await make(1600, 0.82);
  const [thumb] = await make(480, 0.72);
  bmp.close?.();
  return [full, thumb, w, h];
}

// ---- the full-size viewer: arrows, swipe, Esc, delete ----
export function openViewer(ids, start = 0) {
  let i = start;
  const box = document.createElement('dialog');
  box.className = 'viewer';
  box.setAttribute('aria-label', 'Photo');
  const paint = () => {
    const p = db.photos.get(ids[i]);
    if (!p) {
      box.close();
      return;
    }
    box.dataset.photo = p.id;
    const job = p.owner === 'jobs' ? db.jobs.get(p.owner_id) : null;
    const canDelete = isOffice() || p.by === state.me.id;
    box.innerHTML = String(html`<div class="vw-top">
        <div class="vw-info"><b>${job ? job.title || 'Job' : clientName(p.client_id)}</b>
          <span>${fmtDate(iso(new Date(p.created)))} · ${userName(p.by)}${ids.length > 1 ? ` · ${i + 1} of ${ids.length}` : ''}</span></div>
        <a class="icon-btn" href="/api/photo/${p.id}/f?v=2" target="_blank" rel="noopener" aria-label="Open the full picture">${ic('external', 20)}</a>
        ${canDelete ? html`<button type="button" class="icon-btn" data-v="del" aria-label="Delete this photo">${ic('trash', 20)}</button>` : ''}
        <button type="button" class="icon-btn" data-v="close" aria-label="Close" autofocus>${ic('x', 22)}</button>
      </div>
      <div class="vw-stage"><img src="/api/photo/${p.id}/f?v=2" alt="" style="background-image:url(/api/photo/${p.id}/t?v=2)"></div>
      ${ids.length > 1 ? html`<button type="button" class="vw-nav prev" data-v="prev" aria-label="Previous photo">${ic('left', 28)}</button>
        <button type="button" class="vw-nav next" data-v="next" aria-label="Next photo">${ic('right', 28)}</button>` : ''}`);
  };
  const go = (step) => {
    if (ids.length < 2) return;
    i = (i + step + ids.length) % ids.length;
    paint();
  };
  box.addEventListener('click', async (e) => {
    const v = e.target.closest('[data-v]')?.dataset.v;
    if (v === 'close') box.close();
    else if (v === 'prev') go(-1);
    else if (v === 'next') go(1);
    else if (v === 'del') {
      if (!(await confirmBox('Delete this photo?', { yes: 'Delete', danger: true, detail: COMES_BACK }))) return;
      try {
        await save({ t: 'photos', id: ids[i], del: true });
        ids.splice(i, 1);
        toast('Photo deleted.');
        if (!ids.length) box.close();
        else {
          i = Math.min(i, ids.length - 1);
          paint();
        }
      } catch (err) {
        fail(err);
      }
    }
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') go(-1);
    if (e.key === 'ArrowRight') go(1);
  });
  let startX = null;
  box.addEventListener('pointerdown', (e) => { startX = e.clientX; });
  box.addEventListener('pointerup', (e) => {
    if (startX != null && Math.abs(e.clientX - startX) > 60) go(e.clientX < startX ? 1 : -1);
    startX = null;
  });
  box.addEventListener('close', () => box.remove());
  document.body.append(box);
  paint();
  box.showModal();
}
