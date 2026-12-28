import { join } from 'node:path';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';

/** The Inbox says "6 files changed" from this count, so it must be the turn's own. */
describe('EventStore.readTurnFilesChanged', () => {
  const temp = trackTempDirs();
  let store: EventStore;
  let sequence: number;

  beforeEach(() => {
    store = new EventStore(
      join(temp('turn-files-changed-'), 'orchestration.sqlite'),
    );
    sequence = 0;
  });

  afterEach(() => {
    store.close();
  });

  function append(turnId: string, fields: Record<string, unknown>) {
    sequence += 1;
    store.appendEvent({
      eventId: `event-${sequence}`,
      provider: 'claude',
      threadId: 'thread-1',
      createdAt: `2026-12-23T10:00:${String(sequence).padStart(2, '0')}.000Z`,
      turnId,
      ...fields,
    } as CanonicalRuntimeEvent);
  }

  function call(
    turnId: string,
    file: string,
    {
      kind = 'edit',
      status = 'success',
    }: { kind?: string; status?: string } = {},
  ) {
    const toolCallId = `call-${sequence}`;
    append(turnId, {
      method: 'tool.started',
      toolCallId,
      toolName: 'Edit',
      arguments: { file_path: file },
    });
    append(turnId, {
      method: 'tool.completed',
      toolCallId,
      toolName: 'Edit',
      status,
      ...(kind ? { toolKind: kind } : {}),
    });
  }

  test('counts each changed file of that turn once', () => {
    call('turn-1', 'a.ts');
    call('turn-1', 'a.ts');
    call('turn-1', 'b.ts', { kind: 'delete' });
    call('turn-1', 'read-only.ts', { kind: 'read' });
    call('turn-1', 'refused.ts', { status: 'error' });
    call('turn-2', 'other-turn.ts');

    expect(store.readTurnFilesChanged('thread-1', 'turn-1')).toBe(2);
  });

  test('a turn that only read files changed none', () => {
    call('turn-1', 'a.ts', { kind: 'read' });
    expect(store.readTurnFilesChanged('thread-1', 'turn-1')).toBe(0);
  });

  test.each([
    ['no path at all', {}],
    ['a list that is not one of changes', { changes: ['a.ts', 7] }],
    ['a change moved out of the event', { changes: { ref: 'sha256:1' } }],
  ])('a change that names no file (%s) is unknown, never none', (_, args) => {
    call('turn-1', 'a.ts');
    append('turn-1', {
      method: 'tool.started',
      toolCallId: 'unnamed',
      toolName: 'apply_patch',
      arguments: args,
    });
    append('turn-1', {
      method: 'tool.completed',
      toolCallId: 'unnamed',
      toolName: 'apply_patch',
      status: 'success',
      toolKind: 'edit',
    });
    expect(store.readTurnFilesChanged('thread-1', 'turn-1')).toBeUndefined();
  });

  test('an engine that reports no tool kinds leaves the count unknown', () => {
    call('turn-1', 'a.ts', { kind: '' });
    expect(store.readTurnFilesChanged('thread-1', 'turn-1')).toBeUndefined();
    expect(store.readTurnFilesChanged('thread-1', 'missing')).toBeUndefined();
  });
});
