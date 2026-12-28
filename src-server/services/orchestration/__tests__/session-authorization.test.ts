import {
  parseHostedTenantRegistry,
  sessionReadAuthorityFromRequest,
  tenantId,
} from '@kontourai/station-contracts/tenancy';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { registerOperatorOwnerSource } from '../../identity/operator-owner.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { SessionAuthorization } from '../session-authorization.js';

function authorization(owner: string | undefined) {
  return new SessionAuthorization({
    eventStore: {
      findSessionOwnerUserId: () => owner,
    } as never,
    personalConversationAccess: {
      // Every member of the personal account may read the operator's rows.
      canRead: (_requester, ownerId) => ownerId === LOCAL_OPERATOR_PRINCIPAL_ID,
      ownerIds: () => [LOCAL_OPERATOR_PRINCIPAL_ID],
    },
  });
}

describe('SessionAuthorization refuses every ownerless session (#2567)', () => {
  // No owner is recorded for an unknown or made-up id either, so this is
  // also the refusal of a guessed id.
  test.each([
    ['the local operator', LOCAL_OPERATOR_PRINCIPAL_ID, { localHome: true }],
    ['the operator credential', LOCAL_OPERATOR_PRINCIPAL_ID, {}],
    ['a paired device', 'human:device:phone', {}],
    ['a WhoIs identity', 'human:tailscale-serve:owner@github', {}],
  ] as const)('%s cannot read or command it', (_label, userId, options) => {
    const authz = authorization(undefined);
    const authority = sessionReadAuthorityFromRequest(
      userId,
      undefined,
      undefined,
      'localHome' in options ? { localHomePossession: true } : undefined,
    );
    expect(authz.canReadSession('made-up-id', authority)).toBe(false);
    expect(
      authz.canReadSessionForCommand('made-up-id', userId, undefined),
    ).toBe(false);
    // It has no one to notify, either.
    expect(authz.resolveSessionPresenceSubject('made-up-id')).toBeUndefined();
  });

  test('an internal command (no caller) keeps its reach', () => {
    expect(
      authorization(undefined).canReadSessionForCommand(
        'made-up-id',
        undefined,
        undefined,
      ),
    ).toBe(true);
  });

  test('an owned session is still read by its owner and account members', () => {
    const authz = authorization(LOCAL_OPERATOR_PRINCIPAL_ID);
    for (const userId of [LOCAL_OPERATOR_PRINCIPAL_ID, 'human:device:phone']) {
      expect(
        authz.canReadSession(
          'owned',
          sessionReadAuthorityFromRequest(userId, undefined, undefined),
        ),
      ).toBe(true);
    }
  });
});

describe('SessionAuthorization has no OS-alias owner bridge', () => {
  // A row whose recorded owner is this Station's former OS alias names no
  // principal. It used to be readable by a home-possession operator (#749);
  // with the bridge gone it is readable by no caller, however local.
  test('an alias-owned row is unreadable even by the home-possession operator', () => {
    const authz = authorization('released-os-alias');
    const localHome = sessionReadAuthorityFromRequest(
      LOCAL_OPERATOR_PRINCIPAL_ID,
      undefined,
      undefined,
      { localHomePossession: true },
    );
    expect(authz.canReadSession('released', localHome)).toBe(false);
    expect(
      authz.canReadSessionForCommand(
        'released',
        LOCAL_OPERATOR_PRINCIPAL_ID,
        undefined,
      ),
    ).toBe(false);
    // An alias is only its own literal id: a caller naming it is not a
    // principal the store could have recorded, and it gains nothing either.
    expect(
      authz.canReadSession(
        'released',
        sessionReadAuthorityFromRequest('paired-device', undefined, undefined),
      ),
    ).toBe(false);
    // The owner-narrowed store reads carry no alias either.
    expect(authz.transcriptOwnerConstraint(localHome)).toEqual({
      ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
      ownerUserIds: [LOCAL_OPERATOR_PRINCIPAL_ID],
    });
  });

  test('does not leak ownerless sessions across hosted callers', () => {
    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [{ id: tenantId('tenant'), authority: 'tenant.example.test' }],
    });
    const hosted = sessionReadAuthorityFromRequest(
      LOCAL_OPERATOR_PRINCIPAL_ID,
      { tenantId: tenantId('tenant') },
      registry,
    );
    expect(authorization('released-os-alias').canReadSession('x', hosted)).toBe(
      false,
    );
    expect(authorization(undefined).canReadSession('ownerless', hosted)).toBe(
      false,
    );
  });
});

