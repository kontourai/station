#!/usr/bin/env node
/**
 * The only supported dependency bootstrap. Phase one is inert; before phase
 * two we inspect every installed lifecycle package and grant only the exact
 * reviewed commands. Dependency hooks resolve reviewed local files; the
 * package manager's exact version is verified before it is used.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  prepareDependencyInstallDrivers,
  withDependencyInstallGuard,
} from './lib/dependency-install-retirement.mjs';
import {
  assertNodePtyPrebuildConsistency,
  confinedPackageTarget,
  degradableLifecycleCapability,
  evaluateLifecyclePolicy,
  expectedLifecyclePurls,
  installedPackagePath,
  isArtifactAbsent,
  optionalPackageMayBeAbsent,
  platformMatches,
  preflightLifecycleArtifactTargets,
  prepareLifecycleArtifacts,
  readLifecycleImporters,
  readLifecycleLocks,
  readNodePtyPrebuildManifest,
  runColdStartProbe,
  stageNodePtyPrebuild,
  validateAllowlist,
  verifyArtifact,
} from './lib/dependency-lifecycle-policy.mjs';
import { assertVerificationHost } from './lib/live-service-verification.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { resolveNpmCli } from './lib/npm-cli.mjs';
import {
  executeOwnedCommand,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from './lib/owned-process.mjs';
import {
  readPnpmLockfileImporters,
  readPnpmWorkspace,
  rootLifecycleDrift,
} from './lib/pnpm-lockfile.mjs';
import { assertWorkspaceDependencySatisfaction } from './lib/workspace-dependency-satisfaction.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const allowlistPath = resolve(
  root,
  'config/dependency-lifecycle-allowlist.json',
);
const LIFECYCLE_HOOKS = ['preinstall', 'install', 'postinstall'];
const MILLISECONDS_PER_DAY = 86_400_000;
const EXPIRY_WARNING_DAYS = 14;

function loadPolicy() {
  return JSON.parse(readFileSync(allowlistPath, 'utf8'));
}

function warnAboutExpiringApprovals(allowlist) {
  const today = Math.floor(Date.now() / MILLISECONDS_PER_DAY);
  for (const { path, purl, owner, expiresAt } of allowlist.entries) {
    const expiryDay =
      Date.parse(`${expiresAt}T00:00:00.000Z`) / MILLISECONDS_PER_DAY;
    if (expiryDay < today || expiryDay - today > EXPIRY_WARNING_DAYS) continue;
    const message = `${path} (${purl}, owner: ${owner}) is approved through ${expiresAt} UTC. Review this approval before it expires.`;
    if (process.env.GITHUB_ACTIONS === 'true') {
      const escaped = message
        .replaceAll('%', '%25')
        .replaceAll('\r', '%0D')
        .replaceAll('\n', '%0A');
      console.warn(
        `::warning title=Dependency lifecycle approval expiring::${escaped}`,
      );
    } else {
      console.warn(`[dependency-lifecycle] WARN: ${message}`);
    }
  }
}

/**
 * `allowlist` overrides the committed policy so tests can drive this seam
 * against a fixture checkout; production callers never pass it. The public
 * signature lives in dependency-lifecycle.d.mts.
 */
