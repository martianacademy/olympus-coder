/**
 * Mac apps agents may use in the background (Settings → Connectors → Mac apps). Off by default. `ask` = the user approves
 * each app once per chat; `allow` (bundle ids) never asks; `all` never asks for any app.
 */
export interface ComputerApps {
  enabled: boolean;
  mode: 'ask' | 'all';
  /** `path`: only the copy at that place (another app can claim the same bundle id). */
  allow: { id: string; name: string; path?: string }[];
}

export const DEFAULT_COMPUTER_APPS: ComputerApps = { enabled: false, mode: 'ask', allow: [] };

export interface ComputerStatus {
  /** macOS, and this Olympus comes with the helper. */
  supported: boolean;
  installed: boolean;
  running: boolean;
  /** The user gave the helper the Accessibility permission. Unknown while it is not running. */
  trusted?: boolean;
  /** … and the Screen Recording permission, which only pictures of windows need. */
  screen?: boolean;
  /** This macOS can take pictures of windows at all (14 or newer). */
  pictures?: boolean;
  error?: string;
}

export function cleanComputerApps(v: unknown): ComputerApps {
  const o = (v ?? {}) as Partial<ComputerApps>;
  const seen = new Set<string>();
  const allow: ComputerApps['allow'] = [];
  for (const a of Array.isArray(o.allow) ? o.allow : []) {
    const id = typeof a?.id === 'string' ? a.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    allow.push({ id: id.slice(0, 500), name: String(a.name || id).slice(0, 100), ...(typeof a.path === 'string' && a.path ? { path: a.path.slice(0, 1000) } : {}) });
  }
  return { enabled: o.enabled === true, mode: o.mode === 'all' ? 'all' : 'ask', allow: allow.slice(0, 500) };
}

export const appAllowed = (apps: ComputerApps | undefined, id: string, path: string) => apps?.mode === 'all' || Boolean(apps?.allow.some((a) => a.id === id && (!a.path || a.path === path)));
