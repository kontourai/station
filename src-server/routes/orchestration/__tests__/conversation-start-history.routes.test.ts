import { PROVIDER_SESSION_START_FAILED_CODE } from '@kontourai/station-contracts/provider';
import { INTERNAL_SESSION_READ_SCOPE } from '@kontourai/station-contracts/tenancy';
import { expect, test, vi } from 'vitest';
import { SessionStartRefusedError } from '../../../providers/adapter-shape.js';
import {
  AGENT,
  CONVERSATION,
  createInboxHarness,
  eventually,
  OWNER,
  READER,
  STRANGER,
} from './helpers/thread-inbox-harness.js';

const station = createInboxHarness();
test('a failed start leaves the same history for existing readers across another failure and restart', async () => {
  const world = station({ birth: 'before', modelPerTurn: false });
  expect((await world.send('first', 'Print the harbor timetable')).status).toBe(
    200,
  );
  const root = world.service.currentConversationSessionId(CONVERSATION);
  await eventually(() => expect(world.service.hasActiveTurn(root)).toBe(false));
  const path = `/api/orchestration/conversations/${encodeURIComponent(CONVERSATION)}/event-window?direction=newest`;
  async function history(server: typeof world) {
    const read = (who: string) =>
      server.as(who, () => server.app.request(path));
    expect((await read(STRANGER)).status).toBe(404);
    for (const who of [OWNER, READER]) {
      const response = await read(who);
      expect(response.status).toBe(200);
      const { data } = (await response.json()) as {
        data: {
          currentSessionId: string;
          session: { threadId: string };
          events: { event: { method: string; prompt?: string } }[];
        };
      };
      expect(data.currentSessionId).toBe(root);
      expect(data.session.threadId).toBe(root);
      expect(
        data.events.filter((row) => row.event.method === 'turn.started'),
      ).toMatchObject([
        { event: { prompt: expect.stringContaining('harbor timetable') } },
      ]);
      expect(
        data.events.some((row) => row.event.method === 'runtime.error'),
      ).toBe(false);
    }
  }
  await history(world);
  const start = vi
    .spyOn(world.adapter, 'startSession')
    .mockRejectedValue(
      new SessionStartRefusedError(
        'Stopped before initialize',
        PROVIDER_SESSION_START_FAILED_CODE,
      ),
    );
  for (const attempt of [1, 2]) {
    const response = await world.send(`next-${attempt}`, 'Review the map', {
      target: {
        environment: { kind: 'current' },
        agent: AGENT,
        model: { override: 'opus' },
      },
    });
    expect(response.ok).toBe(false);
    expect(start).toHaveBeenCalledTimes(attempt);
    expect(world.store.conversationSessions(CONVERSATION)).toHaveLength(2);
    await history(world);
  }
  await expect(
    world.service.reserveConversationContextBoundary(
      CONVERSATION,
      INTERNAL_SESSION_READ_SCOPE,
      {
        actorId: OWNER,
        policy: 'empty-next-cold-start',
        expectedCurrentSessionId: root,
        idempotencyKey: 'reset',
      },
    ),
  ).rejects.toMatchObject({ code: 'conversation_continuation_unstarted' });
  await expect(
    world.service.prepareConversationHandoff(
      CONVERSATION,
      INTERNAL_SESSION_READ_SCOPE,
      {
        agentId: 'other',
        environmentId: 'current',
        idempotencyKey: 'switch',
        messageDigest: 'message',
      },
    ),
  ).rejects.toMatchObject({ code: 'conversation_continuation_unstarted' });
  world.inbox.stop();
  await world.inbox.idle();
  const restarted = station({
    root: world.root,
    birth: 'after',
    modelPerTurn: false,
  });
  await history(restarted);
  expect((await restarted.send('after-reload', 'Review the map')).status).toBe(
    200,
  );
  expect(restarted.adapter.starts[0]?.threadId).toBe(
    start.mock.calls[0]?.[0].threadId,
  );
});

test('a new send after an unconfirmed continuation offers a fork without another engine call', async () => {
  const world = station({ birth: 'before', modelPerTurn: false });
  expect((await world.send('initial', 'Look up the timetable')).status).toBe(
    200,
  );
  const root = world.service.currentConversationSessionId(CONVERSATION);
  await eventually(() => expect(world.service.hasActiveTurn(root)).toBe(false));
  vi.spyOn(world.adapter, 'startSession').mockRejectedValueOnce(
    new Error('Lost the start response'),
  );
  expect(
    (
      await world.send('lost', 'Check the map', {
        target: {
          environment: { kind: 'current' },
          agent: AGENT,
          model: { override: 'opus' },
        },
      })
    ).ok,
  ).toBe(false);
  world.inbox.stop();
  await world.inbox.idle();
  const restarted = station({
    root: world.root,
    birth: 'after',
    modelPerTurn: false,
  });
  const next = await restarted.send('another', 'Check the route');
  expect(await next.json()).toMatchObject({
    success: false,
    code: 'conversation_start_unconfirmed',
    error:
      "Station can't tell if this chat is still starting. Your new message wasn't sent.",
  });
  expect(restarted.adapter.starts).toHaveLength(0);
  expect(restarted.store.conversationSessions(CONVERSATION)).toHaveLength(2);
});
