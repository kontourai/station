/** @vitest-environment jsdom */

/**
 * #2047 D5: a coding pane is the PROJECT's when it binds no layout, and a
 * layout's when it does — through the real identity resolver
 * (`useWorkspacePaneBoundIdentity` over the SDK's project and layout
 * queries, mocked at the data), so reverting `codingPaneNeedsLayout` to
 * `true` shows as the resolver's "not linked to a layout" state, not as a
 * changed spy argument. The three coding surfaces are stubbed at their
 * component boundary and print the working directory they were handed.
 */

import {
  createWorkspaceCodingDiffPaneInstance,
  createWorkspaceCodingFileBrowserPaneInstance,
  createWorkspaceCodingTerminalPaneInstance,
  WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
  WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
  WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
} from '@kontourai/station-contracts/workspace-coding-panels';
import {
  parseWorkspacePaneInstance,
  type WorkspacePaneDescriptor,
  type WorkspacePaneInstance,
} from '@kontourai/station-contracts/workspace-pane';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  setLayout: vi.fn(),
  transientFor: vi.fn(),
  opener: vi.fn(),
  preview: vi.fn().mockResolvedValue({ ok: true }),
  open: vi.fn().mockReturnValue({ ok: true }),
  hasHost: false,
  activeChat: null as string | null,
  isDockOpen: true,
  sessions: [] as unknown[] | undefined,
  sessionsError: null as Error | null,
  readSessions: vi.fn(),
  lookup: undefined as { source?: string; projectSlug?: string } | undefined,
  readLookup: vi.fn(),
  shells: [] as { kind: string; status: string }[],
  status: { data: undefined, dataUpdatedAt: 0 } as {
    data: unknown;
    dataUpdatedAt: number;
  },
  projectWorkingDirectory: '/srv/alpha' as string | undefined,
  layoutWorkingDirectory: '/srv/alpha/layout' as string | undefined,
}));

const PROJECT = {
  id: 'alpha-id',
  slug: 'alpha',
  name: 'Alpha',
  hasWorkingDirectory: true,
  layoutCount: 1,
  hasKnowledge: false,
};
const LAYOUT = { id: 'layout-1', slug: 'coding', projectSlug: 'alpha' };

