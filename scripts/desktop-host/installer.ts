/** Desktop-owned host acquisition. The native parent holds the private
 * install lock and supplies a pinned Node, never the user's shell runtime. */
import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { STATION_COMPAT_PROTOCOL_VERSION } from '@kontourai/station-contracts/environment-security';
import { downloadCapped } from '../../packages/shared/src/installer/download.js';
import {
  INSTALLER_LAUNCHER_PROTOCOL,
  MANIFEST_MAX_BYTES,
  removeTree,
  sealTree,
} from '../../packages/shared/src/installer/install.js';
import {
  extractZipEntries,
  withZip,
} from '../../packages/shared/src/installer/zip.js';
import {
  compareStationReleaseVersions,
  decideAgainstAcceptedRelease,
  packagedReleaseVersion,
  readPrebuiltArchiveRelease,
  recordAcceptedRelease,
} from '../../packages/shared/src/prebuilt-archive.js';
import {
  assertEnvelopeShape,
  canonicalManifestJson,
  type ReleaseManifestArtifact,
  type ReleaseManifestKeyTable,
  type ReleaseManifestPayload,
  selectArtifact,
  verifyReleaseManifest,
} from '../../packages/shared/src/release-manifest.mjs';
import { execFileSyncBounded } from '../lib/bounded-capture.mjs';
import {
  manifestPointer,
  releaseBaseUrl,
  rollingManifestUrl,
} from '../lib/public-release-locations.mjs';

type Channel = 'stable' | 'nightly';
type Download = typeof downloadCapped;
type Pair = { host: unknown; client: unknown };
type Target = { platform: string; arch: string };
type Installer = Target & {
  channel: Channel;
  keys: ReleaseManifestKeyTable;
  root: string;
  download?: Download;
  allowDownload: boolean;
  /** A developer's explicit host version (#6025). It names its own root,
   * never replaces a channel's active host and never updates. */
  version?: string;
};

export class CompatibilityError extends Error {
  constructor(
    readonly exitCode: 10 | 11,
    message: string,
  ) {
    super(message);
  }
}

function verifyHost(host: unknown, options: Installer) {
  const payload = verifyReleaseManifest(host, options.keys, {
    expectedChannel: options.channel,
  });
  if (payload.schemaVersion !== 2)
    throw new Error('Expected a signed version 2 host manifest.');
  if (options.version !== undefined && payload.version !== options.version)
    throw new Error('The signed host is not the selected version.');
  const artifact = selectArtifact(payload, options.platform, options.arch);
  return { payload, artifact };
}

function verifyPair(pair: Pair, options: Installer) {
  const { payload, artifact } = verifyHost(pair.host, options);
  const client = verifyReleaseManifest(pair.client, options.keys, {
    expectedChannel: options.channel,
  });
  if (
    client.schemaVersion !== 3 ||
    assertEnvelopeShape(pair.host).keyId !==
      assertEnvelopeShape(pair.client).keyId ||
    canonicalManifestJson(client) !==
      canonicalManifestJson({
        ...payload,
        schemaVersion: 3,
        minClientProtocol: client.minClientProtocol,
      })
  ) {
    throw new Error(
      'The signed host and client manifests do not describe the same release.',
    );
  }
  return {
    payload,
    artifact,
    minClientProtocol: client.minClientProtocol,
    // Bind the offer to both signed payloads and the signing key, including
    // any republish of the same version between check and stage.
    offer: createHash('sha256')
      .update(
        canonicalManifestJson([assertEnvelopeShape(pair.host).keyId, client]),
      )
      .digest('hex'),
  };
}

function requireCompatible(
  { payload, minClientProtocol }: ReturnType<typeof verifyPair>,
  options: Installer,
) {
  const { min, max } = payload.launcherProtocol;
  if (INSTALLER_LAUNCHER_PROTOCOL < min || INSTALLER_LAUNCHER_PROTOCOL > max)
    throw new CompatibilityError(
      11,
      'This host is incompatible with the desktop launcher. Install a compatible Station app.',
    );
  if (minClientProtocol > STATION_COMPAT_PROTOCOL_VERSION)
    throw new CompatibilityError(
      10,
      'Update the Station app before installing this host.',
    );
  const decision = decideAgainstAcceptedRelease(
    options.root,
    options.channel,
    payload.version,
    false,
  );
  if (decision.action !== 'ok')
    throw new Error(
      'The local release history is invalid or this host is older than an accepted release.',
    );
}

function regular(path: string, maxBytes: number) {
  const info = lstatSync(path);
  if (!info.isFile() || info.size > maxBytes || info.nlink !== 1)
    throw new Error('Invalid local Station file.');
  return info.size;
}

