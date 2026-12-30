import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { JSON_SCHEMA, load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  API_ATTEMPTS,
  buildSnapshot,
  COMMENT_LIMIT,
  capacityMetrics,
  classifyReentry,
  collectHealth,
  concurrencyTimeline,
  costPerLanding,
  distribution,
  groupRuns,
  LEDGER_LOG_FORMAT,
  landingLatency,
  laneJobName,
  laneMetrics,
  ledgerMetrics,
  mergeMetrics,
  NON_VERIFYING_PR_WORKFLOWS,
  parseOptions,
  percentile,
  qualificationMetrics,
  readHistory,
  renderHistory,
  renderSnapshot,
  reportSnapshot,
  retryServerErrors,
  setupMetrics,
  shardFamily,
  snapshotComment,
  summarizeGroups,
  uniqueCatchMetrics,
  windowDecision,
} from '../ci-health.mjs';

const makeTempDir = trackTempDirs();

const at = (minutes: number) =>
  new Date(Date.UTC(2026, 9, 1, 0, minutes)).toISOString();
const job = (id = 1, overrides = {}) => ({
  id,
  name: 'test',
  status: 'completed',
  conclusion: 'success',
  created_at: at(0),
  started_at: at(6),
  completed_at: at(16),
  labels: ['ubuntu-latest'],
  runner_id: id + 1,
  runner_name: `runner-${id}`,
  health_run_key: '1:1',
  steps: [],
  ...overrides,
});
const run = (id = 1, overrides = {}) => ({
  id,
  run_attempt: 1,
  name: 'PR: CI',
  event: 'pull_request',
  status: 'completed',
  conclusion: 'success',
  created_at: at(0),
  head_sha: 'abc',
  head_branch: 'feature',
  pull_requests: [{ number: 3102 }],
  ...overrides,
});
const removal = {
  event: 'removed_from_merge_queue',
  created_at: at(10),
  actor: { type: 'Bot', login: 'github-merge-queue[bot]' },
};
const entry = { event: 'added_to_merge_queue', created_at: at(20) };
const merge = { event: 'merged', created_at: at(30) };
const options = { repo: 'kontourai/station', since: at(0), until: at(60) };
const emptyData = () => ({
  runs: [],
  jobs: [],
  timelines: {},
  ledger: ledgerMetrics(''),
  reasons: [],
  capHits: 0,
});

