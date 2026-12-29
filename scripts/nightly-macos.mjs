// A reusable workflow can report an abandoned job and lose its outputs even
// after a later attempt succeeds. Use the individual jobs of this attempt.
import { appendFileSync, readFileSync } from 'node:fs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { iosBuilds, recoveredIos } from './nightly-build-allocation.mjs';
import {
  jobsFromPages,
  neverStarted,
} from './nightly-finalize-runner-loss.mjs';

const prefix = '2 · Stage native builds / ';
const mac = 'Build macOS (sign + notarize)';
const attempts = [mac, `${mac} 2`, `${mac} 3`];
const confirmations = ['Check Mac allocation 1', 'Check Mac allocation 2'];
const assembly = 'Assemble one desktop manifest';
const required = new Map([
  ['Plan cohort (reserve version code)', 'plan'],
  ['Build Android (sign arm64 AAB + APK)', 'android'],
  ['Build Windows NSIS installer (updater sign + verify)', 'windows'],
  ['Build Linux desktop packages and sign the AppImage', 'linux'],
]);

export function macAllocationJob(name) {
  return [...attempts, ...confirmations].some((job) => prefix + job === name);
}

export function inspectStage(jobs, run, attempt, confirm = 0, identity = {}) {
  if (![run, attempt].every((n) => Number.isSafeInteger(n) && n > 0))
    throw new Error('Invalid Nightly run or attempt');
  const stage = new Map();
  for (const job of jobs) {
    if (!job.name.startsWith(prefix)) continue;
    const name = job.name.slice(prefix.length);
    if (job.run_id !== run || job.run_attempt !== attempt || stage.has(name))
      throw new Error(`Ambiguous Nightly stage job: ${name}`);
    stage.set(name, job);
  }
  const finished = (name, result) => {
    const job = stage.get(name);
    return job?.status === 'completed' && job.conclusion === result;
  };
  const missed = (name) => {
    const job = stage.get(name);
    return (
      finished(name, 'cancelled') &&
      job.labels?.length === 1 &&
      job.labels[0] === 'macos-15' &&
      [null, ''].includes(job.runner_name) &&
      neverStarted(job)
    );
  };
  if (confirm !== 0) {
    // Recheck the entire prefix, including the first miss before attempt 3.
    if (
      attempt !== 1 ||
      ![1, 2].includes(confirm) ||
      !attempts.slice(0, confirm).every(missed) ||
      !confirmations
        .slice(0, confirm - 1)
        .every((name) => finished(name, 'success'))
    )
      throw new Error('Cannot confirm a Mac job without a runner');
    return 'unassigned';
  }

  for (const [name, platform] of required) {
    if (!finished(name, 'success'))
      return finished(name, 'failure') ? platform : 'incomplete';
  }
  const { code, sha } = identity;
  if (
    !/^[1-9]\d*$/.test(code) ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    [...stage.values()].some((job) => job.head_sha !== sha)
  )
    return 'incomplete';
  const { first, check, replacement } = iosBuilds(code);
  const recovered = attempt === 1 && recoveredIos(stage, code);
  if (!recovered) {
    if (!stage.has(first)) return 'incomplete';
    if (!finished(first, 'success')) return 'ios';
    if (
      !finished(check, 'skipped') ||
      (stage.has(replacement) && !finished(replacement, 'skipped'))
    )
      return 'incomplete';
  }
  const allowed = new Set([...attempts, ...confirmations, assembly, first]);
  for (const [name] of stage) {
    if (
      !allowed.has(name) &&
      !finished(name, 'success') &&
      !finished(name, 'skipped')
    )
      return 'incomplete';
  }
  for (const [i, name] of attempts.entries()) {
    if (finished(name, 'failure')) return 'mac';
    if (finished(name, 'success')) {
      if (
        !attempts.slice(i + 1).every((later) => finished(later, 'skipped')) ||
        !confirmations.slice(i).every((later) => finished(later, 'skipped'))
      )
        return 'incomplete';
      if (finished(assembly, 'failure')) return 'assembly';
      return finished(assembly, 'success')
        ? i || recovered
          ? 'recovered'
          : 'ready'
        : 'incomplete';
    }
    if (!missed(name)) return 'incomplete';
    if (i < 2 && !finished(confirmations[i], 'success')) return 'incomplete';
  }
  return finished(assembly, 'skipped') ? 'no-mac' : 'incomplete';
}

if (invokedDirectly(import.meta.url)) {
  const jobs = jobsFromPages(JSON.parse(readFileSync(process.argv[2], 'utf8')));
  const state = inspectStage(
    jobs,
    Number(process.env.GITHUB_RUN_ID),
    Number(process.env.GITHUB_RUN_ATTEMPT),
    Number(process.argv[3] ?? 0),
    { code: process.env.VERSION_CODE, sha: process.env.GITHUB_SHA },
  );
  console.log(`Nightly native stage: ${state}`);
  appendFileSync(process.env.GITHUB_OUTPUT, `state=${state}\n`);
}
