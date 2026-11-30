import { useEffect, useReducer, type CSSProperties } from 'react';
import type { McpServerStatusView } from '@shared/acpConfig';
// Brand marks bundled for offline use: Simple Icons (CC0) and LobeHub Icons (MIT, as in logos.tsx).
import {
  siAtlassian,
  siCalendly,
  siClaude,
  siClickup,
  siCrunchbase,
  siDatadog,
  siFigma,
  siGithub,
  siGmail,
  siGooglecalendar,
  siGooglechrome,
  siGoogledrive,
  siIntercom,
  siLinear,
  siNotion,
  siProducthunt,
  siSimilarweb,
  siVercel,
  type SimpleIcon,
} from 'simple-icons';
import microsoftSvg from '@lobehub/icons-static-svg/icons/microsoft-color.svg?raw';
import { api } from './api';
import { LOGOS } from './logos';
import { originOf } from './mcpView';

type Mark =
  | { kind: 'icon'; icon: SimpleIcon }
  | { kind: 'raw'; svg: string }
  | { kind: 'initials'; text: string; hex: string };

/** A server's brand, found from its short name (`claude.ai Vercel` → Vercel, `plugin:design:slack` → slack). */
const ICONS: [RegExp, SimpleIcon][] = [
  [/vercel/i, siVercel],
  [/gmail/i, siGmail],
  [/google ?calendar/i, siGooglecalendar],
  [/google ?drive/i, siGoogledrive],
  [/claude/i, siClaude],
  [/figma/i, siFigma],
  [/linear/i, siLinear],
  [/atlassian|jira|confluence/i, siAtlassian],
  [/notion/i, siNotion],
  [/intercom/i, siIntercom],
  [/datadog/i, siDatadog],
  [/similarweb/i, siSimilarweb],
  [/calendly/i, siCalendly],
  [/crunchbase/i, siCrunchbase],
  [/clickup/i, siClickup],
  [/chrome/i, siGooglechrome],
  [/product.?hunt/i, siProducthunt],
  [/github/i, siGithub],
];

/**
 * Brands whose marks are in neither icon set (several asked Simple Icons to remove theirs): their initials on the
 * brand's own colour.
 */
const INITIALS: [RegExp, string, string][] = [
  [/canva/i, 'Ca', '#00C4CC'],
  [/heygen|hyperframes/i, 'HF', '#7C5CFF'],
  [/slack/i, 'S', '#4A154B'],
  [/salesforce/i, 'SF', '#00A1E0'],
  [/^close$/i, 'Cl', '#1F2533'],
  [/monday/i, 'm', '#FF3D57'],
  [/^clay$/i, 'Cy', '#2A2A2A'],
  [/zoominfo/i, 'ZI', '#E31B23'],
  [/fireflies/i, 'Ff', '#7B3FF2'],
  [/apollo/i, 'A', '#1F1F1F'],
  [/outreach/i, 'O', '#5951FF'],
  [/gong/i, 'G', '#8039DF'],
  [/otter/i, 'Ot', '#1F7AFF'],
  [/lusha/i, 'L', '#6F42F5'],
  [/amplitude/i, 'A', '#1E61F0'],
  [/ahrefs/i, 'ah', '#FF8800'],
  [/klaviyo/i, 'K', '#232426'],
  [/supermetrics/i, 'Sm', '#FF5A36'],
  [/pdf/i, 'PDF', '#E5252A'],
];

const FALLBACK = ['#6366F1', '#0EA5E9', '#14B8A6', '#F59E0B', '#EC4899', '#8B5CF6', '#EF4444', '#22C55E'];

function hashColor(name: string): string {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return FALLBACK[h % FALLBACK.length];
}

export function markFor(s: Pick<McpServerStatusView, 'name' | 'source'>): Mark {
  if (s.source === 'olympus') return { kind: 'raw', svg: LOGOS.olympus.svg };
  const { name } = originOf(s);
  if (/microsoft|office|outlook|teams/i.test(name)) return { kind: 'raw', svg: microsoftSvg };
  const icon = ICONS.find(([re]) => re.test(name))?.[1];
  if (icon) return { kind: 'icon', icon };
  const brand = INITIALS.find(([re]) => re.test(name));
  if (brand) return { kind: 'initials', text: brand[1], hex: brand[2] };
  const words = name.replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/);
  const text = (words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2)).replace(/^(.)(.?)/, (_m, a: string, b: string) => a.toUpperCase() + b.toLowerCase());
  return { kind: 'initials', text: text || '?', hex: hashColor(name) };
}

/** Relative luminance of a #rrggbb colour (0 = black, 1 = white). */
function luminance(hex: string): number {
  const n = parseInt(hex.replace('#', ''), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/**
 * Icons fetched from each connector's own website by the main process (src/main/mcpIcons.ts), shared by every logo
 * on screen: one request per website, null when it has none (then the built-in logo stays).
 */
const fetched = new Map<string, string | null>();
const asked = new Set<string>();
const listeners = new Set<() => void>();

function useWebIcon(domain: string | undefined): string | undefined {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!domain) return;
    listeners.add(rerender);
    if (!asked.has(domain)) {
      asked.add(domain);
      void api
        .mcpIcon(domain)
        .catch(() => null)
        .then((url) => {
          fetched.set(domain, url ?? null);
          for (const l of listeners) l();
        });
    }
    return () => {
      listeners.delete(rerender);
    };
  }, [domain]);
  return domain ? (fetched.get(domain) ?? undefined) : undefined;
}

/**
 * A server's logo: its website's own icon when Olympus has it, else a built-in mark on a soft tile tinted with its
 * brand colour. Black or white marks (Vercel, Notion, GitHub)
 * follow the theme's text colour so they stay visible in dark and light mode.
 */
export function McpLogo({ server, size = 32 }: { server: Pick<McpServerStatusView, 'name' | 'source' | 'iconDomain'>; size?: number }) {
  const web = useWebIcon(server.source === 'olympus' ? undefined : server.iconDomain);
  const mark = markFor(server);
  const box: CSSProperties = { width: size, height: size, borderRadius: Math.round(size * 0.28) };
  if (web) {
    return (
      <span className="mcp-logo is-web" style={box} aria-hidden="true">
        <img src={web} alt="" width={Math.round(size * 0.68)} height={Math.round(size * 0.68)} draggable={false} />
      </span>
    );
  }
  if (mark.kind === 'initials') {
    return (
      <span className="mcp-logo is-initials" style={{ ...box, background: mark.hex, fontSize: Math.round(size * (mark.text.length > 2 ? 0.3 : 0.4)) }} aria-hidden="true">
        {mark.text}
      </span>
    );
  }
  const glyph = Math.round(size * 0.58);
  if (mark.kind === 'raw') {
    return (
      <span className="mcp-logo" style={box} aria-hidden="true">
        <span className="mcp-logo-raw" style={{ width: glyph, height: glyph }} dangerouslySetInnerHTML={{ __html: mark.svg }} />
      </span>
    );
  }
  const hex = `#${mark.icon.hex}`;
  const lum = luminance(hex);
  const neutral = lum < 0.04 || lum > 0.85;
  return (
    <span className="mcp-logo" style={{ ...box, ...(neutral ? {} : { background: `color-mix(in srgb, ${hex} 14%, var(--surface))` }) }} aria-hidden="true">
      <svg viewBox="0 0 24 24" width={glyph} height={glyph} fill={neutral ? 'currentColor' : hex}>
        <path d={mark.icon.path} />
      </svg>
    </span>
  );
}
