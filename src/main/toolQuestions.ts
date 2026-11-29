/** Questions to the user (approval cards) that outlive one tool call: agents drop a call after about a minute. */
import type { ConfirmRequest } from '@shared/types';

/** What a call needs from the chat it came from. `keep` = the card stays when the agent's request ends. */
export interface ToolCallContext {
  ask: (req: ConfirmRequest, signal?: AbortSignal, keep?: boolean) => Promise<boolean>;
  closed: () => boolean;
}

export const ANSWER_WAIT_MS = 50_000; // agents drop tool calls that take a minute or more
const ANSWER_KEEP_MS = 10 * 60_000;

/** The user has not answered yet: the call ends, the card stays, and the same call again takes the answer. */
export class NotAnswered extends Error {}

interface Question {
  /** What the user was shown and what their Yes is good for. A call that means something else replaces the card. */
  key: string;
  result: Promise<boolean>;
  ac: AbortController;
  taken?: boolean;
  giveUp?: ReturnType<typeof setTimeout>;
}
/** One open question per chat and kind ("upload", "dialog", "site x.com"). */
const questions = new Map<string, Question>();

function dropQuestion(id: string, q: Question): void {
  clearTimeout(q.giveUp);
  if (questions.get(id) === q) questions.delete(id);
  q.ac.abort();
}

/** What the card asks about is gone (the box closed, the field went away): a Yes would do nothing. */
export function withdrawQuestion(id: string): void {
  const q = questions.get(id);
  if (q) dropQuestion(id, q);
}

export async function askUser(id: string, key: string, req: ConfirmRequest, ctx: ToolCallContext): Promise<boolean> {
  let q = questions.get(id);
  if (q && q.key !== key) {
    dropQuestion(id, q);
    q = undefined;
  }
  if (!q) {
    const ac = new AbortController();
    q = { key, ac, result: ctx.ask(req, ac.signal, true) };
    q.result.catch(() => {});
    questions.set(id, q);
  }
  const mine = q;
  clearTimeout(mine.giveUp);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  const later = new Promise<'later'>((r) => (timer = setTimeout(() => r('later'), ANSWER_WAIT_MS)));
  const dropped = new Promise<'dropped'>((r) => (poll = setInterval(() => ctx.closed() && r('dropped'), 500)));
  const out = await Promise.race([mine.result, later, dropped]).finally(() => {
    clearTimeout(timer);
    clearInterval(poll);
  });
  if (out === 'later') {
    mine.giveUp = setTimeout(() => dropQuestion(id, mine), ANSWER_KEEP_MS);
    throw new NotAnswered();
  }
  // The agent dropped its call (Stop, a cancelled turn): nobody is there to act on an answer.
  if (out === 'dropped' || ctx.closed()) {
    dropQuestion(id, mine);
    return false;
  }
  if (questions.get(id) === mine) questions.delete(id);
  if (out && mine.taken) throw new Error('Another call already used this approval.');
  mine.taken = true;
  return out;
}

export const notAnsweredText = (tool: string) =>
  `The user has not answered the approval card yet, so nothing was done. The card stays open in the chat. Call ${tool} again with the same arguments to keep waiting, or tell the user and end your turn.`;
