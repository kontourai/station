/**
 * Packaged, deliberately small boundary between the native desktop host and
 * Station's home-scoped instance registry.  Do not replace this with Rust JSON
 * I/O: the shared module owns registry validation, locking, and atomic publish.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reportDataFolderWaitOnStderr } from '@kontourai/station-shared/data-folder-wait';
import {
  type ClaimHostOwnerResult,
  claimHostOwner,
  entryOwnedByLiveProcess,
  type HostOwnerSummary,
  type InstanceConfig,
  readInstanceRegistry,
  reconcileStaleInstances,
  removeOwnedInstance,
} from '@kontourai/station-shared/instance-registry';
import {
  lookupProcessBirthFingerprint,
  resolveOwnProcessIdentity,
} from '@kontourai/station-shared/process-identity';
import {
  askWhoseDataFolder,
  changedOthersNotWrittenDown,
  refuseDriveWithoutRights,
  StationDriveNotPrivateError,
  StationHomeNotYoursError,
} from '@kontourai/station-shared/station-home-folder';
import { reportStationHomeProgressOnStderr } from '@kontourai/station-shared/station-home-progress';
import {
  closeMarkedStationHomeSync,
  ensureStationHomeSchemaSync,
  StationHomeResetRequiredError,
  StationHomeSchemaDowngradeError,
} from '@kontourai/station-shared/station-home-schema';
import { describeStationHomeUpdateChoices } from '@kontourai/station-shared/station-home-update-copy';
import {
  readStationHomeUpdateHold,
  type StationHomeUpdateHold,
  StationHomeUpdateUnfinishedError,
} from '@kontourai/station-shared/station-home-update-hold';
import {
  finishStationHomeUpdateChoiceWhenReleased,
  readStationHomeUpdateChoices,
  StationHomeUpdateAlreadySettledError,
  type StationHomeUpdateChoice,
  StationUpdateLauncherBusyError,
  settleStationHomeUpdateWhenReleased,
} from '@kontourai/station-shared/station-home-update-settle';
import {
  homeIsLocked,
  lockHome,
} from '@kontourai/station-supervisor/home-lock';
import { PROFILE_STORE_BUSY_CODE } from '../../packages/cli/src/commands/profile-store.js';
import { quarantineLegacyServiceManifest } from './legacy-service-manifest-quarantine.js';

type Operation =
  | 'read'
  | 'publishSidecar'
  | 'releaseSidecar'
  | 'claimSidecar'
  | 'ensureHomeSchemaAndIdentity'
  | 'prepareDesktopRuntime'
  | 'ensureHomeSchema'
  | 'prepareRuntime'
  | 'supervisorIdentity'
  | 'profileLockIdentity'
  | 'readUpdateChoices'
  | 'settleUpdate';
const OPERATIONS = new Set<Operation>([
  'read',
  'publishSidecar',
  'releaseSidecar',
  'claimSidecar',
  'ensureHomeSchemaAndIdentity',
  'prepareDesktopRuntime',
  'ensureHomeSchema',
  'prepareRuntime',
  'supervisorIdentity',
  'profileLockIdentity',
  'readUpdateChoices',
  'settleUpdate',
]);
const BEFORE_A_START: ReadonlySet<string> = new Set<Operation>([
  'ensureHomeSchema',
  'ensureHomeSchemaAndIdentity',
  'prepareRuntime',
  'prepareDesktopRuntime',
]);
const CONFIG_KEYS = new Set([
  'port',
  'uiPort',
  'checkout',
  'channel',
  'buildSha',
  'builtAt',
  'type',
  'status',
  'pid',
  'birth',
  'startedAt',
  'env',
]);
const INSTANCE_TYPES = new Set(['service', 'sidecar', 'worktree', 'inline']);

function fail(message: string): never {
  throw new Error(message);
}

function desktopParentBirth(): string | undefined {
  const observed = resolveOwnProcessIdentity(process.ppid);
  return observed.state === 'exact' ? observed.identity.start : undefined;
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    fail('invalid input');
  return value as Record<string, unknown>;
}

function exactKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
): void {
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    fail('invalid input');
}

function requiredString(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) fail('invalid input');
  return value;
}

function home(value: unknown): string {
  const path = requiredString(value);
  if (!isAbsolute(path)) fail('invalid input');
  return path;
}

function instanceConfig(value: unknown): Partial<InstanceConfig> {
  const config = object(value);
  exactKeys(config, [...CONFIG_KEYS]);
  if (
    'port' in config &&
    (typeof config.port !== 'number' || !Number.isFinite(config.port))
  )
    fail('invalid input');
  if (
    'uiPort' in config &&
    (typeof config.uiPort !== 'number' || !Number.isFinite(config.uiPort))
  )
    fail('invalid input');
  if (
    'pid' in config &&
    (!Number.isInteger(config.pid) || (config.pid as number) <= 0)
  )
    fail('invalid input');
  for (const key of [
    'checkout',
    'channel',
    'buildSha',
    'builtAt',
    'status',
    'startedAt',
    'birth',
  ]) {
    if (key in config && typeof config[key] !== 'string') fail('invalid input');
  }
  if (
    'type' in config &&
    (typeof config.type !== 'string' || !INSTANCE_TYPES.has(config.type))
  )
    fail('invalid input');
  if (
    'env' in config &&
    (typeof config.env !== 'object' ||
      config.env === null ||
      Array.isArray(config.env) ||
      Object.values(config.env).some((entry) => typeof entry !== 'string'))
  )
    fail('invalid input');
  return config as Partial<InstanceConfig>;
}

type ProcessProbe = (pid: number) => void;

type ProcessLiveness = 'alive' | 'dead' | 'unavailable';

function processLiveness(
  pid: number,
  probe: ProcessProbe = (candidate) => process.kill(candidate, 0),
): ProcessLiveness {
  if (!Number.isInteger(pid) || pid <= 0) return 'dead';
  try {
    probe(pid);
    return 'alive';
  } catch (error) {
    // A signal-0 failure proves absence only for ESRCH. Permission denial and
    // probe failures remain an ownership fence.
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
      ? 'dead'
      : 'unavailable';
  }
}

function input(operation: Operation): Record<string, unknown> {
  const raw = readFileSync(0, 'utf8');
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    fail('invalid input');
  }
  const parsed = object(value);
  const allowed =
    operation === 'read' ||
    operation === 'ensureHomeSchemaAndIdentity' ||
    operation === 'prepareDesktopRuntime' ||
    operation === 'ensureHomeSchema' ||
    operation === 'prepareRuntime' ||
    operation === 'supervisorIdentity' ||
    operation === 'readUpdateChoices' ||
    operation === 'profileLockIdentity'
      ? operation === 'prepareRuntime' || operation === 'prepareDesktopRuntime'
        ? ['home', 'root']
        : operation === 'profileLockIdentity'
          ? ['pid']
          : ['home']
      : operation === 'publishSidecar' || operation === 'claimSidecar'
        ? ['home', 'id', 'instance']
        : operation === 'settleUpdate'
          ? ['home', 'id', 'choice']
          : ['home', 'id'];
  exactKeys(parsed, allowed);
  return parsed;
}

class OthersFilesChangedError extends Error {
  readonly code = 'STATION_OTHERS_FILES_CHANGED';
  constructor() {
    super(
      "another account's files changed, and that could not be written down",
    );
  }
}

/**
 * The Station that starts next can't know it. Said once: the folder is closed
 * now, so the next start changes nothing and goes on.
 */
