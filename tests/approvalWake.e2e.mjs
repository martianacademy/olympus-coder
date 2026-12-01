/**
 * The user answers a card ("Your turn in Chrome", an upload) after the agent has ended its turn: Olympus tells the
 * agent, which carries on. The real app (hidden), a scratch profile, the real 50 s wait, real clicks on the cards; the
 * agent (ACP) and Chrome are stand-ins. Takes about a minute and a half.
 *   npx electron-vite build && node tests/approvalWake.e2e.mjs
 *   APP_BIN="/Applications/Olympus Coder.app/Contents/MacOS/Olympus Coder" checks a packaged app. SHOTS=<dir> keeps pictures.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = process.env.REPO ?? dirname(dirname(fileURLToPath(import.meta.url)));
const ELECTRON = join(REPO, 'node_modules/electron/dist', readFileSync(join(REPO, 'node_modules/electron/path.txt'), 'utf8').trim());
const BIN = process.env.APP_BIN ?? ELECTRON;
if (!existsSync(BIN)) {
  console.error('NOT RUN: Electron is not installed.');
  process.exit(2);
}
const EXTENSION_ID = /OLYMPUS_EXTENSION_ID = '(\w+)'/.exec(readFileSync(join(REPO, 'src/main/browserBridge.ts'), 'utf8'))[1];
const scratch = mkdtempSync(join(tmpdir(), 'olympus-approval-wake-'));
const dir = (n) => (mkdirSync(join(scratch, n), { recursive: true }), join(scratch, n));
const [ud, shared] = [dir('ud'), dir('shared')];
const base = 31_000 + Math.floor(Math.random() * 3000);
const log = join(scratch, 'agent.jsonl');
const cv = join(scratch, 'cv.pdf');
writeFileSync(cv, 'PDF!');

const agent = join(scratch, 'agent.mjs');
writeFileSync(
  agent,
  `import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');
const note = (o) => appendFileSync(${JSON.stringify(log)}, JSON.stringify({ at: Date.now(), ...o }) + '\\n');
const servers = new Map();
let n = 0;
const stopped = new Set();
async function tool(sessionId, name, args) {
  const s = servers.get(sessionId);
  const headers = Object.fromEntries((s.headers ?? []).map((h) => [h.name, h.value]));
  const ac = new AbortController();
  const poll = setInterval(() => stopped.has(sessionId) && ac.abort(), 100);
  try {
    const r = await fetch(s.url, { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    return (await r.json()).result.content.map((c) => c.text).join('\\n');
  } catch (e) { return 'DROPPED'; } finally { clearInterval(poll); }
}
createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  const ok = (result) => send({ id: m.id, result });
  if (m.method === 'initialize') return ok({ protocolVersion: 1, agentInfo: { name: 'stand-in', version: '1' }, authMethods: [], agentCapabilities: { mcpCapabilities: { http: true } } });
  if (m.method === 'session/new') {
    const sessionId = 's' + ++n;
    servers.set(sessionId, m.params.mcpServers.find((s) => s.name.startsWith('olympus')));
    return ok({ sessionId });
  }
  if (m.method === 'session/cancel') return void stopped.add(m.params.sessionId);
  if (m.method === 'session/prompt') {
    const { sessionId, prompt } = m.params;
    stopped.delete(sessionId);
    const text = prompt.filter((b) => b.type === 'text').map((b) => b.text).join('\\n');
    note({ sessionId, text });
    const say = (t) => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } } } });
    const step = /STEP (\\w+)/.exec(text)?.[1];
    const uploads = text.includes('UPLOAD') || text.includes('browser_upload');
    if (step || uploads) {
      const out = await tool(sessionId, uploads ? 'browser_upload' : 'browser_handoff', uploads ? { paths: [${JSON.stringify(cv)}], ref: 4 } : { message: 'Step ' + step });
      note({ sessionId, result: out });
      say(text.startsWith('[Olympus Coder]') ? 'CARRIED ON: ' + out : 'ENDING: ' + out);
    } else say(text.startsWith('[Olympus Coder]') ? 'CARRIED ON' : 'HELLO');
    return ok({ stopReason: stopped.has(sessionId) ? 'cancelled' : 'end_turn' });
  }
  if (m.id !== undefined) ok({});
});
`,
);

const T = Date.now() - 3_600_000;
const chats = ['late', 'fast', 'chrome', 'no', 'upload', 'stop'];
chats.forEach((id, i) => writeFileSync(join(dir('shared/threads/p1'), `${id}.json`), JSON.stringify({ acpSessions: {}, id, projectId: 'p1', title: `Chat ${id}`, agentId: 'standin', createdAt: T - i * 1000, updatedAt: T - i * 1000, items: [] })));
writeFileSync(join(shared, 'projects.json'), JSON.stringify([{ id: 'p1', name: 'demo', path: dir('proj'), createdAt: 1000 }]));
writeFileSync(
  join(ud, 'settings.json'),
  JSON.stringify({
    onboarded: true, uiMode: 'code', sharedRoot: shared, migratedFromAgents: true, connectors: [], seededConnectors: ['chrome-devtools'], defaultAgent: 'standin', lastProjectId: 'p1', lastThreadId: 'late', injectSharedContext: false,
    customAgents: [{ id: 'standin', name: 'Stand-in', badge: 'SI', color: '#888888', description: '', builtin: false, command: process.execPath, args: [agent] }],
    designVersion: 2, updateMode: 'off', profile: { name: 'Test' }, remote: { enabled: false, lan: false, port: base + 1, relayUrl: 'http://127.0.0.1:9' },
  }),
);
const env = { ...process.env, OLYMPUS_TEST_HIDDEN: '1', AGENTDESK_SHARED_ROOT: shared, OLYMPUS_TEST_BRIDGE_PORT: String(base + 2), OLYMPUS_TEST_OPEN: '/usr/bin/true', OLYMPUS_CLAUDE_ADAPTER: join(scratch, 'no-such-claude'), OLYMPUS_AGY_BIN: join(scratch, 'no-such-agy') };
delete env.ELECTRON_RUN_AS_NODE;
delete env.OLYMPUS_HOME;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
let failed = 0;
const check = (name, ok, extra) => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra === undefined ? '' : `  (${JSON.stringify(extra).slice(0, 260)})`}`);
};

/** A stand-in for the Chrome extension. */
const inChrome = new Map(); // "Step x" → the user presses Done on the card in the page
const uploads = [];
function chrome(port) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: '/', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64'), Origin: `chrome-extension://${EXTENSION_ID}` } });
    req.on('error', reject);
    req.on('upgrade', (_r, sock) => {
      const send = (obj) => {
        const body = Buffer.from(JSON.stringify(obj));
        const mask = randomBytes(4);
        sock.write(Buffer.concat([body.length < 126 ? Buffer.from([0x81, 0x80 | body.length]) : Buffer.from([0x81, 0xfe, body.length >> 8, body.length & 255]), mask, Buffer.from(body.map((b, i) => b ^ mask[i & 3]))]));
      };
      let buf = Buffer.alloc(0);
      sock.on('error', () => {});
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        while (buf.length >= 2) {
          let [len, off] = [buf[1] & 0x7f, 2];
          if (len === 126) [len, off] = [buf.readUInt16BE(2), 4];
          if (buf.length < off + len) return;
          const op = buf[0] & 15;
          const text = buf.subarray(off, off + len).toString();
          buf = buf.subarray(off + len);
          if (op !== 1) continue;
          const m = JSON.parse(text);
          if (!m.method) continue;
          if (m.method === 'handoff' && !m.params.end) inChrome.set(m.params.message, () => send({ id: m.id, result: { by: 'user' } }));
          else if (m.method === 'where') send({ id: m.id, result: { id: 3, title: 'Jobs', url: 'https://jobs.example.com/apply', target: 'doc:1', origin: 'https://jobs.example.com', framed: false } });
          else {
            if (m.method === 'upload') uploads.push(m.params.files[0].name);
            send({ id: m.id, result: { ok: true, detail: 'attached' } });
          }
        }
      });
      send({ type: 'hello', version: '0.4.4', paused: false, instance: 'a' });
      resolve(sock);
    });
    req.end();
  });
}

