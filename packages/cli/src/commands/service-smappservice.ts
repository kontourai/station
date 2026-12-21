import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type {
  CommandRunner,
  ServiceFs,
  ServiceInstallResult,
  ServiceLifecycleArgs,
  ServiceRegistration,
} from './service.js';
import {
  renderServiceCommand,
  type ServiceCodeLocation,
  serviceCodeLocationOf,
} from './service-command.js';

/**
 * The macOS 13+ OS backend the Station app owns (desktop host lifecycle L5,
 * #6021). `station service install` keeps the service policy: the
 * `claimHostOwner` claim, the manifest and rollback. Only the OS registration
 * moves into the app, because `SMAppService` registers an agent whose
 * property list lives inside the app bundle and must be called from it.
 *
 * The CLI hands the app two things:
 *
 * - a launch record, `<home>/service/<label>.desktop-launch.json` (0600), with
 *   the exact `service run` argv the launchd backend would have written into
 *   its property list. The in-bundle launcher reads it, checks it against the
 *   host the app verified, and execs it. Nothing here is a credential.
 * - one registration call to the app's own executable, which answers through
 *   `SMAppService.agent(plistName:)` and exits with a fixed code.
 *
 * CLI-only installs never take this path: it requires the explicit
 * `--os-backend=smappservice` flag and an app executable.
 */
export const SMAPPSERVICE_BACKEND = 'smappservice';

/** The argument the app's executable recognizes before Tauri starts. */
export const REGISTRATION_HELPER_FLAG = '--station-service-registration';

/** Exit codes of the app's registration call. Mirrored in `os_service.rs`. */
export const REGISTRATION_EXIT = {
  enabled: 0,
  failed: 1,
  requiresApproval: 2,
  notFound: 3,
  notRegistered: 4,
  unsupported: 5,
} as const;

export const LAUNCH_RECORD_VERSION = 1;

export interface DesktopOsBackend {
  osBackend: typeof SMAPPSERVICE_BACKEND;
  /** Absolute path of the Station app's own executable. */
  registrationHelper: string;
}

export interface DesktopLaunchRecord {
  version: typeof LAUNCH_RECORD_VERSION;
  label: string;
  instanceId: string;
  argv: string[];
  workingDirectory: string;
  environment: Record<string, string>;
  stdoutPath: string;
  stderrPath: string;
}

export type SmAppServiceState =
  | 'enabled'
  | 'requires-approval'
  | 'not-registered'
  | 'not-found'
  | 'unsupported';

const HELPER_PATTERN = /\.app\/Contents\/MacOS\/[^/]+$/;

/**
 * Parses the desktop backend flags out of a service action's arguments.
 * Returns the remaining arguments. A partial or malformed pair refuses: a
 * typo must never silently fall back to the CLI's own launchd backend.
 */
export function parseDesktopOsBackendFlags(
  args: string[],
  platform: NodeJS.Platform,
): { backend: DesktopOsBackend | undefined; rest: string[] } {
  let osBackend: string | undefined;
  let helper: string | undefined;
  const rest: string[] = [];
  for (const arg of args) {
    // A bare or space-separated spelling must never be ignored: the CLI would
    // then fall back to its own launchd backend behind the app's back.
    if (arg === '--os-backend' || arg === '--registration-helper')
      throw new Error(`${arg} needs a value in the form ${arg}=<value>.`);
    if (arg.startsWith('--os-backend=')) {
      if (osBackend !== undefined)
        throw new Error('--os-backend was given more than once.');
      osBackend = arg.slice('--os-backend='.length);
    } else if (arg.startsWith('--registration-helper=')) {
      if (helper !== undefined)
        throw new Error('--registration-helper was given more than once.');
      helper = arg.slice('--registration-helper='.length);
    } else {
      rest.push(arg);
    }
  }
  if (osBackend === undefined && helper === undefined)
    return { backend: undefined, rest };
  if (osBackend !== SMAPPSERVICE_BACKEND)
    throw new Error(
      `Unsupported --os-backend ${JSON.stringify(osBackend ?? '')}. The only app-owned backend is '${SMAPPSERVICE_BACKEND}'.`,
    );
  if (platform !== 'darwin')
    throw new Error(
      `--os-backend=${SMAPPSERVICE_BACKEND} is available only on macOS. Windows and Linux use the CLI's own backend.`,
    );
  if (
    helper === undefined ||
    !isAbsolute(helper) ||
    !HELPER_PATTERN.test(helper)
  )
    throw new Error(
      '--registration-helper must be the absolute path of the Station app executable (…/Station.app/Contents/MacOS/<name>).',
    );
  return {
    backend: { osBackend: SMAPPSERVICE_BACKEND, registrationHelper: helper },
    rest,
  };
}

