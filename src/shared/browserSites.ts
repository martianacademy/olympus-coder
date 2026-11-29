/**
 * Which websites agents may use in the user's Chrome (Settings → Connectors). Default: all of them. `ask` = the user
 * approves each new site once per chat; `allow` never asks; `block` always refuses, in both modes.
 */
export interface BrowserSites {
  mode: 'all' | 'ask';
  allow: string[];
  block: string[];
}

export const DEFAULT_BROWSER_SITES: BrowserSites = { mode: 'all', allow: [], block: [] };

/** "https://www.Example.com/x" / "*.example.com" / "example.com" → "example.com"; '' when it is no site. */
export function normalizeSite(input: string): string {
  let s = input.trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^\*\./, '').split(/[/?#]/)[0].replace(/^[^@]*@/, '');
  const host = s.startsWith('[') ? s.replace(/\]:\d+$/, ']') : s.replace(/:\d+$/, '');
  const plain = host.replace(/^www\./, '').replace(/\.$/, '');
  return /^(\[[0-9a-f:]+\]|[\p{L}\p{N}]([\p{L}\p{N}-]*[\p{L}\p{N}])?(\.[\p{L}\p{N}]([\p{L}\p{N}-]*[\p{L}\p{N}])?)*)$/u.test(plain) ? plain : '';
}

/** The host of a web page, without "www."; '' for anything else. */
export function siteOf(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '') : '';
  } catch {
    return '';
  }
}

/** A listed site covers its subdomains ("google.com" covers mail.google.com, not notgoogle.com). */
export const siteCovers = (listed: string, host: string) => host === listed || host.endsWith(`.${listed}`);

/** A page on the user's own computer (their dev server). */
export const isLocal = (host: string) => host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);

export function siteDecision(url: string, sites: BrowserSites | undefined): 'allow' | 'ask' | 'block' {
  const host = siteOf(url);
  if (!host || !sites) return 'allow';
  if (sites.block.some((s) => siteCovers(s, host))) return 'block';
  if (sites.mode !== 'ask' || isLocal(host) || sites.allow.some((s) => siteCovers(s, host))) return 'allow';
  return 'ask';
}

/** Rules that need a look at the tab's address before each call. */
export const hasSiteRules = (sites: BrowserSites | undefined) => Boolean(sites && (sites.mode === 'ask' || sites.block.length));

export function cleanBrowserSites(v: unknown): BrowserSites {
  const o = (v ?? {}) as Partial<BrowserSites>;
  const list = (x: unknown) => [...new Set((Array.isArray(x) ? x : []).map((s) => normalizeSite(String(s))).filter(Boolean))].slice(0, 500);
  return { mode: o.mode === 'ask' ? 'ask' : 'all', allow: list(o.allow), block: list(o.block) };
}
