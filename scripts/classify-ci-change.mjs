#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SHA = /^[0-9a-f]{40}$/;
const ZERO_SHA = '0'.repeat(40);

/**
 * The audited scopes, and the directory each one's dependency inputs live in.
 * Order is the scan order; `ALL_DEPENDENCY_SCOPES` is what an input we cannot
 * attribute falls back to.
 */
/**
 * Directory prefixes MUST end in `/` (the repository root is the empty
 * string). `scopesForDependencyInput` compares them against a path's
 * slash-terminated directory, so a prefix written without the trailing slash
 * would still audit correctly but would never attribute anything -- every
 * input under it would fall through to widening. That fails open rather than
 * leaving a hole, which is why it would otherwise go unnoticed.
 */
export const DEPENDENCY_SCOPE_ROOTS = Object.freeze({
  root: '',
  sdk: 'packages/sdk/',
  shared: 'packages/shared/',
});
export const ALL_DEPENDENCY_SCOPES = Object.freeze(
  Object.keys(DEPENDENCY_SCOPE_ROOTS),
);

const DEPENDENCY_FILES = new Set([
  '.npmrc',
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'npm-shrinkwrap.json',
]);

/**
 * iOS has two answers, because the macOS build (build-ios.yml, ~25 minutes on
 * a 5-slot pool) is the long pole of every merge-queue candidate.
 *
 * NATIVE (`--scope ios`, pull_request_target and merge_group) builds before
 * landing. It is the inputs whose break is specific to the native app:
 * - this workflow, its classifier, and the runtime smoke with its fixtures;
 * - src-desktop/ (the Tauri crate, iOS project and configs), the Cargo
 *   manifests/lockfiles/toolchain files and `.cargo/` config anywhere, and
 *   patches/ (npm patches and the keyring crate's path dependency);
 * - the dependency/toolchain manifests that pin the Tauri CLI and plugins
 *   (package.json, pnpm-lock.yaml, pnpm-workspace.yaml, .npmrc, .nvmrc);
 * - of what the job executes, vite.config.ts (its `--mode native` branch)
 *   and every file whose name says it is for iOS or the native client
 *   (`ios`, `native`): the manifest writers, launch-screen stager and
 *   channel-icon verifier;
 * - the slice of src-ui that IS the native shell: src-ui/src/platform/ (the
 *   Tauri bridges, native relay, `pluginBundleCapability.js` that lib.rs
 *   `include_str!`s), src-ui/public/ (lib.rs `include_bytes!`s the channel
 *   favicons; startup-theme.js runs before the bundle), and the boot path
 *   every WKWebView launch runs first: index.html, main.tsx, boot.ts,
 *   build-info.ts and the src-ui tsconfig.
 *
 * POST-MERGE (`--scope ios-post-merge`, a main push) builds everything else
 * that can reach the app or change how it is built:
 * - every source root the UI bundle can import: src-ui/, src-shared/, and
 *   each workspace package it imports, directly or through another one;
 * - the generic tooling the job executes (dependency install, bundle budget,
 *   vite plugins, shared script libraries). Every Linux lane runs these on
 *   each PR, so a break shows there first; what only iOS adds is the native
 *   flag they are called with. Two native-path consequences, named so they
 *   are not mistaken for pre-landing coverage: `scripts/vite-ui-assets.ts`
 *   (its `precompress: false` native branch) and
 *   `scripts/lib/desktop-build-manifest.mjs` (which the native manifest
 *   writers import) build only after landing.
 * classify-ci-change.test.ts derives both lists from the job's run steps
 * (through npm scripts and the static import graph) and from the UI's
 * imports, so a newly reached file fails the test until it is classified.
 * Too broad here only costs a coalesced build on main; too narrow is a break
 * no iOS build ever sees.
 *
 * Product code every Linux lane already builds, typechecks and drives in
 * Chromium breaks iOS rarely ("the same bundle still leaves startup in
 * WKWebView"), and lands no worse than a red main. That is a real trade: a
 * WKWebView-only regression in, say, the pairing screens the smoke drives is
 * caught on main (tracked by main-health.yml) instead of on the PR, and until
 * it is fixed it also fails the next native candidate's merge-group build.
 */
