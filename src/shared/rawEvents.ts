/**
 * Raw agent events (Settings → General → "Record raw agent events"): every JSON-RPC line an agent writes to
 * Olympus, labelled by whether Olympus uses it. Pure helpers, shared by the main-process recorder
 * (src/main/rawEvents.ts) and the Events tab (src/renderer/src/components/RawEventsPanel.tsx).
 */

/**
 * - `handled`: Olympus reads it (a session update or method it has a handler for).
 * - `unhandled`: it reaches Olympus, but nothing reads it.
 * - `new`: a Claude SDK message that the ACP adapter drops, so only the raw tap shows it.
 * - `raw`: a Claude SDK message the adapter already turns into ACP updates (a raw copy).
 * - `response`: the agent's reply to a request Olympus sent.
 */
export type RawGroup = 'handled' | 'unhandled' | 'new' | 'raw' | 'response';

export interface RawEvent {
  seq: number;
  t: number;
  agentId: string;
  sessionId?: string;
  threadId?: string;
  kind: string;
  group: RawGroup;
  /** Token-by-token chunks (text deltas): counted, kept in a smaller buffer, hidden by default. */
  noisy?: boolean;
  /** Bytes of the original line. */
  size: number;
  /** The line itself, cut at RAW_JSON_MAX characters. */
  json: string;
  truncated?: boolean;
}

export interface RawKindCount {
  kind: string;
  group: RawGroup;
  count: number;
  lastT: number;
}

export interface RawEventsView {
  enabled: boolean;
  events: RawEvent[];
  counts: RawKindCount[];
  /** The highest seq recorded so far (poll with `sinceSeq` to get only newer events). */
  lastSeq: number;
}

export const RAW_JSON_MAX = 24_000;

/** `session/update` kinds Olympus applies (agents.ts applyUpdate, nativeSubagents.ts). */
export const HANDLED_SESSION_UPDATES = new Set([
  'agent_message', 'agent_message_chunk', 'agent_thought', 'agent_thought_chunk', 'available_commands_update',
  'compaction_summary_chunk', 'compaction_update', 'config_option_update', 'current_mode_update', 'notice', 'plan',
  'plan_removed', 'plan_update', 'session_info_update', 'tool_call', 'tool_call_update', 'usage_update', 'user_message',
  'user_message_chunk', 'subagent_update', '_subagent_update', 'session_message', 'session_message_chunk',
]);

/** Methods Olympus registers on an agent connection (agents.ts start()). */
export const HANDLED_METHODS = new Set([
  'session/update', 'session/request_permission', 'elicitation/create', 'elicitation/complete', 'fs/read_text_file',
  'fs/write_text_file', 'terminal/create', 'terminal/output', 'terminal/wait_for_exit', 'terminal/kill',
  'terminal/release', 'mcp/message', '_auth/status_update', 'auth/status_update',
]);

/**
 * Claude SDK messages that claude-agent-acp 0.107 drops (dist/v1/acp-agent.js: `break` without an update). As
 * `type` or `type/subtype`.
 */
export const CLAUDE_ADAPTER_DROPS = new Set([
  'system/hook_started', 'system/hook_progress', 'system/hook_response', 'system/files_persisted',
  'system/plugin_install', 'system/notification', 'system/thinking_tokens', 'tool_use_summary',
]);

const NOISY_UPDATES = new Set(['agent_message_chunk', 'agent_thought_chunk', 'user_message_chunk', 'session_message_chunk']);

export interface RawClass {
  kind: string;
  group: RawGroup;
  sessionId?: string;
  noisy?: boolean;
}

/**
 * Labels one parsed JSON-RPC message from an agent. `requestMethod` resolves a response's id to the method Olympus
 * called (null when unknown).
 */
export function classifyRaw(msg: any, requestMethod: (id: unknown) => string | null = () => null): RawClass {
  const sessionId = typeof msg?.params?.sessionId === 'string' ? msg.params.sessionId : undefined;
  const method = typeof msg?.method === 'string' ? msg.method : undefined;
  if (!method) {
    const answered = msg && 'id' in msg ? requestMethod(msg.id) : null;
    const base = msg?.error ? 'response error' : 'response';
    return { kind: answered ? `${base} · ${answered}` : base, group: 'response' };
  }
  if (method === 'session/update') {
    const su = String(msg?.params?.update?.sessionUpdate ?? '?');
    return {
      kind: `session/update · ${su}`,
      group: HANDLED_SESSION_UPDATES.has(su) ? 'handled' : 'unhandled',
      sessionId,
      ...(NOISY_UPDATES.has(su) ? { noisy: true } : {}),
    };
  }
  if (method === '_claude/sdkMessage') {
    const m = msg?.params?.message;
    const type = String(m?.type ?? '?');
    const sub = typeof m?.subtype === 'string' ? m.subtype : '';
    const name = sub ? `${type}/${sub}` : type;
    const dropped = CLAUDE_ADAPTER_DROPS.has(name) || CLAUDE_ADAPTER_DROPS.has(type);
    return {
      kind: `claude sdk · ${name}`,
      group: dropped ? 'new' : 'raw',
      sessionId,
      ...(type === 'stream_event' ? { noisy: true } : {}),
    };
  }
  const isRequest = msg && 'id' in msg && msg.id !== null && msg.id !== undefined;
  return {
    kind: isRequest ? `${method} (request)` : method,
    group: HANDLED_METHODS.has(method) ? 'handled' : 'unhandled',
    sessionId,
  };
}

/** Splits a byte stream of newline-delimited JSON into lines, keeping the unfinished tail between chunks. */
export function lineSplitter(onLine: (line: string) => void): { push: (text: string) => void; end: () => void } {
  let buffered = '';
  return {
    push(text) {
      buffered += text;
      const lines = buffered.split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) onLine(line);
    },
    end() {
      if (buffered.trim()) onLine(buffered);
      buffered = '';
    },
  };
}
