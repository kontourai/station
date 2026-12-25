import type { TaskRoomWorkOutcome } from '@kontourai/station-contracts/task-room-work';
import { GIVE_UP_AFTER_MS } from './until-answered';

type Refusal = Extract<TaskRoomWorkOutcome, { kind: 'refused' }>;

/** Why a sending ended that nobody stopped. */
export const TOO_LATE = 'too late';

/** The next page may answer slowly; until then this one is still there. */
const CLOSES_WITHIN_MS = 60_000;
let closingUntil = 0;
// The browser ends the requests of a page that closes before it says
// `pagehide`, so the announcement counts. The person can still stay: after a
// while failures mean something again.
window.addEventListener('beforeunload', () => {
  closingUntil = Date.now() + CLOSES_WITHIN_MS;
});
window.addEventListener('pageshow', () => {
  closingUntil = 0;
});
/**
 * Whether what fails now may only have been cut off by the page closing. It
 * then says nothing about Station, and must not change what the next page finds.
 */
export const pageIsClosing = () => Date.now() < closingUntil;

/** Discarded or taken back, so there is nothing to report about it. */
export const stoppedByPerson = (stop: AbortSignal) =>
  stop.aborted && stop.reason !== TOO_LATE;

/** One agent request, from the press on Send until its sending has ended. */
export interface RequestSending {
  readonly since: number;
  /** Fires when the person stops it, or ten minutes after the press. */
  readonly stop: AbortController;
  /** Whether the box it was sent from is still open. */
  shown(): boolean;
  /** Keeps it on its way until this one try has ended, however long it takes. */
  try<T>(sending: Promise<T>): Promise<T>;
  /** Nothing more is tried after this. */
  finished(): void;
}

/**
 * The requests this window is sending, by operation ID.
 *
 * A message box goes on sending after its page was left. The box that opens
 * next for the same draft finds the ID in the saved copy and asks here, so
 * that it takes nothing for lost that is only slow. A reload empties this, and
 * with it ends every sending.
 */
const sendings = new Map<string, RequestSending>();

export const isBeingSent = (operationId: string) => sendings.has(operationId);

/** An open box is sending it, and settles its saved copy itself. */
export const isBeingSentInOpenBox = (operationId: string) =>
  sendings.get(operationId)?.shown() === true;

/** Ends a sending. What Station already has, it keeps. */
export function stopSending(operationId: string): void {
  sendings.get(operationId)?.stop.abort();
}

export function startSending(
  operationId: string,
  shown: () => boolean,
): RequestSending {
  const stop = new AbortController();
  const limit = window.setTimeout(() => stop.abort(TOO_LATE), GIVE_UP_AFTER_MS);
  let open = 1;
  const close = () => {
    open -= 1;
    if (open > 0) return;
    window.clearTimeout(limit);
    if (sendings.get(operationId) === sending) sendings.delete(operationId);
  };
  let finished = false;
  const sending: RequestSending = {
    since: Date.now(),
    stop,
    shown,
    try(attempt) {
      open += 1;
      return attempt.finally(close);
    },
    finished() {
      if (finished) return;
      finished = true;
      close();
    },
  };
  sendings.set(operationId, sending);
  return sending;
}

/**
 * Why Station refused a request whose page was already left. Its list only
 * says that it did; who has a busy folder is known to the answer alone.
 */
const refusals = new Map<string, Refusal>();

export function keepRefusal(operationId: string, refusal: Refusal): void {
  refusals.set(operationId, refusal);
}

export function takeRefusal(operationId: string): Refusal | undefined {
  const refusal = refusals.get(operationId);
  refusals.delete(operationId);
  return refusal;
}

/** Resolves to nothing once the sending is stopped. */
export const stopped = (stop: AbortSignal) =>
  new Promise<undefined>((resolve) => {
    if (stop.aborted) resolve(undefined);
    else stop.addEventListener('abort', () => resolve(undefined));
  });

/** The result, or nothing when it fails, takes too long or is stopped. */
export function within<T>(
  work: Promise<T>,
  ms: number,
  stop?: AbortSignal,
): Promise<T | undefined> {
  return new Promise((resolve) => {
    const end = (value?: T) => {
      window.clearTimeout(timer);
      stop?.removeEventListener('abort', none);
      resolve(value);
    };
    const none = () => end();
    const timer = window.setTimeout(none, ms);
    if (stop?.aborted) none();
    else stop?.addEventListener('abort', none);
    work.then(end, none);
  });
}
