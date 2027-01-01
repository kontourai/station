/**
 * Local exact-SHA Veritas readiness receipt sharing between `veritas readiness`
 * and `.githooks/pre-push`.
 *
 * When Veritas readiness (or its clean-tree evidence checks) passes on a clean
 * working tree, a small receipt is written atomically inside this worktree's
 * git directory (`git rev-parse --git-dir`, never tracked in the repository).
 * On `git push`, `.githooks/pre-push` checks that receipt and skips only the
 * duplicate checks already proved for the exact pushed commit (`headSha`),
 * tree (`treeSha`), and base (`baseSha`).
 *
 * Fail-closed by contract: any mismatch, dirty working tree, untracked file,
 * stale or future timestamp, non-HEAD pushed ref, unreadable/corrupt receipt,
 * or `STATION_PREPUSH_NO_REUSE=1` / `--no-reuse` returns no reusable checks so
 * the full pre-push hook runs.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSyncBounded } from './bounded-capture.mjs';
import { invokedDirectly } from './module-entry.mjs';

export const VERITAS_RECEIPT_VERSION = 1;
export const VERITAS_RECEIPT_FILE = 'station-veritas-readiness-receipt.json';
export const VERITAS_RECEIPT_MAX_AGE_MS = 30 * 60_000;
export const PREPUSH_NO_REUSE_ENV = 'STATION_PREPUSH_NO_REUSE';

/**
 * Maps Veritas `repo-map.json` evidence check IDs to the canonical pre-push
 * check identifiers they prove when passing on a clean working tree.
 */
export const VERITAS_CHECK_ID_MAP = Object.freeze({
  'style-standard': ['lint:check'],
  'repo-governance': ['proof:repo-governance'],
  'documentation-truth': ['docs:freshness:check'],
  'component-style-hygiene': ['component-style-hygiene'],
  'code-hygiene': ['lint:hygiene'],
  'verification-policy': [
    'verification:policy:gate',
    'windows-hide-ratchet',
    'architecture-ratchet',
    'check-provider-protocol-schemas',
  ],
});

const SHA40 = /^[0-9a-f]{40}$/;
const ZERO_SHA = /^0+$/;

