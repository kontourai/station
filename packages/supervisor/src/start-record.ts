/**
 * What the last failed starts of an instance came to, beside its start lock,
 * so it outlives the supervisor that gave up and the container around it. A
 * start that comes to serve removes it. It holds a step's name, counts and
 * times: no paths, no messages of the server's own.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { ensurePrivateDir } from './private-dir.ts';
import { supervisorRunDir } from './protocol.ts';

const REASONS = [
  'stood-still',
  'exited',
  'refused',
  'port-taken',
  'never-loaded',
  // It failed before there was a server to start, such as in a build.
  'could-not-begin',
] as const;

/** Why a start did not come to serve, and how far it had come. */
export interface FailedStart {
  readonly reason: (typeof REASONS)[number];
  /** With what its program ended, when it ended by itself with an error. */
  readonly code?: number;
  readonly step?: string;
  readonly done?: number;
  readonly total?: number;
}

export interface StartRecord extends FailedStart {
  readonly version: 1;
  /** Failed starts in a row, across restarts of the supervisor. */
  readonly failures: number;
  /** How many of them, up to the last one, ended by themselves with an error. */
  readonly crashes?: number;
  readonly firstAt: number;
  readonly lastAt: number;
  /** Which version failed, as {@link startedVersion} names it. */
  readonly of?: string;
  /** The same for a person, so that every place says it alike. */
  readonly says: string;
}

/** From here on the failed starts are said, not only tried again. */
export const TELL_AFTER_FAILED_STARTS = 3;

const FILE = /^start-(.+)\.json$/;

export function startRecordPath(runDir: string, instance: string): string {
  return join(runDir, `start-${instance}.json`);
}

function parse(raw: string): StartRecord | undefined {
  try {
    const value = JSON.parse(raw) as Partial<StartRecord>;
    const whole = (item: unknown) =>
      Number.isSafeInteger(item) && (item as number) >= 0;
    return value.version === 1 &&
      whole(value.failures) &&
      whole(value.firstAt) &&
      whole(value.lastAt) &&
      (value.crashes === undefined || whole(value.crashes)) &&
      typeof value.says === 'string' &&
      REASONS.some((reason) => reason === value.reason) &&
      (value.of === undefined || typeof value.of === 'string') &&
      (value.step === undefined || typeof value.step === 'string') &&
      (value.done === undefined || whole(value.done)) &&
      (value.total === undefined || whole(value.total))
      ? (value as StartRecord)
      : undefined;
  } catch {
    return undefined;
  }
}

export function readStartRecord(
  runDir: string,
  instance: string,
): StartRecord | undefined {
  try {
    return parse(readFileSync(startRecordPath(runDir, instance), 'utf8'));
  } catch {
    return undefined;
  }
}

/** The newest record of any instance of this home. Reads only. */
export function lastFailedStart(home: string): StartRecord | undefined {
  try {
    const runDir = supervisorRunDir(resolve(home));
    return readdirSync(runDir)
      .flatMap((name) => {
        const instance = FILE.exec(name)?.[1];
        return instance ? (readStartRecord(runDir, instance) ?? []) : [];
      })
      .sort((a, b) => b.lastAt - a.lastAt)[0];
  } catch {
    return undefined;
  }
}

/** Counts one more failed start. Never throws: a start must not fail over it. */
export function recordFailedStart(
  runDir: string,
  instance: string,
  failed: FailedStart,
  now: number,
  of?: string,
): StartRecord {
  const before = readStartRecord(runDir, instance);
  const failures = (before?.failures ?? 0) + 1;
  const crashed = failed.reason === 'exited' && failed.code !== undefined;
  const record: StartRecord = {
    version: 1,
    failures,
    ...(crashed ? { crashes: (before?.crashes ?? 0) + 1 } : {}),
    firstAt: before?.firstAt ?? now,
    lastAt: now,
    ...(of ? { of } : {}),
    says: describe({ ...failed, failures }),
    ...failed,
  };
  const path = startRecordPath(runDir, instance);
  const temp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  } catch {
    try {
      unlinkSync(temp);
    } catch {
      // Never written.
    }
  }
  return record;
}