function sayWhatIsNotWrittenDown(stationHome: string): void {
  if (changedOthersNotWrittenDown(stationHome))
    throw new OthersFilesChangedError();
}

function redactedCode(
  error: unknown,
):
  | 'REGISTRY_UNTRUSTED'
  | 'INVALID_INPUT'
  | 'HOME_SCHEMA_INCOMPATIBLE'
  | 'HOME_UPDATE_UNFINISHED'
  | 'UPDATE_SERVICE_RUNNING'
  | 'UPDATE_ALREADY_SETTLED'
  | 'SUPERVISOR_IDENTITY_UNAVAILABLE'
  | 'PROFILE_STORE_BUSY'
  | 'STATION_DRIVE_NOT_PRIVATE'
  | 'STATION_HOME_NOT_YOURS'
  | 'STATION_OTHERS_FILES_CHANGED'
  | 'OPERATION_FAILED' {
  if (error instanceof OthersFilesChangedError) return error.code;
  if (
    error instanceof StationDriveNotPrivateError ||
    error instanceof StationHomeNotYoursError
  )
    return error.code;
  if (error && typeof error === 'object' && 'code' in error) {
    if (error.code === 'SUPERVISOR_IDENTITY_UNAVAILABLE')
      return 'SUPERVISOR_IDENTITY_UNAVAILABLE';
    if (error.code === PROFILE_STORE_BUSY_CODE) return 'PROFILE_STORE_BUSY';
  }
  if (
    error instanceof StationHomeResetRequiredError ||
    error instanceof StationHomeSchemaDowngradeError
  )
    return 'HOME_SCHEMA_INCOMPATIBLE';
  if (error instanceof StationHomeUpdateUnfinishedError)
    return 'HOME_UPDATE_UNFINISHED';
  if (error instanceof StationUpdateLauncherBusyError)
    return 'UPDATE_SERVICE_RUNNING';
  if (error instanceof StationHomeUpdateAlreadySettledError)
    return 'UPDATE_ALREADY_SETTLED';
  const message = error instanceof Error ? error.message : '';
  if (message === 'invalid input') return 'INVALID_INPUT';
  if (
    message.includes('instance registry') ||
    message.includes('owner-controlled')
  )
    return 'REGISTRY_UNTRUSTED';
  return 'OPERATION_FAILED';
}