const app = spawn(BIN, [...(process.env.APP_BIN ? [] : [REPO]), `--remote-debugging-port=${base}`, `--user-data-dir=${ud}`], { env, stdio: 'ignore' });
let sock;
try {
  let target;
  for (let i = 0; i < 200 && !target; i++) {
    await sleep(150);
    target = await fetch(`http://127.0.0.1:${base}/json/list`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page' && t.url.includes('index.html'))).catch(() => undefined);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id) pending.get(m.id)?.(m);
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((r) => (pending.set(++id, r), ws.send(JSON.stringify({ id, method, params }))));
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'evaluate failed');
    return r.result?.result?.value;
  };
  const until = async (fn, ms = 8000) => {
    for (let t = 0; t < ms; t += 80) {
      const v = await fn();
      if (v) return v;
      await sleep(80);
    }
    return undefined;
  };
  await send('Runtime.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false });
  const shot = async (name) => {
    if (!process.env.SHOTS) return;
    mkdirSync(process.env.SHOTS, { recursive: true });
    writeFileSync(join(process.env.SHOTS, name), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  };
  const click = async (sel) => {
    const p = await until(() => evaluate(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].at(-1); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`));
    if (!p) throw new Error(`not on the page: ${sel}`);
    await sleep(250);
    const q = await evaluate(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].at(-1); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...q, button: 'left', clickCount: 1 });
    await sleep(250);
  };
  const open = async (chat) => {
    // The chat on screen, not just the row: a click must never land on another chat's card.
    const shown = () => evaluate(`document.querySelector('.sidebar .thread-row.active')?.dataset.threadId === '${chat}' && document.body.innerText.includes('${chat === 'upload' ? 'UPLOAD it' : `STEP ${chat}`}')`);
    for (let i = 0; i < 5 && !(await shown()); i++) {
      await click(`.sidebar [data-testid="sidebar-thread"][data-thread-id="${chat}"]`);
      await until(shown, 2500);
    }
    if (!(await shown())) throw new Error(`chat ${chat} did not open`);
    await sleep(300);
  };
  const thread = (chat) => evaluate(`window.desk.invoke('tasks.thread', ${JSON.stringify(chat)})`);
  const items = async (chat) => (await thread(chat)).items;
  const write = (chat, text) => evaluate(`window.desk.invoke('queue.submit', ${JSON.stringify(chat)}, ${JSON.stringify(text)}, []).then(() => 1)`);
  const idle = async (chat) => !(await evaluate(`document.querySelector('[data-testid="sidebar-thread"][data-thread-id="${chat}"] .spin, [data-testid="sidebar-thread"][data-thread-id="${chat}"] [data-running]') !== null`)) && (await items(chat)).some((i) => i.kind === 'agent' && /ENDING/.test(i.text));
  const card = async (chat) => (await items(chat)).filter((i) => i.kind === 'elicitation').at(-1);
  const fromApp = async (chat) => (await items(chat)).filter((i) => i.kind === 'user' && /^\[Olympus Coder\]/.test(i.text)).map((i) => i.text);
  const replies = async (chat) => (await items(chat)).filter((i) => i.kind === 'agent').map((i) => i.text);
  const heard = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

  sock = await until(() => chrome(base + 2).catch(() => undefined));
  check('the stand-in Chrome is connected', Boolean(sock));
  for (const chat of chats) await write(chat, chat === 'upload' ? 'UPLOAD it' : `STEP ${chat}`);
  for (const chat of chats) if (!(await until(() => card(chat), 20_000))) throw new Error(`no card in ${chat}`);

  // Answered while the agent's call waits: as before, no message.
  await open('fast');
  await click('[data-testid="confirm-yes"]');
  check('answered in time: the call itself gets it', await until(async () => (await replies('fast')).some((t) => /ENDING: The user says it is done/.test(t))));
  await sleep(1500);
  check('… and the agent gets no extra message', (await fromApp('fast')).length === 0);

  // Stop while it waits.
  await evaluate(`window.desk.invoke('chat.cancel', 'stop').then(() => 1)`);
  check('Stop closes the card', await until(async () => (await card('stop')).resolved === 'cancelled'));

  console.log('… the real 50 s wait');
  for (const chat of ['late', 'chrome', 'no', 'upload']) if (!(await until(() => idle(chat), 70_000))) throw new Error(`the turn in ${chat} did not end`);
  await sleep(1200);
  check('the turns are over, the cards are still open', (await Promise.all(['late', 'chrome', 'no', 'upload'].map(card))).every((c) => !c.resolved));
  check('nobody was told anything yet', (await Promise.all(chats.map(fromApp))).flat().length === 0);

  await open('late');
  await shot('1-card-open-turn-over.png');
  const pressed = Date.now();
  await click('[data-testid="confirm-yes"]');
  const told = await until(async () => heard().find((h) => /^\[Olympus Coder\].*Step late/s.test(h.text ?? '')), 6000);
  check('"Done, continue" after the turn: the agent is told and starts working again', Boolean(told), told ? { ms: told.at - pressed, text: told.text } : 'never told');
  check('… the chat shows it going on', await until(async () => (await replies('late')).includes('CARRIED ON')));
  await sleep(400);
  await shot('2-agent-carried-on.png');

  inChrome.get('Step chrome')();
  check('Done pressed in Chrome: told too', await until(async () => (await replies('chrome')).includes('CARRIED ON')), (await fromApp('chrome'))[0]);

  await open('no');
  await click('[data-testid="confirm-no"]');
  check('Cancel on the card: the agent learns it was declined', await until(async () => /The user declined/.test((await fromApp('no'))[0] ?? '')), (await fromApp('no'))[0]);

  check('the upload has not happened', uploads.length === 0);
  await open('upload');
  await click('[data-testid="confirm-yes"]');
  check('"Upload" after the turn: the agent calls again and the file goes', Boolean(await until(() => uploads.length === 1, 6000)), await fromApp('upload'));
  await until(async () => (await replies('upload')).some((t) => /CARRIED ON/.test(t)));
  check('… without asking a second time', (await items('upload')).filter((i) => i.kind === 'elicitation').length === 1);

  await sleep(2500);
  const all = await Promise.all(chats.map(fromApp));
  check('each answer was told exactly once, a stopped chat stayed quiet', JSON.stringify(all.map((x) => x.length)) === '[1,0,1,1,1,0]', Object.fromEntries(chats.map((c, i) => [c, all[i].length])));
  check('no page errors', errors.length === 0, errors.length ? errors : undefined);
} catch (e) {
  failed++;
  console.log(`FAIL  ${e.stack}`);
} finally {
  sock?.destroy();
  app.kill('SIGKILL');
  await sleep(500);
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
