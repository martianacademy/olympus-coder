// Unit test: tools on demand and "Add server" with real child processes and a real HTTP server (src/main/mcpHub.ts,
// mcpConnect.ts, connectors.ts): a command that ends at once, a lost session, an edited, disabled or removed connector.
// Run: node tests/mcpHub.unit.mjs
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const APP = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync(join(tmpdir(), 'olympus-mcp-hub-unit-'));
const [UD, HOME, SHARED] = ['userData', 'home', 'shared'].map((d) => (mkdirSync(join(TMP, d), { recursive: true }), join(TMP, d)));
process.env.HOME = HOME;
process.env.AGENTDESK_SHARED_ROOT = SHARED;
writeFileSync(join(UD, 'settings.json'), JSON.stringify({ sharedRoot: SHARED, designVersion: 2, mcpOnDemand: true, connectors: [], seededConnectors: ['chrome-devtools'] }));

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'electron') return { url: 'mock:electron', shortCircuit: true };
    if (spec === './orchestrator' || spec.endsWith('/src/main/orchestrator.ts')) return { url: 'mock:orchestrator', shortCircuit: true };
    if (spec.startsWith('@shared/')) spec = pathToFileURL(`${APP}/src/shared/${spec.slice(8)}.ts`).href;
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith('.') || spec.startsWith('file:')) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
  load(url, ctx, next) {
    if (url === 'mock:electron') return { format: 'module', shortCircuit: true, source: `export const app = { getPath: () => ${JSON.stringify(UD)}, getVersion: () => '0', isPackaged: false, on: () => {} }; export const safeStorage = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() }; export const shell = {}; export const BrowserWindow = { getAllWindows: () => [] };` };
    if (url === 'mock:orchestrator') return { format: 'module', shortCircuit: true, source: `export const bridgeEntry = () => ({});` };
    if (url.endsWith('.json')) return { format: 'json', shortCircuit: true, source: readFileSync(fileURLToPath(url), 'utf8') };
    return next(url, ctx);
  },
});

const uncaught = [];
process.on('uncaughtException', (e) => uncaught.push(`${e.code ?? ''} ${e.message}`));

