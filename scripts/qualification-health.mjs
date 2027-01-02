#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { PORTABLE_SERVER_TARGETS } from '../packages/shared/src/portable-server-targets.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import {
  FAILED_SOURCE_WINDOW_MS,
  github,
  listGithub,
} from './qualification-evidence.mjs';
import {
  describeSignal,
  qualificationFailureSignal,
  signalMode,
} from './qualification-failure-signal.mjs';
import {
  corpusExecuted,
  QUALIFICATION_GATE_JOB,
} from './qualification-repair.mjs';

const KNOWN_ONLY_MARKER =
  /<!-- station-qualification-known-only:(\{[^\n]*\}) -->/;

/** Whether a completed run executed its qualification corpus. */
function executedRun(item) {
  return (
    item.run.status === 'completed' &&
    item.jobs.some(
      (job) =>
        job.name.startsWith('qualification / ') &&
        job.name !== 'qualification / resolve' &&
        job.name !== QUALIFICATION_GATE_JOB,
    ) &&
    corpusExecuted(item.jobs)
  );
}

/**
 * The run whose failure manifests the workflow downloads before classifying:
 * the newest completed canonical run that executed its corpus, when its gate
 * did not pass. Empty when there is nothing red to classify.
 */
export async function selectRunToClassify(env = process.env) {
  const since = new Date(Date.now() - 48 * HOUR).toISOString();
  const runs = (
    await listGithub(
      `actions/workflows/main-qualification.yml/runs?branch=main&created=${encodeURIComponent(`>=${since}`)}`,
      'workflow_runs',
      { env },
    )
  )
    .filter(
      (run) =>
        run.path === '.github/workflows/main-qualification.yml' &&
        run.head_repository?.full_name === env.GITHUB_REPOSITORY &&
        run.head_branch === 'main' &&
        run.status === 'completed',
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const run of runs) {
    const jobs = await listGithub(`actions/runs/${run.id}/jobs`, 'jobs', {
      env,
    });
    if (!executedRun({ run, jobs })) continue;
    const gate = jobs.find((job) => job.name === QUALIFICATION_GATE_JOB);
    return gate?.conclusion === 'success' ? '' : String(run.id);
  }
  return '';
}

const TITLE = 'Main qualification health';
const HOUR = 60 * 60_000;
const DELIVERY_LEGS = ['native', 'cli', 'validation'];
const VALIDATION_JOB_PREFIX = 'delivery-validation / ';
const VALIDATION_FAMILIES = ['install', 'native', 'desktop', 'ecosystem'];
const PORTABLE_PREFIX = `${VALIDATION_JOB_PREFIX}portable / `;
const NIGHTLY_REPLACEMENTS = new Set([
  `${PORTABLE_PREFIX}Replace and smoke darwin-arm64`,
  `${PORTABLE_PREFIX}Replace and smoke darwin-x64`,
]);
const NIGHTLY_LIVE_STATES = new Set([
  'queued',
  'pending',
  'waiting',
  'requested',
  'in_progress',
]);
const NIGHTLY_TERMINAL_RESULTS = new Set([
  'success',
  'failure',
  'cancelled',
  'timed_out',
  'skipped',
  'neutral',
  'action_required',
  'startup_failure',
  'stale',
]);

/**
 * Jobs whose failure is the CLI leg's: the npm publish itself, and the job
 * that records its ledger row when the native cohort did not (a ledger
 * failure in the publish job counted as the CLI leg before it moved out).
 */
const CLI_LEG_JOBS = Object.freeze([
  '3 · Publish CLI to npm nightly',
  '4 · Record the CLI ship the cohort did not',
]);

function cliLegJob(name) {
  return CLI_LEG_JOBS.some((suffix) => name.endsWith(suffix));
}

