/**
 * @vitest-environment jsdom
 */

/**
 * #4003 Task memory panel: the real panel and the real SDK hooks, served by
 * an in-memory EventStore behind a stand-in for the person's
 * `/api/tasks/:taskId/room/memory` routes that answers with the routes' own
 * outcome mapping (`task-memory-http.ts`). The routes
 * and their authority are proved in `runtime-routes-task-memory-engine.test.ts`;
 * this proves what a person sees, the edit and its conflict path, and that
 * Answer writes the answer.
 */
import type { AutomationTaskStepsProjection } from '@kontourai/station-contracts/automation';
import {
  TASK_MEMORY_LIMITS,
  TASK_MEMORY_VERSION,
} from '@kontourai/station-contracts/task-memory';
import { _setApiBase } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  taskRecordResponse,
  taskRecordWriteSchema,
  taskSummaryResponse,
} from '../../../src-server/routes/orchestration/task-memory-http';
import { navigationStore } from '../contexts/navigation-store';
import { TaskMemoryPanel } from '../views/task-workspace/TaskMemoryPanel';
import { openTaskMemory } from './fixtures/task-memory';

const previewFlags = vi.hoisted(() => ({
  on: new Set(['task-answer-handoff', 'automation-steps']),
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => previewFlags.on,
}));
const updateParams = vi.hoisted(() => vi.fn());
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ updateParams, navigate: vi.fn() }),
}));

const TASK = { taskId: 'task-1', taskCreatedAt: '2026-10-21T00:00:00.000Z' };
const BASE = 'http://station.test';
const PERSON = { kind: 'person', principalId: 'human:local:operator' } as const;
const LEAD = { kind: 'session', sessionId: 'session-lead-0123456789' } as const;

let legacyHost = false;
let store: ReturnType<typeof openTaskMemory>;
let requests: Array<{ method: string; path: string; body?: unknown }>;

const SESSIONS = new Map([
  [
    LEAD.sessionId,
    { threadId: LEAD.sessionId, assignedAgentSlug: 'harbor-helper' } as never,
  ],
]);
const write = (author: typeof PERSON | typeof LEAD) => ({
  projectId: 'project-1',
  ...TASK,
  author,
});

beforeEach(() => {
  store = openTaskMemory();
  legacyHost = false;
  requests = [];
  _setApiBase(BASE);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ method, path: url.pathname, body });
      const envelope = (
        outcome: ReturnType<typeof taskSummaryResponse>,
        key: 'summary' | 'record',
      ) =>
        outcome.status === 200
          ? Response.json({ success: true, data: outcome.body[key] })
          : Response.json(outcome.body, { status: outcome.status });
      if (url.pathname === '/api/tasks/task-1/room/memory/summary') {
        const result = store.updateSummary({ ...write(PERSON), ...body });
        return envelope(
          taskSummaryResponse(
            result.kind === 'updated'
              ? { ...result, taskId: TASK.taskId }
              : (result as never),
          ),
          'summary',
        );
      }
      if (url.pathname === '/api/tasks/task-1/room/memory/records') {
        if (legacyHost && !taskRecordWriteSchema.safeParse(body).success)
          return Response.json(
            { success: false, error: 'Unrecognized record field' },
            { status: 400 },
          );
        const result = store.writeRecord({ ...write(PERSON), write: body });
        return envelope(
          taskRecordResponse(
            result.kind === 'recorded'
              ? { ...result, taskId: TASK.taskId }
              : (result as never),
          ),
          'record',
        );
      }
      if (url.pathname.startsWith('/automations/runs/')) return answerRun(body);
      expect(url.pathname).toBe('/api/tasks/task-1/room/memory');
      const summary = store.readSummary(TASK);
      return Response.json({
        success: true,
        data: {
          version: TASK_MEMORY_VERSION,
          taskId: TASK.taskId,
          ...(summary ? { summary } : {}),
          ...(legacyHost ? {} : { supportsAnswerVersionCheck: true }),
          records: store.listRecords(TASK),
          limits: TASK_MEMORY_LIMITS,
        },
      });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  updateParams.mockReset();
});

/** How the answer route replies in the current test (#5869). */
let answerRun: (body: unknown) => Response;

