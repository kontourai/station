import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { e2eManifest } from '../../tests/e2e-manifest.mjs';
import {
  planParts,
  readManifest,
  renderReport,
  specResults,
  waitingJobs,
} from '../browser-specs-by-hand.mjs';
import BrowserSpecsReporter from '../browser-specs-reporter.mjs';
import { isPrivateInEither, isPrivateSpec } from '../e2e-public-failures.mjs';
import { spawnSync } from './helpers/test-process.js';

const makeTempDir = trackTempDirs();
const SCRIPT = resolve('scripts/browser-specs-by-hand.mjs');
const spec = (name: string, bucket: string, surface = 'Chat') => ({
  path: `tests/${name}.spec.ts`,
  bucket,
  surface,
});
const manifest = [
  spec('alpha', 'product'),
  spec('beta', 'product'),
  spec('gamma', 'extended'),
  spec('screenshots', 'screenshot'),
  spec('login-page', 'product', 'Sign-in'),
  spec('two-computers', 'product'),
  { ...spec('real-engine', 'smoke-live'), needsAccount: true },
];
const files: Record<string, string> = {
  'tests/alpha.spec.ts': 'test('.repeat(30),
  'tests/beta.spec.ts': 'test('.repeat(30),
  'tests/two-computers.spec.ts': "from './helpers/peer-chat-stations'",
};
const read = (path: string) => files[path] ?? 'test(';

