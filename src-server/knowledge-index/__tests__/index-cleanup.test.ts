import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { CONVERSATION_ROOT_ID } from '../../knowledge-store/adapters/conversation-store.js';
import { GraphCleanup } from '../index-cleanup.js';

const makeTempDir = trackTempDirs();
test('a disconnected graph stays pending across restart until the right database confirms deletion', async () => {
  const home = makeTempDir('graph-removals-');
  const target = {
    uri: 'neo4j://graph.example',
    database: 'notes',
    password: 'password-to-keep-out',
  };
  let connection: typeof target | null = target;
  const current = () => connection;
  const run = vi.fn(async () => ({ records: [] }));
  const close = vi.fn(async () => {});
  const connect = vi.fn(async () => ({
    ok: true,
    driver: { session: () => ({ run, close }), close },
  }));
  const graph = new GraphCleanup(home, connect, current);
  graph.remember(target);
  connection = null;
  graph.remove('old-chat');
  expect(graph.waiting).toBe(true);
  const saved = readFileSync(
    join(home, 'knowledge-index', 'graph-removals.json'),
    'utf8',
  );
  expect(saved).not.toContain(target.password);
  expect(saved).not.toContain(target.uri);
  connection = { ...target, database: 'other' };
  const resumed = new GraphCleanup(home, connect, current);
  resumed.retry();
  expect(connect).not.toHaveBeenCalled();
  connection = target;
  run.mockRejectedValueOnce(new Error('offline'));
  resumed.retry();
  await resumed.idle();
  expect(resumed.waiting).toBe(true);
  const retry = new GraphCleanup(home, connect, current);
  retry.retry();
  await retry.idle();
  expect(run).toHaveBeenLastCalledWith(
    expect.stringContaining('DETACH DELETE'),
    { rootId: CONVERSATION_ROOT_ID, all: false, ids: ['old-chat'] },
  );
  expect(retry.waiting).toBe(false);
  expect(close).toHaveBeenCalledTimes(4);
  retry.remove();
  await retry.idle();
  expect(run).toHaveBeenLastCalledWith(
    expect.stringContaining('DETACH DELETE'),
    expect.objectContaining({ all: true }),
  );
  expect(new GraphCleanup(home, connect, current).waiting).toBe(false);
});
