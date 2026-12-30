/** @vitest-environment jsdom */
import { toWorkspacePaneInstanceId } from '@kontourai/station-contracts/workspace-pane';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { WorkspacePaneHostRuntime } from '../workspace-panes/workspacePaneHostRuntime';

const mocks = vi.hoisted(() => ({
  discovery: {
    data: {
      kind: 'existing',
      capabilities: { documentRead: true, documentWrite: true },
    },
    isLoading: false,
    isError: false,
    dataUpdatedAt: 0,
    errorUpdatedAt: 0,
    refetch: vi.fn(),
  },
  ProtocolError: class extends Error {
    constructor(readonly status?: number) {
      super('refused');
    }
  },
  document: {
    data: { kind: 'snapshot', revision: 'revision-1', text: 'shared base' },
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: vi.fn(),
  },
  plan: vi.fn(),
  batch: vi.fn(),
  adoptCommitted: vi.fn(),
  refetchAuthoritative: vi.fn(),
  queryClient: {
    setQueryData: vi.fn(),
    fetchQuery: vi.fn(),
    getQueryData: vi.fn(),
  },
  command: vi.fn(),
  stream: 'live' as 'live' | 'terminal',
  liveGeneration: undefined as string | undefined,
  documentListener: undefined as
    | ((document: {
        kind: 'snapshot' | 'delta';
        revision: string;
        text: string;
      }) => void)
    | undefined,
}));

vi.mock('@kontourai/station-sdk/project-task-rooms', () => ({
  ProjectTaskRoomProtocolError: mocks.ProtocolError,
  adoptCommittedProjectTaskRoomDocument: mocks.adoptCommitted,
  projectTaskRoomQueries: {
    document: (taskId: string) => ({
      queryKey: ['task-room-document', taskId],
    }),
  },
  refetchAuthoritativeProjectTaskRoomDocument: mocks.refetchAuthoritative,
  useProjectTaskRoomDiscoveryQuery: () => mocks.discovery,
  useProjectTaskRoomDocumentQuery: () => mocks.document,
  usePlanProjectTaskRoomEditMutation: () => ({
    isPending: false,
    mutateAsync: mocks.plan,
  }),
  useSubmitProjectTaskRoomBatchMutation: () => ({
    isPending: false,
    mutateAsync: mocks.batch,
  }),
}));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => mocks.queryClient,
}));
vi.mock('../workspace-panes/ProjectTaskRoomContext', () => ({
  useProjectTaskRoomContext: () => ({
    taskId: 'task-1',
    discovery: mocks.discovery,
    stream: mocks.stream,
    live: { panes: [], cursors: [], generation: mocks.liveGeneration },
    command: mocks.command,
    commandPending: false,
    subscribeDocument: (
      listener: NonNullable<typeof mocks.documentListener>,
    ) => {
      mocks.documentListener = listener;
      return () => {
        if (mocks.documentListener === listener)
          mocks.documentListener = undefined;
      };
    },
  }),
}));

import { LazyTaskMarkdown } from '../components/LazyTaskMarkdown';
import { navigationStore } from '../contexts/navigation-store';
import { raiseAccessDoubt, settleAccessDoubt } from '../lib/accessDoubt';
import {
  type InteractiveWorkspacePerformanceProductMark,
  subscribeInteractiveWorkspacePerformanceMarks,
} from '../performance/interactive-workspace-performance-hooks';
import { TaskRoomEditorPane } from '../workspace-panes/TaskRoomEditorPane';

function planned() {
  return {
    kind: 'planned',
    intentId: 'server-intent-1',
    digest: 'a'.repeat(64),
    optimistic: {},
    selection: { anchor: 5, focus: 5 },
    operationCount: 1,
  };
}

/** The editor's own line; its notice has a status region of its own. */
const statusLine = () =>
  document.querySelector<HTMLElement>('[id^="task-room-editor-status-"]')!;
function editor() {
  return screen.getByRole('textbox', { name: 'Plan' });
}

/** Said only once Station's own quiet tries did not help. */
function overdueNotice() {
  return screen.findByText(/isn’t saved yet/, {}, { timeout: 10_000 });
}

function changeDraft(value = 'local draft') {
  fireEvent.change(editor(), { target: { value } });
}

beforeEach(() => {
  settleAccessDoubt('');
  mocks.discovery.data = {
    kind: 'existing',
    capabilities: { documentRead: true, documentWrite: true },
  };
  mocks.discovery.isLoading = false;
  mocks.discovery.dataUpdatedAt = 0;
  mocks.discovery.refetch.mockReset();
  mocks.document.data = {
    kind: 'snapshot',
    revision: 'revision-1',
    text: 'shared base',
  };
  mocks.document.isLoading = false;
  mocks.document.isFetching = false;
  mocks.document.isError = false;
  mocks.queryClient.getQueryData
    .mockReset()
    .mockImplementation(() => mocks.document.data);
  mocks.document.refetch.mockReset();
  mocks.document.refetch.mockResolvedValue({ data: undefined });
  mocks.plan.mockReset();
  mocks.batch.mockReset();
  mocks.adoptCommitted.mockReset();
  mocks.adoptCommitted.mockReturnValue({
    kind: 'snapshot',
    revision: 'revision-2',
    text: 'server settled',
  });
  mocks.refetchAuthoritative.mockReset();
  mocks.refetchAuthoritative.mockResolvedValue({
    kind: 'snapshot',
    revision: 'revision-2',
    text: 'server settled',
  });
  mocks.command.mockReset();
  mocks.command.mockResolvedValue({ kind: 'available' });
  mocks.stream = 'live';
  mocks.liveGeneration = undefined;
  mocks.documentListener = undefined;
});

