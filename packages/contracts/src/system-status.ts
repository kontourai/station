import type { ACPEngineInstallRecipe } from './acp.js';
import type { EngineConnectionId, EngineId } from './agent-identity.js';

/**
 * How one resource is coping. Busy is not the same as struggling: a level
 * rises when work waits for the resource or space is short, not because a
 * percentage is high.
 */
export const MACHINE_LOAD_LEVELS = ['fine', 'elevated', 'severe'] as const;
export type MachineLoadLevel = (typeof MACHINE_LOAD_LEVELS)[number];

export interface MachineLoadSpace {
  level: MachineLoadLevel;
  totalBytes: number;
  availableBytes: number;
}

/**
 * How the answering Station's machine is coping. Each resource is absent when
 * it could not be read or is not shared with the caller, never zero.
 * Display only: it never decides where work runs.
 */
export interface MachineLoad {
  /** The answering host's clock. Use the receipt time to judge freshness. */
  sampledAt: number;
  cpu?: { level: MachineLoadLevel; busyPercent: number; cpuCount: number };
  /** Memory the system can still give out, which is more than idle memory. */
  memory?: MachineLoadSpace;
  /** The volume holding the Station home. */
  storage?: MachineLoadSpace;
}

/** The highest level among the resources that were read. */
export function worstMachineLoadLevel(
  load: MachineLoad,
): MachineLoadLevel | undefined {
  const ranks = [load.cpu, load.memory, load.storage].flatMap((resource) =>
    resource ? [MACHINE_LOAD_LEVELS.indexOf(resource.level)] : [],
  );
  return ranks.length ? MACHINE_LOAD_LEVELS[Math.max(...ranks)] : undefined;
}

function parseLoadLevel(value: unknown): MachineLoadLevel | undefined {
  return MACHINE_LOAD_LEVELS.find((level) => level === value);
}

function parseLoadSpace(value: unknown): MachineLoadSpace | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { level, totalBytes, availableBytes } = value as Record<
    string,
    unknown
  >;
  const parsed = parseLoadLevel(level);
  if (
    !parsed ||
    !Number.isSafeInteger(totalBytes) ||
    !Number.isSafeInteger(availableBytes) ||
    (totalBytes as number) <= 0 ||
    (availableBytes as number) < 0 ||
    (availableBytes as number) > (totalBytes as number)
  )
    return undefined;
  return {
    level: parsed,
    totalBytes: totalBytes as number,
    availableBytes: availableBytes as number,
  };
}

/**
 * Reads a load reading another Station sent. A resource it cannot read is
 * dropped; an answer with no readable resource at all is `undefined`.
 */
export function parseMachineLoad(value: unknown): MachineLoad | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { sampledAt, cpu, memory, storage } = value as Record<string, unknown>;
  if (!Number.isSafeInteger(sampledAt) || (sampledAt as number) < 0)
    return undefined;
  const reading: MachineLoad = { sampledAt: sampledAt as number };
  if (typeof cpu === 'object' && cpu !== null) {
    const { level, busyPercent, cpuCount } = cpu as Record<string, unknown>;
    const parsed = parseLoadLevel(level);
    if (
      parsed &&
      typeof busyPercent === 'number' &&
      busyPercent >= 0 &&
      busyPercent <= 100 &&
      Number.isSafeInteger(cpuCount) &&
      (cpuCount as number) > 0
    )
      reading.cpu = {
        level: parsed,
        busyPercent,
        cpuCount: cpuCount as number,
      };
  }
  const memorySpace = parseLoadSpace(memory);
  if (memorySpace) reading.memory = memorySpace;
  const storageSpace = parseLoadSpace(storage);
  if (storageSpace) reading.storage = storageSpace;
  return reading.cpu || reading.memory || reading.storage ? reading : undefined;
}

/** What a paired Station's machine reported when this Station asked. */
export type PeerMachineLoad =
  | { state: 'shared'; load: MachineLoad }
  /** Its owner has not turned sharing on for this connection. */
  | { state: 'not-shared' }
  /** It runs a version that cannot report its load. */
  | { state: 'unsupported' }
  | { state: 'unavailable' };

