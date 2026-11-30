import { ArrowUpRight } from 'lucide-react';
import { MCP_PROBLEM_STATES, MCP_STATE_LABEL, type McpServerStatusView } from '@shared/acpConfig';
import { useMcpStatus } from '../acpConfigApi';
import { McpLogo } from '../mcpLogos';
import { summarize, type McpSummary } from '../mcpView';
import '../acpConfig.css';
import '../mcpPanel.css';

const STATE_TIP: Record<McpServerStatusView['state'], string> = {
  sent: 'The agent got this server and has not reported a problem with it.',
  ready: 'The agent is using this server.',
  failed: 'The agent reported that this server failed to start. Its tools are not available in this chat.',
  'needs-auth': 'This server needs you to sign in before its tools work.',
  cancelled: 'The agent cancelled starting this server.',
  skipped: 'The agent did not start this server (turned off, or it has its own server with this name).',
  dropped: 'Olympus left this server out because the agent refused to start a session with it.',
  unsupported: 'This agent cannot use this kind of server.',
};

/** Overlapping logos of the servers that give the most tools, plus "+N" for the rest. */
export function McpLogoStack({ summary, max = 5, size = 26 }: { summary: McpSummary; max?: number; size?: number }) {
  const shown = summary.top.slice(0, max);
  const more = summary.servers - shown.length;
  if (!shown.length) return null;
  return (
    <span className="mcp-stack" style={{ ['--stack-size' as string]: `${size}px` }}>
      {shown.map((s) => (
        <span key={s.name} className="mcp-stack-item" title={`${s.name}: ${s.tools} tools`}>
          <McpLogo server={s} size={size} />
        </span>
      ))}
      {more > 0 && <span className="mcp-stack-more">+{more}</span>}
    </span>
  );
}

/** One bar split by the servers that give the session the most tools, then other servers and built-in tools. */
export function McpToolBar({ summary }: { summary: McpSummary }) {
  if (!summary.tools || !summary.segments.length) return null;
  const cls = (s: McpSummary['segments'][number], i: number) => (s.kind ? `seg-${s.kind}` : `seg-${i}`);
  return (
    <div className="mcp-bar-wrap">
      <div className="mcp-bar" role="img" aria-label={summary.segments.map((s) => `${s.name} ${s.tools} tools`).join(', ')}>
        {summary.segments.map((s, i) => (
          <span key={s.name} className={`mcp-seg ${cls(s, i)}`} style={{ flexGrow: s.tools }} title={`${s.name}: ${s.tools} tools (${Math.round((s.tools / summary.tools) * 100)}%)`} />
        ))}
      </div>
      <div className="mcp-legend">
        {summary.segments.map((s, i) => (
          <span key={s.name} className="mcp-legend-item">
            {s.server ? <McpLogo server={s.server} size={16} /> : <span className={`mcp-legend-dot ${cls(s, i)}`} />}
            <span className="mcp-legend-name">{s.name}</span>
            <span className="mcp-legend-n">{s.tools}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * Workbench info panel: this chat's MCP servers at a glance (tools in the session, who gives the most, how many are
 * on / need sign-in / failed) and Olympus's own servers that have a problem. The full list, with each server's tools
 * and on/off switches, is the MCP tab (McpPanel.tsx).
 */
export function McpStatusSection({ threadId, onManage }: { threadId?: string; onManage?: () => void }) {
  const status = useMcpStatus(threadId);
  if (!status?.servers.length) return null;
  const summary = summarize(status);
  // Olympus's own servers with a real problem; one the user turned off in the agent (agent reports it disabled) is not.
  const ownProblems = status.servers.filter((s) => s.source !== 'agent' && MCP_PROBLEM_STATES.includes(s.state) && !s.toggled && !(s.state === 'skipped' && s.agentSource));
  const chips = [
    { k: 'on', n: summary.counts.on, label: 'on' },
    { k: 'auth', n: summary.counts.auth, label: 'need sign-in' },
    { k: 'failed', n: summary.counts.failed, label: 'failed' },
    { k: 'off', n: summary.counts.off, label: 'off' },
  ].filter((c) => c.n > 0);
  return (
    <div className="info-section" data-testid="mcp-status">
      <div className="info-title">MCP servers</div>
      <button className="mcp-glance" onClick={onManage} disabled={!onManage} data-testid="mcp-manage" title="Open the MCP tab">
        <div className="mcp-glance-top">
          <McpLogoStack summary={summary} />
          <span className="mcp-glance-total">
            <span className="mcp-glance-num">{summary.tools || summary.servers}</span>
            <span className="mcp-glance-cap" title={status.agentReport?.cached ? "The agent's list from this project's last session; it updates with your next message." : undefined}>
              {summary.tools ? `tools · ${summary.servers} servers` : 'servers'}
              {status.agentReport?.cached ? ' · last session' : ''}
            </span>
          </span>
          {onManage && <ArrowUpRight size={15} className="mcp-glance-go" />}
        </div>
        <McpToolBar summary={summary} />
        <div className="mcp-glance-chips">
          {chips.map((c) => (
            <span key={c.k} className={`mcp-chip k-${c.k}`}>
              <span className="mcp-chip-dot" />
              {c.n} {c.label}
            </span>
          ))}
        </div>
      </button>
      {ownProblems.map((s) => (
        <div key={s.name} className="mcp-status-row" title={`${STATE_TIP[s.state]}${s.reason ? `\n${s.reason}` : ''}`} data-testid="mcp-status-row" data-state={s.state}>
          <span className={`mcp-dot ${s.state}`} aria-hidden="true" />
          <span className="mcp-name">{s.source === 'olympus' ? 'Olympus tools' : s.name}</span>
          <span className="mcp-why">{s.reason ?? ''}</span>
          <span className="mcp-state">{MCP_STATE_LABEL[s.state]}</span>
        </div>
      ))}
    </div>
  );
}
