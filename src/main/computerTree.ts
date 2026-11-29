/**
 * Turns an app's Accessibility tree into short lines for an agent (pure functions, see tests/computerTree.unit.mjs):
 * controls with a [ref], texts, and the containers that tell where they are. Rows and buttons are named by the texts in
 * them, so those texts are not repeated.
 */

/** Read for every element, in this order. */
export const TREE_NAMES = [
  'AXRole',
  'AXSubrole',
  'AXTitle',
  'AXDescription',
  'AXValue',
  'AXEnabled',
  'AXPlaceholderValue',
  'AXHelp',
  'AXIdentifier',
  'AXSelected',
  'AXExpanded',
  'AXDisclosing',
  'AXFocused',
  'AXTitleUIElement',
  'AXURL',
  'AXMenuItemCmdChar',
  'AXMenuItemCmdModifiers',
  'AXMenuItemMarkChar',
] as const;

/** One element as the helper sends it: its number, the index of its parent (-1), depth, values in TREE_NAMES order. */
export type RawNode = [number, number, number, unknown[]];

export interface TreeNode {
  ref: number;
  role: string;
  subrole: string;
  /** What it is called: title, description, label element, texts inside, placeholder, help. */
  name: string;
  value: string;
  enabled: boolean;
  selected: boolean;
  focused: boolean;
  /** undefined = cannot be expanded. */
  expanded?: boolean;
  secure: boolean;
  /** The row, cell, sheet or named group it is in: "Delete" of another invoice is another button. */
  where: string;
  parent: number;
  children: number[];
  url: string;
  cmd: string;
}

const CONTROLS: Record<string, string> = {
  AXButton: 'button',
  AXTextField: 'text field',
  AXTextArea: 'text area',
  AXCheckBox: 'checkbox',
  AXRadioButton: 'radio',
  AXPopUpButton: 'popup',
  AXMenuButton: 'menu button',
  AXComboBox: 'combo box',
  AXLink: 'link',
  AXSlider: 'slider',
  AXIncrementor: 'stepper',
  AXDisclosureTriangle: 'disclosure',
  AXMenuItem: 'menu item',
  AXMenuBarItem: 'menu',
  AXMenuBarExtra: 'menu bar icon',
  AXRow: 'row',
  AXCell: 'cell',
  AXColorWell: 'color',
  AXDateField: 'date',
  AXTimeField: 'time',
  AXDateTimeArea: 'date',
  AXSwitch: 'switch',
  AXToggle: 'switch',
  AXSearchField: 'search field',
  AXSegmentedControl: 'segments',
  AXDockItem: 'dock item',
};
const PLACES: Record<string, string> = {
  AXWindow: 'window',
  AXSheet: 'sheet',
  AXDialog: 'dialog',
  AXDrawer: 'drawer',
  AXPopover: 'popover',
  AXToolbar: 'toolbar',
  AXTabGroup: 'tabs',
  AXTable: 'table',
  AXOutline: 'outline',
  AXList: 'list',
  AXGrid: 'grid',
  AXBrowser: 'columns',
  AXWebArea: 'page',
  AXHeading: 'heading',
  AXMenu: 'open menu',
  AXImage: 'image',
  AXProgressIndicator: 'progress',
  AXBusyIndicator: 'busy',
  AXLevelIndicator: 'level',
};
/** A control whose own name is often missing and whose texts name it. */
const NAMED_BY_TEXTS = new Set(['AXRow', 'AXCell', 'AXButton', 'AXLink', 'AXRadioButton', 'AXCheckBox', 'AXMenuItem', 'AXPopUpButton', 'AXMenuButton', 'AXSwitch', 'AXToggle', 'AXHeading']);
const WINDOW_BUTTONS: Record<string, string> = { AXCloseButton: 'Close window', AXMinimizeButton: 'Minimize window', AXZoomButton: 'Zoom window', AXFullScreenButton: 'Full screen' };
const TEXT_ROLES = new Set(['AXTextField', 'AXTextArea', 'AXComboBox', 'AXSearchField']);