/**
 * Whether the entry's process is proven to be the one that registered it:
 * the signal probe answered, a birth was recorded, and the observed birth
 * equals it. Every uncertainty is `false`. This is the trust direction
 * (#6020 L10): the desktop offers a running service only on this proof,
 * while `pidAlive` stays fail-open because it fences a second writer.
 */
function recordedBirth(instance: { birth?: string }): string | undefined {
  return typeof instance.birth === 'string' && instance.birth.length > 0
    ? instance.birth
    : undefined;
}

export function readRegistryInstances(
  stationHome: string,
  options: {
    processProbe?: ProcessProbe;
    lookupBirth?: (pid: number) => string | null;
  } = {},
) {
  const lookupBirth = options.lookupBirth ?? lookupProcessBirthFingerprint;
  // Desktop startup is the reconciliation boundary for a sidecar left by a
  // force-killed parent. This mutates only records whose pid/birth identity
  // proves they are stale; a live sibling remains a live owner.
  const registry = reconcileStaleInstances(stationHome, {
    processProbe: options.processProbe,
  });
  return Object.entries(registry.instances).map(([id, instance]) => {
    const liveness =
      typeof instance.pid === 'number'
        ? processLiveness(instance.pid, options.processProbe)
        : undefined;
    const birth = recordedBirth(instance);
    // One birth lookup serves both fields; on Windows each is a process call.
    const observedBirth =
      typeof instance.pid === 'number' && liveness === 'alive' && birth
        ? lookupBirth(instance.pid)
        : null;
    return {
      id,
      ...instance,
      // Birth-aware (archive#3064): Desktop decides whether a service
      // owns this home from this field, and now that a supervisor
      // publishes a real pid, a REUSED pid would hand ownership to an
      // unrelated process — or, read the other way, keep Desktop from
      // taking back a home whose service died. Fail-open on probe
      // failure, like every other birth comparison. Narrower than the
      // name suggests (alive AND identity-verified), deliberately: the
      // conservative direction for a decision that gates spawning a
      // second writer.
      pidAlive:
        typeof instance.pid === 'number'
          ? liveness !== 'dead' &&
            // A reused birth proves staleness only after the signal probe
            // succeeded. An ambiguous probe must keep the registry fence.
            (liveness !== 'alive' ||
              // No birth or no observation proves nothing (fail-open).
              observedBirth == null ||
              observedBirth === birth)
          : null,
      // Fail-closed for trust (#6020 L10): the desktop offers a running
      // service only when its process is proven to be the one registered.
      identityVerified:
        typeof instance.pid === 'number'
          ? liveness === 'alive' &&
            birth !== undefined &&
            observedBirth === birth
          : null,
    };
  });
}

