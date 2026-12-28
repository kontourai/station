import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';

vi.mock('@kontourai/station-shared/station-home-folder', async (original) => ({
  ...(await original<
    typeof import('@kontourai/station-shared/station-home-folder')
  >()),
  askWhoseDataFolder: () => {
    throw new Error('STATION_HOME_NOT_YOURS: made up');
  },
}));

const makeTempDir = trackTempDirs();
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

test.each([
  ['alone', ''],
  ['under a supervisor', '1'],
])(
  'a server %s asks whose folder it is before it locks or closes anything',
  async (_name, supervised) => {
    const home = join(makeTempDir('station-boot-asks-first-'), 'home');
    vi.stubEnv('STATION_HOME', home);
    vi.stubEnv('STATION_SUPERVISOR_IPC', supervised);
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    await expect(import('../home-at-boot.js')).rejects.toThrow('exit 78');
    expect(exit).toHaveBeenCalledOnce();
    // One line that starts with the code, which the app looks for.
    expect(said.mock.calls).toEqual([['STATION_HOME_NOT_YOURS: made up']]);
    expect(existsSync(home)).toBe(false);
    expect(readdirSync(join(home, '..'))).toEqual([]);
  },
);
