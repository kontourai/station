import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import {
  execFileSyncBounded,
  spawnSyncBounded,
} from './lib/bounded-capture.mjs';
import {
  gitLocationKeys,
  sanitizedGitEnvironment,
} from './lib/git-environment.mjs';
import { scaleLivenessMs } from './lib/liveness-scale.mjs';
import { ensureLivenessScale } from './lib/liveness-scale-resolve.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { PREPUSH_FINDING_EXIT } from './lib/prepush-verdict.mjs';
import { collectVerificationProvenance } from './lib/test-reliability.mjs';
import {
  findReusableBaseline,
  laneMergeBases,
  listRegisteredWorktrees,
  pruneStaleTransferBaselines,
  TRANSFER_BASELINE_PREFIX,
  touchTransferBaselineMarker,
  transferBaselineShaFromPath,
} from './lib/transfer-baselines.mjs';
import { assertInstalledDependenciesMatchLockfile } from './lib/verification-environment-preflight.mjs';
import {
  assertDeterministicBaseline,
  compareTransferEvidence,
  validateTransferEvidence,
} from './orchestration-transfer-budget.mjs';
import { assertWorkspacePackageProvenance } from './workspace-dependency-provenance.mjs';

function fail(message) {
  throw new Error(`orchestration transfer gate: ${message}`);
}

function git(root, args) {
  return execFileSyncBounded('git', ['-C', root, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: transferGitEnvironment(),
    windowsHide: true,
  }).trim();
}

export function transferGitEnvironment(extra = {}) {
  return sanitizedGitEnvironment({ ...process.env, ...extra });
}

export function withTransferGitEnvironment(run) {
  const keys = gitLocationKeys(process.env);
  const prior = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    for (const key of keys) delete process.env[key];
    return run();
  } finally {
    for (const key of keys) delete process.env[key];
    for (const [key, value] of Object.entries(prior)) process.env[key] = value;
  }
}

function sha(value) {
  return createHash('sha256').update(value).digest('hex');
}

function parseArgs(argv) {
  const parsed = {
    candidateRoot: process.cwd(),
    baselineRoot: process.env.STATION_TRANSFER_BASELINE_ROOT ?? '',
    base: process.env.STATION_BASE_REF ?? 'origin/main',
    outputDir: '.kontourai/orchestration-transfer-gate',
    prepareBaseline: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--prepare-baseline') parsed.prepareBaseline = true;
    else if (argument.startsWith('--candidate-root='))
      parsed.candidateRoot = argument.slice(17);
    else if (argument.startsWith('--baseline-root='))
      parsed.baselineRoot = argument.slice(16);
    else if (argument.startsWith('--base=')) parsed.base = argument.slice(7);
    else if (argument.startsWith('--output-dir='))
      parsed.outputDir = argument.slice(13);
    else if (
      [
        '--candidate-root',
        '--baseline-root',
        '--base',
        '--output-dir',
      ].includes(argument)
    ) {
      const key = argument
        .slice(2)
        .replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      parsed[key] = argv[++index] ?? '';
    } else fail(`unrecognized argument: ${argument}`);
  }
  return parsed;
}

function exactRoot(root, label, shaExpected) {
  const actual = resolve(root);
  if (!existsSync(actual)) fail(`${label} root does not exist: ${actual}`);
  const subject = git(actual, ['rev-parse', 'HEAD']);
  if (subject !== shaExpected)
    fail(`${label} root is ${subject}, expected exact ${shaExpected}`);
  const dirty = git(actual, ['status', '--porcelain']);
  if (dirty !== '') {
    const entries = dirty.split('\n');
    const details = entries.slice(0, 10).map((entry) => entry.slice(0, 240));
    if (entries.length > 10) details.push(`and ${entries.length - 10} more`);
    fail(
      `${label} root is dirty; capture requires a clean full tree. Observed changes: ${details.join('; ')}`,
    );
  }
  assertInstalledDependenciesMatchLockfile({ repositoryRoot: actual });
  assertWorkspacePackageProvenance({ repositoryRoot: actual });
  return actual;
}

function provenance(root) {
  return collectVerificationProvenance({ cwd: root });
}

