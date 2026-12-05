// Unit tests: touch scrolling for the xterm 6 terminal on phones (src/renderer/src/terminalTouch.ts).
// User's request, 2026-12-05: "phone pr right panel me terminal and other cheeze check kro scroll hote he ya nhi?" —
// every other tab scrolled by touch, the terminal did not (xterm 6 never hooks up its touch Gesture class).
// Run: node tests/terminalTouch.unit.mjs   (Node ≥ 23 strips the TypeScript types itself)
import assert from 'node:assert/strict';

const { dragToLines, momentumSteps, FRICTION } = await import('../src/renderer/src/terminalTouch.ts');

let pass = 0;
const test = (name, fn) => {
  fn();
  pass++;
  console.log(`ok - ${name}`);
};

test('a drag turns into whole lines and carries the rest to the next move', () => {
  let r = dragToLines(25, 20, 0);
  assert.deepEqual([r.lines, Number(r.carry.toFixed(3))], [1, 0.25]);
  r = dragToLines(15, 20, r.carry); // 0.25 + 0.75 = 1 line
  assert.deepEqual([r.lines, Number(r.carry.toFixed(3))], [1, 0]);
});

test('finger down (negative px) goes back through older output, rounding towards zero', () => {
  const r = dragToLines(-50, 20, 0);
  assert.equal(r.lines, -2);
  assert.equal(Number(r.carry.toFixed(3)), -0.5);
  // Small wiggles in both directions never add up to a jump.
  let c = 0, total = 0;
  for (const px of [5, -5, 5, -5, 5, -5]) { const s = dragToLines(px, 20, c); c = s.carry; total += s.lines; }
  assert.equal(total, 0);
});

test('no row height yet (terminal not laid out) scrolls nothing', () => {
  assert.deepEqual(dragToLines(100, 0, 0.5), { lines: 0, carry: 0 });
  assert.deepEqual(dragToLines(NaN, 20, 0), { lines: 0, carry: 0 });
});

test('a flick keeps going and slows down; it stops under half a pixel per frame', () => {
  const s = momentumSteps(30);
  assert.ok(s.length > 10 && s.length < 240);
  assert.equal(s[0], 30);
  for (let i = 1; i < s.length; i++) assert.ok(Math.abs(s[i]) < Math.abs(s[i - 1]));
  assert.ok(Math.abs(s.at(-1) * FRICTION) < 0.5);
  assert.deepEqual(momentumSteps(0.3), [], 'a slow lift has no momentum');
  assert.ok(momentumSteps(-30).every((v) => v < 0), 'the direction is kept');
});

console.log(`\n${pass} passed`);
