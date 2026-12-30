/**
 * @vitest-environment jsdom
 */

import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  clipboardAbsent,
  clipboardRefuses,
  clipboardWrites,
} from '../../../__tests__/clipboard-stubs';

const createMutate = vi.fn();
const createReset = vi.fn();
let createError: Error | null = null;
const renameMutate = vi.fn();
const deleteMutate = vi.fn();
const previewProjectWorkspaceFileMock = vi.fn();
const refetchFiles = vi.fn();

const filesState: {
  data: unknown;
  truncated: boolean;
  total?: number;
  isLoading: boolean;
  error: unknown;
} = {
  data: [],
  truncated: false,
  isLoading: false,
  error: null,
};
/** What reading one folder answers, and which folders were asked for. */
let folderReads: Record<string, object> = {};
const foldersRead: string[] = [];
const limitsAsked: [string, number][] = [];
let askAgainAfter:
  | ((error: Error | null) => number | false | undefined)
  | undefined;
let searches: Record<string, object> = {};

vi.mock('@kontourai/station-sdk', () => ({
  CODING_FOLDER_MAX: 50_000,
  useCodingFolderQuery: (
    _location: unknown,
    folder: string,
    _apiBase: string,
    config?: {
      enabled?: boolean;
      limit?: number;
      refetchIntervalForError?: typeof askAgainAfter;
    },
  ) => {
    askAgainAfter = config?.refetchIntervalForError;
    if (config?.limit) limitsAsked.push([folder, config.limit]);
    if (folder) {
      if (config?.enabled) foldersRead.push(folder);
      return config?.enabled ? (folderReads[folder] ?? {}) : {};
    }
    return {
      ...filesState,
      data: filesState.data && {
        entries: filesState.data,
        truncated: filesState.truncated,
        total: filesState.total,
      },
      refetch: refetchFiles,
      fetchStatus: 'idle',
      dataUpdatedAt: filesState.data ? Date.now() : 0,
    };
  },
  useCodingFileSearchQuery: (_location: unknown, query: string) =>
    query ? (searches[query] ?? {}) : {},
  useCreateCodingFileMutation: () => ({
    mutate: createMutate,
    error: createError,
    reset: createReset,
  }),
  useRenameCodingFileMutation: () => ({ mutate: renameMutate, error: null }),
  useDeleteCodingFileMutation: () => ({ mutate: deleteMutate, error: null }),
}));
vi.mock('@kontourai/station-sdk/workspace-file-preview', () => ({
  previewProjectWorkspaceFile: (...args: unknown[]) =>
    previewProjectWorkspaceFileMock(...args),
}));

vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: '' }),
}));

const addFileMock = vi.fn();
const removeFileMock = vi.fn();
const removeFilesAtPathMock = vi.fn();
const attachState: {
  files: {
    projectSlug: string;
    path: string;
    content: string;
    lineRange?: { start: number; end: number };
  }[];
} = {
  files: [],
};
vi.mock('../../../providers/context/CodingFilesContextProvider', () => ({
  useCodingFilesContext: () => ({
    files: attachState.files,
    has: (p: string) => attachState.files.some((f) => f.path === p),
    addFile: addFileMock,
    removeFile: removeFileMock,
    removeFilesAtPath: removeFilesAtPathMock,
  }),
}));

import { PaneHeadSlotsContext } from '../../../workspace-panes/PaneHeadSlots';
import { RegionChromeSlotsContext } from '../../../workspace-panes/RegionChromeSlots';
import { activeTerminalWriter } from '../activeTerminal';
import { FileTreePanel } from '../FileTreePanel';
import * as treeFilter from '../fileTreeFilter';

const tree = [
  {
    name: 'src',
    path: 'src',
    type: 'directory',
    children: [{ name: 'app.ts', path: 'src/app.ts', type: 'file' }],
  },
  { name: 'README.md', path: 'README.md', type: 'file' },
];

beforeEach(() => {
  filesState.data = tree;
  filesState.truncated = false;
  filesState.total = undefined;
  limitsAsked.length = 0;
  filesState.isLoading = false;
  filesState.error = null;
  folderReads = {};
  foldersRead.length = 0;
  searches = {};
  refetchFiles.mockReset();
  attachState.files = [];
  createMutate.mockClear();
  createError = null;
  createReset.mockClear();
  renameMutate.mockClear();
  deleteMutate.mockClear();
  previewProjectWorkspaceFileMock.mockReset();
  addFileMock.mockClear();
  addFileMock.mockReturnValue(true);
  removeFileMock.mockClear();
  removeFilesAtPathMock.mockClear();
  clipboardAbsent();
});

