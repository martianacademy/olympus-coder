/**
 * Raw agent events recorder (Settings → General → "Record raw agent events", or OLYMPUS_RAW_EVENTS=1).
 *
 * Taps each agent's stdout byte stream BEFORE the ACP SDK parses it, so it sees every JSON-RPC line, including
 * methods and session updates Olympus has no handler for. With it on, Claude Code sessions also ask the adapter
 * for its raw SDK messages (`_meta.claudeCode.emitRawSDKMessages`, guide.ts claudeSessionMeta), which arrive as
 * `_claude/sdkMessage` notifications: hooks, notifications and tool summaries the adapter otherwise drops.
 *
 * Kept in memory per chat (ring buffers) for the Events tab, and appended to
 * `<userData>/raw-events/<agentId>.jsonl` (rotated at 50 MB) for later analysis. The bytes passed on to the SDK
 * are never changed.
 */
import { app } from 'electron';
import { appendFile, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { RAW_JSON_MAX, classifyRaw, lineSplitter, type RawEvent, type RawEventsView, type RawKindCount } from '@shared/rawEvents';
import { getSettings } from './store';

const KEEP = 3000;
const KEEP_NOISY = 300;
const FILE_MAX = 50 * 1024 * 1024;
const NO_THREAD = '_no_chat';

interface Bucket {
  events: RawEvent[];
  noisy: RawEvent[];
  counts: Map<string, RawKindCount>;
}

let seq = 0;
const buckets = new Map<string, Bucket>();
/** Request id → method, per agent, from what Olympus wrote to the agent (labels responses). */
const sent = new Map<string, Map<string, string>>();
let resolveThread: (sessionId: string) => string | undefined = () => undefined;

export function rawEventsEnabled(): boolean {
  return process.env.OLYMPUS_RAW_EVENTS === '1' || Boolean(getSettings().rawEvents);
}

/** agents.ts tells the recorder which chat an ACP session belongs to. */
export function setRawThreadResolver(fn: (sessionId: string) => string | undefined): void {
  resolveThread = fn;
}

function bucket(key: string): Bucket {
  let b = buckets.get(key);
  if (!b) {
    b = { events: [], noisy: [], counts: new Map() };
    buckets.set(key, b);
  }
  return b;
}

const fileFor = (agentId: string) => join(app.getPath('userData'), 'raw-events', `${agentId.replace(/[^\w.-]/g, '_')}.jsonl`);
const writing = new Map<string, Promise<void>>();

/** Appends one event with the FULL original line (the in-memory copy is cut at RAW_JSON_MAX). */
function appendToFile(agentId: string, ev: RawEvent, line: string): void {
  const file = fileFor(agentId);
  const prev = writing.get(file) ?? Promise.resolve();
  const next = prev.then(
    () =>
      new Promise<void>((resolve) => {
        try {
          mkdirSync(join(app.getPath('userData'), 'raw-events'), { recursive: true });
          if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > FILE_MAX) renameSync(file, `${file}.1`);
        } catch {
          /* rotation is best effort */
        }
        const { json: _cut, truncated: _t, ...meta } = ev;
        appendFile(file, `${JSON.stringify({ ...meta, message: safeParse(line) ?? line })}\n`, () => resolve());
      }),
  );
  writing.set(file, next);
}

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

function record(agentId: string, line: string): void {
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    msg = undefined;
  }
  const requests = sent.get(agentId);
  const c = msg
    ? classifyRaw(msg, (id) => (id === undefined || id === null ? null : (requests?.get(String(id)) ?? null)))
    : { kind: 'not JSON', group: 'unhandled' as const };
  if (msg && !msg.method && 'id' in msg) requests?.delete(String(msg.id));
  const sessionId = 'sessionId' in c ? c.sessionId : undefined;
  const threadId = sessionId ? resolveThread(sessionId) : undefined;
  const ev: RawEvent = {
    seq: ++seq,
    t: Date.now(),
    agentId,
    ...(sessionId ? { sessionId } : {}),
    ...(threadId ? { threadId } : {}),
    kind: c.kind,
    group: c.group,
    ...('noisy' in c && c.noisy ? { noisy: true } : {}),
    size: Buffer.byteLength(line),
    json: line.length > RAW_JSON_MAX ? line.slice(0, RAW_JSON_MAX) : line,
    ...(line.length > RAW_JSON_MAX ? { truncated: true } : {}),
  };
  const b = bucket(threadId ?? `${NO_THREAD}:${agentId}`);
  const list = ev.noisy ? b.noisy : b.events;
  list.push(ev);
  if (list.length > (ev.noisy ? KEEP_NOISY : KEEP)) list.splice(0, list.length - (ev.noisy ? KEEP_NOISY : KEEP));
  const count = b.counts.get(ev.kind);
  if (count) {
    count.count++;
    count.lastT = ev.t;
  } else b.counts.set(ev.kind, { kind: ev.kind, group: ev.group, count: 1, lastT: ev.t });
  appendToFile(agentId, ev, line);
}

