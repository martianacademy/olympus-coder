/**
 * Which website a chat's MCP server belongs to (for its icon): pure, shared by the main process (src/main/mcpIcons.ts,
 * mcpIconsCore.ts) and the renderer (Add server sheet). Unit-tested in tests/mcpIcons.unit.mjs.
 */

/** Server names whose website is known, for servers with no URL in any config (claude.ai connectors). */
export const NAME_DOMAINS: Record<string, string> = {
  vercel: 'vercel.com',
  gmail: 'mail.google.com',
  googlecalendar: 'calendar.google.com',
  googledrive: 'drive.google.com',
  canva: 'canva.com',
  heygen: 'heygen.com',
  hyperframesbyheygen: 'heygen.com',
  claudedocs: 'claude.com',
  slack: 'slack.com',
  notion: 'notion.com',
  linear: 'linear.app',
  asana: 'asana.com',
  atlassian: 'atlassian.com',
  jira: 'atlassian.com',
  confluence: 'atlassian.com',
  figma: 'figma.com',
  github: 'github.com',
  stripe: 'stripe.com',
  intercom: 'intercom.com',
  sentry: 'sentry.io',
  zapier: 'zapier.com',
  cloudflare: 'cloudflare.com',
  supabase: 'supabase.com',
  netlify: 'netlify.com',
  huggingface: 'huggingface.co',
  paypal: 'paypal.com',
  square: 'squareup.com',
  box: 'box.com',
  monday: 'monday.com',
  clickup: 'clickup.com',
  airtable: 'airtable.com',
  hubspot: 'hubspot.com',
  salesforce: 'salesforce.com',
  microsoft365: 'microsoft.com',
  zoom: 'zoom.us',
  producthunt: 'producthunt.com',
  chromedevtools: 'developer.chrome.com',
  pagerduty: 'pagerduty.com',
  datadog: 'datadoghq.com',
  similarweb: 'similarweb.com',
  calendly: 'calendly.com',
  crunchbase: 'crunchbase.com',
  ahrefs: 'ahrefs.com',
  amplitude: 'amplitude.com',
  klaviyo: 'klaviyo.com',
  supermetrics: 'supermetrics.com',
  gong: 'gong.io',
  otterai: 'otter.ai',
  fireflies: 'fireflies.ai',
  apollo: 'apollo.io',
  outreach: 'outreach.io',
  zoominfo: 'zoominfo.com',
  clay: 'clay.com',
  close: 'close.com',
  lusha: 'lusha.com',
};

export const normName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** `claude.ai Vercel` → `Vercel`, `plugin:design:google calendar` → `google calendar`, else the name. */
export function shortServerName(name: string): string {
  const ai = /^claude\.ai\s+(.+)$/.exec(name);
  if (ai) return ai[1];
  const plugin = /^plugin:[^:]+:(.+)$/.exec(name);
  return plugin ? plugin[1] : name;
}

/** The site of an MCP endpoint host: `mcp.slack.com` → `slack.com`, `api.fireflies.ai` → `fireflies.ai`. */
export function siteOfHost(host: string): string | undefined {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (!h || /^[\d.]+$/.test(h) || h === 'localhost' || !h.includes('.')) return undefined;
  const labels = h.split('.');
  // Two-part public suffixes keep one more label (example.co.uk).
  const keep = /^(co|com|org|net|ac|gov)\.[a-z]{2}$/.test(labels.slice(-2).join('.')) ? 3 : 2;
  return labels.slice(-keep).join('.');
}

/** The first http(s) URL in a list of command arguments (e.g. `npx mcp-remote https://…`). */
export function urlInArgs(args: readonly string[] | undefined): string | undefined {
  return args?.find((a) => /^https?:\/\//i.test(a));
}

/**
 * Which website's icon a server shows: a known name first (a claude.ai or Anthropic-hosted endpoint says nothing
 * about the brand), else the site of its URL.
 */
export function iconDomainFor(name: string, url?: string): string | undefined {
  const known = NAME_DOMAINS[normName(shortServerName(name))];
  if (known) return known;
  if (!url) return undefined;
  try {
    const host = new URL(url).hostname;
    // Endpoints Anthropic hosts for other brands (`microsoft365.mcp.claude.com`) are not that brand's site.
    if (/(^|\.)claude\.(com|ai)$/i.test(host) || /(^|\.)anthropic\.com$/i.test(host)) return undefined;
    return siteOfHost(host);
  } catch {
    return undefined;
  }
}
