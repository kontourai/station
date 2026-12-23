#!/usr/bin/env node
import { spawnSync as defaultSpawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSyncBounded } from './lib/bounded-capture.mjs';
import { LINUX_DOWNLOADS, LINUX_IMAGE } from './lib/linux-nightly.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import {
  NIGHTLY_BUILDS_PER_DAY,
  nightlyVersion,
} from './lib/nightly-build-identity.mjs';
import { verifyTauriUpdaterSignature } from './lib/tauri-updater-signature.mjs';
import {
  assertWindowsNightlyManifest,
  assertWindowsNightlyReceipt,
  desktopPublishedAssetName,
} from './lib/windows-nightly.mjs';
import {
  canonicalJson,
  createArtifactRecord,
  parseVerificationCandidate,
  unshippedState,
} from './release-cohort.mjs';

const REPOSITORY = 'kontourai/station';
/** The publishing phase: runs this verifier and signs the final receipt. */
const NIGHTLY_WORKFLOW = `${REPOSITORY}/.github/workflows/nightly-native-cohort.yml`;
/**
 * The staging phase (#1453): builds and attests every staged artifact byte
 * before the full-regression receipt exists, so staged-bytes provenance is
 * signed by this workflow identity, never by the publishing phase.
 */
const NIGHTLY_STAGE_WORKFLOW = `${REPOSITORY}/.github/workflows/nightly-native-stage.yml`;
const NIGHTLY_SOURCE_REF = 'refs/heads/main';
const NIGHTLY_CERT_IDENTITY = `https://github.com/${NIGHTLY_STAGE_WORKFLOW}@${NIGHTLY_SOURCE_REF}`;
const OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const SHA256 = /^[a-f0-9]{64}$/;
const PLAY_ADAPTER = resolve(
  dirname(fileURLToPath(import.meta.url)),
  'query-google-play-release.mjs',
);
// How long the protected verifier waits for the Play readback adapter; the
// adapter's own worst case (READBACK_WORST_CASE_MS) must leave headroom.
export const PLAY_ADAPTER_LIMIT_MS = 90_000;
const MACOS_NIGHTLY_ASSETS = Object.freeze([
  'latest.json',
  'station-nightly-desktop-macos-aarch64.app.tar.gz',
  'station-nightly-desktop-macos-aarch64.app.tar.gz.sig',
  'station-nightly-desktop-macos-aarch64.dmg',
]);
const fail = (message) => {
  throw new Error(`release cohort verification failed: ${message}`);
};
const plain = (value) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;
const digest = (value) =>
  `sha256:${createHash('sha256').update(canonicalJson(value)).digest('hex')}`;
const text = (value, label) => {
  if (typeof value !== 'string' || !value) fail(`${label} is invalid`);
  return value;
};
const iso = (value) => {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value)))
    fail('observation timestamp is invalid');
  return value;
};

/**
 * The adapter's stderr lines (phases, attempts and HTTP statuses only, by the
 * adapter's own rule), for a message about a run that never reported back.
 */
