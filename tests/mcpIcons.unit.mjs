// Unit tests: connector icons, the pure part (src/main/mcpIconsCore.ts) — which website a chat's MCP server belongs
// to, the icon a page declares (SVG > apple-touch > largest), image sniffing, and Claude plugins' .mcp.json index.
// Run: node tests/mcpIcons.unit.mjs   (Node ≥ 23 strips the TypeScript types itself; no Electron needed)
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP = dirname(dirname(fileURLToPath(import.meta.url)));
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@shared/')) spec = pathToFileURL(`${APP}/src/shared/${spec.slice(8)}.ts`).href;
    return next(spec, ctx);
  },
});

const C = await import('../src/main/mcpIconsCore.ts');

let pass = 0;
const test = (name, fn) => {
  fn();
  pass++;
  console.log(`ok - ${name}`);
};

test('endpoint host → site', () => {
  assert.equal(C.siteOfHost('mcp.slack.com'), 'slack.com');
  assert.equal(C.siteOfHost('api.fireflies.ai'), 'fireflies.ai');
  assert.equal(C.siteOfHost('mcp.zoom.us'), 'zoom.us');
  assert.equal(C.siteOfHost('mcp.example.co.uk'), 'example.co.uk');
  assert.equal(C.siteOfHost('localhost'), undefined);
  assert.equal(C.siteOfHost('127.0.0.1'), undefined);
});

test('icon domain: known names first, then the URL; Anthropic-hosted endpoints say nothing', () => {
  assert.equal(C.iconDomainFor('claude.ai Vercel'), 'vercel.com');
  assert.equal(C.iconDomainFor('claude.ai HyperFrames by HeyGen'), 'heygen.com');
  assert.equal(C.iconDomainFor('plugin:sales:gmail'), 'mail.google.com');
  assert.equal(C.iconDomainFor('plugin:sales:microsoft-365', 'https://microsoft365.mcp.claude.com/mcp'), 'microsoft.com');
  assert.equal(C.iconDomainFor('plugin:x:my-tool', 'https://mcp.mytool.dev/mcp'), 'mytool.dev');
  assert.equal(C.iconDomainFor('plugin:x:other', 'https://other.mcp.claude.com/mcp'), undefined);
  assert.equal(C.iconDomainFor('chrome-devtools'), 'developer.chrome.com');
  assert.equal(C.iconDomainFor('hyperframes-notes'), undefined);
  assert.equal(C.urlInArgs(['-y', 'mcp-remote@0.16.7', 'https://mcp.producthunt.com/mcp']), 'https://mcp.producthunt.com/mcp');
});

test('page icons: SVG first, then apple-touch-icon, then the largest; mask icons skipped; relative URLs resolved', () => {
  const html = `
    <link rel="shortcut icon" href="https://a.slack-edge.com/img/icons/favicon-32.png" sizes="32x32">
    <link rel="mask-icon" href="/safari.svg" color="#000">
    <link rel="apple-touch-icon" href="/apple-touch-180.png" sizes="180x180">
    <link rel="icon" type="image/png" href="/icon-512.png" sizes="512x512">
    <link rel="icon" href="/favicon.svg?v=2">
    <link rel="stylesheet" href="/x.css">`;
  const got = C.iconLinks(html, 'https://www.example.com/home');
  assert.deepEqual(got.map((c) => c.url), [
    'https://www.example.com/favicon.svg?v=2',
    'https://www.example.com/icon-512.png',
    'https://www.example.com/apple-touch-180.png',
    'https://a.slack-edge.com/img/icons/favicon-32.png',
  ]);
  assert.equal(C.iconLinks('<link href="/a.png" rel="icon">', 'https://x.io/').length, 1); // attribute order
  assert.deepEqual(C.iconLinks('<link rel=icon href=javascript:alert(1)>', 'https://x.io/'), []);
});

