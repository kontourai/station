import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ATTENTION_SNOOZE_MAX_MS } from '@kontourai/station-contracts/attention';
import {
  type SessionReadAuthority,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { FileConversationAcknowledgementStore } from '../../../services/orchestration/conversation-acknowledgement-store.js';
import { ConversationWorkStateStore } from '../../../services/orchestration/conversation-work-state-store.js';
import { PluginLifecycleProposalService } from '../../../services/plugins/plugin-lifecycle-proposals.js';
import { AttentionProjectionService } from '../../../services/projects/attention-projection.js';
import { FileAttentionSnoozeStore } from '../../../services/projects/attention-snooze-store.js';
import { PersonalSnoozes } from '../../../services/projects/personal-snoozes.js';
import { createLogger } from '../../../utils/logger.js';
import { createAttentionRoutes } from '../attention.js';

const personalSnoozes = (home: string) =>
  new PersonalSnoozes(
    new ConversationWorkStateStore(home),
    new FileAttentionSnoozeStore(home),
  );

/** Nobody is told more than they may see unless the Station says who they are. */
const viewerWithoutRights = {
  mayDecidePairingRequests: false,
  isOperator: false,
  // The owner's answers default closed too when no predicate is wired.
  mayAnswerOwner: false,
  mayKeepWaitingTokens: false,
  automationsStandStillSince: expect.any(Function),
};
const standStillSaidTo = (viewer: {
  automationsStandStillSince: () => string | undefined;
}) => viewer.automationsStandStillSince();

describe('Attention Routes', () => {
  test('GET / returns the read-only attention projection', async () => {
    const list = vi.fn().mockResolvedValue({
      pendingCount: 1,
      items: [
        {
          id: 'review_pending:thread-1',
          kind: 'review_pending',
          title: 'Review pending',
          createdAt: '2026-07-23T12:00:00.000Z',
          updatedAt: '2026-07-23T12:00:00.000Z',
          openHref: '/sessions?session=thread-1',
          source: { threadId: 'thread-1' },
        },
      ],
    });
    const app = createAttentionRoutes({ list } as never);

    const response = await app.request('/');
    const body = await json(response);

    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: expect.objectContaining({ pendingCount: 1 }),
    });
    expect(list).toHaveBeenCalledOnce();
  });

  test('GET / counts the automations this person may see that need them', async () => {
    const list = vi.fn().mockResolvedValue({
      pendingCount: 0,
      items: [],
      needsYouCount: 0,
    });
    const job = (name: string, state: object) => ({
      name,
      provider: 'built-in',
      enabled: true,
      ...state,
    });
    const read = async (visibleAutomations: () => Promise<unknown[]>) =>
      (
        await json(
          await createAttentionRoutes({ list } as never, {
            visibleAutomations: visibleAutomations as never,
          }).request('/'),
        )
      ).data;
    const counted = await read(async () => [
      job('failed three times', { consecutiveFailures: 3 }),
      job('paused itself', {
        enabled: false,
        pausedItself: { at: '2026-12-23T10:00:00.000Z', failures: 5 },
      }),
      job('works', { consecutiveFailures: 0 }),
      job('failed, then turned off', {
        enabled: false,
        consecutiveFailures: 2,
      }),
      // Its runs are hidden from this person, so nothing says it failed.
      job('hidden runs', {}),
    ]);
    expect(counted.automationsNeedingYou).toBe(2);

    const unread = await read(async () => {
      throw new Error('schedule unavailable');
    });
    expect(unread).toEqual({ pendingCount: 0, items: [], needsYouCount: 0 });
  });

  test('#2323 S5 review M6: GET / tells the projection whether the viewer is the operator, and fails closed without a resolver', async () => {
    const list = vi.fn().mockResolvedValue({ pendingCount: 0, items: [] });
    await createAttentionRoutes({ list } as never, {
      viewerIsOperator: () => true,
    }).request('/');
    await createAttentionRoutes({ list } as never, {
      viewerIsOperator: () => false,
    }).request('/');
    await createAttentionRoutes({ list } as never).request('/');
    expect(list.mock.calls.map((call) => call[1]?.isOperator)).toEqual([
      true,
      false,
      false,
    ]);
  });

  test('POST /:id/ack acknowledges a session-failed item', async () => {
    const acknowledge = vi.fn().mockResolvedValue(true);
    const app = createAttentionRoutes({
      list: vi.fn(),
      acknowledge,
    } as never);

    const response = await app.request('/session-failed:thread-1/ack', {
      method: 'POST',
    });
    const body = await json(response);

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true });
    expect(acknowledge).toHaveBeenCalledWith(
      'session-failed:thread-1',
      undefined,
      undefined,
      viewerWithoutRights,
    );
    expect(standStillSaidTo(acknowledge.mock.calls[0]?.[3])).toBeUndefined();
  });

  /**
   * Contract pin (#890 review). The SDK's `acknowledgeAttentionItem` treats a
   * 404 carrying THIS EXACT message as a no-op — the item left the projection
   * between render and click, which is not a failure worth reporting — while
   * letting every other 404 propagate. That discrimination is only sound while
   * the message is stable, and nothing else pins it, so changing the string
   * below without updating `packages/sdk/src/query-domains/attention.ts` must
   * fail here rather than silently turn benign staleness back into a rendered
   * error in the user's inbox.
   */
  test('the 404 body carries the exact message the SDK discriminates on', async () => {
    const app = createAttentionRoutes({
      list: vi.fn(),
      acknowledge: vi.fn().mockResolvedValue(false),
    } as never);

    const response = await app.request('/no-such-item/ack', { method: 'POST' });

    expect(response.status).toBe(404);
    expect(await json(response)).toEqual({
      success: false,
      error: 'Attention item is not acknowledgeable',
    });
  });

  test('threads request authority through both session-derived reads and acknowledgement', async () => {
    const authority = sessionReadAuthorityFromRequest(
      'alpha',
      undefined,
      undefined,
    );
    const list = vi.fn().mockResolvedValue({ pendingCount: 0, items: [] });
    const acknowledge = vi.fn().mockResolvedValue(true);
    const app = createAttentionRoutes({ list, acknowledge } as never, {
      readAuthorityForRequest: () => authority,
    });

    await app.request('/');
    await app.request('/session-failed:alpha/ack', { method: 'POST' });

    // The second argument arrived with #765 D5 (`viewerCanDecide` is derived
    // from the request principal, and defaults closed when no predicate is
    // wired). Asserted explicitly rather than relaxed to `expect.anything()`:
    // the fail-closed `false` is the security-relevant half of this call.
    expect(list).toHaveBeenCalledWith(authority, viewerWithoutRights);
    expect(standStillSaidTo(list.mock.calls[0]?.[1])).toBeUndefined();
    expect(acknowledge).toHaveBeenCalledWith(
      'session-failed:alpha',
      authority,
      undefined,
      viewerWithoutRights,
    );
    expect(standStillSaidTo(acknowledge.mock.calls[0]?.[3])).toBeUndefined();
  });
});

