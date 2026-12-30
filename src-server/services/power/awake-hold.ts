import { type ChildProcess, spawn } from 'node:child_process';
import {
  windowsPowerShellProgram,
  windowsSystemUtilityPath,
} from '@kontourai/station-shared/windows-system-utility';

/** A system program that keeps the computer from idling to sleep. */
export interface AwakeCommand {
  file: string;
  args: string[];
  /**
   * Prints a line once the request is granted. Without it, starting is the
   * only sign there is.
   */
  announces: boolean;
}

const HELD_LINE = 'held';

/**
 * ES_CONTINUOUS | ES_SYSTEM_REQUIRED: the system stays up and the display may
 * turn off. The request belongs to the thread that made it, so the program
 * then waits on that thread for Station's end of the pipe to close. Windows
 * ends the request when a person puts the computer to sleep, so it is made
 * again every 30 seconds; otherwise nothing would hold after waking.
 */
const WINDOWS_PROGRAM = [
  "$ErrorActionPreference = 'Stop'",
  '$power = Add-Type -Name Power -Namespace Station -PassThru -MemberDefinition \'[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);\'',
  '$awake = [uint32]2147483649',
  'if ($power::SetThreadExecutionState($awake) -eq 0) { exit 1 }',
  `[Console]::Out.WriteLine('${HELD_LINE}')`,
  '$closed = [Console]::OpenStandardInput().ReadAsync([byte[]]::new(1), 0, 1)',
  'while (-not $closed.Wait(30000)) { [void]$power::SetThreadExecutionState($awake) }',
].join('; ');

/**
 * How each system is asked to stay awake, or undefined where Station knows no
 * way. Only sleep from idling is held off, never a sleep a person asks for:
 * the menu's Sleep or Suspend and a closed lid work as always.
 *
 * Every program ends with Station, however Station ends. macOS watches
 * Station's process. The others wait on a pipe from Station, which the system
 * closes when Station is gone.
 */
export function awakeCommand(
  platform: NodeJS.Platform,
  pid: number,
  env: NodeJS.ProcessEnv = process.env,
): AwakeCommand | undefined {
  if (platform === 'darwin')
    return {
      file: '/usr/bin/caffeinate',
      args: ['-i', '-w', String(pid)],
      announces: false,
    };
  if (platform === 'linux')
    return {
      file: 'systemd-inhibit',
      args: [
        '--what=idle',
        '--mode=block',
        '--who=Station',
        '--why=Agents are working',
        // Started only once the login service has granted the request.
        'sh',
        '-c',
        `echo ${HELD_LINE}; exec cat >/dev/null`,
      ],
      announces: true,
    };
  if (platform === 'win32')
    return {
      file: windowsSystemUtilityPath('powershell', env),
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        windowsPowerShellProgram(WINDOWS_PROGRAM),
      ],
      announces: true,
    };
  return undefined;
}

export interface AwakeHold {
  release(): void;
}

/** One running request. `onEnd` is called once if it ends unasked. */
export function holdAwake(
  command: AwakeCommand,
  handlers: { onHeld(): void; onEnd(detail: string): void },
): AwakeHold {
  let settled = false;
  let held = false;
  let errors = '';
  const end = (detail: string) => {
    if (settled) return;
    settled = true;
    handlers.onEnd(detail);
  };
  const confirm = () => {
    if (settled || held) return;
    held = true;
    handlers.onHeld();
  };
  let child: ChildProcess;
  try {
    child = spawn(command.file, command.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (error) {
    queueMicrotask(() => end(String(error)));
    return { release: () => void (settled = true) };
  }
  // A pipe closing under a program that is ending is not a fault of Station's.
  for (const stream of child.stdio) stream?.on('error', () => {});
  child.once('error', (error) => end(error.message));
  child.once('exit', (code, signal) =>
    end(`ended with ${signal ?? code}${errors ? `: ${errors.trim()}` : ''}`),
  );
  child.stderr?.on('data', (chunk) => {
    errors = `${errors}${chunk}`.slice(-400);
  });
  if (command.announces)
    child.stdout?.on('data', (chunk) => {
      if (String(chunk).includes(HELD_LINE)) confirm();
    });
  else {
    child.stdout?.resume();
    child.once('spawn', confirm);
  }
  return {
    release() {
      settled = true;
      child.stdin?.end();
      child.kill();
    },
  };
}
