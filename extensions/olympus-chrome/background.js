/**
 * Olympus Coder Browser — MV3 Service Worker
 * Zero-token loopback WebSocket bridge (`ws://127.0.0.1:47819/`) with live in-page visual cursor,
 * glowing active-tab border, smooth scrolling, instant Stop button, and `chrome.debugger` CDP input + logs.
 */
import {
  DialogOpened,
  PageLeft,
  agentCanAnswer,
  answerDialog,
  askToLeave,
  cdpClick,
  cdpDrag,
  cdpMove,
  cdpPress,
  cdpScreenshot,
  cdpType,
  cdpWheel,
  detachAllCdp,
  detachCdpTab,
  dialogOf,
  dialogText,
  ensureCdpAttached,
  fillPicker,
  getTabDiagnostics,
  hasAlerts,
  muteLeaveQuestion,
  onLeaveBoxOpens,
  onPageOpensWindow,
  onTabRests,
  openPicker,
  parseKeyCombo,
  pickerPlace,
  setAgentAnswersDialogs,
  tabDownloads,
  takeAlerts,
  untilDialog,
  untilPageLeaves,
  whileWorking,
  withPickerHeld,
} from './cdp.js';
import {
  addFilePart,
  attachFiles,
  checkTyped,
  checkWaitTarget,
  childFrameAt,
  claimFrameSlot,
  domFallbackAct,
  emptyFrame,
  focusForKey,
  focusIsBlocked,
  focusedChildFrame,
  frameOfSlot,
  framePath,
  holdNativeMenu,
  installPageLib,
  listChildFrames,
  locateTarget,
  maskSensitiveFields,
  nativeMenuSeen,
  pageReadyState,
  prepareInputFocus,
  readPageDom,
  readPdfBytes,
  scrollPaneOf,
  setNativeValue,
  setRefBase,
  showChildFrame,
  viewportInfo,
  wouldAskToLeave,
} from './pageHelpers.js';

const DEFAULT_PORT = 47819;
const KEEPALIVE_ALARM = 'olympus-bridge-keepalive';
const IDLE_CLEANUP_MS = 25_000;

let ws = null;
let reconnectTimer = null;
let idleTimer = null; // non-null while an agent is actively using the browser
let connected = false;
let cfg = { port: DEFAULT_PORT, instance: '' };
const STOP_HOLD_MS = 15_000;
// MV3 ends an idle service worker after ~30s; a WebSocket message resets that timer (Chrome 116+), so the
// connection — and the toolbar dot — stays up instead of dropping and reconnecting every half minute.
const HEARTBEAT_MS = 20_000;
let heartbeatTimer = null;
/** Tabs opened from a tab the agent is working in (link with target=_blank, window.open). */
const recentlyOpened = [];
/** When the agent last clicked or pressed a key in a tab: tells tabs the agent opened from the user's own. */
const lastInputAt = new Map();
/** The tab each window has in front. Only the user changes it. */
const frontTab = new Map();
/** @type {Map<number, { tabId: number, before?: number, at: number }>} window → how the tab in front got there */
const frontSince = new Map();
/** @type {Map<number, number>} tab → when its "Leave site?" box opened */
const leaveBoxes = new Map();

/** Chrome put the agent's tab in front because of its "Leave site?" box: the user gets their tab back. Box and switch come in either order. */
async function giveFrontBack(tabId) {
  const boxAt = leaveBoxes.get(tabId);
  if (!boxAt || Date.now() - boxAt > 1500) return;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const since = tab && frontSince.get(tab.windowId);
  if (since?.tabId !== tabId || since.before == null || Math.abs(since.at - boxAt) > 1000 || frontTab.get(tab.windowId) !== tabId) return;
  leaveBoxes.delete(tabId);
  await chrome.tabs.update(since.before, { active: true }).catch(() => {});
}
onLeaveBoxOpens((tabId) => {
  leaveBoxes.set(tabId, Date.now());
  void giveFrontBack(tabId);
});
// A page may open a tab up to ~5s after a click (Chrome's user-activation window).
const OPENED_BY_AGENT_MS = 5000;
let stoppedUntil = 0;
const activeOverlayTabs = new Set();

async function loadConfig() {
  const stored = await chrome.storage.local.get(['port', 'instance']);
  // Tells this Chrome profile apart from another one with the extension, so the app can keep both connected.
  const instance = stored.instance || crypto.randomUUID();
  if (!stored.instance) await chrome.storage.local.set({ instance }).catch(() => {});
  cfg = { port: Number(stored.port) || DEFAULT_PORT, instance };
  return cfg;
}

// ── Toolbar status dot: green = agent working, yellow = connected & idle, red = not connected ──
const STATUS = {
  working: { color: '#22c55e', title: 'Agent is using this browser' },
  idle: { color: '#eab308', title: 'Connected to Olympus Coder · idle' },
  offline: { color: '#ef4444', title: 'Not connected · open Olympus Coder' },
};
let shownStatus = '';
let iconBitmapPromise = null;

function iconBitmap() {
  iconBitmapPromise ??= fetch(chrome.runtime.getURL('icon.png'))
    .then((r) => r.blob())
    .then((b) => createImageBitmap(b));
  return iconBitmapPromise;
}

function currentStatus() {
  if (!connected) return 'offline';
  return idleTimer ? 'working' : 'idle';
}

async function updateBadge() {
  const status = currentStatus();
  if (status === shownStatus) return;
  shownStatus = status;
  chrome.action.setBadgeText({ text: '' });
  chrome.action.setTitle({ title: `Olympus Coder Browser · ${STATUS[status].title}` });
  try {
    const bmp = await iconBitmap();
    const imageData = {};
    for (const size of [16, 32]) {
      const ctx = new OffscreenCanvas(size, size).getContext('2d');
      ctx.drawImage(bmp, 0, 0, size, size);
      const r = size * 0.21;
      const cx = size - r - size * 0.02;
      const cy = size - r - size * 0.02;
      // transparent gap around the dot so it reads on any toolbar colour
      ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath();
      ctx.arc(cx, cy, r + size * 0.07, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = STATUS[status].color;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      imageData[size] = ctx.getImageData(0, 0, size, size);
    }
    if (shownStatus === status) await chrome.action.setIcon({ imageData });
  } catch {
    shownStatus = ''; // retry on the next state change
  }
}

onTabRests((tabId) => {
  activeOverlayTabs.delete(tabId);
  void chrome.scripting.executeScript({ target: { tabId }, func: () => window.__olympusOverlay?.hide(), injectImmediately: true }).catch(() => {});
});

async function hideAllOverlays() {
  const ids = [...activeOverlayTabs];
  activeOverlayTabs.clear();
  await Promise.allSettled(
    ids.map((tabId) =>
      chrome.scripting.executeScript({
        target: { tabId },
        func: () => window.__olympusOverlay?.hide(),
      }),
    ),
  );
}

function touchActivity() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    void updateBadge();
    void hideAllOverlays();
    void detachAllCdp();
  }, IDLE_CLEANUP_MS);
  void updateBadge();
}

function endActivity() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  void updateBadge();
}

async function ensureOverlay(tabId, statusText) {
  activeOverlayTabs.add(tabId);
  touchActivity();
  const show = async () => {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['overlay.js'], injectImmediately: true });
    if (statusText) {
      await chrome.scripting.executeScript({
        target: { tabId },
        args: [statusText],
        func: (label) => window.__olympusOverlay?.show(label),
        injectImmediately: true,
      });
    }
  };
  // decoration only: never let a page that doesn't answer hold up the action
  await withTimeout(show().catch(() => {}), 2000);
}

/**
 * Runs a page helper (with its shared lib) in the tab, or in one of its frames. Injects at once and gives up after `ms`:
 * without that, Chrome waits for the document to finish, and on a slow page every call hung until the app's 20s timeout.
 */
async function inPage(tabId, func, args = [], ms = 8000, where = {}) {
  const target = where.documentId ? { tabId, documentIds: [where.documentId] } : { tabId, frameIds: [where.frameId || 0] };
  const run = async () => {
    await chrome.scripting.executeScript({ target, func: installPageLib, injectImmediately: true });
    const [res] = await chrome.scripting.executeScript({ target, func, args, injectImmediately: true });
    return { value: res?.result };
  };
  const before = chrome.tabs.get(tabId).catch(() => null);
  const out = await untilDialog(tabId, untilPageLeaves(tabId, Promise.race([run(), sleep(ms).then(() => null)])));
  if (out) return out.value;
  const [was, now] = [await before, await chrome.tabs.get(tabId).catch(() => null)]; // a tab without the debugger: no event says it moved
  if (was?.url && now?.url && was.url !== now.url) throw new PageLeft(`The page moved on to ${now.url} while this was running, so it was not finished. Read the page again.`);
  throw new Error(`The page did not answer within ${ms / 1000}s (it is busy, frozen or still loading). Wait and try again, or reload it.`);
}

// ── Frames: an embedded form, editor or login box is its own document, with its own refs and its own coordinates ──
const MAX_FRAMES = 14;
const REF_RANGE = 100_000;
const TOP = { frameId: 0, x: 0, y: 0, sx: 1, sy: 1 };

