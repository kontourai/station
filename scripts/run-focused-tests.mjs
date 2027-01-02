#!/usr/bin/env node

import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { holdHeavyCheckSlotForProcess } from './lib/heavy-check-slots.mjs';
import { ensureLivenessScale } from './lib/liveness-scale-resolve.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { PREPUSH_FINDING_EXIT } from './lib/prepush-verdict.mjs';
import { assertWorkspacePackageProvenance } from './workspace-dependency-provenance.mjs';

const SCRIPT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const EVIDENCE_LIMIT = 128 * 1024;
const ANSI_ESCAPE = new RegExp(
  `${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`,
  'g',
);

function retainEvidence(current, chunk) {
  const next = current + chunk;
  if (next.length <= EVIDENCE_LIMIT) return next;
  const headLength = Math.floor(EVIDENCE_LIMIT / 4);
  return `${next.slice(0, headLength)}\n[output elided]\n${next.slice(
    next.length - (EVIDENCE_LIMIT - headLength),
  )}`;
}

function relativeInside(root, target) {
  const relative = path.relative(root, target);
  return (
    relative !== '' &&
    !relative.startsWith(`..${path.sep}`) &&
    relative !== '..'
  );
}

function resolveFocusedTestFiles(args, root = SCRIPT_ROOT) {
  if (!args.length) {
    throw new Error(
      'usage: npm run test:focused -- <exact-test-file> [exact-test-file ...]',
    );
  }

  const realRoot = realpathSync(root);
  return args.map((argument) => {
    if (!argument || argument.startsWith('-')) {
      throw new Error(
        `focused tests accept exact file paths, not options: ${argument || '<empty>'}`,
      );
    }
    const candidate = path.resolve(realRoot, argument);
    if (!relativeInside(realRoot, candidate)) {
      throw new Error(
        `focused test path leaves the active worktree: ${argument}`,
      );
    }
    if (!existsSync(candidate) || !statSync(candidate).isFile()) {
      throw new Error(`focused test file does not exist: ${argument}`);
    }
    const realCandidate = realpathSync(candidate);
    if (!relativeInside(realRoot, realCandidate)) {
      throw new Error(
        `focused test file resolves outside the active worktree: ${argument}`,
      );
    }
    return path.relative(realRoot, candidate).split(path.sep).join('/');
  });
}

/**
 * @param {readonly string[]} args
 * @param {string} [root]
 * @param {{ testTimeoutMs?: number, reportProgress?: boolean }} [options]
 */
export function buildFocusedVitestInvocation(
  args,
  root = SCRIPT_ROOT,
  { testTimeoutMs, reportProgress = false } = {},
) {
  if (
    testTimeoutMs !== undefined &&
    (!Number.isSafeInteger(testTimeoutMs) ||
      testTimeoutMs < 1 ||
      testTimeoutMs > 2_147_483_647)
  ) {
    throw new Error('testTimeoutMs must be a positive timer-range integer');
  }
  const realRoot = realpathSync(root);
  const files = [];
  const testNames = [];
  for (const argument of args) {
    if (!argument.startsWith('--test-name=')) {
      files.push(argument);
      continue;
    }
    const name = argument.slice('--test-name='.length);
    if (!name || name.trim() !== name || /[\r\n\0]/.test(name)) {
      throw new Error(
        '--test-name requires a nonempty fully qualified literal name',
      );
    }
    if (testNames.includes(name)) {
      throw new Error(`duplicate --test-name: ${name}`);
    }
    testNames.push(name);
  }
  const tests = resolveFocusedTestFiles(files, realRoot);
  const vitestPath = path.join(
    realRoot,
    'node_modules',
    'vitest',
    'vitest.mjs',
  );
  if (!existsSync(vitestPath)) {
    throw new Error(
      `Vitest is unavailable in ${realRoot}; install this worktree's dependencies first`,
    );
  }
  return {
    root: realRoot,
    tests,
    testNames,
    command: process.execPath,
    args: [
      vitestPath,
      'run',
      '--root',
      realRoot,
      ...tests,
      '--maxWorkers=1',
      '--no-file-parallelism',
      ...(testNames.length
        ? [
            '--testNamePattern',
            `^(?:${testNames.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`,
          ]
        : []),
      ...(testTimeoutMs === undefined
        ? []
        : [`--testTimeout=${testTimeoutMs}`]),
      ...(reportProgress
        ? [
            '--reporter=default',
            `--reporter=${path.join(realRoot, 'scripts', 'vitest-inflight-reporter.mjs')}`,
          ]
        : []),
    ],
  };
}

/**
 * Vitest colours its own summary, and this wrapper deliberately passes that
 * output through unaltered so a human reading a focused run sees what vitest
 * printed. Anything matching on it must strip first — a plain
 * `/Test Files\s+1 passed/` cannot cross the SGR sequences and silently reads
 * as "the run did not pass" (station#1739).
 */
