import { join } from 'node:path';
import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { registerOperatorOwnerSource } from '../../identity/operator-owner.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import type { AccessState } from '../../ssh/environment-security-service.js';
import {
  ACCESS_ENDED_CODE,
  ENGINE_OWNER_ONLY_CODE,
  NOT_CONTINUED_REASON,
} from '../coding-engine-for-others.js';
import { EventBus } from '../event-bus';
import { EventStore } from '../event-store';
import { OrchestrationService } from '../orchestration-service';
import type { RecoveryDispatchAdapter } from '../recovery-dispatch-adapter.js';
import { StationItself } from '../station-itself.js';

/**
 * The rule at the service, behind every route (`POST
 * /api/orchestration/commands` included): a chat that is not the Station
 * owner's starts and reaches no coding engine, before anything starts; the
 * owner's own chat is unchanged.
 */
const NOW = '2026-12-24T10:00:00.000Z';
const OWNER = LOCAL_OPERATOR_PRINCIPAL_ID;
const MEMBER = 'human:tailscale-serve:member@example.test';

const makeTempDir = trackTempDirs();
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture(
  stored: Record<string, string | undefined> = {},
  accessState?: (principalId: string) => AccessState,
  provider: 'claude' | 'station-agent' = 'claude',
) {
  const directory = makeTempDir('station-engine-for-others-');
  const store = new EventStore(join(directory, 'events.sqlite'));
  const seedChat = (threadId: string, owner: string | undefined) => {
    store.upsertSession({
      provider,
      threadId,
      status: 'ready',
      createdAt: NOW,
      updatedAt: NOW,
    });
    store.appendEvent({
      eventId: `${threadId}:configured`,
      provider,
      threadId,
      method: 'session.configured',
      sessionId: threadId,
      createdAt: NOW,
      metadata: owner ? { userId: owner } : {},
    });
    // Station's own engine is started again with what the chat began with.
    if (provider === 'station-agent')
      store.appendEvent({
        eventId: `${threadId}:started`,
        provider,
        threadId,
        method: 'session.started',
        sessionId: threadId,
        createdAt: NOW,
        initialState: 'created',
        metadata: { userId: owner, agentSlug: 'helper' },
      });
  };
  // Chats from before this start, as Station finds them when it comes up.
  for (const [threadId, owner] of Object.entries(stored))
    seedChat(threadId, owner);
  const adapter = Object.assign(new GateTestAdapter(), {
    provider: provider as 'claude',
  });
  const start = vi.spyOn(adapter, 'startSession');
  const send = vi.spyOn(adapter, 'sendTurn');
  const stop = vi.spyOn(adapter, 'stopSession');
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus: new EventBus(),
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
    accessState,
    agentReachesComputer: () => false,
  });
  service.initialize();
  await awaitSessionAttachmentSettled(service);
  cleanups.push(async () => {
    await service.shutdown();
    store.close();
  });
  /** Station's own replay after a usage limit: on another account, or its own. */
  const replay = (threadId: string, credentialProfileRef?: string) => {
    const now = new Date().toISOString();
    const fingerprint = `${threadId}:source`;
    return (
      service as unknown as {
        createRecoveryDispatchAdapter(): RecoveryDispatchAdapter;
      }
    )
      .createRecoveryDispatchAdapter()
      .dispatch({
        intent: {
          fingerprint,
          threadId,
          provider: 'claude',
          sourceEventId: 'source-event',
          sourceTurnId: 'source-turn',
          failureKind: 'capacity',
          scope: 'account',
          decision: 'retry-now',
          attempts: 0,
          maxAttempts: 1,
          outcome: 'armed',
          createdAt: now,
          updatedAt: now,
        },
        ...(credentialProfileRef ? { credentialProfileRef } : {}),
        replay: {
          threadId,
          input: 'Go on.',
          recoveryCorrelationId: fingerprint,
          signal: new AbortController().signal,
        },
      });
  };
  return {
    service,
    adapter,
    start,
    send,
    stop,
    seedChat,
    directory,
    replayOnAnotherAccount: (threadId: string) =>
      replay(threadId, 'server-owned-profile'),
    replayOnItsAccount: (threadId: string) => replay(threadId),
  };
}