describe('CI health metrics', () => {
  it('uses upper-rank percentiles and null for empty populations', () => {
    expect(percentile([4, 1, 3, 2], 0.5)).toBe(3);
    expect(distribution([10, 0, 5, 20, 30, 40, 50, 60, 70, 80])).toEqual({
      count: 10,
      median: 40,
      p90: 80,
    });
    expect(distribution([])).toEqual({ count: 0, median: null, p90: null });
  });
  it('counts exactly 18 running jobs and idle gaps without double-counting boundaries', () => {
    const jobs = Array.from({ length: 18 }, (_, i) =>
      job(i, { started_at: at(0), completed_at: at(10) }),
    );
    jobs.push(job(20, { started_at: at(20), completed_at: at(30) }));
    expect(concurrencyTimeline(jobs)).toEqual({
      histogramMinutes: { 0: 10, 1: 10, 18: 10 },
      shareAtLeast18: 1 / 3,
    });
    expect(concurrencyTimeline(jobs.slice(0, 17)).shareAtLeast18).toBe(0);
    expect(concurrencyTimeline([]).shareAtLeast18).toBeNull();
  });
  it('measures executed/skipped jobs, runner and wait hours, strict wait thresholds and each OS', () => {
    const metrics = capacityMetrics(
      [
        job(),
        job(2, {
          labels: ['windows-latest'],
          started_at: at(20),
          completed_at: at(30),
        }),
        job(3, {
          labels: ['macos-14'],
          started_at: at(21),
          completed_at: at(31),
        }),
        job(4, { conclusion: 'skipped' }),
        job(5, { conclusion: null, completed_at: null }),
      ],
      at(60),
    );
    expect(metrics.executed).toBe(3);
    expect(metrics.skipped).toBe(1);
    expect(metrics.unfinished).toBe(1);
    expect(metrics.runnerHours).toBe(0.5);
    expect(metrics.waitingHours).toBe(53 / 60);
    expect(metrics.waitOver5Share).toBe(1);
    expect(metrics.waitOver20Share).toBe(1 / 4);
    expect(metrics.platformWaitMinutes).toEqual({
      linux: { count: 2, median: 6, p90: 6 },
      windows: { count: 1, median: 20, p90: 20 },
      macos: { count: 1, median: 21, p90: 21 },
    });
  });
  it('does not mistake GitHub queued placeholder timestamps for runner execution', () => {
    // Retained API shapes: 117287700463 was queued with started_at=created_at;
    // 117276468422 was cancelled before any runner was assigned.
    const snapshot = buildSnapshot(
      {
        ...emptyData(),
        jobs: [
          job(1, {
            status: 'queued',
            conclusion: null,
            started_at: at(0),
            completed_at: null,
            runner_id: null,
            runner_name: null,
          }),
          job(2, {
            conclusion: 'cancelled',
            started_at: at(0),
            completed_at: at(10),
            runner_id: 0,
            runner_name: '',
          }),
          job(3, {
            status: 'in_progress',
            conclusion: null,
            started_at: at(10),
            completed_at: null,
          }),
        ],
      },
      options,
    );
    expect(snapshot.capacity).toMatchObject({
      executed: 0,
      runnerHours: 0,
      waitingHours: 80 / 60,
      unfinishedWaitMinutes: { count: 2, median: 60, p90: 60 },
      concurrency: { histogramMinutes: { 0: 10, 1: 50 } },
    });
    expect(snapshot.incomplete).toBe(true);
  });
  it('clips capacity occupancy to the requested window and separates hosted runners', () => {
    const snapshot = buildSnapshot(
      {
        ...emptyData(),
        jobs: [
          job(1, { started_at: at(0), completed_at: at(80) }),
          job(2, {
            started_at: at(0),
            completed_at: at(80),
            labels: ['self-hosted', 'Linux'],
          }),
          job(3, {
            created_at: at(70),
            started_at: at(70),
            completed_at: at(80),
          }),
        ],
      },
      { ...options, since: at(10), until: at(60) },
    );
    expect(snapshot.capacity.runnerHours).toBe(100 / 60);
    expect(snapshot.capacity.concurrency.histogramMinutes).toEqual({ 2: 50 });
    expect(snapshot.capacity.hostedConcurrency.histogramMinutes).toEqual({
      1: 50,
    });
    expect(snapshot.capacity.selfHostedConcurrency.histogramMinutes).toEqual({
      1: 50,
    });
  });
  it.each(['completed', 'in_progress'])(
    'keeps %s jobs with missing runner attribution unavailable',
    (status) => {
      const snapshot = buildSnapshot(
        {
          ...emptyData(),
          jobs: [
            job(1, {
              status,
              conclusion: status === 'completed' ? 'success' : null,
              completed_at: status === 'completed' ? at(16) : null,
              runner_id: null,
              runner_name: null,
            }),
          ],
        },
        options,
      );
      expect(snapshot.capacity.executed).toBe(0);
      expect(snapshot.capacity.runnerHours).toBe(0);
      expect(snapshot.capacity.platformWaitMinutes.linux.count).toBe(0);
      expect(snapshot.incomplete).toBe(true);
      expect(snapshot.reasons).toContain(
        'window includes 1 jobs with unavailable runner attribution',
      );
    },
  );
  it('groups PR workflows by baseline PR/ten-minute bucket and merge workflows by queue branch', () => {
    const runs = [
      run(),
      run(2, { event: 'pull_request_target', created_at: at(9) }),
      run(3, { created_at: at(10) }),
      run(4, { event: 'merge_group', head_branch: 'queue' }),
      run(5, { event: 'merge_group', head_branch: 'queue' }),
      run(6, { event: 'push' }),
    ];
    expect(
      groupRuns(runs, 'push').map((g: { id: number }[]) => g.map((r) => r.id)),
    ).toEqual([[1, 2], [3]]);
    expect(
      groupRuns(runs, 'merge_group').map((g: { id: number }[]) =>
        g.map((r) => r.id),
      ),
    ).toEqual([[4, 5]]);
    const jobs = Array.from({ length: 5 }, (_, i) => job(i));
    expect(summarizeGroups(groupRuns(runs, 'push'), jobs)).toEqual({
      executedJobs: { count: 1, median: 5, p90: 5 },
      runnerMinutes: { count: 1, median: 50, p90: 50 },
      wallMinutes: { count: 1, median: 16, p90: 16 },
    });
    expect(
      summarizeGroups([[run()]], jobs.slice(0, 4)).executedJobs.count,
    ).toBe(0);
  });
  it('classifies re-entry with a new commit versus an unchanged successful re-entry', () => {
    const committed = {
      event: 'committed',
      sha: 'def',
      author: { date: at(15) },
      committer: { date: at(16) },
    };
    expect(classifyReentry([merge, entry, removal, committed], removal)).toBe(
      'neededNewCommits',
    );
    expect(classifyReentry([removal, entry, merge], removal)).toBe(
      'passedUnchanged',
    );
    expect(
      classifyReentry(
        [removal, entry, { ...removal, created_at: at(25) }, merge],
        removal,
      ),
    ).toBe('unresolvedUnchanged');
    expect(classifyReentry([removal], removal)).toBe('pending');
  });
  it('excludes a removal that is really a merge even when GitHub orders removal first', () => {
    expect(
      classifyReentry([removal, { ...merge, created_at: at(10) }], removal),
    ).toBe('merge');
    const metrics = mergeMetrics(
      [run(1, { event: 'merge_group', conclusion: 'failure' })],
      [],
      { 3102: [removal, { ...merge, created_at: at(10) }] },
      at(0),
      at(60),
    );
    expect(metrics.botRemovals).toBe(0);
  });
  it('counts the iOS verdict after an unassigned Mac, including in a mixed group', () => {
    // #7110 landed despite the run conclusion on 52184574029.
    const ios = run(52184574029, {
      event: 'merge_group',
      name: 'PR: iOS build',
      path: '.github/workflows/build-ios.yml',
      head_sha: 'd99907f20e96a8240b461c6abb88de11595eec9f',
      conclusion: 'failure',
    });
    const key = '52184574029:1';
    const first = job(1, {
      health_run_key: key,
      name: 'iOS build attempt 1',
      conclusion: 'cancelled',
      runner_id: null,
      runner_name: null,
      steps: [],
    });
    const second = job(2, { health_run_key: key, name: 'iOS build attempt 2' });
    const verdict = job(3, {
      health_run_key: key,
      name: 'build-ios-verification',
    });
    const metrics = (
      runs: ReturnType<typeof run>[],
      jobs: ReturnType<typeof job>[],
    ) => mergeMetrics(runs, jobs, {}, at(0), at(60));
    expect(metrics([ios], [first, second, verdict])).toMatchObject({
      groupsBuilt: 1,
      groupsFailed: 0,
      failureRate: 0,
      prsWithFailedGroup: 0,
      firstFailedJobs: [],
    });
    const red = { ...verdict, conclusion: 'failure' };
    expect(
      metrics([{ ...ios, conclusion: 'success' }], [first, red]),
    ).toMatchObject({
      groupsFailed: 1,
      prsWithFailedGroup: 1,
      firstFailedJobs: [
        { job: 'build-ios.yml / build-ios-verification', groups: 1 },
      ],
    });
    const sibling = run(1, { event: 'merge_group', conclusion: 'failure' });
    const earlier = { ...first, conclusion: 'timed_out', completed_at: at(5) };
    expect(
      metrics(
        [ios, sibling],
        [
          earlier,
          second,
          verdict,
          job(4, { name: 'static checks', conclusion: 'failure' }),
        ],
      ).firstFailedJobs,
    ).toEqual([{ job: 'PR: CI / static checks', groups: 1 }]);

    // Legacy single build, missing decision, another attempt and another workflow.
    for (const jobs of [
      [verdict],
      [first],
      [first, { ...verdict, health_run_key: '52184574029:2' }],
    ]) {
      expect(metrics([ios], jobs).groupsFailed).toBe(1);
    }
    const unrelated = { ...ios, path: '.github/workflows/other.yml' };
    expect(metrics([unrelated], [first, verdict]).groupsFailed).toBe(1);
    expect(
      metrics([ios], [first, { ...verdict, conclusion: 'skipped' }])
        .groupsFailed,
    ).toBe(1);
  });
  it('counts logical failed groups and regression failures, and bounds removals/outcomes to the window', () => {
    const runs = [
      run(1, {
        event: 'merge_group',
        name: 'Merge-queue regression',
        run_started_at: at(0),
        updated_at: at(32),
        conclusion: 'failure',
        head_branch: 'q1',
      }),
      run(2, { event: 'merge_group', head_branch: 'q1' }),
      run(3, { event: 'merge_group', head_branch: 'q2' }),
    ];
    const metrics = mergeMetrics(
      runs,
      [
        job(1, { name: 'Merge-queue regression', conclusion: 'failure' }),
        job(2, {
          name: 'Cold Home first paint',
          conclusion: 'failure',
          completed_at: at(11),
        }),
        job(3, {
          name: 'other attempt',
          conclusion: 'failure',
          health_run_key: '1:2',
          completed_at: at(7),
        }),
      ],
      { 3102: [removal, entry, merge, { ...removal, created_at: at(70) }] },
      at(0),
      at(60),
    );
    expect(metrics).toMatchObject({
      groupsBuilt: 2,
      groupsFailed: 1,
      failureRate: 0.5,
      regressionFailedGroups: 1,
      firstFailedJobs: [
        { job: 'Merge-queue regression / Cold Home first paint', groups: 1 },
      ],
      reentryMinutes: { count: 1, median: 10, p90: 10 },
      prsWithFailedGroup: 1,
      botRemovals: 1,
      reentries: { passedUnchanged: 1, neededNewCommits: 0 },
      regressionMinutes: { count: 1, median: 32, p90: 32 },
    });
  });
  it('uses force-push and commit event times before re-entry, falling back only when absent', () => {
    for (const event of ['committed', 'head_ref_force_pushed']) {
      const change = { event, created_at: at(15), committer: { date: at(5) } };
      expect(classifyReentry([removal, change, entry, merge], removal)).toBe(
        'neededNewCommits',
      );
      expect(
        classifyReentry(
          [
            removal,
            { ...change, created_at: at(25), committer: { date: at(15) } },
            entry,
            merge,
          ],
          removal,
        ),
      ).toBe('passedUnchanged');
    }
  });
  it('counts only the merge-queue bot login as a bot removal', () => {
    const metrics = mergeMetrics(
      [run(1, { event: 'merge_group', conclusion: 'failure' })],
      [],
      {
        3102: [
          { ...removal, actor: { type: 'Bot', login: 'future-landing[bot]' } },
          entry,
          merge,
        ],
      },
      at(0),
      at(60),
    );
    expect(metrics.botRemovals).toBe(0);
    expect(metrics.reentries.passedUnchanged).toBe(0);
  });
  it('reports unfinished wait so far and concurrency through the window end as incomplete', () => {
    const data = {
      ...emptyData(),
      jobs: [
        job(1, {
          conclusion: null,
          started_at: null,
          completed_at: null,
          status: 'queued',
        }),
        job(2, {
          conclusion: null,
          started_at: at(10),
          completed_at: null,
          status: 'in_progress',
        }),
      ],
    };
    const snapshot = buildSnapshot(data, options);
    expect(snapshot).toMatchObject({
      incomplete: true,
      unfinishedOnly: true,
      reasons: ['window includes 2 unfinished jobs'],
    });
    // A finished job with no runner attribution is a collection gap, not
    // unfinished work, and so is a collection reason.
    const finishedUnattributed = job(3, { runner_id: null, runner_name: null });
    expect(
      buildSnapshot(
        { ...data, jobs: [...data.jobs, finishedUnattributed] },
        options,
      ).unfinishedOnly,
    ).toBe(false);
    expect(
      buildSnapshot(
        { ...data, reasons: ['Invalid Actions runs response'] },
        options,
      ).unfinishedOnly,
    ).toBe(false);
    expect(buildSnapshot(emptyData(), options).unfinishedOnly).toBe(false);
    expect(snapshot.capacity).toMatchObject({
      unfinished: 2,
      unfinishedWaitMinutes: { count: 2, median: 60, p90: 60 },
      waitingHours: 70 / 60,
      waitOver5Share: 1,
      waitOver20Share: 0.5,
      concurrency: { histogramMinutes: { 0: 10, 1: 50 } },
    });
    expect(renderSnapshot(snapshot)).toContain('Unfinished wait so far');
  });
  it('floors inverted job intervals without negative concurrency', () => {
    const metrics = concurrencyTimeline(
      [
        job(1, { started_at: at(10), completed_at: at(5) }),
        job(2, { started_at: at(0), completed_at: at(20) }),
      ],
      at(60),
    );
    expect(metrics.histogramMinutes).toEqual({ 1: 20 });
  });
  it('excludes unfinished groups from completed wall-time distributions', () => {
    const data = {
      ...emptyData(),
      runs: [run(1, { event: 'merge_group', conclusion: null })],
      jobs: Array.from({ length: 5 }, (_, i) => job(i)),
    };
    expect(buildSnapshot(data, options).perMergeGroup.wallMinutes.count).toBe(
      0,
    );
    expect(
      summarizeGroups(
        [[run()]],
        [...data.jobs, job(6, { conclusion: null, completed_at: null })],
      ).wallMinutes.count,
    ).toBe(0);
  });
  it('separates cancellation and timeout groups from failure rate and excludes cancelled regression durations', () => {
    const runs = ['success', 'failure', 'cancelled', 'timed_out'].map(
      (conclusion, i) =>
        run(i, {
          event: 'merge_group',
          head_branch: `q${i}`,
          name: 'Merge-queue regression',
          conclusion,
          run_started_at: at(0),
          updated_at: at(i + 1),
        }),
    );
    expect(mergeMetrics(runs, [], {}, at(0), at(60))).toMatchObject({
      groupsFailed: 1,
      failureRate: 0.25,
      groupsCancelled: 1,
      groupsTimedOut: 1,
      regressionMinutes: { count: 3, median: 2, p90: 4 },
    });
  });
  it('attributes integration durations to the current owner per exact merge candidate, retaining every owner attempt', () => {
    const integration = (
      id: number,
      name: string,
      minutes: number,
      overrides = {},
    ) =>
      run(id, {
        name,
        event: 'merge_group',
        head_branch: 'queue',
        run_started_at: at(0),
        updated_at: at(minutes),
        ...overrides,
      });
    const historical = [
      integration(1, 'Merge-queue regression', 2, { head_sha: 'old1' }),
      integration(2, 'Merge integration', 4, { head_sha: 'old2' }),
      integration(3, 'PR: Merge integration', 6, { head_sha: 'old3' }),
      integration(3, 'PR: Merge integration', 8, {
        head_sha: 'old3',
        run_attempt: 2,
      }),
    ];
    const current = [
      integration(4, 'PR: CI', 3, { conclusion: 'failure' }),
      integration(4, 'PR: CI', 9, { run_attempt: 2 }),
    ];
    const ownerJobs = (runs: ReturnType<typeof run>[]) =>
      runs
        .filter((r) => r.name === 'PR: CI')
        .map((r) =>
          job(r.id, {
            name: 'Merge-queue regression',
            health_run_key: `${r.id}:${r.run_attempt}`,
            conclusion: r.conclusion,
            status: r.conclusion == null ? 'in_progress' : 'completed',
            completed_at: r.conclusion == null ? null : at(16),
          }),
        );
    const measure = (runs: ReturnType<typeof run>[]) =>
      mergeMetrics(runs, ownerJobs(runs), {}, at(0), at(60)).regressionMinutes;
    expect(measure(historical)).toEqual({ count: 4, median: 6, p90: 8 });
    expect(measure(current)).toEqual({ count: 2, median: 9, p90: 9 });
    const renamed = current.map((r) => ({
      ...r,
      name: 'Source verification',
      path: '.github/workflows/ci.yml',
    }));
    expect(
      mergeMetrics(renamed, ownerJobs(current), {}, at(0), at(60))
        .regressionMinutes,
    ).toEqual({ count: 2, median: 9, p90: 9 });
    expect(
      mergeMetrics(
        renamed.map((r) => ({ ...r, path: '.github/workflows/unrelated.yml' })),
        ownerJobs(current),
        {},
        at(0),
        at(60),
      ).regressionMinutes.count,
    ).toBe(0);
    const transitional = [
      integration(5, 'PR: Merge integration', 40),
      ...current,
    ];
    expect(measure(transitional)).toEqual({ count: 2, median: 9, p90: 9 });
    expect(measure([...current, ...historical])).toEqual({
      count: 6,
      median: 6,
      p90: 9,
    });
    expect(
      measure([
        integration(6, 'PR: CI', 50, { event: 'workflow_dispatch' }),
        integration(7, 'Diagnostic (manual): Merge integration', 55, {
          event: 'workflow_dispatch',
        }),
        ...historical,
      ]),
    ).toEqual({ count: 4, median: 6, p90: 8 });
    // An old PR: CI run without the integration job must not mask legacy timing.
    expect(
      mergeMetrics(transitional, [], {}, at(0), at(60)).regressionMinutes,
    ).toEqual({
      count: 1,
      median: 40,
      p90: 40,
    });
    // A job from a different attempt cannot establish this attempt's ownership.
    expect(
      mergeMetrics([current[0]], ownerJobs([current[1]]), {}, at(0), at(60))
        .regressionMinutes.count,
    ).toBe(0);
    for (const conclusion of ['cancelled', null]) {
      const runs = [
        integration(8, 'PR: Merge integration', 40),
        integration(9, 'PR: CI', 10, { conclusion }),
      ];
      expect(measure(runs)).toEqual({ count: 0, median: null, p90: null });
      expect(
        mergeMetrics(runs, ownerJobs(runs), {}, at(0), at(60)).groupsCancelled,
      ).toBe(conclusion === 'cancelled' ? 1 : 0);
      expect(
        buildSnapshot({ ...emptyData(), runs, jobs: ownerJobs(runs) }, options)
          .incomplete,
      ).toBe(conclusion == null);
    }
  });
  it.each(['push', 'schedule', 'workflow_dispatch'])(
    'reports %s qualification recovery and actual agent attempts separately from queue churn',
    (event) => {
      const runs = ['failure', 'timed_out', 'success'].map((conclusion, i) =>
        run(i, {
          name: i === 0 ? 'Main qualification' : 'Main: Qualification',
          head_branch: 'main',
          event,
          conclusion,
          created_at: at(i * 10),
          updated_at: at(i * 10 + 5),
        }),
      );
      const excluded = [
        { head_branch: 'feature' },
        { name: 'PR: CI' },
        { event: 'pull_request' },
      ].map((overrides, i) =>
        run(10 + i, {
          name: 'Main: Qualification',
          head_branch: 'main',
          event,
          conclusion: 'failure',
          created_at: at(30),
          updated_at: at(35),
          ...overrides,
        }),
      );
      const jobs = [
        job(1, {
          steps: [
            {
              name: 'Repair collected failures once',
              started_at: at(5),
              conclusion: 'success',
            },
          ],
        }),
        job(2, {
          steps: [
            { name: 'Repair collected failures once', conclusion: 'skipped' },
          ],
        }),
      ];
      expect(qualificationMetrics([...runs, ...excluded], jobs)).toEqual({
        runs: 3,
        failedOrIncomplete: 2,
        restoreMinutes: { count: 1, median: 25, p90: 25 },
        unresolvedEpisodeInWindow: false,
        agentInterventions: 1,
      });
      expect(
        qualificationMetrics(runs.slice(0, 2), jobs).unresolvedEpisodeInWindow,
      ).toBe(true);
      expect(
        mergeMetrics(
          [
            run(9, {
              name: 'PR: Merge integration',
              event: 'merge_group',
              conclusion: 'success',
              run_started_at: at(0),
              updated_at: at(2),
            }),
          ],
          [],
          {},
          at(0),
          at(60),
        ).regressionMinutes.count,
      ).toBe(1);
    },
  );
  it('separates setup overhead from named test steps for sampled shard families', () => {
    const jobs = [
      'fast-checks shard 1',
      'Ordinary corpus 2',
      'Process-heavy corpus 1',
    ].map((name, i) =>
      job(i, {
        name,
        steps: [
          {
            name: 'Run focused tests',
            conclusion: 'success',
            started_at: at(8),
            completed_at: at(16),
          },
          {
            name: 'Install test dependencies',
            conclusion: 'success',
            started_at: at(6),
            completed_at: at(8),
          },
        ],
      }),
    );
    expect(shardFamily('other')).toBeNull();
    const metrics = setupMetrics(jobs);
    expect(Object.keys(metrics)).toEqual([
      'fast-checks shard',
      'ordinary corpus',
      'process-heavy corpus',
    ]);
    expect(metrics['ordinary corpus']).toEqual({
      samples: 1,
      setupMinutes: { count: 1, median: 2, p90: 2 },
      testMinutes: { count: 1, median: 8, p90: 8 },
      setupShare: 0.2,
      setupStepMinutes: {},
    });
  });
  it('reports measured setup steps separately without charging checkout cleanup twice', () => {
    const step = (name: string, start: number, end: number) => ({
      name,
      started_at: at(start),
      completed_at: at(end),
      conclusion: 'success',
    });
    const jobs = [
      job(1, {
        name: 'fast-checks shard 1',
        steps: [
          step('Run useblacksmith/checkout@abc', 6, 7),
          step('Run npm run dependencies:ci', 7, 9),
          step('Run fast-checks shard', 9, 15),
          step('Post Run useblacksmith/checkout@abc', 15, 16),
        ],
      }),
      job(2, {
        name: 'fast-checks shard 2',
        steps: [
          step('Run actions/checkout@v7', 6, 9),
          { ...step('Run npm run dependencies:ci', 9, 9), completed_at: null },
          {
            ...step('Run npm run dependencies:ci', 9, 9),
            conclusion: 'skipped',
          },
          step('Run fast-checks shard', 9, 16),
        ],
      }),
    ];
    const snapshot = buildSnapshot({ ...emptyData(), jobs }, options);
    expect(snapshot.setupVsTest['fast-checks shard']).toMatchObject({
      setupMinutes: { count: 2, median: 4, p90: 4 },
      setupStepMinutes: {
        checkout: { count: 2, median: 3, p90: 3 },
        'dependencies:ci': { count: 1, median: 2, p90: 2 },
      },
    });
    expect(renderSnapshot(snapshot)).toContain(
      '| fast-checks shard dependencies:ci minutes median / p90 | 2 / 2 (n=1) |',
    );
  });
  it('counts distinct step positions once and rejects invalid shard timings', () => {
    const checkout = {
      number: 1,
      name: 'Run actions/checkout@v7',
      started_at: at(6),
      completed_at: at(7),
      conclusion: 'success',
    };
    const shard = {
      name: 'fast-checks shard 1',
      steps: [
        checkout,
        { ...checkout },
        { ...checkout, number: 2, started_at: at(7), completed_at: at(9) },
        { ...checkout, number: 3, completed_at: at(5) },
        {
          ...checkout,
          number: 4,
          name: 'Run focused tests',
          completed_at: 'invalid',
        },
      ],
    };
    const metrics = setupMetrics([
      job(1, shard),
      job(2, { ...shard, started_at: 'invalid' }),
      job(3, { ...shard, completed_at: at(5) }),
    ]);
    expect(metrics['fast-checks shard']).toMatchObject({
      samples: 1,
      setupMinutes: { count: 1, median: 10, p90: 10 },
      setupStepMinutes: { checkout: { count: 2, median: 2, p90: 2 } },
    });
  });

  it('counts a repeated job row once and keeps the rerun of the same shard', async () => {
    const retry = run(1, { run_attempt: 2 });
    const shard = (id: number) =>
      job(id, {
        name: 'fast-checks shard 1',
        steps: [
          {
            name: 'Run npm run dependencies:ci',
            started_at: at(6),
            completed_at: at(6 + id),
            conclusion: 'success',
          },
        ],
      });
    const data = await collectHealth(
      options,
      async (endpoint: string) => {
        if (endpoint.includes('/actions/runs?'))
          return { total_count: 1, workflow_runs: [retry] };
        if (endpoint.endsWith('/attempts/1'))
          return run(1, { conclusion: 'failure' });
        if (endpoint.includes('/attempts/1/jobs'))
          return { jobs: [shard(1), shard(1)] };
        if (endpoint.includes('/attempts/2/jobs')) return { jobs: [shard(2)] };
        if (endpoint.startsWith('search/issues?'))
          return { total_count: 0, incomplete_results: false, items: [] };
        throw new Error(`Unexpected REST call ${endpoint}`);
      },
      async (_exe: string, args: string[]) =>
        args[0] === 'remote' ? 'git@github.com:kontourai/station.git' : '',
    );
    expect(data.reasons).toEqual([]);
    expect(data.jobs).toMatchObject([
      { health_run_key: '1:1' },
      { health_run_key: '1:2' },
    ]);
    const snapshot = buildSnapshot(data, options);
    expect(snapshot.setupVsTest['fast-checks shard'].setupStepMinutes).toEqual({
      'dependencies:ci': { count: 2, median: 2, p90: 2 },
    });
  });

  it('counts only PR merges touching review-ledger files from git log', () => {
    const log =
      '\x1efix: one (#3102)\n\nA\tdocs/learn/review-ledger/a.json\nM\tdocs/learn/review-ledger/b.json\n\x1efix: two (#3103)\n\nA\tdocs/learn/review-ledger/c.json\n\x1eautomation\n\nA\tdocs/learn/review-ledger/d.json\n\x1eother (#3104)\n\nM\tscripts/foo.mjs\n';
    expect(ledgerMetrics(log)).toEqual({
      mergesTouchingLedger: 2,
      medianFiles: 2,
      maxFiles: 2,
    });
    // Compaction merges (#3394), read from a real repository with the exact
    // log format collection uses: the archive and the notes it moved do not
    // count; the index and any note the same merge adds do.
    const root = makeTempDir('station-ci-health-ledger-');
    const run = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.invalid',
          '-c',
          'core.hooksPath=/dev/null',
          ...args,
        ],
        { cwd: root, encoding: 'utf8', windowsHide: true },
      );
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    const note = (n: number) =>
      `docs/learn/review-ledger/notes/20261001T000000.000Z-${String(n).padStart(12, '0')}.json`;
    const land = (subject: string) => {
      run('add', '-A');
      run('commit', '-qm', subject);
    };
    run('init', '-q', '-b', 'main');
    write('docs/learn/review-ledger/ledger.json', '1\n');
    for (const n of [1, 2, 3, 4, 5]) write(note(n), `note ${n}\n`);
    land('fix: five reviews (#3401)');
    const advance = (archive: string) => {
      write('docs/learn/review-ledger/ledger.json', `${archive}\n`);
      write(
        `docs/learn/review-ledger/notes/archive/${archive.repeat(40)}.json`,
        '{}\n',
      );
    };
    advance('a');
    for (const n of [1, 2, 3]) rmSync(join(root, note(n)));
    land('docs(docs): advance the baseline (#3402)');
    advance('b');
    for (const n of [4, 5]) rmSync(join(root, note(n)));
    for (const n of [6, 7]) write(note(n), `note ${n}\n`);
    land('feat(docs): advance and review in one squash (#3403)');
    const metricsOf = (commit: string) =>
      ledgerMetrics(run('log', '-1', ...LEDGER_LOG_FORMAT, commit));
    // Ordinary review merge: the index and five added notes.
    expect(metricsOf('HEAD~2').maxFiles).toBe(6);
    // Pure compaction: the index alone.
    expect(metricsOf('HEAD~1').maxFiles).toBe(1);
    // Compaction plus two new notes: the index and the two added notes.
    expect(metricsOf('HEAD').maxFiles).toBe(3);
    expect(ledgerMetrics('')).toEqual({
      mergesTouchingLedger: 0,
      medianFiles: null,
      maxFiles: null,
    });
  });
});