const stderrLines = (result) =>
  String(result?.stderr ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

function output(result, label) {
  if (result?.error) fail(`${label} could not start: ${result.error.message}`);
  if (result?.status !== 0 || result?.signal)
    fail(`${label} did not succeed: ${String(result?.stderr ?? '').trim()}`);
  return String(result.stdout ?? '');
}
function jsonOutput(result, label) {
  const raw = output(result, label);
  try {
    return JSON.parse(raw);
  } catch {
    fail(`${label} returned malformed JSON`);
  }
}
/**
 * The workflow half of a verified certificate SAN
 * (`https://github.com/<owner>/<repo>/<workflow path>@<ref>`). The SAN was
 * already matched against the expected identity, so this can only ever name
 * the staging workflow; it is read from the certificate rather than restated
 * so the receipt carries what was verified, and it fails closed if the SAN
 * ever stops having the shape the strip expects.
 */
export function signerWorkflowOf(subjectAlternativeName) {
  const prefix = 'https://github.com/';
  const suffix = `@${NIGHTLY_SOURCE_REF}`;
  if (
    typeof subjectAlternativeName !== 'string' ||
    !subjectAlternativeName.startsWith(prefix) ||
    !subjectAlternativeName.endsWith(suffix)
  )
    fail('attestation certificate identity is not a main-ref workflow');
  return subjectAlternativeName.slice(prefix.length, -suffix.length);
}

export function ghAttestationArgs(path, sourceSha) {
  return [
    'attestation',
    'verify',
    path,
    '--repo',
    REPOSITORY,
    '--source-ref',
    NIGHTLY_SOURCE_REF,
    '--source-digest',
    sourceSha,
    '--cert-identity',
    NIGHTLY_CERT_IDENTITY,
    '--cert-oidc-issuer',
    OIDC_ISSUER,
    '--deny-self-hosted-runners',
    '--format',
    'json',
  ];
}

/** Parses only authenticated certificate facts and the verified subject. */
export function parseVerifiedAttestation(
  entries,
  record,
  sourceSha,
  workflowRunId,
  now,
) {
  if (!Array.isArray(entries) || entries.length < 1)
    fail('attestation verifier returned no entries');
  const matching = entries.filter((entry) => {
    const result = entry?.verificationResult;
    const certificate = result?.signature?.certificate;
    const subjects = result?.statement?.subject;
    const timestamps = result?.verifiedTimestamps;
    if (
      !plain(certificate) ||
      !Array.isArray(subjects) ||
      !Array.isArray(timestamps) ||
      timestamps.length < 1
    )
      return false;
    const invocation = certificate.runInvocationURI;
    const invocationPattern = new RegExp(
      `^https://github\\.com/${REPOSITORY}/actions/runs/${workflowRunId}(?:/attempts/[1-9][0-9]*)?$`,
    );
    const certificateMatches =
      certificate.subjectAlternativeName === NIGHTLY_CERT_IDENTITY &&
      typeof certificate.certificateIssuer === 'string' &&
      certificate.certificateIssuer &&
      certificate.issuer === OIDC_ISSUER &&
      invocationPattern.test(invocation ?? '');
    const timestampsMatch = timestamps.every(
      (timestamp) =>
        plain(timestamp) &&
        canonicalJson(Object.keys(timestamp).sort()) ===
          canonicalJson(['timestamp', 'type', 'uri']) &&
        typeof timestamp.type === 'string' &&
        timestamp.type &&
        typeof timestamp.uri === 'string' &&
        timestamp.uri &&
        typeof timestamp.timestamp === 'string' &&
        !Number.isNaN(Date.parse(timestamp.timestamp)) &&
        Date.parse(timestamp.timestamp) <= now.getTime() + 5_000 &&
        Date.parse(timestamp.timestamp) >= now.getTime() - 24 * 60 * 60_000,
    );
    const subjectMatches = subjects.filter(
      (subject) =>
        plain(subject) &&
        plain(subject.digest) &&
        subject.digest.sha256 === record.sha256,
    );
    return certificateMatches && timestampsMatch && subjectMatches.length === 1;
  });
  if (matching.length !== 1)
    fail(
      'attestation did not contain exactly one authenticated subject for staged bytes',
    );
  const entry = matching[0];
  return {
    repository: REPOSITORY,
    // Read from the verified certificate rather than restated from the
    // constant the match above was made against.
    signerWorkflow: signerWorkflowOf(
      entry.verificationResult.signature.certificate.subjectAlternativeName,
    ),
    sourceRef: NIGHTLY_SOURCE_REF,
    sourceSha,
    oidcIssuer: OIDC_ISSUER,
    certificateIssuer:
      entry.verificationResult.signature.certificate.certificateIssuer,
    authenticatedWorkflowRunId: workflowRunId,
    runInvocationURI:
      entry.verificationResult.signature.certificate.runInvocationURI,
    subjectDigest: `sha256:${record.sha256}`,
    bundleDigest: digest(entry.attestation),
    verifiedTimestamps: entry.verificationResult.verifiedTimestamps,
    verifiedTimestampDigest: digest(
      entry.verificationResult.verifiedTimestamps,
    ),
  };
}

const PLATFORM_PROVIDER = Object.freeze({
  android: 'google-play',
  linux: 'github-releases',
  macos: 'github-releases',
  windows: 'github-releases',
});

/**
 * The platforms whose own publishing job recorded a reported-success provider
 * claim. Only these have a provider effect for the protected verifier to
 * observe; every other required platform is disclosed as NOT_PUBLISHED in the
 * final receipt rather than verified or withheld (#1774).
 */
export function shippedPlatforms(candidate) {
  const claims = candidate.providerClaims;
  if (!Array.isArray(claims)) fail('candidate provider claims are malformed');
  const shipped = claims
    .filter((claim) => claim.outcome === 'reported_success')
    .map((claim) => claim.platform);
  if (!shipped.length)
    fail('candidate has no reported-success provider claim to verify');
  return shipped;
}

/**
 * Per-platform outcome for the final receipt. A shipped platform is
 * `complete` only when its provider observation is present. An unshipped
 * platform never carries a provider observation and is disclosed from its
 * own claim: `NOT_PUBLISHED` when its job never attempted a provider effect,
 * `NOT_VERIFIED` when the job ran and the outcome is unresolved — the
 * effect precedes the claim step, so it may already be live (#1774).
 */
export function finalPlatformStates(candidate, providers) {
  const shipped = shippedPlatforms(candidate);
  const observed = providers.map((provider) => provider?.provider);
  /** @type {Record<string, Record<string, string>>} */
  const platforms = {};
  for (const platform of candidate.admission.plan.requiredPlatforms) {
    const claim = candidate.providerClaims.find(
      (entry) => entry.platform === platform,
    );
    if (!claim) fail(`candidate carries no ${platform} provider claim`);
    const provider = PLATFORM_PROVIDER[platform];
    if (!provider) fail(`no provider is bound for ${platform}`);
    const observations = observed.filter((name) => name === provider).length;
    if (shipped.includes(platform)) {
      if (observations !== 1)
        fail(`${platform} reported success but ${provider} was not observed`);
      platforms[platform] = {
        state: 'complete',
        provider,
        claimDigest: digest(claim),
      };
    } else {
      if (observations !== 0)
        fail(`${platform} did not report success but ${provider} was observed`);
      const state = unshippedState(claim.outcome);
      platforms[platform] = {
        state,
        outcome: claim.outcome,
        reason: `${platform} provider outcome ${claim.outcome}: ${claim.providerEvidenceClaim.immutableReference}${state === 'NOT_VERIFIED' ? ' (the provider effect may already be live)' : ''}`,
        claimDigest: digest(claim),
      };
    }
  }
  return {
    platforms,
    state:
      shipped.length === candidate.admission.plan.requiredPlatforms.length
        ? 'complete'
        : 'partial',
  };
}

/**
 * Resolves and byte-verifies the staged artifacts of every shipped platform.
 * The input is exactly what `release-cohort-workflow.mjs artifact-input`
 * writes — the admission reader shape `{ <platform>: { <name>: { path } } }`
 * that admission itself consumes, with no transport wrapper. The workflow
 * hands over every admitted platform's group; groups for unshipped platforms
 * are neither verified nor listed in the receipt, and a group for a platform
 * the cohort never admitted is refused.
 */
export function requiredArtifactPaths(candidate, input, shipped) {
  if (!plain(input)) fail('artifact input is malformed');
  const groups = input;
  for (const platform of Object.keys(groups))
    if (!candidate.admission.plan.requiredPlatforms.includes(platform))
      fail(`artifact input names unadmitted platform ${platform}`);
  const result = [];
  for (const stage of candidate.stageClaims) {
    if (!shipped.includes(stage.platform)) continue;
    const values = groups[stage.platform];
    if (!plain(values)) fail(`artifact input has no ${stage.platform} group`);
    const expected = stage.artifacts.map((record) => record.name).sort();
    if (canonicalJson(Object.keys(values).sort()) !== canonicalJson(expected))
      fail(
        `artifact input does not exactly match staged ${stage.platform} assets`,
      );
    for (const record of stage.artifacts) {
      const entry = values[record.name];
      if (!plain(entry))
        fail(`artifact entry ${stage.platform}/${record.name} is invalid`);
      const path = text(
        entry.path,
        `artifact path ${stage.platform}/${record.name}`,
      );
      const bytes = readFileSync(resolve(path));
      const actual = createArtifactRecord({ name: record.name, bytes });
      if (canonicalJson(actual) !== canonicalJson(record))
        fail(`artifact bytes drifted for ${stage.platform}/${record.name}`);
      result.push({ platform: stage.platform, record, path: resolve(path) });
    }
  }
  const android = candidate.stageClaims.find(
    (stage) => stage.platform === 'android',
  );
  const macos = candidate.stageClaims.find(
    (stage) => stage.platform === 'macos',
  );
  if (shipped.includes('android')) {
    if (!android) fail('Android delivery inventory is missing');
    if (
      android.artifacts.length !== 1 ||
      !android.artifacts[0].name.endsWith('.aab')
    ) {
      fail('Android delivery inventory must contain exactly one AAB');
    }
  }
  if (
    shipped.includes('macos') &&
    (!macos ||
      canonicalJson(macos.artifacts.map((record) => record.name).sort()) !==
        canonicalJson(MACOS_NIGHTLY_ASSETS))
  ) {
    fail('macOS delivery inventory does not exactly match the Nightly assets');
  }
  if (shipped.includes('linux')) {
    const linux = candidate.stageClaims.find(
      (stage) => stage.platform === 'linux',
    );
    if (
      !linux ||
      canonicalJson(linux.artifacts.map((record) => record.name).sort()) !==
        canonicalJson(LINUX_DOWNLOADS)
    )
      fail('Linux delivery inventory differs from the Nightly assets');
  }
  if (shipped.includes('windows')) {
    const windows = candidate.stageClaims.find(
      (stage) => stage.platform === 'windows',
    );
    const expected = [
      'station-nightly-desktop-windows-x86_64-setup.exe',
      'station-nightly-desktop-windows-x86_64-setup.exe.sig',
      'windows-build-receipt.json',
    ];
    if (
      !windows ||
      canonicalJson(windows.artifacts.map((record) => record.name).sort()) !==
        canonicalJson(expected)
    )
      fail('Windows delivery inventory differs from the Nightly assets');
  }
  return result;
}

export function assertNightlyVersionRelationship(identities) {
  const version = identities?.android?.versionName;
  const match =
    /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)-nightly\.(0|[1-9][0-9]*)(?:\.([1-9][0-9]*))?$/.exec(
      version ?? '',
    );
  const androidCode = identities?.android?.versionCode;
  const day = Math.floor(androidCode / NIGHTLY_BUILDS_PER_DAY);
  const build = match?.[2] === undefined ? 0 : Number(match[2]);
  const base = version?.split('-nightly.')[0];
  const date = new Date(Date.UTC(2020, 0, 1) + day * 86_400_000);
  const legacyVersion = `${base}-nightly.${day}${build === 0 ? '' : `.${build}`}`;
  const desktopCode = Number(identities?.desktop?.bundleVersion);
  if (
    !match ||
    !Number.isSafeInteger(day) ||
    !Number.isSafeInteger(build) ||
    build < 0 ||
    build >= NIGHTLY_BUILDS_PER_DAY ||
    identities?.desktop?.version !== version ||
    !Number.isSafeInteger(androidCode) ||
    !Number.isSafeInteger(desktopCode) ||
    desktopCode !== androidCode ||
    (version !== legacyVersion &&
      version !== nightlyVersion(base, date, build)) ||
    androidCode % NIGHTLY_BUILDS_PER_DAY !== build
  ) {
    fail(
      'Nightly Android/macOS version identities do not share one nightly-build identity',
    );
  }
  return {
    day,
    build,
    androidVersionCode: androidCode,
    desktopBundleVersion: desktopCode,
  };
}