export const isTextRole = (role: string) => TEXT_ROLES.has(role);

/** One line, without invisible direction marks (WhatsApp puts one before its name). */
export const clean = (s: string) => s.replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\ufffc]/g, '').replace(/\s+/g, ' ').trim();
export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const text = (v: unknown): string => {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(Math.round(v * 1000) / 1000);
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  return '';
};

/** "⌘S" from a menu item's key. Modifiers: 1 shift, 2 option, 4 control, 8 = no command. */
export function shortcut(char: unknown, modifiers: unknown): string {
  if (typeof char !== 'string' || !char.trim()) return '';
  const m = typeof modifiers === 'number' ? modifiers : 0;
  return `${m & 16 ? '🌐' : ''}${m & 4 ? '⌃' : ''}${m & 2 ? '⌥' : ''}${m & 1 ? '⇧' : ''}${m & 8 ? '' : '⌘'}${char.toUpperCase()}`;
}

export function buildTree(raw: RawNode[]): TreeNode[] {
  const nodes: TreeNode[] = raw.map(([ref, parent, , v]) => {
    const at = (k: (typeof TREE_NAMES)[number]) => v[TREE_NAMES.indexOf(k)];
    const role = text(at('AXRole'));
    const subrole = text(at('AXSubrole'));
    const secure = subrole === 'AXSecureTextField';
    const value = at('AXValue');
    const exp = at('AXDisclosing') ?? at('AXExpanded');
    const id = text(at('AXIdentifier'));
    let shown = secure ? (text(value) ? '(hidden)' : '') : clean(text(value));
    if (role === 'AXCheckBox' || role === 'AXRadioButton' || role === 'AXSwitch' || role === 'AXToggle') shown = { '0': 'off', '1': 'on', '2': 'mixed' }[shown] ?? shown;
    const mark = text(at('AXMenuItemMarkChar'));
    if (role === 'AXMenuItem' && mark) shown = mark;
    return {
      ref,
      role,
      subrole,
      name: clean(text(at('AXTitle'))) || clean(text(at('AXDescription'))) || WINDOW_BUTTONS[subrole] || '',
      value: shown,
      enabled: at('AXEnabled') !== false,
      selected: at('AXSelected') === true,
      focused: at('AXFocused') === true,
      expanded: typeof exp === 'boolean' ? exp : undefined,
      secure,
      where: '',
      parent,
      children: [],
      url: text(at('AXURL')),
      cmd: shortcut(at('AXMenuItemCmdChar'), at('AXMenuItemCmdModifiers')),
      // only for naming, below
      ...({ label: (at('AXTitleUIElement') as { h?: number } | null)?.h, hint: clean(text(at('AXPlaceholderValue'))) || clean(text(at('AXHelp'))) || (id && !/^_NS:|^\d+$|^[0-9a-f-]{30,}$/i.test(id) ? clean(id) : '') } as object),
    };
  });
  nodes.forEach((n, i) => n.parent >= 0 && nodes[n.parent]?.children.push(i));
  const byRef = new Map(nodes.map((n) => [n.ref, n]));
  const texts = (i: number, out: string[], budget: { left: number }): string[] => {
    for (const c of nodes[i].children) {
      const n = nodes[c];
      if (budget.left <= 0) break;
      if (n.role === 'AXStaticText' || n.role === 'AXHeading' || n.role === 'AXImage' || (n.role === 'AXTextField' && nodes[i].role !== 'AXWindow')) {
        const t = n.role === 'AXImage' ? n.name : n.value || n.name;
        if (t && out[out.length - 1] !== t) {
          out.push(t);
          budget.left -= t.length;
        }
      } else if (n.role === 'AXButton' && n.name) continue;
      texts(c, out, budget);
    }
    return out;
  };
  nodes.forEach((n, i) => {
    const extra = n as TreeNode & { label?: number; hint?: string };
    if (!n.name && extra.label !== undefined) {
      const l = byRef.get(extra.label);
      if (l) n.name = l.value || l.name;
    }
    if (!n.name && NAMED_BY_TEXTS.has(n.role)) n.name = texts(i, [], { left: 140 }).join(' · ');
    if (!n.name && extra.hint) n.name = extra.hint;
    delete extra.label;
    delete extra.hint;
  });
  for (const n of nodes) {
    for (let p = n.parent; p >= 0; p = nodes[p].parent) {
      const c = nodes[p];
      if (c.name && (c.role === 'AXRow' || c.role === 'AXCell' || c.role === 'AXSheet' || c.role === 'AXGroup')) {
        n.where = `${c.role} ${c.name}`;
        break;
      }
    }
  }
  return nodes;
}

