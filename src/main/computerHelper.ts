/**
 * Client of "Olympus Helper.app" (native/olympus-helper), the process that holds the macOS Accessibility permission for
 * the app_* tools. Olympus itself never gets that permission: its signature changes with every release, and macOS would
 * drop it each time. The helper is copied once next to the user's other app data and only replaced by a newer version.
 *
 * It is started through `open -g`, so macOS counts the permission to the helper and not to Olympus, and talks over a
 * private socket that only this process knows the secret of. It quits when this connection ends.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { ComputerStatus } from '@shared/computerApps';
import { getSettings } from './store';

const run = promisify(execFile);
const PROTOCOL = 1;
const IDLE_MS = 10 * 60_000;

const helperDir = () => join(homedir(), 'Library/Application Support/Olympus Helper');
const helperApp = () => join(helperDir(), 'Olympus Helper.app');

/** Seconds since the user's last input of a kind (real hardware only, never what an agent posts). */
export interface Idle {
  any: number;
  click: number;
  key: number;
  modifier: number;
  gesture: number;
  wheel: number;
}
/** Another app came to the front. `watched` = an agent is working in it. */
export interface FrontEvent {
  pid: number;
  before: number;
  name: string;
  watched: boolean;
  idle: Idle;
}

export class HelperError extends Error {
  /** Domain and number of a macOS error. */
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

function bundled(): { tgz: string; version: number } | null {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const dir of [join(here, '../../extensions/olympus-helper'), join(process.cwd(), 'extensions/olympus-helper')]) {
    try {
      const version = Number(JSON.parse(readFileSync(join(dir, 'helper.json'), 'utf8')).version);
      if (Number.isFinite(version) && existsSync(join(dir, 'olympus-helper.tgz'))) return { tgz: join(dir, 'olympus-helper.tgz'), version };
    } catch {
      // not here
    }
  }
  return null;
}

/** The version that is installed, 0 = none. */
function installedVersion(): number {
  try {
    if (!existsSync(join(helperApp(), 'Contents/MacOS/olympus-helper'))) return 0;
    return Number(/<key>CFBundleVersion<\/key>\s*<string>(\d+)</.exec(readFileSync(join(helperApp(), 'Contents/Info.plist'), 'utf8'))?.[1] ?? 0);
  } catch {
    return 0;
  }
}

const intact = (app: string) => run('/usr/bin/codesign', ['--verify', '--strict', app], { timeout: 20_000 }).then(() => true, () => false);
let checked = false;

async function install(): Promise<void> {
  const b = bundled();
  const have = installedVersion();
  // Once per run: a broken copy is replaced, a good one of this or a newer version is kept.
  if (have && (!b || have >= b.version) && (checked || (await intact(helperApp())))) {
    checked = true;
    return;
  }
  if (!b) throw new HelperError(have ? 'The installed Mac helper is damaged.' : 'This copy of Olympus Coder does not include the Mac helper.');
  mkdirSync(helperDir(), { recursive: true, mode: 0o700 });
  const work = mkdtempSync(join(helperDir(), 'new-'));
  try {
    await run('/usr/bin/tar', ['-xzf', b.tgz, '-C', work], { timeout: 20_000 });
    if (!(await intact(join(work, 'Olympus Helper.app')))) throw new HelperError('The Mac helper in this copy of Olympus Coder is damaged.');
    try {
      if (existsSync(helperApp())) renameSync(helperApp(), join(work, 'old.app'));
      renameSync(join(work, 'Olympus Helper.app'), helperApp());
    } catch (e) {
      // Another Olympus put it there at the same moment.
      if (installedVersion() < b.version) throw e;
    }
    checked = true;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

interface Pending {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}
interface Link {
  socket: Socket;
  pending: Map<number, Pending>;
}

let link: Link | null = null;
let starting: Promise<Link> | null = null;
let seq = 0;
/** Where the next helper starts to number elements: after the last one this process has seen. */
let nextRef = 1;
export function noteRef(n: number): void {
  if (n >= nextRef) nextRef = n + 1;
}
let idleTimer: ReturnType<typeof setTimeout> | undefined;
/** Counts stops: a start that was under way then must not bring the helper back. */
let stops = 0;
let onFront: (e: FrontEvent) => void = () => {};
let lastError = '';

export function setFrontListener(fn: (e: FrontEvent) => void): void {
  onFront = fn;
}

function attach(socket: Socket): Link {
  const l: Link = { socket, pending: new Map() };
  let buf = '';
  socket.setEncoding('utf8');
  socket.on('data', (d: string) => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (m.ev === 'front') {
        onFront(m);
        continue;
      }
      const p = l.pending.get(m.id);
      if (!p) continue;
      l.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(new HelperError(String(m.error), typeof m.code === 'string' ? m.code : undefined));
      else p.resolve(m);
    }
  });
  const end = () => {
    if (link === l) link = null;
    for (const p of l.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new HelperError('The Mac helper stopped.'));
    }
    l.pending.clear();
  };
  socket.on('close', end);
  socket.on('error', () => {});
  return l;
}

function request(l: Link, op: string, params: Record<string, unknown>, timeoutMs: number): Promise<any> {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      l.pending.delete(id);
      reject(new HelperError(`The app did not answer within ${Math.round(timeoutMs / 1000)} s.`));
    }, timeoutMs);
    l.pending.set(id, { resolve, reject, timer });
    // The helper does not run what we no longer wait for (an action queued behind a slow read).
    l.socket.write(`${JSON.stringify({ ...params, op, id, until: Date.now() + timeoutMs - 250 })}\n`);
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function open(path: string, until: number): Promise<Socket> {
  for (;;) {
    const s = await new Promise<Socket | null>((r) => {
      const c = connect(path);
      c.once('connect', () => r(c));
      c.once('error', () => r(null));
    });
    if (s) return s;
    if (Date.now() > until) throw new HelperError('The Mac helper did not start.');
    await wait(60);
  }
}

