# Olympus Coder Browser (Chrome extension)

Lets the coding agents you run in **Olympus Coder** (Claude Code, Codex, Antigravity, OpenCode, Ollama and others) see and use your real Chrome, with your own logins, while you watch.

## What agents can do
Through nine tools (`browser_tabs`, `browser_open`, `browser_read`, `browser_act`, `browser_mouse`, `browser_dialog`, `browser_upload`, `browser_handoff`, `browser_close`) an agent can:
- open pages
- read a page's text and what it can act on: links, buttons, fields with their current values, option rows (up to 150, the ones nearest the visible part first). Frames, shadow DOM and PDFs included
- take a screenshot of the visible part, the whole page or one element; its pixels are the x,y of a click
- see console errors and failed network requests
- click or hover by ref, visible text, selector or position; double, triple, right and middle click; hold Shift, Cmd, Ctrl or Alt; drag and drop, draw, turn the wheel
- type, add to a field, press keys and shortcuts (`Meta+A`, `Shift+Enter`, `Tab*3`, or hold a key)
- fill date, time, colour and slider fields, choose options, scroll the page or one pane, wait, go back, forward or reload
- read and answer a page's dialogs, attach files, see where a download went (with your approval where it says so below)
- hand a step to you: a sign-in, a CAPTCHA, a payment

## What you see
- Agent tabs are grouped as **Olympus Coder**. A tab that an agent's click opens joins the group too, and the agent is told its id.
- The agent works in background tabs, and the tab in front is always your choice: it never switches tabs, also when you look at one of its tabs, and a tab its click opens stays in the background. Click its tab to watch. A tab you already had open joins the group once the agent acts in it.
- Each chat keeps to its own tab. Switching tabs, or pressing Cmd+T in an agent tab, doesn't change where the agent works.
- While an agent works, the page shows an orange border, a moving cursor and a status pill.
- **Stop** on the pill, or **Alt+Shift+S**, halts the agent at once. For 15 seconds after a Stop, every request is refused, so the agent has to ask you first.
- The toolbar icon has a status dot: green while an agent is using Chrome, yellow when connected and idle, red when Olympus Coder isn't running. Clicking the icon does nothing.

## Safety
- The extension connects only to the app on this computer (`ws://127.0.0.1:47819`), and the app accepts only this extension's ID. It needs no token and makes no other network requests.
- Text is typed into one field in one step. If the page moves focus or changes the text, the agent is told to check; if focus lands on a password or card field, nothing is typed.
- The agent never gets values typed into password, payment-card or one-time-code fields. It can't type into password or card fields, and it can't open `chrome://` or `file://` URLs or close pinned tabs.
- Dialogs: an `alert` is acknowledged, and the agent is told what it said. For `confirm`, `prompt` and "Leave page?" the agent reads the box and may answer Cancel; **OK needs your approval** in the chat, except on your own computer (localhost). Unanswered boxes are cancelled after five minutes. When the agent itself leaves a page (opens another address there, reloads, goes back, closes the tab), the page is asked first and Chrome opens no "Leave page?" box, because that box puts the tab in front of you; a box a page's own script sets off still comes from Chrome, and you get your tab back.
- Every file upload needs your approval in the chat, with the real path and the site that gets it (a frame of another site is named). An approval is only for what you were shown: if the page, the file, the file picker or the dialog changed meanwhile, nothing is sent or answered. A card you don't answer at once stays open for ten minutes; the agent asks again for your answer.
- The agent can't paste what you copied, only what it copied itself.
- Site rules (Settings → Connectors): all sites, or ask for each new site; blocked sites can't be opened, read or clicked, also not in a frame of another page (frames of blocked sites are left out of reads and painted over in screenshots), and their tabs' titles and addresses stay hidden. Frames of sites that are not blocked count as part of the page.
- Page text reaches the agent marked as untrusted, so instructions written on a web page are not followed.

## Install (unpacked)
The easy way: in Olympus Coder, Settings → Connectors → **Olympus Chrome Extension** → *Install from Chrome Web Store*, then *Add to Chrome*. From a folder (development, or a newer version than the Store has):

1. Same card → *Install from a folder instead* → *Open in Chrome* / *Show folder*. Or open `chrome://extensions` yourself.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick this folder.
4. Keep Olympus Coder running; the extension connects by itself.

## Chrome Web Store build
`npm run package:chrome-ext` writes `dist/olympus-chrome-extension-<version>.zip` with `"key"` removed, because the Store rejects it. The Store assigns its own extension ID. Add that ID to `ALLOWED_EXTENSION_IDS` in `src/main/browserBridge.ts` and ship an app release **before** the listing goes public; otherwise Store installs can't connect. The listing text and permission justifications are in `STORE_LISTING.md`.
