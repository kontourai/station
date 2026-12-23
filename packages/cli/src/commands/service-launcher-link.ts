import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, delimiter, dirname, join } from 'node:path';
import {
  compareStationReleaseVersions,
  installerInheritedEnv,
  packagedInstallerCommand,
} from '@kontourai/station-shared/prebuilt-archive';
import {
  isServiceStagePhase,
  parseServiceUpdateRequest,
  readServiceLauncherContext,
  type ServiceLauncherContext,
  type ServiceStageProgress,
  type ServiceUpdateRequest,
  type ServiceUpdateRequestResult,
  serviceUpdatePaths,
  serviceVersionIsStaged,
  writeJsonAtomically,
  writeServiceStageProgress,
} from '@kontourai/station-shared/service-launcher-protocol';
import {
  installedManagedUpdates,
  launcherUpdateRing,
  managedInstallerEnv,
  managedRingRefusal,
} from './managed-update-installer.js';
import type { ServiceFs } from './service.js';

/**
 * The versioned child's half of the fixed launcher's protocol (#2675 slice
 * D; the launcher is packaging/portable-server/bin/station-launcher.mjs).
 *
 * `service run` under the launcher learns so from STATION_SERVICE_LAUNCHER
 * and talks to it over the IPC channel the launcher opened:
 *
 *   active child: picks up `runtime/update-request.json` (written by the
 *     server, which is a detached grandchild and has no channel of its own),
 *     stages the requested version with its OWN install.sh (download and
 *     verification stay out of the frozen launcher), and asks the launcher
 *     for a trial. When the launcher accepts, it re-points the service's
 *     liveness entry at the launcher before it is stopped.
 *   trial child: reports `prepared` once its server has proven its identity.
 *
 * A request's mode (#3851) decides how far the active child takes it: a
 * `stage` request ends `staged` once its installer sealed the version, and
 * the launcher is never asked; an `apply` request goes straight to the
 * launcher with a version that must already be staged, and nothing is
 * downloaded; a request without a mode does both, as before.
 *
 * Requests the launcher never sees (nothing newer, staging failed, rejected)
 * are answered in `runtime/update-request-result.json`; the launcher records
 * everything after acceptance in `runtime/service-state.json`. The file and
 * environment formats both sides share live in
 * `@kontourai/station-shared/service-launcher-protocol`, which the server,
 * the request's writer, reads too.
 */
export {
  readServiceLauncherContext,
  SERVICE_LAUNCHER_ENV,
  type ServiceLauncherContext,
  serviceUpdatePaths,
  writeServiceUpdateRequest,
} from '@kontourai/station-shared/service-launcher-protocol';

/**
 * install.sh's test-only verifier override, which install.sh itself honors
 * only beside STATION_INSTALL_ALLOW_INSECURE_TEST_URLS=1; carried through
 * only in that combination, which no production service sets.
 */
const INSTALL_TEST_OVERRIDES = new Set([
  'STATION_INSTALL_MANIFEST_PUBLIC_KEY_URL',
  'STATION_INSTALL_ALLOW_INSECURE_TEST_URLS',
]);

/**
 * The service's environment without the installer's switches (#2675 D
 * review F8): a unit can carry STATION_INSTALL_* from the shell that
 * installed it (NO_START, ALLOW_ROLLBACK, ASSET_URL, ports...), and each one
 * changes what an install does. Staging sets the few it needs itself. Nor
 * the service CLI's own bootstrap launch facts, which are not install ports.
 */
function stagingInheritedEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const testMode = env.STATION_INSTALL_ALLOW_INSECURE_TEST_URLS === '1';
  return Object.fromEntries(
    Object.entries(installerInheritedEnv(env)).filter(
      ([key]) =>
        !key.startsWith('STATION_INSTALL_') ||
        (testMode && INSTALL_TEST_OVERRIDES.has(key)),
    ),
  );
}

/** What staging reports while it runs (#3851); see `ServiceStageProgress`. */
export type StageProgressReport = Omit<
  ServiceStageProgress,
  'requestId' | 'at'
>;

/** How often a download's size on disk is sampled. */
const DOWNLOAD_SAMPLE_MS = 500;

