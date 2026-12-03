// Unit tests: Windows cmd.exe escaping for `spawnable()` (src/main/env.ts) and `cmdSpawn()` (src/main/winCmd.ts).
// MCP servers, custom agents, agent login terminals and "Open in editor" start `.cmd` / `.bat` shims through
// spawnable(); every argument must reach the program literally (`&`, `|`, `%VAR%`, quotes), the way cross-spawn
// 7.1.2 (the copy the app ships) escapes them. process.platform is stubbed to win32, so this runs on any OS.
// Run: node tests/winCmd.unit.mjs   (Node ≥ 23 strips the TypeScript types itself; no Electron needed)
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';

const APP = dirname(dirname(fileURLToPath(import.meta.url)));
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@shared/')) spec = pathToFileURL(`${APP}/src/shared/${spec.slice(8)}.ts`).href;
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith('.') || spec.startsWith('file:')) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});

const E = await import(`${APP}/src/main/env.ts`);
const W = await import(`${APP}/src/main/winCmd.ts`);
// The reference implementation: cross-spawn 7.1.2's escape functions.
const CS = createRequire(import.meta.url)(`${APP}/node_modules/cross-spawn/lib/util/escape.js`);
assert.equal(createRequire(import.meta.url)(`${APP}/node_modules/cross-spawn/package.json`).version, '7.1.2');

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
const realComSpec = process.env.ComSpec;
function asWindows(fn) {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  process.env.ComSpec = 'C:\\Windows\\system32\\cmd.exe';
  try {
    return fn();
  } finally {
    Object.defineProperty(process, 'platform', realPlatform);
    if (realComSpec === undefined) delete process.env.ComSpec;
    else process.env.ComSpec = realComSpec;
  }
}

let pass = 0;
let fail = 0;
function test(name, fn) {
  try {
    fn();
    pass++;
    console.log(`PASS  ${name}`);
  } catch (e) {
    fail++;
    console.log(`FAIL  ${name}\n      ${e?.stack ?? e}`);
  }
}

const nasty = ['-y', '@scope/mcp-server', 'https://x.test/?a=1&b=2', 'a&calc', 'x|y', '%PATH%', '!PATH!', 'q"&calc&"', 'trail\\', 'C:\\a b\\', '^<>()'];
const flags = ['/d', '/e:on', '/v:off', '/s', '/c'];

test('spawnable: a .cmd shim runs through cmd.exe with every argument escaped exactly like cross-spawn 7.1.2', () => {
  const npx = 'C:\\Program Files\\nodejs\\npx.cmd';
  const s = asWindows(() => E.spawnable(npx, nasty));
  assert.equal(s.command, 'C:\\Windows\\system32\\cmd.exe');
  assert.equal(s.windowsVerbatimArguments, true, 'the caller must pass the pre-quoted line to cmd.exe as is');
  assert.deepEqual(s.args.slice(0, 5), flags);
  assert.equal(s.args.length, 6);
  assert.equal(s.args[5], `"${[CS.batchCommand(npx), ...nasty.map(CS.batchArgument)].join(' ')}"`);
  // The bits that used to reach cmd.exe raw: & | and %VAR% stay inside quotes / broken up.
  assert.ok(s.args[5].includes(' "https://x.test/?a=1&b=2" '));
  assert.ok(s.args[5].includes(' "%%cd:~,%PATH%%cd:~,%" '));
});

test('spawnable: .bat, upper case and trailing dots are batch files too; no arguments is just the quoted program', () => {
  const s = asWindows(() => E.spawnable('C:\\tools\\RUN.BAT', []));
  assert.equal(s.windowsVerbatimArguments, true);
  assert.equal(s.args[5], `"${CS.batchCommand('C:\\tools\\RUN.BAT')}"`);
  const dotted = asWindows(() => E.spawnable('C:\\t\\x.cmd.', ['a&b']));
  assert.equal(dotted.args[5], `"${CS.batchCommand('C:\\t\\x.cmd.')} "a&b""`);
});

test('spawnable: a line break in an argument is refused instead of ending the cmd.exe command', () => {
  assert.throws(() => asWindows(() => E.spawnable('C:\\t\\npx.cmd', ['ok', 'a\r\ncalc'])), /line breaks/);
  assert.throws(() => asWindows(() => E.spawnable('C:\\t\\np\nx.cmd', ['ok'])), /line breaks/);
});

test('spawnable: an .exe on Windows and anything on macOS/Linux run directly with the raw arguments', () => {
  const exe = asWindows(() => E.spawnable('C:\\t\\uvx.exe', ['a&b', '%PATH%']));
  assert.deepEqual(exe, { command: 'C:\\t\\uvx.exe', args: ['a&b', '%PATH%'] });
  if (process.platform !== 'win32') {
    const posix = E.spawnable('/usr/local/bin/my-mcp', ['a&b', '%PATH%']);
    assert.equal(posix.command, '/usr/local/bin/my-mcp');
    assert.deepEqual(posix.args, ['a&b', '%PATH%']);
    assert.equal(posix.windowsVerbatimArguments, undefined);
  }
});

test('cmdSpawn: names that are not batch files get ^ escapes like cross-spawn for plain cmd.exe commands', () => {
  const s = W.cmdSpawn('tool', nasty);
  assert.equal(s.file, 'cmd.exe');
  assert.equal(s.args[5], `"${[CS.command('tool'), ...nasty.map(CS.argument)].join(' ')}"`);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
