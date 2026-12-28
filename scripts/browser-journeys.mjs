// The matrix sends counts and known case numbers only. Never send Playwright
// titles, errors, screenshots, traces or arbitrary strings to the issue writer.
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, sep } from 'node:path';
import { PRODUCT_E2E_EXECUTION_PROFILE as profile } from '../tests/e2e-manifest.mjs';
import { planParts, readManifest } from './browser-specs-by-hand.mjs';
import { isPrivateInEither } from './e2e-public-failures.mjs';
import {
  execFileSyncBounded,
  spawnSyncBounded,
} from './lib/bounded-capture.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

// Keep the manual runner's privacy checks, including both manifests,
// account requirements and imports of helpers that pair two Stations.
export const groups = [
  'product-1',
  'product-2',
  'product-3',
  'extended',
  'smoke-live,first-run,starter-clean-install',
];

// Long files measured on hosted Ubuntu on 25 December. Estimate unmeasured
// work from test declarations, with one worker for exclusive files.
const seconds = {
  'task-first-home': 264,
  'toolbar-reachability': 241,
  'chat-settings-and-task-notices': 188,
  'new-project-choices': 162,
  'status-token-contrast': 156,
  'project-architecture': 150,
  'personal-board-authoring': 150,
};

export function journeyPlan(source, readSpec) {
  const manifest = readManifest(source);
  if (
    manifest.some(
      ({ path }) => !/^tests\/(?:android\/)?[\w-]+\.spec\.ts$/.test(path),
    )
  )
    throw Error('Invalid spec path');
  const texts = new Map();
  const load = (path) => {
    if (!texts.has(path)) texts.set(path, readSpec(path));
    return texts.get(path);
  };
  const eligible = new Set(
    planParts([], manifest, load).parts.flatMap((part) =>
      part.specs.split(' '),
    ),
  );
  const product = manifest
    .filter((m) => m.bucket === 'product' && eligible.has(m.path))
    .map(({ path }) => {
      const cost =
        seconds[path.slice(6, -8)] ??
        9.1 * (load(path).match(/\btest\(/g)?.length || 1);
      return {
        path,
        cost:
          cost /
          (profile.parallelSafe.includes(path) ? profile.parallelWorkers : 1),
      };
    });
  const totals = [0, 0, 0];
  const shards = new Map();
  for (const { path, cost } of product.sort((a, b) => b.cost - a.cost)) {
    const i = totals.indexOf(Math.min(...totals));
    shards.set(path, groups[i]);
    totals[i] += cost;
  }
  return manifest.map((m) => ({
    ...m,
    group: eligible.has(m.path)
      ? (shards.get(m.path) ??
        groups.find((group) => group.split(',').includes(m.bucket)))
      : undefined,
  }));
}

export function suiteCommands(manifest, group) {
  const suites = new Map();
  if (!groups.includes(group)) throw Error('Unknown browser group');
  for (const { path, bucket, group: assigned } of manifest) {
    if (assigned !== group) continue;
    if (!suites.has(bucket)) suites.set(bucket, [`--suite=${bucket}`]);
    suites.get(bucket).push(`--spec=${path}`);
  }
  return [...suites.values()];
}

function runJourneys() {
  const plan = journeyPlan(read('tests/e2e-manifest.mjs'), read);
  const commands = suiteCommands(plan, process.env.BUCKETS);
  if (!commands.length) throw Error('No public specs assigned');
  for (const args of commands) {
    const result = spawnSyncBounded(
      process.execPath,
      ['scripts/run-e2e-suite.mjs', ...args],
      { stdio: 'inherit' },
    );
    if (result.status !== 0) process.exitCode = 1;
  }
}

// 2026-12-27 on dcc0da7708. Never add cases to this list.
// Remove each case in the same commit that fixes it.
// The numbers are original source locations, not an assumption about today's lines.
/** @type {Array<[string, number, string, string?]>} */
const baseline = [
  [
    'mobile-chat-composer',
    440,
    'ChatDock sends scoped file and conversation references while preserving a cited passage across reload',
  ],
  [
    'mobile-chat-composer',
    5684,
    'every mobile composer sheet renders an opaque panel surface (dark, #992)',
  ],
  [
    'new-chat-provider-managed',
    481,
    'new chat lists persisted engine defaults and keeps selected and hovered text accessible',
  ],
  [
    'task-first-home',
    528,
    'does not offer Start from a restored engine row before live detection checks it',
  ],
  [
    'task-first-home',
    1065,
    'carries a provider/model chosen in the draft through Send',
  ],
  [
    'task-first-home',
    1168,
    'switches an exact provider/model from the composer and restores focus',
  ],
  [
    'task-first-home',
    1775,
    'desktop active work reveals real files and task context beside usable chat',
  ],
  [
    'task-first-home',
    3622,
    'profiles navigation between primary destinations at 1440px',
  ],
  [
    'chat-settings-and-task-notices',
    291,
    'Done stays visible and hittable while the settings panel is scrolled anywhere',
    'chat settings and task notices (phone)',
  ],
  [
    'chat-settings-and-task-notices',
    416,
    'Done hover keeps readable contrast (light)',
  ],
];
export const known = baseline.map(([name, line, title, parent]) => ({
  path: `tests/${name}.spec.ts`,
  line,
  title,
  parent,
  date: '2026-12-27',
}));

// One append per event survives an interrupted suite. Only the final counts
// leave the runner. An uncompleted test never becomes an implicit success.
export default class JourneyReporter {
  onBegin(_config, suite) {
    for (const test of suite.allTests()) {
      const file = relative(process.cwd(), test.location.file)
        .split(sep)
        .join('/');
      const prior = known.findIndex(
        (k) =>
          k.path === file &&
          k.title === test.title &&
          (!k.parent || k.parent === test.parent.title),
      );
      appendFileSync(
        process.env.BROWSER_SPECS_RESULTS,
        `${JSON.stringify({ id: test.id, file, prior })}\n`,
      );
    }
  }
  onTestEnd(test, result) {
    appendFileSync(
      process.env.BROWSER_SPECS_RESULTS,
      `${JSON.stringify({ id: test.id, status: result.status, durationMs: result.duration })}\n`,
    );
  }
  printsToStdio() {
    return false;
  }
}

function selected(manifest, buckets) {
  return manifest.flatMap((m, index) => (m.group === buckets ? [index] : []));
}

/** @returns {Array<{index:number, durationMs:number, passed:number, failed:number, blocked:number, missing:number, known:number[]}>} */
export function countCases(manifest, buckets, events) {
  const byFile = new Map(
    selected(manifest, buckets).map((index) => [
      manifest[index].path,
      {
        index,
        durationMs: 0,
        passed: 0,
        failed: 0,
        blocked: 0,
        missing: 0,
        known: [],
      },
    ]),
  );
  const tests = new Map();
  for (const e of events) {
    if (e.file) {
      if (!byFile.has(e.file) || tests.has(e.id))
        throw Error('Unexpected test plan');
      tests.set(e.id, { ...e, status: 'interrupted' });
    } else {
      const test = tests.get(e.id);
      if (!test) throw Error('Unplanned result');
      test.status = e.status;
      test.durationMs = (test.durationMs ?? 0) + (e.durationMs ?? 0);
    }
  }
  for (const { file, status, prior, durationMs } of tests.values()) {
    const row = byFile.get(file);
    row.durationMs += durationMs ?? 0;
    if (status === 'passed') row.passed++;
    else if (status === 'skipped') row.blocked++;
    else if (status === 'failed' || status === 'timedOut') {
      row.failed++;
      if (known[prior]?.path === file && !row.known.includes(prior))
        row.known.push(prior);
    } else row.missing++;
  }
  return [...byFile.values()];
}

const read = (path) => readFileSync(path, 'utf8');
function collect({
  RUNNER_TEMP: dir,
  BUCKETS: buckets,
  SOURCE: sha,
  OUTCOME: outcome,
}) {
  const manifest = journeyPlan(read('tests/e2e-manifest.mjs'), read);
  const file = join(dir, 'events.ndjson');
  const events = existsSync(file)
    ? read(file)
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  const rows = countCases(manifest, buckets, events);
  writeFileSync(
    join(dir, 'counts.json'),
    JSON.stringify({ sha, buckets, ok: outcome === 'success', rows }),
    { flag: 'wx' },
  );
}

function validRows(part, manifest, buckets, sha) {
  const expected = selected(manifest, buckets);
  return (
    part?.sha === sha &&
    part.buckets === buckets &&
    Array.isArray(part.rows) &&
    part.rows.length === expected.length &&
    part.rows.every(
      (row, i) =>
        row?.index === expected[i] &&
        [
          row.passed,
          row.failed,
          row.blocked,
          row.missing,
          row.durationMs,
        ].every((n) => Number.isSafeInteger(n) && n >= 0) &&
        Array.isArray(row.known) &&
        row.known.length <= row.failed &&
        new Set(row.known).size === row.known.length &&
        row.known.every(
          (id) =>
            Number.isSafeInteger(id) &&
            known[id]?.path === manifest[row.index].path,
        ),
    )
  );
}

export function verdict(manifest, files, parts, sha, success) {
  const problems = [];
  const rows = new Map();
  const paths = manifest.map((entry) => entry.path);
  if (
    !paths.length ||
    new Set(paths).size !== paths.length ||
    files.length !== paths.length ||
    new Set(files).size !== files.length ||
    files.some((file) => !paths.includes(file))
  )
    problems.push('Invalid spec inventory');
  if (!success) problems.push('One or more groups did not succeed');
  for (const [i, buckets] of groups.entries()) {
    const part = parts[i];
    if (!validRows(part, manifest, buckets, sha)) {
      problems.push(`Missing or invalid group ${buckets}`);
      continue;
    }
    if (part.ok !== true) problems.push(`Unsuccessful group ${buckets}`);
    for (const row of part.rows) rows.set(row.index, row);
  }
  let passed = 0,
    excluded = 0;
  for (const [i, entry] of manifest.entries()) {
    if (!entry.group) {
      excluded++;
      continue;
    }
    if (isPrivateInEither(entry.path, manifest) || entry.needsAccount) {
      problems.push('Invalid public selection');
      continue;
    }
    const label = entry.path;
    const row = rows.get(i);
    if (!row || !(row.passed + row.failed + row.blocked + row.missing)) {
      problems.push(`Missing — ${label}`);
      continue;
    }
    if (row.failed > row.known.length)
      problems.push(
        `NEW failure — ${label} × ${row.failed - row.known.length}`,
      );
    for (const id of row.known) {
      const k = known[id];
      problems.push(`Known failure — ${label} (${k.date}, case ${id + 1})`);
    }
    if (row.blocked) problems.push(`Blocked — ${label} × ${row.blocked}`);
    if (row.missing) problems.push(`Unfinished — ${label} × ${row.missing}`);
    if (!row.failed && !row.blocked && !row.missing) passed++;
  }
  const green = problems.length === 0 && passed > 0;
  return {
    green,
    body: [
      `${green ? 'Green' : 'Red'} · ${sha} · ${paths.length} specs · ${passed} passed · ${excluded} files run elsewhere`,
      ...problems,
    ].join('\n'),
  };
}

// Only the trusted workflow checkout runs with issues:write. Match our own
// run across attempts and update its entry instead of posting duplicates.
/** @param {Record<string, string | undefined>} env */
export async function record(
  github,
  context,
  core,
  env = process.env,
  readSpec = (path) =>
    execFileSyncBounded('git', ['show', `${env.SOURCE}:${path}`], {
      encoding: 'utf8',
    }),
) {
  const {
    RUNNER_TEMP: dir,
    SOURCE: sha,
    ISSUE: issue,
    OUTCOME: outcome,
    GITHUB_RUN_ATTEMPT: attempt,
  } = env;
  const manifest = sha
    ? journeyPlan(read(join(dir, 'manifest')), readSpec)
    : [];
  const files = read(join(dir, 'paths'))
    .split('\n')
    .filter((p) => /^tests\/(android\/)?[^/]+\.spec\.ts$/.test(p));
  const parts = groups.map((_, i) => {
    try {
      return JSON.parse(
        read(join(dir, 'parts', `journeys-${attempt}-${i}`, 'counts.json')),
      );
    } catch {
      return null;
    }
  });
  const result = verdict(
    manifest,
    files,
    parts,
    sha || 'unresolved commit',
    outcome === 'success' && Boolean(sha),
  );
  const link = `https://github.com/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`;
  const body = `${link}\n\n${result.body.replaceAll('\n', '  \n')}`;
  await core.summary.addRaw(body).write();
  if (!result.green)
    core.setFailed(
      'Incomplete or failed browser journeys. See the run summary.',
    );
  if (!/^[1-9]\d*$/.test(issue))
    throw Error('Set BROWSER_HEALTH_ISSUE to the browser history issue');
  const target = { ...context.repo, issue_number: Number(issue) };
  const api = github.rest.issues;
  const { data } = await api.get(target);
  if (data.pull_request || data.title !== 'Browser journeys: nightly runs')
    throw Error('Wrong browser history issue');
  for await (const page of github.paginate.iterator(api.listComments, {
    ...target,
    per_page: 100,
  })) {
    const prior = page.data.find(
      (c) =>
        c.user?.login === 'github-actions[bot]' &&
        c.body?.startsWith(`${link}\n`),
    );
    if (prior) {
      if (prior.body !== body)
        await api.updateComment({
          ...context.repo,
          comment_id: prior.id,
          body,
        });
      return;
    }
  }
  await api.createComment({ ...target, body });
}

if (invokedDirectly(import.meta.url)) {
  try {
    if (process.argv[2] === 'run') runJourneys();
    else collect(process.env);
  } catch {
    console.error('Invalid browser results');
    process.exitCode = 1;
  }
}