const orIfNoDialog = (fallback) => (e) => {
  if (e instanceof DialogOpened) throw e;
  return fallback;
};

// ── Sites the user blocked (the app sends the list with each call): their frames are not read, used or pictured ──
let blockedSites = [];

/** The blocked site an address or origin belongs to ('' = none). A listed site covers its subdomains. */
function blockedHost(origin) {
  if (!blockedSites.length || !origin) return '';
  try {
    const host = new URL(origin).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
    return blockedSites.some((s) => host === s || host.endsWith(`.${s}`)) ? host : '';
  } catch {
    return '';
  }
}

const refuseFrame = (host) => new Error(`A frame from ${host} is there, and the user blocked agents from using ${host} in Chrome (Settings → Connectors).`);

/** Stops input at a point that belongs to a frame of a blocked site, whatever is drawn around it. */
async function refuseBlockedAt(tabId, x, y) {
  if (!blockedSites.length) return;
  let frame = TOP;
  let docs;
  for (let path = ''; ; ) {
    const hit = await inPage(tabId, childFrameAt, [x, y], 3000, frame);
    if (!hit) return;
    docs ??= await frameDocs(tabId);
    path = path ? `${path}/${hit.key}` : hit.key;
    const doc = docs.get(path);
    const host = doc ? doc.blocked : blockedHost(hit.src); // a frame that does not answer: go by its address
    if (host) throw refuseFrame(host);
    if (!doc) return;
    [frame, x, y] = [doc, hit.x, hit.y];
  }
}

/** Every frame's document by its path in the page ("0/2" = third frame of the first frame). */
async function frameDocs(tabId) {
  const all = await untilDialog(tabId, withTimeout(chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: framePath, injectImmediately: true }).catch(() => null), 1500));
  return new Map((all || []).filter((r) => r.frameId && r.result).map((r) => [r.result.path.join('/'), { frameId: r.frameId, documentId: r.documentId, blocked: blockedHost(ownOrigin(r.result.origin, r.result.url)) }]));
}

/**
 * The page and its visible frames, with where each one's content starts in the tab's viewport. `blocked` on the list:
 * the frames left out because the user blocked their site, with their boxes.
 */
async function pageFrames(tabId) {
  const docs = await frameDocs(tabId);
  const out = [TOP];
  out.blocked = [];
  if (!docs.size && !blockedSites.length) return out;
  for (let i = 0; i < out.length && out.length < MAX_FRAMES; i++) {
    const f = out[i];
    const kids = await inPage(tabId, listChildFrames, [], i ? 1500 : 4000, f).catch(orIfNoDialog([]));
    for (const k of kids || []) {
      const path = f.path ? `${f.path}/${k.key}` : k.key;
      const doc = docs.get(path);
      const host = doc ? doc.blocked : blockedHost(k.src);
      if (host) out.blocked.push({ host, x: f.x + k.box.x * f.sx, y: f.y + k.box.y * f.sy, width: k.box.width * f.sx, height: k.box.height * f.sy });
      else if (doc && k.plain && out.length < MAX_FRAMES) out.push({ ...doc, path, key: k.key, parent: f, x: f.x + k.x * f.sx, y: f.y + k.y * f.sy, sx: f.sx * k.sx, sy: f.sy * k.sy });
    }
  }
  return out;
}

/** Gives a frame's document its own range of refs (remembered by the page itself). */
async function claimFrame(tabId, frame) {
  if (!frame.frameId) return frame;
  const run = async () => {
    const [res] = await chrome.scripting.executeScript({ target: { tabId, documentIds: [frame.documentId] }, func: installPageLib, injectImmediately: true });
    if (!res.result) {
      const slot = await inPage(tabId, claimFrameSlot, [frame.frameId, frame.documentId], 2000);
      await inPage(tabId, setRefBase, [slot * REF_RANGE], 1500, frame);
    }
    return frame;
  };
  const out = await untilDialog(tabId, Promise.race([run(), sleep(2500).then(() => null)]));
  if (!out) throw new Error('The frame did not answer.');
  return out;
}

/** The frame a ref belongs to. */
async function frameOfRef(tabId, ref) {
  if (ref < REF_RANGE) return TOP;
  const frame = await inPage(tabId, frameOfSlot, [Math.floor(ref / REF_RANGE)], 3000);
  if (!frame) throw new Error(`Ref ${ref} is not on this page. Call browser_read to get fresh refs.`);
  if (blockedSites.length) {
    const doc = [...(await frameDocs(tabId)).values()].find((d) => d.documentId === frame.documentId);
    if (!doc) throw new Error(`Ref ${ref} is gone: its frame was reloaded or did not answer. Call browser_read for fresh refs.`);
    if (doc.blocked) throw refuseFrame(doc.blocked);
  }
  return frame;
}

async function focusedFrame(tabId) {
  let frame = TOP;
  let docs;
  for (let path = ''; ; ) {
    const child = await inPage(tabId, focusedChildFrame, [], 3000, frame).catch(orIfNoDialog(null));
    if (!child) return frame;
    docs ??= await frameDocs(tabId);
    path = path ? `${path}/${child.key}` : child.key;
    const doc = docs.get(path);
    const host = doc ? doc.blocked : blockedHost(child.src);
    if (host) throw refuseFrame(host);
    if (!doc) return frame;
    frame = doc;
  }
}

/** Which frame an action means: the ref's, the one with the selector or text, or the one with the focus. */
async function frameFor(tabId, { ref, selector, byText }) {
  if (typeof ref === 'number') return frameOfRef(tabId, ref);
  if (selector || byText) return null; // the page first, then its frames
  return focusedFrame(tabId);
}

/** Finds the target in the page or its frames, scrolls it into view; coordinates are the tab's viewport. */
async function locate(tabId, opts) {
  const look = async (frame) => {
    try {
      return await inPage(tabId, locateTarget, [opts], 8000, frame);
    } catch (e) {
      if (frame.documentId && /document|frame/i.test(e?.message || '')) return { found: false, error: `Ref ${opts.ref} is gone: that frame was reloaded. Call browser_read for fresh refs.` };
      throw e;
    }
  };
  let frame = await frameFor(tabId, opts);
  let hit;
  if (frame) hit = await look(frame);
  else {
    frame = TOP;
    hit = await look(TOP);
    if (!hit?.found && hit?.none) {
      const found = [];
      for (const f of (await pageFrames(tabId)).slice(1)) {
        const claimed = await claimFrame(tabId, f).catch(orIfNoDialog(null));
        const inFrame = claimed && (await look(claimed).catch(orIfNoDialog(null)));
        if (inFrame?.many) return inFrame;
        if (inFrame?.found) found.push([claimed, inFrame]);
      }
      if (found.length > 1) return { found: false, error: `Found in ${found.length} frames of the page. Call browser_read and use a ref.` };
      if (found.length) [[frame, hit]] = found;
    }
  }
  if (!hit?.found || !frame.frameId) return { ...hit, frame };

  const place = async () => (await pageFrames(tabId)).find((f) => f.documentId === frame.documentId);
  let at = await place();
  if (!at) return { found: false, error: 'That frame is hidden on the page now.' };
  const view = await inPage(tabId, viewportInfo, [], 3000);
  const outside = () => {
    const x = at.x + hit.x * at.sx;
    const y = at.y + hit.y * at.sy;
    return x < 4 || y < 4 || x > view.width - 4 || y > view.height - 4;
  };
  if (outside()) {
    const chain = [];
    for (let f = at; f.parent; f = f.parent) chain.unshift(f);
    for (const f of chain) await inPage(tabId, showChildFrame, [f.key], 2000, f.parent);
    await sleep(120);
    hit = await look(frame);
    at = (await place()) || at;
    if (!hit?.found) return hit;
  }
  return {
    ...hit,
    frame,
    x: Math.round(at.x + hit.x * at.sx),
    y: Math.round(at.y + hit.y * at.sy),
    rect: { left: Math.round(at.x + hit.rect.left * at.sx), top: Math.round(at.y + hit.rect.top * at.sy), width: Math.round(hit.rect.width * at.sx), height: Math.round(hit.rect.height * at.sy) },
  };
}

const passThroughTimers = new Map();

/** The agent's own click or key: not caught by our card, no file picker on the user's screen, tabs it opens are its own. */
async function asAgentInput(tabId, fn) {
  clearTimeout(passThroughTimers.get(tabId));
  await overlayCall(tabId, 'setPassThrough', true);
  lastInputAt.set(tabId, Date.now());
  try {
    return await withPickerHeld(tabId, fn);
  } finally {
    clearTimeout(passThroughTimers.get(tabId));
    passThroughTimers.set(
      tabId,
      setTimeout(() => void overlayCall(tabId, 'setPassThrough', false), 250),
    );
  }
}