function sameProvenance(left, right, label) {
  for (const key of [
    'headSha',
    'dirty',
    'workspaceDigest',
    'dependencyDigest',
    'toolchain',
    'toolchainIdentity',
    'environmentDigest',
  ]) {
    if (sha(JSON.stringify(left[key])) !== sha(JSON.stringify(right[key])))
      fail(`${label} drifted during capture: ${key}`);
  }
}

/**
 * The documented post-install check, run in the baseline's OWN checkout, plus
 * the exact-root checks the gate itself will apply. Reuse must never hand back
 * a tree the next gate run would refuse.
 */
function verifyReusableBaseline(root, baseSha) {
  exactRoot(root, 'reusable baseline', baseSha);
  const result = spawnSyncBounded(
    process.execPath,
    ['scripts/dependency-lifecycle.mjs', 'verify'],
    {
      cwd: root,
      encoding: 'utf8',
      env: transferGitEnvironment(),
      windowsHide: true,
    },
  );
  // A capture overflow (or a spawn failure) leaves no child output to show;
  // the error's own message names the cause.
  if (result.error || result.status !== 0)
    fail(
      `dependencies:verify failed in ${root}: ${(result.error?.message || result.stderr || result.stdout || '').trim().slice(-400)}`,
    );
}

function originMainSha(candidateRoot) {
  try {
    return git(candidateRoot, [
      'rev-parse',
      '--verify',
      'origin/main^{commit}',
    ]);
  } catch {
    return null;
  }
}

function prepareBaseline(
  candidateRoot,
  baselineRoot,
  baseSha,
  {
    verifyReusable = (root) => verifyReusableBaseline(root, baseSha),
    prune = pruneStaleTransferBaselines,
  } = {},
) {
  if (!baselineRoot) fail('--prepare-baseline requires --baseline-root');
  const target = resolve(baselineRoot);
  // Keep the base being prepared, the current origin/main tip (an explicit
  // older --base must not delete the baseline every other session needs), and
  // every other lane's merge base with origin/main, which is the baseline
  // that lane's gate compares against.
  const mainSha = originMainSha(candidateRoot);
  const keepShas = [
    baseSha,
    mainSha,
    ...laneMergeBases({ repoRoot: candidateRoot, mainSha }),
  ];
  const reclaim = (kept) => {
    // The session that prepared this is about to install or push with it.
    touchTransferBaselineMarker(kept);
    return prune({
      repoRoot: candidateRoot,
      keepShas,
      excludePaths: [kept, candidateRoot],
    });
  };
  if (existsSync(target)) {
    exactRoot(target, 'prepared baseline', baseSha);
    console.log(`Prepared baseline already valid: ${target}`);
    reclaim(target);
    return { baselineRoot: target, reused: true };
  }
  const reusable = findReusableBaseline({
    worktrees: listRegisteredWorktrees(candidateRoot),
    baseSha,
    verify: verifyReusable,
    log: (line) => console.log(line),
  });
  if (reusable) {
    console.log(
      `Reusing existing baseline at ${baseSha} (dependencies verified): ${reusable}`,
    );
    console.log(
      `  Run the gate with ${TRANSFER_BASELINE_ROOT_ENV}=${reusable}; nothing was created at ${target}.`,
    );
    reclaim(reusable);
    return { baselineRoot: reusable, reused: true };
  }
  mkdirSync(dirname(target), { recursive: true });
  const result = spawnSync(
    'git',
    ['-C', candidateRoot, 'worktree', 'add', '--detach', target, baseSha],
    { stdio: 'inherit', env: transferGitEnvironment(), windowsHide: true },
  );
  if (result.status !== 0)
    fail(`could not create detached baseline worktree: ${target}`);
  console.log(
    `Baseline created at ${target}. Install its OWN locked dependencies before the gate:`,
  );
  console.log(`  cd ${target} && npm run dependencies:ci`);
  console.log(`  cd ${target} && npm run dependencies:verify`);
  console.log(
    'The gate never installs dependencies; rerun after that command succeeds.',
  );
  reclaim(target);
  return { baselineRoot: target, reused: false };
}

