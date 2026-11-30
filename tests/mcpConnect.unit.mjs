// Unit tests: does an MCP endpoint need a sign-in? (src/main/mcpProbe.ts probeEndpoint) against local HTTP servers:
// 401 + WWW-Authenticate = oauth, initialize + tools/list answered = open, tools/list 401 = oauth, 500 = error.
// Run: node tests/mcpConnect.unit.mjs   (Node ≥ 23 strips the TypeScript types itself; no Electron needed)
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

const { probeEndpoint, refusedLogin } = await import('../src/main/mcpProbe.ts');

function serve(handler) {
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => handler(JSON.parse(body || '{}'), res));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${srv.address().port}/mcp`, close: () => srv.close() }));
  });
}
const json = (res, obj, headers = {}) => {
  res.writeHead(200, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(obj));
};

let pass = 0;
const test = async (name, fn) => {
  await fn();
  pass++;
  console.log(`ok - ${name}`);
};

await test('401 with WWW-Authenticate → oauth', async () => {
  const s = await serve((_m, res) => {
    res.writeHead(401, { 'www-authenticate': 'Bearer resource_metadata="x"' });
    res.end();
  });
  assert.deepEqual(await probeEndpoint(s.url), { kind: 'oauth' });
  s.close();
});

await test('initialize and tools/list answered → open', async () => {
  const s = await serve((m, res) => {
    if (m.method === 'initialize') return json(res, { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 't', version: '1' } } }, { 'mcp-session-id': 's1' });
    if (!m.id) {
      res.writeHead(202);
      return res.end();
    }
    json(res, { jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'a' }] } });
  });
  assert.deepEqual(await probeEndpoint(s.url), { kind: 'open' });
  s.close();
});

await test('initialize open but tools/list wants a token → oauth', async () => {
  const s = await serve((m, res) => {
    if (m.method === 'initialize') return json(res, { jsonrpc: '2.0', id: 1, result: {} });
    if (!m.id) {
      res.writeHead(202);
      return res.end();
    }
    res.writeHead(401);
    res.end();
  });
  assert.deepEqual(await probeEndpoint(s.url), { kind: 'oauth' });
  s.close();
});

await test('server error → error with the status', async () => {
  const s = await serve((_m, res) => {
    res.writeHead(500);
    res.end();
  });
  const r = await probeEndpoint(s.url);
  assert.equal(r.kind, 'error');
  assert.match(r.message, /500/);
  s.close();
});

await test('a login refused in the browser is seen in mcp-remote’s output', () => {
  assert.match(refusedLogin('[38825] Authorization failed: access_denied - access_denied'), /^The sign-in was refused in the browser\./);
  assert.match(refusedLogin('[1] Authorization failed: access_denied - The user said no\r'), /refused in the browser/);
  assert.match(refusedLogin('[1] Authorization failed: invalid_scope - Unknown scope x'), /failed: Unknown scope x\./);
  assert.match(refusedLogin('[1] Authorization failed: server_error'), /failed: server_error\./);
  for (const l of ['[1] Authentication required. Waiting for authorization...', 'https://x.dev/authorize?error=Authorization', '[1] Authorization error: Error']) assert.equal(refusedLogin(l), undefined);
});

console.log(`\n${pass}/5 passed`);
process.exit(0);
