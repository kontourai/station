import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { expect, test, vi } from 'vitest';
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
