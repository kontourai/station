import type {
  TurnPatchComment,
  TurnPatchCommentAnchor,
} from '@kontourai/station-contracts/diff-comment';
import type { PullRequestReviewComment } from '@kontourai/station-contracts/pull-request-provider';
import { TRACK_CHANGES_START } from '@kontourai/station-contracts/track-changes';
import {
  type DiffComment,
  useCodingChangesQuery,
  useCodingDiffQuery,
  useCreateDiffCommentMutation,
  useDeleteDiffCommentMutation,
  useDiffCommentsQuery,
  useGitStatusQuery,
} from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { Select } from '@kontourai/ui/react';
import {
  type DiffLineAnnotation,
  type FileDiffMetadata,
  preloadHighlighter,
  registerCustomTheme,
} from '@pierre/diffs';
import {
  CodeView,
  type CodeViewAnnotationArgs,
  type CodeViewDiffItem,
  type CodeViewHandle,
  type CodeViewItem,
} from '@pierre/diffs/react';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useIntersecting } from '../../hooks/useIntersecting';
import { useDocumentVisible } from '../../lib/documentVisibility';
import { describeStationFailure } from '../../utils/stationFailure';
import { RelativeTime } from '../pull-requests/RelativeTime';
import { DiffCommentThread } from './DiffCommentThread';
import { useKeptText } from './kept-text';
import { TrackedFolder } from './TrackedFolder';
import { UndrawnFiles } from './UndrawnFiles';
import './DiffPanel.css';
import { createPortal } from 'react-dom';
import {
  browserEpochMs,
  emitDiffCommitPerformanceMark,
} from '../../performance/interactive-workspace-performance-hooks';
import { usePaneHeadSlots } from '../../workspace-panes/PaneHeadSlots';
import { ActionOverflowMenu } from '../ActionOverflowMenu';
import { ArrowDownGlyph } from '../icons/Glyph';
import { LastingState, SkeletonBlock } from '../state';
import { type PanelDiffFile, parseDiffFiles } from './diff-files';
import {
  CollapseAllGlyph,
  ColumnsGlyph,
  ExpandAllGlyph,
  WrapGlyph,
} from './diffGlyphs';
import turnCommentGutter from './turn-comment-gutter.css?inline';

type DiffCommentSide = DiffComment['side'];

/**
 * @pierre/diffs draws its own `-N +N` before the header's metadata slot, and
 * has no option to leave it out short of replacing the whole header. Station
 * draws the file's counts in that slot itself (`renderHeaderMetadata`,
 * additions first like the pane's total, and a kind for a hunkless file), so
 * the library's pair is hidden through its own stylesheet hook, which reaches
 * into the diff's shadow root where a page rule cannot. The library also
 * fades the missing newline note to 60%, too faint over the change tints.
 */
export const STATION_DIFF_CSS =
  '\n  [data-metadata] > [data-additions-count], [data-metadata] > [data-deletions-count] { display: none; }' +
  '\n  [data-no-newline] > span { opacity: 1; color: var(--text-secondary); }\n';

/** Metadata carried on each annotated diff line: its comments + composer flag. */
interface DiffCommentAnnotation {
  comments: DiffComment[];
  composing: boolean;
  /** Read-only comments the forge anchored to this line. */
  provider?: PullRequestReviewComment[];
  turnComments?: TurnPatchComment[];
}

/** A forge's inline comments on one diff line, read-only. */
function ProviderCommentThread({
  comments,
}: {
  comments: PullRequestReviewComment[];
}) {
  const now = useCoarseNow(undefined, { enabled: comments.length > 0 });
  return (
    <div className="diff-comment-thread diff-comment-thread--provider">
      {comments.map((comment) => (
        <div
          key={comment.id}
          className="diff-comment"
          data-provider-comment={comment.id}
        >
          <div className="diff-comment__meta">
            <strong>{comment.author || 'Unknown author'}</strong>
            <RelativeTime
              iso={comment.createdAt}
              now={now}
              className="diff-comment__time"
            />
          </div>
          <div className="diff-comment__body">{comment.body}</div>
        </div>
      ))}
    </div>
  );
}

interface ActiveComposer {
  filePath: string;
  side: DiffCommentSide;
  lineNumber: number;
}

const sideLineKey = (side: DiffCommentSide, lineNumber: number) =>
  `${side}:${lineNumber}`;

// One diff theme for every mode and palette: github-dark's scope rules with
// each colour a Station variable (`--syntax-*`, `--diff-*`; see
// highlight/station-syntax-theme.ts). @pierre/diffs renders inside a shadow
// root, and custom properties inherit across it, so a light/dark, palette,
// accent or branding change restyles a mounted diff through the cascade
// without re-tokenizing. pierre-light/pierre-dark were literal pigments.
/**
 * Must equal `STATION_DIFF_THEME_NAME`: @pierre/diffs refuses a loader whose
 * theme name differs, and DiffPanel.test then finds no `var(--diff-*)` in the
 * rendered diff.
 */