const C = await import(`${APP}/src/main/connectors.ts`);
const HUB = await import(`${APP}/src/main/mcpHub.ts`);
const ADD = await import(`${APP}/src/main/mcpConnect.ts`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
let failed = 0;
async function test(name, fn) {
  uncaught.length = 0;
  try {
    await fn();
    pass++;
    console.log(`PASS  ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${e.message.split('\n').slice(0, 6).join('\n      ')}`);
  }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const gone = async (pid) => {
  for (let i = 0; i < 60 && alive(pid); i++) await sleep(50);
  return !alive(pid);
};
const text = (r) => r.content.map((c) => c.text).join('\n');

// A small stdio MCP server: `who` answers its pid, its first argument and an env value; `die` ends it half-way through a line.
const server = join(TMP, 'server.mjs');
writeFileSync(
  server,
  `import { createInterface } from 'node:readline';
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 't', version: '1' } } });
  if (m.method === 'tools/list') send({ id: m.id, result: { tools: [{ name: 'who', description: 'who are you', inputSchema: { type: 'object', properties: {} } }, { name: 'die', description: 'end', inputSchema: { type: 'object', properties: {} } }] } });
  if (m.method === 'tools/call' && m.params.name === 'who') send({ id: m.id, result: { content: [{ type: 'text', text: JSON.stringify({ pid: process.pid, arg: process.argv[2], env: process.env.HUB_TEST ?? '' }) }] } });
  if (m.method === 'tools/call' && m.params.name === 'die') process.stdout.write('{"jsonrpc":"2.0","id"', () => process.exit(3));
});
`,
);
// Answers the first message and has closed its input by then, so whatever is sent next hits a broken pipe.
const deaf = join(TMP, 'deaf.mjs');
writeFileSync(
  deaf,
  `import { closeSync, readSync, writeSync } from 'node:fs';
readSync(0, Buffer.alloc(65536));
closeSync(0);
writeSync(1, '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{}}}\\n');
setTimeout(() => process.exit(4), 400);
`,
);
const stdio = (name, extra = {}) => ({ name, enabled: true, transport: 'stdio', command: process.execPath, args: [server, 'one'], env: {}, headers: {}, agents: 'all', ...extra });
const who = async (name = 'demo__who') => JSON.parse(text(await HUB.hubCall('codex', name, {})));

try {
  await test('a command that ends at once, or closes its input, is an error message and never an uncaught exception', async () => {
    for (const [command, args] of [['false', []], ['true', []], [process.execPath, [deaf]]]) {
      for (let i = 0; i < 2; i++) {
        const out = await ADD.addMcpServer({ name: `Bad ${i}`, command, args });
        assert.match(out.message, /did not start/, out.message);
        const id = out.id;
        assert.equal((await ADD.signInMcpServer(id)).ok, false);
        const called = await HUB.hubCall('codex', `bad-${i}__x`, {});
        assert.ok(called.isError && /could not start/.test(text(called)), text(called));
        C.removeConnector(id);
      }
    }
    await sleep(300);
    assert.deepEqual(uncaught, []);
  });

  await test('a server that dies is started again by the next call, also when it died half-way through a line', async () => {
    C.saveConnector(stdio('Frail'));
    const a = await who('frail__who');
    const dead = await HUB.hubCall('codex', 'frail__die', {});
    assert.ok(dead.isError, text(dead));
    assert.ok(await gone(a.pid));
    const b = await who('frail__who');
    assert.notEqual(b.pid, a.pid);
    assert.deepEqual(uncaught, []);
  });

  await test('an edited connector runs with its new command and env; the old process ends', async () => {
    C.saveConnector(stdio('Demo'));
    const before = await who();
    assert.equal(before.arg, 'one');
    C.saveConnector(stdio('Demo', { id: 'demo', args: [server, 'two'], env: { HUB_TEST: 'new value' } }));
    const after = await who();
    assert.deepEqual([after.arg, after.env], ['two', 'new value']);
    assert.ok(await gone(before.pid), 'the old process is still running');
    assert.equal((await who()).pid, after.pid, 'an unchanged connector keeps its process');
  });

  await test('a disabled or removed connector stops running, and its tools are gone', async () => {
    C.saveConnector(stdio('Third'));
    const { pid } = await who('third__who');
    C.saveConnector(stdio('Other'));
    const other = await who('other__who');
    C.saveConnector(stdio('Third', { id: 'third', enabled: false }));
    assert.match(await HUB.hubSearch('codex', 'who are you'), /other__who/);
    assert.ok(await gone(pid), 'disabled, but still running');
    C.removeConnector('other');
    assert.doesNotMatch(await HUB.hubSearch('codex', 'who are you'), /other__who/);
    assert.ok(await gone(other.pid), 'removed, but still running');
  });

  for (const status of [404, 400]) {
    await test(`HTTP: the server forgot the session (${status}): the call signs on again and goes through, once`, async () => {
      let session = 0;
      let calls = 0;
      const srv = createServer((req, res) => {
        let body = '';
        req.on('data', (d) => (body += d));
        req.on('end', () => {
          const m = JSON.parse(body);
          if (m.method !== 'initialize' && req.headers['mcp-session-id'] !== `s${session}`) return res.writeHead(status).end();
          const reply = (result, headers = {}) => (res.writeHead(200, { 'content-type': 'application/json', ...headers }), res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result })));
          if (m.method === 'initialize') return reply({ protocolVersion: '2025-06-18', capabilities: {} }, { 'mcp-session-id': `s${++session}` });
          if (m.id === undefined) return res.writeHead(202).end();
          if (m.method === 'tools/list') return reply({ tools: [{ name: 'ping', inputSchema: { type: 'object' } }, { name: 'bad', inputSchema: { type: 'object' } }] });
          if (m.params.name === 'bad') return (calls++, res.writeHead(500).end());
          calls++;
          return reply({ content: [{ type: 'text', text: `pong ${session}` }] });
        });
      });
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      C.saveConnector({ name: `Web ${status}`, enabled: true, transport: 'http', url: `http://127.0.0.1:${srv.address().port}/mcp`, env: {}, headers: {}, agents: 'all' });
      const ping = async () => text(await HUB.hubCall('codex', `web-${status}__ping`, {}));
      assert.equal(await ping(), 'pong 1');
      session = 50; // the server was restarted
      assert.equal(await ping(), 'pong 51');
      assert.equal(calls, 2, 'no call ran twice');
      session = 80;
      assert.deepEqual(await Promise.all([ping(), ping(), ping()]), ['pong 81', 'pong 81', 'pong 81'], 'calls at the same time share one new session');
      assert.equal(calls, 5);
      const bad = await HUB.hubCall('codex', `web-${status}__bad`, {});
      assert.ok(bad.isError && /HTTP 500/.test(text(bad)), text(bad));
      assert.equal(calls, 6, 'another error is not retried');
      srv.close();
      srv.closeAllConnections();
      C.removeConnector(`web-${status}`);
    });
  }
} finally {
  HUB.stopHub();
  rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
