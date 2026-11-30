import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, Loader2, Lock, Plus, Search, X } from 'lucide-react';
import type { McpConnectResult, McpServerStatusView } from '@shared/acpConfig';
import { useMcpStatus } from '../acpConfigApi';
import { api } from '../api';
import { McpLogo } from '../mcpLogos';
import { AGENT_LABEL, filterOf, matchesQuery, ORIGIN_LABEL, ORIGIN_ORDER, originOf, summarize, type McpFilter } from '../mcpView';
import { McpAddSheet } from './McpAddSheet';
import { Sheet } from './Sheet';
import { McpLogoStack, McpToolBar } from './McpStatusSection';
import '../mcpPanel.css';

const STATS: { id: Exclude<McpFilter, 'all'>; label: string }[] = [
  { id: 'on', label: 'On' },
  { id: 'auth', label: 'Sign in' },
  { id: 'failed', label: 'Failed' },
  { id: 'off', label: 'Off' },
];

const STATE_ORDER = ['ready', 'sent', 'needs-auth', 'failed', 'cancelled', 'skipped', 'dropped', 'unsupported'];

/** The line under a server's name: its tools when it gives any, else what is wrong with it. */
function subline(s: McpServerStatusView): string {
  if (s.toggled === 'on' && s.state === 'sent') return 'Turning on…';
  if (s.state === 'skipped' || s.toggled === 'off') return 'Off';
  if (s.state === 'needs-auth') return 'Sign in';
  if (s.state === 'failed') return 'Failed';
  if (s.tools !== undefined && s.tools > 0) return s.tools === 1 ? '1 tool' : `${s.tools} tools`;
  if (s.state === 'sent') return s.agentSource === 'config' ? 'In its config' : s.source === 'agent' ? 'Connecting…' : 'Connected';
  return 'Ready';
}

function Switch({ on, disabled, label, onChange }: { on: boolean; disabled?: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={label}
      className={`mcp-switch ${on ? 'on' : ''}`}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!on);
      }}
      data-testid="mcp-toggle"
    >
      <span className="mcp-switch-knob" />
    </button>
  );
}

