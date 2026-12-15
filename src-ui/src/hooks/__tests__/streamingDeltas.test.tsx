/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ChatContentPart } from '../../contexts/active-chats-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { finalizeAssistantTurn } from '../orchestration/assistantTurn';
import {
  handleReasoningDeltaEvent,
  handleTextDeltaEvent,
  handleToolStartedEvent,
} from '../orchestration/streamHandlers';
import { useStreamingContent } from '../useStreamingContent';

const threadId = 'streaming-deltas';
const event = {
  threadId,
  turnId: 'turn',
  provider: 'station-agent',
  createdAt: '2026-12-01T00:00:00.000Z',
} as const;

function text(delta: string) {
  handleTextDeltaEvent({
    ...event,
    method: 'content.text-delta',
    itemId: 'reply',
    delta,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  activeChatsStore.initChat(threadId);
});

afterEach(() => {
  cleanup();
  activeChatsStore.removeChat(threadId);
  vi.useRealTimers();
});

test('growing the live tail leaves completed parts untouched between flushes', () => {
  let typeReads = 0;
  const prefix: ChatContentPart[] = [];
  for (let index = 0; index < 1000; index++) {
    prefix.push(
      {
        get type() {
          typeReads++;
          return 'text';
        },
        content: 'a',
      },
      {
        get type() {
          typeReads++;
          return 'tool-invocation';
        },
        toolCallId: String(index),
      },
    );
  }
  activeChatsStore.updateChat(threadId, {
    streamingMessage: {
      role: 'assistant',
      content: 'a'.repeat(1000),
      contentParts: prefix,
    },
  });
  text('start');
  const hook = renderHook(() => useStreamingContent(threadId));
  const first = activeChatsStore.getSnapshot()[threadId]!.streamingMessage!;
  const completed = hook.result.current.contentParts;
  expect(completed).toHaveLength(2000);
  let prefixReads = 0;
  for (const [index, part] of completed.entries()) {
    Object.defineProperty(completed, index, {
      get() {
        prefixReads++;
        return part;
      },
    });
  }
  typeReads = 0;
  act(() => {
    for (let index = 0; index < 100; index++) text('.');
  });
  expect(hook.result.current.streamingText).toBe('start');
  act(() => vi.advanceTimersByTime(50));
  const expected = `start${'.'.repeat(100)}`;
  expect(hook.result.current.streamingText).toBe(expected);
  expect(hook.result.current.contentParts).toBe(completed);
  expect({ typeReads, prefixReads }).toEqual({ typeReads: 0, prefixReads: 0 });
  const current = activeChatsStore.getSnapshot()[threadId]!.streamingMessage!;
  const snapshot = current.contentParts!;
  expect(snapshot.at(-1)?.content).toBe(expected);
  expect(current.contentParts).toBe(snapshot);
  expect(first.contentParts?.at(-1)?.content).toBe('start');
});

test('resumed text stays before reasoning and a tool separates the next live tail through settlement', () => {
  const hook = renderHook(() => useStreamingContent(threadId));
  act(() => {
    text('Before');
    handleReasoningDeltaEvent({
      ...event,
      method: 'content.reasoning-delta',
      itemId: 'thought',
      delta: 'Checking',
    });
    text(' tool');
    handleToolStartedEvent({
      ...event,
      method: 'tool.started',
      itemId: 'tool',
      toolName: 'read_file',
      toolCallId: 'call',
      arguments: {},
    });
    text('After');
    text(' tool');
  });
  expect(hook.result.current.contentParts).toMatchObject([
    { type: 'text', content: 'Before tool' },
    { type: 'reasoning', content: 'Checking' },
    { type: 'tool-invocation', toolCallId: 'call', state: 'running' },
  ]);
  act(() => vi.advanceTimersByTime(50));
  expect(hook.result.current.streamingText).toBe('After tool');
  act(() => {
    text('!');
    finalizeAssistantTurn(threadId, 'Before toolAfter tool!!');
    vi.advanceTimersByTime(100);
  });
  expect(hook.result.current.hasContent).toBe(false);
  expect(
    activeChatsStore.getSnapshot()[threadId]!.messages?.at(-1)?.contentParts,
  ).toMatchObject([
    { type: 'text', content: 'Before tool' },
    { type: 'reasoning', content: 'Checking' },
    { type: 'tool-invocation', toolCallId: 'call', state: 'call' },
    { type: 'text', content: 'After tool!!' },
  ]);
});