/** What an action set off: new tabs, a file picker, a download, a dialog. */
async function afterInput(tabId, since, ms = 300) {
  await sleep(ms);
  const notes = [];
  const opened = newTabsNote(tabId, since);
  const picker = openPicker(tabId);
  if (picker && picker.at >= since) notes.push('a file picker opened: attach files with browser_upload (no ref needed)');
  for (let i = 0; i < 25 && tabDownloads(tabId, since).some((d) => d.state === 'inProgress'); i++) await sleep(160);
  const downloads = tabDownloads(tabId, since).map(({ name, bytes, state }) => ({ name, bytes, state }));
  for (const d of downloads) notes.push(`download "${d.name}" ${d.state === 'completed' ? `finished (${d.bytes} bytes)` : d.state === 'canceled' ? 'was cancelled' : 'is still running'}`);
  notes.push(...takeAlerts(tabId));
  const dialog = dialogText(tabId);
  if (dialog) notes.push(dialog);
  return { note: `${opened}${notes.map((n) => ` · ${n}`).join('')}`, downloads };
}

const isErrorPage = (e) => /error page/i.test(e?.message || '');
const errorPageText = (tabId) => `Tab [${tabId}] has no page: Chrome shows its error page (the site did not answer, or sent nothing). Open another address there, or try again later.`;

/** Did the address not open? Chrome's own error page cannot be read or clicked. */
async function showsErrorPage(tabId) {
  return (await withTimeout(chrome.scripting.executeScript({ target: { tabId }, func: () => 0, injectImmediately: true }).then(() => false, isErrorPage), 1500)) === true;
}

/** Gives a page that is still being parsed a few seconds; carries on with what is there after that. */
async function settle(tabId, ms = 4000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const res = await withTimeout(
      chrome.scripting.executeScript({ target: { tabId }, func: pageReadyState, injectImmediately: true }).catch((e) => {
        if (isErrorPage(e)) throw new Error(errorPageText(tabId));
        return null;
      }),
      1000,
    );
    if (res?.[0]?.result && res[0].result !== 'loading') return;
    await sleep(120);
  }
}

async function overlayCall(tabId, method, ...args) {
  activeOverlayTabs.add(tabId);
  touchActivity();
  // The overlay is decoration: if the page navigates mid-animation the script never answers, so never let it
  // hold up the real action for more than a few seconds.
  const res = await withTimeout(
    chrome.scripting
      .executeScript({
        target: { tabId },
        injectImmediately: true,
        args: [method, args],
        func: async (m, a) => {
          const api = window.__olympusOverlay;
          if (!api || typeof api[m] !== 'function') return null;
          return await api[m](...a);
        },
      })
      .catch(() => null),
    4000,
  );
  return res?.[0]?.result ?? null;
}

function scheduleReconnect(delayMs = 3000) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connect();
  }, delayMs);
}

async function connect() {
  await loadConfig();
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const url = `ws://127.0.0.1:${cfg.port}/`;
  try {
    const sock = new WebSocket(url);
    ws = sock;
    sock.addEventListener('open', () => {
      if (ws !== sock) return;
      connected = true;
      void updateBadge();
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = setInterval(() => {
        if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: 'ping' }));
      }, HEARTBEAT_MS);
      sock.send(JSON.stringify({ type: 'hello', version: chrome.runtime.getManifest().version, paused: false, instance: cfg.instance }));
    });
    sock.addEventListener('message', (ev) => void onBridgeMessage(sock, String(ev.data)));
    sock.addEventListener('close', () => {
      if (ws === sock) {
        ws = null;
        connected = false;
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        heartbeatTimer = null;
        void updateBadge();
        void hideAllOverlays();
        void detachAllCdp();
        scheduleReconnect(3000);
      }
    });
    sock.addEventListener('error', () => {
      if (ws === sock) {
        connected = false;
        void updateBadge();
      }
    });
  } catch {
    connected = false;
    void updateBadge();
    scheduleReconnect(4000);
  }
}

const GROUP_TITLE = 'Olympus Coder';
const LEGACY_GROUP_TITLES = ['Olympus'];

/** Olympus tab groups; groups made by older builds ("Olympus") are renamed in place. */
async function findOlympusGroups(filter = {}) {
  const groups = await chrome.tabGroups.query({ ...filter, title: GROUP_TITLE }).catch(() => []);
  for (const title of LEGACY_GROUP_TITLES) {
    const legacy = await chrome.tabGroups.query({ ...filter, title }).catch(() => []);
    for (const g of legacy) {
      await chrome.tabGroups.update(g.id, { title: GROUP_TITLE }).catch(() => {});
      groups.push(g);
    }
  }
  return groups;
}

async function ensureOlympusGroup(tabId, windowId) {
  try {
    const groups = await findOlympusGroups({ windowId });
    if (groups.length > 0) {
      await chrome.tabs.group({ groupId: groups[0].id, tabIds: [tabId] });
      return groups[0].id;
    }
    const groupId = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: 'orange' });
    return groupId;
  } catch {
    return -1;
  }
}

let sessionTabs = null;

/** The tab each chat works in (stored, so it survives worker and extension restarts). */
async function loadSessionTabs() {
  if (!sessionTabs) {
    const stored = await chrome.storage.local.get(['sessionTabs']).catch(() => ({}));
    sessionTabs ??= new Map(Array.isArray(stored.sessionTabs) ? stored.sessionTabs : []);
  }
  return sessionTabs;
}

async function rememberTab(session, tabId) {
  const map = await loadSessionTabs();
  if (map.get(session) === tabId) return;
  map.delete(session); // newest last
  map.set(session, tabId);
  if (map.size > 40) map.delete(map.keys().next().value);
  await chrome.storage.local.set({ sessionTabs: [...map] }).catch(() => {});
}

/**
 * A tab the agent works in joins the Olympus group, so its name chip shows who is at work. Tabs in the user's
 * own groups and pinned tabs (which can't be grouped) stay as they are.
 */
async function adoptTab(tab) {
  if (!tab || tab.pinned || tab.windowId == null) return;
  if (tab.groupId != null && tab.groupId !== -1) return;
  await ensureOlympusGroup(tab.id, tab.windowId);
}

async function waitForTabLoad(tabId, timeoutMs = 10000) {
  const existing = await chrome.tabs.get(tabId).catch(() => null);
  if (!existing || existing.status === 'complete') return existing;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(onUpd);
      void chrome.tabs.get(tabId).then(resolve).catch(() => resolve(null));
    }, timeoutMs);
    const onUpd = (id, info, tab) => {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpd);
        resolve(tab);
      }
    };
    chrome.tabs.onUpdated.addListener(onUpd);
  });
}

/**
 * The tab a call means. Without `tabId` it is the tab this chat used last, never the tab the user happens to look
 * at: the user switching tabs must not send the agent's next click somewhere else. `session` is '' from older apps.
 */
async function resolveTargetTab(tabId, session, forAct) {
  let tab;
  if (typeof tabId === 'number') {
    tab = await chrome.tabs.get(tabId);
  } else {
    const own = (await loadSessionTabs()).get(session);
    if (own != null) {
      tab = await chrome.tabs.get(own).catch(() => null);
      if (!tab) throw new Error(`The tab you were working in ([${own}]) was closed. Call browser_tabs and pass a tabId, or open the page again.`);
    } else if (forAct) {
      throw new Error('No tab chosen yet. Open a page with browser_open, or call browser_tabs and pass a tabId.');
    } else {
      [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab) throw new Error('No active Chrome tab found.');
    }
  }
  return tab;
}

function assertWebTab(tab) {
  if (/^https?:\/\//i.test(tab?.pendingUrl || '') && !/^https?:\/\//i.test(tab.url || '')) {
    throw new Error(`Tab [${tab.id}] is still loading ${tab.pendingUrl}: the site has not answered yet. Wait and try again.`);
  }
  if (!tab?.url || !/^https?:\/\//i.test(tab.url)) {
    throw new Error(`Cannot inspect internal or non-web tab (${tab?.url || 'unknown'}).`);
  }
}

async function handleTabs() {
  const [tabs, groups] = await Promise.all([
    chrome.tabs.query({}),
    chrome.tabGroups.query({}).catch(() => []),
  ]);
  const groupName = new Map(groups.map((g) => [g.id, g.title || g.color || 'group']));
  return {
    tabs: tabs.map((t) => ({
      id: t.id,
      title: t.title || '',
      url: t.url || '',
      active: Boolean(t.active),
      group: t.groupId && t.groupId !== -1 ? groupName.get(t.groupId) : undefined,
    })),
  };
}