/**
 * For whoever starts the supervisor: this start failed before there was one,
 * so it counts here, with those the supervisor saw. The next one that gets as
 * far as a supervisor counts from the start again (`forgetOtherVersion`).
 */
export function recordStartThatCouldNotBegin(
  home: string,
  instance: string,
  now: number,
): StartRecord {
  const runDir = supervisorRunDir(resolve(home));
  try {
    ensurePrivateDir(runDir, process.platform, () => process.getuid?.());
  } catch {
    // Then nothing is written, and the failure itself is still reported.
  }
  return recordFailedStart(
    runDir,
    instance,
    { reason: 'could-not-begin' },
    now,
  );
}

/** A name for the program at this path, without the path. */
export function startedVersion(entry: string): string {
  return createHash('sha256').update(resolve(entry)).digest('hex').slice(0, 16);
}

/**
 * An update that didn't start put this version back: the failed starts are the
 * other one's, and neither slow this one nor stand on its page.
 */
export function forgetOtherVersion(
  runDir: string,
  instance: string,
  version: string,
): void {
  const record = readStartRecord(runDir, instance);
  if (record && record.of !== version) clearStartRecord(runDir, instance);
}

export function clearStartRecord(runDir: string, instance: string): void {
  try {
    unlinkSync(startRecordPath(runDir, instance));
  } catch {
    // None.
  }
}

/** What a person can do; `station doctor` repeats the reason with its checks. */
export const START_FAILED_ADVICE =
  '`station doctor` checks what is missing. Your data is left as it is.';

/** Why the last start failed, for a person. */
function describe(record: FailedStart & { failures: number }): string {
  const { step, done, total, reason, failures } = record;
  const place = step
    ? `at “${step.replaceAll('-', ' ')}”${
        done === undefined
          ? ''
          : total === undefined
            ? ` (${done} done)`
            : ` (${done} of ${total})`
      }`
    : 'before its first step';
  const what = {
    'stood-still': `stood still ${place}`,
    exited: `ended by itself ${place}`,
    refused: 'refused to run on this data',
    'port-taken': 'found that another program uses its port',
    'never-loaded': 'could not load its program',
    'could-not-begin': 'could not begin',
  }[reason];
  return failures === 1
    ? `Station's last start ${what}.`
    : `Station failed to start ${failures} times in a row: the last start ${what}.`;
}

/**
 * How long a service waits before it tries again, so that a Station that can't
 * start doesn't keep the computer busy. It never stops trying.
 */
export function pauseBeforeStart(
  record: StartRecord | undefined,
  now: number,
): number {
  if (!record || record.failures < TELL_AFTER_FAILED_STARTS) return 0;
  const pause = Math.min(
    15_000 * 2 ** Math.min(record.failures - TELL_AFTER_FAILED_STARTS, 10),
    15 * 60_000,
  );
  return Math.max(0, Math.min(pause, record.lastAt + pause - now));
}

/**
 * Whether a new version that is on trial has shown that it doesn't start: more
 * time doesn't help one that crashes at every start. A port that another
 * program has, a start that stands still and one that something else ended say
 * nothing about it, and break the row.
 */
export function crashesAtEveryStart(record: StartRecord): boolean {
  return (record.crashes ?? 0) >= TELL_AFTER_FAILED_STARTS;
}

/** Whether more time could have helped a start that failed like this. */
export function ranOutOfTime(
  reason: FailedStart['reason'] | undefined,
): boolean {
  return reason === 'stood-still' || reason === 'never-loaded';
}

/** The longest a start may stand still, however many ran out of time. */
const LONGEST_STILL_MS = 15 * 60_000;

/**
 * How long a start may stand still, where `usualMs` is the usual time: twice as
 * long for each failed start in a row once the last one ran out of time, so
 * that a slow computer comes through in the end. A start that serves and a new
 * version both remove the record, and the usual time is back.
 */
export function timeToStandStill(
  record: StartRecord | undefined,
  usualMs: number,
): number {
  if (!record || !ranOutOfTime(record.reason)) return usualMs;
  return Math.max(
    usualMs,
    Math.min(usualMs * 2 ** Math.min(record.failures, 20), LONGEST_STILL_MS),
  );
}
