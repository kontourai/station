/**
 * @vitest-environment jsdom
 */

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { activeChatsStore } from '../contexts/active-chats-store';
import { projectOutboundQueueEntries } from '../hooks/outboundQueueProjection';
import type { QueuedOutboundTurn } from '../lib/outboundQueue';

const recheckOutboundTurnMock = vi.fn();
const copyToClipboardMock = vi.fn();
vi.mock('../lib/clipboard', () => ({
  copyToClipboard: (...args: unknown[]) => copyToClipboardMock(...args),
}));
vi.mock('../lib/deliveryLookup', () => ({
  recheckOutboundTurn: (...args: unknown[]) => recheckOutboundTurnMock(...args),
}));

const discardOutboundTurnMock = vi.fn();
const editOutboundTurnMock = vi.fn();
const reorderOutboundTurnMock = vi.fn();
const mergeOutboundTurnsMock = vi.fn();
const unmergeOutboundTurnMock = vi.fn();
const sendHeldMock = vi.fn();
const dismissUnconfirmedMock = vi.fn();

vi.mock('../lib/outboundQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/outboundQueue')>()),
  isWorkspaceRefusedTurn: (turn: { status: string; lastError?: string }) =>
    turn.status === 'failed' &&
    turn.lastError?.startsWith('Workspace refusal:') === true,
  outboundDispatch: {
    discard: (...args: unknown[]) => discardOutboundTurnMock(...args),
    edit: (...args: unknown[]) => editOutboundTurnMock(...args),
    reorder: (...args: unknown[]) => reorderOutboundTurnMock(...args),
    merge: (...args: unknown[]) => mergeOutboundTurnsMock(...args),
    unmerge: (...args: unknown[]) => unmergeOutboundTurnMock(...args),
    sendHeld: (...args: unknown[]) => sendHeldMock(...args),
    dismissUnconfirmed: (...args: unknown[]) => dismissUnconfirmedMock(...args),
    retiredKeys: async () => ({ discarded: [], accepted: [] }),
  },
}));

import { OutboundQueuedMessages } from '../components/chat/OutboundQueuedMessages';

/** Opens one message's own menu and picks a row of it. */
const choose = (action: string | RegExp, row = 0) => {
  fireEvent.click(
    screen.getAllByRole('button', { name: 'More message actions' })[row]!,
  );
  fireEvent.click(screen.getByRole('menuitem', { name: action }));
};

