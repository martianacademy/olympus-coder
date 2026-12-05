import type { Terminal } from '@xterm/xterm';

/**
 * Touch scrolling for an xterm.js 6 terminal (phones, tablets).
 *
 * xterm 6 draws its own scroll area and ships VS Code's touch `Gesture` class, but never registers an element with
 * it, so a finger drag on a phone did nothing: measured 2026-12-05 in a headless phone, the scrollbar slider and the
 * shown lines stayed put while Files, Git, Tasks, Info, MCP and the editor all scrolled. Here a one-finger vertical
 * drag scrolls the output line by line and keeps a little momentum after a flick. A tap is left alone (it still
 * focuses the terminal and opens the keyboard). Full-screen programs (the alternate screen has no scrollback: less,
 * vim, htop) get arrow keys instead, as xterm does for the mouse wheel there.
 */

/** Movement (px) before a touch counts as a drag rather than a tap. */
export const TAP_SLOP = 8;
/** Momentum after a flick: speed kept from one frame to the next. */
export const FRICTION = 0.94;

/** Pixels dragged → whole lines, carrying the fraction to the next move. Positive = towards newer output. */
export function dragToLines(px: number, rowPx: number, carry: number): { lines: number; carry: number } {
  if (!(rowPx > 0) || !Number.isFinite(px)) return { lines: 0, carry: 0 };
  const total = carry + px / rowPx;
  const lines = total < 0 ? Math.ceil(total) : Math.floor(total);
  return { lines, carry: total - lines };
}

/** The frames a flick keeps going: px per frame for each frame until it is under half a pixel (capped). */
export function momentumSteps(pxPerFrame: number, friction = FRICTION, max = 240): number[] {
  const out: number[] = [];
  for (let v = pxPerFrame; Math.abs(v) >= 0.5 && out.length < max; v *= friction) out.push(v);
  return out;
}

/** Wires touch scrolling onto the element that holds the terminal. Returns the cleanup. */
export function attachTouchScroll(el: HTMLElement, term: Terminal): () => void {
  let startX = 0;
  let startY = 0;
  let lastY = 0;
  let lastT = 0;
  let speed = 0; // px per ms, finger up = positive
  let carry = 0;
  let mode: 'idle' | 'pending' | 'drag' | 'ignore' = 'idle';
  let frame = 0;

  const rowPx = () => {
    const screen = el.querySelector<HTMLElement>('.xterm-screen');
    return screen && term.rows ? screen.clientHeight / term.rows : 0;
  };
  const scrollBy = (px: number) => {
    const r = dragToLines(px, rowPx(), carry);
    carry = r.carry;
    if (!r.lines) return;
    if (term.buffer.active.type === 'alternate') {
      // No scrollback on the full-screen buffer: arrows, like xterm's own wheel handling (none while the program
      // tracks the mouse itself).
      if (term.modes.mouseTrackingMode !== 'none') return;
      const app = term.modes.applicationCursorKeysMode;
      const key = r.lines > 0 ? (app ? '\x1bOB' : '\x1b[B') : app ? '\x1bOA' : '\x1b[A';
      term.input(key.repeat(Math.min(Math.abs(r.lines), 20)), true);
    } else term.scrollLines(r.lines);
  };
  const stopMomentum = () => {
    cancelAnimationFrame(frame);
    frame = 0;
  };

  const onStart = (e: TouchEvent) => {
    stopMomentum();
    if (e.touches.length !== 1) {
      mode = 'ignore';
      return;
    }
    const t = e.touches[0];
    startX = t.clientX;
    startY = lastY = t.clientY;
    lastT = e.timeStamp;
    speed = 0;
    carry = 0;
    mode = 'pending';
  };
  const onMove = (e: TouchEvent) => {
    if (mode === 'idle' || mode === 'ignore') return;
    if (e.touches.length !== 1) {
      mode = 'ignore';
      return;
    }
    const t = e.touches[0];
    if (mode === 'pending') {
      const dx = Math.abs(t.clientX - startX);
      const dy = Math.abs(t.clientY - startY);
      if (dx < TAP_SLOP && dy < TAP_SLOP) return; // still a tap
      if (dx > dy) {
        mode = 'ignore'; // a sideways swipe is not ours
        return;
      }
      mode = 'drag';
    }
    e.preventDefault(); // the sheet and the page must not move along with it
    const dy = lastY - t.clientY;
    const dt = Math.max(1, e.timeStamp - lastT);
    speed = speed * 0.2 + (dy / dt) * 0.8;
    lastY = t.clientY;
    lastT = e.timeStamp;
    scrollBy(dy);
  };
  const onEnd = (e: TouchEvent) => {
    const wasDrag = mode === 'drag';
    mode = 'idle';
    // A finger that stopped before lifting keeps no speed.
    if (!wasDrag || e.timeStamp - lastT > 90) return;
    const steps = momentumSteps(speed * 16);
    let i = 0;
    const step = () => {
      if (i >= steps.length) return void (frame = 0);
      scrollBy(steps[i++]);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  };

  el.addEventListener('touchstart', onStart, { passive: true });
  el.addEventListener('touchmove', onMove, { passive: false });
  el.addEventListener('touchend', onEnd);
  el.addEventListener('touchcancel', onEnd);
  return () => {
    stopMomentum();
    el.removeEventListener('touchstart', onStart);
    el.removeEventListener('touchmove', onMove);
    el.removeEventListener('touchend', onEnd);
    el.removeEventListener('touchcancel', onEnd);
  };
}
