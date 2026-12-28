/**
 * The folder that holds a Station's data. Station makes it for its own user
 * alone, whichever way it was started, and closes one that is open before it
 * writes there ({@link closeStationHomeSync}).
 */
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import type { DataFolderDisclosure } from '@kontourai/station-contracts/system-status';
import {
  dataFolderEntrySeen,
  whileClosingDataFolder,
} from './data-folder-wait.js';
import { fsyncFileSync, renameFileSyncRetrying } from './fs-windows-compat.js';
import {
  holdsStationData,
  isLeftAlone,
  isNetworkPath,
  leaveAlone,
  realPath,
} from './station-home-place.js';
import {
  closeWindowsPath,
  createWindowsPrivateDirectory,
  openWindowsPrivateFile,
  takeWindowsOwnership,
  WindowsOthersChangedError,
  type WindowsOwner,
  windowsOwner,
  windowsPathAccess,
  windowsVolumeKeepsRights,
} from './windows-file-security.js';

const OWNER_ONLY = 0o700;

/**
 * Makes `directory`, and every folder missing above it, for this user alone.
 * Whatever exists keeps its rights.
 *
 * A drive that keeps no rights, such as a USB stick, still gets its folder: a
 * Station that cannot start would help nobody, and the look at the folder
 * after the start says that others get in.
 *
 * `forKeys`: a copy of a home goes there at once. So it is made new by this
 * very call, and one that can't be made private is an error. `mayExist`: one
 * that is there already will do when it is private.
 */
export function createPrivateDirectorySync(
  directory: string,
  {
    forKeys = false,
    mayExist = false,
  }: { forKeys?: boolean; mayExist?: boolean } = {},
): void {
  const target = resolve(directory);
  if (process.platform === 'win32') {
    const missing: string[] = [];
    let there = target;
    while (!existsSync(there) && dirname(there) !== there) {
      missing.unshift(basename(there));
      there = dirname(there);
    }
    try {
      if (forKeys && missing.length === 0) {
        if (!mayExist) throw new Error(`${target} was there already`);
        refuseUnlessPrivate(target);
      }
      // Links above are followed first: none is accepted in between.
      let path = realpathSync(there);
      for (const name of missing) {
        path = join(path, name);
        if (!createWindowsPrivateDirectory(path) && forKeys)
          throw new Error(`${path} was there already`);
      }
    } catch (cause) {
      if (forKeys)
        throw new Error(
          `Station couldn't make a private folder at ${target}, so it copied nothing there.`,
          { cause },
        );
      // Made below with the rights of the folder around it.
    }
  }
  if (forKeys && !mayExist && process.platform !== 'win32') {
    mkdirSync(dirname(target), { recursive: true, mode: OWNER_ONLY });
    mkdirSync(target, { mode: OWNER_ONLY });
  } else mkdirSync(target, { recursive: true, mode: OWNER_ONLY });
}

/** Something is there already, where keys are about to be copied. */
function refuseUnlessPrivate(path: string): void {
  if (!lstatSync(path).isDirectory()) throw new Error(`${path} is no folder`);
  if (windowsPathAccess(path).others)
    throw new Error(`Others can open ${path}`);
}

/**
 * Station's own folders that never take what is passed down from above: keys,
 * sign-ins and settings, and the Library, whose files agents don't write.
 * Another program can open the data folder again (Codex gives its own helper
 * accounts a look at the whole profile); these stay closed then.
 */
export const LOCKED_FOLDERS: readonly string[] = [
  'security',
  'config',
  'authentication',
  'app-homes',
  'project-library',
];

/** The model providers' keys: judged by itself, not only by its folder. */
export function providerKeysPath(homeDir: string): string {
  return join(homeDir, 'config', 'providers.json');
}

/**
 * The chats, judged by themselves: they can have been moved here with rights
 * of their own. None when `data` is a link: what is there isn't Station's to
 * change.
 */
function chatDatabasePaths(homeDir: string): string[] {
  const folder = join(homeDir, 'data');
  return lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()
    ? [join(folder, 'orchestration.sqlite')]
    : [];
}

/** Windows doesn't tell `Config` from `config`. */
const isLockedFolder = (name: string) =>
  LOCKED_FOLDERS.includes(name.toLowerCase());

/** A desktop app and the command line match this at the start of the message. */
export const DRIVE_NOT_PRIVATE_CODE = 'STATION_DRIVE_NOT_PRIVATE';

export class StationDriveNotPrivateError extends Error {
  readonly code = DRIVE_NOT_PRIVATE_CODE;
  constructor() {
    super(
      `${DRIVE_NOT_PRIVATE_CODE}: Station can't keep its data private on this drive. Choose a folder on another drive.`,
    );
    this.name = 'StationDriveNotPrivateError';
  }
}