/**
 * Reads install.sh's stage-only progress lines (#3851) from its stdout as
 * they arrive: `STATION_STAGE_PHASE=<phase>`, and before a download its
 * signed size and the file curl writes (`STATION_STAGE_DOWNLOAD_SIZE=`,
 * `STATION_STAGE_DOWNLOAD_FILE=`). While downloading, the file's size on disk
 * is the downloaded byte count: measured, not estimated. An installer that
 * reports nothing (install.ps1 today) reports nothing here either.
 */
function createStageProgressReader(
  onProgress: ((report: StageProgressReport) => void) | undefined,
) {
  let pending = '';
  let downloadSize: number | undefined;
  let downloadFile: string | undefined;
  let sampler: ReturnType<typeof setInterval> | undefined;
  let lastBytes = -1;
  const stopSampling = () => {
    if (sampler !== undefined) clearInterval(sampler);
    sampler = undefined;
  };
  const sample = () => {
    if (!downloadFile || downloadSize === undefined) return;
    let bytes = 0;
    try {
      bytes = statSync(downloadFile).size;
    } catch {
      // curl has not created it yet.
    }
    if (bytes === lastBytes) return;
    lastBytes = bytes;
    onProgress?.({
      phase: 'downloading',
      downloadedBytes: bytes,
      totalBytes: downloadSize,
    });
  };
  const line = (text: string) => {
    const match =
      /^STATION_STAGE_(PHASE|DOWNLOAD_SIZE|DOWNLOAD_FILE)=(.*)$/.exec(text);
    if (!match) return;
    const [, key, value] = match;
    if (key === 'DOWNLOAD_SIZE') {
      const size = Number(value);
      downloadSize = Number.isSafeInteger(size) && size > 0 ? size : undefined;
      return;
    }
    if (key === 'DOWNLOAD_FILE') {
      downloadFile = value || undefined;
      return;
    }
    if (!isServiceStagePhase(value)) return;
    // The download ended: its final size is read once more before the next
    // step, so a download faster than one sample still reports its bytes.
    if (sampler !== undefined) sample();
    stopSampling();
    if (value === 'downloading' && downloadFile && downloadSize !== undefined) {
      lastBytes = -1;
      sample();
      sampler = setInterval(sample, DOWNLOAD_SAMPLE_MS);
      sampler.unref?.();
      return;
    }
    onProgress?.({ phase: value });
  };
  return {
    write(chunk: string) {
      pending += chunk;
      let newline = pending.indexOf('\n');
      while (newline !== -1) {
        line(pending.slice(0, newline).replace(/\r$/, ''));
        pending = pending.slice(newline + 1);
        newline = pending.indexOf('\n');
      }
    },
    close: stopSampling,
  };
}

/**
 * Stages a version with this version's own installer in stage-only mode
 * (install.sh, or install.ps1 on Windows, #2675 W3; the choice is
 * `packagedInstallerCommand`'s, the one `station upgrade` makes): the
 * installer downloads, verifies, extracts, self-checks and seals it into
 * `versions/<v>` exactly as an install would, and changes nothing else.
 * Resolves the version it staged (the running one when nothing is newer).
 */
