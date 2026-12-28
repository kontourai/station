/**
 * A chat's next Session is reserved before it starts ("Reset agent context",
 * a fresh start, a continuation), and the chat already names it. Until it
 * records an owner of its own it is whose the Session before it on the
 * server-written lineage is, with what limits that Session: the owner keeps
 * their chat through a reset, another person still gets nothing, and a reset
 * never lifts a limit. Through the real orchestration routes, service and
 * store; only the engine is scripted.
 */
import { randomUUID } from 'node:crypto';
import { INTERNAL_SESSION_READ_SCOPE } from '@kontourai/station-contracts/tenancy';
import { describe, expect, test } from 'vitest';
import {
  NARROWED_DEVICE_OWNER_ATTRIBUTION,
  SESSION_OWNER_ATTRIBUTION_METADATA_KEY,
  UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
} from '../../../services/orchestration/session-owner-attribution.js';
import {
  CONVERSATION,
  createInboxHarness,
  eventually,
  OWNER,
  READ_ONLY_READER,
  STRANGER,
} from './helpers/thread-inbox-harness.js';

const station = createInboxHarness();
type World = ReturnType<typeof station>;

const boundaryPath = `/api/orchestration/conversations/${encodeURIComponent(CONVERSATION)}/context-boundary`;

/** The chat's first answer, finished, by `who`. */
async function answered(world: World, who: string) {
  const first = await world.as(who, () => world.send('one', 'read the file'));
  expect(first.status, await first.clone().text()).toBe(200);
  await eventually(() =>
    expect(
      world.service.hasActiveTurn(
        world.service.currentConversationSessionId(CONVERSATION),
      ),
    ).toBe(false),
  );
  await eventually(async () =>
    expect(
      (
        await world.service.readSession(
          world.service.currentConversationSessionId(CONVERSATION),
          INTERNAL_SESSION_READ_SCOPE,
        )
      )?.session.lifecycleState,
    ).toBe('idle'),
  );
}

/**
 * "Reset agent context…", as its route reserves it for `who` (the route
 * itself asks the change rule of the current Session first, which the owner
 * passes before the reset).
 */
async function reset(world: World, who: string) {
  const idempotencyKey = randomUUID();
  const expectedCurrentSessionId =
    world.service.currentConversationSessionId(CONVERSATION);
  expect(
    world.service.canUserMutateSession(
      expectedCurrentSessionId,
      who,
      undefined,
      false,
    ),
  ).toBe(true);
  await world.service.reserveConversationContextBoundary(
    CONVERSATION,
    INTERNAL_SESSION_READ_SCOPE,
    {
      policy: 'empty-next-cold-start',
      idempotencyKey,
      expectedCurrentSessionId,
      actorId: who,
    },
  );
  const reserved = world.service.currentConversationSessionId(CONVERSATION);
  // The chat now names a Session that has recorded nobody yet.
  expect(reserved).not.toBe(expectedCurrentSessionId);
  expect(world.service.sessionRecordedOwnerId(reserved)).toBe(
    world.service.sessionRecordedOwnerId(expectedCurrentSessionId),
  );
  return { idempotencyKey, reserved };
}

const cancelReset = (world: World, who: string, idempotencyKey: string) =>
  world.as(who, () =>
    world.app.request(`${boundaryPath}/${encodeURIComponent(idempotencyKey)}`, {
      method: 'DELETE',
    }),
  );

describe('a reserved Session is whose its lineage is', () => {
  test('the owner sends after "Reset agent context", and can cancel the reset', async () => {
    const world = station();
    await answered(world, OWNER);
    const { idempotencyKey } = await reset(world, OWNER);
    const cancelled = await cancelReset(world, OWNER, idempotencyKey);
    expect(cancelled.status, await cancelled.clone().text()).toBe(200);

    await reset(world, OWNER);
    for (const key of ['two', 'three']) {
      const next = await world.as(OWNER, () => world.send(key, 'and more'));
      expect(next.status, await next.clone().text()).toBe(200);
    }
  });

  test('another person is refused in that moment, as before the reset', async () => {
    const world = station();
    await answered(world, OWNER);
    const { idempotencyKey, reserved } = await reset(world, OWNER);
    for (const who of [STRANGER, READ_ONLY_READER]) {
      expect(
        world.service.canUserMutateSession(reserved, who, undefined, false),
        who,
      ).toBe(false);
      const sent = await world.as(who, () => world.send(`from-${who}`, 'hi'));
      expect(sent.status, who).not.toBe(200);
      expect((await cancelReset(world, who, idempotencyKey)).status, who).toBe(
        409,
      );
    }
    // And the chat is still the owner's to continue.
    const next = await world.as(OWNER, () => world.send('two', 'and more'));
    expect(next.status, await next.clone().text()).toBe(200);
  });

  // A member's own chat cannot start a coding engine on a personal Station
  // (the engine rule), so its reset is shown on the rule itself:
  // `session-authorization.test.ts`, "a member's own chat stays theirs".

  test.each([
    [
      'started from a narrowed device’s turn',
      NARROWED_DEVICE_OWNER_ATTRIBUTION,
      { id: OWNER, narrowed: true },
    ],
    ['started for nobody', UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION, undefined],
  ] as const)(
    'what limits the chat comes along through a reset: %s',
    async (_case, marker, actsFor) => {
      const world = station();
      await answered(world, OWNER);
      const before = world.service.currentConversationSessionId(CONVERSATION);
      // The limit as the Session's own start records it.
      world.store.appendEvent({
        eventId: `${before}:limit`,
        provider: 'claude',
        threadId: before,
        createdAt: new Date().toISOString(),
        method: 'session.configured',
        sessionId: before,
        metadata: {
          userId: OWNER,
          [SESSION_OWNER_ATTRIBUTION_METADATA_KEY]: marker,
        },
      } as never);
      const { reserved } = await reset(world, OWNER);
      const acting = world.service.resolveSessionActingPrincipal(reserved);
      if (actsFor === undefined) expect(acting).toBeUndefined();
      else expect(acting).toMatchObject(actsFor);
    },
  );
});
