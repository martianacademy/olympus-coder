import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, ExternalLink, Globe, Loader2, Plus, Search, Terminal, X } from 'lucide-react';
import type { McpCatalogEntry, McpConnectResult } from '@shared/acpConfig';
import type { ConnectorView } from '@shared/types';
import { api } from '../api';
import { McpLogo } from '../mcpLogos';
import { iconDomainFor, siteOfHost } from '@shared/mcpDomains';

type RowState = { phase: 'adding' | 'signing' } | { phase: 'done'; result: McpConnectResult };

const normUrl = (u: string) => u.trim().replace(/\/+$/, '').toLowerCase();
const endpointOf = (c: ConnectorView) => (c.transport === 'http' ? c.url : (c.args ?? []).find((a) => /^https?:\/\//i.test(a)));

/** Adds a server, then signs in when it needs it: one row's whole flow. */
function useConnect(onChanged: () => void) {
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const set = (key: string, s: RowState) => setRows((r) => ({ ...r, [key]: s }));
  const signIn = async (key: string, id: string) => {
    set(key, { phase: 'signing' });
    const result = await api.mcpSignInConnector(id).catch((e) => ({ ok: false, message: String(e?.message ?? e) }) as McpConnectResult);
    set(key, { phase: 'done', result: { ...result, id } });
    onChanged();
  };
  const add = async (key: string, input: { name: string; url?: string; command?: string; args?: string[] }) => {
    set(key, { phase: 'adding' });
    const result = await api.mcpAdd(input).catch((e) => ({ ok: false, message: String(e?.message ?? e) }) as McpConnectResult);
    onChanged();
    if (result.ok && result.needsSignIn && result.id) return signIn(key, result.id);
    set(key, { phase: 'done', result });
  };
  const cancel = (id: string) => void api.mcpCancelSignIn(id);
  return { rows, add, signIn, cancel };
}

function RowAction(props: {
  rowKey: string;
  state?: RowState;
  added?: ConnectorView;
  /** Shown instead of the Add button (e.g. the server needs an API key). */
  disabled?: string;
  addDisabled?: boolean;
  onAdd: () => void;
  onSignIn: (id: string) => void;
  onCancel: (id: string) => void;
}) {
  const s = props.state;
  if (s?.phase === 'adding') {
    return (
      <span className="mcp-add-status">
        <Loader2 size={14} className="mcp-spin-inline" /> Checking…
      </span>
    );
  }
  if (s?.phase === 'signing') {
    return (
      <span className="mcp-add-status">
        <Loader2 size={14} className="mcp-spin-inline" /> Finish signing in in your browser…
        {props.added && (
          <button className="mcp-link" onClick={() => props.onCancel(props.added!.id)}>
            Cancel
          </button>
        )}
      </span>
    );
  }
  if (props.added && !(s?.phase === 'done' && !s.result.ok)) {
    const ready = Boolean(props.added.tools?.length);
    return ready ? (
      <span className="mcp-add-status ok">
        <Check size={14} /> Added · {props.added.tools!.length} tools
      </span>
    ) : (
      <button className="mcp-add-btn primary" onClick={() => props.onSignIn(props.added!.id)}>
        Sign in
      </button>
    );
  }
  if (props.disabled) return <span className="mcp-add-status muted">{props.disabled}</span>;
  return (
    <button className="mcp-add-btn" onClick={props.onAdd} disabled={props.addDisabled}>
      <Plus size={13} /> Add
    </button>
  );
}

function ResultLine({ state }: { state?: RowState }) {
  if (state?.phase !== 'done') return null;
  const r = state.result;
  return (
    <div className={`mcp-add-result ${r.ok ? 'ok' : 'err'}`}>
      {r.message}
      {r.authUrl && (
        <button className="mcp-link" onClick={() => void api.openExternal(r.authUrl!)}>
          Open the sign-in page <ExternalLink size={11} />
        </button>
      )}
    </div>
  );
}

/**
 * Workbench → MCP → Add server: official vendor servers, the MCP registry (search) and custom URLs or commands.
 * Everything is added as an Olympus connector (every agent gets it) and signed in here (src/main/mcpConnect.ts).
 */
export function McpAddSheet({ onClose, onNewChat }: { onClose: () => void; onNewChat?: () => void }) {
  const [catalog, setCatalog] = useState<McpCatalogEntry[]>([]);
  const [connectors, setConnectors] = useState<ConnectorView[]>([]);
  const [query, setQuery] = useState('');
  const [registry, setRegistry] = useState<{ q: string; items: McpCatalogEntry[]; error?: string; loading: boolean }>({ q: '', items: [], loading: false });
  const [customUrl, setCustomUrl] = useState('');
  const [customName, setCustomName] = useState('');
  const [commandMode, setCommandMode] = useState(false);
  const [command, setCommand] = useState('');
  const refresh = () => void api.connectors().then(setConnectors);
  const { rows, add, signIn, cancel } = useConnect(refresh);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void api.mcpCatalog().then(setCatalog);
    refresh();
    searchRef.current?.focus();
  }, []);

  // The registry is searched only when the user types (2+ letters), half a second after they stop.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setRegistry({ q: '', items: [], loading: false });
      return;
    }
    setRegistry((r) => ({ ...r, loading: true }));
    const t = setTimeout(() => {
      api
        .mcpSearchRegistry(q)
        .then((items) => setRegistry({ q, items, loading: false }))
        .catch((e) => setRegistry({ q, items: [], loading: false, error: String(e?.message ?? e) }));
    }, 500);
    return () => clearTimeout(t);
  }, [query]);

  const addedByUrl = useMemo(() => {
    const m = new Map<string, ConnectorView>();
    for (const c of connectors) {
      const e = endpointOf(c);
      if (e) m.set(normUrl(e), c);
    }
    return m;
  }, [connectors]);

  const q = query.trim().toLowerCase();
  const official = catalog.filter((e) => !q || `${e.name} ${e.description ?? ''} ${e.url}`.toLowerCase().includes(q));
  const anyDone = Object.values(rows).some((r) => r.phase === 'done' && r.result.ok);

  const customKey = 'custom';
  const siteOfUrl = (url: string) => {
    try {
      return siteOfHost(new URL(url).hostname);
    } catch {
      return undefined;
    }
  };
  const guessName = (url: string) => {
    const site = siteOfUrl(url);
    return site ? site.split('.')[0].replace(/^\w/, (c) => c.toUpperCase()) : '';
  };
  const submitCustom = () => {
    if (commandMode) {
      const parts = command.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
      const [cmd, ...args] = parts.map((p) => p.replace(/^["']|["']$/g, ''));
      if (!cmd) return;
      void add(customKey, { name: customName.trim() || cmd, command: cmd, args });
    } else if (customUrl.trim()) {
      void add(customKey, { name: customName.trim() || guessName(customUrl) || 'Server', url: customUrl.trim() });
    }
  };

  const entryRow = (e: McpCatalogEntry) => {
    const added = addedByUrl.get(normUrl(e.url));
    const domain = iconDomainFor(e.name, e.url) ?? (e.website ? siteOfUrl(e.website) : undefined);
    return (
      <div key={e.url} className="mcp-add-row">
        <McpLogo server={{ name: e.name, source: 'agent', ...(domain ? { iconDomain: domain } : {}) }} size={34} />
        <div className="mcp-add-text">
          <div className="mcp-add-name">
            {e.name}
            {e.oauth && <span className="mcp-add-badge soft">Sign-in</span>}
          </div>
          <div className="mcp-add-desc">{e.description ?? new URL(e.url).host}</div>
          <ResultLine state={rows[e.url]} />
        </div>
        <RowAction
          rowKey={e.url}
          state={rows[e.url]}
          added={added}
          disabled={e.needsKey ? `Needs a key (${e.needsKey})` : undefined}
          onAdd={() => void add(e.url, { name: e.name, url: e.url })}
          onSignIn={(id) => void signIn(e.url, id)}
          onCancel={cancel}
        />
      </div>
    );
  };

  return (
    <div className="mcp-sheet" role="dialog" aria-label="Add an MCP server">
      <div className="mcp-sheet-head">
        <button className="mcp-icon-btn" onClick={onClose} aria-label="Back">
          <ArrowLeft size={16} />
        </button>
        <div className="mcp-sheet-title">Add a server</div>
        <button className="mcp-icon-btn" onClick={onClose} aria-label="Close">
          <X size={16} />
        </button>
      </div>
      <div className="mcp-sheet-body">
        <section className="mcp-custom">
          <div className="mcp-custom-tabs">
            <button className={!commandMode ? 'active' : ''} onClick={() => setCommandMode(false)}>
              <Globe size={13} /> URL
            </button>
            <button className={commandMode ? 'active' : ''} onClick={() => setCommandMode(true)}>
              <Terminal size={13} /> Command
            </button>
          </div>
          <div className="mcp-custom-row">
            {commandMode ? (
              <input className="mcp-input grow" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx -y @scope/server --flag" spellCheck={false} onKeyDown={(e) => e.key === 'Enter' && submitCustom()} />
            ) : (
              <input className="mcp-input grow" value={customUrl} onChange={(e) => setCustomUrl(e.target.value)} placeholder="https://mcp.example.com/mcp" spellCheck={false} onKeyDown={(e) => e.key === 'Enter' && submitCustom()} />
            )}
            <input className="mcp-input name" value={customName} onChange={(e) => setCustomName(e.target.value)} placeholder={commandMode ? 'Name' : guessName(customUrl) || 'Name'} spellCheck={false} />
            <RowAction
              rowKey={customKey}
              state={rows[customKey]}
              onAdd={submitCustom}
              onSignIn={(id) => void signIn(customKey, id)}
              onCancel={cancel}
              addDisabled={!(commandMode ? command.trim() : customUrl.trim())}
            />
          </div>
          <ResultLine state={rows[customKey]} />
          <div className="mcp-custom-hint">Olympus checks the server: if it needs a sign-in, you sign in once in your browser and every agent can use it.</div>
        </section>

        <label className="mcp-search">
          <Search size={15} />
          <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search servers (official and the MCP registry)" spellCheck={false} />
          {query && (
            <button className="mcp-search-clear" onClick={() => setQuery('')} aria-label="Clear search">
              <X size={13} />
            </button>
          )}
        </label>

        <section>
          <div className="mcp-group-title">
            <span>Official servers</span>
            <span className="mcp-group-n">{official.length}</span>
          </div>
          <div className="mcp-add-list">{official.map(entryRow)}</div>
          {!official.length && <div className="muted small mcp-add-empty">No official server matches.</div>}
        </section>

        {(registry.loading || registry.items.length > 0 || registry.error) && (
          <section>
            <div className="mcp-group-title">
              <span>MCP registry</span>
              {registry.loading ? <Loader2 size={12} className="mcp-spin-inline" /> : <span className="mcp-group-n">{registry.items.length}</span>}
            </div>
            {registry.error && <div className="mcp-add-result err">{registry.error}</div>}
            <div className="mcp-add-list">{registry.items.map(entryRow)}</div>
            {!registry.loading && !registry.error && !registry.items.length && <div className="muted small mcp-add-empty">Nothing in the registry for "{registry.q}".</div>}
          </section>
        )}
      </div>
      <div className="mcp-sheet-foot">
        <span>Added servers go to every agent (Settings → Connectors) and load in new chats.</span>
        {anyDone && onNewChat && (
          <button className="mcp-add-btn primary" onClick={onNewChat}>
            New chat with them
          </button>
        )}
      </div>
    </div>
  );
}
