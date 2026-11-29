/**
 * The app_* tools on REAL apps in the background, through the real Olympus Helper (it must have the Accessibility
 * permission). Own SwiftUI and Electron apps plus Apple's Calculator, Dictionary and Font Book, all invisible or hidden.
 * A separate recorder notes every change of the front app each 5 ms: an app under test there without the user's doing is a
 * steal. Apps that were already running are left alone. ONLY=<regex> runs some tests; ROUNDS=<n> repeats them.
 */
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const APP = dirname(dirname(fileURLToPath(import.meta.url)));
if (process.platform !== 'darwin') {
  console.error('NOT RUN: macOS only.');
  process.exit(2);
}
const TMP = mkdtempSync('/tmp/oly-cue2e-');
const UD = join(TMP, 'ud');
mkdirSync(UD);
delete process.env.OLYMPUS_HOME;
delete process.env.OLYMPUS_HELPER_TEST_SOCKET;
process.env.AGENTDESK_SHARED_ROOT = join(TMP, 'shared');
writeFileSync(join(UD, 'settings.json'), JSON.stringify({ sharedRoot: join(TMP, 'shared'), designVersion: 2, computerApps: { enabled: true, mode: 'all', allow: [] } }));
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'electron') return { url: 'mock:electron', shortCircuit: true };
    if (spec.startsWith('@shared/')) spec = pathToFileURL(`${APP}/src/shared/${spec.slice(8)}.ts`).href;
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith('.') || spec.startsWith('file:')) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
  load(url, ctx, next) {
    if (url !== 'mock:electron') return next(url, ctx);
    return { format: 'module', shortCircuit: true, source: `export const app = { getPath: () => ${JSON.stringify(UD)}, getVersion: () => '0', isPackaged: false, on() {} }; export const safeStorage = { isEncryptionAvailable: () => false }; export const shell = {};` };
  },
});
const T = await import(`${APP}/src/main/computerTools.ts`);
const H = await import(`${APP}/src/main/computerHelper.ts`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ctx = { ask: async () => true, closed: () => false };
const VERBOSE = process.env.VERBOSE === '1';
const opened = new Set();
const call = async (name, args = {}) => {
  const t = Date.now();
  const out = await T.handleComputerTool(name, args, false, 'e2e', ctx).catch((e) => {
    if (VERBOSE) console.log(`── ${name} ${JSON.stringify(args)} ERROR ${e.message}`);
    throw e;
  });
  if (name === 'app_open') opened.add(Number(/pid (\d+)/.exec(out)?.[1] ?? -1));
  if (/quit\.$/.test(out)) opened.clear();
  if (VERBOSE) console.log(`── ${name} ${JSON.stringify(args)} (${Date.now() - t} ms, ${Math.round(out.length / 4)} tok)\n${out}`);
  return out;
};

const state = await H.helperState().catch((e) => ({ error: e.message }));
if (state.error || state.locked || !state.trusted) {
  console.error(`NOT RUN: ${state.error ?? (state.locked ? 'the screen is locked' : 'Olympus Helper has no Accessibility permission')}`);
  rmSync(TMP, { recursive: true, force: true });
  process.exit(2);
}

// ── Apps under test ──
const swift = (src, out) => execFileSync('swiftc', ['-swift-version', '5', '-suppress-warnings', '-O', '-o', out, join(APP, 'tests/fixtures', src)]);
const bundle = join(TMP, 'Olympus Target.app');
mkdirSync(join(bundle, 'Contents/MacOS'), { recursive: true });
swift('computerTarget.swift', join(bundle, 'Contents/MacOS/target'));
writeFileSync(join(bundle, 'Contents/Info.plist'), '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.olympustest.target</string><key>CFBundleName</key><string>Olympus Target</string><key>CFBundleExecutable</key><string>target</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>');
execFileSync('codesign', ['--force', '--sign', '-', bundle], { stdio: 'ignore' });
swift('frontSampler.swift', join(TMP, 'sampler'));
const electronEnv = { ...process.env };
delete electronEnv.ELECTRON_RUN_AS_NODE;
const electron = spawn(join(APP, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'), [join(APP, 'tests/fixtures/computerElectron.cjs'), `--user-data-dir=${join(TMP, 'eud')}`], { env: electronEnv, stdio: 'ignore' });
execFileSync('open', ['-g', '-n', bundle]);
const targetPid = () => Number(execFileSync('sh', ['-c', `pgrep -f '${bundle}/Contents/MacOS/target' | head -1`]).toString());
for (let i = 0; i < 40 && !targetPid(); i++) await sleep(150);
const TARGET = String(targetPid());
const ELECTRON = String(electron.pid);
const isRunning = (name) => { try { execFileSync('pgrep', ['-x', name]); return true; } catch { return false; } };
const APPLE = ['Calculator', 'Dictionary', 'Font Book'];
const usersOwn = new Set(APPLE.filter(isRunning));
const recorder = spawn(join(TMP, 'sampler'), [TARGET, ELECTRON, ...APPLE.filter((a) => !usersOwn.has(a))], { stdio: ['ignore', 'pipe', 'ignore'] });
const fronts = [];
const visible = [];
let samples = 0;
const t0 = Date.now();
let buf = '';
recorder.stdout.on('data', (d) => {
  buf += d;
  for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
    const o = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (o.samples) samples = o.samples;
    else if (o.seen !== undefined) visible.push(o);
    else fronts.push(o);
  }
});
await sleep(1200);

const ref = (out, re) => {
  const line = out.split('\n').find((l) => re.test(l));
  assert.ok(line, `no line like ${re} in:\n${out}`);
  return Number(/\[(\d+)\]/.exec(line)[1]);
};
const read = (app, more = {}) => call('app_read', { app, ...more });
const act = (app, action, more = {}) => call('app_act', { app, action, ...more });
/** Reads until it says so: apps in the background can redraw late. */
async function until(app, re, ms = 6000) {
  const end = Date.now() + ms;
  for (;;) {
    const out = await read(app);
    if (re.test(out)) return out;
    if (Date.now() > end) assert.fail(`never said ${re}:\n${out}`);
    await sleep(250);
  }
}
let pass = 0, fail = 0;
const failed = [];
async function test(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY, 'i').test(name)) return;
  const t = Date.now();
  try {
    await fn();
    console.log(`  PASS  ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
    pass++;
  } catch (e) {
    console.error(`  FAIL  ${name}\n    ${e.stack || e}`);
    fail++;
    failed.push(name);
  }
}

try {
  for (let round = 1; round <= Number(process.env.ROUNDS ?? 1); round++) {
    if (round > 1) console.log(`round ${round}`);
    // ── SwiftUI ──
    await test('SwiftUI: read shows controls, hides the password, says what is disabled', async () => {
      const out = await read(TARGET);
      for (const re of [/button "Add one"/, /text field "Your name"/, /password field "Secret" = "\(hidden\)"/, /button "Not now".*\(disabled\)/, /slider/, /popup/]) assert.match(out, re);
      assert.ok(!out.includes('hunter2'));
    });
    await test('SwiftUI: press and what changed', async () => {
      const out = await read(TARGET);
      const n = Number(/Count (\d+)/.exec(out)[1]);
      assert.match(await act(TARGET, 'press', { ref: ref(out, /button "Add one"/) }), new RegExp(`Count ${n + 1}`));
    });
    await test('SwiftUI: type, replace, append, emoji', async () => {
      const r = ref(await read(TARGET), /text field "Your name"/);
      assert.match(await act(TARGET, 'type', { ref: r, text: 'Ann' }), /Typed in/);
      await until(TARGET, /"Hello Ann"/);
      await act(TARGET, 'type', { ref: r, text: 'नमस्ते 😀 "q" — x' });
      await until(TARGET, /Hello नमस्ते 😀/);
      await act(TARGET, 'append', { ref: r, text: ' Lee' });
      await until(TARGET, /x Lee"/);
      await act(TARGET, 'type', { ref: r, text: '' });
      await until(TARGET, /"Hello"|"Hello "/);
    });
    await test('SwiftUI: several lines in a text area', async () => {
      const r = ref(await read(TARGET), /text area "Notes"/);
      await act(TARGET, 'type', { ref: r, text: 'one\ntwo\nthree' });
      await until(TARGET, /Notes have 13 characters/);
      const long = 'The quick brown fox jumps over the lazy dog. '.repeat(30);
      await act(TARGET, 'type', { ref: r, text: long });
      await until(TARGET, new RegExp(`Notes have ${long.length.toLocaleString('en-US')} characters`));
    });
    await test('SwiftUI: a password field is refused', async () => {
      const r = ref(await read(TARGET), /password field/);
      await assert.rejects(act(TARGET, 'type', { ref: r, text: 'x' }), /password field/);
    });
    await test('SwiftUI: switch, slider, stepper', async () => {
      let out = await read(TARGET);
      await act(TARGET, 'set', { ref: ref(out, /(checkbox|switch) "Loud"/), text: 'on' });
      assert.match(await act(TARGET, 'set', { ref: ref(out, /(checkbox|switch) "Loud"/), text: 'on' }), /already on/);
      await act(TARGET, 'set', { ref: ref(out, /(checkbox|switch) "Loud"/), text: 'off' });
      await act(TARGET, 'set', { ref: ref(out, /slider/), text: '70' });
      await until(TARGET, /"Size (6[5-9]|7[0-5])"/);
      out = await read(TARGET);
      const steps = Number(/Steps (\d+)/.exec(out)[1]);
      await act(TARGET, 'perform', { ref: ref(out, /stepper/), text: 'AXIncrement' });
      await until(TARGET, new RegExp(`Steps ${steps + 1}`));
      await act(TARGET, 'perform', { ref: ref(await read(TARGET), /stepper/), text: 'AXDecrement' });
    });
    await test('SwiftUI: popup and segmented choice', async () => {
      let out = await read(TARGET);
      const want = /Fruit is Banana/.test(out) ? 'Cherry' : 'Banana';
      await act(TARGET, 'select', { ref: ref(out, /popup/), text: want });
      await until(TARGET, new RegExp(`Fruit is ${want}`));
      out = await read(TARGET);
      const tab = /Tab is One/.test(out) ? 'Two' : 'One';
      await act(TARGET, 'press', { ref: ref(out, new RegExp(`(radio|button) "${tab}"`)) });
      await until(TARGET, new RegExp(`Tab is ${tab}`));
    });
    await test('SwiftUI: a menu button and a context menu are chosen from, a press that would leave one open is refused', async () => {
      let out = await read(TARGET);
      const r = ref(out, /"Actions"/);
      await assert.rejects(act(TARGET, 'press', { ref: r }), /would stay open/);
      await act(TARGET, 'select', { ref: r, text: 'Archive' });
      await until(TARGET, /saved archived/);
      await assert.rejects(act(TARGET, 'select', { ref: r, text: 'Nope' }), /Options: Archive, Share/);
      await act(TARGET, 'type', { ref: ref(out, /text field "Your name"/), text: 'Ann' });
      out = await until(TARGET, /"Hello Ann"/);
      await act(TARGET, 'select', { ref: ref(out, /"Hello Ann"/), text: 'Clear name' });
      out = await until(TARGET, /"Hello"|"Hello "/);
      assert.ok(!/open menu|menu item/.test(out), `no menu is left open:\n${out}`);
    });
    await test('SwiftUI: a row is selected, the list scrolls, find reaches rows out of view', async () => {
      const found = await read(TARGET, { find: 'Row 7' });
      await act(TARGET, 'select', { ref: ref(found, /"Row 7"|row "Row 7"/) });
      await until(TARGET, /Picked 7/);
    });
    await test('SwiftUI: the alert is seen and answered', async () => {
      const out = await read(TARGET);
      const said = await act(TARGET, 'press', { ref: ref(out, /button "Delete all"/) });
      const alert = /Delete everything\?/.test(said) ? await read(TARGET) : await until(TARGET, /Delete everything\?/);
      await act(TARGET, 'press', { ref: ref(alert, /button "Keep"/) });
      await until(TARGET, /Answer kept/);
    });
    await test('SwiftUI: menu path and shortcut work in the background', async () => {
      await act(TARGET, 'menu', { text: 'File > Save' });
      await until(TARGET, /saved by menu/);
      await act(TARGET, 'key', { text: 'Cmd+Shift+S' });
      await until(TARGET, /saved as/);
      const menus = await read(TARGET, { menu: true });
      assert.ok(/File: Save ⌘S · Save As… ⇧⌘S/.test(menus) && !/Shut Down|Recent/.test(menus), menus);
    });
    await test('SwiftUI: disclosure opens and closes', async () => {
      const out = await read(TARGET);
      const r = ref(out, /"More"|disclosure/);
      if (/Inside more/.test(out)) await act(TARGET, 'collapse', { ref: r });
      await act(TARGET, 'expand', { ref: r });
      await until(TARGET, /Inside more/);
      await act(TARGET, 'collapse', { ref: ref(await read(TARGET), /"More"|disclosure/) });
      assert.ok(!/Inside more/.test(await read(TARGET)));
    });
    // ── Electron ──
    await test('Electron: read, press, type, Return, checkbox, text area', async () => {
      let out = await until(ELECTRON, /button "Add one"/, 15_000);
      assert.ok(!out.includes('hunter2'));
      const n = Number(/Clicked (\d+)/.exec(out)[1]);
      await act(ELECTRON, 'press', { ref: ref(out, /button "Add one"/) });
      await until(ELECTRON, new RegExp(`Clicked ${n + 1}`), 15_000);
      out = await read(ELECTRON);
      await act(ELECTRON, 'type', { ref: ref(out, /text field "Your name"/), text: 'Zoë' });
      await until(ELECTRON, /Hello Zoë/, 15_000);
      await act(ELECTRON, 'type', { ref: ref(await read(ELECTRON), /text field "Your name"/), text: 'Max\n' });
      await until(ELECTRON, /Sent Max/, 15_000);
      out = await read(ELECTRON);
      const agree = !/Agree true/.test(out);
      await act(ELECTRON, 'set', { ref: ref(out, /checkbox "Agree"/), text: agree ? 'on' : 'off' });
      await until(ELECTRON, new RegExp(`Agree ${agree}`), 15_000);
      await act(ELECTRON, 'type', { ref: ref(await read(ELECTRON), /text area "Notes"/), text: 'a\nb' });
      await until(ELECTRON, /Length 3/, 15_000);
      await act(ELECTRON, 'press', { ref: ref(await read(ELECTRON), /"Plain box"/) });
      await until(ELECTRON, /Box clicked/, 15_000);
    });
    await test('Electron: a <select>', async () => {
      const out = await until(ELECTRON, /Fruit (Apple|Banana|Cherry)/, 15_000);
      const want = /Fruit Banana/.test(out) ? 'Cherry' : 'Banana';
      await act(ELECTRON, 'select', { ref: ref(out, /(popup|combo box|menu button) "Fruit"/), text: want });
      await until(ELECTRON, new RegExp(`Fruit ${want}`), 15_000);
    });
    await test('Electron: rich text (contenteditable)', async () => {
      const out = await until(ELECTRON, /"Rich"/, 15_000);
      await act(ELECTRON, 'type', { ref: ref(out, /text (area|field) "Rich"/), text: 'Hello' });
      await until(ELECTRON, /Rich 5/, 15_000);
    });
    await test('no key reaches a password field that has the cursor (SwiftUI, Electron)', async () => {
      for (const app of [TARGET, ELECTRON]) {
        const out = await until(app, /password field/, 15_000);
        const r = ref(out, /password field "Secret"/);
        await H.callHelper('set', { pid: Number(app), h: r, name: 'AXFocused', value: true });
        await sleep(400);
        const now = await read(app);
        const has = /password field "Secret".*focused/.test(now);
        if (!has) console.log(`    (${app === TARGET ? 'SwiftUI' : 'Electron'}: it does not take the cursor)`);
        else await assert.rejects(act(app, 'key', { text: 'h' }), /password field/);
        await assert.rejects(act(app, 'key', { ref: r, text: 'h' }), /password field/);
        await act(app, 'type', { ref: ref(now, /text field "Your name"/), text: 'Ann' }); // elsewhere is fine again
      }
    });
    // ── Apple's apps, opened by the tool itself ──
    await test('Calculator: open hidden, 12 × 15 = 180, quit', async () => {
      if (usersOwn.has('Calculator')) return console.log('    (the user has it open: skipped)');
      await call('app_open', { app: 'Calculator' });
      let out = await until('Calculator', /button "(All Clear|Clear|AC)"|button "7"/);
      for (const k of [/button "(All Clear|Clear)"/, /button "1"/, /button "2"/, /button "Multiply"/, /button "1"/, /button "5"/, /button "Equals"/]) {
        out = await read('Calculator');
        await act('Calculator', 'press', { ref: ref(out, k) });
      }
      await until('Calculator', /180/);
      assert.match(await act('Calculator', 'quit'), /quit/);
    });
    await test('Dictionary: open hidden, look a word up, quit', async () => {
      if (usersOwn.has('Dictionary')) return console.log('    (the user has it open: skipped)');
      await call('app_open', { app: 'Dictionary' });
      const out = await until('Dictionary', /(search|text) field/);
      const word = ['garden', 'bridge', 'candle', 'winter', 'harbour'][(round - 1) % 5];
      await act('Dictionary', 'type', { ref: ref(out, /(search|text) field/), text: `${word}\n` });
      await until('Dictionary', new RegExp(`^(?!.*(search|text) field).*${word}`, 'im'), 9000);
      assert.match(await act('Dictionary', 'quit'), /Dictionary quit\./);
      assert.ok(!isRunning('Dictionary'));
    });
    await test('Font Book: open hidden, search, quit', async () => {
      if (usersOwn.has('Font Book')) return console.log('    (the user has it open: skipped)');
      await call('app_open', { app: 'Font Book' });
      const out = await until('Font Book', /(search|text) field/, 12_000);
      await act('Font Book', 'type', { ref: ref(out, /(search|text) field/), text: 'Menlo\n' });
      await until('Font Book', /^(?!.*(search|text) field).*Menlo/im, 9000);
      assert.match(await act('Font Book', 'quit'), /Font Book quit\./);
      assert.ok(!isRunning('Font Book'));
    });
  }
  // Last: these make the app jump on purpose.
  const before = fronts.length;
  const steals = () => fronts.slice(0, before).filter((f) => String(f.pid) === TARGET || String(f.pid) === ELECTRON || /calculator|dictionary|fontbook/i.test(f.name));
  console.log(`\nfront app looked at ${samples} times; the apps under test were in front ${steals().length} times${steals().length ? `: ${JSON.stringify(steals())}` : ''}`);
  await test('no app under test came to the front', () => {
    assert.ok(samples > 400 && fronts.length > 0, 'the recorder ran');
    assert.deepEqual(steals(), []);
  });
  // A dropdown of a native app has to open to be chosen in (macOS draws its menu above everything, for a moment). Nothing else may show.
  // The window server writes down who takes the keyboard (an open menu does), and where each key press goes (not which key).
  const since = new Date(t0).toTimeString().slice(0, 8);
  const day = new Date(t0).toLocaleDateString('sv');
  const log = execFileSync('/usr/bin/log', ['show', '--start', `${day} ${since}`, '--style', 'compact', '--info', '--debug', '--predicate', 'subsystem BEGINSWITH "com.apple.SkyLight" AND (eventMessage CONTAINS "Setting keyThief" OR eventMessage CONTAINS "destinations for kCGSEventKeyDown")'], { maxBuffer: 1 << 28 }).toString().split('\n');
  const at = (l) => Date.parse(`${l.slice(0, 10)}T${l.slice(11, 23)}`);
  const thefts = [];
  for (const l of log) {
    if (/\[StealKeyFocus/.test(l)) thefts.push({ from: at(l) });
    else if (/\[ReleaseKeyFocus/.test(l) && thefts.length && !thefts.at(-1).ms) thefts.at(-1).ms = at(l) - thefts.at(-1).from;
  }
  const keys = log.filter((l) => /destinations for kCGSEventKeyDown/.test(l));
  const lost = keys.filter((l) => new RegExp(`pid: (${TARGET}|${ELECTRON})\\b`).test(l));
  console.log(`keyboard taken ${thefts.length} times by any process (menus open: ${thefts.map((x) => x.ms).join(', ')} ms); the user pressed ${keys.length} keys, ${lost.length} went to the apps under test`);
  await test('no key of the user went to an app under test', () => assert.equal(lost.length, 0));
  const menus = visible.filter((v) => v.layer === 101 && String(v.pid) === TARGET);
  console.log(`menus of the SwiftUI dropdown seen on the screen: ${menus.length}`);
  await test('nothing else of theirs appeared on the screen', () => assert.deepEqual(visible.filter((v) => !menus.includes(v)), []));
  if (process.env.JUMP === '1') {
    await test('an app that jumps to the front is put back and reported', async () => {
      // Only while the user is away from keyboard and mouse: it takes the front for a moment.
      for (let i = 0; i < 300 && (await H.callHelper('front')).idle.any < 20; i++) await sleep(2000);
      const f = await H.callHelper('front');
      if (f.idle.any < 20) return console.log('    (the user never paused: not run)');
      const was = f.pid;
      const out = await act(TARGET, 'press', { ref: ref(await read(TARGET), /button "Jump"/) });
      await sleep(600);
      const jumped = fronts.slice(before).find((f) => String(f.pid) === TARGET);
      if (!jumped) return console.log('    (macOS did not let it jump: nothing to put back)');
      const back = fronts.slice(before).find((f) => f.at > jumped.at && f.pid === was);
      assert.match(out, /came to the front by itself/);
      assert.ok(back, 'the user’s app is back in front');
      console.log(`    in front for ${back.at - jumped.at} ms`);
    });
  }
} finally {
  recorder.kill('SIGKILL');
  electron.kill('SIGKILL');
  try { execFileSync('pkill', ['-9', '-f', `${bundle}/Contents/MacOS/target`]); } catch { /* gone */ }
  // Only what this test opened itself (the user can have opened one meanwhile).
  for (const pid of opened) try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
  H.stopHelper();
  await sleep(500);
  if (existsSync(TMP)) rmSync(TMP, { recursive: true, force: true });
}
console.log(`\nComputer use: ${pass}/${pass + fail} passed.${failed.length ? ` Failed: ${failed.join('; ')}` : ''}`);
process.exit(fail ? 1 : 0);
