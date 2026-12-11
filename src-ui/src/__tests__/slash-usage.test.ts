/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { expect, test, vi } from 'vitest';
import { useSlashCommandHandler } from '../hooks/useSlashCommandHandler';

const fixture = vi.hoisted(() => ({
  updateChat: vi.fn(),
  addEphemeralMessage: vi.fn(),
  runSkill: vi.fn(),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useRunSkill: () => ({ mutateAsync: fixture.runSkill }),
  useSkillDetailReader: () => vi.fn(),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [{ slug: 'goose', engineConnectionType: 'acp' }],
}));
vi.mock('../contexts/ActiveChatsContext', () => ({
  activeChatsStore: {
    getSnapshot: () => ({
      chat: { agentSlug: 'goose', conversationId: 'new/chat' },
    }),
  },
  useActiveChatActions: () => fixture,
}));

test.each([
  ['/usage', true, '/usage/new%2Fchat'],
  ['/stats', '/stats', '/'],
] as const)(
  '%s in an ACP chat returns %s and leaves the browser at %s',
  async (command, handled, pathname) => {
    fixture.updateChat.mockClear();
    window.history.replaceState({}, '', '/');
    const client = new QueryClient();
    const { result } = renderHook(useSlashCommandHandler, {
      wrapper: ({ children }: PropsWithChildren) =>
        createElement(QueryClientProvider, { client, children }),
    });
    const closeAll = vi.fn();
    await expect(
      result.current('chat', command, {
        autocomplete: { openModel: vi.fn(), closeCommand: vi.fn(), closeAll },
      }),
    ).resolves.toBe(handled);
    expect(fixture.updateChat).toHaveBeenCalledWith('chat', { input: '' });
    expect(closeAll).toHaveBeenCalledOnce();
    expect(window.location.pathname).toBe(pathname);
    expect(fixture.addEphemeralMessage).not.toHaveBeenCalled();
  },
);
