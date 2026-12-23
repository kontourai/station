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
import type { WorkFactsById } from '../views/home/work-facts';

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

function Home({
  item,
  workFacts,
}: {
  item: HomeWorkItem;
  workFacts?: WorkFactsById;
}) {
  return (
    <HomeRecentWorkSection
      lanes={useHomeWorkLanes([item])}
      workItems={[item]}
      workFacts={workFacts}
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
const renameable = (named = false): WorkFactsById =>
  new Map([['conv-1', { rename: { named } }]]);
const mount = (item = chat(), workFacts?: WorkFactsById) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Home item={item} workFacts={workFacts} />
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

test('lists Mark done and the snooze times', () => {
  mount();
  open();
  expect(labels().slice(0, 2)).toEqual(['Open chat', 'Mark done']);
  expect(labels()).not.toContain('Rename');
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

// The row can be far up the list, so the failure is a toast that names it.
test('a Mark done this browser cannot save says which chat, and offers it again', () => {
  const { container } = mount();
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
  open();
  choose('Mark done');
  const page = container.textContent;
  const toast = () => toastStore.getSnapshot().at(-1)!;
  expect(toast().message).toBe(
    '“Tide table format” was not changed. This browser could not save it.',
  );
  toastStore.runAction(toast().id, 0);
  expect(toast().occurrences).toBe(2);
  expect(container.textContent).toBe(page);
  full.mockRestore();
  toastStore.runAction(toast().id, 0);
  expect(toast().message).toBe('Marked done');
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

test('Rename opens the chat header’s own form and writes that chat', async () => {
  mount(chat(), renameable());
  open();
  expect(labels().slice(0, 3)).toEqual(['Open chat', 'Mark done', 'Rename']);
  choose('Rename');
  const dialog = await screen.findByRole('dialog', { name: 'Rename chat' });
  const name = within(dialog).getByLabelText('Chat name');
  expect(document.activeElement).toBe(name);
  const save = within(dialog).getByRole<HTMLButtonElement>('button', {
    name: 'Save',
  });
  fireEvent.change(name, { target: { value: '' } });
  expect(save.disabled).toBe(true);
  fireEvent.change(name, { target: { value: 'Tide tables' } });
  fireEvent.click(save);
  expect(rename).toHaveBeenCalledWith(
    { conversationId: 'conv-1', agentSlug: 'station', title: 'Tide tables' },
    expect.anything(),
  );
});

test('an empty name clears one a person gave', async () => {
  mount(chat(), renameable(true));
  open();
  choose('Rename');
  const dialog = await screen.findByRole('dialog', { name: 'Rename chat' });
  fireEvent.change(within(dialog).getByLabelText('Chat name'), {
    target: { value: '' },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  expect(rename).toHaveBeenCalledWith(
    { conversationId: 'conv-1', agentSlug: 'station', title: '' },
    expect.anything(),
  );
});

test('Snooze moves the chat to the Snoozed shelf', () => {
  mount();
  open();
  choose(/^In 1 hour/);
  expect(screen.getByRole('button', { name: /^Snoozed/ })).toBeTruthy();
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
