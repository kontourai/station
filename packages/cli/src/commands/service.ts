import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { ServiceUpdateProgress } from '@kontourai/station-contracts/system-status';
import {
  claimHostOwner,
  entryOwnedByLiveProcess,
  liveHostOwners,
  readInstanceRegistry,
  removeInstance,
  replaceInstance,
} from '@kontourai/station-shared/instance-registry';
import { acquireFileMutationLock } from '@kontourai/station-shared/lifecycle-events';
import { assertSupportedNodeVersion } from '@kontourai/station-shared/node-runtime';
import { lookupProcessBirthFingerprint } from '@kontourai/station-shared/process-identity';
import {
  sameRuntimePath,
  spawnedStationRoot,
} from '@kontourai/station-shared/runtime-path-resolver';
import { readServiceUpdateProgress } from '@kontourai/station-shared/service-launcher-protocol';
import { askWhoseDataFolder } from '@kontourai/station-shared/station-home-folder';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';
import {
  describeStationHomeUpdateRecovery,
  describeStationHomeUpdateState,
  readStationHomeUpdateHold,
} from '@kontourai/station-shared/station-home-update-hold';
import {
  finishStationHomeUpdateChoiceWhenReleased,
  updateLauncherIsRunning,
} from '@kontourai/station-shared/station-home-update-settle';
import {
  lastFailedStart,
  type StartRecord,
} from '@kontourai/station-supervisor/start-record';
import { parseAllowedOriginFlag } from './cli-runtime-state.js';
import {
  CWD,
  DEFAULT_INSTANCE_ID,
  LIFECYCLE_CODE_ROOT,
  type LifecycleHomeSource,
  resolveLifecycleInstanceId,
  resolveServiceInstanceId,
  sourceCheckoutDevInstanceId,
} from './helpers.js';
import {
  buildApplication,
  checkSourceBuildStamp,
  collectInstanceStatus,
  describeSourceBuildStampProblem,
  isBuildStale,
  resolveBuildPaths,
  sourceBuildStampNeedsRebuild,
  stop,
} from './lifecycle.js';
import type { LifecycleCodeRoot } from './lifecycle-code-root.js';
import { assertServiceAction } from './service-actions.js';
import {
  LAUNCHER_STOP_BUDGET_MS,
  resolveServiceCodeLocation,
  type ServiceCodeKind,
  type ServiceCodeLocation,
  serviceNodeDirectory,
} from './service-command.js';
import {
  installLaunchd,
  launchdRegistration,
  launchdStatus,
  legacyLaunchdRegistrations,
  startLaunchd,
  stopLaunchd,
  uninstallLaunchd,
} from './service-launchd.js';
import { installServiceLauncher } from './service-launcher-link.js';
import { describeServiceHostRefusal } from './service-liveness.js';
import {
  collectServicePathCandidates,
  inspectServicePathDrift,
  type ServicePathDrift,
} from './service-path.js';
import { readServiceRecovery, runServiceRecover } from './service-recover.js';
import {
  readInstalledServiceRun,
  resolveInstalledServiceRemedy,
  type ServiceInstallConfiguration,
  type ServiceInstallRemedy,
  shellArgument,
} from './service-remedy.js';
import { superviseService } from './service-run.js';
import {
  inspectServiceSchedulingPolicy,
  isSchedulingPolicyHealthy,
  type ServiceSchedulingPolicy,
} from './service-scheduling.js';
import {
  type DesktopOsBackend,
  describeAppOwnedServiceAction,
  installSmAppService,
  parseDesktopOsBackendFlags,
  readManifestOsBackend,
  smAppServiceRegistration,
  smAppServiceStatus,
  trustedRegistrationHelper,
  uninstallSmAppService,
  validManifestOsBackend,
} from './service-smappservice.js';
import {
  installSystemd,
  startSystemd,
  stopSystemd,
  systemdRegistration,
  systemdStatus,
  uninstallSystemd,
} from './service-systemd.js';
import { readInstalledServiceUnit } from './service-unit.js';
import { runServiceUpdateHome } from './service-update-home.js';
import {
  assertWindowsServiceExecutionTrusted,
  installWindowsService,
  startWindowsService,
  stopWindowsService,
  uninstallWindowsService,
  WINDOWS_TASK_SETTINGS_EXPECTED,
  windowsRegistration,
  windowsServiceStatus,
} from './service-windows.js';
import {
  createStationInstanceReconciler,
  type InstanceState,
  STATION_INSTANCE_STATE_VERSION,
  type StationInstancePlatformAdapter,
} from './station-instance-reconciler.js';
import {
  assertWindowsPathsTrusted,
  ensureWindowsDirectoriesTrusted,
  hardenWindowsPathsTrusted,
} from './windows-path-trust.js';

export interface ServiceLifecycleArgs {
  /**
   * Browser origins the pairing gate should trust (station#1672). Rendered
   * into the generated unit as repeated `--allowed-origin=` args so every
   * regeneration carries them; undefined at install time means "preserve
   * what the manifest already holds".
   */
  allowedOrigins?: string[];
  baseDir: string;
  clearAllowedOrigins?: boolean;
  homeSource: LifecycleHomeSource;
  host?: string;
  instanceName?: string;
  serverPort: number;
  stationRoot?: string;
  uiPort: number;
}

export interface CommandResult {
  error?: Error;
  status: number | null;
  stderr?: string;
  stdout?: string;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options?: Record<string, unknown>,
) => CommandResult;

export interface ServiceFs {
  chmodSync: typeof nodeFs.chmodSync;
  existsSync: typeof nodeFs.existsSync;
  lstatSync: typeof nodeFs.lstatSync;
  mkdirSync: typeof nodeFs.mkdirSync;
  readFileSync: typeof nodeFs.readFileSync;
  readdirSync: typeof nodeFs.readdirSync;
  realpathSync: typeof nodeFs.realpathSync;
  renameSync: typeof nodeFs.renameSync;
  rmSync: typeof nodeFs.rmSync;
  writeFileSync: typeof nodeFs.writeFileSync;
}

export interface ServiceManifest {
  /**
   * What the unit runs (#2675 slice C): `source` or a prebuilt `archive`.
   * Absent in manifests written before slice C, which were all source.
   */
  kind?: ServiceCodeKind;
  /**
   * The installer-owned install root whose `current` an archive unit runs.
   * The upgrade guard and install.sh recognize the service by it across
   * versions.
   */
  installRoot?: string;
  /** Persisted pairing-trust origins; reinstalls preserve these (#1672). */
  allowedOrigins?: string[];
  /** Complete config is persisted so drift guidance never resets a service. */
  baseDir?: string;
  /**
   * SUNSET(#3909): the `--features=` value recorded by installs before #3909
   * (null for none), read so those manifests validate. No longer written.
   */
  features?: string | null;
  host: string;
  installedAt: string;
  instanceId: string;
  label?: string;
  nodePath: string;
  platform: 'darwin' | 'linux' | 'win32';
  repoPath: string;
  serverPort: number;
  stationRoot?: string;
  uiPort: number;
  unitName?: string;
  unitPath: string;
  taskName?: string;
  /**
   * `smappservice` when the Station app registered the OS agent itself
   * (desktop host lifecycle L5, #6021). Absent for the CLI's own backends.
   */
  osBackend?: DesktopOsBackend['osBackend'];
  /** The app executable that answers registration calls for that backend. */
  registrationHelper?: string;
}

/** Runtime-only rollback hook. JSON persistence deliberately omits functions. */
export interface ServiceInstallResult extends ServiceManifest {
  rollback?: () => void | Promise<void>;
}

/**
 * A setup flow can compensate a completed service install if a later local
 * profile/default write fails. It is intentionally runtime-only.
 */
export interface ServiceInstallReceipt {
  /** The service this install registered; a caller records THIS id. */
  instanceId: string;
  rollback: () => Promise<void>;
}

export interface ServiceRegistration {
  label?: string;
  platform: 'darwin' | 'linux' | 'win32';
  taskName?: string;
  unitName?: string;
  unitPath: string;
}

export interface ServiceDependencies {
  /** What `service install` runs from; defaults to this CLI's code root. */
  codeRoot?: LifecycleCodeRoot;
  /**
   * Builds stale service artifacts before replacing the supervisor. This keeps
   * a cold build outside the post-install identity readiness budget.
   */
  prepareServiceBuild?: (
    lifecycle: ServiceLifecycleArgs,
    instanceId: string,
  ) => Promise<void>;
  fs?: ServiceFs;
  /** Test seam for bounded service-install readiness polling. */
  installReadinessAttempts?: number;
  /** Overrides the one absolute readiness budget; primarily a test seam. */
  installReadinessTimeoutMs?: number;
  /** Monotonic clock used for readiness deadlines; primarily a test seam. */
  monotonicNow?: () => number;
  now?: () => Date;
  platform?: NodeJS.Platform;
  run?: CommandRunner;
  /** Test seam for a post-rename Windows manifest ACL failure. */
  hardenWindowsPaths?: typeof hardenWindowsPathsTrusted;
  /** Test seam for bounded service-install readiness polling. */
  sleep?: (milliseconds: number) => void | Promise<void>;
}

export interface ServiceInspection {
  instanceId: string;
  manifest: ServiceManifest | null;
  registry: ReturnType<typeof readInstanceRegistry>['instances'][string] | null;
  unit: Record<string, boolean | string | null>;
}

/**
 * Fail-closed origin validation: the value lands in the pairing trust gate
 * and in generated unit files, so anything that is not exactly an http(s)
 * origin (a path, a credential, a trailing slash, another scheme, control
 * characters) is an error naming the offending value. Applied both to
 * `--allowed-origin` flags at parse time and to manifest-sourced values at
 * install time, so a hand-edited manifest cannot inject into a unit either.
 */
export { parseAllowedOriginFlag };

export function defaultRun(
  command: string,
  args: string[],
  options: Record<string, unknown> = {},
): CommandResult {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    ...options,
    windowsHide: true,
  });
  return {
    error: result.error,
    status: result.status,
    stderr: typeof result.stderr === 'string' ? result.stderr : undefined,
    stdout: typeof result.stdout === 'string' ? result.stdout : undefined,
  };
}

const RESERVED_SYSTEMD_UNIT = 'station-dogfood.service';
/**
 * Every dogfood-supervisor label form, current and historical. A service
 * instance may never claim one of these, and a manifest may never reference
 * one — checked across all forms so an instance id cannot reach the dogfood
 * identity through an older naming generation.
 */