describe('a chat that is not the owner’s reaches no coding engine', () => {
  test('a member’s new chat on Claude Code starts nothing', async () => {
    const f = await fixture();
    const refused = await f.service
      .dispatch(
        {
          type: 'startSession',
          input: {
            threadId: 'member-new-chat',
            provider: 'claude',
            cwd: f.directory,
            metadata: { userId: MEMBER },
          },
        },
        { userId: MEMBER },
      )
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: ENGINE_OWNER_ONLY_CODE });
    expect(f.start).not.toHaveBeenCalled();
  });

  // The start's own event can be stored a moment later, when the database is
  // busy. This adapter never sends one.
  test('the owner’s first message right after the start is not refused', async () => {
    const f = await fixture();
    await f.service.dispatch(
      {
        type: 'startSession',
        input: {
          threadId: 'owner-fresh-chat',
          provider: 'claude',
          cwd: f.directory,
          metadata: { userId: OWNER },
        },
      },
      { userId: OWNER },
    );
    await f.service.dispatch({
      type: 'sendTurn',
      input: { threadId: 'owner-fresh-chat', input: 'Hello' },
    });
    expect(f.send).toHaveBeenCalledOnce();
  });

  // A chat that is certainly a connected Station's is decided where
  // Stations are connected.
  test('a connected Station’s work is not decided by this rule; a person’s is refused', async () => {
    const f = await fixture();
    const start = (threadId: string, owner: string) =>
      f.service
        .dispatch(
          {
            type: 'startSession',
            input: {
              threadId,
              provider: 'claude',
              cwd: f.directory,
              metadata: { userId: owner },
            },
          },
          { userId: owner },
        )
        .catch((error: unknown) => error);
    expect(
      await start('station-chat', 'station:peer-station'),
    ).not.toMatchObject({
      code: ENGINE_OWNER_ONLY_CODE,
    });
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(await start('person-chat', MEMBER)).toMatchObject({
      code: ENGINE_OWNER_ONLY_CODE,
    });
    expect(f.start).toHaveBeenCalledTimes(1);
  });

  test('a message in a member’s chat is refused before any engine is touched; the owner’s goes on', async () => {
    const f = await fixture();
    f.seedChat('member-chat', MEMBER);
    f.seedChat('owner-chat', OWNER);
    const refused = await f.service
      .dispatch(
        { type: 'sendTurn', input: { threadId: 'member-chat', input: 'Go.' } },
        { userId: MEMBER },
      )
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: ENGINE_OWNER_ONLY_CODE });
    expect(f.start).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    // Asked by the owner, the member's chat is still the member's to read.
    const byOwner = await f.service
      .dispatch(
        { type: 'sendTurn', input: { threadId: 'member-chat', input: 'Go.' } },
        { userId: OWNER },
      )
      .catch((error: unknown) => error);
    expect(byOwner).toBeDefined();
    expect(f.send).not.toHaveBeenCalled();
    const own = await f.service
      .dispatch(
        { type: 'sendTurn', input: { threadId: 'owner-chat', input: 'Go.' } },
        { userId: OWNER },
      )
      .catch((error: unknown) => error);
    expect(own).not.toMatchObject({ code: ENGINE_OWNER_ONLY_CODE });
  });
});

/**
 * Every way of starting an engine asks the rule, also the ones Station takes by
 * itself, which no command check stands in front of.
 */
