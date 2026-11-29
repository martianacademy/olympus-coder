/**
 * Olympus Coder Browser — page helpers executed via `chrome.scripting.executeScript` (the extension's isolated world).
 * Each exported function must be completely self-contained (no outer closures). `installPageLib` runs first and leaves
 * the shared parts (refs, names, text search) on `window.__olyPage`; page scripts can't see it.
 */

/** Installs `window.__olyPage` once per document. */
export function installPageLib() {
  const VERSION = 2;
  if (window.__olyPage?.version === VERSION) return window.__olyPage.base;

  // Roles and tags an agent can act on. `cursor: pointer` rows without any of these are found by `pointerRows`.
  const INTERACTIVE =
    'a[href], button, input:not([type="hidden"]), textarea, select, summary, ' +
    '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], ' +
    ['button', 'link', 'textbox', 'searchbox', 'combobox', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'radio', 'checkbox', 'switch', 'treeitem', 'slider', 'spinbutton']
      .map((r) => `[role="${r}"]`)
      .join(', ');
  // What only the mouse can do with an element (an attribute says so; listeners added by script can't be seen from here).
  const MOUSE_ONLY = '[draggable="true"], [ondrop], [ondblclick], [oncontextmenu]';
  const mouseHints = (el) =>
    /^(HTML|BODY)$/.test(el.tagName)
      ? []
      : [
          el.getAttribute('draggable') === 'true' && 'draggable',
          el.hasAttribute('ondrop') && 'drop area',
          el.hasAttribute('ondblclick') && !CONTAINERS.test(el.tagName) && 'double-click',
          el.hasAttribute('oncontextmenu') && !CONTAINERS.test(el.tagName) && 'right-click',
        ].filter(Boolean);
  const LIST_ROWS = '[role="option"], [role="treeitem"], [role^="menuitem"]';
  const CONTAINERS = /^(UL|OL|DL|TABLE|THEAD|TBODY|TR|FORM|MAIN|SECTION|ARTICLE|NAV|ASIDE|HEADER|FOOTER)$/;
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|svg|HEAD|IFRAME|CANVAS|VIDEO|AUDIO|OBJECT)$/;
  const OVERLAY_ID = 'olympus-coder-overlay-host';

  const norm = (s) => String(s ?? '').replace(/[\s​ ]+/g, ' ').trim();
  const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

  /** Password, payment-card and one-time-code fields: what is typed there never reaches the agent. */
  const isSecret = (el) => {
    const type = (el.getAttribute?.('type') || '').toLowerCase();
    const ac = (el.getAttribute?.('autocomplete') || '').toLowerCase();
    const name = (el.getAttribute?.('name') || el.id || '').toLowerCase();
    return (
      type === 'password' ||
      ac.includes('password') ||
      ac.startsWith('cc-') ||
      ac === 'one-time-code' ||
      /\b(cvv|cvc|card.?number|credit.?card|otp)\b/.test(name)
    );
  };
  /** The subset the agent may not type into (it may type a one-time code the user gave it). */
  const isBlocked = (el) => {
    const type = (el.getAttribute?.('type') || '').toLowerCase();
    const ac = (el.getAttribute?.('autocomplete') || '').toLowerCase();
    const name = (el.getAttribute?.('name') || '').toLowerCase();
    return type === 'password' || ac.includes('password') || ac.startsWith('cc-') || /\b(cvv|cvc|card.?number|credit.?card)\b/.test(name);
  };

  // ── Shadow DOM: custom elements keep their content in shadow roots (also closed ones) that querySelector can't see.
  const shadowOf = (el) => {
    if (el.id === OVERLAY_ID) return null;
    if (el.shadowRoot) return el.shadowRoot;
    if (!el.localName.includes('-') || !(el instanceof HTMLElement)) return null;
    try {
      return chrome.dom.openOrClosedShadowRoot(el);
    } catch {
      return null;
    }
  };
  /** The document and every shadow root in it, outermost first. */
  const roots = () => {
    const out = [document];
    for (let i = 0; i < out.length && out.length < 500; i++) {
      for (const el of out[i].querySelectorAll('*')) {
        const r = shadowOf(el);
        if (r) out.push(r);
      }
    }
    return out;
  };
  const deepAll = (selector) => roots().flatMap((r) => [...r.querySelectorAll(selector)]);
  const parentOf = (el) => el.parentElement || (el.getRootNode() instanceof ShadowRoot ? el.getRootNode().host : null);
  /** Page order across shadow roots. */
  const hostChain = (el) => {
    const c = [el];
    for (let r; (r = c[0].getRootNode()) instanceof ShadowRoot; ) c.unshift(r.host);
    return c;
  };
  const byPageOrder = (a, b) => {
    const [ca, cb] = [hostChain(a), hostChain(b)];
    for (let i = 0; i < Math.max(ca.length, cb.length); i++) {
      if (!ca[i]) return -1;
      if (!cb[i]) return 1;
      if (ca[i] !== cb[i]) return ca[i].compareDocumentPosition(cb[i]) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    }
    return 0;
  };

  // ── Refs: one number per element for the life of the document, so a later read never hands an old number to
  // another element (an agent that still used it typed into the wrong field).
  const refOfEl = new WeakMap();
  const elOfRef = new Map();
  let nextRef = 1;
  const refFor = (el) => {
    let ref = refOfEl.get(el);
    if (!ref) {
      ref = api.base + nextRef++;
      refOfEl.set(el, ref);
      elOfRef.set(ref, new WeakRef(el));
      if (elOfRef.size > 5000) for (const [r, w] of elOfRef) if (!w.deref()?.isConnected) elOfRef.delete(r);
    }
    return ref;
  };

  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0;
  };
  /** Scrolled out of view inside a scrolling list or pane (its rect can still lie inside the window). */
  const isClipped = (el, r = el.getBoundingClientRect()) => {
    for (let p = parentOf(el); p && p !== document.body && p !== document.documentElement; p = parentOf(p)) {
      const st = getComputedStyle(p);
      if (!/(auto|scroll|hidden|clip)/.test(st.overflowX + st.overflowY)) continue;
      const pr = p.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      if (x < pr.left || x > pr.right || y < pr.top || y > pr.bottom) return true;
    }
    return false;
  };

  const labelText = (root) => {
    let s = '';
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) if (!w.currentNode.parentElement?.closest('select, textarea, script, style')) s += `${w.currentNode.data} `;
    return norm(s);
  };
  const isEditable = (el) =>
    el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(button|submit|reset|image|checkbox|radio|file|range|color|hidden)$/i.test(el.type));

  /** What a person would call this element; never its typed value. */
  const nameOf = (el) => {
    const byIds = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => (id ? el.getRootNode().getElementById?.(id) : null)).filter(Boolean);
    const type = (el.getAttribute('type') || '').toLowerCase();
    const fromLabels = () => norm([...(el.labels || [])].map(labelText).join(' '));
    const fromAround = () => (type === 'radio' || type === 'checkbox' ? clip(labelText(el.parentElement || el), 60) : '');
    const own = () => {
      if (el.tagName === 'INPUT') return /^(submit|button|reset)$/.test(type) ? el.value : el.getAttribute('alt');
      if (el.tagName === 'IMG') return el.getAttribute('alt');
      if (el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.isContentEditable) return '';
      return el.innerText || el.querySelector?.('img[alt]')?.getAttribute('alt') || el.querySelector?.('svg title')?.textContent;
    };
    return (
      norm(el.getAttribute('aria-label')) ||
      norm(byIds.map(labelText).join(' ')) ||
      fromLabels() ||
      norm(el.getAttribute('placeholder')) ||
      norm(own()) ||
      norm(el.getAttribute('title')) ||
      fromAround() ||
      norm(el.getAttribute('name')) ||
      ''
    );
  };

  /** Filled value / chosen state, so the agent can see whether a step worked. */
  const stateOf = (el) => {
    const type = (el.getAttribute('type') || '').toLowerCase();
    const flags = [];
    let value = '';
    if (el.tagName === 'INPUT' && (type === 'checkbox' || type === 'radio')) {
      flags.push(el.checked ? 'checked' : 'not checked');
    } else if (el.tagName === 'SELECT') {
      value = norm([...el.selectedOptions].map((o) => o.text).join(', '));
      const names = [...el.options].map((o) => norm(o.text));
      flags.push(`options: ${clip(names.join(' | '), 110)}`);
    } else if (el.tagName === 'INPUT' && type === 'file') {
      value = [...(el.files || [])].map((f) => f.name).join(', ');
    } else if (isEditable(el)) {
      const raw = 'value' in el ? el.value : el.innerText;
      if (isSecret(el)) value = raw ? '(hidden)' : '';
      else {
        value = clip(norm(raw), 70);
        if (norm(raw).length > 70) flags.push(`${raw.length} chars`);
      }
    }
    if (el.getAttribute('aria-checked') === 'true') flags.push('checked');
    if (el.getAttribute('aria-selected') === 'true') flags.push('selected');
    if (el.getAttribute('aria-pressed') === 'true') flags.push('pressed');
    if (el.getAttribute('aria-expanded') === 'true') flags.push('expanded');
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') flags.push('disabled');
    return { value, flags };
  };

  /** Clickable rows with no role: a click handler the page only shows as a hand cursor (custom dropdown lists). */
  const pointerRows = (listed) => {
    const out = [];
    let scanned = 0;
    const walk = (parent) => {
      for (const c of parent.children) {
        if (++scanned > 8000) return;
        if (c.id === OVERLAY_ID || SKIP.test(c.tagName) || c.tagName === 'LABEL' || listed.has(c)) continue;
        const st = getComputedStyle(c);
        if (st.display === 'none') continue;
        if ((st.cursor === 'pointer' || c.hasAttribute('onclick') || c.tabIndex >= 0) && !CONTAINERS.test(c.tagName) && !/^(listbox|menu|tree|grid|radiogroup|tablist|group)$/.test(c.getAttribute('role') || '')) {
          const text = norm(c.innerText);
          if (text && text.length <= 160 && isVisible(c) && !c.querySelector(INTERACTIVE)) {
            out.push(c);
            continue;
          }
        }
        walk(c);
        const inner = shadowOf(c);
        if (inner) walk(inner);
      }
    };
    if (document.body) walk(document.body);
    return out;
  };

  /** Every visible element the agent can act on, in page order. */
  const collect = () => {
    const listed = new Set();
    const items = [];
    const all = deepAll(INTERACTIVE);
    const shadowed = all.some((el) => el.getRootNode() !== document);
    for (const el of all) {
      if (el.id === OVERLAY_ID) continue;
      if (isVisible(el)) {
        listed.add(el);
        items.push({ el, control: el, weak: el.matches(LIST_ROWS) });
      } else if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
        // Styled checkbox/radio: the real input is invisible, its label is what people click.
        const label = [...(el.labels || [])].find(isVisible);
        if (label && !listed.has(label)) {
          listed.add(label);
          items.push({ el: label, control: el, weak: false });
        }
      }
    }
    const rows = pointerRows(listed);
    const known = new Set([...listed, ...rows]);
    for (const el of deepAll(MOUSE_ONLY)) if (!known.has(el) && mouseHints(el).length && isVisible(el)) rows.push(el);
    if (!rows.length && !shadowed) return items;
    for (const el of rows) items.push({ el, control: el, weak: true });
    return items.sort((a, b) => byPageOrder(a.el, b.el));
  };

  /** Keeps the `max` most useful items: what is on screen, then the nearest; off-screen list rows come last. */
  const pickNearest = (items, max) => {
    if (items.length <= max) return items;
    const h = window.innerHeight;
    const scored = items.map((it, i) => {
      const r = it.el.getBoundingClientRect();
      const dist = r.bottom < 0 ? -r.bottom : r.top > h ? r.top - h : 0;
      const hidden = it.weak && isClipped(it.el, r);
      return { it: { ...it, score: dist }, i, score: dist === 0 && !hidden ? 0 : dist + (it.weak ? 20_000 : 0) + (hidden ? 50_000 : 0) };
    });
    return scored
      .sort((a, b) => a.score - b.score || a.i - b.i)
      .slice(0, max)
      .sort((a, b) => a.i - b.i)
      .map((s) => s.it);
  };

  const describe = (it) => {
    const { el, control } = it;
    const name = nameOf(control);
    const { value, flags: states } = stateOf(control);
    const flags = [...mouseHints(el), ...states];
    const role = el.getAttribute('role');
    return {
      ref: refFor(el),
      tag: el.tagName.toLowerCase() + (role ? ` role=${role.slice(0, 20)}` : ''),
      type: (control.getAttribute('type') || '').toLowerCase() || undefined,
      label: `${clip(name, 90) || (value ? '' : '(unlabeled)')}${value ? ` = "${value}"` : ''}${flags.length ? ` (${flags.join(', ')})` : ''}`.trim(),
      href: el.tagName === 'A' ? el.getAttribute('href')?.slice(0, 140) : undefined,
    };
  };

  /** Finds the one element whose visible label is `query`; several matches are an error, never a guess. */
  const findByText = (query) => {
    const q = norm(query).toLowerCase();
    if (!q) return { error: 'Empty text.' };
    const pick = (cands) => {
      const set = [...new Set(cands)];
      return set.filter((el) => !set.some((o) => o !== el && el.contains(o))); // keep the innermost
    };
    const items = collect().map((it) => ({ el: it.el, texts: [nameOf(it.control), norm(it.el.innerText)].map((s) => s.toLowerCase()).filter(Boolean) }));
    let hits = pick(items.filter((i) => i.texts.includes(q)).map((i) => i.el));
    if (!hits.length) {
      const exact = [];
      const part = [];
      for (const root of roots()) {
        const w = document.createTreeWalker(root === document ? document.body : root, NodeFilter.SHOW_TEXT);
        while (w.nextNode()) {
          const p = w.currentNode.parentElement;
          const t = norm(w.currentNode.data).toLowerCase();
          if (!p || !t.includes(q) || SKIP.test(p.tagName) || !isVisible(p)) continue;
          (t === q ? exact : part).push(p);
        }
      }
      hits = pick(exact);
      if (!hits.length) hits = pick(items.filter((i) => i.texts.some((t) => t.includes(q))).map((i) => i.el));
      if (!hits.length) hits = pick(part);
    }
    if (hits.length === 1) return { el: hits[0] };
    if (!hits.length) return { none: true, error: `No visible element with the text "${clip(norm(query), 60)}". Call browser_read to see what is on the page.` };
    const list = hits.slice(0, 6).map((el) => `[${refFor(el)}] <${el.tagName.toLowerCase()}> ${clip(nameOf(el) || norm(el.innerText), 50)}`);
    return { many: true, error: `${hits.length} elements match "${clip(norm(query), 60)}": ${list.join(', ')}${hits.length > 6 ? ', …' : ''}. Use a ref.` };
  };

  const deepActive = () => {
    let a = document.activeElement;
    for (let r; a && (r = shadowOf(a))?.activeElement; ) a = r.activeElement;
    return a;
  };
  /** Is `node` inside `el` (or `el` itself), shadow roots included? */
  const within = (node, el) => {
    for (let n = node; n; n = n.parentNode || n.host) if (n === el) return true;
    return false;
  };

  /** ref, CSS selector, visible text (`byText`) or the focused element → `{ el }` or `{ error }`. */
  const resolve = (opts) => {
    if (typeof opts.ref === 'number') {
      const el = elOfRef.get(opts.ref)?.deref();
      if (el?.isConnected) return { el };
      return { error: elOfRef.has(opts.ref) ? `Ref ${opts.ref} is gone: the page re-rendered that element. Call browser_read for fresh refs.` : `Ref ${opts.ref} is not on this page. Call browser_read to get fresh refs.` };
    }
    if (opts.selector) {
      try {
        const el = document.querySelector(opts.selector) || deepAll(opts.selector)[0];
        return el ? { el } : { none: true, error: `No element matches the selector "${String(opts.selector).slice(0, 80)}".` };
      } catch {
        return { error: `Invalid CSS selector "${String(opts.selector).slice(0, 80)}".` };
      }
    }
    if (opts.byText) return findByText(opts.byText);
    if (opts.allowActive) {
      const el = deepActive();
      return el ? { el } : { error: 'Nothing on the page has focus.' };
    }
    return { error: 'Say which element: a ref from browser_read, a selector, or for click/hover its visible text or x and y.' };
  };

  /** Text a person sees: shadow roots included, and what images, videos and canvases are. */
  const pageText = () => {
    const parts = [document.body?.innerText || ''];
    for (const root of roots().slice(1)) {
      if (!isVisible(root.host) && !root.host.querySelector('*')) continue;
      for (const el of root.children) if (!SKIP.test(el.tagName)) parts.push(el.innerText || '');
    }
    const media = [];
    for (const el of deepAll('img[alt], video, audio, canvas')) {
      if (media.length >= 40) break;
      const r = el.getBoundingClientRect();
      if (r.width < 24 || r.height < 24) continue;
      const size = `${Math.round(r.width)}x${Math.round(r.height)} at ${Math.round(r.left)},${Math.round(r.top)}`;
      if (el.tagName === 'IMG') {
        const alt = norm(el.alt);
        if (alt && !el.closest('a, button')) media.push(`[image: ${clip(alt, 120)}]`);
      } else if (el.tagName === 'CANVAS') media.push(`[canvas ${size}: drawn pixels, use a screenshot and x,y]`);
      else {
        const t = (n) => (Number.isFinite(n) ? `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}` : '?');
        media.push(`[${el.tagName.toLowerCase()} ${size}: ${el.ended ? 'ended' : el.paused ? 'paused' : 'playing'} ${t(el.currentTime)}/${t(el.duration)}${el.muted ? ', muted' : ''}]`);
      }
    }
    if (media.length) parts.push(media.join('\n'));
    return parts.filter((p) => p.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  };

  /** Which child frame an <iframe> is: its place in the window's frame list (one in a shadow root is not in it). */
  const frameKey = (el) => {
    for (let i = 0; i < window.length; i++) if (window[i] === el.contentWindow) return String(i);
    return `src:${el.src}`;
  };

  // `base` is added to every ref of a frame, so refs are unique across the page's frames (0 = the page itself).
  const api = { version: VERSION, base: 0, slots: [], norm, clip, isSecret, isBlocked, isVisible, isClipped, isEditable, nameOf, stateOf, collect, pickNearest, describe, deepActive, deepAll, within, resolve, pageText, frameKey, shadowOf, overlayId: OVERLAY_ID, typing: null, parts: null };
  window.__olyPage = api;
  return 0;
}

