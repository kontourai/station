// Job names bind the reserved version. The attempt API supplies run, revision,
// runner and step evidence even when a reusable call loses its outputs.
import { appendFileSync, readFileSync } from 'node:fs';
import { REVIEWED_RUNNERS } from './lib/ci-runners.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import {
  jobsFromPages,
  neverStarted,
} from './nightly-finalize-runner-loss.mjs';
import {
  portableNightlyVersion,
  reservedNightlyVersion,
} from './portable-nightly-publication.mjs';

const native = '2 · Stage native builds / ';
const portable = '3 · Portable server Nightly (dry run unless enabled) / ';
const siliconRunners = new Set([
  'macos-15',
  ...Object.values(REVIEWED_RUNNERS['macos-15']),
]);

function unassigned(job, label) {
  return (
    job.status === 'completed' &&
    Array.isArray(job.labels) &&
    job.labels.length === 1 &&
    job.labels[0] === label &&
    [null, ''].includes(job.runner_name) &&
    neverStarted(job)
  );
}

function completed(job, label) {
  return (
    job.status === 'completed' &&
    job.conclusion === 'success' &&
    (label === undefined ||
      (job.labels?.length === 1 && job.labels[0] === label)) &&
    Number.isSafeInteger(job.runner_id) &&
    job.runner_id > 0 &&
    Array.isArray(job.steps) &&
    job.steps.some(
      (step) =>
        step.name === 'Record build start' && step.conclusion === 'success',
    )
  );
}

function lookup(jobs, { run, attempt, sha }) {
  if (
    !Number.isSafeInteger(run) ||
    run <= 0 ||
    attempt !== 1 ||
    !/^[a-f0-9]{40}$/.test(sha)
  )
    throw new Error('Invalid first Nightly attempt');
  const seen = new Map();
  for (const job of jobs) {
    if (
      job.run_id !== run ||
      job.run_attempt !== attempt ||
      job.head_sha !== sha ||
      typeof job.name !== 'string' ||
      seen.has(job.name)
    )
      throw new Error('Ambiguous job or wrong Nightly attempt');
    seen.set(job.name, job);
  }
  return seen;
}

export function iosBuilds(code) {
  const leaf = ' / Build, sign and audit IPA';
  return {
    first: 'Build iOS ' + code + leaf,
    check: 'Check iOS allocation',
    replacement: 'Build iOS again ' + code + leaf,
  };
}

export function recoveredIos(stage, code) {
  const { first, check, replacement } = iosBuilds(code);
  const original = stage.get(first);
  const other = stage.get(replacement);
  const confirmation = stage.get(check);
  return (
    original &&
    unassigned(original, 'xcode-27') &&
    confirmation?.status === 'completed' &&
    confirmation.conclusion === 'success' &&
    other &&
    completed(other, 'xcode-27')
  );
}

// The original five archives must all be accounted for. A successful sibling
// never enters the replacement set. A second loss stops before assembly.
function archives(seen, version, verify, siliconRunner) {
  if (!siliconRunners.has(siliconRunner))
    throw new Error('Missing or unreviewed Apple silicon runner');
  const labels = new Map([
    ['darwin-arm64', siliconRunner],
    ['darwin-x64', 'macos-15-intel'],
  ]);
  const missing = [];
  for (const target of [
    'linux-x64',
    'linux-arm64',
    'win32-x64',
    ...labels.keys(),
  ]) {
    const name = 'Build and smoke ' + target;
    const original = seen.get(portable + 'Build ' + version + ' / ' + name);
    const replacement = seen.get(
      portable + 'Replace ' + version + ' / Replace and smoke ' + target,
    );
    const label = labels.get(target);
    if (original && completed(original)) {
      if (replacement && replacement.conclusion !== 'skipped')
        throw new Error('Repeated ' + target);
      continue;
    }
    if (!label || !original || !unassigned(original, label))
      throw new Error('Cannot confirm missing runner for ' + target);
    const valid = verify
      ? replacement && completed(replacement, label)
      : replacement === undefined;
    if (!valid) throw new Error('Invalid replacement for ' + target);
    missing.push(target);
  }
  if (verify && !missing.length)
    throw new Error('No missing archive to verify');
  return missing.join(',') || 'none';
}

export function allocation(jobs, plan, env) {
  const { GITHUB_RUN_ID: runId, GITHUB_SHA: sourceSha, MODE: mode } = env;
  const seen = lookup(jobs, {
    run: Number(runId),
    attempt: Number(env.GITHUB_RUN_ATTEMPT),
    sha: sourceSha,
  });
  const { marketingVersion, versionCode } = reservedNightlyVersion(plan, {
    sourceSha,
    runId,
  });
  if (mode === 'ios') {
    const { first, replacement } = iosBuilds(versionCode);
    const job = seen.get(native + first);
    if (
      env.VERSION_CODE !== versionCode ||
      env.MARKETING_VERSION !== marketingVersion ||
      env.WEB_VERSION !== plan.versionIdentities.desktop.version ||
      env.RESERVATION_TAG !== 'nightly-version-code/' + versionCode ||
      env.STARTED !== '' ||
      !job ||
      !unassigned(job, 'xcode-27') ||
      seen.has(native + replacement)
    )
      throw new Error(
        'Cannot confirm an unassigned iOS package for this reservation',
      );
    return 'ios';
  }
  if (
    !['archives', 'verify'].includes(mode) ||
    env.VERSION !== portableNightlyVersion(marketingVersion, versionCode)
  )
    throw new Error('Wrong portable Nightly version or mode');
  return archives(seen, env.VERSION, mode === 'verify', env.SILICON_RUNNER);
}

if (invokedDirectly(import.meta.url)) {
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const result = allocation(
    jobsFromPages(read(process.argv[2])),
    read(process.argv[3]),
    process.env,
  );
  appendFileSync(process.env.GITHUB_OUTPUT, 'targets=' + result + '\n');
}
