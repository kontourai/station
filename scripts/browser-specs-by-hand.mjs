#!/usr/bin/env node
// Browser specs of a branch, started by hand on GitHub's free machines.
// .github/workflows/browser-specs.yml runs main's copy of this file in three
// places; the branch under test is a second checkout.
//
//   browser-specs-by-hand.mjs wait [--minutes=20]
//   browser-specs-by-hand.mjs plan --root=<branch checkout> --specs=<names>
//   browser-specs-by-hand.mjs collect --root=<branch checkout> --specs=<paths> --results=<file> --out=<folder>
//   browser-specs-by-hand.mjs gave-way --specs=<paths> --out=<folder>
//   browser-specs-by-hand.mjs report --from=<folder>
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import {
  collectPublicFailures,
  isPrivateInEither,
} from './e2e-public-failures.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

/** The Gallery and Android have workflows of their own. */
const SUITES = new Set([
  'product',
  'extended',
  'smoke-live',
  'first-run',
  'starter-clean-install',
]);
/** A spec that pairs two Stations is about devices, whatever its area says. */
const PAIRS_STATIONS = /from '\.\/helpers\/peer-/;
/** `test(` calls one part may hold: about ten minutes of specs. */
const TESTS_PER_PART = 45;

/**
 * The branch's list of specs, read as text: nothing of the branch runs where
 * the parts are chosen, and no package is installed there. An entry written in
 * another form is not found, which leaves its spec out.
 */
