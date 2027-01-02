#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { ciFastStepId, ciFastStepMarker } from './lib/ci-fast-step-marker.mjs';
import {
  GATE_CONCURRENCY_ENV,
  resolveGateConcurrency,
} from './lib/gate-concurrency.mjs';
import {
  assertVerificationHost,
  LiveServiceVerificationError,
} from './lib/live-service-verification.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { npmInvocation } from './lib/npm-cli.mjs';
import { mapWithConcurrency } from './lib/npm-lane-aggregate.mjs';
import { PRODUCT_LAW_TIMEOUT_EXIT_CODE } from './lib/product-laws.mjs';
import { CI_FAST_TIMEOUT_MS } from './verification-lanes.mjs';

export const FAST_FEEDBACK_TIMEOUT_MS = CI_FAST_TIMEOUT_MS;
/**
 * The owner-final cause this runner prints when it stops the lane at its
 * budget. Exported so the receipt/reporter tests that model that line derive
 * it rather than restating a minute count that drifts with the budget.
 */
export const CI_FAST_BUDGET_EXCEEDED_CAUSE = `ci:fast exceeded its ${FAST_FEEDBACK_TIMEOUT_MS / 60_000}-minute feedback budget`;
export const FAST_BASE_ENV = 'STATION_CI_FAST_BASE';
/**
 * Mirrors CHANGED_DEADLINE_ENV in run-changed-verification.mjs, which this
 * runner must not import (it loads Vitest); run-ci-fast.test.ts pins them equal.
 */
export const CHANGED_DEADLINE_ENV = 'STATION_TEST_CHANGED_DEADLINE_AT';
/**
 * #2855: the share of the selector's allowance related discovery may use, so
 * a slow discovery cannot starve the tests it selects. Discovery is a fixed
 * graph build: 27-38s on hosted runners, up to 66s on a dev host at load
 * 47-93. A quarter of the 680s allowance is 170s; after the selector's 30s
 * reserve that is a 140s discovery timeout, ~3.7x the worst hosted and ~2x
 * the worst loaded measurement, while the tests keep at least 510s.
 */
export const FAST_SELECTOR_DISCOVERY_SHARE = 0.25;
/**
 * #2709: the required `fast-checks` check is an aggregator over a sharded
 * affected-test selection (scripts/fast-checks-shard.mjs) and a statics job.
 * The statics job runs this lane with the scope set to `statics`, which drops
 * the selector because the shards own it. Unset keeps the whole lane: local
 * `npm run ci:fast` and fork-smoke still run the selection here.
 */
export const FAST_SCOPE_ENV = 'STATION_CI_FAST_SCOPE';
export const FAST_SCOPE_STATICS = 'statics';
export const SELECTOR_DEFERRED_EXIT_CODE = 3;
export const CI_FAST_INFRASTRUCTURE_EXIT_CODE = PRODUCT_LAW_TIMEOUT_EXIT_CODE;
/** Emitted only by this owner after its nested command has settled. */
export const CI_FAST_OWNER_INFRASTRUCTURE_PREFIX =
  '[station-ci-fast-owner-final] ';
export const CI_FAST_NESTED_INFRASTRUCTURE_CAUSE =
  'ci:fast nested infrastructure exit';
export const SELECTOR_DEFERRED_MESSAGE =
  'ci:fast: affected-test selection deferred; full-regression remains the required completion gate.\n';
