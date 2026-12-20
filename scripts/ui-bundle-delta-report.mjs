/**
 * Per-change UI entry-bundle delta, reported and never enforced (#1703).
 *
 * Attributes normalized gzip growth by comparing the candidate's entry bundle
 * with its base. Runs on same-repository PRs in the report-only
 * ui-bundle-delta job. The cold Home probe reuses those builds and writes
 * regression=true for fast-checks to enforce before the authoritative
 * queue comparison (station#6061).
 *
 * Scoping runs before dependency installation. If a measurement fails,
 * the job reports why in a notice.
 *
 * Hosted runs compose the PR with the fetched base. Local runs measure
 * the working tree. Each side builds with its OWN node_modules: `@kontourai/*`
 * workspace packages resolve through node_modules into the tree's
 * `packages/`, so a borrowed node_modules measures a plausible, wrong number
 * (station#2776). Both builds run in observe mode, so an over-budget CSS build
 * still yields a measurement, and both are measured by the same
 * `measureEntryBundle`, so the two numbers share one definition.
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { changedPathsSince, describeMatches } from './lib/change-scope.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { npmInvocation } from './lib/npm-cli.mjs';
import { measureEntryBundle } from './ui-bundle-budget.mjs';

/**
 * Everything the Vite build reads, from `vite.config.ts`: root `src-ui`, the
 * `@shared` alias, and the workspace packages aliased straight to their
 * TypeScript sources. Manifests and patches are inputs too — a dependency
 * bump changes the bundle without touching a single source file.
 */
export const UI_BUILD_INPUT_PREFIXES = Object.freeze([
  'patches/',
  'src-ui/',
  'src-shared/',
  'packages/sdk/src/',
  'packages/connect/src/',
  'packages/basis-pane/src/',
  'packages/board-pane/src/',
  'packages/contracts/src/',
]);

const UI_BUILD_INPUT_FILES = Object.freeze([
  'vite.config.ts',
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'scripts/ui-bundle-budget.mjs',
  'scripts/ui-bundle-budget.json',
]);

/** Does one repo-relative path feed the UI build? */
export function isUiBuildInput(path) {
  const normalized = String(path).replaceAll('\\', '/');
  if (
    !normalized ||
    /(?:^|\/)(?:__tests__\/|AGENTS\.md$|CLAUDE\.md$)|\.(?:test|spec)\.tsx?$/.test(
      normalized,
    )
  )
    return false;
  if (UI_BUILD_INPUT_FILES.includes(normalized)) return true;
  // Trailing slashes are load-bearing: `src-ui/` must not match `src-uix/`.
  return UI_BUILD_INPUT_PREFIXES.some((prefix) =>
    normalized.startsWith(prefix),
  );
}

const numberFormat = new Intl.NumberFormat('en-US');

/** `1234` → `+1,234`, `-12` → `-12`, `0` → `+0`. */
export function formatSignedBytes(delta) {
  const sign = delta < 0 ? '-' : '+';
  return `${sign}${numberFormat.format(Math.abs(delta))}`;
}

function describeField(label, baseBytes, candidateBytes) {
  return `${label} ${formatSignedBytes(candidateBytes - baseBytes)} B (${numberFormat.format(baseBytes)} → ${numberFormat.format(candidateBytes)})`;
}

export function formatDeltaLine({
  base,
  candidate,
  baseSha,
  composed = false,
}) {
  return (
    `UI entry bundle: ${describeField('JS', base.entryJsGzipBytes, candidate.entryJsGzipBytes)}, ` +
    `${describeField('CSS', base.entryCssGzipBytes, candidate.entryCssGzipBytes)} ` +
    `gzip vs ${composed ? 'PR base' : 'merge-base'} ${baseSha.slice(0, 12)}`
  );
}

export function formatUnmeasuredLine(reason) {
  return `UI entry bundle delta could not be measured: ${reason}`;
}

export function formatSkippedLine(reason) {
  return `UI entry bundle delta not measured: ${reason}`;
}

/** Workflow-command data escaping, so a reason cannot end the annotation. */
function escapeCommandData(text) {
  return text
    .replaceAll('%', '%25')
    .replaceAll('\r', '%0D')
    .replaceAll('\n', '%0A');
}