vi.mock('../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useApiBase: () => ({ apiBase: 'http://station.test', connectionId: null }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'ui-scope-test-authority',
    isCurrent: () => true,
  }),
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useProjectsQuery: () => ({
    data: [{ ...PROJECT, workingDirectory: mocks.projectWorkingDirectory }],
    isLoading: false,
    isError: false,
  }),
  useProjectLayoutsQuery: () => ({
    data: [LAYOUT],
    isLoading: false,
    isError: false,
  }),
  useProjectLayoutQuery: (_slug: string, layoutSlug: string) => ({
    data: layoutSlug
      ? {
          ...LAYOUT,
          config:
            mocks.layoutWorkingDirectory === undefined
              ? {}
              : { workingDirectory: mocks.layoutWorkingDirectory },
        }
      : undefined,
    error: undefined,
    refetch: vi.fn(),
  }),
  useFlowDefinitionsQuery: () => ({ data: undefined }),
  // A copy that is gone looks for its folder again.
  useGitStatusQuery: () => mocks.status,
  // Changes asks whether its folder is still there.
  useReposQuery: () => ({ data: undefined }),
  useOrchestrationSessionsQuery: ({
    select,
    enabled = true,
  }: {
    select: (sessions: unknown[]) => unknown;
    enabled?: boolean;
  }) => ({
    data: enabled && mocks.sessions ? select(mocks.sessions) : undefined,
    isPending: !enabled || (!mocks.sessions && !mocks.sessionsError),
    error: mocks.sessionsError,
    refetch: mocks.readSessions,
  }),
}));
vi.mock('../../contexts/ProjectsContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useProject: () => ({ project: PROJECT, isLoading: false }),
}));
vi.mock('../../contexts/NavigationContext', () => ({
  useNavigation: (select: (state: object) => unknown = (state) => state) =>
    select({
      activeChat: mocks.activeChat,
      isDockOpen: mocks.isDockOpen,
      openFilePreviewIntent: null,
      setLayout: mocks.setLayout,
    }),
  // Changes offers to choose another folder in the Project's settings.
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));
vi.mock('../../components/chat-dock/useSideChatRelation', () => ({
  useConversationPointRead: ({ enabled }: { enabled: boolean }) => ({
    data: enabled ? mocks.lookup : undefined,
    refetch: mocks.readLookup,
  }),
}));
vi.mock('../../hooks/useDerivedSessions', () => ({
  useDerivedSessions: () => [],
}));
vi.mock('../WorkspacePaneHostOpenContext', () => ({
  useWorkspacePaneHostOpenAction: () =>
    mocks.hasHost ? { open: mocks.open } : null,
}));
vi.mock('../../contexts/PaneRelationsContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usePaneRelations: () => ({ transientFor: mocks.transientFor }),
}));
vi.mock('../../contexts/openRelatedFilePreview', () => ({
  useOpenRelatedFilePreview: (opener: unknown) => {
    mocks.opener(opener);
    return mocks.preview;
  },
}));
vi.mock('../../components/coding-layout/terminalSessionStore', () => ({
  useTerminalSessionStore: () => ({ list: async () => mocks.shells }),
}));
vi.mock('../../components/coding-layout/CodingTerminalPane', () => ({
  CodingTerminalPane: ({
    workingDir,
    bindingKey,
    place,
    stripAction,
  }: {
    workingDir: string;
    bindingKey?: string;
    place?: ReactNode;
    stripAction?: ReactNode;
  }) => (
    <>
      {place}
      {stripAction}
      <p
        data-testid="terminal"
        data-working-dir={workingDir}
        data-binding={bindingKey ?? 'project'}
      />
    </>
  ),
}));
vi.mock('../../components/coding-layout/FileTreePanel', () => ({
  FileTreePanel: ({
    workingDir,
    projectSlug,
    selectedPath,
    onFileSelect,
    onFolderMissing,
    thread,
  }: {
    onFolderMissing?: () => void;
    thread?: string;
    workingDir: string;
    projectSlug: string;
    selectedPath: string | null;
    onFileSelect: (intent: {
      version: '1.0';
      projectSlug: string;
      path: string;
    }) => void;
  }) => (
    <button
      type="button"
      data-testid="files"
      data-selected-path={selectedPath}
      data-working-dir={workingDir}
      data-thread={thread}
      onBlur={onFolderMissing}
      onClick={() =>
        onFileSelect({ version: '1.0', projectSlug, path: 'src/a.ts' })
      }
    >
      src/a.ts
    </button>
  ),
}));
vi.mock('../../components/coding-layout/BranchToolbar', () => ({
  BranchToolbar: ({ workingDir }: { workingDir: string }) => (
    <p data-testid="diff" data-working-dir={workingDir} />
  ),
}));
vi.mock('../../components/coding-layout/DiffPanel', () => ({
  DiffPanel: () => null,
}));
vi.mock('../../components/coding-layout/PullRequestsPanel', () => ({
  PullRequestsPanel: () => null,
  CurrentBranchPullRequestLine: (props: {
    activeRepoRoot: string;
    thread?: string;
  }) => (
    <p
      data-testid="pulls"
      data-folder={props.activeRepoRoot}
      data-thread={props.thread}
    />
  ),
}));

import { activeChatsStore } from '../../contexts/active-chats-store';
import { getBuiltinWorkspacePaneRenderer } from '../builtinWorkspacePaneRegistry';
import { PanesBesideChatContext } from '../panesBesideChatContext';

afterEach(() => {
  mocks.setLayout.mockReset();
  mocks.hasHost = false;
  mocks.activeChat = null;
  for (const id of Object.keys(activeChatsStore.getSnapshot()))
    activeChatsStore.removeChat(id);
  mocks.isDockOpen = true;
  mocks.sessions = [];
  mocks.sessionsError = null;
  mocks.readSessions.mockClear();
  mocks.lookup = undefined;
  mocks.readLookup.mockClear();
  mocks.shells = [];
  mocks.status = { data: undefined, dataUpdatedAt: 0 };
  mocks.transientFor.mockReset();
  mocks.preview.mockClear();
  mocks.open.mockClear();
  mocks.projectWorkingDirectory = '/srv/alpha';
  mocks.layoutWorkingDirectory = '/srv/alpha/layout';
});

