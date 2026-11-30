/**
 * Where "Add server" (Workbench → MCP) finds MCP servers to add:
 *
 * 1. OFFICIAL: remote endpoints run by the vendors themselves. Seeded from the URLs Anthropic's own Claude plugins
 *    use (~/.claude/plugins … /.mcp.json), plus a few more; every one answered an MCP `initialize` on 2026-11-27
 *    (401 + WWW-Authenticate = OAuth sign-in, 200 = open). Endpoints Anthropic hosts only for Claude
 *    (`*.mcp.claude.com`) are left out: they serve Claude's own OAuth client only.
 * 2. The user's own Claude plugins on disk (more vendors, same vetting), merged in.
 * 3. A live search of the official MCP registry (registry.modelcontextprotocol.io), only when the user searches:
 *    community servers, remote endpoints only.
 */
import type { McpCatalogEntry } from '@shared/acpConfig';
import { pluginConfigs } from './mcpIcons';
import { pluginServerUrls } from './mcpIconsCore';

export type CatalogEntry = McpCatalogEntry;

const OFFICIAL: [name: string, url: string, oauth: boolean, description: string][] = [
  ['Notion', 'https://mcp.notion.com/mcp', true, 'Search, read and edit pages and databases'],
  ['Linear', 'https://mcp.linear.app/mcp', true, 'Issues, projects and cycles'],
  ['GitHub', 'https://api.githubcopilot.com/mcp/', true, 'Repos, issues, pull requests and Actions'],
  ['GitLab', 'https://gitlab.com/api/v4/mcp', true, 'Projects, merge requests and pipelines'],
  ['Slack', 'https://mcp.slack.com/mcp', true, 'Read and send messages, search channels'],
  ['Atlassian', 'https://mcp.atlassian.com/v1/mcp', true, 'Jira issues and Confluence pages'],
  ['Asana', 'https://mcp.asana.com/v2/mcp', true, 'Tasks, projects and goals'],
  ['Figma', 'https://mcp.figma.com/mcp', true, 'Designs, components and variables'],
  ['Canva', 'https://mcp.canva.com/mcp', true, 'Create and edit designs'],
  ['Vercel', 'https://mcp.vercel.com', true, 'Projects, deployments and logs'],
  ['Supabase', 'https://mcp.supabase.com/mcp', true, 'Databases, tables, SQL and edge functions'],
  ['Sentry', 'https://mcp.sentry.dev/mcp', true, 'Errors, issues and releases'],
  ['Stripe', 'https://mcp.stripe.com', true, 'Customers, payments and docs'],
  ['PayPal', 'https://mcp.paypal.com/mcp', true, 'Invoices, orders and payments'],
  ['Square', 'https://mcp.squareup.com/sse', true, 'Payments, catalog and orders'],
  ['Webflow', 'https://mcp.webflow.com/sse', true, 'Sites, CMS collections and pages'],
  ['Box', 'https://mcp.box.com', true, 'Files and folders'],
  ['monday.com', 'https://mcp.monday.com/mcp', true, 'Boards, items and updates'],
  ['ClickUp', 'https://mcp.clickup.com/mcp', true, 'Tasks, docs and spaces'],
  ['Intercom', 'https://mcp.intercom.com/mcp', true, 'Conversations and contacts'],
  ['HubSpot', 'https://mcp.hubspot.com/anthropic', true, 'CRM contacts, companies and deals'],
  ['PagerDuty', 'https://mcp.pagerduty.com/mcp', true, 'Incidents, services and on-call'],
  ['Datadog', 'https://mcp.datadoghq.com/api/unstable/mcp-server/mcp', true, 'Logs, metrics, monitors and traces'],
  ['Zoom', 'https://mcp.zoom.us/mcp/zoom/streamable', true, 'Meetings and recordings'],
  ['Calendly', 'https://mcp.calendly.com/', true, 'Event types and bookings'],
  ['Crunchbase', 'https://mcp.crunchbase.com/', true, 'Company and funding data'],
  ['Gong', 'https://mcp.gong.io/mcp', true, 'Calls and deal insights'],
  ['Product Hunt', 'https://mcp.producthunt.com/mcp', true, 'Products, launches and comments'],
  ['Salesforce', 'https://api.salesforce.com/platform/mcp/v1/platform/headless-360', true, 'CRM records, reports and flows'],
  ['ZoomInfo', 'https://mcp.zoominfo.com/mcp', true, 'Company and contact intelligence'],
  ['Apollo', 'https://mcp.apollo.io/mcp', true, 'Prospects, contacts and sequences'],
  ['Clay', 'https://api.clay.com/v3/mcp', true, 'Enrich companies and people'],
  ['Close', 'https://mcp.close.com/mcp', true, 'Leads, opportunities and calls'],
  ['Outreach', 'https://api.outreach.io/mcp/', true, 'Sequences, prospects and meetings'],
  ['Lusha', 'https://mcp.lusha.com/mcp/claude', true, 'Contact and company data'],
  ['Fireflies', 'https://api.fireflies.ai/mcp', true, 'Meeting transcripts and summaries'],
  ['Otter', 'https://mcp.otter.ai/mcp', true, 'Meeting notes and transcripts'],
  ['Amplitude', 'https://mcp.amplitude.com/mcp', true, 'Product analytics, charts and cohorts'],
  ['Amplitude EU', 'https://mcp.eu.amplitude.com/mcp', true, 'Amplitude for EU data residency'],
  ['Ahrefs', 'https://api.ahrefs.com/mcp/mcp', true, 'SEO keywords, backlinks and rankings'],
  ['Similarweb', 'https://mcp.similarweb.com', true, 'Website traffic and market data'],
  ['Klaviyo', 'https://mcp.klaviyo.com/mcp', true, 'Email and SMS campaigns, lists and flows'],
  ['Supermetrics', 'https://mcp.supermetrics.com/mcp', true, 'Marketing data from ad and analytics platforms'],
  ['Hugging Face', 'https://huggingface.co/mcp', false, 'Models, datasets and Spaces'],
  ['Context7', 'https://mcp.context7.com/mcp', false, 'Up-to-date docs for libraries'],
  ['DeepWiki', 'https://mcp.deepwiki.com/mcp', false, 'Ask questions about GitHub repos'],
  ['Cloudflare Docs', 'https://docs.mcp.cloudflare.com/mcp', false, 'Search the Cloudflare documentation'],
];