describe('the plan', () => {
  it('reads the list of specs as text, and finds every entry', () => {
    const text = readFileSync('tests/e2e-manifest.mjs', 'utf8');
    expect(readManifest(text)).toEqual(
      e2eManifest.map(({ path, bucket, surface, ...entry }) => ({
        path,
        bucket,
        surface,
        needsAccount: 'requiresAccount' in entry,
      })),
    );
  });

  it('needs no installed package, as on a fresh machine', () => {
    const root = makeTempDir('browser-specs-by-hand-bare-');
    for (const file of [
      'scripts/browser-specs-by-hand.mjs',
      'scripts/e2e-public-failures.mjs',
      'scripts/lib/module-entry.mjs',
      'tests/e2e-manifest.mjs',
      'tests/schedule.spec.ts',
    ]) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      copyFileSync(file, join(root, file));
    }
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [
        join(root, 'scripts/browser-specs-by-hand.mjs'),
        'plan',
        `--root=${root}`,
        '--specs=schedule',
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, GITHUB_OUTPUT: '' },
      },
    );
    expect(stderr).toBe('');
    expect(stdout).toContain('Part 1, product: tests/schedule.spec.ts');
    expect(stdout).toContain(
      '::notice title=Browser specs::1 to run: schedule.spec.ts. 0 left out.',
    );
    expect(status).toBe(0);
  });

  it('runs every public spec once, by suite, in parts of limited size', () => {
    expect(planParts([], manifest, read)).toEqual({
      left: 4,
      parts: [
        { part: 1, suite: 'product', specs: 'tests/alpha.spec.ts' },
        { part: 2, suite: 'product', specs: 'tests/beta.spec.ts' },
        { part: 3, suite: 'extended', specs: 'tests/gamma.spec.ts' },
      ],
    });
  });

  it('gives delivery recovery its own Station in either request order', () => {
    const recovery = 'tests/message-delivery-recovery.spec.ts';
    const model = 'tests/agents-new-model-turn.spec.ts';
    const chat = 'tests/chat-multi-turn-context.spec.ts';
    const entries = readManifest(
      readFileSync('tests/e2e-manifest.mjs', 'utf8'),
    );
    for (const names of [
      [model, recovery, chat],
      [recovery, model, chat],
    ]) {
      const plan = planParts(names, entries, (path: string) =>
        readFileSync(path, 'utf8'),
      );
      expect(plan.left).toBe(0);
      expect(plan.parts.map(({ specs }) => specs).sort()).toEqual(
        [recovery, [model, chat].join(' ')].sort(),
      );
    }
  });

  it('takes a name in any form, once, and only counts what it leaves out', () => {
    const plan = planParts(
      ['gamma', 'tests/gamma.spec.ts', './tests/two-computers', 'login-page'],
      manifest,
      read,
    );
    expect(plan.parts.map(({ specs }) => specs)).toEqual([
      'tests/gamma.spec.ts',
    ]);
    expect(plan.left).toBe(2);
  });

  it('limits the short queue after public filtering and splitting, before emitting a matrix', () => {
    const root = makeTempDir('browser-short-');
    mkdirSync(join(root, 'tests'));
    writeFileSync(
      join(root, 'tests/e2e-manifest.mjs'),
      manifest
        .map(
          ({ path, bucket, surface }) =>
            `{path: '${path}', bucket: '${bucket}', surface: '${surface}'}`,
        )
        .join(',\n'),
    );
    for (const entry of manifest)
      writeFileSync(join(root, entry.path), read(entry.path));
    function plan(specs: string, short = true) {
      const output = join(root, 'output');
      writeFileSync(output, '');
      const result = spawnSync(
        process.execPath,
        [SCRIPT, 'plan', `--root=${root}`, `--specs=${specs}`],
        {
          encoding: 'utf8',
          windowsHide: true,
          env: {
            ...process.env,
            GITHUB_OUTPUT: output,
            BROWSER_QUEUE: short ? 'short' : 'ordinary',
          },
        },
      );
      return {
        status: result.status,
        error: result.stderr,
        output: readFileSync(output, 'utf8'),
      };
    }
    const two = plan('alpha beta alpha login-page two-computers');
    expect(two.status, two.error).toBe(0);
    expect(two.output).toContain('"part":2');
    expect(two.output).toContain('left=2');
    expect(two.output).not.toMatch(/login-page|two-computers/);
    const large = plan('alpha beta gamma');
    expect(large.status).toBe(1);
    expect(large.error).toContain('at most two parts');
    expect(large.output).toBe('');
    expect(plan('')).toMatchObject({ status: 1, output: '' });
    expect(plan('login-page')).toMatchObject({ status: 1, output: '' });
    expect(plan('alpha beta gamma', false).output).toContain('"part":3');
  });

  it('refuses an unknown name by its place, without repeating it', () => {
    const attempt = () => planParts(['alpha', 'secret-area'], manifest, read);
    expect(attempt).toThrow('Name 2 is no browser spec');
    expect(attempt).not.toThrow('secret-area');
  });

  it('lets a branch sort its new specs, but not publish one main holds private', () => {
    const [added] = [spec('brand-new', 'product')];
    expect(isPrivateSpec(added.path)).toBe(true);
    expect(isPrivateInEither(added.path, [added])).toBe(false);
    const held = 'tests/device-pairing-mobile.spec.ts';
    expect(isPrivateInEither(held, [{ path: held, surface: 'Chat' }])).toBe(
      true,
    );
    // And either of the two may hold one back.
    const known = 'tests/schedule.spec.ts';
    expect(isPrivateInEither(known, [{ path: known, surface: 'Chat' }])).toBe(
      false,
    );
    expect(
      isPrivateInEither(known, [{ path: known, surface: 'Sign-in' }]),
    ).toBe(true);
  });
});

