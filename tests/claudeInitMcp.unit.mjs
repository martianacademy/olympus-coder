// Unit tests: Claude Code's raw `system/init` → the chat's MCP server status (src/main/acpMcp.ts claudeInitReport,
// McpStatusStore.applyAgentInit) and the session meta that asks for it (src/main/guide.ts claudeSessionMeta).
// Run: node tests/claudeInitMcp.unit.mjs   (Node ≥ 23 strips the TypeScript types itself; no Electron needed)
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import assert from 'node:assert/strict';

const APP = dirname(dirname(fileURLToPath(import.meta.url)));
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@shared/')) spec = pathToFileURL(`${APP}/src/shared/${spec.slice(8)}.ts`).href;
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith('.') || spec.startsWith('file:')) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});

const M = await import(`${APP}/src/main/acpMcp.ts`);

let pass = 0;
const test = (name, fn) => {
  fn();
  pass++;
  console.log(`PASS  ${name}`);
};

// Shapes as seen live on 2026-11-27 (claude-agent-acp 0.107, Claude Code 2.1.325).
const INIT = {
  type: 'system',
  subtype: 'init',
  claude_code_version: '2.1.325',
  tools: [
    'Bash', 'Read',
    'mcp__olympus__session_info', 'mcp__olympus__run_in_terminal',
    'mcp__claude_ai_Vercel__list_projects', 'mcp__claude_ai_Vercel__get_project', 'mcp__claude_ai_Vercel__list_deployments',
    'mcp__plugin_pdf-viewer_pdf__display_pdf',
    'mcp__chrome-devtools__click',
  ],
  mcp_servers: [
    { name: 'olympus', status: 'connected' },
    { name: 'claude.ai Vercel', status: 'connected', source: 'claudeai' },
    { name: 'plugin:pdf-viewer:pdf', status: 'connected' },
    { name: 'chrome-devtools', status: 'connected' },
    { name: 'plugin:design:slack', status: 'needs-auth' },
    { name: 'plugin:design:gmail', status: 'failed' },
    { name: 'old-server', status: 'disabled' },
    { name: 'slow-server', status: 'pending' },
  ],
};

test('init → every server with the app state; tools counted by Claude\'s tool-name prefix', () => {
  const r = M.claudeInitReport(INIT);
  assert.equal(r.toolCount, 9);
  assert.equal(r.version, '2.1.325');
  const by = Object.fromEntries(r.servers.map((s) => [s.name, s]));
  assert.deepEqual(by['olympus'], { name: 'olympus', state: 'ready', tools: 2, toolNames: ['session_info', 'run_in_terminal'] });
  assert.equal(by['claude.ai Vercel'].tools, 3);
  assert.equal(by['claude.ai Vercel'].agentSource, 'claudeai');
  assert.equal(by['plugin:pdf-viewer:pdf'].tools, 1);
  assert.equal(by['chrome-devtools'].tools, 1);
  assert.deepEqual(by['plugin:design:slack'], { name: 'plugin:design:slack', state: 'needs-auth' });
  assert.deepEqual(by['plugin:design:gmail'], { name: 'plugin:design:gmail', state: 'failed' });
  assert.deepEqual(by['old-server'], { name: 'old-server', state: 'skipped', reason: 'Turned off in Claude Code.' });
  assert.equal(by['slow-server'].state, 'sent');
});

test('only system/init counts', () => {
  assert.equal(M.claudeInitReport({ type: 'system', subtype: 'status' }), null);
  assert.equal(M.claudeInitReport({ type: 'result', subtype: 'success' }), null);
  assert.equal(M.claudeInitReport(undefined), null);
});

test('store: rows Olympus sent take the reported state + tools; the agent\'s own servers are added as `agent`', () => {
  const emitted = [];
  const store = new M.McpStatusStore((s) => emitted.push(s));
  store.begin('t1', 'claude', [
    { name: 'olympus', source: 'olympus', transport: 'http', state: 'sent', at: 1 },
    { name: 'chrome-devtools', source: 'connector', transport: 'stdio', state: 'sent', at: 1 },
  ]);
  const s = store.applyAgentInit('t1', M.claudeInitReport(INIT), 5);
  assert.equal(emitted.length, 2);
  assert.deepEqual(s.agentReport, { at: 5, toolCount: 9, version: '2.1.325' });
  const by = Object.fromEntries(s.servers.map((r) => [r.name, r]));
  assert.equal(by['olympus'].source, 'olympus');
  assert.equal(by['olympus'].state, 'ready');
  assert.equal(by['olympus'].tools, 2);
  assert.equal(by['chrome-devtools'].source, 'connector');
  assert.equal(by['chrome-devtools'].tools, 1);
  assert.equal(by['claude.ai Vercel'].source, 'agent');
  assert.equal(by['claude.ai Vercel'].tools, 3);
  assert.equal(by['plugin:design:slack'].source, 'agent');
  assert.equal(by['plugin:design:slack'].state, 'needs-auth');
  assert.equal(s.servers.length, 8); // 2 sent by Olympus (matched) + 6 of its own
});

