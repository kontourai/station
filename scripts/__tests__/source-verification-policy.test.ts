import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { JSON_SCHEMA, load } from 'js-yaml';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  CHEAP_ONLY_DESCRIPTION,
  FAST_CHECKS_PROVISIONAL_STEP,
  HEAVY_DEFERRED_STEP,
  HEAVY_RAN_STEP,
  LANDING_PROOF_CONTEXT,
  LANDING_PROOF_STEP,
  reconcileSourceVerification,
} from '../source-verification-policy.mjs';

const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const advanced = 'c'.repeat(40);
const owner = {
  number: 42,
  state: 'open',
  base: { ref: 'main', sha: base, repo: { id: 1 } },
  head: { sha: head, ref: 'feature', repo: { id: 1 } },
};
const run = {
  id: 10,
  workflow_id: 123,
  path: '.github/workflows/ci.yml',
  head_sha: head,
  event: 'pull_request_target',
  status: 'completed',
  conclusion: 'success',
  run_attempt: 1,
  run_started_at: '2026-10-16T12:00:00Z',
  pull_requests: [owner],
};
const jobs = [
  'fast-checks plan',
  'fast-checks statics',
  'Fast checks execution',
  'Fork pull-request smoke',
].map((name, id) => ({
  id,
  name,
  status: 'completed',
  conclusion: name.startsWith('Fork') ? 'skipped' : 'success',
  // The jobs API lists every job's steps; the policy reads the aggregate's.
  steps: [] as Array<{ name: string; conclusion: string }>,
}));
// Observed run 38949134941: title bootstrap failed; all thirteen source jobs skipped.
const legacyMetadataJobs = [
  'PR title',
  'diff',
  'Exact full-diff classification',
  `fast-checks shard \${{ matrix.shard }}`,
  'UI entry bundle delta (report only)',
  'Repository source scans',
  'fast-checks plan',
  'fast-checks statics',
  'merge-integration-full-regression',
  "github.event_name == 'pull_request_target' && github.event.action == 'edited' && !github.event.changes.base && 'fast-checks (metadata only)' || 'fast-checks'",
  'Merge-queue regression',
  'full-regression',
  'manual-completion-diagnostics',
  'Fork pull-request smoke',
].map((name, id) => ({
  id: 117135772985 + id,
  name,
  status: 'completed',
  conclusion: id === 0 ? 'failure' : 'skipped',
}));

type Job = Omit<(typeof jobs)[number], 'conclusion' | 'steps'> & {
  conclusion: string | null;
  steps?: unknown;
};
type Run = Omit<typeof run, 'conclusion'> & {
  conclusion: string | null;
  head_branch?: string;
  name?: string;
  display_title?: string;
  referenced_workflows?: Array<{ path: string; sha: string; ref: string }>;
};

