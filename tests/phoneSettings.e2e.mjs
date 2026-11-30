/**
 * Settings on a phone: there is always a way out. The real phone page (remote.html, served by a hidden app on
 * loopback), a headless Chrome with a phone's size and notch. Nothing leaves this computer: no relay, no Wi-Fi.
 *   npx electron-vite build && node tests/phoneSettings.e2e.mjs        (SHOTS=<folder> keeps pictures)
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = process.env.REPO ?? dirname(dirname(fileURLToPath(import.meta.url)));
const ELECTRON_BIN = join(REPO, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
const CACHE = join(homedir(), 'Library/Caches/ms-playwright');
const SHELL = (existsSync(CACHE) ? readdirSync(CACHE) : [])
  .filter((d) => d.startsWith('chromium_headless_shell-'))
  .sort()
  .reverse()
  .map((d) => join(CACHE, d, 'chrome-headless-shell-mac-arm64/chrome-headless-shell'))
  .find((p) => existsSync(p));
if (!existsSync(ELECTRON_BIN) || !SHELL) {
  console.error('NOT RUN: macOS Electron or the headless Chrome (ms-playwright) is not installed here.');
  process.exit(2);
}

const scratch = mkdtempSync(join(tmpdir(), 'olympus-phone-settings-'));
const ud = join(scratch, 'ud');
const shared = join(scratch, 'shared');
for (const d of [ud, shared]) mkdirSync(d, { recursive: true });
const base = 21_000 + Math.floor(Math.random() * 3000);
const [appPort, phonePort, webPort, bridgePort] = [base, base + 1, base + 2, base + 3];
writeFileSync(
  join(ud, 'settings.json'),
  JSON.stringify({
    onboarded: true, uiMode: 'code', sharedRoot: shared, migratedFromAgents: true, customAgents: [], connectors: [], seededConnectors: ['chrome-devtools'],
    updateMode: 'off', profile: { name: 'Test' }, remote: { enabled: true, lan: false, port: phonePort, relayUrl: 'http://127.0.0.1:9' },
  }),
);
writeFileSync(join(shared, 'projects.json'), '[]');
const env = { ...process.env, OLYMPUS_TEST_HIDDEN: '1', AGENTDESK_SHARED_ROOT: shared, OLYMPUS_TEST_BRIDGE_PORT: String(bridgePort), OLYMPUS_TEST_OPEN: '/usr/bin/true' };
delete env.ELECTRON_RUN_AS_NODE;
delete env.OLYMPUS_HOME;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, ms = 20_000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(120);
  }
  throw new Error(`Timeout waiting for ${label}${last ? `: ${last.message}` : ''}`);
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
  }
  async open() {
    await new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = rej;
    });
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) p?.reject(new Error(m.error.message));
        else p?.resolve(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') this.errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    };
    await this.send('Runtime.enable');
    await this.send('Page.enable');
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result?.value;
  }
}

const PHONES = [
  // iPhone home-screen app: the page runs under the status bar (translucent).
  { name: 'iPhone, home screen', w: 393, h: 852, top: 59, bottom: 34, left: 0, right: 0, ios: true },
  // What iOS really reports there: the page is told it is shorter than the screen by the status bar.
  { name: 'iPhone, home screen, short page', w: 393, h: 793, screenH: 852, top: 59, bottom: 34, left: 0, right: 0, ios: true },
  { name: 'iPhone, home screen, sideways', w: 852, h: 393, top: 0, bottom: 21, left: 59, right: 59, ios: true },
  { name: 'iPhone SE, home screen', w: 375, h: 667, top: 20, bottom: 0, left: 0, right: 0, ios: true },
  { name: 'small phone, sideways', w: 667, h: 375, top: 0, bottom: 0, left: 0, right: 0, ios: true },
  { name: 'iPhone, Safari', w: 393, h: 720, top: 0, bottom: 0, left: 0, right: 0 },
  { name: 'Android, edge to edge', w: 412, h: 915, top: 24, bottom: 24, left: 0, right: 0 },
  { name: 'iPad, home screen', w: 820, h: 1180, top: 24, bottom: 20, left: 0, right: 0, ios: true },
];
let passed = 0;
let failed = 0;
const test = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(e.message).split('\n')[0]}`);
  }
};

const app = spawn(ELECTRON_BIN, [REPO, `--remote-debugging-port=${appPort}`, `--user-data-dir=${ud}`], { env, stdio: 'ignore' });
let chrome;
try {
  const target = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${appPort}/json/list`)).json()).find((t) => t.type === 'page' && t.url.includes('index.html')), 'the app');
  const mac = new Cdp(target.webSocketDebuggerUrl);
  await mac.open();
  await waitFor(() => mac.eval(`Boolean(window.desk)`), 'the app bridge');
  const PASSWORD = 'phone-test-pass-1';
  await mac.eval(`window.desk.invoke('lock.setPassword', null, '${PASSWORD}')`);
  const paired = await mac.eval(`window.desk.invoke('remote.pair')`);
  const code = paired?.pairing?.code ?? paired?.code ?? (await mac.eval(`window.desk.invoke('remote.status')`))?.pairing?.code;
  assert.ok(code, `no pairing code: ${JSON.stringify(paired)}`);
  const pair = await fetch(`http://127.0.0.1:${phonePort}/api/pair`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-olympus': '1' }, body: JSON.stringify({ code, password: PASSWORD, name: 'Test phone' }) });
  const { token } = await pair.json();
  assert.ok(token, 'paired');

  chrome = spawn(SHELL, [`--remote-debugging-port=${webPort}`, `--user-data-dir=${join(scratch, 'chrome')}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  await waitFor(async () => (await fetch(`http://127.0.0.1:${webPort}/json/version`)).ok, 'headless Chrome');

  for (const ph of PHONES) {
    const t = await (await fetch(`http://127.0.0.1:${webPort}/json/new?about:blank`, { method: 'PUT' })).json();
    const c = new Cdp(t.webSocketDebuggerUrl);
    await c.open();
    await c.send('Emulation.setDeviceMetricsOverride', { width: ph.w, height: ph.h, deviceScaleFactor: 2, mobile: true, screenWidth: ph.w, screenHeight: ph.screenH ?? ph.h });
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await c.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: ph.top, bottom: ph.bottom, left: ph.left, right: ph.right, topMax: ph.top, bottomMax: ph.bottom, leftMax: ph.left, rightMax: ph.right } });
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('olympus.remoteToken', ${JSON.stringify(token)});${ph.ios ? `Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true });` : ''}` });
    await c.send('Page.navigate', { url: `http://127.0.0.1:${phonePort}/` });
    await waitFor(() => c.eval(`Boolean(document.querySelector('.app'))`), `${ph.name}: the page`);
    await sleep(900);
    const has = (sel) => c.eval(`Boolean(document.querySelector(${JSON.stringify(sel)}))`);
    const openSettings = async () => {
      await waitFor(async () => {
        if (await has('[data-testid="settings-modal"]')) return true;
        await c.eval(`document.querySelector('[data-testid="sidebar-show"]')?.click()`);
        await sleep(250);
        await c.eval(`document.querySelector('[data-testid="profile-button"]')?.click()`);
        await sleep(250);
        await c.eval(`[...document.querySelectorAll('button, [role=menuitem], .menu-item')].find((x) => /^Settings$/.test((x.textContent || '').trim()))?.click()`);
        await sleep(350);
        return has('[data-testid="settings-modal"]');
      }, `${ph.name}: Settings`);
      await sleep(300);
    };
    /** A finger tap at the middle of the element: a covered or unreachable one does not react. */
    const tap = async (sel) => {
      const p = await c.eval(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
      await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(450);
    };
    const tag = ph.name;
    await openSettings();
    if (process.env.SHOTS) {
      const s = await c.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(process.env.SHOTS, `${tag.replace(/\W+/g, '-')}.png`), Buffer.from(s.data, 'base64'));
    }
    const box = await c.eval(`(() => { const e = document.querySelector('[data-testid="settings-close"]'); const r = e.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2; return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, hit: e.contains(document.elementFromPoint(x, y)), vw: innerWidth, vh: innerHeight }; })()`);
    const at = `✕ at ${Math.round(box.l)},${Math.round(box.t)}–${Math.round(box.r)},${Math.round(box.b)} of ${box.vw}×${box.vh}, notch ${ph.top}/${ph.right}/${ph.bottom}/${ph.left}`;
    await test(`${tag}: the close button is on the screen, clear of the status bar and notch`, () => {
      assert.ok(box.hit, `covered; ${at}`);
      assert.ok(box.t >= ph.top && box.r <= box.vw - ph.right && box.l >= ph.left && box.b <= box.vh - ph.bottom, at);
    });
    await test(`${tag}: it is big enough for a finger (44 px)`, () => assert.ok(box.w >= 44 && box.h >= 44, `${Math.round(box.w)}×${Math.round(box.h)}`));
    await test(`${tag}: a tap closes Settings`, async () => {
      await tap('[data-testid="settings-close"]');
      assert.ok(!(await has('[data-testid="settings-modal"]')), 'still open');
    });
    await test(`${tag}: the last tab can be reached and Settings still closes from there`, async () => {
      await openSettings();
      await c.eval(`(() => { const b = [...document.querySelectorAll('.settings-nav button')].at(-1); b.scrollIntoView(); b.click(); })()`);
      await sleep(500);
      await tap('[data-testid="settings-close"]');
      assert.ok(!(await has('[data-testid="settings-modal"]')), 'still open');
    });
    await test(`${tag}: nothing sticks out sideways`, async () => {
      await openSettings();
      const o = await c.eval(`(() => { const m = document.querySelector('[data-testid="settings-modal"]'); const r = m.getBoundingClientRect(); return { l: r.left, r: r.right, b: r.bottom, over: document.documentElement.scrollWidth - innerWidth, vw: innerWidth, vh: innerHeight }; })()`);
      assert.ok(o.over <= 0 && o.l >= 0 && o.r <= o.vw + 0.5 && o.b <= (ph.screenH ?? o.vh) + 0.5, JSON.stringify(o));
    });
    await test(`${tag}: no page errors`, () => assert.deepEqual(c.errors, []));
    await fetch(`http://127.0.0.1:${webPort}/json/close/${t.id}`);
  }
} catch (e) {
  failed++;
  console.error(`FAIL  ${e.stack ?? e}`);
} finally {
  chrome?.kill('SIGKILL');
  app.kill();
  await sleep(1200);
  app.kill('SIGKILL');
  rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
