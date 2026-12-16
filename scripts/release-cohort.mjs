#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { invokedDirectly } from './lib/module-entry.mjs';

const SHA1 = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const PLATFORMS = Object.freeze(['android', 'linux', 'macos', 'windows']);
const PRE_LINUX_PLATFORMS = Object.freeze(['android', 'macos', 'windows']);
const LEGACY_PLATFORMS = Object.freeze(['android', 'macos']);
/**
 * Nightly publishes per platform (#1774): each required platform carries its
 * own provider claim, a provider-side failure on one never withholds the
 * others, and the verification candidate discloses every platform's outcome
 * so the protected verifier can grant finality to the shipped subset.
 */
const POLICY = Object.freeze({
  releaseMode: 'per-platform',
  requiredReceipt: 'provider-backed',
  externalEvidenceAuthority: 'github-artifact-attestation',
});

export class CohortValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CohortValidationError';
  }
}
const fail = (message) => {
  throw new CohortValidationError(message);
};
const plain = (value) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;
const text = (value, label) => {
  if (typeof value !== 'string' || !value.trim())
    fail(`${label} must be a non-empty string`);
  return value;
};
function canon(value) {
  if (
    value === null ||
    ['string', 'boolean'].includes(typeof value) ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return value;
  if (Array.isArray(value)) return value.map(canon);
  if (plain(value))
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canon(value[key])]),
    );
  fail('value must be JSON-serializable');
}
export const canonicalJson = (value) => JSON.stringify(canon(value));
const hash = (value) =>
  createHash('sha256').update(canonicalJson(value)).digest('hex');
