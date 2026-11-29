// A Chromium test app for tests/computerUse.e2e.mjs. Invisible, never in front.
const { app, BrowserWindow, Menu } = require('electron');
// --regular: a normal app that `open -j` starts hidden, so Chromium takes its page for hidden.
const regular = process.argv.includes('--regular');
if (!regular) app.setActivationPolicy?.('accessory');
app.setName('Oly Electron');
const page = `<title>Oly Electron</title><h1>Orders</h1><button onclick="c.textContent='Clicked '+(window.n=(window.n||0)+1)">Add one</button> <p id=c>Clicked 0</p>
<input aria-label="Your name" oninput="h.textContent='Hello '+this.value" onkeydown="if(event.key==='Enter')h.textContent='Sent '+this.value"><p id=h></p>
<textarea aria-label="Notes" oninput="t.textContent='Length '+this.value.length"></textarea><p id=t></p>
<input type=password aria-label=Secret value=hunter2><label><input type=checkbox onchange="k.textContent='Agree '+this.checked"> Agree</label><p id=k></p>
<select aria-label=Fruit onchange="f.textContent='Fruit '+this.value"><option>Apple<option>Banana<option>Cherry</select><p id=f>Fruit Apple</p>
<div onclick="d.textContent='Box clicked'" style="cursor:pointer"><span>Plain box</span></div><p id=d></p>
<div contenteditable role=textbox aria-label="Rich" oninput="r.textContent='Rich '+this.textContent.length"></div><p id=r></p>
<ul>${Array.from({ length: 30 }, (_, i) => `<li><a href="#${i}">Row ${i}</a></li>`).join('')}</ul>`;
app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  const w = new BrowserWindow({ width: 500, height: 420, x: 30, y: 30, show: false, opacity: 0, skipTaskbar: !regular, title: 'Oly Electron' });
  w.setIgnoreMouseEvents(true);
  w.setHiddenInMissionControl?.(true);
  w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
  w.once('ready-to-show', () => w.showInactive());
  // --hidden: what Chromium also does with a window on another Space: its page counts as hidden and stops drawing.
  if (process.argv.includes('--hidden')) setTimeout(() => w.hide(), 1200);
});