export function stageServiceUpdate(input: {
  installRoot: string;
  version: string;
  targetVersion?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  onProgress?: (report: StageProgressReport) => void;
}): Promise<string> {
  const versionDir = join(input.installRoot, 'versions', input.version);
  const env = input.env ?? process.env;
  const installer = packagedInstallerCommand(
    versionDir,
    input.platform ?? process.platform,
    env,
  );
  let state: {
    channel?: unknown;
    releaseChannel?: unknown;
    stationRoot?: unknown;
    stationHome?: unknown;
    manifestUrl?: unknown;
  };
  try {
    state = JSON.parse(
      readFileSync(
        join(input.installRoot, '.station-release-state.json'),
        'utf8',
      ),
    );
  } catch (error) {
    return Promise.reject(
      new Error(`cannot read the install state: ${(error as Error).message}`),
    );
  }
  // #4522: the launcher stages for a server it does not run inside, so it
  // reads the machine's policy itself. An unusable policy, `off`, a
  // disallowed nightly ring or a mirror the installer cannot follow refuses
  // the stage before anything is downloaded.
  let managedEnv: Record<string, string>;
  try {
    managedEnv = managedInstallerEnv({
      updates: installedManagedUpdates(env),
      ring: launcherUpdateRing({
        releaseChannel: state.releaseChannel,
        runtimeChannel: state.channel,
        installedVersion: input.version,
        targetVersion: input.targetVersion,
      }),
      platform: input.platform ?? process.platform,
      requestedManifestUrl: env.STATION_INSTALL_PUBLIC_MANIFEST_URL,
    });
  } catch (error) {
    return Promise.reject(error);
  }
  const manifestUrl =
    managedEnv.STATION_INSTALL_PUBLIC_MANIFEST_URL ||
    env.STATION_INSTALL_PUBLIC_MANIFEST_URL ||
    (typeof state.manifestUrl === 'string' ? state.manifestUrl : undefined);
  const childEnv: NodeJS.ProcessEnv = {
    ...stagingInheritedEnv(env),
    STATION_INSTALL_STAGE_ONLY: '1',
    STATION_INSTALL_ROOT: input.installRoot,
  };
  // install.sh verifies with the Node.js this version bundles, found on
  // PATH. install.ps1 finds the installed Station's Node.js itself, and
  // only in an install root it has verified.
  if ((input.platform ?? process.platform) !== 'win32')
    childEnv.PATH = `${join(versionDir, 'runtime', 'bin')}${delimiter}${env.PATH ?? ''}`;
  for (const [key, value] of [
    ['STATION_CHANNEL', state.channel],
    ['STATION_ROOT', state.stationRoot],
    ['STATION_HOME', state.stationHome],
  ] as const) {
    if (typeof value === 'string') childEnv[key] = value;
  }
  if (manifestUrl) childEnv.STATION_INSTALL_PUBLIC_MANIFEST_URL = manifestUrl;
  Object.assign(childEnv, managedEnv);
  if (input.targetVersion) childEnv.STATION_VERSION = `v${input.targetVersion}`;
  else delete childEnv.STATION_VERSION;
  return new Promise((resolvePromise, reject) => {
    const child = spawn(installer.command, installer.args, {
      cwd: versionDir,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const progress = createStageProgressReader(input.onProgress);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      progress.write(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-4096);
    });
    child.on('error', (error) => {
      progress.close();
      reject(error);
    });
    child.on('close', (code) => {
      progress.close();
      const staged = /^STATION_STAGED_VERSION=(\S+)$/m.exec(stdout)?.[1];
      if (code === 0 && staged) resolvePromise(staged);
      else
        reject(
          new Error(
            stderr.trim().split('\n').at(-1) ||
              `${basename(installer.file)} exited ${code ?? 'abnormally'}`,
          ),
        );
    });
  });
}

/** Installed versions are sealed read-only; a removal needs write bits back. */
function makeWritable(dir: string): void {
  chmodSync(dir, 0o700);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.isSymbolicLink())
      makeWritable(join(dir, entry.name));
  }
}

/**
 * Removes staged versions a newer stage superseded (#3851 review F7): every
 * version directory NEWER than the running one except `keep`. The running
 * version, and every older one (the launcher's rollback target among them),
 * are never touched, nor are installer stages (dot entries). Best effort.
 */
function pruneSupersededStagedVersions(
  installRoot: string,
  running: string,
  keep: string,
  log: (message: string) => void = () => undefined,
): void {
  const versions = join(installRoot, 'versions');
  let names: string[];
  try {
    names = readdirSync(versions);
  } catch {
    return;
  }
  for (const name of names) {
    if (name.startsWith('.') || name === keep || name === running) continue;
    if (compareStationReleaseVersions(name, running) !== 1) continue;
    const dir = join(versions, name);
    try {
      if (!lstatSync(dir).isDirectory()) continue;
      makeWritable(dir);
      rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      log(
        `Station could not remove the superseded ${dir}: ${(error as Error).message}`,
      );
    }
  }
}

/**
 * A claimed request (`update-request.processing.json`) that no child is
 * working on (#2675 D review F5): the child that claimed it was killed
 * before the launcher accepted it, and the file blocked every later request.
 * A new child runs this before anything else, when no other child of its
 * launcher exists. A request the launcher accepted is recorded in its state
 * and needs nothing more; any other is answered as failed, so whoever asked
 * (install.sh waits for the answer) is told to ask again.
 */