const IOS_NATIVE_FILES = new Set([
  '.github/workflows/build-ios.yml',
  'scripts/classify-ci-change.mjs',
  'scripts/ios-simulator-runtime-smoke.mjs',
  'scripts/__tests__/ios-simulator-runtime-smoke.test.ts',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  '.npmrc',
  '.nvmrc',
  'vite.config.ts',
  'scripts/ios-client-assets.mjs',
  'scripts/write-native-client-build-manifest.mjs',
  'scripts/write-ios-build-manifest.mjs',
  'scripts/lib/ios-launch-screen.mjs',
  'scripts/ios-channel-icons.mjs',
  'src-ui/index.html',
  'src-ui/src/main.tsx',
  'src-ui/src/boot.ts',
  'src-ui/src/build-info.ts',
  'src-ui/tsconfig.json',
]);
const IOS_NATIVE_PREFIXES = Object.freeze([
  'src-desktop/',
  'tests/ios-runtime-smoke/',
  'patches/',
  'src-ui/src/platform/',
  'src-ui/public/',
]);
/** Source roots the UI bundle can import (see above). */
const IOS_POST_MERGE_PREFIXES = Object.freeze([
  'src-ui/',
  'src-shared/',
  'packages/basis-pane/',
  'packages/board-pane/',
  'packages/connect/',
  'packages/contracts/',
  'packages/sdk/',
  'packages/shared/',
]);
/** Generic tooling the iOS job executes (see above). */
const IOS_POST_MERGE_FILES = new Set([
  'packages/cli/src/commands/ui-proxy-prefixes.ts',
  'scripts/dependency-lifecycle.mjs',
  'scripts/lib/bounded-capture.mjs',
  'scripts/lib/dependency-install-retirement.mjs',
  'scripts/lib/dependency-lifecycle-policy.mjs',
  'scripts/lib/desktop-build-manifest.mjs',
  'scripts/lib/git-environment.mjs',
  'scripts/lib/live-service-verification.mjs',
  'scripts/lib/liveness-scale.mjs',
  'scripts/lib/module-entry.mjs',
  'scripts/lib/npm-cli.mjs',
  'scripts/lib/owned-process.mjs',
  'scripts/lib/package-dist-freshness.mjs',
  'scripts/lib/pnpm-lockfile.mjs',
  'scripts/lib/posix-path.mjs',
  'scripts/lib/windows-owned-guard-build.mjs',
  'scripts/lib/workspace-dependency-satisfaction.mjs',
  'scripts/ui-bundle-budget.mjs',
  'scripts/ui-bundle-budget.json',
  'scripts/vite-import-retry.ts',
  'scripts/vite-start-packs.ts',
  'scripts/vite-station-parts.mjs',
  'scripts/vite-managed-host.ts',
  'scripts/vite-offline-shell.ts',
  'scripts/vite-third-party-licenses.ts',
  'scripts/vite-ui-assets.ts',
  'scripts/workspace-dependency-provenance.mjs',
  'scripts/write-dist-stamp.mjs',
]);

/**
 * What `cargo test --manifest-path src-desktop/Cargo.toml --no-run` reads on
 * the Windows PR floor, so a change outside this set cannot alter its verdict.
 * Beyond the crate itself: build.rs reads the root package.json's
 * engines.node, lib.rs `include_str!`s a CLI source file, the plugin bundle
 * protocol `include_str!`s the shell's capability installer, the macOS startup
 * cover `include_bytes!`s each channel's mark from src-ui/public, the data folder
 * notice and the update folder `include_str!` two shared files, the Android keyring
 * patch is a path dependency cargo must resolve on every target, and
 * tauri.windows.conf.json bundles schemas/ as a resource tauri-build checks.
 * Any Cargo manifest, lockfile, toolchain file or `.cargo/` config anywhere
 * counts too, so a new crate or toolchain pin is compiled rather than
 * silently skipped. Grow this list when the crate grows a new outside input
 * (an `include_*!`, a `path =` dependency, a build.rs read, a resource).
 */