describe('the result', () => {
  const asked = ['alpha', 'beta', 'gamma', 'delta'].map(
    (name) => `tests/${name}.spec.ts`,
  );
  /** What the reporter writes: every planned test, then the finished ones. */
  const results = () => {
    const tests: [string, string, string?, string?][] = [
      ['alpha', 'works', 'expected'],
      ['alpha', 'works again', 'expected'],
      [
        'beta',
        'opens | <b>',
        'unexpected',
        '\u001b[31mError: no row\u001b[39m\nsecond line',
      ],
      ['beta', 'closes', 'expected'],
      ['gamma', 'later', 'skipped'],
      ['epsilon', 'first', 'expected'],
      ['epsilon', 'cut off'],
    ];
    const file = (name: string) => `tests/${name}.spec.ts`;
    return [
      ...tests.map(([name], id) => ({ planned: `${id}`, file: file(name) })),
      ...tests.flatMap(([name, title, outcome, error], id) =>
        outcome
          ? [{ finished: `${id}`, file: file(name), title, outcome, error }]
          : [],
      ),
    ]
      .map((entry) => JSON.stringify(entry))
      .join('\n');
  };

  it('names each file with its first failure, and what did not finish', () => {
    const { red, text, note } = renderReport(
      specResults(asked, results()),
      2,
      'a'.repeat(40),
    );
    expect(red).toBe(true);
    const rows = text.split('\n').filter((line) => line.includes('.spec.ts'));
    expect(rows).toEqual([
      '| beta.spec.ts | failed | 1 of 2 | opens    b: Error: no row |',
      '| delta.spec.ts | did not finish | 0 of 0 |  |',
      '| gamma.spec.ts | skipped | 0 of 0 |  |',
      '| alpha.spec.ts | passed | 2 of 2 |  |',
    ]);
    expect(text).toContain('2 not run here');
    expect(note).toBe(
      '1 of 4 files failed: beta.spec.ts. 1 of 4 files did not finish: delta.spec.ts.',
    );
  });

  it('is green only when every asked file has passed or was skipped', () => {
    const only = (...names: string[]) =>
      renderReport(
        specResults(
          names.map((name) => `tests/${name}.spec.ts`),
          results(),
        ),
        0,
        'a'.repeat(40),
      ).red;
    expect(only('alpha', 'gamma')).toBe(false);
    expect(only('alpha', 'delta')).toBe(true);
    expect(only()).toBe(true);
  });

  it('says first that others needed the machines, and is never green then', () => {
    const { red, text } = renderReport(
      [
        ...specResults(['tests/alpha.spec.ts'], results()),
        { path: 'tests/beta.spec.ts', gaveWay: true, failed: [] },
      ],
      0,
      'a'.repeat(40),
    );
    expect(red).toBe(true);
    expect(text).toMatch(/^\*\*Not run, others needed the machines\.\*\*/);
    expect(text).toContain('| beta.spec.ts | not run |  |  |');
  });

  it('does not call a file passed when one of its tests was cut off', () => {
    const { red, text } = renderReport(
      specResults(['tests/epsilon.spec.ts'], results()),
      0,
      'a'.repeat(40),
    );
    expect(red).toBe(true);
    expect(text).toContain('| epsilon.spec.ts | did not finish | 1 of 2 |');
  });

  it('counts a part that delivered nothing as not finished', () => {
    const { status, stdout } = spawnSync(
      process.execPath,
      [
        SCRIPT,
        'report',
        `--from=${join(makeTempDir('browser-specs-by-hand-'), 'none')}`,
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          GITHUB_STEP_SUMMARY: '',
          PARTS: JSON.stringify([{ specs: 'tests/alpha.spec.ts' }]),
          LEFT: '0',
          SHA: 'b'.repeat(40),
        },
      },
    );
    expect(status).toBe(1);
    expect(stdout).toContain('| alpha.spec.ts | did not finish |');
    expect(stdout).toContain(
      '::error title=Browser specs::1 of 1 files did not finish: alpha.spec.ts.',
    );
  });

  it('stays red when a part ended with an error although no file failed', () => {
    const from = makeTempDir('browser-specs-by-hand-green-');
    writeFileSync(
      join(from, 'results.json'),
      JSON.stringify(specResults(['tests/alpha.spec.ts'], results())),
    );
    const report = (RUN: string) =>
      spawnSync(process.execPath, [SCRIPT, 'report', `--from=${from}`], {
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          GITHUB_STEP_SUMMARY: '',
          PARTS: JSON.stringify([{ specs: 'tests/alpha.spec.ts' }]),
          LEFT: '0',
          SHA: 'b'.repeat(40),
          RUN,
        },
      });
    expect(report('success').status).toBe(0);
    const ended = report('failure');
    expect(ended.status).toBe(1);
    expect(ended.stdout).toContain('| alpha.spec.ts | passed | 2 of 2 |');
    expect(ended.stdout).toContain(
      'The table shows no failed file, but a part ended with an error.',
    );
  });

  it('names the red files of a part on the page, and nothing in a green one', () => {
    const root = makeTempDir('browser-specs-by-hand-part-');
    mkdirSync(join(root, 'tests'));
    copyFileSync(
      'tests/e2e-manifest.mjs',
      join(root, 'tests/e2e-manifest.mjs'),
    );
    writeFileSync(join(root, 'results.ndjson'), results());
    const collect = (specs: string) =>
      spawnSync(
        process.execPath,
        [
          SCRIPT,
          'collect',
          `--root=${root}`,
          `--specs=${specs}`,
          `--results=${join(root, 'results.ndjson')}`,
          `--out=${join(root, 'part')}`,
        ],
        { encoding: 'utf8', windowsHide: true },
      );
    const kept = () =>
      JSON.parse(readFileSync(join(root, 'part/results.json'), 'utf8')).map(
        ({ path }: { path: string }) => path,
      );
    const red = collect('tests/alpha.spec.ts tests/beta.spec.ts');
    expect(red.stderr).toBe('');
    expect(red.stdout).toContain(
      '::error title=Red in this part::1 of 2 files failed: beta.spec.ts.',
    );
    expect(red.status).toBe(1);
    expect(kept()).toEqual(['tests/alpha.spec.ts', 'tests/beta.spec.ts']);
    // The runner may have ended well and the reporter written nothing.
    const incomplete = collect('tests/alpha.spec.ts tests/delta.spec.ts');
    expect(incomplete.stdout).toContain(
      '1 of 2 files did not finish: delta.spec.ts.',
    );
    expect(incomplete.status).toBe(1);
    expect(kept()).toEqual(['tests/alpha.spec.ts', 'tests/delta.spec.ts']);
    const green = collect('tests/alpha.spec.ts');
    expect(green.stdout).toBe('');
    expect(green.status).toBe(0);
    expect(kept()).toEqual(['tests/alpha.spec.ts']);
  });
});