// Reserve enough headroom for ALL the static invariants so an affected-test
// selection cannot consume the whole feedback window before they run.
//
// Raised 30s -> 150s by station#4273, which added the typecheck aggregate.
// The pre-existing invariants remain well below 10 seconds cold; the new
// pair is what needs the room. Measured on a dev host under load ~20:
// `build:connect` 7s, `typecheck-aggregate` 82s for all 13 lanes (it runs
// them with bounded concurrency, so it is CHEAPER than the 72s three of
// those lanes cost run sequentially). 150s left ~9.5min of the then
// twelve-minute budget for affected-test selection, including the observed
// 385-test hosted selection that exhausted the previous seven-minute budget.
// If a real runner disagrees, the scoped fallback is `typecheck:server-tests`
// alone (27s, and the only lane of the thirteen that needs no build) — that
// covers where both of #4273's motivating breaks actually landed.
//
// Raised 150s -> 220s on 2026-09-14 when `proof:repo-governance` (4s),
// `lint:check` (7s) and `veritas:readiness` (15s idle, 35s typical, 75s on
// this host at load 48) joined the list. The whole list was then timed end
// to end on this branch, every command real and green: 114s wall at load
// ~25. 220s is ~1.9x that, which is deliberately more headroom than the
// ~1.5x #4273 left, because a hosted runner has two cores and this host's
// concurrency is doing some of the work (the typecheck aggregate alone runs
// at 447% CPU here).
//
// What that spent under the then twelve-minute budget: 720s - 220s = 500s
// (8.3min) for affected-test selection, down from 570s (9.5min). Under the
// current fifteen-minute budget (#2577) it is 900s - 220s = 680s (11.3min).
// The selection budget observed to be too small was the seven-minute one
// #4273 replaced, and the 385-test hosted selection that exhausted it fits
// inside either. If a real selection ever
// needs more than this, raise the lane budget rather than
// dropping an invariant back out of the list — the gap this list closes is
// that a violation was unobservable before merge, and a shorter static set
// restores exactly that.
//
// Hosted evidence, 2026-09-22 (2-4 vCPU ubuntu-22.04): the static set alone
// takes longer than this reserve. In fast-checks run 35784946947 the whole
// ci:fast step took 365s, and the statics AFTER verification:policy:gate's
// focused Vitest (which printed "Start at 21:13:41") ran 232s to the step's
// end at 21:17:33; run 35778933422 took 311s and 178s. The earlier statics
// and a small selection share the remainder, so the hosted static set is
// roughly 250-330s.
//
// Deliberately NOT raised to match (re-checked by #2577, whose 88 hosted
// runs put the tail from verification:policy:gate onward at 165-315s). The
// reserve does not add time; it only decides where an overrun of the 900s
// budget is cut. A selection allowed 680s whose statics then need 315s dies
// at 900s inside the statics; a reserve of 315s would kill that selection at
// 585s instead, which is just as red, and would ALSO fail selections of
// 585-680s that pass because their statics happened to be quick. Raising
// the reserve therefore only converts passes into infrastructure errors (its
// one gain is a doomed run failing a few minutes sooner). The real levers
// are the policy-pinned lane budget (verification-policy-gate.test.ts pins
// it) and a shorter static set (the typecheck aggregate is its largest
// member). #2577 pulled both as far as the data supported: the budget went
// from twelve to fifteen minutes (see CI_FAST_TIMEOUT_MS in
// verification-lanes.mjs) and the typecheck aggregate starts its longest
// lanes first.
export const FAST_STATIC_RESERVE_MS = 220_000;
export const CONTENT_INTEGRITY_FAST_COMMAND = Object.freeze([
  'npm',
  Object.freeze(['run', 'content:integrity']),
]);
export const CHANGESET_STATUS_FAST_COMMAND = Object.freeze([
  process.execPath,
  Object.freeze(['scripts/check-changesets.mjs']),
]);
/**
 * #3372: cheap source ratchets that run FIRST, before the affected-test
 * selector and the static set's typecheck aggregate, in every scope. The
 * state-primitives ratchet is a pre-push static gate
 * (check-prepush-static-gates.mjs) that ci:fast never ran, so a known-bad UI
 * change passed a whole ci:fast run and was refused only at push. A pure
 * source read, ~3s on a dev host at load ~20; a failure here returns before
 * any selection or typecheck is launched.
 */
