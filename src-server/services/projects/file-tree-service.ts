import {
  closeSync,
  constants,
  type Dirent,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  lstat as lstatAsync,
  open,
  readdir as readdirAsync,
  realpath as realpathAsync,
  stat as statAsync,
} from 'node:fs/promises';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';
import { fileTreeOps } from '../../telemetry/metrics.js';
import { createLogger } from '../../utils/logger.js';
import {
  FileMentionIndex,
  WALK_SKIP_DIRS as SKIP_DIRS,
} from './file-mention-index.js';

const logger = createLogger({ name: 'file-tree-service' });

export interface FileEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
  modified?: string;
  children?: FileEntry[];
}

const MAX_ENTRIES = 500;
const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;
const SEARCH_SPARE_CANDIDATES = 16;

export class FilePreviewError extends Error {
  constructor(
    public readonly code:
      | 'file-too-large'
      | 'binary-file'
      | 'not-a-file'
      | 'not-found',
    message: string,
  ) {
    super(message);
    this.name = 'FilePreviewError';
  }
}

export class FileTreeService {
  private readonly mentionIndex: FileMentionIndex;

  constructor(options: { mentionIndex?: FileMentionIndex } = {}) {
    this.mentionIndex = options.mentionIndex ?? new FileMentionIndex();
  }

  async listDirectory(
    dirPath: string,
    opts?: { depth?: number; maxEntries?: number },
  ): Promise<FileEntry[]> {
    fileTreeOps.add(1, { operation: 'listDirectory' });
    const depth = opts?.depth ?? 3;
    const maxEntries = opts?.maxEntries ?? MAX_ENTRIES;
    const results: FileEntry[] = [];
    const realRoot = await realpathAsync(dirPath);
    await this._walk(realRoot, realRoot, depth, maxEntries, results);
    return this._buildTree(results);
  }

  private _buildTree(flat: FileEntry[]): FileEntry[] {
    const map = new Map<string, FileEntry>();
    const roots: FileEntry[] = [];
    // Create entries with children arrays for directories
    for (const entry of flat) {
      const node: FileEntry =
        entry.type === 'directory' ? { ...entry, children: [] } : { ...entry };
      map.set(entry.path, node);
    }
    for (const node of map.values()) {
      const sep = node.path.lastIndexOf('/');
      const parentPath = sep > 0 ? node.path.substring(0, sep) : '';
      const parent = parentPath ? map.get(parentPath) : undefined;
      if (parent?.children) parent.children.push(node);
      else roots.push(node);
    }
    return roots;
  }

  private async _walk(
    base: string,
    current: string,
    depth: number,
    maxEntries: number,
    results: FileEntry[],
  ): Promise<void> {
    if (depth < 0 || results.length >= maxEntries) return;
    let entries: Dirent[];
    try {
      entries = await readdirAsync(current, { withFileTypes: true });
    } catch (e) {
      logger.debug('Failed to read directory', { path: current, error: e });
      return;
    }
    for (const entry of entries) {
      if (results.length >= maxEntries) break;
      if (entry.isSymbolicLink()) continue;
      const name = entry.name;
      const fullPath = join(current, name);
      try {
        if ((await lstatAsync(fullPath)).isSymbolicLink()) continue;
      } catch (e) {
        logger.debug('Failed to inspect directory entry', {
          path: fullPath,
          error: e,
        });
        continue;
      }
      let resolvedPath: string;
      try {
        resolvedPath = await realpathAsync(fullPath);
        this._assertWithin(base, resolvedPath, name);
      } catch (e) {
        // Do not disclose an escaped symlink through the directory listing.
        logger.debug('Skipping path outside workspace', {
          path: fullPath,
          error: e,
        });
        continue;
      }
      let stat: Awaited<ReturnType<typeof statAsync>>;
      try {
        stat = await statAsync(resolvedPath);
      } catch (e) {
        logger.debug('Failed to stat file', { path: fullPath, error: e });
        continue;
      }
      const isDir = stat.isDirectory();
      if (isDir && SKIP_DIRS.has(name)) continue;
      results.push({
        name,
        path: relative(base, fullPath),
        type: isDir ? 'directory' : 'file',
        size: isDir ? undefined : stat.size,
        modified: stat.mtime.toISOString(),
      });
      if (isDir && depth > 0) {
        await this._walk(base, resolvedPath, depth - 1, maxEntries, results);
      }
    }
  }

