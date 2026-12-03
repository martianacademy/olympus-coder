/**
 * Tools on demand (setting `mcpOnDemand`, memory backend-architecture-plan §3): agents get NO list of MCP tools or
 * skills in their context, only two Olympus tools:
 *
 * - `search_tools(query)`: the best ~10 matches among every connector's tools and the shared skills, with full
 *   definitions (tool input schema, or the skill's SKILL.md path);
 * - `call_tool(name, arguments)`: runs a found tool; Olympus forwards it to the connector.
 *
 * So Olympus is the MCP hub: it starts each connector once, keeps it running for every chat and agent (no per-chat
 * `npx` start, no first-message race), and new connectors or skills are searchable at once, even in running chats.
 * The connectors are then NOT handed to agents in session/new (connectors.ts acpServersFor).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import type { McpServerStatusView } from '@shared/acpConfig';
import { searchDocs, toolsOnDemandFor, type SearchDoc } from '@shared/toolSearch';
import { agentEnv, spawnable, which } from './env';
import { INIT, httpRpc, recordConnectorCheck, slug, viewConnector } from './connectors';
import type { ConnectorView } from '@shared/types';
import { listSkills } from './skills';
import { getSettings } from './store';

interface HubTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: any;
}

type Result = { content: any[]; isError?: boolean };

const CONNECT_TIMEOUT_MS = 45_000;
const CALL_TIMEOUT_MS = 180_000;
/** How long a search waits for connectors that are still starting. */
const SEARCH_WAIT_MS = 25_000;
/** A failed connector is retried after this long. */
const RETRY_AFTER_MS = 60_000;

/** The setting is on (the hub may run connectors for some agents). */
export const hubEnabled = () => getSettings().mcpOnDemand === true;
/** This agent's chats use tools on demand (not Claude Code / Copilot CLI, which have their own tool search). */
export const hubEnabledFor = (agentId: string) => toolsOnDemandFor(getSettings().mcpOnDemand, agentId);

