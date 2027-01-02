/**
 * The sharded `fast-checks` contract (#2709), dependency-free so the shard's
 * slice step and the aggregator run before (or without) `npm run
 * dependencies:ci`.
 *
 * One plan job computes the affected-test selection once and uploads it. Each
 * shard runs a deterministic slice of that plan and writes a receipt. The
 * required `fast-checks` job then passes only when every part job succeeded
 * AND the plan plus one receipt per shard prove the whole plan ran: each
 * receipt names exactly the slice this module derives for its shard, carries
 * the plan's digest, and reports a passing status.
 */
import { createHash } from 'node:crypto';

/**
 * The four-way split: what older candidates and old base workflows retain, and
 * the most shards a plan of up to 1,600 files takes unless it holds more than
 * 140 process-heavy files. Larger adaptive plans take more, up to
 * FAST_CHECKS_MAX_SHARD_COUNT.
 */
export const FAST_CHECKS_SHARD_COUNT = 4;
/** The most shards any plan or receipt may name (the workflow matrix bound). */
export const FAST_CHECKS_MAX_SHARD_COUNT = 16;
/**
 * The pull-request inner-loop shard ceiling on GitHub's shared Free Pool:
 * prevents one huge PR from monopolizing the 20-runner org pool while leaving
 * merge_group / push / full-checks able to scale up to FAST_CHECKS_MAX_SHARD_COUNT.
 */
export const FAST_CHECKS_PR_MAX_SHARD_COUNT = 6;
// Sequential ordinary/heavy/exclusive groups share this completion fence.
// The queue's measured first two groups consumed 851s before exclusive work.
export const FAST_CHECKS_SHARD_BUDGET_MS = 20 * 60_000;
// #3101, 2026-10-01: sampled shards spent 1.4 min setting up for 0.2 min
// of tests (86% setup) in a 20-job pool. File count sizes the matrix.
// Timings only influence the order inside the plan. Hosted runs of 2026-11-12/13 put
// setup at ~95-130s a shard and showed 40 files a shard over-splitting
// medium plans: a 145-file plan took four runners for 2-3 min of tests each.
// At 100, 101-200 files take two shards and 201-300 three; ~70-100 files a
// shard measured 4.4-9 min a job, inside the merge-group statics job's
// 11.5-17 min, so merge-group wall time does not grow. Plans of 301-1,600
// files keep four shards (FAST_CHECKS_SHARD_COUNT); the largest plan observed
// on four shards that finished, 1,571 files (~393 a shard), peaked at 15.6 min
// against the 20-minute shard budget.
// #5829, 2026-12-03: a 2,758-file plan on four shards (~689 a shard) ran a
// process-heavy or process-exclusive group past that budget with 0 failed
// tests five times (10,091-11,496 tests executed), three on PR runs and two
// in the merge group, then passed on other heads: the overrun is runner load,
// not the code. Above 1,600 files each shard therefore takes at most 400
// files (FAST_CHECKS_LARGE_PLAN_FILES_PER_SHARD), the 1,571-file density that
// finished, up to FAST_CHECKS_MAX_SHARD_COUNT (so 2,758 files take seven).
// #6693, 2026-12-19: 1,539- and 1,545-file plans on four shards (~386 a
// shard) overran with 0 failed tests in a PR run and a merge group. Both
// overrunning shards held the same 44 process-heavy files, which took 9-10
// min there against 3-7 min on their siblings; process-exclusive was cut
// off 1.5-2 min after it started. Of 923 hosted attempts on four or more
// shards from 2026-12-05 to 2026-12-19, all six overruns had more than 40
// process-heavy files a shard (28 such attempts); none of the 895 at 40 or
// fewer overran, including those at 325-398 files a shard. Round-robin
// already deals every group evenly, so only more shards lower that density.
// Each shard therefore also takes at most 35 process-heavy files
// (FAST_CHECKS_PROCESS_HEAVY_FILES_PER_SHARD), up to
// FAST_CHECKS_MAX_SHARD_COUNT, so the 1,545-file plan (177 process-heavy)
// takes six. On that sample this adds 92 legs to 4,153; a 300-file
// large-plan target would add 584 and still leave a 1,334-file plan at 49
// process-heavy files a shard, which overran twice.
const FAST_CHECKS_FILES_PER_SHARD = 100;
const FAST_CHECKS_LARGE_PLAN_FILES_PER_SHARD = 400;
const FAST_CHECKS_PROCESS_HEAVY_FILES_PER_SHARD = 35;
export function fastChecksShardCount(
  fileCount,
  { processHeavy = 0, maxShards = FAST_CHECKS_MAX_SHARD_COUNT } = {},
) {
  if (!Number.isInteger(fileCount) || fileCount < 0)
    throw new Error('fast-checks file count must be a non-negative integer');
  if (
    !Number.isInteger(processHeavy) ||
    processHeavy < 0 ||
    processHeavy > fileCount
  )
    throw new Error(
      'fast-checks process-heavy count must be an integer from 0 to the file count',
    );
  if (
    !Number.isInteger(maxShards) ||
    maxShards < 1 ||
    maxShards > FAST_CHECKS_MAX_SHARD_COUNT
  )
    throw new Error(
      `fast-checks maxShards must be an integer from 1 to ${FAST_CHECKS_MAX_SHARD_COUNT}`,
    );
  // The ordinary term is capped at four exactly as before; the large-plan
  // term is at most four through 1,600 files. The process-heavy term only
  // applies once a plan has four shards (above 300 files): the 626 sampled
  // attempts on fewer took at most 13.6 min a job. It exceeds four only for
  // more than 140 process-heavy files.
  const ordinary = Math.min(
    FAST_CHECKS_SHARD_COUNT,
    Math.max(1, Math.ceil(fileCount / FAST_CHECKS_FILES_PER_SHARD)),
  );
  const large = Math.ceil(fileCount / FAST_CHECKS_LARGE_PLAN_FILES_PER_SHARD);
  const heavy =
    ordinary < FAST_CHECKS_SHARD_COUNT
      ? 0
      : Math.ceil(processHeavy / FAST_CHECKS_PROCESS_HEAVY_FILES_PER_SHARD);
  return Math.min(maxShards, Math.max(ordinary, large, heavy));
}
/** The plan's shard count: its file count and its process-heavy group. */
export function fastChecksPlanShardCount(
  { fileCount, groups },
  { maxShards = FAST_CHECKS_MAX_SHARD_COUNT } = {},
) {
  return fastChecksShardCount(fileCount, {
    processHeavy:
      groups.find((group) => group.resourceGroup === 'process-heavy')?.files
        .length ?? 0,
    maxShards,
  });
}
/** The required status context; ruleset 21782867 names it exactly. */
export const MERGE_QUEUE_REGRESSION_CHECK = 'Merge-queue regression';
/**
 * The deferred lanes whose broader obligations require full qualification.
 * Integration runs their mapped tests; main/release qualification owns the
 * remaining corpus. Narrower lanes retain their separate owners.
 * A fast-checks run that defers one of these did not cover the change, so
 * it is provisional, never complete (#1706).
 */
