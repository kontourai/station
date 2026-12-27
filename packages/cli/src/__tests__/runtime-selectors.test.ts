import { afterEach, describe, expect, test, vi } from 'vitest';
import { runCli } from '../cli.js';

afterEach(() => {
  vi.restoreAllMocks();
});

// The real commands, not mocks of them: each must refuse by itself.
describe('--home, --base and --instance on a command that does not read them', () => {
  // Every command that talks to a Station picks it in one place, so these
  // stand for all of them: a list, a write, and the space-separated form.
  test.each([
    [['agents', 'list', '--instance=lane-a'], '--instance'],
    [['notifications', 'list', '--home=/tmp/lane-home'], '--home'],
    [['config', 'set', 'theme', 'dark', '--base=/tmp/lane-home'], '--base'],
    [['environment', 'access', 'list', '--home=/tmp/lane-home'], '--home'],
    [['storage', '--instance', '--home=/tmp/x'], '--home or --instance'],
  ])('station %j asks no Station it was not told to', async (argv, given) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    await expect(runCli(argv)).rejects.toThrow(
      `This command doesn't take ${given}. To choose the Station it talks to, use --station=<name>`,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each([
    [['config', 'get', 'theme', '--offline', '--home=/tmp/lane-home']],
    [['config', 'set', 'theme', 'dark', '--offline', '--home=/tmp/lane-home']],
    [['export', '--format=agents-md', '--home=/tmp/lane-home']],
    [['environment', 'show', '--home=/tmp/lane-home']],
    [['environment', 'reset', '--force', '--home=/tmp/lane-home']],
    [['doctor', '--home=/tmp/lane-home']],
  ])('station %j touches no other home', async (argv) => {
    await expect(runCli(argv)).rejects.toThrow(
      "This command doesn't take --home. It works on the files of one Station home. To choose another, set STATION_HOME=<directory>",
    );
  });
});
