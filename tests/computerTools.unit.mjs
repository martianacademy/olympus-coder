// Unit tests for src/main/computerTools.ts + computerHelper.ts against a fake helper on a socket: approvals, refs, locked
// screen, what goes to which app, and an app that comes to the front by itself. No real app is touched.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const APP = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = mkdtempSync('/tmp/oly-cu-'); // short: socket paths are at most 103 bytes
const UD = join(TMP, 'ud');
mkdirSync(UD);
process.env.AGENTDESK_SHARED_ROOT = join(TMP, 'shared');
delete process.env.OLYMPUS_HOME;
process.env.OLYMPUS_HELPER_TEST_SOCKET = join(TMP, 's');
writeFileSync(join(UD, 'settings.json'), JSON.stringify({ sharedRoot: join(TMP, 'shared'), designVersion: 2 }));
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

// ── The fake helper: one app "Demo" (pid 500) with a window, plus Olympus and a hidden helper process ──

const IDLE = { any: 60, click: 60, key: 60, modifier: 60, gesture: 60, wheel: 60 };
const W = { trusted: true, locked: false, front: 900, idle: { ...IDLE }, log: [], sockets: new Set(), bases: [], apps: [], focusOk: true, takesKeys: true, takesValue: false, launched: [] };
let el; // number → { a: attributes, kids: [], actions: [], on: {action: fn} }
function reset() {
  Object.assign(W, { trusted: true, locked: false, front: 900, idle: { ...IDLE }, log: [], focusOk: true, takesKeys: true, takesValue: false, launched: [], cursor: 14, keyAt: 0, frontWorks: true, gate: null });
  W.apps = [
    { pid: 500, bundle: 'com.demo', name: 'Demo', path: '/Applications/Demo.app', policy: 0, active: false, hidden: true, ready: true },
    { pid: process.pid, bundle: 'com.github.Electron', name: 'Electron', path: '', policy: 0, active: false, hidden: false, ready: true },
    { pid: 901, bundle: 'com.olympuscoder.app', name: 'Olympus Coder', path: '', policy: 0, active: false, hidden: false, ready: true },
    { pid: 900, bundle: 'com.user', name: 'User App', path: '', policy: 0, active: true, hidden: false, ready: true },
  ];
  el = {
    10: { a: { AXRole: 'AXApplication' }, kids: [11, 30] },
    11: { a: { AXRole: 'AXWindow', AXTitle: 'Demo' }, kids: [12, 13, 14, 15, 16, 17, 18, 20, 24] },
    12: { a: { AXRole: 'AXButton', AXTitle: 'Add' }, kids: [], actions: ['AXPress'], on: { AXPress: () => (el[13].a.AXValue = `Count ${++n}`) } },
    13: { a: { AXRole: 'AXStaticText', AXValue: 'Count 0' }, kids: [] },
    14: { a: { AXRole: 'AXTextField', AXDescription: 'Name', AXValue: 'old' }, kids: [] },
    15: { a: { AXRole: 'AXTextField', AXSubrole: 'AXSecureTextField', AXDescription: 'Secret', AXValue: 'hunter2' }, kids: [] },
    16: { a: { AXRole: 'AXButton', AXTitle: 'Off', AXEnabled: false }, kids: [], actions: ['AXPress'] },
    17: { a: { AXRole: 'AXTextArea', AXDescription: 'Notes', AXValue: 'x'.repeat(5000) }, kids: [] },
    18: { a: { AXRole: 'AXList' }, kids: [] },
    30: { a: { AXRole: 'AXMenuBar' }, kids: [31, 34] },
    31: { a: { AXRole: 'AXMenuBarItem', AXTitle: 'Apple' }, kids: [32] },
    32: { a: { AXRole: 'AXMenu' }, kids: [33] },
    33: { a: { AXRole: 'AXMenuItem', AXTitle: 'Shut Down…', AXMenuItemCmdChar: 'K', AXMenuItemCmdModifiers: 0 }, kids: [], on: { AXPress: () => W.log.push('SHUTDOWN') } },
    34: { a: { AXRole: 'AXMenuBarItem', AXTitle: 'File' }, kids: [35] },
    35: { a: { AXRole: 'AXMenu' }, kids: [36, 37, 38, 39] },
    36: { a: { AXRole: 'AXMenuItem', AXTitle: 'Save As…', AXMenuItemCmdChar: 'S', AXMenuItemCmdModifiers: 1 }, kids: [], on: { AXPress: () => W.log.push('SAVE AS') } },
    37: { a: { AXRole: 'AXMenuItem', AXTitle: 'Print', AXEnabled: false }, kids: [] },
    38: { a: { AXRole: 'AXMenuItem', AXTitle: 'Quit Demo', AXMenuItemCmdChar: 'Q', AXMenuItemCmdModifiers: 0 }, kids: [], on: { AXPress: () => W.log.push('MENU QUIT') } },
    39: { a: { AXRole: 'AXMenuItem', AXTitle: 'Paste', AXMenuItemCmdChar: 'V', AXMenuItemCmdModifiers: 0 }, kids: [], on: { AXPress: () => W.log.push('PASTE') } },
    20: { a: { AXRole: 'AXPopUpButton', AXDescription: 'Sex', AXValue: 'None' }, kids: [], actions: ['AXPress'], on: { AXPress: () => { el[20].kids = [21]; W.log.push('MENU OPEN'); } } },
    21: { a: { AXRole: 'AXMenu' }, kids: [22, 23], on: { AXCancel: () => { el[20].kids = []; W.log.push('MENU CLOSED'); } } },
    22: { a: { AXRole: 'AXMenuItem', AXTitle: 'Female' }, kids: [], on: { AXPress: () => { el[20].a.AXValue = 'Female'; el[20].kids = []; } } },
    23: { a: { AXRole: 'AXMenuItem', AXTitle: 'Other' }, kids: [], on: { AXPress: () => { el[20].a.AXValue = 'Other'; el[20].kids = []; } } },
    24: { a: { AXRole: 'AXRow', AXTitle: 'Invoice old' }, kids: [25] },
    25: { a: { AXRole: 'AXButton', AXTitle: 'Delete' }, kids: [], on: { AXPress: () => W.log.push('DELETED') } },
  };
  for (let i = 0; i < 300; i++) {
    el[100 + i] = { a: { AXRole: 'AXStaticText', AXValue: `Line ${i}` }, kids: [] };
    el[18].kids.push(100 + i);
  }
}
let n = 0;
const enc = (k, v) => (k === 'AXChildren' ? v.map((h) => ({ h })) : v ?? null);
const attr = (h, k) => (k === 'AXChildren' ? enc(k, el[h].kids) : k === 'AXWindows' ? [{ h: 11 }, { h: 10 }] : k === 'AXFocusedWindow' ? { h: 10 } : k === 'AXMenuBar' ? { h: 30 } : k === 'AXFocusedUIElement' ? { h: W.cursor } : k === 'AXNumberOfCharacters' ? String(el[h].a.AXValue ?? '').length : k === 'AXParent' ? { h: Number(Object.keys(el).find((p) => el[p].kids.includes(h)) ?? 11) } : k === 'AXWindow' ? { h: 11 } : (el[h].a[k] ?? null));
const ops = {
  hello: (q) => (W.bases.push(q.base), { protocol: 1, pid: 1, trusted: W.trusted }),
  trusted: () => ({ trusted: W.trusted, locked: W.locked }),
  apps: () => ({ apps: W.apps }),
  app: (q) => ({ h: q.pid === 500 ? 10 : 9000 + q.pid }),
  front: () => ({ pid: W.front, name: '', idle: W.keyAt ? { ...W.idle, key: (Date.now() - W.keyAt) / 1000 } : W.idle, locked: W.locked }),
  windows: () => ({ windows: [{ id: 1, layer: 0, onscreen: true, bounds: [0, 0, 400, 400] }] }),
  byNumber: () => ({ hs: [] }),
  watch: (q) => (W.log.push(`watch ${q.pids}`), { ok: true }),
  get: (q) => (el[q.h] ? { r: 0, values: q.names.map((k) => attr(q.h, k)) } : { r: -25202, values: [] }),
  names: (q) => ({ r: 0, attributes: [], actions: el[q.h]?.actions ?? [], params: [] }),
  set: (q) => {
    W.log.push(`set ${q.h} ${q.name} ${JSON.stringify(q.value)}`);
    if (q.name === 'AXManualAccessibility') return { r: -25205 };
    if (q.name === 'AXFrontmost') return { r: W.frontWorks ? 0 : -25202 };
    if (q.name === 'AXFocused') { if (W.focusOk) W.cursor = q.h; return { r: 0 }; }
    if (q.name === 'AXSelectedTextRange') { W.range = q.value.range; return { r: 0 }; }
    if (q.name === 'AXValue' && W.takesValue) { el[q.h].a.AXValue = q.value; return { r: 0 }; }
    return { r: -25205 };
  },
  do: async (q) => {
    if (W.gate) await W.gate;
    W.log.push(`do ${q.h} ${q.action}`);
    if (!el[q.h]) return { r: -25202 };
    const fn = el[q.h].on?.[q.action];
    if (!fn) return { r: el[q.h].actions?.includes(q.action) ? 0 : -25206 };
    fn();
    return { r: 0 };
  },
  keys: (q) => {
    W.log.push(`keys ${q.pid} ${JSON.stringify(q.events)}`);
    W.keysAt = W.cursor;
    if (q.events.some((e) => e.code === 48)) W.cursor = 15; // Tab: the next field is the password
    if (W.autocorrect) { el[14].a.AXValue = 'the'; return { ok: true }; }
    if (W.takesKeys) { const s = q.events.map((e) => (e.text === '\r' ? '' : e.text ?? '')).join(''); const v = el[14].a.AXValue; const [at, len] = W.range ?? [v.length, 0]; el[14].a.AXValue = v.slice(0, at) + s + v.slice(at + len); W.range = undefined; }
    return { ok: true };
  },
  walk: (q) => {
    const nodes = [];
    const visit = (h, parent, depth) => { if (!el[h]) return; const at = nodes.length; nodes.push([h, parent, depth, q.names.map((k) => attr(h, k))]); for (const c of el[h].kids) visit(c, at, depth + 1); };
    for (const r of q.roots) visit(r, -1, 0);
    return { nodes, cut: '', ms: 1 };
  },
  bundleAt: (q) => ({ bundle: q.path.includes('Calculator') ? 'com.apple.calculator' : '' }),
  locate: () => ({ path: '' }),
  launch: (q) => { W.launched.push(q); W.apps.push({ pid: 600, bundle: 'com.apple.calculator', name: 'Calculator', path: q.path, policy: 0, active: false, hidden: true, ready: true }); return { app: W.apps.at(-1) }; },
  quitApp: (q) => { W.log.push(`quit ${q.pid}`); W.apps = W.apps.filter((a) => a.pid !== q.pid); return { ok: true }; },
  hide: (q) => (W.log.push(`hide ${q.pid}`), { ok: true }),
};
const server = createServer((c) => {
  W.sockets.add(c);
  let b = '';
  c.on('data', (d) => {
    b += d;
    for (let i = b.indexOf('\n'); i >= 0; i = b.indexOf('\n')) {
      const q = JSON.parse(b.slice(0, i));
      b = b.slice(i + 1);
      Promise.resolve(ops[q.op] ? ops[q.op](q) : { error: `no op ${q.op}` }).then((r) => c.write(`${JSON.stringify({ id: q.id, ...r })}\n`));
    }
  });
  c.on('close', () => W.sockets.delete(c));
  c.on('error', () => {});
});
await new Promise((r) => server.listen(process.env.OLYMPUS_HELPER_TEST_SOCKET, r));
const push = (o) => { for (const c of W.sockets) c.write(`${JSON.stringify(o)}\n`); };