/** Point-in-time resources on the answering Station host, not the viewing device. */
export interface HostResourceSnapshot {
  sampledAt: number;
  /** Absent on older hosts. */
  load?: MachineLoad;
  memory: { totalBytes: number; freeBytes: number };
  /** Station home volume, available to the process. Omitted when unknown. */
  storage?: { totalBytes: number; availableBytes: number };
  process: {
    pid: number;
    uptimeSeconds: number;
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
  };
}

/** One external engine's readiness and optional public navigation identity. */
export interface ExternalEngineReadinessProjection {
  engineId: EngineId;
  name: string;
  engineConnectionId?: EngineConnectionId;
  /**
   * Registry entry Station can connect on the host after the user chooses it.
   * Present only for a detected, not-yet-connected Engine; it is not a
   * connection identity and must not be used as one before installation.
   */
  registryEntryId?: string;
  detected: boolean;
  ready: boolean;
  source: string | null;
  reason?:
    | 'sign_in_required'
    | 'missing_prerequisites'
    | 'cannot_verify'
    | 'disabled'
    | 'not_connected'
    /** A catalogue Engine whose command was not found on the host. */
    | 'not_installed';
  /**
   * How to install it on the host's platform. Present on a `not_installed`
   * catalogue row whose entry carries a recipe, and on a Claude Code or Codex
   * row (reason `missing_prerequisites`) whose program a completed lookup found
   * missing (not one that failed to look, is turned off, that is there but did
   * not pass its version check, or that the managed policy does not allow).
   */
  install?: ACPEngineInstallRecipe;
}

/**
 * Which machine the person reading this screen is sitting at.
 *
 * `host` — the request's credential proved possession of Station's home
 * directory, so the browser is on the machine Station runs on.
 * `paired` — every other authorized principal: a phone, a laptop on the
 * LAN, a tailnet browser. A paired device is a remote control for the host,
 * not a second host, so an affordance that executes on the host's machine
 * must name that machine rather than present itself as local.
 */
export type DeviceClass = 'host' | 'paired';

/**
 * The one projection every surface reads before deciding how to present an
 * affordance that runs on the host's machine (station#3843 §1).
 *
 * `deviceClass` is derived from the SAME locality fact D6 established
 * (`principal.locality === 'home-possession'`, bound once per request by the
 * auth boundary). There is deliberately no second predicate: no socket
 * check, no proxy stamp, no credential-kind branch, and no client heuristic.
 * A surface must never derive it from viewport size either — a phone plugged
 * into the host is still `host`, and a desktop browser on another machine is
 * `paired`.
 */
export interface DevicePresentation {
  deviceClass: DeviceClass;
  /** What the host machine calls itself. Never guessed from the request. */
  hostName: string;
  /**
   * What this Station is called: the name its operator saved, else
   * `hostName`. One name for every device. Absent from an older server, which
   * has only `hostName`.
   */
  stationName?: string;
}

/** Last measured CLI presence, separate from permission to launch an engine. */
export interface CliPresenceEvidence {
  state: 'present' | 'absent' | 'unknown';
  freshness: 'observed' | 'retained' | 'unknown';
  observedAt: string | null;
  source: 'path' | null;
}

/**
 * The answering server's process/build identity: which Station instance, which
 * boot of it, built from which commit. All three fields are required for the
 * identity to be an identity — a partial answer must be reported as
 * unavailable, never served as one. `shaSource` names what computed `sha`: a
 * checkout-derived value must not read as the build's identity.
 */
export interface SystemRuntimeIdentity {
  instanceId: string;
  bootId: string;
  sha: string;
  shaSource?: 'build-stamp' | 'checkout';
}

/**
 * The `GET /api/system/identity` response. `devicePresentation` is the same
 * request-bound projection `/api/system/status` serves, repeated here so an
 * identity probe can present host-hands affordances without a second status
 * request; optional because servers older than that projection omit it.
 */
export interface SystemIdentityResponse extends SystemRuntimeIdentity {
  /** Optional for compatibility with older servers. */
  devicePresentation?: DevicePresentation;
}

/** Why an install could not state what it is (update provenance diagnostics). */
export type UpdateProvenanceIssue = 'missing' | 'invalid-stamp';

