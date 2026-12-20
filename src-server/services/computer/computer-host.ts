import { execFile } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import {
  COMPUTER_DRIVER_MIN_VERSION,
  type ComputerHostBlocker,
  type ComputerHostStatus,
  compareComputerDriverVersions,
} from '@kontourai/station-contracts/computer-access';

/**
 * What the Station host can offer for Computer access, before any window is
 * touched: the platform, whether a person is signed in to a desktop session
 * Station runs inside, and a usable user-installed Cua Driver. Every
 * blocker names something the operator can act on.
 */

export interface ComputerHostProbeDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** A hosted tenant runtime never offers Computer access. */
  hosted: boolean;
  /**
   * The local operator's override, from the Station process environment
   * (`STATION_CUA_DRIVER_PATH`). Never settable over HTTP.
   */
  configuredDriverPath(): string | null;
  /** Windows: this process's session id; null when it cannot be read. */
  windowsSessionId?(): Promise<number | null>;
  run(
    file: string,
    args: readonly string[],
    timeoutMs: number,
  ): Promise<string | null>;
  /** Current POSIX uid; undefined on Windows. */
  uid?: number;
}

export const COMPUTER_DRIVER_PATH_ENV = 'STATION_CUA_DRIVER_PATH';

/** Read the current session id through kernel32, else system PowerShell. */
async function readWindowsSessionId(
  run: ComputerHostProbeDeps['run'],
): Promise<number | null> {
  try {
    const koffi: typeof import('koffi') = createRequire(import.meta.url)(
      'koffi',
    );
    const kernel32 = koffi.load('kernel32.dll');
    const processIdToSessionId = kernel32.func(
      'bool __stdcall ProcessIdToSessionId(uint32 pid, _Out_ uint32 *session)',
    );
    const out = [0];
    if (processIdToSessionId(process.pid, out) && Number.isInteger(out[0]))
      return out[0] as number;
  } catch {
    // Fall through to PowerShell.
  }
  const root = process.env.SystemRoot ?? 'C:\\Windows';
  const output = await run(
    `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '[System.Diagnostics.Process]::GetCurrentProcess().SessionId',
    ],
    5000,
  );
  const parsed = Number.parseInt(output?.trim() ?? '', 10);
  return Number.isInteger(parsed) ? parsed : null;
}

export function defaultComputerHostProbeDeps(input: {
  hosted: boolean;
}): ComputerHostProbeDeps {
  const deps: ComputerHostProbeDeps = {
    platform: process.platform,
    env: process.env,
    hosted: input.hosted,
    configuredDriverPath: () => {
      const value = process.env[COMPUTER_DRIVER_PATH_ENV]?.trim();
      return value ? value : null;
    },
    uid: typeof process.getuid === 'function' ? process.getuid() : undefined,
    run: (file, args, timeoutMs) =>
      new Promise((resolve) => {
        execFile(
          file,
          [...args],
          {
            timeout: timeoutMs,
            windowsHide: true,
            maxBuffer: 64 * 1024,
            env: {
              PATH: process.env.PATH ?? '',
              ...(process.env.SystemRoot
                ? { SystemRoot: process.env.SystemRoot }
                : {}),
              CUA_DRIVER_RS_TELEMETRY_ENABLED: 'false',
              CUA_DRIVER_RS_UPDATE_CHECK: 'false',
            },
          },
          (error, stdout) => resolve(error ? null : String(stdout)),
        );
      }),
  };
  deps.windowsSessionId = () => readWindowsSessionId(deps.run);
  return deps;
}

function driverFileName(platform: NodeJS.Platform) {
  return platform === 'win32' ? 'cua-driver.exe' : 'cua-driver';
}

/** The first `cua-driver` on PATH, resolved through links. */
export function findDriverOnPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | null {
  const name = driverFileName(platform);
  const pathValue = env.PATH ?? env.Path ?? '';
  for (const directory of pathValue.split(delimiter)) {
    if (!directory || !isAbsolute(directory)) continue;
    const candidate = join(directory, name);
    if (platform === 'win32' && /^[\\/]{2}/.test(directory)) continue;
    try {
      if (!statSync(candidate).isFile()) continue;
      return realpathSync(candidate);
    } catch {
      // Not here.
    }
  }
  return null;
}

/**
 * Refuse a driver another local user could replace: Station hands it the
 * operator's windows. POSIX only; Windows ACLs are not inspected.
 */
export function driverPathRefusal(
  path: string,
  platform: NodeJS.Platform,
  uid?: number,
): 'driver-path-invalid' | 'driver-path-unsafe' | null {
  // A UNC or device path would run code from another machine or namespace.
  if (platform === 'win32' && /^[\\/]{2}/.test(path))
    return 'driver-path-unsafe';
  if (!isAbsolute(path)) return 'driver-path-invalid';
  let resolved: string;
  try {
    resolved = realpathSync(path);
    const file = statSync(resolved);
    if (!file.isFile()) return 'driver-path-invalid';
    if (platform !== 'win32') accessSync(resolved, constants.X_OK);
    if (platform === 'win32') return null;
    const folder = statSync(dirname(resolved));
    const owners = new Set([0, ...(uid === undefined ? [] : [uid])]);
    if ((file.mode & 0o022) !== 0 || !owners.has(file.uid))
      return 'driver-path-unsafe';
    // A sticky shared folder (/tmp) still lets its users plant files.
    if ((folder.mode & 0o002) !== 0) return 'driver-path-unsafe';
  } catch {
    return 'driver-path-invalid';
  }
  return null;
}

async function interactiveBlockers(
  deps: ComputerHostProbeDeps,
): Promise<ComputerHostBlocker[]> {
  switch (deps.platform) {
    case 'darwin': {
      // `Aqua` only inside a signed-in GUI login session.
      const manager = await deps.run('/bin/launchctl', ['managername'], 2000);
      return manager?.trim() === 'Aqua' ? [] : ['not-interactive'];
    }
    case 'win32': {
      // Services and SSH run in session 0. SESSIONNAME is not a signal: a
      // Task Scheduler launch into the user's session has none either.
      const session = await deps.windowsSessionId?.().catch(() => null);
      return typeof session === 'number' && session > 0
        ? []
        : ['not-interactive'];
    }
    case 'linux': {
      const wayland =
        deps.env.XDG_SESSION_TYPE === 'wayland' || !!deps.env.WAYLAND_DISPLAY;
      if (wayland) return ['wayland-unsupported'];
      return deps.env.DISPLAY ? [] : ['no-display'];
    }
    default:
      return ['unsupported-platform'];
  }
}

const VERSION_PATTERN = /(\d+\.\d+\.\d+)/;

/**
 * Probe the host. With `runDriver` false (Computer access is off) the driver
 * file is located and checked but never executed.
 */
export async function probeComputerHost(
  deps: ComputerHostProbeDeps,
  runDriver = true,
): Promise<Omit<ComputerHostStatus, 'permissions'>> {
  const base = { platform: deps.platform };
  if (deps.hosted)
    return {
      ...base,
      blockers: ['hosted-runtime'],
      driver: { source: 'none' },
    };
  const blockers = await interactiveBlockers(deps);
  if (blockers.includes('unsupported-platform'))
    return { ...base, blockers, driver: { source: 'none' } };
  const configured = deps.configuredDriverPath();
  const path = configured ?? findDriverOnPath(deps.env, deps.platform);
  const source = configured ? 'configured' : path ? 'path' : 'none';
  if (!path)
    return {
      ...base,
      blockers: [...blockers, 'driver-missing'],
      driver: { source: 'none' },
    };
  const refusal = driverPathRefusal(path, deps.platform, deps.uid);
  if (refusal)
    return {
      ...base,
      blockers: [...blockers, refusal],
      driver: { source, path },
    };
  if (!runDriver) return { ...base, blockers, driver: { source, path } };
  const output = await deps.run(path, ['--version'], 5000);
  const version = output?.match(VERSION_PATTERN)?.[1];
  if (
    !version ||
    compareComputerDriverVersions(version, COMPUTER_DRIVER_MIN_VERSION) < 0
  )
    return {
      ...base,
      blockers: [...blockers, 'driver-version-unsupported'],
      driver: { source, path, ...(version ? { version } : {}) },
    };
  return { ...base, blockers, driver: { source, path, version } };
}
