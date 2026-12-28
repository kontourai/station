/**
 * The folder the installers work in. They start programs from it, so nobody
 * else may write into it or put another in its place, whatever TMPDIR or TEMP
 * names (install.sh, and install.ps1 on Windows with both PowerShells). And no
 * ordinary computer may be refused for it.
 */
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, test } from 'vitest';
import {
  windowsPowerShell7Path,
  windowsSystemUtilityPath,
} from '../../packages/shared/src/windows-system-utility.mjs';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  buildWindowsArchive,
  signWindowsManifest,
} from './fixtures/windows-archive.js';

const root = resolve(import.meta.dirname, '../..');
const makeTempDir = trackTempDirs();
/** How install.ps1 asks Windows for the place of its folder. */
const PLACE = "([Environment]::GetFolderPath('LocalApplicationData'))";
const literally = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
const refusal = (place: string, action = 'install') =>
  `Station can't ${action} safely: other accounts on this computer can change ${place}. Nothing was changed`;

function folder(path: string, mode: number): string {
  mkdirSync(path);
  chmodSync(path, mode);
  return path;
}

describe.skipIf(process.platform === 'win32')('install.sh', () => {
  /** Runs it until its folder is chosen, and tells which. */
  function place(
    from: string,
    lastResort = '/tmp',
    action = 'install',
    home?: string,
  ) {
    const at = realpathSync(makeTempDir('station-private-folder-'));
    const script = join(at, 'install.sh');
    const source = readFileSync(join(root, 'install.sh'), 'utf8');
    const loop = /^(for tmp_parent in .+) \/tmp; do$/m;
    expect(source).toMatch(loop);
    writeFileSync(
      script,
      source
        // A test can take the last resort away.
        .replace(loop, `$1 '${lastResort}'; do`)
        .replace(
          /^trap cleanup EXIT.*$/m,
          'printf "WORKS IN %s\\n" "$tmp_root"; rmdir "$tmp_root"; exit 0',
        ),
    );
    const { status, stdout, stderr } = spawnSync('sh', [script, action], {
      encoding: 'utf8',
      windowsHide: true,
      env: { PATH: process.env.PATH, HOME: home ?? at, TMPDIR: from },
    });
    return {
      status,
      stderr,
      folder: /^WORKS IN (.+)\/station-install\.\w+$/m.exec(stdout)?.[1],
    };
  }

  const TMP = realpathSync('/tmp');
  test.each([
    ['its own', (at: string) => folder(join(at, 'own'), 0o700), 'there'],
    [
      'with spaces and other letters',
      (at: string) => folder(join(at, 'Jürgen Ω 田中'), 0o755),
      'there',
    ],
    ['like /tmp', (at: string) => folder(join(at, 'all'), 0o1777), 'there'],
    ['open to all', (at: string) => folder(join(at, 'all'), 0o777), TMP],
    ['open to a group', (at: string) => folder(join(at, 'g'), 0o770), TMP],
    [
      'its own in an open one',
      (at: string) => folder(join(folder(join(at, 'all'), 0o777), 'o'), 0o700),
      TMP,
    ],
    ['not there', (at: string) => join(at, 'none'), TMP],
  ])('TMPDIR %s', (_name, make, expected) => {
    const from = make(realpathSync(makeTempDir('station-private-tmpdir-')));
    const { status, folder: where } = place(from);
    expect(status).toBe(0);
    expect(where).toBe(expected === 'there' ? from : expected);
  });

  test("this computer's own temporary folder and /tmp are fine", () => {
    // On a Mac below /var/folders, and handed over through a link (/var).
    expect(place(tmpdir()).folder).toBe(realpathSync(tmpdir()));
    expect(place('/tmp').folder).toBe(TMP);
    expect(place('').folder).toBe(TMP);
  });

  test('works where a link leads, not through the link', () => {
    const at = realpathSync(makeTempDir('station-private-tmpdir-'));
    const own = folder(join(at, 'own'), 0o700);
    symlinkSync(own, join(at, 'link'));
    expect(place(join(at, 'link')).folder).toBe(own);
  });

  test('installs nothing when no folder is safe, and names the open one', () => {
    const at = realpathSync(makeTempDir('station-private-tmpdir-'));
    const open = folder(join(at, 'all'), 0o777);
    const inside = folder(join(open, 'own'), 0o700);
    const { status, stderr, folder: where } = place(inside, inside);
    expect(status).toBe(1);
    expect(stderr.trim()).toBe(
      `Station install failed: ${refusal(open)}. To fix it, run this line, then the same command again:\n  mkdir -p -m 700 ~/station-tmp && export TMPDIR=~/station-tmp`,
    );
    expect(where).toBeUndefined();
    expect(readdirSync(inside)).toEqual([]);
    // The person's own choice is the one to name, and the action they asked for.
    const other = folder(join(at, 'other'), 0o777);
    expect(place(inside, other, 'uninstall').stderr).toContain(
      refusal(open, 'uninstall'),
    );
  });

  test.each([
    ['', 0o700],
    ["chmod go-w 'HOME' && ", 0o777],
  ])('the line it gives to copy helps: %s', (first, mode) => {
    const at = realpathSync(makeTempDir('station-private-tmpdir-'));
    const open = folder(join(at, 'all'), 0o777);
    const home = folder(join(at, "Sam's home"), mode);
    const { stderr } = place(open, open, 'install', home);
    const line = stderr.trimEnd().split('\n').at(-1)?.trim() ?? '';
    expect(line).toBe(
      `${first.replace('HOME', home.replace("'", "'\\''"))}mkdir -p -m 700 ~/station-tmp && export TMPDIR=~/station-tmp`,
    );
    const { stdout } = spawnSync('sh', ['-c', `${line}; printf %s "$TMPDIR"`], {
      encoding: 'utf8',
      windowsHide: true,
      env: { PATH: process.env.PATH, HOME: home },
    });
    expect(place(stdout, open, 'install', home).folder).toBe(
      join(home, 'station-tmp'),
    );
  });
});

