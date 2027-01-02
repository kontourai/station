import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { decideNightlyRetry, RETRY_JOB_NAME } from '../nightly-retry.mjs';

type Step = {
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
};
type Job = {
  name?: string;
  if?: string;
  needs?: string[];
  uses?: string;
  with?: Record<string, unknown>;
  permissions?: Record<string, string>;
  steps?: Step[];
};

const root = resolve(import.meta.dirname, '../..');
const makeTempDir = trackTempDirs();
const jobsOf = (file: string) =>
  (
    load(readFileSync(join(root, '.github/workflows', file), 'utf8')) as {
      jobs: Record<string, Job>;
    }
  ).jobs;
const nightly = jobsOf('nightly.yml');

/** Evaluates a whole expression, functions and `needs.a-b` included. */
function evaluate(expression: string | undefined, context: object): unknown {
  const inner = String(expression)
    .trim()
    .replace(/^\$\{\{|\}\}$/g, '')
    .replace(/needs\.\*\.result/g, 'results')
    .replace(/needs\.([\w-]+)/g, 'needs["$1"]');
  const values = {
    always: () => true,
    cancelled: () => false,
    contains: (list: string[], item: string) => list.includes(item),
    ...context,
  };
  return Function(
    ...Object.keys(values),
    `return (${inner})`,
  )(...Object.values(values));
}

const MAC = '2 · Stage native builds / Build macOS (sign + notarize)';
const WINDOWS =
  '2 · Stage native builds / Build Windows NSIS installer (updater sign + verify)';
const IOS =
  '2 · Stage native builds / Build iOS 254801 / Build, sign and audit IPA';
const SERVER_MAC =
  '3 · Portable server Nightly (dry run unless enabled) / Build 0.2.0-nightly.2026122301 / Build and smoke darwin-arm64';
const DESKTOP =
  '3 · Publish native cohort / Publish the complete desktop release';
const CLI = '3 · Publish CLI to npm nightly';

const ran = (name: string, conclusion = 'success') => ({
  name,
  status: 'completed',
  conclusion,
  runner_id: 1000588121,
  runner_name: 'GitHub Actions 1000588121',
  steps: [{ name: 'Set up job', conclusion: 'success' }],
});
/** The shape GitHub's jobs API returned for the Mac build of run 51403784955. */
const lost = (name: string) => ({
  name,
  status: 'completed',
  conclusion: 'cancelled',
  runner_id: 0,
  runner_name: '',
  steps: [],
});
const skipped = (name: string) => ({ ...lost(name), conclusion: 'skipped' });
const self = {
  ...ran(RETRY_JOB_NAME),
  status: 'in_progress',
  conclusion: null,
};

const decide = (jobs: object[], over: object = {}) =>
  decideNightlyRetry({
    jobs: [ran(CLI), skipped(DESKTOP), ...jobs, self],
    attempt: 1,
    paused: false,
    ...over,
  });

