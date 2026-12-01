/** How long a finger stays on a row before its menu opens (about the same as on iOS and Android). */
const HOLD_MS = 500;
/** A finger that moves further than this is scrolling. */
const SLOP = 10;

/**
 * Right click (also ⌃-click, a two-finger click, the keyboard's menu key) or a held finger on a sidebar row: `openAt` gets
 * the point. Native listeners on the row: React events of the menu, which is portalled out of the row, would come here too.
 * Returns how to stop.
 */
export function listenForRowMenu(row: HTMLElement, openAt: (x: number, y: number) => void): () => void {
  let hold: { x: number; y: number; timer: number } | null = null;
  let finger = false;
  /** This press has opened the menu. */
  let opened = false;

  const drop = () => {
    if (hold) clearTimeout(hold.timer);
    hold = null;
  };
  const open = (x: number, y: number) => {
    drop();
    if (finger && opened) return; // Android says `contextmenu` as well
    opened = true;
    openAt(x, y);
  };

  const onPointerDown = (e: PointerEvent) => {
    drop();
    if (e.pointerType === 'touch' && !e.isPrimary) return; // a second finger: no hold
    opened = false;
    if (e.pointerType !== 'touch') return;
    finger = true;
    const { clientX: x, clientY: y } = e;
    hold = { x, y, timer: window.setTimeout(() => open(x, y), HOLD_MS) };
    // On the window: what was touched may be redrawn meanwhile, and then the row does not hear of the end.
    window.addEventListener('pointerup', onPointerEnd, true);
    window.addEventListener('pointercancel', onPointerEnd, true);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (hold && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > SLOP) drop();
  };
  const endPress = () => {
    drop();
    finger = false;
    window.removeEventListener('pointerup', onPointerEnd, true);
    window.removeEventListener('pointercancel', onPointerEnd, true);
  };
  const onPointerEnd = (e: PointerEvent) => {
    if (e.pointerType === 'touch' && e.isPrimary) endPress();
  };
  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    open(e.clientX, e.clientY);
  };
  // After a hold: the list does not scroll away under the menu (iOS), and letting go is not a tap.
  const onTouch = (e: TouchEvent) => {
    if (opened && e.cancelable) e.preventDefault();
  };
  const onDragStart = (e: DragEvent) => {
    // iOS starts dragging a row on a held finger as well: there it means the menu.
    if (!finger) return;
    e.preventDefault();
    e.stopPropagation();
  };

  row.addEventListener('pointerdown', onPointerDown, true);
  row.addEventListener('pointermove', onPointerMove);
  row.addEventListener('contextmenu', onContextMenu);
  row.addEventListener('touchmove', onTouch, { passive: false });
  row.addEventListener('touchend', onTouch, { passive: false });
  row.addEventListener('dragstart', onDragStart, true);
  return () => {
    endPress();
    row.removeEventListener('pointerdown', onPointerDown, true);
    row.removeEventListener('pointermove', onPointerMove);
    row.removeEventListener('contextmenu', onContextMenu);
    row.removeEventListener('touchmove', onTouch);
    row.removeEventListener('touchend', onTouch);
    row.removeEventListener('dragstart', onDragStart, true);
  };
}
