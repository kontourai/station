import { readFileSync } from 'node:fs';
import { fetchGitHubEvidence } from './lib/github-evidence-fetch.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const SOURCE_VERIFICATION_CONTEXT = 'Source verification policy';
/**
 * What a head needs to land without the merge queue. A name of its own, so
 * no commit from before it can carry a green one, and a ruleset that requires
 * it refuses a head without it. `Source verification policy` keeps meaning
 * "may enter the queue", where the queue runs the rest.
 */
export const LANDING_PROOF_CONTEXT = 'Landing proof';
const CI_PATH = '.github/workflows/ci.yml';
const PLATFORMS = [
  {
    file: 'windows-pr-verification.yml',
    name: 'PR: Windows',
    job: 'Windows PR portable floor',
    exclusionMarker: 'Confirm no Windows-specific inputs',
    // Runs with this step could shorten the floor and leave the rest to the
    // queue, so they are no landing proof.
    shortenedBy: 'Classify duplicate PR feedback',
  },
  {
    file: 'build-ios.yml',
    name: 'PR: iOS build',
    job: 'build-ios-verification',
    exclusionMarker: 'Confirm no native iOS inputs',
  },
];
// Every ci.yml run-name line that names metadata-only edits `PR metadata`;
// the second also names arming `PR armed` (STATION_PR_HEAVY_CHECKS).
const METADATA_RUN_NAMES = Object.freeze([
  "run-name: ${{ github.event_name == 'pull_request_target' && github.event.action == 'edited' && !github.event.changes.base && 'PR metadata' || 'Source verification' }}",
  "run-name: ${{ github.event_name == 'pull_request_target' && github.event.action == 'edited' && !github.event.changes.base && 'PR metadata' || github.event_name == 'pull_request_target' && github.event.action == 'auto_merge_enabled' && 'PR armed' || 'Source verification' }}",
]);
const SHA = /^[a-f0-9]{40}$/;
/**
 * #1706: the fast-checks aggregate runs this step only when it passed a plan
 * that deferred ci-fast or test-full. The jobs API reports step names and
 * conclusions, so the required status can say its green was provisional
 * without trusting an artifact. ci-workflow-governance pins the step.
 */
export const FAST_CHECKS_PROVISIONAL_STEP = 'Mark fast-checks provisional';
const PROVISIONAL_NOTE =
  ' (provisional: ci-fast/test-full deferred to full qualification)';
/**
 * The fast-checks aggregate runs exactly one of these (ci.yml): the first
 * when STATION_PR_HEAVY_CHECKS deferred the heavy checks on this run, the
 * second when they ran. A run carrying either name is verified only by the
 * second; a run carrying neither predates the switch and ran everything.
 */
export const HEAVY_DEFERRED_STEP = 'Record heavy checks deferred until armed';
export const HEAVY_RAN_STEP = 'Record heavy checks ran';
/**
 * ci.yml's fast-checks aggregate runs this step only after its job judged
 * every landing check present and passed in this one run. GitHub reports a
 * skipped required job as passed; this record is what makes the difference.
 */
/** The only two texts of a green `Landing proof`; others are not reused. */
export const LANDING_PROOF_TEXTS = Object.freeze({
  planned: 'Every landing check passed on this head',
  provisional: `Every landing check passed on this head${PROVISIONAL_NOTE}`,
});
export const LANDING_PROOF_STEP = 'Record complete landing proof';
const LANDING_INCOMPLETE =
  'This head has no run with every landing check; arm it, or merge main if it is older';
const FORK_LANDING =
  'A fork head lands through a reviewed maintainer branch (docs/guides/development.md)';
export const CHEAP_ONLY_DESCRIPTION =
  'Cheap checks passed; heavy checks run once armed (or add the full-checks label and re-run)';
/** ci.yml's run-name for `auto_merge_enabled`. */
const ARMED_RUN_NAME = 'PR armed';
const pending = (description) => ({ state: 'pending', description });
const failure = (description) => ({ state: 'failure', description });

function ownerIdentity(pr) {
  return JSON.stringify([
    pr.number,
    pr.user?.login,
    pr.base?.ref,
    pr.base?.sha,
    pr.base?.repo?.id,
    pr.head?.sha,
    pr.head?.ref,
    pr.head?.repo?.id,
  ]);
}

function associatedOwner(run, owner) {
  return (
    Array.isArray(run.pull_requests) &&
    run.pull_requests.find(
      (pr) =>
        pr.number === owner.number &&
        pr.base?.ref === owner.base?.ref &&
        pr.base?.repo?.id === owner.base?.repo?.id &&
        pr.head?.sha === owner.head?.sha &&
        pr.head?.ref === owner.head?.ref &&
        pr.head?.repo?.id === owner.head?.repo?.id &&
        SHA.test(pr.base?.sha ?? ''),
    )
  );
}