function fixture() {
  const state = {
    owners: structuredClone([owner]),
    heavyMode: '',
    triggerId: 10,
    platforms: [] as Run[],
    platformSummary: new Map<number, Run>(),
    runs: structuredClone([run]) as Run[],
    jobs: new Map<number, Job[]>([[10, structuredClone(jobs)]]),
    posts: [] as Array<{ state: string }>,
    postPaths: [] as string[],
    /** The second status, kept apart so each contract reads its own. */
    landings: [] as Array<{ state: string; description: string }>,
    postError: '',
    comparison: { status: 'ahead', merge_base_commit: { sha: base } },
    comparisons: new Map<
      string,
      { status: string; merge_base_commit: { sha: string } }
    >(),
    metadataRevision: base,
    mainRef: {
      ref: 'refs/heads/main',
      object: { type: 'commit', sha: base },
    },
    error: '',
    jobReadFailures: 0,
    jobEvidenceReads: 0,
    truncate: false,
    reads: 0,
    mainRefReads: 0,
    move: false,
    moveMain: false,
    onSecondSnapshot: undefined as (() => void) | undefined,
    metadataWorkflow: readFileSync(
      new URL('../../.github/workflows/ci.yml', import.meta.url),
      'utf8',
    ),
  };
  const serve = async <T>(use: (apiUrl: string) => Promise<T>) => {
    const handle = async (url: string, options: RequestInit) => {
      const parsed = new URL(url);
      const path = parsed.pathname.replace('/repos/kontourai/station/', '');
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), { status: 200 });
      if (options.method === 'POST') {
        const body = JSON.parse(String(options.body));
        if (body.context === state.postError)
          return new Response('', { status: 403 });
        if (body.context === LANDING_PROOF_CONTEXT) {
          expect(path).toBe(`statuses/${head}`);
          state.landings.push(body);
          return json({});
        }
        state.postPaths.push(path);
        state.posts.push(body);
        return json({});
      }
      if (state.error && path.includes(state.error))
        return new Response('', { status: 503 });
      for (const [file, name, id] of [
        ['build-ios.yml', 'PR: iOS build', 125],
        ['windows-pr-verification.yml', 'PR: Windows', 124],
      ] as const) {
        if (path === `actions/workflows/${file}`)
          return json({ id, name, path: `.github/workflows/${file}` });
        if (path === `actions/workflows/${id}/runs`) {
          const selected = state.platforms.filter(
            (run) => run.workflow_id === id,
          );
          return json({
            total_count: selected.length,
            workflow_runs: selected.map(
              (run) => state.platformSummary.get(run.id) ?? run,
            ),
          });
        }
      }
      if (path === 'actions/workflows/ci.yml')
        return json({
          id: 123,
          path: '.github/workflows/ci.yml',
          name: 'PR: CI',
        });
      if (parsed.pathname === '/repos/kontourai/station')
        return json({ id: 1 });
      if (path === 'git/ref/heads/main') {
        state.mainRefReads += 1;
        if (state.mainRefReads === 2) state.onSecondSnapshot?.();
        if (state.moveMain && state.mainRefReads === 2)
          state.mainRef.object.sha = advanced;
        return json(state.mainRef);
      }
      if (path === `commits/${head}/pulls`) {
        state.reads += 1;
        if (state.move && state.reads === 2) state.owners[0].head.ref = 'moved';
        return json(state.owners);
      }
      if (path === 'actions/workflows/123/runs')
        return json({
          total_count: state.runs.length + (state.truncate ? 1 : 0),
          workflow_runs: state.runs,
        });
      if (path === 'contents/.github/workflows/ci.yml') {
        expect(parsed.searchParams.get('ref')).toBe(state.metadataRevision);
        return json({
          path: '.github/workflows/ci.yml',
          encoding: 'base64',
          content: Buffer.from(state.metadataWorkflow).toString('base64'),
        });
      }
      if (path.startsWith('compare/'))
        return json(state.comparisons.get(path) ?? state.comparison);
      const detail = /^actions\/runs\/(\d+)$/.exec(path);
      if (detail)
        return json(
          [...state.runs, ...state.platforms].find(
            (entry) => entry.id === Number(detail[1]),
          ),
        );
      const attemptRoute = /^actions\/runs\/(\d+)\/attempts\/(\d+)$/.exec(path);
      if (attemptRoute)
        return json(
          [...state.runs, ...state.platforms].find(
            (entry) => entry.id === Number(attemptRoute[1]),
          ),
        );
      const jobRoute = /^actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/.exec(
        path,
      );
      if (jobRoute) {
        state.jobEvidenceReads += 1;
        if (state.jobEvidenceReads <= state.jobReadFailures)
          return new Response('', { status: 502 });
        const selected = state.jobs.get(Number(jobRoute[1])) ?? [];
        return json({ total_count: selected.length, jobs: selected });
      }
      throw new Error(`Unexpected API route ${url}`);
    };
    const server = createServer(async (req, res) => {
      try {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const response = await handle(`http://127.0.0.1${req.url}`, {
          method: req.method,
          ...(raw ? { body: raw } : {}),
        });
        res.writeHead(response.status, { 'content-type': 'application/json' });
        res.end(await response.text());
      } catch (error) {
        res.writeHead(500);
        res.end(String(error));
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    try {
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Missing fixture address');
      return await use(`http://127.0.0.1:${address.port}`);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  };
  const execute = async (eventName = 'workflow_dispatch', dryRun = false) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    return serve((apiUrl) =>
      reconcileSourceVerification({
        repository: 'kontourai/station',
        sourceSha: head,
        callerRunId: 10,
        dryRun,
        eventName,
        heavyMode: state.heavyMode,
        event: {
          action: 'completed',
          workflow_run: { id: state.triggerId, head_sha: head },
        },
        token: 'fixture',
        apiUrl,
      }),
    );
  };
  /**
   * The publisher exactly as the reusable workflow's step starts it: the
   * script's own entry point, with the environment GitHub gives a called
   * workflow (the caller's event name and run id) plus the step's env.
   */
  const executeCli = (env: Record<string, string>) =>
    serve(
      (apiUrl) =>
        new Promise<{ status: number | null; stderr: string }>(
          (resolve, reject) => {
            const child = spawn(
              process.execPath,
              [
                fileURLToPath(
                  new URL('../source-verification-policy.mjs', import.meta.url),
                ),
              ],
              {
                env: {
                  PATH: process.env.PATH ?? '',
                  GITHUB_REPOSITORY: 'kontourai/station',
                  GITHUB_API_URL: apiUrl,
                  GH_TOKEN: 'fixture',
                  ...env,
                },
                stdio: ['ignore', 'ignore', 'pipe'],
                windowsHide: true,
              },
            );
            let stderr = '';
            child.stderr.on('data', (chunk) => {
              stderr += chunk;
            });
            const timer = setTimeout(() => child.kill(), 20_000);
            child.on('error', reject);
            child.on('close', (status) => {
              clearTimeout(timer);
              resolve({ status, stderr });
            });
          },
        ),
    );
  const newer = (conclusion: string) => {
    state.runs.unshift({
      ...structuredClone(run),
      id: 11,
      run_started_at: '2026-10-16T12:01:00Z',
    });
    state.jobs.set(
      11,
      conclusion === 'skipped'
        ? legacyMetadataJobs.map((job) => ({
            ...job,
            conclusion: job.name === 'PR title' ? 'success' : 'skipped',
          }))
        : jobs.map((job) => ({ ...job, conclusion })),
    );
  };
  return { state, execute, executeCli, newer };
}

describe('source verification reconciler API boundary', () => {
  afterEach(() => vi.restoreAllMocks());
  function platformFixture() {
    const fixtureState = fixture();
    const { state } = fixtureState;
    state.heavyMode = 'when-armed';
    for (const [id, file, job] of [
      [124, 'windows-pr-verification.yml', 'Windows PR portable floor'],
      [125, 'build-ios.yml', 'build-ios-verification'],
    ] as const) {
      state.platforms.push({
        ...structuredClone(run),
        id,
        workflow_id: id,
        path: `.github/workflows/${file}`,
      });
      const row = {
        ...jobs[0],
        id,
        name: job,
        run_id: id,
        run_attempt: 1,
        head_sha: head,
      };
      state.jobs.set(id, [row]);
    }
    return fixtureState;
  }

  test('armed admission waits for both current platforms and a platform completion can release it', async () => {
    const { state, execute } = platformFixture();
    state.triggerId = 125;
    const ios = state.jobs.get(125)![0];
    ios.conclusion = 'skipped';
    expect((await execute('workflow_run')).state).toBe('pending');
    const marker = {
      name: 'Confirm no native iOS inputs',
      status: 'completed',
      conclusion: 'skipped',
    };
    state.jobs.get(125)!.push({
      ...ios,
      id: 126,
      name: 'classify',
      conclusion: 'success',
      steps: [marker],
    });
    expect((await execute('workflow_run')).state).toBe('pending');
    marker.conclusion = 'success';
    expect((await execute('workflow_run')).state).toBe('success');
    state.jobs.get(124)![0].conclusion = 'skipped';
    expect((await execute('workflow_run')).state).toBe('pending');
    state.jobs.get(124)![0].conclusion = 'failure';
    expect((await execute('workflow_run')).state).toBe('failure');
  });

  test.each([
    'missing',
    'foreign',
    'other branch',
    'older attempt',
    'in progress',
    'diverged',
    'wrong workflow',
    'stale job',
  ])('withholds armed admission for %s platform evidence', async (problem) => {
    const { state, execute } = platformFixture();
    const windows = state.platforms[0];
    if (problem === 'missing') state.platforms.shift();
    if (problem === 'foreign') windows.pull_requests[0].head.repo.id = 2;
    if (problem === 'other branch')
      windows.pull_requests[0].head.ref = 'foreign';
    if (problem === 'older attempt') windows.run_attempt = 2;
    if (problem === 'in progress') windows.status = 'in_progress';
    if (problem === 'diverged') windows.pull_requests[0].base.sha = advanced;
    if (problem === 'wrong workflow')
      windows.path = '.github/workflows/other.yml';
    if (problem === 'stale job')
      Object.assign(state.jobs.get(124)![0], { head_sha: advanced });
    expect((await execute()).state).toBe('pending');
  });
  test('preserves a pre-rollout proof until a new admission runs on the same head', async () => {
    const { state, execute, newer } = platformFixture();
    state.platforms = [];
    const admission = {
      ...jobs[0],
      id: 100,
      name: 'PR source admission',
      steps: [
        {
          name: 'Check current PR mergeability',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    };
    state.jobs.get(10)!.push(admission);
    expect((await execute()).state).toBe('success');
    newer('success');
    state.jobs.get(11)!.push({
      ...admission,
      steps: [
        {
          ...admission.steps[0],
          name: 'Check PR mergeability before platform verification',
        },
      ],
    });
    expect((await execute()).state).toBe('pending');
  });

  test('a platform completion cannot certify a missing source proof', async () => {
    const { state, execute } = platformFixture();
    state.triggerId = 124;
    state.runs = [];
    expect((await execute('workflow_run')).state).toBe('pending');
  });
  test('platform success and the every-push fallback each preserve source admission', async () => {
    const { state, execute } = platformFixture();
    expect((await execute()).state).toBe('success');
    state.platforms = [];
    state.heavyMode = 'every-push';
    expect((await execute()).state).toBe('success');
  });

  // `Landing proof` is what a head needs without the merge queue. Whatever
  // is missing, skipped, shortened, foreign or old keeps it from success,
  // even where `Source verification policy` accepts the head for the queue.
  describe('landing proof', () => {
    function landingFixture() {
      const value = platformFixture();
      const { state } = value;
      state.jobs
        .get(10)!
        .find((job) => job.name === 'Fast checks execution')!.steps = [
        { name: HEAVY_RAN_STEP, conclusion: 'success' },
        { name: LANDING_PROOF_STEP, conclusion: 'success' },
      ];
      return {
        ...value,
        landing: async (eventName?: string) => {
          state.landings.length = 0;
          await value.execute(eventName);
          expect(state.landings).toHaveLength(1);
          return state.landings[0];
        },
      };
    }
    const steps = (state: ReturnType<typeof fixture>['state'], id = 10) =>
      state.jobs.get(id)!.find((job) => job.name === 'Fast checks execution')!
        .steps as Array<{ name: string; conclusion: string }>;

    // #7133, run 52703780375. GitHub reports the lost job as cancelled
    // and the workflow as failed even though the replacement passed.
    function recoveredMac(winner = 2) {
      const value = landingFixture();
      const { state } = value;
      state.triggerId = 125;
      const ios = state.platforms[1];
      ios.conclusion = 'failure';
      const workflow = load(
        readFileSync(
          new URL('../../.github/workflows/build-ios.yml', import.meta.url),
          'utf8',
        ),
        { schema: JSON_SCHEMA },
      ) as {
        jobs: Record<string, { name?: string; steps: { name?: string }[] }>;
      };
      const rows = state.jobs.get(125)!;
      const template = rows.pop()!;
      function add(key: string, conclusion: string) {
        const job = workflow.jobs[key];
        const active = conclusion === 'success';
        const steps = [];
        if (active) {
          for (const { name } of job.steps) {
            if (!name) continue;
            const skipped = [
              'Confirm no native iOS inputs',
              'Prepare unsigned Stable push extensions',
              'Compile unsigned Stable push package',
            ].includes(name);
            steps.push({
              name,
              status: 'completed',
              conclusion: skipped ? 'skipped' : 'success',
            });
          }
        }
        const row = {
          ...template,
          id: 200 + rows.length,
          name: job.name ?? key,
          conclusion,
          labels: [
            job.name?.startsWith('iOS build attempt')
              ? 'macos-26'
              : 'ubuntu-24.04',
          ],
          runner_id: active ? 42 : 0,
          runner_name: active ? 'runner' : '',
          steps,
        };
        rows.push(row);
        return row;
      }
      add('queue-verdict', 'skipped');
      const classifier = add('classify', 'success');
      const first = add('build-ios-verification', 'cancelled');
      const confirm = add('confirm-first', 'success');
      const second = add('ios-second', winner === 2 ? 'success' : 'cancelled');
      add('confirm-second', winner === 2 ? 'skipped' : 'success');
      const third = add('ios-third', winner === 2 ? 'skipped' : 'success');
      add('confirm-third', 'skipped');
      const verdict = add('ios-verdict', 'success');
      return {
        ...value,
        windows: state.platforms[0],
        ios,
        rows,
        classifier,
        first,
        confirm,
        second,
        third,
        verdict,
      };
    }

    test.each([2, 3])(
      'accepts a confirmed Mac recovery on try %i for both statuses',
      async (winner) => {
        const { state, landing } = recoveredMac(winner);
        expect((await landing('workflow_run')).state).toBe('success');
        expect(state.posts.at(-1)?.state).toBe('success');
      },
    );

    test.each([
      ['ios', { conclusion: 'cancelled' }],
      ['ios', { conclusion: 'skipped' }],
      ['ios', { status: 'in_progress' }],
      ['ios', { run_attempt: 2 }],
      ['windows', { conclusion: 'failure' }],
      ['classifier', { conclusion: 'failure' }],
      ['first', { conclusion: 'failure' }],
      ['first', { conclusion: 'timed_out' }],
      ['first', { conclusion: 'skipped' }],
      ['first', { runner_id: 12 }],
      ['first', { runner_id: undefined }],
      ['first', { runner_name: 'mac' }],
      ['first', { labels: ['ubuntu-24.04'] }],
      ['first', { steps: [{ name: 'start' }] }],
      ['first', { steps: undefined }],
      ['first', { steps: null }],
      ['third', { steps: null }],
      ['third', { steps: undefined }],
      ['confirm', { head_sha: advanced }],
      ['confirm', { conclusion: 'skipped' }],
      ['confirm', { steps: [] }],
      ['second', { run_id: 999 }],
      ['second', { conclusion: 'failure' }],
      ['second', { runner_id: 0 }],
      ['third', { name: 'confirm-first' }],
      ['third', { conclusion: 'success' }],
      ['verdict', { conclusion: 'skipped' }],
      ['verdict', { steps: [] }],
    ] as const)(
      'withholds Mac recovery after changing %s to %j',
      async (role, change) => {
        const proof = recoveredMac();
        Object.assign(proof[role], change);
        expect((await proof.landing('workflow_run')).state).toBe('pending');
        expect(proof.state.posts.at(-1)?.state).toBe('pending');
      },
    );

    test.each([
      'missing confirmation',
      'additional failure',
      'conflicting exclusion',
      'failed build step',
      'missing smoke step',
      'skipped package check',
      'duplicate confirmation step',
      'cancelled run summary',
      'stale run summary',
      'replaced job between reads',
      'newer incomplete run',
      'tied conflicting run',
    ])('withholds Mac recovery for %s', async (problem) => {
      const { state, ios, rows, first, confirm, classifier, second, landing } =
        recoveredMac();
      if (problem === 'missing confirmation')
        rows.splice(rows.indexOf(confirm), 1);
      if (problem === 'additional failure')
        rows.push({ ...first, id: 901, name: 'extra', conclusion: 'failure' });
      if (problem === 'conflicting exclusion')
        classifier.steps.at(-1)!.conclusion = 'success';
      if (problem === 'failed build step')
        second.steps[0].conclusion = 'failure';
      if (problem === 'missing smoke step')
        second.steps = second.steps.filter(
          (s) => !s.name.includes('WKWebView'),
        );
      if (problem === 'skipped package check')
        second.steps.find(
          (step) => step.name === 'Verify and package simulator artifact',
        )!.conclusion = 'skipped';
      if (problem === 'duplicate confirmation step')
        confirm.steps.push(confirm.steps[0]);
      if (problem === 'cancelled run summary')
        state.platformSummary.set(ios.id, { ...ios, conclusion: 'cancelled' });
      if (problem === 'stale run summary')
        state.platformSummary.set(ios.id, { ...ios, run_attempt: 2 });
      if (problem === 'replaced job between reads') {
        state.onSecondSnapshot = () => {
          second.id = 902;
        };
      }
      if (
        problem === 'newer incomplete run' ||
        problem === 'tied conflicting run'
      ) {
        state.platforms.push({
          ...ios,
          id: 120,
          run_started_at:
            problem === 'tied conflicting run'
              ? ios.run_started_at
              : '2026-10-16T13:00:00Z',
          conclusion: 'cancelled',
        });
      }
      expect((await landing('workflow_run')).state).toBe('pending');
      expect(state.posts.at(-1)?.state).toBe('pending');
    });

    test('accepts recovery with explicit nulls for a missing runner on a fresh workflow attempt', async () => {
      const { ios, first, second, rows, landing, state } = recoveredMac(3);
      ios.run_attempt = 2;
      for (const row of rows) Object.assign(row, { run_attempt: 2 });
      for (const job of [first, second])
        Object.assign(job, { runner_id: null, runner_name: null });
      expect((await landing()).state).toBe('success');
      expect(state.posts.at(-1)?.state).toBe('success');
    });

    test('a failed iOS verdict stays red even after a replacement Mac', async () => {
      const { state, verdict, landing } = recoveredMac();
      verdict.conclusion = 'failure';
      expect((await landing('workflow_run')).state).toBe('failure');
      expect(state.posts.at(-1)?.state).toBe('failure');
    });

    test('is green only next to a complete run and both platforms', async () => {
      const { state, landing } = landingFixture();
      expect(await landing()).toEqual({
        context: LANDING_PROOF_CONTEXT,
        state: 'success',
        description: 'Every landing check passed on this head',
      });
      expect(state.posts.at(-1)?.state).toBe('success');
    });

    test.each<
      [string, (state: ReturnType<typeof fixture>['state']) => void, string]
    >([
      [
        'a run from before the landing checks',
        (state) => steps(state).pop(),
        'success',
      ],
      [
        'a run that judged itself incomplete',
        (state) => {
          steps(state)[1].conclusion = 'skipped';
        },
        'success',
      ],
      [
        'a Windows run that could shorten its floor',
        (state) => {
          state.jobs.get(124)![0].steps = [
            { name: 'Classify duplicate PR feedback', conclusion: 'success' },
          ];
        },
        'success',
      ],
      [
        'a Windows run without a step inventory',
        (state) => {
          state.jobs.get(124)![0].steps = undefined;
        },
        'success',
      ],
      [
        'a skipped Windows floor',
        (state) => {
          state.jobs.get(124)![0].conclusion = 'skipped';
        },
        'pending',
      ],
      [
        'an iPhone build skipped without the classifier saying why',
        (state) => {
          state.jobs.get(125)![0].conclusion = 'skipped';
        },
        'pending',
      ],
      [
        'no platform runs while the setting leaves them out',
        (state) => {
          state.platforms = [];
          state.heavyMode = 'every-push';
        },
        'success',
      ],
      [
        'a release pull request without its platforms',
        (state) => {
          state.platforms = [];
          for (const pr of [state.owners[0], state.runs[0].pull_requests[0]])
            pr.head.ref = 'changeset-release/main';
          Object.assign(state.owners[0], {
            user: { login: 'station-automation[bot]' },
          });
        },
        'success',
      ],
      [
        'a second pull request on the same commit without a proof',
        (state) => {
          state.owners.push({
            ...structuredClone(owner),
            number: 43,
            head: { ...owner.head, ref: 'other' },
          });
        },
        'pending',
      ],
      [
        'a deferred run',
        (state) => {
          state.jobs
            .get(10)!
            .find((job) => job.name === 'Fast checks execution')!.steps = [
            { name: HEAVY_DEFERRED_STEP, conclusion: 'success' },
            { name: HEAVY_RAN_STEP, conclusion: 'skipped' },
          ];
        },
        'pending',
      ],
    ])('stays pending for %s', async (_name, change, source) => {
      const { state, landing } = landingFixture();
      change(state);
      expect((await landing()).state).toBe('pending');
      expect(state.posts.at(-1)?.state).toBe(source);
    });

    test('says so when the plan deferred tests', async () => {
      const { state, landing } = landingFixture();
      steps(state).push({
        name: FAST_CHECKS_PROVISIONAL_STEP,
        conclusion: 'success',
      });
      const { state: verdict, description } = await landing();
      expect(verdict).toBe('success');
      expect(description).toContain('provisional');
      // GitHub stores this text; ci-merge-group-verdict.mjs reuses only it.
      expect(description).toBe(
        'Every landing check passed on this head (provisional: ci-fast/test-full deferred to full qualification)',
      );
      // GitHub refuses a longer status description.
      expect(description.length).toBeLessThanOrEqual(140);
    });

    test('accepts an iPhone build that the trusted classifier excluded', async () => {
      const { state, landing } = landingFixture();
      const [ios] = state.jobs.get(125)!;
      ios.conclusion = 'skipped';
      state.jobs.get(125)!.push({
        ...ios,
        id: 126,
        name: 'classify',
        conclusion: 'success',
        steps: [
          {
            name: 'Confirm no native iOS inputs',
            status: 'completed',
            conclusion: 'success',
          },
        ],
      });
      expect((await landing()).state).toBe('success');
    });

    test('never lets a fork head land by its own run', async () => {
      const { state, landing } = landingFixture();
      for (const pr of [state.owners[0], state.runs[0].pull_requests[0]])
        pr.head.repo.id = 2;
      for (const run of state.platforms) run.pull_requests[0].head.repo.id = 2;
      state.jobs
        .get(10)!
        .find((job) => job.name === 'Fork pull-request smoke')!.conclusion =
        'success';
      expect(await landing()).toMatchObject({
        state: 'pending',
        description: expect.stringContaining('maintainer branch'),
      });
      expect(state.posts.at(-1)?.state).toBe('success');
    });

    test('turns red with the platform that failed', async () => {
      const { state, landing } = landingFixture();
      state.jobs.get(124)![0].conclusion = 'failure';
      expect((await landing()).state).toBe('failure');
    });

    test('a newer incomplete run takes the proof back', async () => {
      const { state, landing, newer } = landingFixture();
      newer('success');
      expect((await landing()).state).toBe('pending');
      state.jobs
        .get(11)!
        .find((job) => job.name === 'Fast checks execution')!.steps = [
        { name: LANDING_PROOF_STEP, conclusion: 'success' },
      ];
      expect((await landing()).state).toBe('success');
    });

    test('gives a merge-group head none', async () => {
      const { state, execute } = landingFixture();
      state.owners = [];
      state.runs[0].event = 'merge_group';
      state.runs[0].head_branch = 'gh-readonly-queue/main/pr-42';
      expect((await execute('merge_group')).state).toBe('success');
      expect(state.landings).toEqual([]);
    });

    test.each([
      ['evidence that moves', 'moveMain'],
      ['evidence that cannot be read', 'error'],
    ])('replaces an older green after %s', async (_name, problem) => {
      const { state, execute } = landingFixture();
      if (problem === 'moveMain') state.moveMain = true;
      else state.error = 'attempts';
      await execute().catch(() => undefined);
      expect(state.landings.at(-1)?.state).toBe('pending');
      expect(state.posts.at(-1)?.state).toBe('pending');
    });

    test('publishes no source success when the landing status was refused', async () => {
      const { state, execute } = landingFixture();
      state.postError = LANDING_PROOF_CONTEXT;
      await expect(execute()).rejects.toThrow('403');
      expect(state.posts).toEqual([]);
    });
  });

  // STATION_PR_HEAVY_CHECKS: only a run that ran the heavy checks verifies.
  test.each([
    [
      'cheap-only',
      [
        [HEAVY_DEFERRED_STEP, 'success'],
        [HEAVY_RAN_STEP, 'skipped'],
      ],
      { state: 'pending', description: CHEAP_ONLY_DESCRIPTION },
    ],
    [
      'heavy',
      [
        [HEAVY_DEFERRED_STEP, 'skipped'],
        [HEAVY_RAN_STEP, 'success'],
      ],
      { state: 'success' },
    ],
    [
      'contradictory markers',
      [
        [HEAVY_DEFERRED_STEP, 'success'],
        [HEAVY_RAN_STEP, 'success'],
      ],
      { state: 'pending' },
    ],
    [
      'ran marker skipped alone',
      [[HEAVY_RAN_STEP, 'skipped']],
      { state: 'pending' },
    ],
    ['pre-switch run without markers', [], { state: 'success' }],
  ] as const)(
    'a %s aggregate publishes %j',
    async (_name, markers, expected) => {
      const { state, execute } = fixture();
      const aggregate = state.jobs
        .get(10)
        ?.find((job) => job.name === 'Fast checks execution');
      if (!aggregate) throw new Error('Expected the aggregate job.');
      Object.assign(aggregate, {
        steps: markers.map(([name, conclusion]) => ({ name, conclusion })),
      });
      expect(await execute()).toMatchObject(expected);
    },
  );
  test.each([HEAVY_RAN_STEP, HEAVY_DEFERRED_STEP])(
    'skipped statics cannot qualify a head with %s',
    async (name) => {
      const { state, execute } = fixture();
      const rows = state.jobs.get(10)!;
      rows.find((job) => job.name === 'fast-checks statics')!.conclusion =
        'skipped';
      rows.find((job) => job.name === 'Fast checks execution')!.steps = [
        { name, conclusion: 'success' },
      ];
      const verdict = await execute();
      expect(verdict.state).toBe('pending');
      if (name === HEAVY_DEFERRED_STEP)
        expect(verdict.description).toBe(CHEAP_ONLY_DESCRIPTION);
    },
  );

  test('an aggregate without a step inventory never reads verified', async () => {
    const { state, execute } = fixture();
    const aggregate = state.jobs
      .get(10)
      ?.find((job) => job.name === 'Fast checks execution');
    if (!aggregate) throw new Error('Expected the aggregate job.');
    Object.assign(aggregate, { steps: 'unavailable' });
    expect((await execute()).state).toBe('pending');
  });
  test('a successful run of a non-CI workflow cannot qualify a PR source', async () => {
    const { state, execute } = fixture();
    state.runs = [
      {
        ...run,
        path: '.github/workflows/unrelated-manual-job.yml',
        event: 'workflow_dispatch',
      },
    ];
    expect((await execute()).state).toBe('pending');
    expect(state.posts).not.toContainEqual(
      expect.objectContaining({ state: 'success' }),
    );
  });
  test('a skipped journeys leg on a slim PR run does not block an otherwise green source proof', async () => {
    const { state, execute } = fixture();
    state.jobs.get(10)?.push({
      id: 41,
      name: 'fast-checks journeys',
      status: 'completed',
      conclusion: 'skipped',
    });
    expect((await execute()).state).toBe('success');
  });
  test('a zero-compute deferred run with plan and statics skipped reads pending with the arming hint', async () => {
    const { state, execute } = fixture();
    state.jobs.set(10, [
      {
        id: 1,
        name: 'PR source admission',
        status: 'completed',
        conclusion: 'success',
      },
      {
        id: 2,
        name: 'fast-checks plan',
        status: 'completed',
        conclusion: 'skipped',
      },
      {
        id: 3,
        name: 'fast-checks statics',
        status: 'completed',
        conclusion: 'skipped',
      },
      {
        id: 4,
        name: 'Fork pull-request smoke',
        status: 'completed',
        conclusion: 'skipped',
      },
      {
        id: 5,
        name: 'fast-checks',
        status: 'completed',
        conclusion: 'success',
        steps: [{ name: HEAVY_DEFERRED_STEP, conclusion: 'success' }],
      },
    ]);
    expect(await execute()).toEqual({
      state: 'pending',
      description: CHEAP_ONLY_DESCRIPTION,
    });
  });
  test('a Windows run skipped with trusted classifier confirmation passes both Source verification policy and Landing proof', async () => {
    const { state, execute } = fixture();
    state.heavyMode = 'when-armed';
    state.jobs.set(10, [
      {
        id: 1,
        name: 'PR source admission',
        status: 'completed',
        conclusion: 'success',
      },
      {
        id: 2,
        name: 'fast-checks plan',
        status: 'completed',
        conclusion: 'success',
      },
      {
        id: 3,
        name: 'fast-checks statics',
        status: 'completed',
        conclusion: 'success',
      },
      {
        id: 4,
        name: 'fast-checks journeys',
        status: 'completed',
        conclusion: 'skipped',
      },
      {
        id: 5,
        name: 'Fork pull-request smoke',
        status: 'completed',
        conclusion: 'skipped',
      },
      {
        id: 6,
        name: 'fast-checks',
        status: 'completed',
        conclusion: 'success',
        steps: [
          { name: HEAVY_RAN_STEP, conclusion: 'success' },
          { name: LANDING_PROOF_STEP, conclusion: 'success' },
        ],
      },
    ]);
    state.platforms = [
      {
        ...structuredClone(run),
        id: 124,
        workflow_id: 124,
        path: '.github/workflows/windows-pr-verification.yml',
      },
      {
        ...structuredClone(run),
        id: 125,
        workflow_id: 125,
        path: '.github/workflows/build-ios.yml',
      },
    ];
    state.jobs.set(124, [
      {
        id: 201,
        run_id: 124,
        run_attempt: 1,
        head_sha: head,
        name: 'Classify Windows PR inputs',
        status: 'completed',
        conclusion: 'success',
        steps: [
          {
            name: 'Confirm no Windows-specific inputs',
            status: 'completed',
            conclusion: 'success',
          },
        ],
      } as Job,
      {
        id: 202,
        run_id: 124,
        run_attempt: 1,
        head_sha: head,
        name: 'Windows PR portable floor',
        status: 'completed',
        conclusion: 'skipped',
        steps: [],
      } as Job,
    ]);
    state.jobs.set(125, [
      {
        id: 301,
        run_id: 125,
        run_attempt: 1,
        head_sha: head,
        name: 'classify',
        status: 'completed',
        conclusion: 'success',
        steps: [
          {
            name: 'Confirm no native iOS inputs',
            status: 'completed',
            conclusion: 'success',
          },
        ],
      } as Job,
      {
        id: 302,
        run_id: 125,
        run_attempt: 1,
        head_sha: head,
        name: 'build-ios-verification',
        status: 'completed',
        conclusion: 'skipped',
        steps: [],
      } as Job,
    ]);
    expect((await execute()).state).toBe('success');
    expect(state.landings.at(-1)?.state).toBe('success');
  });
  test('a failed journeys leg overrides an apparently green aggregate', async () => {
    const { state, execute } = fixture();
    state.jobs.get(10)?.push({
      id: 41,
      name: 'fast-checks journeys',
      status: 'completed',
      conclusion: 'failure',
    });
    expect((await execute()).state).toBe('failure');
  });
  test('recognises a skipped statics matrix before its display name expands', async () => {
    const { state, execute, newer } = fixture();
    newer('skipped');
    const row = state.jobs
      .get(11)
      ?.find((job) => job.name === 'fast-checks statics');
    if (!row) throw new Error('missing statics fixture');
    row.name = `fast-checks \${{ matrix.part }}`;
    expect((await execute()).state).toBe('success');
  });
  test('publishes exact source success, ignoring a later completed metadata suite with literal skipped name', async () => {
    const { state, execute, newer } = fixture();
    newer('skipped');
    state.jobs.get(11)?.push({
      id: 12,
      name: "github.event.action == 'edited' && 'metadata' || 'fast-checks'",
      status: 'completed',
      conclusion: 'skipped',
    });
    expect((await execute()).state).toBe('success');
    expect(state.posts).toMatchObject([
      { context: 'Source verification policy', state: 'success' },
    ]);
  });
  // #1706: a green over a plan that deferred ci-fast must not read as a
  // full run's green on the required status.
  test.each([
    {
      conclusion: 'success',
      description:
        'All exact-owner source proofs succeeded (provisional: ci-fast/test-full deferred to full qualification)',
    },
    {
      conclusion: 'skipped',
      description: 'All exact-owner source proofs succeeded',
    },
  ])(
    'a provisional marker step that finished $conclusion publishes "$description"',
    async ({ conclusion, description }) => {
      const { state, execute } = fixture();
      const aggregate = state.jobs
        .get(10)
        ?.find((job) => job.name === 'Fast checks execution');
      if (!aggregate) throw new Error('Expected the aggregate job.');
      Object.assign(aggregate, {
        steps: [
          { name: 'Verify fast-checks shard receipts', conclusion: 'success' },
          { name: FAST_CHECKS_PROVISIONAL_STEP, conclusion },
        ],
      });
      expect(await execute()).toEqual({ state: 'success', description });
      expect(state.posts).toEqual([
        {
          context: 'Source verification policy',
          state: 'success',
          description,
        },
      ]);
    },
  );
  test.each(['failure', 'cancelled', 'timed_out', 'unknown'])(
    'newer source %s prevents older success reuse',
    async (conclusion) => {
      const { execute, newer } = fixture();
      newer(conclusion);
      expect((await execute()).state).toBe(
        conclusion === 'unknown' ? 'pending' : 'failure',
      );
    },
  );
  test('missing jobs and in-progress metadata classification remain pending', async () => {
    const { state, execute, newer } = fixture();
    newer('skipped');
    state.runs[0].status = 'in_progress';
    expect((await execute()).state).toBe('pending');
    state.runs[0].status = 'completed';
    state.jobs.set(11, []);
    expect((await execute()).state).toBe('pending');
  });
  test('legacy genuine aggregate name remains accepted but duplicate producers refuse success', async () => {
    const { state, execute } = fixture();
    state.jobs.get(10)![2].name = 'fast-checks';
    expect((await execute()).state).toBe('success');
    state.jobs.get(10)!.push({ ...jobs[2], id: 99 });
    await expect(execute()).rejects.toThrow('Ambiguous');
    expect(state.posts.at(-1)?.state).toBe('pending');
  });
  test('main advancement retains valid source proof while divergence refuses it', async () => {
    const { state, execute } = fixture();
    state.owners[0].base.sha = advanced;
    expect((await execute()).state).toBe('success');
    state.comparison.status = 'diverged';
    expect((await execute()).state).toBe('pending');
  });
  test('all open main PR owners of a shared head require their own bound proof', async () => {
    const { state, execute } = fixture();
    state.owners.push({ ...structuredClone(owner), number: 43 });
    expect((await execute()).state).toBe('pending');
  });
  test('fork smoke proves only a fork owner, never a failed same-repository source lane', async () => {
    const { state, execute } = fixture();
    state.owners[0].head.repo.id = 2;
    state.runs[0].pull_requests[0].head.repo.id = 2;
    state.jobs.set(
      10,
      jobs.map((job) => ({
        ...job,
        conclusion: job.name.startsWith('Fork') ? 'success' : 'skipped',
      })),
    );
    expect((await execute()).state).toBe('success');
    state.owners[0].head.repo.id = 1;
    state.runs[0].pull_requests[0].head.repo.id = 1;
    expect((await execute()).state).toBe('pending');
  });
  test.each(['head', 'base', 'repo', 'event', 'path'])(
    'rejects source identity mismatch: %s',
    async (kind) => {
      const { state, execute } = fixture();
      if (kind === 'head') state.runs[0].head_sha = 'd'.repeat(40);
      if (kind === 'base') state.runs[0].pull_requests[0].base.ref = 'other';
      if (kind === 'repo') state.runs[0].pull_requests[0].head.repo.id = 2;
      if (kind === 'event') state.runs[0].event = 'push';
      if (kind === 'path') state.runs[0].path = '.github/workflows/other.yml';
      expect((await execute()).state).toBe('pending');
    },
  );
  test.each(['owner', 'main'])(
    'rereads %s authority before publishing and refuses a changed snapshot',
    async (authority) => {
      const { state, execute } = fixture();
      if (authority === 'owner') state.move = true;
      else state.moveMain = true;
      expect((await execute()).state).toBe('pending');
      expect(state.posts).not.toContainEqual(
        expect.objectContaining({ state: 'success' }),
      );
    },
  );
  test.each(['ref', 'type', 'sha'])(
    'an untrusted main %s cannot publish source success',
    async (field) => {
      const { state, execute } = fixture();
      if (field === 'ref') state.mainRef.ref = 'refs/heads/feature';
      if (field === 'type') state.mainRef.object.type = 'tag';
      if (field === 'sha') state.mainRef.object.sha = 'untrusted';
      await expect(execute()).rejects.toThrow();
      expect(state.posts).toMatchObject([
        { context: 'Source verification policy', state: 'pending' },
      ]);
    },
  );
  test.each(['api', 'pagination'])(
    'unavailable %s evidence invalidates old success with pending',
    async (kind) => {
      const { state, execute } = fixture();
      if (kind === 'api') state.error = 'attempts';
      else state.truncate = true;
      await expect(execute()).rejects.toThrow();
      expect(state.posts.at(-1)?.state).toBe('pending');
    },
  );
  test('recovers a transient jobs GET and still reconciles two complete snapshots', async () => {
    const { state, execute } = fixture();
    state.jobReadFailures = 2;

    expect((await execute()).state).toBe('success');
    expect(state.jobEvidenceReads).toBe(4);
    expect(state.posts).toMatchObject([{ state: 'success' }]);
  });

  test('exhausted jobs GET recovery publishes only pending', async () => {
    const { state, execute } = fixture();
    state.jobReadFailures = 3;

    await expect(execute()).rejects.toThrow('GitHub API 502');
    expect(state.jobEvidenceReads).toBe(3);
    expect(state.posts).toMatchObject([{ state: 'pending' }]);
  });

  test('workflow lifecycle reconciles a later source completion after an earlier pending event', async () => {
    const { state, execute } = fixture();
    state.jobs.get(10)![2].status = 'in_progress';
    expect((await execute('workflow_run')).state).toBe('pending');
    state.jobs.get(10)![2].status = 'completed';
    expect((await execute('workflow_run')).state).toBe('success');
  });
  test('only an exact main queue synthetic head can use merge-group source proof', async () => {
    const { state, execute } = fixture();
    state.owners = [];
    state.runs[0].event = 'merge_group';
    state.runs[0].head_branch = 'gh-readonly-queue/main/pr-42-example';
    expect((await execute()).state).toBe('success');
    state.runs[0].head_branch = 'feature';
    expect((await execute()).state).toBe('pending');
  });
  // The queue aggregate runs the trusted base publisher in the merge group.
  // GitHub supplies its event and run ID. The step passes the queue head as SOURCE_SHA.
  const mergeGroupRun = (state: ReturnType<typeof fixture>['state']) => {
    state.owners = [];
    Object.assign(state.runs[0], {
      event: 'merge_group',
      head_branch: `gh-readonly-queue/main/pr-42-${base}`,
      status: 'in_progress',
      conclusion: null,
    });
  };
  const inRunEnv = {
    GITHUB_EVENT_NAME: 'merge_group',
    GITHUB_RUN_ID: '10',
    SOURCE_SHA: head,
  };
  test('a merge-group caller publishes its own completed proof on the queue head while its run is still in progress', async () => {
    const { state, executeCli } = fixture();
    mergeGroupRun(state);
    const result = await executeCli(inRunEnv);
    expect(result.status, result.stderr).toBe(0);
    expect(state.postPaths).toEqual([`statuses/${head}`]);
    expect(state.posts).toEqual([
      {
        context: 'Source verification policy',
        state: 'success',
        description: 'All exact-owner source proofs succeeded',
      },
    ]);
  });
  test.each([
    ['in_progress', 'pending'],
    ['failure', 'failure'],
    ['cancelled', 'failure'],
  ] as const)(
    'a merge-group caller whose aggregate is %s publishes %s, never success',
    async (outcome, expected) => {
      const { state, executeCli } = fixture();
      mergeGroupRun(state);
      const aggregate = state.jobs.get(10)![2];
      if (outcome === 'in_progress')
        Object.assign(aggregate, { status: 'in_progress', conclusion: null });
      else aggregate.conclusion = outcome;
      const result = await executeCli(inRunEnv);
      expect(result.status, result.stderr).toBe(0);
      expect(state.postPaths).toEqual([`statuses/${head}`]);
      expect(state.posts.map((post) => post.state)).toEqual([expected]);
    },
  );
  test('a merge-group caller cannot publish for a head its own run did not build', async () => {
    const { state, executeCli } = fixture();
    mergeGroupRun(state);
    state.runs[0].head_sha = advanced;
    const result = await executeCli(inRunEnv);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Untrusted triggering run');
    expect(state.posts.map((post) => post.state)).toEqual(['pending']);
  });
  test('the in-run merge-group verdict and the later lifecycle reconciles agree, so neither resets the other', async () => {
    const { state, execute, executeCli } = fixture();
    mergeGroupRun(state);
    expect((await executeCli(inRunEnv)).status).toBe(0);
    // A late `requested` reconcile reads the same completed proof jobs.
    expect((await execute('workflow_run')).state).toBe('success');
    // `completed` arrives after the run's tail (title, Merge-queue
    // regression) finished; the proof jobs and so the verdict are unchanged.
    Object.assign(state.runs[0], {
      status: 'completed',
      conclusion: 'success',
    });
    expect((await execute('workflow_run')).state).toBe('success');
    expect(state.postPaths).toEqual(Array(3).fill(`statuses/${head}`));
    expect(state.posts.map((post) => post.state)).toEqual([
      'success',
      'success',
      'success',
    ]);
  });
  test('source completion caller publishes before unrelated optional workflow jobs finish', async () => {
    const { state, execute } = fixture();
    state.runs[0].status = 'in_progress';
    expect((await execute('pull_request_target')).state).toBe('success');
  });
  test('a new attempt with unmaterialized source jobs cannot borrow prior-attempt success', async () => {
    const { state, execute } = fixture();
    state.runs[0].run_attempt = 2;
    state.jobs.set(10, []);
    expect((await execute('workflow_run')).state).toBe('pending');
  });
  test.each(['in_progress', 'failure'])(
    'old run ID with later rerun %s dominates a newer successful run ID',
    async (condition) => {
      const { state, execute, newer } = fixture();
      newer('success');
      const old = state.runs.find((entry) => entry.id === 10)!;
      old.run_attempt = 2;
      old.run_started_at = '2026-10-16T12:02:00Z';
      if (condition === 'in_progress')
        state.jobs.get(10)![2].status = 'in_progress';
      else state.jobs.get(10)![2].conclusion = 'failure';
      expect((await execute()).state).toBe(
        condition === 'in_progress' ? 'pending' : 'failure',
      );
    },
  );
  test('operator dry run reports evidence and would-publish state without any status writes, including error fallback', async () => {
    const { state, execute } = fixture();
    expect((await execute('workflow_dispatch', true)).state).toBe('success');
    expect(state.posts).toEqual([]);
    state.error = 'attempts';
    await expect(execute('workflow_dispatch', true)).rejects.toThrow();
    expect(state.posts).toEqual([]);
  });
  test('completed metadata recovery repairs pending from a source caller racing unmaterialized metadata jobs', async () => {
    const { state, execute, newer } = fixture();
    newer('skipped');
    state.runs[0].status = 'in_progress';
    state.jobs.set(11, []);
    expect((await execute('pull_request_target')).state).toBe('pending');
    state.runs[0].status = 'completed';
    state.jobs.set(
      11,
      legacyMetadataJobs.map((job) => ({
        ...job,
        conclusion: job.name === 'PR title' ? 'success' : 'skipped',
      })),
    );
    expect((await execute('workflow_run')).state).toBe('success');
  });
  test.each(['cancelled', 'failure'])(
    'cancelled or failed source with skipped producers cannot reuse older green: %s',
    async (conclusion) => {
      const { state, execute, newer } = fixture();
      newer('skipped');
      state.runs[0].conclusion = conclusion;
      state.jobs.get(11)![2].conclusion = conclusion;
      expect((await execute()).state).toBe('failure');
      state.jobs.set(
        11,
        state.jobs
          .get(11)!
          .filter((job) => job.name !== 'Fast checks execution'),
      );
      expect((await execute()).state).toBe('failure');
    },
  );
  test('observed failed legacy title-only metadata does not supersede genuine source success', async () => {
    const { state, execute, newer } = fixture();
    newer('skipped');
    state.runs[0].conclusion = 'failure';
    state.jobs.set(11, structuredClone(legacyMetadataJobs));
    expect((await execute()).state).toBe('success');
  });
  // #4748: the actionlint artifact producer is a source job that runs before
  // plan, statics and fork-smoke. When it is skipped the run is the usual
  // metadata run; when it ran and failed, every consumer is skipped behind it
  // and that must never read as metadata or as the older green.
  test('a skipped actionlint artifact producer leaves a metadata run ignorable (control)', async () => {
    const { state, execute, newer } = fixture();
    newer('skipped');
    state.runs[0].conclusion = 'failure';
    state.jobs.set(11, [
      ...structuredClone(legacyMetadataJobs),
      {
        id: 902,
        name: 'Pinned actionlint artifact',
        status: 'completed',
        conclusion: 'skipped',
      },
    ]);
    expect((await execute()).state).toBe('success');
  });
  test.each(['failure', 'cancelled', 'timed_out'])(
    'an actionlint artifact producer that %s cannot hide behind skipped consumers or the older green',
    async (conclusion) => {
      const { state, execute, newer } = fixture();
      newer('skipped');
      state.runs[0].conclusion = 'failure';
      state.jobs.set(11, [
        ...structuredClone(legacyMetadataJobs),
        {
          id: 902,
          name: 'Pinned actionlint artifact',
          status: 'completed',
          conclusion,
        },
      ]);
      expect((await execute()).state).toBe('failure');
    },
  );
  test.each([
    'aggregate failure',
    'aggregate cancelled',
    'aggregate missing',
    'run cancelled',
    'extra failed job',
    'unknown skipped name',
    'duplicate skipped name',
  ])(
    'legacy metadata does not fall through to old green with %s',
    async (change) => {
      const { state, execute, newer } = fixture();
      newer('skipped');
      state.runs[0].conclusion = 'failure';
      const observed = structuredClone(legacyMetadataJobs);
      const aggregate = observed[9];
      if (change === 'aggregate failure') aggregate.conclusion = 'failure';
      if (change === 'aggregate cancelled') aggregate.conclusion = 'cancelled';
      if (change === 'aggregate missing') observed.splice(9, 1);
      if (change === 'run cancelled') state.runs[0].conclusion = 'cancelled';
      if (change === 'extra failed job')
        observed.push({
          id: 900,
          name: 'source build',
          status: 'completed',
          conclusion: 'failure',
        });
      if (change === 'unknown skipped name')
        aggregate.name = 'arbitrary expression';
      if (change === 'duplicate skipped name')
        observed.push({ ...observed[1], id: 901 });
      state.jobs.set(11, observed);
      expect((await execute()).state).not.toBe('success');
    },
  );
  test.each([
    ['pending', 'same revision', 'pending'],
    ['success', 'same revision', 'success'],
    ['pending', 'newer trusted workflow', 'pending'],
    ['success', 'newer trusted workflow', 'success'],
    ['pending', 'stale reported base', 'pending'],
    ['success', 'stale reported base', 'success'],
    ['success', 'future workflow', 'failure'],
    ['success', 'diverged workflow', 'failure'],
    ['success', 'diverged reported base', 'pending'],
  ])(
    'cancelled metadata with %s source and %s yields %s',
    async (sourceState, lineage, expected) => {
      const { state, execute } = fixture();
      const liveBase = 'd'.repeat(40);
      const revision = lineage === 'same revision' ? base : advanced;
      if (lineage !== 'same revision') {
        if (lineage !== 'stale reported base')
          state.owners[0].base.sha = liveBase;
        state.mainRef.object.sha = liveBase;
        state.metadataRevision = revision;
        state.comparisons.set(`compare/${base}...${liveBase}`, {
          status: lineage === 'diverged reported base' ? 'diverged' : 'ahead',
          merge_base_commit: { sha: base },
        });
        state.comparisons.set(`compare/${revision}...${base}`, {
          status: 'behind',
          merge_base_commit: { sha: base },
        });
        state.comparisons.set(`compare/${revision}...${liveBase}`, {
          status:
            lineage === 'future workflow'
              ? 'behind'
              : lineage === 'diverged workflow'
                ? 'diverged'
                : 'ahead',
          merge_base_commit: {
            sha: lineage === 'future workflow' ? liveBase : revision,
          },
        });
      }
      const source = {
        ...structuredClone(run),
        id: 39477519649,
        name: 'Source verification',
        display_title: 'Source verification',
        run_started_at: '2026-10-20T18:45:23Z',
        status: sourceState === 'pending' ? 'pending' : 'completed',
        conclusion: sourceState === 'pending' ? null : 'success',
      };
      if (lineage === 'diverged reported base')
        source.pull_requests[0].base.sha = liveBase;
      const metadata = (id: number, time: string, conclusion: string): Run => ({
        ...structuredClone(run),
        id,
        name: 'PR metadata',
        display_title: 'PR metadata',
        run_started_at: time,
        conclusion,
        referenced_workflows: [
          {
            path: `kontourai/station/.github/workflows/source-verification-policy.yml@${revision}`,
            sha: revision,
            ref: 'refs/heads/main',
          },
        ],
      });
      state.runs = [
        metadata(39478123910, '2026-10-20T18:49:36Z', 'success'),
        metadata(39477635301, '2026-10-20T18:46:11Z', 'cancelled'),
        source,
      ];
      state.jobs.set(
        source.id,
        jobs.map((job) => ({
          ...job,
          status:
            sourceState === 'pending' &&
            ['fast-checks statics', 'Fast checks execution'].includes(job.name)
              ? 'pending'
              : 'completed',
          conclusion:
            sourceState === 'pending' &&
            ['fast-checks statics', 'Fast checks execution'].includes(job.name)
              ? null
              : job.conclusion,
        })),
      );
      for (const item of state.runs.slice(0, 2))
        state.jobs.set(
          item.id,
          legacyMetadataJobs.map((job, index) => ({
            ...job,
            name: index === 0 ? 'PR title status publisher' : job.name,
            conclusion: index === 0 ? item.conclusion : 'skipped',
          })),
        );
      expect((await execute()).state).toBe(expected);
    },
  );

  test.each([
    'missing labels',
    'source label',
    'missing reference',
    'wrong reference sha',
    'untrusted ref',
    'source run-name policy',
    'source producer executed',
    'source producer cancelled',
    'title success',
    'title failure',
    'duplicate reference',
  ])(
    'cancelled metadata-like rows remain failure without trusted distinction: %s',
    async (change) => {
      const { state, execute, newer } = fixture();
      newer('skipped');
      const item = state.runs[0];
      item.status = 'completed';
      item.conclusion = 'cancelled';
      item.name = 'PR metadata';
      item.display_title = 'PR metadata';
      item.referenced_workflows = [
        {
          path: `kontourai/station/.github/workflows/source-verification-policy.yml@${base}`,
          sha: base,
          ref: 'refs/heads/main',
        },
      ];
      state.jobs.set(
        item.id,
        legacyMetadataJobs.map((job, index) => ({
          ...job,
          name: index === 0 ? 'PR title status publisher' : job.name,
          conclusion: index === 0 ? 'cancelled' : 'skipped',
        })),
      );
      if (change === 'missing labels') {
        delete item.name;
        delete item.display_title;
      }
      if (change === 'source label') item.display_title = 'Source verification';
      if (change === 'missing reference') item.referenced_workflows = [];
      if (change === 'wrong reference sha')
        item.referenced_workflows[0].sha = advanced;
      if (change === 'untrusted ref')
        item.referenced_workflows[0].ref = 'refs/heads/feature';
      if (change === 'source run-name policy')
        state.metadataWorkflow =
          'name: "PR: CI"\nrun-name: ${{ github.event.pull_request.title }}\n';
      if (change === 'title success' || change === 'title failure')
        state.jobs.get(item.id)![0].conclusion =
          change === 'title success' ? 'success' : 'failure';
      if (change === 'duplicate reference')
        item.referenced_workflows.push({ ...item.referenced_workflows[0] });
      if (change === 'source producer executed')
        state.jobs
          .get(item.id)!
          .find((job) => job.name === 'fast-checks plan')!.conclusion =
          'success';
      if (change === 'source producer cancelled')
        state.jobs
          .get(item.id)!
          .find((job) => job.name === 'fast-checks plan')!.conclusion =
          'cancelled';
      expect((await execute()).state).toBe('failure');
    },
  );

  test('binds metadata to its actual referenced workflow after GitHub advances the reported PR base', async () => {
    const { state, execute, newer } = fixture();
    newer('skipped');
    state.owners[0].base.sha = advanced;
    state.runs[0].pull_requests[0].base.sha = advanced;
    state.mainRef.object.sha = advanced;
    const item = state.runs[0];
    item.conclusion = 'cancelled';
    item.name = 'PR metadata';
    item.display_title = 'PR metadata';
    item.referenced_workflows = [
      {
        path: `kontourai/station/.github/workflows/source-verification-policy.yml@${base}`,
        sha: base,
        ref: 'refs/heads/main',
      },
    ];
    state.jobs.get(item.id)![0].conclusion = 'cancelled';
    expect((await execute()).state).toBe('success');
    state.comparison.status = 'diverged';
    expect((await execute()).state).toBe('failure');
  });

  test('unavailable immutable metadata policy cannot reuse older green', async () => {
    const { state, execute, newer } = fixture();
    newer('skipped');
    const item = state.runs[0];
    item.conclusion = 'cancelled';
    item.name = 'PR metadata';
    item.display_title = 'PR metadata';
    item.referenced_workflows = [
      {
        path: `kontourai/station/.github/workflows/source-verification-policy.yml@${base}`,
        sha: base,
        ref: 'refs/heads/main',
      },
    ];
    state.error = 'contents/';
    await expect(execute()).rejects.toThrow('503');
    expect(state.posts.at(-1)?.state).toBe('pending');
  });

  test('completed source producers retain their proof when only the parent tail was cancelled', async () => {
    const { state, execute } = fixture();
    state.runs[0].conclusion = 'cancelled';
    expect((await execute()).state).toBe('success');
  });

  test('publisher workflow checks out only trusted policy with narrowly isolated write authority', () => {
    const workflow = load(
      readFileSync(
        new URL(
          '../../.github/workflows/source-verification-policy.yml',
          import.meta.url,
        ),
        'utf8',
      ),
      { schema: JSON_SCHEMA },
    ) as {
      on: Record<string, unknown>;
      permissions: unknown;
      concurrency: unknown;
      jobs: Record<
        string,
        {
          steps: Array<{
            uses?: string;
            run?: string;
            with?: Record<string, unknown>;
          }>;
        }
      >;
    };
    expect(workflow.permissions).toEqual({
      contents: 'read',
      actions: 'read',
      statuses: 'write',
    });
    expect(workflow.on.workflow_run).toEqual({
      workflows: ['PR: CI', 'PR: Windows', 'PR: iOS build'],
      // Only `completed` fires the publisher so requested/in_progress events
      // across CI, Windows and iOS do not spawn skipped runs.
      types: ['completed'],
    });
    const steps = workflow.jobs.reconcile.steps;
    expect(steps.filter((step) => step.run).map((step) => step.run)).toEqual([
      'node scripts/source-verification-policy.mjs',
    ]);
    expect(steps[0].with).toEqual({
      ref: `\${{ github.event_name == 'merge_group' && github.event.merge_group.base_sha || github.workflow_sha }}`,
      'fetch-depth': 1,
      'persist-credentials': false,
      'sparse-checkout-cone-mode': false,
      'sparse-checkout': [
        '/.nvmrc',
        '/scripts/source-verification-policy.mjs',
        '/scripts/lib/github-evidence-fetch.mjs',
        '/scripts/lib/module-entry.mjs',
        '',
      ].join('\n'),
    });
    expect(steps.some((step) => step.uses?.includes('artifact'))).toBe(false);
  });

  // GitHub keeps one pending run per concurrency group. At workflow level a
  // run whose `reconcile` job its `if` skips still queued in the group and
  // replaced (cancelled) a pending admitted run for the same head, which then
  // never published. On the job, a skipped job never enters the group. This
  // pins the shape only; only a hosted run can show the runtime effect.
  test('publisher serializes on the reconcile job, so a skipped run never enters the group', () => {
    const workflow = load(
      readFileSync(
        new URL(
          '../../.github/workflows/source-verification-policy.yml',
          import.meta.url,
        ),
        'utf8',
      ),
      { schema: JSON_SCHEMA },
    ) as {
      concurrency?: unknown;
      jobs: Record<string, { concurrency?: unknown; if?: string }>;
    };
    expect(workflow).not.toHaveProperty('concurrency');
    expect(Object.keys(workflow.jobs)).toEqual(['reconcile']);
    expect(workflow.jobs.reconcile.if).toEqual(expect.any(String));
    expect(workflow.jobs.reconcile.concurrency).toEqual({
      group:
        'source-verification-policy-${{ github.repository }}-${{ github.event.workflow_run.head_sha || inputs.source_sha }}',
      'cancel-in-progress': false,
    });
  });
});

/**
 * Evaluates a GitHub Actions expression made only of `github.*` properties,
 * string, integer and boolean literals, ==, !=, >, !, &&, || and
 * parentheses; anything else is refused so a richer guard fails loudly
 * instead of evaluating wrongly. && and || return operand values, as
 * GitHub's do.
 */
function evaluateGithubExpression(
  expression: string,
  github: Record<string, unknown>,
  vars: Record<string, string> = {},
) {
  const body = expression.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1');
  const stripped = body
    .replace(/'[^']*'/g, '')
    .replace(/(?:github|vars)(?:\.[A-Za-z_]+)+/g, '')
    .replace(/\b(?:true|false|\d+)\b/g, '')
    .replace(/==|!=|&&|\|\||[!()>\s]/g, '');
  if (stripped) throw new Error(`unsupported expression syntax: ${stripped}`);
  const js = body
    .replace(
      /(github|vars)((?:\.[A-Za-z_]+)+)/g,
      (_m, root: string, path: string) =>
        `${root}${path.replaceAll('.', '?.')}`,
    )
    .replace(/==/g, '===')
    .replace(/!===/g, '!==');
  // An unset repository variable reads as '' in GitHub expressions.
  const variables = new Proxy(vars, {
    get: (target, key) =>
      typeof key === 'string' ? (target[key] ?? '') : undefined,
  });
  return new Function('github', 'vars', `return (${js});`)(
    github,
    variables,
  ) as unknown;
}

describe('publisher admission for PR: CI lifecycle events', () => {
  const guard = (
    load(
      readFileSync(
        new URL(
          '../../.github/workflows/source-verification-policy.yml',
          import.meta.url,
        ),
        'utf8',
      ),
      { schema: JSON_SCHEMA },
    ) as { jobs: { reconcile: { if: string } } }
  ).jobs.reconcile.if;
  const admits = (
    action: string,
    runAttempt: number,
    displayTitle = 'Source verification',
    event = 'pull_request_target',
    vars: Record<string, string> = {},
    path = '.github/workflows/ci.yml',
  ) =>
    Boolean(
      evaluateGithubExpression(
        guard,
        {
          ref: 'refs/heads/main',
          event_name: 'workflow_run',
          event: {
            action,
            workflow_run: {
              event,
              path,
              run_attempt: runAttempt,
              display_title: displayTitle,
            },
          },
        },
        vars,
      ),
    );

  test.each([
    ['requested', 1, false],
    ['in_progress', 1, false],
    ['in_progress', 2, false],
    ['completed', 1, true],
    ['completed', 2, true],
  ] as const)(
    'a source run %s on attempt %i runs the reconcile: %s',
    (action, attempt, expected) => {
      expect(admits(action, attempt)).toBe(expected);
      expect(
        admits(action, attempt, 'Source verification', 'merge_group'),
      ).toBe(expected);
    },
  );

  test.each([
    ['requested', 1, false],
    ['in_progress', 1, false],
    ['in_progress', 2, false],
    ['completed', 1, true],
    ['completed', 2, true],
  ] as const)(
    'a metadata-only run %s on attempt %i runs the reconcile: %s',
    (action, attempt, expected) => {
      expect(admits(action, attempt, 'PR metadata')).toBe(expected);
    },
  );

  // STATION_PR_HEAVY_CHECKS: an arming run publishes only its completed
  // verdict and only under when-armed; with the switch off it ran nothing.
  test.each([
    ['requested', 1, {}, false],
    ['completed', 1, {}, false],
    ['completed', 1, { STATION_PR_HEAVY_CHECKS: 'every-push' }, false],
    ['requested', 1, { STATION_PR_HEAVY_CHECKS: 'when-armed' }, false],
    ['in_progress', 2, { STATION_PR_HEAVY_CHECKS: 'when-armed' }, false],
    ['completed', 1, { STATION_PR_HEAVY_CHECKS: 'when-armed' }, true],
    ['completed', 2, { STATION_PR_HEAVY_CHECKS: 'when-armed' }, true],
  ] as const)(
    'an arming run %s on attempt %i with %j runs the reconcile: %s',
    (action, attempt, vars, expected) => {
      expect(
        admits(action, attempt, 'PR armed', 'pull_request_target', vars),
      ).toBe(expected);
    },
  );

  test.each(['build-ios.yml', 'windows-pr-verification.yml'])(
    'only armed-mode PR completions wake the publisher from %s',
    (file) => {
      const platform = (
        action: string,
        event = 'pull_request_target',
        mode = 'when-armed',
      ) =>
        admits(
          action,
          1,
          'PR metadata',
          event,
          { STATION_PR_HEAVY_CHECKS: mode },
          `.github/workflows/${file}`,
        );
      expect(platform('requested')).toBe(false);
      expect(platform('completed')).toBe(true);
      expect(platform('completed', 'merge_group')).toBe(false);
      expect(platform('completed', 'pull_request_target', 'every-push')).toBe(
        false,
      );
    },
  );

  test('runs only for completed PR and merge-group CI runs on main', () => {
    expect(admits('completed', 1, 'Source verification', 'push')).toBe(false);
    expect(
      Boolean(
        evaluateGithubExpression(guard, {
          ref: 'refs/heads/feature',
          event_name: 'workflow_run',
          event: {
            action: 'completed',
            workflow_run: {
              path: '.github/workflows/ci.yml',
              event: 'pull_request_target',
              run_attempt: 1,
              display_title: 'Source verification',
            },
          },
        }),
      ),
    ).toBe(false);
  });
});

/**
 * STATION_PR_HEAVY_CHECKS proof selection. Run 10 of the fixture is a
 * completed, successful source run of the head (its aggregate has no heavy
 * markers, so it ran everything, as every run did before the switch).
 */
describe('a verified head stays verified against cheap-only and arming runs', () => {
  afterEach(() => vi.restoreAllMocks());
  const later = (
    state: ReturnType<typeof fixture>['state'],
    id: number,
    shape: {
      title?: string;
      status?: string;
      conclusion?: string | null;
      jobs: Job[];
      attempt?: number;
    },
  ) => {
    state.runs.unshift({
      ...structuredClone(run),
      id,
      run_attempt: shape.attempt ?? 1,
      run_started_at: `2026-10-16T12:0${id - 10}:00Z`,
      display_title: shape.title ?? 'Source verification',
      name: shape.title ?? 'Source verification',
      status: shape.status ?? 'completed',
      conclusion: shape.conclusion === undefined ? 'success' : shape.conclusion,
    });
    state.jobs.set(id, shape.jobs);
  };
  const job = (
    id: number,
    name: string,
    status: string,
    conclusion: string | null,
    steps?: Array<{ name: string; conclusion: string }>,
  ): Job => ({ id, name, status, conclusion, ...(steps ? { steps } : {}) });
  const source = (
    aggregate: string,
    markers: Array<[string, string]>,
    admission = true,
  ): Job[] => [
    ...(admission
      ? [job(90, 'PR source admission', 'completed', 'success')]
      : []),
    job(91, 'fast-checks plan', 'completed', 'success'),
    job(
      92,
      'fast-checks statics',
      'completed',
      aggregate === 'success' ? 'success' : 'failure',
    ),
    job(93, 'Fork pull-request smoke', 'completed', 'skipped'),
    job(
      94,
      'Fast checks execution',
      'completed',
      aggregate,
      markers.map(([name, conclusion]) => ({ name, conclusion })),
    ),
  ];
  const armedSkipped = [
    'PR source admission',
    'fast-checks plan',
    'fast-checks statics',
    'Fast checks execution',
    'Fork pull-request smoke',
  ].map((name, index) => job(80 + index, name, 'completed', 'skipped', []));

  // Verifier case F1: the switch is off, the push run verified the head, and
  // an arming run is created. Whenever a reconcile runs, the head reads
  // success: while that run is queued with no jobs, while it is evaluated,
  // and once every job skipped (no further event republishes it).
  test.each([
    ['queued with no jobs', 'queued', null, [] as Job[]],
    [
      'being evaluated',
      'in_progress',
      null,
      [
        job(80, 'PR source admission', 'completed', 'skipped'),
        job(81, 'fast-checks plan', 'queued', null),
        job(82, 'Fast checks execution', 'queued', null),
      ],
    ],
    ['completed with every job skipped', 'completed', 'skipped', armedSkipped],
  ] as const)(
    'switch off: an arming run %s never displaces the verified push run',
    async (_name, status, conclusion, jobs) => {
      const { state, execute } = fixture();
      later(state, 11, {
        title: 'PR armed',
        status,
        conclusion,
        jobs: [...jobs],
      });
      expect((await execute()).state).toBe('success');
    },
  );

  test.each([
    [
      'a newer cheap re-run ("Re-run failed jobs" keeps heavy=false)',
      {
        jobs: source('success', [[HEAVY_DEFERRED_STEP, 'success']]),
        attempt: 2,
      },
      'success',
    ],
    [
      'a newer cheap run that failed (its deferral marker still ran)',
      {
        conclusion: 'failure',
        jobs: source('failure', [[HEAVY_DEFERRED_STEP, 'success']]),
      },
      'success',
    ],
    [
      "a newer run still in progress (it may be heavy: today's rule)",
      {
        status: 'in_progress',
        conclusion: null,
        jobs: [job(91, 'fast-checks plan', 'in_progress', null)],
      },
      'pending',
    ],
    [
      "a newer non-arming run with every source job skipped (today's rule)",
      { conclusion: 'skipped', jobs: armedSkipped.slice(1) },
      'pending',
    ],
    [
      'a newer heavy run that failed',
      {
        conclusion: 'failure',
        jobs: source('failure', [
          [HEAVY_DEFERRED_STEP, 'skipped'],
          [HEAVY_RAN_STEP, 'skipped'],
        ]),
      },
      'failure',
    ],
    [
      'a newer cancelled run that never recorded a deferral',
      { conclusion: 'cancelled', jobs: source('cancelled', []) },
      'failure',
    ],
  ] as const)(
    '%s leaves a verified head %s',
    async (_name, shape, expected) => {
      const { state, execute } = fixture();
      later(state, 11, { ...shape, jobs: [...shape.jobs] });
      expect((await execute()).state).toBe(expected);
    },
  );

  test('without an earlier verified run, the newest cheap run still reads pending', async () => {
    const { state, execute } = fixture();
    state.jobs.set(10, source('success', [[HEAVY_DEFERRED_STEP, 'success']]));
    later(state, 11, {
      title: 'PR armed',
      status: 'in_progress',
      conclusion: null,
      jobs: [
        job(90, 'PR source admission', 'completed', 'success'),
        job(91, 'fast-checks plan', 'in_progress', null),
      ],
    });
    expect((await execute()).state).toBe('pending');
  });

  test('a verified proof on a base the live target no longer contains is not kept', async () => {
    const { state, execute } = fixture();
    state.comparison = {
      status: 'diverged',
      merge_base_commit: { sha: advanced },
    };
    state.owners[0].base.sha = advanced;
    later(state, 11, {
      jobs: source('success', [[HEAVY_DEFERRED_STEP, 'success']]),
    });
    expect((await execute()).state).toBe('pending');
  });
});