  /**
   * Ranked `@` mention lookup (#6603). The per-workspace index decides which
   * paths to consider; each returned path is then checked on disk exactly as
   * the old walk checked it (no symlink, realpath inside the workspace), so
   * a stale or hostile index entry is dropped rather than disclosed.
   * `scanTruncated` means the answer may be incomplete: the index hit its
   * cap, or more paths matched than `maxResults`.
   */
  async searchFiles(
    dirPath: string,
    query: string,
    maxResults = 50,
  ): Promise<{ entries: FileEntry[]; scanTruncated: boolean }> {
    fileTreeOps.add(1, { operation: 'searchFiles' });
    const base = this._realWorkspaceRoot(dirPath);
    const limit = Math.max(1, Math.floor(maxResults));
    // A few spares cover candidates that vanished since the index was built.
    const ranked = await this.mentionIndex.query(
      base,
      query,
      limit + SEARCH_SPARE_CANDIDATES,
    );
    const verified = await Promise.all(
      ranked.candidates.map((candidate) =>
        this._verifiedEntry(base, candidate.path),
      ),
    );
    const entries: FileEntry[] = [];
    let dropped = false;
    for (const entry of verified) {
      if (!entry) dropped = true;
      else if (entries.length < limit) entries.push(entry);
    }
    if (dropped) this.mentionIndex.markStale(base);
    return {
      entries,
      scanTruncated: ranked.truncated || ranked.matched > limit,
    };
  }

  private async _verifiedEntry(
    base: string,
    rel: string,
  ): Promise<FileEntry | undefined> {
    const fullPath = join(base, ...rel.split('/'));
    try {
      if ((await lstatAsync(fullPath)).isSymbolicLink()) return undefined;
      const resolvedPath = await realpathAsync(fullPath);
      this._assertWithin(base, resolvedPath, rel);
      const stat = await statAsync(resolvedPath);
      const isDir = stat.isDirectory();
      return {
        name: basename(resolvedPath),
        path: relative(base, resolvedPath),
        type: isDir ? 'directory' : 'file',
        size: isDir ? undefined : stat.size,
        modified: stat.mtime.toISOString(),
      };
    } catch {
      return undefined;
    }
  }

  async readFile(filePath: string): Promise<string> {
    fileTreeOps.add(1, { operation: 'readFile' });
    return this.readFilePreviewWithin(dirname(filePath), basename(filePath));
  }

  /**
   * Read a file at `rel` (a path relative to the workspace `root`), guaranteeing
   * the target stays inside `root`. The file tree emits workspace-relative
   * paths, so previewing/attaching a file must resolve against the project
   * working directory — not the server's process.cwd() — and must reject
   * traversal payloads, exactly like the workspace mutations.
   */
  async readFileWithin(root: string, rel: string): Promise<string> {
    fileTreeOps.add(1, { operation: 'readFileWithin' });
    return this.readFilePreviewWithin(root, rel);
  }

