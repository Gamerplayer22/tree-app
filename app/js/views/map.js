// Map: every client house, colored by where its work stands (or by service),
// with a list of what's in view beside it.
import { saveEdits } from '../edits.js';
import { html, raw, placeLine, mapsLink, relDay, clientSearch, plural } from '../util.js';
import { shop,
  db, isOffice, services, placeStage, placeServices, jobsOf, changed, clientName, placeOfJob,
} from '../store.js';
import { STAGE, jobLabel, svcDot, ic, openSheet, closeSheet, busy, toast } from '../ui.js';
import { MiniMap, lngX, latY } from '../minimap.js';

export const STAGE_COLOR = { request: '#d93a3a', estimate: '#8a5cc7', process: '#ef8a2b', good: '#1f9e4a' };
export const STAGE_KEYS = ['request', 'estimate', 'process', 'good'];
const ORDER = { good: 0, process: 1, estimate: 2, request: 3 };

const ui = {
  layer: 'map',
  colorBy: 'stage',
  stages: new Set(['request', 'estimate', 'process', 'good']),
  svcOff: new Set(), // services hidden from the map (none hidden = every service shows)
  filters: false,
  list: false,
  sel: null,
  view: null,
  bounds: null,
  fitted: false,
  limit: 80,
  q: '',
};
let map = null;

function allPoints() {
  const order = services().map((s) => s.id);
  const out = [];
  for (const place of db.places.values()) {
    if (place.lat == null || place.lng == null) continue;
    const client = db.clients.get(place.client_id);
    if (!client || client.status === 'inactive') continue;
    const stage = placeStage(place.id);
    const svc = new Set([...placeServices(place), ...(client.tags || [])]);
    out.push({ id: place.id, place, client, stage, svc: order.filter((id) => svc.has(id)), x: lngX(place.lng), y: latY(place.lat) });
  }
  return out;
}

function shown(points) {
  const matches = clientSearch(ui.q);
  return points.filter((p) => ui.stages.has(p.stage) && svcShown(p) && matches(p.client, p.place));
}

const svcShown = (p) => !ui.svcOff.size || !p.svc.length || p.svc.some((id) => !ui.svcOff.has(id));
const activeFilters = () => (ui.stages.size < STAGE_KEYS.length ? 1 : 0) + (ui.svcOff.size ? 1 : 0);

function colored(points) {
  return points
    .map((p) => {
      if (ui.colorBy === 'stage') return { ...p, color: STAGE_COLOR[p.stage], colors: null };
      const ids = p.svc.filter((id) => !ui.svcOff.has(id));
      const colors = ids.map((id) => db.services.get(id)?.color).filter(Boolean);
      return { ...p, color: colors[0] || '#8a938e', colors };
    })
    .sort((a, b) => ORDER[a.stage] - ORDER[b.stage]);
}