async function fetchPair(options: Installer, tmp: string): Promise<Pair> {
  const fetchManifest = async (url: string, name: string) => {
    const file = join(tmp, name);
    await (options.download ?? downloadCapped)(url, file, {
      allowTestUrls: false,
      maxBytes: MANIFEST_MAX_BYTES,
    });
    regular(file, MANIFEST_MAX_BYTES);
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  };
  // A pinned version reads its versioned release, which carries the same
  // signed manifest asset as the rolling pointer (ADR 0020 D3).
  const host = await fetchManifest(
    options.version === undefined
      ? rollingManifestUrl(options.channel)
      : `${releaseBaseUrl()}v${options.version}/${manifestPointer(options.channel).manifestAsset}`,
    'host.json',
  );
  const { artifact } = verifyHost(host, options);
  // Promoted Stable bytes may live under the RC tag. Follow the signed
  // artifact's directory rather than guessing it from the product version.
  const sibling = new URL(
    'station-server-client-manifest-v3.json',
    artifact.url,
  );
  const client = await fetchManifest(sibling.href, 'client.json');
  return { host, client };
}

async function digest(path: string) {
  const sha = createHash('sha256');
  for await (const chunk of createReadStream(path)) sha.update(chunk);
  return sha.digest('hex');
}

function unpack(
  archive: string,
  artifact: ReleaseManifestArtifact,
  stage: string,
) {
  if (artifact.format === 'zip') {
    withZip(archive, 'station', (fd, entries) =>
      extractZipEntries(fd, entries, stage),
    );
    return;
  }
  const tar = (...args: string[]) =>
    execFileSyncBounded('/usr/bin/tar', args, {
      encoding: 'utf8',
      timeout: 120_000,
      windowsHide: true,
      env: { LC_ALL: 'C', COPYFILE_DISABLE: '1', PATH: '/usr/bin:/bin' },
    });
  const types = tar('-tvzf', archive).trimEnd().split('\n');
  const names = tar('-tzf', archive).trimEnd().split('\n');
  if (
    types.length !== names.length ||
    types.some((line) => !/^[-d]/.test(line)) ||
    names.some(
      (name) =>
        !name.startsWith('station/') ||
        name.includes('\\') ||
        name.split('/').some((segment) => segment === '..' || segment === '.'),
    )
  )
    throw new Error('The Station archive contains unsafe entries.');
  tar('-xzf', archive, '-C', stage, '--no-same-owner');
}

function checkLayout(
  dir: string,
  payload: ReleaseManifestPayload,
  platform: string,
) {
  const release = readPrebuiltArchiveRelease(dir);
  if (
    !release ||
    release.sha !== payload.sourceSha ||
    release.releaseChannel !== payload.channel ||
    packagedReleaseVersion(release) !== payload.version
  )
    throw new Error('The host version does not match its signed release.');
  const node = join(
    dir,
    'runtime',
    platform === 'win32' ? 'node.exe' : 'bin/node',
  );
  for (const name of ['command-station.js', 'instance-registry-bridge.js'])
    regular(join(dir, 'dist-server', name), Number.MAX_SAFE_INTEGER);
  regular(node, Number.MAX_SAFE_INTEGER);
  const reported = execFileSyncBounded(
    node,
    [join(dir, 'bin', 'station.mjs'), '--version', '--json'],
    {
      cwd: dir,
      encoding: 'utf8',
      timeout: 30_000,
      windowsHide: true,
      maxBuffer: 65536,
    },
  );
  const identity = JSON.parse(reported);
  if (
    identity.ref !== payload.releaseTag ||
    identity.sha !== payload.sourceSha ||
    identity.node !== `v${payload.nodeVersion}` ||
    identity.releaseChannel !== payload.channel ||
    identity.channel !== release.channel
  )
    throw new Error('The installed host failed its runtime identity check.');
}

// The private receipt detects damage to the extracted tree, including new
// files and dependency changes. It cannot defend against the account owner.
async function treeDigest(dir: string) {
  const hash = createHash('sha256');
  async function visit(path: string) {
    const info = lstatSync(path);
    if (info.isDirectory()) {
      hash.update('[');
      for (const name of readdirSync(path).sort()) {
        hash.update(JSON.stringify(name));
        await visit(join(path, name));
      }
      hash.update(']');
    } else {
      const size = regular(path, Number.MAX_SAFE_INTEGER);
      hash.update(
        size <= 1024 * 1024
          ? createHash('sha256').update(readFileSync(path)).digest('hex')
          : await digest(path),
      );
    }
  }
  await visit(dir);
  return hash.digest('hex');
}

export async function inspectInstalled(options: Installer, active: string) {
  const file = join(active, 'receipt.json');
  if (!lstatSync(active).isDirectory())
    throw new Error('Invalid local host directory.');
  regular(file, MANIFEST_MAX_BYTES * 2 + 1024);
  const receipt = JSON.parse(readFileSync(file, 'utf8'));
  const verified = verifyPair(receipt, options);
  requireCompatible(verified, options);
  const { payload } = verified;
  const dir = join(active, 'station');
  if ((await treeDigest(dir)) !== receipt.digest)
    throw new Error(
      'The installed Station host has changed. Repair the installation before starting.',
    );
  checkLayout(dir, payload, options.platform);
  return verified;
}