function createGitRunner(cwd) {
  return (args) => {
    const result = spawnSyncBounded('git', ['--no-optional-locks', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    return result.status === 0 && !result.error ? result.stdout : null;
  };
}

function readGitBlobsBatch(cwd, specs) {
  if (specs.length === 0) return [];
  const result = spawnSyncBounded(
    'git',
    ['--no-optional-locks', 'cat-file', '--batch'],
    {
      cwd,
      input: `${specs.join('\n')}\n`,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    },
  );
  if (result.status !== 0 || result.error || !Buffer.isBuffer(result.stdout)) {
    return null;
  }
  const output = result.stdout;
  const blobs = [];
  let offset = 0;
  for (let i = 0; i < specs.length; i += 1) {
    const lineEnd = output.indexOf(0x0a, offset);
    if (lineEnd < 0) return null;
    const header = output.subarray(offset, lineEnd).toString('utf8');
    offset = lineEnd + 1;
    if (header.endsWith(' missing')) {
      blobs.push(null);
      continue;
    }
    const parts = header.split(' ');
    const size = Number(parts[2]);
    if (
      !Number.isSafeInteger(size) ||
      size < 0 ||
      offset + size > output.length
    ) {
      return null;
    }
    blobs.push(output.subarray(offset, offset + size));
    offset += size + 1;
  }
  return blobs;
}

function normalizeChecks(checks) {
  if (!Array.isArray(checks)) return [];
  return [
    ...new Set(
      checks.filter((item) => typeof item === 'string' && item.trim() !== ''),
    ),
  ].sort();
}

function isNoReuseEnabled(env, argv = []) {
  if (argv.includes('--no-reuse')) return true;
  const raw = env?.[PREPUSH_NO_REUSE_ENV];
  return raw === '1' || raw === 'true';
}

/**
 * Resolve the receipt path inside this worktree's git dir (never tracked).
 *
 * @param {{ cwd?: string, git?: (args: string[]) => string | null }} [options]
 * @returns {string | null}
 */
export function resolveReceiptPath({
  cwd = process.cwd(),
  git = createGitRunner(cwd),
} = {}) {
  const gitDir = git(['rev-parse', '--git-dir'])?.trim();
  if (!gitDir) return null;
  return resolve(cwd, gitDir, VERITAS_RECEIPT_FILE);
}

/**
 * Capture the exact git identity for a clean working tree, or explain why the
 * checkout is ineligible for exact-SHA receipt sharing.
 *
 * @param {{
 *   cwd?: string,
 *   env?: NodeJS.ProcessEnv,
 *   git?: (args: string[]) => string | null,
 * }} [options]
 * @returns {{
 *   clean: true,
 *   headSha: string,
 *   treeSha: string,
 *   baseRef: string,
 *   baseSha: string,
 *   mergeBaseSha: string,
 * } | { clean: false, reason: string }}
 */
export function readCleanGitIdentity({
  cwd = process.cwd(),
  env = process.env,
  git = createGitRunner(cwd),
} = {}) {
  const headSha = git(['rev-parse', '--verify', 'HEAD^{commit}'])?.trim();
  const treeSha = git(['rev-parse', '--verify', 'HEAD^{tree}'])?.trim();
  const status = git([
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
  ]);
  if (
    !headSha ||
    !SHA40.test(headSha) ||
    !treeSha ||
    !SHA40.test(treeSha) ||
    status === null
  ) {
    return { clean: false, reason: 'git state could not be resolved' };
  }
  if (status !== '') {
    return {
      clean: false,
      reason: 'working tree has uncommitted or untracked changes',
    };
  }
  const baseRef = env.STATION_BASE_REF ?? 'origin/main';
  const baseSha =
    git(['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`])?.trim() ??
    '';
  const mergeBaseSha = baseSha
    ? (git(['merge-base', baseSha, headSha])?.trim() ?? '')
    : '';
  return {
    clean: true,
    headSha,
    treeSha,
    baseRef,
    baseSha,
    mergeBaseSha,
  };
}

function readReceiptFile(receiptPath, read = readFileSync) {
  try {
    return JSON.parse(read(receiptPath, 'utf8'));
  } catch {
    return null;
  }
}

function isMatchingReceipt(record, identity, nowMs, maxAgeMs) {
  if (!record || typeof record !== 'object') return false;
  if (record.version !== VERITAS_RECEIPT_VERSION) return false;
  if (record.headSha !== identity.headSha) return false;
  if (record.treeSha !== identity.treeSha) return false;
  if (record.baseSha !== identity.baseSha) return false;
  if (
    record.nodeVersion !== process.version ||
    record.platform !== process.platform ||
    record.arch !== process.arch
  ) {
    return false;
  }
  if (!Number.isFinite(record.verifiedAt)) return false;
  const age = nowMs - record.verifiedAt;
  if (age < 0 || age >= maxAgeMs) return false;
  return Array.isArray(record.checks);
}

/**
 * Extract canonical verified check IDs from a Veritas evidence JSON record.
 * Fails closed whenever required evidence checks or blocking policies did not
 * pass.
 *
 * @param {any} record
 * @param {{ env?: NodeJS.ProcessEnv }} [options]
 * @returns {string[] | null}
 */
function verifiedChecksFromEvidenceRecord(record, { env = process.env } = {}) {
  if (!record || typeof record !== 'object') return null;
  if (record.baseline_ci_fast_passed !== true) return null;
  if (
    Array.isArray(record.policy_results) &&
    record.policy_results.some(
      (item) =>
        item &&
        item.enforcement === 'deny' &&
        (item.passed === false || item.passed === null),
    )
  ) {
    return null;
  }
  if (!Array.isArray(record.selected_evidence_checks)) return null;
  const checks = [];
  for (const check of record.selected_evidence_checks) {
    if (!check || check.passed !== true) continue;
    const mapped = VERITAS_CHECK_ID_MAP[check.id];
    if (!mapped) continue;
    for (const name of mapped) {
      if (
        name === 'docs:freshness:check' &&
        env.STATION_DOCS_FRESHNESS === 'advisory'
      ) {
        continue;
      }
      checks.push(name);
    }
  }
  return normalizeChecks(checks);
}

/**
 * Inspect the latest `.kontourai/veritas/evidence/veritas-*.json` artifact
 * created on or after `minTimestampMs` and return the canonical checks it
 * proved, or `null` if no fresh passing artifact exists.
 *
 * When `verifyIntegrityAgainstIdentity` is provided, also validates that every
 * file in `mergeBaseSha..headSha` matches the artifact's `integrity.fileRefs`
 * SHA-256 hash and that the artifact was generated after the HEAD commit.
 *
 * @param {{
 *   cwd?: string,
 *   env?: NodeJS.ProcessEnv,
 *   now?: () => number,
 *   maxAgeMs?: number,
 *   minTimestampMs?: number,
 *   verifyIntegrityAgainstIdentity?: { headSha: string, mergeBaseSha: string },
 *   git?: (args: string[]) => string | null,
 *   readBlobs?: (specs: string[]) => (Buffer | null)[] | null,
 * }} [options]
 * @returns {{ checks: string[], verifiedAt: number, artifactPath: string } | null}
 */
export function checksFromLatestVeritasArtifact({
  cwd = process.cwd(),
  env = process.env,
  now = Date.now,
  maxAgeMs = VERITAS_RECEIPT_MAX_AGE_MS,
  minTimestampMs = 0,
  verifyIntegrityAgainstIdentity,
  git = createGitRunner(cwd),
  readBlobs = (specs) => readGitBlobsBatch(cwd, specs),
} = {}) {
  const evidenceDir = resolve(cwd, '.kontourai', 'veritas', 'evidence');
  if (!existsSync(evidenceDir)) return null;
  let candidates;
  try {
    candidates = readdirSync(evidenceDir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => {
        const fullPath = join(evidenceDir, name);
        try {
          const st = statSync(fullPath);
          return st.isFile() ? { fullPath, mtimeMs: st.mtimeMs } : null;
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return null;
  }
  const nowMs = now();
  for (const candidate of candidates.slice(0, 5)) {
    let record;
    try {
      record = JSON.parse(readFileSync(candidate.fullPath, 'utf8'));
    } catch {
      continue;
    }
    const ts = Date.parse(String(record?.timestamp ?? ''));
    if (!Number.isFinite(ts)) continue;
    if (ts < minTimestampMs) continue;
    const age = nowMs - ts;
    if (age < 0 || age >= maxAgeMs) continue;
    const checks = verifiedChecksFromEvidenceRecord(record, { env });
    if (!checks || checks.length === 0) continue;

    if (verifyIntegrityAgainstIdentity) {
      const { headSha, mergeBaseSha } = verifyIntegrityAgainstIdentity;
      const commitSecondsRaw = git([
        'show',
        '-s',
        '--format=%ct',
        headSha,
      ])?.trim();
      const commitSeconds = Number(commitSecondsRaw);
      if (!Number.isFinite(commitSeconds)) return null;
      // Git commit timestamps have 1-second resolution.
      if (ts + 1000 < commitSeconds * 1000) continue;

      if (record.source_kind === 'branch-diff') {
        if (!mergeBaseSha) continue;
        const diffRaw = git([
          'diff',
          '--name-status',
          '-z',
          '--no-renames',
          mergeBaseSha,
          headSha,
          '--',
        ]);
        if (diffRaw === null) continue;
        const fields = diffRaw.split('\0');
        const expectedFiles = [];
        for (let i = 0; i + 1 < fields.length; i += 2) {
          const status = fields[i];
          const file = fields[i + 1];
          if (!status || !file) continue;
          if (!status.startsWith('D')) expectedFiles.push(file);
        }
        const fileRefs = Array.isArray(record.integrity?.fileRefs)
          ? record.integrity.fileRefs
          : null;
        if (!fileRefs) continue;
        const refMap = new Map(
          fileRefs
            .filter((ref) => typeof ref?.path === 'string')
            .map((ref) => [ref.path, ref]),
        );
        const blobs = readBlobs(
          expectedFiles.map((file) => `${headSha}:${file}`),
        );
        if (!blobs || blobs.length !== expectedFiles.length) continue;
        let allMatch = true;
        for (let index = 0; index < expectedFiles.length; index += 1) {
          const file = expectedFiles[index];
          const ref = refMap.get(file);
          const blob = blobs[index];
          if (!ref || typeof ref.hash !== 'string' || !blob) {
            allMatch = false;
            break;
          }
          const expectedHash = `sha256:${createHash('sha256').update(blob).digest('hex')}`;
          if (ref.hash !== expectedHash) {
            allMatch = false;
            break;
          }
        }
        if (!allMatch) continue;
      } else if (record.source_kind !== 'working-tree') {
        continue;
      }
    }

    return { checks, verifiedAt: ts, artifactPath: candidate.fullPath };
  }
  return null;
}

/**
 * Atomically write (or merge into) the local exact-SHA Veritas receipt inside
 * this worktree's git directory. Refuses to write when the working tree is
 * dirty or git state cannot be confirmed.
 *
 * @param {{
 *   cwd?: string,
 *   checks: readonly string[],
 *   merge?: boolean,
 *   env?: NodeJS.ProcessEnv,
 *   git?: (args: string[]) => string | null,
 *   now?: () => number,
 * }} options
 * @returns {{ written: true, path: string, headSha: string, checks: string[] } | { written: false, reason: string }}
 */
export function writeVerifiedShaReceipt({
  cwd = process.cwd(),
  checks,
  merge = false,
  env = process.env,
  git = createGitRunner(cwd),
  now = Date.now,
}) {
  const normalized = normalizeChecks(checks);
  if (normalized.length === 0) {
    return { written: false, reason: 'no verified checks to record' };
  }
  const identity = readCleanGitIdentity({ cwd, env, git });
  if (!identity.clean) {
    return { written: false, reason: identity.reason };
  }
  const receiptPath = resolveReceiptPath({ cwd, git });
  if (!receiptPath) {
    return { written: false, reason: 'git dir could not be resolved' };
  }
  const nowMs = now();
  let finalChecks = normalized;
  if (merge) {
    const existing = readReceiptFile(receiptPath);
    if (
      isMatchingReceipt(existing, identity, nowMs, VERITAS_RECEIPT_MAX_AGE_MS)
    ) {
      finalChecks = normalizeChecks([...existing.checks, ...normalized]);
    }
  }
  const payload = {
    version: VERITAS_RECEIPT_VERSION,
    headSha: identity.headSha,
    treeSha: identity.treeSha,
    baseSha: identity.baseSha,
    verifiedAt: nowMs,
    checks: finalChecks,
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
  };
  const temporary = `${receiptPath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    renameSync(temporary, receiptPath);
  } catch (error) {
    rmSync(temporary, { force: true });
    return {
      written: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
  return {
    written: true,
    path: receiptPath,
    headSha: identity.headSha,
    checks: finalChecks,
  };
}

/**
 * Best-effort recording of a single passing check on a clean working tree.
 * Used by repository checks that Veritas invokes directly (such as
 * `proof:repo-governance` and `docs:truth:gate`) so direct
 * `npx --no @kontourai/veritas readiness` runs also produce clean-tree
 * exact-SHA confirmations. Never throws.
 *
 * @param {string} checkName
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [options]
 */
export function recordVerifiedCheck(
  checkName,
  { cwd = process.cwd(), env = process.env } = {},
) {
  try {
    if (
      checkName === 'docs:freshness:check' &&
      env.STATION_DOCS_FRESHNESS === 'advisory'
    ) {
      return { written: false, reason: 'advisory freshness mode' };
    }
    return writeVerifiedShaReceipt({
      cwd,
      checks: [checkName],
      merge: true,
      env,
    });
  } catch {
    return { written: false, reason: 'unexpected receipt write failure' };
  }
}

/** Parse four-field pre-push ref lines into non-deletion local commit SHAs. */
function parsePushedLocalShas(refLines) {
  const shas = [];
  for (const raw of refLines) {
    const parts = String(raw).trim().split(/\s+/);
    if (parts.length !== 4) return null;
    const localSha = parts[1];
    if (ZERO_SHA.test(localSha)) continue;
    if (!SHA40.test(localSha)) return null;
    shas.push(localSha);
  }
  return shas;
}

/**
 * Determine which pre-push checks can be safely reused from a verified local
 * exact-SHA Veritas receipt for the commits being pushed.
 *
 * Fails closed (returns `{ reuse: false, checks: [] }`) on any mismatch,
 * dirty working tree, stale/future receipt, non-HEAD push, or escape hatch.
 *
 * @param {{
 *   refLines?: readonly string[],
 *   cwd?: string,
 *   env?: NodeJS.ProcessEnv,
 *   argv?: readonly string[],
 *   git?: (args: string[]) => string | null,
 *   readBlobs?: (specs: string[]) => (Buffer | null)[] | null,
 *   now?: () => number,
 *   maxAgeMs?: number,
 *   read?: typeof readFileSync,
 *   checkVeritasArtifact?: boolean,
 * }} [options]
 * @returns {{
 *   reuse: boolean,
 *   headSha?: string,
 *   checks: string[],
 *   reason: string,
 * }}
 */
export function resolveVerifiedChecksForPush({
  refLines = [],
  cwd = process.cwd(),
  env = process.env,
  argv = [],
  git = createGitRunner(cwd),
  readBlobs = (specs) => readGitBlobsBatch(cwd, specs),
  now = Date.now,
  maxAgeMs = VERITAS_RECEIPT_MAX_AGE_MS,
  read = readFileSync,
  checkVeritasArtifact = true,
} = {}) {
  if (isNoReuseEnabled(env, argv)) {
    return {
      reuse: false,
      checks: [],
      reason: 'reuse disabled by STATION_PREPUSH_NO_REUSE or --no-reuse',
    };
  }
  const identity = readCleanGitIdentity({ cwd, env, git });
  if (!identity.clean) {
    return { reuse: false, checks: [], reason: identity.reason };
  }
  if (refLines.length > 0) {
    const pushedShas = parsePushedLocalShas(refLines);
    if (!pushedShas || pushedShas.length === 0) {
      return {
        reuse: false,
        checks: [],
        reason: 'malformed or empty push ref lines',
      };
    }
    if (pushedShas.some((sha) => sha !== identity.headSha)) {
      return {
        reuse: false,
        checks: [],
        reason: 'pushed commit does not match checked-out HEAD',
      };
    }
  }
  const receiptPath = resolveReceiptPath({ cwd, git });
  if (!receiptPath) {
    return {
      reuse: false,
      checks: [],
      reason: 'git dir could not be resolved',
    };
  }
  const nowMs = now();
  const receipt = readReceiptFile(receiptPath, read);
  if (!isMatchingReceipt(receipt, identity, nowMs, maxAgeMs)) {
    return {
      reuse: false,
      checks: [],
      reason: 'no fresh matching exact-SHA Veritas receipt',
    };
  }
  const combined = new Set(normalizeChecks(receipt.checks));
  // If direct `npx --no @kontourai/veritas readiness` ran, our clean-tree
  // check hooks confirmed `(headSha, treeSha, baseSha)` in the receipt and the
  // Veritas evidence artifact confirms `style-standard` (`lint:check`), etc.
  if (checkVeritasArtifact) {
    const artifact = checksFromLatestVeritasArtifact({
      cwd,
      env,
      now,
      maxAgeMs,
      verifyIntegrityAgainstIdentity: {
        headSha: identity.headSha,
        mergeBaseSha: identity.mergeBaseSha,
      },
      git,
      readBlobs,
    });
    if (artifact) {
      for (const check of artifact.checks) combined.add(check);
    }
  }
  if (env.STATION_DOCS_FRESHNESS === 'advisory') {
    combined.delete('docs:freshness:check');
  }
  const checks = [...combined].sort();
  if (checks.length === 0) {
    return {
      reuse: false,
      checks: [],
      reason: 'receipt recorded no reusable checks',
    };
  }
  return {
    reuse: true,
    headSha: identity.headSha,
    checks,
    reason: 'matched exact clean-tree Veritas receipt',
  };
}

const PREPUSH_TOP_LEVEL_CHECKS = [
  'lint:check',
  'proof:repo-governance',
  'docs:freshness:check',
];

function main(argv) {
  const mode = argv[0];
  if (mode === '--check') {
    const stdin = readFileSync(0, 'utf8');
    const refLines = stdin
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const result = resolveVerifiedChecksForPush({
      refLines,
      argv: argv.slice(1),
    });
    if (!result.reuse || !result.headSha) return;
    const skippedTopLevel = PREPUSH_TOP_LEVEL_CHECKS.filter((name) =>
      result.checks.includes(name),
    );
    if (skippedTopLevel.length > 0) {
      process.stderr.write(
        `[pre-push] reusing verified Veritas receipt for ${result.headSha.slice(0, 12)} (skipping: ${skippedTopLevel.join(', ')})\n`,
      );
    }
    process.stdout.write(`${result.checks.join(',')}\n`);
    return;
  }
  process.stderr.write(
    'usage: local-verified-sha.mjs --check [--no-reuse]  (ref lines on stdin)\n',
  );
  process.exitCode = 2;
}

if (invokedDirectly(import.meta.url)) main(process.argv.slice(2));