/** One running connector: a stdio process or a Streamable-HTTP session. */
class Conn {
  state: 'idle' | 'connecting' | 'ready' | 'failed' = 'idle';
  error?: string;
  tools: HubTool[] = [];
  private ready?: Promise<void>;
  private failedAt = 0;
  private proc?: ChildProcess;
  private buf = '';
  private nextId = 1;
  private pending = new Map<number, { resolve: (m: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private stderr: string[] = [];
  private session?: string;

  readonly id: string;
  readonly server: string;
  /** What it was started with: an edited connector gets a new Conn. */
  readonly setup: string;

  constructor(id: string, server: string, setup: string) {
    this.id = id;
    this.server = server;
    this.setup = setup;
  }

  connect(): Promise<void> {
    if (this.state === 'failed' && Date.now() - this.failedAt > RETRY_AFTER_MS) this.ready = undefined;
    this.ready ??= this.open().then(
      () => {
        this.state = 'ready';
        this.error = undefined;
      },
      (e: any) => {
        this.state = 'failed';
        this.failedAt = Date.now();
        this.error = e?.message ?? String(e);
        this.close();
        throw e;
      },
    );
    return this.ready;
  }

  private async open(): Promise<void> {
    const v = viewConnector(this.id);
    if (!v) throw new Error('This connector was removed.');
    this.state = 'connecting';
    if (v.transport === 'http' && v.url) {
      const init = await httpRpc(v.url, v.headers, { jsonrpc: '2.0', id: 1, method: 'initialize', params: INIT }, undefined, CONNECT_TIMEOUT_MS);
      if (init.reply?.error) throw new Error(init.reply.error.message);
      this.session = init.session;
      await httpRpc(v.url, v.headers, { jsonrpc: '2.0', method: 'notifications/initialized' }, this.session);
    } else if (v.command) {
      const cmd = spawnable(which(v.command) ?? v.command, v.args ?? []);
      const proc = spawn(cmd.command, cmd.args, { env: agentEnv(v.env), stdio: ['pipe', 'pipe', 'pipe'], windowsVerbatimArguments: cmd.windowsVerbatimArguments });
      this.proc = proc;
      this.buf = '';
      proc.stdin?.on('error', () => {}); // it ended or closed its input: the exit handler or the timeout says so
      proc.on('exit', (code) => this.lost(`It stopped (code ${code}).`));
      proc.on('error', (e) => this.lost(`Could not start ${v.command}: ${e.message}`));
      proc.stderr?.on('data', (d: Buffer) => {
        this.stderr.push(...d.toString().split('\n').filter(Boolean));
        if (this.stderr.length > 50) this.stderr.splice(0, this.stderr.length - 50);
      });
      proc.stdout?.on('data', (d: Buffer) => this.onData(d));
      await this.request('initialize', INIT, CONNECT_TIMEOUT_MS);
      this.notify('notifications/initialized');
    } else {
      throw new Error('This connector has no command or URL.');
    }
    await this.loadTools();
  }

  private async loadTools(): Promise<void> {
    const out: HubTool[] = [];
    let cursor: string | undefined;
    do {
      const r = await this.request('tools/list', cursor ? { cursor } : {}, CONNECT_TIMEOUT_MS);
      out.push(...(r?.tools ?? []));
      cursor = typeof r?.nextCursor === 'string' && r.nextCursor ? r.nextCursor : undefined;
    } while (cursor);
    this.tools = out;
    recordConnectorCheck(this.id, { tools: out.map((t) => ({ name: t.name, description: t.description })) });
  }

  async request(method: string, params: any, timeoutMs = CALL_TIMEOUT_MS): Promise<any> {
    const v = viewConnector(this.id);
    if (!v) throw new Error('This connector was removed.');
    if (v.transport === 'http' && v.url) {
      const url = v.url;
      const session = this.session;
      const send = () => httpRpc(url, v.headers, { jsonrpc: '2.0', id: this.nextId++, method, params }, this.session, timeoutMs);
      const r = await send().catch(async (e: any) => {
        // The server was restarted or dropped the session (404; some say 400), so nothing ran: sign on and send again.
        if (method !== 'tools/call' || !session || (e?.status !== 404 && e?.status !== 400)) throw e;
        if (this.session === session) {
          this.session = undefined; // calls that fail at the same time wait for this one sign-on
          this.ready = undefined;
        }
        await this.connect();
        return send();
      });
      if (r.reply?.error) throw new Error(r.reply.error.message ?? `${method} failed`);
      return r.reply?.result;
    }
    if (!this.proc?.stdin?.writable) throw new Error(`${this.server} is not running.`);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.server} did not answer ${method} within ${Math.round(timeoutMs / 1000)} s.`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (m) => (m.error ? reject(new Error(m.error.message ?? `${method} failed`)) : resolve(m.result)),
        reject,
        timer,
      });
      this.proc!.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  private notify(method: string, params?: any) {
    this.proc?.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) })}\n`);
  }

  private onData(d: Buffer) {
    this.buf += d.toString();
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (m.method && m.id !== undefined) {
        // A request from the server: answer the harmless ones, refuse the rest.
        const result = m.method === 'ping' ? {} : m.method === 'roots/list' ? { roots: [] } : undefined;
        this.proc?.stdin?.write(
          `${JSON.stringify(result ? { jsonrpc: '2.0', id: m.id, result } : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Not supported by Olympus' } })}\n`,
        );
      } else if (m.method === 'notifications/tools/list_changed') {
        void this.loadTools().catch(() => {});
      } else if (m.id !== undefined) {
        const p = this.pending.get(m.id);
        if (!p) continue;
        clearTimeout(p.timer);
        this.pending.delete(m.id);
        p.resolve(m);
      }
    }
  }

  private lost(why: string) {
    const detail = `${why}${this.stderr.length ? `\n${this.stderr.slice(-4).join('\n')}` : ''}`;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(detail));
    }
    this.pending.clear();
    this.proc = undefined;
    if (this.state === 'ready') {
      // Started again on the next search or call.
      this.state = 'idle';
      this.ready = undefined;
    }
  }

  close() {
    const p = this.proc;
    this.proc = undefined;
    p?.kill();
  }
}

const conns = new Map<string, Conn>();