function exact(value, expected, label) {
  if (canonicalJson(value) !== canonicalJson(expected))
    fail(`${label} is not its canonical content-bound form`);
  return expected;
}
function sha(value, label, pattern = SHA1) {
  if (!pattern.test(value ?? '')) fail(`${label} is invalid`);
  return value;
}
function facts(input = {}) {
  const channel = text(input.channel, 'channel');
  if (!['nightly', 'preview', 'stable'].includes(channel))
    fail(`channel is not supported: ${channel}`);
  const workflowRunId = text(
    String(input.workflowRunId ?? ''),
    'workflowRunId',
  );
  if (!/^[1-9][0-9]{0,18}$/.test(workflowRunId))
    fail('workflowRunId must be a positive GitHub run identifier');
  const requiredPlatforms = [...(input.requiredPlatforms ?? [])].sort();
  if (
    canonicalJson(requiredPlatforms) !== canonicalJson(PLATFORMS) &&
    canonicalJson(requiredPlatforms) !== canonicalJson(PRE_LINUX_PLATFORMS) &&
    canonicalJson(requiredPlatforms) !== canonicalJson(LEGACY_PLATFORMS)
  )
    fail(
      'requiredPlatforms must exactly match the Android and desktop cohort or a legacy cohort',
    );
  if (
    !plain(input.versionIdentities) ||
    canonicalJson(Object.keys(input.versionIdentities).sort()) !==
      canonicalJson(['android', 'desktop'])
  )
    fail('versionIdentities must exactly provide android and desktop');
  const androidIdentity = input.versionIdentities.android;
  const desktopIdentity = input.versionIdentities.desktop;
  if (
    !plain(androidIdentity) ||
    canonicalJson(Object.keys(androidIdentity).sort()) !==
      canonicalJson(['packageName', 'versionCode', 'versionName'])
  ) {
    fail('versionIdentities.android schema is invalid');
  }
  if (
    !/^io\.kontourai\.station(?:\.[a-z0-9-]+)*$/.test(
      androidIdentity.packageName ?? '',
    ) ||
    !Number.isSafeInteger(androidIdentity.versionCode) ||
    androidIdentity.versionCode < 1 ||
    !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(
      androidIdentity.versionName ?? '',
    )
  ) {
    fail('versionIdentities.android is invalid');
  }
  if (
    !plain(desktopIdentity) ||
    canonicalJson(Object.keys(desktopIdentity).sort()) !==
      canonicalJson(['bundleVersion', 'releaseTag', 'version'])
  ) {
    fail('versionIdentities.desktop schema is invalid');
  }
  if (
    !/^\d+$/.test(desktopIdentity.bundleVersion ?? '') ||
    !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(
      desktopIdentity.version ?? '',
    ) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(desktopIdentity.releaseTag ?? '')
  ) {
    fail('versionIdentities.desktop is invalid');
  }
  const versionIdentities = {
    android: {
      packageName: androidIdentity.packageName,
      versionCode: androidIdentity.versionCode,
      versionName: androidIdentity.versionName,
    },
    desktop: {
      bundleVersion: desktopIdentity.bundleVersion,
      releaseTag: desktopIdentity.releaseTag,
      version: desktopIdentity.version,
    },
  };
  if (
    !plain(input.availabilityPolicy) ||
    canonicalJson(input.availabilityPolicy) !== canonicalJson(POLICY)
  )
    fail(
      'availabilityPolicy must exactly be the per-platform provider-backed policy',
    );
  return {
    channel,
    sourceSha: sha(input.sourceSha, 'sourceSha'),
    workflowRunId,
    versionIdentities,
    availabilityPolicy: { ...POLICY },
    requiredPlatforms,
  };
}
function planFor(input) {
  const f = facts(input);
  const cohortId = `cohort-${hash(f)}`;
  const base = { kind: 'station.release-cohort-plan/v1', cohortId, ...f };
  return { ...base, planContentDigest: hash(base) };
}
export const createCohortPlan = (input) => structuredClone(planFor(input));
function plan(value) {
  if (value?.kind !== 'station.release-cohort-plan/v1')
    fail('plan kind is invalid');
  return exact(value, planFor(value), 'plan');
}
function artifact({ name, bytes }) {
  const n = text(name, 'artifact.name');
  const b = Buffer.isBuffer(bytes)
    ? bytes
    : bytes instanceof Uint8Array
      ? Buffer.from(bytes)
      : fail(`artifact ${n} must contain bytes`);
  if (!b.length) fail(`artifact ${n} must not be empty`);
  return {
    name: n,
    sha256: createHash('sha256').update(b).digest('hex'),
    size: b.length,
  };
}
export const createArtifactRecord = artifact;
function artifacts(values) {
  if (!Array.isArray(values) || !values.length)
    fail('artifacts must be non-empty');
  const names = new Set();
  return values.map((value) => {
    const item = Object.hasOwn(value ?? {}, 'bytes') ? artifact(value) : value;
    if (!plain(item) || names.has(text(item.name, 'artifact.name')))
      fail('artifacts contain a duplicate or invalid name');
    names.add(item.name);
    sha(item.sha256, 'artifact.sha256', SHA256);
    if (!Number.isSafeInteger(item.size) || item.size < 1)
      fail('artifact.size is invalid');
    return { name: item.name, sha256: item.sha256, size: item.size };
  });
}
function artifactAttestationClaim(p, records, value) {
  const keys = [
    'authority',
    'repository',
    'runId',
    'subjectDigest',
    'verificationReference',
    'workflowRef',
  ];
  if (
    !plain(value) ||
    canonicalJson(Object.keys(value).sort()) !== canonicalJson(keys)
  ) {
    fail('artifactAttestationClaim schema is invalid');
  }
  const result = {
    authority: text(value.authority, 'artifactAttestationClaim.authority'),
    repository: text(value.repository, 'artifactAttestationClaim.repository'),
    workflowRef: text(
      value.workflowRef,
      'artifactAttestationClaim.workflowRef',
    ),
    runId: text(String(value.runId), 'artifactAttestationClaim.runId'),
    subjectDigest: text(
      value.subjectDigest,
      'artifactAttestationClaim.subjectDigest',
    ),
    verificationReference: text(
      value.verificationReference,
      'artifactAttestationClaim.verificationReference',
    ),
  };
  if (
    result.authority !== 'github-artifact-attestation' ||
    result.repository !== 'kontourai/station'
  )
    fail('artifactAttestationClaim authority or repository is invalid');
  if (
    result.workflowRef !==
      `.github/workflows/nightly-native-stage.yml@${p.sourceSha}` ||
    result.runId !== p.workflowRunId
  )
    fail(
      'artifactAttestationClaim does not bind the exact source workflow run',
    );
  if (result.subjectDigest !== `sha256:${hash(records)}`)
    fail(
      'artifactAttestationClaim.subjectDigest does not bind staged artifact records',
    );
  return result;
}
function stageFor(p, input) {
  const platform = text(input?.platform, 'platform');
  if (!p.requiredPlatforms.includes(platform))
    fail('stage platform is not required');
  const records = artifacts(input?.artifacts);
  const base = {
    kind: 'station.release-cohort-stage-receipt/v1',
    cohortId: p.cohortId,
    planContentDigest: p.planContentDigest,
    channel: p.channel,
    sourceSha: p.sourceSha,
    workflowRunId: p.workflowRunId,
    versionIdentities: p.versionIdentities,
    platform,
    artifacts: records,
    artifactAttestationClaim: artifactAttestationClaim(
      p,
      records,
      input?.artifactAttestationClaim,
    ),
  };
  return { ...base, stageContentDigest: hash(base) };
}
export const createStageReceipt = (p, input) => stageFor(plan(p), input);
function stage(p, value) {
  if (value?.kind !== 'station.release-cohort-stage-receipt/v1')
    fail('stage receipt kind is invalid');
  return exact(value, stageFor(p, value), 'stage receipt');
}
function stages(p, values) {
  if (!Array.isArray(values) || values.length !== p.requiredPlatforms.length)
    fail('stage receipts must contain both platforms');
  const map = new Map(
    values.map((v) => {
      const r = stage(p, v);
      if (
        r.cohortId !== p.cohortId ||
        r.planContentDigest !== p.planContentDigest
      )
        fail('stage receipt does not bind plan');
      return [r.platform, r];
    }),
  );
  if (map.size !== p.requiredPlatforms.length)
    fail('stage receipts must be unique');
  return p.requiredPlatforms.map(
    (x) => map.get(x) ?? fail(`missing stage receipt for ${x}`),
  );
}
function downloads(receipts, value) {
  if (
    !plain(value) ||
    canonicalJson(Object.keys(value).sort()) !==
      canonicalJson(receipts.map((receipt) => receipt.platform).sort())
  )
    fail('downloadedArtifacts must exactly match admitted platforms');
  for (const receipt of receipts) {
    const group = value[receipt.platform];
    if (
      !plain(group) ||
      canonicalJson(Object.keys(group).sort()) !==
        canonicalJson(receipt.artifacts.map((a) => a.name).sort())
    )
      fail('downloaded artifacts do not match receipt');
    for (const record of receipt.artifacts)
      if (
        canonicalJson(
          artifact({ name: record.name, bytes: group[record.name] }),
        ) !== canonicalJson(record)
      )
        fail(
          `downloaded artifact ${receipt.platform}/${record.name} does not match receipt`,
        );
  }
}
function admissionFor(p, rs) {
  const base = {
    kind: 'station.release-cohort-admission/v1',
    state: 'staged',
    plan: p,
    stageReceipts: rs,
  };
  return { ...base, admissionContentDigest: hash(base) };
}
export function admitCohort(input, values, downloadedArtifacts) {
  const p = plan(input);
  const rs = stages(p, values);
  downloads(rs, downloadedArtifacts);
  return admissionFor(p, rs);
}
function admission(value) {
  if (
    value?.kind !== 'station.release-cohort-admission/v1' ||
    value?.state !== 'staged'
  )
    fail('admission must be staged');
  const p = plan(value.plan);
  return exact(
    value,
    admissionFor(p, stages(p, value.stageReceipts)),
    'admission',
  );
}
function receipt(a, value) {
  if (!plain(value)) fail('promotion receipt must be an object');
  const platform = text(value.platform, 'promotion platform');
  const outcome = text(value.outcome, 'promotion outcome');
  if (!a.plan.requiredPlatforms.includes(platform))
    fail('promotion platform is invalid');
  const expectedProvider =
    platform === 'android' ? 'google-play' : 'github-releases';
  const evidence = value.providerEvidenceClaim;
  const keys = [
    'cohortId',
    'immutableReference',
    'provider',
    'queryReceiptDigest',
    'sourceSha',
  ];
  if (
    !plain(evidence) ||
    canonicalJson(Object.keys(evidence).sort()) !== canonicalJson(keys)
  )
    fail('providerEvidenceClaim schema is invalid');
  const providerEvidenceClaim = {
    provider: text(evidence.provider, 'providerEvidenceClaim.provider'),
    immutableReference: text(
      evidence.immutableReference,
      'providerEvidenceClaim.immutableReference',
    ),
    queryReceiptDigest: text(
      evidence.queryReceiptDigest,
      'providerEvidenceClaim.queryReceiptDigest',
    ),
    cohortId: text(evidence.cohortId, 'providerEvidenceClaim.cohortId'),
    sourceSha: text(evidence.sourceSha, 'providerEvidenceClaim.sourceSha'),
  };
  if (
    providerEvidenceClaim.provider !== expectedProvider ||
    providerEvidenceClaim.cohortId !== a.plan.cohortId ||
    providerEvidenceClaim.sourceSha !== a.plan.sourceSha ||
    !/^sha256:[a-f0-9]{64}$/.test(providerEvidenceClaim.queryReceiptDigest)
  )
    fail(
      'providerEvidenceClaim does not bind the expected provider, cohort, source, and query receipt',
    );
  if (outcome === 'reported_success')
    return {
      platform,
      outcome,
      providerEvidenceClaim,
    };
  if (outcome === 'reported_absent')
    return {
      platform,
      outcome,
      providerEvidenceClaim,
      recoveryAction: text(value.recoveryAction, 'recoveryAction'),
    };
  // `unknown`: the platform's job ran and its outcome is unresolved (the
  // provider effect may already have happened). `not_attempted`: the job
  // never ran, so no provider effect was attempted. They are distinct claims
  // because the verifier discloses them differently (#1774).
  if (outcome === 'unknown' || outcome === 'not_attempted')
    return {
      platform,
      outcome,
      providerEvidenceClaim,
      recoveryAction: text(value.recoveryAction, 'recoveryAction'),
    };
  fail('promotion outcome is invalid');
}
/**
 * Validates provider claims and their platform coverage. A per-platform
 * promotion state carries at most one claim (`coverage: 'one'`); a
 * verification candidate carries exactly one claim per required platform
 * (`coverage: 'all'`), whatever each claim's outcome.
 */