export function check({
  cwd = root,
  bootstrap = false,
  frozen = false,
  allowlist = undefined,
} = {}) {
  allowlist ??= loadPolicy();
  if (bootstrap && !existsSync(resolve(cwd, 'pnpm-lock.yaml')))
    throw new Error('dependency lockfile is missing: pnpm-lock.yaml');
  // #1718: entry paths may sit under a workspace importer's node_modules.
  // The bootstrap reads importer keys without the YAML parser; the full
  // check reads them from the parsed lock the inventory itself walks.
  const findings = bootstrap
    ? validateAllowlist(allowlist, {
        importers: readPnpmLockfileImporters(cwd),
      })
    : evaluateLifecyclePolicy({
        allowlist,
        nodes: readLifecycleLocks(cwd),
        importers: readLifecycleImporters(cwd),
      });
  if (bootstrap && frozen && !findings.length) {
    findings.push(
      ...rootLifecycleDrift(
        readFileSync(resolve(cwd, 'pnpm-lock.yaml'), 'utf8'),
        allowlist.entries,
      ),
    );
  }
  if (!bootstrap && existsSync(resolve(cwd, 'pnpm-lock.yaml'))) {
    const workspace = readPnpmWorkspace(cwd);
    if (
      workspace.verifyDepsBeforeRun !== false ||
      workspace.ignoreScripts !== true
    )
      findings.push(
        'pnpm workspace must disable automatic installs and dependency lifecycle scripts',
      );
  }
  if (findings.length)
    throw new Error(
      `dependency lifecycle policy failed:\n${findings.map((finding) => `- ${finding}`).join('\n')}`,
    );
  // #1245: a pinned Linux prebuild and its allowlist verification path must
  // flip together; any mixed state either verifies a file staging never
  // wrote or skips verifying the file the loader actually uses.
  assertNodePtyPrebuildConsistency(allowlist, readNodePtyPrebuildManifest(cwd));
  if (bootstrap) warnAboutExpiringApprovals(allowlist);
  return allowlist;
}

function checkedFile(path, description) {
  if (!path || !existsSync(path) || !statSync(path).isFile())
    throw new Error(`cannot resolve ${description} as a local file`);
  return path;
}

// spawnSync owns the documented argv0 contract; keep ordinary execFileSync
// behavior when no distinct invocation name is needed.
function execWithInvocationName(command, args, options) {
  if (options.argv0 === undefined) return execFileSync(command, args, options);
  const result = spawnSync(command, args, options);
  if (result.error)
    throw Object.assign(result.error, {
      status: result.status,
      signal: result.signal,
      stdout: result.stdout,
      stderr: result.stderr,
    });
  if (result.status !== 0) {
    const detail = String(result.stderr ?? '').slice(-6000);
    throw Object.assign(
      new Error(
        `Command failed (${result.signal ?? result.status}): ${command}${detail ? `\n${detail}` : ''}`,
      ),
      result,
    );
  }
  return result.stdout;
}

function command(command, args, options = {}) {
  return execWithInvocationName(command, args, {
    cwd: options.cwd ?? root,
    stdio: 'inherit',
    timeout: options.timeout ?? 120_000,
    env: { ...process.env, ...options.env },
    windowsHide: true,
    ...(options.argv0 !== undefined ? { argv0: options.argv0 } : {}),
  });
}

export const INERT_INSTALL_TIMEOUT_ENV =
  'STATION_DEPENDENCY_INSTALL_TIMEOUT_MS';

export function inertInstallTimeout(
  platform = process.platform,
  env = process.env,
) {
  const override = env?.[INERT_INSTALL_TIMEOUT_ENV];
  if (override !== undefined && override !== '') {
    // Only a positive, finite, integral millisecond count is a timeout. A
    // malformed value is a mistake in the caller's environment, not a licence
    // to fall back to a default they believed they had replaced.
    const parsed = Number(override);
    if (!Number.isSafeInteger(parsed) || parsed <= 0)
      throw new Error(
        `${INERT_INSTALL_TIMEOUT_ENV} must be a positive whole number of milliseconds; received ${JSON.stringify(override)}`,
      );
    return parsed;
  }
  return platform === 'win32' ? 1_200_000 : 600_000;
}

/** npm is supplied by Node; it bootstraps exactly the reviewed pnpm pin.
 * npm exec's cache is shared without sharing the worktree's installed files.
 */
