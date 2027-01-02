import { renameSync } from 'node:fs';
import { projectSupervisionWakeKey } from '@kontourai/station-contracts/project-supervision';
import { expect, test, vi } from 'vitest';
import { taskHandoffFixture } from './helpers/task-handoff-fixture.js';

type Fixture = Awaited<ReturnType<typeof taskHandoffFixture>>;
type Dispatched = Awaited<ReturnType<Fixture['dispatch']>>;
const timeout = 30_000;
const missing = 'Handoff requires a Task started with Dispatch.';
const unavailable = 'Start a lead chat for this Task in your own workspace.';

async function checkpoint(f: Fixture, item: Dispatched) {
  expect(
    f.store.latestEventByMethod(item.lead, 'turn.completed'),
  ).toBeUndefined();
  const eventId = await item.complete();
  return vi.waitFor(
    async () => {
      const { wakes } = await item.read();
      expect(wakes).toHaveLength(1);
      const wake = wakes[0]!;
      expect(wake).toMatchObject({
        state: 'queued',
        conversationId: f.coordinator.conversationId,
        observation: { checkpointRevision: eventId },
      });
      return projectSupervisionWakeKey(wake.id);
    },
    { timeout: 5000 },
  );
}

async function placed(f: Fixture, key: string) {
  await vi.waitFor(
    () => {
      expect(f.receipts()).toMatchObject([{ key, state: 'placed' }]);
      expect(f.deliveries()).toHaveLength(1);
      const turn = f.deliveries()[0]!;
      expect(turn.threadId).toBe(f.coordinator.sessionId);
      expect(
        f.entries().find((entry) => entry.clientTurnId === key),
      ).toMatchObject({
        state: 'sent',
        sessionId: f.coordinator.sessionId,
      });
    },
    { timeout: 5000 },
  );
}

test(
  'Project dispatch and the saved room plan deliver one new checkpoint to the separate coordinator',
  async () => {
    const f = await taskHandoffFixture();
    const item = await f.dispatch();
    await item.start();
    expect(f.receipts()).toHaveLength(0);
    const key = await checkpoint(f, item);
    await placed(f, key);
    const wake = (await item.read()).wakes[0]!;
    expect(f.deliveries()[0]?.input).toContain(
      wake.observation.checkpointRevision,
    );
    expect(f.deliveries()[0]?.input).toContain(item.task.id);
  },
  timeout,
);

test(
  'a fresh actionable turn past the cooldown still respects the one-follow-up budget',
  async () => {
    const realNow = Date.now.bind(Date);
    let offset = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const f = await taskHandoffFixture();
    const item = await f.dispatch();
    await item.start(1);
    const key = await checkpoint(f, item);
    await placed(f, key);
    await vi.waitFor(() =>
      expect(f.service.hasActiveTurn(f.coordinator.sessionId)).toBe(false),
    );
    offset = 90_000;
    const next = await item.complete();
    await vi.waitFor(
      async () => {
        const report = await item.read();
        expect(report.serverNow).toBeGreaterThan(
          report.wakes[0]!.createdAt + 60_000,
        );
        expect(report.serverNow).toBeLessThan(report.intent!.policy.stopAt);
        expect(report.intent?.observation).toMatchObject({
          wait: 'actionable',
          checkpointRevision: next,
        });
        expect(report.intent?.hold).toBe('wake-limit');
        expect(report.wakes).toHaveLength(1);
      },
      { timeout: 5000 },
    );
    await placed(f, key);
  },
  timeout,
);

