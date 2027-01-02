/**
 * Durable NDJSON sink for Station's server logger (archive#1895, logging
 * slice 1). Mirrors the daily-file + retention pattern already proven by
 * `runtime/conversation/runtime-event-log.ts`, but for structured log lines
 * rather than monitoring events.
 *
 * Security trade (UX audit D6): the logger seam writes UNREDACTED lines
 * here so a local operator can read their own logs through the Developer
 * surface / `read_logs`. Stdout is still redacted at write. Redaction for
 * remote/paired callers happens at read (`ServerLogReader.query`, default
 * `redact: true`). Because this directory can hold secrets, files are
 * created 0600 and the directory 0700 (re-asserted on every open, so a
 * pre-existing 0644/0755 file cannot keep leaking). If that hardening
 * throws or the resulting modes are not 0700/0600, the fd is closed and
 * this store writes nothing — logger callers degrade to redacted stdout.
 * Same POSIX floor as the local-grant secret and operator credential
 * files. Windows has no modes; `windows-server-log-file.ts` holds folder and
 * file to the same there, and what can't be is not written either.
 * A process running as this OS user can still read the files;
 * that is the same trust boundary as `~/.station` itself, not a new one.
 *
 * Durability: lines are buffered for up to 10 ms (event-loop delays can
 * extend that), then written in one synchronous batch, or drained at 64 KiB.
 * This avoids a blocking syscall for each line without an in-flight async
 * write racing the fatal flush. flushSync(), close(), and day rollover drain
 * pending bytes. The installed sink also drains on process exit. A hard kill may lose the pending batch; writes reach the OS
 * page cache, not an fsync guarantee against power loss.
 */

