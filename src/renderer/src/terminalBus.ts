/** Shared terminal tab focus bus so App/Workbench don't pull xterm.js into the initial bundle. */

/** The tab in front, per terminal list (a project, or one chat's terminals in it), for the whole app session. */
export const activeTerminal = new Map<string, string>();

/** A terminal to bring forward the next time a list of its project shows it (it may belong to a chat not on screen yet). */
export const wantedTerminal = new Map<string, string>();

/** The key of one terminal list: a project's, or a chat's within it (each chat's panel shows only its own terminals). */
export const terminalListKey = (projectId: string, threadId?: string) => (threadId ? `${projectId}\n${threadId}` : projectId);

/** A terminal the main process opened (Run button, an agent's run_in_terminal): bring its tab forward. */
export function addTerminal(projectId: string, ptyId: string): void {
  wantedTerminal.set(projectId, ptyId);
  window.dispatchEvent(new CustomEvent('olympus:terminal-added', { detail: { projectId, ptyId } }));
}
