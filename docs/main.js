/* Olympus Coder site: downloads, install tabs, agent grid, GitHub stars, small motion. */
(() => {
  // Bump on every release (the only place the site names a version).
  const VERSION = '0.3.13';
  const REL = 'https://github.com/martianacademy/olympus-coder/releases/latest/download/';
  const REPO = 'https://github.com/martianacademy/olympus-coder';
  const FILES = {
    macArm: `Olympus.Coder-${VERSION}-arm64.dmg`,
    macIntel: `Olympus.Coder-${VERSION}.dmg`,
    win: `Olympus.Coder.Setup.${VERSION}.exe`,
    deb: `olympus-coder_${VERSION}_amd64.deb`,
    appImage: `Olympus.Coder-${VERSION}.AppImage`,
  };
  const link = (href, text) => `<a href="${href}">${text}</a>`;

  // Webp fallback for the CSS background crop
  const probe = new Image();
  probe.onerror = () => document.documentElement.classList.add('no-webp');
  probe.src = 'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';

  // Main download button follows the visitor's OS (macOS is the default)
  const ua = navigator.userAgent;
  const isWin = /Windows/i.test(ua);
  const isLinux = /Linux/i.test(ua) && !/Android/i.test(ua);
  const dl = document.querySelector('[data-download]');
  if (dl) {
    const label = dl.querySelector('[data-download-label]');
    if (isWin) {
      dl.href = 'https://apps.microsoft.com/detail/9PJ33719DWDF';
      dl.target = '_blank'; dl.rel = 'noopener noreferrer';
      label.textContent = 'Get it for Windows';
      dl.querySelector('[data-os-icon]').innerHTML = '<path fill="currentColor" d="M3 5.1 10.4 4v7.1H3V5.1Zm0 13.8 7.4 1.1v-7H3v5.9Zm8.3 1.2L21 21.5V13h-9.7v7.1ZM11.3 3.9V11H21V2.5l-9.7 1.4Z"/>';
    } else if (isLinux) {
      dl.href = REL + FILES.deb;
      label.textContent = 'Download for Linux';
      dl.querySelector('[data-os-icon]').remove();
    } else {
      dl.href = REL + FILES.macArm;
    }
  }

  // Install tabs
  const INSTALL = {
    brew: {
      code: 'brew trust martianacademy/tap\nbrew install --cask martianacademy/tap/olympus-coder',
      note: `Homebrew, Apple Silicon. Prefer a file? ${link(REL + FILES.macArm, 'Apple Silicon .dmg')} · ${link(REL + FILES.macIntel, 'Intel .dmg')}`,
    },
    store: {
      code: 'winget install 9PJ33719DWDF --source msstore',
      note: `Windows 10 and 11, from the ${link('https://apps.microsoft.com/detail/9PJ33719DWDF', 'Microsoft Store')}. Updates itself. Or get the ${link(REL + FILES.win, 'installer (.exe)')}.`,
    },
    linux: {
      code: `curl -LO ${REL}${FILES.deb}\nsudo apt install ./${FILES.deb}`,
      note: `Debian and Ubuntu, x64. Other distros: ${link(REL + FILES.appImage, 'AppImage')} (needs libfuse2).`,
    },
    server: {
      code: 'curl -fsSL https://raw.githubusercontent.com/martianacademy/olympus-coder/main/scripts/install-server.sh | sh\nolympus-server serve --relay --project .',
      note: `Headless, for a Linux server or a remote Mac. Open it from your phone or any browser. ${link(REPO + '#readme', 'Read the guide')}.`,
    },
  };
  const pre = document.getElementById('install-code');
  const note = document.getElementById('install-note');
  const copy = document.getElementById('copy');
  const tabs = [...document.querySelectorAll('[data-install]')];
  const select = (key) => {
    const item = INSTALL[key];
    if (!item) return;
    pre.textContent = item.code;
    note.innerHTML = item.note;
    tabs.forEach((t) => t.setAttribute('aria-selected', String(t.dataset.install === key)));
    copy.textContent = 'Copy';
  };
  tabs.forEach((t) => t.addEventListener('click', () => select(t.dataset.install)));
  tabs.forEach((t, i) => t.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    next.focus(); next.click();
  }));
  select(isWin ? 'store' : isLinux ? 'linux' : 'brew');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent || '');
      copy.textContent = 'Copied';
      setTimeout(() => { copy.textContent = 'Copy'; }, 1600);
    } catch {
      copy.textContent = 'Select to copy';
    }
  });

  // GitHub stars (cached 10 min)
  const showStars = (n) => document.querySelectorAll('[data-gh-stars]').forEach((el) => {
    el.textContent = n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
    el.hidden = false;
  });
  (async () => {
    const KEY = 'oc-gh-stars-v2';
    try {
      const c = JSON.parse(sessionStorage.getItem(KEY) || 'null');
      if (c && Date.now() - c.ts < 600000) return showStars(c.n);
    } catch {}
    try {
      const r = await fetch('https://api.github.com/repos/martianacademy/olympus-coder');
      if (!r.ok) return;
      const n = (await r.json()).stargazers_count;
      if (typeof n !== 'number') return;
      showStars(n);
      sessionStorage.setItem(KEY, JSON.stringify({ n, ts: Date.now() }));
    } catch {}
  })();

  // Nav hairline once scrolled
  const nav = document.querySelector('.nav');
  const onScroll = () => nav.classList.toggle('scrolled', window.scrollY > 8);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  // Phone thickness: stacked titanium layers between the back and the screen
  document.querySelectorAll('.ip-layers').forEach((box) => {
    const th = 22;
    let html = '';
    for (let z = -th / 2; z < th / 2; z += 1.5) html += `<i style="--z:${z}px"></i>`;
    box.innerHTML = html;
  });

  // Reveal on scroll, plus the agent switch in the memory demo
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Scroll-driven 3D: the laptop lid (--p on #mac-stage) and tilt-in UI ([data-tilt] → --t).
  // Values ease toward their scroll target each frame, so motion stays smooth on wheel steps.
  if (!reduce) {
    const clamp = (v) => Math.min(1, Math.max(0, v));
    const smooth = (v) => v * v * (3 - 2 * v);
    const stage = document.getElementById('mac-stage');
    const tilts = [...document.querySelectorAll('[data-tilt]')];
    const state = new Map();
    const target = (el) => {
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      if (el === stage) {
        if (!r.height) return 1;
        // Two beats: the closed laptop scrolls into frame and pins (logo up), then the lid
        // opens over the next ~0.85 screens of pinned scrolling, then a short hold.
        const pinned = -r.top / vh;
        return smooth(clamp((pinned - 0.22) / 0.85));
      }
      return smooth(clamp((vh - r.top) / (vh * 0.65)));
    };
    const els = [stage, ...tilts].filter(Boolean);
    els.forEach((el) => {
      const v = target(el);
      state.set(el, v);
      el.style.setProperty(el === stage ? '--p' : '--t', v.toFixed(4));
    });
    let raf = 0;
    const tick = () => {
      raf = 0;
      let moving = false;
      els.forEach((el) => {
        const goal = target(el);
        let v = state.get(el);
        v += (goal - v) * 0.16;
        if (Math.abs(goal - v) < 0.0005) v = goal; else moving = true;
        state.set(el, v);
        el.style.setProperty(el === stage ? '--p' : '--t', v.toFixed(4));
      });
      if (moving) raf = requestAnimationFrame(tick);
    };
    const kick = () => { if (!raf) raf = requestAnimationFrame(tick); };
    window.addEventListener('scroll', kick, { passive: true });
    window.addEventListener('resize', kick);
  }
  const chip = document.querySelector('[data-cycle]');
  const switchChip = () => {
    if (!chip || chip.dataset.done) return;
    chip.dataset.done = '1';
    setTimeout(() => {
      chip.querySelector('img').src = 'logos/claudecode.svg';
      chip.querySelector('span').textContent = 'Claude Code';
    }, reduce ? 0 : 1400);
  };
  const items = [...document.querySelectorAll('.reveal')];
  if (!('IntersectionObserver' in window) || reduce) {
    items.forEach((el) => el.classList.add('in'));
    switchChip();
    return;
  }
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      e.target.classList.add('in');
      if (e.target.contains(chip)) switchChip();
      io.unobserve(e.target);
    });
  }, { threshold: 0.15, rootMargin: '0px 0px -40px 0px' });
  items.forEach((el) => io.observe(el));
})();
