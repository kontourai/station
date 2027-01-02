#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertVerificationHost } from './lib/live-service-verification.mjs';
/**
 * Run every independent `typecheck:*` sub-lane to completion and report every
 * failing one (station#4249 slice 2).
 *
 * `npm run typecheck` used to chain 12 independent TypeScript projects with
 * `&&` (plus a `dist:freshness` precondition ahead of them). The first
 * failure ended the run, so a branch inheriting two independent typecheck
 * breaks from a moving `main` cost two full receipt cycles to discover what
 * one run could report: attempt #1 in station#4249's motivating incident died
 * on `typecheck:server-tests`; attempt #2, a cycle later, died on
 * `typecheck:ui` -- a project the first attempt never even reached.
 *
 * `dist:freshness` is deliberately NOT one of the lanes below and is not run
 * by this script at all: it is a real precondition (station#1813,
 * `scripts/check-dist-freshness.mjs`) every one of the twelve projects
 * depends on -- a stale `packages/connect/dist` produces bogus type errors in
 * unrelated consumer files, which would make this script's "every lane"
 * report full of noise rather than signal. `package.json`'s `typecheck`
 * script keeps `dist:freshness` chained fail-fast ahead of this one:
 * `npm run dist:freshness && node scripts/typecheck-aggregate.mjs`.
 *
 * Every sub-lane's own command is UNCHANGED -- this script only changes how
 * many of the 12 independent projects run per invocation, never what any one
 * of them compiles or how.
 */
import { invokedDirectly } from './lib/module-entry.mjs';
import {
  mapWithConcurrency,
  planConcurrency,
  runLane,
  runLanesToCompletion,
  summarizeLaneResults,
} from './lib/npm-lane-aggregate.mjs';
import {
  describeSlotSource,
  resolveSlotCount,
} from './lib/typecheck-host-slots.mjs';

/**
 * The independent projects `typecheck`'s old `&&` chain named, each pointing
 * at the SAME unmodified npm script, less the production server program its
 * tests program already contains (see below).
 *
 * Ordered longest-first (#2577). Lanes start in list order as slots free, and
 * the old chain order put the longest lane (`typecheck:examples`, ~80s on a
 * hosted runner) last, where it ran alone after everything else finished.
 * Replaying the per-lane times of 82 hosted `fast-checks` runs (two slots)
 * through both orders: median wall 191s in chain order, 166s longest-first,
 * against a 164s floor (half the summed compile time). The order changes when
 * each project starts, never what any of them compiles; results are still
 * reported for every lane. Re-sort if a lane's hosted time moves past its
 * neighbour's.
 *
 * `scripts/__tests__/guardrail-known-bad-fixtures.test.ts` asserts
 * `typecheck:scripts` (station#1805's exhaustiveness gate) is a member of
 * this catalog and unchanged, rather than grepping `package.json`'s
 * `typecheck` field for it now that the field itself is a single command.
 */
export const TYPECHECK_LANES = [
  { id: 'typecheck:examples', script: 'typecheck:examples' },
  // No `typecheck:server` (`tsc -p tsconfig.json`). tsconfig.tests.json
  // extends it without overriding a single compiler option and includes a
  // strict superset of its files (it drops only the `**/*.test.ts` exclude),
  // so every diagnostic the production program can report on those files is
  // reported by `typecheck:server-tests` too, and the lane spent ~62s of a
  // hosted runner's CPU (fast-checks run 35784946947) re-deriving it.
  // typecheck-aggregate.test.ts pins that premise; if it breaks, restore the
  // lane. What the superset cannot see: a production file that only compiles
  // because a test file declares a global or a module augmentation. No test
  // under src-server/ or src-shared/ does today.
  { id: 'typecheck:server-tests', script: 'typecheck:server-tests' },
  { id: 'typecheck:ui', script: 'typecheck:ui' },
  { id: 'typecheck:scripts', script: 'typecheck:scripts' },
  { id: 'typecheck:e2e', script: 'typecheck:e2e' },
  { id: 'typecheck:cli', script: 'typecheck:cli' },
  { id: 'typecheck:sdk', script: 'typecheck:sdk' },
  { id: 'typecheck:shared', script: 'typecheck:shared' },
  { id: 'typecheck:connect', script: 'typecheck:connect' },
  { id: 'typecheck:board-pane', script: 'typecheck:board-pane' },
  { id: 'typecheck:contracts', script: 'typecheck:contracts' },
  { id: 'typecheck:telemetry-broker', script: 'typecheck:telemetry-broker' },
  { id: 'typecheck:monument', script: 'typecheck:monument' },
  { id: 'typecheck:agent-runtime', script: 'typecheck:agent-runtime' },
  { id: 'typecheck:supervisor', script: 'typecheck:supervisor' },
  { id: 'typecheck:basis-pane', script: 'typecheck:basis-pane' },
];