test.each([
  'live',
  'stop',
  'successor',
  'coordinator-session',
  'project-supervision',
] as const)(
  'a queued follow-up is rechecked at placement (%s)',
  async (mode) => {
    const f = await taskHandoffFixture();
    const item = await f.dispatch();
    const started = await item.start(3);
    await f.holdCoordinator();
    const key = await checkpoint(f, item);
    await vi.waitFor(() =>
      expect(f.receipts()).toMatchObject([{ key, state: 'queued' }]),
    );
    expect(f.deliveries()).toHaveLength(0);
    if (mode === 'stop') {
      const stopped = await item.stop();
      expect(stopped.intent).toMatchObject({
        state: 'cancelled',
        generation: 2,
        away: started.intent!.away,
      });
      expect(stopped.serverNow).toBeLessThan(started.intent!.policy.stopAt);
      expect(stopped.wakes.length).toBeLessThan(
        started.intent!.policy.maxWakes,
      );
    } else if (mode === 'successor') {
      const successor = item.lead + '-next';
      f.store.reserveConversationContextBoundary({
        boundaryId: crypto.randomUUID(),
        conversationId: item.lead,
        predecessorSessionId: item.lead,
        successorSessionId: successor,
        idempotencyKey: crypto.randomUUID(),
        policy: 'empty-next-cold-start',
        status: 'reserved',
        actorId: f.owner,
        createdAt: new Date().toISOString(),
      });
      await f.service.dispatch(
        {
          type: 'startSession',
          input: {
            threadId: successor,
            provider: 'claude',
            cwd: f.workspace,
            metadata: { userId: f.owner },
          },
        },
        { userId: f.owner },
      );
      await vi.waitFor(() =>
        expect(
          f.store.latestEventByMethod(successor, 'session.started'),
        ).toBeDefined(),
      );
      expect(f.service.currentConversationSessionId(item.lead)).toBe(successor);
      expect(item.stored().sessionId).toBe(item.lead);
      await vi.waitFor(() =>
        expect(
          f.service.canUserReadConversation(item.lead, f.actor.readAuthority),
        ).toBe(true),
      );
      const next = await item.read();
      expect(next.away?.blocked).toBeUndefined();
      expect(next.away?.plan?.revision).toBeDefined();
      expect(next.away?.plan?.revision).not.toBe(
        started.intent!.away!.revision,
      );
    } else if (mode !== 'live') {
      await f.previews.setEnabled(mode, false);
    }
    f.engine.release();
    if (mode === 'live') return placed(f, key);
    await vi.waitFor(
      () =>
        expect(
          f.entries().find((entry) => entry.clientTurnId === key),
        ).toMatchObject({
          state: 'refused',
          reasonCode: 'supervision_retired_or_stale',
        }),
      { timeout: 5000 },
    );
    expect(f.deliveries()).toHaveLength(0);
  },
  timeout,
);

test.each([
  'missing',
  'linked',
  'workspace',
  'owner',
  'automation',
  'automation with session',
] as const)(
  'refuses handoff without an eligible lead (%s)',
  async (mode) => {
    const f = await taskHandoffFixture();
    const item =
      mode === 'workspace' || mode === 'automation with session'
        ? await f.dispatch(mode === 'automation with session')
        : mode === 'owner'
          ? await f.otherOwner()
          : await f.unassigned(mode === 'linked', mode === 'automation');
    if (mode === 'workspace') {
      expect((await item.read()).away?.blocked).toBeUndefined();
      renameSync(f.workspace, f.workspace + '-missing');
    }
    try {
      const reason =
        mode === 'missing' || mode === 'linked' ? missing : unavailable;
      const view = await item.read();
      expect(view.away?.blocked).toBe(reason);
      const revision = view.away?.plan?.revision;
      if (!revision) throw new Error('Expected a readable plan');
      const res = await f.request(
        item.supervision,
        'PUT',
        item.command(revision),
      );
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ success: false, error: reason });
      expect(await item.read()).toMatchObject({ intent: null, wakes: [] });
      expect(f.receipts()).toHaveLength(0);
      expect(f.deliveries()).toHaveLength(0);
    } finally {
      if (mode === 'workspace')
        renameSync(f.workspace + '-missing', f.workspace);
    }
  },
  timeout,
);

test(
  'the same request marked as agent work cannot start the owner’s handoff',
  async () => {
    const f = await taskHandoffFixture();
    const item = await f.dispatch();
    const draft = await item.read();
    const revision = draft.away?.plan?.revision;
    if (!revision || draft.away?.blocked)
      throw new Error('Expected an eligible handoff');
    const res = await f.request(
      item.supervision,
      'PUT',
      item.command(revision),
      true,
    );
    expect(res.status).toBe(403);
    expect(await item.read()).toMatchObject({ intent: null, wakes: [] });
    expect(f.receipts()).toHaveLength(0);
  },
  timeout,
);

test.each(['coordinator-session', 'project-supervision'] as const)(
  'turning off %s withdraws read and write without creating an intent',
  async (flag) => {
    const f = await taskHandoffFixture();
    const item = await f.dispatch();
    const revision = (await item.read()).away?.plan?.revision;
    if (!revision) throw new Error('Missing plan');
    await f.previews.setEnabled(flag, false);
    for (const method of ['GET', 'PUT']) {
      const res = await f.request(
        item.supervision,
        method,
        method === 'PUT' ? item.command(revision) : undefined,
      );
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({
        code: 'feature_preview_disabled',
        previewId: flag,
      });
    }
    await f.previews.setEnabled(flag, true);
    expect(await item.read()).toMatchObject({ intent: null, wakes: [] });
    expect(f.receipts()).toHaveLength(0);
  },
  timeout,
);