export const DIFF_THEME = 'station-diff';
registerCustomTheme(DIFF_THEME, () =>
  import('../../highlight/station-syntax-theme').then((module) =>
    module.createStationDiffTheme(),
  ),
);

type StationTheme = 'light' | 'dark';

function readStationTheme(): StationTheme {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement.getAttribute('data-theme') === 'light'
    ? 'light'
    : 'dark';
}

/**
 * Tracks Station's current theme. ThemeToggle writes `data-theme` on the
 * document element, so we mirror that and re-read whenever it changes.
 */
export function useStationTheme(): StationTheme {
  const [theme, setTheme] = useState<StationTheme>(readStationTheme);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const target = document.documentElement;
    const observer = new MutationObserver(() => setTheme(readStationTheme()));
    observer.observe(target, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    // Sync once in case the attribute changed before the observer attached.
    setTheme(readStationTheme());
    return () => observer.disconnect();
  }, []);

  return theme;
}

/**
 * Stable identity for a parsed file diff, matching what CodeView needs for
 * its `CodeViewDiffItem.id`: the file, not its place alone. Shared by the items list, the per-file counts
 * map, and collapse-state lookups so all three agree on the same key for the
 * same file.
 */
function diffItemId(fileDiff: FileDiffMetadata, index: number): string {
  return `${fileDiff.prevName ?? 'none'}:${fileDiff.name}:${index}`;
}

interface DiffChangeCounts {
  additions: number;
  deletions: number;
}

/**
 * Added/removed line counts for one file, derived from @pierre/diffs' own
 * parsed hunk structure — the `ChangeContent` blocks inside each `Hunk`,
 * which are exactly what CodeView renders as `+`/`-` lines. This walks the
 * same `FileDiffMetadata` the panel hands to CodeView, so it can't disagree
 * with what's on screen; it deliberately does not re-count lines from the
 * raw patch text (a second, independently-fallible source of truth).
 */
function diffFileChangeCounts(fileDiff: FileDiffMetadata): DiffChangeCounts {
  let additions = 0;
  let deletions = 0;
  for (const hunk of fileDiff.hunks) {
    for (const block of hunk.hunkContent) {
      if (block.type === 'change') {
        additions += block.additions;
        deletions += block.deletions;
      }
    }
  }
  return { additions, deletions };
}

/**
 * archive#3170. `diffFileChangeCounts` sums line-level hunk content, which
 * is `0`/`0` for any file with zero hunks — a pure rename or a binary file,
 * neither of which has hunk-shaped content to sum. `+0 −0` is a correct line
 * count and a misleading summary: it reads as "nothing changed" for a file
 * that did. This names what actually happened for a hunkless file so the
 * header can render that instead of a zero. Files with hunks (`'lines'`)
 * are unaffected — the numeric stat still renders exactly as before.
 */
type DiffFileKind =
  | 'lines'
  | 'renamed'
  | 'binary'
  | 'unknown'
  | 'conflicted'
  | 'combined';

function diffFileKind(
  fileDiff: PanelDiffFile,
  worktree: boolean,
): DiffFileKind {
  if (fileDiff.hunks.length > 0) return 'lines';
  if (fileDiff.combined) return worktree ? 'conflicted' : 'combined';
  if (fileDiff.binary) return 'binary';
  if (fileDiff.type === 'rename-pure') return 'renamed';
  // A hunkless, non-binary, non-renamed file — e.g. a newly-added empty
  // file, or a pure file-mode change. No line count applies and it isn't a
  // rename or binary, so say so rather than implying "no change" with 0/0.
  return 'unknown';
}

const DIFF_FILE_KIND_LABEL: Record<Exclude<DiffFileKind, 'lines'>, string> = {
  combined: 'combined',
  conflicted: 'conflicted',
  renamed: 'renamed',
  binary: 'binary',
  unknown: '—',
};

/** Sum of `diffFileChangeCounts` across every file in the diff. */
function diffTotalChangeCounts(files: FileDiffMetadata[]): DiffChangeCounts {
  let additions = 0;
  let deletions = 0;
  for (const fileDiff of files) {
    const counts = diffFileChangeCounts(fileDiff);
    additions += counts.additions;
    deletions += counts.deletions;
  }
  return { additions, deletions };
}

/** Right after "Track changes" nothing has changed yet: say what comes. */
function NoChanges(location: { projectSlug: string; workingDir: string }) {
  const { data } = useGitStatusQuery(location);
  const last = data?.isRepo ? data.lastCommit : null;
  return last?.message === TRACK_CHANGES_START.message &&
    last.author === TRACK_CHANGES_START.author ? (
    <TrackedFolder {...location} />
  ) : (
    'No changes'
  );
}

export function useWorkingTreeLineCounts(
  location: { projectSlug: string; workingDir: string } | undefined,
) {
  const { apiBase } = useApiBase();
  const { data } = useCodingDiffQuery(location, apiBase);
  return useMemo(() => {
    if (!data) return undefined;
    const files = parseDiffFiles(data);
    if (
      files.some((file) => file.combined) ||
      !files.some((file) => file.hunks.length)
    )
      return undefined;
    return diffTotalChangeCounts(files);
  }, [data]);
}

