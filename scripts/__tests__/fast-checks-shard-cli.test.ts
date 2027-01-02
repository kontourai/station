import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { runFastChecksShardCli } from '../fast-checks-shard.mjs';
import {
  digestText,
  FAST_CHECKS_PART_JOBS,
  FAST_CHECKS_PLAN_BUDGET_MS,
  FAST_CHECKS_PLAN_KIND,
  FAST_CHECKS_RECEIPT_KIND,
  FAST_CHECKS_SHARD_COUNT,
  sliceFastChecksPlan,
} from '../lib/fast-checks-shards.mjs';
import {
  discoverRelatedTestFiles,
  planChangedVerificationShards,
  planChangedVitestExecutions,
  prepareChangedSelection,
  runChangedVerification,
  runChangedVerificationShard,
  selectChangedVerification,
  vitestExecutionsForGroups,
} from '../run-changed-verification.mjs';
import { buildTestImpactManifest } from '../test-impact-manifest.mjs';
import { listWorkspacePackageManifests } from '../workspace-dependency-provenance.mjs';
import { FIXTURE_TOOLCHAIN_IDENTITY } from './fixtures/verification-toolchain.mjs';
import { runWorkflowShell } from './fixtures/workflow-shell.js';

const root = resolve(import.meta.dirname, '../..');
const makeTempDir = trackTempDirs();
/**
 * The CLI and the only modules its slice, empty-run and aggregate paths may
 * load. Each fixture repository gets a copy and no node_modules, so a path
 * that reached for the selector or any dependency fails with a missing
 * module: ci.yml runs the aggregator, and an empty shard, without
 * `npm run dependencies:ci`.
 */
const DEPENDENCY_FREE_CLI = [
  'scripts/fast-checks-shard.mjs',
  'scripts/lib/fast-checks-shards.mjs',
  'scripts/lib/module-entry.mjs',
];

/** A throwaway Git repository: the CLI reads HEAD for plan identity. */
function repository() {
  const directory = makeTempDir('station-fast-checks-');
  for (const file of DEPENDENCY_FREE_CLI) {
    mkdirSync(join(directory, file, '..'), { recursive: true });
    copyFileSync(join(root, file), join(directory, file));
  }
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: directory, windowsHide: true });
  git('init', '-q');
  git('config', 'user.email', 'fast-checks@test.invalid');
  git('config', 'user.name', 'fast-checks');
  writeFileSync(join(directory, 'README'), 'fixture\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'fixture');
  const head = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: directory,
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
  return { directory, head };
}

function planFor(head: string, files: string[], deferred = false) {
  return {
    schemaVersion: 1,
    kind: FAST_CHECKS_PLAN_KIND,
    base: 'base-sha',
    headSha: head,
    shardCount: FAST_CHECKS_SHARD_COUNT,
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
      // Only what the runner provides; no inherited GitHub context.
      env: { PATH: process.env.PATH ?? '', ...env },
      timeout: 60_000,
      windowsHide: true,
    },
  );
}

const successNeeds = Object.fromEntries([
  ['classify', { result: 'skipped' }],
  ...FAST_CHECKS_PART_JOBS.map((job) => [job, { result: 'success' }]),
]);

/**
 * The aggregator's on-disk inputs, laid out as download-artifact writes
 * them: the plan in one directory, each receipt artifact in its own.
 */
function aggregateFixture({
  files = [
    'a/a.test.ts',
    'a/b.test.ts',
    'a/c.test.ts',
    'a/d.test.ts',
    'a/e.test.ts',
  ],
  receipt = (_index: number, value: Record<string, unknown>) => value,
  omit = [] as number[],
  shardCount = 4,
  deferredLanes = undefined as
    | Array<{ id: string; reasons: string[] }>
    | undefined,
} = {}) {
  const { directory, head } = repository();
  const plan = {
    ...planFor(head, files, files.length === 0),
    shardCount,
    ...(deferredLanes ? { deferredLanes } : {}),
  };
  const planText = `${JSON.stringify(plan, null, 2)}\n`;
  mkdirSync(join(directory, 'plan'));
  writeFileSync(join(directory, 'plan/fast-checks-plan.json'), planText);
  for (let index = 1; index <= shardCount; index += 1) {
    if (omit.includes(index)) continue;
    const slice = sliceFastChecksPlan(plan, {
      index,
      count: shardCount,
    });
    const artifact = join(
      directory,
      `receipts/fast-checks-receipt-${index}-4242-1`,
    );
    mkdirSync(artifact, { recursive: true });
    writeFileSync(
      join(artifact, 'fast-checks-shard-receipt.json'),
      JSON.stringify(
        receipt(index, {
          schemaVersion: 1,
          kind: FAST_CHECKS_RECEIPT_KIND,
          shard: `${index}/${shardCount}`,
          runId: '4242',
          runAttempt: 1,
          headSha: head,
          planSha256: digestText(planText),
          status: slice.files.length ? 'completed' : 'empty',
          passed: true,
          files: slice.files,
          counts: {
            executed: slice.files.length,
            passed: slice.files.length,
            failed: 0,
            infrastructureErrors: 0,
          },
        }),
      ),
    );
  }
  return directory;
}

function aggregate(directory: string, needs: unknown = successNeeds) {
  return cli(['aggregate', '--plan-dir=plan', '--receipts-dir=receipts'], {
    cwd: directory,
    env: { GITHUB_RUN_ID: '4242', NEEDS: JSON.stringify(needs) },
  });
}

