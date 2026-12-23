import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { invokedDirectly } from './lib/module-entry.mjs';

export const EXCEPTION_ENVIRONMENT = 'nightly-security-exception';
const window = 6 * 3600;
const sha = /^[a-f0-9]{40}$/;

function requireEvidence(condition, message) {
  if (!condition) throw new Error(`Nightly security exception: ${message}`);
}

/**
 * Turn one completed scan with findings into a decision for this run only.
 * GitHub's approval history is the authority for who approved it: an
 * environment without required reviewers leaves no approval and is refused.
 */
export function nightlySecurityException({ native, npm }, approvals, env, now) {
  const {
    GITHUB_RUN_ID: run,
    GITHUB_RUN_ATTEMPT: attempt,
    GITHUB_ACTOR: requestedBy,
    RELEASE_SHA: source,
    POLICY_SHA: policy,
  } = env;
  const reason = env.EXCEPTION_REASON?.trim() ?? '';
  requireEvidence(
    /^[1-9]\d*$/.test(run) && sha.test(source) && sha.test(policy),
    'missing run, source or policy identity',
  );
  // The approval history does not say which attempt an approval belongs to.
  requireEvidence(attempt === '1', 'reruns need a new dispatch and approval');
  requireEvidence(
    reason.length >= 20,
    'give a reason of 20 characters or more',
  );

  const scans = [
    [native, 'station.native-advisory', native.value.startedAt],
    [npm, 'station.release-advisory', npm.value.auditedAt],
  ].map(([{ value, sha256 }, kind, startedAt]) => {
    const started = Math.floor(Date.parse(startedAt) / 1000);
    requireEvidence(
      value.schemaVersion === 1 &&
        value.kind === kind &&
        value.sourceSha === source &&
        value.policySha === policy &&
        value.scanCompleted === true &&
        typeof value.passed === 'boolean' &&
        started <= now,
      `${kind} is incomplete or belongs to another source or policy`,
    );
    return { kind, passed: value.passed, sha256, started };
  });
  requireEvidence(
    scans.some((scan) => !scan.passed),
    'both scans passed, so there is no finding to approve',
  );
  const expires = Math.min(...scans.map((scan) => scan.started)) + window;
  requireEvidence(expires > now, 'the scans expired before approval');

  const decisions = approvals.filter((entry) =>
    entry.environments?.some(({ name }) => name === EXCEPTION_ENVIRONMENT),
  );
  const approvedBy = decisions
    .filter(({ state, user }) => state === 'approved' && user?.type === 'User')
    .map(({ user, comment }) => ({
      login: user.login,
      id: user.id,
      comment: comment ?? '',
    }));
  requireEvidence(
    approvedBy.length > 0 &&
      decisions.every(({ state }) => state === 'approved'),
    `no named approval on the ${EXCEPTION_ENVIRONMENT} environment`,
  );
  return {
    schemaVersion: 1,
    kind: 'station.nightly-security-exception',
    decision: `exception/${run}/${attempt}/nightly/${source}/${policy}/${expires}`,
    sourceSha: source,
    policySha: policy,
    runId: run,
    requestedBy,
    reason,
    approvedBy,
    scans: scans.map(({ started, ...scan }) => ({
      ...scan,
      startedAt: new Date(started * 1000).toISOString(),
    })),
    recordedAt: new Date(now * 1000).toISOString(),
    expiresAt: new Date(expires * 1000).toISOString(),
  };
}

if (invokedDirectly(import.meta.url)) {
  const [nativePath, npmPath, approvalsPath, output] = process.argv.slice(2);
  const receipt = (path) => {
    const bytes = readFileSync(path);
    return {
      value: JSON.parse(bytes.toString('utf8')),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  };
  const record = nightlySecurityException(
    { native: receipt(nativePath), npm: receipt(npmPath) },
    JSON.parse(readFileSync(approvalsPath, 'utf8')),
    process.env,
    Math.floor(Date.now() / 1000),
  );
  writeFileSync(output, `${JSON.stringify(record, null, 2)}\n`);
  console.log(
    `Exception approved by ${record.approvedBy.map(({ login }) => login).join(', ')} until ${record.expiresAt}`,
  );
}