/**
 * Why this server refuses to apply an update to itself, as a code a client can
 * gate on, each naming what the server actually observed:
 * - `service-managed`: the launchd/systemd unit's marker is set — the
 *   installed Station service restarts this process on exit.
 * - `supervised`: only a supervisor PID is set — some supervisor (the Windows
 *   service, the desktop, a dev harness) owns this process's lifecycle.
 * Either way an in-place pull-rebuild-restart would fight that supervisor.
 * The human remedy travels beside it in `selfUpdateUnavailableReason`.
 */
export type SelfUpdateUnavailableCode = 'service-managed' | 'supervised';

/** Where a launcher-run update transaction is while it is unfinished. */
export type ServiceUpdatePhase =
  | 'stopping'
  | 'backing-up'
  | 'trial'
  | 'restoring';

/**
 * What a service-update request asks the service to do (#3851 slice 4):
 * - `stage`: download and verify the release into the install, then stop.
 *   The running server keeps running; the outcome is `staged`.
 * - `apply`: hand an already staged version to the launcher's trial. Never
 *   downloads; refused when the version is not staged.
 * - `update`: both, in one request (the #2675 behavior, and what a request
 *   with no intent means: `station upgrade` and clients older than #3851).
 */
export type ServiceUpdateIntent = 'stage' | 'apply' | 'update';

/**
 * The step of staging the running version's installer reports (#3851). Only
 * install.sh reports them; install.ps1 does not yet, so a Windows service's
 * `staging` carries no phase.
 * - `downloading`: fetching the release archive; byte counts ride beside it.
 * - `verifying`: checking the archive's size, SHA-256 and contents.
 * - `installing`: extracting, self-checking and sealing the version.
 */
export type ServiceStagePhase = 'downloading' | 'verifying' | 'installing';

/** One update as the launcher records it; the optional fields are newer. */
export interface ServiceUpdateAttempt {
  requestId: string | null;
  fromVersion: string;
  targetVersion: string;
  /** When the launcher took it over and began to stop Station. */
  startedAt?: string;
  /** When the copy of the data was complete that a way back puts in place. */
  backedUpAt?: string;
  /** When the new version was last started. */
  trialStartedAt?: string;
  /**
   * What the new version's last failed start came to, in one sentence without
   * paths; absent when none failed.
   */
  lastStart?: string;
}

/**
 * Whether the data from before the update is in place again: `not-needed` when
 * nothing had touched it. Absent from launchers before it was kept.
 */
export type ServiceUpdateRestored = 'yes' | 'not-needed' | 'no';

/**
 * The service launcher's update progress for a prebuilt-archive install
 * (#2675 slice D), as `GET /api/system/core-update/service-update` reads it
 * from the install's runtime files. Each state names what a file says, never
 * a guess:
 * - `idle`: no request queued and no update ever recorded.
 * - `queued`: the server wrote the request; the service has not claimed it.
 * - `staging`: the running version claimed it and is downloading and
 *   verifying the release (its install.sh, stage-only). `stagePhase`, and
 *   while downloading `downloadedBytes` (measured on disk) of `totalBytes`
 *   (the signed manifest's size), are present when the installer reported
 *   them (#3851); absent on older servers and on Windows.
 * - `staged` (#3851): a `stage` request finished; `version` is downloaded,
 *   verified and complete in the install, and nothing restarted. Reported
 *   only while that version's completion sentinel is still on disk.
 * - `updating`: the launcher accepted a version and is in `phase`.
 * - `committed`: the launcher now runs `targetVersion`.
 * - `rolled-back` / `failed`: the launcher kept (or returned to)
 *   `fromVersion`; `reason` is the launcher's code (e.g. `prepared-timeout`,
 *   `candidate-exited:1`, `backup-failed`).
 * - `needs-operator`: the launcher could not restore the home to roll the
 *   update back, `restoreAttempts` times; it keeps the backup, runs no
 *   version, and retries once each time the service is stopped and started.
 * - `up-to-date`: staging found nothing newer than `version`.
 * - `staging-failed` / `rejected`: the request ended before any trial;
 *   `reason` is the staging failure or the launcher's refusal.
 * - `unavailable`: a runtime file exists but cannot be read.
 * `requestId` correlates the outcome with the request an apply (or `station
 * upgrade`) wrote; null when the launcher's record carries none.
 *
 * Compatibility (#3851): every addition is optional or a new state. A client
 * older than #3851 ignores `intent` and the staging fields, and renders no
 * line for `staged` (its switch has no case for it); it still offers its
 * one-click update, whose request (no intent) finds the staged version and
 * trials it without downloading again.
 */
