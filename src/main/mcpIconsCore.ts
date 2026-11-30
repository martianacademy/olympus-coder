import { crc32, deflateSync } from 'node:zlib';

/**
 * Connector icons, the pure part (src/main/mcpIcons.ts does the I/O): which website a chat's MCP server belongs to,
 * and which icon that website declares. No network, no files, so it is unit-tested (tests/mcpIcons.unit.mjs).
 *
 * Icons come from the connector's own website (its `<link rel="icon">` / apple-touch-icon, else /favicon.ico), as a
 * browser would load them: no third-party icon service, so nobody else learns which connectors the user has.
 */

import { urlInArgs } from '@shared/mcpDomains';
export { iconDomainFor, NAME_DOMAINS, normName, shortServerName, siteOfHost, urlInArgs } from '@shared/mcpDomains';

export interface IconCandidate {
  url: string;
  score: number;
}

/**
 * The icons an HTML page declares, best first: SVG, then apple-touch-icon, then the largest `sizes`. Skips Safari
 * mask icons (single-colour outlines).
 */
export function iconLinks(html: string, baseUrl: string): IconCandidate[] {
  const out: IconCandidate[] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const rel = /\brel\s*=\s*["']?([^"'>]+)/i.exec(tag)?.[1]?.toLowerCase() ?? '';
    if (!/\bicon\b|apple-touch-icon/.test(rel) || /mask-icon/.test(rel)) continue;
    const href = /\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1];
    if (!href) continue;
    let url: string;
    try {
      url = new URL(href.replace(/&amp;/g, '&'), baseUrl).href;
    } catch {
      continue;
    }
    if (!/^https?:/i.test(url)) continue;
    const sizes = /\bsizes\s*=\s*["']?([^"'>]+)/i.exec(tag)?.[1] ?? '';
    const px = Math.max(0, ...sizes.split(/\s+/).map((s) => (s.toLowerCase() === 'any' ? 512 : parseInt(s, 10) || 0)));
    const type = /\btype\s*=\s*["']?([^"'>]+)/i.exec(tag)?.[1] ?? '';
    const svg = /svg/i.test(type) || /\.svg(\?|$)/i.test(url);
    out.push({ url, score: (svg ? 1000 : 0) + (/apple-touch/.test(rel) ? 180 : 0) + Math.min(px, 512) });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** The image type of downloaded bytes, or null when it is not an image a browser shows. */
export function sniffImage(bytes: Uint8Array, contentType = ''): string | null {
  if (bytes.length < 6) return null;
  const head = Buffer.from(bytes.subarray(0, 64));
  if (head[0] === 0x89 && head.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (head[0] === 0xff && head[1] === 0xd8) return 'image/jpeg';
  if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (head.toString('latin1', 0, 3) === 'GIF') return 'image/gif';
  if (head[0] === 0 && head[1] === 0 && head[2] === 1 && head[3] === 0) return 'image/x-icon';
  const text = Buffer.from(bytes.subarray(0, 2048)).toString('utf8').trimStart().toLowerCase();
  if ((text.startsWith('<svg') || (text.startsWith('<?xml') && text.includes('<svg'))) && !/<script/i.test(Buffer.from(bytes).toString('utf8'))) {
    return 'image/svg+xml';
  }
  return /^image\/(png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon)/i.test(contentType) && !text.startsWith('<') ? contentType.split(';')[0] : null;
}

/**
 * Claude Code plugins' MCP configs (`<plugin dir>/.mcp.json`) → `plugin:<server>` → URL. A synced plugin folder can
 * carry a suffix (`sales~g2`): the plugin's name is the part before `~`.
 */
export function pluginServerUrls(files: { path: string; json: any }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of files) {
    const parts = f.path.split(/[\\/]/);
    const plugin = (parts[parts.length - 2] ?? '').split('~')[0];
    const servers = f.json?.mcpServers ?? f.json;
    if (!plugin || !servers || typeof servers !== 'object') continue;
    for (const [name, def] of Object.entries<any>(servers)) {
      const url = typeof def?.url === 'string' ? def.url : urlInArgs(Array.isArray(def?.args) ? def.args : undefined);
      if (url && !out.has(`${plugin}:${name}`)) out.set(`${plugin}:${name}`, url);
    }
  }
  return out;
}

/**
 * A big .ico (one file holding many sizes, e.g. 238 KB) cut down to one image that fits in `max` bytes: its largest
 * embedded PNG, else a one-image .ico of its largest bitmap. Null when nothing fits or it is not an .ico.
 */
export function shrinkIco(bytes: Uint8Array, max: number): { bytes: Buffer; mime: string } | null {
  const b = Buffer.from(bytes);
  if (b.length < 6 || b.readUInt16LE(0) !== 0 || b.readUInt16LE(2) !== 1) return null;
  const entries: { w: number; size: number; off: number; dir: number }[] = [];
  for (let i = 0; i < b.readUInt16LE(4); i++) {
    const dir = 6 + i * 16;
    if (dir + 16 > b.length) break;
    const size = b.readUInt32LE(dir + 8);
    const off = b.readUInt32LE(dir + 12);
    if (size > 0 && off + size <= b.length) entries.push({ w: b[dir] || 256, size, off, dir });
  }
  const isPng = (e: { off: number }) => e.off + 8 <= b.length && b.readUInt32BE(e.off) === 0x89504e47;
  const png = entries.filter((e) => isPng(e) && e.size <= max).sort((x, y) => y.w - x.w)[0];
  if (png) return { bytes: b.subarray(png.off, png.off + png.size), mime: 'image/png' };
  const fit = entries.filter((e) => e.size + 22 <= max).sort((x, y) => y.w - x.w)[0];
  if (!fit) {
    // Only big bitmaps (Product Hunt: one 240 px 32-bit image, 238 KB): the largest as a 64 px PNG.
    const big = [...entries].sort((x, y) => y.w - x.w)[0];
    const converted = big ? bmp32ToPng(b.subarray(big.off, big.off + big.size), 64) : null;
    return converted && converted.length <= max ? { bytes: converted, mime: 'image/png' } : null;
  }
  const out = Buffer.alloc(22 + fit.size);
  out.writeUInt16LE(0, 0);
  out.writeUInt16LE(1, 2);
  out.writeUInt16LE(1, 4);
  b.copy(out, 6, fit.dir, fit.dir + 8); // width, height, colours, reserved, planes, bits
  out.writeUInt32LE(fit.size, 14);
  out.writeUInt32LE(22, 18);
  b.copy(out, 22, fit.off, fit.off + fit.size);
  return { bytes: out, mime: 'image/x-icon' };
}

/** A minimal RGBA PNG. */
function encodePng(width: number, height: number, rgba: Buffer): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * An .ico's 32-bit bitmap (BITMAPINFOHEADER, bottom-up BGRA, height doubled for the AND mask) scaled to `size` px
 * (box filter, premultiplied alpha) as PNG. Null for any other bitmap kind.
 */
export function bmp32ToPng(dib: Buffer, size: number): Buffer | null {
  if (dib.length < 40 || dib.readUInt32LE(0) < 40) return null;
  const headerSize = dib.readUInt32LE(0);
  const w = dib.readInt32LE(4);
  const h = Math.abs(dib.readInt32LE(8)) / 2;
  if (dib.readUInt16LE(14) !== 32 || dib.readUInt32LE(16) !== 0 || w <= 0 || h <= 0 || w > 1024 || h > 1024) return null;
  if (headerSize + w * h * 4 > dib.length) return null;
  const out = Buffer.alloc(size * size * 4);
  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      const x0 = Math.floor((tx * w) / size), x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * w) / size));
      const y0 = Math.floor((ty * h) / size), y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * h) / size));
      let r = 0, g = 0, bl = 0, a = 0, n = 0;
      for (let y = y0; y < y1; y++) {
        const row = headerSize + (h - 1 - y) * w * 4; // bottom-up
        for (let x = x0; x < x1; x++) {
          const p = row + x * 4;
          const al = dib[p + 3];
          bl += dib[p] * al;
          g += dib[p + 1] * al;
          r += dib[p + 2] * al;
          a += al;
          n++;
        }
      }
      const o = (ty * size + tx) * 4;
      out[o] = a ? Math.round(r / a) : 0;
      out[o + 1] = a ? Math.round(g / a) : 0;
      out[o + 2] = a ? Math.round(bl / a) : 0;
      out[o + 3] = Math.round(a / n);
    }
  }
  return encodePng(size, size, out);
}