// Liveness only: a hung child cannot hold a pre-push forever. This is not a
// throughput or product-performance target and is never recorded as one.
// Current exact captures measured just under 28s on the reference Mac. This
// remains a dead-child liveness bound, not a product-performance budget; 60s
// leaves scheduler/contention margin without allowing an unbounded push hook.
export const TRANSFER_CAPTURE_LIVENESS_TIMEOUT_MS = 60_000;
export const TRANSFER_CAPTURE_TIMEOUT_ENV =
  'STATION_TRANSFER_CAPTURE_TIMEOUT_MS';
export const TRANSFER_BASELINE_ROOT_ENV = 'STATION_TRANSFER_BASELINE_ROOT';

/**
 * The liveness bound, with a per-machine override (#1279). Slower hardware
 * than the reference Mac needs more than 60s for an honest capture, and the
 * bound is a dead-child guard rather than a budget, so raising it locally
 * weakens no measured claim. The override must stay a finite positive integer:
 * a hung child still fails, it just fails later.
 *
 * Bootstrap note: this file is itself an orchestration transfer input, so a
 * commit that changes it puts the gate in scope, and the gate refuses a dirty
 * candidate root. On a machine the default bound locks out, the override is
 * the only way to run the gate at all; without it neither an uncommitted nor
 * a committed raise could pass the gate it fixes.
 */
export function transferCaptureLivenessTimeoutMs(env = process.env) {
  const raw = env[TRANSFER_CAPTURE_TIMEOUT_ENV];
  // Only the default scales with host pressure (#3302); an explicit value is
  // the operator's chosen bound and is used as given.
  if (raw === undefined || raw.trim() === '')
    return scaleLivenessMs(TRANSFER_CAPTURE_LIVENESS_TIMEOUT_MS, env);
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value <= 0)
    fail(
      `${TRANSFER_CAPTURE_TIMEOUT_ENV} must be a positive integer of milliseconds (finite, so a hung capture still fails); got ${JSON.stringify(raw)}`,
    );
  return value;
}

/**
 * The primary checkout backing this worktree. `--git-common-dir` resolves to
 * the main checkout's `.git` from any linked worktree, so its parent is the
 * primary checkout wherever the pre-push hook fired: a `station-worktrees/`
 * lane, an agent's `.claude/worktrees/` lane, or the primary checkout itself.
 *
 * Falls back to the candidate root when git cannot answer, which means the
 * path is not in a repository at all — a case the gate has already failed on
 * for a louder reason by the time any advice is rendered.
 */
export function primaryCheckoutRoot(candidateRoot) {
  try {
    return dirname(
      git(candidateRoot, [
        'rev-parse',
        '--path-format=absolute',
        '--git-common-dir',
      ]),
    );
  } catch {
    return resolve(candidateRoot);
  }
}

// Naming lives with reuse/pruning (#2355); re-exported because
// `scripts/worktree-hygiene.mjs` and tests read it from the gate.
export { TRANSFER_BASELINE_PREFIX, transferBaselineShaFromPath };

/**
 * Where a baseline belongs relative to a given checkout root: a sibling of the
 * checkout, never nested inside it. A nested checkout makes one repository
 * look like many to anything walking the tree (`scripts/worktree-hygiene.mjs`
 * exists to flag exactly that), and nothing reaps what it cannot find.
 */
export function baselineRootFor(checkoutRoot, baseSha) {
  const name = `${TRANSFER_BASELINE_PREFIX}${baseSha.slice(0, 12)}`;
  const parent = dirname(resolve(checkoutRoot));
  return basename(parent) === 'station-worktrees'
    ? resolve(parent, name)
    : resolve(parent, 'station-worktrees', name);
}

/**
 * Where a baseline belongs for this candidate.
 *
 * Inferring the location from the candidate's own path only lands correctly
 * when that path sits directly under `station-worktrees/`. An agent lane under
 * `.claude/worktrees/` fails that shape test and produced
 * `…/station/.claude/worktrees/station-worktrees/<baseline>` — a worktree
 * nested inside the primary checkout's own working tree, which is worse than
 * the doubled `station-worktrees/` this advice was first fixed for (#512).
 * Ask git where the repository is instead of reading it off a directory name.
 */