export function pnpmInvocation({
  cwd = root,
  env = process.env,
  node = process.execPath,
  platform = process.platform,
  exec = execWithInvocationName,
  // Retry seams for the version probe; undefined keeps the probe defaults.
  log,
  pause,
} = {}) {
  const manifest = JSON.parse(
    readFileSync(resolve(cwd, 'package.json'), 'utf8'),
  );
  if (!/^pnpm@11\.\d+\.\d+$/.test(manifest.packageManager ?? ''))
    throw new Error('packageManager must pin an exact pnpm 11 version');
  const expected = manifest.packageManager.slice('pnpm@'.length);
  const fromPnpm = env.npm_execpath;
  const candidates = [];
  if (
    fromPnpm &&
    isAbsolute(fromPnpm) &&
    /[/\\]pnpm(?:\.(?:[cm]?js|exe))?$/.test(fromPnpm)
  )
    candidates.push(fromPnpm);
  for (const directory of (env.PATH ?? env.Path ?? '').split(
    platform === 'win32' ? ';' : delimiter,
  )) {
    if (!isAbsolute(directory)) continue;
    candidates.push(
      resolve(directory, platform === 'win32' ? 'pnpm.exe' : 'pnpm'),
    );
    // Script installations expose .cmd on Windows; resolve their JS entry
    // directly instead of invoking cmd.exe or interpolating shell arguments.
    if (platform === 'win32')
      candidates.push(
        resolve(directory, '../pnpm/bin/pnpm.cjs'),
        resolve(directory, 'node_modules/pnpm/bin/pnpm.cjs'),
      );
  }
  const candidate = candidates.find(
    (path) => existsSync(path) && statSync(path).isFile(),
  );
  if (candidate) {
    const cli = realpathSync(candidate);
    // #2280: a non-JS driver (mise exec shim, native binary) may dispatch on
    // its invocation name, so keep the canonical executable identity as the
    // command and carry the discovered alias separately as argv0. The alias
    // itself may live inside the retired node_modules tree, so it must never
    // become the launched path. JS/Corepack entries dispatch on their script
    // path and need no argv0. argv0 is omitted (undefined) when the alias and
    // the canonical driver are the same file.
    const invocation = /\.[cm]?js$/.test(cli)
      ? { command: node, args: [cli] }
      : {
          command: cli,
          args: [],
          ...(candidate !== cli ? { argv0: candidate } : {}),
        };
    // A package manager may replace its own tree during install. Reject any
    // driver inside it before even invoking that driver's version probe.
    prepareDependencyInstallDrivers({
      root: cwd,
      nodePath: node,
      commandPath: invocation.command,
      scriptPath: invocation.args[0],
      clean: true,
    });
    const ownerPath = resolve(dirname(cli), '../package.json');
    let corepackShim = false;
    if (/\.[cm]?js$/.test(cli) && existsSync(ownerPath)) {
      const owner = JSON.parse(readFileSync(ownerPath, 'utf8'));
      corepackShim = owner.name === 'corepack';
      if (owner.name === 'pnpm' && owner.version !== expected)
        throw new Error('invoking pnpm version does not match packageManager');
    }
    let version;
    try {
      // #2315: a starved hosted runner stalled this probe past a fixed 10s
      // before pnpm printed anything; runColdStartProbe owns the evidence,
      // the allowance and the silent-timeout-only retry. A wrong version and
      // a failing exit are verdicts and are never retried.
      version = runColdStartProbe(
        'pnpm --version',
        (timeout) =>
          exec(invocation.command, [...invocation.args, '--version'], {
            cwd,
            env: { ...env, COREPACK_ENABLE_NETWORK: '0' },
            encoding: 'utf8',
            timeout,
            windowsHide: true,
            ...(invocation.argv0 !== undefined
              ? { argv0: invocation.argv0 }
              : {}),
          }),
        { log, pause },
      ).trim();
    } catch (error) {
      // A Corepack shim can exist without the pinned manager installed.
      // Keep its network disabled and bootstrap the explicit pin via npm.
      if (
        !corepackShim ||
        !String(error?.stderr ?? error?.message ?? error).includes(
          'Network access disabled by the environment',
        )
      )
        throw error;
    }
    if (version !== undefined && version !== expected)
      throw new Error(
        `installed pnpm version ${version} does not match packageManager ${expected}`,
      );
    if (version !== undefined) return invocation;
  }
  const npmEnv = { ...env };
  if (npmEnv.npm_execpath && !/npm-cli\.js$/.test(npmEnv.npm_execpath))
    delete npmEnv.npm_execpath;
  return {
    command: node,
    args: [
      resolveNpmCli(npmEnv, node),
      'exec',
      '--yes',
      `--package=${manifest.packageManager}`,
      '--',
      'pnpm',
    ],
  };
}

