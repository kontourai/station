import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, toNamespacedPath } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { onDataFolderWait } from '../data-folder-wait.js';
import { askWindowsFolder } from '../installer/whose-folder.js';
import { createStationHomeUpdateBackup } from '../station-home-archive.js';
import {
  admitRemoval,
  askWhoseDataFolder,
  closeStationHomeSync,
  closeToOthers,
  createLockedFoldersSync,
  createPrivateDirectorySync,
  forgetDeepLookSync,
  LOCKED_FOLDERS,
  lookAtStationHomeSync,
  refuseDriveWithoutRights,
  requireClosedToOthers,
} from '../station-home-folder.js';
import {
  isLeftAlone,
  realPath,
  STATION_HOME_MARK,
} from '../station-home-place.js';
import {
  ensureStationHomeSchemaSync,
  STATION_HOME_SCHEMA_FILE,
  STATION_HOME_SCHEMA_VERSION,
} from '../station-home-schema.js';
import {
  restoreStationHomeUpdateBackup,
  stationHomeStateFingerprint,
} from '../station-home-update-restore.js';
import {
  closeWindowsPath,
  openWindowsPrivateFile,
  takeWindowsOwnership,
  verifyWindowsPrivateTree,
  windowsAccountNumber,
  windowsOwner,
  windowsPathAccess,
  windowsVolumeKeepsRights,
} from '../windows-file-security.js';
import {
  encodePowerShellCommand,
  runWindowsTrustCommand,
  windowsSystemUtilityPath,
} from '../windows-path-trust.js';
import {
  lockWindowsFile,
  standBetweenWindows,
} from './fixtures/windows-functions.js';

const makeTempDir = trackTempDirs();

/** For this one path Windows refuses to write back a list. */
let refusedFor: string | undefined;
/** And this one Windows doesn't open at all. */
let shutFor: string | undefined;
if (process.platform === 'win32')
  standBetweenWindows({
    CreateFileW:
      (real) =>
      (...args) =>
        args[0] === (shutFor && toNamespacedPath(shutFor)) ? -1 : real(...args),
    SetFileSecurityW:
      (real) =>
      (...args) =>
        args[0] === (refusedFor && toNamespacedPath(refusedFor))
          ? 0
          : real(...args),
  });
afterEach(() => {
  refusedFor = undefined;
  shutFor = undefined;
});