const RESERVED_LAUNCHD_LABELS = [
  'io.kontourai.station-dogfood',
  'ai.kontour.station-dogfood',
  'ai.kontour.command-station-dogfood',
] as const;
// 120s of outer supervision over an installed service's readiness. Since
// #2646 this is SHORTER than the boot it supervises can legitimately take:
// the unit runs `station service run` -> superviseService -> start(), whose
// identity waits supply `childAlive` and so extend to
// STARTUP_READINESS_MAX_TIMEOUT_MS (180s). A child still legitimately booting
// between 120s and 180s is therefore reported not-ready by `service install`
// while the inner wait is still tolerating it — the outer supervisor truncates
// the inner budget. Left as-is deliberately: `service install` owes the
// operator a bounded answer, and both callers can retry. Recorded here so the
// asymmetry is a known property rather than a surprise, and so no future
// reader assumes these two numbers are the same budget.
const INSTALL_READINESS_POLL_INTERVAL_MS = 1_000;
const INSTALL_READINESS_POLL_ATTEMPTS = 120;
const WINDOWS_STOP_POLL_ATTEMPTS = 7;
/**
 * How long `service stop` waits for a Windows launcher service's launcher to
 * stop its Station and exit: its whole stop budget, plus the second its
 * wrapper watch takes to notice `/End`, and a margin.
 */
const WINDOWS_LAUNCHER_STOP_WAIT_MS = LAUNCHER_STOP_BUDGET_MS + 15_000;

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function prepareServiceBuild(
  lifecycle: ServiceLifecycleArgs,
  instanceId: string,
): Promise<void> {
  // instanceId is the ALREADY-RESOLVED service identity (which can be a
  // generated hash for custom home/ports) — never re-derived here, or the
  // preflight builds the wrong instance's artifacts and the cold build lands
  // back inside the readiness window.
  // station#2689: an mtime-current bundle is not enough. Without a stamp that
  // matches HEAD the supervised boot expects a different sha than the server
  // reports, and the install burns its whole readiness budget on "managed
  // boot identity mismatch" before rolling back. Rebuild through
  // buildApplication (which writes the stamp), exactly as for a stale bundle
  // and as the supervisor does, then refuse before any backend mutation if
  // the stamp still cannot back the boot.
  const before = checkSourceBuildStamp(instanceId);
  const build =
    isBuildStale(resolveBuildPaths(instanceId)) ||
    sourceBuildStampNeedsRebuild(before);
  if (build) {
    await buildApplication({
      baseDir: lifecycle.baseDir,
      instanceName: instanceId,
      serverPort: lifecycle.serverPort,
      uiPort: lifecycle.uiPort,
    });
  }
  const stampProblem = describeSourceBuildStampProblem(
    build ? checkSourceBuildStamp(instanceId) : before,
  );
  if (stampProblem) {
    const buildCommand =
      instanceId === DEFAULT_INSTANCE_ID
        ? 'station build'
        : `station build --instance=${instanceId}`;
    throw new Error(
      `Cannot install Station user service ${instanceId}: ${stampProblem}${build ? ' (after rebuilding)' : ''}. Run \`${buildCommand}\` in ${CWD}, then rerun \`station service install\`.`,
    );
  }
}

/**
 * A successful OS registration only means the supervisor accepted the unit.
 * Do not hand setup a success receipt until this exact Station instance has
 * answered both identity probes; otherwise its later default write could
 * commit an unusable local Station entry.
 */
async function waitForInstalledServiceIdentity(
  instanceId: string,
  stateHome: string,
  dependencies: ServiceDependencies,
  replacedBootId?: string,
): Promise<void> {
  const attempts = Math.max(
    1,
    dependencies.installReadinessAttempts ?? INSTALL_READINESS_POLL_ATTEMPTS,
  );
  const timeoutMs = Math.max(
    1,
    dependencies.installReadinessTimeoutMs ??
      attempts * INSTALL_READINESS_POLL_INTERVAL_MS,
  );
  const monotonicNow = dependencies.monotonicNow ?? (() => performance.now());
  const deadline = monotonicNow() + timeoutMs;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const remainingBeforeProbe = deadline - monotonicNow();
    if (remainingBeforeProbe <= 0) break;
    const status = await collectInstanceStatus(instanceId, {
      projectHome: stateHome,
      probeTimeoutMs: Math.max(
        1,
        Math.floor(Math.min(3_000, remainingBeforeProbe)),
      ),
    });
    if (
      status.instanceId === instanceId &&
      status.healthy &&
      status.server.reachable &&
      status.ui.reachable &&
      (replacedBootId === undefined || status.bootId !== replacedBootId)
    ) {
      return;
    }
    if (attempt < attempts - 1) {
      const remainingBeforeSleep = deadline - monotonicNow();
      if (remainingBeforeSleep <= 0) break;
      await (dependencies.sleep ?? sleep)(
        Math.min(INSTALL_READINESS_POLL_INTERVAL_MS, remainingBeforeSleep),
      );
    }
  }
  throw new Error(
    `Station user service ${instanceId} did not become server-and-UI identity healthy with a newly started generation within ${timeoutMs}ms`,
  );
}

async function waitForWindowsSupervisorExit(
  instanceId: string,
  stateHome: string,
  registration: ServiceRegistration,
  dependencies: ServiceDependencies,
  fs: ServiceFs,
  run: CommandRunner,
): Promise<void> {
  for (let attempt = 0; attempt < WINDOWS_STOP_POLL_ATTEMPTS; attempt += 1) {
    const task = windowsServiceStatus(registration, { fs, run });
    if (typeof task.error === 'string') {
      throw new Error(
        `Cannot confirm Station Task Scheduler stop: ${task.error}`,
      );
    }
    const instance = await collectInstanceStatus(instanceId, {
      projectHome: stateHome,
    });
    // `/End` only terminates Task Scheduler's cmd wrapper. The managed Node
    // processes have their own lifecycle record, so both boundaries must be
    // gone before a wrapper can be deleted or restored for this instance.
    if (task.active !== true && instance.found !== true) return;
    if (attempt < WINDOWS_STOP_POLL_ATTEMPTS - 1) {
      await (dependencies.sleep ?? sleep)(INSTALL_READINESS_POLL_INTERVAL_MS);
    }
  }
  throw new Error(
    `Station Task Scheduler task or managed lifecycle instance ${instanceId} did not stop within ${WINDOWS_STOP_POLL_ATTEMPTS * INSTALL_READINESS_POLL_INTERVAL_MS}ms`,
  );
}

/**
 * Whether a lock's recorded holder is a live process, birth and all.
 * `proven`: its start time was read and matches the lock's, so the pid is
 * the launcher's; an unreadable start time keeps the lock held, unproven.
 */
function launcherLockHeld(
  fs: ServiceFs,
  lock: string,
  birthOf: (pid: number) => string | null,
): { held: boolean; pid?: number; proven?: boolean } {
  let holder: { pid?: unknown; birth?: unknown };
  try {
    holder = JSON.parse(String(fs.readFileSync(lock, 'utf8')));
  } catch {
    // Absent: the launcher released it. Unreadable: it is mid-write, so a
    // launcher is starting; the next poll reads it.
    return { held: fs.existsSync(lock) };
  }
  const pid = holder.pid;
  if (!Number.isInteger(pid) || (pid as number) < 1) return { held: false };
  try {
    process.kill(pid as number, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH')
      return { held: false };
  }
  const birth = birthOf(pid as number);
  if (birth !== null && birth !== holder.birth) return { held: false };
  return { held: true, pid: pid as number, proven: birth !== null };
}

/**
 * Waits for a Windows launcher service's launcher (#2675 W3) to finish
 * stopping: `/End` ends only its cmd.exe wrapper, and the launcher, seeing
 * that, stops its Station in order and exits, releasing its lock. A launcher
 * still there after its whole stop budget is ended by pid only when its
 * start time proves the pid is still the launcher's; otherwise the stop is
 * refused with the pid named, and nothing is signalled.
 */
export async function waitForServiceLauncherExit(
  installRoot: string,
  dependencies: Pick<ServiceDependencies, 'sleep'>,
  fs: ServiceFs,
  options: {
    deadlineMs?: number;
    birthOf?: (pid: number) => string | null;
    kill?: (pid: number) => void;
  } = {},
): Promise<void> {
  const lock = join(installRoot, 'runtime', 'service-state.lock');
  const waitMs = options.deadlineMs ?? WINDOWS_LAUNCHER_STOP_WAIT_MS;
  const birthOf = options.birthOf ?? lookupProcessBirthFingerprint;
  const deadline = Date.now() + waitMs;
  for (;;) {
    const holder = launcherLockHeld(fs, lock, birthOf);
    if (!holder.held) return;
    if (Date.now() >= deadline) {
      if (holder.pid === undefined || !holder.proven)
        throw new Error(
          `The Station service launcher (pid ${holder.pid ?? 'unknown'}, lock ${lock}) did not stop within ${waitMs / 1_000}s, and its start time could not be read to prove that pid is still the launcher, so it was not signalled. Check that process, end it if it is the launcher, then retry.`,
        );
      console.error(
        `The Station service launcher (pid ${holder.pid}) did not stop within ${waitMs / 1_000}s; ending it.`,
      );
      try {
        (options.kill ?? ((pid: number) => process.kill(pid)))(holder.pid);
      } catch {
        // Gone meanwhile.
      }
      return;
    }
    await (dependencies.sleep ?? sleep)(INSTALL_READINESS_POLL_INTERVAL_MS);
  }
}

async function stopAndWaitForWindowsSupervisorExit(
  instanceId: string,
  stateHome: string,
  registration: ServiceRegistration &
    Pick<Partial<ServiceManifest>, 'installRoot' | 'kind'>,
  dependencies: ServiceDependencies,
  fs: ServiceFs,
  run: CommandRunner,
): Promise<void> {
  const launcherRoot =
    registration.kind === 'archive' ? registration.installRoot : undefined;
  if (launcherRoot !== undefined) {
    // A launcher service (#2675 W3) stops from the wrapper down: stopping
    // its Station first would read to the launcher as a crash, which it
    // answers by starting Station again.
    stopWindowsService(registration, { fs, run });
    await waitForServiceLauncherExit(launcherRoot, dependencies, fs);
  }
  // Stop only the resolved Station lifecycle instance; an unqualified process
  // sweep could terminate a different user service sharing this host. Under
  // a launcher this is the backstop for what a launcher ended by pid ran.
  stop({ instanceName: instanceId, stateHome });
  if (launcherRoot === undefined) stopWindowsService(registration, { fs, run });
  await waitForWindowsSupervisorExit(
    instanceId,
    stateHome,
    registration,
    dependencies,
    fs,
    run,
  );
}

/**
 * A manifest that exists but is unsafe, invalid, or names another service.
 * These refuse the command wherever the manifest is read; they are never
 * reported as an absent manifest.
 */
class ServiceManifestIntegrityError extends Error {}

function readManifest(
  fs: ServiceFs,
  path: string,
  instanceId: string,
  registration: ServiceRegistration,
  run: CommandRunner,
  legacyRegistrations?: ServiceRegistration[],
): ServiceManifest | null {
  if (!fs.existsSync(path)) return null;
  assertWindowsPathsTrusted(run, [
    { kind: 'directory', path: dirname(path) },
    { kind: 'file', path },
  ]);
  const info = fs.lstatSync(path);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    (process.getuid !== undefined && info.uid !== process.getuid()) ||
    // Windows reports synthetic POSIX mode bits; the user-scoped service
    // directory and ACL are the actual boundary there.
    (process.platform !== 'win32' && (info.mode & 0o777) !== 0o600)
  ) {
    throw new ServiceManifestIntegrityError(
      `Unsafe Station service manifest (expected owned mode 0600): ${path}`,
    );
  }
  let manifest: ServiceManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path, 'utf8')) as ServiceManifest;
  } catch (error) {
    throw new ServiceManifestIntegrityError(
      `Invalid Station service manifest ${path}: ${(error as Error).message}`,
      { cause: error },
    );
  }
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    !['darwin', 'linux', 'win32'].includes(manifest.platform) ||
    !manifest.instanceId ||
    !manifest.unitPath ||
    (manifest.baseDir !== undefined && typeof manifest.baseDir !== 'string') ||
    (manifest.kind !== undefined &&
      manifest.kind !== 'archive' &&
      manifest.kind !== 'source') ||
    (manifest.installRoot !== undefined &&
      (manifest.kind !== 'archive' ||
        typeof manifest.installRoot !== 'string' ||
        manifest.installRoot.length === 0)) ||
    (manifest.features !== undefined &&
      manifest.features !== null &&
      typeof manifest.features !== 'string') ||
    (manifest.allowedOrigins !== undefined &&
      (!Array.isArray(manifest.allowedOrigins) ||
        manifest.allowedOrigins.some(
          (origin) => typeof origin !== 'string' || origin.length === 0,
        ))) ||
    !validManifestOsBackend(manifest)
  ) {
    throw new ServiceManifestIntegrityError(
      `Invalid Station service manifest: ${path}`,
    );
  }
  const reservedReference =
    RESERVED_LAUNCHD_LABELS.some(
      (reserved) =>
        manifest.label === reserved ||
        basename(manifest.unitPath) === `${reserved}.plist`,
    ) ||
    manifest.unitName === RESERVED_SYSTEMD_UNIT ||
    basename(manifest.unitPath) === RESERVED_SYSTEMD_UNIT;
  if (reservedReference) {
    throw new ServiceManifestIntegrityError(
      `Station service manifest conflict: ${path} references reserved dogfood identity ${manifest.label ?? manifest.unitName ?? basename(manifest.unitPath)}`,
    );
  }
  const registrationFields = [
    'platform',
    'label',
    'unitName',
    'unitPath',
    'taskName',
  ] as const;
  const matchesRegistration = (candidate: ServiceRegistration): boolean =>
    registrationFields.every((field) => manifest[field] === candidate[field]);
  // Accept a manifest that describes either the current (post-rename) identity
  // or ANY legacy identity awaiting migration (the launchd label renames,
  // station#1983). A legacy manifest is returned as-is so the install path can
  // boot out the old job and replace it with the io.kontourai label rather
  // than throwing a conflict before migration can run. The reserved-dogfood
  // rejection above already covers every label form.
  const legacyMatch = (legacyRegistrations ?? []).some(matchesRegistration);
  const conflicts: string[] = [];
  if (manifest.instanceId !== instanceId) {
    conflicts.push(
      `instanceId=${JSON.stringify(manifest.instanceId)} (expected ${JSON.stringify(instanceId)})`,
    );
  }
  if (!matchesRegistration(registration) && !legacyMatch) {
    for (const field of registrationFields) {
      if (manifest[field] !== registration[field]) {
        conflicts.push(
          `${field}=${JSON.stringify(manifest[field])} (expected ${JSON.stringify(registration[field])})`,
        );
      }
    }
  }
  if (conflicts.length > 0) {
    throw new ServiceManifestIntegrityError(
      `Station service manifest conflict for ${instanceId}: ${conflicts.join('; ')}`,
    );
  }
  return manifest;
}