/** What an element is, in one short phrase: `button "Save"`. Used in results and errors. */
export function describeNode(n: TreeNode): string {
  const kind = CONTROLS[n.role] ?? PLACES[n.role] ?? (n.role === 'AXStaticText' ? 'text' : n.role.replace(/^AX/, '').toLowerCase());
  if (n.role === 'AXStaticText') return `text "${clip(n.value || n.name, 80)}"`;
  return `${n.secure ? 'password field' : kind}${n.name ? ` "${clip(n.name, 80)}"` : ''}`;
}

/** Most elements say "not expanded" though there is nothing to expand (Chromium: all of them). */
const NEVER_EXPANDS = new Set(['AXMenuItem', 'AXMenuBarItem', 'AXMenu', 'AXWindow', 'AXCell', 'AXStaticText', 'AXWebArea']);
const CAN_EXPAND = new Set(['AXDisclosureTriangle', 'AXComboBox']);

function lineOf(n: TreeNode, valueMax: number, canExpand: boolean): string {
  const states = [
    n.enabled ? '' : 'disabled',
    n.selected && n.role !== 'AXRadioButton' ? 'selected' : '',
    n.expanded === undefined || !canExpand ? '' : n.expanded ? 'expanded' : 'collapsed',
    n.focused && n.role !== 'AXWindow' ? 'focused' : '',
  ].filter(Boolean);
  const value = n.value && n.value !== n.name ? ` = "${clip(n.value, valueMax)}"` : '';
  const url = n.role === 'AXWebArea' && n.url && !n.url.startsWith('data:') ? ` (${clip(n.url, 200)})` : '';
  return `${describeNode(n)}${value}${n.cmd ? ` ${n.cmd}` : ''}${url}${states.length ? ` (${states.join(', ')})` : ''}`;
}

export interface TreeLine {
  ref: number;
  text: string;
  depth: number;
}

/** Long lists are cut to this many lines in a normal read, so the rest of the window is seen too. */
export const LIST_LINES = 40;
const LISTS = new Set(['AXTable', 'AXOutline', 'AXList', 'AXGrid', 'AXCollection', 'AXBrowser']);

