/**
 * Station's own AVD list: names from `emulator -list-avds`, versions from
 * each AVD's files. The emulator and files are injected, so the host's own
 * Android SDK never affects the result.
 */
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import {
  avdVersion,
  createAndroidAvdLister,
  parseListAvdsOutput,
} from '../android-avd-list.js';

describe('listing AVDs', () => {
  test('emulator noise lines are dropped, names kept once', () => {
    expect(
      parseListAvdsOutput(
        'INFO    | Storing crashdata in: /tmp/x\nStation_Pixel_API_36\r\nPixel 9 Pro\nOther_AVD\nStation_Pixel_API_36\n',
      ),
    ).toEqual(['Station_Pixel_API_36', 'Other_AVD']);
  });

  test('the Android version comes from the AVD target or its system image', () => {
    expect(avdVersion('target=android-36\n', undefined)).toBe('Android 16.0');
    expect(
      avdVersion(
        undefined,
        'image.sysdir.1 = system-images/android-32/google_apis/x86_64/\n',
      ),
    ).toBe('Android 12L');
    expect(avdVersion('target=android-37.0', undefined)).toBe('Android 17.0');
    expect(avdVersion('target=android-99', undefined)).toBe('Android');
    expect(avdVersion(undefined, undefined)).toBe('Android');
  });

  test("the SDK's emulator lists names and each AVD's files give its version", async () => {
    const sdk = join('/home/me', 'Android', 'Sdk');
    const avdHome = join('/home/me', '.android', 'avd');
    const files: Record<string, string> = {
      [join(avdHome, 'Station_Pixel_API_36.ini')]:
        'path=/data/avd/Station_Pixel_API_36.avd\ntarget=android-36\n',
      [join('/data/avd/Station_Pixel_API_36.avd', 'config.ini')]:
        'image.sysdir.1 = system-images/android-36/google_apis/x86_64/\n',
    };
    const listAvds = vi.fn(async () => 'Station_Pixel_API_36\nNo_Files_AVD\n');
    const list = createAndroidAvdLister({
      env: { HOME: '/home/me' },
      platform: 'linux',
      exists: (path) => path === sdk,
      readFile: (path) => files[path],
      listAvds,
    });
    expect(await list()).toEqual([
      { name: 'Station_Pixel_API_36', version: 'Android 16.0' },
      { name: 'No_Files_AVD', version: 'Android' },
    ]);
    expect(listAvds).toHaveBeenCalledWith(join(sdk, 'emulator', 'emulator'));
  });

  test('no SDK, or an emulator that fails, lists nothing', async () => {
    const listAvds = vi.fn(async () => 'Station_Pixel_API_36\n');
    expect(
      await createAndroidAvdLister({
        env: { HOME: '/home/me' },
        platform: 'linux',
        exists: () => false,
        listAvds,
      })(),
    ).toEqual([]);
    expect(listAvds).not.toHaveBeenCalled();
    expect(
      await createAndroidAvdLister({
        env: { HOME: '/home/me' },
        platform: 'linux',
        exists: () => true,
        listAvds: async () => {
          throw new Error('exit 1');
        },
      })(),
    ).toEqual([]);
  });
});
