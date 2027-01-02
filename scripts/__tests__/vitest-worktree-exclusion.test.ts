import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCLI, resolveConfig } from 'vitest/node';
import type { JsonAssertionResult } from 'vitest/reporters';
import packageJson from '../../package.json';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import config from '../../vitest.config';
import { spawnSyncBounded } from '../lib/bounded-capture.mjs';
import { HEAVY_CHECK_HELD_ENV } from '../lib/heavy-check-slots.mjs';
import { slotPath } from '../lib/typecheck-host-slots.mjs';
import {
  buildFocusedVitestInvocation,
  countFocusedTestFileArgs,
  FOCUSED_HEAVY_SLOT_FILE_THRESHOLD,
  focusedVitestVerdict,
  inspectFocusedVitestOutput,
  plainFocusedVitestOutput,
  shouldAcquireHeavyCheckSlotForFocusedRun,
} from '../run-focused-tests.mjs';
import { buildVitestArgs } from '../run-prepush-tier.mjs';

const ELIGIBLE_FOCUSED_TEST = 'scripts/__tests__/vitest-run-root.test.ts';
const EXCLUDED_WORKTREE_TEST =
  'scripts/__tests__/fixtures/station-worktrees/sentinel/scripts/__tests__/station-dogfood-reconcile.test.ts';
const NAMED_FOCUSED_TEST =
  'vitest run root is a unique sibling per call, so concurrent runs cannot share one';

function runFocusedCli(args: string[], env = process.env) {
  const root = path.resolve(import.meta.dirname, '../..');
  return spawnSyncBounded(
    process.execPath,
    [path.join(root, 'scripts', 'run-focused-tests.mjs'), ...args],
    { cwd: root, env, encoding: 'utf8', timeout: 30_000, windowsHide: true },
  );
}