function withLayout(instance: WorkspacePaneInstance): WorkspacePaneInstance {
  const bound = parseWorkspacePaneInstance({
    ...instance,
    boundContext: { ...instance.boundContext, layoutId: LAYOUT.id },
  });
  if (!bound) throw new Error('fixture must parse');
  return bound;
}

function mount(
  descriptor: WorkspacePaneDescriptor,
  instance: WorkspacePaneInstance,
) {
  const Pane = getBuiltinWorkspacePaneRenderer(descriptor, instance);
  if (!Pane) throw new Error(`${descriptor.name} has no renderer`);
  return render(<Pane descriptor={descriptor} instance={instance} />);
}

const PANES: readonly [
  string,
  WorkspacePaneDescriptor,
  (projectId: string) => WorkspacePaneInstance | null,
  string,
][] = [
  [
    'Terminal',
    WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
    createWorkspaceCodingTerminalPaneInstance,
    'terminal',
  ],
  [
    'Diff',
    WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
    createWorkspaceCodingDiffPaneInstance,
    'diff',
  ],
  [
    'Files',
    WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
    createWorkspaceCodingFileBrowserPaneInstance,
    'files',
  ],
];

/**
 * Reverting `codingPaneNeedsLayout` to `true` fails the first assertion of
 * each case: the resolver reports `missing-layout-binding` for the
 * layout-less instance and the pane renders "This pane isn’t linked to a
 * layout" instead of its surface. Reverting `codingWorkingDirectory`'s
 * project fallback fails the `data-working-dir` assertion ("Workspace
 * directory needed" renders instead).
 */
test.each(PANES)(
  '%s without a layout binding resolves as the project’s and works in the project’s directory',
  (_name, descriptor, create, testId) => {
    const instance = create('alpha-id');
    if (!instance) throw new Error('fixture must parse');
    expect(instance.boundContext?.layoutId).toBeUndefined();
    mount(descriptor, instance);
    expect(screen.queryByText('This pane isn’t linked to a layout')).toBeNull();
    expect(screen.getByTestId(testId).dataset.workingDir).toBe('/srv/alpha');
  },
);

/**
 * The layout-bound case is unchanged: the layout still has to resolve, and
 * its own `workingDirectory` wins over the project's. A layout that names
 * none falls back to the project's rather than to "directory needed".
 */
test.each(PANES)(
  '%s with a layout binding works in the layout’s directory, else the project’s',
  (_name, descriptor, create, testId) => {
    const instance = create('alpha-id');
    if (!instance) throw new Error('fixture must parse');
    const bound = withLayout(instance);
    const { unmount } = mount(descriptor, bound);
    expect(screen.getByTestId(testId).dataset.workingDir).toBe(
      '/srv/alpha/layout',
    );
    unmount();

    mocks.layoutWorkingDirectory = undefined;
    mount(descriptor, bound);
    expect(screen.getByTestId(testId).dataset.workingDir).toBe('/srv/alpha');
  },
);

test('a project with no working directory still asks for one', () => {
  mocks.projectWorkingDirectory = undefined;
  const instance = createWorkspaceCodingTerminalPaneInstance('alpha-id');
  if (!instance) throw new Error('fixture must parse');
  mount(WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR, instance);
  expect(screen.getByText('Workspace directory needed')).toBeTruthy();
  expect(screen.queryByTestId('terminal')).toBeNull();
});

test.each([false, true])(
  'Files without a host opens one related preview and keeps the route (layout bound: %s)',
  (bound) => {
    const instance = createWorkspaceCodingFileBrowserPaneInstance('alpha-id');
    if (!instance) throw new Error('fixture must parse');
    mount(
      WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
      bound ? withLayout(instance) : instance,
    );
    fireEvent.click(screen.getByTestId('files'));
    expect(mocks.opener).toHaveBeenLastCalledWith(
      expect.objectContaining({
        source: bound
          ? {
              kind: 'route',
              pathname:
                '/projects/alpha/layouts/coding/panes/pane%3Abuiltin%3Acoding%3Afile-browser/workspace-coding-file-browser',
              search: '',
            }
          : { kind: 'files', projectId: PROJECT.id, projectSlug: PROJECT.slug },
      }),
    );
    expect(mocks.preview).toHaveBeenCalledTimes(1);
    expect(mocks.preview).toHaveBeenCalledWith({
      projectId: 'alpha-id',
      projectSlug: 'alpha',
      path: 'src/a.ts',
    });
    expect(mocks.setLayout).not.toHaveBeenCalled();
  },
);