describe('giving way', () => {
  const now = Date.parse('2026-12-26T12:00:00Z');
  const job = (
    status: string,
    label = 'ubuntu-24.04',
    created_at = '2026-12-26T11:30:00Z',
  ) => ({ status, labels: [label], created_at });
  const running = (count: number, label?: string) =>
    Array.from({ length: count }, () => job('in_progress', label));

  it('counts jobs that wait for a Linux machine, not those just created', () => {
    const first = [
      job('queued'),
      job('queued', 'ubuntu-22.04'),
      job('queued', 'ubuntu-24.04', '2026-12-26T11:59:50Z'),
      job('pending'),
      ...running(1),
    ];
    expect(waitingJobs(first, first, now)).toBe(2);
  });

  function turn(
    event: string,
    taken: number,
    short: boolean,
    jobs: ReturnType<typeof job>[] = [],
  ) {
    const root = makeTempDir('browser-turn-');
    const stub = join(root, 'actions.cjs');
    writeFileSync(
      stub,
      `
      const {event, taken, priorityJobs, now} = JSON.parse(process.env.FIXTURE);
      Date.now = () => now;
      global.fetch = async (url) => {
        const {pathname, searchParams} = new URL(url);
        const page = Number(searchParams.get('page') ?? 1);
        const reply = (field, entries) => ({
          ok: true,
          json: async () => ({
            [field]: entries.slice((page - 1) * 100, page * 100),
            total_count: entries.length,
          }),
        });
        if (searchParams.has('status')) {
          const runs = searchParams.get('status') === 'queued'
            ? [] : [{id:2, event:'push'}, {id:3, event:'workflow_dispatch'}];
          const status = priorityJobs.length ? 'in_progress' : 'queued';
          if (searchParams.get('status') === status) runs.push({id:1, event});
          return reply('workflow_runs', runs);
        }
        if (pathname.endsWith('/1/jobs'))
          return reply('jobs', priorityJobs);
        // The last occupied place is on the second page of another run.
        const jobs = pathname.endsWith('/2/jobs')
          ? [...Array(86).fill({status:'completed'}), ...Array(taken).fill({status:'in_progress'})]
          : [{status:'in_progress'}];
        return reply('jobs', jobs);
      };
    `,
    );
    const output = join(root, 'turn');
    writeFileSync(output, '');
    const result = spawnSync(
      process.execPath,
      [
        '--require',
        stub,
        SCRIPT,
        'wait',
        short ? '--minutes=5' : '--minutes=0',
      ],
      {
        timeout: 5000,
        windowsHide: true,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_TOKEN: '',
          GITHUB_API_URL: 'https://example.invalid',
          GITHUB_REPOSITORY: 'example/example',
          GITHUB_RUN_ID: '3',
          GITHUB_OUTPUT: output,
          BROWSER_QUEUE: short ? 'short' : 'ordinary',
          FIXTURE: JSON.stringify({ event, taken, priorityJobs: jobs, now }),
        },
      },
    );
    expect(result.stderr).toBe('');
    return [result.status, readFileSync(output, 'utf8').trim()];
  }

  it.each([
    { state: 'no jobs yet', jobs: [] },
    { state: 'a running job', jobs: running(1) },
    {
      state: 'a Linux job queued for one minute',
      jobs: [job('queued', 'ubuntu-24.04', '2026-12-26T11:59:00Z')],
    },
  ])('only the short queue yields to a merge group with $state', ({ jobs }) => {
    expect(turn('merge_group', 0, true, jobs)).toEqual([1, 'gave-way=true']);
    expect(turn('merge_group', 0, false, jobs)).toEqual([0, '']);
  });

  it.each(['merge_group', 'pull_request'])(
    'both queues yield to a waiting Linux job for %s',
    (event) => {
      const waiting = [job('queued', 'ubuntu-24.04', '2026-12-26T11:58:59Z')];
      expect(turn(event, 0, true, waiting)).toEqual([1, 'gave-way=true']);
      expect(turn(event, 0, false, waiting)).toEqual([1, 'gave-way=true']);
    },
  );

  it('keeps five places free on the short queue and allows a fresh PR', () => {
    const fresh = [job('queued', 'ubuntu-24.04', '2026-12-26T11:59:50Z')];
    expect(turn('pull_request', 14, true, fresh)).toEqual([0, '']);
    expect(turn('push', 15, true)).toEqual([1, 'gave-way=true']);
    expect(turn('push', 15, false)).toEqual([0, '']);
  });

  it('goes ahead while a job waits for a Mac and places are free', () => {
    const first = [job('queued', 'macos-26'), job('queued', 'windows-2025')];
    expect(waitingJobs(first, [...first, ...running(19)], now)).toBe(0);
    // Our own machines take none of the hosted places.
    const own = running(5, 'self-hosted');
    expect(waitingJobs(first, [...first, ...running(19), ...own], now)).toBe(0);
  });

  it('gives way to every kind of machine once all places are taken', () => {
    const first = [job('queued', 'macos-26')];
    expect(waitingJobs(first, [...first, ...running(20)], now)).toBe(1);
  });
});

