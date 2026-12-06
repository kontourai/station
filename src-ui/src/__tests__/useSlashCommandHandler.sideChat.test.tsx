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

type StartSideChat = (question: string) => string | undefined;

function submit(line: string, startSideChat: StartSideChat | undefined) {
  const { result } = renderHook(() => useSlashCommandHandler(), { wrapper });
  return result.current('session-1', line, {
    autocomplete: {
      openModel: vi.fn(),
      startSideChat,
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
    'on the $name engine it is Station’s: the question goes to the side chat action as typed, and the line is not sent on',
    async (engine) => {
      onEngine(engine);
      const start = vi.fn<StartSideChat>();
      // `true`: handled here. A string would be sent as this chat's message.
      await expect(
        submit("/side what's this   flag for?", start),
      ).resolves.toBe(true);
      expect(start).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledWith("what's this   flag for?");
      expect(mocks.addEphemeralMessage).not.toHaveBeenCalled();
      // The line stays in the composer: it leaves once the side chat holds it.
      expect(mocks.updateChat).not.toHaveBeenCalled();
    },
  );

  test('the action is called in the turn the line is submitted, before any module loads', () => {
    onEngine(ENGINES[0]);
    const start = vi.fn<StartSideChat>();
    const pending = submit('/side why?', start);
    // No await yet: a delayed run would have read whichever chat was on screen.
    expect(start).toHaveBeenCalledTimes(1);
    return pending;
  });

  test.each(['/side', '/SIDE   '])(
    '%j alone says a question is needed, keeps its line and starts nothing',
    async (line) => {
      onEngine(ENGINES[1]);
      const start = vi.fn<StartSideChat>();
      await expect(submit(line, start)).resolves.toBe(true);
      expect(start).not.toHaveBeenCalled();
      expect(mocks.addEphemeralMessage).toHaveBeenCalledWith('session-1', {
        role: 'system',
        content: '/side didn’t run. Add a question after /side.',
      });
      expect(mocks.updateChat).not.toHaveBeenCalled();
    },
  );

  test.each(ENGINES)(
    'on the $name engine a question that begins with a slash is refused: it is never read as a command',
    async (engine) => {
      onEngine(engine);
      const start = vi.fn<StartSideChat>();
      await expect(submit('/side /new please', start)).resolves.toBe(true);
      expect(start).not.toHaveBeenCalled();
      expect(mocks.addEphemeralMessage).toHaveBeenCalledWith('session-1', {
        role: 'system',
        content: '/side didn’t run. A question can’t start with /.',
      });
      expect(mocks.updateChat).not.toHaveBeenCalled();
    },
  );

  test.each(ENGINES)(
    'on the $name engine a side chat that cannot start says why and keeps the line',
    async (engine) => {
      onEngine(engine);
      await expect(
        submit('/side why this approach?', () => 'No finished reply yet'),
      ).resolves.toBe(true);
      expect(mocks.addEphemeralMessage).toHaveBeenCalledWith('session-1', {
        role: 'system',
        content: '/side didn’t run. No finished reply yet.',
      });
      expect(mocks.updateChat).not.toHaveBeenCalled();
    },
  );

  test('a longer command that starts with side is not /side', async () => {
    onEngine(ENGINES[1]);
    const start = vi.fn<StartSideChat>();
    await expect(submit('/sidebar open', start)).resolves.toBe('/sidebar open');
    expect(start).not.toHaveBeenCalled();
  });
});

describe('/side submitted with the preview off', () => {
  // No surface passes the action, and the line is handled as it was before.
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
