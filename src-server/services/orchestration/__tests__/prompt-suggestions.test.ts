import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { expect, test, vi } from 'vitest';
import { DELEGATION_RESULT_CLIENT_ORIGIN } from '../delegation-result-delivery.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { PromptSuggestions } from '../prompt-suggestions.js';

test('only a completed personal turn can spend quota, and disabling drops a pending result', async () => {
  const bus = new EventBus();
  const store = new EventStore(':memory:');
  const received: unknown[] = [];
  bus.subscribe((frame) => {
    if (frame.event === SERVER_EVENTS.ORCHESTRATION_PROMPT_SUGGESTION)
      received.push(frame.data);
  });
  const sample = vi.fn(async () => 'Run the tests.');
  let enabled = false;
  const suggestions = new PromptSuggestions(() => enabled, bus, store, sample);
  const base = {
    provider: 'codex',
    threadId: 'chat',
    createdAt: '2026-12-20T12:00:00Z',
  };
  const finish = (turnId: string, person: boolean, finishReason = 'stop') => {
    store.appendEvent({
      ...base,
      method: 'turn.started',
      eventId: turnId,
      turnId,
      authoredBy: person ? 'person' : undefined,
      prompt: 'Check my work',
    });
    bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
      event: { ...base, method: 'turn.completed', turnId, finishReason },
    });
  };
  try {
    finish('off', true);
    enabled = true;
    finish('child', false);
    finish('stopped', true, 'cancelled');
    expect(sample).not.toHaveBeenCalled();
    finish('inflight', true);
    expect(sample).toHaveBeenCalledOnce();
    enabled = false;
    await Promise.resolve();
    expect(received).toEqual([]);
    enabled = true;
    finish('done', true);
    await vi.waitFor(() =>
      expect(received).toEqual([
        { threadId: 'chat', turnId: 'done', text: 'Run the tests.' },
      ]),
    );
    for (const unsafe of [
      '/clear',
      'First\nsecond',
      'Try @[m:secret]',
      'Print \u202eabc',
    ]) {
      suggestions.publish('chat', 'done', unsafe);
    }
    expect(received).toHaveLength(1);
  } finally {
    suggestions.stop();
    store.close();
  }
});

test('a delegated sender cannot trigger a sample or receive a late suggestion for an earlier turn', () => {
  const bus = new EventBus();
  const store = new EventStore(':memory:');
  const sample = vi.fn(async () => 'Run the tests.');
  const suggestions = new PromptSuggestions(() => true, bus, store, sample);
  const received = vi.fn();
  bus.subscribe((frame) => {
    if (frame.event === SERVER_EVENTS.ORCHESTRATION_PROMPT_SUGGESTION)
      received(frame.data);
  });
  const start = {
    provider: 'codex',
    threadId: 'chat',
    method: 'turn.started',
    createdAt: '2026-12-20T12:00:00Z',
    authoredBy: 'person',
    prompt: 'Check my work',
  } as const;
  try {
    store.appendEvent({ ...start, eventId: 'first', turnId: 'first' });
    store.appendEvent({
      ...start,
      eventId: 'delegated',
      turnId: 'delegated',
      clientOrigin: {
        ...DELEGATION_RESULT_CLIENT_ORIGIN,
        sender: { kind: 'delegation-result', sessionId: 'child' },
      },
    });
    bus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
      event: {
        provider: 'codex',
        threadId: 'chat',
        turnId: 'delegated',
        method: 'turn.completed',
        finishReason: 'stop',
      },
    });
    expect(sample).not.toHaveBeenCalled();
    suggestions.publish('chat', 'first', 'A stale follow-up.');
    suggestions.publish('chat', 'delegated', 'A delegated follow-up.');
    expect(received).not.toHaveBeenCalled();
  } finally {
    suggestions.stop();
    store.close();
  }
});