export const FULL_REGRESSION_LANES = Object.freeze(['ci-fast', 'test-full']);
export const FAST_CHECKS_PLAN_KIND = 'station-fast-checks-plan';
/**
 * #2855: the plan step's own fence in ci.yml ("Plan the affected-test
 * selection", timeout-minutes: 5). Related discovery derives its timeout
 * from what is left of it; ci-workflow-contract.test.ts pins the two equal.
 */
export const FAST_CHECKS_PLAN_BUDGET_MS = 5 * 60_000;
export const FAST_CHECKS_RECEIPT_KIND = 'station-fast-checks-shard-receipt';
export const FAST_CHECKS_PLAN_FILE = 'fast-checks-plan.json';
export const FAST_CHECKS_RECEIPT_FILE = 'fast-checks-shard-receipt.json';
/** The part jobs the aggregator requires, beside the skippable classifier. */
export const FAST_CHECKS_PART_JOBS = Object.freeze([
  'fast-checks-plan',
  'fast-checks-shard',
  'fast-checks-statics',
]);
/**
 * `provisional` is the selector's exit-3 deferral: the unsharded lane reports
 * it and carries on (run-ci-fast.mjs), so a shard does too. `empty` is a shard
 * whose slice of the plan holds no file; the aggregator accepts it only when
 * its own derivation of that slice is also empty.
 */
const FAST_CHECKS_PASSING_STATUSES = Object.freeze([
  'completed',
  'provisional',
  'empty',
]);
const FAST_CHECKS_STATUSES = Object.freeze([
  ...FAST_CHECKS_PASSING_STATUSES,
  'failed',
  'infrastructure_error',
  'parser_error',
]);

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

export function digestText(text) {
  return createHash('sha256').update(text).digest('hex');
}