  /** Bounded, yielding reader for the coding preview endpoint. */
  async readFilePreviewWithin(root: string, rel: string): Promise<string> {
    fileTreeOps.add(1, { operation: 'readFilePreviewWithin' });
    if (!rel?.trim()) throw new Error('path required');
    try {
      const realRoot = await realpathAsync(root);
      const abs = resolve(realRoot, rel);
      this._assertWithin(realRoot, abs, rel);
      const entryStat = await lstatAsync(abs);
      if (entryStat.isSymbolicLink())
        throw new Error(`Symlink target is not allowed: ${rel}`);
      const resolved = await realpathAsync(abs);
      this._assertWithin(realRoot, resolved, rel);
      if (!entryStat.isFile())
        throw new FilePreviewError(
          'not-a-file',
          'Only regular files can be previewed.',
        );
      const handle = await open(
        resolved,
        constants.O_RDONLY |
          (constants.O_NONBLOCK ?? 0) |
          (constants.O_NOFOLLOW ?? 0),
      );
      try {
        const stat = await handle.stat();
        if (!stat.isFile())
          throw new FilePreviewError(
            'not-a-file',
            'Only regular files can be previewed.',
          );
        const tooLarge = () =>
          new FilePreviewError(
            'file-too-large',
            'This file is too large to preview. The limit is 2 MiB. Open it in an editor instead.',
          );
        if (stat.size > MAX_PREVIEW_BYTES) throw tooLarge();
        // Small files need only their observed size plus an EOF probe. Grow
        // on demand, retaining one overflow byte to refuse concurrent growth.
        let buffer = Buffer.alloc(Math.min(8192, stat.size + 1));
        let length = 0;
        while (length <= MAX_PREVIEW_BYTES) {
          if (length === buffer.length) {
            const capacity = Math.min(
              MAX_PREVIEW_BYTES + 1,
              Math.max(buffer.length * 2, stat.size + 1),
            );
            const grown = Buffer.alloc(capacity);
            buffer.copy(grown, 0, 0, length);
            buffer = grown;
          }
          const remaining = buffer.length - length;
          const readLength =
            length < 8192 ? Math.min(8192 - length, remaining) : remaining;
          const next = await handle.read(buffer, length, readLength, length);
          if (next.bytesRead === 0) break;
          if (
            length < 8192 &&
            buffer.subarray(length, length + next.bytesRead).includes(0)
          )
            throw new FilePreviewError(
              'binary-file',
              'This file appears to be binary and cannot be previewed.',
            );
          length += next.bytesRead;
        }
        if (length > MAX_PREVIEW_BYTES) throw tooLarge();
        return buffer.toString('utf8', 0, length);
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        throw new FilePreviewError('not-found', `Not found: ${rel}`);
      throw error;
    }
  }

  /** Atomic bounded UTF-8 replacement used by server-owned workspace flows. */
  writeTextFileWithin(root: string, rel: string, content: string): FileEntry {
    fileTreeOps.add(1, { operation: 'writeTextFileWithin' });
    if (Buffer.byteLength(content, 'utf8') > 512 * 1024)
      throw new Error('Text file exceeds workspace write budget');
    const lexical = this._lexicalPathWithin(root, rel);
    const existing = existsSync(lexical.abs);
    const target = existing
      ? {
          realRoot: lexical.realRoot,
          abs: this._resolveExistingWithin(root, rel),
        }
      : this._resolveNewWithin(root, rel);
    this._ensureParentWithin(target.realRoot, target.abs, rel);
    const temporary = `${target.abs}.station-replace-${process.pid}`;
    this._assertWithin(target.realRoot, temporary, rel);
    // Only clean up a staging file we created, and only until rename owns it.
    const fd = openSync(temporary, 'wx');
    try {
      try {
        writeFileSync(fd, content);
      } finally {
        closeSync(fd);
      }
      renameSync(temporary, target.abs);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
    this.mentionIndex.invalidate(target.abs);
    const resolved = realpathSync(target.abs);
    this._assertWithin(target.realRoot, resolved, rel);
    return this._entryFor(target.realRoot, resolved);
  }

  // ── Mutations ─────────────────────────────────────────────────────────────
  // All mutations are workspace-scoped: `root` is the project working
  // directory and the target is a path relative to it. `_lexicalPathWithin`
  // realpath-resolves the root and rejects anything that escapes it, so a
  // traversal payload (`../../etc/passwd`, an absolute path, or the root
  // itself) can never reach disk. Containment lives in `_assertWithin` alone —
  // one policy, shared by the mutation paths and by the directory walk, which
  // additionally re-checks each resolved entry so an escaping symlink is never
  // disclosed through a listing.

  private _realWorkspaceRoot(root: string): string {
    if (!existsSync(root)) throw new Error(`Workspace not found: ${root}`);
    return realpathSync(root);
  }

  private _lexicalPathWithin(
    root: string,
    rel: string,
  ): {
    realRoot: string;
    abs: string;
  } {
    if (!rel?.trim()) throw new Error('path required');
    const realRoot = this._realWorkspaceRoot(root);
    const abs = resolve(realRoot, rel);
    this._assertWithin(realRoot, abs, rel);
    return { realRoot, abs };
  }

  private _assertWithin(
    realRoot: string,
    target: string,
    original: string,
    allowRoot = false,
  ): void {
    const rrel = relative(realRoot, target);
    if (
      (!allowRoot && rrel === '') ||
      rrel.startsWith('..') ||
      isAbsolute(rrel)
    ) {
      throw new Error(`Path escapes workspace: ${original}`);
    }
  }

  private _resolveExistingWithin(root: string, rel: string): string {
    const { realRoot, abs } = this._lexicalPathWithin(root, rel);
    if (!existsSync(abs)) throw new Error(`Not found: ${rel}`);
    if (lstatSync(abs).isSymbolicLink()) {
      throw new Error(`Symlink target is not allowed: ${rel}`);
    }
    const resolved = realpathSync(abs);
    this._assertWithin(realRoot, resolved, rel);
    return resolved;
  }

  /**
   * Validate the deepest existing parent before a create/rename destination.
   * A later filesystem swap remains a platform TOCTOU limitation; callers use
   * exclusive file creation and post-create realpath verification to narrow it.
   */
  private _resolveNewWithin(
    root: string,
    rel: string,
  ): {
    realRoot: string;
    abs: string;
  } {
    const target = this._lexicalPathWithin(root, rel);
    if (existsSync(target.abs))
      throw Object.assign(new Error(`Already exists: ${rel}`), {
        code: 'EEXIST',
      });
    let parent = dirname(target.abs);
    while (!existsSync(parent)) parent = dirname(parent);
    this._assertWithin(target.realRoot, realpathSync(parent), rel, true);
    return target;
  }

  private _ensureParentWithin(
    realRoot: string,
    abs: string,
    rel: string,
  ): void {
    mkdirSync(dirname(abs), { recursive: true });
    this._assertWithin(realRoot, realpathSync(dirname(abs)), rel, true);
  }

  private _entryFor(realRoot: string, abs: string): FileEntry {
    const stat = statSync(abs);
    const isDir = stat.isDirectory();
    return {
      name: basename(abs),
      path: relative(realRoot, abs),
      type: isDir ? 'directory' : 'file',
      size: isDir ? undefined : stat.size,
      modified: stat.mtime.toISOString(),
    };
  }

  /** Create an empty file or a directory at `rel` within `root`. */
  createEntry(
    root: string,
    rel: string,
    type: 'file' | 'directory',
  ): FileEntry {
    fileTreeOps.add(1, { operation: 'createEntry' });
    const { realRoot, abs } = this._resolveNewWithin(root, rel);
    if (type === 'directory') {
      this._ensureParentWithin(realRoot, abs, rel);
      mkdirSync(abs);
    } else {
      this._ensureParentWithin(realRoot, abs, rel);
      writeFileSync(abs, '', { flag: 'wx' });
    }
    this.mentionIndex.invalidate(abs);
    const resolved = realpathSync(abs);
    this._assertWithin(realRoot, resolved, rel);
    return this._entryFor(realRoot, resolved);
  }

  /** Rename or move `from` to `to`, both within `root`. */
  renameEntry(root: string, from: string, to: string): FileEntry {
    fileTreeOps.add(1, { operation: 'renameEntry' });
    const absFrom = this._resolveExistingWithin(root, from);
    const { realRoot, abs: absTo } = this._resolveNewWithin(root, to);
    this._ensureParentWithin(realRoot, absTo, to);
    renameSync(absFrom, absTo);
    this.mentionIndex.invalidate(absFrom);
    this.mentionIndex.invalidate(absTo);
    const resolved = realpathSync(absTo);
    this._assertWithin(realRoot, resolved, to);
    return this._entryFor(realRoot, resolved);
  }

  /** Delete a file or directory (recursively) at `rel` within `root`. */
  deleteEntry(root: string, rel: string): void {
    fileTreeOps.add(1, { operation: 'deleteEntry' });
    const abs = this._resolveExistingWithin(root, rel);
    rmSync(abs, { recursive: true, force: true });
    this.mentionIndex.invalidate(abs);
  }
}
