/**
 * The Java runtime Android's SDK tools need.
 *
 * The device hub lists Android emulators with `avdmanager` (the SDK's
 * Command-line Tools), which is a Java program. Without a Java runtime it
 * fails, and the hub then lists no Android device at all, not even a running
 * emulator. Station is often started without JAVA_HOME and without `java` on
 * PATH (a desktop launcher or a service), while Android Studio ships its own
 * runtime in a known place. This finds one, for the readiness probe and for
 * the hub's launch environment, so both agree.
 *
 * Order: the Station setting (`javaHomePath`), JAVA_HOME, a `java` already on
 * PATH (nothing to add), Android Studio's bundled runtime, then the usual
 * system JDK folders.
 */
import { existsSync, readdirSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export interface JavaLookupDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  homeDir: string | undefined;
  exists(path: string): boolean;
  /** Entries of a directory, or [] when it cannot be read. */
  listDir?(path: string): string[];
  /** Defaults to the registered Station setting. */
  configured?: string | undefined;
}

let readConfiguredJavaHome: () => string | undefined = () => undefined;

/** Registered once where Station composes its device services. */
export function setConfiguredJavaHomeReader(
  read: (() => string | undefined) | undefined,
): void {
  readConfiguredJavaHome = read ?? (() => undefined);
}

/** The configured Java folder, or undefined when none is set. */
export function configuredJavaHome(): string | undefined {
  let value: string | undefined;
  try {
    value = readConfiguredJavaHome();
  } catch {
    return undefined;
  }
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed === '' ? undefined : trimmed;
}

function javaExecutable(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'java.exe' : 'java';
}

function hasJava(runtimeDir: string, deps: JavaLookupDeps): boolean {
  return deps.exists(join(runtimeDir, 'bin', javaExecutable(deps.platform)));
}

function defaultListDir(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

/** Android Studio's bundled runtime, in its standard install locations. */
function androidStudioRuntimes(deps: JavaLookupDeps): string[] {
  const { env, homeDir, platform } = deps;
  if (platform === 'darwin')
    return [
      '/Applications/Android Studio.app/Contents/jbr/Contents/Home',
      ...(homeDir
        ? [
            join(
              homeDir,
              'Applications',
              'Android Studio.app',
              'Contents',
              'jbr',
              'Contents',
              'Home',
            ),
          ]
        : []),
    ];
  if (platform === 'win32') {
    const programFiles = env.ProgramFiles ?? 'C:\\Program Files';
    return [
      join(programFiles, 'Android', 'Android Studio', 'jbr'),
      ...(env.LOCALAPPDATA
        ? [join(env.LOCALAPPDATA, 'Programs', 'Android Studio', 'jbr')]
        : []),
    ];
  }
  return [
    ...(homeDir
      ? [
          join(homeDir, 'android-studio', 'jbr'),
          join(
            homeDir,
            '.local',
            'share',
            'JetBrains',
            'Toolbox',
            'apps',
            'android-studio',
            'jbr',
          ),
        ]
      : []),
    '/opt/android-studio/jbr',
    '/usr/local/android-studio/jbr',
    '/snap/android-studio/current/jbr',
  ];
}

/** JDKs installed system-wide, newest name last so it is tried first. */
function systemJdks(deps: JavaLookupDeps): string[] {
  const list = deps.listDir ?? defaultListDir;
  if (deps.platform === 'darwin') {
    const root = '/Library/Java/JavaVirtualMachines';
    return list(root)
      .sort()
      .reverse()
      .map((name) => join(root, name, 'Contents', 'Home'));
  }
  if (deps.platform === 'linux') {
    const root = '/usr/lib/jvm';
    return list(root)
      .sort()
      .reverse()
      .map((name) => join(root, name));
  }
  return [];
}

/** Whether a `java` is already reachable through PATH. */
export function javaOnPath(
  env: NodeJS.ProcessEnv,
  deps: Pick<JavaLookupDeps, 'platform' | 'exists'>,
): boolean {
  const exe = javaExecutable(deps.platform);
  return (env.PATH ?? '')
    .split(delimiter)
    .filter(Boolean)
    .some((dir) => deps.exists(join(dir, exe)));
}

export type JavaRuntime =
  /** Use this folder as JAVA_HOME. */
  | { kind: 'home'; home: string; source: 'setting' | 'env' | 'discovered' }
  /** A `java` on PATH already serves; add nothing. */
  | { kind: 'path' }
  | { kind: 'missing' };

/**
 * The Java runtime for Android's SDK tools. A configured folder is an
 * explicit choice: when it has no `bin/java`, Java is missing rather than
 * another runtime being used in its place.
 */
export function findJavaRuntime(deps: JavaLookupDeps): JavaRuntime {
  const configured =
    'configured' in deps ? deps.configured : configuredJavaHome();
  if (configured)
    return hasJava(configured, deps)
      ? { kind: 'home', home: configured, source: 'setting' }
      : { kind: 'missing' };
  const fromEnv = deps.env.JAVA_HOME?.trim();
  if (fromEnv && hasJava(fromEnv, deps))
    return { kind: 'home', home: fromEnv, source: 'env' };
  if (javaOnPath(deps.env, deps)) return { kind: 'path' };
  for (const home of [...androidStudioRuntimes(deps), ...systemJdks(deps)])
    if (hasJava(home, deps))
      return { kind: 'home', home, source: 'discovered' };
  return { kind: 'missing' };
}

export function defaultJavaLookupDeps(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): JavaLookupDeps {
  return {
    platform,
    env,
    homeDir: platform === 'win32' ? env.USERPROFILE : env.HOME,
    exists,
  };
}