async function handleOpen({ url, tabId, session = '' }) {
  if (!/^https?:\/\//i.test(String(url || ''))) throw new Error('Only http:// and https:// URLs are allowed.');
  let tab;
  if (typeof tabId === 'number') {
    const before = await chrome.tabs.get(tabId);
    await noteFront(before.windowId);
    await rememberTab(session, tabId);
    assertNoDialog(tabId);
    // Attached first, so a "Leave site?" box reaches the agent instead of silently keeping the old page.
    if (/^https?:/i.test(before.url || '')) await ensureCdpAttached(tabId);
    const question = onlyHashChanges(before.url, url) ? null : await questionBeforeLeaving(before, () => chrome.tabs.update(tabId, { url }));
    if (question) return { id: tabId, title: `NOT opened yet · ${question.message}`, url: before.url };
    try {
      tab = await untilDialog(tabId, chrome.tabs.update(tabId, { url }));
      await untilDialog(tabId, sleep(150));
    } catch (e) {
      if (!(e instanceof DialogOpened)) throw e;
      return { id: tabId, title: `NOT opened yet · ${e.message}`, url: before.url };
    }
    await adoptTab(before);
  } else {
    // Always in the background: which tab is in front is the user's choice, also while they look at an agent tab.
    tab = await chrome.tabs.create({ url, active: false });
    if (tab?.id != null && tab?.windowId != null) await ensureOlympusGroup(tab.id, tab.windowId);
    if (tab?.id != null) await rememberTab(session, tab.id);
  }
  if (tab?.id != null) void ensureCdpAttached(tab.id);
  const since = Date.now() - 500;
  const loaded = tab?.id != null ? await untilDialog(tab.id, waitForTabLoad(tab.id)).catch(orIfNoDialogText(tab)) : tab;
  if (loaded?.id != null && (await showsErrorPage(loaded.id))) throw new Error(`Tab [${loaded.id}]: ${url} did not open: Chrome shows its error page (the site did not answer, or sent nothing). Check the address or try again later; the tab can be used again.`);
  if (loaded?.id != null) await ensureOverlay(loaded.id, `Opened ${new URL(url).hostname}`);
  const title = loaded?.title || '';
  const stayed = typeof tabId === 'number' && loaded?.url && loaded.url !== url && !sameSite(loaded.url, url) && !loaded.pendingUrl;
  const downloads = tab?.id != null ? tabDownloads(tab.id, since).map(({ name, bytes, state }) => ({ name, bytes, state })) : [];
  return {
    id: loaded?.id ?? tab?.id,
    title: `${loaded && loaded.status !== 'complete' ? `${title} (still loading)`.trim() : title}${dialogText(tab?.id) ? ` · ${dialogText(tab.id)}` : ''}${downloads.length ? ` · download "${downloads[0].name}" started` : ''}`,
    url: loaded?.url || url,
    ...(stayed ? { redirected: true } : {}),
    downloads,
  };
}

const sameSite = (a, b) => {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
};

const orIfNoDialogText = (tab) => (e) => {
  if (e instanceof DialogOpened) return tab;
  throw e;
};

function assertNoDialog(tabId) {
  const open = dialogText(tabId);
  if (open) throw new Error(open);
}

/** Maximum PDF the app's bridge can carry (12 MB frames, base64). */
const MAX_PDF_BYTES = 8 * 1024 * 1024;

async function handleRead(params) {
  const tab = await resolveTargetTab(params.tabId, params.session || '', false);
  return whileWorking(tab.id, () => readTab(tab, params));
}

async function readTab(tab, { screenshot, fullPage, ref, console: wantConsole, network: wantNetwork, maxElements, from, session = '' }) {
  assertWebTab(tab);
  await rememberTab(session, tab.id);
  assertNoDialog(tab.id);
  await ensureOverlay(tab.id, 'Reading page');
  if (wantConsole || wantNetwork) await ensureCdpAttached(tab.id);

  await settle(tab.id);
  // Apps up to 0.3.10 print at most 90 elements, no notes, and have no `from`; newer ones send maxElements.
  const max = maxElements || 90;
  let main;
  for (let tries = 0; !main; tries++) {
    try {
      main = await inPage(tab.id, readPageDom, [{ maxElements: max }]);
    } catch (e) {
      if (!(e instanceof PageLeft) || tries > 3) throw e;
      await settle(tab.id); // reading the page it ends on is what was asked
    }
  }
  const found = await pageFrames(tab.id).catch(orIfNoDialog([TOP]));
  const frames = found.slice(1);
  const parts = (
    await Promise.all(
      frames.map(async (f) => {
        const frame = await claimFrame(tab.id, f).catch(orIfNoDialog(null));
        const page = frame && (await inPage(tab.id, readPageDom, [{ maxElements: 60 }], 2500, frame).catch(orIfNoDialog(null)));
        return page && (page.text || page.elements.length) ? page : null;
      }),
    )
  ).filter(Boolean);

  let elements = [...main.elements, ...parts.flatMap((p) => p.elements.map((e) => ({ ...e, tag: `${e.tag} in frame` })))];
  const total = main.total + parts.reduce((n, p) => n + p.total, 0);
  if (elements.length > max) {
    const keep = new Set([...elements].sort((a, b) => a.score - b.score).slice(0, max));
    elements = elements.filter((e) => keep.has(e));
  }
  elements = elements.map(({ score: _score, ...e }) => e);
  const full = [main.text, ...parts.map((p) => `[frame${p.title ? `: ${p.title}` : ''}]\n${p.text}`)].join('\n\n').trim();
  const start = Math.max(0, Number(from) || 0);
  const text = full.slice(start, start + 12000);
  const notes = takeAlerts(tab.id).map((n) => `${n[0].toUpperCase()}${n.slice(1)}.`);
  for (const host of new Set((found.blocked || []).map((b) => b.host))) notes.push(`A frame from ${host} is not shown: the user blocked that site (Settings → Connectors).`);
  if (main.loading) notes.push('The page is still loading; this is what is there so far.');
  if (elements.length < total) {
    notes.push(`${total - elements.length} more elements not listed (the ones nearest the visible part are). Scroll and read again, or click by visible text.`);
  }
  if (start + text.length < full.length) {
    notes.push(`Visible text cut: characters ${start}–${start + text.length} of ${full.length}.${maxElements ? ` Read again with from: ${start + text.length} for the rest.` : ''}`);
  }
  const result = { title: main.title, url: main.url, text, elements, notes };
  if (main.pdf) {
    const pdf = maxElements ? await inPage(tab.id, readPdfBytes, [MAX_PDF_BYTES], 15_000).catch((e) => ({ error: e.message })) : { error: 'update Olympus Coder to read it' };
    if (pdf?.base64) result.pdfBase64 = pdf.base64;
    else notes.push(`This tab shows a PDF and its text could not be taken (${pdf?.error || 'no answer'}). Use a screenshot.`);
  }
  const diag = getTabDiagnostics(tab.id, { console: Boolean(wantConsole), network: Boolean(wantNetwork) });

  let shot = null;
  if (screenshot || fullPage) {
    shot = await takeScreenshot(tab, { fullPage, ref, frames });
    if (!shot) notes.push('No screenshot: the page did not answer.');
  }
  if (!maxElements && notes.length) result.text = `${notes.map((n) => `[${n}]`).join('\n')}\n${result.text}`;
  return {
    id: tab.id,
    ...result,
    ...(shot ? { screenshotDataUrl: shot.dataUrl, shot: { width: shot.width, height: shot.height, scale: shot.scale, part: shot.part, cut: shot.cut } } : {}),
    ...(diag.console.length ? { console: diag.console } : {}),
    ...(diag.network.length ? { network: diag.network } : {}),
  };
}

/** The picture with those boxes (tab viewport coordinates) painted over. */
async function paintOver(shot, boxes) {
  const img = await createImageBitmap(await (await fetch(shot.dataUrl)).blob());
  const canvas = new OffscreenCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  ctx.fillStyle = '#808080';
  const k = img.width / shot.area.width;
  for (const b of boxes) ctx.fillRect(Math.floor((b.x + shot.view.x - shot.area.x) * k) - 1, Math.floor((b.y + shot.view.y - shot.area.y) * k) - 1, Math.ceil(b.width * k) + 3, Math.ceil(b.height * k) + 3);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })).arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return `data:image/jpeg;base64,${btoa(bin)}`;
}

async function takeScreenshot(tab, { fullPage, ref, frames }) {
  let clip;
  const info = await inPage(tab.id, viewportInfo, [], 3000).catch(orIfNoDialog(null));
  if (typeof ref === 'number' && !fullPage) {
    const target = await locate(tab.id, { ref, needVisible: true });
    if (!target?.found) throw new Error(target?.error || `Ref ${ref} is not on this page.`);
    const now = await inPage(tab.id, viewportInfo, [], 3000);
    const pad = 6;
    clip = { x: Math.max(0, target.rect.left + now.scrollX - pad), y: Math.max(0, target.rect.top + now.scrollY - pad), width: target.rect.width + pad * 2, height: Math.min(target.rect.height + pad * 2, 4000) };
  }
  const where = [TOP, ...frames];
  const mask = (on) => Promise.all(where.map((f) => inPage(tab.id, maskSensitiveFields, [on], 3000, f).catch((e) => (f.frameId && !(e instanceof DialogOpened) ? 0 : Promise.reject(e)))));
  // No picture rather than one that may show a secret because the blur could not be applied.
  const masked = await mask(true).catch(orIfNoDialog(null));
  const hidden = async () => (blockedSites.length ? (await pageFrames(tab.id)).blocked : []);
  const before = await hidden().catch(orIfNoDialog(null));
  await overlayCall(tab.id, 'conceal', true);
  try {
    if (masked === null || before === null) return null;
    // CDP renders a fresh frame (with the blur) without switching tabs; captureVisibleTab is only the fallback.
    const shot = await cdpScreenshot(tab.id, { fullPage, clip, dpr: info?.dpr || 1, zoom: (await chrome.tabs.getZoom(tab.id).catch(() => 1)) || 1 });
    if (shot) {
      const boxes = blockedSites.length ? [...before, ...(await hidden())] : []; // they may have moved meanwhile
      return boxes.length ? { ...shot, dataUrl: await paintOver(shot, boxes) } : shot;
    }
    if (before.length) return null;
    // captureVisibleTab needs the tab in front: only fall back to it when the user already has it there
    if (!fullPage && !clip && tab.windowId != null && (await chrome.tabs.get(tab.id).catch(() => null))?.active) {
      await sleep(250); // let the tab paint, or the capture shows an older frame
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 75 });
      return { dataUrl, width: Math.round((info?.width || 0) * (info?.dpr || 1)), height: Math.round((info?.height || 0) * (info?.dpr || 1)), scale: info?.dpr || 1, part: 'viewport' };
    }
    return null;
  } finally {
    void overlayCall(tab.id, 'conceal', false);
    if (masked?.some(Boolean)) await mask(false).catch(() => {});
  }
}