describe.runIf(process.platform === 'win32')(
  "Station's data folder on Windows",
  () => {
    const icacls = (...args: string[]) =>
      execFileSync(
        join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe'),
        [...args, '/q'],
        { windowsHide: true },
      );
    /** As a program that gives other accounts a look at the whole profile. */
    const admit = (path: string, rights = '(OI)(CI)(RX)') =>
      icacls(path, '/grant', `*S-1-5-32-546:${rights}`);
    /** False also for a path that isn't there, so that no test passes by it. */
    const others = (path: string) => {
      expect(existsSync(path)).toBe(true);
      return windowsPathAccess(path).others;
    };
    /** A home from before, which another account can read. */
    function home() {
      const root = join(makeTempDir('station-home-windows-'), 'home');
      mkdirSync(root);
      const files = [
        'instances.json',
        join('config', 'providers.json'),
        join('security', 'key.json'),
        join('data', 'orchestration.sqlite'),
        join('project-library', 'project', 'notes', 'a.txt'),
        join('logs', 'server', 'today.ndjson'),
        join('tmp', 'session-tmp', 'chat', 'picture.png'),
      ].map((name) => join(root, name));
      for (const file of files) {
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, 'data');
      }
      return { root, files };
    }

    test('closes one from before, with everything in it', () => {
      const { root, files } = home();
      admit(root);
      expect(files.every(others)).toBe(true);
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      expect([root, ...files].filter(others)).toEqual([]);
      expect(readFileSync(files[0], 'utf8')).toBe('data');
      writeFileSync(join(root, 'new.txt'), 'new');
      expect(others(join(root, 'new.txt'))).toBe(false);
    });

    test('keeps keys and the Library closed when another program opens the folder again', () => {
      const { root, files } = home();
      closeStationHomeSync(root);
      admit(root);
      const open = files.filter(others).map((file) => file.slice(root.length));
      expect(open.some((file) => file.startsWith('\\logs'))).toBe(true);
      for (const name of LOCKED_FOLDERS)
        expect(open.filter((file) => file.startsWith(`\\${name}`))).toEqual([]);
      const added = join(root, 'project-library', 'project', 'b.txt');
      writeFileSync(added, 'new');
      expect(others(added)).toBe(false);
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      expect(files.filter(others)).toEqual([]);
    });

    test('closes what has rights of its own: a key file, the chats and a moved file', () => {
      const { root, files } = home();
      closeStationHomeSync(root);
      const own = [files[0], files[1], files[3]];
      for (const file of own) {
        icacls(file, '/inheritance:d');
        admit(file, '(R)');
      }
      expect(own.every(others)).toBe(true);
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      expect(own.filter(others)).toEqual([]);
    });

    test('closes a folder with a list of its own deep in the Library, not one of an engine', () => {
      const { root } = home();
      const own = join(root, 'project-library', 'project', 'notes');
      const engine = join(root, 'app-homes', 'codex', 'helper');
      mkdirSync(engine, { recursive: true });
      for (const folder of [own, engine]) {
        icacls(folder, '/inheritance:d');
        admit(folder, '(OI)(CI)(M)');
      }
      admit(root);
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      expect(others(own)).toBe(false);
      expect(others(join(own, 'a.txt'))).toBe(false);
      expect(others(engine)).toBe(true);
    });

    test('leaves the chats alone where `data` is a link', () => {
      const { root } = home();
      const elsewhere = join(root, '..', 'elsewhere');
      mkdirSync(elsewhere);
      const chats = join(elsewhere, 'orchestration.sqlite');
      writeFileSync(chats, 'data');
      admit(elsewhere);
      rmSync(join(root, 'data'), { recursive: true });
      symlinkSync(elsewhere, join(root, 'data'), 'junction');
      closeStationHomeSync(root);
      expect(others(chats)).toBe(true);
    });

    test('a link to an open folder does not count as closed', () => {
      const { root } = home();
      const elsewhere = join(root, '..', 'elsewhere');
      createPrivateDirectorySync(elsewhere);
      const link = join(root, 'link');
      symlinkSync(elsewhere, link, 'junction');
      expect(closeToOthers(link)).toBe(true);
      admit(elsewhere);
      expect(closeToOthers(link)).toBe(false);
      expect(others(elsewhere)).toBe(true);
    });

    test('copies nothing where no private folder can be made', () => {
      const { root } = home();
      // A file in the way: Windows makes no folder below it.
      const below = join(root, 'instances.json', 'copy');
      expect(() =>
        createPrivateDirectorySync(below, { forKeys: true }),
      ).toThrow(
        `Station couldn't make a private folder at ${below}, so it copied nothing there.`,
      );
    });

    test('a restored folder is closed however its name is spelled', () => {
      const root = join(makeTempDir('station-home-windows-'), 'home');
      mkdirSync(root);
      admit(root);
      createLockedFoldersSync(root, ['Config', 'data']);
      expect(others(join(root, 'Config'))).toBe(false);
      expect(existsSync(join(root, 'data'))).toBe(false);
      expect(existsSync(join(root, 'security'))).toBe(false);
    });

    test("leaves a running chat's temporary folder the right somebody gave it there", () => {
      const { root } = home();
      closeStationHomeSync(root);
      const chat = join(root, 'tmp', 'session-tmp', 'chat');
      admit(chat, '(OI)(CI)(M)');
      closeStationHomeSync(root);
      admit(root);
      closeStationHomeSync(root);
      expect(others(chat)).toBe(true);
      expect(others(join(root, 'tmp', 'session-tmp'))).toBe(false);
    });

    test("a new home's Library stays closed from its first file on", () => {
      const root = join(makeTempDir('station-home-windows-'), 'home');
      ensureStationHomeSchemaSync(root);
      createLockedFoldersSync(root);
      admit(root);
      const file = join(root, 'project-library', 'project', 'first.txt');
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, 'data');
      expect(others(root)).toBe(true);
      expect(others(file)).toBe(false);
    });

    test('a link in the place of a locked folder is judged by where it leads, and that is left alone', () => {
      const { root } = home();
      const elsewhere = join(root, '..', 'elsewhere');
      createPrivateDirectorySync(elsewhere);
      rmSync(join(root, 'config'), { recursive: true });
      symlinkSync(elsewhere, join(root, 'config'), 'junction');
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      admit(elsewhere);
      const told = { state: 'open', reason: 'refused', path: elsewhere };
      expect(closeStationHomeSync(root)).toEqual(told);
      expect(closeStationHomeSync(root, { running: true })).toEqual(told);
      expect(others(elsewhere)).toBe(true);
      expect(others(join(root, 'security'))).toBe(false);
    });

    const powershell = (program: string) =>
      String(
        execFileSync(
          windowsSystemUtilityPath('powershell'),
          [
            '-NoProfile',
            '-NonInteractive',
            '-EncodedCommand',
            encodePowerShellCommand(program),
          ],
          { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
        ),
      ).trim();
    /** Nobody Windows knows here, as from before it was installed anew. */
    const GONE = 'S-1-5-21-111111111-222222222-333333333-1001';
    /** Windows' own guest account: real on every computer. Only as an owner. */
    const guest = () => windowsAccountNumber().replace(/-\d+$/, '-501');
    /** With all that is inside. `icacls` refuses an owner it doesn't know. */
    const giveTo = (account: string, path: string) =>
      powershell(`$ErrorActionPreference = 'Stop'
$owner = New-Object Security.Principal.SecurityIdentifier '${account}'
foreach ($item in @(Get-Item -Force -LiteralPath '${path}') + @(Get-ChildItem -Force -Recurse -LiteralPath '${path}')) {
  $acl = $item.GetAccessControl('Access'); $acl.SetOwner($owner); $item.SetAccessControl($acl)
}`);
    /** Every owner and every right, as Windows writes them down. */
    const rightsOf = (path: string) =>
      powershell(`foreach ($item in @(Get-Item -Force -LiteralPath '${path}') + @(Get-ChildItem -Force -Recurse -LiteralPath '${path}' | Sort-Object FullName)) {
  $item.FullName + ' ' + $item.GetAccessControl('Owner,Access').GetSecurityDescriptorSddlForm('Owner,Access')
}`);

    test('makes its own, with all that is inside, what nobody owns any more', () => {
      const { root, files } = home();
      giveTo(GONE, root);
      expect(windowsOwner(files[4])).toEqual({ kind: 'gone' });
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      for (const path of [root, ...files])
        expect(windowsPathAccess(path)).toMatchObject({
          others: false,
          owner: { kind: 'mine' },
        });
      expect(readFileSync(files[4], 'utf8')).toBe('data');
    });

    test("the places at the bottom change nothing that is a real other account's", () => {
      const { root, files } = home();
      giveTo(guest(), root);
      const before = rightsOf(root);
      expect(closeToOthers(files[1])).toBe(false);
      expect(() => askWhoseDataFolder(root)).toThrow(
        /^STATION_HOME_NOT_YOURS: The data folder .+ belongs to .+\\.+Nothing was changed\./,
      );
      // The places at the bottom, for a caller that forgot to ask.
      const refused = 'Station changed nothing there';
      expect(() => closeWindowsPath(files[0], 'file')).toThrow(refused);
      expect(() => closeWindowsPath(root, 'directory', true)).toThrow(refused);
      expect(() => takeWindowsOwnership(files[0])).toThrow(refused);
      expect(() => openWindowsPrivateFile(files[0], 'append')).toThrow(
        'Windows private file is not current-user',
      );
      expect(rightsOf(root)).toBe(before);
    });

    /** With a chat in it, as a Station leaves it. */
    function withData() {
      const made = home();
      writeFileSync(join(made.root, STATION_HOME_MARK), '{"version":1}');
      return made;
    }

    test("goes on in somebody else's folder with data in it, and changes nothing there", () => {
      const { root, files } = withData();
      giveTo(guest(), root);
      const before = rightsOf(root);
      expect(() => askWhoseDataFolder(root)).not.toThrow();
      const told = {
        state: 'open',
        reason: 'someone',
        path: root,
        name: expect.stringContaining('\\'),
      };
      expect(closeStationHomeSync(root)).toEqual(told);
      expect(closeStationHomeSync(root, { running: true })).toEqual(told);
      expect(lookAtStationHomeSync(root)).toEqual(told);
      // A key is saved there as before.
      expect(() => requireClosedToOthers(files[1])).not.toThrow();
      expect(rightsOf(root)).toBe(before);
    });

    test("a command that names somebody else's folder leaves it alone from the first question on", () => {
      const { root } = withData();
      const service = join(root, 'service');
      mkdirSync(service);
      giveTo(guest(), root);
      const before = rightsOf(root);
      expect(isLeftAlone(service)).toBe(false);
      askWhoseDataFolder(root);
      expect(isLeftAlone(service)).toBe(true);
      expect(rightsOf(root)).toBe(before);
    });

    const network = (path: string) =>
      `\\\\localhost\\${path[0]}$${path.slice(2)}`;
    const reachable = existsSync(
      network(process.env.SystemRoot ?? 'C:\\Windows'),
    );

    test('the installer, which has no native part, gets the same answers', () => {
      const { root } = withData();
      const ask = (at = root) => askWindowsFolder(at, realPath(at) ?? '');
      giveTo(windowsAccountNumber(), root);
      expect(ask()).toEqual({ owner: 'mine', keepsRights: true });
      giveTo(GONE, root);
      expect(ask()).toEqual({ owner: 'nobody', keepsRights: true });
      icacls(root, '/setowner', '*S-1-5-32-544');
      expect(ask()).toEqual({ owner: 'nobody', keepsRights: true });
      giveTo('S-1-1-0', root);
      expect(ask()).toEqual({ owner: 'someone', keepsRights: true });
      giveTo(guest(), root);
      expect(ask()).toEqual({
        owner: 'someone',
        name: expect.stringContaining('\\'),
        keepsRights: true,
      });
      expect(ask(join(root, 'not-there'))).toEqual({
        owner: 'unsure',
        keepsRights: true,
      });
      // Whatever becomes of the text on its way: Windows' answer stays.
      const changed = askWindowsFolder(
        root,
        realPath(root) ?? '',
        (...run) => ({
          ...runWindowsTrustCommand(...run),
          stdout: '{"owner":"mine","keepsRights":true}',
        }),
      );
      expect(changed.owner).toBe('someone');
    });

    test('"Everyone", as on a simple drive, is nobody\'s name', () => {
      const { root } = withData();
      giveTo('S-1-1-0', root);
      expect(windowsOwner(root)).toEqual({ kind: 'someone' });
      expect(() => admitRemoval(root)).toThrow("can't tell whose");
    });

    test.each(['someone', 'network'] as const)(
      "an update's copy and its way back work in a folder that is left alone: %s",
      (where) => {
        if (where === 'network' && !reachable) return;
        const { root } = withData();
        const at = where === 'network' ? network(root) : root;
        const config = join(root, 'config');
        const key = join(config, 'providers.json');
        const made = realpathSync(makeTempDir('station-update-copy-'));
        const backupDir = join(made, '0f8fad5b-d9cb-469f-a165-70867728950e');
        writeFileSync(
          join(root, STATION_HOME_MARK),
          JSON.stringify({ version: STATION_HOME_SCHEMA_VERSION }),
        );
        // No database: these are made up, and a copy reads real ones.
        rmSync(join(root, 'data'), { recursive: true });
        admit(root);
        if (where === 'someone') giveTo(guest(), root);
        askWhoseDataFolder(at);
        const owner = windowsOwner(root);
        createStationHomeUpdateBackup({ homeDir: at, backupDir });
        writeFileSync(key, 'from the new version');
        restoreStationHomeUpdateBackup({ homeDir: at, backupDir });
        expect(readFileSync(key, 'utf8')).toBe('data');
        // The folder is whose it was; what came back is closed.
        expect(windowsOwner(root)).toEqual(owner);
        expect(others(root)).toBe(true);
        expect(others(config)).toBe(false);
      },
    );

    test('an update has its way back in an ordinary home that was started before', () => {
      const root = join(makeTempDir('station-home-windows-'), 'home');
      ensureStationHomeSchemaSync(root);
      const setting = join(root, 'config', 'app.json');
      mkdirSync(dirname(setting), { recursive: true });
      writeFileSync(setting, 'before');
      // A start, which notes that it has looked at everything.
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      const made = realpathSync(makeTempDir('station-update-copy-'));
      const backupDir = join(made, '0f8fad5b-d9cb-469f-a165-70867728950e');
      const before = stationHomeStateFingerprint(root);
      expect(existsSync(join(root, 'data-folder-look.tmp'))).toBe(true);
      const { manifest } = createStationHomeUpdateBackup({
        homeDir: root,
        backupDir,
      });
      expect(JSON.stringify(manifest)).not.toContain('data-folder-look');
      forgetDeepLookSync(root);
      expect(stationHomeStateFingerprint(root)).toBe(before);
      writeFileSync(setting, 'from the new version');
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      restoreStationHomeUpdateBackup({ homeDir: root, backupDir });
      expect(readFileSync(setting, 'utf8')).toBe('before');
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
    });

    test("never deletes or replaces somebody else's folder", () => {
      const { root, files } = withData();
      const stillAdmitted = admitRemoval(root);
      stillAdmitted();
      giveTo(guest(), root);
      expect(stillAdmitted).toThrow('Nothing was deleted or replaced.');
      expect(() => admitRemoval(root)).toThrow('STATION_HOME_NOT_YOURS');
      expect(readFileSync(files[0], 'utf8')).toBe('data');
    });

    test.skipIf(!reachable)(
      'on a network drive: data goes on untouched, a new folder is refused',
      () => {
        const { root } = withData();
        admit(root);
        giveTo(windowsAccountNumber(), root);
        const before = rightsOf(root);
        const link = join(root, '..', 'link');
        symlinkSync(network(dirname(root)), link, 'dir');
        for (const at of [network(root), join(link, 'home')]) {
          expect(() => refuseDriveWithoutRights(at)).not.toThrow();
          expect(closeStationHomeSync(at)).toMatchObject({ reason: 'network' });
          expect(lookAtStationHomeSync(at)).toMatchObject({
            reason: 'network',
          });
          // Another computer's administrators are not this one's.
          icacls(root, '/setowner', '*S-1-5-32-544');
          expect(windowsOwner(at).kind).toBe('someone');
          expect(() => admitRemoval(at)).toThrow('delete it yourself');
          giveTo(GONE, root);
          expect(() => admitRemoval(at)).toThrow('delete it yourself');
          giveTo(guest(), root);
          expect(() => admitRemoval(at)).toThrow('Nothing was deleted');
          giveTo(windowsAccountNumber(), root);
          expect(() => refuseDriveWithoutRights(join(at, '..', 'new'))).toThrow(
            'STATION_DRIVE_NOT_PRIVATE',
          );
        }
        expect(rightsOf(root)).toBe(before);
        // The same folder by its own name is closed as ever.
        expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      },
    );

    test('a new folder is refused in one that is somebody else’s, or that does not answer', () => {
      const { root } = home();
      expect(() => askWhoseDataFolder(join(root, '..', 'new'))).not.toThrow();
      giveTo(guest(), root);
      expect(() => askWhoseDataFolder(root)).toThrow(
        /belongs to .+Nothing was changed\. Choose a folder of your own\./,
      );
      const dead = join(root, '..', 'dead');
      symlinkSync(join(root, '..', 'nowhere'), dead, 'junction');
      expect(() => askWhoseDataFolder(dead)).toThrow("can't tell whose");
    });

    test.each(['runtime', 'security', 'config', 'authentication'])(
      'tells first of all that somebody else owns the keys: %s',
      (name) => {
        const { root } = withData();
        const theirs = join(root, name);
        mkdirSync(theirs, { recursive: true });
        giveTo(guest(), theirs);
        admit(root);
        const before = rightsOf(theirs);
        // `runtime` gets Station's own files, as at every start.
        const ofBefore = () =>
          rightsOf(theirs)
            .split(/\r?\n/)
            .filter((line) => !line.includes('data-folder-look.tmp'))
            .join('\n');
        const told = { reason: 'keys', path: theirs };
        expect(closeStationHomeSync(root)).toMatchObject(told);
        expect(lookAtStationHomeSync(root)).toMatchObject(told);
        expect(ofBefore()).toBe(before.replaceAll('\r', ''));
        // The rest is closed, and keys are saved there as before.
        expect(others(join(root, 'data'))).toBe(false);
        expect(() => requireClosedToOthers(theirs)).not.toThrow();
      },
    );

    test('an open folder is told first, and what is somebody else’s beside it', () => {
      const { root, files } = home();
      writeFileSync(join(root, STATION_HOME_SCHEMA_FILE), '{"version":1}');
      giveTo(guest(), files[3]);
      giveTo(guest(), files[4]);
      expect(closeStationHomeSync(root)).toMatchObject({
        reason: 'others',
        others: { files: 2, name: expect.stringContaining('\\') },
      });
      admit(root);
      expect(lookAtStationHomeSync(root)).toMatchObject({
        reason: 'refused',
        path: root,
        others: { files: 2 },
      });
      // The one that is named is gone; the other still isn't Station's.
      const first = lookAtStationHomeSync(root);
      closeStationHomeSync(root, { running: true });
      giveTo(windowsAccountNumber(), files[3]);
      giveTo(windowsAccountNumber(), files[4]);
      icacls(root, '/remove', '*S-1-5-32-546');
      expect(first).toMatchObject({ others: { files: 2 } });
      expect(lookAtStationHomeSync(root)).toMatchObject({
        reason: 'others',
        others: { name: expect.any(String) },
      });
      expect(
        (lookAtStationHomeSync(root) as { others: object }).others,
      ).not.toHaveProperty('files');
      // A start has counted again.
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      // Also over a note that a start as administrator left.
      icacls(join(root, 'data-folder-look.tmp'), '/setowner', '*S-1-5-32-544');
      giveTo(guest(), files[4]);
      const again = { reason: 'others', others: { files: 1 } };
      expect(closeStationHomeSync(root)).toMatchObject(again);
      expect(lookAtStationHomeSync(root)).toMatchObject(again);
    });

    test.each([
      ['by the look at everything', false],
      ['below a locked folder that is open, while a Station runs', true],
    ])(
      "says it when another's rights changed and Windows keeps them so: %s",
      (_name, running) => {
        const { root } = withData();
        closeStationHomeSync(root);
        const own = join(root, 'project-library', 'project');
        const theirs = join(own, 'theirs.txt');
        icacls(own, '/inheritance:d');
        admit(own);
        writeFileSync(theirs, 'b');
        giveTo(guest(), theirs);
        if (running) admit(join(root, 'project-library'));
        else forgetDeepLookSync(root);
        const before = rightsOf(theirs);
        refusedFor = theirs;
        const told = { state: 'open', others: { changed: theirs } };
        expect(closeStationHomeSync(root, { running })).toMatchObject(told);
        expect(rightsOf(theirs)).not.toBe(before);
        expect(others(own)).toBe(false);
        expect(lookAtStationHomeSync(root)).toMatchObject(told);
        expect(
          JSON.parse(readFileSync(join(root, 'data-folder-look.tmp'), 'utf8')),
        ).toMatchObject({ changed: { path: theirs } });
      },
    );

    test('looks once at a path of 300 characters, and counts who has a file there', () => {
      const { root } = withData();
      const deep = join(root, 'data', ...Array(5).fill('d'.repeat(50)));
      mkdirSync(deep, { recursive: true });
      const long = join(deep, 'theirs.txt');
      writeFileSync(long, 't');
      expect(long.length).toBeGreaterThan(300);
      const note = () =>
        JSON.parse(readFileSync(join(root, 'data-folder-look.tmp'), 'utf8'));
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      expect(note()).toMatchObject({ others: 0 });
      expect(note()).not.toHaveProperty('unseen');
      const first = note().at;
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      expect(note().at).toBe(first);

      // The tool that gives it away takes no long path, so it goes in after.
      const short = join(root, 'data', 'theirs.txt');
      writeFileSync(short, 't');
      giveTo(guest(), short);
      renameSync(short, long);
      forgetDeepLookSync(root);
      expect(closeStationHomeSync(root)).toMatchObject({
        reason: 'others',
        path: long,
        others: { files: 1 },
      });
      expect(windowsOwner(long).kind).toBe('someone');
    });

    test('changes rights, owner and note of long paths as of short ones', () => {
      const { root } = withData();
      const deep = join(root, 'security', ...Array(5).fill('d'.repeat(50)));
      mkdirSync(deep, { recursive: true });
      const file = join(deep, 'key.json');
      const secret = openWindowsPrivateFile(file, 'create');
      secret.write(Buffer.from('key'));
      secret.close();
      expect(others(file)).toBe(false);
      expect(() => closeWindowsPath(deep, 'directory', true)).not.toThrow();
      expect(takeWindowsOwnership(file)).toBe(true);
      expect(windowsPathAccess(deep)).toMatchObject({
        ownList: true,
        others: false,
      });
    });

    test('makes room for a closed folder only where an empty one was left, however long the path', () => {
      const { root } = withData();
      const deep = join(root, 'security', ...Array(5).fill('d'.repeat(50)));
      const [empty, filled] = [join(deep, 'empty'), join(deep, 'filled')];
      for (const folder of [empty, filled]) {
        mkdirSync(folder, { recursive: true });
        admit(folder);
      }
      writeFileSync(join(filled, 'work.txt'), 'kept');
      verifyWindowsPrivateTree(empty, 'replace-empty');
      expect(windowsPathAccess(empty)).toMatchObject({
        ownList: true,
        others: false,
      });
      expect(() => verifyWindowsPrivateTree(filled, 'replace-empty')).toThrow();
      expect(readFileSync(join(filled, 'work.txt'), 'utf8')).toBe('kept');
      expect(others(filled)).toBe(true);
    });

    test('tells of the wait during the look at everything, and during closing alone', () => {
      const { root } = withData();
      const told: string[] = [];
      onDataFolderWait((state) => told.push(state));
      // Each look at the clock is three seconds later than the one before.
      let now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => {
        now += 3_000;
        return now;
      });
      try {
        admit(root, '(OI)(CI)(M)');
        closeStationHomeSync(root);
        expect(told).toEqual(['long', 'over']);
        // Opened again: no deep look is due, and the closing walks itself.
        told.length = 0;
        admit(root, '(OI)(CI)(M)');
        closeStationHomeSync(root);
        expect(told).toEqual(['long', 'over']);
        // Closed already: there is nothing to wait for.
        told.length = 0;
        closeStationHomeSync(root);
        expect(told).toEqual([]);
      } finally {
        clock.mockRestore();
        onDataFolderWait(undefined);
      }
    });

    test('one that Windows never lets anybody look at costs one look a day', () => {
      const { root } = withData();
      const shut = join(root, 'data', 'shut.txt');
      writeFileSync(shut, 's');
      const note = () =>
        JSON.parse(readFileSync(join(root, 'data-folder-look.tmp'), 'utf8'));
      shutFor = shut;
      closeStationHomeSync(root);
      const { at, unseen } = note();
      expect(unseen).toBe(shut);
      closeStationHomeSync(root);
      expect(note().at).toBe(at);
      shutFor = undefined;
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      expect(note()).toMatchObject({ others: 0 });
      expect(note()).not.toHaveProperty('unseen');
    });

    test('one that a program has locked is looked at like any other', () => {
      const { root, files } = withData();
      const unlock = lockWindowsFile(files[3]);
      try {
        expect(() => readFileSync(files[3])).toThrow('EBUSY');
        expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      } finally {
        unlock();
      }
      const note = join(root, 'data-folder-look.tmp');
      expect(JSON.parse(readFileSync(note, 'utf8'))).not.toHaveProperty(
        'unseen',
      );
    });

    test("leaves another's files deep inside as they are, counts them, and closes the rest", () => {
      const { root, files } = home();
      writeFileSync(join(root, STATION_HOME_SCHEMA_FILE), '{"version":1}');
      admit(root);
      const theirs = join(root, 'data', 'deep', 'theirs');
      mkdirSync(theirs, { recursive: true });
      writeFileSync(join(theirs, 'b.txt'), 'b');
      // Moved there once, with what was passed down to it elsewhere.
      const elsewhere = join(root, '..', 'elsewhere');
      mkdirSync(elsewhere);
      admit(elsewhere, '(OI)(CI)(M)');
      writeFileSync(join(elsewhere, 'moved.txt'), 'm');
      renameSync(join(elsewhere, 'moved.txt'), join(theirs, 'moved.txt'));
      giveTo(guest(), theirs);
      const before = rightsOf(theirs);
      const told = {
        reason: 'others',
        path: theirs,
        others: { files: 1 },
      };
      expect(closeStationHomeSync(root)).toMatchObject(told);
      // To the letter: also what was passed down to them, and from where.
      expect(rightsOf(theirs)).toBe(before);
      expect([root, ...files].filter(others)).toEqual([]);
      expect(lookAtStationHomeSync(root)).toMatchObject(told);
    });

    test('looks at everything once, and again after a restore', () => {
      const { root } = home();
      writeFileSync(join(root, STATION_HOME_SCHEMA_FILE), '{"version":1}');
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      const own = join(root, 'project-library', 'project', 'notes');
      icacls(own, '/inheritance:d');
      admit(own, '(OI)(CI)(M)');
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      expect(others(own)).toBe(true);
      forgetDeepLookSync(root);
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      expect(others(own)).toBe(false);
    });

    test('a right for one folder only counts as open', () => {
      const { root } = home();
      closeStationHomeSync(root);
      const library = join(root, 'project-library');
      admit(library, '(RX)');
      expect(lookAtStationHomeSync(root)).toMatchObject({ path: library });
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      expect(others(library)).toBe(false);
    });

    test('while a Station runs, only the keys and the Library are closed', () => {
      const { root, files } = home();
      closeStationHomeSync(root);
      admit(root);
      const before = files.filter(others);
      admit(join(root, 'config'));
      expect(others(files[1])).toBe(true);
      expect(closeStationHomeSync(root, { running: true })).toEqual({
        state: 'private',
      });
      expect(files.filter(others)).toEqual(before);
      expect(others(root)).toBe(true);
      expect(lookAtStationHomeSync(root)).toMatchObject({ path: root });
    });

    test('changes nothing above the folder, and nothing a link leads to', () => {
      const { root } = home();
      const above = join(root, '..');
      const outside = join(above, 'outside');
      mkdirSync(outside);
      symlinkSync(outside, join(root, 'link'), 'junction');
      admit(above);
      const rights = () => [above, outside].map((path) => String(icacls(path)));
      const before = rights();
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
      expect(rights()).toEqual(before);
      expect(others(outside)).toBe(true);
    });

    test('a new folder is private from the beginning, and the drive keeps that', () => {
      const root = join(makeTempDir('station-home-windows-'), 'a', 'home');
      createPrivateDirectorySync(root);
      expect(windowsPathAccess(root)).toEqual({
        others: false,
        ownList: true,
        foreignOwner: false,
        owner: { kind: 'mine' },
      });
      expect(windowsVolumeKeepsRights(root)).toBe(true);
      expect(closeStationHomeSync(root)).toEqual({ state: 'private' });
    });
  },
);