export function suggestedBaselineRoot(candidateRoot, baseSha) {
  return baselineRootFor(primaryCheckoutRoot(candidateRoot), baseSha);
}

/**
 * What to do when no verified baseline exists for `baseSha` (#2925): the one
 * command that prepares it at the suggested sibling and installs its own
 * locked dependencies. Once it has run, the gate finds the baseline itself,
 * so the push needs no environment variable.
 *
 * @returns {{ baseSha: string, baselineRoot: string, prepareCommand: string }}
 */
export function missingBaseline(baseSha, candidateRoot) {
  const baselineRoot = suggestedBaselineRoot(candidateRoot, baseSha);
  const install = `(cd ${baselineRoot} && npm run dependencies:ci && npm run dependencies:verify)`;
  // A tree already at the suggestion and at this exact SHA failed discovery
  // only on its dependencies; anything else there needs the prepare step,
  // which refuses a tree at another commit.
  let existingHead = null;
  try {
    if (existsSync(baselineRoot))
      existingHead = git(baselineRoot, ['rev-parse', 'HEAD']);
  } catch {
    existingHead = null;
  }
  const prepareCommand =
    existingHead === baseSha
      ? install
      : `npm run transfer:gate -- --prepare-baseline --baseline-root ${baselineRoot} --base ${baseSha} && ${install}`;
  return { baseSha, baselineRoot, prepareCommand };
}

export function missingBaselineRootMessage(baseSha, candidateRoot) {
  const { prepareCommand } = missingBaseline(baseSha, candidateRoot);
  return [
    `no verified baseline worktree exists for merge base ${baseSha}. Prepare it with:`,
    prepareCommand,
    `then push again: the gate finds a verified baseline for this exact SHA by itself. ${TRANSFER_BASELINE_ROOT_ENV}=<path> selects one explicitly.`,
  ].join('\n  ');
}

/**
 * The verified baseline worktree for exactly `baseSha`, or null (#2925).
 * Only a registered worktree whose HEAD equals `baseSha`, which is clean and
 * whose dependencies verify, qualifies; a baseline for any other commit is
 * never returned, whatever its directory name says.
 */
/**
 * @param {{
 *   candidateRoot: string,
 *   baseSha: string,
 *   worktrees?: { path: string, head: string | null, branch: string | null, detached: boolean, locked: boolean, prunable: boolean, isPrimary: boolean }[],
 *   verify?: (root: string) => unknown,
 *   log?: (line: string) => void,
 * }} options
 * @returns {string | null}
 */
export function discoverTransferBaseline({
  candidateRoot,
  baseSha,
  worktrees = listRegisteredWorktrees(candidateRoot),
  verify = (root) => verifyReusableBaseline(root, baseSha),
  log = (line) => console.log(line),
}) {
  return findReusableBaseline({ worktrees, baseSha, verify, log });
}

/**
 * The commit a baseline must be at: the merge base of the candidate and
 * `base` (#2925). The candidate's own changes are measured against the
 * commit it grew from, so a baseline stays valid while `origin/main` moves
 * and only a merge of main into the candidate asks for a new one.
 */
export function transferBaseSha(candidateRoot, base) {
  try {
    return git(candidateRoot, ['merge-base', base, 'HEAD']);
  } catch (error) {
    fail(
      `cannot resolve the merge base of ${base} and HEAD: ${String(error?.stderr || error?.message || error).trim()}`,
    );
  }
}

