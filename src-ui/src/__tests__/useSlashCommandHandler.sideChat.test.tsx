/**
 * @vitest-environment jsdom
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../slashCommands/load', () => ({
  loadSlashCommands: async () => undefined,
}));

const mocks = vi.hoisted(() => ({
  chatState: {} as Record<string, unknown>,
  agents: [] as Record<string, unknown>[],
  updateChat: vi.fn(),
  addEphemeralMessage: vi.fn(),
}));

vi.mock('@kontourai/station-sdk', () => ({
  useRunSkill: () => ({ mutateAsync: vi.fn() }),
  useSkillDetailReader: () => vi.fn(),
  agentMcpPromptsQueryKey: (slug: string) => ['agent-mcp-prompts', slug],
  runAgentMcpPrompt: vi.fn(),
}));
vi.mock('../contexts/ActiveChatsContext', () => ({
  activeChatsStore: {
    getSnapshot: () => ({ 'session-1': mocks.chatState }),
  },
  useActiveChatActions: () => ({
    updateChat: mocks.updateChat,
    addEphemeralMessage: mocks.addEphemeralMessage,
  }),
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => mocks.agents,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://localhost' }),
}));

import { useSlashCommandHandler } from '../hooks/useSlashCommandHandler';

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      {children}
    </QueryClientProvider>
  );
}

type Host = { unavailable?: string; start: () => string | undefined };

function submit(line: string, sideChat: Host | undefined) {
  const { result } = renderHook(() => useSlashCommandHandler(), { wrapper });
  return result.current('session-1', line, {
    autocomplete: {
      openModel: vi.fn(),
      sideChat,
      closeCommand: vi.fn(),
      closeAll: vi.fn(),
    },
  });
}

/** The engine paths a chat can be on, each as its Agent and chat describe it. */
const ENGINES = [
  { name: 'built-in', provider: 'ollama', engine: undefined },
  { name: 'claude', provider: 'claude', engine: undefined },
  { name: 'codex', provider: 'codex', engine: undefined },
  { name: 'ACP', provider: 'acp', engine: 'acp' },
] as const;

function onEngine(engine: (typeof ENGINES)[number]) {
  mocks.chatState = { provider: engine.provider, agentSlug: 'assistant' };
  mocks.agents = [
    {
      slug: 'assistant',
      name: 'Assistant',
      ...(engine.engine ? { engineConnectionType: engine.engine } : {}),
    },
  ];
}

beforeEach(() => {
  mocks.updateChat.mockReset();
  mocks.addEphemeralMessage.mockReset();
});

describe('/side submitted with the Side chats preview on', () => {
  test.each(ENGINES)(
    'on the $name engine /side alone is Station’s: it opens the side chat, spends only the bare command and is not sent on',
    async (engine) => {
      onEngine(engine);
      const start = vi.fn<Host['start']>();
      // `true`: handled here. A string would be sent as this chat's message.
      await expect(submit('/side', { start })).resolves.toBe(true);
      expect(start).toHaveBeenCalledTimes(1);
      expect(mocks.addEphemeralMessage).not.toHaveBeenCalled();
      expect(mocks.updateChat).toHaveBeenCalledExactlyOnceWith('session-1', {
        input: '',
      });
    },
  );

  test('the action is called in the turn the line is submitted, before any module loads', () => {
    onEngine(ENGINES[0]);
    const start = vi.fn<Host['start']>();
    const pending = submit('/side', { start });
    // No await yet: a delayed run would have read whichever chat was on screen.
    expect(start).toHaveBeenCalledTimes(1);
    return pending;
  });

  test.each(ENGINES)(
    'on the $name engine /side with text creates nothing, keeps the line as typed and says to send it alone',
    async (engine) => {
      onEngine(engine);
      const start = vi.fn<Host['start']>();
      await expect(
        submit("/side what's this   flag for?", { start }),
      ).resolves.toBe(true);
      expect(start).not.toHaveBeenCalled();
      expect(mocks.addEphemeralMessage).toHaveBeenCalledWith('session-1', {
        role: 'system',
        content:
          '/side didn’t run. Send /side alone, then ask in the side chat.',
      });
      expect(mocks.updateChat).not.toHaveBeenCalled();
    },
  );

  // Finding 1: where no side chat can be made (inside one, or on a chat
  // without a finished reply) the line is still the host's, so it never
  // reaches an engine, ACP included, and stays as typed.
  test.each(ENGINES)(
    'on the $name engine a /side where no side chat can be made says why, keeps the line and never reaches the engine',
    async (engine) => {
      onEngine(engine);
      const start = vi.fn<Host['start']>();
      for (const line of ['/side', '/side anything', '/side /new']) {
        mocks.addEphemeralMessage.mockReset();
        await expect(
          submit(line, { unavailable: 'Already a side chat', start }),
        ).resolves.toBe(true);
        expect(mocks.addEphemeralMessage).toHaveBeenCalledWith('session-1', {
          role: 'system',
          content: '/side didn’t run. Already a side chat.',
        });
      }
      expect(start).not.toHaveBeenCalled();
      expect(mocks.updateChat).not.toHaveBeenCalled();
    },
  );

  test.each(ENGINES)(
    'on the $name engine a side chat that cannot start says why and keeps the line',
    async (engine) => {
      onEngine(engine);
      await expect(
        submit('/side', { start: () => 'You switched chats' }),
      ).resolves.toBe(true);
      expect(mocks.addEphemeralMessage).toHaveBeenCalledWith('session-1', {
        role: 'system',
        content: '/side didn’t run. You switched chats.',
      });
      expect(mocks.updateChat).not.toHaveBeenCalled();
    },
  );

  test('a longer command that starts with side is not /side', async () => {
    onEngine(ENGINES[1]);
    const start = vi.fn<Host['start']>();
    await expect(submit('/sidebar open', { start })).resolves.toBe(
      '/sidebar open',
    );
    expect(start).not.toHaveBeenCalled();
  });
});

describe('/side submitted with the preview off', () => {
  // No surface passes the host, and the line is handled as it was before.
  test.each(['claude', 'codex', 'acp'] as const)(
    'in a %s chat the line still goes to the engine as the chat’s message',
    async (provider) => {
      onEngine(ENGINES.find((engine) => engine.provider === provider)!);
      await expect(submit('/side quick question', undefined)).resolves.toBe(
        '/side quick question',
      );
    },
  );

  test('on the built-in engine it is an unknown command, and an apostrophe is still an unclosed quote', async () => {
    onEngine(ENGINES[0]);
    await expect(submit('/side quick question', undefined)).resolves.toBe(true);
    expect(mocks.addEphemeralMessage).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        content: expect.stringContaining(
          'Unknown command: /side quick question',
        ),
      }),
    );
    mocks.addEphemeralMessage.mockReset();
    await expect(submit("/side what's this", undefined)).resolves.toBe(true);
    expect(mocks.addEphemeralMessage).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        content: expect.stringContaining("Could not read /side what's this"),
      }),
    );
  });
});
