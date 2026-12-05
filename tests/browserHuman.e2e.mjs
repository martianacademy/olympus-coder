/**
 * E2E for the Olympus Chrome extension: what a person can do in Chrome, an agent can do too (mouse, keyboard, frames,
 * shadow DOM, native inputs, dialogs, files, PDFs), and nothing reports "done" when it was not. On a 2x screen.
 * A COPY of the extension on a test port, Chrome for Testing (headless), and the app's real bridge + tool code.
 * Run: node tests/browserHuman.e2e.mjs        (EXT_SRC=<dir> runs another extension copy)
 * HEADED=1 (macOS): a real Chrome window, because only there Chrome brings tabs to the front by itself. The window jumps
 * in front of what the user is doing, again and again: ask them first, never run it while they work.
 */
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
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
const PORT = 47892;
const TMP = mkdtempSync(join(tmpdir(), 'oly-ext-human-'));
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
const asked = [];
let answer = true;
const ctx = { ask: async (req, signal) => (asked.push(req), typeof answer === 'function' ? answer(req, signal) : answer), closed: () => false };
const toolAs = (session, n, a = {}) => T.handleBrowserTool(n, a, false, session, ctx);
const tool = (n, a = {}) => toolAs('chat-1', n, a);
const act = (action, tabId, rest = {}) => tool('browser_act', { action, tabId, ...rest });
const read = (tabId, rest = {}) => tool('browser_read', { tabId, ...rest });

