/**
 * Add MCP servers and sign in to them from inside Olympus (Workbench → MCP), so nobody has to edit an agent's config
 * or run its CLI. Everything added here is an Olympus connector (Settings → Connectors): every agent gets it.
 *
 * - Add: an endpoint that answers `initialize` without sign-in becomes an HTTP connector. One that wants OAuth (401)
 *   becomes a command connector `npx -y mcp-remote <url>`: mcp-remote does the OAuth (dynamic client registration +
 *   PKCE in the user's browser), keeps and refreshes the token in ~/.mcp-auth and proxies over stdio, so the sign-in
 *   works for Claude Code, Codex, Antigravity… alike and survives long sessions (memory acp-agent-quirks 2026-11-25).
 * - Sign in: runs that connector once (initialize + tools/list); mcp-remote opens the browser and waits.
 * - Claude Code's own servers that need sign-in (its plugins: Slack, Notion…) are added the same way from their
 *   vendor endpoint ("adopt"). claude.ai connectors sign in on claude.ai only (the renderer opens that page).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import type { McpConnectResult } from '@shared/acpConfig';
import { agentEnv, spawnable, which } from './env';
import { connectorForServer, listConnectors, recordConnectorCheck, saveConnector, setConnectorNeedsSignIn, testConnector, viewConnector } from './connectors';
import { pluginServerUrl } from './mcpIcons';
import { shortServerName, urlInArgs } from './mcpIconsCore';

export const MCP_REMOTE = 'mcp-remote@0.16.7';
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
import { INIT, probeEndpoint, refusedLogin } from './mcpProbe';

type Tools = { name: string; description?: string }[];
export type ConnectResult = McpConnectResult;

const normUrl = (u: string) => u.trim().replace(/\/+$/, '').toLowerCase();

/** The endpoint an Olympus connector reaches (its URL, or the URL it hands to mcp-remote). */
export function connectorEndpoint(c: { transport: string; url?: string; args?: string[] }): string | undefined {
  return c.transport === 'http' ? c.url : urlInArgs(c.args);
}

const usesMcpRemote = (c: { transport: string; args?: string[] }) => c.transport === 'stdio' && (c.args ?? []).some((a) => /^mcp-remote(@|$)/.test(a));

/** The Olympus connector that already reaches this endpoint, if any. */
function connectorFor(url: string) {
  return listConnectors().find((c) => {
    const e = connectorEndpoint(c);
    return e && normUrl(e) === normUrl(url);
  });
}

