#!/usr/bin/env node
// Helpers for the portable server Nightly publication
// (.github/workflows/portable-nightly-publish.yml, #2675 slice E). Signing
// itself is scripts/ecosystem-manifest.mjs `create`; this file owns the
// Nightly identity and binds the ring-generic publication checks
// (scripts/lib/portable-publication.mjs) to the nightly ring:
//
//   version        --marketing-version X.Y.Z --version-code N
//   reservation    --cohort-plan P --source-sha S --run-id R  (GITHUB_OUTPUT lines)
//   locations      --repository owner/name --version V   (GITHUB_OUTPUT lines)
//   dry-run-keys   --out-dir D                  (ephemeral key + key table)
//   check-payload  --payload P --version V --source-sha S  (this run's Nightly)
//   check-archives --payload P --archives D     (local bytes are the signed ones)
//   verify         --manifest <file|https URL> --expected-payload P [--keys T]
//   verify-assets  --payload P                  (published bytes are the signed ones)
//   published      --repository owner/name --version V --source-sha S  (GITHUB_OUTPUT line)
//   not-regressing --candidate-version V --current <file|https URL> [--keys T]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  CHANNEL_VERSION,
  verifyReleaseManifest,
} from '../packages/shared/src/release-manifest.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import {
  MAX_ANDROID_VERSION_CODE,
  NIGHTLY_BUILDS_PER_DAY,
  nightlyVersion,
} from './lib/nightly-build-identity.mjs';
import {
  checkArchives,
  compareRingVersions,
  readManifest,
  assertNotRegressing as ringAssertNotRegressing,
  assertPayloadIdentity as ringAssertPayloadIdentity,
  createDryRunKeys as ringCreateDryRunKeys,
  isStaleRollingManifest as ringIsStaleRollingManifest,
  publicationLocations as ringPublicationLocations,
  verifyExpectedManifest as ringVerifyExpectedManifest,
  verifyManifestLocation,
  verifyPublishedAssets,
} from './lib/portable-publication.mjs';
import { PUBLIC_MANIFEST_POINTERS } from './lib/public-release-locations.mjs';
import { canonicalJson, createCohortPlan } from './release-cohort.mjs';

export {
  checkArchives,
  fetchBytes,
  ManifestMismatchError,
  PORTABLE_LAUNCHER_PROTOCOL,
  verifyPublishedAssets,
} from './lib/portable-publication.mjs';

const RING = 'nightly';
const DEFAULT_KEY_TABLE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../config/release-manifest-keys.json',
);
/** The pinned key id authorized for the nightly ring (config/release-manifest-keys.json). */
export const NIGHTLY_SIGNING_KEY_ID = 'station-portable-nightly-2026-09';
/** A key id no installer pins, so a dry-run envelope can never pass as real. */
export const DRY_RUN_SIGNING_KEY_ID = 'station-portable-nightly-dry-run';
/**
 * The rolling pointer release whose one manifest asset always names the
 * newest Nightly. The owner creates this release; the publication job refuses
 * to run without it rather than creating it. Both names come from
 * scripts/lib/public-release-locations.mjs.
 */
export const ROLLING_NIGHTLY_TAG = PUBLIC_MANIFEST_POINTERS.nightly.rollingTag;
export const NIGHTLY_MANIFEST_ASSET =
  PUBLIC_MANIFEST_POINTERS.nightly.manifestAsset;

const MARKETING_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const VERSION_CODE = /^[1-9]\d*$/;

/**
 * `X.Y.Z-nightly.<YYYYMMDD><NN>`: retain the installer's single numeric
 * suffix while showing the UTC date and two-digit reserved build index.
 */
export function portableNightlyVersion(marketingVersion, versionCode) {
  if (
    typeof marketingVersion !== 'string' ||
    !MARKETING_VERSION.test(marketingVersion)
  )
    throw new Error(
      `marketing version must be MAJOR.MINOR.PATCH, got ${String(marketingVersion)}`,
    );
  const code = String(versionCode ?? '');
  if (
    !VERSION_CODE.test(code) ||
    !Number.isSafeInteger(Number(code)) ||
    Number(code) > MAX_ANDROID_VERSION_CODE
  )
    throw new Error(
      `version code must be a positive integer, got ${String(versionCode)}`,
    );
  const day = Math.floor(Number(code) / NIGHTLY_BUILDS_PER_DAY);
  const build = Number(code) % NIGHTLY_BUILDS_PER_DAY;
  const date = new Date(Date.UTC(2020, 0, 1) + day * 86_400_000);
  const version = `${nightlyVersion(marketingVersion, date)}${String(build).padStart(2, '0')}`;
  if (!CHANNEL_VERSION[RING].test(version))
    throw new Error(`${version} is not a ${RING} release version`);
  return version;
}

