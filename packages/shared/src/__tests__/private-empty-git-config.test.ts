import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  ensurePrivateEmptyGitConfig,
  PrivateGitConfigError,
} from '../private-empty-git-config.js';
import {
  encodePowerShellCommand,
  windowsSystemUtilityPath,
} from '../windows-path-trust.js';

const windows = process.platform === 'win32';
const roots: string[] = [];
function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'station-private-git-config-'));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

// Authenticated Users, Users and Everyone: the principals that must never
// hold an entry on this file or its folder.
const BROAD_SIDS = ['S-1-5-11', 'S-1-5-32-545', 'S-1-1-0'];

function powershell(program: string): string {
  const result = spawnSync(
    windowsSystemUtilityPath('powershell'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      encodePowerShellCommand(program),
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 120_000 },
  );
  if (result.status !== 0)
    throw new Error(`powershell failed: ${result.stderr || result.status}`);
  return result.stdout.trim();
}

interface ObservedAcl {
  owner: string;
  protected: boolean;
  user: string;
  rules: Array<{ sid: string; rights: string; type: string }>;
}

/** The real ACL, read back from the disk as SIDs (no localized names). */
function observedAcl(path: string, directory: boolean): ObservedAcl {
  const accessor = directory ? '[IO.Directory]' : '[IO.File]';
  return JSON.parse(
    powershell(`
$acl = ${accessor}::GetAccessControl('${path.replaceAll("'", "''")}')
$rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | ForEach-Object { @{ sid = $_.IdentityReference.Value; rights = [string]$_.FileSystemRights; type = [string]$_.AccessControlType } })
@{
  owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
  protected = $acl.AreAccessRulesProtected
  user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  rules = $rules
} | ConvertTo-Json -Compress -Depth 4
`),
  ) as ObservedAcl;
}

function expectOwnerOnly(path: string, directory: boolean): ObservedAcl {
  const acl = observedAcl(path, directory);
  expect(acl.protected).toBe(true);
  expect(acl.owner).toBe(acl.user);
  for (const rule of acl.rules) expect(BROAD_SIDS).not.toContain(rule.sid);
  expect(acl.rules.map((rule) => rule.sid)).toEqual([acl.user]);
  expect(acl.rules[0]?.type).toBe('Allow');
  return acl;
}

