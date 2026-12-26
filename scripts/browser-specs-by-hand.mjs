#!/usr/bin/env node
// Browser specs of a branch, started by hand on GitHub's free machines.
// .github/workflows/browser-specs.yml runs main's copy of this file in three
// places; the branch under test is a second checkout.
//
//   browser-specs-by-hand.mjs wait [--minutes=20]
//   browser-specs-by-hand.mjs plan --root=<branch checkout> --specs=<names>
//   browser-specs-by-hand.mjs collect --root=<branch checkout> --specs=<paths> --out=<folder>
//   browser-specs-by-hand.mjs report --from=<folder>
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  collectPublicFailures,
  isPrivateSpec,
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
/** These answer only with a real account of an engine. */
const NEEDS_ACCOUNT = new Set([
  'tests/agents-new-cli-turn.spec.ts',
  'tests/agents-new-muse-echo-turn.spec.ts',
]);
/** A spec that pairs two Stations is about devices, whatever its area says. */
const PAIRS_STATIONS = /from '\.\/helpers\/peer-/;
/** `test(` calls one part may hold: about ten minutes of specs. */
const TESTS_PER_PART = 45;

const manifestOf = async (root) =>
  (await import(pathToFileURL(resolve(root, 'tests/e2e-manifest.mjs')).href))
    .e2eManifest;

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
      !NEEDS_ACCOUNT.has(path) &&
      !isPrivateSpec(path, manifest) &&
      !PAIRS_STATIONS.test(read(path)),
  );
  const parts = [];
  for (const suite of SUITES) {
    let part;
    for (const path of runs) {
      if (entries.get(path).bucket !== suite) continue;
      const tests = read(path).match(/\btest\(/g)?.length ?? 1;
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

/** One result per asked spec, from every Playwright report below `results`. */
export function specResults(specs, results) {
  const found = new Map(
    specs.map((path) => [path, { path, passed: 0, skipped: 0, failed: [] }]),
  );
  const visit = (suite) => {
    for (const spec of suite.specs ?? []) {
      const result = found.get(`tests/${spec.file.replace(/^tests\//, '')}`);
      for (const test of result ? spec.tests : []) {
        if (test.status === 'skipped') result.skipped++;
        else if (test.status === 'unexpected')
          result.failed.push({
            title: spec.title,
            error: test.results.at(-1)?.error?.message ?? 'no error text',
          });
        else result.passed++;
      }
    }
    for (const child of suite.suites ?? []) visit(child);
  };
  const files = existsSync(results)
    ? readdirSync(results, { recursive: true })
        .map(String)
        .filter((path) => basename(path) === 'report.json')
    : [];
  for (const file of files)
    for (const suite of JSON.parse(readFileSync(join(results, file), 'utf8'))
      .suites ?? [])
      visit(suite);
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

/** Red first, then what did not finish; those two make the run red. */
export function renderReport(results, left, sha) {
  const state = ({ passed, skipped, failed }) => {
    if (failed.length > 0) return 'failed';
    if (passed > 0) return 'passed';
    return skipped > 0 ? 'skipped' : 'did not finish';
  };
  const order = ['failed', 'did not finish', 'skipped', 'passed'];
  const rows = results
    .map((result) => ({ ...result, state: state(result) }))
    .sort(
      (a, b) =>
        order.indexOf(a.state) - order.indexOf(b.state) ||
        a.path.localeCompare(b.path),
    );
  const count = (wanted) => rows.filter((row) => row.state === wanted).length;
  return {
    red: rows.length === 0 || count('failed') + count('did not finish') > 0,
    text: [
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
      ...rows.map(({ path, state: name, passed, failed }) => {
        const [first] = failed;
        return `| ${path.replace(/^tests\//, '')} | ${name} | ${passed} of ${passed + failed.length} | ${first ? `${cell(first.title)}: ${cell(first.error)}` : ''} |`;
      }),
      '',
    ].join('\n'),
  };
}

/** Runs of pull requests and the merge queue that wait for a machine. */
export const waitingRuns = (runs) =>
  runs.filter(({ event }) =>
    ['pull_request', 'pull_request_target', 'merge_group'].includes(event),
  ).length;

async function waitForOthers(minutes) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env;
  const end = Date.now() + minutes * 60_000;
  for (;;) {
    const response = await fetch(
      `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs?status=queued&per_page=100`,
      { headers: { authorization: `Bearer ${GITHUB_TOKEN}` } },
    );
    if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
    const waiting = waitingRuns((await response.json()).workflow_runs);
    if (waiting === 0) return;
    if (Date.now() >= end)
      throw new Error(
        `Gave way: ${waiting} run(s) of pull requests or the merge queue wait for a machine. Use "Re-run failed jobs" later.`,
      );
    console.log(`${waiting} run(s) wait for a machine; looking again soon.`);
    await new Promise((done) => setTimeout(done, 60_000));
  }
}

async function main([command, ...args]) {
  const options = Object.fromEntries(
    args.map((argument) => {
      const match = /^--(root|specs|out|from|minutes)=([\s\S]*)$/.exec(
        argument,
      );
      if (!match) throw new Error('Unknown argument.');
      return match.slice(1);
    }),
  );
  const names = (options.specs ?? '').split(/[\s,]+/).filter(Boolean);
  const { GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
  if (command === 'wait') {
    await waitForOthers(Number(options.minutes ?? 0));
  } else if (command === 'plan') {
    const read = (path) => readFileSync(join(options.root, path), 'utf8');
    const plan = planParts(names, await manifestOf(options.root), read);
    for (const { part, suite, specs } of plan.parts)
      console.log(`Part ${part}, ${suite}: ${specs}`);
    console.log(`${plan.left} spec(s) are not run here.`);
    if (plan.parts.length === 0) throw new Error('No spec is left to run.');
    if (GITHUB_OUTPUT)
      appendFileSync(
        GITHUB_OUTPUT,
        `parts=${JSON.stringify(plan.parts)}\nleft=${plan.left}\n`,
      );
  } else if (command === 'collect') {
    const results = join(options.root, 'test-results');
    mkdirSync(options.out, { recursive: true });
    collectPublicFailures(
      results,
      join(options.out, 'failed'),
      await manifestOf(options.root),
    );
    writeFileSync(
      join(options.out, 'results.json'),
      JSON.stringify(specResults(names, results)),
    );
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
    const { red, text } = renderReport(
      planned.map(
        (path) =>
          delivered.get(path) ?? { path, passed: 0, skipped: 0, failed: [] },
      ),
      Number(process.env.LEFT),
      process.env.SHA,
    );
    console.log(text);
    if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${text}\n`);
    if (red) process.exitCode = 1;
  } else
    throw new Error(
      'usage: browser-specs-by-hand.mjs wait|plan|collect|report',
    );
}

if (invokedDirectly(import.meta.url)) await main(process.argv.slice(2));
