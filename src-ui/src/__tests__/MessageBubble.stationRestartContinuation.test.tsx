/**
 * @vitest-environment jsdom
 *
 * The prompt Continue sends after an interruption is Station's fixed text,
 * whoever pressed it: Station itself after a restart cut unattended work off
 * (#4512), or the person. The transcript never draws it as a message the
 * person typed. It is one marker line, "Continued after restart", with the
 * prompt folded behind a line that says who asked. The rows come through the
 * real projection and the transcript's own mapping, from the event shape the
 * server writes.
 */

import { APPEARANCE_HOOKS } from '@kontourai/station-contracts/custom-appearance';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import {
  projectRuntimeEventsToMessages,
  SIGNED_IN_AGAIN_CONTINUE_PROMPT,
  TURN_ENGINE_ENDED_CONTINUE_PROMPT,
  TURN_INTERRUPTED_CONTINUE_PROMPT,
} from '@kontourai/station-shared/runtime-event-projection';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ChatMessage } from '../types';

vi.mock('react-markdown', () => ({
  default: ({ children }: { children?: string }) => <div>{children}</div>,
}));
vi.mock('remark-gfm', () => ({ default: () => null }));
vi.mock('../components/chat/message-bubble/MessageRating', () => ({
  MessageRating: () => null,
}));
vi.mock('../components/icons/UserIcon', () => ({
  UserIcon: () => <span>Person</span>,
}));
vi.mock('../components/icons/AgentIcon', () => ({
  AgentIcon: () => <span>Agent</span>,
}));
vi.mock('../components/chat/ConnectedAnswerBasisAffordance', () => ({
  ConnectedAnswerBasisAffordance: () => null,
}));

const { MessageBubble } = await import('../components/chat/MessageBubble');
const { activeChatsStore } = await import('../contexts/active-chats-store');
const { conversationMessageToChatMessage } = await import(
  '../hooks/orchestration/conversationTranscriptParts'
);

const CHAT = 'thread-1';
const KEY = 'continue-interrupted:turn-boundary:3f1c';
const userMessageHook = APPEARANCE_HOOKS.find(
  (hook) => hook.id === 'user-message',
)!.selector;

function startEvent(
  origin: 'internal' | 'operator',
  input: { prompt?: string; clientTurnId?: string } = {},
) {
  return {
    provider: 'codex',
    threadId: CHAT,
    createdAt: '2026-11-04T00:00:00.000Z',
    eventId: 'e1',
    method: 'turn.started',
    turnId: 'turn-1',
    prompt: input.prompt ?? TURN_INTERRUPTED_CONTINUE_PROMPT,
    ...('clientTurnId' in input
      ? { clientTurnId: input.clientTurnId }
      : { clientTurnId: KEY }),
    clientOrigin: {
      version: 1,
      actor: { kind: origin },
      reported: { surface: 'unknown' },
    },
  } as unknown as CanonicalRuntimeEvent;
}

/** The stored turn as the transcript lists it: projection, then mapping. */
function userRow(event: CanonicalRuntimeEvent): ChatMessage {
  return conversationMessageToChatMessage(
    projectRuntimeEventsToMessages([event]).find(
      (message) => message.role === 'user',
    )!,
  );
}

function renderRow(msg: ChatMessage) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MessageBubble
        msg={msg}
        idx={0}
        activeSession={{ id: CHAT, agentSlug: 'agent', messageCount: 2 }}
        agents={[]}
        chatFontSize={14}
        showReasoning={false}
        onCopy={() => {}}
        anchorKey="row-1"
      />
    </QueryClientProvider>,
  );
}

/** The marker's disclosure control, by the line that says who asked. */
function promptToggle(summary: string): HTMLElement {
  return screen.getByRole('button', { name: summary });
}

afterEach(() => {
  cleanup();
  activeChatsStore.removeChat(CHAT);
});