export function parseAndroidManifestIdentity(manifest) {
  if (typeof manifest !== 'string')
    fail('bundletool manifest output is invalid');
  const packageName = /\bpackage="([^"]+)"/.exec(manifest)?.[1];
  const versionCode = /\bandroid:versionCode="([0-9]+)"/.exec(manifest)?.[1];
  const versionName = /\bandroid:versionName="([^"]+)"/.exec(manifest)?.[1];
  if (!packageName || !versionCode || !versionName)
    fail('bundletool manifest lacks package/version identity');
  return { packageName, versionCode: Number(versionCode), versionName };
}
export function verifyAndroidAabIdentity(
  path,
  identity,
  bundletool,
  run = defaultSpawnSync,
) {
  const outputText = output(
    run(
      'java',
      [
        '-jar',
        bundletool.bundletoolPath,
        'dump',
        'manifest',
        `--bundle=${path}`,
      ],
      {
        encoding: 'utf8',
        shell: false,
        windowsHide: true,
        timeout: 60_000,
      },
    ),
    'bundletool Android identity verification',
  );
  const observed = parseAndroidManifestIdentity(outputText);
  if (canonicalJson(observed) !== canonicalJson(identity))
    fail('AAB manifest identity does not match the candidate');
  return observed;
}

export function parseMacosInfoPlist(json) {
  let value;
  try {
    value = JSON.parse(json);
  } catch {
    fail('macOS Info.plist is not valid JSON');
  }
  if (
    !plain(value) ||
    typeof value.CFBundleIdentifier !== 'string' ||
    typeof value.CFBundleShortVersionString !== 'string' ||
    typeof value.CFBundleVersion !== 'string'
  ) {
    fail('macOS Info.plist lacks required string identity fields');
  }
  return {
    CFBundleIdentifier: value.CFBundleIdentifier,
    CFBundleShortVersionString: value.CFBundleShortVersionString,
    CFBundleVersion: value.CFBundleVersion,
  };
}
export function verifyMacosArchive(
  path,
  identity,
  { run = defaultSpawnSync, platform = process.platform } = {},
) {
  if (platform !== 'darwin')
    fail(
      'macOS archive verification requires a protected macOS verifier runner',
    );
  const listing = output(
    run('tar', ['-tzf', path], {
      // The shipped bundle lists ~7 MiB of paths and ~10 MiB of metadata.
      maxBuffer: 32 * 1024 * 1024,
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
      timeout: 60_000,
    }),
    'tar archive listing',
  )
    .split('\n')
    .filter(Boolean);
  const verbose = output(
    run('tar', ['-tvzf', path], {
      maxBuffer: 32 * 1024 * 1024,
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
      timeout: 60_000,
    }),
    'tar archive metadata listing',
  )
    .split('\n')
    .filter(Boolean);
  if (
    !listing.length ||
    listing.some(
      (entry) =>
        entry.startsWith('/') ||
        entry.split('/').includes('..') ||
        entry.includes('\\'),
    ) ||
    verbose.some((line) => ['l', 'h'].includes(line[0]))
  ) {
    fail('macOS updater archive has unsafe, symlink, or hardlink paths');
  }
  const plists = listing.filter((entry) =>
    entry.endsWith('.app/Contents/Info.plist'),
  );
  if (plists.length !== 1)
    fail('macOS updater archive must contain exactly one app Info.plist');
  const plist = output(
    run('tar', ['-xOzf', path, '--', plists[0]], {
      encoding: 'buffer',
      shell: false,
      windowsHide: true,
      timeout: 60_000,
    }),
    'tar Info.plist stdout extraction',
  );
  if (!plist.trim()) fail('macOS updater archive Info.plist is empty');
  const parsed = parseMacosInfoPlist(
    output(
      run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], {
        encoding: 'utf8',
        input: plist,
        shell: false,
        windowsHide: true,
        timeout: 30_000,
      }),
      'plutil Info.plist conversion',
    ),
  );
  if (
    parsed.CFBundleIdentifier !== 'io.kontourai.station.nightly' ||
    parsed.CFBundleShortVersionString !== identity.version ||
    parsed.CFBundleVersion !== identity.bundleVersion
  ) {
    fail('macOS updater archive Info.plist does not match the candidate');
  }
}

