/**
 * The Android Virtual Devices on this host, read by Station itself.
 *
 * The device hub lists an AVD only once it has fully booted at least once
 * (it reads the AVD's `bootcompleted.ini` marker), so a newly created AVD
 * never appears and cannot be opened. The hub still boots one by name. This
 * lists every AVD with `emulator -list-avds` (no Java needed), and reads each
 * one's Android version from its own files, so Station can offer it as a
 * stopped device that Start boots through the hub.
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findAndroidSdkRoot } from './toolchain/device-platform-readiness.js';

const AVD_NAME = /^[A-Za-z0-9._-]{1,128}$/;
const LIST_TIMEOUT_MS = 10_000;
const CACHE_MS = 5_000;
const MAX_AVDS = 64;

export interface AndroidAvd {
  name: string;
  /** e.g. `Android 16.0`, or `Android` when the files do not say. */
  version: string;
}

/** API level → Android version, for the levels emulators commonly run. */
const RELEASE_BY_API: Readonly<Record<number, string>> = {
  29: '10',
  30: '11',
  31: '12',
  32: '12L',
  33: '13',
  34: '14',
  35: '15',
  36: '16',
  37: '17',
};

/** `emulator -list-avds` prints one name per line, plus INFO/WARNING noise. */
export function parseListAvdsOutput(output: string): string[] {
  const names: string[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!AVD_NAME.test(line) || names.includes(line)) continue;
    names.push(line);
    if (names.length >= MAX_AVDS) break;
  }
  return names;
}

function iniValue(text: string, key: string): string | undefined {
  for (const raw of text.split(/\r?\n/)) {
    const separator = raw.indexOf('=');
    if (separator <= 0) continue;
    if (raw.slice(0, separator).trim() === key)
      return raw.slice(separator + 1).trim();
  }
  return undefined;
}

/** The Android version an AVD runs, from its `.ini` target or system image. */
export function avdVersion(
  avdIni: string | undefined,
  configIni: string | undefined,
): string {
  const target = avdIni ? iniValue(avdIni, 'target') : undefined;
  const sysdir = configIni ? iniValue(configIni, 'image.sysdir.1') : undefined;
  const level = Number(
    /android-(\d+)/.exec(target ?? '')?.[1] ??
      /android-(\d+)/.exec(sysdir ?? '')?.[1],
  );
  const release = Number.isInteger(level) ? RELEASE_BY_API[level] : undefined;
  return release
    ? `Android ${/^\d+$/.test(release) ? `${release}.0` : release}`
    : 'Android';
}

export interface AndroidAvdListerOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Runs `emulator -list-avds`; resolves its stdout. */
  listAvds?: (emulatorPath: string) => Promise<string>;
  readFile?: (path: string) => string | undefined;
  exists?: (path: string) => boolean;
  now?: () => number;
}

function defaultListAvds(emulatorPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      emulatorPath,
      ['-list-avds'],
      { timeout: LIST_TIMEOUT_MS, windowsHide: true, maxBuffer: 256 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(String(stdout))),
    );
  });
}

function defaultReadFile(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * Lists this host's AVDs, cached briefly (the device list is polled). Never
 * throws: a host without an SDK or emulator lists none.
 */
export function createAndroidAvdLister(
  options: AndroidAvdListerOptions = {},
): () => Promise<AndroidAvd[]> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const listAvds = options.listAvds ?? defaultListAvds;
  const readFile = options.readFile ?? defaultReadFile;
  const exists = options.exists ?? existsSync;
  const now = options.now ?? Date.now;
  let cached: { at: number; value: Promise<AndroidAvd[]> } | undefined;
  const homeDir = platform === 'win32' ? env.USERPROFILE : env.HOME;
  const avdHome = (): string | undefined =>
    env.ANDROID_AVD_HOME ??
    (env.ANDROID_USER_HOME
      ? join(env.ANDROID_USER_HOME, 'avd')
      : homeDir
        ? join(homeDir, '.android', 'avd')
        : undefined);
  const read = async (): Promise<AndroidAvd[]> => {
    const sdk = findAndroidSdkRoot({
      platform,
      env,
      homeDir,
      exists,
    });
    if (!sdk) return [];
    const emulator = join(
      sdk,
      'emulator',
      platform === 'win32' ? 'emulator.exe' : 'emulator',
    );
    let output: string;
    try {
      output = await listAvds(emulator);
    } catch {
      return [];
    }
    const home = avdHome();
    return parseListAvdsOutput(output).map((name) => {
      const ini = home ? readFile(join(home, `${name}.ini`)) : undefined;
      const avdPath = ini ? iniValue(ini, 'path') : undefined;
      const config = avdPath
        ? readFile(join(avdPath, 'config.ini'))
        : undefined;
      return { name, version: avdVersion(ini, config) };
    });
  };
  return () => {
    const at = now();
    if (!cached || at - cached.at > CACHE_MS) cached = { at, value: read() };
    return cached.value;
  };
}
