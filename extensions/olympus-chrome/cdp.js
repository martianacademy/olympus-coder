/**
 * Olympus Coder Browser — Chrome DevTools Protocol (`chrome.debugger`) controller.
 * Provides authentic OS-grade mouse/keyboard input (works on React, Shadow DOM, Canvas, SPAs)
 * plus live console error and failed network request capture per tab, with safe graceful fallback.
 */

const MAX_LOG_ITEMS = 60;

/** @type {Map<number, { attached: boolean, console: string[], network: string[], requests: Map<string, { method: string, url: string }> }>} */
const tabs = new Map();

let pageOpensWindow = () => {};

/** `fn(tabId, url)` is called when a page the agent works in opens a tab or window (link, window.open). */
export function onPageOpensWindow(fn) {
  pageOpensWindow = fn;
}

function tabState(tabId) {
  let st = tabs.get(tabId);
  if (!st) {
    st = { attached: false, console: [], network: [], requests: new Map(), foreign: new Set() };
    tabs.set(tabId, st);
  }
  return st;
}

function pushBounded(arr, item) {
  arr.push(item);
  if (arr.length > MAX_LOG_ITEMS) arr.splice(0, arr.length - MAX_LOG_ITEMS);
}

const SPECIAL_KEYS = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
};

const COMMAND_TIMEOUT_MS = 6000;
const IS_MAC = /Mac/i.test(navigator.userAgentData?.platform || navigator.platform || '');

// ── JavaScript dialogs (confirm, prompt, "Leave site?"). They freeze the page until answered. Apps that have the
// browser_dialog tool get to answer; for older ones, and after five minutes, the answer is No.
const DIALOG_HOLD_MS = 300_000;
/** `go`: the question is ours, asked before Chrome could; it does what the agent wanted once the answer is Leave. */
/** @type {Map<number, { id: string, type: string, message: string, url: string, defaultPrompt: string, timer: any, go?: () => Promise<any> }>} */
const dialogs = new Map();
const dialogWaiters = new Map();
/** Alerts closed for the page that the agent has not been told about yet. */
const alerts = new Map();
let agentAnswersDialogs = false;

export function setAgentAnswersDialogs(on) {
  agentAnswersDialogs = on;
}

/** Thrown when a step is cut short by a dialog: the step itself was done. */
export class DialogOpened extends Error {}

export function dialogText(tabId) {
  const d = dialogs.get(tabId);
  if (!d) return '';
  const what = d.type === 'beforeunload' ? 'The page asks "Leave site? Changes you made may not be saved." (accept = leave, dismiss = stay)' : `The page shows a ${d.type} box: "${d.message.slice(0, 300)}"${d.type === 'prompt' && d.defaultPrompt ? ` (default "${d.defaultPrompt.slice(0, 60)}")` : ''}`;
  return `${what}. Answer it with browser_dialog; ${d.go ? 'nothing else goes on in this tab' : 'the page is frozen'} until then.`;
}

/** Rejects with DialogOpened as soon as a dialog opens in the tab, so nothing waits on the frozen page. */
export function untilDialog(tabId, promise) {
  if (dialogs.has(tabId)) return Promise.reject(new DialogOpened(dialogText(tabId)));
  let stop;
  const opened = new Promise((_, reject) => {
    stop = () => reject(new DialogOpened(dialogText(tabId)));
    if (!dialogWaiters.has(tabId)) dialogWaiters.set(tabId, new Set());
    dialogWaiters.get(tabId).add(stop);
  });
  opened.catch(() => {});
  return Promise.race([promise, opened]).finally(() => dialogWaiters.get(tabId)?.delete(stop));
}

/** Thrown when the page a step was working in is gone: a script in it never answers, and the next page is another one. */
export class PageLeft extends Error {}
const leaveWaiters = new Map();

/** Rejects with PageLeft shortly after the tab's page is replaced while `promise` is still open (attached tabs only). */
export function untilPageLeaves(tabId, promise) {
  let stop;
  let grace;
  const left = new Promise((_, reject) => {
    // What reached the new page answers at once; only what was lost with the old one is still open after this.
    stop = (url) => (grace ??= setTimeout(() => reject(new PageLeft(`The page moved on to ${url} while this was running, so it was not finished. Read the page again.`)), 300));
    if (!leaveWaiters.has(tabId)) leaveWaiters.set(tabId, new Set());
    leaveWaiters.get(tabId).add(stop);
  });
  left.catch(() => {});
  return Promise.race([promise, left]).finally(() => {
    clearTimeout(grace);
    leaveWaiters.get(tabId)?.delete(stop);
  });
}

