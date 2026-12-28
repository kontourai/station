/**
 * What a chat waited for on GitHub reaches it through the composition the
 * runtime uses and the real inbox, and only while the chat is the Station
 * owner's own: Station read GitHub with its owner's sign-in.
 */
import { join } from 'node:path';
import type { AutomationEvent } from '@kontourai/station-contracts/automation';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { registerOperatorOwnerSource } from '../../../services/identity/operator-owner.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION } from '../../../services/orchestration/session-owner-attribution.js';
import { ThreadInboxDelivery } from '../../../services/orchestration/thread-inbox.js';
import { configureGitHubWatches } from '../github-watch-composition.js';

const makeHome = trackTempDirs();
const CHAT = 'chat-1';
const PHONE = 'human:device:old-phone';
const MEMBER = 'human:deployment:mira';
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
  registerOperatorOwnerSource(undefined);
});

function finishedRun(id: string): AutomationEvent {
  const at = new Date().toISOString();
  return {
    schemaVersion: 1,
    eventId: `evt-${id}`,
    sourceId: 'source-1',
    sourceKind: 'github-webhook',
    type: 'github.workflow_run.completed',
    semanticKey: `workflow_run:${id}:1:completed`,
    occurredAt: at,
    receivedAt: at,
    fields: {
      repository: 'acme/widgets',
      'workflow.path': '.github/workflows/ci.yml',
      'run.id': id,
      'run.run_attempt': '1',
      'run.conclusion': 'failure',
      'run.head_branch': 'main',
      'run.head_sha': 'a'.repeat(40),
    },
  };
}

function composed() {
  const home = makeHome('github-watch-owners-chat-');
  /** Whose the chat's Sessions are; a missing one is nobody's. */
  const owners = new Map<string, string>([[CHAT, LOCAL_OPERATOR_PRINCIPAL_ID]]);
  /** The Session the chat runs in now. */
  const current = new Map<string, string>();
  const eventStore = new EventStore(join(home, 'events.sqlite'));
  const at = new Date().toISOString();
  eventStore.upsertSession({
    threadId: CHAT,
    provider: 'claude',
    status: 'closed',
    createdAt: at,
    updatedAt: at,
  });
  const start = vi.fn(async () => ({ outcome: 'indeterminate' as const }));
  const inbox = new ThreadInboxDelivery({
    store: eventStore.threadInboxStore(),
    subscribe: () => () => {},
    currentSessionId: (id) => current.get(id) ?? id,
    conversationOf: (id) => id,
    // The chat is busy: what is queued can be read before anything runs.
    coordinatorBusy: () => true,
    foldEvents: () => [],
    headSequence: () => 0,
    hasPossibleEffect: () => ({ kind: 'available', active: false }),
    mayContinue: () => true,
    inspectDelivery: () => ({ outcome: 'not-received' }),
    start,
    logger: { warn: () => undefined },
  });
  let reachable = true;
  let unreadable = false;
  /** Every pull request GitHub was asked about. */
  const reads: string[] = [];
  const context = {
    configLoader: { getProjectHomeDir: () => home },
    eventBus: new EventBus(),
    orchestrationEventStore: eventStore as EventStore | undefined,
    orchestrationService: {
      currentConversationSessionId: (id: string) => current.get(id) ?? id,
      sessionRecordedOwnerId: (id: string) => {
        if (unreadable) throw new Error('The chat cannot be read.');
        return owners.get(id);
      },
    } as object | undefined,
    logger: { warn: () => undefined },
  };
  const {
    reactiveWatches,
    githubWebhookIntake,
    unsubscribeReactiveWatchFlush,
  } = configureGitHubWatches(
    context as never,
    {
      threadInbox: () => (reachable ? inbox : undefined),
      pullRequestProviders: () => [
        {
          id: 'github',
          canServeHost: () => true,
          getFeedbackObservation: async (_context: unknown, ref: string) => {
            reads.push(ref);
            return { state: 'unavailable', cause: 'error', reason: 'later' };
          },
        },
      ],
    } as never,
    {} as never,
    {} as never,
  );
  const watches = reactiveWatches!;
  cleanup.push(() => {
    unsubscribeReactiveWatchFlush?.();
    githubWebhookIntake?.close();
    watches.close();
    void inbox.stop();
    eventStore.close();
  });
  return {
    context,
    eventStore,
    owners,
    current,
    start,
    watches,
    reads,
    unreadable: (next: boolean) => {
      unreadable = next;
    },
    /** What lies in the chat's inbox, as stored. */
    queued: () =>
      eventStore
        .threadInboxStore()
        .list(CHAT)
        .map(({ key, payload }) => ({ key, payload: JSON.parse(payload) })),
    inboxReachable: (next: boolean) => {
      reachable = next;
    },
    wait: (ownerUserId = LOCAL_OPERATOR_PRINCIPAL_ID, sessionId = CHAT) =>
      watches.registerWorkflowRunWatch({
        sessionId,
        conversationId: CHAT,
        ownerUserId,
        repository: 'acme/widgets',
      }),
  };
}