export type ServiceUpdateProgress =
  | { state: 'idle' | 'unavailable' }
  | { state: 'queued'; requestId: string; intent?: ServiceUpdateIntent }
  | {
      state: 'staging';
      requestId: string;
      intent?: ServiceUpdateIntent;
      stagePhase?: ServiceStagePhase;
      downloadedBytes?: number;
      totalBytes?: number;
    }
  | { state: 'staged'; requestId: string; version: string; stagedAt: string }
  | (ServiceUpdateAttempt & {
      state: 'updating';
      phase: ServiceUpdatePhase;
      attempts: number;
      /**
       * Where the new version's start is, when it said so. While `stopping`:
       * the step `silent`, when the earlier version doesn't answer and is
       * being ended.
       */
      at?: { step: string; done?: number; total?: number };
    })
  | (ServiceUpdateAttempt & { state: 'committed'; finishedAt: string })
  | (ServiceUpdateAttempt & {
      state: 'rolled-back' | 'failed';
      reason: string;
      restored?: ServiceUpdateRestored;
      finishedAt: string;
    })
  | (ServiceUpdateAttempt & {
      state: 'needs-operator';
      reason: string;
      restored?: ServiceUpdateRestored;
      restoreAttempts: number;
      finishedAt: string;
    })
  | {
      state: 'up-to-date';
      requestId: string;
      version: string;
      finishedAt: string;
    }
  | {
      state: 'staging-failed' | 'rejected';
      requestId: string;
      reason: string;
      finishedAt: string;
    };

/**
 * When a launcher-run server downloads an available update by itself
 * (#3851): `never`, once it has been available for 24 hours, or as soon as
 * a check finds it. Downloading never restarts the server; only an explicit
 * apply (or apply-when-idle) does.
 */
export const UPDATE_DOWNLOAD_POLICIES = [
  'never',
  'after-24h',
  'immediately',
] as const;
export type UpdateDownloadPolicy = (typeof UPDATE_DOWNLOAD_POLICIES)[number];
export const DEFAULT_UPDATE_DOWNLOAD_POLICY: UpdateDownloadPolicy = 'after-24h';

export type ServerUpdateDownloadPolicy = UpdateDownloadPolicy;
export const SERVER_UPDATE_DOWNLOAD_POLICIES: readonly ServerUpdateDownloadPolicy[] =
  UPDATE_DOWNLOAD_POLICIES;
export const DEFAULT_SERVER_UPDATE_DOWNLOAD_POLICY =
  DEFAULT_UPDATE_DOWNLOAD_POLICY;

/**
 * The server's own view of its update (#3851 slice 4), served by
 * `GET /api/system/core-update/state` and pushed to every client as the
 * `server-update:changed` event. Every field is computed by the answering
 * server:
 * - `supported`: the fixed service launcher runs this server, so it can
 *   stage and apply updates to itself. When false, every other field is at
 *   its empty value and clients use `GET /api/system/core-update`.
 * - `availability`: the last release check this server made (on boot, when
 *   a client newer than it connected, or a client's check), null before one.
 *   `availableSince` is when a check first saw `latestVersion` as newer.
 * - `progress`: the same record `GET /core-update/service-update` reads.
 * - `autoDownloadAt`: when `downloadPolicy` will stage `latestVersion` by
 *   itself; null when it will not (policy `never`, nothing available, or
 *   already staged or under way). It is evaluated on a check, not by a
 *   clock: a server checks again when it is due.
 * - `applyWhenIdle`: a persisted request to apply `version` once no agent
 *   turn is running; null when none is set. `waitingForTurns` is how many
 *   running turns its last evaluation found (absent before one ran): a turn
 *   that never ends keeps it waiting, and this is where that shows.
 * - `autoDownloadPausedReason`: why the policy is not downloading the
 *   available release: `update-failed` (its update rolled back or failed;
 *   until a person's Download or a newer release) or `download-failed` (it
 *   is retried at `autoDownloadAt`). Optional: absent on servers before it.
 */
