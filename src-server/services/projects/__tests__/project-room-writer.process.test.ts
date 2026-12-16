import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { expect, test } from 'vitest';
import {
  executeOwnedProcess,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from '../../../../scripts/lib/owned-process.mjs';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createProjectRoomRuntime } from '../project-room-store.js';

const makeTempDir = trackTempDirs();
const scope = {
  stationId: 'station',
  localProjectId: 'incarnation',
  portableProjectId: 'portable',
  localProjectSlug: 'project',
};
const actor = { kind: 'person' as const, id: 'alice', displayName: 'Alice' };
const first = { intentId: randomUUID(), text: 'before failover' };
const current = () => {};

const owner = `
import { createProjectRoomRuntime } from ${JSON.stringify(new URL('../project-room-store.ts', import.meta.url).href)};
const runtime = createProjectRoomRuntime(process.argv[1]);
const scope = ${JSON.stringify(scope)};
const actor = ${JSON.stringify(actor)};
runtime.store.ensureRoom(scope, () => {});
runtime.store.append(scope, actor, ${JSON.stringify(first)}, () => {});
process.once('message', () => { runtime.close(); process.disconnect(); });
process.send('committed');
`;

test('only a stopped Project Room writer can be replaced and the new epoch replays the same receipt', {
  timeout: 30_000,
}, async () => {
  const home = makeTempDir('room-writer-');
  const standby = createProjectRoomRuntime(home);
  const execution = executeOwnedProcess(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', owner, home],
    spawn,
    'Project Room writer',
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true },
  );
  try {
    const ready = await Promise.race([
      once(execution.child, 'message', { signal: AbortSignal.timeout(15000) }),
      execution.completion.then(() => {
        throw new Error('Room owner exited before commit');
      }),
    ]);
    expect(ready[0]).toBe('committed');
    const { store } = standby;
    const { roomId, messages } = store.history(scope);
    expect(messages).toHaveLength(1);
    const original = store.checkpoint(roomId);
    expect(original).toMatchObject({ epoch: 1, lastSeq: 1 });
    const next = { intentId: randomUUID(), text: 'second' };
    // Exact retries can resolve on a reader. Mutations cannot steal a live room.
    expect(store.append(scope, actor, first, current)).toEqual(messages[0]);
    expect(() => store.append(scope, actor, next, current)).toThrow(
      'writer_unavailable',
    );
    expect(() =>
      store.updateNote(
        scope,
        actor,
        { expectedRevision: 0, markdown: 'no', sourceMessageIds: [] },
        current,
      ),
    ).toThrow('writer_unavailable');
    expect(() =>
      store.updateChannel(scope, roomId, { topic: 'no' }, current),
    ).toThrow('writer_unavailable');
    expect(() =>
      store.reserveRequest(
        scope,
        actor,
        { intentId: randomUUID(), agentId: 'agent', text: 'no' },
        current,
      ),
    ).toThrow('writer_unavailable');
    expect(store.getNote(scope)).toBeNull();
    expect(store.checkpoint(roomId)).toEqual(original);
    // A different channel may be served by this process immediately.
    const other = store.createChannel(scope, { name: 'other' }, current);
    expect(store.append(scope, actor, next, current, other.channelId).seq).toBe(
      1,
    );
    execution.child.send('close');
    expect(await waitForSuiteSettlement(execution, 5000)).toBe(true);
    expect((await execution.completion).status).toBe(0);
    expect(store.append(scope, actor, next, current).seq).toBe(2);
    expect(store.checkpoint(roomId)).toMatchObject({
      epoch: 2,
      revision: original.revision + 1,
      lastSeq: 2,
    });
    expect(store.append(scope, actor, first, current)).toEqual(messages[0]);
    expect(store.history(scope, 1).messages.map((m) => m.text)).toEqual([
      'second',
    ]);
    expect(store.checkpoint(other.channelId).epoch).toBe(1);
  } finally {
    standby.close();
    const result = await terminateSuiteExecution(execution, {
      processLabel: 'Project Room writer',
      waitForSuiteSettlement,
      terminationGraceMs: 1000,
      terminationForceMs: 1000,
    });
    expect(result).toMatchObject({ settled: true, errors: [] });
  }
});