async function start(): Promise<Link> {
  if (process.platform !== 'darwin' && !process.env.OLYMPUS_HELPER_TEST_SOCKET) throw new HelperError('Using Mac apps works only on macOS.');
  let path = process.env.OLYMPUS_HELPER_TEST_SOCKET ?? '';
  let secret = 'test';
  let dir = '';
  let l: Link | undefined;
  const stopped = stops;
  try {
    if (!path) {
      await install();
      secret = randomBytes(24).toString('hex');
      dir = mkdtempSync(join(tmpdir().length < 70 ? tmpdir() : '/tmp', 'olympus-helper-')); // 0700; socket paths are short (103 bytes)
      path = join(dir, 's');
      writeFileSync(join(dir, 'session.json'), JSON.stringify({ socket: path, secret }), { mode: 0o600 });
      await run('/usr/bin/open', ['-g', '-j', '-n', '-a', helperApp(), '--args', '--session', join(dir, 'session.json')], { timeout: 15_000 });
    }
    l = attach(await open(path, Date.now() + 10_000));
    const hello = await request(l, 'hello', { secret, base: nextRef }, 5000);
    if (stops !== stopped) throw new HelperError('Using Mac apps was stopped.');
    if (hello.protocol !== PROTOCOL) {
      throw new HelperError(`The Mac helper speaks protocol ${hello.protocol}, this Olympus ${PROTOCOL}. Update Olympus Coder.`);
    }
    link = l;
    lastError = '';
    return l;
  } catch (e) {
    l?.socket.destroy(); // it quits when its connection ends
    lastError = e instanceof Error ? e.message : String(e);
    throw e;
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

async function helper(): Promise<Link> {
  if (link) return link;
  starting ??= start().finally(() => (starting = null));
  return starting;
}

export async function callHelper<T = any>(op: string, params: Record<string, unknown> = {}, timeoutMs = 10_000): Promise<T> {
  // Also for work that was under way when the user turned it off.
  if (getSettings().computerApps?.enabled !== true) throw new HelperError('Using Mac apps is off.');
  const l = await helper();
  clearTimeout(idleTimer);
  idleTimer = setTimeout(stopHelper, IDLE_MS);
  idleTimer.unref?.();
  return request(l, op, params, timeoutMs);
}

export function stopHelper(): void {
  stops++;
  clearTimeout(idleTimer);
  link?.socket.destroy();
  link = null;
}

export async function helperState(prompt = false): Promise<{ trusted: boolean; locked: boolean }> {
  return callHelper<{ trusted: boolean; locked: boolean }>('trusted', { prompt });
}

/** Tool calls under way: the helper is not restarted under one (it would lose every ref, and cut a click in two). */
let busy = 0;
export async function whileBusy<T>(fn: () => Promise<T>): Promise<T> {
  busy++;
  try {
    return await fn();
  } finally {
    busy--;
  }
}
/** A fresh helper next time, unless others than the `mine` calls use this one. */
export function restartHelper(mine: number): boolean {
  if (busy > mine) return false;
  stopHelper();
  return true;
}

/** May the helper take pictures of windows? A process keeps the answer it started with, so a "no" is asked of a fresh one now and then. */
let screenAsked = 0;
let screenLooked = 0;
export async function screenAllowed(everyMs: number, mine: number): Promise<boolean> {
  const look = async () => (await callHelper<{ allowed: boolean }>('screen')).allowed;
  if (await look()) return true;
  if (Date.now() - screenLooked < everyMs) return false;
  screenLooked = Date.now();
  return restartHelper(mine) && (await look());
}

/** For Settings. `check` starts the helper when it is installed (it shows nothing on screen). */
export async function computerStatus(check = false): Promise<ComputerStatus> {
  const test = Boolean(process.env.OLYMPUS_HELPER_TEST_SOCKET);
  const supported = test || (process.platform === 'darwin' && Boolean(bundled() || installedVersion()));
  const installed = test || (supported && installedVersion() > 0);
  if (supported && installed && (check || link)) {
    try {
      const { trusted } = await helperState();
      // Just asked for: the user is in System Settings, look with fresh eyes. Else the running helper's answer is enough.
      const { possible, allowed } = await callHelper<{ possible: boolean; allowed: boolean }>('screen');
      const screen = trusted && (allowed || (Date.now() - screenAsked < 2 * 60_000 && (await screenAllowed(8000, 0))));
      return { supported, installed, running: true, trusted, screen, pictures: possible };
    } catch (e) {
      return { supported, installed, running: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
  return { supported, installed, running: false, error: lastError || undefined };
}

/** The user pressed "Allow" in Settings: macOS shows its own Accessibility question for the helper. */
export async function setUpComputer(): Promise<ComputerStatus> {
  await helperState(true);
  return computerStatus(true);
}

/** The user pressed "Allow" for pictures: macOS shows its Screen Recording question for the helper (once; later only its Settings page helps). */
export async function askScreen(): Promise<ComputerStatus> {
  const again = screenAsked > 0;
  screenAsked = Date.now();
  if (!(await callHelper<{ allowed: boolean }>('screen', { ask: true })).allowed && again) openPrivacySettings('ScreenCapture');
  return computerStatus(true);
}

export function openPrivacySettings(page: 'Accessibility' | 'ScreenCapture'): void {
  if (process.platform === 'darwin') execFile(process.env.OLYMPUS_TEST_OPEN || '/usr/bin/open', [`x-apple.systempreferences:com.apple.preference.security?Privacy_${page}`], () => {});
}
