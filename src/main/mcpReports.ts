/**
 * The last MCP server report an agent gave for a project (Claude Code `system/init`: every server with its state and
 * tools), kept on disk so a new or restarted chat shows the full list at once (Info → MCP servers, MCP tab) instead
 * of only the servers Olympus sent; Claude sends its list with the first message only. The fresh report replaces it.
 */
import { app } from 'electron';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentInitReport } from './acpMcp';

const dir = () => join(app.getPath('userData'), 'mcp-reports');
const fileFor = (agentId: string, projectPath: string) =>
  join(dir(), `${agentId.replace(/[^\w.-]/g, '_')}-${createHash('sha1').update(projectPath).digest('hex').slice(0, 16)}.json`);

export function saveAgentReport(agentId: string, projectPath: string | undefined, report: AgentInitReport): void {
  if (!projectPath) return;
  try {
    mkdirSync(dir(), { recursive: true });
    writeFileSync(fileFor(agentId, projectPath), JSON.stringify({ at: Date.now(), report }));
  } catch {
    /* best effort */
  }
}

export function loadAgentReport(agentId: string, projectPath: string | undefined): { at: number; report: AgentInitReport } | null {
  if (!projectPath) return null;
  try {
    const data = JSON.parse(readFileSync(fileFor(agentId, projectPath), 'utf8'));
    return data?.report && Array.isArray(data.report.servers) ? { at: Number(data.at) || Date.now(), report: data.report } : null;
  } catch {
    return null;
  }
}