function writeManifest(
  fs: ServiceFs,
  path: string,
  manifest: ServiceManifest,
  run: CommandRunner,
  hardenPaths: typeof hardenWindowsPathsTrusted = hardenWindowsPathsTrusted,
): void {
  const serviceDir = dirname(path);
  const tempPath = join(
    serviceDir,
    `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`,
  );
  ensureWindowsDirectoriesTrusted(run, [dirname(serviceDir), serviceDir]);
  fs.mkdirSync(serviceDir, { mode: 0o700, recursive: true });
  fs.chmodSync(serviceDir, 0o700);
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      mode: 0o600,
    });
    fs.chmodSync(tempPath, 0o600);
    fs.renameSync(tempPath, path);
    hardenPaths(run, [{ kind: 'file', path }]);
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}

function restoreManifest(
  fs: ServiceFs,
  path: string,
  priorContent: string | null,
  run: CommandRunner,
  hardenPaths: typeof hardenWindowsPathsTrusted = hardenWindowsPathsTrusted,
): void {
  if (priorContent === null) {
    fs.rmSync(path, { force: true });
    return;
  }
  ensureWindowsDirectoriesTrusted(run, [dirname(path)]);
  const tempPath = join(
    dirname(path),
    `.${basename(path)}.${process.pid}.${randomUUID()}.restore.tmp`,
  );
  try {
    fs.writeFileSync(tempPath, priorContent, { mode: 0o600 });
    fs.chmodSync(tempPath, 0o600);
    fs.renameSync(tempPath, path);
    hardenPaths(run, [{ kind: 'file', path }]);
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}

export function captureServicePath(
  run: CommandRunner,
  fs: ServiceFs,
  location?: ServiceCodeLocation,
): string {
  const { accepted, nodeDir } = collectServicePathCandidates(run, fs, {
    nodeDir: location ? serviceNodeDirectory(location) : undefined,
  });
  if (!accepted.includes(nodeDir)) {
    throw new Error(
      `Unsafe Node executable directory for service PATH: ${nodeDir}`,
    );
  }
  return accepted.join(':');
}

/**
 * station#2689: the service a command addresses. A flagless command from a
 * source checkout resolves to the checkout's development instance id
 * (`resolveServiceInstanceId`) — but before that rule, the same commands (and
 * `setup local`) installed `default` into this very home, so a manifest may
 * already name a different service for this checkout. Manifests come first:
 * exactly one in the home whose `repoPath` is this checkout is the service,
 * whatever its name; several refuse; none falls back to the derived id.
 * Only the implicit development case consults them — an explicit
 * `--instance` or an explicit home is taken as stated, exactly as before.
 */
function resolveServiceTarget(
  lifecycle: ServiceLifecycleArgs,
  fs: ServiceFs,
): string {
  const derived = resolveServiceInstanceId({
    cwd: CWD,
    homeSource: lifecycle.homeSource,
    instanceName: lifecycle.instanceName,
    projectHome: lifecycle.baseDir,
    serverPort: lifecycle.serverPort,
    uiPort: lifecycle.uiPort,
  });
  if (
    lifecycle.instanceName?.trim() ||
    lifecycle.homeSource !== 'default' ||
    derived !== sourceCheckoutDevInstanceId()
  ) {
    return derived;
  }
  const owned = checkoutServiceManifests(fs, lifecycle.baseDir);
  if (owned.length === 0) return derived;
  if (owned.length > 1) {
    throw new Error(
      [
        `Several Station user services in ${lifecycle.baseDir} belong to this checkout: ${owned.join(', ')}.`,
        'Pass --instance=<name> to choose one.',
      ].join('\n'),
    );
  }
  const [existing] = owned as [string];
  if (existing !== derived) {
    // stderr: `status --json` owns stdout.
    console.error(
      `Using Station user service ${existing}, already installed for this checkout in ${lifecycle.baseDir} (pass --instance to address another).`,
    );
  }
  return existing;
}

/**
 * Instance ids of the manifests in `<home>/service/` recorded for THIS
 * checkout (`repoPath` is what install writes: the checkout's realpath). A
 * manifest that does not parse refuses the command: it may be this checkout's
 * own service, and skipping it would install a second unit beside it. The
 * chosen manifest is still read with full validation by the caller.
 */
function checkoutServiceManifests(fs: ServiceFs, baseDir: string): string[] {
  const serviceDir = join(baseDir, 'service');
  if (!fs.existsSync(serviceDir)) return [];
  const repoPath = fs.realpathSync(CWD);
  const owned: string[] = [];
  for (const entry of fs.readdirSync(serviceDir)) {
    const name = String(entry);
    if (!name.endsWith('.json')) continue;
    let manifest: Partial<ServiceManifest> | null = null;
    try {
      manifest = JSON.parse(
        fs.readFileSync(join(serviceDir, name), 'utf8'),
      ) as Partial<ServiceManifest>;
    } catch (error) {
      throw new Error(
        `Cannot tell which Station user service in ${serviceDir} belongs to this checkout: ${name} is not a readable service manifest (${error instanceof Error ? error.message : String(error)}).\nRepair or remove it, or pass --instance=<name> to choose a service explicitly.`,
      );
    }
    if (
      manifest &&
      typeof manifest === 'object' &&
      manifest.instanceId === name.slice(0, -'.json'.length) &&
      manifest.repoPath === repoPath
    ) {
      owned.push(manifest.instanceId);
    }
  }
  return owned.sort();
}

/**
 * station#2689: from a source checkout the launcher selects the development
 * channel and exports this checkout's derived instance id (see
 * `sourceCheckoutDevInstanceId`), so with no --home/--base/STATION_HOME the
 * home is `<STATION_ROOT>/instances/dev/<that id>`. With no --instance the
 * service simply takes that id (`resolveServiceInstanceId`). An EXPLICIT
 * --instance naming anything else contradicts that home — it would bind a
 * machine-wide unit name such as `default` to one worktree's development
 * home — so the install refuses and says how to state what was meant.
 */
function assertInstallDoesNotBorrowDevHome(
  instanceId: string,
  lifecycle: ServiceLifecycleArgs,
): void {
  if (!lifecycle.instanceName?.trim()) return;
  if (lifecycle.homeSource !== 'default') return;
  const devInstanceId = sourceCheckoutDevInstanceId();
  if (!devInstanceId || instanceId === devInstanceId) return;
  throw new Error(
    [
      `Refusing to install Station user service ${instanceId} into this source checkout's development home ${lifecycle.baseDir}.`,
      `That home belongs to the development instance ${devInstanceId}; it was chosen because no --home, --base, or STATION_HOME was given.`,
      `  --instance=${devInstanceId}  names the service after the home it runs in.`,
      `  --instance=${instanceId} --base=${lifecycle.baseDir}  keeps an existing ${instanceId} service where it is.`,
      `  --instance=${instanceId} --home=<dir>  moves the ${instanceId} service to its own durable home (data in the current home is not copied).`,
    ].join('\n'),
  );
}

export function assertServiceIdentityAvailable(instanceId: string): void {
  const unitName = `station-${instanceId}.service`;
  const labels = [
    `io.kontourai.station.${instanceId}`,
    `io.kontourai.station-${instanceId}`,
    `ai.kontour.station.${instanceId}`,
    `ai.kontour.station-${instanceId}`,
    `ai.kontour.command-station.${instanceId}`,
  ];
  if (
    unitName === RESERVED_SYSTEMD_UNIT ||
    labels.some((label) =>
      (RESERVED_LAUNCHD_LABELS as readonly string[]).includes(label),
    )
  ) {
    throw new Error(
      `Service instance "${instanceId}" is reserved for Station dogfood infrastructure`,
    );
  }
}

/**
 * The registry entry's `env` can carry arbitrary operator secrets (e.g.
 * `API_TOKEN`), so status output must never serialize it. Project the entry to
 * its non-secret identity fields plus a safe `allowedOrigins` derived from
 * `env.ALLOWED_ORIGINS`; drop `env` entirely. Dropping the whole `env` map
 * (rather than allowlisting keys) keeps this safe as future operator env is
 * added.
 */
function redactRegistryForStatus(
  registry: ReturnType<typeof readInstanceRegistry>['instances'][string] | null,
): InstanceState['registry'] {
  if (registry === null) return null;
  return {
    port: registry.port,
    ...(registry.uiPort === undefined ? {} : { uiPort: registry.uiPort }),
    type: registry.type,
    ...(registry.checkout === undefined ? {} : { checkout: registry.checkout }),
    ...(registry.channel === undefined ? {} : { channel: registry.channel }),
    ...(registry.buildSha === undefined ? {} : { buildSha: registry.buildSha }),
    ...(registry.builtAt === undefined ? {} : { builtAt: registry.builtAt }),
    ...(registry.status === undefined ? {} : { status: registry.status }),
    ...(registry.pid === undefined ? {} : { pid: registry.pid }),
    ...(registry.startedAt === undefined
      ? {}
      : { startedAt: registry.startedAt }),
    allowedOrigins:
      registry.env?.ALLOWED_ORIGINS?.split(',').filter(Boolean) ?? [],
  };
}

/**
 * One line (and, when an operator must act, the command) for a launcher-run
 * archive's update (#2675 D3), from the same reader the server uses. This
 * is where `needs-operator` is visible: in that state the launcher runs no
 * Station, so no client can ask a server about it.
 */
function describeServiceUpdate(
  progress: ServiceUpdateProgress,
  recovery: string | null,
): string[] {
  switch (progress.state) {
    case 'idle':
      return [];
    case 'unavailable':
      return [
        'unreadable (the launcher state or a request file cannot be read)',
      ];
    case 'queued':
      return [
        progress.intent === 'stage'
          ? 'download requested, not yet picked up'
          : 'requested, not yet picked up',
      ];
    case 'staging':
      if (progress.intent === 'apply')
        return ['handing the downloaded release to the launcher'];
      if (
        progress.stagePhase === 'downloading' &&
        progress.downloadedBytes !== undefined &&
        progress.totalBytes !== undefined
      )
        return [
          `downloading the release (${progress.downloadedBytes} of ${progress.totalBytes} bytes)`,
        ];
      return [
        progress.stagePhase === 'verifying'
          ? 'verifying the downloaded release'
          : progress.stagePhase === 'installing'
            ? 'installing the downloaded release'
            : 'downloading and verifying the release',
      ];
    case 'staged':
      return [
        `${progress.version} downloaded and verified at ${progress.stagedAt}; it runs once the update is applied (restart)`,
      ];
    case 'updating':
      return [
        `${progress.fromVersion} -> ${progress.targetVersion}: ${progress.phase} (trial attempt ${progress.attempts})`,
      ];
    case 'committed':
      return [
        `updated ${progress.fromVersion} -> ${progress.targetVersion} at ${progress.finishedAt}`,
      ];
    case 'rolled-back':
    case 'failed':
      return [
        `update to ${progress.targetVersion} ${progress.state} (${progress.reason}) at ${progress.finishedAt}; runs ${progress.fromVersion}`,
      ];
    case 'needs-operator':
      return [
        `NEEDS A DECISION: the update to ${progress.targetVersion} didn't finish, and the earlier data wasn't put back (${progress.reason}, ${progress.restoreAttempts} attempts). Station stays closed so nothing gets overwritten.`,
        // Not stop and start: an installed launcher restores on every start.
        `Don't restart the service.${recovery ? ` ${recovery}` : ''}`,
      ];
    case 'up-to-date':
      return [`already the newest release (${progress.version})`];
    case 'staging-failed':
    case 'rejected':
      return [`last request ${progress.state}: ${progress.reason}`];
  }
}

/**
 * A manifest in the home a command read that does not describe the installed
 * unit (#4196). launchd labels and systemd units are named by instance id
 * alone, so reinstalling an instance from another `--base` rewrites the unit
 * but leaves this home's earlier manifest behind.
 */
interface StaleServiceManifest {
  /** The unit's own `--allowed-origin` flags: what the service runs with. */
  allowedOrigins: string[];
  manifestPath: string;
  unitHome: string;
  /** The manifest in the unit's home, when it could be read. */
  unitManifest: ServiceManifest | null;
  unitManifestPath: string;
  /** Why the unit home's manifest could not be read. */
  unitManifestReason?: string;
  unitManifestState: 'absent' | 'present' | 'unreadable';
  unitPath: string;
  /**
   * The unit's own `--port`, `--ui-port` and `--host` flags, as the unit
   * spells them, for a refusal that cannot read them from a manifest.
   */
  unitRunFlags: string[];
}

/**
 * The listening flags an installed unit runs with, shell-quoted, in the order
 * renderServiceCommand writes them. A reinstall from another home would not
 * carry them over (#4238).
 */
function unitListeningFlags(
  configuration: ServiceInstallConfiguration,
): string[] {
  const flags: string[] = [];
  if (typeof configuration.serverPort === 'number')
    flags.push(`--port=${configuration.serverPort}`);
  if (typeof configuration.uiPort === 'number')
    flags.push(`--ui-port=${configuration.uiPort}`);
  if (typeof configuration.host === 'string')
    flags.push(`--host=${shellArgument(configuration.host)}`);
  return flags;
}

/**
 * Printed, never performed: removal is the operator's decision. Offered only
 * while the unit's home holds its own readable manifest, so the stale one is
 * never the only record of the service.
 */
function staleManifestRemoval(stale: StaleServiceManifest): string | null {
  return stale.unitManifestState === 'present'
    ? `rm -- ${shellArgument(stale.manifestPath)}`
    : null;
}

/**
 * What a bare `service install` from this home changes about the installed
 * unit: it takes this home's ports and host and no allowed origins, so the
 * refusal names the unit's own values to pass instead (#4238).
 */
function reinstallChanges(stale: StaleServiceManifest): string {
  const kept = [
    ...stale.unitRunFlags,
    ...stale.allowedOrigins.map(
      (origin) => `--allowed-origin=${shellArgument(origin)}`,
    ),
  ];
  return kept.length === 0
    ? "on this home's ports and host, with no allowed origins"
    : `on this home's ports and host, with no allowed origins, unless you pass the installed unit's ${kept.join(' ')}`;
}

/** Whether both paths name one existing file (device and inode). */
function sameExistingFile(left: string, right: string, fs: ServiceFs): boolean {
  try {
    const a = fs.lstatSync(left);
    const b = fs.lstatSync(right);
    return a.dev === b.dev && a.ino === b.ino;
  } catch {
    return false;
  }
}

/**
 * The installed launchd or systemd unit's home, when it is not `home`, and
 * the state of the manifest there. Null when both name one manifest file, on
 * Windows (whose wrapper lives in the manifest's own home), or
 * when the unit cannot be read: the remedy explains those. Station's
 * renderServiceCommand always writes `--base`; a unit without one names no
 * home to compare, so it is not called stale.
 */
function findStaleServiceManifest(
  manifest: ServiceManifest,
  manifestPath: string,
  home: string,
  dependencies: {
    fs: ServiceFs;
    readManifestAt: (path: string) => ServiceManifest | null;
    run: CommandRunner;
  },
): StaleServiceManifest | null {
  const { fs } = dependencies;
  if (manifest.platform === 'win32') return null;
  let installed: ReturnType<typeof readInstalledServiceRun>;
  try {
    installed = readInstalledServiceRun(
      readInstalledServiceUnit(manifest, dependencies),
    );
  } catch {
    return null;
  }
  if ('reason' in installed) return null;
  const { allowedOrigins, baseDir } = installed.configuration;
  if (typeof baseDir !== 'string' || sameRuntimePath(baseDir, home)) {
    return null;
  }
  const unitManifestPath = join(baseDir, 'service', basename(manifestPath));
  // Homes compare by path text, so a symlinked parent (or macOS /tmp and
  // /private/tmp) spells one home two ways. One manifest file, by device
  // and inode, is never stale: its "removal" would delete the live one.
  if (sameExistingFile(unitManifestPath, manifestPath, fs)) return null;
  let unitManifest: ServiceManifest | null = null;
  let unitManifestState: StaleServiceManifest['unitManifestState'];
  let unitManifestReason: string | undefined;
  try {
    // An unreadable service directory hides the manifest from existsSync,
    // so list it first: only a missing one means no manifest.
    fs.readdirSync(join(baseDir, 'service'));
    unitManifest = dependencies.readManifestAt(unitManifestPath);
    unitManifestState = unitManifest === null ? 'absent' : 'present';
  } catch (error) {
    if (error instanceof ServiceManifestIntegrityError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      unitManifestState = 'absent';
    } else {
      unitManifestState = 'unreadable';
      unitManifestReason =
        error instanceof Error ? error.message : String(error);
    }
  }
  return {
    allowedOrigins: Array.isArray(allowedOrigins)
      ? (allowedOrigins as string[])
      : [],
    manifestPath,
    unitHome: baseDir,
    unitManifest,
    unitManifestPath,
    ...(unitManifestReason === undefined ? {} : { unitManifestReason }),
    unitManifestState,
    unitPath: manifest.unitPath,
    unitRunFlags: unitListeningFlags(installed.configuration),
  };
}

function renderStatus(
  state: InstanceState,
  scheduling: ServiceSchedulingPolicy,
  servicePath: ServicePathDrift | null,
  remedy: ServiceInstallRemedy,
  json: boolean,
  update: ServiceUpdateProgress | null = null,
  staleManifest: StaleServiceManifest | null = null,
  recovery: { advice: string | null; kept: string[] } = {
    advice: null,
    kept: [],
  },
  failedStarts: StartRecord | null = null,
): void {
  const installed = state.installation !== 'absent';
  const schedulingHealthy = isSchedulingPolicyHealthy(scheduling);
  const healthy =
    installed &&
    state.manifest === 'present' &&
    state.supervisor.state === 'active' &&
    state.supervisor.enabled !== false &&
    state.supervisor.linger !== false &&
    state.ready &&
    schedulingHealthy;
  const { state: _identityState, ...instance } = state.identity;
  const result = {
    healthy,
    installed,
    instance,
    manifest: state.manifestDetails,
    registry: state.registry,
    scheduling,
    ...(servicePath === null ? {} : { servicePath }),
    unit: state.unit,
    ...(update === null ? {} : { update }),
    ...(failedStarts === null
      ? {}
      : {
          failedStarts: {
            failures: failedStarts.failures,
            lastAt: new Date(failedStarts.lastAt).toISOString(),
            says: failedStarts.says,
          },
        }),
    ...(staleManifest === null
      ? {}
      : {
          staleManifest: {
            path: staleManifest.manifestPath,
            removeCommand: staleManifestRemoval(staleManifest),
            unitHome: staleManifest.unitHome,
            unitManifest: staleManifest.unitManifestState,
            ...(staleManifest.unitManifestReason === undefined
              ? {}
              : { unitManifestReason: staleManifest.unitManifestReason }),
            unitPath: staleManifest.unitPath,
          },
        }),
  };
  if (json) {
    console.log(JSON.stringify(result));
    return;
  }
  console.log('LAYER          STATUS');
  console.log(`installation   ${installed ? 'installed' : 'not installed'}`);
  if (staleManifest !== null) {
    const { manifestPath, unitHome, unitManifestPath, unitPath } =
      staleManifest;
    const base = `pass --base=${shellArgument(unitHome)} to address it`;
    console.log(
      `manifest       stale: ${manifestPath} describes an earlier install; the installed unit ${unitPath} runs from ${unitHome}`,
    );
    const removal = staleManifestRemoval(staleManifest);
    if (staleManifest.unitManifestState === 'present') {
      console.log(
        `               the lines below are read from ${unitHome}; ${base}`,
      );
      console.log(
        `               to remove only the stale manifest (not \`service uninstall\`, which removes the installed unit): ${removal}`,
      );
    } else if (staleManifest.unitManifestState === 'absent') {
      console.log(
        `               ${unitManifestPath} does not exist, so the lines below are read from ${unitHome} without a manifest; ${base}`,
      );
      console.log(
        `               no removal offered: ${manifestPath} is the only manifest that records this service`,
      );
    } else {
      console.log(
        `               ${unitManifestPath} could not be read (${staleManifest.unitManifestReason}), so the lines below are read from ${unitHome} without it; ${base}`,
      );
      console.log(
        '               no removal offered until that manifest can be read',
      );
    }
  }
  console.log(
    `service unit   ${state.supervisor.error !== null ? 'unknown' : state.supervisor.state}`,
  );
  console.log(
    `instance       ${state.identity.found ? 'running' : 'not running'}`,
  );
  console.log(
    `reachability   ${state.ready ? 'identity verified' : 'unhealthy'}`,
  );
  if (failedStarts) console.log(`last starts    ${failedStarts.says}`);
  if (state.allowedOrigins.length) {
    console.log(`origins        ${state.allowedOrigins.join(', ')}`);
  }
  if (update !== null) {
    const [first, ...rest] = describeServiceUpdate(update, recovery.advice);
    if (first !== undefined) console.log(`update         ${first}`);
    for (const line of rest) console.log(`               ${line}`);
  }
  const [kept, ...keptRest] = recovery.kept;
  if (kept !== undefined) console.log(`kept data      ${kept}`);
  for (const line of keptRest) console.log(`               ${line}`);
  // Scheduling and PATH drift share one remedy; print it once, under the
  // first layer that needs it.
  let remedyPrinted = false;
  const printRemedy = () => {
    if (remedyPrinted) return;
    remedyPrinted = true;
    console.log(
      remedy.command
        ? `               run: ${remedy.command}`
        : `               reinstall command unavailable: ${remedy.reason}`,
    );
  };
  if (scheduling.status === 'stale') {
    console.log(
      `scheduling     stale (${scheduling.observed}, expected ${scheduling.expected})`,
    );
    printRemedy();
  } else if (scheduling.status === 'current') {
    console.log(`scheduling     current (${scheduling.observed})`);
  } else if (scheduling.status === 'operator-override') {
    console.log(`scheduling     operator override (${scheduling.observed})`);
  } else {
    console.log(
      `scheduling     unknown (${scheduling.reason ?? 'policy could not be read'})`,
    );
  }
  if (servicePath?.status === 'current') {
    console.log('service PATH   current (matches your login-shell PATH)');
  } else if (servicePath?.status === 'drifted') {
    console.log(
      'service PATH   drifted (captured at install; a reinstall would capture a different PATH now)',
    );
    if (servicePath.missing.length > 0) {
      console.log(
        `               missing from the unit: ${servicePath.missing.join(', ')}`,
      );
    }
    if (servicePath.stale.length > 0) {
      console.log(
        `               no longer captured: ${servicePath.stale.join(', ')}`,
      );
    }
    if (servicePath.reordered) {
      const { position, unit, current } = servicePath.reordered;
      console.log(
        `               same directories in a different order (first difference at shared position ${position + 1}: the unit has ${unit}, a reinstall would put ${current})`,
      );
    }
    console.log(
      servicePath.missing.length > 0
        ? '               engines installed only in a missing directory can go undetected by the service; reinstall to recapture PATH'
        : '               reinstall to recapture PATH',
    );
    printRemedy();
  } else if (servicePath?.status === 'unknown') {
    console.log(`service PATH   unknown (${servicePath.reason})`);
  }
  if (state.supervisor.error !== null) {
    console.log(`backend probe  unknown (${state.supervisor.error})`);
  }
}

/** Read-only OS-service inspection for `station target` and other clients. */
export function inspectServiceInstallation(
  lifecycle: ServiceLifecycleArgs,
  dependencies: ServiceDependencies = {},
): ServiceInspection {
  const platform = dependencies.platform ?? process.platform;
  if (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') {
    throw new Error(`Station user services are unsupported on ${platform}`);
  }
  const fs = dependencies.fs ?? nodeFs;
  const run = dependencies.run ?? defaultRun;
  const instanceId = resolveServiceTarget(lifecycle, fs);
  assertServiceIdentityAvailable(instanceId);
  const inspectedManifestPath = join(
    lifecycle.baseDir,
    'service',
    `${instanceId}.json`,
  );
  const appOwned =
    platform === 'darwin'
      ? readManifestOsBackend(fs, inspectedManifestPath)
      : undefined;
  const registration =
    appOwned !== undefined
      ? smAppServiceRegistration(instanceId, lifecycle)
      : platform === 'darwin'
        ? launchdRegistration(instanceId, lifecycle)
        : platform === 'linux'
          ? systemdRegistration(instanceId, lifecycle)
          : windowsRegistration(instanceId, lifecycle);
  const legacyRegistrations =
    platform === 'darwin' && appOwned === undefined
      ? legacyLaunchdRegistrations(instanceId, lifecycle)
      : undefined;
  const manifest = readManifest(
    fs,
    join(lifecycle.baseDir, 'service', `${instanceId}.json`),
    instanceId,
    registration,
    run,
    legacyRegistrations,
  );
  const registry =
    readInstanceRegistry(lifecycle.baseDir).instances[instanceId] ?? null;
  const target = manifest ?? registration;
  const unit =
    appOwned !== undefined
      ? // No caller-supplied app executable here: report app ownership and
        // never run the path the home's manifest records.
        smAppServiceStatus(target, undefined, { fs, run })
      : platform === 'darwin'
        ? launchdStatus(target, { fs, run })
        : platform === 'linux'
          ? systemdStatus(target, { fs, run })
          : windowsServiceStatus(target, { fs, run });
  return { instanceId, manifest, registry, unit };
}

function createServiceInstancePlatformAdapter(input: {
  existing: ServiceManifest | null;
  registration: ServiceRegistration;
  fs: ServiceFs;
  lifecycle: ServiceLifecycleArgs;
  run: CommandRunner;
  dependencies: ServiceDependencies;
  /**
   * Set for an app-owned registration (#6021): the verified app executable
   * the caller supplied, or undefined when it supplied none.
   */
  appOwned?: { trusted: DesktopOsBackend | undefined };
}): StationInstancePlatformAdapter {
  const { existing, registration, fs, lifecycle, run, dependencies } = input;
  const target = existing ?? registration;
  // The home the supervised service runs with (`service run --base=<home>`),
  // whose Station root holds a prebuilt archive's lifecycle record (#2675).
  // `existing` is read from `<lifecycle.baseDir>/service/`, so an existing
  // service runs with this same home.
  const stateHome = lifecycle.baseDir;
  const unitStatus = () =>
    input.appOwned !== undefined
      ? smAppServiceStatus(target, input.appOwned.trusted, { fs, run })
      : target.platform === 'darwin'
        ? launchdStatus(target, { fs, run })
        : target.platform === 'linux'
          ? systemdStatus(target, { fs, run })
          : windowsServiceStatus(target, { fs, run });
  const supervisorState = (
    unit: Record<string, boolean | string | null>,
  ): InstanceState['supervisor'] => ({
    state:
      typeof unit.error === 'string' || unit.active === null
        ? 'unknown'
        : unit.active === true
          ? 'active'
          : 'inactive',
    present: unit.present === true,
    enabled: typeof unit.enabled === 'boolean' ? unit.enabled : null,
    linger: typeof unit.linger === 'boolean' ? unit.linger : null,
    error: typeof unit.error === 'string' ? unit.error : null,
  });
  return {
    acquireInstanceLock: (ref, options) => {
      const serviceDirectory = join(lifecycle.baseDir, 'service');
      // The lock is intentionally one contained, owner-only file per
      // normalized instance. It neither serializes unrelated instances nor
      // follows a caller-controlled path outside Station's service directory.
      ensureWindowsDirectoriesTrusted(run, [
        dirname(serviceDirectory),
        serviceDirectory,
      ]);
      fs.mkdirSync(serviceDirectory, { mode: 0o700, recursive: true });
      fs.chmodSync(serviceDirectory, 0o700);
      return acquireFileMutationLock(
        join(serviceDirectory, `${ref.instanceId}.reconcile`),
        { timeoutMs: options.timeoutMs },
      );
    },
    async inspect(ref) {
      const unit = unitStatus();
      const status = await collectInstanceStatus(ref.instanceId, {
        projectHome: stateHome,
      });
      const supervisor = supervisorState(unit);
      const registry =
        readInstanceRegistry(lifecycle.baseDir).instances[ref.instanceId] ??
        null;
      return {
        version: STATION_INSTANCE_STATE_VERSION,
        instance: ref,
        manifest: existing === null ? 'absent' : 'present',
        manifestDetails: existing,
        allowedOrigins: existing?.allowedOrigins ?? [],
        registry: redactRegistryForStatus(registry),
        installation:
          existing !== null
            ? 'managed'
            : supervisor.present ||
                supervisor.state === 'active' ||
                supervisor.enabled === true
              ? 'orphaned'
              : 'absent',
        supervisor,
        unit: unit as InstanceState['unit'],
        identity: {
          state: status.healthy
            ? 'healthy'
            : status.found
              ? 'unhealthy'
              : 'absent',
          healthy: status.healthy,
          found: status.found,
          instanceId: status.instanceId,
          ...(status.bootId === undefined ? {} : { bootId: status.bootId }),
          ...(status.sha === undefined ? {} : { sha: status.sha }),
          server: status.server,
          ui: status.ui,
        },
        ready: status.healthy,
        ports: {
          server: existing?.serverPort ?? null,
          ui: existing?.uiPort ?? null,
        },
      };
    },
    async start() {
      if (!existing) throw new Error('Station service is not installed');
      if (existing.platform === 'darwin') startLaunchd(existing, { fs, run });
      else if (existing.platform === 'linux')
        startSystemd(existing, { fs, run });
      else {
        assertWindowsServiceExecutionTrusted(existing, lifecycle, run);
        startWindowsService(existing, { fs, run });
      }
    },
    async stop() {
      if (!existing) throw new Error('Station service is not installed');
      if (existing.platform === 'darwin') stopLaunchd(existing, { fs, run });
      else if (existing.platform === 'linux')
        stopSystemd(existing, { fs, run });
      else
        await stopAndWaitForWindowsSupervisorExit(
          existing.instanceId,
          stateHome,
          existing,
          dependencies,
          fs,
          run,
        );
      if (existing.platform !== 'win32')
        stop({ instanceName: existing.instanceId, stateHome });
    },
    async waitForRunning(ref) {
      try {
        await waitForInstalledServiceIdentity(
          ref.instanceId,
          stateHome,
          dependencies,
        );
        return true;
      } catch {
        return false;
      }
    },
  };
}

/**
 * Starting the service starts its launcher, which puts the earlier data back
 * without asking, and one from an earlier version deletes what is there. An
 * update that is still running is left to it.
 */
async function assertUpdateIsSettled(
  action: 'install' | 'start',
  instanceId: string,
  homeDir: string,
): Promise<void> {
  // A choice that only has to be closed is; no launcher starts before that.
  await finishStationHomeUpdateChoiceWhenReleased(homeDir);
  const hold = readStationHomeUpdateHold(homeDir);
  if (
    !hold ||
    (hold.state === 'pending' && updateLauncherIsRunning(hold.installRoot))
  )
    return;
  throw new Error(
    `Refusing to ${action} Station user service ${instanceId}: ${describeStationHomeUpdateState(hold)}. Station stays closed so nothing gets overwritten. ${describeStationHomeUpdateRecovery(hold)}`,
  );
}

export async function runServiceCommand(
  args: string[],
  lifecycle: ServiceLifecycleArgs,
  dependencies: ServiceDependencies = {},
): Promise<ServiceInstallReceipt | undefined> {
  const [action] = args;
  const platform = dependencies.platform ?? process.platform;
  if (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') {
    throw new Error(`Station user services are unsupported on ${platform}`);
  }
  assertServiceAction(action);
  // The app-owned macOS backend (#6021). Parsed before anything else so a
  // malformed pair refuses without touching the home.
  const requestedOsBackend =
    action === 'run' || action === 'update-home' || action === 'recover'
      ? undefined
      : parseDesktopOsBackendFlags(args.slice(1), platform).backend;
  if (lifecycle.homeSource === '--temp-home') {
    throw new Error('--temp-home cannot be used with service commands');
  }
  if (action !== 'status') askWhoseDataFolder(lifecycle.baseDir);
  if (action === 'update-home') {
    // The launcher's home snapshot (#2675 D). It touches no service backend.
    runServiceUpdateHome(args.slice(1), lifecycle.baseDir);
    return;
  }
  if (action === 'recover') {
    const target = (verb: 'start' | 'stop') => async (instance: string) => {
      await runServiceCommand(
        [verb],
        { ...lifecycle, instanceName: instance },
        dependencies,
      );
    };
    await runServiceRecover(args.slice(1), lifecycle.baseDir, {
      instance: lifecycle.instanceName?.trim(),
      stopService: target('stop'),
      startService: target('start'),
    });
    return;
  }

  const fs = dependencies.fs ?? nodeFs;
  const run = dependencies.run ?? defaultRun;
  const hardenPaths =
    dependencies.hardenWindowsPaths ?? hardenWindowsPathsTrusted;
  const instanceId = resolveServiceTarget(lifecycle, fs);
  assertServiceIdentityAvailable(instanceId);
  // Every service of this home keeps its manifest here, so an existing
  // generation runs with lifecycle.baseDir too: the one home every status
  // read and stop below passes for a prebuilt archive's records (#2675).
  const manifestPath = join(lifecycle.baseDir, 'service', `${instanceId}.json`);
  // The registration an existing app-owned manifest was written with, so it
  // validates without the flag; an explicit flag wins.
  const osBackend =
    requestedOsBackend ??
    (platform === 'darwin'
      ? readManifestOsBackend(fs, manifestPath)
      : undefined);
  const registration =
    osBackend !== undefined
      ? smAppServiceRegistration(instanceId, lifecycle)
      : platform === 'darwin'
        ? launchdRegistration(instanceId, lifecycle)
        : platform === 'linux'
          ? systemdRegistration(instanceId, lifecycle)
          : windowsRegistration(instanceId, lifecycle);
  const legacyRegistrations =
    platform === 'darwin' && osBackend === undefined
      ? legacyLaunchdRegistrations(instanceId, lifecycle)
      : undefined;
  if (
    requestedOsBackend !== undefined &&
    fs.existsSync(manifestPath) &&
    readManifestOsBackend(fs, manifestPath) === undefined
  ) {
    // Moving a CLI-installed launchd service under the app would leave its
    // plist loaded beside the app's agent. CLI installs stay as they are.
    throw new Error(
      `Station user service ${instanceId} was installed from the command line. Keep using it as is, or uninstall it with \`station service uninstall --instance=${shellArgument(instanceId)}\` before the Station app manages it.`,
    );
  }
  const existing = readManifest(
    fs,
    manifestPath,
    instanceId,
    registration,
    run,
    legacyRegistrations,
  );
  const priorManifestContent = existing
    ? fs.readFileSync(manifestPath, 'utf8')
    : null;
  // The only app executable any action here may run: the caller's own flag,
  // positively verified, and matching what the manifest recorded.
  const recordedOsBackend: DesktopOsBackend | undefined =
    existing?.osBackend !== undefined &&
    existing.registrationHelper !== undefined
      ? {
          osBackend: existing.osBackend,
          registrationHelper: existing.registrationHelper,
        }
      : undefined;
  const verifiedOsBackend = (): DesktopOsBackend =>
    trustedRegistrationHelper(fs, requestedOsBackend, recordedOsBackend);
  const appOwnedAdapter =
    osBackend === undefined
      ? undefined
      : {
          trusted:
            requestedOsBackend === undefined ? undefined : verifiedOsBackend(),
        };
  const priorRegistryEntry =
    readInstanceRegistry(lifecycle.baseDir).instances[instanceId] ?? null;

  if (action === 'run') {
    await superviseService({ ...lifecycle, instanceName: instanceId });
    return;
  }

  if (
    existing?.osBackend !== undefined &&
    (action === 'start' || action === 'stop')
  ) {
    console.error(describeAppOwnedServiceAction(action, instanceId));
    process.exitCode = 1;
    return;
  }

  if (action === 'install') {
    await assertUpdateIsSettled('install', instanceId, lifecycle.baseDir);
    assertSupportedNodeVersion();
    assertInstallDoesNotBorrowDevHome(instanceId, lifecycle);
    // Establish the home identity FIRST, while the home is still fresh — before
    // the registry write below makes it non-empty. Writing instances.json into
    // an unestablished home would otherwise trip the fresh-home schema guard
    // (STATION_HOME_RESET_REQUIRED) on the subsequent sync.
    // Verify the app executable before the home or registry changes.
    const installOsBackend =
      osBackend === undefined ? undefined : verifiedOsBackend();
    ensureStationHomeSchemaSync(lifecycle.baseDir);
    const registryEntry =
      readInstanceRegistry(lifecycle.baseDir).instances[instanceId] ?? null;
    // Origin policy derives only from a prior SERVICE entry. A foreign-typed
    // (CLI) entry at this id must neither seed ALLOWED_ORIGINS nor have its
    // env carried into the service record — the same inheritance class as
    // #3047's pid/birth chimera, through env instead — and its presence must
    // not suppress the manifest migration bridge below.
    const priorServiceEntry =
      registryEntry?.type === 'service' ? registryEntry : null;
    // The registry is the durable authority. The manifest only seeds an
    // absent registry entry during the one-time migration bridge.
    const effectiveAllowedOrigins = (
      lifecycle.clearAllowedOrigins
        ? []
        : (lifecycle.allowedOrigins ??
          priorServiceEntry?.env?.ALLOWED_ORIGINS?.split(',').filter(Boolean) ??
          (priorServiceEntry === null ? existing?.allowedOrigins : undefined) ??
          [])
    ).map(parseAllowedOriginFlag);
    lifecycle = {
      ...lifecycle,
      allowedOrigins: effectiveAllowedOrigins,
      // Same derivation as the CLI spawn path: `--base` selects baseDir but
      // never reaches process.env, so a bare call would pin the shared
      // ~/.station root against an isolated home.
      //
      // Undefined for a self-rooted base, and the generated unit then carries
      // no root: spelling out `STATION_ROOT === STATION_HOME` is what the
      // runtime home guard reads as a home swallowing a root it does not own,
      // so the installed service would refuse to boot. The runtime derives the
      // same root from STATION_HOME alone.
      stationRoot: spawnedStationRoot(lifecycle.baseDir, process.env),
    };
    // ONE-OWNER PRE-CHECK (station#3047): refuse before any backend mutation
    // when the registry id is held by a LIVE process this install does not
    // own — ordinarily a CLI `station start` under the shared default id
    // (both surfaces resolve ids through resolveLifecycleInstanceId, except
    // the development-checkout case handled just below).
    // Proceeding used to upsert-merge over that entry, inheriting the CLI
    // process's pid/birth into a `type: 'service'` chimera that flipped
    // Desktop's home-ownership decision. Dead entries do not refuse — the
    // authoritative claim below replaces them cleanly. The claim re-checks
    // this under the mutation lock; this early copy only exists so the
    // common case fails in milliseconds with nothing to roll back (#1983
    // keeps the registry write itself after the fallible backend ops).
    // Type-aware (station#3064): a live SERVICE entry at this id is THIS
    // unit's own supervisor — the backend install protocol stops and
    // replaces that generation itself, so reinstall must not refuse on it.
    // A live entry of any other type is a foreign writer and still refuses.
    if (
      registryEntry &&
      registryEntry.type !== 'service' &&
      entryOwnedByLiveProcess(registryEntry)
    ) {
      throw new Error(
        `Instance id '${instanceId}' is owned by a live process (pid ${registryEntry.pid}, type '${registryEntry.type}'${registryEntry.checkout ? `, from ${registryEntry.checkout}` : ''}). Stop it first (\`station stop --instance=${instanceId}\` from its checkout) or install under a distinct --instance name.`,
      );
    }
    // station#2689: a source-checkout service without --instance takes the
    // development instance id (resolveServiceInstanceId), but `station start`
    // from the same checkout — or another checkout's service in a shared dev
    // home — still holds this very home under the lifecycle id (`default`).
    // The check above no longer sees that entry, so look it up too.
    const lifecycleInstanceId = resolveLifecycleInstanceId({
      cwd: CWD,
      instanceName: lifecycle.instanceName,
      projectHome: lifecycle.baseDir,
      serverPort: lifecycle.serverPort,
      uiPort: lifecycle.uiPort,
    });
    const lifecycleEntry =
      lifecycleInstanceId === instanceId
        ? null
        : (readInstanceRegistry(lifecycle.baseDir).instances[
            lifecycleInstanceId
          ] ?? null);
    // Unlike the check above, a live SERVICE entry refuses too: it is not this
    // unit's own supervisor (manifest-first resolution already chose that
    // service when it belongs to this checkout), so it is a second writer.
    if (lifecycleEntry && entryOwnedByLiveProcess(lifecycleEntry)) {
      throw new Error(
        `Station home ${lifecycle.baseDir} is in use by instance '${lifecycleInstanceId}' (pid ${lifecycleEntry.pid}, type '${lifecycleEntry.type}'${lifecycleEntry.checkout ? `, from ${lifecycleEntry.checkout}` : ''}), which service '${instanceId}' would share. Stop it first (\`station stop --instance=${lifecycleInstanceId}\` from its checkout).`,
      );
    }
    // ONE HOST OWNER (#2961, ADR 0020 D4): a home has at most one live host
    // — this service or a Station Desktop sidecar. Refuse while another
    // live one holds it, before any backend mutation. The claim below
    // re-checks under the registry lock; this early copy only spares the
    // common case a backend install and rollback.
    const hostOwners = liveHostOwners(
      readInstanceRegistry(lifecycle.baseDir),
      instanceId,
    );
    if (hostOwners.length > 0) {
      throw new Error(
        describeServiceHostRefusal(
          { instanceName: instanceId, home: lifecycle.baseDir },
          hostOwners,
        ),
      );
    }
    // service run builds stale artifacts before it can publish an identity.
    // Do that before replacing the old supervisor so the bounded readiness
    // poll observes only the new generation's boot, not its cold UI build.
    await (dependencies.prepareServiceBuild ?? prepareServiceBuild)(
      lifecycle,
      instanceId,
    );
    const location = resolveServiceCodeLocation({
      codeRoot: dependencies.codeRoot ?? LIFECYCLE_CODE_ROOT,
      execPath: process.execPath,
      fs,
      platform,
    });
    // An installer-owned archive's unit runs the fixed launcher (#2675 D),
    // which must be in place before the backend loads the unit. On Windows
    // it is placed once a service that runs it has stopped (installBackend):
    // its frozen node.exe cannot be replaced while it runs.
    const placeLauncher = () => {
      if (location.kind === 'archive' && location.installRoot !== undefined)
        installServiceLauncher(
          fs,
          location.installRoot,
          // This host's spelling of the unit's `current`.
          join(location.installRoot, 'current'),
          platform,
        );
    };
    if (platform !== 'win32') placeLauncher();
    // A backend reinstall has an owned prior supervisor. Retain its verified
    // boot identity and require readiness to observe a different one after
    // the backend has stopped and replaced it.
    const priorInstance = existing
      ? await collectInstanceStatus(instanceId, {
          projectHome: lifecycle.baseDir,
        })
      : undefined;
    const replacedBootId = priorInstance?.healthy
      ? priorInstance.bootId
      : undefined;
    const priorWindowsTask =
      existing?.platform === 'win32'
        ? windowsServiceStatus(existing, { fs, run })
        : undefined;
    if (typeof priorWindowsTask?.error === 'string') {
      throw new Error(
        `Cannot reinstall Station Task Scheduler service while backend status is unknown: ${priorWindowsTask.error}`,
      );
    }
    // Reserve with the installer's live identity before the backend can spawn
    // a supervisor. Policy without a live pid would leave Desktop unfenced.
    const serviceEntry = {
      port: lifecycle.serverPort,
      uiPort: lifecycle.uiPort,
      type: 'service' as const,
      status: 'installing',
      pid: process.pid,
      birth: lookupProcessBirthFingerprint(process.pid) ?? undefined,
      env: {
        ...priorServiceEntry?.env,
        ALLOWED_ORIGINS: effectiveAllowedOrigins.join(','),
      },
    };
    const claimInstallHost = () =>
      claimHostOwner(instanceId, {
        home: lifecycle.baseDir,
        type: 'service',
        publish: () => serviceEntry,
      });
    const claim = claimInstallHost();
    if (!claim.won) {
      throw new Error(
        claim.reason === 'host-owned'
          ? describeServiceHostRefusal(
              { instanceName: instanceId, home: lifecycle.baseDir },
              claim.owners,
            )
          : `Instance id '${instanceId}' was claimed by a live process during installation. Stop that process or install under a distinct --instance name.`,
      );
    }
    const restoreRegistry = (): void => {
      if (priorRegistryEntry === null)
        removeInstance(instanceId, lifecycle.baseDir);
      else replaceInstance(instanceId, priorRegistryEntry, lifecycle.baseDir);
    };
    const common = { ...location, fs, lifecycle, run };
    const installBackend = async () => {
      if (existing?.platform === 'win32') {
        // Task Scheduler's /End can leave the Node child alive after its cmd
        // wrapper exits. Converge both the exact lifecycle instance and task
        // before the backend can replace its wrapper.
        await stopAndWaitForWindowsSupervisorExit(
          instanceId,
          lifecycle.baseDir,
          existing,
          dependencies,
          fs,
          run,
        );
      }
      if (platform === 'win32') placeLauncher();
      if (platform === 'darwin' && installOsBackend !== undefined)
        return installSmAppService(instanceId, {
          ...common,
          backend: installOsBackend,
          servicePath: captureServicePath(run, fs, location),
          ...(priorInstance?.found
            ? {
                stopOwnedInstance: () =>
                  stop({
                    instanceName: instanceId,
                    stateHome: lifecycle.baseDir,
                  }),
              }
            : {}),
        });
      return platform === 'darwin'
        ? installLaunchd(instanceId, {
            ...common,
            servicePath: captureServicePath(run, fs, location),
            ...(priorInstance?.found
              ? {
                  stopOwnedInstance: () =>
                    stop({
                      instanceName: instanceId,
                      stateHome: lifecycle.baseDir,
                    }),
                }
              : {}),
          })
        : platform === 'linux'
          ? installSystemd(instanceId, {
              ...common,
              servicePath: captureServicePath(run, fs, location),
            })
          : installWindowsService(instanceId, common);
    };
    let manifest: Awaited<ReturnType<typeof installBackend>>;
    try {
      manifest = await installBackend();
    } catch (error) {
      try {
        restoreRegistry();
      } catch (restoreError) {
        throw new Error(
          `Service backend start failed (${(error as Error).message}); registry reservation restore also failed (${(restoreError as Error).message})`,
        );
      }
      throw error;
    }
    manifest.installedAt = (
      dependencies.now ?? (() => new Date())
    )().toISOString();
    manifest.baseDir = lifecycle.baseDir;
    manifest.stationRoot = lifecycle.stationRoot;
    manifest.allowedOrigins = effectiveAllowedOrigins;
    let rolledBack = false;
    const compensate = async (
      options: { restoreRegistry?: boolean } = {},
    ): Promise<void> => {
      let replacementBootId: string | undefined;
      if (manifest.platform === 'win32') {
        const replacement = await collectInstanceStatus(instanceId, {
          projectHome: lifecycle.baseDir,
        });
        replacementBootId = replacement.found ? replacement.bootId : undefined;
        await stopAndWaitForWindowsSupervisorExit(
          instanceId,
          lifecycle.baseDir,
          manifest,
          dependencies,
          fs,
          run,
        );
      }
      if (manifest.rollback) {
        await manifest.rollback();
      } else if (manifest.platform === 'darwin') {
        uninstallLaunchd(manifest, { fs, run });
      } else if (manifest.platform === 'linux') {
        uninstallSystemd(manifest, { fs, run });
      } else {
        uninstallWindowsService(manifest, { fs, run });
      }
      restoreManifest(fs, manifestPath, priorManifestContent, run, hardenPaths);
      if (options.restoreRegistry !== false) {
        if (priorRegistryEntry === null) {
          removeInstance(instanceId, lifecycle.baseDir);
        } else {
          // Exact restore of the captured prior entry — replace, not merge,
          // so no field of the failed install's entry survives into it.
          replaceInstance(instanceId, priorRegistryEntry, lifecycle.baseDir);
        }
      }
      if (manifest.platform === 'win32' && priorWindowsTask?.active === true) {
        // The restored active task must start a new managed identity, not
        // merely inherit the replacement generation that rollback stopped.
        await waitForInstalledServiceIdentity(
          instanceId,
          lifecycle.baseDir,
          dependencies,
          replacementBootId,
        );
      }
    };
    let rollbackPromise: Promise<void> | undefined;
    const receipt: ServiceInstallReceipt = {
      instanceId,
      rollback: () => {
        if (rolledBack) return Promise.resolve();
        if (rollbackPromise) return rollbackPromise;
        rollbackPromise = (async () => {
          try {
            await compensate();
            rolledBack = true;
          } catch (error) {
            throw new Error(
              `Failed to compensate Station user service ${instanceId}: ${(error as Error).message}`,
            );
          }
        })();
        return rollbackPromise;
      },
    };
    try {
      writeManifest(fs, manifestPath, manifest, run, hardenPaths);
    } catch (error) {
      try {
        await receipt.rollback();
      } catch (rollbackError) {
        throw new Error(
          `Service manifest write failed (${(error as Error).message}); backend rollback also failed (${(rollbackError as Error).message})`,
        );
      }
      throw error;
    }
    try {
      await waitForInstalledServiceIdentity(
        instanceId,
        lifecycle.baseDir,
        dependencies,
        replacedBootId,
      );
    } catch (error) {
      try {
        await receipt.rollback();
      } catch (rollbackError) {
        let recoveryDetail: string;
        try {
          // Compensation has already failed to restore the old generation.
          // Reinstall without the replacement stop hook: its prior drain is
          // the failed operation, while this bounded attempt must leave one
          // startable generation on the machine if the backend still can.
          const recoveryClaim = claimInstallHost();
          if (!recoveryClaim.won) {
            throw new Error(
              recoveryClaim.reason === 'host-owned'
                ? describeServiceHostRefusal(
                    { instanceName: instanceId, home: lifecycle.baseDir },
                    recoveryClaim.owners,
                  )
                : `Station service '${instanceId}' lost its registry id during emergency recovery.`,
            );
          }
          const recovered =
            manifest.platform === 'darwin' && installOsBackend !== undefined
              ? installSmAppService(instanceId, {
                  ...common,
                  backend: installOsBackend,
                  servicePath: captureServicePath(run, fs, location),
                })
              : manifest.platform === 'darwin'
                ? installLaunchd(instanceId, {
                    ...common,
                    servicePath: captureServicePath(run, fs, location),
                  })
                : manifest.platform === 'linux'
                  ? installSystemd(instanceId, {
                      ...common,
                      servicePath: captureServicePath(run, fs, location),
                    })
                  : installWindowsService(instanceId, common);
          recovered.installedAt = (
            dependencies.now ?? (() => new Date())
          )().toISOString();
          recovered.allowedOrigins = effectiveAllowedOrigins;
          writeManifest(fs, manifestPath, recovered, run, hardenPaths);
          await waitForInstalledServiceIdentity(
            instanceId,
            lifecycle.baseDir,
            dependencies,
          );
          const status = await collectInstanceStatus(instanceId, {
            projectHome: lifecycle.baseDir,
          });
          recoveryDetail = `A replacement Station generation is running${status.bootId ? ` (boot ID ${status.bootId})` : ''}.`;
        } catch (recoveryError) {
          try {
            const status = await collectInstanceStatus(instanceId, {
              projectHome: lifecycle.baseDir,
            });
            recoveryDetail = status.healthy
              ? `A Station generation remains running${status.bootId ? ` (boot ID ${status.bootId})` : ''}, but emergency recovery failed: ${(recoveryError as Error).message}`
              : `No healthy Station generation could be confirmed running after emergency recovery failed: ${(recoveryError as Error).message}`;
          } catch (statusError) {
            recoveryDetail = `No Station generation could be confirmed running after emergency recovery failed: ${(recoveryError as Error).message}; status check failed: ${(statusError as Error).message}`;
          }
        }
        throw new Error(
          `Station user service ${instanceId} failed readiness (${(error as Error).message}); compensation also failed (${(rollbackError as Error).message}). Emergency recovery attempted. ${recoveryDetail}`,
        );
      }
      throw error;
    }
    console.log(`✓ Installed Station user service ${instanceId}`);
    return receipt;
  }

  // The unit is shared by instance id; this home's manifest may describe
  // an earlier install of it (#4196).
  const staleManifest = existing
    ? findStaleServiceManifest(existing, manifestPath, lifecycle.baseDir, {
        fs,
        readManifestAt: (path) =>
          readManifest(
            fs,
            path,
            instanceId,
            registration,
            run,
            legacyRegistrations,
          ),
        run,
      })
    : null;
  if (
    staleManifest !== null &&
    (action === 'start' || action === 'stop' || action === 'uninstall')
  ) {
    // Acting from here would drive the shared unit while reading, waiting
    // on and cleaning up this home's earlier install.
    const refusal = `Refusing to ${action} Station user service ${instanceId} from ${lifecycle.baseDir}: ${staleManifest.manifestPath} describes an earlier install, and the installed unit ${staleManifest.unitPath} runs from ${staleManifest.unitHome}. Nothing was changed.`;
    const unitHome = shellArgument(staleManifest.unitHome);
    console.error(
      staleManifest.unitManifestState === 'present'
        ? `${refusal} Pass --base=${unitHome} to ${action} the installed service.`
        : // Without a manifest there, start and stop from that home cannot
          // converge either; only these two commands resolve the unit.
          `${refusal} ${staleManifest.unitManifestPath} is ${staleManifest.unitManifestState === 'absent' ? 'missing' : 'unreadable'}, so --base=${unitHome} cannot start or stop it either. Either reinstall it from this home with \`service install --instance=${shellArgument(instanceId)}\` (the unit then runs from ${lifecycle.baseDir}, ${reinstallChanges(staleManifest)}), or remove the installed unit with \`service uninstall --instance=${shellArgument(instanceId)} --base=${unitHome}\`.`,
    );
    process.exitCode = 1;
    return;
  }

  if (action === 'uninstall') {
    // Its manifest is what says that this home is waiting for a decision.
    const unsettled = readStationHomeUpdateHold(lifecycle.baseDir);
    if (unsettled)
      throw new Error(
        `Refusing to uninstall Station user service ${instanceId}: ${describeStationHomeUpdateState(unsettled)}, and removing the service would let Station open data that may be incomplete. ${describeStationHomeUpdateRecovery(unsettled)}. Then uninstall it.`,
      );
    const target = existing ?? registration;
    // A unit with no manifest in this home is still an installed service.
    const unitWasPresent = fs.existsSync(target.unitPath);
    const archiveLauncher =
      existing?.platform === 'win32' &&
      existing.kind === 'archive' &&
      existing.installRoot !== undefined;
    if (archiveLauncher) {
      await stopAndWaitForWindowsSupervisorExit(
        instanceId,
        lifecycle.baseDir,
        existing,
        dependencies,
        fs,
        run,
      );
    }
    if (target.platform === 'darwin' && osBackend !== undefined)
      uninstallSmAppService(target, verifiedOsBackend(), { fs, run });
    else if (target.platform === 'darwin')
      uninstallLaunchd(target, { fs, run });
    else if (target.platform === 'linux') uninstallSystemd(target, { fs, run });
    else uninstallWindowsService(target, { fs, run });
    if (!archiveLauncher)
      stop({ instanceName: instanceId, stateHome: lifecycle.baseDir });
    fs.rmSync(manifestPath, { force: true });
    console.log(
      existing
        ? `✓ Uninstalled Station user service ${instanceId}`
        : unitWasPresent
          ? `✓ Uninstalled Station user service ${instanceId} (its unit ${target.unitPath} had no manifest in ${lifecycle.baseDir})`
          : `✓ Reconciled absent Station user service ${instanceId}`,
    );
    return;
  }

  let observed: InstanceState | undefined;
  if (action === 'start' || action === 'stop') {
    if (action === 'start')
      await assertUpdateIsSettled(
        'start',
        instanceId,
        staleManifest?.unitHome ?? lifecycle.baseDir,
      );
    const reconciler = createStationInstanceReconciler(
      createServiceInstancePlatformAdapter({
        existing,
        registration,
        fs,
        lifecycle,
        run,
        dependencies,
        appOwned: appOwnedAdapter,
      }),
    );
    const outcome = await reconciler.reconcile({
      instance: { version: STATION_INSTANCE_STATE_VERSION, instanceId },
      desired: {
        version: STATION_INSTANCE_STATE_VERSION,
        kind: action === 'start' ? 'running' : 'stopped',
      },
      deadlineMs: dependencies.installReadinessTimeoutMs,
    });
    switch (outcome.kind) {
      case 'converged':
      case 'already-converged':
        observed = outcome.observed;
        break;
      case 'not-installed':
        console.error(
          `Cannot ${action} Station user service ${instanceId}: no service manifest found at ${manifestPath}. Run \`station service install\` first.`,
        );
        process.exitCode = 1;
        return;
      case 'timed-out':
      case 'contended':
      case 'partial':
      case 'failed':
        console.error(
          `${action} reconciliation ${outcome.kind}: ${outcome.reason}`,
        );
        process.exitCode = 1;
        return;
    }
  }

  // The installed unit's own home owns its manifest, registry and running
  // instance; read the reported state there, not from the stale manifest.
  const unitManifest: ServiceManifest | null =
    staleManifest === null ? existing : staleManifest.unitManifest;
  if (staleManifest !== null) {
    const unitLifecycle = { ...lifecycle, baseDir: staleManifest.unitHome };
    const unitState = await createStationInstanceReconciler(
      createServiceInstancePlatformAdapter({
        existing: unitManifest,
        registration,
        fs,
        lifecycle: unitLifecycle,
        run,
        dependencies,
        appOwned: appOwnedAdapter,
      }),
    ).inspect({ version: STATION_INSTANCE_STATE_VERSION, instanceId });
    observed = { ...unitState, allowedOrigins: staleManifest.allowedOrigins };
  }
  observed ??= await createStationInstanceReconciler(
    createServiceInstancePlatformAdapter({
      existing,
      registration,
      fs,
      lifecycle,
      run,
      dependencies,
      appOwned: appOwnedAdapter,
    }),
  ).inspect({ version: STATION_INSTANCE_STATE_VERSION, instanceId });
  const scheduling: ServiceSchedulingPolicy =
    platform === 'win32' &&
    observed.unit.present === false &&
    observed.unit.active === false &&
    typeof observed.unit.error !== 'string'
      ? {
          expected: WINDOWS_TASK_SETTINGS_EXPECTED,
          reason: 'Station Task Scheduler task is not installed',
          status: 'unknown',
        }
      : inspectServiceSchedulingPolicy(existing ?? registration, { run });
  // Compared only for a managed install: without a manifest there is no unit
  // Station wrote, so no captured PATH to speak about.
  const servicePath = existing
    ? inspectServicePathDrift(existing, {
        fs,
        nodeDir: serviceNodeDirectory(existing),
        run,
      })
    : null;
  // From the installed unit, not this home's manifest (#4189).
  const remedy: ServiceInstallRemedy = existing
    ? resolveInstalledServiceRemedy(existing, lifecycle.baseDir, { fs, run })
    : {
        command: null,
        reason: `no Station service manifest in ${lifecycle.baseDir} records this service. Inspect the installed unit ${registration.unitPath} before reinstalling.`,
      };
  renderStatus(
    observed,
    scheduling,
    servicePath,
    remedy,
    args.includes('--json'),
    // A launcher-run archive's update, read from its install's runtime files.
    unitManifest?.installRoot
      ? readServiceUpdateProgress(unitManifest.installRoot)
      : null,
    staleManifest,
    readServiceRecovery(lifecycle.baseDir, unitManifest?.installRoot),
    lastFailedStart(lifecycle.baseDir) ?? null,
  );
  if (action === 'start' || action === 'stop') {
    if (observed.supervisor.error !== null) {
      process.exitCode = 1;
    } else if (
      (action === 'start' && observed.supervisor.state !== 'active') ||
      (action === 'stop' && observed.supervisor.state !== 'inactive')
    ) {
      process.exitCode = 1;
    }
    return;
  }
  const healthy =
    observed.installation !== 'absent' &&
    observed.manifest === 'present' &&
    observed.supervisor.state === 'active' &&
    observed.supervisor.enabled !== false &&
    observed.supervisor.linger !== false &&
    observed.ready &&
    isSchedulingPolicyHealthy(scheduling);
  if (!healthy) {
    process.exitCode = 1;
  }
}