function liveServices(stationHome: string) {
  return readRegistryInstances(stationHome).filter(
    (instance) =>
      instance.type === 'service' &&
      typeof instance.port === 'number' &&
      typeof instance.pid === 'number' &&
      instance.pidAlive === true,
  );
}

/**
 * Refuses a home whose failed update still has to be settled. While an update
 * is under way its launcher holds the home as a live service, and the desktop
 * reports that service; a launcher that has given up is a decision to make,
 * whether or not it is still running.
 */
function refuseUnsettledHome(stationHome: string): void {
  const hold = readStationHomeUpdateHold(stationHome);
  if (!hold) return;
  if (hold.state === 'pending' && liveServices(stationHome).length > 0) return;
  throw new StationHomeUpdateUnfinishedError(hold);
}

/**
 * Starts or stops the held update's service with its own installed version,
 * which knows its service manager. The launcher must be stopped that way: one
 * that is only killed is started again, and restores.
 */
function runInstalledService(
  hold: StationHomeUpdateHold,
  action: 'start' | 'stop',
): boolean {
  const current = join(hold.installRoot, 'current');
  const node = join(
    current,
    'runtime',
    process.platform === 'win32' ? 'node.exe' : join('bin', 'node'),
  );
  const { status } = spawnSync(
    node,
    [
      join(current, 'bin', 'station.mjs'),
      'service',
      action,
      `--instance=${hold.instance}`,
      `--base=${hold.homeDir}`,
    ],
    // stdout is this bridge's one reply.
    {
      stdio: ['ignore', 'ignore', 'inherit'],
      timeout: 5 * 60_000,
      windowsHide: true,
    },
  );
  return status === 0;
}

/**
 * The person's choice, made in the desktop's dialog. The service is started
 * again when its version can use the chosen data; the desktop then finds the
 * home as it was before the update, with its service running.
 */
async function settleUpdate(
  hold: StationHomeUpdateHold,
  choice: StationHomeUpdateChoice,
): Promise<{ keptCopy: string | null; serviceStarted: boolean }> {
  const serviceCanUseIt = !readStationHomeUpdateChoices(hold, 'service')
    .problems[choice];
  runInstalledService(hold, 'stop');
  const { keptCopy } = await settleStationHomeUpdateWhenReleased(hold, choice);
  return {
    keptCopy,
    serviceStarted: serviceCanUseIt && runInstalledService(hold, 'start'),
  };
}

/**
 * Compatibility entry point for the native bridge.  The transaction itself is
 * isolated so this protocol adapter cannot grow another filesystem authority.
 */
export async function prepareRuntime(
  stationHome: string,
  stationRoot: string,
): Promise<Awaited<ReturnType<typeof quarantineLegacyServiceManifest>>> {
  return quarantineLegacyServiceManifest(stationHome, stationRoot);
}