function settleOrphanedClaim(
  paths: ReturnType<typeof serviceUpdatePaths>,
  log: (message: string) => void,
): void {
  let text: string;
  try {
    text = readFileSync(paths.processing, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    text = '';
  }
  const request = parseServiceUpdateRequest(text);
  let accepted: unknown;
  try {
    accepted = (
      JSON.parse(readFileSync(paths.state, 'utf8')) as {
        update?: { requestId?: unknown };
      }
    ).update?.requestId;
  } catch {
    accepted = undefined;
  }
  try {
    if (request && accepted !== request.id)
      writeJsonAtomically(paths.result, {
        requestId: request.id,
        status: 'failed',
        reason:
          'The Station service restarted before it finished this update request; request the update again.',
        at: new Date().toISOString(),
      } satisfies ServiceUpdateRequestResult);
  } catch (error) {
    log(
      `Station could not record the interrupted update request: ${(error as Error).message}`,
    );
  }
  rmSync(paths.stageProgress, { force: true });
  rmSync(paths.processing, { force: true });
}

type LauncherMessage =
  | { type: 'update-accepted'; updateId: string; launcherPid: number }
  | { type: 'update-rejected'; reason: string; requestId?: string }
  | { type: 'committed'; updateId: string };

export interface ServiceLauncherLinkDependencies {
  context: ServiceLauncherContext;
  send: (message: unknown) => void;
  onMessage: (listener: (message: unknown) => void) => void;
  /** Called when the launcher's channel closes: the launcher is gone. */
  onDisconnect: (listener: () => void) => void;
  /** Re-points this service's liveness entry at the launcher (correction 8). */
  handOffLiveness: (launcherPid: number) => void;
  stage?: typeof stageServiceUpdate;
  log?: (message: string) => void;
  /** Where the managed policy is read from; `process.env` by default. */
  env?: NodeJS.ProcessEnv;
}

export interface ServiceLauncherLink {
  readonly context: ServiceLauncherContext;
  /** The server proved its identity. */
  onReady(): void;
  /** One supervisor check: picks up a queued update request. */
  tick(): void;
}

/**
 * Why the managed policy refuses an update or apply request to
 * `targetVersion` (#4522), or null. An unusable policy refuses, as it does
 * server startup. The install state is read leniently: a missing ring is
 * not a pass under `allowNightly: false` (`managedRingRefusal`).
 */
function launcherRequestRefusal(
  context: ServiceLauncherContext,
  targetVersion: string | undefined,
  env: NodeJS.ProcessEnv,
): string | null {
  let state: { channel?: unknown; releaseChannel?: unknown } = {};
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(
        join(context.installRoot, '.station-release-state.json'),
        'utf8',
      ),
    );
    if (parsed && typeof parsed === 'object') state = parsed;
  } catch {
    // No readable state: the ring is unknown.
  }
  try {
    return managedRingRefusal(
      installedManagedUpdates(env),
      launcherUpdateRing({
        releaseChannel: state.releaseChannel,
        runtimeChannel: state.channel,
        installedVersion: context.version,
        targetVersion,
      }),
    );
  } catch (error) {
    // ManagedPolicyInvalidError: an installed policy Station cannot use.
    return (error as Error).message;
  }
}

