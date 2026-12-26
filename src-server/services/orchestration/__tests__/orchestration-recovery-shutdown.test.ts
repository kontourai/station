import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

const makeTempDir = trackTempDirs();
afterEach(() => vi.useRealTimers());

function serviceWithRecovery(dispose: () => Promise<void>) {
  const store = new EventStore(
    join(makeTempDir('recovery-shutdown-'), 'events.sqlite'),
  );
  const adapter = new GateTestAdapter();
  const stopAll = vi.spyOn(adapter, 'stopAll');
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus: new EventBus(),
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  service.initialize();
  const coordinator = (
    service as unknown as {
      recoveryCoordinator: { dispose(): Promise<void> };
    }
  ).recoveryCoordinator;
  vi.spyOn(coordinator, 'dispose').mockImplementation(dispose);
  return { service, stopAll, store };
}

test('a recovery that only ends with its engine does not hold up stopping it', async () => {
  let release!: () => void;
  const hanging = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { service, stopAll, store } = serviceWithRecovery(() => hanging);
  stopAll.mockImplementation(async () => release());
  vi.useFakeTimers();
  const shutdown = service.shutdown();
  await vi.advanceTimersByTimeAsync(499);
  // Its head start: a recovery that is about to end does so first.
  expect(stopAll).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await shutdown;
  expect(stopAll).toHaveBeenCalledOnce();
  store.close();
});

test('a recovery left unsettled is still reported', async () => {
  const { service, stopAll, store } = serviceWithRecovery(async () => {
    throw new Error('Recovery shutdown left 1 obligation unsettled.');
  });
  await expect(service.shutdown()).rejects.toThrow(
    'Provider adapter shutdown failed.',
  );
  expect(stopAll).toHaveBeenCalledOnce();
  store.close();
});
