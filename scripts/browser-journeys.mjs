// The matrix sends counts and numeric case positions only. Never send Playwright
// titles, errors, screenshots, traces or arbitrary strings to the issue writer.
import {
  appendFileSync,
  existsSync,
  readFileSync,
  statSync,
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
const linuxShards = {
  product: ['product-1', 'product-2', 'product-3'],
  extended: ['extended-1', 'extended-2'],
};
export const groups = [
  ...linuxShards.product,
  ...linuxShards.extended,
  'smoke-live,first-run,starter-clean-install',
  'macos',
];

// These two specs need local Arial and installed Chrome respectively.
// Keep them behind the same public-file selection as every other spec.
const macSpecs = new Set([
  'tests/home-font-swap.spec.ts',
  'tests/task-review.spec.ts',
]);

// Estimate unmeasured work from test declarations. Only parallel-safe
// product files share workers. Extended uses one worker per Station.
const seconds = {
  'task-first-home': 264,
  'toolbar-reachability': 241,
  'chat-settings-and-task-notices': 188,
  'new-project-choices': 162,
  'status-token-contrast': 156,
  'project-architecture': 150,
  'personal-layouts': 150,
  // Extended file durations from Ubuntu run 53231400230.
  'home-dashboard': 354,
  'notifications-inbox': 190,
  'automation-restart': 185,
  'coding-stack-navigation': 133,
  'task-code-review': 110,
  'restart-while-asked': 109,
  'minimal-host': 99,
  'basis-answer-lifecycle': 95,
  'enterprise-pane-lifecycle': 92,
};

function estimateSeconds({ path, bucket }, load) {
  const cost =
    seconds[path.slice(6, -8)] ??
    9.1 * (load(path).match(/\btest\(/g)?.length || 1);
  return bucket === 'product' && profile.parallelSafe.includes(path)
    ? cost / profile.parallelWorkers
    : cost;
}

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
  const shards = new Map();
  for (const path of macSpecs) shards.set(path, 'macos');
  for (const [bucket, names] of Object.entries(linuxShards)) {
    const files = manifest
      .filter(
        (m) =>
          m.bucket === bucket && eligible.has(m.path) && !macSpecs.has(m.path),
      )
      .map((m) => ({ path: m.path, cost: estimateSeconds(m, load) }));
    const totals = names.map(() => 0);
    for (const { path, cost } of files.sort((a, b) => b.cost - a.cost)) {
      const i = totals.indexOf(Math.min(...totals));
      shards.set(path, names[i]);
      totals[i] += cost;
    }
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
  // Select before Playwright plans cases. The Windows benchmark has its own
  // reference host and the live Claude check requires an explicit account.
  // A renamed opt-in case fails closed as a skip, just like any other skip.
  const smoke = suites.get('smoke-live');
  if (
    smoke?.includes(
      '--spec=tests/interactive-workspace-performance-bridge.spec.ts',
    )
  )
    smoke.push(
      '--grep=^(?!.*interactive-workspace-performance-bridge\\.spec\\.ts .* executes isolated real Station targets and aggregates one build receipt$).*',
    );
  const extended = suites.get('extended');
  if (extended?.includes('--spec=tests/task-review.spec.ts'))
    extended.push(
      '--grep=^(?!.*task-review\\.spec\\.ts .* live Claude replies through its bound tool with verified commit evidence$).*',
    );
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

// One append per event survives an interrupted suite. An uncompleted test
// never becomes an implicit success.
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

/** @returns {Array<{index:number, durationMs:number, passed:number, failed:number, failedCases:number[], blocked:number, missing:number, known:number[]}>} */
export function countCases(manifest, buckets, events) {
  const byFile = new Map(
    selected(manifest, buckets).map((index) => [
      manifest[index].path,
      {
        index,
        durationMs: 0,
        passed: 0,
        failed: 0,
        failedCases: [],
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
  // Map iteration follows the plan, even when workers finish out of order.
  // Count every planned case in its own file, including skips and interruptions.
  for (const { file, status, prior, durationMs } of tests.values()) {
    const row = byFile.get(file);
    row.durationMs += durationMs ?? 0;
    if (status === 'passed') row.passed++;
    else if (status === 'skipped') row.blocked++;
    else if (status === 'failed' || status === 'timedOut') {
      row.failed++;
      row.failedCases.push(row.passed + row.failed + row.blocked + row.missing);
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

function validFailurePositions(row) {
  const total = row.passed + row.failed + row.blocked + row.missing;
  return (
    Array.isArray(row.failedCases) &&
    row.failedCases.length === row.failed &&
    row.failedCases.every(
      (value, i, positions) =>
        Number.isSafeInteger(value) &&
        value > (i === 0 ? 0 : positions[i - 1]) &&
        value <= total,
    )
  );
}

function validRows(part, manifest, buckets, sha) {
  const expected = selected(manifest, buckets);
  return (
    part?.sha === sha &&
    Object.keys(part).length === 4 &&
    typeof part.ok === 'boolean' &&
    part.buckets === buckets &&
    Array.isArray(part.rows) &&
    part.rows.length === expected.length &&
    part.rows.every(
      (row, i) =>
        row?.index === expected[i] &&
        Object.keys(row).length === 8 &&
        [
          row.passed,
          row.failed,
          row.blocked,
          row.missing,
          row.durationMs,
        ].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 86_400_000) &&
        validFailurePositions(row) &&
        Array.isArray(row.known) &&
        row.known.length <= known.length &&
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
    problems.push(['inventory']);
  if (!success) problems.push(['run']);
  for (const [i, buckets] of groups.entries()) {
    const part = parts[i];
    if (!validRows(part, manifest, buckets, sha)) {
      problems.push(['invalid', i]);
      continue;
    }
    if (part.ok !== true) problems.push(['unsuccessful', i]);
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
      problems.push(['selection']);
      continue;
    }
    const row = rows.get(i);
    if (!row || !(row.passed + row.failed + row.blocked + row.missing)) {
      problems.push(['missing', i]);
      continue;
    }
    if (row.failed > row.known.length)
      problems.push(['failed', i, row.failed - row.known.length]);
    for (const id of row.known) problems.push(['known', i, id + 1]);
    if (row.blocked) problems.push(['blocked', i, row.blocked]);
    if (row.missing) problems.push(['unfinished', i, row.missing]);
    if (!row.failed && !row.blocked && !row.missing) passed++;
  }
  return { passed, excluded, problems };
}

function sourceFile(sha, path) {
  return execFileSyncBounded('git', ['show', `${sha}:${path}`], {
    encoding: 'utf8',
  });
}

// Read the target as data. Only names eligible on both revisions can leave
// this job, and their positions match the tested manifest, including gaps.
export function publicNames(main, tested) {
  const allowed = new Set(
    main.filter((entry) => entry.group).map((entry) => entry.path),
  );
  return tested.map(({ path, group, needsAccount }) =>
    group &&
    !needsAccount &&
    allowed.has(path) &&
    !isPrivateInEither(path, tested)
      ? path
      : null,
  );
}

export function assess(env, readSpec = (path) => sourceFile(env.SOURCE, path)) {
  const {
    RUNNER_TEMP: dir,
    SOURCE: sha,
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
      const path = join(
        dir,
        'parts',
        `journeys-${attempt}-${groups[i] === 'macos' ? 'macos' : i}`,
        'counts.json',
      );
      if (statSync(path).size > 256 * 1024) return null;
      return JSON.parse(read(path));
    } catch {
      return null;
    }
  });
  return {
    sha,
    attempt,
    ...verdict(
      manifest,
      files,
      parts,
      sha,
      outcome === 'success' && Boolean(sha),
    ),
  };
}

function output(key, value) {
  const json = JSON.stringify(value);
  if (json.length > 60_000) throw Error('Browser result too large');
  appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${json}\n`);
}

if (invokedDirectly(import.meta.url)) {
  try {
    if (process.argv[2] === 'run') runJourneys();
    else if (process.argv[2] === 'names') {
      const main = journeyPlan(read('tests/e2e-manifest.mjs'), read);
      const { SOURCE, GITHUB_SHA } = process.env;
      const tested =
        SOURCE === GITHUB_SHA
          ? main
          : journeyPlan(sourceFile(SOURCE, 'tests/e2e-manifest.mjs'), (path) =>
              sourceFile(SOURCE, path),
            );
      output('names', publicNames(main, tested));
    } else if (process.argv[2] === 'assess')
      output('result', assess(process.env));
    else collect(process.env);
  } catch {
    console.error('Invalid browser results');
    process.exitCode = 1;
  }
}