export default {
  title: () => 'Map',
  noHeading: () => true,
  enter: (p) => {
    ui.limit = 80;
    ui.filters = false;
    if (p.q.place) {
      ui.list = false;
      ui.q = '';
      popHits = [];
      ui.stages = new Set(STAGE_KEYS);
      ui.svcOff.clear();
      ui.sel = p.q.place;
      ui.view = null;
    }
  },
  leave: () => {
    if (map) {
      ui.view = map.view();
      map.destroy();
      map = null;
    }
  },
  render: () => {
    const pts = allPoints();
    const counts = { request: 0, estimate: 0, process: 0, good: 0 };
    const svcCount = new Map();
    for (const p of pts) {
      if (svcShown(p)) counts[p.stage]++;
      if (ui.stages.has(p.stage)) for (const id of p.svc) svcCount.set(id, (svcCount.get(id) || 0) + 1);
    }
    const vis = shown(pts);
    const missing = [...db.places.values()].filter((pl) => pl.lat == null && db.clients.get(pl.client_id)?.status !== 'inactive').length;
    if (ui.sel && !vis.some(p => p.id === ui.sel)) {
      ui.sel = null;
      popHits = [];
    }
    const active = activeFilters();
    const listCount = (ui.q ? vis : vis.filter(inView)).length;
    return html`<div class="mapview ${ui.list ? 'list-open' : ''}">
      <div class="map-wrap">
        <div id="mm" class="mm-host" data-keep></div>
        <div class="map-ctrls">
          <button type="button" class="icon-btn map-zoom" data-act="zoom" data-v="1" aria-label="Zoom in">${ic('plus', 20)}</button>
          <button type="button" class="icon-btn map-zoom" data-act="zoom" data-v="-1" aria-label="Zoom out">${ic('minus', 20)}</button>
          <button type="button" class="icon-btn" data-act="fit" aria-label="Show all houses">${ic('map', 20)}</button>
          ${shop()?.lat != null ? html`<button type="button" class="icon-btn" data-act="to-shop" aria-label="Show the shop" title="Show the shop">${ic('building', 20)}</button>` : ''}
          <button type="button" class="icon-btn" data-act="locate" aria-label="Where am I">${ic('locate', 20)}</button>
        </div>
        <button type="button" class="layer-btn" data-act="layer" data-v="${ui.layer === 'map' ? 'sat' : 'map'}">${ic(ui.layer === 'map' ? 'satellite' : 'map', 18)}<span>${ui.layer === 'map' ? 'Satellite' : 'Streets'}</span></button>
        <div id="map-pop" class="map-pop" data-keep hidden></div>
        ${pts.length ? '' : html`<div class="map-empty"><p><b>No houses on the map yet.</b></p><p class="muted">Clients show up here once their address is found.${missing ? ` ${missing} address${missing === 1 ? '' : 'es'} still need a spot.` : ''}</p></div>`}
      </div>
      <div class="map-float">
        <div class="map-toolbar">
          <label class="map-search">${ic('search', 20)}
            <input type="search" placeholder="Search houses" aria-label="Search houses by client, address or phone" value="${ui.q}" data-in="map-q" autocomplete="off">
          </label>
          <button class="map-filter" type="button" data-act="map-filter" aria-controls="pin-options" aria-expanded="${ui.filters}">
            ${ic('tune', 18)} Filters${active ? ' (' + active + ')' : ''}
          </button>
        </div>
        <div id="pin-options" class="map-chips" role="group" aria-label="What the pins show">
          <div class="map-mode" role="group" aria-label="Color pins by">
            <button type="button" data-act="color" data-v="stage" aria-pressed="${ui.colorBy === 'stage'}">Status</button>
            <button type="button" data-act="color" data-v="service" aria-pressed="${ui.colorBy === 'service'}">Service</button>
          </div>
          ${ui.colorBy === 'stage'
            ? STAGE_KEYS.map((k) => html`<button type="button" class="chip" data-act="stage" data-v="${k}" aria-pressed="${ui.stages.has(k)}" title="${STAGE[k].hint}"><i class="dot" style="--c:${STAGE_COLOR[k]}"></i>${STAGE[k].label} <span class="muted">${counts[k]}</span></button>`)
            : services().map((sv) => html`<button type="button" class="chip" data-act="svc" data-v="${sv.id}" aria-pressed="${!ui.svcOff.has(sv.id)}"><i class="dot" style="--c:${sv.color}"></i>${sv.name} <span class="muted">${svcCount.get(sv.id) || 0}</span></button>`)}
          ${active ? html`<button type="button" class="chip map-reset" data-act="map-reset">${ic('undo', 15)}Show all</button>` : ''}
        </div>
      </div>
      <aside class="map-list" aria-label="Houses">
        <button type="button" class="map-sheet-handle" data-act="toggle-list" aria-expanded="${ui.list}"><i class="grab" aria-hidden="true"></i><span><b>${listCount}</b> ${listCount === 1 ? 'house' : 'houses'} ${ui.q ? 'found' : 'in view'}</span></button>
        <div class="map-list-body">${listPanel(vis, missing)}</div>
      </aside>
    </div>`;
  },
  after: (el) => {
    const host = el.querySelector('#mm');
    if (!host) return;
    if (!map || map.el !== host) {
      map?.destroy();
      map = new MiniMap(host, {
        layer: ui.layer,
        onPick: (hits) => pick(hits[0].id, hits),
        onTap: () => pick(null),
        onMove: (b) => {
          ui.bounds = b;
          changed();
        },
        onRender: placePopup,
      });
      const pts = colored(shown(allPoints()));
      map.setPoints(pts);
      const target = ui.sel && db.places.get(ui.sel);
      if (target?.lat != null) {
        map.setView({ cx: lngX(target.lng), cy: latY(target.lat), z: 17 });
        map.select(ui.sel);
        map.moveEnd();
      } else if (ui.view) {
        map.setView(ui.view);
        map.moveEnd();
      } else if (pts.length) {
        map.fit(pts);
      }
    } else {
      map.setPoints(colored(shown(allPoints())));
    }
    const base = shop();
    map.shop = base?.lat != null ? { x: lngX(base.lng), y: latY(base.lat) } : null;
    map.select(ui.sel);
    renderPopup();
  },
  input: {
    'map-q': (el) => {
      const had = Boolean(ui.q);
      ui.q = el.value;
      ui.filters = false;
      ui.limit = 80;
      if (!had && ui.q && window.matchMedia('(max-width: 899px)').matches) ui.list = true;
      changed();
    },
  },
  on: {
    stage: (el) => {
      const k = el.dataset.v;
      if (ui.stages.has(k) && ui.stages.size > 1) ui.stages.delete(k);
      else ui.stages.add(k);
      changed();
    },
    'map-reset': () => {
      ui.stages = new Set(STAGE_KEYS);
      ui.svcOff.clear();
      changed();
    },
    'map-filter': () => {
      ui.filters = !ui.filters;
      if (ui.filters) { ui.list = false; ui.sel = null; }
      changed();
    },
    svc: (el) => {
      const id = el.dataset.v;
      if (ui.svcOff.has(id)) ui.svcOff.delete(id);
      else if (ui.svcOff.size < services().length - 1) ui.svcOff.add(id);
      changed();
    },
    color: (el) => {
      ui.colorBy = el.dataset.v;
      changed();
    },
    layer: (el) => {
      ui.layer = el.dataset.v;
      map?.setLayer(ui.layer);
      changed();
    },
    'toggle-list': () => {
      ui.list = !ui.list;
      if (ui.list) ui.filters = false;
      changed();
    },
    zoom: (el) => map?.zoomBy(Number(el.dataset.v)),
    fit: () => {
      const pts = shown(allPoints());
      if (pts.length) map?.fit(pts);
    },
    'to-shop': () => map?.flyTo(shop().lat, shop().lng, Math.max(map.z, 15)),
    locate: (el) => {
      if (!navigator.geolocation) return toast('This device can’t share its location.');
      el.disabled = true;
      navigator.geolocation.getCurrentPosition((pos) => {
        el.disabled = false;
        if (!map) return;
        map.me = { x: lngX(pos.coords.longitude), y: latY(pos.coords.latitude) };
        map.flyTo(pos.coords.latitude, pos.coords.longitude, Math.max(map.z, 15));
      }, () => {
        el.disabled = false;
        toast('Couldn’t get your location. Check location permission.', { kind: 'bad' });
      }, { enableHighAccuracy: true, timeout: 10000 });
    },
    'list-pick': (el) => {
      const place = db.places.get(el.dataset.id);
      if (!place || !map) return;
      if (window.matchMedia('(max-width: 899px)').matches) ui.list = false;
      pick(place.id);
      map.flyTo(place.lat, place.lng, Math.max(map.z, 16));
      changed();
    },
    'pop-close': () => pick(null),
    'pop-pick': (el) => pick(el.dataset.id),
    'more-list': () => {
      ui.limit += 80;
      changed();
    },
  },
};