// A type alias, not an interface: it is an event payload
// (`Record<string, unknown>`), which an interface is not assignable to.
export type ServerUpdateState = {
  supported: boolean;
  currentVersion: string | null;
  availability: {
    checkedAt: string;
    releaseCheck: 'verified' | 'unreachable' | 'unverified' | 'not-recorded';
    latestVersion: string | null;
    updateAvailable: boolean;
    availableSince: string | null;
  } | null;
  progress: ServiceUpdateProgress;
  downloadPolicy: ServerUpdateDownloadPolicy;
  autoDownloadAt: string | null;
  autoDownloadPausedReason?: 'update-failed' | 'download-failed' | null;
  applyWhenIdle: {
    version: string;
    requestedAt: string;
    waitingForTurns?: number;
  } | null;
};

/**
 * An agent turn running on this server right now: what a restart would
 * interrupt (#3851). Only sessions the caller may read are listed;
 * `hiddenCount` counts the running turns it may not. Nothing here says a
 * turn will resume after a restart: nothing computes that yet.
 */
export interface ServerUpdateRunningTurn {
  sessionId: string;
  conversationId: string | null;
  title: string | null;
  /** The engine (provider) id running the turn. */
  engine: string;
  startedAt: string | null;
}

export interface ServerUpdateRunningTurns {
  turns: ServerUpdateRunningTurn[];
  hiddenCount: number;
}

/** Disclosure from this home, not a certificate of transferred execution authority. */
export type HomeRecoveryDisclosure =
  | { kind: 'not-restored' }
  | {
      kind: 'unavailable';
      reason?: 'unsafe-record' | 'invalid-record' | 'read-failed';
    }
  | {
      kind: 'recovered-from-copy';
      recoveryId: string;
      snapshotCreatedAt: string;
      authorityTransferred: false;
    };

/**
 * Other accounts on this computer can open Station's data folder, and Station
 * couldn't close it. Told to the owner only, and absent otherwise.
 */
export interface DataFolderDisclosure {
  /**
   * `keys`: a real other account owns the folder that keys are written into.
   * `someone`: it owns the whole data folder. `network`: it is on a network
   * drive. `drive`: its drive keeps no rights. In these, Station changes
   * nothing. `owner`: it belongs to an account that no longer exists here, and
   * Station couldn't take it over. `refused`: Windows didn't let Station close
   * it. `unsure`: Station couldn't even see who can open it. `others`: nothing
   * but `others` is wrong.
   */
  reason:
    | 'keys'
    | 'someone'
    | 'network'
    | 'drive'
    | 'owner'
    | 'refused'
    | 'unsure'
    | 'others';
  /** What it is about: the folder, or something in it. */
  path: string;
  /** The other account of `keys` and `someone`, when Windows can name it. */
  name?: string;
  /** Files of real other accounts inside. They stay as they are. */
  others?: {
    /** Only when all of them belong to one account that has a name. */
    name?: string;
    /** Not when some of them were gone at the last look. */
    files?: number;
    /** One whose rights Windows changed when the folder around it was closed. */
    changed?: string;
  };
}

/** Where an effective workload memory budget came from. */
export type WorkloadBudgetSource = 'environment' | 'settings' | 'default';

/**
 * `GET /api/system/workload`: this Station's engine workload memory budgets.
 * `enforcement.state` is `ready` only while a Linux systemd user service
 * enforces them; `unmanaged` means this host does not enforce budgets at all
 * (macOS, Windows, Linux outside a Station service) and `unavailable` that
 * enforcement failed to start (`reason`). `applies` says whether a saved
 * change reaches new scopes now or only after Station restarts.
 */