describe('Station starting an engine by itself', () => {
  test('a restart on another account goes on for the owner’s chat, unasked', async () => {
    const f = await fixture({ 'owner-chat': OWNER });
    const outcome = await f.replayOnAnotherAccount('owner-chat');
    expect(f.start).toHaveBeenCalledOnce();
    expect(f.send).toHaveBeenCalledOnce();
    expect(outcome.kind).not.toBe('rejected');
  });

  test.each([
    ['a member’s chat', MEMBER],
    ['a chat with nobody on record', undefined],
  ])('for %s it stops, starts and sends nothing', async (_label, owner) => {
    const f = await fixture({ 'other-chat': owner });
    vi.spyOn(f.adapter, 'hasSession').mockResolvedValue(true);
    const outcome = await f.replayOnAnotherAccount('other-chat');
    expect(outcome).toMatchObject({ kind: 'rejected' });
    // An engine already running there keeps its turn.
    expect(f.stop).not.toHaveBeenCalled();
    expect(f.start).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });

  // "Rejected" says nothing was sent. Anything else reads as "it may have been".
  test('a message Station sends again on the same account is refused for good, or goes out', async () => {
    const f = await fixture({ 'owner-chat': OWNER, 'member-chat': MEMBER });
    expect(await f.replayOnItsAccount('member-chat')).toEqual({
      kind: 'rejected',
    });
    expect(f.start).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    expect((await f.replayOnItsAccount('owner-chat')).kind).not.toBe(
      'rejected',
    );
    expect(f.send).toHaveBeenCalledOnce();
  });

  test('for a Station whose access has ended nothing new starts by itself, in no way; while it stands, it goes on', async () => {
    const f = await fixture(
      { gone: 'station:gone', here: 'station:here', 'owner-chat': OWNER },
      (principalId) => (principalId === 'station:here' ? 'stands' : 'ended'),
    );
    // Sent again after a limit, on its account or another one.
    expect(await f.replayOnItsAccount('gone')).toEqual({ kind: 'rejected' });
    expect((await f.replayOnAnotherAccount('gone')).kind).toBe('rejected');
    // Station's own words: after a restart, out of memory, a helper's result.
    await expect(
      f.service.dispatch({
        type: 'sendTurn',
        input: { threadId: 'gone', input: 'Go on.' },
      }),
    ).rejects.toMatchObject({ code: ACCESS_ENDED_CODE });
    await expect(
      (
        f.service as unknown as {
          materializeRecoveredSession(threadId: string): Promise<unknown>;
        }
      ).materializeRecoveredSession('gone'),
    ).rejects.toMatchObject({ code: ACCESS_ENDED_CODE });
    expect(f.service.mayWorkOnChat('gone')).toBe(false);
    expect(f.start).not.toHaveBeenCalled();
    expect(f.stop).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();

    // A removed device of the owner's says "ended" too; the chat is theirs.
    for (const chat of ['here', 'owner-chat'])
      expect((await f.replayOnItsAccount(chat)).kind, chat).not.toBe(
        'rejected',
      );
    expect(f.send).toHaveBeenCalledTimes(2);
  });

  test.each(['station:asked', 'human:device:asked'])(
    'while nobody can say yet whether %s has access, nothing starts by itself, in no way',
    async (owner) => {
      let state: AccessState = 'waits';
      const f = await fixture({ asked: owner }, () => state);
      expect(await f.replayOnItsAccount('asked')).toEqual({ kind: 'rejected' });
      expect((await f.replayOnAnotherAccount('asked')).kind).toBe('rejected');
      await expect(
        f.service.dispatch({
          type: 'sendTurn',
          input: { threadId: 'asked', input: 'Go on.' },
        }),
      ).rejects.toMatchObject({ code: ACCESS_ENDED_CODE });
      await expect(
        (
          f.service as unknown as {
            materializeRecoveredSession(threadId: string): Promise<unknown>;
          }
        ).materializeRecoveredSession('asked'),
      ).rejects.toMatchObject({ code: ACCESS_ENDED_CODE });
      expect(f.service.mayWorkOnChat('asked')).toBe(false);
      for (const call of [f.start, f.stop, f.send])
        expect(call).not.toHaveBeenCalled();

      state = 'stands';
      expect(f.service.mayWorkOnChat('asked')).toBe(
        owner.startsWith('station'),
      );
    },
  );

  test.each([
    ['a connected Station that asks', 'station:gone', 'station:gone', false],
    [
      'Station itself, a helper’s or a cut-off turn',
      'station:gone',
      undefined,
      false,
    ],
    ['an automation or a delegated task', 'station:gone', 'station:gone', true],
    ['a device that asks', 'human:device:gone', 'human:device:gone', false],
    ['somebody writing under a sign-in', MEMBER, MEMBER, false],
  ])(
    'an access that ends while the engine is being started: %s sends nothing',
    async (_who, owner, userId, byStation) => {
      let state: AccessState = 'stands';
      const f = await fixture(
        { chat: owner, 'owner-chat': OWNER },
        () => state,
        'station-agent',
      );
      const start = f.start.getMockImplementation();
      const began = vi.fn();
      f.start.mockImplementation(async (...input) => {
        began();
        if (began.mock.calls.length === 1) state = 'ended';
        return start
          ? start(...input)
          : GateTestAdapter.prototype.startSession.apply(f.adapter, input);
      });
      const send = (
        threadId: string,
        context?: Parameters<typeof f.service.dispatch>[1],
      ) =>
        f.service.dispatch(
          { type: 'sendTurn', input: { threadId, input: 'Go on.' } },
          context,
        );
      const internal = {
        clientOrigin: {
          version: 1,
          actor: { kind: 'internal' },
          reported: { version: 1, surface: 'unknown', build: null },
        } satisfies ClientOrigin,
      };
      await expect(
        send(
          'chat',
          userId ? { userId, ...(byStation ? internal : {}) } : undefined,
        ),
      ).rejects.toMatchObject({ code: ACCESS_ENDED_CODE });
      expect(began).toHaveBeenCalledOnce();
      expect(f.send).not.toHaveBeenCalled();
      expect(f.service.hasActiveTurn('chat')).toBe(false);
      // The owner's own goes on, and the refused chat isn't stuck.
      await send('owner-chat', { userId: OWNER });
      expect(f.send).toHaveBeenCalledOnce();
      state = 'stands';
      await send('chat', userId ? { userId } : undefined);
      expect(f.send).toHaveBeenCalledTimes(2);
    },
  );

  test('the owner’s own phone, removed while its turn is being prepared, starts nothing; the owner goes on', async () => {
    const phones = new Set(['human:device:lost']);
    const f = await fixture({ 'owner-chat': OWNER }, (id) =>
      id.startsWith('human:device:') && !phones.has(id) ? 'ended' : 'stands',
    );
    f.start.mockImplementationOnce(async (...input) => {
      phones.clear();
      return GateTestAdapter.prototype.startSession.apply(f.adapter, input);
    });
    const send = (actor: ClientOrigin['actor']) =>
      f.service.dispatch(
        { type: 'sendTurn', input: { threadId: 'owner-chat', input: 'Go.' } },
        {
          userId: OWNER,
          clientOrigin: {
            version: 1,
            actor,
            reported: { version: 1, surface: 'web', build: null },
          },
        },
      );
    await expect(
      send({ kind: 'device', deviceId: 'lost' }),
    ).rejects.toMatchObject({ code: ACCESS_ENDED_CODE });
    expect(f.send).not.toHaveBeenCalled();
    await send({ kind: 'operator' });
    expect(f.send).toHaveBeenCalledOnce();
  });

  test('an access that ends while the engine is started on another account sends nothing, either', async () => {
    let state: AccessState = 'stands';
    const f = await fixture(
      { chat: 'station:gone', 'owner-chat': OWNER },
      () => state,
    );
    const start = GateTestAdapter.prototype.startSession;
    f.start.mockImplementationOnce(async (...input) => {
      state = 'ended';
      return start.apply(f.adapter, input);
    });
    expect((await f.replayOnAnotherAccount('chat')).kind).toBe('rejected');
    expect(f.start).toHaveBeenCalledOnce();
    expect(f.send).not.toHaveBeenCalled();
    await f.replayOnAnotherAccount('owner-chat');
    expect(f.send).toHaveBeenCalledOnce();
  });

  test('what Station queued itself for a phone starts nothing while it waits, nor once the phone is somebody else’s', async () => {
    const phone = 'human:device:asked';
    let state: AccessState = 'waits';
    const f = await fixture({ asked: phone }, () => state);
    for (state of ['waits', 'ended'] as const)
      await expect(
        f.service.dispatch(
          {
            type: 'sendTurn',
            input: { threadId: 'asked', input: 'Go on.' },
          },
          {
            userId: phone,
            clientOrigin: {
              version: 1,
              actor: { kind: 'internal' },
              reported: { version: 1, surface: 'unknown', build: null },
            },
          },
        ),
        state,
      ).rejects.toMatchObject({ code: ACCESS_ENDED_CODE });
    expect(f.start).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });

  test('for a phone the owner is asked about nothing goes on by itself, also while it still counts as theirs', async () => {
    const phone = 'human:device:asked';
    registerOperatorOwnerSource({
      isOperatorOwned: (id) => id === phone,
      isOpen: (id) => id === phone,
      operatorOwnedIds: () => [OWNER, phone],
    });
    try {
      const f = await fixture({}, () => 'stands');
      expect(f.service.ownerAccessState(phone)).toBe('waits');
      expect(f.service.ownerAccessState(OWNER)).toBe('stands');
    } finally {
      registerOperatorOwnerSource(undefined);
    }
  });

  test.each([
    ['whose last device is gone', MEMBER, 'ended'],
    ['with a phone nobody has answered for', MEMBER, 'waits'],
    ['on a phone that itself waits', 'human:device:asked', 'waits'],
  ] as const)(
    'in a resting chat Station starts nothing by itself for somebody %s, but their own message starts the engine',
    async (_who, owner, state) => {
      const f = await fixture({ theirs: owner }, () => state, 'station-agent');
      const say = (context?: { userId: string; clientOrigin?: ClientOrigin }) =>
        f.service.dispatch(
          { type: 'sendTurn', input: { threadId: 'theirs', input: 'Go on.' } },
          context,
        );
      expect(await f.replayOnItsAccount('theirs')).toEqual({
        kind: 'rejected',
      });
      await expect(say()).rejects.toMatchObject({ code: ACCESS_ENDED_CODE });
      // A continuation Station sends in their name.
      await expect(
        say({
          userId: owner,
          clientOrigin: {
            version: 1,
            actor: { kind: 'internal' },
            reported: { version: 1, surface: 'unknown', build: '1' },
          },
        }),
      ).rejects.toMatchObject({ code: ACCESS_ENDED_CODE });
      expect(f.start).not.toHaveBeenCalled();
      await say({ userId: owner });
      expect(f.start).toHaveBeenCalledOnce();
      expect(f.send).toHaveBeenCalledOnce();
    },
  );

  test('what runs as the access ends may finish; what its end sets off starts nothing', async () => {
    let state: AccessState = 'stands';
    const f = await fixture({ studio: 'station:studio' }, () => state);
    await f.service.dispatch(
      { type: 'sendTurn', input: { threadId: 'studio', input: 'Look it up.' } },
      { userId: 'station:studio' },
    );
    expect(f.send).toHaveBeenCalledOnce();
    const [started, stopped] = [f.start, f.stop].map(
      (call) => call.mock.calls.length,
    );

    state = 'ended';
    // The turn that runs still hears from its helper, and nobody stops it.
    await f.service
      .dispatch({
        type: 'steerTurn',
        threadId: 'studio',
        input: 'The helper is done.',
      } as never)
      .catch((error: { code?: string }) =>
        expect(error.code).not.toBe(ACCESS_ENDED_CODE),
      );
    expect(f.stop).toHaveBeenCalledTimes(stopped!);

    // Then it stops at a limit, and a second helper reports afterwards.
    expect((await f.replayOnAnotherAccount('studio')).kind).toBe('rejected');
    expect(await f.replayOnItsAccount('studio')).toEqual({ kind: 'rejected' });
    await expect(
      f.service.dispatch({
        type: 'sendTurn',
        input: { threadId: 'studio', input: 'The second helper is done.' },
      }),
    ).rejects.toMatchObject({ code: ACCESS_ENDED_CODE });
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.start).toHaveBeenCalledTimes(started!);
    expect(f.stop).toHaveBeenCalledTimes(stopped!);
  });

  test.each([
    [
      'a Station whose access has ended',
      'station:studio',
      true,
      { closed: NOT_CONTINUED_REASON },
    ],
    ['a Station that is still connected', 'station:studio', false, 'claimed'],
    // Whatever it was when the turn began.
    ['somebody who isn’t the owner', MEMBER, false, 'not-owned'],
    ['the owner', OWNER, false, 'claimed'],
  ] as const)(
    'as Station starts, a durable turn of %s is taken up again only by the rule for every start',
    async (_whose, owner, ended, answer) => {
      const recover = vi.fn(async () => 'claimed' as const);
      const store = new EventStore(
        join(makeTempDir('station-durable-ended-'), 'events.sqlite'),
      );
      const service = new OrchestrationService({
        adapterRegistry: createGateTestRegistry(new GateTestAdapter()),
        eventBus: new EventBus(),
        eventStore: store,
        logger: { debug: vi.fn(), warn: vi.fn() },
        recoverDurableTurn: recover,
        accessState: () => (ended ? 'ended' : 'stands'),
      });
      cleanups.push(async () => {
        await service.shutdown();
        store.close();
      });
      store.upsertSession({
        provider: 'station-agent',
        threadId: 'durable',
        status: 'ready',
        createdAt: NOW,
        updatedAt: NOW,
      });
      store.appendEvent({
        eventId: 'durable:configured',
        provider: 'station-agent',
        threadId: 'durable',
        method: 'session.configured',
        sessionId: 'durable',
        createdAt: NOW,
        metadata: { userId: owner },
      });
      const { deps } = (
        service as unknown as {
          interruptedTurns: {
            deps: { recoverDurableTurn(input: unknown): Promise<string> };
          };
        }
      ).interruptedTurns;
      expect(
        await deps.recoverDurableTurn({ record: { threadId: 'durable' } }),
      ).toEqual(answer);
      expect(recover).toHaveBeenCalledTimes(answer === 'claimed' ? 1 : 0);
    },
  );

  test('an engine isn’t brought back for a chat that is nobody’s or a member’s; the owner’s is', async () => {
    const f = await fixture({
      'owner-chat': OWNER,
      'member-chat': MEMBER,
      'nobodys-chat': undefined,
    });
    const bringBack = (threadId: string) =>
      (
        f.service as unknown as {
          materializeRecoveredSession(threadId: string): Promise<unknown>;
        }
      ).materializeRecoveredSession(threadId);
    for (const threadId of ['member-chat', 'nobodys-chat'])
      await expect(bringBack(threadId), threadId).rejects.toMatchObject({
        code: ENGINE_OWNER_ONLY_CODE,
      });
    expect(f.start).not.toHaveBeenCalled();
    await expect(bringBack('owner-chat')).resolves.toBeDefined();
    expect(f.start).toHaveBeenCalledOnce();
  });

  // A summary, say, which goes to a model on the owner's account.
  test('its own work on a chat follows the same rule', async () => {
    const f = await fixture({
      'owner-chat': OWNER,
      'member-chat': MEMBER,
      'nobodys-chat': undefined,
    });
    expect(
      ['owner-chat', 'member-chat', 'nobodys-chat', 'no-such-chat'].map((id) =>
        f.service.mayWorkOnChat(id),
      ),
    ).toEqual([true, false, false, false]);
  });

  test('a start that names nobody is refused, unless it is Station’s own work, said so by its code', async () => {
    const f = await fixture();
    const start = (threadId: string, stationItself?: unknown) =>
      f.service
        .dispatch(
          {
            type: 'startSession',
            input: { threadId, provider: 'claude', cwd: f.directory },
          },
          undefined,
          stationItself ? { stationItself: stationItself as never } : undefined,
        )
        .catch((error: unknown) => error);
    expect(await start('nobody')).toMatchObject({
      code: ENGINE_OWNER_ONLY_CODE,
    });
    // What a request's body could carry is only something that looks like it.
    expect(
      await start('look-alike', { what: 'connection-test' }),
    ).toMatchObject({ code: ENGINE_OWNER_ONLY_CODE });
    expect(f.start).not.toHaveBeenCalled();
    expect(
      await start('own-work', StationItself.forOwner('connection-test')),
    ).toMatchObject({ threadId: 'own-work' });
    expect(f.start).toHaveBeenCalledOnce();
  });
});