/**
 * Reads only the backend hint of an existing manifest, before full
 * validation, so a later `status` or `uninstall` validates it against the
 * registration it was written with. Unreadable or absent: no hint.
 *
 * The recorded helper path is data. Nothing here or in the callers executes
 * it: a manifest lives in the Station home, which other processes of the
 * same user can write. See [`trustedRegistrationHelper`].
 */
export function readManifestOsBackend(
  fs: ServiceFs,
  manifestPath: string,
): DesktopOsBackend | undefined {
  try {
    if (!fs.existsSync(manifestPath)) return undefined;
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      osBackend?: unknown;
      registrationHelper?: unknown;
    };
    if (
      raw.osBackend === SMAPPSERVICE_BACKEND &&
      typeof raw.registrationHelper === 'string'
    )
      return {
        osBackend: SMAPPSERVICE_BACKEND,
        registrationHelper: raw.registrationHelper,
      };
  } catch {
    // Full manifest validation reports the problem.
  }
  return undefined;
}

/** True when a manifest's backend fields are absent or well formed. */
export function validManifestOsBackend(manifest: {
  osBackend?: unknown;
  platform?: unknown;
  registrationHelper?: unknown;
}): boolean {
  if (manifest.osBackend === undefined)
    return manifest.registrationHelper === undefined;
  return (
    manifest.osBackend === SMAPPSERVICE_BACKEND &&
    manifest.platform === 'darwin' &&
    typeof manifest.registrationHelper === 'string' &&
    isAbsolute(manifest.registrationHelper) &&
    HELPER_PATTERN.test(manifest.registrationHelper)
  );
}

export function smAppServiceLabel(instanceId: string): string {
  return `io.kontourai.station.${instanceId}`;
}

/**
 * The app-owned registration. Its unit path is the launch record: the
 * property list itself is inside the signed app bundle, not on disk here.
 */
export function smAppServiceRegistration(
  instanceId: string,
  lifecycle: Pick<ServiceLifecycleArgs, 'baseDir'>,
): ServiceRegistration {
  const label = smAppServiceLabel(instanceId);
  return {
    label,
    platform: 'darwin',
    unitPath: join(
      lifecycle.baseDir,
      'service',
      `${label}.desktop-launch.json`,
    ),
  };
}

/**
 * A leading `~` expanded against this user's home, as src-server's
 * `expandTilde` does (this backend is macOS-only, so `~\` never applies).
 */
function expandTilde(path: string): string {
  return path === '~' || path.startsWith('~/')
    ? join(homedir(), path.slice(1))
    : path;
}

export function renderDesktopLaunchRecord(
  input: ServiceCodeLocation & {
    instanceId: string;
    lifecycle: ServiceLifecycleArgs;
    servicePath: string;
  },
): DesktopLaunchRecord {
  const command = renderServiceCommand(
    input,
    input.instanceId,
    input.lifecycle,
  );
  const logDir = join(input.lifecycle.baseDir, 'logs');
  const environment: Record<string, string> = {
    PATH: input.servicePath,
    STATION_SERVICE_MANAGED: '1',
  };
  // Omitted for a self-rooted home, exactly as the launchd unit omits it.
  if (input.lifecycle.stationRoot)
    environment.STATION_ROOT = input.lifecycle.stationRoot;
  return {
    version: LAUNCH_RECORD_VERSION,
    label: smAppServiceLabel(input.instanceId),
    instanceId: input.instanceId,
    argv: command.argv,
    // From the realpath'd code root, so already absolute. Expanded and
    // resolved here anyway: the in-bundle launcher compares it exactly with
    // the host it verified, and a literal `~` or relative path never matches.
    workingDirectory: resolve(expandTilde(command.workingDirectory)),
    environment,
    stdoutPath: join(logDir, `${input.instanceId}-service.out.log`),
    stderrPath: join(logDir, `${input.instanceId}-service.err.log`),
  };
}

function remedyFor(
  state: SmAppServiceState | 'failed',
  detail?: string,
): string {
  switch (state) {
    case 'requires-approval':
      return 'macOS needs your approval before Station can run in the background. Open System Settings → General → Login Items, allow Station, then try again.';
    case 'not-found':
      return 'This copy of the Station app does not include its background agent. Reinstall the Station app from a trusted source.';
    case 'unsupported':
      return 'Background mode needs macOS 13 or later. Use the app while it is open, or run `station service install` from the command line for a background Station.';
    case 'not-registered':
      return 'macOS did not register Station’s background agent. Try again, or keep Station running only while the app is open.';
    default:
      return `Station could not register its background agent${detail ? ` (${detail})` : ''}. Try again, or keep Station running only while the app is open.`;
  }
}