/**
 * Heavy compilers that must run solo in `fast-checks statics` (#7124).
 * A cold `typecheck:server-tests` alone reached 11.4 GiB on Linux; keeping both
 * server-tests and ui out of any concurrent overlap prevents OOM on the 16 GiB
 * runner while letting the 14 lightweight package and example projects use the
 * runner's configured `STATION_TYPECHECK_SLOTS` (up to 2 on statics).
 */
const MEMORY_EXCLUSIVE_STATICS_LANES = new Set([
  'typecheck:server-tests',
  'typecheck:ui',
]);
const EXAMPLE_TSC_SEGMENT =
  /^node scripts\/tsc-slot\.mjs --noEmit -p (examples\/[A-Za-z0-9._/-]+\/tsconfig\.json)$/;

/**
 * Parse `package.json`'s `typecheck:examples` `&&` chain into its constituent
 * tsconfig paths when every segment is an ordinary `tsc-slot.mjs` check.
 * Returns null if the script shape differs so the caller falls back cleanly to
 * running `npm run --silent typecheck:examples` verbatim.
 *
 * @param {string | undefined} script
 */
export function parseExampleTypecheckProjects(script) {
  if (typeof script !== 'string' || !script.trim()) return null;
  const segments = script
    .split('&&')
    .map((segment) => segment.trim())
    .filter(Boolean);
  if (segments.length < 2) return null;
  const projects = [];
  for (const segment of segments) {
    const match = EXAMPLE_TSC_SEGMENT.exec(segment);
    if (!match) return null;
    projects.push(match[1]);
  }
  return projects;
}

function readExampleTypecheckProjects(cwd) {
  try {
    const manifest = JSON.parse(
      readFileSync(join(cwd, 'package.json'), 'utf8'),
    );
    return parseExampleTypecheckProjects(
      manifest?.scripts?.['typecheck:examples'],
    );
  } catch {
    return null;
  }
}

function runDirectProject(
  project,
  { cwd = process.cwd(), env = process.env, spawnFn = spawn } = {},
) {
  const started = Date.now();
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawnFn(
        process.execPath,
        ['scripts/tsc-slot.mjs', '--noEmit', '-p', project],
        {
          cwd,
          env,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
    } catch (error) {
      resolve({
        project,
        ok: false,
        exitCode: null,
        seconds: 0,
        stdout: '',
        stderr: String(error?.message ?? error),
      });
      return;
    }
    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', (error) => {
      resolve({
        project,
        ok: false,
        exitCode: null,
        seconds: (Date.now() - started) / 1000,
        stdout,
        stderr: stderr
          ? `${stderr}\n${String(error?.message ?? error)}`
          : String(error?.message ?? error),
      });
    });
    child.once('close', (code) => {
      resolve({
        project,
        ok: code === 0,
        exitCode: code,
        seconds: (Date.now() - started) / 1000,
        stdout,
        stderr,
      });
    });
  });
}

