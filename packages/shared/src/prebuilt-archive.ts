/**
 * What a prebuilt Station archive is, and where install.sh put it (#2675).
 *
 * The CLI (packages/cli/src/commands/lifecycle-code-root.ts) and the server's
 * update route (src-server/routes/system/install-provenance.ts) both ask
 * these questions, so both read the answer from here: one resolver for "is
 * this tree a prebuilt archive" and one for "is it an installer-owned version
 * directory".
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, win32 } from 'node:path';
import {
  type AcceptedReleaseDecision,
  type AcceptedReleaseMark,
  type AcceptedReleaseRelation,
  acceptedReleaseRules,
} from './accepted-release.mjs';
import { renamePathSyncRetrying } from './fs-windows-compat.js';
import { STATION_RELEASE_RINGS, type StationReleaseRing } from './ports.js';
import { windowsSystemUtilityPath } from './windows-system-utility.mjs';

interface PackagedReleaseIdentity {
  sha: string;
  createdAt: string;
  channel: PackagedRuntimeChannel;
  releaseChannel: PackagedReleaseChannel;
  prerelease: boolean;
}

/** v3 binds promotable bytes to their product version, independently of a release tag. */
export type PackagedReleaseManifest = PackagedReleaseIdentity &
  (
    | { schemaVersion: 2; ref: string; version?: never }
    | { schemaVersion: 3; version: string; ref?: never }
  );

export type PackagedReleaseChannel = StationReleaseRing;
export type PackagedRuntimeChannel =
  (typeof STATION_RELEASE_RINGS)[PackagedReleaseChannel]['runtimeChannel'];

export const PACKAGED_RELEASE_MANIFEST_FILENAME = '.station-release.json';

/**
 * The installable packaged rings come from config/channel-ports.json (via the
 * generated STATION_RELEASE_RINGS); a Nightly-staging bundle is evidence-only
 * and deliberately absent. A prerelease ring's tag is `vX.Y.Z-<ring>.N`.
 */
function packagedReleaseTag(ring: PackagedReleaseChannel): RegExp {
  const label = STATION_RELEASE_RINGS[ring].prerelease
    ? `-${ring}\\.(?:[1-9]\\d*)`
    : '';
  return new RegExp(
    `^v(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)${label}$`,
  );
}

export function isPackagedReleaseChannel(
  value: unknown,
): value is PackagedReleaseChannel {
  return (
    typeof value === 'string' && Object.hasOwn(STATION_RELEASE_RINGS, value)
  );
}

export function validatePackagedReleaseManifest(
  value: unknown,
): PackagedReleaseManifest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Partial<PackagedReleaseManifest>;
  const keys = Object.keys(value).sort();
  const expectedKeys =
    candidate.schemaVersion === 2
      ? [
          'channel',
          'createdAt',
          'prerelease',
          'ref',
          'releaseChannel',
          'schemaVersion',
          'sha',
        ]
      : [
          'channel',
          'createdAt',
          'prerelease',
          'releaseChannel',
          'schemaVersion',
          'sha',
          'version',
        ];
  if (
    keys.length !== expectedKeys.length ||
    keys.some((key, index) => key !== expectedKeys[index]) ||
    (candidate.schemaVersion !== 2 && candidate.schemaVersion !== 3) ||
    typeof candidate.sha !== 'string' ||
    !/^[0-9a-f]{40}$/i.test(candidate.sha) ||
    typeof candidate.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(candidate.createdAt)) ||
    new Date(Date.parse(candidate.createdAt)).toISOString() !==
      candidate.createdAt ||
    !isPackagedReleaseChannel(candidate.releaseChannel) ||
    candidate.channel !==
      STATION_RELEASE_RINGS[candidate.releaseChannel].runtimeChannel ||
    candidate.prerelease !==
      STATION_RELEASE_RINGS[candidate.releaseChannel].prerelease
  )
    return null;
  const identity = {
    sha: candidate.sha,
    createdAt: candidate.createdAt,
    channel: STATION_RELEASE_RINGS[candidate.releaseChannel].runtimeChannel,
    releaseChannel: candidate.releaseChannel,
    prerelease: STATION_RELEASE_RINGS[candidate.releaseChannel].prerelease,
  };
  if (
    candidate.schemaVersion === 2 &&
    typeof candidate.ref === 'string' &&
    candidate.ref.length <= 128 &&
    packagedReleaseTag(candidate.releaseChannel).test(candidate.ref)
  )
    return { ...identity, schemaVersion: 2, ref: candidate.ref };
  if (
    candidate.schemaVersion === 3 &&
    (candidate.releaseChannel === 'stable' ||
      candidate.releaseChannel === 'nightly') &&
    typeof candidate.version === 'string' &&
    candidate.version.length <= 127 &&
    packagedReleaseTag(candidate.releaseChannel).test(`v${candidate.version}`)
  )
    return { ...identity, schemaVersion: 3, version: candidate.version };
  return null;
}

