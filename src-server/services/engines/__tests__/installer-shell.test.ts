import { copyFileSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  findWinget,
  installerShell,
  runnableCommand,
} from '../installer-shell.js';

const temp = trackTempDirs();
afterEach(() => vi.unstubAllEnvs());
const ENV = { SystemRoot: 'C:\\Windows', Path: 'C:\\Tools;C:\\Windows' };
const SHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const PACKAGES = 'C:\\Program Files\\WindowsApps';
const NAME = 'Microsoft.DesktopAppInstaller_1.27.1.0_x64__8wekyb3d8bbwe';

describe('the shell installers run in', () => {
  test('is the system’s own, at its fixed place', () => {
    expect(installerShell('linux')).toBe('/bin/sh');
    expect(installerShell('darwin')).toBe('/bin/sh');
    expect(installerShell('win32', ENV, () => true)).toBe(SHELL);
    // Missing there, it is missing: no other one takes its place.
    const asked: string[] = [];
    const nowhere = (path: string) => {
      asked.push(path);
      return false;
    };
    expect(installerShell('win32', ENV, nowhere)).toBeNull();
    expect(asked).toEqual([SHELL]);
    expect(
      installerShell('win32', { SystemRoot: '\\\\share\\x' }, () => true),
    ).toBeNull();
  });
});

describe('App Installer’s winget', () => {
  const ask = (location: string | null, version: string | null = 'v1.27.1') => {
    const started: string[] = [];
    const found = findWinget(
      async (file) => {
        started.push(file);
        return file === SHELL ? location : version;
      },
      ENV,
      () => true,
    );
    return { started, found };
  };

  test('is started by its full path in the package folder Windows names', async () => {
    const { started, found } = ask(`${PACKAGES}\\${NAME}\r\n`);
    const winget = win32.join(PACKAGES, NAME, 'winget.exe');
    expect(await found).toBe(winget);
    expect(started).toEqual([SHELL, winget]);
  });

  test.each([
    ['no App Installer', ''],
    ['no answer', null],
    ['a folder of a person', `C:\\Users\\Kim\\${NAME}`],
    ['another drive', `D:\\Program Files\\WindowsApps\\${NAME}`],
    ['another package', `${PACKAGES}\\Other_1.0_x64__8wekyb3d8bbwe`],
    [
      'another publisher',
      `${PACKAGES}\\${NAME.replace('8wekyb3d8bbwe', 'abc')}`,
    ],
    ['a way out of it', `${PACKAGES}\\..\\${NAME}`],
    ['a name that ends the quotes', `${PACKAGES}\\${NAME}' x`],
  ])('%s: none is offered, and nothing else is started', async (_case, at) => {
    const { started, found } = ask(at);
    expect(await found).toBeNull();
    expect(started).toEqual([SHELL]);
  });

  test('one that doesn’t answer is not offered', async () => {
    expect(await ask(`${PACKAGES}\\${NAME}`, null).found).toBeNull();
  });
});

describe('a command that uses winget', () => {
  const command = 'winget install GitHub.Copilot';
  test('names it by its full path', async () => {
    const winget = win32.join(PACKAGES, NAME, 'winget.exe');
    expect(await runnableCommand(command, async () => winget)).toBe(
      `& '${winget}' install GitHub.Copilot`,
    );
  });

  test('can’t run without App Installer', async () => {
    expect(await runnableCommand(command, async () => null)).toBeNull();
  });

  test('any other command stays as it is, and asks for nothing', async () => {
    const other = 'npm.cmd install -g wingets';
    const never = async () => {
      throw new Error('asked');
    };
    expect(await runnableCommand(other, never)).toBe(other);
  });
});

test.runIf(process.platform === 'win32')(
  'on this Windows: programs of the same names in the search path change nothing',
  async () => {
    const mine = temp('same-names-');
    for (const name of ['powershell.exe', 'winget.exe'])
      copyFileSync(process.execPath, join(mine, name));
    writeFileSync(join(mine, 'winget.cmd'), '@echo v9.9.9\r\n');
    vi.stubEnv('PATH', `${mine};${process.env.PATH}`);
    const shell = installerShell();
    expect(shell?.toLowerCase()).toContain('\\system32\\windowspowershell\\');
    const winget = await findWinget();
    if (winget !== null)
      expect(winget.toLowerCase()).toContain('\\program files\\windowsapps\\');
  },
  200_000,
);
