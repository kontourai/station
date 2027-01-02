import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';

const root = resolve(import.meta.dirname, '../..');
const makeTempDir = trackTempDirs();
function repository() {
  const directory = makeTempDir('station-fast-checks-plan-');
  for (const file of [
    'scripts/fast-checks-shard.mjs',
    'scripts/lib/fast-checks-shards.mjs',
    'scripts/lib/fast-checks-timings.json',
    'scripts/lib/module-entry.mjs',
  ]) {
    mkdirSync(join(directory, file, '..'), { recursive: true });
    copyFileSync(join(root, file), join(directory, file));
  }
  return { directory, head: 'a'.repeat(40) };
}
function planFor(head: string, files: string[], deferred = false) {
  return {
    schemaVersion: 1,
    kind: 'station-fast-checks-plan',
    base: 'base-sha',
    headSha: head,
    shardCount: 4,
    deferredLanes: deferred ? [{ id: 'test-full', reasons: ['fixture'] }] : [],
    groups: files.length ? [{ resourceGroup: 'ordinary', files }] : [],
    fileCount: files.length,
  };
}
function cli(
  args: string[],
  { cwd, env = {} }: { cwd: string; env?: Record<string, string> },
) {
  return spawnSync(
    process.execPath,
    ['scripts/fast-checks-shard.mjs', ...args],
    {
      cwd,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', ...env },
      timeout: 30_000,
      windowsHide: true,
    },
  );
}

