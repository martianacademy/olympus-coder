import { StatusCounts, StatusDot } from './StatusDot';
import { lazy, Suspense, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Clock, Copy, CornerDownRight, CornerLeftUp, Folder, FolderOpen, FolderSearch, GitBranch, History, Pencil, Plus, Settings2, Split, Trash2, X } from 'lucide-react';
import { isRemoteBrowser } from '../responsive';
import type { AgentDef, Project, ThreadMeta } from '@shared/types';
import { AgentLogo } from '../logos';
import { createFoldPruner, isProjectFolded, isThreadFolded, revealFreshThreadOnce, setProjectOpen, setThreadOpen, useSidebarFolds, type SidebarFolds } from '../sidebarState';
import { SidebarRowMenu, type RowMenuAction } from './SidebarRowMenu';
import { moveError, parentForDrop, shownParent, type DropPlace } from '@shared/threadTree';
import { copyText } from '../clipboard';
import '../worktree.css';

const ProjectDashboard = lazy(() => import('./ProjectSettings').then((m) => ({ default: m.ProjectDashboard })));

interface Props {
  projects: Project[];
  threads: Record<string, ThreadMeta[]>;
  activeId?: string;
  agentDefs: Record<string, AgentDef>;
  onOpen: (id: string) => void;
  onNew: (projectId: string) => void;
  onFork: (t: ThreadMeta) => void;
  onRename: (t: ThreadMeta, title: string) => void;
  onDelete: (t: ThreadMeta) => void;
  /** Move a session inside its project: under `parentId`, or to the top level (a main session) with `null`. */
  onMove?: (t: ThreadMeta, parentId: string | null) => void;
  onRemoveProject: (p: Project) => void;
  /** Open "Import from agent…" for this project. */
  onImport?: (p: Project) => void;
  onReveal: (p: Project) => void;
  /** The project's folder is missing (renamed or moved): pick where it is now. */
  onLocate?: (p: Project) => void;
  /** Drag a project up or down: the new order of project ids. */
  onReorder?: (ids: string[]) => void;
  /** The sidebar is the narrow slide-over drawer: each row's buttons fold into one "More" menu so names keep the width. */
  compact?: boolean;
}

