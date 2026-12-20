/** @vitest-environment jsdom */
import type {
  TaskBenchmarkDraftView,
  TaskBenchmarkExportView,
  TaskBenchmarkInspectView,
} from '@kontourai/station-contracts/task-benchmark';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  flags: new Set<string>(['open-factory-benchmarks']),
  fetch: vi.fn(),
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => fixture.flags,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.test',
    authorityKey: 'operator',
    isCurrent: () => true,
  }),
}));
vi.mock('@kontourai/station-sdk/client', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk/client')>()),
  authenticatedFetch: fixture.fetch,
}));

import { TaskBenchmarkPanel } from '../TaskBenchmarkPanel';

const SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const TASK: TaskRecord = {
  id: 'task-1',
  projectId: 'project-1',
  title: 'Fix retry',
  description: 'Make retries idempotent.',
  priority: 'normal',
  status: 'done',
  createdBy: 'user',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
};

const DRAFT: TaskBenchmarkDraftView = {
  taskId: TASK.id,
  taskCreatedAt: TASK.createdAt,
  spec: {
    version: '0.2.0',
    revision: 'b1eb020dfc8de1c475c6bfdc8d2a9b6274370785',
  },
  fields: {
    suiteName: 'Fix retry',
    suiteSlug: 'fix-retry',
    taskSlug: 'fix-retry',
    description: '',
    title: 'Fix retry',
    prompt: 'Make retries idempotent.',
    successCriteria: '',
    tags: [],
  },
  redactedFields: [],
  findings: [],
  startingPoint: {
    state: 'pinned',
    ref: {
      ref: `github.com:acme/widgets@${SHA}`,
      host: 'github.com',
      owner: 'acme',
      repo: 'widgets',
      commit: SHA,
      source: 'task-worktree-record',
      seenOnRemote: 'no',
    },
  },
};

const TASK_FILE = `title: Fix retry\nprompt: Make retries idempotent.\nsuccessCriteria: One charge.\nstartingRepoRefs:\n  - github.com:acme/widgets@${SHA}\n`;
const EXPORTED: TaskBenchmarkExportView = {
  startingPoint: DRAFT.startingPoint,
  files: [
    {
      path: 'benchmarks/fix-retry/suite.yaml',
      content: 'name: Fix retry\nscopeMode: task\ntasks:\n  - fix-retry\n',
      sha256: 'a'.repeat(64),
      bytes: 51,
    },
    {
      path: 'benchmarks/fix-retry/tasks/fix-retry.yaml',
      content: TASK_FILE,
      sha256: 'b'.repeat(64),
      bytes: TASK_FILE.length,
    },
  ],
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function route(
  handlers: Partial<Record<'draft' | 'export' | 'inspect', () => Response>>,
) {
  fixture.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const kind = path.endsWith('/export')
      ? 'export'
      : path.endsWith('/inspect')
        ? 'inspect'
        : 'draft';
    const handler = handlers[kind];
    if (!handler) throw new Error(`unexpected ${init?.method ?? 'GET'} ${url}`);
    return handler();
  });
}

function sent(kind: 'export' | 'inspect') {
  const call = fixture.fetch.mock.calls.find(([url]) =>
    String(url).endsWith(`/${kind}`),
  );
  return call ? JSON.parse(String((call[1] as RequestInit).body)) : undefined;
}

function renderPanel(task: TaskRecord = TASK) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TaskBenchmarkPanel task={task} />
    </QueryClientProvider>,
  );
}

async function openCase() {
  fireEvent.click(
    screen.getByRole('button', { name: 'Create benchmark case' }),
  );
  return screen.findByLabelText(/Success criteria/);
}

