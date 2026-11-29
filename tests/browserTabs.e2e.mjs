/**
 * E2E for the Olympus Chrome extension: the user's clicks on tabs and the agent's work never disturb each other.
 * The visible tab is the user's alone (also when both tabs are agent tabs), and a call without `tabId` stays in the
 * tab that session was working in, whatever the user looks at. The "user" acts through DevTools, not the extension.
 * A COPY of the extension on a test port, Chrome for Testing (headless), and the app's real bridge + tool code.
 * Run: node tests/browserTabs.e2e.mjs        (EXT_SRC=<dir> runs another extension copy)
 */
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const APP = dirname(dirname(fileURLToPath(import.meta.url)));
const CACHE = join(homedir(), 'Library/Caches/ms-playwright');
const CHROME = (existsSync(CACHE) ? readdirSync(CACHE) : [])
  .filter((d) => /^chromium-\d+$/.test(d))
  .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map((d) => join(CACHE, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'))
  .find(existsSync);
if (!CHROME) {
  console.error('NOT RUN: Chrome for Testing (ms-playwright) is not installed on this machine.');
  process.exit(2);
}
const PORT = 47894;
const TMP = mkdtempSync(join(tmpdir(), 'oly-ext-tabs-'));
const UD = join(TMP, 'userData');
const SHARED = join(TMP, 'shared');
for (const d of [UD, SHARED]) mkdirSync(d, { recursive: true });
process.env.AGENTDESK_SHARED_ROOT = SHARED;
writeFileSync(join(UD, 'settings.json'), JSON.stringify({ sharedRoot: SHARED, designVersion: 2 }));

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'electron') return { url: 'mock:electron', shortCircuit: true };
    if (spec.startsWith('@shared/')) spec = pathToFileURL(`${APP}/src/shared/${spec.slice(8)}.ts`).href;
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith('.') || spec.startsWith('file:')) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
  load(url, ctx, next) {
    if (url === 'mock:electron') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const app = { getPath: () => ${JSON.stringify(UD)}, getVersion: () => '0.3.10', isPackaged: false }; export const safeStorage = { isEncryptionAvailable: () => false }; export const shell = {};`,
      };
    }
    return next(url, ctx);
  },
});
const B = await import(`${APP}/src/main/browserBridge.ts`);
const T = await import(`${APP}/src/main/browserTools.ts`);
const toolAs = (session, n, a = {}) => T.handleBrowserTool(n, a, false, session);
const tool = (n, a = {}) => toolAs('chat-1', n, a);
const act = (action, tabId, rest = {}) => tool('browser_act', { action, tabId, ...rest });
const read = (tabId, rest = {}) => tool('browser_read', { tabId, ...rest });

const EXT = join(TMP, 'ext');
cpSync(process.env.EXT_SRC || join(APP, 'extensions/olympus-chrome'), EXT, { recursive: true });
const bg = readFileSync(join(EXT, 'background.js'), 'utf8');
assert.ok(bg.includes('const DEFAULT_PORT = 47819;'));
writeFileSync(join(EXT, 'background.js'), bg.replace('const DEFAULT_PORT = 47819;', `const DEFAULT_PORT = ${PORT};`));

const LOG = '<p>Log: <span id="log">none</span></p><script>const log = (s) => (document.getElementById("log").textContent = s);let n=0;</script>';
const work = (name) => `<title>${name}</title><h1>${name}</h1>${LOG}<button onclick="log('${name}-clicks='+(++n))">Count</button>
  <label>Notes <input oninput="log('${name}-typed='+this.value)"></label>
  <a href="/popup?from=${name}" target="_blank" style="position:fixed;left:10px;top:300px">Open in new tab</a>
  <button style="position:fixed;left:10px;top:350px" onclick="window.open('/popup?from=${name}-js','_blank')">Open by script</button>
  <button style="position:fixed;left:10px;top:400px" onclick="setTimeout(()=>window.open('/popup?from=${name}-late','_blank'),2200)">Open late</button>
  <div style="height:3000px"></div>`;
const PAGES = { '/a': work('A'), '/b': work('B'), '/c': work('C'), '/user': '<title>User</title>user page', '/user2': '<title>User2</title>user page 2', '/popup': '<title>Popup</title>popup page' };
const site = createServer((req, res) => {
  const html = PAGES[req.url.split('?')[0]];
  res.writeHead(html ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html ? `<!doctype html><body style="font:16px sans-serif">${html}</body>` : 'nope');
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${site.address().port}`;
await B.startBrowserBridge(() => {}, PORT);
assert.equal(B.browserBridgeStatus().port, PORT, 'test port free');
const PROFILE = join(TMP, 'profile');
const chrome = spawn(
  CHROME,
  ['--headless=new', `--user-data-dir=${PROFILE}`, `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--window-size=1280,900', 'about:blank'],
  { stdio: 'ignore' },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
const fails = [];
async function test(name, fn) {
  try {
    await fn();
    pass++;
    console.log(`PASS  ${name}`);
  } catch (e) {
    fails.push(name);
    console.log(`FAIL  ${name}\n      ${String(e.message).slice(0, 700).split('\n').join('\n      ')}`);
  }
}

// ── The "user": DevTools over the browser's own websocket ──
let devtools = '';
let sock;
let seq = 0;
const waiting = new Map();
const cdp = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    sock.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
async function connectDevtools() {
  for (let i = 0; i < 60 && !existsSync(join(PROFILE, 'DevToolsActivePort')); i++) await sleep(100);
  const [port, path] = readFileSync(join(PROFILE, 'DevToolsActivePort'), 'utf8').trim().split('\n');
  devtools = `http://127.0.0.1:${port}`;
  sock = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((r, j) => ((sock.onopen = r), (sock.onerror = j)));
  sock.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error) w.reject(new Error(m.error.message));
    else w.resolve(m.result);
  };
}
/** Runs code in the extension's worker: how the test sees tabs as Chrome has them, and presses "Cmd+T" for the user. */
let swSession = '';
async function inWorker(expression) {
  if (!swSession) {
    const { targetInfos } = await cdp('Target.getTargets');
    const sw = targetInfos.find((t) => t.type === 'service_worker' && t.url === `chrome-extension://${B.OLYMPUS_EXTENSION_ID}/background.js`);
    swSession = (await cdp('Target.attachToTarget', { targetId: sw.targetId, flatten: true })).sessionId;
    await inWorker('self.__acts = []; chrome.tabs.onActivated.addListener((i) => self.__acts.push(i.tabId)); 1');
  }
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, swSession);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
const tabsNow = () => inWorker('chrome.tabs.query({}).then((l) => l.map(({ id, url, pendingUrl, active, groupId, windowId }) => ({ id, url: url || pendingUrl, active, groupId, windowId })))');
const tabById = async (id) => (await tabsNow()).find((t) => t.id === id);
const visible = async () => (await tabsNow()).find((t) => t.active)?.id;
const idByUrl = async (path) => (await tabsNow()).find((t) => t.url === `${BASE}${path}`)?.id;
/** Every tab that came to the front since the last call: catches a tab that only flashed up. */
const activations = () => inWorker('self.__acts.splice(0)');
async function userOpens(path) {
  await cdp('Target.createTarget', { url: `${BASE}${path}` });
  for (let i = 0; i < 30; i++) {
    const id = await idByUrl(path);
    if (id) return (await sleep(200), id);
    await sleep(100);
  }
  throw new Error(`user tab did not open: ${JSON.stringify(await tabsNow())}`);
}
const targetOf = async (tabId) => {
  const url = (await tabById(tabId)).url;
  return (await cdp('Target.getTargets')).targetInfos.find((t) => t.type === 'page' && t.url === url).targetId;
};
async function userClicksTab(tabId) {
  await cdp('Target.activateTarget', { targetId: await targetOf(tabId) });
  await sleep(250);
  assert.equal(await visible(), tabId, 'test setup: the user switched tabs');
  await activations();
}
async function userClicksInPage(tabId, x, y) {
  const { sessionId } = await cdp('Target.attachToTarget', { targetId: await targetOf(tabId), flatten: true });
  for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, sessionId);
  await sleep(700);
  await cdp('Target.detachFromTarget', { sessionId }).catch(() => {});
}
const closeTab = (id) => inWorker(`chrome.tabs.remove(${id}).then(() => 1)`);