import {
  chmodSync,
  closeSync,
  fchmodSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { installLoggerLineSink } from '../../utils/logger.js';
import {
  type PrivateLogFiles,
  windowsLogFiles,
} from './windows-server-log-file.js';

// A static import of telemetry/metrics.js here forces the OTel instrument
// module ahead of vi.mock factory hoisting in every mock-heavy test file that
// reaches this module (seen live: "Cannot access '<mock var>' before
// initialization"). That used to be nearly every server module graph, because
// the logger seam imported this module; the seam is now inverted (this module
// pushes into `installLoggerLineSink` and the logger imports nothing from
// services), which narrows the graphs but does not empty them -- boot and the
// log-store/logger/orchestration suites all still pull this in. The lazy load
// stays. Counting is best-effort and must never block or throw into the write
// path.
type LogStoreInstruments = {
  serverLogStoreWriteErrors: { add(value: number): void };
  serverLogStoreRetentionRemovedFiles: { add(value: number): void };
};
let instruments: LogStoreInstruments | undefined;
let instrumentsLoading: Promise<void> | undefined;
function countInstrument(name: keyof LogStoreInstruments, value: number): void {
  if (instruments) {
    instruments[name].add(value);
    return;
  }
  instrumentsLoading ??= import('../../telemetry/metrics.js')
    .then((module) => {
      instruments = {
        serverLogStoreWriteErrors: module.serverLogStoreWriteErrors,
        serverLogStoreRetentionRemovedFiles:
          module.serverLogStoreRetentionRemovedFiles,
      };
    })
    .catch(() => {
      instrumentsLoading = undefined;
    });
  void instrumentsLoading.then(() => instruments?.[name].add(value));
}

const MIB = 1024 * 1024;
/** Whatever keeps the files from being private may be gone by then. */
const PRIVATE_FILES_RETRY_MS = 60_000;
const BATCH_BYTES = 64 * 1024;
/** Exported so `server-log-reader.ts` (archive#1896 logging slice 2) reuses
 * the exact same filename shape rather than re-declaring a possibly-drifting
 * copy — the read side and write side must agree on what a day file looks
 * like. */
export const SERVER_LOG_FILE_PATTERN = /^server-(\d{4}-\d{2}-\d{2})\.ndjson$/;

export const DEFAULT_SERVER_LOG_RETENTION = {
  maxAgeDays: 30,
  maxBytes: 256 * MIB,
} as const;

export interface ServerLogRetentionPolicy {
  maxAgeDays: number;
  maxBytes: number;
}

export interface ServerLogStore {
  /** Directory this store writes daily NDJSON files into. */
  readonly directory: string;
  /** Append one already-serialized log line (a trailing newline is added if missing). */
  writeLine(line: string): void;
  /** Best-effort synchronous drain for exit, crash and read paths. */
  flushSync(): void;
  /** Closes the currently-open day fd, if any. `installServerLogSink` calls
   * this on the store it replaces so a double-install (e.g. a config
   * reload re-pointing the log directory) can't orphan the earlier
   * instance's open descriptor. Safe to call more than once. */
  close(): void;
  /** Whether a day fd is currently open — exposed for tests that need to
   * observe fd lifecycle directly rather than inferring it from writes. */
  isOpen(): boolean;
  /** Nothing is written, because others could read the files. */
  readonly unprotected: boolean;
  /** The start record was refused. Keep the path out of log queries. */
  readonly journalOwnerMismatch?: boolean;
}

export interface CreateServerLogStoreOptions {
  directory: string;
  retention?: Partial<ServerLogRetentionPolicy>;
  now?: () => Date;
  /** For a system without file modes; Windows by default. */
  privateFiles?: PrivateLogFiles;
  journalOwnerMismatch?: boolean;
}

interface LogFileInfo {
  name: string;
  path: string;
  date: string;
  size: number;
}

class FsServerLogStore implements ServerLogStore {
  readonly directory: string;
  unprotected = false;
  readonly journalOwnerMismatch: boolean;
  private readonly privateFiles: PrivateLogFiles | undefined;
  private retryAt = 0;
  private closeFile: (() => void) | undefined;
  private readonly now: () => Date;
  private readonly retention: ServerLogRetentionPolicy;
  private fd: number | undefined;
  private currentDay: string | undefined;
  private lastRetentionDay: string | undefined;
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: CreateServerLogStoreOptions) {
    this.directory = options.directory;
    this.journalOwnerMismatch = options.journalOwnerMismatch ?? false;
    this.privateFiles =
      options.privateFiles ??
      (process.platform === 'win32' ? windowsLogFiles : undefined);
    this.now = options.now ?? (() => new Date());
    this.retention = {
      maxAgeDays:
        options.retention?.maxAgeDays ??
        readPositiveInteger(
          process.env.STATION_SERVER_LOG_RETENTION_DAYS,
          DEFAULT_SERVER_LOG_RETENTION.maxAgeDays,
        ),
      maxBytes:
        options.retention?.maxBytes ??
        readPositiveInteger(
          process.env.STATION_SERVER_LOG_MAX_BYTES,
          DEFAULT_SERVER_LOG_RETENTION.maxBytes,
        ),
    };
  }

  writeLine(line: string): void {
    try {
      this.ensureOpenForToday();
      if (this.fd === undefined) return;
      if (this.pendingBytes >= BATCH_BYTES) {
        this.flushSync();
        if (this.pendingBytes >= BATCH_BYTES) return;
      }
      const payload = Buffer.from(line.endsWith('\n') ? line : `${line}\n`);
      this.pending.push(payload);
      this.pendingBytes += payload.length;
      if (this.pendingBytes >= BATCH_BYTES) this.flushSync();
      else if (!this.flushTimer) {
        this.flushTimer = setTimeout(() => this.flushSync(), 10);
      }
    } catch {
      countInstrument('serverLogStoreWriteErrors', 1);
      // Degrade to stdout-only: drop the fd so the next write retries a
      // fresh open rather than writing to a possibly-broken descriptor.
      this.dropFile();
    }
  }

  flushSync(): void {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    if (this.pendingBytes === 0) return;
    const payload = Buffer.concat(this.pending);
    let offset = 0;
    try {
      if (this.fd === undefined) this.ensureOpenForToday();
      if (this.fd === undefined) return;
      while (offset < payload.length) {
        const written = writeSync(
          this.fd,
          payload,
          offset,
          payload.length - offset,
        );
        if (written === 0) throw new Error('Server log write made no progress');
        offset += written;
      }
    } catch {
      countInstrument('serverLogStoreWriteErrors', 1);
      this.dropFile();
    } finally {
      // Retain only unwritten bytes, including a partial UTF-8 code point;
      // nothing for a file that others could read.
      const rest = this.unprotected ? payload.length : offset;
      this.pending = rest < payload.length ? [payload.subarray(rest)] : [];
      this.pendingBytes = payload.length - rest;
    }
  }

  close(): void {
    this.flushSync();
    if (this.fd === undefined) return;
    this.dropFile();
    this.currentDay = undefined;
  }

  private dropFile(): void {
    const { fd, closeFile } = this;
    this.fd = undefined;
    this.closeFile = undefined;
    if (fd === undefined) return;
    try {
      if (closeFile) closeFile();
      else closeSync(fd);
    } catch {
      // best-effort; nothing more we can do with an fd we can't close
    }
  }

  isOpen(): boolean {
    return this.fd !== undefined;
  }

  private ensureOpenForToday(): void {
    const today = this.dayStamp();
    if (this.fd !== undefined && this.currentDay === today) return;
    if (this.fd !== undefined) {
      this.flushSync();
      this.dropFile();
    }
    const path = this.pathForDay(today);
    if (this.privateFiles) {
      this.openPrivate(this.privateFiles, path);
      if (this.fd === undefined) return;
      this.currentDay = today;
      // Only in a folder that is proven to be Station's own.
      this.applyRetentionForDay(today);
      return;
    }
    this.applyRetentionForDay(today);
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    try {
      chmodSync(this.directory, 0o700);
    } catch {
      this.unprotected = true;
      return;
    }
    let fd: number;
    try {
      fd = openSync(path, 'a', 0o600);
    } catch {
      return;
    }
    try {
      fchmodSync(fd, 0o600);
      const dirMode = statSync(this.directory).mode & 0o777;
      const fileMode = fstatSync(fd).mode & 0o777;
      if (dirMode !== 0o700 || fileMode !== 0o600)
        throw new Error('The modes did not hold');
    } catch {
      this.unprotected = true;
      try {
        closeSync(fd);
      } catch {
        // best-effort close of an fd we will not write unredacted bytes to
      }
      return;
    }
    this.unprotected = false;
    this.fd = fd;
    this.currentDay = today;
  }

  /** Every line comes by here while there is no file, so a refusal lasts. */
  private openPrivate(files: PrivateLogFiles, path: string): void {
    const now = this.now().getTime();
    if (now < this.retryAt) return;
    try {
      files.prepare(this.directory);
      const file = files.open(path);
      this.fd = file.fd;
      this.closeFile = file.close;
      this.unprotected = false;
      this.retryAt = 0;
    } catch {
      this.refuse();
    }
  }

  private refuse(): void {
    countInstrument('serverLogStoreWriteErrors', 1);
    this.unprotected = true;
    this.retryAt = this.now().getTime() + PRIVATE_FILES_RETRY_MS;
    this.pending = [];
    this.pendingBytes = 0;
  }

  private dayStamp(): string {
    return this.now().toISOString().split('T')[0];
  }

  private pathForDay(day: string): string {
    return join(this.directory, `server-${day}.ndjson`);
  }

  private applyRetentionForDay(today: string): void {
    if (this.lastRetentionDay === today) return;
    this.lastRetentionDay = today;
    try {
      const files = this.listLogFiles();
      const oldestRetainedDay = new Date(`${today}T00:00:00.000Z`);
      oldestRetainedDay.setUTCDate(
        oldestRetainedDay.getUTCDate() - (this.retention.maxAgeDays - 1),
      );
      const oldestRetainedDate = oldestRetainedDay.toISOString().split('T')[0];
      const remove = new Set(
        files
          .filter(
            (file) => file.date !== today && file.date < oldestRetainedDate,
          )
          .map((file) => file.name),
      );

      let retainedBytes = files
        .filter((file) => !remove.has(file.name))
        .reduce((total, file) => total + file.size, 0);
      for (const file of files) {
        if (retainedBytes <= this.retention.maxBytes) break;
        if (file.date === today || remove.has(file.name)) continue;
        remove.add(file.name);
        retainedBytes -= file.size;
      }

      let removedCount = 0;
      for (const file of files) {
        if (!remove.has(file.name)) continue;
        try {
          unlinkSync(file.path);
          removedCount += 1;
        } catch {
          // ENOENT race or similar; nothing to remove
        }
      }
      if (removedCount > 0) {
        countInstrument('serverLogStoreRetentionRemovedFiles', removedCount);
      }
    } catch {
      // Retention is best-effort and must never block logging.
    }
  }

  private listLogFiles(): LogFileInfo[] {
    let names: string[];
    try {
      names = readdirSync(this.directory);
    } catch {
      return [];
    }
    const files: LogFileInfo[] = [];
    for (const name of names) {
      const match = SERVER_LOG_FILE_PATTERN.exec(name);
      if (!match) continue;
      const path = join(this.directory, name);
      try {
        const info = statSync(path);
        files.push({ name, path, date: match[1], size: info.size });
      } catch {
        // File disappeared between readdir and stat; skip it.
      }
    }
    return files.sort((left, right) => left.name.localeCompare(right.name));
  }
}

