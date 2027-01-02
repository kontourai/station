#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { github, listGithub } from './qualification-evidence.mjs';
import {
  describeSignal,
  qualificationFailureSignal,
  signalMode,
} from './qualification-failure-signal.mjs';

const TITLE = 'Main qualification repair';
const MARKER = /<!-- station-qualification:(\{[^\n]*\}) -->/;
export function repairState(body) {
  const match = MARKER.exec(body || '');
  if (!match) return null;
  const state = JSON.parse(match[1]);
  if (
    !Number.isSafeInteger(state.episode) ||
    !Number.isSafeInteger(state.failedRun) ||
    !/^[0-9a-f]{40}$/.test(state.failedSha) ||
    !Number.isFinite(Date.parse(state.openedAt)) ||
    !Number.isFinite(Date.parse(state.lastStartedAt)) ||
    (state.attemptConsumed !== undefined &&
      typeof state.attemptConsumed !== 'boolean')
  )
    throw new Error('Invalid repair episode');
  return state;
}
const REPAIR_AGENTS = ['station'];
export const NO_AGENT_REASON =
  'No automated CI repair agent runs (QUALIFICATION_REPAIR_AGENT); a person or a Station agent repairs this.';
export const STATION_AGENT_REASON =
  'Station or a maintainer owns repair (QUALIFICATION_REPAIR_AGENT=station); CI opens and tracks the durable episode issue only.';
/**
 * Resolve the QUALIFICATION_REPAIR_AGENT selector. Unset/blank or `station`
 * hands off via the durable episode issue (no in-CI agent execution); anything
 * else — including retired `codex` — fails closed.
 */
export function repairAgent(value) {
  const agent = (value ?? '').trim();
  if (!agent) return null;
  if (!REPAIR_AGENTS.includes(agent))
    throw new Error(
      `Unknown QUALIFICATION_REPAIR_AGENT "${agent}"; expected one of: ${REPAIR_AGENTS.join(', ')} (or unset for durable issue handoff; in-CI codex repair is retired)`,
    );
  return agent;
}
export function nextRepairState(
  previous,
  run,
  { capacityDeferred = false } = {},
) {
  if (
    previous &&
    Date.parse(run.run_started_at) < Date.parse(previous.lastStartedAt)
  )
    return { state: previous, action: 'stale' };
  if (run.conclusion === 'success') return { state: previous, action: 'close' };
  if (!['failure', 'timed_out', 'cancelled'].includes(run.conclusion))
    return { state: previous, action: 'ignore' };
  const state = {
    ...(previous || { episode: run.id, openedAt: run.created_at }),
    failedRun: run.id,
    failedSha: run.head_sha,
    lastStartedAt: run.run_started_at,
    repairState: capacityDeferred ? 'capacity-deferred' : 'needs-owner',
    attemptConsumed: previous?.attemptConsumed ?? Boolean(previous),
  };
  return { state, action: 'update' };
}
/**
 * The job that decides qualification inside a Main qualification run: the
 * `qualification` caller job's full-regression aggregate.
 */
export const QUALIFICATION_GATE_JOB =
  'qualification / Full source qualification';

/**
 * The run's conclusion as far as source qualification is concerned. A Main
 * qualification run also publishes the Nightly from the commit it qualified;
 * when that publication fails or is cancelled the run is red, but the source
 * passed, so it is not a repair episode. Only a successful gate job overrides
 * the run conclusion; a missing, skipped or failed gate keeps it.
 */
export function qualificationConclusion(run, jobs) {
  if (run.conclusion === 'success') return run.conclusion;
  const gates = jobs.filter((job) => job.name === QUALIFICATION_GATE_JOB);
  return gates.length === 1 && gates[0].conclusion === 'success'
    ? 'success'
    : run.conclusion;
}

/**
 * Whether a canonical run executed its corpus. A scheduled run that declined
 * to repeat a corpus already failed on its source (`skip_failed_source`)
 * resolves successfully and skips every corpus job: it carries no new failure
 * and no test logs, so it must not become the episode's linked run. A failed
 * resolve also skips the corpus but is itself a failure, so it counts.
 */
export function corpusExecuted(jobs) {
  const resolved = jobs.some(
    (job) =>
      job.name === 'qualification / resolve' && job.conclusion === 'success',
  );
  return (
    !resolved ||
    jobs.some(
      (job) =>
        job.name.startsWith('qualification / ') &&
        job.name !== 'qualification / resolve' &&
        job.name !== QUALIFICATION_GATE_JOB &&
        job.conclusion !== 'skipped',
    )
  );
}

export function validateRepairRun(run, repository) {
  if (
    run.path !== '.github/workflows/main-qualification.yml' ||
    run.head_repository?.full_name !== repository ||
    run.head_branch !== 'main' ||
    !['push', 'schedule', 'workflow_dispatch'].includes(run.event) ||
    run.status !== 'completed' ||
    !/^[0-9a-f]{40}$/.test(run.head_sha) ||
    !Number.isSafeInteger(run.id)
  )
    throw new Error(
      'Repair requires a completed canonical main qualification run',
    );
}
function issueBody(state, run, jobs, agent, classification = []) {
  const failures = jobs
    .filter(
      (job) => job.conclusion !== 'success' && job.conclusion !== 'skipped',
    )
    .map(
      (job) =>
        `- ${job.name}: ${job.conclusion || job.status} (${job.html_url})`,
    )
    .join('\n');
  const ownerLine =
    agent === 'station'
      ? `Owner: Station / maintainer; state: **${state.repairState}**. ${STATION_AGENT_REASON}\n`
      : `Owner: none assigned; state: **${state.repairState}**. ${NO_AGENT_REASON}\n`;
  return (
    `Scheduled full qualification is red or incomplete. Release promotion remains blocked.\n\n` +
    ownerLine +
    `Repair deadline: ${new Date(Date.parse(state.openedAt) + 24 * 60 * 60_000).toISOString()}.\n` +
    `Latest failed source: \`${state.failedSha}\`.\nRun: ${run.html_url}\n\n${failures}\n\n` +
    `Repeated runs update this report. Escalate startup, build, authentication, or data-integrity regressions immediately.\n\n` +
    (classification.length ? `${classification.join('\n')}\n\n` : '') +
    'Only a green qualification run or a person closes this episode.\n\n' +
    `<!-- station-qualification:${JSON.stringify(state)} -->\n`
  );
}
function output(name, value) {
  if (!process.env.GITHUB_OUTPUT) throw new Error('GITHUB_OUTPUT is required');
  appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}