const nameOf = (key: string) =>
  key
    .split(/[-_\s]+/)
    .map((w) => (w.length <= 2 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(' ');

const normUrl = (u: string) => u.replace(/\/+$/, '').toLowerCase();

/** The user's Claude plugins' MCP endpoints (the same files as mcpIcons.ts reads). */
const localPluginUrls = () => pluginServerUrls(pluginConfigs());

/** Official servers, plus vendor endpoints from the user's Claude plugins that the built-in list lacks. */
export function catalog(): CatalogEntry[] {
  const out: CatalogEntry[] = OFFICIAL.map(([name, url, oauth, description]) => ({ name, url, oauth, description, kind: 'official' }));
  const have = new Set(out.map((e) => normUrl(e.url)));
  const haveNames = new Set(out.map((e) => e.name.toLowerCase().replace(/[^a-z0-9]/g, '')));
  for (const [key, url] of localPluginUrls()) {
    const server = key.split(':').slice(1).join(':');
    if (!/^https:\/\//i.test(url) || /\$\{|localhost|127\.0\.0\.1|example\.com|\.claude\.(com|ai)\b/i.test(url)) continue;
    const n = server.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (have.has(normUrl(url)) || haveNames.has(n)) continue;
    have.add(normUrl(url));
    haveNames.add(n);
    out.push({ name: nameOf(server), url, oauth: true, kind: 'official', description: 'Official server (from your Claude plugins)' });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The official MCP registry's listings for a search, remote endpoints only, newest version of each, minus
 * anything already in the official list.
 */
export async function searchRegistry(query: string): Promise<CatalogEntry[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const url = `https://registry.modelcontextprotocol.io/v0/servers?search=${encodeURIComponent(q)}&limit=60`;
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12_000) });
  if (!res.ok) throw new Error(`The MCP registry answered ${res.status}.`);
  const data: any = await res.json();
  const official = new Set(OFFICIAL.map(([, u]) => normUrl(u)));
  const byName = new Map<string, CatalogEntry>();
  for (const item of data?.servers ?? []) {
    const s = item?.server ?? item;
    const remote = (s?.remotes ?? []).find((r: any) => typeof r?.url === 'string' && /^https:\/\//.test(r.url) && !/[{}]/.test(r.url));
    if (!remote || official.has(normUrl(remote.url))) continue;
    const key = String(s.name ?? remote.url);
    if (byName.has(key)) continue;
    const required = (remote.headers ?? []).filter((h: any) => h?.isRequired);
    byName.set(key, {
      name: String(s.title || key.split('/').pop() || key),
      url: remote.url,
      description: typeof s.description === 'string' ? s.description.slice(0, 160) : undefined,
      kind: 'registry',
      registryName: key,
      ...(typeof s.websiteUrl === 'string' ? { website: s.websiteUrl } : {}),
      ...(required.length ? { needsKey: required.map((h: any) => String(h.name)).join(', ') } : {}),
    });
  }
  return [...byName.values()].slice(0, 30);
}