test('a layout host keeps the selection and opens the preview itself', () => {
  mocks.hasHost = true;
  const instance = createWorkspaceCodingFileBrowserPaneInstance('alpha-id');
  if (!instance) throw new Error('fixture must parse');
  mount(WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR, withLayout(instance));
  fireEvent.click(screen.getByTestId('files'));
  expect(mocks.open).toHaveBeenCalledTimes(1);
  expect(mocks.preview).not.toHaveBeenCalled();
  // Named as the pane's own row write: the Chat position leaves it to the
  // pane, which opens its own preview (#3040 round 4).
  expect(mocks.setLayout).toHaveBeenCalledWith('alpha', 'coding', {
    openFilePreviewIntent: {
      version: '1.0',
      projectSlug: 'alpha',
      path: 'src/a.ts',
    },
    from: 'pane',
  });
});

test('Up to Files restores only the same Project tree’s related selection without reopening it', () => {
  const instance = createWorkspaceCodingFileBrowserPaneInstance('alpha-id');
  if (!instance) throw new Error('fixture must parse');
  const descriptor = WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR;
  const target = {
    kind: 'file',
    projectId: PROJECT.id,
    projectSlug: PROJECT.slug,
    thread: null,
    path: 'src/b.ts',
  };
  mocks.transientFor.mockReturnValue({ target });
  const { unmount } = mount(descriptor, instance);
  const tree = screen.getByTestId('files');
  expect(tree.dataset.selectedPath).toBe('src/b.ts');
  expect(mocks.preview).not.toHaveBeenCalled();
  fireEvent.click(tree);
  expect(tree.dataset.selectedPath).toBe('src/a.ts');
  unmount();

  for (const other of [
    { thread: 'other' },
    { projectId: 'other' },
    { projectSlug: 'other' },
  ]) {
    mocks.transientFor.mockReturnValue({ target: { ...target, ...other } });
    const mounted = mount(descriptor, instance);
    expect(screen.getByTestId('files').dataset.selectedPath).toBeUndefined();
    mounted.unmount();
  }
  mocks.transientFor.mockReturnValue({ target });
  mount(descriptor, withLayout(instance));
  expect(screen.getByTestId('files').dataset.selectedPath).toBeUndefined();
});