export function parseGithubTagReference(reference, tag, sourceSha) {
  if (
    !plain(reference) ||
    reference.ref !== `refs/tags/${tag}` ||
    !plain(reference.object) ||
    reference.object.type !== 'commit' ||
    reference.object.sha !== sourceSha
  ) {
    fail('GitHub tag does not resolve to the exact cohort source SHA');
  }
  return {
    ref: reference.ref,
    objectType: reference.object.type,
    sourceSha: reference.object.sha,
  };
}

export function parseLatestUpdaterManifest(bytes, identity, signatureBytes) {
  let manifest;
  try {
    manifest = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    fail('latest.json is not valid JSON');
  }
  const platform = manifest?.platforms?.['darwin-aarch64'];
  const assetName = identity.windows
    ? desktopPublishedAssetName(
        'station-nightly-desktop-macos-aarch64.app.tar.gz',
        identity.version,
      )
    : 'station-nightly-desktop-macos-aarch64.app.tar.gz';
  const expectedUrl = `https://github.com/${REPOSITORY}/releases/download/${identity.releaseTag}/${assetName}`;
  if (
    !plain(manifest) ||
    manifest.version !== identity.version ||
    !plain(platform) ||
    platform.url !== expectedUrl ||
    typeof platform.signature !== 'string' ||
    platform.signature.trim() !==
      Buffer.from(signatureBytes).toString('utf8').trim()
  ) {
    fail(
      'latest.json does not bind the expected Nightly updater asset identity',
    );
  }
  return {
    version: manifest.version,
    url: platform.url,
    signatureDigest: `sha256:${createHash('sha256').update(signatureBytes).digest('hex')}`,
  };
}