describe('attention snooze HTTP routes with real projection and persistence', () => {
  const tempDir = trackTempDirs();
  const now = Date.parse('2026-10-28T12:00:00.000Z');
  const until = new Date(now + 3_600_000).toISOString();
  // The requirement is dated when the projection notices it.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  async function fixture(enabled = true) {
    const home = tempDir('attention-snooze-http-');
    const registry = new FeaturePreviewRegistry(
      home,
      createLogger({ name: 'snooze-http' }),
    );
    const preview = registry.bind({
      id: 'attention-snooze',
      label: 'Attention snooze',
      description: 'Test',
    });
    if (enabled) await registry.setEnabled('attention-snooze', true);
    const projection = new AttentionProjectionService(
      { list: () => [] } as never,
      { listSessionReadModel: async () => [] } as never,
      { getRunConsole: async () => ({ gates: [] }) } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => ({
        agentSlug: 'station',
        agentName: 'Station',
        reason: 'Configure a connection',
      }),
      undefined,
      undefined,
      undefined,
      undefined,
      { store: personalSnoozes(home), preview, now: () => now },
    );
    const app = new Hono();
    app.route(
      '/api/attention',
      createAttentionRoutes(projection, {
        readAuthorityForRequest: (request) =>
          sessionReadAuthorityFromRequest(
            request.headers.get('x-test-user') ?? 'human:alpha',
            undefined,
            undefined,
          ),
      }),
    );
    const initial = await json(await app.request('/api/attention'));
    const id = initial.data.items[0].id;
    const path = `/api/attention/${encodeURIComponent(id)}/snooze`;
    return {
      app,
      path,
      id,
      registry,
      home,
      version: initial.data.items[0].updatedAt,
    };
  }

  test('POST returns the active deadline; request authority scopes reads and idempotent DELETE', async () => {
    const { app, path, id, home } = await fixture();
    const response = await app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ until, version: '2999-01-01T00:00:00Z' }),
    });
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({
      success: true,
      data: { snoozedUntil: until },
    });
    expect(
      JSON.parse(
        readFileSync(join(home, 'conversation-work-state.json'), 'utf8'),
      ).snoozes['human:alpha'],
    ).toEqual({
      [`inbox:${id}`]: { until: Date.parse(until), at: now, revision: 1 },
    });
    expect(
      (await json(await app.request('/api/attention'))).data,
    ).toMatchObject({ pendingCount: 0, items: [{ id, snoozedUntil: until }] });
    expect(
      (
        await json(
          await app.request('/api/attention', {
            headers: { 'x-test-user': 'human:beta' },
          }),
        )
      ).data.pendingCount,
    ).toBe(1);
    expect(
      (
        await app.request(path, {
          method: 'DELETE',
          headers: { 'x-test-user': 'human:beta' },
        })
      ).status,
    ).toBe(200);
    expect(
      (await json(await app.request('/api/attention'))).data.pendingCount,
    ).toBe(0);
    for (let i = 0; i < 2; i++) {
      const deleted = await app.request(path, { method: 'DELETE' });
      expect(deleted.status).toBe(200);
      expect(await json(deleted)).toEqual({ success: true });
    }
    const restored = (await json(await app.request('/api/attention'))).data;
    expect(restored.pendingCount).toBe(1);
    expect(restored.items[0]).not.toHaveProperty('snoozedUntil');
    expect(
      (await app.request('/api/attention/missing/snooze', { method: 'DELETE' }))
        .status,
    ).toBe(200);
  });

  test.each([
    ['past', new Date(now - 1).toISOString(), 'future'],
    ['now', new Date(now).toISOString(), 'future'],
    [
      'max plus one',
      new Date(now + ATTENTION_SNOOZE_MAX_MS + 1).toISOString(),
      '30 days',
    ],
    ['malformed', 'tomorrow', 'ISO timestamp'],
    ['invalid calendar date', '2026-11-31T12:00:00Z', 'ISO timestamp'],
    ['without timezone', '2026-10-29T12:00:00', 'ISO timestamp'],
    ['wrong type', 123, 'ISO timestamp'],
    ['missing', undefined, 'ISO timestamp'],
  ])(
    'rejects %s with 400 and leaves pending unchanged',
    async (_label, value, error) => {
      const { app, path } = await fixture();
      const response = await app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ until: value }),
      });
      expect(response.status).toBe(400);
      expect(await json(response)).toMatchObject({
        success: false,
        error: expect.stringContaining(error),
      });
      expect(
        (await json(await app.request('/api/attention'))).data.pendingCount,
      ).toBe(1);
    },
  );

  test('accepts exactly 30 days and refuses an unknown item', async () => {
    const { app, path } = await fixture();
    expect(
      (
        await app.request(path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            until: new Date(now + ATTENTION_SNOOZE_MAX_MS).toISOString(),
          }),
        })
      ).status,
    ).toBe(200);
    const response = await app.request('/api/attention/missing/snooze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ until }),
    });
    expect(response.status).toBe(404);
    expect(await json(response)).toEqual({
      success: false,
      error: 'Attention item not found',
    });
  });

  test('normalizes an ISO timestamp with an offset to UTC', async () => {
    const { app, path } = await fixture();
    const response = await app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ until: '2026-10-28T09:00:00-04:00' }),
    });
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({
      success: true,
      data: { snoozedUntil: until },
    });
  });

  test('malformed JSON is a 400, never a successful snooze', async () => {
    const { app, path } = await fixture();
    expect(
      (await app.request(path, { method: 'POST', body: '{' })).status,
    ).toBe(400);
  });

  test('the off preview refuses both mutations and changes live after composition', async () => {
    const { app, path, registry, home } = await fixture(false);
    for (const method of ['POST', 'DELETE']) {
      const response = await app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({ until }) : undefined,
      });
      expect(response.status).toBe(404);
      expect(await json(response)).toMatchObject({
        success: false,
        code: 'feature_preview_disabled',
        previewId: 'attention-snooze',
      });
    }
    expect(existsSync(join(home, 'attention-snoozes.json'))).toBe(false);
    await registry.setEnabled('attention-snooze', true);
    expect(
      (
        await app.request(path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ until }),
        })
      ).status,
    ).toBe(200);
  });
});