/** In the page itself: a ref range for a frame's document (`base` = slot × 100000). */
export function claimFrameSlot(frameId, documentId) {
  const L = window.__olyPage;
  let i = L.slots.findIndex((s) => s.documentId === documentId);
  if (i < 0) i = L.slots.push({ frameId, documentId }) - 1;
  return i + 1;
}
export function frameOfSlot(slot) {
  return window.__olyPage.slots[slot - 1] || null;
}
export function setRefBase(base) {
  window.__olyPage.base = base;
}

/** A frame's own place in the page: its key in each parent, outermost first (same keys as `frameKey`). */
export function framePath() {
  const path = [];
  for (let w = window; w !== w.parent; w = w.parent) {
    let key = w === window ? `src:${location.href}` : '?';
    for (let i = 0; i < w.parent.length; i++) if (w.parent[i] === w) key = String(i);
    path.unshift(key);
  }
  return { path, origin: self.origin, url: location.href };
}

/** The frames directly inside this document: where their content starts in this viewport, and their scale. */
export function listChildFrames() {
  const L = window.__olyPage;
  const out = [];
  for (const el of L.deepAll('iframe, frame, object, embed')) {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (r.width < 16 || r.height < 12 || st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
    const sx = el.offsetWidth ? r.width / el.offsetWidth : 1;
    const sy = el.offsetHeight ? r.height / el.offsetHeight : 1;
    const pad = (v) => Number.parseFloat(v) || 0;
    const plain = /^I?FRAME$/.test(el.tagName);
    out.push({ key: L.frameKey(el), plain, src: el.src || el.data || '', box: { x: r.left, y: r.top, width: r.width, height: r.height }, sx, sy, x: r.left + (el.clientLeft + pad(st.paddingLeft)) * sx, y: r.top + (el.clientTop + pad(st.paddingTop)) * sy });
  }
  return out;
}

/** The child frame a click at this point of the viewport would land in, and the point inside it; null = this document. */
export function childFrameAt(x, y) {
  const L = window.__olyPage;
  const top = (root) => root.elementsFromPoint(x, y).find((n) => n.id !== L.overlayId);
  let el = top(document);
  for (let r; el && (r = L.shadowOf(el)); ) {
    const inner = top(r);
    if (!inner || inner === el) break;
    el = inner;
  }
  if (!el || !/^(IFRAME|FRAME|OBJECT|EMBED)$/.test(el.tagName)) return null;
  const r = el.getBoundingClientRect();
  const st = getComputedStyle(el);
  const pad = (v) => Number.parseFloat(v) || 0;
  const sx = el.offsetWidth ? r.width / el.offsetWidth : 1;
  const sy = el.offsetHeight ? r.height / el.offsetHeight : 1;
  return { key: L.frameKey(el), src: el.src || el.data || '', x: (x - r.left) / sx - el.clientLeft - pad(st.paddingLeft), y: (y - r.top) / sy - el.clientTop - pad(st.paddingTop) };
}

/** Scrolls the element of a child frame into view. */
export function showChildFrame(key) {
  const L = window.__olyPage;
  L.deepAll('iframe, frame').find((el) => L.frameKey(el) === key)?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
}

/** The key of the child frame that has the focus, or null. */
export function focusedChildFrame() {
  const a = window.__olyPage.deepActive();
  return a && /^(I?FRAME|OBJECT|EMBED)$/.test(a.tagName) ? { key: window.__olyPage.frameKey(a), src: a.src || a.data || '' } : null;
}

/** Is the focus in a password or card field? Keys must not go there either. */
export function focusIsBlocked() {
  const a = window.__olyPage.deepActive();
  return Boolean(a && window.__olyPage.isBlocked(a));
}

/** One frame's snapshot: visible text plus the elements the agent can act on, with their refs, values and states. */
export function readPageDom(opts) {
  const L = window.__olyPage;
  const all = L.collect();
  const shown = L.pickNearest(all, opts?.maxElements || 90);
  return {
    title: document.title,
    url: location.href,
    text: L.pageText().slice(0, 400_000),
    elements: shown.map((it) => ({ ...L.describe(it), score: it.score || 0 })),
    total: all.length,
    loading: document.readyState === 'loading',
    pdf: document.contentType === 'application/pdf',
  };
}

/** The bytes of the PDF this tab shows, as base64 (the viewer itself can't be read). */
export async function readPdfBytes(maxBytes) {
  const res = await fetch(location.href, { credentials: 'include' });
  if (!res.ok) return { error: `HTTP ${res.status}` };
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length > maxBytes) return { error: `it is ${Math.round(buf.length / 1048576)} MB` };
  let bin = '';
  for (let i = 0; i < buf.length; i += 32768) bin += String.fromCharCode(...buf.subarray(i, i + 32768));
  return { base64: btoa(bin) };
}

