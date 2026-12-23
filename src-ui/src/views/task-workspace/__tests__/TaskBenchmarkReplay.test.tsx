/** @vitest-environment jsdom */
import type {
  TaskBenchmarkDraftView,
  TaskBenchmarkExportView,
  TaskBenchmarkInspectView,
} from '@kontourai/station-contracts/task-benchmark';
import type {
  TaskBenchmarkReplayEnginesView,
  TaskBenchmarkReplayPlanView,
  TaskBenchmarkReplayRunView,
} from '@kontourai/station-contracts/task-benchmark-replay';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  flags: new Set<string>([
    'open-factory-benchmarks',
    'open-factory-benchmark-runs',
  ]),
  fetch: vi.fn(),
  open: vi.fn(async () => true),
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
vi.mock('../../../contexts/open-chats-store', () => ({
  openChatsStore: { openConversation: fixture.open },
}));
vi.mock('@kontourai/station-sdk/client', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk/client')>()),
  authenticatedFetch: fixture.fetch,
}));

import { setShowEstimatedCosts } from '../../../lib/cost-formatting';
import { TaskBenchmarkPanel } from '../TaskBenchmarkPanel';

const SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const REF = `github.com:acme/widgets@${SHA}`;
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
      ref: REF,
      host: 'github.com',
      owner: 'acme',
      repo: 'widgets',
      commit: SHA,
      source: 'task-worktree-record',
      seenOnRemote: 'yes',
    },
  },
};
const EXPORTED: TaskBenchmarkExportView = {
  startingPoint: DRAFT.startingPoint,
  files: [
    {
      path: 'benchmarks/fix-retry/suite.yaml',
      content: 'suite file',
      sha256: 'a'.repeat(64),
      bytes: 10,
    },
    {
      path: 'benchmarks/fix-retry/tasks/fix-retry.yaml',
      content: 'task file',
      sha256: 'b'.repeat(64),
      bytes: 9,
    },
  ],
};
const INSPECTED: TaskBenchmarkInspectView = {
  valid: true,
  suite: {
    slug: 'fix-retry',
    name: 'Fix retry',
    target: { kind: 'task' },
    taskSlugs: ['fix-retry'],
  },
  tasks: [
    {
      slug: 'fix-retry',
      title: 'Fix retry',
      prompt: 'Make retries idempotent.',
      successCriteria: 'One charge.',
      tags: [],
      startingRepoRefs: [REF],
      pinned: true,
      matchesThisTask: true,
    },
  ],
  configurations: [{ name: 'baseline', workers: [], mapping: 'required' }],
  issues: [],
};
const ENGINES: TaskBenchmarkReplayEnginesView = {
  engines: [
    { engine: 'claude', models: [{ id: 'claude-a', name: 'Claude A' }] },
    { engine: 'codex', models: [{ id: 'codex-a', name: 'Codex A' }] },
    { engine: 'opencode', models: [], unavailable: 'unsupported-engine' },
  ],
};
const PLAN: TaskBenchmarkReplayPlanView = {
  planDigest: 'c'.repeat(64),
  case: {
    suiteSlug: 'fix-retry',
    suiteName: 'Fix retry',
    taskSlug: 'fix-retry',
    title: 'Fix retry',
    startingRef: REF,
    commit: SHA,
    inputDigest: 'd'.repeat(64),
    promptSha256: 'e'.repeat(64),
    prompt: 'Make retries idempotent.',
    promptChars: 24,
  },
  arms: [
    {
      index: 0,
      label: 'claude claude-a',
      configuration: 'baseline',
      engine: 'claude',
      model: 'claude-a',
      approvalMode: 'ask',
      warnings: [],
    },
    {
      index: 1,
      label: 'codex codex-a',
      configuration: 'baseline',
      engine: 'codex',
      model: 'codex-a',
      approvalMode: 'ask',
      warnings: [],
    },
  ],
  isolation: {
    workspace: 'fresh-worktree-per-arm',
    fetch: 'never',
    hostAccess: 'never',
  },
  cost: { estimate: 'unavailable', chats: 2 },
  warnings: ['engine-user-settings', 'task-history-visible'],
};
const RUN: TaskBenchmarkReplayRunView = {
  runId: 'run-1',
  taskId: TASK.id,
  taskCreatedAt: TASK.createdAt,
  startedBy: 'human:local:operator',
  createdAt: '2026-12-16T12:00:00.000Z',
  updatedAt: '2026-12-16T12:05:00.000Z',
  state: 'finished',
  planDigest: PLAN.planDigest,
  inputDigest: PLAN.case.inputDigest,
  promptSha256: PLAN.case.promptSha256,
  suiteSlug: 'fix-retry',
  taskSlug: 'fix-retry',
  title: 'Fix retry',
  startingRef: REF,
  commit: SHA,
  planWarnings: PLAN.warnings,
  grader: { kind: 'none' },
  checks: { state: 'not-run' },
  arms: [
    {
      ...PLAN.arms[0]!,
      state: 'completed',
      sessionId: 'benchmark-a',
      durationMs: 65_000,
      observed: {
        reportedModel: 'claude-a',
        costUsd: 0.42,
        inputTokens: 1200,
        outputTokens: 300,
        worktree: { committed: false, uncommitted: true },
      },
    },
    {
      ...PLAN.arms[1]!,
      state: 'failed',
      failure: { code: 'runtime-error' },
      sessionId: 'benchmark-b',
      durationMs: 3_000,
      observed: {},
    },
  ],
  warnings: ['incomplete'],
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
const ok = (data: unknown) => json(200, { success: true, data });

type Kind =
  | 'draft'
  | 'export'
  | 'inspect'
  | 'engines'
  | 'plan'
  | 'runs'
  | 'start'
  | 'verdict'
  | 'cancel';

function kindOf(url: string, method: string): Kind {
  const path = new URL(url).pathname;
  if (path.endsWith('/export')) return 'export';
  if (path.endsWith('/inspect')) return 'inspect';
  if (path.endsWith('/replay/engines')) return 'engines';
  if (path.endsWith('/replay/plan')) return 'plan';
  if (path.endsWith('/verdict')) return 'verdict';
  if (path.endsWith('/cancel')) return 'cancel';
  if (path.endsWith('/replay/runs'))
    return method === 'POST' ? 'start' : 'runs';
  return 'draft';
}

function route(handlers: Partial<Record<Kind, () => Response>>) {
  fixture.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const kind = kindOf(url, init?.method ?? 'GET');
    const handler = handlers[kind];
    if (!handler) throw new Error(`unexpected ${init?.method ?? 'GET'} ${url}`);
    return handler();
  });
}

