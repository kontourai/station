import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.ts';
import {
  clearStartRecord,
  pauseBeforeStart,
  readStartRecord,
  recordFailedStart,
} from '../start-record.ts';

const makeTempDir = trackTempDirs();

describe('what failed starts leave beside the start lock', () => {
  it('counts across supervisors, names the step, and is gone after a good start', () => {
    const runDir = makeTempDir('start-record-');
    const failed = {
      reason: 'stood-still',
      step: 'tasks',
      done: 40,
      total: 125,
    } as const;
    recordFailedStart(runDir, 'container', failed, 1_000);
    recordFailedStart(runDir, 'container', failed, 2_000);
    // A new supervisor, after the container came back.
    const record = recordFailedStart(runDir, 'container', failed, 3_000);
    expect(record).toMatchObject({
      failures: 3,
      firstAt: 1_000,
      lastAt: 3_000,
    });
    expect(readStartRecord(runDir, 'container')!.says).toBe(
      'Station has not started 3 times in a row: the last start stood still at “tasks” (40 of 125).',
    );
    // No half-written file is left, and nothing but step, counts and times.
    expect(readdirSync(runDir)).toEqual(['start-container.json']);
    expect(
      Object.keys(
        JSON.parse(readFileSync(join(runDir, 'start-container.json'), 'utf8')),
      ).sort(),
    ).toEqual(
      [
        'version',
        'failures',
        'firstAt',
        'lastAt',
        'reason',
        'step',
        'done',
        'total',
        'says',
      ].sort(),
    );
    clearStartRecord(runDir, 'container');
    expect(readStartRecord(runDir, 'container')).toBeUndefined();
  });

  it('a damaged record is none, and the next failure starts one anew', () => {
    const runDir = makeTempDir('start-record-');
    writeFileSync(join(runDir, 'start-t.json'), '{"version":1,"failures":"x"');
    expect(readStartRecord(runDir, 't')).toBeUndefined();
    expect(
      recordFailedStart(runDir, 't', { reason: 'exited' }, 5).failures,
    ).toBe(1);
  });

  it('waits longer after each failure, at most a quarter of an hour, and never for good', () => {
    const at = (failures: number, now = 0) =>
      pauseBeforeStart(
        {
          version: 1,
          failures,
          firstAt: 0,
          lastAt: 0,
          reason: 'exited',
          says: '',
        },
        now,
      );
    expect([1, 2, 3, 4, 5, 9, 50].map((n) => at(n) / 1_000)).toEqual([
      0, 0, 15, 30, 60, 900, 900,
    ]);
    // What has passed since the last one counts; a clock set back doesn't add.
    expect(at(5, 20_000)).toBe(40_000);
    expect(at(5, 999_000)).toBe(0);
    expect(at(5, -999_000)).toBe(60_000);
    expect(pauseBeforeStart(undefined, 0)).toBe(0);
  });
});
