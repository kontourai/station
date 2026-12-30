import {
  CODING_FOLDER_MAX,
  type CodingFolder,
  type CodingLocation,
  type CodingFileEntry as FileEntry,
  useCodingFileSearchQuery,
  useCodingFolderQuery,
  useCreateCodingFileMutation,
  useDeleteCodingFileMutation,
  useRenameCodingFileMutation,
} from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { previewProjectWorkspaceFile } from '@kontourai/station-sdk/workspace-file-preview';
import {
  memo,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { copyToClipboard } from '../../lib/clipboard';
import { stationViewReadQueryOptions } from '../../lib/queryDefaults';
import { useCodingFilesContext } from '../../providers/context/CodingFilesContextProvider';
import {
  describeFailedAction,
  describeStationFailure,
} from '../../utils/stationFailure';
import { Button } from '../Button';
import { IconButton } from '../IconButton';
import { PlusGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import { ConfirmModal } from '../modals/ConfirmModal';
import { activeTerminalWriter } from './activeTerminal';
import './FileTreePanel.css';
import { parseWorkspaceOpenFilePreviewIntent } from '@kontourai/station-contracts/workspace-file-preview';
import { createPortal } from 'react-dom';
import {
  type ContextMenuPoint,
  useContextMenuGesture,
} from '../../hooks/useContextMenuGesture';
import { wantsNativeContextMenu } from '../../lib/native-context-menu';
import type { OpenFilePreviewIntent } from '../../workspace-panes/openFilePreviewIntent';
import { usePaneHeadSlots } from '../../workspace-panes/PaneHeadSlots';
import { useRegionChromeSlots } from '../../workspace-panes/RegionChromeSlots';
import {
  ContextMenu,
  type ContextMenuAction,
  contextMenuAnchor,
} from '../ContextMenu';
import { ArrowDownGlyph, ArrowRightGlyph } from '../icons/Glyph';
import {
  describeReadFailureDetail,
  describeWriteFailure,
  Empty,
  ErrorState,
  HeldReadNote,
  ReadFailure,
  SkeletonList,
  useRetainedReadFailure,
} from '../state';
import { AttachedNotice } from '../state/AttachedNotice';
import { listedMatches, treeOfMatches } from './fileTreeFilter';

const EMPTY_TREE: FileEntry[] = [];
const NO_FOLDER: CodingFolder = { entries: EMPTY_TREE, truncated: false };
const NOTHING_FILTERED = { tree: EMPTY_TREE, expanded: new Set<string>() };

function fileMutationMessage(error: Error | null) {
  if (!error) return null;
  if (
    error instanceof StationHttpError &&
    error.status === 409 &&
    error.code === 'file-exists'
  )
    return 'That name is already in use. Choose another name.';
  return describeWriteFailure(error);
}

/** Parent directory of a workspace-relative path ('' for a top-level entry). */
function parentDir(path: string): string {
  const i = path.lastIndexOf('/');
  return i > 0 ? path.slice(0, i) : '';
}

type MenuState = {
  entry: FileEntry | null;
  at: ContextMenuPoint;
  origin: HTMLElement;
};
const loadPrompt = () => import('../modals/PromptModal');

type PromptState = {
  mode: 'create-file' | 'create-folder' | 'rename';
  entry: FileEntry | null;
  origin: HTMLElement;
};

/**
 * A folder that could not be read is read again until it can be, so nobody
 * has to ask. A refusal is an answer: asking again would not change it.
 */
const READ_AGAIN_MS = 10_000;
const isReadAgain = (error: unknown): boolean =>
  !(
    error instanceof StationHttpError &&
    error.status < 500 &&
    error.status !== 429
  );
const folderReadOptions = {
  ...stationViewReadQueryOptions,
  refetchIntervalForError: (error: Error | null) =>
    error && isReadAgain(error) ? READ_AGAIN_MS : undefined,
};

/** Rows drawn at once; more follow as the list is scrolled to its end. */
const ROWS_AT_ONCE = 200;
const NO_COUNT =
  'There may be more here than this Station lists. Update it, or use the filter.';
const COUNT = new Intl.NumberFormat('en');

/**
 * The entries of one folder. A long list is drawn as far as it is scrolled,
 * and whatever is not on screen yet is counted: nothing is left out silently.
 */
function FolderRows({
  folder,
  selectedPath,
  loadingMore = false,
  onMore,
  depth,
  children,
}: {
  folder: CodingFolder;
  selectedPath: string | null;
  loadingMore?: boolean;
  onMore?: () => void;
  depth: number;
  children: (entry: FileEntry) => ReactNode;
}) {
  const { entries, total, truncated } = folder;
  const [room, setRoom] = useState(ROWS_AT_ONCE);
  // The open file is always among the rows, however far down it is.
  const selectedAt = selectedPath
    ? entries.findIndex(
        ({ path }) =>
          path === selectedPath || selectedPath.startsWith(`${path}/`),
      )
    : -1;
  const drawn = Math.min(entries.length, Math.max(room, selectedAt + 1));
  const waiting = drawn < entries.length;
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = end.current;
    if (!waiting || !row || typeof IntersectionObserver === 'undefined') return;
    const seen = new IntersectionObserver((changes) => {
      if (changes.some(({ isIntersecting }) => isIntersecting))
        setRoom(drawn + ROWS_AT_ONCE);
    });
    seen.observe(row);
    return () => seen.disconnect();
  }, [waiting, drawn]);

  const all = total ?? entries.length;
  const drawMore = () => setRoom(drawn + ROWS_AT_ONCE);
  const readMore = () => {
    onMore?.();
    // Drawn when they arrive, without a second press.
    drawMore();
  };
  const more = waiting
    ? drawMore
    : onMore && entries.length < CODING_FOLDER_MAX
      ? readMore
      : undefined;
  return (
    <>
      {entries.slice(0, drawn).map(children)}
      {(waiting || truncated) && (
        <div
          ref={end}
          className="file-tree-row file-tree-row--note"
          style={{ '--depth': depth } as React.CSSProperties}
        >
          {!waiting && total === undefined ? (
            NO_COUNT
          ) : (
            <>
              {`${COUNT.format(drawn)} of ${COUNT.format(all)} shown.`}
              {more ? (
                <Button
                  variant="ghost"
                  tone="link"
                  size="sm"
                  pending={loadingMore}
                  onClick={more}
                >
                  Show more
                </Button>
              ) : (
                ' Use the filter to find the rest.'
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}

/** Twice as much of a folder as is here now, as far as one read goes. */
const twiceAsMuch = (folder: CodingFolder | undefined) =>
  Math.min(CODING_FOLDER_MAX, (folder?.entries.length ?? 0) * 2);

/**
 * What an open folder shows. A folder the listing did not go into is read now;
 * one that is empty, or that Station may not read, says so in its place.
 */
function FolderContents({
  folder,
  location,
  apiBase,
  depth,
  selectedPath,
  onRead,
  children,
}: {
  folder: FileEntry;
  location: CodingLocation;
  apiBase: string;
  depth: number;
  selectedPath: string | null;
  onRead: (folder: string, entries: FileEntry[]) => void;
  children: (entry: FileEntry) => ReactNode;
}) {
  const unread = folder.contents === 'not-loaded';
  const [limit, setLimit] = useState<number>();
  const read = useCodingFolderQuery(location, folder.path, apiBase, {
    ...folderReadOptions,
    enabled: unread,
    limit,
  });
  const failure = useRetainedReadFailure(read);
  const readEntries = read.data?.entries;
  useEffect(() => {
    if (readEntries) onRead(folder.path, readEntries);
  }, [folder.path, readEntries, onRead]);
  const note = (content: ReactNode) => (
    <div
      className="file-tree-row file-tree-row--note"
      style={{ '--depth': depth } as React.CSSProperties}
    >
      {content}
    </div>
  );
  if (
    folder.contents === 'unreadable' ||
    (read.error instanceof StationHttpError &&
      read.error.code === 'folder-unreadable')
  )
    return note('Station may not read this folder.');
  const listed = unread
    ? read.data
    : { entries: folder.children ?? [], truncated: false };
  if (listed)
    return listed.entries.length > 0 ? (
      <FolderRows
        folder={listed}
        selectedPath={selectedPath}
        depth={depth}
        loadingMore={read.isPlaceholderData}
        onMore={() => setLimit(twiceAsMuch(read.data))}
      >
        {children}
      </FolderRows>
    ) : (
      note('Empty folder')
    );
  if (failure)
    return note(
      <>
        {isReadAgain(failure.error)
          ? "Couldn't load this folder yet. Station keeps trying."
          : (failure.detail ?? "Couldn't load this folder.")}
        {isReadAgain(failure.error) && (
          <Button
            variant="ghost"
            tone="link"
            size="sm"
            pending={failure.retrying}
            onClick={() => void read.refetch()}
          >
            Try now
          </Button>
        )}
      </>,
    );
  return note(
    <SkeletonList
      count={2}
      withIcon={false}
      label={`Loading ${folder.name}`}
    />,
  );
}

const FileTreeNode = memo(function FileTreeNodeView({
  entry,
  location,
  apiBase,
  openAtFirst,
  depth,
  forceOpen,
  selectedPath,
  attachedPaths,
  onSelect,
  onContextMenu,
  onRead,
}: {
  entry: FileEntry;
  location: CodingLocation;
  apiBase: string;
  /** Whether a top folder shows its contents before anyone opened it. */
  openAtFirst: boolean;
  depth: number;
  forceOpen: Set<string>;
  selectedPath: string | null;
  attachedPaths: Set<string>;
  onSelect: (intent: OpenFilePreviewIntent) => void;
  onContextMenu: (
    entry: FileEntry,
    at: ContextMenuPoint,
    origin: HTMLElement,
  ) => void;
  onRead: (folder: string, entries: FileEntry[]) => void;
}) {
  const { projectSlug } = location;
  const [open, setOpen] = useState(depth === 0 && openAtFirst);

  const isOpen =
    open ||
    forceOpen.has(entry.path) ||
    Boolean(selectedPath?.startsWith(`${entry.path}/`));

  // Right-click, the keyboard's menu key, or a hold on touch. The hook also
  // swallows the click a hold ends in, which used to open the file (or fold
  // the folder) under the menu the hold had just opened.
  const openActions = (row: HTMLElement, point: ContextMenuPoint | null) => {
    onContextMenu(entry, contextMenuAnchor(row, point), row);
    return true;
  };
  const gesture = useContextMenuGesture({ onOpen: openActions });

  const rowProps = {
    ...gesture,
    'aria-keyshortcuts': 'Shift+F10',
    onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
      // macOS does not synthesize a contextmenu event for Shift+F10.
      if (event.key !== 'F10' || !event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      openActions(event.currentTarget, null);
    },
    style: { '--depth': depth } as React.CSSProperties,
  };

  if (entry.type === 'directory') {
    const shared = {
      location,
      apiBase,
      openAtFirst,
      forceOpen,
      attachedPaths,
      onSelect,
      onContextMenu,
      onRead,
    };
    return (
      <div>
        <button
          type="button"
          className="file-tree-row file-tree-row--dir"
          aria-expanded={isOpen}
          onClick={() => setOpen((v) => !v)}
          {...rowProps}
        >
          <span className="file-tree-row__chevron" aria-hidden="true">
            {isOpen ? <ArrowDownGlyph /> : <ArrowRightGlyph />}
          </span>
          <span className="file-tree-row__name" title={entry.name}>
            {entry.name}
          </span>
        </button>
        {isOpen && (
          <FolderContents
            folder={entry}
            location={location}
            apiBase={apiBase}
            depth={depth + 1}
            selectedPath={selectedPath}
            onRead={onRead}
          >
            {(child) => (
              <FileTreeNode
                key={child.path}
                entry={child}
                depth={depth + 1}
                {...shared}
                selectedPath={
                  selectedPath === child.path ||
                  selectedPath?.startsWith(`${child.path}/`)
                    ? selectedPath
                    : null
                }
              />
            )}
          </FolderContents>
        )}
      </div>
    );
  }

  const attached = attachedPaths.has(entry.path);
  return (
    <button
      type="button"
      className={`file-tree-row file-tree-row--file${
        selectedPath === entry.path ? ' file-tree-row--selected' : ''
      }`}
      onClick={() => {
        const intent = parseWorkspaceOpenFilePreviewIntent({
          projectSlug,
          path: entry.path,
        });
        if (intent) onSelect(intent);
      }}
      {...rowProps}
    >
      <span className="file-tree-row__bullet" aria-hidden="true">
        ·
      </span>
      <span className="file-tree-row__name" title={entry.name}>
        {entry.name}
      </span>
      {attached && (
        <span
          className="file-tree-row__attached"
          role="img"
          title="Attached to chat context"
          aria-label="Attached to chat context"
        >
          ◆
        </span>
      )}
    </button>
  );
});

export function FileTreePanel({
  projectSlug,
  workingDir,
  thread,
  selectedPath = null,
  onFileSelect,
  onFolderMissing,
}: {
  projectSlug: string;
  workingDir: string;
  /**
   * The Session working in `workingDir`, when that is a separate copy of the
   * Project: Add to chat then reads the file there. A thread id, never a
   * conversation id.
   */
  thread?: string;
  selectedPath?: string | null;
  onFileSelect: (intent: OpenFilePreviewIntent) => void;
  /** Station answered that `workingDir` is not on the disk. */
  onFolderMissing?: () => void;
}) {
  const { apiBase } = useApiBase();
  // #2412: file reads and edits name the Project they act in.
  const location = useMemo(
    () => ({ projectSlug, workingDir }),
    [projectSlug, workingDir],
  );
  // More of a huge project folder, asked for in the folder shown now.
  const [asked, setAsked] = useState<{ in: CodingLocation; limit: number }>();
  const files = useCodingFolderQuery(location, '', apiBase, {
    ...folderReadOptions,
    limit: asked?.in === location ? asked.limit : undefined,
  });
  const tree = files.data?.entries ?? EMPTY_TREE;
  const folderMissing =
    files.error instanceof StationHttpError &&
    files.error.code === 'folder-missing';
  useEffect(() => {
    if (folderMissing) onFolderMissing?.();
  }, [folderMissing, onFolderMissing]);
  // A project whose whole tree came at once opens its top folders; in a
  // larger one they stay closed and are read when opened.
  const whole = !tree.some((entry) => entry.contents === 'not-loaded');
  const loadError = useRetainedReadFailure(files, { held: true });
  const loading = files.isLoading && !loadError;

  const createMut = useCreateCodingFileMutation(location, apiBase);
  const renameMut = useRenameCodingFileMutation(location, apiBase);
  const deleteMut = useDeleteCodingFileMutation(location, apiBase);

  const {
    files: attachedFiles,
    addFile,
    removeFile,
    removeFilesAtPath,
  } = useCodingFilesContext();
  const attachedPaths = useMemo(
    () =>
      new Set(
        attachedFiles
          .filter(
            (file) =>
              file.projectSlug === projectSlug && file.thread === thread,
          )
          .map((file) => file.path),
      ),
    [attachedFiles, projectSlug, thread],
  );

  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FileEntry | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const wanted = deferredSearch.trim();
  // Folders read one by one, for the filter: the search over the whole
  // project leaves out what Git ignores, and a file in the list must not
  // disappear from its own filter.
  const [readFolders, setReadFolders] = useState<{
    in: CodingLocation;
    entries: ReadonlyMap<string, FileEntry[]>;
  }>({ in: location, entries: new Map() });
  const keepRead = useCallback(
    (folder: string, entries: FileEntry[]) =>
      setReadFolders((kept) => {
        if (kept.in === location && kept.entries.get(folder) === entries)
          return kept;
        return {
          in: location,
          entries: new Map(kept.in === location ? kept.entries : []).set(
            folder,
            entries,
          ),
        };
      }),
    [location],
  );
  // Every file of the project, not only the folders opened so far. What is
  // already here is filtered at once and stands until the answer comes.
  const found = useCodingFileSearchQuery(location, wanted, apiBase);
  /** A closed folder keeps what was read, but not a file that is gone. */
  const forget = (path: string) =>
    setReadFolders((kept) => ({
      in: kept.in,
      entries: new Map(
        [...kept.entries].map(([folder, entries]) => [
          folder,
          entries.filter(
            (entry) =>
              entry.path !== path && !entry.path.startsWith(`${path}/`),
          ),
        ]),
      ),
    }));
  const { tree: visibleTree, expanded } = useMemo(
    () =>
      wanted
        ? treeOfMatches([
            ...(found.data?.entries ?? []),
            ...listedMatches(tree, wanted),
            ...(readFolders.in === location
              ? [...readFolders.entries.values()].flatMap((entries) =>
                  listedMatches(entries, wanted),
                )
              : []),
          ])
        : NOTHING_FILTERED,
    [wanted, tree, found.data, readFolders, location],
  );

  /** Said in the dialog while it is open, and over the list otherwise. */
  const nameRefused = fileMutationMessage(createMut.error ?? renameMut.error);
  const opError =
    actionError ??
    (prompt ? null : nameRefused) ??
    fileMutationMessage(deleteMut.error);

  const openMenu = useCallback(
    (entry: FileEntry | null, at: ContextMenuPoint, origin: HTMLElement) =>
      setMenu({ entry, at, origin }),
    [],
  );

  // Attach a file's current content to the chat context provider.
  const addToChat = async (entry: FileEntry) => {
    setActionError(null);
    const intent = parseWorkspaceOpenFilePreviewIntent({
      projectSlug,
      path: entry.path,
    });
    if (!intent) {
      setActionError('This file cannot be added to the active conversation.');
      return;
    }
    try {
      const preview = await previewProjectWorkspaceFile(apiBase, projectSlug, {
        path: intent.path,
        ...(thread ? { thread } : {}),
      });
      if (!addFile(intent, preview, thread)) {
        setActionError(
          'This preview cannot be added to the active conversation.',
        );
      }
    } catch (e) {
      const failure = describeStationFailure(
        e,
        undefined,
        undefined,
        undefined,
        {
          kind: 'read',
        },
      );
      setActionError(
        describeFailedAction("Couldn't add the file to chat.", failure),
      );
    }
  };

  const copyPath = async (entry: FileEntry) => {
    // The old `?.` short-circuited its own `.catch`, so the one origin that
    // actually has no clipboard — plain http:// from another device — was the
    // one case this error never reported (archive#3341).
    //
    // Clearing on success is deliberate and matches every other action in this
    // panel (`addToChat`, `sendToTerminal` both `setActionError(null)` first):
    // `actionError` is a single slot for "the last thing you asked for went
    // wrong", so a successful copy must not leave a stale sentence from an
    // earlier failure sitting under the tree.
    setActionError(
      (await copyToClipboard(entry.path)) ? null : "Couldn't copy the path.",
    );
  };

  // Type the path into the active terminal (trailing space to keep typing).
  const sendToTerminal = (entry: FileEntry) => {
    setActionError(null);
    if (!activeTerminalWriter.write(`${entry.path} `)) {
      setActionError('Open a terminal first, then send the path to it.');
    }
  };

  const menuActions = (
    entry: FileEntry | null,
    origin: HTMLElement,
  ): ContextMenuAction[] => {
    const actions: ContextMenuAction[] = [
      {
        key: 'new-file',
        label: 'New file',
        onSelect: () => setPrompt({ mode: 'create-file', entry, origin }),
      },
      {
        key: 'new-folder',
        label: 'New folder',
        onSelect: () => setPrompt({ mode: 'create-folder', entry, origin }),
      },
    ];
    if (entry) {
      if (entry.type === 'file') {
        const attachmentsForPath = attachedFiles.filter(
          (file) =>
            file.projectSlug === projectSlug &&
            file.path === entry.path &&
            file.thread === thread,
        );
        const hasWholeFile = attachmentsForPath.some((file) => !file.lineRange);

        if (attachmentsForPath.length === 0) {
          actions.push({
            key: 'add-to-chat',
            label: 'Add to chat',
            onSelect: () => void addToChat(entry),
          });
        } else {
          if (hasWholeFile) {
            actions.push({
              key: 'remove-from-chat',
              label:
                attachmentsForPath.length === 1
                  ? 'Remove from chat'
                  : 'Remove whole file from chat',
              onSelect: () =>
                removeFile({ projectSlug, path: entry.path }, thread),
            });
          }
          if (attachmentsForPath.length > (hasWholeFile ? 1 : 0)) {
            const attachmentNoun =
              attachmentsForPath.length === 1 ? 'attachment' : 'attachments';
            actions.push({
              key: 'remove-all-from-chat',
              label: `Remove all ${attachmentsForPath.length} ${attachmentNoun} from chat`,
              onSelect: () =>
                removeFilesAtPath(projectSlug, entry.path, thread),
            });
          }
        }
        actions.push({
          key: 'copy-path',
          label: 'Copy path',
          onSelect: () => {
            void copyPath(entry);
          },
        });
        actions.push({
          key: 'send-to-terminal',
          label: 'Send to terminal',
          onSelect: () => sendToTerminal(entry),
        });
      }
      actions.push({
        key: 'rename',
        label: 'Rename',
        onSelect: () => setPrompt({ mode: 'rename', entry, origin }),
      });
      actions.push({
        key: 'delete',
        label: 'Delete',
        tone: 'danger',
        onSelect: () => setDeleteTarget(entry),
      });
    }
    return actions;
  };

  // Directory a new entry should be created in, given the context entry.
  const createBase = (entry: FileEntry | null): string => {
    if (!entry) return '';
    return entry.type === 'directory' ? entry.path : parentDir(entry.path);
  };

  const clearWriteErrors = () => {
    setActionError(null);
    for (const mutation of [createMut, renameMut, deleteMut]) {
      if (mutation.error) mutation.reset();
    }
  };

  const confirmPrompt = (name: string) => {
    if (!prompt) return;
    clearWriteErrors();
    const { mode, entry } = prompt;
    // The dialog closes once the name worked; a refused one stays in it.
    const onSuccess = () =>
      setPrompt((current) => (current === prompt ? null : current));
    if (mode === 'rename' && entry) {
      const base = parentDir(entry.path);
      renameMut.mutate(
        { from: entry.path, to: base ? `${base}/${name}` : name },
        {
          onSuccess: () => {
            forget(entry.path);
            onSuccess();
          },
        },
      );
    } else {
      const base = createBase(entry);
      createMut.mutate(
        {
          target: base ? `${base}/${name}` : name,
          type: mode === 'create-folder' ? 'directory' : 'file',
        },
        { onSuccess },
      );
    }
  };

  // Inside a host that draws the pane's head itself (the Coding layout's
  // side panel), the title is the host's and the one control goes into its
  // row; the panel then draws no title row of its own (#3046 round).
  const headSlots = usePaneHeadSlots();
  // A panel's tab already says Files, so New file stands beside the filter.
  const inPanel = useRegionChromeSlots()?.panel !== undefined;
  // A refused refresh can still carry cached rows. Drop pending choices
  // so a later successful read can't reopen a stale menu or confirmation.
  if (loadError && !loadError.retryable) {
    if (menu) setMenu(null);
    if (prompt) setPrompt(null);
    if (deleteTarget) setDeleteTarget(null);
    const { error } = loadError;
    return (
      <ErrorState
        title="Couldn't load files"
        variant="compact"
        description={
          error instanceof StationHttpError && error.code === 'outside-project'
            ? 'Choose a folder in this Project or one of its worktrees.'
            : describeReadFailureDetail(error)
        }
      />
    );
  }
  const addAction = (
    <IconButton
      aria-label="New file or folder"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        openMenu(null, { x: r.left, y: r.bottom + 2 }, e.currentTarget);
      }}
    >
      <PlusGlyph />
    </IconButton>
  );

  const promptTitle =
    prompt?.mode === 'rename'
      ? 'Rename'
      : prompt?.mode === 'create-folder'
        ? 'New folder'
        : 'New file';
  const cancelPrompt = () => {
    clearWriteErrors();
    setPrompt((current) => (current === prompt ? null : current));
  };

  return (
    <div className="file-tree-panel">
      {headSlots ? (
        headSlots.trailing ? (
          createPortal(addAction, headSlots.trailing)
        ) : null
      ) : inPanel ? null : (
        <div className="file-tree-panel__header">
          <span className="file-tree-panel__title">Files</span>
          {addAction}
        </div>
      )}

      {/* A filter over nothing has nothing to say: it shows once there is a
          tree to filter, and stays while a filter is typed. */}
      {(inPanel || loading || tree.length > 0 || search !== '') && (
        <div
          className={`file-tree-panel__search${inPanel ? ' file-tree-panel__search--first' : ''}`}
        >
          <input
            type="search"
            className="file-tree-panel__search-input"
            aria-label="Filter files"
            placeholder="Filter files…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {inPanel && !headSlots && addAction}
        </div>
      )}

      <div className="file-tree-panel__answer">
        <AttachedNotice
          place="over"
          notice={
            opError
              ? { tone: 'warning', text: opError, onDismiss: clearWriteErrors }
              : null
          }
        />
      </div>

      <section
        className="file-tree-panel__scroll"
        aria-label="File tree"
        onContextMenu={(e) => {
          // Right-click on the empty area → root-level menu.
          if (e.target === e.currentTarget && !wantsNativeContextMenu(e)) {
            e.preventDefault();
            openMenu(null, { x: e.clientX, y: e.clientY }, e.currentTarget);
          }
        }}
      >
        {loading && (
          <SkeletonList count={5} withIcon={false} label="Loading files" />
        )}
        {loadError && !loadError.held && (
          <ReadFailure
            thing="files"
            failure={loadError}
            onRetry={() => void files.refetch()}
          />
        )}
        {!loading && !loadError && tree.length === 0 && (
          // The state family's one empty row, never a bare line or a blank
          // pane. With a folder it states its own fact and offers its own one
          // action: the repository step belongs to Diff, which needs Git. With
          // no folder there is no action here, so the line says what to do.
          <Empty
            variant="compact"
            label={workingDir ? 'No files yet' : 'No folder set'}
            description={
              workingDir
                ? undefined
                : 'Add a repository to this project to see its files.'
            }
            action={
              workingDir ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={(event) => {
                    const box = event.currentTarget.getBoundingClientRect();
                    openMenu(
                      null,
                      { x: box.left, y: box.bottom + 2 },
                      event.currentTarget,
                    );
                  }}
                >
                  New file
                </Button>
              ) : undefined
            }
          />
        )}
        {!loading &&
          !loadError &&
          tree.length > 0 &&
          wanted &&
          visibleTree.length === 0 &&
          (found.isFetching ? (
            <SkeletonList count={3} withIcon={false} label="Searching files" />
          ) : (
            <div className="file-tree-panel__hint">
              No files match “{wanted}”. Files that Git ignores are found only
              in folders you have opened.
            </div>
          ))}
        {wanted && found.isError && (
          <div className="file-tree-panel__hint">
            Couldn't search the whole project. These are the folders already
            open.
          </div>
        )}
        <FolderRows
          folder={
            wanted
              ? { entries: visibleTree, truncated: false }
              : (files.data ?? NO_FOLDER)
          }
          selectedPath={selectedPath}
          depth={0}
          loadingMore={files.isPlaceholderData}
          onMore={() =>
            setAsked({ in: location, limit: twiceAsMuch(files.data) })
          }
        >
          {(entry) => (
            <FileTreeNode
              key={entry.path}
              entry={entry}
              location={location}
              apiBase={apiBase}
              openAtFirst={whole}
              depth={0}
              forceOpen={expanded}
              selectedPath={
                selectedPath === entry.path ||
                selectedPath?.startsWith(`${entry.path}/`)
                  ? selectedPath
                  : null
              }
              attachedPaths={attachedPaths}
              onSelect={onFileSelect}
              onContextMenu={openMenu}
              onRead={keepRead}
            />
          )}
        </FolderRows>
        {wanted && found.data?.truncated && (
          <div className="file-tree-panel__hint">
            There may be more matches. Type more of the name to find them.
          </div>
        )}
        {loadError?.held && (
          <HeldReadNote
            alone
            since={files.dataUpdatedAt}
            failed
            retrying={loadError.retrying}
            onRefresh={() => void files.refetch()}
          />
        )}
      </section>

      {menu && (
        <ContextMenu
          at={menu.at}
          origin={menu.origin}
          label={
            menu.entry ? `Actions for ${menu.entry.name}` : 'File tree actions'
          }
          actions={menuActions(menu.entry, menu.origin)}
          onClose={() => setMenu(null)}
        />
      )}

      {prompt && (
        <LazyBoundary
          load={loadPrompt}
          pending={null}
          shareAcrossMounts
          componentProps={{
            returnFocusTarget: prompt.origin,
            title: promptTitle,
            label: prompt.mode === 'rename' ? 'New name' : 'Name',
            initialValue: prompt.mode === 'rename' ? prompt.entry?.name : '',
            placeholder:
              prompt.mode === 'create-folder' ? 'components' : 'file.ts',
            confirmLabel: prompt.mode === 'rename' ? 'Rename' : 'Create',
            validate: (value) =>
              value.includes('/') ? 'A name can’t contain a slash.' : null,
            pending: createMut.isPending || renameMut.isPending,
            refused: nameRefused,
            onConfirm: confirmPrompt,
            onCancel: cancelPrompt,
          }}
          unavailable={(action) => (
            <ConfirmModal
              isOpen
              title={promptTitle}
              message="Couldn't load the prompt."
              overlayClassName="modal-overlay"
              returnFocusTarget={prompt.origin}
              confirmLabel={action.label}
              onConfirm={action.onClick}
              onCancel={cancelPrompt}
            />
          )}
        />
      )}

      <ConfirmModal
        isOpen={deleteTarget !== null}
        title={
          deleteTarget?.type === 'directory' ? 'Delete folder' : 'Delete file'
        }
        message={`Delete “${deleteTarget?.name ?? ''}”? This cannot be undone.`}
        confirmLabel="Delete"
        variant="danger"
        onConfirm={() => {
          clearWriteErrors();
          if (deleteTarget) {
            const { path } = deleteTarget;
            deleteMut.mutate(
              { target: path },
              { onSuccess: () => forget(path) },
            );
          }
          setDeleteTarget(null);
        }}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