const S = await import(`${APP}/src/main/store.ts`);
const T = await import(`${APP}/src/main/computerTools.ts`);
const H = await import(`${APP}/src/main/computerHelper.ts`);
const { cleanComputerApps } = await import(`${APP}/src/shared/computerApps.ts`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let asked = [];
let answer = true;
const ctx = { ask: async (r) => (asked.push(r), answer), closed: () => false };
const settings = (p) => S.updateSettings({ computerApps: { enabled: true, mode: 'all', allow: [], ...p } });
const call = (name, args = {}, session = 's', readOnly = false) => T.handleComputerTool(name, args, readOnly, session, ctx);

let pass = 0, fail = 0;
async function test(name, fn) {
  reset();
  asked = [];
  answer = true;
  n = 0;
  settings({});
  try { await fn(); console.log(`  PASS  ${name}`); pass++; } catch (e) { console.error(`  FAIL  ${name}\n    ${e.stack || e}`); fail++; }
}

await test('off by default: no tools and every call says how to turn it on', async () => {
  S.updateSettings({ computerApps: undefined });
  assert.deepEqual(T.computerToolDefs(), []);
  await assert.rejects(call('app_list'), /Settings → Connectors → Mac apps/);
  assert.equal(await call('browser_tabs'), undefined, 'not its tool');
});
await test('on: 4 tools; a second opinion may only look', async () => {
  assert.deepEqual(T.computerToolDefs().map((t) => t.name), ['app_list', 'app_open', 'app_read', 'app_act']);
  assert.deepEqual(T.computerToolDefs(true).map((t) => t.name), ['app_list', 'app_read']);
  await assert.rejects(call('app_act', { app: 'Demo', action: 'press', ref: 12 }, 's', true), /read-only/);
});
await test('settings are cleaned', () => {
  assert.deepEqual(cleanComputerApps({ enabled: 'yes', mode: 'x', allow: [{ id: ' a ', name: 'A' }, { id: 'a' }, { id: 3 }, null] }), { enabled: false, mode: 'ask', allow: [{ id: 'a', name: 'A' }] });
});
await test('a locked screen and a missing permission are said as such', async () => {
  W.locked = true;
  await assert.rejects(call('app_read', { app: 'Demo' }), /screen is locked/);
  W.locked = false;
  W.trusted = false;
  await assert.rejects(call('app_read', { app: 'Demo' }), /Accessibility permission/);
});
await test('mode ask: one card per app and chat; No stops; the allow list does not ask', async () => {
  settings({ mode: 'ask' });
  answer = false;
  await assert.rejects(call('app_read', { app: 'Demo' }, 'a1'), /did not allow Demo/);
  answer = true;
  await call('app_read', { app: 'Demo' }, 'a1');
  await call('app_act', { app: 'Demo', action: 'press', ref: 12 }, 'a1');
  assert.equal(asked.length, 2, 'one No, one Yes');
  assert.match(asked[1].title, /Let the agent use Demo\?/);
  await call('app_read', { app: 'Demo' }, 'a2');
  assert.equal(asked.length, 3, 'another chat asks again');
  settings({ mode: 'ask', allow: [{ id: 'com.demo', name: 'Demo' }] });
  await call('app_read', { app: 'Demo' }, 'a3');
  assert.equal(asked.length, 3);
});
await test('Olympus itself is off limits (it could answer its own cards), also by pid', async () => {
  W.apps.push({ ...W.apps[0], pid: 502, bundle: 'com.demos', name: 'Demos', path: '/Applications/Demos.app' });
  await assert.rejects(call('app_read', { app: 'De' }), /not running\. Did you mean Demo, Demos\?/, 'a part of a name acts on nothing');
  for (const app of ['Olympus Coder', '901', String(process.pid), 'com.olympuscoder.app']) await assert.rejects(call('app_read', { app }), /off limits/, app);
  assert.ok(!(await call('app_list')).includes('Olympus Coder'));
});
await test('app names: not running, two with the same name', async () => {
  await assert.rejects(call('app_read', { app: 'Nope' }), /not running/);
  W.apps.push({ ...W.apps[0], pid: 501 });
  await assert.rejects(call('app_read', { app: 'demo' }), /fits 2 running apps.*pid 500.*pid 501/);
});
await test('read: the window only (the app given as its own window is skipped), no password, paging, find, full value', async () => {
  const out = await call('app_read', { app: 'demo' });
  assert.ok(out.includes('[12] button "Add"') && out.includes('untrusted'));
  assert.ok(!out.includes('hunter2') && out.includes('password field "Secret" = "(hidden)"'));
  assert.ok(!/Shut Down|File/.test(out), 'no menu bar in a read');
  assert.ok(out.includes('Line 39') && !out.includes('Line 40"') && out.includes('[18] … 260 more in this list'), 'a long list is cut');
  const list = await call('app_read', { app: 'demo', ref: 18 });
  assert.match(list, /lines 0–200 of 30\d/);
  assert.ok((await call('app_read', { app: 'demo', ref: 18, from: 200 })).includes('Line 299'));
  const found = await call('app_read', { app: 'demo', find: 'line 27' });
  assert.ok(found.includes('Line 270') && found.includes('"Line 27"') && !found.includes('Line 26"'));
  const full = await call('app_read', { app: 'demo', ref: 17 });
  assert.ok(full.includes('of 5000') && full.includes('x'.repeat(5000)));
});
await test('a ref the agent was never shown is refused, even if an earlier action saw it', async () => {
  W.apps[0].pid = 502; // a fresh app
  ops.app = ((o) => (q) => (q.pid === 502 ? { h: 10 } : o(q)))(ops.app);
  await call('app_act', { app: 'demo', action: 'key', text: 'Down' }, 'fresh');
  await assert.rejects(call('app_act', { app: 'demo', action: 'press', ref: 12 }, 'fresh'), /was not read/);
});
await test('the Apple menu is neither shown nor usable', async () => {
  const out = await call('app_read', { app: 'demo', menu: true });
  assert.ok(out.includes('File: Save As… ⇧⌘S · Print (off) · Quit Demo ⌘Q · Paste ⌘V') && !/Shut Down/.test(out), out);
  await assert.rejects(call('app_act', { app: 'demo', action: 'menu', text: 'Apple > Shut Down' }), /"Apple" is not in/);
  await assert.rejects(call('app_act', { app: 'demo', action: 'key', text: 'Cmd+K' }), /the Mac’s own shortcut/);
  await assert.rejects(call('app_act', { app: 'demo', action: 'key', text: 'Cmd+Shift+Q' }), /the Mac’s own shortcut/);
  assert.ok(!W.log.includes('SHUTDOWN') && !W.log.some((l) => l.startsWith('keys')), 'nothing is sent either');
});
await test('press: says what changed; unknown, gone, changed and disabled refs are refused', async () => {
  await assert.rejects(call('app_act', { app: 'demo', action: 'press', ref: 99999 }), /was not read/);
  await call('app_read', { app: 'demo' });
  const out = await call('app_act', { app: 'demo', action: 'press', ref: 12 });
  assert.match(out, /Pressed button "Add"\.\nChanged:\n~ \[13\] "Count 1"/);
  await assert.rejects(call('app_act', { app: 'demo', action: 'press', ref: 16 }), /disabled/);
  // A list that shifted: the same number is another thing now. Nothing is pressed until the agent says it again.
  W.log = [];
  el[12].a.AXTitle = 'Delete';
  await assert.rejects(call('app_act', { app: 'demo', action: 'press', ref: 12 }), /Nothing was done: ref 12 is now button "Delete"; you saw button "Add"/);
  assert.ok(!W.log.some((l) => l.startsWith('do ')));
  assert.match(await call('app_act', { app: 'demo', action: 'press', ref: 12 }), /Pressed button "Delete"/);
  delete el[12];
  el[11].kids = el[11].kids.filter((x) => x !== 12);
  await assert.rejects(call('app_act', { app: 'demo', action: 'press', ref: 12 }), /gone/);
  await assert.rejects(call('app_act', { app: 'demo', action: 'fly' }), /Invalid action/);
});
await test('type replaces, append adds, a password field is refused, keys go to that process only', async () => {
  await call('app_read', { app: 'demo' });
  const out = await call('app_act', { app: 'demo', action: 'type', ref: 14, text: 'Ann\n' });
  assert.equal(el[14].a.AXValue, 'Ann');
  assert.match(out, /Typed in text field "Name"\. Pressed Return\./);
  assert.ok(W.log.filter((l) => l.startsWith('keys')).every((l) => l.startsWith('keys 500 ')));
  await call('app_act', { app: 'demo', action: 'append', ref: 14, text: ' Lee' });
  assert.equal(el[14].a.AXValue, 'Ann Lee');
  for (const action of ['type', 'append', 'set', 'key']) await assert.rejects(call('app_act', { app: 'demo', action, ref: 15, text: 'Return' }), /password field/, action);
  assert.equal(el[15].a.AXValue, 'hunter2');
});
await test('a field that takes nothing is an error; one that changes the text is told', async () => {
  await call('app_read', { app: 'demo' });
  W.takesKeys = false;
  await assert.rejects(call('app_act', { app: 'demo', action: 'type', ref: 14, text: 'Ann' }), /Nothing was typed/);
  W.takesValue = true;
  assert.match(await call('app_act', { app: 'demo', action: 'type', ref: 14, text: 'Bob' }), /value was set directly/);
});
await test('keys wait while the user types in that app', async () => {
  await call('app_read', { app: 'demo' });
  W.front = 500;
  W.idle = { ...IDLE, key: 0.1 };
  setTimeout(() => { W.front = 900; }, 1200);
  const t = Date.now();
  await call('app_act', { app: 'demo', action: 'type', ref: 14, text: 'Ann' });
  assert.ok(Date.now() - t > 1100);
});
await test('shortcuts press their menu item; plain keys go to the process', async () => {
  assert.match(await call('app_act', { app: 'demo', action: 'key', text: 'Cmd+Shift+S' }), /⇧⌘S \(Save As…\)/);
  assert.ok(W.log.includes('SAVE AS') && !W.log.some((l) => l.startsWith('keys')));
  await call('app_act', { app: 'demo', action: 'key', text: 'Down*2' });
  assert.ok(W.log.filter((l) => l.startsWith('keys 500') && l.includes('"code":125')).length === 2);
  assert.match(await call('app_act', { app: 'demo', action: 'menu', text: 'file > save as' }), /Chose file > save as/);
  await assert.rejects(call('app_act', { app: 'demo', action: 'menu', text: 'File > Print' }), /disabled/);
  await assert.rejects(call('app_act', { app: 'demo', action: 'menu', text: 'File > Open' }), /There is: Save As…, Print, Quit Demo, Paste/);
});
await test('an app that comes to the front by itself is put back, once', async () => {
  await call('app_read', { app: 'demo' });
  W.front = 900;
  el[12].on.AXPress = () => { push({ ev: 'front', pid: 500, before: 900, name: 'Demo', watched: true, idle: { ...IDLE, key: 0.05 } }); };
  const out = await call('app_act', { app: 'demo', action: 'press', ref: 12 });
  assert.ok(W.log.includes('set 9900 AXFrontmost true'), 'the user’s app goes back in front');
  assert.ok(W.log.includes('hide 500'), 'it was hidden before');
  assert.match(out, /came to the front by itself; the user’s app was put back/);
  W.log = [];
  const second = await call('app_act', { app: 'demo', action: 'press', ref: 12 });
  assert.ok(!W.log.some((l) => l.includes('AXFrontmost')), 'a second time within 5 s is left alone');
  assert.match(second, /Stop acting in it unless/);
});
await test('when the user switches to the app (click, ⌘, swipe) nothing is put back', async () => {
  await call('app_read', { app: 'demo' });
  for (const k of ['click', 'modifier', 'gesture']) {
    el[12].on.AXPress = () => { push({ ev: 'front', pid: 500, before: 900, name: 'Demo', watched: true, idle: { ...IDLE, [k]: 0.1 } }); };
    const out = await call('app_act', { app: 'demo', action: 'press', ref: 12 });
    assert.ok(!W.log.some((l) => l.includes('AXFrontmost')) && !/front/.test(out), k);
  }
});
await test('open: asks first, starts hidden, and the chat may quit what it opened', async () => {
  settings({ mode: 'ask' });
  answer = false;
  await assert.rejects(call('app_open', { app: 'Calculator' }, 'o1'), /did not allow Calculator/);
  assert.equal(W.launched.length, 0);
  answer = true;
  const out = await call('app_open', { app: 'Calculator' }, 'o1');
  assert.match(out, /Opened Calculator in the background \(pid 600\)/);
  assert.equal(W.launched[0].hidden, true);
  const cards = asked.length;
  assert.match(await call('app_act', { app: 'Calculator', action: 'quit' }, 'o1'), /quit/);
  assert.equal(asked.length, cards, 'it opened it, so no card');
});
await test('quitting an app it did not open asks', async () => {
  answer = false;
  await assert.rejects(call('app_act', { app: 'demo', action: 'quit' }, 'q1'), /did not allow quitting/);
  assert.ok(!W.log.includes('quit 500'));
  answer = true;
  await call('app_act', { app: 'demo', action: 'quit' }, 'q1');
  assert.ok(W.log.includes('quit 500'));
});
await test('password: no key, paste, shortcut or menu goes there, however the cursor got there', async () => {
  await call('app_read', { app: 'demo' });
  for (const [action, text] of [['key', 'h'], ['key', 'Cmd+V'], ['menu', 'File > Paste']]) {
    W.cursor = 15;
    await assert.rejects(call('app_act', { app: 'demo', action, text }), /password field/, `${action} ${text}`);
  }
  await assert.rejects(call('app_act', { app: 'demo', action: 'select', ref: 15, text: 'Paste' }), /password field/);
  await assert.rejects(call('app_act', { app: 'demo', action: 'type', ref: 14, text: 'user\tpw' }), /tab moves/);
  await assert.rejects(call('app_act', { app: 'demo', action: 'type', ref: 14, text: 'user\npw' }), /one line/);
  W.cursor = 14;
  await assert.rejects(call('app_act', { app: 'demo', action: 'key', text: 'Tab*3' }), /password field/, 'a Tab that lands there is the last key');
  assert.equal(W.log.filter((l) => l.startsWith('keys')).length, 1);
  assert.ok(!W.log.includes('PASTE'));
  // The field refuses the cursor, which is in the password field.
  W.focusOk = false;
  W.cursor = 15;
  await assert.rejects(call('app_act', { app: 'demo', action: 'type', ref: 14, text: 'Ann' }), /Nothing was typed/);
  await assert.rejects(call('app_act', { app: 'demo', action: 'key', ref: 14, text: 'Return' }), /cursor cannot be put/);
  assert.equal(W.log.filter((l) => l.startsWith('keys')).length, 1);
  assert.equal(el[15].a.AXValue, 'hunter2');
});
await test('"show password" does not give it away', async () => {
  await call('app_read', { app: 'demo' });
  el[15].a.AXSubrole = null;
  assert.ok(!(await call('app_read', { app: 'demo' })).includes('hunter2'));
  await assert.rejects(call('app_act', { app: 'demo', action: 'type', ref: 15, text: 'x' }), /password field/);
});
await test('a read that did not print a line does not make an old ref good, nor does another chat’s read', async () => {
  await call('app_read', { app: 'demo' }, 'A');
  el[12].a.AXTitle = 'Delete';
  el[12].on.AXPress = () => W.log.push('DELETE');
  await call('app_read', { app: 'demo', find: 'line 27' }, 'A');
  await call('app_read', { app: 'demo' }, 'B');
  await assert.rejects(call('app_act', { app: 'demo', action: 'press', ref: 12 }, 'A'), /is now button "Delete"; you saw button "Add"/);
  await assert.rejects(call('app_act', { app: 'demo', action: 'press', ref: 12 }, 'C'), /was not read/);
  assert.ok(!W.log.includes('DELETE'));
});
await test('the same button in another row is another button', async () => {
  await call('app_read', { app: 'demo' });
  el[24].a.AXTitle = 'Invoice new';
  await assert.rejects(call('app_act', { app: 'demo', action: 'press', ref: 25 }), /in row invoice new; you saw button "Delete" in row invoice old/i);
  assert.ok(!W.log.includes('DELETED'));
});
await test('append never overwrites what the app made of the text, or a long document', async () => {
  await call('app_read', { app: 'demo' });
  W.takesValue = true;
  W.autocorrect = true;
  const out = await call('app_act', { app: 'demo', action: 'append', ref: 14, text: ' teh' });
  assert.match(out, /now says: "the"/);
  assert.equal(el[14].a.AXValue, 'the');
  W.autocorrect = false;
  W.takesKeys = false;
  await assert.rejects(call('app_act', { app: 'demo', action: 'append', ref: 17, text: 'y' }), /Nothing was typed/);
  assert.equal(el[17].a.AXValue, 'x'.repeat(5000));
});
await test('Return only after the right text is in the field', async () => {
  await call('app_read', { app: 'demo' });
  W.autocorrect = true;
  assert.match(await call('app_act', { app: 'demo', action: 'type', ref: 14, text: 'Ann\n' }), /Return was not pressed/);
  assert.ok(!W.log.some((l) => l.includes('"code":36')));
  W.autocorrect = false;
});
await test('every way to quit asks: Cmd+Q, the menu, the item itself', async () => {
  answer = false;
  for (const a of [{ action: 'key', text: 'Cmd+Q' }, { action: 'menu', text: 'File > Quit Demo' }]) await assert.rejects(call('app_act', { app: 'demo', ...a }), /did not allow quitting/);
  await call('app_read', { app: 'demo', menu: true, find: 'quit' });
  await assert.rejects(call('app_act', { app: 'demo', action: 'press', ref: 38 }), /did not allow quitting/);
  assert.ok(!W.log.includes('MENU QUIT') && !W.log.includes('quit 500') && asked.length === 3);
});
await test('an option is chosen by its name, not by a part of it; the menu is closed whatever happens', async () => {
  await call('app_read', { app: 'demo' });
  await assert.rejects(call('app_act', { app: 'demo', action: 'press', ref: 20 }), /would stay open/);
  await assert.rejects(call('app_act', { app: 'demo', action: 'perform', ref: 20, text: 'AXPress' }), /would stay open/);
  await assert.rejects(call('app_act', { app: 'demo', action: 'select', ref: 20, text: 'male' }), /Options: Female, Other/);
  assert.ok(W.log.includes('MENU CLOSED') && el[20].kids.length === 0);
  assert.equal(el[20].a.AXValue, 'None');
  W.idle = { ...IDLE };
  W.log = [];
  assert.match(await call('app_act', { app: 'demo', action: 'select', ref: 20, text: 'fem' }), /Chose "Female"/);
  assert.ok(W.log.indexOf('MENU CLOSED') >= 0 && W.log.indexOf('MENU CLOSED') < W.log.indexOf('do 22 AXPress'), 'closed before the item is pressed: the user’s keys go to an open menu');
  assert.equal(W.log.filter((l) => l === 'MENU OPEN').length, 1);
  // An app whose closed menu does nothing: chosen in the open one.
  W.log = [];
  const other = el[23].on.AXPress;
  el[23].on.AXPress = () => { if (el[20].kids.length) other(); };
  assert.match(await call('app_act', { app: 'demo', action: 'select', ref: 20, text: 'Other' }), /Chose "Other"/);
  assert.equal(el[20].a.AXValue, 'Other');
  assert.equal(W.log.filter((l) => l === 'MENU OPEN').length, 2);
  assert.equal(el[20].kids.length, 0);
  // The app stops answering while the menu is open.
  W.log = [];
  const walk = ops.walk;
  ops.walk = (q) => { if (el[20].kids.length && q.roots[0] === 20) return { error: 'boom' }; return walk(q); };
  await assert.rejects(call('app_act', { app: 'demo', action: 'select', ref: 20, text: 'Other' }));
  ops.walk = walk;
  assert.ok(W.log.includes('MENU OPEN') && W.log.some((l) => l.includes('"code":53')), 'Escape closes it');
});
await test('no menu is opened while the user types in any app; keys typed while one was open are told', async () => {
  await call('app_read', { app: 'demo' });
  W.idle = { ...IDLE, key: 0.3 };
  setTimeout(() => (W.idle = { ...IDLE }), 900);
  const t = Date.now();
  await call('app_act', { app: 'demo', action: 'select', ref: 20, text: 'Other' });
  assert.ok(Date.now() - t > 850);
  el[20].a.AXValue = 'None';
  W.idle = { ...IDLE };
  assert.match(await call('app_act', { app: 'demo', action: 'select', ref: 20, text: 'Female' }), /Chose "Female"/);
  el[20].a.AXValue = 'None';
  el[20].on.AXPress = () => { el[20].kids = [21]; };
  const cancel = el[21].on.AXCancel;
  el[21].on.AXCancel = () => { cancel(); W.keyAt = Date.now(); };
  assert.match(await call('app_act', { app: 'demo', action: 'select', ref: 20, text: 'Female' }), /the user pressed a key while it was open/);
});
await test('turned off in the middle: nothing more is sent', async () => {
  await call('app_read', { app: 'demo' });
  let open;
  W.gate = new Promise((r) => (open = r));
  const p = call('app_act', { app: 'demo', action: 'press', ref: 12 });
  await sleep(150);
  S.updateSettings({ computerApps: { enabled: false, mode: 'all', allow: [] } });
  H.stopHelper();
  const bases = W.bases.length;
  open();
  await assert.rejects(p, /off|stopped/);
  await sleep(200);
  assert.equal(W.bases.length, bases, 'the helper is not started again');
});
await test('two calls at one card both go on after the user’s Yes; a second copy of the app is asked about', async () => {
  settings({ mode: 'ask' });
  const slow = { ask: (r) => (asked.push(r), sleep(80).then(() => true)), closed: () => false };
  const two = await Promise.all([1, 2].map(() => T.handleComputerTool('app_read', { app: 'demo' }, false, 'w1', slow)));
  assert.ok(two.every((o) => o.includes('Add')) && asked.length === 1);
  W.apps[0].path = '/tmp/Demo.app';
  await call('app_read', { app: 'demo' }, 'w1');
  assert.equal(asked.length, 2);
  settings({ mode: 'ask', allow: [{ id: 'com.demo', name: 'Demo', path: '/Applications/Demo.app' }] });
  await call('app_read', { app: 'demo' }, 'w2');
  assert.equal(asked.length, 3, 'always allowed means the one at that place');
});
await test('an app that runs under another name is not opened again, hidden or quit without asking', async () => {
  W.apps.push({ pid: 700, bundle: 'com.apple.calculator', name: 'Rechner', path: '/System/Applications/Calculator.app', policy: 0, active: false, hidden: false, ready: true });
  assert.match(await call('app_open', { app: 'Calculator' }, 'r1'), /Rechner is already running \(pid 700\)/);
  assert.equal(W.launched.length, 0);
  answer = false;
  await assert.rejects(call('app_act', { app: 'Rechner', action: 'quit' }, 'r1'), /did not allow quitting/);
});
await test('put back is only said when it worked', async () => {
  await call('app_read', { app: 'demo' });
  await sleep(5100); // an earlier test put it back: once per 5 s
  W.frontWorks = false;
  el[12].on.AXPress = () => { push({ ev: 'front', pid: 500, before: 900, name: 'Demo', watched: true, idle: { ...IDLE } }); };
  assert.match(await call('app_act', { app: 'demo', action: 'press', ref: 12 }), /came to the front\. Stop acting/);
});
await test('a new helper never reuses the numbers of the old one', async () => {
  await call('app_read', { app: 'demo' });
  H.stopHelper();
  await sleep(100);
  await call('app_read', { app: 'demo' });
  assert.ok(W.bases.at(-1) > 399, `starts after the last ref seen (${W.bases.at(-1)})`);
});

H.stopHelper();
server.close();
rmSync(TMP, { recursive: true, force: true });
console.log(`\nComputer tools: ${pass}/${pass + fail} passed.`);
process.exit(fail ? 1 : 0);