test('personal sharing applies consistently to direct reads and transcript owner constraints', () => {
  const canRead = vi.fn(
    (requester: string, owner: string) =>
      requester === 'phone' &&
      ['desktop', LOCAL_OPERATOR_PRINCIPAL_ID].includes(owner),
  );
  const authz = new SessionAuthorization({
    eventStore: { findSessionOwnerUserId: () => 'desktop' } as never,
    personalConversationAccess: {
      canRead,
      ownerIds: (id) =>
        id === 'phone'
          ? ['phone', 'desktop', LOCAL_OPERATOR_PRINCIPAL_ID]
          : undefined,
    },
  });
  const phone = sessionReadAuthorityFromRequest('phone', undefined, undefined);
  expect(authz.canReadSession('conversation', phone)).toBe(true);
  expect(
    authz.canReadSessionForCommand('conversation', 'phone', undefined),
  ).toBe(true);
  expect(
    authz.canReadSessionForCommand('conversation', 'stranger', undefined),
  ).toBe(false);
  expect(authz.transcriptOwnerConstraint(phone).ownerUserIds).toEqual([
    'phone',
    'desktop',
    LOCAL_OPERATOR_PRINCIPAL_ID,
  ]);
  expect(
    authz.canReadSession('conversation', {
      userId: 'phone',
      mode: 'personal',
    } as never),
  ).toBe(false);
  expect(
    authz.transcriptOwnerConstraint({
      userId: 'phone',
      mode: 'personal',
    } as never).ownerUserIds,
  ).toBeUndefined();
});

test('personal sharing does not map a legacy OS-alias owner to the operator: no member reads alias-owned sessions', () => {
  // #2611 documented that sharing judged the alias as the local operator, so
  // every member of the operator's account read alias-owned rows. With the
  // alias bridge removed the alias is compared as the literal owner it is:
  // the production-shaped sharing policy (members read the operator's
  // sessions) admits nobody to it.
  const canRead = vi.fn(
    (requester: string, owner: string) =>
      ['phone', LOCAL_OPERATOR_PRINCIPAL_ID].includes(requester) &&
      owner === LOCAL_OPERATOR_PRINCIPAL_ID,
  );
  const withSharing = new SessionAuthorization({
    eventStore: { findSessionOwnerUserId: () => 'released-os-alias' } as never,
    personalConversationAccess: { canRead, ownerIds: () => undefined },
  });
  for (const [userId, options] of [
    ['phone', undefined],
    ['stranger', undefined],
    [LOCAL_OPERATOR_PRINCIPAL_ID, undefined],
    [LOCAL_OPERATOR_PRINCIPAL_ID, { localHomePossession: true as const }],
  ] as const) {
    expect(
      withSharing.canReadSession(
        'released',
        sessionReadAuthorityFromRequest(userId, undefined, undefined, options),
      ),
      userId,
    ).toBe(false);
    expect(
      withSharing.canReadSessionForCommand('released', userId, undefined),
    ).toBe(false);
  }
  // The sharing policy was asked about the alias itself, never the operator.
  expect(canRead).toHaveBeenCalledWith('phone', 'released-os-alias');
  expect(canRead).not.toHaveBeenCalledWith(
    expect.anything(),
    LOCAL_OPERATOR_PRINCIPAL_ID,
  );
});

test('hosted reads never consult the personal sharing policy', () => {
  const canRead = vi.fn(() => true);
  const ownerIds = vi.fn(() => ['anyone']);
  const authz = new SessionAuthorization({
    requireTenantExecutionContext: () => true,
    eventStore: {
      findSessionOwnerUserId: () => 'different-owner',
      readSessions: () => [],
    } as never,
    personalConversationAccess: { canRead, ownerIds },
  });
  const registry = parseHostedTenantRegistry({
    schemaVersion: 1,
    tenants: [{ id: tenantId('tenant'), authority: 'tenant.example.test' }],
  });
  const authority = sessionReadAuthorityFromRequest(
    'reader',
    { tenantId: tenantId('tenant') },
    registry,
  );
  expect(authz.canReadSession('conversation', authority)).toBe(false);
  expect(
    authz.canReadSessionForCommand('conversation', 'reader', undefined),
  ).toBe(false);
  expect(
    authz.transcriptOwnerConstraint(authority).ownerUserIds,
  ).toBeUndefined();
  expect(canRead).not.toHaveBeenCalled();
  expect(ownerIds).not.toHaveBeenCalled();
});

