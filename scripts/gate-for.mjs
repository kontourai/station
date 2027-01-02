#!/usr/bin/env node
// Answers "which gates does MY change surface feed, and what should I run?"
// by composing the scope deciders the pre-push checks already export. This
// script re-encodes no path lists of its own, so it cannot drift from the
// gates it describes — each decider is the exact one .githooks/pre-push runs.
//
//   npm run gate:for                                  # changed vs origin/main
//   npm run gate:for -- --base=origin/release
//   npm run gate:for -- --detail src-ui/src/App.tsx  # expanded Gallery commands
//   npm run gate:for -- src-ui/src/App.tsx docs/x.md  # hypothetical paths
//
// With explicit paths the surfaces are evaluated as-is, which answers the
// question BEFORE writing anything. The output is a report plus matching
// Veritas guidance. It runs no evidence checks and exits 2 when the edit scope
// or required governance context cannot be read.
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import {
  buildExplainGuidance,
  loadRepoMap,
  loadRepoStandards,
  normalizeRepoPath,
  resolveEvidenceCheckPlan,
  resolveVeritasPaths,
} from '@kontourai/veritas/engine';
import {
  GALLERY_SCREEN_ENTRIES,
  GALLERY_SHELL_ENTRIES,
} from '../tests/gallery-screen-sources.mjs';
import { decideOrchestrationTransferScope } from './check-prepush-orchestration-transfer.mjs';
import { decideSdkBarrelScope } from './check-prepush-sdk-barrel.mjs';
import { decideStaticGateScope } from './check-prepush-static-gates.mjs';
import { conversationBoundaryCommands } from './conversation-boundary-gate.mjs';
import {
  collectDocumentationChanges,
  formatDocumentationImpact,
  readDocumentationImpact,
} from './documentation-impact.mjs';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import {
  formatGalleryCoverage,
  galleryCoverage,
} from './lib/gallery-screen-coverage.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { createUiModuleGraph } from './lib/ui-module-graph.mjs';
import { fixturePolicyCommands } from './test-fixture-policy.mjs';