function proofJob(jobs, name) {
  const names = Array.isArray(name) ? name : [name];
  const matches = jobs.filter((job) => names.includes(job.name));
  if (matches.length > 1) throw new Error(`Ambiguous source proof: ${name}`);
  return matches[0];
}

// A skipped matrix can be reported before its display name expands.
const SKIPPED_STATICS = `fast-checks \${{ matrix.part }}`;

function proofRows(jobs) {
  return jobs
    .filter((job) =>
      [
        'fast-checks plan',
        'fast-checks statics',
        SKIPPED_STATICS,
        'fast-checks journeys',
        'fast-checks',
        'Fast checks execution',
        'Fork pull-request smoke',
      ].includes(job.name),
    )
    .map((job) => [
      job.id,
      job.name,
      job.status,
      job.conclusion,
      ...(['fast-checks', 'Fast checks execution'].includes(job.name)
        ? [
            Array.isArray(job.steps)
              ? {
                  inventory: 'present',
                  markers: job.steps
                    .filter((step) =>
                      [
                        FAST_CHECKS_PROVISIONAL_STEP,
                        HEAVY_RAN_STEP,
                        HEAVY_DEFERRED_STEP,
                        LANDING_PROOF_STEP,
                      ].includes(step?.name),
                    )
                    .map((step) => [
                      step.number ?? null,
                      step.name,
                      step.status,
                      step.conclusion,
                    ]),
                }
              : {
                  inventory: Object.hasOwn(job, 'steps')
                    ? 'non-array'
                    : 'absent',
                },
          ]
        : []),
    ]);
}

function jobState(job) {
  if (job?.status !== 'completed') return 'pending';
  if (job.conclusion === 'success') return 'success';
  if (job.conclusion === 'skipped') return 'skipped';
  if (
    [
      'failure',
      'cancelled',
      'timed_out',
      'action_required',
      'startup_failure',
      'stale',
    ].includes(job.conclusion)
  )
    return 'failure';
  return 'pending';
}

// A Mac lost before assignment can leave the whole run red (#7133).
// Recognize only the two recovered PR paths in build-ios.yml. The jobs
// endpoint calls the lost job cancelled even when needs says abandoned.
function iosRecoveryProof(jobs, markers) {
  const byName = new Map(jobs.map((job) => [job.name, job]));
  if (jobs.length !== 9 || byName.size !== jobs.length) return null;
  const skipped = (job) =>
    jobState(job) === 'skipped' &&
    Array.isArray(job.steps) &&
    !job.steps.length;
  const passed = (job, ...required) =>
    jobState(job) === 'success' &&
    Array.isArray(job.steps) &&
    job.steps.every((step) =>
      ['success', 'skipped'].includes(jobState(step)),
    ) &&
    required.every((name) => {
      const matches = job.steps.filter((step) => step.name === name);
      return matches.length === 1 && jobState(matches[0]) === 'success';
    });
  if (
    !skipped(byName.get('queue-verdict')) ||
    !passed(byName.get('classify'), 'Classify iOS verification inputs') ||
    markers.length !== 1 ||
    jobState(markers[0]) !== 'skipped' ||
    !passed(
      byName.get('build-ios-verification'),
      'Require one successful build or an explicit exclusion',
    )
  )
    return null;

  const attempts = [1, 2, 3].map((n) => byName.get(`iOS build attempt ${n}`));
  const confirmations = [
    'confirm-first',
    'confirm-second',
    'confirm-third',
  ].map((name) => byName.get(name));
  const winner = attempts.findIndex((job) => jobState(job) === 'success');
  if (winner < 1) return null;
  for (const [index, build] of attempts.entries()) {
    const confirmation = confirmations[index];
    if (index > winner) {
      if (!skipped(build) || !skipped(confirmation)) return null;
      continue;
    }
    if (
      !Array.isArray(build?.labels) ||
      build.labels.length !== 1 ||
      build.labels[0] !== 'macos-26'
    )
      return null;
    if (index === winner) {
      if (
        !passed(
          build,
          'Verify and package simulator artifact',
          'Prove the packaged WKWebView leaves startup',
        ) ||
        !Number.isSafeInteger(build.runner_id) ||
        build.runner_id <= 0 ||
        !skipped(confirmation)
      )
        return null;
    } else if (
      build.status !== 'completed' ||
      build.conclusion !== 'cancelled' ||
      ![0, null].includes(build.runner_id) ||
      !['', null].includes(build.runner_name) ||
      !Array.isArray(build.steps) ||
      build.steps.length !== 0 ||
      !passed(
        confirmation,
        'Require one cancelled Mac job with no runner or steps',
      )
    )
      return null;
  }
  // Bind each role to its job ID across the publisher's two snapshots.
  return [
    attempts[winner].id,
    attempts[winner].runner_id,
    ...attempts.map((job) => job.id),
    ...confirmations.map((job) => job.id),
    byName.get('queue-verdict').id,
  ];
}

