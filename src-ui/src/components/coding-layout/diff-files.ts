import {
  type FileDiffMetadata,
  parsePatchFiles,
  processFile,
} from '@pierre/diffs';

export interface PanelDiffFile extends FileDiffMetadata {
  combined?: boolean;
  binary?: boolean;
}

/** CodeView only splits Git patches at --git and understands two-sided hunks.
 * Keep combined headers separate so a conflict cannot become a pure rename
 * or disappear into the preceding file. Never invent two-sided line counts. */
export function parseDiffFiles(patch: string): PanelDiffFile[] {
  const normalized = patch.trim();
  if (!normalized) return [];
  try {
    const blocks = /^(?:diff --(?:cc|combined) |Binary files )/m.test(
      normalized,
    )
      ? normalized.split(/(?=^diff --(?:git|cc|combined) )/m)
      : [normalized];
    return blocks.flatMap((block, index): PanelDiffFile[] => {
      const cacheKeyPrefix = `coding-diff-panel-${index}`;
      const combined = /^diff --(?:cc|combined) (.+)/.exec(block);
      if (combined) {
        const [header] = block.split(/^@@@/m, 1);
        const file = processFile(header, { isGitDiff: true });
        if (!file) return [];
        return [{ ...file, name: file.name || combined[1], combined: true }];
      }
      const files = parsePatchFiles(block, { cacheKeyPrefix }).flatMap(
        (parsed) => parsed.files,
      );
      // The parser drops Git's binary marker. Keep it with its own file.
      return /^Binary files /m.test(block)
        ? files.map((file) => ({ ...file, binary: true }))
        : files;
    });
  } catch {
    return [];
  }
}
