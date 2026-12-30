/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { repeatedFullAccessRefusals } from '../components/chat/FullAccessNote';
import { precedingForkSource } from '../components/chat/fork-turn-source';
import { MessageBubble } from '../components/chat/MessageBubble';
import type { ChatMessage } from '../types';

vi.mock('../components/chat/message-bubble/MessageRating', () => ({
  MessageRating: () => null,
}));
vi.mock('../components/icons/AgentIcon', () => ({
  AgentIcon: () => <span>Agent</span>,
}));
vi.mock('../components/icons/UserIcon', () => ({
  UserIcon: () => <span>User</span>,
}));

const session = {
  id: 'session-1',
  conversationId: 'conversation-1',
  agentSlug: 'claude',
  agentName: 'Claude',
  messages: [],
  messageCount: 2,
};

describe('MessageBubble user-turn recovery (#2216)', () => {
  test('a failed conversation offers New chat from this message, not Copy-only', async () => {
    const onNewChatFromMessage = vi.fn();
    const userMessage = { role: 'user' as const, content: 'Fix the login' };
    const failedAssistant = {
      role: 'assistant' as const,
      content: 'OAuth session expired',
      turnId: 'turn-failed',
      answerEligible: false,
      agentSlug: 'claude',
    };
    render(
      <MessageBubble
        msg={userMessage}
        idx={0}
        activeSession={{ ...session, messageCount: 2 } as never}
        agents={[]}
        chatFontSize={14}
        showReasoning={false}
        onCopy={() => {}}
        userForkSource={precedingForkSource(
          [userMessage, failedAssistant] as ChatMessage[],
          0,
        )}
        onNewChatFromMessage={onNewChatFromMessage}
      />,
    );

    fireEvent.click(
      await screen.findByRole('button', { name: 'More message actions' }),
    );
    // Copy is the bubble's own icon button, never repeated in this menu.
    expect(screen.queryByRole('menuitem', { name: /Copy/ })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Copy your message' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('menuitem', { name: /Fork from here/ }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('menuitem', { name: 'New chat from this message' }),
    );
    expect(onNewChatFromMessage).toHaveBeenCalledWith('Fix the login');
  });

  test('a user turn after a completed answer offers Fork from here', async () => {
    const onForkFromTurn = vi.fn();
    const userMessage = { role: 'user' as const, content: 'Continue' };
    const completed = {
      role: 'assistant' as const,
      content: 'Done',
      turnId: 'turn-ok',
      answerEligible: true,
      agentSlug: 'claude',
      sessionId: 'session-1',
    };
    const laterUser = { role: 'user' as const, content: 'Retry this' };
    render(
      <MessageBubble
        msg={laterUser}
        idx={2}
        activeSession={{ ...session, messageCount: 3 } as never}
        agents={[]}
        chatFontSize={14}
        showReasoning={false}
        onCopy={() => {}}
        onForkFromTurn={onForkFromTurn}
        userForkSource={precedingForkSource(
          [userMessage, completed, laterUser] as ChatMessage[],
          2,
        )}
        onNewChatFromMessage={vi.fn()}
      />,
    );

    fireEvent.click(
      await screen.findByRole('button', { name: 'More message actions' }),
    );
    expect(
      screen.queryByRole('menuitem', { name: 'New chat from this message' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: /Fork from here/ }));
    expect(onForkFromTurn).toHaveBeenCalledWith({
      turnId: 'turn-ok',
      agentSlug: 'claude',
      sessionId: 'session-1',
      provider: undefined,
      model: undefined,
    });
  });

  test.each([
    ['device', 'full access isn’t allowed from the device that sent it'],
    ['outside', 'it was started from outside'],
    ['choice', 'whoever chose full access here may no longer use it'],
  ] as const)(
    'a turn without the chat’s full access says why, as a note: %s',
    (refusal, because) => {
      const props = {
        idx: 0,
        activeSession: session as never,
        agents: [],
        chatFontSize: 14,
        showReasoning: false,
        onCopy: () => {},
        msg: {
          role: 'user' as const,
          content: 'Tidy up',
          fullAccessRefused: refusal,
        },
      };
      const { rerender } = render(<MessageBubble {...props} />);
      expect(screen.getByRole('note').textContent).toBe(
        `This ran with the normal approvals, because ${because}.`,
      );
      expect(screen.queryByRole('alert')).toBeNull();
      rerender(<MessageBubble {...props} repeatsFullAccessNote />);
      expect(screen.queryByRole('note')).toBeNull();
    },
  );

  test('several in a row say it once; a turn with full access or another reason starts afresh', () => {
    const user = (fullAccessRefused?: 'device' | 'outside', steer?: true) => ({
      role: 'user' as const,
      ...(steer ? { steer } : {}),
      ...(fullAccessRefused ? { fullAccessRefused } : {}),
    });
    const answer = { role: 'assistant' as const };
    const messages = [
      user('device'),
      answer,
      user('device'),
      user(undefined, true),
      user('device'),
      user('outside'),
      user(),
      user('outside'),
    ];
    expect([...repeatedFullAccessRefusals(messages)]).toEqual([2, 4]);
  });

  test('a steer that stopped the running step says so in its bubble', () => {
    const props = {
      idx: 0,
      activeSession: session as never,
      agents: [],
      chatFontSize: 14,
      showReasoning: false,
      onCopy: () => {},
    };
    const { rerender } = render(
      <MessageBubble
        {...props}
        msg={{
          role: 'user',
          content: 'Still going?',
          steerInterruptedRun: true,
        }}
      />,
    );
    expect(
      screen.getByText('Sent by stopping the step that was running'),
    ).toBeTruthy();
    rerender(
      <MessageBubble {...props} msg={{ role: 'user', content: 'Plain' }} />,
    );
    expect(
      screen.queryByText('Sent by stopping the step that was running'),
    ).toBeNull();
  });
});