export function createServiceLauncherLink(
  dependencies: ServiceLauncherLinkDependencies,
  onLauncherGone: () => void,
): ServiceLauncherLink {
  const { context, send } = dependencies;
  const log = dependencies.log ?? ((message) => console.error(message));
  const stage = dependencies.stage ?? stageServiceUpdate;
  const paths = serviceUpdatePaths(context.installRoot);
  let role = context.role;
  let busy = false;
  let pendingRequestId: string | undefined;

  settleOrphanedClaim(paths, log);

  const finishRequest = (result: ServiceUpdateRequestResult): void => {
    try {
      writeJsonAtomically(paths.result, result);
    } catch (error) {
      log(
        `Station could not record the update request result: ${(error as Error).message}`,
      );
    }
    rmSync(paths.processing, { force: true });
    busy = false;
    pendingRequestId = undefined;
  };

  dependencies.onMessage((raw) => {
    const message = raw as LauncherMessage | null;
    if (!message || typeof message !== 'object') return;
    if (message.type === 'update-accepted') {
      try {
        dependencies.handOffLiveness(message.launcherPid);
      } catch (error) {
        log(
          `Station could not hand its liveness to the launcher: ${(error as Error).message}`,
        );
      }
      // The launcher owns the request from here; its state records the rest.
      rmSync(paths.processing, { force: true });
      send({ type: 'handoff-ready', updateId: message.updateId });
      return;
    }
    if (message.type === 'update-rejected') {
      if (pendingRequestId)
        finishRequest({
          requestId: pendingRequestId,
          status: 'rejected',
          reason: message.reason,
          at: new Date().toISOString(),
        });
      return;
    }
    if (message.type === 'committed') role = 'active';
  });
  dependencies.onDisconnect(() => {
    log('Station service launcher went away; stopping');
    onLauncherGone();
  });

  return {
    context,
    onReady() {
      if (role === 'trial' && context.updateId)
        send({ type: 'prepared', updateId: context.updateId });
    },
    tick() {
      if (role !== 'active' || busy || !existsSync(paths.request)) return;
      busy = true;
      let request: ServiceUpdateRequest | null = null;
      try {
        // Claimed by rename, so one child stages it once.
        renameSync(paths.request, paths.processing);
        request = parseServiceUpdateRequest(
          readFileSync(paths.processing, 'utf8'),
        );
      } catch (error) {
        log(
          `Station could not claim the update request: ${(error as Error).message}`,
        );
      }
      if (!request) {
        rmSync(paths.processing, { force: true });
        busy = false;
        return;
      }
      const requestId = request.id;
      const mode = request.mode;
      pendingRequestId = requestId;
      // #4522: every request, before anything else. A version staged before
      // the policy turned updates off (or made its ring unavailable) is
      // refused here; staging checks the policy again for a download.
      const managedRefusal = launcherRequestRefusal(
        context,
        request.targetVersion,
        dependencies.env ?? process.env,
      );
      if (managedRefusal) {
        finishRequest({
          requestId,
          status: 'failed',
          reason: managedRefusal,
          at: new Date().toISOString(),
        });
        return;
      }
      const alreadyStaged =
        !!request.targetVersion &&
        serviceVersionIsStaged(context.installRoot, request.targetVersion);
      if (mode === 'apply' && !alreadyStaged) {
        // An apply never downloads: it applies what a stage request (or
        // `station upgrade`) already verified, or nothing.
        finishRequest({
          requestId,
          status: 'failed',
          reason: `Station ${request.targetVersion} is not downloaded and verified on this host; download it again, then restart.`,
          at: new Date().toISOString(),
        });
        return;
      }
      const reportProgress = (report: StageProgressReport) => {
        try {
          writeServiceStageProgress(context.installRoot, {
            requestId,
            ...report,
            at: new Date().toISOString(),
          });
        } catch (error) {
          log(
            `Station could not record staging progress: ${(error as Error).message}`,
          );
        }
      };
      // A version install.sh already staged (a `station upgrade` handing the
      // switch to this service, or an earlier stage request) needs no second
      // download.
      const staging =
        alreadyStaged && request.targetVersion
          ? Promise.resolve(request.targetVersion)
          : stage({
              ...(dependencies.env ? { env: dependencies.env } : {}),
              installRoot: context.installRoot,
              version: context.version,
              targetVersion: request.targetVersion,
              onProgress: reportProgress,
            });
      staging.then(
        (staged) => {
          rmSync(paths.stageProgress, { force: true });
          if (staged === context.version) {
            finishRequest({
              requestId,
              status: 'up-to-date',
              version: staged,
              at: new Date().toISOString(),
            });
            return;
          }
          if (mode === 'stage') {
            // Downloaded and verified; the running version keeps running
            // until someone applies it. An older stage it supersedes goes.
            pruneSupersededStagedVersions(
              context.installRoot,
              context.version,
              staged,
              log,
            );
            finishRequest({
              requestId,
              status: 'staged',
              version: staged,
              at: new Date().toISOString(),
            });
            return;
          }
          send({ type: 'request-update', targetVersion: staged, requestId });
        },
        (error: Error) => {
          rmSync(paths.stageProgress, { force: true });
          finishRequest({
            requestId,
            status: 'failed',
            reason: error.message,
            at: new Date().toISOString(),
          });
        },
      );
    },
  };
}