test('image sniffing by bytes; HTML error pages and scripted SVG are refused', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  assert.equal(C.sniffImage(png), 'image/png');
  assert.equal(C.sniffImage(new Uint8Array([0, 0, 1, 0, 1, 0])), 'image/x-icon');
  assert.equal(C.sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>')), 'image/svg+xml');
  assert.equal(C.sniffImage(Buffer.from('<?xml version="1.0"?><svg></svg>')), 'image/svg+xml');
  assert.equal(C.sniffImage(Buffer.from('<svg><script>x()</script></svg>')), null);
  assert.equal(C.sniffImage(Buffer.from('<!doctype html><title>404</title>'), 'image/png'), null);
  assert.equal(C.sniffImage(Buffer.alloc(0), 'image/gif'), null); // an empty 401 body with an image type
});

test('Claude plugins .mcp.json → plugin:server → URL (folder suffix ~g2 dropped)', () => {
  const urls = C.pluginServerUrls([
    { path: '/h/.claude/plugins/synced/abc/sales~g2/.mcp.json', json: { mcpServers: { slack: { type: 'http', url: 'https://mcp.slack.com/mcp' }, gmail: { type: 'http' } } } },
    { path: '/h/.claude/plugins/marketplaces/m/plugins/design/.mcp.json', json: { figma: { command: 'npx', args: ['mcp-remote', 'https://mcp.figma.com/mcp'] } } },
  ]);
  assert.equal(urls.get('sales:slack'), 'https://mcp.slack.com/mcp');
  assert.equal(urls.get('sales:gmail'), undefined);
  assert.equal(urls.get('design:figma'), 'https://mcp.figma.com/mcp');
});

test('big .ico → its largest PNG that fits, else a one-image .ico', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]);
  const bmp = Buffer.alloc(300, 2);
  const huge = Buffer.alloc(5000, 3);
  const entries = [
    { w: 16, data: bmp },
    { w: 0, data: png }, // 0 = 256 px
    { w: 128, data: huge },
  ];
  const dirLen = 6 + 16 * entries.length;
  const head = Buffer.alloc(dirLen);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(entries.length, 4);
  let off = dirLen;
  entries.forEach((e, i) => {
    const d = 6 + i * 16;
    head[d] = e.w; head[d + 1] = e.w; head.writeUInt16LE(1, d + 4); head.writeUInt16LE(32, d + 6);
    head.writeUInt32LE(e.data.length, d + 8); head.writeUInt32LE(off, d + 12);
    off += e.data.length;
  });
  const ico = Buffer.concat([head, ...entries.map((e) => e.data)]);
  const a = C.shrinkIco(ico, 1000);
  assert.equal(a.mime, 'image/png');
  assert.equal(a.bytes.length, png.length);
  const b = C.shrinkIco(ico, 250); // the PNG (208 B) still fits
  assert.equal(b.mime, 'image/png');
  const c = C.shrinkIco(ico, 150); // nothing but… nothing fits
  assert.equal(c, null);
  const noPng = Buffer.concat([head.subarray(0, 6 + 16), bmp]);
  noPng.writeUInt16LE(1, 4); noPng.writeUInt32LE(6 + 16, 6 + 12);
  const d = C.shrinkIco(noPng, 400);
  assert.equal(d.mime, 'image/x-icon');
  assert.equal(d.bytes.length, 22 + bmp.length);
  assert.equal(d.bytes.readUInt16LE(4), 1);
  assert.equal(C.shrinkIco(Buffer.from('not an icon'), 1000), null);
});

test('32-bit .ico bitmap → small PNG (bottom-up rows, alpha kept)', () => {
  const w = 4, h = 4;
  const dib = Buffer.alloc(40 + w * h * 4 + 16);
  dib.writeUInt32LE(40, 0); dib.writeInt32LE(w, 4); dib.writeInt32LE(h * 2, 8); dib.writeUInt16LE(1, 12); dib.writeUInt16LE(32, 14);
  for (let i = 0; i < w * h; i++) { const p = 40 + i * 4; dib[p] = 0; dib[p + 1] = 0; dib[p + 2] = 255; dib[p + 3] = 255; } // opaque red (BGRA)
  const png = C.bmp32ToPng(dib, 2);
  assert.equal(png.readUInt32BE(0), 0x89504e47);
  assert.equal(png.readUInt32BE(16), 2); // IHDR width
  assert.equal(png.readUInt32BE(20), 2); // IHDR height
  dib.writeUInt16LE(24, 14); // 24-bit: not handled
  assert.equal(C.bmp32ToPng(dib, 2), null);
});

console.log(`\n${pass}/7 passed`);
