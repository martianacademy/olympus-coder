/**
 * E2E for the Olympus Chrome extension on forms and slow pages: what an agent types, reads and clicks must be right.
 * A COPY of the extension on a test port, Chrome for Testing (headless), and the app's real bridge + tool code.
 * Run: node tests/browserForms.e2e.mjs        (EXT_SRC=<dir> runs another extension copy)
 */
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const APP = dirname(dirname(fileURLToPath(import.meta.url)));
const CACHE = join(homedir(), 'Library/Caches/ms-playwright');
const CHROME = (existsSync(CACHE) ? readdirSync(CACHE) : [])
  .filter((d) => /^chromium-\d+$/.test(d))
  .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map((d) => join(CACHE, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'))
  .find(existsSync);
if (!CHROME) {
  console.error('NOT RUN: Chrome for Testing (ms-playwright) is not installed on this machine.');
  process.exit(2);
}
const PORT = 47896;
const TMP = mkdtempSync(join(tmpdir(), 'oly-ext-forms-'));
const UD = join(TMP, 'userData');
const SHARED = join(TMP, 'shared');
for (const d of [UD, SHARED]) mkdirSync(d, { recursive: true });
process.env.AGENTDESK_SHARED_ROOT = SHARED;
writeFileSync(join(UD, 'settings.json'), JSON.stringify({ sharedRoot: SHARED, designVersion: 2 }));

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'electron') return { url: 'mock:electron', shortCircuit: true };
    if (spec.startsWith('@shared/')) spec = pathToFileURL(`${APP}/src/shared/${spec.slice(8)}.ts`).href;
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith('.') || spec.startsWith('file:')) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
  load(url, ctx, next) {
    if (url === 'mock:electron') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const app = { getPath: () => ${JSON.stringify(UD)}, getVersion: () => '0.3.10', isPackaged: false }; export const safeStorage = { isEncryptionAvailable: () => false }; export const shell = {};`,
      };
    }
    return next(url, ctx);
  },
});
const B = await import(`${APP}/src/main/browserBridge.ts`);
const T = await import(`${APP}/src/main/browserTools.ts`);
const tool = (n, a = {}) => T.handleBrowserTool(n, a, false);
const act = (action, tabId, rest = {}) => tool('browser_act', { action, tabId, ...rest });
const read = (tabId, rest = {}) => tool('browser_read', { tabId, ...rest });

const EXT = join(TMP, 'ext');
cpSync(process.env.EXT_SRC || join(APP, 'extensions/olympus-chrome'), EXT, { recursive: true });
const bg = readFileSync(join(EXT, 'background.js'), 'utf8');
assert.ok(bg.includes('const DEFAULT_PORT = 47819;'));
writeFileSync(join(EXT, 'background.js'), bg.replace('const DEFAULT_PORT = 47819;', `const DEFAULT_PORT = ${PORT};`));

const LOG = '<p>Log: <span id="log">none</span></p><script>const log = (s) => (document.getElementById("log").textContent = s);</script>';
const many = (n, p) => Array.from({ length: n }, (_, i) => `<button type="button">${p} ${i + 1}</button>`).join(' ');
const PAGES = {
  // The first keystroke in "Endpoint" reveals a "Motivation" box above it, which takes the focus.
  '/steal': `<title>steal</title><div id="mot" hidden><label>Motivation <textarea id="m" oninput="mc.textContent=this.value.length"></textarea></label></div>
    <label>Endpoint <input id="ep" placeholder="https://example.com/vulnerable" oninput="if(mot.hidden){mot.hidden=false;m.focus()}"></label>
    <p>Motivation chars=<span id="mc">0</span></p><button onclick="log('E='+ep.value.length)">Show endpoint</button>${LOG}`,
  '/grow': `<title>grow</title><div id="top"></div><input id="a" placeholder="Endpoint" oninput="log('endpoint='+this.value)"><div id="gone"><button>Old button</button></div>
    <button onclick="grow()">Grow</button>${LOG}<script>function grow(){document.getElementById('top').innerHTML='<input placeholder="Motivation">';document.getElementById('gone').innerHTML='<button>New button</button>'}</script>`,
  '/values': `<title>values</title><input placeholder="Submission title" value="My filled title"><label><input type="radio" name="r" checked> All assets</label><label><input type="radio" name="r"> Other asset</label>
    <label><input type="checkbox" checked> I agree</label><label>Country <select><option>India</option><option selected>Japan</option></select></label>
    <label>Notes <textarea>Some notes here</textarea></label><button disabled>Send form</button>
    <label>Password <input type="password" value="hunter2secret"></label><label>Card <input autocomplete="cc-number" value="4111111111111111"></label><label>Code <input autocomplete="one-time-code" value="987654"></label>`,
  '/options': `<title>options</title><style>li{cursor:pointer}.box{height:90px;overflow:auto;border:1px solid}</style><input placeholder="Filter text">
    <ul role="listbox" aria-label="Types"><li role="option" onclick="log('role-option')">CWE-502 role option</li></ul>
    <div class="box"><ul>${Array.from({ length: 60 }, (_, i) => `<li onclick="log('row-${i + 1}')">Plain row ${i + 1} end</li>`).join('')}</ul></div>
    <label><input type="radio" style="opacity:0;position:absolute" onchange="log('styled-radio')"> Styled choice</label>
    <button onclick="log('high-1')">High</button><button onclick="log('high-2')">High</button>${LOG}`,
  '/cap': `<title>cap</title>${LOG}${many(95, 'Btn')}<div style="height:3000px"></div><button onclick="log('next')">Next</button>`,
  '/capbig': `<title>capbig</title>${LOG}${many(400, 'Btn')}<div style="height:3000px"></div><button onclick="log('next')">Next</button>`,
  '/pane': `<title>pane</title><style>html,body{margin:0;height:100%;overflow:hidden}.p{height:100vh;overflow:auto}</style><div class="p">${LOG}<div style="height:2500px">tall</div><button onclick="log('pane-next')">Pane next</button></div>`,
  '/press': `<title>press</title><input placeholder="One" onkeydown="log('one:'+event.key)"><input placeholder="Two" onkeydown="log('two:'+event.key)"><div id="plain">Plain box</div>${LOG}`,
  '/long': `<title>long</title><p>${'word '.repeat(3000)}</p><p>THE-END-MARK</p>`,
  '/year': `<title>year</title><p>Founded 2000</p>`,
  '/segmented': `<title>segmented</title>${[1, 2, 3, 4].map((i) => `<input class="d" aria-label="Part ${i}" maxlength="1" size="1" oninput="this.nextElementSibling?.classList.contains('d')&&this.nextElementSibling.focus();log([...document.querySelectorAll('.d')].map(x=>x.value).join('-'))">`).join('')}${LOG}`,
  '/format': `<title>format</title><label>Phone <input oninput="this.value='+91 '+this.value.replace(/\\D/g,'')"></label>${LOG}`,
  '/topassword': `<title>topassword</title><label>User <input onfocus="document.getElementById('pw').focus()"></label><label>Password <input id="pw" type="password" oninput="log('pw='+this.value)"></label>${LOG}`,
  '/popup': `<title>popup</title><button onclick="q.hidden=false;q.focus()">Choose a country</button><input id="q" hidden aria-label="Search countries" oninput="log('search='+this.value)"><button>Not a field</button>${LOG}`,
  '/rich': `<title>rich</title><div contenteditable="true" aria-label="Body" style="border:1px solid;min-height:40px"></div><label>Area <textarea oninput="log('lines='+this.value.split('\\n').length)"></textarea></label>${LOG}`,
  '/slowscript': `<title>slowscript</title><p>Before the script</p><button>Early button</button><script src="/never.js"></script><p>After</p>`,
  '/slowimg': `<title>slowimg</title><p>Text ready</p><img src="/never.png">`,
  '/busy': `<title>busy</title><p>Busy soon</p><script>setTimeout(()=>{const t=Date.now();while(Date.now()-t<60000);},2500)</script>`,
};
const site = createServer((req, res) => {
  const path = req.url.split('?')[0];
  if (path.startsWith('/never')) return; // never answers
  if (path === '/slowhtml') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.write('<!doctype html><title>slowhtml</title><body><p>Start of page</p>');
    return;
  }
  const html = PAGES[path];
  res.writeHead(html ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html ? `<!doctype html><body style="font:16px sans-serif">${html}</body>` : 'nope');
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${site.address().port}`;
await B.startBrowserBridge(() => {}, PORT);
assert.equal(B.browserBridgeStatus().port, PORT, 'test port free');
const chrome = spawn(
  CHROME,
  ['--headless=new', `--user-data-dir=${join(TMP, 'profile')}`, `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check', '--window-size=1280,900', 'about:blank'],
  { stdio: 'ignore' },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
const fails = [];
async function test(name, fn) {
  try {
    await fn();
    pass++;
    console.log(`PASS  ${name}`);
  } catch (e) {
    fails.push(name);
    console.log(`FAIL  ${name}\n      ${String(e.message).slice(0, 900).split('\n').join('\n      ')}`);
  }
}
const open = async (p) => Number((await tool('browser_open', { url: `${BASE}${p}` })).match(/\[(\d+)\]/)?.[1]);
const refOf = (out, label) => Number(out.match(new RegExp(`^\\[(\\d+)\\] <[^>]*> ${label}`, 'm'))?.[1]) || null;
const logOf = async (tabId) => (await read(tabId)).match(/Log: (.*)/)?.[1]?.trim();
const rows = (out) => (out.match(/^\[\d+\] </gm) || []).length;

try {
  for (let i = 0; i < 80 && !B.browserBridgeStatus().connected; i++) await sleep(250);
  await test('extension connects', () => assert.equal(B.browserBridgeStatus().connected, true));

  await test('typing stays in its field when the page moves focus on the first input (93 chars)', async () => {
    const t = await open('/steal');
    const text = 'https://github.com/NVIDIA/TensorRT-LLM (tensorrt_llm/llmapi/rlhf_utils.py + serialization.py)';
    assert.equal(text.length, 93);
    const res = await act('type', t, { ref: refOf(await read(t), 'Endpoint'), text });
    const out = await read(t);
    assert.match(out, /Motivation chars=0/, out.slice(0, 500));
    assert.match(out, /Endpoint = "https:\/\/github\.com/);
    assert.match(res, /focus moved to <textarea> "Motivation"/, 'the agent is told focus moved');
    await act('click', t, { text: 'Show endpoint' });
    assert.equal(await logOf(t), 'E=93');
  });

  await test('refs: an old ref still means the same field after a newer read; a replaced element gives a clear error', async () => {
    const t = await open('/grow');
    const first = await read(t);
    const endpoint = refOf(first, 'Endpoint');
    const old = refOf(first, 'Old button');
    await act('click', t, { ref: refOf(first, 'Grow') });
    const second = await read(t);
    assert.equal(refOf(second, 'Endpoint'), endpoint, second);
    assert.ok(refOf(second, 'Motivation') && refOf(second, 'Motivation') !== endpoint, second);
    await act('type', t, { ref: endpoint, text: 'abc' });
    assert.equal(await logOf(t), 'endpoint=abc');
    await assert.rejects(() => act('click', t, { ref: old }), /Ref \d+ is gone: the page re-rendered/);
    await assert.rejects(() => act('click', t, { ref: 9999 }), /Ref 9999 is not on this page/);
  });

  await test('read shows filled values, checked / chosen / disabled state; never secrets', async () => {
    const out = await read(await open('/values'));
    assert.match(out, /Submission title = "My filled title"/);
    assert.match(out, /<input type=radio> All assets \(checked\)/);
    assert.match(out, /<input type=radio> Other asset \(not checked\)/);
    assert.match(out, /<input type=checkbox> I agree \(checked\)/);
    assert.match(out, /<select> Country = "Japan" \(options: India \| Japan\)/);
    assert.match(out, /<textarea> Notes = "Some notes here"/);
    assert.match(out, /Send form \(disabled\)/);
    assert.match(out, /Password = "\(hidden\)"/);
    for (const secret of ['hunter2secret', '4111111111111111', '987654']) assert.ok(!out.includes(secret), `leaked ${secret}`);
  });

  await test('option rows: listed, clickable by text and ref, also when scrolled out of their list', async () => {
    const t = await open('/options');
    const out = await read(t);
    assert.ok(refOf(out, 'CWE-502 role option'), out.slice(0, 900));
    assert.ok(refOf(out, 'Plain row 2 end'));
    await act('click', t, { text: 'CWE-502 role option' });
    assert.equal(await logOf(t), 'role-option');
    await act('click', t, { text: 'Plain row 47 end' });
    assert.equal(await logOf(t), 'row-47');
    await act('click', t, { ref: refOf(await read(t), 'Plain row 58 end') });
    assert.equal(await logOf(t), 'row-58');
    await act('click', t, { text: 'Styled choice' });
    assert.equal(await logOf(t), 'styled-radio');
  });

  await test('click by text: several matches or none is an error with the choices, never a guess', async () => {
    const t = await open('/options');
    await assert.rejects(() => act('click', t, { text: 'High' }), /2 elements match "High": \[\d+\] <button> High, \[\d+\] <button> High\. Use a ref/);
    await assert.rejects(() => act('click', t, { text: 'No such label' }), /No visible element with the text/);
    await assert.rejects(() => act('click', t), /Say which element/);
    assert.equal(await logOf(t), 'none');
  });

  await test('more than 90 elements: the button at the end is listed', async () => {
    const t = await open('/cap');
    const out = await read(t);
    assert.equal(rows(out), 96);
    await act('click', t, { ref: refOf(out, 'Next') });
    assert.equal(await logOf(t), 'next');
  });

  await test('over the limit: 150 nearest + a note; after scrolling the bottom ones are listed; click by text needs no ref', async () => {
    const t = await open('/capbig');
    const out = await read(t);
    assert.equal(rows(out), 150);
    assert.match(out, /Note: 251 more elements not listed/);
    assert.equal(refOf(out, 'Next'), null);
    await act('scroll', t, { direction: 'bottom' });
    assert.ok(refOf(await read(t), 'Next'));
    await act('scroll', t, { direction: 'top' });
    await act('click', t, { text: 'Next' });
    assert.equal(await logOf(t), 'next');
  });

  await test('an older app (no maxElements): at most 90 elements, and the notes are in the text', async () => {
    const t = await open('/capbig');
    const res = await B.callBrowserExtension('read', { tabId: t });
    assert.equal(res.elements.length, 90);
    assert.match(res.text, /^\[311 more elements not listed/);
    assert.doesNotMatch(res.text, /from:/);
  });

  await test('an app that scrolls in a pane: scroll moves the pane, and a click reaches an element far down in it', async () => {
    const t = await open('/pane');
    const res = await act('scroll', t, { direction: 'bottom' });
    assert.match(res, /y=[1-9]\d*/);
    await act('scroll', t, { direction: 'top' });
    await act('click', t, { text: 'Pane next' });
    assert.equal(await logOf(t), 'pane-next');
  });

  await test('press with a ref goes to that element; one that cannot take focus is an error', async () => {
    const t = await open('/press');
    const out = await read(t);
    await act('click', t, { ref: refOf(out, 'One') });
    await act('press', t, { ref: refOf(out, 'Two'), text: 'ArrowDown' });
    assert.equal(await logOf(t), 'two:ArrowDown');
    await act('press', t, { text: 'ArrowUp' });
    assert.equal(await logOf(t), 'two:ArrowUp');
    await assert.rejects(() => act('press', t, { selector: '#plain', text: 'Enter' }), /cannot take focus, so the key was not pressed/);
  });

  await test('wait: "2000" is a pause, real text is still waited for, x is ms', async () => {
    const t = await open('/press');
    let t0 = Date.now();
    assert.match(await act('wait', t, { text: '2000' }), /Waited 2000ms \(no text "2000" on the page; for a pause use x\)/);
    assert.ok(Date.now() - t0 < 4000);
    t0 = Date.now();
    assert.match(await act('wait', t, { x: 700 }), /Waited 700ms/);
    assert.match(await act('wait', t, { text: 'Plain box' }), /Found text/);
    await assert.rejects(() => act('wait', t, { text: 'never there', x: 600 }), /Timed out after 600ms/);
    assert.match(await act('wait', await open('/year'), { text: '2000' }), /^Waited 2000ms \(http/);
  });

  await test('long text: the cut is announced and "from" returns the rest', async () => {
    const t = await open('/long');
    const out = await read(t);
    const at = Number(out.match(/Read again with from: (\d+)/)?.[1]);
    assert.equal(at, 12000, out.slice(0, 400));
    assert.ok(!out.includes('THE-END-MARK'));
    const rest = await read(t, { from: at });
    assert.ok(rest.includes('THE-END-MARK'));
    assert.doesNotMatch(rest, /Visible text cut/);
  });

  await test('one box per digit: typing still moves along the boxes', async () => {
    const t = await open('/segmented');
    await act('type', t, { ref: refOf(await read(t), 'Part 1'), text: '1234' });
    assert.equal(await logOf(t), '1-2-3-4');
  });

  await test('a field that reformats its text: typed, and the agent sees what it holds now', async () => {
    const t = await open('/format');
    const res = await act('type', t, { ref: refOf(await read(t), 'Phone'), text: '9876543210' });
    assert.match(res, /CHECK: the field now shows "\+91 9876543210"/);
  });

  await test('focus that jumps to a password field: nothing is typed there', async () => {
    const t = await open('/topassword');
    const ref = refOf(await read(t), 'User');
    await assert.rejects(() => act('type', t, { ref, text: 'abc' }), /refuses to type into password/);
    assert.equal(await logOf(t), 'none');
  });

  await test('a button that opens a search box: the text goes there and the agent is told; a plain button is an error', async () => {
    const t = await open('/popup');
    const res = await act('type', t, { ref: refOf(await read(t), 'Choose a country'), text: 'India' });
    assert.match(res, /focus had moved to <input> "Search countries"/);
    assert.equal(await logOf(t), 'search=India');
    await assert.rejects(async () => act('type', t, { ref: refOf(await read(t), 'Not a field'), text: 'x' }), /did not take focus, so there is nothing to type into/);
  });

  await test('multi-line text in a textarea and an editable box arrives whole, with no false warning', async () => {
    const t = await open('/rich');
    const text = 'First line\nSecond line\nThird line with a longer tail so that it is well over the old burst size';
    assert.doesNotMatch(await act('type', t, { ref: refOf(await read(t), 'Area'), text }), /CHECK/);
    assert.equal(await logOf(t), 'lines=3');
    assert.doesNotMatch(await act('type', t, { ref: refOf(await read(t), 'Body'), text }), /CHECK/);
    assert.match(await read(t), /Body = "First line Second line Third line/);
  });

  for (const [path, see] of [['/slowscript', 'Before the script'], ['/slowhtml', 'Start of page'], ['/slowimg', 'Text ready']]) {
    await test(`a page that never finishes loading (${path}): open and read return instead of hanging 20s`, async () => {
      let t0 = Date.now();
      const opened = await tool('browser_open', { url: `${BASE}${path}` });
      assert.match(opened, /\(still loading\)/, opened);
      assert.ok(Date.now() - t0 < 14_000, `open ${Date.now() - t0}ms`);
      t0 = Date.now();
      const out = await read(Number(opened.match(/\[(\d+)\]/)[1]));
      assert.ok(out.includes(see), out);
      assert.ok(Date.now() - t0 < 8000, `read ${Date.now() - t0}ms`);
    });
  }

  await test('a page still being parsed can be clicked', async () => {
    const tabs = await tool('browser_tabs');
    const t = Number(tabs.split('\n').find((l) => l.includes('/slowscript')).match(/\[(\d+)\]/)[1]);
    assert.match(await act('click', t, { text: 'Early button' }), /Clicked <button> "Early button"/);
  });

  await test('a site that has not answered yet: a clear message, not a hang', async () => {
    const t0 = Date.now();
    const opened = await tool('browser_open', { url: `${BASE}/never-answers` });
    assert.ok(Date.now() - t0 < 14_000);
    await assert.rejects(() => read(Number(opened.match(/\[(\d+)\]/)[1])), /still loading|not answered|non-web tab/);
  });

  await test('a frozen page: read gives up with the reason before the 20s timeout', async () => {
    const t = await open('/busy');
    await sleep(3000);
    const t0 = Date.now();
    await assert.rejects(async () => console.log(`      unexpected: ${(await read(t)).slice(0, 300)} [${Date.now() - t0}ms]`), /did not answer within/);
    assert.ok(Date.now() - t0 < 18_000, `${Date.now() - t0}ms`);
  });
} finally {
  chrome.kill('SIGKILL');
  B.stopBrowserBridge();
  site.closeAllConnections();
  site.close();
  await sleep(300);
  rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);