/**
 * Written only by the portable server archive builder
 * (scripts/lib/portable-server-archive.mjs), whose trees ship dist-server and
 * dist-ui prebuilt and carry no toolchain to rebuild them. install.sh's
 * source release trees also have `.station-release.json` and no `.git`, but
 * they are built on the host and never contain this marker.
 */
export const PREBUILT_ARCHIVE_MARKER_FILENAME = '.station-prebuilt-archive';
export const PREBUILT_ARCHIVE_MARKER_CONTENT = 'station-prebuilt-archive-v1\n';

/**
 * Whether `root` holds a git checkout: a `.git` directory git can open (it
 * has a `HEAD`), or a worktree's `.git` file pointing at one.
 *
 * Mere presence is not enough (#4380). An engine sandbox started in an
 * archive root creates empty `.git` and `.agents` placeholders to protect
 * them, and an empty `.git` directory must not turn a signed archive into a
 * "source checkout" that `start` then tries to build without sources.
 */
function holdsGitCheckout(root: string): boolean {
  const git = join(root, '.git');
  try {
    const info = lstatSync(git);
    if (info.isFile()) return readFileSync(git, 'utf-8').startsWith('gitdir:');
    return info.isDirectory() && existsSync(join(git, 'HEAD'));
  } catch {
    return false;
  }
}

/**
 * The release provenance of a prebuilt archive root, or null for anything
 * else: marker, valid release provenance, and no git checkout. The checkout
 * veto keeps a developer's repository that happens to carry a copied marker
 * a source tree; a stray, empty `.git` does not veto (#4380).
 */
export function readPrebuiltArchiveRelease(
  root: string,
): PackagedReleaseManifest | null {
  if (holdsGitCheckout(root)) return null;
  try {
    if (
      readFileSync(join(root, PREBUILT_ARCHIVE_MARKER_FILENAME), 'utf-8') !==
      PREBUILT_ARCHIVE_MARKER_CONTENT
    ) {
      return null;
    }
    return validatePackagedReleaseManifest(
      JSON.parse(
        readFileSync(join(root, PACKAGED_RELEASE_MANIFEST_FILENAME), 'utf-8'),
      ),
    );
  } catch {
    return null;
  }
}

/** A prebuilt archive: marker, valid release provenance, and no git checkout. */
export function isPrebuiltArchiveRoot(root: string): boolean {
  return readPrebuiltArchiveRelease(root) !== null;
}

/** Product version from v3 provenance, or the tag identity of a legacy v2 archive. */
export function packagedReleaseVersion(
  release: { version: string } | { ref: string },
): string {
  return 'version' in release ? release.version : release.ref.slice(1);
}

/**
 * install.sh claims an install root with this marker, with exactly this
 * content (INSTALL_ROOT_MARKER / INSTALL_ROOT_SIGNATURE there).
 */
export const INSTALL_ROOT_MARKER_FILENAME = '.station-portable-install-root';
export const INSTALL_ROOT_MARKER_CONTENT = 'station-portable-install-root-v1\n';

export interface InstallerOwnedArchiveFs {
  lstatSync: (path: string) => { isSymbolicLink(): boolean };
  readFileSync: (path: string, encoding: 'utf8') => string;
  realpathSync: (path: string) => string;
}

