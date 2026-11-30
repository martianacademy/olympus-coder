/**
 * Adding an MCP server that wants a sign-in, and signing in to it: the real app (hidden), the real mcp-remote (through
 * npx), a login server on loopback and a stand-in for the browser. No account, no real browser, nothing in ~/.mcp-auth.
 *   npx electron-vite build && node tests/mcpSignIn.e2e.mjs        (needs npm for mcp-remote; macOS and Linux)
 *   APP_BIN="/Applications/Olympus Coder.app/Contents/MacOS/Olympus Coder" checks a packaged app.
 */
import { execSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = process.env.REPO ?? dirname(dirname(fileURLToPath(import.meta.url)));
const ELECTRON = join(REPO, process.platform === 'darwin' ? 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron' : 'node_modules/electron/dist/electron');
const BIN = process.env.APP_BIN ?? ELECTRON;
if (process.platform === 'win32' || !existsSync(BIN)) {
  console.error('NOT RUN: macOS or Linux with Electron installed.');
  process.exit(2);
}
const scratch = mkdtempSync(join(tmpdir(), 'olympus-mcp-signin-'));
const dir = (n) => (mkdirSync(join(scratch, n), { recursive: true }), join(scratch, n));
const [ud, shared, auth, bin] = [dir('ud'), dir('shared'), dir('auth'), dir('bin')];
const base = 25_000 + Math.floor(Math.random() * 3000);
const [appPort, phonePort, bridgePort, webPort] = [base, base + 1, base + 2, base + 3];

// The browser: `open` (macOS) and `xdg-open` (Linux) come first on the app's PATH, which it takes from the login shell.
const modeFile = join(scratch, 'mode');
const opensFile = join(scratch, 'opens');
const browser = `#!/bin/sh
for a in "$@"; do case "$a" in http*) U="$a";; esac; done
echo "$U" >> '${opensFile}'
case "$(cat '${modeFile}')" in
  approve) curl -sL --max-time 20 "$U" > /dev/null ;;
  deny) curl -sL --max-time 20 "$U&deny=1" > /dev/null ;;
esac
`;
for (const n of ['open', 'xdg-open']) {
  writeFileSync(join(bin, n), browser);
  chmodSync(join(bin, n), 0o755);
}
const path = `${bin}:${process.env.PATH}`;
writeFileSync(join(scratch, 'shell'), `#!/bin/sh\nprintf "__AGENTDESK__%s__AGENTDESK__" '${path}'\n`);
chmodSync(join(scratch, 'shell'), 0o755);
const mode = (m) => writeFileSync(modeFile, m);
const opens = () => (existsSync(opensFile) ? readFileSync(opensFile, 'utf8').trim().split('\n').length : 0);

// The login server and the MCP server behind it: registration, PKCE, refresh.
const site = `http://127.0.0.1:${webPort}`;
const url = `${site}/mcp`;
const codes = new Map();
const tokens = new Map();
const refresh = new Set();
let renewed = 0;
const web = createServer(async (q, s) => {
  const u = new URL(q.url, site);
  let text = '';
  for await (const d of q) text += d;
  const json = (code, o, h = {}) => (s.writeHead(code, { 'content-type': 'application/json', ...h }), s.end(o === undefined ? '' : JSON.stringify(o)));
  if (u.pathname.startsWith('/.well-known/oauth-protected-resource')) return json(200, { resource: url, authorization_servers: [site] });
  if (u.pathname.startsWith('/.well-known/oauth-authorization-server')) {
    return json(200, { issuer: site, authorization_endpoint: `${site}/authorize`, token_endpoint: `${site}/token`, registration_endpoint: `${site}/register`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] });
  }
  if (u.pathname === '/register') {
    const b = JSON.parse(text);
    return json(201, { ...b, client_id: randomUUID(), token_endpoint_auth_method: 'none' });
  }
  if (u.pathname === '/authorize') {
    const back = new URL(u.searchParams.get('redirect_uri'));
    if (u.searchParams.get('state')) back.searchParams.set('state', u.searchParams.get('state'));
    if (u.searchParams.get('deny')) back.searchParams.set('error', 'access_denied');
    else {
      const c = randomUUID();
      codes.set(c, u.searchParams.get('code_challenge'));
      back.searchParams.set('code', c);
    }
    s.writeHead(302, { location: back.href });
    return s.end();
  }
  if (u.pathname === '/token') {
    const p = new URLSearchParams(text);
    if (p.get('grant_type') === 'refresh_token') {
      if (!refresh.has(p.get('refresh_token'))) return json(400, { error: 'invalid_grant' });
      renewed++;
    } else {
      const challenge = codes.get(p.get('code'));
      codes.delete(p.get('code'));
      if (!challenge || createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url') !== challenge) return json(400, { error: 'invalid_grant' });
    }
    const [access_token, refresh_token] = [randomUUID(), randomUUID()];
    tokens.set(access_token, true);
    refresh.add(refresh_token);
    return json(200, { access_token, refresh_token, token_type: 'Bearer', expires_in: 3600 });
  }
  if (u.pathname !== '/mcp') return json(404, {});
  if (!tokens.get(/^Bearer (.+)$/.exec(q.headers.authorization ?? '')?.[1])) return json(401, { error: 'invalid_token' }, { 'www-authenticate': `Bearer resource_metadata="${site}/.well-known/oauth-protected-resource"` });
  if (q.method !== 'POST') return json(405, {});
  const m = JSON.parse(text);
  if (m.id === undefined) return json(202);
  const result = { initialize: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } }, 'tools/list': { tools: ['alpha', 'beta', 'gamma'].map((name) => ({ name, description: name, inputSchema: { type: 'object' } })) } }[m.method];
  json(200, { jsonrpc: '2.0', id: m.id, result: result ?? {} });
});
await new Promise((r) => web.listen(webPort, '127.0.0.1', r));