/** The connectors this agent may use (enabled, for this agent, signed in), with their server names. */
function hubConnectors(agentId: string): { id: string; server: string; transport: 'stdio' | 'http' }[] {
  return getSettings()
    .connectors.filter((d) => d.enabled && !d.needsSignIn && (d.agents === 'all' || d.agents.includes(agentId)))
    .map((d) => ({ id: d.id, server: slug(d.name), transport: d.transport === 'http' ? ('http' as const) : ('stdio' as const) }));
}

const setupOf = (v?: ConnectorView) => JSON.stringify([v?.transport, v?.command, v?.args, v?.url, v?.env, v?.headers]);

function connFor(id: string, server: string): Conn {
  let c = conns.get(id);
  const setup = setupOf(viewConnector(id));
  if (!c || c.server !== server || c.setup !== setup) {
    c?.close();
    c = new Conn(id, server, setup);
    conns.set(id, c);
  }
  return c;
}

/** Stops the connectors that were turned off or removed. */
function prune(): void {
  const on = new Set(getSettings().connectors.filter((d) => d.enabled && !d.needsSignIn).map((d) => d.id));
  for (const [id, c] of conns) {
    if (on.has(id)) continue;
    c.close();
    conns.delete(id);
  }
}

/** Starts this agent's connectors in the background, so the first search finds them ready. */
export function warmHub(agentId: string): void {
  if (!hubEnabledFor(agentId)) return;
  prune();
  for (const h of hubConnectors(agentId)) void connFor(h.id, h.server).connect().catch(() => {});
}

/** The connectors as rows of a chat's MCP status (they are not in the agent's session; agents search them). */
export function hubStatusRows(agentId: string, at: number): McpServerStatusView[] {
  return hubConnectors(agentId).map((h) => {
    const c = conns.get(h.id);
    const failed = c?.state === 'failed';
    return {
      name: h.server,
      source: 'connector' as const,
      transport: h.transport,
      state: failed ? ('failed' as const) : c?.state === 'ready' ? ('ready' as const) : ('sent' as const),
      reason: failed ? c?.error : 'On demand: Olympus runs it, agents find its tools with search_tools.',
      at,
    };
  });
}

const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<void>((r) => setTimeout(r, ms))]);

/** Everything searchable for this agent: its connectors' tools (started if needed) and the enabled shared skills. */
async function searchable(agentId: string): Promise<{ docs: SearchDoc[]; schemas: Map<string, any>; notReady: string[] }> {
  prune();
  const hs = hubConnectors(agentId);
  const cs = hs.map((h) => connFor(h.id, h.server));
  await within(Promise.allSettled(cs.map((c) => c.connect())), SEARCH_WAIT_MS);
  const docs: SearchDoc[] = [];
  const schemas = new Map<string, any>();
  const notReady: string[] = [];
  for (const c of cs) {
    if (c.state !== 'ready') {
      notReady.push(c.state === 'failed' ? `${c.server} (failed: ${String(c.error ?? '').split('\n')[0]})` : `${c.server} (still starting)`);
      continue;
    }
    for (const t of c.tools) {
      const id = `${c.server}__${t.name}`;
      schemas.set(id, t.inputSchema ?? { type: 'object' });
      docs.push({ id, kind: 'tool', name: t.name, group: c.server, title: t.title, description: t.description ?? '', params: Object.keys(t.inputSchema?.properties ?? {}) });
    }
  }
  for (const s of listSkills()) {
    if (!s.enabled) continue;
    docs.push({ id: `skill:${s.id}`, kind: 'skill', name: s.name, group: s.id, description: s.description, params: [] });
    schemas.set(`skill:${s.id}`, s.path);
  }
  return { docs, schemas, notReady };
}