export async function pnpmCommand(
  args,
  cwd = root,
  invocation = pnpmInvocation({ cwd }),
) {
  const timeout = inertInstallTimeout();
  const deadline = Date.now() + timeout;
  const aliased =
    process.platform === 'win32' && invocation.argv0 !== undefined;
  const execution = executeOwnedCommand(
    aliased ? process.execPath : invocation.command,
    aliased
      ? [
          resolve(root, 'scripts/dependency-pnpm-command.mjs'),
          Buffer.from(
            JSON.stringify({
              ...invocation,
              args: [...invocation.args, ...args],
            }),
          ).toString('base64url'),
        ]
      : [...invocation.args, ...args],
    spawn,
    'inert pnpm command',
    {
      cwd,
      argv0: invocation.argv0,
      env: { ...process.env, npm_config_ignore_scripts: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  execution.child.stdout?.pipe(process.stdout, { end: false });
  execution.child.stderr?.pipe(process.stderr, { end: false });
  const failures = [];
  let timer;
  let interrupt;
  const interrupted = new Promise((_, reject) => {
    interrupt = reject;
  });
  const onSignal = () => interrupt(new Error('Inert pnpm command interrupted'));
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    const result = await Promise.race([
      execution.completion,
      interrupted,
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `Inert pnpm command exceeded its ${timeout} ms deadline. Set ${INERT_INSTALL_TIMEOUT_ENV} to override the budget on a slow host.`,
              ),
            ),
          Math.max(0, deadline - Date.now()),
        );
      }),
    ]);
    if (result.error) throw result.error;
    if (result.status !== 0 || result.signal)
      throw new Error(
        `Inert pnpm command failed: ${result.signal ?? result.status}`,
      );
  } catch (error) {
    failures.push(error);
  } finally {
    clearTimeout(timer);
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    try {
      const retired = await terminateSuiteExecution(execution, {
        waitForSuiteSettlement,
        terminationGraceMs: 5_000,
        terminationForceMs: 5_000,
        processLabel: 'inert pnpm command',
      });
      if (!retired.settled || retired.errors.length)
        failures.push(
          new Error('Inert pnpm process tree did not settle', {
            cause: retired.errors,
          }),
        );
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length)
    throw new AggregateError(failures, 'Inert pnpm command and cleanup failed');
}

/** Refresh resolution only; callers review dependency policy before installing. */
export async function refreshLock({ cwd = process.cwd() } = {}) {
  command(process.execPath, [
    resolve(root, 'scripts/node-runtime-contract.mjs'),
  ]);
  await pnpmCommand(
    ['install', '--lockfile-only', '--ignore-scripts', '--no-frozen-lockfile'],
    cwd,
  );
}

function approvedScripts(entry) {
  return Object.fromEntries(
    entry.hooks.map((hook) => [hook.name, hook.command]),
  );
}

function installedLifecycleScripts(packageRoot) {
  const manifest = JSON.parse(
    readFileSync(resolve(packageRoot, 'package.json'), 'utf8'),
  );
  return Object.fromEntries(
    LIFECYCLE_HOOKS.flatMap((name) =>
      typeof manifest.scripts?.[name] === 'string'
        ? [[name, manifest.scripts[name]]]
        : [],
    ),
  );
}

/** Validate every hook set before one approved script has a chance to run. */
export function preflightInstalledLifecycle(
  allowlist,
  { cwd = root, scope = 'root' } = {},
) {
  const ready = [];
  for (const entry of allowlist.entries.filter(
    (entry) => entry.scope === scope,
  )) {
    let packageRoot;
    try {
      packageRoot = installedPackagePath(cwd, entry);
    } catch (error) {
      if (optionalPackageMayBeAbsent(cwd, entry)) continue;
      throw error;
    }
    const manifest = JSON.parse(
      readFileSync(resolve(packageRoot, 'package.json'), 'utf8'),
    );
    if (manifest.name !== entry.name || manifest.version !== entry.version)
      throw new Error(
        `installed package identity drift for ${entry.lock}:${entry.path}`,
      );
    if (
      JSON.stringify(installedLifecycleScripts(packageRoot)) !==
      JSON.stringify(approvedScripts(entry))
    )
      throw new Error(`hook set drift for ${entry.lock}:${entry.path}`);
    ready.push({ entry, packageRoot });
  }
  return ready;
}