/** Parses `<k>/<n>` exactly: 1 <= k <= n <= FAST_CHECKS_MAX_SHARD_COUNT. */
export function parseFastChecksShard(value) {
  const match = /^([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(String(value ?? ''));
  const index = match ? Number(match[1]) : Number.NaN;
  const count = match ? Number(match[2]) : Number.NaN;
  if (!match || count > FAST_CHECKS_MAX_SHARD_COUNT || index > count)
    throw new Error(
      `fast-checks shard must be <k>/<n> with 1 <= k <= n <= ${FAST_CHECKS_MAX_SHARD_COUNT}, not '${String(value).slice(0, 32)}'`,
    );
  return { index, count };
}

function isSafeTestPath(path) {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    !path.startsWith('/') &&
    !path.split(/[\\/]/).includes('..') &&
    !/[\r\n\0]/.test(path) &&
    TEST_FILE_PATTERN.test(path)
  );
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0;
}

/** Every structural rule a plan must satisfy before any shard trusts it. */
export function validateFastChecksPlan(plan) {
  const errors = [];
  if (!plan || typeof plan !== 'object' || Array.isArray(plan))
    return ['plan must be a JSON object'];
  if (plan.schemaVersion !== 1) errors.push('plan schemaVersion must be 1');
  if (plan.kind !== FAST_CHECKS_PLAN_KIND)
    errors.push(`plan kind must be ${FAST_CHECKS_PLAN_KIND}`);
  if (!SHA_PATTERN.test(String(plan.headSha)))
    errors.push('plan headSha must be a full commit sha');
  if (typeof plan.base !== 'string' || plan.base.length === 0)
    errors.push('plan base must name the diff base');
  if (
    !Number.isInteger(plan.shardCount) ||
    plan.shardCount < 1 ||
    plan.shardCount > FAST_CHECKS_MAX_SHARD_COUNT
  )
    errors.push('plan shardCount must be a bounded positive integer');
  if (
    !Array.isArray(plan.deferredLanes) ||
    plan.deferredLanes.some(
      (lane) => typeof lane?.id !== 'string' || lane.id.length === 0,
    )
  )
    errors.push('plan deferredLanes must be a list of named lanes');
  if (
    plan.relatedDiscovery?.timedOut !== undefined &&
    (plan.relatedDiscovery.timedOut !== true ||
      !Number.isSafeInteger(plan.relatedDiscovery.timeoutMilliseconds) ||
      plan.relatedDiscovery.timeoutMilliseconds <= 0 ||
      !Array.isArray(plan.deferredLanes) ||
      !plan.deferredLanes.some((lane) => lane?.id === 'ci-fast'))
  )
    errors.push(
      'a timed-out discovery must record its timeout and ci-fast deferral',
    );
  // Optional here (older planners omit it); the merge-queue decision
  // requires it and treats its absence as a reason to run full regression.
  if (
    plan.mergeQueueRegressionPaths !== undefined &&
    (!Array.isArray(plan.mergeQueueRegressionPaths) ||
      plan.mergeQueueRegressionPaths.some(
        (path) => typeof path !== 'string' || path.length === 0,
      ))
  )
    errors.push('plan mergeQueueRegressionPaths must be a list of paths');
  if (!Array.isArray(plan.groups)) {
    errors.push('plan groups must be a list');
    return errors;
  }
  const names = new Set();
  const files = new Set();
  let total = 0;
  for (const group of plan.groups) {
    const name = group?.resourceGroup;
    if (typeof name !== 'string' || name.length === 0 || names.has(name))
      errors.push('plan resource groups must be named and unique');
    names.add(name);
    if (!Array.isArray(group?.files) || group.files.length === 0) {
      errors.push(`plan group ${String(name)} must list at least one file`);
      continue;
    }
    for (const file of group.files) {
      if (!isSafeTestPath(file))
        errors.push(`plan names an unsafe test path: ${String(file)}`);
      else if (files.has(file)) errors.push(`plan names a test twice: ${file}`);
      files.add(file);
      total += 1;
    }
  }
  if (plan.fileCount !== total)
    errors.push(`plan fileCount ${plan.fileCount} does not match ${total}`);
  // The unsharded lane escalates every empty selection to a named lane
  // (test-full), so an undeferred plan with nothing to run is inconsistent.
  if (
    Array.isArray(plan.deferredLanes) &&
    plan.deferredLanes.length === 0 &&
    total === 0
  )
    errors.push('an undeferred plan must select at least one test');
  return errors;
}

/**
 * Reorder only the heavy group before hashing the plan. Each bucket has the
 * same capacity as its round-robin slice, including the partial last round.
 * Earlier groups can rotate which shard gets bucket zero without affecting
 * balance. Timing data never supplies a path to execute.
 */
export function balanceHeavyFiles(files, count, seconds) {
  if (count < 2 || files.length <= count) return files;
  const estimate = (file) => seconds[file] ?? 4;
  const ranked = [...files].sort((a, b) => estimate(b) - estimate(a));
  if (estimate(ranked[0]) === estimate(ranked.at(-1))) return files;
  const buckets = Array.from({ length: count }, (_, index) => ({
    next: index,
    load: 0,
  }));
  const ordered = [];
  for (const file of ranked) {
    let lightest;
    for (const bucket of buckets) {
      if (bucket.next >= files.length) continue;
      if (
        !lightest ||
        bucket.load < lightest.load ||
        (bucket.load === lightest.load && bucket.next < lightest.next)
      )
        lightest = bucket;
    }
    ordered[lightest.next] = file;
    lightest.next += count;
    lightest.load += estimate(file);
  }
  return ordered;
}

/**
 * Deterministic, disjoint, exhaustive: the plan's files are dealt round-robin
 * in plan order (resource groups in canonical order, heavy files balanced
 * during planning), continuing the rotation across group boundaries so a small serial
 * group does not always land on shard 1. Each shard's files are then
 * regrouped under their own resource group, so a shard runs every file with
 * the profile the unsharded lane would.
 */
export function sliceFastChecksPlan(plan, { index, count }) {
  if (!Number.isInteger(count) || count < 1)
    throw new Error('fast-checks slice needs a positive shard count');
  if (!Number.isInteger(index) || index < 1 || index > count)
    throw new Error('fast-checks slice index must be within 1..count');
  const groups = [];
  let position = 0;
  for (const group of plan.groups) {
    const files = [];
    for (const file of group.files) {
      if (position % count === index - 1) files.push(file);
      position += 1;
    }
    if (files.length)
      groups.push({ resourceGroup: group.resourceGroup, files });
  }
  return { groups, files: groups.flatMap((group) => group.files) };
}

export function isPassingFastChecksStatus(status) {
  return FAST_CHECKS_PASSING_STATUSES.includes(status);
}

/**
 * How much of a slice has a result. A group counts only when its Vitest child
 * ended and reported every planned file; `reason` says what the others lack.
 *
 * @param {readonly { resourceGroup: string, files: readonly string[] }[]} groups
 * @param {readonly { resourceGroup: string, infrastructureError?: boolean, error?: string }[]} [executions]
 * @returns {{ filesRun: number, groupsNotRun: { resourceGroup: string, files: number, reason: 'not started' | 'no complete result' }[] }}
 */
export function fastChecksCoverage(groups, executions = []) {
  let filesRun = 0;
  const groupsNotRun = [];
  for (const { resourceGroup, files } of groups) {
    const execution = executions.find(
      (candidate) => candidate.resourceGroup === resourceGroup,
    );
    if (execution && !execution.infrastructureError && !execution.error)
      filesRun += files.length;
    else
      groupsNotRun.push({
        resourceGroup,
        files: files.length,
        reason: execution ? 'no complete result' : 'not started',
      });
  }
  return { filesRun, groupsNotRun };
}

/** `594 file(s)`, or `550 of 594 file(s) (not run: process-heavy, …)`. */
export function describeFastChecksFiles(receipt) {
  const planned = receipt.files.length;
  // A receipt written before these fields existed says only what was planned.
  if (receipt.filesRun === undefined) return `${planned} planned file(s)`;
  if (receipt.filesRun === planned) return `${planned} file(s)`;
  const missing = (receipt.groupsNotRun ?? [])
    .map(
      (group) =>
        `${group.resourceGroup}, ${group.files} file(s), ${group.reason}`,
    )
    .join('; ');
  return `${receipt.filesRun} of ${planned} file(s) (not run: ${missing})`;
}

export function validateFastChecksReceipt(receipt) {
  const errors = [];
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt))
    return ['receipt must be a JSON object'];
  if (receipt.schemaVersion !== 1)
    errors.push('receipt schemaVersion must be 1');
  if (receipt.kind !== FAST_CHECKS_RECEIPT_KIND)
    errors.push(`receipt kind must be ${FAST_CHECKS_RECEIPT_KIND}`);
  try {
    parseFastChecksShard(receipt.shard);
  } catch (error) {
    errors.push(error.message);
  }
  if (typeof receipt.runId !== 'string' || !/^[0-9]+$/.test(receipt.runId))
    errors.push('receipt runId must be a numeric string');
  if (!Number.isInteger(receipt.runAttempt) || receipt.runAttempt < 1)
    errors.push('receipt runAttempt must be a positive integer');
  if (!SHA_PATTERN.test(String(receipt.headSha)))
    errors.push('receipt headSha must be a full commit sha');
  if (!DIGEST_PATTERN.test(String(receipt.planSha256)))
    errors.push('receipt planSha256 must be a sha256 digest');
  if (!FAST_CHECKS_STATUSES.includes(receipt.status))
    errors.push(`receipt status ${String(receipt.status)} is unknown`);
  if (receipt.passed !== isPassingFastChecksStatus(receipt.status))
    errors.push('receipt passed must agree with its status');
  if (
    !Array.isArray(receipt.files) ||
    receipt.files.some((file) => !isSafeTestPath(file))
  )
    errors.push('receipt files must be a list of test paths');
  else if (receipt.filesRun !== undefined) {
    if (
      !isNonNegativeInteger(receipt.filesRun) ||
      receipt.filesRun > receipt.files.length
    )
      errors.push('receipt filesRun must be at most its planned files');
    else if (receipt.passed && receipt.filesRun !== receipt.files.length)
      errors.push('a passing shard must have run every planned file');
  }
  const counts = receipt.counts;
  if (
    !counts ||
    !['executed', 'passed', 'failed', 'infrastructureErrors'].every((key) =>
      isNonNegativeInteger(counts[key]),
    )
  )
    errors.push('receipt counts must be non-negative integers');
  else if (
    receipt.passed &&
    receipt.status !== 'empty' &&
    (counts.executed === 0 ||
      counts.passed !== counts.executed ||
      counts.failed !== 0 ||
      counts.infrastructureErrors !== 0 ||
      (Array.isArray(receipt.executions) &&
        receipt.executions.some((execution) => execution?.empty === true)))
  )
    errors.push('a passing nonempty shard requires passing execution evidence');
  else if (
    receipt.status === 'empty' &&
    (counts.executed ||
      counts.passed ||
      counts.failed ||
      counts.infrastructureErrors)
  )
    errors.push('an empty shard must record zero measured counts');
  return errors;
}

