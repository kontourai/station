import type {
  ExecFileSyncOptionsWithStringEncoding,
  execFileSync,
} from 'node:child_process';

export type WindowsSystemUtility =
  | 'cmd'
  | 'powershell'
  | 'reg'
  | 'schtasks'
  | 'taskkill'
  | 'whoami';
export function windowsSystemUtilityPath(
  utility: WindowsSystemUtility,
  env?: NodeJS.ProcessEnv,
): string;
export function windowsPowerShellProgram(program: string): string;
export function windowsPowerShell7Path(
  env?: NodeJS.ProcessEnv,
  fileExists?: (path: string) => boolean,
): string;
export function outputDespiteHolder(
  exec: typeof execFileSync,
  command: string,
  args: readonly string[],
  options: ExecFileSyncOptionsWithStringEncoding & { timeout: number },
): string;
