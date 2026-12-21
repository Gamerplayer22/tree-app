// Runs the real app in a real browser for tests/ui.test.mjs, with nothing extra to install:
// it drives an installed Chromium browser (Chrome, Brave, Edge or Chromium) over its
// DevTools connection. Set BROWSER=/path/to/browser to choose one.
//
// Everything happens in a throwaway copy of the project in the temp folder, with its own
// build and its own empty database, so a running `npm run dev` and your local data are
// never touched. The browser can reach only that copy: every other address is blocked,
// and address lookups and map pictures get made-up answers.
import { spawn } from 'node:child_process';
import { cp, mkdtemp, rm, symlink, readFile } from 'node:fs/promises';
import { existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const APP = '/Applications';
const WIN = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
const BROWSERS = [
  `${APP}/Google Chrome.app/Contents/MacOS/Google Chrome`,
  `${APP}/Brave Browser.app/Contents/MacOS/Brave Browser`,
  `${APP}/Microsoft Edge.app/Contents/MacOS/Microsoft Edge`,
  `${APP}/Chromium.app/Contents/MacOS/Chromium`,
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/brave-browser',
  ...WIN.flatMap((d) => [join(d, 'Google/Chrome/Application/chrome.exe'), join(d, 'BraveSoftware/Brave-Browser/Application/brave.exe'), join(d, 'Microsoft/Edge/Application/msedge.exe')]),
];
export const findBrowser = () => process.env.BROWSER || BROWSERS.find((p) => existsSync(p)) || '';

export async function until(check, what, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(40);
  }
}

const freePort = () => new Promise((resolve, reject) => {
  const s = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

const procs = new Set();
function start(cmd, args, opts = {}) {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', ...opts });
  p.log = '';
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { p.log = (p.log + d).slice(-8000); });
  p.done = new Promise((r) => { p.on('exit', (code) => { procs.delete(p); r(code); }); });
  procs.add(p);
  return p;
}
// Stops a process and the ones it started.
function stop(p) {
  try {
    if (process.platform === 'win32') p.kill();
    else process.kill(-p.pid, 'SIGKILL');
  } catch { /* already gone */ }
}
// Clean up however the tests end: normally, with Ctrl+C, or stopped from outside.
const temps = new Set();
export async function tempDir(name) {
  const dir = await mkdtemp(join(tmpdir(), name));
  temps.add(dir);
  return dir;
}
const removeTemp = async (dir) => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  temps.delete(dir);
};
process.on('exit', () => {
  procs.forEach(stop);
  for (const dir of temps) try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* in use */ }
});
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.once(signal, () => process.exit(code));

