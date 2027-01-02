#!/usr/bin/env node

import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveGateConcurrency } from './lib/gate-concurrency.mjs';
import { ensureLivenessScale } from './lib/liveness-scale-resolve.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { mapWithConcurrency } from './lib/npm-lane-aggregate.mjs';
import {
  evaluateProductLawManifest,
  formatProductLawReport,
  loadProductLawManifest,
  PRODUCT_LAW_OBSERVATION_TIMEOUT_MS,
  PRODUCT_LAW_TIMEOUT_EXIT_CODE,
  productLawEffectiveObservationTimeoutMs,
  productLawRuntimeBudgetMs,
  renderProductLawSection,
  validateProductLawManifest,
} from './lib/product-laws.mjs';
import { buildFocusedVitestInvocation } from './run-focused-tests.mjs';

const ROOT = resolve(import.meta.dirname, '..');

/**
 * station#4132: the gate's EXIT CODE is the contract run-ci-fast consumes
 * (CI_FAST_INFRASTRUCTURE_EXIT_CODE) — exported and unit-tested because an
 * uncaught fault injection proved the inline mapping had no test power: the
 * classification was tested, the exit line was not, and a misclassified
 * timeout would have silently become a code failure again.
 */
export function productLawGateExitCode(status) {
  if (status === 'INFRASTRUCTURE_ERROR') return PRODUCT_LAW_TIMEOUT_EXIT_CODE;
  if (status === 'NOT_VERIFIED') return 2;
  return 1;
}
const MANIFEST_FILE = 'config/product-laws.json';
const PROJECTION_FILE = 'docs/reference/product-laws.md';
export const PRODUCT_LAW_KILL_GRACE_MS = 1_000;

function projectionErrors(rootDir, expected, readFile = readFileSync) {
  const projection = resolve(rootDir, PROJECTION_FILE);
  if (!existsSync(projection))
    return [`product-law projection is missing: ${PROJECTION_FILE}`];
  return readFile(projection, 'utf8') === expected
    ? []
    : [
        `product-law projection drifted from ${MANIFEST_FILE}; run node scripts/product-law-gate.mjs --write`,
      ];
}

/**
 * Inspect the JSON reporter, not source text or a file-level exit alone. The
 * selected title must appear exactly once and itself pass; skipped, absent, or
 * malformed results are explicitly NOT_VERIFIED.
 */
export function structuredLawObservationVerdict(report, selector) {
  const matches = (report?.testResults ?? [])
    .flatMap((result) => result.assertionResults ?? [])
    .filter((assertion) => assertion.title === selector);
  if (matches.length !== 1)
    return {
      status: 'NOT_VERIFIED',
      reason: `structured Vitest result named ${JSON.stringify(selector)} occurred ${matches.length} times`,
    };
  if (matches[0].status === 'passed') return { status: 'PASS' };
  if (matches[0].status === 'failed') {
    // Carry the assertion's own failure text: a FAIL whose only output is
    // the one-line summary is undiagnosable from CI (station#743 —
    // Windows-only failure with no way to read the assertion).
    const failureText = (matches[0].failureMessages ?? [])
      .join('\n')
      .slice(0, 4000)
      .trim();
    return failureText
      ? { status: 'FAIL', reason: failureText }
      : { status: 'FAIL' };
  }
  return {
    status: 'NOT_VERIFIED',
    reason: `structured Vitest result named ${JSON.stringify(selector)} was ${matches[0].status}`,
  };
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function runVitestObservationReport(
  { testFile, pattern, timeoutMs = PRODUCT_LAW_OBSERVATION_TIMEOUT_MS },
  {
    rootDir = ROOT,
    spawnProcess = spawn,
    killGraceMs = PRODUCT_LAW_KILL_GRACE_MS,
  } = {},
) {
  const temporaryDir = mkdtempSync(join(tmpdir(), 'station-product-law-'));
  const reportFile = join(temporaryDir, 'vitest-report.json');
  try {
    const invocation = buildFocusedVitestInvocation([testFile], rootDir);
    const child = spawnProcess(
      invocation.command,
      [
        ...invocation.args,
        '--reporter=json',
        '--outputFile',
        reportFile,
        '--testNamePattern',
        pattern,
      ],
      { cwd: invocation.root, stdio: 'ignore', windowsHide: true },
    );
    let timedOut = false;
    let escalated = false;
    let killTimer;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        escalated = true;
        child.kill('SIGKILL');
      }, killGraceMs);
    }, timeoutMs);
    const childResult = new Promise((resolve) => {
      child.on('error', (error) => resolve({ error }));
      child.on('close', (exitCode, signal) => resolve({ exitCode, signal }));
    });
    let settleTimer;
    const result = await Promise.race([
      childResult,
      new Promise((resolve) => {
        settleTimer = setTimeout(
          () => resolve({ didNotSettle: true }),
          timeoutMs + killGraceMs + 100,
        );
      }),
    ]);
    clearTimeout(timer);
    clearTimeout(killTimer);
    clearTimeout(settleTimer);
    if (result.didNotSettle)
      return {
        errorVerdict: {
          status: 'NOT_VERIFIED',
          reason: `structured Vitest observation did not settle within ${timeoutMs + killGraceMs + 100}ms after SIGTERM/SIGKILL`,
        },
      };
    if (timedOut)
      return {
        errorVerdict: {
          status: 'INFRASTRUCTURE_ERROR',
          reason: `structured Vitest observation timed out after ${timeoutMs}ms${escalated ? ' (SIGTERM escalated to SIGKILL)' : ''}`,
        },
      };
    if (result.error || result.exitCode === null)
      return {
        errorVerdict: {
          status: 'NOT_VERIFIED',
          reason: `structured Vitest observation did not complete${result.error ? `: ${result.error.message}` : ''}`,
        },
      };
    if (!existsSync(reportFile))
      return {
        errorVerdict: {
          status: 'NOT_VERIFIED',
          reason: 'structured Vitest observation produced no JSON report',
        },
      };
    let report;
    try {
      report = JSON.parse(readFileSync(reportFile, 'utf8'));
    } catch (error) {
      return {
        errorVerdict: {
          status: 'NOT_VERIFIED',
          reason: `structured Vitest observation report was unreadable: ${error instanceof Error ? error.message : String(error)}`,
        },
      };
    }
    return { report, exitCode: result.exitCode };
  } finally {
    rmSync(temporaryDir, { recursive: true, force: true });
  }
}