const DESKTOP_RUST_FILES = new Set([
  '.github/workflows/windows-pr-verification.yml',
  'scripts/classify-ci-change.mjs',
  'package.json',
  'packages/cli/src/commands/profile-store.ts',
  'src-ui/src/platform/native/htmlReplyCapability.js',
  'src-ui/src/platform/native/pluginBundleCapability.js',
  'src-ui/public/favicon.png',
  'src-ui/public/favicon-dev.png',
  'src-ui/public/favicon-nightly.png',
  'scripts/prepare-desktop-rust-resources.mjs',
  'scripts/lib/desktop-node-runtime.mjs',
  'scripts/lib/portable-server-archive.mjs',
  'config/portable-server-node-runtime.json',
  // The case table unsettled_update.rs shares with the shared check.
  'packages/shared/src/__tests__/fixtures/station-home-update-hold-cases.json',
  // The lines the notice about the data folder listens for, and the program
  // that makes an update's working folder.
  'packages/shared/src/data-folder-wait.ts',
  'packages/shared/src/installer/private-folder.ps1',
]);
const DESKTOP_RUST_PREFIXES = Object.freeze([
  'src-desktop/',
  'patches/android-native-keyring-store/',
  'schemas/',
]);
const DESKTOP_RUST_BASENAMES = new Set([
  'Cargo.toml',
  'Cargo.lock',
  'rust-toolchain',
  'rust-toolchain.toml',
]);

function isCargoManifestOrConfig(changedPath) {
  if (changedPath.startsWith('.cargo/') || changedPath.includes('/.cargo/'))
    return true;
  const base = changedPath.slice(changedPath.lastIndexOf('/') + 1);
  return DESKTOP_RUST_BASENAMES.has(base);
}

function isDesktopRustInput(changedPath) {
  if (DESKTOP_RUST_FILES.has(changedPath)) return true;
  if (DESKTOP_RUST_PREFIXES.some((prefix) => changedPath.startsWith(prefix)))
    return true;
  return isCargoManifestOrConfig(changedPath);
}

/**
 * What the PR gallery check (gallery-pr-check.yml) photographs is the whole
 * product: `test:e2e:screenshot` builds the server and UI through
 * `./station start` and boots them against a temp home. So its input set is
 * NOT a list of UI directories — a server default, a contract, a bundled
 * example or a dependency bump can move pixels as surely as a component. This
 * scope is therefore an EXCLUSION list: a change is gallery-relevant unless
 * every changed path is one the capture provably never reads. Anything
 * unlisted — a new top-level directory included — runs the capture.
 *
 * Excluded, each for a stated reason:
 * - docs/, .changeset/ and root-level Markdown: prose, never built or served.
 * - AGENTS.md / CLAUDE.md anywhere: agent instructions, never imported.
 * - repository-local agent/hook/governance config (.agents/, .codex/,
 *   .githooks/, .veritas/, fallow-baselines/).
 * - .github/ except the two gallery workflows: other workflows do not run in
 *   the capture. (Under pull_request_target a candidate's own copy of this
 *   workflow never executes anyway; it stays relevant so the answer is
 *   honest.)
 * - src-desktop/ except `tauri.conf.json`: the capture drives the web build,
 *   and `vite.config.ts` is the one place that build reads the desktop tree
 *   (it imports tauri.conf.json). classify-ci-change.test.ts derives that
 *   exception from vite.config.ts rather than trusting this comment.
 * - test-only sources (`__tests__/` directories, `*.test.*` files) and every
 *   Playwright spec other than tests/screenshots.spec.ts: no build imports a
 *   test file, and the capture runs only that one spec.
 */