function inView(p) {
  const b = ui.bounds;
  return !b || (p.x >= b.x0 && p.x <= b.x1 && p.y >= b.y0 && p.y <= b.y1);
}

function listPanel(vis, missing) {
  const rows = (ui.q ? vis : vis.filter(inView)).sort((a, b) => ORDER[b.stage] - ORDER[a.stage] || a.client.name.localeCompare(b.client.name));
  return html`<p class="map-list-head"><b>${rows.length}</b> ${rows.length === 1 ? 'house' : 'houses'} ${ui.q ? 'found' : 'in view'}${missing && isOffice() ? html` · <span class="muted">${missing} not on the map</span>` : ''}</p>
    <ul class="rows">${rows.slice(0, ui.limit).map((p) => html`<li data-key="${p.id}"><button type="button" class="row-btn" data-act="list-pick" data-id="${p.id}"${raw(p.id === ui.sel ? ' aria-current="true"' : '')}>
      <i class="dot" style="--c:${STAGE_COLOR[p.stage]}" title="${STAGE[p.stage].label}"></i>
      <span class="grow"><b>${p.client.name}</b><span class="muted">${placeLine(p.place)}</span></span>
      <span class="svcs">${p.svc.slice(0, 4).map((id) => svcDot(id))}</span>
    </button></li>`)}</ul>
    ${rows.length > ui.limit ? html`<button class="btn wide" type="button" data-act="more-list">Show more</button>` : ''}
    ${!rows.length ? html`<p class="muted pad">Nothing here. Zoom out or change the filters.</p>` : ''}`;
}