describe('fast-checks aggregator exit status (child process)', () => {
  // #5829: a plan above 1,600 files runs 5 to 16 shards, and the required
  // aggregate must accept every one of them.
  test.each([1, 2, 4, 5, 7, 16])(
    'passes with %i planned shards and no artifacts for omitted legs',
    (shardCount) => {
      const result = aggregate(aggregateFixture({ shardCount }));
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('[fast-checks] PASS');
    },
  );

  test.each([0, 1])(
    'omitted runners require a truly empty plan (%i files)',
    (count) => {
      const directory = aggregateFixture({
        files: count ? ['a/a.test.ts'] : [],
        omit: [1, 2, 3, 4],
      });
      const needs = {
        ...successNeeds,
        'fast-checks-plan': { result: 'success', outputs: { empty: 'true' } },
        'fast-checks-shard': { result: 'skipped' },
      };
      const result = aggregate(directory, needs);
      expect(result.status, result.stderr).toBe(count ? 1 : 0);
      if (count)
        expect(result.stderr).toContain(
          'empty-shard admission requires an empty plan',
        );
      else
        expect(result.stdout).toContain(
          'no tests selected; no runner allocated',
        );
    },
  );

  // #1706: an escalated diff deferred ci-fast, ran a narrower set (or
  // nothing), and the required check read exactly like a full run.
  test.each([
    { files: [] as string[], label: 'ran nothing' },
    { files: ['a/a.test.ts', 'a/b.test.ts'], label: 'ran a narrower set' },
  ])(
    'a plan deferred to ci-fast that $label passes only as provisional, naming its owner',
    ({ files }) => {
      const directory = aggregateFixture({
        files,
        deferredLanes: [
          { id: 'ci-fast', reasons: ['escalation: package.json'] },
        ],
        receipt: (_index, value) =>
          value.status === 'completed'
            ? { ...value, status: 'provisional' }
            : value,
      });
      writeFileSync(join(directory, 'github-output'), '');
      const result = cli(
        ['aggregate', '--plan-dir=plan', '--receipts-dir=receipts'],
        {
          cwd: directory,
          env: {
            GITHUB_RUN_ID: '4242',
            GITHUB_ACTIONS: 'true',
            GITHUB_OUTPUT: join(directory, 'github-output'),
            NEEDS: JSON.stringify(successNeeds),
          },
        },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(
        '::warning title=fast-checks is provisional::fast-checks deferred ci-fast: the affected suite did not run in this check; full qualification runs on main and before release',
      );
      expect(result.stdout).toContain('[fast-checks] PASS (provisional):');
      expect(result.stdout).not.toContain('[fast-checks] PASS: ');
      // The marker step the source policy reads keys on this output.
      expect(readFileSync(join(directory, 'github-output'), 'utf8')).toBe(
        'provisional=true\n',
      );
    },
  );

  test('a deferral owned outside fast-checks keeps the plain pass', () => {
    const directory = aggregateFixture({
      files: ['a/a.test.ts'],
      deferredLanes: [
        {
          id: 'verify-e2e-full',
          reasons: ['E2E manifest/spec boundary: tests/e2e/x.spec.ts'],
        },
      ],
      receipt: (_index, value) =>
        value.status === 'completed'
          ? { ...value, status: 'provisional' }
          : value,
    });
    writeFileSync(join(directory, 'github-output'), '');
    const result = cli(
      ['aggregate', '--plan-dir=plan', '--receipts-dir=receipts'],
      {
        cwd: directory,
        env: {
          GITHUB_RUN_ID: '4242',
          GITHUB_ACTIONS: 'true',
          GITHUB_OUTPUT: join(directory, 'github-output'),
          NEEDS: JSON.stringify(successNeeds),
        },
      },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('[fast-checks] PASS: ');
    expect(result.stdout).not.toContain('::warning');
    expect(readFileSync(join(directory, 'github-output'), 'utf8')).toBe('');
  });

  test('refuses a shard that reports completed for a deferred plan', () => {
    const result = aggregate(
      aggregateFixture({
        files: ['a/a.test.ts'],
        deferredLanes: [
          { id: 'ci-fast', reasons: ['escalation: package.json'] },
        ],
      }),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "[fast-checks] FAIL: shard 1/4 reported 'completed' for a plan deferred to ci-fast",
    );
  });

  test('rejects a plan exceeding the sixteen-runner cap', () => {
    const result = aggregate(aggregateFixture({ shardCount: 17 }));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'plan shardCount must be a bounded positive integer',
    );
  });

  test('fails when a shard failed', () => {
    const result = aggregate(
      aggregateFixture({
        receipt: (index, value) =>
          index === 2 ? { ...value, status: 'failed', passed: false } : value,
      }),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("shard 2/4 reported 'failed'");
  });

  test.each(['skipped', 'cancelled', 'failure'])(
    'fails when a shard job was %s, even with every receipt present',
    (outcome) => {
      const result = aggregate(aggregateFixture(), {
        ...successNeeds,
        'fast-checks-shard': { result: outcome },
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        `fast-checks-shard finished '${outcome}'`,
      );
    },
  );

  test('fails when the checkout is not the commit the plan was computed for', () => {
    const directory = aggregateFixture();
    execFileSync(
      'git',
      [
        '-c',
        'user.email=fast-checks@test.invalid',
        '-c',
        'user.name=fast-checks',
        'commit',
        '--allow-empty',
        '-q',
        '-m',
        'moved on',
      ],
      { cwd: directory, windowsHide: true },
    );
    const result = aggregate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /plan was computed for [0-9a-f]{40}, not the checked-out [0-9a-f]{40}/,
    );
  });

  test('fails when a shard left no receipt', () => {
    const result = aggregate(aggregateFixture({ omit: [3] }));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('shard 3/4 left no receipt');
  });

  test('fails when the plan is missing', () => {
    const directory = aggregateFixture();
    rmSync(join(directory, 'plan'), { recursive: true });
    const result = aggregate(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('the fast-checks plan artifact is missing');
  });

  test('fails when the job results are unreadable', () => {
    const result = cli(
      ['aggregate', '--plan-dir=plan', '--receipts-dir=receipts'],
      { cwd: aggregateFixture(), env: { GITHUB_RUN_ID: '4242' } },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("fast-checks-plan finished 'missing'");
  });
});

describe('fast-checks shard runner (child process)', () => {
  test('an empty slice passes explicitly with an empty receipt and loads no dependencies', () => {
    // Two files over four shards: shards 3 and 4 get nothing. The fixture
    // holds only the dependency-free CLI, so a shard that tried to load the
    // selector would fail here on a missing module.
    const { directory, head } = repository();
    const plan = planFor(head, ['a/a.test.ts', 'a/b.test.ts']);
    writeFileSync(join(directory, 'plan.json'), JSON.stringify(plan));
    const output = join(directory, 'github-output');
    const slice = cli(['slice', '--plan=plan.json', '--shard=4/4'], {
      cwd: directory,
      env: { GITHUB_OUTPUT: output },
    });
    expect(slice.status, slice.stderr).toBe(0);
    expect(readFileSync(output, 'utf8')).toBe(
      'empty=true\nrequires-zsh=false\nrequires-chromium=false\n',
    );

    const run = cli(
      ['run', '--plan=plan.json', '--shard=4/4', '--receipt=out/receipt.json'],
      {
        cwd: directory,
        env: { GITHUB_RUN_ID: '4242', GITHUB_RUN_ATTEMPT: '1' },
      },
    );
    expect(run.status, run.stderr).toBe(0);
    const receipt = JSON.parse(
      readFileSync(join(directory, 'out/receipt.json'), 'utf8'),
    );
    expect(receipt).toMatchObject({
      shard: '4/4',
      status: 'empty',
      passed: true,
      files: [],
      headSha: head,
      runId: '4242',
      runAttempt: 1,
      counts: { executed: 0 },
    });
  });

  test('provisions zsh only for slices that run a Linux zsh fixture', () => {
    const { directory, head } = repository();
    const fixtures = [
      ['ops/nightly/macos-build-only-cleanup.test.mjs', true],
      ['scripts/__tests__/installer-tool-output-parsing.test.ts', false],
      ['scripts/__tests__/nightly-android-install.test.ts', true],
      [
        'scripts/__tests__/station-dogfood-reconcile.cutover-matrix-0.test.ts',
        true,
      ],
      [
        'scripts/__tests__/station-dogfood-reconcile.cutover-matrix-1.test.ts',
        true,
      ],
      [
        'scripts/__tests__/station-dogfood-reconcile.cutover-matrix-2.test.ts',
        true,
      ],
      [
        'scripts/__tests__/station-dogfood-reconcile.installer-static-launchd-rollback.test.ts',
        true,
      ],
      [
        'scripts/__tests__/station-dogfood-reconcile/installer-process.test.ts',
        false,
      ],
    ] as const;
    const files = fixtures.map(([file]) => file);
    writeFileSync(
      join(directory, 'plan.json'),
      JSON.stringify({ ...planFor(head, files), shardCount: files.length }),
    );
    for (const [index, [file, requiresZsh]] of fixtures.entries()) {
      const output = join(directory, `github-output-${index}`);
      const slice = cli(
        ['slice', '--plan=plan.json', `--shard=${index + 1}/${files.length}`],
        {
          cwd: directory,
          env: { GITHUB_OUTPUT: output },
        },
      );
      expect(slice.status, slice.stderr).toBe(0);
      expect(readFileSync(output, 'utf8'), file).toBe(
        `empty=false\nrequires-zsh=${requiresZsh}\nrequires-chromium=false\n`,
      );
    }
  });

  test('reports requires-chromium only for slices that touch browser/Playwright tests or helpers', () => {
    const { directory, head } = repository();
    mkdirSync(join(directory, 'src-ui/src/__tests__'), { recursive: true });
    writeFileSync(
      join(directory, 'src-ui/src/__tests__/plain.test.ts'),
      'export const x = 1;\n',
    );
    writeFileSync(
      join(directory, 'src-ui/src/__tests__/direct-pw.test.tsx'),
      "import { chromium } from '@playwright/test';\nexport const b = chromium;\n",
    );
    writeFileSync(
      join(directory, 'src-ui/src/__tests__/helper.ts'),
      "import { chromium } from '@playwright/test';\nexport const launch = () => chromium.launch();\n",
    );
    writeFileSync(
      join(directory, 'src-ui/src/__tests__/via-helper.test.tsx'),
      "import { launch } from './helper.js';\nexport const run = launch;\n",
    );
    const fixtures = [
      ['src-ui/src/__tests__/plain.test.ts', false],
      ['src-ui/src/__tests__/widget.browser.test.tsx', true],
      ['src-ui/src/__tests__/layout.chromium.test.tsx', true],
      ['src-ui/src/__tests__/direct-pw.test.tsx', true],
      ['src-ui/src/__tests__/via-helper.test.tsx', true],
    ] as const;
    const files = fixtures.map(([file]) => file);
    writeFileSync(
      join(directory, 'plan.json'),
      JSON.stringify({ ...planFor(head, files), shardCount: files.length }),
    );
    for (const [index, [file, requiresChromium]] of fixtures.entries()) {
      const output = join(directory, `chromium-output-${index}`);
      const slice = cli(
        ['slice', '--plan=plan.json', `--shard=${index + 1}/${files.length}`],
        {
          cwd: directory,
          env: { GITHUB_OUTPUT: output },
        },
      );
      expect(slice.status, slice.stderr).toBe(0);
      expect(readFileSync(output, 'utf8'), file).toBe(
        `empty=false\nrequires-zsh=false\nrequires-chromium=${requiresChromium}\n`,
      );
    }
  });

  test('refuses a plan computed for another commit with a failing receipt', () => {
    const { directory } = repository();
    writeFileSync(
      join(directory, 'plan.json'),
      JSON.stringify(planFor('b'.repeat(40), ['a/a.test.ts'])),
    );
    const run = cli(
      ['run', '--plan=plan.json', '--shard=1/4', '--receipt=receipt.json'],
      {
        cwd: directory,
        env: { GITHUB_RUN_ID: '4242', GITHUB_RUN_ATTEMPT: '1' },
      },
    );
    expect(run.status).toBe(1);
    expect(
      JSON.parse(readFileSync(join(directory, 'receipt.json'), 'utf8')),
    ).toMatchObject({ status: 'infrastructure_error', passed: false });
  });

  test.each([
    [['run', '--plan=plan.json', '--shard=1/4']],
    [['slice', '--plan=plan.json', '--shard=1/4', '--extra=1']],
    [['bogus']],
  ])('exits 2 on usage %j', (args) => {
    const { directory } = repository();
    expect(cli(args, { cwd: directory }).status).toBe(2);
  });

  test('exits 2 on a shard count that does not match the plan', () => {
    const { directory, head } = repository();
    writeFileSync(
      join(directory, 'plan.json'),
      JSON.stringify(planFor(head, ['a/a.test.ts'])),
    );
    expect(
      cli(['slice', '--plan=plan.json', '--shard=1/2'], { cwd: directory })
        .status,
    ).toBe(2);
  });
});

describe('fast-checks shard runner (in process)', () => {
  function inProcessFixture(files = ['a/a.test.ts', 'a/b.test.ts']) {
    const { directory, head } = repository();
    writeFileSync(
      join(directory, 'plan.json'),
      JSON.stringify(planFor(head, files)),
    );
    return directory;
  }
  const env = {
    GITHUB_RUN_ID: '4242',
    GITHUB_RUN_ATTEMPT: '2',
    npm_execpath: '/npm/bin/npm-cli.js',
  };
  const quiet = { report: () => {}, error: () => {} };

  test('a failing slice writes a failing receipt and exits 1', async () => {
    const cwd = inProcessFixture();
    const runShard = vi.fn(async () => ({
      status: 'failed',
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
      executions: [{ resourceGroup: 'ordinary', exitCode: 1 }],
    }));
    const status = await runFastChecksShardCli(
      ['run', '--plan=plan.json', '--shard=1/4', '--receipt=receipt.json'],
      { cwd, env, runShard, ...quiet },
    );
    expect(status).toBe(1);
    expect(runShard).toHaveBeenCalledWith(
      expect.objectContaining({ fileCount: 2 }),
      {
        groups: [{ resourceGroup: 'ordinary', files: ['a/a.test.ts'] }],
        files: ['a/a.test.ts'],
      },
      expect.objectContaining({ root: cwd }),
    );
    expect(
      JSON.parse(readFileSync(join(cwd, 'receipt.json'), 'utf8')),
    ).toMatchObject({ status: 'failed', passed: false, runAttempt: 2 });
  });

  test('a failing slice annotates each failed test and keeps its reports beside the receipt (#3101 C)', async () => {
    const cwd = inProcessFixture();
    const lines: string[] = [];
    const runShard = vi.fn(
      async (_plan: unknown, _slice: unknown, _options: unknown) => ({
        status: 'failed',
        counts: { executed: 2, passed: 0, failed: 2, infrastructureErrors: 0 },
        executions: [
          {
            resourceGroup: 'ordinary',
            exitCode: 1,
            failedTests: [
              {
                file: 'a/a.test.ts',
                name: 'row, at 390px: wraps',
                excerpt: 'AssertionError: 100% wrapped\n    at a.test.ts:4',
              },
              { file: 'a/a.test.ts', name: 'second', excerpt: 'Error: two' },
            ],
          },
        ],
      }),
    );
    const status = await runFastChecksShardCli(
      ['run', '--plan=plan.json', '--shard=1/4', '--receipt=out/receipt.json'],
      {
        cwd,
        env: { ...env, GITHUB_ACTIONS: 'true' },
        runShard,
        report: (line) => lines.push(String(line)),
        error: () => {},
      },
    );
    expect(status).toBe(1);
    expect(runShard.mock.calls[0][2]).toMatchObject({
      failedReportDir: join(cwd, 'out', 'vitest-reports'),
    });
    expect(lines.filter((line) => line.startsWith('::error'))).toEqual([
      '::error file=a/a.test.ts,title=row%2C at 390px%3A wraps::AssertionError: 100%25 wrapped%0A    at a.test.ts:4\n',
      '::error file=a/a.test.ts,title=second::Error: two\n',
    ]);
  });

  test('a failed shard names each failed test, suite and infrastructure error after its summary line', async () => {
    const cwd = inProcessFixture();
    const lines: string[] = [];
    const status = await runFastChecksShardCli(
      ['run', '--plan=plan.json', '--shard=1/4', '--receipt=receipt.json'],
      {
        cwd,
        env,
        runShard: async () => ({
          status: 'failed',
          counts: {
            executed: 3,
            passed: 1,
            failed: 2,
            infrastructureErrors: 1,
          },
          executions: [
            {
              resourceGroup: 'ordinary',
              exitCode: 1,
              failedTests: [
                {
                  file: 'a/a.test.ts',
                  name: 'counts adds one',
                  excerpt: 'AssertionError: expected 102 to be 103',
                },
                {
                  file: 'a/b.test.ts',
                  name: 'multi\nline name',
                  excerpt: 'Error: two',
                },
              ],
              structuredErrorReport: {
                suites: [
                  {
                    file: 'a/c.test.ts',
                    name: '',
                    errors: [
                      { name: 'Error', message: 'Cannot find module ./gone' },
                    ],
                  },
                ],
              },
            },
            {
              resourceGroup: 'process-heavy',
              exitCode: 1,
              infrastructureError: true,
              error: 'Vitest child terminated by signal SIGKILL',
            },
          ],
        }),
        report: (line) => lines.push(String(line)),
        error: () => {},
      },
    );
    expect(status).toBe(1);
    const text = lines.join('');
    const summary = text.indexOf('[fast-checks] shard 1/4: failed;');
    expect(summary).toBeGreaterThanOrEqual(0);
    expect(text.slice(summary).split('\n').slice(1)).toEqual([
      '[fast-checks] failed tests (2):',
      '  a/a.test.ts > counts adds one',
      '  a/b.test.ts > multi line name',
      '[fast-checks] failed suites (1):',
      '  a/c.test.ts: Error: Cannot find module ./gone',
      '[fast-checks] infrastructure errors (1):',
      '  resource group process-heavy: Vitest child terminated by signal SIGKILL',
      '',
    ]);
    // The receipt is unchanged by the report.
    expect(
      JSON.parse(readFileSync(join(cwd, 'receipt.json'), 'utf8')),
    ).toMatchObject({ status: 'failed', passed: false });
  });

  test('a failed shard bounds its lists and annotations and counts what it leaves out', async () => {
    const cwd = inProcessFixture();
    const lines: string[] = [];
    const failedTests = Array.from({ length: 25 }, (_, index) => ({
      file: `a/t${index}.test.ts`,
      name: `case ${index}`,
      excerpt: `Error: ${index}`,
    }));
    await runFastChecksShardCli(
      ['run', '--plan=plan.json', '--shard=1/4', '--receipt=receipt.json'],
      {
        cwd,
        env: { ...env, GITHUB_ACTIONS: 'true' },
        runShard: async () => ({
          status: 'failed',
          counts: {
            executed: 40,
            passed: 10,
            failed: 30,
            infrastructureErrors: 0,
          },
          executions: [{ resourceGroup: 'ordinary', exitCode: 1, failedTests }],
        }),
        report: (line) => lines.push(String(line)),
        error: () => {},
      },
    );
    const annotations = lines.filter((line) => line.startsWith('::error'));
    // GitHub keeps ten error annotations per step: nine tests and a count.
    expect(annotations).toHaveLength(10);
    expect(annotations[8]).toBe(
      '::error file=a/t8.test.ts,title=case 8::Error: 8\n',
    );
    expect(annotations[9]).toBe(
      '::error title=fast-checks 1/4::16 more failure(s); the shard log lists them after its summary line\n',
    );
    const text = lines.join('');
    expect(text).toContain('[fast-checks] failed tests (30):');
    expect(text).toContain('  a/t19.test.ts > case 19\n');
    expect(text).not.toContain('a/t20.test.ts > case 20');
    expect(text).toContain(
      '  … and 10 more not listed here; see the shard receipt and its retained Vitest reports',
    );
  });

  test('suite and infrastructure failures are annotated with escaped properties', async () => {
    const cwd = inProcessFixture();
    const lines: string[] = [];
    await runFastChecksShardCli(
      ['run', '--plan=plan.json', '--shard=1/4', '--receipt=receipt.json'],
      {
        cwd,
        env: { ...env, GITHUB_ACTIONS: 'true' },
        runShard: async () => ({
          status: 'infrastructure_error',
          counts: {
            executed: 0,
            passed: 0,
            failed: 0,
            infrastructureErrors: 1,
          },
          preparation: {
            phase: 'shard-execution',
            error: 'spawn failed: 100% busy\nsecond line',
          },
          executions: [
            {
              resourceGroup: 'ordinary',
              exitCode: 1,
              structuredErrorReport: {
                suites: [
                  {
                    file: 'a/x,y.test.ts',
                    name: 'setup: db',
                    errors: [{ name: 'Error', message: 'beforeAll failed' }],
                  },
                ],
              },
            },
          ],
        }),
        report: (line) => lines.push(String(line)),
        error: () => {},
      },
    );
    expect(lines.filter((line) => line.startsWith('::error'))).toEqual([
      '::error file=a/x%2Cy.test.ts,title=suite failed%3A setup%3A db::Error: beforeAll failed\n',
      '::error title=fast-checks 1/4 infrastructure error%3A preparation (shard-execution)::spawn failed: 100%25 busy%0Asecond line\n',
    ]);
    expect(lines.join('')).toContain(
      '[fast-checks] infrastructure errors (1):\n  preparation (shard-execution): spawn failed: 100% busy\n',
    );
  });

  test('a passing shard prints no failure block', async () => {
    const cwd = inProcessFixture();
    const lines: string[] = [];
    await runFastChecksShardCli(
      ['run', '--plan=plan.json', '--shard=1/4', '--receipt=receipt.json'],
      {
        cwd,
        env,
        runShard: async () => ({
          status: 'completed',
          counts: {
            executed: 1,
            passed: 1,
            failed: 0,
            infrastructureErrors: 0,
          },
          executions: [{ resourceGroup: 'ordinary', exitCode: 0 }],
        }),
        report: (line) => lines.push(String(line)),
        error: () => {},
      },
    );
    expect(lines.join('')).not.toContain('[fast-checks] failed');
  });

  test('annotations are workflow commands only on GitHub Actions', async () => {
    const cwd = inProcessFixture();
    const lines: string[] = [];
    await runFastChecksShardCli(
      ['run', '--plan=plan.json', '--shard=1/4', '--receipt=receipt.json'],
      {
        cwd,
        env,
        runShard: async () => ({
          status: 'failed',
          counts: {
            executed: 1,
            passed: 0,
            failed: 1,
            infrastructureErrors: 0,
          },
          executions: [
            {
              resourceGroup: 'ordinary',
              exitCode: 1,
              failedTests: [{ file: 'a/a.test.ts', name: 'x', excerpt: 'y' }],
            },
          ],
        }),
        report: (line) => lines.push(String(line)),
        error: () => {},
      },
    );
    expect(lines.some((line) => line.startsWith('::error'))).toBe(false);
  });

  test('a non-empty shard refuses to run outside its npm entry (review F1)', async () => {
    const cwd = inProcessFixture();
    const runShard = vi.fn();
    const { npm_execpath: _npm, ...withoutNpm } = env;
    expect(
      await runFastChecksShardCli(
        ['run', '--plan=plan.json', '--shard=1/4', '--receipt=receipt.json'],
        { cwd, env: withoutNpm, runShard, ...quiet },
      ),
    ).toBe(2);
    expect(runShard).not.toHaveBeenCalled();
  });

  test('a serial shard can finish after fifteen minutes but still aborts at twenty', async () => {
    const cwd = inProcessFixture();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let entered!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const runShard = vi.fn(
        (_plan, _slice, { signal }) =>
          new Promise((resolvePromise) => {
            entered();
            const completed = () =>
              resolvePromise({
                status: 'completed',
                counts: {
                  executed: 1,
                  passed: 1,
                  failed: 0,
                  infrastructureErrors: 0,
                },
                executions: [{ resourceGroup: 'ordinary', exitCode: 0 }],
              });
            signal.addEventListener('abort', completed);
            setTimeout(completed, 16 * 60_000);
          }),
      );
      const result = runFastChecksShardCli(
        ['run', '--plan=plan.json', '--shard=1/4', '--receipt=receipt.json'],
        { cwd, env, runShard, ...quiet },
      );
      await started;
      await vi.advanceTimersByTimeAsync(16 * 60_000);
      expect(await result).toBe(0);

      let enteredStall!: () => void;
      const stallStarted = new Promise<void>((resolve) => {
        enteredStall = resolve;
      });
      const stalled = vi.fn(
        (_plan, _slice, { signal }) =>
          new Promise((resolvePromise) => {
            enteredStall();
            signal.addEventListener('abort', () =>
              resolvePromise({
                status: 'completed',
                counts: {
                  executed: 1,
                  passed: 1,
                  failed: 0,
                  infrastructureErrors: 0,
                },
              }),
            );
          }),
      );
      const expired = runFastChecksShardCli(
        ['run', '--plan=plan.json', '--shard=1/4', '--receipt=receipt.json'],
        { cwd, env, runShard: stalled, ...quiet },
      );
      await stallStarted;
      await vi.advanceTimersByTimeAsync(20 * 60_000 - 1);
      expect(stalled.mock.calls[0][2].signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await expired).toBe(1);
      expect(
        JSON.parse(readFileSync(join(cwd, 'receipt.json'), 'utf8')).status,
      ).toBe('infrastructure_error');
    } finally {
      vi.useRealTimers();
    }
  });

  test('a shard that outlives its budget is aborted and fails', async () => {
    const cwd = inProcessFixture();
    const status = await runFastChecksShardCli(
      ['run', '--plan=plan.json', '--shard=1/4', '--receipt=receipt.json'],
      {
        cwd,
        env,
        deadlineMs: 20,
        runShard: (_plan, _slice, { signal }) =>
          new Promise((resolvePromise) =>
            signal.addEventListener('abort', () =>
              resolvePromise({
                status: 'completed',
                counts: {
                  executed: 1,
                  passed: 1,
                  failed: 0,
                  infrastructureErrors: 0,
                },
              }),
            ),
          ),
        ...quiet,
      },
    );
    expect(status).toBe(1);
    expect(
      JSON.parse(readFileSync(join(cwd, 'receipt.json'), 'utf8')).status,
    ).toBe('infrastructure_error');
  });

  test('a shard runner that throws still leaves a failing receipt', async () => {
    const cwd = inProcessFixture();
    const status = await runFastChecksShardCli(
      ['run', '--plan=plan.json', '--shard=2/4', '--receipt=receipt.json'],
      {
        cwd,
        env,
        runShard: async () => {
          throw new Error('vitest could not start');
        },
        ...quiet,
      },
    );
    expect(status).toBe(1);
    expect(
      JSON.parse(readFileSync(join(cwd, 'receipt.json'), 'utf8')),
    ).toMatchObject({
      status: 'infrastructure_error',
      preparation: { error: 'vitest could not start' },
    });
  });
});

describe('fast-checks shard execution verdicts', () => {
  // Real test files, so the path validation runs as it does in CI; the Vitest
  // child is replaced by a reporter fixture.
  const slice = {
    groups: [
      {
        resourceGroup: 'ordinary',
        files: ['scripts/__tests__/fast-checks-shards.test.ts'],
      },
    ],
    files: ['scripts/__tests__/fast-checks-shards.test.ts'],
  };
  const report = (failed: number, total = 2) =>
    JSON.stringify({
      numTotalTestSuites: 1,
      numTotalTests: total,
      numPassedTests: total - failed,
      numFailedTests: failed,
      testResults: [
        { name: resolve(root, slice.files[0]), assertionResults: [] },
      ],
    });
  const boundExecution = () => ({
    env: { STATION_VERIFICATION_HISTORY_REF: 'f'.repeat(40) },
  });
  const fakeRun = (status: number, contents: string) =>
    vi.fn(async (_command: string, args: string[], _options?: unknown) => {
      const output = args.find((arg) => arg.startsWith('--outputFile='));
      if (output) writeFileSync(output.slice('--outputFile='.length), contents);
      return { status, launch: { started: true } };
    });

  test.each([
    ['a passing slice', 0, report(0), false, 'completed'],
    ['a passing slice of a deferred plan', 0, report(0), true, 'provisional'],
    ['a failing slice', 1, report(1), false, 'failed'],
    [
      'a slice whose child failed with green JSON',
      1,
      report(0),
      false,
      'failed',
    ],
    ['a slice that executed nothing', 0, report(0, 0), false, 'parser_error'],
    ['a failed child with no test results', 1, report(0, 0), false, 'failed'],
  ])('reports %s', async (_name, status, contents, deferred, expected) => {
    const result = await runChangedVerificationShard(
      {
        deferredLanes: deferred ? [{ id: 'test-full', reasons: [] }] : [],
      },
      slice,
      {
        root,
        run: fakeRun(status, contents),
        vitestPath: 'vitest.mjs',
        prepareExecution: boundExecution,
      },
    );
    expect(result.status).toBe(expected);
  });

  describe('a slice of three resource groups', () => {
    const heavy = 'scripts/__tests__/fast-checks-shard-cli.test.ts';
    const matrix =
      'scripts/__tests__/station-dogfood-reconcile.cutover-matrix-0.test.ts';
    const groups = [
      ...slice.groups,
      { resourceGroup: 'process-heavy', files: [heavy] },
      { resourceGroup: 'dogfood-reconcile', files: [matrix] },
    ];
    const reportFor = (file: string, failed: number) =>
      JSON.stringify({
        numTotalTestSuites: 1,
        numTotalTests: 2,
        numPassedTests: 2 - failed,
        numFailedTests: failed,
        testResults: [{ name: resolve(root, file), assertionResults: [] }],
      });

    /** `children` answers for each group's Vitest child by the file it is given. */
    async function runGroups(
      children: Record<string, { failed: number; signal?: string }>,
    ) {
      const { directory, head } = repository();
      writeFileSync(
        join(directory, 'plan.json'),
        JSON.stringify({
          ...planFor(head, [...slice.files, heavy, matrix]),
          shardCount: 1,
          groups,
        }),
      );
      const started: string[] = [];
      const run = vi.fn(async (_command: string, args: string[]) => {
        const file = Object.keys(children).find((candidate) =>
          args.includes(`./${candidate}`),
        )!;
        started.push(file);
        const progress = args.filter((arg) =>
          arg.endsWith('vitest-process-progress.mjs'),
        );
        expect(progress).toHaveLength(
          file === heavy && process.platform !== 'win32' ? 1 : 0,
        );
        const { failed, signal } = children[file];
        if (signal) return { status: null, signal, launch: { started: true } };
        const output = args.find((arg) => arg.startsWith('--outputFile='))!;
        writeFileSync(
          output.slice('--outputFile='.length),
          reportFor(file, failed),
        );
        return { status: failed ? 1 : 0, launch: { started: true } };
      });
      const lines: string[] = [];
      const status = await runFastChecksShardCli(
        ['run', '--plan=plan.json', '--shard=1/1', '--receipt=receipt.json'],
        {
          cwd: directory,
          report: (line) => lines.push(String(line)),
          env: {
            GITHUB_RUN_ID: '4242',
            GITHUB_RUN_ATTEMPT: '1',
            npm_execpath: '/npm/bin/npm-cli.js',
          },
          runShard: (selected, group, options) =>
            runChangedVerificationShard(selected, group, {
              ...options,
              root,
              run,
              vitestPath: 'vitest.mjs',
              prepareExecution: boundExecution,
            }),
        },
      );
      return {
        status,
        started,
        summary: lines.find((line) => line.includes('test(s) executed')),
        receipt: JSON.parse(
          readFileSync(join(directory, 'receipt.json'), 'utf8'),
        ),
      };
    }

    test.skipIf(process.platform === 'win32')(
      'streams progress from the real process-heavy Vitest child and preserves its verdict',
      async () => {
        const directory = realpathSync(makeTempDir('station-shard-progress-'));
        const file = 'example.test.ts';
        symlinkSync(
          join(root, 'node_modules'),
          join(directory, 'node_modules'),
        );
        writeFileSync(
          join(directory, file),
          'import { test, expect } from "vitest"; test("sample", () => expect(2 + 2).toBe(4));\n',
        );
        const files = [file];
        const output = vi.spyOn(process.stderr, 'write');
        try {
          const result = await runChangedVerificationShard(
            { deferredLanes: [] },
            { files, groups: [{ resourceGroup: 'process-heavy', files }] },
            {
              root: directory,
              assertDependencyProvenance: () => {},
              vitestPath: join(root, 'node_modules/vitest/vitest.mjs'),
              prepareExecution: () => ({ env: { ...process.env } }),
            },
          );
          expect(result.status).toBe('completed');
          expect(result.counts.executed).toBe(1);
          const lines = output.mock.calls
            .map(([part]) => String(part))
            .filter((line) => line.startsWith('[process-heavy]'));
          expect(lines).toEqual([
            '[process-heavy] start example.test.ts\n',
            expect.stringMatching(
              /^\[process-heavy\] end example\.test\.ts \d+ms\n$/,
            ),
          ]);
        } finally {
          output.mockRestore();
        }
      },
    );

    test('a test failure does not keep the groups after it from running', async () => {
      const result = await runGroups({
        [slice.files[0]]: { failed: 1 },
        [heavy]: { failed: 2 },
        [matrix]: { failed: 0 },
      });
      expect(result.status).toBe(1);
      expect(result.started).toEqual([slice.files[0], heavy, matrix]);
      expect(result.receipt).toMatchObject({
        status: 'failed',
        filesRun: 3,
        groupsNotRun: [],
        counts: { executed: 6, passed: 3, failed: 3 },
      });
      expect(result.summary).toBe(
        '[fast-checks] shard 1/1: failed; 3 file(s), 6 test(s) executed, 3 failed\n',
      );
    });

    test('a killed child ends the slice, and the summary and receipt name what has no result', async () => {
      const result = await runGroups({
        [slice.files[0]]: { failed: 1 },
        [heavy]: { failed: 0, signal: 'SIGKILL' },
        [matrix]: { failed: 0 },
      });
      expect(result.status).toBe(1);
      expect(result.started).toEqual([slice.files[0], heavy]);
      expect(result.receipt).toMatchObject({
        status: 'infrastructure_error',
        files: [slice.files[0], heavy, matrix],
        filesRun: 1,
        groupsNotRun: [
          {
            resourceGroup: 'process-heavy',
            files: 1,
            reason: 'no complete result',
          },
          {
            resourceGroup: 'dogfood-reconcile',
            files: 1,
            reason: 'not started',
          },
        ],
      });
      expect(result.summary).toContain(
        'infrastructure_error; 1 of 3 file(s) (not run: process-heavy, 1 file(s), no complete result; dogfood-reconcile, 1 file(s), not started), 2 test(s) executed, 1 failed',
      );
    });
  });

  test('a skipped group after a passing group leaves a failing receipt even on a deferred plan', async () => {
    const { directory, head } = repository();
    const matrix =
      'scripts/__tests__/station-dogfood-reconcile.cutover-matrix-0.test.ts';
    const plan = {
      ...planFor(head, [...slice.files, matrix], true),
      shardCount: 1,
      groups: [
        ...slice.groups,
        { resourceGroup: 'dogfood-reconcile', files: [matrix] },
      ],
    };
    writeFileSync(join(directory, 'plan.json'), JSON.stringify(plan));
    const skipped = JSON.stringify({
      numTotalTestSuites: 1,
      numTotalTests: 13,
      numPassedTests: 0,
      numFailedTests: 0,
      numPendingTests: 13,
      testResults: [{ name: resolve(root, matrix), assertionResults: [] }],
    });
    const run = fakeRun(0, skipped).mockImplementationOnce(
      fakeRun(0, report(0)),
    );
    const lines: string[] = [];
    const status = await runFastChecksShardCli(
      ['run', '--plan=plan.json', '--shard=1/1', '--receipt=receipt.json'],
      {
        cwd: directory,
        report: (line) => lines.push(String(line)),
        env: {
          GITHUB_RUN_ID: '4242',
          GITHUB_RUN_ATTEMPT: '1',
          npm_execpath: '/npm/bin/npm-cli.js',
        },
        runShard: (selected, group, options) =>
          runChangedVerificationShard(selected, group, {
            ...options,
            root,
            run,
            vitestPath: 'vitest.mjs',
            prepareExecution: boundExecution,
          }),
      },
    );
    expect(status).toBe(1);
    const receipt = JSON.parse(
      readFileSync(join(directory, 'receipt.json'), 'utf8'),
    );
    expect(receipt).toMatchObject({
      status: 'parser_error',
      passed: false,
      counts: { executed: 2, passed: 2 },
      executions: [
        { resourceGroup: 'ordinary' },
        {
          resourceGroup: 'dogfood-reconcile',
          empty: true,
          error: expect.stringContaining(
            'executed zero of 13 selected test(s) (13 skipped, 0 todo)',
          ),
        },
      ],
    });
    expect(lines.join('')).toContain(
      'resource group dogfood-reconcile: Vitest executed zero of 13',
    );
    const saved = receipt.executions[1].retainedReports.find(
      (artifact: { path: string }) => !artifact.path.endsWith('.errors.json'),
    );
    expect(
      JSON.parse(readFileSync(resolve(root, saved.path), 'utf8')),
    ).toMatchObject({
      numPendingTests: 13,
      numPassedTests: 0,
    });
  });

  test.each([
    ['substituted', ['scripts/__tests__/changed-verification.test.ts']],
    ['duplicate', [slice.files[0], slice.files[0]]],
    ['missing identities', []],
    ['outside checkout', [resolve(root, '../outside.test.ts')]],
  ])(
    'rejects %s suite identities despite passing counts',
    async (_name, names) => {
      const contents = JSON.stringify({
        numTotalTestSuites: 1,
        numTotalTests: 2,
        numPassedTests: 2,
        numFailedTests: 0,
        testResults: names.map((name) => ({ name, assertionResults: [] })),
      });
      const result = await runChangedVerificationShard(
        { deferredLanes: [] },
        slice,
        {
          root,
          run: fakeRun(0, contents),
          vitestPath: 'vitest.mjs',
          prepareExecution: boundExecution,
        },
      );
      expect(result.status).toBe('parser_error');
      expect(result.executions[0].error).toContain('suite identities');
    },
  );

  test('compares the complete planned group, including equal-count substitution', async () => {
    const files = [
      slice.files[0],
      'scripts/__tests__/changed-verification.test.ts',
    ];
    const group = { groups: [{ resourceGroup: 'ordinary', files }], files };
    const execute = async (names: string[]) =>
      runChangedVerificationShard({ deferredLanes: [] }, group, {
        root,
        run: fakeRun(
          0,
          JSON.stringify({
            numTotalTestSuites: 2,
            numTotalTests: 2,
            numPassedTests: 2,
            numFailedTests: 0,
            testResults: names.map((name) => ({ name, assertionResults: [] })),
          }),
        ),
        vitestPath: 'vitest.mjs',
        prepareExecution: boundExecution,
      });
    expect(
      (await execute([resolve(root, files[1]), `./${files[0]}`])).status,
    ).toBe('completed');
    const substituted = await execute([
      files[0],
      'scripts/__tests__/unplanned.test.ts',
    ]);
    expect(substituted.status).toBe('parser_error');
    expect(substituted.executions[0].error).toContain('suite identities');
    const duplicate = await execute([files[0], files[0]]);
    expect(duplicate.status).toBe('parser_error');
    expect(duplicate.executions[0].error).toContain('suite identities');
  });

  test('keeps the redacted JSON report of a failing slice, and nothing for a passing one (#3101 C)', async () => {
    const directory = makeTempDir('station-fast-checks-reports-');
    const failing = join(directory, 'failing');
    const contents = JSON.stringify({
      numTotalTestSuites: 1,
      numTotalTests: 1,
      numPassedTests: 0,
      numFailedTests: 1,
      testResults: [
        {
          name: 'x',
          message: `token ghp_${'A'.repeat(36)} leaked`,
          assertionResults: [],
        },
      ],
    });
    const failed = await runChangedVerificationShard(
      { deferredLanes: [] },
      slice,
      {
        root,
        run: fakeRun(1, contents),
        vitestPath: 'vitest.mjs',
        prepareExecution: boundExecution,
        failedReportDir: failing,
      },
    );
    const retained = failed.executions[0].retainedReports.find(
      (artifact: { path: string; sha256: string }) =>
        !artifact.path.endsWith('.errors.json'),
    );
    expect(retained).toBeDefined();
    const kept = readFileSync(resolve(root, retained!.path), 'utf8');
    expect(digestText(kept)).toBe(retained!.sha256);
    expect(kept).toContain('numFailedTests');
    expect(kept).toContain('[REDACTED]');
    expect(kept).not.toContain('ghp_');

    const passing = join(directory, 'passing');
    await runChangedVerificationShard({ deferredLanes: [] }, slice, {
      root,
      run: fakeRun(0, report(0)),
      vitestPath: 'vitest.mjs',
      prepareExecution: boundExecution,
      failedReportDir: passing,
    });
    expect(() => readdirSync(passing)).toThrow();
  });

  test('runs the dependency provenance preflight before any Vitest child', async () => {
    const run = fakeRun(0, report(0));
    await expect(
      runChangedVerificationShard({ deferredLanes: [] }, slice, {
        root,
        run,
        vitestPath: 'vitest.mjs',
        assertDependencyProvenance: () => {
          throw new Error('workspace package resolves outside this tree');
        },
      }),
    ).rejects.toThrow('workspace package resolves outside this tree');
    expect(run).not.toHaveBeenCalled();
  });

  test('runs no child when the execution preparation refuses (stale install)', async () => {
    const run = fakeRun(0, report(0));
    await expect(
      runChangedVerificationShard({ deferredLanes: [] }, slice, {
        root,
        run,
        vitestPath: 'vitest.mjs',
        prepareExecution: () => {
          throw new Error('environment-stale: node_modules does not match');
        },
      }),
    ).rejects.toThrow('environment-stale');
    expect(run).not.toHaveBeenCalled();
  });

  test('runs each file under its resource group profile, in the prepared environment', async () => {
    const run = fakeRun(0, report(0));
    await runChangedVerificationShard({ deferredLanes: [] }, slice, {
      root,
      run,
      vitestPath: 'vitest.mjs',
      prepareExecution: boundExecution,
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][2]).toMatchObject({
      env: { STATION_VERIFICATION_HISTORY_REF: 'f'.repeat(40) },
    });
    expect(run.mock.calls[0][1]).toEqual(
      expect.arrayContaining([
        'vitest.mjs',
        'run',
        './scripts/__tests__/fast-checks-shards.test.ts',
      ]),
    );
  });
});

describe('sharding a real selection', () => {
  // Repository discovery prepares the fixture; this test checks plan parity.
  const manifest = buildTestImpactManifest({ root });

  test('the shards together run exactly the unsharded plan, with no duplicates', async () => {
    // Every tracked scripts test, as a real diff that touched them all: real
    // manifest routing, the real resource partition (ordinary, process-heavy
    // and the serial groups), no stubbed file list. Changed test files are
    // explicit targets, so no discovery child is needed.
    const paths = execFileSync(
      'git',
      ['ls-files', 'scripts/__tests__/*.test.ts'],
      { cwd: root, encoding: 'utf8', windowsHide: true },
    )
      .trim()
      .split('\n')
      // A test whose own edge defers to a lane would make the whole diff a
      // deferred, explicit-only selection; keep the ones that route cleanly.
      .filter(
        (path) =>
          selectChangedVerification(
            [path],
            manifest as Parameters<typeof selectChangedVerification>[1],
          ).lanes.length === 0,
      );
    expect(paths.length).toBeGreaterThan(100);
    const changedPathsFn = () => ({ mergeBase: 'HEAD', paths });
    const plan = await planChangedVerificationShards('HEAD', {
      root,
      changedPathsFn,
      headSha: 'c'.repeat(40),
      shardCount: FAST_CHECKS_SHARD_COUNT,
    });
    expect(plan.deferredLanes).toEqual([]);
    expect(plan.fileCount).toBe(paths.length);
    expect(plan.groups.map((group) => group.resourceGroup)).toEqual(
      expect.arrayContaining([
        'ordinary',
        'process-heavy',
        'process-exclusive',
      ]),
    );

    const { executionSelection } = prepareChangedSelection('HEAD', {
      root,
      changedPathsFn,
    });
    const unsharded = await planChangedVitestExecutions(
      root,
      executionSelection,
      { vitestPath: 'vitest.mjs' },
    );
    // Each file with the resource profile (group and worker flags) it runs
    // under, so a shard that ran a file under another profile also fails.
    const profiled = (
      executions: Array<{ resourceGroup: string; command: string[] }>,
    ) =>
      executions.flatMap((execution) => {
        const flags = execution.command
          .filter((argument) => argument.startsWith('--'))
          .join(' ');
        return execution.command
          .filter((argument) => argument.startsWith('./'))
          .map((file) => `${execution.resourceGroup} ${flags} ${file}`);
      });
    const expected = profiled(unsharded);
    expect(expected).toHaveLength(paths.length);

    for (let count = 1; count <= 8; count += 1) {
      const sharded = Array.from({ length: count }, (_, offset) =>
        profiled(
          vitestExecutionsForGroups(
            sliceFastChecksPlan(plan, { index: offset + 1, count }).groups,
            { kind: 'shard', vitest: 'vitest.mjs' },
          ),
        ),
      ).flat();
      expect(new Set(sharded).size, `count ${count}`).toBe(sharded.length);
      expect([...sharded].sort(), `count ${count}`).toEqual(
        [...expected].sort(),
      );
    }
    // Deterministic: a round-tripped plan slices identically.
    const roundTripped = JSON.parse(JSON.stringify(plan));
    for (let index = 1; index <= FAST_CHECKS_SHARD_COUNT; index += 1)
      expect(
        sliceFastChecksPlan(roundTripped, {
          index,
          count: FAST_CHECKS_SHARD_COUNT,
        }),
      ).toEqual(
        sliceFastChecksPlan(plan, { index, count: FAST_CHECKS_SHARD_COUNT }),
      );
  });
});

describe('aggregate part-result enforcement in ci.yml (child process)', () => {
  type Step = { id?: string; name?: string; run?: string };
  const jobs = (
    load(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')) as {
      jobs: Record<string, { steps: Step[] }>;
    }
  ).jobs;
  const partResultsRun = jobs['fast-checks'].steps.find(
    (step) => step.name === 'Require every fast-checks part job to succeed',
  )?.run;

  /** GitHub's default `run` shell: bash --noprofile --norc -eo pipefail. */
  function bash(
    script: string | undefined,
    cwd: string,
    env: Record<string, string>,
  ) {
    if (!script) throw new Error('ci.yml step not found');
    return runWorkflowShell(script, cwd, env, 30_000);
  }

  const needs = (
    results: Partial<{
      plan: string;
      empty: string;
      shard: string;
      statics: string;
      journeys: string;
      heavy: string;
      admitted: string;
      fullChecks: string;
    }> = {},
  ) => ({
    classify: { result: 'skipped', outputs: {} },
    'pr-admission': {
      result: 'success',
      outputs: {
        admitted: results.admitted ?? 'true',
        heavy: results.heavy ?? 'true',
        'full-checks': results.fullChecks ?? 'false',
      },
    },
    'fast-checks-plan': {
      result: results.plan ?? 'success',
      outputs: { empty: results.empty ?? 'false' },
    },
    'fast-checks-shard': { result: results.shard ?? 'success', outputs: {} },
    'fast-checks-statics': {
      result: results.statics ?? 'success',
      outputs: {},
    },
    'fast-checks-journeys': {
      result: results.journeys ?? 'skipped',
      outputs: {},
    },
  });
  const aggregateReason = 'The Ubuntu aggregate step requires Bash and jq.';
  const partResults = (value: unknown, event = 'pull_request_target') =>
    bash(partResultsRun, root, {
      NEEDS: JSON.stringify(value),
      EVENT: event,
    }).status;

  test('slim PR inner loop requires plan, shards and statics, and allows skipped journeys', (ctx) => {
    ctx.skip(process.platform === 'win32', aggregateReason);
    expect(partResults(needs({ journeys: 'skipped' }))).toBe(0);
    expect(partResults(needs({ journeys: 'success' }))).toBe(0);
    for (const journeys of ['failure', 'cancelled'])
      expect(partResults(needs({ journeys })), journeys).toBe(1);
    for (const shard of ['skipped', 'cancelled', 'failure'])
      expect(partResults(needs({ shard })), shard).toBe(1);
  });

  test('empty plan allows skipped shards while requiring plan and statics', (ctx) => {
    ctx.skip(process.platform === 'win32', aggregateReason);
    expect(partResults(needs({ empty: 'true', shard: 'skipped' }))).toBe(0);
    expect(
      partResults(
        needs({ empty: 'true', shard: 'skipped', statics: 'failure' }),
      ),
    ).toBe(1);
  });

  test('merge_group, push, workflow_dispatch and full-checks PRs require journeys to succeed', (ctx) => {
    ctx.skip(process.platform === 'win32', aggregateReason);
    for (const event of ['merge_group', 'push', 'workflow_dispatch']) {
      expect(partResults(needs({ journeys: 'success' }), event), event).toBe(0);
      expect(partResults(needs({ journeys: 'skipped' }), event), event).toBe(1);
    }
    expect(
      partResults(needs({ fullChecks: 'true', journeys: 'success' })),
    ).toBe(0);
    expect(
      partResults(needs({ fullChecks: 'true', journeys: 'skipped' })),
    ).toBe(1);
  });

  test('zero-compute deferred PR runs require plan, shards, statics and journeys all skipped', (ctx) => {
    ctx.skip(process.platform === 'win32', aggregateReason);
    const deferred = {
      heavy: 'false',
      plan: 'skipped',
      shard: 'skipped',
      statics: 'skipped',
      journeys: 'skipped',
    };
    expect(partResults(needs(deferred))).toBe(0);
    expect(partResults(needs({ ...deferred, plan: 'success' }))).toBe(1);
    expect(partResults(needs({ ...deferred, statics: 'success' }))).toBe(1);
  });
});

describe('plan-level empty-discovery escalation (#2709 review F2)', () => {
  test('a committed file nothing imports defers the plan to test-full, as the unsharded lane exits 3', {
    // The plan step's budget, which discovery may now use, plus the
    // unsharded run and the fixture worktree.
    timeout: FAST_CHECKS_PLAN_BUDGET_MS + 60_000,
  }, async () => {
    // A disposable worktree at HEAD with one committed orphan module, so
    // the diff is a real `git diff` and discovery is the real Vitest graph.
    const worktree = join(makeTempDir('station-fast-checks-orphan-'), 'wt');
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
      }).trim();
    // Outside the try: a failed add has nothing to remove, and its own error
    // surfaces unmasked.
    git(root, 'worktree', 'add', '--detach', worktree, 'HEAD');
    let failure: unknown;
    try {
      // A directory of links, not one link: `node_modules/` is ignored only
      // as a directory, so the diff stays exactly the committed file.
      mkdirSync(join(worktree, 'node_modules'));
      for (const entry of readdirSync(join(root, 'node_modules')))
        symlinkSync(
          join(root, 'node_modules', entry),
          join(worktree, 'node_modules', entry),
        );
      // Tooling changes intentionally select supplemental documentation suites.
      const orphan = 'src-server/fast-checks-orphan-fixture.mjs';
      writeFileSync(join(worktree, orphan), 'export const orphan = 1;\n');
      git(worktree, 'add', orphan);
      git(
        worktree,
        '-c',
        'user.email=fast-checks@test.invalid',
        '-c',
        'user.name=fast-checks',
        'commit',
        '-q',
        '-m',
        'test: orphan fixture',
      );
      const headSha = git(worktree, 'rev-parse', 'HEAD');
      // Workspace packages link to the primary checkout on purpose; the
      // provenance preflight would (correctly) refuse that tree.
      const assertDependencyProvenance = () => ({
        repositoryRoot: worktree,
        packages: [],
      });
      let discovered: string[] | undefined;

      // #2855: discovery gets the plan step's own budget, as the plan command
      // gives it, not the old fixed 60s that a loaded host outlasts.
      const discoveryDeadlineAt = Date.now() + FAST_CHECKS_PLAN_BUDGET_MS;
      const plan = await planChangedVerificationShards('HEAD~1', {
        root: worktree,
        headSha,
        assertDependencyProvenance,
        discoveryDeadlineAt,
        discoverRelatedFiles: async (
          discoveryRoot: string,
          paths: string[],
          options?: { base?: string },
        ) => {
          discovered = await discoverRelatedTestFiles(discoveryRoot, paths, {
            ...options,
            deadlineAt: discoveryDeadlineAt,
          });
          return discovered;
        },
      });
      expect(discovered).toEqual([]);
      expect(plan.changedPathCount).toBe(1);
      expect(plan.groups).toEqual([]);
      expect(plan.fileCount).toBe(0);
      expect(plan.emptyRelatedSelection?.relatedPaths).toEqual([orphan]);
      expect(plan.deferredLanes).toEqual([
        {
          id: 'test-full',
          reasons: [expect.stringContaining(`no related suites for ${orphan}`)],
        },
      ]);

      // The unsharded lane on the same diff and discovery answer: exit 3.
      const unsharded = await runChangedVerification(['--base=HEAD~1'], {
        root: worktree,
        assertDependencyProvenance,
        discoverRelatedFiles: async () => discovered ?? [],
        collectProvenance: () => ({
          repositoryId: 'd'.repeat(64),
          worktree,
          headSha,
          workspaceDigest: 'b'.repeat(64),
          environmentDigest: 'e'.repeat(64),
          dependencyDigest: 'c'.repeat(64),
          nodeVersion: process.version,
          toolchain: 'npm@fixture',
          toolchainIdentity: FIXTURE_TOOLCHAIN_IDENTITY,
          platform: process.platform,
          arch: process.arch,
        }),
        writeReceipt: vi.fn(),
      } as unknown as Parameters<typeof runChangedVerification>[1]);
      expect(unsharded.exitCode).toBe(3);
      expect(
        unsharded.selection.lanes.map((lane: { id: string }) => lane.id),
      ).toEqual(plan.deferredLanes.map((lane: { id: string }) => lane.id));
    } catch (error) {
      failure = error;
    }
    // Review nit: a failing cleanup must not replace the test's own error.
    try {
      git(root, 'worktree', 'remove', '--force', worktree);
    } catch (cleanupError) {
      if (failure === undefined) throw cleanupError;
    }
    if (failure !== undefined) throw failure;
  });
});

describe("a real shard run inherits the lane coordinator's bindings (review H1)", () => {
  test('a test in a shard sees STATION_VERIFICATION_HISTORY_REF equal to the head, not origin/main', {
    timeout: 180_000,
  }, () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
    // A git-ignored directory Vitest still collects from, so the probe is a
    // real selected test without touching tracked files.
    const probeDir = join(
      root,
      'test-results',
      `fast-checks-history-probe-${process.pid}-${Date.now()}`,
    );
    mkdirSync(probeDir, { recursive: true });
    try {
      const probe = `test-results/${basename(probeDir)}/history-ref.probe.test.ts`;
      const observed = join(probeDir, 'observed.json');
      writeFileSync(
        join(root, probe),
        [
          "import { writeFileSync } from 'node:fs';",
          "import { test } from 'vitest';",
          "test('observes the verification history ref', () => {",
          '  const out = process.env.FAST_CHECKS_PROBE_OUT;',
          '  if (!out) return;',
          '  writeFileSync(out, JSON.stringify({ ref: process.env.STATION_VERIFICATION_HISTORY_REF ?? null }));',
          '});',
          '',
        ].join('\n'),
      );
      const planPath = join(probeDir, 'plan.json');
      writeFileSync(planPath, JSON.stringify(planFor(head, [probe])));
      const env: Record<string, string | undefined> = {
        ...process.env,
        GITHUB_RUN_ID: '4242',
        GITHUB_RUN_ATTEMPT: '1',
        FAST_CHECKS_PROBE_OUT: observed,
      };
      // Inherited from an outer verification run, it would pass vacuously.
      delete env.STATION_VERIFICATION_HISTORY_REF;
      const npmCli = process.env.npm_execpath;
      const [command, prefix] =
        npmCli && /npm-cli\.js$/.test(npmCli)
          ? [process.execPath, [npmCli]]
          : ['npm', []];
      const result = spawnSync(
        command,
        [
          ...prefix,
          'run',
          'fast-checks:shard',
          '--',
          'run',
          `--plan=${planPath}`,
          '--shard=1/4',
          `--receipt=${join(probeDir, 'receipt.json')}`,
        ],
        {
          cwd: root,
          encoding: 'utf8',
          env,
          timeout: 170_000,
          windowsHide: true,
        },
      );
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
      expect(JSON.parse(readFileSync(observed, 'utf8'))).toEqual({
        ref: head,
      });
      expect(
        JSON.parse(readFileSync(join(probeDir, 'receipt.json'), 'utf8')),
      ).toMatchObject({ status: 'completed', files: [probe] });
    } finally {
      rmSync(probeDir, { recursive: true, force: true });
    }
  });
});