export const STATE_PRIMITIVES_FAST_COMMAND = Object.freeze([
  process.execPath,
  Object.freeze(['scripts/state-primitives-ratchet.mjs']),
]);
export const FAST_EARLY_COMMANDS = Object.freeze([
  STATE_PRIMITIVES_FAST_COMMAND,
]);
export const FAST_STATIC_COMMANDS = Object.freeze([
  Object.freeze([
    process.execPath,
    Object.freeze(['scripts/node-runtime-contract.mjs']),
  ]),
  // Lifecycle verification also checks nearest workspace resolution. A copied
  // root node_modules can otherwise make this lane green while a workspace's
  // required nested version is absent and TypeScript resolves a wrong parent.
  Object.freeze(['npm', Object.freeze(['run', 'dependencies:verify'])]),
  Object.freeze(['npm', Object.freeze(['run', 'lockfile-sync:gate'])]),
  CHANGESET_STATUS_FAST_COMMAND,
  // Attribute new code-health debt while its author still owns the change.
  // Only unused exports/types block; statistical scores remain review evidence.
  Object.freeze([
    process.execPath,
    Object.freeze(['scripts/code-health-gate.mjs']),
  ]),
  // A fixed real-time wait added to a test passes once in the queue and
  // reds Nightly later under load (four did on 2026-09-23). Flag the added
  // line while its author still owns it; a `real-time: <reason>` waives it.
  Object.freeze([
    process.execPath,
    Object.freeze(['scripts/test-realtime-wait-gate.mjs']),
  ]),
  // The merge-queue `diff` job's `git diff --check`, judged on the lines this
  // change adds since STATION_CI_FAST_BASE. Before this joined the lane a
  // trailing space first failed in the queue (#4870, #4630). Well under 1s.
  Object.freeze([
    process.execPath,
    Object.freeze(['scripts/diff-whitespace-gate.mjs']),
  ]),
  Object.freeze(['npm', Object.freeze(['run', 'channel-ports:check'])]),
  Object.freeze(['npm', Object.freeze(['run', 'gate:workflows'])]),
  // #2922: verify:static gates that were composed only by the merge queue and
  // Nightly, so their failures dequeued PRs about 30 minutes after queueing.
  // The evidence-check gate rejected #2886's unregistered documentation-truth
  // check. Source reads with no build: 3-4s for the evidence-check gate, well
  // under 1s for the rest (measured at load ~15; #2621 tracks the budget).
  Object.freeze([
    'npm',
    Object.freeze(['run', 'gate:evidence-check-execution']),
  ]),
  Object.freeze(['npm', Object.freeze(['run', 'install-script:check'])]),
  Object.freeze(['npm', Object.freeze(['run', 'mobile:permissions:gate'])]),
  // #3149: the native platform boundary scans every renderer source for Tauri
  // access outside the adapter. Its only pull-request test spawns it among
  // thirty other gates, and no path edge can select that for any src-ui change,
  // so #3114 first failed it in scheduled qualification. Under a second.
  Object.freeze(['npm', Object.freeze(['run', 'native-platform:ratchet'])]),
  // #3565: @kontourai/monument is a Tier 1 package (ADR 0005) and may import
  // nothing of Station's, and Station reaches it only through its entry
  // points. Its cost is reading every Station source file to find the ones
  // that name the package, then parsing those: ~1s idle, ~5-7s at load ~30.
  // Here so a planted import fails the pull request, not only the merge
  // queue.
  Object.freeze([
    'npm',
    Object.freeze(['run', 'monument-import-boundary:gate']),
  ]),
  Object.freeze([
    'npm',
    Object.freeze(['run', 'agent-plugin:validators:gate']),
  ]),
  Object.freeze(['npm', Object.freeze(['run', 'settings:registry:gate'])]),
  CONTENT_INTEGRITY_FAST_COMMAND,
  // Names Station must not reference, in any tracked file.
  Object.freeze(['npm', Object.freeze(['run', 'content:excluded-names'])]),
  // CLI help topics must have a `###` heading in docs/reference/cli.md
  // (scripts/cli-doc-parity.mjs). Pure source read, no build, ~50ms. Until
  // this joined the lane, the CLI↔docs contract was enforced ONLY by the
  // nightly full-regression gate, so #1795 could register the `open` verb
  // and land red on main, discovered by the next Nightly a day later.
  Object.freeze(['npm', Object.freeze(['run', 'docs:cli-parity:check'])]),
  // Every Station Control tool and CLI action is classified in
  // scripts/cli-mcp-parity.json, and its missing set only shrinks. Loads the
  // two registries through tsx; no build, ~1s.
  Object.freeze(['npm', Object.freeze(['run', 'cli-mcp:parity:check'])]),
  Object.freeze(['npm', Object.freeze(['run', 'docs:feature-previews:check'])]),
  // #2803: docs are no longer a whole-diff deferral, and these two were
  // composed only by verify:static (the merge queue and Nightly), which is
  // how #2797 reached the queue with a broken doc reference. Both read every
  // live doc against the repository, so a code change that breaks a doc
  // fails here too. ~1s each (measured at load ~65).
  Object.freeze(['npm', Object.freeze(['run', 'docs:reference:gate'])]),
  Object.freeze(['npm', Object.freeze(['run', 'docs:links:check'])]),
  // #2803 review: once docs/** paths complete in fast-checks, these three
  // docs:truth:gate members must run here too, or a doc edit they reject
  // (a vendor name in the public pages, a hand-edited generated reference)
  // reports completed and fails only in the queue. Node builtins and
  // `git ls-files`, no build; ~0.2-2.7s each (measured at load ~80).
  Object.freeze(['npm', Object.freeze(['run', 'docs:public:hygiene'])]),
  Object.freeze(['npm', Object.freeze(['run', 'docs:issue-lifecycle:check'])]),
  Object.freeze([
    'npm',
    Object.freeze(['run', 'docs:public:contract-examples']),
  ]),
  // Numbered ADRs in docs/adr are frozen; decisions are records in
  // docs/decisions, checked by Corpus. This is the required lane for both:
  // the shared Docs kit gate also runs them but is advisory. The check reads
  // the same base as this lane, so a new ADR file fails here, and an invalid
  // record or stale index fails with or without a base.
  Object.freeze(['npm', Object.freeze(['run', 'check:decisions'])]),
  // PRECONDITION for the typecheck aggregate below, same shape as
  // `build:connect`: the Basis MCP app bundles are git-ignored build output
  // that `typecheck:basis-pane`, `typecheck:server-tests`, and `typecheck:ui`
  // resolve as ordinary modules. Generating here (~2s) makes the lane
  // self-sufficient rather than dependent on an earlier install having run
  // in the same tree. Nothing is tracked, so there is nothing to be stale.
  Object.freeze([
    process.execPath,
    Object.freeze(['scripts/generate-basis-mcp-apps.mjs']),
  ]),
  Object.freeze(['npm', Object.freeze(['run', 'verification:policy:gate'])]),
  // ~4s of source reads through scripts/proof-family-lane.mjs. Until this
  // joined the lane the governance proof was composed ONLY by
  // `full:regression:raw`, and full-regression.yml declares no push,
  // pull_request, merge_group or schedule trigger — it is reachable from
  // nightly.yml, release.yml and ci.yml's workflow_dispatch job alone. So a
  // governance violation could not be observed before merge at all, and after
  // merge only by the next Nightly. Two reached main that way on 2026-09-14
  // (the unreviewed `.message` egress from #2061's Boards create conflict, and
  // #2080's third argument breaking a support-services guardrail literal), and
  // the Nightly that was supposed to find them had itself been red since
  // 2026-09-12 on an unrelated stale test, so nothing surfaced either one.
  Object.freeze(['npm', Object.freeze(['run', 'proof:repo-governance'])]),
  // Readiness executes full-repository lint as its required style-standard check.
  // ~35s (15s on an idle host, 75s on this one at load 48). Repository
  // governance readiness: required artifacts, the AI instruction-file sync,
  // the protected-standards attestation, and the evidence-checks it routes.
  // Nothing enforced it anywhere before this — not ci:fast, not the pre-push
  // hook, and not full:regression either, so the "run `veritas readiness` and
  // address any FAIL lines" instruction every AGENTS.md carries rested
  // entirely on the contributor remembering.
  //
  // Not redundant with the proof above, measured rather than assumed:
  // `proof:repo-governance` evaluates three of the nine repo-standards rules
  // (REPO_GOVERNANCE_RULE_IDS in scripts/proof-family-lane.mjs), readiness
  // evaluates all nine plus the protected-standards attestation. Deleting
  // docs/strategy/multi-agent-delivery-protocol.md leaves the proof, the
  // policy gate and lint green and reds readiness alone, on
  // `verification-conduct-sentinels-and-fault-injection`.
  //
  // `--working-tree` does NOT narrow this to the diff, which matters because
  // a CI checkout has no diff. Measured both ways: a forbidden shared-root
  // import reds the run whether it is uncommitted or committed with a clean
  // tree, so the file-matched rules evaluate the repository's files here
  // exactly as they do locally. The "0 files changed -> no matched nodes"
  // line printed on a clean tree reports changed-node routing, not these
  // rules — reading it as "nothing was checked" is the trap.
  Object.freeze([
    'npm',
    Object.freeze(['run', 'veritas:readiness', '--', '--format', 'json']),
  ]),
  // PRECONDITION for the aggregate below, not a build step for its own sake
  // (station#4273). `typecheck:ui` resolves `@kontourai/station-connect`
  // through `packages/connect/dist`; without it that lane reports a bogus
  // `Cannot find module` — verified by removing the directory and re-running.
  // The workflow builds connect anyway, but LATER in the same job, so
  // relying on that ordering would make this gate silently depend on an
  // invisible step and degrade to noise the day someone reorders it. 7s.
  Object.freeze(['npm', Object.freeze(['run', 'build:connect'])]),
  // The coverage station#4273 exists to add: `ci:fast` ran NO typecheck, so
  // `typecheck:*` was invisible to `pull_request` and a red main showed
  // green on every PR — twice in 24 hours, each break assembled from
  // several independently-green merges. Runs the aggregate directly rather
  // than `npm run typecheck`, because that script chains `dist:freshness`
  // ahead of it and would fail here on an unbuilt `packages/cli/dist`
  // before any lane ran — hiding every diagnostic behind a precondition
  // this gate does not need. The aggregate reports EVERY failing lane
  // (station#4249 slice 2), so one run names all contributors' errors.
  Object.freeze([
    process.execPath,
    Object.freeze(['scripts/typecheck-aggregate.mjs']),
  ]),
  Object.freeze([
    process.execPath,
    Object.freeze(['scripts/agent-runtime-import-boundary-gate.mjs']),
  ]),
  // verify:static members that otherwise ran only in full qualification
  // (main, release, Nightly), so a pull request could not observe them. The
  // generated Conduit conformance artifact is derived from lockfile versions:
  // a dependency bump that left it stale kept main qualification red for
  // about six days in 2026-11. The rest are source reads with no build or
  // network. Measured alone on a dev host at load ~29: conformance 3s,
  // knowledge-kit import 3s, test-import existence 6s, the other three
  // under 1s each. The static reserve above is deliberately not raised; see
  // its comment for why a reserve does not buy time.
  Object.freeze(['npm', Object.freeze(['run', 'conduit:conformance:check'])]),
  Object.freeze(['npm', Object.freeze(['run', 'examples:conformance'])]),
  Object.freeze(['npm', Object.freeze(['run', 'product-version:check'])]),
  Object.freeze(['npm', Object.freeze(['run', 'knowledge-kit-import:gate'])]),
  Object.freeze([
    'npm',
    Object.freeze(['run', 'builder-delivery-viewer-import:gate']),
  ]),
  Object.freeze(['npm', Object.freeze(['run', 'gate:test-import-existence'])]),
]);