export function runTransferCapture({
  candidateRoot,
  targetRoot,
  output,
  baseSha,
  capture: captureOverride = undefined,
  spawn = spawnSync,
  timeout = transferCaptureLivenessTimeoutMs(),
}) {
  const tsx = resolve(candidateRoot, 'node_modules/tsx/dist/cli.mjs');
  if (!existsSync(tsx)) fail(`candidate capture tool unavailable: ${tsx}`);
  const capture =
    captureOverride ??
    resolve(candidateRoot, 'scripts/orchestration-transfer-capture.ts');
  const captureTsconfig = resolve(
    candidateRoot,
    'scripts/orchestration-transfer-capture.tsconfig.json',
  );
  if (resolve(targetRoot) !== resolve(candidateRoot))
    touchTransferBaselineMarker(resolve(targetRoot));
  const result = spawn(
    process.execPath,
    [tsx, capture, targetRoot, output, baseSha, candidateRoot, String(timeout)],
    {
      cwd: candidateRoot,
      encoding: 'utf8',
      env: transferGitEnvironment({ TSX_TSCONFIG_PATH: captureTsconfig }),
      timeout,
      windowsHide: true,
    },
  );
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error?.code === 'ETIMEDOUT')
    fail(
      `capture liveness timeout after ${timeout}ms for ${targetRoot}. This is a dead-child liveness bound, not a performance budget: on hardware slower than the reference machine, raise it for this run with ${TRANSFER_CAPTURE_TIMEOUT_ENV}=<milliseconds> (default ${TRANSFER_CAPTURE_LIVENESS_TIMEOUT_MS}); a hung capture still fails at the raised bound`,
    );
  if (result.status !== 0) {
    const resolutionFailure =
      /does not provide an export named|ERR_MODULE_NOT_FOUND|Cannot find (?:module|package)/.test(
        result.stderr ?? '',
      );
    // A barrier timing out is host load, not a regression, and the child's own
    // message already names the setting; repeat it on the FAIL line, which is
    // what a push refusal shows.
    // Anchored to the thrown error's own line: Node prints the source line that
    // threw (which contains the message template) before it, and prints an
    // Error subclass as `ClassName [Error]: …` (TransferMeasurementFailure).
    const barrierTimeout =
      /^(?:\w+ \[Error\]|Error): ([^\n]*barrier timed out after \d+ms: [^\n]+)/m.exec(
        result.stderr ?? '',
      );
    if (barrierTimeout)
      fail(
        `${barrierTimeout[1]} for ${targetRoot}. This is host load, not a measured regression: raise it for this run with ${TRANSFER_CAPTURE_TIMEOUT_ENV}=<milliseconds> (currently ${timeout})`,
      );
    // The scenario's own refusals (an expected event that never arrived, a
    // frame count that is not one heavy turn) are not load and carry their
    // own text; surface it on the FAIL line instead of a bare "capture failed".
    const scenarioFailure =
      /^(?:\w+ \[Error\]|Error): (orchestration transfer scenario: [^\n]+)/m.exec(
        result.stderr ?? '',
      );
    fail(
      resolutionFailure
        ? `capture dependency resolution failed for ${targetRoot}; inspect the module error above (preparing the baseline again will not repair resolution)`
        : `capture failed for ${targetRoot}${scenarioFailure ? `: ${scenarioFailure[1]}` : ''}`,
    );
  }
  if (!existsSync(output)) fail(`capture produced no report: ${output}`);
  try {
    return JSON.parse(readFileSync(output, 'utf8'));
  } catch {
    fail(`capture produced invalid JSON: ${output}`);
  }
}

function recordedPolicyMetrics(prior, envelope, baseline, candidate) {
  const rows = [];
  for (const [name, limits] of Object.entries(envelope.policy ?? {})) {
    for (const metric of ['wireBytes', 'decodedBytes', 'frames']) {
      const before = prior.policy?.[name]?.[metric];
      const after = limits?.[metric];
      if (before === after) continue;
      for (const scenario of ['external-engine', 'station-native']) {
        const key = (report) =>
          report.phases.find(
            (phase) => phase.scenario === scenario && phase.name === name,
          )?.[metric];
        const baselineValue = key(baseline);
        const candidateValue = key(candidate);
        if (
          !Number.isSafeInteger(before) ||
          !Number.isSafeInteger(after) ||
          !Number.isSafeInteger(baselineValue) ||
          !Number.isSafeInteger(candidateValue)
        )
          fail(
            `policy attribution has unmeasured ${scenario}/${name}/${metric}`,
          );
        rows.push({
          scenario,
          name,
          metric,
          before,
          after,
          baseline: baselineValue,
          candidate: candidateValue,
        });
      }
    }
  }
  return rows;
}