describe('the prompt Continue sends, in the transcript', () => {
  test.each([
    [
      'internal',
      'Station continued this work and asked the agent to check it first',
    ],
    ['operator', 'Station asked the agent to check its work first'],
  ] as const)(
    'sent by %s: a marker, never a message the person typed',
    (origin, summary) => {
      const view = renderRow(userRow(startEvent(origin)));
      expect(screen.getByText('Continued after restart')).toBeTruthy();
      // No speaker row: no bubble, no avatar, nothing a theme styles as the
      // person's message.
      expect(view.container.querySelector('.message')).toBeNull();
      expect(view.container.querySelector('.message-row')).toBeNull();
      expect(view.container.querySelector(userMessageHook)).toBeNull();
      expect(screen.queryByText('Person')).toBeNull();
      // What the agent was sent is unchanged, folded behind who asked.
      const toggle = promptToggle(summary);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByText(TURN_INTERRUPTED_CONTINUE_PROMPT)).toBeNull();
      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(
        within(
          toggle.closest('.transcript-change--continued') as HTMLElement,
        ).getByText(TURN_INTERRUPTED_CONTINUE_PROMPT),
      ).toBeTruthy();
    },
  );

  test('an engine that ended under a running Station is not called a restart', () => {
    renderRow(
      userRow(
        startEvent('operator', { prompt: TURN_ENGINE_ENDED_CONTINUE_PROMPT }),
      ),
    );
    expect(screen.getByText('Continued after the agent stopped')).toBeTruthy();
    expect(screen.queryByText('Continued after restart')).toBeNull();
  });

  test('the prompt after signing in again is a marker as well', () => {
    const view = renderRow(
      userRow(
        startEvent('operator', {
          prompt: SIGNED_IN_AGAIN_CONTINUE_PROMPT,
          clientTurnId: 'continue-signed-in:t1',
        }),
      ),
    );
    expect(screen.getByText('Continued after signing in')).toBeTruthy();
    expect(view.container.querySelector('.message')).toBeNull();
  });

  test('a message the person typed is still their bubble, and the hook is the bubble', () => {
    const view = renderRow(
      userRow(
        startEvent('operator', {
          prompt: 'Carry on with the review',
          clientTurnId: 'send-key-1',
        }),
      ),
    );
    const bubble = view.container.querySelector('.message.user')!;
    expect(
      within(bubble as HTMLElement).getByText('Carry on with the review'),
    ).toBeTruthy();
    expect(screen.getByText('Person')).toBeTruthy();
    expect(view.container.querySelector('.transcript-change')).toBeNull();
    // The row lays the bubble out; only the bubble is the themable surface.
    expect([...view.container.querySelectorAll(userMessageHook)]).toEqual([
      bubble,
    ]);
  });

  test('this device’s own Continue is a marker before its turn is recorded', () => {
    const view = renderRow({
      role: 'user',
      content: TURN_INTERRUPTED_CONTINUE_PROMPT,
      clientId: KEY,
    });
    expect(screen.getByText('Continued after restart')).toBeTruthy();
    expect(view.container.querySelector('.message')).toBeNull();
  });

  test('a Continue that needs the person keeps its bubble and its delivery line', () => {
    activeChatsStore.initChat(CHAT, {
      agentSlug: 'agent',
      agentName: 'Agent',
      title: 'Continue',
    });
    const message: ChatMessage = {
      id: KEY,
      clientId: KEY,
      role: 'user',
      content: TURN_INTERRUPTED_CONTINUE_PROMPT,
      timestamp: 1,
    };
    activeChatsStore.updateChat(CHAT, {
      messages: [message],
      outboundQueuedTurns: [
        {
          clientTurnId: KEY,
          content: TURN_INTERRUPTED_CONTINUE_PROMPT,
          createdAt: 1,
          status: 'invoking',
          awaitingLookup: true,
        },
      ],
    });
    const view = renderRow(message);
    expect(view.container.querySelector('.transcript-change')).toBeNull();
    expect(
      view.container
        .querySelector('.message.user .message-delivery')
        ?.getAttribute('data-delivery-state'),
    ).toBe('awaiting-confirmation');
  });

  test('the live path marks the row from the same event', async () => {
    const { handleTurnStartedEvent } = await import(
      '../hooks/orchestration/turnHandlers'
    );
    const updateChat = vi.fn();
    handleTurnStartedEvent(startEvent('internal') as never, {
      getChatForExecutionSession: () => ({ messages: [] }) as never,
      updateChat,
    });
    const messages = updateChat.mock.calls[0]?.[1]?.messages as ChatMessage[];
    expect(messages.at(-1)).toMatchObject({
      role: 'user',
      stationRestartContinuation: true,
      turnInterruptedContinuation: true,
    });
  });
});
