import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, EllipsisVertical } from 'lucide-react';
import { listenForRowMenu } from '../rowMenuGesture';

export interface RowMenuAction {
  label: string;
  icon: ReactNode;
  /** Runs the action. Not needed when the item opens `submenu`. */
  onSelect?: () => void;
  danger?: boolean;
  testId?: string;
  /** Draw a divider above this item. */
  separated?: boolean;
  /** Clicking the item swaps the menu to this list (with a Back item), e.g. "Move into…". */
  submenu?: { title: string; items: RowMenuAction[]; empty?: string };
}

const GAP = 4;
const EDGE = 8;
/** Where a menu opens before it is measured: at the top left, the full screen width is free for its natural width. */
const MEASURE: CSSProperties = { top: 0, left: 0 };

/** The click of the press that is going on, if one comes, reaches nothing. */
function ignoreThisClick() {
  const stop = (e: MouseEvent) => {
    if (e.detail > 0) e.stopPropagation();
  };
  window.addEventListener('click', stop, { capture: true, once: true });
  window.addEventListener('pointerdown', () => window.removeEventListener('click', stop, true), { capture: true, once: true });
}

/**
 * One vertical "More" (⋮) button standing in for a sidebar row's action buttons, so a stray click never forks or
 * deletes, and names keep the row's width. A right click or a held finger anywhere on the row opens the same menu at that
 * point. The menu is portalled to `body` with fixed positioning: the sidebar's scroll area would clip it, and it has to sit
 * above the phone drawer.
 */
export function SidebarRowMenu(props: { title: string; actions: RowMenuAction[]; testId: string; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpenState] = useState(false);
  // Where the row was right-clicked or held; null = opened with the ⋮ button.
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [pos, setPos] = useState<CSSProperties>({});
  // The submenu shown instead of the main list (index into `actions`), or null.
  const [sub, setSub] = useState<number | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const onOpenChange = useRef(props.onOpenChange);
  onOpenChange.current = props.onOpenChange;
  const setOpen = (v: boolean) => {
    setOpenState(v);
    if (!v) setSub(null);
    onOpenChange.current?.(v);
  };

  useEffect(() => {
    const row = btn.current?.closest<HTMLElement>('.thread-row, .project-head');
    if (!row) return;
    return listenForRowMenu(row, (x, y) => {
      setPos(MEASURE);
      setSub(null);
      setAt({ x, y });
      setOpen(true);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      const t = e.target as Node | null;
      if (t && (menu.current?.contains(t) || btn.current?.contains(t))) return;
      setOpen(false);
      // The menu lies over other rows: the click that only closes it must not open the session under it.
      if (at && !(t instanceof Element && t.closest('button, a, input, textarea, select'))) ignoreThisClick();
    };
    // Capture phase, and stopped there: Escape closes just this menu, not the drawer under it (a window keydown listener).
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      if (!at) btn.current?.focus();
    };
    const dismiss = () => setOpen(false);
    // The list scrolling would leave the menu floating away from its row (a chat scrolling by itself would not).
    const scrolled = (e: Event) => {
      if ((e.target as Node).contains(btn.current)) setOpen(false);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', esc, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', scrolled, true);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', esc, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('scroll', scrolled, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, at]);

  // At the point: below and to the right of it, or on the other side of it where the screen ends. From the ⋮: right-aligned
  // under the button, flipped above it when the row is near the bottom. Always kept `EDGE` inside the screen. Measured at
  // `MEASURE`, where the menu has its natural width; again when a submenu opens.
  useLayoutEffect(() => {
    if (!open || !btn.current || !menu.current) return;
    const w = menu.current.offsetWidth;
    const h = menu.current.offsetHeight;
    const right = window.innerWidth - EDGE;
    const bottom = window.innerHeight - EDGE;
    if (at) {
      const fitsRight = at.x + w <= right;
      const fitsBelow = at.y + h <= bottom;
      const left = fitsRight ? at.x : at.x - w >= EDGE ? at.x - w : Math.max(EDGE, right - w);
      const top = fitsBelow ? at.y : at.y - h >= EDGE ? at.y - h : Math.max(EDGE, bottom - h);
      setPos({ top, left, transformOrigin: `${fitsBelow ? 'top' : 'bottom'} ${fitsRight ? 'left' : 'right'}` });
      return;
    }
    const r = btn.current.getBoundingClientRect();
    const left = Math.max(EDGE, Math.min(r.right - w, right - w));
    const below = r.bottom + GAP + h <= bottom;
    setPos(below ? { top: r.bottom + GAP, left } : { top: Math.max(EDGE, r.top - GAP - h), left });
  }, [open, sub, at]);

  const shown = sub !== null ? props.actions[sub]?.submenu : undefined;
  const item = (a: RowMenuAction, i: number) => (
    <Fragment key={`${i}:${a.label}`}>
      {a.separated && <div className="menu-sep" role="separator" />}
      <button
        type="button"
        role="menuitem"
        className={`menu-item ${a.danger ? 'danger' : ''}`}
        data-testid={a.testId}
        aria-haspopup={a.submenu ? 'menu' : undefined}
        onClick={() => {
          if (a.submenu) {
            // Re-measured at the top left: the list can be wider than the main menu.
            setPos(MEASURE);
            setSub(i);
            return;
          }
          setOpen(false);
          a.onSelect?.();
        }}
      >
        {a.icon}
        <span className="ellipsis grow">{a.label}</span>
        {a.submenu && <ChevronRight size={13} className="muted" />}
      </button>
    </Fragment>
  );

  return (
    <>
      <button
        ref={btn}
        className={`btn ghost icon row-more ${open ? 'on' : ''}`}
        title={props.title}
        aria-label={props.title}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={props.testId}
        onClick={(e) => {
          e.stopPropagation();
          if (!open) {
            setPos(MEASURE);
            setAt(null);
          }
          setOpen(!open);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <EllipsisVertical size={15} />
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            className={`menu sidebar-row-menu ${shown ? 'is-sub' : ''}`}
            role="menu"
            style={pos}
            data-testid="sidebar-row-menu"
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            {shown ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item sub-back"
                  data-testid="sidebar-row-menu-back"
                  onClick={() => {
                    setPos(MEASURE);
                    setSub(null);
                  }}
                >
                  <ChevronLeft size={14} />
                  <span className="ellipsis grow">{shown.title}</span>
                </button>
                <div className="menu-sep" role="separator" />
                <div className="sidebar-row-menu-list">
                  {shown.items.length ? shown.items.map(item) : <div className="sidebar-row-menu-empty muted small">{shown.empty ?? 'Nothing here.'}</div>}
                </div>
              </>
            ) : (
              props.actions.map(item)
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