/** Wraps an agent's stdout: records every line (while enabled) and passes the bytes on unchanged. */
export function tapIncoming(agentId: string, source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const lines = lineSplitter((line) => record(agentId, line));
  return source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (rawEventsEnabled()) lines.push(decoder.decode(chunk, { stream: true }));
        controller.enqueue(chunk);
      },
      flush() {
        if (rawEventsEnabled()) lines.end();
      },
    }),
  );
}

/** Wraps an agent's stdin: notes request ids → methods so responses get a name. Bytes pass on unchanged. */
export function tapOutgoing(agentId: string, dest: WritableStream<Uint8Array>): WritableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const requests = new Map<string, string>();
  sent.set(agentId, requests);
  const lines = lineSplitter((line) => {
    try {
      const msg = JSON.parse(line);
      if (typeof msg?.method === 'string' && msg.id !== undefined && msg.id !== null) {
        requests.set(String(msg.id), msg.method);
        if (requests.size > 500) requests.delete(requests.keys().next().value as string);
      }
    } catch {
      /* not JSON: nothing to note */
    }
  });
  const tap = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (rawEventsEnabled()) lines.push(decoder.decode(chunk, { stream: true }));
      controller.enqueue(chunk);
    },
  });
  void tap.readable.pipeTo(dest).catch(() => {});
  return tap.writable;
}

/**
 * A chat's events (or, without a threadId, the agent-level ones that had no session yet), newest last.
 * Late-resolved: events recorded before agents.ts knew the session's chat move to it on the next read.
 */
export function listRawEvents(q: { threadId?: string; agentId?: string; sinceSeq?: number; limit?: number; noisy?: boolean } = {}): RawEventsView {
  adoptOrphans();
  const key = q.threadId ?? (q.agentId ? `${NO_THREAD}:${q.agentId}` : undefined);
  const b = key ? buckets.get(key) : undefined;
  const since = q.sinceSeq ?? 0;
  const limit = Math.max(0, Math.min(q.limit ?? 400, KEEP));
  const pool = b ? (q.noisy ? [...b.events, ...b.noisy].sort((x, y) => x.seq - y.seq) : b.events) : [];
  const events = pool.filter((e) => e.seq > since).slice(-limit);
  return {
    enabled: rawEventsEnabled(),
    events,
    counts: b ? [...b.counts.values()].sort((x, y) => y.count - x.count) : [],
    lastSeq: seq,
  };
}

/** Moves events whose session got its chat after they were recorded. */
function adoptOrphans(): void {
  const touched = new Set<Bucket>();
  for (const [key, b] of [...buckets]) {
    if (!key.startsWith(`${NO_THREAD}:`)) continue;
    const stays = (e: RawEvent): boolean => {
      const tid = e.sessionId ? resolveThread(e.sessionId) : undefined;
      if (!tid) return true;
      e.threadId = tid;
      const target = bucket(tid);
      (e.noisy ? target.noisy : target.events).push(e);
      const count = target.counts.get(e.kind);
      if (count) {
        count.count++;
        count.lastT = Math.max(count.lastT, e.t);
      } else target.counts.set(e.kind, { kind: e.kind, group: e.group, count: 1, lastT: e.t });
      const own = b.counts.get(e.kind);
      if (own && --own.count <= 0) b.counts.delete(e.kind);
      touched.add(target);
      return false;
    };
    b.events = b.events.filter(stays);
    b.noisy = b.noisy.filter(stays);
  }
  for (const t of touched) {
    t.events.sort((x, y) => x.seq - y.seq);
    t.noisy.sort((x, y) => x.seq - y.seq);
  }
}

export function clearRawEvents(threadId?: string): void {
  if (threadId) buckets.delete(threadId);
  else buckets.clear();
}