export function createServerLogStore(
  options: CreateServerLogStoreOptions,
): ServerLogStore {
  return new FsServerLogStore(options);
}

let installedSink: ServerLogStore | undefined;
const flushOnExit = () => {
  installedSink?.flushSync();
};

/** Installs the process-wide server log sink and points the logger seam's
 * durable tee at it (`installLoggerLineSink`), so one call keeps this
 * module's registry and `utils/logger.ts` in step — the logger no longer
 * reaches back here to pull the sink. Idempotent per call — a later call
 * replaces the earlier sink (used by tests and by hot config reload).
 * Closes the replaced instance's fd first, so a double-install can't orphan
 * an open descriptor. */
export function installServerLogSink(
  options: CreateServerLogStoreOptions,
): ServerLogStore {
  process.removeListener('exit', flushOnExit);
  const previous = installedSink;
  installedSink = createServerLogStore(options);
  installLoggerLineSink(installedSink);
  process.on('exit', flushOnExit);
  if (previous) {
    try {
      previous.close();
    } catch {
      // best-effort; never let closing the old sink block installing the new one
    }
  }
  return installedSink;
}

/** The store this module most recently installed, for callers that need the
 * instance itself (the fatal-crash `flushSync` path in `index.ts`). Returns
 * `undefined` before boot has installed one — logger writes stay
 * stdout-only. This is the store registry, not what the logger reads: the
 * logger holds the sink pushed to it by `installServerLogSink`. */
export function getInstalledServerLogSink(): ServerLogStore | undefined {
  return installedSink;
}

/** Test-only escape hatch to reset process-wide sink state between tests.
 * Clears the logger seam's tee as well, so a later logger write does not
 * reach the store this just closed. */
export function resetServerLogSinkForTests(): void {
  process.removeListener('exit', flushOnExit);
  installedSink?.close();
  installedSink = undefined;
  installLoggerLineSink(undefined);
}

function readPositiveInteger(
  value: string | undefined,
  fallback: number,
): number {
  if (!value || !/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}
