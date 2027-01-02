import { spawnSync } from 'node:child_process';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { describeMatches } from './lib/change-scope.mjs';
import { resolveRef } from './lib/git-ref.mjs';
import { holdHeavyCheckSlotForProcess } from './lib/heavy-check-slots.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const BASE_REF = process.env.STATION_BASE_REF ?? 'origin/main';
export const ORCHESTRATION_TRANSFER_INPUT_PREFIXES = Object.freeze([
  'patches/',
  'src-server/routes/orchestration/',
  'src-server/runtime/',
  'src-server/providers/',
  'src-server/services/orchestration/',
  'packages/sdk/src/client/',
  'packages/contracts/src/',
  'src-server/__test-utils__/orchestration-transfer-',
]);
export const ORCHESTRATION_TRANSFER_INPUT_FILES = Object.freeze([
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'scripts/orchestration-transfer-capture.ts',
  'scripts/lib/transfer-capture-barrier.ts',
  'scripts/lib/transfer-capture-progress.ts',
  'scripts/lib/liveness-scale.mjs',
  'scripts/orchestration-transfer-budget.mjs',
  'scripts/orchestration-transfer-gate.mjs',
  'scripts/fixtures/orchestration-transfer/budget.json',
  'scripts/fixtures/orchestration-transfer/policy-attribution.json',
  'src-server/__test-utils__/http-transfer-recorder.ts',
]);

// Test files and markdown docs under runtime/provider/orchestration directories
// are never loaded during orchestration transfer capture.
const NON_RUNTIME_PREFIX_FILE =
  /(?:^|\/)__tests__\/|\.(?:test|spec)\.[cm]?[jt]sx?$|\.(?:md|mdx|markdown)$/i;

export function isOrchestrationTransferInput(path) {
  const normalized = String(path).replaceAll('\\', '/');
  if (ORCHESTRATION_TRANSFER_INPUT_FILES.includes(normalized)) return true;
  if (NON_RUNTIME_PREFIX_FILE.test(normalized)) return false;
  return ORCHESTRATION_TRANSFER_INPUT_PREFIXES.some((prefix) =>
    normalized.startsWith(prefix),
  );
}

function canonicalJsonWithoutScripts(raw) {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('not an object');
  }
  const rest = { ...parsed };
  delete rest.scripts;
  const sortValue = (value) => {
    if (Array.isArray(value)) return value.map(sortValue);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, sortValue(value[key])]),
      );
    }
    return value;
  };
  return JSON.stringify(sortValue(rest));
}

/**
 * Returns true only when `package.json` differs solely in its `scripts` map
 * between `baseSha` and every target commit. Fails closed (returns false) on
 * any git or JSON read error.
 */
export function isPackageJsonScriptsOnlyChange({
  baseSha,
  targets = ['HEAD'],
  run = execFileSyncBounded,
}) {
  if (!baseSha || targets.length === 0) return false;
  try {
    const baseText = run('git', ['show', `${baseSha}:package.json`], {
      encoding: 'utf8',
      windowsHide: true,
    });
    const baseWithoutScripts = canonicalJsonWithoutScripts(baseText);
    for (const target of targets) {
      const targetText = run('git', ['show', `${target}:package.json`], {
        encoding: 'utf8',
        windowsHide: true,
      });
      if (canonicalJsonWithoutScripts(targetText) !== baseWithoutScripts) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function decideOrchestrationTransferScope({
  baseSha,
  changedPaths,
  packageJsonScriptsOnly = false,
}) {
  if (!baseSha)
    return {
      run: true,
      reason: `${BASE_REF} could not be resolved, so transfer scope is unknown`,
    };
  const matched = changedPaths.filter((path) => {
    const normalized = String(path).replaceAll('\\', '/');
    if (packageJsonScriptsOnly && normalized === 'package.json') return false;
    return isOrchestrationTransferInput(normalized);
  });
  return matched.length
    ? {
        run: true,
        reason: `${matched.length} transfer measurement input(s) changed: ${describeMatches(matched)}`,
      }
    : {
        run: false,
        reason: 'this push changes no orchestration transfer input',
      };
}

const SHA40 = /^[0-9a-f]{40}$/;

function resolvePushTargets(env = process.env) {
  const raw = String(env.STATION_PREPUSH_LOCAL_SHAS ?? '').trim();
  if (!raw) return ['HEAD'];
  const shas = [...new Set(raw.split(/\s+/).filter((sha) => SHA40.test(sha)))];
  return shas.length > 0 ? shas : ['HEAD'];
}

/** Includes both sides of a rename: deleting a measured input is still scope. */
export function changedTransferPathsSince(
  base,
  run = execFileSyncBounded,
  targets = ['HEAD'],
) {
  const paths = [];
  for (const target of targets) {
    const fields = run(
      'git',
      ['diff', '--name-status', '-z', `${base}...${target}`],
      {
        encoding: 'utf8',
        windowsHide: true,
      },
    )
      .split('\0')
      .filter(Boolean);
    for (let index = 0; index < fields.length; ) {
      const status = fields[index++] ?? '';
      if (status.startsWith('R') || status.startsWith('C')) {
        paths.push(fields[index++] ?? '', fields[index++] ?? '');
      } else paths.push(fields[index++] ?? '');
    }
  }
  return [...new Set(paths.filter(Boolean))];
}

export function runOrchestrationTransferGate(spawn = spawnSync) {
  const result = spawn(
    process.execPath,
    ['scripts/orchestration-transfer-gate.mjs', '--pre-push-verdict'],
    {
      stdio: 'inherit',
      windowsHide: true,
    },
  );
  if (result.error) throw result.error;
  if (result.status === null)
    throw new Error(
      `Orchestration transfer did not complete: ${result.signal ?? 'missing exit status'}`,
    );
  return result.status;
}

async function main() {
  const baseSha = resolveRef(BASE_REF);
  const targets = resolvePushTargets();
  const changedPaths = baseSha
    ? changedTransferPathsSince(baseSha, execFileSyncBounded, targets)
    : [];
  const packageJsonScriptsOnly =
    Boolean(baseSha) &&
    changedPaths.includes('package.json') &&
    isPackageJsonScriptsOnlyChange({ baseSha, targets });
  const decision = decideOrchestrationTransferScope({
    baseSha,
    changedPaths,
    packageJsonScriptsOnly,
  });
  if (!decision.run) {
    console.log(`Orchestration transfer: skipped — ${decision.reason}.`);
    return;
  }
  console.log(`Orchestration transfer: required — ${decision.reason}.`);
  if (!(await holdHeavyCheckSlotForProcess('pre-push:transfer-budgets'))) {
    process.exitCode = 1;
    return;
  }
  process.exitCode = runOrchestrationTransferGate();
}

if (invokedDirectly(import.meta.url)) await main();