function resolveBaseSha(base) {
  try {
    return execFileSyncBounded('git', ['rev-parse', base], {
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
  } catch {
    return '';
  }
}

/** Unscoped commands in the hook's normal source-edit push path. */
export const EVERY_PUSH_CHECKS = Object.freeze([
  Object.freeze({
    command: 'node scripts/prepush-main-conflict.mjs',
    note: 'warns (never refuses) when the pushed commit conflicts with origin/main',
  }),
  Object.freeze({
    command: 'npm run lint:check',
    note: 'biome lint/format/imports',
  }),
  Object.freeze({
    command: 'npm run proof:repo-governance',
    note: 'governance proof (~4s)',
  }),
  Object.freeze({
    command: 'node scripts/prepush-pure-merge.mjs',
    note: 'classifies actual pushed refs against remote main (#3101)',
  }),
  Object.freeze({
    command: 'node scripts/check-prepush-push-range.mjs',
    note: 'on the pushed commit: refuses local names, whitespace and raw mkdtemp; warns about new exports no other file names (1-5s)',
  }),
  Object.freeze({
    command: 'node scripts/check-prepush-docs-freshness.mjs',
    note: 'docs:freshness:check; refuses only for a clean checkout of the pushed commit on a branch that records reviews, else warns (~7s)',
  }),
  Object.freeze({
    command: 'node scripts/commit-message-gate.mjs --prepush-stdin',
    note: 'commit subjects in the push range',
  }),
]);

/**
 * CI's exact unused-export verdict. The hook checks only the narrow case (a
 * new export no other file names); this is the full fallow audit CI's
 * statics job runs, 25-50s, against the same base. The gate queues for the
 * host-wide heavy-check slot itself (#5080), so the command needs no wrapper.
 */
export const CODE_HEALTH_VERDICT = Object.freeze({
  command:
    'node scripts/code-health-gate.mjs --base=$(git merge-base origin/main HEAD)',
  note: "CI's full unused-export verdict; the hook checks only new exports no other file names. It waits for the host-wide heavy-check slot",
});

/** The verification ladder, cheapest first; `command` is null off-host. */
export const LANE_LADDER = Object.freeze([
  Object.freeze({
    stage:
      'While editing — compare source with the branch base (the pre-commit hook checks the index)',
    command: 'npm run check:implementation',
    detail: null,
  }),
  Object.freeze({
    stage: 'Tests — derive the focused selection (do not guess)',
    command: 'npm run test:changed -- --base=origin/main --explain',
    detail: null,
  }),
  Object.freeze({
    stage: 'Only to reproduce a specific failure or when explicitly requested',
    command: 'npm run ci:fast',
    detail: null,
  }),
  Object.freeze({
    stage: 'Ordinary PR integration',
    command: null,
    detail:
      'required hosted fast-checks owns readiness and all typecheck lanes; the merge queue checks the combined candidate',
  }),
  Object.freeze({
    stage: 'Promotion completion',
    command: 'npm run full:regression',
    detail: 'hosted Nightly/tag workflow runs',
  }),
  Object.freeze({
    stage: 'Explicit diagnostic escape hatch',
    command: null,
    detail: 'manual PR: CI workflow_dispatch',
  }),
]);

/**
 * The pre-push gates scoped to this change surface, each with its own
 * decider's verdict and reason. A pure consumer of the hook's deciders, so
 * this cannot drift from what the hook actually runs.
 *
 * @returns {{ name: string, runs: boolean, reason: string, command: string }[]}
 */
export function gateScopes({ changedPaths, baseSha }) {
  const statics = decideStaticGateScope({ baseSha, changedPaths });
  const barrel = decideSdkBarrelScope({ baseSha, changedPaths });
  const transfer = decideOrchestrationTransferScope({ baseSha, changedPaths });
  return [
    {
      name: 'orchestration transfer budgets',
      decision: transfer,
      command: 'node scripts/check-prepush-orchestration-transfer.mjs',
    },
    {
      name: 'static gates (UI contracts, content)',
      decision: statics,
      command: 'node scripts/check-prepush-static-gates.mjs',
    },
    {
      name: 'SDK public barrel',
      decision: barrel,
      command: 'node scripts/check-prepush-sdk-barrel.mjs',
    },
  ].map(({ name, decision, command }) => ({
    name,
    runs: decision.run,
    reason: decision.reason,
    command,
  }));
}

// Share parsed modules with Gallery. A shortest static path is a place to
// investigate, not proof that a production chunk loads before paint.
function startupImports(graph, targets) {
  const parents = new Map();
  for (const path of [...GALLERY_SHELL_ENTRIES, ...GALLERY_SCREEN_ENTRIES.home])
    parents.set(path, null);
  // Map iterators visit new keys in insertion order, breadth first.
  for (const path of parents.keys()) {
    for (const next of graph.edges(path).static)
      if (!parents.has(next)) parents.set(next, path);
  }
  return targets
    .filter((target) => parents.has(target))
    .map((target) => {
      const chain = [];
      for (let path = target; path; path = parents.get(path)) chain.push(path);
      return chain.reverse();
    });
}

/** Everything the report says, as data (`npm run gate:for -- --json`). */
export function gatePlan({ changedPaths, baseSha }) {
  const uiSources = changedPaths.filter(
    (path) =>
      /^(?:src-ui|src-shared|packages\/[^/]+\/src)\/.+\.[cm]?tsx?$/.test(
        path,
      ) && !/(?:^|\/)__tests__\/|\.(?:spec|test|d)\.tsx?$/.test(path),
  );
  const moduleGraph = uiSources.length ? createUiModuleGraph() : undefined;
  return {
    changedPaths: [...changedPaths],
    everyPush: EVERY_PUSH_CHECKS,
    scoped: gateScopes({ changedPaths, baseSha }),
    fixtureCommands: fixturePolicyCommands(changedPaths),
    conversationBoundaryCommands: conversationBoundaryCommands(changedPaths),
    gallery: galleryCoverage({ changedPaths, moduleGraph }),
    startupImports: moduleGraph ? startupImports(moduleGraph, uiSources) : [],
    codeHealth: CODE_HEALTH_VERDICT,
    ladder: LANE_LADDER,
  };
}

export function gateReport({ changedPaths, baseSha, detail = false }) {
  const plan = gatePlan({ changedPaths, baseSha });
  const lines = [
    `gate:for — ${plan.changedPaths.length} changed path(s)`,
    '',
    'Normal source-edit push (armed in .githooks/pre-push):',
    ...plan.everyPush.map(
      ({ command, note }) => `  ${command.padEnd(46)} # ${note}`,
    ),
    '',
    'The hook classifies pure merges from actual push refs; only verified clean merges take its lighter path.',
    '',
    'Scoped to this change surface:',
  ];
  for (const { name, runs, reason, command } of plan.scoped) {
    lines.push(`  ${runs ? 'RUNS   ' : 'skipped'} ${name}`);
    lines.push(`          ${reason}`);
    if (runs) lines.push(`          ${command}`);
  }
  if (plan.fixtureCommands.length)
    lines.push(
      '',
      'Fixture and test-effectiveness route:',
      ...plan.fixtureCommands.map((command) => `  ${command}`),
    );
  lines.push(
    '',
    `Code health (not run by the hook):  ${plan.codeHealth.command}`,
    `          ${plan.codeHealth.note}`,
  );
  if (plan.startupImports.length)
    lines.push(
      '',
      'Cold Home first paint — static imports from the shell or Home',
      ...plan.startupImports.map((chain) => `  ${chain.join(' → ')}`),
      'Check new value imports along these paths. Defer optional work until it is needed.',
      'Measure with npm run ui:first-paint -- <base-build> <candidate-build> before arming.',
      'The source graph cannot predict production requests or bytes.',
    );
  if (plan.gallery)
    lines.push('', ...formatGalleryCoverage(plan.gallery, { detail }));
  if (plan.conversationBoundaryCommands.length)
    lines.push(
      '',
      'Conversation boundaries:',
      ...plan.conversationBoundaryCommands.map((command) => `  ${command}`),
    );
  lines.push(
    '',
    ...plan.ladder.map(
      ({ stage, command, detail }) =>
        `${stage}:  ${[detail, command].filter(Boolean).join(' ')}`,
    ),
  );
  return lines.join('\n');
}

function guidanceLinesForRule(rule) {
  const { paths } = rule;
  const lines = [
    `  ${rule.id} (${rule.enforcementLevel}) — ${paths.join(', ')}`,
    `    ${rule.summary}`,
  ];
  if (rule.evidenceCheckIds.length > 0)
    lines.push(`    Evidence checks: ${rule.evidenceCheckIds.join(', ')}`);
  for (const item of rule.mustDo) lines.push(`    Do: ${item}`);
  for (const item of rule.mustNotDo) lines.push(`    Do not: ${item}`);
  return lines;
}

function canonicalizeBoundaryPath(inputPath) {
  const resolvedPath = resolve(inputPath);
  if (existsSync(resolvedPath)) {
    return realpathSync.native
      ? realpathSync.native(resolvedPath)
      : realpathSync(resolvedPath);
  }
  const missingSegments = [];
  let currentPath = resolvedPath;
  while (!existsSync(currentPath)) {
    const parentPath = dirname(currentPath);
    if (parentPath === currentPath) break;
    missingSegments.unshift(basename(currentPath));
    currentPath = parentPath;
  }
  const basePath = existsSync(currentPath)
    ? realpathSync.native
      ? realpathSync.native(currentPath)
      : realpathSync(currentPath)
    : resolve(currentPath);
  return resolve(basePath, ...missingSegments);
}

function assertWithinRepoRoot(candidatePath, allowedDir) {
  const rel = relative(
    canonicalizeBoundaryPath(allowedDir),
    canonicalizeBoundaryPath(candidatePath),
  );
  if (
    rel === '' ||
    (rel !== '..' &&
      !rel.startsWith('../') &&
      !rel.startsWith('..\\') &&
      !isAbsolute(rel))
  ) {
    return;
  }
  throw new Error('Plan paths must stay inside the repository');
}

/**
 * The Veritas rules that govern `changedPaths`, as data: each rule once,
 * with the paths it matched. Uses the frozen `@kontourai/veritas/engine` API
 * directly in-process instead of spawning `npm exec -- veritas plan`.
 * @returns {(ReturnType<typeof import('@kontourai/veritas').buildExplainGuidance>['rules'][number] & { paths: string[] })[]}
 */
export function veritasGuidanceRules(changedPaths, rootDir = process.cwd()) {
  if (changedPaths.length === 0) return [];
  const root = resolve(rootDir);
  const paths = resolveVeritasPaths({ rootDir: root });
  const config = loadRepoMap(paths.repoMapPath, { strict: true });
  const repoStandards = loadRepoStandards(paths.repoStandardsPath, {
    strict: true,
  });
  const files = [
    ...new Set(
      changedPaths.map((filePath) => {
        assertWithinRepoRoot(resolve(root, filePath), root);
        return normalizeRepoPath(filePath, root);
      }),
    ),
  ];
  // `veritas plan` refuses a check route it cannot resolve; so does this.
  resolveEvidenceCheckPlan({ files, config, repoStandards, rootDir: root });
  const guidance = new Map();
  for (const filePath of files) {
    for (const rule of buildExplainGuidance({
      rootDir: root,
      repoMap: config,
      repoStandards,
      filePath,
    }).rules) {
      if (!guidance.has(rule.id)) guidance.set(rule.id, { ...rule, paths: [] });
      guidance.get(rule.id).paths.push(filePath);
    }
  }
  return [...guidance.values()];
}

/** Present the exact Veritas path guidance during Station's required pre-edit route. */
export function veritasGuidanceForPaths(changedPaths, rootDir = process.cwd()) {
  if (changedPaths.length === 0)
    return 'Veritas guidance: no changed paths to brief.';
  const rules = veritasGuidanceRules(changedPaths, rootDir);
  if (rules.length === 0)
    return 'Veritas guidance: no matching rules for these paths.';
  return [
    'Veritas guidance for the intended paths:',
    ...rules.flatMap(guidanceLinesForRule),
  ].join('\n');
}

function writeBriefedReport(
  changedPaths,
  baseSha,
  mergeBase,
  { json, detail },
) {
  try {
    if (json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            ...gatePlan({ changedPaths, baseSha }),
            guidance: veritasGuidanceRules(changedPaths),
          },
          null,
          2,
        )}\n`,
      );
      return;
    }
    const guidance = veritasGuidanceForPaths(changedPaths);
    const documentation = formatDocumentationImpact(
      readDocumentationImpact({ changedPaths, mergeBase }),
    );
    process.stdout.write(
      `${gateReport({ changedPaths, baseSha, detail })}\n\n${guidance}\n\n${documentation}\n`,
    );
  } catch (error) {
    console.error(
      `gate-for: path briefing failed: ${error instanceof Error ? error.message : error}`,
    );
    process.exitCode = 2;
  }
}

export function parseArgs(argv) {
  let base = 'origin/main';
  let json = false;
  let detail = false;
  const explicit = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--base=')) {
      base = arg.slice('--base='.length);
    } else if (arg === '--base') {
      i += 1;
      base = argv[i] ?? '';
    } else if (arg === '--detail') {
      detail = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('-')) {
      // A scoping advisor must never absorb a typo'd flag as a path and then
      // answer "nothing applies" about a surface it never looked at.
      throw new Error(
        `unrecognized flag: ${arg} (supported: --base=<ref>, --detail, --json)`,
      );
    } else {
      explicit.push(arg);
    }
  }
  if (!base) throw new Error('--base requires a ref');
  return { base, explicit, json, detail };
}

export function main(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    console.error(
      `gate-for: ${error instanceof Error ? error.message : error}`,
    );
    process.exit(2);
  }
  const { base, explicit, json } = parsed;
  if (explicit.length > 0) {
    // Explicit-paths mode never consults git: the caller supplied the scope,
    // so the deciders get a truthy sentinel instead of a resolved sha and the
    // verdict depends only on the paths given.
    writeBriefedReport(explicit, 'explicit-paths', undefined, parsed);
    return;
  }
  const baseSha = resolveBaseSha(base);
  let changedPaths;
  let mergeBase;
  try {
    const selection = collectDocumentationChanges(process.cwd(), base);
    changedPaths = selection.paths;
    mergeBase = selection.mergeBase;
  } catch {
    // Fail OPEN like the deciders themselves: an unreadable diff means the
    // scope is unknown, and unknown scope reports every gate as applicable.
    changedPaths = [];
    console.error(
      'gate-for: changed paths are unavailable, so Veritas cannot brief the edit scope.',
    );
    process.stdout.write(
      json
        ? `${JSON.stringify(gatePlan({ changedPaths, baseSha: '' }), null, 2)}\n`
        : `${gateReport({ changedPaths, baseSha: '' })}\n`,
    );
    process.exitCode = 2;
    return;
  }
  writeBriefedReport(changedPaths, baseSha, mergeBase, parsed);
}

if (invokedDirectly(import.meta.url)) {
  main();
}