export async function observeLawTest(
  { testFile, selector, timeoutMs = PRODUCT_LAW_OBSERVATION_TIMEOUT_MS },
  options = {},
) {
  const outcome = await runVitestObservationReport(
    { testFile, pattern: selector, timeoutMs },
    options,
  );
  if (outcome.errorVerdict) return outcome.errorVerdict;
  const verdict = structuredLawObservationVerdict(outcome.report, selector);
  if (verdict.status === 'PASS' && outcome.exitCode !== 0)
    return {
      status: 'NOT_VERIFIED',
      reason: `structured Vitest observation exited ${outcome.exitCode} despite its selected test passing`,
    };
  return verdict;
}

/**
 * Default concurrency for batched product-law Vitest runs. Windows process
 * creation and Vitest startup are much heavier per vCPU than POSIX, so cap the
 * default on `win32` to 2 to avoid oversubscribing 4-vCPU runners while still
 * keeping explicit `STATION_GATE_CONCURRENCY` overrides authoritative.
 *
 * @param {{ env?: NodeJS.ProcessEnv, platform?: string, cpuCount?: number }} [options]
 */
export function productLawGateConcurrency({
  env = process.env,
  platform = process.platform,
  cpuCount,
} = {}) {
  return resolveGateConcurrency({
    env,
    cpuCount,
    maxDefault: platform === 'win32' ? 2 : 4,
  });
}

/**
 * Group law observations that share a `testFile` into one Vitest invocation per
 * file and run independent files with bounded concurrency. On a nonzero exit,
 * any selector that individually appeared to pass is re-verified solo so a
 * file-level failure can never hide behind a sibling result.
 */
