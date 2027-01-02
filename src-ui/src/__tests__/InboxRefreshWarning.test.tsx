// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatDockInboxPanel } from '../components/chat-dock/ChatDockInboxPanel';
import { MobileInboxPanel } from '../components/chat-dock/MobileInboxPanel';
import type { ListRefresh } from '../components/refresh/ListRefresh';
import { deviceSettingsStore } from '../lib/device-settings-store';
import type { HomeWorkItem } from '../views/home/home-view-model';
import { renderChatList as render } from './helpers/chat-list-providers';

vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));

const NOW = Date.parse('2026-12-09T18:00:00Z');
const HELD = Date.parse('2026-12-09T16:52:00Z');
const chat = (id: string, needsYou = false): HomeWorkItem => ({
  id,
  kind: 'chat',
  kindLabel: 'Direct chat',
  title: `Chat ${id}`,
  projectLabel: 'Station',
  agentLabel: 'Coder',
  modelLabel: 'GPT-5',
  updatedAt: NOW - 60_000,
  lifecycleLabel: needsYou ? 'Needs attention' : 'Ready',
  chatSessionId: id,
});
const run = vi.fn();
const refresh = { phase: 'idle', recovering: false, run } as ListRefresh;
const opens = {
  activeChatSessionId: null,
  onFocusChat: vi.fn(),
  onOpenConversation: vi.fn(),
  onOpenSession: vi.fn(),
  now: NOW,
};

const desktop = (items: HomeWorkItem[]) => (
  <ChatDockInboxPanel
    {...opens}
    items={items}
    openChatSessionIds={[]}
    onCloseChat={vi.fn()}
    sync={{
      failed: true,
      pending: false,
      updating: false,
      heldSince: HELD,
      refresh,
    }}
  />
);
const phone = (items: HomeWorkItem[]) => (
  <MobileInboxPanel
    {...opens}
    open
    tasks={items}
    triggerRef={createRef<HTMLButtonElement>()}
    onClose={vi.fn()}
    loadError
    heldSince={HELD}
    refresh={refresh}
  />
);

beforeEach(() => {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
});
afterEach(() => {
  cleanup();
  run.mockClear();
  localStorage.clear();
});

describe.each([
  ['desktop', desktop],
  ['phone', phone],
] as const)('a failed refresh of the %s Chats', (_shell, ui) => {
  const show = (items: HomeWorkItem[]) => render(ui(items));

  it('is one line in the first heading: the age and Refresh, nothing to hide', () => {
    show([chat('one'), chat('two', true)]);
    const headings = document.querySelectorAll(
      '.chat-dock-inbox__section-header',
    );
    expect(headings.length).toBeGreaterThan(0);
    expect(document.querySelectorAll('.held-read-note')).toHaveLength(1);
    expect(headings[0]?.querySelector('.held-read-note')?.textContent).toMatch(
      /^As of .+·Refresh$/,
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: /Hide/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(run).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('is a row with Retry where nothing was held', () => {
    show([]);
    expect(screen.getByRole('alert').textContent).toContain(
      "Couldn't load your chats",
    );
    expect(document.querySelector('.held-read-note')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(run).toHaveBeenCalledOnce();
  });
});
