import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { createRuntimeResourcePostureController } from '../../infra/resource-posture.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

const makeTempDir = trackTempDirs();
const owner = { userId: LOCAL_OPERATOR_PRINCIPAL_ID };
const minute = 60_000;
afterEach(() => vi.useRealTimers());

function event(threadId: string) {
  return {
    threadId,
    eventId: randomUUID(),
    createdAt: new Date().toISOString(),
    provider: 'claude' as const,
  };
}

function boot(
  path: string,
  setting = async () => true,
  usageLimitResumeReady?: Promise<void>,
) {
  const store = new EventStore(path);
  const adapter = new GateTestAdapter();
  adapter.metadata.recovery = {
    sameSession: true,
    maxAttempts: 1,
    application: 'unsupported',
  };
  const startSession = adapter.startSession.bind(adapter);
  const starts = vi
    .spyOn(adapter, 'startSession')
    .mockImplementation(async (input) => {
      const { threadId } = input;
      // Hold the real start lease across the other overdue timers.
      await new Promise((resolve) => setImmediate(resolve));
      adapter.events.push({
        ...event(threadId),
        method: 'session.started',
        sessionId: threadId,
        metadata: input.metadata,
      });
      return {
        ...(await startSession(input)),
        resumeCursor: input.resumeCursor ?? `cursor-${threadId}`,
      };
    });
  const sends = vi
    .spyOn(adapter, 'sendTurn')
    .mockImplementation(async (input) => {
      const { threadId, recoveryCorrelationId } = input;
      const turnId = randomUUID();
      adapter.events.push({
        ...event(threadId),
        turnId,
        method: 'turn.started',
        prompt: input.displayInput ?? input.input,
        metadata: { recoveryCorrelationId },
      });
      return { threadId, turnId };
    });
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus: new EventBus(),
    eventStore: store,
    resourcePosture: createRuntimeResourcePostureController(),
    usageLimitResumeReady,
    resolveUsageLimitAutoResume: setting,
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  service.initialize();
  return {
    service,
    store,
    adapter,
    starts,
    sends,
    async close() {
      try {
        await service.shutdown();
      } finally {
        store.close();
      }
    },
  };
}

async function shutdownAtLimit(threads: string[]) {
  vi.useFakeTimers({ toFake: ['Date'] });
  const path = join(makeTempDir('usage-reset-'), 'events.sqlite');
  const { service, adapter, close } = boot(path);
  const reset = Date.now() + 10 * minute;
  try {
    for (const threadId of threads) {
      await service.dispatch(
        {
          type: 'startSession',
          input: {
            provider: 'claude',
            threadId,
            metadata: owner,
            persistSession: true,
          },
        },
        owner,
      );
      const turnId = randomUUID();
      adapter.events.push({
        ...event(threadId),
        turnId,
        method: 'turn.started',
        prompt: `Finish ${threadId}`,
      });
      adapter.events.push({
        ...event(threadId),
        turnId,
        method: 'runtime.error',
        severity: 'error',
        code: 'usageLimitExceeded',
        retriable: false,
        message: 'Usage limit reached',
        details: {
          usageLimit: true,
          scope: 'account',
          resetAt: new Date(reset).toISOString(),
        },
      });
      await vi.waitFor(async () =>
        expect(await service.readUsageLimitRecovery(threadId)).toMatchObject({
          outcome: 'armed',
        }),
      );
    }
  } finally {
    await close();
  }
  vi.setSystemTime(reset + minute);
  return path;
}

test('after shutdown, every overdue chat starts once and sends its own prompt once', async () => {
  const threads = ['one', 'two', 'three'];
  const path = await shutdownAtLimit(threads);
  const { service, starts, sends, close } = boot(path);
  try {
    service.initialize();
    await vi.waitFor(() => expect(sends).toHaveBeenCalledTimes(threads.length));
    for (const threadId of threads) {
      expect(starts).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId,
          resumeCursor: `cursor-${threadId}`,
        }),
      );
      expect(sends).toHaveBeenCalledWith(
        expect.objectContaining({ threadId, input: `Finish ${threadId}` }),
      );
    }
  } finally {
    await close();
  }
  expect(starts).toHaveBeenCalledTimes(threads.length);
  expect(sends).toHaveBeenCalledTimes(threads.length);
});

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test('overdue resets wait for Agents and respect cancellation, a new message and a hold during settings load', async () => {
  const path = await shutdownAtLimit(['canceled', 'newer', 'held', 'waiting']);
  vi.setSystemTime(Date.now() + 2 * 24 * 60 * minute);
  const ready = gate();
  const settings = gate();
  const load = vi.fn(async () => {
    await settings.promise;
    return true;
  });
  const { service, store, adapter, starts, sends, close } = boot(
    path,
    load,
    ready.promise,
  );
  try {
    await service.whenSessionAttachmentSettled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(load).not.toHaveBeenCalled();
    expect(starts).not.toHaveBeenCalled();
    ready.release();
    await vi.waitFor(() => expect(load).toHaveBeenCalled());
    const cancel = service.actOnUsageLimitRecovery('canceled', 'cancel');
    const hold = service.actOnUsageLimitRecovery('held', 'hold');
    adapter.events.push({
      ...event('newer'),
      method: 'turn.started',
      turnId: randomUUID(),
      prompt: 'Change of plan',
    });
    await vi.waitFor(() =>
      expect(
        store.latestEventByMethod('newer', 'turn.started')?.payload,
      ).toMatchObject({ prompt: 'Change of plan' }),
    );
    expect(await service.readUsageLimitRecovery('newer')).toMatchObject({
      outcome: 'canceled',
      outcomeReason: 'superseded',
    });
    expect(starts).not.toHaveBeenCalled();
    settings.release();
    expect((await cancel).result.kind).toBe('canceled');
    expect((await hold).result.kind).toBe('chosen');
    await vi.waitFor(() =>
      expect(sends).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: 'waiting' }),
      ),
    );
    expect(await service.readUsageLimitRecovery('held')).toMatchObject({
      outcome: 'manual',
    });
  } finally {
    ready.release();
    settings.release();
    await close();
  }
  expect(starts).toHaveBeenCalledOnce();
  expect(sends).toHaveBeenCalledOnce();
});

test('restarts before and after a reset dispatch cause just one start and one send', async () => {
  const path = await shutdownAtLimit(['update']);
  const ready = gate();
  const first = boot(path, async () => true, ready.promise);
  try {
    await first.service.whenSessionAttachmentSettled();
    await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    await first.close();
  }
  const next = boot(path);
  try {
    ready.release();
    await vi.waitFor(() => expect(next.sends).toHaveBeenCalledOnce());
  } finally {
    await next.close();
  }
  expect(first.starts).not.toHaveBeenCalled();
  expect(first.sends).not.toHaveBeenCalled();
  expect(next.starts).toHaveBeenCalledOnce();
  expect(next.sends).toHaveBeenCalledOnce();

  // A further restart just after dispatch cannot replay a second time.
  const latest = boot(path);
  try {
    await latest.service.whenSessionAttachmentSettled();
    const result = await latest.service.readUsageLimitRecovery('update');
    expect(result?.outcome).toBe('canceled');
  } finally {
    await latest.close();
  }
  expect(latest.starts).not.toHaveBeenCalled();
  expect(latest.sends).not.toHaveBeenCalled();
});