// ---- the little card over a selected house ----
let popAt = null;
let popHits = [];

function pick(id, hits = []) {
  ui.filters = false;
  ui.sel = id;
  popHits = hits.length > 1 ? hits.map((h) => h.id) : [];
  map?.select(id);
  renderPopup();
  changed();
}

function renderPopup() {
  const pop = document.getElementById('map-pop');
  if (!pop) return;
  const place = ui.sel && db.places.get(ui.sel);
  if (!place || place.lat == null) {
    pop.hidden = true;
    popAt = null;
    return;
  }
  const client = db.clients.get(place.client_id);
  const stage = placeStage(place.id);
  const open = jobsOf(place.client_id).filter((j) => !['done', 'canceled'].includes(j.status) && placeOfJob(j)?.id === place.id).slice(0, 3);
  const dir = mapsLink(place);
  pop.innerHTML = String(html`<div class="pop-in">
    <button class="icon-btn pop-x" type="button" data-act="pop-close" aria-label="Close">${ic('x', 18)}</button>
    <p class="pop-name"><b>${client?.name || ''}</b></p>
    <p class="muted">${placeLine(place)}</p>
    <p><span class="stage stage-${stage}"><i style="--c:${STAGE_COLOR[stage]}"></i>${STAGE[stage].label}</span></p>
    ${open.length ? html`<ul class="pop-jobs">${open.map((j) => html`<li><button type="button" class="link" data-act="job" data-id="${j.id}">${svcDot(j.service_id)} ${j.title || db.services.get(j.service_id)?.name || 'Job'}</button> <span class="muted">${jobLabel(j)}${j.date ? ` · ${relDay(j.date)}` : ''}</span></li>`)}</ul>` : ''}
    ${popHits.length > 1 ? html`<p class="muted small">Also here: ${popHits.filter((h) => h !== place.id).slice(0, 4).map((h, i) => html`${i ? ', ' : ''}<button type="button" class="link" data-act="pop-pick" data-id="${h}">${clientName(db.places.get(h)?.client_id)}</button>`)}</p>` : ''}
    <div class="link-row">
      <a class="btn sm" href="#/clients/${place.client_id}">${ic('user', 16)}<span>Client</span></a>
      ${isOffice() ? html`<button class="btn sm" type="button" data-act="new-job" data-client="${place.client_id}" data-place="${place.id}">${ic('plus', 16)}<span>Job</span></button>` : ''}
      ${dir ? html`<a class="btn sm" href="${dir}" target="_blank" rel="noopener">${ic('directions', 16)}<span>Go</span></a>` : ''}
    </div>
  </div>`);
  pop.hidden = false;
  popAt = { x: lngX(place.lng), y: latY(place.lat) };
  placePopup();
}

