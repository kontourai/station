import { validateStoreAuthority } from '../promote-store-release.mjs';
import { parseReleaseTag } from './release-tag.mjs';
import { releaseVariants } from './release-variants.mjs';

export { releaseVariants } from './release-variants.mjs';

import { createHash, createPublicKey, verify } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import {
  PORTABLE_SERVER_TARGETS,
  portableServerArchiveName,
} from '../../packages/shared/src/portable-server-targets.mjs';
import {
  canonicalManifestJson,
  isHttpsArtifactUrl,
  validateReleaseManifestPayloadV2,
  verifyReleaseManifest,
} from '../../packages/shared/src/release-manifest.mjs';
import { manifestPointer } from './public-release-locations.mjs';
import {
  canonicalJson,
  SBOM_ASSETS,
  validateSbomBytes,
  validateSbomDescriptorSet,
} from './release-sboms.mjs';
import {
  assertWindowsReleaseSigningReceipt,
  windowsPlatformSigningClaim,
  windowsPlatformSigningClaims,
  windowsSigningReceiptAsset,
} from './windows-release-signing.mjs';

const SHA = /^[0-9a-f]{40}$/;
const CHECKSUM = /^[0-9a-f]{64}$/;
const CONTAINER_DIGEST = /^sha256:[0-9a-f]{64}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const MAX_INVENTORY_BYTES = 512 * 1024;
const schema = JSON.parse(
  readFileSync(
    new URL(
      '../../schemas/release-artifact-manifest.schema.json',
      import.meta.url,
    ),
    'utf8',
  ),
);
const schemaValidator = new Ajv2020({
  allErrors: true,
  formats: {
    'date-time': {
      type: 'string',
      validate: (value) =>
        !Number.isNaN(Date.parse(value)) &&
        new Date(value).toISOString() === value,
    },
  },
}).compile(schema);

/**
 * The host stream (#2959): every portable server archive and the unsigned
 * schema v2 payload release.yml assembled from their descriptors. The signed
 * manifest is not staged: publish-release.yml signs this payload with the
 * release key and attaches it, behind the owner's gate.
 */
export const CLIENT_MANIFEST_ASSET = 'station-server-client-manifest-v3.json';
export const HOST_MANIFEST_PAYLOAD_ASSET =
  'station-server-manifest-payload.json';
const HOST_ARCHIVE_NAMES = PORTABLE_SERVER_TARGETS.map(
  portableServerArchiveName,
);
const DEFAULT_MANIFEST_KEYS = new URL(
  '../../config/release-manifest-keys.json',
  import.meta.url,
);

/**
 * Every tagged release, candidate or final, is the Stable ring (#4929).
 * Throws for a tag that is not a release tag.
 */
function tagChannel(tag) {
  parseReleaseTag(tag);
  return 'stable';
}

/** The version the release's bytes carry: the tag's bare base version. */
function tagVersion(tag) {
  return parseReleaseTag(tag).baseVersion;
}

/**
 * The signed host manifest a published release may carry for its ring. It is
 * attached after release.yml, so it has no release.yml attestation: its trust
 * is the pinned release key, which validateReleaseInventory checks.
 */
export function signedHostManifestAsset(tag) {
  return manifestPointer(tagChannel(tag)).manifestAsset;
}

function fail(message) {
  throw new Error(`Invalid release artifact inventory: ${message}`);
}