function sameList(left, right) {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

/**
 * The aggregator's whole verdict. `needs` is the workflow's `toJSON(needs)`;
 * `planText` the downloaded plan (undefined when absent); `receipts` every
 * downloaded receipt file as `{ path, text }`. Returns findings; empty means
 * the required check may pass.
 * @param {{
 *   needs?: Record<string, { result?: string, outputs?: Record<string, string> }>;
 *   planText?: string;
 *   receipts: Array<{ path: string; text: string }>;
 *   shardCount?: number;
 *   runId?: string;
 *   headSha: string;
 * }} options
 */
export function verifyFastChecks({
  needs,
  planText,
  receipts,
  shardCount = undefined,
  runId,
  headSha,
}) {
  const findings = [];
  const notes = [];
  for (const job of FAST_CHECKS_PART_JOBS) {
    const result = needs?.[job]?.result;
    if (
      result !== 'success' &&
      !(
        job === 'fast-checks-shard' &&
        result === 'skipped' &&
        needs?.['fast-checks-plan']?.outputs?.empty === 'true'
      )
    )
      findings.push(
        `${job} finished '${result ?? 'missing'}'; fast-checks requires success (a skipped or cancelled part is a failure)`,
      );
  }
  if (typeof planText !== 'string') {
    findings.push('the fast-checks plan artifact is missing');
    return { findings, notes };
  }
  let plan;
  try {
    plan = JSON.parse(planText);
  } catch {
    findings.push('the fast-checks plan is not valid JSON');
    return { findings, notes };
  }
  const planErrors = validateFastChecksPlan(plan);
  if (planErrors.length) {
    findings.push(...planErrors.map((error) => `invalid plan: ${error}`));
    return { findings, notes };
  }
  if (plan.relatedDiscovery?.timedOut === true)
    findings.push(
      'related discovery timed out; the retained exact suites cannot complete source verification',
    );
  const omittedEmpty = needs?.['fast-checks-plan']?.outputs?.empty === 'true';
  if (omittedEmpty && plan.fileCount !== 0)
    findings.push('empty-shard admission requires an empty plan');
  const planSha256 = digestText(planText);
  if (plan.headSha !== headSha)
    findings.push(
      `plan was computed for ${plan.headSha}, not the checked-out ${headSha}`,
    );
  shardCount ??= plan.shardCount;
  if (shardCount > FAST_CHECKS_MAX_SHARD_COUNT)
    findings.push(
      `plan exceeds the maximum ${FAST_CHECKS_MAX_SHARD_COUNT} shards`,
    );
  if (plan.shardCount !== shardCount)
    findings.push(
      `plan is split ${plan.shardCount} ways, not the required ${shardCount}`,
    );

  const byShard = new Map();
  for (const { path, text } of receipts) {
    let receipt;
    try {
      receipt = JSON.parse(text);
    } catch {
      findings.push(`receipt ${path} is not valid JSON`);
      continue;
    }
    const errors = validateFastChecksReceipt(receipt);
    if (errors.length) {
      findings.push(`receipt ${path} is invalid: ${errors.join('; ')}`);
      continue;
    }
    if (receipt.runId !== runId) {
      findings.push(`receipt ${path} belongs to run ${receipt.runId}`);
      continue;
    }
    const { index, count } = parseFastChecksShard(receipt.shard);
    if (count !== shardCount) {
      findings.push(`receipt ${path} is for shard ${receipt.shard}`);
      continue;
    }
    const attempts = byShard.get(index) ?? new Map();
    if (attempts.has(receipt.runAttempt))
      findings.push(
        `shard ${receipt.shard} has two receipts for attempt ${receipt.runAttempt}`,
      );
    attempts.set(receipt.runAttempt, receipt);
    byShard.set(index, attempts);
  }

  const covered = [];
  for (let index = 1; index <= shardCount; index += 1) {
    const shard = `${index}/${shardCount}`;
    const attempts = byShard.get(index);
    if (!attempts && omittedEmpty && plan.fileCount === 0) {
      notes.push(`shard ${shard}: no tests selected; no runner allocated`);
      continue;
    }
    if (!attempts) {
      findings.push(`shard ${shard} left no receipt`);
      continue;
    }
    // A re-run of failed jobs leaves the earlier attempt's receipt beside the
    // new one; the latest attempt is the shard's answer.
    const receipt = attempts.get(Math.max(...attempts.keys()));
    const expected = sliceFastChecksPlan(plan, { index, count: shardCount });
    if (receipt.planSha256 !== planSha256)
      findings.push(`shard ${shard} ran a different plan`);
    if (receipt.headSha !== plan.headSha)
      findings.push(`shard ${shard} ran ${receipt.headSha}`);
    if (!sameList(receipt.files, expected.files))
      findings.push(
        `shard ${shard} was given ${receipt.files.length} file(s), not its ${expected.files.length}-file slice of the plan`,
      );
    if ((receipt.status === 'empty') !== (expected.files.length === 0))
      findings.push(
        `shard ${shard} reported '${receipt.status}' for a ${expected.files.length}-file slice`,
      );
    if (!receipt.passed)
      findings.push(`shard ${shard} reported '${receipt.status}'`);
    // #1706: a deferred plan cannot produce a complete shard; the runner
    // derives `provisional` from the plan's deferral, so `completed` here is
    // a label that contradicts the plan.
    if (receipt.status === 'completed' && plan.deferredLanes.length)
      findings.push(
        `shard ${shard} reported 'completed' for a plan deferred to ${plan.deferredLanes.map((lane) => lane.id).join(', ')}`,
      );
    covered.push(...receipt.files);
    notes.push(
      `shard ${shard}: ${receipt.status}, ${describeFastChecksFiles(receipt)}, ${receipt.counts.executed} test(s) executed (attempt ${receipt.runAttempt})`,
    );
  }
  const planned = plan.groups.flatMap((group) => group.files);
  if (
    findings.length === 0 &&
    !sameList([...covered].sort(), [...planned].sort())
  )
    findings.push('the shards together did not run exactly the plan');
  if (plan.deferredLanes.length)
    notes.push(
      `selection deferred to ${plan.deferredLanes.map((lane) => lane.id).join(', ')}; full-regression remains required for full qualification and release`,
    );
  return { findings, notes, suiteDeferrals: suiteDeferrals(plan) };
}

/**
 * The plan's deferred lanes whose suite fast-checks did not run (#1706).
 * A pass over such a plan is provisional. Main/release qualification owns
 * the broader work; a successful integration check is not its receipt.
 */
function suiteDeferrals(plan) {
  return (plan?.deferredLanes ?? [])
    .map((lane) => lane.id)
    .filter((id) => FULL_REGRESSION_LANES.includes(id));
}