/**
 * A file whose total changed lines (additions + deletions) exceed this is
 * collapsed by default (archive#3104) — keeps a many-file agent turn
 * skimmable without scrolling through every hunk. Counts still render on a
 * collapsed file (see `renderHeaderMetadata` below), so collapsing never
 * hides that a big change exists.
 */
export const LARGE_DIFF_COLLAPSE_THRESHOLD = 300;

function isLargeDiffChange(counts: DiffChangeCounts): boolean {
  return counts.additions + counts.deletions > LARGE_DIFF_COLLAPSE_THRESHOLD;
}

/** Long enough for an agent to get further, and short enough to wait for. */
const READ_AGAIN_MS = 5_000;

export function DiffPanel({
  workingDir,
  projectSlug,
}: {
  workingDir: string;
  /** The Project the diff is read in (#2412: the server refuses a folder
   * outside it). */
  projectSlug: string;
}) {
  const { apiBase } = useApiBase();
  const {
    data: diff = '',
    isLoading: loading,
    error: queryError,
    refetch,
  } = useCodingDiffQuery({ projectSlug, workingDir }, apiBase);
  // The same read as the patch above, so the two describe one moment.
  const { data: changes, dataUpdatedAt } = useCodingChangesQuery(
    { projectSlug, workingDir },
    apiBase,
  );
  if (
    queryError instanceof StationHttpError &&
    queryError.status === 409 &&
    queryError.code === 'uses-jj'
  )
    return (
      <div className="diff-panel__body">
        <p className="diff-panel__note" role="status">
          To review changes, run <code>jj status</code> or <code>jj diff</code>{' '}
          in Terminal.
        </p>
      </div>
    );
  // Reading again would meet the same limit, so this offers no Retry.
  const undrawable =
    queryError instanceof StationHttpError &&
    queryError.code === 'patch-unavailable';
  return (
    <ObservedDiffPanel
      diff={diff}
      loading={loading}
      error={
        undrawable
          ? 'There is too much here to draw in one place, or a file Station cannot read. Open a file from Files to see its own changes.'
          : queryError
            ? describeStationFailure(queryError).body
            : null
      }
      onRetry={undrawable ? undefined : () => void refetch()}
      undrawn={changes?.undrawn}
      undrawnReasons={changes?.undrawnReasons}
      unnamed={changes?.unnamed}
      changing={changes?.changing}
      readAt={dataUpdatedAt}
      onReadAgain={refetch}
      worktree
      observationKey={workingDir}
      projectSlug={projectSlug}
      noChanges={
        <NoChanges projectSlug={projectSlug} workingDir={workingDir} />
      }
    />
  );
}