/** Which tab the user has in front, when no event has said so yet (the worker just started). */
async function noteFront(windowId) {
  if (frontTab.has(windowId)) return;
  const [front] = await chrome.tabs.query({ active: true, windowId }).catch(() => []);
  if (front && !frontTab.has(windowId)) frontTab.set(windowId, front.id);
}

/**
 * Before the agent leaves a page: if the page would ask "Leave site?", the question is opened here instead of by Chrome,
 * which would put the agent's tab in front of the user. Returns the question to report, or null to go ahead.
 */
async function questionBeforeLeaving(tab, go) {
  if (!agentCanAnswer() || !/^https?:/i.test(tab.url || '')) return null;
  const asks = await withTimeout(chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: wouldAskToLeave, injectImmediately: true }).catch(() => null), 1500);
  if (!asks?.some((r) => r.result)) return null;
  return askToLeave(tab.id, tab.url, async () => {
    const frames = asks.filter((r) => r.result && r.frameId).map((r) => r.documentId);
    if (frames.length) await withTimeout(chrome.scripting.executeScript({ target: { tabId: tab.id, documentIds: frames }, func: emptyFrame, injectImmediately: true }).catch(() => null), 1500);
    await muteLeaveQuestion(tab.id).catch(() => {});
    await go();
  });
}

/** Same document, only another #part: nothing is left. */
const onlyHashChanges = (from, to) => {
  const [a, b] = [String(from).split('#'), String(to).split('#')];
  return a[0] === b[0] && b.length > 1;
};

/** The tab an action goes to, ready for input. */
async function actTab(params) {
  const tab = await resolveTargetTab(params.tabId, params.session || '', true);
  assertWebTab(tab);
  await rememberTab(params.session || '', tab.id);
  assertNoDialog(tab.id);
  // Never pull the user away from the tab they are using: CDP input works in a background tab, and attaching
  // first turns on focus emulation so the page renders (cursor glide, quick mouse events) while hidden.
  await adoptTab(tab);
  await noteFront(tab.windowId);
  await ensureCdpAttached(tab.id);
  return tab;
}

/** Runs an action; a dialog that opens on the way ends it at once, with what was done and what the dialog says. */
async function runAction(params, run) {
  const tab = await actTab(params);
  const step = { doing: `Started ${params.action || 'the action'}` };
  try {
    return await whileWorking(tab.id, () => run(tab, step));
  } catch (e) {
    if (!(e instanceof DialogOpened)) throw e;
    const now = await chrome.tabs.get(tab.id).catch(() => tab);
    return { ok: true, detail: `${step.doing} · ${e.message}`, url: now.url };
  }
}

/** Has the agent copied something? Until then Cmd+V would put the user's own clipboard (a password, say) into a page. */
let agentCopied = false;

const SET_VALUE_TYPES = /^(date|time|datetime-local|month|week|color|range)$/;

const handleAct = (params) =>
  runAction(params, async (tab, step) => {
    const { action, ref, selector, text, direction, x, y } = params;
    const hasPoint = typeof x === 'number' && typeof y === 'number';
    const noTarget = ref == null && !selector;
    const urlNow = async () => (await chrome.tabs.get(tab.id).catch(() => tab)).url;

    if (action === 'back' || action === 'forward' || action === 'reload') {
      await ensureOverlay(tab.id, action === 'reload' ? 'Reloading page' : `Going ${action}`);
      step.doing = `Navigation (${action}) not done yet`;
      const go = () => (action === 'back' ? chrome.tabs.goBack(tab.id) : action === 'forward' ? chrome.tabs.goForward(tab.id) : chrome.tabs.reload(tab.id));
      const question = await questionBeforeLeaving(tab, go);
      if (question) throw question;
      await untilDialog(tab.id, go());
      await untilDialog(tab.id, sleep(120));
      const loaded = await untilDialog(tab.id, waitForTabLoad(tab.id));
      if (await showsErrorPage(tab.id)) throw new Error(errorPageText(tab.id));
      await ensureOverlay(tab.id, 'Ready');
      return { ok: true, detail: `Navigated (${action})`, url: loaded?.url || tab.url };
    }

    await ensureOverlay(tab.id, 'Working…');
    if (action !== 'wait') await settle(tab.id);

    if (action === 'scroll') {
      const d = direction || 'down';
      if (noTarget && d !== 'left' && d !== 'right') {
        const info = await overlayCall(tab.id, 'scrollDirection', d);
        return { ok: true, detail: `Scrolled ${d}${info ? ` (y=${info.scrollY}/${info.maxScrollY})` : ''}`, url: tab.url };
      }
      const frame = noTarget ? TOP : (await frameFor(tab.id, { ref, selector })) || TOP;
      const at = await inPage(tab.id, scrollPaneOf, [{ ref, selector: noTarget ? 'body' : selector, direction: d }], 4000, frame);
      if (!at?.ok) throw new Error(at?.error || 'Could not scroll there.');
      return { ok: true, detail: `Scrolled ${d} in that pane (${at.at}/${at.max})`, url: tab.url };
    }

    if (action === 'wait') {
      await overlayCall(tab.id, 'setStatus', text ? `Waiting for "${String(text).slice(0, 30)}"` : 'Waiting…');
      step.doing = 'Waited';
      return waitInTab(tab.id, { selector, text, ms: typeof x === 'number' ? x : undefined });
    }

    // Coordinate-only click/hover (great for Canvas / maps / custom widgets)
    if ((action === 'click' || action === 'hover') && hasPoint && noTarget) {
      await refuseBlockedAt(tab.id, x, y);
      if (action === 'hover') {
        await overlayCall(tab.id, 'moveTo', x, y, `Hovering (${x}, ${y})`, null);
        await cdpMove(tab.id, x, y);
        return { ok: true, detail: `Hovered at (${x}, ${y})`, url: tab.url };
      }
      await overlayCall(tab.id, 'clickAt', x, y, `Clicking (${x}, ${y})`, null);
      const since = Date.now();
      step.doing = `Clicked at (${x}, ${y})`;
      await asAgentInput(tab.id, () => cdpClick(tab.id, x, y));
      const after = await afterInput(tab.id, since);
      return { ok: true, detail: `${step.doing}${after.note}`, url: await urlNow(), downloads: after.downloads };
    }

    if (action === 'press') {
      let key = String(text || 'Enter');
      const times = /^(.+?)\s*\*\s*(\d{1,2})$/.exec(key);
      const repeat = times ? Math.max(1, Math.min(60, Number(times[2]))) : 1;
      if (times) key = times[1];
      const holdMs = typeof x === 'number' ? Math.max(0, Math.min(5000, x)) : 0;
      await overlayCall(tab.id, 'setStatus', `Pressing ${key}`);
      if (!noTarget) {
        const frame = (await frameFor(tab.id, { ref, selector })) || TOP;
        const focused = await inPage(tab.id, focusForKey, [{ ref, selector }], 8000, frame);
        if (!focused?.ok) throw new Error(focused?.error || 'The element did not take focus.');
      }
      if (noTarget && blockedSites.length) await focusedFrame(tab.id);
      const combo = parseKeyCombo(key);
      const writes = (combo.key.length === 1 && !(combo.modifiers & 7)) || (combo.modifiers & 6 && /^v$/i.test(combo.key));
      if (writes && (await inPage(tab.id, focusIsBlocked, [], 3000, await focusedFrame(tab.id)).catch((e) => (e instanceof PageLeft ? Promise.reject(e) : orIfNoDialog(false)(e))))) {
        throw new Error('Blocked: Olympus refuses to type into password or payment-card fields.');
      }
      const letter = combo.modifiers & 6 ? combo.key.toLowerCase() : '';
      if (letter === 'v' && !agentCopied) {
        throw new Error("Not pasted: you have not copied anything, and what the user copied is theirs. Type the text instead.");
      }
      if (letter === 'c' || letter === 'x') agentCopied = true;
      const since = Date.now();
      step.doing = `Pressed ${key}${repeat > 1 ? ` ${repeat} times` : ''}${holdMs ? ` for ${holdMs}ms` : ''}`;
      const usedCdp = await asAgentInput(tab.id, () => cdpPress(tab.id, key, { repeat, holdMs }));
      if (!usedCdp) await inPage(tab.id, domFallbackAct, [{ action: 'press', ref, selector, text: key }]);
      const after = await afterInput(tab.id, since, 140);
      return { ok: true, detail: `${step.doing}${after.note}`, url: await urlNow(), downloads: after.downloads };
    }

    const isPointer = action === 'click' || action === 'hover';
    const isType = action === 'type' || action === 'append';
    if (isType && hasPoint && noTarget) {
      await refuseBlockedAt(tab.id, x, y);
      await overlayCall(tab.id, 'clickAt', x, y, 'Clicking the field', null);
      await asAgentInput(tab.id, () => cdpClick(tab.id, x, y));
      await sleep(80);
    }
    const target = await locate(tab.id, { ref, selector, byText: isPointer ? text : undefined, allowActive: isType, needVisible: action !== 'select' });
    if (!target?.found) throw new Error(target?.error || 'Target element not found. Call browser_read to get fresh refs.');
    const frame = target.frame;
    if (action !== 'select' && !(isType && noTarget)) await refuseBlockedAt(tab.id, target.x, target.y);

    if (isType && target.isSensitive) throw new Error('Blocked: Olympus refuses to type into password or payment-card fields.');

    if (action === 'hover') {
      await overlayCall(tab.id, 'moveTo', target.x, target.y, `Hovering "${target.label}"`, target.rect);
      await cdpMove(tab.id, target.x, target.y);
      return { ok: true, detail: `Hovered <${target.tag}> "${target.label}"`, url: tab.url };
    }

    if (action === 'click') {
      await overlayCall(tab.id, 'clickAt', target.x, target.y, `Clicking "${target.label}"`, target.rect);
      const since = Date.now();
      step.doing = `Clicked <${target.tag}> "${target.label}"${target.disabled ? ' · it is disabled' : ''}`;
      const usedCdp = await asAgentInput(tab.id, () => cdpClick(tab.id, target.x, target.y));
      if (!usedCdp) {
        const res = await inPage(tab.id, domFallbackAct, [{ action: 'click', ref, selector, byText: text }], 8000, frame);
        if (res?.error) throw new Error(res.error);
      }
      const after = await afterInput(tab.id, since);
      return { ok: true, detail: `${step.doing}${after.note}`, url: await urlNow(), downloads: after.downloads };
    }

    if (action === 'select') {
      await overlayCall(tab.id, 'clickAt', target.x, target.y, `Selecting "${String(text ?? '').slice(0, 28)}"`, target.rect);
      lastInputAt.set(tab.id, Date.now());
      const res = await inPage(tab.id, domFallbackAct, [{ action: 'select', ref, selector, text }], 8000, frame);
      if (!res?.ok) throw new Error(res?.error || 'Could not select that.');
      return res;
    }

    if (isType) {
      const value = String(text ?? '');
      const name = `<${target.tag}> "${target.label}"`;
      await overlayCall(tab.id, 'clickAt', target.x, target.y, `Typing into "${target.label}"`, target.rect);
      step.doing = `Typing into ${name}`;
      if (SET_VALUE_TYPES.test(target.inputType || '')) {
        const set = await inPage(tab.id, setNativeValue, [{ ref, selector, allowActive: true, text: value }], 8000, frame);
        if (!set?.ok) throw new Error(set?.error || 'The field did not take the value.');
        return { ok: true, detail: `Set ${name} to "${set.value}"${set.note ? ` · CHECK: ${set.note}` : ''}`, url: tab.url };
      }
      // Without a ref the text goes where the focus is, like a keyboard: clicking again would move the caret away.
      if (!noTarget) await asAgentInput(tab.id, () => cdpClick(tab.id, target.x, target.y));
      const field = await inPage(tab.id, prepareInputFocus, [{ ref, selector, allowActive: true, append: action === 'append', atCaret: noTarget, text: value }], 8000, frame);
      // the click may have moved focus to another field: never into a password or card one
      if (field?.blocked) throw new Error('Blocked: Olympus refuses to type into password or payment-card fields.');
      if (!field?.ok) throw new Error(field?.error || 'The field did not take focus.');
      const usedCdp = await cdpType(tab.id, value, { segmented: field.segmented });
      if (!usedCdp) await inPage(tab.id, domFallbackAct, [{ action: 'type', ref, selector, text }], 8000, frame);
      await sleep(80); // let the page's own handlers run before reading the field back
      const typed = usedCdp ? await inPage(tab.id, checkTyped, [{ text: value, segmented: field.segmented }], 3000, frame).catch(orIfNoDialog(null)) : null;
      const notes = [
        field.movedTo ? `focus had moved to ${field.movedTo}, so the text went there` : '',
        field.kept ? 'this editor already held text, so yours was added at the end; to replace it press Meta+A, then Backspace, then type' : '',
        typed?.note || '',
      ].filter(Boolean);
      return { ok: true, detail: `Typed into ${name}${notes.length ? ` · CHECK: ${notes.join('; ')}` : ''}`, url: tab.url };
    }

    throw new Error(`Unsupported action "${action}".`);
  });

