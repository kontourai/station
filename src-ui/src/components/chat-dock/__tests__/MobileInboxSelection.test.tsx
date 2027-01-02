// @vitest-environment jsdom
import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { toastStore } from '../../../contexts/ToastContext';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import { isInboxPinned, readInboxPins } from '../../../utils/inbox-pin-store';
import type { HomeWorkItem } from '../../../views/home/home-view-model';
import {
  resetPendingUndoForTest,
  undoLatestAction,
} from '../../undo/UndoableActionShortcut';
import type { ChatToDelete } from '../ChatDeleteConfirm';
import { MobileInboxSelection } from '../MobileInboxSelection';
import { savedFileChatId, savedFileChatOf } from '../savedFileChats';

const removeChat = vi.hoisted(() => vi.fn());
const removeKept = vi.hoisted(() => vi.fn());
const previews = vi.hoisted(() => ({
  of: {} as Record<string, unknown>,
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useDeleteConversationMutation: () => ({ mutateAsync: removeChat }),
  useDeleteChatMutation: () => ({ mutateAsync: removeKept }),
  useConversationDeletionPreviews: (ids: string[]) =>
    ids.map((id) => ({ data: previews.of[id], isError: false, gone: false })),
}));
const mutate = vi.hoisted(() => vi.fn());
const reopen = vi.hoisted(() => vi.fn());
const work = vi.hoisted(() => ({
  supported: true,
  settled: {} as Record<string, string>,
}));
vi.mock('../useConversationWorkState', () => ({
  useConversationWorkState: () => ({
    supported: work.supported,
    settled: work.settled,
    change: { mutateAsync: mutate, mutate: reopen, isPending: false },
  }),
}));
beforeEach(() => {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  mutate.mockReset();
  removeChat.mockReset();
  removeKept.mockReset();
  previews.of = {};
  reopen.mockReset();
  work.supported = true;
  work.settled = {};
  resetPendingUndoForTest();
  toastStore.clear();
});
const notice = () =>
  toastStore
    .getSnapshot()
    .filter((toast) => toast.actions?.some((action) => action.label === 'Undo'))
    .map((toast) => toast.message)
    .at(-1);
const openMore = () =>
  fireEvent.click(screen.getByRole('button', { name: /^More/ }));