function placePopup() {
  const pop = document.getElementById('map-pop');
  if (!pop || !popAt || !map || pop.hidden) return;
  const { x, y } = map.project(popAt.x, popAt.y);
  const off = x < 0 || y < 0 || x > map.w || y > map.h;
  pop.classList.toggle('offscreen', off);
  pop.style.visibility = off ? 'hidden' : 'visible';
  pop.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  const card = pop.firstElementChild;
  if (card) {
    card.classList.toggle('below', y < card.offsetHeight + 24);
    const half = card.offsetWidth / 2;
    card.style.marginLeft = `${Math.round(Math.max(half + 8 - x, Math.min(0, map.w - 8 - half - x)))}px`;
  }
}

// ---- set a house's spot by tapping the map (when the address can't be found) ----
// `onSave(spot)` is for a spot that isn't a client's address, like the shop.
export function pickLocation(place, { onSave, what = 'house' } = {}) {
  if (!place) return;
  let mini = null;
  let chosen = place.lat != null ? { lat: place.lat, lng: place.lng } : null;
  let placed = ''; // read out by screen readers after each new spot
  const s = { title: () => 'Set on map', wide: true, track: () => chosen };
  s.render = () => html`<p>Tap the ${what} on the map. Zoom in close for the best spot.</p>
    <p class="muted">${placeLine(place) || clientName(place.client_id)}</p>
    <div class="pick-map" data-keep id="pick-map"></div>
    <p class="muted small pick-keys" id="pick-keys">Keyboard: arrow keys move the map (hold Shift for small steps), + and − zoom, Enter puts the pin at the cross.</p>
    <p class="sr" role="status">${placed}</p>`;
  s.foot = () => html`<button class="btn" type="button" data-act="close-sheet">Cancel</button>
    <button class="btn primary" type="button" data-act="save-spot"${raw(chosen ? '' : ' disabled')}>Save spot</button>`;
  s.on = {
    'save-spot': (el) => busy(el, async () => {
      const spot = { lat: Math.round(chosen.lat * 1e6) / 1e6, lng: Math.round(chosen.lng * 1e6) / 1e6 };
      if (onSave) await onSave(spot);
      else if (!await saveEdits({ t: 'places', id: place.id, set: spot, was: { lat: place.lat ?? null, lng: place.lng ?? null } })) return;
      closeSheet();
      toast('Saved. It’s on the map now.');
    }),
  };
  s.onClose = () => mini?.destroy();
  openSheet(s);
  requestAnimationFrame(() => {
    const host = document.getElementById('pick-map');
    if (!host) return;
    const others = [...db.places.values()].filter((p) => p.lat != null);
    const mark = () => mini.setPoints(chosen ? [{ id: 'spot', x: lngX(chosen.lng), y: latY(chosen.lat), color: '#d93a3a' }] : []);
    const choose = (spot) => {
      chosen = spot;
      placed = `Pin placed at ${spot.lat.toFixed(5)}, ${spot.lng.toFixed(5)}.`;
      mark();
      s.update();
    };
    mini = new MiniMap(host, {
      layer: 'sat',
      onTap: choose,
      onEnter: choose,
      onPick: (hits, sx, sy) => choose(mini.toLatLng(sx, sy)),
    });
    host.setAttribute('aria-label', `Map for choosing the ${what}`);
    host.setAttribute('aria-describedby', 'pick-keys');
    if (chosen) mini.setView({ cx: lngX(chosen.lng), cy: latY(chosen.lat), z: 18 });
    else if (others.length) mini.fit(others.map((p) => ({ x: lngX(p.lng), y: latY(p.lat) })), { maxZoom: 13 });
    mark();
  });
}