function confinedFile(packageRoot, relativePath) {
  return confinedPackageTarget(
    packageRoot,
    relativePath,
    `reviewed hook ${relativePath}`,
  );
}

function lifecycleEnvironment(packageRoot, hook, entry) {
  const nodeRoot = resolve(dirname(realpathSync(process.execPath)), '..');
  const useBundledHeaders =
    process.env.GITHUB_ACTIONS === 'true' &&
    !process.env.npm_config_nodedir &&
    existsSync(resolve(nodeRoot, 'include/node/node.h'));
  // Upstream prebuilds must not override the approved Linux source-build mode.
  const sourceBuild =
    process.platform === 'linux' &&
    entry.name === 'node-pty' &&
    entry.artifact.proof === 'node-pty-smoke' &&
    (
      entry.artifact.platforms?.[`linux/${process.arch}`] ?? [
        entry.artifact.path,
      ]
    ).includes('build/Release/pty.node');
  return {
    ...(useBundledHeaders ? { npm_config_nodedir: nodeRoot } : {}),
    ...(sourceBuild ? { npm_config_build_from_source: 'true' } : {}),
    npm_config_ignore_scripts: 'true',
    npm_lifecycle_event: hook.name,
    npm_lifecycle_script: hook.command,
    PATH: [
      resolve(packageRoot, 'node_modules/.bin'),
      dirname(process.execPath),
      process.env.PATH ?? '',
    ].join(process.platform === 'win32' ? ';' : ':'),
  };
}

function runExactHook(packageRoot, hook, entry) {
  const nodeScript = /^node ([A-Za-z0-9_./-]+\.m?js)$/.exec(hook.command);
  const prebuildFallback =
    /^node (scripts\/prebuild\.js) \|\| node-gyp rebuild$/.exec(hook.command);
  const env = lifecycleEnvironment(packageRoot, hook, entry);
  if (nodeScript) {
    command(process.execPath, [confinedFile(packageRoot, nodeScript[1])], {
      cwd: packageRoot,
      env,
    });
    return;
  }
  if (prebuildFallback) {
    try {
      command(
        process.execPath,
        [confinedFile(packageRoot, prebuildFallback[1])],
        {
          cwd: packageRoot,
          env,
        },
      );
      return;
    } catch {
      // node-gyp is npm's trusted toolchain dependency and is commonly
      // hoisted. Resolve its JS entry from Station's root manifest, rather
      // than pretending a root-hoisted file is package-local.
      const nodeGyp = checkedFile(
        createRequire(resolve(root, 'package.json')).resolve(
          'node-gyp/bin/node-gyp.js',
        ),
        'trusted local node-gyp entry',
      );
      command(process.execPath, [nodeGyp, 'rebuild'], {
        cwd: packageRoot,
        env,
      });
      return;
    }
  }
  throw new Error(`unsupported reviewed lifecycle command: ${hook.command}`);
}

/**
 * #1244: a degradable entry's failure becomes a loud capability report, not
 * an aborted install. One fixed, greppable line shape so `install.sh` logs,
 * CI receipts, and humans all find it: `DEGRADED <capability>: ...`.
 */
/**
 * Every message in an error's `cause` chain, outermost first.
 *
 * `retireDependencyInstall` (scripts/lib/dependency-install-retirement.mjs)
 * reports a verification failure as "Dependencies are not verified. Installer
 * state is retained at <dir>" and attaches the real reason as `cause`. This
 * CLI printed only `error.message`, so CI logs named a directory on the runner
 * -- which is never uploaded -- and no constraint at all. The failure was
 * diagnosable only by reproducing it locally.
 *
 * Bounded rather than trusted: a dependency's own error text lands in this
 * chain, so depth is capped and each message truncated.
 */