/** search_tools: the best matches as text the agent reads (full input schemas included). */
export async function hubSearch(agentId: string, query: string, limit = 10): Promise<string> {
  const q = String(query ?? '').trim();
  if (!q) return 'Give a query: what you need, for example "screenshot of a web page".';
  const { docs, schemas, notReady } = await searchable(agentId);
  const hits = searchDocs(docs, q, Math.max(1, Math.min(20, limit)));
  const tools = docs.filter((d) => d.kind === 'tool').length;
  const lines: string[] = [];
  if (!hits.length) {
    lines.push(`Nothing matches "${q}" among ${tools} tools and ${docs.length - tools} skills. Try other words.`);
  } else {
    lines.push(`${hits.length} matches among ${tools} tools and ${docs.length - tools} skills. Run a tool with call_tool {"name": "<name>", "arguments": {...}}; for a skill, read its SKILL.md.`);
    hits.forEach(({ doc }, i) => {
      if (doc.kind === 'skill') {
        lines.push(`\n${i + 1}. skill ${doc.name} — read ${schemas.get(doc.id)}\n${doc.description}`);
      } else {
        lines.push(`\n${i + 1}. ${doc.id} (server ${doc.group})\n${doc.description.trim()}\narguments: ${JSON.stringify(schemas.get(doc.id))}`);
      }
    });
  }
  if (notReady.length) lines.push(`\nNot searchable right now: ${notReady.join('; ')}.`);
  return lines.join('\n');
}

/** call_tool: runs `<server>__<tool>` on its connector. `args` may also be a JSON string (Gemini-family agents). */
export async function hubCall(agentId: string, name: string, args: unknown): Promise<Result> {
  const fail = (text: string): Result => ({ content: [{ type: 'text', text }], isError: true });
  const sep = String(name ?? '').indexOf('__');
  if (sep <= 0) return fail(`"${name}" is not a tool name from search_tools (they look like server__tool). Search first.`);
  const server = name.slice(0, sep);
  const tool = name.slice(sep + 2);
  const h = hubConnectors(agentId).find((x) => x.server === server);
  if (!h) return fail(`No connector "${server}" for this agent. Search with search_tools for the right name.`);
  let parsed: any = args ?? {};
  if (typeof parsed === 'string') {
    try {
      parsed = parsed.trim() ? JSON.parse(parsed) : {};
    } catch {
      return fail('arguments must be a JSON object.');
    }
  }
  if (typeof parsed !== 'object' || Array.isArray(parsed)) return fail('arguments must be a JSON object.');
  const c = connFor(h.id, h.server);
  try {
    await c.connect();
  } catch (e: any) {
    return fail(`${server} could not start: ${e?.message ?? e}`);
  }
  const def = c.tools.find((t) => t.name === tool);
  if (!def) return fail(`${server} has no tool "${tool}". Search with search_tools for the right name.`);
  try {
    const r = await c.request('tools/call', { name: tool, arguments: parsed });
    const content = Array.isArray(r?.content) && r.content.length ? r.content : [{ type: 'text', text: JSON.stringify(r?.structuredContent ?? r ?? {}) }];
    // Errors come back with the schema, so the agent can fix its arguments.
    if (r?.isError) content.push({ type: 'text', text: `Arguments for ${name}: ${JSON.stringify(def.inputSchema ?? {})}` });
    return { content, ...(r?.isError ? { isError: true } : {}) };
  } catch (e: any) {
    return fail(`${name} failed: ${e?.message ?? e}\nArguments for ${name}: ${JSON.stringify(def.inputSchema ?? {})}`);
  }
}

/** The two tool declarations (each kept under Antigravity's ~620-byte cutoff, tests/mcpTools.unit.mjs). */
export function onDemandToolDefs(agentId: string) {
  if (!hubEnabledFor(agentId)) return [];
  // Gemini rejects an object parameter without properties, so Gemini-family agents pass the arguments as JSON text.
  const gemini = /^(antigravity|gemini)/.test(agentId);
  return [
    {
      name: 'search_tools',
      title: 'Search tools and skills',
      description:
        "Find MCP tools and skills by what you need (e.g. 'screenshot a web page'). Returns the best 10 with full definitions; run one with call_tool. Search before saying you can't do something.",
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: 'call_tool',
      title: 'Call a found tool',
      description: 'Run a tool found with search_tools, by its exact name (server__tool).',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          arguments: gemini ? { type: 'string', description: 'JSON object of the tool arguments.' } : { type: 'object', description: 'The tool arguments.' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
  ];
}

/** Stops every connector the hub runs (app quit, or the setting turned off). */
export function stopHub(): void {
  for (const c of conns.values()) c.close();
  conns.clear();
}

process.on('exit', stopHub);