/**
 * Where `root` (a prebuilt archive's physical path) sits in an install.sh
 * install (#2675 slice C): `<installRoot>/versions/<version>` in a root
 * carrying the installer's marker. `active` says whether the root's
 * `current` link resolves to `root`. Null for any other archive copy.
 *
 * A service unit for the active version runs `<installRoot>/current`, so an
 * upgrade flips `current` without rewriting the unit and a pruned version
 * directory never breaks it. An inactive version is one install.sh may prune
 * at its next upgrade.
 */
export function resolveInstallerOwnedArchiveVersion(
  root: string,
  fs: InstallerOwnedArchiveFs = {
    lstatSync,
    readFileSync: (path, encoding) => readFileSync(path, encoding),
    realpathSync: (path) => realpathSync(path),
  },
): { installRoot: string; active: boolean } | null {
  const versions = dirname(root);
  if (basename(versions) !== 'versions') return null;
  const installRoot = dirname(versions);
  try {
    if (
      fs.readFileSync(
        join(installRoot, INSTALL_ROOT_MARKER_FILENAME),
        'utf8',
      ) !== INSTALL_ROOT_MARKER_CONTENT
    ) {
      return null;
    }
  } catch {
    return null;
  }
  try {
    const current = join(installRoot, 'current');
    return {
      installRoot,
      active:
        fs.lstatSync(current).isSymbolicLink() &&
        fs.realpathSync(current) === fs.realpathSync(root),
    };
  } catch {
    return { installRoot, active: false };
  }
}

export const INSTALL_STATE_FILENAME = '.station-release-state.json';

/**
 * The part of install.sh's install state (`.station-release-state.json`,
 * schema 3 or 4) an update reads: the ring it installs, its root and, since schema 4,
 * the signed public manifest it installs from (null for the authenticated
 * GitHub-release path, and for schema 3). Null when the file is missing or
 * is not a state install.sh writes; never a guess.
 */
export interface ArchiveInstallState {
  releaseChannel: PackagedReleaseChannel;
  manifestUrl: string | null;
  /**
   * The STATION_ROOT the install's channel launcher exports to every command
   * it runs; null when the state does not record one.
   */
  stationRoot: string | null;
}

export function readArchiveInstallState(
  installRoot: string,
): ArchiveInstallState | null {
  let value: unknown;
  try {
    value = JSON.parse(
      readFileSync(join(installRoot, INSTALL_STATE_FILENAME), 'utf8'),
    );
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const state = value as Record<string, unknown>;
  if (state.schemaVersion !== 3 && state.schemaVersion !== 4) return null;
  if (!isPackagedReleaseChannel(state.releaseChannel)) return null;
  if (
    state.channel !== STATION_RELEASE_RINGS[state.releaseChannel].runtimeChannel
  )
    return null;
  let manifestUrl: string | null = null;
  if (state.schemaVersion === 4) {
    if (state.manifestUrl !== null && typeof state.manifestUrl !== 'string')
      return null;
    manifestUrl = state.manifestUrl || null;
  }
  return {
    releaseChannel: state.releaseChannel,
    manifestUrl,
    stationRoot:
      typeof state.stationRoot === 'string' && state.stationRoot
        ? state.stationRoot
        : null,
  };
}

/**
 * The launch facts the CLI's source bootstrap (scripts/source-bootstrap.ts)
 * writes into the environment of every Station CLI process, including the one
 * running `station upgrade` and the service's `service run`. They describe
 * that process, filled with the channel's defaults when the caller named
 * nothing, so they are not a request for the installed runtime. install.sh
 * reads STATION_SERVER_PORT and STATION_UI_PORT as explicit ports that beat
 * the recorded ones (#2675), and the rest would reach the processes it runs.
 * STATION_CHANNEL, STATION_ROOT and STATION_HOME are bootstrap facts too, but
 * every installer invocation sets them from the install state.
 */
const BOOTSTRAP_LAUNCH_ENV_KEYS: readonly string[] = [
  'STATION_SERVER_PORT',
  'STATION_PORT',
  'STATION_UI_PORT',
  'STATION_CONSENT_PORT',
  'STATION_PORTS_DERIVED',
  'STATION_INSTANCE_ID',
];

/**
 * `env` without the bootstrap's launch facts, for an install.sh a Station CLI
 * process runs. A deliberate port change goes through the installer's own
 * STATION_INSTALL_SERVER_PORT / STATION_INSTALL_UI_PORT, which the bootstrap
 * never sets and which pass through. On Windows install.ps1 runs in Windows
 * PowerShell, so it gets that shell's own module folder, not a path inherited
 * from PowerShell 7 (see `windowsPowerShellProgram`).
 */
export function installerInheritedEnv(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const inherited: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(env).filter(
      ([key]) =>
        !BOOTSTRAP_LAUNCH_ENV_KEYS.includes(key) &&
        key.toUpperCase() !== 'PSMODULEPATH',
    ),
  );
  if (platform === 'win32')
    inherited.PSModulePath = win32.join(
      win32.dirname(windowsSystemUtilityPath('powershell', env)),
      'Modules',
    );
  return inherited;
}

