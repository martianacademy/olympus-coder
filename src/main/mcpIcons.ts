/**
 * Real icons for a chat's MCP servers (Workbench → MCP, Info → MCP servers).
 *
 * 1. Which website a server belongs to (`iconDomainOf`): Claude Code plugins' own `.mcp.json` (their endpoint URL),
 *    ~/.claude.json and the project's .mcp.json (user / project servers), Settings → Connectors (Olympus's own), or a
 *    known name (claude.ai connectors carry no URL). All read-only.
 * 2. That website's icon (`mcpIcon`): the icon its home page declares, else /favicon.ico, fetched once from the site
 *    itself (never a third-party icon service) and kept in `<userData>/mcp-icons/`. Off with Settings → General →
 *    "Connector icons from their websites": then the app shows its built-in logos only.
 */
import { app } from 'electron';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { iconDomainFor, iconLinks, normName, pluginServerUrls, shrinkIco, sniffImage, urlInArgs } from './mcpIconsCore';
import { getSettings } from './store';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const MAX_ICON_BYTES = 120_000;
const MAX_DOWNLOAD_BYTES = 1_000_000;
const MAX_PAGE_CHARS = 900_000;
const RETRY_MISSING_MS = 3 * 24 * 3600_000;
const PARALLEL = 6;

export const mcpWebIconsOn = () => getSettings().mcpWebIcons !== false;

// ------------------------------------------------------------------ 1. which website

let pluginIndex: { at: number; urls: Map<string, string> } | null = null;

/** Every `.mcp.json` under ~/.claude/plugins (synced, marketplaces, cache), at most 6 folders deep. */
export function pluginConfigs(): { path: string; json: any }[] {
  const root = join(homedir(), '.claude', 'plugins');
  const out: { path: string; json: any }[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 6) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const e of entries) {
      if (e === '.trash' || e === 'node_modules' || e === '.git') continue;
      const p = join(dir, e);
      if (e === '.mcp.json') {
        try {
          out.push({ path: p, json: JSON.parse(readFileSync(p, 'utf8')) });
        } catch {
          /* not JSON: skip */
        }
        continue;
      }
      try {
        if (statSync(p).isDirectory()) walk(p, depth + 1);
      } catch {
        /* gone: skip */
      }
    }
  };
  for (const sub of ['synced', 'marketplaces', 'cache']) walk(join(root, sub), 1);
  return out;
}

/** A Claude plugin server's endpoint (`plugin:<plugin>:<server>` → URL from the plugin's .mcp.json). */
export function pluginServerUrl(name: string): string | undefined {
  const m = /^plugin:([^:]+):(.+)$/.exec(name);
  return m ? pluginUrl(m[1], m[2]) : undefined;
}

function pluginUrl(plugin: string, server: string): string | undefined {
  if (!pluginIndex || Date.now() - pluginIndex.at > 5 * 60_000) pluginIndex = { at: Date.now(), urls: pluginServerUrls(pluginConfigs()) };
  return pluginIndex.urls.get(`${plugin}:${server}`);
}

function readJson(path: string): any {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/** A server's URL from Claude Code's own config: ~/.claude.json (user, and per project) and <cwd>/.mcp.json. */
function claudeConfigUrl(name: string, cwd?: string): string | undefined {
  const pick = (servers: any) => {
    const def = servers?.[name];
    return typeof def?.url === 'string' ? def.url : urlInArgs(Array.isArray(def?.args) ? def.args : undefined);
  };
  const global = readJson(join(homedir(), '.claude.json'));
  const projects = global?.projects ?? {};
  const project = cwd ? (projects[cwd] ?? Object.entries<any>(projects).find(([p]) => p.endsWith(cwd))?.[1]) : undefined;
  return pick(project?.mcpServers) ?? pick(global?.mcpServers) ?? (cwd ? pick(readJson(join(cwd, '.mcp.json'))?.mcpServers) : undefined);
}

/** A connector from Settings → Connectors by its name as the agent sees it (`chrome-devtools` ↔ "Chrome DevTools"). */
function connectorUrl(name: string): string | undefined {
  const c = (getSettings().connectors ?? []).find((x) => normName(x.name) === normName(name));
  return c ? (c.url ?? urlInArgs(c.args)) : undefined;
}

/**
 * The website a chat's MCP server belongs to, from its name and where the agent says it comes from
 * (`system/init` source: plugin / claudeai / user / project / local / dynamic = sent by Olympus).
 */
export function iconDomainOf(name: string, agentSource?: string, cwd?: string): string | undefined {
  const plugin = /^plugin:([^:]+):(.+)$/.exec(name);
  let url: string | undefined;
  if (plugin) url = pluginUrl(plugin[1], plugin[2]);
  else if (agentSource !== 'claudeai' && !/^claude\.ai\s/.test(name)) url = connectorUrl(name) ?? claudeConfigUrl(name, cwd);
  return iconDomainFor(name, url);
}

// ------------------------------------------------------------------ 2. that website's icon

interface CacheEntry {
  file?: string;
  mime?: string;
  at: number;
}

const iconsDir = () => join(app.getPath('userData'), 'mcp-icons');
const indexFile = () => join(iconsDir(), 'index.json');
let index: Record<string, CacheEntry> | null = null;
const inFlight = new Map<string, Promise<string | null>>();
let running = 0;
const queue: (() => void)[] = [];

function loadIndex(): Record<string, CacheEntry> {
  if (!index) index = readJson(indexFile()) ?? {};
  return index!;
}

function saveIndex() {
  try {
    mkdirSync(iconsDir(), { recursive: true });
    writeFileSync(indexFile(), JSON.stringify(index ?? {}, null, 1));
  } catch {
    /* the cache is best effort */
  }
}

async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= PARALLEL) await new Promise<void>((r) => queue.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    queue.shift()?.();
  }
}