function choose(action: string) {
  openMore();
  fireEvent.click(screen.getByRole('menuitem', { name: action }));
}
function row(id: string): HomeWorkItem {
  return {
    id,
    conversationId: id,
    kind: 'chat',
    kindLabel: 'Direct chat',
    title: id,
    agentLabel: 'Station',
    projectLabel: 'No project',
    modelLabel: 'Codex',
    lifecycleLabel: 'Recent',
    updatedAt: 1000,
  };
}
function file(id: string): HomeWorkItem {
  return {
    ...row(savedFileChatId({ agentSlug: agentId('writer'), id })),
    conversationId: undefined,
  };
}
/** Only rows of chats kept as a file, and those named `kept…`. */
function deletable(item: HomeWorkItem): ChatToDelete | undefined {
  const row = { rowId: item.id, title: item.title };
  const file = savedFileChatOf(item);
  if (file) return { kind: 'file', ...row, ...file };
  return item.id.startsWith('kept')
    ? { kind: 'kept', ...row, threadId: item.id, engine: 'Claude Code' }
    : undefined;
}
function tray(
  items: HomeWorkItem[],
  onChange = vi.fn(),
  dismiss = vi.fn(),
  restore = vi.fn(),
) {
  return (
    <MobileInboxSelection
      selected={new Set(items.map((item) => item.id))}
      groups={[{ id: 'idle', label: 'Open', items }]}
      onChange={onChange}
      isCurrent={() => true}
      snooze={vi.fn()}
      dismiss={dismiss}
      restore={restore}
      deletable={deletable}
      details={vi.fn()}
    />
  );
}
it('marks each selected conversation done once by settling, and retains the refused row for retry', async () => {
  const onChange = vi.fn();
  mutate
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('refused'));
  render(tray([row('one'), row('two')], onChange));
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(new Set(['two'])));
  expect(mutate.mock.calls).toEqual([
    [{ conversationId: 'one', settled: true }],
    [{ conversationId: 'two', settled: true }],
  ]);
  expect(screen.getByRole('status').textContent).toContain('Try again');
  // What was marked done is undoable with ⌘Z: it reopens exactly that row.
  expect(undoLatestAction()).toBe(true);
  expect(reopen.mock.calls).toEqual([
    [{ conversationId: 'one', settled: false }],
  ]);
});
it('marks running work done on this device, where settlement does not reach it, with Undo', async () => {
  const onChange = vi.fn();
  const dismiss = vi.fn().mockResolvedValue(undefined);
  const restore = vi.fn();
  const running = { ...row('two'), lifecycleLabel: 'Running' as const };
  render(tray([row('one'), running], onChange, dismiss, restore));
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(null));
  expect(mutate.mock.calls).toEqual([
    [{ conversationId: 'one', settled: true }],
  ]);
  expect(dismiss).toHaveBeenCalledWith(running);
  // One settled, one only hidden here: the notice says which is which.
  expect(notice()).toBe('1 marked done, 1 hidden on this device');
  expect(undoLatestAction()).toBe(true);
  expect(reopen).toHaveBeenCalledWith({
    conversationId: 'one',
    settled: false,
  });
  expect(restore).toHaveBeenCalledWith(running);
});
it('marks every row done on this device when settlement is not available', async () => {
  work.supported = false;
  const onChange = vi.fn();
  const dismiss = vi.fn().mockResolvedValue(undefined);
  render(tray([row('one')], onChange, dismiss));
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(null));
  expect(mutate).not.toHaveBeenCalled();
  expect(dismiss).toHaveBeenCalledWith(row('one'));
  // Without settlement, putting a row away is Mark done.
  expect(notice()).toBe('Marked done');
});
it('says the selection was only hidden here when settlement reaches none of it', async () => {
  const onChange = vi.fn();
  const dismiss = vi.fn().mockResolvedValue(undefined);
  const running = (id: string) => ({
    ...row(id),
    lifecycleLabel: 'Running' as const,
    conversationId: undefined,
  });
  render(tray([running('one'), running('two')], onChange, dismiss));
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(null));
  expect(mutate).not.toHaveBeenCalled();
  expect(notice()).toBe('2 hidden on this device');
});
it('says how many were marked done when every row settled', async () => {
  const onChange = vi.fn();
  mutate.mockResolvedValue(undefined);
  render(tray([row('one'), row('two')], onChange));
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(null));
  expect(notice()).toBe('2 marked done');
});
it('stops a batch when its Station selection disappears during the first write', async () => {
  let finish!: () => void;
  mutate.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  const mounted = render(tray([row('one'), row('two')]));
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  expect(mutate).toHaveBeenCalledTimes(1);
  mounted.unmount();
  await act(async () => finish());
  expect(mutate).toHaveBeenCalledTimes(1);
});
it('does not reselect a hidden row for retry after the first settlement', async () => {
  const onChange = vi.fn();
  const first = row('one');
  mutate.mockResolvedValueOnce(undefined);
  const view = render(tray([first, row('two')], onChange));
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  expect(mutate).toHaveBeenCalledTimes(1);
  // Update the selected rows before the first write resumes after await.
  view.rerender(tray([first], onChange));
  await waitFor(() => expect(onChange).toHaveBeenCalledOnce());
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenCalledWith(null);
});

it('skips chats dropped from the selection while a confirmed batch is in progress', async () => {
  const onChange = vi.fn();
  const first = file('one');
  removeChat.mockResolvedValueOnce(undefined);
  const view = render(tray([first, file('two')], onChange));
  choose('Delete…');
  fireEvent.click(screen.getByRole('button', { name: 'Delete chats' }));
  expect(removeChat).toHaveBeenCalledTimes(1);
  // Update the selected rows before the first write resumes after await.
  view.rerender(tray([first], onChange));
  await waitFor(() => expect(onChange).toHaveBeenCalledOnce());
  expect(removeChat).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenCalledWith(null);
});

