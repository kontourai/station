import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { expect, it, vi } from 'vitest';
import {
  branchHead,
  planChecks,
  reportChecks,
} from '../focused-tests-by-hand.mjs';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('../lib/bounded-capture.mjs', () => ({
  spawnSyncBounded: spawn,
  execFileSyncBounded: vi.fn(),
}));

const sha = 'a'.repeat(40);
const files = [
  'scripts/a.test.ts',
  'src-ui/b.test.tsx',
  'packages/cli/c.test.ts',
  'src-server/d.test.ts',
];
const blob = (name: string) => `100644 blob ${sha}\t${name}\0`;
const tree = files.map(blob).join('');

it('resolves a literal branch from this repository and refuses a different or ambiguous head', () => {
  const ref = 'refs/heads/feature/tools';
  const read = vi.fn(() => `${sha}\t${ref}\n`);
  expect(branchHead('feature/tools', read)).toBe(sha);
  expect(read.mock.calls).toEqual([
    ['check-ref-format', ref],
    ['ls-remote', '--heads', 'https://github.com/kontourai/station.git', ref],
  ]);
  for (const value of [
    '',
    `${sha}\trefs/tags/feature/tools`,
    `${sha}\t${ref}\n${sha}\t${ref}`,
  ])
    expect(() => branchHead('feature/tools', () => value)).toThrow();
  expect(() => branchHead('private/feature', read)).toThrow();
});

it('splits exact regular files once and keeps type checks separate', () => {
  expect(planChecks(files.join(', '), '', tree)).toEqual([
    { part: 1, checks: [files[0], files[3]] },
    { part: 2, checks: [files[1]] },
    { part: 3, checks: [files[2]] },
  ]);
  expect(planChecks('', 'typecheck:ui', tree)).toEqual([
    { part: 1, checks: ['typecheck:ui'] },
  ]);
  for (const type of [
    'typecheck',
    'typecheck:ui --watch',
    'publish',
    'typecheck:unknown',
  ])
    expect(() => planChecks('', type, tree)).toThrow();
  expect(() => planChecks(files[0], 'typecheck:ui', tree)).toThrow();
});

it('rejects missing files, symlinks, duplicates, sensitive names, spec files, options and shell syntax', () => {
  const links = `120000 blob ${sha}\tlink.test.ts\0`;
  for (const name of [
    '',
    'link.test.ts',
    'missing.test.ts',
    `${files[0]} ${files[0]}`,
  ])
    expect(() => planChecks(name, '', tree + links)).toThrow();
  for (const name of [
    'tests/a.spec.ts',
    'scripts/private/a.test.ts',
    'a/../b.test.ts',
    './a.test.ts',
    '/a.test.ts',
    '--help.test.ts',
    '*.test.ts',
    'a;id.test.ts',
    'a|b.test.ts',
  ])
    expect(() => planChecks(name, '', blob(name))).toThrow();
});

it('reports every file and fails on a failed or killed command or missing setup', () => {
  const run = vi
    .fn()
    .mockReturnValueOnce(1)
    .mockReturnValueOnce(null)
    .mockReturnValue(0);
  const result = reportChecks(files, sha, true, run);
  expect(run.mock.calls).toEqual(files.map((f) => [['test:focused', '--', f]]));
  expect(result.passed).toBe(false);
  expect(result.summary.match(/\| Failed/g)).toHaveLength(2);
  for (const file of files) expect(result.summary).toContain(file);
  run.mockClear();
  expect(reportChecks(files, sha, false, run).passed).toBe(false);
  expect(run).not.toHaveBeenCalled();
  expect(reportChecks(['typecheck:ui'], sha, true, run).passed).toBe(true);
  expect(run).toHaveBeenCalledWith(['typecheck:ui']);
  expect(() => reportChecks([], sha, true, run)).toThrow();
});

it('shows only the failed command tail as plain job output and keeps it out of the summary', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    spawn
      .mockReturnValueOnce({
        status: 1,
        stdout:
          'discarded\n'.repeat(5) +
          'context\n'.repeat(198) +
          'FAIL saves a draft\n',
        stderr: '::error::expected one draft\n',
      })
      .mockReturnValueOnce({ status: 0, stdout: 'quiet success' });
    const result = reportChecks(files.slice(0, 2), sha, true);
    expect(spawn).toHaveBeenCalledWith(
      'npm',
      ['run', 'test:focused', '--', files[0]],
      { cwd: 'code', encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    expect(result.passed).toBe(false);
    expect(result.summary).not.toMatch(/draft|context|stop-commands/);
    const output = log.mock.calls.flat().join('\n');
    expect(output).toContain(`Failed ${files[0]}`);
    expect(output).not.toMatch(/discarded|quiet success/);
    expect(output).toMatch(
      /::stop-commands::([\da-f-]+)\n(context\n){198}FAIL saves a draft\n::error::expected one draft\n::\1::$/,
    );
  } finally {
    log.mockRestore();
  }
});

it('shares the manual queue, waits before candidate execution and gives the branch no publication step', () => {
  const text = readFileSync('.github/workflows/focused-tests.yml', 'utf8');
  type Step = {
    run?: string;
    uses?: string;
    with?: Record<string, unknown>;
    env?: Record<string, string>;
  };
  const workflow = load(text) as {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    concurrency: unknown;
    jobs: Record<
      string,
      {
        if?: string;
        strategy?: Record<string, unknown>;
        steps: Step[];
        'runs-on': string;
      }
    >;
  };
  expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
  expect(workflow.permissions).toEqual({ contents: 'read', actions: 'read' });
  expect(workflow.concurrency).toEqual({
    group: 'browser-specs-by-hand',
    queue: 'max',
    'cancel-in-progress': false,
  });
  expect(workflow.jobs.choose.if).toBe(
    "github.repository == 'kontourai/station' && github.ref == 'refs/heads/main'",
  );
  expect(Object.keys(workflow.jobs)).toEqual(['choose', 'run']);
  expect(workflow.jobs.choose.steps.at(-1)?.run).toBe(
    'node scripts/focused-tests-by-hand.mjs plan',
  );
  expect(workflow.jobs.run.steps.at(-1)?.run).toBe(
    'node scripts/focused-tests-by-hand.mjs run',
  );
  expect(workflow.jobs.run.strategy).toMatchObject({
    'max-parallel': 3,
    'fail-fast': false,
  });
  expect(text).not.toMatch(
    /secrets\.|: write|actions\/cache|upload-artifact|run: .*\$\{\{/,
  );
  for (const [id, job] of Object.entries(workflow.jobs)) {
    expect(job['runs-on']).toBe('ubuntu-24.04');
    const wait = job.steps.findIndex(
      (s) =>
        s.run ===
        `node scripts/browser-specs-by-hand.mjs wait --minutes=${id === 'choose' ? 20 : 5}`,
    );
    expect(wait).toBeGreaterThan(-1);
    const checkouts = job.steps.filter((s) =>
      s.uses?.startsWith('actions/checkout@'),
    );
    expect(checkouts).toHaveLength(2);
    for (const step of checkouts)
      expect(step.with?.['persist-credentials']).toBe(false);
    expect(job.steps.indexOf(checkouts[1])).toBeGreaterThan(wait);
    expect(checkouts[1].with?.ref).toBe(
      '$' +
        '{{ ' +
        (id === 'choose' ? 'steps.branch' : 'needs.choose') +
        '.outputs.sha }}',
    );
    expect(job.steps.filter((s) => s.env?.GITHUB_TOKEN)).toEqual([
      job.steps[wait],
    ]);
  }
});