function publishedLeg(jobs, leg) {
  return jobs.some(
    (job) =>
      job.status === 'completed' &&
      job.conclusion === 'success' &&
      (leg === 'native'
        ? job.name.endsWith(
            '3 · Publish native cohort / Record ledger and markers',
          )
        : job.name.endsWith('3 · Publish CLI to npm nightly') &&
          job.steps?.some(
            (step) =>
              step.name ===
                'Bind the published CLI receipt to npm registry provenance' &&
              step.status === 'completed' &&
              step.conclusion === 'success',
          )),
  );
}

function passedDeliveryValidation(item) {
  if (!item.passed || item.run.conclusion !== 'success') return false;
  const jobs = item.jobs.filter((job) =>
    job.name.startsWith(VALIDATION_JOB_PREFIX),
  );
  return (
    // Only Nightly can replace a lost Mac. Its two dormant jobs are
    // expected skips here and never count as evidence for an archive.
    jobs.every(
      (job) =>
        job.status === 'completed' &&
        job.conclusion ===
          (NIGHTLY_REPLACEMENTS.has(job.name) ? 'skipped' : 'success'),
    ) &&
    PORTABLE_SERVER_TARGETS.every(({ os, arch }) =>
      jobs.some(
        (job) => job.name === `${PORTABLE_PREFIX}Build and smoke ${os}-${arch}`,
      ),
    ) &&
    VALIDATION_FAMILIES.every((family) =>
      jobs.some((job) =>
        job.name.startsWith(`${VALIDATION_JOB_PREFIX}${family} / `),
      ),
    )
  );
}

/**
 * Observe qualification without starting a run or retrying a repair.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {number | (() => number)} [clock] A live clock, or a fixed observation time.
 */
