import { join } from 'node:path';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

/**
 * A conversation's newest Session may exist only as lineage: reserved, or
 * started and failed, with no Session row yet. Reading the conversation then
 * follows its earlier Session. When that newest Session recorded an owner
 * (someone else continued the chat, or a start was tried), only a reader of
 * that Session too may follow it back; one that never recorded an owner was
 * never started and is followed as before.
 */
const makeTempDir = trackTempDirs();
const OWNER = LOCAL_OPERATOR_PRINCIPAL_ID;
const PERSON = 'human:account:person-fixture';
const AT = '2026-09-24T00:00:00.000Z';

const as = (userId: string) =>
  sessionReadAuthorityFromRequest(userId, undefined, undefined);

function started(store: EventStore, threadId: string, userId: string) {
  store.appendEvent({
    eventId: `${threadId}:start`,
    threadId,
    sessionId: threadId,
    provider: 'claude',
    method: 'session.started',
    createdAt: AT,
    metadata: { userId, agentSlug: 'station' },
  });
}

type Branch = 'reset' | 'handoff' | 'plain';

/**
 * `root` is `rootOwner`'s chat; its newest Session `root:next` has no row
 * and, when `nextOwner` is given, recorded that owner's start.
 */
function fixture(branch: Branch, rootOwner: string, nextOwner?: string) {
  const store = new EventStore(
    join(makeTempDir('conversation-successor-'), 'orchestration.sqlite'),
  );
  store.upsertSession({
    provider: 'claude',
    threadId: 'root',
    status: 'closed',
    createdAt: AT,
    updatedAt: AT,
  });
  started(store, 'root', rootOwner);
  if (branch === 'reset')
    store.reserveConversationContextBoundary({
      boundaryId: 'boundary-next',
      conversationId: 'root',
      predecessorSessionId: 'root',
      successorSessionId: 'root:next',
      idempotencyKey: 'reset-key',
      policy: 'empty-next-cold-start',
      status: 'reserved',
      actorId: nextOwner ?? rootOwner,
      createdAt: AT,
    });
  else if (branch === 'handoff')
    store.reserveConversationHandoff({
      conversationId: 'root',
      predecessorSessionId: 'root',
      sessionId: 'root:next',
      idempotencyKey: 'handoff-key',
      messageDigest: 'handoff-message',
      targetAgentId: 'codex',
      targetEnvironmentId: 'environment-a',
      createdAt: AT,
    });
  else
    store.reserveNextConversationSession({
      conversationId: 'root',
      predecessorSessionId: 'root',
      proposedSessionId: 'root:next',
      createdAt: AT,
    });
  if (nextOwner) started(store, 'root:next', nextOwner);
  const service = new OrchestrationService({
    eventStore: store,
    eventBus: new EventBus(),
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    logger: { debug() {}, warn() {} },
    // The Station's owner reads every chat on it; a person reads their own.
    personalConversationAccess: {
      canRead: (requesterId: string) => requesterId === OWNER,
      ownerIds: () => undefined,
    },
  } as never);
  service.initialize();
  return { service, store };
}

const window = (service: OrchestrationService, userId: string) =>
  service.readConversationEventWindow('root', {
    turnLimit: 10,
    authority: as(userId),
  });

describe('a chat a person started and the owner continued', () => {
  test.each(['reset', 'handoff', 'plain'] as const)(
    '%s: the person no longer reads it through its earlier part',
    async (branch) => {
      const { service, store } = fixture(branch, PERSON, OWNER);
      try {
        expect(await window(service, PERSON)).toBeNull();
        expect(
          await service.readCurrentConversationSession('root', as(PERSON)),
        ).toBeNull();
        // The owner reads the chat's current Session through it.
        expect(
          (await service.readCurrentConversationSession('root', as(OWNER)))
            ?.session.threadId,
        ).toBe('root');
      } finally {
        store.close();
      }
    },
  );

  test.each(['reset', 'handoff'] as const)(
    '%s: the owner reads the whole chat',
    async (branch) => {
      const { service, store } = fixture(branch, PERSON, OWNER);
      try {
        expect((await window(service, OWNER))?.conversationId).toBe('root');
      } finally {
        store.close();
      }
    },
  );

  test.each(['reset', 'handoff', 'plain'] as const)(
    '%s: a newest Session that never recorded an owner is followed as before',
    async (branch) => {
      const { service, store } = fixture(branch, PERSON);
      try {
        expect(
          (await service.readCurrentConversationSession('root', as(PERSON)))
            ?.session.threadId,
        ).toBe('root');
      } finally {
        store.close();
      }
    },
  );
});