/**
 * The version this run's native plan reserved, read from the plan artifact
 * rather than from the staging workflow's outputs. The plan must be in its
 * canonical content-bound form and name this Nightly's own source and run, so
 * a changed plan, or one from another run, is refused.
 */
export function reservedNightlyVersion(plan, { sourceSha, runId }) {
  if (canonicalJson(plan) !== canonicalJson(createCohortPlan(plan)))
    throw new Error('cohort plan is not its canonical content-bound form');
  if (plan.channel !== RING)
    throw new Error(`cohort plan is for ${plan.channel}, not ${RING}`);
  if (plan.sourceSha !== sourceSha)
    throw new Error(
      `cohort plan names source ${plan.sourceSha}, not ${String(sourceSha)}`,
    );
  if (plan.workflowRunId !== runId)
    throw new Error(
      `cohort plan belongs to run ${plan.workflowRunId}, not ${String(runId)}`,
    );
  const { android, desktop } = plan.versionIdentities;
  const versionCode = String(android.versionCode);
  if (desktop.bundleVersion !== versionCode)
    throw new Error(
      `cohort plan reserves ${versionCode} for Android but ${desktop.bundleVersion} for desktop`,
    );
  const marketingVersion = desktop.version.split('-')[0];
  portableNightlyVersion(marketingVersion, versionCode);
  return { marketingVersion, versionCode };
}

/** Negative, zero or positive as `left` orders before, with or after `right`. */
export function compareNightlyVersions(left, right) {
  return compareRingVersions(RING, left, right);
}

/** The versioned release, its asset base URL, and the rolling manifest URL. */
export function publicationLocations(repository, version) {
  return ringPublicationLocations(RING, repository, version);
}

/** A throwaway signing key and a key table that pins only it, for nightly. */
export function createDryRunKeys() {
  return ringCreateDryRunKeys(RING, DRY_RUN_SIGNING_KEY_ID);
}

/**
 * Verifies `envelope` against the pinned `keys` for the nightly ring and
 * requires its payload to be exactly `expectedPayload` (canonical bytes), so
 * a re-fetched manifest is the one this run signed, not merely a valid one.
 */
export function verifyExpectedManifest(envelope, keys, expectedPayload) {
  return ringVerifyExpectedManifest(RING, envelope, keys, expectedPayload);
}

/** True only for a validly signed rolling manifest older than `expectedPayload`. */
export function isStaleRollingManifest(error, expectedPayload) {
  return ringIsStaleRollingManifest(RING, error, expectedPayload);
}

/**
 * Refuses to replace the rolling manifest with one that is not strictly
 * newer (see scripts/lib/portable-publication.mjs).
 */
export function assertNotRegressing({ current, keys, candidateVersion }) {
  return ringAssertNotRegressing(RING, { current, keys, candidateVersion });
}

/**
 * The payload handed from the dry-run job is this run's Nightly: the nightly
 * ring, the planned version and tag, and the planned source SHA. Checked
 * before signing, so a substituted payload is refused before any release or
 * tag exists.
 */
export function assertPayloadIdentity(payload, { version, sourceSha }) {
  return ringAssertPayloadIdentity(
    RING,
    payload,
    { version, sourceSha },
    "this run's Nightly",
  );
}

/**
 * Whether this Nightly's server is already published. A rerun of the same run
 * asks before it builds the server again. False only when the versioned
 * release has no public manifest. Anything published under this version that
 * is not exactly this Nightly throws: a bad signature, another source, or
 * archives that are not the bytes the manifest signs.
 */
export async function alreadyPublished(
  { manifest, version, sourceSha, keys },
  options = {},
) {
  const envelope = await readManifest(manifest, {
    ...options,
    allowMissing: true,
  });
  if (envelope === null) return false;
  const payload = verifyReleaseManifest(envelope, keys, {
    expectedChannel: RING,
  });
  assertPayloadIdentity(payload, { version, sourceSha });
  await verifyPublishedAssets(payload, options);
  return true;
}

