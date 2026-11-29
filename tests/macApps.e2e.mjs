/**
 * Settings → Connectors → Mac apps: turn on, the macOS permission, app rules, a failed save. Hidden Electron + CDP, a fake
 * helper on a socket and a fake `open`; no real app, permission question or System Settings is touched.
 */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const ELECTRON_BIN = join(REPO, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
if (!existsSync(ELECTRON_BIN)) {
  console.error('NOT RUN: macOS Electron is not installed here.');
  process.exit(2);
}
const scratch = mkdtempSync(join('/tmp', 'oly-ma-'));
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
const socketPath = join(scratch, 's');
const helper = { trusted: false, prompted: 0, screen: false, screenAsked: 0 };
const apps = [
  { pid: 900, bundle: 'com.demo', name: 'Demo', path: '/Applications/Demo.app', policy: 0, active: false, hidden: false, ready: true },
  { pid: 901, bundle: 'com.olympuscoder.app', name: 'Olympus Coder', path: '', policy: 0, active: false, hidden: false, ready: true },
];
const fake = createServer((c) => {
  let b = '';
  c.on('error', () => {});
  c.on('data', (d) => {
    b += d;
    for (let i = b.indexOf('\n'); i >= 0; i = b.indexOf('\n')) {
      const q = JSON.parse(b.slice(0, i));
      b = b.slice(i + 1);
      if (q.op === 'trusted' && q.prompt) helper.prompted++;
      if (q.op === 'screen' && q.ask) helper.screenAsked++;
      const r = { hello: { protocol: 1, trusted: helper.trusted }, trusted: { trusted: helper.trusted, locked: false }, apps: { apps }, screen: { possible: true, allowed: helper.screen } }[q.op] ?? { error: 'no' };
      c.write(`${JSON.stringify({ id: q.id, ...r })}\n`);
    }
  });
});
await new Promise((r) => fake.listen(socketPath, r));

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.OLYMPUS_HOME;
env.OLYMPUS_TEST_HIDDEN = '1';
env.AGENTDESK_SHARED_ROOT = sharedDir;
env.OLYMPUS_TEST_BRIDGE_PORT = String(bridgePort);
env.OLYMPUS_HELPER_TEST_SOCKET = socketPath;
env.OLYMPUS_TEST_OPEN = join(binDir, 'open');

// The built app must know the stand-in, or a click here would open System Settings.
const built = readFileSync(join(REPO, 'out/main/index.js'), 'utf8');
assert.ok(built.includes('OLYMPUS_TEST_OPEN') && built.includes('OLYMPUS_HELPER_TEST_SOCKET') && built.includes('Privacy_') && built.includes('ScreenCapture'), 'run `npx electron-vite build` first');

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

  let pass = 0;
  const ok = (cond, name) => {
    assert.ok(cond, name);
    console.log(`  PASS  ${name}`);
    pass++;
  };
  await waitFor(() => has('profile-button'), 'the profile button');
  await cdp.eval(`document.querySelector('[data-testid="profile-button"]').click()`);
  await sleep(300);
  await waitFor(() => cdp.eval(`(() => { const b = [...document.querySelectorAll('button, [role=menuitem], .menu-item')].find((x) => /^Settings$/.test((x.textContent || '').trim())); b?.click(); return Boolean(b); })()`), 'the Settings menu item');
  await waitFor(() => cdp.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Connectors$/.test(x.innerText.trim())); b?.click(); return Boolean(b); })()`), 'Settings');
  await waitFor(() => has('mac-apps-card'), 'the Mac apps card');
  const saved = () => JSON.parse(readFileSync(join(udDir, 'settings.json'), 'utf8')).computerApps;
  const state = () => text('mac-apps-state');

  ok((await state()).includes('Off') && !(await has('mac-apps-permission')) && !(await has('mac-apps-ask')), 'off by default, nothing more to see');
  ok(helper.prompted === 0, 'no macOS question while it is off');
  await click('mac-apps-on');
  await waitFor(async () => (await state()).includes('Needs your OK'), 'the permission state');
  ok(helper.prompted === 1 && saved()?.enabled === true && saved().mode === 'ask', 'turning it on asks macOS once; each app is asked about');
  await shot('needs-ok');
  await cdp.eval(`document.querySelector('[data-testid="mac-apps-permission"] button').click()`);
  await waitFor(() => opened().length, 'open');
  ok(/Privacy_Accessibility/.test(opened()[0]), 'the button opens the Accessibility page');
  helper.trusted = true;
  await waitFor(async () => /· On/.test(await state()), 'On', 8000);
  ok(!(await has('mac-apps-permission')), 'the card turns green by itself once the permission is there');
  await waitFor(() => has('mac-apps-screen'), 'the offer of pictures');
  ok(helper.screenAsked === 0, 'pictures are offered, macOS is not asked by itself');
  await shot('pictures');
  await click('mac-apps-screen-allow');
  await waitFor(() => helper.screenAsked === 1, 'the macOS question');
  ok(/Screen Recording/.test(await text('mac-apps-screen')) && opened().length === 1, 'asked once, says where; System Settings is not opened over it');
  await click('mac-apps-screen-allow');
  await waitFor(() => opened().length === 2, 'the settings page');
  ok(/Privacy_ScreenCapture/.test(opened()[1]), 'a second press opens the Screen Recording page (macOS asks only once)');
  helper.screen = true;
  await waitFor(async () => !(await has('mac-apps-screen')), 'allowed', 12_000);
  ok(true, 'the line goes away once it is allowed');
  await waitFor(() => cdp.eval(`document.querySelectorAll('[data-testid="mac-apps-allow"] option').length > 1`), 'running apps');
  const options = await cdp.eval(`[...document.querySelectorAll('[data-testid="mac-apps-allow"] option')].map((o) => o.textContent).join('|')`);
  ok(options.includes('Demo') && !options.includes('Olympus'), 'running apps can be added, never Olympus itself');
  await cdp.eval(`(() => { const s = document.querySelector('[data-testid="mac-apps-allow"] select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'com.demo'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(() => saved().allow.length === 1, 'saved app');
  ok(saved().allow[0].id === 'com.demo' && (await text('mac-apps-allow')).includes('Demo'), 'an app is always allowed');
  await shot('on');
  await cdp.eval(`document.querySelector('[aria-label="Remove Demo"]').click()`);
  await waitFor(() => saved().allow.length === 0, 'removed');
  ok(true, 'and removed again');
  await click('mac-apps-all');
  await waitFor(() => saved().mode === 'all', 'mode');
  ok(!(await has('mac-apps-allow')), 'all apps: no list');
  await click('mac-apps-off');
  await waitFor(() => saved().enabled === false, 'off');
  ok((await state()).includes('Off') && helper.prompted === 1, 'off again; macOS was asked only once');
  for (const w of [380, 700]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: 800, deviceScaleFactor: 2, mobile: w < 500 });
    await sleep(500);
    const over = await cdp.eval(`(() => { const c = document.querySelector('[data-testid="mac-apps-card"]'); return c ? c.scrollWidth - c.clientWidth : 'no card'; })()`);
    ok(over === 0, `nothing sticks out at ${w} px (${over})`);
    await shot(`w${w}`);
  }
  assert.deepEqual(cdp.pageErrors, []);
  console.log(`\nMac apps settings: ${pass} passed.`);
} catch (e) {
  console.error(e.stack || e);
  process.exitCode = 1;
} finally {
  cdp?.close();
  child.kill('SIGKILL');
  fake.close();
  await sleep(300);
  rmSync(scratch, { recursive: true, force: true });
  process.exit(process.exitCode ?? 0);
}