/** Adds an MCP server by URL (sign-in detected) or by command. Already added: says so and returns it. */
export async function addMcpServer(input: { name: string; url?: string; command?: string; args?: string[] }): Promise<ConnectResult> {
  const name = input.name.trim();
  if (!name) return { ok: false, message: 'Give the server a name.' };
  if (input.url) {
    const url = input.url.trim();
    if (!/^https?:\/\//i.test(url)) return { ok: false, message: 'The URL must start with https:// (or http:// for a server on this Mac).' };
    const existing = connectorFor(url);
    if (existing) return { ok: true, id: existing.id, needsSignIn: !existing.tools?.length, message: `${existing.name} is already added.` };
    const probe = await probeEndpoint(url);
    if (probe.kind === 'error') return { ok: false, message: probe.message ?? 'The server did not answer.' };
    const base = { name, enabled: true, env: {}, headers: {}, agents: 'all' as const, source: 'Added from the MCP tab' };
    if (probe.kind === 'oauth') {
      if (!which('npx')) return { ok: false, message: 'Signing in to this server needs Node.js (npx). Install Node.js, then try again.' };
      const list = saveConnector({ ...base, transport: 'stdio', command: 'npx', args: ['-y', MCP_REMOTE, url] });
      const added = list.find((c) => connectorEndpoint(c) && normUrl(connectorEndpoint(c)!) === normUrl(url));
      if (added) setConnectorNeedsSignIn(added.id, true);
      return { ok: true, id: added?.id, needsSignIn: true, message: `${name} is added. Sign in to use it.` };
    }
    const list = saveConnector({ ...base, transport: 'http', url });
    const added = list.find((c) => c.url && normUrl(c.url) === normUrl(url));
    if (added) {
      const tested = (await testConnector(added.id)).find((c) => c.id === added.id);
      if (tested?.error) return { ok: true, id: added.id, message: `${name} is added, but its check failed: ${tested.error}` };
      return { ok: true, id: added.id, tools: tested?.tools?.length, message: `${name} is added: ${tested?.tools?.length ?? 0} tools.` };
    }
    return { ok: true, message: `${name} is added.` };
  }
  if (input.command?.trim()) {
    const list = saveConnector({ name, enabled: true, env: {}, headers: {}, agents: 'all', transport: 'stdio', command: input.command.trim(), args: input.args ?? [], source: 'Added from the MCP tab' });
    const added = list.find((c) => c.name === name);
    if (!added) return { ok: true, message: `${name} is added.` };
    const tested = (await testConnector(added.id)).find((c) => c.id === added.id);
    return tested?.error
      ? { ok: true, id: added.id, message: `${name} is added, but it did not start: ${tested.error}` }
      : { ok: true, id: added.id, tools: tested?.tools?.length, message: `${name} is added: ${tested?.tools?.length ?? 0} tools.` };
  }
  return { ok: false, message: 'Give a URL or a command.' };
}

// ------------------------------------------------------------------ sign in

const running = new Map<string, ChildProcess>();
/** Server name (as the agent knows it) → the connector being signed in for it, so Cancel works from a tile. */
const aliases = new Map<string, string>();

/** Runs a command connector once (initialize, tools/list), waiting up to `timeoutMs` for the user to sign in. */
function runOnce(v: { command: string; args: string[]; env: Record<string, string> }, timeoutMs: number, key: string): Promise<{ tools: Tools; authUrl?: string }> {
  return new Promise((resolve, reject) => {
    const cmd = spawnable(which(v.command) ?? v.command, v.args);
    const proc = spawn(cmd.command, cmd.args, { env: agentEnv(v.env), stdio: ['pipe', 'pipe', 'pipe'], windowsVerbatimArguments: cmd.windowsVerbatimArguments });
    running.set(key, proc);
    const stderr: string[] = [];
    let authUrl: string | undefined;
    let buf = '';
    let settled = false;
    const done = (err?: Error, tools?: Tools) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      running.delete(key);
      proc.kill();
      if (err) reject(Object.assign(err, { authUrl }));
      else resolve({ tools: tools!, authUrl });
    };
    const timer = setTimeout(() => done(new Error('No sign-in within 5 minutes.')), timeoutMs);
    proc.stdin.on('error', () => {}); // it ended or closed its input: the exit handler or the timeout says so
    const send = (m: any) => proc.stdin.write(`${JSON.stringify(m)}\n`);
    proc.on('error', (e) => done(new Error(`Could not start ${v.command}: ${e.message}`)));
    proc.on('exit', (code, signal) => done(new Error(signal === 'SIGTERM' ? 'Sign-in cancelled.' : `It stopped (code ${code}).${stderr.length ? `\n${stderr.slice(-4).join('\n')}` : ''}`)));
    proc.stderr.on('data', (d: Buffer) => {
      for (const line of d.toString().split('\n').filter(Boolean)) {
        stderr.push(line);
        const refused = usesMcpRemote({ transport: 'stdio', args: v.args }) ? refusedLogin(line) : undefined;
        if (refused) return done(new Error(refused));
        const url = /(https:\/\/\S+)/.exec(line)?.[1];
        if (url && /authori[sz]e|oauth|login|signin/i.test(url)) authUrl ??= url.replace(/[)>.,]+$/, '');
      }
      if (stderr.length > 200) stderr.splice(0, stderr.length - 200);
    });
    proc.stdout.on('data', (d: Buffer) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        let m: any;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m.id === 1) {
          if (m.error) return done(new Error(m.error.message ?? 'The server refused to start.'));
          send({ jsonrpc: '2.0', method: 'notifications/initialized' });
          send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
        } else if (m.id === 2) {
          if (m.error) return done(new Error(m.error.message ?? 'The server did not list its tools.'));
          done(undefined, (m.result?.tools ?? []).map((t: any) => ({ name: t.name, description: t.description })));
        }
      }
    });
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: INIT });
  });
}

