import { join } from 'node:path';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

const makeTempDir = trackTempDirs();
const THREAD = 'streamed';
const DELTAS = 60;

test('a streamed token reads no session projection, and a stamped one still moves the lifecycle', async () => {
  const store = new EventStore(
    join(makeTempDir('streamed-deltas-'), 'orchestration.sqlite'),
  );
  const adapter = new GateTestAdapter();
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus: new EventBus(),
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  const reads = vi.spyOn(store, 'listSessionProjectionEvents');
  const base = {
    provider: 'claude',
    threadId: THREAD,
    createdAt: '2026-12-01T00:00:00.000Z',
  } as const;
  const delta = (id: string, text: string) =>
    ({
      ...base,
      eventId: id,
      method: 'content.text-delta',
      turnId: 'turn-1',
      itemId: 'answer',
      delta: text,
    }) satisfies CanonicalRuntimeEvent;
  const stored = (method: string) =>
    store
      .listEvents(THREAD)
      .map((row) => row.payload)
      .filter((event) => event.method === method);
  try {
    service.initialize();
    adapter.events.push({
      ...base,
      eventId: 'started',
      method: 'session.started',
      sessionId: THREAD,
      metadata: { userId: 'owner' },
    });
    adapter.events.push({
      ...base,
      eventId: 'turn',
      method: 'turn.started',
      turnId: 'turn-1',
      prompt: 'go',
    });
    await vi.waitFor(() => expect(stored('turn.started')).toHaveLength(1));

    reads.mockClear();
    for (let index = 0; index < DELTAS; index++)
      adapter.events.push(delta(`delta-${index}`, `${index} `));
    const text = Array.from({ length: DELTAS }, (_, index) => `${index} `);
    await vi.waitFor(() =>
      expect(
        stored('content.text-delta')
          .map((event) => (event as { delta: string }).delta)
          .join(''),
      ).toBe(text.join('')),
    );
    expect(reads).not.toHaveBeenCalled();

    // An adapter-stamped state is a transition and still needs the fold.
    adapter.events.push({
      ...delta('stamped', 'waiting'),
      sessionState: 'blocked',
    });
    await vi.waitFor(() =>
      expect(stored('content.text-delta').at(-1)).toMatchObject({
        delta: 'waiting',
        sessionState: 'blocked',
        previousState: 'running',
      }),
    );
    expect(reads).toHaveBeenCalled();
  } finally {
    await service.shutdown();
    store.close();
  }
});