/** Projects, each with its chats; sub-sessions (forks) sit under the chat they came from. */
export function Sidebar(props: Props) {
  // Folded projects and parent sessions persist (sidebarState.ts): the sidebar unmounts while the app is locked.
  const folds = useSidebarFolds();
  const { projects, threads, activeId } = props;
  // One pruner per mount: it drops folds of sessions it saw deleted, never of sessions a partial list lacks.
  const [pruneFolds] = useState(createFoldPruner);
  useEffect(() => pruneFolds(projects.map((p) => p.id), threads), [pruneFolds, projects, threads]);
  useEffect(() => revealFreshThreadOnce(activeId, projects.map((p) => p.id), threads), [activeId, projects, threads]);
  // Drag and drop to reorder projects: where the dragged one would land (before or after which project).
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  // The project whose dashboard is open.
  const [dash, setDash] = useState<Project | null>(null);
  // The project whose ⋮ menu is open: its actions stay shown after the pointer leaves the row.
  const [projectMenu, setProjectMenu] = useState<string | null>(null);
  // Dragging a session onto another one (inside = its sub-session, before/after = its sibling) or onto its project's
  // header (a main session). Only inside the session's own project.
  const [sDrag, setSDrag] = useState<ThreadMeta | null>(null);
  const [sDrop, setSDrop] = useState<SessionDrop | null>(null);
  const endSessionDrag = () => {
    setSDrag(null);
    setSDrop(null);
  };
  const dnd: SessionDnd | undefined = props.onMove ? { drag: sDrag, drop: sDrop, setDrag: setSDrag, setDrop: setSDrop, end: endSessionDrag } : undefined;
  const finishDrop = () => {
    if (dragId && drop && drop.id !== dragId && props.onReorder) {
      const ids = props.projects.map((p) => p.id).filter((id) => id !== dragId);
      const at = ids.indexOf(drop.id) + (drop.after ? 1 : 0);
      ids.splice(at, 0, dragId);
      props.onReorder(ids);
    }
    setDragId(null);
    setDrop(null);
  };
  if (!props.projects.length) return <p className="muted small" style={{ padding: '4px 8px' }}>No projects yet. Add a folder with + above.</p>;
  return (
    <>
      {props.projects.map((p) => {
        const open = !isProjectFolded(folds, p.id);
        const list = props.threads[p.id] ?? [];
        const ids = new Set(list.map((t) => t.id));
        // A fork whose parent was deleted shows at the top level.
        const roots = list.filter((t) => !t.parentId || !ids.has(t.parentId));
        return (
          <div
            data-testid="sidebar-project"
            data-project-id={p.id}
            data-open={open}
            className={`project ${dragId === p.id ? 'dragging' : ''} ${drop?.id === p.id && dragId !== p.id ? (drop.after ? 'drop-after' : 'drop-before') : ''}`}
            key={p.id}
            onDragOver={(e) => {
              if (!dragId) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              // Over the top half of the project's header: before it; anywhere lower (its chats too): after it.
              const head = e.currentTarget.querySelector('.project-head')!.getBoundingClientRect();
              const after = e.clientY > head.top + head.height / 2;
              if (drop?.id !== p.id || drop.after !== after) setDrop({ id: p.id, after });
            }}
            onDrop={(e) => {
              e.preventDefault();
              finishDrop();
            }}
          >
            <div
              className={`project-head ${projectMenu === p.id ? 'menu-open' : ''}`}
              data-testid="sidebar-project-toggle"
              aria-expanded={open}
              onClick={() => setProjectOpen(p.id, !open)}
              title={`${p.missing ? 'Folder not found: ' : ''}${p.path}\nDrag to reorder`}
              draggable={Boolean(props.onReorder)}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', p.id);
                setDragId(p.id);
              }}
              onDragEnd={() => {
                setDragId(null);
                setDrop(null);
              }}
              data-session-drop={sDrop?.kind === 'project' && sDrop.projectId === p.id ? 'top' : undefined}
              onDragOver={(e) => {
                // A sub-session dragged onto its project's header becomes a main session.
                if (!sDrag || !props.onMove || sDrag.projectId !== p.id || !shownParent(list, sDrag)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (sDrop?.kind !== 'project' || sDrop.projectId !== p.id) setSDrop({ kind: 'project', projectId: p.id });
              }}
              onDragLeave={(e) => {
                if (sDrop?.kind === 'project' && !e.currentTarget.contains(e.relatedTarget as Node | null)) setSDrop(null);
              }}
              onDrop={(e) => {
                if (!sDrag || sDrop?.kind !== 'project' || sDrop.projectId !== p.id) return;
                e.preventDefault();
                e.stopPropagation();
                const moved = sDrag;
                endSessionDrag();
                props.onMove!(moved, null);
              }}
            >
              {open ? <ChevronDown size={14} className="muted" /> : <ChevronRight size={14} className="muted" />}
              {open ? <FolderOpen size={15} className="muted" /> : <Folder size={15} className="muted" />}
              {/* Name + counts take the free width; on hover the actions float over its right end (sidebar.css), so the
                  row never gets wider than the list and nothing re-lays out. */}
              <span className="project-label">
                <span className="ellipsis project-name" style={{ fontWeight: 550 }}>
                  {p.name}
                </span>
                <StatusCounts threadIds={list.map((t) => t.id)} />
              </span>
              {/* "+" (new chat) stays one click away; everything else, incl. "Remove from list", sits behind one ⋮ so a
                  stray click on a hover row never removes the project. The drawer keeps names wide: only the ⋮. */}
              <span className="project-actions">
                {!props.compact && (
                  <button
                    className="btn ghost icon"
                    title="New chat in this project"
                    aria-label="New chat in this project"
                    data-testid="sidebar-project-new"
                    onClick={(e) => (e.stopPropagation(), props.onNew(p.id))}
                  >
                    <Plus size={14} />
                  </button>
                )}
                <SidebarRowMenu
                  title="Project actions"
                  testId="sidebar-project-more"
                  onOpenChange={(o) => setProjectMenu(o ? p.id : null)}
                  actions={[
                    ...(p.missing && props.onLocate ? [{ label: 'Locate folder…', icon: <FolderSearch size={14} />, onSelect: () => props.onLocate!(p) }] : []),
                    ...(props.compact ? [{ label: 'New chat in this project', icon: <Plus size={14} />, onSelect: () => props.onNew(p.id) }] : []),
                    { label: 'Project dashboard', icon: <Settings2 size={14} />, onSelect: () => setDash(p), testId: 'sidebar-project-dashboard' },
                    ...(props.onImport ? [{ label: 'Import from agent…', icon: <History size={14} />, onSelect: () => props.onImport!(p), testId: 'sidebar-project-import' }] : []),
                    ...(!p.missing && !isRemoteBrowser()
                      ? [{ label: 'Open folder', icon: <FolderOpen size={14} />, onSelect: () => props.onReveal(p), separated: true, testId: 'sidebar-project-reveal' }]
                      : []),
                    { label: 'Copy folder path', icon: <Copy size={13} />, onSelect: () => void copyText(p.path), separated: !!p.missing || isRemoteBrowser(), testId: 'sidebar-project-copy-path' },
                    { label: 'Remove from list', icon: <X size={14} />, onSelect: () => props.onRemoveProject(p), danger: true, separated: true, testId: 'sidebar-project-remove' },
                  ]}
                />
              </span>
            </div>
            {p.missing && props.onLocate && (
              <div className="thread-row muted small" data-testid="project-missing" title={p.path}>
                <span className="grow ellipsis">Folder not found</span>
                <button className="btn ghost small" data-testid="project-locate" onClick={() => props.onLocate!(p)}>
                  <FolderSearch size={13} /> Locate…
                </button>
              </div>
            )}
            {open && roots.map((t) => <ThreadNode key={t.id} t={t} all={list} folds={folds} dnd={dnd} {...props} />)}
            {open && !list.length && <div className="thread-row muted small">No chats</div>}
          </div>
        );
      })}
      {dash && (
        <Suspense fallback={null}>
          <ProjectDashboard
            key={dash.id}
            project={dash}
            agentDefs={props.agentDefs}
            threadIds={(props.threads[dash.id] ?? []).map((t) => t.id)}
            onOpenThread={props.onOpen}
            onClose={() => setDash(null)}
          />
        </Suspense>
      )}
    </>
  );
}