describe('the plan command gives discovery the plan step budget (#2855)', () => {
  test('the deadline is the command start plus the plan step fence', async () => {
    const { directory, head } = repository();
    const seen: number[] = [];
    const status = await runFastChecksShardCli(['plan', '--out=plan.json'], {
      cwd: directory,
      env: { STATION_CI_FAST_BASE: 'HEAD' },
      report: () => {},
      error: () => {},
      now: () => 5_000,
      planShards: async (_base, options) => {
        seen.push(options.discoveryDeadlineAt);
        return planFor(head, ['a/a.test.ts']);
      },
    });
    expect(status).toBe(0);
    expect(FAST_CHECKS_PLAN_BUDGET_MS).toBe(300_000);
    expect(seen).toEqual([5_000 + 300_000]);
  });
});

describe('the selector CLI takes its discovery deadline from run-ci-fast (#2855 review M2)', () => {
  test('with the deadline almost spent, the real CLI refuses discovery and writes an infrastructure_error receipt', {
    timeout: 180_000,
  }, () => {
    // A disposable worktree with one changed script, so the selection has
    // a related path and reaches discovery; the only way the refusal can
    // happen is the CLI reading STATION_TEST_CHANGED_DEADLINE_AT. The script
    // must select no deferred lane: a deferred lane drops related paths from
    // execution, so discovery would never run. A module many spawned scripts
    // import defers to test-full (#2922), which is why this is not
    // module-entry.mjs; the premise is checked here so drift names itself.
    const changedScript = 'scripts/lib/icns.mjs';
    const premise = selectChangedVerification(
      [changedScript],
      buildTestImpactManifest({ root }) as Parameters<
        typeof selectChangedVerification
      >[1],
    );
    expect(premise.lanes, 'the changed script must defer no lane').toEqual([]);
    expect(premise.relatedPaths).toEqual([changedScript]);
    const worktree = join(makeTempDir('station-changed-deadline-'), 'wt');
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
      }).trim();
    git(root, 'worktree', 'add', '--detach', worktree, 'HEAD');
    let failure: unknown;
    try {
      // node_modules is a directory of links to the primary install, except
      // workspace packages, which point at this worktree's own sources so
      // the CLI's dependency-provenance preflight accepts it.
      const workspace = new Map(
        listWorkspacePackageManifests(worktree).map((entry) => [
          entry.name,
          entry.directory,
        ]),
      );
      const modules = join(worktree, 'node_modules');
      mkdirSync(modules);
      for (const entry of readdirSync(join(root, 'node_modules'))) {
        const scoped = [...workspace.keys()].filter((name) =>
          name.startsWith(`${entry}/`),
        );
        if (!scoped.length) {
          symlinkSync(join(root, 'node_modules', entry), join(modules, entry));
          continue;
        }
        mkdirSync(join(modules, entry));
        for (const member of readdirSync(join(root, 'node_modules', entry))) {
          const name = `${entry}/${member}`;
          symlinkSync(
            workspace.get(name) ?? join(root, 'node_modules', entry, member),
            join(modules, entry, member),
          );
        }
      }
      const changed = join(worktree, changedScript);
      writeFileSync(changed, `${readFileSync(changed, 'utf8')}\n`);

      const env: Record<string, string | undefined> = {
        ...process.env,
        STATION_TEST_CHANGED_DEADLINE_AT: String(Date.now() + 10_000),
      };
      const result = spawnSync(
        process.execPath,
        // This checkout's CLI (the code under test) over the fixture's
        // repository: the CLI takes its root from cwd.
        [join(root, 'scripts/run-changed-verification.mjs'), '--base=HEAD'],
        {
          cwd: worktree,
          encoding: 'utf8',
          env,
          timeout: 170_000,
          windowsHide: true,
        },
      );
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(1);
      const selection = JSON.parse(
        readFileSync(
          join(worktree, '.kontourai/test-impact/changed-selection.json'),
          'utf8',
        ),
      );
      expect(selection.receipt.status).toBe('infrastructure_error');
      expect(selection.preparation).toMatchObject({
        phase: 'related-discovery',
        childStarted: false,
      });
      expect(selection.preparation.error).toContain(
        'Related Vitest discovery refused: 0ms of its budget remain',
      );
    } catch (error) {
      failure = error;
    }
    try {
      git(root, 'worktree', 'remove', '--force', worktree);
    } catch (cleanupError) {
      if (failure === undefined) throw cleanupError;
    }
    if (failure !== undefined) throw failure;
  });
});