describe('revision-bound Inbox completion and viewer counts', () => {
  const tempDir = trackTempDirs();

  test('Needs you total and Project counts include only the viewer’s pending decisions', async () => {
    const home = tempDir('inbox-count-');
    const readerId = 'human:device:inbox-reader';
    const operatorId = 'human:local:operator';
    const version = '2026-11-16T09:00:00.000Z';
    const now = Date.parse(version);
    const later = '2026-11-16T10:00:00.000Z';
    const registry = new FeaturePreviewRegistry(
      home,
      createLogger({ name: 'inbox-count' }),
    );
    const preview = registry.bind({
      id: 'attention-snooze',
      label: 'Attention snooze',
      description: 'Hold a request.',
    });
    await registry.setEnabled('attention-snooze', true);
    const plugins = new PluginLifecycleProposalService(home);
    await plugins.propose({
      kind: 'update',
      pluginName: 'example',
      rationale: 'Fixture update',
      author: { principal: 'agent' },
    });
    const sessions = [
      {
        threadId: 'project-question',
        lifecycleState: 'needs_input',
        projectSlug: 'public',
      },
      { threadId: 'projectless-question', lifecycleState: 'needs_input' },
      {
        threadId: 'private-question',
        lifecycleState: 'needs_input',
        projectSlug: 'private',
      },
      {
        threadId: 'earlier-review',
        lifecycleState: 'review_pending',
        projectSlug: 'public',
      },
      {
        threadId: 'deferred-question',
        lifecycleState: 'needs_input',
        projectSlug: 'public',
      },
      {
        threadId: 'failed-chat',
        lifecycleState: 'failed',
        projectSlug: 'public',
      },
    ].map((session) => ({
      ...session,
      provider: 'codex',
      createdAt: version,
      updatedAt: version,
      answerability: { answerable: true },
    }));
    const acks = new FileConversationAcknowledgementStore(home);
    const projection = new AttentionProjectionService(
      { list: () => [] } as never,
      {
        listSessionReadModel: async (authority: SessionReadAuthority) =>
          sessions.filter(
            (session) =>
              session.projectSlug !== 'private' ||
              authority.userId === operatorId,
          ),
        readSessionFlowRun: async () => null,
        readSession: async (threadId: string) => ({
          events: threadId.endsWith('question')
            ? [
                {
                  method: 'request.opened',
                  eventId: `opening-${threadId}`,
                  provider: 'codex',
                  createdAt: version,
                  threadId,
                  requestId: 'question',
                  requestType: 'input',
                  title: 'Fixture question',
                },
              ]
            : [],
        }),
      } as never,
      { getRunConsole: async () => ({ gates: [] }) } as never,
      undefined,
      acks,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      plugins,
      undefined,
      { store: personalSnoozes(home), preview, now: () => now },
    );
    const app = createAttentionRoutes(projection, {
      readAuthorityForRequest: (request) =>
        sessionReadAuthorityFromRequest(
          request.headers.get('x-test-user') ?? readerId,
          undefined,
          undefined,
        ),
      viewerIsOperator: (c) => c.req.header('x-test-user') === operatorId,
    });

    const snooze = await app.request('/needs_input:deferred-question/snooze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ until: later }),
    });
    expect(snooze.status).toBe(200);
    const acknowledged = await app.request(
      '/review_pending:earlier-review/ack',
      {
        method: 'POST',
      },
    );
    expect(acknowledged.status).toBe(200);
    const reader = (await json(await app.request('/'))).data;
    expect(reader).toMatchObject({
      // Two questions and the failed chat.
      needsYouCount: 3,
      pendingCount: 3,
      items: expect.arrayContaining([
        expect.objectContaining({
          id: 'needs_input:project-question',
          requestInstanceId: 'event:opening-project-question',
          projectSlug: 'public',
        }),
        expect.objectContaining({ id: 'needs_input:projectless-question' }),
        expect.objectContaining({
          id: 'needs_input:deferred-question',
          requestInstanceId: 'event:opening-deferred-question',
          snoozedUntil: later,
        }),
        expect.objectContaining({
          id: 'review_pending:earlier-review',
          acknowledgedAt: expect.any(String),
        }),
        expect.objectContaining({ id: 'session-failed:failed-chat' }),
      ]),
    });
    expect(reader.needsYouCountByProject).toEqual({ public: 2 });
    const readerIds = reader.items.map((row: { id: string }) => row.id);
    expect(readerIds).toHaveLength(5);
    expect(readerIds).not.toContain('needs_input:private-question');
    expect(JSON.stringify(reader)).not.toContain('opening-private-question');
    const operator = (
      await json(
        await app.request('/', {
          headers: { 'x-test-user': operatorId },
        }),
      )
    ).data;
    expect(operator.needsYouCount).toBe(7);
    expect(operator.needsYouCountByProject).toEqual({ public: 4, private: 1 });
    expect(operator.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'needs_input:private-question',
          requestInstanceId: 'event:opening-private-question',
          projectSlug: 'private',
        }),
        expect.objectContaining({ kind: 'plugin-lifecycle-proposal' }),
      ]),
    );
  });

  test('a replacement failed turn in the same chat survives completing an older update', async () => {
    const createdAt = '2026-11-16T09:00:00.000Z';
    let failure = {
      updatedAt: createdAt,
      blockedReason: 'First report timed out',
    };
    const projection = new AttentionProjectionService(
      { list: () => [] } as never,
      {
        listSessionReadModel: async (authority: SessionReadAuthority) =>
          authority.userId === 'report-reader'
            ? [
                {
                  threadId: 'digest-chat',
                  provider: 'codex',
                  lifecycleState: 'failed',
                  displayTitle: 'Shared report chat',
                  answerability: { answerable: true },
                  createdAt,
                  ...failure,
                },
              ]
            : [],
        readSession: async () => ({ events: [] }),
      } as never,
      { getRunConsole: async () => ({ gates: [] }) } as never,
      undefined,
      new FileConversationAcknowledgementStore(tempDir('inbox-completion-')),
    );
    const app = createAttentionRoutes(projection, {
      readAuthorityForRequest: (request) =>
        sessionReadAuthorityFromRequest(
          request.headers.get('x-test-user') ?? 'report-reader',
          undefined,
          undefined,
        ),
    });
    const initial = (await json(await app.request('/'))).data;
    expect(initial).toMatchObject({
      pendingCount: 1,
      needsYouCount: 1,
      items: [
        expect.objectContaining({
          title: 'Shared report chat',
          body: 'First report timed out',
        }),
      ],
    });
    expect(
      (
        await json(
          await app.request('/', {
            headers: { 'x-test-user': 'other-reader' },
          }),
        )
      ).data,
    ).toMatchObject({ items: [], needsYouCount: 0 });
    const id = initial.items[0].id;
    const complete = async (revision: string) => {
      const response = await app.request(
        `/${encodeURIComponent(id)}/ack-version?version=${encodeURIComponent(revision)}`,
        { method: 'POST' },
      );
      expect(response.status).toBe(200);
      return (await json(response)).data.saved;
    };
    failure = {
      updatedAt: '2026-11-16T10:00:00.000Z',
      blockedReason: 'Second report failed',
    };
    expect(await complete(initial.items[0].updatedAt)).toBe(false);
    expect((await json(await app.request('/'))).data).toMatchObject({
      pendingCount: 1,
      items: [{ id, body: 'Second report failed' }],
    });
    expect(await complete(failure.updatedAt)).toBe(true);
    expect((await json(await app.request('/'))).data.pendingCount).toBe(0);
  });
});