describe('TaskRoomEditorPane', () => {
  test('the Brief display renders Markdown and explicitly enters the same live editor', async () => {
    await import('../components/chat/MarkdownRenderer');
    mocks.document.data.text = '## Goal\nSet a launch date.';
    render(<TaskRoomEditorPane taskId="task-1" startInPreview />);
    expect(await screen.findByRole('heading', { name: 'Goal' })).toBeTruthy();
    expect(screen.queryByText(/shared plan/i)).toBeNull();
    expect(screen.queryByText(/Changes save automatically/)).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Plan' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit plan' }));
    expect((editor() as HTMLTextAreaElement).value).toBe(
      mocks.document.data.text,
    );
    expect(screen.getByText('Changes save automatically.')).toBeTruthy();
  });

  test('the description stands in an empty plan, and only an edit makes it the plan', async () => {
    mocks.document.data.text = '';
    mocks.plan.mockResolvedValue(planned());
    const { container } = render(
      <TaskRoomEditorPane
        taskId="task-1"
        startInPreview
        description="Sort the boats by length."
      />,
    );
    await waitFor(() =>
      expect(
        container.querySelector('.task-room-brief-rendered')?.textContent,
      ).toContain('Sort the boats by length.'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit plan' }));
    const box = editor() as HTMLTextAreaElement;
    expect(box.value).toBe('Sort the boats by length.');
    fireEvent.blur(box);
    fireEvent.click(screen.getByRole('button', { name: 'View plan' }));
    await act(async () => {});
    // Looking at it, or opening the editor, saves nothing.
    expect(mocks.plan).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Edit plan' }));
    fireEvent.change(editor(), {
      target: { value: 'Sort the boats by draught.' },
    });
    fireEvent.blur(editor());
    await waitFor(() =>
      expect(mocks.plan).toHaveBeenCalledWith(
        expect.objectContaining({ desiredText: 'Sort the boats by draught.' }),
      ),
    );
  });

  test('a description somebody emptied does not come back while they write', async () => {
    mocks.document.data.text = '';
    render(
      <TaskRoomEditorPane taskId="task-1" description="Sort the boats." />,
    );
    fireEvent.change(editor(), { target: { value: '' } });
    expect((editor() as HTMLTextAreaElement).value).toBe('');
  });

  test('a linked issue brief keeps images inert and editing preserves the exact source', async () => {
    const source =
      '## Goal\nCheck **progress**.\n\n![Preview](https://example.org/preview.png)';
    mocks.document.data.text = source;
    const view = render(
      <TaskRoomEditorPane
        taskId="task-1"
        startInPreview
        BriefMarkdown={LazyTaskMarkdown}
      />,
    );
    expect((await screen.findByText('progress')).tagName).toBe('STRONG');
    expect(view.container.querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit plan' }));
    expect((editor() as HTMLTextAreaElement).value).toBe(source);
  });

  test('the autosave hint follows current write access', () => {
    const { rerender } = render(
      <TaskRoomEditorPane taskId="task-1" startInPreview />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit plan' }));
    expect(screen.getByText('Changes save automatically.')).toBeTruthy();
    mocks.discovery.data.capabilities.documentWrite = false;
    rerender(<TaskRoomEditorPane taskId="task-1" startInPreview />);
    expect((editor() as HTMLTextAreaElement).readOnly).toBe(true);
    expect(statusLine().textContent).toBe('This plan is read-only.');
    expect(screen.queryByText(/Changes save automatically/)).toBeNull();
  });

  test('leaving the focused editor plans and commits its draft once', async () => {
    let finishPlanning!: (value: ReturnType<typeof planned>) => void;
    mocks.plan.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishPlanning = resolve;
        }),
    );
    const saved = {
      kind: 'snapshot',
      revision: 'revision-2',
      text: 'One brief',
    };
    mocks.batch.mockResolvedValue({ ...saved, kind: 'committed' });
    mocks.adoptCommitted.mockReturnValue(saved);
    render(<TaskRoomEditorPane taskId="task-1" startInPreview />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit plan' }));
    changeDraft(saved.text);

    act(() => {
      fireEvent.blur(editor());
      fireEvent.click(screen.getByRole('button', { name: 'View plan' }));
    });
    expect(mocks.plan).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ desiredText: saved.text }),
    );
    await act(async () => finishPlanning(planned()));
    expect(mocks.batch).toHaveBeenCalledOnce();
    expect(statusLine().textContent).toBe('Saved');
  });

  test('autosaves without a Save gesture and retains typing during an in-flight commit', async () => {
    let settle!: (value: unknown) => void;
    mocks.plan.mockResolvedValue(planned());
    mocks.batch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('first draft');
    await waitFor(() => expect(mocks.batch).toHaveBeenCalledOnce());
    changeDraft('latest draft');
    await act(async () =>
      settle({
        kind: 'committed',
        revision: 'revision-2',
        text: 'first draft',
      }),
    );
    expect((editor() as HTMLTextAreaElement).value).toBe('latest draft');
    expect(
      screen.queryByRole('button', { name: 'Save shared document' }),
    ).toBeNull();
  });

  test('marks the real input handler and exact React layout commit', async () => {
    const marks: unknown[] = [];
    const unsubscribe = subscribeInteractiveWorkspacePerformanceMarks((event) =>
      marks.push(event),
    );
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('marked draft');
    await waitFor(() =>
      expect(marks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'task-input',
            mark: expect.objectContaining({
              taskId: 'task-1',
              workingRevision: 'revision-1',
              text: 'marked draft',
            }),
          }),
          expect.objectContaining({
            kind: 'task-commit',
            mark: expect.objectContaining({
              taskId: 'task-1',
              workingRevision: 'revision-1',
              text: 'marked draft',
            }),
          }),
        ]),
      ),
    );
    unsubscribe();
  });

  test('does not commit a new authoritative revision with stale rendered text', async () => {
    const marks: InteractiveWorkspacePerformanceProductMark[] = [];
    const unsubscribe = subscribeInteractiveWorkspacePerformanceMarks((event) =>
      marks.push(event),
    );
    const { rerender } = render(<TaskRoomEditorPane taskId="task-1" />);
    await waitFor(() =>
      expect((editor() as HTMLTextAreaElement).value).toBe('shared base'),
    );
    marks.splice(0);

    mocks.document.data = {
      kind: 'delta',
      revision: 'revision-2',
      text: 'authoritative next',
    };
    rerender(<TaskRoomEditorPane taskId="task-1" />);
    await waitFor(() =>
      expect(
        marks.some(
          (event) =>
            event.kind === 'task-commit' &&
            event.mark.workingRevision === 'revision-2',
        ),
      ).toBe(true),
    );

    const relevant = marks.filter(
      (event) =>
        (event.kind === 'task-apply' || event.kind === 'task-commit') &&
        event.mark.workingRevision === 'revision-2',
    );
    expect(relevant[0]?.kind).toBe('task-apply');
    expect(relevant.filter((event) => event.kind === 'task-commit')).toEqual([
      expect.objectContaining({
        mark: expect.objectContaining({ text: 'authoritative next' }),
      }),
    ]);
    unsubscribe();
  });

  test('commits a parsed stream document without waiting for query notification', async () => {
    const marks: InteractiveWorkspacePerformanceProductMark[] = [];
    const unsubscribe = subscribeInteractiveWorkspacePerformanceMarks((event) =>
      marks.push(event),
    );
    render(<TaskRoomEditorPane taskId="task-1" />);
    await waitFor(() => expect(mocks.documentListener).toBeDefined());
    marks.splice(0);

    act(() =>
      mocks.documentListener?.({
        kind: 'delta',
        revision: 'revision-stream',
        text: 'stream applied',
      }),
    );

    await waitFor(() =>
      expect((editor() as HTMLTextAreaElement).value).toBe('stream applied'),
    );
    expect(mocks.document.data.revision).toBe('revision-1');
    const relevant = marks.filter(
      (event) =>
        (event.kind === 'task-apply' || event.kind === 'task-commit') &&
        event.mark.workingRevision === 'revision-stream',
    );
    expect(relevant.map((event) => event.kind)).toEqual([
      'task-apply',
      'task-commit',
    ]);
    unsubscribe();
  });

  test.each([
    {
      label: 'gap',
      data: { kind: 'gap', floor: 'revision-stream' },
      isError: false,
      status: 'The plan is out of date. Reload it before editing.',
    },
    {
      label: 'unavailable',
      data: { kind: 'unavailable' },
      isError: false,
      status: 'The plan is unavailable. Editing is disabled.',
    },
    {
      label: 'failed read',
      data: {
        kind: 'snapshot',
        revision: 'revision-before-failure',
        text: 'older query text',
      },
      isError: true,
      status: 'This plan is read-only until it refreshes.',
    },
  ])(
    'keeps stream text visible but revokes edit/save authority after $label query truth',
    async ({ data, isError, status }) => {
      const rendered = render(<TaskRoomEditorPane taskId="task-1" />);
      await waitFor(() => expect(mocks.documentListener).toBeDefined());
      act(() =>
        mocks.documentListener?.({
          kind: 'delta',
          revision: 'revision-stream',
          text: 'stream applied',
        }),
      );
      await waitFor(() =>
        expect((editor() as HTMLTextAreaElement).value).toBe('stream applied'),
      );
      expect((editor() as HTMLTextAreaElement).readOnly).toBe(false);

      mocks.document.data = data as never;
      mocks.document.isError = isError;
      rendered.rerender(<TaskRoomEditorPane taskId="task-1" />);

      expect((editor() as HTMLTextAreaElement).value).toBe('stream applied');
      expect((editor() as HTMLTextAreaElement).readOnly).toBe(true);
      expect(screen.getByText(status)).toBeTruthy();
      fireEvent.blur(editor());
      expect(mocks.plan).not.toHaveBeenCalled();
    },
  );

  test.each([false, true])(
    'does not submit an in-flight plan after a document gap (recovered=%s)',
    async (recovered) => {
      let finishPlan!: (value: ReturnType<typeof planned>) => void;
      mocks.plan.mockImplementation(
        () =>
          new Promise((resolve) => {
            finishPlan = resolve;
          }),
      );
      const rendered = render(<TaskRoomEditorPane taskId="task-1" />);
      changeDraft('pending gap draft');
      fireEvent.blur(editor());
      await waitFor(() => expect(mocks.plan).toHaveBeenCalledOnce());
      mocks.document.data = { kind: 'gap', floor: 'floor' } as never;
      rendered.rerender(<TaskRoomEditorPane taskId="task-1" />);
      if (recovered) {
        mocks.document.data = {
          kind: 'snapshot',
          revision: 'new',
          text: 'new truth',
        };
        rendered.rerender(<TaskRoomEditorPane taskId="task-1" />);
      }
      await act(async () => {
        finishPlan(planned());
      });
      expect(mocks.batch).not.toHaveBeenCalled();
      expect((editor() as HTMLTextAreaElement).readOnly).toBe(!recovered);
      expect((editor() as HTMLTextAreaElement).value).toBe('pending gap draft');
    },
  );

  test.each(['route', 'back', 'forward'])(
    'navigation flushes the pending brief before committing %s',
    async (direction) => {
      navigationStore.navigate('/brief-origin');
      navigationStore.navigate('/brief-editor');
      if (direction === 'forward') {
        navigationStore.navigate('/brief-destination');
        window.history.back();
        await waitFor(() =>
          expect(window.location.pathname).toBe('/brief-editor'),
        );
      }
      let settle!: (value: unknown) => void;
      mocks.plan.mockResolvedValue(planned());
      mocks.batch.mockImplementation(
        () =>
          new Promise((resolve) => {
            settle = resolve;
          }),
      );
      mocks.adoptCommitted.mockReturnValue({
        kind: 'snapshot',
        revision: 'revision-2',
        text: 'navigation draft',
      });
      render(<TaskRoomEditorPane taskId="task-1" />);
      changeDraft('navigation draft');
      if (direction === 'route') navigationStore.navigate('/brief-destination');
      else if (direction === 'back') window.history.back();
      else window.history.forward();
      await waitFor(() => expect(mocks.batch).toHaveBeenCalledOnce());
      expect(window.location.pathname).toBe('/brief-editor');
      expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
      await act(async () =>
        settle({
          kind: 'committed',
          revision: 'revision-2',
          text: 'navigation draft',
        }),
      );
      await waitFor(() =>
        expect(window.location.pathname).toBe(
          direction === 'back' ? '/brief-origin' : '/brief-destination',
        ),
      );
    },
  );

  test('a pending save preserves guarded precommit navigation admission', async () => {
    navigationStore.navigate('/brief-precommit-editor');
    let settle!: (value: unknown) => void;
    mocks.plan.mockResolvedValue(planned());
    mocks.batch.mockImplementation(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    mocks.adoptCommitted.mockReturnValue({
      kind: 'snapshot',
      revision: 'revision-2',
      text: 'precommit draft',
    });
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('precommit draft');
    const prepare = vi.fn().mockResolvedValue(true);
    const navigation = navigationStore.navigateWithPrecommit(
      '/brief-precommit-destination',
      { current: () => true, prepare, signal: new AbortController().signal },
    );
    await waitFor(() => expect(mocks.batch).toHaveBeenCalledOnce());
    expect(window.location.pathname).toBe('/brief-precommit-editor');
    await act(async () =>
      settle({
        kind: 'committed',
        revision: 'revision-2',
        text: 'precommit draft',
      }),
    );
    await expect(navigation).resolves.toBe(true);
    expect(window.location.pathname).toBe('/brief-precommit-destination');
    expect(prepare).toHaveBeenCalledOnce();
  });

  test('a rejected plan under co-editing refreshes and retries autosave without another gesture', async () => {
    mocks.plan
      .mockResolvedValueOnce({ kind: 'rejected', reason: 'document changed' })
      .mockResolvedValueOnce(planned());
    mocks.refetchAuthoritative.mockImplementation(async () => {
      mocks.document.data = {
        kind: 'snapshot',
        revision: 'revision-2',
        text: 'remote edit',
      };
      return mocks.document.data;
    });
    mocks.batch.mockResolvedValue({
      kind: 'committed',
      revision: 'revision-3',
      text: 'co-edit draft',
    });
    mocks.adoptCommitted.mockReturnValue({
      kind: 'snapshot',
      revision: 'revision-3',
      text: 'co-edit draft',
    });
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('co-edit draft');
    fireEvent.blur(editor());
    await waitFor(() => expect(mocks.batch).toHaveBeenCalledOnce(), {
      timeout: 4000,
    });
    expect(mocks.plan).toHaveBeenCalledTimes(2);
    expect((editor() as HTMLTextAreaElement).value).toBe('co-edit draft');
  });

  test('beforeunload flushes the pending save and protects the still-dirty host pane', async () => {
    const runtime = new WorkspacePaneHostRuntime();
    const paneId = toWorkspacePaneInstanceId('brief-pane');
    runtime.register(paneId, {
      mount: () => undefined,
      suspend: () => undefined,
      resume: () => undefined,
      dispose: () => undefined,
    });
    mocks.plan.mockResolvedValue(planned());
    mocks.batch.mockResolvedValue({
      kind: 'committed',
      revision: 'revision-2',
      text: 'flush draft',
    });
    mocks.adoptCommitted.mockReturnValue({
      kind: 'snapshot',
      revision: 'revision-2',
      text: 'flush draft',
    });
    render(
      <TaskRoomEditorPane
        taskId="task-1"
        runtime={runtime}
        instanceId={paneId}
      />,
    );
    changeDraft('flush draft');
    await expect(runtime.requestClose(paneId)).resolves.toEqual({
      status: 'confirm',
      reason: 'dirty',
    });
    const unload = new Event('beforeunload', { cancelable: true });
    fireEvent(window, unload);
    expect(mocks.plan).toHaveBeenCalledOnce();
    expect(unload.defaultPrevented).toBe(true);
    await waitFor(() => expect(mocks.batch).toHaveBeenCalledOnce());
    await waitFor(() => expect(statusLine().textContent).toBe('Saved'));
    const cleanUnload = new Event('beforeunload', { cancelable: true });
    fireEvent(window, cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
    await expect(runtime.requestClose(paneId)).resolves.toMatchObject({
      status: 'closed',
    });
  });

  test('persistent co-edit rejection stops after three automatic retries', async () => {
    vi.useFakeTimers();
    try {
      mocks.plan.mockResolvedValue({
        kind: 'rejected',
        reason: 'document changed',
      });
      mocks.refetchAuthoritative.mockResolvedValue(mocks.document.data);
      render(<TaskRoomEditorPane taskId="task-1" />);
      changeDraft('bounded retry draft');
      for (let step = 0; step < 14; step += 1)
        await act(async () => {
          await vi.advanceTimersByTimeAsync(500);
        });
      expect(mocks.plan).toHaveBeenCalledTimes(4);
      expect(mocks.refetchAuthoritative).toHaveBeenCalledTimes(3);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(mocks.plan).toHaveBeenCalledTimes(4);
      expect(
        screen.getByRole('button', { name: 'Retry autosave' }),
      ).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  test('keeps the draft and saves nothing while it is open who is here', async () => {
    mocks.plan.mockImplementationOnce(async () => {
      raiseAccessDoubt();
      throw Object.assign(new Error('Somebody else'), { status: 409 });
    });
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('for the brief');
    await waitFor(() => expect(mocks.plan).toHaveBeenCalledOnce());
    await act(() => new Promise((resolve) => setTimeout(resolve, 1_200)));
    expect(mocks.plan).toHaveBeenCalledOnce();
    expect((editor() as HTMLTextAreaElement).value).toBe('for the brief');
    const saved = { revision: 'revision-2', text: 'for the brief' };
    mocks.plan.mockResolvedValue(planned());
    mocks.refetchAuthoritative.mockResolvedValue(mocks.document.data);
    mocks.batch.mockResolvedValue({ kind: 'committed', ...saved });
    mocks.adoptCommitted.mockReturnValue({ kind: 'snapshot', ...saved });
    act(() => settleAccessDoubt(''));
    await waitFor(() => expect(mocks.batch).toHaveBeenCalledOnce(), {
      timeout: 3_000,
    });
  });

  test('repeats an edit without an answer only once it is clear who is here', async () => {
    mocks.plan.mockResolvedValue(planned());
    mocks.batch.mockImplementationOnce(async () => {
      raiseAccessDoubt();
      throw Object.assign(new Error('Somebody else'), { status: 409 });
    });
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('for the brief');
    await waitFor(() => expect(mocks.batch).toHaveBeenCalledOnce());
    await act(() => new Promise((resolve) => setTimeout(resolve, 1_200)));
    expect(mocks.batch).toHaveBeenCalledOnce();
    expect((editor() as HTMLTextAreaElement).value).toBe('for the brief');
    const saved = { revision: 'revision-2', text: 'for the brief' };
    mocks.batch.mockResolvedValue({ kind: 'duplicate', ...saved });
    mocks.refetchAuthoritative.mockResolvedValue({
      kind: 'snapshot',
      ...saved,
    });
    act(() => settleAccessDoubt(''));
    await waitFor(() => expect(mocks.batch).toHaveBeenCalledTimes(2), {
      timeout: 3_000,
    });
    expect(mocks.batch.mock.calls[1]).toEqual(mocks.batch.mock.calls[0]);
  });

  test('settles unchanged without submitting and clears dirty state', async () => {
    mocks.plan.mockResolvedValue({ kind: 'unchanged' });
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft();
    fireEvent.blur(editor());
    expect(
      await screen.findByText('Your draft matches the saved plan.'),
    ).toBeTruthy();
    expect(mocks.batch).not.toHaveBeenCalled();
    expect(editor().getAttribute('value')).toBeNull();
    expect((editor() as HTMLTextAreaElement).value).toBe('local draft');
    expect(
      screen.queryByRole('button', { name: 'Save shared document' }),
    ).toBeNull();
  });

  test('retains a refused draft and offers an ordinary retry', async () => {
    mocks.plan.mockResolvedValue({
      kind: 'refused',
      reason: 'Room policy changed',
    });
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('refused draft');
    fireEvent.blur(editor());
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Room policy changed',
    );
    expect(statusLine().textContent).toContain(
      'Your draft is retained for retry.',
    );
    expect((editor() as HTMLTextAreaElement).value).toBe('refused draft');
    expect(screen.getByRole('button', { name: 'Retry autosave' })).toBeTruthy();
    expect(mocks.batch).not.toHaveBeenCalled();
  });

  test.each(['committed', 'duplicate'] as const)(
    'adopts exact %s settled text and clears the draft',
    async (kind) => {
      mocks.plan.mockResolvedValue(planned());
      mocks.batch.mockResolvedValue({
        kind,
        revision: 'revision-2',
        text: 'server settled',
      });
      if (kind === 'duplicate')
        mocks.refetchAuthoritative.mockResolvedValue({
          kind: 'snapshot',
          revision: 'revision-2',
          text: 'server settled',
        });
      render(<TaskRoomEditorPane taskId="task-1" />);
      changeDraft();
      fireEvent.blur(editor());
      await waitFor(() =>
        expect((editor() as HTMLTextAreaElement).value).toBe('server settled'),
      );
      expect(
        screen.getByText(kind === 'committed' ? 'Saved' : 'Saved'),
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(mocks.refetchAuthoritative).toHaveBeenCalledTimes(
        kind === 'duplicate' ? 1 : 0,
      );
    },
  );

  test('does not let an older duplicate receipt overwrite a newer converged document', async () => {
    mocks.plan.mockResolvedValue(planned());
    mocks.batch.mockResolvedValue({
      kind: 'duplicate',
      revision: 'revision-2',
      text: 'older receipt text',
    });
    mocks.refetchAuthoritative.mockResolvedValue({
      kind: 'snapshot',
      revision: 'revision-3',
      text: 'newer converged text',
    });
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('possibly saved');
    fireEvent.blur(editor());
    await waitFor(() =>
      expect((editor() as HTMLTextAreaElement).value).toBe(
        'newer converged text',
      ),
    );
    expect(mocks.adoptCommitted).not.toHaveBeenCalled();
    expect(mocks.refetchAuthoritative).toHaveBeenCalledWith(
      mocks.queryClient,
      'task-1',
    );
    expect(screen.getByText('Saved')).toBeTruthy();
  });

  test('committed settlement falls back to a no-cache authoritative read for a cache gap', async () => {
    mocks.plan.mockResolvedValue(planned());
    mocks.batch.mockResolvedValue({
      kind: 'committed',
      revision: 'revision-2',
      text: 'commit receipt',
    });
    mocks.adoptCommitted.mockReturnValue(undefined);
    mocks.refetchAuthoritative.mockResolvedValue({
      kind: 'delta',
      revision: 'revision-3',
      text: 'resynced document',
    });
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft();
    fireEvent.blur(editor());

    await waitFor(() =>
      expect((editor() as HTMLTextAreaElement).value).toBe('resynced document'),
    );
    expect(mocks.refetchAuthoritative).toHaveBeenCalledWith(
      mocks.queryClient,
      'task-1',
    );
  });

  test('failed authoritative recovery preserves the draft and exact retry custody', async () => {
    mocks.plan.mockResolvedValue(planned());
    mocks.batch.mockResolvedValue({
      kind: 'duplicate',
      revision: 'revision-2',
      text: 'older receipt text',
    });
    mocks.refetchAuthoritative.mockRejectedValue(new Error('read failed'));
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('possibly saved');
    fireEvent.blur(editor());

    expect(await overdueNotice()).toBeTruthy();
    expect((editor() as HTMLTextAreaElement).value).toBe('possibly saved');
    expect(screen.queryByText('Saved')).toBeNull();
    expect(mocks.refetchAuthoritative).toHaveBeenCalledWith(
      mocks.queryClient,
      'task-1',
    );
  }, 15_000);

  test('gap recovery preserves the draft and exact retry custody', async () => {
    mocks.plan.mockResolvedValue(planned());
    mocks.batch.mockResolvedValue({
      kind: 'duplicate',
      revision: 'revision-2',
      text: 'older receipt text',
    });
    mocks.refetchAuthoritative.mockResolvedValue({
      kind: 'gap',
      floor: 'rev2',
    });
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('gap custody draft');
    fireEvent.blur(editor());

    expect(await overdueNotice()).toBeTruthy();
    expect((editor() as HTMLTextAreaElement).value).toBe('gap custody draft');
    expect(screen.queryByText('Saved')).toBeNull();
  }, 15_000);

  test.each([
    { label: 'planned', result: planned() },
    { label: 'refused', result: { kind: 'refused', reason: 'old task' } },
  ])('does not use a pending $label plan after A to B', async ({ result }) => {
    let settlePlan: ((value: typeof result) => void) | undefined;
    mocks.plan.mockImplementation(
      () =>
        new Promise((resolve) => {
          settlePlan = resolve;
        }),
    );
    const rendered = render(<TaskRoomEditorPane taskId="task-a" />);
    changeDraft('task a draft');
    fireEvent.blur(editor());
    await waitFor(() => expect(mocks.plan).toHaveBeenCalledTimes(1));

    mocks.document.data = {
      kind: 'snapshot',
      revision: 'task-b-revision',
      text: 'task b document',
    };
    rendered.rerender(<TaskRoomEditorPane taskId="task-b" />);
    settlePlan?.(result);
    await Promise.resolve();

    expect(mocks.batch).not.toHaveBeenCalled();
    expect((editor() as HTMLTextAreaElement).value).toBe('task b document');
    expect(screen.queryByText(/old task/)).toBeNull();
  });

  test('does not use a pending plan after A to B to A', async () => {
    let settlePlan: ((value: ReturnType<typeof planned>) => void) | undefined;
    mocks.plan.mockImplementation(
      () =>
        new Promise((resolve) => {
          settlePlan = resolve;
        }),
    );
    const rendered = render(<TaskRoomEditorPane taskId="task-a" />);
    changeDraft('abandoned task a draft');
    fireEvent.blur(editor());
    await waitFor(() => expect(mocks.plan).toHaveBeenCalledTimes(1));

    mocks.document.data = {
      kind: 'snapshot',
      revision: 'task-b-revision',
      text: 'task b document',
    };
    rendered.rerender(<TaskRoomEditorPane taskId="task-b" />);
    mocks.document.data = {
      kind: 'snapshot',
      revision: 'task-a-next-revision',
      text: 'fresh task a document',
    };
    rendered.rerender(<TaskRoomEditorPane taskId="task-a" />);
    settlePlan?.(planned());
    await Promise.resolve();

    expect(mocks.batch).not.toHaveBeenCalled();
    expect((editor() as HTMLTextAreaElement).value).toBe(
      'fresh task a document',
    );
  });

  test.each(['switches task', 'unmounts'] as const)(
    'does not adopt a settled old-task response after it %s',
    async (lifecycle) => {
      let settleBatch:
        | ((value: {
            kind: 'committed';
            revision: string;
            text: string;
          }) => void)
        | undefined;
      mocks.plan.mockResolvedValue(planned());
      mocks.batch.mockImplementation(
        () =>
          new Promise((resolve) => {
            settleBatch = resolve;
          }),
      );
      const rendered = render(<TaskRoomEditorPane taskId="task-1" />);
      changeDraft('old-task draft');
      fireEvent.blur(editor());
      await waitFor(() => expect(mocks.batch).toHaveBeenCalledTimes(1));

      if (lifecycle === 'switches task') {
        mocks.document.data = {
          kind: 'snapshot',
          revision: 'task-2-revision',
          text: 'task two document',
        };
        rendered.rerender(<TaskRoomEditorPane taskId="task-2" />);
      } else rendered.unmount();
      settleBatch?.({
        kind: 'committed',
        revision: 'revision-2',
        text: 'old-task settled',
      });
      await Promise.resolve();

      expect(mocks.adoptCommitted).not.toHaveBeenCalled();
      expect(mocks.refetchAuthoritative).not.toHaveBeenCalled();
      if (lifecycle === 'switches task') {
        await waitFor(() =>
          expect((editor() as HTMLTextAreaElement).value).toBe(
            'task two document',
          ),
        );
        expect(screen.queryByText(/isn’t saved yet/)).toBeNull();
      }
    },
  );

  test('an edit without a clear answer is sent again unasked, under the same id', async () => {
    mocks.plan.mockResolvedValue(planned());
    mocks.batch
      .mockResolvedValueOnce({ kind: 'unavailable' })
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValueOnce({
        kind: 'duplicate',
        revision: 'revision-2',
        text: 'settled after retry',
      });
    mocks.refetchAuthoritative.mockResolvedValue({
      kind: 'snapshot',
      revision: 'revision-2',
      text: 'settled after retry',
    });
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('possibly saved');
    fireEvent.blur(editor());
    await waitFor(() => expect(mocks.batch).toHaveBeenCalledTimes(1));
    expect((editor() as HTMLTextAreaElement).value).toBe('possibly saved');
    expect(screen.getByText('Saving plan…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Retry|Reload/ })).toBeNull();
    await waitFor(
      () =>
        expect((editor() as HTMLTextAreaElement).value).toBe(
          'settled after retry',
        ),
      { timeout: 10_000 },
    );
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(mocks.plan).toHaveBeenCalledTimes(1);
    expect(mocks.batch.mock.calls).toEqual(
      Array(3).fill([
        { intentId: 'server-intent-1', intentDigest: 'a'.repeat(64) },
      ]),
    );
  }, 15_000);

  test('says so once several tries did not help, and goes on trying', async () => {
    mocks.plan.mockResolvedValue(planned());
    mocks.batch.mockResolvedValue({ kind: 'unavailable' });
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('possibly saved');
    fireEvent.blur(editor());
    expect((await overdueNotice()).textContent).toBe(
      'Your last change isn’t saved yet. Keep this page open, Station keeps trying.',
    );
    // The line above keeps its place but no longer says a second thing.
    expect(screen.getByText('Saving plan…').className).toContain('said-below');
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
    expect((editor() as HTMLTextAreaElement).value).toBe('possibly saved');
    // It goes on trying without a press.
    const tries = mocks.batch.mock.calls.length;
    await waitFor(
      () => expect(mocks.batch.mock.calls.length).toBeGreaterThan(tries),
      { timeout: 10_000 },
    );
    mocks.batch.mockResolvedValue({
      kind: 'committed',
      revision: 'revision-2',
      text: 'server settled',
    });
    await waitFor(
      () =>
        expect((editor() as HTMLTextAreaElement).value).toBe('server settled'),
      { timeout: 16_000 },
    );
    expect(screen.queryByText(/isn’t saved yet/)).toBeNull();
  }, 40_000);

  test('without access the text stays, and leaving asks first', async () => {
    navigationStore.navigate('/brief-access-ended');
    mocks.plan.mockResolvedValue(planned());
    mocks.batch.mockRejectedValue(new mocks.ProtocolError(404));
    mocks.discovery.refetch.mockImplementation(async () => {
      mocks.discovery.data.capabilities.documentWrite = false;
      mocks.discovery.dataUpdatedAt = Date.now() + 1;
    });
    const view = render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('words without a home');
    fireEvent.blur(editor());
    await waitFor(() => expect(mocks.discovery.refetch).toHaveBeenCalled());
    view.rerender(<TaskRoomEditorPane taskId="task-1" />);
    expect(
      (await screen.findByText(/can’t change this Task any more/)).textContent,
    ).toBe(
      'You can’t change this Task any more. Copy your unsaved text if you still need it.',
    );
    expect((editor() as HTMLTextAreaElement).value).toBe(
      'words without a home',
    );
    act(() => navigationStore.navigate('/brief-access-ended-next'));
    expect(window.location.pathname).toBe('/brief-access-ended');
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(window.location.pathname).toBe('/brief-access-ended-next');
  }, 15_000);

  test('typing on while an edit is repeated loses nothing and is saved after it', async () => {
    mocks.plan.mockResolvedValue(planned());
    mocks.batch
      .mockResolvedValueOnce({ kind: 'unavailable' })
      .mockResolvedValueOnce({
        kind: 'committed',
        revision: 'revision-2',
        text: 'first words',
      })
      .mockResolvedValueOnce({
        kind: 'committed',
        revision: 'revision-3',
        text: 'first words, and more',
      });
    mocks.adoptCommitted.mockImplementation(
      (_client, _task, _observed, settled) => {
        const next = { ...settled, kind: 'snapshot' };
        mocks.document.data = next;
        return next;
      },
    );
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('first words');
    fireEvent.blur(editor());
    await waitFor(() => expect(mocks.batch).toHaveBeenCalledTimes(1));
    changeDraft('first words, and more');
    await waitFor(() => expect(mocks.batch).toHaveBeenCalledTimes(3), {
      timeout: 10_000,
    });
    await screen.findByText('Saved');
    expect((editor() as HTMLTextAreaElement).value).toBe(
      'first words, and more',
    );
    expect(mocks.plan.mock.calls.map(([input]) => input.desiredText)).toEqual([
      'first words',
      'first words, and more',
    ]);
  }, 15_000);

  test('leaving while an edit cannot be saved waits for it, and closing the window asks first', async () => {
    navigationStore.navigate('/brief-unsaved-editor');
    mocks.plan.mockResolvedValue(planned());
    mocks.batch.mockResolvedValue({ kind: 'unavailable' });
    mocks.adoptCommitted.mockReturnValue({
      kind: 'snapshot',
      revision: 'revision-2',
      text: 'words not saved yet',
    });
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('words not saved yet');
    fireEvent.blur(editor());
    await overdueNotice();

    navigationStore.navigate('/brief-unsaved-destination');
    expect(window.location.pathname).toBe('/brief-unsaved-editor');
    expect((editor() as HTMLTextAreaElement).value).toBe('words not saved yet');
    const unload = new Event('beforeunload', { cancelable: true });
    fireEvent(window, unload);
    expect(unload.defaultPrevented).toBe(true);

    mocks.batch.mockResolvedValue({
      kind: 'committed',
      revision: 'revision-2',
      text: 'words not saved yet',
    });
    await waitFor(
      () => expect(window.location.pathname).toBe('/brief-unsaved-destination'),
      { timeout: 15_000 },
    );
  }, 30_000);

  test('reconciles an identical retry when document recovery begins during submission', async () => {
    let finishRetry!: (value: unknown) => void;
    mocks.plan.mockResolvedValue(planned());
    mocks.batch
      .mockResolvedValueOnce({ kind: 'unavailable' })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRetry = resolve;
          }),
      );
    mocks.refetchAuthoritative.mockResolvedValue({
      kind: 'snapshot',
      revision: 'converged',
      text: 'concurrent truth',
    });
    const rendered = render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('possibly committed');
    fireEvent.blur(editor());
    await waitFor(() => expect(mocks.batch).toHaveBeenCalledTimes(2));
    mocks.document.data = { kind: 'unavailable' } as never;
    rendered.rerender(<TaskRoomEditorPane taskId="task-1" />);
    await act(async () =>
      finishRetry({
        kind: 'duplicate',
        revision: 'older',
        text: 'older receipt text',
      }),
    );
    expect(mocks.refetchAuthoritative).toHaveBeenCalledWith(
      mocks.queryClient,
      'task-1',
    );
    expect((editor() as HTMLTextAreaElement).value).toBe('concurrent truth');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    // A readable response does not itself restore query/stream write authority.
    expect((editor() as HTMLTextAreaElement).readOnly).toBe(true);
  });

  test('does not submit a plan that resolves after authorization becomes terminal', async () => {
    let settlePlan: ((value: ReturnType<typeof planned>) => void) | undefined;
    mocks.plan.mockImplementation(
      () =>
        new Promise((resolve) => {
          settlePlan = resolve;
        }),
    );
    const rendered = render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('terminal plan draft');
    fireEvent.blur(editor());
    await waitFor(() => expect(mocks.plan).toHaveBeenCalledTimes(1));

    mocks.stream = 'terminal';
    rendered.rerender(<TaskRoomEditorPane taskId="task-1" />);
    settlePlan?.(planned());
    await Promise.resolve();

    expect(mocks.batch).not.toHaveBeenCalled();
    expect((editor() as HTMLTextAreaElement).value).toBe('terminal plan draft');
    expect(
      screen.getByText(
        'You no longer have access to this Task. The plan is read-only.',
      ),
    ).toBeTruthy();
  });

  test('does not submit a plan after authorization transitions terminal to live', async () => {
    let settlePlan: ((value: ReturnType<typeof planned>) => void) | undefined;
    mocks.plan.mockImplementation(
      () =>
        new Promise((resolve) => {
          settlePlan = resolve;
        }),
    );
    const rendered = render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('authorization ABA draft');
    fireEvent.blur(editor());
    await waitFor(() => expect(mocks.plan).toHaveBeenCalledTimes(1));

    mocks.stream = 'terminal';
    rendered.rerender(<TaskRoomEditorPane taskId="task-1" />);
    mocks.stream = 'live';
    rendered.rerender(<TaskRoomEditorPane taskId="task-1" />);
    settlePlan?.(planned());
    await Promise.resolve();

    expect(mocks.batch).not.toHaveBeenCalled();
    expect((editor() as HTMLTextAreaElement).value).toBe(
      'authorization ABA draft',
    );
  });

  test('retries retained exact custody after authorization returns live', async () => {
    mocks.plan.mockResolvedValue(planned());
    mocks.batch
      .mockResolvedValueOnce({ kind: 'unavailable' })
      .mockResolvedValueOnce({
        kind: 'duplicate',
        revision: 'revision-2',
        text: 'retried truth',
      });
    mocks.refetchAuthoritative.mockResolvedValue({
      kind: 'snapshot',
      revision: 'revision-2',
      text: 'retried truth',
    });
    const rendered = render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('retained draft');
    fireEvent.blur(editor());
    await waitFor(() => expect(mocks.batch).toHaveBeenCalledTimes(1));

    mocks.stream = 'terminal';
    rendered.rerender(<TaskRoomEditorPane taskId="task-1" />);
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
    // Longer than the first pause: nothing is sent without authorization.
    await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
    expect(mocks.batch).toHaveBeenCalledTimes(1);
    mocks.stream = 'live';
    rendered.rerender(<TaskRoomEditorPane taskId="task-1" />);

    await waitFor(() =>
      expect((editor() as HTMLTextAreaElement).value).toBe('retried truth'),
    );
    expect(mocks.batch).toHaveBeenCalledTimes(2);
  });

  test('blocks ordinary save while an exact batch remains in custody', async () => {
    mocks.plan.mockResolvedValue(planned());
    mocks.batch.mockResolvedValue({ kind: 'unavailable' });
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('first exact draft');
    fireEvent.blur(editor());
    await waitFor(() => expect(mocks.batch).toHaveBeenCalledTimes(1));
    changeDraft('new ordinary draft');

    fireEvent.blur(editor());
    expect(
      screen.queryByRole('button', { name: 'Save shared document' }),
    ).toBeNull();
    expect(mocks.plan).toHaveBeenCalledTimes(1);
    expect(mocks.batch).toHaveBeenCalledTimes(1);
  });

  test('keeps batch custody but cannot adopt or retry after authorization becomes terminal', async () => {
    let settleBatch:
      | ((value: { kind: 'committed'; revision: string; text: string }) => void)
      | undefined;
    mocks.plan.mockResolvedValue(planned());
    mocks.batch.mockImplementation(
      () =>
        new Promise((resolve) => {
          settleBatch = resolve;
        }),
    );
    const rendered = render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('terminal batch draft');
    fireEvent.blur(editor());
    await waitFor(() => expect(mocks.batch).toHaveBeenCalledTimes(1));

    mocks.stream = 'terminal';
    rendered.rerender(<TaskRoomEditorPane taskId="task-1" />);
    settleBatch?.({
      kind: 'committed',
      revision: 'revision-2',
      text: 'must not adopt',
    });
    await Promise.resolve();

    expect(mocks.adoptCommitted).not.toHaveBeenCalled();
    expect(mocks.refetchAuthoritative).not.toHaveBeenCalled();
    expect((editor() as HTMLTextAreaElement).value).toBe(
      'terminal batch draft',
    );
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
    await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
    expect(mocks.batch).toHaveBeenCalledTimes(1);
  });

  test('a rejected batch retains the draft but removes indeterminate retry', async () => {
    mocks.plan.mockResolvedValue(planned());
    mocks.batch.mockResolvedValue({
      kind: 'rejected',
      reason: 'Stale edit plan',
    });
    render(<TaskRoomEditorPane taskId="task-1" />);
    changeDraft('stale draft');
    fireEvent.blur(editor());
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Stale edit plan',
    );
    expect((editor() as HTMLTextAreaElement).value).toBe('stale draft');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry autosave' })).toBeTruthy();
  });

  test.each([
    [
      'document-full',
      'Not saved: this plan is full, and deleting text does not make room. Your unsaved text is only in this editor.',
    ],
    [
      'evidence-ledger-full',
      "Not saved: Station's revision history is full, so no plan can be changed. Your unsaved text is only in this editor.",
    ],
  ])(
    'a %s refusal (#4007) says so plainly and offers no retry that cannot work',
    async (reason, copy) => {
      vi.useFakeTimers();
      try {
        mocks.plan.mockResolvedValue(planned());
        mocks.batch.mockResolvedValue({ kind: 'rejected', reason });
        mocks.refetchAuthoritative.mockResolvedValue(mocks.document.data);
        render(<TaskRoomEditorPane taskId="task-1" />);
        changeDraft('text that cannot fit');
        fireEvent.blur(editor());
        for (let step = 0; step < 14; step += 1)
          await act(async () => {
            await vi.advanceTimersByTimeAsync(500);
          });
        expect(screen.getByRole('alert').textContent).toBe(copy);
        expect(screen.getByText('Not saved.')).toBeTruthy();
        expect(screen.queryByText(/retained for retry/)).toBeNull();
        expect(
          screen.queryByRole('button', { name: 'Retry autosave' }),
        ).toBeNull();
        // No automatic retry either: the same text is refused the same way.
        const plans = mocks.plan.mock.calls.length;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5000);
        });
        expect(mocks.plan.mock.calls.length).toBe(plans);
        expect(mocks.refetchAuthoritative).not.toHaveBeenCalled();
        expect((editor() as HTMLTextAreaElement).value).toBe(
          'text that cannot fit',
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test('states readable read-only and failed-read modes truthfully', () => {
    mocks.discovery.data = {
      kind: 'existing',
      capabilities: { documentRead: true, documentWrite: false },
    };
    const { rerender } = render(<TaskRoomEditorPane taskId="task-1" />);
    expect(screen.getByText('This plan is read-only.')).toBeTruthy();
    expect((editor() as HTMLTextAreaElement).readOnly).toBe(true);

    mocks.document.isError = true;
    rerender(<TaskRoomEditorPane taskId="task-1" />);
    expect(screen.getByText("Couldn't load the latest plan")).toBeTruthy();
    expect(
      screen.getByText('This plan is read-only until it refreshes.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reload plan' }));
    expect(mocks.document.refetch).toHaveBeenCalledOnce();
  });

  test.each([
    { read: 'refused', data: undefined, isError: true },
    {
      read: 'answered as unavailable',
      data: { kind: 'unavailable' },
      isError: false,
    },
  ])('a plan that was $read offers Retry, not an empty plan', (read) => {
    mocks.document.data = read.data as never;
    mocks.document.isError = read.isError;
    render(<TaskRoomEditorPane taskId="task-1" startInPreview />);
    expect(screen.getByText("Couldn't load the latest plan")).toBeTruthy();
    expect(screen.queryByText(/Add a goal/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(mocks.document.refetch).toHaveBeenCalledOnce();
  });

  test('keeps the last readable document visible and blocks writes after stream revocation', () => {
    mocks.stream = 'terminal';
    render(<TaskRoomEditorPane taskId="task-1" />);
    expect(
      screen.getByText(
        'You no longer have access to this Task. The plan is read-only.',
      ),
    ).toBeTruthy();
    expect((editor() as HTMLTextAreaElement).value).toBe('shared base');
    expect((editor() as HTMLTextAreaElement).readOnly).toBe(true);
    expect(
      screen.queryByRole('button', { name: 'Save shared document' }),
    ).toBeNull();
  });

  test('does not apply a query notification that arrives after stream revocation', async () => {
    const rendered = render(<TaskRoomEditorPane taskId="task-1" />);
    await waitFor(() =>
      expect((editor() as HTMLTextAreaElement).value).toBe('shared base'),
    );
    mocks.stream = 'terminal';
    rendered.rerender(<TaskRoomEditorPane taskId="task-1" />);
    mocks.document.data = {
      kind: 'snapshot',
      revision: 'revision-after-revocation',
      text: 'must not apply',
    };
    rendered.rerender(<TaskRoomEditorPane taskId="task-1" />);

    expect((editor() as HTMLTextAreaElement).value).toBe('shared base');
    expect((editor() as HTMLTextAreaElement).readOnly).toBe(true);
  });
});

test('cursor publication serializes requests, keeps only the latest pending selection, and stops on retirement', async () => {
  mocks.liveGeneration = 'generation';
  const completions: Array<(value: unknown) => void> = [];
  mocks.command.mockImplementation(
    () => new Promise((resolve) => completions.push(resolve)),
  );
  const view = render(<TaskRoomEditorPane taskId="task-1" />);
  const input = editor();
  fireEvent.select(input, { target: { selectionStart: 1, selectionEnd: 1 } });
  fireEvent.select(input, { target: { selectionStart: 2, selectionEnd: 2 } });
  fireEvent.select(input, { target: { selectionStart: 3, selectionEnd: 3 } });
  try {
    expect(mocks.command).toHaveBeenCalledTimes(1);
    await act(async () => completions.shift()!({ kind: 'available' }));
    await waitFor(() => expect(mocks.command).toHaveBeenCalledTimes(2));
    expect(mocks.command.mock.calls[1]![0]).toMatchObject({
      command: 'cursor',
      selection: { anchor: 3, focus: 3 },
    });
    fireEvent.select(input, { target: { selectionStart: 4, selectionEnd: 4 } });
    view.unmount();
    await act(async () => completions.shift()!({ kind: 'available' }));
    expect(mocks.command).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
    for (const complete of completions) complete({ kind: 'available' });
  }
});
