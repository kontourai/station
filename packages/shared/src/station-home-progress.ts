/**
 * Says that copying or checking a home is still getting somewhere. A home can
 * be of any size, so whoever waits for one limits the time without progress,
 * never the whole time: a restore must not be cut off for being large.
 */
import { spawn } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  lstatSync,
  openSync,
  readSync,
  writeSync,
} from 'node:fs';

/** One line, which launchers and the desktop app read and drop. */
export const STATION_HOME_PROGRESS_LINE = 'station-home-progress';
const REPORT_EVERY_MS = 5_000;
/** Above this a file is copied in pieces, so that it reports progress too. */
const COPY_IN_PIECES_BYTES = 256 * 1024 * 1024;
const PIECE_BYTES = 8 * 1024 * 1024;
const KEPT_OUTPUT = 64 * 1024;

let listener: (() => void) | undefined;
let reportedAt = 0;

/** Reports to `next` from here on; a command calls it once, at its start. */
export function onStationHomeProgress(next: (() => void) | undefined): void {
  listener = next;
  reportedAt = 0;
}

/** For a command another process waits for: a line on stderr. */
export function reportStationHomeProgressOnStderr(): void {
  onStationHomeProgress(() => {
    try {
      writeSync(2, `${STATION_HOME_PROGRESS_LINE}\n`);
    } catch {
      // Nobody reads it; that is no reason to stop.
    }
  });
}

/**
 * Runs a command that reports progress and returns its stdout. It is ended
 * only after `quietMs` without a word. (station-launcher.mjs has its own:
 * nothing sits beside that file.)
 */
export function runWhileItProgresses(
  program: string,
  args: string[],
  options: { cwd: string; quietMs: number },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let quiet = false;
    let timer: NodeJS.Timeout | undefined;
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        quiet = true;
        child.kill('SIGKILL');
      }, options.quietMs);
    };
    wait();
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      wait();
      stdout = (stdout + chunk).slice(-KEPT_OUTPUT);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      wait();
      stderr = (stderr + chunk)
        .replaceAll(`${STATION_HOME_PROGRESS_LINE}\n`, '')
        .slice(-KEPT_OUTPUT);
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else
        reject(
          new Error(
            quiet
              ? `stopped after ${options.quietMs} ms without progress`
              : stderr.trim() || `ended with ${code}`,
          ),
        );
    });
  });
}

/** Cheap enough to call for every block of every file. */
export function stationHomeProgress(): void {
  if (!listener) return;
  const now = Date.now();
  if (now - reportedAt < REPORT_EVERY_MS) return;
  reportedAt = now;
  listener();
}

/** Copies one file to a path that must not exist, with its mode. */
export function copyHomeFile(from: string, to: string): void {
  stationHomeProgress();
  const { size, mode } = lstatSync(from);
  if (size < COPY_IN_PIECES_BYTES) {
    copyFileSync(from, to, constants.COPYFILE_EXCL);
    return;
  }
  try {
    // At once, and without using space, where Node.js can ask the file system
    // to share it: not on macOS, where this fails and the file is copied.
    copyFileSync(
      from,
      to,
      constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE,
    );
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw error;
  }
  copyInPieces(from, to);
  if (process.platform !== 'win32') chmodSync(to, mode & 0o777);
}

// Exported for its test: no fixture is large enough to take this path.
export function copyInPieces(from: string, to: string): void {
  const source = openSync(from, 'r');
  try {
    const target = openSync(to, 'wx', 0o600);
    try {
      const piece = Buffer.allocUnsafe(PIECE_BYTES);
      for (;;) {
        const read = readSync(source, piece, 0, piece.length, null);
        if (read === 0) return;
        for (let written = 0; written < read; )
          written += writeSync(target, piece, written, read - written);
        stationHomeProgress();
      }
    } finally {
      closeSync(target);
    }
  } finally {
    closeSync(source);
  }
}
