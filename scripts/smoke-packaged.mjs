// Packaged-app smoke test for Olympus Coder installers (Linux container / Windows CI runner).
// Launches the INSTALLED app twice with a scratch profile and drives it over CDP:
//   1. fresh profile  → first-run screen renders, no uncaught renderer errors
//   2. onboarded + one project → main UI renders, a real terminal (node-pty) runs a command
// Usage: node smoke.mjs --bin <app executable> --out <dir> [-- extra electron args]
// Microsoft Store package (Windows): add --msix <PackageFamilyName>!<AppId>. The app is then started INSIDE its
// package (Invoke-CommandInDesktopPackage -PreventBreakaway, so it and everything it starts carry the package identity,
// as with a Store launch) instead of as a child process, its liveness is read over CDP, and extra checks run: the
// Store update line, package identity, and the identity and writes of the app's own terminal.
// Needs Node 22+ (global WebSocket/fetch). No npm deps.
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep as pathSep } from 'node:path';

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const extra = sep >= 0 ? argv.slice(sep + 1) : [];
const opt = (k) => {
  const i = argv.indexOf(k);
  return i >= 0 && (sep < 0 || i < sep) ? argv[i + 1] : undefined;
};
const BIN = opt('--bin');
const OUT = opt('--out') || join(process.cwd(), 'smoke-out');
const LABEL = opt('--label') || process.platform;
/** "<PackageFamilyName>!<AppId>" of an installed MSIX package (Windows only). */
const MSIX = opt('--msix');
const [MSIX_PFN, MSIX_APP] = (MSIX || '').split('!');
if (MSIX && (process.platform !== 'win32' || !MSIX_PFN || !MSIX_APP)) {
  console.error(`--msix needs Windows and "<PackageFamilyName>!<AppId>", got: ${MSIX}`);
  process.exit(2);
}
/** OLY_STORE_SHOTS=1 adds step 3; =only runs just that step: demo screenshots for the Microsoft Store listing (real window of this OS, demo content). */
const SHOTS = ['1', 'only'].includes(process.env.OLY_STORE_SHOTS || '');
const SHOTS_ONLY = process.env.OLY_STORE_SHOTS === 'only';
const STORE_UPDATE_TEXT = 'This copy updates through the Microsoft Store.';
if (!BIN || !existsSync(BIN)) {
  console.error(`--bin missing or not found: ${BIN}`);
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let failed = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function waitJson(url, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return await r.json();
    } catch {
      /* not up yet */
    }
    await sleep(250);
  }
  throw new Error(`timeout waiting for ${url}`);
}

