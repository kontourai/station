/**
 * In another person's profile, the administrators' and Windows' own files are
 * that person's. The profiles are two made-up entries at the end of Windows'
 * real list, so nobody else has to have signed in to this computer, and nothing
 * is written to that list. Folders and owners are real, and set and read by
 * Windows' own tools.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { askWhoseDataFolder } from '../station-home-folder.js';
import { closeWindowsPath, windowsOwner } from '../windows-file-security.js';
import {
  encodePowerShellCommand,
  windowsSystemUtilityPath,
} from '../windows-path-trust.js';
import { standBetweenWindows } from './fixtures/windows-functions.js';

const makeTempDir = trackTempDirs({ lifetime: 'file' });
const NO_MORE = 259;

describe.runIf(process.platform === 'win32')(
  "what the system owns in another person's profile",
  () => {
    const people: [account: string, folder: string][] = [];
    let root: string;

    beforeAll(() => {
      root = realpathSync.native(makeTempDir('station-profiles-'));
      const number = 'S-1-5-21-111111111-222222222-333333333-1001';
      people.push(
        [number, join(root, 'pat')],
        // One that Windows couldn't load, beside the ordinary one.
        [`${number}.bak`, join(root, 'pat.PC')],
      );
      let end: number | undefined;
      standBetweenWindows({
        RegEnumKeyExW:
          (real) =>
          (...args) => {
            const code = real(...args);
            const index = args[1] as number;
            if (code === NO_MORE) end ??= index;
            const person = end === undefined ? undefined : people[index - end];
            if (!person) return code;
            const bytes = (args[2] as Buffer).write(person[0], 'utf16le');
            (args[3] as number[])[0] = bytes / 2;
            return 0;
          },
        RegGetValueW:
          (real) =>
          (...args) => {
            const person = people.find(([account]) => account === args[1]);
            if (!person) return real(...args);
            const folder = `${person[1]}\0`;
            (args[6] as number[])[0] = (args[5] as Buffer).write(
              folder,
              'utf16le',
            );
            return 0;
          },
      });
    });

    const run = (tool: string, ...args: string[]) =>
      execFileSync(tool, args, {
        windowsHide: true,
        encoding: 'utf8',
      });
    const ADMINISTRATORS = 'S-1-5-32-544';
    /** A folder of the administrators', which PowerShell confirms. */
    function ofTheSystem(...names: string[]): string {
      const path = join(root, ...names);
      mkdirSync(path, { recursive: true });
      run(
        join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe'),
        path,
        '/setowner',
        `*${ADMINISTRATORS}`,
        '/q',
      );
      const owner = run(
        windowsSystemUtilityPath('powershell'),
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        encodePowerShellCommand(
          `(Get-Item -Force -LiteralPath '${path}').GetAccessControl('Owner').GetOwner([Security.Principal.SecurityIdentifier]).Value`,
        ),
      );
      expect(owner.trim()).toBe(ADMINISTRATORS);
      return path;
    }

    test.each(['pat', 'pat.PC'])("in %s it is that person's", (name) => {
      for (const path of [ofTheSystem(name), ofTheSystem(name, 'Station')]) {
        expect(windowsOwner(path)).toEqual({ kind: 'someone', name });
        expect(() => askWhoseDataFolder(path)).toThrow(
          'STATION_HOME_NOT_YOURS',
        );
        expect(() => closeWindowsPath(path, 'directory', true)).toThrow(
          'Station changed nothing there',
        );
      }
    });

    test("beside them it is the system's", () => {
      for (const name of ['pat-2', 'shared'])
        expect(windowsOwner(ofTheSystem(name))).toEqual({ kind: 'system' });
    });
  },
);