function regularFile(file, label = basename(file)) {
  let stat;
  try {
    stat = lstatSync(file);
  } catch {
    fail(`missing ${label}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile())
    fail(`${label} is not a regular file`);
  return file;
}

function decodeBase64(value, label) {
  const normalized = value.trim();
  if (
    normalized.length === 0 ||
    normalized.length % 4 !== 0 ||
    !BASE64.test(normalized)
  )
    fail(`${label} is not canonical base64`);
  const decoded = Buffer.from(normalized, 'base64');
  if (decoded.toString('base64') !== normalized)
    fail(`${label} is not canonical base64`);
  return decoded;
}

function readPublicKeyInput(input) {
  if (typeof input !== 'string' || input.trim() === '')
    fail('an updater public key is required');
  return existsSync(input) ? readFileSync(input, 'utf8') : input;
}

function parseTauriPublicKey(input) {
  const encodedFile = readPublicKeyInput(input).trim();
  const decodedFile = decodeBase64(encodedFile, 'updater public key').toString(
    'utf8',
  );
  const lines = decodedFile.trimEnd().split('\n');
  if (
    lines.length !== 2 ||
    !lines[0].startsWith('untrusted comment: minisign public key: ')
  )
    fail('updater public key has an invalid minisign envelope');
  const packet = decodeBase64(lines[1], 'updater public key packet');
  if (
    packet.length !== 42 ||
    (packet.subarray(0, 2).toString('ascii') !== 'Ed' &&
      packet.subarray(0, 2).toString('ascii') !== 'ED')
  )
    fail('updater public key packet is invalid');
  return {
    keyId: packet.subarray(2, 10),
    key: createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, packet.subarray(10)]),
      format: 'der',
      type: 'spki',
    }),
  };
}

function parseTauriSignature(file) {
  const encodedFile = readFileSync(file, 'utf8').trim();
  const decodedFile = decodeBase64(
    encodedFile,
    `updater signature ${basename(file)}`,
  ).toString('utf8');
  const lines = decodedFile.trimEnd().split('\n');
  if (
    lines.length !== 4 ||
    !lines[0].startsWith('untrusted comment: ') ||
    !lines[2].startsWith('trusted comment: ')
  )
    fail(`${basename(file)} has an invalid minisign envelope`);
  const packet = decodeBase64(lines[1], `${basename(file)} signature packet`);
  const globalSignature = decodeBase64(
    lines[3],
    `${basename(file)} global signature`,
  );
  if (
    packet.length !== 74 ||
    packet.subarray(0, 2).toString('ascii') !== 'ED' ||
    globalSignature.length !== 64
  )
    fail(`${basename(file)} is not a prehashed minisign signature`);
  return {
    keyId: packet.subarray(2, 10),
    signature: packet.subarray(10),
    trustedComment: lines[2].slice('trusted comment: '.length),
    globalSignature,
  };
}

export function verifyTauriUpdaterSignature({
  updater,
  signature,
  updaterPublicKey,
}) {
  const publicKey = parseTauriPublicKey(updaterPublicKey);
  const parsed = parseTauriSignature(signature);
  if (!publicKey.keyId.equals(parsed.keyId))
    fail(`${basename(signature)} was signed by an unexpected updater key`);
  const digest = createHash('blake2b512')
    .update(readFileSync(updater))
    .digest();
  if (!verify(null, digest, publicKey.key, parsed.signature))
    fail(`${basename(signature)} does not verify for ${basename(updater)}`);
  const globalMessage = Buffer.concat([
    parsed.signature,
    Buffer.from(parsed.trustedComment, 'utf8'),
  ]);
  if (!verify(null, globalMessage, publicKey.key, parsed.globalSignature))
    fail(`${basename(signature)} has an invalid trusted-comment signature`);
}

function ancillaryAssets(tag) {
  return [
    { name: 'station-updater-public-key.txt', role: 'updater-public-key' },
    // #3591: records whether the Windows MSI carries Authenticode.
    { name: windowsSigningReceiptAsset(tag), role: 'platform-signing-receipt' },
    ...(parseReleaseTag(tag).kind === 'rc'
      ? [
          {
            name: 'station-release-store-authority.json',
            role: 'store-promotion-authority',
          },
        ]
      : []),
    {
      name: 'station-portable.tar.gz.sha256',
      role: 'portable-checksum',
    },
    {
      name: `station-release-ring-${tagChannel(tag)}.json`,
      role: 'release-ring',
    },
    ...HOST_ARCHIVE_NAMES.map((name) => ({ name, role: 'host-archive' })),
    { name: HOST_MANIFEST_PAYLOAD_ASSET, role: 'host-manifest-payload' },
    {
      name: 'station-container-release.json',
      role: 'container-descriptor',
    },
    ...Object.entries(SBOM_ASSETS).map(([scope, name]) => ({
      name,
      role: `sbom-${scope}`,
    })),
  ];
}

export function sha256(file) {
  return createHash('sha256')
    .update(readFileSync(regularFile(file)))
    .digest('hex');
}

function readContainerDescriptor(file) {
  let descriptor;
  try {
    regularFile(file, 'container descriptor');
    descriptor = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    fail(
      `cannot parse container descriptor: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return descriptor;
}

function validateContainerDescriptor(descriptor, { tag, sourceSha }) {
  const keys = Object.keys(descriptor ?? {}).sort();
  const expectedKeys = [
    'createdAt',
    'digest',
    'image',
    'platforms',
    'sha',
    'tag',
    'tags',
  ];
  if (JSON.stringify(keys) !== JSON.stringify(expectedKeys))
    fail('container descriptor fields are invalid');
  if (
    typeof descriptor.image !== 'string' ||
    descriptor.image.trim() === '' ||
    !CONTAINER_DIGEST.test(descriptor.digest) ||
    descriptor.sha !== sourceSha ||
    descriptor.tag !== tag ||
    !Array.isArray(descriptor.platforms) ||
    descriptor.platforms.length === 0 ||
    new Set(descriptor.platforms).size !== descriptor.platforms.length ||
    [...descriptor.platforms].sort().join(',') !==
      ['linux/amd64', 'linux/arm64'].sort().join(',') ||
    descriptor.platforms.some(
      (platform) =>
        typeof platform !== 'string' ||
        !/^linux\/[a-z0-9][a-z0-9_-]*$/.test(platform),
    ) ||
    !Array.isArray(descriptor.tags) ||
    descriptor.tags.length === 0 ||
    new Set(descriptor.tags).size !== descriptor.tags.length ||
    !descriptor.tags.includes(tag) ||
    !descriptor.tags.includes(`sha-${sourceSha}`) ||
    descriptor.tags.some(
      (containerTag) =>
        typeof containerTag !== 'string' || containerTag.trim() === '',
    ) ||
    Number.isNaN(Date.parse(descriptor.createdAt)) ||
    new Date(descriptor.createdAt).toISOString() !== descriptor.createdAt
  )
    fail('container descriptor metadata is invalid');
  return descriptor;
}

function expectedAssets(tag) {
  const expected = new Map();
  for (const variant of releaseVariants(tag)) {
    variant.files.forEach((name, index) =>
      expected.set(name, {
        variantId: variant.id,
        role:
          index === 0
            ? 'primary'
            : index === 1
              ? 'updater'
              : 'updater-signature',
      }),
    );
  }
  for (const asset of ancillaryAssets(tag)) expected.set(asset.name, asset);
  return expected;
}

function collectAssets(tag, assetsDir) {
  const assets = [];
  for (const [name, metadata] of expectedAssets(tag)) {
    const file = join(assetsDir, name);
    regularFile(file, name);
    assets.push({ name, sha256: sha256(file), ...metadata });
  }
  return assets.sort((left, right) => left.name.localeCompare(right.name));
}

function releaseSubjectsByScope(tag, assets) {
  const releaseAssets = new Map(assets.map((asset) => [asset.name, asset]));
  const subjects = {};
  for (const scope of ['portable', 'desktop', 'mobile']) {
    subjects[scope] = releaseVariants(tag)
      .filter((variant) =>
        scope === 'portable'
          ? variant.id === 'portable-server'
          : scope === 'desktop'
            ? ['macos', 'windows', 'linux'].includes(variant.platform)
            : ['android', 'ios'].includes(variant.platform),
      )
      .flatMap((variant) =>
        variant.files.map((name) => {
          const asset = releaseAssets.get(name);
          if (!asset) fail(`missing primary release subject ${name}`);
          return { name, sha256: asset.sha256, variant: variant.id };
        }),
      )
      .sort((left, right) => left.name.localeCompare(right.name));
  }
  return subjects;
}

function sbomContext(inventory) {
  return {
    tag: inventory.tag,
    version: inventory.version,
    sourceSha: inventory.sourceSha,
    generatedAt: inventory.generatedAt,
    channel: inventory.channel,
    dependencyLifecycle: inventory.dependencyLifecycle,
    container: inventory.container,
    subjectsByScope: releaseSubjectsByScope(inventory.tag, inventory.assets),
  };
}

function readSbomDescriptors(inventory, assetsDir) {
  const context = sbomContext(inventory);
  const descriptors = Object.entries(SBOM_ASSETS).map(([scope, asset]) => {
    const assetRecord = inventory.assets.find((entry) => entry.name === asset);
    if (!assetRecord) fail(`missing ${scope} SBOM asset`);
    const descriptor = {
      scope,
      asset,
      format: scope === 'container' ? 'SPDX' : 'CycloneDX',
      sha256: assetRecord.sha256,
      tag: inventory.tag,
      version: inventory.version,
      sourceSha: inventory.sourceSha,
      generatedAt: inventory.generatedAt,
      dependencyLifecycle: {
        digest: inventory.dependencyLifecycle.digest,
        purls: inventory.dependencyLifecycle.purlsByScope[scope],
      },
      ...(scope === 'container'
        ? {
            container: {
              image: inventory.container.image,
              digest: inventory.container.digest,
              platforms: inventory.container.platforms,
            },
          }
        : { subjects: context.subjectsByScope[scope] }),
    };
    if (assetsDir) {
      try {
        validateSbomBytes(descriptor, readFileSync(join(assetsDir, asset)));
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
      }
    }
    return descriptor;
  });
  try {
    return validateSbomDescriptorSet(descriptors, context);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

export function createReleaseInventory({
  tag,
  sourceSha,
  generatedAt,
  assetsDir,
  updaterPublicKey,
  containerDescriptor,
  dependencyLifecycle,
}) {
  try {
    parseReleaseTag(tag);
  } catch {
    fail(`invalid tag ${tag}`);
  }
  if (!SHA.test(sourceSha)) fail(`invalid source SHA ${sourceSha}`);
  const descriptorPath =
    containerDescriptor ?? join(assetsDir, 'station-container-release.json');
  if (basename(descriptorPath) !== 'station-container-release.json')
    fail('container descriptor must be named station-container-release.json');
  const container = validateContainerDescriptor(
    readContainerDescriptor(descriptorPath),
    { tag, sourceSha },
  );
  const inventory = {
    schemaVersion: 2,
    tag,
    version: tagVersion(tag),
    sourceSha,
    channel: tagChannel(tag),
    generatedAt,
    dependencyLifecycle,
    container,
    variants: releaseVariants(tag).map(({ files, ...variant }) => variant),
    assets: collectAssets(tag, assetsDir),
  };
  const windowsClaim = windowsPlatformSigningClaim(
    readWindowsSigningReceipt(inventory, assetsDir),
  );
  inventory.variants = inventory.variants.map((variant) =>
    variant.id === WINDOWS_VARIANT
      ? { ...variant, platformSigning: windowsClaim }
      : variant,
  );
  inventory.sboms = readSbomDescriptors(inventory, assetsDir);
  validateReleaseInventory(inventory, { assetsDir, updaterPublicKey });
  return inventory;
}

export function writeChecksums(
  inventory,
  assetsDir,
  output = 'station-release-checksums.txt',
) {
  const lines = inventory.assets
    .map((asset) => `${asset.sha256}  ${asset.name}`)
    .sort();
  writeFileSync(join(assetsDir, output), `${lines.join('\n')}\n`);
}

function validateSchema(inventory) {
  if (schemaValidator(inventory)) return;
  const details = schemaValidator.errors
    ?.map((error) => `${error.instancePath || '/'} ${error.message}`)
    .join('; ');
  fail(`schema validation failed: ${details || 'unknown schema error'}`);
}

const WINDOWS_VARIANT = 'windows-x86_64';

function sameClaim(left, right) {
  return left?.state === right.state && left?.proof === right.proof;
}

/**
 * The signing receipt release.yml's desktop-windows job staged, bound to the
 * inventory's Windows MSI checksum (validateAssets ties that to the bytes).
 */
function readWindowsSigningReceipt(inventory, assetsDir) {
  const file = regularFile(
    join(assetsDir, windowsSigningReceiptAsset(inventory.tag)),
    'Windows signing receipt',
  );
  const installer = inventory.assets.find(
    (asset) => asset.variantId === WINDOWS_VARIANT && asset.role === 'primary',
  );
  try {
    return assertWindowsReleaseSigningReceipt(
      JSON.parse(readFileSync(file, 'utf8')),
      {
        tag: inventory.tag,
        sourceSha: inventory.sourceSha,
        installerSha256: installer?.sha256,
      },
    );
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

/**
 * The draft release body. It discloses an unsigned Windows MSI from the
 * inventory claim, so the release page states what the receipt recorded.
 */
export function releaseDraftNotes(inventory) {
  const lines = [
    'Validated release inventory; publish through the protected Release: Publish workflow.',
  ];
  const windows = inventory.variants.find(({ id }) => id === WINDOWS_VARIANT);
  if (windows?.platformSigning.state !== 'signed')
    lines.push(
      '',
      `The Windows installer (\`station-${inventory.tag}-windows-x86_64.msi\`) is not Authenticode-signed yet (#3591); \`${windowsSigningReceiptAsset(inventory.tag)}\` records this. Microsoft Defender SmartScreen shows "Windows protected your PC" on first run: choose **More info**, then **Run anyway**. In-app updates are still verified with Station's updater signing key.`,
    );
  return `${lines.join('\n')}\n`;
}

/** The Windows claim must be the one its receipt records, never assumed. */
function validateWindowsSigning(inventory, assetsDir) {
  if (!assetsDir) return;
  const claim = windowsPlatformSigningClaim(
    readWindowsSigningReceipt(inventory, assetsDir),
  );
  const variant = inventory.variants.find(({ id }) => id === WINDOWS_VARIANT);
  if (!sameClaim(variant?.platformSigning, claim))
    fail(`${WINDOWS_VARIANT} platformSigning differs from its signing receipt`);
}

function validateVariants(inventory) {
  const expected = releaseVariants(inventory.tag);
  const expectedVariants = new Map(
    expected.map((variant) => [variant.id, variant]),
  );
  if (inventory.variants.length !== expected.length)
    fail('required variants are missing or duplicated');
  const seen = new Set();
  for (const variant of inventory.variants) {
    const expectedVariant = expectedVariants.get(variant.id);
    if (!expectedVariant || seen.has(variant.id))
      fail(`unexpected or duplicate variant ${variant.id}`);
    seen.add(variant.id);
    for (const key of [
      'platform',
      'architecture',
      'packageType',
      'distribution',
    ]) {
      if (variant[key] !== expectedVariant[key])
        fail(`${variant.id} has an invalid ${key}`);
    }
    // Owner decision 2026-11-13 (#3591): Windows may ship without
    // Authenticode; validateWindowsSigning binds the claim to its receipt.
    const unsignedWindows =
      variant.id === WINDOWS_VARIANT &&
      windowsPlatformSigningClaims().some(
        (claim) =>
          claim.state === 'unsigned' &&
          sameClaim(variant.platformSigning, claim),
      );
    for (const claim of ['platformSigning', 'updaterSigning']) {
      const allowed =
        claim === 'platformSigning' && variant.id === WINDOWS_VARIANT
          ? windowsPlatformSigningClaims()
          : [expectedVariant[claim]];
      if (!allowed.some((expected) => sameClaim(variant[claim], expected)))
        fail(`${variant.id} makes an invalid ${claim} claim`);
    }
    if (
      variant.distribution === 'distributable' &&
      ((variant.platformSigning.state === 'unsigned' && !unsignedWindows) ||
        variant.updaterSigning.state === 'unsigned')
    )
      fail(`${variant.id} is unsigned but distributable`);
  }
}

function validateAssets(inventory, assetsDir) {
  const expected = expectedAssets(inventory.tag);
  if (inventory.assets.length !== expected.size)
    fail('required assets are missing or duplicated');
  const seen = new Set();
  for (const asset of inventory.assets) {
    const expectedAsset = expected.get(asset.name);
    if (!expectedAsset || seen.has(asset.name))
      fail(`unexpected or duplicate asset ${asset.name}`);
    seen.add(asset.name);
    if (!CHECKSUM.test(asset.sha256))
      fail(`${asset.name} has an invalid checksum`);
    if (
      asset.variantId !== expectedAsset.variantId ||
      asset.role !== expectedAsset.role
    )
      fail(`${asset.name} has invalid metadata`);
    if (assetsDir) {
      if (basename(asset.name) !== asset.name)
        fail(`asset has an unsafe name: ${asset.name}`);
      const file = join(assetsDir, asset.name);
      regularFile(file, `asset file ${asset.name}`);
      if (sha256(file) !== asset.sha256)
        fail(`checksum mismatch: ${asset.name}`);
    }
  }
}

function validateUpdaterPairs(inventory, assetsDir, updaterPublicKey) {
  const publicAsset = inventory.assets.find(
    (asset) => asset.role === 'updater-public-key',
  );
  if (!publicAsset) fail('release-bound updater public key is missing');
  if (assetsDir) {
    const releaseKey = join(assetsDir, publicAsset.name);
    // Parse both values and require byte identity: release validation cannot
    // silently switch to a protected environment value after staging.
    parseTauriPublicKey(releaseKey);
    if (
      updaterPublicKey !== undefined &&
      readPublicKeyInput(releaseKey).trim() !==
        readPublicKeyInput(updaterPublicKey).trim()
    )
      fail(
        'release-bound updater public key does not match validation authority',
      );
    updaterPublicKey = releaseKey;
  }
  if (!updaterPublicKey) fail('an updater public key is required');
  const variants = releaseVariants(inventory.tag);
  for (const variant of variants) {
    if (variant.updaterSigning.proof !== 'tauri-updater-signature') continue;
    const updater = inventory.assets.find(
      (asset) => asset.variantId === variant.id && asset.role === 'updater',
    );
    const signature = inventory.assets.find(
      (asset) =>
        asset.variantId === variant.id && asset.role === 'updater-signature',
    );
    if (!updater || !signature || signature.name !== `${updater.name}.sig`)
      fail(`${variant.id} is missing an updater/signature pair`);
    if (!assetsDir) continue;
    verifyTauriUpdaterSignature({
      updater: join(assetsDir, updater.name),
      signature: join(assetsDir, signature.name),
      updaterPublicKey,
    });
  }
}

function validateSidecars(inventory, assetsDir) {
  if (!assetsDir) return;
  const portable = inventory.assets.find(
    (asset) =>
      asset.variantId === 'portable-server' && asset.role === 'primary',
  );
  const checksum = readFileSync(
    join(assetsDir, 'station-portable.tar.gz.sha256'),
    'utf8',
  );
  if (checksum !== `${portable.sha256}  station-portable.tar.gz\n`)
    fail('portable checksum sidecar does not match the portable archive');
  let ring;
  try {
    ring = JSON.parse(
      readFileSync(
        join(assetsDir, `station-release-ring-${inventory.channel}.json`),
        'utf8',
      ),
    );
  } catch (error) {
    fail(
      `cannot parse release-ring sidecar: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const expectedKeys = [
    'archive',
    'channel',
    'checksum',
    'createdAt',
    'prerelease',
    'ref',
    'schemaVersion',
    'sha',
  ];
  const checksumAsset = inventory.assets.find(
    (asset) => asset.role === 'portable-checksum',
  );
  if (
    JSON.stringify(Object.keys(ring ?? {}).sort()) !==
      JSON.stringify(expectedKeys) ||
    ring.schemaVersion !== 1 ||
    ring.channel !== inventory.channel ||
    // `prerelease` is a property of the ring, and Stable is not one; a
    // candidate is still the Stable ring (#4929).
    ring.prerelease !== false ||
    ring.ref !== inventory.tag ||
    ring.sha !== inventory.sourceSha ||
    ring.createdAt !== inventory.generatedAt ||
    ring.archive?.name !== 'station-portable.tar.gz' ||
    ring.archive?.sha256 !== portable.sha256 ||
    ring.checksum?.name !== 'station-portable.tar.gz.sha256' ||
    ring.checksum?.sha256 !== checksumAsset.sha256
  )
    fail('release-ring sidecar does not match inventory metadata');
}

function readHostJson(file, label) {
  try {
    return JSON.parse(readFileSync(regularFile(file, label), 'utf8'));
  } catch (error) {
    fail(
      `cannot parse ${label}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * The host payload names exactly this release (ring, version, tag, source)
 * and exactly the inventoried archive bytes at this release's download path.
 * When the signed manifest is present it must verify against the pinned key
 * table for the ring and sign exactly this payload.
 */
function validateHostStream(inventory, assetsDir, manifestKeys) {
  if (!assetsDir) return;
  const payload = readHostJson(
    join(assetsDir, HOST_MANIFEST_PAYLOAD_ASSET),
    HOST_MANIFEST_PAYLOAD_ASSET,
  );
  try {
    validateReleaseManifestPayloadV2(payload, {
      isAllowedArtifactUrl: isHttpsArtifactUrl,
    });
  } catch (error) {
    fail(
      `host manifest payload is invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (
    payload.channel !== inventory.channel ||
    payload.version !== inventory.version ||
    // The payload names the release by its base version (the shared payload
    // contract binds releaseTag to v<version>); the artifact URLs below name
    // where the bytes live, which is this release's tag (#4929).
    payload.releaseTag !== `v${inventory.version}` ||
    payload.sourceSha !== inventory.sourceSha
  )
    fail('host manifest payload does not name this release');
  const archives = new Map(
    inventory.assets
      .filter((asset) => asset.role === 'host-archive')
      .map((asset) => [asset.name, asset]),
  );
  if (payload.artifacts.length !== archives.size)
    fail('host manifest payload does not cover every host archive');
  for (const artifact of payload.artifacts) {
    const asset = archives.get(artifact.name);
    if (!asset || asset.sha256 !== artifact.sha256)
      fail(`host manifest payload does not sign ${artifact.name}`);
    if (lstatSync(join(assetsDir, artifact.name)).size !== artifact.size)
      fail(`host manifest payload has the wrong size for ${artifact.name}`);
    if (
      !new URL(artifact.url).pathname.endsWith(
        `/${inventory.tag}/${artifact.name}`,
      )
    )
      fail(
        `host manifest payload names ${artifact.name} outside ${inventory.tag}`,
      );
  }
  const signedName = signedHostManifestAsset(inventory.tag);
  const companion = join(assetsDir, CLIENT_MANIFEST_ASSET);
  if (!existsSync(join(assetsDir, signedName))) {
    if (existsSync(companion))
      fail('client manifest lacks its signed host manifest');
    return;
  }
  const envelope = readHostJson(join(assetsDir, signedName), signedName);
  let signed;
  try {
    signed = verifyReleaseManifest(
      envelope,
      JSON.parse(readFileSync(manifestKeys ?? DEFAULT_MANIFEST_KEYS, 'utf8')),
      { expectedChannel: inventory.channel },
    );
  } catch (error) {
    fail(
      `${signedName} does not verify: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (canonicalManifestJson(signed) !== canonicalManifestJson(payload))
    fail(`${signedName} does not sign the staged host manifest payload`);
  if (existsSync(companion)) {
    const client = readHostJson(companion, CLIENT_MANIFEST_ASSET);
    const verified = verifyReleaseManifest(
      client,
      JSON.parse(readFileSync(manifestKeys ?? DEFAULT_MANIFEST_KEYS, 'utf8')),
      { expectedChannel: inventory.channel },
    );
    if (
      verified.schemaVersion !== 3 ||
      client.keyId !== envelope.keyId ||
      canonicalManifestJson(verified) !==
        canonicalManifestJson({
          ...payload,
          schemaVersion: 3,
          minClientProtocol: verified.minClientProtocol,
        })
    )
      fail('client manifest differs from the signed host release');
  }
}

function validateContainer(inventory, assetsDir, containerDescriptor) {
  validateContainerDescriptor(inventory.container, {
    tag: inventory.tag,
    sourceSha: inventory.sourceSha,
  });
  if (!assetsDir) return;
  const descriptorPath =
    containerDescriptor ?? join(assetsDir, 'station-container-release.json');
  if (basename(descriptorPath) !== 'station-container-release.json')
    fail('container descriptor must be named station-container-release.json');
  const descriptor = validateContainerDescriptor(
    readContainerDescriptor(descriptorPath),
    { tag: inventory.tag, sourceSha: inventory.sourceSha },
  );
  // assemble writes the inventory with sorted keys while the descriptor keeps
  // its writer's field order, so compare canonically.
  if (canonicalJson(descriptor) !== canonicalJson(inventory.container))
    fail('container descriptor does not match inventory metadata');
}

export function validateReleaseInventory(
  inventory,
  { assetsDir, updaterPublicKey, containerDescriptor, manifestKeys } = {},
) {
  validateSchema(inventory);
  if (inventory.version !== tagVersion(inventory.tag))
    fail('version does not match tag');
  if (inventory.channel !== tagChannel(inventory.tag))
    fail('channel does not match tag');
  validateVariants(inventory);
  validateAssets(inventory, assetsDir);
  let descriptors;
  try {
    descriptors = validateSbomDescriptorSet(
      inventory.sboms,
      sbomContext(inventory),
    );
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  if (assetsDir) {
    for (const descriptor of descriptors) {
      try {
        validateSbomBytes(
          descriptor,
          readFileSync(join(assetsDir, descriptor.asset)),
        );
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
      }
    }
  }
  validateSidecars(inventory, assetsDir);
  validateWindowsSigning(inventory, assetsDir);
  if (assetsDir && parseReleaseTag(inventory.tag).kind === 'rc') {
    const authority = validateStoreAuthority(
      JSON.parse(
        readFileSync(
          join(assetsDir, 'station-release-store-authority.json'),
          'utf8',
        ),
      ),
    );
    const asset = (suffix) =>
      inventory.assets.find(
        ({ name }) => name === `station-${inventory.tag}-${suffix}`,
      )?.sha256;
    if (
      !authority.android ||
      !authority.ios ||
      authority.producerTag !== inventory.tag ||
      authority.sourceSha !== inventory.sourceSha ||
      authority.version !== inventory.version ||
      authority.android.aabSha256 !== asset('android-universal.aab') ||
      authority.ios.ipaSha256 !== asset('ios-device.ipa')
    )
      fail('store promotion authority does not bind this candidate');
  }
  validateHostStream(inventory, assetsDir, manifestKeys);
  validateContainer(inventory, assetsDir, containerDescriptor);
  validateUpdaterPairs(inventory, assetsDir, updaterPublicKey);
  return inventory;
}

export function readInventory(file) {
  try {
    regularFile(file, basename(file));
    const bytes = readFileSync(file);
    if (bytes.byteLength > MAX_INVENTORY_BYTES)
      fail('inventory exceeds the bounded size');
    const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const inventory = JSON.parse(source);
    if (canonicalJson(inventory) !== source)
      fail('inventory JSON is not canonical');
    return inventory;
  } catch (error) {
    fail(
      `cannot parse ${file}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * `allowSignedHostManifest` admits the signed host manifest that
 * publish-release.yml attaches: validating a draft or a published release,
 * never release.yml's own assembly, where it must not exist yet.
 */
export function assertOnlyExpectedAssets(
  assetsDir,
  tag,
  { allowSignedHostManifest = false, allowPromotionReceipt = false } = {},
) {
  const allowed = new Set(expectedAssets(tag).keys());
  allowed.add('station-release-inventory.json');
  allowed.add('station-release-checksums.txt');
  // Attached by publish-release.yml; validateReleaseInventory verifies it.
  if (allowSignedHostManifest) {
    allowed.add(signedHostManifestAsset(tag));
    allowed.add(CLIENT_MANIFEST_ASSET);
  }
  if (allowPromotionReceipt) allowed.add('station-release-promotion.json');
  for (const entry of readdirSync(assetsDir, { withFileTypes: true })) {
    if (!allowed.has(entry.name)) fail(`unexpected asset ${entry.name}`);
    if (entry.isSymbolicLink() || !entry.isFile())
      fail(`asset ${entry.name} is not a regular file`);
  }
}
