import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  findMergeGroupVerdict,
  githubRequest,
} from './ci-merge-group-verdict.mjs';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import {
  FAST_CHECKS_PLAN_FILE,
  FULL_REGRESSION_LANES,
  validateFastChecksPlan,
} from './lib/fast-checks-shards.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { listGithub } from './qualification-evidence.mjs';
import {
  classifyRun,
  readJobManifests,
} from './qualification-failure-signal.mjs';

function reportableFile(file) {
  return (
    /^[\w@./+-]+\.(test|spec)\.[cm]?[jt]sx?$/.test(file) &&
    !file.split('/').some((part) => ['', '.', '..'].includes(part))
  );
}

// Compare files, never test titles. A miss proves omission from this selection,
// not that the change introduced the defect or that the test is deterministic.
export function compareSelection({ plan, base, run, manifests, jobs }) {
  const valid =
    validateFastChecksPlan(plan).length === 0 &&
    plan.headSha === run.head_sha &&
    plan.base === base &&
    plan.mergeBase === base &&
    /^[a-f0-9]{40}$/.test(base);
  if (!valid)
    return {
      status: 'inconclusive',
      reason: 'missing or mismatched queue plan',
    };
  const selected = new Set(plan.groups.flatMap((group) => group.files));
  const deferred = plan.deferredLanes.some((lane) =>
    FULL_REGRESSION_LANES.includes(lane.id),
  );
  const files = new Set();
  const explained = new Set();
  const signal = classifyRun({
    run,
    jobs,
    manifests,
    entries: [],
    issueStates: new Map(),
    onExplained: (job, manifest) => {
      if (manifest.producer !== 'full-regression-phases') return;
      const failed = manifest.phases
        .filter((phase) => phase.corpus)
        .flatMap((phase) =>
          phase.groups.flatMap((group) =>
            group.failedTests.map((test) => test.file),
          ),
        );
      // Do not let an unsafe or unrecognizable path disappear from an
      // otherwise "complete" job or become markup in the Actions summary.
      if (!failed.length || !failed.every(reportableFile)) return;
      explained.add(job.name);
      for (const file of failed) files.add(file);
    },
  });
  const unknownJobs = new Set(
    signal.fresh.filter((f) => !explained.has(f.job)).map((f) => f.job),
  );
  const result = { selected: [], missed: [], deferred: [] };
  for (const file of [...files].sort()) {
    if (selected.has(file)) result.selected.push(file);
    else if (deferred) result.deferred.push(file);
    else result.missed.push(file);
  }
  return {
    status: !files.size
      ? 'inconclusive'
      : unknownJobs.size
        ? 'partial'
        : 'compared',
    unmatchedJobs: unknownJobs.size,
    ...result,
  };
}

async function lookup(env) {
  const base =
    env.PUSH_BEFORE ||
    execFileSyncBounded('git', ['rev-parse', 'HEAD^1'], {
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
  const verdict = await findMergeGroupVerdict({
    sha: env.GITHUB_SHA,
    before: base,
    repository: env.GITHUB_REPOSITORY,
    request: githubRequest({ token: env.GH_TOKEN, apiUrl: env.GITHUB_API_URL }),
  });
  if (verdict.verified)
    appendFileSync(
      env.GITHUB_OUTPUT,
      `run_id=${verdict.runId}\nbase=${base}\n`,
    );
  else console.log('No verified queue plan for this commit and base.');
}

export async function reportSelection(env, list = listGithub) {
  const run = {
    id: env.GITHUB_RUN_ID,
    run_attempt: env.GITHUB_RUN_ATTEMPT,
    head_sha: env.GITHUB_SHA,
    conclusion: 'failure',
  };
  let comparison;
  try {
    if (!/^[1-9][0-9]*$/.test(env.PLAN_RUN))
      throw new Error('No verified queue run');
    const plan = JSON.parse(
      readFileSync(
        join(env.RUNNER_TEMP, 'selection-plan', FAST_CHECKS_PLAN_FILE),
        'utf8',
      ),
    );
    const manifests = readJobManifests(
      join(env.RUNNER_TEMP, 'selection-manifests'),
    );
    const jobs = await list(
      `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`,
      'jobs',
      { env },
    );
    comparison = compareSelection({
      plan,
      base: env.PLAN_BASE,
      manifests,
      run,
      jobs,
    });
  } catch {
    comparison = {
      status: 'inconclusive',
      reason: 'plan or qualification evidence unavailable',
    };
  }
  const report = {
    source: run.head_sha,
    base: env.PLAN_BASE,
    queueRun: env.PLAN_RUN,
    qualificationRun: run.id,
    attempt: run.run_attempt,
    ...comparison,
  };
  writeFileSync(
    join(env.RUNNER_TEMP, 'selection-accuracy.json'),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  const summary = [
    `## Affected-test selection · ${comparison.status}`,
    '',
    comparison.reason ??
      `Failing Vitest files · ${comparison.selected.length} selected, ${comparison.missed.length} omitted, ${comparison.deferred.length} deferred. Unmatched jobs · ${comparison.unmatchedJobs}.`,
    ...(comparison.missed ?? []).slice(0, 20).map((file) => `- \`${file}\``),
    '',
    'An omission alone does not attribute the failure to this change. See the selection-accuracy artifact.',
    '',
  ].join('\n');
  appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
  return report;
}

if (invokedDirectly(import.meta.url)) {
  if (process.argv[2] === 'lookup') await lookup(process.env);
  else if (process.argv[2] === 'report') await reportSelection(process.env);
  else throw new Error('Expected lookup or report');
}
