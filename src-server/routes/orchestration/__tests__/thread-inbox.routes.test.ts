import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import { turnPatchCommentContext } from '@kontourai/station-contracts/diff-comment';
import {
  type ConversationInboxEntry,
  FOREGROUND_MESSAGE_INDETERMINATE_CODE,
} from '@kontourai/station-contracts/orchestration';
import {
  ENGINE_SIGN_IN_REQUIRED_CODE,
  MODEL_NOT_ADVERTISED_CODE,
} from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import {
  INTERNAL_SESSION_READ_SCOPE,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { turnInterruptedContinueClientTurnId } from '@kontourai/station-shared/conversation-message';
import { TURN_INTERRUPTED_CONTINUE_PROMPT } from '@kontourai/station-shared/runtime-event-projection';
import { describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  ClientTurnInputConflictError,
  settledStartFailure,
} from '../../../providers/adapter-shape.js';
import { TurnPatchComments } from '../../../services/checkpoints/turn-patch-comments.js';
import { restartContinuationEntry } from '../../../services/orchestration/restart-continuation.js';
import { turnDedupKey } from '../../../services/orchestration/station-turn-dedup-bindings.js';
import { foregroundTurnSubmissionDigest } from '../../../services/orchestration/turn-submission-digest.js';
import { PullRequestFeedbackPoller } from '../../../services/pull-requests/pull-request-feedback-poller.js';
import { PullRequestFeedbackStore } from '../../../services/pull-requests/pull-request-feedback-store.js';

import {
  AGENT,
  CONVERSATION,
  createInboxHarness,
  eventually,
  OWNER,
  READ_ONLY_READER,
  READER,
  STRANGER,
} from './helpers/thread-inbox-harness.js';

describe('coordination wakes through the inbox harness', () => {
  const station = createInboxHarness();

  test('a settled coordinator receives one wake for each durable Session and PR transition after restart', async () => {
    const first = station({ birth: 'coordination-first' });
    const workers = ['settlement', 'approval', 'error'];
    for (const id of [CONVERSATION, ...workers]) {
      const launched = await first.send(`launch-${id}`, `Set up ${id}`, {
        conversationId: id,
      });
      expect(launched.status, await launched.clone().text()).toBe(200);
      await eventually(() =>
        expect(
          first.service.hasActiveTurn(
            first.service.currentConversationSessionId(id),
          ),
        ).toBe(false),
      );
    }
    const original = first.coordinate();
    original.delivery.stop();
    const send = (sessionId: string, extra: Record<string, unknown> = {}) =>
      original.control.request('/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          requestKey: `coordinate-${sessionId}`,
          mode: 'start',
          text: 'Verify the release',
          notifyOnSettle: true,
          notifyOnAttention: true,
          ...extra,
        }),
      });
    const forged = await send('settlement', {
      parentConversationId: 'other-parent',
    });
    expect(forged.status).toBe(400);

    const result = await send('settlement');
    expect(result.status, await result.clone().text()).toBe(200);
    first.adapter.holdTurns = true;
    const awaiting = await send('approval');
    expect(awaiting.status, await awaiting.clone().text()).toBe(200);
    const startedSend = z.object({
      data: z.object({ sessionId: z.string(), turnId: z.string() }),
    });
    const { data: approval } = startedSend.parse(await awaiting.json());
    const approvalInvocation = first.adapter.turns.at(-1)?.invocationId;
    const requested = {
      eventId: 'coordination-approval',
      method: 'request.opened' as const,
      provider: 'claude' as const,
      threadId: approval.sessionId,
      turnId: approval.turnId,
      invocationId: approvalInvocation,
      requestId: 'approval-to-verify',
      requestType: 'approval' as const,
      title: 'Approve the verification',
      createdAt: new Date().toISOString(),
    };
    first.adapter.events.push(requested);
    await eventually(() =>
      expect(
        first.store
          .listEvents(approval.sessionId)
          .some(({ payload }) => payload.eventId === requested.eventId),
      ).toBe(true),
    );

    const failed = await send('error');
    expect(failed.status, await failed.clone().text()).toBe(200);
    const { data: broken } = startedSend.parse(await failed.json());
    const errorInvocation = first.adapter.turns.at(-1)?.invocationId;
    first.adapter.events.push({
      eventId: 'coordination-engine-error',
      method: 'runtime.error',
      provider: 'claude',
      threadId: broken.sessionId,
      turnId: broken.turnId,
      invocationId: errorInvocation,
      severity: 'error',
      code: 'fixture-engine-error',
      message: 'Engine lost its connection',
      createdAt: new Date().toISOString(),
    });
    await eventually(() =>
      expect(
        first.store
          .listEvents(broken.sessionId)
          .some(
            ({ payload }) => payload.eventId === 'coordination-engine-error',
          ),
      ).toBe(true),
    );

    const identity = {
      provider: 'github',
      host: 'github.com',
      ref: '61',
      repository: { owner: 'acme', name: 'release' },
    };
    const prKey = 'github:github.com/acme/release#61';
    expect(
      original.delivery.watchPullRequest(
        {
          childConversationId: 'release-watch',
          taskId: prKey,
          parentConversationId: CONVERSATION,
          actor: { userId: OWNER, attribution: 'verified-bound' },
        },
        prKey,
        identity,
        {
          sourceConversationId: 'release-source',
          projectId: 'release-project',
        },
      ),
    ).toBe('armed');
    const second = station({ root: first.root, birth: 'coordination-second' });
    const restarted = second.coordinate();
    const observation = {
      identity,
      url: 'https://github.com/acme/release/pull/61',
      state: 'MERGED' as const,
      draft: false,
      headSha: 'a'.repeat(40),
      baseSha: 'b'.repeat(40),
      headRefName: 'release',
      baseRefName: 'main',
      mergeable: 'unknown' as const,
      checks: [],
      checksTruncated: false,
      reviews: [],
      threads: [],
      threadsTotal: 0,
      observedAt: new Date().toISOString(),
    };
    const feedbackStore = new PullRequestFeedbackStore(
      join(second.root, 'pr-observations.sqlite'),
    );
    try {
      const poller = new PullRequestFeedbackPoller({
        enabled: () => true,
        store: () => feedbackStore,
        providers: () => [
          {
            id: 'github',
            canServeHost: () => true,
            getFeedbackObservation: async () => ({
              state: 'observed',
              observation,
            }),
          },
        ],
        session: () => ({ state: 'idle' }),
        lastTurnAt: () => undefined,
        delivery: () => undefined,
        statusWatches: () => restarted.delivery.watchedPullRequests(),
        observeStatus: (key, value) =>
          restarted.delivery.observePullRequest(key, value),
        logger: { warn: vi.fn() },
      });
      const poll = await poller.poll({
        now: Date.now(),
        signal: new AbortController().signal,
      });
      expect(poll.read).toBe(1);
      expect(feedbackStore.allClaims()).toEqual([]);
    } finally {
      feedbackStore.close();
    }
    await restarted.delivery.reconcile();
    await eventually(() => expect(second.prompts()).toHaveLength(4));
    await restarted.delivery.reconcile();
    expect(second.prompts()).toHaveLength(4);
    for (const expected of [
      'finished its turn',
      'Approve the verification',
      'failed',
      'acme/release #61 merged',
    ]) {
      expect(
        second.prompts().filter((prompt) => prompt.includes(expected)),
      ).toHaveLength(1);
    }
  });
});