const get = (url: string, ms: number) => fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, redirect: 'follow', signal: AbortSignal.timeout(ms) });

/** Downloads the best icon the site declares (or its /favicon.ico); null when there is none that fits. */
async function fetchIcon(domain: string): Promise<{ bytes: Buffer; mime: string } | null> {
  const candidates: string[] = [];
  try {
    const page = await get(`https://${domain}/`, 8000);
    if (page.ok && /html/i.test(page.headers.get('content-type') ?? 'text/html')) {
      const html = (await page.text()).slice(0, MAX_PAGE_CHARS);
      candidates.push(...iconLinks(html, page.url).map((c) => c.url));
    }
  } catch {
    /* no page: try /favicon.ico */
  }
  // The site's own /favicon.ico is always tried last: declared icons can sit behind hotlink protection (Asana's
  // Cloudinary links answer 401 to anything but its pages).
  for (const url of [...new Set([...candidates.slice(0, 10), `https://${domain}/favicon.ico`])]) {
    try {
      const r = await get(url, 6000);
      if (!r.ok) continue;
      const len = Number(r.headers.get('content-length') ?? 0);
      if (len > MAX_DOWNLOAD_BYTES) continue;
      const bytes = Buffer.from(await r.arrayBuffer());
      if (bytes.length < 80 || bytes.length > MAX_DOWNLOAD_BYTES) continue;
      const mime = sniffImage(bytes, r.headers.get('content-type') ?? '');
      if (!mime) continue;
      if (bytes.length <= MAX_ICON_BYTES) return { bytes, mime };
      // A big .ico holds many sizes: keep the largest one that fits.
      const small = mime === 'image/x-icon' ? shrinkIco(bytes, MAX_ICON_BYTES) : null;
      if (small) return small;
    } catch {
      /* next candidate */
    }
  }
  return null;
}

const toDataUrl = (bytes: Buffer, mime: string) => `data:${mime};base64,${bytes.toString('base64')}`;

/** The icon of a website as a data URL (cached on disk), or null. Null at once while the setting is off. */
export function mcpIcon(domain: string): Promise<string | null> {
  if (!mcpWebIconsOn() || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) return Promise.resolve(null);
  const d = domain.toLowerCase();
  const hit = loadIndex()[d];
  if (hit?.file && existsSync(join(iconsDir(), hit.file))) {
    try {
      return Promise.resolve(toDataUrl(readFileSync(join(iconsDir(), hit.file)), hit.mime ?? 'image/png'));
    } catch {
      /* re-fetch below */
    }
  }
  if (hit && !hit.file && Date.now() - hit.at < RETRY_MISSING_MS) return Promise.resolve(null);
  const pending = inFlight.get(d);
  if (pending) return pending;
  const job = limited(async () => {
    const got = await fetchIcon(d);
    const idx = loadIndex();
    if (!got) {
      idx[d] = { at: Date.now() };
      saveIndex();
      return null;
    }
    const ext = got.mime.includes('svg') ? 'svg' : got.mime.includes('icon') ? 'ico' : (got.mime.split('/')[1] ?? 'img');
    const file = `${d.replace(/[^a-z0-9.-]/g, '_')}.${ext}`;
    try {
      mkdirSync(iconsDir(), { recursive: true });
      writeFileSync(join(iconsDir(), file), got.bytes);
      idx[d] = { file, mime: got.mime, at: Date.now() };
      saveIndex();
    } catch {
      /* shown now, fetched again next time */
    }
    return toDataUrl(got.bytes, got.mime);
  }).finally(() => inFlight.delete(d));
  inFlight.set(d, job);
  return job;
}