function isMissingBasePolicy(error) {
  const text = String(error?.stderr ?? error?.message ?? error);
  return /path .+ (?:does not exist in|exists on disk, but not in) .+/i.test(
    text,
  );
}

export function policyAttribution({
  candidateRoot,
  baseSha,
  envelope,
  baseline,
  candidate,
  readBase = () =>
    git(candidateRoot, [
      'show',
      `${baseSha}:scripts/fixtures/orchestration-transfer/budget.json`,
    ]),
  exists = existsSync,
  read = readFileSync,
}) {
  let priorRaw;
  try {
    priorRaw = readBase();
  } catch (error) {
    if (!isMissingBasePolicy(error)) throw error;
    return {
      kind: 'INTRODUCTION',
      priorPolicyDigest: null,
      policyDigest: sha(JSON.stringify(envelope)),
    };
  }
  const prior = JSON.parse(priorRaw);
  if (JSON.stringify(prior) === JSON.stringify(envelope))
    return {
      kind: 'UNCHANGED',
      priorPolicyDigest: sha(priorRaw),
      policyDigest: sha(JSON.stringify(envelope)),
    };
  const recordPath = resolve(
    candidateRoot,
    'scripts/fixtures/orchestration-transfer/policy-attribution.json',
  );
  if (!exists(recordPath))
    fail('policy changed without checked-in attribution record');
  const record = JSON.parse(read(recordPath, 'utf8'));
  const digest = sha(JSON.stringify(envelope));
  const actualMetrics = recordedPolicyMetrics(
    prior,
    envelope,
    baseline,
    candidate,
  );
  if (
    record.issue !== 'station#4294' ||
    typeof record.author !== 'string' ||
    record.author.trim() === '' ||
    typeof record.reason !== 'string' ||
    record.reason.trim() === '' ||
    record.priorPolicyDigest !== sha(priorRaw) ||
    record.newPolicyDigest !== digest ||
    !Array.isArray(record.actualMetrics) ||
    JSON.stringify(record.actualMetrics) !== JSON.stringify(actualMetrics)
  )
    fail(
      'policy attribution does not match exact base/candidate policy evidence',
    );
  return {
    kind: 'ATTRIBUTED',
    priorPolicyDigest: sha(priorRaw),
    policyDigest: digest,
    record,
  };
}

/** The capture/compare transaction, injectable so its fail-closed order is testable. */
export function executeTransferComparison({
  candidateRoot,
  baselineRoot,
  outputDir,
  baseSha,
  candidateSha,
  capture = runTransferCapture,
  readPolicy = (root) =>
    JSON.parse(
      readFileSync(
        resolve(root, 'scripts/fixtures/orchestration-transfer/budget.json'),
        'utf8',
      ),
    ),
  beforeCandidate = provenance(candidateRoot),
  beforeBaseline = provenance(baselineRoot),
  readProvenance = provenance,
  assertRoot = exactRoot,
  attribute = policyAttribution,
  write = writeFileSync,
  makeRunDirectory = (directory) => mkdtempSync(resolve(directory, 'run-')),
}) {
  const runDir = makeRunDirectory(outputDir);
  const baselineA = capture({
    candidateRoot,
    targetRoot: baselineRoot,
    output: resolve(runDir, 'baseline-a.json'),
    baseSha,
  });
  const baselineB = capture({
    candidateRoot,
    targetRoot: baselineRoot,
    output: resolve(runDir, 'baseline-b.json'),
    baseSha,
  });
  const candidate = capture({
    candidateRoot,
    targetRoot: candidateRoot,
    output: resolve(runDir, 'candidate.json'),
    baseSha,
  });
  const envelope = readPolicy(candidateRoot);
  assertDeterministicBaseline(baselineA, baselineB);
  const comparison = compareTransferEvidence(
    candidate,
    baselineA,
    envelope.policy,
    {
      candidateSha,
      baseSha,
    },
  );
  validateTransferEvidence(candidate, 'candidate');
  const attribution = attribute({
    candidateRoot,
    baseSha,
    envelope,
    baseline: baselineA,
    candidate,
  });
  sameProvenance(
    beforeCandidate,
    readProvenance(candidateRoot),
    'candidate root',
  );
  sameProvenance(beforeBaseline, readProvenance(baselineRoot), 'baseline root');
  assertRoot(candidateRoot, 'candidate after capture', candidateSha);
  assertRoot(baselineRoot, 'baseline after capture', baseSha);
  const report = {
    schemaVersion: 1,
    candidateSha,
    baseSha,
    baselineSha: baselineA.subjectSha,
    comparison,
    attribution,
    reports: ['baseline-a.json', 'baseline-b.json', 'candidate.json'],
  };
  write(resolve(runDir, 'comparison.json'), `${JSON.stringify(report)}\n`);
  return { report, runDir };
}

