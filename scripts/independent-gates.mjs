import {
  GATE_CONCURRENCY_ENV,
  resolveGateConcurrency,
} from './lib/gate-concurrency.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import {
  mapWithConcurrency,
  planConcurrency,
  runLane,
  runLanesWithExitCode,
  summarizeLaneResults,
} from './lib/npm-lane-aggregate.mjs';

/**
 * Heavy Vitest-spawning lanes that must not overlap sibling CPU-bound scanners
 * inside the same gate group: overlapping them on 4-vCPU runners (especially
 * Windows) causes nested process oversubscription and 30s observation timeouts.
 */
export const EXCLUSIVE_VITEST_GATES = Object.freeze(
  new Set(['product-law:gate', 'test:fixtures:guard', 'release:static']),
);

// These checks share no prerequisites within a group. Run lightweight gates
// with bounded parallelism (capping nested child concurrency to 1) and run
// heavy Vitest-spawning gates solo while preserving catalog-order reporting,
// full failure output, and the first failing exit code in catalog order.
export const INDEPENDENT_GATES = {
  'verification:policy:gate': [
    'verification:policy:check',
    'product-law:gate',
    'test-temp-dir:ratchet',
    'windows-hide:ratchet',
    'type-laundering:gate',
    'conversation-boundary:gate',
    'durability:provider-branch:gate',
    'architecture:ratchet',
    'providers:protocol:check',
    'proof:repo-guardrails',
    'test:fixtures:guard',
  ],
  'gate:ui-contracts': [
    'unsaved-guard:gate',
    'state-primitives:ratchet',
    'source-size:ratchet',
    'mobile-css:ratchet',
    'motion-contract:ratchet',
    'responsive-surface:ratchet',
    'focus-visible:ratchet',
    'accent-foreground:ratchet',
    'shell-conformance:ratchet',
    'a11y:ratchet',
    'claim-fixture:ratchet',
    'font-origin:ratchet',
    'ui-glyph-coverage:ratchet',
    'lazy-boundary:ratchet',
    'button-cap:ratchet',
    'sdk-error-message:ratchet',
    'random-uuid:guard',
    'dialog-surface-class:guard',
    'stored-path-expansion:guard',
    'lint:component-style',
    'ui-copy-length:ratchet',
    'ui-copy-style:ratchet',
    'ui-css-slop:ratchet',
    'i18n:check',
  ],
  'gate:platform': [
    'knowledge-kit-import:gate',
    'builder-delivery-viewer-import:gate',
    'monument-import-boundary:gate',
    'agent-runtime-import-boundary:gate',
    'native-platform:ratchet',
    'release:static',
    'examples:conformance',
    'docs:reference:gate',
  ],
};

async function executeIsolatedGateGroup({
  group,
  lanes,
  parallelLanes,
  exclusiveLanes,
  concurrency,
  options,
}) {
  const cwd = options.cwd ?? process.cwd();
  const baseEnv = options.env ?? process.env;
  const nestedParallelEnv = { ...baseEnv, [GATE_CONCURRENCY_ENV]: '1' };
  const log = options.log ?? console.log;
  const logError = options.logError ?? console.error;
  const resultsById = new Map();
  let finished = 0;
  const record = (result) => {
    resultsById.set(result.id, result);
    finished += 1;
    log(
      `[${group}] ${result.ok ? 'done' : 'FAILED'} ${result.id} in ${result.seconds.toFixed(1)}s (${finished}/${lanes.length})`,
    );
  };

  if (parallelLanes.length > 0) {
    const limit = planConcurrency(parallelLanes.length, {
      concurrency,
      cpuCount: options.cpuCount,
    });
    await mapWithConcurrency(parallelLanes, limit, async (lane) => {
      const result = await runLane(lane, {
        cwd,
        env: nestedParallelEnv,
        spawnFn: options.spawnFn,
        npmBin: options.npmBin,
        platform: options.platform,
      });
      record(result);
    });
  }

  // Run heavy Vitest-spawning lanes strictly solo with the caller's original
  // environment so they neither contend with sibling scanners nor inherit a
  // nested outer concurrency cap while running alone.
  for (const lane of exclusiveLanes) {
    const result = await runLane(lane, {
      cwd,
      env: baseEnv,
      spawnFn: options.spawnFn,
      npmBin: options.npmBin,
      platform: options.platform,
    });
    record(result);
  }

  const orderedResults = lanes.map((lane) => resultsById.get(lane.id));
  const summary = summarizeLaneResults(orderedResults, { label: group });
  log(summary.text);
  if (!summary.ok) {
    logError(
      `FAIL: ${group} -- ${summary.failedLaneIds.length} lane(s) failed: ${summary.failedLaneIds.join(', ')}`,
    );
  }
  const failure = orderedResults.find((result) => !result.ok);
  return failure ? (failure.exitCode ?? 1) : 0;
}

/**
 * @param {string} group
 * @param {{
 *   cwd?: string,
 *   env?: NodeJS.ProcessEnv,
 *   concurrency?: number,
 *   cpuCount?: number,
 *   spawnFn?: (command: string, args: string[], options: object) => import('node:events').EventEmitter,
 *   npmBin?: string,
 *   platform?: string,
 *   log?: (message: string) => void,
 *   logError?: (message: string) => void,
 * }} [options]
 */
export function runIndependentGates(group, options = {}) {
  if (!Object.hasOwn(INDEPENDENT_GATES, group)) {
    throw new Error(`Unknown gate group: ${group}`);
  }
  const concurrency = resolveGateConcurrency({
    env: options.env,
    concurrency: options.concurrency,
    cpuCount: options.cpuCount,
  });
  const lanes = INDEPENDENT_GATES[group].map((script) => ({
    id: script,
    script,
  }));
  if (concurrency === 1) {
    return runLanesWithExitCode({
      ...options,
      label: group,
      concurrency: 1,
      lanes,
    });
  }
  const exclusiveLanes = lanes.filter((lane) =>
    EXCLUSIVE_VITEST_GATES.has(lane.id),
  );
  const parallelLanes = lanes.filter(
    (lane) => !EXCLUSIVE_VITEST_GATES.has(lane.id),
  );
  if (exclusiveLanes.length === 0) {
    const baseEnv = options.env ?? process.env;
    return runLanesWithExitCode({
      ...options,
      env: { ...baseEnv, [GATE_CONCURRENCY_ENV]: '1' },
      label: group,
      concurrency,
      lanes,
    });
  }
  return executeIsolatedGateGroup({
    group,
    lanes,
    parallelLanes,
    exclusiveLanes,
    concurrency,
    options,
  });
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = await runIndependentGates(process.argv[2]);
}