export function plainFocusedVitestOutput(output) {
  return output.replace(ANSI_ESCAPE, '');
}

export function inspectFocusedVitestOutput(output, expectedRoot) {
  const plain = plainFocusedVitestOutput(output);
  const runMatch = plain.match(/^\s*RUN\s+v\S+\s+(.+?)\s*$/m);
  return {
    runRoot: runMatch?.[1] ? path.resolve(runMatch[1]) : null,
    expectedRoot: realpathSync(expectedRoot),
    zeroTests: /^No test files found, exiting with code 1\s*$/im.test(plain),
  };
}

function fileVerdict(invocation, report) {
  const remaining = new Set(invocation.tests);
  let passed = 0;
  for (const suite of report?.testResults ?? []) {
    const file = path
      .relative(invocation.root, suite.name)
      .split(path.sep)
      .join('/');
    if (!remaining.delete(file))
      return {
        exitCode: 2,
        diagnostic: `unexpected or duplicate focused test file: ${file}`,
      };
    if (
      suite.status !== 'passed' ||
      suite.assertionResults.some((test) => test.status === 'failed')
    )
      return {
        exitCode: 2,
        diagnostic: `failure in focused test file: ${file}`,
      };
    const count = suite.assertionResults.filter(
      (test) => test.status === 'passed',
    ).length;
    if (!count && !invocation.testNames.length)
      return {
        exitCode: 2,
        diagnostic: `no passing tests: ${file}. Check collection, platform and prerequisites.`,
      };
    passed += count;
  }
  if (remaining.size)
    return {
      exitCode: 2,
      diagnostic: `missing focused test files: ${[...remaining].join(', ')}`,
    };
  if (!successfulReport(report, passed))
    return {
      exitCode: 2,
      diagnostic: 'Vitest report does not confirm a successful run',
    };
  return { exitCode: 0, diagnostic: null };
}

function successfulReport(report, passed) {
  return (
    report?.success === true &&
    report.numFailedTests === 0 &&
    report.numFailedTestSuites === 0 &&
    passed > 0 &&
    report.numPassedTests === passed
  );
}

/**
 * @param {{
 *   inspection: ReturnType<typeof inspectFocusedVitestOutput>,
 *   invocation: ReturnType<typeof buildFocusedVitestInvocation>,
 *   exitCode: number | null,
 *   signal?: NodeJS.Signals | null,
 *   requireTestResult?: boolean,
 *   selectionReport?: Pick<import('vitest/reporters').JsonTestResults,
 *     'success' | 'numFailedTests' | 'numFailedTestSuites' | 'numPassedTests' | 'testResults'> | null,
 * }} options
 */
export function focusedVitestVerdict({
  inspection,
  invocation,
  exitCode,
  signal = null,
  selectionReport = null,
  requireTestResult = false,
}) {
  if (exitCode === null) {
    return {
      exitCode: 2,
      diagnostic: `Vitest did not complete${signal ? ` (signal ${signal})` : ''}: missing exit code`,
    };
  }
  if (inspection.runRoot !== inspection.expectedRoot) {
    return {
      exitCode: 2,
      diagnostic: `rejected verdict: expected RUN root ${inspection.expectedRoot}, got ${inspection.runRoot ?? 'no RUN header'}`,
    };
  }
  if (exitCode !== 0 && inspection.zeroTests) {
    return {
      exitCode: 2,
      diagnostic: `existing focused test files collected zero tests under ${invocation.root}: ${invocation.tests.join(', ')}`,
    };
  }
  if (
    requireTestResult &&
    exitCode === 1 &&
    (selectionReport?.numFailedTests ?? 0) === 0
  ) {
    return {
      exitCode: 2,
      diagnostic:
        'Vitest did not report a test result matching its exit status',
    };
  }
  if (exitCode === 0 && invocation.testNames.length) {
    const assertions = selectionReport?.testResults?.flatMap(
      (suite) => suite.assertionResults,
    );
    const passed = assertions?.filter((test) => test.status === 'passed');
    if (
      passed?.length !== invocation.testNames.length ||
      invocation.testNames.some((name) => {
        const matching = assertions.filter((test) => test.fullName === name);
        return matching.length !== 1 || matching[0].status !== 'passed';
      })
    ) {
      return {
        exitCode: 2,
        diagnostic: `selected tests did not all pass exactly once: expected ${invocation.testNames.length} named cases, observed ${passed?.length ?? 0} passed`,
      };
    }
  }
  return exitCode === 0
    ? fileVerdict(invocation, selectionReport)
    : { exitCode, diagnostic: null };
}

/**
 * @param {readonly string[]} args
 * @param {{ root?: string, spawnProcess?: typeof spawn, assertDependencyProvenance?: typeof assertWorkspacePackageProvenance, testTimeoutMs?: number, reportProgress?: boolean, requireTestResult?: boolean }} [options]
 */