describe('adaptive planner outputs (child process)', () => {
  // Literal boundaries protect the 100-file threshold independently of the
  // implementation constant, plus the plan sizes it was tuned on (40, 145,
  // 300, 742 and 1,193 files). The fixture supplies selection only; shard
  // count and GitHub outputs come from the production CLI.
  test.each([
    [0, 1],
    [40, 1],
    [99, 1],
    [100, 1],
    [101, 2],
    [145, 2],
    [200, 2],
    [201, 3],
    [300, 3],
    [301, 4],
    [742, 4],
    [1193, 4],
    // #5829: 1,571 files on four shards (~393 each) finished in 15.6 min.
    [1571, 4],
    [1600, 4],
    [1601, 5],
    [2000, 5],
    [2001, 6],
    // #5726's plan: ~689 files a shard on four overran the 20-minute budget.
    [2758, 7],
    [6400, 16],
    [6401, 16],
    [20000, 16],
  ])('%i selected files produce %i shards', (fileCount, expected) => {
    const { directory, head } = repository();
    const selected = planFor(
      head,
      Array.from({ length: fileCount }, (_, i) => `a/file-${i}.test.ts`),
      fileCount === 0,
    );
    writeFileSync(
      join(directory, 'scripts/run-ci-fast.mjs'),
      'export const fastBase = () => "base-sha";',
    );
    writeFileSync(
      join(directory, 'scripts/run-changed-verification.mjs'),
      `export const planChangedVerificationShards = async () => (${JSON.stringify(selected)});`,
    );
    const output = join(directory, 'github-output');
    const result = cli(['plan', '--out=plan.json'], {
      cwd: directory,
      env: {
        GITHUB_OUTPUT: output,
        STATION_FAST_CHECKS_ADAPTIVE_SHARDS: 'true',
        STATION_FAST_CHECKS_SKIP_EMPTY_SHARDS: 'true',
      },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(
      JSON.parse(readFileSync(join(directory, 'plan.json'), 'utf8')).shardCount,
    ).toBe(expected);
    expect(readFileSync(output, 'utf8')).toBe(
      `shards=${JSON.stringify(Array.from({ length: expected }, (_, i) => i + 1))}\nshard-count=${expected}\nempty=${fileCount === 0}\n`,
    );
  });

  test('the uploaded adaptive plan separates slow suites in the same round-robin slot', () => {
    const { directory, head } = repository();
    const files = Array.from(
      { length: 101 },
      (_, i) => 'h/suite-' + i + '.test.ts',
    );
    const selected = planFor(head, files);
    selected.groups[0].resourceGroup = 'process-heavy';
    writeFileSync(
      join(directory, 'scripts/lib/fast-checks-timings.json'),
      JSON.stringify({
        seconds: { [files[0]]: 70, [files[2]]: 65, 'absent.test.ts': 80 },
      }),
    );
    writeFileSync(
      join(directory, 'scripts/run-ci-fast.mjs'),
      'export const fastBase = () => "base-sha";',
    );
    writeFileSync(
      join(directory, 'scripts/run-changed-verification.mjs'),
      `export const planChangedVerificationShards = async () => (${JSON.stringify(selected)});`,
    );
    const result = cli(['plan', '--out=plan.json'], {
      cwd: directory,
      env: { STATION_FAST_CHECKS_ADAPTIVE_SHARDS: 'true' },
    });
    expect(result.status, result.stderr).toBe(0);
    const planned = JSON.parse(
      readFileSync(join(directory, 'plan.json'), 'utf8'),
    );
    expect(planned.shardCount).toBe(2);
    const actual = planned.groups[0].files;
    expect(actual.indexOf(files[0]) % 2).not.toEqual(
      actual.indexOf(files[2]) % 2,
    );
    expect([...actual].sort()).toEqual([...files].sort());
  });

  // #6693: above 300 files the process-heavy group also sets the count, at
  // most 35 of its files a shard; the production CLI reads it from the
  // selection's groups.
  test.each([
    // [ordinary, process-heavy, shards]
    [1368, 177, 6],
    [1092, 242, 7],
    [1424, 140, 4],
    [150, 150, 3],
  ])(
    '%i ordinary and %i process-heavy files produce %i shards',
    (ordinary, heavy, expected) => {
      const { directory, head } = repository();
      const name = (group: string, i: number) => `${group}/file-${i}.test.ts`;
      const selected = {
        ...planFor(head, []),
        groups: [
          {
            resourceGroup: 'ordinary',
            files: Array.from({ length: ordinary }, (_, i) => name('a', i)),
          },
          {
            resourceGroup: 'process-heavy',
            files: Array.from({ length: heavy }, (_, i) => name('h', i)),
          },
        ],
        fileCount: ordinary + heavy,
      };
      writeFileSync(
        join(directory, 'scripts/run-ci-fast.mjs'),
        'export const fastBase = () => "base-sha";',
      );
      writeFileSync(
        join(directory, 'scripts/run-changed-verification.mjs'),
        `export const planChangedVerificationShards = async () => (${JSON.stringify(selected)});`,
      );
      const output = join(directory, 'github-output');
      const result = cli(['plan', '--out=plan.json'], {
        cwd: directory,
        env: {
          GITHUB_OUTPUT: output,
          STATION_FAST_CHECKS_ADAPTIVE_SHARDS: 'true',
        },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(
        JSON.parse(readFileSync(join(directory, 'plan.json'), 'utf8'))
          .shardCount,
      ).toBe(expected);
      expect(readFileSync(output, 'utf8')).toContain(
        `\nshard-count=${expected}\n`,
      );
    },
  );

  test('the old base workflow receives a four-way plan without the adaptive opt-in', () => {
    const { directory, head } = repository();
    const selected = planFor(head, ['a/a.test.ts']);
    writeFileSync(
      join(directory, 'scripts/run-ci-fast.mjs'),
      'export const fastBase = () => "base-sha";',
    );
    writeFileSync(
      join(directory, 'scripts/run-changed-verification.mjs'),
      `export const planChangedVerificationShards = async () => (${JSON.stringify(selected)});`,
    );
    const result = cli(['plan', '--out=plan.json'], { cwd: directory });
    expect(result.status, result.stderr).toBe(0);
    expect(
      JSON.parse(readFileSync(join(directory, 'plan.json'), 'utf8')).shardCount,
    ).toBe(4);
  });

  test('a very large plan keeps its four-way split without the adaptive opt-in', () => {
    const { directory, head } = repository();
    const selected = planFor(
      head,
      Array.from({ length: 2758 }, (_, i) => `a/file-${i}.test.ts`),
    );
    writeFileSync(
      join(directory, 'scripts/run-ci-fast.mjs'),
      'export const fastBase = () => "base-sha";',
    );
    writeFileSync(
      join(directory, 'scripts/run-changed-verification.mjs'),
      `export const planChangedVerificationShards = async () => (${JSON.stringify(selected)});`,
    );
    const result = cli(['plan', '--out=plan.json'], { cwd: directory });
    expect(result.status, result.stderr).toBe(0);
    expect(
      JSON.parse(readFileSync(join(directory, 'plan.json'), 'utf8')).shardCount,
    ).toBe(4);
  });

  test('caps adaptive shard count when STATION_FAST_CHECKS_MAX_SHARDS is set', () => {
    const { directory, head } = repository();
    const selected = planFor(
      head,
      Array.from({ length: 2758 }, (_, i) => `a/file-${i}.test.ts`),
    );
    writeFileSync(
      join(directory, 'scripts/run-ci-fast.mjs'),
      'export const fastBase = () => "base-sha";',
    );
    writeFileSync(
      join(directory, 'scripts/run-changed-verification.mjs'),
      `export const planChangedVerificationShards = async () => (${JSON.stringify(selected)});`,
    );
    const output = join(directory, 'github-output');
    const result = cli(['plan', '--out=plan.json'], {
      cwd: directory,
      env: {
        GITHUB_OUTPUT: output,
        STATION_FAST_CHECKS_ADAPTIVE_SHARDS: 'true',
        STATION_FAST_CHECKS_MAX_SHARDS: '6',
      },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(
      JSON.parse(readFileSync(join(directory, 'plan.json'), 'utf8')).shardCount,
    ).toBe(6);
    expect(readFileSync(output, 'utf8')).toContain('shard-count=6\n');
  });

  test('a failed selection exits 2 and emits no successful plan', () => {
    const { directory } = repository();
    writeFileSync(
      join(directory, 'scripts/run-ci-fast.mjs'),
      'export const fastBase = () => "base-sha";',
    );
    writeFileSync(
      join(directory, 'scripts/run-changed-verification.mjs'),
      'export const planChangedVerificationShards = async () => { throw new Error("selection failed"); };',
    );
    const result = cli(['plan', '--out=plan.json'], { cwd: directory });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('selection failed');
    expect(readdirSync(directory)).not.toContain('plan.json');
  });
});