/**
 * Whether the drive of `path`, made already or not, can keep others out.
 * False only when the drive itself says so: one that is slow or away gives no
 * answer, and that is not a no.
 */
export function driveKeepsRights(
  path: string,
  keepsRights: (path: string) => boolean = windowsVolumeKeepsRights,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== 'win32') return true;
  return driveAnswer(path, keepsRights) ?? true;
}

function driveAnswer(
  path: string,
  keepsRights: (path: string) => boolean = windowsVolumeKeepsRights,
): boolean | undefined {
  let there = resolve(path);
  while (!existsSync(there) && dirname(there) !== there) there = dirname(there);
  try {
    return keepsRights(there);
  } catch {
    return undefined;
  }
}

/**
 * Before a new home is set up. On a network drive its databases can be damaged
 * (SQLite's log doesn't work there), and nobody can tell from here who gets in.
 */
export function refuseDriveWithoutRights(
  homeDir: string,
  ...how: [keepsRights?: (path: string) => boolean, platform?: NodeJS.Platform]
): void {
  if (holdsStationData(homeDir)) return;
  if (!driveKeepsRights(homeDir, ...how))
    throw new StationDriveNotPrivateError();
  if (process.platform !== 'win32') return;
  const real = realPath(homeDir);
  if (!real || isNetworkPath(real) || driveAnswer(homeDir) === undefined)
    throw new StationDriveNotPrivateError();
}

export type StationHomeClosing =
  | { state: 'private' }
  /** Nothing is wrong as far as Station can tell, and nothing was changed. */
  | { state: 'unknown' }
  | {
      state: 'open';
      /**
       * `keys`: a real other account owns a folder that keys are written into.
       * `someone`: it owns the whole data folder. `network` and `drive`: who
       * gets in there isn't Station's to say. `owner`: it belongs to an account
       * that no longer exists here. `refused`: Windows let Station see that
       * others get in, not close it. `unsure`: not even seen.
       */
      reason: DataFolderDisclosure['reason'];
      path: string;
      /** Whose it is, for `keys` and `someone`, when Windows can name it. */
      name?: string;
      /**
       * Files of real other accounts inside. They stay as they are, and are
       * told beside whatever else is wrong; alone, `reason` is `others`.
       */
      others?: OthersInside;
    };

type OthersInside = NonNullable<DataFolderDisclosure['others']>;

/** One path that others get into. */
interface OpenPath {
  reason: 'owner' | 'refused' | 'unsure';
  path: string;
  /** A real other account's, so it is left as it is. */
  someone?: { name?: string };
}

/** `entry` tells it from another one that has its name later. */
interface ChangedEntry {
  path: string;
  entry?: string;
}

/**
 * Real other accounts' entries whose rights changed when Station closed the
 * folder around them, and that Windows didn't let it put back. Told by every
 * answer from here on, and written down (`remember`).
 *
 * Accepted: a power cut in the moment between the change and the note loses
 * this. Windows has to refuse the way back first, so nothing is noted before.
 */
const changedOthers = new Map<string, ChangedEntry>();

const isSameEntry = (one?: ChangedEntry, other?: ChangedEntry): boolean =>
  one?.path === other?.path && one?.entry === other?.entry;

let changes = 0;
/** Goes up with each such change: an answer from before is out of date then. */
export const othersChangedSoFar = (): number => changes;

/** One of them in this home, for as long as it is there and another's. */
function changedIn(
  home: string,
  written = readDeepLook(home)?.changed,
): ChangedEntry | undefined {
  // Both by Windows' own name for them, not as somebody typed them.
  const real = realPath(home) ?? home;
  // The one that is written down stays the one that is told.
  return [...(written?.path ? [written] : []), ...changedOthers.values()].find(
    ({ path, entry }) => {
      const inside = relative(real, path);
      const above = inside === '..' || inside.startsWith(`..${sep}`);
      if (!inside || above || isAbsolute(inside)) return false;
      try {
        if (windowsPathAccess(path).owner.kind !== 'someone') return false;
        return !entry || identityOf(path) === entry;
      } catch {
        return !isMissing(path);
      }
    },
  );
}

/**
 * One that only this process knows of, because it couldn't be written down. A
 * process that ends now has to say it itself.
 */
export function changedOthersNotWrittenDown(
  homeDir: string,
): string | undefined {
  if (process.platform !== 'win32' || changedOthers.size === 0)
    return undefined;
  const written = readDeepLook(homeDir)?.changed;
  const changed = changedIn(homeDir, written);
  return isSameEntry(changed, written) ? undefined : changed?.path;
}

/**
 * The only way to close a path here. That another account's entry inside was
 * changed is a fact beside it: no walk that goes on after a failure loses it.
 */