export async function runFocusedTests(
  args,
  {
    root = SCRIPT_ROOT,
    spawnProcess = spawn,
    assertDependencyProvenance = assertWorkspacePackageProvenance,
    testTimeoutMs,
    reportProgress = false,
    requireTestResult = false,
  } = {},
) {
  assertDependencyProvenance({ cwd: root });
  const invocation = buildFocusedVitestInvocation(args, root, {
    testTimeoutMs,
    reportProgress,
  });
  process.stdout.write(
    `[test:focused] root=${invocation.root}; files=${invocation.tests.length}\n`,
  );

  const reportsRoot =
    process.env.STATION_TEMP_ROOT || path.join(tmpdir(), 'station');
  mkdirSync(reportsRoot, { recursive: true });
  const reportDirectory = mkdtempSync(
    path.join(reportsRoot, 'focused-selection-'),
  );
  const reportPath = path.join(reportDirectory, 'result.json');
  invocation.args.push(
    ...(!reportProgress ? ['--reporter=default'] : []),
    '--reporter=json',
    `--outputFile.json=${reportPath}`,
  );

  try {
    let evidence = '';
    let spawnError = null;
    const child = spawnProcess(invocation.command, invocation.args, {
      cwd: invocation.root,
      stdio: ['inherit', 'pipe', 'pipe'],
      windowsHide: true,
    });

    for (const [stream, destination] of [
      [child.stdout, process.stdout],
      [child.stderr, process.stderr],
    ]) {
      stream?.on('data', (chunk) => {
        const text = chunk.toString();
        evidence = retainEvidence(evidence, text);
        destination.write(chunk);
      });
    }
    child.on('error', (error) => {
      spawnError = error;
    });

    const result = await new Promise((resolve) => {
      child.on('close', (exitCode, signal) => resolve({ exitCode, signal }));
    });
    if (spawnError) {
      process.stderr.write(
        `[test:focused] Vitest did not complete${result.signal ? ` (signal ${result.signal})` : ''}: ${spawnError?.message ?? 'missing exit code'}\n`,
      );
      return 2;
    }

    const inspection = inspectFocusedVitestOutput(evidence, invocation.root);
    const selectionReport =
      existsSync(reportPath) && (result.exitCode === 0 || requireTestResult)
        ? JSON.parse(readFileSync(reportPath, 'utf8'))
        : null;
    const verdict = focusedVitestVerdict({
      inspection,
      invocation,
      exitCode: result.exitCode,
      signal: result.signal,
      selectionReport,
      requireTestResult,
    });
    if (verdict.diagnostic) {
      process.stderr.write(`[test:focused] ${verdict.diagnostic}\n`);
    }
    if (verdict.exitCode === 0 && invocation.testNames.length) {
      process.stdout.write(
        `[test:focused] selected named cases passed: ${JSON.stringify(invocation.testNames)}\n`,
      );
    }
    return verdict.exitCode;
  } finally {
    rmSync(reportDirectory, { recursive: true, force: true });
  }
}

/**
 * Small focused runs (`<= 15` explicit test files) run directly without
 * queuing behind host-wide heavy checks or macOS warning memory pressure.
 * Larger focused runs (`> 15` explicit test files) still acquire the
 * `test:focused` heavy-check slot.
 */
export const FOCUSED_HEAVY_SLOT_FILE_THRESHOLD = 15;

/**
 * Count explicit test-file arguments (ignoring wrapper options such as
 * `--pre-push-verdict` and `--test-name=...`).
 *
 * @param {readonly string[]} args
 */
export function countFocusedTestFileArgs(args) {
  let count = 0;
  for (const argument of args) {
    if (
      !argument ||
      argument === '--pre-push-verdict' ||
      argument.startsWith('--test-name=') ||
      argument.startsWith('-')
    ) {
      continue;
    }
    count += 1;
  }
  return count;
}

/** @param {readonly string[]} args */
export function shouldAcquireHeavyCheckSlotForFocusedRun(args) {
  return countFocusedTestFileArgs(args) > FOCUSED_HEAVY_SLOT_FILE_THRESHOLD;
}

async function main() {
  try {
    await ensureLivenessScale();
    const args = process.argv.slice(2);
    const prePush = args[0] === '--pre-push-verdict';
    const focusedArgs = prePush ? args.slice(1) : args;
    if (shouldAcquireHeavyCheckSlotForFocusedRun(focusedArgs)) {
      if (!(await holdHeavyCheckSlotForProcess('test:focused'))) {
        process.exitCode = 1;
        return;
      }
    }
    const status = await runFocusedTests(focusedArgs, {
      requireTestResult: prePush,
    });
    process.exitCode = prePush && status === 1 ? PREPUSH_FINDING_EXIT : status;
  } catch (error) {
    process.stderr.write(
      `[test:focused] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  }
}

if (invokedDirectly(import.meta.url)) {
  await main();
}