describe('the owner’s chat whose newest Session never started', () => {
  test.each(['reset', 'handoff', 'plain'] as const)(
    '%s: another person reads nothing of it, the owner reads it through its earlier part',
    async (branch) => {
      const { service, store } = fixture(branch, OWNER);
      try {
        expect(await window(service, PERSON)).toBeNull();
        expect(
          await service.readCurrentConversationSession('root', as(PERSON)),
        ).toBeNull();
        // Neither Session, read directly.
        expect(await service.readSession('root', as(PERSON))).toBeNull();
        expect(await service.readSession('root:next', as(PERSON))).toBeNull();
        // The reserved Session is no chat of its own, for the owner either:
        // opening the conversation lands on its earlier Session.
        expect(await service.readSession('root:next', as(OWNER))).toBeNull();
        // A reset opens as its fresh start over the earlier Session; the
        // other two open the earlier Session itself.
        expect(
          await service.resolveConversationOpen('root', as(OWNER)),
        ).toMatchObject(
          branch === 'reset'
            ? { status: 'fresh-context-ready' }
            : { status: 'resolved', currentSessionId: 'root' },
        );
        expect(
          (await service.readCurrentConversationSession('root', as(OWNER)))
            ?.session.threadId,
        ).toBe('root');
      } finally {
        store.close();
      }
    },
  );
});

test('a reset that failed after recording its start leaves the owner’s own chat readable', async () => {
  const { service, store } = fixture('reset', OWNER, OWNER);
  try {
    store.claimConversationContextBoundaryColdStart(
      'boundary-next',
      'start-command',
      AT,
    );
    store.releaseConversationContextBoundaryFailedClaim('boundary-next', AT);
    expect((await window(service, OWNER))?.conversationId).toBe('root');
    expect(
      (await service.readCurrentConversationSession('root', as(OWNER)))?.session
        .threadId,
    ).toBe('root');
  } finally {
    store.close();
  }
});

const may = (service: OrchestrationService, userId: string) => ({
  read: service.canUserReadConversation('root', as(userId)),
  rename: service.canUserRenameConversation('root', as(userId), false),
  usage: service.readThreadUsageTree('root', as(userId)).status === 'found',
  change:
    service.conversationWriteAccess('root', userId, undefined, false) ===
    'allowed',
});
const everything = { read: true, rename: true, usage: true, change: true };
const nothing = { read: false, rename: false, usage: false, change: false };

describe('what may be done with a chat before its reserved Session starts', () => {
  test.each(['reset', 'handoff'] as const)(
    '%s: its person as before, and nobody else',
    (branch) => {
      const { service, store } = fixture(branch, PERSON);
      try {
        expect(may(service, PERSON)).toEqual(everything);
        expect(may(service, 'human:account:somebody-else')).toEqual(nothing);
      } finally {
        store.close();
      }
    },
  );

  test.each(['reset', 'handoff'] as const)(
    '%s: not the person whose chat somebody else went on with',
    (branch) => {
      const { service, store } = fixture(branch, PERSON, OWNER);
      try {
        expect(may(service, PERSON)).toEqual(nothing);
      } finally {
        store.close();
      }
    },
  );

  test('the last Session that really exists decides, not the first one', () => {
    const { service, store } = fixture('plain', PERSON, OWNER);
    try {
      store.upsertSession({
        provider: 'claude',
        threadId: 'root:next',
        status: 'closed',
        createdAt: AT,
        updatedAt: AT,
      });
      store.reserveConversationContextBoundary({
        boundaryId: 'boundary-last',
        conversationId: 'root',
        predecessorSessionId: 'root:next',
        successorSessionId: 'root:last',
        idempotencyKey: 'last-key',
        policy: 'empty-next-cold-start',
        status: 'reserved',
        actorId: OWNER,
        createdAt: AT,
      });
      expect(may(service, PERSON)).toEqual(nothing);
    } finally {
      store.close();
    }
  });
});

test('Start fresh pressed again before a message answers with the same fresh start, only to its person', async () => {
  const { service, store } = fixture('reset', PERSON);
  const press = (userId: string) =>
    service.reserveConversationContextBoundary('root', as(userId), {
      policy: 'empty-next-cold-start',
      idempotencyKey: `again-${userId}`,
      expectedCurrentSessionId: 'root:next',
      actorId: userId,
    });
  try {
    expect((await press(PERSON)).successorSessionId).toBe('root:next');
    await expect(press('human:account:somebody-else')).rejects.toThrow();
    expect(store.conversationSessions('root')).toHaveLength(2);
  } finally {
    store.close();
  }
});