function receipts(a, values, coverage) {
  if (!Array.isArray(values)) fail('promotionReceipts are invalid');
  const seen = new Set();
  const rs = values.map((v) => {
    const r = receipt(a, v);
    if (seen.has(r.platform))
      fail(`promotion receipts carry ${r.platform} more than once`);
    seen.add(r.platform);
    return r;
  });
  if (coverage === 'one' && rs.length > 1)
    fail('a per-platform promotion state carries at most one provider claim');
  if (
    coverage === 'all' &&
    canonicalJson([...seen].sort()) !== canonicalJson(a.plan.requiredPlatforms)
  )
    fail(
      'verification candidate must carry exactly one provider claim per required platform',
    );
  return rs;
}
function stateFor({
  admission: a,
  state,
  attempt,
  previousStateDigest,
  promotionReceipts,
}) {
  const base = {
    kind: 'station.release-cohort-state/v1',
    state,
    admission: a,
    admissionContentDigest: a.admissionContentDigest,
    attempt,
    previousStateDigest,
    promotionReceipts,
  };
  return { ...base, stateContentDigest: hash(base) };
}
function state(value) {
  if (
    value?.kind !== 'station.release-cohort-state/v1' ||
    value.state !== 'promotion_started'
  )
    fail(`transition does not accept state ${String(value?.state)}`);
  const a = admission(value.admission);
  if (
    value.admissionContentDigest !== a.admissionContentDigest ||
    !Number.isSafeInteger(value.attempt) ||
    value.attempt < 1
  )
    fail('state admission or attempt is invalid');
  if (
    (value.attempt === 1 && value.previousStateDigest !== null) ||
    (value.attempt > 1 && !SHA256.test(value.previousStateDigest ?? ''))
  )
    fail('state lineage is invalid');
  const rs = receipts(a, value.promotionReceipts, 'one');
  if (Object.hasOwn(value, 'reason') || Object.hasOwn(value, 'recoveryAction'))
    fail('promotion_started carries stale fields');
  return exact(
    value,
    stateFor({
      admission: a,
      state: value.state,
      attempt: value.attempt,
      previousStateDigest: value.previousStateDigest,
      promotionReceipts: rs,
    }),
    'state',
  );
}
export function beginPromotion(input) {
  if (input?.kind === 'station.release-cohort-admission/v1') {
    const a = admission(input);
    return stateFor({
      admission: a,
      state: 'promotion_started',
      attempt: 1,
      previousStateDigest: null,
      promotionReceipts: [],
    });
  }
  fail('only a fresh staged admission may begin structural promotion claims');
}
/**
 * Records one platform's provider claim on a fresh per-platform state. Each
 * platform's publishing job begins its own state from the admission, so a
 * state never carries another platform's claim and no platform's outcome can
 * withhold another's (#1774).
 */