const MODIFIER_BITS = { alt: 1, option: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 };
const MOUSE_CLICKS = {
  click: { button: 'left', count: 1, did: 'Clicked' },
  doubleclick: { button: 'left', count: 2, did: 'Double-clicked' },
  tripleclick: { button: 'left', count: 3, did: 'Triple-clicked' },
  rightclick: { button: 'right', count: 1, did: 'Right-clicked' },
  middleclick: { button: 'middle', count: 1, did: 'Middle-clicked' },
};

/** Mouse work beyond a plain click: other buttons, several clicks, held keys, drag and drop, drawing, the wheel. */
const handleMouse = (params) =>
  runAction(params, async (tab, step) => {
    const { action, ref, x, y, toRef, toX, toY, path, keys } = params;
    let modifiers = 0;
    for (const k of String(keys || '').split(/[\s,+]+/).filter(Boolean)) {
      const bit = MODIFIER_BITS[k.toLowerCase()];
      if (!bit) throw new Error(`Unknown key "${k}" in keys. Use Shift, Meta, Control or Alt.`);
      modifiers |= bit;
    }
    const num = (v) => typeof v === 'number' && Number.isFinite(v);
    const pointOf = async (r, px, py, noScroll) => {
      if (num(r)) {
        const t = await locate(tab.id, { ref: r, needVisible: true, noScroll });
        if (!t?.found) throw new Error(t?.error || `Ref ${r} is not on this page.`);
        await refuseBlockedAt(tab.id, t.x, t.y);
        return { x: t.x, y: t.y, name: `<${t.tag}> "${t.label}"`, rect: t.rect, frame: t.frame };
      }
      if (num(px) && num(py)) await refuseBlockedAt(tab.id, px, py);
      if (num(px) && num(py)) return { x: px, y: py, name: `(${px}, ${py})`, rect: null };
      return null;
    };
    const points = String(path || '')
      .split(/[;\s]+/)
      .filter(Boolean)
      .map((p) => {
        const [px, py] = p.split(',').map(Number);
        if (!num(px) || !num(py)) throw new Error(`Bad point "${p}" in path. Write it as "x,y x,y …".`);
        return { x: px, y: py };
      });
    await ensureOverlay(tab.id, 'Working…');
    await settle(tab.id);
    for (const p of points) await refuseBlockedAt(tab.id, p.x, p.y);
    let from = await pointOf(ref, x, y);
    if (!from && points.length) from = { ...points.shift(), name: 'the first point', rect: null };
    if (!from) throw new Error('Say where: a ref from browser_read, or x and y.');
    const since = Date.now();
    const finish = async (did, ms) => {
      const after = await afterInput(tab.id, since, ms);
      return { ok: true, detail: `${did}${after.note}`, url: (await chrome.tabs.get(tab.id).catch(() => tab)).url, downloads: after.downloads };
    };

    if (MOUSE_CLICKS[action]) {
      const { button, count, did } = MOUSE_CLICKS[action];
      await overlayCall(tab.id, 'clickAt', from.x, from.y, `${did} ${from.name}`.slice(0, 48), from.rect);
      step.doing = `${did} ${from.name}`;
      const frames = button === 'right' ? await pageFrames(tab.id) : [];
      for (const f of frames) await inPage(tab.id, holdNativeMenu, [], 2000, f).catch(orIfNoDialog(null));
      // Cmd/Ctrl+click and middle click open a link in a background tab, which no page event announces.
      if (button === 'middle' || modifiers & 6) pageOpens.push({ opener: tab.id, url: null, at: Date.now() });
      await asAgentInput(tab.id, () => cdpClick(tab.id, from.x, from.y, { button, count, modifiers }));
      if (button !== 'right') return finish(step.doing);
      await sleep(150);
      const seen = await Promise.all(frames.map((f) => inPage(tab.id, nativeMenuSeen, [], 2000, f).catch(orIfNoDialog(null))));
      const menu = seen.includes('page') ? ' · the page opened its own menu: browser_read shows it' : hasAlerts(tab.id) ? '' : " · the page has no menu of its own here (Chrome's menu is not available to agents)";
      return finish(`${step.doing}${menu}`, 100);
    }

    if (action === 'wheel') {
      const dx = num(toX) ? toX : 0;
      const dy = num(toY) ? toY : num(toX) ? 0 : 400;
      await overlayCall(tab.id, 'moveTo', from.x, from.y, 'Turning the wheel', null);
      step.doing = `Turned the wheel by ${dx},${dy} at ${from.name}`;
      await asAgentInput(tab.id, () => cdpWheel(tab.id, from.x, from.y, dx, dy, modifiers));
      return finish(step.doing, 200);
    }

    if (action === 'drag') {
      const to = await pointOf(toRef, toX, toY);
      if (to && num(toRef) && num(ref)) from = await pointOf(ref, x, y, true); // the second scroll may have moved it
      const way = [from, ...points, ...(to ? [to] : [])].map((p) => ({ x: p.x, y: p.y }));
      if (way.length < 2) throw new Error('Say where to: toRef, or toX and toY, or a path.');
      await overlayCall(tab.id, 'moveTo', from.x, from.y, 'Dragging', from.rect);
      step.doing = `Dragged ${from.name} to ${to ? to.name : 'the end of the path'}`;
      const how = await asAgentInput(tab.id, () => cdpDrag(tab.id, way, modifiers));
      if (!how) throw new Error('Dragging needs the debugger connection, which Chrome refused for this tab.');
      void overlayCall(tab.id, 'moveTo', way.at(-1).x, way.at(-1).y, 'Dropped', null);
      return finish(`${step.doing}${how === 'drop' ? ' (drag and drop)' : ''}`);
    }

    throw new Error(`Unsupported action "${action}".`);
  });