export function describeFailure(
  error,
  { maxDepth = 8, maxLength = 2000 } = {},
) {
  const lines = [];
  const seen = new Set();
  const pending = [error];
  for (let index = 0; index < pending.length && index < maxDepth; index += 1) {
    const current = pending[index];
    if (typeof current === 'object' && current !== null) {
      if (seen.has(current)) continue;
      seen.add(current);
    }
    const message = String(
      current instanceof Error ? current.message : current,
    ).slice(0, maxLength);
    if (message !== '')
      lines.push(index === 0 ? message : `  caused by: ${message}`);
    if (current instanceof AggregateError)
      pending.push(
        ...current.errors.slice(0, Math.max(0, maxDepth - pending.length)),
      );
    if (
      current instanceof Error &&
      current.cause !== undefined &&
      pending.length < maxDepth
    )
      pending.push(current.cause);
  }
  return lines.length > 0 ? lines.join('\n') : String(error);
}

/**
 * What the CLI prints, and the exit code it sets, when an operation throws.
 *
 * Separated from `main`'s catch so the REPORTING is covered rather than only
 * the formatter: a test that exercises `describeFailure` alone still passes if
 * the catch goes back to printing `error.message`, which is how the cause was
 * being discarded in the first place. Verified by fault injection -- reverting
 * this to `error.message` reddens `reports the cause chain` below.
 */
export function reportCliFailure(error, { log = console.error } = {}) {
  log(describeFailure(error));
  return 1;
}

function reportDegradedCapability(entry, phase, error) {
  const degradable = degradableLifecycleCapability(entry);
  const cause = String(error instanceof Error ? error.message : error)
    .split(/\r?\n/, 1)[0]
    .trim();
  console.warn(
    `[dependency-lifecycle] DEGRADED ${degradable.capability}: ${entry.name} ${phase} failed — ${degradable.consequence}. Remediation: ${degradable.remediation}. Cause: ${cause}`,
  );
}

export function runApprovedHooks(allowlist, { cwd = root } = {}) {
  const ready = preflightInstalledLifecycle(allowlist, { cwd });
  for (const { entry } of ready)
    if (entry.decision === 'execute' && platformMatches(entry))
      preflightLifecycleArtifactTargets(cwd, entry);
  for (const { entry, packageRoot } of ready) {
    if (entry.decision !== 'execute' || !platformMatches(entry)) continue;
    console.log(
      `[dependency-lifecycle] approved build ${entry.lock}:${entry.path}`,
    );
    let built = true;
    try {
      for (const hook of entry.hooks) {
        const started = performance.now();
        runExactHook(packageRoot, hook, entry);
        console.log(
          `[dependency-lifecycle] executed ${entry.lock}:${entry.path}:${hook.name} in ${Math.round(performance.now() - started)}ms`,
        );
      }
    } catch (error) {
      // #1244: only an entry that backs a degradable capability (today:
      // node-pty/terminal) may convert a failed BUILD into a loud degraded
      // install — typically a Linux host without a C++ toolchain. Every
      // other lifecycle failure still aborts, and the tamper/confinement
      // preflights above ran before any hook, so this never bypasses them.
      if (!degradableLifecycleCapability(entry)) throw error;
      reportDegradedCapability(entry, 'build', error);
      built = false;
    }
    // Artifact preparation is outside that catch on purpose. It enforces
    // confinement and restores only the approved execute bit, so its failure
    // is a trust-boundary result rather than "no compiler here" — it must
    // abort even for a degradable entry. Skipped when the build did not
    // produce anything to prepare.
    if (built) prepareLifecycleArtifacts(cwd, entry);
  }
}

/**
 * Runs every root artifact proof. A failure on an entry backing a degradable
 * capability (#1244, see `degradableLifecycleCapability`) becomes a loud
 * DEGRADED report and a `{ degraded: true }` result instead of an aborted
 * verify; every other entry's failure still throws. The artifact proof
 * itself stays fail-closed — `verifyArtifact` threw before this caught it.
 */
