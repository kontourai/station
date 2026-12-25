import { readFileSync, statSync } from 'node:fs';
import { platform } from 'node:os';
import { win32 } from 'node:path';

/**
 * A `.cmd` or `.bat` that starts one program, read as text. Node.js refuses to
 * start one without a shell (`spawn EINVAL`), and `cmd.exe` would interpret the
 * arguments, so the program behind it is started instead. Three forms are
 * known; any other is refused, never guessed.
 */
const LAUNCHERS = {
  /**
   * npm's launcher for a JavaScript entry point. The entry has a script
   * extension, or none (`bin/cline`), which counts only where the launcher
   * itself names Node.js as the program.
   */
  script:
    /"%_prog%"\s+"%dp0%\\(node_modules\\[^"\r\n]+?(\.(?:js|mjs|cjs)|\\[^".\\\r\n]+))"\s+%\*/iu,
  nodeProgram: /^\s*SET\s+"_prog=node"\s*$/imu,
  /** npm's launcher for a package that ships a program (`bin/opencode.exe`). */
  program: /^"%dp0%\\(node_modules\\[^"\r\n]+\.exe)"\s+%\*\s*$/imu,
  /**
   * A vendor's own launcher that only hands over to the PowerShell script
   * beside it (Cursor's `cursor-agent.cmd`).
   */
  powershell:
    /^%SystemRoot%\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%\\([\w-]+\.ps1)" %\*\s*$/imu,
  ownDirectory: /^set "SCRIPT_DIR=%~dp0"\s*$/imu,
};

/** The file a launcher names, below the launcher's own folder. */
function besideLauncher(launcher: string, relative: string): string | null {
  if (
    relative
      .split(/[\\/]/u)
      .some((part) => !part || part === '.' || part === '..') ||
    /[%:]/u.test(relative)
  )
    return null;
  return win32.join(win32.dirname(launcher), relative);
}

/** What a launcher's text starts, or null for a form Station does not know. */
export function windowsLauncherTarget(
  launcher: string,
  text: string,
): { command: string; args: string[]; entry: string } | null {
  const script = text.match(LAUNCHERS.script);
  if (script?.[1]) {
    const named = /\.(?:js|mjs|cjs)$/iu.test(script[1]);
    const entry = besideLauncher(launcher, script[1]);
    return entry && (named || LAUNCHERS.nodeProgram.test(text))
      ? { command: process.execPath, args: [entry], entry }
      : null;
  }
  const program = text.match(LAUNCHERS.program)?.[1];
  if (program) {
    const entry = besideLauncher(launcher, program);
    return entry ? { command: entry, args: [], entry } : null;
  }
  const powershell = text.match(LAUNCHERS.powershell)?.[1];
  if (powershell && LAUNCHERS.ownDirectory.test(text)) {
    const entry = besideLauncher(launcher, powershell);
    return entry
      ? {
          command: win32.join(
            process.env.SystemRoot ?? 'C:\\Windows',
            'System32\\WindowsPowerShell\\v1.0\\powershell.exe',
          ),
          args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', entry],
          entry,
        }
      : null;
  }
  return null;
}

/** Follow a Windows launcher without passing arguments through cmd.exe. */
export function cliInvocation(
  command: string,
  args: readonly string[],
): { command: string; args: string[] } {
  if (platform() !== 'win32' || !/\.(?:cmd|bat)$/iu.test(command))
    return { command, args: [...args] };

  if (statSync(command).size > 64 * 1024)
    throw new Error('The Windows CLI launcher is too large to inspect safely.');
  const start = windowsLauncherTarget(command, readFileSync(command, 'utf8'));
  if (!start)
    throw new Error(
      'This Windows CLI launcher is not a supported npm Node shim. Configure a native executable or reinstall the CLI with npm.',
    );
  if (!statSync(start.entry).isFile())
    throw new Error('The Windows npm CLI entry point is not a regular file.');
  return { command: start.command, args: [...start.args, ...args] };
}
