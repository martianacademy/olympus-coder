/**
 * Sidebar rows: a right click or a held finger opens the row's ⋮ menu at that point. The real app (hidden), a scratch
 * profile, real mouse and touch input through CDP. Nothing is written to the clipboard, no agent starts.
 *   npx electron-vite build && node tests/sidebarRowMenu.e2e.mjs
 *   APP_BIN="/Applications/Olympus Coder.app/Contents/MacOS/Olympus Coder" checks a packaged app. SHOTS=<dir> keeps pictures.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = process.env.REPO ?? dirname(dirname(fileURLToPath(import.meta.url)));
const ELECTRON = join(REPO, 'node_modules/electron/dist', readFileSync(join(REPO, 'node_modules/electron/path.txt'), 'utf8').trim());
const BIN = process.env.APP_BIN ?? ELECTRON;
if (!existsSync(BIN)) {
  console.error('NOT RUN: Electron is not installed.');
  process.exit(2);
}
const scratch = mkdtempSync(join(tmpdir(), 'olympus-row-menu-'));
const dir = (n) => (mkdirSync(join(scratch, n), { recursive: true }), join(scratch, n));
const [ud, shared] = [dir('ud'), dir('shared')];
const base = 28_000 + Math.floor(Math.random() * 3000);

// p1: A ─ B, D, then enough sessions that the list scrolls. p2: X
const T = Date.now() - 3_600_000;
const thread = (id, title, i, extra = {}, pid = 'p1') => {
  writeFileSync(join(dir(`shared/threads/${pid}`), `${id}.json`), JSON.stringify({ acpSessions: {}, id, projectId: pid, title, agentId: 'claude', createdAt: T - i * 1000, updatedAt: T - i * 1000, items: [], ...extra }));
};
thread('A', 'Alpha main', 0);
thread('B', 'Bravo sub', 1, { parentId: 'A' });
thread('D', 'Delta main', 2);
for (let i = 0; i < 30; i++) thread(`E${i}`, `Echo ${i}`, 10 + i);
thread('X', 'Xray other', 60, {}, 'p2');
writeFileSync(join(shared, 'projects.json'), JSON.stringify([{ id: 'p1', name: 'demo', path: dir('proj'), createdAt: 1000 }, { id: 'p2', name: 'other', path: dir('proj2'), createdAt: 2000 }]));
writeFileSync(
  join(ud, 'settings.json'),
  JSON.stringify({
    onboarded: true, uiMode: 'code', sharedRoot: shared, migratedFromAgents: true, customAgents: [], connectors: [], seededConnectors: ['chrome-devtools'], defaultAgent: 'claude',
    lastProjectId: 'p1', lastThreadId: 'A', injectSharedContext: false, designVersion: 2, updateMode: 'off', profile: { name: 'Test' }, remote: { enabled: false, lan: false, port: base + 1, relayUrl: 'http://127.0.0.1:9' },
  }),
);
const env = { ...process.env, OLYMPUS_TEST_HIDDEN: '1', AGENTDESK_SHARED_ROOT: shared, OLYMPUS_TEST_BRIDGE_PORT: String(base + 2), OLYMPUS_TEST_OPEN: '/usr/bin/true', OLYMPUS_CLAUDE_ADAPTER: join(scratch, 'no-such-claude'), OLYMPUS_AGY_BIN: join(scratch, 'no-such-agy') };
delete env.ELECTRON_RUN_AS_NODE;
delete env.OLYMPUS_HOME;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
let failed = 0;
const check = (name, ok, extra) => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra === undefined ? '' : `  (${JSON.stringify(extra).slice(0, 220)})`}`);
};

const app = spawn(BIN, [...(process.env.APP_BIN ? [] : [REPO]), `--remote-debugging-port=${base}`, `--user-data-dir=${ud}`], { env, stdio: 'ignore' });
try {
  let target;
  for (let i = 0; i < 200 && !target; i++) {
    await sleep(150);
    target = await fetch(`http://127.0.0.1:${base}/json/list`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page' && t.url.includes('index.html'))).catch(() => undefined);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id) pending.get(m.id)?.(m);
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((r) => (pending.set(++id, r), ws.send(JSON.stringify({ id, method, params }))));
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'evaluate failed');
    return r.result?.result?.value;
  };
  const until = async (expression, what = expression, ms = 8000) => {
    for (let t = 0; t < ms; t += 80) {
      if (await evaluate(expression)) return true;
      await sleep(80);
    }
    throw new Error(`timed out: ${what}`);
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const viewport = async (width, height, touch = false) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: touch });
    await send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 1 });
    await sleep(400);
  };
  const shot = async (name) => {
    if (!process.env.SHOTS) return;
    mkdirSync(process.env.SHOTS, { recursive: true });
    writeFileSync(join(process.env.SHOTS, name), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  };

  const row = (t) => `.sidebar [data-testid="sidebar-thread"][data-thread-id="${t}"]`;
  const head = (p) => `.sidebar [data-project-id="${p}"] .project-head`;
  const at = (sel, dx) => evaluate(`(() => { const e = document.querySelector('${sel}'); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: Math.round(r.left + ${dx}), y: Math.round(r.top + r.height / 2) }; })()`);
  const menu = () =>
    evaluate(`(() => { const all = document.querySelectorAll('[data-testid="sidebar-row-menu"]'); const m = all[0]; if (!m) return null; const s = getComputedStyle(m); return { n: all.length, left: m.offsetLeft, top: m.offsetTop, right: m.offsetLeft + m.offsetWidth, bottom: m.offsetTop + m.offsetHeight, w: innerWidth, h: innerHeight, items: [...m.querySelectorAll('.menu-item')].map((b) => b.textContent.trim()) }; })()`);
  const openRow = () => evaluate(`document.querySelector('.sidebar .thread-row.menu-open')?.dataset.threadId ?? document.querySelector('.sidebar .project-head.menu-open')?.closest('[data-project-id]').dataset.projectId ?? null`);
  const active = () => evaluate(`document.querySelector('.sidebar .thread-row.active')?.dataset.threadId ?? null`);
  const mouse = async (p, button = 'left', modifiers = 0, clickCount = 1) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, modifiers });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button, modifiers, clickCount });
    await sleep(60);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button, modifiers, clickCount });
    await sleep(250);
  };
  const key = async (k) => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: 27 });
    await sleep(150);
  };
  const near = (a, b) => Math.abs(a - b) <= 1;
  const inside = (m) => m && m.left >= 8 && m.top >= 8 && m.right <= m.w - 8 && m.bottom <= m.h - 8;
  const fromButton = async (sel, testId) => {
    const p = await at(sel, 60);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await sleep(150);
    const b = await evaluate(`(() => { const r = document.querySelector('${sel} [data-testid="${testId}"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await mouse(b);
    const m = await menu();
    await key('Escape');
    return m;
  };

  await viewport(1300, 760);
  await until(`!!document.querySelector('${row('D')}')`, 'sidebar rows', 20_000);
  await until(`document.querySelector('.sidebar .thread-row.active')?.dataset.threadId === 'A'`, 'A is open');
  await evaluate(`document.getElementById('splash')?.remove(), 1`);

  // ---- mouse ----
  const buttonB = await fromButton(row('B'), 'sidebar-thread-more');
  check('⋮ still opens the menu under its button', buttonB?.n === 1 && inside(buttonB), buttonB);
  let p = await at(row('B'), 70);
  await mouse(p, 'right');
  let m = await menu();
  check('right click on a session opens its menu', m?.n === 1 && (await openRow()) === 'B', m);
  check('… with exactly the items of the ⋮', JSON.stringify(m?.items) === JSON.stringify(buttonB?.items) && m?.items.length >= 5, m?.items);
  check('… at the point of the click', m && near(m.left, p.x) && near(m.top, p.y), { m, p });
  check('… and does not open the session', (await active()) === 'A');
  await shot('right-click-session.png');

  const p2 = await at(row('B'), 30); // beside the open menu, not under it
  await mouse({ x: p2.x, y: p2.y + 4 }, 'right');
  m = await menu();
  check('a right click elsewhere on the row moves the menu there', m?.n === 1 && near(m.left, p2.x) && near(m.top, p2.y + 4), { m, p2 });
  p = await at(row('D'), 40);
  await mouse(p, 'right');
  m = await menu();
  check('a right click on another row: only that menu is open', m?.n === 1 && (await openRow()) === 'D' && near(m.left, p.x) && near(m.top, p.y), { m, p });
  await key('Escape');
  check('Escape closes it', (await menu()) === null);
  check('… and leaves no ⋮ showing on the row', await evaluate(`!document.querySelector('${row('D')}').contains(document.activeElement)`));
  await mouse(p, 'right');
  await mouse({ x: 900, y: 400 });
  check('a click elsewhere closes it', (await menu()) === null);
  await mouse(await at(row('B'), 100), 'right');
  const beside = await at(row('D'), 20); // left of the menu
  await mouse(beside);
  check('a click on another row only closes it', (await menu()) === null && (await active()) === 'A', await active());
  await mouse(beside);
  check('… the next click opens that session', (await active()) === 'D');
  await mouse(await at(row('A'), 60));
  await mouse(await at(row('B'), 100), 'right');
  await mouse(await at('.sidebar .nav-item:nth-child(2)', 30));
  await sleep(900);
  check('a click on a button closes it and works (Search)', (await menu()) === null && (await evaluate(`!!document.querySelector('.search-input')`)));
  await key('Escape');
  await until(`!document.querySelector('.search-input')`, 'Search closed');

  const buttonP = await fromButton(head('p1'), 'sidebar-project-more');
  const folded = () => evaluate(`document.querySelector('.sidebar [data-project-id="p1"]').dataset.open`);
  const wasOpen = await folded();
  p = await at(head('p1'), 90);
  await mouse(p, 'right');
  m = await menu();
  check('right click on a project opens its menu', m?.n === 1 && (await openRow()) === 'p1' && near(m.left, p.x) && near(m.top, p.y), { m, p });
  check('… with exactly the items of the ⋮', JSON.stringify(m?.items) === JSON.stringify(buttonP?.items) && m?.items.length >= 4, m?.items);
  check('… and does not fold it', (await folded()) === wasOpen);
  await shot('right-click-project.png');
  await key('Escape');

  // The last row that is on screen: the menu opens upwards, its corner still at the pointer.
  const low = await evaluate(`(() => { const box = document.querySelector('.sidebar-scroll').getBoundingClientRect(); const r = [...document.querySelectorAll('.sidebar [data-testid="sidebar-thread"]')].filter((e) => e.getBoundingClientRect().bottom <= box.bottom).pop(); const b = r.getBoundingClientRect(); return { id: r.dataset.threadId, x: Math.round(b.left + 60), y: Math.round(b.top + b.height / 2) }; })()`);
  await viewport(1300, Math.max(420, low.y + 40));
  const lowNow = await evaluate(`(() => { const r = [...document.querySelectorAll('.sidebar [data-testid="sidebar-thread"]')].filter((e) => e.getBoundingClientRect().bottom <= document.querySelector('.sidebar-scroll').getBoundingClientRect().bottom).pop(); const b = r.getBoundingClientRect(); return { id: r.dataset.threadId, x: Math.round(b.left + 60), y: Math.round(b.top + b.height / 2) }; })()`);
  await mouse(lowNow, 'right');
  m = await menu();
  check('near the bottom it opens upwards from the point, on the screen', m && (near(m.bottom, lowNow.y) || m.bottom <= m.h - 8) && near(m.left, lowNow.x) && inside(m) && (await openRow()) === lowNow.id, { m, lowNow });
  await shot('right-click-bottom.png');
  await key('Escape');
  await viewport(1300, 760);

  p = await at(row('D'), 60);
  await mouse(p, 'right');
  await mouse(await at('[data-testid="sidebar-thread-move-into"]', 30));
  m = await menu();
  check('"Move into…" opens its list at the same point', m && near(m.left, p.x) && inside(m) && m.items.includes('Alpha main'), m && { ...m, items: m.items.length });
  await key('Escape');

  if (process.platform === 'darwin') {
    p = await at(row('D'), 80);
    await mouse(p, 'left', 2);
    m = await menu();
    const opened = await active();
    check('⌃-click opens the menu and not the session', m?.n === 1 && near(m.left, p.x) && opened === 'A', { m: m && { left: m.left, top: m.top }, p, opened });
    await key('Escape');
  }

  p = await at(row('D'), 60);
  await mouse(p, 'right');
  await evaluate(`(() => { const d = document.createElement('div'); d.id = 'other'; d.style.cssText = 'position:fixed;left:700px;top:100px;width:100px;height:100px;overflow:auto;pointer-events:none'; d.innerHTML = '<div style="height:900px"></div>'; document.body.append(d); d.scrollTop = 300; return 1; })()`);
  await sleep(300);
  check('another list scrolling (an answer streaming in) leaves it open', (await menu())?.n === 1);
  await evaluate(`document.getElementById('other').remove(), document.querySelector('.sidebar-scroll').scrollBy(0, 60), 1`);
  await sleep(300);
  check('the sidebar scrolling closes it', (await menu()) === null);
  await evaluate(`document.querySelector('.sidebar-scroll').scrollTop = 0, 1`);

  p = await at(row('D'), 60);
  await mouse(p, 'right');
  await mouse(await at('[data-testid="sidebar-thread-rename"]', 30));
  check('an item works: Rename', await evaluate(`document.activeElement?.classList.contains('rename-input')`));
  await mouse(await at(`${row('D')} .rename-input`, 20), 'right');
  check('a right click in the rename field opens no row menu', (await menu()) === null);
  await key('Escape');
  check('… its title is unchanged', (await evaluate(`document.querySelector('${row('D')} .title')?.textContent`)) === 'Delta main');
  await mouse(await at(row('D'), 60), 'right');
  check('after renaming, the row opens its menu again', (await menu())?.n === 1);
  await key('Escape');

  const dragStart = (sel, prep = '') => evaluate(`(() => { const e = document.querySelector('${sel}'); ${prep} const ev = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }); e.dispatchEvent(ev); e.dispatchEvent(new DragEvent('dragend', { bubbles: true })); return ev.defaultPrevented; })()`);
  const down = (type) => `e.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: '${type}', isPrimary: true }));`;
  check('dragging a row with the mouse still starts', (await dragStart(row('D'), down('mouse'))) === false);
  await mouse(await at(row('D'), 60));
  check('a plain click still opens the session', (await active()) === 'D');
  await mouse(await at(row('A'), 60));
  check('… and back', (await active()) === 'A');
  await mouse(await at(head('p1'), 90));
  check('a plain click still folds the project', (await folded()) !== wasOpen);
  await mouse(await at(head('p1'), 90));

  // ---- finger (phone layout) ----
  await viewport(393, 852, true);
  if (!(await evaluate(`!!document.querySelector('.sb-toggle-float')`))) await key('Escape'); // the right panel is a sheet over it
  await until(`!!document.querySelector('.sb-toggle-float')`, 'the sidebar button');
  await evaluate(`document.querySelector('.sb-toggle-float').click(), 1`);
  await until(`!!document.querySelector('.sidebar.is-drawer.drawer-open')`, 'the drawer');
  await sleep(500);
  const touch = (type, ...points) => send('Input.dispatchTouchEvent', { type, touchPoints: points.map((q, i) => ({ x: q.x, y: q.y, id: i })) });
  const drawer = () => evaluate(`!!document.querySelector('.sidebar.is-drawer.drawer-open')`);
  const tip = () => evaluate(`!!document.querySelector('.app-tooltip.visible')`);

  p = await at(row('B'), 110);
  await touch('touchStart', p);
  await sleep(250);
  check('finger: nothing after a quarter of a second', (await menu()) === null);
  await sleep(1300);
  m = await menu();
  check('finger: holding a session opens its menu while it is still down', m?.n === 1 && (await openRow()) === 'B', m);
  check('… at the point, on the screen', m && inside(m) && (near(m.left, p.x) || near(m.right, p.x) || m.right === m.w - 8) && (near(m.top, p.y) || near(m.bottom, p.y)), { m, p });
  await touch('touchMove', { x: p.x + 2, y: p.y + 30 });
  await touch('touchMove', { x: p.x + 2, y: p.y + 60 });
  await sleep(200);
  check('… moving the finger then does not scroll it away', (await menu())?.n === 1);
  await touch('touchEnd');
  await sleep(700);
  check('… letting go leaves it open', (await menu())?.n === 1);
  check('… and opens nothing', (await active()) === 'A' && (await drawer()));
  check('… no tooltip over it', !(await tip()));
  await shot('hold-session.png');
  const item = await at('[data-testid="sidebar-thread-rename"]', 40);
  await touch('touchStart', item);
  await touch('touchEnd');
  await sleep(500);
  check('… a tap on an item works', await evaluate(`document.activeElement?.classList.contains('rename-input')`));
  check('… the rename field is big enough that an iPhone does not zoom', await evaluate(`parseFloat(getComputedStyle(document.querySelector('.rename-input')).fontSize) >= 16`));
  await evaluate(`document.activeElement.blur(), 1`); // Escape would close the drawer
  await sleep(200);

  await touch('touchStart', await at(row('B'), 150));
  await sleep(1500);
  await touch('touchEnd');
  await sleep(400);
  const other = await at(row('D'), 20);
  const covered = await menu();
  await touch('touchStart', other);
  await touch('touchEnd');
  await sleep(600);
  check('finger: a tap on another row only closes the menu', covered && (await menu()) === null && (await active()) === 'A' && (await drawer()), { covered: covered && covered.left, other });

  p = await at(head('p1'), 120);
  const wasOpen2 = await folded();
  await touch('touchStart', p);
  await sleep(1500);
  m = await menu();
  await touch('touchEnd');
  await sleep(600);
  check('finger: holding a project opens its menu and does not fold it', m?.n === 1 && inside(m) && (await menu())?.n === 1 && (await openRow()) === 'p1' && (await folded()) === wasOpen2, m);
  await shot('hold-project.png');
  await key('Escape');

  p = await at(row('D'), 110);
  await touch('touchStart', p);
  await sleep(120);
  await touch('touchMove', { x: p.x, y: p.y - 40 });
  await touch('touchMove', { x: p.x, y: p.y - 90 });
  await sleep(1500);
  const scrolled = await evaluate(`document.querySelector('.sidebar-scroll').scrollTop`);
  check('finger: scrolling the list opens no menu', (await menu()) === null && scrolled > 20, { scrolled });
  await touch('touchEnd');
  await sleep(400);
  await evaluate(`document.querySelector('.sidebar-scroll').scrollTop = 0, 1`);
  await sleep(200);

  p = await at(row('D'), 110);
  await touch('touchStart', p, { x: p.x + 40, y: p.y + 5 });
  await sleep(1500);
  check('finger: two fingers open no menu', (await menu()) === null);
  await touch('touchEnd');
  await sleep(400);

  check('finger: a held row is not dragged', (await dragStart(row('D'), down('touch'))) === true);
  await evaluate(`window.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', isPrimary: true })), 1`);
  await sleep(900);
  check('… and a lifted finger opens no menu later', (await menu()) === null);

  p = await at(row('D'), 110);
  await touch('touchStart', p);
  await sleep(60);
  await touch('touchEnd');
  await sleep(600);
  check('finger: a tap still opens the session', (await active()) === 'D');
  check('no page errors', errors.length === 0, errors.length ? errors : undefined);
} catch (e) {
  failed++;
  console.log(`FAIL  ${e.stack}`);
} finally {
  app.kill('SIGKILL');
  await sleep(500);
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