describe('the one retry of a Nightly', () => {
  it.each([
    ['the Windows build', [lost(WINDOWS)]],
    ['only Windows', [ran(MAC), lost(WINDOWS)]],
  ])('is granted when GitHub never started %s', (_label, jobs) => {
    const decision = decide(jobs);
    expect(decision.retry).toBe(true);
    expect(decision.reason).toMatch(
      /^Retrying once: GitHub never started Stage native builds \/ Build /,
    );
  });

  it.each([
    [
      'another job failed',
      [lost(MAC), ran(CLI, 'failure')],
      /npm nightly failed/,
    ],
    ['the build itself failed', [ran(MAC, 'failure')], /notarize\) failed/],
    [
      'a job ran out of time',
      [lost(IOS), ran(MAC, 'cancelled')],
      /notarize\) failed/,
    ],
    [
      'a job timed out',
      [lost(IOS), ran(MAC, 'timed_out')],
      /notarize\) failed/,
    ],
    ['the iOS build', [lost(IOS)], /Apple build allocation/],
    [
      'recovered iOS',
      [lost(IOS), ran(IOS.replace('iOS ', 'iOS again '))],
      /Apple build allocation/,
    ],
    [
      'an iOS replacement',
      [lost(IOS.replace('iOS ', 'iOS again '))],
      /Apple build allocation/,
    ],
    [
      'another native build and a Darwin archive',
      [lost(WINDOWS), lost(SERVER_MAC)],
      /Apple build allocation/,
    ],
    ['only the server was lost', [lost(SERVER_MAC)], /only lost native builds/],
    ['a publisher was lost', [lost(DESKTOP)], /only lost native builds/],
    [
      'a publisher was lost as well',
      [lost(MAC), lost(DESKTOP)],
      /complete desktop release, which is not retried/,
    ],
    ['nothing was lost', [], /no job was lost/],
    [
      'Mac allocation exhausted',
      [lost(MAC), lost(`${MAC} 2`), lost(`${MAC} 3`)],
      /during staging/,
    ],
    [
      'second Mac built',
      [lost(MAC), ran(`${MAC} 2`), lost(IOS)],
      /during staging/,
    ],
    [
      'second Mac failed',
      [lost(MAC), ran(`${MAC} 2`, 'failure')],
      /notarize\) 2 failed/,
    ],
  ])('is refused when %s', (_label, jobs, reason) => {
    const decision = decide(jobs);
    expect(decision.retry).toBe(false);
    expect(decision.reason).toMatch(/^Not retried: /);
    expect(decision.reason).toMatch(reason);
  });

  it('is refused while retries are paused, and says so', () => {
    expect(decide([lost(MAC)], { paused: true })).toEqual({
      retry: false,
      reason:
        'Not retried: retries are paused. GitHub never started Stage native builds / Build macOS (sign + notarize).',
    });
  });

  it('is given to the first attempt only, and the second one says how it ended', () => {
    const second = (jobs: object[]) => decide(jobs, { attempt: 2 });
    expect(second([ran(MAC)])).toEqual({
      retry: false,
      reason: 'Attempt 2 passed.',
    });
    expect(second([lost(MAC)])).toEqual({
      retry: false,
      reason:
        'GitHub again never started: Stage native builds / Build macOS (sign + notarize). Not retried again.',
    });
    expect(second([ran(MAC, 'failure'), lost(IOS)]).reason).toMatch(
      /^Attempt 2 failed: .*notarize\)\. Not retried again\.$/,
    );
  });

  it('refuses to decide from an unfinished or unreadable attempt', () => {
    expect(() =>
      decide([{ ...ran(MAC), status: 'in_progress', conclusion: null }]),
    ).toThrow(/still running/);
    expect(() =>
      decideNightlyRetry({ jobs: [lost(MAC)], attempt: 1, paused: false }),
    ).toThrow(/expected exactly one/);
    expect(() => decide([lost(MAC)], { attempt: Number.NaN })).toThrow(
      /attempt/,
    );
    expect(() => decide([{ ...lost(MAC), steps: undefined }])).toThrow(
      /no steps array/,
    );
  });

  it.each([
    ['', 'retry=true\n', 'Retrying once: '],
    ['yes', 'retry=false\n', 'Not retried: retries are paused.'],
  ])(
    'writes the answer and one summary line with the pause variable %j',
    (paused, output, summary) => {
      const dir = makeTempDir('station-nightly-retry-');
      const jobs = [ran(CLI), lost(WINDOWS), self];
      writeFileSync(
        join(dir, 'jobs.json'),
        JSON.stringify([{ total_count: jobs.length, jobs }]),
      );
      for (const file of ['output', 'summary'])
        writeFileSync(join(dir, file), '');
      const result = spawnSync(
        process.execPath,
        [join(root, 'scripts/nightly-retry.mjs'), join(dir, 'jobs.json')],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            GITHUB_RUN_ATTEMPT: '1',
            RETRY_PAUSED: paused,
            GITHUB_OUTPUT: join(dir, 'output'),
            GITHUB_STEP_SUMMARY: join(dir, 'summary'),
          },
          windowsHide: true,
          timeout: 30_000,
        },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(join(dir, 'output'), 'utf8')).toBe(output);
      const line = readFileSync(join(dir, 'summary'), 'utf8');
      expect(line.startsWith(summary)).toBe(true);
      expect(line.trimEnd()).not.toContain('\n');
    },
  );
});