let onLeaveBox = () => {};
/** Chrome puts a tab in front when its "Leave site?" box opens (no other box does). */
export function onLeaveBoxOpens(fn) {
  onLeaveBox = fn;
}

export const hasAlerts = (tabId) => alerts.has(tabId);
/** Told once: the caller passes them on. */
export function takeAlerts(tabId) {
  const list = alerts.get(tabId) || [];
  alerts.delete(tabId);
  return list.map((text) => `the page showed an alert: "${text}" (closed)`);
}

/** What the tab's open dialog says, or null. `id` is this very box, `url` the page (or frame) that opened it. */
export function dialogOf(tabId) {
  const d = dialogs.get(tabId);
  return d ? { id: d.id, type: d.type, message: d.message.slice(0, 500), url: d.url } : null;
}

/** Tabs whose "Leave site?" the user has just answered with Leave, until when. */
const leaving = new Map();
export const agentCanAnswer = () => agentAnswersDialogs;

/** Opens the "Leave site?" question without Chrome's box: the agent answers it like one, and `go` leaves. */
export function askToLeave(tabId, url, go) {
  const timer = setTimeout(() => dialogs.delete(tabId), DIALOG_HOLD_MS);
  dialogs.set(tabId, { id: crypto.randomUUID(), type: 'beforeunload', message: '', url, defaultPrompt: '', timer, go });
  return new DialogOpened(dialogText(tabId));
}

/**
 * The user agreed to leave: the page's own beforeunload handlers are taken off, or Chrome would open its box now. Back
 * after three seconds, in case the page is still there (the address was a download, say) and the user leaves it later.
 */
export async function muteLeaveQuestion(tabId) {
  const objectGroup = `oly-leave-${Date.now()}`;
  const { result: win } = await rawCommand(tabId, 'Runtime.evaluate', { expression: 'window', objectGroup }, 2000);
  const { listeners = [] } = await rawCommand(tabId, 'DOMDebugger.getEventListeners', { objectId: win.objectId }, 2000);
  const mine = listeners.filter((l) => l.type === 'beforeunload' && (l.originalHandler || l.handler)?.objectId);
  const args = mine.flatMap((l) => [{ objectId: (l.originalHandler || l.handler).objectId }, { value: l.useCapture }, { value: Boolean(l.once) }]);
  const call = (functionDeclaration, extra = []) => rawCommand(tabId, 'Runtime.callFunctionOn', { objectId: win.objectId, functionDeclaration, arguments: [...extra, ...args], objectGroup }, 2000);
  // The `onbeforeunload` handler is kept apart: what it returns counts, a listener's return value does not.
  const { result: on } = await call('function () { return this.onbeforeunload; }');
  const kept = on?.objectId ? { objectId: on.objectId } : { value: null };
  await call(`function (on, ...a) {
    this.onbeforeunload = null;
    for (let i = 0; i < a.length; i += 3) if (a[i] !== on) this.removeEventListener('beforeunload', a[i], a[i + 1]);
  }`, [kept]);
  setTimeout(() => {
    void call(`function (on, ...a) {
      if (on && !this.onbeforeunload) this.onbeforeunload = on;
      for (let i = 0; i < a.length; i += 3) if (a[i] !== on) this.addEventListener('beforeunload', a[i], { capture: a[i + 1], once: a[i + 2] });
    }`, [kept])
      .catch(() => {}) // the page is gone, as it should be
      .finally(() => void rawCommand(tabId, 'Runtime.releaseObjectGroup', { objectGroup }, 2000).catch(() => {}));
  }, 3000);
}

/** With `id`, answers only the box that was read: it may have closed since, and another one opened. */
export async function answerDialog(tabId, accept, text, id) {
  const d = dialogs.get(tabId);
  if (!d) return null;
  if (id && id !== d.id) throw new Error(`A different box is open now, so nothing was answered. ${dialogText(tabId)}`);
  clearTimeout(d.timer);
  dialogs.delete(tabId);
  if (d.go) {
    if (accept) {
      leaving.set(tabId, Date.now() + 3000);
      await d.go();
    }
    return d;
  }
  await rawCommand(tabId, 'Page.handleJavaScriptDialog', { accept, ...(accept && d.type === 'prompt' ? { promptText: text ?? d.defaultPrompt ?? '' } : {}) }, 4000);
  return d;
}

