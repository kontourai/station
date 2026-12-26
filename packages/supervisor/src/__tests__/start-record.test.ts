import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.ts';
import { supervisorRunDir } from '../protocol.ts';
import {
  clearStartRecord,
  crashesAtEveryStart,
  pauseBeforeStart,
  readStartRecord,
  recordFailedStart,
  recordStartThatCouldNotBegin,
  timeToStandStill,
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

  it('counts the crashes up to the last failure, which something else ends', () => {
    const runDir = makeTempDir('start-record-');
    const crash = { reason: 'exited', code: 3 } as const;
    const after = (...ends: Parameters<typeof recordFailedStart>[2][]) => {
      clearStartRecord(runDir, 't');
      for (const end of ends) recordFailedStart(runDir, 't', end, 1);
      return crashesAtEveryStart(readStartRecord(runDir, 't')!);
    };
    expect(after(crash, crash)).toBe(false);
    expect(after(crash, crash, crash)).toBe(true);
    for (const other of [
      { reason: 'port-taken', code: 75 },
      { reason: 'stood-still' },
      { reason: 'never-loaded' },
      { reason: 'could-not-begin' },
      // Ended by a signal, such as for want of memory.
      { reason: 'exited' },
    ] as const) {
      expect(after(crash, crash, other, crash)).toBe(false);
      expect(after(other, other, other)).toBe(false);
    }
    after({ reason: 'port-taken', code: 75 });
    expect(readStartRecord(runDir, 't')!.says).toBe(
      'Station has not started once: the last start found that another program uses its port.',
    );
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

  it('gives a start twice the time for each one that ran out of it, up to 15 minutes', () => {
    const after = (
      reason: 'stood-still' | 'never-loaded' | 'exited',
      failures: number,
    ) => {
      const runDir = makeTempDir('start-time-');
      let record = readStartRecord(runDir, 't');
      for (let i = 0; i < failures; i += 1)
        record = recordFailedStart(runDir, 't', { reason }, i);
      return timeToStandStill(record, 60_000);
    };
    expect(after('stood-still', 0)).toBe(60_000);
    expect(after('stood-still', 1)).toBe(120_000);
    expect(after('never-loaded', 3)).toBe(480_000);
    expect(after('stood-still', 40)).toBe(15 * 60_000);
    // More time does not help a program that ends by itself.
    expect(after('exited', 3)).toBe(60_000);
  });

  it('counts a start that could not begin with the others, and gives it no more time', () => {
    const home = makeTempDir('start-home-');
    const runDir = supervisorRunDir(home);
    recordStartThatCouldNotBegin(home, 't', 1_000);
    recordStartThatCouldNotBegin(home, 't', 2_000);
    const record = recordFailedStart(runDir, 't', { reason: 'exited' }, 3_000);
    expect(record.failures).toBe(3);
    expect(recordStartThatCouldNotBegin(home, 't', 4_000)).toMatchObject({
      failures: 4,
      says: 'Station has not started 4 times in a row: the last start could not begin.',
    });
    expect(timeToStandStill(readStartRecord(runDir, 't'), 60_000)).toBe(60_000);
  });
});