describe('a chat hears from GitHub only while it is the owner’s own', () => {
  test('the owner’s chat gets the message, as work set off from outside', async () => {
    const c = composed();
    expect(c.wait().status).toBe('armed');
    expect(await c.watches.handleEvent(finishedRun('9001'))).toHaveLength(1);
    expect(c.queued()).toEqual([
      {
        key: expect.stringMatching(/^reactive-watch:/),
        payload: expect.objectContaining({
          message: expect.stringContaining('acme/widgets'),
          actor: {
            userId: LOCAL_OPERATOR_PRINCIPAL_ID,
            ownerAttribution: UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
          },
        }),
      },
    ]);
  });

  test.each([
    ['belongs to another person', MEMBER],
    ['was started on a device that is not the owner’s', PHONE],
    ['has no owner at all', undefined],
  ])('a chat that now %s gets nothing', async (_what, owner) => {
    const c = composed();
    c.wait();
    if (owner) c.owners.set(CHAT, owner);
    else c.owners.delete(CHAT);
    expect(await c.watches.handleEvent(finishedRun('9001'))).toEqual([]);
    expect(c.queued()).toEqual([]);
    expect(c.start).not.toHaveBeenCalled();
    expect(c.watches.listPendingWakes(CHAT)).toEqual([]);
  });

  test('the Session the chat runs in now decides, not the one that began to wait', async () => {
    const c = composed();
    c.wait();
    c.owners.set('chat-1-next', MEMBER);
    c.current.set(CHAT, 'chat-1-next');
    expect(await c.watches.handleEvent(finishedRun('9001'))).toEqual([]);
    expect(c.queued()).toEqual([]);

    const own = composed();
    own.wait();
    own.owners.set('chat-1-next', LOCAL_OPERATOR_PRINCIPAL_ID);
    own.current.set(CHAT, 'chat-1-next');
    expect(await own.watches.handleEvent(finishedRun('9001'))).toHaveLength(1);
    expect(own.queued()).toHaveLength(1);
  });

  test('an earlier part that is somebody else’s decides, too', async () => {
    const c = composed();
    c.wait();
    c.owners.set(CHAT, MEMBER);
    c.owners.set('chat-1-next', LOCAL_OPERATOR_PRINCIPAL_ID);
    c.current.set(CHAT, 'chat-1-next');
    expect(await c.watches.handleEvent(finishedRun('9001'))).toEqual([]);
    expect(c.queued()).toEqual([]);
    expect(c.watches.listPendingWakes(CHAT)).toEqual([]);
  });

  test('a message that could not be handed over is not handed over later to somebody else', async () => {
    const c = composed();
    c.wait();
    c.inboxReachable(false);
    expect(await c.watches.handleEvent(finishedRun('9001'))).toEqual([]);
    expect(c.watches.listPendingWakes(CHAT)).toHaveLength(1);
    c.inboxReachable(true);
    c.owners.set(CHAT, MEMBER);
    expect(await c.watches.flushPendingWakes()).toEqual([]);
    expect(c.queued()).toEqual([]);
    // Settled: it does not come up again once the chat is the owner's.
    expect(c.watches.listPendingWakes(CHAT)).toEqual([]);
    c.owners.set(CHAT, LOCAL_OPERATOR_PRINCIPAL_ID);
    expect(await c.watches.flushPendingWakes()).toEqual([]);
    expect(c.queued()).toEqual([]);
  });

  test('a refused wait ends: GitHub is not read for it again, and its place is free', async () => {
    const c = composed();
    const pullRequest = () =>
      c.watches.registerPullRequestWatch({
        sessionId: CHAT,
        conversationId: CHAT,
        ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
        repository: 'acme/widgets',
        pullRequestNumber: 7,
        until: 'checks',
      });
    pullRequest();
    // The control: for the owner's chat, Station looks at the pull request.
    await c.watches.handleEvent(finishedRun('9001'));
    expect(c.reads).toHaveLength(1);

    c.owners.set(CHAT, MEMBER);
    await c.watches.handleEvent(finishedRun('9002'));
    expect(c.reads).toHaveLength(1);
    expect(c.watches.listWatches(CHAT)).toEqual([
      expect.objectContaining({
        state: 'cancelled',
        terminalReason: 'chat_not_owners',
      }),
    ]);
    // It stays ended, also when the chat is the owner's again; they can ask anew.
    c.owners.set(CHAT, LOCAL_OPERATOR_PRINCIPAL_ID);
    await c.watches.handleEvent(finishedRun('9003'));
    expect(c.reads).toHaveLength(1);
    expect(pullRequest().status).toBe('armed');
    await c.watches.handleEvent(finishedRun('9004'));
    expect(c.reads).toHaveLength(2);
  });

  test('when Station cannot tell whose chat it is, nothing is handed over and nothing ends', async () => {
    const c = composed();
    c.wait();
    c.inboxReachable(false);
    await c.watches.handleEvent(finishedRun('9001'));
    c.inboxReachable(true);
    c.unreadable(true);
    expect(await c.watches.flushPendingWakes()).toEqual([]);
    expect(await c.watches.handleEvent(finishedRun('9002'))).toEqual([]);
    expect(c.queued()).toEqual([]);
    c.unreadable(false);
    expect(await c.watches.flushPendingWakes()).toHaveLength(1);
    expect(c.queued()).toHaveLength(1);
  });

  type Composed = ReturnType<typeof composed>;
  /** Each makes Station unable to tell whose chat it is, and returns the way back. */
  const cannotTell: [string, (c: Composed) => () => void][] = [
    [
      'the chats’ store is missing',
      (c) => {
        const { orchestrationEventStore } = c.context;
        c.context.orchestrationEventStore = undefined;
        return () => {
          c.context.orchestrationEventStore = orchestrationEventStore;
        };
      },
    ],
    [
      'the chats’ service is missing',
      (c) => {
        const { orchestrationService } = c.context;
        c.context.orchestrationService = undefined;
        return () => {
          c.context.orchestrationService = orchestrationService;
        };
      },
    ],
    [
      'the chat’s record cannot be read',
      (c) => {
        const read = vi
          .spyOn(c.eventStore, 'conversationForSession')
          .mockImplementation(() => {
            throw new Error('database is locked');
          });
        return () => read.mockRestore();
      },
    ],
    [
      'the chat’s owner cannot be read',
      (c) => {
        c.unreadable(true);
        return () => c.unreadable(false);
      },
    ],
    [
      'the chat’s new Session is starting and names no owner yet',
      (c) => {
        c.current.set(CHAT, 'chat-1-next');
        return () => {
          c.owners.set('chat-1-next', LOCAL_OPERATOR_PRINCIPAL_ID);
        };
      },
    ],
    [
      'Station is still asking whose the phone is',
      (c) => {
        let open = true;
        registerOperatorOwnerSource({
          isOperatorOwned: (id) => id === PHONE && !open,
          isOpen: (id) => id === PHONE && open,
          operatorOwnedIds: () => [LOCAL_OPERATOR_PRINCIPAL_ID],
        });
        c.owners.set(CHAT, PHONE);
        return () => {
          open = false;
        };
      },
    ],
    [
      'whose device it was cannot be read',
      (c) => {
        const source = (isOperatorOwned: (id: string) => boolean) =>
          registerOperatorOwnerSource({
            isOperatorOwned,
            operatorOwnedIds: () => [LOCAL_OPERATOR_PRINCIPAL_ID, PHONE],
          });
        c.owners.set(CHAT, PHONE);
        source(() => {
          throw new Error('The devices cannot be read.');
        });
        return () => source((id) => id === PHONE);
      },
    ],
  ];
  test.each(cannotTell)(
    'while %s, the wait stays: nothing is read or handed over, and it goes on after',
    async (_what, make) => {
      const c = composed();
      c.wait();
      c.watches.registerPullRequestWatch({
        sessionId: CHAT,
        conversationId: CHAT,
        ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
        repository: 'acme/widgets',
        pullRequestNumber: 7,
        until: 'checks',
      });
      const undo = make(c);
      expect(await c.watches.handleEvent(finishedRun('9001'))).toEqual([]);
      expect(c.reads).toEqual([]);
      expect(c.queued()).toEqual([]);
      expect(c.watches.listWatches(CHAT).map(({ state }) => state)).toEqual([
        'armed',
        'armed',
      ]);
      undo();
      expect(await c.watches.handleEvent(finishedRun('9002'))).toHaveLength(1);
      expect(c.reads).toHaveLength(1);
      expect(c.queued()).toHaveLength(1);
    },
  );

  test('a chat that is really gone ends the wait: the store is there and has no record of it', async () => {
    const c = composed();
    c.wait();
    // Its owner is still known: the missing record alone decides.
    c.eventStore.deleteConversationLineageRows([CHAT]);
    expect(await c.watches.handleEvent(finishedRun('9001'))).toEqual([]);
    expect(c.queued()).toEqual([]);
    expect(c.watches.listWatches(CHAT)).toEqual([
      expect.objectContaining({
        state: 'cancelled',
        terminalReason: 'chat_not_owners',
      }),
    ]);
  });

  test('what another person’s chat began to wait for before is not delivered', async () => {
    const c = composed();
    c.wait(MEMBER);
    c.owners.set(CHAT, MEMBER);
    expect(await c.watches.handleEvent(finishedRun('9001'))).toEqual([]);
    expect(c.queued()).toEqual([]);
  });

  test('a Session that is not one of the chat’s delivers nothing into it', async () => {
    const c = composed();
    c.wait(LOCAL_OPERATOR_PRINCIPAL_ID, 'a-session-of-another-chat');
    expect(await c.watches.handleEvent(finishedRun('9001'))).toEqual([]);
    expect(c.queued()).toEqual([]);
  });

  test('a chat from a device of the owner’s is the owner’s', async () => {
    registerOperatorOwnerSource({
      isOperatorOwned: (id) => id === PHONE,
      operatorOwnedIds: () => [LOCAL_OPERATOR_PRINCIPAL_ID, PHONE],
    });
    const c = composed();
    c.wait();
    c.owners.set(CHAT, PHONE);
    expect(await c.watches.handleEvent(finishedRun('9001'))).toHaveLength(1);
    expect(c.queued()).toHaveLength(1);
  });
});
