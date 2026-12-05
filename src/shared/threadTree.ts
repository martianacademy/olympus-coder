/**
 * Moving a session inside a project's session tree (sidebar drag and drop, "Move to top level").
 * Pure: shared by the main process (which enforces it) and the sidebar (which only offers valid drops).
 */

export interface TreeNode {
  id: string;
  projectId: string;
  parentId?: string;
}

/** Where a dragged session lands relative to the row it is dropped on. */
export type DropPlace = 'inside' | 'before' | 'after';

/** True when `id` is `ancestorId` itself or sits anywhere under it. A broken (cyclic) chain stops instead of looping. */
export function isSelfOrDescendant(list: readonly TreeNode[], id: string, ancestorId: string): boolean {
  const byId = new Map(list.map((n) => [n.id, n]));
  const seen = new Set<string>();
  for (let cur: string | undefined = id; cur && !seen.has(cur); cur = byId.get(cur)?.parentId) {
    if (cur === ancestorId) return true;
    seen.add(cur);
  }
  return false;
}

/**
 * The parent a session gets when it is dropped on `target`: `inside` makes it a sub-session of `target`;
 * `before`/`after` makes it a sibling of `target`, so it gets `target`'s parent (none = a main session).
 * A parent that is no longer in the list counts as none, the same way the sidebar shows such a row at the top level.
 */
export function parentForDrop(list: readonly TreeNode[], target: TreeNode, place: DropPlace): string | undefined {
  if (place === 'inside') return target.id;
  const p = target.parentId;
  return p && list.some((n) => n.id === p) ? p : undefined;
}

/** Why `id` cannot get `parentId` as its new parent, or `null` when the move is allowed. `parentId` undefined = top level. */
export function moveError(list: readonly TreeNode[], id: string, parentId: string | undefined): string | null {
  const node = list.find((n) => n.id === id);
  if (!node) return 'Session not found.';
  if (parentId === undefined) return null;
  const parent = list.find((n) => n.id === parentId);
  if (!parent) return 'The new parent session was not found in this project.';
  if (parent.projectId !== node.projectId) return 'A session can only move inside its own project.';
  if (isSelfOrDescendant(list, parentId, id)) return 'A session cannot go under itself or one of its own sub-sessions.';
  return null;
}

/** The parent a session effectively has in the sidebar: none when its parent is missing from the list. */
export function shownParent(list: readonly TreeNode[], node: TreeNode): string | undefined {
  return node.parentId && list.some((n) => n.id === node.parentId) ? node.parentId : undefined;
}

/**
 * The optional session fields that can be cleared, set explicitly (also when undefined), for merging a `thread:meta`
 * event into a copy the window already has: JSON drops undefined fields, so `{ ...old, ...meta }` alone would keep
 * a removed worktree, or the old parent of a session that was moved to the top level.
 */
export function clearableMeta<T extends { parentId?: string; spawnedBy?: string; disposable?: boolean; worktree?: unknown }>(
  m: T,
): Pick<T, 'parentId' | 'spawnedBy' | 'disposable' | 'worktree'> {
  return { parentId: m.parentId, spawnedBy: m.spawnedBy, disposable: m.disposable, worktree: m.worktree };
}

/**
 * A session and the sessions above it (its parent, that one's parent…), nearest first, read through `find`.
 * Empty when the session is gone. A broken (cyclic) chain stops instead of looping.
 */
export function lineageOf(id: string | undefined, find: (id: string) => Pick<TreeNode, 'id' | 'parentId'> | undefined, max = 32): string[] {
  const out: string[] = [];
  let cur = id ? find(id) : undefined;
  while (cur && out.length < max && !out.includes(cur.id)) {
    out.push(cur.id);
    cur = cur.parentId ? find(cur.parentId) : undefined;
  }
  return out;
}

/**
 * Whether a terminal (or a program in one) shows in a session's right panel. `lineage` is its owning chat's
 * (lineageOf): it shows in that chat and every chat above it, so a main session sees its sub-sessions' terminals and
 * a sub-session sees only its own and its sub-sessions'. One no chat owns (opened from a project page, older than
 * chat ownership, or whose chat was deleted) shows in the project's main sessions, so a running program stays reachable.
 */
export function inPanelOf(lineage: readonly string[], chatId: string, chatIsMain: boolean, sameProject: boolean): boolean {
  return lineage.length ? lineage.includes(chatId) : chatIsMain && sameProject;
}