export function parseGithubReleaseObservation(
  release,
  identity,
  records,
  tag,
  now,
) {
  if (!plain(release) || !Array.isArray(release.assets))
    fail('GitHub release response is malformed');
  if (
    release.tag_name !== identity.releaseTag ||
    release.draft !== false ||
    release.prerelease !== true ||
    !Number.isSafeInteger(release.id) ||
    release.id < 1 ||
    typeof release.url !== 'string' ||
    !release.url
  ) {
    fail('GitHub release does not bind the expected rolling tag');
  }
  if (
    typeof release.published_at !== 'string' ||
    Number.isNaN(Date.parse(release.published_at)) ||
    Date.parse(release.published_at) > now.getTime()
  ) {
    fail(
      'GitHub release published_at is missing, malformed, or from the future',
    );
  }
  if (
    canonicalJson(release.assets.map((asset) => asset?.name).sort()) !==
    canonicalJson(
      identity.windows
        ? [...new Set(release.assets.map((asset) => asset?.name))].sort()
        : MACOS_NIGHTLY_ASSETS,
    )
  ) {
    fail(
      'GitHub release assets do not exactly match the Nightly delivery inventory',
    );
  }
  const assets = [];
  for (const record of records) {
    const publishedName =
      identity.windows && record.name !== 'windows-build-receipt.json'
        ? desktopPublishedAssetName(record.name, identity.version)
        : record.name;
    const matches = release.assets.filter(
      (asset) => plain(asset) && asset.name === publishedName,
    );
    if (matches.length !== 1)
      fail(`GitHub release asset ${record.name} is missing or duplicated`);
    const asset = matches[0];
    if (
      !Number.isSafeInteger(asset.id) ||
      asset.id < 1 ||
      asset.size !== record.size ||
      asset.digest !== `sha256:${record.sha256}` ||
      typeof asset.url !== 'string' ||
      !asset.url ||
      typeof asset.browser_download_url !== 'string' ||
      !asset.browser_download_url
    ) {
      fail(`GitHub release asset ${record.name} does not match staged bytes`);
    }
    assets.push({
      id: asset.id,
      name: asset.name,
      size: asset.size,
      digest: asset.digest,
      apiUrl: asset.url,
      downloadUrl: asset.browser_download_url,
    });
  }
  return {
    provider: 'github-releases',
    observedAt: iso(now.toISOString()),
    immutableReference: `github-release:${release.id}`,
    requested: {
      tag: identity.releaseTag,
      sourceSha: identity.sourceSha,
      version: identity.version,
      bundleVersion: identity.bundleVersion,
    },
    observed: {
      id: release.id,
      apiUrl: release.url,
      tag: release.tag_name,
      targetCommitish: release.target_commitish ?? null,
      tagReference: tag,
      publishedAt: release.published_at,
      assets,
    },
    rawResponseDigest: digest(release),
  };
}