export function recordProviderPromotion(input, raw) {
  const s = state(input);
  if (s.promotionReceipts.length)
    fail('a per-platform promotion state already carries its provider claim');
  const r = receipt(s.admission, raw);
  return stateFor({ ...s, promotionReceipts: [r] });
}
/**
 * Joins one promotion state per required platform into the verification
 * candidate. Every platform's claim is carried whatever its outcome; the
 * candidate exists only when at least one platform reported success, so the
 * protected verifier has a provider effect to observe.
 */
/**
 * The disclosed state of a platform that did not report success, derived
 * from what its job left behind rather than from a name (#1774):
 * NOT_PUBLISHED only when no provider effect was attempted (the job never
 * ran); NOT_VERIFIED whenever the job ran and its outcome is unresolved,
 * because the effect precedes the claim step and may already be served.
 * Structural: it names what is not known, never what was verified.
 */
export function unshippedState(claimOutcome, jobResult) {
  if (claimOutcome === 'not_attempted') return 'NOT_PUBLISHED';
  if (claimOutcome === 'absent' && jobResult === 'skipped')
    return 'NOT_PUBLISHED';
  return 'NOT_VERIFIED';
}
/** Persist the claims for one desktop publication in one atomic file. */
export function groupDesktopPromotionStates(inputs) {
  const states = inputs.map((value) => state(value));
  const claims = states.map((value) => value.promotionReceipts[0]);
  if (
    states.length < 2 ||
    states.some(
      (value) =>
        value.promotionReceipts.length !== 1 ||
        value.admissionContentDigest !== states[0].admissionContentDigest,
    ) ||
    canonicalJson(claims.map((claim) => claim.platform).sort()) !==
      canonicalJson(
        states[0].admission.plan.requiredPlatforms.filter(
          (p) => p !== 'android',
        ),
      ) ||
    claims.some((claim) => claim.outcome !== claims[0].outcome)
  ) {
    fail('desktop promotion states must bind one admission and shared outcome');
  }
  return states.sort((a, b) =>
    a.promotionReceipts[0].platform.localeCompare(
      b.promotionReceipts[0].platform,
    ),
  );
}