describe('OutboundQueuedMessages (station#2522)', () => {
  it.each([true, false])(
    'copying an unconfirmed message reports clipboard success=%s',
    async (copied) => {
      copyToClipboardMock.mockResolvedValueOnce(copied);
      const retry = vi.fn();
      render(
        <OutboundQueuedMessages
          sessionId="chat-copy"
          turns={[
            {
              clientTurnId: 'copy-key',
              content: 'saved text',
              status: 'may-have-started',
            },
          ]}
          onError={vi.fn()}
          onRetry={retry}
        />,
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'More delivery actions' }),
      );
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy message' }));
      await waitFor(() =>
        expect(copyToClipboardMock).toHaveBeenCalledWith('saved text'),
      );
      expect(
        await screen.findByText(
          copied
            ? 'Copied'
            : 'Could not copy this message. Select its text to copy it.',
        ),
      ).toBeTruthy();
      expect(retry).not.toHaveBeenCalled();
      expect(discardOutboundTurnMock).not.toHaveBeenCalled();
      expect(dismissUnconfirmedMock).not.toHaveBeenCalled();
    },
  );

  it.each(['indeterminate', 'error'])(
    'refresh delivery reports %s without resending',
    async (outcome) => {
      if (outcome === 'error')
        recheckOutboundTurnMock.mockRejectedValueOnce(
          new Error('The requested conversation is unavailable.'),
        );
      else recheckOutboundTurnMock.mockResolvedValueOnce(outcome);
      const retry = vi.fn();
      render(
        <OutboundQueuedMessages
          sessionId="chat-1"
          turns={[
            {
              clientTurnId: 'uncertain',
              content: 'continue',
              status: 'may-have-started',
              lastError: 'Automatic delivery checks paused.',
            },
          ]}
          onError={vi.fn()}
          onRetry={retry}
        />,
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'Check if it arrived' }),
      );
      await waitFor(() =>
        expect(
          screen.getByText(
            outcome === 'error'
              ? 'Try again in a moment.'
              : 'Station still can’t confirm it.',
          ),
        ).toBeTruthy(),
      );
      expect(
        screen.queryByText(/The requested conversation is unavailable/),
      ).toBeNull();
      expect(retry).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Copy message' })).toBeNull();
      fireEvent.click(
        screen.getByRole('button', { name: 'More delivery actions' }),
      );
      expect(
        screen.getByRole('menuitem', { name: 'Copy message' }),
      ).toBeTruthy();
    },
  );

  beforeEach(() => {
    vi.clearAllMocks();
    discardOutboundTurnMock.mockResolvedValue(undefined);
    editOutboundTurnMock.mockResolvedValue(undefined);
    reorderOutboundTurnMock.mockResolvedValue(undefined);
    mergeOutboundTurnsMock.mockResolvedValue(undefined);
    unmergeOutboundTurnMock.mockResolvedValue(undefined);
    for (const sessionId of Object.keys(activeChatsStore.getSnapshot())) {
      activeChatsStore.removeChat(sessionId);
    }
  });

  it('a copy held by another or a closed window offers Send now and Discard only, and Send now releases it', async () => {
    sendHeldMock.mockResolvedValue(undefined);
    const { rerender } = render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          {
            clientTurnId: 'held-away',
            content: 'held elsewhere',
            status: 'pending',
            heldElsewhere: true,
          },
          { clientTurnId: 'after', content: 'after it', status: 'pending' },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getAllByRole('button', { name: 'More message actions' }).at(-1)!,
    );
    expect(screen.queryByRole('menuitem', { name: /Merge/ })).toBeNull();
    fireEvent.click(
      screen.getAllByRole('button', { name: 'More message actions' }).at(-1)!,
    );
    // An open window's copy is its ordinary follow-up: one short line; the
    // full explanation is its tooltip.
    const open = screen.getByText(/Queued in another window\./);
    expect(open.getAttribute('title')).toMatch(/sends it when this turn ends/);
    rerender(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          {
            clientTurnId: 'held-away',
            content: 'held elsewhere',
            status: 'pending',
            heldElsewhere: true,
            heldByClosedWindow: true,
          },
          { clientTurnId: 'after', content: 'after it', status: 'pending' },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );
    const note = screen.getByText(/From a closed window\./);
    expect(note.getAttribute('title')).toMatch(/only when you press Send now/);
    // It is only sent or discarded here; the other one can also be edited.
    const [other] = screen.getAllByRole('button', {
      name: 'More message actions',
    });
    expect(
      screen.getAllByRole('button', { name: 'More message actions' }),
    ).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Discard' })).toBeTruthy();
    const offered = (trigger: HTMLElement) => {
      fireEvent.click(trigger);
      const names = screen
        .getAllByRole('menuitem')
        .map((item) => item.textContent);
      fireEvent.click(trigger);
      return names;
    };
    expect(offered(other!)).toEqual(['Edit', 'Move up', 'Discard']);
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
    await waitFor(() => expect(sendHeldMock).toHaveBeenCalledWith('held-away'));
  });

  it('discards a pending offline message immediately', async () => {
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          { clientTurnId: 'turn-1', content: 'withdraw me', status: 'pending' },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );

    // It goes by itself: a sentence, and everything else behind its menu.
    expect(screen.getAllByRole('button')).toHaveLength(1);
    choose('Discard');

    await waitFor(() =>
      expect(discardOutboundTurnMock).toHaveBeenCalledWith('turn-1'),
    );
  });

  it('says so when a discard fails', async () => {
    const onError = vi.fn();
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          { clientTurnId: 'turn-1', content: 'first', status: 'pending' },
          { clientTurnId: 'turn-2', content: 'second', status: 'pending' },
        ]}
        onError={onError}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );
    discardOutboundTurnMock.mockRejectedValueOnce(new Error('store gone'));
    choose('Discard', 1);
    await waitFor(() => expect(onError).toHaveBeenCalled());
  });

  it('edits a pending offline message in place', async () => {
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          { clientTurnId: 'turn-1', content: 'mistkae', status: 'pending' },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );

    choose('Edit');
    const input = screen.getByRole('textbox', { name: 'Edit queued message' });
    fireEvent.change(input, { target: { value: 'corrected message' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() =>
      expect(editOutboundTurnMock).toHaveBeenCalledWith(
        'turn-1',
        'corrected message',
      ),
    );
  });

  it('keeps a rejected queued edit available for correction and retry', async () => {
    const onError = vi.fn();
    editOutboundTurnMock.mockRejectedValueOnce(
      new Error('storage unavailable'),
    );
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          { clientTurnId: 'turn-1', content: 'original', status: 'pending' },
        ]}
        onError={onError}
        onRetry={vi.fn()}
      />,
    );

    choose('Edit');
    const input = screen.getByRole('textbox', { name: 'Edit queued message' });
    fireEvent.change(input, { target: { value: 'my corrected message' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(
      screen.getByRole('textbox', { name: 'Edit queued message' }),
    ).toHaveProperty('value', 'my corrected message');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(
        screen.queryByRole('textbox', { name: 'Edit queued message' }),
      ).toBeNull(),
    );
    expect(editOutboundTurnMock).toHaveBeenCalledTimes(2);
    expect(editOutboundTurnMock).toHaveBeenLastCalledWith(
      'turn-1',
      'my corrected message',
    );
  });

  it('saves once while pending and does not close another queued edit', async () => {
    let finish!: () => void;
    editOutboundTurnMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          { clientTurnId: 'turn-1', content: 'original', status: 'pending' },
          { clientTurnId: 'turn-2', content: 'second', status: 'pending' },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    choose('Edit');
    const input = screen.getByRole('textbox', { name: 'Edit queued message' });
    fireEvent.change(input, { target: { value: 'first correction' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    await waitFor(() => expect(editOutboundTurnMock).toHaveBeenCalledTimes(1));
    expect(input.hasAttribute('readonly')).toBe(true);
    choose('Edit');
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Edit queued message' }),
      {
        target: { value: 'newer correction' },
      },
    );
    await act(async () => finish());
    await waitFor(() =>
      expect(
        screen.getByRole('textbox', { name: 'Edit queued message' }),
      ).toHaveProperty('value', 'newer correction'),
    );
  });

  it('reorders a pending message through the durable queue operation', async () => {
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          { clientTurnId: 'first', content: 'first', status: 'pending' },
          { clientTurnId: 'second', content: 'second', status: 'pending' },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );

    choose('Move up', 1);

    await waitFor(() =>
      expect(reorderOutboundTurnMock).toHaveBeenCalledWith('second', 'up'),
    );
  });

  it('rows carry no order number, and Send on a held copy goes to the caller when it decides', async () => {
    const onSendHeld = vi.fn(async () => {});
    const { container } = render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          {
            clientTurnId: 'held-away',
            content: 'held elsewhere',
            status: 'pending',
            heldElsewhere: true,
            heldByClosedWindow: true,
          },
          { clientTurnId: 'first', content: 'goes first', status: 'pending' },
        ]}
        onSendHeld={onSendHeld}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );
    // When an outbox row lands relative to the list's own follow-ups is not
    // known ahead, so no row claims a place in the order.
    expect(
      [...container.querySelectorAll('.queued-message__order')].map(
        (order) => order.textContent,
      ),
    ).toEqual(['', '']);
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
    await waitFor(() =>
      expect(onSendHeld).toHaveBeenCalledWith(
        expect.objectContaining({ clientTurnId: 'held-away' }),
      ),
    );
    expect(sendHeldMock).not.toHaveBeenCalled();
  });

  it('keeps merging opt-in, previews the text, and offers a pre-send undo', async () => {
    const { rerender } = render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          { clientTurnId: 'first', content: 'first', status: 'pending' },
          { clientTurnId: 'second', content: 'second', status: 'pending' },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );

    expect(mergeOutboundTurnsMock).not.toHaveBeenCalled();
    choose('Merge with the next one…');
    expect(screen.getByText('Merge preview')).not.toBeNull();
    expect(
      screen.getByText(
        (_content, element) =>
          element?.tagName === 'PRE' &&
          element.textContent === 'first\n\nsecond',
      ),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Merge messages' }));
    await waitFor(() =>
      expect(mergeOutboundTurnsMock).toHaveBeenCalledWith('first', 'second'),
    );

    projectOutboundQueueEntries([
      {
        clientTurnId: 'merged',
        sessionId: 'session-1',
        agentSlug: 'assistant',
        content: 'first\n\nsecond',
        createdAt: 1,
        attempts: 1,
        status: 'pending',
        mergedTurns: [
          {
            clientTurnId: 'first',
            sessionId: 'session-1',
            agentSlug: 'assistant',
            content: 'first',
            createdAt: 1,
            attempts: 1,
            status: 'pending',
          },
          {
            clientTurnId: 'second',
            sessionId: 'session-1',
            agentSlug: 'assistant',
            content: 'second',
            createdAt: 2,
            attempts: 1,
            status: 'pending',
          },
        ],
      } satisfies QueuedOutboundTurn,
    ]);
    const projectedTurns =
      activeChatsStore.getSnapshot()['session-1']!.outboundQueuedTurns!;

    rerender(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={projectedTurns}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );
    choose('Undo merge');
    await waitFor(() =>
      expect(unmergeOutboundTurnMock).toHaveBeenCalledWith('merged'),
    );
  });

  it("lists a running window's claimed send as sending, never as uncertain or withdrawable", () => {
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          {
            clientTurnId: 'turn-1',
            content: 'already sending',
            status: 'invoking',
            sendUnderWay: true,
          },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );

    const label = screen.getByRole('img', { name: /^Sending/ });
    // Under way elsewhere: a neutral note, not the caution tone.
    expect(
      label
        .closest('[data-delivery-state]')
        ?.getAttribute('data-delivery-state') === 'sending',
    ).toBe(true);
    expect(
      label
        .closest('[data-delivery-state]')
        ?.getAttribute('data-delivery-state') === 'awaiting-confirmation',
    ).toBe(false);
    expect(screen.queryByText(/may have reached/i)).toBeNull();
    expect(screen.queryByText(/no answer yet/i)).toBeNull();
    // Its answer is coming in that window: nothing to press here.
    expect(screen.queryByRole('button')).toBeNull();
  });

  it("a closed or crashed window's claimed send reads as its bubble does: no answer yet, and nothing to check", () => {
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          {
            clientTurnId: 'turn-1',
            content: 'its window is gone',
            status: 'invoking',
          },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );
    expect(screen.queryByText('Sending')).toBeNull();
    expect(screen.queryByText(/sending/)).toBeNull();
    const label = screen.getAllByText(
      'No answer yet. Resends only if it never arrived.',
    )[0]!;
    expect(
      label
        .closest('[data-delivery-state]')
        ?.getAttribute('data-delivery-state') === 'awaiting-confirmation',
    ).toBe(true);
    // Station looks by itself.
    expect(screen.queryByRole('button', { name: /^Check/ })).toBeNull();
  });

  it('rows only: the pending list above the composer owns the frame and the count', () => {
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          { clientTurnId: 'pending', content: 'later', status: 'pending' },
          { clientTurnId: 'accepted', content: 'sent', status: 'accepted' },
          {
            clientTurnId: 'uncertain',
            content: 'inspect',
            status: 'may-have-started',
          },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );

    // No second list: no frame of its own and no summary line.
    expect(document.querySelector('.queued-messages')).toBeNull();
    expect(document.querySelector('.queued-messages__label--summary')).toBe(
      null,
    );
    expect(screen.queryByText(/waiting to send/)).toBeNull();
    expect(document.querySelectorAll('.queued-message')).toHaveLength(3);
    // The accepted row's note: sentence case, in this list's own words.
    const accepted = screen.getByText('sent').closest('.queued-message');
    expect(accepted?.querySelector('[data-delivery-state]')).toBeNull();
    expect(screen.queryByText(/Accepted; waiting for completion/)).toBeNull();
  });

  it('a failed draft offers Send now on its own row', () => {
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          { clientTurnId: 'pending', content: 'later', status: 'pending' },
          { clientTurnId: 'failed', content: 'fix me', status: 'failed' },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );

    const failed = screen
      .getByText('fix me')
      .closest('.queued-message') as HTMLElement;
    expect(failed.textContent).toContain('Not sent');
    expect(
      within(failed).getByRole('button', { name: 'Send now' }),
    ).toBeTruthy();
  });

  it('does not offer retry or mutation for a foreground turn that may already have started', () => {
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          {
            clientTurnId: 'turn-1',
            content: 'do not replay',
            status: 'may-have-started',
            lastError: 'Foreground start indeterminate: receipt unavailable',
          },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );

    expect(screen.getAllByText('May have reached the agent')[0]).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'More message actions' }),
    ).toBeNull();
  });

  it('#3596: an unconfirmed message can be discarded only after the risk is stated and the user confirms', async () => {
    dismissUnconfirmedMock.mockResolvedValue(undefined);
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          {
            clientTurnId: 'turn-1',
            content: 'may have gone',
            status: 'may-have-started',
          },
          { clientTurnId: 'turn-2', content: 'after it', status: 'pending' },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );
    const menu = screen.getByRole('button', { name: 'More delivery actions' });
    const discard = () => {
      fireEvent.click(menu);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Discard…' }));
    };
    discard();
    const confirm = screen.getByRole('group', {
      name: 'Discard this message?',
    });
    expect(confirm.textContent).toContain(
      'It may already have reached the agent.',
    );
    // The menu's button stays, and focus moves into the question.
    expect(menu.isConnected).toBe(true);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Keep it' }),
    );
    // Keep it closes the question and hands focus back to the menu.
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(
      screen.queryByRole('group', { name: 'Discard this message?' }),
    ).toBeNull();
    expect(document.activeElement).toBe(menu);
    discard();
    expect(dismissUnconfirmedMock).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'I checked, discard it' }),
    );
    await waitFor(() =>
      expect(dismissUnconfirmedMock).toHaveBeenCalledWith('turn-1'),
    );
    expect(discardOutboundTurnMock).not.toHaveBeenCalled();
  });

  it('a send with no answer says so, and keeps the explicit discard in its menu', () => {
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          {
            clientTurnId: 'turn-1',
            content: 'no answer came back',
            status: 'invoking',
            awaitingLookup: true,
          },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );
    // The same words its bubble uses.
    expect(
      screen.getAllByText(
        'No answer yet. Resends only if it never arrived.',
      )[0],
    ).toBeTruthy();
    expect(screen.queryByText(/delivery-uncertain/)).toBeNull();
    // Station looks by itself, so there is nothing else to press.
    const [menu, ...others] = screen.getAllByRole('button');
    expect(others).toEqual([]);
    expect(
      menu?.closest('.message-delivery__actions'),
      'outside the label',
    ).toBeTruthy();
    fireEvent.click(menu!);
    expect(screen.getByRole('menuitem', { name: 'Discard…' })).toBeTruthy();
  });

  it('#3596: a row still invoking offers no discard; its send may be under way', () => {
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          { clientTurnId: 'turn-1', content: 'in flight', status: 'invoking' },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'More delivery actions' }),
    );
    expect(screen.queryByRole('menuitem', { name: 'Discard…' })).toBeNull();
  });

  it('offers workspace recovery without a Retry for a permanent refusal', () => {
    const onStartNewChat = vi.fn();
    const attachment = {
      id: 'attachment-1',
      name: 'context.txt',
      type: 'text/plain',
      size: 7,
      data: 'data:text/plain;base64,Y29udGV4dA==',
    };
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          {
            clientTurnId: 'turn-1',
            content: 'move this message',
            attachments: [attachment],
            status: 'failed',
            lastError: 'Workspace refusal: worktree is gone',
          },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={onStartNewChat}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'New chat',
      }),
    );
    expect(onStartNewChat).toHaveBeenCalledWith(
      'move this message',
      [attachment],
      'turn-1',
    );
  });

  it('adds moved-on context and a prominent Discard when messages are newer than the refused turn', async () => {
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        messages={[{ role: 'assistant', timestamp: 201 }]}
        turns={[
          {
            clientTurnId: 'turn-1',
            content: 'possibly answered',
            createdAt: 200,
            status: 'failed',
            lastError: 'Workspace refusal: worktree is gone',
          },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );

    expect(
      screen.getByText(
        'The conversation moved on — this may have been answered from the original workspace',
      ),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() =>
      expect(discardOutboundTurnMock).toHaveBeenCalledWith('turn-1'),
    );
  });

  it('does not claim the conversation moved on for a newer non-assistant message', () => {
    // A system event or the user's own later message is not an answer.
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        messages={[
          { role: 'user', timestamp: 300 },
          { role: 'system', timestamp: 400 },
        ]}
        turns={[
          {
            clientTurnId: 'turn-1',
            content: 'not answered',
            createdAt: 200,
            status: 'failed',
            lastError: 'Workspace refusal: worktree is gone',
          },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );

    expect(screen.queryByText(/The conversation moved on/)).toBeNull();
  });

  it('does not claim the conversation moved on without a newer message', () => {
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        messages={[{ role: 'assistant', timestamp: 200 }]}
        turns={[
          {
            clientTurnId: 'turn-1',
            content: 'not advanced',
            createdAt: 200,
            status: 'failed',
            lastError: 'Workspace refusal: worktree is gone',
          },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn()}
      />,
    );

    expect(screen.queryByText(/The conversation moved on/)).toBeNull();
  });

  it('surfaces a pre-draft refusal as its own message, not the kept-row copy', async () => {
    const { NewChatUnavailableError } = await import(
      '../components/chat-dock/newChatErrors'
    );
    const onError = vi.fn();
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          {
            clientTurnId: 'turn-1',
            content: 'move this message',
            status: 'failed',
            lastError: 'Workspace refusal: worktree is gone',
          },
        ]}
        onError={onError}
        onRetry={vi.fn()}
        onStartNewChat={vi
          .fn()
          .mockRejectedValue(
            new NewChatUnavailableError(
              'agent "codex" is not available on this device',
            ),
          )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        'Could not start a new chat: agent "codex" is not available on this device',
      ),
    );
  });

  // A caller the server refused a new chat gets no handler, and so no offer.
  it('a refused row offers no New chat when no handler is given', () => {
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          {
            clientTurnId: 'turn-1',
            content: 'move this message',
            status: 'failed',
            lastError: 'Workspace refusal: worktree is gone',
          },
        ]}
        onError={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getAllByText('Not sent')[0]).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
  });

  it('reports a post-draft discard failure with the kept-row copy', async () => {
    const onError = vi.fn();
    render(
      <OutboundQueuedMessages
        sessionId="session-1"
        turns={[
          {
            clientTurnId: 'turn-1',
            content: 'move this message',
            status: 'failed',
            lastError: 'Workspace refusal: worktree is gone',
          },
        ]}
        onError={onError}
        onRetry={vi.fn()}
        onStartNewChat={vi.fn().mockRejectedValue(new Error('storage failed'))}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        'New chat created; old queued turn kept: Try again in a moment.',
      ),
    );
  });
});

