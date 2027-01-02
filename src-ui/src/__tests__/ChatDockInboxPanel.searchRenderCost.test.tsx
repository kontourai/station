// @vitest-environment jsdom
//
// The Chats inbox search field echoes each key before the list follows it:
// the rows filter on the deferred query, and the memoized list receives the
// same groups and stable row actions on the key's own render, so that render
// redraws no row.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { Profiler, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { deviceSettingsStore } from '../lib/device-settings-store';
import type { HomeWorkItem } from '../views/home/home-view-model';
import { renderWithIsolatedConnections } from './renderWithIsolatedConnections';

// Each row render and each commit, in order.
const renderLog = vi.hoisted(() => ({ events: [] as string[] }));
vi.mock('../components/chat-dock/ChatDockInboxRows', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../components/chat-dock/ChatDockInboxRows')
    >();
  return {
    ...actual,
    InboxRow: (props: Parameters<typeof actual.InboxRow>[0]) => {
      renderLog.events.push(`row:${props.item.id}`);
      return actual.InboxRow(props);
    },
  };
});

import { ChatDockInboxPanel } from '../components/chat-dock/ChatDockInboxPanel';
import { ChatWorkspaceLists } from '../components/chat-dock/ChatWorkspaceLists';

const NOW = Date.parse('2026-11-05T00:00:00Z');
const item = (id: string, title: string): HomeWorkItem => ({
  id,
  conversationId: id,
  kind: 'orchestration',
  kindLabel: 'Session',
  title,
  projectLabel: 'Workshop',
  projectSlug: 'workshop',
  agentLabel: 'Codex',
  agentSlug: 'codex',
  modelLabel: 'Automatic',
  updatedAt: NOW - 60000,
  lifecycleLabel: 'Ready',
  orchestrationThreadId: id,
});
const ITEMS = [
  item('build', 'Fix the build'),
  item('release', 'Draft the release notes'),
  item('review', 'Review the inbox change'),
];
const NO_OPEN_CHATS: string[] = [];
const client = new QueryClient();

beforeEach(() => {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  renderLog.events = [];
});
afterEach(() => act(() => client.clear()));

const chatProps = {
  items: ITEMS,
  activeChatSessionId: null,
  openChatSessionIds: NO_OPEN_CHATS,
  onFocusChat: () => {},
  onOpenConversation: async () => true,
  onOpenSession: () => {},
  now: NOW,
};

function renderPanel(children: ReactNode) {
  return renderWithIsolatedConnections(
    <QueryClientProvider client={client}>
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'principal',
          observation: null,
        }}
      >
        <KeyboardShortcutsProvider>
          <Profiler id="inbox" onRender={() => renderLog.events.push('commit')}>
            {children}
          </Profiler>
        </KeyboardShortcutsProvider>
      </AuthorityPersistenceContext.Provider>
    </QueryClientProvider>,
  );
}

test('a search key commits before any row redraws, and the rows then follow it', async () => {
  renderPanel(<ChatDockInboxPanel {...chatProps} onCloseChat={() => {}} />);
  expect(await screen.findByText('Fix the build')).toBeTruthy();
  const search = screen.getByRole('searchbox', { name: 'Search chats' });
  search.focus();

  for (const [value, visible] of [
    [
      'r',
      ['Fix the build', 'Draft the release notes', 'Review the inbox change'],
    ],
    ['re', ['Draft the release notes', 'Review the inbox change']],
    ['rel', ['Draft the release notes']],
    ['re', ['Draft the release notes', 'Review the inbox change']],
  ] as const) {
    renderLog.events = [];
    fireEvent.change(search, { target: { value } });
    await act(async () => {});

    // The key's own commit redraws no row; the filtered list commits after.
    const firstCommit = renderLog.events.indexOf('commit');
    expect(renderLog.events.slice(0, firstCommit), `after "${value}"`).toEqual(
      [],
    );
    expect(renderLog.events.lastIndexOf('commit')).toBeGreaterThan(firstCommit);
    expect(search).toHaveProperty('value', value);
    expect(document.activeElement).toBe(search);
    for (const title of ITEMS.map((entry) => entry.title))
      expect(
        Boolean(screen.queryByText(title)),
        `"${title}" after "${value}"`,
      ).toBe((visible as readonly string[]).includes(title));
  }
});

test('moving the chat palette selection skips unrelated rows', async () => {
  const onSelectChat = vi.fn();
  renderPanel(
    <ChatWorkspaceLists
      {...chatProps}
      paletteId="test-palette"
      paletteOpen
      anchor={() => null}
      isMobile={false}
      pending={false}
      loadError={false}
      project={undefined}
      onClosePalette={() => {}}
      onSelectChat={onSelectChat}
      onNewChat={() => {}}
      onSearchMessages={() => {}}
    />,
  );
  const search = await screen.findByRole('combobox', { name: 'Search chats' });
  const build = screen.getByRole('option', {
    name: /Fix the build/,
    selected: true,
  });
  const release = screen.getByRole('option', {
    name: /Draft the release notes/,
  });
  const review = screen.getByRole('option', {
    name: /Review the inbox change/,
  });
  expect(renderLog.events).toContain('row:review');

  renderLog.events = [];
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  expect(build.getAttribute('aria-selected')).toBe('false');
  expect(release.getAttribute('aria-selected')).toBe('true');
  expect(search.getAttribute('aria-activedescendant')).toBe(release.id);
  expect(renderLog.events).not.toContain('row:review');

  renderLog.events = [];
  fireEvent.pointerMove(review);
  expect(release.getAttribute('aria-selected')).toBe('false');
  expect(review.getAttribute('aria-selected')).toBe('true');
  expect(search.getAttribute('aria-activedescendant')).toBe(review.id);
  expect(renderLog.events).not.toContain('row:build');

  fireEvent.keyDown(search, { key: 'Enter' });
  await waitFor(() =>
    expect(onSelectChat).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'review' }),
    ),
  );
});