export function verifyLifecycleArtifacts(allowlist, { cwd = root } = {}) {
  return allowlist.entries
    .filter(
      (entry) =>
        entry.scope === 'root' && !optionalPackageMayBeAbsent(cwd, entry),
    )
    .map((entry) => {
      try {
        return verifyArtifact(cwd, entry);
      } catch (error) {
        // Degrade ONLY when the artifact is absent. verifyArtifact also
        // rejects redirected or escaping paths, installed-version drift, a
        // non-file target, and a failed real-PTY handshake; accepting those
        // as degradation would let a tampered or mis-identified native module
        // pass as merely unavailable, which is the opposite of this gate's
        // purpose. Being the terminal-backing entry buys a pass on "was never
        // built", never on a trust-boundary result.
        if (!degradableLifecycleCapability(entry) || !isArtifactAbsent(error))
          throw error;
        reportDegradedCapability(entry, 'artifact verification', error);
        return {
          skipped: false,
          degraded: true,
          detail: `${entry.lock}:${entry.path}`,
        };
      }
    });
}

export function verify({ cwd = root } = {}) {
  const allowlist = check({ cwd });
  preflightInstalledLifecycle(allowlist, { cwd });
  // This is intentionally after npm ci and before every green lifecycle
  // receipt. It validates what Node will resolve from each workspace, not
  // merely the versions represented somewhere in a lockfile.
  assertWorkspaceDependencySatisfaction({ root: cwd });
  const results = verifyLifecycleArtifacts(allowlist, { cwd });
  for (const result of results) {
    if (result.degraded) continue;
    console.log(
      `[dependency-lifecycle] ${result.skipped ? 'NOT_APPLICABLE' : 'artifact'} ${result.detail}`,
    );
  }
  return { allowlist, purls: expectedLifecyclePurls(allowlist) };
}

const BASIS_MCP_APP_GENERATOR = 'scripts/generate-basis-mcp-apps.mjs';

function stationOwnedHooks() {
  command(process.execPath, ['scripts/node-runtime-contract.mjs']);
  if (existsSync(resolve(root, '.git')))
    command(process.execPath, ['scripts/install-git-hooks.mjs']);
  else
    console.log(
      '[dependency-lifecycle] NOT_APPLICABLE git hooks outside a checkout',
    );
}

/**
 * The Basis MCP app bundles are git-ignored build output that typecheck,
 * vitest, and every bundler resolve as ordinary modules, so a checkout has
 * them from the moment its dependencies exist. Runs AFTER the install guard
 * has released: a bundle that fails to build is a source defect, not an
 * incomplete node_modules, and must not leave the guard armed so that the
 * next `dependencies:ci` refuses a complete tree. Outside a checkout (the
 * container's manifest-only dependencies stage) there is nothing to build;
 * `station build` generates there. Inject only execution.
 */
export function generateBuildInputs({
  run = command,
  exists = existsSync,
  log = console.log,
} = {}) {
  if (exists(resolve(root, '.git')))
    run(process.execPath, [BASIS_MCP_APP_GENERATOR]);
  else
    log(
      '[dependency-lifecycle] NOT_APPLICABLE Basis MCP app generation outside a checkout',
    );
}

function inertInstallArgs(developer) {
  return [
    'install',
    '--ignore-scripts',
    '--config.node-linker=hoisted',
    '--config.enable-global-virtual-store=false',
    '--package-import-method=clone-or-copy',
    developer ? '--no-frozen-lockfile' : '--frozen-lockfile',
  ];
}

/**
 * #1245: stage the pinned, attested node-pty Linux prebuild (when this
 * checkout ships one for this platform/arch) into the installed package
 * BEFORE its approved hook runs, so `node scripts/prebuild.js || node-gyp
 * rebuild` takes the prebuild branch and no C++ toolchain is required.
 * See packaging/node-pty-prebuilds/README.md for the trust chain.
 */