describe('SessionAuthorization.sessionActingPrincipal (Station #90 lane D)', () => {
  function actingPrincipal(
    owner: string | undefined,
    options: { hosted?: boolean } = {},
  ) {
    return new SessionAuthorization({
      eventStore: {
        findSessionOwnerAttribution: () => ({
          ...(owner ? { ownerUserId: owner } : {}),
          unattributedAgent: false,
        }),
      } as never,
      requireTenantExecutionContext: () => options.hosted === true,
    }).sessionActingPrincipal('thread');
  }

  test('reads the recorded owner, and never infers one', () => {
    expect(actingPrincipal('human:test:alice')).toEqual({
      id: 'human:test:alice',
      source: 'session-owner',
    });
    // No alias bridge: an alias-owned row acts for its literal owner, which
    // is not the local operator.
    expect(actingPrincipal('released-os-alias')).toEqual({
      id: 'released-os-alias',
      source: 'session-owner',
    });
    // An ownerless session acts for no one: nothing maps it to the local
    // operator any more.
    expect(actingPrincipal(undefined)).toBeUndefined();
  });

  test('a session an agent started without a verified principal acts for no one, whatever owner it records (B2)', () => {
    const authz = (unattributedAgent: boolean) =>
      new SessionAuthorization({
        eventStore: {
          findSessionOwnerAttribution: () => ({
            ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
            unattributedAgent,
          }),
        } as never,
      }).sessionActingPrincipal('child');
    expect(authz(true)).toBeUndefined();
    expect(authz(false)).toEqual({
      id: LOCAL_OPERATOR_PRINCIPAL_ID,
      source: 'session-owner',
    });
  });

  test('an ownerless session acts for no one on a hosted host either', () => {
    expect(actingPrincipal(undefined, { hosted: true })).toBeUndefined();
    expect(actingPrincipal('human:test:alice', { hosted: true })).toEqual({
      id: 'human:test:alice',
      source: 'session-owner',
    });
  });
});

test.each(['bind', 'hydrate'] as const)(
  'tenant %s keeps a stable authority snapshot until the next explicit update',
  (mode) => {
    const context = { tenantId: tenantId('alpha'), source: 'session' as const };
    const session = {
      threadId: 'thread',
      provider: 'claude' as const,
      status: 'ready' as const,
      createdAt: '2026-12-06T00:00:00.000Z',
      updatedAt: '2026-12-06T00:00:00.000Z',
      tenantExecutionContext: context,
    };
    const authz = new SessionAuthorization({
      eventStore: { findSessionOwnerUserId: () => 'reader' } as never,
      requireTenantExecutionContext: () => true,
      validateRecoveredTenantExecutionContext: (value) => value,
    });
    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [
        { id: tenantId('alpha'), authority: 'alpha.example.test' },
        { id: tenantId('beta'), authority: 'beta.example.test' },
      ],
    });
    const authority = sessionReadAuthorityFromRequest(
      'reader',
      { tenantId: tenantId('alpha') },
      registry,
    );
    const update = () =>
      mode === 'bind'
        ? authz.bindTenantContext('thread', context)
        : authz.hydratePersistedTenantContexts([session]);
    update();
    const current = authz.captureReadCurrentness();
    context.tenantId = tenantId('beta');
    expect(authz.canReadSession('thread', authority)).toBe(true);
    authz.hydratePersistedTenantContexts([]);
    expect(current()).toBe(true);
    update();
    expect(current()).toBe(false);
    expect(authz.canReadSession('thread', authority)).toBe(false);
  },
);