/** What the panel's notice says; null when none is shown. */
const said = () =>
  document.querySelector('.attached-notice__strip[data-tone]')?.textContent ??
  null;

function renderPanel(onFileSelect = vi.fn()) {
  return render(
    <FileTreePanel
      projectSlug="project"
      workingDir="/repo"
      onFileSelect={onFileSelect}
    />,
  );
}

describe('FileTreePanel', () => {
  test('a rejected rename prompt can be canceled and returns focus to the file row', async () => {
    vi.doMock('../../modals/PromptModal', () => {
      throw new Error('Prompt chunk unavailable');
    });
    try {
      renderPanel();
      const file = screen.getByRole('button', { name: /app\.ts/ });
      file.focus();
      fireEvent.contextMenu(file);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));

      const dialog = await screen.findByRole('dialog', { name: 'Rename' });
      expect(dialog.contains(document.activeElement)).toBe(true);
      expect(
        within(dialog).getByText("Couldn't load the prompt."),
      ).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      expect(screen.queryByRole('dialog', { name: 'Rename' })).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(file));
      expect(renameMutate).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock('../../modals/PromptModal');
    }
  });

  test('reuses filtering for menu changes and refreshes results when search or tree changes', () => {
    const filter = vi.spyOn(treeFilter, 'treeOfMatches');
    const onFileSelect = vi.fn();
    try {
      const mounted = renderPanel(onFileSelect);
      expect(screen.getByText('README.md')).toBeTruthy();
      const initialCalls = filter.mock.calls.length;
      fireEvent.contextMenu(screen.getByText('app.ts'));
      expect(screen.getByRole('menu')).toBeTruthy();
      expect(filter).toHaveBeenCalledTimes(initialCalls);
      fireEvent.change(screen.getByPlaceholderText('Filter files…'), {
        target: { value: 'README' },
      });
      expect(screen.queryByText('app.ts')).toBeNull();
      expect(screen.getByText('README.md')).toBeTruthy();
      expect(filter).toHaveBeenCalledTimes(initialCalls + 1);
      filesState.data = [
        ...tree,
        { name: 'README-notes.md', path: 'README-notes.md', type: 'file' },
      ];
      mounted.rerender(
        <FileTreePanel
          projectSlug="project"
          workingDir="/repo"
          onFileSelect={onFileSelect}
        />,
      );
      expect(screen.getByText('README-notes.md')).toBeTruthy();
      expect(filter).toHaveBeenCalledTimes(initialCalls + 2);
    } finally {
      filter.mockRestore();
    }
  });

  test('renders directories and (expanded) files', () => {
    renderPanel();
    expect(screen.getByText('src')).toBeTruthy();
    expect(screen.getByText('app.ts')).toBeTruthy();
    expect(screen.getByText('README.md')).toBeTruthy();
  });

  test('offers a retry of the file listing after a read failure', () => {
    filesState.data = undefined;
    filesState.error = new Error('The workspace could not be read');
    renderPanel();

    expect(screen.getByText("Couldn't load files")).toBeTruthy();
    expect(screen.queryByText('Try again in a moment.')).toBeNull();
    expect(screen.queryByText('The workspace could not be read')).toBeNull();
    expect(refetchFiles).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetchFiles).toHaveBeenCalledTimes(1);
    expect(createMutate).not.toHaveBeenCalled();
    expect(renameMutate).not.toHaveBeenCalled();
    expect(deleteMutate).not.toHaveBeenCalled();
  });

  test('a temporary failure keeps the last file list and offers one refresh', () => {
    filesState.error = new StationHttpError(503, 'Unavailable');
    renderPanel();
    expect(screen.getByText('app.ts')).toBeTruthy();
    expect(screen.getByText(/^As of /)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(refetchFiles).toHaveBeenCalledTimes(1);
  });

  test('a refused refresh hides the previous listing and its file actions', () => {
    const panel = renderPanel();
    fireEvent.contextMenu(screen.getByText('app.ts'));
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeTruthy();

    filesState.error = new StationHttpError(403, 'private path', {
      code: 'outside-project',
    });
    const refresh = () =>
      panel.rerender(
        <FileTreePanel
          projectSlug="project"
          workingDir="/repo"
          onFileSelect={vi.fn()}
        />,
      );
    refresh();
    expect(screen.getByRole('alert').textContent).toContain(
      'Choose a folder in this Project',
    );
    expect(screen.queryByText('private path')).toBeNull();
    expect(screen.queryByText('app.ts')).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'New file or folder' }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    filesState.error = null;
    refresh();
    expect(screen.getByText('app.ts')).toBeTruthy();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('the filter input prunes the tree to matches', () => {
    renderPanel();
    fireEvent.change(screen.getByPlaceholderText('Filter files…'), {
      target: { value: 'readme' },
    });
    expect(screen.getByText('README.md')).toBeTruthy();
    expect(screen.queryByText('app.ts')).toBeNull();
  });

  test('right-click a file opens a menu and Delete confirms then mutates', () => {
    renderPanel();
    fireEvent.contextMenu(screen.getByText('README.md'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    // ConfirmModal appears; the mutation only fires after confirming.
    expect(deleteMutate).not.toHaveBeenCalled();
    const confirm = screen
      .getAllByRole('button', { name: 'Delete' })
      .find((b) => b.classList.contains('button--danger'));
    fireEvent.click(confirm!);
    expect(deleteMutate).toHaveBeenCalledWith(
      { target: 'README.md' },
      expect.anything(),
    );
  });

  test('New file from a directory creates inside it', async () => {
    renderPanel();
    fireEvent.contextMenu(screen.getByText('src'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New file' }));
    fireEvent.change(await screen.findByRole('textbox'), {
      target: { value: 'new.ts' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(createMutate).toHaveBeenCalledWith(
      { target: 'src/new.ts', type: 'file' },
      expect.anything(),
    );
  });

  test('a refused name stays in its dialog with the reason, until it is changed or it worked', async () => {
    const view = renderPanel();
    const again = () =>
      view.rerender(
        <FileTreePanel
          projectSlug="project"
          workingDir="/repo"
          onFileSelect={vi.fn()}
        />,
      );
    fireEvent.contextMenu(screen.getByText('src'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New file' }));
    const name = await screen.findByRole<HTMLInputElement>('textbox');
    fireEvent.change(name, { target: { value: 'app.ts' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    createError = new StationHttpError(409, 'private path', {
      code: 'file-exists',
    });
    again();
    expect(said()).toBe('That name is already in use. Choose another name.');
    expect(name.value).toBe('app.ts');

    fireEvent.change(name, { target: { value: 'available.ts' } });
    expect(said()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(createReset).toHaveBeenCalled();
    const [input, { onSuccess }] = createMutate.mock.lastCall as [
      object,
      { onSuccess: () => void },
    ];
    expect(input).toEqual({ target: 'src/available.ts', type: 'file' });
    createError = null;
    act(() => onSuccess());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  describe('a project larger than one answer', () => {
    const unread = (name: string, contents = 'not-loaded') => ({
      name,
      path: name,
      type: 'directory',
      children: [],
      contents,
    });

    test('keeps its folders closed, and reads one when it is opened', () => {
      filesState.data = [unread('assets'), ...tree];
      folderReads = {
        assets: {
          data: {
            entries: [
              { name: 'pier.png', path: 'assets/pier.png', type: 'file' },
            ],
            truncated: false,
            total: 1,
          },
        },
      };
      renderPanel();
      expect(screen.queryByText('app.ts')).toBeNull();
      expect(foldersRead).toEqual([]);
      fireEvent.click(screen.getByText('assets'));
      expect(screen.getByText('pier.png')).toBeTruthy();
      expect(screen.queryByText(/shown\./)).toBeNull();
    });

    const manyFiles = (folder: string, count: number) =>
      Array.from({ length: count }, (_, at) => ({
        name: `tile-${at + 1}.svg`,
        path: `${folder}/tile-${at + 1}.svg`,
        type: 'file',
      }));

    test('a long folder is drawn as far as it is scrolled, and counts the rest', () => {
      filesState.data = [unread('tiles'), ...tree];
      folderReads = {
        tiles: {
          data: {
            entries: manyFiles('tiles', 450),
            truncated: false,
            total: 450,
          },
        },
      };
      let scrolledToEnd: (() => void) | undefined;
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          constructor(report: (changes: object[]) => void) {
            scrolledToEnd = () => report([{ isIntersecting: true }]);
          }
          observe() {}
          disconnect() {}
        },
      );
      try {
        renderPanel();
        fireEvent.click(screen.getByText('tiles'));
        expect(screen.getByText('tile-200.svg')).toBeTruthy();
        expect(screen.queryByText('tile-201.svg')).toBeNull();
        expect(screen.getByText('200 of 450 shown.')).toBeTruthy();
        // What stands after the huge folder is not lost behind it.
        expect(screen.getByText('README.md')).toBeTruthy();
        act(() => scrolledToEnd?.());
        expect(screen.getByText('400 of 450 shown.')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
        expect(screen.getByText('tile-450.svg')).toBeTruthy();
        expect(screen.queryByText(/shown\./)).toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    test('more than one read holds is counted, and Show more asks for it', () => {
      filesState.data = [unread('tiles')];
      folderReads = {
        tiles: {
          data: {
            entries: manyFiles('tiles', 150),
            truncated: true,
            total: 12_480,
          },
        },
      };
      renderPanel();
      fireEvent.click(screen.getByText('tiles'));
      expect(screen.getByText('150 of 12,480 shown.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
      expect(limitsAsked.at(-1)).toEqual(['tiles', 300]);
    });

    test('one press draws what it asked for', () => {
      filesState.data = [unread('tiles')];
      const holding = (count: number) => ({
        tiles: {
          data: {
            entries: manyFiles('tiles', count),
            truncated: count < 350,
            total: 350,
          },
        },
      });
      folderReads = holding(200);
      renderPanel();
      fireEvent.click(screen.getByText('tiles'));
      folderReads = holding(350);
      fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
      expect(screen.getByText('tile-350.svg')).toBeTruthy();
      expect(screen.queryByText(/shown\./)).toBeNull();
    });

    test('a Station that cannot count says the list may not be whole', () => {
      filesState.truncated = true;
      renderPanel();
      expect(
        screen.getByText(/^There may be more here than this Station lists\./),
      ).toBeTruthy();
    });

    test('the filter still finds a listed file the whole-project search leaves out', () => {
      filesState.data = [
        unread('config'),
        { name: '.env', path: '.env', type: 'file' },
      ];
      folderReads = {
        config: {
          data: {
            entries: [
              { name: '.env.local', path: 'config/.env.local', type: 'file' },
            ],
            truncated: false,
            total: 1,
          },
        },
      };
      searches = { '.env': { data: { entries: [], truncated: false } } };
      renderPanel();
      fireEvent.click(screen.getByText('config'));
      fireEvent.change(screen.getByPlaceholderText('Filter files…'), {
        target: { value: '.env' },
      });
      expect(screen.getByText('.env')).toBeTruthy();
      expect(screen.getByText('.env.local')).toBeTruthy();
    });

    test('says why an open folder shows nothing', () => {
      const refetch = vi.fn();
      filesState.data = [
        unread('locked', 'unreadable'),
        unread('slow'),
        unread('broken'),
        unread('gone-locked'),
        { name: 'bare', path: 'bare', type: 'directory', children: [] },
      ];
      folderReads = {
        broken: {
          isError: true,
          error: new TypeError('Failed to fetch'),
          errorUpdatedAt: 1,
          fetchStatus: 'idle',
          refetch,
        },
        'gone-locked': {
          isError: true,
          error: new StationHttpError(409, 'x', { code: 'folder-unreadable' }),
        },
      };
      renderPanel();
      for (const name of ['locked', 'slow', 'broken', 'gone-locked', 'bare'])
        fireEvent.click(screen.getByText(name));
      expect(
        screen.getAllByText('Station may not read this folder.'),
      ).toHaveLength(2);
      expect(screen.getByLabelText('Loading slow')).toBeTruthy();
      expect(screen.getByText('Empty folder')).toBeTruthy();
      // Station tries again by itself; pressing only hurries it.
      expect(screen.getByText(/Station keeps trying\./)).toBeTruthy();
      expect(askAgainAfter?.(new TypeError('Failed to fetch'))).toBeGreaterThan(
        0,
      );
      expect(
        askAgainAfter?.(new StationHttpError(409, 'x', { code: 'refused' })),
      ).toBeUndefined();
      fireEvent.click(screen.getByRole('button', { name: 'Try now' }));
      expect(refetch).toHaveBeenCalledOnce();
    });

    test('the filter finds files in folders nobody opened, and says when more match', () => {
      filesState.data = [unread('src')];
      searches = {
        tide: {
          data: {
            entries: [
              { name: 'tides.ts', path: 'src/api/tides.ts', type: 'file' },
            ],
            truncated: true,
          },
        },
      };
      renderPanel();
      const filter = screen.getByPlaceholderText('Filter files…');
      fireEvent.change(filter, { target: { value: 'tide' } });
      expect(screen.getByText('tides.ts')).toBeTruthy();
      expect(screen.getByText('api')).toBeTruthy();
      expect(screen.getByText(/^There may be more matches/)).toBeTruthy();
    });
  });

  test('Rename pre-fills the name and mutates with the new path', async () => {
    renderPanel();
    fireEvent.contextMenu(screen.getByText('app.ts'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = await screen.findByRole<HTMLInputElement>('textbox');
    expect(input.value).toBe('app.ts');
    fireEvent.change(input, { target: { value: 'main.ts' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect(renameMutate).toHaveBeenCalledWith(
      { from: 'src/app.ts', to: 'src/main.ts' },
      expect.anything(),
    );
  });

  test('a name with a slash is rejected before mutating', async () => {
    renderPanel();
    fireEvent.contextMenu(screen.getByText('src'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New file' }));
    fireEvent.change(await screen.findByRole('textbox'), {
      target: { value: 'a/b.ts' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(createMutate).not.toHaveBeenCalled();
    expect(screen.getByText('A name can’t contain a slash.')).toBeTruthy();
  });

  describe('touch', () => {
    const finger = {
      pointerType: 'touch',
      pointerId: 7,
      isPrimary: true,
      button: 0,
      clientX: 30,
      clientY: 60,
    };
    const backdrop = () => screen.getByRole('button', { name: 'Close menu' });
    const file = () => screen.getByRole('button', { name: /app\.ts/ });
    const menu = () => screen.getByRole('menu', { name: 'Actions for app.ts' });

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
      fireEvent.keyDown(document.body);
      vi.useRealTimers();
    });

    function holdFile() {
      const row = file();
      fireEvent.pointerDown(row, finger);
      act(() => {
        vi.advanceTimersByTime(500);
      });
      const first = within(menu()).getByRole('menuitem', { name: 'New file' });
      expect(document.activeElement).toBe(first);
      fireEvent.pointerUp(row, finger);
      // Chromium hit-tests the lift again. jsdom needs the default focus
      // action supplied explicitly, and only for an uncancelled mousedown.
      const target = backdrop();
      if (fireEvent.mouseDown(target)) act(() => target.focus());
      const release = target.isConnected ? target : row;
      fireEvent.mouseUp(release);
      fireEvent.click(release);
      return first;
    }

    test('lifting a hold keeps file actions focused without opening the file', () => {
      const onSelect = vi.fn();
      renderPanel(onSelect);
      const first = holdFile();
      expect(onSelect).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(first);
      expect(
        within(menu()).getByRole('menuitem', { name: 'Rename' }),
      ).toBeTruthy();
    });

    test('the next tap outside closes file actions', () => {
      renderPanel();
      holdFile();
      expect(file().hasAttribute('data-context-menu-open')).toBe(true);
      const outside = backdrop();
      fireEvent.pointerDown(outside, finger);
      fireEvent.pointerUp(outside, finger);
      expect(screen.queryByRole('menu')).toBeNull();
      expect(file().hasAttribute('data-context-menu-open')).toBe(false);
    });

    test('a second hold reopens file actions', () => {
      renderPanel();
      holdFile();
      fireEvent.keyDown(menu(), { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();
      const next = holdFile();
      expect(document.activeElement).toBe(next);
      expect(menu().contains(next)).toBe(true);
    });

    test('a short tap opens the file', () => {
      const onSelect = vi.fn();
      renderPanel(onSelect);
      const row = file();
      fireEvent.pointerDown(row, finger);
      fireEvent.pointerUp(row, finger);
      fireEvent.mouseDown(row);
      fireEvent.mouseUp(row);
      fireEvent.click(row);
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(onSelect).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ path: 'src/app.ts' }),
      );
      expect(screen.queryByRole('menu')).toBeNull();
    });

    test('scrolling past a file cancels the hold', () => {
      const onSelect = vi.fn();
      renderPanel(onSelect);
      const row = file();
      fireEvent.pointerDown(row, finger);
      fireEvent.pointerMove(row, { ...finger, clientY: 80 });
      act(() => {
        vi.advanceTimersByTime(500);
      });
      fireEvent.pointerCancel(row, finger);
      expect(screen.queryByRole('menu')).toBeNull();
      expect(onSelect).not.toHaveBeenCalled();
    });
  });

  test.each(['origin', 'chosen control'] as const)(
    'New file keeps dialog focus and respects %s focus after cancel',
    async (destination) => {
      renderPanel();
      const trigger = screen.getByRole('button', {
        name: 'New file or folder',
      });
      trigger.focus();
      fireEvent.click(trigger);
      const newFile = screen.getByRole('menuitem', { name: 'New file' });
      expect(screen.getByRole('menuitem', { name: 'New folder' })).toBeTruthy();
      expect(document.activeElement).toBe(newFile);

      fireEvent.click(newFile);
      const name = await screen.findByRole('textbox', { name: 'Name' });
      await act(async () => {
        await new Promise(requestAnimationFrame);
      });
      expect(screen.queryByRole('menu')).toBeNull();
      expect(document.activeElement).toBe(name);

      fireEvent.keyDown(name, { key: 'Escape' });
      expect(screen.queryByRole('dialog', { name: 'New file' })).toBeNull();
      const chosen = screen.getByRole('searchbox', { name: 'Filter files' });
      if (destination === 'chosen control') chosen.focus();
      await act(async () => {
        await new Promise(requestAnimationFrame);
      });
      expect(document.activeElement).toBe(
        destination === 'origin' ? trigger : chosen,
      );
      expect(createMutate).not.toHaveBeenCalled();
    },
  );

  test('the labeled empty file-tree region keeps the root menu available alongside the header action', () => {
    renderPanel();
    const fileTree = screen.getByRole('region', { name: 'File tree' });

    fireEvent.contextMenu(fileTree, { clientX: 24, clientY: 48 });
    expect(screen.getByRole('menuitem', { name: 'New file' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close menu' }));

    fireEvent.click(screen.getByRole('button', { name: 'New file or folder' }));
    expect(screen.getByRole('menuitem', { name: 'New folder' })).toBeTruthy();
  });

  test('an empty folder is one line and one action, with no repository step and no filter field', () => {
    filesState.data = [];
    renderPanel();
    const row = document.querySelector('.empty--compact');
    expect(row, 'no empty row').not.toBeNull();
    // "No files yet" and New file only: the repository step is Diff's.
    expect(row?.textContent).toBe('No files yetNew file');
    expect(row?.querySelector('.empty__description')).toBeNull();
    expect(row?.textContent).not.toMatch(/repository/i);
    // A filter over nothing is not drawn.
    expect(
      screen.queryByRole('searchbox', { name: 'Filter files' }),
    ).toBeNull();
    // The one action opens the same root menu the header's + does.
    fireEvent.click(screen.getByRole('button', { name: 'New file' }));
    expect(screen.getByRole('menuitem', { name: 'New folder' })).toBeTruthy();
  });

  test('the filter field comes with the first file', () => {
    renderPanel();
    expect(
      screen.getByRole('searchbox', { name: 'Filter files' }),
    ).toBeTruthy();
  });

  test('a project with no folder says so, and what to add', () => {
    filesState.data = [];
    render(
      <FileTreePanel
        projectSlug="project"
        workingDir=""
        onFileSelect={vi.fn()}
      />,
    );
    const row = document.querySelector('.empty--compact');
    expect(row?.textContent).toContain('No folder set');
    expect(row?.textContent).toContain('Add a repository to this project');
    expect(screen.queryByRole('button', { name: 'New file' })).toBeNull();
    expect(
      screen.queryByRole('searchbox', { name: 'Filter files' }),
    ).toBeNull();
    expect(document.querySelector('.file-tree-panel__hint')).toBeNull();
  });

  test('Add to chat uses the bounded Project preview and attaches its normalized context', async () => {
    previewProjectWorkspaceFileMock.mockResolvedValue({
      path: 'src/app.ts',
      status: 'ready',
      renderKind: 'source',
      content: 'const x = 1;',
    });
    renderPanel();
    fireEvent.contextMenu(screen.getByText('app.ts'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add to chat' }));
    // Content is fetched workspace-scoped (root + relative path), then attached.
    await vi.waitFor(() => expect(addFileMock).toHaveBeenCalled());
    expect(previewProjectWorkspaceFileMock).toHaveBeenCalledWith(
      '',
      'project',
      { path: 'src/app.ts' },
    );
    expect(addFileMock).toHaveBeenCalledWith(
      { projectSlug: 'project', path: 'src/app.ts' },
      expect.objectContaining({ content: 'const x = 1;' }),
      undefined,
    );
  });

  test('Add to chat reads the file where the chat works, not the main folder', async () => {
    const preview = { path: 'src/app.ts', status: 'ready', content: 'theirs' };
    previewProjectWorkspaceFileMock.mockResolvedValue(preview);
    // The main folder's file of the same path is attached already.
    attachState.files = [
      { projectSlug: 'project', path: 'src/app.ts', content: 'mine' },
    ];
    render(
      <FileTreePanel
        projectSlug="project"
        workingDir="/copies/fix-tide"
        thread="thread-1"
        onFileSelect={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText('Attached to chat context')).toBeNull();
    fireEvent.contextMenu(screen.getByText('app.ts'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add to chat' }));
    await vi.waitFor(() =>
      expect(addFileMock).toHaveBeenCalledWith(
        { projectSlug: 'project', path: 'src/app.ts' },
        preview,
        'thread-1',
      ),
    );
    expect(previewProjectWorkspaceFileMock).toHaveBeenCalledWith(
      '',
      'project',
      { path: 'src/app.ts', thread: 'thread-1' },
    );
  });

  test.each([
    ['folder-missing', 409, 1],
    ['outside-project', 403, 0],
  ])('a folder refused as %s is reported as gone %#', (code, status, times) => {
    filesState.data = undefined as never;
    filesState.error = new StationHttpError(status, 'private path', { code });
    const onFolderMissing = vi.fn();
    render(
      <FileTreePanel
        projectSlug="project"
        workingDir="/copies/fix-tide"
        onFileSelect={vi.fn()}
        onFolderMissing={onFolderMissing}
      />,
    );
    expect(onFolderMissing).toHaveBeenCalledTimes(times);
  });

  test('a refused preview explains the failed read without attaching a file', async () => {
    previewProjectWorkspaceFileMock.mockRejectedValue(
      new StationHttpError(403, 'private path'),
    );
    renderPanel();
    fireEvent.contextMenu(screen.getByText('app.ts'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add to chat' }));
    expect((await screen.findByRole('status')).textContent).toBe(
      "Couldn't add the file to chat. Station refused this device access.",
    );
    expect(previewProjectWorkspaceFileMock).toHaveBeenCalledTimes(1);
    expect(addFileMock).not.toHaveBeenCalled();
  });

  test('an attached file offers Remove from chat and shows a marker', () => {
    attachState.files = [
      { projectSlug: 'project', path: 'src/app.ts', content: 'x' },
    ];
    renderPanel();
    expect(screen.getByLabelText('Attached to chat context')).toBeTruthy();
    fireEvent.contextMenu(screen.getByText('app.ts'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from chat' }));
    expect(removeFileMock).toHaveBeenCalledWith(
      { projectSlug: 'project', path: 'src/app.ts' },
      undefined,
    );
  });

  test('keeps exact whole-file removal distinct from all same-path attachments', () => {
    attachState.files = [
      { projectSlug: 'project', path: 'src/app.ts', content: 'whole' },
      {
        projectSlug: 'project',
        path: 'src/app.ts',
        content: 'first range',
        lineRange: { start: 8, end: 12 },
      },
      {
        projectSlug: 'project',
        path: 'src/app.ts',
        content: 'second range',
        lineRange: { start: 20, end: 24 },
      },
    ];
    renderPanel();
    fireEvent.contextMenu(screen.getByText('app.ts'));

    fireEvent.click(
      screen.getByRole('menuitem', { name: 'Remove whole file from chat' }),
    );
    expect(removeFileMock).toHaveBeenCalledWith(
      { projectSlug: 'project', path: 'src/app.ts' },
      undefined,
    );
    expect(removeFilesAtPathMock).not.toHaveBeenCalled();

    fireEvent.contextMenu(screen.getByText('app.ts'));
    fireEvent.click(
      screen.getByRole('menuitem', {
        name: 'Remove all 3 attachments from chat',
      }),
    );
    expect(removeFilesAtPathMock).toHaveBeenCalledWith(
      'project',
      'src/app.ts',
      undefined,
    );
  });

  test('Copy path writes the workspace-relative path to the clipboard', async () => {
    const writeText = clipboardWrites();
    renderPanel();
    fireEvent.contextMenu(screen.getByText('app.ts'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy path' }));
    expect(writeText).toHaveBeenCalledWith('src/app.ts');
    // A resolved write leaves no error behind.
    await waitFor(() =>
      expect(screen.queryByText('Clipboard unavailable')).toBeNull(),
    );
  });

  // archive#3341: `navigator.clipboard?.writeText(p).catch(...)` short-circuits
  // the whole expression when there is no clipboard, so the `.catch` that was
  // supposed to report this never ran on the one origin that needs it.
  test('an insecure origin with no clipboard API reports the failure', async () => {
    clipboardAbsent();
    renderPanel();
    fireEvent.contextMenu(screen.getByText('app.ts'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy path' }));
    await waitFor(() =>
      expect(screen.getByText("Couldn't copy the path.")).toBeTruthy(),
    );
  });

  test('a refused write reports the failure', async () => {
    clipboardRefuses();
    renderPanel();
    fireEvent.contextMenu(screen.getByText('app.ts'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy path' }));
    await waitFor(() =>
      expect(screen.getByText("Couldn't copy the path.")).toBeTruthy(),
    );
  });

  test('directories do not offer chat/clipboard actions', () => {
    renderPanel();
    fireEvent.contextMenu(screen.getByText('src'));
    expect(screen.queryByRole('menuitem', { name: 'Add to chat' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Copy path' })).toBeNull();
  });

  test('Send to terminal types the path into the active terminal', () => {
    const writer = vi.fn(() => true);
    activeTerminalWriter.setActive('t1', writer);
    try {
      renderPanel();
      fireEvent.contextMenu(screen.getByText('app.ts'));
      fireEvent.click(
        screen.getByRole('menuitem', { name: 'Send to terminal' }),
      );
      expect(writer).toHaveBeenCalledWith('src/app.ts ');
    } finally {
      activeTerminalWriter.clearActive('t1');
    }
  });

  test('Send to terminal surfaces an error when no terminal is active', () => {
    activeTerminalWriter.clearActive('t1');
    renderPanel();
    fireEvent.contextMenu(screen.getByText('app.ts'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Send to terminal' }));
    expect(screen.getByText(/^Open a terminal first/)).toBeTruthy();
  });
});

describe('FileTreePanel in a host that draws its head (#3046 round)', () => {
  test('renders no title row of its own and puts its one control into the head', async () => {
    const trailing = document.createElement('div');
    document.body.append(trailing);
    try {
      const { container } = render(
        <PaneHeadSlotsContext.Provider value={{ leading: null, trailing }}>
          <FileTreePanel
            projectSlug="demo"
            workingDir="/workspace"
            onFileSelect={vi.fn()}
          />
        </PaneHeadSlotsContext.Provider>,
      );
      expect(container.querySelector('.file-tree-panel__header')).toBeNull();
      expect(container.textContent).not.toContain('Files');
      expect(
        within(trailing).getByRole('button', { name: 'New file or folder' }),
      ).toBeTruthy();
    } finally {
      trailing.remove();
    }
  });

  test('in a panel its tab names it: New file stands beside the filter, also in an empty folder', () => {
    filesState.data = [];
    const { container } = render(
      <RegionChromeSlotsContext.Provider
        value={{
          leading: null,
          trailing: null,
          panel: true,
        }}
      >
        <FileTreePanel
          projectSlug="demo"
          workingDir="/workspace"
          onFileSelect={vi.fn()}
        />
      </RegionChromeSlotsContext.Provider>,
    );
    expect(container.querySelector('.file-tree-panel__header')).toBeNull();
    const row = screen.getByRole('searchbox', { name: 'Filter files' })
      .parentElement as HTMLElement;
    expect(
      within(row).getByRole('button', { name: 'New file or folder' }),
    ).toBeTruthy();
  });

  test('a row’s name carries the full name as its title, for the ellipsis', () => {
    filesState.data = [
      {
        name: 'src',
        path: 'src',
        type: 'directory',
        children: [
          {
            name: 'a-very-long-component-file-name-that-will-not-fit.tsx',
            path: 'src/a-very-long-component-file-name-that-will-not-fit.tsx',
            type: 'file',
          },
        ],
      },
    ];
    render(
      <FileTreePanel
        projectSlug="demo"
        workingDir="/workspace"
        onFileSelect={vi.fn()}
      />,
    );
    expect(
      screen.getByTitle(
        'a-very-long-component-file-name-that-will-not-fit.tsx',
      ),
    ).toBeTruthy();
    expect(screen.getByTitle('src')).toBeTruthy();
  });

  test('the filter field is named, not placeholder-only', () => {
    render(
      <FileTreePanel
        projectSlug="demo"
        workingDir="/workspace"
        onFileSelect={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('searchbox', { name: 'Filter files' }),
    ).toBeTruthy();
  });

  test('on its own it keeps its title row', () => {
    const { container } = render(
      <FileTreePanel
        projectSlug="demo"
        workingDir="/workspace"
        onFileSelect={vi.fn()}
      />,
    );
    expect(container.querySelector('.file-tree-panel__header')).not.toBeNull();
    expect(
      within(container as HTMLElement).getByRole('button', {
        name: 'New file or folder',
      }),
    ).toBeTruthy();
  });
});

test('profiles mounted file selection across a wide open tree', () => {
  let rowReads = 0;
  const touchedRows = new Set<number>();
  filesState.data = Array.from({ length: 1000 }, (_, index) => ({
    get name() {
      rowReads++;
      touchedRows.add(index);
      return `file-${index}.ts`;
    },
    path: `file-${index}.ts`,
    type: 'file',
  }));
  const onSelect = vi.fn();
  const durations: number[] = [];
  const view = (selectedPath: string | null) => (
    <Profiler
      id="files"
      onRender={(_id, phase, duration) => {
        if (phase === 'update') durations.push(duration);
      }}
    >
      <FileTreePanel
        projectSlug="project"
        workingDir="/repo"
        selectedPath={selectedPath}
        onFileSelect={onSelect}
      />
    </Profiler>
  );
  const mounted = render(view(null));
  rowReads = 0;
  touchedRows.clear();
  for (let index = 0; index < 20; index++)
    mounted.rerender(view(`file-${index}.ts`));
  expect(screen.getByText('file-19.ts').closest('button')?.className).toContain(
    'selected',
  );
  process.stdout.write(
    `FILE_PROFILE ${JSON.stringify({ rowReads, commits: durations.length, reactCpuMs: durations.reduce((a, b) => a + b, 0) })}\n`,
  );
  expect(touchedRows.size).toBeLessThanOrEqual(20);
  mounted.unmount();
});
