import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Trash2 } from 'lucide-react';
import type { RawEvent, RawGroup, RawKindCount } from '@shared/rawEvents';
import { api } from '../api';
import { useVisibleInterval } from '../visibility';
import '../rawEvents.css';

const KEEP = 1500;

const GROUP_LABEL: Record<RawGroup, string> = {
  handled: 'Olympus uses',
  unhandled: 'Not used',
  new: 'New (adapter drops)',
  raw: 'Raw SDK copy',
  response: 'Response',
};

type Filter = 'all' | RawGroup;

const time = (t: number) => {
  const d = new Date(t);
  return `${d.toLocaleTimeString([], { hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}`;
};
const bytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function pretty(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    return json;
  }
}

/**
 * Workbench → Events (developer, Settings → General → "Record raw agent events"): every message this chat's
 * agent sent, labelled by whether Olympus uses it (src/main/rawEvents.ts).
 */
export function RawEventsPanel({ threadId, visible }: { threadId: string; visible: boolean }) {
  const [enabled, setEnabled] = useState(true);
  const [events, setEvents] = useState<RawEvent[]>([]);
  const [counts, setCounts] = useState<RawKindCount[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [kind, setKind] = useState<string | null>(null);
  const [noisy, setNoisy] = useState(false);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const since = useRef(0);

  // A new chat or a change of the chunk filter starts the list over.
  useEffect(() => {
    since.current = 0;
    setEvents([]);
    setCounts([]);
    setOpen(new Set());
  }, [threadId, noisy]);

  const poll = useCallback(async () => {
    const r = await api.rawEvents({ threadId, sinceSeq: since.current, limit: since.current ? 600 : 800, noisy });
    setEnabled(r.enabled);
    setCounts(r.counts);
    if (r.events.length) {
      since.current = r.events[r.events.length - 1].seq;
      setEvents((prev) => {
        const next = [...prev, ...r.events];
        return next.length > KEEP ? next.slice(-KEEP) : next;
      });
    }
  }, [threadId, noisy]);
  useEffect(() => void poll(), [poll]);
  useVisibleInterval(() => void poll(), 1000, visible);

  const byGroup = useMemo(() => {
    const g: Record<RawGroup, number> = { handled: 0, unhandled: 0, new: 0, raw: 0, response: 0 };
    for (const c of counts) g[c.group] += c.count;
    return g;
  }, [counts]);

  const shown = useMemo(() => {
    const list = events.filter((e) => (filter === 'all' || e.group === filter) && (!kind || e.kind === kind));
    return list.slice(-400).reverse();
  }, [events, filter, kind]);

  const kinds = counts.filter((c) => filter === 'all' || c.group === filter);

  const clear = async () => {
    await api.clearRawEvents(threadId);
    since.current = 0;
    setEvents([]);
    setCounts([]);
    setKind(null);
  };

  return (
    <div className="raw-events">
      <div className="raw-events-head">
        <span className={`raw-events-state ${enabled ? 'on' : ''}`}>{enabled ? 'Recording' : 'Off: turn on in Settings → General'}</span>
        <label className="raw-events-check">
          <input type="checkbox" checked={noisy} onChange={(e) => setNoisy(e.target.checked)} /> Token chunks
        </label>
        <button className="icon-btn" title="Clear this chat's events" onClick={() => void clear()}>
          <Trash2 size={14} />
        </button>
      </div>
      <div className="raw-events-filters">
        {(['all', 'handled', 'new', 'unhandled', 'raw', 'response'] as Filter[]).map((f) => (
          <button
            key={f}
            className={`raw-chip g-${f} ${filter === f ? 'active' : ''}`}
            onClick={() => {
              setFilter(f);
              setKind(null);
            }}
          >
            {f === 'all' ? 'All' : GROUP_LABEL[f]}
            <span className="raw-chip-n">{f === 'all' ? counts.reduce((n, c) => n + c.count, 0) : byGroup[f]}</span>
          </button>
        ))}
      </div>
      {kinds.length > 0 && (
        <div className="raw-kinds">
          {kinds.map((c) => (
            <button key={c.kind} className={`raw-kind ${kind === c.kind ? 'active' : ''}`} onClick={() => setKind(kind === c.kind ? null : c.kind)} title={GROUP_LABEL[c.group]}>
              <span className={`raw-dot g-${c.group}`} />
              <span className="raw-kind-name">{c.kind}</span>
              <span className="raw-kind-n">{c.count}</span>
            </button>
          ))}
        </div>
      )}
      <div className="raw-list">
        {shown.length === 0 && (
          <div className="muted small raw-empty">
            {enabled ? 'No events yet. Send a message in this chat (Claude needs a new session after turning this on).' : 'Recording is off.'}
          </div>
        )}
        {shown.map((e) => {
          const isOpen = open.has(e.seq);
          return (
            <div key={e.seq} className={`raw-row ${isOpen ? 'open' : ''}`}>
              <button
                className="raw-row-head"
                onClick={() =>
                  setOpen((s) => {
                    const n = new Set(s);
                    if (n.has(e.seq)) n.delete(e.seq);
                    else n.add(e.seq);
                    return n;
                  })
                }
              >
                {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span className={`raw-dot g-${e.group}`} title={GROUP_LABEL[e.group]} />
                <span className="raw-time">{time(e.t)}</span>
                <span className="raw-kind-name">{e.kind}</span>
                <span className="raw-size">{bytes(e.size)}</span>
              </button>
              {isOpen && (
                <pre className="raw-json">
                  {pretty(e.json)}
                  {e.truncated ? '\n… (cut; the full line is in the raw-events file)' : ''}
                </pre>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
