// A tiny map: street or satellite tiles you can drag, pinch, scroll and
// double-tap to zoom, with thousands of house pins drawn on one canvas.
const TILE = 256;
const MIN_Z = 3;
export const LAYERS = {
  map: {
    url: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
    max: 19,
    credit: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
  },
  sat: {
    url: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
    max: 19,
    credit: 'Imagery © Esri, Maxar, Earthstar Geographics',
  },
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const lngX = (lng) => (lng + 180) / 360;
export function latY(lat) {
  const s = Math.sin((clamp(lat, -85, 85) * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}
const xLng = (x) => x * 360 - 180;
const yLat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export class MiniMap {
  // points: [{ id, x, y, color, colors? }] in map units (lngX / latY)
  constructor(el, { lat = 39.5, lng = -98.35, zoom = 4, layer = 'map', onPick, onTap, onEnter, onMove, onRender } = {}) {
    // onEnter: Enter or Space on the map gives the spot in its middle (the keyboard's "tap here").
    Object.assign(this, { el, z: zoom, cx: lngX(lng), cy: latY(lat), onPick, onTap, onEnter, onMove, onRender });
    this.points = [];
    this.drawn = [];
    this.sel = null;
    this.me = null;
    this.shop = null; // { x, y }: drawn as a small house, on top of the pins
    this.tiles = new Map();
    this.ptrs = new Map();
    this.frame = 0;
    this.anim = 0;
    this.w = 0;
    this.h = 0;
    el.classList.add('mm');
    el.tabIndex = 0;
    el.setAttribute('role', 'application');
    el.setAttribute('aria-label', 'Map. Drag to move, scroll or use plus and minus to zoom.');
    el.innerHTML = '<div class="mm-tiles"></div><canvas class="mm-pins"></canvas><div class="mm-credit"></div>';
    [this.tileEl, this.canvas, this.creditEl] = el.children;
    this.ctx = this.canvas.getContext('2d');
    this.setLayer(layer);
    this.bind();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(el);
  }

  destroy() {
    this.dead = true;
    this.ro.disconnect();
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.anim);
    clearTimeout(this.moveTimer);
  }

  get maxZ() {
    return LAYERS[this.layer].max;
  }

  view() {
    return { cx: this.cx, cy: this.cy, z: this.z };
  }

  setView({ cx, cy, z }) {
    Object.assign(this, { cx, cy, z });
    this.schedule();
  }

  resize() {
    const r = this.el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.w = r.width;
    this.h = r.height;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.canvas.style.width = `${this.w}px`;
    this.canvas.style.height = `${this.h}px`;
    if (this.pendingFit) {
      const [pts, opts] = this.pendingFit;
      this.pendingFit = null;
      this.fit(pts, opts);
    } else {
      this.draw();
    }
  }

  setLayer(layer) {
    if (!LAYERS[layer]) return;
    this.layer = layer;
    for (const t of this.tiles.values()) t.img.remove();
    this.tiles.clear();
    this.creditEl.innerHTML = LAYERS[layer].credit;
    this.schedule();
  }

  setPoints(points) {
    this.points = points;
    this.schedule();
  }

  select(id) {
    this.sel = id;
    this.schedule();
  }

  schedule() {
    if (!this.frame && !this.dead) {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.draw();
      });
    }
  }

  scale() {
    return TILE * 2 ** this.z;
  }

  project(x, y) {
    const W = this.scale();
    return { x: (x - this.cx) * W + this.w / 2, y: (y - this.cy) * W + this.h / 2 };
  }

  unproject(sx, sy) {
    const W = this.scale();
    return { x: this.cx + (sx - this.w / 2) / W, y: this.cy + (sy - this.h / 2) / W };
  }

  toLatLng(sx, sy) {
    const p = this.unproject(sx, sy);
    return { lat: yLat(p.y), lng: xLng(p.x) };
  }

  bounds() {
    const a = this.unproject(0, 0);
    const b = this.unproject(this.w, this.h);
    return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
  }

  clampView() {
    this.z = clamp(this.z, MIN_Z, this.maxZ);
    const halfH = this.h / 2 / this.scale();
    this.cy = clamp(this.cy, Math.min(0.5, halfH), Math.max(0.5, 1 - halfH));
    this.cx = clamp(this.cx, 0, 1);
  }

  draw() {
    if (this.dead || !this.w) return;
    this.clampView();
    const tz = clamp(Math.round(this.z), 0, this.maxZ);
    const n = 2 ** tz;
    const W = this.scale();
    const size = W / n;
    const left = this.cx * W - this.w / 2;
    const top = this.cy * W - this.h / 2;
    const want = new Set();
    const x0 = Math.max(0, Math.floor(left / size));
    const x1 = Math.min(n - 1, Math.floor((left + this.w) / size));
    const y0 = Math.max(0, Math.floor(top / size));
    const y1 = Math.min(n - 1, Math.floor((top + this.h) / size));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const key = `${tz}/${x}/${y}`;
        want.add(key);
        if (this.tiles.has(key)) continue;
        const img = new Image();
        const tile = { img, z: tz, x, y, ok: false };
        img.alt = '';
        img.draggable = false;
        img.decoding = 'async';
        img.onload = () => {
          tile.ok = true;
          img.classList.add('in');
          this.schedule();
        };
        img.onerror = () => {
          tile.ok = true;
          this.schedule();
        };
        img.src = LAYERS[this.layer].url(tz, x, y);
        this.tileEl.append(img);
        this.tiles.set(key, tile);
      }
    }
    const ready = [...want].every((k) => this.tiles.get(k).ok);
    for (const [key, t] of this.tiles) {
      const s = W / 2 ** t.z;
      const px = t.x * s - left;
      const py = t.y * s - top;
      const onScreen = px < this.w && py < this.h && px + s > 0 && py + s > 0;
      if (!want.has(key) && (ready || !t.ok || !onScreen || Math.abs(t.z - tz) > 3)) {
        t.img.remove();
        this.tiles.delete(key);
        continue;
      }
      t.img.style.transform = `translate(${px}px,${py}px)`;
      t.img.style.width = t.img.style.height = `${s + 0.5}px`;
      t.img.style.zIndex = want.has(key) ? '2' : '1';
    }
    this.drawPins();
    this.onRender?.();
  }

  pinRadius() {
    return this.z < 11 ? 4.5 : this.z < 14 ? 6 : 8;
  }

  drawPins() {
    const { ctx } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    const W = this.scale();
    const ox = this.cx * W - this.w / 2;
    const oy = this.cy * W - this.h / 2;
    const r = this.pinRadius();
    let selected = null;
    this.drawn = [];
    for (const p of this.points) {
      const x = p.x * W - ox;
      const y = p.y * W - oy;
      if (x < -20 || y < -20 || x > this.w + 20 || y > this.h + 20) continue;
      if (p.id === this.sel) {
        selected = [p, x, y];
        continue;
      }
      this.pin(p, x, y, r, false);
      this.drawn.push([p, x, y]);
    }
    if (selected) {
      this.pin(selected[0], selected[1], selected[2], r + 3, true);
      this.drawn.push(selected);
    }
    if (this.shop) {
      const x = Math.round(this.shop.x * W - ox);
      const y = Math.round(this.shop.y * W - oy);
      ctx.beginPath();
      ctx.arc(x, y, 13, 0, Math.PI * 2);
      ctx.fillStyle = '#103d35';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
      ctx.beginPath();
      for (const [i, [dx, dy]] of [[0, -7], [7, -1], [4.5, -1], [4.5, 6], [-4.5, 6], [-4.5, -1], [-7, -1]].entries()) ctx[i ? 'lineTo' : 'moveTo'](x + dx, y + dy);
      ctx.closePath();
      ctx.fillStyle = '#fff';
      ctx.fill();
    }
    if (this.me) {
      const x = this.me.x * W - ox;
      const y = this.me.y * W - oy;
      ctx.beginPath();
      ctx.arc(x, y, 14, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(37,125,224,.18)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#257de0';
      ctx.fill();
    }
  }

  pin(p, x, y, r, isSel) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(x, y, r + (isSel ? 5 : 2.6), 0, Math.PI * 2);
    ctx.fillStyle = isSel ? '#18211d' : 'rgba(24,33,29,.35)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, r + 2, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
    const colors = p.colors?.length ? p.colors : [p.color];
    if (colors.length === 1) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = colors[0];
      ctx.fill();
      return;
    }
    const step = (Math.PI * 2) / colors.length;
    colors.forEach((c, i) => {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.arc(x, y, r, -Math.PI / 2 + i * step, -Math.PI / 2 + (i + 1) * step);
      ctx.closePath();
      ctx.fillStyle = c;
      ctx.fill();
    });
  }

  hit(sx, sy) {
    const reach = this.pinRadius() + 10;
    const out = [];
    for (const [p, x, y] of this.drawn) {
      const d = Math.hypot(x - sx, y - sy);
      if (d <= reach) out.push([d, p]);
    }
    return out.sort((a, b) => a[0] - b[0]).map(([, p]) => p);
  }

  // ---- moving ----
  panBy(dx, dy) {
    const W = this.scale();
    this.cx -= dx / W;
    this.cy -= dy / W;
    this.schedule();
  }

  zoomAround(sx, sy, z) {
    z = clamp(z, MIN_Z, this.maxZ);
    const before = this.unproject(sx, sy);
    this.z = z;
    const W = this.scale();
    this.cx = before.x - (sx - this.w / 2) / W;
    this.cy = before.y - (sy - this.h / 2) / W;
    this.schedule();
  }

  zoomBy(dz) {
    this.animateZoom(this.w / 2, this.h / 2, Math.round(this.z) + dz);
  }

  animateZoom(sx, sy, z) {
    this.stop();
    const z0 = this.z;
    const z1 = clamp(z, MIN_Z, this.maxZ);
    if (reduceMotion()) {
      this.zoomAround(sx, sy, z1);
      this.moveEnd();
      return;
    }
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / 220);
      this.zoomAround(sx, sy, z0 + (z1 - z0) * (1 - (1 - k) ** 3));
      if (k < 1) this.anim = requestAnimationFrame(step);
      else {
        this.anim = 0;
        this.moveEnd();
      }
    };
    this.anim = requestAnimationFrame(step);
  }

  flyTo(lat, lng, z = this.z) {
    this.stop();
    const from = { x: this.cx, y: this.cy, z: this.z };
    const to = { x: lngX(lng), y: latY(lat), z: clamp(z, MIN_Z, this.maxZ) };
    if (reduceMotion() || !this.w) {
      Object.assign(this, { cx: to.x, cy: to.y, z: to.z });
      this.schedule();
      this.moveEnd();
      return;
    }
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / 450);
      const e = 1 - (1 - k) ** 3;
      this.cx = from.x + (to.x - from.x) * e;
      this.cy = from.y + (to.y - from.y) * e;
      this.z = from.z + (to.z - from.z) * e;
      this.draw();
      if (k < 1) this.anim = requestAnimationFrame(step);
      else {
        this.anim = 0;
        this.moveEnd();
      }
    };
    this.anim = requestAnimationFrame(step);
  }

  fit(points, { pad = 48, maxZoom = 16 } = {}) {
    if (!points.length) return;
    if (!this.w) {
      this.pendingFit = [points, { pad, maxZoom }];
      return;
    }
    let x0 = 1;
    let y0 = 1;
    let x1 = 0;
    let y1 = 0;
    for (const p of points) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    const usableW = Math.max(40, this.w - pad * 2);
    const usableH = Math.max(40, this.h - pad * 2);
    const z = Math.log2(Math.min(usableW / (Math.max(x1 - x0, 1e-9) * TILE), usableH / (Math.max(y1 - y0, 1e-9) * TILE)));
    this.cx = (x0 + x1) / 2;
    this.cy = (y0 + y1) / 2;
    this.z = clamp(Math.min(z, maxZoom), MIN_Z, this.maxZ);
    this.draw();
    this.moveEnd();
  }

  stop() {
    cancelAnimationFrame(this.anim);
    this.anim = 0;
  }

  moveEnd() {
    clearTimeout(this.moveTimer);
    this.moveTimer = setTimeout(() => this.onMove?.(this.bounds()), 120);
  }

  fling() {
    const trail = this.trail;
    if (!trail || trail.length < 2 || reduceMotion()) return;
    const [t1, x1, y1] = trail[trail.length - 1];
    if (performance.now() - t1 > 80) return;
    let i = trail.length - 2;
    while (i > 0 && t1 - trail[i][0] < 60) i--;
    const [t0, x0, y0] = trail[i];
    const dt = t1 - t0;
    if (dt <= 0) return;
    let vx = ((x1 - x0) / dt) * 16;
    let vy = ((y1 - y0) / dt) * 16;
    if (Math.hypot(vx, vy) < 2) return;
    const step = () => {
      if (Math.hypot(vx, vy) < 0.4) {
        this.anim = 0;
        this.moveEnd();
        return;
      }
      this.panBy(vx, vy);
      vx *= 0.92;
      vy *= 0.92;
      this.anim = requestAnimationFrame(step);
    };
    this.anim = requestAnimationFrame(step);
  }

  tap(sx, sy) {
    const now = performance.now();
    const last = this.lastTap;
    if (last && now - last.t < 320 && Math.hypot(sx - last.x, sy - last.y) < 30) {
      this.lastTap = null;
      this.animateZoom(sx, sy, Math.floor(this.z) + 1);
      return;
    }
    this.lastTap = { t: now, x: sx, y: sy };
    const hits = this.hit(sx, sy);
    if (hits.length) this.onPick?.(hits, sx, sy);
    else this.onTap?.(this.toLatLng(sx, sy), sx, sy);
  }

  bind() {
    const el = this.el;
    const local = (e) => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const pinch = () => {
      const [a, b] = [...this.ptrs.values()];
      return { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      el.setPointerCapture(e.pointerId);
      this.stop();
      this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.ptrs.size === 1) {
        this.moved = 0;
        this.multi = false;
        this.trail = [[performance.now(), e.clientX, e.clientY]];
        el.classList.add('dragging');
      } else if (this.ptrs.size === 2) {
        this.multi = true;
        this.pinch = pinch();
      }
    });
    el.addEventListener('pointermove', (e) => {
      const p = this.ptrs.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      p.x = e.clientX;
      p.y = e.clientY;
      if (this.ptrs.size === 1) {
        this.moved += Math.abs(dx) + Math.abs(dy);
        this.panBy(dx, dy);
        this.trail.push([performance.now(), e.clientX, e.clientY]);
        if (this.trail.length > 8) this.trail.shift();
      } else if (this.ptrs.size === 2 && this.pinch) {
        const now = pinch();
        const r = el.getBoundingClientRect();
        this.zoomAround(now.mx - r.left, now.my - r.top, this.z + Math.log2(now.d / this.pinch.d));
        this.panBy(now.mx - this.pinch.mx, now.my - this.pinch.my);
        this.pinch = now;
      }
    });
    const end = (e) => {
      if (!this.ptrs.delete(e.pointerId)) return;
      if (this.ptrs.size === 1) {
        this.pinch = null;
        this.trail = [];
        return;
      }
      if (this.ptrs.size) return;
      el.classList.remove('dragging');
      if (!this.multi && this.moved < 6 && e.type === 'pointerup') {
        const [x, y] = local(e);
        this.tap(x, y);
      } else if (!this.multi) {
        this.fling();
      }
      this.moveEnd();
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const [x, y] = local(e);
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
      const dz = -e.deltaY * unit * (e.ctrlKey ? 0.012 : 0.0025);
      this.stop();
      this.zoomAround(x, y, this.z + clamp(dz, -1, 1));
      this.moveEnd();
    }, { passive: false });
    el.addEventListener('keydown', (e) => {
      const k = e.key;
      const step = e.shiftKey ? 10 : 90; // Shift for small steps
      if (k === 'ArrowLeft') this.panBy(step, 0);
      else if (k === 'ArrowRight') this.panBy(-step, 0);
      else if (k === 'ArrowUp') this.panBy(0, step);
      else if (k === 'ArrowDown') this.panBy(0, -step);
      else if ((k === 'Enter' || k === ' ') && this.onEnter) this.onEnter(this.toLatLng(this.w / 2, this.h / 2));
      else if (k === '+' || k === '=') this.zoomBy(1);
      else if (k === '-' || k === '_') this.zoomBy(-1);
      else return;
      e.preventDefault();
      this.moveEnd();
    });
  }
}