export async function checkQualificationHealth(
  env = process.env,
  clock = Date.now,
  { root = process.cwd() } = {},
) {
  const currentTime = typeof clock === 'function' ? clock : () => clock;
  const options = { env };
  const issues = await listGithub(
    'issues?state=all&labels=bug,P1',
    null,
    options,
  );
  const issue = issues.find(
    (item) =>
      !item.pull_request &&
      item.title === TITLE &&
      item.user?.login === 'github-actions[bot]',
  );
  const marker = /<!-- station-qualification-health:(\{[^\n]*\}) -->/.exec(
    issue?.state === 'open' ? issue.body : '',
  );
  const retained = marker ? JSON.parse(marker[1]) : null;
  if (
    retained &&
    (!Array.isArray(retained.failures) ||
      retained.failures.some(
        (failure) =>
          !Number.isSafeInteger(failure.id) ||
          failure.id <= 0 ||
          !Number.isFinite(Date.parse(failure.at)) ||
          !Array.isArray(failure.legs) ||
          !failure.legs.length ||
          failure.legs.some((leg) => !DELIVERY_LEGS.includes(leg)),
      ))
  )
    throw new Error('Invalid retained delivery incident');
  if (
    retained?.stalled !== undefined &&
    (!Array.isArray(retained.stalled) ||
      retained.stalled.some(
        (item) =>
          !Number.isSafeInteger(item.id) ||
          item.id <= 0 ||
          !Number.isSafeInteger(item.attempt) ||
          item.attempt <= 0 ||
          !/^[0-9a-f]{40}$/.test(item.sourceSha ?? ''),
      ) ||
      new Set(retained.stalled.map((item) => item.id)).size !==
        retained.stalled.length)
  )
    throw new Error('Invalid retained Nightly identity');

  const since = new Date(currentTime() - 48 * HOUR).toISOString();
  const runs = (
    await listGithub(
      `actions/workflows/main-qualification.yml/runs?branch=main&created=${encodeURIComponent(`>=${since}`)}`,
      'workflow_runs',
      options,
    )
  )
    .filter(
      (run) =>
        run.path === '.github/workflows/main-qualification.yml' &&
        run.head_repository?.full_name === env.GITHUB_REPOSITORY &&
        run.head_branch === 'main' &&
        ['push', 'schedule', 'workflow_dispatch'].includes(run.event),
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const observed = [];
  for (const run of runs) {
    const now = currentTime();
    if (
      !Number.isSafeInteger(run.id) ||
      !/^[0-9a-f]{40}$/.test(run.head_sha) ||
      !Number.isFinite(Date.parse(run.created_at)) ||
      Date.parse(run.created_at) > now
    )
      throw new Error('Invalid canonical qualification run');
    const jobs = await listGithub(
      `actions/runs/${run.id}/jobs`,
      'jobs',
      options,
    );
    const observedAt = currentTime();
    const gates = jobs.filter((job) => job.name === QUALIFICATION_GATE_JOB);
    const gate = gates.length === 1 ? gates[0] : null;
    const starts = jobs
      .filter(
        (job) => job.name.startsWith('qualification / ') && job.started_at,
      )
      .map((job) => Date.parse(job.started_at));
    if (starts.some((at) => !Number.isFinite(at) || at > observedAt))
      throw new Error('Invalid qualification job start');
    const passed =
      gate?.conclusion === 'success' && gate.status === 'completed';
    const completed = passed ? Date.parse(gate.completed_at) : null;
    if (passed && (!Number.isFinite(completed) || completed > observedAt))
      throw new Error('Invalid qualification completion');
    observed.push({
      run,
      passed,
      completed,
      started: starts.length ? Math.min(...starts) : null,
      jobs,
    });
  }
  const latest = observed[0];
  const recentNightly = await listGithub(
    `actions/workflows/nightly.yml/runs?branch=main&created=${encodeURIComponent(`>=${since}`)}`,
    'workflow_runs',
    options,
  );
  // Live work must not age out of the completed-history lookback.
  const liveNightly = await Promise.all(
    [...NIGHTLY_LIVE_STATES].map((status) =>
      listGithub(
        `actions/workflows/nightly.yml/runs?branch=main&status=${status}`,
        'workflow_runs',
        options,
      ),
    ),
  );
  const retainedNightly = await Promise.all(
    (retained?.stalled ?? []).map(async (item) => {
      const current = await github(`actions/runs/${item.id}`, options);
      if (
        current.id !== item.id ||
        current.head_sha !== item.sourceSha ||
        current.run_attempt !== item.attempt ||
        current.path !== '.github/workflows/nightly.yml' ||
        current.head_repository?.full_name !== env.GITHUB_REPOSITORY ||
        current.head_branch !== 'main' ||
        !['schedule', 'workflow_dispatch'].includes(current.event)
      )
        throw new Error('Retained Nightly identity changed');
      return current;
    }),
  );
  const nightlyRuns = [
    ...recentNightly,
    ...liveNightly.flat(),
    ...retainedNightly,
  ].filter(
    (run) =>
      run.path === '.github/workflows/nightly.yml' &&
      run.head_repository?.full_name === env.GITHUB_REPOSITORY &&
      run.head_branch === 'main' &&
      ['schedule', 'workflow_dispatch'].includes(run.event),
  );
  const canonicalNightly = new Map();
  for (const run of nightlyRuns) {
    const now = currentTime();
    const created = Date.parse(run.created_at);
    const updated = Date.parse(run.updated_at);
    if (
      !Number.isSafeInteger(run.id) ||
      run.id <= 0 ||
      !/^[0-9a-f]{40}$/.test(run.head_sha ?? '') ||
      !Number.isSafeInteger(run.run_attempt) ||
      run.run_attempt <= 0 ||
      !Number.isFinite(created) ||
      created > now ||
      !Number.isFinite(updated) ||
      updated < created ||
      updated > now ||
      (run.status === 'completed'
        ? !NIGHTLY_TERMINAL_RESULTS.has(run.conclusion)
        : !NIGHTLY_LIVE_STATES.has(run.status) || run.conclusion !== null)
    )
      throw new Error('Invalid canonical Nightly run');
    const previous = canonicalNightly.get(run.id);
    if (previous) {
      const identity = (item) =>
        JSON.stringify([
          item.id,
          item.run_attempt,
          item.head_sha,
          item.head_repository?.full_name,
          item.head_branch,
          item.path,
          item.event,
          item.created_at,
        ]);
      if (
        identity(previous) !== identity(run) ||
        (previous.updated_at === run.updated_at &&
          (previous.status !== run.status ||
            previous.conclusion !== run.conclusion))
      )
        throw new Error('Inconsistent Nightly run inventory');
      if (Date.parse(previous.updated_at) >= updated) continue;
    }
    canonicalNightly.set(run.id, run);
  }
  const nightlyObserved = [];
  for (const run of canonicalNightly.values()) {
    const created = Date.parse(run.created_at);
    const jobs = await listGithub(
      `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`,
      'jobs',
      options,
    );
    if (
      jobs.some(
        (job) =>
          job.run_id !== run.id ||
          job.run_attempt !== run.run_attempt ||
          job.head_sha !== run.head_sha,
      )
    )
      throw new Error('Invalid Nightly current-attempt job identity');
    const observedAt = currentTime();
    const sourceGate = jobs.filter(
      (job) => job.name === '1 · Source gate (lint, typecheck, browser smoke)',
    );
    if (sourceGate.length > 1) throw new Error('Ambiguous Nightly source gate');
    const passed =
      sourceGate.length === 1 &&
      sourceGate[0].status === 'completed' &&
      sourceGate[0].conclusion === 'success';
    if (
      passed &&
      (!Number.isFinite(Date.parse(sourceGate[0].completed_at)) ||
        Date.parse(sourceGate[0].completed_at) > observedAt)
    )
      throw new Error('Invalid Nightly source completion');
    nightlyObserved.push({ run, jobs, passed, created });
  }
  const now = currentTime();
  const recoveries = nightlyObserved.filter(
    (item) => item.run.status === 'completed',
  );
  const latestScheduled = nightlyObserved
    .filter((item) => item.run.event === 'schedule')
    .sort((a, b) => b.created - a.created)[0];
  const overdueNightly = nightlyObserved.filter(
    (item) =>
      NIGHTLY_LIVE_STATES.has(item.run.status) && now - item.created > 6 * HOUR,
  );
  const retainedIds = new Set((retained?.stalled ?? []).map((item) => item.id));
  const terminalSourceCandidates = recoveries.filter(
    (item) =>
      retainedIds.has(item.run.id) &&
      item.run.conclusion !== 'success' &&
      !item.passed,
  );
  const sourceRecoveries = new Map();
  for (const item of terminalSourceCandidates) {
    const recovery = recoveries.find(
      (later) =>
        later.run.conclusion === 'success' &&
        later.passed &&
        later.created > Date.parse(item.run.updated_at) &&
        later.jobs.some(
          (job) =>
            job.name === '1 · Source gate (lint, typecheck, browser smoke)' &&
            Date.parse(job.completed_at) > Date.parse(item.run.updated_at),
        ) &&
        (publishedLeg(later.jobs, 'native') || publishedLeg(later.jobs, 'cli')),
    );
    if (recovery) sourceRecoveries.set(item.run.id, recovery);
  }
  const terminalSourceFailures = terminalSourceCandidates.filter(
    (item) => !sourceRecoveries.has(item.run.id),
  );
  const sourceRecoveryNotes = [...sourceRecoveries].map(
    ([id, recovery]) =>
      `Retained Nightly source failure https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/${id} recovered by successful source verification and publication in https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/${recovery.run.id}, source \`${recovery.run.head_sha}\`.`,
  );
  const stalled = [...overdueNightly, ...terminalSourceFailures].map(
    (item) => ({
      id: item.run.id,
      sourceSha: item.run.head_sha,
      attempt: item.run.run_attempt,
    }),
  );
  const validationRunIds = new Set(
    observed
      .filter(
        ({ run, jobs }) =>
          run.event !== 'push' &&
          jobs.some(
            (job) =>
              job.name === 'delivery-validation' ||
              job.name.startsWith(VALIDATION_JOB_PREFIX),
          ),
      )
      .map(({ run }) => run.id),
  );
  const failures = [...observed, ...recoveries]
    .filter(
      (item) =>
        item.passed &&
        item.run.status === 'completed' &&
        item.run.conclusion !== 'success',
    )
    .map((item) => {
      const failed = item.jobs.filter((job) =>
        ['failure', 'timed_out', 'cancelled'].includes(job.conclusion),
      );
      const cli = failed.some((job) => cliLegJob(job.name));
      const native = failed.some((job) => !cliLegJob(job.name));
      return {
        id: item.run.id,
        at: item.run.updated_at,
        legs: validationRunIds.has(item.run.id)
          ? ['validation']
          : [...(native || !cli ? ['native'] : []), ...(cli ? ['cli'] : [])],
      };
    });
  if (failures.some((item) => !Number.isFinite(Date.parse(item.at))))
    throw new Error('Invalid failed delivery timestamp');
  // Older markers attributed these runs to publication. Reclassify IDs for
  // which the canonical qualification run still supplies job evidence.
  const retainedFailures = (retained?.failures ?? []).map((failure) =>
    validationRunIds.has(failure.id)
      ? { ...failure, legs: ['validation'] }
      : failure,
  );
  const incidents = [...failures, ...retainedFailures];
  const completedDeliveries = [...observed, ...recoveries].filter(
    (item) => item.run.status === 'completed',
  );
  const pending = [];
  for (const leg of DELIVERY_LEGS) {
    const failed = incidents
      .filter((failure) => failure.legs.includes(leg))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    if (!failed) continue;
    const recovered = completedDeliveries.some(
      (item) =>
        Number.isFinite(Date.parse(item.run.updated_at)) &&
        Date.parse(item.run.updated_at) <= now &&
        Date.parse(item.run.updated_at) > Date.parse(failed.at) &&
        (leg === 'validation'
          ? validationRunIds.has(item.run.id) && passedDeliveryValidation(item)
          : publishedLeg(item.jobs, leg)),
    );
    if (!recovered) pending.push({ ...failed, legs: [leg] });
  }
  const pendingNightly = pending.filter(
    (failure) => failure.legs[0] !== 'validation',
  );
  const pendingValidation = pending.find(
    (failure) => failure.legs[0] === 'validation',
  );
  const green = observed
    .filter((item) => item.passed)
    .sort((a, b) => b.completed - a.completed)[0];
  const started = observed
    .filter((item) => item.started !== null)
    .sort((a, b) => b.started - a.started)[0];
  // The failure signal for the newest executed red run. The workflow
  // downloads that run's manifests first (QUALIFICATION_CLASSIFY_RUN names
  // it); manifests fetched for any other run cannot explain this one.
  const mode = signalMode(env.STATION_QUALIFICATION_SIGNAL);
  const latestExecuted = observed.find(executedRun);
  let signal = null;
  if (latestExecuted && !latestExecuted.passed) {
    const classified = env.QUALIFICATION_CLASSIFY_RUN;
    signal =
      classified && classified !== String(latestExecuted.run.id)
        ? {
            known: [],
            fresh: [
              {
                job: latestExecuted.run.html_url,
                failure: 'qualification',
                reason: `failure manifests were downloaded for run ${classified}, not this run`,
              },
            ],
            removable: [],
            knownOnly: false,
          }
        : await qualificationFailureSignal(
            latestExecuted.run,
            latestExecuted.jobs,
            { env, root },
          );
  }
  const previousKnownOnly = KNOWN_ONLY_MARKER.exec(
    issue?.state === 'open' ? issue.body : '',
  );
  let knownOnlySince = null;
  if (signal?.knownOnly) {
    try {
      const kept = previousKnownOnly ? JSON.parse(previousKnownOnly[1]) : null;
      if (
        Number.isSafeInteger(kept?.runId) &&
        Number.isFinite(Date.parse(kept?.at))
      )
        knownOnlySince = { runId: kept.runId, at: kept.at };
    } catch {}
    knownOnlySince ??= {
      runId: latestExecuted.run.id,
      at: latestExecuted.run.updated_at,
    };
  }
  const owners = signal
    ? [...new Set(signal.known.map((item) => item.issue))]
        .sort((a, b) => a - b)
        .map((issue) => `#${issue}`)
        .join(', ')
    : '';
  const knownOnlyLine = knownOnlySince
    ? `Main qualification has been red only on known failures since ${knownOnlySince.at} (run https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/${knownOnlySince.runId}), owned by open issues ${owners}. Release qualification stays blocked.`
    : null;
  // Enforcement alone may change what alerts; report mode only adds text.
  const enforceKnownOnly =
    mode === 'enforce' &&
    signal?.knownOnly &&
    now - Date.parse(latestExecuted.run.updated_at) <= FAILED_SOURCE_WINDOW_MS;
  const reasons = [];
  if (!started || now - started.started > 8 * HOUR)
    reasons.push(
      'No qualification job has started within 8 hours (conservative start freshness bound).',
    );
  if (!green || now - green.completed > 14 * HOUR)
    reasons.push(
      enforceKnownOnly
        ? knownOnlyLine
        : 'No successful source qualification within 14 hours (conservative successful-source freshness bound).',
    );
  if (mode === 'enforce' && signal && !signal.knownOnly)
    reasons.push(
      `New qualification failure in ${latestExecuted.run.html_url}: ${signal.fresh
        .slice(0, 5)
        .map((item) => `${item.failure} (${item.reason})`)
        .join(
          '; ',
        )}${signal.fresh.length > 5 ? `; and ${signal.fresh.length - 5} more` : ''}.`,
    );
  if (
    observed.some(
      (item) =>
        !item.passed &&
        item.run.status !== 'completed' &&
        now - Date.parse(item.run.created_at) > 3 * HOUR,
    )
  )
    reasons.push(
      'The latest qualification has remained queued or running for more than 3 hours.',
    );
  if (!latestScheduled || now - latestScheduled.created > 4 * HOUR)
    reasons.push(
      'No scheduled Nightly request within 4 hours (schedule freshness bound; manual runs do not establish scheduled liveness).',
    );
  for (const item of overdueNightly)
    reasons.push(
      `Nightly ${item.passed ? 'delivery wait' : 'source admission/execution wait'} exceeds 6 hours: https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/${item.run.id}, source \`${item.run.head_sha}\`, attempt ${item.run.run_attempt}, status ${item.run.status}, requested ${item.run.created_at}, elapsed ${Math.floor((now - item.created) / 60_000)} minutes. This is an escalation bound, not a delivery guarantee.`,
    );
  for (const item of terminalSourceFailures)
    reasons.push(
      `Retained Nightly source attempt ended ${item.run.conclusion} without successful source verification: https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/${item.run.id}, source \`${item.run.head_sha}\`, attempt ${item.run.run_attempt}. A later cadence skip does not resolve this failure.`,
    );
  if (pendingNightly.length)
    reasons.push(
      'A source gate passed, but its Nightly decision or publication did not complete successfully.',
    );

  if (pendingValidation)
    reasons.push('Hosted delivery validation did not complete successfully.');
  const nightlyNeedsAttention =
    pendingNightly.length ||
    !latestScheduled ||
    now - latestScheduled.created > 4 * HOUR ||
    stalled.length > 0;
  const lines = [
    'Owner: repository release maintainers; failed-source repair remains in the **Main qualification repair** episode.',
    '',
    ...reasons.map((reason) => `- ${reason}`),
    ...sourceRecoveryNotes,
    '',
    latest
      ? `Latest run: ${latest.run.html_url} (${latest.run.status}; ${latest.run.conclusion || 'pending'}), source \`${latest.run.head_sha}\`.`
      : 'No canonical main qualification run found in the last 48 hours.',
    latestScheduled
      ? `Latest scheduled Nightly request: https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/${latestScheduled.run.id}, source \`${latestScheduled.run.head_sha}\`, created ${latestScheduled.run.created_at}.`
      : 'No canonical scheduled Nightly request found in the last 48 hours.',
    green
      ? `Latest passing gate: ${green.run.html_url}, source \`${green.run.head_sha}\`, completed ${new Date(green.completed).toISOString()}.`
      : 'No passing qualification gate found in the last 48 hours.',
    ...(signal
      ? [
          '',
          `Latest executed qualification: ${latestExecuted.run.html_url}, source \`${latestExecuted.run.head_sha}\`.`,
          ...(knownOnlyLine ? [knownOnlyLine] : []),
          ...describeSignal(signal, { mode }),
        ]
      : []),
    pendingNightly.length
      ? `Unresolved Nightly delivery: ${pendingNightly.map((failure) => `${failure.legs[0]} https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/${failure.id}`).join('; ')}. A later skipped publication does not resolve it.`
      : 'No failed Nightly delivery run found in the last 48 hours.',
    ...(pendingValidation
      ? [
          `Unresolved hosted delivery validation: https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/${pendingValidation.id}. A later complete delivery-validation run can resolve it.`,
        ]
      : []),
    '',
    overdueNightly.length
      ? 'Inspect and resolve the existing Nightly run owner before considering a manual dispatch; this observer neither cancels nor duplicates live work.'
      : 'Inspect runner availability, schedule delays, failing jobs and the existing repair episode. Review its previous attempt before authorizing another repair. Manual recovery: `gh workflow run ' +
        (nightlyNeedsAttention ? 'nightly.yml' : 'main-qualification.yml') +
        ' --repo ' +
        env.GITHUB_REPOSITORY +
        (nightlyNeedsAttention || pendingValidation
          ? ' --ref main`.'
          : ' --ref main -F force=true`.'),
    'This watchdog launches no tests, dispatches no runs and changes no publication authority. Nightly requires its exact-source usability gate; Beta and stable require full qualification.',
  ];
  if (reasons.length) {
    const body =
      lines.join('\n') +
      (pending.length || stalled.length
        ? `\n\n<!-- station-qualification-health:${JSON.stringify({ failures: pending, ...(stalled.length ? { stalled } : {}) })} -->`
        : '') +
      (knownOnlySince
        ? `\n\n<!-- station-qualification-known-only:${JSON.stringify(knownOnlySince)} -->`
        : '');
    if (issue?.state !== 'open' || issue.body !== body)
      await github(issue ? `issues/${issue.number}` : 'issues', {
        env,
        method: issue ? 'PATCH' : 'POST',
        body: { title: TITLE, body, state: 'open', labels: ['bug', 'P1'] },
      });
  } else if (issue?.state === 'open') {
    await github(`issues/${issue.number}`, {
      env,
      method: 'PATCH',
      body: { state: 'closed', state_reason: 'completed' },
    });
  }
  const summary = reasons.length
    ? lines.join('\n')
    : [
        `Main qualification is fresh: ${green.run.html_url}, source \`${green.run.head_sha}\`.`,
        ...sourceRecoveryNotes,
      ].join('\n');
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  return { healthy: reasons.length === 0, reasons, summary };
}

if (invokedDirectly(import.meta.url) && process.argv[2] === 'select-run') {
  selectRunToClassify()
    .then((runId) => {
      if (!process.env.GITHUB_OUTPUT)
        throw new Error('GITHUB_OUTPUT is required');
      appendFileSync(process.env.GITHUB_OUTPUT, `run_id=${runId}\n`);
      console.log(
        runId ? `Classifying run ${runId}` : 'No red run to classify',
      );
    })
    .catch((error) => {
      // A failed selection only means nothing is downloaded; the health check
      // that follows then reports every failed job as unexplained.
      console.error(error.message);
    });
} else if (invokedDirectly(import.meta.url)) {
  checkQualificationHealth()
    .then((result) => console.log(result.summary))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
