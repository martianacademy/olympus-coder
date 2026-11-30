// Unit tests: the MCP tab's view helpers (src/renderer/src/mcpView.ts) — where a server comes from and its short
// name, filter buckets, the tool bar's segments (top servers, other servers, built-in tools) and search.
// Run: node tests/mcpView.unit.mjs   (Node ≥ 23 strips the TypeScript types itself; no Electron needed)
import assert from 'node:assert/strict';

const V = await import('../src/renderer/src/mcpView.ts');

let pass = 0;
const test = (name, fn) => {
  fn();
  pass++;
  console.log(`ok - ${name}`);
};

test('origin and short name from Claude Code server names', () => {
  assert.deepEqual(V.originOf({ name: 'olympus', source: 'olympus' }), { origin: 'olympus', name: 'Olympus tools' });
  assert.deepEqual(V.originOf({ name: 'chrome-devtools', source: 'connector' }), { origin: 'connector', name: 'chrome-devtools' });
  assert.deepEqual(V.originOf({ name: 'claude.ai Vercel', source: 'agent' }), { origin: 'claudeai', name: 'Vercel' });
  assert.deepEqual(V.originOf({ name: 'plugin:design:google calendar', source: 'agent' }), { origin: 'plugin', name: 'google calendar', detail: 'design' });
  assert.deepEqual(V.originOf({ name: 'hyperframes-notes', source: 'agent' }), { origin: 'config', name: 'hyperframes-notes' });
});

test('filter buckets', () => {
  assert.equal(V.filterOf('ready'), 'on');
  assert.equal(V.filterOf('sent'), 'on');
  assert.equal(V.filterOf('needs-auth'), 'auth');
  assert.equal(V.filterOf('failed'), 'failed');
  assert.equal(V.filterOf('skipped'), 'off');
});

const status = {
  threadId: 't', agentId: 'claude',
  agentReport: { at: 1, toolCount: 400, version: '2' },
  servers: [
    { name: 'claude.ai Vercel', source: 'agent', transport: 'stdio', state: 'ready', at: 1, tools: 287, toolNames: ['list_projects', 'get_project'] },
    { name: 'olympus', source: 'olympus', transport: 'http', state: 'ready', at: 1, tools: 29 },
    { name: 'a', source: 'agent', transport: 'stdio', state: 'ready', at: 1, tools: 10 },
    { name: 'b', source: 'agent', transport: 'stdio', state: 'ready', at: 1, tools: 5 },
    { name: 'c', source: 'agent', transport: 'stdio', state: 'ready', at: 1, tools: 3 },
    { name: 'plugin:design:slack', source: 'agent', transport: 'stdio', state: 'needs-auth', at: 1 },
    { name: 'x', source: 'agent', transport: 'stdio', state: 'failed', at: 1 },
    { name: 'y', source: 'agent', transport: 'stdio', state: 'skipped', at: 1 },
  ],
};

test('summary: counts, total from the agent, top 4 + other servers + built-in', () => {
  const s = V.summarize(status);
  assert.equal(s.servers, 8);
  assert.deepEqual(s.counts, { on: 5, auth: 1, failed: 1, off: 1 });
  assert.equal(s.tools, 400);
  assert.equal(s.top[0].name, 'claude.ai Vercel');
  assert.deepEqual(s.segments[0].server, { name: 'claude.ai Vercel', source: 'agent' });
  const withIcon = V.summarize({ ...status, servers: status.servers.map((x, i) => (i === 0 ? { ...x, iconDomain: 'vercel.com' } : x)) });
  assert.equal(withIcon.segments[0].server.iconDomain, 'vercel.com');
  assert.deepEqual(s.segments.map(({ server: _s, ...rest }) => rest), [
    { name: 'Vercel', tools: 287 },
    { name: 'Olympus tools', tools: 29 },
    { name: 'a', tools: 10 },
    { name: 'b', tools: 5 },
    { name: 'Other servers', tools: 3, kind: 'other' },
    { name: 'Built-in', tools: 66, kind: 'builtin' },
  ]);
  assert.equal(V.summarize(null).tools, 0);
  // Before any tool counts: the stack still shows the servers, those that are on first.
  const early = V.summarize({ threadId: 't', agentId: 'claude', servers: [
    { name: 'x', source: 'agent', transport: 'stdio', state: 'failed', at: 1 },
    { name: 'olympus', source: 'olympus', transport: 'http', state: 'sent', at: 1 },
  ] });
  assert.deepEqual(early.top.map((s) => s.name), ['olympus', 'x']);
});

test('search matches server names, plugin names and tool names', () => {
  assert.deepEqual(V.matchesQuery(status.servers[0], ''), { server: true, tools: [] });
  assert.deepEqual(V.matchesQuery(status.servers[0], 'vercel'), { server: true, tools: [] });
  assert.deepEqual(V.matchesQuery(status.servers[0], 'GET_'), { server: true, tools: ['get_project'] });
  assert.equal(V.matchesQuery(status.servers[5], 'design').server, true);
  assert.equal(V.matchesQuery(status.servers[6], 'vercel').server, false);
});

console.log(`\n${pass}/4 passed`);
