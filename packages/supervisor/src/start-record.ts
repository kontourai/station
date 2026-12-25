/**
 * What the last failed starts of an instance came to, beside its start lock,
 * so it outlives the supervisor that gave up and the container around it. A
 * start that comes to serve removes it. It holds a step's name, counts and
 * times: no paths, no messages of the server's own.
 */
import { randomBytes } from 'node:crypto';
import {
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import type { FailedStart } from './generation-manager.ts';
import { supervisorRunDir } from './protocol.ts';

export interface StartRecord extends FailedStart {
  readonly version: 1;
  /** Failed starts in a row, across restarts of the supervisor. */
  readonly failures: number;
  readonly firstAt: number;
  readonly lastAt: number;
}

/** From here on the failed starts are said, not only tried again. */
export const TELL_AFTER_FAILED_STARTS = 3;

const FILE = /^start-(.+)\.json$/;
const REASONS = ['stood-still', 'exited', 'refused', 'never-loaded'] as const;

const recordPath = (runDir: string, instance: string) =>
  join(runDir, `start-${instance}.json`);

function parse(raw: string): StartRecord | undefined {
  try {
    const value = JSON.parse(raw) as Partial<StartRecord>;
    const whole = (item: unknown) =>
      Number.isSafeInteger(item) && (item as number) >= 0;
    return value.version === 1 &&
      whole(value.failures) &&
      whole(value.firstAt) &&
      whole(value.lastAt) &&
      REASONS.some((reason) => reason === value.reason) &&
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
    return parse(readFileSync(recordPath(runDir, instance), 'utf8'));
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
): StartRecord {
  const before = readStartRecord(runDir, instance);
  const record: StartRecord = {
    version: 1,
    failures: (before?.failures ?? 0) + 1,
    firstAt: before?.firstAt ?? now,
    lastAt: now,
    ...failed,
  };
  const path = recordPath(runDir, instance);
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

export function clearStartRecord(runDir: string, instance: string): void {
  try {
    unlinkSync(recordPath(runDir, instance));
  } catch {
    // None.
  }
}

/** Why the last start failed, for a person. */
export function describeFailedStart(record: StartRecord): string {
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
    'never-loaded': 'could not load its program',
  }[reason];
  return `Station has not started ${failures === 1 ? 'once' : `${failures} times in a row`}: the last start ${what}.`;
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
