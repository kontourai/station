import { appendFileSync, readFileSync } from 'node:fs';
import { invokedDirectly } from './lib/module-entry.mjs';

const hour = 3600;
const sha = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
const seconds = (value) => Math.floor(Date.parse(value) / 1000);

function requireEvidence(condition) {
  if (!condition)
    throw new Error(
      'Incomplete, stale or mismatched release advisory decision',
    );
}

function nativeDeadline(receipt) {
  const locks = [
    'src-desktop/Cargo.lock',
    'patches/android-native-keyring-store/Cargo.lock',
  ];
  const database = seconds(receipt.databaseUpdatedAt);
  requireEvidence(
    receipt.kind === 'station.native-advisory' &&
      receipt.status === 'PASS' &&
      sha.test(receipt.revision) &&
      database <= seconds(receipt.completedAt) &&
      Array.isArray(receipt.locks) &&
      receipt.locks.length === locks.length &&
      locks.every((path) =>
        receipt.locks.some(
          (lock) =>
            lock.path === path &&
            digest.test(lock.sha256) &&
            lock.passed === true &&
            Number.isSafeInteger(lock.registry?.checked) &&
            lock.registry.checked > 0 &&
            Array.isArray(lock.registry.yanked) &&
            !lock.registry.yanked.length &&
            Array.isArray(lock.findings) &&
            !lock.findings.length,
        ),
      ),
  );
  return database + 7 * 24 * hour;
}

function npmDeadline(receipt, policy) {
  const views = receipt.result?.scopes;
  requireEvidence(
    receipt.kind === 'station.release-advisory' &&
      digest.test(receipt.lockfileSha256) &&
      receipt.result?.ok === true &&
      views &&
      Object.keys(views).length === 6 &&
      ['root', 'sdk', 'shared'].every((scope) =>
        ['full', 'production'].every((view) => {
          const total = views[`${scope}/${view}`]?.total;
          return Number.isSafeInteger(total) && total >= 0;
        }),
      ),
  );
  return Math.min(
    ...[...policy.exceptions, ...policy.residuals].map((entry) =>
      seconds(`${entry.expires}T00:00:00Z`),
    ),
  );
}

// Only successful scanner jobs can emit these outputs. No artifact lookup or
// candidate code runs in the consuming job before its admission check.
export function advisoryWindow(
  stage,
  receipt,
  env,
  policy,
  now = Math.floor(Date.now() / 1000),
) {
  const {
    GITHUB_RUN_ID: run,
    GITHUB_RUN_ATTEMPT: attempt,
    AUDIT_ID: id,
    RELEASE_SHA: source,
    POLICY_SHA: trusted,
  } = env;
  const start = seconds(
    stage === 'native' ? receipt.startedAt : receipt.auditedAt,
  );
  const end = seconds(receipt.completedAt);
  requireEvidence(
    /^[1-9]\d*$/.test(run) &&
      /^[1-9]\d*$/.test(attempt) &&
      /^[a-z][a-z0-9-]*$/.test(id ?? '') &&
      sha.test(source) &&
      sha.test(trusted) &&
      receipt.sourceSha === source &&
      receipt.policySha === trusted &&
      receipt.schemaVersion === 1 &&
      receipt.scanCompleted === true &&
      receipt.passed === true &&
      start <= end &&
      end <= now,
  );
  const identity = `${run}/${attempt}/${id}/${source}/${trusted}`;
  let expires = start + 6 * hour;
  if (stage === 'native') {
    expires = Math.min(expires, nativeDeadline(receipt));
  } else {
    const native = env.NATIVE_WINDOW ?? '';
    const deadline = native.split('/').at(-1);
    requireEvidence(
      stage === 'npm' &&
        /^[1-9]\d{9}$/.test(deadline) &&
        native === `native/${identity}/${deadline}`,
    );
    expires = Math.min(expires, Number(deadline), npmDeadline(receipt, policy));
  }
  requireEvidence(expires > now);
  return `${stage}/${identity}/${expires}`;
}

if (invokedDirectly(import.meta.url)) {
  const [stage, path] = process.argv.slice(2);
  const receipt = JSON.parse(readFileSync(path, 'utf8'));
  const policy = JSON.parse(
    readFileSync(
      new URL('./dependency-advisory-exceptions.json', import.meta.url),
      'utf8',
    ),
  );
  const decision = advisoryWindow(stage, receipt, process.env, policy);
  appendFileSync(process.env.GITHUB_OUTPUT, `decision=${decision}\n`);
}