function ghReleaseArgs(tag) {
  return [
    'api',
    `repos/${REPOSITORY}/releases/tags/${encodeURIComponent(tag)}`,
    '--method',
    'GET',
  ];
}
function ghTagArgs(tag) {
  return [
    'api',
    `repos/${REPOSITORY}/git/ref/tags/${encodeURIComponent(tag)}`,
    '--method',
    'GET',
  ];
}
/**
 * Reads the rolling desktop release and its tag from GitHub and binds them to
 * the cohort. `gh api` prints the whole response, and the rolling release
 * lists every versioned asset it was ever given (about 1.7 KiB of JSON each),
 * so the response grows with every Nightly and passed `spawnSync`'s 1 MiB
 * default at 614 assets.
 */
export function observeGithubDesktopRelease(
  identity,
  records,
  { run = defaultSpawnSync, now = () => new Date() } = {},
) {
  const query = (args, label) =>
    jsonOutput(
      spawnSyncBounded(
        'gh',
        args,
        { encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 },
        { run },
      ),
      label,
    );
  const githubTag = parseGithubTagReference(
    query(ghTagArgs(identity.releaseTag), 'gh api tag query'),
    identity.releaseTag,
    identity.sourceSha,
  );
  return parseGithubReleaseObservation(
    query(ghReleaseArgs(identity.releaseTag), 'gh api release query'),
    identity,
    records,
    githubTag,
    now(),
  );
}
function validatePlayObservation(identity, value, aab, before, after) {
  if (
    !plain(value) ||
    value.provider !== 'google-play' ||
    typeof value.immutableReference !== 'string' ||
    !value.immutableReference ||
    typeof value.adapterVersion !== 'string' ||
    !value.adapterVersion.startsWith('google-auth-library/') ||
    typeof value.observedAt !== 'string' ||
    Number.isNaN(Date.parse(value.observedAt)) ||
    !plain(value.requested) ||
    !plain(value.observed) ||
    !/^sha256:[a-f0-9]{64}$/.test(value.rawResponseDigest ?? '')
  ) {
    fail('Google Play adapter returned malformed observation');
  }
  const requested = value.requested;
  const observed = value.observed;
  const observedAt = Date.parse(value.observedAt);
  if (
    observedAt > after.getTime() + 5_000 ||
    observedAt < before.getTime() - 5_000
  ) {
    fail(
      'Google Play observation is stale or outside the verifier clock bound',
    );
  }
  if (
    requested.packageName !== identity.packageName ||
    requested.track !== 'internal' ||
    requested.versionCode !== identity.versionCode ||
    requested.versionName !== identity.versionName ||
    requested.status !== 'completed' ||
    observed.packageName !== identity.packageName ||
    observed.track !== 'internal' ||
    observed.versionCode !== identity.versionCode ||
    observed.versionName !== identity.versionName ||
    observed.status !== 'completed'
  ) {
    fail(
      'Google Play adapter observation does not bind the requested identity',
    );
  }
  if (
    typeof observed.bundleSha256 !== 'string' ||
    !SHA256.test(observed.bundleSha256) ||
    observed.bundleSha256 !== aab.sha256
  ) {
    fail('Google Play bundle SHA-256 does not bind the staged AAB');
  }
  return value;
}
function ghVersion(runner) {
  return output(
    runner('gh', ['--version'], {
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
      timeout: 30_000,
    }),
    'gh --version',
  )
    .split('\n')[0]
    .trim();
}
function protectedVerifierToolVersions() {
  if (process.platform !== 'darwin')
    fail('protected release-cohort verification requires macOS');
  const bundletoolPath = process.env.STATION_BUNDLETOOL_PATH;
  const expectedBundletoolVersion = process.env.STATION_BUNDLETOOL_VERSION;
  if (!bundletoolPath || !expectedBundletoolVersion)
    fail('STATION_BUNDLETOOL_PATH and STATION_BUNDLETOOL_VERSION are required');
  const bundletool = output(
    defaultSpawnSync('java', ['-jar', bundletoolPath, 'version'], {
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
      timeout: 30_000,
    }),
    'bundletool prerequisite',
  )
    .trim()
    .split('\n')[0];
  const macos = output(
    defaultSpawnSync('sw_vers', ['-productVersion'], {
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
      timeout: 30_000,
    }),
    'macOS verifier prerequisite',
  ).trim();
  if (bundletool !== expectedBundletoolVersion || !macos)
    fail(
      'protected verifier prerequisite version does not match its protected identity',
    );
  return { bundletool, bundletoolPath, macos };
}
/**
 * Runs the Play readback adapter under PLAY_ADAPTER_LIMIT_MS. A run that hits
 * the limit is reported as unfinished with the adapter's stderr (its retry
 * lines); only a failure to start reports "could not start".
 */
