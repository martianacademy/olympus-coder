// Unit tests for src/main/computerTree.ts: an app's Accessibility tree as short lines, keys, menu paths.
import { registerHooks } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const APP = dirname(dirname(fileURLToPath(import.meta.url)));
registerHooks({ resolve: (spec, ctx, next) => { try { return next(spec, ctx); } catch (e) { if (spec.startsWith('.')) return next(`${spec}.ts`, ctx); throw e; } } });
const T = await import(`${APP}/src/main/computerTree.ts`);

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); console.log(`  PASS  ${name}`); pass++; } catch (e) { console.error(`  FAIL  ${name}\n    ${e.stack || e}`); fail++; }
}
/** [ref, parent index, attributes] → what the helper sends. */
const raw = (rows) => rows.map(([ref, parent, attrs], i) => {
  let depth = 0;
  for (let p = parent; p >= 0; p = rows[p][1]) depth++;
  void i;
  return [ref, parent, depth, T.TREE_NAMES.map((n) => attrs[n] ?? null)];
});
const lines = (rows) => T.treeLines(T.buildTree(raw(rows))).map(T.printLine);

test('controls get a ref, a name, a value and states; plain groups say nothing', () => {
  assert.deepEqual(
    lines([
      [1, -1, { AXRole: 'AXWindow', AXTitle: 'Orders' }],
      [2, 0, { AXRole: 'AXGroup' }],
      [3, 1, { AXRole: 'AXButton', AXTitle: 'Save', AXEnabled: false }],
      [4, 1, { AXRole: 'AXTextField', AXDescription: 'Name', AXValue: 'Ann', AXFocused: true }],
      [5, 1, { AXRole: 'AXCheckBox', AXTitle: 'Loud', AXValue: 1 }],
      [6, 1, { AXRole: 'AXStaticText', AXValue: 'Total 3' }],
      [7, 1, { AXRole: 'AXSlider', AXDescription: 'Size', AXValue: 20.12345 }],
    ]),
    ['[1] window "Orders"', '  [3] button "Save" (disabled)', '  [4] text field "Name" = "Ann" (focused)', '  [5] checkbox "Loud" = "on"', '  [6] "Total 3"', '  [7] slider "Size" = "20.123"'],
  );
});
test('a password is never shown', () => {
  const out = lines([[1, -1, { AXRole: 'AXTextField', AXSubrole: 'AXSecureTextField', AXDescription: 'Secret', AXValue: 'hunter2' }]]);
  assert.deepEqual(out, ['[1] password field "Secret" = "(hidden)"']);
});
test('a row is named by its texts, which are not repeated', () => {
  assert.deepEqual(
    lines([
      [1, -1, { AXRole: 'AXTable', AXDescription: 'Files' }],
      [2, 0, { AXRole: 'AXRow', AXSelected: true, AXDisclosing: false }],
      [3, 1, { AXRole: 'AXCell' }],
      [4, 2, { AXRole: 'AXStaticText', AXValue: 'a.txt' }],
      [5, 1, { AXRole: 'AXCell' }],
      [6, 4, { AXRole: 'AXStaticText', AXValue: '3 KB' }],
      [7, 4, { AXRole: 'AXButton', AXTitle: 'Open' }],
    ]),
    ['[1] table "Files"', '  [2] row "a.txt · 3 KB" (selected)', '    [7] button "Open"'],
  );
});
test('only a row with a triangle says collapsed', () => {
  const out = lines([
    [1, -1, { AXRole: 'AXOutline' }],
    [2, 0, { AXRole: 'AXRow', AXDisclosing: false }],
    [3, 1, { AXRole: 'AXCell' }],
    [4, 2, { AXRole: 'AXDisclosureTriangle' }],
    [5, 2, { AXRole: 'AXStaticText', AXValue: 'Folder' }],
  ]);
  assert.equal(out[1], '  [2] row "Folder" (collapsed)');
});
test('a field takes its label element, an image button its tooltip, invisible marks go', () => {
  assert.deepEqual(
    lines([
      [1, -1, { AXRole: 'AXStaticText', AXValue: 'City' }],
      [2, -1, { AXRole: 'AXTextField', AXTitleUIElement: { h: 1 } }],
      [3, -1, { AXRole: 'AXButton', AXHelp: 'Refresh' }],
      [4, -1, { AXRole: 'AXButton', AXIdentifier: '_NS:12' }],
      [5, -1, { AXRole: 'AXWindow', AXTitle: '‎WhatsApp' }],
      [6, -1, { AXRole: 'AXButton', AXSubrole: 'AXCloseButton' }],
    ]),
    ['[1] "City"', '[2] text field "City"', '[3] button "Refresh"', '[4] button', '[5] window "WhatsApp"', '[6] button "Close window"'],
  );
});
test('a long list is cut, and says how to read on', () => {
  const rows = [[1, -1, { AXRole: 'AXList' }], ...Array.from({ length: 50 }, (_, i) => [2 + i, 0, { AXRole: 'AXStaticText', AXValue: `Line ${i}` }]), [90, -1, { AXRole: 'AXButton', AXTitle: 'After' }]];
  const l = T.treeLines(T.buildTree(raw(rows)), 200, 40).map(T.printLine);
  assert.equal(l.length, 43);
  assert.equal(l[41], '  [1] … 10 more in this list: read it with this ref, or use find');
  assert.equal(l[42], '[90] button "After"');
});
test('Chromium says "not expanded" everywhere: not repeated', () => {
  assert.deepEqual(lines([[1, -1, { AXRole: 'AXButton', AXTitle: 'A', AXExpanded: false }], [2, -1, { AXRole: 'AXButton', AXTitle: 'B', AXExpanded: true }], [3, -1, { AXRole: 'AXComboBox', AXTitle: 'C', AXExpanded: false }]]), ['[1] button "A"', '[2] button "B" (expanded)', '[3] combo box "C" (collapsed)']);
});
test('menus: short lists, full paths, shortcuts, off items', () => {
  const m = T.menuLines(T.buildTree(raw([
    [1, -1, { AXRole: 'AXMenuBar' }],
    [2, 0, { AXRole: 'AXMenuBarItem', AXTitle: 'File' }],
    [3, 1, { AXRole: 'AXMenu' }],
    [4, 2, { AXRole: 'AXMenuItem', AXTitle: 'Save As…', AXMenuItemCmdChar: 'S', AXMenuItemCmdModifiers: 1 }],
    [5, 2, { AXRole: 'AXMenuItem' }],
    [6, 2, { AXRole: 'AXMenuItem', AXTitle: 'Export' }],
    [7, 5, { AXRole: 'AXMenu' }],
    [8, 6, { AXRole: 'AXMenuItem', AXTitle: 'PDF', AXEnabled: false }],
  ])));
  assert.deepEqual(m.short, ['File: Save As… ⇧⌘S · Export ▸']);
  assert.deepEqual(m.flat, ['[4] File > Save As… ⇧⌘S', '[8] File > Export > PDF (off)']);
});
test('what changed: new, changed, gone; a rebuilt element that says the same is no news', () => {
  const a = [{ ref: 1, text: 'button "A"', depth: 0 }, { ref: 2, text: '"Count 1"', depth: 0 }, { ref: 3, text: '"Old"', depth: 0 }, { ref: 4, text: '"Same"', depth: 0 }];
  const b = [{ ref: 1, text: 'button "A"', depth: 0 }, { ref: 2, text: '"Count 2"', depth: 0 }, { ref: 9, text: '"New"', depth: 0 }, { ref: 10, text: '"Same"', depth: 0 }];
  assert.deepEqual(T.diffLines(a, b), ['~ [2] "Count 2"', '+ [9] "New"', '- "Old"']);
  assert.deepEqual(T.diffLines(a, a), []);
  assert.equal(T.diffLines([], Array.from({ length: 30 }, (_, i) => ({ ref: i + 1, text: `t${i}`, depth: 0 }))).length, 15);
});
test('keys', () => {
  assert.deepEqual(T.parseKey('Return'), { code: 36, flags: 0, char: '', times: 1 });
  assert.deepEqual(T.parseKey('Down*3'), { code: 125, flags: 0, char: '', times: 3 });
  assert.deepEqual(T.parseKey('Cmd+Shift+s'), { code: 1, flags: 0x120000, char: 's', times: 1 });
  assert.equal(T.menuModifiers(T.parseKey('cmd+alt+S').flags), 2);
  assert.equal(T.menuModifiers(T.parseKey('shift+Tab').flags), null);
  assert.throws(() => T.parseKey('Hyper+S'), /Unknown modifier/);
  assert.throws(() => T.parseKey('Banana'), /Unknown key/);
});
test('text becomes whole characters, line breaks become Return', () => {
  assert.deepEqual(T.typeEvents('ab\ncd'), [{ text: 'ab' }, { code: 36, text: '\r' }, { text: 'cd' }]);
  const ev = T.typeEvents('😀'.repeat(20));
  assert.equal(ev.map((e) => e.text).join(''), '😀'.repeat(20));
  assert.ok(ev.every((e) => e.text.length <= 16 && e.text.length % 2 === 0), 'no half characters');
});
test('menu paths and labels', () => {
  assert.deepEqual(T.menuPath('File > Save As…'), ['File', 'Save As…']);
  assert.ok(T.sameLabel('Save As…', 'save as...') && T.sameLabel('Save As', 'Save As…') && !T.sameLabel('Save', 'Save As'));
});
console.log(`\nComputer tree: ${pass}/${pass + fail} passed.`);
process.exit(fail ? 1 : 0);