/** What Windows' installer says instead, with the steps for `path`. */
const steps = (what: string, path: string, action: string, ...then: string[]) =>
  [
    `Station can't ${action} safely: ${what} ${path}. Nothing was changed. To fix it, then try again:`,
    `1. Open File Explorer, paste ${path} into the address bar and press Enter.`,
    ...then,
  ].join('\n');

describe.runIf(process.platform === 'win32').each([
  ['Windows PowerShell', windowsSystemUtilityPath('powershell')],
  ['PowerShell 7', windowsPowerShell7Path()],
])('install.ps1 with %s', (_shell, shell) => {
  const functions = readFileSync(
    join(root, 'packages/shared/src/installer/private-folder.ps1'),
    'utf8',
  );
  /**
   * The same program for somebody whose profile is `profile`: a test may not
   * write into the real one. Only a test's copy can be told that.
   */
  function livesIn(program: string, profile: string): string {
    expect(program.split('(Get-ProfileOfUser)')).toHaveLength(3);
    return profile
      ? program.replaceAll('(Get-ProfileOfUser)', `('${profile}')`)
      : program;
  }
  /** The installer's own functions, then `program`; tells what it says. */
  function ask(program: string, { profile = '', env = {} } = {}): string {
    const file = join(makeTempDir('station-private-program-'), 'ask.ps1');
    writeFileSync(
      file,
      `\uFEFFSet-StrictMode -Version 2.0\n$ErrorActionPreference = 'Stop'\n[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)\n${livesIn(functions, profile)}\n${program}\n`,
    );
    const { stdout, stderr } = spawnSync(
      shell,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file],
      {
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, ...env },
      },
    );
    expect(stderr).toBe('');
    return stdout.trim();
  }
  const icacls = (...args: string[]) =>
    expect(
      spawnSync(
        join(dirname(windowsSystemUtilityPath('whoami')), 'icacls.exe'),
        [...args, '/q'],
        { windowsHide: true },
      ).status,
    ).toBe(0);
  /** A folder that is this account's alone. */
  function own() {
    const at = realpathSync.native(makeTempDir('station-private-'));
    const me = spawnSync(
      windowsSystemUtilityPath('whoami'),
      ['/user', '/fo', 'csv', '/nh'],
      { encoding: 'utf8', windowsHide: true },
    ).stdout.match(/S-1-[\d-]+/)?.[0];
    icacls(at, '/inheritance:r', '/grant', `*${me}:(OI)(CI)F`);
    return at;
  }

  /** Rights as Windows writes them down; ME stands for this account. */
  const mayMove = (sddl: string, itself: boolean) =>
    ask(`
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$rights = New-Object Security.AccessControl.DirectorySecurity
$rights.SetSecurityDescriptorSddlForm('${sddl}'.Replace('ME', $me))
[bool](Find-OtherAccount $rights $${itself})`);
  const SETUP =
    'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464';
  const COLLEAGUE = 'S-1-5-21-1004336348-1177238915-682003330-1107';
  const FULL = '(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)';
  const READ = '0x1200a9';
  const MODIFY = '0x1301bf';

  test.each([
    [
      // Signed-in people may create folders there.
      'C:, as Windows sets it up',
      `O:${SETUP}D:PAI(A;;0x4;;;AU)(A;OICIIO;SDGXGWGR;;;AU)${FULL}(A;OICI;${READ};;;BU)`,
      false,
    ],
    [
      'C:\\Users',
      `O:SYD:PAI(A;OICI;${READ};;;WD)${FULL}(A;OICI;${READ};;;BU)`,
      true,
    ],
    ['a profile', `O:SYD:PAI${FULL}(A;OICI;FA;;;ME)`, true],
    [
      'app data',
      `O:MED:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;ME)(A;OICIID;${READ};;;AC)`,
      true,
    ],
    [
      'another drive, as it is formatted',
      `O:BAD:AI${FULL}(A;OICIIO;GA;;;CO)(A;OICI;${MODIFY};;;AU)(A;OICI;${READ};;;BU)`,
      false,
    ],
    [
      'read by another program, such as Codex',
      `O:SYD:PAI${FULL}(A;OICI;FA;;;ME)(A;OICI;${READ};;;${COLLEAGUE})`,
      true,
    ],
    [
      'whoever creates or owns something',
      `O:MED:PAI${FULL}(A;OICI;FA;;;CO)(A;OICI;FA;;;OW)`,
      true,
    ],
    ['refused to others', `O:MED:PAI(D;OICI;FA;;;${COLLEAGUE})${FULL}`, true],
  ])('goes on with ordinary rights: %s', (_name, sddl, itself) => {
    expect(mayMove(sddl, itself)).toBe('False');
  });

  test.each([
    ['all but the rights', `O:BAD:AI${FULL}(A;OICI;${MODIFY};;;AU)`],
    ['everything', `O:MED:PAI${FULL}(A;OICI;FA;;;WD)`],
    ['no list at all', 'O:MED:NO_ACCESS_CONTROL'],
    ['deleting what is inside', `O:MED:PAI${FULL}(A;;0x40;;;BU)`],
    ['deleting it', `O:MED:PAI${FULL}(A;;SD;;;BU)`],
    ['changing the rights', `O:MED:PAI${FULL}(A;;WD;;;BU)`],
    ['taking it over', `O:MED:PAI${FULL}(A;;WO;;;BU)`],
    ["somebody else's", `O:${COLLEAGUE}D:PAI${FULL}(A;OICI;FA;;;ME)`],
  ])('stops for what lets others move it: %s', (_name, sddl) => {
    expect(mayMove(sddl, true)).toBe('True');
  });

  test("the installer's place is this account's app data, and that is fine", () => {
    // Only reads: nothing is made in the real profile.
    const profile = ask('Get-ProfileOfUser');
    const said = ask(
      `$place = ${PLACE}\n"$place [$(Find-ChangeableFolder $place)]"`,
      {
        env: { USERPROFILE: profile },
      },
    );
    expect(said).toBe(`${join(profile, 'AppData', 'Local')} []`);
  });

  test('what is around the profile matters only to what lies outside of it', () => {
    const around = own();
    const profile = join(around, 'me');
    const [local, beside] = [join(profile, 'local'), join(around, 'beside')];
    for (const path of [profile, local, beside]) mkdirSync(path);
    for (const path of [profile, beside]) icacls(path, '/inheritance:d');
    icacls(around, '/grant', '*S-1-5-32-546:(F)');
    const find = (path: string) =>
      ask(`Find-ChangeableFolder '${path}'`, { profile });
    expect(find(local)).toBe('');
    expect(find(beside)).toBe(around);
    // Told by Windows' list alone: for the real user this is no profile.
    expect(ask(`Find-ChangeableFolder '${local}'`)).toBe(around);
    // A link out of the profile, and an open folder inside of it.
    symlinkSync(beside, join(profile, 'link'), 'junction');
    expect(find(join(profile, 'link'))).toBe(around);
    icacls(profile, '/grant', '*S-1-5-32-546:(M)');
    expect(find(local)).toBe(profile);
  });

  test('Windows moves no folder in which a file is held open', () => {
    // So the ones around a profile are held while somebody is signed in.
    const around = join(own(), 'around');
    const profile = join(around, 'profile');
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, 'NTUSER.DAT'), 'x');
    const said = ask(`
$held = [IO.File]::Open('${join(profile, 'NTUSER.DAT')}', 'Open', 'ReadWrite', 'None')
foreach ($folder in '${profile}', '${around}') {
  try { [IO.Directory]::Move($folder, $folder + '-away'); 'moved' } catch { 'stayed' }
}
$held.Dispose()
[IO.Directory]::Move('${around}', '${around}-away'); 'moved'`);
    expect(said.split(/\s+/)).toEqual(['stayed', 'stayed', 'moved']);
  });

  test('looks at every folder above, and names the open one', () => {
    const at = own();
    const inside = join(at, 'inside');
    mkdirSync(inside);
    const find = () => ask(`Find-ChangeableFolder '${inside}'`);
    icacls(at, '/grant', '*S-1-5-32-546:(OI)(CI)(RX)');
    // What is above the test's own folder is this computer's.
    expect([at, inside]).not.toContain(find());
    icacls(at, '/grant', '*S-1-5-32-546:(M)');
    // Closed itself, and still to be moved away with the one around it.
    icacls(inside, '/inheritance:r', '/remove', '*S-1-5-32-546');
    expect(find()).toBe(at);
  });

  test('makes one that is closed from the start, whatever the names around it', () => {
    const at = own();
    const parent = join(at, 'Jürgen Ω 田中');
    mkdirSync(parent);
    const said = ask(
      `
$folder = New-PrivateFolder '${parent}'
[IO.File]::WriteAllText((Join-Path $folder 'x.txt'), 'x')
Test-RestrictedToUser $folder
$folder.StartsWith('${parent}\\station-install.')`,
      { profile: at },
    );
    expect(said.split(/\s+/)).toEqual(['True', 'True']);
    expect(readdirSync(parent)).toHaveLength(1);
  });

  test('lets Windows and administrators into the folder of an update, and nobody else', () => {
    const at = own();
    const said = ask(
      `
$folder = New-PrivateFolder '${at}' 'update'
$rights = Get-FolderRights $folder
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
"$($rights.AreAccessRulesProtected) $($rights.GetOwner([Security.Principal.SecurityIdentifier]).Value -eq $me)"
$rights.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | ForEach-Object { "$($_.IdentityReference.Value.Replace($me, 'ME')) $($_.AccessControlType) $($_.FileSystemRights)" }`,
      { profile: at },
    );
    expect(said.split(/\r?\n/).sort()).toEqual([
      'ME Allow FullControl',
      'S-1-5-18 Allow FullControl',
      'S-1-5-32-544 Allow FullControl',
      'True True',
    ]);
  });

  test('takes the profile itself when others can change the app data', () => {
    const at = own();
    const data = join(at, 'AppData');
    const local = join(data, 'Local');
    mkdirSync(local, { recursive: true });
    icacls(data, '/grant', '*S-1-5-32-546:(OI)(CI)(M)');
    const make = (place: string) =>
      ask(
        `$folder = New-PrivateFolder '${place}'; "$(Test-RestrictedToUser $folder) $folder"`,
        { profile: at },
      );
    // The second: no such folder, as on a drive that is away.
    for (const place of [local, join(at, 'none')]) {
      const [closed, folder] = make(place).split(/ (.+)/);
      expect(closed).toBe('True');
      expect(dirname(folder)).toBe(at);
    }
    expect(readdirSync(local)).toEqual([]);
  });

  test('works where a link leads, so that nobody can lead it elsewhere', () => {
    // As when C:\Users is a link to another drive: others can replace the link.
    const around = own();
    const [real, users] = [join(around, 'real'), join(around, 'users')];
    mkdirSync(join(real, 'me', 'local'), { recursive: true });
    symlinkSync(real, users, 'junction');
    icacls(join(real, 'me'), '/inheritance:d');
    icacls(around, '/grant', '*S-1-5-32-546:(M)');
    const make = (place: string) =>
      ask(
        `try { New-PrivateFolder '${place}' } catch { $_.Exception.Message }`,
        { profile: join(users, 'me') },
      );
    const folder = make(join(users, 'me', 'local'));
    expect(dirname(folder)).toBe(join(real, 'me', 'local'));
    // The app data as a link of its own, to a place that others can change:
    // then it is the profile, by its real name as well.
    mkdirSync(join(around, 'open'));
    symlinkSync(join(around, 'open'), join(real, 'me', 'link'), 'junction');
    expect(dirname(make(join(users, 'me', 'link')))).toBe(join(real, 'me'));
    expect(readdirSync(join(around, 'open'))).toEqual([]);
  });

  test('says so when links go round in a circle', () => {
    const at = own();
    const link = join(at, 'link');
    symlinkSync(link, link, 'junction');
    expect(
      ask(`try { Get-RealPlace '${link}' } catch { $_.Exception.Message }`, {
        profile: at,
      }),
    ).toBe(`${link} goes through too many links`);
  });

  test('takes the profile when making a folder in the app data fails', () => {
    const at = own();
    const local = join(at, 'local');
    mkdirSync(local);
    // An administrator's session may write even where it is denied, so the
    // failure comes from a stand-in for the last step.
    const make = (failures: number) =>
      ask(
        `$script:left = ${failures}
        function Test-OnlyFor { if ($script:left-- -gt 0) { throw 'no room' }; $true }
        try { New-PrivateFolder '${local}' } catch { $_.Exception.Message }`,
        { profile: at },
      );
    expect(dirname(make(1))).toBe(at);
    expect(make(2)).toBe(
      `Station can't install safely: it couldn't make a folder in ${at}. Nothing was changed. Restart the computer and try again. Windows said: no room`,
    );
  });

  test('makes nothing in an open one', () => {
    const at = own();
    icacls(at, '/grant', '*S-1-5-32-546:(M)');
    expect(
      ask(`try { New-PrivateFolder '${at}' } catch { $_.Exception.Message }`, {
        profile: at,
      }),
    ).toMatch(
      new RegExp(
        `^Station can't install safely: (.+) can change ${literally(at)}\\. .+\\n3\\. Choose \\1, then Remove, then OK\\.$`,
        's',
      ),
    );
    expect(readdirSync(at)).toEqual([]);
  });

  test('says what helps: whose entry it is, where it comes from, and who owns the folder', () => {
    const at = own();
    const deep = join(at, 'one', 'two');
    mkdirSync(deep, { recursive: true });
    const say = () =>
      ask(
        `try { New-PrivateFolder '${deep}' 'update' } catch { $_.Exception.Message }`,
        { profile: join(at, 'one') },
      );
    const gone = 'S-1-5-21-1004336348-1177238915-682003330-1107';
    // icacls refuses an account that is gone.
    ask(
      `$at = '${join(at, 'one')}'
      $acl = Get-FolderRights $at
      $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier '${gone}'), 'Modify', 'ContainerInherit, ObjectInherit', 'None', 'Allow')))
      if ($PSVersionTable.PSVersion.Major -ge 6) { [IO.FileSystemAclExtensions]::SetAccessControl((New-Object IO.DirectoryInfo $at), $acl) }
      else { [IO.Directory]::SetAccessControl($at, $acl) }`,
      { profile: at },
    );
    expect(say()).toBe(
      steps(
        `${gone} (an account that is gone) can change`,
        join(at, 'one'),
        'update',
        '2. Right-click an empty spot and choose Properties, then Security, then Edit.',
        `3. Choose ${gone} (an account that is gone), then Remove, then OK.`,
      ),
    );
    icacls(join(at, 'one'), '/reset');
    icacls(join(at, 'one'), '/setowner', '*S-1-1-0');
    expect(say()).toMatch(
      / owns .+\n3\. Next to Owner choose Change, type your Windows user name, then choose OK twice\.$/s,
    );
    icacls(join(at, 'one'), '/setowner', '*S-1-5-32-544');
    expect(say()).toMatch(/\\one\\two\\station-update\.[0-9a-f]{8}$/);
    // It came from around the profile, so it can't simply be removed there.
    icacls(at, '/grant', '*S-1-5-32-546:(OI)(CI)(M)');
    expect(say()).toMatch(
      /then Advanced\.\n3\. Choose Disable inheritance, then Convert\.\n4\. Choose .+, then Remove, then OK\.$/,
    );
  });

  /** install.ps1, or a copy that makes its folder in `<profile>\base`. */
  function installer(profile = ''): string {
    const source = livesIn(
      readFileSync(join(root, 'install.ps1'), 'utf8'),
      profile,
    );
    expect(source.split(PLACE)).toHaveLength(2);
    return profile
      ? source.replace(PLACE, `'${join(profile, 'base')}'`)
      : source;
  }

  test('installs, updates, stops without harm, and uninstalls with the data only when it is this person’s', () => {
    const at = own();
    const base = join(at, 'base');
    mkdirSync(base);
    const script = join(at, 'install.ps1');
    writeFileSync(script, installer(at));
    const pair = generateKeyPairSync('ed25519');
    const key = join(at, 'test-key.pem');
    writeFileSync(
      key,
      pair.publicKey.export({ format: 'pem', type: 'spki' }) as string,
    );
    const run = (action: string[], manifest: Record<string, string> = {}) =>
      spawnSync(
        shell,
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          script,
          ...action,
        ],
        {
          encoding: 'utf8',
          windowsHide: true,
          env: {
            ...process.env,
            USERPROFILE: at,
            STATION_ROOT: join(at, 'root'),
            STATION_HOME: join(at, 'root', 'instances', 'nightly'),
            STATION_BIN_DIR: join(at, 'bin'),
            STATION_CHANNEL: 'nightly',
            STATION_INSTALL_NO_START: '1',
            STATION_INSTALL_MANIFEST_PUBLIC_KEY_URL: pathToFileURL(key).href,
            STATION_INSTALL_ALLOW_INSECURE_TEST_URLS: '1',
            ...manifest,
          },
        },
      );
    const install = (version: string) =>
      run(['install'], {
        STATION_INSTALL_PUBLIC_MANIFEST_URL: signWindowsManifest(
          at,
          buildWindowsArchive(at, version),
          pair.privateKey,
          'station-portable-nightly-2026-09',
          { name: `manifest-${version}.json` },
        ),
      });
    /** The installed version, and that its own command runs. */
    const installed = () => {
      const run = spawnSync(
        process.env.ComSpec ?? 'cmd.exe',
        ['/d', '/c', join(at, 'bin', 'station-nightly.cmd'), '--version'],
        {
          encoding: 'utf8',
          windowsHide: true,
          env: { ...process.env, USERPROFILE: at },
        },
      );
      expect(run.status, run.stderr).toBe(0);
      return basename(
        realpathSync.native(join(at, 'root', 'installs', 'nightly', 'current')),
      );
    };
    for (const version of ['0.7.0-nightly.12', '0.7.0-nightly.13']) {
      const run = install(version);
      expect(run.status, run.stderr).toBe(0);
      expect(installed()).toBe(version);
      expect(readdirSync(base)).toEqual([]);
    }
    // Others can change the app data: it works in the profile instead.
    const left = () =>
      readdirSync(at).filter((name) => name.startsWith('station-install.'));
    icacls(base, '/grant', '*S-1-5-32-546:(M)');
    const elsewhere = install('0.7.0-nightly.14');
    expect(elsewhere.status, elsewhere.stderr).toBe(0);
    expect(installed()).toBe('0.7.0-nightly.14');
    expect([...left(), ...readdirSync(base)]).toEqual([]);
    // They can change the profile as well: it stops without harm.
    icacls(at, '/grant', '*S-1-5-32-546:(M)');
    const stopped = install('0.7.0-nightly.15');
    expect(stopped.status).toBe(1);
    expect(stopped.stderr).toMatch(
      /^Station install failed: Station can't install safely: .+ can change /m,
    );
    expect(stopped.stderr).toContain(` can change ${at}. Nothing was changed.`);
    expect(installed()).toBe('0.7.0-nightly.14');
    expect([...left(), ...readdirSync(base)]).toEqual([]);
    for (const path of [base, at]) icacls(path, '/remove', '*S-1-5-32-546');

    // Uninstalling with "delete my data": only what Windows calls this person's.
    const home = join(at, 'root', 'instances', 'nightly');
    const chats = join(home, 'chats.txt');
    writeFileSync(chats, 'mine');
    const giveTo = (account: 'me' | 'guest' | 'everyone') =>
      ask(`
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$guest = New-Object Security.Principal.SecurityIdentifier ($me.Value -replace '-[0-9]+$', '-501')
$everyone = New-Object Security.Principal.SecurityIdentifier 'S-1-1-0'
$rights = New-Object Security.AccessControl.DirectorySecurity
$rights.SetOwner($${account})
$info = New-Object IO.DirectoryInfo '${home}'
if ($PSVersionTable.PSVersion.Major -lt 6) { $info.SetAccessControl($rights) }
else { [IO.FileSystemAclExtensions]::SetAccessControl($info, $rights) }`);
    for (const [account, whose] of [
      ['guest', /the data folder .+ belongs to /],
      ['everyone', /Station can't tell whose folder /],
    ] as const) {
      giveTo(account);
      const kept = run(['uninstall', '-PurgeData']);
      expect(kept.status).toBe(1);
      expect(kept.stderr).toMatch(whose);
      expect(kept.stderr).toContain('your data was not deleted');
      expect(readFileSync(chats, 'utf8')).toBe('mine');
      expect(installed()).toBe('0.7.0-nightly.14');
    }
    giveTo('me');
    const gone = run(['uninstall', '-PurgeData']);
    expect(gone.status, gone.stderr).toBe(0);
    expect(existsSync(home)).toBe(false);
    expect(existsSync(join(at, 'root', 'installs', 'nightly'))).toBe(false);
    expect(readdirSync(base)).toEqual([]);
  });

  // The installer itself, with a stand-in for Node.js that tells what it was
  // given. Its real place is the profile, so that only where nobody lives.
  test.each([
    ['in a place of the test', false],
    ...(process.env.GITHUB_ACTIONS === 'true'
      ? ([['in the real profile', true]] as const)
      : []),
  ] as const)('starts nothing from where TEMP leads: %s', (_where, real) => {
    const at = own();
    const [open, bin, base] = ['open', 'bin', 'base'].map((name) => {
      mkdirSync(join(at, name));
      return join(at, name);
    });
    icacls(open, '/grant', '*S-1-5-32-546:(OI)(CI)(M)');
    writeFileSync(
      join(bin, 'node.cmd'),
      '@if "%~1"=="-p" (echo 24.0.0) else (echo STARTED %~1)\r\n',
    );
    const script = join(at, 'install.ps1');
    writeFileSync(script, installer(real ? undefined : at));
    const run = spawnSync(
      shell,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
      {
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          // One name for it: beside `PATH`, Windows ignores `Path`.
          ...Object.fromEntries(
            Object.keys(process.env)
              .filter((name) => name.toUpperCase() === 'PATH')
              .map((name) => [name, `${bin}${delimiter}${process.env[name]}`]),
          ),
          TEMP: open,
          TMP: open,
          STATION_ROOT: join(at, 'station'),
          STATION_HOME: join(at, 'home'),
        },
      },
    );
    const started = /STARTED (.+)/.exec(run.stdout)?.[1].trim() ?? '';
    const place = real ? ask(PLACE) : base;
    expect(started, run.stderr).toMatch(
      /\\station-install\.[0-9a-f]{8}\\station-installer-core\.cjs$/,
    );
    expect(started.startsWith(`${place}\\station-install.`)).toBe(true);
    // Nothing in the open one, and nothing left behind in its own.
    expect(readdirSync(open)).toEqual([]);
    expect(readdirSync(base)).toEqual([]);
  });
});