async function evaluateProductLawManifestBatched(
  manifest,
  { rootDir, startedAt, observationTimeoutMs, runtimeBudgetMs, now, env },
) {
  const batchesByFile = new Map();
  for (const law of manifest.laws ?? []) {
    for (const [phase, entry] of [
      ['behavior', law.observation],
      ['fault-injection', law.faultInjection],
    ]) {
      const list = batchesByFile.get(entry.testFile) ?? [];
      list.push({ lawId: law.id, phase, ...entry });
      batchesByFile.set(entry.testFile, list);
    }
  }
  const batches = [...batchesByFile.entries()];
  const concurrency = Math.min(
    productLawGateConcurrency({ env }),
    Math.max(1, batches.length),
  );
  const verdicts = new Map();
  const keyOf = (obs) => `${obs.lawId}\0${obs.phase}`;

  await mapWithConcurrency(batches, concurrency, async ([testFile, items]) => {
    const remaining = runtimeBudgetMs - (now() - startedAt);
    if (remaining <= 0) {
      for (const item of items) {
        verdicts.set(keyOf(item), {
          status: 'NOT_VERIFIED',
          reason: `product-law verification exceeded ${runtimeBudgetMs}ms`,
        });
      }
      return;
    }
    const timeoutMs = Math.min(observationTimeoutMs, remaining);
    const pattern =
      items.length === 1
        ? items[0].selector
        : items.map((item) => escapeRegex(item.selector)).join('|');
    const outcome = await runVitestObservationReport(
      { testFile, pattern, timeoutMs },
      { rootDir },
    );
    if (outcome.errorVerdict) {
      for (const item of items) verdicts.set(keyOf(item), outcome.errorVerdict);
      return;
    }
    for (const item of items) {
      const verdict = structuredLawObservationVerdict(
        outcome.report,
        item.selector,
      );
      if (verdict.status === 'PASS' && outcome.exitCode !== 0) {
        if (items.length === 1) {
          verdicts.set(keyOf(item), {
            status: 'NOT_VERIFIED',
            reason: `structured Vitest observation exited ${outcome.exitCode} despite its selected test passing`,
          });
        } else {
          const soloRemaining = runtimeBudgetMs - (now() - startedAt);
          verdicts.set(
            keyOf(item),
            soloRemaining <= 0
              ? {
                  status: 'NOT_VERIFIED',
                  reason: `product-law verification exceeded ${runtimeBudgetMs}ms`,
                }
              : await observeLawTest(
                  {
                    ...item,
                    timeoutMs: Math.min(observationTimeoutMs, soloRemaining),
                  },
                  { rootDir },
                ),
          );
        }
      } else {
        verdicts.set(keyOf(item), verdict);
      }
    }
  });

  return evaluateProductLawManifest(manifest, {
    observeLawTest: async (observation) =>
      verdicts.get(keyOf(observation)) ?? {
        status: 'NOT_VERIFIED',
        reason: 'missing batched product-law observation result',
      },
  });
}

/**
 * @param {{
 *   rootDir?: string,
 *   write?: boolean,
 *   observe?: (observation: {
 *     lawId: string,
 *     phase: 'behavior' | 'fault-injection',
 *     kind: 'vitest-file',
 *     testFile: string,
 *     selector: string,
 *     timeoutMs: number,
 *   }) => Promise<{ status: string, reason?: string }>,
 *   readFile?: typeof readFileSync,
 *   writeFile?: typeof writeFileSync,
 *   now?: () => number,
 *   env?: NodeJS.ProcessEnv,
 * }} [options]
 */
export async function runProductLawGate({
  rootDir = ROOT,
  write = false,
  observe,
  readFile = readFileSync,
  writeFile = writeFileSync,
  now = Date.now,
  env = process.env,
} = {}) {
  const manifest = loadProductLawManifest({
    rootDir,
    manifestFile: MANIFEST_FILE,
    readFile,
  });
  const errors = validateProductLawManifest(manifest, { rootDir, readFile });
  const projection = renderProductLawSection(manifest);
  if (errors.length > 0) return { errors, report: null, projection };
  if (write) {
    writeFile(resolve(rootDir, PROJECTION_FILE), projection);
    return { errors, report: null, projection };
  }
  errors.push(...projectionErrors(rootDir, projection, readFile));
  if (errors.length > 0) return { errors, report: null, projection };

  const startedAt = now();
  const observationTimeoutMs = productLawEffectiveObservationTimeoutMs(env);
  const runtimeBudgetMs = productLawRuntimeBudgetMs(env);
  const report =
    typeof observe === 'function'
      ? await evaluateProductLawManifest(manifest, {
          observeLawTest: (observation) => {
            const remaining = runtimeBudgetMs - (now() - startedAt);
            if (remaining <= 0)
              return Promise.resolve({
                status: 'NOT_VERIFIED',
                reason: `product-law verification exceeded ${runtimeBudgetMs}ms`,
              });
            return observe({
              ...observation,
              timeoutMs: Math.min(observationTimeoutMs, remaining),
            });
          },
        })
      : await evaluateProductLawManifestBatched(manifest, {
          rootDir,
          startedAt,
          observationTimeoutMs,
          runtimeBudgetMs,
          now,
          env,
        });
  if (report.status !== 'PASS')
    errors.push(`product-law observations are ${report.status}`);
  return { errors, report, projection };
}

async function main() {
  try {
    await ensureLivenessScale();
    const result = await runProductLawGate({
      write: process.argv.includes('--write'),
    });
    if (result.report)
      process.stdout.write(formatProductLawReport(result.report));
    if (result.errors.length > 0) {
      process.stderr.write(`${result.errors.join('\n')}\n`);
      process.exitCode = productLawGateExitCode(result.report?.status);
    }
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  }
}

if (invokedDirectly(import.meta.url)) await main();
