// Unit test: an agent's real MCP call (HTTP) → approval card in the chat → Chrome. browser_upload, site rules and
// browser_handoff go through the orchestrator, the question cards and the bridge; only Chrome itself is a fake socket.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const APP = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), 'olympus-browser-cards-unit-'));
const UD = join(TMP, 'userData');
const HOME = join(TMP, 'home');
const SHARED = join(TMP, 'shared');
for (const d of [UD, HOME, SHARED]) mkdirSync(d, { recursive: true });
process.env.HOME = HOME;
process.env.AGENTDESK_SHARED_ROOT = SHARED;
writeFileSync(
  join(UD, 'settings.json'),
  JSON.stringify({ sharedRoot: SHARED, designVersion: 2, learnAboutUser: true, orchestrator: { enabled: true, maxParallel: 3, maxPerSession: 8 } }),
);

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'electron') return { url: 'mock:electron', shortCircuit: true };
    if (spec === './agents' || spec.endsWith('/src/main/agents.ts')) return { url: 'mock:agents', shortCircuit: true };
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
        source: `export const app = { getPath: () => ${JSON.stringify(UD)}, getVersion: () => '0.3.2', isPackaged: false, on: () => {} }; export const safeStorage = { isEncryptionAvailable: () => false }; export const shell = {}; export const BrowserWindow = { getAllWindows: () => [] }; export const dialog = {}; export const ipcMain = { handle: () => {}, on: () => {} }; export const nativeTheme = { shouldUseDarkColors: true, on: () => {} };`,
      };
    }
    if (url === 'mock:agents') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const agentStatuses = () => ({ defs: [], statuses: [] }); export const allAgents = () => []; export const askUserPermission = async () => true; export const chatsUsingAgent = () => []; export const checkAgent = async () => ({}); export const configureSession = async () => {}; export const forgetThread = () => {}; export const recordOlympusCall = () => {}; export const cancel = async () => {}; export const ensureSession = async () => {}; export const inheritSettings = () => ({}); export const knownOptionsForAgent = () => []; export const limitsService = { get: () => undefined }; export const preferReadOnlyMode = () => {}; export const restartAgent = () => {}; export const runState = () => ({ running: globalThis.agentBusy }); export const sendPrompt = async () => {}; export const startPrompt = (id, text) => { globalThis.told.push(text); return { item: { id: 'x' }, done: Promise.resolve() }; }; export const steerPrompt = async () => false; export const sessionView = () => null; export const switchAgent = async () => {}; export const canSteer = () => false; export const setTurnEndListener = (fn) => globalThis.turnEnd.push(fn); export const agentDef = () => undefined;`,
      };
    }
    if (url.endsWith('.json')) {
      return { format: 'json', shortCircuit: true, source: readFileSync(fileURLToPath(url), 'utf8') };
    }
    return next(url, ctx);
  },
});

globalThis.agentBusy = true; // the agent's turn runs, as it does during its tool calls
globalThis.told = []; // what the app wrote to the agent
globalThis.turnEnd = [];
const S = await import(`${APP}/src/main/store.ts`);
const ORCH = await import(`${APP}/src/main/orchestrator.ts`);

const B = await import(`${APP}/src/main/browserBridge.ts`);
const E = await import(`${APP}/src/main/elicitation.ts`);
ORCH.initOrchestrator(() => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A fake extension on the bridge. */
async function connect(port, { instance, version = '0.4.1', tabs = [], on } = {}) {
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
      if (own === null) continue; // no answer yet
      const result = own ?? (msg.method === 'tabs' ? { tabs } : { id: msg.params.tabId ?? tabs[0]?.id, title: 't', url: tabs[0]?.url ?? '', text: `from ${instance}`, elements: [], ok: true, detail: 'ok' });
      send(result?.error ? { id: msg.id, error: result.error } : { id: msg.id, result });
    }
  });
  sock.on('error', () => {});
  send({ type: 'hello', version, paused: false, ...(instance ? { instance } : {}) });
  await sleep(40);
  return { sock, send, calls, closed: () => sock.destroyed };
}


let pass = 0;
async function test(name, fn) {
  await fn();
  pass++;
  console.log(`PASS  ${name}`);
}

const projDir = join(TMP, 'proj');
mkdirSync(projDir, { recursive: true });
const proj = S.addProject(projDir);
const thread = S.createThread(proj.id, 'codex', { title: 'Browser' });
const rt = { thread: { id: thread.id, items: [] }, agentId: 'codex', pendingElicits: new Map() };
E.initElicitations({ bySession: new Map(), runtimes: () => [rt], addItem: (r, item) => r.thread.items.push(item), pushItem: () => {}, forThread: () => rt });
const [server] = await ORCH.mcpServersFor(thread.id, { mcpCapabilities: { http: true } }, 'olympus');
const headers = Object.fromEntries((server.headers ?? []).map((h) => [h.name, h.value]));
const call = async (name, args, signal) => {
  const r = await fetch(server.url, { method: 'POST', signal, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  const { result } = await r.json();
  return { text: result.content.map((c) => c.text).join('\n'), isError: Boolean(result.isError) };
};
const card = async () => {
  for (let i = 0; i < 60; i++) {
    const open = rt.thread.items.find((x) => x.kind === 'elicitation' && !x.resolved);
    if (open) return open;
    await sleep(50);
  }
  throw new Error('no card');
};
let dialog = null;
let origin = 'https://jobs.example.com'; // of the document a file would go to
let framed = false;
let target = 'doc:1';
let gone = false; // the field or picker is not there any more
const uploads = (ext) => ext.calls.filter((c) => c.method === 'upload');

const status = await B.startBrowserBridge(() => {}, 0);
const file = join(TMP, 'cv.pdf');
writeFileSync(file, 'PDF!');
try {
  const ext = await connect(status.port, { instance: 'a', tabs: [{ id: 3, title: 'Jobs', url: 'https://jobs.example.com/apply', active: true }], on: (m) => (m.method === 'where' && m.params.upload && gone ? { error: 'No file picker is open.' } : m.method === 'where' ? { id: 3, title: 'Jobs', url: 'https://jobs.example.com/apply', dialog, ...(m.params.upload ? { target, origin, framed } : {}) } : undefined) });
  await test('browser_upload: nothing is sent before the user says yes; then the file arrives', async () => {
    const p = call('browser_upload', { paths: [file], ref: 4 });
    const c = await card();
    assert.equal(c.confirm.title, 'Upload cv.pdf to jobs.example.com?');
    assert.ok(c.confirm.rows.some((r) => r.value.endsWith('/cv.pdf') && r.code));
    assert.equal(uploads(ext).length, 0);
    E.answerElicitation(rt, c.id, 'accept', {});
    const out = await p;
    assert.equal(out.isError, false, out.text);
    const [u] = uploads(ext);
    assert.equal(Buffer.from(u.params.files[0].base64, 'base64').toString(), 'PDF!');
    assert.deepEqual([u.params.files[0].name, u.params.files[0].type, u.params.ref, u.params.tabId, u.params.v], ['cv.pdf', 'application/pdf', 4, 3, 2]);
    assert.equal(u.params.target, 'doc:1', 'bound to the document the user was shown');
  });
  await test('browser_upload: the card names the site that gets the file, also when it is a frame of another site; a blocked one is refused', async () => {
    const before = uploads(ext).length;
    [origin, framed] = ['https://drop.files.example.net', true];
    let p = call('browser_upload', { paths: [file], ref: 4 });
    let c = await card();
    assert.equal(c.confirm.title, 'Upload cv.pdf to drop.files.example.net?');
    assert.ok(c.confirm.rows.some((r) => r.label === 'Goes to' && r.value.startsWith('https://drop.files.example.net')));
    assert.ok(c.confirm.rows.some((r) => r.label === 'Page' && r.value.includes('jobs.example.com')));
    E.answerElicitation(rt, c.id, 'decline');
    assert.ok((await p).isError);
    S.updateSettings({ browserSites: { mode: 'all', allow: [], block: ['files.example.net'] } });
    const out = await call('browser_upload', { paths: [file], ref: 4 });
    assert.ok(out.isError && /blocked agents from using drop\.files\.example\.net/.test(out.text), out.text);
    S.updateSettings({ browserSites: undefined });
    origin = ''; // a frame without an address: its own site is unknown, so the card must not look like a plain upload to the page
    p = call('browser_upload', { paths: [file], ref: 4 });
    c = await card();
    assert.ok(c.confirm.rows.some((r) => r.label === 'Goes to' && /no address of its own/.test(r.value)));
    E.answerElicitation(rt, c.id, 'decline');
    assert.ok((await p).isError);
    [origin, framed] = ['https://jobs.example.com', true]; // a frame of the page's own site needs no extra row
    p = call('browser_upload', { paths: [file], ref: 4 });
    c = await card();
    assert.ok(!c.confirm.rows.some((r) => r.label === 'Goes to'));
    E.answerElicitation(rt, c.id, 'decline');
    assert.ok((await p).isError);
    framed = false;
    assert.equal(uploads(ext).length, before);
  });
  await test('browser_upload: No, Stop, and a request the agent dropped all send nothing', async () => {
    const before = uploads(ext).length;
    let p = call('browser_upload', { paths: [file], ref: 4 });
    E.answerElicitation(rt, (await card()).id, 'decline');
    let out = await p;
    assert.ok(out.isError && /did not allow this upload/.test(out.text), out.text);
    p = call('browser_upload', { paths: [file], ref: 4 });
    await card();
    E.cancelElicitations(rt);
    out = await p;
    assert.ok(out.isError, out.text);
    const ac = new AbortController();
    p = call('browser_upload', { paths: [file], ref: 4 }, ac.signal).catch(() => 'dropped');
    const c = await card();
    ac.abort();
    await p;
    for (let i = 0; i < 40 && !c.resolved; i++) await sleep(100);
    assert.equal(c.resolved, 'withdrawn', 'a late yes cannot upload any more');
    assert.equal(uploads(ext).length, before);
  });
  await test('browser_dialog: OK waits for the user, Cancel does not, a No answers nothing', async () => {
    const answered = () => ext.calls.filter((c) => c.method === 'dialog').map((c) => c.params.accept);
    dialog = { id: 'box-1', type: 'confirm', message: 'Delete all 40 applications?', url: 'https://jobs.example.com/apply' };
    let p = call('browser_dialog', { accept: true });
    let c = await card();
    assert.equal(c.confirm.title, 'Let the agent answer OK on jobs.example.com?');
    assert.ok(c.confirm.rows.some((r) => r.value === 'Delete all 40 applications?'));
    assert.deepEqual(answered(), []);
    E.answerElicitation(rt, c.id, 'decline');
    assert.ok((await p).isError);
    assert.deepEqual(answered(), []);
    assert.equal((await call('browser_dialog', { accept: false })).isError, false);
    assert.deepEqual(answered(), [false]);
    assert.equal(ext.calls.filter((x) => x.method === 'dialog').at(-1).params.dialogId, 'box-1', 'answers this very box');
    dialog = { id: 'box-2', type: 'confirm', message: 'From a frame', url: 'https://ads.example.org/x' };
    p = call('browser_dialog', { accept: true });
    c = await card();
    assert.equal(c.confirm.title, 'Let the agent answer OK on ads.example.org?', 'a box opened by a frame of another site says so');
    E.answerElicitation(rt, c.id, 'decline');
    assert.ok((await p).isError);
    dialog = { id: 'box-3', type: 'beforeunload', message: '', url: 'https://jobs.example.com/apply' };
    p = call('browser_dialog', { accept: true });
    c = await card();
    assert.match(c.confirm.title, /Leave the page on jobs\.example\.com/);
    E.answerElicitation(rt, c.id, 'accept', {});
    assert.equal((await p).isError, false);
    assert.deepEqual(answered(), [false, true]);
    dialog = null;
    assert.match((await call('browser_dialog', { accept: true })).text, /No dialog is open/);
  });
  const cards = () => rt.thread.items.filter((x) => x.kind === 'elicitation');
  /** Runs `fn` with the 50 s wait of a call shortened to 150 ms. */
  const quick = async (fn) => {
    const real = globalThis.setTimeout;
    globalThis.setTimeout = (f, ms, ...rest) => real(f, ms === 50_000 ? 150 : ms, ...rest);
    try {
      return await fn();
    } finally {
      globalThis.setTimeout = real;
    }
  };
  await test('browser_upload: a slow user: the call ends before agents drop it, one card stays, a late Yes counts for the next call, once', async () => {
    const before = uploads(ext).length;
    const n = cards().length;
    const first = await quick(() => call('browser_upload', { paths: [file], ref: 4 }));
    assert.ok(!first.isError && /has not answered.*Call browser_upload again with the same/s.test(first.text), first.text);
    const again = await quick(() => call('browser_upload', { paths: [file], ref: 4 }));
    assert.match(again.text, /has not answered/);
    assert.equal(cards().length, n + 1, 'one card, not one per call');
    const c = await card();
    assert.equal(c.resolved, undefined);
    E.answerElicitation(rt, c.id, 'accept', {});
    await sleep(30);
    assert.equal(uploads(ext).length, before, 'a late Yes alone sends nothing');
    const out = await call('browser_upload', { paths: [file], ref: 4 });
    assert.match(out.text, /^ok/);
    assert.equal(uploads(ext).length, before + 1);
    const p = call('browser_upload', { paths: [file], ref: 4 });
    const c2 = await card();
    assert.equal(cards().length, n + 2, 'a used Yes does not cover the next upload');
    E.answerElicitation(rt, c2.id, 'decline');
    assert.ok((await p).isError);
    assert.equal(uploads(ext).length, before + 1);
  });
  await test('browser_upload: a late No counts too; a waiting card is withdrawn when the page, the file or the field is another one', async () => {
    const before = uploads(ext).length;
    await quick(() => call('browser_upload', { paths: [file], ref: 4 }));
    E.answerElicitation(rt, (await card()).id, 'decline');
    const no = await call('browser_upload', { paths: [file], ref: 4 });
    assert.ok(no.isError && /did not allow this upload/.test(no.text), no.text);
    for (const change of ['page', 'file', 'field']) {
      await quick(() => call('browser_upload', { paths: [file], ref: 4 }));
      const old = await card();
      if (change === 'page') target = 'doc:2';
      if (change === 'file') writeFileSync(file, 'PDF with more in it');
      const p = call('browser_upload', { paths: [file], ref: change === 'field' ? 5 : 4 });
      for (let i = 0; i < 40 && !old.resolved; i++) await sleep(25);
      assert.equal(old.resolved, 'withdrawn', `${change}: the old card is gone`);
      const now = await card();
      assert.notEqual(now.id, old.id);
      E.answerElicitation(rt, now.id, 'decline');
      assert.ok((await p).isError);
    }
    target = 'doc:1';
    writeFileSync(file, 'PDF!');
    assert.equal(uploads(ext).length, before);
  });
  await test('browser_upload: the file changed on disk while the card was open: nothing is sent', async () => {
    const before = uploads(ext).length;
    const p = call('browser_upload', { paths: [file], ref: 4 });
    const c = await card();
    writeFileSync(file, 'SECRET swapped in');
    E.answerElicitation(rt, c.id, 'accept', {});
    const out = await p;
    assert.ok(out.isError && /changed after the user approved/.test(out.text), out.text);
    writeFileSync(file, 'PDF!');
    assert.equal(uploads(ext).length, before);
  });
  await test('browser_dialog: a slow user: one card, the late OK answers that very box, another box asks anew', async () => {
    const answered = () => ext.calls.filter((c) => c.method === 'dialog').length;
    const before = answered();
    dialog = { id: 'slow-1', type: 'confirm', message: 'Delete?', url: 'https://jobs.example.com/apply' };
    const first = await quick(() => call('browser_dialog', { accept: true }));
    assert.ok(!first.isError && /has not answered.*Call browser_dialog again/s.test(first.text), first.text);
    const c = await card();
    E.answerElicitation(rt, c.id, 'accept', {});
    dialog = { ...dialog, id: 'slow-2', message: 'Delete everything?' };
    const p = call('browser_dialog', { accept: true });
    const c2 = await card();
    assert.ok(c2.confirm.rows.some((r) => r.value === 'Delete everything?'), 'the OK for the first box does not answer the second');
    assert.equal(answered(), before);
    E.answerElicitation(rt, c2.id, 'accept', {});
    assert.equal((await p).isError, false);
    assert.equal(ext.calls.filter((x) => x.method === 'dialog').at(-1).params.dialogId, 'slow-2');
    dialog = null;
  });
  await test('a card for something that is gone is withdrawn: the box closed by itself, the field or picker went away', async () => {
    dialog = { id: 'gone-1', type: 'confirm', message: 'Still there?', url: 'https://jobs.example.com/apply' };
    await quick(() => call('browser_dialog', { accept: true }));
    let c = await card();
    dialog = null;
    assert.match((await call('browser_dialog', { accept: true })).text, /No dialog is open/);
    assert.equal(c.resolved, 'withdrawn');
    await quick(() => call('browser_upload', { paths: [file] }));
    c = await card();
    gone = true;
    assert.match((await call('browser_upload', { paths: [file] })).text, /No file picker is open/);
    assert.equal(c.resolved, 'withdrawn');
    gone = false;
  });
  await test('two equal uploads at once share one card and only one goes through', async () => {
    const before = uploads(ext).length;
    const n = cards().length;
    const both = [call('browser_upload', { paths: [file], ref: 4 }), call('browser_upload', { paths: [file], ref: 4 })];
    const c = await card();
    await sleep(150);
    assert.equal(cards().length, n + 1);
    E.answerElicitation(rt, c.id, 'accept', {});
    const out = await Promise.all(both);
    assert.equal(out.filter((o) => o.isError).length, 1, JSON.stringify(out));
    assert.equal(uploads(ext).length, before + 1);
  });
  await test('a 0.4.0 extension, which does not check what was approved, gets no upload and no dialog answer', async () => {
    ext.send({ type: 'hello', version: '0.4.0', paused: false, instance: 'a' });
    await sleep(40);
    for (const out of [await call('browser_upload', { paths: [file], ref: 4 }), await call('browser_dialog', { accept: true })]) assert.ok(out.isError && /needs the Olympus Chrome Extension 0\.4\.1/.test(out.text), out.text);
    ext.send({ type: 'hello', version: '0.4.1', paused: false, instance: 'a' });
    await sleep(40);
  });
  await test('site rules: "ask" shows a card in this chat; a blocked site never reaches Chrome', async () => {
    S.updateSettings({ browserSites: { mode: 'ask', allow: [], block: ['bank.com'] } });
    const p = call('browser_open', { url: 'https://news.example.org/x' });
    const c = await card();
    assert.equal(c.confirm.title, 'Let the agent use news.example.org in Chrome?');
    E.answerElicitation(rt, c.id, 'accept', {});
    assert.equal((await p).isError, false);
    const n = ext.calls.length;
    const out = await call('browser_open', { url: 'https://login.bank.com/' });
    assert.ok(out.isError && /blocked agents from using login\.bank\.com/.test(out.text), out.text);
    assert.equal(ext.calls.length, n);
    S.updateSettings({ browserSites: { mode: 'all', allow: [], block: ['bank.com'] } });
    const old = await call('browser_read', {});
    assert.ok(old.isError && /0\.4\.2 or newer/.test(old.text), 'a block list needs an extension that looks at frames');
    ext.send({ type: 'hello', version: '0.4.2', paused: false, instance: 'a' });
    await sleep(40);
    assert.equal((await call('browser_read', {})).isError, false);
    assert.deepEqual(ext.calls.at(-1).params.block, ['bank.com']);
    S.updateSettings({ browserSites: { mode: 'ask', allow: [], block: ['bank.com'] } });
    const slow = await quick(() => call('browser_open', { url: 'https://slow.example.org/x' }));
    assert.ok(!slow.isError && /has not answered.*Call browser_open again/s.test(slow.text), slow.text);
    E.answerElicitation(rt, (await card()).id, 'accept', {});
    assert.equal((await call('browser_open', { url: 'https://slow.example.org/x' })).isError, false);
    S.updateSettings({ browserSites: undefined });
  });
  await test('browser_handoff: the card outlives the call that made it, and the next call gets the answer', async () => {
    ext.sock.removeAllListeners('data'); // Chrome shows its card and stays silent: the user answers in the chat
    const ac = new AbortController();
    const first = call('browser_handoff', { message: 'Sign in to Jobs' }, ac.signal).catch(() => 'dropped');
    const c = await card();
    assert.equal(c.confirm.title, 'Your turn in Chrome');
    ac.abort();
    assert.equal(await first, 'dropped');
    await sleep(1500);
    assert.equal(c.resolved, undefined, 'still waiting for the user');
    E.answerElicitation(rt, c.id, 'accept', {});
    const out = await call('browser_handoff', { message: 'Sign in to Jobs' });
    assert.match(out.text, /says it is done/);
    assert.equal(rt.thread.items.filter((i) => i.confirm?.title === 'Your turn in Chrome').length, 1);
  });
  // ── The user answers after the agent's call (and turn) is over ──
  const endTurn = async () => {
    globalThis.agentBusy = false;
    for (const fn of globalThis.turnEnd) fn(thread.id);
    await sleep(1300);
  };
  const told = () => globalThis.told.splice(0);
  const asked = (title) => rt.thread.items.filter((i) => i.confirm?.title === title).length;
  assert.deepEqual(told(), [], 'nothing so far needed a message: every answer reached a call');
  await test('browser_handoff: the turn is over when the user presses Done: the agent is told at once, once', async () => {
    globalThis.agentBusy = true;
    const out = await quick(() => call('browser_handoff', { message: 'Set the password' }));
    assert.match(out.text, /not finished yet.*Olympus Coder messages you when they answer/s);
    await endTurn();
    assert.deepEqual(told(), [], 'nothing to say yet');
    E.answerElicitation(rt, (await card()).id, 'accept', {});
    await sleep(50);
    const [msg, ...more] = told();
    assert.match(msg ?? '', /^\[Olympus Coder\] The user's answer to your browser_handoff request "Set the password": The user says it is done\. Read the tab/);
    assert.deepEqual(more, []);
    await endTurn();
    assert.deepEqual(told(), [], 'told once');
  });
  await test('browser_handoff: a call made right after the message gets the same answer, without a second card', async () => {
    const n = asked('Your turn in Chrome');
    assert.match((await call('browser_handoff', { message: 'Set the password' })).text, /says it is done/);
    assert.equal(asked('Your turn in Chrome'), n);
    const p = quick(() => call('browser_handoff', { message: 'Set the password' }));
    const c = await card();
    assert.equal(asked('Your turn in Chrome'), n + 1, 'a real second request asks again');
    E.answerElicitation(rt, c.id, 'decline');
    assert.match((await p).text, /declined/);
    assert.deepEqual(told(), [], 'a call that waits gets the answer itself');
  });
  await test('browser_handoff: No is told too; Done in Chrome counts like Done in the chat; Stop in Chrome and a closed tab stay quiet', async () => {
    await quick(() => call('browser_handoff', { message: 'Pay the bill' }));
    globalThis.agentBusy = false;
    E.answerElicitation(rt, (await card()).id, 'decline');
    await sleep(50);
    assert.match(told().join(), /"Pay the bill": The user declined\. Ask them how to go on/);
    for (const [by, expected] of [['user', /pressed Done in Chrome\. Read the tab/], ['stopped', null], ['closed', null]]) {
      let finish;
      const chrome = await connect(status.port, { instance: 'a', version: '0.4.4', tabs: [{ id: 3, title: 'Jobs', url: 'https://jobs.example.com/apply', active: true }], on: (m) => {
        if (m.method !== 'handoff') return undefined;
        if (!m.params.end) finish = () => chrome.send({ id: m.id, result: { by } });
        return null;
      } });
      globalThis.agentBusy = true;
      await quick(() => call('browser_handoff', { message: `Step ${by}` }));
      globalThis.agentBusy = false;
      const c = await card();
      assert.ok(finish, 'Chrome shows the request');
      finish();
      for (let i = 0; i < 40 && !c.resolved; i++) await sleep(25);
      assert.equal(c.resolved, 'withdrawn');
      const said = told();
      if (expected) assert.match(said.join(), expected);
      else assert.deepEqual(said, []);
      chrome.sock.destroy();
      await sleep(60);
    }
  });
  await test('an agent that works on when the user answers is told when its turn ends, unless a call of it took the answer', async () => {
    const chrome = await connect(status.port, { instance: 'a', tabs: [{ id: 3, title: 'Jobs', url: 'https://jobs.example.com/apply', active: true }], version: '0.4.4', on: (m) => (m.method === 'where' ? { id: 3, title: 'Jobs', url: 'https://jobs.example.com/apply', ...(m.params.upload ? { target, origin, framed } : {}) } : undefined) });
    for (const taken of [false, true]) {
      globalThis.agentBusy = true;
      await quick(() => call('browser_upload', { paths: [file], ref: 4 }));
      E.answerElicitation(rt, (await card()).id, 'accept', {});
      await sleep(50);
      assert.deepEqual(told(), [], 'not into a running turn');
      if (taken) assert.match((await call('browser_upload', { paths: [file], ref: 4 })).text, /^ok/);
      await endTurn();
      const said = told();
      if (taken) assert.deepEqual(said, []);
      else {
        assert.equal(said.length, 1);
        assert.match(said[0], /The user approved "Upload cv\.pdf to jobs\.example\.com\?" Call browser_upload again with the same arguments/);
        assert.match((await call('browser_upload', { paths: [file], ref: 4 })).text, /^ok/, 'the Yes is still good');
      }
    }
    await quick(() => call('browser_upload', { paths: [file], ref: 4 }));
    globalThis.agentBusy = false;
    E.answerElicitation(rt, (await card()).id, 'decline');
    await sleep(50);
    assert.match(told().join(), /The user declined "Upload cv\.pdf/);
    const p = call('browser_upload', { paths: [file], ref: 4 });
    E.answerElicitation(rt, (await card()).id, 'decline'); // a new card: the No it was told about is used up
    assert.ok((await p).isError);
    S.updateSettings({ browserSites: { mode: 'ask', allow: ['jobs.example.com'], block: [] } });
    globalThis.agentBusy = true;
    await quick(() => call('browser_open', { url: 'https://late.example.org/x' }));
    E.answerElicitation(rt, (await card()).id, 'accept', {});
    await sleep(30);
    assert.equal((await call('browser_open', { url: 'https://late.example.org/x' })).isError, false);
    await endTurn();
    assert.deepEqual(told(), [], 'the site was used already');
    await quick(() => call('browser_open', { url: 'https://later.example.org/x' }));
    E.answerElicitation(rt, (await card()).id, 'accept', {});
    await sleep(50);
    assert.match(told().join(), /approved "Let the agent use later\.example\.org in Chrome\?" Call browser_open again/);
    S.updateSettings({ browserSites: undefined });
    chrome.sock.destroy();
  });
  await test('Stop, an expired card and a withdrawn one wake nobody; an answer after a stopped tool does', async () => {
    const chrome = await connect(status.port, { instance: 'a', tabs: [{ id: 3, title: 'Jobs', url: 'https://jobs.example.com/apply', active: true }], version: '0.4.4', on: (m) => (m.method === 'where' ? { id: 3, title: 'Jobs', url: 'https://jobs.example.com/apply', ...(m.params.upload ? { target, origin, framed } : {}) } : undefined) });
    for (const why of ['cancelled', 'expired']) {
      globalThis.agentBusy = true;
      await quick(() => call('browser_upload', { paths: [file], ref: 4 }));
      await card();
      globalThis.agentBusy = false;
      E.cancelElicitations(rt, why);
      await sleep(50);
      assert.deepEqual(told(), [], why);
      assert.ok((await call('browser_upload', { paths: [file], ref: 4 })).isError);
    }
    globalThis.agentBusy = true;
    await quick(() => call('browser_upload', { paths: [file], ref: 4 }));
    E.answerElicitation(rt, (await card()).id, 'accept', {});
    ORCH.userCancelled(thread.id); // Yes, then Stop before the agent used it
    await endTurn();
    ORCH.userSent(thread.id);
    await endTurn();
    assert.deepEqual(told(), [], 'Stop takes the answer back');
    assert.match((await call('browser_upload', { paths: [file], ref: 4 })).text, /^ok/);
    globalThis.agentBusy = true;
    ORCH.userCancelled(thread.id); // "stop this tool" makes the chat quiet while the turn goes on
    await quick(() => call('browser_upload', { paths: [file], ref: 4 }));
    await endTurn();
    E.answerElicitation(rt, (await card()).id, 'accept', {});
    await sleep(50);
    assert.match(told().join(), /The user approved "Upload cv\.pdf/);
    chrome.sock.destroy();
  });
} finally {
  B.stopBrowserBridge();
  ORCH.stopOrchestrator();
  rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${pass} passed, 0 failed`);
process.exit(0);