const GALLERY_WORKFLOWS = new Set([
  '.github/workflows/gallery-pr-check.yml',
  '.github/workflows/nightly-gallery.yml',
]);
const GALLERY_IRRELEVANT_PREFIXES = Object.freeze([
  'docs/',
  '.changeset/',
  '.agents/',
  '.codex/',
  '.githooks/',
  '.veritas/',
  'fallow-baselines/',
]);
// CI controllers and policy checks have no runtime or capture callers.
// Keep this exact: the selector, classifier and Gallery tooling are inputs.
const GALLERY_CI_ONLY = new Set([
  'scripts/actionlint-gate.mjs',
  'scripts/ci-workflow-governance.mjs',
  'scripts/lib/ci-runners.mjs',
  'scripts/pr-ci-supersession.mjs',
  'scripts/pr-heavy-checks-decision.mjs',
  'scripts/source-verification-policy.mjs',
  'scripts/verification-policy-gate.mjs',
]);
const GALLERY_DESKTOP_INPUTS = new Set(['src-desktop/tauri.conf.json']);
const GALLERY_CAPTURE_SPEC = 'tests/screenshots.spec.ts';
const TEST_ONLY_SOURCE =
  /(?:^|\/)__tests__\/|\.test\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;

function isGalleryInput(changedPath) {
  if (GALLERY_WORKFLOWS.has(changedPath)) return true;
  if (GALLERY_CI_ONLY.has(changedPath)) return false;
  if (changedPath.startsWith('.github/')) return false;
  if (
    GALLERY_IRRELEVANT_PREFIXES.some((prefix) => changedPath.startsWith(prefix))
  )
    return false;
  if (!changedPath.includes('/') && changedPath.endsWith('.md')) return false;
  const base = changedPath.slice(changedPath.lastIndexOf('/') + 1);
  if (base === 'AGENTS.md' || base === 'CLAUDE.md') return false;
  if (changedPath.startsWith('src-desktop/'))
    return GALLERY_DESKTOP_INPUTS.has(changedPath);
  if (TEST_ONLY_SOURCE.test(changedPath)) return false;
  if (
    changedPath.startsWith('tests/') &&
    changedPath.endsWith('.spec.ts') &&
    changedPath !== GALLERY_CAPTURE_SPEC
  )
    return false;
  return true;
}

function isDependencyInput(changedPath) {
  if (changedPath.startsWith('patches/')) return true;
  if (changedPath === 'scripts/dependency-advisory-exceptions.json')
    return true;
  const base = changedPath.slice(changedPath.lastIndexOf('/') + 1);
  return DEPENDENCY_FILES.has(base);
}

/**
 * Which audited scopes a changed dependency input belongs to.
 *
 * `null` means "cannot attribute this one", and the caller must widen to every
 * scope. That is the case for a nested `.npmrc` (registry configuration can
 * change resolution anywhere beneath it), for the exceptions file (it changes
 * how every scope's findings are evaluated), and for any dependency input in a
 * package that is not itself audited -- a workspace whose lockfile feeds one
 * must not silently go unscanned because this mapping had not heard of it.
 *
 * Note what this does NOT protect on its own: widening widens to the scopes
 * named HERE, so a scope the audit runs but this map has never heard of would
 * be filtered out of every selection, including the fail-closed ones. That is
 * why `DEPENDENCY_SCOPE_ROOTS` is exported and the audit derives its scope
 * list from it rather than keeping a second copy.
 */
