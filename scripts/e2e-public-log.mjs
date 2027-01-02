#!/usr/bin/env node
// Runs a check whose output may not be public, and says only what may be.
//
//   node scripts/e2e-public-log.mjs <command> [arguments]
//
// The job log of this repository is public. Playwright prints a failed
// `expect` with what the page held, the E2E runner prints the end of Station's
// log, and either can describe an unfixed security fault (see
// e2e-public-failures.mjs for the areas). So nothing the command prints is
// passed on: this prints how many tests passed and failed, the first error
// line of failed public specs, and which private specs are red. The exit code
// is the command's own.
//
// A command that names its specs with `--spec=`, none of them private, prints
// as it always does.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  collectPublicFailures,
  isPrivateSpec,
} from './e2e-public-failures.mjs';

const RESULTS = 'test-results';
/** Playwright's closing counts: a number and one of these words, no more. */
const COUNTS = /^\s+(\d+) (passed|failed|flaky|skipped|did not run)\b/gm;
// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes are the input.
const COLOUR_CODES = /\u001b\[[0-9;]*m/g;

const instances = () =>
  new Set(existsSync(RESULTS) ? readdirSync(RESULTS) : []);

const [command, ...args] = process.argv.slice(2);
if (!command)
  throw new Error('usage: e2e-public-log.mjs <command> [arguments]');
const named = args
  .filter((argument) => argument.startsWith('--spec='))
  .map((argument) => argument.slice('--spec='.length).replace(/^\.\//, ''));
const quiet = named.length === 0 || named.some(isPrivateSpec);
const before = instances();
if (quiet)
  console.log(
    'This log is public, so the output of this check is not shown. A failure is named below.',
  );

const child = spawn(command, args, {
  stdio: ['ignore', quiet ? 'pipe' : 'inherit', quiet ? 'pipe' : 'inherit'],
  windowsHide: true,
});
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => child.kill(signal));
let output = '';
if (quiet)
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (text) => {
      output += text;
    });
  }
const [code, signal] = await new Promise((resolve) => {
  // The error names the command, which the workflow file already does.
  child.on('error', () => resolve([127, null]));
  child.on('close', (...ended) => resolve(ended));
});
process.exitCode = signal ? 128 + constants.signals[signal] : code;

if (quiet) {
  const counts = [...output.replace(COLOUR_CODES, '').matchAll(COUNTS)].map(
    ([, number, word]) => `${number} ${word}`,
  );
  console.log(counts.join(', ') || 'No test counts were reported.');
  if (process.exitCode !== 0) {
    if (args.includes('--lane=native-relay-key-prepare')) {
      // Only fixed stage names can leave the private WebView log.
      const stages = output.matchAll(
        /^\[relay-proof\] (checking fixture ownership|preparing key|process started|driver connected|WebView hidden|WebView visible|waiting for Home|local server (?:answered|unreachable)|sidecar (?:not owned|ready|wrong port|refused|failed|exited|starting|unavailable)|page (?:checking access|desktop setup|preparing|startup|home|main without composer|no main|unavailable)|opening saved routes|requesting metadata|verifying metadata and storage|recovering key|checking cleanup)$/gm,
      );
      for (const [, stage] of stages) console.log(`Packaged WebView: ${stage}`);
    }
    // Only this command's own results: an earlier check may have left some.
    const scratch = mkdtempSync(join(tmpdir(), 'e2e-public-log-'));
    try {
      const own = [...instances()].filter((name) => !before.has(name));
      const summaries = own.map((name) =>
        collectPublicFailures(
          join(RESULTS, name),
          join(scratch, basename(name)),
        ),
      );
      const lines = summaries.flatMap(({ lines: found }) => found);
      for (const line of lines) console.log(line);
      if (lines.length === 0)
        console.log(
          'It failed without naming a test. Run the same command locally to see why.',
        );
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
    console.log(
      `::error title=Browser check failed::Exit code ${process.exitCode}. Details of private areas are with their owner.`,
    );
  }
}
