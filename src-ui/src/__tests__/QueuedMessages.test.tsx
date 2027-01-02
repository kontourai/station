/**
 * @vitest-environment jsdom
 */

import type {
  ChatAttachmentKind,
  QueuedChatAttachmentDescriptor,
} from '@kontourai/station-contracts/chat-attachment';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const moveUpMock = vi.fn();
const moveDownMock = vi.fn();
const removeMock = vi.fn();
const startEditMock = vi.fn();

vi.mock('../hooks/useQueuedMessages', () => ({
  useQueuedMessages: () => ({
    editingIndex: null,
    editValue: '',
    setEditValue: vi.fn(),
    startEdit: startEditMock,
    cancelEdit: vi.fn(),
    saveEdit: vi.fn(),
    remove: removeMock,
    moveUp: moveUpMock,
    moveDown: moveDownMock,
  }),
}));

import { QueuedMessages } from '../components/chat/QueuedMessages';
import { QueueMessageActions } from '../components/chat/QueueMessageActions';

function renderQueue(ui: Parameters<typeof render>[0]) {
  const result = render(ui);
  const toggle = screen.queryByRole('button', { name: /pending messages?/ });
  if (toggle) fireEvent.click(toggle);
  return result;
}

it('retains legacy input for destination review without exposing send or steer', () => {
  const review = vi.fn();
  renderQueue(
    <QueuedMessages
      sessionId="s"
      messages={['saved text']}
      metadata={[{ id: 'legacy', mode: 'queue', originUnverified: true }]}
      onReviewOrigin={review}
      canSteer
      onSteer={async () => true}
      onSendMessageNow={async () => {}}
    />,
  );
  expect(screen.getByText('Review destination')).toBeTruthy();
  expect(screen.queryByText('1', { exact: true })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Send as steer' })).toBeNull();
  expect(
    screen.queryByRole('button', { name: /Send pending message/ }),
  ).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Review and resend' }));
  expect(review).toHaveBeenCalledExactlyOnceWith('legacy');
});

it.each([undefined, 'indeterminate'] as const)(
  'missing steering support hides Send-as-steer and Retry-steering (%s), while sending the follow-up now works',
  (delivery) => {
    const onRetry = vi.fn();
    const onSteer = vi.fn(async () => true);
    renderQueue(
      <QueuedMessages
        sessionId="missing-profile"
        messages={['retained input']}
        metadata={[{ id: 'retained', mode: 'steer', delivery }]}
        canSteer={false}
        steeringUnavailableReason="Station couldn’t confirm steering support. Queue your message for the next turn."
        onSteer={onSteer}
        failure={{ message: 'Follow-up was refused for now.', at: 1 }}
        onRetry={onRetry}
      />,
    );
    expect(
      screen.getByText(
        'Station couldn’t confirm steering support. Queue your message for the next turn.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send as steer' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry steering' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onSteer).not.toHaveBeenCalled();
  },
);

describe('pending message disclosure', () => {
  it('starts compact, announces required review, and reveals actions only after expansion', () => {
    render(
      <QueuedMessages
        sessionId="s1"
        messages={['Held input']}
        metadata={[{ id: 'held-id', mode: 'steer', delivery: 'indeterminate' }]}
        canSteer
        onSteer={async () => false}
      />,
    );
    const toggle = screen.getByRole('button', {
      name: '1 pending message, needs review',
    });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Retry steering' })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(
      screen.getByRole('button', { name: 'Retry steering' }),
    ).not.toBeNull();
    fireEvent.click(toggle);
    expect(screen.queryByRole('button', { name: 'Retry steering' })).toBeNull();
  });
});

describe('one queue surface: the outbox joins the pending list', () => {
  it('one panel counts and lists both, and says when one needs the person', () => {
    const { container, rerender } = render(
      <QueuedMessages
        sessionId="s1"
        messages={['new follow-up']}
        metadata={[{ id: 'local-1', mode: 'queue' }]}
        outbox={{
          count: 3,
          needsReview: true,
          notSent: 0,
          node: <div className="queued-message">held in a closed window</div>,
        }}
      />,
    );
    // One frame and one count, not a second list with its own.
    expect(container.querySelectorAll('.queued-messages')).toHaveLength(1);
    const toggle = screen.getByRole('button', {
      name: '4 pending messages, needs review',
    });
    // Compact until opened, like the rest of the queue.
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    const list = container.querySelector('.queued-messages__list')!;
    expect(list.textContent).toContain('held in a closed window');
    expect(list.textContent).toContain('new follow-up');
    // The outbox leads: none of it is in this queue's send order.
    expect(list.textContent?.indexOf('held in a closed window')).toBeLessThan(
      list.textContent?.indexOf('new follow-up') ?? -1,
    );

    // Nothing that needs the person: no review flag.
    rerender(
      <QueuedMessages
        sessionId="s1"
        messages={['new follow-up']}
        metadata={[{ id: 'local-1', mode: 'queue' }]}
        outbox={{
          count: 1,
          needsReview: false,
          notSent: 0,
          node: <div className="queued-message">offline send</div>,
        }}
      />,
    );
    expect(
      screen.getByRole('button', { name: '2 pending messages' }),
    ).toBeTruthy();
  });

  it('shows the outbox alone, with nothing else queued', () => {
    render(
      <QueuedMessages
        sessionId="s1"
        messages={[]}
        outbox={{
          count: 1,
          needsReview: false,
          notSent: 0,
          node: <div className="queued-message">offline send</div>,
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '1 pending message' }));
    expect(screen.getByText('offline send')).toBeTruthy();
  });
});

describe('one send order and one count across the list', () => {
  const heldEntry = (
    clientTurnId: string,
    state: 'queued' | 'unconfirmed',
    position?: number,
  ) =>
    ({
      conversationId: 'c1',
      clientTurnId,
      message: `station ${clientTurnId}`,
      state,
      position,
      createdAt: '2026-10-21T00:00:00.000Z',
    }) as never;
  const held = (entries: never[]) => ({
    entries,
    unavailable: false,
    removing: false,
    removalError: false,
    onRemove: vi.fn(),
    onRetry: vi.fn(),
  });

  it('shows the line about messages waiting for the owner while the list is closed', () => {
    render(
      <QueuedMessages
        sessionId="s1"
        messages={[]}
        held={{
          ...held([heldEntry('waits', 'queued', 1)]),
          note: <p>A message waits for your answer: who sent it?</p>,
        }}
      />,
    );
    expect(
      screen
        .getByRole('button', { name: /pending message/ })
        .getAttribute('aria-expanded'),
    ).toBe('false');
    expect(
      screen.getByText('A message waits for your answer: who sent it?'),
    ).toBeTruthy();
  });

  it('shows that line in place in the chat, where the queue sits behind its button', () => {
    // As the chat renders it: next-first, with the queue's button in the
    // composer's toolbar.
    const toolbar = document.createElement('div');
    document.body.append(toolbar);
    try {
      render(
        <QueuedMessages
          sessionId="s1"
          messages={[]}
          nextFirst
          queueToolbar={toolbar}
          held={{
            ...held([heldEntry('waits', 'queued', 1)]),
            note: <p>A message waits for your answer: who sent it?</p>,
          }}
        />,
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(
        screen.getAllByText('A message waits for your answer: who sent it?'),
      ).toHaveLength(1);
      // Open, it stands in the list once, not twice.
      fireEvent.click(screen.getByRole('button', { name: 'Waiting · 1' }));
      const dialog = screen.getByRole('dialog', { name: 'Waiting messages' });
      expect(
        dialog.contains(
          screen.getByText('A message waits for your answer: who sent it?'),
        ),
      ).toBe(true);
    } finally {
      toolbar.remove();
    }
  });

  it('requires confirmation before dismissing an uncertain send to continue the queue', () => {
    const inbox = held([heldEntry('uncertain', 'unconfirmed')]);
    renderQueue(
      <QueuedMessages sessionId="s1" messages={[]} held={inbox} nextFirst />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Continue queue…' }));
    expect(inbox.onRemove).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Discard and continue' }),
    );
    expect(inbox.onRemove).toHaveBeenCalledExactlyOnceWith('uncertain');
  });

  it('keeps an engine wait on the message, with no retry or failure prompt', () => {
    const entry = {
      conversationId: 'c1',
      clientTurnId: 'cold',
      message: 'Check the delivery date',
      kind: 'follow-up' as const,
      state: 'queued' as const,
      position: 1,
      ownedByCaller: true,
      createdAt: '2026-10-21T00:00:00Z',
      updatedAt: '2026-10-21T00:00:00Z',
    };
    const inbox = { ...held([]), entries: [entry] };
    const { rerender } = renderQueue(
      <QueuedMessages sessionId="s1" messages={[]} held={inbox} />,
    );
    const original = screen.getByText(entry.message).closest('.queued-message');
    expect(original).not.toBeNull();
    const waiting = {
      ...entry,
      reasonCode: 'engine_starting',
      reason: 'Waiting for OpenCode to start',
    };
    rerender(
      <QueuedMessages
        sessionId="s1"
        messages={[]}
        held={{ ...inbox, entries: [waiting] }}
      />,
    );
    const note = screen.getByText(waiting.reason);
    expect(note.closest('.queued-message')).toBe(original);
    expect(note.getAttribute('role')).toBe('status');
    expect(screen.queryByText(/not sent|needs review|retry/i)).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: /Remove held message:/ }),
    );
    expect(inbox.onRemove).toHaveBeenCalledWith('cold');
  });

  it('keeps the pending row mounted when Station takes over delivery', () => {
    const message = 'station follow-up';
    const { rerender } = renderQueue(
      <QueuedMessages
        sessionId="s1"
        messages={[message]}
        metadata={[{ id: 'follow-up', mode: 'queue' }]}
      />,
    );
    const original = screen
      .getByText(message)
      .closest('.queued-message-presence');
    expect(original).not.toBeNull();

    rerender(
      <QueuedMessages
        sessionId="s1"
        messages={[message]}
        metadata={[{ id: 'follow-up', mode: 'queue' }]}
        held={held([heldEntry('follow-up', 'queued', 1)])}
      />,
    );

    expect(screen.getByText(message).closest('.queued-message-presence')).toBe(
      original,
    );
    expect(
      screen.getByRole('button', { name: '1 pending message' }),
    ).toBeTruthy();
  });

  it('numbers rows in the order they send, next to send lowest: Station’s, then this window’s; the outbox has none', () => {
    const { container } = renderQueue(
      <QueuedMessages
        sessionId="s1"
        messages={['local next', 'local later']}
        metadata={[
          { id: 'l1', mode: 'queue' },
          { id: 'l2', mode: 'queue' },
        ]}
        held={held([
          heldEntry('h2', 'queued', 2),
          heldEntry('h1', 'queued', 1),
          heldEntry('h3', 'unconfirmed'),
        ])}
        outbox={{
          count: 1,
          needsReview: false,
          notSent: 0,
          node: (
            <div className="queued-message">
              <span className="queued-message__order" />
              <span className="queued-message__body">outbox</span>
            </div>
          ),
        }}
      />,
    );
    const rows = [...container.querySelectorAll('.queued-message')].map(
      (row) =>
        `${row.querySelector('.queued-message__order')?.textContent ?? ''}:${
          row.querySelector('.queued-message__body')?.textContent
        }`,
    );
    // Station sends its two first, then this window's two follow-ups; an
    // unconfirmed held row is in no order.
    expect(rows).toEqual([
      ':outbox',
      '4:local later',
      '3:local next',
      ':station h3',
      '2:station h2',
      '1:station h1',
    ]);
    // Every row listed is counted, whatever its state.
    expect(
      screen.getByRole('button', { name: /^6 pending messages/ }),
    ).toBeTruthy();
  });

  it('a send that fails is shown and announced while the list is closed', () => {
    const outbox = (notSent: boolean) => ({
      count: 1,
      needsReview: notSent,
      notSent: notSent ? 1 : 0,
      node: <div className="queued-message">offline send</div>,
    });
    const { container, rerender } = render(
      <QueuedMessages sessionId="s1" messages={[]} outbox={outbox(false)} />,
    );
    const live = container.querySelector('[aria-live="polite"]')!;
    expect(live.textContent).toBe('');
    rerender(
      <QueuedMessages sessionId="s1" messages={[]} outbox={outbox(true)} />,
    );
    const toggle = screen.getByRole('button', {
      name: '1 pending message, not sent',
    });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('Not sent');
    // The announcement is not inside the collapsed rows.
    expect(live.closest('[hidden]')).toBeNull();
    expect(live.textContent).toBe('A pending message was not sent');
  });

  it('a list that first appears already failed still announces it, once', async () => {
    const outbox = {
      count: 1,
      needsReview: true,
      notSent: 1,
      node: <div className="queued-message">offline send</div>,
    };
    // A screen reader announces a change inside a live region already in
    // the page, never the text a region arrives with.
    const changed: Node[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) changed.push(record.target);
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    try {
      const { container, rerender } = render(
        <QueuedMessages sessionId="s1" messages={[]} outbox={outbox} />,
      );
      await Promise.resolve();
      const live = container.querySelector('[aria-live="polite"]')!;
      expect(live.textContent).toBe('A pending message was not sent');
      const changesInside = () =>
        changed.filter((node) => node === live || live.contains(node)).length;
      expect(changesInside()).toBeGreaterThan(0);
      const afterFirst = changesInside();
      rerender(
        <QueuedMessages sessionId="s1" messages={[]} outbox={{ ...outbox }} />,
      );
      await Promise.resolve();
      expect(changesInside()).toBe(afterFirst);
    } finally {
      observer.disconnect();
    }
  });
});