function closePath(...closing: Parameters<typeof closeWindowsPath>): void {
  try {
    closeWindowsPath(...closing);
  } catch (error) {
    if (!(error instanceof WindowsOthersChangedError)) throw error;
    const path = realPath(error.path) ?? error.path;
    changedOthers.set(path, { path, ...entryAt(path) });
    changes += 1;
    // It says nothing about the path itself.
    if (windowsPathAccess(closing[0]).others) throw error;
  }
}

/**
 * The one place that decides which of several facts is told: that another
 * account owns the keys, that the whole folder is open, then that a place in it
 * is, then that it couldn't be verified, and only then that some files are
 * somebody else's. Those come along beside a bigger one, so none is hidden.
 */
function tell(
  home: string,
  found: readonly OpenPath[],
  others?: OthersInside & { path: string },
): StationHomeClosing {
  const open = found.filter((one) => !one.someone);
  const sure = open.filter((one) => one.reason !== 'unsure');
  const most = sure.find((one) => one.path === home) ?? sure[0] ?? open[0];
  const theirs = found.filter((one) => one.someone);
  const names = new Set(theirs.map((one) => one.someone?.name));
  const [name] = names;
  const changed = changedIn(home)?.path;
  const inside =
    others ??
    (theirs[0] && {
      path: theirs[0].path,
      ...(names.size === 1 && name ? { name } : {}),
    }) ??
    (changed ? { path: changed } : undefined);
  const keys = keysOfSomeone(home);
  if (!keys && !most && !inside) return { state: 'private' };
  const { path, ...rest } = {
    ...(inside ?? { path: home }),
    ...(changed ? { changed } : {}),
  };
  // The folder with the keys is the one entry: said already.
  const said = keys?.path === path && (rest.files ?? 1) === 1 && !rest.changed;
  const biggest = keys ?? (most as OpenPath | undefined);
  return {
    state: 'open',
    reason: biggest?.reason ?? 'others',
    path: biggest?.path ?? path,
    ...(keys?.name ? { name: keys.name } : {}),
    ...(inside && !said ? { others: rest } : {}),
  };
}

/** Few files, and each can be a key: looked at one by one as well. */
const KEY_FOLDERS: readonly string[] = ['security', 'config', 'authentication'];

/** A folder of one's own data folder in which Station writes keys. */
function keysOfSomeone(
  home: string,
): { reason: 'keys'; path: string; name?: string } | undefined {
  for (const folder of ['runtime', ...KEY_FOLDERS]) {
    const path = join(home, folder);
    try {
      const owner = windowsOwner(path);
      if (owner.kind === 'someone')
        return {
          reason: 'keys',
          path,
          ...(owner.name ? { name: owner.name } : {}),
        };
    } catch {
      // Not there, or not to be seen: told by the look at the folder.
    }
  }
  return undefined;
}

/** Theirs, one that doesn't answer, or one that Station can't take over. */
function leaveKeysOfSomeone(home: string, alsoUntaken = false): void {
  for (const folder of ['', 'runtime', ...KEY_FOLDERS]) {
    const path = join(home, folder);
    try {
      if (isMissing(path)) continue;
      const { owner, foreignOwner } = windowsPathAccess(path);
      if (owner.kind !== 'someone' && !(alsoUntaken && foreignOwner)) continue;
    } catch {
      // No answer: told by the look at the folder, and nothing is changed.
    }
    leaveAlone(path);
  }
}

/**
 * Windows, and the only place that judges this: why a folder isn't clearly one
 * that Station may close, or undefined when it is. No answer is a reason too.
 * What follows from it is the same everywhere:
 *
 * - it holds Station data: left as it is, goes on, and the person is told
 * - it is new: refused ({@link askWhoseDataFolder}, `refuseDriveWithoutRights`)
 * - it is to be deleted or replaced: refused ({@link admitRemoval})
 *
 * A person that Windows can name comes first: that one can sign in as the owner.
 */
function notClearlyOurs(
  home: string,
):
  | { reason: 'someone' | 'network' | 'drive' | 'unsure'; name?: string }
  | undefined {
  const owner = ownerAfterAll(home);
  if (owner?.kind === 'someone' && owner.name)
    return { reason: 'someone', name: owner.name };
  const real = realPath(home);
  if (!real) return { reason: 'unsure' };
  if (isNetworkPath(real)) return { reason: 'network' };
  const keepsRights = driveAnswer(home);
  if (keepsRights === false) return { reason: 'drive' };
  if (!owner || keepsRights === undefined) return { reason: 'unsure' };
  return owner.kind === 'someone' ? { reason: 'someone' } : undefined;
}

/** For the notice: a home that is left as it is. */
function leftAsItIs(home: string): StationHomeClosing | undefined {
  const why = notClearlyOurs(home);
  return why && { state: 'open', path: home, ...why };
}

/**
 * One path of Station's own. Windows: whether others get in. A link leads to
 * something that isn't Station's to change. In the place of a locked folder it
 * is still where Station would write its keys, so that is looked at.
 */
