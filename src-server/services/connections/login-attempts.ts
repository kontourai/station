/**
 * Which sign-in attempts the person cancelled, by the id the sign-in sheet made
 * for each attempt.
 *
 * A cancel can arrive before the start it cancels has registered anything: the
 * sheet closes while its start request is still on the wire, or while the
 * server is still checking the engine. Without a record of the id, that cancel
 * finds nothing to stop and the start goes on to spawn a login nobody is
 * waiting for. The managers consult this before they spawn and after every step
 * that awaits, so a cancelled id never starts a process.
 *
 * Bounded and short-lived: an id only has to outlive the few seconds a start
 * takes.
 */

const MAX_REMEMBERED = 256;
const REMEMBER_MS = 20 * 60_000;

const ATTEMPT_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * A client-chosen attempt id from a request, or `undefined` when none was sent,
 * or `null` when one was sent that is not an id (a request to refuse).
 */
export function readAttemptId(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === 'string' && ATTEMPT_ID.test(value) ? value : null;
}

export class LoginAttemptRegistry {
  readonly #cancelled = new Map<string, number>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Remember that this attempt was cancelled, before or after it started. */
  cancel(attemptId: string): void {
    this.#prune();
    this.#cancelled.set(attemptId, this.#now() + REMEMBER_MS);
    while (this.#cancelled.size > MAX_REMEMBERED) {
      const oldest = this.#cancelled.keys().next().value;
      if (oldest === undefined) break;
      this.#cancelled.delete(oldest);
    }
  }

  isCancelled(attemptId: string | undefined): boolean {
    if (!attemptId) return false;
    this.#prune();
    return this.#cancelled.has(attemptId);
  }

  #prune(): void {
    const now = this.#now();
    for (const [id, until] of this.#cancelled)
      if (until <= now) this.#cancelled.delete(id);
  }
}

let shared: LoginAttemptRegistry | undefined;

/** The runtime's one registry, shared by both login managers and the routes. */
export function loginAttempts(): LoginAttemptRegistry {
  shared ??= new LoginAttemptRegistry();
  return shared;
}

/**
 * A refusal whose message is Station's own sentence for the person (a code that
 * is not a code, a login that no longer takes one). Routes show its message;
 * any other error reads as the generic sentence, so nothing a child process or
 * the filesystem said reaches the response.
 */
export class LoginRefusedError extends Error {}
