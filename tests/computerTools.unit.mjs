// Unit tests for src/main/computerTools.ts + computerHelper.ts against a fake helper on a socket: approvals, refs, locked
// screen, what goes to which app, and an app that comes to the front by itself. No real app is touched.
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
  Object.assign(W, { trusted: true, locked: false, front: 900, idle: { ...IDLE }, log: [], focusOk: true, takesKeys: true, takesValue: false, launched: [], cursor: 14, keyAt: 0, screen: true, hit: 0, onClick: null, small: null, different: 0, mouseError: '', numbers: { 11: 1 }, windows: [{ id: 1, pid: 500, layer: 0, onscreen: true, bounds: [100, 50, 400, 400] }], frontWorks: true, gate: null });
  W.apps = [
    { pid: 500, bundle: 'com.demo', name: 'Demo', path: '/Applications/Demo.app', policy: 0, active: false, hidden: true, ready: true },
    { pid: process.pid, bundle: 'com.github.Electron', name: 'Electron', path: '', policy: 0, active: false, hidden: false, ready: true },
    { pid: 901, bundle: 'com.olympuscoder.app', name: 'Olympus Coder', path: '', policy: 0, active: false, hidden: false, ready: true },
    { pid: 900, bundle: 'com.user', name: 'User App', path: '', policy: 0, active: true, hidden: false, ready: true },
  ];
  el = {
    10: { a: { AXRole: 'AXApplication' }, kids: [11, 30] },
    11: { a: { AXRole: 'AXWindow', AXTitle: 'Demo', AXPosition: { point: [100, 50] }, AXSize: { size: [400, 400] }, AXSubrole: 'AXStandardWindow', AXCloseButton: { h: 12 } }, kids: [12, 13, 14, 15, 16, 17, 18, 20, 24] },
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
const attr = (h, k) => (k === 'AXFrame' ? (h === 11 ? { rect: W.windows[0]?.bounds ?? [0, 0, 1, 1] } : h === W.hit ? { rect: [W.windows[0].bounds[0] + 90, W.windows[0].bounds[1] + 140, 60, 30] } : { rect: [0, 0, 1, 1] }) : k === 'AXChildren' ? enc(k, el[h].kids) : k === 'AXWindows' ? [{ h: 11 }, { h: 10 }] : k === 'AXFocusedWindow' ? { h: 10 } : k === 'AXMenuBar' ? { h: 30 } : k === 'AXFocusedUIElement' ? { h: W.cursor } : k === 'AXNumberOfCharacters' ? String(el[h].a.AXValue ?? '').length : k === 'AXParent' ? { h: Number(Object.keys(el).find((p) => el[p].kids.includes(h)) ?? 11) } : k === 'AXWindow' ? { h: 11 } : (el[h].a[k] ?? null));
const ops = {
  hello: (q) => (W.bases.push(q.base), { protocol: 1, pid: 1, trusted: W.trusted }),
  trusted: () => ({ trusted: W.trusted, locked: W.locked }),
  apps: () => ({ apps: W.apps }),
  app: (q) => ({ h: q.pid === 500 ? 10 : 9000 + q.pid }),
  front: () => ({ pid: W.front, name: '', bundle: W.apps.find((a) => a.pid === W.front)?.bundle ?? '', idle: W.keyAt ? { ...W.idle, key: (Date.now() - W.keyAt) / 1000 } : W.idle, locked: W.locked }),
  windows: () => ({ windows: W.windows }),
  screen: () => ({ possible: true, allowed: W.screen }),
  picture: (q) => {
    const frame = W.small?.() ?? W.windows.find((w) => w.id === q.win)?.bounds ?? [0, 0, 1, 1];
    if (q.like !== undefined) return (W.log.push(`like ${q.win} ${q.like} ${q.at[0]}`), { different: W.different, frame });
    W.log.push(`picture ${q.pid} ${q.win} ${JSON.stringify(q.crop ?? null)}${q.mask?.length ? ` mask ${JSON.stringify(q.mask)}` : ''}`);
    return { kind: 'png', data: Buffer.from('PNG').toString('base64'), width: frame[2] * 2, height: frame[3] * 2, scale: 2, frame };
  },
  windowOf: (q) => {
    let h = q.h;
    for (let i = 0; i < 20 && W.numbers[h] === undefined; i++) h = Number(Object.keys(el).find((p) => el[p].kids.includes(h)) ?? -1);
    return W.numbers[h] === undefined ? { r: -25201, win: 0 } : { r: 0, win: W.numbers[h] };
  },
  // One op, as in the helper: active, edge, events, inactive again unless the user is in it by then.
  mouse: async (q) => {
    const told = q.active && W.front !== q.pid;
    const line = (e) => `mouse ${q.pid} ${e.wheel ? 'wheel' : e.type} win ${q.win} in ${e.in.map((v) => Math.round(v))} at ${e.x},${e.y}${e.clicks ? ` x${e.clicks}` : ''}${e.flags ? ` f${e.flags}` : ''}${e.wheel ? ` d${e.dx},${e.dy}` : ''}`;
    if (told) W.log.push(`active ${q.pid} ${q.win}`);
    if (told && q.edge) W.log.push(`edge ${q.edge.in}`);
    for (const e of q.events) W.log.push(line(e));
    W.onClick?.();
    if (told && W.front !== q.pid) W.log.push(`inactive ${q.pid} ${q.win}`);
    return W.mouseError ? { error: W.mouseError } : { ok: true, told };
  },
  byNumber: () => ({ hs: [] }),
  watch: (q) => (W.log.push(`watch ${q.pids}`), { ok: true }),
  get: (q) => (el[q.h] ? { r: 0, values: q.names.map((k) => attr(q.h, k)) } : { r: -25202, values: [] }),
  names: (q) => ({ r: 0, attributes: [], actions: el[q.h]?.actions ?? [], params: [] }),
  set: (q) => {
    W.log.push(`set ${q.h} ${q.name} ${JSON.stringify(q.value)}`);
    if (q.name === 'AXManualAccessibility') return { r: -25205 };
    if (q.name === 'AXFrontmost') { if (W.frontWorks) W.front = q.h - 9000; return { r: W.frontWorks ? 0 : -25202 }; }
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
  assert.deepEqual(T.computerToolDefs().map((t) => t.name), ['app_list', 'app_open', 'app_read', 'app_act', 'app_mouse']);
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
await test('when the user switches to the app (click, ⌘, swipe to its Space) nothing is put back', async () => {
  await call('app_read', { app: 'demo' });
  for (const k of ['click', 'modifier']) {
    el[12].on.AXPress = () => { push({ ev: 'front', pid: 500, before: 900, name: 'Demo', watched: true, idle: { ...IDLE, [k]: 0.1 } }); };
    const out = await call('app_act', { app: 'demo', action: 'press', ref: 12 });
    assert.ok(!W.log.some((l) => l.includes('AXFrontmost')) && !/front/.test(out), k);
  }
  W.apps[0].hidden = false;
  W.windows[0].onscreen = false;
  el[12].on.AXPress = () => { push({ ev: 'front', pid: 500, before: 900, name: 'Demo', watched: true, idle: { ...IDLE, gesture: 0.1 } }); };
  const out = await call('app_act', { app: 'demo', action: 'press', ref: 12 });
  assert.ok(!W.log.some((l) => l.includes('AXFrontmost')) && !/front/.test(out), 'swipe');
});
// macOS has no counter for swipes: "gesture" is the time since any input, so it is always 0 while the user works.
for (const [where, hidden] of [['hidden', true], ['on the user’s Space', false]]) {
  await test(`an app (${where}) that comes to the front while the user types or moves the pointer is put back`, async () => {
    await sleep(5100); // once per 5 s
    W.apps[0].hidden = hidden;
    await call('app_read', { app: 'demo' });
    el[12].on.AXPress = () => { push({ ev: 'front', pid: 500, before: 900, name: 'Demo', watched: true, idle: { ...IDLE, any: 0.01, gesture: 0.01, key: 0.05 } }); };
    assert.match(await call('app_act', { app: 'demo', action: 'press', ref: 12 }), /user’s app was put back/);
    assert.ok(W.log.includes('set 9900 AXFrontmost true'));
  });
}

// ── An app that takes the front while it starts (VS Code: 0.1 to 0.6 s) ──

const ACTIVE = { any: 0.01, gesture: 0.01, key: 0.05, click: 0.3, modifier: 0.4, wheel: 60 }; // just clicked Allow, pressed ⌘C
/** `jump(app)` runs while macOS starts it, before it answers. */
function starting(pid, jump) {
  const plain = ops.launch;
  ops.launch = async (q) => {
    ops.launch = plain;
    W.launched.push(q);
    const app = { pid, bundle: 'com.apple.calculator', name: 'Calculator', path: q.path, policy: 0, active: false, hidden: true, ready: true };
    W.apps.push(app);
    await jump?.(app);
    return { app };
  };
}
const front = (pid, idle = ACTIVE, watched = false) => { const before = W.front; W.front = pid; push({ ev: 'front', pid, before, name: 'x', watched, idle }); };
const backs = () => W.log.filter((l) => l === 'set 9900 AXFrontmost true').length;
await test('starting: put back at once, before macOS answers, though the user is busy', async () => {
  W.idle = ACTIVE;
  let early = -1;
  starting(610, async () => { front(610); await sleep(250); early = backs(); });
  const out = await call('app_open', { app: 'Calculator' }, 'st1');
  assert.equal(early, 1, 'not only after the answer');
  assert.ok(W.log.includes('hide 610') && W.log.some((l) => /^watch .*-1/.test(l)), 'hidden again; looked at from before the start');
  assert.equal(W.front, 900);
  assert.match(out, /came to the front by itself; the user’s app was put back/);
  assert.equal((out.match(/Note:/g) ?? []).length, 1, 'said once');
});
await test('starting: in front without an event (no bundle id) is put back too', async () => {
  W.idle = ACTIVE;
  starting(611, () => { W.front = 611; });
  assert.match(await call('app_open', { app: 'Calculator' }, 'st2'), /put back in front/);
  assert.equal(backs(), 1);
  assert.equal(W.front, 900);
});
await test('starting: a second jump is put back, a click of the user on it is not', async () => {
  W.idle = { ...IDLE, gesture: 0.01, key: 0.05 };
  starting(612, async () => { front(612, W.idle); await sleep(200); });
  setTimeout(() => front(612, W.idle, true), 350);
  await call('app_open', { app: 'Calculator' }, 'st3');
  assert.equal(backs(), 2, 'it came again by itself');
  front(612, { ...IDLE, click: 0.05 }, true);
  await sleep(300);
  assert.equal(backs(), 2, 'the user chose it');
  assert.equal(W.front, 612);
});
await test('starting: another app the user opens meanwhile stays, and is the one to go back to', async () => {
  starting(613, async () => {
    W.apps.push({ pid: 950, bundle: 'com.user.other', name: 'Other', path: '', policy: 0, active: true, hidden: false, ready: true });
    front(950);
    await sleep(200);
    assert.ok(!W.log.some((l) => l.includes('AXFrontmost')), 'left alone');
    front(613);
    await sleep(200);
  });
  await call('app_open', { app: 'Calculator' }, 'st4');
  assert.ok(W.log.includes('set 9950 AXFrontmost true') && W.front === 950);
});
await test('starting: an app that ends at once is not said to be open', async () => {
  starting(-1);
  await assert.rejects(call('app_open', { app: 'Calculator' }, 'st0'), /Calculator ended right after it was started/);
});
await test('starting: at most 3 times, and a failed start leaves nothing watched', async () => {
  const idle = { ...IDLE, gesture: 0.01 };
  starting(614, async () => { for (let i = 0; i < 5; i++) { front(614, idle); await sleep(120); } });
  await call('app_open', { app: 'Calculator' }, 'st5').catch(() => {});
  assert.ok(backs() <= 3, String(backs()));
  W.log = [];
  W.front = 900;
  ops.launch = ((plain) => () => { ops.launch = plain; return { error: 'could not open it' }; })(ops.launch);
  W.apps = W.apps.filter((a) => a.pid !== 614);
  await assert.rejects(call('app_open', { app: 'Calculator' }, 'st6'), /could not open it/);
  const lastWatch = () => W.log.filter((l) => l.startsWith('watch')).at(-1) ?? '-1';
  for (let i = 0; i < 45 && /-1/.test(lastWatch()); i++) await sleep(100); // the starts above count for 3 s
  assert.ok(!/-1/.test(lastWatch()), 'the fast look at the front app ends');
  front(777);
  await sleep(100);
  assert.equal(backs(), 0);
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
const shown = () => { W.apps[0].hidden = false; };
const shotNo = (out) => Number(/shot (\d+)/.exec(out)[1]);
const photo = async (chat) => shotNo(await call('app_read', { app: 'demo', screenshot: true }, chat));
const mouseLog = () => W.log.filter((l) => /^(mouse|active|inactive|edge)/.test(l));
/** Escape closes it, unless `stuck`. */
const menuOpens = (stuck = false) => {
  W.windows.push({ id: 9, pid: 500, layer: 101, onscreen: true, bounds: [150, 90, 80, 90] });
  const keys = ops.keys;
  ops.keys = (q) => { if (!stuck && q.events.some((e) => e.code === 53)) W.windows = W.windows.filter((w) => w.id !== 9); return keys(q); };
  return () => { ops.keys = keys; };
};
await test('picture: a file, its number and what x,y mean; asks for the permission when it is missing', async () => {
  shown();
  const out = await call('app_read', { app: 'demo', screenshot: true }, 'p1');
  assert.match(out, /Screenshot: (.*app-shots\/app-\d+-[0-9a-f]+\.png)\nScreenshot size: 800x800 \(for app_mouse: shot \d+, x,y = its pixels\)/);
  const file = /Screenshot: (\S+)/.exec(out)[1];
  assert.equal(readFileSync(file, 'utf8'), 'PNG');
  assert.equal(statSync(file).mode & 0o077, 0, 'only for the user');
  assert.ok(out.includes('button "Add"'), 'the text too');
  el[12].a.AXPosition = { point: [140, 90] };
  el[12].a.AXSize = { size: [60, 20] };
  const part = await call('app_read', { app: 'demo', ref: 12, screenshot: true }, 'p1');
  assert.match(part, /only to look at/);
  assert.ok(W.log.includes('picture 500 1 [[36,36,68,28]]'), W.log.join('\n'));
  W.screen = false;
  await assert.rejects(call('app_read', { app: 'demo', screenshot: true }, 'p1'), /Screen Recording permission.*Allow window pictures/s);
  assert.ok((await call('app_read', { app: 'demo' }, 'p1')).includes('Add'), 'reading works without');
});
await test('picture: the window is found by its number (a tab with the same place is not it); a sheet has its own', async () => {
  shown();
  W.windows.unshift({ id: 77, pid: 500, layer: 0, onscreen: false, bounds: [100, 50, 400, 400] });
  await photo('w1');
  assert.ok(W.log.includes('picture 500 1 null') && !W.log.some((l) => l.startsWith('picture 500 77')));
  el[70] = { a: { AXRole: 'AXSheet', AXTitle: 'Sure?', AXPosition: { point: [200, 78] }, AXSize: { size: [200, 100] } }, kids: [] };
  el[11].kids.push(70);
  W.numbers[70] = 5;
  W.windows.push({ id: 5, pid: 500, layer: 0, onscreen: true, bounds: [200, 78, 200, 100] });
  W.log = [];
  const shot = await photo('w1');
  assert.ok(W.log.includes('picture 500 5 null'), 'what is worked in is the sheet');
  W.hit = 70;
  await call('app_mouse', { app: 'demo', action: 'click', shot, x: 20, y: 20 }, 'w1');
  assert.ok(W.log.includes('mouse 500 1 win 5 in 10,10 at 210,88'));
});
await test('picture: a password that "show password" made plain is painted over', async () => {
  shown();
  await call('app_read', { app: 'demo' }, 'pw');
  Object.assign(el[15].a, { AXSubrole: null, AXPosition: { point: [120, 150] }, AXSize: { size: [100, 20] } });
  await photo('pw');
  assert.ok(W.log.some((l) => l.startsWith('picture') && l.includes('mask [[20,100,100,20]]')), W.log.filter((l) => l.startsWith('picture')).join());
});
await test('mouse: pixels become the place in the window; first click counts; a new picture each time', async () => {
  shown();
  let shot = await photo('m1');
  W.log = [];
  W.hit = 12;
  const out = await call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, 'm1');
  assert.deepEqual(mouseLog(), ['active 500 1', 'edge 200,1', 'mouse 500 1 win 1 in 100,150 at 200,200', 'mouse 500 2 win 1 in 100,150 at 200,200', 'inactive 500 1']);
  assert.ok(W.log.includes(`like 1 ${shot} 76,126,48,48`), 'compared with the picture first');
  assert.match(out, /Clicked 200,300 \(button "Add"\)\./);
  shot = shotNo(out);
  W.log = [];
  shot = shotNo(await call('app_mouse', { app: 'demo', action: 'doubleclick', shot, x: '200', y: '300', keys: 'Shift' }, 'm1'));
  assert.deepEqual(W.log.filter((l) => /^mouse/.test(l)).map((l) => l.slice(10)), ['1 win 1 in 100,150 at 200,200 x1 f131072', '2 win 1 in 100,150 at 200,200 x1 f131072', '1 win 1 in 100,150 at 200,200 x2 f131072', '2 win 1 in 100,150 at 200,200 x2 f131072']);
  W.log = [];
  shot = shotNo(await call('app_mouse', { app: 'demo', action: 'wheel', shot, x: '200', y: '300', toX: '0', toY: '-120' }, 'm1'));
  assert.deepEqual(mouseLog(), ['mouse 500 wheel win 1 in 100,150 at 200,200 d0,120'], 'the wheel needs no activation; numbers as text count too');
  W.hit = 0;
  el[19] = { a: { AXRole: 'AXSlider', AXTitle: 'Size' }, kids: [] };
  el[11].kids.push(19);
  W.hit = 19;
  W.log = [];
  await call('app_mouse', { app: 'demo', action: 'drag', shot, x: 200, y: 300, toX: 400, toY: 300 }, 'm1');
  const d = W.log.filter((l) => /^mouse/.test(l));
  assert.match(d[0], /1 win 1 in 100,150/);
  assert.equal(d.filter((l) => / 6 win/.test(l)).length, 5);
  assert.match(d.at(-1), /2 win 1 in 200,150/);
});
await test('mouse: only with the last picture of that chat, of which nothing has been done since', async () => {
  shown();
  W.hit = 12;
  const go = (shot, chat = 'm2') => call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, chat);
  await assert.rejects(call('app_mouse', { app: 'demo', action: 'click', x: 200, y: 300 }, 'm2'), /"shot" is required/);
  await assert.rejects(go(1), /is old/);
  const shot = await photo('m2');
  await assert.rejects(go(shot, 'm3'), /is old/, 'another chat');
  const two = await Promise.allSettled([go(shot), go(shot)]);
  assert.deepEqual(two.map((r) => r.status), ['fulfilled', 'rejected'], 'two clicks from one picture');
  assert.match(two[1].reason.message, /not the last picture/);
  let s2 = await photo('m2');
  await call('app_act', { app: 'demo', action: 'press', ref: 12 }, 'm2');
  await assert.rejects(go(s2), /is old/, 'an action since');
  s2 = await photo('m2');
  await call('app_read', { app: 'demo' }, 'm4');
  await call('app_act', { app: 'demo', action: 'press', ref: 12 }, 'm4');
  await assert.rejects(go(s2), /is old/, 'an action of another chat since');
  s2 = await photo('m2');
  const pic = ops.picture;
  ops.picture = (q) => (q.like === undefined ? { error: 'x', code: 'none' } : pic(q));
  assert.match(await go(s2), /No new picture/);
  ops.picture = pic;
  await assert.rejects(go(s2), /is old/, 'the next picture failed');
});
await test('mouse: what looks different now is not clicked; a place that keeps moving is', async () => {
  shown();
  W.hit = 12;
  W.different = 0.6;
  let shot = await photo('lk');
  W.log = [];
  for (let i = 0; i < 2; i++) {
    const e = await call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, 'lk').then(() => null, (x) => x);
    assert.match(e.message, /looks different now.*nothing was done.*Screenshot: /s);
    shot = shotNo(e.message);
  }
  assert.deepEqual(mouseLog(), []);
  await call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, 'lk');
  assert.equal(W.log.filter((l) => /^mouse/.test(l)).length, 2);
});
await test('mouse: refused outside, resized, minimized, gone, hidden, under a sheet, with Control or a right click', async () => {
  shown();
  W.hit = 12;
  const shot = await photo('m5');
  const go = (more) => call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300, ...more }, 'm5');
  W.log = [];
  await assert.rejects(go({ x: 900 }), /outside the picture/);
  await assert.rejects(go({ keys: 'Ctrl' }), /right click/);
  await assert.rejects(go({ action: 'rightclick' }), /Invalid action.*app_act select/);
  await assert.rejects(go({ action: 'drag' }), /toX/);
  await assert.rejects(go({ action: 'drag', toX: 300, toY: 300 }), /could start a drag with the user’s own pointer/, 'a button is not dragged');
  await assert.rejects(go({ action: 'wheel', toX: 0, toY: 0 }), /how far/);
  el[11].a.AXSize = { size: [500, 400] };
  await assert.rejects(go(), /another size/);
  el[11].a.AXSize = { size: [400, 400] };
  el[11].a.AXMinimized = true;
  await assert.rejects(go(), /minimized/);
  el[11].a.AXMinimized = false;
  W.numbers[11] = 8;
  await assert.rejects(go(), /gone/, 'the element is another window now');
  W.numbers[11] = 1;
  el[70] = { a: { AXRole: 'AXSheet' }, kids: [] };
  el[11].kids.push(70);
  await assert.rejects(go(), /A sheet is open/);
  el[11].kids = el[11].kids.filter((k) => k !== 70);
  W.apps[0].hidden = true;
  await assert.rejects(go(), /is hidden/);
  W.apps[0].hidden = false;
  assert.deepEqual(mouseLog(), [], 'nothing was sent');
  el[11].a.AXPosition = { point: [300, 80] }; // moved: the place in it is the same
  await go();
  assert.ok(W.log.includes('mouse 500 1 win 1 in 100,150 at 400,230'));
});
await test('mouse: everything is looked at again after waiting for the user', async () => {
  shown();
  const shot = await photo('m6');
  W.idle = { ...IDLE, key: 0.2 };
  setTimeout(() => {
    W.hit = 20; // a popup is there by then
    W.idle = { ...IDLE };
  }, 900);
  W.log = [];
  await assert.rejects(call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, 'm6'), /popup "Sex"/);
  assert.deepEqual(mouseLog(), []);
});
await test('mouse: the first click goes to the edge of a titled window, else to an empty corner (and says so), else nowhere', async () => {
  shown();
  W.hit = 12;
  el[11].a.AXCloseButton = null; // a titled window without a close button has a title bar too
  await call('app_mouse', { app: 'demo', action: 'click', shot: await photo('ed'), x: 200, y: 300 }, 'ed');
  assert.ok(W.log.includes('edge 200,1'));
  el[11].a.AXSubrole = 'AXUnknown';
  W.log = [];
  assert.match(await call('app_mouse', { app: 'demo', action: 'click', shot: await photo('ed'), x: 200, y: 300 }, 'ed'), /empty bottom right corner came first/);
  assert.ok(W.log.includes('edge 398,398'));
  // Something is in that corner.
  const walk = ops.walk;
  ops.walk = (q) => { const r = walk(q); if (q.names.includes('AXFrame')) r.nodes = r.nodes.map((n) => (n[0] === 14 ? [n[0], n[1], n[2], n[3].map((v, i) => (i === n[3].length - 1 ? { rect: [480, 430, 30, 30] } : v))] : n)); return r; };
  W.log = [];
  assert.match(await call('app_mouse', { app: 'demo', action: 'click', shot: await photo('ed'), x: 200, y: 300 }, 'ed'), /can ignore clicks in the background/);
  assert.ok(!W.log.some((l) => l.startsWith('edge')));
  ops.walk = walk;
});
await test('mouse: never opens a menu of the system knowingly; one that opens anyway is closed, also late or after an error', async () => {
  shown();
  let shot = await photo('m7');
  W.log = [];
  W.hit = 20;
  await assert.rejects(call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, 'm7'), /popup "Sex".*app_act select with ref 20/);
  assert.deepEqual(mouseLog(), []);
  assert.match(await call('app_act', { app: 'demo', action: 'select', ref: 20, text: 'Other' }, 'm7'), /Chose "Other"/, 'the ref is known now');
  W.hit = 18; // a list: not known to be harmless, so wait until the user does not type
  shot = await photo('m7');
  W.idle = { ...IDLE, key: 0.2 };
  setTimeout(() => (W.idle = { ...IDLE }), 900);
  let end;
  W.onClick = () => { end = menuOpens(); };
  const t = Date.now();
  const out = await call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, 'm7');
  end();
  assert.ok(Date.now() - t > 850);
  assert.match(out, /a menu opened and was closed/);
  assert.ok(!W.windows.some((w) => w.layer === 101));
  shot = shotNo(out);
  W.hit = 12;
  W.onClick = () => setTimeout(() => { end = menuOpens(); }, 420);
  assert.match(await call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, 'm7'), /a menu opened and was closed/, 'late');
  end();
  shot = await photo('m7');
  W.onClick = () => { end = menuOpens(); };
  W.mouseError = 'too late';
  await assert.rejects(call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, 'm7'), /too late/);
  end();
  assert.ok(!W.windows.some((w) => w.layer === 101), 'after an error too');
  W.mouseError = '';
  shot = await photo('m7');
  W.onClick = () => { end = menuOpens(true); };
  assert.match(await call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, 'm7'), /did not close.*press Escape/);
  end();
});
await test('mouse: an app the user is in is never told that it became active or inactive', async () => {
  shown();
  let shot = await photo('m8');
  W.hit = 12;
  W.front = 500;
  W.log = [];
  shot = shotNo(await call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, 'm8'));
  assert.ok(!W.log.some((l) => /active/.test(l)));
  W.front = 900;
  W.onClick = () => (W.front = 500); // the user switches to it in that moment
  W.log = [];
  await call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, 'm8');
  assert.ok(W.log.includes('active 500 1') && !W.log.includes('inactive 500 1'));
});
await test('typing where only the picture shows the cursor: after a click (not a wheel), not over the user', async () => {
  shown();
  W.cursor = 11;
  let shot = await photo('m9');
  await assert.rejects(call('app_act', { app: 'demo', action: 'type', text: 'hi' }, 'm9'), /No text field has the cursor/);
  W.hit = 12;
  shot = await photo('m9');
  shot = shotNo(await call('app_mouse', { app: 'demo', action: 'wheel', shot, x: 200, y: 300, toY: 10 }, 'm9'));
  await assert.rejects(call('app_act', { app: 'demo', action: 'type', text: 'hi' }, 'm9'), /No text field has the cursor/);
  shot = await photo('m9');
  await call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, 'm9');
  assert.match(await call('app_act', { app: 'demo', action: 'type', text: 'hi' }, 'm9'), /Sent 2 characters/);
  await assert.rejects(call('app_act', { app: 'demo', action: 'type', text: 'a\tb' }, 'm9'), /plain text/);
  W.cursor = 15;
  await assert.rejects(call('app_act', { app: 'demo', action: 'type', text: 'hi' }, 'm9'), /password field/);
  W.cursor = 11;
  const walk = ops.walk;
  let n = 0;
  ops.walk = (q) => { if (++n === 1) { W.front = 500; W.idle = { ...IDLE, key: 0.1, click: 0.1 }; } return walk(q); };
  W.log = [];
  await assert.rejects(call('app_act', { app: 'demo', action: 'type', text: 'hi' }, 'm9'), /working in Demo right now/);
  ops.walk = walk;
  assert.ok(!W.log.some((l) => l.startsWith('keys')));
});
await test('a page that cannot be read: no text, no letter key, no paste, by any way; Return and Escape yes', async () => {
  shown();
  const set = ops.set, app = ops.app, get = ops.get;
  ops.set = (q) => (q.name === 'AXManualAccessibility' ? { r: 0 } : set(q)); // Chromium, no page in its tree
  W.apps[0].pid = 503;
  W.windows[0].pid = 503;
  ops.app = (q) => (q.pid === 503 ? { h: 10 } : app(q));
  // Another window of it can be read: that does not count.
  el[61] = { a: { AXRole: 'AXWindow', AXTitle: 'Readable' }, kids: [62] };
  el[62] = { a: { AXRole: 'AXWebArea' }, kids: [63] };
  el[63] = { a: { AXRole: 'AXButton', AXTitle: 'x' }, kids: [] };
  W.numbers[61] = 6;
  ops.get = (q) => (q.h === 10 && q.names[0] === 'AXWindows' ? { r: 0, values: [[{ h: 11 }, { h: 61 }], { h: 11 }, { h: 11 }] } : q.h === 10 && q.names[0] === 'AXFocusedWindow' ? { r: 0, values: q.names.map(() => ({ h: 11 })) } : get(q));
  W.cursor = 11;
  W.hit = 12;
  const shot = await photo('bl');
  await call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, 'bl');
  W.log = [];
  const act = (action, text) => call('app_act', { app: 'demo', action, text }, 'bl');
  for (const [action, text] of [['type', 'pw'], ['append', 'pw'], ['key', 'p'], ['key', 'Shift+W'], ['key', 'Space'], ['key', 'Cmd+V'], ['menu', 'File > Paste']]) await assert.rejects(act(action, text), /cannot be read now/, `${action} ${text}`);
  assert.ok(!W.log.some((l) => /^keys|PASTE/.test(l)), W.log.filter((l) => /^keys|PASTE/.test(l)).join());
  for (const k of ['Return', 'Escape', 'Down']) await act('key', k);
  assert.equal(W.log.filter((l) => l.startsWith('keys')).length, 3);
  await assert.rejects(call('app_mouse', { app: 'demo', action: 'drag', shot: await photo('bl'), x: 200, y: 300, toX: 300, toY: 300 }, 'bl'), /web page does not take a drag/);
  Object.assign(ops, { set, app, get });
});
await test('a helper that was replaced under its feet is started again, but never under another call', async () => {
  shown();
  const pic = ops.picture;
  ops.picture = () => ({ error: 'L’utilisateur a refusé', code: 'com.apple.ScreenCaptureKit.SCStreamErrorDomain -3801' });
  const n = W.bases.length;
  let free;
  const other = H.whileBusy(() => new Promise((r) => (free = r)));
  await assert.rejects(call('app_read', { app: 'demo', screenshot: true }, 'up'), /being restarted/);
  assert.equal(await H.screenAllowed(0, 0), true);
  W.screen = false;
  assert.equal(await H.screenAllowed(0, 0), false);
  assert.equal(W.bases.length, n, 'not while another call runs');
  W.screen = true;
  free();
  await other;
  await assert.rejects(call('app_read', { app: 'demo', screenshot: true }, 'up'), /started again\. Repeat/);
  ops.picture = pic;
  const shot = await photo('up');
  assert.equal(W.bases.length, n + 1);
  H.stopHelper();
  await sleep(50);
  const get = ops.get;
  ops.get = (q) => (q.h === 11 && q.names.includes('AXMinimized') ? { error: 'unknown element' } : get(q));
  await assert.rejects(call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, 'up'), /started again since\. Take a new picture/);
  ops.get = get;
});
await test('Mission Control (macOS shows windows small): the picture is taken again; none after some seconds; a click still goes to the real place', async () => {
  shown();
  let shots = 0;
  W.small = () => (++shots <= 2 ? [700, 300, 150, 150] : null);
  const shot = await photo('mc');
  assert.equal(shots, 3, 'two small ones thrown away');
  W.small = null;
  const real = W.windows;
  W.windows = real.map((w) => ({ ...w, bounds: [700, 300, 150, 150] }));
  ops.picture = ((p) => (q) => ({ ...p(q), frame: real[0].bounds }))(ops.picture);
  W.hit = 12;
  const frame = ops.walk;
  ops.walk = (q) => { W.windows[0].bounds = real[0].bounds; const r = frame(q); W.windows[0].bounds = [700, 300, 150, 150]; return r; };
  W.log = [];
  await call('app_mouse', { app: 'demo', action: 'click', shot, x: 200, y: 300 }, 'mc');
  ops.walk = frame;
  assert.ok(W.log.includes('mouse 500 1 win 1 in 100,150 at 200,200'), mouseLog().join('\n'));
  ops.picture = () => ({ kind: 'png', data: '', width: 300, height: 300, scale: 2, frame: [700, 300, 150, 150] });
  await assert.rejects(call('app_read', { app: 'demo', screenshot: true }, 'mc2'), /Mission Control/);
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
