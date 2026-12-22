/** @vitest-environment jsdom */

/**
 * Home's finished chats offer Mark done, Rename and Snooze in the row's own
 * menu, under the limits those actions have where they come from.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const rename = vi.hoisted(() => vi.fn());
const change = vi.hoisted(() => vi.fn(async () => undefined));
const work = vi.hoisted(() => ({
  supported: false,
  settled: {} as Record<string, string>,
}));
const pointer = vi.hoisted(() => ({ coarse: false }));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOrchestrationSessionsQuery: () => ({ data: [] }),
  useProjectsQuery: () => ({ data: [], isSuccess: true }),
  useRenameConversationMutation: () => ({
    mutate: rename,
    isPending: false,
    isError: false,
  }),
}));
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'owner',
    isCurrent: () => true,
  }),
}));
vi.mock('../hooks/useCoarsePointer', () => ({
  useCoarsePointer: () => pointer.coarse,
}));
vi.mock(
  '../components/chat-dock/useConversationWorkState',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../components/chat-dock/useConversationWorkState')
      >();
    return {
      ...actual,
      useConversationWorkState: () => ({
        ...actual.useConversationWorkState(),
        supported: work.supported,
        settled: work.settled,
        change: { isPending: false, mutate: change, mutateAsync: change },
      }),
    };
  },
);

import { HomeRecentWorkSection } from '../components/home/HomeRecentWorkSection';
import { toastStore } from '../contexts/ToastContext';
import type { HomeWorkItem } from '../views/home/home-view-model';
import { useHomeWorkLanes } from '../views/home/useHomeWorkLanes';

const now = Date.now();
const chat = (overrides: Partial<HomeWorkItem> = {}): HomeWorkItem => ({
  id: 'conv-1',
  kind: 'chat',
  kindLabel: 'Direct chat',
  title: 'Tide table format',
  projectLabel: 'Station',
  agentLabel: 'Station Assistant',
  agentSlug: 'station',
  modelLabel: 'Fixture',
  conversationId: 'conv-1',
  orchestrationThreadId: 'thread-1',
  updatedAt: now - 60_000,
  terminalAt: now - 60_000,
  lifecycleLabel: 'Completed',
  ...overrides,
});

function Home({ item }: { item: HomeWorkItem }) {
  return (
    <HomeRecentWorkSection
      lanes={useHomeWorkLanes([item])}
      workItems={[item]}
      workLoading={false}
      workDegraded={false}
      workError={false}
      agents={[]}
      remoteUnavailable={[]}
      remoteAuthenticationRequired={[]}
      onOpen={vi.fn()}
      onRetry={vi.fn()}
    />
  );
}
const mount = (item = chat()) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Home item={item} />
    </QueryClientProvider>,
  );
const row = () =>
  screen
    .getAllByRole('button')
    .find((button) => button.classList.contains('inbox-row__open'))!;
const open = () => fireEvent.contextMenu(row(), { clientX: 9, clientY: 9 });
const labels = () =>
  within(screen.getByRole('menu'))
    .getAllByRole('menuitem')
    .map((item) => item.firstChild?.textContent);
const choose = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole('menuitem', { name }));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  work.supported = false;
  work.settled = {};
  pointer.coarse = false;
});
afterEach(() => {
  cleanup();
  toastStore.clear();
});

test('lists Mark done, Rename and the snooze times', () => {
  mount();
  open();
  expect(labels().slice(0, 3)).toEqual(['Open chat', 'Mark done', 'Rename']);
  expect(screen.getByText('Snooze until')).toBeTruthy();
});

test('Mark done says so with an Undo, and the row then offers Reopen', async () => {
  mount();
  open();
  choose('Mark done');
  const toast = toastStore.getSnapshot().at(-1);
  expect(toast?.message).toBe('Marked done');
  expect(toast?.actions?.map((action) => action.label)).toEqual(['Undo']);
  open();
  expect(labels()).toContain('Reopen');
  choose('Reopen');
  open();
  expect(labels()).toContain('Mark done');
});

test('where done is kept on the Station, it is written there', () => {
  work.supported = true;
  mount();
  open();
  choose('Mark done');
  expect(change).toHaveBeenCalledWith({
    conversationId: 'conv-1',
    settled: true,
  });
});

test('Rename opens the chat’s own rename form and writes that chat', async () => {
  mount();
  open();
  choose('Rename');
  const dialog = await screen.findByRole('dialog', { name: 'Rename chat' });
  fireEvent.change(within(dialog).getByLabelText('Chat name'), {
    target: { value: 'Tide tables' },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  expect(rename).toHaveBeenCalledWith(
    { conversationId: 'conv-1', agentSlug: 'station', title: 'Tide tables' },
    expect.anything(),
  );
});

test('Snooze moves the chat to the Snoozed shelf', () => {
  mount();
  open();
  choose(/^In 1 hour/);
  expect(screen.getByRole('button', { name: /^Snoozed/ })).toBeTruthy();
});

test('a chat this Station cannot write to is not offered Rename', () => {
  mount(chat({ agentSlug: undefined }));
  open();
  expect(labels()).toContain('Mark done');
  expect(labels()).not.toContain('Rename');
});

test('a finished Task keeps the menu it had: none', () => {
  mount(chat({ id: 'task-1', kind: 'task', conversationId: undefined }));
  expect(open()).toBe(true);
  expect(screen.queryByRole('menu')).toBeNull();
});

test('touch rows gain nothing', () => {
  pointer.coarse = true;
  mount();
  expect(screen.queryByText('Mark done')).toBeNull();
  expect(screen.queryByRole('button', { name: /^Snooze/ })).toBeNull();
});
