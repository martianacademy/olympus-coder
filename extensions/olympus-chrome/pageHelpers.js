/**
 * Olympus Coder Browser — page helpers executed via `chrome.scripting.executeScript` (the extension's isolated world).
 * Each exported function must be completely self-contained (no outer closures). `installPageLib` runs first and leaves
 * the shared parts (refs, names, text search) on `window.__olyPage`; page scripts can't see it.
 */

/** Installs `window.__olyPage` once per document. */
export function installPageLib() {
  const VERSION = 1;
  if (window.__olyPage?.version === VERSION) return;

  // Roles and tags an agent can act on. `cursor: pointer` rows without any of these are found by `pointerRows`.
  const INTERACTIVE =
    'a[href], button, input:not([type="hidden"]), textarea, select, summary, ' +
    '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], ' +
    ['button', 'link', 'textbox', 'searchbox', 'combobox', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'radio', 'checkbox', 'switch', 'treeitem', 'slider', 'spinbutton']
      .map((r) => `[role="${r}"]`)
      .join(', ');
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

  // ── Refs: one number per element for the life of the document, so a later read never hands an old number to
  // another element (an agent that still used it typed into the wrong field).
  const refOfEl = new WeakMap();
  const elOfRef = new Map();
  let nextRef = 1;
  const refFor = (el) => {
    let ref = refOfEl.get(el);
    if (!ref) {
      ref = nextRef++;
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
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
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
    const byIds = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => (id ? document.getElementById(id) : null)).filter(Boolean);
    const type = (el.getAttribute('type') || '').toLowerCase();
    const fromLabels = () => norm([...(el.labels || [])].map(labelText).join(' '));
    const fromAround = () => (type === 'radio' || type === 'checkbox' ? clip(labelText(el.parentElement || el), 60) : '');
    const own = () => {
      if (el.tagName === 'INPUT') return /^(submit|button|reset)$/.test(type) ? el.value : el.getAttribute('alt');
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
      }
    };
    if (document.body) walk(document.body);
    return out;
  };

  /** Every visible element the agent can act on, in page order. */
  const collect = () => {
    const listed = new Set();
    const items = [];
    for (const el of document.querySelectorAll(INTERACTIVE)) {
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
    if (!rows.length) return items;
    for (const el of rows) items.push({ el, control: el, weak: true });
    return items.sort((a, b) => (a.el === b.el ? 0 : a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  };

  /** Keeps the `max` most useful items: what is on screen, then the nearest; off-screen list rows come last. */
  const pickNearest = (items, max) => {
    if (items.length <= max) return items;
    const h = window.innerHeight;
    const scored = items.map((it, i) => {
      const r = it.el.getBoundingClientRect();
      const dist = r.bottom < 0 ? -r.bottom : r.top > h ? r.top - h : 0;
      const hidden = it.weak && isClipped(it.el, r);
      return { it, i, score: dist === 0 && !hidden ? 0 : dist + (it.weak ? 20_000 : 0) + (hidden ? 50_000 : 0) };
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
    const { value, flags } = stateOf(control);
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
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (w.nextNode()) {
        const p = w.currentNode.parentElement;
        const t = norm(w.currentNode.data).toLowerCase();
        if (!p || !t.includes(q) || SKIP.test(p.tagName) || !isVisible(p)) continue;
        (t === q ? exact : part).push(p);
      }
      hits = pick(exact);
      if (!hits.length) hits = pick(items.filter((i) => i.texts.some((t) => t.includes(q))).map((i) => i.el));
      if (!hits.length) hits = pick(part);
    }
    if (hits.length === 1) return { el: hits[0] };
    if (!hits.length) return { error: `No visible element with the text "${clip(norm(query), 60)}". Call browser_read to see what is on the page.` };
    const list = hits.slice(0, 6).map((el) => `[${refFor(el)}] <${el.tagName.toLowerCase()}> ${clip(nameOf(el) || norm(el.innerText), 50)}`);
    return { error: `${hits.length} elements match "${clip(norm(query), 60)}": ${list.join(', ')}${hits.length > 6 ? ', …' : ''}. Use a ref.` };
  };

  const deepActive = () => {
    let a = document.activeElement;
    while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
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
        const el = document.querySelector(opts.selector);
        return el ? { el } : { error: `No element matches the selector "${String(opts.selector).slice(0, 80)}".` };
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

  window.__olyPage = { version: VERSION, norm, clip, isSecret, isBlocked, isVisible, isClipped, isEditable, nameOf, stateOf, collect, pickNearest, describe, deepActive, within, resolve, typing: null };
}

/** Page snapshot: visible text plus the elements the agent can act on, with their refs, values and states. */
export function readPageDom(opts) {
  const L = window.__olyPage;
  const max = opts?.maxElements || 90;
  const from = Math.max(0, Number(opts?.from) || 0);
  const all = L.collect();
  const shown = L.pickNearest(all, max);
  const full = (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
  const text = full.slice(from, from + 12000);
  const notes = [];
  if (document.readyState === 'loading') notes.push('The page is still loading; this is what is there so far.');
  if (shown.length < all.length) {
    notes.push(`${all.length - shown.length} more elements not listed (the ones nearest the visible part are). Scroll and read again, or click by visible text.`);
  }
  if (from + text.length < full.length) {
    notes.push(`Visible text cut: characters ${from}–${from + text.length} of ${full.length}.${opts?.canPage ? ` Read again with from: ${from + text.length} for the rest.` : ''}`);
  }
  return { title: document.title, url: location.href, text, elements: shown.map(L.describe), notes };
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
  if (!hit.el) return { found: false, error: hit.error };
  const el = hit.el;

  let rect = el.getBoundingClientRect();
  if (opts.needVisible && (rect.width < 1 || rect.height < 1)) {
    return { found: false, error: 'That element is hidden on the page now. Call browser_read for what is visible.' };
  }
  const margin = 72;
  const isOff = () => rect.top < margin || rect.bottom > window.innerHeight - margin;
  if (isOff()) {
    const destTop = window.scrollY + rect.top - Math.round(window.innerHeight * 0.42);
    if (window.__olympusOverlay?.smoothScrollTo) {
      await window.__olympusOverlay.smoothScrollTo(destTop, 'Scrolling to element');
    } else {
      // a background tab runs no smooth scroll and throttles timers, so jump there
      el.scrollIntoView({ block: 'center', behavior: document.hidden ? 'instant' : 'smooth' });
      if (!document.hidden) await new Promise((r) => setTimeout(r, 320));
    }
    rect = el.getBoundingClientRect();
  }
  // Inside a scrolling list or pane the window scroll is not enough; a click there would hit something else.
  if (rect.top < 0 || rect.bottom > window.innerHeight || L.isClipped(el, rect)) {
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    rect = el.getBoundingClientRect();
  }

  return {
    found: true,
    tag: el.tagName.toLowerCase(),
    label: L.clip(L.nameOf(el) || L.norm(el.innerText) || el.tagName, 48),
    isSensitive: L.isBlocked(el),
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
  if (!target || (!L.isEditable(target) && target.tagName !== 'IFRAME')) {
    return { ok: false, error: `${name(el)} did not take focus, so there is nothing to type into. Click the field first or use its ref.` };
  }
  if (L.isBlocked(target)) return { ok: false, blocked: true };
  if (opts.clear !== false) {
    if (typeof target.select === 'function') {
      target.select();
    } else if (target.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(target);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  }
  L.typing = target;
  const max = Number(target.maxLength) || 0;
  return {
    ok: true,
    movedTo: L.within(target, el) ? undefined : name(target),
    // One box per digit/part: the page moves focus along as each box fills, so those are typed key by key.
    segmented: max > 0 && max <= 4 && String(opts.text ?? '').length > max,
  };
}

/** After typing: did the text end up in the field? Returns a note for the agent when it did not. */
export function checkTyped(opts) {
  const L = window.__olyPage;
  const el = L.typing;
  L.typing = null;
  if (!el || el.tagName === 'IFRAME' || opts.segmented) return {};
  if (!el.isConnected) return { note: 'the page replaced this field while typing, read the page to check it' };
  // Code editors keep their text elsewhere and empty their input box.
  if (el.closest?.('.CodeMirror, .cm-editor, .monaco-editor, .ace_editor') && !el.isContentEditable) return {};
  const flat = (s) => L.norm(s).replace(/\s/g, '');
  const want = flat(opts.text);
  const now = 'value' in el ? el.value : el.innerText;
  const got = flat(now);
  const same = 'value' in el ? got === want : got.includes(want.slice(0, 24)) || got.includes(want.slice(-24));
  const active = L.deepActive();
  const moved = active && active !== document.body && !L.within(active, el) ? `; focus moved to <${active.tagName.toLowerCase()}> "${L.clip(L.nameOf(active) || active.tagName, 48)}"` : '';
  if (same) return moved ? { note: moved.slice(2) } : {};
  if (L.isSecret(el)) return { note: `the field does not hold the text as typed${moved}` };
  return { note: `the field now shows "${L.clip(L.norm(now), 60)}", not the text as typed${moved}` };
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
  if (!hit.el) throw new Error(hit.error);
  const el = hit.el;

  if (opts.action === 'click') {
    el.click();
    return { ok: true, detail: `Clicked <${el.tagName.toLowerCase()}>`, url: location.href };
  }
  if (opts.action === 'select') {
    const val = String(opts.text ?? '');
    if (el.tagName === 'SELECT') {
      const opt = [...el.options].find((o) => o.value === val || o.text.trim().toLowerCase() === val.trim().toLowerCase());
      if (!opt) throw new Error(`Option "${val}" not found in <select>.`);
      el.value = opt.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, detail: `Selected "${opt.text.trim()}"`, url: location.href };
    }
    throw new Error(`Target <${el.tagName.toLowerCase()}> is not a <select> element. For a custom dropdown, click it open, then click the option by its visible text.`);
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
  if (opts.selector && document.querySelector(opts.selector)) {
    return { found: true, detail: `Matched selector "${opts.selector}"`, url: location.href };
  }
  if (opts.text && (document.body?.innerText || '').includes(opts.text)) {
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
  for (const el of document.querySelectorAll('[data-oly-mask]')) el.removeAttribute('data-oly-mask');
  if (!on) return 0;
  let n = 0;
  for (const el of document.querySelectorAll('input, textarea')) {
    if (!window.__olyPage.isSecret(el)) continue;
    el.setAttribute('data-oly-mask', '');
    n++;
  }
  if (n) {
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = '[data-oly-mask]{filter:blur(7px)!important;color:transparent!important;text-shadow:0 0 8px rgba(0,0,0,.6)!important}';
    (document.head || document.documentElement).appendChild(style);
  }
  return n;
}
