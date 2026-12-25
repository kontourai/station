/**
 * A chat on Codex that a hard stop cuts off right after it began goes on with
 * the same Codex conversation: the real adapter and the real event store, with
 * a stand-in for the Codex app-server on the other end of the pipe.
 */
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import { CodexAdapter } from '../adapters/codex-adapter.js';
import {
  emit,
  FakeCodexProcess,
  flushIo,
  THREAD,
  waitFor,
} from './codex-adapter-wire-harness.js';

const temp = trackTempDirs();

test('the first turn is cut off by a hard stop, and the next start resumes it', async () => {
  const path = join(temp('codex-hard-stop-'), 'events.sqlite');
  const at = '2026-12-25T06:00:00.000Z';
  let store = new EventStore(path);
  const adapterOn = (process: FakeCodexProcess) =>
    new CodexAdapter({
      processFactory: () => process as never,
      nativeSessionOwnership: {
        assertMutable: (id) => store.assertNativeSessionMutable(id),
        claim: (key, id, rebind, cursor) =>
          store.claimNativeSessionIdentity(key, id, rebind, cursor),
        retired: (id) => store.recordNativeSessionRetired(id),
      },
    });
  const start = { provider: 'codex', threadId: THREAD, cwd: '/tmp' } as const;
  const sent = (process: FakeCodexProcess, method: string) =>
    process.stdin.lines
      .map((line) => JSON.parse(line))
      .find((line) => line.method === method);
  try {
    const first = new FakeCodexProcess();
    const starting = adapterOn(first).startSession(start);
    await flushIo();
    await emit(first, { id: '1', result: { userAgent: 'test' } });
    await emit(first, { id: '2', result: { thread: { id: 'codex-thread' } } });
    await starting;
    // What Station stores of a chat while its first turn runs: no cursor yet.
    store.upsertSession({
      ...start,
      status: 'running',
      createdAt: at,
      updatedAt: at,
    });
    // The hard stop: the adapter saves nothing and stops nothing.
    store.close();

    store = new EventStore(path);
    const { resumeCursor } = store.readSessionByThread(THREAD)!;
    expect(resumeCursor).toMatchObject({ codexThreadId: 'codex-thread' });
    const second = new FakeCodexProcess();
    const resuming = adapterOn(second).startSession({ ...start, resumeCursor });
    await flushIo();
    await emit(second, { id: '1', result: { userAgent: 'test' } });
    const resume = await waitFor(
      () => sent(second, 'thread/resume'),
      'thread/resume',
    );
    expect(resume.params.threadId).toBe('codex-thread');
    expect(sent(second, 'thread/start')).toBeUndefined();
    await emit(second, {
      id: resume.id,
      result: { thread: { id: 'codex-thread' } },
    });
    await resuming;
  } finally {
    store.close();
  }
});