describe('a command needs the right to change a Session, not only to read it (RD-7)', () => {
  const PERSON = 'human:tailscale-serve:someone@example.test';
  const READER = 'human:tailscale-serve:reader@example.test';
  const STATION = 'station:22222222-2222-4222-8222-222222222222';
  function changing(owner: string) {
    return new SessionAuthorization({
      eventStore: { findSessionOwnerUserId: () => owner } as never,
      personalConversationAccess: {
        // The operator may read every Session here; READER stands for a
        // person who may read somebody else's, through a Project say.
        canRead: (requester) =>
          requester === LOCAL_OPERATOR_PRINCIPAL_ID || requester === READER,
        ownerIds: () => [LOCAL_OPERATOR_PRINCIPAL_ID],
      },
    });
  }

  test('the operator with full standing changes a person’s draft; through a narrowed device only their own', () => {
    const authz = changing(PERSON);
    expect(
      authz.canChangeSessionForCommand(
        'draft',
        LOCAL_OPERATOR_PRINCIPAL_ID,
        undefined,
      ),
    ).toBe(true);
    expect(
      authz.canChangeSessionForCommand(
        'draft',
        LOCAL_OPERATOR_PRINCIPAL_ID,
        undefined,
        true,
      ),
    ).toBe(false);
    expect(
      changing(LOCAL_OPERATOR_PRINCIPAL_ID).canChangeSessionForCommand(
        'draft',
        LOCAL_OPERATOR_PRINCIPAL_ID,
        undefined,
        true,
      ),
    ).toBe(true);
  });

  test('a person who may read somebody’s Session cannot change it; its owner can', () => {
    const authz = changing(PERSON);
    expect(
      authz.canReadSession(
        'draft',
        sessionReadAuthorityFromRequest(READER, undefined, undefined),
      ),
    ).toBe(true);
    expect(authz.canChangeSessionForCommand('draft', READER, undefined)).toBe(
      false,
    );
    expect(authz.canChangeSessionForCommand('draft', PERSON, undefined)).toBe(
      true,
    );
  });

  test('another Station changes only a draft of its own', () => {
    for (const owner of [LOCAL_OPERATOR_PRINCIPAL_ID, PERSON])
      expect(
        changing(owner).canChangeSessionForCommand('draft', STATION, undefined),
        owner,
      ).toBe(false);
    expect(
      changing(STATION).canChangeSessionForCommand('draft', STATION, undefined),
    ).toBe(true);
  });

  describe('a chat with a part that is somebody else’s', () => {
    const PHONE = 'human:device:old-phone';
    const GUEST_PHONE = 'human:device:guest-phone';
    const ANOTHERS = [PERSON, GUEST_PHONE];
    beforeEach(() =>
      registerOperatorOwnerSource({
        isOperatorOwned: (id) => id === PHONE,
        isOpen: (id) => id === 'human:tailscale-serve:open@example.test',
        isAnothers: (id) => ANOTHERS.includes(id),
        operatorOwnedIds: () => [LOCAL_OPERATOR_PRINCIPAL_ID, PHONE],
      }),
    );
    afterEach(() => registerOperatorOwnerSource(undefined));

    /** One chat, a Session for each owner; the owner goes on in the last. */
    function chat(owners: readonly (string | undefined)[]) {
      const sessions = owners.map((_owner, index) => ({
        sessionId: `s${index}`,
        conversationId: 's0',
      }));
      const store = {
        findSessionOwnerUserId: vi.fn((id: string) => owners[+id.slice(1)]),
        conversationForSession: vi.fn((id: string) =>
          sessions.find(({ sessionId }) => sessionId === id),
        ),
        conversationSessions: vi.fn((id: string) =>
          id === 's0' ? sessions : [],
        ),
      };
      const authz = new SessionAuthorization({
        eventStore: store as never,
        personalConversationAccess: {
          canRead: (requester) => requester === LOCAL_OPERATOR_PRINCIPAL_ID,
          ownerIds: () => [LOCAL_OPERATOR_PRINCIPAL_ID],
        },
      });
      const last = `s${owners.length - 1}`;
      const may = (who: string | undefined, narrowed = false) => ({
        write: authz.canChangeSessionForCommand(last, who, undefined, narrowed),
        end: authz.canEndSessionForCommand(last, who, undefined, narrowed),
      });
      return { may, store };
    }
    const ME = LOCAL_OPERATOR_PRINCIPAL_ID;
    const BOTH = { write: true, end: true };

    test.each([
      ['begun by a sign-in', [PERSON, ME]],
      ['begun under a device of theirs', [GUEST_PHONE, ME]],
      ['in the middle', [ME, PERSON, ME]],
      [
        'begun by an unanswered sign-in, then theirs',
        ['human:tailscale-serve:open@example.test', PERSON, ME],
      ],
    ])(
      '%s: the owner writes nothing and still ends what runs',
      (_case, owners) => {
        const { may } = chat(owners);
        // From this computer or their phone (`narrowed`), or their Agent, which
        // acts as them.
        for (const narrowed of [false, true])
          expect(may(ME, narrowed)).toEqual({ write: false, end: true });
        expect(may(PHONE)).toEqual({ write: false, end: true });
        // Station's own steps keep their reach.
        expect(may(undefined)).toEqual(BOTH);
      },
    );

    test.each<[string, readonly (string | undefined)[]]>([
      ['their own chat', [ME]],
      ['their own chat that moved to a new Session', [ME, ME, ME]],
      ['begun on an older or removed phone of theirs', [PHONE, ME]],
      [
        'a sign-in nobody has answered for',
        ['human:tailscale-serve:open@example.test', ME],
      ],
      ['an old part that names nobody', [undefined, ME]],
      ['an old display name', ['old-host-name', ME]],
      [
        'a guest account nobody is asked about',
        ['human:deployment:acme:kim', ME],
      ],
      ['a connected Station', [STATION, ME]],
      [
        'an Agent’s or Station’s own work',
        ['agent:helper', 'service:jobs', ME],
      ],
      ['a device Station no longer has', ['human:device:gone', ME]],
    ])('%s: nothing is different', (_case, owners) => {
      const { may } = chat(owners);
      for (const narrowed of [false, true])
        expect(may(ME, narrowed)).toEqual(BOTH);
      expect(may(PHONE)).toEqual(BOTH);
    });

    test('whoever began it, and another Station, are answered as before', () => {
      const { may } = chat([PERSON, ME]);
      expect(may(PERSON)).toEqual({ write: false, end: false });
      expect(may(STATION)).toEqual({ write: false, end: false });
      expect(chat([PERSON]).may(PERSON)).toEqual(BOTH);
      expect(chat([STATION, STATION]).may(STATION)).toEqual(BOTH);
    });

    test('one read of the chat, one owner per Session and only once; it ends at the first no', () => {
      const own = chat([ME]);
      own.may(ME);
      expect(own.store.conversationSessions).toHaveBeenCalledTimes(1);
      const long = chat(Array.from({ length: 200 }, () => ME));
      long.may(ME);
      expect(long.store.conversationSessions).toHaveBeenCalledTimes(1);
      expect(long.store.findSessionOwnerUserId).toHaveBeenCalledTimes(200);
      long.may(ME);
      expect(long.store.findSessionOwnerUserId).toHaveBeenCalledTimes(200);
      const theirs = chat([PERSON, ...Array.from({ length: 200 }, () => ME)]);
      theirs.may(ME);
      // The Session itself, and the first.
      expect(theirs.store.findSessionOwnerUserId).toHaveBeenCalledTimes(2);
    });
  });

  test('a Session with no owner is changed by no one', () => {
    const authz = new SessionAuthorization({
      eventStore: { findSessionOwnerUserId: () => undefined } as never,
    });
    expect(
      authz.canChangeSessionForCommand(
        'draft',
        LOCAL_OPERATOR_PRINCIPAL_ID,
        undefined,
      ),
    ).toBe(false);
  });
});