/** The link for this process, when a launcher started it with a channel. */
export function processServiceLauncherLink(
  handOffLiveness: (launcherPid: number) => void,
  onLauncherGone: () => void,
): ServiceLauncherLink | null {
  const context = readServiceLauncherContext();
  if (!context || typeof process.send !== 'function') return null;
  return createServiceLauncherLink(
    {
      context,
      send: (message) => {
        try {
          process.send?.(message);
        } catch {
          // The launcher is gone; `disconnect` handles it.
        }
      },
      onMessage: (listener) => process.on('message', listener),
      onDisconnect: (listener) => process.once('disconnect', listener),
      handOffLiveness,
    },
    onLauncherGone,
  );
}

/**
 * Places the fixed launcher an installer-owned archive's unit runs (#2675 D),
 * copied from the version being installed. `service install` is the only
 * writer: an update never replaces it, which is what makes it fixed. On
 * Windows the version's node.exe is frozen beside it too (#2675 W3, decision
 * D4 option a; see `windowsServiceLauncherNode`), so the caller must have
 * stopped a service that runs them: Windows cannot replace a running
 * program's file.
 */
export function installServiceLauncher(
  fs: Pick<
    ServiceFs,
    'existsSync' | 'mkdirSync' | 'readFileSync' | 'renameSync' | 'writeFileSync'
  >,
  installRoot: string,
  versionRoot: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const source = join(versionRoot, 'bin', 'station-launcher.mjs');
  if (!fs.existsSync(source)) {
    throw new Error(
      `${versionRoot} has no service launcher (bin/station-launcher.mjs); install a newer Station before installing its service`,
    );
  }
  // This host's paths: the unit names the same files in its platform's
  // (serviceLauncherPath, windowsServiceLauncherNode).
  const target = join(installRoot, 'runtime', 'station-launcher.mjs');
  fs.mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  if (platform === 'win32')
    placeFrozenFile(
      fs,
      join(versionRoot, 'runtime', 'node.exe'),
      join(installRoot, 'runtime', 'node.exe'),
      0o755,
    );
  placeFrozenFile(fs, source, target, 0o644);
  return target;
}

/** Copies `source` to `target` unless it already holds the same bytes. */
function placeFrozenFile(
  fs: Pick<
    ServiceFs,
    'existsSync' | 'readFileSync' | 'renameSync' | 'writeFileSync'
  >,
  source: string,
  target: string,
  mode: number,
): boolean {
  const bytes = fs.readFileSync(source);
  if (fs.existsSync(target) && fs.readFileSync(target).equals(bytes))
    return false;
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, bytes, { mode });
  fs.renameSync(temp, target);
  return true;
}

/** The run the launcher itself counts as a good one (`relaunchResetMs`). */
export const LAUNCHER_REFRESH_AFTER_MS = 10 * 60_000;

/**
 * Gives an existing install the launcher of the version it updated to. An
 * update never replaces the launcher, so a fix to it would otherwise reach
 * only services installed again. Called once this version has run well.
 *
 * Only after an update TO this version committed: never from a trial, and
 * never from an older version the service went back to, which would put an
 * older launcher back. A rename replaces the file, so the launcher that is
 * running is not disturbed and the next start uses the new one. Both speak
 * the one protocol this link was admitted under.
 */
export function refreshServiceLauncher(
  context: ServiceLauncherContext,
): boolean {
  const fs = { existsSync, readFileSync, renameSync, writeFileSync };
  const { state } = serviceUpdatePaths(context.installRoot);
  const record = JSON.parse(String(fs.readFileSync(state, 'utf8')));
  if (
    record?.protocol !== context.protocol ||
    record.activeVersion !== context.version ||
    record.update?.status !== 'committed' ||
    record.update.targetVersion !== context.version
  )
    return false;
  const source = join(
    context.installRoot,
    'versions',
    context.version,
    'bin',
    'station-launcher.mjs',
  );
  const target = join(context.installRoot, 'runtime', 'station-launcher.mjs');
  if (!fs.existsSync(source) || !fs.existsSync(target)) return false;
  return placeFrozenFile(fs, source, target, 0o644);
}
