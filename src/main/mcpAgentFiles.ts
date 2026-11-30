/**
 * The MCP picture of a chat whose agent sends no server report (everything but Claude Code, whose `system/init` does
 * this, acpMcp.ts claudeInitReport), so every agent's Info card and MCP tab look the same:
 *
 * - tools of the servers Olympus sent: its own (`toolsFor`) and each connector's from its last check (Test / sign-in);
 *   Antigravity's tool cache (`~/.gemini/antigravity-cli/mcp/<server>/<tool>.json`, what agy actually registered)
 *   wins where it exists;
 * - the servers the agent loads from its own config (Antigravity ~/.gemini/antigravity/mcp_config.json, Codex
 *   ~/.codex/config.toml, Gemini CLI ~/.gemini/settings.json, Qwen Code ~/.qwen/settings.json). Read-only.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { McpServerStatusView } from '@shared/acpConfig';
import type { AgentInitReport } from './acpMcp';
import { connectorForServer, parseMcpToml } from './connectors';
import { iconDomainFor, urlInArgs } from './mcpIconsCore';

const CONFIGS: Record<string, { path: string[]; toml?: boolean }> = {
  antigravity: { path: ['.gemini', 'antigravity', 'mcp_config.json'] },
  codex: { path: ['.codex', 'config.toml'], toml: true },
  gemini: { path: ['.gemini', 'settings.json'] },
  'gemini-cli': { path: ['.gemini', 'settings.json'] },
  'qwen-code': { path: ['.qwen', 'settings.json'] },
};

/** The servers an agent loads from its own config: name and URL (when it has one). */
export function agentOwnServers(agentId: string): { name: string; url?: string }[] {
  const cfg = CONFIGS[agentId];
  if (!cfg) return [];
  try {
    const text = readFileSync(join(homedir(), ...cfg.path), 'utf8');
    const servers: Record<string, any> = cfg.toml ? parseMcpToml(text) : (JSON.parse(text)?.mcpServers ?? {});
    return Object.entries(servers)
      .filter(([, e]) => e && typeof e === 'object' && e.enabled !== false && e.disabled !== true)
      .map(([name, e]) => {
        const url = e.url ?? e.httpUrl ?? e.serverUrl ?? urlInArgs(Array.isArray(e.args) ? e.args : undefined);
        return { name, ...(typeof url === 'string' ? { url } : {}) };
      });
  } catch {
    return [];
  }
}

/** The tools Antigravity registered for a server (its declaration cache), or null when it has none. */
function agyTools(server: string): string[] | null {
  try {
    const names = readdirSync(join(homedir(), '.gemini', 'antigravity-cli', 'mcp', server))
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -5));
    return names.length ? names.sort() : null;
  } catch {
    return null;
  }
}

/** A server report for a chat of an agent that sends none. Null for Claude Code. */
export function agentFilesReport(agentId: string, rows: readonly McpServerStatusView[], olympusTools: readonly string[]): AgentInitReport | null {
  if (agentId === 'claude') return null;
  const agy = agentId === 'antigravity';
  const servers: AgentInitReport['servers'] = [];
  for (const r of rows) {
    if (r.source === 'agent') continue;
    const fromConnector = r.source === 'olympus' ? [...olympusTools] : connectorForServer(r.name)?.tools?.map((t) => t.name);
    const names = (agy ? agyTools(r.name) : null) ?? fromConnector;
    servers.push({ name: r.name, state: r.state, ...(names?.length ? { tools: names.length, toolNames: names } : {}), ...(r.reason ? { reason: r.reason } : {}) });
  }
  for (const own of agentOwnServers(agentId)) {
    if (servers.some((s) => s.name === own.name)) continue;
    const names = agy ? agyTools(own.name) : null;
    const domain = iconDomainFor(own.name, own.url);
    servers.push({
      name: own.name,
      state: 'sent',
      agentSource: 'config',
      ...(names ? { tools: names.length, toolNames: names } : {}),
      ...(domain ? { iconDomain: domain } : {}),
    });
  }
  return { servers, toolCount: servers.reduce((n, s) => n + (s.tools ?? 0), 0) };
}
