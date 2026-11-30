// Unit tests: raw agent event labels (src/shared/rawEvents.ts) — which messages Olympus uses, which a Claude
// adapter drops (only the raw SDK tap shows them), responses named by the request they answer, and the
// newline-delimited JSON splitter that keeps unfinished lines between chunks.
// Run: node tests/rawEvents.unit.mjs   (Node ≥ 23 strips the TypeScript types itself; no Electron needed)
import assert from 'node:assert/strict';

const { classifyRaw, lineSplitter, HANDLED_METHODS } = await import('../src/shared/rawEvents.ts');

let passed = 0;
const test = (name, fn) => {
  fn();
  passed++;
  console.log(`ok - ${name}`);
};

test('session updates Olympus applies are "handled"; chunks are noisy', () => {
  const c = classifyRaw({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk' } } });
  assert.deepEqual(c, { kind: 'session/update · agent_message_chunk', group: 'handled', sessionId: 's1', noisy: true });
  const t = classifyRaw({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call' } } });
  assert.equal(t.group, 'handled');
  assert.equal(t.noisy, undefined);
});

test('an unknown session update kind is "unhandled"', () => {
  const c = classifyRaw({ method: 'session/update', params: { sessionId: 's2', update: { sessionUpdate: 'goal_update' } } });
  assert.equal(c.kind, 'session/update · goal_update');
  assert.equal(c.group, 'unhandled');
});

test('Claude SDK messages the adapter drops are "new"; the rest are raw copies', () => {
  const hook = classifyRaw({ method: '_claude/sdkMessage', params: { sessionId: 's', message: { type: 'system', subtype: 'hook_response' } } });
  assert.deepEqual(hook, { kind: 'claude sdk · system/hook_response', group: 'new', sessionId: 's' });
  const summary = classifyRaw({ method: '_claude/sdkMessage', params: { sessionId: 's', message: { type: 'tool_use_summary' } } });
  assert.equal(summary.group, 'new');
  const note = classifyRaw({ method: '_claude/sdkMessage', params: { message: { type: 'system', subtype: 'notification' } } });
  assert.equal(note.group, 'new');
  const init = classifyRaw({ method: '_claude/sdkMessage', params: { message: { type: 'system', subtype: 'init' } } });
  assert.equal(init.group, 'raw');
  const delta = classifyRaw({ method: '_claude/sdkMessage', params: { message: { type: 'stream_event' } } });
  assert.equal(delta.group, 'raw');
  assert.equal(delta.noisy, true);
});

test('agent requests and notifications: handled only when Olympus registers the method', () => {
  const perm = classifyRaw({ id: 7, method: 'session/request_permission', params: { sessionId: 'x' } });
  assert.deepEqual(perm, { kind: 'session/request_permission (request)', group: 'handled', sessionId: 'x' });
  const ext = classifyRaw({ method: '_session/async_task/started', params: { sessionId: 'x' } });
  assert.equal(ext.group, 'unhandled');
  assert.equal(ext.kind, '_session/async_task/started');
  assert.ok(HANDLED_METHODS.has('elicitation/create'));
});

test('responses are named by the request id Olympus sent', () => {
  const sent = new Map([['3', 'session/new']]);
  const r = classifyRaw({ jsonrpc: '2.0', id: 3, result: {} }, (id) => sent.get(String(id)) ?? null);
  assert.deepEqual(r, { kind: 'response · session/new', group: 'response' });
  const e = classifyRaw({ id: 9, error: { code: -32601 } });
  assert.deepEqual(e, { kind: 'response error', group: 'response' });
});

test('line splitter keeps a line cut across chunks and skips blank lines', () => {
  const got = [];
  const s = lineSplitter((l) => got.push(l));
  s.push('{"a":1}\n{"b"');
  assert.deepEqual(got, ['{"a":1}']);
  s.push(':2}\n\n{"c":3}');
  assert.deepEqual(got, ['{"a":1}', '{"b":2}']);
  s.end();
  assert.deepEqual(got, ['{"a":1}', '{"b":2}', '{"c":3}']);
});

console.log(`\n${passed}/6 passed`);