async function handleDialog({ tabId, session = '', accept, text, dialogId }) {
  const tab = await resolveTargetTab(tabId, session, true);
  const answered = await answerDialog(tab.id, Boolean(accept), typeof text === 'string' ? text : undefined, dialogId);
  if (!answered) throw new Error(`No dialog is open in tab [${tab.id}].`);
  await untilDialog(tab.id, sleep(400)).catch(() => {});
  if (answered.type === 'beforeunload' && accept) await untilDialog(tab.id, waitForTabLoad(tab.id)).catch(() => {});
  const now = await chrome.tabs.get(tab.id).catch(() => null);
  const next = dialogText(tab.id);
  return { ok: true, detail: `${accept ? 'Accepted' : 'Dismissed'} the ${answered.type === 'beforeunload' ? '"Leave site?"' : answered.type} box${now ? '' : ' · the tab closed'}${next ? ` · ${next}` : ''}`, url: now?.url };
}

/** "https://site.com" of a document; a sandboxed frame has no origin ("null"), then of the address it came from; '' = none. */
function ownOrigin(origin, url) {
  if (/^https?:/i.test(origin)) return origin;
  try {
    const from = new URL(url).origin;
    return from === 'null' ? '' : from;
  } catch {
    return '';
  }
}

/**
 * Where an upload goes: the document with the field or drop area (the page, or a frame that can be another site's), or
 * the open file picker. `target` is that very document or picker: what the user approved goes nowhere else.
 */
async function uploadPlace(tabId, { ref, selector }) {
  if (ref == null && !selector) {
    const picker = await pickerPlace(tabId);
    if (!picker) throw new Error('No file picker is open. Pass the ref of the file field or drop area.');
    return { target: picker.target, origin: ownOrigin(picker.origin, picker.url), url: picker.url, framed: picker.framed };
  }
  let frame = await frameFor(tabId, { ref, selector });
  if (!frame) {
    const hit = await locate(tabId, { selector, needVisible: false });
    if (!hit?.found) throw new Error(hit?.error || 'File field not found.');
    frame = hit.frame;
  }
  const target = frame.documentId ? { tabId, documentIds: [frame.documentId] } : { tabId, frameIds: [frame.frameId || 0] };
  const [doc] = (await untilDialog(tabId, withTimeout(chrome.scripting.executeScript({ target, func: () => [self.origin, location.href], injectImmediately: true }), 4000))) || [];
  if (!doc?.documentId) throw new Error('The page did not answer. Wait and try again, or reload it.');
  return { frame: { ...frame, documentId: doc.documentId }, target: `doc:${doc.documentId}`, origin: ownOrigin(...doc.result), url: doc.result[1], framed: Boolean(frame.frameId) };
}

const PART_CHARS = 1024 * 1024; // base64 characters per message; a multiple of 4

const handleUpload = (params) =>
  runAction({ ...params, action: 'the upload' }, async (tab, step) => {
    const { ref, selector } = params;
    const files = (params.files || []).map((f) => ({ name: String(f.name), type: String(f.type || ''), parts: String(f.base64 || '').match(new RegExp(`.{1,${PART_CHARS}}`, 'g')) || [] }));
    if (!files.length) throw new Error('No files to attach.');
    await ensureOverlay(tab.id, `Attaching ${files[0].name}`.slice(0, 48));
    await settle(tab.id);
    step.doing = `Attached ${files.map((f) => f.name).join(', ')}`;
    const since = Date.now();
    const { frame, target, url: place } = await uploadPlace(tab.id, { ref, selector });
    const pageUrl = (await chrome.tabs.get(tab.id).catch(() => tab)).url;
    if (target !== params.target) throw new Error('The page changed after the user approved this upload, so nothing was attached. Read the page again; a new upload needs a new approval.');
    let res;
    if (!frame) res = await fillPicker(tab.id, files);
    else {
      for (const [i, f] of files.entries()) {
        await inPage(tab.id, addFilePart, [i, f.name, f.type, ''], 8000, frame);
        for (const part of f.parts) await inPage(tab.id, addFilePart, [i, f.name, f.type, part], 15_000, frame);
      }
      res = await inPage(tab.id, attachFiles, [{ ref, selector }], 8000, frame);
    }
    if (!res?.ok) throw new Error(res?.error || 'The page did not take the file.');
    const after = await afterInput(tab.id, since, 400);
    const now = await chrome.tabs.get(tab.id).catch(() => null);
    const left = !now ? ' · the tab closed after that' : now.url !== pageUrl ? ` · the page moved on to ${now.url} after that` : '';
    return { ok: true, detail: `${res.how === 'dropped' ? 'Dropped' : 'Attached'} ${res.names.map((n) => `"${n}"`).join(', ') || 'the file'}${left}${after.note}`, url: place || pageUrl };
  });

/** Where a call without tabId would go: the app checks the site before anything is read or clicked there. */
async function handleWhere({ tabId, session = '', forAct, upload, ref, selector }) {
  const tab = await resolveTargetTab(tabId, session, Boolean(forAct));
  const at = { id: tab.id, url: tab.url || tab.pendingUrl || '', title: tab.title || '', dialog: dialogOf(tab.id) };
  if (!upload) return at;
  assertWebTab(tab);
  const { target, origin, framed } = await uploadPlace(tab.id, { ref, selector });
  return { ...at, target, origin, framed };
}

// ── The agent waits for the user (sign in, CAPTCHA, payment): a card with a Done button in the agent's tab ──
/** @type {Map<number, { message: string, done: (by: string) => void }>} */
const handoffs = new Map();

async function showHandoff(tabId) {
  const h = handoffs.get(tabId);
  if (!h) return;
  await ensureOverlay(tabId, 'Waiting for you');
  await overlayCall(tabId, 'setHandoff', h.message);
}