it('keeps a selection holding a row already done from Mark done', () => {
  work.settled = { two: '2026-11-01T00:00:00.000Z' };
  render(
    <MobileInboxSelection
      selected={new Set(['one', 'two'])}
      groups={[
        { id: 'idle', label: 'Open', items: [row('one')] },
        { id: 'settled', label: 'Settled', items: [row('two')] },
      ]}
      onChange={vi.fn()}
      isCurrent={() => true}
      snooze={vi.fn()}
      dismiss={vi.fn()}
      restore={vi.fn()}
      deletable={deletable}
      details={vi.fn()}
    />,
  );
  expect(screen.getByRole('button', { name: 'Mark done' })).toHaveProperty(
    'disabled',
    true,
  );
  expect(screen.getByRole('status').textContent).toBe(
    'Some of these are already done.',
  );
});
// Without the preview the shelf id `settled` is Just finished: not done yet.
it('marks a Just finished row done on this device when settlement is off', async () => {
  work.supported = false;
  const onChange = vi.fn();
  const dismiss = vi.fn().mockResolvedValue(undefined);
  render(
    <MobileInboxSelection
      selected={new Set(['one'])}
      groups={[{ id: 'settled', label: 'Just finished', items: [row('one')] }]}
      onChange={onChange}
      isCurrent={() => true}
      snooze={vi.fn()}
      dismiss={dismiss}
      restore={vi.fn()}
      deletable={deletable}
      details={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(null));
  expect(dismiss).toHaveBeenCalledWith(row('one'));
});

it('pins a single selection, pins a mixed selection, and unpins when every selected row is pinned', () => {
  deviceSettingsStore.merge({
    developerToolsEnabled: true,
    experimentalInboxRowActionsEnabled: true,
  });
  const first = row('one');
  const second = row('two');
  const { rerender } = render(tray([first]));
  fireEvent.click(screen.getByRole('button', { name: 'Pin' }));
  expect(isInboxPinned(first, readInboxPins())).toBe(true);
  rerender(tray([first, second]));
  fireEvent.click(screen.getByRole('button', { name: 'Pin' }));
  expect(isInboxPinned(second, readInboxPins())).toBe(true);
  rerender(tray([first, second]));
  fireEvent.click(screen.getByRole('button', { name: 'Unpin' }));
  expect(readInboxPins()).toEqual({});
});

it('copies the one selected row’s chat ID without leaving selection', async () => {
  deviceSettingsStore.merge({
    developerToolsEnabled: true,
    experimentalInboxRowActionsEnabled: true,
  });
  const writeText = vi.fn().mockResolvedValue(undefined);
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  const onChange = vi.fn();
  try {
    render(tray([row('selected-chat')], onChange));
    choose('Copy chat ID');
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('selected-chat'),
    );
    expect(onChange).not.toHaveBeenCalled();
    openMore();
    expect(screen.getByRole('menuitem', { name: 'Details' })).toBeTruthy();
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('deletes the selected file chats after one question, and keeps what failed', async () => {
  const onChange = vi.fn();
  removeChat
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('refused'));
  render(tray([file('one'), file('two'), row('running')], onChange));
  choose('Delete…');
  const ask = screen.getByRole('alertdialog', { name: 'Delete 2 chats?' });
  const title = (id: string) => file(id).title;
  expect(ask.textContent).toContain(
    `“${title('one')}” and “${title('two')}”. This can’t be undone.`,
  );
  expect(ask.textContent).toContain(
    'Can’t be deleted nowrunningStation can’t delete this one here.',
  );
  expect(removeChat).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Delete chats' }));
  await waitFor(() =>
    expect(onChange).toHaveBeenCalledWith(new Set([file('two').id])),
  );
  expect(removeChat.mock.calls).toMatchObject([
    [{ agentSlug: 'writer', conversationId: 'one' }],
    [{ agentSlug: 'writer', conversationId: 'two' }],
  ]);
  expect(screen.getByRole('status').textContent).toBe(
    'Couldn’t delete 1 of 2.',
  );
});

it('names three of the chats it would delete, and says how many more', () => {
  const files = ['one', 'two', 'three', 'four', 'five'].map((id) => ({
    ...file(id),
    title: `Chat ${id}`,
  }));
  render(tray(files));
  choose('Delete…');
  expect(
    screen.getByRole('alertdialog', { name: 'Delete 5 chats?' }).textContent,
  ).toContain(
    '“Chat one”, “Chat two”, “Chat three”, and 2 more. This can’t be undone.',
  );
});

it('offers no Delete for a chat that cannot be deleted', () => {
  render(tray([row('one')]));
  openMore();
  expect(screen.getByRole('menuitem', { name: 'Details' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: 'Delete…' })).toBeNull();
});

it('sums what goes with several chats, and says which one stays and why', async () => {
  const kept = (id: string) => ({ ...row(id), title: `Chat ${id}` });
  const preview = {
    conversationId: 'x',
    engineCopy: 'deleted',
    subagentChats: 1,
    waitingMessages: 0,
    automations: ['Daily digest'],
    closedTasks: [],
    sharedAnswers: 1,
    otherStations: [],
  };
  previews.of = {
    'kept-1': preview,
    'kept-2': preview,
    'kept-3': {
      ...preview,
      refusal: { code: 'chat_working', message: 'This chat is working.' },
    },
  };
  removeKept.mockResolvedValue({ outcome: 'deleted' });
  const onChange = vi.fn();
  render(tray(['kept-1', 'kept-2', 'kept-3'].map(kept), onChange));
  choose('Delete…');
  const ask = screen.getByRole('alertdialog', { name: 'Delete 2 chats?' });
  const group = (name: string) =>
    within(within(ask).getByRole('region', { name }))
      .getAllByRole('listitem')
      .map((line) => line.textContent);
  expect(group('Gone for good')).toEqual([
    '2 chats with their messages and files',
    '2 chats of their subagents',
    'Claude Code’s own copies of 2 chats',
  ]);
  expect(group('Stops')).toEqual([
    '2 links to shared answersNobody can open them any more',
    '1 automation will be paused“Daily digest”',
  ]);
  expect(group('Can’t be deleted now')).toEqual([
    'Chat kept-3This chat is working.',
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Delete chats' }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(null));
  // The one that stays was never asked for.
  expect(removeKept.mock.calls).toEqual([['kept-1'], ['kept-2']]);
});