function grantBroadWrite(path: string, directory: boolean): void {
  const grant = directory ? '(OI)(CI)(M)' : '(M)';
  for (const args of [
    [path, '/inheritance:e'],
    [path, '/grant', `*S-1-5-11:${grant}`, `*S-1-5-32-545:${grant}`],
  ]) {
    const result = spawnSync('icacls', args, {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (result.status !== 0)
      throw new Error(`icacls failed: ${result.stdout}${result.stderr}`);
  }
}

describe('a private empty git config', () => {
  test('is an empty regular file in a private folder, and the same file on every later use', () => {
    const directory = join(scratch(), 'security', 'git');
    const file = ensurePrivateEmptyGitConfig(directory);

    expect(file).toBe(join(directory, 'empty-gitconfig'));
    expect(readFileSync(file, 'utf8')).toBe('');
    expect(lstatSync(file).isFile()).toBe(true);
    const first = statSync(file);
    expect(ensurePrivateEmptyGitConfig(directory)).toBe(file);
    // A verified file is left alone, not replaced on each use.
    expect(statSync(file).ino).toBe(first.ino);
  });

  test.runIf(windows)(
    'on Windows carries a protected ACL with the current user alone, on the file and its folder',
    () => {
      const directory = join(scratch(), 'security', 'git');
      const file = ensurePrivateEmptyGitConfig(directory);

      const folderAcl = expectOwnerOnly(directory, true);
      const fileAcl = expectOwnerOnly(file, false);
      // Printed so the observed entries are on the record.
      console.log('ACL folder', JSON.stringify(folderAcl));
      console.log('ACL file', JSON.stringify(fileAcl));
    },
    120_000,
  );

  test.runIf(windows)(
    'on Windows a world-writable file and folder planted before use are hardened before git can use them',
    () => {
      const directory = join(scratch(), 'security', 'git');
      const file = ensurePrivateEmptyGitConfig(directory);
      grantBroadWrite(directory, true);
      grantBroadWrite(file, false);
      // The planted state really is open, so the test cannot pass vacuously.
      expect(observedAcl(file, false).rules.map((rule) => rule.sid)).toContain(
        'S-1-5-11',
      );

      const again = ensurePrivateEmptyGitConfig(directory);

      expect(again).toBe(file);
      expectOwnerOnly(directory, true);
      expectOwnerOnly(file, false);
      expect(readFileSync(file, 'utf8')).toBe('');
    },
    180_000,
  );

  test.runIf(windows)(
    'on Windows a file that cannot be verified refuses, so git is not run',
    () => {
      const directory = join(scratch(), 'security', 'git');
      ensurePrivateEmptyGitConfig(directory);
      // A trust program that reports failure for everything.
      const failing = () => ({ status: 1, stderr: 'refused' });
      expect(() =>
        ensurePrivateEmptyGitConfig(directory, { run: failing }),
      ).toThrow(PrivateGitConfigError);
    },
    120_000,
  );

  test('a file someone filled is replaced with an empty one, from scratch', () => {
    const directory = join(scratch(), 'security', 'git');
    const file = ensurePrivateEmptyGitConfig(directory);
    writeFileSync(file, '[core]\n  hooksPath = /elsewhere\n');

    expect(ensurePrivateEmptyGitConfig(directory)).toBe(file);

    expect(readFileSync(file, 'utf8')).toBe('');
  });

  test('a folder where the file should be is replaced by an empty regular file', () => {
    const directory = join(scratch(), 'security', 'git');
    const file = ensurePrivateEmptyGitConfig(directory);
    rmSync(file);
    mkdirSync(join(file, 'inside'), { recursive: true });

    ensurePrivateEmptyGitConfig(directory);

    expect(lstatSync(file).isFile()).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('');
  });

  test('a link in place of the private folder is removed, never followed', (ctx) => {
    const root = scratch();
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(
      join(elsewhere, 'empty-gitconfig'),
      '[core]\n  hooksPath = /x\n',
    );
    const directory = join(root, 'security', 'git');
    mkdirSync(join(root, 'security'));
    try {
      symlinkSync(elsewhere, directory, 'junction');
    } catch {
      ctx.skip('this host cannot make links');
      return;
    }

    const file = ensurePrivateEmptyGitConfig(directory);

    expect(lstatSync(directory).isSymbolicLink()).toBe(false);
    expect(lstatSync(directory).isDirectory()).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('');
    // What the link pointed at is untouched.
    expect(readFileSync(join(elsewhere, 'empty-gitconfig'), 'utf8')).toContain(
      'hooksPath',
    );
    expect(existsSync(file)).toBe(true);
  });

  test.skipIf(windows)(
    'on POSIX is 0700 and 0600 and owned by this user',
    () => {
      const directory = join(scratch(), 'security', 'git');
      const file = ensurePrivateEmptyGitConfig(directory);
      expect(statSync(directory).mode & 0o777).toBe(0o700);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(file).uid).toBe(process.getuid?.());
    },
  );

  test.skipIf(windows)(
    'on POSIX a group- or world-writable file is replaced before use',
    () => {
      const directory = join(scratch(), 'security', 'git');
      const file = ensurePrivateEmptyGitConfig(directory);
      writeFileSync(file, '');
      // chmod through the shell-free API: open the file up.
      spawnSync('chmod', ['666', file]);
      spawnSync('chmod', ['777', directory]);

      ensurePrivateEmptyGitConfig(directory);

      expect(statSync(directory).mode & 0o777).toBe(0o700);
      expect(statSync(file).mode & 0o777).toBe(0o600);
    },
  );
});