type SessionDrop = { kind: 'session'; id: string; place: DropPlace } | { kind: 'project'; projectId: string };
interface SessionDnd {
  drag: ThreadMeta | null;
  drop: SessionDrop | null;
  setDrag: (t: ThreadMeta | null) => void;
  setDrop: (d: SessionDrop | null) => void;
  end: () => void;
}

/** Top quarter of a row = before it, bottom quarter = after it (both: its sibling), the middle = inside (its sub-session). */
function dropPlace(e: { clientY: number; currentTarget: Element }): DropPlace {
  const r = e.currentTarget.getBoundingClientRect();
  const y = (e.clientY - r.top) / Math.max(1, r.height);
  return y < 0.25 ? 'before' : y > 0.75 ? 'after' : 'inside';
}

/** A project's sessions in sidebar order (each one followed by its sub-sessions), with their depth. */
function treeOrder(list: ThreadMeta[]): { t: ThreadMeta; depth: number }[] {
  const out: { t: ThreadMeta; depth: number }[] = [];
  const kids = new Map<string | undefined, ThreadMeta[]>();
  for (const t of list) {
    const p = shownParent(list, t);
    kids.set(p, [...(kids.get(p) ?? []), t]);
  }
  const seen = new Set<string>();
  const walk = (p: string | undefined, depth: number) => {
    for (const t of kids.get(p) ?? []) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      out.push({ t, depth });
      walk(t.id, depth + 1);
    }
  };
  walk(undefined, 0);
  return out;
}