function calls(kind: Kind) {
  return fixture.fetch.mock.calls.filter(
    ([url, init]) =>
      kindOf(
        String(url),
        (init as RequestInit | undefined)?.method ?? 'GET',
      ) === kind,
  ) as [string, RequestInit][];
}

function body(kind: Kind, at = -1) {
  const call = calls(kind).at(at);
  return call ? JSON.parse(String(call[1].body)) : undefined;
}

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TaskBenchmarkPanel task={TASK} />
    </QueryClientProvider>,
  );
}

async function previewCase() {
  fireEvent.click(
    screen.getByRole('button', { name: 'Create benchmark case' }),
  );
  fireEvent.change(await screen.findByLabelText(/Success criteria/), {
    target: { value: 'One charge.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Preview files' }));
  await screen.findByTestId('task-benchmark-preview');
}

describe('TaskBenchmarkReplay (#6583)', () => {
  beforeEach(() => {
    fixture.flags = new Set([
      'open-factory-benchmarks',
      'open-factory-benchmark-runs',
    ]);
    fixture.fetch.mockReset();
    fixture.open.mockClear();
  });

  test('is absent, and the file check says so, without the runs preview', async () => {
    fixture.flags = new Set(['open-factory-benchmarks']);
    route({ draft: () => ok(DRAFT) });
    renderPanel();
    fireEvent.click(
      screen.getByRole('button', { name: 'Create benchmark case' }),
    );
    await screen.findByLabelText(/Success criteria/);
    expect(screen.queryByTestId('task-benchmark-replay')).toBeNull();
    expect(calls('runs')).toHaveLength(0);
    expect(calls('engines')).toHaveLength(0);
  });

  test('maps the previewed case, starts only after every confirmation, and sends the reviewed plan', async () => {
    let runs: TaskBenchmarkReplayRunView[] = [];
    route({
      draft: () => ok(DRAFT),
      export: () => ok(EXPORTED),
      inspect: () => ok(INSPECTED),
      engines: () => ok(ENGINES),
      plan: () => ok(PLAN),
      runs: () => ok({ runs }),
      start: () => {
        runs = [RUN];
        return json(202, { success: true, data: RUN });
      },
    });
    renderPanel();
    await previewCase();
    const replay = await screen.findByTestId('task-benchmark-replay');
    fireEvent.click(
      within(replay).getByRole('button', { name: 'Set up a run' }),
    );
    const arms = await within(replay).findAllByTestId(
      'task-benchmark-replay-arm',
    );
    expect(arms).toHaveLength(2);
    // The inspector reads the exact previewed files.
    expect(body('inspect')).toEqual({
      taskCreatedAt: TASK.createdAt,
      files: EXPORTED.files.map((file) => ({
        name: file.path,
        content: file.content,
      })),
    });
    const unavailable = within(arms[0]!).getByRole('option', {
      name: /opencode \(not supported\)/,
    }) as HTMLOptionElement;
    expect(unavailable.disabled).toBe(true);
    fireEvent.click(
      within(replay).getByRole('button', { name: 'Review plan' }),
    );
    const plan = await within(replay).findByTestId(
      'task-benchmark-replay-plan',
    );
    expect(body('plan')).toMatchObject({
      taskCreatedAt: TASK.createdAt,
      arms: [
        {
          configuration: 'baseline',
          engine: 'claude',
          model: 'claude-a',
          approvalMode: 'ask',
        },
        {
          configuration: 'baseline',
          engine: 'codex',
          model: 'codex-a',
          approvalMode: 'ask',
        },
      ],
    });
    expect(
      within(plan).getByText(
        /prompt only, never the success criteria or Project memory/,
      ),
    ).toBeTruthy();
    expect(
      within(plan).getByText(/holds later commits such as this Task’s work/),
    ).toBeTruthy();
    expect(within(plan).getByText(PLAN.case.prompt)).toBeTruthy();
    const startButton = within(plan).getByRole('button', {
      name: 'Start 2 runs',
    });
    expect((startButton as HTMLButtonElement).disabled).toBe(true);
    for (const label of [
      'Start 2 chats on this case',
      /new worktree with shared Git history/,
      /may use provider credits/,
    ])
      fireEvent.click(within(plan).getByLabelText(label));
    // Later commits in Git history need their own confirmation.
    expect((startButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(
      within(plan).getByLabelText(/later commits in Git history/),
    );
    expect((startButton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(startButton);
    await waitFor(() => expect(calls('start')).toHaveLength(1));
    expect(body('start')).toMatchObject({
      planDigest: PLAN.planDigest,
      confirm: {
        scope: true,
        isolation: true,
        cost: true,
        visibleHistory: true,
      },
    });
    expect(calls('start')[0]![1]).toMatchObject({ readOnly: false });

    const run = await screen.findByTestId('task-benchmark-replay-run');
    const row = (label: string) =>
      within(run).getByRole('rowheader', { name: label }).closest('tr')!;
    expect(within(row('Cost')).getByText('$0.4200 est.')).toBeTruthy();
    expect(within(row('Cost')).getByText('Not reported')).toBeTruthy();
    expect(
      within(row('Tokens in')).getByText((1200).toLocaleString()),
    ).toBeTruthy();
    expect(within(row('Tokens out')).getByText('300')).toBeTruthy();
    expect(
      within(run).queryByRole('rowheader', { name: 'Total tokens' }),
    ).toBeNull();
    expect(
      within(row('Model score')).getAllByText('No grader ran'),
    ).toHaveLength(2);
    expect(within(row('Checks')).getAllByText('Not run')).toHaveLength(2);
    expect(
      within(row('Status')).getByText(/The engine reported an error/),
    ).toBeTruthy();
    expect(within(run).getByText('Not every arm finished')).toBeTruthy();
    expect(
      within(run).getByText('Later commits were in Git history'),
    ).toBeTruthy();
  });

  test('keeps partial counts, measured zero and hidden estimates distinct', async () => {
    const arms = [
      { ...RUN.arms[0]!, observed: { costUsd: 0.001, inputTokens: 1234567 } },
      {
        ...RUN.arms[1]!,
        observed: { costUsd: 0, outputTokens: 0, totalTokens: 0 },
      },
      {
        ...RUN.arms[1]!,
        index: 2,
        label: 'Total only',
        observed: { costUsd: 0.00001, totalTokens: 7391 },
      },
    ];
    route({
      draft: () => ok(DRAFT),
      runs: () => ok({ runs: [{ ...RUN, arms }] }),
    });
    renderPanel();
    fireEvent.click(
      screen.getByRole('button', { name: 'Create benchmark case' }),
    );
    const table = await screen.findByRole('table', {
      name: 'Model comparison',
    });
    const values = (name: string) => {
      const row = within(table).getByRole('rowheader', { name }).closest('tr')!;
      return within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent);
    };
    expect(values('Tokens in')).toEqual([
      (1234567).toLocaleString(),
      'Not reported',
      'Not reported',
    ]);
    expect(values('Tokens out')).toEqual(['Not reported', '0', 'Not reported']);
    expect(values('Total tokens')).toEqual([
      'Not reported',
      '0',
      (7391).toLocaleString(),
    ]);
    expect(values('Cost')).toEqual(['$0.0010 est.', '$0.0000', '<$0.0001']);
    try {
      act(() => setShowEstimatedCosts(false));
      expect(values('Cost')).toEqual([
        'Estimate hidden',
        '$0.0000',
        '<$0.0001',
      ]);
    } finally {
      act(() => setShowEstimatedCosts(true));
    }
  });

  test('records the operator’s verdict and opens an arm’s chat', async () => {
    let current = RUN;
    route({
      draft: () => ok(DRAFT),
      runs: () => ok({ runs: [current] }),
      verdict: () => {
        current = {
          ...RUN,
          arms: [
            {
              ...RUN.arms[0]!,
              humanVerdict: {
                verdict: 'meets',
                by: 'human:local:operator',
                at: '2026-12-16T12:06:00.000Z',
              },
            },
            RUN.arms[1]!,
          ],
        };
        return ok(current);
      },
    });
    renderPanel();
    fireEvent.click(
      screen.getByRole('button', { name: 'Create benchmark case' }),
    );
    const run = await screen.findByTestId('task-benchmark-replay-run');
    const verdictRow = within(run)
      .getByRole('rowheader', { name: 'Your verdict' })
      .closest('tr')!;
    fireEvent.click(
      within(verdictRow).getAllByRole('button', { name: 'Meets' })[0]!,
    );
    await waitFor(() => expect(calls('verdict')).toHaveLength(1));
    expect(calls('verdict')[0]![0]).toContain('/runs/run-1/arms/0/verdict');
    expect(body('verdict')).toEqual({
      taskCreatedAt: TASK.createdAt,
      verdict: 'meets',
    });
    // Shown as the person's verdict, next to the buttons that change it.
    await waitFor(() =>
      expect(
        verdictRow.querySelector('.status-pill--positive')?.textContent,
      ).toBe('Meets'),
    );
    const chatRow = within(run)
      .getByRole('rowheader', { name: 'Chat' })
      .closest('tr')!;
    fireEvent.click(
      within(chatRow).getAllByRole('button', { name: 'Open chat' })[1]!,
    );
    expect(fixture.open).toHaveBeenCalledWith('benchmark-b');
  });

  test('shows the host’s reasons for a refused plan and makes a changed choice review again', async () => {
    let refuse = true;
    route({
      draft: () => ok(DRAFT),
      export: () => ok(EXPORTED),
      inspect: () => ok(INSPECTED),
      engines: () => ok(ENGINES),
      runs: () => ok({ runs: [] }),
      plan: () =>
        refuse
          ? json(422, {
              success: false,
              code: 'task_benchmark_replay_unpinned',
              error:
                'Only a case pinned to this Task’s recorded starting commit can run.',
              issues: [
                {
                  file: 'fix-retry.yaml',
                  path: 'startingRepoRefs[0]',
                  message: 'is not this Task’s recorded starting commit',
                },
              ],
            })
          : ok(PLAN),
    });
    renderPanel();
    await previewCase();
    const replay = await screen.findByTestId('task-benchmark-replay');
    fireEvent.click(
      within(replay).getByRole('button', { name: 'Set up a run' }),
    );
    await within(replay).findAllByTestId('task-benchmark-replay-arm');
    fireEvent.click(
      within(replay).getByRole('button', { name: 'Review plan' }),
    );
    expect(
      await within(replay).findByText(
        /is not this Task’s recorded starting commit/,
      ),
    ).toBeTruthy();
    expect(
      within(replay).queryByTestId('task-benchmark-replay-plan'),
    ).toBeNull();
    refuse = false;
    fireEvent.click(
      within(replay).getByRole('button', { name: 'Review plan' }),
    );
    await within(replay).findByTestId('task-benchmark-replay-plan');
    fireEvent.change(within(replay).getAllByLabelText('Approvals')[1]!, {
      target: { value: 'auto' },
    });
    expect(
      within(replay).queryByTestId('task-benchmark-replay-plan'),
    ).toBeNull();
    expect(
      within(replay).getByText(
        'Choices changed. Review the plan again to start.',
      ),
    ).toBeTruthy();
    expect(calls('start')).toHaveLength(0);
  });

  test('says an older host cannot run benchmarks', async () => {
    route({
      draft: () => ok(DRAFT),
      runs: () => json(404, { success: false, error: 'Not found' }),
    });
    renderPanel();
    fireEvent.click(
      screen.getByRole('button', { name: 'Create benchmark case' }),
    );
    expect(
      await screen.findByText(
        'This Station can’t run benchmarks. Try updating the host.',
      ),
    ).toBeTruthy();
  });
});
