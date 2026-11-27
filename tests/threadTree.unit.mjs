// Unit tests: moving sessions inside a project's tree (sidebar drag and drop, "Move into…") — src/shared/threadTree.ts.
// Run: node tests/threadTree.unit.mjs   (Node ≥ 23 strips the TypeScript types itself; no Electron needed)
import assert from 'node:assert/strict';

const { clearableMeta, isSelfOrDescendant, moveError, parentForDrop, shownParent } = await import('../src/shared/threadTree.ts');

let pass = 0;
const test = (name, fn) => {
  fn();
  pass++;
  console.log(`ok - ${name}`);
};

// Project P:  A ─ B ─ C      D      (E's parent was deleted)      Q: X
const n = (id, parentId, projectId = 'P') => ({ id, projectId, ...(parentId ? { parentId } : {}) });
const LIST = [n('A'), n('B', 'A'), n('C', 'B'), n('D'), n('E', 'gone'), n('X', undefined, 'Q')];
const get = (id) => LIST.find((x) => x.id === id);

test('drop inside a row makes it the parent', () => {
  assert.equal(parentForDrop(LIST, get('D'), 'inside'), 'D');
  assert.equal(parentForDrop(LIST, get('B'), 'inside'), 'B');
});

test('drop before/after a row gives the parent of that row (sibling)', () => {
  assert.equal(parentForDrop(LIST, get('C'), 'before'), 'B');
  assert.equal(parentForDrop(LIST, get('B'), 'after'), 'A');
});

test('sibling of a main session becomes a main session (no parent)', () => {
  assert.equal(parentForDrop(LIST, get('A'), 'after'), undefined);
  assert.equal(parentForDrop(LIST, get('D'), 'before'), undefined);
});

test('sub-session moved next to its parent: the immediate parent goes, the grandparent becomes its parent', () => {
  // C (under B, under A) dropped beside B → its parent is A.
  assert.equal(parentForDrop(LIST, get('B'), 'after'), 'A');
  assert.equal(moveError(LIST, 'C', 'A'), null);
});

test('a row whose parent is missing counts as top level', () => {
  assert.equal(parentForDrop(LIST, get('E'), 'after'), undefined);
  assert.equal(shownParent(LIST, get('E')), undefined);
  assert.equal(shownParent(LIST, get('C')), 'B');
});

test('moves that are allowed', () => {
  assert.equal(moveError(LIST, 'D', 'C'), null, 'main session under a deep sub-session');
  assert.equal(moveError(LIST, 'C', undefined), null, 'sub-session to top level');
  assert.equal(moveError(LIST, 'A', 'D'), null, 'a whole subtree under another main session');
});

test('never under itself or its own sub-sessions', () => {
  assert.match(moveError(LIST, 'A', 'A'), /itself/);
  assert.match(moveError(LIST, 'A', 'B'), /itself/);
  assert.match(moveError(LIST, 'A', 'C'), /itself/);
  assert.equal(isSelfOrDescendant(LIST, 'C', 'A'), true);
  assert.equal(isSelfOrDescendant(LIST, 'A', 'C'), false);
});

test('only inside the same project, and only to sessions that exist', () => {
  assert.match(moveError(LIST, 'D', 'X'), /own project/);
  assert.match(moveError(LIST, 'D', 'nope'), /not found/);
  assert.match(moveError(LIST, 'nope', 'D'), /not found/);
});

test('a cyclic parent chain on disk does not loop forever', () => {
  const cyc = [n('a', 'b'), n('b', 'a'), n('c')];
  assert.equal(isSelfOrDescendant(cyc, 'a', 'c'), false);
  assert.match(moveError(cyc, 'a', 'b'), /itself/);
});

test('clearableMeta keeps cleared fields as explicit undefined so a merge drops the old values', () => {
  const old = { id: 'C', title: 't', parentId: 'B', spawnedBy: 'B', disposable: true, worktree: { path: '/w' } };
  const meta = JSON.parse(JSON.stringify({ id: 'C', title: 't' })); // what thread:meta carries after a move to top level
  const merged = { ...old, ...meta, ...clearableMeta(meta) };
  assert.equal(merged.parentId, undefined);
  assert.equal(merged.spawnedBy, undefined);
  assert.equal(merged.disposable, undefined);
  assert.equal(merged.worktree, undefined);
  assert.equal({ ...old, ...meta }.parentId, 'B', 'a plain spread would have kept the old parent');
});

console.log(`\n${pass} passed`);