describe('CI health collection bounds and command interface', () => {
  it('detects the 1000 listing cap, splits windows, and rejects an unsplittable cap', async () => {
    expect(windowDecision(999, at(0), at(60))).toEqual({ capped: false });
    const fractionalEnd = new Date(Date.parse(at(0)) + 1001).toISOString();
    expect(windowDecision(1000, at(0), fractionalEnd).windows).toEqual([
      [at(0), new Date(Date.parse(at(0)) + 1000).toISOString()],
      [new Date(Date.parse(at(0)) + 1000).toISOString(), fractionalEnd],
    ]);

    expect(windowDecision(1000, at(0), at(60)).windows).toEqual([
      [at(0), at(30)],
      [at(30), at(60)],
    ]);
    const data = await collectHealth(
      { ...options, until: new Date(Date.parse(at(0)) + 1000).toISOString() },
      async () => ({ total_count: 1000, workflow_runs: [] }),
      async () => '',
    );
    const snapshot = buildSnapshot(data, options);
    expect(snapshot.incomplete).toBe(true);
    expect(snapshot.reasons[0]).toContain('Actions listing cap (1000)');
    expect(snapshot.listingCapHits).toBe(1);
    expect(renderSnapshot(snapshot)).toContain('INCOMPLETE');
  });
  it('deduplicates split boundaries, paginates jobs and collects failed-group timelines', async () => {
    const calls: string[] = [];
    const queueRun = run(1, {
      event: 'merge_group',
      conclusion: 'failure',
      head_branch: `gh-readonly-queue/main/pr-3102-${'a'.repeat(40)}`,
    });
    const data = await collectHealth(
      options,
      async (endpoint: string) => {
        calls.push(endpoint);
        if (endpoint.includes('/actions/runs?')) {
          if (calls.length === 1)
            return { total_count: 1000, workflow_runs: [] };
          return { total_count: 1, workflow_runs: [queueRun] };
        }
        if (endpoint.includes('/jobs'))
          return { total_count: 1, jobs: [job()] };
        if (endpoint.includes('/compare/'))
          return {
            commits: [
              {
                commit: { message: 'fix: batch member (#3103)\nbody (#9999)' },
              },
            ],
          };
        if (endpoint.includes('/timeline')) return [removal, entry, merge];
        if (endpoint.startsWith('search/issues?'))
          return { total_count: 0, incomplete_results: false, items: [] };
        throw new Error(`Unexpected REST call ${endpoint}`);
      },
      async (_exe: string, args: string[]) =>
        args[0] === 'remote'
          ? 'git@github.com:kontourai/station.git'
          : args[0] === 'rev-parse'
            ? 'false'
            : '',
    );
    expect(data.reasons).toEqual([]);
    expect(data.capHits).toBe(1);
    expect(data.runs).toHaveLength(1);
    expect(data.runs[0].pull_requests).toEqual([
      { number: 3102 },
      { number: 3103 },
    ]);
    expect(Object.keys(data.timelines)).toEqual(['3102', '3103']);
    expect(calls.filter((p) => p.includes('/jobs'))).toHaveLength(1);
  });
  describe('attributing a pull-request run whose pull_requests list is empty', () => {
    const branch =
      'dependabot/npm_and_yarn/runtime-and-ui-minor-patch-75d864bfe7';
    const head = (label: string, sha = 'f'.repeat(40)) => ({
      label: `kontourai:${label}`,
      ref: label,
      sha,
      repo: { full_name: 'kontourai/station' },
    });
    // Shapes captured from the GitHub REST API: PR 3085 was closed with its
    // head branch deleted, and 3553 is contained by two later stacked PRs.
    const closedPull = {
      number: 3085,
      state: 'closed',
      created_at: '2026-10-01T11:11:45Z',
      closed_at: '2026-10-02T18:12:53Z',
      merged_at: null,
      head: head(branch, '4dad606189e37f6a123c3f0b6509c8886d3ff102'),
    };
    const pullRun = (id: number, sha: string, overrides = {}) => ({
      ...run(id, {
        name: 'Secret Scan',
        event: 'pull_request',
        head_sha: sha,
        head_branch: branch,
        created_at: '2026-10-01T21:40:50Z',
        pull_requests: [],
        head_repository: {
          full_name: 'kontourai/station',
          owner: { login: 'kontourai' },
        },
        ...overrides,
      }),
    });
    async function collect(
      runs: unknown[],
      routes: { sha?: Record<string, unknown[]>; head?: unknown[] },
    ) {
      const calls: string[] = [];
      const data = await collectHealth(
        { ...options, until: '2026-10-04T00:00:00.000Z' },
        async (endpoint: string) => {
          calls.push(endpoint);
          if (endpoint.includes('/actions/runs?'))
            return { total_count: runs.length, workflow_runs: runs };
          if (endpoint.includes('/jobs')) return { total_count: 0, jobs: [] };
          const bySha = endpoint.match(/\/commits\/([^/]+)\/pulls/);
          if (bySha) return routes.sha?.[bySha[1]] ?? [];
          if (endpoint.includes('/pulls?state=all&head='))
            return routes.head ?? [];
          if (endpoint.startsWith('search/issues?'))
            return { total_count: 0, incomplete_results: false, items: [] };
          throw new Error(`Unexpected REST call ${endpoint}`);
        },
        async (_exe: string, args: string[]) =>
          args[0] === 'remote'
            ? 'git@github.com:kontourai/station.git'
            : args[0] === 'rev-parse'
              ? 'false'
              : '',
      );
      return { data, calls };
    }

    it('resolves an unreachable head, and the head a force-push replaced, from the branch and PR lifetime', async () => {
      const current = pullRun(1, '4dad606189e37f6a123c3f0b6509c8886d3ff102');
      const replaced = pullRun(2, '10d49bea031f8a2489951d039b3c9f3f070076bf', {
        created_at: '2026-10-01T21:40:48Z',
      });
      const { data, calls } = await collect([current, replaced], {
        head: [closedPull],
      });
      expect(data.reasons).toEqual([]);
      expect(data.runs.map((r: any) => r.pull_requests)).toEqual([
        [{ number: 3085 }],
        [{ number: 3085 }],
      ]);
      // One branch lookup serves both heads.
      expect(calls.filter((c) => c.includes('/pulls?state=all&head='))).toEqual(
        [
          `repos/kontourai/station/pulls?state=all&head=${encodeURIComponent(`kontourai:${branch}`)}&per_page=100&page=1`,
        ],
      );
    });
    it('credits only the PR whose head is the branch, not stacked PRs that contain the commit', async () => {
      const sha = '51bc37b501b4b89417de61230c976aa8de4a8fd0';
      const pairing = 'feature/32af3a2a-pairing-permissions';
      const { data } = await collect(
        [
          pullRun(1, sha, {
            head_branch: pairing,
            created_at: '2026-10-02T12:00:00Z',
          }),
        ],
        {
          sha: {
            [sha]: [
              {
                number: 3553,
                state: 'closed',
                created_at: '2026-10-01T00:00:00Z',
                closed_at: '2026-10-03T00:00:00Z',
                head: head(pairing),
              },
              {
                number: 3584,
                state: 'open',
                created_at: '2026-10-01T00:00:00Z',
                closed_at: null,
                head: head('feat/station-groups-3557'),
              },
              {
                number: 3585,
                state: 'open',
                created_at: '2026-10-01T00:00:00Z',
                closed_at: null,
                head: head('feat/personal-tokens-3557'),
              },
            ],
          },
        },
      );
      expect(data.reasons).toEqual([]);
      expect(data.runs[0].pull_requests).toEqual([{ number: 3553 }]);
    });
    it('reports the residual run when no PR had the branch before the run', async () => {
      const beforeAnyPull = pullRun(7, 'a'.repeat(40), {
        created_at: '2026-10-01T11:00:00Z',
      });
      const { data } = await collect([beforeAnyPull], { head: [closedPull] });
      expect(data.runs[0].pull_requests).toEqual([]);
      expect(data.reasons).toEqual([
        `Cannot resolve PR push: run 7 (${'a'.repeat(12)} on kontourai/station:${branch}): no pull request lists this commit or had this head branch before the run`,
      ]);
      expect(buildSnapshot(data, options).incomplete).toBe(true);
    });
    it('credits a run created seconds after its PR closed (real #3085 timestamps)', async () => {
      // CI run 37045922691 was created 3s after #3085 closed at 18:12:53Z.
      const late = pullRun(9, '4dad606189e37f6a123c3f0b6509c8886d3ff102', {
        name: 'CI',
        event: 'pull_request_target',
        created_at: '2026-10-02T18:12:56Z',
      });
      const viaBranch = await collect([late], { head: [closedPull] });
      expect(viaBranch.data.reasons).toEqual([]);
      expect(viaBranch.data.runs[0].pull_requests).toEqual([{ number: 3085 }]);
      const viaSha = await collect([late], {
        sha: { '4dad606189e37f6a123c3f0b6509c8886d3ff102': [closedPull] },
      });
      expect(viaSha.data.runs[0].pull_requests).toEqual([{ number: 3085 }]);
    });
    it('credits only the PR that owned the run when a branch name was reused', async () => {
      const sha = 'c'.repeat(40);
      const older = {
        ...closedPull,
        number: 100,
        created_at: '2026-09-01T00:00:00Z',
        closed_at: '2026-09-02T00:00:00Z',
        head: head(branch, sha),
      };
      const newer = {
        ...closedPull,
        number: 200,
        created_at: '2026-10-01T11:11:45Z',
        closed_at: null,
        state: 'open',
        head: head(branch, sha),
      };
      const { data } = await collect([pullRun(10, sha)], {
        sha: { [sha]: [older, newer] },
      });
      expect(data.runs[0].pull_requests).toEqual([{ number: 200 }]);
    });
    it('credits the latest-created PR when every candidate closed before the run', async () => {
      const sha = 'd'.repeat(40);
      const first = {
        ...closedPull,
        number: 300,
        created_at: '2026-09-01T00:00:00Z',
        closed_at: '2026-09-02T00:00:00Z',
        head: head(branch, sha),
      };
      const second = {
        ...first,
        number: 301,
        created_at: '2026-09-03T00:00:00Z',
        closed_at: '2026-10-01T21:40:00Z',
      };
      // The run lands after both closed; listed oldest first so a "first
      // candidate" pick would credit the wrong PR.
      const { data } = await collect([pullRun(11, sha)], {
        sha: { [sha]: [first, second] },
      });
      expect(data.runs[0].pull_requests).toEqual([{ number: 301 }]);
    });
    it('does not guess when the head repository is gone', async () => {
      const orphan = pullRun(8, 'b'.repeat(40), { head_repository: null });
      const { data, calls } = await collect([orphan], { head: [closedPull] });
      expect(data.reasons).toHaveLength(1);
      expect(calls.some((c) => c.includes('/pulls?state=all'))).toBe(false);
    });
  });
  it('marks rate limits and exhausted job pagination incomplete rather than complete zeroes', async () => {
    const rateLimited = await collectHealth(options, async () => {
      throw new Error('API rate limit exceeded (HTTP 403)');
    });
    expect(buildSnapshot(rateLimited, options)).toMatchObject({
      incomplete: true,
      reasons: ['API rate limit exceeded (HTTP 403)'],
    });
    const data = await collectHealth(options, async (endpoint: string) =>
      endpoint.includes('/actions/runs?')
        ? { total_count: 1, workflow_runs: [run()] }
        : { jobs: Array.from({ length: 100 }, (_, i) => job(i)) },
    );
    expect(data.reasons[0]).toContain('Pagination cap');
  });
  it.each([
    'git@github.com:otherkontourai/station.git',
    'https://github.com/otherkontourai/station',
    'https://github.com/x/kontourai/station.git',
  ])('rejects an origin with a suffix-only repo match: %s', async (origin) => {
    const data = await collectHealth(
      options,
      async () => ({ total_count: 0, workflow_runs: [] }),
      async () => origin,
    );
    expect(data.reasons).toEqual([
      'origin does not match --repo=kontourai/station; local ledger unavailable',
    ]);
  });
  it('validates time windows and explicit recording/history destinations', () => {
    expect(
      parseOptions(['--hours=6', '--json'], new Date(at(360))),
    ).toMatchObject({
      since: at(0),
      until: at(360),
      json: true,
      record: false,
    });
    expect(
      parseOptions([
        '--record',
        '--issue=3101',
        `--since=${at(0)}`,
        `--until=${at(60)}`,
      ]),
    ).toMatchObject({ record: true, issue: '3101' });
    for (const args of [
      ['--record'],
      ['--history'],
      ['--hours=0'],
      ['--since=bad'],
      [`--since=${at(0)}`, '--hours=1'],
      ['--repo=../x'],
      ['--issue=0'],
      ['--record', '--history', '--issue=3101'],
    ])
      expect(() => parseOptions(args)).toThrow();
  });
  it('refuses --record without --issue in the real CLI before collecting or posting', () => {
    const result = spawnSync(
      process.execPath,
      ['scripts/ci-health.mjs', '--record'],
      { windowsHide: true, encoding: 'utf8', timeout: 10_000 },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      '--record and --history require --issue=<n>',
    );
    expect(result.stdout).toBe('');
  });
  it('renders hosted occupancy separately and never substitutes legacy total occupancy', () => {
    const snapshot = buildSnapshot(emptyData(), options);
    snapshot.capacity.concurrency.shareAtLeast18 = 1;
    snapshot.capacity.hostedConcurrency.shareAtLeast18 = 0.25;
    expect(renderSnapshot(snapshot)).toContain(
      '| Time with >=18 hosted jobs running | 25% |',
    );
    expect(renderHistory([snapshot])).toContain('| 25% |');
    const { hostedConcurrency: _hosted, ...legacyCapacity } = snapshot.capacity;
    const legacy = { ...snapshot, capacity: legacyCapacity };
    expect(renderSnapshot(legacy)).toContain(
      '| Time with >=18 hosted jobs running | unavailable (legacy snapshot) |',
    );
    expect(renderHistory([legacy])).toContain(
      '| unavailable (legacy snapshot) |',
    );
  });
  it('round-trips snapshot comments and prints key rates in chronological history', () => {
    const snapshot = buildSnapshot(emptyData(), options);
    const later = { ...snapshot, until: at(120) };
    expect(renderSnapshot(snapshot)).toContain('Jobs executed / skipped');
    const history = readHistory([
      { body: snapshotComment(later) },
      { body: 'unrelated ```json\n{}\n```' },
      { body: 'CI health bad\n```json\ninvalid\n```' },
      { body: snapshotComment(snapshot).replaceAll('\n', '\r\n') },
    ]);
    expect(history).toEqual([snapshot, later]);
    expect(renderHistory(history)).toContain(
      '| Window end | Hours | Failed groups |',
    );
    expect(renderHistory(history).indexOf(at(60))).toBeLessThan(
      renderHistory(history).indexOf(at(120)),
    );
  });
});