// A signed-in API client for making test data and checking what was really saved.
export function apiClient(base) {
  const c = { cookie: '' };
  c.call = async (method, path, body) => {
    const res = await fetch(`${base}/api/${path}`, {
      method,
      headers: { 'x-app': '1', ...(body ? { 'content-type': 'application/json' } : {}), ...(c.cookie ? { cookie: c.cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) c.cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  c.ok = async (...args) => {
    const r = await c.call(...args);
    if (r.status !== 200) throw new Error(`${args[0]} ${args[1]} gave ${r.status}: ${JSON.stringify(r.data)}`);
    return r.data;
  };
  // Signs in someone whose password was set by another person: picks an own one, then goes
  // back to `password` so tests can keep using it.
  c.signIn = async (username, password) => {
    const { me } = await c.ok('POST', 'login', { username, password });
    if (!me.mustChange) return;
    await c.ok('POST', 'password', { password: `${password}-own` });
    await c.ok('POST', 'password', { current: `${password}-own`, password });
  };
  c.save = (...ops) => c.ok('POST', 'save', { ops });
  c.row = async (t, id) => (await c.ok('GET', 'sync?since=0')).data[t]?.find((r) => r.id === id);
  c.rows = async (t) => (await c.ok('GET', 'sync?since=0')).data[t] || [];
  return c;
}

export async function startApp() {
  const dir = await tempDir('tree-app-ui-');
  for (const f of ['app', 'src', 'migrations', 'scripts', 'wrangler.jsonc', 'package.json']) await cp(join(root, f), join(dir, f), { recursive: true });
  await symlink(join(root, 'node_modules'), join(dir, 'node_modules'), 'junction');
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false', CI: '1' };
  const run = async (args) => {
    const p = start(process.execPath, args, { cwd: dir, env });
    if (await p.done) throw new Error(`${args.join(' ')} failed:\n${p.log}`);
  };
  const wrangler = join('node_modules', 'wrangler', 'bin', 'wrangler.js');
  await run(['scripts/build.mjs']);
  await run([wrangler, 'd1', 'migrations', 'apply', 'DB', '--local']);
  const [port, inspector] = [await freePort(), await freePort()];
  const base = `http://127.0.0.1:${port}`;
  let server;
  const serve = async () => {
    server = start(process.execPath, [wrangler, 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(inspector)], { cwd: dir, env });
    try {
      await until(() => fetch(`${base}/api/me`).then((r) => r.ok, () => false), `the test server\n${server.log}`, 60000);
    } catch (err) {
      stop(server);
      throw new Error(`${err.message}\n${server.log}`);
    }
  };
  await serve();
  return {
    base,
    dir, // the throwaway copy, for tests that run the project's own scripts in it
    // Pulls the plug in the middle of whatever is going on, and starts again on the same database.
    async crash() {
      stop(server);
      await server.done;
    },
    serve,
    // Runs SQL straight on the throwaway database, and returns the rows of the last statement.
    async sql(command) {
      const p = start(process.execPath, [wrangler, 'd1', 'execute', 'DB', '--local', '--json', '--command', command], { cwd: dir, env });
      let out = '';
      p.stdout.on('data', (d) => { out += d; });
      if (await p.done) throw new Error(`SQL failed: ${p.log}`);
      return JSON.parse(out.slice(out.indexOf('['))).at(-1).results;
    },
    async close() {
      stop(server);
      await server.done;
      await removeTemp(dir);
    },
  };
}

export async function startBrowser(path = findBrowser()) {
  const profile = await tempDir('tree-app-browser-');
  const proc = start(path, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions', '--password-store=basic', '--use-mock-keychain',
    '--force-prefers-reduced-motion',
    // Keep drawing: a headless window counts as hidden after a while, and the app redraws on animation frames.
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-features=CalculateNativeWinOcclusion,MacWebContentsOcclusion',
    'about:blank',
  ]);
  const file = join(profile, 'DevToolsActivePort');
  const [port, wsPath] = (await until(() => readFile(file, 'utf8').then((t) => t.includes('\n') && t, () => ''), 'the browser to start', 30000)).trim().split('\n');
  const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('Could not reach the browser.')); });
  let last = 0;
  const waiting = new Map();
  const sessions = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.reject(new Error(`${w.method}: ${m.error.message}`));
      else w?.resolve(m.result);
    } else sessions.get(m.sessionId)?.(m.method, m.params);
  };
  const send = (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
    const id = ++last;
    // A stuck page fails the test instead of hanging the whole run.
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`${method} got no answer in 20 seconds`)); }, 20000);
    waiting.set(id, { method, resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  return {
    // A fresh, separate window (own cookies) signed in with `client`'s session.
    async page(base, client, { width = 1280, height = 900, mobile = false } = {}) {
      const { browserContextId } = await send('Target.createBrowserContext');
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId, width, height });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const page = new Page((method, params) => send(method, params, sessionId), base);
      sessions.set(sessionId, (method, params) => page.event(method, params));
      await page.init({ width, height, mobile, cookie: client?.cookie });
      page.dispose = () => send('Target.disposeBrowserContext', { browserContextId });
      return page;
    },
    async close() {
      ws.close();
      stop(proc);
      await proc.done;
      await removeTemp(profile);
    },
  };
}

const KEYS = { Escape: 27, Enter: 13, Tab: 9, Delete: 46, Backspace: 8, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, ' ': 32 };
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