describe('the plan records its related-discovery cost (#2803)', () => {
  test('a plan that ran discovery records its duration and the timeout its child ran under, and one that did not records nothing', async () => {
    let clock = 1_000;
    const plan = await planChangedVerificationShards('HEAD', {
      root,
      headSha: 'c'.repeat(40),
      assertDependencyProvenance: () => ({
        repositoryRoot: root,
        packages: [],
      }),
      changedPathsFn: () => ({
        mergeBase: 'HEAD',
        paths: ['scripts/lib/fast-checks-shards.mjs'],
      }),
      now: () => clock,
      // As the real discovery does: report the derived timeout, then run.
      discoverRelatedFiles: async (_root, _paths, options) => {
        options?.onTimeout?.(265_000);
        clock += 34_200;
        return ['scripts/__tests__/fast-checks-shards.test.ts'];
      },
    });
    expect(plan.relatedDiscovery).toEqual({
      milliseconds: 34_200,
      timeoutMilliseconds: 265_000,
    });
    const explicit = await planChangedVerificationShards('HEAD', {
      root,
      headSha: 'c'.repeat(40),
      assertDependencyProvenance: () => ({
        repositoryRoot: root,
        packages: [],
      }),
      changedPathsFn: () => ({
        mergeBase: 'HEAD',
        paths: ['scripts/__tests__/fast-checks-shards.test.ts'],
      }),
      discoverRelatedFiles: async () => {
        throw new Error('an explicit-only plan must not run discovery');
      },
    });
    expect(explicit.relatedDiscovery).toBeUndefined();
  });

  test('the plan command reports that cost', async () => {
    const { directory, head } = repository();
    const lines: string[] = [];
    const status = await runFastChecksShardCli(['plan', '--out=plan.json'], {
      cwd: directory,
      env: { STATION_CI_FAST_BASE: 'HEAD' },
      report: (message) => lines.push(message),
      error: () => {},
      planShards: async () => ({
        ...planFor(head, ['a/a.test.ts']),
        relatedDiscovery: {
          milliseconds: 34_200,
          timeoutMilliseconds: 265_000,
        },
      }),
    });
    expect(status).toBe(0);
    expect(lines.join('')).toContain(
      '[fast-checks] related discovery: 34.2s of its 265.0s timeout\n',
    );
  });

  test('the plan command prints the union added and names every escalated path it did not cover (#5010)', async () => {
    const { directory, head } = repository();
    const lines: string[] = [];
    const entry = (path: string, disposition: string, suites = 0) => ({
      path,
      disposition,
      depth: disposition === 'selected' ? 2 : null,
      suites,
    });
    const status = await runFastChecksShardCli(['plan', '--out=plan.json'], {
      cwd: directory,
      env: { STATION_CI_FAST_BASE: 'HEAD' },
      report: (message) => lines.push(message),
      error: () => {},
      planShards: async () => ({
        ...planFor(head, ['a/a.test.ts']),
        escalatedImporters: {
          limits: { depth1: 100, depth2: 100 },
          totalCap: 250,
          // Two seeds of 75 suites sharing 25: the union is 125, not 150.
          suites: 125,
          added: 40,
          paths: [
            entry('packages/shared/src/a.ts', 'selected', 75),
            entry('packages/shared/src/b.ts', 'selected', 75),
            entry('packages/contracts/src/catalog.ts', 'no-suite-within-bound'),
            entry('packages/contracts/src/agent-identity.ts', 'deferred'),
            entry('packages/contracts/src/gone.ts', 'absent'),
            entry('pnpm-lock.yaml', 'not-importable'),
          ],
        },
      }),
    });
    expect(status).toBe(0);
    expect(lines.join('')).toContain(
      '[fast-checks] escalated paths: 125 importing suite(s) (40 not otherwise planned) for 2 of 6; no importing suite within the bound: packages/contracts/src/catalog.ts; over the bound: packages/contracts/src/agent-identity.ts; no importer graph (not importable): pnpm-lock.yaml; no importer graph (deleted): packages/contracts/src/gone.ts\n',
    );
  });
});