describe('the Nightly job that decides', () => {
  const job = nightly.retry;

  it('has the name the script looks for and waits for every other job', () => {
    expect(job.name).toBe(RETRY_JOB_NAME);
    expect([...(job.needs ?? [])].sort()).toEqual(
      Object.keys(nightly)
        .filter((id) => id !== 'retry')
        .sort(),
    );
    const step = job.steps?.find((candidate) => candidate.id === 'decide');
    expect(step?.env?.RETRY_PAUSED).toBe(
      `\${{ ${'vars.STATION_RETRY_PAUSED'} }}`,
    );
    expect(job.permissions).toEqual({ contents: 'read', actions: 'read' });
  });

  it('names the jobs the workflows really have', () => {
    const stage = jobsOf('nightly-native-stage.yml');
    const prefix = nightly['native-stage'].name;
    expect(MAC).toBe(`${prefix} / ${stage['stage-macos'].name}`);
    expect(IOS).toBe(
      `${prefix} / ${stage['stage-ios'].name?.replace(/\$\{\{.*\}\}/, '254801')} / ${jobsOf('testflight-delivery.yml').deliver.name}`,
    );
    expect(SERVER_MAC).toBe(
      `${nightly['portable-nightly'].name} / ${jobsOf('portable-nightly-publish.yml').archives.name?.replace(/\$\{\{.*\}\}/, '0.2.0-nightly.2026122301')} / ${jobsOf(
        'portable-server-archives.yml',
      ).archive.name?.replace(/\$\{\{.*\}\}/, 'darwin-arm64')}`,
    );
  });

  it('never runs after a person cancelled, and decides every other night', () => {
    const runs = (
      results: string[],
      attempt = '1',
      cancelled = false,
      gate = 'success',
      ref = 'refs/heads/main',
    ) =>
      evaluate(job.if, {
        results,
        needs: { 'test-gate': { result: gate } },
        github: { ref, run_attempt: attempt },
        cancelled: () => cancelled,
      });
    expect(runs(['success', 'cancelled'])).toBe(true);
    expect(runs(['success', 'failure', 'skipped'])).toBe(true);
    expect(runs(['success', 'cancelled'], '2')).toBe(true);
    // A quiet night decides too, and the script answers "no job was lost".
    expect(runs(['success', 'skipped'])).toBe(true);
    expect(runs(['success', 'cancelled'], '1', true)).toBe(false);
    expect(runs(['success', 'cancelled'], '2', true)).toBe(false);
    expect(
      runs(['success', 'cancelled'], '1', false, 'success', 'refs/heads/x'),
    ).toBe(false);
    // Without a passed source gate no build was started, so none was lost.
    for (const gate of ['failure', 'cancelled', 'skipped'])
      expect(runs([gate, 'skipped'], '1', false, gate)).toBe(false);
  });

  it('decides a first attempt whose callers report nothing wrong', () => {
    // Runs 51775184807 and 51794216854 (2026-12-25) each lost the macOS, the
    // iOS and the darwin-arm64 server jobs to runners GitHub never provided.
    // The jobs that call those workflows reported neither a failure nor a
    // cancellation, so a condition on their results skipped this job.
    const lostNight = [ran(CLI), lost(MAC), lost(IOS), lost(SERVER_MAC), self];
    expect(
      evaluate(job.if, {
        results: lostNight.map(() => 'success'),
        needs: { 'test-gate': { result: 'success' } },
        github: { ref: 'refs/heads/main', run_attempt: '1' },
        cancelled: () => false,
      }),
    ).toBe(true);
    expect(
      decideNightlyRetry({ jobs: lostNight, attempt: 1, paused: false }),
    ).toEqual({
      retry: false,
      reason: 'Not retried: macOS allocation is handled during staging.',
    });
  });

  it('writes what the callers concluded before it decides', () => {
    const step = job.steps?.find((candidate) => candidate.id === 'decide');
    expect(step?.env?.CALLER_RESULTS).toBe(
      `\${{ format('native-stage={0} portable-nightly={1} native-cohort={2} nightly-cli={3}', needs['native-stage'].result, needs['portable-nightly'].result, needs['native-cohort'].result, needs['nightly-cli'].result) }}`,
    );
    const run = step?.run ?? '';
    const summary = run.indexOf(
      'echo "Jobs that call other workflows concluded: $CALLER_RESULTS" >> "$GITHUB_STEP_SUMMARY"',
    );
    const decision = run.lastIndexOf('node scripts/nightly-retry.mjs');
    expect(summary).toBeGreaterThan(0);
    expect(summary).toBeLessThan(decision);
  });

  it('reports an exhausted Mac as a failed producer even if the parent did not', () => {
    const step = job.steps?.find((entry) =>
      entry.if?.includes("stage == 'no-mac'"),
    );
    expect(step?.run).toContain('exit 1');
    for (const stage of [
      'ios',
      'no-mac',
      'unverified',
      'ready',
      'recovered',
      '',
    ]) {
      expect(
        evaluate(step?.if, {
          needs: { 'native-reservation': { outputs: { stage } } },
        }),
      ).toBe(stage === 'ios' || stage === 'no-mac' || stage === 'unverified');
    }
  });

  it('leaves the artifact only when it asks for a retry', () => {
    const upload = job.steps?.at(-1);
    expect(upload?.if).toBe("steps.decide.outputs.retry == 'true'");
    expect(upload?.with?.name).toBe(`nightly-retry-\${{ ${'github.run_id'} }}`);
  });
});

