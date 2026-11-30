import type { McpChatStatus, McpServerState, McpServerStatusView } from '@shared/acpConfig';

/** Where a chat's MCP server comes from, for its label and group in the MCP tab. */
export type McpOrigin = 'olympus' | 'connector' | 'claudeai' | 'plugin' | 'config';

export const ORIGIN_LABEL: Record<McpOrigin, string> = {
  olympus: 'Olympus',
  connector: 'Olympus connectors',
  claudeai: 'claude.ai connectors',
  plugin: 'Plugins',
  config: "Agent's own config",
};

/** Agent ids → names, for "<agent>'s own config". */
export const AGENT_LABEL: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  'qwen-code': 'Qwen Code',
  gemini: 'Gemini CLI',
  'gemini-cli': 'Gemini CLI',
  opencode: 'OpenCode',
  'github-copilot-cli': 'Copilot CLI',
};

export const ORIGIN_ORDER: McpOrigin[] = ['olympus', 'connector', 'claudeai', 'plugin', 'config'];

/**
 * Claude Code names its servers `claude.ai <Name>` (claude.ai connectors) and `plugin:<plugin>:<server>` (plugins);
 * everything else of its own comes from its MCP config (~/.claude.json, .mcp.json).
 */
export function originOf(s: Pick<McpServerStatusView, 'name' | 'source'>): { origin: McpOrigin; name: string; detail?: string } {
  if (s.source === 'olympus') return { origin: 'olympus', name: 'Olympus tools' };
  if (s.source === 'connector') return { origin: 'connector', name: s.name };
  const ai = /^claude\.ai\s+(.+)$/.exec(s.name);
  if (ai) return { origin: 'claudeai', name: ai[1] };
  const plugin = /^plugin:([^:]+):(.+)$/.exec(s.name);
  if (plugin) return { origin: 'plugin', name: plugin[2], detail: plugin[1] };
  return { origin: 'config', name: s.name };
}

/** The filter chips of the MCP tab. */
export type McpFilter = 'all' | 'on' | 'auth' | 'failed' | 'off';

export function filterOf(state: McpServerState): Exclude<McpFilter, 'all'> {
  if (state === 'ready' || state === 'sent') return 'on';
  if (state === 'needs-auth') return 'auth';
  if (state === 'skipped' || state === 'dropped' || state === 'unsupported' || state === 'cancelled') return 'off';
  return 'failed';
}

export interface McpSummary {
  servers: number;
  counts: Record<Exclude<McpFilter, 'all'>, number>;
  /** Tools in the session: the agent's own total when it reported one, else the sum of known per-server counts. */
  tools: number;
  /** The biggest tool givers first (up to `top`), then the other servers, then the agent's built-in tools. */
  segments: { name: string; tools: number; kind?: 'other' | 'builtin'; server?: Pick<McpServerStatusView, 'name' | 'source' | 'iconDomain'> }[];
  /** Servers giving tools, most first (for the logo stack); all servers, on first, before tool counts are known. */
  top: McpServerStatusView[];
}

export function summarize(status: McpChatStatus | null | undefined, top = 4): McpSummary {
  const servers = status?.servers ?? [];
  const counts = { on: 0, auth: 0, failed: 0, off: 0 };
  for (const s of servers) counts[filterOf(s.state)]++;
  const withTools = servers.filter((s) => (s.tools ?? 0) > 0).sort((a, b) => (b.tools ?? 0) - (a.tools ?? 0));
  const known = withTools.reduce((n, s) => n + (s.tools ?? 0), 0);
  const tools = status?.agentReport?.toolCount ?? known;
  const segments: McpSummary['segments'] = withTools.slice(0, top).map((s) => ({ name: originOf(s).name, tools: s.tools ?? 0, server: { name: s.name, source: s.source, ...(s.iconDomain ? { iconDomain: s.iconDomain } : {}) } }));
  const otherServers = known - segments.reduce((n, s) => n + s.tools, 0);
  if (otherServers > 0) segments.push({ name: 'Other servers', tools: otherServers, kind: 'other' });
  const builtin = tools - known;
  if (builtin > 0) segments.push({ name: 'Built-in', tools: builtin, kind: 'builtin' });
  // The logo stack: servers giving tools, most first; before any tool counts are known, the servers that are on.
  const stack = withTools.length ? withTools : [...servers].sort((a, b) => Number(filterOf(b.state) === 'on') - Number(filterOf(a.state) === 'on'));
  return { servers: servers.length, counts, tools, segments, top: stack };
}

/** Case-insensitive match on the server's name, its origin detail and its tool names. */
export function matchesQuery(s: McpServerStatusView, q: string): { server: boolean; tools: string[] } {
  const needle = q.trim().toLowerCase();
  if (!needle) return { server: true, tools: [] };
  const o = originOf(s);
  const server = [s.name, o.name, o.detail ?? ''].some((t) => t.toLowerCase().includes(needle));
  const tools = (s.toolNames ?? []).filter((t) => t.toLowerCase().includes(needle));
  return { server: server || tools.length > 0, tools };
}