function lookAtWindows(path: string, locked: boolean): OpenPath | undefined {
  const there = lstatSync(path, { throwIfNoEntry: false });
  if (!there) return undefined;
  const link = there.isSymbolicLink();
  if (link && !(locked && existsSync(path))) return undefined;
  const real = link ? realpathSync(path) : path;
  const access = windowsPathAccess(real);
  if (!access.others && (link || !locked || access.ownList)) return undefined;
  return {
    reason: access.foreignOwner ? 'owner' : 'refused',
    path: real,
    ...(access.owner.kind === 'someone'
      ? { someone: access.owner.name ? { name: access.owner.name } : {} }
      : {}),
  };
}

function isStationsOwn(folder: string): boolean {
  try {
    return windowsOwner(folder).kind !== 'someone';
  } catch {
    return false;
  }
}

/** The locked folders of a home, and what lies directly in those with keys. */
function lockedPaths(home: string): { path: string; locked: boolean }[] {
  return LOCKED_FOLDERS.flatMap((name) => {
    const folder = join(home, name);
    // Nothing in one that is somebody else's: that is all left as it is.
    const inside =
      KEY_FOLDERS.includes(name) &&
      lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() &&
      isStationsOwn(folder)
        ? readdirSync(folder).map((entry) => ({
            path: join(folder, entry),
            locked: false,
          }))
        : [];
    return [{ path: folder, locked: true }, ...inside];
  });
}

/**
 * Closes what kept a list of its own inside `folder`, however deep: Windows
 * passes nothing down to it. Not for engines' profiles, where such a list can
 * be the engine's. Links are neither followed nor changed. Where this account
 * may not change one, the folder around it is closed all the same.
 */
function closeOwnListsInside(folder: string): void {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    dataFolderEntrySeen();
    if (entry.isSymbolicLink()) continue;
    const path = join(folder, entry.name);
    try {
      const access = windowsPathAccess(path);
      if (access.others && access.ownList)
        closePath(
          path,
          entry.isDirectory() ? 'directory' : 'file',
          access.foreignOwner,
        );
      if (entry.isDirectory()) closeOwnListsInside(path);
    } catch {
      // Gone meanwhile, or not Station's to change.
    }
  }
}

/**
 * What is inside belongs to the same other account as `folder` did, and who
 * owns a file can open it again. So all of it comes along, however deep. Links
 * are neither followed nor changed.
 */
function takeOverInside(folder: string): void {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    dataFolderEntrySeen();
    if (entry.isSymbolicLink()) continue;
    const path = join(folder, entry.name);
    try {
      if (windowsPathAccess(path).owner.kind === 'gone')
        takeWindowsOwnership(path);
      if (entry.isDirectory()) takeOverInside(path);
    } catch {
      // Gone meanwhile, or not Station's to change.
    }
  }
}

/** Windows: closes one path of Station's own if others get in. */
function closeWindows(
  path: string,
  locked = false,
  /** The deep look has just been through all of it and met nobody else. */
  nobodyElse = false,
): OpenPath | undefined {
  try {
    const open = lookAtWindows(path, locked);
    const there = lstatSync(path, { throwIfNoEntry: false });
    if (!open || !there || there.isSymbolicLink() || open.someone) return open;
    // Before the folder itself, so that one cut off here is found open again.
    if (open.reason === 'owner' && there.isDirectory() && !nobodyElse)
      takeOverInside(path);
    if (locked && there.isDirectory() && basename(path) !== 'app-homes')
      closeOwnListsInside(path);
    closePath(
      path,
      there.isDirectory() ? 'directory' : 'file',
      open.reason === 'owner',
      { nobodyElse },
    );
    return lookAtWindows(path, locked);
  } catch {
    // Gone meanwhile is fine; what can't be judged is not called private.
    if (!lstatSync(path, { throwIfNoEntry: false })) return undefined;
    try {
      return lookAtWindows(path, locked) ?? { reason: 'unsure', path };
    } catch {
      return { reason: 'unsure', path };
    }
  }
}

/**
 * Everything looked at that is open: the folder, what lies directly in
 * it, the folders with a lock of their own, and the files named above. Files
 * deeper down follow the folders they are in, unless another program held one
 * of those while it was closed.
 */
function openInWindowsHome(home: string): OpenPath[] {
  const found: OpenPath[] = [];
  const look = (path: string, locked = false) => {
    try {
      const open = lookAtWindows(path, locked);
      if (open) found.push(open);
    } catch {
      if (existsSync(path)) found.push({ reason: 'unsure', path });
    }
  };
  look(home);
  for (const { path, locked } of lockedPaths(home)) look(path, locked);
  for (const name of readdirSync(home))
    look(join(home, name), isLockedFolder(name));
  for (const path of chatDatabasePaths(home)) look(path);
  return found;
}

