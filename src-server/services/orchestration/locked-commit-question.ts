/**
 * How long a worker keeps SQLite's write lock while the main process answers
 * whether it may commit. The main process writes to the same database
 * synchronously, so while it waits for this lock it cannot answer. The worker
 * lets go after this long, which bounds that wait.
 */
const LOCKED_ANSWER_MS = 100;
/** Pauses, with nothing locked, between one attempt and the next. */
const RETRY_PAUSES_MS = [10, 40, 160] as const;

class UnansweredCommitError extends Error {}

/**
 * Waits for permission inside an open write transaction, and rejects when it
 * does not come in time. The caller numbers its questions, so that an answer
 * to an abandoned one never permits a later attempt.
 */
export async function answeredWhileLocked<T>(answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      answer,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new UnansweredCommitError()),
          LOCKED_ANSWER_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** A transaction that ended this way rolls back and lets this error through. */
export function isUnansweredCommit(error: unknown): boolean {
  return error instanceof UnansweredCommitError;
}

/**
 * Runs one whole write transaction, and again after a pause when the main
 * process could not answer in time. `undefined`: no attempt was answered and
 * nothing was written.
 */
export async function retryUnanswered<T>(
  transaction: () => Promise<T>,
): Promise<T | undefined> {
  for (const pause of [...RETRY_PAUSES_MS, undefined]) {
    try {
      return await transaction();
    } catch (error) {
      if (!isUnansweredCommit(error)) throw error;
      if (pause !== undefined)
        await new Promise<void>((resolve) => setTimeout(resolve, pause));
    }
  }
  return undefined;
}