// The scheduled workflow fails when the CLI exits non-zero. Driven as the
// real CLI against a stand-in `gh` (the CLI's only API transport) and a
// non-shallow repository whose origin names the measured repository. Times
// are relative to now, because stuck work is judged at collection time.
describe.skipIf(process.platform === 'win32')(
  'CI health CLI exit status',
  () => {
    const cli = join(import.meta.dirname, '../ci-health.mjs');
    const fakeGh = `#!/usr/bin/env node
const { existsSync, writeFileSync } = require('node:fs');
const [, , verb, endpoint] = process.argv;
const mode = process.env.FAKE_GH_MODE;
const t = JSON.parse(process.env.FAKE_GH_TIMES);
if (verb !== 'api') process.exit(2);
// The real transport failure seen on scheduled runs: always, or only on the
// first call (FAKE_GH_STATE records that it happened).
if (mode === 'error' || (mode === 'flaky' && !existsSync(process.env.FAKE_GH_STATE))) {
  if (mode === 'flaky') writeFileSync(process.env.FAKE_GH_STATE, 'failed once');
  process.stderr.write('gh: Server Error (HTTP 502)\\n');
  process.exit(1);
}
const done = mode === 'complete' || mode === 'flaky';
const job = {
  id: 1, name: 'test', labels: ['ubuntu-latest'], steps: [],
  created_at: t.created,
  ...(done
    ? { status: 'completed', conclusion: 'success', started_at: t.started, completed_at: t.completed, runner_id: 2, runner_name: 'runner-2' }
    : { status: 'queued', conclusion: null, started_at: null, completed_at: null, runner_id: null, runner_name: null }),
};
if (/\\/actions\\/runs\\?created=/.test(endpoint))
  console.log(JSON.stringify({ total_count: 1, workflow_runs: [{
    id: 7, run_attempt: 1, name: 'Main: Container smoke', event: 'push',
    status: done ? 'completed' : 'queued',
    conclusion: done ? 'success' : null,
    created_at: t.created, head_sha: 'a'.repeat(40), head_branch: 'main',
    pull_requests: [],
  }] }));
else if (endpoint.startsWith('search/issues?'))
  // The landing search: no PR merged in the window.
  console.log(JSON.stringify({ total_count: 0, incomplete_results: false, items: [] }));
else if (/\\/actions\\/runs\\/7\\/attempts\\/1\\/jobs/.test(endpoint))
  console.log(JSON.stringify({ total_count: mode === 'stuckRun' ? 0 : 1, jobs: mode === 'stuckRun' ? [] : [job] }));
else {
  process.stderr.write('unexpected endpoint ' + endpoint + '\\n');
  process.exit(1);
}
`;
    const setup = () => {
      const root = makeTempDir('ci-health-cli-');
      const bin = join(root, 'bin');
      const repo = join(root, 'repo');
      mkdirSync(bin);
      mkdirSync(repo);
      writeFileSync(join(bin, 'gh'), fakeGh, { mode: 0o755 });
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
      );
      const git = (args: string[]) =>
        execFileSync('git', args, { cwd: repo, env, windowsHide: true });
      git(['init', '-q', '-b', 'main']);
      git([
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'fixture',
      ]);
      git([
        'remote',
        'add',
        'origin',
        'https://github.com/kontourai/station.git',
      ]);
      git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
      return (mode: string, { createdHoursAgo = 1.5 } = {}) => {
        const now = Date.now();
        const ago = (hours: number) =>
          new Date(now - hours * 3_600_000).toISOString();
        return spawnSync(
          process.execPath,
          [
            cli,
            '--json',
            `--since=${ago(createdHoursAgo + 0.5)}`,
            `--until=${ago(1)}`,
          ],
          {
            cwd: repo,
            env: {
              ...env,
              PATH: `${bin}:${process.env.PATH ?? ''}`,
              FAKE_GH_MODE: mode,
              FAKE_GH_STATE: join(root, 'failed-once'),
              FAKE_GH_TIMES: JSON.stringify({
                created: ago(createdHoursAgo),
                started: ago(createdHoursAgo - 0.05),
                completed: ago(createdHoursAgo - 0.1),
              }),
            },
            encoding: 'utf8',
            timeout: 60_000,
            windowsHide: true,
          },
        );
      };
    };

    it('exits 0 for a complete window', () => {
      const result = setup()('complete');
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout).incomplete).toBe(false);
      expect(result.status).toBe(0);
    });

    it('reports a window incomplete only because work is unfinished, and exits 0', () => {
      const result = setup()('unfinished');
      const snapshot = JSON.parse(result.stdout);
      expect(snapshot).toMatchObject({
        incomplete: true,
        unfinishedOnly: true,
        stuck: { jobs: 0, runs: 0, afterHours: 6 },
        reasons: ['window includes 1 unfinished jobs'],
      });
      expect(result.stderr).toContain(
        '::warning title=CI health window incomplete::window includes 1 unfinished jobs',
      );
      expect(result.stderr).not.toContain('stuck');
      expect(result.status).toBe(0);
    });

    // Not excused as running work: its own warning, and it is not counted as
    // unfinished. It does not fail the run (not a throughput measurement).
    it.each([
      [
        'stuck',
        'window includes 1 jobs unfinished for more than 6 hours (stuck)',
      ],
      [
        'stuckRun',
        'window includes 1 runs with no jobs, unfinished for more than 6 hours (stuck)',
      ],
    ])('reports %s work separately from running work', (mode, reason) => {
      const result = setup()(mode, { createdHoursAgo: 7 });
      const snapshot = JSON.parse(result.stdout);
      expect(snapshot.reasons).toEqual([reason]);
      expect(snapshot.unfinishedOnly).toBe(true);
      expect(result.stderr).toContain(
        `::warning title=CI health stuck work::${reason}; this is stuck work, not work still running`,
      );
      expect(result.stderr).not.toContain('still running at the window end');
      expect(result.status).toBe(0);
    });

    it('retries a transient 5xx and measures the window', () => {
      const result = setup()('flaky');
      expect(JSON.parse(result.stdout).incomplete).toBe(false);
      expect(result.status).toBe(0);
    }, 60_000);

    it('still fails when a 5xx persists through every attempt', () => {
      const result = setup()('error');
      const snapshot = JSON.parse(result.stdout);
      expect(snapshot.incomplete).toBe(true);
      expect(snapshot.unfinishedOnly).toBe(false);
      expect(snapshot.reasons.join('\n')).toContain('HTTP 502');
      expect(result.status).toBe(1);
    }, 60_000);
  },
);