async function handleHandoff({ tabId, session = '', message, end }) {
  const tab = await resolveTargetTab(tabId, session, true);
  if (end) {
    handoffs.get(tab.id)?.done('ended');
    return { ok: true };
  }
  await rememberTab(session, tab.id);
  await adoptTab(tab);
  handoffs.get(tab.id)?.done('replaced');
  const by = await new Promise((resolve) => {
    handoffs.set(tab.id, {
      message: String(message || 'The agent needs you here.').slice(0, 240),
      done: (how) => {
        handoffs.delete(tab.id);
        resolve(how);
      },
    });
    void showHandoff(tab.id);
  });
  void overlayCall(tab.id, 'setHandoff', '');
  return { ok: true, by, id: tab.id };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Resolves to null instead of hanging when a page script never answers (its document navigated away). */
function withTimeout(promise, ms) {
  return Promise.race([promise, sleep(ms).then(() => null)]);
}

/**
 * `wait`: a plain pause, or poll for a selector / visible text. Each check is a short separate injection, so a
 * navigation in between (Enter on a search box, then wait for the result page) just means "check again".
 */
async function waitInTab(tabId, { selector, text, ms }) {
  const targeted = Boolean(selector || text);
  const timeoutMs = Math.max(100, Math.min(10_000, Number(ms) || (targeted ? 5000 : 1500)));
  const urlNow = async () => (await chrome.tabs.get(tabId).catch(() => null))?.url;
  if (!targeted) {
    await untilDialog(tabId, sleep(timeoutMs));
    return { ok: true, detail: `Waited ${timeoutMs}ms`, url: await urlNow() };
  }
  // "2000" or "2000ms" as text is almost always meant as a pause: wait that long, and say whether the text is there.
  const asMs = selector || ms ? 0 : Number(/^\s*(\d{3,5})\s*(?:ms)?\s*$/i.exec(text)?.[1]);
  if (asMs >= 500 && asMs <= 10_000) {
    await sleep(asMs);
    const seen = await inPage(tabId, checkWaitTarget, [{ text }], 2000).catch(() => null);
    return { ok: true, detail: `Waited ${asMs}ms${seen?.found ? '' : ` (no text "${text.trim()}" on the page; for a pause use x)`}`, url: await urlNow() };
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await withTimeout(
      chrome.scripting
        .executeScript({ target: { tabId }, args: [{ selector, text }], func: checkWaitTarget, injectImmediately: true })
        .then((r) => r?.[0]?.result)
        .catch(() => null),
      1000,
    );
    const dialog = dialogText(tabId);
    if (dialog) throw new DialogOpened(dialog);
    if (!res?.found) {
      const inFrames = await withTimeout(
        chrome.scripting
          .executeScript({ target: blockedSites.length ? { tabId, documentIds: [...(await frameDocs(tabId)).values()].filter((d) => !d.blocked).map((d) => d.documentId) } : { tabId, allFrames: true }, args: [{ selector, text }], func: checkWaitTarget, injectImmediately: true })
          .then((all) => all.find((r) => r.frameId && r.result?.found)?.result)
          .catch(() => null),
        800,
      );
      if (inFrames) return { ok: true, detail: `${inFrames.detail} (in a frame)`, url: await urlNow() };
    }
    if (res?.found) return { ok: true, detail: res.detail, url: res.url };
    await sleep(150);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${selector || text}.`);
}

/** " · opened new tab [id]" when the action opened tabs, so the agent can follow them. */
function newTabsNote(openerId, since) {
  const ids = recentlyOpened.filter((t) => t.opener === openerId && t.at >= since).map((t) => t.id);
  return ids.length ? ` · opened new tab ${ids.map((id) => `[${id}]`).join(', ')}` : '';
}

async function handleClose({ tabId }) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.pinned) throw new Error('Refusing to close a pinned tab.');
  assertNoDialog(tabId);
  // Attached, so a "Leave site?" box reaches the agent; on its own Chrome would wait for the user, and this call with it.
  if (/^https?:/i.test(tab.url || '')) await ensureCdpAttached(tabId);
  const question = await questionBeforeLeaving(tab, () => chrome.tabs.remove(tabId));
  if (question) throw new Error(`Tab [${tabId}] is not closed yet. ${question.message}`);
  let closed;
  try {
    closed = await untilDialog(tabId, Promise.race([chrome.tabs.remove(tabId).then(() => true), sleep(5000).then(() => false)]));
  } catch (e) {
    if (e instanceof DialogOpened) throw new Error(`Tab [${tabId}] is not closed yet. ${e.message}`);
    throw e;
  }
  if (!closed && (await chrome.tabs.get(tabId).catch(() => null))) throw new Error(`Tab [${tabId}] did not close: the page asks whether to leave, and that was answered with stay.`);
  activeOverlayTabs.delete(tabId);
  const map = await loadSessionTabs();
  for (const [session, id] of map) if (id === tabId) map.delete(session);
  await chrome.storage.local.set({ sessionTabs: [...map] }).catch(() => {});
  return { ok: true };
}

/** Page Stop button: end the current run now and refuse agent calls briefly so the agent asks the user first. */
async function stopFromPage() {
  stoppedUntil = Date.now() + STOP_HOLD_MS;
  endActivity();
  for (const h of [...handoffs.values()]) h.done('stopped');
  await hideAllOverlays();
  await detachAllCdp();
}

async function onBridgeMessage(sock, raw) {
  let req;
  try { req = JSON.parse(raw); } catch { return; }
  if (typeof req?.id !== 'number' || !req.method) return;
  const reply = (payload) => {
    if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ id: req.id, ...payload }));
  };
  if (Date.now() < stoppedUntil) {
    return reply({ error: 'The user pressed Stop in Chrome. Stop using the browser and ask the user before continuing.' });
  }
  touchActivity();
  setAgentAnswersDialogs(Number(req.params?.v) >= 2); // the app has browser_dialog
  if (Array.isArray(req.params?.block)) blockedSites = req.params.block.map(String); // the same for every chat: it is a setting
  try {
    let result;
    if (req.method === 'tabs') result = await handleTabs();
    else if (req.method === 'open') result = await handleOpen(req.params || {});
    else if (req.method === 'read') result = await handleRead(req.params || {});
    else if (req.method === 'act') result = await handleAct(req.params || {});
    else if (req.method === 'close') result = await handleClose(req.params || {});
    else if (req.method === 'mouse') result = await handleMouse(req.params || {});
    else if (req.method === 'dialog') result = await handleDialog(req.params || {});
    else if (req.method === 'upload') result = await handleUpload(req.params || {});
    else if (req.method === 'where') result = await handleWhere(req.params || {});
    else if (req.method === 'handoff') result = await handleHandoff(req.params || {});
    else throw new Error(`Unknown method "${req.method}".`);
    reply({ result });
  } catch (e) {
    reply({ error: String(e?.message || e) });
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'handoff-done') {
    handoffs.get(sender.tab?.id)?.done('user');
    return false;
  }
  if (msg?.type !== 'pause-from-page') return false;
  void stopFromPage().then(() => sendResponse({ ok: true }));
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  activeOverlayTabs.delete(tabId);
  leaveBoxes.delete(tabId);
  lastInputAt.delete(tabId);
  passThroughTimers.delete(tabId);
  handoffs.get(tabId)?.done('closed');
});
// A sign-in moves through several pages; the "Your turn" card has to come along.
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'complete' && handoffs.has(tabId)) void showHandoff(tabId);
});
// The app uses the Chrome (profile) the user used last when nothing says which.
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'focus' }));
});
chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  if (frontTab.get(windowId) !== tabId) frontSince.set(windowId, { tabId, before: frontTab.get(windowId), at: Date.now() });
  frontTab.set(windowId, tabId);
  void giveFrontBack(tabId);
});
chrome.windows.onRemoved.addListener((windowId) => (frontTab.delete(windowId), frontSince.delete(windowId)));

// A tab the agent's click opened (target=_blank link, window.open) joins the Olympus group, so every tab the agent
// caused stays together and is easy to find and close. Chrome puts such a tab in front even when the click was in a
// background tab, and then names the tab the user looks at as its opener (openerTabId). So the opening page is taken
// from its own CDP event, matched to the new tab; either can come first.
const pageOpens = [];
const newTabs = [];

function matchOpenedTabs() {
  for (const list of [pageOpens, newTabs]) while (list.length && Date.now() - list[0].at > 2000) list.shift();
  for (const open of [...pageOpens]) {
    const tab = open.url === null ? newTabs.find((t) => !t.active && /^https?:/.test(t.url)) : newTabs.find((t) => t.url === open.url) || newTabs.find((t) => !t.url || t.url === 'about:blank');
    if (!tab) continue;
    pageOpens.splice(pageOpens.indexOf(open), 1);
    newTabs.splice(newTabs.indexOf(tab), 1);
    void takeOpenedTab(open, tab);
  }
}

async function takeOpenedTab(open, tab) {
  const age = open.at - (lastInputAt.get(open.opener) ?? -Infinity);
  // Too long after the agent's click, or the user was looking at the opener and may have clicked there: their tab.
  if (age > OPENED_BY_AGENT_MS || (tab.front === open.opener && age > 1500)) return;
  recentlyOpened.push({ id: tab.id, opener: open.opener, at: Date.now() });
  if (recentlyOpened.length > 20) recentlyOpened.shift();
  const frontNow = frontTab.get(tab.windowId);
  if (tab.active && tab.front != null && tab.front !== tab.id && (frontNow === tab.id || frontNow === tab.front)) {
    await chrome.tabs.update(tab.front, { active: true }).catch(() => {});
  }
  await ensureOlympusGroup(tab.id, tab.windowId);
}

onPageOpensWindow((opener, url) => {
  pageOpens.push({ opener, url, at: Date.now() });
  matchOpenedTabs();
});
chrome.tabs.onCreated.addListener((tab) => {
  if (tab.id == null || tab.windowId == null) return;
  newTabs.push({ id: tab.id, url: tab.pendingUrl || tab.url || '', active: tab.active, windowId: tab.windowId, front: frontTab.get(tab.windowId), at: Date.now() });
  matchOpenedTabs();
});

// Keyboard Stop (default Alt+Shift+S), for when the page pill is out of reach.
chrome.commands?.onCommand.addListener((command) => {
  if (command === 'stop-agent') void stopFromPage();
});

chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === KEEPALIVE_ALARM) void connect();
});
chrome.runtime.onStartup.addListener(() => void connect());
chrome.runtime.onInstalled.addListener(() => {
  void chrome.storage.local.remove(['paused', 'enabled']); // settings of the removed popup
  void connect();
});
void updateBadge();
void connect();