const METADATA_AGGREGATE_NAMES = [
  'fast-checks (metadata only)',
  "github.event_name == 'pull_request_target' && github.event.action == 'edited' && !github.event.changes.base && 'fast-checks (metadata only)' || 'fast-checks'",
];

function isCompletedMetadata(jobs, run, trustedCancelledMetadata) {
  if (new Set(jobs.map((job) => job.name)).size !== jobs.length) return false;
  if (
    run.status !== 'completed' ||
    !(
      ['success', 'failure'].includes(run.conclusion) ||
      (trustedCancelledMetadata && run.conclusion === 'cancelled')
    )
  )
    return false;
  const aggregate = jobs.filter((job) =>
    METADATA_AGGREGATE_NAMES.includes(job.name),
  );
  const title = jobs.filter((job) =>
    ['PR title', 'PR title status publisher'].includes(job.name),
  );
  if (
    aggregate.length !== 1 ||
    jobState(aggregate[0]) !== 'skipped' ||
    title.length !== 1 ||
    title[0].status !== 'completed' ||
    (run.conclusion === 'cancelled' && title[0].conclusion !== 'cancelled') ||
    !(
      ['success', 'failure'].includes(title[0].conclusion) ||
      (trustedCancelledMetadata && title[0].conclusion === 'cancelled')
    )
  )
    return false;
  return jobs.every((job) => job === title[0] || jobState(job) === 'skipped');
}

/**
 * Null when the run predates the switch (neither marker step exists), else
 * the pending verdict unless the heavy checks demonstrably ran. A missing
 * step inventory never reads as verified.
 */
function heavyVerdict(aggregate) {
  const steps = aggregate?.steps;
  if (!Array.isArray(steps))
    return pending('Heavy-check evidence unavailable for the newest run');
  const marker = (name) => steps.filter((step) => step?.name === name);
  const ran = marker(HEAVY_RAN_STEP);
  const deferred = marker(HEAVY_DEFERRED_STEP);
  if (ran.length === 0 && deferred.length === 0) return null;
  if (
    ran.length === 1 &&
    ran[0].conclusion === 'success' &&
    deferred.every((step) => step.conclusion !== 'success')
  )
    return null;
  if (deferred.length === 1 && deferred[0].conclusion === 'success')
    return pending(CHEAP_ONLY_DESCRIPTION);
  return pending('Heavy-check evidence is incomplete for the newest run');
}

/**
 * A `PR armed` run whose `PR source admission` job has not completed (it is
 * queued, being evaluated, or skipped because the switch is off or the
 * candidate is a fork) has made no source decision, so it neither proves nor
 * refutes the head and the older runs decide. Ignoring it can never verify a
 * head that the older runs did not already verify.
 */
function uninformativeArmRun(run, jobs) {
  if (run.display_title !== ARMED_RUN_NAME) return false;
  return !jobs.some(
    (job) =>
      job?.name === 'PR source admission' &&
      job.status === 'completed' &&
      job.conclusion !== 'skipped',
  );
}

/** The aggregate recorded that this one run holds every landing check. */
function completeLandingRun(jobs) {
  const steps = proofJob(jobs, ['fast-checks', 'Fast checks execution'])?.steps;
  if (!Array.isArray(steps)) return false;
  const records = steps.filter((step) => step?.name === LANDING_PROOF_STEP);
  return records.length === 1 && records[0].conclusion === 'success';
}

/** Failure first, then pending, then success over all owners of one head. */
function combinedVerdict(verdicts, description) {
  return (
    verdicts.find((value) => value.state === 'failure') ??
    verdicts.find((value) => value.state === 'pending') ?? {
      state: 'success',
      description,
    }
  );
}

/** The aggregate recorded that this run deferred the heavy checks. */
function cheapOnlyRun(jobs) {
  const steps = proofJob(jobs, ['fast-checks', 'Fast checks execution'])?.steps;
  return (
    Array.isArray(steps) &&
    steps.some(
      (step) =>
        step?.name === HEAVY_DEFERRED_STEP && step.conclusion === 'success',
    )
  );
}

/**
 * Newest-first proofs of one owner. The newest run decides, and a failure
 * among runs tied at that start time wins, as before the switch. The one
 * exception: once the head has a successful proof on a compatible base, a
 * newer run that provably deferred the heavy checks (its aggregate ran the
 * deferral marker, which also runs after a failure) is ignored, so a re-run
 * of an older cheap run or a cheap re-arm run can neither pull a verified head
 * back to pending nor fail it. Any other newer run, in progress, unknown,
 * failed or cancelled, still decides: a run that may be heavy is never
 * assumed to pass.
 */
