#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import {
  classifyIosBuildGitRange,
  classifyIosGitRange,
} from './classify-ci-change.mjs';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { github } from './qualification-evidence.mjs';

const SHA = /^[0-9a-f]{40}$/;
const QUEUE_REF =
  /^refs\/heads\/gh-readonly-queue\/main\/pr-([1-9]\d*)-([0-9a-f]{40})$/;
const SOURCE_RECEIPT =
  /^Check out iOS source ([0-9a-f]{40}) with workflow ([0-9a-f]{40})$/;
const WORKFLOW = '.github/workflows/build-ios.yml';
const CLASSIFIER = 'scripts/classify-ci-change.mjs';
const JOB = 'build-ios-verification';
const BUILD_RUNNER = 'macos-26';
const SMOKE_STEP = 'Prove the packaged WKWebView leaves startup';
const MAX_RUN_AGE_MS = 72 * 60 * 60 * 1_000;
const PAGE_SIZE = 100;
const QUEUE_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    mergeQueue {
      entries(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          baseCommit { oid }
          headCommit { oid }
          pullRequest { number headRefOid baseRefName headRepository { nameWithOwner } }
        }
      }
    }
  }
}`;

function requireProof(condition, reason) {
  if (!condition) throw new Error(reason);
}

async function queueEntries(env) {
  const [owner, name] = env.GITHUB_REPOSITORY.split('/');
  const url = new URL(env.GITHUB_GRAPHQL_URL);
  requireProof(
    url.protocol === 'https:' || url.hostname === '127.0.0.1',
    'invalid GraphQL endpoint',
  );
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GH_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: QUEUE_QUERY, variables: { owner, name } }),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  requireProof(response.ok, `queue lookup returned HTTP ${response.status}`);
  const payload = await response.json();
  const entries = payload.data?.repository?.mergeQueue?.entries;
  requireProof(
    !payload.errors?.length &&
      entries?.pageInfo?.hasNextPage === false &&
      Array.isArray(entries.nodes),
    'incomplete queue listing',
  );
  return entries.nodes;
}

async function groupMembers({
  candidate,
  base,
  number,
  main,
  git,
  ensureCommit,
  env,
}) {
  const entries = await queueEntries(env);
  const members = [];
  const numbers = new Set();
  let cursor = candidate;
  // The ref names the last PR. Earlier entries are separate squash commits
  // and must each be matched to an entry, until we reach trusted main.
  while (cursor !== main) {
    const matches = entries.filter(
      (entry) => entry?.headCommit?.oid === cursor,
    );
    if (members.length > 0 && matches.length === 0) {
      git('merge-base', '--is-ancestor', cursor, main);
      break;
    }
    requireProof(
      matches.length === 1,
      'candidate ancestry does not match the queue',
    );
    const [entry] = matches;
    const pr = entry.pullRequest;
    const parent = entry.baseCommit?.oid;
    ensureCommit(cursor);
    requireProof(
      SHA.test(parent ?? '') &&
        git('show', '-s', '--format=%P', cursor) === parent &&
        Number.isSafeInteger(pr?.number) &&
        pr.number > 0 &&
        !numbers.has(pr.number) &&
        SHA.test(pr.headRefOid ?? '') &&
        pr.baseRefName === 'main' &&
        !!pr.headRepository?.nameWithOwner &&
        (members.length > 0 || (pr.number === number && parent === base)),
      'queue entry does not bind the candidate to a current pull request',
    );
    numbers.add(pr.number);
    members.push({ sha: cursor, parent, pr });
    cursor = parent;
  }
  requireProof(members.length > 0, 'candidate is already on main');
  return members;
}

function checkedListing(payload, key) {
  const items = payload?.[key];
  requireProof(
    Array.isArray(items) && payload.total_count === items.length,
    'incomplete GitHub Actions listing',
  );
  return items;
}

function isTrustedRun(run, { pr, sha, parent }, candidate, env) {
  const age = Date.now() - Date.parse(run?.created_at);
  if (
    run?.path !== WORKFLOW ||
    run.repository?.full_name !== env.GITHUB_REPOSITORY ||
    run.status !== 'completed' ||
    !(age >= 0 && age <= MAX_RUN_AGE_MS) ||
    !Number.isSafeInteger(run.id) ||
    run.id <= 0 ||
    !Number.isSafeInteger(run.run_attempt) ||
    run.run_attempt <= 0
  )
    return false;
  if (run.event === 'pull_request_target') {
    const association = run.pull_requests?.[0];
    return (
      run.head_sha === pr.headRefOid &&
      pr.headRepository.nameWithOwner === env.GITHUB_REPOSITORY &&
      run.head_repository?.full_name === env.GITHUB_REPOSITORY &&
      run.pull_requests?.length === 1 &&
      association?.number === pr.number &&
      association.head?.sha === pr.headRefOid &&
      association.base?.ref === 'main'
    );
  }
  if (
    run.head_repository?.full_name !== env.GITHUB_REPOSITORY ||
    ![sha, candidate].includes(run.head_sha)
  )
    return false;
  const queueRef = QUEUE_REF.exec(`refs/heads/${run.head_branch}`);
  return (
    run.event === 'merge_group' &&
    (run.head_sha === candidate
      ? `refs/heads/${run.head_branch}` === env.GITHUB_REF
      : Number(queueRef?.[1]) === pr.number && queueRef[2] === parent)
  );
}

async function* verifiedBuilds({ runs, jobs, member, candidate, env }) {
  const sources = [...new Set([member.pr.headRefOid, member.sha, candidate])];
  const listings = await Promise.all(sources.map(runs));
  const candidates = listings
    .flat()
    .filter((run) => isTrustedRun(run, member, candidate, env))
    .sort((left, right) => right.id - left.id);

  for (const run of candidates) {
    const physical = (await jobs(run)).filter((job) => job.name === JOB);
    requireProof(physical.length <= 1, 'ambiguous iOS build jobs');
    const [job] = physical;
    // A successful reuse job has this same required check name on Linux.
    if (job?.conclusion !== 'success' || !job.labels?.includes(BUILD_RUNNER))
      continue;
    const receipts =
      job.steps?.filter((step) => SOURCE_RECEIPT.test(step.name)) ?? [];
    const [receipt] = receipts;
    const source = SOURCE_RECEIPT.exec(receipt?.name ?? '');
    requireProof(
      job.run_id === run.id &&
        job.head_sha === run.head_sha &&
        job.labels?.length === 1 &&
        job.labels[0] === BUILD_RUNNER &&
        job.steps?.filter(
          (step) => step.name === SMOKE_STEP && step.conclusion === 'success',
        ).length === 1 &&
        receipts.length === 1 &&
        receipt.conclusion === 'success' &&
        source?.[1] === run.head_sha &&
        (run.event === 'pull_request_target' || source[2] === run.head_sha),
      'successful iOS job has no verifiable checkout receipt',
    );
    yield {
      runId: run.id,
      sha: source[1],
      workflowSha: source[2],
      event: run.event,
    };
  }
}

async function decide(env, cwd) {
  const ref = QUEUE_REF.exec(env.GITHUB_REF ?? '');
  const candidate = env.GITHUB_SHA;
  const base = env.MERGE_GROUP_BASE;
  requireProof(
    env.GITHUB_EVENT_NAME === 'merge_group' &&
      /^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY ?? '') &&
      !!env.GH_TOKEN &&
      !!ref &&
      SHA.test(candidate ?? '') &&
      base === ref[2],
    'missing or inconsistent merge-group identity',
  );

  const git = (...args) =>
    execFileSyncBounded('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: 15_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  const ensureCommit = (sha) => {
    try {
      git('cat-file', '-e', `${sha}^{commit}`);
    } catch {
      // Read Git objects without moving the trusted checkout.
      git('fetch', '--no-tags', 'origin', sha);
      git('cat-file', '-e', `${sha}^{commit}`);
    }
  };
  const main = git('rev-parse', 'HEAD');
  ensureCommit(candidate);
  ensureCommit(base);
  const objectAt = (commit, file) =>
    git('rev-parse', '--verify', `${commit}:${file}`);
  const workflow = objectAt(main, WORKFLOW);
  requireProof(
    objectAt(candidate, WORKFLOW) === workflow,
    'the candidate workflow differs from main',
  );
  requireProof(
    objectAt(base, CLASSIFIER) === objectAt(main, CLASSIFIER),
    'the queue base classifier differs from main',
  );
  const relevance = classifyIosGitRange({
    before: base,
    after: candidate,
    mode: 'candidate',
    cwd,
  });
  requireProof(
    relevance.classification === 'classified' && relevance.relevant,
    'iOS relevance is unproven',
  );

  const members = await groupMembers({
    candidate,
    base,
    number: Number(ref[1]),
    main,
    git,
    ensureCommit,
    env,
  });
  requireProof(
    members[0].pr.headRepository.nameWithOwner === env.GITHUB_REPOSITORY,
    'fork pull requests require a fresh build',
  );
  const runsBySha = new Map();
  const jobsByAttempt = new Map();
  const listing = async (path, key) =>
    checkedListing(await github(path, { env }), key);
  const runs = (sha) => {
    if (!runsBySha.has(sha))
      runsBySha.set(
        sha,
        listing(
          'actions/workflows/build-ios.yml/runs?status=completed&head_sha=' +
            sha +
            '&per_page=' +
            PAGE_SIZE,
          'workflow_runs',
        ),
      );
    return runsBySha.get(sha);
  };
  const jobs = (run) => {
    const key = `${run.id}/attempts/${run.run_attempt}`;
    if (!jobsByAttempt.has(key))
      jobsByAttempt.set(
        key,
        listing(`actions/runs/${key}/jobs?per_page=${PAGE_SIZE}`, 'jobs'),
      );
    return jobsByAttempt.get(key);
  };

  let reason = 'no successful iOS build for a queue member';
  for (const member of members) {
    for await (const build of verifiedBuilds({
      runs,
      jobs,
      member,
      candidate,
      env,
    })) {
      ensureCommit(build.sha);
      ensureCommit(build.workflowSha);
      if (build.event === 'pull_request_target')
        git('merge-base', '--is-ancestor', build.workflowSha, main);
      if (
        objectAt(build.workflowSha, WORKFLOW) !== workflow ||
        objectAt(build.sha, WORKFLOW) !== workflow
      ) {
        reason = 'the verified workflow differs from the candidate';
        continue;
      }
      const diff = classifyIosBuildGitRange({
        before: build.sha,
        after: candidate,
        cwd,
      });
      requireProof(
        diff.classification === 'classified',
        'iOS build inputs could not be compared',
      );
      if (!diff.relevant) return { candidate, build, pr: member.pr.number };
      reason = 'the verified tree is not equivalent for iOS';
    }
  }
  throw new Error(reason);
}

async function runStep(env = process.env, cwd = process.cwd()) {
  let proof;
  try {
    proof = await decide(env, cwd);
  } catch (error) {
    // Keep errors on one log line so no provider response becomes a command.
    console.log(
      `Fresh iOS build required: ${String(error.message).split(/\r?\n/, 1)[0]}`,
    );
    appendFileSync(env.GITHUB_OUTPUT, 'decision=build\n');
    return;
  }
  const { candidate, build, pr } = proof;
  const runUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${build.runId}`;
  const lines = [
    '### Reused iOS simulator build verification',
    '',
    `Candidate: \x60${candidate}\x60.`,
    '',
    'The checked-out trees have identical classified iOS build inputs and workflow configuration.',
    '',
    `- PR #${pr} used [run ${build.runId}](${runUrl}), verified tree \x60${build.sha}\x60.`,
    '',
  ];
  appendFileSync(
    env.GITHUB_OUTPUT,
    'decision=reuse\nevidence<<IOS_REUSE_EVIDENCE\n' +
      lines.join('\n') +
      '\nIOS_REUSE_EVIDENCE\n',
  );
}

if (invokedDirectly(import.meta.url)) await runStep();