function foldExampleProjectResults(projectResults, elapsedSeconds) {
  const failed = projectResults.filter((entry) => !entry.ok);
  const stdoutParts = [];
  const stderrParts = [];
  for (const entry of projectResults) {
    const out = (entry.stdout ?? '').trimEnd();
    const err = (entry.stderr ?? '').trimEnd();
    if (out) stdoutParts.push(`[${entry.project}]\n${out}`);
    if (err) stderrParts.push(`[${entry.project}]\n${err}`);
    if (!entry.ok && !out && !err) {
      stderrParts.push(
        `FAIL: ${entry.project} exited ${entry.exitCode ?? 'null'}`,
      );
    }
  }
  return {
    id: 'typecheck:examples',
    script: 'typecheck:examples',
    ok: failed.length === 0,
    exitCode: failed[0] ? (failed[0].exitCode ?? 1) : 0,
    seconds: elapsedSeconds,
    stdout: stdoutParts.join('\n'),
    stderr: stderrParts.join('\n'),
    spawnError: false,
  };
}

/**
 * Every lane's compiler takes a host-wide slot (`scripts/tsc-slot.mjs`), so
 * starting more lanes than there are slots only adds idle npm/node processes
 * queued behind them. The per-invocation concurrency is capped at the slot
 * count; the slots themselves bound the total across worktrees.
 *
 * @param {{ env?: NodeJS.ProcessEnv, concurrency?: number }} [options]
 *   Annotated because `tsconfig.scripts.json` runs with checkJs:false, where
 *   an undefaulted destructured property is dropped from the inferred type.
 */
export function typecheckConcurrency({ env = process.env, concurrency } = {}) {
  // A cold server check alone reached 11.4 GiB on Linux (#7124). Keep
  // peak-memory compilers solo on the 16 GiB statics runner. Leave the host
  // slot policy and the full project list intact.
  if (env.STATION_CI_FAST_SCOPE === 'statics') return 1;
  const slots = resolveSlotCount({ env });
  return Number.isInteger(concurrency) && concurrency > 0
    ? Math.min(concurrency, slots)
    : slots;
}

/**
 * Concurrency for lightweight package/example compilers. Outside `statics`,
 * matches `typecheckConcurrency`. Inside `statics`, allows up to 2 lightweight
 * compilers within `STATION_TYPECHECK_SLOTS` while keeping peak-memory lanes
 * (`typecheck:server-tests`, `typecheck:ui`) completely solo.
 *
 * @param {{ env?: NodeJS.ProcessEnv, concurrency?: number }} [options]
 */
function lightweightTypecheckConcurrency({
  env = process.env,
  concurrency,
} = {}) {
  const slots = resolveSlotCount({ env });
  const requested =
    Number.isInteger(concurrency) && concurrency > 0
      ? Math.min(concurrency, slots)
      : slots;
  if (env.STATION_CI_FAST_SCOPE === 'statics') return Math.min(requested, 2);
  return requested;
}

/**
 * @param {{
 *   cwd?: string,
 *   env?: NodeJS.ProcessEnv,
 *   concurrency?: number,
 *   spawnFn?: (command: string, args: string[], options: object) => import('node:events').EventEmitter,
 *   npmBin?: string,
 *   platform?: string,
 *   log?: (message: string) => void,
 *   logError?: (message: string) => void,
 *   expandExamples?: boolean,
 * }} [options]
 */