export function stageLifecyclePrebuilds(allowlist, { cwd = root } = {}) {
  for (const entry of allowlist.entries) {
    if (entry.scope !== 'root' || entry.artifact?.proof !== 'node-pty-smoke')
      continue;
    const result = stageNodePtyPrebuild(cwd, entry);
    console.log(
      result.staged
        ? `[dependency-lifecycle] staged pinned prebuild ${entry.lock}:${entry.path}:${result.target} (sha256 ${result.sha256.slice(0, 12)})`
        : `[dependency-lifecycle] prebuild staging skipped for ${entry.lock}:${entry.path}: ${result.reason}`,
    );
  }
}

/** Inject only execution, preserving the actual guarded production phase order. */
export async function install(
  { developer = false } = {},
  execution = {
    root,
    nodePath: process.execPath,
    pnpmInvocation,
    command,
    check,
    pnpmCommand,
    stageLifecyclePrebuilds,
    runApprovedHooks,
    stationOwnedHooks,
    verify,
    generateBuildInputs,
  },
) {
  assertVerificationHost(
    developer ? 'dependencies:install' : 'dependencies:ci',
  );
  const nodeDriver = prepareDependencyInstallDrivers({
    root: execution.root,
    nodePath: execution.nodePath,
    clean: true,
  });
  execution.command(
    nodeDriver.nodePath,
    ['scripts/node-runtime-contract.mjs'],
    { cwd: execution.root },
  );
  const invocation = execution.pnpmInvocation({
    cwd: execution.root,
    node: nodeDriver.nodePath,
  });
  const drivers = prepareDependencyInstallDrivers({
    root: execution.root,
    nodePath: nodeDriver.nodePath,
    commandPath: invocation.command,
    scriptPath: isAbsolute(invocation.args[0] ?? '')
      ? invocation.args[0]
      : undefined,
    clean: true,
  });
  const boundInvocation = {
    command: drivers.commandPath,
    args: drivers.scriptPath
      ? [drivers.scriptPath, ...invocation.args.slice(1)]
      : [...invocation.args],
    // #2280: the invocation name rides along as a string only; the guarded
    // canonical driver above stays the launched executable.
    ...(invocation.argv0 !== undefined ? { argv0: invocation.argv0 } : {}),
  };
  const allowlist = execution.check({
    cwd: execution.root,
    bootstrap: true,
    frozen: !developer,
  });
  const verified = await withDependencyInstallGuard({
    root: execution.root,
    clean: false,
    retireLegacy: true,
    run: async () => {
      await execution.pnpmCommand(
        inertInstallArgs(developer),
        execution.root,
        boundInvocation,
      );
      execution.check({ cwd: execution.root });
      execution.stageLifecyclePrebuilds(allowlist, { cwd: execution.root });
      execution.runApprovedHooks(allowlist, { cwd: execution.root });
      execution.stationOwnedHooks();
      return execution.verify({ cwd: execution.root });
    },
  });
  // Outside the guard on purpose — see generateBuildInputs.
  execution.generateBuildInputs();
  return verified;
}

export function propose({ cwd = root } = {}) {
  const nodes = readLifecycleLocks(cwd);
  return JSON.stringify(
    {
      schemaVersion: 1,
      entries: nodes.map((node) => ({
        ...node,
        hooks: [],
        decision: 'REVIEW_REQUIRED',
        owner: 'REVIEW_REQUIRED',
        reason: 'Review whether this dependency needs its lifecycle script.',
        artifact: { path: 'REVIEW_REQUIRED', proof: 'REVIEW_REQUIRED' },
        triggers: ['dependency refresh'],
      })),
    },
    null,
    2,
  );
}

function usage() {
  console.error(
    'Usage: node scripts/dependency-lifecycle.mjs <check|propose|install|ci|verify|lock>',
  );
}

if (invokedDirectly(import.meta.url)) {
  const operation = process.argv[2];
  try {
    if (operation === 'check') check();
    else if (operation === 'propose') console.log(propose());
    else if (operation === 'install') await install({ developer: true });
    else if (operation === 'ci') await install({ developer: false });
    else if (operation === 'verify') verify();
    else if (operation === 'lock') await refreshLock();
    else {
      usage();
      process.exitCode = 2;
    }
  } catch (error) {
    process.exitCode = reportCliFailure(error);
  }
}
