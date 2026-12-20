/**
 * #6067: a person's go-ahead for work a chat's default Station tools want to
 * start where the chat was not given: outside its own Project and folder, on
 * the reserved Station Agent a Project named, or anywhere when the chat's
 * Agent is set to ask first.
 *
 * Station raises the question itself, as an approval request on the calling
 * chat (`approvalOrigin: 'default-tools-target'`, the server log approval's
 * mechanism), so it reaches the person on every engine and in every approval
 * mode. Nothing else answers it: no approval mode, standing grant, Autopilot
 * grant or "Run without asking" is read here, and only a person's answer
 * through the request route records an approval.
 *
 * An approval is for one call: the tool, the Agent, the target, the text
 * handed over and, for a copy, the chat copied (the `key`). It is taken by
 * the call that is waiting on the question and is never kept: a later call,
 * the same or not, asks again. A question lives only as long as a call is
 * waiting on it. When that call stops waiting, or its turn has ended,
 * Station closes the question, so an answer given later starts nothing.
 * Nothing is held but the open questions of this process, in memory.
 */

export const DEFAULT_TOOLS_TARGET_APPROVAL_ORIGIN =
  'default-tools-target' as const;

/** Said to whatever answers the question and is not a person in an app. */
export const DEFAULT_TOOLS_TARGET_PERSON_REQUIRED_MESSAGE =
  'A person must answer this request in the Station app. It cannot be answered from the command line or by an agent.';

/** Said to a person who answers a question no call is waiting on. */
export const DEFAULT_TOOLS_TARGET_STALE_MESSAGE =
  'This request is no longer waiting for an answer, and nothing was started. Ask the agent to try again.';

/** How long a tool call waits for the person before it is told to wait. */
export const DEFAULT_TOOLS_TARGET_HOLD_MS = 45_000;

/** Open questions held; the oldest is dropped first, which only asks again. */
const PENDING_LIMIT = 500;

export interface DefaultToolsTargetAsk {
  /**
   * What one approval covers: the tool, the Agent, the target, a digest of
   * the text handed over and, for a copy, the chat copied.
   */
  readonly key: string;
  /** The question, in the person's nouns. */
  readonly title: string;
  /** The start of the text the call hands over, shown beside the question. */
  readonly description?: string;
  readonly toolName: 'delegate_task' | 'fork_conversation';
}

/**
 * - `approved`: the person approved this call while it waited; it proceeds.
 * - `declined`: the person said no.
 * - `waiting`: nobody answered while the call waited. The question is
 *   closed; the next call asks again.
 * - `unavailable`: Station could not put the question on the chat.
 */
export type DefaultToolsTargetOutcome =
  | 'approved'
  | 'declined'
  | 'waiting'
  | 'unavailable';

interface PendingQuestion {
  readonly threadId: string;
  readonly key: string;
  readonly waiters: Set<(outcome: 'approved' | 'declined' | 'waiting') => void>;
}

/** The `key` a stored request names, when it is one of these questions. */
export function defaultToolsTargetKeyOf(event: unknown): string | undefined {
  if (!event || typeof event !== 'object') return undefined;
  const opened = event as {
    method?: unknown;
    approvalOrigin?: unknown;
    payload?: { defaultToolsTarget?: { key?: unknown } };
  };
  if (
    opened.method !== 'request.opened' ||
    opened.approvalOrigin !== DEFAULT_TOOLS_TARGET_APPROVAL_ORIGIN
  )
    return undefined;
  const key = opened.payload?.defaultToolsTarget?.key;
  return typeof key === 'string' && key ? key : undefined;
}

export class DefaultToolsTargetApprovals {
  private readonly pending = new Map<string, PendingQuestion>();

  /** The open question for this thread and key, if this process asked it. */
  openRequestId(threadId: string, key: string): string | undefined {
    for (const [requestId, question] of this.pending)
      if (question.threadId === threadId && question.key === key)
        return requestId;
    return undefined;
  }

  /** Whether this process put `requestId` on a chat and still holds it. */
  tracks(requestId: string): boolean {
    return this.pending.has(requestId);
  }

  /** Whether a call is waiting on `requestId` right now. */
  hasWaiters(requestId: string): boolean {
    return (this.pending.get(requestId)?.waiters.size ?? 0) > 0;
  }

  /** Remember a question Station put on a chat. */
  track(requestId: string, threadId: string, key: string): void {
    if (this.pending.has(requestId)) return;
    this.pending.set(requestId, { threadId, key, waiters: new Set() });
    while (this.pending.size > PENDING_LIMIT) {
      const oldest = this.pending.keys().next();
      if (oldest.done) break;
      this.forget(oldest.value);
    }
  }

  /**
   * Wait for the person's answer to `requestId`, for at most `holdMs`. The
   * caller closes the question when the wait ends unanswered and nobody
   * else is waiting on it.
   */
  wait(
    requestId: string,
    holdMs: number,
    signal?: AbortSignal,
  ): Promise<'approved' | 'declined' | 'waiting'> {
    const question = this.pending.get(requestId);
    if (!question || signal?.aborted) return Promise.resolve('waiting');
    return new Promise((resolve) => {
      const finish = (outcome: 'approved' | 'declined' | 'waiting') => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        question.waiters.delete(finish);
        resolve(outcome);
      };
      const onAbort = () => finish('waiting');
      const timer = setTimeout(() => finish('waiting'), holdMs);
      timer.unref?.();
      question.waiters.add(finish);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /**
   * Hand a person's answer to the calls waiting on `requestId`. An approval
   * is taken by ONE waiting call and is not kept: any other call waiting on
   * the same question is told to ask again, and so is every later call. A
   * refusal reaches every waiting call. Returns whether a call was waiting.
   */
  answer(requestId: string, approved: boolean): boolean {
    const question = this.pending.get(requestId);
    this.pending.delete(requestId);
    const waiters = [...(question?.waiters ?? [])];
    waiters.forEach((waiter, index) =>
      waiter(approved ? (index === 0 ? 'approved' : 'waiting') : 'declined'),
    );
    return waiters.length > 0;
  }

  /** Drop a question nobody will answer; its waiters are told to wait. */
  forget(requestId: string): void {
    const question = this.pending.get(requestId);
    this.pending.delete(requestId);
    for (const waiter of [...(question?.waiters ?? [])]) waiter('waiting');
  }
}
