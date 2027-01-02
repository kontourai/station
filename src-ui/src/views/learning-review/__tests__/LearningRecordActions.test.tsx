/** @vitest-environment jsdom */
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import {
  activatedLearningProjection,
  evidence,
  proposal,
  scope,
} from '../../../../../src-server/__test-utils__/learning-review-fixture.js';
import { createProjectLearningReviewRoutes } from '../../../../../src-server/routes/projects/learning-review-routes.js';
import {
  type LearningLifecycleOwnerPort,
  LearningReviewService,
} from '../../../../../src-server/services/learning-review/learning-review-service.js';
import { MessageRating } from '../../../components/chat/message-bubble/MessageRating';
import { TaskLearningPanel } from '../../task-workspace/TaskLearningPanel';
import { LearningReviewPanel } from '../LearningReviewPanel';

const data = vi.hoisted(() => ({
  authority: {
    apiBase: 'http://source.test',
    authorityKey: 'operator',
    isCurrent: () => true,
  },
  ratings: [] as unknown[],
  lessons: {
    version: 'fixture',
    taskId: 'task-one',
    offered: true,
    projectSlug: 'demo',
    stores: [{ rootId: 'store', displayName: 'Project store' }],
    candidates: [
      {
        knowledgeRecordId: 'raw-candidate',
        record: {
          kind: 'decision',
          key: 'evidence',
          version: 3,
          text: 'Standing decision',
          state: 'active',
          importance: 'standing',
        },
        review: { state: 'open' },
      },
    ],
  },
}));
vi.mock('@kontourai/station-sdk', () => ({
  useTaskLearningQuery: () => ({ data: data.lessons, isLoading: false }),
  usePromoteTaskLearningMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useDismissTaskLearningMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useFeedbackRatingsQuery: () => ({ data: data.ratings }),
  useSaveFeedbackRatingMutation: () => ({ mutateAsync: vi.fn() }),
  useDeleteFeedbackRatingMutation: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(['learning-lifecycle-review']),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => data.authority,
}));
vi.mock('../../../contexts/ProjectsContext', () => ({
  useScopedProjectQuery: () => ({ data: { id: 'project-id' } }),
}));
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  data.ratings.length = 0;
  vi.unstubAllGlobals();
});
function fixture(active = false) {
  const snapshot = active ? activatedLearningProjection() : proposal;
  let allowed = true;
  const apply = vi.fn(
    async (
      intent: import('@kontourai/flow-agents/knowledge-learning-contract').KnowledgeLearningIntent,
    ) => ({
      ...proposal.receipts[0]!,
      id: 'new-receipt',
      learningId: intent.learningId,
      intentId: intent.intentId,
      revision: intent.expectedRevision + 1,
      action: intent.action,
    }),
  );
  const owner: LearningLifecycleOwnerPort = {
    version: 'knowledge.learning/v1',
    authority: 'knowledge-kit',
    get: async () => structuredClone(snapshot),
    list: async () => ({
      records: [structuredClone(snapshot)],
      coverage: 'complete',
    }),
    apply,
  };
  const resolve = vi.fn(async () => ({
    scope,
    supporting: [evidence],
    counter: [],
    conflicts: [],
    targets: proposal.record.proposal.targets,
  }));
  const service = new LearningReviewService(owner, resolve, async () => ({
    title: 'Canonical source title',
    text: 'Canonical source body',
  }));
  const app = new Hono().route(
    '/api/projects',
    createProjectLearningReviewRoutes({
      enabled: () => true,
      authorize: async () =>
        allowed ? { scope, service, isCurrent: () => allowed } : undefined,
    }),
  );
  setClientCredentialResolver(() => ({
    origin: data.authority.apiBase,
    requestAuthority: data.authority,
  }));
  const requests = vi.fn(async (url: string | Request, init?: RequestInit) =>
    app.request(String(url), init),
  );
  vi.stubGlobal('fetch', requests);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  return {
    client,
    apply,
    resolve,
    requests,
    revoke() {
      allowed = false;
    },
    restoreAccess() {
      allowed = true;
    },
  };
}