async function cdp(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  let seq = 0;
  const pending = new Map();
  const events = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (m.method) events.push(m);
  });
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const id = ++seq;
      const t = setTimeout(() => rej(new Error(`CDP ${method} timeout`)), 60_000);
      pending.set(id, (m) => {
        clearTimeout(t);
        m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  return { ws, send, evaluate, events, close: () => ws.close() };
}

async function shot(page, name) {
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  const file = join(OUT, `${LABEL}-${name}.png`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  return file;
}

function errorsOf(page) {
  const out = [];
  for (const e of page.events) {
    if (e.method === 'Runtime.exceptionThrown') out.push(`exception: ${e.params.exceptionDetails?.exception?.description || e.params.exceptionDetails?.text}`);
    if (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error')
      out.push(`console.error: ${e.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`);
  }
  return out;
}

/** `root` joined with `parts`, or an error when the result would land outside `root` (`..`, an absolute part). */
function inside(root, ...parts) {
  const file = resolve(root, ...parts);
  const rel = relative(root, file);
  if (!rel || rel === '..' || rel.startsWith(`..${pathSep}`) || isAbsolute(rel)) throw new Error(`refusing to write outside ${root}: ${parts.join('/')}`);
  return file;
}

async function launch(tag, { settings, projects, threads, files, args = [] }) {
  const root = mkdtempSync(join(tmpdir(), `oc-smoke-${tag}-`));
  const ud = join(root, 'ud');
  const shared = join(root, 'shared');
  mkdirSync(ud, { recursive: true });
  mkdirSync(shared, { recursive: true });
  // A packaged launch may not inherit this process's environment: the scratch shared folder also goes in settings.
  if (settings || MSIX) writeFileSync(join(ud, 'settings.json'), JSON.stringify(MSIX ? { ...settings, sharedRoot: shared } : settings, null, 2));
  if (projects) writeFileSync(join(shared, 'projects.json'), JSON.stringify(projects, null, 2));
  for (const f of files || []) {
    const file = inside(f.base === 'ud' ? ud : shared, f.rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, f.content);
  }
  for (const t of threads || []) {
    const file = inside(shared, 'threads', t.projectId, `${t.id}.json`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(t, null, 2));
  }
  const port = 9300 + Math.floor(Math.random() * 500);
  const env = { ...process.env, AGENTDESK_SHARED_ROOT: shared };
  delete env.ELECTRON_RUN_AS_NODE;
  const log = [];
  let child;
  let alive;
  if (MSIX) {
    // Start it inside its package, the way Windows starts a Store app; the PowerShell launcher exits at once.
    const logFile = join(root, 'electron.log');
    const args = `--remote-debugging-port=${port} "--user-data-dir=${ud}" --enable-logging=file "--log-file=${logFile}" ${extra.join(' ')}`.trim();
    const ps = `Invoke-CommandInDesktopPackage -PackageFamilyName '${MSIX_PFN}' -AppId '${MSIX_APP}' -Command '${BIN.replace(/'/g, "''")}' -Args '${args.replace(/'/g, "''")}' -PreventBreakaway`;
    log.push(`launch: ${ps}\n`);
    try {
      log.push(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { env, encoding: 'utf8', timeout: 60_000 }));
    } catch (e) {
      log.push(`launcher failed: ${e.message}\n${e.stdout ?? ''}${e.stderr ?? ''}`);
    }
    child = { exitCode: null, logFile };
    alive = async () => {
      try {
        return (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) })).ok;
      } catch {
        return false;
      }
    };
  } else {
    child = spawn(BIN, [`--remote-debugging-port=${port}`, `--user-data-dir=${ud}`, ...args, ...extra], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => log.push(String(d)));
    child.stderr.on('data', (d) => log.push(String(d)));
    alive = async () => child.exitCode === null;
  }
  const app = { child, log, root, port, page: null, alive };
  let target;
  const t0 = Date.now();
  while (!target && Date.now() - t0 < 120_000) {
    if (!MSIX && child.exitCode !== null) break;
    try {
      const list = await waitJson(`http://127.0.0.1:${port}/json`, 5_000);
      target = list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
    } catch {
      /* still starting */
    }
    if (!target) await sleep(500);
  }
  if (!target) {
    writeFileSync(join(OUT, `${LABEL}-${tag}-app.log`), log.join(''));
    throw new Error(`no renderer page (exit=${child.exitCode}) — see ${LABEL}-${tag}-app.log`);
  }
  app.page = await cdp(target.webSocketDebuggerUrl);
  await app.page.send('Runtime.enable');
  await app.page.send('Page.enable');
  return app;
}

async function quit(app, tag) {
  try {
    app.page?.close();
  } catch {
    /* closed */
  }
  if (MSIX) {
    // Not our child process: end the packaged app (and the shells/agents it started) by image name.
    try {
      execFileSync('taskkill', ['/F', '/T', '/IM', basename(BIN)], { stdio: 'ignore' });
    } catch {
      /* already gone */
    }
    await sleep(1500);
    try {
      copyFileSync(app.child.logFile, join(OUT, `${LABEL}-${tag}-electron.log`));
    } catch {
      /* no log written */
    }
  } else {
    app.child.kill();
    await sleep(1500);
    if (app.child.exitCode === null) app.child.kill('SIGKILL');
  }
  writeFileSync(join(OUT, `${LABEL}-${tag}-app.log`), app.log.join(''));
}

/** Waits until the React root has rendered real text. */
async function waitRendered(page, ms = 90_000, want = '') {
  const t0 = Date.now();
  let text = '';
  while (Date.now() - t0 < ms) {
    try {
      text = await page.evaluate(`document.readyState === 'complete' ? (document.getElementById('root')?.innerText || '') : ''`);
      if (text.trim().length > 20 && (!want || text.includes(want))) return text;
    } catch {
      /* navigating */
    }
    await sleep(500);
  }
  return text;
}

// The installed app's own version (asar is disabled, so package.json sits in resources/app).
const resDir = process.platform === 'darwin' ? join(dirname(BIN), '..', 'Resources') : join(dirname(BIN), 'resources');
try {
  const v = JSON.parse(readFileSync(join(resDir, 'app', 'package.json'), 'utf8')).version;
  check('installed app version', !!v, v);
} catch (e) {
  check('installed app version', false, String(e.message));
}

