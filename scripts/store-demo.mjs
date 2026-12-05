// Demo workspace for the Microsoft Store screenshots (scripts/smoke-packaged.mjs step 3, OLY_STORE_SHOTS).
// Everything here is SAMPLE content made up for the pictures: four demo projects with a few chats each, one of them
// with real, runnable code (its tests and git history are real, run when this is built), shared memory notes, and the
// numbers the Info panel shows (context, usage, MCP servers). Nothing comes from a real person's projects or sessions.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MIN = 60_000;
const write = (file, text) => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
};

// ---- the real code of the main demo project (vector-search) ----
const PKG = JSON.stringify({ name: 'vector-search', version: '0.4.0', type: 'module', private: true, scripts: { test: 'node --test' } }, null, 2) + '\n';

const BM25 = `// Okapi BM25 over a small in-memory corpus.
export function tokenize(text) {
  return text.toLowerCase().match(/[a-z0-9_]+/g) ?? [];
}

export class Bm25Index {
  constructor(docs, { k1 = 1.5, b = 0.75 } = {}) {
    this.k1 = k1;
    this.b = b;
    this.docs = docs.map((d) => ({ id: d.id, terms: tokenize(d.text) }));
    this.avgLen = this.docs.reduce((n, d) => n + d.terms.length, 0) / (this.docs.length || 1);
    this.df = new Map();
    for (const d of this.docs) for (const t of new Set(d.terms)) this.df.set(t, (this.df.get(t) ?? 0) + 1);
  }

  idf(term) {
    const n = this.df.get(term) ?? 0;
    return Math.log(1 + (this.docs.length - n + 0.5) / (n + 0.5));
  }

  search(query, limit = 10) {
    const terms = tokenize(query);
    const scored = this.docs.map((d) => {
      let score = 0;
      for (const t of terms) {
        const f = d.terms.filter((x) => x === t).length;
        if (!f) continue;
        score += this.idf(t) * ((f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * d.terms.length) / this.avgLen)));
      }
      return { id: d.id, score };
    });
    return scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
  }
}
`;

const INDEX_OLD = `import { Bm25Index } from './bm25.js';

export function createIndex(docs) {
  return new Bm25Index(docs);
}

export function search(index, query, limit = 5) {
  return index.search(query, limit);
}
`;

const RERANK = `// Reciprocal rank fusion: merge ranked lists without comparing their (incompatible) scores.
export function reciprocalRankFusion(lists, { k = 60, weights = [] } = {}) {
  const fused = new Map();
  lists.forEach((list, li) => {
    const w = weights[li] ?? 1;
    list.forEach((hit, rank) => fused.set(hit.id, (fused.get(hit.id) ?? 0) + w / (k + rank + 1)));
  });
  return [...fused].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score);
}
`;

const INDEX_NEW = `import { Bm25Index, tokenize } from './bm25.js';
import { reciprocalRankFusion } from './rerank.js';

export function createIndex(docs) {
  return new Bm25Index(docs);
}

export function search(index, query, limit = 5) {
  return index.search(query, limit);
}

/** Exact identifiers (ERR_CONN_RESET, a function name) are what BM25 is best at: weight it up for short queries. */
export function hybridSearch(index, vectorHits, query, limit = 5) {
  const short = tokenize(query).length <= 3;
  const fused = reciprocalRankFusion([index.search(query, 50), vectorHits], { weights: short ? [2, 1] : [1, 1] });
  return fused.slice(0, limit);
}
`;

const BM25_TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import { Bm25Index } from '../src/bm25.js';

const docs = [
  { id: 'a', text: 'How to configure connection pooling for the database client' },
  { id: 'b', text: 'ERR_CONN_RESET means the peer closed the socket while a request was in flight' },
  { id: 'c', text: 'Pooling strategies and retry budgets for long running services' },
];

test('a rare exact term ranks its document first', () => {
  const hits = new Bm25Index(docs).search('ERR_CONN_RESET');
  assert.equal(hits[0].id, 'b');
});