class Page {
  constructor(send, base) {
    this.send = send;
    this.base = base;
    this.errors = []; // uncaught errors in the page
    this.outside = []; // addresses outside the app that the page asked for
    this.saves = 0; // saves the page sent
    this.failSaves = ''; // to make saves fail: 'offline', 'server', or 'lost' (saved, but the answer never arrives)
    this.failNext = {}; // other requests to make fail, e.g. { 'restore-photo': 'offline', restore: 'lost' }; each fails once
    this.saveDelay = 0; // milliseconds before a save is sent, to act while it's under way
    this.geo = null; // made-up answer for address lookups
    this.leaveWarnings = 0; // "Leave site?" warnings shown
    this.stay = true; // answer to them
    this.unanswered = new Map(); // requests still waiting for an answer, for error messages
    this.n = 0;
  }

  async init({ width, height, mobile, cookie }) {
    await Promise.all(['Page.enable', 'Runtime.enable', 'Network.enable', 'DOM.enable'].map((m) => this.send(m)));
    await this.send('Network.setBypassServiceWorker', { bypass: true });
    await this.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    if (mobile) await this.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    this.cookie = cookie;
    if (cookie) {
      const [name, ...value] = cookie.split('=');
      await this.send('Network.setCookie', { name, value: value.join('='), url: this.base, httpOnly: true });
    }
  }

