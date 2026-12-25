import { join } from 'node:path';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';

const makeTempDir = trackTempDirs();

function openStore() {
  const store = new EventStore(join(makeTempDir('refused-'), 'events.sqlite'));
  let count = 0;
  const append = (threadId: string, event: Record<string, unknown>) => {
    count += 1;
    store.appendEvent({
      eventId: `event-${count}`,
      provider: 'claude',
      threadId,
      createdAt: '2026-12-24T10:00:00.000Z',
      ...event,
    } as unknown as CanonicalRuntimeEvent);
  };
  return { store, append };
}

test('two sessions match only with the same Agent, engine and folder', () => {
  const { store, append } = openStore();
  try {
    const configure = (
      threadId: string,
      cwd: string,
      metadata: Record<string, unknown> = {},
    ) => {
      append(threadId, {
        method: 'session.configured',
        sessionId: threadId,
        cwd,
        metadata: {
          targetKind: 'agent',
          targetId: 'writer',
          connectionId: 'claude',
          ...metadata,
        },
      });
      // The engine's own report names no Agent and must not decide.
      append(threadId, {
        method: 'session.configured',
        sessionId: threadId,
        cwd,
        metadata: { model: 'any' },
      });
    };
    configure('refused', '/work/a');
    configure('successor', '/work/a');
    configure('other-folder', '/work/b');
    configure('other-agent', '/work/a', { targetId: 'reviewer' });
    configure('other-engine', '/work/a', { connectionId: 'claude-2' });
    expect(store.sameSessionBinding('refused', 'successor')).toBe(true);
    for (const other of [
      'other-folder',
      'other-agent',
      'other-engine',
      'unknown',
    ])
      expect(store.sameSessionBinding('refused', other)).toBe(false);
    expect(store.sameSessionBinding('unknown', 'unknown-too')).toBe(false);
  } finally {
    store.close();
  }
});

test('only the turn of the latest error counts as work that was cut off', () => {
  const { store, append } = openStore();
  try {
    const refuse = (turnId: string) =>
      append('chat', {
        method: 'runtime.error',
        turnId,
        severity: 'error',
        message: 'Failed to authenticate',
      });
    append('chat', { method: 'turn.started', turnId: 'one', prompt: 'Go' });
    expect(store.latestErrorCutOffWork('chat')).toBe(false);
    append('chat', {
      method: 'tool.started',
      turnId: 'one',
      itemId: 'call',
      toolCallId: 'call',
      toolName: 'Bash',
    });
    refuse('one');
    expect(store.latestErrorCutOffWork('chat')).toBe(true);
    append('chat', { method: 'turn.started', turnId: 'two', prompt: 'Again' });
    refuse('two');
    expect(store.latestErrorCutOffWork('chat')).toBe(false);
  } finally {
    store.close();
  }
});