/** Keys, sign-ins and the Library only: no agent's access is touched by it. */
function closeWindowsKeys(home: string): OpenPath[] {
  // All of them, though one can't be closed.
  return lockedPaths(home).flatMap(
    ({ path, locked }) => closeWindows(path, locked) ?? [],
  );
}

/** While a Station runs. */
function closeWindowsHomeKeys(home: string): StationHomeClosing {
  const found = closeWindowsKeys(home);
  remember(home);
  return tell(home, found, othersInside(home));
}

/** What the deep look came to, for as long as the folder is this very one. */
interface DeepLook {
  home: string;
  /** When, for what doesn't hold for good (`isStillGood`). */
  at?: number;
  /** One that couldn't be looked at, so there may be more than `others`. */
  unseen?: string;
  /** Missing while nobody has counted: the next start looks. */
  others?: number;
  /** One of them, and whose they all are when that is one account. */
  first?: { path: string; name?: string };
  /** One of `changedOthers`. */
  changed?: ChangedEntry;
}

/**
 * In no backup, and nothing an update puts back: `live` in the registry. Earlier
 * versions don't know the name, but leave every `.tmp` out of a backup, so none
 * of theirs holds one that this version doesn't expect.
 */
const deepLookPath = (home: string) => join(home, 'data-folder-look.tmp');

function identityOf(home: string): string {
  const { dev, ino, birthtimeNs } = statSync(home, { bigint: true });
  return `${dev}:${ino}:${birthtimeNs}`;
}

function entryAt(path: string): { entry?: string } {
  try {
    return { entry: identityOf(path) };
  } catch {
    return {};
  }
}

/** Only this account's own note counts: another one could have put it there. */
function readDeepLook(home: string): DeepLook | undefined {
  try {
    const path = deepLookPath(home);
    if (lstatSync(path).isSymbolicLink()) return undefined;
    if (windowsPathAccess(path).owner.kind !== 'mine') return undefined;
    const look = JSON.parse(readFileSync(path, 'utf8')) as DeepLook;
    return look.home === identityOf(home) ? look : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Another account's note stays, and so does one in a folder that is another's.
 * One from a start as administrator is Station's too. Throws without an answer.
 */
function isNoteOfSomeone(homeDir: string, path: string): boolean {
  return (
    process.platform === 'win32' &&
    (windowsOwner(homeDir).kind === 'someone' ||
      (!isMissing(path) && windowsOwner(path).kind === 'someone'))
  );
}

/**
 * After files came in from elsewhere, such as a restore: look again. That an
 * entry which is still there was changed stays known: no look can see it.
 */
export function forgetDeepLookSync(homeDir: string): void {
  const path = deepLookPath(homeDir);
  try {
    const changed =
      process.platform === 'win32' ? changedIn(homeDir) : undefined;
    if (
      changed &&
      writeDeepLook(homeDir, { home: identityOf(homeDir), changed })
    )
      return;
    if (!isNoteOfSomeone(homeDir, path)) rmSync(path);
  } catch {
    // None there. One that stays is of a folder that was replaced since, and
    // doesn't count for this one.
  }
}

/**
 * Once for each folder, at a start: everything in it, however deep. What
 * nobody owns any more comes along; what is closed around but open by itself
 * among the keys and the Library is closed; what a real other account owns is
 * counted and left alone. One that can't be looked at stops nothing, and is
 * named.
 */
function lookDeep(home: string): DeepLook {
  let unseen: string | undefined;
  let others = 0;
  let first: string | undefined;
  const names = new Set<string | undefined>();
  const walk = (folder: string, keys: boolean) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      dataFolderEntrySeen();
      if (entry.isSymbolicLink()) continue;
      const path = join(folder, entry.name);
      const locked =
        keys ||
        (folder === home &&
          isLockedFolder(entry.name) &&
          entry.name.toLowerCase() !== 'app-homes');
      try {
        const access = windowsPathAccess(path);
        if (access.owner.kind === 'someone') {
          others += 1;
          first ??= path;
          names.add(access.owner.name);
          continue;
        }
        if (access.owner.kind === 'gone' && !takeWindowsOwnership(path))
          unseen ??= path;
        if (locked && access.others && access.ownList)
          closePath(path, entry.isDirectory() ? 'directory' : 'file');
        if (entry.isDirectory()) walk(path, locked);
      } catch {
        // Gone meanwhile is fine.
        if (!isMissing(path)) unseen ??= path;
      }
    }
  };
  walk(home, false);
  const [name] = names;
  return {
    home: identityOf(home),
    at: Date.now(),
    others,
    ...(unseen ? { unseen } : {}),
    ...(first
      ? {
          first: { path: first, ...(names.size === 1 && name ? { name } : {}) },
        }
      : {}),
  };
}

/**
 * Writes down what a deep look came to, or that another account's entry was
 * changed, which no later look can see. The latter also when not everything
 * could be seen, and while a Station runs.
 */