/**
 * Would this document ask "Leave site?" now? Asked with an event of our own, so Chrome opens no box. Chrome itself asks
 * only in documents someone has clicked or typed in.
 */
export function wouldAskToLeave() {
  if (!navigator.userActivation?.hasBeenActive) return false;
  const e = document.createEvent('BeforeUnloadEvent');
  e.initEvent('beforeunload', false, true);
  window.dispatchEvent(e);
  return e.defaultPrevented || Boolean(e.returnValue);
}
/** The user agreed to leave, and this frame would ask: it is emptied, which takes its question along (frames only). */
export function emptyFrame() {
  if (window !== window.top) document.open();
}

export function viewportInfo() {
  return { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1, scrollX: window.scrollX, scrollY: window.scrollY };
}

/** Has the document been parsed yet? */
export function pageReadyState() {
  return document.readyState;
}

/**
 * Finds the target, scrolls it into view (the window, or the list or pane it sits in), and returns its viewport
 * coordinates, label and whether the agent may type there.
 */
export async function locateTarget(opts) {
  const L = window.__olyPage;
  const hit = L.resolve(opts);
  if (!hit.el) return { found: false, none: hit.none, many: hit.many, error: hit.error };
  const el = hit.el;

  let rect = el.getBoundingClientRect();
  if (opts.needVisible && (rect.width < 1 || rect.height < 1)) {
    return { found: false, error: 'That element is hidden on the page now. Call browser_read for what is visible.' };
  }
  const margin = 72;
  const isOff = () => rect.top < margin || rect.bottom > window.innerHeight - margin;
  if (opts.noScroll) {
    if (rect.bottom < 0 || rect.top > window.innerHeight) return { found: false, error: 'Both ends are not on screen at the same time. Use x,y with a scroll in between, or a smaller move.' };
  } else if (isOff()) {
    const destTop = window.scrollY + rect.top - Math.round(window.innerHeight * 0.42);
    if (window.__olympusOverlay?.smoothScrollTo) {
      await window.__olympusOverlay.smoothScrollTo(destTop, 'Scrolling to element');
    } else {
      // a background tab runs no smooth scroll and throttles timers (and a frame has no overlay), so jump there
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    }
    rect = el.getBoundingClientRect();
  }
  // Inside a scrolling list or pane the window scroll is not enough; a click there would hit something else.
  if (!opts.noScroll && (rect.top < 0 || rect.bottom > window.innerHeight || rect.left < 0 || rect.right > window.innerWidth || L.isClipped(el, rect))) {
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    rect = el.getBoundingClientRect();
  }

  return {
    found: true,
    tag: el.tagName.toLowerCase(),
    label: L.clip(L.nameOf(el) || L.norm(el.innerText) || el.tagName, 48),
    isSensitive: L.isBlocked(el),
    editable: L.isEditable(el),
    inputType: el.tagName === 'INPUT' ? el.type : undefined,
    isFrame: /^I?FRAME$/.test(el.tagName),
    disabled: Boolean(el.disabled || el.getAttribute?.('aria-disabled') === 'true'),
    x: Math.round(rect.left + rect.width / 2),
    y: Math.round(rect.top + rect.height / 2),
    rect: {
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
  };
}

/**
 * Puts focus on the field the text will go to and selects what it holds, so the text replaces it. Clicking a field
 * can move focus on purpose (a button that opens a search box): then that box is the field, and the agent is told.
 */
export function prepareInputFocus(opts) {
  const L = window.__olyPage;
  L.typing = null;
  const hit = L.resolve(opts);
  if (!hit.el) return { ok: false, error: hit.error };
  const el = hit.el;
  const active = L.deepActive();
  // Not for a button that just opened a field and focused it: taking focus back would close it again.
  const openedField = active && !L.isEditable(el) && L.isEditable(active);
  if (!L.within(active, el) && !openedField) el.focus?.({ preventScroll: true });
  const target = L.deepActive();
  const name = (n) => `<${n.tagName.toLowerCase()}> "${L.clip(L.nameOf(n) || n.tagName, 48)}"`;
  if (!target || !L.isEditable(target)) {
    return { ok: false, error: `${name(el)} did not take focus, so there is nothing to type into. Click the field first or use its ref.` };
  }
  if (L.isBlocked(target)) return { ok: false, blocked: true };
  // A field is filled like a form field: the text replaces what it holds. A rich editor can hold a whole document or a
  // mail with its signature, so there the text is added: where the caret is, or at the end when we just clicked in.
  const before = L.norm('value' in target ? target.value : target.innerText);
  const rich = !('value' in target);
  const keep = opts.append || (rich && Boolean(before));
  if (!keep) {
    if (typeof target.select === 'function') target.select();
    else {
      const range = document.createRange();
      range.selectNodeContents(target);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  } else if (!opts.atCaret) {
    if (!rich) target.setSelectionRange?.(target.value.length, target.value.length);
    else {
      const sel = window.getSelection();
      sel?.selectAllChildren(target);
      sel?.collapseToEnd();
    }
  }
  L.typing = { el: target, keep };
  const max = Number(target.maxLength) || 0;
  return {
    ok: true,
    movedTo: L.within(target, el) ? undefined : name(target),
    kept: keep && !opts.append && !opts.atCaret,
    // One box per digit/part: the page moves focus along as each box fills, so those are typed key by key.
    segmented: max > 0 && max <= 4 && String(opts.text ?? '').length > max,
  };
}

/** After typing: did the text end up in the field? Returns a note for the agent when it did not. */
export function checkTyped(opts) {
  const L = window.__olyPage;
  const { el, keep } = L.typing || {};
  L.typing = null;
  if (!el || opts.segmented) return {};
  if (!el.isConnected) return { note: 'the page replaced this field while typing, read the page to check it' };
  // Code editors keep their text elsewhere and empty their input box.
  if (el.closest?.('.CodeMirror, .cm-editor, .monaco-editor, .ace_editor') && !el.isContentEditable) return {};
  const flat = (s) => L.norm(s).replace(/\s/g, '');
  const want = flat(opts.text);
  const now = 'value' in el ? el.value : el.innerText;
  const got = flat(now);
  const same = 'value' in el ? (keep ? got.includes(want) : got === want) : got.includes(want.slice(0, 24)) || got.includes(want.slice(-24));
  const active = L.deepActive();
  const moved = active && active !== document.body && !L.within(active, el) ? `; focus moved to <${active.tagName.toLowerCase()}> "${L.clip(L.nameOf(active) || active.tagName, 48)}"` : '';
  if (same) return moved ? { note: moved.slice(2) } : {};
  if (L.isSecret(el)) return { note: `the field does not hold the text as typed${moved}` };
  return { note: `the field now shows "${L.clip(L.norm(now), 60)}", not the text as typed${moved}` };
}

/** Date, time, colour and slider inputs take a value, not typed text. */
export function setNativeValue(opts) {
  const L = window.__olyPage;
  const hit = L.resolve(opts);
  if (!hit.el) return { ok: false, error: hit.error };
  const el = hit.el;
  const want = String(opts.text ?? '').trim();
  el.focus?.({ preventScroll: true });
  const before = el.value;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, el.type === 'color' ? want.toLowerCase() : want);
  const norm = (v) => (el.type === 'range' ? String(Number(v)) : v.toLowerCase());
  if (norm(el.value) !== norm(want)) {
    const now = el.value;
    if (el.type !== 'range') Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, before);
    const form = { date: '2026-12-25', time: '14:30', 'datetime-local': '2026-12-25T14:30', month: '2026-12', week: '2026-W52', color: '#ff8800' }[el.type];
    if (form) return { ok: false, error: `This ${el.type} field takes a value like ${form}; it did not accept "${want}".` };
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, value: now, note: `the slider takes ${el.min || 0}–${el.max || 100}${el.step ? ` in steps of ${el.step}` : ''}; it is now ${now}` };
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, value: el.value };
}

