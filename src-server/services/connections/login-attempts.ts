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

/**
 * The one immutable target an attempt was started against: the connection, the
 * account (`null` is the default account), the engine and the credential
 * namespace (directory and the environment that selects it). It is fixed when
 * the attempt starts. Every later step (status, code, cancel) reads this, never
 * the connection's current configuration, so a configuration change made while
 * the attempt runs cannot move it to another namespace or leave it unstoppable.
 */
export interface LoginPin {
  readonly connectionId: string;
  readonly accountRef: string | null;
  readonly engine: 'claude' | 'codex' | 'muse';
  readonly dir: string;
  readonly homeEnv?: Record<string, string>;
}

/** What a sign-in starts from, and what Station does once it has worked. */
export interface SignInOutcome {
  /** The engine refused a message on this account, whatever its status says. */
  readonly refused: boolean;
  /** Waited for before the sign-in reads as done. */
  onSignedIn(): void | Promise<void>;
}

/** Longer than Station needs to add an engine's Agent; never a hang. */
const AFTER_SIGN_IN_MS = 20_000;

/** The engine is signed in either way: what follows may fail or be slow. */
export async function afterSignIn(
  outcome: SignInOutcome | undefined,
  waitMs = AFTER_SIGN_IN_MS,
): Promise<void> {
  if (!outcome) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    (async () => outcome.onSignedIn())().catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs);
    }),
  ]);
  clearTimeout(timer);
}

export class LoginAttemptRegistry {
  /**
   * One record per attempt and namespace: a cancel aimed at a second namespace
   * under the same id must not erase the first one's.
   */
  readonly #cancelled = new Map<
    string,
    Array<{ until: number; scope: string | undefined }>
  >();
  readonly #pins = new Map<string, { pin: LoginPin; until: number }>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /**
   * Remember that this attempt was cancelled, before or after it started. The
   * record is scoped to the credential namespace the caller was authorized for
   * (`credentialNamespaceKey`): it never cancels the same id in another
   * namespace, so a cancel aimed at the wrong place cannot stop a start there.
   * An unscoped record (no namespace known) cancels the id anywhere.
   */
  cancel(attemptId: string, scope?: string): void {
    this.#prune();
    const kept = (this.#cancelled.get(attemptId) ?? []).filter(
      (entry) => entry.scope !== scope,
    );
    kept.push({ until: this.#now() + REMEMBER_MS, scope });
    // Re-inserted last, so the oldest attempt is the one dropped at the bound.
    this.#cancelled.delete(attemptId);
    this.#cancelled.set(attemptId, kept);
    while (this.#cancelled.size > MAX_REMEMBERED) {
      const oldest = this.#cancelled.keys().next().value;
      if (oldest === undefined) break;
      this.#cancelled.delete(oldest);
    }
  }

  /**
   * Fix the target an attempt runs against, the first time it is started. A
   * later request naming the same id for a different target is refused by the
   * caller (see {@link pinFor}); the pin is never rewritten.
   */
  pin(attemptId: string, pin: LoginPin): LoginPin {
    this.#prune();
    const existing = this.#pins.get(attemptId);
    if (existing) return existing.pin;
    this.#pins.set(attemptId, { pin, until: this.#now() + REMEMBER_MS });
    while (this.#pins.size > MAX_REMEMBERED) {
      const oldest = this.#pins.keys().next().value;
      if (oldest === undefined) break;
      this.#pins.delete(oldest);
    }
    return pin;
  }

  pinFor(attemptId: string | undefined): LoginPin | undefined {
    if (!attemptId) return undefined;
    this.#prune();
    return this.#pins.get(attemptId)?.pin;
  }

  isCancelled(attemptId: string | undefined, scope?: string): boolean {
    if (!attemptId) return false;
    this.#prune();
    return (this.#cancelled.get(attemptId) ?? []).some(
      (entry) =>
        entry.scope === undefined ||
        scope === undefined ||
        entry.scope === scope,
    );
  }

  #prune(): void {
    const now = this.#now();
    for (const [id, entries] of this.#cancelled) {
      const live = entries.filter((entry) => entry.until > now);
      if (live.length === 0) this.#cancelled.delete(id);
      else if (live.length !== entries.length) this.#cancelled.set(id, live);
    }
    for (const [id, entry] of this.#pins)
      if (entry.until <= now) this.#pins.delete(id);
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