// A chat's next Session is reserved before it starts. Until it records an
// owner of its own, it is whose the Session before it on the server-written
// lineage is (the route-level cases: `reserved-session-owner.routes.test.ts`).
describe('a reserved Session is whose its lineage is', () => {
  const MEMBER = 'human:account:member';
  type Recorded = {
    ownerUserId?: string;
    unattributedAgent: boolean;
    narrowedDevice?: boolean;
  };
  /** Sessions by id: their lineage link and what their own records say. */
  function lineageStore(
    sessions: Record<
      string,
      { conversationId: string; predecessor?: string; recorded?: Recorded }
    >,
    options: { failing?: boolean } = {},
  ) {
    const recorded = (id: string): Recorded =>
      sessions[id]?.recorded ?? { unattributedAgent: false };
    return new SessionAuthorization({
      eventStore: {
        findSessionOwnerUserId: (id: string) => recorded(id).ownerUserId,
        findSessionOwnerAttribution: (id: string) => {
          if (options.failing) throw new Error('store unreadable');
          return recorded(id);
        },
        conversationForSession: (id: string) =>
          sessions[id]
            ? {
                conversationId: sessions[id].conversationId,
                sessionId: id,
                ordinal: 0,
                createdAt: '2026-12-24T00:00:00.000Z',
                ...(sessions[id].predecessor
                  ? { predecessorSessionId: sessions[id].predecessor }
                  : {}),
              }
            : undefined,
      } as never,
    });
  }

  test('a member’s own chat stays theirs after a reset, and nobody else gets it', () => {
    const authz = lineageStore({
      chat: {
        conversationId: 'chat',
        recorded: { ownerUserId: MEMBER, unattributedAgent: false },
      },
      next: { conversationId: 'chat', predecessor: 'chat' },
    });
    expect(authz.sessionOwnerUserId('next')).toBe(MEMBER);
    expect(authz.canChangeSessionForCommand('next', MEMBER, undefined)).toBe(
      true,
    );
    expect(
      authz.canChangeSessionForCommand(
        'next',
        'human:account:other',
        undefined,
      ),
    ).toBe(false);
    expect(authz.sessionActingPrincipal('next')).toMatchObject({ id: MEMBER });
  });

  test('a reset by a limited phone keeps its limit for acting, and reading asks only what the Session records', () => {
    const authz = lineageStore({
      chat: {
        conversationId: 'chat',
        recorded: {
          ownerUserId: MEMBER,
          unattributedAgent: false,
          narrowedDevice: true,
        },
      },
      next: { conversationId: 'chat', predecessor: 'chat' },
    });
    // Sending and stopping on the reserved Session: its lineage's owner, and
    // the limit that owner's turn carried; a reset lifts nothing.
    expect(authz.sessionActingPrincipal('next')).toMatchObject({
      id: MEMBER,
      narrowed: true,
    });
    expect(authz.canChangeSessionForCommand('next', MEMBER, undefined)).toBe(
      true,
    );
    // Reading: the reserved Session's own records name nobody, so it is read
    // through the Session before it, never as an empty chat of its own.
    const reader = sessionReadAuthorityFromRequest(
      MEMBER,
      undefined,
      undefined,
    );
    expect(authz.canReadSession('chat', reader)).toBe(true);
    expect(authz.canReadSession('next', reader)).toBe(false);
  });

  test('back across several reserved Sessions to the first with an owner on record', () => {
    const authz = lineageStore({
      chat: {
        conversationId: 'chat',
        recorded: { ownerUserId: MEMBER, unattributedAgent: false },
      },
      failed: { conversationId: 'chat', predecessor: 'chat' },
      next: { conversationId: 'chat', predecessor: 'failed' },
    });
    expect(authz.sessionOwnerUserId('next')).toBe(MEMBER);
  });

  test.each([
    [
      'no owner on record anywhere',
      {
        chat: { conversationId: 'chat' },
        next: { conversationId: 'chat', predecessor: 'chat' },
      },
      {},
    ],
    [
      'a link into another conversation',
      {
        theirs: {
          conversationId: 'theirs',
          recorded: { ownerUserId: MEMBER, unattributedAgent: false },
        },
        next: { conversationId: 'chat', predecessor: 'theirs' },
      },
      {},
    ],
    [
      'a Session started for nobody on the way',
      {
        chat: {
          conversationId: 'chat',
          recorded: { ownerUserId: MEMBER, unattributedAgent: false },
        },
        nobodys: {
          conversationId: 'chat',
          predecessor: 'chat',
          recorded: { unattributedAgent: true },
        },
        next: { conversationId: 'chat', predecessor: 'nobodys' },
      },
      {},
    ],
    [
      'a store that cannot say',
      {
        chat: {
          conversationId: 'chat',
          recorded: { ownerUserId: MEMBER, unattributedAgent: false },
        },
        next: { conversationId: 'chat', predecessor: 'chat' },
      },
      { failing: true },
    ],
  ] as const)('unknown, and nobody gets in: %s', (_case, sessions, options) => {
    const authz = lineageStore(sessions as never, options);
    expect(authz.sessionOwnerUserId('next')).toBeUndefined();
    expect(authz.canChangeSessionForCommand('next', MEMBER, undefined)).toBe(
      false,
    );
    // An unreadable store throws here as it always has (its callers refuse
    // on a throw); otherwise the Session acts for nobody.
    if ('failing' in options)
      expect(() => authz.sessionActingPrincipal('next')).toThrow();
    else expect(authz.sessionActingPrincipal('next')).toBeUndefined();
  });

  test('a start in flight for the Session names its own owner first', () => {
    const authz = lineageStore({
      chat: {
        conversationId: 'chat',
        recorded: { ownerUserId: MEMBER, unattributedAgent: false },
      },
      next: { conversationId: 'chat', predecessor: 'chat' },
    });
    authz.bindStartOwner('next', 'human:account:starter');
    expect(authz.commandOwnerUserId('next')).toBe('human:account:starter');
  });
});
