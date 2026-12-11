import { randomUUID } from 'node:crypto';
import { constants, type Dirent, type Stats } from 'node:fs';
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  unlink,
} from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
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
  type LibraryDirectory,
  withLibraryDirectory,
} from './project-library-directory.js';

/** A path the Library refuses: invalid, hidden, `node_modules`, or a link. */
export class ProjectLibraryPathError extends Error {}
export class ProjectLibraryNotFoundError extends Error {}
export class ProjectLibraryTooLargeError extends Error {}
export class ProjectLibraryFullError extends Error {}

const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,239}$/;
const logger = createLogger({ name: 'project-library-uploads' });
const PATH_CHANGE_ERRORS = new Set([
  'ENOENT',
  'ENOTDIR',
  'ELOOP',
  'EISDIR',
  'EEXIST',
]);

function refuseChangedPath(error: unknown): never {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code && PATH_CHANGE_ERRORS.has(code))
    throw new ProjectLibraryPathError('Library path changed');
  throw error;
}

function sameIdentity(actual: Stats, expected: Stats) {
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

  constructor(input: { homeDir: string }) {
    this.root = join(resolve(input.homeDir), 'project-library');
  }

  /** The Project's Library folder, whether or not it exists yet. */
  folderFor(projectId: string): string {
    if (!PROJECT_ID.test(projectId))
      throw new ProjectLibraryPathError('Invalid Project id');
    return join(this.root, projectId);
  }

  async list(
    projectId: string,
  ): Promise<{ uploads: ProjectLibraryUpload[]; truncated: boolean }> {
    const folder = this.folderFor(projectId);
    const uploads: ProjectLibraryUpload[] = [];
    let truncated = false;
    const walk = async (directory: string, prefix: string): Promise<void> => {
      let entries: Dirent[];
      try {
        const info = await lstat(directory);
        if (!info.isDirectory())
          throw new ProjectLibraryPathError('Library path is not a directory');
        entries = await readdir(directory, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (truncated) return;
        const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
        // Temporary writes and anything hidden or vendored stay out.
        if (!projectLibraryUploadPath(relativePath).ok) continue;
        const absolute = join(directory, entry.name);
        if (entry.isDirectory()) {
          await walk(absolute, relativePath);
          continue;
        }
        if (!entry.isFile()) continue;
        if (uploads.length >= PROJECT_LIBRARY_LIST_MAX_UPLOADS) {
          truncated = true;
          return;
        }
        const info = await lstat(absolute).catch(() => undefined);
        if (!info?.isFile()) continue;
        uploads.push({
          kind: 'upload',
          relativePath,
          byteLength: info.size,
          mediaType: projectLibraryMediaType(relativePath),
          modifiedAt: info.mtime.toISOString(),
        });
      }
    };
    await this.assertDirectories(folder);
    await walk(folder, '');
    return { uploads, truncated };
  }

  async write(
    projectId: string,
    relativePath: string,
    bytes: Uint8Array,
    isCurrent?: () => boolean | Promise<boolean>,
  ): Promise<ProjectLibraryUpload | undefined> {
    const path = this.parse(relativePath);
    if (bytes.byteLength > PROJECT_LIBRARY_UPLOAD_MAX_BYTES)
      throw new ProjectLibraryTooLargeError('Upload is too large');
    const folder = this.folderFor(projectId);
    return this.runMutation<ProjectLibraryUpload | undefined>(
      projectId,
      async () => {
        if (isCurrent && !(await isCurrent())) return undefined;
        const target = join(folder, ...path.split('/'));
        const parent = dirname(target);
        const previousParent = (await this.assertDirectories(parent)).at(-1);
        const existing = await this.statIfPresent(target);
        if (existing && !existing.isFile())
          throw new ProjectLibraryPathError('Upload path is not a file');
        const { uploads, truncated } = await this.list(projectId);
        const size = uploads.reduce((sum, item) => sum + item.byteLength, 0);
        if (
          truncated ||
          uploads.length + (existing ? 0 : 1) >
            PROJECT_LIBRARY_LIST_MAX_UPLOADS ||
          size - (existing?.size ?? 0) + bytes.byteLength >
            PROJECT_LIBRARY_MAX_UPLOAD_BYTES
        )
          throw new ProjectLibraryFullError();
        await this.assertDirectories(parent);
        if (previousParent)
          await this.assertIdentity(
            previousParent.path,
            previousParent.identity,
          );
        await mkdir(parent, { recursive: true });
        await this.assertDirectories(parent);
        await this.assertInside(folder, parent, true);
        const parentIdentity = await lstat(parent);
        const temporary = join(parent, `.upload-${randomUUID()}.tmp`);
        await this.assertDirectoryIdentity(parent, parentIdentity);
        const handle = await open(temporary, 'wx', 0o600);
        let temporaryIdentity: Stats | undefined;
        let info: Stats;
        try {
          try {
            temporaryIdentity = await handle.stat();
            await this.assertDirectoryIdentity(parent, parentIdentity);
            await this.assertIdentity(temporary, temporaryIdentity);
            await handle.writeFile(bytes);
            await handle.sync();
            info = await handle.stat();
          } finally {
            await handle.close();
          }
          if (isCurrent && !(await isCurrent())) return undefined;
          await this.assertDirectoryIdentity(parent, parentIdentity);
          await this.assertIdentity(temporary, temporaryIdentity);
          await this.withCheckedDirectory(
            parent,
            parentIdentity,
            async (directory) => {
              const name = basename(target);
              const upload = basename(temporary);
              await this.assertDirectoryFile(directory, upload, info);
              const displaced = existing
                ? await this.quarantine(directory, name, existing)
                : undefined;
              try {
                await this.assertDirectoryIdentity(parent, parentIdentity);
                // Exclusive publication preserves any entry created in the meantime.
                await directory.link(upload, name);
              } catch (error) {
                if (displaced)
                  await this.restoreQuarantine(directory, displaced, name);
                throw error;
              }
              if (displaced && existing) {
                try {
                  await this.assertDirectoryFile(
                    directory,
                    displaced,
                    existing,
                  );
                  await directory.unlink(displaced);
                } catch {
                  logger.warn('Could not clear a quarantined Library file', {
                    quarantined: displaced,
                  });
                }
              }
            },
          );
        } finally {
          if (temporaryIdentity)
            await this.removeOwnedFile(temporary, temporaryIdentity);
        }
        return {
          kind: 'upload',
          relativePath: path,
          byteLength: info.size,
          mediaType: projectLibraryMediaType(path),
          modifiedAt: info.mtime.toISOString(),
        };
      },
    );
  }

  async read(
    projectId: string,
    relativePath: string,
  ): Promise<{ upload: ProjectLibraryUpload; bytes: Buffer }> {
    const path = this.parse(relativePath);
    const folder = this.folderFor(projectId);
    const target = join(folder, ...path.split('/'));
    await this.assertDirectories(dirname(target));
    const info = await this.statIfPresent(target);
    if (!info?.isFile())
      throw new ProjectLibraryNotFoundError('Library file not found');
    await this.assertInside(folder, target, false);
    if (info.size > PROJECT_LIBRARY_UPLOAD_MAX_BYTES)
      throw new ProjectLibraryTooLargeError('Library file is too large');
    const handle = await open(
      target,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    let bytes: Buffer;
    try {
      const opened = await handle.stat();
      if (
        !opened.isFile() ||
        opened.dev !== info.dev ||
        opened.ino !== info.ino
      )
        throw new ProjectLibraryNotFoundError('Library file not found');
      if (opened.size > PROJECT_LIBRARY_UPLOAD_MAX_BYTES)
        throw new ProjectLibraryTooLargeError('Library file is too large');
      const buffer = Buffer.allocUnsafe(opened.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(
          buffer,
          length,
          buffer.length - length,
          length,
        );
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length !== opened.size)
        throw new ProjectLibraryNotFoundError(
          'Library file changed while reading',
        );
      bytes = buffer.subarray(0, length);
    } finally {
      await handle.close();
    }
    return {
      upload: {
        kind: 'upload',
        relativePath: path,
        byteLength: bytes.byteLength,
        mediaType: projectLibraryMediaType(path),
        modifiedAt: info.mtime.toISOString(),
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

  async removeProject(
    projectId: string,
    deleteProject: () => Promise<void>,
  ): Promise<void> {
    const folder = this.folderFor(projectId);
    await this.writes.run(projectId, async () => {
      await this.assertDirectories(this.root);
      const exists = await this.statIfPresent(folder);
      if (!exists) return deleteProject();
      if (!exists.isDirectory())
        throw new ProjectLibraryPathError('Library path is not a directory');
      const retired = join(this.root, `.deleted-${randomUUID()}`);
      await this.assertDirectories(this.root);
      await this.assertIdentity(folder, exists);
      await rename(folder, retired);
      try {
        await deleteProject();
      } catch (error) {
        await this.assertDirectories(this.root);
        await this.assertIdentity(retired, exists);
        await this.assertIdentity(folder, undefined);
        await rename(retired, folder);
        throw error;
      }
      await this.assertDirectories(this.root);
      await this.assertIdentity(retired, exists);
      await rm(retired, { recursive: true, force: true });
    });
  }

  private runMutation<T>(projectId: string, run: () => Promise<T>) {
    return this.writes.run(projectId, run).catch(refuseChangedPath);
  }

  private parse(relativePath: string): string {
    const parsed = projectLibraryUploadPath(relativePath);
    if (!parsed.ok) throw new ProjectLibraryPathError(parsed.reason);
    return parsed.path;
  }

  private async statIfPresent(path: string) {
    try {
      return await lstat(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  private withCheckedDirectory<T>(
    parent: string,
    expected: Stats,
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
    expected: Stats,
  ) {
    const actual = await directory.stat(name);
    if (!actual.isFile() || !sameIdentity(actual, expected))
      throw new ProjectLibraryPathError('Library path changed');
  }

  private async quarantine(
    directory: LibraryDirectory,
    target: string,
    expected: Stats,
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
      // Link refuses to replace an occupied original name.
      await directory.link(quarantined, target);
      await directory.unlink(quarantined);
    } catch {
      logger.warn('Could not restore a quarantined Library file', {
        quarantined,
      });
    }
  }

  private async removeOwnedFile(path: string, expected: Stats) {
    try {
      // The unpredictable name and the inode tie cleanup to this operation,
      // even when a directory changed while the exclusive open was pending.
      await this.assertIdentity(path, expected);
      await unlink(path);
    } catch {
      // Cleanup cannot take ownership of a replacement.
    }
  }

  private async assertDirectoryIdentity(path: string, expected: Stats) {
    await this.assertDirectories(path);
    await this.assertIdentity(path, expected);
  }

  private async assertIdentity(path: string, expected: Stats | undefined) {
    const current = await this.statIfPresent(path);
    if (current?.dev !== expected?.dev || current?.ino !== expected?.ino)
      throw new ProjectLibraryPathError('Library path changed');
  }

  private async assertDirectories(parent: string) {
    const checked: { path: string; identity: Stats }[] = [];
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