function stateForExit(status: number | null): SmAppServiceState | 'failed' {
  switch (status) {
    case REGISTRATION_EXIT.enabled:
      return 'enabled';
    case REGISTRATION_EXIT.requiresApproval:
      return 'requires-approval';
    case REGISTRATION_EXIT.notFound:
      return 'not-found';
    case REGISTRATION_EXIT.notRegistered:
      return 'not-registered';
    case REGISTRATION_EXIT.unsupported:
      return 'unsupported';
    default:
      return 'failed';
  }
}

/**
 * Positive trust for the app executable a registration call runs. The path
 * must come from the caller's own flag (the app passes its own executable),
 * match what the manifest recorded when there is one, and be a regular,
 * canonical file that only its owner (this user or root) can change, inside
 * directories only their owners can change. Anything else refuses before a
 * process starts.
 */
export function trustedRegistrationHelper(
  fs: ServiceFs,
  requested: DesktopOsBackend | undefined,
  recorded: DesktopOsBackend | undefined,
): DesktopOsBackend {
  if (requested === undefined)
    throw new Error(
      'This Station service is registered by the Station app. Open the Station app to check or change it (Settings → Station lifetime). Nothing was run.',
    );
  if (
    recorded !== undefined &&
    recorded.registrationHelper !== requested.registrationHelper
  )
    throw new Error(
      'The Station app that registered this service has moved or been replaced. Open Station from its current location and choose the background option again. Nothing was run.',
    );
  const path = requested.registrationHelper;
  const uid = process.getuid?.();
  const ownedSafely = (target: string, directory: boolean): boolean => {
    let info: ReturnType<ServiceFs['lstatSync']>;
    try {
      info = fs.lstatSync(target);
    } catch {
      return false;
    }
    if (info.isSymbolicLink()) return false;
    if (directory ? !info.isDirectory() : !info.isFile()) return false;
    if (uid !== undefined && info.uid !== uid && info.uid !== 0) return false;
    // A sticky shared directory (such as /tmp) still lets others add
    // entries beside the app; refuse every group- or world-writable one.
    return (Number(info.mode) & 0o022) === 0;
  };
  let canonical: string;
  try {
    canonical = String(fs.realpathSync(path));
  } catch {
    canonical = '';
  }
  let trusted = canonical === path && ownedSafely(path, false);
  for (
    let directory = dirname(path);
    trusted && directory !== dirname(directory);
    directory = dirname(directory)
  )
    trusted = ownedSafely(directory, true);
  if (!trusted)
    throw new Error(
      'Station could not verify the Station app executable for this service. Reinstall the Station app in Applications and choose the background option again. Nothing was run.',
    );
  return requested;
}

function callHelper(
  run: CommandRunner,
  backend: DesktopOsBackend,
  operation: 'register' | 'unregister' | 'status',
  label: string,
): { state: SmAppServiceState | 'failed'; detail?: string } {
  const result = run(
    backend.registrationHelper,
    [REGISTRATION_HELPER_FLAG, operation, `--label=${label}`],
    // The app executable must not inherit an agent's or a shell's secrets.
    { env: { HOME: process.env.HOME ?? '', PATH: '/usr/bin:/bin' } },
  );
  if (result.error) return { state: 'failed', detail: result.error.message };
  return {
    state: stateForExit(result.status),
    detail: result.stderr?.trim() || undefined,
  };
}

/**
 * The agent's state. `trusted` is the caller's verified helper, or undefined
 * when none was given: the status then reports that the app owns the
 * service and runs no process.
 */
export function smAppServiceStatus(
  registration: ServiceRegistration,
  trusted: DesktopOsBackend | undefined,
  dependencies: { fs: ServiceFs; run: CommandRunner },
): Record<string, boolean | string | null> {
  if (!registration.label || trusted === undefined)
    return {
      active: null,
      present: dependencies.fs.existsSync(registration.unitPath),
      error:
        'This Station service is registered by the Station app. Open the Station app to check it (Settings → Station lifetime).',
    };
  const status = callHelper(
    dependencies.run,
    trusted,
    'status',
    registration.label,
  );
  if (status.state === 'failed')
    return {
      active: null,
      present: dependencies.fs.existsSync(registration.unitPath),
      error: remedyFor('failed', status.detail),
    };
  return {
    active: status.state === 'enabled',
    present: status.state !== 'not-registered' && status.state !== 'not-found',
    approval: status.state === 'requires-approval' ? 'required' : null,
    ...(status.state === 'enabled' || status.state === 'not-registered'
      ? {}
      : { error: remedyFor(status.state) }),
  };
}

interface InstallDependencies extends ServiceCodeLocation {
  backend: DesktopOsBackend;
  fs: ServiceFs;
  lifecycle: ServiceLifecycleArgs;
  run: CommandRunner;
  servicePath: string;
  stopOwnedInstance?: () => void;
}