function renderPanel(automationSteps?: AutomationTaskStepsProjection) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TaskMemoryPanel
        taskId="task-1"
        automationSteps={automationSteps}
        sessions={SESSIONS}
        agents={[{ slug: 'harbor-helper', name: 'Harbor Helper' }]}
      />
    </QueryClientProvider>,
  );
}

const RUN = 'a'.repeat(64);
const WAIT = 'b'.repeat(32);
/** A stepped automation waiting at its first question. */
const WAITING: AutomationTaskStepsProjection = {
  runId: RUN,
  stepIndex: 0,
  stepCount: 2,
  question: {
    waitId: WAIT,
    text: 'Open a pull request with the fix?',
    choices: [
      { id: 'yes', label: 'Open it', next: 'continue' },
      { id: 'no', label: 'Leave it', next: 'stop' },
    ],
    openedAt: '2026-12-01T00:00:00.000Z',
    expiresAt: '2026-12-08T00:00:00.000Z',
  },
};
/** The automation runtime's own question, as it writes and marks it. */
const askAutomationQuestion = (waitId = WAIT) =>
  store.writeAutomationQuestion({
    ...write(LEAD),
    key: `automation-step-1-${waitId.slice(0, 12)}`,
    mark: { runId: RUN, waitId },
    write: { text: 'Open a pull request with the fix?' },
  });

const section = (panel: HTMLElement, name: string) =>
  within(panel).getByRole('region', { name: new RegExp(`^${name}`) });