export function fastBase(env = process.env) {
  const base = env[FAST_BASE_ENV] || 'origin/main';
  if (typeof base !== 'string' || !base || base.startsWith('-'))
    throw new Error(`${FAST_BASE_ENV} must be a Git ref, not an option`);
  return base;
}

/**
 * `all` unless the scope names exactly `statics`. Any other value is refused:
 * a misspelled scope must not quietly run a different set of checks.
 */
export function fastScope(env = process.env) {
  const scope = env[FAST_SCOPE_ENV];
  if (scope === undefined || scope === '') return 'all';
  if (scope === FAST_SCOPE_STATICS) return FAST_SCOPE_STATICS;
  throw new Error(
    `${FAST_SCOPE_ENV} must be unset or '${FAST_SCOPE_STATICS}', not '${String(scope).slice(0, 64)}'`,
  );
}

/** A bounded execution fault, distinct from an invalid policy/configuration. */
export class CiFastInfrastructureError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'CiFastInfrastructureError';
  }
}

function remaining(startedAt, now = Date.now) {
  return FAST_FEEDBACK_TIMEOUT_MS - (now() - startedAt);
}

/**
 * Human-readable label for a `[command, args]` pair, e.g.
 * `node scripts/typecheck-aggregate.mjs` or `npm run veritas:readiness`.
 * Used only for the per-step timing line below; never parsed back.
 */
export function describeCiFastCommand(command, args) {
  return [command, ...args].join(' ');
}

/** One decimal place is enough resolution to answer "where did the time go". */
export function formatCiFastElapsedSeconds(elapsedMs) {
  return (elapsedMs / 1000).toFixed(1);
}

export function classifyCiFastCommandResult(result) {
  if (result?.error?.code === 'ETIMEDOUT')
    throw new CiFastInfrastructureError(CI_FAST_BUDGET_EXCEEDED_CAUSE);
  if (result?.error)
    throw new CiFastInfrastructureError(
      `ci:fast command could not start: ${result.error.message}`,
      { cause: result.error },
    );
  if (typeof result?.signal === 'string' && result.signal.length > 0)
    throw new CiFastInfrastructureError(
      `ci:fast command terminated by signal ${result.signal.slice(0, 32)}`,
    );
  if (result?.status == null)
    throw new CiFastInfrastructureError(
      'ci:fast command ended without an exit status',
    );
  return result.status;
}

