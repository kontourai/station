import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as settle } from 'node:timers/promises';
import {
  PROJECT_LIBRARY_LIST_MAX_UPLOADS,
  PROJECT_LIBRARY_MAX_UPLOAD_BYTES,
  PROJECT_LIBRARY_UPLOAD_MAX_BYTES,
  type ProjectLibraryUpload,
  projectLibraryUploadPath,
} from '@kontourai/station-contracts/project-library';
import { createKeyedSerialQueue } from '../../utils/keyed-serial-queue.js';
import { createLogger } from '../../utils/logger.js';
import { isCanonicalPathStrictlyWithin } from '../../utils/path-containment.js';
import {
  createLibraryDirectories,
  type LibraryDirectory,
  type LibraryNameBinding,
  type LibraryReadDirectory,
  type LibraryReadFile,
  type LibraryStat,
  ProjectLibraryUnavailableError,
  withLibraryDirectory,
  withLibraryReadDirectory,
} from './project-library-directory.js';

export { ProjectLibraryUnavailableError };

/** A path the Library refuses: invalid, hidden, `node_modules`, or a link. */
export class ProjectLibraryPathError extends Error {}
/** A name Windows keeps for itself, on a Station that runs there. */
export class ProjectLibraryReservedNameError extends ProjectLibraryPathError {}
export class ProjectLibraryNotFoundError extends Error {}
export class ProjectLibraryTooLargeError extends Error {}
export class ProjectLibraryFullError extends Error {}
/**
 * The host refuses Station a Library change (EACCES/EPERM): a permission, not
 * a race. Still a Library path refusal, so callers that handle those keep working.
 */
export class ProjectLibraryPermissionError extends ProjectLibraryPathError {}
/** Another program keeps the folder open (Windows); trying again can help. */
export class ProjectLibraryBusyError extends ProjectLibraryPathError {}

const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,239}$/;
const UUID =
  '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const UPLOAD_ARTIFACT = new RegExp(
  `^\\.upload-${UUID}(?:-[A-Za-z0-9]{6})?\\.tmp$`,
);
const QUARANTINE_ARTIFACT = new RegExp(`^\\.remove-(${UUID})$`);
/** A deleted Project's folder, waiting for its contents to be removed. */
const DELETED_FOLDER = new RegExp(`^\\.deleted-${UUID}$`);
/** A Project folder moved aside by a delete that has not finished. */
const RETIRING_FOLDER = new RegExp(`^\\.retiring-(.+)-${UUID}$`);
/**
 * Where names are bound through ctime (`fine-ctime`), how long a read or
 * listing waits before its final checks (see `assertOnlyName`): more than
 * one inode timestamp tick. Windows stamps about every 15.6 ms. APFS stamps
 * every link and unlink with a distinct, increasing nanosecond time, so macOS
 * needs no wait. Linux binds names through descriptors and never waits.
 */
const SETTLE_MS = process.platform === 'win32' ? 32 : 0;

/** The longest name most filesystems allow, in bytes. */
const NAME_MAX = 255;

/**
 * `.retiring-<projectId>-<uuid>`, or, when a long Project id would make the
 * name too long for the filesystem, `.retiring-~<hash>-<uuid>`. `~` cannot
 * start a Project id, so cleanup never mistakes a hash for one; it keeps such
 * a folder (it cannot ask whether that Project exists) and logs it.
 */
function retiringName(projectId: string, uuid: string) {
  const named = `.retiring-${projectId}-${uuid}`;
  if (Buffer.byteLength(named) <= NAME_MAX) return named;
  const hash = createHash('sha256')
    .update(projectId)
    .digest('hex')
    .slice(0, 40);
  return `.retiring-~${hash}-${uuid}`;
}
/**
 * Files this process is publishing on a platform whose publish is a link, by
 * "dev:ino": the only second name a Library file may have, and only until the
 * publish clears its staging name. Held in memory, so a crash leaves none.
 */
const PUBLISHING = new Set<string>();

function identityKey(info: LibraryStat) {
  return `${info.dev}:${info.ino}`;
}

/**
 * One name, or two only while this process publishes that very file and its
 * staging name has not been cleared yet. No name or rename can earn a file a
 * second name: an inode is recorded only when this process created it.
 */
function singlyNamed(info: LibraryStat) {
  return (
    info.nlink === 1n ||
    (info.nlink === 2n && PUBLISHING.has(identityKey(info)))
  );
}

const WINDOWS_DEVICE =
  /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9\u00b9\u00b2\u00b3]) *(?:\.|$)/i;

/**
 * Whether a file or folder of this path has a name Windows takes for a device,
 * also with an ending (`con.txt`). Station could store it there, but Explorer
 * can neither open nor delete it. Elsewhere it is a name like any other.
 */
export function namesWindowsDevice(path: string): boolean {
  return path.split('/').some((segment) => WINDOWS_DEVICE.test(segment));
}

/** Deepest folder nesting a deleted Project's removal descends. */
const REMOVAL_MAX_DEPTH = 128;
const SWEEP_PERIOD_MS = 5 * 60_000;
const logger = createLogger({ name: 'project-library-uploads' });
const PATH_CHANGE_ERRORS = new Set([
  'ENOENT',
  'ENOTDIR',
  'ELOOP',
  'EISDIR',
  'EEXIST',
  'EINVAL',
  'ENOTEMPTY',
  'EACCES',
  'EPERM',
]);