/**
 * How a Station CLI re-runs the installer an installed archive version
 * carries (#2675): its install.sh through `sh` on Linux and macOS, and on
 * Windows its install.ps1 (slice W2) through the system's Windows PowerShell,
 * never one PATH selects, with the execution policy bypassed for that one
 * script. `file` is the installer the version must carry.
 */
export function packagedInstallerCommand(
  releaseDir: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): { command: string; args: string[]; file: string } {
  if (platform === 'win32') {
    const file = join(releaseDir, 'install.ps1');
    return {
      command: windowsSystemUtilityPath('powershell', env),
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        file,
        'install',
      ],
      file,
    };
  }
  return {
    command: 'sh',
    args: ['./install.sh', 'install'],
    file: join(releaseDir, 'install.sh'),
  };
}

/**
 * The accepted-release record of an install root (#187), through the one
 * implementation install.sh also carries (accepted-release.mjs).
 */
const ACCEPTED_RELEASE = acceptedReleaseRules(
  STATION_RELEASE_RINGS,
  { closeSync, lstatSync, openSync, readFileSync, rmSync, writeFileSync },
  renamePathSyncRetrying,
  randomBytes,
);
export const ACCEPTED_RELEASE_FILENAME = ACCEPTED_RELEASE.FILENAME;
export type { AcceptedReleaseMark, AcceptedReleaseRelation };

export function acceptedReleasePath(installRoot: string): string {
  return join(installRoot, ACCEPTED_RELEASE_FILENAME);
}

export function readAcceptedRelease(
  installRoot: string,
  releaseChannel: string,
): AcceptedReleaseMark {
  return ACCEPTED_RELEASE.read(
    acceptedReleasePath(installRoot),
    releaseChannel,
  );
}

export function compareWithAcceptedRelease(
  releaseChannel: string,
  version: string,
  accepted: string,
): AcceptedReleaseRelation {
  return ACCEPTED_RELEASE.relation(releaseChannel, version, accepted);
}

/** What an installer does with `version` against the record (see decide). */
export function decideAgainstAcceptedRelease(
  installRoot: string,
  releaseChannel: string,
  version: string,
  explicit: boolean,
): AcceptedReleaseDecision {
  return ACCEPTED_RELEASE.decide(
    acceptedReleasePath(installRoot),
    releaseChannel,
    version,
    explicit,
  );
}

/** Raises the record, never lowers it; `onlyIfAbsent` seeds a missing one. */
export function recordAcceptedRelease(
  installRoot: string,
  releaseChannel: string,
  version: string,
  onlyIfAbsent = false,
): void {
  ACCEPTED_RELEASE.record(
    acceptedReleasePath(installRoot),
    releaseChannel,
    version,
    onlyIfAbsent,
  );
}

/**
 * Station's release order, the one install.sh's downgrade check and the
 * service launcher (packaging/portable-server/bin/station-launcher.mjs
 * `compareVersions`) apply: X.Y.Z, or X.Y.Z-<ring>.N within one ring, and a
 * release outranks every prerelease of its X.Y.Z. Null when the two cannot be
 * ordered (another ring's prerelease, or not a Station version at all).
 */
export function compareStationReleaseVersions(
  left: string,
  right: string,
): -1 | 0 | 1 | null {
  return ACCEPTED_RELEASE.compareVersions(left, right);
}