it('writes down planned and finished tests, but not one that was cut off', () => {
  const file = join(makeTempDir('browser-specs-reporter-'), 'results.ndjson');
  vi.stubEnv('BROWSER_SPECS_RESULTS', file);
  const reporter = new BrowserSpecsReporter();
  const test = (id: string, outcome: string) => ({
    id,
    title: id,
    location: { file: resolve('tests/alpha.spec.ts') },
    outcome: () => outcome,
  });
  const done = test('done', 'unexpected');
  const cut = test('cut', 'unexpected');
  reporter.onBegin({}, { allTests: () => [done, cut] });
  reporter.onTestEnd(done, { status: 'failed', error: { message: 'no row' } });
  reporter.onTestEnd(cut, { status: 'interrupted' });
  vi.unstubAllEnvs();
  const path = 'tests/alpha.spec.ts';
  expect(specResults([path], readFileSync(file, 'utf8'))).toEqual([
    {
      path,
      passed: 0,
      skipped: 0,
      open: 1,
      failed: [{ title: 'done', error: 'no row' }],
    },
  ]);
});

it('gives the branch no secret, no write access and no cache', () => {
  const workflow = readFileSync('.github/workflows/browser-specs.yml', 'utf8');
  expect(workflow).toMatch(/^on:\n {2}workflow_dispatch:\n/m);
  expect(workflow).not.toMatch(/secrets\.|: write|actions\/cache|[^-]cache: /);
  expect(workflow).toContain("if: github.ref == 'refs/heads/main'");
  // The title is public before the plan has left out the private names.
  const title = /^run-name: .*$/m.exec(workflow)?.[0];
  expect(title).toContain("inputs.specs && 'selected' || 'all'");
  expect(title?.match(/inputs\.specs/g)).toHaveLength(1);
  // A part with a red spec is red itself.
  expect(workflow.match(/continue-on-error/g)).toHaveLength(1);
  expect(workflow).toMatch(
    /download-artifact[^\n]*\n[^\n]*\n {8}continue-on-error/,
  );
});