describe('bounded retry of GitHub server errors', () => {
  const failing = (messages: string[]) => {
    let calls = 0;
    const call = async () => {
      const message = messages[calls++];
      if (message) throw new Error(message);
      return 'ok';
    };
    return { call, calls: () => calls };
  };
  it('retries a 5xx up to the attempt bound, then throws', async () => {
    const flaky = failing(['gh: Server Error (HTTP 502)']);
    await expect(retryServerErrors(flaky.call, { delayMs: 0 })).resolves.toBe(
      'ok',
    );
    expect(flaky.calls()).toBe(2);
    const down = failing(Array(API_ATTEMPTS).fill('gh: HTTP 503 (HTTP 503)'));
    await expect(retryServerErrors(down.call, { delayMs: 0 })).rejects.toThrow(
      'HTTP 503',
    );
    expect(down.calls()).toBe(API_ATTEMPTS);
    expect(API_ATTEMPTS).toBe(3);
  });
  it('does not retry anything that is not a 5xx', async () => {
    const missing = failing(['gh: Not Found (HTTP 404)']);
    await expect(
      retryServerErrors(missing.call, { delayMs: 0 }),
    ).rejects.toThrow('HTTP 404');
    expect(missing.calls()).toBe(1);
  });
});

describe('CI health lane ledger, unique catch and landing cost', () => {
  // GitHub REST workflow-run shape: `path` names the workflow file and
  // `display_title` carries ci.yml's run-name.
  const flow = (
    id: number,
    path: string,
    event: string,
    overrides: Record<string, unknown> = {},
  ) =>
    run(id, {
      name: path === 'ci.yml' ? 'PR: CI' : path,
      path: `.github/workflows/${path}`,
      display_title: 'Source verification',
      event,
      ...overrides,
    });
  const leg = (
    id: number,
    key: string,
    name: string,
    overrides: Record<string, unknown> = {},
  ) => job(id, { name, health_run_key: key, ...overrides });

  it.each([
    // Counters aggregate.
    ['fast-checks shard 12', 'fast-checks shard N'],
    ['Ordinary corpus 3-4 of 8', 'Ordinary corpus N-N of N'],
    ['Process-heavy corpus 1 of 2', 'Process-heavy corpus N of N'],
    ['Coverage corpus ordinary-1-of-8', 'Coverage corpus ordinary-N-of-N'],
    ['test (1, 4)', 'test (N, N)'],
    ['Shard 1/4', 'Shard N/N'],
    ['build (macos-14, 3)', 'build (macos-14, N)'],
    // Platforms, images and stage ordinals stay distinct.
    ['build (macos-14)', 'build (macos-14)'],
    ['build (macos-15)', 'build (macos-15)'],
    ['smoke windows-2022', 'smoke windows-2022'],
    ['smoke windows-2025', 'smoke windows-2025'],
    ['runs on ubuntu-22', 'runs on ubuntu-22'],
    ['runs on ubuntu-22.04', 'runs on ubuntu-22.04'],
    ['Build and smoke linux-x64', 'Build and smoke linux-x64'],
    ['1 · Source gate', '1 · Source gate'],
  ])('normalizes lane job name %s to %s', (name, lane) => {
    expect(laneJobName(name)).toBe(lane);
  });

  it('aggregates shard legs into one lane per workflow, job and event with clipped runner-minutes', () => {
    const runs = [
      flow(1, 'ci.yml', 'pull_request_target'),
      flow(2, 'ci.yml', 'merge_group'),
      flow(3, 'install-smoke.yml', 'pull_request_target'),
    ];
    const jobs = [
      leg(1, '1:1', 'Ordinary corpus 1-2 of 8'),
      leg(2, '1:1', 'Ordinary corpus 3-4 of 8', {
        started_at: at(10),
        completed_at: at(40),
        conclusion: 'failure',
      }),
      leg(3, '2:1', 'Ordinary corpus 1-2 of 8'),
      leg(4, '3:1', 'Build and smoke linux-x64', {
        created_at: at(45),
        started_at: at(50),
        completed_at: at(80),
      }),
      leg(5, '3:1', 'Build and smoke darwin-arm64', {
        conclusion: 'timed_out',
      }),
    ];
    const snapshot = buildSnapshot({ ...emptyData(), runs, jobs }, options);
    expect(
      snapshot.lanes.rows.map(
        (r: { workflow: string; job: string; event: string }) => [
          r.workflow,
          r.job,
          r.event,
        ],
      ),
    ).toEqual([
      ['ci.yml', 'Ordinary corpus N-N of N', 'pull_request_target'],
      ['ci.yml', 'Ordinary corpus N-N of N', 'merge_group'],
      [
        'install-smoke.yml',
        'Build and smoke darwin-arm64',
        'pull_request_target',
      ],
      ['install-smoke.yml', 'Build and smoke linux-x64', 'pull_request_target'],
    ]);
    expect(snapshot.lanes.rows[0]).toEqual({
      workflow: 'ci.yml',
      job: 'Ordinary corpus N-N of N',
      event: 'pull_request_target',
      executed: 2,
      runnerMinutes: 40,
      share: 0.5714,
      jobMinutes: { count: 2, median: 30, p90: 30 },
      waitMinutes: { count: 2, median: 10, p90: 10 },
      failures: 1,
      cancelledRunMinutes: 0,
      incomplete: false,
      unfinished: 0,
      unattributed: 0,
    });
    // Runner-minutes are clipped to the window; job minutes are not.
    expect(snapshot.lanes.rows[3]).toMatchObject({
      runnerMinutes: 10,
      jobMinutes: { count: 1, median: 30, p90: 30 },
    });
    expect(snapshot.lanes.rows[2].failures).toBe(1);
    // The lanes partition the capacity runner-hours exactly.
    expect(snapshot.lanes.totalRunnerMinutes).toBe(70);
    expect(snapshot.capacity.runnerHours * 60).toBe(70);
    expect(snapshot.costPerLanding.runnerHoursByEvent).toEqual({
      pull_request: 1,
      merge_group: 0.17,
      push: 0,
      schedule: 0,
      workflow_run: 0,
      other: 0,
    });
    expect(snapshot.lanes.other).toBeNull();
  });

  it('charges executed minutes inside cancelled runs to the lane, including legs that finished first', () => {
    const runs = [
      flow(4, 'gallery-pr-check.yml', 'pull_request', {
        conclusion: 'cancelled',
      }),
      flow(5, 'ci.yml', 'pull_request_target'),
      flow(6, 'codeql.yml', 'pull_request', { conclusion: 'cancelled' }),
    ];
    const jobs = [
      leg(1, '4:1', 'Gallery'),
      leg(2, '4:1', 'Gallery', {
        conclusion: 'cancelled',
        started_at: at(16),
        completed_at: at(20),
      }),
      leg(3, '4:1', 'Gallery', {
        conclusion: 'cancelled',
        runner_id: 0,
        runner_name: '',
      }),
      leg(4, '5:1', 'fast-checks'),
      // Cancelled before a runner was assigned: waiting only, never a lane.
      leg(5, '6:1', 'Analyze', {
        conclusion: 'cancelled',
        runner_id: 0,
        runner_name: '',
      }),
    ];
    const lanes = laneMetrics(runs, jobs, at(60), at(0));
    expect(lanes.rows.map((r: { workflow: string }) => r.workflow)).toEqual([
      'gallery-pr-check.yml',
      'ci.yml',
    ]);
    expect(lanes.rows[0]).toMatchObject({
      executed: 2,
      runnerMinutes: 14,
      cancelledRunMinutes: 14,
      failures: 0,
    });
    expect(lanes.rows[1].cancelledRunMinutes).toBe(0);
    expect(lanes.cancelledRunMinutes).toBe(14);
    expect(lanes.cancelledRunShare).toBe(14 / 24);
  });

  it('marks a lane with unfinished jobs incomplete through the snapshot mechanism', () => {
    const snapshot = buildSnapshot(
      {
        ...emptyData(),
        runs: [flow(7, 'ios-build.yml', 'pull_request', { conclusion: null })],
        jobs: [
          leg(1, '7:1', 'iOS build'),
          leg(2, '7:1', 'iOS build', {
            status: 'in_progress',
            conclusion: null,
            completed_at: null,
          }),
        ],
      },
      options,
    );
    expect(snapshot.incomplete).toBe(true);
    expect(snapshot.lanes.rows[0]).toMatchObject({
      executed: 1,
      incomplete: true,
      unfinished: 1,
    });
  });

  it('keeps the top 25 lanes by runner-minutes and folds the rest into one other row', () => {
    const runs = [flow(8, 'many.yml', 'push')];
    const jobs = Array.from({ length: 30 }, (_, i) =>
      leg(i + 1, '8:1', `Lane ${String.fromCharCode(65 + i)}`, {
        started_at: at(0),
        completed_at: at(i + 1),
      }),
    );
    const lanes = laneMetrics(runs, jobs, at(60), at(0));
    expect(lanes.rows).toHaveLength(25);
    expect(lanes.rows[0]).toMatchObject({ job: 'Lane ^', runnerMinutes: 30 });
    expect(lanes.rows[24].runnerMinutes).toBe(6);
    expect(lanes.other).toMatchObject({
      lanes: 5,
      executed: 5,
      runnerMinutes: 15,
      share: 0.0323,
    });
    expect(lanes.totalRunnerMinutes).toBe(465);
  });

  describe('PR-level unique catch', () => {
    const lane = 'windows-floor.yml';
    const runs = [
      flow(10, 'ci.yml', 'pull_request_target', { head_sha: 'a' }),
      flow(20, lane, 'pull_request', { head_sha: 'a', conclusion: 'failure' }),
      flow(11, 'ci.yml', 'pull_request_target', { head_sha: 'b' }),
      flow(21, lane, 'pull_request', { head_sha: 'b', conclusion: 'failure' }),
      flow(21, lane, 'pull_request', { head_sha: 'b', run_attempt: 2 }),
      flow(12, 'ci.yml', 'pull_request_target', {
        head_sha: 'c',
        conclusion: 'failure',
      }),
      flow(12, 'ci.yml', 'pull_request_target', {
        head_sha: 'c',
        run_attempt: 2,
      }),
      flow(22, lane, 'pull_request', { head_sha: 'c', conclusion: 'failure' }),
      flow(13, 'ci.yml', 'pull_request_target', {
        head_sha: 'd',
        conclusion: 'failure',
      }),
      flow(23, lane, 'pull_request', { head_sha: 'd', conclusion: 'failure' }),
      flow(14, 'ci.yml', 'pull_request_target', {
        head_sha: 'e',
        display_title: 'PR metadata',
      }),
      flow(24, lane, 'pull_request', { head_sha: 'e', conclusion: 'failure' }),
      flow(15, 'ci.yml', 'pull_request_target', { head_sha: 'f' }),
      flow(25, lane, 'pull_request', { head_sha: 'f', conclusion: 'failure' }),
      flow(26, lane, 'pull_request', {
        head_sha: 'g',
        conclusion: 'cancelled',
      }),
      flow(16, 'ci.yml', 'merge_group', { head_sha: 'h' }),
      flow(27, lane, 'merge_group', { head_sha: 'h', conclusion: 'failure' }),
      // Close and label/dequeue automation runs on the same head verify nothing.
      flow(30, 'pr-ci-supersession.yml', 'pull_request_target', {
        head_sha: 'a',
        conclusion: 'failure',
      }),
      flow(31, 'landing-automation.yml', 'pull_request_target', {
        head_sha: 'a',
        conclusion: 'failure',
      }),
    ];
    const jobs = [
      leg(1, '10:1', 'fast-checks', { conclusion: 'failure' }),
      leg(2, '20:1', 'Windows floor 1', { conclusion: 'failure' }),
      leg(3, '21:1', 'Windows floor 1', { conclusion: 'failure' }),
      leg(4, '21:2', 'Windows floor 1'),
      leg(5, '22:1', 'Windows floor 1', { conclusion: 'failure' }),
      leg(6, '23:1', 'Windows floor 1', { conclusion: 'timed_out' }),
      leg(7, '24:1', 'Windows floor 1', { conclusion: 'failure' }),
      leg(8, '25:1', 'Windows floor 1'),
      leg(9, '25:1', 'Windows floor 2', { conclusion: 'failure' }),
      leg(10, '26:1', 'Windows floor 1', { conclusion: 'cancelled' }),
      leg(11, '27:1', 'Windows floor 1', { conclusion: 'failure' }),
      leg(12, '30:1', 'cancel-obsolete', { conclusion: 'failure' }),
      leg(13, '31:1', 'dequeue', { conclusion: 'failure' }),
    ];
    const expected = {
      note: 'Counts real defects and flakes together: an upper bound on value, not a defect count.',
      reference: 'ci.yml',
      // a, b, c, d, f: the metadata-only run on e verifies nothing.
      referenceShas: 5,
      referencePassedShas: 4,
      rows: [
        {
          workflow: lane,
          job: 'Windows floor N',
          shas: 6,
          failedShas: 5,
          failedWhileCiPassed: 3,
        },
      ],
      omittedLanes: 0,
    };

    it('counts lane failures on head SHAs whose ci.yml source verdict passed, a later passing attempt superseding failures on either side', () => {
      expect(uniqueCatchMetrics(runs, jobs)).toEqual(expected);
    });
    it('reaches the same verdicts whatever order attempts are listed in', () => {
      expect(
        uniqueCatchMetrics([...runs].reverse(), [...jobs].reverse()),
      ).toEqual(expected);
    });
    it('renders the defects-and-flakes caveat with the table', () => {
      const text = renderSnapshot(
        buildSnapshot({ ...emptyData(), runs, jobs }, options),
      );
      expect(text).toContain(
        'Counts real defects and flakes together: an upper bound on value, not a defect count.',
      );
      expect(text).toContain(
        '| windows-floor.yml | Windows floor N | 6 | 5 | 3 |',
      );
    });
    it('leaves label, dequeue and close automation out of the unique-catch table', () => {
      const workflows = uniqueCatchMetrics(runs, jobs).rows.map(
        (r: { workflow: string }) => r.workflow,
      );
      expect(workflows).not.toContain('pr-ci-supersession.yml');
      expect(workflows).not.toContain('landing-automation.yml');
      // Their runs still cost runner time and stay in the lane ledger.
      expect(
        laneMetrics(runs, jobs, at(60), at(0)).rows.map(
          (r: { workflow: string }) => r.workflow,
        ),
      ).toEqual(
        expect.arrayContaining([
          'pr-ci-supersession.yml',
          'landing-automation.yml',
        ]),
      );
    });
    it('excludes exactly the checked-in PR workflows that no source event triggers', () => {
      const dir = new URL('../../.github/workflows/', import.meta.url);
      const sourceEvents = ['opened', 'synchronize'];
      const nonVerifying = readdirSync(dir)
        .filter((file) => /\.ya?ml$/.test(file))
        .filter((file) => {
          const on = (
            load(readFileSync(new URL(file, dir), 'utf8'), {
              schema: JSON_SCHEMA,
            }) as { on?: Record<string, { types?: string[] } | null> }
          ).on;
          const triggers = ['pull_request', 'pull_request_target'].filter(
            (event) => on && typeof on === 'object' && event in on,
          );
          // Without `types`, GitHub runs on opened, synchronize and reopened.
          return (
            triggers.length > 0 &&
            triggers.every((event) => {
              const types = on?.[event]?.types;
              return types && !types.some((t) => sourceEvents.includes(t));
            })
          );
        })
        .sort();
      expect(nonVerifying).toEqual([
        'landing-automation.yml',
        'pr-ci-supersession.yml',
      ]);
      expect([...NON_VERIFYING_PR_WORKFLOWS].sort()).toEqual(nonVerifying);
    });
  });

  it('measures last and first queue entry to merge, counting re-entries and PRs without queue or merge events', () => {
    // Timeline event shapes and second-level ordering from real PRs: GitHub
    // logs the queue removal that accompanies a merge at the same second
    // (4906, 4876) or one second before it (4879).
    const event = (name: string, iso: string, login = 'author') => ({
      event: name,
      created_at: iso,
      actor: { login, type: login.endsWith('[bot]') ? 'Bot' : 'User' },
    });
    const day = (time: string) => `2026-11-13T${time}Z`;
    const added = (time: string) => event('added_to_merge_queue', day(time));
    const merged = (time: string) => event('merged', day(time));
    const removed = (time: string) =>
      event('removed_from_merge_queue', day(time), 'github-merge-queue[bot]');
    const timelines = {
      4906: [added('11:20:25'), merged('15:35:38'), removed('15:35:38')],
      4879: [added('21:47:54'), removed('22:33:12'), merged('22:33:13')],
      4876: [
        added('09:36:21'),
        removed('13:59:56'),
        added('17:02:02'),
        merged('18:58:31'),
        removed('18:58:31'),
      ],
      // Queued, removed by the bot, then merged three days later by bypass.
      3301: [
        added('00:00:00'),
        removed('00:30:00'),
        event('merged', '2026-11-16T00:00:00Z'),
      ],
      3203: [merged('10:00:00')],
      3204: [added('10:00:00')],
      3205: [added('10:00:00'), merged('10:20:00'), added('10:30:00')],
    };
    expect(
      landingLatency(
        [4906, 4879, 4876, 3301, 3203, 3204, 3205, 4906],
        timelines,
      ),
    ).toEqual({
      merged: 7,
      measured: 4,
      notQueuedAtMerge: 2,
      missingMergeEvent: 1,
      multipleEntries: 1,
      // 20, 45:19, 1:56:29 and 4:15:13 from the last live entry.
      lastEntryToMergeMinutes: { count: 4, median: 116.48, p90: 255.22 },
      // 4876's first entry is 9:22:10 before its merge.
      firstEntryToMergeMinutes: { count: 4, median: 255.22, p90: 562.17 },
    });
  });

  it('reports cost per landing as null with zero or unavailable landings instead of dividing by zero', () => {
    const lanes = laneMetrics([], [], at(60), at(0));
    expect(costPerLanding(lanes, 1.5, [])).toMatchObject({
      landings: 0,
      runnerHoursPerLanding: null,
    });
    expect(costPerLanding(lanes, 1.5, null)).toMatchObject({
      landings: null,
      runnerHoursPerLanding: null,
    });
    expect(costPerLanding(lanes, 1.5, [1, 2, 3, 3])).toMatchObject({
      landings: 4,
      runnerHoursPerLanding: 0.38,
    });
    const snapshot = buildSnapshot({ ...emptyData(), landings: [] }, options);
    expect(snapshot.costPerLanding.runnerHoursPerLanding).toBeNull();
    expect(renderSnapshot(snapshot)).toContain(
      '| Landed PRs / runner-hours per landing | 0 / n/a |',
    );
    expect(renderHistory([snapshot])).toContain('| n/a | n/a / n/a | n/a |');
  });

  it('counts landings by merged_at in the half-open window, not by commit date, fetching each landed timeline once', async () => {
    // A queue squash commit dated inside the window whose PR merged later
    // must not count; the search result decides.
    const log = '\x1efeat: queued earlier (#3299)\n\nM\tscripts/a.mjs\n';
    // GitHub search/issues item shape for a merged pull request.
    const item = (number: number, mergedAt: string) => ({
      number,
      state: 'closed',
      closed_at: mergedAt,
      pull_request: { merged_at: mergedAt },
    });
    const search = (items: unknown[], extra = {}) => ({
      total_count: items.length,
      incomplete_results: false,
      items,
      ...extra,
    });
    const git = async (_exe: string, args: string[]) =>
      args[0] === 'remote'
        ? 'git@github.com:kontourai/station.git'
        : args[0] === 'rev-parse'
          ? 'false'
          : log;
    const calls: string[] = [];
    const data = await collectHealth(
      options,
      async (endpoint: string) => {
        calls.push(endpoint);
        if (endpoint.includes('/actions/runs?'))
          return { total_count: 0, workflow_runs: [] };
        if (endpoint.startsWith('search/issues?'))
          return search([
            item(3302, at(59)),
            item(3301, at(10)),
            item(3301, at(10)),
            // Search ranges are inclusive; the window end is not.
            item(3303, at(60)),
          ]);
        if (endpoint.includes('/issues/3301/timeline'))
          return [
            { event: 'added_to_merge_queue', created_at: at(0) },
            { event: 'merged', created_at: at(10) },
          ];
        if (endpoint.includes('/issues/3302/timeline'))
          return [
            { event: 'added_to_merge_queue', created_at: at(9) },
            { event: 'merged', created_at: at(59) },
          ];
        // Answered so that counting 3303 fails on `landings`, not on a call.
        if (endpoint.includes('/issues/3303/timeline'))
          return [
            { event: 'added_to_merge_queue', created_at: at(50) },
            { event: 'merged', created_at: at(60) },
          ];
        throw new Error(`Unexpected REST call ${endpoint}`);
      },
      git,
    );
    expect(data.reasons).toEqual([]);
    expect(data.landings).toEqual([3301, 3302]);
    expect(calls.filter((c) => c.startsWith('search/'))).toEqual([
      `search/issues?q=${encodeURIComponent('repo:kontourai/station is:pr is:merged merged:2026-10-01T00:00:00Z..2026-10-01T01:00:00Z')}&per_page=100&page=1`,
    ]);
    expect(calls.filter((c) => c.includes('/timeline'))).toEqual([
      'repos/kontourai/station/issues/3301/timeline?per_page=100&page=1',
      'repos/kontourai/station/issues/3302/timeline?per_page=100&page=1',
    ]);
    const snapshot = buildSnapshot(data, options);
    expect(snapshot.costPerLanding.landings).toBe(2);
    expect(snapshot.landingLatency.lastEntryToMergeMinutes).toEqual({
      count: 2,
      median: 50,
      p90: 50,
    });
    for (const [response, reason] of [
      [
        search([item(3301, at(10))], { incomplete_results: true }),
        'Merged pull request search returned incomplete results',
      ],
      [
        search([item(3301, at(10))], { total_count: 1001 }),
        'Merged pull request search cap (1000)',
      ],
      [
        { message: 'Validation Failed' },
        'Invalid merged pull request search response',
      ],
      [
        search([item(3301, at(10)), { number: 3304, pull_request: {} }]),
        'Merged pull request search item #3304 has no merged_at',
      ],
    ] as const) {
      const failed = await collectHealth(
        options,
        async (endpoint: string) => {
          if (endpoint.includes('/actions/runs?'))
            return { total_count: 0, workflow_runs: [] };
          if (endpoint.startsWith('search/issues?')) return response;
          throw new Error(`Unexpected REST call ${endpoint}`);
        },
        git,
      );
      expect(failed.reasons).toHaveLength(1);
      expect(failed.reasons[0]).toContain(reason);
      expect(failed.landings).toBeNull();
      expect(buildSnapshot(failed, options)).toMatchObject({
        incomplete: true,
        costPerLanding: { landings: null, runnerHoursPerLanding: null },
      });
    }
    // Every landed PR's timeline needs a merge event, or latency is partial.
    expect(
      buildSnapshot(
        { ...emptyData(), landings: [3301], timelines: { 3301: [] } },
        options,
      ).reasons,
    ).toEqual(['window includes 1 merged PRs without a timeline merge event']);
  });

  it('keeps a busy-window comment under the GitHub limit and parseable by history', () => {
    expect(COMMENT_LIMIT).toBe(65_536);
    // 40 lanes per event across three events, each with long realistic names,
    // and a unique-catch row for every PR lane.
    const runs: ReturnType<typeof run>[] = [];
    const jobs: ReturnType<typeof job>[] = [];
    let id = 0;
    for (const [e, event] of ['pull_request', 'merge_group', 'push'].entries())
      for (let i = 0; i < 40; i++) {
        id++;
        runs.push(
          flow(id, `workflow-with-a-long-file-name-${i}.yml`, event, {
            head_sha: `${i}`.padStart(40, '0'),
          }),
        );
        jobs.push(
          leg(
            id,
            `${id}:1`,
            `A long descriptive job name for lane ${String.fromCharCode(65 + i)} on ${event}`,
            {
              started_at: at(e),
              completed_at: at(e + i + 1),
              conclusion: i % 3 ? 'success' : 'failure',
            },
          ),
        );
      }
    const snapshot = buildSnapshot({ ...emptyData(), runs, jobs }, options);
    expect(snapshot.lanes.rows).toHaveLength(25);
    expect(snapshot.lanes.other).toMatchObject({ lanes: 95 });
    expect(snapshot.uniqueCatch.rows).toHaveLength(25);
    expect(snapshot.uniqueCatch.omittedLanes).toBe(15);
    const comment = snapshotComment(snapshot);
    expect(comment.length).toBeLessThanOrEqual(65_536);
    expect(comment).toContain('```json\n{\n  "schema"');
    expect(readHistory([{ body: comment }])).toEqual([snapshot]);
    // Without the cap the same window would not fit in one comment.
    const uncapped = {
      ...snapshot,
      lanes: laneMetrics(runs, jobs, options.until, options.since, Infinity),
      uniqueCatch: uniqueCatchMetrics(runs, jobs, Infinity),
    };
    expect(JSON.stringify(uncapped, null, 2).length).toBeGreaterThan(65_536);
  });

  it('prints the measured snapshot before recording, so a refused comment keeps the evidence and exits nonzero', async () => {
    const recordOptions = {
      ...options,
      json: true,
      record: true,
      issue: '3101',
    };
    const order: string[] = [];
    let printed = '';
    const warnings: string[] = [];
    // Real collected data whose comment is too large for GitHub.
    const collect = async () => ({
      ...emptyData(),
      reasons: [],
      runs: [],
      jobs: [],
      ledger: { ...ledgerMetrics(''), note: 'x'.repeat(70_000) },
    });
    const posted: string[] = [];
    const code = await reportSnapshot(recordOptions, {
      collect,
      post: async (body: string) => {
        order.push('post');
        posted.push(body);
      },
      print: (text: string) => {
        order.push('print');
        printed = text;
      },
      warn: (text: string) => warnings.push(text),
    });
    expect(code).toBe(1);
    expect(order).toEqual(['print']);
    expect(posted).toEqual([]);
    expect(JSON.parse(printed)).toMatchObject({
      schema: 'station-ci-health/v1',
      incomplete: false,
    });
    expect(warnings).toEqual([
      expect.stringMatching(
        /^Recording failed: CI health comment is \d+ characters; GitHub accepts 65536$/,
      ),
    ]);
    // A failed POST also keeps the printed snapshot and exits nonzero.
    const failedPost = await reportSnapshot(recordOptions, {
      collect: async () => emptyData(),
      post: async () => {
        order.push('post');
        throw new Error('gh: Server Error (HTTP 502)');
      },
      print: () => order.push('print'),
      warn: (text: string) => warnings.push(text),
    });
    expect(failedPost).toBe(1);
    expect(order.slice(1)).toEqual(['print', 'post']);
    expect(warnings[1]).toBe('Recording failed: gh: Server Error (HTTP 502)');
    // A complete snapshot that records successfully exits zero.
    expect(
      await reportSnapshot(recordOptions, {
        collect: async () => emptyData(),
        post: async () => undefined,
        print: () => undefined,
      }),
    ).toBe(0);
  });

  it('falls back to unindented JSON for an oversized snapshot and refuses one that cannot fit', () => {
    const snapshot = buildSnapshot(emptyData(), options);
    const wide = {
      ...snapshot,
      reasons: Array.from({ length: 3800 }, (_, i) => `reason ${i}`),
    };
    expect(JSON.stringify(wide, null, 2).length).toBeGreaterThan(65_536);
    const comment = snapshotComment(wide);
    expect(comment.length).toBeLessThanOrEqual(65_536);
    expect(readHistory([{ body: comment }])).toEqual([wide]);
    expect(() =>
      snapshotComment({ ...snapshot, reasons: ['x'.repeat(70_000)] }),
    ).toThrow('GitHub accepts 65536');
  });

  it('parses snapshots recorded before the lane ledger and shows their new trend columns as unavailable', () => {
    const current = buildSnapshot(
      {
        ...emptyData(),
        landings: [1, 2, 3],
        timelines: {
          1: [entry, removal, merge, { ...entry, created_at: at(2) }],
          2: [entry, merge],
          3: [merge],
        },
      },
      options,
    );
    const {
      lanes: _lanes,
      uniqueCatch: _catch,
      costPerLanding: _cost,
      landingLatency: _latency,
      ...legacy
    } = { ...current, until: at(30) };
    const history = readHistory([
      { body: snapshotComment(legacy) },
      { body: snapshotComment(current) },
    ]);
    expect(history).toEqual([legacy, current]);
    const table = renderHistory(history);
    expect(table).toContain(
      '| Runner-h per landing | Last entry to merge min median / p90 | Cancelled-run share |',
    );
    expect(table.split('\n')[2]).toContain(
      '| n/a (legacy snapshot) | n/a (legacy snapshot) | n/a (legacy snapshot) |',
    );
    expect(table.split('\n')[3]).toContain(
      '| 0 | 10 / 10 | n/a | 50% | 28 / 28 |',
    );
  });
});

describe('stuck runs', () => {
  // A re-run keeps its first attempt's created_at; only run_started_at says
  // when this attempt began.
  it('judges a job-less run by when its current attempt started', () => {
    const collectedAt = at(12 * 60);
    const queued = run(9, {
      status: 'queued',
      conclusion: null,
      created_at: at(0),
    });
    const snapshot = (runs: object[]) =>
      buildSnapshot({ ...emptyData(), collectedAt, runs }, options).stuck;
    expect(snapshot([queued]).runs).toBe(1);
    expect(snapshot([{ ...queued, run_started_at: at(11 * 60) }]).runs).toBe(0);
    expect(snapshot([{ ...queued, run_started_at: at(5 * 60) }]).runs).toBe(1);
  });
});
