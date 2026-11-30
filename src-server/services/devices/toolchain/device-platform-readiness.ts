/**
 * Whether this host can run iOS Simulators and Android Emulators (#1970).
 *
 * Read-only: file checks plus one bounded `xcrun --find simctl` on macOS.
 * Nothing is installed, booted or started.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { DevicePlatformReadiness } from '@kontourai/station-contracts/device-toolchain';
import { findJavaRuntime } from './device-java-runtime.js';

export interface PlatformProbeDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  homeDir: string;
  exists(path: string): boolean;
  /** True when `xcrun --find simctl` succeeds (macOS only). */
  hasSimctl(): Promise<boolean>;
  /** Entries of a directory (system JDK discovery); defaults to readdir. */
  listDir?(path: string): string[];
  /** The configured Java folder; defaults to the registered setting. */
  configuredJavaHome?: string | undefined;
  /**
   * Whether ffmpeg is available for Android screenshots and video. Absent:
   * not checked (Android can still be reported ready).
   */
  hasFfmpeg?: () => Promise<boolean>;
}

function defaultHasSimctl(): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('/usr/bin/xcrun', ['--find', 'simctl'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    child.once('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

/**
 * The Station setting naming the Android SDK (`androidSdkPath`), registered
 * once where Station composes its device services. Read on every lookup, so
 * a saved change applies to the next device operation without a restart.
 */
let readConfiguredAndroidSdk: () => string | undefined = () => undefined;

export function setConfiguredAndroidSdkReader(
  read: (() => string | undefined) | undefined,
): void {
  readConfiguredAndroidSdk = read ?? (() => undefined);
}

/** The configured Android SDK path, or undefined when none is set. */
export function configuredAndroidSdkRoot(): string | undefined {
  let value: string | undefined;
  try {
    value = readConfiguredAndroidSdk();
  } catch {
    return undefined;
  }
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed === '' ? undefined : trimmed;
}

export function defaultPlatformProbeDeps(): PlatformProbeDeps {
  return defaultDeps();
}

function defaultDeps(): PlatformProbeDeps {
  return {
    platform: process.platform,
    env: process.env,
    homeDir: homedir(),
    exists: existsSync,
    hasSimctl: defaultHasSimctl,
  };
}

/**
 * Where this host's Android SDK is: the Station setting, then `ANDROID_HOME`,
 * `ANDROID_SDK_ROOT`, then Android Studio's default location. The readiness
 * probe, the device hub and the adb lookups all read this, so a host
 * reported ready is one they can use.
 *
 * A configured path is an explicit choice: when it does not exist the SDK is
 * missing, rather than another SDK being used in its place.
 */
export function findAndroidSdkRoot(
  deps: Pick<PlatformProbeDeps, 'platform' | 'env' | 'exists'> & {
    homeDir: string | undefined;
    /** Defaults to the registered Station setting. */
    configured?: string | undefined;
  },
): string | undefined {
  const configured =
    'configured' in deps ? deps.configured : configuredAndroidSdkRoot();
  if (configured) return deps.exists(configured) ? configured : undefined;
  const { env, homeDir, platform } = deps;
  const localAppData =
    env.LOCALAPPDATA ??
    (homeDir ? join(homeDir, 'AppData', 'Local') : undefined);
  const studioDefault =
    platform === 'win32'
      ? localAppData
        ? join(localAppData, 'Android', 'Sdk')
        : undefined
      : homeDir
        ? platform === 'darwin'
          ? join(homeDir, 'Library', 'Android', 'sdk')
          : join(homeDir, 'Android', 'Sdk')
        : undefined;
  const candidates = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    studioDefault,
  ].filter(
    (value): value is string => typeof value === 'string' && value !== '',
  );
  return candidates.find((root) => deps.exists(root));
}

function androidSdkRoot(deps: PlatformProbeDeps): string | undefined {
  return findAndroidSdkRoot(deps);
}

export async function probeDevicePlatforms(
  deps: PlatformProbeDeps = defaultDeps(),
): Promise<DevicePlatformReadiness[]> {
  const ios: DevicePlatformReadiness =
    deps.platform !== 'darwin'
      ? { platform: 'ios', ready: false, reason: 'requires-macos' }
      : (await deps.hasSimctl())
        ? { platform: 'ios', ready: true, reason: 'ready' }
        : { platform: 'ios', ready: false, reason: 'xcode-missing' };
  const exe = deps.platform === 'win32' ? '.exe' : '';
  const root = androidSdkRoot(deps);
  const android: DevicePlatformReadiness = !root
    ? { platform: 'android', ready: false, reason: 'android-sdk-missing' }
    : !deps.exists(join(root, 'platform-tools', `adb${exe}`))
      ? { platform: 'android', ready: false, reason: 'adb-missing' }
      : !deps.exists(join(root, 'emulator', `emulator${exe}`))
        ? { platform: 'android', ready: false, reason: 'emulator-missing' }
        : // The device hub lists emulators with avdmanager, a Java program.
          // Without it, or without Java, it lists no Android device at all.
          !deps.exists(
              join(
                root,
                'cmdline-tools',
                'latest',
                'bin',
                deps.platform === 'win32' ? 'avdmanager.bat' : 'avdmanager',
              ),
            )
          ? {
              platform: 'android',
              ready: false,
              reason: 'android-cmdline-tools-missing',
            }
          : findJavaRuntime({
                platform: deps.platform,
                env: deps.env,
                homeDir: deps.homeDir,
                exists: deps.exists,
                ...(deps.listDir ? { listDir: deps.listDir } : {}),
                ...('configuredJavaHome' in deps
                  ? { configured: deps.configuredJavaHome }
                  : {}),
              }).kind === 'missing'
            ? { platform: 'android', ready: false, reason: 'java-missing' }
            : { platform: 'android', ready: true, reason: 'ready' };
  // The hub encodes every Android screenshot and video frame with ffmpeg, so
  // without one an emulator lists and boots but shows nothing.
  if (
    android.ready &&
    deps.hasFfmpeg &&
    !(await deps.hasFfmpeg().catch(() => false))
  )
    return [
      ios,
      { platform: 'android', ready: false, reason: 'ffmpeg-missing' },
    ];
  return [ios, android];
}
