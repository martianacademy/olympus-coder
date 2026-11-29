/** Files that travel between agents and the user's Chrome: uploads, downloads, and PDFs a tab shows. */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, join } from 'node:path';
import { sharedRoot } from './store';

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_UPLOAD_FILES = 10;

const MIME: Record<string, string> = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv', '.json': 'application/json', '.html': 'text/html', '.xml': 'application/xml', '.zip': 'application/zip',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

export interface UploadFile {
  /** The file itself (symlinks resolved), as the user is shown it. */
  path: string;
  name: string;
  type: string;
  size: number;
  /** Last change: the approval is for the file as it was then. */
  changedAt: number;
}

/** Checks the paths an agent wants to upload; nothing is read before the user approves. */
export function checkUploads(paths: unknown): UploadFile[] {
  const list = (Array.isArray(paths) ? paths : typeof paths === 'string' ? [paths] : []).map((p) => String(p).trim()).filter(Boolean);
  if (!list.length) throw new Error('"paths" must list at least one file.');
  if (list.length > MAX_UPLOAD_FILES) throw new Error(`At most ${MAX_UPLOAD_FILES} files per upload.`);
  const files = list.map((raw) => {
    const path = raw.startsWith('~/') ? join(homedir(), raw.slice(2)) : raw;
    if (!isAbsolute(path)) throw new Error(`Use an absolute path: "${raw}".`);
    if (!existsSync(path)) throw new Error(`File not found: ${path}`);
    const real = realpathSync(path);
    const st = statSync(real);
    if (!st.isFile()) throw new Error(`Not a file: ${path}`);
    return { path: real, name: basename(path), type: MIME[extname(path).toLowerCase()] ?? '', size: st.size, changedAt: st.mtimeMs };
  });
  const total = files.reduce((n, f) => n + f.size, 0);
  if (total > MAX_UPLOAD_BYTES) throw new Error(`${fmtBytes(total)} is over the ${fmtBytes(MAX_UPLOAD_BYTES)} limit for one upload.`);
  return files;
}

export const readUploads = (files: UploadFile[]) => files.map((f) => ({ name: f.name, type: f.type, base64: readFileSync(f.path).toString('base64') }));

/**
 * Where Chrome saved a finished download: the newest file in the Downloads folder with that name (Chrome adds " (1)"
 * when it exists) and size. Undefined when Chrome saves elsewhere; then only the name is known.
 */
export function findDownload(name: string, bytes: number, dir = join(homedir(), 'Downloads')): string | undefined {
  const ext = extname(name);
  const stem = basename(name, ext).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${stem}( \\(\\d+\\))?${ext.replace('.', '\\.')}$`);
  let best: { path: string; at: number } | undefined;
  try {
    for (const f of readdirSync(dir)) {
      if (!re.test(f)) continue;
      const path = join(dir, f);
      const st = statSync(path);
      if (st.size === bytes && Date.now() - st.mtimeMs < 120_000 && (!best || st.mtimeMs > best.at)) best = { path, at: st.mtimeMs };
    }
  } catch {
    return undefined; // no Downloads folder, or not readable for this app
  }
  return best?.path;
}

export function saveBrowserPdf(base64: string): string {
  const dir = join(sharedRoot(), 'browser-shots');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `chrome-${Date.now()}-${randomBytes(3).toString('hex')}.pdf`);
  writeFileSync(file, Buffer.from(base64, 'base64'));
  return file;
}

const run = (cmd: string, args: string[]) =>
  new Promise<string | undefined>((resolve) => execFile(cmd, args, { timeout: 20_000, maxBuffer: 24 * 1024 * 1024 }, (err, out) => resolve(err ? undefined : out)));

const JXA = `ObjC.import('Quartz'); function run(a) { const d = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(a[0])); return String(d.pageCount) + '\\n' + ObjC.unwrap(d.string); }`;

/** The PDF's text, through what the system has (macOS: PDFKit; elsewhere `pdftotext` if installed). */
export async function pdfText(path: string): Promise<{ text: string; pages?: number } | undefined> {
  if (process.platform === 'darwin') {
    const out = await run('osascript', ['-l', 'JavaScript', '-e', JXA, path]);
    const nl = out?.indexOf('\n') ?? -1;
    if (out && nl > 0) return { pages: Number(out.slice(0, nl)) || undefined, text: out.slice(nl + 1).trim() };
  }
  const out = await run('pdftotext', ['-layout', path, '-']);
  return out === undefined ? undefined : { text: out.trim() };
}