/**
 * Static preconditions that run serially first so a broken Node runtime or
 * dependency install fails fast before launching parallel static gates.
 */
const STATIC_PRECONDITION_STEP_IDS = new Set([
  'scripts/node-runtime-contract.mjs',
  'dependencies:verify',
]);

/**
 * Lightweight, independent read-only static gates safe to overlap with bounded
 * CPU concurrency (`resolveGateConcurrency`). Heavy memory/CPU checks
 * (`code-health-gate`, `verification:policy:gate`, `veritas:readiness`,
 * `typecheck-aggregate`) are explicitly excluded so they never overlap each
 * other on 4-vCPU / 15.6 GiB hosted runners (#5884, #7124). Any unrecognized
 * command added to `FAST_STATIC_COMMANDS` later defaults to a serial wave.
 */
const LIGHTWEIGHT_READ_ONLY_STEP_IDS = new Set([
  'lockfile-sync:gate',
  'scripts/check-changesets.mjs',
  'scripts/test-realtime-wait-gate.mjs',
  'scripts/diff-whitespace-gate.mjs',
  'channel-ports:check',
  'gate:workflows',
  'gate:evidence-check-execution',
  'install-script:check',
  'mobile:permissions:gate',
  'native-platform:ratchet',
  'monument-import-boundary:gate',
  'agent-plugin:validators:gate',
  'settings:registry:gate',
  'content:integrity',
  'content:excluded-names',
  'docs:cli-parity:check',
  'cli-mcp:parity:check',
  'docs:feature-previews:check',
  'docs:reference:gate',
  'docs:links:check',
  'docs:public:hygiene',
  'docs:issue-lifecycle:check',
  'docs:public:contract-examples',
  'check:decisions',
  'proof:repo-governance',
  'scripts/agent-runtime-import-boundary-gate.mjs',
  'conduit:conformance:check',
  'examples:conformance',
  'product-version:check',
  'knowledge-kit-import:gate',
  'builder-delivery-viewer-import:gate',
  'gate:test-import-existence',
]);

/**
 * Disjoint build preconditions required before `scripts/typecheck-aggregate.mjs`
 * (`packages/basis-pane` vs `packages/connect/dist`).
 */
const TYPECHECK_BUILD_PRECONDITION_STEP_IDS = new Set([
  'scripts/generate-basis-mcp-apps.mjs',
  'build:connect',
]);

/**
 * Longest-first scheduling hints for the lightweight read-only wave. Only
 * affects worker dispatch order; output and failure exit codes stay in
 * canonical `FAST_STATIC_COMMANDS` order.
 */
const READ_ONLY_SCHEDULING_PRIORITY = new Map([
  ['docs:links:check', 0],
  ['content:excluded-names', 1],
  ['gate:test-import-existence', 2],
  ['gate:workflows', 3],
  ['gate:evidence-check-execution', 4],
  ['docs:feature-previews:check', 5],
  ['monument-import-boundary:gate', 6],
  ['check:decisions', 7],
  ['proof:repo-governance', 8],
  ['knowledge-kit-import:gate', 9],
]);

/**
 * Partition `FAST_STATIC_COMMANDS` into ordered execution waves while keeping
 * every member accounted for once:
 * 1. Serial runtime/dependency preconditions.
 * 2. Bounded-parallel lightweight read-only gates (longest-first dispatch,
 *    canonical catalog-order reporting).
 * 3. Serial heavy/stateful gates (`code-health-gate`, `verification:policy:gate`,
 *    `veritas:readiness`, plus any unrecognized future command) in catalog order,
 *    with the disjoint typecheck build preconditions (`generate-basis-mcp-apps`,
 *    `build:connect`) grouped right ahead of `typecheck-aggregate.mjs`.
 *
 * @param {readonly (readonly [string, readonly string[]])[]} [commands]
 */
export function planCiFastStaticWaves(commands = FAST_STATIC_COMMANDS) {
  const toStep = ([command, args], catalogIndex) => ({
    command,
    args,
    selector: false,
    id: ciFastStepId(command, args),
    catalogIndex,
  });
  const steps = commands.map(toStep);
  const preconditions = [];
  const readOnly = [];
  const buildPreconditions = [];
  const serialRest = [];

  for (const step of steps) {
    if (STATIC_PRECONDITION_STEP_IDS.has(step.id)) preconditions.push(step);
    else if (LIGHTWEIGHT_READ_ONLY_STEP_IDS.has(step.id)) readOnly.push(step);
    else if (TYPECHECK_BUILD_PRECONDITION_STEP_IDS.has(step.id))
      buildPreconditions.push(step);
    else serialRest.push(step);
  }

  const waves = [];
  for (const step of preconditions) {
    waves.push({ kind: 'serial', name: step.id, steps: [step] });
  }
  if (readOnly.length > 0) {
    waves.push({
      kind: 'parallel',
      name: 'read-only-static-gates',
      steps: readOnly,
    });
  }
  let emittedBuildPreconditions = false;
  for (const step of serialRest) {
    if (
      step.id === 'scripts/typecheck-aggregate.mjs' &&
      buildPreconditions.length > 0 &&
      !emittedBuildPreconditions
    ) {
      waves.push({
        kind: buildPreconditions.length > 1 ? 'parallel' : 'serial',
        name: 'typecheck-preconditions',
        steps: buildPreconditions,
      });
      emittedBuildPreconditions = true;
    }
    waves.push({ kind: 'serial', name: step.id, steps: [step] });
  }
  if (buildPreconditions.length > 0 && !emittedBuildPreconditions) {
    waves.push({
      kind: buildPreconditions.length > 1 ? 'parallel' : 'serial',
      name: 'typecheck-preconditions',
      steps: buildPreconditions,
    });
  }
  return waves;
}

