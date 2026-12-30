/**
 * The whole environment an engine installer starts with.
 *
 * An installer runs vendor code, and npm's lifecycle scripts run more of it,
 * as the account Station runs as. Handing it Station's own environment (and
 * through it the keys and tokens in the host's shell, `NODE_OPTIONS`, loader
 * variables, arbitrary `npm_config_*`) would give that code far more than it
 * needs. So the installer gets a replacement, built from an allow-list: the
 * names a shell, npm and the vendor installers need to find a program, write
 * under the person's profile and show output, and nothing else.
 *
 * npm reads three config files by default (project, user, global). Station
 * points the user and global config at empty files it owns, so a token,
 * registry or script setting in `~/.npmrc` never reaches an installer, sets the
 * public registry and foreground scripts (so lifecycle output reaches the
 * terminal), and carries over exactly one setting of the person's: `prefix`.
 *
 * A clean environment limits what an installer sees by accident. It still runs
 * as the host user and can read what that user can.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Names kept on Windows, in the case Windows itself uses. Not `PSModulePath`:
 * installers run in Windows PowerShell, and a Station started from PowerShell 7
 * would hand over that one's module folders. `Get-FileHash`, with which most
 * installers check their download, then does not load. Without the variable
 * Windows PowerShell uses its own folders.
 */
const WINDOWS_NAMES = [
  'SystemRoot',
  'windir',
  'ComSpec',
  'PATHEXT',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramData',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS',
] as const;

/** Names kept on macOS and Linux. */
const POSIX_NAMES = [
  'HOME',
  'USER',
  'LOGNAME',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'LC_MESSAGES',
] as const;

const NPM_REGISTRY = 'https://registry.npmjs.org/';

export interface InstallerEnvironmentInput {
  platform: NodeJS.Platform;
  /** The environment to read the allow-listed names from. */
  source: NodeJS.ProcessEnv;
  /** The search path the installer gets. */
  path: string;
  /** A folder Station owns, for the empty npm config files. */
  configDirectory: string;
  /** The person's npm `prefix`, when they set one. */
  prefix?: string;
}

/** Empty npm config files, made fresh at every launch. */
function ensureEmptyNpmConfig(directory: string): {
  userconfig: string;
  globalconfig: string;
} {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const userconfig = join(directory, 'user.npmrc');
  const globalconfig = join(directory, 'global.npmrc');
  // Truncated on every launch, so a retry cannot inherit an edited file.
  writeFileSync(userconfig, '', { mode: 0o600 });
  writeFileSync(globalconfig, '', { mode: 0o600 });
  return { userconfig, globalconfig };
}

/** The allow-listed names of `source`, without a search path. */
export function allowedEnvironment(
  platform: NodeJS.Platform,
  source: NodeJS.ProcessEnv,
): Record<string, string> {
  const windows = platform === 'win32';
  const env: Record<string, string> = {};
  const lookup = (name: string): string | undefined => {
    if (!windows) return source[name];
    const wanted = name.toUpperCase();
    for (const [key, value] of Object.entries(source))
      if (key.toUpperCase() === wanted) return value;
    return undefined;
  };
  for (const name of windows ? WINDOWS_NAMES : POSIX_NAMES) {
    const value = lookup(name);
    if (value !== undefined && value !== '') env[name] = value;
  }
  return env;
}

export function buildInstallerEnvironment(
  input: InstallerEnvironmentInput,
): Record<string, string> {
  const { platform, source } = input;
  const windows = platform === 'win32';
  const env = allowedEnvironment(platform, source);
  // Windows reads the name case-insensitively, so one canonical `Path`.
  env[windows ? 'Path' : 'PATH'] = input.path;
  if (!windows && !env.HOME) env.HOME = homedir();
  const { userconfig, globalconfig } = ensureEmptyNpmConfig(
    input.configDirectory,
  );
  env.npm_config_userconfig = userconfig;
  env.npm_config_globalconfig = globalconfig;
  env.npm_config_registry = NPM_REGISTRY;
  env.npm_config_foreground_scripts = 'true';
  env.npm_config_update_notifier = 'false';
  if (input.prefix) env.npm_config_prefix = input.prefix;
  return env;
}