function requireSettled(root: string) {
  if (lstatSync(join(root, 'trial.json'), { throwIfNoEntry: false }))
    throw new Error('Resolve the pending Station host trial first.');
}

export async function acquireHost(options: Installer): Promise<string> {
  requireSettled(options.root);
  const active = join(options.root, 'active');
  if (existsSync(active)) {
    const { payload } = await inspectInstalled(options, active);
    recordAcceptedRelease(options.root, options.channel, payload.version);
    return payload.version;
  }
  if (!options.allowDownload)
    throw new Error(
      'This computer’s update policy does not permit a public Station download.',
    );
  const tmp = mkdtempSync(join(options.root, '.acquire-'));
  try {
    const pair = await fetchPair(options, tmp);
    const candidate = verifyPair(pair, options);
    requireCompatible(candidate, options);
    const { payload } = candidate;
    const stage = await prepareRelease(options, tmp, pair, candidate);
    recordAcceptedRelease(options.root, options.channel, payload.version);
    renameSync(stage, active);
    return payload.version;
  } finally {
    removeTree(tmp);
  }
}

async function prepareRelease(
  options: Installer,
  tmp: string,
  pair: Pair,
  { payload, artifact }: ReturnType<typeof verifyPair>,
) {
  const archive = join(tmp, artifact.name);
  await (options.download ?? downloadCapped)(artifact.url, archive, {
    allowTestUrls: false,
    maxBytes: artifact.size,
  });
  if (
    regular(archive, artifact.size) !== artifact.size ||
    (await digest(archive)) !== artifact.sha256
  )
    throw new Error('The downloaded Station archive failed verification.');
  const stage = mkdtempSync(join(tmp, 'release-'));
  unpack(archive, artifact, stage);
  const dir = join(stage, 'station');
  const fingerprint = await treeDigest(dir);
  checkLayout(dir, payload, options.platform);
  sealTree(dir);
  writeFileSync(
    join(stage, 'receipt.json'),
    JSON.stringify({ ...pair, digest: fingerprint }),
    { flag: 'wx', mode: 0o600 },
  );
  return stage;
}

type HostUpdate =
  | { state: 'current'; current: string }
  | {
      state: 'held';
      offer: string;
      current: string;
      version: string;
      reason: 'app-first' | 'launcher';
      message: string;
    }
  | {
      state: 'available' | 'staged';
      current: string;
      version: string;
      offer: string;
    };

type UpdateRequest = { action: 'check' } | { action: 'stage'; offer: string };

// Private installer protocol. The supervisor owns the lock and authorizes
// network access. Neither operation changes the active tree or acceptance
// mark. Only a successful activation may advance the installed version.
export async function prepareHostUpdate(
  options: Installer,
  request: UpdateRequest,
): Promise<HostUpdate> {
  requireSettled(options.root);
  if (options.version !== undefined)
    throw new Error('A pinned developer host does not update.');
  if (!options.allowDownload)
    throw new Error('Update policy forbids downloads.');
  const active = await inspectInstalled(options, join(options.root, 'active'));
  const current = active.payload.version;
  // An idle intent belongs to one downloaded release. A changed pointer
  // or an unavailable feed cannot replace or conceal the staged host.
  const staged = join(options.root, 'staged');
  if (lstatSync(staged, { throwIfNoEntry: false })) {
    const {
      payload: { version },
      offer,
    } = await inspectInstalled(options, staged);
    if (compareStationReleaseVersions(version, current) !== 1)
      throw new Error('Staged Station release is not newer.');
    if (request.action === 'stage' && request.offer !== offer)
      throw new Error('Another update is already staged.');
    return { state: 'staged', current, version, offer };
  }
  const tmp = mkdtempSync(join(options.root, '.update-'));
  try {
    const pair = await fetchPair(options, tmp);
    const candidate = verifyPair(pair, options);
    const {
      payload: { version },
      offer,
    } = candidate;
    if (request.action === 'stage' && offer !== request.offer)
      throw new Error(
        'The verified update changed. Check again before downloading.',
      );
    const order = compareStationReleaseVersions(version, current);
    if (order === 0 && active.offer === offer)
      return { state: 'current', current };
    if (order !== 1)
      throw new Error('Expected a newer signed Station release.');
    try {
      requireCompatible(candidate, options);
    } catch (error) {
      if (!(error instanceof CompatibilityError)) throw error;
      return {
        state: 'held',
        offer,
        current,
        version,
        reason: error.exitCode === 10 ? 'app-first' : 'launcher',
        message:
          error.exitCode === 10
            ? 'Update the Station app first.'
            : error.message,
      };
    }
    if (request.action === 'check')
      return { state: 'available', current, version, offer };
    const stage = await prepareRelease(options, tmp, pair, candidate);
    renameSync(stage, staged);
    return { state: 'staged', current, version, offer };
  } finally {
    removeTree(tmp);
  }
}