function resolveInvocation(command, args, { cwd, env, prerequisite }) {
  // #3372: an early ratchet whose script is absent is a broken lane, not a
  // failed check: refuse it as infrastructure (exit 80) before launching.
  if (prerequisite !== undefined && !existsSync(resolve(cwd, prerequisite)))
    throw new CiFastInfrastructureError(
      `ci:fast prerequisite is missing: ${prerequisite}`,
    );
  if (command !== 'npm') return { command, args };
  try {
    return npmInvocation(args, { env });
  } catch (cause) {
    throw new CiFastInfrastructureError(
      `ci:fast npm launcher could not resolve: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}

function run(command, args, { cwd, timeout, env, prerequisite }) {
  const invocation = resolveInvocation(command, args, {
    cwd,
    env,
    prerequisite,
  });
  const result = spawnSync(invocation.command, invocation.args, {
    cwd,
    ...(env ? { env } : {}),
    stdio: 'inherit',
    timeout,
    windowsHide: true,
  });
  return classifyCiFastCommandResult(result);
}

function runAsync(
  command,
  args,
  { cwd, timeout, env, prerequisite, capture = false, signal },
) {
  let invocation;
  try {
    invocation = resolveInvocation(command, args, { cwd, env, prerequisite });
  } catch (error) {
    return Promise.reject(error);
  }
  return new Promise((resolvePromise, rejectPromise) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let killTimer;
    let child;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
      try {
        const status = classifyCiFastCommandResult(outcome);
        resolvePromise({ status, stdout, stderr });
      } catch (error) {
        if (error instanceof CiFastInfrastructureError) {
          error.stdout = stdout;
          error.stderr = stderr;
        }
        rejectPromise(error);
      }
    };
    const terminate = (isTimeout) => {
      if (settled || !child) return;
      if (isTimeout) timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // Already exited.
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Already exited.
        }
      }, 1_000);
    };
    const onAbort = () => terminate(true);
    if (signal?.aborted) {
      finish({
        error: Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }),
      });
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => terminate(true), Math.max(1, timeout));
    try {
      child = spawn(invocation.command, invocation.args, {
        cwd,
        ...(env ? { env } : {}),
        stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
        windowsHide: true,
      });
    } catch (error) {
      finish({ error });
      return;
    }
    if (capture) {
      child.stdout?.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stderr?.on('data', (chunk) => {
        stderr += chunk;
      });
    }
    child.once('error', (error) => finish({ error }));
    child.once('close', (status, exitSignal) => {
      if (timedOut) {
        finish({
          error: Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }),
        });
        return;
      }
      finish({ status, signal: exitSignal });
    });
  });
}

function scheduleWaveSteps(steps) {
  return steps
    .map((step, waveIndex) => ({ step, waveIndex }))
    .sort((left, right) => {
      const leftRank = READ_ONLY_SCHEDULING_PRIORITY.get(left.step.id) ?? 1000;
      const rightRank =
        READ_ONLY_SCHEDULING_PRIORITY.get(right.step.id) ?? 1000;
      return leftRank - rightRank || left.waveIndex - right.waveIndex;
    });
}

/**
 * Run the cheap early ratchets, then the exact affected Vitest selection,
 * then the fixed static invariant waves with bounded read-only parallelism.
 *
 * Output for parallel waves is buffered per command and flushed in deterministic
 * catalog order (passing steps first, failing steps last) so logs never
 * interleave and `verification-reporter.mjs` always attributes a failing step.
 *
 * @param {{
 *   cwd?: string,
 *   env?: NodeJS.ProcessEnv,
 *   now?: () => number,
 *   concurrency?: number,
 *   execute?: (
 *     command: string,
 *     args: readonly string[],
 *     options: {
 *       cwd: string,
 *       timeout: number,
 *       env?: NodeJS.ProcessEnv,
 *       prerequisite?: string,
 *       capture?: boolean,
 *       signal?: AbortSignal,
 *     },
 *   ) => Promise<number | { status: number, stdout?: string, stderr?: string }> | number | { status: number, stdout?: string, stderr?: string },
 *   report?: (message: string) => void,
 *   reportError?: (message: string) => void,
 * }} [options]
 */
export async function runCiFastAsync({
  cwd = process.cwd(),
  env = process.env,
  now = Date.now,
  concurrency,
  execute = runAsync,
  report = (message) => process.stdout.write(message),
  reportError = (message) => process.stderr.write(message),
} = {}) {
  const startedAt = now();
  const base = fastBase(env);
  const scope = fastScope(env);
  const gateConcurrency = resolveGateConcurrency({ env, concurrency });

  const earlySteps = FAST_EARLY_COMMANDS.map(([command, args]) => ({
    command,
    args,
    selector: false,
    prerequisite: args[0],
  }));
  const selectorStep = {
    command: process.execPath,
    args: ['scripts/run-changed-verification.mjs', `--base=${base}`],
    selector: true,
  };
  const waves = [
    ...earlySteps.map((step) => ({
      kind: 'serial',
      name: ciFastStepId(step.command, step.args),
      steps: [step],
    })),
    ...(scope === 'all'
      ? [{ kind: 'serial', name: 'selector', steps: [selectorStep] }]
      : []),
    ...planCiFastStaticWaves(FAST_STATIC_COMMANDS),
  ];

  const normalizeOutcome = (value) =>
    typeof value === 'number'
      ? { status: value, stdout: '', stderr: '' }
      : {
          status: value.status,
          stdout: value.stdout ?? '',
          stderr: value.stderr ?? '',
        };

  for (const wave of waves) {
    if (
      wave.kind === 'serial' ||
      wave.steps.length === 1 ||
      gateConcurrency === 1
    ) {
      for (const { command, args, selector, prerequisite } of wave.steps) {
        const iterationStartedAt = now();
        const timeout =
          remaining(startedAt, now) - (selector ? FAST_STATIC_RESERVE_MS : 0);
        if (timeout <= 0) {
          throw new CiFastInfrastructureError(
            `${CI_FAST_BUDGET_EXCEEDED_CAUSE} before launching ${ciFastStepId(command, args)}`,
          );
        }
        report(ciFastStepMarker(command, args));
        const outcome = normalizeOutcome(
          await execute(command, args, {
            cwd,
            timeout,
            capture: false,
            ...(prerequisite === undefined ? {} : { prerequisite }),
            ...(selector
              ? {
                  env: {
                    ...env,
                    [CHANGED_DEADLINE_ENV]: String(
                      iterationStartedAt +
                        Math.floor(timeout * FAST_SELECTOR_DISCOVERY_SHARE),
                    ),
                  },
                }
              : {}),
          }),
        );
        report(
          `[ci:fast] ${describeCiFastCommand(command, args)} ${formatCiFastElapsedSeconds(now() - iterationStartedAt)}s\n`,
        );
        if (selector && outcome.status === SELECTOR_DEFERRED_EXIT_CODE) {
          report(SELECTOR_DEFERRED_MESSAGE);
          continue;
        }
        if (outcome.status !== 0) return outcome.status;
      }
      continue;
    }

    const waveRemaining = remaining(startedAt, now);
    if (waveRemaining <= 0) {
      const first = wave.steps[0];
      throw new CiFastInfrastructureError(
        `${CI_FAST_BUDGET_EXCEEDED_CAUSE} before launching ${ciFastStepId(first.command, first.args)}`,
      );
    }
    const waveStartedAt = now();
    const limit = Math.min(gateConcurrency, wave.steps.length);
    const scheduled = scheduleWaveSteps(wave.steps);
    const results = new Array(wave.steps.length);
    const abortController = new AbortController();
    // Cap nested concurrency inside child gates while an outer parallel wave is active.
    const parallelChildEnv = {
      ...env,
      [GATE_CONCURRENCY_ENV]: '1',
    };

    await mapWithConcurrency(scheduled, limit, async ({ step, waveIndex }) => {
      const stepStartedAt = now();
      const timeout = remaining(startedAt, now);
      if (timeout <= 0) {
        abortController.abort();
        results[waveIndex] = {
          step,
          elapsedMs: 0,
          stdout: '',
          stderr: '',
          status: CI_FAST_INFRASTRUCTURE_EXIT_CODE,
          error: new CiFastInfrastructureError(
            `${CI_FAST_BUDGET_EXCEEDED_CAUSE} before launching ${ciFastStepId(step.command, step.args)}`,
          ),
        };
        return;
      }
      try {
        const outcome = normalizeOutcome(
          await execute(step.command, step.args, {
            cwd,
            timeout,
            env: parallelChildEnv,
            capture: true,
            signal: abortController.signal,
          }),
        );
        results[waveIndex] = {
          step,
          elapsedMs: now() - stepStartedAt,
          stdout: outcome.stdout,
          stderr: outcome.stderr,
          status: outcome.status,
          error: null,
        };
      } catch (error) {
        if (
          error instanceof CiFastInfrastructureError &&
          error.message.includes('exceeded its')
        ) {
          abortController.abort();
        }
        results[waveIndex] = {
          step,
          elapsedMs: now() - stepStartedAt,
          stdout:
            error instanceof CiFastInfrastructureError &&
            typeof error.stdout === 'string'
              ? error.stdout
              : '',
          stderr:
            error instanceof CiFastInfrastructureError &&
            typeof error.stderr === 'string'
              ? error.stderr
              : '',
          status: CI_FAST_INFRASTRUCTURE_EXIT_CODE,
          error,
        };
      }
    });

    const passed = results.filter(
      (entry) => !entry.error && entry.status === 0,
    );
    const failed = results.filter((entry) => entry.error || entry.status !== 0);
    // Flush passing steps first, then failing steps, each in canonical catalog
    // order so verification-reporter.mjs's lastStepBoundary always attributes
    // a genuine failing step while still surfacing every failure in the wave.
    for (const entry of [...passed, ...failed]) {
      report(ciFastStepMarker(entry.step.command, entry.step.args));
      if (entry.stdout)
        report(
          entry.stdout.endsWith('\n') ? entry.stdout : `${entry.stdout}\n`,
        );
      if (entry.stderr)
        reportError(
          entry.stderr.endsWith('\n') ? entry.stderr : `${entry.stderr}\n`,
        );
      report(
        `[ci:fast] ${describeCiFastCommand(entry.step.command, entry.step.args)} ${formatCiFastElapsedSeconds(entry.elapsedMs)}s\n`,
      );
    }
    report(
      `[ci:fast] wave ${wave.name} (${wave.steps.length} steps, concurrency ${limit}) ${formatCiFastElapsedSeconds(now() - waveStartedAt)}s\n`,
    );

    const firstInfraError = failed.find((entry) => entry.error);
    if (firstInfraError) throw firstInfraError.error;
    if (failed.length > 0) {
      const nestedInfra = failed.find(
        (entry) => entry.status === CI_FAST_INFRASTRUCTURE_EXIT_CODE,
      );
      return nestedInfra ? nestedInfra.status : failed[0].status;
    }
  }
  return 0;
}

/**
 * Run the cheap early ratchets, then the exact affected Vitest selection,
 * then a short fixed invariant set. The broad static chain and full corpus
 * are intentionally absent: `full-regression` owns both completion-only
 * checks.
 */
export function runCiFast({
  cwd = process.cwd(),
  env = process.env,
  now = Date.now,
  execute = run,
  report = (message) => process.stdout.write(message),
} = {}) {
  const startedAt = now();
  const base = fastBase(env);
  const selectorStep = {
    command: process.execPath,
    args: ['scripts/run-changed-verification.mjs', `--base=${base}`],
    selector: true,
  };
  const fixedStep = ([command, args]) => ({ command, args, selector: false });
  // Each early ratchet is a direct node script that must exist to run.
  const earlyStep = ([command, args]) => ({
    ...fixedStep([command, args]),
    prerequisite: args[0],
  });
  const steps = [
    ...FAST_EARLY_COMMANDS.map(earlyStep),
    // A statics-only lane has no selector.
    ...(fastScope(env) === 'all' ? [selectorStep] : []),
    ...FAST_STATIC_COMMANDS.map(fixedStep),
  ];
  for (const { command, args, selector, prerequisite } of steps) {
    const iterationStartedAt = now();
    const timeout =
      remaining(startedAt, now) - (selector ? FAST_STATIC_RESERVE_MS : 0);
    if (timeout <= 0) {
      throw new CiFastInfrastructureError(
        `${CI_FAST_BUDGET_EXCEEDED_CAUSE} before launching ${ciFastStepId(command, args)}`,
      );
    }
    // Name only an attempted launch, including direct node commands.
    report(ciFastStepMarker(command, args));
    // #2855: the selector learns when its related discovery must end: a
    // pinned share of its allowance, instead of a fixed 60s. The statics need
    // no deadline of their own.
    const status = execute(command, args, {
      cwd,
      timeout,
      ...(prerequisite === undefined ? {} : { prerequisite }),
      ...(selector
        ? {
            env: {
              ...env,
              [CHANGED_DEADLINE_ENV]: String(
                iterationStartedAt +
                  Math.floor(timeout * FAST_SELECTOR_DISCOVERY_SHARE),
              ),
            },
          }
        : {}),
    });
    // station#2621: the timed-out receipt for a candidate merge_group run
    // showed no evidence at all of which step consumed the ~6 extra
    // minutes -- every command's own stdout is buffered by its own tooling
    // (npm-lane-aggregate.mjs prints nothing until every lane finishes) and
    // this runner never stamped a boundary between commands. Printing one
    // line per step, independent of whether the step's own tool prints
    // anything, makes the next timeout receipt answer "where did the time
    // go" without needing a bespoke reproduction.
    report(
      `[ci:fast] ${describeCiFastCommand(command, args)} ${formatCiFastElapsedSeconds(now() - iterationStartedAt)}s\n`,
    );
    if (selector && status === SELECTOR_DEFERRED_EXIT_CODE) {
      report(SELECTOR_DEFERRED_MESSAGE);
      continue;
    }
    if (status !== 0) return status;
  }
  return 0;
}

export function runCiFastCli({
  run = runCiFast,
  error = (message) => process.stderr.write(message),
} = {}) {
  try {
    const status = run();
    if (status === CI_FAST_INFRASTRUCTURE_EXIT_CODE)
      error(
        `\n${CI_FAST_OWNER_INFRASTRUCTURE_PREFIX}${CI_FAST_NESTED_INFRASTRUCTURE_CAUSE}\n`,
      );
    return status;
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    if (
      caught instanceof CiFastInfrastructureError ||
      caught instanceof LiveServiceVerificationError
    ) {
      error(`\n${CI_FAST_OWNER_INFRASTRUCTURE_PREFIX}${message}\n`);
      return CI_FAST_INFRASTRUCTURE_EXIT_CODE;
    }
    error(`${message}\n`);
    return 2;
  }
}

/**
 * @param {{
 *   run?: () => Promise<number> | number,
 *   error?: (message: string) => void,
 * }} [options]
 */
export async function runCiFastCliAsync({
  run = runCiFastAsync,
  error = (message) => process.stderr.write(message),
} = {}) {
  try {
    const status = await run();
    if (status === CI_FAST_INFRASTRUCTURE_EXIT_CODE)
      error(
        `\n${CI_FAST_OWNER_INFRASTRUCTURE_PREFIX}${CI_FAST_NESTED_INFRASTRUCTURE_CAUSE}\n`,
      );
    return status;
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    if (
      caught instanceof CiFastInfrastructureError ||
      caught instanceof LiveServiceVerificationError
    ) {
      error(`\n${CI_FAST_OWNER_INFRASTRUCTURE_PREFIX}${message}\n`);
      return CI_FAST_INFRASTRUCTURE_EXIT_CODE;
    }
    error(`${message}\n`);
    return 2;
  }
}

if (invokedDirectly(import.meta.url))
  process.exitCode = await runCiFastCliAsync({
    run: () => {
      assertVerificationHost('ci:fast');
      return runCiFastAsync();
    },
  });
