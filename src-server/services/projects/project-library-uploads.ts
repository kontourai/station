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
  rmdir,
  unlink,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  PROJECT_LIBRARY_LIST_MAX_UPLOADS,
  PROJECT_LIBRARY_MAX_UPLOAD_BYTES,
  PROJECT_LIBRARY_UPLOAD_MAX_BYTES,
  type ProjectLibraryUpload,
  projectLibraryUploadPath,
} from '@kontourai/station-contracts/project-library';
import { createKeyedSerialQueue } from '../../utils/keyed-serial-queue.js';
import { isCanonicalPathStrictlyWithin } from '../../utils/path-containment.js';

/** A path the Library refuses: invalid, hidden, `node_modules`, or a link. */
export class ProjectLibraryPathError extends Error {}
export class ProjectLibraryNotFoundError extends Error {}
export class ProjectLibraryTooLargeError extends Error {}
export class ProjectLibraryFullError extends Error {}

const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,239}$/;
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
 * here follows a symbolic link: a link inside the folder is neither listed nor
 * read, and a write never lands through one.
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
    return this.writes.run(projectId, async () => {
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
        await this.assertIdentity(previousParent.path, previousParent.identity);
      await mkdir(parent, { recursive: true });
      await this.assertDirectories(parent);
      await this.assertInside(folder, parent, true);
      const parentIdentity = await lstat(parent);
      const temporary = join(dirname(target), `.upload-${randomUUID()}.tmp`);
      const handle = await open(temporary, 'wx');
      let temporaryIdentity: Stats | undefined;
      try {
        try {
          temporaryIdentity = await handle.stat();
          await handle.writeFile(bytes);
          await handle.sync();
        } finally {
          await handle.close();
        }
        if (isCurrent && !(await isCurrent())) return undefined;
        await this.assertDirectories(parent);
        await this.assertIdentity(parent, parentIdentity);
        await this.assertIdentity(temporary, temporaryIdentity);
        await this.assertIdentity(target, existing);
        await rename(temporary, target);
        temporaryIdentity = undefined;
      } finally {
        if (temporaryIdentity) {
          await this.removeTemporary(temporary, temporaryIdentity).catch(
            () => undefined,
          );
        }
      }
      const info = await lstat(target);
      return {
        kind: 'upload',
        relativePath: path,
        byteLength: info.size,
        mediaType: projectLibraryMediaType(path),
        modifiedAt: info.mtime.toISOString(),
      };
    });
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
    return this.writes.run(projectId, async () => {
      if (!(await isCurrent())) return false;
      const target = join(folder, ...path.split('/'));
      const parents = await this.assertDirectories(dirname(target));
      const info = await this.statIfPresent(target);
      if (!info?.isFile())
        throw new ProjectLibraryNotFoundError('Library file not found');
      await this.assertInside(folder, target, false);
      await this.assertDirectories(dirname(target));
      const parent = parents.at(-1);
      if (parent) await this.assertIdentity(parent.path, parent.identity);
      await this.assertIdentity(target, info);
      await unlink(target);
      for (const directory of parents.reverse()) {
        if (directory.path === folder) break;
        try {
          await this.assertDirectories(dirname(directory.path));
          await this.assertIdentity(directory.path, directory.identity);
          await rmdir(directory.path);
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

  private async removeTemporary(path: string, expected: Stats) {
    await this.assertDirectories(dirname(path));
    await this.assertIdentity(path, expected);
    await unlink(path);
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