async function prepare() {
  const agent = repairAgent(process.env.QUALIFICATION_REPAIR_AGENT);
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const id = event.workflow_run?.id || Number(process.env.QUALIFICATION_RUN);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new Error('Qualification run ID required');
  const run = await github(`actions/runs/${id}`);
  validateRepairRun(run, process.env.GITHUB_REPOSITORY);
  const issues = await listGithub('issues?state=all&labels=bug,P1', null);
  const issue = issues.find(
    (item) =>
      !item.pull_request &&
      item.title === TITLE &&
      item.user?.login === 'github-actions[bot]',
  );
  const previous = issue?.state === 'open' ? repairState(issue.body) : null;
  if (issue?.state === 'open' && !previous)
    throw new Error('Open repair issue has no valid episode');
  const jobs = await listGithub(`actions/runs/${id}/jobs`, 'jobs');
  if (
    run.conclusion === 'cancelled' &&
    !jobs.some((job) => job.name.endsWith('Full source qualification'))
  ) {
    output('claim', 'false');
    return;
  }
  const capacityDeferred = jobs.some(
    (job) =>
      job.conclusion === 'failure' &&
      job.steps?.some(
        (step) =>
          step.name === 'Admit fresh qualification before expensive fanout' &&
          step.conclusion === 'failure',
      ),
  );
  const decision = nextRepairState(
    previous,
    { ...run, conclusion: qualificationConclusion(run, jobs) },
    { capacityDeferred },
  );
  output('claim', 'false');
  if (['ignore', 'stale'].includes(decision.action)) return;
  // A red run that skipped its corpus repeats an earlier failure the episode
  // already records; leave the episode and its run link as they are.
  if (decision.action !== 'close' && !corpusExecuted(jobs)) return;
  if (decision.action === 'close') {
    if (issue?.state === 'open')
      await github(`issues/${issue.number}`, {
        method: 'PATCH',
        body: { state: 'closed', state_reason: 'completed' },
      });
    return;
  }
  // The failure signal is computed for every executed red run and written
  // into the report. In report mode (the default) it changes no decision;
  // only `enforce` lets a known-only run skip opening an episode.
  const mode = signalMode(process.env.STATION_QUALIFICATION_SIGNAL);
  const signal = capacityDeferred
    ? null
    : await qualificationFailureSignal(run, jobs);
  const classification = signal ? describeSignal(signal, { mode }) : [];
  if (signal) process.stdout.write(`${classification.join('\n')}\n`);
  if (mode === 'enforce' && signal?.knownOnly) {
    // Known failures only: open nothing, never close, and keep an open
    // episode's report current without changing its state.
    if (issue?.state === 'open' && previous)
      await github(`issues/${issue.number}`, {
        method: 'PATCH',
        body: {
          body: issueBody(
            {
              ...decision.state,
              repairState: previous.repairState,
              attemptConsumed: previous.attemptConsumed,
            },
            run,
            jobs,
            agent,
            classification,
          ),
        },
      });
    return;
  }
  const body =
    (capacityDeferred
      ? 'Capacity admission deferred before corpus execution. Source remains unqualified.\n\n'
      : '') + issueBody(decision.state, run, jobs, agent, classification);
  const saved = await github(issue ? `issues/${issue.number}` : 'issues', {
    method: issue ? 'PATCH' : 'POST',
    body: { title: TITLE, body, state: 'open', labels: ['bug', 'P1'] },
  });
  output('issue', saved.number);
}
async function afterMerge() {
  const { workflow_run: run } = JSON.parse(
    readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'),
  );
  if (
    run?.event !== 'push' ||
    run.conclusion !== 'success' ||
    run.head_branch !== 'main' ||
    run.head_repository?.full_name !== process.env.GITHUB_REPOSITORY ||
    !/^[0-9a-f]{40}$/.test(run.head_sha)
  )
    return;
  const prs = await listGithub(`commits/${run.head_sha}/pulls`, null);
  if (
    !prs.some(
      (pr) =>
        pr.merged_at &&
        pr.merge_commit_sha === run.head_sha &&
        pr.head?.repo?.full_name === process.env.GITHUB_REPOSITORY &&
        /^repair\/qualification-(?:[0-9]+-[0-9]+-[0-9]+|[1-9][0-9]*-station-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/.test(
          pr.head?.ref || '',
        ),
    )
  )
    return;
  await github('actions/workflows/main-qualification.yml/dispatches', {
    method: 'POST',
    body: { ref: 'main', inputs: { force: true } },
  });
}
async function main() {
  if (process.argv[2] === 'prepare') await prepare();
  else if (process.argv[2] === 'after-merge') await afterMerge();
  else throw new Error('Usage: qualification-repair.mjs prepare|after-merge');
}
if (invokedDirectly(import.meta.url))
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