function scopesForDependencyInput(changedPath) {
  if (changedPath === 'scripts/dependency-advisory-exceptions.json')
    return null;
  const base = changedPath.slice(changedPath.lastIndexOf('/') + 1);
  if (
    changedPath.startsWith('patches/') ||
    base === '.npmrc' ||
    base === 'pnpm-lock.yaml' ||
    base === 'pnpm-workspace.yaml'
  )
    return null;
  const directory = changedPath.slice(0, changedPath.lastIndexOf('/') + 1);
  for (const [scope, root] of Object.entries(DEPENDENCY_SCOPE_ROOTS)) {
    if (directory === root) return [scope];
  }
  return null;
}

export function classifyChangedPaths(paths) {
  const normalized = [...new Set(paths.filter(Boolean))];
  const nonDocs = normalized.filter((path) => !path.startsWith('docs/'));
  const dependencyInputs = normalized.filter(isDependencyInput);
  const dependencies = dependencyInputs.length > 0;

  // Scan the scopes whose inputs actually changed, which is what the
  // scheduled `dependency-advisory` workflow already documents this scan as
  // doing. Anything unattributable widens to every scope.
  //
  // Be honest about what this gives up. Scanning all three meant a PR that
  // touched ANY dependency input incidentally re-audited the other two, so an
  // advisory disclosed hours earlier against an untouched scope could be
  // caught by an unrelated PR. That opportunistic catch is what narrowing
  // trades away, and the scheduled scan (four slots a day) is what replaces it -- a bounded delay,
  // not an equivalence.
  const selected = new Set();
  for (const changedPath of dependencyInputs) {
    const scopes = scopesForDependencyInput(changedPath);
    if (scopes === null) {
      for (const scope of ALL_DEPENDENCY_SCOPES) selected.add(scope);
      break;
    }
    for (const scope of scopes) selected.add(scope);
  }
  const dependencyScopes = ALL_DEPENDENCY_SCOPES.filter((scope) =>
    selected.has(scope),
  );

  return {
    heavy: nonDocs.length > 0,
    container: nonDocs.length > 0,
    dependencies,
    dependencyScopes,
    classification:
      normalized.length === 0
        ? 'no-changes'
        : nonDocs.length === 0
          ? 'docs-only'
          : 'runtime-or-workflow',
    changedFiles: normalized.length,
  };
}

export function changedPathsForGitRange({
  before,
  after,
  mode = 'direct',
  cwd = process.cwd(),
  gitCommand = execFileSync,
}) {
  if (!SHA.test(before) || !SHA.test(after) || before === ZERO_SHA)
    throw new Error(
      'before and after must be existing full lowercase Git SHAs',
    );
  if (!['candidate', 'direct'].includes(mode))
    throw new Error('Git change range mode must be candidate or direct');
  const start =
    mode === 'candidate'
      ? gitCommand('git', ['merge-base', '--', before, after], {
          cwd,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        }).trim()
      : before;
  if (!SHA.test(start)) throw new Error('Git change range has no merge base');
  const output = gitCommand(
    'git',
    ['diff', '--no-renames', '--name-only', '-z', `${start}..${after}`, '--'],
    {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      // GitHub's Compare API and native path filters expose at most 300 files.
      // The full checkout is authoritative; an unexpectedly huge diff fails
      // closed at this explicit memory bound instead of silently truncating.
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    },
  );
  return [...new Set(output.split('\0').filter(Boolean))].sort();
}

/**
 * Test-only sources the iOS app's build never compiles, so a change confined
 * to them cannot alter the simulator build or the runtime the XCUITest drives.
 * The two roots are exempt for different reasons, and each is only as wide as
 * its reason:
 *
 * - src-ui/ and src-shared/ reach the app through `vite build`, which follows
 *   imports from the entry, and no non-test module imports a test file. So
 *   `__tests__/` directories and `*.test`/`*.spec` TypeScript names anywhere
 *   under them.
 * - packages/ reaches it through `build:native-client`'s `build:sdk` and
 *   `build:connect`, which run `tsc` over every file under `src/` minus each
 *   tsconfig's `exclude`. Those exclude only the top-level `src/__tests__`,
 *   so a co-located `src/foo.test.ts` or a nested `src/x/__tests__/` IS
 *   compiled (and fails without Vitest globals). Only a package's top-level
 *   `src/__tests__/` is exempt.
 *
 * Never src-desktop/, the smoke's own tests/ios-runtime-smoke/, or the listed
 * smoke test. Test helpers named anything else still count.
 */