export function noticeAnnotation(line) {
  return `::notice title=UI entry bundle::${escapeCommandData(line)}`;
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Decide and measure. Every dependency is injectable so the outcome shapes
 * are testable without a build; the real ones live in `defaultDeps`.
 * Returns `{ kind: 'delta' | 'skipped' | 'unmeasured', line }` and never
 * throws.
 */
export function runDeltaReport(deps) {
  let baseSha;
  try {
    baseSha = deps.mergeBase(deps.baseRef);
  } catch (error) {
    return {
      kind: 'unmeasured',
      line: formatUnmeasuredLine(
        `no merge base between ${deps.baseRef} and HEAD (${errorMessage(error)})`,
      ),
    };
  }

  let matched;
  try {
    matched = deps.changedPaths(baseSha).filter(isUiBuildInput);
  } catch (error) {
    return {
      kind: 'unmeasured',
      line: formatUnmeasuredLine(
        `could not list the paths this change touches (${errorMessage(error)})`,
      ),
    };
  }
  if (matched.length === 0) {
    return {
      kind: 'skipped',
      line: formatSkippedLine(
        `this change touches no UI build input since merge-base ${baseSha.slice(0, 12)}`,
      ),
    };
  }

  if (deps.comparisonBase) {
    try {
      const target = deps.comparisonBase();
      return withComposedCandidate(target, baseSha, (root) =>
        measurePair(deps, matched, target, root),
      );
    } catch (error) {
      return {
        kind: 'unmeasured',
        line: formatUnmeasuredLine(
          `could not compose the PR with its base (${errorMessage(error)})`,
        ),
      };
    }
  }
  return measurePair(deps, matched, baseSha);
}

/** @param {string} [root] */
function measurePair(deps, matched, baseSha, root) {
  const composed = root !== undefined;
  let candidate;
  try {
    candidate = deps.measureCandidate(root);
  } catch (error) {
    return {
      kind: 'unmeasured',
      line: formatUnmeasuredLine(
        `the candidate could not be built and measured (${errorMessage(error)})`,
      ),
    };
  }

  let base;
  try {
    base = composed
      ? deps.measureBase(baseSha, root)
      : deps.measureBase(baseSha);
  } catch (error) {
    return {
      kind: 'unmeasured',
      line: formatUnmeasuredLine(
        `${composed ? 'PR base' : 'merge-base'} ${baseSha.slice(0, 12)} could not be built and measured (${errorMessage(error)})`,
      ),
    };
  }

  return {
    kind: 'delta',
    line: `${formatDeltaLine({ base, candidate, baseSha, composed })}; inputs: ${describeMatches(matched)}`,
  };
}

function git(args, options = {}) {
  return execFileSyncBounded('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    ...options,
  }).trim();
}

/**
 * Bounds a hang, not the measured cost (hosted runners: ~48s install, ~19s
 * build per side). Two installs, two builds, Chromium and the probe have
 * 24 minutes combined, leaving six for setup and cleanup in the PR job.
 */
const STEP_TIMEOUT_MS = 4 * 60 * 1000;