export async function runTypecheckAggregate(options = {}) {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const log = options.log ?? console.log;
  const logError = options.logError ?? console.error;
  const isStatics = env.STATION_CI_FAST_SCOPE === 'statics';
  const concurrency = typecheckConcurrency({
    env,
    concurrency: options.concurrency,
  });
  const lightweightConcurrency = lightweightTypecheckConcurrency({
    env,
    concurrency: options.concurrency,
  });
  const shouldExpandExamples =
    options.expandExamples ?? options.spawnFn === undefined;
  const exampleProjects =
    shouldExpandExamples && lightweightConcurrency > 1
      ? readExampleTypecheckProjects(cwd)
      : null;

  if (!isStatics && !exampleProjects) {
    log(
      `typecheck: ${resolveSlotCount({ env })} host typecheck slot(s) (${describeSlotSource({ env })}); running up to ${concurrency} lane(s) at once.`,
    );
    return runLanesToCompletion({
      lanes: TYPECHECK_LANES,
      label: 'typecheck',
      ...options,
      concurrency,
    });
  }

  log(
    isStatics
      ? `typecheck: ${resolveSlotCount({ env })} host typecheck slot(s) (${describeSlotSource({ env })}); running peak-memory lanes solo and up to ${lightweightConcurrency} lightweight lane(s) at once${exampleProjects ? ` (${exampleProjects.length} example projects expanded)` : ''}.`
      : `typecheck: ${resolveSlotCount({ env })} host typecheck slot(s) (${describeSlotSource({ env })}); running up to ${lightweightConcurrency} lane(s) at once (${exampleProjects.length} example projects expanded).`,
  );

  const resultsById = new Map();
  let finishedLanes = 0;
  const recordLane = (result) => {
    resultsById.set(result.id, result);
    finishedLanes += 1;
    log(
      `[typecheck] ${result.ok ? 'done' : 'FAILED'} ${result.id} in ${result.seconds.toFixed(1)}s (${finishedLanes}/${TYPECHECK_LANES.length})`,
    );
  };

  const exclusiveLanes = isStatics
    ? TYPECHECK_LANES.filter((lane) =>
        MEMORY_EXCLUSIVE_STATICS_LANES.has(lane.id),
      )
    : [];
  const lightweightLanes = isStatics
    ? TYPECHECK_LANES.filter(
        (lane) => !MEMORY_EXCLUSIVE_STATICS_LANES.has(lane.id),
      )
    : TYPECHECK_LANES;

  // Run lightweight lanes (with `typecheck:examples` expanded into the same
  // bounded worker pool when enabled) without overlapping the peak-memory
  // server/ui compilers.
  const lightweightTasks = [];
  for (const lane of lightweightLanes) {
    if (lane.id === 'typecheck:examples' && exampleProjects) {
      for (
        let projectIndex = 0;
        projectIndex < exampleProjects.length;
        projectIndex += 1
      ) {
        lightweightTasks.push({
          kind: 'example',
          project: exampleProjects[projectIndex],
          projectIndex,
        });
      }
    } else {
      lightweightTasks.push({ kind: 'lane', lane });
    }
  }

  const limit = planConcurrency(lightweightTasks.length, {
    concurrency: lightweightConcurrency,
  });
  const exampleResults = exampleProjects
    ? new Array(exampleProjects.length)
    : null;
  let exampleStartedAt = null;
  let exampleFinishedCount = 0;

  await mapWithConcurrency(lightweightTasks, limit, async (task) => {
    if (task.kind === 'example') {
      if (exampleStartedAt === null) exampleStartedAt = Date.now();
      exampleResults[task.projectIndex] = await runDirectProject(task.project, {
        cwd,
        env,
        spawnFn: options.spawnFn,
      });
      exampleFinishedCount += 1;
      if (exampleFinishedCount === exampleProjects.length) {
        recordLane(
          foldExampleProjectResults(
            exampleResults,
            (Date.now() - exampleStartedAt) / 1000,
          ),
        );
      }
      return;
    }
    const result = await runLane(task.lane, {
      cwd,
      env,
      spawnFn: options.spawnFn,
      npmBin: options.npmBin,
      platform: options.platform,
    });
    recordLane(result);
  });

  // Run peak-memory compilers strictly one at a time on statics (#7124).
  for (const lane of exclusiveLanes) {
    const result = await runLane(lane, {
      cwd,
      env,
      spawnFn: options.spawnFn,
      npmBin: options.npmBin,
      platform: options.platform,
    });
    recordLane(result);
  }

  const orderedResults = TYPECHECK_LANES.map((lane) =>
    resultsById.get(lane.id),
  );
  const summary = summarizeLaneResults(orderedResults, { label: 'typecheck' });
  log(summary.text);
  if (!summary.ok) {
    logError(
      `FAIL: typecheck -- ${summary.failedLaneIds.length} lane(s) failed: ${summary.failedLaneIds.join(', ')}`,
    );
  }
  return summary.ok;
}

if (invokedDirectly(import.meta.url)) {
  assertVerificationHost('typecheck');
  const ok = await runTypecheckAggregate();
  if (!ok) process.exitCode = 1;
}