  event(method, p) {
    if (method === 'Runtime.exceptionThrown') this.errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text);
    if (method === 'Page.javascriptDialogOpening') {
      if (p.type === 'beforeunload') this.leaveWarnings++;
      this.send('Page.handleJavaScriptDialog', { accept: !this.stay }).catch(() => {});
    }
    if (method === 'Network.requestWillBeSent') this.unanswered.set(p.requestId, `${p.request.method} ${p.request.url.replace(this.base, '')}`);
    if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') this.unanswered.delete(p.requestId);
    if (method === 'Fetch.requestPaused') {
      this.request(p).catch((err) => { if (!/Invalid InterceptionId/.test(err.message)) this.errors.push(`Test harness: ${err.message} (${p.request.url})`); });
    }
  }

  async request({ requestId, request, responseStatusCode }) {
    if (responseStatusCode) {
      this.lostStatus = responseStatusCode; // what the server really did
      return this.send('Fetch.failRequest', { requestId, errorReason: 'ConnectionReset' });
    }
    const url = new URL(request.url);
    const answer = (code, type, body) => this.send('Fetch.fulfillRequest', {
      requestId, responseCode: code, body,
      responseHeaders: [{ name: 'content-type', value: type }, { name: 'access-control-allow-origin', value: '*' }, { name: 'access-control-allow-headers', value: '*' }],
    });
    if (url.origin === this.base || !/^https?:$/.test(url.protocol)) {
      if (url.pathname === '/api/save') {
        this.saves++;
        if (this.saveDelay) await sleep(this.saveDelay);
        if (this.failSaves === 'offline') return this.send('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' });
        if (this.failSaves === 'lost') {
          const res = await fetch(request.url, { method: 'POST', body: request.postData, headers: { 'content-type': 'application/json', 'x-app': '1', cookie: this.cookie } });
          this.lostStatus = res.status; // what the server really did
          return this.send('Fetch.failRequest', { requestId, errorReason: 'ConnectionReset' });
        }
        if (this.failSaves === 'server') return answer(500, 'application/json', Buffer.from('{"error":"Test: the server had a problem."}').toString('base64'));
      }
      const path = url.pathname.slice(5);
      const how = this.failNext[path];
      if (how) {
        delete this.failNext[path];
        if (how === 'offline') return this.send('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' });
        // 'lost': the server does it, but the answer never arrives.
        return this.send('Fetch.continueRequest', { requestId, interceptResponse: true });
      }
      return this.send('Fetch.continueRequest', { requestId });
    }
    this.outside.push(url.hostname);
    if (url.hostname === 'nominatim.openstreetmap.org') return answer(200, 'application/json', Buffer.from(JSON.stringify(this.geo ? [this.geo] : [])).toString('base64'));
    if (/tile|arcgisonline/.test(url.hostname)) return answer(200, 'image/png', PIXEL);
    return this.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
  }

  // Runs a function in the page and returns its result.
  async run(fn, ...args) {
    const r = await this.send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: false });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }

  // Waits until a function in the page returns something truthy (also across page loads).
  wait(what, fn, ...args) {
    return until(() => this.run(fn, ...args).catch(() => false), what);
  }

  // Loads a screen from scratch and waits for the company data.
  async open(hash) {
    // A window that just closed is still stepping the browser history back; let that finish.
    await this.wait('the last window to finish closing', () => Boolean(document.querySelector('dialog.sheet[open]')) || !history.state?.sheet);
    await this.send('Page.navigate', { url: `${this.base}/?n=${++this.n}${hash}` });
    await this.wait(`${hash} to load`, (n) => location.search === `?n=${n}` && document.querySelector('.toolbar nav') && document.querySelector('#view > *')
      && !document.querySelector('#view .empty [data-act=refresh]') && document.fonts.status === 'loaded', this.n).catch(async (err) => {
      const seen = await this.run(async () => {
        const frames = await Promise.race([new Promise((r) => requestAnimationFrame(() => r('yes'))), new Promise((r) => setTimeout(() => r('NO'), 1000))]);
        return `${location.href} drawing:${frames} ${document.visibilityState} fonts:${document.fonts.status}\n${document.body.innerText.slice(0, 400)}`;
      }).catch((e) => e.message);
      throw new Error(`${err.message}\nPage: ${seen}\nUnanswered: ${[...this.unanswered.values()].join(', ') || 'none'}\nErrors: ${this.errors.join('\n') || 'none'}`);
    });
  }

  has(selector) {
    return this.run((s) => Boolean(document.querySelector(s)), selector);
  }

  // The middle of an element, once it's on screen, still, and nothing covers it.
  async spot(selector, text = '') {
    return this.wait(`${selector}${text ? ` “${text}”` : ''} to be clickable`, async (s, t) => {
      const el = [...document.querySelectorAll(s)].find((e) => e.getClientRects().length && (!t || e.textContent.includes(t)));
      if (!el || el.disabled) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const at = () => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
      const before = at();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const p = at();
      const top = document.elementFromPoint(p.x, p.y);
      return p.x === before.x && p.y === before.y && top && (el.contains(top) || top.closest('label')?.contains(el)) && p;
    }, selector, text);
  }

  async clickAt(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (const type of ['mousePressed', 'mouseReleased']) await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }

  async click(selector, text = '') {
    const { x, y } = await this.spot(selector, text);
    await this.clickAt(x, y);
  }

  // Replaces a field's text by really typing (and deleting) in it.
  async fill(selector, text) {
    await this.click(selector);
    await this.run((s) => document.querySelector(s).select(), selector);
    if (text) await this.send('Input.insertText', { text });
    else await this.key('Delete');
    await this.wait(`${selector} to hold “${text}”`, (s, t) => document.querySelector(s)?.value === t, selector, text);
  }

  // Picks a dropdown option, or sets a date or time, the way the browser reports it.
  choose(selector, value) {
    return this.run((s, v) => {
      const el = document.querySelector(s);
      el.focus();
      el.value = v;
      if (el.value !== v) throw new Error(`${s} can’t be ${v}`);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, selector, value);
  }

  async key(key, { shift = false } = {}) {
    const base = { key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: KEYS[key], modifiers: shift ? 8 : 0 };
    const text = { Enter: '\r', ' ': ' ' }[key];
    await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  back() {
    return this.run(() => { history.back(); });
  }

  async upload(selector, file) {
    const { root: doc } = await this.send('DOM.getDocument');
    const { nodeId } = await this.send('DOM.querySelector', { nodeId: doc.nodeId, selector });
    await this.send('DOM.setFileInputFiles', { nodeId, files: [file] });
  }

  // What a screen reader is told: every control and dialog with its role, name and description.
  async controls() {
    const { nodes } = await this.send('Accessibility.getFullAXTree');
    const roles = ['button', 'link', 'textbox', 'searchbox', 'spinbutton', 'combobox', 'checkbox', 'radio', 'dialog', 'alertdialog', 'Date', 'InputTime'];
    return nodes.filter((n) => !n.ignored && roles.includes(n.role?.value))
      .map((n) => ({ role: n.role.value, name: n.name?.value || '', description: n.description?.value || '' }));
  }

  // Fields under `selector` whose outline has less than the 3:1 contrast WCAG AA asks,
  // against what's inside the field or around it.
  faintFields(selector) {
    return this.run((sel) => {
      const rgb = (c) => c.match(/[\d.]+/g).map(Number);
      const light = (c) => {
        const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const ratio = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
      const around = (el) => {
        for (let n = el; n; n = n.parentElement) {
          const c = rgb(getComputedStyle(n).backgroundColor);
          if ((c[3] ?? 1) === 1) return c.slice(0, 3);
        }
        return [255, 255, 255];
      };
      return [...document.querySelector(sel).querySelectorAll('input:not([type=checkbox], [type=radio], [type=file], [type=hidden]), select, textarea')]
        .filter((el) => el.getClientRects().length && !el.closest('.map-search')) // the map's search floats in a shadowed box
        .flatMap((el) => {
          const s = getComputedStyle(el);
          const line = rgb(s.borderTopColor);
          const worst = Math.min(ratio(line.slice(0, 3), around(el)), ratio(line.slice(0, 3), around(el.parentElement)));
          return parseFloat(s.borderTopWidth) >= 1 && (line[3] ?? 1) === 1 && worst >= 3 ? [] : [`${el.name || el.id || el.type} (${worst.toFixed(2)}:1)`];
        });
    }, selector);
  }

  // Text (and placeholders and field values) under `selector` with less contrast than WCAG AA asks:
  // 4.5:1, or 3:1 for large text. Measured on flat background colors.
  lowContrast(selector) {
    return this.run((sel) => {
      const parse = (c) => { const [r, g, b, a = 1] = c.match(/[\d.]+/g).map(Number); return [r, g, b, a]; };
      const over = (f, g) => [0, 1, 2].map((i) => f[i] * f[3] + g[i] * (1 - f[3])).concat(1);
      const light = (c) => {
        const [r, g, b] = c.slice(0, 3).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const behind = (el) => {
        const layers = [];
        for (let n = el; n; n = n.parentElement) {
          const c = parse(getComputedStyle(n).backgroundColor);
          if (c[3]) layers.unshift(c);
          if (c[3] === 1) break;
        }
        return layers.reduce((under, c) => over(c, under), [255, 255, 255, 1]);
      };
      const bad = [];
      const check = (el, color, what) => {
        const s = getComputedStyle(el);
        const bg = behind(el);
        const [hi, lo] = [light(over(parse(color), bg)), light(bg)].sort((a, b) => b - a);
        const px = parseFloat(s.fontSize);
        const need = px >= 24 || (px >= 18.66 && Number(s.fontWeight) >= 700) ? 3 : 4.5;
        const ratio = (hi + 0.05) / (lo + 0.05);
        if (ratio < need) bad.push(`${what} (${ratio.toFixed(2)}:1)`);
      };
      const seen = (el) => el.getClientRects().length && !el.closest(':disabled, .sr, option');
      const root = document.querySelector(sel);
      const text = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (text.nextNode()) {
        const el = text.currentNode.parentElement;
        const t = text.currentNode.nodeValue.trim();
        if (t && seen(el)) check(el, getComputedStyle(el).color, t.slice(0, 40));
      }
      for (const el of root.querySelectorAll('input, textarea, select')) {
        if (!seen(el)) continue;
        check(el, getComputedStyle(el).color, `field ${el.name || el.id}`);
        if (el.placeholder) check(el, getComputedStyle(el, '::placeholder').color, `placeholder ${el.placeholder.slice(0, 30)}`);
      }
      return bad;
    }, selector);
  }

  async screenshot() {
    return Buffer.from((await this.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
  }
}