// Installers are fully open source: Anthropic's proprietary Claude Agent SDK is downloaded on first use instead.
{
  const nm = join(resDir, 'app', 'node_modules', '@anthropic-ai');
  const left = existsSync(nm) ? readdirSync(nm).filter((n) => n.startsWith('claude-agent-sdk')) : [];
  check('no proprietary Claude Agent SDK in the installer', left.length === 0, left.join(', '));
}

/**
 * MSIX only:
 * 1. a NEW file the app's terminal writes under %APPDATA% is visible at the real %APPDATA%, so `npm install -g`
 *    from the app ("Install agent") lands where the user's own terminal finds it;
 * 2. the app's processes run with the package's identity, like a Store install (checked from outside with
 *    tasklist /apps; the terminal's own identity is only logged, see below).
 * The probe runs in Windows PowerShell via -EncodedCommand, whatever the terminal's shell is.
 */
async function msixTerminalChecks(page, ptyId) {
  const probe = `oly-msix-probe-${process.pid}-${Date.now()}.txt`;
  const real = join(process.env.APPDATA || '', probe);
  const realProfile = join(process.env.USERPROFILE || '', probe);
  // Where Windows' default write virtualization puts a new %APPDATA% file written from inside the package.
  const privateCopy = join(process.env.LOCALAPPDATA || '', 'Packages', MSIX_PFN, 'LocalCache', 'Roaming', probe);
  for (const f of [real, realProfile, privateCopy]) rmSync(f, { force: true });
  // Package identity straight from the Win32 API (GetCurrentPackageFamilyName): 0 = identity, 15700 =
  // APPMODEL_ERROR_NO_PACKAGE; any other code is printed so a broken probe can't pass for "no identity".
  const script = [
    `Add-Type -Namespace Oly -Name Pkg -MemberDefinition '[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern int GetCurrentPackageFamilyName(ref uint length, System.Text.StringBuilder name);'`,
    `$len = [uint32]0; $sb = $null`,
    `$rc = [Oly.Pkg]::GetCurrentPackageFamilyName([ref]$len, $sb)`,
    `if ($rc -eq 122) { $sb = New-Object System.Text.StringBuilder ([int]$len); $rc = [Oly.Pkg]::GetCurrentPackageFamilyName([ref]$len, $sb) }`,
    `if ($rc -eq 0) { 'OLY_PK' + 'G_' + $sb.ToString() + '_END' } else { 'OLY_PK' + 'G_NONE' + $rc + '_END' }`,
    `Set-Content -LiteralPath (Join-Path ([Environment]::GetFolderPath('ApplicationData')) '${probe}') -Value ok`,
    `Set-Content -LiteralPath (Join-Path $env:USERPROFILE '${probe}') -Value ok`,
    `'OLY_WR' + 'OTE_END'`,
  ].join('\n');
  // -EncodedCommand (UTF-16LE base64): no quoting or `$` expansion by whatever shell the terminal runs.
  const enc = Buffer.from(script, 'utf16le').toString('base64');
  await page.evaluate(`window.desk.invoke('pty.write', ${JSON.stringify(ptyId)}, ${JSON.stringify(`powershell -NoProfile -EncodedCommand ${enc}\r`)})`);
  let buf = '';
  for (let i = 0; i < 60 && !/OLY_WROTE_END/.test(buf); i++) {
    await sleep(500);
    const b = await page.evaluate(`window.desk.invoke('pty.buffer', ${JSON.stringify(ptyId)})`);
    buf = (b?.data || '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\r?\n/g, '\n');
  }
  // In a Store launch the terminal's shell carries the package identity like every other process of the app (measured
  // 2026-12-12; a launch without -PreventBreakaway drops it for every child, which once looked like "ConPTY starts
  // shells outside the package"). So Windows' write virtualization applies to what the user runs there.
  const pfn = /OLY_PKG_([A-Za-z0-9._-]+?)_END/.exec(buf)?.[1];
  const wrote = /OLY_WROTE_END/.test(buf);
  check('MSIX: the terminal\'s shell runs inside the package, as in a Store launch', pfn === MSIX_PFN, pfn ?? JSON.stringify(buf.trim().slice(-200)));
  // Agent CLIs keep their sign-in and settings in the profile folder (~/.claude, ~/.codex...): it must stay shared.
  check('MSIX: a file the terminal writes in the profile folder is visible to the user\'s own shell', wrote && existsSync(realProfile), wrote ? realProfile : 'the probe command did not finish');
  // A new file at the %APPDATA% root: with default virtualization it lands in the package's private copy. Logged only.
  console.log(`INFO  new %APPDATA% file from the terminal: ${existsSync(real) ? 'visible outside' : existsSync(privateCopy) ? `private copy (${privateCopy})` : 'not found'}`);
  for (const f of [real, realProfile, privateCopy]) rmSync(f, { force: true });
  // The app itself must run inside its package (the way the Store starts it): Windows lists each packaged process
  // with its package full name, "<Name>_<Version>_<Arch>__<PublisherId>".
  let rows = [];
  try {
    rows = execFileSync('tasklist', ['/apps', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).split(/\r?\n/).filter((l) => /Olympus Coder\.exe/i.test(l));
  } catch (e) {
    rows = [`tasklist /apps failed: ${e.message}`];
  }
  const [idName, idPublisher] = [MSIX_PFN.slice(0, MSIX_PFN.lastIndexOf('_')), MSIX_PFN.slice(MSIX_PFN.lastIndexOf('_') + 1)];
  const inPackage = rows.some((l) => l.includes(`"${idName}_`) && l.includes(`__${idPublisher}"`));
  check('MSIX: the app runs with its package identity (tasklist /apps)', inPackage, rows.slice(0, 2).join(' | ') || 'no Olympus Coder.exe listed');
}

// 1. First run, fresh profile.
if (!SHOTS_ONLY) try {
  const app = await launch('firstrun', {});
  const text = await waitRendered(app.page);
  check('first run: window renders UI', text.trim().length > 20, JSON.stringify(text.trim().slice(0, 120)));
  await sleep(4000);
  check('first run: main process still alive after render', await app.alive());
  const errs = errorsOf(app.page);
  check('first run: no uncaught renderer exceptions', !errs.some((e) => e.startsWith('exception')), errs.slice(0, 5).join(' | '));
  console.log(`      screenshot: ${await shot(app.page, 'firstrun')}`);
  await quit(app, 'firstrun');
} catch (e) {
  check('first run', false, e.message);
}

// 2. Onboarded profile with one project: main UI + real terminal through node-pty.
if (!SHOTS_ONLY) try {
  const projDir = mkdtempSync(join(tmpdir(), 'oc-smoke-project-'));
  writeFileSync(join(projDir, 'README.md'), '# smoke project\n');
  const projectId = 'smoke-project-0001';
  const app = await launch('main', {
    settings: { onboarded: true },
    projects: [{ id: projectId, name: 'smoke-project', path: projDir, createdAt: Date.now() }],
  });
  const text = await waitRendered(app.page, 90_000, 'smoke-project'); // projects load a moment after the shell
  check('main UI: renders with the seeded project', text.includes('smoke-project'), JSON.stringify(text.trim().slice(0, 160)));
  await sleep(3000); // let the splash fade so the screenshot shows the real UI
  console.log(`      screenshot: ${await shot(app.page, 'main')}`);

  const ptyId = await app.page.evaluate(`window.desk.invoke('term.start', ${JSON.stringify(projectId)})`);
  check('terminal: term.start returns a pty id', typeof ptyId === 'string' && ptyId.length > 0, String(ptyId));
  if (ptyId) {
    await sleep(2500);
    // Only the shell's own expansion can print the expected line; the echoed input never matches it.
    // Windows: PowerShell expands $($env:…), cmd expands %…% — one of the two lines works in either shell.
    const cmd =
      process.platform === 'win32'
        ? 'echo "OLY_PTY_$($env:COMPUTERNAME)_OK"\recho OLY_PTY_%COMPUTERNAME%_OK\r'
        : 'echo OLY_PTY_$((40+2))_OK\r';
    await app.page.evaluate(`window.desk.invoke('pty.write', ${JSON.stringify(ptyId)}, ${JSON.stringify(cmd)})`);
    let buf = '';
    const want = process.platform === 'win32' ? /OLY_PTY_[A-Za-z0-9-]+_OK/ : /OLY_PTY_42_OK/;
    for (let i = 0; i < 40 && !want.test(buf); i++) {
      await sleep(500);
      const b = await app.page.evaluate(`window.desk.invoke('pty.buffer', ${JSON.stringify(ptyId)})`);
      buf = b?.data || '';
    }
    const hit = buf.match(want)?.[0];
    check('terminal: shell ran a command (node-pty works)', !!hit, hit ? `matched ${hit}` : JSON.stringify(buf.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim().slice(-160)));
    if (MSIX) await msixTerminalChecks(app.page, ptyId);
  }
  console.log(`      screenshot: ${await shot(app.page, 'main-after-terminal')}`);
  // Claude Code: ready where it is installed (SDK downloaded on demand), else "not installed" with the install command.
  const claude = await app.page.evaluate(`window.desk.invoke('agents.check', 'claude').then((s) => ({ state: s.state, detail: s.detail || '' }), (e) => ({ state: 'threw', detail: e.message }))`);
  const claudeOk = claude.state === 'not-installed' ? /claude\.ai\/install/.test(claude.detail) : !['error', 'threw'].includes(claude.state);
  check('Claude Code status is usable (ready, or not installed + install command)', claudeOk, `${claude.state}: ${claude.detail.slice(0, 140)}`);
  // OLY_SMOKE_EXPECT_CLAUDE=installed (CI installs Claude Code with npm first): it must be detected, the SDK downloaded
  // on demand and the adapter started — "ready" or "needs-login" (no account on CI), never "not-installed"/"error".
  if (process.env.OLY_SMOKE_EXPECT_CLAUDE === 'installed') {
    check('Claude Code installed by the user is detected and its adapter starts (SDK on demand)', ['ready', 'needs-login'].includes(claude.state), `${claude.state}: ${claude.detail.slice(0, 160)}`);
  }
  if (MSIX) {
    // A Store copy never offers the GitHub installer: Settings shows one line and "Check now" asks nobody.
    const last = await app.page.evaluate(`window.desk.invoke('updates.lastCheck')`);
    check('Store copy: Settings says it updates through the Microsoft Store', last?.managed === 'store' && last?.text === STORE_UPDATE_TEXT, JSON.stringify(last));
    const now = await app.page.evaluate(`window.desk.invoke('updates.check')`);
    check('Store copy: "Check now" answers with the Store line', now?.managed === 'store' && now?.text === STORE_UPDATE_TEXT, JSON.stringify(now));
    check('Store copy: no update notice', (await app.page.evaluate(`window.desk.invoke('updates.current')`)) == null);
  }
  const errs = errorsOf(app.page);
  check('main UI: no uncaught renderer exceptions', !errs.some((e) => e.startsWith('exception')), errs.slice(0, 5).join(' | '));
  check('main UI: main process still alive', await app.alive());
  await quit(app, 'main');
} catch (e) {
  check('main UI', false, e.message);
}

// 3. Store listing screenshots: demo projects and chats (sample content, see scripts/store-demo.mjs) in this OS's own window.
if (SHOTS) {
  let app;
  try {
    const { buildDemo } = await import('./store-demo.mjs');
    // A short, neutral path in the shots: C:\demo\vector-search on Windows. It is only deleted when this script made it
    // (marker file), so a real C:\demo on someone's own PC is left alone.
    const MARK = '.olympus-store-demo';
    const base = process.platform === 'win32' ? 'C:\\demo' : mkdtempSync(join(tmpdir(), 'oc-shots-'));
    if (existsSync(base) && readdirSync(base).length && !existsSync(join(base, MARK)))
      throw new Error(`${base} already holds files this script did not make: move them away, then run again`);
    rmSync(base, { recursive: true, force: true });
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, MARK), 'Made by scripts/smoke-packaged.mjs for the store screenshots: deleted and rebuilt on every run.\n');
    const demo = buildDemo({ dir: base });
    const inspectPort = 9800 + Math.floor(Math.random() * 150);
    app = await launch('shots', {
      settings: { onboarded: true, theme: { mode: 'dark' }, securityNudge: { never: true } },
      projects: demo.projects,
      threads: demo.threads,
      files: demo.files,
      args: [`--inspect=${inspectPort}`],
    });
    // The window shows what a live session would: context, plan limits and the MCP servers come from the agent, which
    // is not signed in on a CI runner. They are sent over the same channel the app itself uses (main → window).
    let main = null;
    try {
      const list = await waitJson(`http://127.0.0.1:${inspectPort}/json`, 20_000);
      main = await cdp(list[0].webSocketDebuggerUrl);
    } catch (e) {
      console.log(`INFO  no main-process inspector (${e.message}): context, limits and MCP servers stay empty`);
    }
    // The app's main process is ESM, where `process.mainModule` is deprecated and may be missing: a require made with
    // Node's module API comes first, `process.mainModule` is only the fallback for an older Electron.
    const mainRequire = `(process.getBuiltinModule?.('node:module')?.createRequire(process.execPath) ?? process.mainModule.require.bind(process.mainModule))`;
    let injectError = main ? null : 'no main-process inspector';
    const sendEvent = async (channel, payload) => {
      if (!main) return;
      try {
        await main.evaluate(`(() => { const { BrowserWindow } = ${mainRequire}('electron'); for (const w of BrowserWindow.getAllWindows()) w.webContents.send('desk:event', ${JSON.stringify(channel)}, ${JSON.stringify(payload)}); return true; })()`);
      } catch (e) {
        injectError ??= e.message;
      }
    };
    const inject = async () => {
      await sendEvent('agent:status', demo.events.agent);
      await sendEvent('session:state', demo.events.session);
      await sendEvent('mcp:status', demo.events.mcp);
    };
    // 1600x900 at normal scale: bigger than the Store's 1366x768 minimum, and the text stays readable.
    await app.page.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
    await waitRendered(app.page, 90_000, 'vector-search');
    await app.page.evaluate(`document.getElementById('splash')?.remove()`);
    const click = (label) =>
      app.page.evaluate(`(() => {
        const want = ${JSON.stringify(label)};
        const els = [...document.querySelectorAll('button,[role=button],[role=tab],[role=menuitem],a,div,span')].filter((e) => (e.innerText || '').trim() === want && e.offsetParent !== null);
        const el = els.sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length)[0];
        if (el) el.click();
        return !!el;
      })()`);
    const clickId = (id) => app.page.evaluate(`(() => { const el = document.querySelector('[data-testid=${id}]'); if (el) el.click(); return !!el; })()`);
    const settle = (ms = 1500) => sleep(ms);
    const view = async (name, fn) => {
      try {
        const ok = await fn();
        await inject();
        await settle(1500);
        await inject(); // a panel that just opened asks the app for its own (empty) status first: the demo goes in after it
        await settle(1200);
        console.log(`      screenshot: ${await shot(app.page, name)}`);
        check(`store shots: ${name}`, ok !== false);
      } catch (e) {
        check(`store shots: ${name}`, false, e.message);
      }
    };
    const type = async (text) => {
      await app.page.send('Input.insertText', { text });
      await app.page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await app.page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    };
    check('store shots: open the demo chat', await click('Add hybrid BM25 + vector reranking'));
    await settle(3000);
    await inject();
    await view('store-1-info', () => clickId('wb-info'));
    // The same panel scrolled down: plan limits, shared memory.
    await view('store-1b-usage', () =>
      app.page.evaluate(`(() => {
        const el = [...document.querySelectorAll('*')].find((e) => e.getBoundingClientRect().left > 1040 && /^plan\\b/i.test((e.innerText || '').trim()) && e.children.length < 4);
        if (el) el.scrollIntoView({ block: 'start' });
        return !!el;
      })()`),
    );
    await view('store-2-files', async () => {
      await clickId('wb-files');
      await settle(1200);
      for (const name of ['src', 'index.js']) {
        await click(name);
        await settle(900);
      }
      return true;
    });
    await view('store-3-git', () => clickId('wb-git'));
    await view('store-4-terminal', async () => {
      await clickId('wb-terminal');
      await settle(3500);
      await app.page.evaluate(`window.dispatchEvent(new Event('resize'))`);
      await settle(1000);
      await type('git status -sb');
      await settle(1500);
      await type('node --test');
      await settle(4000);
    });
    await view('store-5-mcp', () => clickId('wb-mcp'));
    await view('store-6-agents', async () => {
      await clickId('wb-info');
      return click('Claude Code');
    });
    for (const type of ['mousePressed', 'mouseReleased']) await app.page.send('Input.dispatchMouseEvent', { type, x: 760, y: 690, button: 'left', clickCount: 1 });
    await settle(800);
    await view('store-7-settings', async () => {
      await click('Set up your profile');
      await settle(800);
      const ok = await click('Settings');
      await settle(1500);
      await click('Appearance');
      return ok;
    });
    // Without these events the Info and MCP shots come out empty: say so instead of passing quietly.
    check('store shots: demo status reached the window (context, limits, MCP)', !injectError, injectError || '');
    main?.close();
  } catch (e) {
    check('store shots', false, e.message);
  } finally {
    if (app) await quit(app, 'shots');
  }
}

writeFileSync(join(OUT, `${LABEL}-results.json`), JSON.stringify({ label: LABEL, failed, results }, null, 2));
console.log(`\n${LABEL}: ${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