const SRC_UI_TEST_ONLY_SOURCE =
  /^src-(?:ui|shared)\/(?:.*\/)?(?:__tests__\/|[^/]+\.(test|spec)\.m?tsx?$)/;
const PACKAGE_EXCLUDED_TESTS = /^packages\/[^/]+\/src\/__tests__\//;

function isIosTestOnlyPath(path) {
  return (
    SRC_UI_TEST_ONLY_SOURCE.test(path) || PACKAGE_EXCLUDED_TESTS.test(path)
  );
}

function isIosNativeInput(path) {
  if (IOS_NATIVE_FILES.has(path) || isCargoManifestOrConfig(path)) return true;
  return (
    IOS_NATIVE_PREFIXES.some((prefix) => path.startsWith(prefix)) &&
    !isIosTestOnlyPath(path)
  );
}

function isIosBroadInput(path) {
  if (isIosNativeInput(path) || IOS_POST_MERGE_FILES.has(path)) return true;
  return (
    IOS_POST_MERGE_PREFIXES.some((prefix) => path.startsWith(prefix)) &&
    !isIosTestOnlyPath(path)
  );
}

/** Pre-landing: does this change need the macOS build before it lands? */
export function classifyIosChangedPaths(paths) {
  const normalized = [...new Set(paths.filter(Boolean))];
  return {
    relevant: normalized.some(isIosNativeInput),
    classification: 'classified',
    changedFiles: normalized.length,
  };
}

/**
 * Post-landing, over one main push's `before..after`: build only what the
 * merge queue deliberately did not. The queue fast-forwards main to the
 * candidate it tested, and that candidate's range is this push's range, so
 * when any native input changed the merge group already built this exact
 * tree. Only a range with a broad input and no native one is left unbuilt.
 */
export function classifyIosPostMergeChangedPaths(paths) {
  const normalized = [...new Set(paths.filter(Boolean))];
  return {
    relevant:
      normalized.some(isIosBroadInput) && !normalized.some(isIosNativeInput),
    classification: 'classified',
    changedFiles: normalized.length,
  };
}

export function classifyDesktopRustChangedPaths(paths) {
  const normalized = [...new Set(paths.filter(Boolean))];
  return {
    relevant: normalized.some(isDesktopRustInput),
    classification: 'classified',
    changedFiles: normalized.length,
  };
}

export function classifyGalleryChangedPaths(paths) {
  const normalized = [...new Set(paths.filter(Boolean))];
  return {
    relevant: normalized.some(isGalleryInput),
    classification: 'classified',
    changedFiles: normalized.length,
  };
}

