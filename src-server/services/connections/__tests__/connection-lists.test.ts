import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { withStartDeadline } from '../../execution-target/start-deadline.js';
import { ConnectionLists } from '../connection-lists.js';
import type { ConnectionService } from '../connection-service.js';

let engine: { status: string; config: Record<string, unknown> };
/** How long the engine takes to answer; it is cut off at the limit it gets. */
let takesMs: number;
let lists: ConnectionLists;
let asked: string[];

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  takesMs = 0;
  asked = [];
  const connections = {
    readConnection: async (
      id: string,
      options: { checkTimeoutMs: number; includeModelCatalog?: boolean },
    ) => {
      asked.push(id);
      // A start needs no models, and listing them can take as long again.
      expect(options.includeModelCatalog).toBe(false);
      const cutOff = takesMs > options.checkTimeoutMs;
      await new Promise((answered) =>
        setTimeout(answered, Math.min(takesMs, options.checkTimeoutMs)),
      );
      return {
        status: 'found',
        connection: {
          id,
          kind: 'agent',
          type: id,
          name: id,
          enabled: true,
          ...engine,
          ...(cutOff
            ? { status: 'degraded', config: { inspectionPartial: true } }
            : {}),
        },
      };
    },
    listRuntimeConnections: async () => [],
    accountsInUse: async () => new Map(),
    savedModelProviders: () => [],
  };
  lists = new ConnectionLists(connections as unknown as ConnectionService);
});
afterEach(() => {
  lists.dispose();
  vi.useRealTimers();
});

const start = async (id: string): Promise<ConnectionConfig> => {
  const read = await lists.readForStart(id);
  if (read.status !== 'found') throw new Error(read.status);
  return read.connection;
};

test('a start waits for an engine that takes 20 seconds', async () => {
  engine = { status: 'ready', config: {} };
  takesMs = 20_000;
  const started = start('codex');
  await pass(20_000);
  expect(await started).toMatchObject({ status: 'ready' });
  expect(asked).toEqual(['codex']);
});

test('one that never answers ends the start before the page gives up', async () => {
  engine = { status: 'ready', config: {} };
  takesMs = Number.MAX_SAFE_INTEGER;
  const started = start('codex');
  await pass(25_000);
  expect(await started).toMatchObject({ readiness: 'no-answer' });
});

test('a start that spent 23 seconds choosing an engine gives its check only two more', async () => {
  engine = { status: 'ready', config: {} };
  takesMs = 3_000;
  await withStartDeadline(async () => {
    await pass(23_000);
    const started = start('codex');
    await pass(2_000);
    expect(await started).toMatchObject({ readiness: 'no-answer' });
  });
});

test('one that answered "not ready" is refused at once, not waited for', async () => {
  engine = { status: 'missing_prerequisites', config: {} };
  const refused = await (async () => {
    const started = start('codex');
    await pass(0);
    return started;
  })();
  expect(refused.status).toBe('missing_prerequisites');
  expect(refused).not.toHaveProperty('readiness');
});

test('a connected command is waited for until its handshake has ended', async () => {
  engine = { status: 'degraded', config: { acpProbeStatus: 'probing' } };
  const started = start('acp');
  await pass(5_000);
  engine = { status: 'ready', config: { acpProbeStatus: 'available' } };
  await pass(300);
  expect(await started).toMatchObject({ status: 'ready' });

  engine = { status: 'degraded', config: { acpProbeStatus: 'probing' } };
  const silent = start('acp');
  await pass(25_300);
  expect(await silent).toMatchObject({ readiness: 'no-answer' });
});
