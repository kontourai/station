import { parseDiffFromFile } from '@pierre/diffs';
import { FileDiff } from '@pierre/diffs/react';
import { useMemo } from 'react';
import {
  DIFF_THEME,
  LIBRARY_FILE_COUNTS_HIDDEN,
  useStationTheme,
} from './DiffPanel';

/**
 * Two versions of one file with the changed lines marked. Unlike a patch it
 * holds both whole texts, so the unchanged lines it folds can all be opened.
 */
export default function FileComparison({
  path,
  before,
  after,
}: {
  path: string;
  /** Null when the file did not exist, or no longer will. */
  before: string | null;
  after: string | null;
}) {
  const theme = useStationTheme();
  const file = useMemo(
    () =>
      parseDiffFromFile(
        before === null ? null : { name: path, contents: before },
        after === null ? null : { name: path, contents: after },
      ),
    [path, before, after],
  );
  const added = file.hunks.reduce((sum, hunk) => sum + hunk.additionLines, 0);
  const removed = file.hunks.reduce((sum, hunk) => sum + hunk.deletionLines, 0);
  return (
    <div className="diff-panel file-comparison">
      <p className="diff-stat">
        <span className="diff-stat__additions">+{added}</span>{' '}
        <span className="diff-stat__deletions">−{removed}</span>{' '}
        {added + removed === 1 ? 'line' : 'lines'}
      </p>
      <FileDiff
        // The colour scheme is fixed when a diff mounts.
        key={theme}
        disableWorkerPool
        fileDiff={file}
        options={{
          theme: DIFF_THEME,
          themeType: theme,
          diffStyle: 'unified',
          lineDiffType: 'word',
          overflow: 'wrap',
          disableFileHeader: true,
          unsafeCSS: LIBRARY_FILE_COUNTS_HIDDEN,
        }}
      />
    </div>
  );
}