function refuseChangedPath(error: unknown): never {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  // The host refuses Station itself: not a race, and retrying will not help.
  if (code === 'EACCES' || code === 'EPERM')
    throw new ProjectLibraryPermissionError(
      'Station may not change this Library folder',
    );
  if (code === 'EBUSY')
    throw new ProjectLibraryBusyError('Library folder busy');
  if (code && PATH_CHANGE_ERRORS.has(code))
    throw new ProjectLibraryPathError('Library path changed');
  if (code) logger.warn('Unexpected Library file operation error', { code });
  throw error;
}

const LIBRARY_ERRORS = [
  ProjectLibraryPathError,
  ProjectLibraryNotFoundError,
  ProjectLibraryTooLargeError,
  ProjectLibraryUnavailableError,
];

function isChangedPath(error: unknown) {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return Boolean(code && PATH_CHANGE_ERRORS.has(code));
}

/** Every read or list failure is a Library refusal, including churn. */
function refuseLibraryAccess(error: unknown): never {
  if (LIBRARY_ERRORS.some((type) => error instanceof type)) throw error;
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT')
    throw new ProjectLibraryNotFoundError('Library file not found');
  if (code === 'EBUSY')
    throw new ProjectLibraryBusyError('Library folder busy');
  if (!code || !PATH_CHANGE_ERRORS.has(code))
    logger.warn('Unexpected Library read error', { code: code ?? 'none' });
  throw new ProjectLibraryPathError('Library path changed');
}

