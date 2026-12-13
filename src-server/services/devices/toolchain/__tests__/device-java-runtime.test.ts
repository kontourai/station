/**
 * Finding the Java runtime Android's SDK tools (avdmanager) need, on each
 * platform's standard install locations. Paths are checked through injected
 * `exists`/`listDir`, so no host Java affects the result.
 */
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  findJavaRuntime,
  type JavaLookupDeps,
  setConfiguredJavaHomeReader,
} from '../device-java-runtime.js';
import { probeDevicePlatforms } from '../device-platform-readiness.js';

afterEach(() => setConfiguredJavaHomeReader(undefined));

function deps(
  present: string[],
  overrides: Partial<JavaLookupDeps> = {},
): JavaLookupDeps {
  const set = new Set(present);
  return {
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    homeDir: '/home/me',
    exists: (path) => set.has(path),
    listDir: () => [],
    ...overrides,
  };
}

const java = (home: string, exe = 'java') => join(home, 'bin', exe);

describe('finding Java for the Android SDK tools', () => {
  test("Android Studio's bundled runtime is found on each platform when nothing else provides Java", () => {
    const linux = join('/home/me', 'android-studio', 'jbr');
    expect(findJavaRuntime(deps([java(linux)]))).toEqual({
      kind: 'home',
      home: linux,
      source: 'discovered',
    });
    const mac = '/Applications/Android Studio.app/Contents/jbr/Contents/Home';
    expect(
      findJavaRuntime(deps([java(mac)], { platform: 'darwin' })),
    ).toMatchObject({ kind: 'home', home: mac });
    const win = join('C:\\Program Files', 'Android', 'Android Studio', 'jbr');
    expect(
      findJavaRuntime(
        deps([java(win, 'java.exe')], {
          platform: 'win32',
          env: { PATH: '', ProgramFiles: 'C:\\Program Files' },
          homeDir: 'C:\\Users\\me',
        }),
      ),
    ).toMatchObject({ kind: 'home', home: win });
    const snap = '/snap/android-studio/current/jbr';
    expect(findJavaRuntime(deps([java(snap)]))).toMatchObject({ home: snap });
  });

  test('a system JDK is used when Android Studio is not installed, newest first', () => {
    const newer = '/usr/lib/jvm/java-21-openjdk';
    const older = '/usr/lib/jvm/java-17-openjdk';
    expect(
      findJavaRuntime(
        deps([java(newer), java(older)], {
          listDir: (path) =>
            path === '/usr/lib/jvm'
              ? ['java-17-openjdk', 'java-21-openjdk']
              : [],
        }),
      ),
    ).toEqual({ kind: 'home', home: newer, source: 'discovered' });
  });

  test('JAVA_HOME and a java on PATH are used as they are', () => {
    expect(
      findJavaRuntime(
        deps(
          [java('/opt/jdk'), java(join('/home/me', 'android-studio', 'jbr'))],
          {
            env: { PATH: '/usr/bin', JAVA_HOME: '/opt/jdk' },
          },
        ),
      ),
    ).toEqual({ kind: 'home', home: '/opt/jdk', source: 'env' });
    expect(
      findJavaRuntime(
        deps([
          '/usr/bin/java',
          java(join('/home/me', 'android-studio', 'jbr')),
        ]),
      ),
    ).toEqual({ kind: 'path' });
  });

  test('a JAVA_HOME without java falls through to a runtime that works', () => {
    const studio = join('/home/me', 'android-studio', 'jbr');
    expect(
      findJavaRuntime(
        deps([java(studio)], { env: { PATH: '', JAVA_HOME: '/gone' } }),
      ),
    ).toMatchObject({ kind: 'home', home: studio });
  });

  test('the setting wins, and a configured folder without java is missing, not replaced', () => {
    const studio = join('/home/me', 'android-studio', 'jbr');
    setConfiguredJavaHomeReader(() => '  /data/jdk  ');
    expect(
      findJavaRuntime(
        deps([java('/data/jdk'), java(studio)], {
          env: { PATH: '/usr/bin', JAVA_HOME: '/opt/jdk' },
        }),
      ),
    ).toEqual({ kind: 'home', home: '/data/jdk', source: 'setting' });
    setConfiguredJavaHomeReader(() => '/data/no-jdk');
    expect(findJavaRuntime(deps([java(studio), '/usr/bin/java']))).toEqual({
      kind: 'missing',
    });
  });

  test('nothing found is missing', () => {
    expect(findJavaRuntime(deps([]))).toEqual({ kind: 'missing' });
  });
});

describe('Android readiness names what the emulator listing needs', () => {
  const sdk = join('/home/me', 'Android', 'Sdk');
  const studioJava = java(join('/home/me', 'android-studio', 'jbr'));
  const base = [
    sdk,
    join(sdk, 'platform-tools', 'adb'),
    join(sdk, 'emulator', 'emulator'),
  ];
  const avdmanager = join(sdk, 'cmdline-tools', 'latest', 'bin', 'avdmanager');
  const android = async (present: string[]) => {
    const set = new Set(present);
    const platforms = await probeDevicePlatforms({
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      homeDir: '/home/me',
      exists: (path) => set.has(path),
      hasSimctl: async () => false,
      listDir: () => [],
      configuredJavaHome: undefined,
    });
    return platforms.find((row) => row.platform === 'android');
  };

  test('missing Command-line Tools or Java is reported, not ready', async () => {
    expect(await android([...base, studioJava])).toEqual({
      platform: 'android',
      ready: false,
      reason: 'android-cmdline-tools-missing',
    });
    expect(await android([...base, avdmanager])).toEqual({
      platform: 'android',
      ready: false,
      reason: 'java-missing',
    });
  });

  test('without ffmpeg Android is not ready: the screen cannot be shown', async () => {
    const set = new Set([...base, avdmanager, studioJava]);
    const probe = (hasFfmpeg: () => Promise<boolean>) =>
      probeDevicePlatforms({
        platform: 'linux',
        env: { PATH: '/usr/bin' },
        homeDir: '/home/me',
        exists: (path) => set.has(path),
        hasSimctl: async () => false,
        listDir: () => [],
        configuredJavaHome: undefined,
        hasFfmpeg,
      }).then((rows) => rows.find((row) => row.platform === 'android'));
    expect(await probe(async () => false)).toEqual({
      platform: 'android',
      ready: false,
      reason: 'ffmpeg-missing',
    });
    expect(
      await probe(async () => {
        throw new Error('locate failed');
      }),
    ).toMatchObject({ reason: 'ffmpeg-missing' });
    expect(await probe(async () => true)).toMatchObject({
      ready: true,
      reason: 'ready',
    });
  });

  test("ready with avdmanager and Android Studio's Java", async () => {
    expect(await android([...base, avdmanager, studioJava])).toEqual({
      platform: 'android',
      ready: true,
      reason: 'ready',
    });
  });
});
