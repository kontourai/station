/**
 * What Station does itself about an installer it started, while the installer
 * runs and after it ends badly.
 *
 * Nobody can type into an installer's terminal: every client shows it read
 * only. An installer that asks something would sit there until its time limit,
 * so one whose last line is a question, and that prints nothing more for a
 * while, is stopped (`endsWithQuestion`).
 *
 * An installer can also end badly after it has installed the program: it could
 * not edit a shell profile, or it was stopped at a sign-in question it asks
 * last. So the program decides, not the installer's last word: one that was
 * not there before this attempt, is there now and starts, is installed.
 *
 * Kept in memory. After a restart of Station a running installer is watched
 * again from the next read of it; whether the program was there before is not
 * known any more, so a bad end is then reported as one.
 */
import { endsWithQuestion } from './install-failure.js';

/** Long enough for an installer that is only slow after a line like one. */
const QUIET_MS = 20_000;
const POLL_MS = 2_000;

/** What a running installer has printed so far; null once it has ended. */
export type InstallerProgress = { lastSeq: number; tail: string } | null;

export interface InstallerAttempt {
  terminalId: string;
  progress: () => Promise<InstallerProgress>;
  stop: () => Promise<void>;
}

export function createInstallerAttempts(
  options: { quietMs?: number; pollMs?: number } = {},
) {
  const quietMs = options.quietMs ?? QUIET_MS;
  const pollMs = options.pollMs ?? POLL_MS;
  const watched = new Set<string>();
  const stopped = new Set<string>();
  /** Attempts whose program was not there when they started. */
  const absentBefore = new Set<string>();
  const installed = new Map<string, Promise<boolean>>();

  async function watch(attempt: InstallerAttempt): Promise<void> {
    let lastSeq = -1;
    let quietSince = Date.now();
    for (;;) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, pollMs).unref();
      });
      const progress = await attempt.progress();
      if (!progress) return;
      if (progress.lastSeq !== lastSeq) {
        lastSeq = progress.lastSeq;
        quietSince = Date.now();
      } else if (
        Date.now() - quietSince >= quietMs &&
        endsWithQuestion(progress.tail)
      ) {
        stopped.add(attempt.terminalId);
        await attempt.stop();
        return;
      }
    }
  }

  return {
    /** Notes that this attempt started without its program on the computer. */
    startedWithoutProgram(terminalId: string) {
      absentBefore.add(terminalId);
    },
    /** Watches a running installer; once per attempt, however often asked. */
    watch(attempt: InstallerAttempt) {
      if (watched.has(attempt.terminalId)) return;
      watched.add(attempt.terminalId);
      // A read or a stop that failed ends the watch; the next read of this
      // installer starts it again, and its time limit holds either way.
      void watch(attempt)
        .catch(() => undefined)
        .finally(() => watched.delete(attempt.terminalId));
    },
    /** Notes that a person stopped this attempt. */
    noteStopped(terminalId: string) {
      stopped.add(terminalId);
    },
    /** Whether this attempt was stopped, by a person or while it waited. */
    wasStopped(terminalId: string): boolean {
      return stopped.has(terminalId);
    },
    /** Whether an attempt that ended badly installed its program all the same. */
    installedAnyway(
      terminalId: string,
      programStarts: () => Promise<boolean>,
    ): Promise<boolean> {
      if (!absentBefore.has(terminalId)) return Promise.resolve(false);
      let answer = installed.get(terminalId);
      if (!answer) {
        answer = programStarts().catch(() => false);
        installed.set(terminalId, answer);
      }
      return answer;
    },
  };
}

export type InstallerAttempts = ReturnType<typeof createInstallerAttempts>;