/** Render supplied, already observed diff bytes without reading the checkout. */
export function ObservedDiffPanel({
  diff,
  loading = false,
  error = null,
  undrawn = [],
  undrawnReasons,
  unnamed = 0,
  changing = false,
  readAt,
  onReadAgain,
  onRetry,
  observationKey,
  worktree = false,
  projectSlug,
  noChanges = 'No changes',
  providerComments,
  turnReview,
}: {
  diff: string;
  loading?: boolean;
  error?: string | null;
  /** What the patch leaves out; named under it, never silently. */
  undrawn?: readonly string[];
  /** Why, by path. */
  undrawnReasons?: Readonly<Record<string, string>>;
  /** How many changed files have a name that is no text. */
  unnamed?: number;
  /** Files kept changing during the read. */
  changing?: boolean;
  /** When that was; while they change and this is on screen, it asks again. */
  readAt?: number;
  onReadAgain?: () => unknown;
  /** Re-read after an error; the error line offers it when given. */
  onRetry?: () => void;
  observationKey: string;
  /** A combined diff from a merge commit need not indicate a live conflict. */
  worktree?: boolean;
  projectSlug?: string;
  /** Said in place of an empty diff. */
  noChanges?: ReactNode;
  /**
   * A forge's inline review comments to show read-only on their lines. Only
   * comments with a line are placed; the caller lists the rest.
   */
  providerComments?: readonly PullRequestReviewComment[];
  turnReview?: {
    comments: readonly TurnPatchComment[];
    renderLine: (
      anchor: TurnPatchCommentAnchor,
      comments: readonly TurnPatchComment[],
      open: boolean,
      onToggle: () => void,
    ) => ReactNode;
  };
}) {
  const performanceSurfaceRef = useRef<HTMLDivElement | null>(null);
  // Files changed during the reading: it is out of date, so read once more.
  const documentVisible = useDocumentVisible();
  const onScreen = useIntersecting(performanceSurfaceRef) && documentVisible;
  const readAgain = useRef(onReadAgain);
  readAgain.current = onReadAgain;
  useEffect(() => {
    if (!changing || !readAt || !onScreen) return;
    const timer = setTimeout(() => readAgain.current?.(), READ_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [changing, readAt, onScreen]);

  // Inline review comments are only available when a project owns the diff.
  const commentsEnabled = !!projectSlug;
  const { data: comments = [] } = useDiffCommentsQuery(projectSlug, {
    enabled: commentsEnabled,
  });
  const createComment = useCreateDiffCommentMutation(projectSlug ?? '');
  const deleteComment = useDeleteDiffCommentMutation(projectSlug ?? '');
  // Where a comment is being written, and its text, wait for the person when
  // the panel leaves and comes back to this folder.
  const draftKey =
    projectSlug && !turnReview
      ? JSON.stringify([projectSlug, observationKey])
      : null;
  const [openLine, setOpenLine] = useKeptText(draftKey && `line:${draftKey}`);
  const composer = useMemo(
    (): ActiveComposer | null => (openLine ? JSON.parse(openLine) : null),
    [openLine],
  );
  const setComposer = (line: ActiveComposer | null) =>
    setOpenLine(line ? JSON.stringify(line) : '');
  const codeViewRef =
    useRef<CodeViewHandle<DiffCommentAnnotation, undefined>>(null);
  const pendingLineScroll = useRef<{
    id: string;
    side: DiffCommentSide;
    lineNumber: number;
  } | null>(null);
  useEffect(() => {
    const line = pendingLineScroll.current;
    if (!line || !composer) return;
    pendingLineScroll.current = null;
    codeViewRef.current?.scrollTo({ ...line, type: 'line', align: 'center' });
  }, [composer]);

  // Light/dark still matters to @pierre/diffs: it sets the diff's
  // color-scheme, which picks the strength of its added/removed tints.
  const theme = useStationTheme();

  // Sticky view preferences, persisted via the device-settings store
  // (archive#settings-revamp — previously their own raw
  // `station.diff.style`/`station.diff.wrap` localStorage keys).
  const { diffStyle, diffWrap: wrap } = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  const setDiffStyle = useCallback(
    (value: 'unified' | 'split') => setDeviceSetting('diffStyle', value),
    [setDeviceSetting],
  );
  const setWrap = useCallback(
    (value: boolean) => setDeviceSetting('diffWrap', value),
    [setDeviceSetting],
  );

  // @pierre/diffs returns before mounting hunks while its worker pool is
  // initializing. A worker that constructs successfully but never becomes
  // ready (for example after a worker-script load failure) therefore leaves
  // the custom element with only its SVG sprite indefinitely. The library
  // exposes no readiness/error fallback at the React seam, so render on its
  // reliable main-thread path and warm the shared highlighter for the active
  // theme. Correct diff and comment-gutter rendering takes precedence over
  // off-main-thread tokenization; large files remain bounded by CodeView's
  // existing virtualization and tokenizeMaxLineLength option.
  useEffect(() => {
    void preloadHighlighter({ themes: [DIFF_THEME], langs: [] }).catch(() => {
      // Highlighter preload is best-effort; CodeView still renders plain text.
    });
  }, []);

  const files = useMemo(() => parseDiffFiles(diff), [diff]);

  // Per-file addition/deletion counts, keyed by the same id CodeView items
  // use. Derived straight from the parsed hunks (see `diffFileChangeCounts`)
  // never a separate scan of the raw patch text.
  const fileCounts = useMemo(() => {
    const map = new Map<string, DiffChangeCounts>();
    files.forEach((fileDiff, index) => {
      map.set(diffItemId(fileDiff, index), diffFileChangeCounts(fileDiff));
    });
    return map;
  }, [files]);
  // Per-file kind (archive#3170) — whether a hunkless file's header should
  // read "renamed"/"binary" instead of a misleading "+0 −0".
  const fileKinds = useMemo(() => {
    const map = new Map<string, DiffFileKind>();
    files.forEach((fileDiff, index) => {
      map.set(diffItemId(fileDiff, index), diffFileKind(fileDiff, worktree));
    });
    return map;
  }, [files, worktree]);
  const totalCounts = useMemo(() => diffTotalChangeCounts(files), [files]);
  // Per-file collapse choices (manual toggles + collapse/expand-all)
  // deliberately live in component state rather than the device-settings
  // store diffStyle/diffWrap use. That store holds durable, low-cardinality
  // view preferences; collapse state is keyed by per-file identity that only
  // exists for the lifetime of the diff currently on screen — the file set
  // (and even the file count) changes on every agent turn. Persisting it
  // would mean growing an unbounded keyed store and replaying stale
  // per-file choices onto an unrelated diff next time this panel opens.
  // React state already satisfies the "survives a re-render" requirement.
  const [collapseOverrides, setCollapseOverrides] = useState<
    Map<string, boolean>
  >(() => new Map());
  // Collapse/expand is itself a rendered diff-surface commit even though the
  // content-free receipt below does not inspect the override map.
  // biome-ignore lint/correctness/useExhaustiveDependencies: trigger-only dependency described above.
  useLayoutEffect(() => {
    if (
      import.meta.env.MODE !== 'test' &&
      import.meta.env.VITE_STATION_INTERACTIVE_WORKSPACE_PERFORMANCE !== '1'
    )
      return;
    if (loading || error || !performanceSurfaceRef.current) return;
    performanceSurfaceRef.current.getBoundingClientRect();
    emitDiffCommitPerformanceMark({
      workingDir: observationKey,
      patchBytes: new TextEncoder().encode(diff).byteLength,
      fileCount: files.length,
      committedEpochMs: browserEpochMs(),
    });
  }, [collapseOverrides, diff, error, files.length, loading, observationKey]);
  // A freshly loaded diff starts from the size-based default, not whatever
  // per-file choices were made on the previous diff. `diff` is the
  // intentional reset trigger even though the effect body doesn't read it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see comment above.
  useEffect(() => {
    setCollapseOverrides(new Map());
  }, [diff]);

  const toggleFileCollapsed = useCallback(
    (id: string, currentlyCollapsed: boolean) => {
      setCollapseOverrides((prev) => {
        const next = new Map(prev);
        next.set(id, !currentlyCollapsed);
        return next;
      });
    },
    [],
  );
  const collapseAllFiles = useCallback(() => {
    setCollapseOverrides(() => {
      const next = new Map<string, boolean>();
      files.forEach((fileDiff, index) =>
        next.set(diffItemId(fileDiff, index), true),
      );
      return next;
    });
  }, [files]);
  const expandAllFiles = useCallback(() => {
    setCollapseOverrides(() => {
      const next = new Map<string, boolean>();
      files.forEach((fileDiff, index) =>
        next.set(diffItemId(fileDiff, index), false),
      );
      return next;
    });
  }, [files]);

  // Comments grouped by file → "side:line" → comments, for O(1) annotation lookup.
  const commentsByFile = useMemo(() => {
    const byFile = new Map<string, Map<string, DiffComment[]>>();
    for (const comment of comments) {
      const lines = byFile.get(comment.filePath) ?? new Map();
      const key = sideLineKey(comment.side, comment.lineNumber);
      lines.set(key, [...(lines.get(key) ?? []), comment]);
      byFile.set(comment.filePath, lines);
    }
    return byFile;
  }, [comments]);

  const providerByFile = useMemo(() => {
    const byFile = new Map<string, Map<string, PullRequestReviewComment[]>>();
    for (const comment of providerComments ?? []) {
      if (comment.line === null) continue;
      const lines = byFile.get(comment.path) ?? new Map();
      const key = sideLineKey(comment.side, comment.line);
      lines.set(key, [...(lines.get(key) ?? []), comment]);
      byFile.set(comment.path, lines);
    }
    return byFile;
  }, [providerComments]);

  const turnCommentsByFile = useMemo(() => {
    const byFile = new Map<string, Map<string, TurnPatchComment[]>>();
    for (const comment of turnReview?.comments ?? []) {
      const lines = byFile.get(comment.filePath) ?? new Map();
      const key = sideLineKey(comment.side, comment.lineNumber);
      lines.set(key, [...(lines.get(key) ?? []), comment]);
      byFile.set(comment.filePath, lines);
    }
    return byFile;
  }, [turnReview?.comments]);

  // @pierre/diffs' controlled CodeView only refreshes an item's internal
  // record — including re-invoking renderHeaderPrefix/renderHeaderMetadata —
  // when `item.version` changes (components/CodeView.js's `syncItemRecord`:
  // "Matching versions mean CodeView keeps the current record snapshot").
  // Passing a fresh object with the same id/version is otherwise silently
  // ignored, which would leave the collapse toggle's header content
  // permanently stale after the first click. Bump a shared counter on every
  // genuine `items` recompute so CodeView always treats a real update
  // (collapse toggle, new comment annotation) as a version change.
  const itemsRevisionRef = useRef(0);

  const items = useMemo<CodeViewDiffItem<DiffCommentAnnotation>[]>(() => {
    itemsRevisionRef.current += 1;
    const version = itemsRevisionRef.current;
    return files.map((fileDiff, index) => {
      const id = diffItemId(fileDiff, index);
      const filePath = fileDiff.name;
      const lineComments = commentsByFile.get(filePath);
      const forgeComments = providerByFile.get(filePath);
      const turnComments = turnCommentsByFile.get(filePath);
      // Annotate every line that has comments, plus the active composer line.
      const keys = new Set<string>([
        ...(lineComments ? lineComments.keys() : []),
        ...(forgeComments ? forgeComments.keys() : []),
        ...(turnComments ? turnComments.keys() : []),
      ]);
      if (composer && composer.filePath === filePath) {
        keys.add(sideLineKey(composer.side, composer.lineNumber));
      }
      const annotations: DiffLineAnnotation<DiffCommentAnnotation>[] = [
        ...keys,
      ].map((key) => {
        const [side, lineStr] = key.split(':');
        const lineNumber = Number(lineStr);
        const lineSide = side as DiffCommentSide;
        return {
          side: lineSide,
          lineNumber,
          metadata: {
            comments: lineComments?.get(key) ?? [],
            turnComments: turnComments?.get(key),
            ...(forgeComments?.has(key)
              ? { provider: forgeComments.get(key) }
              : {}),
            composing:
              !!composer &&
              composer.filePath === filePath &&
              composer.side === lineSide &&
              composer.lineNumber === lineNumber,
          },
        };
      });
      const override = collapseOverrides.get(id);
      const counts = fileCounts.get(id);
      const collapsed =
        override ?? (counts != null && isLargeDiffChange(counts));
      return {
        id,
        type: 'diff',
        fileDiff,
        collapsed,
        version,
        ...(annotations.length > 0 ? { annotations } : {}),
      };
    });
  }, [
    files,
    commentsByFile,
    providerByFile,
    turnCommentsByFile,
    composer,
    collapseOverrides,
    fileCounts,
  ]);

  const fileOf = (item: CodeViewItem<DiffCommentAnnotation>): string =>
    item.type === 'diff' ? item.fileDiff.name : '';

  const renderAnnotation = (
    ...[annotation, , item]: CodeViewAnnotationArgs<DiffCommentAnnotation>
  ): ReactNode => {
    if (!('side' in annotation)) return null;
    const filePath = fileOf(item);
    const meta = annotation.metadata;
    if (!meta) return null;
    if (turnReview)
      return turnReview.renderLine(
        { filePath, side: annotation.side, lineNumber: annotation.lineNumber },
        meta.turnComments ?? [],
        meta.composing,
        () =>
          setComposer(
            meta.composing
              ? null
              : {
                  filePath,
                  side: annotation.side,
                  lineNumber: annotation.lineNumber,
                },
          ),
      );
    if (!commentsEnabled)
      return meta.provider ? (
        <ProviderCommentThread comments={meta.provider} />
      ) : null;
    return (
      <>
        {meta.provider && <ProviderCommentThread comments={meta.provider} />}
        <DiffCommentThread
          comments={meta.comments}
          composing={meta.composing}
          busy={createComment.isPending}
          draftKey={
            draftKey
              ? `text:${draftKey}:${filePath}:${annotation.side}:${annotation.lineNumber}`
              : undefined
          }
          onSubmit={(body, saved) =>
            createComment.mutate(
              {
                filePath,
                side: annotation.side,
                lineNumber: annotation.lineNumber,
                body,
              },
              {
                onSuccess: () => {
                  saved();
                  setComposer(null);
                },
              },
            )
          }
          onCancel={() => setComposer(null)}
          onStartReply={() =>
            setComposer({
              filePath,
              side: annotation.side,
              lineNumber: annotation.lineNumber,
            })
          }
          onDelete={(id) => deleteComment.mutate(id)}
        />
      </>
    );
  };

  const renderGutterUtility = (
    getHoveredLine: () =>
      | { lineNumber: number; side?: DiffCommentSide }
      | undefined,
    item: CodeViewItem<DiffCommentAnnotation>,
  ): ReactNode => {
    const filePath = fileOf(item);
    return (
      <button
        type="button"
        className="diff-comment-add"
        title="Add comment on this line"
        aria-label="Add comment on this line"
        onClick={(e) => {
          e.stopPropagation();
          const hovered = getHoveredLine();
          if (hovered?.side) {
            setComposer({
              filePath,
              side: hovered.side,
              lineNumber: hovered.lineNumber,
            });
          }
        }}
      >
        +
      </button>
    );
  };

  // Per-file collapse/expand affordance, rendered into @pierre/diffs'
  // `header-prefix` slot (a real light-DOM element, not shadow content — see
  // renderDiffChildren in @pierre/diffs' react layer), so it's a normal,
  // keyboard-reachable <button> like the existing gutter "add comment"
  // control above. Collapsing a file only hides its rendered lines
  // (@pierre/diffs still renders the file header when `collapsed` is set,
  // see components/FileDiff.js's `shouldRenderHeader`), so the counts in
  // renderHeaderMetadata below stay visible either way.
  const renderHeaderPrefix = useCallback(
    (item: CodeViewItem<DiffCommentAnnotation>): ReactNode => {
      if (item.type !== 'diff') return null;
      const collapsed = item.collapsed === true;
      return (
        <button
          type="button"
          className="diff-file-collapse-toggle"
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${item.fileDiff.name}`}
          onClick={(e) => {
            e.stopPropagation();
            toggleFileCollapsed(item.id, collapsed);
          }}
        >
          <span aria-hidden="true" className="diff-file-collapse-toggle__icon">
            <ArrowDownGlyph />
          </span>
        </button>
      );
    },
    [toggleFileCollapsed],
  );

  // Per-file addition/deletion counts, rendered into the `header-metadata`
  // slot next to the filename — visible whether or not the file is
  // collapsed, and whether or not anything is ever expanded at all.
  const renderHeaderMetadata = useCallback(
    (item: CodeViewItem<DiffCommentAnnotation>): ReactNode => {
      if (item.type !== 'diff') return null;
      const counts = fileCounts.get(item.id);
      if (!counts) return null;
      const kind = fileKinds.get(item.id) ?? 'lines';
      // archive#3170 — a hunkless file (rename or binary) has no line
      // counts to sum, so `+0 −0` would read as "nothing changed" for a
      // file that did. Render what kind of hunkless change it was instead.
      if (kind !== 'lines') {
        return (
          <span className="diff-file-stat diff-file-stat--kind">
            {DIFF_FILE_KIND_LABEL[kind]}
          </span>
        );
      }
      return (
        <span className="diff-file-stat">
          <span className="diff-file-stat__additions">+{counts.additions}</span>
          <span className="diff-file-stat__deletions">−{counts.deletions}</span>
        </span>
      );
    },
    [fileCounts, fileKinds],
  );

  const hasDiff = !loading && !error && items.length > 0;
  const hasPatchText = diff.trim().length > 0;

  const codeView = (
    <CodeView<DiffCommentAnnotation>
      ref={codeViewRef}
      // Remount on a light/dark flip so the new color-scheme is applied; the
      // token colours themselves are variables and need no re-tokenizing.
      key={theme}
      disableWorkerPool
      items={items}
      renderAnnotation={
        commentsEnabled || turnReview || providerByFile.size > 0
          ? renderAnnotation
          : undefined
      }
      renderGutterUtility={
        commentsEnabled || turnReview ? renderGutterUtility : undefined
      }
      renderHeaderPrefix={renderHeaderPrefix}
      renderHeaderMetadata={renderHeaderMetadata}
      options={{
        theme: DIFF_THEME,
        themeType: theme,
        diffStyle,
        lineDiffType: 'none',
        enableGutterUtility: Boolean(turnReview),
        overflow: wrap ? 'wrap' : 'scroll',
        unsafeCSS: turnReview
          ? STATION_DIFF_CSS + turnCommentGutter
          : STATION_DIFF_CSS,
        onLineNumberClick: turnReview
          ? (line, context) => {
              if (line.type !== 'diff-line') return;
              const { annotationSide: side, lineNumber } = line;
              const filePath = fileOf(context.item);
              if (
                !turnCommentsByFile
                  .get(filePath)
                  ?.has(sideLineKey(side, lineNumber))
              )
                return;
              setComposer(
                composer?.filePath === filePath &&
                  composer.side === side &&
                  composer.lineNumber === lineNumber
                  ? null
                  : { filePath, side, lineNumber },
              );
            }
          : undefined,
      }}
    />
  );

  // The counts and the four icon tools, drawn in one of two places. Inside a
  // host that draws the pane's head itself (the Coding layout's side panel,
  // #3046 round), the head names the pane: the counts join it after the
  // name and the tools before the host's close, and the pane draws no row of
  // its own. On its own, the pane draws them as one quiet row. Either way
  // the tools are icon-only, named and tipped; the two toggles say which way
  // they are set (`aria-pressed`). The host keeps its own ⋯ (pop out,
  // remove): the pane has no overflow to merge it into. A phone's head has
  // no room for four tools beside the name, so there they are the rows of
  // one ⋯, with the host's rows after them.
  const headSlots = usePaneHeadSlots();
  const compactHead = Boolean(headSlots?.compact) && hasDiff;
  const takeHostActions = headSlots?.takeHostActions;
  useEffect(() => {
    if (!compactHead || !takeHostActions) return;
    takeHostActions(true);
    return () => takeHostActions(false);
  }, [compactHead, takeHostActions]);
  const compactTools = (
    <ActionOverflowMenu
      label="More actions for Diff"
      triggerClassName="icon-button"
      presentation="sheet"
      sheetTitle="Diff"
      showIndicators
      actions={[
        {
          key: 'collapse-all',
          label: 'Collapse all files',
          glyph: <CollapseAllGlyph />,
          onSelect: collapseAllFiles,
        },
        {
          key: 'expand-all',
          label: 'Expand all files',
          glyph: <ExpandAllGlyph />,
          onSelect: expandAllFiles,
        },
        {
          key: 'split-view',
          label: 'Split view',
          glyph: <ColumnsGlyph />,
          checked: diffStyle === 'split',
          toggle: true,
          onSelect: () =>
            setDiffStyle(diffStyle === 'unified' ? 'split' : 'unified'),
        },
        {
          key: 'wrap-lines',
          label: 'Wrap lines',
          glyph: <WrapGlyph />,
          checked: wrap,
          toggle: true,
          onSelect: () => setWrap(!wrap),
        },
        ...(headSlots?.hostActions ?? []),
      ]}
    />
  );
  const stats = (
    <span className="diff-stat">
      <span className="diff-stat__files">
        {files.length} {files.length === 1 ? 'file' : 'files'}
      </span>
      {!files.some((file) => file.combined) && (
        <>
          <span className="diff-stat__additions">+{totalCounts.additions}</span>
          <span className="diff-stat__deletions">−{totalCounts.deletions}</span>
        </>
      )}
    </span>
  );
  const renderTools = (placement: 'head' | 'bar') => (
    <div
      className={`diff-panel__tools${placement === 'head' ? ' diff-panel__tools--head' : ''}`}
    >
      <button
        type="button"
        onClick={collapseAllFiles}
        title="Collapse all files"
        aria-label="Collapse all files"
        className="diff-tool"
      >
        <CollapseAllGlyph />
      </button>
      <button
        type="button"
        onClick={expandAllFiles}
        title="Expand all files"
        aria-label="Expand all files"
        className="diff-tool"
      >
        <ExpandAllGlyph />
      </button>
      <button
        type="button"
        onClick={() =>
          setDiffStyle(diffStyle === 'unified' ? 'split' : 'unified')
        }
        title="Split view"
        aria-label="Split view"
        aria-pressed={diffStyle === 'split'}
        className="diff-tool"
      >
        <ColumnsGlyph />
      </button>
      <button
        type="button"
        onClick={() => setWrap(!wrap)}
        title="Wrap lines"
        aria-label="Wrap lines"
        aria-pressed={wrap}
        className="diff-tool"
      >
        <WrapGlyph />
      </button>
    </div>
  );

  return (
    <div
      ref={performanceSurfaceRef}
      className="diff-panel"
      data-station-performance-surface="worktree-diff"
    >
      {headSlots ? (
        <>
          {headSlots.leading && hasDiff
            ? createPortal(stats, headSlots.leading)
            : null}
          {headSlots.trailing && hasDiff
            ? createPortal(
                compactHead ? compactTools : renderTools('head'),
                headSlots.trailing,
              )
            : null}
        </>
      ) : (
        hasDiff && (
          <div className="diff-panel__bar">
            {stats}
            {renderTools('bar')}
          </div>
        )
      )}
      {turnReview && hasDiff && (
        <details className="diff-panel__comment-picker">
          <summary>Comment on a line</summary>
          <Select
            aria-label="Patch line"
            value=""
            onChange={(event) => {
              const [fileIndex, side, line] =
                event.currentTarget.value.split(':');
              const file = files[Number(fileIndex)];
              if (!file || (side !== 'additions' && side !== 'deletions'))
                return;
              const id = diffItemId(file, Number(fileIndex));
              const lineNumber = Number(line);
              pendingLineScroll.current = { id, side, lineNumber };
              setComposer({ filePath: file.name, side, lineNumber });
              setCollapseOverrides((current) =>
                new Map(current).set(id, false),
              );
            }}
          >
            <option value="" disabled>
              Choose a line
            </option>
            {files.map((file, index) => (
              <optgroup key={diffItemId(file, index)} label={file.name}>
                {file.hunks.flatMap((hunk) =>
                  (['additions', 'deletions'] as const).flatMap((side) => {
                    const start =
                      side === 'additions'
                        ? hunk.additionStart
                        : hunk.deletionStart;
                    const count =
                      side === 'additions'
                        ? hunk.additionCount
                        : hunk.deletionCount;
                    return Array.from({ length: count }, (_, offset) => {
                      const line = start + offset;
                      const key = `${index}:${side}:${line}`;
                      return (
                        <option key={key} value={key}>
                          {side === 'additions' ? 'After' : 'Before'} line{' '}
                          {line}
                        </option>
                      );
                    });
                  }),
                )}
              </optgroup>
            ))}
          </Select>
        </details>
      )}
      <div className="diff-panel__body">
        {loading && <SkeletonBlock count={2} label="Loading diff" />}
        {error && (
          <p className="diff-panel__note diff-panel__note--error" role="alert">
            {error}
            {onRetry && (
              <>
                {' '}
                <button
                  type="button"
                  className="button button--link"
                  onClick={onRetry}
                >
                  Retry
                </button>
              </>
            )}
          </p>
        )}
        {hasDiff && codeView}
        <LastingState>
          {!loading && !error && undrawn.length > 0 && (
            <UndrawnFiles paths={undrawn} reasons={undrawnReasons} />
          )}
          {!loading && !error && unnamed > 0 && (
            <p className="diff-panel__note">
              {unnamed === 1
                ? '1 file has a name Station can’t show.'
                : `${unnamed.toLocaleString()} files have names Station can’t show.`}
            </p>
          )}
        </LastingState>
        {!loading && !error && changing && (
          <p className="diff-panel__note" role="status">
            Files changed while Station was reading. It looks again by itself.
          </p>
        )}
        <LastingState>
          {!loading &&
            !error &&
            !hasDiff &&
            !changing &&
            unnamed === 0 &&
            undrawn.length === 0 && (
              <div className="diff-panel__note">
                {hasPatchText ? 'Unable to parse diff.' : noChanges}
              </div>
            )}
        </LastingState>
      </div>
    </div>
  );
}
