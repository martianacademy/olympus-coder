# Chrome Web Store listing — Olympus Coder Browser

This is the copy-paste source for the Developer Dashboard. It is not part of the extension zip.

## Item
- **Name:** Olympus Coder Browser
- **Summary (≤132):** Lets your Olympus Coder AI agents see and use your Chrome, with a live cursor and a Stop button. Talks only to the app on your PC.
- **Category:** Developer Tools
- **Language:** English
- **Homepage:** https://olympuscoder.com
- **Support:** https://github.com/martianacademy/olympus-coder/issues (email: support@olympuscoder.com)
- **Privacy policy URL:** https://github.com/martianacademy/olympus-coder/blob/main/PRIVACY.md (section 4)

## Description
Olympus Coder Browser connects your Chrome to Olympus Coder, the free, open-source desktop app for AI coding agents (Claude Code, Codex, Antigravity, OpenCode, Ollama and more). With it, your agent can test the web app it just built, reproduce a bug, read docs, or fill a form, in your real Chrome with your own logins, while you watch.

What your agent can do:
• Open pages and read their text, links and buttons, also inside frames, web components and PDFs
• Take screenshots of the view, the whole page or one element
• See console errors and failed network requests
• Click, double and right click, drag and drop, type, press keys and shortcuts, fill date and slider fields, choose options, scroll, go back or forward, reload
• Attach files you approve, and hand you steps such as a sign-in

You stay in control:
• Agent tabs are grouped as "Olympus Coder", and the agent works in the background while you use other tabs
• An orange border, a moving cursor and a status pill show every step
• Stop on the page, or Alt+Shift+S, halts the agent at once
• The toolbar dot shows the state: green while an agent works, yellow when connected, red when the app isn't running

Private by design:
• Connects only to the Olympus Coder app on your own computer (127.0.0.1). No accounts, no analytics, no remote code
• Never reads what you type into password, payment-card or one-time-code fields, and never types into password or card fields
• Page text is marked as untrusted, and agents are told not to follow instructions written on a page
• Every file upload needs your approval in the app. So does OK in a confirm, prompt or "Leave page?" box, except on pages on your own computer (localhost). An approval is void if the page changes meanwhile
• Choose the sites agents may use: all, ask for each new one, or block
• Agents do not type passwords or card numbers and do not solve CAPTCHAs; they hand such steps to you

Requires the free Olympus Coder app (0.3.11 or newer for everything above; older versions can read, click and type): https://olympuscoder.com

Questions or problems: support@olympuscoder.com

## Single purpose
Let the AI coding agents in the user's local Olympus Coder app see and operate the user's Chrome tabs on request, with visible feedback and a Stop control.

## Permission justifications
- **tabs:** list the open tabs (title and URL) when the agent asks which pages are open, open, navigate or close the tab it works in, and keep the user's own tab in front.
- **tabGroups:** keep every tab the agent opens in one "Olympus Coder" group, so the user sees and closes them easily.
- **scripting:** read the page's text and interactive elements (also in frames and web components), fill fields, put files the user approved into a file field, and show the in-page border, cursor and Stop pill in the tab the agent works in.
- **debugger:** send real mouse and keyboard input (needed for React, canvas and shadow-DOM apps), collect that tab's console errors and failed requests, notice downloads and file pickers the agent's click started, and answer JavaScript dialogs so the page doesn't freeze. It attaches only to tabs the agent uses and detaches from them after 25 s without agent activity.
- **storage:** remember the local port of the Olympus Coder app, a random ID for this Chrome profile, and which tab each chat works in.
- **alarms:** reconnect to the app every 30 s after it is restarted.
- **Host permission `<all_urls>`:** the user decides which site the agent works on, so it can be any site. `<all_urls>` is also what `chrome.tabs.captureVisibleTab` requires for screenshots. Pages are read only when the agent calls a tool.
- **Remote code:** No. All code ships in the package.

## Data usage (dashboard checkboxes)
- **Collected:** "Website content" (page text, screenshots, PDFs the tab shows), "Web history" (URLs and titles of open tabs) and "User activity" (failed network requests and console messages of the tab the agent works in). It is read only when the user's agent calls a tool, and it is sent only to the Olympus Coder app on the same computer.
- **Not collected:** personally identifiable info, health, financial or payment info (card fields are excluded), authentication info (password fields are excluded), personal communications, location.
- **Certify:**
  - data is not sold to third parties;
  - it is not used or transferred for purposes unrelated to the single purpose;
  - it is not used for creditworthiness or lending.

## Assets (ready, in `store-assets/`)
- **Store icon 128×128:** `icons/icon-128.png`, a dark rounded tile with 96 px artwork and 16 px transparent padding that reads on light and dark backgrounds.
- **Screenshots, 1280×800:**
  - `screenshot-1-working.png`: the agent working on a page, with the edge glow, cursor and status card.
  - `screenshot-2-control.png`: Stop, dialogs, toolbar dot and tab group.
  - `screenshot-3-private.png`: privacy points and the Settings card with "Install from Chrome Web Store", site access and the blocked list (re-shot 2026-12-05 from the 0.3.13+ app).
- **Small promo tile 440×280:** `promo-tile-440x280.png`.

## Before publishing
1. Release the app the update needs first (Store installs update by themselves, so the new extension must also work with the app before it; check both mixes).
2. `npm run package:chrome-ext` from the released tag, then upload `dist/olympus-chrome-extension-<version>.zip`.
3. Paste the description and the changed permission justifications from this file; replace screenshots whose text is out of date.
4. The item is public: https://chromewebstore.google.com/detail/pnnfodplajfpoicpheoalahclkfoopnl