describe('#3157 usage-limit hold', () => {
  it('says why the queue is held, even while collapsed, and only while held', () => {
    const { rerender } = render(
      <QueuedMessages sessionId="s1" messages={['next']} heldByUsageLimit />,
    );
    expect(screen.getByRole('status').textContent).toBe(
      'Held because of the usage limit. Send now to send anyway.',
    );
    rerender(<QueuedMessages sessionId="s1" messages={['next']} />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('pending message actions', () => {
  it('shows persisted mode and coalesces repeated Send now clicks for the selected row', async () => {
    let resolve!: () => void;
    const onSendMessageNow = vi.fn(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    renderQueue(
      <QueuedMessages
        sessionId="s1"
        messages={['first', 'second']}
        metadata={[
          { id: 'first-id', mode: 'queue' },
          { id: 'second-id', mode: 'steer' },
        ]}
        onSendMessageNow={onSendMessageNow}
      />,
    );
    expect(
      screen.getAllByText('Queued. Sends after this reply.')[0],
    ).not.toBeNull();
    expect(screen.getByText('Steer')).not.toBeNull();
    const button = screen.getByRole('button', {
      name: 'Send pending message 2 now',
    });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onSendMessageNow).toHaveBeenCalledExactlyOnceWith('second-id');
    await act(async () => {
      resolve();
    });
  });
});

describe('QueuedMessages — reorder buttons (#613)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders order numbers 1 = next-to-send on a display list reversed from array order', () => {
    renderQueue(
      <QueuedMessages sessionId="s1" messages={['first', 'second', 'third']} />,
    );

    // Displayed newest-queued-first (reverse of send order): 'third' (order
    // 3) renders before 'first' (order 1, next to send).
    const orderNumbers = screen
      .getAllByText(/^[1-3]$/)
      .map((node) => node.textContent);
    expect(orderNumbers).toEqual(['3', '2', '1']);
  });

  it('disables the visual-up button only for the top rendered row (real last index)', () => {
    renderQueue(
      <QueuedMessages sessionId="s1" messages={['first', 'second', 'third']} />,
    );

    const upButtons = screen.getAllByRole('button', {
      name: 'Move message up',
    }) as HTMLButtonElement[];
    // Display order is reversed: 'third' (real last index) renders at the
    // TOP — it cannot move visually up any further.
    expect(upButtons[0].disabled).toBe(true); // 'third' — already at top
    expect(upButtons[1].disabled).toBe(false); // 'second'
    expect(upButtons[2].disabled).toBe(false); // 'first'
  });

  it('disables the visual-down button only for the bottom rendered row (real index 0, next to send)', () => {
    renderQueue(
      <QueuedMessages sessionId="s1" messages={['first', 'second', 'third']} />,
    );

    const downButtons = screen.getAllByRole('button', {
      name: 'Move message down',
    }) as HTMLButtonElement[];
    // 'first' (real index 0, next to send) renders at the BOTTOM — it
    // cannot move visually down any further.
    expect(downButtons[0].disabled).toBe(false); // 'third'
    expect(downButtons[1].disabled).toBe(false); // 'second'
    expect(downButtons[2].disabled).toBe(true); // 'first' — already at bottom
  });

  it('visual direction maps to the correct real-array operation (review #613-1)', () => {
    renderQueue(
      <QueuedMessages sessionId="s1" messages={['first', 'second', 'third']} />,
    );

    // The rendered list is reversed (next-to-send at the bottom), so a
    // VISUAL up-click must move the row to a HIGHER real index (drains
    // later) = the hook's moveDown, and a visual down-click to a LOWER
    // real index (drains sooner) = the hook's moveUp.
    const upButtons = screen.getAllByRole('button', {
      name: 'Move message up',
    });
    // Display position 1 is 'second', real index 1; visual up = moveDown.
    fireEvent.click(upButtons[1]);
    expect(moveDownMock).toHaveBeenCalledWith(1, 3);

    const downButtons = screen.getAllByRole('button', {
      name: 'Move message down',
    });
    // Display position 0 is 'third', real index 2; visual down = moveUp.
    fireEvent.click(downButtons[0]);
    expect(moveUpMock).toHaveBeenCalledWith(2);
  });

  it('marks every queue action as a non-submit button', () => {
    renderQueue(
      <QueuedMessages sessionId="s1" messages={['first', 'second', 'third']} />,
    );

    for (const button of screen.getAllByRole('button')) {
      expect((button as HTMLButtonElement).type).toBe('button');
    }
  });

  it('renders nothing for an empty queue', () => {
    const { container } = renderQueue(
      <QueuedMessages sessionId="s1" messages={[]} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it.each([
    { capable: false, active: false, visible: false },
    { capable: true, active: false, visible: false },
    { capable: false, active: true, visible: false },
    { capable: true, active: true, visible: true },
  ])(
    'gates Send as steer for capability=$capable active=$active',
    ({ capable, active, visible }) => {
      renderQueue(
        <QueuedMessages
          sessionId="s1"
          messages={['redirect']}
          canSteer={capable && active}
          onSteer={vi.fn().mockResolvedValue(true)}
        />,
      );
      expect(
        screen.queryByRole('button', { name: 'Send as steer' }) !== null,
      ).toBe(visible);
    },
  );

  it('dispatches a rapid double activation once while the row is pending', async () => {
    let resolve!: (sent: boolean) => void;
    const onSteer = vi.fn(
      () =>
        new Promise<boolean>((done) => {
          resolve = done;
        }),
    );
    renderQueue(
      <QueuedMessages
        sessionId="s1"
        messages={['redirect']}
        canSteer
        onSteer={onSteer}
      />,
    );
    const button = screen.getByRole('button', { name: 'Send as steer' });
    fireEvent.click(button);
    fireEvent.click(button);

    expect(onSteer).toHaveBeenCalledTimes(1);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await act(async () => resolve(false));
  });

  // a retained follow-up used to sit in the queue with no reason
  // and no way to send it — the automatic drain only fires on a later
  // turn.completed, so a refusal the user has since fixed stranded it.
  it('explains why the queue is held and offers a retry', () => {
    const onRetry = vi.fn();
    renderQueue(
      <QueuedMessages
        sessionId="s1"
        messages={['keep this follow-up']}
        failure={{
          message:
            'This conversation was started without a workspace, so it cannot be continued inside one.',
          code: 'continuation_workspace_unbound',
          at: 1,
        }}
        onRetry={onRetry}
      />,
    );

    expect(screen.getByText(/started without a workspace/i)).toBeTruthy();
    // on this refusal the action is not a plain retry —
    // it continues the conversation without the workspace — so the label says
    // that rather than promising a repeat of a deterministic failure.
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Send the queued message to this conversation as it is',
      }),
    );
    expect(screen.getByText('Continue as is')).toBeTruthy();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('offers a plain retry for a transient refusal', () => {
    const onRetry = vi.fn();
    renderQueue(
      <QueuedMessages
        sessionId="s1"
        messages={['retry me']}
        failure={{
          message: 'Refused for now.',
          code: 'adoption_continuation_in_progress',
          at: 1,
        }}
        onRetry={onRetry}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows no refusal row when the queue is simply waiting its turn', () => {
    renderQueue(<QueuedMessages sessionId="s1" messages={['waiting']} />);
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
  });

  it('leaves receipt retirement to the caller after concurrent queue changes', async () => {
    let resolve!: (sent: boolean) => void;
    const onSteer = vi.fn(
      () =>
        new Promise<boolean>((done) => {
          resolve = done;
        }),
    );
    const onPendingSettled = vi.fn();
    const { rerender } = renderQueue(
      <QueuedMessages
        sessionId="s1"
        messages={['first', 'redirect', 'last']}
        canSteer
        onSteer={onSteer}
        onPendingSettled={onPendingSettled}
      />,
    );
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Send as steer' })[1],
    );
    rerender(
      <QueuedMessages
        sessionId="s1"
        messages={['redirect', 'last']}
        canSteer
        onSteer={onSteer}
        onPendingSettled={onPendingSettled}
      />,
    );
    await act(async () => resolve(true));

    expect(removeMock).not.toHaveBeenCalled();
    expect(onPendingSettled).toHaveBeenCalledTimes(1);
  });
});

it('keeps a third recovery action reachable in More', () => {
  const continueChat = vi.fn();
  const sendAgain = vi.fn();
  render(
    <QueueMessageActions
      signIn={vi.fn()}
      sendAgain={sendAgain}
      continueChat={continueChat}
      draftBusy={false}
    />,
  );
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Send now' })).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: 'Continue in a new chat' }),
  ).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'More message actions' }));
  fireEvent.click(
    screen.getByRole('menuitem', { name: 'Continue in a new chat' }),
  );
  expect(continueChat).toHaveBeenCalledTimes(1);
  expect(sendAgain).not.toHaveBeenCalled();
});

describe('a refused follow-up', () => {
  const entry = {
    conversationId: 'c',
    clientTurnId: 'old',
    kind: 'follow-up' as const,
    state: 'refused' as const,
    ownedByCaller: true,
    canResend: true,
    message: 'Check the map',
    reasonCode: 'engine_disabled',
    reason: 'This engine is off.',
    createdAt: '2026-12-27T01:00:00Z',
    updatedAt: '2026-12-27T01:00:00Z',
  };
  const held = () => ({
    entries: [entry],
    unavailable: false,
    removing: false,
    removalError: false,
    onRetry: vi.fn(),
    onRemove: vi.fn(),
    onSendAgain: vi.fn(async () => {}),
  });
  it('closes only More on Escape and keeps the draft while opening Engines from the queue', async () => {
    const inbox = held();
    const open = vi.fn();
    const toolbar = document.createElement('div');
    document.body.append(toolbar);
    try {
      render(
        <>
          <textarea defaultValue="My separate draft" />
          <QueuedMessages
            sessionId="chat"
            messages={[]}
            nextFirst
            queueToolbar={toolbar}
            engine={{ name: 'OpenCode', open }}
            held={inbox}
            onContinueInNewChat={vi.fn()}
          />
        </>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Not sent · 1' }));
      expect(screen.getByText('OpenCode is off.')).toBeTruthy();
      expect(screen.getByText('Not sent')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
      const more = screen.getByRole('button', { name: 'More message actions' });
      more.focus();
      fireEvent.click(more);
      const engines = await screen.findByRole('menuitem', { name: 'Engines' });
      fireEvent.keyDown(engines, { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();
      expect(
        screen.getByRole('dialog', { name: 'Waiting messages' }),
      ).toBeTruthy();
      expect(document.activeElement).toBe(more);
      expect(open).not.toHaveBeenCalled();
      expect(inbox.onRemove).not.toHaveBeenCalled();
      fireEvent.click(more);
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Engines' }));
      expect(open).toHaveBeenCalledTimes(1);
      expect(screen.getByDisplayValue('My separate draft')).toBeTruthy();
    } finally {
      toolbar.remove();
    }
  });
  it('puts what was not sent first, then why the others wait, then those in their order', () => {
    const inbox = held();
    const waiting = (position: number) => ({
      ...entry,
      clientTurnId: `waiting-${position}`,
      state: 'queued' as const,
      reasonCode: undefined,
      reason: undefined,
      message: `Waiting message ${position}`,
      position,
      ...(position === 1 ? { heldConnection: 'Ollama' } : {}),
    });
    const toolbar = document.createElement('div');
    document.body.append(toolbar);
    const onModelHold = vi.fn();
    try {
      render(
        <QueuedMessages
          sessionId="chat"
          messages={[]}
          nextFirst
          queueToolbar={toolbar}
          engine={{ name: 'OpenCode', available: true }}
          onModelHold={onModelHold}
          held={{
            ...inbox,
            entries: [waiting(1), waiting(2), entry, waiting(3)],
          }}
        />,
      );
      expect(onModelHold).toHaveBeenLastCalledWith({
        notSent: 1,
        waiting: 3,
        connection: 'Ollama',
        canChoose: false,
      });
      fireEvent.click(
        screen.getByRole('button', {
          name: '4 messages · 1 not sent, 3 waiting',
        }),
      );
      const text = screen.getByRole('dialog', {
        name: 'Waiting messages',
      }).textContent!;
      const at = (part: string) => {
        expect(text).toContain(part);
        return text.indexOf(part);
      };
      const order = [
        '1 not sent · 3 waiting',
        entry.message,
        'Send now',
        'Ollama can’t be reached. These 3 go by themselves when it answers again.',
        'Waiting message 1',
        'Waiting message 2',
        'Waiting message 3',
      ].map(at);
      expect(order).toEqual([...order].sort((a, b) => a - b));
    } finally {
      toolbar.remove();
    }
  });
  it('sends only once when a ready engine is pressed twice', async () => {
    const inbox = held();
    renderQueue(
      <QueuedMessages
        sessionId="chat"
        messages={[]}
        nextFirst
        engine={{ name: 'OpenCode', available: true }}
        held={inbox}
      />,
    );
    const send = screen.getByRole('button', { name: 'Send now' });
    await act(async () => {
      fireEvent.click(send);
      fireEvent.click(send);
    });
    expect(inbox.onSendAgain).toHaveBeenCalledExactlyOnceWith(
      'old',
      entry.message,
      entry.message,
    );
    expect(inbox.onRemove).not.toHaveBeenCalled();
  });
  it('offers the blocked message in a new chat and leaves its files on the original entry', () => {
    const inbox = held();
    const open = vi.fn();
    renderQueue(
      <QueuedMessages
        sessionId="chat"
        messages={[]}
        nextFirst
        onContinueInNewChat={open}
        held={{
          ...inbox,
          entries: [
            {
              ...entry,
              reasonCode: 'conversation_start_unconfirmed',
              reason:
                "Station can't tell if this chat is still starting. Your new message wasn't sent.",
              attachments: [
                {
                  kind: 'file',
                  name: 'routes.txt',
                  size: 2,
                  mimeType: 'text/plain',
                },
              ],
            },
          ],
        }}
      />,
    );
    expect(
      screen.getByText(
        'routes.txt stays in this chat. Attach it again in the new one.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue in a new chat' }),
    );
    expect(open).toHaveBeenCalledWith(entry.message);
    expect(inbox.onRemove).not.toHaveBeenCalled();
    expect(inbox.onSendAgain).not.toHaveBeenCalled();
  });
  const photo = {
    kind: 'image',
    name: 'board.png',
    size: 12,
    mimeType: 'image/png',
  } as const;
  const note = {
    kind: 'file',
    name: 'schedule.txt',
    size: 12,
    mimeType: 'text/plain',
  } as const;
  const mixed = [note, photo, { ...photo, name: 'map.png' }];
  it.each<
    [
      QueuedChatAttachmentDescriptor[],
      ChatAttachmentKind[] | undefined,
      string,
      string | undefined,
    ]
  >([
    [[photo], undefined, 'pictures', 'board.png'],
    [[note], undefined, 'files', 'schedule.txt'],
    [mixed, [photo.kind], 'pictures', 'board.png, map.png'],
    [mixed, [note.kind], 'files', 'schedule.txt'],
    [
      mixed,
      [photo.kind, note.kind],
      'files',
      'schedule.txt, board.png, map.png',
    ],
    [mixed, undefined, 'this kind of file', undefined],
  ])(
    'names only the files known to be refused and keeps the original (case %#)',
    (attachments, unsupportedAttachmentKinds, kind, names) => {
      const inbox = held();
      const copyToDraft = vi.fn(() => true);
      renderQueue(
        <QueuedMessages
          sessionId="chat"
          messages={[]}
          nextFirst
          engine={{ name: 'Photos' }}
          composerEdit={{
            target: null,
            start: vi.fn(),
            finish: vi.fn(),
            setSaving: vi.fn(),
            copyToDraft,
          }}
          held={{
            ...inbox,
            entries: [
              {
                ...entry,
                reasonCode: 'attachment_input_unsupported',
                attachments,
                unsupportedAttachmentKinds,
              },
            ],
          }}
        />,
      );
      expect(screen.getByText(`This agent can't take ${kind}.`)).toBeTruthy();
      expect(
        screen.getByText(
          names
            ? `Edit copies the text to your draft, without ${names}.`
            : 'Edit copies only the text to your draft.',
        ),
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
      const edit = screen.getByRole('button', { name: 'Edit' });
      expect(edit.classList.contains('button--primary')).toBe(true);
      fireEvent.click(edit);
      expect(copyToDraft).toHaveBeenCalledExactlyOnceWith(entry.message);
      expect(inbox.onSendAgain).not.toHaveBeenCalled();
      expect(inbox.onRemove).not.toHaveBeenCalled();
    },
  );

  it.each(['attachment_unavailable', 'engine_disabled'])(
    'lets the sender reattach a missing file after %s without replacing a draft or resending',
    (reasonCode) => {
      const inbox = held();
      const copyToDraft = vi.fn(() => true);
      const start = vi.fn();
      const view = (empty: boolean) => (
        <QueuedMessages
          sessionId="chat"
          messages={[]}
          nextFirst
          composerEdit={{
            target: null,
            start,
            finish: vi.fn(),
            setSaving: vi.fn(),
            copyToDraft: empty ? copyToDraft : undefined,
          }}
          engine={{ name: 'OpenCode', open: vi.fn() }}
          held={{
            ...inbox,
            entries: [
              {
                ...entry,
                reasonCode,
                attachments: [
                  {
                    kind: 'file',
                    name: 'map.pdf',
                    size: 4,
                    mimeType: 'application/pdf',
                  },
                ],
              },
            ],
            resendError:
              reasonCode === 'engine_disabled'
                ? {
                    key: 'old',
                    message: 'The file is missing.',
                    missingFile: true,
                  }
                : undefined,
          }}
        />
      );
      const { rerender } = renderQueue(view(false));
      const edit = () =>
        screen.getByRole<HTMLButtonElement>('button', { name: 'Edit' });
      expect(edit().disabled).toBe(false);
      expect(screen.queryByText(/Your message box already/)).toBeNull();
      fireEvent.click(edit());
      expect(
        screen.getByText(
          'Your message box already has text. Send or clear it, then edit this one.',
        ),
      ).toBeTruthy();
      expect(copyToDraft).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
      rerender(view(true));
      expect(screen.queryByText(/Your message box already/)).toBeNull();
      expect(edit().classList.contains('button--primary')).toBe(true);
      expect(screen.getByText(/Attach the files again/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
      fireEvent.click(edit());
      expect(copyToDraft).toHaveBeenCalledExactlyOnceWith(entry.message);
      expect(start).not.toHaveBeenCalled();
      expect(inbox.onRemove).not.toHaveBeenCalled();
      expect(inbox.onSendAgain).not.toHaveBeenCalled();
    },
  );

  it.each([
    'engine_removed',
    'engine_disabled',
    'engine_start_failed',
    'start_retry_limit',
  ])(
    'opens a new draft for %s and keeps the original until Discard is chosen',
    (reasonCode) => {
      const inbox = held();
      const fork = vi.fn();
      renderQueue(
        <QueuedMessages
          sessionId="chat"
          messages={[]}
          nextFirst
          engine={{ name: 'OpenCode', open: vi.fn() }}
          onContinueInNewChat={fork}
          composerEdit={{
            target: null,
            start: vi.fn(),
            finish: vi.fn(),
            setSaving: vi.fn(),
          }}
          held={{ ...inbox, entries: [{ ...entry, reasonCode }] }}
        />,
      );
      const stopped =
        reasonCode === 'engine_start_failed' ||
        reasonCode === 'start_retry_limit';
      const actions = within(
        screen.getByRole('group', { name: 'Message actions' }),
      );
      const buttons = actions.getAllByRole('button');
      expect(buttons).toHaveLength(3);
      expect(Boolean(actions.queryByRole('button', { name: 'Send now' }))).toBe(
        stopped,
      );
      expect(buttons[0]?.classList.contains('button--primary')).toBe(true);
      fireEvent.click(
        screen.getByRole('button', { name: 'Continue in a new chat' }),
      );
      expect(fork).toHaveBeenCalledExactlyOnceWith(entry.message);
      expect(inbox.onSendAgain).not.toHaveBeenCalled();
      expect(inbox.onRemove).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: /pending message/ }));
      fireEvent.click(
        screen.getByRole('button', { name: 'More message actions' }),
      );
      expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeTruthy();
      // A third button would crowd the row, so Discard moves into the menu.
      fireEvent.click(
        screen.getByRole(stopped ? 'menuitem' : 'button', { name: 'Discard' }),
      );
      expect(inbox.onRemove).toHaveBeenCalledExactlyOnceWith('old');
    },
  );

  it('offers Send now once the disabled engine returns', () => {
    const inbox = held();
    const view = (available: boolean) => (
      <QueuedMessages
        sessionId="chat"
        messages={[]}
        nextFirst
        engine={{ name: 'OpenCode', open: vi.fn(), available }}
        onContinueInNewChat={vi.fn()}
        held={inbox}
      />
    );
    const { rerender } = renderQueue(view(false));
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
    rerender(view(true));
    expect(
      screen
        .getByRole('button', { name: 'Send now' })
        .classList.contains('button--primary'),
    ).toBe(true);
    expect(inbox.onSendAgain).not.toHaveBeenCalled();
  });

  it('offers sign-in first and waits for explicit sending after sign-in returns', () => {
    const signIn = vi.fn();
    const inbox = {
      ...held(),
      entries: [{ ...entry, reasonCode: 'engine-sign-in-required' }],
    };
    const view = (signedInAt = 0) => (
      <QueuedMessages
        sessionId="chat"
        messages={[]}
        nextFirst
        engine={{ name: 'OpenCode', signIn, signedInAt }}
        held={inbox}
      />
    );
    const { rerender } = renderQueue(view());
    expect(
      screen.getByText('Sign in to OpenCode, then send this again.'),
    ).toBeTruthy();
    expect(
      screen
        .getByRole('button', { name: 'Sign in' })
        .classList.contains('button--primary'),
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Send now' })
        .disabled,
    ).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(signIn).toHaveBeenCalledTimes(1);
    rerender(view(Date.parse(entry.updatedAt) + 1000));
    fireEvent.click(screen.getByRole('button', { name: /pending message/ }));
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(
      screen
        .getByRole('button', { name: 'Send now' })
        .classList.contains('button--primary'),
    ).toBe(true);
    expect(inbox.onSendAgain).not.toHaveBeenCalled();
  });
  it('leaves the owner instruction and no settings link for a guest, with no resend of another sender’s message', () => {
    renderQueue(
      <QueuedMessages
        sessionId="chat"
        messages={[]}
        nextFirst
        engine={{ name: 'OpenCode' }}
        held={{ ...held(), entries: [{ ...entry, ownedByCaller: false }] }}
      />,
    );
    expect(
      screen.getByText('OpenCode is off. Ask the owner of this Station.'),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /Engines|Send now|Edit/ }),
    ).toBeNull();
  });
});