describe('Task memory panel', () => {
  test('shows the summary with its revision and author, and records by kind with their tiers', async () => {
    store.updateSummary({
      ...write(LEAD),
      text: 'Now: parser fixed.\nNext: tests.',
      baseRevision: 0,
    });
    store.writeRecord({
      ...write(LEAD),
      write: { kind: 'decision', key: 'storage', text: 'Use SQLite.' },
    });
    store.writeRecord({
      ...write(LEAD),
      write: {
        kind: 'decision',
        key: 'narrow',
        text: 'Only the CLI.',
        importance: 'on_topic',
      },
    });
    store.writeRecord({
      ...write(LEAD),
      write: { kind: 'question', key: 'scope', text: 'Ship the CLI too?' },
    });
    store.writeRecord({
      ...write(LEAD),
      write: { kind: 'dead_end', key: 'regex', text: 'A regex cannot nest.' },
    });
    store.writeRecord({
      ...write(LEAD),
      write: { kind: 'dead_end', key: 'old', text: 'Old idea.' },
    });
    store.writeRecord({
      ...write(PERSON),
      write: {
        kind: 'dead_end',
        key: 'old',
        action: 'retire',
        reason: 'No longer true.',
      },
    });
    renderPanel();
    const panel = await screen.findByTestId('task-memory-panel');
    await within(panel).findByText(/Now: parser fixed\./);
    expect(within(panel).getByTestId('task-summary-meta').textContent).toMatch(
      /^Revision 1 · Harbor Helper · /,
    );
    const decisions = section(panel, 'Decisions');
    expect(
      within(decisions)
        .getAllByTestId('task-memory-record')
        .map((row) => [
          row.querySelector('.task-memory__text')?.textContent,
          row.querySelector('.task-memory__tier')?.textContent,
        ]),
    ).toEqual([
      // Newest first.
      ['Only the CLI.', 'On topic'],
      ['Use SQLite.', 'Standing'],
    ]);
    expect(
      within(section(panel, 'Open questions')).getByText('Ship the CLI too?'),
    ).toBeTruthy();
    const deadEnds = section(panel, 'Dead ends');
    expect(within(deadEnds).getByText('A regex cannot nest.')).toBeTruthy();
    // Retired records leave the live lists and stay in the history.
    expect(within(deadEnds).queryByText('Old idea.')).toBeNull();
    const history = within(panel).getByText('Answered and retired (1)');
    expect(
      within(history.closest('details')!).getByText('Retired: No longer true.'),
    ).toBeTruthy();
  });

  test('a person edits the summary; the store keeps both revisions', async () => {
    store.updateSummary({
      ...write(LEAD),
      text: 'Agent view.',
      baseRevision: 0,
    });
    renderPanel();
    const panel = await screen.findByTestId('task-memory-panel');
    fireEvent.click(await within(panel).findByRole('button', { name: 'Edit' }));
    const box = within(panel).getByRole('textbox');
    expect((box as HTMLTextAreaElement).value).toBe('Agent view.');
    fireEvent.change(box, { target: { value: 'Person view.' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    await within(panel).findByText('Person view.');
    expect(requests.find((r) => r.method === 'PUT')?.body).toEqual({
      text: 'Person view.',
      baseRevision: 1,
    });
    expect(store.readSummary(TASK)).toMatchObject({
      revision: 2,
      text: 'Person view.',
      author: PERSON,
    });
    expect(store.listSummaryRevisions({ ...TASK, limit: 5 }).total).toBe(2);
  });

  test('a stale edit shows the current summary and saves over the revision shown', async () => {
    store.updateSummary({
      ...write(LEAD),
      text: 'Agent view.',
      baseRevision: 0,
    });
    renderPanel();
    const panel = await screen.findByTestId('task-memory-panel');
    fireEvent.click(await within(panel).findByRole('button', { name: 'Edit' }));
    // An agent rewrites it while the person is editing.
    store.updateSummary({
      ...write(LEAD),
      text: 'Agent, newer.',
      baseRevision: 1,
    });
    fireEvent.change(within(panel).getByRole('textbox'), {
      target: { value: 'Person view.' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    const alert = await within(panel).findByRole('alert');
    expect(alert.textContent).toContain(
      'Someone saved revision 2 while you were editing.',
    );
    expect(within(alert).getByText('Agent, newer.')).toBeTruthy();
    // Nothing was written by the refused save; the draft is kept.
    expect(store.readSummary(TASK)?.revision).toBe(2);
    expect(
      (within(panel).getByRole('textbox') as HTMLTextAreaElement).value,
    ).toBe('Person view.');
    fireEvent.click(
      within(panel).getByRole('button', { name: 'Save over revision 2' }),
    );
    await waitFor(() =>
      expect(store.readSummary(TASK)).toMatchObject({
        revision: 3,
        text: 'Person view.',
      }),
    );
    expect(
      requests.filter((r) => r.method === 'PUT').map((r) => r.body),
    ).toEqual([
      { text: 'Person view.', baseRevision: 1 },
      { text: 'Person view.', baseRevision: 2 },
    ]);
  });

  test('an over-cap summary is refused in place, before anything is sent', async () => {
    renderPanel();
    const panel = await screen.findByTestId('task-memory-panel');
    fireEvent.click(
      await within(panel).findByRole('button', { name: 'Write summary' }),
    );
    fireEvent.change(within(panel).getByRole('textbox'), {
      target: { value: 'x'.repeat(4001) },
    });
    expect(
      within(panel).getByText(
        /The summary is 4001 characters; the limit is 4000/,
      ),
    ).toBeTruthy();
    expect(
      (within(panel).getByRole('button', { name: 'Save' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(requests.some((r) => r.method === 'PUT')).toBe(false);
  });

  test.each([
    [TASK.taskCreatedAt, 1, true],
    [TASK.taskCreatedAt, 2, false],
    ['2026-10-01T00:00:00.000Z', 1, false],
  ] as const)(
    'Inbox link for Task created %s and question v%i focuses only its exact open request',
    async (createdAt, version, current) => {
      for (const key of ['scope', 'budget'])
        store.writeRecord({
          ...write(LEAD),
          write: {
            kind: 'question',
            key,
            text: key === 'scope' ? 'Ship the CLI?' : 'Raise the budget?',
          },
        });
      render(
        <QueryClientProvider client={new QueryClient()}>
          <TaskMemoryPanel
            taskId={TASK.taskId}
            target={{
              createdAt: TASK.taskCreatedAt,
              question: JSON.stringify([createdAt, 'scope', version]),
            }}
          />
        </QueryClientProvider>,
      );
      const request = (await screen.findByText('Ship the CLI?')).closest('li');
      if (current) {
        await waitFor(() => expect(document.activeElement).toBe(request));
        if (!request) throw new Error('Missing open question');
        fireEvent.click(
          within(request).getByRole('button', { name: 'Answer' }),
        );
        fireEvent.change(within(request).getByRole('textbox'), {
          target: { value: 'Yes' },
        });
        fireEvent.click(
          within(request).getByRole('button', { name: 'Send answer' }),
        );
        await screen.findByText('Answer: Yes');
        await screen.findByText('This question is answered.');
        // Whoever comes from the bell reads what was said.
        const said = screen.getByText('“Yes”').parentElement;
        // And who said it, by a name and never by an id.
        expect(said?.textContent).toMatch(/^“Yes”(A person|Station owner)$/);
        expect(screen.queryByText(/changed or closed/)).toBeNull();
        expect(
          store.listOpenQuestions(TASK).map(({ record }) => record.key),
        ).toEqual(['budget']);
      } else {
        await screen.findByText(/That question changed or closed/);
        expect(document.activeElement?.closest('li')).toBeNull();
        expect(requests.some((request) => request.method !== 'GET')).toBe(
          false,
        );
      }
    },
  );

  test('Answer writes the answer, and the question leaves the open list', async () => {
    store.writeRecord({
      ...write(LEAD),
      write: { kind: 'question', key: 'scope', text: 'Ship the CLI too?' },
    });
    renderPanel();
    const panel = await screen.findByTestId('task-memory-panel');
    const open = await within(panel).findByRole('region', {
      name: /^Open questions/,
    });
    fireEvent.click(
      await within(open).findByRole('button', { name: 'Answer' }),
    );
    fireEvent.change(within(open).getByRole('textbox'), {
      target: { value: 'No.' },
    });
    fireEvent.click(
      within(open).getByRole('checkbox', {
        name: 'Include this answer in new Task sessions',
      }),
    );
    fireEvent.click(within(open).getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(store.listOpenQuestions(TASK)).toEqual([]));
    expect(store.listRecords(TASK)).toMatchObject([
      {
        key: 'scope',
        state: 'answered',
        answer: 'No.',
        author: PERSON,
        keepInBrief: true,
      },
    ]);
    await within(panel).findByText('Nothing is waiting on a person');
    expect(within(panel).getByText('Answer: No.')).toBeTruthy();
  });

  test('an automation’s question offers its choices, not a free-text answer, and a choice posts to the run (#5869)', async () => {
    askAutomationQuestion();
    answerRun = () =>
      Response.json({
        success: true,
        data: { runId: RUN, stepIndex: 0, choiceId: 'yes', next: 'continue' },
      });
    renderPanel(WAITING);
    const panel = await screen.findByTestId('task-memory-panel');
    const open = await within(panel).findByRole('region', {
      name: /^Open questions/,
    });
    await within(open).findByText('Open a pull request with the fix?');
    // No free-text answer for this record.
    expect(within(open).queryByRole('button', { name: 'Answer' })).toBeNull();
    expect(within(open).queryByRole('textbox')).toBeNull();
    expect(within(open).getByRole('button', { name: 'Leave it' })).toBeTruthy();
    fireEvent.click(within(open).getByRole('button', { name: 'Open it' }));
    await waitFor(() =>
      expect(requests).toContainEqual({
        method: 'POST',
        path: `/automations/runs/${RUN}/answer`,
        // The button answers the wait the Task read named, not just a choice.
        body: { waitId: WAIT, choiceId: 'yes' },
      }),
    );
    // Nothing was written to Task memory from here.
    expect(
      requests.some(({ path }) => path.endsWith('/room/memory/records')),
    ).toBe(false);
  });

  test('a refused choice says why and leaves the choices in place (#5869)', async () => {
    askAutomationQuestion();
    answerRun = () =>
      Response.json(
        {
          success: false,
          error: 'Changing Automations needs the operator, in person.',
          code: 'operator_required',
        },
        { status: 403 },
      );
    renderPanel(WAITING);
    const open = await screen.findByRole('region', { name: /^Open questions/ });
    fireEvent.click(
      await within(open).findByRole('button', { name: 'Open it' }),
    );
    expect((await within(open).findByRole('alert')).textContent).toBe(
      'Only the Station operator can answer this.',
    );
    expect(within(open).getByRole('button', { name: 'Open it' })).toBeTruthy();
  });

  test.each([
    [
      409,
      'not-waiting',
      'That run is not waiting for an answer.',
      'This run is no longer waiting.',
    ],
    [
      404,
      'automation_not_found',
      'No automation run with that id.',
      'This run no longer exists.',
    ],
    [
      409,
      'taken-over',
      'A person took over that run’s chat, so it no longer continues.',
      'A person took over this chat.',
    ],
  ])(
    'a choice the server refuses with %i %s says why, not "try again" (#5869)',
    async (status, code, error, shown) => {
      askAutomationQuestion();
      answerRun = () =>
        Response.json({ success: false, error, code }, { status });
      renderPanel(WAITING);
      const open = await screen.findByRole('region', {
        name: /^Open questions/,
      });
      fireEvent.click(
        await within(open).findByRole('button', { name: 'Leave it' }),
      );
      expect((await within(open).findByRole('alert')).textContent).toBe(shown);
    },
  );

  test('a recorded choice shows as answered and offers no buttons (#5869)', async () => {
    askAutomationQuestion();
    renderPanel({
      ...WAITING,
      question: { ...WAITING.question!, answeredChoiceId: 'yes' },
    });
    const open = await screen.findByRole('region', { name: /^Open questions/ });
    expect((await within(open).findByRole('status')).textContent).toBe(
      'Answered: Open it',
    );
    expect(within(open).queryByRole('button', { name: 'Open it' })).toBeNull();
  });

  test('an automation’s question with no waiting run offers nothing to press, and an ordinary question is unchanged (#5869)', async () => {
    askAutomationQuestion();
    store.writeRecord({
      ...write(LEAD),
      write: { kind: 'question', key: 'scope', text: 'Ship the CLI too?' },
    });
    renderPanel();
    const open = await screen.findByRole('region', { name: /^Open questions/ });
    await within(open).findByText('Open a pull request with the fix?');
    // One Answer button: the ordinary question's.
    expect(
      within(open).getAllByRole('button', { name: 'Answer' }),
    ).toHaveLength(1);
    expect(screen.queryByTestId('automation-step-choices')).toBeNull();
  });

  test('an ordinary question keyed like a step question keeps its free-text answer, even while a run waits (#5869)', async () => {
    store.writeRecord({
      ...write(LEAD),
      write: {
        kind: 'question',
        key: 'automation-step-1',
        text: 'Which branch should this target?',
      },
    });
    renderPanel(WAITING);
    const open = await screen.findByRole('region', { name: /^Open questions/ });
    await within(open).findByText('Which branch should this target?');
    // Its own Answer form, and none of the waiting run's buttons.
    expect(within(open).getByRole('button', { name: 'Answer' })).toBeTruthy();
    expect(screen.queryByTestId('automation-step-choices')).toBeNull();
    expect(within(open).queryByRole('button', { name: 'Open it' })).toBeNull();
  });

  test('only the question of the wait that is open now carries the buttons (#5869)', async () => {
    // A question the run wrote for an earlier wait is still open on the Task.
    askAutomationQuestion('c'.repeat(32));
    renderPanel(WAITING);
    const open = await screen.findByRole('region', { name: /^Open questions/ });
    await within(open).findByText('Open a pull request with the fix?');
    expect(screen.queryByTestId('automation-step-choices')).toBeNull();
    expect(within(open).queryByRole('button', { name: 'Answer' })).toBeNull();
  });

  test('an older host accepts an ordinary answer using its strict record shape', async () => {
    legacyHost = true;
    store.writeRecord({
      ...write(LEAD),
      write: { kind: 'question', key: 'tier', text: 'Which tier?' },
    });
    renderPanel();
    const panel = await screen.findByTestId('task-memory-panel');
    fireEvent.click(
      await within(panel).findByRole('button', { name: 'Answer' }),
    );
    fireEvent.change(
      within(panel).getByRole('textbox', { name: 'Your answer' }),
      { target: { value: 'Warm.' } },
    );
    fireEvent.click(within(panel).getByRole('button', { name: 'Send answer' }));
    await within(panel).findByText('Answer: Warm.');
  });

  test('a replaced question keeps the draft until the person reviews the new wording', async () => {
    const replace = (text: string) =>
      store.writeRecord({
        ...write(LEAD),
        write: { kind: 'question', key: 'publish', text },
      });
    replace('Publish internally?');
    renderPanel();
    const panel = await screen.findByTestId('task-memory-panel');
    const open = await within(panel).findByRole('region', {
      name: /^Open questions/,
    });
    fireEvent.click(
      await within(open).findByRole('button', { name: 'Answer' }),
    );
    fireEvent.change(within(open).getByRole('textbox'), {
      target: { value: 'Yes.' },
    });
    fireEvent.click(within(open).getByRole('checkbox'));
    replace('Publish publicly?');
    fireEvent.click(within(open).getByRole('button', { name: 'Send answer' }));
    await within(open).findByText('Publish publicly?');
    expect(store.listRecords(TASK)).toMatchObject([
      { state: 'open', version: 2 },
    ]);
    expect(
      (within(open).getByRole('textbox') as HTMLTextAreaElement).value,
    ).toBe('Yes.');
    expect(
      (
        within(open).getByRole('button', {
          name: 'Send answer',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(
      within(open).getByRole('button', { name: 'Use revised question' }),
    );
    fireEvent.change(within(open).getByRole('textbox'), {
      target: { value: 'No.' },
    });
    fireEvent.click(within(open).getByRole('button', { name: 'Send answer' }));
    await within(panel).findByText('Answer: No.');
    expect(store.listRecords(TASK)).toMatchObject([
      {
        text: 'Publish publicly?',
        answer: 'No.',
        version: 3,
        keepInBrief: true,
      },
    ]);
  });

  test('with the steps preview off a waiting run’s question shows no choice buttons and no free-text answer (#5869)', async () => {
    previewFlags.on = new Set(['task-answer-handoff']);
    try {
      askAutomationQuestion();
      renderPanel(WAITING);
      const open = await screen.findByRole('region', {
        name: /^Open questions/,
      });
      await within(open).findByText('Open a pull request with the fix?');
      expect(screen.queryByTestId('automation-step-choices')).toBeNull();
      for (const name of ['Open it', 'Leave it', 'Answer', 'Send answer'])
        expect(within(open).queryByRole('button', { name })).toBeNull();
      expect(within(open).queryByRole('textbox')).toBeNull();
    } finally {
      previewFlags.on = new Set(['task-answer-handoff', 'automation-steps']);
    }
  });

  test('an answered question says who answered it, a Session included (F11a)', async () => {
    store.writeRecord({
      ...write(PERSON),
      write: { kind: 'question', key: 'tier', text: 'Which tier?' },
    });
    store.writeRecord({
      ...write(LEAD),
      write: { kind: 'question', key: 'tier', action: 'answer', text: 'Warm.' },
    });
    renderPanel();
    const panel = await screen.findByTestId('task-memory-panel');
    await within(panel).findByText('Answer: Warm.');
    const entry = within(panel)
      .getByText('Answer: Warm.')
      .closest('[data-testid="task-memory-record"]') as HTMLElement;
    const meta = entry.querySelector('.task-memory__meta')!.textContent ?? '';
    expect(meta).toMatch(/answered by\s*Harbor Helper/);
  });

  test('leaving with an unsaved summary edit asks first, and an untouched draft does not', async () => {
    store.updateSummary({
      ...write(LEAD),
      text: 'Agent view.',
      baseRevision: 0,
    });
    navigationStore.navigate('/task-memory-origin');
    renderPanel();
    const panel = await screen.findByTestId('task-memory-panel');
    fireEvent.click(await within(panel).findByRole('button', { name: 'Edit' }));
    // An open editor whose text matches the summary holds nothing to lose.
    act(() => navigationStore.navigate('/task-memory-untouched'));
    expect(window.location.pathname).toBe('/task-memory-untouched');
    expect(
      screen.queryByRole('dialog', { name: 'Unsaved Changes' }),
    ).toBeNull();

    fireEvent.change(within(panel).getByRole('textbox'), {
      target: { value: 'Half a thought' },
    });
    act(() => navigationStore.navigate('/task-memory-elsewhere'));
    const dialog = await screen.findByRole('dialog', {
      name: 'Unsaved Changes',
    });
    expect(window.location.pathname).toBe('/task-memory-untouched');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(window.location.pathname).toBe('/task-memory-untouched');
    expect(
      (within(panel).getByRole('textbox') as HTMLTextAreaElement).value,
    ).toBe('Half a thought');
  });

  test('a failed read says so with the shared error state and retries', async () => {
    const served = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementationOnce(async () =>
      Response.json(
        { success: false, error: 'Task memory is not running' },
        { status: 503 },
      ),
    );
    renderPanel();
    const panel = await screen.findByTestId('task-memory-panel');
    await within(panel).findByText('Couldn’t read the Task memory');
    vi.mocked(fetch).mockImplementation(served);
    fireEvent.click(within(panel).getByRole('button', { name: 'Retry' }));
    await within(panel).findByRole('button', { name: 'Write summary' });
  });
});