function readJson(path) {
  return JSON.parse(readFileSync(resolve(path), 'utf8'));
}

async function main(argv) {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      'marketing-version': { type: 'string' },
      'version-code': { type: 'string' },
      repository: { type: 'string' },
      version: { type: 'string' },
      'out-dir': { type: 'string' },
      payload: { type: 'string' },
      archives: { type: 'string' },
      manifest: { type: 'string' },
      'expected-payload': { type: 'string' },
      keys: { type: 'string' },
      'candidate-version': { type: 'string' },
      'source-sha': { type: 'string' },
      'cohort-plan': { type: 'string' },
      'run-id': { type: 'string' },
      current: { type: 'string' },
    },
    strict: true,
  });
  const keys = () => readJson(values.keys ?? DEFAULT_KEY_TABLE);
  switch (command) {
    case 'version':
      process.stdout.write(
        `${portableNightlyVersion(values['marketing-version'], values['version-code'])}\n`,
      );
      return;
    case 'reservation': {
      const reserved = reservedNightlyVersion(readJson(values['cohort-plan']), {
        sourceSha: values['source-sha'],
        runId: values['run-id'],
      });
      process.stdout.write(
        `marketing_version=${reserved.marketingVersion}\nversion_code=${reserved.versionCode}\n`,
      );
      return;
    }
    case 'locations': {
      const l = publicationLocations(values.repository, values.version);
      process.stdout.write(
        [
          `release_tag=${l.releaseTag}`,
          `base_url=${l.baseUrl}`,
          `rolling_tag=${l.rollingTag}`,
          `manifest_asset=${l.manifestAsset}`,
          `rolling_manifest_url=${l.rollingManifestUrl}`,
          '',
        ].join('\n'),
      );
      return;
    }
    case 'dry-run-keys': {
      if (!values['out-dir']) throw new Error('--out-dir is required');
      const dir = resolve(values['out-dir']);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const { privateKeyPem, keyTable } = createDryRunKeys();
      writeFileSync(join(dir, 'dry-run-private-key.pem'), privateKeyPem, {
        mode: 0o600,
      });
      writeFileSync(
        join(dir, 'dry-run-keys.json'),
        `${JSON.stringify(keyTable, null, 2)}\n`,
      );
      process.stdout.write(`key_id=${DRY_RUN_SIGNING_KEY_ID}\n`);
      return;
    }
    case 'check-payload':
      assertPayloadIdentity(readJson(values.payload), {
        version: values.version,
        sourceSha: values['source-sha'],
      });
      process.stdout.write(
        `payload is ${values.version} at ${values['source-sha']}\n`,
      );
      return;
    case 'check-archives':
      for (const path of checkArchives(
        readJson(values.payload),
        resolve(values.archives),
      ))
        process.stdout.write(`${path}\n`);
      return;
    case 'verify': {
      const { envelope, payload } = await verifyManifestLocation(
        RING,
        values.manifest,
        keys(),
        readJson(values['expected-payload']),
      );
      process.stdout.write(
        `verified ${payload.version} (${envelope.keyId}) from ${values.manifest}\n`,
      );
      return;
    }
    case 'verify-assets':
      await verifyPublishedAssets(readJson(values.payload));
      process.stdout.write('every published archive matches the manifest\n');
      return;
    case 'published': {
      const { baseUrl, manifestAsset } = publicationLocations(
        values.repository,
        values.version,
      );
      const published = await alreadyPublished({
        manifest: `${baseUrl}${manifestAsset}`,
        version: values.version,
        sourceSha: values['source-sha'],
        keys: keys(),
      });
      process.stdout.write(`published=${published}\n`);
      return;
    }
    case 'not-regressing': {
      const current = await readManifest(values.current, {
        allowMissing: true,
      });
      const result = assertNotRegressing({
        current,
        keys: keys(),
        candidateVersion: values['candidate-version'],
      });
      process.stdout.write(
        `${values['candidate-version']} is newer than ${result.current ?? 'no published manifest'}\n`,
      );
      return;
    }
    default:
      throw new Error(
        'Usage: portable-nightly-publication.mjs <version|reservation|locations|dry-run-keys|check-payload|check-archives|verify|verify-assets|published|not-regressing> ...',
      );
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(
      `error: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
