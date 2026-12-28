import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { ENGINE_OWNER_ONLY_CODE } from '../coding-engine-for-others.js';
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

async function fixture(stored: Record<string, string | undefined> = {}) {
  const directory = makeTempDir('station-engine-for-others-');
  const store = new EventStore(join(directory, 'events.sqlite'));
  const seedChat = (threadId: string, owner: string | undefined) => {
    store.upsertSession({
      provider: 'claude',
      threadId,
      status: 'ready',
      createdAt: NOW,
      updatedAt: NOW,
    });
    store.appendEvent({
      eventId: `${threadId}:configured`,
      provider: 'claude',
      threadId,
      method: 'session.configured',
      sessionId: threadId,
      createdAt: NOW,
      metadata: owner ? { userId: owner } : {},
    });
  };
  // Chats from before this start, as Station finds them when it comes up.
  for (const [threadId, owner] of Object.entries(stored))
    seedChat(threadId, owner);
  const adapter = new GateTestAdapter();
  const start = vi.spyOn(adapter, 'startSession');
  const send = vi.spyOn(adapter, 'sendTurn');
  const stop = vi.spyOn(adapter, 'stopSession');
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus: new EventBus(),
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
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
