// @vitest-environment jsdom

/**
 * A finger's hold on a Chats row against the platform's own long press. A chat
 * row is also a drag source, and Android starts that drag from the same press,
 * cancelling the touch before the hold completes. Recorded on Chrome 158,
 * Android 17: `dragstart` near 480 ms, then `pointercancel`; with the drag
 * refused, neither.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import type { HomeWorkItem } from '../../../views/home/home-view-model';
import {
  draggedConversationReference,
  endConversationReferenceDrag,
  publishReferenceableConversations,
} from '../../chat/conversationReferenceDrag';
import { InboxRow } from '../../chat-dock/ChatDockInboxRows';
import { InboxTaskRow } from '../../chat-dock/InboxTaskRow';

const NOW = Date.parse('2026-12-22T10:00:00.000Z');
const scope = { apiBase: 'http://station.test' };
const chat: HomeWorkItem = {
  id: 'chat-1',
  kind: 'chat',
  kindLabel: 'Direct chat',
  title: 'Plan the release',
  projectLabel: 'Station',
  agentLabel: 'Claude Code',
  modelLabel: 'Opus',
  updatedAt: NOW - 60_000,
  lifecycleLabel: 'Recent',
};
const task: HomeWorkItem = {
  ...chat,
  id: 'task-1',
  kind: 'task',
  kindLabel: 'Durable Task',
  taskSessionId: 'task-1-session',
};

let release = () => {};
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  release = publishReferenceableConversations({
    ...scope,
    ids: new Set([chat.id]),
  });
});
afterEach(() => {
  cleanup();
  release();
  endConversationReferenceDrag();
  deviceSettingsStore.set('experimentalInboxRowActionsEnabled', false);
  deviceSettingsStore.set('developerToolsEnabled', false);
  vi.useRealTimers();
});

const onHoldRow = vi.fn();
const onActivate = vi.fn();
beforeEach(() => {
  onHoldRow.mockClear();
  onActivate.mockClear();
});

function chatRow(props: Partial<ComponentProps<typeof InboxRow>> = {}) {
  render(
    <InboxRow
      item={chat}
      facts={undefined}
      isCurrent={false}
      isSnoozed={false}
      now={NOW}
      chrome="touch"
      hoverCard={false}
      onActivate={onActivate}
      onHoldRow={onHoldRow}
      {...props}
    />,
  );
  return screen.getByRole('button', { name: /Plan the release/ });
}

const press = (row: HTMLElement, pointerType: string) =>
  fireEvent.pointerDown(row, {
    pointerType,
    button: 0,
    isPrimary: true,
    clientX: 20,
    clientY: 20,
  });
/** Whether the platform may start its drag. */
const drag = (row: HTMLElement) =>
  fireEvent.dragStart(row, {
    dataTransfer: { setData: () => {}, effectAllowed: 'all' },
  });
/** Whether the platform may select the row's text. */
const selectable = (row: HTMLElement) =>
  row.closest<HTMLElement>('.inbox-row')!.style.webkitUserSelect !== 'none';

it("refuses the drag Android starts from a finger's hold, so the hold completes", () => {
  const row = chatRow();
  expect(row.getAttribute('draggable')).toBe('true');
  press(row, 'touch');
  vi.advanceTimersByTime(480);
  expect(drag(row)).toBe(false);
  expect(draggedConversationReference(chat.id, scope)).toBeNull();
  vi.advanceTimersByTime(20);
  expect(onHoldRow).toHaveBeenCalledExactlyOnceWith(chat);
  fireEvent.pointerUp(row, { pointerType: 'touch' });
  fireEvent.click(row);
  expect(onActivate).not.toHaveBeenCalled();
});

it('lets a mouse on the same touch layout drag the chat, also after a finger', () => {
  const row = chatRow();
  press(row, 'touch');
  fireEvent.pointerUp(row, { pointerType: 'touch' });
  press(row, 'mouse');
  expect(drag(row)).toBe(true);
  expect(draggedConversationReference(chat.id, scope)?.id).toBe(chat.id);
  vi.advanceTimersByTime(600);
  expect(onHoldRow).not.toHaveBeenCalled();
});

it('leaves the drag to a finger on a row that has no hold', () => {
  const row = chatRow({ onHoldRow: undefined });
  press(row, 'touch');
  expect(drag(row)).toBe(true);
  expect(draggedConversationReference(chat.id, scope)?.id).toBe(chat.id);
  expect(selectable(row)).toBe(true);
});

it('still opens the chat on a short tap', () => {
  const row = chatRow();
  press(row, 'touch');
  vi.advanceTimersByTime(100);
  fireEvent.pointerUp(row, { pointerType: 'touch' });
  fireEvent.click(row);
  expect(onActivate).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(600);
  expect(onHoldRow).not.toHaveBeenCalled();
});

it('leaves a finger that scrolls to the platform', () => {
  const row = chatRow();
  press(row, 'touch');
  fireEvent.pointerCancel(row, { pointerType: 'touch' });
  vi.advanceTimersByTime(600);
  expect(onHoldRow).not.toHaveBeenCalled();
  expect(selectable(row)).toBe(true);
});

it.each([
  ['chat', () => chatRow()],
  [
    'task',
    () => {
      // A Task row holds only with this developer setting on.
      deviceSettingsStore.set('developerToolsEnabled', true);
      deviceSettingsStore.set('experimentalInboxRowActionsEnabled', true);
      render(
        <InboxTaskRow
          item={task}
          now={NOW}
          facts={undefined}
          isSnoozed={false}
          chrome="touch"
          onActivate={onActivate}
          onHoldRow={onHoldRow}
        />,
      );
      return screen.getByRole('button', { name: /Plan the release/ });
    },
  ],
])('stops text selection on a %s row only while a finger is down', (_, row) => {
  const button = row();
  expect(selectable(button)).toBe(true);
  press(button, 'touch');
  expect(selectable(button)).toBe(false);
  fireEvent.pointerUp(button, { pointerType: 'touch' });
  expect(selectable(button)).toBe(true);
  press(button, 'mouse');
  expect(selectable(button)).toBe(true);
});