function remember(home: string, look?: DeepLook): void {
  const done = readDeepLook(home);
  const changed = changedIn(home, done?.changed);
  if (!look && isSameEntry(changed, done?.changed)) return;
  // Not in a home that is only being set up: it has to be empty for that.
  if (!holdsStationData(home)) return;
  // "Nobody else in there" is over with the first one that is found.
  const counted = look ?? (done?.others || !changed ? done : undefined);
  // When it can't be written, the next start looks again. What was changed is
  // told by this process (`changedOthersNotWrittenDown`).
  writeDeepLook(home, {
    ...(counted ?? { home: identityOf(home) }),
    changed,
  });
}

/**
 * Behind the lock that was just closed, or nowhere. The note from before stays
 * until this one is whole.
 */
function writeDeepLook(home: string, look: DeepLook): boolean {
  const path = deepLookPath(home);
  // A name that only this call has, so what is there of it is this call's.
  const next = join(home, `data-folder-look-${randomUUID()}.tmp`);
  try {
    if (isNoteOfSomeone(home, path)) return false;
    // Only made new. This account's by name, also when it runs as administrator.
    const file = openWindowsPrivateFile(next, 'create');
    try {
      file.write(Buffer.from(JSON.stringify(look), 'utf8'));
    } finally {
      file.close();
    }
    fsyncFileSync(next);
    renameFileSyncRetrying(next, path);
    return true;
  } catch {
    try {
      rmSync(next, { force: true });
    } catch {
      // In no backup, and never read.
    }
    return false;
  }
}

/**
 * Others' files found by the deep look. They stay told until a start has
 * counted again; when the one that is named has gone, without a number.
 */
function othersInside(
  home: string,
  look = readDeepLook(home),
): (OthersInside & { path: string }) | undefined {
  if (!look?.others || !look.first) return undefined;
  const { path, ...whose } = look.first;
  try {
    if (windowsPathAccess(path).owner.kind === 'someone')
      return {
        path,
        ...(look.unseen ? {} : { files: look.others }),
        ...whose,
      };
  } catch {
    // Gone, or not to be seen.
  }
  return { path: home, ...whose };
}

const LOOK_AGAIN_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a start may go by the last look, so that only few look through all of
 * a big folder. For good when all of it was seen and nobody else is in there.
 * Otherwise for a day, and only while the ones it named are as they were.
 */
function isStillGood({ at, others, first, unseen }: DeepLook): boolean {
  if (others === undefined) return false;
  if (others === 0 && !unseen) return true;
  if (!at || Math.abs(Date.now() - at) > LOOK_AGAIN_MS) return false;
  if (unseen && canBeSeen(unseen)) return false;
  try {
    return !first || windowsPathAccess(first.path).owner.kind === 'someone';
  } catch {
    return false;
  }
}

/** Also when it is gone: then there is nothing left that wasn't seen. */
function canBeSeen(path: string): boolean {
  try {
    if (windowsPathAccess(path).owner.kind === 'gone') return false;
    if (lstatSync(path).isDirectory()) readdirSync(path);
    return true;
  } catch {
    return isMissing(path);
  }
}

/** Closes the folder; the deep look comes first when one is due. */
function closeWindowsHomeAtStart(home: string): StationHomeClosing {
  const done = readDeepLook(home);
  const look = done && isStillGood(done) ? undefined : lookDeep(home);
  const found = closeWindowsHome(home, look?.others === 0 && !look.unseen);
  remember(home, look);
  return tell(home, found, othersInside(home, look));
}

function closeWindowsHome(home: string, nobodyElse = false): OpenPath[] {
  let failed: OpenPath[] = [];
  // Twice when something was open: files made meanwhile keep the old rights.
  for (let pass = 0; pass < 2; pass += 1) {
    if (openInWindowsHome(home).length === 0) return failed;
    failed = [];
    const close = (path: string, locked = false) => {
      const open = closeWindows(path, locked, nobodyElse);
      if (open) failed.push(open);
    };
    for (const { path, locked } of lockedPaths(home)) close(path, locked);
    // Windows goes through all that is inside and changes the folder itself
    // last, so one that was cut off is found open again by the next start.
    if (windowsPathAccess(home).others) close(home);
    for (const name of readdirSync(home))
      close(join(home, name), isLockedFolder(name));
    for (const path of chatDatabasePaths(home)) close(path);
  }
  return failed.length > 0 ? failed : openInWindowsHome(home);
}

/**
 * Closes Station's data folder to other accounts, before anything is written
 * there. It asks nobody: the folder is Station's own. Costs nothing when it is
 * closed already; Windows needs about three seconds for 100,000 open files.
 *
 * `running`: a Station uses the folder now. On Windows an agent may work with a
 * right that comes from the folder, so only the keys and the Library are
 * closed then, and the rest at the next start.
 *
 * Windows: only where the folder is clearly this person's. Anywhere else it is
 * left as it is (`leaveAlone`), and told by the answer.
 */