/** Scrolls the list or pane an element sits in (not the whole page). */
export function scrollPaneOf(opts) {
  const L = window.__olyPage;
  const hit = L.resolve(opts);
  if (!hit.el) return { ok: false, error: hit.error };
  const d = opts.direction || 'down';
  const sideways = d === 'left' || d === 'right';
  const canScroll = (n) => {
    const st = getComputedStyle(n);
    return sideways ? n.scrollWidth - n.clientWidth > 3 && /(auto|scroll|overlay)/.test(st.overflowX) : n.scrollHeight - n.clientHeight > 3 && /(auto|scroll|overlay)/.test(st.overflowY);
  };
  let pane = hit.el;
  while (pane && !canScroll(pane)) pane = pane.parentElement || pane.getRootNode().host;
  pane ||= document.scrollingElement;
  const page = sideways ? pane.clientWidth : pane.clientHeight;
  const step = Math.round(page * 0.8) * (d === 'up' || d === 'left' ? -1 : 1);
  if (d === 'top') pane.scrollTop = 0;
  else if (d === 'bottom') pane.scrollTop = pane.scrollHeight;
  else if (sideways) pane.scrollLeft += step;
  else pane.scrollTop += step;
  return { ok: true, at: Math.round(sideways ? pane.scrollLeft : pane.scrollTop), max: Math.round(sideways ? pane.scrollWidth - pane.clientWidth : pane.scrollHeight - pane.clientHeight) };
}