test('store: a problem the agent already explained keeps its reason; a later connected clears it', () => {
  const store = new M.McpStatusStore();
  store.begin('t2', 'claude', [{ name: 'my-db', source: 'connector', transport: 'stdio', state: 'sent', at: 1 }]);
  store.apply('t2', { name: 'my-db', state: 'failed', reason: 'spawn my-db ENOENT' }, 2);
  let s = store.applyAgentInit('t2', { servers: [{ name: 'my-db', state: 'failed' }], toolCount: 0 }, 3);
  assert.equal(s.servers[0].reason, 'spawn my-db ENOENT');
  s = store.applyAgentInit('t2', { servers: [{ name: 'my-db', state: 'ready', tools: 4 }], toolCount: 4 }, 4);
  assert.equal(s.servers[0].state, 'ready');
  assert.equal(s.servers[0].reason, undefined);
  assert.equal(s.servers[0].tools, 4);
});

test('store: no session yet → nothing to update', () => {
  const store = new M.McpStatusStore();
  assert.equal(store.applyAgentInit('nope', { servers: [], toolCount: 0 }), undefined);
});

test('init gives each connected server its tool names (prefix stripped)', () => {
  const r = M.claudeInitReport(INIT);
  const v = r.servers.find((s) => s.name === 'claude.ai Vercel');
  assert.deepEqual(v.toolNames, ['list_projects', 'get_project', 'list_deployments']);
  assert.equal(r.servers.find((s) => s.name === 'plugin:design:slack').toolNames, undefined);
});

test('toggle: shown at once (off = no tools, on = connecting); the next init replaces it', () => {
  const store = new M.McpStatusStore();
  store.begin('t3', 'claude', [{ name: 'olympus', source: 'olympus', transport: 'http', state: 'sent', at: 1 }]);
  store.applyAgentInit('t3', M.claudeInitReport(INIT), 2);
  let s = store.markToggled('t3', 'claude.ai Vercel', false, 3);
  assert.equal(s.agentReport.toolCount, 9 - 3); // its tools left the session
  let v = s.servers.find((r) => r.name === 'claude.ai Vercel');
  assert.equal(v.state, 'skipped');
  assert.equal(v.toggled, 'off');
  assert.equal(v.tools, undefined);
  assert.equal(v.toolNames, undefined);
  assert.equal(v.reason, 'Turned off for this project.');
  s = store.applyAgentInit('t3', { servers: [{ name: 'claude.ai Vercel', state: 'skipped', reason: 'Turned off in Claude Code.' }], toolCount: 6 }, 4);
  v = s.servers.find((r) => r.name === 'claude.ai Vercel');
  assert.equal(v.toggled, undefined);
  assert.equal(v.reason, 'Turned off in Claude Code.');
  s = store.markToggled('t3', 'claude.ai Vercel', true, 5);
  v = s.servers.find((r) => r.name === 'claude.ai Vercel');
  assert.equal(v.state, 'sent');
  assert.equal(v.toggled, 'on');
  assert.equal(v.reason, undefined);
  assert.equal(store.markToggled('t3', 'nope', true), undefined);
});

test('store: canToggle is set per chat and emitted once per change', () => {
  const emitted = [];
  const store = new M.McpStatusStore((s) => emitted.push(s));
  store.begin('t4', 'claude', []);
  store.setCanToggle('t4', true);
  store.setCanToggle('t4', true);
  assert.equal(emitted.length, 2);
  assert.equal(store.get('t4').canToggle, true);
});

test('/mcp reply → only its result line (the full server list lives in the MCP tab)', () => {
  const reply = '- Disabled `hyperframes-notes`\n\n**MCP servers:** 51 (12 failed, 30 need authentication, 8 connected, 1 disabled)\n\n**Failed**\n- `x`: No URL configured';
  assert.equal(M.mcpReplySummary(reply), 'Disabled `hyperframes-notes`');
  assert.equal(M.mcpReplySummary('- Enabled `a`\n- Enabled `b`\n**MCP servers:** 2'), 'Enabled `a`\nEnabled `b`');
  assert.equal(M.mcpReplySummary('Something else\nmore'), 'Something else\nmore');
});

test('a cached report (last session) is marked; the fresh one clears the mark', () => {
  const store = new M.McpStatusStore();
  store.begin('t5', 'claude', [{ name: 'olympus', source: 'olympus', transport: 'http', state: 'sent', at: 1 }]);
  let s = store.applyAgentInit('t5', M.claudeInitReport(INIT), 2, { cached: true });
  assert.equal(s.agentReport.cached, true);
  assert.equal(s.servers.length, 8);
  s = store.applyAgentInit('t5', M.claudeInitReport(INIT), 3);
  assert.equal(s.agentReport.cached, undefined);
});

console.log(`\n${pass}/10 passed`);