describe('the security decision of a rerun', () => {
  it('comes from the same scan, placed after the native builds', () => {
    const { name: _a, if: _b, needs: _c, ...first } = nightly.advisory;
    const { name, if: condition, needs, ...rerun } = nightly['advisory-rerun'];
    expect(rerun).toEqual(first);
    expect(needs).toEqual(['test-gate', 'native-stage']);
    const sha = 'a'.repeat(40);
    const gate = { result: 'success', outputs: { source_sha: sha } };
    const runs = (attempt: string, native: string, cancelled = false) =>
      evaluate(condition, {
        needs: { 'test-gate': gate, 'native-stage': { result: native } },
        github: { ref: 'refs/heads/main', sha, run_attempt: attempt },
        cancelled: () => cancelled,
      });
    expect(runs('1', 'failure')).toBe(false);
    expect(runs('2', 'success')).toBe(true);
    // A Mac that is lost again does not hold the server back.
    expect(runs('2', 'failure')).toBe(true);
    expect(runs('2', 'success', true)).toBe(false);
  });

  it.each(['native-cohort', 'portable-nightly'])(
    'reaches %s, which never gets a decision of another attempt',
    (id) => {
      expect(nightly[id].needs).toEqual(
        expect.arrayContaining([
          'advisory',
          'security-exception',
          'advisory-rerun',
        ]),
      );
      const read = (
        key: string,
        attempt: string,
        { scan = '', exception = '', rerun = '' },
      ) =>
        evaluate(String(nightly[id].with?.[key]), {
          needs: {
            advisory: { outputs: { decision: scan, policy_sha: scan } },
            'security-exception': { outputs: { decision: exception } },
            'advisory-rerun': {
              outputs: { decision: rerun, policy_sha: rerun },
            },
          },
          github: { run_attempt: attempt },
        });
      const decision = (attempt: string, values: object) =>
        read('security_decision', attempt, values);
      expect(decision('1', { scan: 'scan' })).toBe('scan');
      expect(decision('1', { exception: 'approved' })).toBe('approved');
      expect(decision('2', { scan: 'scan', rerun: 'again' })).toBe('again');
      expect(decision('2', { scan: 'scan', exception: 'approved' })).toBe('');
      expect(read('security_policy', '1', { scan: 'p1' })).toBe('p1');
      expect(read('security_policy', '2', { scan: 'p1', rerun: 'p2' })).toBe(
        'p2',
      );
    },
  );
});

