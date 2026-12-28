/**
 * A chat that somebody began and the Station's owner went on in, before the
 * owner said whose that person's sign-in is. Once they answer "Somebody
 * else's", the owner writes nothing more there, at every way in and with one
 * reason; they can still end what runs. Before the answer, and after "It's me",
 * nothing is different. Through the real routes, service, queue and store; only
 * the engine is scripted.
 */
import { randomUUID } from 'node:crypto';
import { INTERNAL_SESSION_READ_SCOPE } from '@kontourai/station-contracts/tenancy';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { registerOperatorOwnerSource } from '../../../services/identity/operator-owner.js';
import { restartContinuationEntry } from '../../../services/orchestration/restart-continuation.js';
import {
  CONVERSATION,
  createInboxHarness,
  eventually,
  OWNER as OLD_PHONE,
  READER as OWNER,
} from './helpers/thread-inbox-harness.js';

const station = createInboxHarness();

const LOGIN = 'human:tailscale-serve:mira@example.test';
const DEVICE = 'human:device:mira-phone';
const REFUSED = {
  code: 'chat-part-somebody-elses',
  error:
    'Somebody else started all or part of this chat, so you can’t write in it. Start a new one instead.',
};

const NOT_APPROVED =
  'Somebody else started all or part of this chat, so this request can’t be approved. You can still deny it.';

let whose: 'mine' | 'open' | 'anothers' = 'mine';
beforeEach(() => {
  whose = 'mine';
  const theirs = (id: string) => id === LOGIN || id === DEVICE;
  // After the harness's own, which knows no answers.
  registerOperatorOwnerSource({
    isOperatorOwned: (id) =>
      id === OLD_PHONE || (theirs(id) && whose === 'mine'),
    isOpen: (id) => theirs(id) && whose === 'open',
    isAnothers: (id) => theirs(id) && whose === 'anothers',
    operatorOwnedIds: () => [OWNER, OLD_PHONE],
  });
});

const current = (world: World) =>
  world.service.currentConversationSessionId(CONVERSATION);
type World = Awaited<ReturnType<typeof chatOf>>;

async function idle(world: ReturnType<typeof station>) {
  await eventually(async () => {
    const id = world.service.currentConversationSessionId(CONVERSATION);
    expect(world.service.hasActiveTurn(id)).toBe(false);
    expect(
      (await world.service.readSession(id, INTERNAL_SESSION_READ_SCOPE))
        ?.session.lifecycleState,
    ).toBe('idle');
  });
}

/** `maker` began the chat, and the owner went on in a Session of their own. */
async function chatOf(maker: string) {
  const world = station({
    continueThroughExecutor: true,
    // The owner reads a paired device's chats whoever has it, and a sign-in's
    // until they say it is somebody else's.
    readerReads: (id) =>
      id === OWNER || id === DEVICE || (id === LOGIN && whose !== 'anothers'),
  });
  const first = await world.as(maker, () => world.send('one', 'a question'));
  expect(first.status, await first.clone().text()).toBe(200);
  await idle(world);
  const began = world.service.currentConversationSessionId(CONVERSATION);
  await world.service.reserveConversationContextBoundary(
    CONVERSATION,
    INTERNAL_SESSION_READ_SCOPE,
    {
      policy: 'empty-next-cold-start',
      idempotencyKey: randomUUID(),
      expectedCurrentSessionId: began,
      actorId: OWNER,
    },
  );
  const second = await world.as(OWNER, () => world.send('two', 'and more'));
  expect(second.status, await second.clone().text()).toBe(200);
  await idle(world);
  const now = world.service.currentConversationSessionId(CONVERSATION);
  expect(now).not.toBe(began);
  expect(world.service.sessionRecordedOwnerId(began)).toBe(maker);
  expect(world.service.sessionRecordedOwnerId(now)).toBe(OWNER);
  return world;
}