export interface WorkloadBudgetStatus {
  enforcement: {
    state: 'unmanaged' | 'ready' | 'unavailable' | 'stopping';
    reason?: string;
    platform: string;
  };
  hostMemoryBytes: number;
  limits?: {
    memoryMaxBytes: number;
    totalMemoryMaxBytes: number;
    swapMaxBytes: number;
    tasksMax: number;
  };
  /** Aggregate hard memory ceiling while enforced. */
  slice?: {
    unit: string;
    memoryMaxBytes: number;
  };
  sources?: { memory: WorkloadBudgetSource; totalMemory: WorkloadBudgetSource };
  settings: { memoryMiB?: number; totalMemoryMiB?: number };
  settingsError?: string;
  settingsWritable: boolean;
  applies: 'new-scopes' | 'restart';
  activeScopes: number;
  /**
   * Running scopes, each with the per-engine limit it was launched with
   * (a saved change reaches only scopes launched after it) and the OOM kills
   * Station has observed inside it. Absent from older hosts.
   */
  scopes?: Array<{
    unit: string;
    sessionId?: string;
    memoryMaxBytes?: number;
    oomKills: number;
    /** When Station first saw the latest kill (to its 1 s poll interval). */
    lastOomKillAt?: string;
    /**
     * An engine scope's holder: `placed` keeps the scope's own OOM count
     * readable after the engine dies; `unplaced` means that count will be
     * unknown. Absent for command scopes.
     */
    holder?: 'placed' | 'unplaced';
    /** Why an engine scope's holder is unplaced. */
    holderReason?: WorkloadHolderUnplacedReason;
    /**
     * The scope's largest processes when Station saw its latest kill: the
     * survivors, since the killed process is already gone.
     */
    lastOomKillProcesses?: WorkloadScopeProcess[];
    /** Present while the scope is under memory pressure. */
    pressure?: WorkloadScopePressure;
  }>;
  /** Scopes whose cleanup failed and has not settled. Absent from older hosts. */
  cleanup?: WorkloadScopeCleanupStatus;
}

/**
 * Why a workload scope's cleanup failed: `bus_unavailable` when systemctl
 * could not reach the user manager's bus (retried rarely, since it does not
 * heal within seconds), `command_failed` when systemctl ran and failed, and
 * `other` for anything else.
 */
export type WorkloadScopeCleanupErrorKind =
  | 'bus_unavailable'
  | 'command_failed'
  | 'other';

/** One scope whose cleanup has failed at least once and not settled. */
export interface WorkloadScopeCleanupFailure {
  unit: string;
  sessionId?: string;
  /** Failed cleanup attempts so far. */
  attempts: number;
  errorKind: WorkloadScopeCleanupErrorKind;
  /** The last failure's final line, truncated. */
  lastError: string;
  firstFailedAt: string;
  /** A pending scope: the earliest time Station retries it on its own. */
  nextAttemptAt?: string;
  /** An abandoned scope: when Station stopped retrying it. */
  abandonedAt?: string;
}

/**
 * Cleanup that has not settled. A `pending` scope is retried with
 * exponential backoff; an `abandoned` one is no longer retried until
 * shutdown, which tries every scope once more. At most 256 abandoned scopes
 * are kept; `abandonedDropped` counts those dropped beyond that.
 */
export interface WorkloadScopeCleanupStatus {
  pending: WorkloadScopeCleanupFailure[];
  abandoned: WorkloadScopeCleanupFailure[];
  abandonedDropped: number;
}

/**
 * Why an engine scope has no holder in it: the host has no setsid(1) or
 * sleep(1) to start one, the scope's processes do not include it, or the
 * holder that was found has since gone.
 */
/** One process in a workload scope, as `/proc/<pid>/status` reports it. */
export interface WorkloadScopeProcess {
  pid: number;
  /** The kernel's command name (`comm`, at most 15 characters). */
  name: string;
  /** Resident set size (`VmRSS`). */
  rssBytes: number;
}

/**
 * A workload scope whose working set (`memory.current` less inactive file
 * cache) reached the configured share of its `memory.max`. It leaves
 * pressure once the working set falls 5 points below that share.
 */
export interface WorkloadScopePressure {
  /** When Station saw the scope enter pressure. */
  since: string;
  thresholdPercent: number;
  workingSetBytes: number;
  memoryMaxBytes: number;
  /** `memory.events` `max` when it entered: allocations that hit the limit. */
  limitEvents?: number;
  /** The scope's largest processes when it entered, at most three. */
  largestProcesses?: WorkloadScopeProcess[];
}

