// Unit tests for src/shared/messageTime.ts: the date and time chip under a message.
// Run: node tests/messageTime.unit.mjs   (Node ≥ 23 strips the TypeScript types itself)
process.env.TZ = 'Asia/Kolkata';
const { messageTime, messageTimeFull } = await import('../src/shared/messageTime.ts');
const { default: assert } = await import('node:assert/strict');

/** ICU puts a narrow no-break space before AM / PM. */
const plain = (s) => s.replace(/ /g, ' ');
const now = Date.parse('2026-12-02T10:00:00+05:30');
const at = (iso) => Date.parse(iso);

assert.equal(plain(messageTime(at('2026-12-02T00:18:42+05:30'), 'en-US', now)), 'Dec 2, 12:18 AM');
assert.equal(plain(messageTime(at('2026-12-02T00:18:42+05:30'), 'en-IN', now)), '2 Dec, 12:18 am');
assert.equal(plain(messageTime(at('2026-12-02T15:05:00+05:30'), 'en-GB', now)), '2 Dec, 15:05');
assert.equal(plain(messageTime(at('2026-12-02T09:05:00+05:30'), 'en-IN', now)), '2 Dec, 9:05 am');
assert.equal(plain(messageTime(at('2026-12-02T00:32:00+05:30'), 'en-GB', now)), '2 Dec, 00:32', 'a 24-hour clock keeps two digits');
assert.equal(plain(messageTime(at('2025-12-31T23:59:00+05:30'), 'en-US', now)), 'Dec 31, 2025, 11:59 PM', 'another year shows the year');
// The local day decides: 1 Jan 00:30 in India is still 31 Dec in UTC.
assert.equal(plain(messageTime(at('2026-01-01T00:30:00+05:30'), 'en-US', now)), 'Jan 1, 12:30 AM');
assert.equal(plain(messageTimeFull(at('2026-12-02T00:18:42+05:30'), 'en-US')), 'Wednesday, December 2, 2026 at 12:18:42 AM');

console.log('messageTime: 8 checks passed');