function ServerTile(props: {
  s: McpServerStatusView;
  canToggle: boolean;
  busy: boolean;
  /** Another server is being switched: one at a time (each switch is a turn of the chat). */
  locked: boolean;
  error?: string;
  matchedTools: string[];
  forceOpen: boolean;
  onToggle: (on: boolean) => void;
  signing: boolean;
  signResult?: McpConnectResult;
  onSignIn: () => void;
  onCancelSignIn: () => void;
}) {
  const { s } = props;
  const claudeAi = s.agentSource === 'claudeai' || /^claude\.ai\s/.test(s.name);
  const canSignIn = (s.state === 'needs-auth' || (s.state === 'failed' && s.source === 'connector')) && !s.toggled;
  const [open, setOpen] = useState(false);
  const [allTools, setAllTools] = useState(false);
  const o = originOf(s);
  const isOpen = open || props.forceOpen;
  const on = s.state !== 'skipped' && s.toggled !== 'off';
  const tools = s.toolNames ?? [];
  const kind = filterOf(s.state);
  const shownTools = props.matchedTools.length && !allTools ? props.matchedTools : tools;
  return (
    <div className={`mcp-tile k-${kind} ${isOpen ? 'open' : ''}`} data-testid="mcp-card" data-state={s.state}>
      <div className="mcp-tile-row">
        <button className="mcp-tile-main" onClick={() => setOpen((v) => !v)} aria-expanded={isOpen}>
          <span className="mcp-logo-wrap">
            <McpLogo server={s} size={36} />
            <span className={`mcp-badge k-${kind}`} />
          </span>
          <span className="mcp-tile-text">
            <span className="mcp-card-name">{o.name}</span>
            <span className={`mcp-tile-sub k-${kind}`} title={kind === 'auth' ? 'Needs you to sign in before its tools work' : kind === 'failed' ? 'Failed to start: no tools in this chat' : undefined}>
              {o.detail && <span className="mcp-tile-detail">{o.detail}</span>}
              {subline(s)}
            </span>
          </span>
        </button>
        <span className="mcp-tile-side">
          {canSignIn &&
            (props.signing ? (
              <button className="mcp-signin waiting" onClick={props.onCancelSignIn} title="Cancel the sign-in">
                <Loader2 size={12} className="mcp-spin-inline" /> Waiting…
              </button>
            ) : claudeAi ? (
              <button className="mcp-signin" onClick={() => void api.openExternal('https://claude.ai/settings/connectors')} title="claude.ai connectors sign in on claude.ai">
                Sign in <ExternalLink size={11} />
              </button>
            ) : (
              <button className="mcp-signin" onClick={props.onSignIn} title="Sign in once in your browser; every agent can then use it">
                Sign in
              </button>
            ))}
          {s.source === 'olympus' ? (
            <span className="mcp-lock" title="Olympus tools stay on: the app needs them in every chat.">
              <Lock size={13} />
            </span>
          ) : props.canToggle ? (
            props.busy ? (
              <Loader2 size={16} className="mcp-spin" />
            ) : (
              <Switch on={on} disabled={props.locked} label={`${on ? 'Turn off' : 'Turn on'} ${o.name} for this project`} onChange={props.onToggle} />
            )
          ) : null}
        </span>
      </div>
      {props.error && <div className="mcp-tile-error">{props.error}</div>}
      {props.signing && <div className="mcp-tile-note">Finish signing in in your browser. Olympus waits up to 5 minutes.</div>}
      {props.signResult && (
        <div className={`mcp-tile-note ${props.signResult.ok ? 'ok' : 'err'}`}>
          {props.signResult.message}
          {props.signResult.authUrl && (
            <button className="mcp-link" onClick={() => void api.openExternal(props.signResult!.authUrl!)}>
              Open the sign-in page
            </button>
          )}
        </div>
      )}
      {isOpen && (
        <div className="mcp-tile-body">
          {s.reason && <div className="mcp-tile-reason">{s.reason}</div>}
          {tools.length > 0 ? (
            <>
              <div className="mcp-tools-head">
                {props.matchedTools.length && !allTools ? `${props.matchedTools.length} of ${tools.length} tools match` : `${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}`}
                {props.matchedTools.length > 0 && props.matchedTools.length < tools.length && (
                  <button className="mcp-link" onClick={() => setAllTools((v) => !v)}>
                    {allTools ? 'Only matches' : 'Show all'}
                  </button>
                )}
              </div>
              <div className="mcp-tools-grid">
                {shownTools.map((t) => (
                  <span key={t} className={`mcp-tool-chip ${props.matchedTools.includes(t) ? 'hit' : ''}`} title={t}>
                    {t}
                  </span>
                ))}
              </div>
            </>
          ) : (
            !s.reason && <div className="mcp-tile-reason">{kind === 'on' ? 'Its tools show up after the next message.' : 'No tools while it is not connected.'}</div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Workbench → MCP: every MCP server of this chat's agent session as logo tiles grouped by where it comes from, with
 * each one's tools. In a Claude Code chat each server (but Olympus's own) can be turned on or off; Claude Code saves
 * that for the project (src/main/agents.ts toggleMcpServer).
 */
export function McpPanel({ threadId, onNewChat }: { threadId: string; onNewChat?: () => void }) {
  const status = useMcpStatus(threadId);
  const [adding, setAdding] = useState(false);
  const [signing, setSigning] = useState<Record<string, boolean>>({});
  const [signResults, setSignResults] = useState<Record<string, McpConnectResult>>({});
  const signIn = async (name: string) => {
    setSigning((x) => ({ ...x, [name]: true }));
    setSignResults(({ [name]: _gone, ...rest }) => rest);
    const r = await api.mcpSignIn(name).catch((e) => ({ ok: false, message: String(e?.message ?? e) }) as McpConnectResult);
    setSigning(({ [name]: _gone, ...rest }) => rest);
    setSignResults((x) => ({ ...x, [name]: r }));
  };
  const cancelSignIn = (s: McpServerStatusView) => void api.mcpCancelSignIn(s.name);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<McpFilter>('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const summary = useMemo(() => summarize(status), [status]);

  const groups = useMemo(() => {
    const out = new Map<string, { s: McpServerStatusView; tools: string[] }[]>();
    for (const s of status?.servers ?? []) {
      if (filter !== 'all' && filterOf(s.state) !== filter) continue;
      const m = matchesQuery(s, query);
      if (!m.server) continue;
      const key = originOf(s).origin;
      out.set(key, [...(out.get(key) ?? []), { s, tools: m.tools }]);
    }
    for (const list of out.values()) {
      list.sort((a, b) => STATE_ORDER.indexOf(a.s.state) - STATE_ORDER.indexOf(b.s.state) || (b.s.tools ?? 0) - (a.s.tools ?? 0) || a.s.name.localeCompare(b.s.name));
    }
    return ORIGIN_ORDER.filter((o) => out.has(o)).map((o) => ({ origin: o, rows: out.get(o)! }));
  }, [status, filter, query]);

  // A big centered window (the app's shared Sheet), not the narrow side panel: room for the whole catalog.
  const sheet =
    adding &&
    createPortal(
      <Sheet
        sheetClassName="mcp-add-modal"
        role="dialog"
        aria-label="Add an MCP server"
        onOutside={() => setAdding(false)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setAdding(false);
        }}
      >
        <McpAddSheet
          onClose={() => setAdding(false)}
          onNewChat={
            onNewChat &&
            (() => {
              setAdding(false);
              onNewChat();
            })
          }
        />
      </Sheet>,
      document.body,
    );

  if (!status?.servers.length) {
    return (
      <div className="mcp-panel">
        <div className="mcp-empty">
          <div className="mcp-empty-title">No MCP servers yet</div>
          <div className="muted small">They show up once this chat's agent session starts. Send a message.</div>
          <button className="mcp-add-btn primary mcp-empty-add" onClick={() => setAdding(true)}>
            <Plus size={14} /> Add a server
          </button>
        </div>
        {sheet}
      </div>
    );
  }

  const toggle = async (s: McpServerStatusView, on: boolean) => {
    setBusy(s.name);
    setErrors(({ [s.name]: _gone, ...rest }) => rest);
    try {
      const r = await api.toggleMcp(threadId, s.name, on);
      if (!r.ok) setErrors((e) => ({ ...e, [s.name]: r.message }));
    } catch (e: any) {
      setErrors((x) => ({ ...x, [s.name]: String(e?.message ?? e) }));
    } finally {
      setBusy(null);
    }
  };

  const total = groups.reduce((n, g) => n + g.rows.length, 0);
  return (
    <div className="mcp-panel" data-testid="mcp-panel">
      <div className="mcp-scroll">
        <header className="mcp-hero">
          <div className="mcp-hero-top">
            <div className="mcp-hero-stat">
              <span className="mcp-hero-num">{summary.tools || summary.servers}</span>
              <span className="mcp-hero-cap">
                {summary.tools ? 'tools loaded' : 'servers'}
                <br />
                {summary.tools ? `from ${summary.servers} servers` : ''}
                {status.agentReport?.cached ? ' · last session' : ''}
              </span>
            </div>
            <McpLogoStack summary={summary} size={30} />
          </div>
          <McpToolBar summary={summary} />
          <div className="mcp-stats">
            {STATS.map((st) => (
              <button
                key={st.id}
                className={`mcp-stat k-${st.id} ${filter === st.id ? 'active' : ''}`}
                onClick={() => setFilter(filter === st.id ? 'all' : st.id)}
                disabled={!summary.counts[st.id] && filter !== st.id}
                aria-pressed={filter === st.id}
              >
                <span className="mcp-stat-n">{summary.counts[st.id]}</span>
                <span className="mcp-stat-label">
                  <span className="mcp-chip-dot" />
                  {st.label}
                </span>
              </button>
            ))}
          </div>
        </header>

        <div className="mcp-sticky">
          <label className="mcp-search">
            <Search size={15} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search servers and tools" spellCheck={false} />
            {query && (
              <button className="mcp-search-clear" onClick={() => setQuery('')} aria-label="Clear search">
                <X size={13} />
              </button>
            )}
          </label>
          <button className="mcp-add-btn primary" onClick={() => setAdding(true)} data-testid="mcp-add">
            <Plus size={14} /> Add server
          </button>
          {(filter !== 'all' || query) && (
            <div className="mcp-sticky-note">
              {total} {total === 1 ? 'server' : 'servers'}
              {filter !== 'all' && (
                <button className="mcp-link" onClick={() => setFilter('all')}>
                  Show all
                </button>
              )}
            </div>
          )}
        </div>

        {groups.length === 0 && <div className="mcp-empty muted small">Nothing matches.</div>}
        {groups.map((g) => (
          <section key={g.origin} className="mcp-group">
            <div className="mcp-group-title">
              <span>{g.origin === 'config' && AGENT_LABEL[status.agentId] ? `${AGENT_LABEL[status.agentId]}'s own config` : ORIGIN_LABEL[g.origin]}</span>
              <span className="mcp-group-n">{g.rows.length}</span>
            </div>
            <div className="mcp-grid">
              {g.rows.map(({ s, tools }) => (
                <ServerTile
                  key={s.name}
                  s={s}
                  canToggle={Boolean(status.canToggle)}
                  busy={busy === s.name}
                  locked={busy !== null && busy !== s.name}
                  error={errors[s.name]}
                  matchedTools={tools}
                  forceOpen={Boolean(query.trim()) && tools.length > 0}
                  onToggle={(on) => void toggle(s, on)}
                  signing={Boolean(signing[s.name])}
                  signResult={signResults[s.name]}
                  onSignIn={() => void signIn(s.name)}
                  onCancelSignIn={() => cancelSignIn(s)}
                />
              ))}
            </div>
          </section>
        ))}
        {status.canToggle && <p className="mcp-foot">Switches run Claude Code's own /mcp command: no model call, and the choice is saved for this project.</p>}
      </div>
      {sheet}
    </div>
  );
}