function selectVerdict(proofs) {
  const verified = proofs.find(
    (entry) => entry.compatibleBase && entry.proof.state === 'success',
  );
  const considered = verified
    ? proofs.filter(
        (entry) =>
          entry === verified ||
          !entry.cheapOnly ||
          entry.started < verified.started,
      )
    : proofs;
  const newest = considered[0].started;
  const tied = considered
    .filter((entry) => entry.started === newest)
    .map((entry) =>
      entry.compatibleBase
        ? entry.proof
        : pending('Source base diverged from the live main target'),
    );
  return (
    tied.find((proof) => proof.state === 'failure') ??
    tied.find((proof) => proof.state === 'pending') ??
    tied[0]
  );
}

function sourceVerdict(jobs, fork, run, trustedCancelledMetadata = false) {
  const plan = jobState(proofJob(jobs, 'fast-checks plan'));
  const unexpanded = proofJob(jobs, SKIPPED_STATICS);
  const journeys = proofJob(jobs, 'fast-checks journeys');
  const statics = jobState(
    proofJob(jobs, 'fast-checks statics') ??
      (unexpanded?.conclusion === 'skipped' ? unexpanded : undefined),
  );
  const forkSmoke = jobState(proofJob(jobs, 'Fork pull-request smoke'));
  // Skipped check names may be literal GitHub expressions. Discriminate by
  // the actual producer jobs, never the aggregate's display-name expression.
  if (plan === 'skipped' && statics === 'skipped' && forkSmoke === 'skipped') {
    if (isCompletedMetadata(jobs, run, trustedCancelledMetadata)) return null;
    // Zero-compute deferred runs skip plan, statics, shards and journeys and
    // record the deferral marker on the aggregate.
    if (
      !fork &&
      jobState(proofJob(jobs, ['fast-checks', 'Fast checks execution'])) ===
        'success' &&
      cheapOnlyRun(jobs)
    )
      return pending(CHEAP_ONLY_DESCRIPTION);
    // Arming with the switch off, or a fork's arming: nothing ran, so the
    // run proves and refutes nothing and the older run's verdict stands.
    if (
      run.display_title === ARMED_RUN_NAME &&
      jobState(proofJob(jobs, ['fast-checks', 'Fast checks execution'])) ===
        'skipped'
    )
      return null;
    const aggregate = jobState(
      proofJob(jobs, ['fast-checks', 'Fast checks execution']),
    );
    if (
      aggregate === 'failure' ||
      (run.status === 'completed' &&
        [
          'failure',
          'cancelled',
          'timed_out',
          'action_required',
          'startup_failure',
          'stale',
        ].includes(run.conclusion))
    )
      return failure('Newest skipped source run failed or was cancelled');
    return pending(
      'Skipped source run is not a completed successful metadata run',
    );
  }
  const required = fork
    ? [forkSmoke]
    : [
        plan,
        statics,
        // Pre-split runs have only statics; slim PR runs skip journeys (which
        // run on coalesced main pushes, merge groups, and full-checks PRs). A
        // visible non-skipped journeys leg must still agree with the aggregate.
        ...(journeys && jobState(journeys) !== 'skipped'
          ? [jobState(journeys)]
          : []),
        jobState(proofJob(jobs, ['fast-checks', 'Fast checks execution'])),
      ];
  if (required.includes('failure'))
    return failure('Newest source proof failed or was cancelled');
  // Deferred runs have a plan and an aggregate but no statics. Explain
  // how to proceed without ever accepting skipped statics as proof.
  if (
    !fork &&
    plan === 'success' &&
    statics === 'skipped' &&
    jobState(proofJob(jobs, ['fast-checks', 'Fast checks execution'])) ===
      'success' &&
    cheapOnlyRun(jobs)
  )
    return pending(CHEAP_ONLY_DESCRIPTION);
  if (required.every((state) => state === 'success')) {
    if (!fork) {
      const heavy = heavyVerdict(
        proofJob(jobs, ['fast-checks', 'Fast checks execution']),
      );
      if (heavy) return heavy;
    }
    const provisional =
      !fork &&
      (
        proofJob(jobs, ['fast-checks', 'Fast checks execution'])?.steps ?? []
      ).some(
        (step) =>
          step?.name === FAST_CHECKS_PROVISIONAL_STEP &&
          step?.conclusion === 'success',
      );
    return {
      state: 'success',
      description: `Newest exact-owner source proof succeeded${provisional ? PROVISIONAL_NOTE : ''}`,
    };
  }
  if (run.status === 'completed' && run.conclusion === 'cancelled')
    return failure('Newest source proof failed or was cancelled');
  return pending('Newest source proof is incomplete or unavailable');
}