export const readManifest = (text) =>
  [
    ...text.matchAll(
      /\bpath: '([^']+)',\s+bucket: '([^']+)',((?:(?!\bpath: ')[\s\S])*?)\bsurface: '([^']+)'/g,
    ),
  ].map(([, path, bucket, between, surface]) => ({
    path,
    bucket,
    surface,
    needsAccount: between.includes('requiresAccount:'),
  }));
const manifestOf = (root) =>
  readManifest(readFileSync(join(root, 'tests/e2e-manifest.mjs'), 'utf8'));

/** `tests/a.spec.ts`, `a.spec.ts` and `a` all name the same spec. */
const pathOf = (name) =>
  `tests/${name.replace(/^(\.\/)?tests\//, '').replace(/\.spec\.ts$/, '')}.spec.ts`;

/**
 * The parts to run. A name that is no spec is an error that gives its place,
 * not the name: it may be a private spec, and this log is public.
 */
export function planParts(names, manifest, read) {
  const entries = new Map(manifest.map((entry) => [entry.path, entry]));
  const asked =
    names.length > 0
      ? [...new Set(names.map(pathOf))]
      : manifest.map(({ path }) => path);
  asked.forEach((path, index) => {
    if (!entries.has(path))
      throw new Error(`Name ${index + 1} is no browser spec of this branch.`);
  });
  const runs = asked.filter(
    (path) =>
      SUITES.has(entries.get(path).bucket) &&
      !entries.get(path).needsAccount &&
      !isPrivateInEither(path, manifest) &&
      !PAIRS_STATIONS.test(read(path)),
  );
  const parts = [];
  for (const suite of SUITES) {
    let part;
    for (const path of runs) {
      if (entries.get(path).bucket !== suite) continue;
      const tests = read(path).match(/\btest\(/g)?.length ?? 1;
      // A part shares one Station. Other model fixtures can exhaust its
      // connection write limit before delivery recovery reaches its first send.
      if (path === 'tests/message-delivery-recovery.spec.ts') {
        parts.push({ suite, tests, specs: [path] });
        continue;
      }
      if (!part || part.tests + tests > TESTS_PER_PART) {
        part = { suite, tests: 0, specs: [] };
        parts.push(part);
      }
      part.tests += tests;
      part.specs.push(path);
    }
  }
  return {
    left: asked.length - runs.length,
    parts: parts.map(({ suite, specs }, index) => ({
      part: index + 1,
      suite,
      specs: specs.join(' '),
    })),
  };
}

/**
 * One result per asked spec, from the lines browser-specs-reporter.mjs wrote.
 * A test that was planned and never finished stays in `open`.
 */
export function specResults(specs, lines) {
  const found = new Map(
    specs.map((path) => [
      path,
      { path, passed: 0, skipped: 0, open: 0, failed: [] },
    ]),
  );
  // By test, so that the last attempt counts.
  const tests = new Map();
  for (const line of lines.split('\n').filter(Boolean)) {
    const entry = JSON.parse(line);
    const id = `${entry.file} ${entry.planned ?? entry.finished}`;
    if (entry.finished || !tests.has(id)) tests.set(id, entry);
  }
  for (const {
    file,
    title,
    outcome,
    error = 'no error text',
  } of tests.values()) {
    const result = found.get(file);
    if (!result) continue;
    if (outcome === undefined) result.open++;
    else if (outcome === 'skipped') result.skipped++;
    else if (outcome === 'unexpected') result.failed.push({ title, error });
    else result.passed++;
  }
  return [...found.values()];
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes are the input.
const COLOUR_CODES = /\u001b\[[0-9;]*m/g;
/** Text of a test in a Markdown table: one line, no markup, no mention. */
const cell = (text) =>
  text
    .replace(COLOUR_CODES, '')
    .split('\n')[0]
    .slice(0, 200)
    .replace(/[|`<>[\]@\\]/g, ' ')
    .trim();

const NOT_RUN =
  '**Not run, others needed the machines.** This says nothing about the specs. Use "Re-run failed jobs" later.';

/** Names for a note on the run's page: the first five, and how many more. */
const listed = (paths) => {
  const names = paths.map((path) => cell(path.replace(/^tests\//, '')));
  const more = names.length > 5 ? ` and ${names.length - 5} more` : '';
  return `${names.slice(0, 5).join(', ')}${more}`;
};
/** `2 of 3 files failed: a.spec.ts, b.spec.ts.` */
const named = (rows, total, state) =>
  `${rows.length} of ${total} files ${state}: ${listed(rows.map(({ path }) => path))}.`;

/** Red first. Only a run in which every file ran is ever green. */
export function renderReport(results, left, sha) {
  const state = ({ gaveWay, passed, skipped, open, failed }) => {
    if (gaveWay) return 'not run';
    if (failed.length > 0) return 'failed';
    if (open > 0) return 'did not finish';
    if (passed > 0) return 'passed';
    return skipped > 0 ? 'skipped' : 'did not finish';
  };
  const order = ['failed', 'did not finish', 'not run', 'skipped', 'passed'];
  const rows = results
    .map((result) => ({ ...result, state: state(result) }))
    .sort(
      (a, b) =>
        order.indexOf(a.state) - order.indexOf(b.state) ||
        a.path.localeCompare(b.path),
    );
  const only = (wanted) => rows.filter((row) => row.state === wanted);
  const count = (wanted) => only(wanted).length;
  return {
    note: ['failed', 'did not finish', 'not run']
      .filter((wanted) => count(wanted) > 0)
      .map((wanted) =>
        named(
          only(wanted),
          rows.length,
          wanted === 'not run' ? 'were not run' : wanted,
        ),
      )
      .join(' '),
    red:
      rows.length === 0 ||
      count('failed') + count('did not finish') + count('not run') > 0,
    text: [
      ...(count('not run') > 0 ? [NOT_RUN, ''] : []),
      `### Browser specs of \`${sha.slice(0, 10)}\``,
      '',
      order.map((name) => `${count(name)} ${name}`).join(', '),
      ...(left > 0
        ? [
            '',
            `${left} not run here: they are about access, sign-in or devices, or need an account or a workflow of their own.`,
          ]
        : []),
      '',
      '| File | Result | Tests | First failure |',
      '| --- | --- | --- | --- |',
      ...rows.map(({ path, state: name, passed, open = 0, failed }) => {
        const [first] = failed;
        return `| ${path.replace(/^tests\//, '')} | ${name} | ${name === 'not run' ? '' : `${passed} of ${passed + open + failed.length}`} | ${first ? `${cell(first.title)}: ${cell(first.error)}` : ''} |`;
      }),
      '',
    ].join('\n'),
  };
}

const COMES_FIRST = new Set([
  'pull_request',
  'pull_request_target',
  'merge_group',
]);
/** Every job is queued for some seconds; this long means it waits. */
const WAITS_AFTER_MS = 60_000;
/** Hosted machines this account may use at one time, of all kinds together. */
const PLACES = 20;
const MERGE_RESERVE = 5;
const labelled = (job, pattern) =>
  (job.labels ?? []).some((label) => pattern.test(label));

const hosted = (job) =>
  job.status === 'in_progress' && !labelled(job, /^self-hosted$/);

/**
 * Jobs that wait for a machine this run would take: Linux ones, and every
 * kind once all places are taken. A job that waits for a Mac or for Windows
 * while places are free waits for nothing we hold. `first` are the jobs of
 * pull requests and the merge queue, `all` those of every run.
 */
export function waitingJobs(first, all, now = Date.now()) {
  const taken = all.filter(hosted).length;
  return first.filter(
    (job) =>
      job.status === 'queued' &&
      now - Date.parse(job.created_at) > WAITS_AFTER_MS &&
      (taken >= PLACES || labelled(job, /^ubuntu-/)),
  ).length;
}

// Read every page before deciding the extra runner fits. A merge group
// can be queued before its first jobs appear in the API.
async function* pages(read, path, field) {
  for (let page = 1; ; page++) {
    const data = await read(`${path}&per_page=100&page=${page}`);
    if (!Number.isSafeInteger(data.total_count))
      throw new Error('Missing Actions result count.');
    yield* data[field];
    if (page * 100 >= data.total_count) return;
    if (!data[field].length) throw new Error('Incomplete Actions listing.');
  }
}

async function waitReason(read, short) {
  const first = [];
  const all = [];
  const seen = new Set();
  for (const status of ['queued', 'in_progress']) {
    for await (const run of pages(read, `?status=${status}`, 'workflow_runs')) {
      if (seen.has(run.id)) continue;
      seen.add(run.id);
      if (run.event === 'merge_group' && process.env.BROWSER_QUEUE)
        return 'The merge queue has priority.';
      // One short job at a time. Account for it even before GitHub lists it.
      if (short && String(run.id) === process.env.GITHUB_RUN_ID) continue;
      for await (const job of pages(
        read,
        `/${run.id}/jobs?filter=latest`,
        'jobs',
      )) {
        all.push(job);
        if (COMES_FIRST.has(run.event)) first.push(job);
      }
    }
  }
  if (short && all.filter(hosted).length + 1 > PLACES - MERGE_RESERVE)
    return 'Leaving five hosted places for the merge queue.';
  const waiting = waitingJobs(first, all);
  return waiting ? `${waiting} job(s) of others wait for a machine.` : null;
}

/** `true` as soon as no pull request or merge group waits for our machines. */
async function machinesAreFree(minutes) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env;
  const read = async (path) => {
    const response = await fetch(
      `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs${path}`,
      { headers: { authorization: `Bearer ${GITHUB_TOKEN}` } },
    );
    if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
    return response.json();
  };
  const short = process.env.BROWSER_QUEUE === 'short';
  const end = Date.now() + minutes * 60_000;
  for (;;) {
    const reason = await waitReason(read, short);
    if (!reason) {
      console.log('Nobody else waits for a machine: going ahead.');
      return true;
    }
    console.log(reason);
    // The extra runner is already allocated. Release it promptly.
    if (short) return false;
    if (Date.now() >= end) return false;
    await new Promise((done) => setTimeout(done, 120_000));
  }
}

async function main([command, ...args]) {
  const options = Object.fromEntries(
    args.map((argument) => {
      const match = /^--(root|specs|results|out|from|minutes)=([\s\S]*)$/.exec(
        argument,
      );
      if (!match) throw new Error('Unknown argument.');
      return match.slice(1);
    }),
  );
  const names = (options.specs ?? '').split(/[\s,]+/).filter(Boolean);
  const { GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
  if (command === 'wait') {
    if (await machinesAreFree(Number(options.minutes ?? 0))) return;
    if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, 'gave-way=true\n');
    console.log(
      '::error title=Not run::Others needed the machines. Use "Re-run failed jobs" later.',
    );
    process.exitCode = 1;
  } else if (command === 'gave-way') {
    mkdirSync(options.out, { recursive: true });
    writeFileSync(
      join(options.out, 'results.json'),
      JSON.stringify(
        names.map((path) => ({ path, gaveWay: true, failed: [] })),
      ),
    );
  } else if (command === 'plan') {
    const read = (path) => readFileSync(join(options.root, path), 'utf8');
    const short = process.env.BROWSER_QUEUE === 'short';
    if (short && !names.length)
      throw new Error('Name specs for the short queue.');
    const plan = planParts(names, manifestOf(options.root), read);
    if (short && plan.parts.length > 2)
      throw new Error(
        'The short queue accepts at most two parts. Use the ordinary queue.',
      );
    for (const { part, suite, specs } of plan.parts)
      console.log(`Part ${part}, ${suite}: ${specs}`);
    console.log(`${plan.left} spec(s) are not run here.`);
    if (plan.parts.length === 0) throw new Error('No spec is left to run.');
    // The first place that names files: only those the plan runs.
    const runs = plan.parts.flatMap(({ specs }) => specs.split(' '));
    console.log(
      `::notice title=Browser specs::${runs.length} to run: ${listed(runs)}. ${plan.left} left out.`,
    );
    if (GITHUB_OUTPUT)
      appendFileSync(
        GITHUB_OUTPUT,
        `parts=${JSON.stringify(plan.parts)}\nleft=${plan.left}\n`,
      );
  } else if (command === 'collect') {
    mkdirSync(options.out, { recursive: true });
    collectPublicFailures(
      join(options.root, 'test-results'),
      join(options.out, 'failed'),
      manifestOf(options.root),
    );
    const lines = existsSync(options.results)
      ? readFileSync(options.results, 'utf8')
      : '';
    const results = specResults(names, lines);
    writeFileSync(join(options.out, 'results.json'), JSON.stringify(results));
    const { red, note } = renderReport(results, 0, '');
    // Also when the runner ended well: "Re-run failed jobs" must repeat a part
    // whose results are red or missing, not only the report about it.
    if (red) {
      console.log(`::error title=Red in this part::${note}`);
      process.exitCode = 1;
    }
  } else if (command === 'report' && process.env.GAVE_WAY === 'true') {
    console.log(NOT_RUN);
    if (GITHUB_STEP_SUMMARY)
      appendFileSync(GITHUB_STEP_SUMMARY, `${NOT_RUN}\n`);
    process.exitCode = 1;
  } else if (command === 'report') {
    const planned = JSON.parse(process.env.PARTS).flatMap(({ specs }) =>
      specs.split(' '),
    );
    const files = existsSync(options.from)
      ? readdirSync(options.from, { recursive: true })
          .map(String)
          .filter((path) => basename(path) === 'results.json')
      : [];
    const delivered = new Map(
      files
        .flatMap((path) =>
          JSON.parse(readFileSync(join(options.from, path), 'utf8')),
        )
        .map((result) => [result.path, result]),
    );
    const { red, text, note } = renderReport(
      planned.map(
        (path) =>
          delivered.get(path) ?? { path, passed: 0, skipped: 0, failed: [] },
      ),
      Number(process.env.LEFT),
      process.env.SHA,
    );
    console.log(text);
    if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${text}\n`);
    if (red) {
      console.log(`::error title=Browser specs::${note}`);
      process.exitCode = 1;
    } else if ((process.env.RUN || 'success') !== 'success') {
      const ended =
        'The table shows no failed file, but a part ended with an error. Its log says why; this run does not count as a pass.';
      console.log(`::error title=Browser specs::${ended}`);
      if (GITHUB_STEP_SUMMARY)
        appendFileSync(GITHUB_STEP_SUMMARY, `**${ended}**\n`);
      process.exitCode = 1;
    }
  } else
    throw new Error(
      'usage: browser-specs-by-hand.mjs wait|plan|collect|gave-way|report',
    );
}

if (invokedDirectly(import.meta.url)) await main(process.argv.slice(2));