export async function runInstanceRegistryBridge(): Promise<void> {
  const operation = process.argv[2];
  if (
    typeof operation !== 'string' ||
    !OPERATIONS.has(operation as Operation) ||
    process.argv.length !== 3
  ) {
    fail('invalid input');
  }
  const inputValue = input(operation as Operation);
  const stationHome =
    operation === 'profileLockIdentity' ? undefined : home(inputValue.home);
  // The app has no window yet, and shows a notice while this takes long.
  if (BEFORE_A_START.has(operation)) reportDataFolderWaitOnStderr();
  // The desktop app writes there through this door, before the server starts.
  if (stationHome) {
    askWhoseDataFolder(stationHome);
    refuseDriveWithoutRights(stationHome);
    closeMarkedStationHomeSync(stationHome, {
      // Only a start closes everything, which can take a while in a big folder;
      // the app waits longer for these (`DATA_FOLDER_LOOK_LIMIT` in lib.rs).
      running: !BEFORE_A_START.has(operation) || homeIsLocked(stationHome),
    });
    if (BEFORE_A_START.has(operation)) sayWhatIsNotWrittenDown(stationHome);
  }
  if (
    operation === 'ensureHomeSchema' ||
    operation === 'ensureHomeSchemaAndIdentity'
  ) {
    // First: ensuring the schema can migrate the home.
    refuseUnsettledHome(stationHome!);
    ensureStationHomeSchemaSync(stationHome!);
    // It closes a new home as well.
    sayWhatIsNotWrittenDown(stationHome!);
    if (operation === 'ensureHomeSchemaAndIdentity') {
      const birth = desktopParentBirth();
      if (!birth)
        throw Object.assign(new Error('supervisor identity unavailable'), {
          code: 'SUPERVISOR_IDENTITY_UNAVAILABLE',
        });
      process.stdout.write(
        `${JSON.stringify({ ok: true, pid: process.ppid, birth })}\n`,
      );
    } else {
      process.stdout.write('{"ok":true}\n');
    }
    return;
  }
  if (operation === 'readUpdateChoices') {
    // The app waits for as long as this gets somewhere.
    reportStationHomeProgressOnStderr();
    const finished = await finishStationHomeUpdateChoiceWhenReleased(
      stationHome!,
    );
    // The service was stopped for the choice, and this was its last step.
    if (finished?.serviceCanUseIt) runInstalledService(finished.hold, 'start');
    const hold = readStationHomeUpdateHold(stationHome!);
    if (!hold) {
      process.stdout.write('{"ok":true,"settled":true}\n');
      return;
    }
    const choices = readStationHomeUpdateChoices(hold, 'this-station');
    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        id: hold.updateId,
        keptDir: choices.keptDir,
        ...describeStationHomeUpdateChoices(choices),
      })}\n`,
    );
    return;
  }
  if (operation === 'settleUpdate') {
    const { choice } = inputValue;
    // The app waits for as long as this gets somewhere.
    reportStationHomeProgressOnStderr();
    if (choice !== 'earlier' && choice !== 'current') fail('invalid input');
    const hold = readStationHomeUpdateHold(stationHome!);
    // The dialog showed one update; act on that one only.
    if (hold?.updateId !== requiredString(inputValue.id))
      throw new StationHomeUpdateAlreadySettledError();
    process.stdout.write(
      `${JSON.stringify({ ok: true, ...(await settleUpdate(hold, choice)) })}\n`,
    );
    return;
  }
  if (operation === 'prepareDesktopRuntime') {
    refuseUnsettledHome(stationHome!);
    const services = liveServices(stationHome!);
    if (services.length > 1)
      fail('instance registry has ambiguous service owners');
    if (services.length === 1) {
      process.stdout.write('{"ok":true,"kind":"service-owned"}\n');
      return;
    }
  }
  if (operation === 'prepareRuntime' || operation === 'prepareDesktopRuntime') {
    const result = await prepareRuntime(stationHome!, home(inputValue.root));
    if (result.kind === 'refused') {
      // Keep refusal structured and path-free while preserving the native
      // caller's current fail-closed nonzero-exit contract.
      process.stdout.write(
        '{"ok":false,"result":{"kind":"refused"},"error":{"code":"RUNTIME_REFUSED"}}\n',
      );
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`${JSON.stringify({ ok: true, ...result })}\n`);
    return;
  }
  if (operation === 'supervisorIdentity') {
    const birth = desktopParentBirth();
    if (!birth)
      throw Object.assign(new Error('supervisor identity unavailable'), {
        code: 'SUPERVISOR_IDENTITY_UNAVAILABLE',
      });
    process.stdout.write(
      `${JSON.stringify({ ok: true, pid: process.ppid, birth })}\n`,
    );
    return;
  }
  if (operation === 'profileLockIdentity') {
    const pid = inputValue.pid;
    if (!Number.isInteger(pid) || (pid as number) <= 0) fail('invalid input');
    // Only our live desktop parent gets the startup retry budget. A foreign
    // lock owner must remain fenced when its short identity probe is unavailable.
    const birth =
      pid === process.ppid
        ? desktopParentBirth()
        : lookupProcessBirthFingerprint(pid as number);
    if (!birth) fail('profile lock identity unavailable');
    process.stdout.write(`${JSON.stringify({ ok: true, pid, birth })}\n`);
    return;
  }
  if (operation === 'read') {
    const instances = readRegistryInstances(stationHome!);
    process.stdout.write(`${JSON.stringify({ ok: true, instances })}\n`);
    return;
  }
  const id = requiredString(inputValue.id);
  if (operation === 'releaseSidecar') {
    // Owner-checked: only a sidecar record this desktop recorded (its own
    // pid) or whose recorded child is provably gone. The supervisor reaps its
    // child before every release, so a live pid here is someone else's.
    removeOwnedInstance(id, {
      home: stationHome!,
      pid: process.ppid,
      ownTypes: ['sidecar'],
      removeWhenOwnerGone: true,
    });
    process.stdout.write('{"ok":true}\n');
    return;
  }
  const claim = claimSidecarHost(
    stationHome!,
    id,
    instanceConfig(inputValue.instance),
    process.ppid,
    operation === 'publishSidecar',
  );
  if (claim.won) {
    // Read only once the claim is ours: a service that was updating when this
    // desktop looked earlier may have failed since, and from here no launcher
    // that holds the home can be running.
    try {
      refuseUnsettledHome(stationHome!);
    } catch (error) {
      removeOwnedInstance(id, {
        home: stationHome!,
        pid: process.ppid,
        ownTypes: ['sidecar'],
        removeWhenOwnerGone: true,
      });
      throw error;
    }
  }
  process.stdout.write(
    `${JSON.stringify({ ok: true, ...sidecarClaimOutput(claim) })}\n`,
  );
}

/**
 * Claims or re-publishes this desktop's sidecar through the one host-owner
 * claim. `supervisorPid` is the desktop process (the bridge's parent). A
 * claim records the supervisor itself; a publish records the listening child
 * and must name it. Both refuse while any other live sidecar or service holds
 * the home. So does any other running Station, however it was started: it holds
 * the home's one lock. It is reported as Desktop knows it from a service, which
 * it opens and never starts beside.
 */
function claimSidecarHost(
  stationHome: string,
  id: string,
  partial: Partial<InstanceConfig>,
  supervisorPid: number,
  publishesChild: boolean,
): ClaimHostOwnerResult {
  if (partial.type !== 'sidecar') fail('invalid input');
  if (publishesChild && typeof partial.pid !== 'number') fail('invalid input');
  const pid = partial.pid ?? supervisorPid;
  if (!publishesChild && existsSync(stationHome)) {
    // Patient: this desktop's own last server may just be ending.
    const free = lockHome(stationHome);
    free?.release();
    // One from before the lock holds none.
    const owners = running(stationHome);
    if (!free || owners.length > 0)
      return { won: false, reason: 'host-owned', owners };
  }
  // Resolve the fingerprint before the registry lock: the lookup can spawn
  // `ps`/PowerShell, and the lock is home-wide.
  const birth = lookupProcessBirthFingerprint(pid) ?? undefined;
  const instance = { ...partial, pid, birth } as InstanceConfig;
  return claimHostOwner(id, {
    home: stationHome,
    type: 'sidecar',
    ownerPids: [supervisorPid, pid],
    publish: () => instance,
  });
}

function running(stationHome: string): HostOwnerSummary[] {
  return Object.entries(readInstanceRegistry(stationHome).instances)
    .filter(
      ([, entry]) =>
        entry.status !== 'stopped' &&
        entry.type !== 'sidecar' &&
        entryOwnedByLiveProcess(entry),
    )
    .map(([id, { port, pid }]) => ({ id, type: 'service', port, pid }));
}

/** Path-free claim outcome for the native caller. */
function sidecarClaimOutput(claim: ClaimHostOwnerResult): {
  claimed: boolean;
  owners: { id: string; type: string; port: number }[];
} {
  if (claim.won) return { claimed: true, owners: [] };
  return {
    claimed: false,
    owners:
      claim.reason === 'host-owned'
        ? claim.owners.map(({ id, type, port }) => ({ id, type, port }))
        : [],
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await runInstanceRegistryBridge();
  } catch (error) {
    // This protocol reaches native logs/UI. Never serialize Error.message: the
    // shared registry intentionally includes filesystem paths in diagnostics.
    process.stdout.write(
      `${JSON.stringify({ ok: false, error: { code: redactedCode(error) } })}\n`,
    );
    process.exitCode = 1;
  }
}
