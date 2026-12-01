/** Questions to the user (approval cards) that outlive one tool call: agents drop a call after about a minute. */
import type { ConfirmRequest } from '@shared/types';

/** What the user answered when no call of the agent was waiting for it any more. */
export interface LateAnswer {
  /** For the agent: the answer and what to do with it. */
  text: string;
  /** False once a call took the answer, or it is not good any more. */
  open: () => boolean;
  /** The agent is being told. */
  told: () => void;
}

/** What a call needs from the chat it came from. `keep` = the card stays when the agent's request ends. */
export interface ToolCallContext {
  /** `answered`: the user pressed Yes or No (not Stop, and not a card that was withdrawn or expired). */
  ask: (req: ConfirmRequest, signal?: AbortSignal, keep?: boolean, answered?: (yes: boolean) => void) => Promise<boolean>;
  closed: () => boolean;
  /** The tool this call runs. */
  tool?: string;
  /** Takes an answer nobody waits for: the agent has ended its turn or does something else, so it must be told. */
  late?: (a: LateAnswer) => void;
}

/** A call of the agent is still there to take the answer. */
export const someoneWaits = (calls: Set<ToolCallContext>) => [...calls].some((c) => !c.closed());

export const ANSWER_WAIT_MS = 50_000; // agents drop tool calls that take a minute or more
const ANSWER_KEEP_MS = 60 * 60_000;
const TOLD_KEEP_MS = 10 * 60_000; // a Yes the agent was told about but does not use

/** What an agent is told when its call ends before the user answered. */
export const WAIT_OR_END = 'to keep waiting, or tell the user and end your turn: Olympus Coder messages you when they answer.';

/** The user has not answered yet: the call ends, the card stays, and the same call again takes the answer. */
export class NotAnswered extends Error {}

interface Question {
  /** What the user was shown and what their Yes is good for. A call that means something else replaces the card. */
  key: string;
  result: Promise<boolean>;
  ac: AbortController;
  /** The calls that wait at the card right now. */
  calls: Set<ToolCallContext>;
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

function keepFor(id: string, q: Question, ms: number): void {
  clearTimeout(q.giveUp);
  q.giveUp = setTimeout(() => dropQuestion(id, q), ms);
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
    const fresh: Question = { key, ac, calls: new Set(), result: Promise.resolve(false) };
    fresh.result = ctx.ask(req, ac.signal, true, (yes) => {
      if (someoneWaits(fresh.calls)) return;
      ctx.late?.({
        text: yes ? `The user approved "${req.title}" Call ${ctx.tool} again with the same arguments, then carry on.` : `The user declined "${req.title}" Nothing was done; ask them how to go on.`,
        open: () => questions.get(id) === fresh && !fresh.taken,
        told: () => (yes ? keepFor(id, fresh, TOLD_KEEP_MS) : dropQuestion(id, fresh)),
      });
    });
    fresh.result.catch(() => {});
    questions.set(id, (q = fresh));
  }
  const mine = q;
  clearTimeout(mine.giveUp);
  mine.calls.add(ctx);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  const later = new Promise<'later'>((r) => (timer = setTimeout(() => r('later'), ANSWER_WAIT_MS)));
  const dropped = new Promise<'dropped'>((r) => (poll = setInterval(() => ctx.closed() && r('dropped'), 500)));
  const out = await Promise.race([mine.result, later, dropped]).finally(() => {
    clearTimeout(timer);
    clearInterval(poll);
    mine.calls.delete(ctx);
  });
  if (out === 'later') {
    keepFor(id, mine, ANSWER_KEEP_MS);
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
  `The user has not answered the approval card yet, so nothing was done. The card stays open in the chat. Call ${tool} again with the same arguments ${WAIT_OR_END}`;
