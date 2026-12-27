/**
 * The system's own programs an installer needs before it can run: the shell it
 * runs in and, on Windows, App Installer's winget. Their places are fixed by
 * the system, so the search path has no part in finding them. When one can't be
 * determined, nothing is started and the person gets the vendor's own guide.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';
import {
  windowsPowerShellProgram,
  windowsSystemUtilityPath,
} from '@kontourai/station-shared/windows-system-utility';
import { allowedEnvironment } from './installer-environment.js';

/** The shell every installer runs in, or null when the system has none. */
export function installerShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): string | null {
  if (platform !== 'win32') return '/bin/sh';
  try {
    const shell = windowsSystemUtilityPath('powershell', env);
    return exists(shell) ? shell : null;
  } catch {
    return null;
  }
}

/** Windows' own folders, as a search path. */
export function windowsSystemPath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const shell = windowsSystemUtilityPath('powershell', env);
  const system32 = win32.resolve(shell, '..', '..', '..');
  return [system32, win32.dirname(system32), win32.dirname(shell)].join(';');
}

type Run = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<string | null>;

const PACKAGE =
  /^Microsoft\.DesktopAppInstaller_[0-9.]+_[a-z0-9]+__8wekyb3d8bbwe$/i;
/** Windows itself says where the installed App Installer is. */
const WHERE = windowsPowerShellProgram(
  "(Get-AppxPackage -Name Microsoft.DesktopAppInstaller | Where-Object { $_.PublisherId -eq '8wekyb3d8bbwe' } | Sort-Object { [version]$_.Version } | Select-Object -Last 1).InstallLocation",
);

/** Runs a system program with an allow-listed environment. */
const runSystemProgram: Run = (file, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        windowsHide: true,
        cwd: win32.dirname(file),
        env: {
          ...allowedEnvironment('win32', process.env),
          Path: windowsSystemPath(),
        },
      },
      (error, stdout) => resolve(error ? null : stdout),
    );
  });

/**
 * App Installer's own winget, by its full path: in the package folder Windows
 * names, which has to be the protected one, and only when it answers there.
 */
export async function findWinget(
  run: Run = runSystemProgram,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): Promise<string | null> {
  const shell = installerShell('win32', env, exists);
  if (!shell) return null;
  const answer = await run(
    shell,
    ['-NoProfile', '-NonInteractive', '-Command', WHERE],
    // A cold PowerShell alone can need most of a minute.
    90_000,
  );
  const folder = win32.normalize(answer?.trim() || '.');
  const packages = win32.join(
    win32.parse(shell).root,
    'Program Files',
    'WindowsApps',
  );
  if (
    win32.dirname(folder).toLowerCase() !== packages.toLowerCase() ||
    !PACKAGE.test(win32.basename(folder))
  )
    return null;
  const winget = win32.join(folder, 'winget.exe');
  return /^v\d/.test((await run(winget, ['--version'], 20_000))?.trim() ?? '')
    ? winget
    : null;
}

const WINGET = /^winget(?=\s)/;

/**
 * An install command as this computer runs it: winget by its full path. Null
 * when it needs App Installer and there is none. Asking Windows can take most
 * of a minute, so only an install that is about to start does.
 */
export async function runnableCommand(
  command: string,
  winget: () => Promise<string | null> = findWinget,
): Promise<string | null> {
  if (!WINGET.test(command)) return command;
  const program = await winget();
  return program && command.replace(WINGET, () => `& '${program}'`);
}