writeFileSync(
  join(ud, 'settings.json'),
  JSON.stringify({
    onboarded: true, uiMode: 'code', sharedRoot: shared, migratedFromAgents: true, customAgents: [], connectors: [], seededConnectors: ['chrome-devtools'],
    updateMode: 'off', profile: { name: 'Test' }, remote: { enabled: false, lan: false, port: phonePort, relayUrl: 'http://127.0.0.1:9' },
  }),
);
writeFileSync(join(shared, 'projects.json'), '[]');
const env = { ...process.env, SHELL: join(scratch, 'shell'), PATH: path, OLYMPUS_TEST_HIDDEN: '1', AGENTDESK_SHARED_ROOT: shared, OLYMPUS_TEST_BRIDGE_PORT: String(bridgePort), OLYMPUS_TEST_OPEN: '/usr/bin/true', MCP_REMOTE_CONFIG_DIR: auth };
delete env.ELECTRON_RUN_AS_NODE;
delete env.OLYMPUS_HOME;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (p, ms) => Promise.race([p, sleep(ms).then(() => null)]);
/** mcp-remote processes of this test. */
const left = () => execSync('ps -axo pid,command', { encoding: 'utf8' }).split('\n').filter((l) => l.includes(url) && l.includes('mcp-remote')).map((l) => l.trim());
let passed = 0;
let failed = 0;
const check = (name, ok, extra = '') => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  (${String(extra).split('\n')[0]})` : ''}`);
};
const noneLeft = async (name) => {
  for (let i = 0; i < 30 && left().length; i++) await sleep(100);
  check(name, left().length === 0, left().join(' | ').slice(0, 160));
};

const app = spawn(BIN, [...(process.env.APP_BIN ? [] : [REPO]), `--remote-debugging-port=${appPort}`, `--user-data-dir=${ud}`], { env, stdio: 'ignore' });
try {
  let target;
  for (let i = 0; i < 200 && !target; i++) {
    await sleep(150);
    target = await fetch(`http://127.0.0.1:${appPort}/json/list`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page' && t.url.includes('index.html'))).catch(() => undefined);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id) pending.get(m.id)?.(m);
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((r) => (pending.set(++id, r), ws.send(JSON.stringify({ id, method, params }))));
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'evaluate failed');
    return r.result?.result?.value;
  };
  await send('Runtime.enable');
  for (let i = 0; i < 100 && !(await evaluate('Boolean(window.desk)')); i++) await sleep(100);
  const call = (method, ...args) => evaluate(`window.desk.invoke(${JSON.stringify(method)}, ...${JSON.stringify(args)})`);
  const saved = () => JSON.parse(readFileSync(join(ud, 'settings.json'), 'utf8')).connectors.find((c) => c.name === 'Test server');
  const signIn = (cid) => call('mcp.signInConnector', cid);

  check('the official servers are listed', (await call('mcp.catalog'))?.length > 30);
  const added = await call('mcp.add', { name: 'Test server', url });
  check('adding it says that it wants a sign-in', added?.ok && added.needsSignIn, added?.message);
  await sleep(600);
  check('it is held back from the agents until then', saved()?.needsSignIn === true);
  check('adding opens no browser', opens() === 0);

  mode('ignore');
  let run = signIn(added.id);
  for (let i = 0; i < 900 && !opens(); i++) await sleep(100);
  check('Sign in opens the browser', opens() === 1);
  check('a second press while it waits is refused', (await signIn(added.id))?.ok === false);
  check('Cancel ends it', (await call('mcp.cancelSignIn', added.id)) === true && (await within(run, 8000))?.message === 'Sign-in cancelled.');
  await noneLeft('Cancel leaves no process');

  mode('deny');
  const started = Date.now();
  run = signIn(added.id);
  const denied = await within(run, 30_000);
  check('refused in the browser: said at once', denied?.ok === false && /refused in the browser/.test(denied.message), denied ? `${((Date.now() - started) / 1000).toFixed(1)} s: ${denied.message}` : 'still waiting after 30 s');
  if (!denied) {
    await call('mcp.cancelSignIn', added.id);
    await within(run, 5000);
  }
  await noneLeft('refused: no process left');
  await sleep(600);
  check('refused: still held back', saved()?.needsSignIn === true);

  mode('approve');
  const before = opens();
  const ok = await within(signIn(added.id), 60_000);
  check('approved: signed in, with its tools', ok?.ok && ok.tools === 3, ok?.message);
  check('approved: the browser opened once', opens() - before === 1);
  await sleep(1500);
  check('approved: agents get it now', Boolean(saved()) && !saved().needsSignIn && saved().tools?.length === 3);
  await noneLeft('approved: no process left');

  const seen = opens();
  check('later it works without the browser', (await within(signIn(added.id), 40_000))?.ok === true && opens() === seen);
  tokens.clear();
  check('an expired token is renewed without the browser', (await within(signIn(added.id), 40_000))?.ok === true && opens() === seen && renewed > 0);
  check('the same address is not added twice', /already added/.test((await call('mcp.add', { name: 'Again', url }))?.message ?? ''));
  check('no page errors', errors.length === 0, errors.join('; '));
} catch (e) {
  failed++;
  console.log(`FAIL  ${e.stack}`);
} finally {
  app.kill('SIGKILL');
  await sleep(500);
  for (const l of left()) try { process.kill(Number(l.split(' ')[0])); } catch { /* gone */ }
  web.close();
  web.closeAllConnections();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