it
  .skipIf(process.platform === 'win32')
  .each(['browser-specs', 'browser-journeys'])(
  '%s lab builds without HOME trust only the two browser container checkouts',
  (name) => {
    const workflow = load(
      readFileSync(`.github/workflows/${name}.yml`, 'utf8'),
    ) as {
      jobs: {
        run: {
          container: { image: string };
          steps: { if?: string; run?: string }[];
        };
      };
    };
    const { container, steps } = workflow.jobs.run;
    expect(container.image).toContain('playwright');
    const trust = steps.findIndex((step) =>
      step.run?.includes('safe.directory'),
    );
    expect(trust).toBeGreaterThan(-1);
    expect(trust).toBeLessThan(
      steps.findIndex((step) => step.run === 'npm run dependencies:ci'),
    );
    // The journeys workflow shares its steps with a native macOS job.
    if (name === 'browser-journeys')
      expect(steps[trust].if).toBe("runner.os == 'Linux'");
    const commands = steps[trust].run?.trim() ?? '';
    expect(commands).toBe(
      [
        'git config --system --add safe.directory "$GITHUB_WORKSPACE"',
        'git config --system --add safe.directory "$GITHUB_WORKSPACE/.main"',
      ].join('\n'),
    );

    const root = realpathSync(makeTempDir('browser-git-'));
    const workspace = join(root, 'mounted checkout');
    // Redirect both config scopes to the fixture, even if the caller is root.
    const env = {
      PATH: process.env.PATH,
      LC_ALL: 'C',
      GIT_CONFIG_SYSTEM: join(root, 'gitconfig'),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TEST_ASSUME_DIFFERENT_OWNER: '1',
    };
    const git = (...args: string[]) =>
      spawnSync('git', args, { cwd: root, env, encoding: 'utf8' });
    const top = (dir: string) => git('-C', dir, 'rev-parse', '--show-toplevel');
    const main = join(workspace, '.main');
    const other = join(root, 'other');
    for (const dir of [workspace, main, other]) {
      const init = git('init', '--quiet', '--template=', dir);
      expect(init.status, init.stderr).toBe(0);
      expect(top(dir).stderr).toContain('dubious ownership');
    }
    const applied = spawnSync('bash', ['-ec', commands], {
      cwd: workspace,
      env: { ...env, GITHUB_WORKSPACE: workspace },
      encoding: 'utf8',
    });
    expect(applied.status, applied.stderr).toBe(0);
    for (const dir of [workspace, main]) {
      const result = top(dir);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe(dir);
    }
    expect(top(other).stderr).toContain('dubious ownership');
  },
);
