import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { isCanonicalPathStrictlyWithin } from '../utils/path-containment.js';

export const MAX_MEMORY_FILE_ANCHORS = 4;
const MAX_FILE_BYTES = 256 * 1024;

export interface MemoryFileAnchor {
  projectSlug: string;
  path: string;
  fingerprint?: string;
}

export type MemoryWorkspace = (projectSlug: string) => string | undefined;

export interface MemoryWorkspaceCoordinate {
  projectSlug: string;
  cwd: string;
}

export function isMemoryAnchorPath(path: string): boolean {
  return (
    path.length <= 240 &&
    path
      .split('/')
      .every(
        (segment) =>
          /^[\w. -]+$/.test(segment) &&
          !/[. ]$/.test(segment) &&
          segment.toLowerCase() !== '.git' &&
          !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment),
      )
  );
}

type FileFingerprint =
  | { kind: 'present'; hash: string }
  | { kind: 'missing' | 'unavailable' };

export async function memoryFileFingerprint(
  workspace: string | undefined,
  relativePath: string,
): Promise<FileFingerprint> {
  if (!workspace || !isMemoryAnchorPath(relativePath))
    return { kind: 'unavailable' };
  try {
    const root = await realpath(workspace);
    const candidate = join(root, relativePath);
    const info = await lstat(candidate);
    if (!info.isFile() || info.nlink !== 1 || info.size > MAX_FILE_BYTES)
      return { kind: 'unavailable' };
    const target = await realpath(candidate);
    if (!isCanonicalPathStrictlyWithin(root, target))
      return { kind: 'unavailable' };
    const fd = await open(
      target,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    );
    try {
      const opened = await fd.stat();
      if (
        !opened.isFile() ||
        opened.dev !== info.dev ||
        opened.ino !== info.ino ||
        opened.size !== info.size
      )
        return { kind: 'unavailable' };
      const bytes = Buffer.alloc(info.size + 1);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await fd.read(
          bytes,
          length,
          bytes.length - length,
          null,
        );
        if (!bytesRead) break;
        length += bytesRead;
      }
      const after = await fd.stat();
      if (
        length !== info.size ||
        after.size !== info.size ||
        after.mtimeMs !== info.mtimeMs ||
        after.ctimeMs !== info.ctimeMs ||
        (await realpath(candidate)) !== target
      )
        return { kind: 'unavailable' };
      return {
        kind: 'present',
        hash: createHash('sha256')
          .update(bytes.subarray(0, length))
          .digest('hex'),
      };
    } finally {
      await fd.close();
    }
  } catch (error) {
    return {
      kind:
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? 'missing'
          : 'unavailable',
    };
  }
}
