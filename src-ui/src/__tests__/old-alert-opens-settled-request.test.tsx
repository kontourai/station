/** @vitest-environment jsdom */

/**
 * An alert can stay on a phone long after its request was settled elsewhere.
 * From the tap on, with the plugin's answer and the stored events as they come:
 * the chat it leads to says what became of the request, and has nothing left to
 * press.
 */
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { InputRequestRecordRow } from '../components/chat/InputRequestRecordRow';
import {
  type ToolCallData,
  ToolCallDisplay,
} from '../components/chat/ToolCallDisplay';
import {
  type AgentActivitySessionTarget,
  openAgentActivityLaunchRoute,
} from '../platform/native/agentActivity';

afterEach(cleanup);

const CHAT = 'thread-bread';
const event = (
  value: Partial<CanonicalRuntimeEvent> & { method: string },
  index: number,
) =>
  ({
    eventId: `e${index}`,
    provider: 'claude',
    threadId: CHAT,
    createdAt: '2026-12-28T10:00:00.000Z',
    ...value,
  }) as unknown as CanonicalRuntimeEvent;

/** The tap on an alert, through the phone's own route. */
async function tapped(): Promise<AgentActivitySessionTarget> {
  let opened: AgentActivitySessionTarget | undefined;
  await openAgentActivityLaunchRoute(
    {
      takeAgentActivityLaunchRoute: async () => ({
        status: 'ok',
        value: {
          route: {
            stationId: '11111111-1111-4111-8111-111111111111',
            sessionId: CHAT,
            notificationId: 'n-old',
          },
        },
      }),
    },
    (target) => {
      opened = target;
    },
  );
  return opened!;
}

/** What that chat holds, folded from its stored events as a reload does. */
function openedChat(target: AgentActivitySessionTarget, status?: string) {
  const command = [
    event({ method: 'turn.started', turnId: 't', prompt: 'Clean up' }, 0),
    event(
      {
        method: 'tool.started',
        turnId: 't',
        toolCallId: 'c',
        toolName: 'Bash',
        arguments: { command: 'rm -rf build' },
      },
      1,
    ),
    event(
      {
        method: 'request.opened',
        requestId: 'r',
        requestType: 'approval',
        allowedDecisions: approvalDecisions(),
        payload: { toolName: 'Bash', toolCallId: 'c' },
      },
      2,
    ),
    ...(status
      ? [
          event(
            { method: 'request.resolved', requestId: 'r', status } as never,
            3,
          ),
        ]
      : []),
  ];
  const parts = projectRuntimeEventsToMessages(
    command.filter(({ threadId }) => threadId === target.params.chat),
  ).flatMap((message) => message.parts);
  render(
    <QueryClientProvider client={new QueryClient()}>
      {parts.map((part, index) =>
        part.inputRequestRecord ? (
          <InputRequestRecordRow key={index} record={part.inputRequestRecord} />
        ) : part.type === 'tool-invocation' ? (
          <ToolCallDisplay
            key={index}
            toolCall={part as ToolCallData}
            onApprove={vi.fn()}
          />
        ) : null,
      )}
    </QueryClientProvider>,
  );
}

test.each([
  ['approved', 'Allowed'],
  ['denied', 'User denied'],
  ['expired', 'Expired'],
])(
  'an old alert of a request that was %s opens a chat that says "%s"',
  async (status, word) => {
    const target = await tapped();
    expect(target.params).toMatchObject({
      chat: CHAT,
      openedNotification: 'n-old',
    });
    openedChat(target, status);
    expect(screen.getByText(word)).toBeTruthy();
    expect(screen.queryByText('Canceled')).toBeNull();
    // The tool details can still be expanded. Its name includes the outcome.
    expect(screen.queryByRole('img', { name: 'Needs approval' })).toBeNull();
    expect(
      screen.queryByRole('status', { name: 'Loading approval controls' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: /^(allow|deny)\b/i }),
    ).toBeNull();
  },
);

test('the same chat with the request still open does offer the answer', async () => {
  // The control: without it, "nothing left to press" could pass on nothing.
  openedChat(await tapped());
  expect(
    await screen.findByRole('button', { name: 'Allow once' }),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Deny' })).toBeTruthy();
});