describe('Vitest worktree exclusion', () => {
  const makeTempDir = trackTempDirs();

  it('keeps repository-local Station worktrees out of test discovery', () => {
    const testConfig = config.test as { exclude?: string[] };

    expect(testConfig.exclude).toContain('**/station-worktrees/**');

    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const result = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs'),
        'list',
        ELIGIBLE_FOCUSED_TEST,
        EXCLUDED_WORKTREE_TEST,
      ],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
      },
    );

    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain('fixtures/station-worktrees/sentinel');
    // Filter the temp-reclaimer's "[vitest] reclaimed N stale Station temp
    // directories" chatter (station#998) — it shares stdout with `vitest list`
    // after any interrupted or heavy prior run and is not a test entry.
    const listedTests = result.stdout
      .trim()
      .split('\n')
      .filter((line) => !line.startsWith('[vitest]'));
    // The discovered total differs by platform because macOS-only dogfood
    // scenarios are skipped during collection elsewhere. The exclusion proof
    // is the sentinel assertion above; avoid coupling it to unrelated corpus
    // growth or the host operating system.
    expect(listedTests.length).toBeGreaterThan(0);
  }, 35_000);

  it('excludes only the retained browser artifact during file discovery', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const root = makeTempDir('vitest-evidence-discovery-');
    const retainedArtifact =
      '.kontourai/veritas/evidence/browser-device-complete/correction-original-BrowserDeviceCapture.browser.test.tsx';
    const neighboringControl =
      '.kontourai/veritas/evidence/browser-device-complete/legitimate-discovery-control.test.ts';
    for (const file of [
      ELIGIBLE_FOCUSED_TEST,
      retainedArtifact,
      neighboringControl,
    ])
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    copyFileSync(
      path.join(repoRoot, ELIGIBLE_FOCUSED_TEST),
      path.join(root, ELIGIBLE_FOCUSED_TEST),
    );
    copyFileSync(
      path.join(repoRoot, ELIGIBLE_FOCUSED_TEST),
      path.join(root, neighboringControl),
    );
    writeFileSync(
      path.join(root, retainedArtifact),
      'throw new Error("discovery-only fixture executed");\n',
    );
    for (const file of ['vitest.setup.ts', 'vitest.global-setup.ts'])
      copyFileSync(path.join(repoRoot, file), path.join(root, file));

    const result = spawnSyncBounded(
      process.execPath,
      [
        path.join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs'),
        'list',
        '--filesOnly',
        '--json',
        '--root',
        root,
        '--config',
        path.join(repoRoot, 'vitest.config.ts'),
      ],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status, result.stderr).toBe(0);
    const files: Array<{ file: string }> = JSON.parse(String(result.stdout));
    const listed = files.map(({ file }) =>
      path.relative(root, file).split(path.sep).join('/'),
    );
    expect(listed).not.toContain(retainedArtifact);
    expect(listed.sort()).toEqual(
      [ELIGIBLE_FOCUSED_TEST, neighboringControl].sort(),
    );
  }, 35_000);

  it.each([{ otherFiles: [] }, { otherFiles: [ELIGIBLE_FOCUSED_TEST] }])(
    'refuses an explicitly selected all-skipped file alongside $otherFiles',
    ({ otherFiles }) => {
      const file =
        'packages/cli/src/__tests__/service-windows.task-scheduler.test.ts';
      const result = runFocusedCli([file, ...otherFiles], {
        ...process.env,
        STATION_REAL_TASK_SCHEDULER: '0',
      });
      expect(result.error).toBeUndefined();
      expect(plainFocusedVitestOutput(result.stdout)).toMatch(/\d+ skipped/);
      expect(result.status, result.stderr).toBe(2);
      expect(result.stderr).toContain(`no passing tests: ${file}`);
    },
    35_000,
  );

  it('bounds workers in every canonical unit-test lane', () => {
    expect(packageJson.scripts.test).toBe('npm run test:prepush');
    expect(packageJson.scripts['test:focused']).toBe(
      'node scripts/run-focused-tests.mjs',
    );
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const focused = buildFocusedVitestInvocation(
      [ELIGIBLE_FOCUSED_TEST],
      repoRoot,
    );
    expect(focused.args).toEqual(
      expect.arrayContaining([
        '--root',
        repoRoot,
        '--maxWorkers=1',
        '--no-file-parallelism',
      ]),
    );
    expect(buildVitestArgs()).toContain('--maxWorkers=1');
    expect(buildVitestArgs()).toContain('--no-file-parallelism');
    expect(packageJson.scripts['test:full']).toBe(
      'node scripts/run-verification.mjs request test-full',
    );
    expect(packageJson.scripts['test:full:raw']).toBe(
      'node scripts/run-vitest-corpus.mjs',
    );
    expect(packageJson.scripts['test:coverage']).toBe(
      'node scripts/run-verification.mjs request test-coverage',
    );
    // Coverage runs through the resource-profiled corpus slices, each bounded
    // by its group's worker count (scripts/run-vitest-corpus.mjs).
    expect(packageJson.scripts['test:coverage:raw']).toBe(
      'node scripts/check-full-regression-browser.mjs && node scripts/run-coverage-corpus.mjs',
    );
  });

  it('resolves the shared worker cap while allowing explicit overrides', async () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const defaultCli = parseCLI(['vitest', 'run']);
    const explicitCli = parseCLI(['vitest', 'run', '--maxWorkers=1']);

    const [{ vitestConfig: defaultConfig }, { vitestConfig: explicitConfig }] =
      await Promise.all([
        resolveConfig(defaultCli.options, { root: repoRoot }),
        resolveConfig(explicitCli.options, { root: repoRoot }),
      ]);

    expect(defaultConfig.maxWorkers).toBe(4);
    expect(explicitConfig.maxWorkers).toBe(1);
  });

  it('runs an exact focused file against the active worktree root', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const result = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, 'scripts', 'run-focused-tests.mjs'),
        ELIGIBLE_FOCUSED_TEST,
      ],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
      },
    );

    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`[test:focused] root=${repoRoot}; files=1`);
    expect(inspectFocusedVitestOutput(result.stdout, repoRoot)).toMatchObject({
      runRoot: repoRoot,
      expectedRoot: repoRoot,
      zeroTests: false,
    });
    // Strip with the wrapper's own helper rather than a second copy of the
    // escape pattern: vitest colours this summary, and a raw match reads a
    // passing run as a failing one (station#1739).
    expect(plainFocusedVitestOutput(result.stdout)).toMatch(
      /Test Files\s+1 passed \(1\)/,
    );
  }, 35_000);

  it.each([
    {
      names: [NAMED_FOCUSED_TEST],
      summary: /Tests\s+1 passed \| 1 skipped \(2\)/,
    },
    {
      names: [
        NAMED_FOCUSED_TEST,
        'vitest run root lives under the Station temp root so the day-old sweep reclaims it',
      ],
      summary: /Tests\s+2 passed \(2\)/,
    },
  ])(
    'runs only the requested fully qualified names through the CLI: $names',
    ({ names, summary }) => {
      const result = runFocusedCli([
        ELIGIBLE_FOCUSED_TEST,
        ...names.map((name) => `--test-name=${name}`),
      ]);

      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(plainFocusedVitestOutput(result.stdout)).toMatch(summary);
      expect(result.stdout).toContain(
        `selected named cases passed: ${JSON.stringify(names)}`,
      );
    },
    35_000,
  );

  it.each([
    {
      label: 'unmatched, all-skipped',
      names: ['vitest run root missing case'],
      summary: /Tests\s+2 skipped \(2\)/,
    },
    {
      label: 'partially matched',
      names: [NAMED_FOCUSED_TEST, 'vitest run root missing case'],
      summary: /Tests\s+1 passed \| 1 skipped \(2\)/,
    },
  ])(
    'rejects an $label named selection after the real child',
    ({ names, summary }) => {
      const result = runFocusedCli([
        ELIGIBLE_FOCUSED_TEST,
        ...names.map((name) => `--test-name=${name}`),
      ]);

      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(2);
      expect(plainFocusedVitestOutput(result.stdout)).toMatch(summary);
      expect(result.stderr).toContain(
        'selected tests did not all pass exactly once',
      );
      expect(result.stdout).not.toContain('selected named cases passed:');
    },
    35_000,
  );

  it.each([
    ['--test-name='],
    ['--test-name= leading space'],
    ['--test-name=embedded\nnewline'],
    ['--test-name=duplicate', '--test-name=duplicate'],
    ['--test-name', NAMED_FOCUSED_TEST],
    ['--config=foreign.config.ts'],
    ['--maxWorkers=2'],
    [`${ELIGIBLE_FOCUSED_TEST}:1`],
    [process.execPath],
  ])('rejects malformed selectors and unrelated arguments: %j', (...args) => {
    const result = runFocusedCli([ELIGIBLE_FOCUSED_TEST, ...args]);

    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(2);
    expect(result.stdout).not.toMatch(/RUN\s+v/);
  });

  it('treats a selected name literally, including regular-expression characters', async () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const name = 'suite [case].* (v2)+ $done?';
    const invocation = buildFocusedVitestInvocation(
      [ELIGIBLE_FOCUSED_TEST, `--test-name=${name}`],
      root,
    );
    const cli = parseCLI(['vitest', ...invocation.args.slice(1)]);
    const { vitestConfig } = await resolveConfig(cli.options, { root });
    const pattern = vitestConfig.testNamePattern;

    expect(pattern?.test(name)).toBe(true);
    expect(pattern?.test(`prefix ${name}`)).toBe(false);
    expect(pattern?.test(`${name} suffix`)).toBe(false);
    expect(pattern?.test('suite cXYZ v22 done')).toBe(false);
  });

  it('refuses a missing selected-test report despite a successful child exit', () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const invocation = buildFocusedVitestInvocation(
      [ELIGIBLE_FOCUSED_TEST, `--test-name=${NAMED_FOCUSED_TEST}`],
      root,
    );

    expect(
      focusedVitestVerdict({
        inspection: { runRoot: root, expectedRoot: root, zeroTests: false },
        invocation,
        exitCode: 0,
      }),
    ).toMatchObject({ exitCode: 2 });
  });

  it('refuses a passed case with a skipped duplicate of its selected full name', () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const invocation = buildFocusedVitestInvocation(
      [ELIGIBLE_FOCUSED_TEST, `--test-name=${NAMED_FOCUSED_TEST}`],
      root,
    );
    const passed: JsonAssertionResult = {
      ancestorTitles: ['vitest run root'],
      fullName: NAMED_FOCUSED_TEST,
      title:
        'is a unique sibling per call, so concurrent runs cannot share one',
      status: 'passed',
      failureMessages: [],
      meta: {},
      tags: [],
    };

    expect(
      focusedVitestVerdict({
        inspection: { runRoot: root, expectedRoot: root, zeroTests: false },
        invocation,
        exitCode: 0,
        selectionReport: {
          success: true,
          numFailedTests: 0,
          numFailedTestSuites: 0,
          numPassedTests: 1,
          testResults: [
            {
              name: path.join(root, ELIGIBLE_FOCUSED_TEST),
              message: '',
              status: 'passed',
              startTime: 0,
              endTime: 0,
              assertionResults: [passed, { ...passed, status: 'pending' }],
            },
          ],
        },
      }),
    ).toMatchObject({ exitCode: 2 });
  });

  it('refuses a signal termination with no exit code', () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const invocation = buildFocusedVitestInvocation(
      [ELIGIBLE_FOCUSED_TEST],
      root,
    );

    expect(
      focusedVitestVerdict({
        inspection: { runRoot: root, expectedRoot: root, zeroTests: false },
        invocation,
        exitCode: null,
        signal: 'SIGTERM',
      }),
    ).toMatchObject({
      exitCode: 2,
      diagnostic: expect.stringContaining('SIGTERM'),
    });
  });

  it.each([
    ['missing', null],
    ['foreign', path.resolve(import.meta.dirname, '../../foreign-worktree')],
  ])('rejects a %s Vitest RUN root', (_case, runRoot) => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const invocation = buildFocusedVitestInvocation(
      [ELIGIBLE_FOCUSED_TEST],
      repoRoot,
    );
    expect(
      focusedVitestVerdict({
        inspection: {
          runRoot,
          expectedRoot: repoRoot,
          zeroTests: false,
        },
        invocation,
        exitCode: 0,
      }),
    ).toMatchObject({
      exitCode: 2,
      diagnostic: expect.stringContaining('rejected verdict'),
    });
  });

  it('requires consistent file and case results even when Vitest exits zero', () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const invocation = buildFocusedVitestInvocation(
      [ELIGIBLE_FOCUSED_TEST],
      root,
    );
    const passed: JsonAssertionResult = {
      fullName: 'case',
      title: 'case',
      status: 'passed',
      ancestorTitles: [],
      failureMessages: [],
      meta: {},
      tags: [],
    };
    const suite = {
      name: path.join(root, ELIGIBLE_FOCUSED_TEST),
      message: '',
      status: 'passed' as const,
      startTime: 0,
      endTime: 0,
      assertionResults: [passed],
    };
    const report = {
      success: true,
      numFailedTests: 0,
      numFailedTestSuites: 0,
      numPassedTests: 1,
      testResults: [suite],
    };
    const verify = (selectionReport: typeof report) =>
      focusedVitestVerdict({
        inspection: { runRoot: root, expectedRoot: root, zeroTests: true },
        invocation,
        exitCode: 0,
        selectionReport,
      });
    // A passing case may itself print a zero-collection diagnostic.
    expect(verify(report)).toEqual({ exitCode: 0, diagnostic: null });
    expect(verify({ ...report, testResults: [] }).diagnostic).toContain(
      'missing focused test files',
    );
    expect(
      verify({ ...report, testResults: [suite, suite], numPassedTests: 2 })
        .diagnostic,
    ).toContain('duplicate');
    expect(
      verify({
        ...report,
        testResults: [{ ...suite, name: path.join(root, 'other.test.ts') }],
      }).diagnostic,
    ).toContain('unexpected');
    expect(verify({ ...report, numPassedTests: 2 }).exitCode).toBe(2);
    expect(
      verify({
        ...report,
        testResults: [
          {
            ...suite,
            assertionResults: [passed, { ...passed, status: 'failed' }],
          },
        ],
      }).exitCode,
    ).toBe(2);
  });

  it('fails actionably when an existing sibling-worktree file collects zero tests', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../..');
    const result = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, 'scripts', 'run-focused-tests.mjs'),
        EXCLUDED_WORKTREE_TEST,
      ],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
      },
    );

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      `existing focused test files collected zero tests under ${repoRoot}`,
    );
    expect(result.stderr).toContain(EXCLUDED_WORKTREE_TEST);
  }, 35_000);

  it('bypasses heavy-check-slot for <= 15 focused files and queues for > 15 focused files', () => {
    const fifteen = Array.from(
      { length: FOCUSED_HEAVY_SLOT_FILE_THRESHOLD },
      (_, index) => `scripts/__tests__/file-${index}.test.ts`,
    );
    expect(countFocusedTestFileArgs(fifteen)).toBe(15);
    expect(
      shouldAcquireHeavyCheckSlotForFocusedRun([
        '--pre-push-verdict',
        '--test-name=suite case',
        ...fifteen,
      ]),
    ).toBe(false);
    expect(
      shouldAcquireHeavyCheckSlotForFocusedRun([
        ...fifteen,
        'scripts/__tests__/file-16.test.ts',
      ]),
    ).toBe(true);

    // Real process boundary with a held host slot and 0ms wait budget.
    const slotDir = path.join(makeTempDir('focused-slot-boundary-'), 'slots');
    mkdirSync(slotDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      slotPath(slotDir, 0),
      JSON.stringify({
        pid: process.pid,
        start: null,
        nonce: 'held-by-test',
        acquiredAt: Date.now(),
        label: 'docs:truth:gate',
      }),
    );
    const slotEnv: NodeJS.ProcessEnv = { ...process.env };
    delete slotEnv.CI;
    delete slotEnv.GITHUB_ACTIONS;
    delete slotEnv[HEAVY_CHECK_HELD_ENV];
    slotEnv.STATION_HEAVY_CHECK_MAX_LOAD = String(Number.MAX_VALUE);
    slotEnv.STATION_HEAVY_CHECK_SLOT_DIR = slotDir;
    slotEnv.STATION_HEAVY_CHECK_SLOTS = '1';
    slotEnv.STATION_HEAVY_CHECK_SLOT_WAIT_MS = '0';

    // Small focused run (1 file) bypasses the held slot and runs immediately.
    const small = runFocusedCli([ELIGIBLE_FOCUSED_TEST], slotEnv);
    expect(small.status, small.stderr).toBe(0);
    expect(small.stderr).not.toContain('waiting for a heavy-check slot');

    // Large focused run (> 15 files) queues for the heavy-check slot and refuses
    // immediately when the slot is held with waitMs=0.
    const large = runFocusedCli(
      Array.from(
        { length: FOCUSED_HEAVY_SLOT_FILE_THRESHOLD + 1 },
        () => ELIGIBLE_FOCUSED_TEST,
      ),
      slotEnv,
    );
    expect(large.status).toBe(1);
    expect(large.stderr).toContain(
      'FAIL: waited 0s for a heavy-check slot for test:focused',
    );
  }, 35_000);
});