/** A frozen page never answers; give up with a clear reason instead of hanging until the app's own timeout. */
function rawCommand(tabId, method, params = {}, timeoutMs = COMMAND_TIMEOUT_MS) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The page did not answer within ${timeoutMs / 1000}s (it is busy or frozen). Wait and try again, or reload it.`)), timeoutMs);
  });
  return Promise.race([chrome.debugger.sendCommand({ tabId }, method, params), timeout]).finally(() => clearTimeout(timer));
}

function sendCommand(tabId, method, params = {}, timeoutMs = COMMAND_TIMEOUT_MS) {
  return untilDialog(tabId, rawCommand(tabId, method, params, timeoutMs));
}

// ── File pickers and downloads ──
const PICKER_HOLD_MS = 600_000; // as long as the app keeps the approval card for it
const pickers = new Map();
const pickerTimers = new Map();
const downloads = new Map();

/**
 * While the agent clicks, a file picker opens here instead of on the user's screen (where nobody could close it but
 * them). Off again right after, so the user's own clicks on "Upload" in that tab work as always.
 */
export async function withPickerHeld(tabId, fn) {
  pickers.delete(tabId);
  clearTimeout(pickerTimers.get(tabId)); // an earlier step must not switch it off under this one
  await rawCommand(tabId, 'Page.setInterceptFileChooserDialog', { enabled: true }, 1500).catch(() => {});
  try {
    return await fn();
  } finally {
    clearTimeout(pickerTimers.get(tabId));
    pickerTimers.set(
      tabId,
      setTimeout(() => void rawCommand(tabId, 'Page.setInterceptFileChooserDialog', { enabled: false }, 1500).catch(() => {}), 700),
    );
  }
}

export function openPicker(tabId) {
  const p = pickers.get(tabId);
  return p && Date.now() - p.at < PICKER_HOLD_MS ? p : null;
}

/** Where the open picker's field is (it can be in a frame), or null. The browser says it, not the page. */
export async function pickerPlace(tabId) {
  const p = openPicker(tabId);
  if (!p) return null;
  const { frameTree } = await sendCommand(tabId, 'Page.getFrameTree');
  const find = (node) => (node.frame.id === p.frameId ? node.frame : (node.childFrames || []).map(find).find(Boolean));
  const frame = find(frameTree);
  if (openPicker(tabId) !== p) return null; // another one opened, or the page moved on, while we asked
  return { target: `picker:${p.id}`, origin: String(frame?.securityOrigin || ''), url: String(frame?.url || ''), framed: !frame || Boolean(frame.parentId) };
}

/** Puts files into the input whose picker the agent's click opened (it may not even be in the page). */
export async function fillPicker(tabId, files) {
  const p = openPicker(tabId);
  if (!p) return { ok: false, error: 'No file picker is open. Pass the ref of the file field or drop area.' };
  if (files.length > 1 && p.mode !== 'selectMultiple') return { ok: false, error: 'This file field takes one file.' };
  const { object } = await sendCommand(tabId, 'DOM.resolveNode', { backendNodeId: p.backendNodeId });
  const call = (functionDeclaration, args = []) =>
    sendCommand(tabId, 'Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration, arguments: args.map((value) => ({ value })), returnByValue: true }, 15_000);
  await call('function () { this.__olyParts = []; }');
  for (const f of files) {
    await call('function (name, type) { this.__olyParts.push({ name, type, bytes: [] }); }', [f.name, f.type]);
    for (const part of f.parts) await call('function (b64) { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); this.__olyParts.at(-1).bytes.push(u); }', [part]);
  }
  const res = await call(`function () {
    const dt = new DataTransfer();
    for (const f of this.__olyParts) dt.items.add(new File(f.bytes, f.name, { type: f.type }));
    delete this.__olyParts;
    this.files = dt.files;
    this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    this.dispatchEvent(new Event('change', { bubbles: true }));
    return [...this.files].map((f) => f.name);
  }`);
  pickers.delete(tabId);
  if (res.exceptionDetails) return { ok: false, error: 'The page did not take the file.' };
  return { ok: true, how: 'attached', names: res.result?.value || [] };
}

/** Downloads this tab started at or after `since`. */
export function tabDownloads(tabId, since = 0) {
  return (downloads.get(tabId) || []).filter((d) => d.at >= since);
}

// Focus emulation keeps a hidden tab rendering at full speed. Thirty agent tabs took 3.5 CPU cores, so only the ones
// used last keep it; the others rest like any background tab until the agent uses them again.
const MAX_AWAKE = 4;
const REST_AFTER_MS = 4000;
/** @type {Map<number, number>} tab → last use, the latest last */
const awake = new Map();
/** @type {Map<number, number>} tab → calls working in it right now */
const working = new Map();
let restTimer = null;
let onRest = () => {};
export function onTabRests(fn) {
  onRest = fn;
}

async function keepAwake(tabId) {
  awake.delete(tabId);
  awake.set(tabId, Date.now());
  const st = tabState(tabId);
  if (st.resting) {
    st.resting = false;
    await rawCommand(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }, 2500).catch(() => {});
  }
  restOthers();
}

/** Keeps the tab awake while `fn` works in it, however many others are used meanwhile. */
export async function whileWorking(tabId, fn) {
  working.set(tabId, (working.get(tabId) || 0) + 1);
  try {
    return await fn();
  } finally {
    const left = working.get(tabId) - 1;
    if (left > 0) working.set(tabId, left);
    else working.delete(tabId);
    if (awake.has(tabId)) awake.set(tabId, Date.now());
  }
}

function restOthers() {
  clearTimeout(restTimer);
  restTimer = awake.size > MAX_AWAKE ? setTimeout(restOthers, REST_AFTER_MS) : null;
  for (const [id, used] of [...awake].slice(0, Math.max(0, awake.size - MAX_AWAKE))) {
    if (Date.now() - used < REST_AFTER_MS || working.has(id) || dialogs.has(id)) continue;
    awake.delete(id);
    const other = tabState(id);
    if (!other.attached) continue;
    other.resting = true;
    onRest(id);
    void rawCommand(id, 'Emulation.setFocusEmulationEnabled', { enabled: false }, 2500).catch(() => {});
  }
}

export async function ensureCdpAttached(tabId) {
  if (!chrome.debugger) return false;
  const ok = await attachCdp(tabId);
  if (ok) await keepAwake(tabId);
  return ok;
}

async function attachCdp(tabId) {
  const st = tabState(tabId);
  if (st.attached) return true;
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    st.attached = true;
    await Promise.allSettled([
      rawCommand(tabId, 'Runtime.enable', {}, 2500),
      rawCommand(tabId, 'Log.enable', {}, 2500),
      rawCommand(tabId, 'Network.enable', { maxPostDataSize: 0 }, 2500),
      rawCommand(tabId, 'Page.enable', {}, 2500),
      // The agent works in background tabs while the user uses another one. A hidden tab runs no animation
      // frames, so each mouseMoved waited ~5s for its ack (measured 5003ms; 8ms with this on) and the page's
      // own focus-dependent code misbehaved. Focus emulation keeps the tab rendering and focused until detach.
      rawCommand(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }, 2500),
    ]);
    return true;
  } catch (e) {
    const msg = String(e?.message || e);
    if (msg.includes('Already attached')) {
      st.attached = true;
      return true;
    }
    return false;
  }
}

export async function detachCdpTab(tabId) {
  const st = tabs.get(tabId);
  if (!st?.attached) return;
  if (dialogs.has(tabId)) return; // answered, or given up on, first
  st.attached = false;
  st.resting = false;
  awake.delete(tabId);
  try {
    await chrome.debugger.detach({ tabId });
  } catch {}
}

export async function detachAllCdp() {
  const ids = [...tabs.keys()];
  await Promise.allSettled(ids.map((id) => detachCdpTab(id)));
}

export function getTabDiagnostics(tabId, opts = {}) {
  const st = tabs.get(tabId);
  if (!st) return { console: [], network: [] };
  return {
    console: opts.console ? st.console.slice(-30) : [],
    network: opts.network ? st.network.slice(-30) : [],
  };
}

const MAX_SHOT_WIDTH = 1568; // wider pictures are shrunk by the models themselves, which breaks x,y
const MAX_SHOT_HEIGHT = 7800;

/**
 * Screenshot through CDP: renders a fresh frame even when the tab is in the background or its window is covered
 * (captureVisibleTab then returns the last frame Chrome happened to paint, which can be stale). One picture pixel is
 * one CSS pixel (what x,y mean) unless `scale` says otherwise. `clip` = part of the page, in page coordinates. `dpr`
 * includes the user's page zoom; Chrome takes the area in unzoomed pixels.
 * Null on failure.
 */
export async function cdpScreenshot(tabId, { fullPage = false, clip, dpr = 1, zoom = 1 } = {}) {
  if (!(await ensureCdpAttached(tabId))) return null;
  try {
    const m = await sendCommand(tabId, 'Page.getLayoutMetrics');
    const view = m.cssVisualViewport || m.cssLayoutViewport;
    const size = m.cssContentSize;
    let area = { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight };
    let scale = Math.min(1, MAX_SHOT_WIDTH / area.width);
    let cut = false;
    if (fullPage) {
      area = { x: 0, y: 0, width: Math.max(size.width, view.clientWidth), height: size.height };
      scale = Math.min(1, MAX_SHOT_WIDTH / area.width);
      cut = area.height * scale > MAX_SHOT_HEIGHT;
      if (cut) area.height = Math.floor(MAX_SHOT_HEIGHT / scale);
    } else if (clip) {
      area = clip;
      scale = Math.max(0.2, Math.min(3, MAX_SHOT_WIDTH / area.width)); // zoomed in, to read small print
    }
    const res = await sendCommand(
      tabId,
      'Page.captureScreenshot',
      { format: 'jpeg', quality: 80, fromSurface: true, captureBeyondViewport: fullPage || Boolean(clip), clip: { x: area.x * zoom, y: area.y * zoom, width: area.width * zoom, height: area.height * zoom, scale: scale / dpr } },
      12_000,
    );
    if (!res?.data) return null;
    return { dataUrl: `data:image/jpeg;base64,${res.data}`, width: Math.round(area.width * scale), height: Math.round(area.height * scale), scale, cut, area, view: { x: view.pageX, y: view.pageY }, part: fullPage ? 'full page' : clip ? 'element' : 'viewport' };
  } catch (e) {
    if (e instanceof DialogOpened) throw e;
    return null;
  }
}

const mouse = (tabId, type, x, y, rest = {}) => sendCommand(tabId, 'Input.dispatchMouseEvent', { type, x: Math.round(x), y: Math.round(y), ...rest });
const BUTTON_BITS = { left: 1, right: 2, middle: 4 };

export async function cdpMove(tabId, x, y, modifiers = 0) {
  if (!(await ensureCdpAttached(tabId))) return false;
  await mouse(tabId, 'mouseMoved', x, y, { button: 'none', buttons: 0, modifiers });
  return true;
}

export async function cdpClick(tabId, x, y, { button = 'left', count = 1, modifiers = 0, holdMs = 45 } = {}) {
  if (!(await ensureCdpAttached(tabId))) return false;
  await mouse(tabId, 'mouseMoved', x, y, { modifiers });
  for (let n = 1; n <= count; n++) {
    await mouse(tabId, 'mousePressed', x, y, { button, buttons: BUTTON_BITS[button], clickCount: n, modifiers });
    await new Promise((r) => setTimeout(r, holdMs));
    await mouse(tabId, 'mouseReleased', x, y, { button, buttons: 0, clickCount: n, modifiers });
  }
  return true;
}

export async function cdpWheel(tabId, x, y, deltaX, deltaY, modifiers = 0) {
  if (!(await ensureCdpAttached(tabId))) return false;
  const steps = Math.max(1, Math.min(12, Math.ceil(Math.max(Math.abs(deltaX), Math.abs(deltaY)) / 240)));
  await mouse(tabId, 'mouseMoved', x, y, { modifiers });
  for (let i = 0; i < steps; i++) {
    await mouse(tabId, 'mouseWheel', x, y, { deltaX: deltaX / steps, deltaY: deltaY / steps, modifiers });
    await new Promise((r) => setTimeout(r, 16));
  }
  return true;
}

/**
 * Press, move along the points, release. A draggable element (HTML drag and drop) would start the system's own drag
 * with the user's real mouse, so that is intercepted and the drop is delivered to the page instead.
 */
export async function cdpDrag(tabId, points, modifiers = 0) {
  if (!(await ensureCdpAttached(tabId))) return null;
  const st = tabState(tabId);
  st.drag = null;
  await sendCommand(tabId, 'Input.setInterceptDrags', { enabled: true });
  const held = { button: 'left', buttons: 1, modifiers };
  const [start, ...rest] = points;
  const end = points.at(-1);
  let down = false;
  try {
    await mouse(tabId, 'mouseMoved', start.x, start.y, { modifiers });
    await mouse(tabId, 'mousePressed', start.x, start.y, { ...held, clickCount: 1 });
    down = true;
    await new Promise((r) => setTimeout(r, 60));
    let from = start;
    for (const to of rest) {
      const n = Math.max(4, Math.min(24, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / (rest.length > 1 ? 24 : 14))));
      for (let i = 1; i <= n; i++) {
        const x = from.x + ((to.x - from.x) * i) / n;
        const y = from.y + ((to.y - from.y) * i) / n;
        if (!st.drag) await mouse(tabId, 'mouseMoved', x, y, held);
        else await sendCommand(tabId, 'Input.dispatchDragEvent', { type: 'dragOver', x: Math.round(x), y: Math.round(y), data: st.drag, modifiers });
        await new Promise((r) => setTimeout(r, 12));
      }
      from = to;
    }
    await new Promise((r) => setTimeout(r, 80));
    if (st.drag) {
      const at = { x: Math.round(end.x), y: Math.round(end.y), data: st.drag, modifiers };
      await sendCommand(tabId, 'Input.dispatchDragEvent', { type: 'dragEnter', ...at });
      await sendCommand(tabId, 'Input.dispatchDragEvent', { type: 'dragOver', ...at });
      await new Promise((r) => setTimeout(r, 60));
      await sendCommand(tabId, 'Input.dispatchDragEvent', { type: 'drop', ...at });
    }
    await mouse(tabId, 'mouseReleased', end.x, end.y, { button: 'left', buttons: 0, clickCount: 1, modifiers });
    down = false;
    return st.drag ? 'drop' : 'move';
  } finally {
    if (down) await rawCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(end.x), y: Math.round(end.y), button: 'left', buttons: 0, clickCount: 1 }, 1500).catch(() => {});
    st.drag = null;
    await rawCommand(tabId, 'Input.setInterceptDrags', { enabled: false }, 1500).catch(() => {});
  }
}

/**
 * Inserts the text in ONE step, so all of it lands in the focused field. Typing it in bursts looked nicer but put the
 * rest into another field when the page moved focus after the first burst (a box that appears and takes focus).
 * `segmented` fields (one box per digit) want exactly that focus move, so only those are typed key by key.
 */
export async function cdpType(tabId, text, { segmented = false } = {}) {
  if (!(await ensureCdpAttached(tabId))) return false;
  const str = String(text ?? '');
  if (!str) return true;
  if (!segmented) {
    // With a key event before and after, as an input method does: suggestion boxes and counters listen for those.
    const last = str.at(-1);
    const key = /[a-z0-9]/i.test(last) ? keySpec(last) : { key: 'Process', code: '', keyCode: 229 };
    await keyEvent(tabId, 'rawKeyDown', { key: 'Process', code: '', keyCode: 229 });
    await sendCommand(tabId, 'Input.insertText', { text: str });
    await keyEvent(tabId, 'keyUp', key);
    return true;
  }
  for (const ch of str) {
    await sendCommand(tabId, 'Input.insertText', { text: ch });
    await new Promise((r) => setTimeout(r, 30));
  }
  return true;
}

const MODIFIERS = { alt: 1, option: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 };

/** Splits "Control+Shift+A" / "Meta+Enter" into a CDP modifier bitmask and the main key. */
export function parseKeyCombo(combo) {
  const parts = String(combo || 'Enter').split('+').map((p) => p.trim());
  let modifiers = 0;
  while (parts.length > 1 && MODIFIERS[parts[0].toLowerCase()] !== undefined) modifiers |= MODIFIERS[parts.shift().toLowerCase()];
  return { modifiers, key: parts.join('+') || '+' };
}

function keySpec(key) {
  return (
    SPECIAL_KEYS[key] || {
      key,
      code: key.length === 1 ? (/[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : /\d/.test(key) ? `Digit${key}` : '') : key,
      keyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : Number(/^F(\d{1,2})$/.exec(key)?.[1] || 0) + (/^F\d{1,2}$/.test(key) ? 111 : 0),
      text: key.length === 1 ? key : undefined,
    }
  );
}

function keyEvent(tabId, type, spec, modifiers = 0, rest = {}) {
  return sendCommand(tabId, 'Input.dispatchKeyEvent', {
    type,
    modifiers,
    key: spec.key,
    code: spec.code,
    windowsVirtualKeyCode: spec.keyCode,
    nativeVirtualKeyCode: spec.keyCode,
    ...rest,
  });
}

// On a Mac the editing shortcuts live in the system menus, not in the page: a bare Cmd+A key event does nothing. These
// tell Chrome which editing command the keys mean (the same list browser test tools use). Shift extends the selection.
const MAC_COMMANDS = {
  'meta+a': 'selectAll', 'meta+c': 'copy', 'meta+x': 'cut', 'meta+v': 'paste', 'meta+z': 'undo', 'meta+shift+z': 'redo',
  'meta+b': 'toggleBold', 'meta+i': 'toggleItalic', 'meta+u': 'toggleUnderline',
  'meta+backspace': 'deleteToBeginningOfLine', 'alt+backspace': 'deleteWordBackward', 'alt+delete': 'deleteWordForward',
  'meta+arrowleft': 'moveToBeginningOfLine', 'meta+arrowright': 'moveToEndOfLine', 'meta+arrowup': 'moveToBeginningOfDocument', 'meta+arrowdown': 'moveToEndOfDocument',
  'alt+arrowleft': 'moveWordLeft', 'alt+arrowright': 'moveWordRight', 'alt+arrowup': 'moveParagraphBackward', 'alt+arrowdown': 'moveParagraphForward',
  home: 'moveToBeginningOfLine', end: 'moveToEndOfLine',
};

function macCommand(modifiers, key) {
  const k = key.toLowerCase();
  const name = `${modifiers & 4 ? 'meta+' : ''}${modifiers & 1 ? 'alt+' : ''}${modifiers & 8 ? 'shift+' : ''}${k}`;
  if (MAC_COMMANDS[name]) return MAC_COMMANDS[name];
  const plain = MAC_COMMANDS[name.replace('shift+', '')];
  return modifiers & 8 && plain?.startsWith('move') ? `${plain}AndModifySelection` : undefined;
}

/** One key or combination; `repeat` times, or held down for `holdMs` (with key repeat, as a real key does). */
export async function cdpPress(tabId, keyName, { repeat = 1, holdMs = 0 } = {}) {
  if (!(await ensureCdpAttached(tabId))) return false;
  let { modifiers, key } = parseKeyCombo(keyName);
  if (key.length === 1 && modifiers & 8) key = key.toUpperCase();
  // Cmd is the Mac name of the shortcut key; elsewhere it is Ctrl.
  if (!IS_MAC && modifiers & 4) modifiers = (modifiers & ~4) | 2;
  const spec = keySpec(key);
  // With Ctrl/Alt/Meta held the key is a shortcut, not typed text.
  const text = spec.text && !(modifiers & 7) ? spec.text : undefined;
  const command = IS_MAC ? macCommand(modifiers, key) : undefined;
  const rest = { ...(text ? { text, unmodifiedText: text } : {}), ...(command ? { commands: [command] } : {}) };
  const down = (more = {}) => keyEvent(tabId, text ? 'keyDown' : 'rawKeyDown', spec, modifiers, { ...rest, ...more });
  for (let i = 0; i < repeat; i++) {
    await down();
    if (holdMs) {
      const until = Date.now() + holdMs;
      await new Promise((r) => setTimeout(r, Math.min(holdMs, 350)));
      while (Date.now() < until) {
        await down({ autoRepeat: true });
        await new Promise((r) => setTimeout(r, 40));
      }
    } else await new Promise((r) => setTimeout(r, 25));
    await keyEvent(tabId, 'keyUp', spec, modifiers);
  }
  return true;
}

const isExtension = (url) => /^[a-z-]*extension:\/\//i.test(url || '');
/**
 * Logged (or requested) by one of the user's other extensions, not by the page. A page function that went through an
 * extension's wrapper still counts as the page's: some of its frames are the page's own.
 */
function byExtension(st, { executionContextId, stackTrace, url } = {}) {
  const frames = (stackTrace?.callFrames || []).filter((f) => f.url);
  if (frames.length) return frames.every((f) => isExtension(f.url));
  return isExtension(url) || st.foreign.has(executionContextId);
}

if (chrome.debugger) {
  chrome.debugger.onEvent.addListener((source, method, params) => {
    const tabId = source.tabId;
    if (typeof tabId !== 'number') return;
    const st = tabState(tabId);

    if (method === 'Runtime.executionContextCreated') {
      if (isExtension(params?.context?.origin)) st.foreign.add(params.context.id);
    } else if (method === 'Runtime.executionContextsCleared') {
      st.foreign.clear();
    } else if (method === 'Runtime.consoleAPICalled') {
      const level = params?.type || 'log';
      if (/^(endGroup|clear|profile|profileEnd)$/.test(level) || byExtension(st, params)) return;
      const args = (params?.args || [])
        .map((a) => a.value ?? a.description ?? a.type ?? '')
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 260);
      if (args) pushBounded(st.console, `[${level}] ${args}`);
    } else if (method === 'Runtime.exceptionThrown') {
      const details = params?.exceptionDetails;
      if (byExtension(st, details)) return;
      const text = details?.exception?.description || details?.text || 'Uncaught exception';
      pushBounded(st.console, `[exception] ${String(text).replace(/\s+/g, ' ').slice(0, 260)}`);
    } else if (method === 'Log.entryAdded') {
      const entry = params?.entry;
      if (byExtension(st, entry) || st.requests.get(entry?.networkRequestId)?.foreign) return;
      if (entry?.text) pushBounded(st.console, `[${entry.level || 'log'}] ${String(entry.text).slice(0, 260)}${entry.source === 'network' && entry.url ? ` (${String(entry.url).slice(0, 180)})` : ''}`);
    } else if (method === 'Page.javascriptDialogOpening') {
      // A JS dialog freezes the page (every later step would time out). An alert is just acknowledged; the agent
      // answers the others, so it never confirms something without having read it.
      const type = params?.type || 'dialog';
      const message = String(params?.message || '');
      const accept = type === 'alert';
      if (type === 'beforeunload') onLeaveBox(tabId);
      const log = (how) => pushBounded(st.console, `[dialog] ${type}: "${message.slice(0, 200)}" → ${how}`);
      const agreed = type === 'beforeunload' && Date.now() < (leaving.get(tabId) || 0);
      if (agreed) {
        void rawCommand(tabId, 'Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
        log('Leave (already agreed)');
      } else if (accept || !agentAnswersDialogs) {
        void rawCommand(tabId, 'Page.handleJavaScriptDialog', { accept }).catch(() => {});
        log(accept ? 'OK' : 'dismissed (Cancel)');
        if (accept) alerts.set(tabId, [...(alerts.get(tabId) || []), message.slice(0, 200)].slice(-5));
      } else {
        const timer = setTimeout(() => {
          log('nobody answered, dismissed (Cancel)');
          void answerDialog(tabId, false).catch(() => {});
        }, DIALOG_HOLD_MS);
        dialogs.set(tabId, { id: crypto.randomUUID(), type, message, url: String(params?.url || ''), defaultPrompt: String(params?.defaultPrompt || ''), timer });
        log('waiting for an answer');
        for (const stop of [...(dialogWaiters.get(tabId) || [])]) stop();
      }
    } else if (method === 'Page.javascriptDialogClosed') {
      clearTimeout(dialogs.get(tabId)?.timer);
      dialogs.delete(tabId);
    } else if (method === 'Page.fileChooserOpened') {
      pickers.set(tabId, { id: crypto.randomUUID(), frameId: params?.frameId, mode: params?.mode, backendNodeId: params?.backendNodeId, at: Date.now() });
    } else if (method === 'Page.frameNavigated') {
      // The picker's field went with its page; its number can mean another element in the next one.
      const p = pickers.get(tabId);
      if (p && (!params?.frame?.parentId || params.frame.id === p.frameId)) pickers.delete(tabId);
      if (!params?.frame?.parentId && dialogs.get(tabId)?.go) {
        clearTimeout(dialogs.get(tabId).timer); // the page the question was about is gone
        dialogs.delete(tabId);
      }
      if (!params?.frame?.parentId) for (const stop of [...(leaveWaiters.get(tabId) || [])]) stop(String(params?.frame?.url || 'another page').slice(0, 300));
    } else if (method === 'Input.dragIntercepted') {
      st.drag = params?.data || null;
    } else if (method === 'Page.downloadWillBegin') {
      const list = downloads.get(tabId) || [];
      list.push({ guid: params?.guid, name: String(params?.suggestedFilename || 'download'), bytes: 0, state: 'inProgress', at: Date.now() });
      downloads.set(tabId, list.slice(-10));
    } else if (method === 'Page.downloadProgress') {
      const d = (downloads.get(tabId) || []).find((x) => x.guid === params?.guid);
      if (d) {
        d.state = params.state || d.state;
        d.bytes = params.receivedBytes || d.bytes;
      }
    } else if (method === 'Page.windowOpen') {
      pageOpensWindow(tabId, String(params?.url || ''));
    } else if (method === 'Network.requestWillBeSent') {
      if (params?.requestId && params?.request?.url) {
        st.requests.set(params.requestId, {
          method: params.request.method || 'GET',
          url: String(params.request.url).slice(0, 180),
          foreign: isExtension(params.request.url) || byExtension(st, { url: params.initiator?.url, stackTrace: params.initiator?.stack }),
        });
        if (st.requests.size > 200) {
          const oldest = st.requests.keys().next().value;
          st.requests.delete(oldest);
        }
      }
    } else if (method === 'Network.responseReceived') {
      const res = params?.response;
      if (res?.status >= 400) {
        const req = st.requests.get(params.requestId);
        if (req?.foreign) return;
        pushBounded(st.network, `${res.status} ${req?.method || 'GET'} ${String(res.url || req?.url || '').slice(0, 180)}`);
      }
    } else if (method === 'Network.loadingFailed') {
      const req = st.requests.get(params.requestId);
      if (!params?.canceled && !req?.foreign) {
        pushBounded(st.network, `FAILED (${params?.errorText || 'network'}) ${req?.method || 'GET'} ${req?.url || ''}`);
      }
    }
  });

  chrome.debugger.onDetach.addListener((source) => {
    if (typeof source.tabId === 'number') {
      const st = tabs.get(source.tabId);
      if (st) st.attached = st.resting = false;
      awake.delete(source.tabId);
      clearTimeout(dialogs.get(source.tabId)?.timer);
      dialogs.delete(source.tabId);
    }
  });
}

chrome.tabs.onRemoved.addListener((tabId) => {
  clearTimeout(dialogs.get(tabId)?.timer);
  for (const m of [tabs, awake, leaving, dialogs, dialogWaiters, leaveWaiters, alerts, pickers, pickerTimers, downloads]) m.delete(tabId);
});