function ThreadNode(
  props: Props & { t: ThreadMeta; all: ThreadMeta[]; folds: SidebarFolds; dnd?: SessionDnd },
) {
  const { t, all, dnd } = props;
  const [editing, setEditing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [title, setTitle] = useState(t.title);
  const children = all.filter((c) => c.parentId === t.id);
  const open = !isThreadFolded(props.folds, t.projectId, t.id);
  const d = props.agentDefs[t.agentId];
  const commit = () => {
    setEditing(false);
    const v = title.trim();
    if (v && v !== t.title) props.onRename(t, v);
    else setTitle(t.title);
  };
  const parent = shownParent(all, t);
  // Where dropping the dragged session on this row would put it, or null when that is not a real move.
  const dropTarget = (place: DropPlace): string | null | false => {
    const d = dnd?.drag;
    if (!d || d.projectId !== t.projectId) return false;
    const to = parentForDrop(all, t, place);
    if (moveError(all, d.id, to) || to === shownParent(all, d)) return false;
    return to ?? null;
  };
  const dropHere = dnd?.drop?.kind === 'session' && dnd.drop.id === t.id ? dnd.drop.place : undefined;
  const actions: RowMenuAction[] = [
    { label: 'Rename', icon: <Pencil size={13} />, onSelect: () => setEditing(true), testId: 'sidebar-thread-rename' },
    { label: 'New sub-session (fork)', icon: <Split size={14} className="fork-icon" />, onSelect: () => props.onFork(t), testId: 'sidebar-thread-fork' },
    ...(props.onMove
      ? [
          {
            label: 'Move into…',
            icon: <CornerDownRight size={14} />,
            testId: 'sidebar-thread-move-into',
            submenu: {
              title: 'Make it a sub-session of',
              empty: 'No other session in this project.',
              items: treeOrder(all)
                .filter(({ t: c }) => c.id !== parent && !moveError(all, t.id, c.id))
                .map(({ t: c, depth }) => ({
                  label: c.title,
                  icon: <span className="move-indent" style={{ width: depth * 12 }} aria-hidden="true" />,
                  onSelect: () => props.onMove!(t, c.id),
                  testId: 'sidebar-thread-move-target',
                })),
            },
          },
          ...(parent
            ? [{ label: 'Make it a main session', icon: <CornerLeftUp size={14} />, onSelect: () => props.onMove!(t, null), testId: 'sidebar-thread-move-top' }]
            : []),
        ]
      : []),
    { label: 'Copy session ID', icon: <Copy size={13} />, onSelect: () => void copyText(t.id), separated: true, testId: 'sidebar-thread-copy-id' },
    { label: 'Delete', icon: <Trash2 size={14} />, onSelect: () => props.onDelete(t), danger: true, separated: true, testId: 'sidebar-thread-delete' },
  ];
  return (
    <>
      <div
        className={`thread-row ${t.id === props.activeId ? 'active' : ''} ${menuOpen ? 'menu-open' : ''} ${dnd?.drag?.id === t.id ? 'dragging' : ''}`}
        data-testid="sidebar-thread"
        data-thread-id={t.id}
        data-open={children.length > 0 ? open : undefined}
        data-session-drop={dropHere}
        onClick={() => !editing && props.onOpen(t.id)}
        onDoubleClick={() => setEditing(true)}
        draggable={Boolean(dnd) && !editing}
        onDragStart={(e) => {
          if (!dnd) return;
          e.stopPropagation();
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('application/x-olympus-session', t.id);
          dnd.setDrag(t);
        }}
        onDragEnd={() => dnd?.end()}
        onDragOver={(e) => {
          if (!dnd?.drag) return;
          const place = dropPlace(e);
          if (dropTarget(place) === false) {
            if (dropHere) dnd.setDrop(null);
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'move';
          if (dropHere !== place) dnd.setDrop({ kind: 'session', id: t.id, place });
        }}
        onDragLeave={(e) => {
          if (dropHere && !e.currentTarget.contains(e.relatedTarget as Node | null)) dnd?.setDrop(null);
        }}
        onDrop={(e) => {
          if (!dnd?.drag || !props.onMove) return;
          const to = dropTarget(dropPlace(e));
          const moved = dnd.drag;
          e.preventDefault();
          e.stopPropagation();
          dnd.end();
          if (to === false) return;
          // Dropped inside: unfold this row so the moved session shows under it.
          if (to === t.id) setThreadOpen(t.projectId, t.id, true);
          props.onMove(moved, to);
        }}
      >
        <span
          className="toggle"
          data-testid={children.length > 0 ? 'sidebar-thread-toggle' : undefined}
          aria-expanded={children.length > 0 ? open : undefined}
          onClick={(e) => {
            if (!children.length) return;
            e.stopPropagation();
            setThreadOpen(t.projectId, t.id, !open);
          }}
        >
          {children.length > 0 ? open ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : <StatusDot threadId={t.id} />}
        </span>
        {/* Rows with sub-sessions have a chevron right before the logo: their dot sits just left of it. */}
        {children.length > 0 && <StatusDot threadId={t.id} edge />}
        {t.scheduleId ? <Clock size={15} className="muted" /> : d && <AgentLogo def={d} />}
        {editing ? (
          <input
            className="rename-input"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={commit}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') {
                setTitle(t.title);
                setEditing(false);
              }
            }}
          />
        ) : (
          <span className="title" title={t.title}>
            {t.title}
          </span>
        )}
        {!editing && t.worktree && (
          <span className="wt-glyph" title={`Runs in its own git worktree: ${t.worktree.branch}`} data-testid="sidebar-worktree-glyph">
            <GitBranch size={11} />
          </span>
        )}

        {/* One ⋮ button at every size: a stray click on a hover row can no longer fork or delete. */}
        {!editing && (
          <span className="row-actions">
            <SidebarRowMenu title="Session actions" testId="sidebar-thread-more" actions={actions} onOpenChange={setMenuOpen} />
          </span>
        )}
      </div>
      {open && children.length > 0 && (
        <div className="thread-children">
          {children.map((c) => (
            <ThreadNode key={c.id} {...props} t={c} />
          ))}
        </div>
      )}
    </>
  );
}