test('documents without any query term are not returned', () => {
  assert.deepEqual(new Bm25Index(docs).search('kubernetes'), []);
});
`;

const HYBRID_TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import { createIndex, hybridSearch } from '../src/index.js';
import { reciprocalRankFusion } from '../src/rerank.js';

const docs = [
  { id: 'a', text: 'Connection pooling for the database client' },
  { id: 'b', text: 'ERR_CONN_RESET means the peer closed the socket' },
  { id: 'c', text: 'Retry budgets for long running services' },
];

test('a document found by both lists wins the fusion', () => {
  const fused = reciprocalRankFusion([[{ id: 'x' }, { id: 'y' }], [{ id: 'y' }, { id: 'z' }]]);
  assert.equal(fused[0].id, 'y');
});

test('a short exact query keeps the BM25 hit on top even when the vector list disagrees', () => {
  const index = createIndex(docs);
  const vectorHits = [{ id: 'a' }, { id: 'c' }, { id: 'b' }];
  assert.equal(hybridSearch(index, vectorHits, 'ERR_CONN_RESET')[0].id, 'b');
});

test('with the vector service down (empty list) the BM25 order is returned unchanged', () => {
  const index = createIndex(docs);
  assert.deepEqual(
    hybridSearch(index, [], 'connection pooling database').map((h) => h.id),
    index.search('connection pooling database').map((h) => h.id),
  );
});
`;

const DOCS_JSON = JSON.stringify(
  [
    { id: 'kb-101', text: 'Connection pooling for the database client' },
    { id: 'kb-214', text: 'ERR_CONN_RESET means the peer closed the socket' },
    { id: 'kb-330', text: 'Retry budgets for long running services' },
  ],
  null,
  2,
) + '\n';

const README = `# vector-search

Hybrid retrieval service: BM25 for exact terms, embeddings for meaning, fused with reciprocal rank fusion.

\`\`\`
npm test
\`\`\`
`;

const SAMPLE_MEMORIES = [
  ['eval-corpus', 'project', 'Recall@10 is measured on data/support-corpus', 'Recall@10 is measured on the frozen support corpus (4,200 queries). Never tune a weight on it and report the same number: use the dev split.'],
  ['embedding-batching', 'project', 'Embedding calls are batched, 64 texts per request', 'The embedding provider bills per request and its p95 drops sharply above 32 texts. Batch size is 64; do not raise it without re-measuring p95.'],
  ['style-esm', 'feedback', 'ES modules only, no default exports', 'Use named exports and ES modules. Tests use node:test and node:assert/strict, no extra test framework.'],
  ['latency-budget', 'project', 'Search p95 budget is 120 ms end to end', 'Budget: BM25 under 10 ms, vector lookup under 60 ms, fusion under 5 ms. Anything slower needs an ADR.'],
];

const MCP = [
  ['github', 'http', 'user', 'github.com', 'ready', ['create_issue', 'get_issue', 'list_issues', 'create_pull_request', 'get_pull_request', 'list_pull_requests', 'list_commits', 'search_code', 'get_file_contents', 'create_branch', 'add_issue_comment', 'merge_pull_request']],
  ['context7', 'http', 'user', 'context7.com', 'ready', ['resolve-library-id', 'get-library-docs']],
  ['postgres', 'stdio', 'user', 'postgresql.org', 'ready', ['query', 'list_tables', 'describe_table']],
  ['playwright', 'stdio', 'plugin', 'playwright.dev', 'ready', ['browser_navigate', 'browser_click', 'browser_type', 'browser_snapshot', 'browser_take_screenshot', 'browser_evaluate']],
  ['linear', 'http', 'claudeai', 'linear.app', 'ready', ['list_issues', 'get_issue', 'create_issue', 'update_issue', 'list_projects', 'create_comment']],
  ['filesystem', 'stdio', 'user', 'modelcontextprotocol.io', 'ready', ['read_file', 'write_file', 'list_directory', 'search_files', 'move_file']],
  ['sentry', 'http', 'claudeai', 'sentry.io', 'needs-auth', []],
];

/**
 * Builds the demo on disk and returns what the screenshot step needs.
 * @param {{ dir: string, now?: number }} o `dir` = a folder the projects are created in.
 */