describe('hosted mapped tests beside broad deferred obligations', () => {
  test('hosted discovery agrees with Vitest for shared, cyclic, dynamic and direct dependencies', async () => {
    const directory = realpathSync(makeTempDir('station-shared-graph-'));
    symlinkSync(join(root, 'node_modules'), join(directory, 'node_modules'));
    for (const [name, source] of Object.entries({
      'leaf.ts': 'export const leaf = 1;',
      'hub.ts': 'import "./cycle"; export * from "./leaf";',
      'cycle.ts': 'import "./hub";',
      'first.test.ts': 'import "./hub";',
      'second.test.ts': 'export const load = () => import("./cycle");',
      'direct.test.ts': 'export {};',
      'unrelated.test.ts': 'export {};',
    }))
      writeFileSync(join(directory, name), source);
    const paths = ['leaf.ts', 'direct.test.ts'];
    const native = await discoverRelatedTestFiles(directory, paths);
    expect(native).toEqual([
      'direct.test.ts',
      'first.test.ts',
      'second.test.ts',
    ]);
    expect(
      await discoverRelatedTestFiles(directory, paths, {
        deferGlobalTriggers: true,
      }),
    ).toEqual(native);
  });

  test.each([false, true])(
    'keeps mapped caller feedback and defers resolved global triggers, custom=%s',
    async (custom) => {
      const directory = realpathSync(
        makeTempDir('station-hosted-mixed-deferral-'),
      );
      mkdirSync(join(directory, 'src-ui/src/__tests__'), { recursive: true });
      mkdirSync(join(directory, 'src-ui/src/components'), { recursive: true });
      mkdirSync(join(directory, 'packages/shared/src'), { recursive: true });
      mkdirSync(join(directory, 'config'));
      writeFileSync(
        join(directory, 'config/product-laws.json'),
        JSON.stringify({ schemaVersion: 1, laws: [] }),
      );
      symlinkSync(join(root, 'node_modules'), join(directory, 'node_modules'));
      writeFileSync(
        join(directory, 'vitest.config.mjs'),
        'export default { test: { environment: "node", include: ["src-ui/src/__tests__/*.test.ts"] } };\n',
      );
      const uiPath = 'src-ui/src/components/mixedCaller.ts';
      const deferredPath = 'packages/shared/src/mixed-global.ts';
      const globalPath = custom
        ? 'src-ui/src/components/global-trigger.ts'
        : 'packages/fixture/package.json';
      mkdirSync(join(directory, 'packages/fixture'), { recursive: true });
      writeFileSync(
        join(directory, globalPath),
        custom ? 'export const global = true;\n' : '{}\n',
      );
      writeFileSync(
        join(directory, 'vitest.config.mjs'),
        `export default { test: { environment: "node", include: ["src-ui/src/__tests__/*.test.ts"]${custom ? ', forceRerunTriggers: ["**/global-trigger.ts"]' : ''} } };\n`,
      );
      writeFileSync(
        join(directory, 'src-ui/src/__tests__/unrelated.test.ts'),
        'import { test, expect } from "vitest"; test("unrelated", () => expect(true).toBe(true));\n',
      );

      writeFileSync(
        join(directory, deferredPath),
        'export const shared = true;\n',
      );
      writeFileSync(
        join(directory, uiPath),
        'export const label = "broken";\n',
      );
      const files = Array.from(
        { length: 33 },
        (_, index) => `src-ui/src/__tests__/mixed-${index}.test.ts`,
      );
      for (const [index, file] of files.entries())
        writeFileSync(
          join(directory, file),
          index === 0
            ? 'import { test, expect } from "vitest"; import { label } from "../components/mixedCaller"; test("mapped UI caller", () => expect(label).toBe("expected"));\n'
            : 'import { test, expect } from "vitest"; test("mapped explicit target", () => expect(true).toBe(true));\n',
        );
      const git = (...args: string[]) =>
        execFileSync('git', args, {
          cwd: directory,
          encoding: 'utf8',
          windowsHide: true,
        }).trim();
      git('init', '-q');
      git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '--allow-empty',
        '-qm',
        'fixture base',
      );
      const fixtureBase = git('rev-parse', 'HEAD');
      const discoveredPaths: string[][] = [];
      const plan = await planChangedVerificationShards(fixtureBase, {
        root: directory,
        headSha: 'a'.repeat(40),
        shardCount: 1,
        assertDependencyProvenance: () => {},
        changedPathsFn: () => ({
          mergeBase: fixtureBase,
          paths: [deferredPath, globalPath, uiPath, ...files],
        }),
        discoverRelatedFiles: async (cwd, paths, options) => {
          discoveredPaths.push(paths);
          return discoverRelatedTestFiles(cwd, paths, {
            ...options,
            deadlineAt: Date.now() + FAST_CHECKS_PLAN_BUDGET_MS,
          });
        },
      });
      const local = prepareChangedSelection(fixtureBase, {
        root: directory,
        changedPathsFn: () => ({
          mergeBase: fixtureBase,
          paths: [deferredPath, globalPath, uiPath, ...files],
        }),
      });
      expect(local.executionSelection.tests).toEqual([]);
      expect(local.executionSelection.relatedPaths).toEqual([]);
      expect(plan.fileCount).toBe(33);
      expect(
        plan.deferredLanes.find(
          (lane: { id: string }) => lane.id === 'test-full',
        )?.reasons,
      ).toContain(`configured Vitest global rerun deferred: ${globalPath}`);
      expect(plan.groups.flatMap((group) => group.files).sort()).toEqual(
        [...files].sort(),
      );
      expect(discoveredPaths).toEqual([[globalPath, uiPath].sort()]);
      const onlyGlobal = await planChangedVerificationShards(fixtureBase, {
        root: directory,
        headSha: 'a'.repeat(40),
        assertDependencyProvenance: () => {},
        changedPathsFn: () => ({ mergeBase: fixtureBase, paths: [globalPath] }),
      });
      expect(onlyGlobal.fileCount).toBe(0);
      expect(
        onlyGlobal.deferredLanes.find(
          (lane: { id: string }) => lane.id === 'test-full',
        )?.reasons,
      ).toContain(`configured Vitest global rerun deferred: ${globalPath}`);
      const defaultDiscovery = await discoverRelatedTestFiles(directory, [
        globalPath,
      ]);
      expect(defaultDiscovery).toHaveLength(34);

      expect(
        plan.deferredLanes.some(
          (lane: { id: string }) => lane.id === 'ci-fast',
        ),
      ).toBe(true);
      const slice = {
        groups: plan.groups,
        files: plan.groups.flatMap((group) => group.files),
      };
      const options = {
        root: directory,
        assertDependencyProvenance: () => {},
        vitestPath: join(root, 'node_modules/vitest/vitest.mjs'),
        prepareExecution: () => ({ env: { ...process.env } }),
      };
      const failed = await runChangedVerificationShard(plan, slice, options);
      expect(failed.status).toBe('failed');
      expect(failed.counts.failed).toBe(1);
      writeFileSync(
        join(directory, uiPath),
        'export const label = "expected";\n',
      );
      const repaired = await runChangedVerificationShard(plan, slice, options);
      expect(repaired.status).toBe('provisional');
      expect(repaired.counts.executed).toBe(33);
    },
    90_000,
  );
});