describe('TaskBenchmarkPanel (#6583)', () => {
  beforeEach(() => {
    fixture.flags = new Set(['open-factory-benchmarks']);
    fixture.fetch.mockReset();
  });

  test('with the preview off, or on a Task that is not done, nothing is shown or read', () => {
    fixture.flags = new Set();
    const off = renderPanel();
    expect(off.container.innerHTML).toBe('');
    off.unmount();
    fixture.flags = new Set(['open-factory-benchmarks']);
    const live = renderPanel({ ...TASK, status: 'in_progress' });
    expect(live.container.innerHTML).toBe('');
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  test('reads nothing until the person asks, then shows the recorded starting commit', async () => {
    route({ draft: () => json(200, { success: true, data: DRAFT }) });
    renderPanel();
    expect(fixture.fetch).not.toHaveBeenCalled();
    await openCase();
    const [url, init] = fixture.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `https://station.test/api/tasks/task-1/benchmark/open-factory?taskCreatedAt=${encodeURIComponent(TASK.createdAt)}`,
    );
    expect(init).toMatchObject({
      method: 'GET',
      requestScope: expect.objectContaining({ authorityKey: 'operator' }),
    });
    const start = screen.getByTestId('task-benchmark-start');
    expect(
      within(start).getByText(`github.com:acme/widgets@${SHA}`),
    ).toBeTruthy();
    expect(
      within(start).getByText(/A replay may not be able to fetch it/),
    ).toBeTruthy();
    expect(
      (screen.getByLabelText(/Success criteria/) as HTMLTextAreaElement).value,
    ).toBe('');
  });

  test('previews the exact files and hides downloads once a field changes', async () => {
    route({
      draft: () => json(200, { success: true, data: DRAFT }),
      export: () => json(200, { success: true, data: EXPORTED }),
    });
    renderPanel();
    const criteria = await openCase();
    fireEvent.change(criteria, { target: { value: 'One charge.' } });
    fireEvent.click(screen.getByLabelText('Include starting commit'));
    fireEvent.click(screen.getByRole('button', { name: 'Preview files' }));
    const preview = await screen.findByTestId('task-benchmark-preview');
    expect(sent('export')).toEqual({
      taskCreatedAt: TASK.createdAt,
      ...DRAFT.fields,
      successCriteria: 'One charge.',
      includeStartingRef: false,
    });
    const taskFile = within(preview)
      .getByText('benchmarks/fix-retry/tasks/fix-retry.yaml')
      .closest('figure');
    expect(taskFile?.querySelector('pre')?.textContent).toBe(TASK_FILE);
    expect(
      within(preview).getByRole('button', { name: 'Download fix-retry.yaml' }),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Prompt/), {
      target: { value: 'Something else' },
    });
    expect(screen.queryByTestId('task-benchmark-preview')).toBeNull();
    expect(
      screen.getByText('Fields changed. Preview again to download.'),
    ).toBeTruthy();
  });

  test('shows a privacy refusal on its field without inventing the matched text', async () => {
    route({
      draft: () => json(200, { success: true, data: DRAFT }),
      export: () =>
        json(422, {
          success: false,
          code: 'task_benchmark_privacy',
          error:
            'Remove credentials and paths on this computer before exporting.',
          findings: [{ field: 'prompt', kind: 'credential' }],
        }),
    });
    renderPanel();
    fireEvent.change(await openCase(), { target: { value: 'One charge.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview files' }));
    expect(
      await screen.findByText('Remove the credential-like value.'),
    ).toBeTruthy();
    const prompt = screen.getByLabelText(/Prompt/);
    expect(prompt.getAttribute('aria-invalid')).toBe('true');
    expect(prompt.getAttribute('aria-describedby')).toBe(
      screen.getByText('Remove the credential-like value.').id,
    );
    expect(screen.queryByTestId('task-benchmark-preview')).toBeNull();
  });

  test('explains an unpinned case and offers no starting-commit choice', async () => {
    route({
      draft: () =>
        json(200, {
          success: true,
          data: {
            ...DRAFT,
            startingPoint: { state: 'unpinned', reason: 'no-task-worktree' },
          },
        }),
    });
    renderPanel();
    await openCase();
    expect(screen.getByText('Not pinned')).toBeTruthy();
    expect(screen.getByText(/ran without its own worktree/)).toBeTruthy();
    expect(screen.queryByLabelText('Include starting commit')).toBeNull();
  });

  test('an older host without the benchmark route offers an update', async () => {
    route({ draft: () => json(404, { error: 'Not found' }) });
    renderPanel();
    fireEvent.click(
      screen.getByRole('button', { name: 'Create benchmark case' }),
    );
    expect(await screen.findByText(/Try updating the host/)).toBeTruthy();
  });

  test('a refused draft read shows the host’s reason with a retry', async () => {
    route({
      draft: () =>
        json(403, {
          success: false,
          code: 'task_benchmark_not_permitted',
          error:
            'Only the Station operator, in person, can make a benchmark case from this Task.',
        }),
    });
    renderPanel();
    fireEvent.click(
      screen.getByRole('button', { name: 'Create benchmark case' }),
    );
    expect(
      await screen.findByText('Couldn’t start a benchmark case'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  test('a failed file check explains the limit without displaying the host diagnostic', async () => {
    route({
      draft: () => json(200, { success: true, data: DRAFT }),
      inspect: () =>
        json(413, {
          success: false,
          code: 'task_benchmark_too_large',
          error: 'Internal diagnostic in /private/host/config',
        }),
    });
    renderPanel();
    await openCase();
    fireEvent.click(screen.getByText('Check benchmark files'));
    fireEvent.change(screen.getByLabelText('Benchmark files'), {
      target: { files: [new File(['name: Bench'], 'suite.yaml')] },
    });
    expect(await screen.findByText('Couldn’t check the files')).toBeTruthy();
    expect(screen.queryByText(/private\/host/)).toBeNull();
    expect(screen.getByText(/128 KiB per file/)).toBeTruthy();
  });

  test('checks chosen files and marks configurations as needing a mapping', async () => {
    const inspection: TaskBenchmarkInspectView = {
      valid: false,
      suite: {
        slug: 'bench',
        name: 'Bench',
        target: { kind: 'stage', stage: 'implement' },
        taskSlugs: ['a'],
      },
      tasks: [
        {
          slug: 'a',
          title: 'Task A',
          prompt: 'P',
          successCriteria: 'S',
          tags: [],
          startingRepoRefs: [],
          pinned: false,
          matchesThisTask: false,
        },
      ],
      configurations: [
        {
          name: 'fast',
          workers: [{ worker: 'implementer', model: 'model-x' }],
          mapping: 'required',
        },
      ],
      issues: [
        {
          file: 'b.yaml',
          path: '',
          message: 'is not listed in the suite tasks',
        },
      ],
    };
    route({
      draft: () => json(200, { success: true, data: DRAFT }),
      inspect: () => json(200, { success: true, data: inspection }),
    });
    renderPanel();
    await openCase();
    fireEvent.click(screen.getByText('Check benchmark files'));
    const suite = new File(['name: Bench\n'], 'suite.yaml');
    const task = new File(['title: Task A\n'], 'a.yaml');
    fireEvent.change(screen.getByLabelText('Benchmark files'), {
      target: { files: [suite, task] },
    });
    const result = await screen.findByTestId('task-benchmark-inspection');
    expect(sent('inspect')).toEqual({
      taskCreatedAt: TASK.createdAt,
      files: [
        { name: 'suite.yaml', content: 'name: Bench\n' },
        { name: 'a.yaml', content: 'title: Task A\n' },
      ],
    });
    expect(within(result).getByText('1 problem')).toBeTruthy();
    expect(
      within(result).getByText('is not listed in the suite tasks', {
        exact: false,
      }),
    ).toBeTruthy();
    expect(within(result).getByText('Needs a Station mapping')).toBeTruthy();
    expect(
      within(result).getByText(/inspectable, not reproducible/),
    ).toBeTruthy();
    await waitFor(() => expect(fixture.fetch).toHaveBeenCalledTimes(2));
  });
});