/**
 * Signs in to an Olympus connector: an mcp-remote one opens the browser and waits; an HTTP one that wants OAuth is
 * switched to mcp-remote first; one that needs no sign-in is just checked.
 */
export async function signInMcpServer(id: string): Promise<ConnectResult> {
  let v = viewConnector(id);
  if (!v) return { ok: false, message: 'That server is not added any more.' };
  if (v.transport === 'http' && v.url) {
    const probe = await probeEndpoint(v.url);
    if (probe.kind === 'open' || Object.keys(v.headers ?? {}).length) {
      const tested = (await testConnector(id)).find((c) => c.id === id);
      return tested?.error ? { ok: false, id, message: tested.error } : { ok: true, id, tools: tested?.tools?.length, message: `${v.name} works: ${tested?.tools?.length ?? 0} tools.` };
    }
    if (probe.kind === 'error') return { ok: false, id, message: probe.message ?? 'The server did not answer.' };
    if (!which('npx')) return { ok: false, id, message: 'Signing in needs Node.js (npx). Install Node.js, then try again.' };
    saveConnector({ ...v, id, transport: 'stdio', command: 'npx', args: ['-y', MCP_REMOTE, v.url], url: undefined });
    v = viewConnector(id)!;
  }
  if (v.transport !== 'stdio' || !v.command) return { ok: false, id, message: 'This server has no command to run.' };
  if (running.has(id)) return { ok: false, id, message: 'Already waiting for the sign-in in your browser.' };
  try {
    const { tools } = await runOnce({ command: v.command, args: v.args ?? [], env: v.env ?? {} }, usesMcpRemote(v) ? SIGN_IN_TIMEOUT_MS : 45_000, id);
    recordConnectorCheck(id, { tools });
    return { ok: true, id, tools: tools.length, message: `Signed in to ${v.name}: ${tools.length} tools. New chats get it.` };
  } catch (e: any) {
    recordConnectorCheck(id, { error: e?.message ?? String(e) });
    return { ok: false, id, message: e?.message ?? String(e), ...(e?.authUrl ? { authUrl: e.authUrl } : {}) };
  }
}

export function cancelSignIn(idOrServer: string): boolean {
  const p = running.get(idOrServer) ?? running.get(aliases.get(idOrServer) ?? '') ?? running.get(connectorForServer(idOrServer)?.id ?? '');
  if (!p) return false;
  p.kill('SIGTERM');
  return true;
}

/**
 * Sign in to a server as the agent names it (Workbench → MCP tile): an Olympus connector signs in directly; one of
 * Claude Code's plugin servers is added from its vendor endpoint as an Olympus connector, then signed in.
 */
export async function signInServer(serverName: string): Promise<ConnectResult> {
  const own = connectorForServer(serverName);
  if (own) {
    aliases.set(serverName, own.id);
    return signInMcpServer(own.id).finally(() => aliases.delete(serverName));
  }
  const url = pluginServerUrl(serverName);
  if (!url) return { ok: false, message: 'Olympus does not know where this server lives. Add it with its URL (Add server → Custom).' };
  if (/\.claude\.(com|ai)\b/i.test(new URL(url).hostname)) {
    return { ok: false, message: 'This endpoint is hosted by Anthropic for Claude only, so only Claude Code can sign in to it.' };
  }
  const name = shortServerName(serverName).replace(/(^|[\s-])\w/g, (c) => c.toUpperCase());
  const added = await addMcpServer({ name, url });
  if (!added.ok || !added.id) return added;
  if (!added.needsSignIn) return added;
  aliases.set(serverName, added.id);
  return signInMcpServer(added.id).finally(() => aliases.delete(serverName));
}
