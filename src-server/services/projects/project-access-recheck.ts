import { FileStorageUnavailableError } from '../../domain/project-file-transactions.js';
import { ProjectMembershipRefusal } from './project-membership-store.js';

/**
 * How long an open stream waits for an access check that gave no answer: the
 * pauses before asking again, and the longest it holds its output for.
 */
export const PROJECT_ACCESS_RECHECK = {
  delaysMs: [250, 500, 1_000, 2_000, 4_000],
  limitMs: 10_000,
} as const;

/**
 * Whether the caller still has access could not be established. It is not a
 * refusal: nothing is delivered, and nothing says access was removed.
 */
export class ProjectAccessUnansweredError extends Error {
  constructor(cause?: unknown) {
    super('Project access could not be checked.', { cause });
    this.name = 'ProjectAccessUnansweredError';
  }
}

/** The failures of an access check that say nothing about access itself. */
export function isProjectAccessUnanswered(error: unknown): boolean {
  return (
    error instanceof ProjectAccessUnansweredError ||
    error instanceof FileStorageUnavailableError ||
    (error instanceof ProjectMembershipRefusal && error.code === 'unavailable')
  );
}

/**
 * Asks `check` until it answers. A yes or a no is returned at once, and any
 * other failure is thrown at once. With no answer within the limit it throws
 * {@link ProjectAccessUnansweredError}. The caller delivers nothing until
 * this returns true. `ended` stops the waiting with the stream it serves.
 */
export async function recheckProjectAccess(
  check: () => Promise<boolean>,
  ended: AbortSignal,
): Promise<boolean> {
  let deadline: number | undefined;
  for (let attempt = 0; ; attempt += 1) {
    let failure: unknown;
    try {
      return await (deadline === undefined
        ? check()
        : within(check(), deadline - Date.now(), ended));
    } catch (error) {
      if (!isProjectAccessUnanswered(error)) throw error;
      failure = error;
    }
    deadline ??= Date.now() + PROJECT_ACCESS_RECHECK.limitMs;
    const delay = PROJECT_ACCESS_RECHECK.delaysMs[attempt];
    if (ended.aborted || delay === undefined || Date.now() + delay >= deadline)
      throw new ProjectAccessUnansweredError(failure);
    await within(new Promise<never>(() => {}), delay, ended).catch(() => {});
    if (ended.aborted) throw new ProjectAccessUnansweredError(failure);
  }
}

/** `work`, or no answer once `ms` pass or the stream ends. */
function within<T>(
  work: Promise<T>,
  ms: number,
  ended: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const settle = (finish: () => void) => {
      clearTimeout(timer);
      ended.removeEventListener('abort', stop);
      finish();
    };
    const stop = () => settle(() => reject(new ProjectAccessUnansweredError()));
    const timer = setTimeout(stop, Math.max(0, ms));
    ended.addEventListener('abort', stop, { once: true });
    work.then(
      (value) => settle(() => resolve(value)),
      (error) => settle(() => reject(error)),
    );
  });
}