/** The lines worth showing. A text that its control's name already says is left out. */
export function treeLines(nodes: TreeNode[], valueMax = 200, listMax = Infinity): TreeLine[] {
  const out: TreeLine[] = [];
  const hasTriangle = (i: number, deep = 0): boolean => deep < 4 && nodes[i].children.some((c) => nodes[c].role === 'AXDisclosureTriangle' || (nodes[c].role !== 'AXRow' && hasTriangle(c, deep + 1)));
  const visit = (i: number, depth: number, said: string) => {
    const n = nodes[i];
    let next = depth;
    let saidHere = said;
    const control = n.role in CONTROLS;
    const place = n.role in PLACES;
    const group = !control && !place && n.name && (n.role === 'AXGroup' || n.role === 'AXRadioGroup' || n.role === 'AXSplitGroup' || n.role === 'AXScrollArea');
    if (n.role === 'AXStaticText') {
      const t = n.value || n.name;
      if (t && !said.includes(t)) out.push({ ref: n.ref, text: `"${clip(t, valueMax)}"`, depth });
    } else if (control || (place && (n.role !== 'AXImage' || (n.name && !said.includes(n.name)))) || group) {
      // A cell that only repeats its row says nothing new.
      const repeats = n.role === 'AXCell' && Boolean(said) && (!n.name || said.includes(n.name)) && !n.value;
      const quiet = (n.role === 'AXTabGroup' || n.role === 'AXList' || n.role === 'AXToolbar') && !n.name && !n.children.length;
      // A menu item that is a separator.
      const empty = n.role === 'AXMenuItem' && !n.name;
      if (!repeats && !quiet && !empty) {
        out.push({ ref: n.ref, text: group ? `group "${clip(n.name, 80)}"` : lineOf(n, n.role === 'AXTextArea' ? Math.max(valueMax, 600) : valueMax, n.expanded === true ? !NEVER_EXPANDS.has(n.role) : n.role === 'AXRow' ? hasTriangle(i) : CAN_EXPAND.has(n.role)), depth });
        next = depth + 1;
      }
      if (NAMED_BY_TEXTS.has(n.role) && n.name) saidHere = `${said}\n${n.name}`;
    }
    // Not only lists: a grid can be a plain group with hundreds of cells in it.
    const max = LISTS.has(n.role) ? listMax : n.role === 'AXWindow' || n.role === 'AXToolbar' ? Infinity : listMax * 1.5;
    const kids = n.children.length > max ? n.children.slice(0, max) : n.children;
    for (const c of kids) visit(c, next, saidHere);
    if (kids.length < n.children.length) out.push({ ref: n.ref, text: `… ${n.children.length - kids.length} more in this list: read it with this ref, or use find`, depth: next });
  };
  nodes.forEach((n, i) => n.parent < 0 && visit(i, 0, ''));
  return out;
}

export const printLine = (l: TreeLine) => `${'  '.repeat(Math.min(l.depth, 6))}[${l.ref}] ${l.text}`;

/** The menu bar: `short` = one line per menu with its items, `flat` = every item with its path. */
export function menuLines(nodes: TreeNode[]): { short: string[]; flat: string[] } {
  const short: string[] = [];
  const flat: string[] = [];
  const label = (n: TreeNode) => `${n.name}${n.cmd ? ` ${n.cmd}` : ''}${n.value ? ` (${n.value})` : ''}${n.enabled ? '' : ' (off)'}`;
  const items = (n: TreeNode): TreeNode[] => n.children.flatMap((c) => (nodes[c].role === 'AXMenu' ? items(nodes[c]) : nodes[c].name ? [nodes[c]] : []));
  const visit = (n: TreeNode, path: string) => {
    for (const c of items(n)) {
      const at = `${path} > ${c.name}`;
      if (items(c).length) visit(c, at);
      else flat.push(`[${c.ref}] ${path} > ${label(c)}`);
    }
  };
  for (const root of nodes.filter((n) => n.parent < 0)) {
    for (const menu of items(root)) {
      short.push(`${menu.name}: ${items(menu).map((c) => (items(c).length ? `${c.name} ▸` : label(c))).join(' · ') || '(empty)'}`);
      visit(menu, menu.name);
    }
  }
  return { short, flat };
}

/** Lines that came, went or changed between two reads, for "what did my action do". */
export function diffLines(before: TreeLine[], after: TreeLine[], max = 14): string[] {
  const was = new Map(before.map((l) => [l.ref, l.text]));
  const now = new Set(after.map((l) => l.ref));
  const texts = new Set(before.map((l) => l.text));
  const changed: string[] = [];
  for (const l of after) {
    const old = was.get(l.ref);
    if (old === undefined) {
      if (!texts.has(l.text)) changed.push(`+ [${l.ref}] ${l.text}`); // a rebuilt element that says the same is no news
    } else if (old !== l.text) changed.push(`~ [${l.ref}] ${l.text}`);
  }
  const stays = new Set(after.map((l) => l.text));
  for (const l of before) if (!now.has(l.ref) && !stays.has(l.text)) changed.push(`- ${l.text}`);
  return changed.length > max ? [...changed.slice(0, max), `… ${changed.length - max} more changes`] : changed;
}