function writeRecord(fs: ServiceFs, path: string, content: string): void {
  const dir = dirname(path);
  fs.mkdirSync(dir, { mode: 0o700, recursive: true });
  fs.chmodSync(dir, 0o700);
  const temp = join(
    dir,
    `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    fs.writeFileSync(temp, content, { mode: 0o600, flag: 'wx' });
    fs.chmodSync(temp, 0o600);
    fs.renameSync(temp, path);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * The backend step after the claim. Writes the launch record, then asks the
 * app to register its agent. Any failure restores the prior record and
 * registration before the caller restores the registry entry.
 */
export function installSmAppService(
  instanceId: string,
  dependencies: InstallDependencies,
): ServiceInstallResult {
  const { backend, fs, lifecycle, run, servicePath } = dependencies;
  const location = serviceCodeLocationOf(dependencies);
  const registration = smAppServiceRegistration(instanceId, lifecycle);
  const label = registration.label as string;
  const record = renderDesktopLaunchRecord({
    ...location,
    instanceId,
    lifecycle,
    servicePath,
  });
  const logDir = join(lifecycle.baseDir, 'logs');
  fs.mkdirSync(logDir, { mode: 0o700, recursive: true });
  fs.chmodSync(logDir, 0o700);
  const prior = callHelper(run, backend, 'status', label);
  if (prior.state === 'failed')
    throw new Error(remedyFor('failed', prior.detail));
  if (prior.state === 'unsupported' || prior.state === 'not-found')
    throw new Error(remedyFor(prior.state));
  const priorRecord = fs.existsSync(registration.unitPath)
    ? fs.readFileSync(registration.unitPath, 'utf8')
    : null;
  const priorRegistered = prior.state !== 'not-registered';
  const rollback = (): void => {
    const failures: string[] = [];
    const removed = callHelper(run, backend, 'unregister', label);
    if (removed.state === 'failed')
      failures.push(`unregister: ${removed.detail ?? 'failed'}`);
    try {
      if (priorRecord === null)
        fs.rmSync(registration.unitPath, { force: true });
      else writeRecord(fs, registration.unitPath, priorRecord);
    } catch (error) {
      failures.push(`launch record: ${(error as Error).message}`);
    }
    if (priorRegistered && priorRecord !== null) {
      const restored = callHelper(run, backend, 'register', label);
      if (
        restored.state !== 'enabled' &&
        restored.state !== 'requires-approval'
      )
        failures.push(`re-register: ${restored.detail ?? restored.state}`);
    }
    if (failures.length > 0)
      throw new Error(
        `Station could not restore its prior background agent (${failures.join('; ')})`,
      );
  };
  try {
    if (priorRegistered) {
      // A registered agent keeps running its previous generation; stop it
      // and converge its children before the new record is used.
      const stopped = callHelper(run, backend, 'unregister', label);
      if (stopped.state === 'failed')
        throw new Error(remedyFor('failed', stopped.detail));
      dependencies.stopOwnedInstance?.();
    }
    writeRecord(
      fs,
      registration.unitPath,
      `${JSON.stringify(record, null, 2)}\n`,
    );
    const registered = callHelper(run, backend, 'register', label);
    if (registered.state !== 'enabled')
      throw new Error(remedyFor(registered.state, registered.detail));
  } catch (error) {
    try {
      rollback();
    } catch (rollbackError) {
      throw new Error(
        `${(error as Error).message} ${(rollbackError as Error).message}`,
      );
    }
    throw error;
  }
  return {
    host: lifecycle.host ?? '127.0.0.1',
    installedAt: '',
    instanceId,
    label,
    ...location,
    platform: 'darwin',
    serverPort: lifecycle.serverPort,
    uiPort: lifecycle.uiPort,
    unitPath: registration.unitPath,
    osBackend: SMAPPSERVICE_BACKEND,
    registrationHelper: backend.registrationHelper,
    rollback,
  };
}

/** Unregisters the agent through a verified helper, then removes the record. */
export function uninstallSmAppService(
  target: ServiceRegistration,
  trusted: DesktopOsBackend,
  dependencies: { fs: ServiceFs; run: CommandRunner },
): void {
  if (!target.label)
    throw new Error(
      'Station service registration has no label; uninstall it from the Station app.',
    );
  const removed = callHelper(
    dependencies.run,
    trusted,
    'unregister',
    target.label,
  );
  if (removed.state === 'failed')
    throw new Error(remedyFor('failed', removed.detail));
  dependencies.fs.rmSync(target.unitPath, { force: true });
}

/**
 * The CLI cannot start or stop an app-registered agent: `SMAppService` has
 * no such calls, and `launchctl` on its label would race the app.
 */
export function describeAppOwnedServiceAction(
  action: string,
  instanceId: string,
): string {
  return `Station user service ${instanceId} is registered by the Station app (System Settings → General → Login Items). Use the app to ${action} it, or switch it to "Only while the app is open".`;
}
