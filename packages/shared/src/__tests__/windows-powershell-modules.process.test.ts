/**
 * Started from PowerShell 7, Station hands Windows PowerShell a module path
 * whose modules it cannot load. Station's own programs must still work there,
 * and with a module path that holds broken modules, while a permission that
 * really cannot be set or proven is still refused.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { installerInheritedEnv } from '../prebuilt-archive.js';
import {
  assertWindowsPathsTrusted,
  encodePowerShellCommand,
  ensureWindowsDirectoriesTrusted,
  WINDOWS_TRUST_COMMAND_TIMEOUT_MS,
  windowsSystemUtilityPath,
} from '../windows-path-trust.js';
import { windowsPowerShellProgram } from '../windows-system-utility.mjs';

const directories: string[] = [];
function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), 'station-ps-modules-'));
  directories.push(directory);
  return directory;
}
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('programs for Windows PowerShell', () => {
  const decoded = (program: string) =>
    Buffer.from(encodePowerShellCommand(program), 'base64').toString('utf16le');

  it('name the built-in modules before anything else runs', () => {
    const prefix = "$env:PSModulePath = $PSHOME + '\\Modules'; ";
    expect(windowsPowerShellProgram('Get-Date')).toBe(`${prefix}Get-Date`);
    expect(decoded('Get-Date')).toBe(`${prefix}Get-Date`);
  });

  it('give the installer that folder on Windows, whatever case it inherited', () => {
    const env = {
      SystemRoot: 'C:\\Windows',
      PSModulePath: 'a',
      psmodulepath: 'b',
      PATH: 'c',
    };
    expect(installerInheritedEnv(env, 'win32')).toEqual({
      SystemRoot: 'C:\\Windows',
      PATH: 'c',
      PSModulePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules',
    });
    expect(installerInheritedEnv(env, 'linux')).toEqual({
      SystemRoot: 'C:\\Windows',
      PATH: 'c',
    });
  });
});

describe.runIf(process.platform === 'win32')('on Windows', () => {
  /** Commands Station's programs use, by the built-in module they come from. */
  const commands = {
    'Microsoft.PowerShell.Security': "'Get-Acl', 'Set-Acl'",
    'Microsoft.PowerShell.Utility': "'New-Object', 'ConvertFrom-Json'",
    'Microsoft.PowerShell.Management': "'Join-Path', 'Test-Path', 'Get-Item'",
  };
  /** Modules that claim those commands and fail to load. */
  function brokenModules(): string {
    const root = temporary();
    for (const [name, exported] of Object.entries(commands)) {
      mkdirSync(join(root, name));
      writeFileSync(
        join(root, name, `${name}.psd1`),
        `@{ ModuleVersion = '99.0'; RootModule = 'missing.dll'; CmdletsToExport = @(${exported}) }`,
      );
    }
    return root;
  }
  const powershell7 = (): string => {
    const root = process.env.ProgramW6432 ?? process.env.ProgramFiles!;
    return [
      join(root, 'PowerShell', 'Modules'),
      join(root, 'PowerShell', '7', 'Modules'),
      process.env.PSModulePath ?? '',
    ].join(';');
  };

  function run(args: string[], modulePath: string) {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => name.toUpperCase() !== 'PSMODULEPATH',
      ),
    );
    return spawnSync(windowsSystemUtilityPath('powershell'), args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: WINDOWS_TRUST_COMMAND_TIMEOUT_MS,
      env: { ...env, PSModulePath: modulePath },
    });
  }
  /** For a failure's message: what the shell saw, and why the module failed. */
  const explain = (modulePath: string) =>
    run(
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        encodePowerShellCommand(
          '$PSVersionTable.PSVersion.ToString(); $PSHOME; $env:PSModulePath; try { Import-Module Microsoft.PowerShell.Security -ErrorAction Stop; (Get-Module Microsoft.PowerShell.Security).Path } catch { $_.Exception.ToString() }',
        ),
      ],
      modulePath,
    ).stdout;
  const trustRunner = (modulePath: string) => (_: string, args: string[]) =>
    run(args, modulePath);
  const reads =
    "$ErrorActionPreference = 'Stop'; (Get-Acl $PSHOME).GetType().Name";

  const paths: [name: string, make: () => string, breaksOthers: boolean][] = [
    ['as PowerShell 7 leaves it', powershell7, true],
    ['holding broken modules', brokenModules, true],
    [
      'naming no folder that exists',
      () => 'Z:\\station-no-such-modules',
      false,
    ],
  ];
  it.each(paths)(
    'protects a folder with a module path %s, and refuses a real failure',
    (_, make, breaksOthers) => {
      const modulePath = make();
      // These paths really break a program that does not set its own.
      const bare = run(
        ['-NoProfile', '-NonInteractive', '-Command', reads],
        modulePath,
      );
      if (breaksOthers) expect(bare.status, bare.stdout).not.toBe(0);

      const encoded = (program: string) =>
        run(
          [
            '-NoProfile',
            '-NonInteractive',
            '-EncodedCommand',
            encodePowerShellCommand(program),
          ],
          modulePath,
        );
      const read = encoded(reads);
      expect(read.status, `${read.stderr}\n${explain(modulePath)}`).toBe(0);
      expect(read.stdout.trim()).toBe('DirectorySecurity');

      const runner = trustRunner(modulePath);
      const folder = join(temporary(), 'private');
      ensureWindowsDirectoriesTrusted(runner, [folder]);
      const target = { kind: 'directory' as const, path: folder };
      expect(() => assertWindowsPathsTrusted(runner, [target])).not.toThrow();

      // Someone else is let in: the same check must now refuse.
      const path = Buffer.from(folder, 'utf8').toString('base64');
      const share = encoded(
        `$ErrorActionPreference = 'Stop'; $path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${path}')); $acl = Get-Acl -LiteralPath $path; $everyone = New-Object Security.Principal.SecurityIdentifier('S-1-1-0'); $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($everyone, 'Read', 'Allow'))); Set-Acl -LiteralPath $path -AclObject $acl`,
      );
      expect(share.status, share.stderr).toBe(0);
      expect(() => assertWindowsPathsTrusted(runner, [target])).toThrow(
        /ACL has unrelated entries/,
      );
      // A folder that cannot be made is refused, not reported as private.
      const blocked = join(temporary(), 'file');
      writeFileSync(blocked, '');
      expect(() =>
        ensureWindowsDirectoriesTrusted(runner, [join(blocked, 'child')]),
      ).toThrow(/ACL setup failed/);
    },
    300_000,
  );

  it('refuses when PowerShell cannot be started', () => {
    const missing = () =>
      spawnSync(join(temporary(), 'powershell.exe'), [], { encoding: 'utf8' });
    expect(() =>
      ensureWindowsDirectoriesTrusted(missing, [temporary()]),
    ).toThrow(/ACL setup failed/);
  });
});
