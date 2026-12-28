import { QueryClient } from '@tanstack/react-query';
import { describe, expect, test, vi } from 'vitest';

vi.mock('../load', () => ({ loadSlashCommands: async () => undefined }));

import { dispatchSlashCommand } from '../dispatch';

/**
 * A person's command is filled in by Station, so what an engine gets is the
 * finished text, never `/review`. `claude`, `codex`, `muse` and `copilot-sdk`
 * run without an ACP connection; `acp` and `opencode` run an Agent on one.
 */
const ENGINES = [
  ['claude', false],
  ['codex', false],
  ['muse', false],
  ['copilot-sdk', false],
  ['acp', true],
  ['opencode', true],
] as const;

function run(
  provider: string,
  acp: boolean,
  command: string,
  agent: Record<string, unknown> = {},
) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(
    ['skills', 'local'],
    [
      { name: 'review', command: { enabled: true, global: false } },
      { name: 'other', command: { enabled: true, global: false } },
    ],
  );
  const addEphemeralMessage = vi.fn();
  const updateChat = vi.fn();
  const takeLine = vi.fn();
  const result = dispatchSlashCommand(
    'session-1',
    command,
    {
      autocomplete: {
        openModel: () => undefined,
        openNewChat: () => undefined,
        closeCommand: () => undefined,
        closeAll: () => undefined,
      },
    } as never,
    {
      apiBase: 'http://127.0.0.1:1',
      chatState: { provider, agentSlug: 'mine' } as never,
      agents: [
        {
          slug: 'mine',
          skills: ['review'],
          ...(acp ? { engineConnectionType: 'acp' } : {}),
          ...agent,
        },
      ] as never,
      updateChat: updateChat as never,
      takeLine,
      addEphemeralMessage: addEphemeralMessage as never,
      queryClient,
      runSkillMutation: { mutateAsync: async () => undefined } as never,
      readSkillDetail: (async () => ({
        name: 'review',
        body: 'Review {{what}} carefully.',
        variables: [{ name: 'what' }],
      })) as never,
    },
  );
  return { result, addEphemeralMessage, updateChat, takeLine };
}

describe.each(ENGINES)("the person's commands on %s", (provider, acp) => {
  test('a skill called with "/" is sent as its finished text', async () => {
    const { result, takeLine } = run(provider, acp, '/review "the diff"');
    await expect(result).resolves.toBe('Review the diff carefully.');
    expect(takeLine).toHaveBeenCalledOnce();
  });

  test('a command from agent.json is sent as its finished text', async () => {
    const { result } = run(provider, acp, '/explain tides', {
      commands: {
        explain: {
          name: 'explain',
          prompt: 'Explain {{concept}}.',
          params: [{ name: 'concept', required: true }],
        },
      },
    });
    await expect(result).resolves.toBe('Explain tides.');
  });

  test.each(['/tides now', '/Tides now', '/TIDES now'])(
    'a command saved with a capital letter answers to %s',
    async (line) => {
      const { result } = run(provider, acp, line, {
        commands: {
          Tides: {
            name: 'Tides',
            prompt: 'Tides {{when}}.',
            params: [{ name: 'when', required: true }],
          },
        },
      });
      await expect(result).resolves.toBe('Tides now.');
    },
  );

  test('a missing value sends nothing and keeps the line', async () => {
    const { result, updateChat, takeLine } = run(provider, acp, '/review');
    await expect(result).resolves.toBe(true);
    expect(takeLine).not.toHaveBeenCalled();
    expect(updateChat).toHaveBeenCalledWith('session-1', {
      commandNotice: {
        line: '/review',
        text: expect.stringMatching(/^Nothing was sent\. \/review needs: /),
        attempt: 1,
      },
    });
  });
});

describe.each([
  ['acp', true],
  ['opencode', true],
  ['claude', false],
  ['codex', false],
] as const)('the same word on %s', (provider, acp) => {
  test("/engine:<name> reaches the engine's own command", async () => {
    await expect(run(provider, acp, '/engine:review now').result).resolves.toBe(
      '/review now',
    );
  });

  test('a skill this agent was not given stays with the engine', async () => {
    await expect(run(provider, acp, '/other thing').result).resolves.toBe(
      '/other thing',
    );
  });

  test.each(['/constructor', '/toString'])(
    '%s is no command of the agent',
    async (word) => {
      await expect(
        run(provider, acp, word, { commands: {} }).result,
      ).resolves.toBe(word);
    },
  );
});

test.each(['claude', 'codex'])(
  '%s is still never sent /clear',
  async (provider) => {
    await expect(run(provider, false, '/engine:clear').result).resolves.toBe(
      true,
    );
  },
);