export function finalizeCohort(inputs) {
  const values = (Array.isArray(inputs) ? inputs : [inputs]).flat();
  if (!values.length)
    fail('finalize requires one promotion state per required platform');
  const states = values.map((value) => state(value));
  const a = states[0].admission;
  const claims = states.map((s) => {
    if (s.admissionContentDigest !== a.admissionContentDigest)
      fail('promotion states do not bind one admission');
    if (s.promotionReceipts.length !== 1)
      fail('every promotion state must carry exactly one provider claim');
    return s.promotionReceipts[0];
  });
  return verificationCandidateFor(a, claims);
}
function verificationCandidateFor(a, providerClaims) {
  // Platform order is canonical so the joined candidate's digest does not
  // depend on which platform's state was listed first.
  const claims = receipts(a, providerClaims, 'all').sort((x, y) =>
    x.platform < y.platform ? -1 : x.platform > y.platform ? 1 : 0,
  );
  if (!claims.some((claim) => claim.outcome === 'reported_success'))
    fail(
      'verification candidate requires at least one reported-success provider claim',
    );
  const base = {
    kind: 'station.release-cohort-verification-candidate/v1',
    state: 'ready_for_verification',
    admission: a,
    admissionContentDigest: a.admissionContentDigest,
    cohortId: a.plan.cohortId,
    sourceSha: a.plan.sourceSha,
    workflowRunId: a.plan.workflowRunId,
    versionIdentities: a.plan.versionIdentities,
    stageClaims: a.stageReceipts,
    providerClaims: claims,
  };
  return { ...base, candidateContentDigest: hash(base) };
}
/**
 * Parses the structural candidate without granting it release authority.
 * The protected verifier independently observes every external claim before
 * it may emit a final receipt.
 */
