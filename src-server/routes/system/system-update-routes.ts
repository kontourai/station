import { execFile as execFileCb, spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import type {
  SelfUpdateUnavailableCode,
  SystemRuntimeIdentity,
  UpdateProvenanceIssue,
} from '@kontourai/station-contracts/system-status';
import {
  OWNED_DEPENDENCY_INSTALL_SCRIPT,
  ownedDependencyInstallerUnavailable,
} from '@kontourai/station-shared/owned-dependency-installer';
import {
  DEFAULT_SERVER_PORT,
  DEFAULT_UI_PORT,
} from '@kontourai/station-shared/ports';
import { resolveStationRoot } from '@kontourai/station-shared/runtime-path-resolver';
import { readServiceUpdateProgress } from '@kontourai/station-shared/service-launcher-protocol';
import { HANDOFF_DEFAULTS } from '@kontourai/station-supervisor/protocol';
import { type Context, Hono } from 'hono';
import {
  isSupervisedEnvironment,
  requestSupervisorHandoff,
} from '../../runtime/bootstrap/supervisor-link.js';
import { systemOps } from '../../telemetry/metrics.js';
import { execGit } from '../../utils/git-exec.js';
import { isRecord } from '../../utils/is-record.js';
import { resolveHomeDir } from '../../utils/paths.js';
import { errorMessage } from '../schemas/schemas.js';
import {
  type ArchiveUpdateOptions,
  applyArchiveUpdate,
  applyStagedServerUpdate,
  archiveApplyMethod,
  archiveUpdateStatus,
} from './archive-update.js';
import { readSystemRuntimeIdentity } from './build-provenance.js';
import {
  fetchChannelLatestSha,
  type InstallProvenance,
  resolveInstallProvenance,
  resolveSelfUpdateEligibility,
  type SelfUpdateEligibility,
} from './install-provenance.js';
import { keptHomeDataSummary } from './kept-home-data.js';
import { managedUpdateRefusalFor } from './managed-update-policy.js';
import {
  emitRestartDiagnostic,
  readSelfUpdateRestartRecord,
  restartStateFilePath,
  writeSelfUpdateRestartRecord,
} from './self-update-restart-state.js';
import {
  SELF_UPDATE_WATCHDOG_DEADLINE_MS,
  SELF_UPDATE_WATCHDOG_LAUNCH_GRACE_MS,
} from './self-update-watchdog.js';
import type { SystemStatusDeps } from './system-route-types.js';

const execFileAsync = promisify(execFileCb);
/** The launcher's VERSION_PATTERN: an exact version a request may name. */
const EXACT_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;
const DEFAULT_INSTANCE_ID = 'default';

/**
 * Whether this process runs under a supervisor that restarts it on exit, which
 * the git-pull path's detach-then-`exit(0)` restart would fight (#2674):
 *
 * - `STATION_SUPERVISOR_PID` is the operative fact, not a label. A supervisor
 *   sets it on exactly the server it supervises — `station service run`
 *   passes `supervisorPid`, the desktop sets it on its sidecar, and dev
 *   harnesses set it on the servers they own — and it is what arms this
 *   server's parent watchdog. `station start` deletes it from its plain
 *   spawns (lifecycle.ts), and the child-env scrub removes it from terminals
 *   and engine children (child-process-environment.ts). It covers the
 *   Windows service too.
 * - `STATION_SERVICE_MANAGED=1` is written by the launchd/systemd unit and
 *   (since #2675) the Windows task wrapper, and inherited through the
 *   supervisor. It catches the case the PID cannot: a replacement a PREVIOUS git-pull restart spawned under the service, which
 *   `performGitPullRestart` strips of the PID but still lives in the unit's
 *   process group (systemd `KillMode=mixed`) and is still restarted by it.
 *
 * The two signals prove different things, so they map to different codes:
 * the unit's marker proves the installed service (`service-managed`); the PID
 * alone proves only that SOME supervisor exists (`supervised`) — the Windows
 * service, the desktop, or a dev harness — and its remedy says so rather than
 * claiming the service.
 *
 * The desktop app's sidecar runs from its bundle (`desktop-bundle`
 * provenance, its own installer-driven self-update), so in practice this
 * predicate only gates the source checkout's git-pull path.
 */
function coreUpdateSupervision(
  env: NodeJS.ProcessEnv = process.env,
): SelfUpdateUnavailableCode | null {
  // Under the process supervisor nothing exits: the update rebuilds and asks
  // for a handoff, which replaces this generation in place whatever started
  // the supervisor (the service included). The PID below is the supervisor's
  // own then, set on every generation it forks.
  if (isSupervisedEnvironment(env)) return null;
  if (env.STATION_SERVICE_MANAGED === '1') return 'service-managed';
  if (env.STATION_SUPERVISOR_PID?.trim()) return 'supervised';
  return null;
}

/**
 * The remedy for `service-managed`, phrased as a clause (the GET reason) …
 * Plain quotes, not backticks: both strings render as plain text in the
 * settings card, where backticks would print literally.
 */
const SERVICE_MANAGED_REASON =
  'this server runs under the installed Station service, which restarts it on exit. Stop the service with "station service stop", run "station upgrade", then start it again with "station service start" (pass the same --instance/--base options the service was installed with)';

/** … and as the POST refusal sentence. */
const SERVICE_MANAGED_REFUSAL =
  'This Station server cannot update itself in place: it runs under the installed Station service, which restarts it on exit and would race the rebuild. Stop the service with "station service stop", run "station upgrade", then start it again with "station service start" (pass the same --instance/--base options the service was installed with).';

/** The remedy for `supervised`: a supervisor, not necessarily the service. */
const SUPERVISED_REASON =
  'a supervising process runs this server and restarts or stops it with its own lifecycle. Stop that supervisor, then run "station upgrade" from this checkout (for the installed Station service on Windows: "station service stop", "station upgrade", then "station service start")';

const SUPERVISED_REFUSAL =
  'This Station server cannot update itself in place: a supervising process runs it and would restart or stop it mid-rebuild. Stop that supervisor, then run "station upgrade" from this checkout (for the installed Station service on Windows: "station service stop", "station upgrade", then "station service start").';

const SUPERVISION_REMEDY: Record<
  SelfUpdateUnavailableCode,
  { reason: string; refusal: string }
> = {
  'service-managed': {
    reason: SERVICE_MANAGED_REASON,
    refusal: SERVICE_MANAGED_REFUSAL,
  },
  supervised: { reason: SUPERVISED_REASON, refusal: SUPERVISED_REFUSAL },
};

/**
 * The repository's owned dependency bootstrap, the same script `station
 * upgrade` runs (station#1747); see `@kontourai/station-shared/owned-dependency-installer`.
 */
const CORE_UPDATE_DEPENDENCY_INSTALL = ['run', OWNED_DEPENDENCY_INSTALL_SCRIPT];

function restartVerificationDeadlineAt(startedAt: string): string | null {
  const startedAtMs = Date.parse(startedAt);
  if (!Number.isFinite(startedAtMs)) return null;
  return new Date(
    startedAtMs +
      SELF_UPDATE_WATCHDOG_DEADLINE_MS +
      SELF_UPDATE_WATCHDOG_LAUNCH_GRACE_MS,
  ).toISOString();
}

interface InstanceStateRecord {
  baseDir: string;
  instanceId: string;
  serverPid: number | null;
  serverPort: number;
  startedAt: string;
  statePath: string;
  uiPid: number | null;
  uiPort: number;
}

function parsePidList(raw: string): Array<number | null> {
  return raw
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((value) => {
      const parsed = Number.parseInt(value, 10);
      return Number.isFinite(parsed) ? parsed : null;
    });
}

function isProcessAlive(pid: number | null | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function isInstanceRunning(record: InstanceStateRecord): boolean {
  return isProcessAlive(record.serverPid) || isProcessAlive(record.uiPid);
}

function readInstanceStateFile(path: string): InstanceStateRecord | null {
  try {
    const parsed = JSON.parse(
      readFileSync(path, 'utf-8'),
    ) as Partial<InstanceStateRecord>;
    if (typeof parsed.instanceId !== 'string' || !parsed.instanceId) {
      return null;
    }

    return {
      instanceId: parsed.instanceId,
      serverPid: parsed.serverPid ?? null,
      uiPid: parsed.uiPid ?? null,
      serverPort: parsed.serverPort ?? DEFAULT_SERVER_PORT,
      uiPort: parsed.uiPort ?? DEFAULT_UI_PORT,
      baseDir:
        typeof parsed.baseDir === 'string' && parsed.baseDir
          ? parsed.baseDir
          : '',
      startedAt:
        typeof parsed.startedAt === 'string' && parsed.startedAt
          ? parsed.startedAt
          : new Date(0).toISOString(),
      statePath: path,
    };
  } catch {
    return null;
  }
}

function readPriorPidInstanceState(
  gitRoot: string,
): InstanceStateRecord | null {
  const pidFile = join(gitRoot, '.station.pids');
  if (!existsSync(pidFile)) return null;

  const [serverPid, uiPid] = parsePidList(readFileSync(pidFile, 'utf-8'));
  const record: InstanceStateRecord = {
    instanceId: DEFAULT_INSTANCE_ID,
    serverPid,
    uiPid,
    serverPort: DEFAULT_SERVER_PORT,
    uiPort: DEFAULT_UI_PORT,
    baseDir: '',
    startedAt: new Date(0).toISOString(),
    statePath: pidFile,
  };

  if (!isInstanceRunning(record)) {
    rmSync(pidFile, { force: true });
    return null;
  }

  return record;
}

function listRunningInstances(gitRoot: string): InstanceStateRecord[] {
  const records: InstanceStateRecord[] = [];
  const instanceStateDir = join(gitRoot, '.station', 'instances');

  if (existsSync(instanceStateDir)) {
    for (const entry of readdirSync(instanceStateDir)) {
      if (!entry.endsWith('.json')) continue;
      const statePath = join(instanceStateDir, entry);
      const record = readInstanceStateFile(statePath);
      if (!record || !isInstanceRunning(record)) {
        rmSync(statePath, { force: true });
        continue;
      }
      records.push(record);
    }
  }

  const hasDefaultRecord = records.some(
    (record) => record.instanceId === DEFAULT_INSTANCE_ID,
  );
  const priorPidRecord = readPriorPidInstanceState(gitRoot);
  if (priorPidRecord && !hasDefaultRecord) {
    records.push(priorPidRecord);
  } else if (priorPidRecord && hasDefaultRecord) {
    rmSync(priorPidRecord.statePath, { force: true });
  }

  return records.sort((left, right) =>
    left.startedAt.localeCompare(right.startedAt),
  );
}

function describeInstance(record: InstanceStateRecord): string {
  const home = record.baseDir || '(unknown home)';
  return `${record.instanceId} — server ${record.serverPort}, ui ${record.uiPort}, home ${home}`;
}

function getSelfUpdateConflictError(
  gitRoot: string,
  currentInstanceId: string,
): string | null {
  const siblings = listRunningInstances(gitRoot).filter(
    (record) => record.instanceId !== currentInstanceId,
  );
  if (siblings.length === 0) return null;

  return [
    'Core update is blocked because this checkout shares build artifacts with other live Station instances.',
    'Stop the sibling instance(s) first or rerun the update from a different checkout.',
    ...siblings.map((record) => `  - ${describeInstance(record)}`),
  ].join('\n');
}

function updateInstanceRecord(
  record: Record<string, string | number | boolean | null | unknown>,
  serverPid: number,
) {
  const nextRecord = { ...record };

  nextRecord.serverPid = serverPid;
  if ('pid' in nextRecord) {
    nextRecord.pid = serverPid;
  }
  if (Array.isArray(nextRecord.pids)) {
    const nextPids = [...nextRecord.pids];
    nextPids[0] = serverPid;
    nextRecord.pids = nextPids;
  }
  if (isRecord(nextRecord.server)) {
    nextRecord.server = {
      ...nextRecord.server,
      pid: serverPid,
    };
  }
  nextRecord.updatedAt = new Date().toISOString();

  return nextRecord;
}

function updateInstanceStatePayload(
  payload: unknown,
  instanceId: string | undefined,
  serverPid: number,
): unknown {
  if (Array.isArray(payload)) {
    if (!instanceId) return payload;
    return payload.map((entry) => {
      if (
        isRecord(entry) &&
        typeof entry.instanceId === 'string' &&
        entry.instanceId === instanceId
      ) {
        return updateInstanceRecord(entry, serverPid);
      }
      return entry;
    });
  }

  if (!isRecord(payload)) {
    return payload;
  }

  if (instanceId && Array.isArray(payload.instances)) {
    return {
      ...payload,
      instances: payload.instances.map((entry) => {
        if (
          isRecord(entry) &&
          typeof entry.instanceId === 'string' &&
          entry.instanceId === instanceId
        ) {
          return updateInstanceRecord(entry, serverPid);
        }
        return entry;
      }),
    };
  }

  if (
    instanceId &&
    isRecord(payload.instances) &&
    isRecord(payload.instances[instanceId])
  ) {
    return {
      ...payload,
      instances: {
        ...payload.instances,
        [instanceId]: updateInstanceRecord(
          payload.instances[instanceId] as Record<
            string,
            string | number | boolean | null | unknown
          >,
          serverPid,
        ),
      },
    };
  }

  if (
    instanceId &&
    typeof payload.instanceId === 'string' &&
    payload.instanceId !== instanceId
  ) {
    return payload;
  }

  return updateInstanceRecord(payload, serverPid);
}

function updateRestartState(logger: any, gitRoot: string, serverPid: number) {
  const instanceStatePath = process.env.STATION_INSTANCE_STATE_PATH;
  const instanceId = process.env.STATION_INSTANCE_ID;

  if (instanceStatePath && existsSync(instanceStatePath)) {
    try {
      const rawState = readFileSync(instanceStatePath, 'utf-8').trim();
      if (rawState) {
        const nextState = updateInstanceStatePayload(
          JSON.parse(rawState) as unknown,
          instanceId,
          serverPid,
        );
        writeFileSync(
          instanceStatePath,
          `${JSON.stringify(nextState, null, 2)}\n`,
        );
        return;
      }
    } catch (error) {
      logger.warn(
        'Core restart: failed to rewrite instance state; using the prior pidfile path',
        {
          error: errorMessage(error),
          instanceId,
          instanceStatePath,
        },
      );
    }
  }

  const pidFile = join(gitRoot, '.station.pids');
  if (existsSync(pidFile)) {
    const pids = readFileSync(pidFile, 'utf-8').trim().split(' ');
    const uiPid = pids[1] || '';
    writeFileSync(pidFile, `${serverPid} ${uiPid}`);
  }
}

export interface GitPullRestartInput {
  gitRoot: string;
  port: string;
  newHash: string;
  /**
   * Full 40-char sha — must reach the child's STATION_BUILD_SHA env so the
   * watchdog can verify BUILD IDENTITY, not just liveness (archive#1903
   * review finding 1): a 200 from a stale respawned old build, or from any
   * other process that happens to answer on this port, must not read as a
   * healthy new server.
   */
  newHashFull: string;
  instanceId: string;
  restartStatePath: string;
  startedAt: string;
  moduleDir: string;
  logger: any;
  spawnFn: typeof spawn;
  exitFn: (code: number) => void;
}

/**
 * Spawns the new server, then spawns a DETACHED watchdog (archive#1903) that
 * does not need the port and can therefore keep running after this process
 * exits — the exit itself is what frees the port for the new server to
 * bind, so this process cannot stay alive to verify anything on its own.
 * The watchdog polls the new server's own health endpoint and is the only
 * thing that ever marks a restart `verified`; if it never sees a 200 within
 * budget it kills the new server (tonight's actual failure mode was a
 * process that bound the port, held the socket, and answered nothing) and
 * records `failed` durably at `restartStatePath` — see
 * self-update-boot-report.ts for the read side.
 *
 * Extracted from the route handler and injected with `spawnFn`/`exitFn` so
 * it is directly unit-testable without a real 500ms timer or a real
 * `process.exit` call (archive#1903 tests).
 */
export function performGitPullRestart(input: GitPullRestartInput): void {
  const serverEnv: Record<string, string> = {
    ...(process.env as Record<string, string>),
    PORT: input.port,
    // The child inherits the PARENT's env otherwise — including whatever
    // STATION_BUILD_SHA/STATION_INSTANCE_ID the OLD build was started with.
    // Left alone, `/api/system/status` on the NEW process would keep
    // reporting the OLD identity, and the watchdog's identity check below
    // would never verify a genuinely successful restart.
    STATION_BUILD_SHA: input.newHashFull,
    STATION_INSTANCE_ID: input.instanceId,
  };
  // The replacement intentionally runs unwatched: the old supervisor PID is
  // not its parent, and correctness during an in-place update wins over this
  // watchdog backstop.
  delete serverEnv.STATION_SUPERVISOR_PID;
  const child = input.spawnFn(
    process.execPath,
    ['dist-server/command-station.js'],
    {
      cwd: input.gitRoot,
      stdio: 'ignore',
      detached: true,
      env: serverEnv,
      windowsHide: true,
    },
  );
  child.unref();

  if (
    typeof child.pid === 'number' &&
    Number.isSafeInteger(child.pid) &&
    child.pid > 0
  ) {
    updateRestartState(input.logger, input.gitRoot, child.pid);

    const watchdogEntry = join(input.moduleDir, 'self-update-watchdog.js');
    const watchdogInput = JSON.stringify({
      pid: child.pid,
      port: Number(input.port),
      hash: input.newHash,
      instanceId: input.instanceId,
      startedAt: input.startedAt,
      gitRoot: input.gitRoot,
    });
    try {
      const watchdog = input.spawnFn(
        process.execPath,
        [watchdogEntry, watchdogInput],
        {
          cwd: input.gitRoot,
          stdio: 'ignore',
          detached: true,
          windowsHide: true,
        },
      );
      watchdog.unref();
      input.logger.info('Core restart: health-verification watchdog spawned', {
        watchdogPid: watchdog.pid,
        targetPid: child.pid,
        hash: input.newHash,
      });
    } catch (error) {
      // The restart-state record stays `pending` forever in this case —
      // classifyRestartRecordAtBoot ages it into `stale-pending` rather than
      // silently reading as fine.
      input.logger.error(
        'Core restart: failed to spawn health-verification watchdog; restart outcome will remain unverified',
        { error: errorMessage(error) },
      );
    }
  } else {
    input.logger.error(
      'Core restart: spawn returned no pid; cannot verify or record restart health',
    );
  }

  input.logger.info('Core restart: new server spawned', {
    pid: child.pid,
    hash: input.newHash,
  });
  input.exitFn(0);
}

/**
 * How long the update waits for its handoff to start. A trial that has not
 * parked within the supervisor's park timeout is rolled back, which this
 * generation hears, so past this margin nothing is still on its way.
 */
const SUPERVISED_HANDOFF_ANSWER_MS = HANDOFF_DEFAULTS.parkTimeoutMs + 15_000;

/**
 * The supervised restart (#3851): asks the supervisor for a handoff instead
 * of spawning a replacement and exiting. The pending record is already
 * written; the generation the handoff leaves serving resolves it
 * (`resolveSupervisedRestart`). Here only the outcomes this generation
 * survives are settled: a refusal, or no answer within
 * SUPERVISED_HANDOFF_ANSWER_MS, is recorded as failed; a rollback was
 * already recorded by this generation's own outcome listener. `handedOff`
 * says this generation is draining into the new build.
 */
async function restartUnderSupervisor(
  c: Context,
  input: {
    restartStatePath: string;
    pending: {
      instanceId: string;
      hash: string;
      port: number;
      startedAt: string;
    };
    deadlineAt: string;
    restartStateWriter: typeof writeSelfUpdateRestartRecord;
    logger: any;
  },
): Promise<{ response: Response; handedOff: boolean }> {
  const { pending } = input;
  const outcome = await requestSupervisorHandoff({
    timeoutMs: SUPERVISED_HANDOFF_ANSWER_MS,
  });
  if (outcome.status === 'draining') {
    input.logger.info('Core restart: supervisor handoff started', {
      hash: pending.hash,
    });
    const response = c.json({
      success: true,
      hash: pending.hash,
      message: `Build succeeded (${pending.hash}). Handing over to the new build and verifying it comes up healthy…`,
      restarting: true,
      restart: {
        expectedHash: pending.hash,
        expectedInstanceId: pending.instanceId,
        deadlineAt: input.deadlineAt,
      },
    });
    return { response, handedOff: true };
  }
  if (outcome.status !== 'rolled-back') {
    input.restartStateWriter(input.restartStatePath, {
      ...pending,
      pid: process.pid,
      status: 'failed',
      resolvedAt: new Date().toISOString(),
      failureCode:
        outcome.status === 'refused' ? 'handoff-refused' : 'handoff-unanswered',
    });
  }
  input.logger.warn('Core restart: supervisor handoff did not start', {
    hash: pending.hash,
    status: outcome.status,
    ...('reason' in outcome && outcome.reason
      ? { reason: outcome.reason }
      : {}),
  });
  const detail =
    outcome.status === 'refused'
      ? `the supervisor refused the handoff (${outcome.reason})`
      : outcome.status === 'rolled-back'
        ? `the new build failed to start${outcome.reason ? ` (${outcome.reason})` : ''}`
        : outcome.status === 'unanswered'
          ? 'the supervisor did not answer the handoff request'
          : 'no supervisor runs this server';
  const response = c.json(
    {
      success: false,
      error: `Build succeeded (${pending.hash}), but ${detail}. This server keeps running its current build; restart Station to run the new one.`,
    },
    outcome.status === 'unanswered' ? 504 : 409,
  );
  return { response, handedOff: false };
}

/**
 * Output ceiling for the install and build subprocesses. `execFile` buffers
 * stdout/stderr and kills the child when the default 1 MiB is exceeded — a
 * full dependency install plus a Vite build prints far more than that, which
 * would read as a failed step while the step itself was fine.
 */
const CORE_UPDATE_STEP_MAX_BUFFER = 64 * 1024 * 1024;

/**
 * Runs the owned dependency install, then the build; returns the user-facing
 * failure, or `null` when both succeeded. Nothing has been restarted when
 * this fails, but the install may already have replaced dependencies under
 * the running server — which is why the message says so.
 */
async function runInstallAndBuild(
  gitRoot: string,
  buildInstance: string,
): Promise<string | null> {
  const stepOptions = {
    cwd: gitRoot,
    timeout: 600000,
    maxBuffer: CORE_UPDATE_STEP_MAX_BUFFER,
    windowsHide: true,
  };
  let step = 'installing dependencies';
  try {
    await execFileAsync('npm', CORE_UPDATE_DEPENDENCY_INSTALL, stepOptions);
    // Build through the pulled checkout's own `station build`, which runs
    // buildApplication(): raw `npm run build:*` never refreshes
    // dist-server/station-build.json, and a stale manifest is what sends a
    // supervisor into the "managed boot identity mismatch" kill-loop
    // (station#2671). A subprocess rather than an import: the pulled tree's
    // CLI is the one that knows how to build the pulled tree, and the server
    // does not reach into the CLI package. `--instance=default` targets
    // dist-server/dist-ui — the same directories the raw builds wrote and
    // the restart below launches. A supervised server builds its own
    // instance instead: the handoff reruns the entry it runs, which lives in
    // that instance's build directory.
    step = 'building';
    await execFileAsync(
      join(gitRoot, 'station'),
      ['build', `--instance=${buildInstance}`],
      stepOptions,
    );
    return null;
  } catch (error) {
    // An execFile failure message carries the child's whole stderr; with the
    // raised buffer that can be megabytes. Keep the tail, where the failure is.
    const detail = errorMessage(error);
    const boundedDetail =
      detail.length > 4000 ? `…${detail.slice(-4000)}` : detail;
    return `Core update failed while ${step}: ${boundedDetail}. The pull already landed and nothing was restarted, but dependencies may already be updated under this running server; fix the failure, then rerun the update or restart the server.`;
  }
}

/**
 * Seams for the archive update path (#2675 D3): where this server's module
 * lives (the install it belongs to), its environment (the launcher context),
 * and the release-manifest fetch and keys.
 */
export interface SystemUpdateRouteOptions extends ArchiveUpdateOptions {
  moduleDir?: string;
}

/**
 * This server's install provenance, from this module's own location (the
 * install the running bundle belongs to): what `createSystemUpdateRoutes`
 * resolves by default, for the runtime's update coordinator (#3851).
 */
export function resolveThisServerProvenance(): InstallProvenance {
  return resolveInstallProvenance(dirname(fileURLToPath(import.meta.url)));
}

export function createSystemUpdateRoutes(
  deps: SystemStatusDeps,
  logger: any,
  restartStateWriter: typeof writeSelfUpdateRestartRecord = writeSelfUpdateRestartRecord,
  routeOptions: SystemUpdateRouteOptions = {},
) {
  const app = new Hono();
  const options: SystemUpdateRouteOptions = {
    managedUpdates: deps.managedUpdates ?? null,
    ...routeOptions,
  };
  /**
   * #4522: the managed policy's refusal for this server's install, answered
   * before any network, git or file work, so a refused update contacts
   * nothing.
   */
  const managedRefusal = (provenance: InstallProvenance) =>
    managedUpdateRefusalFor(provenance, options.managedUpdates);
  const moduleDir =
    options.moduleDir ?? dirname(fileURLToPath(import.meta.url));
  const provenanceOfThisServer = () => resolveInstallProvenance(moduleDir);
  /**
   * A supervised update between its pull and its handoff, or handed off and
   * draining: another apply would pull and build under it, then report a
   * restart that is already happening.
   */
  let supervisedUpdateInFlight = false;

  const verifyManagedRuntime = async (c: any) => {
    try {
      systemOps.add(1, { op: 'verify_bedrock' });
      const { BedrockClient, ListFoundationModelsCommand } = await import(
        '@aws-sdk/client-bedrock'
      );
      const body = (await c.req.json().catch(() => ({}))) as {
        region?: string;
      };
      const region = body.region || deps.getAppConfig().region || 'us-east-1';
      const client = new BedrockClient({ region });
      await client.send(new ListFoundationModelsCommand({}));
      return c.json({ verified: true, region });
    } catch (error: unknown) {
      logger.warn('Bedrock verification failed', {
        error: errorMessage(error),
      });
      return c.json({ verified: false, error: errorMessage(error) });
    }
  };

  app.post('/verify-managed-runtime', verifyManagedRuntime);
  app.post('/verify-bedrock', async (c) => {
    return verifyManagedRuntime(c);
  });

  // A stamped desktop bundle has no repository to pull, so the check compares
  // the stamp's sha against the head of its channel ref. The remote being
  // unreachable is a disclosed warning (`remoteUnreachable` + `message`),
  // never an `error` — the SDK throws on `error`, which is exactly how "Not a
  // git repository" used to eat the whole surface (archive#1624).
  const desktopBundleUpdateStatus = async (
    provenance: Extract<
      ReturnType<typeof resolveInstallProvenance>,
      { installKind: 'desktop-bundle' }
    >,
  ) => {
    // Git-based self-update (archive#1624): when this bundle's recorded
    // source checkout is present and proves the same repository identity,
    // "apply" means running that checkout's own installer instead of asking
    // the user to reinstall by hand.
    const eligibility = await resolveSelfUpdateEligibility(provenance);
    const selfUpdateUnavailableReason = eligibility.eligible
      ? null
      : eligibility.reason;
    const base = {
      installKind: 'desktop-bundle' as const,
      applyMethod: eligibility.eligible
        ? ('self-update' as const)
        : ('reinstall' as const),
      channel: provenance.channel,
      branch: provenance.ref.startsWith('origin/')
        ? provenance.ref.slice('origin/'.length)
        : provenance.ref,
      currentHash: provenance.sha.substring(0, 7),
      selfUpdateUnavailableReason,
      selfUpdateUnavailableCode: null,
    };
    try {
      const latestSha = await fetchChannelLatestSha(
        provenance.repository,
        provenance.ref,
      );
      return {
        ...base,
        remoteHash: latestSha.substring(0, 7),
        updateAvailable: latestSha !== provenance.sha,
        technicalDetail: null,
      };
    } catch (error) {
      logger.warn('Core update check: channel remote unreachable', {
        error: errorMessage(error),
        repository: provenance.repository,
      });
      return {
        ...base,
        updateAvailable: false,
        remoteUnreachable: true,
        message: `Could not reach ${provenance.repository} to check the ${provenance.channel} channel.`,
        // The caught diagnostic — the underlying network/git failure the
        // user-facing message above deliberately summarizes.
        technicalDetail: errorMessage(error),
      };
    }
  };

  /**
   * The unknown-provenance refusal, rendered FROM the resolver's reason code
   * rather than re-parsed out of `detail` text: `missing` and `invalid-stamp`
   * word the situation differently. The resolver `detail` — which carries
   * filesystem paths — goes to `technicalDetail` only, never into this
   * user-facing copy.
   */
  const unknownProvenanceMessage = (
    provenance: Extract<InstallProvenance, { installKind: 'unknown' }>,
  ): string => {
    if (provenance.reason === 'invalid-stamp') {
      return "This server's update provenance is invalid. Station cannot determine whether a server update is available, so updates cannot be checked from here.";
    }
    return 'This install carries no update provenance, so updates cannot be checked from here.';
  };

  // Runs the verified checkout's own installer, detached: the installer (not
  // this process) owns the build gates, the atomic app swap, and --relaunch;
  // its lock dir is the natural in-progress signal. Output goes to a log under
  // the Station home so a failed background update is diagnosable.
  const applyDesktopSelfUpdate = (
    c: Context,
    eligibility: Extract<SelfUpdateEligibility, { eligible: true }>,
  ) => {
    // Canonical derivation, not a second hand-rolled copy: the spawner leaves
    // STATION_ROOT unset for a self-rooted home (`--home`, `--base`,
    // `--temp-home`), where re-deriving the `~/.station` default would point
    // this lock -- and the installer this hands it to -- at the shared root
    // that home deliberately does not use.
    const stationRoot = resolveStationRoot();
    const lockDir = join(stationRoot, 'cache', 'nightly', 'install.lock');
    if (existsSync(lockDir)) {
      return c.json(
        { success: false, error: 'An update is already in progress.' },
        409,
      );
    }
    systemOps.add(1, { op: 'apply_self_update' });
    const logDir = join(resolveHomeDir(), 'updates');
    mkdirSync(logDir, { recursive: true, mode: 0o700 });
    const logPath = join(
      logDir,
      `self-update-${new Date().toISOString().replaceAll(':', '-')}.log`,
    );
    const logFd = openSync(logPath, 'a', 0o600);
    try {
      const child = spawn(
        '/bin/zsh',
        [eligibility.installerPath, '--relaunch'],
        {
          cwd: eligibility.checkoutPath,
          detached: true,
          stdio: ['ignore', logFd, logFd],
          windowsHide: true,
          env: { ...process.env, STATION_ROOT: stationRoot },
        },
      );
      child.unref();
      logger.info('Self-update started', {
        checkout: eligibility.checkoutPath,
        logPath,
        pid: child.pid,
      });
    } finally {
      closeSync(logFd);
    }
    return c.json(
      {
        success: true,
        updating: true,
        logPath,
        message:
          'Update started — Station rebuilds from source and restarts when complete.',
      },
      202,
    );
  };

  app.get('/core-update', async (c) => {
    // Identity is captured ONCE, before any async comparison: it comes from
    // the env baked at process start, so a comparison that takes a while (or
    // fails) must still report the identity of the process ANSWERING, not
    // whatever the env says by the time the response is written.
    const serverIdentity: SystemRuntimeIdentity | null =
      readSystemRuntimeIdentity();
    // However this Station was installed: somebody has to be told.
    const keptHomeData = keptHomeDataSummary(c.req.raw, resolveHomeDir()).catch(
      () => undefined,
    );
    const provenance = provenanceOfThisServer();
    const provenanceIssue: UpdateProvenanceIssue | null =
      provenance.installKind === 'unknown' ? provenance.reason : null;

    const managed = managedRefusal(provenance);
    if (managed) {
      return c.json({
        installKind: provenance.installKind,
        updateAvailable: false,
        message: `${managed.sentence}.`,
        managedPolicyCode: managed.code,
        keptHomeData: await keptHomeData,
        serverIdentity,
        provenanceIssue,
        technicalDetail: null,
        selfUpdateUnavailableReason: managed.sentence,
        selfUpdateUnavailableCode: null,
      });
    }

    if (provenance.installKind === 'desktop-bundle') {
      const status = await desktopBundleUpdateStatus(provenance);
      return c.json({
        ...status,
        keptHomeData: await keptHomeData,
        serverIdentity,
        provenanceIssue,
      });
    }

    if (provenance.installKind === 'archive') {
      const status = await archiveUpdateStatus(provenance, {
        ...options,
        includeStaged: c.req.query('staged') === '1',
      });
      // A client's fresh check is this server's check too (#3851): it
      // refreshes the cache and lets the download policy act on it.
      if (status.applyMethod === 'service-update')
        void deps.serverUpdate?.recordCheck(status);
      if (status.technicalDetail) {
        logger.warn('Core update check: release manifest check failed', {
          releaseCheck: status.releaseCheck,
          error: status.technicalDetail,
        });
      }
      return c.json({
        ...status,
        keptHomeData: await keptHomeData,
        serverIdentity,
        provenanceIssue,
      });
    }

    if (provenance.installKind === 'unknown') {
      return c.json({
        installKind: 'unknown',
        updateAvailable: false,
        message: unknownProvenanceMessage(provenance),
        keptHomeData: await keptHomeData,
        serverIdentity,
        provenanceIssue,
        // Filesystem paths live here, not in user-facing copy.
        technicalDetail: provenance.detail,
        selfUpdateUnavailableReason: null,
        selfUpdateUnavailableCode: null,
      });
    }

    // Source-checkout apply is refused under a supervisor (#2674); the GET
    // says so up front so a client never offers an apply the POST refuses.
    const selfUpdateUnavailableCode = coreUpdateSupervision();
    const selfUpdateUnavailableReason =
      selfUpdateUnavailableCode === null
        ? null
        : SUPERVISION_REMEDY[selfUpdateUnavailableCode].reason;

    try {
      const { gitRoot, branch, sha: currentHash } = provenance;

      let hasUpstream = false;
      try {
        await execGit(['rev-parse', '--abbrev-ref', `${branch}@{u}`], {
          cwd: gitRoot,
          encoding: 'utf-8',
        });
        hasUpstream = true;
      } catch (e) {
        logger.debug('Failed to check upstream branch', { error: e });
        try {
          await execGit(['remote', 'get-url', 'origin'], {
            cwd: gitRoot,
            encoding: 'utf-8',
          });
          await execGit(['fetch', 'origin', branch, '--quiet'], {
            cwd: gitRoot,
            timeout: 15000,
          });
          await execGit(
            ['branch', `--set-upstream-to=origin/${branch}`, branch],
            {
              cwd: gitRoot,
              encoding: 'utf-8',
            },
          );
          hasUpstream = true;
        } catch (autoConfigureError) {
          logger.debug('Failed to auto-configure upstream', {
            error: autoConfigureError,
          });
        }
      }

      if (!hasUpstream) {
        return c.json({
          installKind: 'source-checkout',
          applyMethod: 'git-pull',
          currentHash,
          branch,
          behind: 0,
          ahead: 0,
          updateAvailable: false,
          noUpstream: true,
          keptHomeData: await keptHomeData,
          serverIdentity,
          provenanceIssue,
          technicalDetail: null,
          selfUpdateUnavailableReason,
          selfUpdateUnavailableCode,
        });
      }

      await execGit(['fetch', '--quiet'], {
        cwd: gitRoot,
        timeout: 15000,
      });

      const remoteHash = (
        await execGit(['rev-parse', '@{u}'], {
          cwd: gitRoot,
          encoding: 'utf-8',
        })
      ).stdout
        .trim()
        .substring(0, 7);

      const behind = parseInt(
        (
          await execGit(['rev-list', 'HEAD..@{u}', '--count'], {
            cwd: gitRoot,
            encoding: 'utf-8',
          })
        ).stdout.trim(),
        10,
      );
      const ahead = parseInt(
        (
          await execGit(['rev-list', '@{u}..HEAD', '--count'], {
            cwd: gitRoot,
            encoding: 'utf-8',
          })
        ).stdout.trim(),
        10,
      );

      return c.json({
        installKind: 'source-checkout',
        applyMethod: 'git-pull',
        currentHash,
        remoteHash,
        branch,
        behind,
        ahead,
        updateAvailable: behind > 0,
        keptHomeData: await keptHomeData,
        serverIdentity,
        provenanceIssue,
        technicalDetail: null,
        selfUpdateUnavailableReason,
        selfUpdateUnavailableCode,
      });
    } catch (error: unknown) {
      return c.json({
        updateAvailable: false,
        error: errorMessage(error),
        keptHomeData: await keptHomeData,
        serverIdentity,
        provenanceIssue,
        // The caught comparison diagnostic; the `error` message above stays
        // the SDK-thrown surface.
        technicalDetail: errorMessage(error),
        selfUpdateUnavailableReason,
        selfUpdateUnavailableCode,
      });
    }
  });

  /**
   * The detached watchdog, not an arbitrary status 200, is authoritative for
   * a git-pull restart. This record lets the browser correlate its update
   * request to that durable verification outcome after the old server exits.
   */
  app.get('/core-update/restart-status', (c) => {
    const provenance = provenanceOfThisServer();
    if (provenance.installKind !== 'source-checkout') {
      return c.json({ status: 'unavailable' });
    }

    const record = readSelfUpdateRestartRecord(
      restartStateFilePath(provenance.gitRoot),
    );
    const deadlineAt = record
      ? restartVerificationDeadlineAt(record.startedAt)
      : null;
    if (!record || !deadlineAt) {
      // Missing or malformed durable state must never read as a verified
      // restart. Deliberately avoid exposing local checkout paths or details.
      return c.json({ status: 'unavailable' });
    }

    return c.json({
      status: record.status,
      expectedHash: record.hash,
      expectedInstanceId: record.instanceId,
      deadlineAt,
      ...(record.resolvedAt ? { resolvedAt: record.resolvedAt } : {}),
    });
  });

  /**
   * A launcher-run archive's update progress (#2675 D3), read from the
   * install's runtime files only: cheap enough to poll through the restart
   * an update causes, and answered the same way by the old version (after a
   * rollback) and the new one (after a commit).
   */
  app.get('/core-update/service-update', (c) => {
    const provenance = provenanceOfThisServer();
    if (
      provenance.installKind !== 'archive' ||
      !provenance.installRoot ||
      archiveApplyMethod(provenance, options.env) !== 'service-update'
    ) {
      return c.json({ state: 'unavailable' });
    }
    // `staged` only for a client that says it knows it (#3851): an older
    // client's parser would read it as unreadable progress.
    return c.json(
      readServiceUpdateProgress(provenance.installRoot, {
        includeStaged: c.req.query('staged') === '1',
      }),
    );
  });

  /**
   * The server's own update state (#3851): what the coordinator checked,
   * staged and intends. The same body is pushed as `server-update:changed`.
   */
  app.get('/core-update/state', async (c) => {
    if (!deps.serverUpdate)
      return c.json({
        supported: false,
        currentVersion: null,
        availability: null,
        progress: { state: 'unavailable' },
        downloadPolicy: 'after-24h',
        autoDownloadAt: null,
        autoDownloadPausedReason: null,
        applyWhenIdle: null,
      });
    return c.json(await deps.serverUpdate.state());
  });

  /**
   * The agent turns a restart would interrupt right now (#3851), for a
   * confirmation to name. Only sessions the caller may read are listed.
   */
  app.get('/core-update/running-turns', async (c) => {
    if (!deps.listRunningTurnsFor) return c.json({ turns: [], hiddenCount: 0 });
    try {
      return c.json(await deps.listRunningTurnsFor(c));
    } catch (error) {
      logger.warn('Core update: could not list running turns', {
        error: errorMessage(error),
      });
      return c.json(
        { success: false, error: 'Could not list the running turns.' },
        500,
      );
    }
  });

  /** Apply the staged version once no agent turn runs (#3851). */
  app.put('/core-update/apply-when-idle', async (c) => {
    const managed = managedRefusal(provenanceOfThisServer());
    if (managed)
      return c.json(
        { success: false, error: `${managed.sentence}.`, code: managed.code },
        403,
      );
    if (!deps.serverUpdate)
      return c.json(
        { success: false, error: 'This server cannot update itself.' },
        409,
      );
    const body = (await c.req.json().catch(() => null)) as {
      version?: unknown;
    } | null;
    const version = body?.version;
    if (typeof version !== 'string' || !EXACT_VERSION.test(version))
      return c.json(
        { success: false, error: 'version must be an exact Station version' },
        400,
      );
    const result = await deps.serverUpdate.setApplyWhenIdle(version);
    if (!result.ok)
      return c.json({ success: false, error: result.error }, result.status);
    logger.info('Core update: apply when idle requested', { version });
    return c.json({ success: true, state: result.state });
  });

  app.delete('/core-update/apply-when-idle', async (c) => {
    if (!deps.serverUpdate)
      return c.json(
        { success: false, error: 'This server cannot update itself.' },
        409,
      );
    const result = await deps.serverUpdate.cancelApplyWhenIdle();
    if (!result.ok)
      return c.json({ success: false, error: result.error }, result.status);
    return c.json({ success: true, state: result.state });
  });

  app.post('/core-update', async (c) => {
    // Applying an update is git-pull + rebuild, which only a source checkout
    // can do — except a desktop bundle whose verified source checkout is on
    // this machine, which self-updates by running that checkout's installer
    // (archive#1624). Everything else refuses cleanly instead of letting
    // resolveGitInfo throw "Not a git repository" into a 500.
    const provenance = provenanceOfThisServer();
    const managed = managedRefusal(provenance);
    if (managed)
      return c.json(
        { success: false, error: `${managed.sentence}.`, code: managed.code },
        403,
      );
    if (provenance.installKind === 'desktop-bundle') {
      const eligibility = await resolveSelfUpdateEligibility(provenance);
      if (!eligibility.eligible) {
        return c.json(
          {
            success: false,
            error: `This Station is a ${provenance.channel} desktop bundle; update it by reinstalling from the ${provenance.channel} channel (self-update unavailable: ${eligibility.reason}).`,
          },
          409,
        );
      }
      return applyDesktopSelfUpdate(c, eligibility);
    }
    if (provenance.installKind === 'archive') {
      // #3851: `{ action: 'stage' }` downloads only; `{ action: 'apply',
      // version }` restarts into a staged version. No body (every client
      // before #3851) is the one-click update that does both.
      const body = (await c.req.json().catch(() => null)) as {
        action?: unknown;
        version?: unknown;
      } | null;
      const action = body?.action ?? 'update';
      if (action !== 'stage' && action !== 'apply' && action !== 'update')
        return c.json(
          {
            success: false,
            error: 'action must be "stage", "apply" or "update"',
          },
          400,
        );
      const version = body?.version;
      if (
        version !== undefined &&
        (typeof version !== 'string' || !EXACT_VERSION.test(version))
      )
        return c.json(
          { success: false, error: 'version must be an exact Station version' },
          400,
        );
      if (action === 'apply' && version === undefined)
        return c.json(
          {
            success: false,
            error: 'an apply names the downloaded version it restarts into',
          },
          400,
        );
      // The coordinator follows and pushes progress for what it requests;
      // without one (tests, the capabilities probe) the request is the same.
      const result =
        deps.serverUpdate && action === 'stage'
          ? await deps.serverUpdate.stage()
          : deps.serverUpdate && action === 'apply'
            ? await deps.serverUpdate.apply(version as string)
            : action === 'apply'
              ? await applyStagedServerUpdate(
                  provenance,
                  options,
                  version as string,
                )
              : await applyArchiveUpdate(provenance, options, {
                  intent: action,
                });
      if (!result.ok) {
        return c.json(
          {
            success: false,
            error: result.error,
            ...(result.code ? { code: result.code } : {}),
          },
          result.status,
        );
      }
      const requestId = result.requestId;
      if (!requestId)
        return c.json(
          { success: false, error: 'The update request was not recorded.' },
          500,
        );
      systemOps.add(1, { op: 'apply_service_update' });
      logger.info('Service update requested', {
        requestId,
        intent: action,
        version: provenance.version,
      });
      return c.json(
        {
          success: true,
          serviceUpdate: { requestId, intent: action },
          message:
            action === 'stage'
              ? 'Download requested. The Station service downloads and verifies the release; the server keeps running until you restart it into the update.'
              : action === 'apply'
                ? 'Restart requested. The Station service trials the downloaded release and keeps the current version if the trial fails.'
                : 'Update requested. The Station service downloads and verifies the release, then trials it and keeps the current version if the trial fails.',
        },
        202,
      );
    }
    if (provenance.installKind !== 'source-checkout') {
      return c.json(
        {
          success: false,
          error:
            'This install carries no update provenance, so it cannot update itself.',
        },
        409,
      );
    }
    // Before any git or build work (#2674): under a supervisor the restart
    // below would exit into a respawn racing this very rebuild.
    const supervision = coreUpdateSupervision();
    if (supervision !== null) {
      return c.json(
        {
          success: false,
          error: SUPERVISION_REMEDY[supervision].refusal,
          selfUpdateUnavailableCode: supervision,
        },
        409,
      );
    }

    const supervised = isSupervisedEnvironment();
    if (supervised && supervisedUpdateInFlight) {
      return c.json(
        {
          success: false,
          error:
            'An update is already restarting this server into a new build. Read the restart status for its outcome.',
          restarting: true,
        },
        409,
      );
    }
    if (supervised) supervisedUpdateInFlight = true;
    let handedOff = false;
    try {
      systemOps.add(1, { op: 'apply_update' });
      const { gitRoot } = provenance;
      const currentInstanceId =
        process.env.STATION_INSTANCE_ID || DEFAULT_INSTANCE_ID;
      const conflictError = getSelfUpdateConflictError(
        gitRoot,
        currentInstanceId,
      );

      if (conflictError) {
        return c.json({ success: false, error: conflictError }, 409);
      }

      await execGit(['pull', '--ff-only'], {
        cwd: gitRoot,
        timeout: 30000,
      });
      // #2673: the pulled tree may have moved dependencies, so install them
      // through the repository's owned lifecycle exactly as `station upgrade`
      // does — and refuse, as it does, when the pulled tree lacks it.
      const installerUnavailable = ownedDependencyInstallerUnavailable(
        gitRoot,
        errorMessage,
      );
      if (installerUnavailable !== null) {
        return c.json(
          {
            success: false,
            error: `Core update cannot install dependencies: ${installerUnavailable}. The pull already landed; nothing was rebuilt and this server keeps running its current build. A raw "npm install" is not a substitute — this workspace installs through a pinned pnpm with reviewed lifecycle hooks.`,
          },
          500,
        );
      }
      const installAndBuildFailure = await runInstallAndBuild(
        gitRoot,
        supervised ? currentInstanceId : DEFAULT_INSTANCE_ID,
      );
      if (installAndBuildFailure !== null) {
        return c.json({ success: false, error: installAndBuildFailure }, 500);
      }

      const newHashFull = (
        await execGit(['rev-parse', 'HEAD'], {
          cwd: gitRoot,
          encoding: 'utf-8',
        })
      ).stdout.trim();
      const newHash = newHashFull.substring(0, 7);

      deps.eventBus?.emit(SERVER_EVENTS.CORE_UPDATED, { hash: newHash });

      const port = process.env.PORT || String(DEFAULT_SERVER_PORT);
      const startedAt = new Date().toISOString();
      const deadlineAt = restartVerificationDeadlineAt(startedAt);
      if (!deadlineAt) {
        throw new Error('Core restart verification deadline is unavailable');
      }
      const restartStatePath = restartStateFilePath(gitRoot);

      // Written BEFORE anything is scheduled, so a crash before the watchdog
      // even spawns still leaves a durable, non-silent `pending` trail
      // (self-update-boot-report.ts ages an unresolved `pending` into a
      // boot-time warning rather than reading it as fine). Only the watchdog
      // moves this to `verified`/`failed`, or, under the process supervisor,
      // the generation the handoff leaves serving (self-update-handoff.ts).
      const restartStateWrite = restartStateWriter(restartStatePath, {
        instanceId: currentInstanceId,
        hash: newHash,
        pid: 0,
        port: Number(port),
        startedAt,
        status: 'pending',
      });
      if (restartStateWrite.durability === 'uncertain') {
        emitRestartDiagnostic(
          logger,
          'warn',
          'Core restart: pending restart state committed with uncertain directory durability',
          {
            hash: newHash,
          },
        );
      }

      if (supervised) {
        const restart = await restartUnderSupervisor(c, {
          restartStatePath,
          pending: {
            instanceId: currentInstanceId,
            hash: newHash,
            port: Number(port),
            startedAt,
          },
          deadlineAt,
          restartStateWriter,
          logger,
        });
        handedOff = restart.handedOff;
        return restart.response;
      }

      setTimeout(() => {
        performGitPullRestart({
          gitRoot,
          port,
          newHash,
          newHashFull,
          instanceId: currentInstanceId,
          restartStatePath,
          startedAt,
          moduleDir: dirname(fileURLToPath(import.meta.url)),
          logger,
          spawnFn: spawn,
          exitFn: (code) => process.exit(code),
        });
      }, 500);

      // `success: true` here means the build succeeded and the restart was
      // genuinely initiated — both already true at this point. It does NOT
      // mean the update succeeded: whether the new server ever answers a
      // request is unknown until the detached watchdog above verifies it,
      // well after this response has been sent (archive#1903). The message
      // says what happened, not what will happen.
      return c.json({
        success: true,
        hash: newHash,
        message: `Build succeeded (${newHash}). Restarting the server and verifying it comes up healthy…`,
        restarting: true,
        restart: {
          expectedHash: newHash,
          expectedInstanceId: currentInstanceId,
          deadlineAt,
        },
      });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    } finally {
      // Draining into the new build: stay in flight until this process exits.
      if (!handedOff) supervisedUpdateInFlight = false;
    }
  });

  app.post('/build-updated', (c) => {
    deps.eventBus?.emit(SERVER_EVENTS.BUILD_UPDATED, {
      timestamp: new Date().toISOString(),
    });
    return c.json({ notified: true });
  });

  return app;
}