export function buildDemo({ dir, now = Date.now() }) {
  const slug = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
  const proj = (name) => join(dir, name);

  // The main project: real code, real tests, real git history, then the uncommitted work the chat is about.
  const vs = proj('vector-search');
  const git = (...a) => execFileSync('git', ['-c', 'user.name=Alex', '-c', 'user.email=alex@example.com', ...a], { cwd: vs, stdio: 'pipe', encoding: 'utf8' });
  write(join(vs, 'package.json'), PKG);
  write(join(vs, 'README.md'), README);
  write(join(vs, 'data', 'docs.json'), DOCS_JSON);
  write(join(vs, 'src', 'bm25.js'), BM25);
  write(join(vs, 'src', 'index.js'), INDEX_OLD);
  write(join(vs, 'tests', 'bm25.test.js'), BM25_TEST);
  git('init', '-q', '-b', 'main');
  git('add', 'package.json', 'README.md');
  git('commit', '-q', '-m', 'Scaffold the search service');
  git('add', 'src/bm25.js', 'src/index.js', 'data');
  git('commit', '-q', '-m', 'Add BM25 index over the support corpus');
  git('add', 'tests');
  git('commit', '-q', '-m', 'Test exact-term ranking');
  write(join(vs, 'src', 'rerank.js'), RERANK);
  write(join(vs, 'src', 'index.js'), INDEX_NEW);
  write(join(vs, 'tests', 'hybrid.test.js'), HYBRID_TEST);
  const testRun = execFileSync(process.execPath, ['--test'], { cwd: vs, encoding: 'utf8' });
  const diffStat = git('diff', '--stat').trim() || ' src/index.js | 14 ++++++++++++--';

  // Other projects: only their folders exist (their chats are in the sidebar).
  for (const [name, file, text] of [
    ['payments-ledger', 'README.md', '# payments-ledger\n\nDouble-entry ledger and settlement service.\n'],
    ['kv-engine', 'README.md', '# kv-engine\n\nAn LSM-tree key-value store.\n'],
    ['inference-gateway', 'README.md', '# inference-gateway\n\nRouting, rate limits and fallbacks in front of model providers.\n'],
  ])
    write(join(proj(name), file), text);

  const id = (n) => `demo-${n}`;
  const projects = [
    { id: id('vs'), name: 'vector-search', path: vs, createdAt: now - 90 * 24 * 60 * MIN },
    { id: id('pl'), name: 'payments-ledger', path: proj('payments-ledger'), createdAt: now - 80 * 24 * 60 * MIN },
    { id: id('kv'), name: 'kv-engine', path: proj('kv-engine'), createdAt: now - 70 * 24 * 60 * MIN },
    { id: id('ig'), name: 'inference-gateway', path: proj('inference-gateway'), createdAt: now - 40 * 24 * 60 * MIN },
  ];

  // ---- the main chat ----
  const item = (kind, n, minAgo, o) => ({ kind, id: `m${n}`, agentId: 'claude', ts: now - minAgo * MIN, ...o });
  const user = (n, minAgo, text, usage) => item('user', n, minAgo, { text, delivery: 'delivered', usage });
  const reply = (n, minAgo, text, usage) => item('agent', n, minAgo, { text, ...(usage ? { usage } : {}) });
  const tool = (n, minAgo, o) => item('tool', n, minAgo, { toolCallId: `call-${n}`, status: 'completed', content: [], locations: [], endedAt: now - minAgo * MIN + 2000, ...o });
  const f = (...p) => join(vs, ...p);
  const items = [
    user('u1', 52, 'Search quality on exact identifiers is poor: "ERR_CONN_RESET" ranks below long semantic matches. Add BM25 and fuse it with the vector results (RRF). Keep the old search() working.', { input: 3100, cacheRead: 0, cacheWrite: 14200, prompt: 17300 }),
    reply('a1', 51, "I'll read the current index first, then add the fusion as its own module so `search()` stays untouched."),
    tool('t1', 50, { title: 'Read src/index.js', toolKind: 'read', locations: [f('src', 'index.js')], identity: { name: 'Read', toolName: 'Read' } }),
    tool('t2', 49, { title: 'Read src/bm25.js', toolKind: 'read', locations: [f('src', 'bm25.js')], identity: { name: 'Read', toolName: 'Read' } }),
    tool('t3', 47, { title: 'Write src/rerank.js', toolKind: 'edit', content: [{ type: 'diff', path: f('src', 'rerank.js'), oldText: '', newText: RERANK }], locations: [f('src', 'rerank.js')], identity: { name: 'Write', toolName: 'Write' } }),
    tool('t4', 46, { title: 'Edit src/index.js', toolKind: 'edit', content: [{ type: 'diff', path: f('src', 'index.js'), oldText: INDEX_OLD, newText: INDEX_NEW }], locations: [f('src', 'index.js')], identity: { name: 'Edit', toolName: 'Edit' } }),
    tool('t5', 44, { title: 'Write tests/hybrid.test.js', toolKind: 'edit', content: [{ type: 'diff', path: f('tests', 'hybrid.test.js'), oldText: '', newText: HYBRID_TEST }], locations: [f('tests', 'hybrid.test.js')], identity: { name: 'Write', toolName: 'Write' } }),
    tool('t6', 42, { title: 'node --test', summary: 'Run the test suite', toolKind: 'execute', content: [{ type: 'text', text: testRun.trim() }], identity: { name: 'Bash', toolName: 'Bash', commandTitle: 'Run the test suite' } }),
    reply('a2', 41, 'Done. Reciprocal rank fusion lives in `src/rerank.js`; `hybridSearch()` in `src/index.js` merges the BM25 list with the vector hits and `search()` is unchanged.\n\n- **Why RRF:** BM25 scores and cosine similarities are not comparable, so only the *ranks* are fused.\n- **Short queries:** one to three tokens are usually identifiers, so BM25 gets double weight there.\n- **Tests:** the fusion and the `ERR_CONN_RESET` case are covered, the suite passes.', { output: 1840, thought: 620, durationMs: 78_000, cost: 0.31, model: 'claude-sonnet-5-5' }),
    user('u2', 30, 'Good. What happens when the vector service is down? I do not want search to fail.', { input: 420, cacheRead: 17300, cacheWrite: 5200, prompt: 22920 }),
    reply('a3', 29, 'Right now `hybridSearch()` would receive an empty vector list, and reciprocal rank fusion with one empty list returns the BM25 order unchanged. So search degrades to keyword search instead of failing. I added that as a test so it stays true.', { output: 960, thought: 210, durationMs: 41_000, cost: 0.18, model: 'claude-sonnet-5-5' }),
    user('u3', 12, 'Run everything once more and show me what changed.', { input: 380, cacheRead: 22900, cacheWrite: 4100, prompt: 27380 }),
    tool('t7', 11, { title: 'git diff --stat', summary: 'Show the changed files', toolKind: 'execute', content: [{ type: 'text', text: diffStat }], identity: { name: 'Bash', toolName: 'Bash', commandTitle: 'Show the changed files' } }),
    reply('a4', 10, 'Everything passes. Changes vs. the last commit: `src/index.js` (hybrid search), plus two new files, `src/rerank.js` and `tests/hybrid.test.js`. Nothing else was touched.', { output: 410, thought: 0, durationMs: 19_000, cost: 0.09, model: 'claude-sonnet-5-5' }),
  ];
  const mainThread = { id: id('t-main'), projectId: id('vs'), title: 'Add hybrid BM25 + vector reranking', agentId: 'claude', createdAt: now - 55 * MIN, updatedAt: now - 10 * MIN, mode: 'code', acpSessions: {}, items };

  // ---- other chats: titles are what the sidebar shows ----
  const chats = [
    ['vs', 'codex', 'Batch embedding calls to cut p95 latency', 3 * 60, 'Embedding requests are sent one text at a time and p95 is 410 ms. Can we batch them?', 'Yes: batching 64 texts per request should cut round trips about 20x. I will add a small queue with a 15 ms flush window.'],
    ['vs', 'claude', 'Recall@10 eval harness on the support corpus', 26 * 60, 'Write an eval harness that reports recall@10 per query class.', 'Added `eval/run.js`: it replays the dev split, reports recall@10 per class and fails CI if any class drops by more than 2 points.'],
    ['vs', 'antigravity', 'Why do long queries time out?', 2 * 24 * 60, 'Queries over 200 characters time out. Find out why.', 'The tokenizer is quadratic on repeated terms. Counting terms once per document removes the stall.'],
    ['pl', 'claude', 'Design idempotent payment webhooks', 5 * 60, 'Design the webhook handler so retries never double-credit an account.', 'Store the provider event id with a unique constraint in the same transaction as the ledger entry. A retry hits the constraint and returns 200 without writing.'],
    ['pl', 'claude', 'Shard the ledger table by account id', 20 * 60, 'The ledger table is 2 TB. Propose a sharding plan.', 'Hash-shard by account id so one account lives on one shard; keep a global read model for cross-account reports.'],
    ['pl', 'codex', 'Outbox pattern vs CDC for settlement events', 2 * 24 * 60, 'Compare an outbox table with CDC for publishing settlement events.', 'An outbox gives exactly-once-per-transaction publishing with no extra infrastructure; CDC suits you only if you already run Debezium.'],
    ['pl', 'claude', 'Reconciliation job: double-entry invariants', 4 * 24 * 60, 'Which invariants should the nightly reconciliation check?', 'Debits equal credits per transaction, no account balance disagrees with its entries, and every settled payment has exactly one ledger transaction.'],
    ['kv', 'claude', 'Fix write stall during L0 to L1 compaction', 90, 'Writes stall for seconds when L0 compaction starts. Find the cause.', 'The compaction holds the manifest lock while it merges. Take the lock only to install the result.'],
    ['kv', 'codex', 'Batch WAL fsync without losing durability', 8 * 60, 'Group commit for the WAL: how do we keep durability?', 'Acknowledge a write only after the fsync that covers it; batch concurrent writers behind one fsync.'],
    ['kv', 'antigravity', 'Bloom filter false-positive tuning', 30 * 60, 'Pick the bloom filter bits per key for our read mix.', '10 bits per key gives about 1% false positives; 14 bits halves point-read I/O for a 40% larger filter.'],
    ['kv', 'claude', 'mmap vs pread for SSTable reads', 3 * 24 * 60, 'Should SSTable reads use mmap or pread?', 'pread with an explicit block cache: mmap page faults are invisible to your latency metrics and block the thread.'],
    ['ig', 'claude', 'Per-key token-bucket rate limiting', 4 * 60, 'Add a token bucket per API key.', 'Buckets live in Redis with an atomic Lua script; a local cache absorbs bursts so Redis stays off the hot path.'],
    ['ig', 'codex', 'Streaming backpressure for SSE responses', 27 * 60, 'A slow client makes the gateway buffer a whole completion. Fix it.', 'Stop reading from the provider when the socket buffer is full and resume on drain, so memory stays bounded per stream.'],
    ['ig', 'antigravity', 'Fallback routing when a provider returns 529', 5 * 24 * 60, 'Route to the secondary provider when the primary is overloaded.', 'Retry once with jitter, then fail over; keep a circuit breaker so a sick provider is skipped for 30 s.'],
  ].map(([p, agent, title, minAgo, ask, answer], n) => ({
    id: id(`t${n}`),
    projectId: id(p),
    title,
    agentId: agent,
    createdAt: now - (minAgo + 20) * MIN,
    updatedAt: now - minAgo * MIN,
    mode: 'code',
    acpSessions: {},
    items: [
      { kind: 'user', id: `o${n}u`, agentId: agent, text: ask, ts: now - (minAgo + 10) * MIN, delivery: 'delivered' },
      { kind: 'agent', id: `o${n}a`, agentId: agent, text: answer, ts: now - minAgo * MIN },
    ],
  }));

  // ---- files written next to the app's data ----
  const memDir = join('memory', slug(vs));
  const memories = [
    { base: 'shared', rel: join(memDir, 'MEMORY.md'), content: `# Shared memory index\n\n${SAMPLE_MEMORIES.map(([f, , d]) => `- [${d}](${f}.md)`).join('\n')}\n` },
    ...SAMPLE_MEMORIES.map(([f, type, title, body]) => ({ base: 'shared', rel: join(memDir, `${f}.md`), content: `---\nname: ${f}\ndescription: ${JSON.stringify(title)}\nmetadata:\n  type: ${type}\n---\n\n${body}\n` })),
  ];

  const servers = MCP.map(([name, transport, agentSource, iconDomain, state, toolNames]) => ({
    name,
    source: 'agent',
    transport,
    state,
    tools: toolNames.length ? toolNames.length + (name === 'github' ? 14 : name === 'playwright' ? 15 : name === 'linear' ? 8 : name === 'filesystem' ? 3 : 0) : undefined,
    toolNames: toolNames.length ? toolNames : undefined,
    reason: state === 'needs-auth' ? 'Sign in to Sentry to use its tools' : undefined,
    agentSource,
    iconDomain,
    at: now - 5 * MIN,
  }));
  const toolCount = servers.reduce((n, s) => n + (s.tools ?? 0), 0);

  return {
    projects,
    threads: [mainThread, ...chats],
    files: memories,
    mainThreadId: mainThread.id,
    mainProjectPath: vs,
    mainProjectKey: createHash('sha1').update(vs).digest('hex').slice(0, 16),
    // Events the screenshot step sends to the window (the same channels the real app uses for a live session).
    events: {
      session: { threadId: mainThread.id, agentId: 'claude', usage: { used: 27_380, size: 200_000, model: 'claude-sonnet-5-5', cost: { amount: 0.58, currency: 'USD' } }, status: 'idle', configOptions: [], commands: [] },
      mcp: { threadId: mainThread.id, agentId: 'claude', servers, agentReport: { at: now - 5 * MIN, toolCount, version: '2.1.0' }, canToggle: true },
      agent: {
        id: 'claude',
        state: 'ready',
        plan: 'Claude Max',
        limitsAt: now - 2 * MIN,
        limits: [
          { window: 'five_hour', label: '5-hour session', utilization: 0.37, resetsAt: now + 2.4 * 60 * MIN },
          { window: 'seven_day', label: 'Weekly (all models)', utilization: 0.54, resetsAt: now + 3.2 * 24 * 60 * MIN },
        ],
      },
    },
  };
}