export function parseVerificationCandidate(value) {
  if (
    value?.kind !== 'station.release-cohort-verification-candidate/v1' ||
    value?.state !== 'ready_for_verification'
  ) {
    fail('verification candidate must be ready_for_verification');
  }
  const a = admission(value.admission);
  if (
    value.admissionContentDigest !== a.admissionContentDigest ||
    value.cohortId !== a.plan.cohortId ||
    value.sourceSha !== a.plan.sourceSha ||
    value.workflowRunId !== a.plan.workflowRunId ||
    canonicalJson(value.versionIdentities) !==
      canonicalJson(a.plan.versionIdentities) ||
    canonicalJson(value.stageClaims) !== canonicalJson(a.stageReceipts)
  ) {
    fail('verification candidate does not bind its admitted cohort');
  }
  return exact(
    value,
    verificationCandidateFor(a, value.providerClaims),
    'verification candidate',
  );
}
const json = (path) => JSON.parse(readFileSync(resolve(path), 'utf8'));
const stageInput = (value) => ({
  ...value,
  artifacts: value.artifacts?.map((a) => ({
    name: a.name,
    bytes: readFileSync(text(a.path, 'artifact.path')),
  })),
});
const downloaded = (value) =>
  Object.fromEntries(
    Object.entries(value).map(([platform, entries]) => [
      platform,
      Object.fromEntries(
        Object.entries(entries).map(([name, entry]) => [
          name,
          readFileSync(text(entry.path, 'artifact.path')),
        ]),
      ),
    ]),
  );
export function main(argv = process.argv.slice(2)) {
  const [cmd, ...paths] = argv;
  let result;
  if (cmd === 'plan' && paths.length === 1)
    result = createCohortPlan(json(paths[0]));
  else if (cmd === 'stage-receipt' && paths.length === 2)
    result = createStageReceipt(json(paths[0]), stageInput(json(paths[1])));
  else if (cmd === 'admit' && paths.length >= 3)
    result = admitCohort(
      json(paths[0]),
      paths.slice(2).map(json),
      downloaded(json(paths[1])),
    );
  else if (cmd === 'begin-promotion' && paths.length === 1)
    result = beginPromotion(json(paths[0]));
  else if (cmd === 'promotion-receipt' && paths.length === 2)
    result = recordProviderPromotion(json(paths[0]), json(paths[1]));
  else if (cmd === 'group-desktop-states' && [2, 3].includes(paths.length))
    result = groupDesktopPromotionStates(paths.map(json));
  else if (cmd === 'finalize' && paths.length >= 1)
    result = finalizeCohort(paths.map(json));
  else
    fail(
      'usage: release-cohort.mjs <plan|stage-receipt|admit|begin-promotion|promotion-receipt|group-desktop-states|finalize> ...',
    );
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result;
}
if (invokedDirectly(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
