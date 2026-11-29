/**
 * Settings → Connectors, the Olympus Chrome Extension card: the Chrome Web Store button, the folder steps behind it, and
 * what the card says about an old extension. Hidden Electron + CDP; a fake `open` stands in for Chrome and the browser.
 */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const ELECTRON_BIN = join(REPO, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
if (!existsSync(ELECTRON_BIN)) {
  console.error('NOT RUN: macOS Electron is not installed here.');
  process.exit(2);
}
const scratch = mkdtempSync(join(tmpdir(), 'olympus-chrome-store-e2e-'));
const udDir = join(scratch, 'ud');
const sharedDir = join(scratch, 'shared');
const binDir = join(scratch, 'bin');
for (const d of [udDir, sharedDir, binDir]) mkdirSync(d, { recursive: true });
const openLog = join(scratch, 'open.log');
const fakeOpen = (code) => writeFileSync(join(binDir, 'open'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${openLog}'\nexit ${code}\n`, { mode: 0o755 });
fakeOpen(0);
writeFileSync(join(udDir, 'settings.json'), JSON.stringify({ onboarded: true, uiMode: 'code', sharedRoot: sharedDir, migratedFromAgents: true, customAgents: [], profile: { name: 'Test' } }));
writeFileSync(join(sharedDir, 'projects.json'), '[]');
const cdpPort = 19950 + Math.floor(Math.random() * 200);
const bridgePort = 20250 + Math.floor(Math.random() * 200);
const STORE = 'https://chromewebstore.google.com/detail/pnnfodplajfpoicpheoalahclkfoopnl';

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.OLYMPUS_HOME;
env.OLYMPUS_TEST_HIDDEN = '1';
env.AGENTDESK_SHARED_ROOT = sharedDir;
env.OLYMPUS_TEST_BRIDGE_PORT = String(bridgePort);
env.OLYMPUS_TEST_OPEN = join(binDir, 'open');

// The built app must know the stand-in, or a click here would open the user's own Chrome.
assert.ok(readFileSync(join(REPO, 'out/main/index.js'), 'utf8').includes('OLYMPUS_TEST_OPEN'), 'run `npx electron-vite build` first');

const child = spawn(
  ELECTRON_BIN,
  [REPO, `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${udDir}`],
  { env, stdio: ['ignore', 'pipe', 'pipe'] },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (e) {
      lastErr = e;
    }
    await sleep(150);
  }
  throw new Error(`Timeout waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`);
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.consoleErrors = [];
    this.pageErrors = [];
  }
  async connect() {
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.consoleErrors.push((msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.pageErrors.push(msg.params?.exceptionDetails?.text || 'Uncaught exception');
      }
    });
    await this.send('Runtime.enable');
    await this.send('Page.enable');
    await this.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

let cdp;
try {
  const target = await waitFor(async () => {
    const r = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
    if (!r.ok) return null;
    return (await r.json()).find((t) => t.type === 'page' && t.url.includes('index.html'));
  }, 'renderer page');

  cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.connect();
  await waitFor(() => cdp.eval(`(document.getElementById('root')?.innerText || '').length > 20`), 'UI');
  await cdp.eval(`document.getElementById('splash')?.remove()`);
  const has = (id) => cdp.eval(`Boolean(document.querySelector('[data-testid="${id}"]'))`);
  const text = (id) => cdp.eval(`document.querySelector('[data-testid="${id}"]')?.innerText ?? ''`);
  /** A real mouse click, so a covered or zero-size button fails. */
  const click = async (id) => {
    await cdp.eval(`document.querySelector('[data-testid="${id}"]').scrollIntoView({ block: 'center' })`);
    await sleep(150);
    const p = await cdp.eval(`(() => { const e = document.querySelector('[data-testid="${id}"]'); const r = e.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2; const hit = document.elementFromPoint(x, y); return { x, y, ok: e.contains(hit) }; })()`);
    assert.ok(p.ok, `${id} is covered`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await sleep(350);
  };
  const opened = () => (existsSync(openLog) ? readFileSync(openLog, 'utf8').trim().split('\n').filter(Boolean) : []);
  const shots = process.env.SHOTS;
  const shot = async (name) => shots && writeFileSync(join(shots, `${name}.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

  await waitFor(() => has('profile-button'), 'the profile button');
  await cdp.eval(`document.querySelector('[data-testid="profile-button"]').click()`);
  await sleep(300);
  await waitFor(() => cdp.eval(`(() => { const b = [...document.querySelectorAll('button, [role=menuitem], .menu-item')].find((x) => /^Settings$/.test((x.textContent || '').trim())); b?.click(); return Boolean(b); })()`), 'the Settings menu item');
  await waitFor(() => cdp.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Connectors$/.test(x.innerText.trim())); b?.click(); return Boolean(b); })()`), 'Settings');
  await waitFor(() => has('olympus-chrome-ext-card'), 'the card');
  assert.match(await text('olympus-chrome-ext-card'), /Not connected/);
  assert.match(await text('chrome-ext-install'), /Install from Chrome Web Store[\s\S]*Add to Chrome/);
  assert.equal(await has('chrome-ext-steps'), false, 'the long way is not in the way');
  await shot('1-not-connected');
  console.log('PASS  1. Not connected: one button, the folder steps are put away');

  await click('chrome-store-button');
  await waitFor(() => opened().length === 1, 'open');
  assert.deepEqual(opened(), [`-a Google Chrome ${STORE}`]);
  assert.doesNotMatch(await text('chrome-ext-install'), /Couldn/);
  console.log('PASS  2. The button opens the Web Store page in Chrome');

  await click('chrome-ext-folder-toggle');
  assert.match(await text('chrome-ext-steps'), /Developer mode[\s\S]*Load unpacked/);
  await shot('2-folder');
  await click('chrome-ext-folder-toggle');
  assert.equal(await has('chrome-ext-steps'), false);
  console.log('PASS  3. "Install from a folder instead" opens and closes the steps');

  for (const [w, h, mobile] of [[1280, 800, false], [760, 700, false], [390, 844, true]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await sleep(300);
    const r = await cdp.eval(`(() => { const c = document.querySelector('[data-testid="olympus-chrome-ext-card"]').getBoundingClientRect(); const bad = [...document.querySelectorAll('[data-testid="chrome-ext-install"] *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.right > c.right + 1 || b.left < c.left - 1); }).map((e) => e.tagName); return { bad, page: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
    assert.deepEqual(r, { bad: [], page: false }, `${w} px`);
    await shot(`3-width-${w}`);
  }
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  console.log('PASS  4. Nothing sticks out at 1280, 760 and 390 px');

  // 5. Connected: an old extension, then the one this app comes with.
  const bundled = JSON.parse(readFileSync(join(REPO, 'extensions/olympus-chrome/manifest.json'), 'utf8')).version;
  const connect = (version) =>
    new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: bridgePort, path: '/', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'MDEyMzQ1Njc4OWFiY2RlZg==', Origin: 'chrome-extension://pnnfodplajfpoicpheoalahclkfoopnl' } });
      req.on('upgrade', (_r, s) => {
        s.on('error', () => {});
        const body = Buffer.from(JSON.stringify({ type: 'hello', version, paused: false }));
        const mask = Buffer.from([5, 6, 7, 8]);
        s.write(Buffer.concat([Buffer.from([0x81, 0x80 | body.length]), mask, Buffer.from(body.map((b, k) => b ^ mask[k & 3]))]));
        resolve(s);
      });
      req.on('error', reject);
      req.end();
    });
  const old = await connect('0.3.0');
  await waitFor(async () => /Connected · v0\.3\.0/.test(await text('olympus-chrome-ext-card')), 'connected 0.3.0');
  assert.equal(await has('chrome-store-button'), false, 'nothing to install any more');
  assert.match(await text('chrome-ext-outdated'), new RegExp(`works best with version ${bundled.replaceAll('.', '\\.')}`));
  await shot('4-outdated');
  old.destroy();
  await waitFor(async () => /Not connected/.test(await text('olympus-chrome-ext-card')), 'gone');
  assert.equal(await has('chrome-store-button'), true);
  const now = await connect(bundled);
  await waitFor(async () => new RegExp(`Connected · v${bundled.replaceAll('.', '\\.')}`).test(await text('olympus-chrome-ext-card')), 'connected now');
  assert.equal(await has('chrome-ext-outdated'), false);
  await shot('5-connected');
  now.destroy();
  console.log('PASS  5. Connected: the button goes; an old version is said, the current one is not');

  assert.deepEqual(cdp.consoleErrors, []);
  assert.deepEqual(cdp.pageErrors, []);
  console.log('PASS  6. No console or page errors');
} finally {
  cdp?.close();
  try { child.kill('SIGKILL'); } catch {}
  try { execFileSync('pkill', ['-9', '-f', scratch], { stdio: 'ignore' }); } catch {}
  await sleep(250);
  rmSync(scratch, { recursive: true, force: true });
}
console.log('\n6 passed, 0 failed');
process.exit(0);