describe('POST /chat whenBusy queue (#3568)', () => {
  // First, so that its folders go after the harness has closed its stores.
  const makeTempDir = trackTempDirs();
  const station = createInboxHarness();

  test.each(['queued', 'capacity'] as const)(
    'records the patch comment only after successful inbox placement (%s)',
    async (outcome) => {
      const home = makeTempDir('inbox-patch-comments-');
      const comments = new TurnPatchComments(home);
      const observation = {
        patch:
          'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+new\n',
        revision: 'a'.repeat(64),
      };
      const world = station({
        root: home,
        modelPerTurn: false,
        turnPatchComments: {
          store: comments,
          readPatch: async () => observation,
          requirePreview: () => {},
        },
      });
      const first = await world.send('first', 'read the file');
      expect(first.status, await first.clone().text()).toBe(200);
      world.adapter.holdTurns = true;
      const handoff = await world.send('handoff', 'continue with a new model', {
        target: {
          environment: { kind: 'current' },
          agent: AGENT,
          model: { override: 'claude-other-model' },
        },
      });
      expect(handoff.status, await handoff.clone().text()).toBe(200);
      expect(world.service.currentConversationSessionId(CONVERSATION)).not.toBe(
        CONVERSATION,
      );
      await eventually(() =>
        expect(world.inbox.mustQueue(CONVERSATION)).toBe(true),
      );
      const scope = {
        tenantId: null,
        threadId: CONVERSATION,
        turnId: 'reviewed-turn',
      };
      const comment = await comments.create(
        scope,
        observation,
        {
          revision: observation.revision,
          filePath: 'README.md',
          side: 'additions',
          lineNumber: 1,
          body: 'Clarify the heading.',
        },
        OWNER,
        () => true,
      );
      if (!comment) throw new Error('Expected stored patch comment');
      const key = 'patch-inbox-send';
      const submit = world.inbox.submit.bind(world.inbox);
      const beforePlacement = vi.fn(() => ({
        comment: comments.list(scope, observation.revision)[0],
        row: world.store.threadInboxStore().read(CONVERSATION, key),
      }));
      const placement = vi
        .spyOn(world.inbox, 'submit')
        .mockImplementationOnce((input) => {
          beforePlacement();
          return outcome === 'capacity' ? { outcome, limit: 1 } : submit(input);
        });
      const response = await world.send(
        key,
        `Please review.\n\n${turnPatchCommentContext(comment)}`,
        {
          whenBusy: 'queue',
        },
      );
      expect(placement).toHaveBeenCalledOnce();
      expect(beforePlacement.mock.results[0]?.value).toEqual({
        comment,
        row: undefined,
      });
      if (outcome === 'capacity') {
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
          code: 'conversation_inbox_full',
        });
        expect(
          world.store.threadInboxStore().read(CONVERSATION, key),
        ).toBeUndefined();
        expect(comments.list(scope, observation.revision)).toEqual([comment]);
      } else {
        expect(response.status, await response.clone().text()).toBe(202);
        expect(
          world.store.threadInboxStore().read(CONVERSATION, key),
        ).toMatchObject({ state: 'queued' });
        expect(comments.list(scope, observation.revision)).toEqual([
          { ...comment, sentWith: key },
        ]);
      }
    },
  );

  test.each(['same', 'changed', 'changed-during-placement'] as const)(
    'queues an implicit Station-managed folder and preserves its Session binding (%s)',
    async (head) => {
      const changed = head !== 'same';
      const world = station({ managedWorkspace: true });
      await world.busy();
      const current = world.service.currentConversationSessionId(CONVERSATION);
      const sent = await world.send('follow', 'then summarize', {
        whenBusy: 'queue',
      });
      expect(sent.status, await sent.clone().text()).toBe(202);
      expect(await sent.json()).toMatchObject({
        data: { entry: { state: 'queued', message: 'then summarize' } },
      });
      const row = world.store.threadInboxStore().read(CONVERSATION, 'follow');
      expect(JSON.parse(row!.payload)).toMatchObject({
        expectedInboxSessionId: current,
      });
      const anotherView = await world.listInbox(READER);
      expect(await anotherView.json()).toMatchObject({
        data: { entries: [{ state: 'queued', message: 'then summarize' }] },
      });
      expect(world.prompts()).toEqual(['read the file']);
      const replaceSession = () => {
        world.store.reserveNextConversationSession({
          conversationId: CONVERSATION,
          predecessorSessionId: current,
          proposedSessionId: `${CONVERSATION}:replacement`,
          createdAt: new Date().toISOString(),
        });
        expect(
          world.service.currentConversationSessionId(CONVERSATION),
        ).not.toBe(current);
      };
      const differentDirectory = await world.send(
        'other-folder',
        'send elsewhere',
        {
          whenBusy: 'queue',
          target: {
            environment: { kind: 'current' },
            agent: AGENT,
            workspace: { kind: 'directory', cwd: world.root },
          },
        },
      );
      expect(differentDirectory.status).toBeGreaterThanOrEqual(400);
      expect(
        world.store.threadInboxStore().read(CONVERSATION, 'other-folder'),
      ).toBeUndefined();
      let releasePlacement!: () => void;
      const placement = new Promise<void>((resolve) => {
        releasePlacement = resolve;
      });
      if (head === 'changed') replaceSession();
      if (head === 'changed-during-placement')
        world.inboxStartGate.wait = placement;
      world.adapter.holdTurns = false;
      world.adapter.complete();
      if (head === 'changed-during-placement') {
        try {
          await eventually(() =>
            expect(world.inboxStartGate.wait).toBeUndefined(),
          );
          replaceSession();
        } finally {
          releasePlacement();
        }
      }
      await eventually(() =>
        expect(
          world.store.threadInboxStore().read(CONVERSATION, 'follow'),
        ).toMatchObject({
          state: changed ? 'refused' : 'placed',
        }),
      );
      if (changed) {
        const retry = await world.send('follow', 'then summarize');
        expect(retry.status).toBe(409);
        expect(await retry.json()).toMatchObject({
          code: 'conversation_binding_changed',
        });
      }
      expect(world.prompts()).toEqual(
        changed ? ['read the file'] : ['read the file', 'then summarize'],
      );
    },
  );

  test('queues ordinary Send behind an automatic continuation still preparing its Session', async () => {
    const world = station();
    await world.busy();
    world.adapter.holdTurns = false;
    const predecessor =
      world.service.currentConversationSessionId(CONVERSATION);
    world.adapter.events.push({
      eventId: `${predecessor}:exit-for-wake`,
      provider: 'claude',
      threadId: predecessor,
      sessionId: predecessor,
      createdAt: new Date().toISOString(),
      method: 'session.exited',
      exitKind: 'error',
    } as CanonicalRuntimeEvent);
    await eventually(async () => {
      const detail = await world.service.readSession(
        predecessor,
        sessionReadAuthorityFromRequest(OWNER, undefined, undefined),
      );
      expect(detail?.session.status).toBe('closed');
    });
    let release!: () => void;
    world.adapter.prepareNextSession = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      expect(
        world.inbox.submit({
          conversationId: CONVERSATION,
          clientTurnId: 'houston-wake',
          payload: { message: 'Update from Station', actor: { userId: OWNER } },
        }).outcome,
      ).toBe('queued');
      await eventually(() => expect(world.adapter.starts).toHaveLength(2));
      const preparing =
        world.service.currentConversationSessionId(CONVERSATION);
      expect(preparing).not.toBe(predecessor);
      expect(world.service.isSessionStartUnderway(preparing)).toBe(true);
      const staleWorkspace = await world.send(
        'stale-workspace',
        'wrong folder',
        {
          whenBusy: 'queue',
          target: {
            environment: { kind: 'current' },
            agent: AGENT,
            workspace: { kind: 'directory', cwd: world.root },
          },
        },
      );
      expect(staleWorkspace.status).toBeGreaterThanOrEqual(400);
      expect(
        world.inbox.entry(CONVERSATION, 'stale-workspace'),
      ).toBeUndefined();

      const queued = await world.send('manual', 'while starting', {
        whenBusy: 'queue',
      });
      expect(queued.status, await queued.clone().text()).toBe(202);
      expect(await queued.json()).toMatchObject({
        data: { entry: { state: 'queued', clientTurnId: 'manual' } },
      });
      expect(world.prompts()).toEqual(['read the file']);
    } finally {
      release();
    }
    await eventually(() =>
      expect(world.inbox.entry(CONVERSATION, 'manual')?.state).toBe('sent'),
    );
    expect(world.prompts().map((prompt) => prompt.split('\n').at(-1))).toEqual([
      'read the file',
      'Update from Station',
      'while starting',
    ]);
    expect(
      (await world.send('manual', 'while starting', { whenBusy: 'queue' }))
        .status,
    ).toBe(200);
    expect(world.adapter.turns).toHaveLength(3);
  });

  test('the inbox read exposes the current session head for a steer submission', async () => {
    const world = station();
    await world.busy();
    const response = await world.listInbox();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { currentHead: world.inbox.currentHead(CONVERSATION) },
    });
  });

  test('the sender can edit, reorder and cancel held messages without changing the running turn', async () => {
    const world = station();
    await world.busy();
    const revised = 'First check the timeout.\nThen add coverage.';
    expect(
      (await world.send('first-held', 'old text', { whenBusy: 'queue' }))
        .status,
    ).toBe(202);
    expect(
      (await world.send('second-held', 'other text', { whenBusy: 'queue' }))
        .status,
    ).toBe(202);
    const update = (body: Record<string, string>) =>
      world.app.request(
        `/api/orchestration/conversations/${CONVERSATION}/inbox`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
    const edit = {
      kind: 'edit',
      key: 'first-held',
      previous: 'old text',
      message: revised,
    };
    // Somebody who may read the chat but is not its owner changes nothing
    // in it; READER is one of the owner's own ids, so it is the owner here.
    expect((await world.as(READ_ONLY_READER, () => update(edit))).status).toBe(
      409,
    );
    expect((await update(edit)).status).toBe(200);
    expect((await update(edit)).status).toBe(409);
    expect(
      (
        await update({
          kind: 'move',
          key: 'second-held',
          neighbor: 'first-held',
          direction: 'up',
        })
      ).status,
    ).toBe(200);
    expect(await (await world.listInbox()).json()).toMatchObject({
      data: {
        queueControls: true,
        entries: [
          { clientTurnId: 'second-held', position: 1, message: 'other text' },
          { clientTurnId: 'first-held', position: 2, message: revised },
        ],
      },
    });
    expect(
      (
        await update({
          kind: 'promote',
          key: 'b66c162c-88d9-43f1-827b-b728c2c79772',
          source: 'first-held',
          expectedTurn: world.inbox.currentSteerTarget(CONVERSATION)!,
          message: revised,
        })
      ).status,
    ).toBe(409);
    expect(world.inbox.entry(CONVERSATION, 'first-held')?.state).toBe('queued');
    expect((await world.cancel('second-held')).status).toBe(200);
    world.adapter.holdTurns = false;
    world.adapter.complete();
    await eventually(() =>
      expect(world.prompts()).toEqual(['read the file', revised]),
    );
  });

  test('blank inbox messages leave the key and queue available for a corrected submission', async () => {
    const world = station();
    await world.busy();
    const expectedHead = world.inbox.currentHead(CONVERSATION);
    const key = randomUUID();
    const submit = (body: Record<string, unknown>) =>
      world.app.request(
        `/api/orchestration/conversations/${encodeURIComponent(CONVERSATION)}/inbox`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key, message: ' \n\t ', ...body }),
        },
      );
    for (const body of [
      { kind: 'display' },
      { kind: 'steer', expectedHead },
      { kind: 'follow-up' },
      { kind: 'promote', source: 'source', expectedTurn: 'turn' },
      { kind: 'edit', previous: 'original' },
    ]) {
      expect((await submit(body)).status).toBe(400);
    }
    expect(world.inbox.list(CONVERSATION)).toEqual([]);
    const valid = { kind: 'follow-up', message: '  keep this spacing\n' };
    expect((await submit(valid)).status).toBe(202);
    expect((await submit(valid)).status).toBe(202);
    await world.inbox.idle();
    expect(world.inbox.list(CONVERSATION)).toMatchObject([
      { ...valid, state: 'queued' },
    ]);
    expect(world.adapter.turns).toHaveLength(1);
  });

  test('a phone the owner is asked about is told that it can’t change, move, remove or steer what others have waiting', async () => {
    const world = station();
    await world.busy();
    for (const key of ['one', 'two'])
      expect((await world.send(key, key, { whenBusy: 'queue' })).status).toBe(
        202,
      );
    const before = world.inbox.list(CONVERSATION);
    const held = vi.spyOn(world.inbox, 'heldToItsOwn').mockReturnValue(true);
    const inbox = `/api/orchestration/conversations/${CONVERSATION}/inbox`;
    const post = (body: object) =>
      world.app.request(inbox, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    for (const [touched, ask] of [
      [
        ['one'],
        () => post({ kind: 'edit', key: 'one', previous: 'one', message: 'x' }),
      ],
      [
        ['two', 'one'],
        () =>
          post({ kind: 'move', key: 'two', neighbor: 'one', direction: 'up' }),
      ],
      [
        ['one'],
        () =>
          post({
            kind: 'promote',
            key: '00000000-0000-4000-8000-000000000001',
            source: 'one',
            message: 'one',
            expectedTurn: 'turn',
          }),
      ],
      [['one'], () => world.app.request(`${inbox}/one`, { method: 'DELETE' })],
    ] as const) {
      held.mockClear();
      const answer = await ask();
      expect(answer.status).toBe(403);
      expect(await answer.json()).toEqual({
        success: false,
        code: 'device_waiting',
        error:
          'You can change this once the Station owner has confirmed this phone.',
      });
      expect(held.mock.calls[0]?.slice(0, 2)).toEqual([CONVERSATION, touched]);
    }
    expect(world.inbox.list(CONVERSATION)).toEqual(before);
  });

  test.each(['steer', 'follow-up'] as const)(
    '%s admission rejects a stale head and leaves the inbox empty',
    async (kind) => {
      const world = station();
      await world.busy();
      const current = world.service.currentConversationSessionId(CONVERSATION);
      const currentHead = world.inbox.currentHead(CONVERSATION);
      expect(currentHead).not.toBe(JSON.stringify([current, 0]));
      const response = await world.app.request(
        `/api/orchestration/conversations/${encodeURIComponent(CONVERSATION)}/inbox`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            kind,
            key: 'stale-steer',
            message: 'change direction',
            expectedHead: JSON.stringify([current, 0]),
          }),
        },
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: 'inbox_stale_head',
        currentHead,
      });
      expect(world.inbox.list(CONVERSATION)).toEqual([]);
    },
  );

  test.each([
    ['steer', 'currentHead'],
    ['steer', 'steerHead'],
    ['follow-up', 'currentHead'],
  ] as const)(
    '%s is recorded with its %s before any delivery',
    async (kind, headField) => {
      const world = station();
      await world.busy();
      const listing = await world.listInbox();
      expect(listing.status).toBe(200);
      const snapshot = (await listing.json()) as {
        data: Partial<Record<typeof headField, string>>;
      };
      const expectedHead = snapshot.data[headField];
      expect(expectedHead).toEqual(expect.any(String));
      const send = () =>
        world.app.request(
          `/api/orchestration/conversations/${encodeURIComponent(CONVERSATION)}/inbox`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              kind,
              key: 'steer-one',
              message: 'change direction',
              expectedHead,
            }),
          },
        );
      expect((await send()).status).toBe(202);
      expect((await send()).status).toBe(202);
      await world.inbox.idle();
      expect(world.inbox.list(CONVERSATION)).toMatchObject([
        { kind, state: 'queued', message: 'change direction' },
      ]);
      const stored = world.store
        .threadInboxStore()
        .read(CONVERSATION, 'steer-one');
      expect(JSON.parse(stored!.payload)).toMatchObject({ expectedHead });
      expect(world.adapter.turns).toHaveLength(1);
    },
  );

  test('a plain automatic replay can be held with its background admission class durable', async () => {
    const world = station();
    await world.busy();
    const response = await world.app.request(
      '/api/orchestration/chat/background',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          message: 'background held text',
          conversationId: CONVERSATION,
          clientTurnId: 'background-key',
          whenBusy: 'queue',
          target: { environment: { kind: 'current' }, agent: AGENT },
        }),
      },
    );
    expect(response.status).toBe(202);
    const entry = world.store
      .threadInboxStore()
      .read(CONVERSATION, 'background-key');
    expect(JSON.parse(entry!.payload)).toMatchObject({
      message: 'background held text',
      automaticBackground: true,
    });
    expect(world.prompts()).toEqual(['read the file']);
  });

  test('a typed steer receipt conflict is HTTP409 before inbox admission', async () => {
    const world = station();
    await world.busy();
    vi.spyOn(world.inbox, 'submitSteer').mockImplementation(() => {
      throw new ClientTurnInputConflictError();
    });
    const response = await world.app.request(
      `/api/orchestration/conversations/${CONVERSATION}/inbox`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'steer',
          key: 'conflict',
          message: 'different text',
          expectedHead: world.inbox.currentHead(CONVERSATION),
        }),
      },
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'client_turn_input_conflict',
    });
    expect(world.inbox.list(CONVERSATION)).toEqual([]);
  });

  test('a display entry is visible immediately to another reader without starting a turn', async () => {
    const world = station();
    await world.busy();
    const url = `/api/orchestration/conversations/${encodeURIComponent(CONVERSATION)}/inbox`;
    const request = () =>
      world.app.request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'display',
          key: 'display-one',
          message: 'visible note',
        }),
      });
    expect((await request()).status).toBe(202);
    expect((await request()).status).toBe(202);
    const read = await world.listInbox(READER);
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      data: {
        entries: [
          {
            kind: 'display',
            state: 'sent',
            message: 'visible note',
            ownedByCaller: false,
          },
        ],
      },
    });
    expect(await (await world.listInbox()).json()).toMatchObject({
      data: { entries: [{ ownedByCaller: true }] },
    });
    expect(world.adapter.turns).toHaveLength(1);
  });

  test.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])(
    '#3567: queue admission authorizes every materialized Session before mutation (readable=%s, known=%s)',
    async (readable, known) => {
      const world = station();
      expect((await world.send('queue-setup', 'setup')).status).toBe(200);
      const metadata = world.service.firstStartedMetadataOfThread(CONVERSATION);
      if (!metadata) throw new Error('Expected root execution binding');
      let predecessor = CONVERSATION;
      const middle = `${CONVERSATION}:queue-middle`;
      const current = `${CONVERSATION}:queue-current`;
      for (const id of [middle, current]) {
        const now = new Date().toISOString();
        world.store.reserveNextConversationSession({
          conversationId: CONVERSATION,
          predecessorSessionId: predecessor,
          proposedSessionId: id,
          createdAt: now,
        });
        world.store.upsertSession({
          provider: 'claude',
          threadId: id,
          status: 'ready',
          createdAt: now,
          updatedAt: now,
        });
        world.store.appendEvent({
          eventId: `${id}:started`,
          provider: 'claude',
          threadId: id,
          sessionId: id,
          createdAt: now,
          method: 'session.started',
          metadata: {
            ...metadata,
            conversationId: CONVERSATION,
            userId: id === middle && !readable ? STRANGER : OWNER,
          },
        });
        predecessor = id;
      }
      const authority = sessionReadAuthorityFromRequest(
        OWNER,
        undefined,
        undefined,
      );
      expect(world.service.canUserReadSession(CONVERSATION, authority)).toBe(
        true,
      );
      expect(world.service.canUserReadSession(current, authority)).toBe(true);
      expect(world.service.canUserReadSession(middle, authority)).toBe(
        readable,
      );
      if (known) {
        const claim = world.store.createTurnDeduplicator().claim({
          threadId: middle,
          clientTurnId: 'queue-key',
          inputDigest: foregroundTurnSubmissionDigest({
            message: 'original',
            target: { environment: { kind: 'current' }, agent: AGENT },
          }),
        });
        if (claim.kind !== 'owner') throw new Error('Expected original claim');
      }
      world.store.appendEvent({
        eventId: `${current}:busy`,
        provider: 'claude',
        threadId: current,
        turnId: 'engine-busy-turn',
        createdAt: new Date().toISOString(),
        method: 'turn.started',
        prompt: 'An engine turn already runs.',
      });
      expect(world.inbox.mustQueue(CONVERSATION)).toBe(true);
      const starts = world.adapter.starts.length;
      const answer = await world.send(
        'queue-key',
        readable ? 'original' : 'changed',
        { whenBusy: 'queue' },
      );
      const body = await answer.json();
      if (readable) {
        expect({ status: answer.status, body }).toMatchObject({
          status: 202,
          body: { data: { outcome: 'queued' } },
        });
        expect(world.inbox.list(CONVERSATION)).toMatchObject([
          { state: 'queued', message: 'original' },
        ]);
      } else {
        expect({ status: answer.status, body }).toMatchObject({
          status: 400,
          body: { error: 'The requested conversation is unavailable.' },
        });
        expect(world.inbox.list(CONVERSATION)).toEqual([]);
        expect(() =>
          world.inbox.submit({
            conversationId: CONVERSATION,
            clientTurnId: 'queue-key',
            payload: {
              message: 'changed',
              inputDigest: foregroundTurnSubmissionDigest({
                message: 'changed',
                target: { environment: { kind: 'current' }, agent: AGENT },
              }),
              actor: { userId: OWNER },
            },
          }),
        ).toThrow('The requested conversation is unavailable.');
        expect(world.inbox.list(CONVERSATION)).toEqual([]);
      }
      expect(world.adapter.starts).toHaveLength(starts);
      expect(world.adapter.turns).toHaveLength(1);
    },
  );

  test.each([
    'retained',
    'dead-invoked',
    'reclaimable',
    'legacy',
    'tombstone',
  ] as const)(
    '#3567: staged input checks authorized original proof before %s disposition or successor reservation',
    async (state) => {
      const first = station({
        birth: 'original-owner',
        stagedAttachments: true,
        modelPerTurn: false,
      });
      expect((await first.send('setup', 'setup')).status).toBe(200);
      const sessionId =
        first.service.currentConversationSessionId(CONVERSATION);
      const attachment = {
        kind: 'file' as const,
        name: 'note.txt',
        mimeType: 'text/plain' as const,
        size: 2,
        dataUrl: 'data:text/plain;base64,aGk=',
      };
      const original = {
        target: { environment: { kind: 'current' as const }, agent: AGENT },
        message: ' original ',
        attachments: [attachment],
      };
      if (state === 'tombstone') {
        first.store['db']
          .prepare(
            'INSERT INTO orchestration_turn_dedup_expired (dedup_key, expired_at) VALUES (?, ?)',
          )
          .run(turnDedupKey(sessionId, 'staged-key'), Date.now());
      } else {
        const claim = first.store.createTurnDeduplicator().claim({
          threadId: sessionId,
          clientTurnId: 'staged-key',
          ...(state === 'legacy'
            ? {}
            : { inputDigest: foregroundTurnSubmissionDigest(original) }),
        });
        if (claim.kind !== 'owner')
          throw new Error('Expected original pending owner');
        if (state === 'retained' || state === 'dead-invoked')
          claim.claim.beginInvocation();
        if (state === 'retained') claim.claim.retain();
      }
      if (state !== 'retained' && state !== 'tombstone') {
        first.adapter.events.push({
          eventId: `${sessionId}:staged-owner-exited`,
          provider: 'claude',
          threadId: sessionId,
          sessionId,
          createdAt: new Date().toISOString(),
          method: 'session.exited',
          exitKind: 'error',
        } as CanonicalRuntimeEvent);
        await eventually(() =>
          expect(
            first.store
              .listEvents(sessionId)
              .some((entry) => entry.payload.method === 'session.exited'),
          ).toBe(true),
        );
      }
      const world =
        state === 'retained' || state === 'tombstone'
          ? first
          : station({
              root: first.root,
              birth: 'replacement-owner',
              stagedAttachments: true,
              modelPerTurn: false,
            });
      const prepared = world.staging.prepare(
        { principalId: OWNER },
        {
          clientAttachmentId: 'staged-proof',
          kind: attachment.kind,
          name: attachment.name,
          mimeType: attachment.mimeType,
          size: attachment.size,
        },
      );
      const reference = world.staging.upload(
        prepared.stageId,
        prepared.uploadGrant,
        attachment.dataUrl,
      );
      const target = {
        ...original.target,
        model: { override: 'claude-other-model' },
      };
      const startsBefore = world.adapter.starts.length;
      if (state === 'retained') {
        const wrongOwner = await world.as(READER, () =>
          world.send('staged-key', 'original', {
            attachmentRefs: [reference],
            target,
          }),
        );
        expect(wrongOwner.status).toBe(400);
        expect(await wrongOwner.json()).toMatchObject({
          code: 'stage_forbidden',
        });
        expect(world.adapter.starts).toHaveLength(startsBefore);
      }
      const changed = await world.send('staged-key', 'original', {
        attachmentRefs: [reference],
        target,
      });
      const changedAnswer = {
        status: changed.status,
        body: await changed.json(),
      };
      if (state === 'legacy') {
        expect(changedAnswer.status).toBe(200);
        expect(world.adapter.turns).toHaveLength(1);
        expect(world.service.conversationSessionIds(CONVERSATION)).toHaveLength(
          2,
        );
        return;
      }
      expect(changedAnswer).toMatchObject({
        status: 409,
        body: {
          code:
            state === 'tombstone'
              ? 'foreground_message_indeterminate'
              : 'client_turn_input_conflict',
        },
      });
      expect(world.service.conversationSessionIds(CONVERSATION)).toHaveLength(
        1,
      );
      expect(world.adapter.starts).toHaveLength(startsBefore);
      expect(world.adapter.turns).toHaveLength(world === first ? 1 : 0);
      const matching = await world.send('staged-key', original.message, {
        attachmentRefs: [reference],
      });
      expect(matching.status, await matching.clone().text()).toBe(
        state === 'reclaimable' ? 200 : 409,
      );
      if (state !== 'reclaimable')
        expect(await matching.json()).toMatchObject({
          code: 'foreground_message_indeterminate',
        });
      expect([
        ...first.adapter.turns,
        ...(world === first ? [] : world.adapter.turns),
      ]).toHaveLength(state === 'reclaimable' ? 2 : 1);
    },
  );

  test.each([false, true])(
    '#3567: known input conflicts before conversation replay or busy queue acceptance (queue=%s)',
    async (queue) => {
      const world = station();
      if (queue) world.adapter.holdTurns = true;
      const first = await world.send('digest-key', ' original ');
      expect(first.status, await first.clone().text()).toBe(200);
      const firstTurn = (
        (await first.json()) as { data: { providerTurnId: string } }
      ).data.providerTurnId;
      const changed = await world.send(
        'digest-key',
        'original',
        queue ? { whenBusy: 'queue' } : {},
      );
      expect({
        status: changed.status,
        body: await changed.json(),
      }).toMatchObject({
        status: 409,
        body: { code: 'client_turn_input_conflict' },
      });
      expect(world.inbox.list(CONVERSATION)).toEqual([]);
      const replay = await world.send('digest-key', ' original ');
      expect({
        status: replay.status,
        body: await replay.json(),
      }).toMatchObject({
        status: 200,
        body: { data: { providerTurnId: firstTurn } },
      });
      expect(world.adapter.turns).toHaveLength(1);
      expect(world.service.conversationSessionIds(CONVERSATION)).toHaveLength(
        1,
      );
    },
  );

  test.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])(
    '#3567: a live retry of an owned queued intent conflicts or returns its existing FIFO entry (same=%s, continue=%s)',
    async (same, continuation) => {
      const world = station({ continueThroughExecutor: true });
      await world.busy();
      expect(
        (await world.send('follow', 'queued original', { whenBusy: 'queue' }))
          .status,
      ).toBe(202);
      world.inbox.stop();
      world.adapter.holdTurns = false;
      world.adapter.complete();
      await eventually(() =>
        expect(
          world.service.hasActiveTurn(
            world.service.currentConversationSessionId(CONVERSATION),
          ),
        ).toBe(false),
      );
      const retry = await (continuation ? world.continueSend : world.send)(
        'follow',
        same ? 'queued original' : 'different live input',
      );
      expect({ status: retry.status, body: await retry.json() }).toMatchObject(
        same
          ? {
              status: 202,
              body: {
                data: {
                  outcome: 'queued',
                  entry: {
                    clientTurnId: 'follow',
                    state: 'queued',
                    message: 'queued original',
                  },
                },
              },
            }
          : {
              status: 409,
              body: { code: 'client_turn_input_conflict' },
            },
      );
      expect(world.adapter.turns).toHaveLength(1);
      expect(world.inbox.list(CONVERSATION)).toMatchObject([
        { state: 'queued', message: 'queued original' },
      ]);
    },
  );

  test('#3567: legacy queued input remains unknown when first placed instead of receiving reconstructed proof', async () => {
    const world = station();
    await world.busy();
    expect(
      (
        await world.send('legacy-follow', 'legacy queued input', {
          whenBusy: 'queue',
        })
      ).status,
    ).toBe(202);
    const db = world.store['db'];
    const before = db
      .prepare('SELECT payload FROM monument_inbox_entries WHERE entry_key = ?')
      .get('legacy-follow') as { payload: string };
    const payload = JSON.parse(before.payload);
    delete payload.inputDigest;
    db.prepare(
      'UPDATE monument_inbox_entries SET payload = ? WHERE entry_key = ?',
    ).run(JSON.stringify(payload), 'legacy-follow');
    world.adapter.holdTurns = false;
    world.adapter.complete();
    await eventually(() =>
      expect(world.inbox.list(CONVERSATION)).toMatchObject([{ state: 'sent' }]),
    );
    const row = db
      .prepare(
        'SELECT input_digest FROM orchestration_turn_dedup WHERE dedup_key LIKE ?',
      )
      .get('%legacy-follow') as { input_digest: string | null };
    expect(row.input_digest).toBeNull();
    expect(world.prompts()).toEqual(['read the file', 'legacy queued input']);
  });

  test('#3567: a queued retry compares its original submitted identity before payload defaults discard empty context', async () => {
    const world = station();
    await world.busy();
    expect(
      (await world.send('follow', 'same message', { whenBusy: 'queue' }))
        .status,
    ).toBe(202);
    const changed = await world.send('follow', 'same message', {
      whenBusy: 'queue',
      ambientContext: '',
    });
    expect({
      status: changed.status,
      body: await changed.json(),
    }).toMatchObject({
      status: 409,
      body: { code: 'client_turn_input_conflict' },
    });
    expect(world.inbox.list(CONVERSATION)).toMatchObject([
      { message: 'same message', state: 'queued' },
    ]);
    expect(world.adapter.turns).toHaveLength(1);
  });

  /** The running turn's engine is killed for memory mid-command. */
  function killForMemory(world: ReturnType<typeof station>) {
    const turn = world.adapter.turns.at(-1)!;
    const turnId = `inbox-turn-${world.adapter.turns.length}`;
    const base = {
      provider: 'claude' as const,
      threadId: turn.threadId,
      createdAt: new Date().toISOString(),
    };
    for (const event of [
      {
        method: 'tool.started',
        turnId,
        itemId: 'build',
        toolCallId: 'build',
        toolName: 'shell_exec',
        arguments: { command: 'npm run build' },
      },
      {
        method: 'tool.completed',
        turnId,
        itemId: 'build',
        toolCallId: 'build',
        toolName: 'shell_exec',
        status: 'unresolved',
        output: 'No result was reported before the session ended.',
      },
      {
        method: 'runtime.error',
        turnId,
        severity: 'error',
        code: 'engine-memory-exhausted',
        message: 'Codex ran out of memory and was stopped.',
        details: {
          workload: {
            result: 'collected',
            memoryMaxBytes: 3072 * 1024 * 1024,
            oomKills: 1,
            unreportedOomKills: 1,
          },
        },
      },
      {
        method: 'session.exited',
        sessionId: turn.threadId,
        reason: 'memory-exhausted',
      },
    ])
      world.adapter.events.push({
        ...base,
        eventId: `${turnId}:${event.method}`,
        ...event,
      } as unknown as CanonicalRuntimeEvent);
    return turn.threadId;
  }

  test('Station continues a memory-killed turn on its own: one successor turn carrying the recovery note', async () => {
    const world = station({ memoryContinuation: 'automatic' });
    await world.busy();
    const dead = killForMemory(world);
    await eventually(() => expect(world.adapter.turns).toHaveLength(2));
    const continued = world.adapter.turns[1]!;
    expect(continued.threadId).not.toBe(dead);
    expect(continued.input).toContain('## Station recovery note');
    expect(continued.input).toContain('- `npm run build`');
    expect(continued.input).toContain('budget of 3072 MiB');
    expect(
      continued.input.endsWith('Continue the task from where it stopped.'),
    ).toBe(true);
    expect(continued.clientTurnId).toMatch(/^memory-continue-[0-9a-f]{40}$/);
    // And only once: a person's Continue now names the same turn.
    const person = await world.app.request(
      `/api/orchestration/conversations/${encodeURIComponent(CONVERSATION)}/memory-continuation`,
      { method: 'POST' },
    );
    // The owner's click after Station's own continuation is the same entry:
    // told it is already being continued, never a second turn.
    expect(person.status).toBe(409);
    expect(await person.json()).toMatchObject({
      code: 'memory_continuation_already_started',
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(world.adapter.turns).toHaveLength(2);
  });

  test("a person's Continue reaches the successor once, from any number of clicks; a stranger is refused", async () => {
    const world = station({ memoryContinuation: 'manual' });
    await world.busy();
    killForMemory(world);
    const post = (who: string) =>
      world.as(who, () =>
        world.app.request(
          `/api/orchestration/conversations/${encodeURIComponent(CONVERSATION)}/memory-continuation`,
          { method: 'POST' },
        ),
      );
    expect((await post(STRANGER)).status).toBe(404);
    await eventually(async () => {
      const first = await post(OWNER);
      expect(first.status, await first.clone().text()).toBe(202);
    });
    const second = await post(OWNER);
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({
      code: 'memory_continuation_already_started',
    });
    await eventually(() => expect(world.adapter.turns).toHaveLength(2));
    expect(world.adapter.turns[1]!.input).toContain('## Station recovery note');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(world.adapter.turns).toHaveLength(2);
  });

  test("an ordinary sender cannot claim Station's continuation key", async () => {
    const world = station({ memoryContinuation: 'manual' });
    const reserved = `memory-continue-${'a'.repeat(40)}`;
    const direct = await world.send(reserved, 'pre-claim');
    expect(direct.status).toBe(400);
    await world.busy();
    const queued = await world.send(reserved, 'pre-claim', {
      whenBusy: 'queue',
    });
    expect(queued.status).toBe(400);
    // The inbox itself refuses the prefix from anyone but Station.
    expect(
      world.inbox.submit({
        conversationId: CONVERSATION,
        clientTurnId: reserved,
        payload: { message: 'pre-claim', actor: { userId: OWNER } },
      }),
    ).toEqual({ outcome: 'not-permitted' });
    expect(world.inbox.entry(CONVERSATION, reserved)).toBeUndefined();
  });

  test('a follow-up to a busy conversation is held, answered 202, and sent once when the turn ends', async () => {
    const world = station();
    await world.busy();
    const queued = await world.send('follow', 'then summarize', {
      whenBusy: 'queue',
    });
    expect(queued.status, await queued.clone().text()).toBe(202);
    expect(await queued.json()).toMatchObject({
      success: true,
      data: {
        outcome: 'queued',
        conversationId: CONVERSATION,
        clientTurnId: 'follow',
        entry: { state: 'queued', position: 1, message: 'then summarize' },
      },
    });
    expect(world.prompts()).toEqual(['read the file']);
    expect(await world.lookup('follow')).toBe('queued');
    // Another client of the conversation sees the same queue.
    const listed = await world.listInbox();
    expect(listed.status).toBe(200);
    expect(
      ((await listed.json()) as { data: { entries: ConversationInboxEntry[] } })
        .data.entries,
    ).toMatchObject([{ clientTurnId: 'follow', state: 'queued' }]);
    // The same send again is the same entry.
    const again = await world.send('follow', 'then summarize', {
      whenBusy: 'queue',
    });
    expect(again.status).toBe(202);

    world.adapter.holdTurns = false;
    world.adapter.complete();
    await eventually(() =>
      expect(world.prompts()).toEqual(['read the file', 'then summarize']),
    );
    await eventually(async () =>
      expect(await world.lookup('follow')).toBe('started'),
    );
    expect(world.adapter.turns.at(-1)?.clientTurnId).toBe('follow');
    // Sent once: a later send of the same key returns the same turn.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(world.prompts()).toEqual(['read the file', 'then summarize']);
  });

  test('a send without whenBusy is not held, whatever the conversation is doing', async () => {
    const world = station();
    await world.busy();
    const direct = await world.send('direct', 'not queued');
    expect(direct.status, await direct.clone().text()).toBe(200);
    expect(world.inbox.list(CONVERSATION)).toEqual([]);
  });

  test('a send the inbox cannot replay is not held, even when asked', async () => {
    const world = station();
    await world.busy();
    const withPick = await world.send('pick', 'with an approval pick', {
      whenBusy: 'queue',
      setApprovalMode: 'default',
      setApprovalModeBasedOn: null,
    });
    expect(withPick.status).not.toBe(202);
    // A valid attachment (the route reaches the inbox check with it); this
    // engine takes no files, so the direct dispatch refuses it.
    const withFile = await world.send('file', 'needs its attachment', {
      whenBusy: 'queue',
      attachments: [
        {
          kind: 'file',
          name: 'notes.txt',
          mimeType: 'text/plain',
          size: 2,
          dataUrl: 'data:text/plain;base64,aGk=',
        },
      ],
    });
    expect(withFile.status, await withFile.clone().text()).not.toBe(202);
    expect(await withFile.json()).toMatchObject({ success: false });
    expect(world.inbox.list(CONVERSATION)).toEqual([]);
  });

  test('a Station without the inbox ignores whenBusy', async () => {
    const world = station({ inbox: false });
    await world.busy();
    const sent = await world.send('follow', 'then summarize', {
      whenBusy: 'queue',
    });
    expect(sent.status).not.toBe(202);
    expect(world.inbox.list(CONVERSATION)).toEqual([]);
  });

  test.each([undefined, 'queue'] as const)(
    'a begun engine-busy refusal closes its key with typed 409 (whenBusy=%s)',
    async (whenBusy) => {
      const world = station();
      expect((await world.send('first', 'read the file')).status).toBe(200);
      await eventually(() =>
        expect(world.inbox.mustQueue(CONVERSATION)).toBe(false),
      );
      world.adapter.refuseNextAsBusy = true;
      const options = whenBusy === undefined ? {} : { whenBusy };
      const raced = await world.send('raced', 'then summarize', options);
      expect(raced.status, await raced.clone().text()).toBe(409);
      expect(await raced.json()).toMatchObject({
        success: false,
        code: 'client_turn_settled',
        disposition: 'definitively-refused',
        error:
          'This turn was definitively refused. A new request requires a new turn key.',
      });
      expect(world.inbox.list(CONVERSATION)).toEqual([]);
      expect(world.prompts()).toEqual(['read the file']);
      const retry = await world.send('raced', 'then summarize', options);
      expect(retry.status, await retry.clone().text()).toBe(409);
      expect(await retry.json()).toMatchObject({
        code: 'client_turn_settled',
        disposition: 'definitively-refused',
      });
      expect(world.inbox.list(CONVERSATION)).toEqual([]);
      expect(world.prompts()).toEqual(['read the file']);
      const fresh = await world.send(
        'explicit-new-key',
        'then summarize',
        options,
      );
      expect(fresh.status, await fresh.clone().text()).toBe(200);
      await eventually(() =>
        expect(world.prompts()).toEqual(['read the file', 'then summarize']),
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(world.prompts()).toEqual(['read the file', 'then summarize']);
    },
  );

  test('a reused key with a different message is refused 409, and the held message is kept', async () => {
    const world = station();
    await world.busy();
    expect(
      (await world.send('follow', 'then summarize', { whenBusy: 'queue' }))
        .status,
    ).toBe(202);
    const conflict = await world.send('follow', 'something else', {
      whenBusy: 'queue',
    });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      code: 'client_turn_input_conflict',
    });
    expect(world.inbox.list(CONVERSATION)).toMatchObject([
      { message: 'then summarize' },
    ]);
  });

  test('only the sender withdraws a held message; a stranger cannot read or remove it', async () => {
    const world = station();
    await world.busy();
    await world.send('follow', 'then summarize', { whenBusy: 'queue' });
    const replay = vi.spyOn(world.store, 'listEvents');
    expect((await world.listInbox()).status).toBe(200);
    expect(replay).not.toHaveBeenCalled();
    expect((await world.listInbox(STRANGER)).status).toBe(404);
    expect((await world.cancel('follow', STRANGER)).status).toBe(404);
    expect(await world.lookup('follow', STRANGER)).toBe('not-received');
    const withdrawn = await world.cancel('follow');
    expect(withdrawn.status).toBe(200);
    expect(await withdrawn.json()).toMatchObject({
      data: { entry: { clientTurnId: 'follow', state: 'cancelled' } },
    });
    expect((await world.cancel('missing')).status).toBe(404);
    world.adapter.holdTurns = false;
    world.adapter.complete();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(world.prompts()).toEqual(['read the file']);
    expect(await world.lookup('follow')).toBe('not-received');
  });

  test('D1: an entry the engine took before a crash is not sent again into a successor Session', async () => {
    const world = station();
    await world.busy();
    expect(
      (await world.send('follow', 'then summarize', { whenBusy: 'queue' }))
        .status,
    ).toBe(202);
    // The engine takes the follow-up, and the process dies before the
    // inbox hears back: the entry stays `sending`, pinned to this Session.
    world.crashAfterStart.armed = true;
    world.adapter.holdTurns = false;
    world.adapter.complete();
    await eventually(() =>
      expect(world.prompts()).toEqual(['read the file', 'then summarize']),
    );
    expect(world.inbox.list(CONVERSATION)).toMatchObject([
      { state: 'sending' },
    ]);
    world.inbox.stop();
    world.crashAfterStart.armed = false;
    // That Session ends, so continuing the conversation would reserve a
    // successor with a fresh turn claim.
    const session = world.service.currentConversationSessionId(CONVERSATION);
    world.adapter.events.push({
      eventId: `${session}:exited`,
      provider: 'claude',
      threadId: session,
      sessionId: session,
      createdAt: new Date().toISOString(),
      method: 'session.exited',
      exitKind: 'error',
    } as unknown as CanonicalRuntimeEvent);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const restarted = world.makeInbox();
    restarted.start();
    try {
      await restarted.reconcile();
      await new Promise((resolve) => setTimeout(resolve, 200));
      await restarted.idle();
      expect(world.prompts()).toEqual(['read the file', 'then summarize']);
      expect(restarted.list(CONVERSATION)).toMatchObject([{ state: 'sent' }]);
    } finally {
      restarted.stop();
      await restarted.idle();
      // Let the dead process's abandoned call end, so teardown can finish.
      world.crashAfterStart.release?.();
    }
  });

  test('A1: a reader the Station lets continue the conversation has a held follow-up delivered', async () => {
    const world = station();
    await world.busy();
    const queued = await world.as(READER, () =>
      world.send('reader-follow', 'from the other account', {
        whenBusy: 'queue',
      }),
    );
    expect(queued.status, await queued.clone().text()).toBe(202);
    world.adapter.holdTurns = false;
    world.adapter.complete();
    await eventually(() =>
      expect(world.prompts()).toEqual([
        'read the file',
        'from the other account',
      ]),
    );
    await eventually(() =>
      expect(world.inbox.list(CONVERSATION)).toMatchObject([
        { clientTurnId: 'reader-follow', state: 'sent' },
      ]),
    );
  });

  test('A1: a caller placement would refuse is never answered 202', async () => {
    const world = station();
    await world.busy();
    const refused = await world.as(STRANGER, () =>
      world.send('stranger-follow', 'not mine', { whenBusy: 'queue' }),
    );
    expect(refused.status).not.toBe(202);
    expect(world.inbox.list(CONVERSATION)).toEqual([]);
  });

  test('A3: another reader cannot withdraw a waiting message that is not theirs', async () => {
    const world = station();
    await world.busy();
    await world.send('follow', 'then summarize', { whenBusy: 'queue' });
    expect((await world.cancel('follow', READER)).status).toBe(404);
    expect((await world.cancel('follow', STRANGER)).status).toBe(404);
    expect(world.inbox.list(CONVERSATION)).toMatchObject([{ state: 'queued' }]);
  });

  test('A4: a body naming another Agent or workspace than the binding takes the live path', async () => {
    const world = station();
    await world.busy();
    const otherAgent = await world.send('other-agent', 'elsewhere', {
      whenBusy: 'queue',
      target: { environment: { kind: 'current' }, agent: agentId('writer') },
    });
    expect(otherAgent.status).not.toBe(202);
    const otherWorkspace = await world.send('other-ws', 'elsewhere', {
      whenBusy: 'queue',
      target: {
        environment: { kind: 'current' },
        agent: AGENT,
        workspace: { kind: 'directory', cwd: '/tmp/somewhere-else' },
      },
    });
    expect(otherWorkspace.status).not.toBe(202);
    expect(world.inbox.list(CONVERSATION)).toEqual([]);
  });

  test('R2-1: a send the engine may have taken, then a crash and the Session ending, is unconfirmed, never sent into a successor', async () => {
    // A short deadline only so this dead process's abandoned call can end
    // for teardown; a stopped inbox records nothing at it.
    const first = station({ birth: 'boot-1', placementDeadlineMs: 300 });
    await first.busy();
    expect(
      (await first.send('follow', 'then summarize', { whenBusy: 'queue' }))
        .status,
    ).toBe(202);
    // The engine is handed the follow-up (its claim records the invocation)
    // and never answers; the process then dies.
    first.adapter.hangNextSend = true;
    first.adapter.holdTurns = false;
    first.adapter.complete();
    await eventually(() =>
      expect(first.prompts()).toEqual(['read the file', 'then summarize']),
    );
    first.inbox.stop();
    // The Session the claim is on ends, so continuing would reserve a
    // successor with a fresh claim of its own.
    const session = first.service.currentConversationSessionId(CONVERSATION);
    first.adapter.events.push({
      eventId: `${session}:exited`,
      provider: 'claude',
      threadId: session,
      sessionId: session,
      createdAt: new Date().toISOString(),
      method: 'session.exited',
      exitKind: 'error',
    } as unknown as CanonicalRuntimeEvent);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const second = station({ root: first.root, birth: 'boot-2' });
    await second.inbox.reconcile();
    await new Promise((resolve) => setTimeout(resolve, 200));
    await second.inbox.idle();
    // A start into a successor Session carries the transcript before the
    // message, so a second send ends with it rather than equalling it.
    expect(
      [...first.prompts(), ...second.prompts()].filter((prompt) =>
        prompt.endsWith('then summarize'),
      ),
    ).toHaveLength(1);
    expect(second.inbox.list(CONVERSATION)).toMatchObject([
      { state: 'unconfirmed', reasonCode: 'may_have_been_sent' },
    ]);
    const changed = await second.send('follow', 'different original input');
    expect({
      status: changed.status,
      body: await changed.json(),
    }).toMatchObject({
      status: 409,
      body: { code: 'client_turn_input_conflict' },
    });
    expect(second.prompts()).toEqual([]);
  });

  test('R2-2: a live claim on the ended Session holds the entry back from a successor', async () => {
    const world = station();
    await world.busy();
    expect(
      (await world.send('follow', 'then summarize', { whenBusy: 'queue' }))
        .status,
    ).toBe(202);
    const session = world.service.currentConversationSessionId(CONVERSATION);
    // Another attempt of the same key holds a live claim on this Session
    // and has not begun invoking.
    const claim = world.store
      .createTurnDeduplicator()
      .claim({ threadId: session, clientTurnId: 'follow' });
    expect(claim).toMatchObject({ kind: 'owner' });
    world.adapter.events.push({
      eventId: `${session}:exited`,
      provider: 'claude',
      threadId: session,
      sessionId: session,
      createdAt: new Date().toISOString(),
      method: 'session.exited',
      exitKind: 'error',
    } as unknown as CanonicalRuntimeEvent);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(world.prompts()).toEqual(['read the file']);
    expect(world.inbox.list(CONVERSATION)).toMatchObject([{ state: 'queued' }]);
  });

  test("R2-8: a reader sees no key for someone else's message that may still be sent", async () => {
    const world = station();
    await world.busy();
    await world.send('owner-key', 'then summarize', { whenBusy: 'queue' });
    await world.as(READER, () =>
      world.send('reader-key', 'from the reader', { whenBusy: 'queue' }),
    );
    const read = async (who: string) =>
      (
        (await (await world.listInbox(who)).json()) as {
          data: { entries: Array<Record<string, unknown>> };
        }
      ).data.entries;
    const asReader = await read(READER);
    expect(asReader[0]).not.toHaveProperty('clientTurnId');
    expect(asReader[1]).toMatchObject({ clientTurnId: 'reader-key' });
    const asOwner = await read(OWNER);
    expect(asOwner[0]).toMatchObject({ clientTurnId: 'owner-key' });
    expect(asOwner[1]).not.toHaveProperty('clientTurnId');
  });

  test('R2-7: a send carrying an Agent-definition precondition takes the live path', async () => {
    const world = station();
    const override = {
      kind: 'agent-execution-override' as const,
      agent: AGENT,
      executionAgent: AGENT,
    };
    // The conversation is bound through an execution override, so a
    // follow-up naming the same override matches its binding.
    world.adapter.holdTurns = true;
    const first = await world.send('first', 'read the file', {
      target: { environment: { kind: 'current' }, agent: override },
    });
    expect(first.status, await first.clone().text()).toBe(200);
    await eventually(() =>
      expect(world.inbox.mustQueue(CONVERSATION)).toBe(true),
    );
    // Control: the same target without a precondition is held.
    const plain = await world.send('plain', 'no precondition', {
      whenBusy: 'queue',
      target: { environment: { kind: 'current' }, agent: override },
    });
    expect(plain.status, await plain.clone().text()).toBe(202);
    const fingerprinted = await world.send('fp', 'with a precondition', {
      whenBusy: 'queue',
      target: {
        environment: { kind: 'current' },
        agent: {
          ...override, // A well-formed fingerprint, so the route reaches the hold check.
          expectedDefinitionFingerprint: `sha256:${'0'.repeat(64)}`,
        },
      },
    });
    expect(fingerprinted.status).not.toBe(202);
    expect(world.inbox.list(CONVERSATION)).toMatchObject([
      { clientTurnId: 'plain' },
    ]);
  });

  test('R3-4: a send under a key the inbox holds for someone else is refused inbox_key_held, queued or not', async () => {
    const world = station();
    await world.busy();
    const held = await world.send('owner-key', 'then summarize', {
      whenBusy: 'queue',
    });
    expect(held.status, await held.clone().text()).toBe(202);
    // READER is one of the owner's own ids: other words under the owner's
    // own held key are a conflict, never a second entry.
    for (const extra of [{}, { whenBusy: 'queue' }]) {
      const squat = await world.as(READER, () =>
        world.send('owner-key', 'from the reader', extra),
      );
      expect(squat.status, await squat.clone().text()).toBe(409);
      expect(await squat.json()).toMatchObject({
        code: 'client_turn_input_conflict',
      });
    }
    // Somebody who may read the chat but is not its owner is told the key
    // is held, and nothing of theirs is sent under it.
    for (const extra of [{}, { whenBusy: 'queue' }]) {
      const reader = await world.as(READ_ONLY_READER, () =>
        world.send('owner-key', 'from a reader', extra),
      );
      expect(reader.status, await reader.clone().text()).toBe(409);
      expect(await reader.json()).toMatchObject({ code: 'inbox_key_held' });
    }
    // Someone who may not read the conversation is not told about the key.
    const stranger = await world.as(STRANGER, () =>
      world.send('owner-key', 'from a stranger'),
    );
    expect(await stranger.text()).not.toContain('inbox_key_held');
    // The sender's own resend still answers its entry.
    const again = await world.send('owner-key', 'then summarize', {
      whenBusy: 'queue',
    });
    expect(again.status).toBe(202);
    world.adapter.holdTurns = false;
    world.adapter.complete();
    await eventually(() =>
      expect(world.prompts()).toEqual(['read the file', 'then summarize']),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(world.prompts()).toEqual(['read the file', 'then summarize']);
    expect(world.adapter.turns.at(-1)?.clientTurnId).toBe('owner-key');
  });

  test('R3-4: /chat/:id/continue refuses a key the inbox holds for someone else too', async () => {
    const world = station();
    await world.busy();
    const held = await world.send('owner-key', 'then summarize', {
      whenBusy: 'queue',
    });
    expect(held.status).toBe(202);
    // Here the change rule answers before any key: somebody who may read the
    // chat but is not its owner may not continue it, so nobody but its
    // owner reaches the held-key answer on this route, and nothing is sent.
    const reader = await world.as(READ_ONLY_READER, () =>
      world.continueSend('owner-key', 'from a reader'),
    );
    expect(reader.status, await reader.clone().text()).toBe(400);
    expect(await reader.json()).toMatchObject({
      error: 'The requested conversation is unavailable.',
    });
    expect(world.continuations).toEqual([]);
    // READER is one of the owner's own ids: it is not refused as somebody
    // else and goes on to the owner's continuation (a stand-in here; the
    // runtime's answers from the held entry, `execution-target-execution.ts`).
    const own = await world.as(READER, () =>
      world.continueSend('owner-key', 'from the reader'),
    );
    expect(await own.text()).not.toContain('inbox_key_held');
    expect(world.continuations).toEqual([
      { clientTurnId: 'owner-key', userId: READER },
    ]);
    world.continuations.length = 0;
    // Control: a key of the reader's own reaches the continuation.
    await world.as(READER, () => world.continueSend('reader-key', 'mine'));
    expect(world.continuations).toEqual([
      { clientTurnId: 'reader-key', userId: READER },
    ]);
  });

  test.each([
    ['before its start deadline', 60_000],
    ['after its start deadline', 50],
  ])(
    'R5-1: while the inbox cold-starts a key (%s), its own sender cannot send it live, and it is sent once',
    async (window, deadline) => {
      const world = station({ placementDeadlineMs: deadline });
      await world.busy();
      const held = await world.send('owner-key', 'then summarize', {
        whenBusy: 'queue',
      });
      expect(held.status).toBe(202);
      // The Session ends, so the inbox's start has to start a successor: a
      // cold start, with no turn claim on the key until that Session exists.
      let release!: () => void;
      world.coldStartGate.wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      const session = world.service.currentConversationSessionId(CONVERSATION);
      world.adapter.holdTurns = false;
      world.adapter.events.push({
        eventId: `${session}:exited`,
        provider: 'claude',
        threadId: session,
        sessionId: session,
        createdAt: new Date().toISOString(),
        method: 'session.exited',
        exitKind: 'error',
      } as unknown as CanonicalRuntimeEvent);
      await eventually(() => expect(world.coldStartGate.entered).toBe(1));
      if (window === 'after its start deadline')
        await eventually(() =>
          expect(world.inbox.list(CONVERSATION)).toMatchObject([
            { clientTurnId: 'owner-key', state: 'unconfirmed' },
          ]),
        );
      else
        expect(world.inbox.list(CONVERSATION)).toMatchObject([
          { clientTurnId: 'owner-key', state: 'sending' },
        ]);
      expect(world.inbox.inFlight(CONVERSATION, 'owner-key')).toBe(true);
      // `/chat` with `whenBusy` and the same body is the entry itself, also
      // while the successor is only reserved.
      const same = await world.send('owner-key', 'then summarize', {
        whenBusy: 'queue',
      });
      expect(same.status, await same.clone().text()).toBe(202);
      const refusals = [
        // `/chat` without `whenBusy`.
        await world.send('owner-key', 'then summarize'),
        // `/chat` with `whenBusy`, but naming another Agent: the live path.
        await world.send('owner-key', 'then summarize', {
          whenBusy: 'queue',
          target: {
            environment: { kind: 'current' },
            agent: agentId('writer'),
          },
        }),
        // The composer's continue route. The harness's continuation is a
        // recorder, so this row proves the route refuses before reaching it
        // (`continuations` stays empty), not what a real continuation would
        // send; the `/chat` rows above run the real one.
        await world.continueSend('owner-key', 'then summarize'),
      ];
      const answers = await Promise.all(
        refusals.map(async (refused) => ({
          status: refused.status,
          body: (await refused.json()) as Record<string, unknown>,
        })),
      );
      // The cold start completes. Whatever the live sends did, the run is
      // let finish before anything is asserted, so a second send is counted.
      release();
      await eventually(() =>
        expect(world.inbox.list(CONVERSATION)[0]?.state).toMatch(
          /^(sent|unconfirmed|refused)$/,
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      // A start into a successor carries the transcript before the message.
      expect(
        world.prompts().filter((prompt) => prompt.endsWith('then summarize')),
      ).toHaveLength(1);
      expect(world.continuations).toEqual([]);
      for (const answer of answers)
        expect(answer, JSON.stringify(answer)).toMatchObject({
          status: 409,
          body: { code: 'client_turn_in_flight', retryable: true },
        });
      expect(world.inbox.list(CONVERSATION)).toMatchObject([
        { clientTurnId: 'owner-key', state: 'sent' },
      ]);
      expect(world.inbox.inFlight(CONVERSATION, 'owner-key')).toBe(false);
    },
  );

  test("R5-3: while the inbox starts a key on a running Session, its sender's own held resend is answered 202, and a live send is refused", async () => {
    const world = station();
    await world.busy();
    expect(
      (await world.send('owner-key', 'then summarize', { whenBusy: 'queue' }))
        .status,
    ).toBe(202);
    let release!: () => void;
    world.inboxStartGate.wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    world.adapter.holdTurns = false;
    world.adapter.complete();
    await eventually(() =>
      expect(world.inbox.inFlight(CONVERSATION, 'owner-key')).toBe(true),
    );
    // The hold step comes first: the same submission is its own entry.
    const resend = await world.send('owner-key', 'then summarize', {
      whenBusy: 'queue',
    });
    expect(resend.status, await resend.clone().text()).toBe(202);
    expect(await resend.json()).toMatchObject({
      data: { outcome: 'queued', entry: { state: 'sending' } },
    });
    const live = await world.send('owner-key', 'then summarize');
    expect(live.status).toBe(409);
    expect(await live.json()).toMatchObject({ code: 'client_turn_in_flight' });
    release();
    await eventually(() =>
      expect(world.inbox.list(CONVERSATION)).toMatchObject([
        { clientTurnId: 'owner-key', state: 'sent' },
      ]),
    );
    expect(world.prompts()).toEqual(['read the file', 'then summarize']);
  });

  /** Engine sends whose prompt ends with `message` (a successor's start carries the transcript first). */
  const sendsOf = (world: ReturnType<typeof station>, message: string) =>
    world.adapter.turns.filter((turn) => turn.input.endsWith(message));
  const otherModel = {
    environment: { kind: 'current' },
    agent: AGENT,
    model: { override: 'claude-other-model' },
  };

  test('R6-1: a changed model is in flight while the inbox starts the key, then conflicts with its known original input', async () => {
    const world = station({ modelPerTurn: false });
    await world.busy();
    expect(
      (await world.send('owner-key', 'then summarize', { whenBusy: 'queue' }))
        .status,
    ).toBe(202);
    // The inbox's send is held before the service claims the key on S1.
    let release!: () => void;
    world.sendTurnGate.wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    world.adapter.holdTurns = false;
    world.adapter.complete();
    await eventually(() => expect(world.sendTurnGate.entered).toBe(1));
    expect(world.inbox.inFlight(CONVERSATION, 'owner-key')).toBe(true);
    // A model this engine cannot switch to per turn: a live send would
    // continue in a new Session, under a claim of its own.
    const live = await world.send('owner-key', 'then summarize', {
      target: otherModel,
    });
    const liveAnswer = { status: live.status, body: await live.json() };
    release();
    await eventually(() =>
      expect(world.inbox.list(CONVERSATION)).toMatchObject([
        { clientTurnId: 'owner-key', state: 'sent' },
      ]),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sendsOf(world, 'then summarize')).toHaveLength(1);
    expect(liveAnswer).toMatchObject({
      status: 409,
      body: { code: 'client_turn_in_flight' },
    });
    // Once original input is known, changing the model is a nonretryable conflict.
    const retry = await world.send('owner-key', 'then summarize', {
      target: otherModel,
    });
    const retryAnswer = { status: retry.status, body: await retry.json() };
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sendsOf(world, 'then summarize')).toHaveLength(1);
    expect(retryAnswer).toMatchObject({
      status: 409,
      body: { code: 'client_turn_input_conflict' },
    });
  });

  test.each([false, true])(
    'R6-2: changed model conflicts with known proof and preserves unknown legacy replay (legacy=%s)',
    async (legacy) => {
      const world = station({ modelPerTurn: false });
      const first = await world.send('k1', 'read the file');
      expect(first.status, await first.clone().text()).toBe(200);
      const firstTurn = (
        (await first.json()) as { data: { providerTurnId: string } }
      ).data.providerTurnId;
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (legacy)
        world.store['db'].exec(
          'UPDATE orchestration_turn_dedup SET input_digest = NULL',
        );
      const retry = await world.send('k1', 'read the file', {
        target: otherModel,
      });
      const retryAnswer = { status: retry.status, body: await retry.json() };
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(sendsOf(world, 'read the file')).toHaveLength(1);
      expect(retryAnswer).toMatchObject(
        legacy
          ? {
              status: 200,
              body: { data: { providerTurnId: firstTurn } },
            }
          : {
              status: 409,
              body: { code: 'client_turn_input_conflict' },
            },
      );
      expect(world.service.conversationSessionIds(CONVERSATION)).toHaveLength(
        1,
      );
    },
  );

  test('R6-2: a key the ledger reads as possibly sent or in flight elsewhere is refused before any Session is reserved', async () => {
    const world = station({ modelPerTurn: false });
    expect((await world.send('first', 'read the file')).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    world.ledger.answer = { outcome: 'expired' };
    const maybe = await world.send('k2', 'again', { target: otherModel });
    expect(maybe.status).toBe(409);
    expect(await maybe.json()).toMatchObject({
      code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
      outcome: 'indeterminate',
    });
    world.ledger.answer = { outcome: 'received' };
    const busy = await world.send('k3', 'again', { target: otherModel });
    // A conflict to retry, as the inbox's own in-flight refusal answers it.
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({ code: 'client_turn_in_flight' });
    world.ledger.answer = undefined;
    // The continue route answers the same code the same way.
    world.continueRefusal.code = 'client_turn_in_flight';
    const continued = await world.continueSend('k4', 'again');
    expect(continued.status).toBe(409);
    expect(await continued.json()).toMatchObject({
      code: 'client_turn_in_flight',
    });
    expect(world.prompts()).toEqual(['read the file']);
    expect(world.service.conversationSessionIds(CONVERSATION)).toHaveLength(1);
  });

  test.each([
    ['a fresh claim', 0],
    ['a claim older than 15 minutes, whose owner is alive', 16 * 60_000],
  ])(
    'R7-1/2: a same-key retry while another attempt holds the key on its Session (%s) joins that turn, never indeterminate',
    async (_claim, ageMs) => {
      const world = station({ modelPerTurn: false });
      expect((await world.send('first', 'read the file')).status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 100));
      // The first attempt's engine call is under way: the service holds a live
      // claim on the key (owner alive, invoking) that has not resolved.
      world.adapter.holdNextSend = true;
      const firstAttempt = world.send('k1', 'and then this');
      await eventually(() =>
        expect(world.adapter.releaseHeldSend).toBeDefined(),
      );
      const realNow = Date.now.bind(Date);
      const clock = vi
        .spyOn(Date, 'now')
        .mockImplementation(() => realNow() + ageMs);
      try {
        // The lookup shows only its public fields: never the Session a live
        // claim is on. #3660: a claim this old reads indeterminate there.
        expect(await world.lookupData('k1')).toEqual({
          outcome: ageMs > 0 ? 'indeterminate' : 'received',
          conversationId: CONVERSATION,
          clientTurnId: 'k1',
        });
        const changed = await world.send('k1', 'and then this', {
          target: otherModel,
        });
        expect({
          status: changed.status,
          body: await changed.json(),
        }).toMatchObject({
          status: 409,
          body: { code: 'client_turn_input_conflict' },
        });
        // Identical input still joins the live holder, even when that claim is old.
        const retry = world.send('k1', 'and then this');
        await new Promise((resolve) => setTimeout(resolve, 200));
        world.adapter.releaseHeldSend?.();
        const [first, again] = await Promise.all([firstAttempt, retry]);
        const firstTurn = (
          (await first.json()) as { data: { providerTurnId: string } }
        ).data.providerTurnId;
        const retryAnswer = { status: again.status, body: await again.json() };
        expect(sendsOf(world, 'and then this')).toHaveLength(1);
        expect(retryAnswer).toMatchObject({
          status: 200,
          body: { data: { providerTurnId: firstTurn } },
        });
      } finally {
        clock.mockRestore();
      }
    },
  );

  test('R7-0: a plain same-key retry after its Session ended answers the first turn; one engine send', async () => {
    const world = station();
    const first = await world.send('k1', 'read the file');
    expect(first.status, await first.clone().text()).toBe(200);
    const firstTurn = (
      (await first.json()) as { data: { providerTurnId: string } }
    ).data.providerTurnId;
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The Session's engine binding ends (`error`), so a continuation now
    // reserves a successor Session with a claim of its own.
    const session = world.service.currentConversationSessionId(CONVERSATION);
    world.adapter.events.push({
      eventId: `${session}:exited`,
      provider: 'claude',
      threadId: session,
      sessionId: session,
      createdAt: new Date().toISOString(),
      method: 'session.exited',
      exitKind: 'error',
    } as unknown as CanonicalRuntimeEvent);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const retry = await world.send('k1', 'read the file');
    const retryAnswer = { status: retry.status, body: await retry.json() };
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sendsOf(world, 'read the file')).toHaveLength(1);
    expect(retryAnswer).toMatchObject({
      status: 200,
      body: { data: { providerTurnId: firstTurn } },
    });
  });

  test('R8-2: a same-key retry joining another attempt stops waiting when its request is aborted; nothing is sent', async () => {
    const world = station();
    expect((await world.send('first', 'read the file')).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    world.adapter.holdNextSend = true;
    const firstAttempt = world.send('k1', 'and then this');
    await eventually(() => expect(world.adapter.releaseHeldSend).toBeDefined());
    const abort = new AbortController();
    let settled = false;
    const retry = Promise.resolve(
      world.sendAbortable('k1', 'and then this', abort.signal),
    ).then((response) => {
      settled = true;
      return response;
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(settled).toBe(false);
    abort.abort();
    // It answers without the held attempt resolving (the join would otherwise
    // wait for it, up to five minutes).
    await eventually(() => expect(settled).toBe(true));
    const answer = await retry;
    expect(answer.status).toBe(409);
    expect(await answer.json()).toMatchObject({
      code: 'client_turn_in_flight',
    });
    world.adapter.releaseHeldSend?.();
    expect((await firstAttempt).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(sendsOf(world, 'and then this')).toHaveLength(1);
  });
});

/**
 * #4512 review: production order after a restart. Station's own continuation
 * for an interrupted turn is queued (its engine start held back for
 * capacity), and only then does the Session's owner tap Continue on the live
 * `/chat`. Both name the same Continue key, so exactly one turn starts.
 */
describe('restart continuation and the person’s Continue (#4512)', () => {
  const station = createInboxHarness();
  const BOUNDARY = 'turn-boundary:restart-1';

  async function queuedContinuation() {
    const world = station();
    const first = await world.send('first', 'read the file');
    expect(first.status, await first.clone().text()).toBe(200);
    await eventually(() => expect(world.adapter.turns).toHaveLength(1));
    // The first placement is refused for engine-start capacity, as the
    // resource admission refuses a queued background start.
    const capacity = Promise.reject(
      Object.assign(new Error('Engine start capacity is full.'), {
        code: 'resource_engine_start_capacity',
      }),
    );
    capacity.catch(() => {});
    world.inboxStartGate.wait = capacity;
    const entry = restartContinuationEntry({
      conversationId: CONVERSATION,
      threadId: world.service.currentConversationSessionId(CONVERSATION),
      boundaryId: BOUNDARY,
      owner: OWNER,
      origin: 'task-dispatch',
    });
    expect(world.inbox.submit(entry).outcome).toBe('queued');
    await eventually(() => expect(world.inboxStartGate.wait).toBeUndefined());
    expect(world.adapter.turns).toHaveLength(1);

    return { world, entry };
  }

  test('a waiting restart continuation cannot follow a replacement Session', async () => {
    const world = station();
    await world.busy();
    const threadId = world.service.currentConversationSessionId(CONVERSATION);
    const entry = restartContinuationEntry({
      conversationId: CONVERSATION,
      threadId,
      boundaryId: BOUNDARY,
      owner: OWNER,
      origin: 'delegation',
    });
    expect(world.inbox.submit(entry).outcome).toBe('queued');
    await world.inbox.idle();
    world.store.reserveNextConversationSession({
      conversationId: CONVERSATION,
      predecessorSessionId: threadId,
      proposedSessionId: 'replacement',
      createdAt: new Date().toISOString(),
    });
    expect(world.service.currentConversationSessionId(CONVERSATION)).toBe(
      'replacement',
    );
    world.inbox.nudge(CONVERSATION);
    await world.inbox.idle();
    expect(world.inbox.entry(CONVERSATION, entry.clientTurnId)).toMatchObject({
      state: 'refused',
      reasonCode: 'conversation_binding_changed',
    });
    expect(world.prompts()).toEqual(['read the file']);
  });

  test('a queued restart continuation and a live Continue tap start one turn', async () => {
    const { world, entry } = await queuedContinuation();
    // The owner's own tap, same key and note.
    // The chat dock's Continue key for this interruption.
    const tap = await world.send(
      turnInterruptedContinueClientTurnId(BOUNDARY),
      TURN_INTERRUPTED_CONTINUE_PROMPT,
    );
    expect(tap.status, await tap.clone().text()).toBeLessThan(300);
    const continued = () =>
      world.prompts().filter((p) => p === TURN_INTERRUPTED_CONTINUE_PROMPT);
    await eventually(() => expect(continued()).toHaveLength(1));
    await world.inbox.idle();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(continued()).toHaveLength(1);
    expect(world.adapter.turns.at(-1)?.clientTurnId).toBe(entry.clientTurnId);
    expect(world.prompts()).toEqual([
      'read the file',
      TURN_INTERRUPTED_CONTINUE_PROMPT,
    ]);
  });

  test("another member's tap on the held Continue key is refused: it is already being continued", async () => {
    const { world } = await queuedContinuation();
    // READER is one of the owner's own ids: its tap is the owner's own
    // Continue, which answers the entry already waiting.
    const own = await world.as(READER, () =>
      world.send(
        turnInterruptedContinueClientTurnId(BOUNDARY),
        TURN_INTERRUPTED_CONTINUE_PROMPT,
      ),
    );
    expect(own.status, await own.clone().text()).toBe(202);
    expect(await own.json()).toMatchObject({ data: { outcome: 'queued' } });
    // Somebody who may read the chat but is not its owner is told the key
    // is held, and nothing of theirs is sent under it.
    const other = await world.as(READ_ONLY_READER, () =>
      world.send(
        turnInterruptedContinueClientTurnId(BOUNDARY),
        TURN_INTERRUPTED_CONTINUE_PROMPT,
      ),
    );
    expect(other.status, await other.clone().text()).toBe(409);
    expect(await other.json()).toMatchObject({
      code: 'inbox_key_held',
      error: 'This interrupted turn is already being continued.',
    });
  });
});

describe.each([
  ['after announcing the Session (ACP)', true],
  ['before announcing one (Copilot, Muse, remote Task)', false],
])(
  'a chat whose engine refused the model it was moved to, %s',
  (_engine, announces) => {
    // First, so that its folders go after the harness has closed its stores.
    const makeTempDir = trackTempDirs();
    const station = createInboxHarness();
    const on = (model: string) => ({
      target: {
        environment: { kind: 'current' },
        agent: AGENT,
        model: { override: model },
      },
    });
    type World = ReturnType<typeof station>;
    const idle = (world: World) =>
      eventually(() =>
        expect(
          world.service.hasActiveTurn(
            world.service.currentConversationSessionId(CONVERSATION),
          ),
        ).toBe(false),
      );
    /** Another model needs a new Session here, as on an ACP engine. */
    const open = async (options: Parameters<typeof station>[0] = {}) => {
      const world = station({ modelPerTurn: false, ...options });
      world.adapter.announcesRefusedStart = announces;
      const opening = await world.send('opening', 'read the file');
      expect(opening.status, await opening.clone().text()).toBe(200);
      await idle(world);
      return world;
    };
    const refuse = async (
      world: World,
      code: string = MODEL_NOT_ADVERTISED_CODE,
    ) => {
      world.adapter.refusedModel = 'opus';
      const refused = await world.send('refused', 'summarize', on('opus'));
      expect(await refused.json()).toMatchObject({ code });
      if (!announces) return;
      const session = world.adapter.starts.at(-1)!.threadId;
      await eventually(() =>
        expect(world.store.readSessionByThread(session)?.status).toBe('closed'),
      );
    };
    const expectWorks = async (world: World, key: string, model: string) => {
      const sent = await world.send(key, 'summarize again', on(model));
      expect(sent.status, await sent.clone().text()).toBe(200);
      // Nothing the refused Session was to carry is lost.
      expect(world.prompts().at(-1)).toContain('User: read the file');
      await idle(world);
      const next = await world.send(`${key}-next`, 'and more');
      expect(next.status, await next.clone().text()).toBe(200);
    };

    test('takes the next send on another model, with its earlier messages', async () => {
      const world = await open();
      await refuse(world);
      await expectWorks(world, 'retry', 'haiku');
    });

    test('takes the same model once a signed-out engine is signed in', async () => {
      const world = await open();
      world.adapter.refusalCode = ENGINE_SIGN_IN_REQUIRED_CODE;
      await refuse(world, ENGINE_SIGN_IN_REQUIRED_CODE);
      world.adapter.refusedModel = undefined;
      await expectWorks(world, 'retry', 'opus');
    });

    test('recovers after a restart, as a chat left that way by an older Station does', async () => {
      const root = makeTempDir('inbox-refused-start-');
      const first = await open({ root, birth: 'before' });
      await refuse(first);
      first.inbox.stop();
      const world = station({ modelPerTurn: false, root, birth: 'after' });
      world.adapter.turnPrefix = 'after-';
      await expectWorks(world, 'retry', 'haiku');
    });

    const reset = (
      world: World,
      policy: 'continue-from-history' | 'empty-next-cold-start',
    ) =>
      world.service.reserveConversationContextBoundary(
        CONVERSATION,
        INTERNAL_SESSION_READ_SCOPE,
        {
          policy,
          idempotencyKey: randomUUID(),
          expectedCurrentSessionId:
            world.service.currentConversationSessionId(CONVERSATION),
          actorId: OWNER,
        },
      );

    test('a refused reset from history never loses the choice', async () => {
      const world = await open();
      await reset(world, 'continue-from-history');
      await refuse(world);
      if (!announces) {
        // The reset is still waiting for a Session: this send carries it.
        await expectWorks(world, 'retry', 'haiku');
        return;
      }
      // Which context to carry was the person's choice: Station does not pick.
      const guess = await world.send('guess', 'summarize again', on('haiku'));
      expect(await guess.json()).toMatchObject({
        code: 'conversation-context-unavailable',
        error: expect.stringContaining('Open Reset agent context'),
      });
      expect(world.prompts()).toHaveLength(1);
      await reset(world, 'continue-from-history');
      await expectWorks(world, 'retry', 'haiku');
    });

    test('a refused fresh start still starts fresh on the next send', async () => {
      const world = await open();
      await reset(world, 'empty-next-cold-start');
      await refuse(world);
      const sent = await world.send('retry', 'summarize again', on('haiku'));
      expect(sent.status, await sent.clone().text()).toBe(200);
      expect(world.prompts().at(-1)).not.toContain('read the file');
    });
  },
);

describe.each([
  [
    'announced and ended around its cause (ACP, Codex, Muse)',
    { announces: true },
  ],
  ['never announced (Claude, Codex, Copilot, Muse)', { announces: false }],
])(
  'a chat whose engine failed to start with nothing left running, its Session %s',
  (_shape, { announces }) => {
    // First, so that its folders go after the harness has closed its stores.
    const makeTempDir = trackTempDirs();
    const station = createInboxHarness();
    type World = ReturnType<typeof station>;
    const open = (options: Parameters<typeof station>[0] = {}) => {
      const world = station(options);
      world.adapter.announcesRefusedStart = announces;
      return world;
    };
    const works = async (world: World, key: string, extra = {}) => {
      const sent = await world.send(key, `message ${key}`, extra);
      expect(sent.status, await sent.clone().text()).toBe(200);
      await eventually(() =>
        expect(
          world.service.hasActiveTurn(
            world.service.currentConversationSessionId(CONVERSATION),
          ),
        ).toBe(false),
      );
    };
    const fails = async (world: World, key: string, extra = {}) => {
      world.adapter.failNextStart = settledStartFailure(
        new Error('The engine is not installed.'),
      );
      const failed = await world.send(key, `message ${key}`, extra);
      expect(await failed.json()).toMatchObject({
        success: false,
        error: expect.stringContaining('The engine is not installed.'),
        code: 'provider_session_start_failed',
      });
      // Its start was asked for, and nothing was sent.
      expect(world.adapter.failNextStart).toBeUndefined();
      const session = world.adapter.starts.at(-1)!.threadId;
      if (announces)
        await eventually(() =>
          expect(
            world.store.latestEventByMethod(session, 'session.exited'),
          ).toBeTruthy(),
        );
    };
    const on = {
      target: {
        environment: { kind: 'current' },
        agent: AGENT,
        model: { override: 'opus' },
      },
    };

    test('a brand-new chat works on the next send, and so does its failed key', async () => {
      const world = open();
      await fails(world, 'one');
      await works(world, 'one');
      await works(world, 'two');
      expect(world.adapter.turns).toHaveLength(2);
    });

    test('a brand-new chat works after a restart', async () => {
      const root = makeTempDir('inbox-failed-start-');
      const first = open({ root, birth: 'before' });
      await fails(first, 'one');
      first.inbox.stop();
      const world = open({ root, birth: 'after' });
      world.adapter.turnPrefix = 'after-';
      await works(world, 'two');
    });

    test('a chat reopened after a restart works on the next send', async () => {
      const root = makeTempDir('inbox-failed-start-');
      const first = open({ root, birth: 'before' });
      await works(first, 'one');
      first.inbox.stop();
      const world = open({ root, birth: 'after' });
      world.adapter.turnPrefix = 'after-';
      await fails(world, 'two');
      await works(world, 'three');
    });

    test('a chat moved to another model works there, with its earlier messages', async () => {
      const world = open({ modelPerTurn: false });
      await works(world, 'one');
      await fails(world, 'two', on);
      await works(world, 'three', on);
      expect(world.prompts().at(-1)).toContain('User: message one');
    });
  },
);

describe('Start again: a chat whose failed engine start may have left something running', () => {
  // First, so that its folders go after the harness has closed its stores.
  const makeTempDir = trackTempDirs();
  const station = createInboxHarness();
  type World = ReturnType<typeof station>;
  const open = (options: Parameters<typeof station>[0] = {}) =>
    station({ person: true, ...options });
  const on = {
    target: {
      environment: { kind: 'current' },
      agent: AGENT,
      model: { override: 'opus' },
    },
  };
  const idle = (world: World, conversationId = CONVERSATION) =>
    eventually(() =>
      expect(
        world.service.hasActiveTurn(
          world.service.currentConversationSessionId(conversationId),
        ),
      ).toBe(false),
    );
  const works = async (
    world: World,
    key: string,
    extra: Record<string, unknown> & { conversationId?: string } = {},
  ) => {
    const sent = await world.send(key, `message ${key}`, extra);
    expect(sent.status, await sent.clone().text()).toBe(200);
    await idle(world, extra.conversationId);
  };
  const again = (world: World, key: string, extra = {}) =>
    works(world, key, { ...extra, startAgain: true });
  const fails = async (world: World, key: string, extra = {}) => {
    world.adapter.failNextStart = new Error('The engine stopped answering.');
    const failed = await world.send(key, `message ${key}`, extra);
    // The cause first, then what it means for this chat.
    expect(await failed.json()).toEqual({
      success: false,
      code: 'session_start_held',
      error:
        "The engine stopped answering. Station couldn't confirm that this chat's agent stopped after it failed to start. Your message wasn't sent.",
    });
    expect(world.adapter.failNextStart).toBeUndefined();
  };
  const blocked = async (world: World, key: string, extra = {}) => {
    const starts = world.adapter.starts.length;
    const refused = await world.send(key, `message ${key}`, extra);
    expect(await refused.json()).toMatchObject({
      success: false,
      code: 'session_start_held',
      error: expect.stringContaining("Your message wasn't sent."),
    });
    expect(world.adapter.starts).toHaveLength(starts);
  };
  const sent = (world: World, key: string) =>
    world.prompts().filter((prompt) => prompt.includes(`message ${key}`));
  /** A chat with one answer, blocked by a failed move to another model. */
  const blockedChat = async () => {
    const world = open({ modelPerTurn: false });
    await works(world, 'one');
    await fails(world, 'two', on);
    return world;
  };
  /** Every reader of a chat walks its Sessions: each must exist. */
  const expectWhole = (world: World) => {
    const sessions = world.store.conversationSessions(CONVERSATION);
    for (const { sessionId } of sessions)
      expect(
        world.store.readSessionByThread(sessionId),
        sessionId,
      ).toBeTruthy();
    expect(
      world.store
        .listConversationContextBoundaries(CONVERSATION)
        .map(({ policy, status }) => [policy, status]),
    ).toEqual([['continue-from-history', 'consumed']]);
  };

  test('a chat moved to another model goes on from its history, and the failed message goes once', async () => {
    const world = await blockedChat();
    await blocked(world, 'two', on);
    await again(world, 'two', on);
    expect(sent(world, 'two')).toHaveLength(1);
    expect(world.prompts().at(-1)).toContain('User: message one');
    expect(world.adapter.starts.at(-1)!.resumeCursor).toBeUndefined();
    expectWhole(world);
    await works(world, 'three', on);
    expect(world.prompts().at(-1)).not.toContain('User: message one');
  });

  test('a chat blocked before a restart, by an older Station too', async () => {
    const root = makeTempDir('inbox-start-again-');
    const first = open({ root, birth: 'before', modelPerTurn: false });
    await works(first, 'one');
    await fails(first, 'two', on);
    first.inbox.stop();
    const world = open({ root, birth: 'after', modelPerTurn: false });
    world.adapter.turnPrefix = 'after-';
    await blocked(world, 'two', on);
    await again(world, 'two', on);
    expect(world.prompts().at(-1)).toContain('User: message one');
    expectWhole(world);
  });

  test('a reopened chat starts from its history, never the saved engine conversation', async () => {
    const root = makeTempDir('inbox-start-again-');
    const first = open({ root, birth: 'before' });
    first.adapter.resumeCursor = { nativeId: 'saved' };
    await works(first, 'one');
    first.inbox.stop();
    const world = open({ root, birth: 'after' });
    world.adapter.turnPrefix = 'after-';
    await fails(world, 'two');
    expect(world.adapter.starts.at(-1)!.resumeCursor).toBeDefined();
    await blocked(world, 'two');
    await again(world, 'two');
    expect(world.adapter.starts.at(-1)!.resumeCursor).toBeUndefined();
    expect(world.prompts().at(-1)).toContain('User: message one');
    expectWhole(world);
  });

  test('a start that fails again can be started again', async () => {
    const world = await blockedChat();
    await fails(world, 'two', { ...on, startAgain: true });
    await blocked(world, 'two', on);
    // This time the engine says why, and that it is gone.
    world.adapter.failNextStart = settledStartFailure(
      new Error('The engine is not installed.'),
    );
    const refused = await world.send('two', 'message two', {
      ...on,
      startAgain: true,
    });
    expect(await refused.json()).toMatchObject({
      code: 'provider_session_start_failed',
    });
    await works(world, 'two', on);
    expect(sent(world, 'two')).toHaveLength(1);
    expect(world.prompts().at(-1)).toContain('User: message one');
  });

  test('a fresh start the person had chosen stays fresh', async () => {
    const world = open({ modelPerTurn: false });
    await works(world, 'one');
    await world.service.reserveConversationContextBoundary(
      CONVERSATION,
      INTERNAL_SESSION_READ_SCOPE,
      {
        policy: 'empty-next-cold-start',
        idempotencyKey: randomUUID(),
        expectedCurrentSessionId: CONVERSATION,
        actorId: OWNER,
      },
    );
    await fails(world, 'two');
    await again(world, 'two');
    expect(world.prompts().at(-1)).not.toContain('message one');
  });

  const opens = async (world: World) =>
    expect(
      await world.service.resolveConversationOpen(
        CONVERSATION,
        sessionReadAuthorityFromRequest(OWNER, undefined, undefined),
      ),
    ).toMatchObject({ conversation: { id: CONVERSATION }, canContinue: true });

  test('the chat still opens while it is blocked, and after a start that failed again', async () => {
    const world = await blockedChat();
    await opens(world);
    world.adapter.announcesRefusedStart = false;
    world.adapter.failNextStart = settledStartFailure(
      new Error('The engine is not installed.'),
    );
    const refused = await world.send('two', 'message two', {
      ...on,
      startAgain: true,
    });
    expect(refused.status).not.toBe(200);
    await opens(world);
  });

  test.each(['continue-from-history', 'empty-next-cold-start'] as const)(
    'a chat reset (%s) but not used yet still opens, also once its start failed',
    async (policy) => {
      const world = open({ modelPerTurn: false });
      await works(world, 'one');
      await world.service.reserveConversationContextBoundary(
        CONVERSATION,
        INTERNAL_SESSION_READ_SCOPE,
        {
          policy,
          idempotencyKey: randomUUID(),
          expectedCurrentSessionId: CONVERSATION,
          actorId: OWNER,
        },
      );
      await opens(world);
      world.adapter.announcesRefusedStart = false;
      world.adapter.failNextStart = settledStartFailure(
        new Error('The engine is not installed.'),
      );
      const refused = await world.send('two', 'message two');
      expect(refused.status).not.toBe(200);
      await opens(world);
      await works(world, 'two');
    },
  );

  test('two presses at once start one engine and send the message once', async () => {
    const world = await blockedChat();
    const starts = world.adapter.starts.length;
    const press = () =>
      world.send('two', 'message two', { ...on, startAgain: true });
    await Promise.all([press(), press()]);
    await idle(world);
    expect(world.adapter.starts).toHaveLength(starts + 1);
    expect(sent(world, 'two')).toHaveLength(1);
    expectWhole(world);
  });

  test('a stale press on a chat that works changes nothing', async () => {
    const world = open();
    await works(world, 'one');
    await again(world, 'two');
    expect(world.service.currentConversationSessionId(CONVERSATION)).toBe(
      CONVERSATION,
    );
    expect(world.adapter.starts).toHaveLength(1);
  });

  test('a chat that never began has nothing to continue: its message starts another', async () => {
    const world = open();
    await fails(world, 'one');
    await blocked(world, 'one', { startAgain: true });
    await works(world, 'one', { conversationId: 'conversation:another' });
    expect(sent(world, 'one')).toHaveLength(1);
  });

  test('nobody else can start again a chat that never began, or stop its engine', async () => {
    const world = open();
    world.adapter.keepsFailedStart = true;
    await fails(world, 'one');
    world.adapter.keepsFailedStart = false;
    const failed = world.adapter.starts.at(-1)!.threadId;
    const stops = world.adapter.stopped.length;
    await world.as('somebody-else', () =>
      blocked(world, 'theirs', { startAgain: true }),
    );
    expect(world.adapter.stopped).toHaveLength(stops);
    expect(await world.adapter.hasSession(failed)).toBe(true);
    // The person whose start failed goes on in another chat, with their text.
    await works(world, 'one', { conversationId: 'conversation:another' });
    expect(sent(world, 'one')).toHaveLength(1);
    expect(sent(world, 'theirs')).toHaveLength(0);
  });

  test('an engine Station can still reach is stopped first', async () => {
    const world = open({ modelPerTurn: false });
    await works(world, 'one');
    world.adapter.keepsFailedStart = true;
    await fails(world, 'two', on);
    world.adapter.keepsFailedStart = false;
    const failed = world.adapter.starts.at(-1)!.threadId;
    await again(world, 'two', on);
    expect(world.adapter.stopped).toContain(failed);
  });

  test('only a person starts again: another caller stays blocked', async () => {
    const world = open({ person: undefined, modelPerTurn: false });
    await works(world, 'one');
    await fails(world, 'two', on);
    await blocked(world, 'two', { ...on, startAgain: true });
  });

  test('messages waiting behind the failed one go after it, in order, once the chat starts again', async () => {
    const world = open({ modelPerTurn: false });
    world.adapter.holdTurns = true;
    const first = await world.send('one', 'message one');
    expect(first.status, await first.clone().text()).toBe(200);
    for (const key of ['two', 'three']) {
      const queued = await world.send(key, `message ${key}`, {
        ...on,
        whenBusy: 'queue',
      });
      expect(queued.status, await queued.clone().text()).toBe(202);
    }
    world.adapter.holdTurns = false;
    world.adapter.failNextStart = new Error('The engine stopped answering.');
    world.adapter.complete();
    await eventually(() => expect(world.adapter.failNextStart).toBeUndefined());
    // Neither is lost or tried again, and a new one learns why at once.
    await blocked(world, 'four', { ...on, whenBusy: 'queue' });
    expect(world.adapter.turns).toHaveLength(1);
    const again = await world.send('four', 'message four', {
      ...on,
      whenBusy: 'queue',
      startAgain: true,
    });
    expect([200, 202]).toContain(again.status);
    await eventually(() => expect(world.adapter.turns).toHaveLength(4));
    expect(
      world.prompts().map((prompt) => /message (\w+)$/.exec(prompt)?.[1]),
    ).toEqual(['one', 'two', 'three', 'four']);
  });

  test('a late old engine adds nothing to the chat and does not break it', async () => {
    const world = await blockedChat();
    const old = world.adapter.starts.at(-1)!.threadId;
    await again(world, 'two', on);
    const event = {
      provider: 'claude' as const,
      threadId: old,
      createdAt: new Date().toISOString(),
    };
    for (const late of [
      { method: 'session.started', sessionId: old },
      { method: 'turn.started', turnId: 'late', prompt: 'LATE' },
      {
        method: 'content.text-delta',
        turnId: 'late',
        itemId: 'late',
        delta: 'LATE ANSWER',
      },
      { method: 'turn.completed', turnId: 'late', outputText: 'LATE ANSWER' },
    ])
      world.adapter.events.push({
        ...event,
        eventId: `late:${late.method}`,
        ...late,
      } as CanonicalRuntimeEvent);
    await works(world, 'three', on);
    expect(world.store.readSessionByThread(old)).toBeFalsy();
    expectWhole(world);
  });
});
