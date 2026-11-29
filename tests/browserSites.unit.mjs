// Unit tests: site rules for agents in Chrome (src/shared/browserSites.ts), files (src/main/browserFiles.ts), and several
// Chromes on one bridge (src/main/browserBridge.ts).
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const APP = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), 'olympus-browser-sites-unit-'));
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
    if (url === 'mock:electron')
      return { format: 'module', shortCircuit: true, source: `export const app = { getPath: () => ${JSON.stringify(UD)}, getVersion: () => '0.3.10', isPackaged: false }; export const safeStorage = { isEncryptionAvailable: () => false }; export const shell = {};` };
    return next(url, ctx);
  },
});
const SITES = await import(`${APP}/src/shared/browserSites.ts`);
const F = await import(`${APP}/src/main/browserFiles.ts`);
const B = await import(`${APP}/src/main/browserBridge.ts`);
const T = await import(`${APP}/src/main/browserTools.ts`);

let pass = 0;
async function test(name, fn) {
  await fn();
  pass++;
  console.log(`PASS  ${name}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A fake extension on the bridge. */
async function connect(port, { instance, version = '0.4.0', tabs = [], on } = {}) {
  const sock = await new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: '/', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64'), Origin: `chrome-extension://${B.OLYMPUS_EXTENSION_ID}` } });
    req.on('upgrade', (_res, socket) => resolve(socket));
    req.on('error', reject);
    req.end();
  });
  const send = (obj) => {
    const payload = Buffer.from(JSON.stringify(obj));
    const mask = randomBytes(4);
    const head = payload.length < 126 ? Buffer.from([0x81, 0x80 | payload.length]) : Buffer.from([0x81, 0xfe, payload.length >> 8, payload.length & 255]);
    sock.write(Buffer.concat([head, mask, Buffer.from(payload.map((b, i) => b ^ mask[i & 3]))]));
  };
  const calls = [];
  let buf = Buffer.alloc(0);
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) [len, off] = [buf.readUInt16BE(2), 4];
      if (buf.length < off + len) return;
      const op = buf[0] & 0x0f;
      const body = buf.subarray(off, off + len).toString('utf8');
      buf = buf.subarray(off + len);
      if (op !== 1) continue;
      const msg = JSON.parse(body);
      calls.push(msg);
      const own = on?.(msg);
      const result = own ?? (msg.method === 'tabs' ? { tabs } : { id: msg.params.tabId ?? tabs[0]?.id, title: 't', url: tabs[0]?.url ?? '', text: `from ${instance}`, elements: [], ok: true, detail: 'ok' });
      send({ id: msg.id, result });
    }
  });
  sock.on('error', () => {});
  send({ type: 'hello', version, paused: false, ...(instance ? { instance } : {}) });
  await sleep(40);
  return { sock, send, calls, closed: () => sock.destroyed };
}