/**
 * Right click: keeps Chrome's own menu (which only the user could close) from opening when the page shows no menu. The
 * page goes first: its menu code may look at defaultPrevented, so ours runs after its handlers on every element the
 * event passes, and decides where the event ends. Gone after a second, so the user's own right clicks are untouched.
 */
export function holdNativeMenu() {
  const L = window.__olyPage;
  L.menu = null;
  const decide = (e) => {
    if (!e.cancelBubble && e.currentTarget !== window) return;
    L.menu = e.defaultPrevented ? 'page' : 'none';
    e.preventDefault();
  };
  const start = (e) => {
    const path = e.composedPath();
    for (const node of path) node.addEventListener('contextmenu', decide);
    setTimeout(() => path.forEach((node) => node.removeEventListener('contextmenu', decide)), 0);
  };
  window.addEventListener('contextmenu', start, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('contextmenu', start, { capture: true }), 1000);
}
export function nativeMenuSeen() {
  return window.__olyPage.menu;
}

/** Collects an upload in pieces, then puts the files in a file input or drops them on the element. */
export function addFilePart(index, name, type, base64) {
  const L = window.__olyPage;
  if (index === 0 && !base64) L.parts = [];
  if (!base64) return void (L.parts[index] = { name, type, bytes: [] });
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  L.parts[index].bytes.push(bytes);
}
export function attachFiles(opts) {
  const L = window.__olyPage;
  const hit = L.resolve(opts);
  if (!hit.el) return { ok: false, error: hit.error };
  const el = hit.el;
  const dt = new DataTransfer();
  for (const f of L.parts || []) dt.items.add(new File(f.bytes, f.name, { type: f.type }));
  L.parts = null;
  const isFile = (n) => n?.tagName === 'INPUT' && n.type === 'file';
  const input = [el, el.control, el.querySelector?.('input[type="file"]'), el.closest?.('label')?.control].find(isFile);
  if (input) {
    if (dt.files.length > 1 && !input.multiple) return { ok: false, error: 'This file field takes one file.' };
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, how: 'attached', names: [...(input.files || [])].map((f) => f.name) };
  }
  const r = el.getBoundingClientRect();
  const at = { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  el.dispatchEvent(new DragEvent('dragenter', at));
  const over = new DragEvent('dragover', at);
  el.dispatchEvent(over);
  if (!over.defaultPrevented) return { ok: false, error: `<${el.tagName.toLowerCase()}> "${L.clip(L.nameOf(el) || el.tagName, 48)}" is not a file field and takes no dropped files.` };
  el.dispatchEvent(new DragEvent('drop', at));
  return { ok: true, how: 'dropped', names: [...dt.files].map((f) => f.name) };
}