describe('beside a chat', () => {
  const COPY = '/srv/copies/chat-1';
  const chat = (
    id: string,
    cwd: string | undefined,
    projectSlug = 'alpha',
  ) => ({
    threadId: `${id}:session`,
    conversationId: id,
    projectSlug,
    cwd,
    createdAt: '2026-12-24T09:00:00.000Z',
    displayTitle: id === 'c1' ? 'Fix page two' : 'Round the tides',
  });
  const TOOLS = [
    [
      'diff',
      WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
      createWorkspaceCodingDiffPaneInstance,
    ],
    [
      'files',
      WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
      createWorkspaceCodingFileBrowserPaneInstance,
    ],
    [
      'terminal',
      WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
      createWorkspaceCodingTerminalPaneInstance,
    ],
  ] as const;
  const draw = (
    [, descriptor, create]: (typeof TOOLS)[number],
    { beside = true, layout = false } = {},
  ) => {
    const plain = create('alpha-id');
    if (!plain) throw new Error('fixture must parse');
    const instance = layout ? withLayout(plain) : plain;
    const Pane = getBuiltinWorkspacePaneRenderer(descriptor, instance)!;
    return (
      <QueryClientProvider client={new QueryClient()}>
        <PanesBesideChatContext.Provider value={beside}>
          <Pane descriptor={descriptor} instance={instance} />
        </PanesBesideChatContext.Provider>
      </QueryClientProvider>
    );
  };
  /** Where a tool acts: a terminal by whose shells it shows. */
  const acts = (tool: string) => {
    const shown = screen.queryByTestId(tool);
    return tool === 'terminal'
      ? shown?.dataset.binding
      : shown?.dataset.workingDir;
  };
  const inCopy = (tool: string) =>
    tool === 'terminal' ? 'conversation:c1' : COPY;
  const inProject = (tool: string) =>
    tool === 'terminal' ? 'project' : '/srv/alpha';

  test.each(TOOLS)(
    '%s works in the chat’s separate copy, folded dock or not, and says so',
    (...tool) => {
      mocks.sessions = [chat('c1', COPY)];
      mocks.activeChat = 'c1';
      const view = render(draw(tool));
      expect(acts(tool[0])).toBe(inCopy(tool[0]));
      expect(screen.getByText('In this chat’s separate copy')).toBeTruthy();
      expect(screen.getByText('Fix page two')).toBeTruthy();
      // Folding the dock must not change where Commit goes.
      mocks.isDockOpen = false;
      view.rerender(draw(tool));
      expect(acts(tool[0])).toBe(inCopy(tool[0]));
    },
  );

  test.each(TOOLS)(
    '%s follows the open chat, and goes to the Project once none is open',
    (...tool) => {
      mocks.sessions = [chat('c1', COPY), chat('c2', '/srv/alpha')];
      mocks.activeChat = 'c1';
      const view = render(draw(tool));
      expect(acts(tool[0])).toBe(inCopy(tool[0]));
      mocks.activeChat = 'c2';
      view.rerender(draw(tool));
      expect(acts(tool[0])).toBe(inProject(tool[0]));
      expect(
        screen.queryByText(/separate copy|In the Project folder/),
      ).toBeNull();
      mocks.activeChat = 'c1';
      view.rerender(draw(tool));
      mocks.activeChat = null;
      view.rerender(draw(tool));
      expect(acts(tool[0])).toBe(inProject(tool[0]));
    },
  );

  test.each(TOOLS)(
    '%s on the Project’s own page stays with the Project, and names it while the open chat has a copy',
    (...tool) => {
      mocks.sessions = [chat('c1', COPY)];
      mocks.activeChat = 'c1';
      render(draw(tool, { beside: false }));
      expect(acts(tool[0])).toBe(inProject(tool[0]));
      expect(screen.getByText('In the Project folder')).toBeTruthy();
    },
  );

  test.each(TOOLS)('%s in Coding follows the chat there', (...tool) => {
    mocks.sessions = [chat('c1', COPY)];
    mocks.activeChat = 'c1';
    render(draw(tool, { layout: true }));
    expect(acts(tool[0])).toBe(inCopy(tool[0]));
  });

  test.each(TOOLS)(
    '%s shows nothing before it knows the folder, and never another Project’s',
    (...tool) => {
      mocks.sessions = undefined;
      mocks.activeChat = 'c1';
      const view = render(draw(tool));
      expect(screen.queryByTestId(tool[0])).toBeNull();
      mocks.sessions = [chat('c1', '/srv/beta-copies/x', 'beta')];
      view.rerender(draw(tool));
      expect(acts(tool[0])).toBe(inProject(tool[0]));
    },
  );

  test('after a new Session took over, before it says where it works, the chat’s folder stands', () => {
    mocks.sessions = [
      {
        ...chat('c1', undefined),
        threadId: 'c1:second',
        createdAt: '2026-12-24T10:00:00.000Z',
      },
      chat('c1', COPY),
    ];
    mocks.activeChat = 'c1';
    render(draw(TOOLS[0]));
    expect(acts('diff')).toBe(COPY);
  });

  const unknown = () =>
    screen.queryByText('Couldn’t tell which folder this chat uses');

  test.each(TOOLS)(
    '%s never takes the Project’s folder while the chats cannot be read, and asks again by itself',
    (...tool) => {
      vi.useFakeTimers();
      try {
        const failed = new Error('The Station did not answer.');
        mocks.sessions = undefined;
        mocks.sessionsError = failed;
        mocks.activeChat = 'c1';
        const view = render(draw(tool));
        expect(unknown()).toBeTruthy();
        expect(screen.queryByTestId(tool[0])).toBeNull();
        act(() => vi.advanceTimersByTime(5_000));
        expect(mocks.readSessions).toHaveBeenCalledTimes(1);
        // While it asks there is no error; the message must not come and go.
        mocks.sessionsError = null;
        view.rerender(draw(tool));
        expect(unknown()).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Try now' }));
        expect(mocks.readSessions).toHaveBeenCalledTimes(2);
        mocks.sessions = [chat('c1', COPY)];
        view.rerender(draw(tool));
        expect(unknown()).toBeNull();
        expect(acts(tool[0])).toBe(inCopy(tool[0]));
        // A later read that fails takes nothing away: the folder is known.
        mocks.sessionsError = failed;
        view.rerender(draw(tool));
        expect(acts(tool[0])).toBe(inCopy(tool[0]));
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test.each(TOOLS)(
    '%s waits for a chat that has only just started, and never takes the Project’s folder for it',
    (...tool) => {
      vi.useFakeTimers();
      try {
        mocks.sessions = [chat('older', '/srv/alpha')];
        mocks.activeChat = 'c1';
        const view = render(draw(tool));
        act(() => vi.advanceTimersByTime(4_900));
        expect(screen.queryByTestId(tool[0])).toBeNull();
        expect(unknown()).toBeNull();
        // Too long for a chat that is only late: it says so, and keeps asking.
        act(() => vi.advanceTimersByTime(200));
        expect(unknown()).toBeTruthy();
        expect(screen.queryByTestId(tool[0])).toBeNull();
        act(() => vi.advanceTimersByTime(5_000));
        expect(mocks.readSessions).toHaveBeenCalledOnce();
        expect(mocks.readLookup).toHaveBeenCalledOnce();
        // Station knows it by now, but not yet where it works.
        mocks.lookup = { source: 'runtime', projectSlug: 'alpha' };
        view.rerender(draw(tool));
        expect(unknown()).toBeTruthy();
        mocks.sessions = [chat('older', '/srv/alpha'), chat('c1', COPY)];
        view.rerender(draw(tool));
        expect(acts(tool[0])).toBe(inCopy(tool[0]));
        expect(screen.getByText('In this chat’s separate copy')).toBeTruthy();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test.each(
    TOOLS.flatMap((tool) =>
      ['alpha', undefined].map((projectSlug) => ({
        name: tool[0],
        tool,
        projectSlug,
      })),
    ),
  )(
    '$name beside an old conversation kept as a file works in the Project’s folder at once, and says so (its Project: $projectSlug)',
    ({ tool, projectSlug }) => {
      mocks.sessions = [chat('older', '/srv/alpha')];
      mocks.activeChat = 'kept-as-a-file';
      const view = render(draw(tool));
      expect(screen.queryByTestId(tool[0])).toBeNull();
      mocks.lookup = { source: 'store', ...(projectSlug && { projectSlug }) };
      view.rerender(draw(tool));
      expect(acts(tool[0])).toBe(inProject(tool[0]));
      expect(screen.getByText('In the Project folder')).toBeTruthy();
      expect(unknown()).toBeNull();
    },
  );

  /** A chat as the page itself keeps it. */
  const onPage = (
    id: string,
    update: Parameters<typeof activeChatsStore.updateChat>[1] = {},
  ) => {
    activeChatsStore.initChat(id, {
      agentSlug: 'scout',
      agentName: 'Scout',
      title: 'New chat',
      projectSlug: 'alpha',
    });
    activeChatsStore.updateChat(id, update);
  };
  const waiting = () => act(() => vi.advanceTimersByTime(10_000));

  test.each(TOOLS)(
    '%s beside a chat before its first message works in the Project’s folder, then waits for the chat’s',
    (...tool) => {
      vi.useFakeTimers();
      try {
        onPage('scout:1');
        mocks.activeChat = 'scout:1';
        const view = render(draw(tool));
        expect(acts(tool[0])).toBe(inProject(tool[0]));
        // A copy can be chosen for it already, so the folder is named.
        expect(screen.getByText('In the Project folder')).toBeTruthy();
        // No list will ever have it, however long the person thinks.
        waiting();
        expect(unknown()).toBeNull();
        expect(acts(tool[0])).toBe(inProject(tool[0]));
        // From the first message on it can be in a copy of its own.
        act(() =>
          activeChatsStore.updateChat('scout:1', {
            messages: [{ role: 'user', content: 'Fix page two' }],
          } as never),
        );
        expect(screen.queryByTestId(tool[0])).toBeNull();
        act(() =>
          activeChatsStore.updateChat('scout:1', { conversationId: 'c1' }),
        );
        mocks.activeChat = 'c1';
        mocks.sessions = [chat('c1', COPY)];
        view.rerender(draw(tool));
        expect(acts(tool[0])).toBe(inCopy(tool[0]));
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test('a terminal opened before the first message runs on, one press away from the chat’s own', async () => {
    const terminal = TOOLS[2];
    onPage('scout:1');
    mocks.activeChat = 'scout:1';
    mocks.shells = [{ kind: 'shell', status: 'running' }];
    const view = render(draw(terminal));
    expect(acts('terminal')).toBe('project');
    act(() => activeChatsStore.updateChat('scout:1', { conversationId: 'c1' }));
    mocks.activeChat = 'c1';
    mocks.sessions = [chat('c1', COPY)];
    view.rerender(draw(terminal));
    // New shells are the chat's; the one that runs is still there, by name.
    expect(acts('terminal')).toBe('conversation:c1');
    expect(screen.getByText('In this chat’s separate copy')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Project (1)' }));
    expect(acts('terminal')).toBe('project');
    expect(screen.getByText('In the Project folder')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'This chat' }));
    expect(acts('terminal')).toBe('conversation:c1');
  });

  test.each(TOOLS)(
    '%s beside a chat on another computer says where it is, and asks nobody',
    (...tool) => {
      vi.useFakeTimers();
      try {
        // Also when a chat here has the same id.
        mocks.sessions = [chat('c1', COPY)];
        onPage('peer:1', { conversationId: 'c1', peerChat: {} } as never);
        mocks.activeChat = 'c1';
        render(draw(tool));
        waiting();
        expect(
          screen.getByText('This chat runs on another computer'),
        ).toBeTruthy();
        expect(screen.queryByTestId(tool[0])).toBeNull();
        expect(unknown()).toBeNull();
        expect(mocks.readSessions).not.toHaveBeenCalled();
        expect(mocks.readLookup).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test('pull requests are asked for the copy, by the chat that may read it', () => {
    mocks.sessions = [chat('c1', COPY)];
    mocks.activeChat = 'c1';
    const view = render(draw(TOOLS[0]));
    const { dataset } = screen.getByTestId('pulls');
    expect([dataset.folder, dataset.thread]).toEqual([COPY, 'c1:session']);
    mocks.activeChat = null;
    view.rerender(draw(TOOLS[0]));
    expect(screen.getByTestId('pulls').dataset.thread).toBeUndefined();
  });

  test('a file opened from a copy is that copy’s; a copy that is gone says so, and nothing takes its place', () => {
    mocks.sessions = [chat('c1', COPY)];
    mocks.activeChat = 'c1';
    render(draw(TOOLS[1]));
    const files = screen.getByTestId('files');
    fireEvent.click(files);
    expect(mocks.preview).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'src/a.ts', thread: 'c1:session' }),
    );
    fireEvent.blur(files);
    expect(screen.getByText('This chat’s separate copy is gone')).toBeTruthy();
    expect(screen.queryByTestId('files')).toBeNull();
  });

  test('a copy whose folder comes back is shown again by itself, and only once Station has seen it', () => {
    mocks.sessions = [chat('c1', COPY)];
    mocks.activeChat = 'c1';
    // What was read before the folder went is still remembered.
    const there = { isRepo: true, branch: 'chat', changes: [] };
    mocks.status = { data: there, dataUpdatedAt: Date.now() - 60_000 };
    const view = render(draw(TOOLS[1]));
    fireEvent.blur(screen.getByTestId('files'));
    const gone = () => screen.queryByText('This chat’s separate copy is gone');
    expect(gone()).toBeTruthy();
    const later = Date.now() + 5_000;
    for (const data of [null, { isRepo: false, folderMissing: true }]) {
      mocks.status = { data, dataUpdatedAt: later };
      view.rerender(draw(TOOLS[1]));
      expect(gone()).toBeTruthy();
    }
    mocks.status = { data: there, dataUpdatedAt: later };
    view.rerender(draw(TOOLS[1]));
    expect(gone()).toBeNull();
    expect(acts('files')).toBe(COPY);
  });
});