function runTransferGateInner(options) {
  const candidateRoot = resolve(options.candidateRoot);
  const baseSha = transferBaseSha(candidateRoot, options.base);
  const candidateSha = git(candidateRoot, ['rev-parse', 'HEAD']);
  if (options.prepareBaseline) {
    const prepared = prepareBaseline(
      candidateRoot,
      options.baselineRoot,
      baseSha,
      options.prepareDependencies,
    );
    return { prepared: true, ...prepared };
  }
  if (!options.baselineRoot) {
    const discovered = (options.discoverBaseline ?? discoverTransferBaseline)({
      candidateRoot,
      baseSha,
    });
    if (!discovered) fail(missingBaselineRootMessage(baseSha, candidateRoot));
    console.log(
      `Using the verified baseline for merge base ${baseSha}: ${discovered} (${TRANSFER_BASELINE_ROOT_ENV} unset)`,
    );
    options = { ...options, baselineRoot: discovered };
  }
  // Validate the override before any root check or capture so a typo fails
  // in milliseconds, not after a minute of honest work.
  const timeout = transferCaptureLivenessTimeoutMs();
  if (timeout !== TRANSFER_CAPTURE_LIVENESS_TIMEOUT_MS)
    console.log(
      `capture liveness bound raised to ${timeout}ms by ${TRANSFER_CAPTURE_TIMEOUT_ENV} or the host-pressure liveness scale (liveness guard only; not a measured budget)`,
    );
  // Mark first so a sibling session's prune sees this gate even while it
  // runs checks that never name the baseline in argv or cwd.
  touchTransferBaselineMarker(resolve(options.baselineRoot));
  const baselineRoot = exactRoot(options.baselineRoot, 'baseline', baseSha);
  exactRoot(candidateRoot, 'candidate', candidateSha);
  const outputDir = resolve(candidateRoot, options.outputDir);
  const ignoredRoot = `${resolve(candidateRoot, '.kontourai')}${sep}`;
  if (!outputDir.startsWith(ignoredRoot))
    fail('--output-dir must be an ignored directory inside .kontourai/');
  mkdirSync(outputDir, { recursive: true });
  // A capture only counts if THIS invocation created every artifact. Never
  // reuse a previous green JSON after a child failed before writing anything.
  const runDir = mkdtempSync(resolve(outputDir, 'run-'));
  const { report, runDir: ownedRunDir } = executeTransferComparison({
    candidateRoot,
    baselineRoot,
    outputDir: runDir,
    baseSha,
    candidateSha,
  });
  console.log(
    `PASS: orchestration transfer comparison written to ${ownedRunDir}`,
  );
  return report;
}

/**
 * @param {ReturnType<typeof parseArgs> & {
 *   discoverBaseline?: (input: { candidateRoot: string, baseSha: string }) => string | null,
 *   prepareDependencies?: object,
 * }} [options]
 */
export function runTransferGate(options = parseArgs(process.argv.slice(2))) {
  return withTransferGitEnvironment(() => runTransferGateInner(options));
}

if (invokedDirectly(import.meta.url)) {
  const args = process.argv.slice(2);
  const prePush = args[0] === '--pre-push-verdict';
  let failureExit = 1;
  try {
    await ensureLivenessScale();
    const options = parseArgs(prePush ? args.slice(1) : args);
    if (prePush) failureExit = PREPUSH_FINDING_EXIT;
    runTransferGate(options);
  } catch (error) {
    console.error(`FAIL: ${error instanceof Error ? error.message : error}`);
    process.exitCode = failureExit;
  }
}