try {
  await test('normalizeSite: addresses, wildcards, ports, IDN; rejects what is no site', () => {
    for (const [raw, want] of [['https://www.Example.com/x?y#z', 'example.com'], ['*.example.com', 'example.com'], ['example.com:8080', 'example.com'], ['user:pw@evil.com', 'evil.com'], ['LOCALHOST', 'localhost'], ['münchen.de', 'münchen.de'], ['[::1]:3000', '[::1]'], ['a b', ''], ['', ''], ['ex ample.com', ''], ['-bad.com', ''], ['.', '']])
      assert.equal(SITES.normalizeSite(raw), want, raw);
  });
  await test('siteDecision: block beats allow, subdomains yes, look-alikes no, localhost never asked', () => {
    const rules = { mode: 'ask', allow: ['google.com'], block: ['mail.google.com', 'bank.com'] };
    for (const [url, want] of [['https://docs.google.com/a', 'allow'], ['https://mail.google.com/', 'block'], ['https://x.mail.google.com/', 'block'], ['https://notgoogle.com', 'ask'], ['https://google.com.evil.com', 'ask'], ['https://www.bank.com', 'block'], ['https://bank.com.', 'block'], ['https://BANK.com', 'block'], ['https://user@bank.com', 'block'], ['http://localhost:3000', 'allow'], ['http://127.0.0.1:5173', 'allow'], ['http://127.0.0.1.evil.com', 'ask'], ['http://notlocalhost', 'ask'], ['chrome://settings', 'allow']])
      assert.equal(SITES.siteDecision(url, rules), want, url);
    assert.equal(SITES.siteDecision('https://bank.com', { mode: 'all', allow: [], block: ['bank.com'] }), 'block');
    assert.equal(SITES.siteDecision('https://any.com', undefined), 'allow');
    assert.equal(SITES.hasSiteRules({ mode: 'all', allow: ['a.com'], block: [] }), false);
    assert.deepEqual(SITES.cleanBrowserSites({ mode: 'x', allow: ['A.com', 'a.com', '  '], block: 'no' }), { mode: 'all', allow: ['a.com'], block: [] });
  });
  await test('uploads: checked before anyone is asked; the real file behind a symlink is what is shown', () => {
    const real = join(TMP, 'secret.txt');
    writeFileSync(real, 'x');
    const link = join(TMP, 'photo.png');
    symlinkSync(real, link);
    const [f] = F.checkUploads([link]);
    assert.ok(f.path.endsWith('/secret.txt'), 'the approval shows the target, not the link');
    assert.throws(() => F.checkUploads([]), /at least one/);
    assert.throws(() => F.checkUploads(['x.txt']), /absolute/);
    assert.throws(() => F.checkUploads([TMP]), /Not a file/);
    assert.throws(() => F.checkUploads([join(TMP, 'none')]), /not found/);
    const big = join(TMP, 'big');
    writeFileSync(big, Buffer.alloc(26 * 1024 * 1024));
    assert.throws(() => F.checkUploads([big]), /limit/);
  });
  await test('findDownload: newest file with that name and size, never an old or different one', () => {
    const dir = join(TMP, 'dl');
    mkdirSync(dir);
    writeFileSync(join(dir, 'a.csv'), '12345678');
    utimesSync(join(dir, 'a.csv'), new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
    assert.equal(F.findDownload('a.csv', 8, dir), undefined, 'an hour old');
    writeFileSync(join(dir, 'a (1).csv'), '12345678');
    writeFileSync(join(dir, 'ab.csv'), '12345678');
    assert.equal(F.findDownload('a.csv', 8, dir), join(dir, 'a (1).csv'));
    assert.equal(F.findDownload('a.csv', 9, dir), undefined);
    assert.equal(F.findDownload('a+(b).csv', 8, dir), undefined, 'odd names do not break the search');
    assert.equal(F.findDownload('a.csv', 8, join(dir, 'missing')), undefined);
  });

  const status = await B.startBrowserBridge(() => {}, 0);
  await test('two Chromes stay connected; calls follow the tab, then the chat, then the one used last', async () => {
    const one = await connect(status.port, { instance: 'one', tabs: [{ id: 11, title: 'One', url: 'https://one.com/', active: true }] });
    const two = await connect(status.port, { instance: 'two', tabs: [{ id: 22, title: 'Two', url: 'https://two.com/', active: true }] });
    assert.equal(B.browserBridgeStatus().browsers, 2);
    assert.ok(!one.closed());
    const tabs = await T.handleBrowserTool('browser_tabs', {}, false, 's');
    assert.match(tabs, /Chrome 1[\s\S]*\[22\][\s\S]*Chrome 2[\s\S]*\[11\]/);
    assert.match(await T.handleBrowserTool('browser_read', { tabId: 11 }, false, 's'), /from one/);
    assert.match(await T.handleBrowserTool('browser_read', {}, false, 's'), /from one/, 'the chat stays with its Chrome');
    assert.match(await T.handleBrowserTool('browser_read', {}, false, 'new'), /from two/, 'a new chat gets the one used last');
    await sleep(5);
    one.send({ type: 'focus' });
    await sleep(40);
    assert.match(await T.handleBrowserTool('browser_read', {}, false, 'new2'), /from one/);
    const again = await connect(status.port, { instance: 'two', tabs: [{ id: 22, title: 'Two', url: 'https://two.com/', active: true }] });
    await sleep(40);
    assert.equal(B.browserBridgeStatus().browsers, 2, 'a reconnect replaces the same Chrome');
    assert.ok(two.closed());
    one.sock.destroy();
    await sleep(40);
    assert.equal(B.browserBridgeStatus().browsers, 1);
    assert.match(await T.handleBrowserTool('browser_read', {}, false, 's'), /from two/, 'the remaining Chrome takes over');
    again.sock.destroy();
    await sleep(40);
  });
  await test('an older extension: new tools say "reload the extension", nothing is uploaded or asked; reads still work', async () => {
    const old = await connect(status.port, { version: '0.3.2', tabs: [{ id: 5, title: 'Old', url: 'https://old.com/', active: true }] });
    const ctx = { ask: async () => assert.fail('must not ask'), closed: () => false };
    const file = join(TMP, 'up.txt');
    writeFileSync(file, 'x');
    for (const [n, a] of [['browser_mouse', { action: 'doubleclick', ref: 1 }], ['browser_dialog', { accept: true }], ['browser_upload', { paths: [file], ref: 1 }], ['browser_handoff', { message: 'Sign in' }], ['browser_act', { action: 'append', ref: 1, text: 'x' }]])
      await assert.rejects(() => T.handleBrowserTool(n, a, false, 's', ctx), ['browser_dialog', 'browser_upload'].includes(n) ? /0\.4\.1 or newer/ : /0\.4\.0 or newer/, n);
    assert.match(await T.handleBrowserTool('browser_read', { tabId: 5 }, false, 's', ctx), /Tab \[5\]/);
    old.sock.destroy();
    await sleep(40);
  });
  await test('handoff: after 50 s the call returns and the request stays open for the next call', async () => {
    let done;
    const ext = await connect(status.port, { instance: 'h', tabs: [{ id: 7, title: 'H', url: 'https://h.com/', active: true }] });
    const real = globalThis.setTimeout;
    const asks = [];
    const ctx = { closed: () => false, ask: (req, signal, keep) => (asks.push([req, keep]), new Promise((r) => ((done = r), signal.addEventListener('abort', () => r(false))))) };
    // the extension never answers "handoff": only the chat card can finish it
    ext.sock.removeAllListeners('data');
    globalThis.setTimeout = (fn, ms, ...rest) => real(fn, ms === 50_000 ? 60 : ms, ...rest);
    try {
      assert.match(await T.handleBrowserTool('browser_handoff', { message: 'Sign in' }, false, 'hs', ctx), /not finished yet/);
      assert.match(await T.handleBrowserTool('browser_handoff', { message: 'Sign in' }, false, 'hs', ctx), /not finished yet/);
      assert.equal(asks.length, 1, 'one card, not one per call');
      assert.equal(asks[0][1], true, 'kept when the call ends');
      done(true);
      assert.match(await T.handleBrowserTool('browser_handoff', { message: 'Sign in' }, false, 'hs', ctx), /says it is done/);
    } finally {
      globalThis.setTimeout = real;
      ext.sock.destroy();
    }
  });
} finally {
  B.stopBrowserBridge();
  rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${pass} passed, 0 failed`);
process.exit(0);
