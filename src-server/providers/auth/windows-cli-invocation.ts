import { readdirSync, readFileSync, statSync } from 'node:fs';
import { platform } from 'node:os';
import { win32 } from 'node:path';

/**
 * A `.cmd` or `.bat` that starts one program. Node.js refuses to start one
 * without a shell (`spawn EINVAL`), so the program behind it is started
 * instead, where its text says which one that is. Any other is refused, never
 * guessed: `cmd.exe` would interpret the arguments.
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
  /** Cursor's launcher, whose script starts the newest version beside it. */
  cursor: /-File "%SCRIPT_DIR%\\cursor-agent\.ps1" %\*\s*$/imu,
  /** Junie's own mark, and the one program its launcher starts. */
  junie: /^:: JUNIE_MANAGED_SHIM\s*$/mu,
  junieProgram:
    /^set "JUNIE_EXE=%VERSIONS_DIR%\\%RESOLVED_VERSION%\\junie\\junie\.exe"\s*$/mu,
};

/** Cursor's version folders: `2026.12.23-045d656`, some with a build time. */
const CURSOR_VERSION =
  /^(\d{4})\.(\d{1,2})\.(\d{1,2})(-\d{2}-\d{2}-\d{2})?-[a-f0-9]+$/u;

/** What Junie writes into its `current` file: `4327.12`. */
const JUNIE_VERSION = /^\d+(?:\.\d+)+$/u;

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

export interface WindowsLauncherTarget {
  command: string;
  args: string[];
  /** The file that must be there for this to start. */
  entry: string;
}

/** The newest of Cursor's versions, as its own script chooses it. */
export function newestCursorVersion(names: readonly string[]): string | null {
  const dated = names.flatMap((name) => {
    const [, year, month, day, time] = name.match(CURSOR_VERSION) ?? [];
    return year && month && day
      ? [
          {
            name,
            at: `${year}${month.padStart(2, '0')}${day.padStart(2, '0')}${time ?? ''}`,
          },
        ]
      : [];
  });
  dated.sort((a, b) => b.at.localeCompare(a.at));
  return dated[0]?.name ?? null;
}

/** What a launcher's text starts, or null for a form Station does not know. */
export function windowsLauncherTarget(
  launcher: string,
  text: string,
  /** What lies beside it; a seam for tests on other systems. */
  disk: {
    foldersIn: (path: string) => string[];
    read: (path: string) => string;
  } = {
    foldersIn: (path) =>
      readdirSync(path, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map(({ name }) => name),
    read: (path) => readFileSync(path, 'utf8'),
  },
): WindowsLauncherTarget | null {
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
  if (LAUNCHERS.cursor.test(text)) {
    // Not through PowerShell: without a console it does not hand the engine's
    // input and output on, and the connection closes at once.
    const versions = win32.join(win32.dirname(launcher), 'versions');
    const version = newestCursorVersion(disk.foldersIn(versions));
    if (!version) return null;
    const entry = win32.join(versions, version, 'index.js');
    return {
      command: win32.join(versions, version, 'node.exe'),
      args: [entry],
      entry,
    };
  }
  if (LAUNCHERS.junie.test(text) && LAUNCHERS.junieProgram.test(text)) {
    // `.local\bin\junie.bat` starts what `.local\share\junie` calls current.
    // The program itself takes `--acp=true`; a batch file would split it.
    const data = win32.join(win32.dirname(launcher), '..', 'share', 'junie');
    const version = disk.read(win32.join(data, 'current')).trim();
    if (!JUNIE_VERSION.test(version)) return null;
    const entry = win32.join(data, 'versions', version, 'junie', 'junie.exe');
    return { command: entry, args: [], entry };
  }
  return null;
}

/** What to start for a program found on the search path, with its arguments. */
export function cliInvocation(
  command: string,
  args: readonly string[],
): { command: string; args: string[] } {
  if (platform() !== 'win32' || !/\.(?:cmd|bat)$/iu.test(command))
    return { command, args: [...args] };

  if (statSync(command).size > 64 * 1024)
    throw new Error('The Windows CLI launcher is too large to inspect safely.');
  const text = readFileSync(command, 'utf8');
  let start: WindowsLauncherTarget | null = null;
  try {
    start = windowsLauncherTarget(command, text);
    if (start && !statSync(start.entry).isFile()) start = null;
  } catch {
    // What the launcher counts on isn't there: half installed, or removed.
    start = null;
  }
  if (!start)
    throw new Error(
      `Station can’t start ${win32.basename(command)} on Windows yet. If its maker offers the engine through npm or as a program (.exe), use that.`,
    );
  return { command: start.command, args: [...start.args, ...args] };
}