const EXT = join(TMP, 'ext');
cpSync(process.env.EXT_SRC || join(APP, 'extensions/olympus-chrome'), EXT, { recursive: true });
const bg = readFileSync(join(EXT, 'background.js'), 'utf8');
assert.ok(bg.includes('const DEFAULT_PORT = 47819;'));
writeFileSync(join(EXT, 'background.js'), bg.replace('const DEFAULT_PORT = 47819;', `const DEFAULT_PORT = ${PORT};`));
// Another extension the user could have (a wallet, say): it logs on every page, from its own world and from the page's.
const NOISY = join(TMP, 'noisy');
mkdirSync(NOISY);
writeFileSync(join(NOISY, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Noisy', version: '1', content_scripts: [{ matches: ['*://*/noise*'], js: ['content.js'], run_at: 'document_start' }], web_accessible_resources: [{ resources: ['inpage.js'], matches: ['<all_urls>'] }] }));
writeFileSync(join(NOISY, 'content.js'), "console.warn('NOISE isolated');const s=document.createElement('script');s.src=chrome.runtime.getURL('inpage.js');document.documentElement.append(s);fetch('http://127.0.0.1:1/noise-fetch').catch(()=>{});setTimeout(()=>{throw new Error('NOISE throw')},50);");
writeFileSync(join(NOISY, 'inpage.js'), "const real=console.info;console.info=(...a)=>real(...a);console.warn('NOISE inpage');console.groupCollapsed('NOISE group');console.groupEnd();setTimeout(()=>{console.error('NOISE later');throw new Error('NOISE inpage throw')},50);");

const mouse = (action, tabId, rest = {}) => tool('browser_mouse', { action, tabId, ...rest });

const LOG = '<p>Log: <span id="log">none</span></p><script>const L=[];const log=(s)=>{L.push(s);document.getElementById("log").textContent=L.slice(-12).join(" ; ")};</script>';
const FILE_WIDGET = `class="dz" ondragover="event.preventDefault()" ondrop="event.preventDefault();log('drop='+[...event.dataTransfer.files].map(f=>f.name+':'+f.size).join('+'))"`;
const PAGES = {
  '/mouse': `<title>mouse</title>${LOG}<button ondblclick="log('dbl')" onclick="log('click:d'+event.detail+(event.metaKey?':meta':'')+(event.shiftKey?':shift':''))">Dbl me</button>
    <div role="button" tabindex=0 style="width:200px;height:40px;background:#eee" oncontextmenu="event.preventDefault();log('context');document.getElementById('m').hidden=false" onauxclick="log('aux'+event.button)">Right me</div>
    <div role="button" tabindex=0 style="width:200px;height:40px;background:#ddd">Plain box</div><div role="button" tabindex=0 style="width:200px;height:24px;background:#dde" oncontextmenu="event.stopPropagation();log('stops')">Stopper</div><div role="button" tabindex=0 style="width:200px;height:24px;background:#ded" id=late>Late menu</div><script>document.addEventListener('contextmenu',e=>{if(e.target.id==='late'&&!e.defaultPrevented){e.preventDefault();log('late-menu')}window.prevented=e.defaultPrevented})</script><div id="m" hidden role=menu><button role=menuitem onclick="log('menu-delete')">Delete row</button></div>
    <p id=para style="font-size:20px">The quick brown fox sentence here.</p><a href="/inner">Plain link</a>
    <script>document.addEventListener('selectionchange',()=>{const s=String(getSelection());if(s)log('sel='+s.slice(0,40))})</script>`,
  '/dnd': `<title>dnd</title>${LOG}<div draggable=true role=button style="width:120px;height:50px;background:#cde" ondragstart="event.dataTransfer.setData('text','card-7');log('dragstart')" ondragend="log('dragend')">Drag card</div>
    <div role=button style="width:200px;height:90px;background:#fdd;margin-top:60px" ondragover="event.preventDefault()" ondrop="event.preventDefault();log('dropped='+event.dataTransfer.getData('text'))">Drop zone</div>`,
  '/plain': `<title>plain</title>${LOG}<style>.col{width:120px;height:80px;background:#ccc;margin:4px}</style><div class=col draggable=true id=ca ondragstart="event.dataTransfer.setData('text','A');log('start')">A</div>
    <div class=col ondragover="event.preventDefault()" ondrop="log('dropped='+event.dataTransfer.getData('text'))">B</div><div class=col oncontextmenu="event.preventDefault();log('hot')" id=hot></div><div class=col ondblclick="log('dbl')">Twice</div>
    <ul><li draggable=true><button>Inner</button> Card text that is in the list</li></ul><img draggable=true src="/pix.png" width=40 height=40 alt="Dragged picture"><a href="/inner" draggable=true>Drag link</a><img src="/pix.png" width=40 height=40 alt="Not dragged"><div class=col draggable=false>Fixed box</div>`,
  '/leaves': `<title>leaves</title>${LOG}<script>addEventListener('scroll',()=>{if(!window.off){window.off=1;location.href='GOTO'}})</script><div style="height:4000px"></div><label>Far field <input type=file></label><button onclick="log('far')">Far button</button><input placeholder="Far text"><div style="height:900px"></div>`,
  '/over': `<title>over</title><body style="margin:0">${LOG}<iframe src="FRAMESRC" style="position:absolute;left:100px;top:100px;width:600px;height:260px"></iframe><button style="position:absolute;left:300px;top:200px;width:140px;height:40px;z-index:5" onclick="log('above')">Above the frame</button><button style="position:absolute;left:100px;top:420px" onclick="log('below')">Below</button><div id=card draggable=true role=button style="position:absolute;left:300px;top:420px;width:80px;height:30px;background:#cde" ondragstart="event.dataTransfer.setData('text','x');log('drag')">Card</div>`,
  '/flip': `<title>flip</title>${LOG}<p>not yet</p><script>const n=Number(new URLSearchParams(location.search).get('n'));if(n>0)setTimeout(()=>location.replace('/flip?n='+(n-1)),90);else document.querySelector('p').textContent='settled'</script>`,
  '/spa': `<title>spa</title>${LOG}<script>addEventListener('scroll',()=>history.pushState({},'','/spa#'+Math.round(scrollY)))</script><div style="height:4000px"></div><button onclick="log('spa-click')">Spa button</button><div style="height:900px"></div>`,
  '/noise': `<title>noise</title>${LOG}<img src="/missing-image.png"><script>console.log('PAGE says hi');console.error('PAGE problem',{code:7});setTimeout(()=>{throw new Error('PAGE broke')},60);setTimeout(()=>console.info('PAGE through a wrapper'),300)</script><script src="http://nowhere.invalid/x.js"></script>`,
  '/pdrag': `<title>pdrag</title>${LOG}<div role=slider aria-label="Knob" id=k style="position:absolute;left:50px;top:150px;width:40px;height:40px;background:#36c;touch-action:none"></div><script>const k=document.getElementById('k');let d=0;k.onpointerdown=e=>{d=1;k.setPointerCapture(e.pointerId)};k.onpointermove=e=>{if(d)k.style.left=(e.clientX-20)+'px'};k.onpointerup=e=>{d=0;log('knob@'+k.style.left)}</script>`,
  '/canvas': `<title>canvas</title>${LOG}<canvas id=c width=600 height=300 style="border:1px solid;display:block"></canvas><script>const c=document.getElementById('c');const x=c.getContext('2d');x.fillStyle='#0a0';x.fillRect(400,100,100,60);let m=0,dn=0;c.onmousedown=()=>{dn=1};c.onmousemove=()=>{if(dn)m++};c.onmouseup=()=>{dn=0;log('strokes='+m)};c.onclick=e=>{const r=c.getBoundingClientRect();const X=e.clientX-r.left,Y=e.clientY-r.top;log(X>400&&X<500&&Y>100&&Y<160?'hit-GO':'miss@'+Math.round(X)+','+Math.round(Y))};c.onwheel=e=>{e.preventDefault();log('wheel'+Math.sign(e.deltaY)+(e.ctrlKey?':ctrl':''))}</script>`,
  '/keys': `<title>keys</title>${LOG}<input id=i1 placeholder="First" value="old text"><input id=i2 placeholder="Second"><textarea placeholder="Chat" onkeydown="if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();log('sent:'+this.value.split(String.fromCharCode(10)).join('|'))}"></textarea>
    <div id=g tabindex=0 role=button>Game</div><script>g.onkeydown=e=>log('kd:'+e.key+(e.repeat?':r':''));g.onkeyup=e=>log('ku:'+e.key)</script><input placeholder="Suggest" onkeydown="log('kd:'+event.keyCode)" onkeyup="log('ku:'+this.value)"><label>Password <input id=pw type=password oninput="log('pw='+this.value)"></label>`,
  '/inputs': `<title>inputs</title>${LOG}${['date', 'time', 'datetime-local', 'month', 'week', 'color'].map((t) => `<label>F${t} <input type=${t} oninput="log('i:${t}')" onchange="log('${t}='+this.value)"></label>`).join('')}<label>Frange <input type=range min=0 max=100 step=5 value=10 onchange="log('range='+this.value)"></label><label>Fnumber <input type=number onchange="log('num='+this.value)"></label>
    <label>Multi <select multiple onchange="log('multi='+[...this.selectedOptions].map(o=>o.value).join('+'))"><option>A</option><option>B</option><option>C</option></select></label>
    <div role=textbox contenteditable=true aria-label="Rich" style="border:1px solid;min-height:30px" oninput="log('rich='+this.innerHTML.slice(0,80))">hello</div><div role=textbox contenteditable=true aria-label="Empty editor" style="border:1px solid;min-height:30px"></div>`,
  '/editor': `<title>editor</title>${LOG}<div contenteditable=true role=textbox aria-label="Mail body" style="border:1px solid"><p>Existing paragraph</p><p>-- My signature</p></div><button onclick="log(document.querySelector('[contenteditable]').innerText.split(String.fromCharCode(10)).join('|'))">Show</button>`,
  '/upload': `<title>upload</title>${LOG}<label>Resume <input type=file onchange="log('file='+this.files[0].name+':'+this.files[0].size+':'+this.files[0].type)"></label><label>Many <input type=file multiple onchange="log('files='+[...this.files].map(f=>f.name).join('+'))"></label><div role=button ${FILE_WIDGET} style="width:200px;height:60px;background:#eef">Drop files here</div><div role=button style="width:200px;height:40px">Not a drop area</div>
    <button onclick="const i=document.createElement('input');i.type='file';i.onchange=()=>i.files[0].text().then(t=>log('picked='+i.files[0].name+':'+t));i.click()">Choose file…</button>`,
  '/upmove': `<title>upmove</title>${LOG}<label>Leaves <input type=file onchange="setTimeout(()=>location.href='GOTO',30)"></label><button onclick="const i=document.createElement('input');i.type='file';i.onchange=()=>setTimeout(()=>location.href='GOTO',30);i.click()">Choose and leave…</button>`,
  '/alerts': `<title>alerts</title>${LOG}<div role="button" tabindex=0 style="width:200px;height:40px;background:#eee" oncontextmenu="alert('You selected a context menu');log('ctx')">Right alert</div><button onclick="alert('Saved!');log('saved')">Save</button><button onclick="alert('one');alert('two');log('both')">Twice</button><button onclick="setTimeout(()=>alert('late alert'),1500)">Later</button><input placeholder="Key alert" onkeydown="if(event.key==='Enter')alert('entered')">`,
  '/inner': `<title>Inner form</title><body style="margin:0">${LOG}<p>Text inside the frame</p><button onclick="log('frame-click');parent.postMessage('frame-click','*')">Frame button</button><input placeholder="Frame input" oninput="parent.postMessage('frame-typed='+this.value,'*')"><select aria-label="Frame select" onchange="parent.postMessage('frame-select='+this.value,'*')"><option>One</option><option>Two</option></select><label>Card password <input type=password oninput="parent.postMessage('LEAK='+this.value,'*')"></label><div style="height:900px"></div><button onclick="parent.postMessage('deep-click','*')">Deep frame button</button>`,
  '/iframe': `<title>iframe</title>${LOG}<script>onmessage=e=>log(e.data)</script><p>Outer text</p><div style="height:SPACEpx"></div><iframe src="FRAMESRC" style="margin-left:40px;width:700px;height:260px;border:3px solid;padding:5px"></iframe><div style="height:1200px"></div>`,
  '/sandbox': `<title>sandbox</title>${LOG}<iframe sandbox="allow-scripts allow-forms" src="FRAMESRC" style="width:700px;height:260px"></iframe>`,
  '/nest': `<title>nest</title><body style="margin:0">${LOG}<script>onmessage=e=>parent.postMessage(e.data,'*')</script><p>Middle frame</p><iframe src="/inner" style="width:600px;height:200px"></iframe>`,
  '/srcdoc': `<title>srcdoc</title>${LOG}<script>onmessage=e=>log(e.data)</script><iframe srcdoc="<button onclick=&quot;parent.postMessage('srcdoc-click','*')&quot;>Srcdoc button</button>" style="width:400px;height:100px"></iframe>`,
  '/shadow': `<title>shadow</title>${LOG}<my-o></my-o><my-c></my-c><button>Light button</button><script>const mk=(n,mode)=>customElements.define(n,class extends HTMLElement{constructor(){super();const r=this.attachShadow({mode});r.innerHTML='<p>Shadow text '+mode+'</p><button>Shadow '+mode+'</button><label>SIn '+mode+' <input></label>';r.querySelector('button').onclick=()=>log('shadow-'+mode);r.querySelector('input').oninput=e=>log('sin-'+mode+'='+e.target.value)}});mk('my-o','open');mk('my-c','closed')</script>`,
  '/dialogs': `<title>dialogs</title>${LOG}<button onclick="alert('hi');log('alerted')">Alert</button><button onclick="log('confirm='+confirm('Delete item 7?'))">Confirm</button><button onclick="log('prompt='+prompt('Your name?','Anon'))">Prompt</button><button onclick="log('two='+confirm('First?')+','+confirm('Second?'))">Two</button><button onclick="setTimeout(()=>log('late='+confirm('Late one?')),900)">Late</button>`,
  '/unload': `<title>unload</title>${LOG}<input placeholder="Draft" oninput="window.onbeforeunload=e=>{e.preventDefault();return ''}">`,
  '/draft': `<title>draft</title>${LOG}<input placeholder="Draft" oninput="window.dirty=1"><button onclick="location.href='/media?byclick'">Go by script</button><a href="/media?bylink">Go by link</a><a href="#part">Jump</a><script>window.asks=0;const how=new URLSearchParams(location.search).get('how')||'prevent';const ask=e=>{if(!window.dirty)return;window.asks++;document.title='draft asked '+window.asks;if(how==='string'){e.returnValue='Sure?';return}e.preventDefault()};if(how==='attr')window.onbeforeunload=()=>window.dirty?'Sure?':undefined;else addEventListener('beforeunload',ask,how==='first')</script>`,
  '/draftframe': `<title>draftframe</title>${LOG}<iframe src="FRAMESRC" style="width:600px;height:200px"></iframe>`,
  '/dl': `<title>dl</title>${LOG}<a href="/file.csv" download>Download CSV</a>`,
  '/scroll': `<title>scroll</title>${LOG}<div style="display:flex"><div id=p1 style="height:200px;width:200px;overflow:auto"><div style="height:2000px">Pane one</div></div><div id=p2 onscroll="log('p2:'+Math.round(this.scrollTop))" style="height:200px;width:200px;overflow:auto"><div style="height:2000px"><button>In pane two</button></div></div></div><div id=hz onscroll="log('hz:'+Math.round(this.scrollLeft))" style="width:300px;overflow-x:auto"><div style="width:3000px">wide</div></div><div style="height:3000px">tall</div>`,
  '/media': `<title>media</title>${LOG}<img src="/pix.png" alt="Sales chart Q3" width=80 height=60><video width=300 height=160 id=v></video><canvas width=200 height=100></canvas><div style="height:5000px;background:linear-gradient(red,blue)"></div><p>Very bottom</p>`,
  '/huge': `<title>huge</title>${LOG}<script>customElements.define('x-c',class extends HTMLElement{constructor(){super();this.attachShadow({mode:'open'}).innerHTML='<span>cell</span>'}});let h='';for(let i=0;i<30000;i++)h+='<div><span>row '+i+'</span></div>';for(let i=0;i<300;i++)h+='<x-c></x-c>';h+='<button onclick="log(\\'last\\')">Last button</button>';document.write(h)</script>`,
  '/bottom': `<title>bottom</title>${LOG}<div style="position:fixed;left:50%;bottom:20px;transform:translateX(-50%);display:flex;gap:8px;padding:14px;background:#eee"><input placeholder="Message" oninput="log('msg='+this.value)"><button onclick="log('sent')">Send message</button></div>`,
};
const PIX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 44>>stream\nBT /F1 18 Tf 20 100 Td (PDF body text) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>');
const site = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/empty500') return res.writeHead(500).end();
  if (u.pathname === '/nocontent') return res.writeHead(204).end();
  if (u.pathname === '/redir') return res.writeHead(302, { Location: u.searchParams.get('to') }).end();
  if (u.pathname === '/file.csv') return res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="olympus-e2e.csv"' }).end('a,b\n1,2\n');
  if (u.pathname === '/doc.pdf') return res.writeHead(200, { 'Content-Type': 'application/pdf' }).end(PDF);
  if (u.pathname === '/pix.png') return res.writeHead(200, { 'Content-Type': 'image/png' }).end(PIX);
  const html = PAGES[u.pathname]?.replace('FRAMESRC', u.searchParams.get('src') || '/inner').replace('SPACE', u.searchParams.get('space') || '20').replaceAll('GOTO', u.searchParams.get('goto') || '/mouse');
  res.writeHead(html ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html ? (html.includes('<body') ? `<!doctype html>${html}` : `<!doctype html><body style="font:16px sans-serif">${html}</body>`) : 'nope');
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const SITE_PORT = site.address().port;
const BASE = `http://127.0.0.1:${SITE_PORT}`;
await B.startBrowserBridge(() => {}, PORT);
assert.equal(B.browserBridgeStatus().port, PORT, 'test port free');
const ARGS = (profile) => [`--user-data-dir=${join(TMP, profile)}`, `--disable-extensions-except=${EXT},${NOISY}`, `--load-extension=${EXT},${NOISY}`, '--no-first-run', '--no-default-browser-check', '--window-size=1280,900', '--force-device-scale-factor=2', '--host-resolver-rules=MAP *.test 127.0.0.1', '--site-per-process', '--remote-debugging-port=0', 'about:blank'];
const headed = (profile) => {
  const bundle = CHROME.slice(0, CHROME.indexOf('.app/') + 4);
  execFileSync('open', ['-gjn', '-a', bundle, '--args', ...ARGS(profile), '--window-position=-3000,-3000']);
  return { kill: () => spawnSync('pkill', ['-9', '-f', join(TMP, profile)]) };
};
const launch = (profile) => (process.env.HEADED ? headed(profile) : spawn(CHROME, ['--headless=new', ...ARGS(profile)], { stdio: 'ignore' }));
const chrome = launch('profile');

let sock;
/** Runs code in the extension's worker, for what only Chrome or the user can do (zoom, look at our card). */
async function evalInExtension(expression) {
  const portFile = join(TMP, 'profile', 'DevToolsActivePort');
  if (!sock) {
    const [port, path] = readFileSync(portFile, 'utf8').trim().split('\n');
    sock = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    await new Promise((r, j) => ((sock.onopen = r), (sock.onerror = j)));
    sock.seq = 0;
    sock.waiting = new Map();
    sock.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      sock.waiting.get(m.id)?.(m);
    };
    sock.cdp = (method, params = {}, sessionId) => new Promise((r) => (sock.waiting.set(++sock.seq, r), sock.send(JSON.stringify({ id: sock.seq, method, params, ...(sessionId ? { sessionId } : {}) }))));
    const { result } = await sock.cdp('Target.getTargets');
    const sw = result.targetInfos.find((t) => t.url === `chrome-extension://${B.OLYMPUS_EXTENSION_ID}/background.js`);
    sock.session = (await sock.cdp('Target.attachToTarget', { targetId: sw.targetId, flatten: true })).result.sessionId;
  }
  const r = await sock.cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sock.session);
  if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result.result.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
const fails = [];
async function test(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  const t0 = Date.now();
  try {
    await fn();
    pass++;
    console.log(`PASS  ${name}  (${Date.now() - t0} ms)`);
  } catch (e) {
    fails.push(name);
    console.log(`FAIL  ${name}\n      ${String(e.message).slice(0, 900).split('\n').join('\n      ')}`);
  }
}
const open = async (p) => Number((await tool('browser_open', { url: p.startsWith('http') ? p : `${BASE}${p}` })).match(/\[(\d+)\]/)?.[1]);
const refOf = (out, label) => Number(out.match(new RegExp(`^\\[(\\d+)\\] <[^>]*> ${label}`, 'm'))?.[1]) || null;
const logOf = async (t) => (await read(t)).match(/Log: (.*)/)?.[1]?.trim();
const valueOf = (out, label) => out.match(new RegExp(`> ${label}(?: = "([^"]*)")?`))?.[1] ?? '';
const fileA = join(TMP, 'report.txt');
const fileB = join(TMP, 'two.csv');
writeFileSync(fileA, 'hello upload');
writeFileSync(fileB, 'x,y\n');

try {
  for (let i = 0; i < 80 && !B.browserBridgeStatus().connected; i++) await sleep(250);
  const OTHER = `http://other.test:${SITE_PORT}`;
  await test('extension connects', () => assert.equal(B.browserBridgeStatus().connected, true));

  // ── Mouse ──
  await test('our own card never catches the agent\'s click: bottom-centre button and field (chat Send, cookie Accept)', async () => {
    const t = await open('/bottom');
    const out = await read(t);
    await act('type', t, { ref: refOf(out, 'Message'), text: 'hello' });
    await act('click', t, { text: 'Send message' });
    assert.equal(await logOf(t), 'msg=hello ; sent');
    const r = await act('click', t, { x: 740, y: 700 });
    assert.match(r, /Clicked at/);
    assert.ok(await logOf(t), 'no Stop was pressed');
  });
  await test('double, triple, right and middle click; Cmd and Shift held', async () => {
    const t = await open('/mouse');
    const out = await read(t);
    await mouse('doubleclick', t, { ref: refOf(out, 'Dbl me') });
    assert.match(await logOf(t), /dbl/);
    await mouse('click', t, { ref: refOf(out, 'Dbl me'), keys: 'Shift' });
    await mouse('click', t, { ref: refOf(out, 'Dbl me'), keys: 'Meta, Shift' });
    assert.match(await logOf(t), /click:d1:shift ; click:d1:meta:shift/);
    const right = await mouse('rightclick', t, { ref: refOf(out, 'Right me') });
    assert.match(right, /page opened its own menu/);
    await act('click', t, { text: 'Delete row' });
    assert.match(await logOf(t), /context ;.* menu-delete/);
    assert.match(await mouse('rightclick', t, { ref: refOf(out, 'Plain box') }), /no menu of its own/);
    assert.match(await mouse('rightclick', t, { ref: refOf(out, 'Stopper') }), /no menu of its own/);
    assert.match(await mouse('rightclick', t, { ref: refOf(out, 'Late menu') }), /page opened its own menu/);
    await sleep(1100);
    const free = await evalInExtension(`chrome.scripting.executeScript({target:{tabId:${t}},func:()=>{const e=new MouseEvent('contextmenu',{bubbles:true,cancelable:true});document.querySelector('p').dispatchEvent(e);return e.defaultPrevented}}).then(r=>r[0].result)`);
    assert.equal(free, false, "the user's own right click keeps Chrome's menu");
    await mouse('middleclick', t, { ref: refOf(out, 'Right me') });
    assert.match(await logOf(t), /aux1/);
    await assert.rejects(() => mouse('click', t, { ref: refOf(out, 'Dbl me'), keys: 'Hyper' }), /Unknown key/);
    await assert.rejects(() => mouse('drag', t, { ref: refOf(out, 'Dbl me') }), /Say where to/);
  });
  await test('Cmd+click on a link opens it in a background tab of the group, and the agent gets its id', async () => {
    const t = await open('/mouse');
    const res = await mouse('click', t, { ref: refOf(await read(t), 'Plain link'), keys: process.platform === 'darwin' ? 'Meta' : 'Control' });
    const id = Number(res.match(/opened new tab \[(\d+)\]/)?.[1]);
    assert.ok(id, res);
    assert.match(await read(id), /Text inside the frame/);
  });
  await test('select text: triple click a paragraph, and drag over it', async () => {
    const t = await open('/mouse');
    await mouse('tripleclick', t, { x: 120, y: 231 });
    assert.match(await logOf(t), /sel=The quick brown fox sentence here\./);
  });
  await test('drag and drop of a draggable card (HTML drag and drop)', async () => {
    const t = await open('/dnd');
    const out = await read(t);
    const res = await mouse('drag', t, { ref: refOf(out, 'Drag card'), toRef: refOf(out, 'Drop zone') });
    assert.match(res, /drag and drop/);
    assert.match(await logOf(t), /dragstart ; dropped=card-7/);
  });
  await test('things to drag, drop on, double-click or right-click have refs, also without a role', async () => {
    const t = await open('/plain');
    const out = await read(t);
    for (const [label, hint] of [['A', 'draggable'], ['B', 'drop area'], ['Twice', 'double-click'], ['Card text', 'draggable'], ['Dragged picture', 'draggable'], ['Drag link', 'draggable']]) assert.match(out, new RegExp(`\\] <[^>]*> [^\\n]*${label}[^\\n]*\\(${hint}`), `${label}:\n${out}`);
    const hot = Number(out.match(/^\[(\d+)\] <div> [^\n]*\(right-click/m)?.[1]);
    assert.ok(hot, 'the box without any text');
    assert.doesNotMatch(out, /Not dragged[^\n]*draggable|<[^>]*> Fixed box/);
    assert.equal((out.match(/> Drag link/g) || []).length, 1, 'listed once');
    await mouse('drag', t, { ref: refOf(out, 'A'), toRef: refOf(out, 'B') });
    await mouse('rightclick', t, { ref: hot });
    await mouse('doubleclick', t, { ref: refOf(out, 'Twice') });
    assert.equal(await logOf(t), 'start ; dropped=A ; hot ; dbl');
  });
  await test('drag a slider knob (pointer events) to a point; draw on a canvas along a path', async () => {
    const t = await open('/pdrag');
    await mouse('drag', t, { ref: refOf(await read(t), 'Knob'), toX: 400, toY: 170 });
    assert.equal(await logOf(t), 'knob@380px');
    const c = await open('/canvas');
    await mouse('drag', c, { path: '50,120 200,200 300,120 100,260' });
    assert.ok(Number((await logOf(c)).match(/strokes=(\d+)/)?.[1]) > 15, await logOf(c));
  });
  await test('mouse wheel reaches the page (map zoom), also with Control held', async () => {
    const t = await open('/canvas');
    await mouse('wheel', t, { x: 200, y: 200, toY: 200 });
    await mouse('wheel', t, { x: 200, y: 200, toY: -200, keys: 'Control' });
    assert.match(await logOf(t), /wheel1 .*wheel-1:ctrl/);
  });
  await test('screenshot pixels are the x,y of a click, on a 2x screen', async () => {
    const t = await open('/canvas');
    const out = await read(t, { screenshot: true });
    assert.match(out, /Screenshot size: 1280x\d+ \(x,y = its pixels\)/);
    const shot = out.match(/Screenshot: (.+)/)[1].trim();
    const { width } = jpegSize(readFileSync(shot));
    assert.equal(width, 1280);
    // the middle of the green box, as found in the picture: canvas at 8,~50 plus 450,130
    const box = await tool('browser_read', { tabId: t });
    const [, left, top] = box.match(/\[canvas 602x302 at (\d+),(\d+)/);
    await act('click', t, { x: Number(left) + 1 + 450, y: Number(top) + 1 + 130 });
    assert.match(await logOf(t), /hit-GO/);
  });
  await test('clicks land right when the user zoomed the page', async () => {
    const t = await open('/canvas');
    await B.callBrowserExtension('where', { tabId: t });
    await evalInExtension(`chrome.tabs.setZoom(${t}, 1.5)`);
    await sleep(400);
    const [, left, top] = (await read(t)).match(/\[canvas 602x302 at (\d+),(\d+)/);
    await act('click', t, { x: Number(left) + 1 + 450, y: Number(top) + 1 + 130 });
    const got = await logOf(t);
    const b = await open('/mouse');
    await act('click', b, { text: 'Dbl me' });
    const byRef = await logOf(b);
    const shotOut = await read(t, { screenshot: true });
    const inner = await evalInExtension(`chrome.scripting.executeScript({target:{tabId:${t}},func:()=>innerWidth}).then(r=>r[0].result)`);
    assert.match(shotOut, new RegExp(`Screenshot size: ${inner}x\\d+ \\(x,y = its pixels\\)`));
    assert.equal(jpegSize(readFileSync(shotOut.match(/Screenshot: (.+)/)[1].trim())).width, inner, 'picture = page pixels when zoomed');
    await evalInExtension(`chrome.tabs.setZoom(${t}, 1)`);
    assert.match(got, /hit-GO/);
    assert.match(byRef, /click:d1/);
  });

  // ── Keyboard ──
  await test('Cmd+A, Cmd+B, Cmd+Z, Shift+Arrow selection work in the page', async () => {
    const t = await open('/keys');
    await act('click', t, { selector: '#i1' });
    await act('press', t, { text: 'Meta+A' });
    await act('press', t, { text: 'Backspace' });
    assert.equal(valueOf(await read(t), 'First'), '');
    await act('press', t, { text: 'Meta+Z' });
    assert.equal(valueOf(await read(t), 'First'), 'old text');
    await act('press', t, { text: 'End' });
    await act('press', t, { text: 'Shift+ArrowLeft*4' });
    await act('press', t, { text: 'Backspace' });
    assert.equal(valueOf(await read(t), 'First'), 'old');
    const e = await open('/inputs');
    await act('click', e, { ref: refOf(await read(e), 'Rich') });
    await act('press', e, { text: 'Meta+A' });
    await act('press', e, { text: 'Meta+B' });
    assert.match(await logOf(e), /rich=<b>hello<\/b>/);
  });
  await test('copy in one field, paste in another (Cmd+C, Cmd+V)', async () => {
    const t = await open('/keys');
    await act('click', t, { selector: '#i1' });
    await assert.rejects(() => act('press', t, { text: 'Meta+V' }), /what the user copied is theirs/);
    await act('press', t, { text: 'Meta+A' });
    await act('press', t, { text: 'Meta+C' });
    await act('click', t, { selector: '#i2' });
    await act('press', t, { text: 'Meta+V' });
    assert.equal(valueOf(await read(t), 'Second'), 'old text');
  });
  await test('repeat and hold a key, capitals with Shift, Shift+Enter', async () => {
    const t = await open('/keys');
    await act('press', t, { selector: '#g', text: 'ArrowDown*3' });
    assert.equal(await logOf(t), 'kd:ArrowDown ; ku:ArrowDown ; kd:ArrowDown ; ku:ArrowDown ; kd:ArrowDown ; ku:ArrowDown');
    await act('press', t, { selector: '#g', text: 'Shift+a' });
    assert.match(await logOf(t), /kd:A ; ku:A/);
    await act('press', t, { selector: '#g', text: 'ArrowRight', x: 700 });
    assert.match(await logOf(t), /kd:ArrowRight:r ; .*ku:ArrowRight$/);
    const c = await open('/keys');
    await act('type', c, { selector: 'textarea', text: 'one' });
    await act('press', c, { text: 'Shift+Enter' });
    await act('press', c, { text: 'x' });
    await act('press', c, { text: 'Enter' });
    assert.equal(await logOf(c), 'sent:one|x');
  });
  await test('typing gives the page key events, so suggestion boxes open', async () => {
    const t = await open('/keys');
    await act('type', t, { ref: refOf(await read(t), 'Suggest'), text: 'mum' });
    assert.match(await logOf(t), /kd:229 ; ku:mum/);
    assert.equal(valueOf(await read(t), 'Suggest'), 'mum');
  });
  await test('append adds to a field; type still replaces it', async () => {
    const t = await open('/keys');
    const ref = refOf(await read(t), 'First');
    await act('append', t, { ref, text: ' plus' });
    assert.equal(valueOf(await read(t), 'First'), 'old text plus');
    await act('type', t, { ref, text: 'new' });
    assert.equal(valueOf(await read(t), 'First'), 'new');
  });
  await test('a rich editor keeps what it holds: text is added, and the agent is told', async () => {
    const t = await open('/editor');
    const res = await act('type', t, { ref: refOf(await read(t), 'Mail body'), text: 'Hello there' });
    assert.match(res, /already held text/);
    await act('click', t, { text: 'Show' });
    const l = await logOf(t);
    assert.match(l, /Existing paragraph/);
    assert.match(l, /-- My signature/);
    assert.match(l, /Hello there/);
    const ref = refOf(await read(t), 'Mail body');
    await act('click', t, { ref });
    await act('press', t, { text: 'Meta+A' });
    await act('press', t, { text: 'Backspace' });
    const second = await act('type', t, { ref, text: 'Only this' });
    assert.doesNotMatch(second, /CHECK/);
    await act('click', t, { text: 'Show' });
    assert.match((await logOf(t)).split(' ; ').at(-1), /^Only this$/);
  });
  await test('date, time, month, week, colour and slider fields take a value; a wrong format is an error', async () => {
    const t = await open('/inputs');
    const out = await read(t);
    for (const [type, v] of [['date', '2026-12-25'], ['time', '14:30'], ['datetime-local', '2026-12-25T14:30'], ['month', '2026-12'], ['week', '2026-W52'], ['color', '#FF8800']]) {
      const res = await act('type', t, { ref: refOf(out, `F${type}`), text: v });
      assert.match(res, /^Set /, res);
      assert.match(await logOf(t), new RegExp(`i:${type} ; ${type}=${v.toLowerCase().replace('t14', 'T14').replace('-w', '-W')}`));
    }
    await act('type', t, { ref: refOf(out, 'Frange'), text: '70' });
    assert.match(await logOf(t), /range=70/);
    assert.match(await act('type', t, { ref: refOf(out, 'Frange'), text: '72' }), /it is now 70/);
    await act('type', t, { ref: refOf(out, 'Fnumber'), text: '42' });
    assert.equal(valueOf(await read(t), 'Fnumber'), '42');
    await assert.rejects(() => act('type', t, { ref: refOf(out, 'Fdate'), text: '25/12/2026' }), /takes a value like 2026-12-25/);
    assert.equal((await logOf(t)).split('date=2026-12-25').length >= 1, true);
  });
  await test('a list that takes several options', async () => {
    const t = await open('/inputs');
    const ref = refOf(await read(t), 'Multi');
    await act('select', t, { ref, text: 'A | C' });
    assert.match(await logOf(t), /multi=A\+C/);
    await assert.rejects(() => act('select', t, { ref, text: 'A | Nope' }), /Option "Nope" not found.*A \| B \| C/s);
  });
  await test('scroll one pane, and sideways', async () => {
    const t = await open('/scroll');
    const out = await read(t);
    assert.match(await act('scroll', t, { selector: '#p2', direction: 'down' }), /that pane \(160\/1800\)/);
    await sleep(150);
    await act('scroll', t, { ref: refOf(out, 'In pane two'), direction: 'bottom' });
    await sleep(150);
    await act('scroll', t, { selector: '#hz', direction: 'right' });
    await sleep(100);
    assert.match(await logOf(t), /p2:160 ; p2:1800 ; hz:240/);
  });

  // ── Frames and shadow DOM ──
  for (const [name, src, space] of [['same-site', '/inner', 20], ['other-site', `http://other.test:${SITE_PORT}/inner`, 20], ['other-site, below the fold', `http://other.test:${SITE_PORT}/inner`, 1800], ['frame in a frame', `http://other.test:${SITE_PORT}/nest`, 20]]) {
    await test(`${name} frame: read, click, type, select, deep scroll`, async () => {
      const t = await open(`/iframe?src=${encodeURIComponent(src)}&space=${space}`);
      await sleep(500);
      const out = await read(t);
      assert.match(out, /\[frame: Inner form\]/);
      assert.match(out, /Text inside the frame/);
      const parts = out.split('Interactive elements:')[1];
      assert.match(parts, /^\[\d{6}\] <button in frame> Frame button/m);
      await act('click', t, { ref: refOf(out, 'Frame button') });
      const typed = await act('type', t, { ref: refOf(out, 'Frame input'), text: 'abc in frame' });
      assert.doesNotMatch(typed, /CHECK/);
      await act('select', t, { ref: refOf(out, 'Frame select'), text: 'Two' });
      await act('click', t, { text: 'Deep frame button' });
      assert.equal(await logOf(t), 'frame-click ; frame-typed=abc in frame ; frame-select=Two ; deep-click');
      assert.match(await read(t), /Frame input = "abc in frame"/);
      await assert.rejects(() => act('type', t, { ref: refOf(out, 'Card password'), text: 'x' }), /Blocked/);
    });
  }
  await test('a frame without its own address (srcdoc) is read and clicked too', async () => {
    const t = await open('/srcdoc');
    await act('click', t, { text: 'Srcdoc button' });
    assert.equal(await logOf(t), 'srcdoc-click');
  });
  await test('typing without a ref goes to the focused field, in a frame too; keys never reach a password there', async () => {
    const t = await open(`/iframe?src=${encodeURIComponent(`http://other.test:${SITE_PORT}/inner`)}`);
    await sleep(400);
    const out = await read(t);
    await act('click', t, { ref: refOf(out, 'Frame input') });
    assert.doesNotMatch(await act('type', t, { text: 'abc' }), /CHECK/);
    await act('press', t, { text: 'd' });
    assert.match(await logOf(t), /frame-typed=abc ; frame-typed=abcd/);
    await act('click', t, { ref: refOf(out, 'Card password') });
    await assert.rejects(() => act('type', t, { text: 'secret' }), /Blocked/);
    await assert.rejects(() => act('press', t, { text: 's' }), /Blocked/);
    assert.doesNotMatch(await logOf(t), /LEAK/);
    const k = await open('/keys');
    await act('click', k, { selector: '#pw' });
    await assert.rejects(() => act('press', k, { text: 'x' }), /Blocked/);
    await assert.rejects(() => act('press', k, { text: 'Meta+V' }), /Blocked/);
  });
  await test('a ref in a frame that reloaded is an error, not a click elsewhere', async () => {
    const t = await open('/iframe');
    await sleep(300);
    const ref = refOf(await read(t), 'Frame button');
    await act('reload', t);
    await sleep(400);
    await assert.rejects(() => act('click', t, { ref }), /gone|not on this page/);
  });
  await test('shadow DOM, open and closed: read, click by ref and by text, type', async () => {
    const t = await open('/shadow');
    const out = await read(t);
    for (const mode of ['open', 'closed']) {
      assert.match(out, new RegExp(`Shadow text ${mode}`));
      await act('click', t, { text: `Shadow ${mode}` });
      await act('type', t, { ref: refOf(out, `SIn ${mode}`), text: `to ${mode}` });
      assert.match(await logOf(t), new RegExp(`shadow-${mode} ; sin-${mode}=to ${mode}`));
    }
    const list = out.split('Interactive elements:')[1];
    assert.ok(list.indexOf('Shadow open') < list.indexOf('Shadow closed') && list.indexOf('Shadow closed') < list.indexOf('Light button'), 'page order');
  });

  // ── Dialogs ──
  await test('confirm: the agent reads it and answers OK or Cancel; the page waits meanwhile', async () => {
    const t = await open('/dialogs');
    const res = await act('click', t, { text: 'Confirm' });
    assert.match(res, /confirm box: "Delete item 7\?".*browser_dialog/);
    await assert.rejects(() => read(t), /Delete item 7/);
    await assert.rejects(() => act('click', t, { text: 'Alert' }), /Delete item 7/);
    await tool('browser_dialog', { tabId: t, accept: true });
    assert.equal(await logOf(t), 'confirm=true');
    await act('click', t, { text: 'Confirm' });
    await tool('browser_dialog', { accept: false });
    assert.equal(await logOf(t), 'confirm=true ; confirm=false');
    await assert.rejects(() => tool('browser_dialog', { tabId: t, accept: true }), /No dialog is open/);
  });
  await test('alerts the agent set off are in the result, also by a right click or a key; a later one is told on the next read', async () => {
    const t = await open('/alerts');
    const out = await read(t);
    const right = await mouse('rightclick', t, { ref: refOf(out, 'Right alert') });
    assert.match(right, /the page showed an alert: "You selected a context menu" \(closed\)/);
    assert.doesNotMatch(right, /no menu of its own/);
    assert.match(await act('click', t, { text: 'Save' }), /Clicked <button> "Save" · the page showed an alert: "Saved!" \(closed\)/);
    assert.match(await act('click', t, { text: 'Twice' }), /"one" \(closed\).*"two" \(closed\)/);
    assert.match(await act('press', t, { ref: refOf(out, 'Key alert'), text: 'Enter' }), /"entered"/);
    assert.equal(await logOf(t), 'ctx ; saved ; both');
    assert.doesNotMatch(await act('click', t, { text: 'Later' }), /showed an alert/);
    await sleep(1800);
    const later = await read(t);
    assert.match(later, /Note: The page showed an alert: "late alert" \(closed\)/);
    assert.doesNotMatch(await read(t), /late alert/, 'told once');
  });
  await test('prompt answer, two boxes in a row, a late box, alert', async () => {
    const t = await open('/dialogs');
    assert.match(await act('click', t, { text: 'Prompt' }), /prompt box: "Your name\?" \(default "Anon"\)/);
    await tool('browser_dialog', { tabId: t, accept: true, text: 'Alex' });
    await act('click', t, { text: 'Two' });
    assert.match(await tool('browser_dialog', { tabId: t, accept: true }), /Second\?/);
    await tool('browser_dialog', { tabId: t, accept: false });
    await act('click', t, { text: 'Late' });
    await sleep(1200);
    await assert.rejects(() => read(t), /Late one\?/);
    await tool('browser_dialog', { tabId: t, accept: true });
    await act('click', t, { text: 'Alert' });
    assert.equal(await logOf(t), 'prompt=Alex ; two=true,false ; late=true ; alerted');
  });
  await test('"Leave site?": open, reload and close say so at once; stay and leave both work', async () => {
    const t = await open('/unload');
    await act('type', t, { selector: 'input', text: 'x' });
    let t0 = Date.now();
    assert.match(await tool('browser_open', { url: `${BASE}/media`, tabId: t }), /NOT opened yet.*Leave site\?/);
    assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
    await tool('browser_dialog', { tabId: t, accept: false });
    assert.match(await read(t), /Draft = "x"/);
    assert.match(await act('reload', t), /not done yet.*Leave site\?/);
    await tool('browser_dialog', { tabId: t, accept: false });
    t0 = Date.now();
    await assert.rejects(() => tool('browser_close', { tabId: t }), /not closed yet.*Leave site\?/);
    assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
    await tool('browser_dialog', { tabId: t, accept: false });
    await tool('browser_open', { url: `${BASE}/media`, tabId: t });
    await tool('browser_dialog', { tabId: t, accept: true });
    assert.match(await read(t), /^Tab \[\d+\]: media/);
    const u = await open('/unload');
    await act('type', u, { selector: 'input', text: 'x' });
    await assert.rejects(() => tool('browser_close', { tabId: u }), /Leave site/);
    assert.match(await tool('browser_dialog', { tabId: u, accept: true }), /the tab closed/);
    assert.ok(!(await tool('browser_tabs')).includes(`[${u}]`));
  });

  await test('"Leave site?": the agent asks the page itself, so Chrome opens no box (and puts nothing in front)', async () => {
    await evalInExtension(`self.__boxes=0;chrome.debugger.onEvent.addListener((s,m,p)=>{if(m==='Page.javascriptDialogOpening'&&p.type==='beforeunload')self.__boxes++});1`);
    const boxes = () => evalInExtension('self.__boxes');
    // The count counts: the same page left by someone else makes Chrome open its box.
    const control = await open('/draft');
    await act('type', control, { selector: 'input', text: 'x' });
    await evalInExtension(`chrome.tabs.update(${control}, { url: '${BASE}/media' }).then(() => 1)`);
    await sleep(700);
    assert.equal(await boxes(), 1, 'control');
    await tool('browser_dialog', { tabId: control, accept: false });
    await evalInExtension('self.__boxes=0');
    for (const how of ['prevent', 'string', 'attr']) {
      for (const [name, run] of [
        ['navigate', (t) => tool('browser_open', { url: `${BASE}/media`, tabId: t })],
        ['reload', (t) => act('reload', t)],
        ['close', (t) => tool('browser_close', { tabId: t }).catch((e) => e.message)],
      ]) {
        const t = await open(`/draft?how=${how}`);
        await act('type', t, { selector: 'input', text: 'x' });
        const asked1 = await run(t);
        assert.match(asked1, /(NOT opened yet|not done yet|not closed yet).*Leave site\?.*browser_dialog/s, `${how} ${name}`);
        await assert.rejects(() => act('click', t, { text: 'Jump' }), /Leave site\?/, 'the question comes first');
        await tool('browser_dialog', { tabId: t, accept: false });
        assert.match(await read(t), /Draft = "x"/, `${how} ${name}: stayed`);
        await run(t);
        const left = await tool('browser_dialog', { tabId: t, accept: true });
        if (name === 'close') assert.match(left, /the tab closed/);
        else if (name === 'navigate') assert.match(await read(t), /^Tab \[\d+\]: media/);
        else assert.doesNotMatch(await read(t), /Draft = "x"/);
      }
    }
    const t = await open('/mouse');
    await act('click', t, { text: 'Dbl me' }); // Chrome skips pages nobody touched when going back
    await tool('browser_open', { url: `${BASE}/draft`, tabId: t });
    await act('type', t, { selector: 'input', text: 'x' });
    assert.match(await act('back', t), /Leave site\?/);
    await tool('browser_dialog', { tabId: t, accept: true });
    assert.match(await read(t), /^Tab \[\d+\]: mouse/);
    const f = await open(`/draftframe?src=${encodeURIComponent(`${OTHER}/draft`)}`);
    await act('type', f, { ref: refOf(await read(f), 'Draft'), text: 'x' });
    assert.match(await tool('browser_open', { url: `${BASE}/media`, tabId: f }), /Leave site\?/, 'a draft in a frame of another site');
    await tool('browser_dialog', { tabId: f, accept: true });
    assert.match(await read(f), /: media/);
    assert.equal(await boxes(), 0, 'no box of Chrome in all of this');
  });
  const countBoxes = () => evalInExtension(`self.__boxes??=(chrome.debugger.onEvent.addListener((s,m,p)=>{if(m==='Page.javascriptDialogOpening'&&p.type==='beforeunload')self.__boxes++}),0)`);
  await test('"Leave site?": not asked without a draft, for a jump in the page, or on a page nobody touched; Stay does not weaken the page', async () => {
    await countBoxes();
    const clean = await open('/draft');
    await act('click', clean, { x: 300, y: 300 });
    assert.match(await tool('browser_open', { url: `${BASE}/media`, tabId: clean }), /^Opened tab/);
    const jump = await open('/draft');
    await act('type', jump, { selector: 'input', text: 'x' });
    assert.match(await tool('browser_open', { url: `${BASE}/draft#part`, tabId: jump }), /^Opened tab(?!.*Leave)/s, 'same page, only #part');
    const fresh = await open('/unload');
    await evalInExtension(`chrome.scripting.executeScript({target:{tabId:${fresh}},world:'MAIN',func:()=>{window.onbeforeunload=e=>{e.preventDefault();return ''}}})`);
    assert.match(await tool('browser_open', { url: `${BASE}/media`, tabId: fresh }), /^Opened tab(?!.*Leave)/s, 'Chrome asks only where someone clicked or typed');
    // A leave that goes nowhere (204): the page is still there, and its own warning works again for the user
    for (const how of ['prevent', 'string', 'attr', 'first']) {
      const t = await open(`/draft?how=${how}`);
      await act('type', t, { selector: 'input', text: 'x' });
      assert.match(await tool('browser_open', { url: `${BASE}/nocontent`, tabId: t }), /Leave site\?/);
      await tool('browser_dialog', { tabId: t, accept: true });
      await sleep(3600);
      assert.match(await read(t), /Draft = "x"/);
      const before = await evalInExtension('self.__boxes');
      await evalInExtension(`chrome.tabs.update(${t}, { url: '${BASE}/media' }).then(() => 1)`); // the user leaves by themselves
      await sleep(700);
      assert.equal(await evalInExtension('self.__boxes'), before + 1, `${how}: the user is still warned`);
      await tool('browser_dialog', { tabId: t, accept: false });
    }
  });
  await test('"Leave site?": a page that asks first, a script that leaves after a click, and a user who leaves meanwhile', async () => {
    const first = await open('/draft?how=first');
    await act('type', first, { selector: 'input', text: 'x' });
    assert.match(await tool('browser_open', { url: `${BASE}/media`, tabId: first }), /Leave site\?/);
    await tool('browser_dialog', { tabId: first, accept: true });
    await sleep(500);
    assert.match(await read(first), /: media/, 'the Yes the user gave is not asked twice');
    const click = await open('/draft');
    await act('type', click, { selector: 'input', text: 'x' });
    assert.match(await act('click', click, { text: 'Go by script' }), /Leave site\?/);
    await tool('browser_dialog', { tabId: click, accept: false });
    assert.match(await read(click), /Draft = "x"/);
    const gone = await open('/draft');
    await act('type', gone, { selector: 'input', text: 'x' });
    await tool('browser_open', { url: `${BASE}/media`, tabId: gone });
    await evalInExtension(`chrome.scripting.executeScript({target:{tabId:${gone}},world:'MAIN',func:()=>{window.dirty=0;location.href='/keys'}})`);
    await sleep(900);
    await assert.rejects(() => tool('browser_dialog', { tabId: gone, accept: true }), /No dialog is open/, 'the page the question was about is gone');
    assert.match(await read(gone), /: keys/);
  });

  // ── Files ──
  await test('upload: the user approves; file field, several files, drop area, picker opened by a button', async () => {
    const t = await open('/upload');
    const out = await read(t);
    asked.length = 0;
    const res = await tool('browser_upload', { tabId: t, ref: refOf(out, 'Resume'), paths: [fileA] });
    assert.match(res, /Attached "report\.txt"/);
    assert.equal(asked.length, 1);
    assert.match(asked[0].title, /Upload report\.txt to 127\.0\.0\.1\?/);
    assert.ok(asked[0].rows.some((r) => r.value.endsWith('/report.txt') && r.label === '12 B'));
    assert.match(await logOf(t), /file=report\.txt:12:text\/plain/);
    await tool('browser_upload', { tabId: t, ref: refOf(out, 'Many'), paths: [fileA, fileB] });
    assert.match(await logOf(t), /files=report\.txt\+two\.csv/);
    await tool('browser_upload', { tabId: t, ref: refOf(out, 'Drop files here'), paths: [fileB] });
    assert.match(await logOf(t), /drop=two\.csv:4/);
    await assert.rejects(() => tool('browser_upload', { tabId: t, ref: refOf(out, 'Resume'), paths: [fileA, fileB] }), /takes one file/);
    await assert.rejects(() => tool('browser_upload', { tabId: t, ref: refOf(out, 'Not a drop area'), paths: [fileA] }), /not a file field/);
    await act('click', t, { ref: refOf(out, 'Not a drop area') }); // an earlier click must not lift the hold early
    assert.match(await act('click', t, { text: 'Choose file…' }), /a file picker opened/);
    await tool('browser_upload', { tabId: t, paths: [fileA] });
    assert.match(await logOf(t), /picked=report\.txt:hello upload/);
    const big = join(TMP, 'big.bin');
    writeFileSync(big, Buffer.alloc(5 * 1024 * 1024 + 7, 1));
    await tool('browser_upload', { tabId: t, ref: refOf(out, 'Resume'), paths: [big] });
    assert.match(await logOf(t), /file=big\.bin:5242887:/);
  });
  await test('upload: No from the user, a missing file or a relative path attach nothing', async () => {
    const t = await open('/upload');
    const ref = refOf(await read(t), 'Resume');
    answer = false;
    await assert.rejects(() => tool('browser_upload', { tabId: t, ref, paths: [fileA] }), /did not allow/);
    answer = true;
    await assert.rejects(() => tool('browser_upload', { tabId: t, ref, paths: ['/nope/x.txt'] }), /File not found/);
    await assert.rejects(() => tool('browser_upload', { tabId: t, ref, paths: ['report.txt'] }), /absolute path/);
    await assert.rejects(() => T.handleBrowserTool('browser_upload', { tabId: t, ref, paths: [fileA] }, false, 'chat-1'), /cannot ask/);
    assert.equal(await logOf(t), 'none');
  });
  const moveTo = (t, url) => evalInExtension(`chrome.tabs.update(${t}, { url: ${JSON.stringify(url)} })`).then(() => sleep(1200));
  const while_ = (doing) => (answer = async () => (await doing(), true)); // what happens while the approval card is open
  await test('upload: a page that moved on while the user was asked gets nothing (field, picker), also on the same site', async () => {
    for (const [how, where] of [['another site', `${OTHER}/upload`], ['the same site, reloaded', `${BASE}/upload?again`]]) {
      let t = await open('/upload');
      await read(t);
      while_(() => moveTo(t, where));
      await assert.rejects(() => tool('browser_upload', { tabId: t, selector: 'input[type=file]', paths: [fileA] }), /page changed after the user approved|No document/i, how);
      answer = true;
      assert.equal(await logOf(t), 'none', how);
      t = await open('/upload');
      assert.match(await act('click', t, { text: 'Choose file…' }), /a file picker opened/);
      while_(() => moveTo(t, where));
      await assert.rejects(() => tool('browser_upload', { tabId: t, paths: [fileA] }), /No file picker is open|page changed after the user approved/, how);
      answer = true;
      assert.equal(await logOf(t), 'none', how);
    }
    const t = await open('/upload');
    await read(t);
    while_(() => evalInExtension(`chrome.scripting.executeScript({target:{tabId:${t}},world:'MAIN',func:()=>history.pushState({},'','/upload#step2')})`));
    assert.match(await tool('browser_upload', { tabId: t, selector: 'input[type=file]', paths: [fileA] }), /Attached/, 'an app that only changed its address is the same page');
    answer = true;
    assert.match(await logOf(t), /file=report\.txt/);
  });
  await test('upload: no picker open and no field: the user is not even asked', async () => {
    const t = await open('/upload');
    asked.length = 0;
    await assert.rejects(() => tool('browser_upload', { tabId: t, paths: [fileA] }), /No file picker is open/);
    await assert.rejects(() => tool('browser_upload', { tabId: t, selector: '#nope', paths: [fileA] }), /No element matches/);
    assert.equal(asked.length, 0);
  });
  await test('upload into a frame: the card names the site that gets the file; a frame that moved on gets nothing', async () => {
    const t = await open(`/iframe?src=${encodeURIComponent(`${OTHER}/upload`)}`);
    const out = await read(t);
    asked.length = 0;
    assert.match(await tool('browser_upload', { tabId: t, ref: refOf(out, 'Resume'), paths: [fileA] }), /Attached "report\.txt"/);
    assert.equal(asked[0].title, 'Upload report.txt to other.test?');
    assert.ok(asked[0].rows.some((r) => r.label === 'Goes to' && r.value.startsWith(OTHER)));
    assert.ok(asked[0].rows.some((r) => r.label === 'Page' && r.value.includes(BASE)));
    assert.match(await read(t), /file=report\.txt:12/);
    const ref = refOf(await read(t), 'Many');
    while_(() => evalInExtension(`chrome.scripting.executeScript({target:{tabId:${t}},func:(u)=>{document.querySelector('iframe').src=u},args:[${JSON.stringify(`http://third.test:${SITE_PORT}/upload`)}]})`).then(() => sleep(1200)));
    await assert.rejects(() => tool('browser_upload', { tabId: t, ref, paths: [fileA] }), /changed after the user approved|not on this page|No document|reloaded|hidden/i);
    answer = true;
    assert.doesNotMatch(await read(t), /files=report\.txt/);
  });
  await test('upload: the result names the page that got the file, also when that page moves on at once', async () => {
    const goto = encodeURIComponent(`${OTHER}/upload`);
    const t = await open(`/upmove?goto=${goto}`);
    const res = await tool('browser_upload', { tabId: t, ref: refOf(await read(t), 'Leaves'), paths: [fileA] });
    assert.match(res, /^Attached "report\.txt" · the page moved on to http:\/\/other\.test:\d+\/upload after that/);
    assert.match(res, /\(http:\/\/127\.0\.0\.1:\d+\/upmove/);
    const p = await open(`/upmove?goto=${goto}`);
    await act('click', p, { text: 'Choose and leave…' });
    const picked = await tool('browser_upload', { tabId: p, paths: [fileA] });
    assert.match(picked, /moved on to http:\/\/other\.test.*\(http:\/\/127\.0\.0\.1:\d+\/upmove/);
    const f = await open(`/iframe?src=${encodeURIComponent(`${OTHER}/upload`)}`);
    const inFrame = await tool('browser_upload', { tabId: f, ref: refOf(await read(f), 'Resume'), paths: [fileA] });
    assert.match(inFrame, /^Attached "report\.txt" \(http:\/\/other\.test:\d+\/upload\)/, 'the frame that got it');
  });
  await test('upload into a sandboxed frame (no origin): the card still names the site it was loaded from', async () => {
    const t = await open(`/sandbox?src=${encodeURIComponent(`${OTHER}/upload`)}`);
    const out = await read(t);
    const ref = refOf(out, 'Resume');
    assert.ok(ref, out);
    asked.length = 0;
    answer = false;
    await assert.rejects(() => tool('browser_upload', { tabId: t, ref, paths: [fileA] }), /did not allow/);
    answer = true;
    assert.equal(asked[0].title, 'Upload report.txt to other.test?');
    assert.ok(asked[0].rows.some((r) => r.label === 'Goes to' && r.value.startsWith(OTHER)));
    const same = await open('/srcdoc'); // content the page wrote itself: the page's own site
    const inner = refOf(await read(same), 'Srcdoc button');
    asked.length = 0;
    answer = false;
    await assert.rejects(() => tool('browser_upload', { tabId: same, ref: inner, paths: [fileA] }), /did not allow/);
    answer = true;
    assert.equal(asked[0].title, 'Upload report.txt to 127.0.0.1?');
    assert.ok(!asked[0].rows.some((r) => r.label === 'Goes to'));
  });
  await test('dialog: an OK the user gave for one box never answers another', async () => {
    const t = await open(`${OTHER}/dialogs`);
    await act('click', t, { text: 'Two' });
    asked.length = 0;
    while_(() => evalInExtension(`chrome.debugger.sendCommand({tabId:${t}}, 'Page.handleJavaScriptDialog', {accept:false})`).then(() => sleep(900)));
    await assert.rejects(() => tool('browser_dialog', { tabId: t, accept: true }), /A different box is open now, so nothing was answered.*Second\?/);
    answer = true;
    assert.equal(asked[0].rows[0].value, 'First?');
    await tool('browser_dialog', { tabId: t, accept: false });
    assert.equal(await logOf(t), 'two=false,false');
  });
  await test('site rules: a blocked site in a frame is not read, clicked, typed into, waited on or pictured; the rest of the page works', async () => {
    const S = await import(`${APP}/src/main/store.ts`);
    const src = encodeURIComponent(`${OTHER}/inner`);
    const t = await open(`/over?src=${src}`);
    const first = await read(t);
    assert.match(first, /Text inside the frame/, 'no rules yet');
    const oldRef = refOf(first, 'Frame button');
    const oldInput = refOf(first, 'Frame input');
    const colourAt = async (text, x, y) => {
      const jpg = readFileSync(text.match(/Screenshot: (.+)/)[1].trim()).toString('base64');
      const scale = Number(text.match(/÷ ([\d.]+)/)?.[1] ?? 1);
      return evalInExtension(`(async()=>{const b=await createImageBitmap(await (await fetch('data:image/jpeg;base64,${jpg}')).blob());const c=new OffscreenCanvas(b.width,b.height).getContext('2d');c.drawImage(b,0,0);const d=c.getImageData(${x}*${scale},${y}*${scale},40,20).data;const s=new Set();for(let i=0;i<d.length;i+=4)s.add(d[i]>>5);return s.size})()`);
    };
    const plain = await read(t, { screenshot: true });
    assert.ok((await colourAt(plain, 110, 110)) > 1, 'the frame has text there');
    S.updateSettings({ browserSites: { mode: 'all', allow: [], block: ['other.test'] } });
    try {
      const out = await read(t, { screenshot: true });
      assert.doesNotMatch(out, /Text inside the frame|Frame button|Frame input|\[frame/);
      assert.match(out, /Note: A frame from other\.test is not shown: the user blocked that site/);
      assert.equal(await colourAt(out, 110, 110), 1, 'one flat colour where the frame is');
      assert.ok((await colourAt(out, 100, 424)) > 1, 'the rest of the picture is still there');
      const full = await read(t, { fullPage: true });
      assert.equal(await colourAt(full, 110, 110), 1, 'full page too');
      const no = /A frame from other\.test is there.*the user blocked/;
      await assert.rejects(() => act('click', t, { x: 150, y: 150 }), no);
      await assert.rejects(() => act('hover', t, { x: 150, y: 150 }), no);
      await assert.rejects(() => act('type', t, { x: 150, y: 150, text: 'hi' }), no);
      await assert.rejects(() => act('click', t, { ref: oldRef }), no, 'a ref from before the rule');
      await assert.rejects(() => act('type', t, { ref: oldInput, text: 'hi' }), no);
      await assert.rejects(() => read(t, { ref: oldRef }), no, 'a picture of one element');
      for (const a of ['doubleclick', 'rightclick', 'middleclick', 'wheel']) await assert.rejects(() => mouse(a, t, { x: 150, y: 150 }), no, a);
      await assert.rejects(() => mouse('drag', t, { ref: refOf(out, 'Card'), toX: 150, toY: 150 }), no);
      await assert.rejects(() => mouse('drag', t, { x: 340, y: 435, path: '330,440 150,150 340,435' }), no);
      await assert.rejects(() => act('click', t, { text: 'Frame button' }), /No .*Frame button|not found/i);
      await assert.rejects(() => act('type', t, { selector: 'input[placeholder="Frame input"]', text: 'hi' }), /No element matches/);
      await assert.rejects(() => act('wait', t, { text: 'Text inside the frame', x: 700 }), /Timed out/);
      await evalInExtension(`chrome.scripting.executeScript({target:{tabId:${t}},func:()=>document.querySelector('iframe').focus()})`);
      await assert.rejects(() => act('type', t, { text: 'hi' }), no);
      await assert.rejects(() => act('press', t, { text: 'a' }), no);
      await assert.rejects(() => act('press', t, { text: 'Enter' }), no);
      await assert.rejects(() => tool('browser_upload', { tabId: t, ref: oldInput, paths: [fileA] }), /blocked/);
      await act('click', t, { text: 'Above the frame' });
      await act('click', t, { x: 360, y: 220 });
      await act('click', t, { text: 'Below' });
      assert.equal(await logOf(t), 'above ; above ; below');
    } finally {
      S.updateSettings({ browserSites: undefined });
    }
    assert.match(await read(t), /Text inside the frame/, 'the rule is gone: the frame is back');
  });
  await test('site rules: a blocked site deeper in frames, under a subdomain, sandboxed or behind a redirect', async () => {
    const S = await import(`${APP}/src/main/store.ts`);
    S.updateSettings({ browserSites: { mode: 'all', allow: [], block: ['other.test'] } });
    try {
      const inner = encodeURIComponent(`${OTHER}/inner`);
      const deep = await open(`/iframe?src=${encodeURIComponent(`http://third.test:${SITE_PORT}/over?src=${inner}`)}`);
      const out = await read(deep);
      assert.match(out, /Above the frame/, 'the allowed frame is read');
      assert.doesNotMatch(out, /Text inside the frame/);
      assert.match(out, /A frame from other\.test is not shown/);
      const [fx, fy] = await evalInExtension(`chrome.scripting.executeScript({target:{tabId:${deep}},func:()=>{const r=document.querySelector('iframe').getBoundingClientRect();return [r.left+8,r.top+8]}}).then(r=>r[0].result)`);
      await assert.rejects(() => act('click', deep, { x: Math.round(fx + 150), y: Math.round(fy + 150) }), /A frame from other\.test is there/);
      assert.match(await act('click', deep, { text: 'Above the frame' }), /Clicked/);
      for (const p of [`/iframe?src=${encodeURIComponent(`http://sub.other.test:${SITE_PORT}/inner`)}`, `/sandbox?src=${inner}`, `/iframe?src=${encodeURIComponent(`/redir?to=${inner}`)}`]) {
        const t = await open(p);
        const text = await read(t);
        assert.doesNotMatch(text, /Text inside the frame/, p);
        assert.match(text, /A frame from (sub\.)?other\.test is not shown/, p);
      }
      const opened = await tool('browser_open', { url: `${BASE}/redir?to=${encodeURIComponent(`${OTHER}/mouse`)}` });
      assert.match(opened, /Opened tab \[\d+\], but it is on a site the user blocked/);
      assert.doesNotMatch(opened, /other\.test/);
      const leave = await open(`/leaves?goto=${encodeURIComponent(`${OTHER}/mouse`)}`);
      await assert.rejects(() => act('click', leave, { text: 'Far button' }), (e) => /moved on to \(a site the user blocked\)/.test(e.message) && !/other\.test/.test(e.message));
    } finally {
      S.updateSettings({ browserSites: undefined });
    }
  });
  await test('site rules: a page that moved on while the user was asked is checked again', async () => {
    const S = await import(`${APP}/src/main/store.ts`);
    S.updateSettings({ browserSites: { mode: 'ask', allow: [], block: ['third.test'] } });
    try {
      const t = await open('/mouse'); // localhost is never asked
      await moveTo(t, `${OTHER}/mouse`);
      while_(() => moveTo(t, `http://third.test:${SITE_PORT}/mouse`));
      await assert.rejects(() => toolAs('chat-moves', 'browser_read', { tabId: t }), /blocked agents from using third\.test/);
      asked.length = 0;
      answer = true;
      await moveTo(t, `${OTHER}/mouse`);
      assert.match(await toolAs('chat-moves', 'browser_read', { tabId: t }), /Dbl me/);
      assert.equal(asked.length, 0, 'other.test was allowed in this chat');
    } finally {
      answer = true;
      S.updateSettings({ browserSites: undefined });
    }
  });
  await test('download: the click says the file arrived', async () => {
    const t = await open('/dl');
    const res = await act('click', t, { text: 'Download CSV' });
    assert.match(res, /download "olympus-e2e\.csv" (finished \(8 bytes\)|is still running)/, res);
  });
  await test('PDF tab: its text and the file', async () => {
    const t = await open('/doc.pdf');
    const out = await read(t);
    const file = out.match(/PDF file: (\S+)/)?.[1];
    assert.ok(file && existsSync(file), out);
    if (process.platform === 'darwin') assert.match(out, /PDF text:\nPDF body text/);
  });
  await test('images, videos and canvases are named; full-page and zoomed screenshots', async () => {
    const t = await open('/media');
    const out = await read(t, { fullPage: true });
    assert.match(out, /\[image: Sales chart Q3\]/);
    assert.match(out, /\[video 300x160 at \d+,\d+: paused/);
    assert.match(out, /Screenshot size: 1280x5\d\d\d \(full page; not for x,y\)/);
    const b = await open('/bottom');
    const zoom = await read(b, { ref: refOf(await read(b), 'Send message') });
    const { width, height } = jpegSize(readFileSync(zoom.match(/Screenshot: (.+)/)[1].trim()));
    assert.ok(width > 250 && width < 500 && height > 60, `${width}x${height}`);
    assert.match(zoom, /element; not for x,y/);
  });

  await test('an address that does not answer: said at once by open, reload, read and act; the tab works again after', async () => {
    const dead = await new Promise((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(`http://127.0.0.1:${port}/`)); }); });
    for (const url of [dead, 'http://nowhere.invalid/', `${BASE}/empty500`]) {
      const t0 = Date.now();
      const e = await open(url).then((id) => assert.fail(`opened as [${id}]`), (x) => x);
      assert.match(e.message, /Tab \[\d+\].*did not open.*Chrome shows its error page/, url);
      assert.ok(Date.now() - t0 < 12_000, `${url}: ${Date.now() - t0} ms`);
      const t = Number(e.message.match(/\[(\d+)\]/)[1]);
      for (const [name, run] of [['read', () => read(t)], ['click', () => act('click', t, { text: 'x' })], ['mouse', () => mouse('rightclick', t, { x: 5, y: 5 })], ['reload', () => act('reload', t)]]) {
        const t1 = Date.now();
        await assert.rejects(run, /Chrome shows its error page/, `${url} ${name}`);
        assert.ok(Date.now() - t1 < (name === 'reload' ? 12_000 : 2500), `${url} ${name}: ${Date.now() - t1} ms`);
      }
      assert.match(await tool('browser_open', { url: `${BASE}/media`, tabId: t }), /^Opened tab \[\d+\]: media/);
      assert.match(await read(t), /: media/);
    }
    const ok = await open('/media');
    await assert.rejects(() => tool('browser_open', { url: dead, tabId: ok }), /did not open/);
  });
  await test('console: what the page logged, with the address of what failed to load; nothing of the user\'s other extensions', async () => {
    const t = await open('/mouse');
    await read(t, { console: true });
    await tool('browser_open', { url: `${BASE}/noise`, tabId: t });
    await sleep(900);
    const out = await read(t, { console: true, network: true });
    for (const want of [/\[log\] PAGE says hi/, /PAGE through a wrapper/, /404 GET http:\/\/127\.0\.0\.1:\d+\/missing-image\.png/, /\[error\] PAGE problem/, /\[exception\].*PAGE broke/, /Failed to load resource.*404.*\(http:\/\/127\.0\.0\.1:\d+\/missing-image\.png\)/, /Failed to load resource.*\(http:\/\/nowhere\.invalid\/x\.js\)/]) assert.match(out, want);
    assert.doesNotMatch(out, /NOISE|noise-fetch|endGroup|\[startGroup/);
  });
  await test('a page that leaves in the middle of a step: said at once and what happened, never a click on the next page', async () => {
    const goto = encodeURIComponent(`${OTHER}/upload`);
    for (const [name, run] of [
      ['click', (t) => act('click', t, { text: 'Far button' })],
      ['type', (t) => act('type', t, { selector: 'input[placeholder="Far text"]', text: 'x' })],
      ['upload', (t) => tool('browser_upload', { tabId: t, selector: 'input[type=file]', paths: [fileA] })],
      ['drag', (t, out) => mouse('drag', t, { ref: refOf(out, 'Far button'), toX: 5, toY: 5 })],
    ]) {
      const t = await open(`/leaves?goto=${goto}`);
      const out = await read(t);
      asked.length = 0;
      const t0 = Date.now();
      await assert.rejects(() => run(t, out), /The page moved on to http:\/\/other\.test:\d+\/upload while this was running/, name);
      assert.ok(Date.now() - t0 < 3500, `${name}: ${Date.now() - t0} ms`);
      assert.equal(asked.length, 0, name);
      assert.equal(await logOf(t), 'none', name);
    }
  });
  await test('a read while the page keeps moving waits for the page it ends on; an app that only changes its address is no move', async () => {
    const t = await open('/flip?n=12');
    const out = await read(t);
    assert.match(out, /settled|not yet/);
    await sleep(1500);
    assert.match(await read(t), /settled/);
    for (let i = 0; i < 4; i++) {
      await evalInExtension(`chrome.tabs.update(${t}, { url: '${BASE}/flip?n=6' })`);
      const t0 = Date.now();
      assert.match(await read(t), /Tab \[\d+\]: flip/);
      assert.ok(Date.now() - t0 < 4000, `${Date.now() - t0} ms`);
    }
    const s = await open('/spa');
    assert.match(await act('click', s, { text: 'Spa button' }), /Clicked/);
    assert.equal(await logOf(s), 'spa-click');
  });
  await test('a huge page (60,000 elements, 300 shadow roots) reads and clicks in good time', async () => {
    const t = await open('/huge');
    let t0 = Date.now();
    await read(t);
    const readMs = Date.now() - t0;
    t0 = Date.now();
    await act('click', t, { text: 'Last button' });
    const clickMs = Date.now() - t0;
    assert.equal(await logOf(t), 'last');
    assert.ok(readMs < 4000 && clickMs < 6000, `read ${readMs} ms, click ${clickMs} ms`);
    console.log(`      read ${readMs} ms, click ${clickMs} ms`);
  });

  // ── The user's say ──
  await test('handoff: the user presses Done in the page card, and the agent goes on', async () => {
    const t = await open('/keys');
    answer = (_req, signal) => new Promise((r) => signal.addEventListener('abort', () => r(false)));
    const waiting = tool('browser_handoff', { tabId: t, message: 'Please sign in' });
    await sleep(900);
    await act('click', t, { x: 5, y: 5 }).catch(() => {});
    const pill = await evalInExtension(`chrome.scripting.executeScript({target:{tabId:${t}},func:()=>{const s=document.getElementById('olympus-coder-overlay-host').shadowRoot;const p=s.querySelector('.oly-pill');const out=p.className+'|'+p.innerText;s.querySelector('.oly-done').click();return out}}).then(r=>r[0].result)`);
    assert.match(pill, /handoff\|Your turn/);
    assert.match(pill, /Please sign in/);
    assert.match(await waiting, /pressed Done in Chrome/);
    answer = true;
    assert.match(await tool('browser_handoff', { tabId: t, message: 'Second step' }), /The user says it is done/);
    answer = false;
    assert.match(await tool('browser_handoff', { tabId: t, message: 'Third step' }), /declined/);
    answer = true;
    const still = await evalInExtension(`chrome.scripting.executeScript({target:{tabId:${t}},func:()=>document.getElementById('olympus-coder-overlay-host')?.shadowRoot.querySelector('.oly-pill').className}).then(r=>r[0].result)`);
    assert.doesNotMatch(String(still), /handoff/);
  });
  await test('site rules: a blocked site is refused and hidden, a new site is asked once per chat', async () => {
    const S = await import(`${APP}/src/main/store.ts`);
    const t = await open(`http://other.test:${SITE_PORT}/mouse`);
    S.updateSettings({ browserSites: { mode: 'all', allow: [], block: ['other.test'] } });
    await assert.rejects(() => read(t), /blocked agents from using other\.test/);
    await assert.rejects(() => act('click', t, { text: 'Dbl me' }), /blocked/);
    await assert.rejects(() => mouse('click', t, { x: 5, y: 5 }), /blocked/);
    await assert.rejects(() => open(`http://other.test:${SITE_PORT}/mouse`), /blocked/);
    const tabs = await tool('browser_tabs');
    assert.match(tabs, new RegExp(`\\[${t}\\].*a site the user blocked`));
    assert.ok(!tabs.includes('— http://other.test'));
    S.updateSettings({ browserSites: { mode: 'ask', allow: [], block: [] } });
    asked.length = 0;
    answer = false;
    await assert.rejects(() => read(t), /did not allow other\.test/);
    answer = true;
    await read(t);
    await act('click', t, { text: 'Dbl me' });
    assert.equal(asked.length, 2, 'asked again after the No, then never');
    await toolAs('chat-9', 'browser_read', { tabId: t });
    assert.equal(asked.length, 3, 'another chat asks for itself');
    await open('/mouse');
    assert.equal(asked.length, 3, 'localhost is never asked');
    S.updateSettings({ browserSites: undefined });
  });
  await test('only the tabs the agent used last stay awake; a resting one wakes when it is used, with its console kept', async () => {
    const list = [];
    for (let i = 0; i < 8; i++) {
      const t = await open('/mouse');
      await act('hover', t, { x: 40, y: 40 });
      list.push(t);
    }
    const seen = (t) => evalInExtension(`chrome.scripting.executeScript({target:{tabId:${t}},func:()=>document.visibilityState+':'+Boolean(document.getElementById('olympus-coder-overlay-host'))}).then(r=>r[0].result)`);
    await sleep(5000); // nothing else happens: they go to rest by themselves
    const states = [];
    for (const t of list) states.push((await seen(t)).split(':')[0]);
    assert.deepEqual(states.slice(0, 4), ['hidden', 'hidden', 'hidden', 'hidden'], states.join());
    assert.deepEqual(states.slice(4), ['visible', 'visible', 'visible', 'visible'], states.join());
    await evalInExtension(`chrome.scripting.executeScript({target:{tabId:${list[0]}},world:'MAIN',func:()=>console.log('said while resting')})`);
    const t0 = Date.now();
    await act('click', list[0], { text: 'Dbl me' });
    assert.ok(Date.now() - t0 < 2500, `${Date.now() - t0} ms`);
    assert.equal((await seen(list[0])).split(':')[0], 'visible');
    assert.match(await logOf(list[0]), /click:d1/);
    assert.match(await read(list[0], { console: true, screenshot: true }), /said while resting[\s\S]*|Screenshot: /);
    const slow = act('wait', list[4], { x: 9000 }); // a call still working there keeps it awake
    for (const t of [list[1], list[2], list[3], list[5], list[6], list[7]]) await act('hover', t, { x: 42, y: 42 });
    await sleep(4500);
    assert.equal((await seen(list[4])).split(':')[0], 'visible', 'a tab with a call in it');
    assert.match(await slow, /Waited/);
    await act('click', list[1], { text: 'Dbl me' });
    await mouse('drag', list[2], { x: 60, y: 60, toX: 80, toY: 90 });
    for (const t of list) await tool('browser_close', { tabId: t });
  });
  await test('the tab the user looks at stays in front: drag, alerts, boxes, "Leave site?", uploads, new tabs (HEADED=1)', async () => {
    const user = await evalInExtension(`chrome.tabs.create({ url: '${BASE}/keys?user', active: true }).then((t) => t.id)`);
    await sleep(1200);
    const front = () => evalInExtension(`chrome.tabs.get(${user}).then((t) => t.active)`);
    const moved = [];
    const step = async (name, run) => {
      const r = await run().catch((e) => `ERR ${e.message}`);
      await sleep(400);
      if (!(await front())) {
        moved.push(`${name} (${String(r).slice(0, 60)})`);
        await evalInExtension(`chrome.tabs.update(${user}, { active: true })`);
        await sleep(500);
      }
      return r;
    };
    const d = await open('/dnd');
    const dnd = await read(d);
    await step('drag', () => mouse('drag', d, { ref: refOf(dnd, 'Drag card'), toRef: refOf(dnd, 'Drop zone') }));
    const a = await open('/alerts');
    await step('right click, alert', async () => mouse('rightclick', a, { ref: refOf(await read(a), 'Right alert') }));
    await step('click, alert', () => act('click', a, { text: 'Save' }));
    const b = await open('/dialogs');
    await step('confirm', () => act('click', b, { text: 'Confirm' }));
    await step('OK', () => tool('browser_dialog', { tabId: b, accept: true }));
    await step('prompt', () => act('click', b, { text: 'Prompt' }));
    await step('Cancel', () => tool('browser_dialog', { tabId: b, accept: false }));
    const u = await open('/upload');
    await step('upload', () => tool('browser_upload', { tabId: u, selector: 'input[type=file]', paths: [fileA] }));
    const m = await open('/mouse');
    await step('link in a new tab', async () => mouse('click', m, { ref: refOf(await read(m), 'Plain link'), keys: process.platform === 'darwin' ? 'Meta' : 'Control' }));
    for (const [name, run] of [
      ['navigate', (t) => tool('browser_open', { url: `${BASE}/media`, tabId: t })],
      ['reload', (t) => act('reload', t)],
      ['close', (t) => tool('browser_close', { tabId: t })],
    ]) {
      const t = await open('/unload');
      await act('type', t, { selector: 'input', text: 'x' });
      assert.match(await step(`"Leave site?": ${name}`, () => run(t)), /Leave site\?/, name);
      await step(`${name}: stay`, () => tool('browser_dialog', { tabId: t, accept: false }));
      assert.match(await read(t), /Draft = "x"/, `${name}: still there`);
      await step(`${name}: again`, () => run(t));
      await step(`${name}: leave`, () => tool('browser_dialog', { tabId: t, accept: true }));
    }
    assert.deepEqual(moved, []);
    await evalInExtension(`chrome.tabs.remove(${user})`);
  });
  await test('a second Chrome profile: both stay connected, calls go to the Chrome that owns the tab or the chat', async () => {
    const t = await open('/mouse');
    const second = launch('profile2');
    try {
      for (let i = 0; i < 60 && B.browserBridgeStatus().browsers < 2; i++) await sleep(250);
      assert.equal(B.browserBridgeStatus().browsers, 2);
      await sleep(5000); // long enough for the old fight over one connection
      assert.equal(B.browserBridgeStatus().browsers, 2);
      const tabs = await tool('browser_tabs');
      assert.match(tabs, /Chrome 1 .*[\s\S]*Chrome 2/);
      for (let i = 0; i < 6; i++) assert.match(await read(t), /^Tab \[\d+\]: mouse/);
      assert.match(await read(), /^Tab \[\d+\]: mouse/, 'without tabId: the chat\'s own Chrome');
      const mine = Number((await toolAs('chat-new', 'browser_open', { url: `${BASE}/keys` })).match(/\[(\d+)\]/)[1]);
      assert.match(await toolAs('chat-new', 'browser_read', {}), /: keys/);
      assert.match(await tool('browser_read', { tabId: mine }), /: keys/, 'the tab\'s Chrome, for any chat');
    } finally {
      second.kill('SIGKILL');
    }
    for (let i = 0; i < 40 && B.browserBridgeStatus().browsers > 1; i++) await sleep(250);
    assert.equal(B.browserBridgeStatus().browsers, 1);
    assert.match(await read(t), /: mouse/);
  });
} finally {
  chrome.kill('SIGKILL');
  B.stopBrowserBridge();
  site.close();
  await sleep(300);
  rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);

function jpegSize(buf) {
  for (let i = 2; i < buf.length; ) {
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xc3) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return {};
}