/** "File > Export as PDF…" → the path to look up in the menu bar. */
export const menuPath = (s: string) => s.split(/\s*(?:>|→|›)\s*/).map((p) => p.trim()).filter(Boolean);
export const sameLabel = (a: string, b: string) => {
  const f = (s: string) => clean(s).replace(/(\.\.\.|…)$/, '').trim().toLowerCase();
  return f(a) === f(b);
};

const KEYS: Record<string, number> = {
  return: 36, enter: 36, tab: 48, space: 49, backspace: 51, delete: 51, escape: 53, esc: 53, forwarddelete: 117,
  left: 123, arrowleft: 123, right: 124, arrowright: 124, down: 125, arrowdown: 125, up: 126, arrowup: 126,
  home: 115, end: 119, pageup: 116, pagedown: 121,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111,
};
/** US key codes: what a shortcut needs. Plain text is sent as text, not as codes. */
const LETTERS: Record<string, number> = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17, '1': 18, '2': 19, '3': 20, '4': 21, '6': 22, '5': 23,
  '=': 24, '9': 25, '7': 26, '-': 27, '8': 28, '0': 29, ']': 30, o: 31, u: 32, '[': 33, i: 34, p: 35, l: 37, j: 38, "'": 39, k: 40, ';': 41, '\\': 42, ',': 43, '/': 44, n: 45, m: 46, '.': 47, '`': 50,
};
const FLAGS: Record<string, number> = { cmd: 0x100000, command: 0x100000, meta: 0x100000, super: 0x100000, shift: 0x20000, alt: 0x80000, option: 0x80000, opt: 0x80000, ctrl: 0x40000, control: 0x40000 };

export interface KeyPress {
  code: number;
  flags: number;
  /** The character, for a menu shortcut look-up. */
  char: string;
  times: number;
}

/** "Cmd+Shift+S", "Return", "Down*3". Throws on a key it does not know. */
export function parseKey(input: string): KeyPress {
  const m = /^(.*?)(?:\s*\*\s*(\d{1,3}))?$/.exec(input.trim());
  const times = Math.min(100, Math.max(1, Number(m?.[2] ?? 1)));
  const body = (m?.[1] ?? '').trim();
  const parts = body === '+' ? ['+'] : body.endsWith('++') ? [...body.slice(0, -2).split('+'), '+'] : body.split('+');
  const key = parts.pop()!.trim();
  let flags = 0;
  for (const p of parts) {
    const f = FLAGS[p.trim().toLowerCase()];
    if (!f) throw new Error(`Unknown modifier "${p}". Use Cmd, Shift, Alt, Ctrl.`);
    flags |= f;
  }
  const low = key.toLowerCase();
  const code = KEYS[low] ?? LETTERS[low];
  if (code === undefined) throw new Error(`Unknown key "${key}". Use a letter or digit, Return, Tab, Escape, Space, Delete, arrows, Home, End, PageUp, PageDown, F1–F12. To enter text use type.`);
  if (key.length === 1 && key !== low && /[A-Z]/.test(key) && !parts.length) flags |= FLAGS.shift;
  return { code, flags, char: key.length === 1 ? low : '', times };
}

/** The menu shortcut a key press stands for, in AXMenuItemCmdModifiers terms; null when Cmd is not held. */
export function menuModifiers(flags: number): number | null {
  if (!(flags & FLAGS.cmd)) return null;
  return (flags & FLAGS.shift ? 1 : 0) | (flags & FLAGS.alt ? 2 : 0) | (flags & FLAGS.ctrl ? 4 : 0);
}

/** Text as key events: whole characters, at most 16 units each; a line break is Return. (A tab is refused before: it moves on.) */
export function typeEvents(s: string): { code?: number; text?: string }[] {
  const out: { code?: number; text?: string }[] = [];
  let chunk = '';
  const flush = () => {
    if (chunk) out.push({ text: chunk });
    chunk = '';
  };
  for (const ch of s.replace(/\r\n?/g, '\n')) {
    if (ch === '\n') {
      flush();
      out.push({ code: 36, text: '\r' });
    } else if (chunk.length + ch.length > 16) {
      flush();
      chunk = ch;
    } else chunk += ch;
  }
  flush();
  return out;
}