/** Focus for a key press aimed at one element, so the key can't land in whatever had focus before. */
export function focusForKey(opts) {
  const L = window.__olyPage;
  const hit = L.resolve(opts);
  if (!hit.el) return { ok: false, error: hit.error };
  const el = hit.el;
  if (!L.within(L.deepActive(), el)) el.focus?.();
  if (L.within(L.deepActive(), el)) return { ok: true };
  return { ok: false, error: `<${el.tagName.toLowerCase()}> "${L.clip(L.nameOf(el) || el.tagName, 48)}" cannot take focus, so the key was not pressed. Click it first, then press the key without a ref.` };
}

/** DOM fallback for `<select>` or when `chrome.debugger` CDP is unavailable. */
export function domFallbackAct(opts) {
  const L = window.__olyPage;
  const hit = L.resolve({ ...opts, allowActive: true });
  if (!hit.el) return { ok: false, error: hit.error };
  const el = hit.el;

  if (opts.action === 'click') {
    el.click();
    return { ok: true, detail: `Clicked <${el.tagName.toLowerCase()}>`, url: location.href };
  }
  if (opts.action === 'select') {
    const val = String(opts.text ?? '');
    if (el.tagName === 'SELECT') {
      const find = (v) => [...el.options].find((o) => o.value === v || o.text.trim().toLowerCase() === v.trim().toLowerCase());
      const whole = find(val);
      const wanted = whole || !el.multiple ? [whole] : val.split('|').map((v) => find(v.trim()));
      const missing = wanted.indexOf(undefined);
      if (missing >= 0) {
        const names = [...el.options].map((o) => o.text.trim()).slice(0, 25).join(' | ');
        return { ok: false, error: `Option "${el.multiple ? val.split('|')[missing].trim() : val}" not found in <select>. Options: ${names}` };
      }
      if (el.multiple) for (const o of el.options) o.selected = wanted.includes(o);
      else el.value = wanted[0].value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      const names = wanted.map((o) => o.text.trim()).join(', ');
      return { ok: true, detail: `Selected "${names}"${el.multiple && wanted.length < 2 ? ' (this list takes several: "A | B" selects both)' : ''}`, url: location.href };
    }
    return { ok: false, error: `Target <${el.tagName.toLowerCase()}> is not a <select> element. For a custom dropdown, click it open, then click the option by its visible text.` };
  }
  if (opts.action === 'type') {
    el.focus();
    const val = String(opts.text ?? '');
    if ('value' in el) {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
    } else if (el.isContentEditable) {
      el.textContent = val;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, detail: `Typed into <${el.tagName.toLowerCase()}>`, url: location.href };
  }
  if (opts.action === 'press') {
    const key = String(opts.text || 'Enter');
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }));
    return { ok: true, detail: `Pressed ${key}`, url: location.href };
  }
  return { ok: true, detail: `Completed ${opts.action}`, url: location.href };
}

