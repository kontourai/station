/** @vitest-environment jsdom */

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../../../app-shell/chat-workspace-preview';

vi.mock('../../../contexts/KeyboardShortcutsContext', async (original) => ({
  ...(await original<
    typeof import('../../../contexts/KeyboardShortcutsContext')
  >()),
  useOptionalShortcutRegistry: () => ({ getDisplay: () => '⌘O' }),
}));

const { ChatListBar } = await import('../ChatListBar');

const scope = {
  value: 'all',
  effectiveValue: 'all',
  options: new Map([['all', 'All chats']]),
  projectChoices: new Map(),
  pullRequestFilter: '',
  setPullRequestFilter: vi.fn(),
  onChange: vi.fn(),
};

function mount(sidebarSearch: boolean) {
  render(
    <ChatWorkspacePreviewContext.Provider
      value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: sidebarSearch }}
    >
      <ChatListBar
        scope={scope as never}
        query=""
        onQuery={vi.fn()}
        onEnterList={vi.fn()}
        updating={false}
      />
    </ChatWorkspacePreviewContext.Provider>,
  );
}

afterEach(cleanup);

test('the field shows its shortcut where the shortcut puts the cursor in it', () => {
  mount(false);
  expect(screen.getByRole('searchbox', { name: 'Search chats' })).toBeTruthy();
  expect(screen.getByText('⌘O')).toBeTruthy();
});

test('with a search of its own in the sidebar, the field does not claim its shortcut', () => {
  mount(true);
  expect(screen.getByRole('searchbox', { name: 'Search chats' })).toBeTruthy();
  expect(screen.queryByText('⌘O')).toBeNull();
});