const command = (world: World, body: Record<string, unknown>) =>
  world.app.request('/api/orchestration/commands', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

/** Every way the owner has to write in a chat, by hand or through an Agent. */
const WAYS: Record<
  string,
  (world: World, key: string) => Response | Promise<Response>
> = {
  'a message': (world, key) => world.send(key, 'more'),
  'a message that may wait': (world, key) =>
    world.send(key, 'more', { whenBusy: 'queue' }),
  'going on with the chat': (world, key) => world.continueSend(key, 'more'),
  'a steer command': (world) =>
    command(world, {
      type: 'steerTurn',
      threadId: current(world),
      input: 'more',
      clientInputId: 'steer-1',
    }),
  'a steer from the composer': (world, key) =>
    world.app.request(
      `/api/orchestration/conversations/${encodeURIComponent(CONVERSATION)}/inbox`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'steer',
          key,
          message: 'more',
          expectedHead: '["thread",1]',
        }),
      },
    ),
  'the approval mode': (world) =>
    command(world, {
      type: 'setApprovalMode',
      threadId: current(world),
      approvalMode: 'ask',
      basedOnSequence: null,
    }),
  'an approval': (world) =>
    command(world, {
      type: 'respondToRequest',
      threadId: current(world),
      requestId: 'request-1',
      decision: 'accept',
    }),
  'their Agent': (world, key) =>
    world.coordinate(OWNER).control.request('/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: current(world),
        text: 'more',
        mode: 'auto',
        requestKey: key,
      }),
    }),
};

