import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  parseHostedTenantRegistry,
  sessionReadAuthorityFromRequest,
  tenantId,
} from '@kontourai/station-contracts/tenancy';
import {
  UNIFIED_SEARCH_V1,
  type UnifiedSearchMessagePageOutcome,
  type UnifiedSearchResponse,
} from '@kontourai/station-contracts/unified-search';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { createSearchRoutes } from '../../../routes/search.js';
import { requiredPairingScope } from '../../../security/pairing-route-scopes.js';
import { createAutomationChatHold } from '../../automation/automation-chat-hold.js';
import { EventBus } from '../../orchestration/event-bus.js';
import { EventStore } from '../../orchestration/event-store.js';
import { OrchestrationService } from '../../orchestration/orchestration-service.js';
import { TaskGraphService } from '../../projects/task-graph-service.js';
import type { LinkedPullRequestSearchSource } from '../linked-pull-request-search.js';
import { createRuntimeSearch } from '../runtime-search.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function fixture(
  hosted = false,
  options: {
    automationChatHold?: Parameters<
      typeof createSearchRoutes
    >[1]['automationChatHold'];
    logger?: Parameters<typeof createRuntimeSearch>[0]['logger'];
    memberCatalog?: {
      readable: { id: string; slug: string }[];
      hidden: { id: string; slug: string }[];
    };
    snapshots?: LinkedPullRequestSearchSource['snapshots'];
    sharedTaskIds?: () => readonly string[];
  } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'station-search-routes-'));
  const store = new EventStore(join(home, 'events.sqlite'));
  const graph = new TaskGraphService(home, {
    resolveProjectWorkspace: async () => '',
  });
  const orchestration = new OrchestrationService({
    requireTenantExecutionContext: () => hosted,
    validateRecoveredTenantExecutionContext: (context) =>
      context && ['alpha', 'beta'].includes(context.tenantId)
        ? context
        : undefined,
    eventStore: store,
    adoptionLedger: store.createAdoptionLedger(),
    eventBus: new EventBus(),
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    logger: { debug() {}, warn() {} },
  });
  if (hosted) {
    message('allowed', 'alpha', 'alpha');
    message('hidden', 'alpha', 'beta');
  }
  orchestration.initialize();
  await awaitSessionAttachmentSettled(orchestration);
  const createTasks = vi.spyOn(graph, 'createPersonalSearchReader');
  const createTranscripts = vi.spyOn(
    orchestration,
    'createIsolatedTranscriptSearch',
  );
  const search = createRuntimeSearch({
    stationId: 'environment-a',
    tasks: graph,
    transcripts: orchestration,
    ...(options.logger ? { logger: options.logger } : {}),
  });
  const tasks = createTasks.mock.results[0].value;
  let authority = sessionReadAuthorityFromRequest('user', undefined, undefined);
  let current = true;
  const projects = [
    { id: 'project-alpha', slug: 'alpha' },
    { id: 'project-alpha-site', slug: 'alpha-site' },
    { id: 'project-other', slug: 'other' },
  ];
  const app = new Hono().route(
    '/api/search',
    createSearchRoutes(search, {
      ...(options.automationChatHold
        ? { automationChatHold: options.automationChatHold }
        : {}),
      linkedPullRequests: () =>
        options.snapshots
          ? { history: store, orchestration, snapshots: options.snapshots }
          : undefined,
      readAuthorityForRequest: () => authority,
      isRequestPrincipalCurrent: () => current,
      usesOperatorProjectRules: async () => !options.memberCatalog,
      sharedTaskIds: async () =>
        options.sharedTaskIds?.() ?? graph.listTasks().map(({ id }) => id),
      listProjects: () =>
        options.memberCatalog
          ? [...options.memberCatalog.readable, ...options.memberCatalog.hidden]
          : projects,
      readableProjects: async () => options.memberCatalog?.readable ?? projects,
    }),
  );
  cleanup.push(async () => {
    await search.close();
    await orchestration.shutdown();
    await expect.poll(() => store.close().kind).toBe('closed');
    rmSync(home, { recursive: true, force: true });
  });
  const request = (body: unknown, path = '') =>
    app.request(`/api/search${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  function message(threadId: string, projectSlug: string, tenant?: string) {
    if (tenant)
      store.upsertSession({
        controlMode: 'read-only-attached',
        provider: 'claude',
        threadId,
        status: 'ready',
        createdAt: '2026-09-03T00:00:00Z',
        updatedAt: '2026-09-03T00:00:00Z',
        tenantExecutionContext: {
          tenantId: tenantId(tenant),
          source: 'session',
        },
      });
    store.appendEvent({
      eventId: `${threadId}:start`,
      provider: 'claude',
      threadId,
      sessionId: threadId,
      createdAt: '2026-09-03T00:00:00Z',
      method: 'session.started',
      metadata: { userId: 'user', projectSlug },
    });
    store.appendEvent({
      eventId: `${threadId}:exact`,
      provider: 'claude',
      threadId,
      turnId: `${threadId}:turn`,
      createdAt: '2026-09-03T00:00:01Z',
      method: 'turn.started',
      prompt: 'cobalt evidence',
    });
  }
  return {
    databasePath: join(home, 'events.sqlite'),
    orchestration,
    graph,
    store,
    search,
    tasks,
    createTasks,
    createTranscripts,
    request,
    message,
    setCurrent(value: boolean) {
      current = value;
    },
    hosted(tenant: string) {
      authority = sessionReadAuthorityFromRequest(
        'user',
        { tenantId: tenantId(tenant) },
        parseHostedTenantRegistry({
          schemaVersion: 1,
          tenants: [{ id: tenantId(tenant), authority: `${tenant}.test` }],
        }),
      );
    },
  };
}
const query = { version: UNIFIED_SEARCH_V1, query: 'cobalt' };
const pageReply = async (response: Response) =>
  (await readJson<{ data: UnifiedSearchMessagePageOutcome }>(response)).data;
describe('runtime search HTTP composition', () => {
  test('linked PR search reads one authorized batch beyond the first inventory page and respects project and result limits', async () => {
    const snapshots = vi.fn<LinkedPullRequestSearchSource['snapshots']>(
      (ids) =>
        new Map(
          ids
            .filter((id) => id.startsWith('associated'))
            .map((id) => [
              id,
              [
                {
                  ref: '5593',
                  host: 'github.com',
                  repository: { owner: 'org', name: 'repo' },
                  provider: 'github',
                  source: 'task-declared',
                  observedAt: '2026-09-03T00:00:00Z',
                  status: {
                    state: 'current',
                    title: 'Pin Actions dependencies',
                    pullRequestState: 'MERGED',
                    checks: 'failing',
                  },
                },
              ],
            ]),
        ),
    );
    const f = await fixture(false, { snapshots });
    function record(threadId: string, projectSlug: string) {
      f.store.upsertSession({
        provider: 'claude',
        threadId,
        status: 'ready',
        createdAt: '2026-09-03T00:00:00Z',
        updatedAt: '2026-09-03T00:00:01Z',
      });
      f.message(threadId, projectSlug);
    }
    for (let i = 0; i < 105; i++) record('recent-' + i, 'alpha');
    record('associated', 'alpha');
    record('associated-other', 'alpha-site');
    record('associated-denied', 'alpha');
    expect(
      f.store.listConversationHistoryPage({ ownerUserId: 'user', limit: 500 })
        .records,
    ).toHaveLength(108);
    expect(f.store.readConversationProjectSlug('associated')).toBe('alpha');
    const mayRead = f.orchestration.canUserReadConversation.bind(
      f.orchestration,
    );
    vi.spyOn(f.orchestration, 'canUserReadConversation').mockImplementation(
      (id, authority) => id !== 'associated-denied' && mayRead(id, authority),
    );
    const search = async (text: string, kinds = ['session']) => {
      const response = await f.request({
        ...query,
        query: text,
        filters: { kinds, projectId: 'project-alpha' },
      });
      expect(response.status).toBe(200);
      return (await readJson<{ data: UnifiedSearchResponse }>(response)).data;
    };
    for (const text of [
      '5593',
      'dependencies PIN',
      'https://github.com/org/repo/pull/5593',
    ]) {
      snapshots.mockClear();
      expect(await search(text)).toMatchObject({
        state: 'complete',
        results: [
          {
            kind: 'session',
            id: 'associated',
            scope: { projectId: 'alpha', sessionId: 'associated' },
            snippet: '#5593 Pin Actions dependencies · org/repo · Merged',
            openIntent: {
              kind: 'station-resource',
              resourceKind: 'session',
              resourceId: 'associated',
            },
          },
        ],
      });
      expect(snapshots).toHaveBeenCalledOnce();
      expect(snapshots.mock.calls[0]![0].slice(100)).toContain('associated');
      expect(snapshots.mock.calls[0]![0]).not.toContain('associated-other');
      expect(snapshots.mock.calls[0]![0]).not.toContain('associated-denied');
    }
    expect((await search('other/repo#5593')).results).toEqual([]);
    snapshots.mockClear();
    await search('5593', ['task', 'message']);
    expect(snapshots).not.toHaveBeenCalled();
    for (let i = 0; i < 9; i++) record('associated-' + i, 'alpha');
    const window = await search('#5593');
    expect(window.state).toBe('partial');
    expect(window.results).toHaveLength(8);
    snapshots.mockImplementation(() => {
      throw new Error('snapshot read failed');
    });
    const partial = await search('cobalt', ['message', 'session']);
    expect(partial.results.some((row) => row.kind === 'message')).toBe(true);
    expect(partial.sources).toContainEqual(
      expect.objectContaining({
        providerId: 'station.linked-pull-requests',
        state: 'unavailable',
      }),
    );
  });

  test('a linked PR result names its forge, so a client can call it a merge request (#4834)', async () => {
    const link = (provider: string, host: string) => ({
      ref: '5593',
      host,
      repository: { owner: 'org', name: 'repo' },
      provider,
      source: 'task-declared' as const,
      observedAt: '2026-09-03T00:00:00Z',
      status: {
        state: 'current' as const,
        title: 'Pin Actions dependencies',
        pullRequestState: 'OPEN',
      },
    });
    const f = await fixture(false, {
      snapshots: (ids) =>
        new Map(
          ids.map((id) => [
            id,
            [
              id === 'gitlab-chat'
                ? link('gitlab', 'gitlab.com')
                : link('github', 'github.com'),
            ],
          ]),
        ),
    });
    for (const threadId of ['github-chat', 'gitlab-chat']) {
      f.store.upsertSession({
        provider: 'claude',
        threadId,
        status: 'ready',
        createdAt: '2026-09-03T00:00:00Z',
        updatedAt: '2026-09-03T00:00:01Z',
      });
      f.message(threadId, 'alpha');
    }
    const body = {
      ...query,
      query: 'actions dependencies',
      filters: { kinds: ['session'], projectId: 'project-alpha' },
    };
    const answer = await f.request(body);
    expect(answer.status).toBe(200);
    const { data } = await readJson<{ data: UnifiedSearchResponse }>(answer);
    expect(
      Object.fromEntries(data.results.map((row) => [row.id, row.provider])),
    ).toEqual({ 'github-chat': 'github', 'gitlab-chat': 'gitlab' });
    expect(
      data.results.find((row) => row.id === 'gitlab-chat')?.snippet,
    ).toContain('!5593');
  });

  test('hosted search does not read the personal linked PR source', async () => {
    const snapshots = vi.fn(() => new Map());
    const f = await fixture(true, { snapshots });
    f.hosted('alpha');
    const response = await f.request({
      ...query,
      filters: { kinds: ['session'] },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { state: 'restricted', results: [] },
    });
    expect(snapshots).not.toHaveBeenCalled();
  });

  test('reads canonical exact message pages, never index text, and fences content changes', async () => {
    const f = await fixture();
    f.store.upsertSession({
      provider: 'claude',
      threadId: 'historical-a',
      status: 'ready',
      controlMode: 'read-only-attached',
      createdAt: '2026-09-03T00:00:00Z',
      updatedAt: '2026-09-03T00:00:00Z',
    });
    f.message('historical-a', 'alpha');
    f.store.reserveNextConversationSession({
      conversationId: 'historical-a',
      predecessorSessionId: 'historical-a',
      proposedSessionId: 'current-b',
      createdAt: '2026-09-04T00:00:00Z',
    });
    f.store.upsertSession({
      provider: 'claude',
      threadId: 'current-b',
      status: 'ready',
      controlMode: 'read-only-attached',
      createdAt: '2026-09-04T00:00:00Z',
      updatedAt: '2026-09-04T00:00:00Z',
    });
    f.message('current-b', 'alpha');
    expect(f.store.conversationSessions('historical-a').at(-1)?.sessionId).toBe(
      'current-b',
    );
    for (let index = 0; index < 30; index++)
      f.store.appendEvent({
        eventId: `later-${index}`,
        provider: 'claude',
        threadId: 'historical-a',
        turnId: `later-turn-${index}`,
        createdAt: new Date(Date.UTC(2026, 8, 4, 0, index)).toISOString(),
        method: 'turn.started',
        prompt: `Later message ${index}`,
      });
    expect(
      f.store
        .listEventWindowByTurn('historical-a', { turnLimit: 10 })
        .events.some((event) => event.payload.eventId === 'historical-a:exact'),
    ).toBe(false);
    const db = new DatabaseSync(f.databasePath);
    try {
      const text = `canonical A ${'cobalt '.repeat(1500)}`;
      db.prepare(
        "UPDATE orchestration_events SET payload = json_set(payload, '$.prompt', ?) WHERE id = ?",
      ).run(text, 'historical-a:exact');
      db.prepare(
        'UPDATE orchestration_message_search_v3 SET content = ? WHERE event_id = ?',
      ).run('POISONED INDEX TEXT', 'historical-a:exact');
      const locator = {
        sessionId: 'historical-a',
        matchedEventId: 'historical-a:exact',
      };
      const response = await f.request(locator, '/read-message');
      expect(response.status).toBe(200);
      const first = await pageReply(response);
      expect(first.state).toBe('available');
      if (first.state !== 'available')
        throw new Error('Expected an available message');
      expect(first.page.text).toBe(text.slice(0, 4096));
      expect(first.page.sessionId).toBe('historical-a');
      expect(first.page.matchedEventId).toBe('historical-a:exact');
      expect(first.page.assignedAgentId).toBeUndefined();
      expect(first.page.nextContinuation).toBeTypeOf('string');
      const next = await f.request(
        { ...locator, continuation: first.page.nextContinuation },
        '/read-message',
      );
      expect(await pageReply(next)).toMatchObject({
        page: { text: text.slice(4096, 8192) },
      });
      const foreign = await f.request(
        {
          sessionId: 'current-b',
          matchedEventId: 'current-b:exact',
          continuation: first.page.nextContinuation,
        },
        '/read-message',
      );
      expect((await pageReply(foreign)).state).toBe('unavailable');
      db.prepare(
        "UPDATE orchestration_events SET payload = json_set(payload, '$.prompt', ?) WHERE id = ?",
      ).run('changed canonical content', 'historical-a:exact');
      const changed = await f.request(
        { ...locator, continuation: first.page.nextContinuation },
        '/read-message',
      );
      expect((await pageReply(changed)).state).toBe('unavailable');
      f.setCurrent(false);
      expect((await f.request(locator, '/read-message')).status).toBe(503);
    } finally {
      db.close();
    }
  });

  test('exact message pages preserve tenant denial and bounded canonical reads', async () => {
    const f = await fixture(true);
    f.hosted('alpha');
    const request = (sessionId: string) =>
      f.request(
        { sessionId, matchedEventId: `${sessionId}:exact` },
        '/read-message',
      );
    expect(await pageReply(await request('hidden'))).toEqual({
      state: 'not-found',
    });
    const db = new DatabaseSync(f.databasePath);
    try {
      db.prepare(
        "UPDATE orchestration_events SET payload = json_set(payload, '$.prompt', ?) WHERE id = ?",
      ).run('x'.repeat(131073), 'allowed:exact');
      expect(await pageReply(await request('allowed'))).toEqual({
        state: 'unavailable',
      });
      db.prepare('DELETE FROM orchestration_events WHERE id = ?').run(
        'allowed:exact',
      );
      expect(await pageReply(await request('allowed'))).toEqual({
        state: 'not-found',
      });
    } finally {
      db.close();
    }
  });

  test('exact message pages project only genuine assigned Agent identity and canonical assistant output', async () => {
    const f = await fixture();
    f.message('owned', 'alpha');
    f.store.appendEvent({
      eventId: 'owned:output',
      provider: 'claude',
      threadId: 'owned',
      turnId: 'owned:turn',
      createdAt: '2026-09-03T00:00:02Z',
      method: 'turn.completed',
      outputText: 'Canonical assistant output',
    });
    const db = new DatabaseSync(f.databasePath);
    try {
      db.prepare(
        'UPDATE orchestration_conversation_history SET agent_slug = ? WHERE thread_id = ?',
      ).run('default', 'owned');
      const response = await f.request(
        { sessionId: 'owned', matchedEventId: 'owned:output' },
        '/read-message',
      );
      expect(await pageReply(response)).toMatchObject({
        state: 'available',
        page: {
          role: 'assistant',
          text: 'Canonical assistant output',
          assignedAgentId: 'station',
        },
      });
      db.prepare(
        'UPDATE orchestration_conversation_history SET agent_slug = NULL WHERE thread_id = ?',
      ).run('owned');
      const absent = await f.request(
        { sessionId: 'owned', matchedEventId: 'owned:output' },
        '/read-message',
      );
      const unassigned = await pageReply(absent);
      expect(unassigned.state).toBe('available');
      if (unassigned.state !== 'available')
        throw new Error('Expected an available message');
      expect(unassigned.page.assignedAgentId).toBeUndefined();
    } finally {
      db.close();
    }
  });

  test('reuses owner readers, filters project before limit, and resolves exact open points', async () => {
    const f = await fixture();
    await f.tasks.whenReady();
    const task = await f.graph.createTask({
      projectId: 'alpha',
      title: 'cobalt task',
      createdBy: 'user',
    });
    // Other Projects' Tasks and messages match the query too and must stay
    // out, including one whose slug starts with this Project's slug.
    await f.graph.createTask({
      projectId: 'other',
      title: 'cobalt task elsewhere',
      createdBy: 'user',
    });
    await f.graph.createTask({
      projectId: 'alpha-site',
      title: 'cobalt task in a longer slug',
      createdBy: 'user',
    });
    for (let index = 0; index < 12; index++)
      f.message(`other-${index}`, 'other');
    f.message('prefixed', 'alpha-site');
    f.message('wanted', 'alpha');
    expect(
      f.store.recordGeneratedConversationTitle(
        'wanted',
        'Receipt investigation',
      ),
    ).toBe(true);
    const response = await f.request({
      ...query,
      filters: { projectId: 'alpha' },
    });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const body = (await response.json()) as any;
    expect(body.data.state).toBe('complete');
    expect(body.data.results).toHaveLength(2);
    expect(
      body.data.results.find((row: any) => row.kind === 'message'),
    ).toMatchObject({
      title: 'Receipt investigation',
      scope: { sessionId: 'wanted' },
    });
    expect(
      body.data.results.every((row: any) => row.scope.projectId === 'alpha'),
    ).toBe(true);
    const opened = await f.request(
      {
        kind: 'session-message',
        sessionId: 'wanted',
        matchedEventId: 'wanted:exact',
      },
      '/resolve-open',
    );
    expect(await opened.json()).toMatchObject({
      data: {
        state: 'resolved',
        target: { sessionId: 'wanted', matchedEventId: 'wanted:exact' },
      },
    });
    const missing = await f.request(
      {
        kind: 'session-message',
        sessionId: 'wanted',
        matchedEventId: 'wanted:turn:user',
      },
      '/resolve-open',
    );
    expect(await missing.json()).toMatchObject({
      data: { state: 'not-found' },
    });
    expect(
      await (
        await f.request(
          { kind: 'task', projectId: 'wrong', taskId: task.id },
          '/resolve-open',
        )
      ).json(),
    ).toMatchObject({ data: { state: 'not-found' } });
    expect(f.createTasks).toHaveBeenCalledTimes(1);
    expect(f.createTranscripts).toHaveBeenCalledTimes(1);
  });
  test('Task search matches Project id and slug in both directions and preserves each stored open locator', async () => {
    const f = await fixture();
    const bySlug = await f.graph.createTask({
      projectId: 'alpha',
      title: 'cobalt by slug',
      createdBy: 'user',
    });
    const byId = await f.graph.createTask({
      projectId: 'project-alpha',
      title: 'cobalt by id',
      createdBy: 'user',
    });
    await f.graph.createTask({
      projectId: 'alpha-site',
      title: 'cobalt from a different Project',
      createdBy: 'user',
    });
    f.message('prefixed', 'alpha-site');
    f.message('wanted', 'alpha');
    for (const projectId of ['alpha', 'project-alpha']) {
      const response = await f.request({ ...query, filters: { projectId } });
      const wire = (await response.json()) as any;
      expect(wire.data.state).toBe('complete');
      expect(
        wire.data.results.map((row: any) => [row.kind, row.scope.projectId]),
      ).toEqual(
        expect.arrayContaining([
          ['task', 'alpha'],
          ['task', 'project-alpha'],
          ['message', 'alpha'],
        ]),
      );
      expect(wire.data.results).toHaveLength(3);
      for (const task of [bySlug, byId]) {
        const hit = wire.data.results.find((row: any) => row.id === task.id);
        const opened = await f.request(hit.openIntent, '/resolve-open');
        expect(await opened.json()).toMatchObject({
          data: {
            state: 'resolved',
            target: { projectId: task.projectId, taskId: task.id },
          },
        });
      }
    }
  });

  test('a member finds only Tasks that are shared, however many, and not one that stops being shared meanwhile', async () => {
    const project = { id: 'shared-id', slug: 'garden' };
    let shared: string[] = [];
    let stopping: string | undefined;
    const f = await fixture(false, {
      memberCatalog: { readable: [project], hidden: [] },
      sharedTaskIds: () => {
        const now = shared;
        shared = shared.filter((id) => id !== stopping);
        return now;
      },
    });
    const make = (title: string) =>
      f.graph.createTask({ projectId: project.id, title });
    const ask = async () => {
      const response = await f.request({ ...query, filters: undefined });
      const body = await readJson<{
        data?: { results: Array<{ id: string }> };
      }>(response);
      return [response.status, body.data?.results.map(({ id }) => id)];
    };
    const first = await make('cobalt shared');
    const second = await make('cobalt too');
    await make('cobalt draft');
    expect(await ask()).toEqual([200, []]);
    // More than any list of Projects may hold: the Tasks still turn up.
    shared = [
      ...Array.from({ length: 511 }, (_, index) => `elsewhere-${index}`),
      first.id,
      second.id,
    ];
    expect(shared).toHaveLength(513);
    const both = await ask();
    expect([both[0], [...(both[1] as string[])].sort()]).toEqual([
      200,
      [first.id, second.id].sort(),
    ]);
    // Only the one hit goes, not the answer.
    stopping = second.id;
    expect(await ask()).toEqual([200, [first.id]]);
  });

  test('a readable slug that shadows a hidden Project id cannot expose its Tasks', async () => {
    const shared = { id: 'shared-id', slug: 'hidden-id' };
    const hidden = { id: 'hidden-id', slug: 'hidden-project' };
    const f = await fixture(false, {
      memberCatalog: { readable: [shared], hidden: [hidden] },
    });
    const visibleTask = await f.graph.createTask({
      projectId: shared.id,
      title: 'cobalt shared',
    });
    const hiddenTask = await f.graph.createTask({
      projectId: hidden.id,
      title: 'cobalt private',
    });
    for (const filters of [
      { kinds: ['task'] },
      { kinds: ['task'], projectId: shared.id },
    ]) {
      const response = await f.request({ ...query, filters });
      const data = (
        await readJson<{ data: { results: Array<{ id: string }> } }>(response)
      ).data;
      expect(data.results.map(({ id }) => id)).toEqual([visibleTask.id]);
    }
    const refResponse = async (projectId: string) => {
      const response = await f.request({ ...query, filters: { projectId } });
      return [response.status, [...response.headers], await response.text()];
    };
    expect(await refResponse(shared.slug)).toEqual(
      await refResponse('missing'),
    );
    const open = (taskId: string) =>
      f.request(
        { kind: 'task', projectId: shared.slug, taskId },
        '/resolve-open',
      );
    expect(await (await open(hiddenTask.id)).text()).toBe(
      await (await open('missing')).text(),
    );
  });

  test('project search omits held messages for a paired Station and keeps them visible to a person', async () => {
    let peer = true;
    const f = await fixture(false, {
      automationChatHold: createAutomationChatHold({
        conversationForSession: () => undefined,
        conversationSessions: () => [],
        ruleStartFor: (sessionId) =>
          sessionId === 'held' ? { taskId: 'rule-task' } : undefined,
        peerStationRequest: () => peer,
      }),
    });
    f.message('held', 'alpha');
    f.message('ordinary', 'alpha');
    f.message('elsewhere', 'other');
    const sessions = async () => {
      const response = await f.request({
        ...query,
        filters: { projectId: 'project-alpha', kinds: ['message'] },
      });
      expect(response.status).toBe(200);
      const { data } = await readJson<{ data: UnifiedSearchResponse }>(
        response,
      );
      expect(data.state).toBe('complete');
      return data.results.map((hit) => hit.scope?.sessionId).sort();
    };

    expect(await sessions()).toEqual(['ordinary']);
    peer = false;
    expect(await sessions()).toEqual(['held', 'ordinary']);
  });

  test('an unknown projectId answers 400 project_not_found', async () => {
    const f = await fixture();
    const response = await f.request({
      ...query,
      filters: { projectId: 'missing' },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      success: false,
      error: 'Unknown project',
      code: 'project_not_found',
    });
  });

  test('a client-supplied filters.projectRefs is refused at the public route', async () => {
    const f = await fixture();
    const response = await f.request({
      ...query,
      filters: { projectRefs: ['alpha'] },
    });
    expect(response.status).toBe(400);
  });

  test('hosted composition never invokes Task search and excludes wrong tenant messages', async () => {
    const f = await fixture(true);
    f.hosted('alpha');
    const read = vi.spyOn(f.tasks.provider, 'search');
    const body = (await (await f.request(query)).json()) as any;
    expect(body.data.results.map((row: any) => row.scope.sessionId)).toEqual([
      'allowed',
    ]);
    expect(body.data.sources).toContainEqual(
      expect.objectContaining({
        providerId: 'station.tasks',
        state: 'restricted',
      }),
    );
    expect(read).not.toHaveBeenCalled();
    expect(
      await (
        await f.request(
          {
            kind: 'session-message',
            sessionId: 'hidden',
            matchedEventId: 'hidden:exact',
          },
          '/resolve-open',
        )
      ).json(),
    ).toMatchObject({ data: { state: 'not-found' } });
  });
  test('principal loss during worker read suppresses the entire response', async () => {
    const f = await fixture();
    f.message('wanted', 'alpha');
    const original = f.tasks.provider.search;
    const started = vi
      .spyOn(f.tasks.provider, 'search')
      .mockImplementation((request, signal) => {
        const pending = original(request, signal);
        f.setCurrent(false);
        return pending;
      });
    expect((await f.request(query)).status).toBe(503);
    expect(started).toHaveBeenCalledOnce();
  });
  test('closed schemas reject caller authority, owner, legacy anchors and oversized bodies', async () => {
    const f = await fixture();
    for (const extra of [
      { owner: 'anything' },
      { authority: { mode: 'personal' } },
      { filters: { tenantId: 'alpha' } },
    ])
      expect((await f.request({ ...query, ...extra })).status).toBe(400);
    expect(
      (
        await f.request(
          { kind: 'session-message', sessionId: 's', messageId: 'anchor' },
          '/resolve-open',
        )
      ).status,
    ).toBe(400);
    expect(
      (await f.request({ ...query, query: 'x'.repeat(13 * 1024) })).status,
    ).toBe(413);
  });
  test('shutdown fences future admission and retains pending Task closure for retry', async () => {
    const f = await fixture();
    const close = vi
      .spyOn(f.tasks, 'close')
      .mockResolvedValueOnce({ state: 'winding-down' });
    expect(await f.search.close()).toEqual({ state: 'winding-down' });
    expect(await (await f.request(query)).json()).toMatchObject({
      data: { state: 'unavailable', results: [] },
    });
    expect(await f.search.close()).toEqual({ state: 'closed' });
    expect(close).toHaveBeenCalledTimes(2);
  });
  test('failed-init retirement captures its exact Orchestration and remembers closed transcript custody while Tasks wait', async () => {
    const f = await fixture();
    const substituted = vi
      .spyOn(
        f.orchestration,
        'retireIsolatedTranscriptSearchAfterFailedInitialization',
      )
      .mockResolvedValue({ state: 'closed' });
    vi.spyOn(f.tasks, 'close').mockResolvedValueOnce({ state: 'winding-down' });
    expect(await f.search.retireAfterFailedInitialization()).toEqual({
      state: 'winding-down',
    });
    expect(substituted).not.toHaveBeenCalled();
    const successor = f.store.createIsolatedTranscriptReads();
    expect(await f.search.retireAfterFailedInitialization()).toEqual({
      state: 'closed',
    });
    expect(f.store.createIsolatedTranscriptReads()).toBe(successor);
    expect(successor.inspect().phase).toBe('idle');
  });

  test('read-shaped POSTs match Task read scope without authorizing future mutation paths', () => {
    expect(requiredPairingScope('POST', '/api/search')).toBe(
      requiredPairingScope('GET', '/api/tasks'),
    );
    expect(requiredPairingScope('POST', '/api/search/resolve-open')).toBe(
      'orchestration:read',
    );
    expect(requiredPairingScope('POST', '/api/search/read-message')).toBe(
      'orchestration:read',
    );
    expect(requiredPairingScope('DELETE', '/api/search')).toBe(
      'orchestration:operate',
    );
    expect(requiredPairingScope('POST', '/api/search/new-mutation')).toBe(
      'orchestration:operate',
    );
  });
});

/**
 * #2102: `unified-search-service.ts` takes its logger as a constructor input
 * and imports the seam type-only, because a value import of `utils/logger.js`
 * puts pino into the standalone Task-reader bundle that
 * `server-build-portability` builds and executes, where pino's dynamic
 * `require('node:os')` cannot resolve.
 *
 * That design has one failure mode worth a test of its own: an optional
 * dependency nobody passes. The preservation would then be real in the unit
 * suite and absent in the product, which is the shape this repository keeps
 * finding. So this drives the composition the runtime actually uses and
 * asserts the provider's failure reaches a logger through it.
 */
describe('the runtime composition gives unified search a logger', () => {
  /**
   * The context of the first recorded warning. A missing call throws here,
   * naming the real precondition, rather than surfacing as a TypeError on a
   * property read three lines later.
   */
  const recordedContext = (
    warn: ReturnType<typeof vi.fn>,
  ): Record<string, unknown> => {
    const call = warn.mock.calls[0];
    if (!call) throw new Error('no warning was recorded');
    return call[1] as Record<string, unknown>;
  };
  const recordedError = (warn: ReturnType<typeof vi.fn>): Error =>
    (recordedContext(warn) as { err: Error }).err;
  function readerFakes(searchOutcome: { state: string }) {
    const provider = {
      descriptor: {
        id: 'station.tasks',
        version: '1.0.0',
        owner: { kind: 'station' as const, stationId: 'environment-a' },
        kinds: ['task' as const],
      },
      search: async () => ({
        version: UNIFIED_SEARCH_V1,
        state: 'available' as const,
        results: [],
      }),
    };
    return {
      tasks: {
        createPersonalSearchReader: () => ({
          provider,
          whenReady: async () => {},
          close: async () => {},
          open: async () => ({ state: 'unavailable' }),
          inspect: () => ({}),
        }),
      },
      transcripts: {
        createIsolatedTranscriptSearch: () => ({
          whenReady: async () => {},
          close: async () => {},
          // The message provider in `runtime-search` throws
          // `Search unavailable` for any non-available read. That is a real
          // production path, and before #2102 the thrown error died in the
          // provider catch.
          search: async () => searchOutcome,
          open: async () => ({ state: 'unavailable' }),
          openSession: async () => ({ state: 'unavailable' }),
        }),
        retireIsolatedTranscriptSearchAfterFailedInitialization: () => {},
      },
    };
  }

  test('carries a provider throw out of the real composition', async () => {
    const warn = vi.fn();
    const fakes = readerFakes({ state: 'unavailable' });
    const search = createRuntimeSearch({
      stationId: 'environment-a',
      tasks: fakes.tasks as never,
      transcripts: fakes.transcripts as never,
      logger: { warn } as never,
    });

    const outcome = await search.search(
      { version: UNIFIED_SEARCH_V1, query: 'parser' },
      {
        authority: sessionReadAuthorityFromRequest(
          'user',
          undefined,
          undefined,
        ),
        current: () => true,
      },
    );

    expect(outcome).toMatchObject({
      sources: expect.arrayContaining([
        expect.objectContaining({
          providerId: 'station.messages',
          reason: 'provider-timeout-or-error',
        }),
      ]),
    });
    expect(warn.mock.calls.map((call) => call[0])).toEqual([
      'Unified search provider threw',
    ]);
    // A reader that reports no cause is itself a finding, and says so.
    expect(recordedError(warn).message).toBe(
      'Search unavailable: cause not recorded',
    );
    await search.close();
  });
});

/**
 * #2460: a `station.messages` refusal that finished well inside the provider
 * deadline logged only `Search unavailable`, because the cause was discarded
 * three times on the way up — the worker's query catch, the session read
 * gate's catch, and the runtime provider's generic rethrow. These drive the
 * REAL worker and orchestration composition, so dropping the cause at any of
 * those layers reddens a case here. The HTTP response must still carry only
 * the closed reason vocabulary.
 */
describe('a refused message read names its cause in the log, never the response (#2460)', () => {
  const providerThrew = (warn: ReturnType<typeof vi.fn>) => {
    const calls = warn.mock.calls.filter(
      (call) => call[0] === 'Unified search provider threw',
    );
    expect(calls).toHaveLength(1);
    const context = calls[0]![1] as { providerId: string; err: Error };
    expect(context.providerId).toBe('station.messages');
    return context.err.message;
  };
  async function searchResponse(f: Awaited<ReturnType<typeof fixture>>) {
    const response = await f.request(query);
    expect(response.status).toBe(200);
    const body = await response.text();
    const sources = (
      JSON.parse(body) as {
        data: {
          sources: Array<{
            providerId: string;
            state: string;
            reason?: string;
          }>;
        };
      }
    ).data.sources;
    expect(
      sources.find((row) => row.providerId === 'station.messages'),
    ).toEqual(
      expect.objectContaining({
        state: 'unavailable',
        reason: 'provider-timeout-or-error',
      }),
    );
    return body;
  }

  test('a worker SQLite query error names its class, SQLite code and errcode', async () => {
    const warn = vi.fn();
    const f = await fixture(false, { logger: { warn } as never });
    f.message('thread-a', 'alpha');
    // A schema change under the read-only worker: its next prepare fails with
    // a genuine non-BUSY SQLite error, the class the issue could not tell
    // apart from a worker exit.
    const db = new DatabaseSync(f.databasePath);
    try {
      db.exec(
        'ALTER TABLE provider_session_state RENAME TO provider_session_state_gone',
      );
    } finally {
      db.close();
    }

    const body = await searchResponse(f);

    const message = providerThrew(warn);
    expect(message).toMatch(
      /^Search unavailable: read-failed\(stage=during-read\) <- query-error\(name=Error code=ERR_SQLITE_ERROR errcode=1\)$/,
    );
    // The query's own text (which a SQLite message can quote) stays out.
    expect(message).not.toContain('provider_session_state');
    for (const leak of ['query-error', 'ERR_SQLITE_ERROR', 'read-failed'])
      expect(body).not.toContain(leak);
  });

  test('a closed session reader names the admission branch that refused', async () => {
    const warn = vi.fn();
    const f = await fixture(false, { logger: { warn } as never });
    f.message('thread-a', 'alpha');
    // The orchestration-owned transcript reader closes (e.g. retirement)
    // while the runtime search that holds it is still admitting requests.
    await f.createTranscripts.mock.results[0]!.value.close();

    const body = await searchResponse(f);

    expect(providerThrew(warn)).toBe(
      'Search unavailable: closed(stage=admission)',
    );
    expect(body).not.toContain('admission');
  });
});