describe('what a rerun builds again', () => {
  const upload = (file: string, job: string, name: string) =>
    jobsOf(file)[job].steps?.find((step) =>
      String(step.with?.name).startsWith(name),
    )?.with;

  it('keeps existing bytes during allocation recovery and permits overwrite only on a later run attempt', () => {
    const archive = upload(
      'portable-server-archives.yml',
      'archive',
      'station-server-',
    )?.overwrite;
    // Only the staged build, which uploads nothing to Apple.
    const ios = upload(
      'testflight-delivery.yml',
      'deliver',
      `station-\${{ inputs.channel }}-ios-staged-`,
    )?.overwrite;
    for (const run_attempt of ['1', '2']) {
      const github = { run_attempt };
      expect(evaluate(String(archive), { github })).toBe(run_attempt === '2');
      expect(
        evaluate(String(ios), { github, inputs: { delivery: 'build' } }),
      ).toBe(run_attempt === '2');
      expect(
        evaluate(String(ios), { github, inputs: { delivery: 'full' } }),
      ).toBe(false);
    }
  });
});

describe('the restart in Main: Health', () => {
  const job = jobsOf('main-health.yml')['retry-nightly'];
  const event = (over: object = {}) => ({
    github: {
      repository: 'kontourai/station',
      event: {
        workflow_run: {
          name: 'Nightly',
          run_attempt: 1,
          conclusion: 'failure',
          head_branch: 'main',
          head_repository: { full_name: 'kontourai/station' },
          ...over,
        },
      },
    },
  });

  it('acts on the first attempt of an unsuccessful Nightly on main only', () => {
    expect(evaluate(job.if, event())).toBe(true);
    expect(evaluate(job.if, event({ conclusion: 'cancelled' }))).toBe(true);
    for (const other of [
      { run_attempt: 2 },
      { conclusion: 'success' },
      { name: 'Nightly: Gallery' },
      { head_branch: 'topic' },
      { head_repository: { full_name: 'someone/station' } },
    ])
      expect(evaluate(job.if, event(other)), JSON.stringify(other)).toBe(false);
    expect(job.permissions).toEqual({ actions: 'write' });
  });

  // The step's shell is bash on the Linux runner it uses.
  it.skipIf(process.platform === 'win32').each([
    ['0', 0, false],
    ['1', 0, true],
    ['null', 1, false],
    ['', 1, false],
  ])('with an artifact count of %j', (count, status, restarted) => {
    const dir = makeTempDir('station-nightly-restart-');
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> "${dir}/calls"\ncase "$*" in *artifacts*) printf '%s\\n' '${count}' ;; esac\n`,
      { mode: 0o755 },
    );
    const result = spawnSync('bash', ['-c', job.steps?.[0].run ?? 'exit 99'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        GITHUB_REPOSITORY: 'kontourai/station',
        RUN_ID: '51403784955',
      },
      windowsHide: true,
      timeout: 30_000,
    });
    expect(result.status, result.stderr).toBe(status);
    const calls = readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n');
    expect(calls[0]).toContain('artifacts?name=nightly-retry-51403784955');
    expect(calls.slice(1)).toEqual(
      restarted
        ? [
            'api --method POST repos/kontourai/station/actions/runs/51403784955/rerun-failed-jobs',
          ]
        : [],
    );
  });
});