function errorCode(error: unknown) {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/** The modification time as the Library has always reported it: whole milliseconds, rounded. */
function modifiedAt(info: LibraryStat) {
  // Microseconds stay exact as a Number; rounding matches Node's number stats.
  return new Date(
    Math.round(Number(info.mtimeNs / 1000n) / 1000),
  ).toISOString();
}

/**
 * The same singly named file as `expected`, untouched by any link or unlink
 * since then (both update ctime).
 */
function sameLibraryFile(current: LibraryStat, expected: LibraryStat) {
  return (
    current.isFile() &&
    sameIdentity(current, expected) &&
    current.ctimeNs === expected.ctimeNs &&
    singlyNamed(current)
  );
}

function sameIdentity(actual: LibraryStat, expected: LibraryStat) {
  return actual.dev === expected.dev && actual.ino === expected.ino;
}
const MEDIA_TYPES: Record<string, string> = {
  csv: 'text/csv',
  gif: 'image/gif',
  htm: 'text/html',
  html: 'text/html',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  json: 'application/json',
  md: 'text/markdown',
  pdf: 'application/pdf',
  png: 'image/png',
  svg: 'image/svg+xml',
  tsv: 'text/tab-separated-values',
  txt: 'text/plain',
  webp: 'image/webp',
  xml: 'application/xml',
  yaml: 'text/yaml',
  yml: 'text/yaml',
};

function projectLibraryMediaType(relativePath: string): string {
  const name = relativePath.slice(relativePath.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return MEDIA_TYPES[extension] ?? 'application/octet-stream';
}

/**
 * The owner of files people add to a Project's Library (#5067). Each Project
 * has one folder under the Station home; the folder is the only copy. Nothing
 * here accepts a link as a Library entry. File mutations check the parent
 * and guard the identity moved into an operation-owned name.
 */
export class ProjectLibraryUploads {
  private readonly root: string;
  private readonly writes = createKeyedSerialQueue();
  private readonly nextSweep = new Map<string, number>();
  /** Retiring folder names a delete in this process still owns. */
  private readonly retiringNow = new Set<string>();
  private readonly projectExists?: (
    projectId: string,
  ) => boolean | Promise<boolean>;

  /**
   * `projectExists` lets cleanup decide what an interrupted delete left: a
   * folder whose Project still exists is restored, otherwise it is removed.
   * Without it such folders are kept.
   */
  constructor(input: {
    homeDir: string;
    projectExists?: (projectId: string) => boolean | Promise<boolean>;
  }) {
    this.root = join(resolve(input.homeDir), 'project-library');
    this.projectExists = input.projectExists;
  }

  /** The Project's Library folder, whether or not it exists yet. */
  folderFor(projectId: string): string {
    if (!PROJECT_ID.test(projectId))
      throw new ProjectLibraryPathError('Invalid Project id');
    return join(this.root, projectId);
  }

  /**
   * List the Project's Library through held directories. Each candidate name
   * is checked on its held parent without following links (and without
   * opening it), and subfolders are entered from that parent, so an entry
   * outside the Library never contributes a name, size or modification time.
   * A file with another name (a hard link) is left out, as reads refuse it.
   * Anything that cannot be checked is not listed. The first access after
   * startup, and later periodic ones, first sweep what an interrupted
   * operation left. Every failure is a Library refusal.
   */
  async list(
    projectId: string,
  ): Promise<{ uploads: ProjectLibraryUpload[]; truncated: boolean }> {
    this.folderFor(projectId);
    await this.sweepIfDue(projectId);
    return this.listUploads(projectId);
  }

  private async listUploads(
    projectId: string,
  ): Promise<{ uploads: ProjectLibraryUpload[]; truncated: boolean }> {
    const folder = this.folderFor(projectId);
    // In listing order; a file a later lookup does not confirm is cleared.
    const slots: (ProjectLibraryUpload | undefined)[] = [];
    const pending: {
      slot: number;
      folder: string;
      name: string;
      info: LibraryStat;
    }[] = [];
    let truncated = false;
    const walk = async (
      directory: LibraryReadDirectory,
      prefix: string,
    ): Promise<void> => {
      let names: string[];
      try {
        // Refuses the listing on a volume that cannot bind names.
        await directory.nameBinding();
        names = await directory.entries();
      } catch (error) {
        if (isChangedPath(error)) return;
        throw error;
      }
      names.sort((a, b) => a.localeCompare(b));
      for (const name of names) {
        if (truncated) break;
        const relativePath = prefix ? `${prefix}/${name}` : name;
        // Temporary writes and anything hidden or vendored stay out.
        if (!projectLibraryUploadPath(relativePath).ok) continue;
        let info: LibraryStat;
        try {
          info = await directory.stat(name);
        } catch {
          // Gone or not checkable from the held parent: not listed.
          continue;
        }
        if (info.isDirectory()) {
          try {
            await directory.withDirectory(name, async (child, identity) => {
              if (!identity.isDirectory() || !sameIdentity(identity, info))
                throw new ProjectLibraryPathError('Library path changed');
              await walk(child, relativePath);
            });
          } catch (error) {
            if (
              error instanceof ProjectLibraryPathError ||
              isChangedPath(error)
            )
              continue;
            throw error;
          }
          continue;
        }
        if (!info.isFile() || !singlyNamed(info)) continue;
        if (slots.length >= PROJECT_LIBRARY_LIST_MAX_UPLOADS) {
          truncated = true;
          break;
        }
        pending.push({ slot: slots.length, folder: prefix, name, info });
        slots.push({
          kind: 'upload',
          relativePath,
          byteLength: Number(info.size),
          mediaType: projectLibraryMediaType(relativePath),
          modifiedAt: modifiedAt(info),
        });
      }
    };
    try {
      await withLibraryReadDirectory(this.root, folder, (directory) =>
        walk(directory, ''),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { uploads: [], truncated: false };
      return refuseLibraryAccess(error);
    }
    await this.confirmListed(folder, slots, pending);
    const uploads = slots.filter(
      (upload): upload is ProjectLibraryUpload => upload !== undefined,
    );
    return { uploads, truncated };
  }

  /**
   * The second lookup of a listing (see `assertOnlyName`): after one settle,
   * each listed file must still be the same singly named file, unchanged.
   */
  private async confirmListed(
    folder: string,
    slots: (ProjectLibraryUpload | undefined)[],
    pending: {
      slot: number;
      folder: string;
      name: string;
      info: LibraryStat;
    }[],
  ) {
    if (!pending.length) return;
    await settle(SETTLE_MS);
    const byFolder = new Map<string, typeof pending>();
    for (const entry of pending)
      byFolder.set(entry.folder, [
        ...(byFolder.get(entry.folder) ?? []),
        entry,
      ]);
    for (const [prefix, entries] of byFolder) {
      const confirmed = new Set<number>();
      try {
        await withLibraryReadDirectory(
          this.root,
          join(folder, ...prefix.split('/').filter(Boolean)),
          async (directory) => {
            if ((await directory.nameBinding()) === 'descriptor-path') {
              const bound = await directory.boundStats(
                entries.map(({ name }) => name),
              );
              for (const { slot, name, info } of entries) {
                const current = bound.get(name);
                if (
                  !current?.isFile() ||
                  !sameIdentity(current, info) ||
                  !singlyNamed(current)
                )
                  continue;
                // Report the size and time of the file the descriptor proved.
                const listed = slots[slot];
                if (listed) {
                  listed.byteLength = Number(current.size);
                  listed.modifiedAt = modifiedAt(current);
                }
                confirmed.add(slot);
              }
              return;
            }
            for (const { slot, name, info } of entries) {
              try {
                if (sameLibraryFile(await directory.stat(name), info))
                  confirmed.add(slot);
              } catch {
                // Gone meanwhile: not listed.
              }
            }
          },
        );
      } catch (error) {
        if (
          error instanceof ProjectLibraryUnavailableError ||
          !isChangedPath(error)
        )
          throw error;
      }
      for (const { slot } of entries)
        if (!confirmed.has(slot)) slots[slot] = undefined;
    }
  }

  async write(
    projectId: string,
    relativePath: string,
    bytes: Uint8Array,
    isCurrent?: () => boolean | Promise<boolean>,
  ): Promise<ProjectLibraryUpload | undefined> {
    const path = this.parse(relativePath);
    // Only here: one that is there already can still be read and removed.
    if (process.platform === 'win32' && namesWindowsDevice(path))
      throw new ProjectLibraryReservedNameError('Windows keeps this name');
    if (bytes.byteLength > PROJECT_LIBRARY_UPLOAD_MAX_BYTES)
      throw new ProjectLibraryTooLargeError('Upload is too large');
    const folder = this.folderFor(projectId);
    return this.runMutation<ProjectLibraryUpload | undefined>(
      projectId,
      async () => {
        if (isCurrent && !(await isCurrent())) return undefined;
        await this.sweepDueArtifacts(projectId);
        const target = join(folder, ...path.split('/'));
        const parent = dirname(target);
        const previousParent = (await this.assertDirectories(parent)).at(-1);
        const existing = await this.statIfPresent(target);
        if (existing && !existing.isFile())
          throw new ProjectLibraryPathError('Upload path is not a file');
        const { uploads, truncated } = await this.listUploads(projectId);
        const size = uploads.reduce((sum, item) => sum + item.byteLength, 0);
        // Credit only what the listing counted: a file it left out (such as a
        // hard link) adds a whole new file and its full size.
        const replaced = uploads.find((item) => item.relativePath === path);
        if (
          truncated ||
          uploads.length + (replaced ? 0 : 1) >
            PROJECT_LIBRARY_LIST_MAX_UPLOADS ||
          size - (replaced?.byteLength ?? 0) + bytes.byteLength >
            PROJECT_LIBRARY_MAX_UPLOAD_BYTES
        )
          throw new ProjectLibraryFullError();
        await this.assertDirectories(parent);
        if (previousParent)
          await this.assertIdentity(
            previousParent.path,
            previousParent.identity,
          );
        await this.createDirectories(parent);
        await this.assertDirectories(parent);
        await this.assertInside(folder, parent, true);
        const parentIdentity = await lstat(parent, { bigint: true });
        return this.withCheckedDirectory(
          parent,
          parentIdentity,
          async (directory) => {
            const name = basename(target);
            const temporary = await directory.createUpload();
            let temporaryIdentity: LibraryStat | undefined;
            let publishing: string | undefined;
            let pinned: LibraryReadFile | undefined;
            let info: LibraryStat;
            try {
              try {
                temporaryIdentity = await temporary.stat();
                await this.assertDirectoryIdentity(parent, parentIdentity);
                await temporary.writeFile(bytes);
                await temporary.sync();
                info = await temporary.stat();
              } finally {
                await temporary.close();
              }
              if (isCurrent && !(await isCurrent())) return undefined;
              await this.assertDirectoryIdentity(parent, parentIdentity);
              await this.assertDirectoryFile(directory, temporary.name, info);
              // Publication quarantines the checked file and gives the staged
              // one a name that must still be free, so a file that appeared
              // meanwhile is never replaced. On macOS that is one no-replace
              // rename and the file never has two names. Where it is a link,
              // this process records the inode it created until its staging
              // name is cleared. A read while the name is briefly absent gets
              // a typed refusal.
              const displaced = existing
                ? await this.quarantine(directory, name, existing)
                : undefined;
              try {
                await this.assertDirectoryIdentity(parent, parentIdentity);
                await this.assertDirectoryFile(directory, temporary.name, info);
                if (directory.publishLeavesSource) {
                  // Hold the staged inode open while it is recorded: a file
                  // with an open descriptor is not freed, so its inode number
                  // cannot be reused by another file (an outside hard link)
                  // while the record would accept a second name for it.
                  pinned = await directory.openFile(temporary.name);
                  const held = await pinned.stat();
                  if (!held.isFile() || !sameIdentity(held, info))
                    throw new ProjectLibraryPathError('Library path changed');
                  publishing = identityKey(info);
                  PUBLISHING.add(publishing);
                }
                await directory.publish(temporary.name, name);
              } catch (error) {
                if (displaced)
                  await this.restoreQuarantine(directory, displaced, name);
                throw error;
              }
              if (displaced && existing)
                await this.cleanOwnedFile(directory, displaced, existing);
            } finally {
              if (temporaryIdentity)
                await this.cleanOwnedFile(
                  directory,
                  temporary.name,
                  temporaryIdentity,
                );
              if (publishing) PUBLISHING.delete(publishing);
              // Released only after the record is gone.
              await pinned?.close().catch(() => undefined);
            }
            return {
              kind: 'upload',
              relativePath: path,
              byteLength: Number(info.size),
              mediaType: projectLibraryMediaType(path),
              modifiedAt: modifiedAt(info),
            };
          },
        );
      },
    );
  }

  /**
   * Read one Library file through the held parent directory. The file is
   * opened relative to a descriptor reached one component at a time from the
   * Library root, then checked on the open handle: a regular file, the entry
   * the held directory names, and not linked to any other name (except while
   * this process publishes that file, where publication is a link). The name
   * is then looked up again before any byte is read and once more after, so
   * the bytes returned belong to a file whose only name was this Library name.
   * Every failure is a Library refusal.
   */
  async read(
    projectId: string,
    relativePath: string,
  ): Promise<{ upload: ProjectLibraryUpload; bytes: Buffer }> {
    const path = this.parse(relativePath);
    const folder = this.folderFor(projectId);
    const segments = path.split('/');
    const name = segments.pop() as string;
    await this.sweepIfDue(projectId);
    try {
      return await withLibraryReadDirectory(
        this.root,
        join(folder, ...segments),
        async (directory, parentIdentity) => {
          const binding = await directory.nameBinding();
          let entry: LibraryStat;
          let file: LibraryReadFile;
          try {
            entry = await directory.stat(name);
            if (!entry.isFile())
              throw new ProjectLibraryNotFoundError('Library file not found');
            file = await directory.openFile(name);
          } catch (error) {
            // A link at the final name is not a Library file.
            if ((error as NodeJS.ErrnoException).code === 'ELOOP')
              throw new ProjectLibraryNotFoundError('Library file not found');
            throw error;
          }
          try {
            return await this.readHeldFile(
              path,
              directory,
              name,
              file,
              entry,
              parentIdentity,
              binding,
            );
          } finally {
            await file.close();
          }
        },
      );
    } catch (error) {
      return refuseLibraryAccess(error);
    }
  }

  /**
   * Why a read checks the name again, before reading any byte and after.
   *
   * A link count on an open handle says how many names the inode has now, not
   * whether this Library name is still one of them. An attacker can link an
   * outside file in, let Station open it, then unlink the Library name,
   * leaving the outside name as the only one (count 1). The read must show
   * that the inode's only name is this Library name. Then the file is not
   * linked anywhere else, and one that is gets refused unread. An attacker
   * could pass only by removing every outside name first, which needs write
   * access to those folders and makes the file the Library's own; anyone who
   * can do that could equally move the file into the Library.
   *
   * A lookup of the name cannot show that alone. The kernel finds the entry
   * and then reads the inode, so an unlink landing in between reports the name
   * with one link although it is already gone; on APFS about 1% of lookups
   * during a link/unlink loop do. So each platform binds the open file to the
   * name in a way an unlink cannot fake:
   *
   * - Linux (`descriptor-path`). First the handle's stat must show one link.
   *   Then, after the directory's lock is taken and released (an unlink holds
   *   it exclusively until its entry is marked deleted),
   *   `/proc/self/fd/<fd>` must still name this directory's entry. That link
   *   names the entry the descriptor was opened through and reads
   *   "… (deleted)" for good once it is unlinked, even if the name is linked
   *   again. If the entry was still a link when the count was one, it was the
   *   only link. If its unlink had already lowered the count, the wait
   *   outlasts that unlink and the link reads "(deleted)". No timestamps, no
   *   waiting on a clock.
   * - macOS on APFS, and Windows on NTFS (`fine-ctime`). The name is looked up
   *   again: the same dev/ino with one link, and the ctime of the handle's
   *   first stat. Every link and unlink changes ctime, and those clocks give
   *   each a new value (APFS in nanoseconds; Windows after SETTLE_MS, more than
   *   one 15.6 ms tick). So an unchanged ctime means none completed in
   *   between, and the final checks fail if the attack had to unlink again.
   * - Any other volume (HFS+, FAT, exFAT, network volumes on macOS) stamps
   *   seconds or coarser, so `nameBinding` refuses with
   *   ProjectLibraryUnavailableError rather than weaken the check.
   *
   * Listings and the upload quota take each size and time from the same
   * binding: on Linux every listed entry is opened without read access and
   * confirmed through its descriptor. Elsewhere it is looked up again and
   * must show the same dev/ino, one link and the same ctime.
   */
  private async assertBound(
    directory: LibraryReadDirectory,
    name: string,
    file: LibraryReadFile,
    opened: LibraryStat,
    binding: LibraryNameBinding,
    afterRead: boolean,
  ) {
    if (binding === 'descriptor-path') {
      // The handle's count first, then the barrier and the descriptor's link.
      if (afterRead) {
        const current = await file.stat();
        if (
          !current.isFile() ||
          !sameIdentity(current, opened) ||
          !singlyNamed(current)
        )
          throw new ProjectLibraryPathError('Library file has other links');
      }
      if (!(await directory.stillNamed(file, name)))
        throw new ProjectLibraryPathError('Library path changed');
      return;
    }
    if (afterRead) {
      await settle(SETTLE_MS);
      if (!sameLibraryFile(await file.stat(), opened))
        throw new ProjectLibraryPathError('Library file has other links');
    }
    await this.assertOnlyName(directory, name, opened);
  }

  private async assertOnlyName(
    directory: LibraryReadDirectory,
    name: string,
    opened: LibraryStat,
  ) {
    let current: LibraryStat;
    try {
      current = await directory.stat(name);
    } catch (error) {
      if (errorCode(error) === 'ENOENT')
        throw new ProjectLibraryPathError('Library path changed');
      throw error;
    }
    if (!sameLibraryFile(current, opened))
      throw new ProjectLibraryPathError('Library file has other links');
  }

  private async readHeldFile(
    path: string,
    directory: LibraryReadDirectory,
    name: string,
    file: LibraryReadFile,
    entry: LibraryStat,
    parentIdentity: LibraryStat,
    binding: LibraryNameBinding,
  ) {
    const opened = await file.stat();
    if (
      !opened.isFile() ||
      !sameIdentity(opened, entry) ||
      opened.dev !== parentIdentity.dev
    )
      throw new ProjectLibraryPathError('Library path changed');
    // A Library file must not share its bytes with a name elsewhere.
    if (!singlyNamed(opened))
      throw new ProjectLibraryPathError('Library file has other links');
    if (opened.size > BigInt(PROJECT_LIBRARY_UPLOAD_MAX_BYTES))
      throw new ProjectLibraryTooLargeError('Library file is too large');
    await this.assertBound(directory, name, file, opened, binding, false);
    const size = Number(opened.size);
    const buffer = Buffer.allocUnsafe(size + 1);
    let length = 0;
    while (length < buffer.length) {
      const bytesRead = await file.read(
        buffer,
        length,
        buffer.length - length,
        length,
      );
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== size)
      throw new ProjectLibraryNotFoundError(
        'Library file changed while reading',
      );
    await this.assertBound(directory, name, file, opened, binding, true);
    const bytes = buffer.subarray(0, length);
    return {
      upload: {
        kind: 'upload' as const,
        relativePath: path,
        byteLength: bytes.byteLength,
        mediaType: projectLibraryMediaType(path),
        modifiedAt: modifiedAt(opened),
      },
      bytes,
    };
  }

  async remove(
    projectId: string,
    relativePath: string,
    isCurrent: () => boolean | Promise<boolean>,
  ): Promise<boolean> {
    const path = this.parse(relativePath);
    const folder = this.folderFor(projectId);
    return this.runMutation<boolean>(projectId, async () => {
      if (!(await isCurrent())) return false;
      await this.sweepDueArtifacts(projectId);
      const target = join(folder, ...path.split('/'));
      const parents = await this.assertDirectories(dirname(target));
      const info = await this.statIfPresent(target);
      if (!info?.isFile())
        throw new ProjectLibraryNotFoundError('Library file not found');
      await this.assertInside(folder, target, false);
      const parent = parents.at(-1);
      if (!parent || parent.path !== dirname(target))
        throw new ProjectLibraryPathError('Library path changed');
      await this.withCheckedDirectory(
        parent.path,
        parent.identity,
        async (directory) => {
          const name = basename(target);
          const quarantined = await this.quarantine(directory, name, info);
          try {
            await this.assertDirectoryIdentity(parent.path, parent.identity);
            await this.assertDirectoryFile(directory, quarantined, info);
            await directory.unlink(quarantined);
          } catch (error) {
            await this.restoreQuarantine(directory, quarantined, name);
            throw error;
          }
        },
      );
      for (let index = parents.length - 1; index > 0; index -= 1) {
        const directory = parents[index];
        if (directory.path === folder) break;
        try {
          const containing = parents[index - 1];
          await this.withCheckedDirectory(
            containing.path,
            containing.identity,
            async (opened) => {
              const name = basename(directory.path);
              const identity = await opened.stat(name);
              if (
                !identity.isDirectory() ||
                !sameIdentity(identity, directory.identity)
              )
                throw new ProjectLibraryPathError('Library path changed');
              await opened.rmdir(name);
            },
          );
        } catch {
          break;
        }
      }
      return true;
    });
  }

  /**
   * Delete a Project and its Library folder. The folder first moves aside to
   * `.retiring-<projectId>-<uuid>` in the held Library root; it moves back if
   * the record delete fails, and is never removed while the record may remain.
   * Once the record is gone it is renamed for cleanup and removed with the
   * held walk, which never follows a link. A removal that cannot finish (the
   * folder kept changing, say) is left for the next cleanup sweep rather than
   * reported as a failed delete, because the Project is already gone. If the
   * process stops while the folder is retiring, cleanup restores it when the
   * Project still exists and removes it when it does not.
   */
  async removeProject(
    projectId: string,
    deleteProject: () => Promise<void>,
  ): Promise<void> {
    this.folderFor(projectId);
    await this.writes.run(projectId, async () => {
      await this.sweepRetiredFolders();
      const uuid = randomUUID();
      const retiring = retiringName(projectId, uuid);
      const deleted = `.deleted-${uuid}`;
      this.retiringNow.add(retiring);
      try {
        let retired: LibraryStat | undefined;
        try {
          retired = await this.retireFolder(projectId, retiring);
        } catch (error) {
          refuseChangedPath(error);
        }
        if (!retired) {
          await deleteProject();
          this.nextSweep.delete(projectId);
          return;
        }
        const moved = retired;
        try {
          await deleteProject();
        } catch (error) {
          await this.restoreRetiredFolder(retiring, projectId, moved);
          throw error;
        }
        // Delete committed. A cleanup failure must not interrupt the remaining
        // schedule and terminal cleanup or invite a retry against a reused
        // slug (#6764), so it is logged and left for the next sweep. A folder
        // that replaced the retired one fails the identity check and is kept.
        this.nextSweep.delete(projectId);
        let cleaning = retiring;
        try {
          await this.withRoot(async (root) => {
            await this.assertDirectoryFile(root, retiring, moved, true);
            await root.rename(retiring, deleted);
            cleaning = deleted;
            await this.removeTree(root, deleted, 0);
          });
        } catch (error) {
          logger.warn("Could not clear a deleted Project's Library folder", {
            folder: cleaning,
            code: errorCode(error) ?? 'none',
          });
        }
      } finally {
        this.retiringNow.delete(retiring);
      }
    });
  }

  /**
   * The Project is gone: removes what is still here of it, also after a stop.
   * `false` while something is left.
   */
  async clearDeletedProject(projectId: string): Promise<boolean> {
    if (!existsSync(this.root)) return true;
    await this.removeProject(projectId, async () => {});
    return this.withRoot(
      async (root) =>
        !(await root.entries()).some(
          (name) =>
            name === projectId ||
            RETIRING_FOLDER.exec(name)?.[1] === projectId ||
            // These no longer say whose they were.
            DELETED_FOLDER.test(name),
        ),
    );
  }

  /** Move the Project folder aside in the held root; undefined when absent. */
  private async retireFolder(
    projectId: string,
    retiring: string,
  ): Promise<LibraryStat | undefined> {
    try {
      return await this.withRoot(async (root) => {
        let info: LibraryStat;
        try {
          info = await root.stat(projectId);
        } catch (error) {
          if (errorCode(error) === 'ENOENT') return undefined;
          throw error;
        }
        if (!info.isDirectory())
          throw new ProjectLibraryPathError('Library path is not a directory');
        await root.rename(projectId, retiring);
        try {
          await this.assertDirectoryFile(root, retiring, info, true);
        } catch (error) {
          // A different folder was moved aside: give the name back if free.
          await this.returnFolder(root, retiring, projectId);
          throw error;
        }
        return info;
      });
    } catch (error) {
      // No Library root yet means no folder to retire.
      if (errorCode(error) === 'ENOENT') return undefined;
      throw error;
    }
  }

  private async restoreRetiredFolder(
    retiring: string,
    projectId: string,
    expected: LibraryStat,
  ) {
    try {
      await this.withRoot(async (root) => {
        await this.assertDirectoryFile(root, retiring, expected, true);
        if (!(await this.returnFolder(root, retiring, projectId)))
          throw new ProjectLibraryPathError('Library path changed');
      });
    } catch {
      // Kept under its retiring name; cleanup restores it while the Project exists.
      logger.warn('Could not restore a Project Library folder', { retiring });
    }
  }

  /**
   * Rename `from` back to `projectId` only when that name is free, never
   * replacing what is there ({@link LibraryDirectory.renameFolderToFree}).
   * Any failure keeps the folder under `from` and is logged.
   */
  private async returnFolder(
    root: LibraryDirectory,
    from: string,
    projectId: string,
  ) {
    try {
      await root.renameFolderToFree(from, projectId);
      return true;
    } catch (error) {
      logger.warn('Could not return a Project Library folder', {
        code: errorCode(error) ?? 'none',
      });
      return false;
    }
  }

  private withRoot<T>(use: (root: LibraryDirectory) => Promise<T>) {
    return withLibraryDirectory(this.root, this.root, use);
  }

  /**
   * Remove `name` and everything below it through held directories. Each
   * entry is checked on its held parent without following links: anything but
   * a folder is unlinked there (a link is removed, never followed); a folder
   * is entered with a no-follow open from that parent, checked to be the same
   * folder, emptied, then removed. Names read by path on macOS are only
   * candidates, so a folder that still holds entries is listed again a bounded
   * number of times. An entry that changes kind meanwhile stops the removal,
   * which a later cleanup retries.
   */
  private async removeTree(
    parent: LibraryDirectory,
    name: string,
    depth: number,
  ): Promise<void> {
    let info: LibraryStat;
    try {
      info = await parent.stat(name);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return;
      throw error;
    }
    if (!info.isDirectory()) {
      try {
        await parent.unlink(name);
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error;
      }
      return;
    }
    if (depth >= REMOVAL_MAX_DEPTH)
      throw Object.assign(new Error('Library folder is nested too deeply'), {
        code: 'ENAMETOOLONG',
      });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await parent.withDirectory(name, async (child, identity) => {
          if (!identity.isDirectory() || !sameIdentity(identity, info))
            throw new ProjectLibraryPathError('Library path changed');
          for (const entry of await child.entries())
            await this.removeTree(child, entry, depth + 1);
        });
      } catch (error) {
        if (errorCode(error) === 'ENOENT') return;
        throw error;
      }
      try {
        await parent.rmdir(name);
        return;
      } catch (error) {
        const code = errorCode(error);
        if (code === 'ENOENT') return;
        if (code !== 'ENOTEMPTY' && code !== 'EEXIST') throw error;
      }
    }
    throw Object.assign(new Error('Library folder kept changing'), {
      code: 'ENOTEMPTY',
    });
  }

  private retiredSweep: Promise<void> | undefined;

  /**
   * Finish what interrupted deletes left in the Library root: remove each
   * `.deleted-*` folder, and for each `.retiring-<projectId>-*` folder no
   * delete here still owns, restore it if its Project exists (and its name is
   * free) or remove it if the Project is gone. A hashed `.retiring-~*` name,
   * or any folder without `projectExists`, is kept. This never throws: each
   * entry that cannot be finished is logged and left for the next sweep.
   */
  private sweepRetiredFolders() {
    this.retiredSweep ??= (async () => {
      try {
        await this.withRoot(async (root) => {
          for (const name of await root.entries()) {
            try {
              if (DELETED_FOLDER.test(name)) {
                await this.removeTree(root, name, 0);
                continue;
              }
              const retiring = RETIRING_FOLDER.exec(name);
              const projectId = retiring?.[1];
              if (!retiring || this.retiringNow.has(name)) continue;
              if (
                !projectId ||
                !PROJECT_ID.test(projectId) ||
                !this.projectExists
              ) {
                logger.warn('A retired Project Library folder is kept', {
                  name,
                });
                continue;
              }
              if (await this.projectExists(projectId)) {
                // Restore in that Project's own queue, after any write to it;
                // not awaited here, so a sweep running in that queue cannot wait on itself.
                void this.writes
                  .run(projectId, () => this.restoreLeftover(name, projectId))
                  .catch(() => undefined);
                continue;
              }
              const deleted = `.deleted-${randomUUID()}`;
              await root.rename(name, deleted);
              await this.removeTree(root, deleted, 0);
            } catch (error) {
              logger.warn('A deleted Project Library folder awaits cleanup', {
                code: errorCode(error) ?? 'none',
              });
            }
          }
        });
      } catch {
        // No Library root, or it is unavailable: nothing to sweep now.
      }
    })().finally(() => {
      this.retiredSweep = undefined;
    });
    return this.retiredSweep;
  }

  /**
   * Give a crash-left retiring folder back to its Project. This runs later, in
   * the Project's queue, possibly after a delete of that Project queued ahead
   * of it, so it asks again: a folder whose Project is gone is left for the
   * next sweep to remove.
   */
  private async restoreLeftover(name: string, projectId: string) {
    if (this.retiringNow.has(name)) return;
    if (!this.projectExists || !(await this.projectExists(projectId))) return;
    await this.withRoot(async (root) => {
      let info: LibraryStat;
      try {
        info = await root.stat(name);
      } catch {
        return; // Another sweep finished it.
      }
      if (info.isDirectory()) await this.returnFolder(root, name, projectId);
    }).catch(() => undefined);
  }

  /**
   * Reads and listings run the periodic sweep when it is due, in the Project's
   * mutation queue, so a crash leftover (a staging name beside a published
   * file) is cleared on the first access after startup.
   */
  private async sweepIfDue(projectId: string) {
    if (Date.now() < (this.nextSweep.get(projectId) ?? 0)) return;
    await this.writes
      .run(projectId, () => this.sweepDueArtifacts(projectId))
      .catch(() => undefined);
  }

  /**
   * Make each missing directory from its held parent, one level at a time.
   * Only the Station-owned Library root is created by name.
   */
  private async createDirectories(parent: string) {
    await mkdir(this.root, { recursive: true });
    await createLibraryDirectories(this.root, parent);
  }

  private runMutation<T>(projectId: string, run: () => Promise<T>) {
    return this.writes.run(projectId, run).catch(refuseChangedPath);
  }

  private async sweepDueArtifacts(projectId: string) {
    const now = Date.now();
    if (now < (this.nextSweep.get(projectId) ?? 0)) return;
    this.nextSweep.set(projectId, now + SWEEP_PERIOD_MS);
    await this.sweepRetiredFolders();
    const folder = this.folderFor(projectId);
    const sweep = async (
      path: string,
      expected: LibraryStat,
    ): Promise<void> => {
      await this.withCheckedDirectory(path, expected, async (directory) => {
        const entries = await readdir(path, { withFileTypes: true });
        await this.assertDirectoryIdentity(path, expected);
        for (const entry of entries) {
          try {
            const quarantine = QUARANTINE_ARTIFACT.exec(entry.name);
            if (
              entry.isFile() &&
              (UPLOAD_ARTIFACT.test(entry.name) || quarantine)
            ) {
              const identity = await directory.stat(entry.name);
              if (!identity.isFile()) continue;
              if (quarantine) {
                await this.recoverQuarantine(
                  directory,
                  entry.name,
                  quarantine[1],
                  identity,
                );
              } else {
                await this.cleanOwnedFile(directory, entry.name, identity);
              }
            } else if (
              entry.isDirectory() &&
              projectLibraryUploadPath(entry.name).ok
            ) {
              const child = await directory.stat(entry.name);
              if (child.isDirectory())
                await sweep(join(path, entry.name), child);
            }
          } catch {
            // An entry can disappear before the next sweep.
          }
        }
      });
    };
    try {
      await this.assertDirectories(folder);
      const identity = await this.statIfPresent(folder);
      if (identity?.isDirectory()) await sweep(folder, identity);
    } catch {
      // A moved Project folder can be swept on its next due mutation.
    }
  }

  private parse(relativePath: string): string {
    const parsed = projectLibraryUploadPath(relativePath);
    if (!parsed.ok) throw new ProjectLibraryPathError(parsed.reason);
    return parsed.path;
  }

  private async statIfPresent(path: string) {
    try {
      return await lstat(path, { bigint: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  private withCheckedDirectory<T>(
    parent: string,
    expected: LibraryStat,
    action: (directory: LibraryDirectory) => Promise<T>,
  ) {
    return withLibraryDirectory(
      this.root,
      parent,
      async (directory, identity) => {
        if (!identity.isDirectory() || !sameIdentity(identity, expected))
          throw new ProjectLibraryPathError('Library path changed');
        await this.assertDirectoryIdentity(parent, expected);
        return action(directory);
      },
    );
  }

  private async assertDirectoryFile(
    directory: LibraryDirectory,
    name: string,
    expected: LibraryStat,
    folder = false,
  ) {
    const actual = await directory.stat(name);
    const kind = folder ? actual.isDirectory() : actual.isFile();
    if (!kind || !sameIdentity(actual, expected))
      throw new ProjectLibraryPathError('Library path changed');
  }

  private async quarantine(
    directory: LibraryDirectory,
    target: string,
    expected: LibraryStat,
  ) {
    const quarantined = `.remove-${randomUUID()}`;
    await this.assertDirectoryFile(directory, target, expected);
    await directory.rename(target, quarantined);
    try {
      await this.assertDirectoryFile(directory, quarantined, expected);
    } catch (error) {
      await this.restoreQuarantine(directory, quarantined, target);
      throw error;
    }
    return quarantined;
  }

  private async restoreQuarantine(
    directory: LibraryDirectory,
    quarantined: string,
    target: string,
  ) {
    try {
      const identity = await directory.stat(quarantined);
      if (!identity.isFile()) return;
      try {
        await directory.link(quarantined, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const uuid = QUARANTINE_ARTIFACT.exec(quarantined)?.[1];
        if (!uuid) throw error;
        await this.recoverQuarantine(directory, quarantined, uuid, identity);
        return;
      }
      await this.cleanOwnedFile(directory, quarantined, identity);
    } catch {
      logger.warn('Could not restore a quarantined Library file', {
        quarantined,
      });
    }
  }

  private async recoverQuarantine(
    directory: LibraryDirectory,
    name: string,
    uuid: string,
    expected: LibraryStat,
  ) {
    // A previous operation may have stopped before it could restore the file.
    // Keep its bytes when the original name can no longer be recovered.
    const recovered = `Recovered Library file ${uuid}`;
    await this.assertDirectoryFile(directory, name, expected);
    try {
      await directory.link(name, recovered);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    await this.assertDirectoryFile(directory, recovered, expected);
    await this.cleanOwnedFile(directory, name, expected);
  }

  private async cleanOwnedFile(
    directory: LibraryDirectory,
    name: string,
    expected: LibraryStat,
  ) {
    try {
      await this.assertDirectoryFile(directory, name, expected);
      await directory.unlink(name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        logger.warn('Could not clear a Library temporary file', { name });
    }
  }

  private async assertDirectoryIdentity(path: string, expected: LibraryStat) {
    await this.assertDirectories(path);
    await this.assertIdentity(path, expected);
  }

  private async assertIdentity(
    path: string,
    expected: LibraryStat | undefined,
  ) {
    const current = await this.statIfPresent(path);
    if (current?.dev !== expected?.dev || current?.ino !== expected?.ino)
      throw new ProjectLibraryPathError('Library path changed');
  }

  private async assertDirectories(parent: string) {
    const checked: { path: string; identity: LibraryStat }[] = [];
    const directories = [parent];
    while (directories[0] !== this.root)
      directories.unshift(dirname(directories[0]));
    for (const directory of directories) {
      const info = await this.statIfPresent(directory);
      if (!info) break;
      if (!info.isDirectory())
        throw new ProjectLibraryPathError('Library path is not a directory');
      checked.push({ path: directory, identity: info });
    }
    return checked;
  }

  private async assertInside(
    folder: string,
    candidate: string,
    allowRoot: boolean,
  ): Promise<void> {
    const [root, resolved] = await Promise.all([
      realpath(folder),
      realpath(candidate),
    ]).catch(() => {
      throw new ProjectLibraryNotFoundError('Library file not found');
    });
    if (resolved === root && allowRoot) return;
    if (!isCanonicalPathStrictlyWithin(root, resolved))
      throw new ProjectLibraryPathError('Library path leaves the Library');
  }
}