export function closeStationHomeSync(
  homeDir: string,
  { running = false }: { running?: boolean } = {},
): StationHomeClosing {
  if (insideContainer()) return { state: 'unknown' };
  if (!existsSync(homeDir)) return { state: 'unknown' };
  const home = realpathSync(homeDir);
  if (process.platform === 'win32') {
    try {
      const left = leftAsItIs(home);
      if (left) {
        leaveAlone(homeDir, home);
        return left;
      }
      const told = running
        ? closeWindowsHomeKeys(home)
        : whileClosingDataFolder(() => closeWindowsHomeAtStart(home));
      leaveKeysOfSomeone(home, true);
      return told;
    } catch {
      return { state: 'open', reason: 'unsure', path: home };
    }
  }
  const { uid, mode } = lstatSync(home);
  if (uid !== process.getuid?.())
    return inspectStationHomeFolder(home) === 'shared'
      ? { state: 'open', reason: 'owner', path: home }
      : { state: 'unknown' };
  if ((mode & 0o077) === 0) return { state: 'private' };
  try {
    chmodSync(home, OWNER_ONLY);
  } catch {
    // Judged below.
  }
  return (lstatSync(home).mode & 0o077) === 0
    ? { state: 'private' }
    : { state: 'open', reason: 'refused', path: home };
}

/** What {@link closeStationHomeSync} would find now. Changes nothing. */
export function lookAtStationHomeSync(homeDir: string): StationHomeClosing {
  try {
    if (insideContainer()) return { state: 'unknown' };
    const home = realpathSync(homeDir);
    if (process.platform === 'win32') {
      try {
        return (
          leftAsItIs(home) ??
          tell(home, openInWindowsHome(home), othersInside(home))
        );
      } catch {
        return { state: 'open', reason: 'unsure', path: home };
      }
    }
    const { uid, mode } = lstatSync(home);
    if (inspectStationHomeFolder(home) !== 'shared')
      return { state: 'private' };
    return {
      state: 'open',
      reason:
        uid !== process.getuid?.() || (mode & 0o077) === 0
          ? 'owner'
          : 'refused',
      path: home,
    };
  } catch {
    return { state: 'unknown' };
  }
}

/**
 * Makes the folders with a lock of their own: in a home that is being set up,
 * or, before a copy is put there, those that `names` has, spelled as there.
 */
export function createLockedFoldersSync(
  homeDir: string,
  names?: Iterable<string>,
): void {
  if (process.platform !== 'win32') return;
  for (const name of names ?? LOCKED_FOLDERS) {
    if (!isLockedFolder(name)) continue;
    const forKeys = names !== undefined;
    // At a start, a file or a dead link of that name stays as it is: what
    // needs the folder says so when it is used, and Station starts.
    if (!forKeys && lstatSync(join(homeDir, name), { throwIfNoEntry: false }))
      continue;
    createPrivateDirectorySync(join(homeDir, name), {
      forKeys,
      mayExist: true,
    });
  }
}

/**
 * Windows: closes one file or folder before a key is written or read there.
 * False when others still get in, also through a link: that one is judged by
 * where it leads, and what is there is left alone.
 */
export function closeToOthers(
  path: string,
  options: {
    /** Takes nothing passed down either. */
    locked?: boolean;
  } = {},
): boolean {
  if (process.platform !== 'win32' || isLeftAlone(path)) return true;
  if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
    const known = changes;
    const closed = closeWindows(path, options.locked) === undefined;
    if (changes > known) {
      let home = dirname(realPath(path) ?? resolve(path));
      while (!holdsStationData(home) && dirname(home) !== home)
        home = dirname(home);
      remember(home);
    }
    return closed;
  }
  try {
    return !windowsPathAccess(realpathSync(path)).others;
  } catch {
    return false;
  }
}

/** Nothing was saved, because others could have read it there. */
export class OpenToOthersError extends Error {
  readonly code = 'STATION_FOLDER_OPEN_TO_OTHERS';
  constructor(readonly path: string) {
    super(
      `Other accounts on this computer can open ${path}, and Station couldn't close it. Check who may open it, then try again.`,
    );
    this.name = 'OpenToOthersError';
  }
}

/** Before a key is saved: closed, or nothing is saved. */
export function requireClosedToOthers(path: string): void {
  if (!closeToOthers(path)) throw new OpenToOthersError(path);
}

/** The desktop app matches this at the start of the message. */
export class StationHomeNotYoursError extends Error {
  readonly code = 'STATION_HOME_NOT_YOURS';
  constructor(says: string) {
    super(`STATION_HOME_NOT_YOURS: ${says}`);
    this.name = 'StationHomeNotYoursError';
  }
}