export type WorkloadHolderUnplacedReason =
  | 'holder-unavailable'
  | 'not-in-scope'
  | 'holder-gone';

export interface StorageReportStore {
  path: string;
  fileBytes: number;
  walBytes: number;
  growth1DayBytes: number | null;
  growth7DaysBytes: number | null;
  warnings: ('size' | 'daily_growth')[];
  pages: { count: number; size: number; freelistCount: number } | null;
  largestTables: { name: string; bytes: number; rows: number }[] | null;
}

export interface StorageReport {
  sampledAt: number;
  inventoryComplete: boolean;
  stores: StorageReportStore[];
  largestSessions: { sessionId: string; estimatedBytes: number }[] | null;
}

/** `process.platform` values a Station reports; any other is not repeated. */
export const STATION_MACHINE_PLATFORMS = [
  'aix',
  'android',
  'darwin',
  'freebsd',
  'linux',
  'openbsd',
  'sunos',
  'win32',
] as const;

/** `process.arch` values a Station reports; any other is not repeated. */
export const STATION_MACHINE_ARCHITECTURES = [
  'arm',
  'arm64',
  'ia32',
  'loong64',
  'mips',
  'mipsel',
  'ppc64',
  'riscv64',
  's390x',
  'x64',
] as const;

/**
 * Stable facts about the computer a Station runs on
 * (`GET /api/system/machine`), so work can be sent to a machine that can do
 * it. An absent field is unknown. It never carries load: host CPU load must
 * not influence product behavior (#930).
 */
export interface StationMachineFacts {
  platform?: (typeof STATION_MACHINE_PLATFORMS)[number];
  arch?: (typeof STATION_MACHINE_ARCHITECTURES)[number];
  totalMemoryBytes?: number;
  logicalCpuCount?: number;
}

/**
 * The facts in an untrusted answer that hold a known value. Anything else is
 * dropped, so another host's free text is never repeated. `undefined` when no
 * fact is known.
 */
export function parseStationMachineFacts(
  value: unknown,
): StationMachineFacts | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const platform = STATION_MACHINE_PLATFORMS.find(
    (known) => known === record.platform,
  );
  const arch = STATION_MACHINE_ARCHITECTURES.find(
    (known) => known === record.arch,
  );
  const count = (candidate: unknown): number | undefined =>
    typeof candidate === 'number' &&
    Number.isSafeInteger(candidate) &&
    candidate > 0
      ? candidate
      : undefined;
  const totalMemoryBytes = count(record.totalMemoryBytes);
  const logicalCpuCount = count(record.logicalCpuCount);
  const facts: StationMachineFacts = {
    ...(platform ? { platform } : {}),
    ...(arch ? { arch } : {}),
    ...(totalMemoryBytes ? { totalMemoryBytes } : {}),
    ...(logicalCpuCount ? { logicalCpuCount } : {}),
  };
  return Object.keys(facts).length > 0 ? facts : undefined;
}

/** What this Station is running that keeps its computer awake. */
export interface KeepAwakeWork {
  /** Chats writing a reply or with an agent's background task running. */
  chats: number;
  automations: number;
  /** Station's own long jobs, such as installs and clones. */
  jobs: number;
}

/**
 * `GET /api/system/keep-awake`: whether Station is keeping its computer awake
 * now, and for what. The state is one of:
 *
 * - `awake`: held; the screen may still turn off.
 * - `idle`: nothing that counts is running.
 * - `off`: the setting is off.
 * - `battery`: work is running on battery at or below `batteryFloorPercent`.
 * - `starting`: asked for, not confirmed yet.
 * - `unavailable`: this computer refused or has no way to do it; Station
 *   tries again by itself.
 */
export interface KeepAwakeStatus {
  state: 'awake' | 'idle' | 'off' | 'battery' | 'starting' | 'unavailable';
  work: KeepAwakeWork;
  batteryFloorPercent: number;
  /** The computer's own battery; absent when it has none or cannot say. */
  battery?: { discharging: boolean; percent: number };
  /** Node's name for the Station computer's system, such as `darwin`. */
  platform: string;
}
