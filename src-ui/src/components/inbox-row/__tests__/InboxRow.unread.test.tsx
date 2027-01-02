// @vitest-environment jsdom

/**
 * #3075 review: the conversation on screen in a focused window is being read
 * there. Without that, the open chat's row flashed as unread on each new turn.
 */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { conversationOnScreenStore } from '../../../contexts/conversation-on-screen-store';
import type { HomeLaneItem } from '../../../views/home/home-lane-model';
import { InboxRow } from '../../chat-dock/ChatDockInboxRows';

const AT = Date.parse('2026-11-11T12:00:00.000Z');

const item: HomeLaneItem = {
  id: 'conversation-1',
  stableId: 'conversation-1',
  kind: 'chat',
  kindLabel: 'Direct chat',
  title: 'Write a migration note',
  projectLabel: 'launch',
  agentLabel: 'Reviewer',
  modelLabel: 'fixture-model',
  updatedAt: AT - 60_000,
  lifecycleLabel: 'Ready',
  chatSessionId: 'chat-1',
  unread: true,
  readVersion: AT - 60_000,
};

function row(item: HomeLaneItem) {
  return (
    <ul>
      <li>
        <InboxRow
          item={item}
          now={AT}
          isCurrent={false}
          isSnoozed={false}
          chrome="hover"
          onActivate={() => {}}
        />
      </li>
    </ul>
  );
}

function rowUnread(): boolean {
  return render(row(item)).getByTestId('inbox-row').hasAttribute('data-unread');
}

const owner = Symbol('test-dock');
const replacement = Symbol('replacement-dock');
let focused = true;

describe('Rows and the conversation on screen', () => {
  beforeEach(() => {
    focused = true;
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  });
  afterEach(() => {
    act(() => conversationOnScreenStore.release(owner));
    act(() => conversationOnScreenStore.release(replacement));
    cleanup();
    vi.restoreAllMocks();
  });

  test('the chat on screen in a focused window does not read unread', () => {
    act(() => conversationOnScreenStore.publish(owner, 'chat-1'));
    expect(rowUnread()).toBe(false);
  });

  test('another chat on screen, or none, leaves the server answer', () => {
    act(() => conversationOnScreenStore.publish(owner, 'chat-2'));
    expect(rowUnread()).toBe(true);
    cleanup();
    act(() => conversationOnScreenStore.release(owner));
    expect(rowUnread()).toBe(true);
  });

  test('an unfocused window leaves it unread', () => {
    focused = false;
    act(() => conversationOnScreenStore.publish(owner, 'chat-1'));
    expect(rowUnread()).toBe(true);
  });

  test('a mounted row stops redrawing for focus and chat changes after another chat takes over', () => {
    const commit = vi.fn();
    const view = render(
      <Profiler id="row" onRender={commit}>
        {row(item)}
      </Profiler>,
    );
    const unread = () =>
      view.getByTestId('inbox-row').hasAttribute('data-unread');
    expect(unread()).toBe(true);
    act(() => conversationOnScreenStore.publish(owner, 'chat-1'));
    expect(unread()).toBe(false);
    focused = false;
    fireEvent.blur(window);
    expect(unread()).toBe(true);

    act(() => conversationOnScreenStore.publish(replacement, 'chat-2'));
    commit.mockClear();
    focused = true;
    fireEvent.focus(window);
    act(() => conversationOnScreenStore.publish(replacement, 'chat-3'));
    expect(unread()).toBe(true);
    expect(commit).not.toHaveBeenCalled();

    act(() => conversationOnScreenStore.publish(replacement, 'chat-1'));
    act(() => conversationOnScreenStore.release(owner));
    expect(unread()).toBe(false);
    expect(commit).toHaveBeenCalled();
  });

  test('unknown read state follows a changed thread ID and document visibility without remounting', () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    const thread = (id: string) =>
      row({
        ...item,
        kind: 'orchestration',
        chatSessionId: undefined,
        orchestrationThreadId: id,
        unread: undefined,
        readStateUnavailable: true,
      });
    act(() => conversationOnScreenStore.publish(owner, 'thread-2'));
    const view = render(thread('thread-1'));
    const unknown = () =>
      view.getByTestId('inbox-row').hasAttribute('data-read-unknown');
    expect(unknown()).toBe(true);
    view.rerender(thread('thread-2'));
    expect(unknown()).toBe(false);
    visibility.mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    expect(unknown()).toBe(true);
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    expect(unknown()).toBe(false);
    view.rerender(thread('thread-3'));
    expect(unknown()).toBe(true);
  });
});