test('the existing Task lesson entry prepares and pins the actual record before its owner proposal, without manual identifiers', async () => {
  const context = fixture();
  render(
    <QueryClientProvider client={context.client}>
      <TaskLearningPanel
        taskId="task-one"
        projectId="project-id"
        projectSlug="demo"
        taskCreatedAt="2026-10-30T09:00:00.000Z"
        authority={data.authority}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Review as learning' }),
  );
  expect(
    await screen.findByRole('dialog', { name: 'Review as learning' }),
  ).toBeTruthy();
  expect(screen.queryByLabelText('Task ID')).toBeNull();
  expect(
    (screen.getByLabelText('Proposed instructions') as HTMLTextAreaElement)
      .value,
  ).toBe('Canonical source body');
  fireEvent.change(screen.getByLabelText('Expected effect'), {
    target: { value: 'Retain review evidence' },
  });
  fireEvent.change(screen.getByLabelText('Proposed instructions'), {
    target: { value: 'Check the source before approving.' },
  });
  expect(screen.queryByRole('button', { name: 'Propose to owner' })).toBeNull();
  const publish = screen.getByRole('checkbox', {
    name: 'Publish to Project members on activation',
  });
  expect((publish as HTMLInputElement).checked).toBe(false);
  fireEvent.click(publish);
  fireEvent.click(screen.getByRole('button', { name: 'Review proposal' }));
  expect(screen.getByText('task-one · decision · evidence · v3')).toBeTruthy();
  expect(
    screen.getByText('Source revision').nextElementSibling?.textContent,
  ).toBe(evidence.revision);
  expect(screen.getByText('demo · project-id')).toBeTruthy();
  expect(screen.getByText(/Only the Station operator/)).toBeTruthy();
  expect(
    screen.getByText(/access to this Project and the source/),
  ).toBeTruthy();
  expect(screen.getByText('Check the source before approving.')).toBeTruthy();
  expect(context.apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('Proposed instructions'), {
    target: { value: 'Check both sources before approving.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Review proposal' }));
  expect(screen.getByText('Check both sources before approving.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Propose to owner' }));
  await waitFor(() =>
    expect(context.apply).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'propose',
        proposal: expect.objectContaining({
          body: 'Check both sources before approving.',
          targets: [
            expect.objectContaining({
              kind: 'project-lesson',
              id: 'project-id',
            }),
          ],
          supporting: [evidence],
        }),
      }),
    ),
  );
  expect(context.resolve).toHaveBeenCalledWith(
    {
      kind: 'task-standing',
      taskId: 'task-one',
      taskCreatedAt: '2026-10-30T09:00:00.000Z',
      recordKind: 'decision',
      key: 'evidence',
      version: 3,
    },
    scope,
  );
});