function runNpm(args, cwd, env) {
  const npm = npmInvocation(args);
  const result = spawnSync(npm.command, npm.args, {
    cwd,
    env,
    stdio: 'inherit',
    timeout: STEP_TIMEOUT_MS,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `\`npm ${args.join(' ')}\` exited ${result.status ?? result.signal}`,
    );
}

/**
 * Built into a `dist-ui-` directory (gitignored) rather than `dist-ui/`, so a
 * local run never replaces the build a dev server or desktop app is serving.
 */
const DELTA_BUILD_DIR = 'dist-ui-delta';

/**
 * Observe mode: an over-ceiling tree must still yield a measurement.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {NodeJS.ProcessEnv}
 */
export function deltaBuildEnv(env = process.env) {
  return {
    ...env,
    STATION_UI_BUNDLE_BUDGET: 'observe',
    STATION_BUILD_UI_DIR: DELTA_BUILD_DIR,
  };
}

function installBuildAndMeasure(root) {
  const env = deltaBuildEnv();
  runNpm(['run', 'dependencies:ci'], root, env);
  runNpm(['run', '--silent', 'build:ui'], root, env);
  return measureEntryBundle(join(root, DELTA_BUILD_DIR));
}

// Full-history checkout can be much newer than the queued PR event. Use
// that tip only on a fast-forward of the event base, never an unrelated ref.
function comparisonBase(ref, env) {
  const pinned = git(['rev-parse', '--verify', `${ref}^{commit}`]);
  if (env.GITHUB_BASE_REF !== 'main') return pinned;
  try {
    const tip = git([
      'rev-parse',
      '--verify',
      'refs/remotes/origin/main^{commit}',
    ]);
    return git(['merge-base', pinned, tip]) === pinned ? tip : pinned;
  } catch {
    // Missing remote ref or unrelated history. The event base is pinned.
    return pinned;
  }
}

function withComposedCandidate(target, fork, measure) {
  if (target === fork) return measure(process.cwd());
  // Resolve conflicts before either install. Build a disposable checkout
  // without moving HEAD or writing the user's index, even on failure.
  const tree = git(['merge-tree', '--write-tree', target, 'HEAD']);
  const root = join(
    process.env.RUNNER_TEMP || tmpdir(),
    `station-ui-pr-${randomUUID()}`,
  );
  git(['worktree', 'add', '--detach', '--no-checkout', root, 'HEAD']);
  try {
    git(['-C', root, 'read-tree', '--reset', '-u', tree]);
    return measure(root);
  } finally {
    git(['worktree', 'remove', '--force', root]);
  }
}

function measureComparisonBase(baseSha, candidateRoot = process.cwd()) {
  const root = join(
    process.env.RUNNER_TEMP || tmpdir(),
    `station-ui-bundle-base-${baseSha.slice(0, 12)}`,
  );
  // A previous run can leave this exact path registered. Remove only that
  // registration: a repo-wide `git worktree prune` would also drop every
  // sibling registration in a developer's repository.
  try {
    git(['worktree', 'remove', '--force', root]);
  } catch {
    // Not a registered working tree: nothing of ours to clean up.
  }
  rmSync(root, { recursive: true, force: true });
  // --force covers the one case remove cannot: this path still registered
  // after its directory was deleted by hand.
  git(['worktree', 'add', '--force', '--detach', root, baseSha]);
  try {
    const measurement = installBuildAndMeasure(root);
    // Both independently installed production builds exist only here. Keep
    // the exact queue check authoritative, including its approval handling.
    if (process.env.GITHUB_EVENT_NAME === 'pull_request_target') {
      try {
        runNpm(['run', 'install:playwright:ci'], candidateRoot, process.env);
        runNpm(
          [
            'run',
            'ui:first-paint',
            '--',
            join(root, DELTA_BUILD_DIR),
            join(candidateRoot, DELTA_BUILD_DIR),
          ],
          candidateRoot,
          process.env,
        );
      } catch (error) {
        console.log(
          '::warning title=Cold Home preflight::Confirmed growth blocks admission without owner approval. Check the probe log for a regression or measurement error. ' +
            escapeCommandData(errorMessage(error)),
        );
      }
    }
    return measurement;
  } finally {
    try {
      git(['worktree', 'remove', '--force', root]);
    } catch {
      // Best effort: a leftover worktree on an ephemeral runner is harmless,
      // and this cleanup must not replace the measurement's own outcome.
    }
  }
}

export function defaultDeps(env = process.env) {
  const baseRef = env.STATION_UI_BUNDLE_DELTA_BASE || 'origin/main';
  return {
    baseRef,
    comparisonBase:
      env.GITHUB_EVENT_NAME === 'pull_request_target'
        ? () => comparisonBase(baseRef, env)
        : undefined,
    mergeBase: (ref) => git(['merge-base', ref, 'HEAD']),
    changedPaths: (baseSha) => changedPathsSince(baseSha),
    measureCandidate: (root = process.cwd()) => installBuildAndMeasure(root),
    measureBase: measureComparisonBase,
  };
}

function report(outcome, env = process.env) {
  console.log(noticeAnnotation(outcome.line));
  if (!env.GITHUB_STEP_SUMMARY) return;
  try {
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      `### UI entry bundle delta\n\n${outcome.line}\n`,
    );
  } catch (error) {
    console.log(
      noticeAnnotation(
        `UI entry bundle delta could not be written to the step summary: ${errorMessage(error)}`,
      ),
    );
  }
}

if (invokedDirectly(import.meta.url)) {
  let outcome;
  try {
    outcome = runDeltaReport(defaultDeps());
  } catch (error) {
    outcome = {
      kind: 'unmeasured',
      line: formatUnmeasuredLine(errorMessage(error)),
    };
  }
  report(outcome);
  // Reporting only: once started, this step does not fail.
  process.exitCode = 0;
}