export async function reconcileSourceVerification({
  repository,
  sourceSha,
  callerRunId,
  dryRun = false,
  heavyMode = '',
  event,
  eventName,
  apiUrl = 'https://api.github.com',
  token,
}) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? ''))
    throw new Error('Invalid repository');
  const sha =
    eventName === 'workflow_run' ? event?.workflow_run?.head_sha : sourceSha;
  if (!SHA.test(sha ?? '')) throw new Error('Missing exact source head');
  let wrote = false;
  const request = async (path, body) => {
    const response = await fetchGitHubEvidence(
      `${apiUrl}/repos/${repository}${path ? `/${path}` : ''}`,
      {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
    );
    if (!response.ok) throw new Error(`GitHub API ${response.status}: ${path}`);
    return response.json();
  };
  const post = async (context, verdict) => {
    const status = { context, ...verdict };
    if (dryRun)
      console.log(
        JSON.stringify({ dryRun: true, sourceSha: sha, wouldPublish: status }),
      );
    else await request(`statuses/${sha}`, status);
  };
  // The landing proof first: if the second write fails, the error path
  // below still replaces both.
  const publish = async (verdict, landing) => {
    if (landing) await post(LANDING_PROOF_CONTEXT, landing);
    await post(SOURCE_VERIFICATION_CONTEXT, verdict);
    wrote = true;
    return verdict;
  };
  const pages = async (path, field) => {
    const result = [];
    let total;
    for (let page = 1; page <= 10; page += 1) {
      const response = await request(
        `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`,
      );
      const items = field ? response?.[field] : response;
      if (!Array.isArray(items) || items.length > 100)
        throw new Error('Malformed paginated evidence');
      if (field) {
        if (
          !Number.isSafeInteger(response.total_count) ||
          response.total_count < 0 ||
          response.total_count > 1000 ||
          (total !== undefined && total !== response.total_count)
        )
          throw new Error('Incomplete or changing evidence inventory');
        total = response.total_count;
      }
      result.push(...items);
      const identities = result.map((item) =>
        field ? item?.id : item?.number,
      );
      if (
        identities.some((id) => !Number.isSafeInteger(id)) ||
        new Set(identities).size !== identities.length
      )
        throw new Error('Duplicate or missing paginated evidence identity');
      if (items.length < 100) {
        if (total !== undefined && total !== result.length)
          throw new Error('Truncated evidence inventory');
        return result;
      }
    }
    throw new Error('Evidence pagination exceeded bound');
  };
  try {
    const workflow = await request('actions/workflows/ci.yml');
    const requirePlatforms = heavyMode === 'when-armed';
    const identities = new Map();
    const platformWorkflow = async ({ file, name }) => {
      if (!identities.has(file)) {
        const identity = await request(`actions/workflows/${file}`);
        if (
          identity.path !== `.github/workflows/${file}` ||
          identity.name !== name ||
          !Number.isSafeInteger(identity.id)
        )
          throw new Error('Untrusted platform workflow identity');
        identities.set(file, identity);
      }
      return identities.get(file);
    };
    const repo = await request('');
    if (
      eventName === 'workflow_run' &&
      !Number.isSafeInteger(event?.workflow_run?.id)
    )
      throw new Error('Missing triggering run ID');
    if (
      workflow.path !== CI_PATH ||
      workflow.name !== 'PR: CI' ||
      !Number.isSafeInteger(workflow.id) ||
      !Number.isSafeInteger(repo.id)
    )
      throw new Error('Untrusted source workflow identity');
    if (
      ['workflow_run', 'pull_request_target', 'merge_group'].includes(eventName)
    ) {
      const triggerId =
        eventName === 'workflow_run'
          ? event.workflow_run.id
          : Number(callerRunId);
      if (!Number.isSafeInteger(triggerId) || triggerId < 1)
        throw new Error('Missing trusted calling run ID');
      const trigger = await request(`actions/runs/${triggerId}`);
      // A platform completion can wake reconciliation, never supply the
      // source verdict. Re-read the actual workflow identity from GitHub.
      const platform =
        requirePlatforms &&
        eventName === 'workflow_run' &&
        event.action === 'completed' &&
        trigger.event === 'pull_request_target' &&
        PLATFORMS.find(
          ({ file }) => trigger.path === `.github/workflows/${file}`,
        );
      const expected = platform ? await platformWorkflow(platform) : workflow;
      if (
        trigger.head_sha !== sha ||
        trigger.workflow_id !== expected.id ||
        trigger.path !== expected.path ||
        !['pull_request_target', 'merge_group'].includes(trigger.event)
      )
        throw new Error('Untrusted triggering run');
    } else if (eventName !== 'workflow_dispatch')
      throw new Error('Unsupported reconciliation event');

    const metadataWorkflows = new Map();
    const trustedCancelledMetadata = async (run, mainSha) => {
      if (
        run.status !== 'completed' ||
        run.conclusion !== 'cancelled' ||
        run.event !== 'pull_request_target' ||
        run.name !== 'PR metadata' ||
        run.display_title !== 'PR metadata'
      )
        return false;
      const refs = (run.referenced_workflows ?? []).filter(
        (ref) =>
          SHA.test(ref.sha ?? '') &&
          ref.path ===
            `${repository}/.github/workflows/source-verification-policy.yml@${ref.sha}` &&
          ref.ref === 'refs/heads/main',
      );
      if (refs.length !== 1) return false;
      const revision = refs[0].sha;
      if (revision !== mainSha) {
        const comparison = await request(`compare/${revision}...${mainSha}`);
        if (
          !['ahead', 'identical'].includes(comparison.status) ||
          comparison.merge_base_commit?.sha !== revision
        )
          return false;
      }
      if (!metadataWorkflows.has(revision)) {
        const file = await request(`contents/${CI_PATH}?ref=${revision}`);
        if (
          file.path !== CI_PATH ||
          file.encoding !== 'base64' ||
          typeof file.content !== 'string'
        )
          throw new Error('Unavailable immutable metadata workflow');
        const header = Buffer.from(file.content, 'base64')
          .toString('utf8')
          .split(/\r?\n/);
        metadataWorkflows.set(
          revision,
          header[0] === 'name: "PR: CI"' &&
            METADATA_RUN_NAMES.includes(header[1]),
        );
      }
      return metadataWorkflows.get(revision) ? revision : false;
    };

    const currentAttempts = async (identity) => {
      const runs = await pages(
        `actions/workflows/${identity.id}/runs?head_sha=${sha}`,
        'workflow_runs',
      );
      const eligible = runs.filter(
        (run) =>
          run.workflow_id === identity.id &&
          run.path === identity.path &&
          run.head_sha === sha &&
          ['pull_request_target', 'merge_group'].includes(run.event),
      );
      // Run IDs order initial runs, not reruns. Resolve the current attempt's
      // own start time so an old run's later rerun cannot borrow a newer ID's
      // prior success. Missing attempt identity/timestamps fail closed.
      const attempts = [];
      for (const summary of eligible) {
        const current = await request(`actions/runs/${summary.id}`);
        if (
          !Number.isSafeInteger(current.run_attempt) ||
          current.run_attempt < 1
        )
          throw new Error('Missing source attempt');
        const attempt = await request(
          `actions/runs/${summary.id}/attempts/${current.run_attempt}`,
        );
        if (
          attempt.id !== summary.id ||
          attempt.workflow_id !== identity.id ||
          attempt.path !== identity.path ||
          attempt.head_sha !== sha ||
          attempt.event !== summary.event ||
          attempt.run_attempt !== current.run_attempt ||
          !Number.isFinite(Date.parse(attempt.run_started_at))
        )
          throw new Error('Untrusted source attempt identity');
        attempts.push({
          ...attempt,
          confirmedFailure: [summary, current, attempt].every(
            (row) =>
              row.id === attempt.id &&
              row.path === attempt.path &&
              row.workflow_id === attempt.workflow_id &&
              row.event === attempt.event &&
              row.head_sha === attempt.head_sha &&
              row.run_attempt === attempt.run_attempt &&
              row.status === 'completed' &&
              row.conclusion === 'failure',
          ),
        });
      }
      attempts.sort(
        (left, right) =>
          Date.parse(right.run_started_at) - Date.parse(left.run_started_at) ||
          right.id - left.id,
      );
      return attempts;
    };

    const compatible = async (sourceBase, liveBase) => {
      if (sourceBase === liveBase) return true;
      const comparison = await request(`compare/${sourceBase}...${liveBase}`);
      return (
        ['ahead', 'identical'].includes(comparison.status) &&
        comparison.merge_base_commit?.sha === sourceBase
      );
    };

    /**
     * Null when the platform proved this head, else the verdict that holds
     * it. `landing` also refuses a proof that could have been shortened.
     */
    const platformVerdict = async (platform, owner, examined, landing) => {
      const identity = await platformWorkflow(platform);
      const attempts = (await currentAttempts(identity)).filter(
        (run) =>
          run.event === 'pull_request_target' && associatedOwner(run, owner),
      );
      const wait = pending(`${platform.job} awaiting exact-head proof`);
      if (!attempts.length) return wait;
      // A re-run of an old run can be newest. Require all attempts tied
      // at the latest start time, just as for source evidence.
      for (const run of attempts) {
        if (
          Date.parse(run.run_started_at) !==
          Date.parse(attempts[0].run_started_at)
        )
          break;
        const base = associatedOwner(run, owner).base.sha;
        const jobs = await pages(
          `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`,
          'jobs',
        );
        const job = proofJob(jobs, platform.job);
        const classifier = proofJob(jobs, [
          'classify',
          'Classify Windows PR inputs',
        ]);
        const markers = Array.isArray(classifier?.steps)
          ? classifier.steps.filter(
              (step) => step.name === platform.exclusionMarker,
            )
          : [];
        const recovery =
          platform.file === 'build-ios.yml' && run.confirmedFailure
            ? iosRecoveryProof(jobs, markers)
            : null;
        examined.push([
          identity.id,
          run.id,
          run.run_attempt,
          run.run_started_at,
          base,
          run.status,
          run.conclusion,
          job?.id,
          jobState(job),
          classifier?.id,
          jobState(classifier),
          markers,
          recovery,
          landing,
        ]);
        if (
          !(await compatible(base, owner.base.sha)) ||
          !job ||
          jobs.some(
            (row) =>
              row.run_id !== run.id ||
              row.run_attempt !== run.run_attempt ||
              row.head_sha !== sha,
          )
        )
          return wait;
        if (jobState(job) === 'failure')
          return failure(`${platform.job} failed or was cancelled`);
        if (
          run.status !== 'completed' ||
          (run.conclusion !== 'success' && !recovery)
        )
          return wait;
        if (jobState(job) === 'success') {
          if (
            landing &&
            platform.shortenedBy &&
            (!Array.isArray(job.steps) ||
              job.steps.some((step) => step?.name === platform.shortenedBy))
          )
            return pending(`${platform.job} may have run shortened`);
          continue;
        }
        // Only the trusted platform classifier can justify a skipped build.
        // An unarmed, draft or otherwise skipped job is never proof.
        if (
          !platform.exclusionMarker ||
          jobState(job) !== 'skipped' ||
          jobState(classifier) !== 'success' ||
          markers.length !== 1 ||
          jobState(markers[0]) !== 'success'
        )
          return wait;
      }
      return null;
    };

    const snapshot = async () => {
      const main = await request('git/ref/heads/main');
      if (
        main?.ref !== 'refs/heads/main' ||
        main.object?.type !== 'commit' ||
        !SHA.test(main.object?.sha ?? '')
      )
        throw new Error('Untrusted main reference');
      const mainSha = main.object.sha;
      const associated = await pages(`commits/${sha}/pulls`);
      const owners = associated.filter(
        (pr) =>
          pr.state === 'open' &&
          pr.base?.ref === 'main' &&
          pr.head?.sha === sha,
      );
      for (const owner of owners) {
        if (
          !SHA.test(owner.base?.sha ?? '') ||
          !owner.head?.ref ||
          !Number.isSafeInteger(owner.head?.repo?.id) ||
          owner.base?.repo?.id !== repo.id
        )
          throw new Error('Incomplete source owner identity');
      }
      const attempts = await currentAttempts(workflow);
      const examined = [];
      const verdicts = [];
      const landings = [];
      for (const owner of owners) {
        let verdict = pending('No source proof for an open exact-head owner');
        const proofs = [];
        let legacySource = false;
        let platformAware = false;
        for (const run of attempts.filter(
          (run) =>
            run.event === 'pull_request_target' && associatedOwner(run, owner),
        )) {
          const started = Date.parse(run.run_started_at);
          const sourceBase = associatedOwner(run, owner).base.sha;
          const liveBase = owner.base.sha;
          const compatibleBase = await compatible(sourceBase, liveBase);
          const jobs = await pages(
            `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`,
            'jobs',
          );
          const verifiedMetadata =
            compatibleBase && (await trustedCancelledMetadata(run, mainSha));
          const classified = sourceVerdict(
            jobs,
            owner.head.repo.id !== repo.id,
            run,
            Boolean(verifiedMetadata),
          );
          const proof = classified;
          // A completed pre-rollout proof was paired with the every-push
          // platform workflows. Its iOS classifier has no exclusion marker.
          // As soon as any new admission runs, require both platform proofs.
          const admission = proofJob(jobs, 'PR source admission');
          const legacy =
            jobState(admission) === 'success' &&
            Array.isArray(admission.steps) &&
            admission.steps.some(
              (step) =>
                step.name === 'Check current PR mergeability' &&
                jobState(step) === 'success',
            );
          if (legacy && compatibleBase && proof?.state === 'success')
            legacySource = true;
          if (!legacy && jobState(admission) === 'success')
            platformAware = true;
          examined.push([
            run.id,
            run.run_attempt,
            run.run_started_at,
            sourceBase,
            liveBase,
            compatibleBase,
            classified === null ? run.status : null,
            proofRows(jobs),
            legacy,
            jobState(admission),
            verifiedMetadata || null,
          ]);
          if (proof && !uninformativeArmRun(run, jobs))
            proofs.push({
              started,
              proof,
              compatibleBase,
              cheapOnly: cheapOnlyRun(jobs),
              landing: completeLandingRun(jobs),
            });
        }
        if (proofs.length) verdict = selectVerdict(proofs);
        const release =
          owner.head.ref === 'changeset-release/main' &&
          owner.user?.login === 'station-automation[bot]';
        if (
          requirePlatforms &&
          (!legacySource || platformAware) &&
          verdict.state === 'success' &&
          owner.head.repo.id === repo.id &&
          !release
        ) {
          for (const platform of PLATFORMS) {
            const hold = await platformVerdict(
              platform,
              owner,
              examined,
              false,
            );
            if (hold) {
              verdict = hold;
              break;
            }
          }
        }
        verdicts.push(verdict);
        // Without the queue there is no later complete run, so this verdict
        // has none of the exceptions above: no fork smoke, no pre-rollout
        // proof, no release pull request without its platforms, and no
        // repository setting that turns the platforms off.
        let landing = pending(LANDING_INCOMPLETE);
        if (owner.head.repo.id !== repo.id) landing = pending(FORK_LANDING);
        else if (proofs.length)
          landing = selectVerdict(
            proofs.map((entry) =>
              entry.proof.state === 'success' && !entry.landing
                ? { ...entry, proof: pending(LANDING_INCOMPLETE) }
                : entry,
            ),
          );
        if (landing.state === 'success')
          for (const platform of PLATFORMS) {
            const hold = await platformVerdict(platform, owner, examined, true);
            if (hold) {
              landing = hold;
              break;
            }
          }
        landings.push(landing);
      }
      // Merge-group heads do not own live PR heads. Only a genuine synthesized
      // main-queue run can certify that separate identity.
      if (owners.length === 0) {
        const summary = attempts.find((run) => run.event === 'merge_group');
        if (
          !summary ||
          !/^gh-readonly-queue\/main\//.test(summary.head_branch ?? '')
        )
          return {
            verdict: pending('No live source owner or main merge-group proof'),
            fingerprint: JSON.stringify([
              owners,
              attempts.map((run) => [
                run.id,
                run.run_attempt,
                run.run_started_at,
              ]),
              mainSha,
            ]),
          };
        const run = summary;
        if (
          run.workflow_id !== workflow.id ||
          run.path !== CI_PATH ||
          run.head_sha !== sha ||
          run.event !== 'merge_group' ||
          !/^gh-readonly-queue\/main\//.test(run.head_branch ?? '') ||
          !Number.isSafeInteger(run.run_attempt)
        )
          throw new Error('Untrusted merge-group identity');
        const jobs = await pages(
          `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`,
          'jobs',
        );
        verdicts.push(
          sourceVerdict(jobs, false, run) ??
            pending('Merge-group source proof was skipped'),
        );
        examined.push([run.id, run.run_attempt, proofRows(jobs)]);
      }
      const verdict = combinedVerdict(
        verdicts,
        `All exact-owner source proofs succeeded${verdicts.some((value) => value.description.endsWith(PROVISIONAL_NOTE)) ? PROVISIONAL_NOTE : ''}`,
      );
      // A merge-group head never lands by this proof, so it gets none.
      const landing = landings.length
        ? combinedVerdict(
            landings,
            landings.some((value) =>
              value.description.endsWith(PROVISIONAL_NOTE),
            )
              ? LANDING_PROOF_TEXTS.provisional
              : LANDING_PROOF_TEXTS.planned,
          )
        : undefined;
      return {
        verdict,
        landing,
        fingerprint: JSON.stringify([
          owners.map(ownerIdentity).sort(),
          attempts.map((run) => [run.id, run.run_attempt, run.run_started_at]),
          examined,
          mainSha,
        ]),
      };
    };
    const initial = await snapshot();
    const current = await snapshot();
    console.log(
      JSON.stringify({
        sourceSha: sha,
        evidence: JSON.parse(current.fingerprint),
        verdict: current.verdict,
        landing: current.landing,
      }),
    );
    if (initial.fingerprint !== current.fingerprint)
      return await publish(
        pending('Source owners or evidence changed during reconciliation'),
        (initial.landing || current.landing) &&
          pending('Landing evidence changed during reconciliation'),
      );
    return await publish(current.verdict, current.landing);
  } catch (error) {
    // A failed inventory or API read must invalidate an older success. If the
    // status API itself is unavailable, fail the publisher instead of claiming
    // the old status was replaced.
    if (!wrote)
      await publish(
        pending('Source evidence unavailable; reconciliation failed'),
        eventName === 'merge_group'
          ? undefined
          : pending('Landing evidence unavailable; reconciliation failed'),
      );
    throw error;
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    const arguments_ = process.argv.slice(2);
    if (arguments_.some((argument) => argument !== '--dry-run'))
      throw new Error('Usage: source-verification-policy.mjs [--dry-run]');
    const dryRun = arguments_.includes('--dry-run');
    await reconcileSourceVerification({
      dryRun,
      heavyMode: process.env.STATION_PR_HEAVY_CHECKS,
      repository: process.env.GITHUB_REPOSITORY,
      sourceSha: process.env.SOURCE_SHA,
      callerRunId: process.env.GITHUB_RUN_ID,
      event: process.env.GITHUB_EVENT_PATH
        ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
        : {},
      eventName:
        process.env.GITHUB_EVENT_NAME || (dryRun ? 'workflow_dispatch' : ''),
      apiUrl: process.env.GITHUB_API_URL,
      token: process.env.GH_TOKEN,
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