function classifyScopedGitRange(classifyPaths, options) {
  try {
    return classifyPaths(changedPathsForGitRange(options));
  } catch (error) {
    return {
      relevant: true,
      classification: 'classifier-error-fail-closed',
      changedFiles: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function classifyIosGitRange(options) {
  return classifyScopedGitRange(classifyIosChangedPaths, options);
}

export function classifyIosPostMergeGitRange(options) {
  return classifyScopedGitRange(classifyIosPostMergeChangedPaths, options);
}

export function classifyDesktopRustGitRange(options) {
  return classifyScopedGitRange(classifyDesktopRustChangedPaths, options);
}

export function classifyGalleryGitRange(options) {
  return classifyScopedGitRange(classifyGalleryChangedPaths, options);
}

// Only the duplicate PR run may be deferred. Unknown files, an empty
// range, and any mixture with a runtime input retain the full check.
function earlyFeedback(paths, windows) {
  return {
    relevant:
      !paths.length ||
      paths.some((path) => {
        if (isDesktopRustInput(path)) return true;
        if (path.startsWith('docs/') || path.startsWith('.changeset/'))
          return false;
        if (windows)
          return !/^src-ui\/src\/(?:components|views|__tests__)\/.+\.(?:tsx?|css)$/.test(
            path,
          );
        return !SRC_UI_TEST_ONLY_SOURCE.test(path);
      }),
    classification: 'classified',
    changedFiles: paths.length,
  };
}

/** `--scope` values that answer a single relevant=true|false question. */
const RELEVANCE_SCOPES = Object.freeze({
  'windows-pr': {
    label: 'Windows PR',
    classify: (options) =>
      classifyScopedGitRange((paths) => earlyFeedback(paths, true), options),
  },
  'browser-pr': {
    label: 'browser PR',
    classify: (options) =>
      classifyScopedGitRange((paths) => earlyFeedback(paths, false), options),
  },
  ios: { label: 'iOS', classify: classifyIosGitRange },
  'ios-post-merge': {
    label: 'iOS post-merge',
    classify: classifyIosPostMergeGitRange,
  },
  'desktop-rust': {
    label: 'desktop Rust',
    classify: classifyDesktopRustGitRange,
  },
  gallery: { label: 'gallery', classify: classifyGalleryGitRange },
});

export function classifyGitRange({ before, after, cwd = process.cwd() }) {
  if (!SHA.test(before) || !SHA.test(after))
    throw new Error('before and after must be full lowercase Git SHAs');
  if (before === ZERO_SHA)
    return {
      heavy: true,
      container: true,
      dependencies: true,
      dependencyScopes: [...ALL_DEPENDENCY_SCOPES],
      classification: 'missing-before-fail-closed',
      changedFiles: null,
    };
  return classifyChangedPaths(
    changedPathsForGitRange({ before, after, mode: 'direct', cwd }),
  );
}

function argumentValue(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

export function renderGithubOutputs(result) {
  return [
    `heavy=${result.heavy}`,
    `container=${result.container}`,
    `dependencies=${result.dependencies}`,
    `classification=${result.classification}`,
    `changed-files=${result.changedFiles ?? 'unknown'}`,
  ].join('\n');
}

function main(args) {
  const scope = argumentValue(args, '--scope');
  if (scope !== undefined) {
    // An unknown scope must not fall through to the default classifier: its
    // heavy=/container= lines would be read as some other scope's answer.
    // Refusing leaves the caller's malformed-output path to fail closed.
    const relevance = Object.hasOwn(RELEVANCE_SCOPES, scope)
      ? RELEVANCE_SCOPES[scope]
      : undefined;
    if (!relevance) {
      console.error(`Unknown CI classification scope: ${scope}`);
      process.exitCode = 2;
      return;
    }
    const result = relevance.classify({
      before: argumentValue(args, '--before') ?? '',
      after: argumentValue(args, '--after') ?? '',
      mode: argumentValue(args, '--mode') ?? '',
    });
    if (result.error)
      console.error(`${relevance.label} CI classification: ${result.error}`);
    console.log(`relevant=${result.relevant}`);
    return;
  }
  let result;
  try {
    result = classifyGitRange({
      before: argumentValue(args, '--before') ?? ZERO_SHA,
      after: argumentValue(args, '--after') ?? '',
    });
  } catch (error) {
    result = {
      heavy: true,
      container: true,
      dependencies: true,
      dependencyScopes: [...ALL_DEPENDENCY_SCOPES],
      classification: 'classifier-error-fail-closed',
      changedFiles: null,
    };
    console.error(
      `CI change classification failed closed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  console.log(renderGithubOutputs(result));
}

let isMain = false;
try {
  isMain =
    realpathSync(resolve(process.argv[1] ?? '')) ===
    realpathSync(fileURLToPath(import.meta.url));
} catch {
  // A missing entry path cannot be this module's executable invocation.
}
if (isMain) main(process.argv.slice(2));