export function observeGooglePlayAdapter(
  identity,
  runner,
  { limitMs = PLAY_ADAPTER_LIMIT_MS, adapter = PLAY_ADAPTER } = {},
) {
  const label = 'Google Play observation adapter';
  const result = runner(
    process.execPath,
    [adapter, 'query-json', canonicalJson(identity)],
    { encoding: 'utf8', shell: false, windowsHide: true, timeout: limitMs },
  );
  if (result?.error?.code === 'ETIMEDOUT') {
    const lines = stderrLines(result);
    fail(
      `${label} did not finish within ${limitMs} ms${lines.length ? `; its stderr:\n${lines.join('\n')}` : ''}`,
    );
  }
  return jsonOutput(result, label);
}
function verifyCandidateObservations(candidateInput, artifactInput) {
  const runner = defaultSpawnSync;
  const protectedTools = protectedVerifierToolVersions();
  const candidate = parseVerificationCandidate(candidateInput);
  if (
    candidate.admission.plan.channel !== 'nightly' ||
    candidate.versionIdentities.android.packageName !==
      'io.kontourai.station.nightly' ||
    candidate.versionIdentities.desktop.releaseTag !== 'nightly-desktop'
  )
    fail(
      'only Nightly identities match the protected verifier source identity',
    );
  assertNightlyVersionRelationship(candidate.versionIdentities);
  const shipped = shippedPlatforms(candidate);
  const paths = requiredArtifactPaths(candidate, artifactInput, shipped);
  const androidAab = paths.find((artifact) => artifact.platform === 'android');
  if (shipped.includes('android')) {
    if (!androidAab) fail('candidate is missing Android AAB delivery artifact');
    verifyAndroidAabIdentity(
      androidAab.path,
      candidate.versionIdentities.android,
      protectedTools,
    );
  }
  const artifacts = paths.map(({ platform, record, path }) => {
    const entries = jsonOutput(
      runner('gh', ghAttestationArgs(path, candidate.sourceSha), {
        encoding: 'utf8',
        shell: false,
        windowsHide: true,
        timeout: 60_000,
      }),
      `gh attestation verify ${basename(path)}`,
    );
    const attestationNow = new Date();
    return {
      platform,
      ...record,
      attestation: parseVerifiedAttestation(
        entries,
        record,
        candidate.sourceSha,
        candidate.workflowRunId,
        attestationNow,
      ),
    };
  });
  function verifyMacosPublication() {
    const macosRecords = candidate.stageClaims.find(
      (stage) => stage.platform === 'macos',
    )?.artifacts;
    if (!macosRecords) fail('candidate is missing macOS stage records');
    const macosPaths = new Map(
      paths
        .filter((artifact) => artifact.platform === 'macos')
        .map((artifact) => [artifact.record.name, artifact.path]),
    );
    const updaterPublicKeyFile = process.env.STATION_UPDATER_PUBLIC_KEY_FILE;
    if (typeof updaterPublicKeyFile !== 'string' || !updaterPublicKeyFile)
      fail(
        'STATION_UPDATER_PUBLIC_KEY_FILE is required on the protected verifier runner',
      );
    const updaterPath = macosPaths.get(
      'station-nightly-desktop-macos-aarch64.app.tar.gz',
    );
    const signaturePath = macosPaths.get(
      'station-nightly-desktop-macos-aarch64.app.tar.gz.sig',
    );
    if (!updaterPath || !signaturePath)
      fail('macOS updater/signature assets are missing');
    verifyTauriUpdaterSignature({
      updater: updaterPath,
      signature: signaturePath,
      updaterPublicKey: readFileSync(
        resolve(updaterPublicKeyFile),
        'utf8',
      ).trim(),
    });
    verifyMacosArchive(updaterPath, candidate.versionIdentities.desktop);
    const hasWindows =
      candidate.admission.plan.requiredPlatforms.includes('windows');
    const hasLinux =
      candidate.admission.plan.requiredPlatforms.includes('linux');
    if (hasLinux) {
      const linuxPaths = new Map(
        paths
          .filter((entry) => entry.platform === 'linux')
          .map((entry) => [entry.record.name, entry.path]),
      );
      const signature =
        linuxPaths.get(`${LINUX_IMAGE}.sig`) ?? fail('Linux signature missing');
      verifyTauriUpdaterSignature({
        updater: linuxPaths.get(LINUX_IMAGE) ?? fail('Linux AppImage missing'),
        signature,
        updaterPublicKey: readFileSync(
          resolve(updaterPublicKeyFile),
          'utf8',
        ).trim(),
      });
      const manifest = JSON.parse(
        readFileSync(macosPaths.get('latest.json'), 'utf8'),
      );
      const entry = manifest.platforms?.['linux-x86_64'];
      const name = desktopPublishedAssetName(
        LINUX_IMAGE,
        candidate.versionIdentities.desktop.version,
      );
      if (
        entry?.url !==
          `https://github.com/${REPOSITORY}/releases/download/nightly-desktop/${name}` ||
        entry.signature !== readFileSync(signature, 'utf8').trim()
      )
        fail('Linux updater manifest binding differs');
    }
    if (hasWindows) {
      const windowsPaths = new Map(
        paths
          .filter((entry) => entry.platform === 'windows')
          .map((entry) => [entry.record.name, entry.path]),
      );
      const installerName = 'station-nightly-desktop-windows-x86_64-setup.exe';
      const installer =
        windowsPaths.get(installerName) ?? fail('Windows installer missing');
      const signature =
        windowsPaths.get(`${installerName}.sig`) ??
        fail('Windows signature missing');
      const receipt = JSON.parse(
        readFileSync(
          windowsPaths.get('windows-build-receipt.json') ??
            fail('Windows signing receipt missing'),
          'utf8',
        ).replace(/^\uFEFF/, ''),
      );
      assertWindowsNightlyReceipt(
        receipt,
        {
          ...candidate.versionIdentities.desktop,
          sourceSha: candidate.sourceSha,
        },
        readFileSync(installer),
      );
      verifyTauriUpdaterSignature({
        updater: installer,
        signature,
        updaterPublicKey: readFileSync(
          resolve(updaterPublicKeyFile),
          'utf8',
        ).trim(),
      });
      const manifest = JSON.parse(
        readFileSync(macosPaths.get('latest.json'), 'utf8'),
      );
      assertWindowsNightlyManifest(
        manifest,
        candidate.versionIdentities.desktop.version,
        readFileSync(signature),
        hasLinux,
      );
    }
    parseLatestUpdaterManifest(
      readFileSync(
        macosPaths.get('latest.json') ?? fail('latest.json is missing'),
      ),
      { ...candidate.versionIdentities.desktop, windows: hasWindows },
      readFileSync(signaturePath),
    );
    return observeGithubDesktopRelease(
      {
        ...candidate.versionIdentities.desktop,
        sourceSha: candidate.sourceSha,
        windows: hasWindows,
      },
      [
        ...macosRecords,
        ...(hasLinux
          ? candidate.stageClaims.find((stage) => stage.platform === 'linux')
              .artifacts
          : []),
        ...(hasWindows
          ? candidate.stageClaims
              .find((stage) => stage.platform === 'windows')
              .artifacts.filter(
                (record) => record.name !== 'windows-build-receipt.json',
              )
          : []),
      ],
    );
  }
  const providers = [];
  if (shipped.includes('android')) {
    const playBefore = new Date();
    providers.push(
      validatePlayObservation(
        candidate.versionIdentities.android,
        observeGooglePlayAdapter(candidate.versionIdentities.android, runner),
        androidAab.record,
        playBefore,
        new Date(),
      ),
    );
  }
  if (
    candidate.admission.plan.requiredPlatforms.some(
      (platform) =>
        platform !== 'android' &&
        shipped.includes(platform) !== shipped.includes('macos'),
    )
  )
    fail('Desktop publication outcomes must agree');
  if (shipped.includes('macos')) providers.push(verifyMacosPublication());
  const { platforms, state } = finalPlatformStates(candidate, providers);
  return {
    candidate,
    artifacts,
    providers,
    platforms,
    state,
    observedAt: iso(new Date().toISOString()),
    gh: ghVersion(runner),
    protectedTools,
  };
}

