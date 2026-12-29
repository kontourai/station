import { errorMessage } from '../../utils/error-message.js';
import { ACPCommandNotFoundError } from './acp-process.js';

/**
 * Why an engine check failed, as people read it: the setup dialog, the
 * engine card and Connect again show `lastError.message`. Names the engine,
 * says what happened in plain words, and never says "ACP" (the protocol is
 * not a user concept). The raw error stays in the server log.
 */
export function engineFacingProbeMessage(
  error: unknown,
  engine: { name: string; command: string },
  /**
   * The last line the engine wrote to stderr before it stopped. An engine
   * that refuses to start (Kiro CLI signed out: "Not logged in. … run
   * `kiro-cli login` first.") says why only there, so a closed connection
   * quotes it rather than leaving the person to guess.
   */
  lastStderrLine?: string,
): string {
  if (error instanceof ACPCommandNotFoundError) return error.message;
  const { budgetMs, code, syscall } = (error ?? {}) as {
    budgetMs?: unknown;
    code?: unknown;
    syscall?: unknown;
  };
  if (typeof budgetMs === 'number') {
    return `${engine.name} didn't answer within ${waitPhrase(budgetMs)}.`;
  }
  const spawnFailed =
    typeof syscall === 'string' && syscall.startsWith('spawn');
  if (spawnFailed && code === 'ENOENT') {
    return new ACPCommandNotFoundError(engine.command).message;
  }
  if (spawnFailed && code === 'EACCES') {
    return `Station could not run ${engine.command}: it is not executable on the computer Station runs on. Make it executable, then check the engine again.`;
  }
  const message = errorMessage(error);
  if (message === 'ACP connection closed') {
    return lastStderrLine
      ? `${engine.name} stopped before it finished starting. It said: ${lastStderrLine}`
      : `${engine.name} closed the connection before it finished starting.`;
  }
  return /\bACP\b/.test(message)
    ? `${engine.name}: ${message.replace(/\bACP\b\s*/g, '')}`
    : message;
}

function waitPhrase(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) {
    const minutes = ms / 60_000;
    return minutes === 1 ? 'a minute' : `${minutes} minutes`;
  }
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds === 1 ? '1 second' : `${seconds} seconds`;
}

const ANSI_ESCAPE_SEQUENCE = new RegExp(
  `${String.fromCharCode(0x1b)}(?:\\[[0-?]*[ -/]*[@-~]|[@-_][0-?]*[ -/]*[@-~])`,
  'g',
);
/** How long a startup failure waits for the engine's stderr to end. */
export const STDERR_SETTLE_MS = 500;
/** Longest stderr line quoted in a probe message. */
const STDERR_LINE_MAX = 300;
/** Bytes of trailing stderr kept per probe run. */
const STDERR_TAIL_MAX = 4096;

/**
 * Keeps the tail of an engine's stderr so a startup failure can quote the
 * engine's own last words. Bounded: only the trailing {@link STDERR_TAIL_MAX}
 * characters are kept, and the quoted line is cut to {@link STDERR_LINE_MAX}.
 */
export function createStderrTail(): {
  push: (chunk: string) => void;
  /** Marks the stream ended; pass as `ACPProcessOptions.onStderrEnd`. */
  end: () => void;
  /**
   * Resolves once stderr has ended or `maxMs` has passed. A closed stdout and
   * the last stderr chunk arrive on separate pipes in no fixed order, so a
   * failure waits for this before quoting.
   */
  settled: (maxMs: number) => Promise<void>;
  /** Consume only newline-terminated lines, keeping split diagnostics together. */
  drainComplete: () => string[];
  lines: () => string[];
  lastLine: () => string | undefined;
} {
  let tail = '';
  let truncated = false;
  // A slow launch can report its output before the engine exits. Keep
  // the last line for classifying the exit, without printing it again.
  let lastReportedLine: string | undefined;
  const lines = () => {
    // The first retained fragment may have lost a credential prefix.
    const newline = tail.indexOf('\n');
    const complete = !truncated
      ? tail
      : newline < 0
        ? ''
        : tail.slice(newline + 1);
    return complete
      .replace(ANSI_ESCAPE_SEQUENCE, '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  };
  let ended = false;
  const waiters = new Set<() => void>();
  return {
    push(chunk) {
      const next = tail + chunk;
      if (next.length > STDERR_TAIL_MAX)
        truncated = next.at(-STDERR_TAIL_MAX - 1) !== '\n';
      tail = next.slice(-STDERR_TAIL_MAX);
    },
    end() {
      ended = true;
      for (const wake of waiters) wake();
      waiters.clear();
    },
    settled(maxMs) {
      if (ended) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const timer = setTimeout(done, maxMs);
        function done() {
          clearTimeout(timer);
          waiters.delete(done);
          resolve();
        }
        waiters.add(done);
      });
    },
    drainComplete() {
      const end = tail.lastIndexOf('\n');
      if (end < 0) return [];
      const partial = tail.slice(end + 1);
      tail = tail.slice(0, end + 1);
      const complete = lines();
      lastReportedLine = complete.at(-1) ?? lastReportedLine;
      tail = partial;
      truncated = false;
      return complete;
    },
    lines,
    lastLine() {
      const last = lines().at(-1) ?? lastReportedLine;
      if (!last) return undefined;
      return last.length > STDERR_LINE_MAX
        ? `${last.slice(0, STDERR_LINE_MAX - 1)}…`
        : last;
    },
  };
}