function renderProjectedFailure(
  refusalCode: QueuedOutboundTurn['refusalCode'],
  lastError: string,
) {
  const sessionId = 'fixture-chat';
  projectOutboundQueueEntries([
    {
      clientTurnId: 'failed-key',
      sessionId,
      agentSlug: 'assistant',
      content: 'Keep this draft visible',
      createdAt: 1,
      attempts: 1,
      status: 'failed',
      refusalCode,
      lastError,
    },
  ]);
  const retry = vi.fn();
  render(
    <OutboundQueuedMessages
      sessionId={sessionId}
      turns={activeChatsStore.getSnapshot()[sessionId]!.outboundQueuedTurns!}
      onError={vi.fn()}
      onRetry={retry}
    />,
  );
  return retry;
}

it.each([
  'agent_configuration_changed',
  'agent_start_cancelled',
  'provider_model_unavailable',
] as const)('shows the saved %s refusal on its row without retry', (code) => {
  const reason = 'This message was not sent. Start a new message.';
  renderProjectedFailure(code, reason);
  const row = screen
    .getByText('Keep this draft visible')
    .closest('.queued-message')!;
  expect(
    screen
      .getByText(reason)
      .closest('[role="status"]')
      ?.closest('.queued-message'),
  ).toBe(row);
  expect(
    screen
      .getByRole('button', { name: 'Send again' })
      .closest('.queued-message'),
  ).toBe(row);
  expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
});

it('keeps retry available after projecting a failure without a refusal code', async () => {
  const retry = renderProjectedFailure(undefined, 'Connection lost');
  expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
  await waitFor(() => expect(retry).toHaveBeenCalledWith('failed-key'));
});

it('a projected provider refusal offers recovery without retry or edit', async () => {
  renderProjectedFailure(
    'model_provider_ambiguous',
    'Provider choice required',
  );
  expect(
    screen
      .getAllByRole('status')
      .some((status) => status.textContent === 'Not sent'),
  ).toBe(true);
  const guidance = await screen.findByText(
    'Ask the Station owner to turn one off.',
  );
  const note = guidance.closest('.queued-message__delivery-note');
  expect(note).not.toBeNull();
  expect(note?.textContent).toContain('Couldn’t start: more than one provider');
  expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'More message actions' }),
  ).toBeNull();
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
});