const jsonFile = (path) => JSON.parse(readFileSync(resolve(path), 'utf8'));
async function main(argv = process.argv.slice(2)) {
  if (argv.length !== 3 || argv[0] !== 'verify-finalize')
    fail(
      'usage: verify-release-cohort.mjs verify-finalize <candidate.json> <artifacts.json>',
    );
  const observations = verifyCandidateObservations(
    jsonFile(argv[1]),
    jsonFile(argv[2]),
  );
  const play = observations.providers.find(
    (provider) => provider.provider === 'google-play',
  );
  const googleAuthLibrary = play ? play.adapterVersion : null;
  if (play && typeof googleAuthLibrary !== 'string')
    fail('Google Play adapter version is unavailable');
  // `state` and `platforms` are the verifier's derivation from which
  // providers it actually observed (#1774): `complete` when every required
  // platform was verified as published, `partial` when only a subset was and
  // the rest are disclosed as NOT_PUBLISHED with their own claim's reason.
  const base = {
    kind: 'station.release-cohort-final/v1',
    state: observations.state,
    candidateContentDigest: observations.candidate.candidateContentDigest,
    cohortId: observations.candidate.cohortId,
    sourceSha: observations.candidate.sourceSha,
    authenticatedWorkflowRunId: observations.candidate.workflowRunId,
    versionIdentities: observations.candidate.versionIdentities,
    platforms: observations.platforms,
    artifacts: observations.artifacts,
    providers: observations.providers,
    verifier: {
      workflowIdentity: `${NIGHTLY_WORKFLOW}@${NIGHTLY_SOURCE_REF}`,
      observedAt: observations.observedAt,
      toolVersions: {
        gh: observations.gh,
        googleAuthLibrary,
        ...observations.protectedTools,
        node: process.version,
      },
    },
  };
  const receipt = { ...base, finalContentDigest: digest(base) };
  process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
  return receipt;
}
if (invokedDirectly(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
