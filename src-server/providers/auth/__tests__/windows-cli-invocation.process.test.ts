/**
 * Windows launchers, as npm and vendors write them, against the reader that
 * finds the program behind them. Node.js cannot start a `.cmd` itself.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  cliInvocation,
  windowsLauncherTarget,
} from '../windows-cli-invocation.js';

const temp = trackTempDirs();
const LAUNCHER = 'C:\\npm\\engine.cmd';

// npm's cmd-shim: the head, then one of its two last lines.
const HEAD =
  '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n';
const forScript = (entry: string, program = 'node') =>
  `${HEAD}\r\nIF EXIST "%dp0%\\${program}.exe" (\r\n  SET "_prog=%dp0%\\${program}.exe"\r\n) ELSE (\r\n  SET "_prog=${program}"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${entry}" %*\r\n`;
const forProgram = (entry: string) => `${HEAD}"%dp0%\\${entry}"   %*\r\n`;
const CURSOR =
  '@echo off\r\nsetlocal enabledelayedexpansion\r\nset "CURSOR_INVOKED_AS=%~nx0"\r\n\r\nREM Get the directory of this script\r\nset "SCRIPT_DIR=%~dp0"\r\nREM Remove trailing backslash\r\nif "%SCRIPT_DIR:~-1%"=="\\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"\r\n\r\n%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%\\cursor-agent.ps1" %*\r\n';

/** The lines of JetBrains' launcher that say what it starts, 2026-12-26. */
const JUNIE = [
  '@echo off',
  ':: JUNIE_MANAGED_SHIM',
  'set "VERSIONS_DIR=%JUNIE_DATA%\\versions"',
  'set "JUNIE_EXE=%VERSIONS_DIR%\\%RESOLVED_VERSION%\\junie\\junie.exe"',
  '"%JUNIE_EXE%" %* & set "JUNIE_EXIT_CODE=!ERRORLEVEL!"',
  '',
].join('\r\n');

describe('the program behind a Windows launcher', () => {
  test.each([
    [
      'a script with an extension',
      'node_modules\\@google\\gemini-cli\\bundle\\gemini.js',
    ],
    ['an ES module', 'node_modules\\@augmentcode\\auggie\\auggie-v2.mjs'],
    ['a script without an extension', 'node_modules\\cline\\bin\\cline'],
    [
      'a scoped script without an extension',
      'node_modules\\@kilocode\\cli\\bin\\kilo',
    ],
  ])('npm: %s runs under Node.js', (_name, entry) => {
    expect(windowsLauncherTarget(LAUNCHER, forScript(entry))).toEqual({
      command: process.execPath,
      args: [`C:\\npm\\${entry}`],
      entry: `C:\\npm\\${entry}`,
    });
  });

  test('npm: a package that ships a program is started directly', () => {
    const entry = 'node_modules\\opencode-ai\\bin\\opencode.exe';
    expect(windowsLauncherTarget(LAUNCHER, forProgram(entry))).toEqual({
      command: `C:\\npm\\${entry}`,
      args: [],
      entry: `C:\\npm\\${entry}`,
    });
  });

  test('Cursor: the newest version beside its launcher, without PowerShell', () => {
    const start = (names: string[]) =>
      windowsLauncherTarget('C:\\cursor-agent\\cursor-agent.cmd', CURSOR, {
        foldersIn: () => names,
        read: () => '',
      });
    const newest = 'C:\\cursor-agent\\versions\\2026.12.23-045d656';
    expect(
      start([
        '2026.9.30-aaaaaaa',
        '2026.12.23-045d656',
        '2026.12.3-bbbbbbb',
        'extract-1',
      ]),
    ).toEqual({
      command: `${newest}\\node.exe`,
      args: [`${newest}\\index.js`],
      entry: `${newest}\\index.js`,
    });
    expect(start(['extract-1'])).toBeNull();
  });

  test('Junie: the version its installer calls current, with its own arguments', () => {
    const asked: string[] = [];
    const start = (current: string, text = JUNIE) =>
      windowsLauncherTarget('C:\\Users\\Zoë B\\.local\\bin\\junie.bat', text, {
        foldersIn: () => [],
        read: (path) => {
          asked.push(path);
          return current;
        },
      });
    const data = 'C:\\Users\\Zoë B\\.local\\share\\junie';
    const program = `${data}\\versions\\4327.12\\junie\\junie.exe`;
    expect(start('4327.12\r\n')).toEqual({
      command: program,
      args: [],
      entry: program,
    });
    expect(asked).toEqual([`${data}\\current`]);
    for (const version of ['', '..', '..\\..\\other', '1.2 & calc', '4327'])
      expect(start(version)).toBeNull();
    // Without JetBrains' mark, or starting something else, it is any launcher.
    expect(start('4327.12', JUNIE.replace('JUNIE_MANAGED', 'MY'))).toBeNull();
    expect(
      start('4327.12', JUNIE.replace('junie\\junie.exe', 'other.exe')),
    ).toBeNull();
  });

  test.each([
    ['another interpreter', forScript('node_modules\\tool\\bin\\tool', 'bash')],
    ['a path out of its folder', forScript('node_modules\\..\\..\\other.js')],
    [
      'a program out of its folder',
      forProgram('node_modules\\..\\..\\other.exe'),
    ],
    ['a variable in the path', forScript('node_modules\\%USERNAME%\\x.js')],
    ['an unknown text', '@echo off\r\nstart something %*\r\n'],
  ])('refuses %s', (_name, text) => {
    expect(windowsLauncherTarget(LAUNCHER, text)).toBeNull();
  });

  test.runIf(process.platform === 'win32').each([
    ['Cursor', 'cursor-agent.cmd', CURSOR],
    ['Junie', 'junie.bat', JUNIE],
    ['npm', 'engine.cmd', forScript('node_modules\\engine\\bin\\engine.js')],
  ])(
    '%s without the files beside it says what to do, not which file is missing',
    (_name, file, text) => {
      const launcher = join(temp('windows-launcher-'), file);
      writeFileSync(launcher, text);
      expect(() => cliInvocation(launcher, ['acp'])).toThrow(
        `Station can’t start ${file} on Windows yet.`,
      );
    },
  );

  test('a native program and its arguments pass through unchanged', () => {
    expect(cliInvocation('/tools/engine', ['acp', 'a b'])).toEqual({
      command: '/tools/engine',
      args: ['acp', 'a b'],
    });
  });

  test.runIf(process.platform === 'win32')(
    'the launcher’s script really starts, with its arguments kept apart',
    () => {
      const dir = temp('windows-launcher-');
      mkdirSync(join(dir, 'node_modules', 'engine', 'bin'), {
        recursive: true,
      });
      writeFileSync(
        join(dir, 'node_modules', 'engine', 'bin', 'engine'),
        'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n',
      );
      const launcher = join(dir, 'engine.cmd');
      writeFileSync(launcher, forScript('node_modules\\engine\\bin\\engine'));
      const args = ['acp', 'a b', '&whoami'];
      const start = cliInvocation(launcher, args);
      expect(
        JSON.parse(
          execFileSync(start.command, start.args, {
            encoding: 'utf8',
            windowsHide: true,
          }),
        ),
      ).toEqual(args);
    },
  );
});
