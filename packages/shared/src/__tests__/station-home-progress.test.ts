import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import {
  copyHomeFile,
  copyInPieces,
  onStationHomeProgress,
  runWhileItProgresses,
  STATION_HOME_PROGRESS_LINE,
} from '../station-home-progress.js';

const makeTempDir = trackTempDirs();
afterEach(() => onStationHomeProgress(undefined));

it('copies a file in pieces, whole, reporting, and never over another', () => {
  const root = makeTempDir('station-home-progress-');
  const from = join(root, 'from');
  // Two pieces and a rest.
  writeFileSync(from, Buffer.alloc(17 * 1024 * 1024, 'station'));
  let reports = 0;
  onStationHomeProgress(() => {
    reports += 1;
  });
  copyInPieces(from, join(root, 'to'));
  expect(readFileSync(join(root, 'to')).equals(readFileSync(from))).toBe(true);
  // At most one in five seconds, however many pieces there are.
  expect(reports).toBe(1);
  for (const copy of [copyInPieces, copyHomeFile])
    expect(() => copy(from, join(root, 'to'))).toThrow('EEXIST');
  copyHomeFile(from, join(root, 'other'));
  expect(statSync(join(root, 'other')).size).toBe(17 * 1024 * 1024);
});

const command = (lines: number, line: string) => [
  '--eval',
  `let n = ${lines}; const t = setInterval(() => { process.stderr.write(${JSON.stringify(line)} + '\\n'); if (--n === 0) { clearInterval(t); process.stdout.write('done'); } }, 200);`,
];
const run = (args: string[], quietMs: number) =>
  runWhileItProgresses(process.execPath, args, { cwd: '.', quietMs });

it('waits for a command as long as it progresses, and no longer', async () => {
  // Longer in all than the limit without progress.
  expect(await run(command(10, STATION_HOME_PROGRESS_LINE), 1_500)).toBe(
    'done',
  );
  await expect(
    run(['--eval', 'setTimeout(() => {}, 60_000)'], 500),
  ).rejects.toThrow('stopped after 500 ms without progress');
  // The reason, without the progress around it.
  await expect(
    run(
      [
        '--eval',
        `process.stderr.write('${STATION_HOME_PROGRESS_LINE}\\nthe disk is full\\n'); process.exitCode = 1;`,
      ],
      5_000,
    ),
  ).rejects.toThrow(/^the disk is full$/);
});