test('a changed lesson revision refuses the reviewed draft and requires a fresh review', async () => {
  const context = fixture();
  render(
    <QueryClientProvider client={context.client}>
      <TaskLearningPanel
        taskId="task-one"
        projectId="project-id"
        projectSlug="demo"
        taskCreatedAt="2026-10-30T09:00:00.000Z"
        authority={data.authority}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Review as learning' }),
  );
  fireEvent.change(await screen.findByLabelText('Expected effect'), {
    target: { value: 'Fewer errors' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Review proposal' }));
  context.resolve.mockResolvedValue({
    scope,
    supporting: [{ ...evidence, revision: '4' }],
    counter: [],
    conflicts: [],
    targets: proposal.record.proposal.targets,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Propose to owner' }));
  await screen.findByText('Source version changed');
  expect(screen.queryByLabelText('Learning action')).toBeNull();
  expect(context.apply).not.toHaveBeenCalled();
  expect(screen.queryByText('Canonical source body')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Review as learning' }),
  );
  expect(
    (await screen.findByText('Source revision')).nextElementSibling
      ?.textContent,
  ).toBe('4');
});

test('reusing a Project slug cannot carry an open lesson draft to the replacement Project', async () => {
  const context = fixture();
  const panel = (projectId: string) => (
    <QueryClientProvider client={context.client}>
      <TaskLearningPanel
        taskId="task-one"
        projectId={projectId}
        projectSlug="demo"
        taskCreatedAt="2026-10-30T09:00:00.000Z"
        authority={data.authority}
      />
    </QueryClientProvider>
  );
  const view = render(panel('project-id'));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Review as learning' }),
  );
  fireEvent.change(await screen.findByLabelText('Expected effect'), {
    target: { value: 'Fewer errors' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Review proposal' }));
  expect(screen.getByText('Canonical source body')).toBeTruthy();
  view.rerender(panel('replacement'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText('Canonical source body')).toBeNull();
  expect(context.apply).not.toHaveBeenCalled();
});

test('a stored verified rating prepares only on click, and revoked refresh cannot reopen cached source content', async () => {
  const context = fixture();
  data.ratings.push({
    id: 'saved-rating',
    conversationId: 'conversation',
    messageIndex: 4,
    rating: 'thumbs_up',
    target: {
      conversationId: 'conversation',
      sessionId: 'session',
      turnId: 'turn',
      contentDigest: 'd'.repeat(64),
    },
  });
  render(
    <QueryClientProvider client={context.client}>
      <MessageRating
        conversationId="conversation"
        messageIndex={4}
        messagePreview="Response"
        agentSlug="agent"
        sessionId="session"
        turnId="turn"
        projectSlug="demo"
      />
    </QueryClientProvider>,
  );
  const review = await screen.findByRole('button', {
    name: 'Review as learning',
  });
  expect(context.requests).not.toHaveBeenCalled();
  expect(context.resolve).not.toHaveBeenCalled();
  fireEvent.click(review);
  expect(
    await screen.findByRole('dialog', { name: 'Review as learning' }),
  ).toBeTruthy();
  expect(
    context.requests.mock.calls.filter(([url]) =>
      String(url).endsWith('/source'),
    ),
  ).toHaveLength(1);
  fireEvent.click(
    screen.getByRole('button', { name: 'Close learning proposal' }),
  );
  context.revoke();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Review as learning' }),
  );
  const retry = await screen.findByRole('button', { name: 'Retry source' });
  expect(
    screen.queryByRole('dialog', { name: 'Review as learning' }),
  ).toBeNull();
  expect(context.apply).not.toHaveBeenCalled();
  expect(context.resolve).toHaveBeenCalledWith(
    {
      kind: 'rated-feedback',
      conversationId: 'conversation',
      turnId: 'turn',
      ratingId: 'saved-rating',
    },
    scope,
  );
  context.restoreAccess();
  fireEvent.click(retry);
  expect(
    await screen.findByRole('dialog', { name: 'Review as learning' }),
  ).toBeTruthy();
});

test('a later canonical Task record can be selected as an effect source through the same record entry', async () => {
  const context = fixture(true);
  render(
    <QueryClientProvider client={context.client}>
      <TaskLearningPanel
        taskId="task-one"
        projectId="project-id"
        projectSlug="demo"
        taskCreatedAt="2026-10-30T09:00:00.000Z"
        authority={data.authority}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Review as learning' }),
  );
  await screen.findByRole('dialog', { name: 'Review as learning' });
  fireEvent.change(screen.getByLabelText('Learning action'), {
    target: { value: 'effect' },
  });
  fireEvent.change(await screen.findByLabelText('Active learning'), {
    target: { value: 'learning-one' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Record observed effect' }),
  );
  await waitFor(() =>
    expect(context.apply).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'observe-effect',
        assessment: 'unresolved',
        evidence,
        expectedRevision: 4,
      }),
    ),
  );
});

test.each([
  ['proposal', 'mutation'],
  ['effect', 'mutation'],
  ['effect', 'index'],
  ['proposal', 'source'],
] as const)(
  'an observed %s %s refusal removes protected fields and prepared cache despite unchanged host authority',
  async (mode, operation) => {
    const context = fixture(mode === 'effect');
    render(
      <QueryClientProvider client={context.client}>
        <TaskLearningPanel
          taskId="task-one"
          projectId="project-id"
          projectSlug="demo"
          taskCreatedAt="2026-10-30T09:00:00.000Z"
          authority={data.authority}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review as learning' }),
    );
    await screen.findByRole('dialog', { name: 'Review as learning' });
    if (mode === 'effect') {
      fireEvent.change(screen.getByLabelText('Learning action'), {
        target: { value: 'effect' },
      });
      fireEvent.change(await screen.findByLabelText('Active learning'), {
        target: { value: 'learning-one' },
      });
      expect(screen.getByText('Canonical source body')).toBeTruthy();
    } else {
      expect(screen.getByDisplayValue('Canonical source body')).toBeTruthy();
      fireEvent.change(screen.getByLabelText('Expected effect'), {
        target: { value: 'Preserve source evidence' },
      });
    }
    context.revoke();
    if (operation === 'mutation') {
      if (mode === 'proposal')
        fireEvent.click(
          screen.getByRole('button', { name: 'Review proposal' }),
        );
      fireEvent.click(
        screen.getByRole('button', {
          name:
            mode === 'effect' ? 'Record observed effect' : 'Propose to owner',
        }),
      );
    } else {
      await act(async () => {
        if (operation === 'source') {
          const sources = context.client
            .getQueryCache()
            .getAll()
            .filter((query) => {
              const value = query.state.data;
              return (
                value !== null && typeof value === 'object' && 'body' in value
              );
            });
          expect(sources).toHaveLength(1);
          await expect(sources[0]!.fetch()).rejects.toMatchObject({
            status: 403,
          });
        } else {
          await expect(
            context.client.refetchQueries(
              {
                predicate(query) {
                  const value = query.state.data;
                  return (
                    value !== null &&
                    typeof value === 'object' &&
                    'items' in value
                  );
                },
              },
              { throwOnError: true },
            ),
          ).rejects.toMatchObject({ status: 403 });
        }
      });
    }
    await screen.findByText('Source access changed');
    expect(data.authority.isCurrent()).toBe(true);
    expect(screen.queryByText('Canonical source body')).toBeNull();
    expect(screen.queryByDisplayValue('Canonical source body')).toBeNull();
    expect(screen.queryByDisplayValue('Canonical source title')).toBeNull();
    expect(context.apply).not.toHaveBeenCalled();
    await waitFor(() => {
      for (const query of context.client
        .getQueryCache()
        .getAll()
        .filter((query) => query.queryKey[0] === 'learning-review'))
        expect(JSON.stringify(query.state.data ?? null)).not.toContain(
          'Canonical source body',
        );
    });
  },
);

test('only opening an operator record shows its decision reason and loss of access clears it', async () => {
  const context = fixture(true);
  render(
    <QueryClientProvider client={context.client}>
      <LearningReviewPanel
        slug="demo"
        projectId="project-id"
        authority={data.authority}
      />
    </QueryClientProvider>,
  );
  const row = await screen.findByRole('button', {
    name: /Keep evidence · approved/,
  });
  expect(screen.queryByText('Reviewed')).toBeNull();
  expect(context.requests).toHaveBeenCalledTimes(1);
  fireEvent.click(row);
  expect(await screen.findByText('Reviewed')).toBeTruthy();
  expect(screen.getByText('Decision reason')).toBeTruthy();
  expect(screen.getByText('Fewer lost receipts')).toBeTruthy();
  expect(row.getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(row);
  expect(screen.queryByText('Reviewed')).toBeNull();
  context.revoke();
  fireEvent.click(row);
  expect(screen.queryByText('Reviewed')).toBeNull();
  expect(await screen.findByText('Learning access changed')).toBeTruthy();
  expect(screen.queryByText('Reviewed')).toBeNull();
  await waitFor(() => {
    for (const query of context.client.getQueryCache().getAll())
      expect(JSON.stringify(query.state.data ?? null)).not.toContain(
        'Reviewed',
      );
  });
});

test.each(['decision', 'index', 'detail'] as const)(
  'an observed %s refusal clears protected owner rows and an open inspector until an authoritative read restores access',
  async (operation) => {
    const context = fixture();
    render(
      <QueryClientProvider client={context.client}>
        <LearningReviewPanel
          slug="demo"
          projectId="project-id"
          authority={data.authority}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: /Keep evidence/ }),
    );
    await screen.findByText('Proposed guidance');
    fireEvent.change(screen.getByLabelText('Action'), {
      target: { value: 'activate' },
    });
    if (operation !== 'decision') {
      fireEvent.click(
        screen.getAllByRole('button', { name: 'Inspect source' })[0]!,
      );
      await screen.findByRole('dialog', { name: 'Learning source' });
      await screen.findByText('Canonical source body');
    }
    context.revoke();
    if (operation === 'decision') {
      fireEvent.click(
        screen.getByRole('button', { name: 'Activate for Task briefs' }),
      );
    } else {
      await act(async () => {
        await expect(
          context.client.refetchQueries(
            {
              predicate(query) {
                const value = query.state.data;
                return (
                  value !== null &&
                  typeof value === 'object' &&
                  (operation === 'index'
                    ? 'items' in value
                    : 'id' in value && value.id === 'learning-one')
                );
              },
            },
            { throwOnError: true },
          ),
        ).rejects.toMatchObject({ status: 403 });
      });
    }
    await screen.findByText('Learning access changed');
    expect(
      screen.queryByRole('dialog', { name: 'Learning source' }),
    ).toBeNull();
    expect(screen.queryByText('Canonical source body')).toBeNull();
    await waitFor(() => {
      for (const query of context.client
        .getQueryCache()
        .getAll()
        .filter((query) => query.queryKey[0] === 'learning-review'))
        expect(JSON.stringify(query.state.data ?? null)).not.toContain(
          'Canonical source body',
        );
    });
    expect(screen.queryByText('Proposed guidance')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Project learning' })).toBeNull();
    expect(context.apply).not.toHaveBeenCalled();
    context.restoreAccess();
    fireEvent.click(screen.getByRole('button', { name: 'Check access' }));
    fireEvent.click(
      await screen.findByRole('button', { name: /Keep evidence/ }),
    );
    expect(await screen.findByText('Proposed guidance')).toBeTruthy();
  },
);

test('an initial unsupported-host source read retains update guidance without claiming that previously read access changed', async () => {
  const context = fixture();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ error: 'Not Found' }, { status: 404 })),
  );
  render(
    <QueryClientProvider client={context.client}>
      <TaskLearningPanel
        taskId="task-one"
        projectId="project-id"
        projectSlug="demo"
        taskCreatedAt="2026-10-30T09:00:00.000Z"
        authority={data.authority}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Review as learning' }),
  );
  expect(
    await screen.findByText(/Learning review is unsupported on this host/),
  ).toBeTruthy();
  expect(screen.queryByText('Source access changed')).toBeNull();
  expect(
    screen.queryByRole('dialog', { name: 'Review as learning' }),
  ).toBeNull();
});