describe.each([
  ['a sign-in', LOGIN],
  ['a device', DEVICE],
])('a chat that somebody began, recorded under %s', (_kind, maker) => {
  test.each(Object.keys(WAYS))(
    'after “Somebody else’s” the owner writes nothing by %s, and reads why',
    async (way) => {
      const world = await chatOf(maker);
      whose = 'anothers';
      const turns = world.adapter.turns.length;
      const response = await world.as(OWNER, () =>
        WAYS[way]!(world, 'key-0001'),
      );
      const body = (await response.clone().json()) as Record<string, unknown>;
      expect(body).toMatchObject({
        success: false,
        ...REFUSED,
        ...(way === 'an approval' ? { error: NOT_APPROVED } : {}),
      });
      expect([400, 403, 409]).toContain(response.status);
      await idle(world);
      expect(world.adapter.turns).toHaveLength(turns);
      expect(world.adapter.starts).toHaveLength(2);
    },
  );

  test('what waits is refused with that reason when the answer comes, and never sent', async () => {
    const world = await chatOf(maker);
    world.adapter.holdTurns = true;
    const open = await world.as(OWNER, () => world.send('open', 'work'));
    expect(open.status, await open.clone().text()).toBe(200);
    await eventually(() =>
      expect(world.inbox.mustQueue(CONVERSATION)).toBe(true),
    );
    const waits = await world.as(OWNER, () =>
      world.send('waits', 'later', { whenBusy: 'queue' }),
    );
    expect(waits.status, await waits.clone().text()).toBeLessThan(300);
    const turns = world.adapter.turns.length;
    whose = 'anothers';
    world.adapter.complete();
    await eventually(() =>
      expect(world.inbox.entry(CONVERSATION, 'waits')).toMatchObject({
        state: 'refused',
        reasonCode: REFUSED.code,
        reason: REFUSED.error,
      }),
    );
    expect(world.adapter.turns).toHaveLength(turns);
  });

  test('no send of Station’s own for the owner goes there, after a restart or from a part that names them', async () => {
    const world = await chatOf(maker);
    whose = 'anothers';
    const turns = world.adapter.turns.length;
    // The entry a restart hands to the queue, for the newest part's owner.
    expect(
      world.inbox.submit(
        restartContinuationEntry({
          conversationId: CONVERSATION,
          threadId: current(world),
          boundaryId: 'boundary-1',
          owner: world.service.sessionRecordedOwnerId(current(world))!,
          origin: 'delegation',
        }),
      ),
    ).toMatchObject({ outcome: 'not-permitted' });
    // And the last gate before the engine, whoever called it.
    await expect(
      world.service.dispatch(
        {
          type: 'sendTurn',
          input: { threadId: current(world), input: 'more' },
        },
        { userId: OWNER },
      ),
    ).rejects.toThrow(REFUSED.error);
    expect(world.adapter.turns).toHaveLength(turns);
  });

  test('what runs can still be stopped', async () => {
    const world = await chatOf(maker);
    world.adapter.holdTurns = true;
    const open = await world.as(OWNER, () => world.send('open', 'work'));
    expect(open.status, await open.clone().text()).toBe(200);
    whose = 'anothers';
    for (const type of ['interruptTurn', 'stopSession']) {
      const stopped = await world.as(OWNER, () =>
        command(world, { type, threadId: current(world) }),
      );
      expect(stopped.status, await stopped.clone().text()).toBe(200);
    }
  });

  test('the notification list and the lock screen approve as before until the answer comes, and then only decline', async () => {
    const world = await chatOf(maker);
    const answered = vi.spyOn(world.adapter, 'respondToRequest');
    world.adapter.holdTurns = true;
    const open = await world.as(OWNER, () => world.send('open', 'work'));
    expect(open.status, await open.clone().text()).toBe(200);
    const threadId = current(world);
    const ask = async (requestId: string) => {
      world.adapter.events.push({
        method: 'request.opened',
        provider: 'claude',
        eventId: randomUUID(),
        threadId,
        requestId,
        requestType: 'approval',
        title: 'Write the notes',
        createdAt: new Date().toISOString(),
      } as never);
      await eventually(() =>
        expect(
          world.store
            .listEventsByMethods(threadId, ['request.opened'])
            .some(
              ({ payload }) =>
                (payload as { requestId?: string }).requestId === requestId,
            ),
        ).toBe(true),
      );
    };
    // As a card's button does it: the answer names nobody.
    const press = (requestId: string, decision: 'accept' | 'decline') =>
      world.service.dispatch({
        type: 'respondToRequest',
        threadId,
        requestId,
        decision,
      });
    for (const now of ['mine', 'open'] as const) {
      whose = now;
      await ask(now);
      await press(now, 'accept');
      expect(answered, now).toHaveBeenCalledTimes(now === 'mine' ? 1 : 2);
    }
    whose = 'anothers';
    await ask('theirs');
    await expect(press('theirs', 'accept')).rejects.toMatchObject({
      code: REFUSED.code,
      message: NOT_APPROVED,
    });
    expect(answered).toHaveBeenCalledTimes(2);
    await press('theirs', 'decline');
    expect(answered).toHaveBeenCalledTimes(3);
  });

  test('while nobody has answered nothing is refused, and what waits is delivered', async () => {
    const world = await chatOf(maker);
    whose = 'open';
    world.adapter.holdTurns = true;
    const open = await world.as(OWNER, () => world.send('open', 'work'));
    expect(open.status, await open.clone().text()).toBe(200);
    await eventually(() =>
      expect(world.inbox.mustQueue(CONVERSATION)).toBe(true),
    );
    const waits = await world.as(OWNER, () =>
      world.send('waits', 'later', { whenBusy: 'queue' }),
    );
    expect(waits.status, await waits.clone().text()).toBeLessThan(300);
    world.adapter.complete();
    await eventually(() => expect(world.prompts()).toContain('later'));
  });

  test('“It’s me” gives it back at once', async () => {
    const world = await chatOf(maker);
    whose = 'anothers';
    const no = await world.as(OWNER, () => world.send('three', 'more'));
    expect(no.status).not.toBe(200);
    whose = 'mine';
    const yes = await world.as(OWNER, () => world.send('four', 'more'));
    expect(yes.status, await yes.clone().text()).toBe(200);
  });

  test('whoever began it no longer sets how much the owner’s Agent asks there', async () => {
    const world = await chatOf(maker);
    whose = 'anothers';
    const began = world.store.conversationSessions(CONVERSATION)[0]!.sessionId;
    // On their own part they may; no turn of the owner's runs there any more.
    await world.as(maker, () =>
      command(world, {
        type: 'setApprovalMode',
        threadId: began,
        approvalMode: 'ask',
        basedOnSequence: null,
      }),
    );
    const onOwners = await world.as(maker, () =>
      command(world, {
        type: 'setApprovalMode',
        threadId: current(world),
        approvalMode: 'ask',
        basedOnSequence: null,
      }),
    );
    expect(onOwners.status).not.toBe(200);
    const turns = world.adapter.turns.length;
    const sent = await world.as(OWNER, () => world.send('three', 'more'));
    expect(await sent.json()).toMatchObject(REFUSED);
    expect(world.adapter.turns).toHaveLength(turns);
  });
});
