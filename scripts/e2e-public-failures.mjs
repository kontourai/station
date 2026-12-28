#!/usr/bin/env node
// What a public workflow may keep of failed browser specs.
//
//   node scripts/e2e-public-failures.mjs <test-results> <output>
//
// This repository's artifacts and summaries are public, and a failure about
// connections, sign-in, devices, approvals or what somebody else may reach can
// be an unfixed security fault. For those areas this says only that the spec
// is red. For the others it copies the failed test's own screenshots and
// traces and quotes the first line of its error. The Station log and the full
// Playwright report cover every area at once, so neither is ever copied.
// The job log is public too: e2e-public-log.mjs keeps the same rule there.
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, sep } from 'node:path';
import { e2eManifest } from '../tests/e2e-manifest.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

/** Matched against a spec's path and its area in the manifest. */
const PRIVATE_AREA =
  /access(?!ib)|account|approval|attention|auth(?!oring)|connect|credential|csp|custody|device|elicitation|guest|handoff|host-actions|member|operator|pair|passkey|portable|profile|relay|remote|(?<!pull.)request|room|secur|self-host|share|sign-?in|ssh|station-|trust/i;

const entries = new Map(e2eManifest.map((entry) => [entry.path, entry]));

const isPrivateFor = (path, known) =>
  known.length === 0 ||
  known.some(({ surface }) => PRIVATE_AREA.test(`${path} ${surface}`));

/** A spec the manifest does not know is private: nobody has sorted it yet. */
export const isPrivateSpec = (path) =>
  isPrivateFor(path, entries.has(path) ? [entries.get(path)] : []);

/**
 * The same for a spec of another checkout. Its manifest can sort a spec that
 * is new there, and one of the two calling a spec private is enough.
 */
export const isPrivateInEither = (path, other) =>
  isPrivateFor(
    path,
    [entries.get(path), other.find((entry) => entry.path === path)].filter(
      Boolean,
    ),
  );

/** All that may be said in public about a red private spec. */
export const privateFailure = (path) => {
  const bucket = entries.get(path)?.bucket;
  return `\`${path}\`: red, details with the owner${
    bucket ? `; run \`npm run test:e2e:${bucket} -- --spec=${path}\`` : ''
  }`;
};

/** Every failed test of a Playwright JSON report, with its last attempt. */
function failedTests(report) {
  const failed = [];
  const visit = (suite) => {
    for (const spec of suite.specs ?? [])
      for (const test of spec.tests)
        if (test.status === 'unexpected')
          failed.push({
            path: `tests/${spec.file.replace(/^tests\//, '')}`,
            title: spec.title,
            result: test.results.at(-1),
          });
    for (const child of suite.suites ?? []) visit(child);
  };
  for (const suite of report.suites ?? []) visit(suite);
  return failed;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes are the input.
const COLOUR_CODES = /\u001b\[[0-9;]*m/g;
const firstLine = (text = 'no error text') =>
  text.replace(COLOUR_CODES, '').split('\n')[0].slice(0, 300);

/**
 * Suites whose folder (`e2e-<suite>-<time>-<id>`) holds no test report. The
 * results may be one such folder or the parent of several.
 */
function suitesWithoutReport(resultsDir, reports) {
  if (!existsSync(resultsDir)) return [];
  return [
    resultsDir,
    ...readdirSync(resultsDir).map((name) => join(resultsDir, name)),
  ]
    .filter((folder) => !reports.some((path) => path.startsWith(folder + sep)))
    .flatMap(
      (folder) => /^e2e-(.+)-\d+-\w+$/.exec(basename(folder))?.[1] ?? [],
    );
}

export function collectPublicFailures(resultsDir, outputDir, other = []) {
  const lines = [];
  const redAndPrivate = new Set();
  let kept = 0;
  mkdirSync(outputDir, { recursive: true });
  const reports = existsSync(resultsDir)
    ? readdirSync(resultsDir, { recursive: true })
        .map((path) => join(resultsDir, String(path)))
        .filter((path) => basename(path) === 'report.json')
        .sort()
    : [];
  const root = reports.length > 0 ? realpathSync(resultsDir) + sep : '';
  for (const file of reports)
    for (const { path, title, result } of failedTests(
      JSON.parse(readFileSync(file, 'utf8')),
    )) {
      if (isPrivateInEither(path, other)) {
        redAndPrivate.add(path);
        continue;
      }
      lines.push(
        `- \`${path}\` › ${title}: ${firstLine(result?.error?.message)}`,
      );
      const target = join(
        outputDir,
        `${lines.length}-${basename(path, '.ts')}`,
      );
      for (const { path: source } of result?.attachments ?? []) {
        // Only the test's own files, wherever a report points.
        if (!source || !existsSync(source)) continue;
        if (!realpathSync(source).startsWith(root)) continue;
        mkdirSync(target, { recursive: true });
        copyFileSync(source, join(target, basename(source)));
        kept++;
      }
    }
  for (const path of [...redAndPrivate].sort())
    lines.push(`- ${privateFailure(path)}`);
  for (const suite of suitesWithoutReport(resultsDir, reports))
    lines.push(
      `- suite \`${suite}\`: red, it stopped before its first test; run \`npm run test:e2e:${suite}\``,
    );
  const summary = [
    '### Failed browser specs',
    '',
    ...(lines.length > 0 ? lines : ['No report names a failed test.']),
    '',
  ].join('\n');
  writeFileSync(join(outputDir, 'summary.md'), summary);
  return { summary, kept, lines };
}

if (invokedDirectly(import.meta.url)) {
  const [resultsDir, outputDir, ...rest] = process.argv.slice(2);
  if (!resultsDir || !outputDir || rest.length > 0)
    throw new Error('usage: e2e-public-failures.mjs <test-results> <output>');
  const { summary } = collectPublicFailures(resultsDir, outputDir);
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
}