const open = async (p, session = 'chat-1') => Number((await toolAs(session, 'browser_open', { url: `${BASE}${p}` })).match(/\[(\d+)\]/)?.[1]);
const refOf = (out, label) => Number(out.match(new RegExp(`^\\[(\\d+)\\] <[^>]*> ${label}`, 'm'))?.[1]) || null;
const logOf = async (tabId) => (await read(tabId)).match(/Log: (.*)/)?.[1]?.trim();
const pageOf = (out) => out.match(/^URL: .*\/(\w+)(?:\?|$)/m)?.[1];
const popupsOpen = async () => (await tabsNow()).filter((t) => t.url?.includes('/popup'));
const closePopups = async () => {
  for (const t of await popupsOpen()) await closeTab(t.id);
  await sleep(250);
};

try {
  for (let i = 0; i < 80 && !B.browserBridgeStatus().connected; i++) await sleep(250);
  await connectDevtools();
  await test('extension connects', () => assert.equal(B.browserBridgeStatus().connected, true));

  const user = await userOpens('/user');
  const a = await open('/a');
  const b = await open('/b');
  const agentGroup = (await tabById(a)).groupId;

  await test('agent tabs open in the background, in the group, with the user\'s tab in front', async () => {
    await userClicksTab(user);
    const c = await open('/c');
    assert.equal(await visible(), user);
    assert.equal((await tabById(c)).groupId, agentGroup);
    assert.deepEqual(await activations(), []);
    await closeTab(c);
  });

  await test('the user goes from agent tab A to agent tab B: the agent\'s steps in A never bring A back', async () => {
    await userClicksTab(a);
    const refs = await read(a);
    await userClicksTab(b);
    await act('click', a, { ref: refOf(refs, 'Count') });
    await act('type', a, { ref: refOf(refs, 'Notes'), text: 'hello from A' });
    await act('scroll', a, { direction: 'down' });
    await act('scroll', a, { direction: 'top' });
    await read(a, { screenshot: true });
    assert.equal(await logOf(a), 'A-typed=hello from A');
    assert.deepEqual(await activations(), [], 'no tab came to the front');
    assert.equal(await visible(), b);
  });

  await test('the user looks at an agent tab: browser_open (new tab, and navigating A) leaves it in front', async () => {
    await userClicksTab(b);
    const c = await open('/c');
    await tool('browser_open', { url: `${BASE}/a`, tabId: a });
    assert.deepEqual(await activations(), []);
    assert.equal(await visible(), b);
    await closeTab(c);
  });

  await test('no tabId: after the user clicks agent tab B, the agent keeps working in A', async () => {
    await userClicksTab(a);
    await act('click', a, { text: 'Count' });
    const before = await logOf(b);
    await act('scroll', a, { direction: 'top' });
    await userClicksTab(b);
    await act('click', undefined, { text: 'Count' });
    assert.equal(await logOf(b), before, 'nothing was clicked in the tab the user looks at');
    assert.equal(await logOf(a), 'A-clicks=2');
  });

  await test('no tabId: a read after the user clicks agent tab B, or their own tab, still reads A', async () => {
    await act('scroll', a, { direction: 'top' });
    await userClicksTab(b);
    assert.equal(pageOf(await read()), 'a');
    await userClicksTab(user);
    assert.equal(pageOf(await read()), 'a');
  });

  await test('two chats at once, no tabId: each stays in its own tab, whichever tab the user looks at', async () => {
    await tool('browser_open', { url: `${BASE}/a`, tabId: a });
    const b2 = await open('/c', 'chat-2');
    await userClicksTab(a);
    await toolAs('chat-2', 'browser_act', { action: 'click', text: 'Count' });
    await toolAs('chat-1', 'browser_act', { action: 'click', text: 'Count' });
    await userClicksTab(b2);
    await toolAs('chat-1', 'browser_act', { action: 'click', text: 'Count' });
    await toolAs('chat-2', 'browser_act', { action: 'click', text: 'Count' });
    assert.equal(await logOf(a), 'A-clicks=2');
    assert.equal(await logOf(b2), 'C-clicks=2');
    await closeTab(b2);
  });

  await test('a new chat without tabId reads the tab the user looks at, not another chat\'s tab', async () => {
    await userClicksTab(user);
    assert.equal(pageOf(await toolAs('chat-3', 'browser_read')), 'user');
  });

  await test('the user closes the agent\'s tab: the next step without tabId is an error, not a click somewhere else', async () => {
    const c = await open('/c', 'chat-4');
    await userClicksTab(b);
    const before = await logOf(b);
    await closeTab(c);
    await assert.rejects(() => toolAs('chat-4', 'browser_act', { action: 'click', text: 'Count' }), /closed.*browser_tabs/s);
    assert.equal(await logOf(b), before);
  });

  await test('the user switches tabs all the time while the agent types and clicks: nothing is lost, no tab is forced', async () => {
    await tool('browser_open', { url: `${BASE}/a`, tabId: a });
    const refs = await read(a);
    let stop = false;
    const wanted = [];
    const switching = (async () => {
      const order = [b, user, a, b, a, user];
      for (let i = 0; !stop; i++) {
        const id = order[i % order.length];
        if ((await visible()) !== id) wanted.push(id);
        await cdp('Target.activateTarget', { targetId: await targetOf(id) });
        await sleep(180);
      }
    })();
    await activations();
    const texts = ['The quick brown fox jumps over the lazy dog 0123456789', 'second value', 'third, with 👍 and ünïcode'];
    for (const text of texts) {
      await act('type', a, { ref: refOf(refs, 'Notes'), text });
      assert.equal(await logOf(a), `A-typed=${text}`);
    }
    for (let i = 0; i < 4; i++) await act('click', a, { ref: refOf(refs, 'Count') });
    stop = true;
    await switching;
    assert.equal(await logOf(a), 'A-clicks=4');
    assert.deepEqual(await activations(), wanted, 'only the user changed tabs');
  });

  for (const [name, label] of [['a target=_blank link', 'Open in new tab'], ['window.open', 'Open by script']]) {
    for (const [where, front] of [['their own tab', () => user], ['another agent tab', () => b], ['this agent tab', () => a]]) {
      await test(`the agent clicks ${name} while the user looks at ${where}: the new tab is grouped, reported, and not in front`, async () => {
        await act('scroll', a, { direction: 'top' });
        await userClicksTab(front());
        const res = await act('click', a, { text: label });
        await sleep(500);
        const [popup] = await popupsOpen();
        assert.ok(popup, 'the new tab opened');
        assert.equal(await visible(), front(), 'the user keeps their tab');
        assert.equal(popup.groupId, agentGroup, 'it joined the group');
        assert.match(res, new RegExp(`opened new tab \\[${popup.id}\\]`));
        assert.match(await read(popup.id), /popup page/);
        await closePopups();
      });
    }
  }

  await test('the agent\'s click opens a tab 2.2s later while the user is elsewhere: it stays in the background too', async () => {
    await userClicksTab(user);
    await act('click', a, { text: 'Open late' });
    await sleep(3200);
    const [popup] = await popupsOpen();
    assert.ok(popup, 'the new tab opened');
    assert.equal(await visible(), user);
    assert.equal(popup.groupId, agentGroup);
    await closePopups();
  });

  await test('the user presses Cmd+T in an agent tab: the new tab stays in front, is theirs (no group, not reported)', async () => {
    await userClicksTab(a);
    await act('click', a, { text: 'Count' });
    const id = await inWorker(`chrome.tabs.create({ openerTabId: ${a}, active: true }).then((t) => t.id)`);
    await sleep(300);
    await activations();
    const res = await act('click', a, { text: 'Count' });
    assert.ok(!res.includes('opened new tab'), res);
    const c = await open('/c');
    assert.deepEqual(await activations(), []);
    assert.equal(await visible(), id);
    assert.equal((await tabById(id)).groupId, -1, 'not in the Olympus group');
    await closeTab(id);
    await closeTab(c);
  });

  await test('the user clicks a target=_blank link in the agent\'s tab themselves: it opens in front, as usual', async () => {
    await act('scroll', a, { direction: 'top' });
    await userClicksTab(a);
    await sleep(1800);
    await userClicksInPage(a, 40, 310);
    const [popup] = await popupsOpen();
    assert.ok(popup, 'the new tab opened');
    assert.equal(await visible(), popup.id);
    await closePopups();
  });

  await test('acting on the user\'s own visible tab adds it to the group, also a collapsed one, and leaves it in front', async () => {
    const mine = await userOpens('/user2');
    await userClicksTab(mine);
    await inWorker(`chrome.tabGroups.update(${agentGroup}, { collapsed: true }).then(() => 1)`);
    await sleep(200);
    await act('scroll', mine, { direction: 'down' });
    assert.equal((await tabById(mine)).groupId, agentGroup);
    assert.equal(await visible(), mine);
    await closeTab(mine);
  });
} finally {
  chrome.kill('SIGKILL');
  B.stopBrowserBridge();
  site.close();
  await sleep(300);
  rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);