/**
 * One synchronous check for the `wait` action: does the CSS selector or visible text exist right now? The polling
 * loop lives in the service worker, because a script still running when the page navigates (Enter on a search
 * form, then wait) never reports back, and the agent waited the full 20s bridge timeout.
 */
export function checkWaitTarget(opts) {
  const L = window.__olyPage;
  if (opts.selector && (document.querySelector(opts.selector) || L?.deepAll(opts.selector)[0])) {
    return { found: true, detail: `Matched selector "${opts.selector}"`, url: location.href };
  }
  if (opts.text && (L ? L.pageText() : document.body?.innerText || '').includes(opts.text)) {
    return { found: true, detail: `Found text "${String(opts.text).slice(0, 40)}"`, url: location.href };
  }
  return { found: false, url: location.href };
}

/**
 * Blurs secret fields (passwords, card data, one-time codes) for the instant of a screenshot, or removes the
 * blur again (`on: false`), so a screenshot never shows what the text read already leaves out.
 */
export function maskSensitiveFields(on) {
  const STYLE_ID = 'olympus-coder-mask-style';
  document.getElementById(STYLE_ID)?.remove();
  const L = window.__olyPage;
  for (const el of document.querySelectorAll('[data-oly-mask]')) el.removeAttribute('data-oly-mask');
  for (const el of L.masked || []) el.style.filter = '';
  L.masked = [];
  if (!on) return 0;
  let n = 0;
  for (const el of L.deepAll('input, textarea')) {
    if (!L.isSecret(el)) continue;
    n++;
    if (el.getRootNode() === document) el.setAttribute('data-oly-mask', '');
    else {
      // the style below does not reach into shadow roots
      el.style.filter = 'blur(7px)';
      L.masked.push(el);
    }
  }
  if (n) {
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = '[data-oly-mask]{filter:blur(7px)!important;color:transparent!important;text-shadow:0 0 8px rgba(0,0,0,.6)!important}';
    (document.head || document.documentElement).appendChild(style);
  }
  return n;
}
