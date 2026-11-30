/** Whether an MCP endpoint needs a sign-in (src/main/mcpConnect.ts). Fetch only, unit-tested in tests/mcpConnect.unit.mjs. */

export const INIT = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'olympus-coder', version: '1' } };

/** What an endpoint wants: `open` (initialize and tools/list answer without sign-in), `oauth`, or an error. */
export async function probeEndpoint(url: string): Promise<{ kind: 'open' | 'oauth' | 'error'; message?: string }> {
  const post = (body: any, session?: string) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(session ? { 'mcp-session-id': session } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    });
  try {
    const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: INIT });
    if (init.status === 401 || init.status === 403) return { kind: 'oauth' };
    if (!init.ok) return { kind: 'error', message: `The server answered HTTP ${init.status}.` };
    const session = init.headers.get('mcp-session-id') ?? undefined;
    await init.text().catch(() => '');
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, session).catch(() => undefined);
    const list = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, session);
    if (list.status === 401 || list.status === 403) return { kind: 'oauth' };
    return { kind: 'open' };
  } catch (e: any) {
    return { kind: 'error', message: e?.name === 'TimeoutError' ? 'The server did not answer within 12 s.' : String(e?.message ?? e) };
  }
}

/** mcp-remote says on stderr that the login was refused, and then waits on for nothing. What to tell the user then. */
export function refusedLogin(line: string): string | undefined {
  const m = /\bAuthorization failed: (\S+)(?: - (.+))?$/.exec(line.trim());
  if (!m) return undefined;
  return `${m[1] === 'access_denied' ? 'The sign-in was refused in the browser' : `The sign-in failed: ${(m[2] ?? m[1]).slice(0, 200)}`}. Press Sign in to try again.`;
}
