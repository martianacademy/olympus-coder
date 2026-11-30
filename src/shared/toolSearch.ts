/**
 * Keyword search over MCP tools and skills, for "tools on demand" (src/main/mcpHub.ts): agents get no tool list in
 * their context, they search for what they need and get the best matches with full definitions.
 *
 * BM25 over weighted fields: the tool name counts most, then its server / title, then parameter names and the
 * description. Names are split on camelCase, snake_case and kebab-case, and words lose a plural or -ing ending, so
 * "take screenshots" finds `take_screenshot`. Pure: no I/O, unit-tested in tests/toolSearch.unit.mjs.
 */

export interface SearchDoc {
  /** What `call_tool` takes (`<server>__<tool>`), or `skill:<id>`. */
  id: string;
  kind: 'tool' | 'skill';
  name: string;
  /** Server (tools) or folder label (skills). */
  group?: string;
  title?: string;
  description: string;
  params?: string[];
}

export interface SearchHit {
  doc: SearchDoc;
  score: number;
}

const STOP = new Set(
  'a an and are as at be by can do for from get how i in into is it me my of on or our please some that the this to use using want we with you your'.split(' '),
);

/** Lowercase words of a text, with names split (takeScreenshot, take_screenshot, take-screenshot → take screenshot). */
export function tokenize(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map(stem);
}

function stem(w: string): string {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 3 && w.endsWith('es') && /(sh|ch|x|ss)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

const FIELDS: [keyof SearchDoc | 'params', number][] = [
  ['name', 3],
  ['group', 2],
  ['title', 2],
  ['params', 1.2],
  ['description', 1],
];

function weightedTerms(d: SearchDoc): Map<string, number> {
  const tf = new Map<string, number>();
  for (const [field, w] of FIELDS) {
    const raw = field === 'params' ? (d.params ?? []).join(' ') : String(d[field as keyof SearchDoc] ?? '');
    for (const t of tokenize(raw)) tf.set(t, (tf.get(t) ?? 0) + w);
  }
  return tf;
}

/** The best `limit` matches for `query` (BM25, k1 1.2, b 0.75); docs that share no word with it are left out. */
export function searchDocs(docs: readonly SearchDoc[], query: string, limit = 10): SearchHit[] {
  const q = [...new Set(tokenize(query))];
  if (!q.length || !docs.length) return [];
  const tfs = docs.map(weightedTerms);
  const lens = tfs.map((tf) => [...tf.values()].reduce((a, b) => a + b, 0));
  const avg = lens.reduce((a, b) => a + b, 0) / docs.length || 1;
  const df = new Map<string, number>();
  for (const t of q) df.set(t, tfs.filter((tf) => tf.has(t)).length);
  const k1 = 1.2;
  const b = 0.75;
  const phrase = query.trim().toLowerCase();
  const hits: SearchHit[] = [];
  docs.forEach((doc, i) => {
    let score = 0;
    for (const t of q) {
      const f = tfs[i].get(t);
      if (!f) continue;
      const n = df.get(t) ?? 0;
      const idf = Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
      score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * lens[i]) / avg));
    }
    if (!score) return;
    // The whole query inside the tool's own name ("screenshot" → take_screenshot) is a strong signal.
    if (phrase.length > 2 && doc.name.toLowerCase().replace(/[_-]/g, ' ').includes(phrase)) score *= 1.5;
    hits.push({ doc, score });
  });
  return hits.sort((a, b) => b.score - a.score || a.doc.id.localeCompare(b.doc.id)).slice(0, limit);
}

/**
 * Agents with their own tool search keep getting the connectors directly (they already defer tool definitions):
 * Claude Code (ToolSearch), and Copilot CLI, which hid search_tools / call_tool behind its own deferred list and
 * never loaded them (live test 2026-11-27).
 */
export const NATIVE_TOOL_SEARCH_AGENTS: readonly string[] = ['claude', 'github-copilot-cli'];

/** Whether this agent's chats use tools on demand (setting `mcpOnDemand`). */
export const toolsOnDemandFor = (enabled: boolean | undefined, agentId: string): boolean => enabled === true && !NATIVE_TOOL_SEARCH_AGENTS.includes(agentId);