/** Clearly not there: one that can't be looked at is not missing. */
function isMissing(path: string): boolean {
  try {
    return !lstatSync(path, { throwIfNoEntry: false });
  } catch {
    return false;
  }
}

/** Windows can be slow to answer for a moment, such as at sign-in. */
function ownerAfterAll(home: string): WindowsOwner | undefined {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    try {
      return windowsOwner(home);
    } catch {
      // Asked again: one's own folder always answers.
    }
  }
  return undefined;
}

function refuse(
  homeDir: string,
  name: string | undefined,
  then: string,
): never {
  throw new StationHomeNotYoursError(
    `${name ? `The data folder ${homeDir} belongs to ${name}` : `Station can't tell whose folder ${homeDir} is`}. ${then}`,
  );
}

const CHOOSE = 'Nothing was changed. Choose a folder of your own.';

/**
 * Asked before the very first change to a data folder, wherever one is made.
 * Only a new one is refused, where nobody has anything to lose. One with
 * Station's data in it goes on; what isn't clearly ours there is left alone.
 */
export function askWhoseDataFolder(homeDir: string): void {
  if (process.platform !== 'win32' || isMissing(homeDir)) return;
  const why = notClearlyOurs(homeDir);
  if (!holdsStationData(homeDir)) {
    // Its drive is asked by `refuseDriveWithoutRights`.
    if (why?.reason === 'someone' || why?.reason === 'unsure')
      refuse(homeDir, why.name, CHOOSE);
    return;
  }
  let home = homeDir;
  try {
    home = realpathSync(homeDir);
  } catch {
    // Left alone by the name it was given.
  }
  if (why) leaveAlone(homeDir, home);
  else leaveKeysOfSomeone(home);
}

/**
 * Before a data folder is deleted or put aside: only one that Windows says is
 * this person's, or nobody's here. Whose it is decides that, and not its drive:
 * one's own folder may go also while Windows can't say anything about the
 * drive. The answer is asked again right before that is done, since the folder
 * can have been replaced while a person was thinking.
 */
export function admitRemoval(homeDir: string): () => void {
  const look = () => {
    if (isMissing(homeDir)) return undefined;
    if (process.platform === 'win32') {
      const owner = realPath(homeDir) && ownerAfterAll(homeDir);
      if (!owner || owner.kind === 'someone')
        refuse(
          homeDir,
          owner ? owner.name : undefined,
          "Nothing was deleted or replaced. If it's yours, delete it yourself.",
        );
    }
    return identityOf(homeDir);
  };
  const before = look();
  return () => {
    if (look() !== before)
      throw new Error(
        `${homeDir} was replaced by another folder meanwhile. Nothing was deleted.`,
      );
  };
}

export type StationHomeFolderAccess = 'private' | 'shared' | 'unknown';

interface FolderFacts {
  uid: number;
  gid: number;
  mode: number;
}

/**
 * Whether file modes let somebody else into the last of `chain`, which runs
 * from the drive's root down to the folder itself. Each folder above has to
 * let them through too.
 */
export function modesAdmitOthers(
  chain: readonly FolderFacts[],
  user: number,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const folder = chain.at(-1);
  if (!folder) return false;
  // Whose it is can always get in; root can anyway.
  if (folder.uid !== user && folder.uid !== 0) return true;
  // Linux gives each person a group of their own with the same number; its
  // rights are the person's rights. A Mac has no such groups.
  const ownGroup = platform === 'linux' && folder.gid === user;
  const others = ownGroup ? 0o007 : 0o077;
  return (
    (folder.mode & others) !== 0 &&
    chain.slice(0, -1).every((above) => (above.mode & 0o011) !== 0)
  );
}

/**
 * A container has no other people in it, and its volume often belongs to a
 * number of the computer outside, which can't be judged from in here.
 * Station's own image names itself; Docker and Podman leave a file.
 */
function insideContainer(): boolean {
  return (
    Boolean(process.env.STATION_IMAGE_SHA) ||
    existsSync('/.dockerenv') ||
    existsSync('/run/.containerenv')
  );
}

/**
 * Looks only; changes nothing and never throws. On a Mac or Linux it judges
 * owner and modes, not extra access lists.
 */
export function inspectStationHomeFolder(
  homeDir: string,
): StationHomeFolderAccess {
  if (insideContainer()) return 'unknown';
  try {
    const home = realpathSync(homeDir);
    if (process.platform === 'win32')
      return windowsPathAccess(home).others ? 'shared' : 'private';
    const chain: FolderFacts[] = [];
    for (let path = home; ; path = dirname(path)) {
      const { uid, gid, mode } = lstatSync(path);
      chain.unshift({ uid, gid, mode });
      if (dirname(path) === path) break;
    }
    return modesAdmitOthers(chain, process.getuid?.() ?? 0)
      ? 'shared'
      : 'private';
  } catch {
    return 'unknown';
  }
}
