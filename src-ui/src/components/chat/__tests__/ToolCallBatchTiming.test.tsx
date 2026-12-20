/** @vitest-environment jsdom */
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { conversationPartToContentParts } from '../../../hooks/orchestration/conversationTranscriptParts';
import type { ChatMessage } from '../../../types';
import { ToolCallBatchTiming } from '../ToolCallBatchTiming';
import { classifyToolCallRun } from '../tool-call-groups';

afterEach(cleanup);

type ContentPart = NonNullable<ChatMessage['contentParts']>[number];

let n = 0;
const at = (seconds: number) =>
  new Date(Date.UTC(2026, 5, 27, 10, 42, seconds)).toISOString();
const ev = (
  seconds: number,
  e: Record<string, unknown> & { method: string },
): CanonicalRuntimeEvent =>
  ({
    eventId: `e${n++}`,
    provider: 'claude',
    threadId: 't1',
    createdAt: at(seconds),
    ...e,
  }) as unknown as CanonicalRuntimeEvent;

function timingText(parts: ContentPart[]) {
  const calls = parts
    .map((part, index) => ({ part, index }))
    .filter(({ part }) => part.type === 'tool-invocation');
  const group = classifyToolCallRun({
    type: 'tool-call-run',
    key: 'run',
    calls,
    interludes: [],
  } as never);
  expect(group.inProgress).toBe(false);
  const { container } = render(<ToolCallBatchTiming group={group} />);
  return container.textContent ?? '';
}

// #6170: "Ran 2 commands · 10:42 · 14s", not a start time alone.
test('a settled group whose second call was denied shows its duration', () => {
  const messages = projectRuntimeEventsToMessages([
    ev(0, { method: 'turn.started', turnId: 't-1', prompt: 'Run both' }),
    ev(0, {
      method: 'tool.started',
      turnId: 't-1',
      toolCallId: 'c1',
      toolName: 'Bash',
      arguments: { command: 'ls' },
    }),
    ev(3, {
      method: 'tool.completed',
      turnId: 't-1',
      toolCallId: 'c1',
      status: 'success',
      output: 'ok',
    }),
    ev(4, {
      method: 'tool.started',
      turnId: 't-1',
      toolCallId: 'c2',
      toolName: 'Bash',
      arguments: { command: 'rm -rf build' },
    }),
    ev(4, {
      method: 'request.opened',
      turnId: 't-1',
      requestId: 'req-c2',
      requestType: 'approval',
      payload: { toolName: 'Bash', toolCallId: 'c2' },
    }),
    ev(14, {
      method: 'request.resolved',
      requestId: 'req-c2',
      status: 'denied',
    }),
    ev(15, { method: 'turn.completed', turnId: 't-1', outputText: 'Stopped.' }),
  ]);
  const parts = messages
    .flatMap((message) => message.parts)
    .flatMap(conversationPartToContentParts);
  const denied = parts.find((part) => part.toolCallId === 'c2');
  expect(denied?.approvalStatus).toBe('user-denied');

  expect(timingText(parts)).toMatch(/Duration 14s$/);
});

test('a denial the live shell recorded without a time does not hide the duration', () => {
  const parts = [
    {
      type: 'tool-invocation',
      toolCallId: 'c1',
      toolName: 'Bash',
      args: { command: 'ls' },
      state: 'completed',
      startedAt: at(0),
      completedAt: at(3),
    },
    {
      type: 'tool-invocation',
      toolCallId: 'c2',
      toolName: 'Bash',
      args: { command: 'rm -rf build' },
      state: 'running',
      needsApproval: false,
      cancelled: true,
      approvalStatus: 'user-denied',
      startedAt: at(4),
    },
  ] as ContentPart[];

  expect(timingText(parts)).toMatch(/Duration 3s$/);
});

test('a call with no recorded end that was not denied still withholds the duration', () => {
  const parts = [
    {
      type: 'tool-invocation',
      toolCallId: 'c1',
      toolName: 'Bash',
      args: { command: 'ls' },
      state: 'completed',
      startedAt: at(0),
      completedAt: at(3),
    },
    {
      type: 'tool-invocation',
      toolCallId: 'c2',
      toolName: 'Bash',
      args: { command: 'make' },
      state: 'unresolved',
      startedAt: at(4),
    },
  ] as ContentPart[];

  expect(timingText(parts)).not.toMatch(/Duration/);
});
