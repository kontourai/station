import { QueryClient } from '@tanstack/react-query';
import { describe, expect, test, vi } from 'vitest';

vi.mock('../load', () => ({ loadSlashCommands: async () => undefined }));

import '../builtins';
import { dispatchSlashCommand } from '../dispatch';

/**
 * /side (the Side chats preview) hands the surface's side chat action the
 * rest of the line as typed. Without that action (the preview off, or a
 * surface that cannot start one) `/side` is whatever it was before.
 */
function run(
  command: string,
  startSideChat: ((question: string) => string | undefined) | undefined,
  provider = 'ollama',
) {
  const addEphemeralMessage = vi.fn();
  const updateChat = vi.fn();
  const result = dispatchSlashCommand(
    'session-1',
    command,
    {
      autocomplete: {
        openModel: () => undefined,
        startSideChat,
        closeCommand: () => undefined,
        closeAll: () => undefined,
      },
    },
    {
      apiBase: 'http://127.0.0.1:1',
      chatState: { provider, agentSlug: 'station' } as never,
      agents: [] as never,
      updateChat: updateChat as never,
      addEphemeralMessage: addEphemeralMessage as never,
      queryClient: new QueryClient(),
      runSkillMutation: {
        mutateAsync: vi.fn().mockResolvedValue(undefined),
      } as never,
      readSkillDetail: (async () => null) as never,
    },
  );
  return { result, addEphemeralMessage, updateChat };
}

describe('/side', () => {
  // Claude and Codex chats forward a command Station does not have as a turn.
  // A side question must never be that turn: it would join the parent's
  // history, which is the thing a side chat exists to avoid.
  test.each(['ollama', 'claude', 'codex'])(
    'in a %s chat the question goes to the side chat action, exactly as typed, and nothing is sent in this chat',
    async (provider) => {
      const startSideChat = vi.fn<(question: string) => string | undefined>();
      const { result, addEphemeralMessage, updateChat } = run(
        "/side what's this   flag for?",
        startSideChat,
        provider,
      );
      // `true`: handled here. A string would be sent as this chat's message.
      await expect(result).resolves.toBe(true);
      expect(startSideChat).toHaveBeenCalledTimes(1);
      expect(startSideChat).toHaveBeenCalledWith("what's this   flag for?");
      expect(addEphemeralMessage).not.toHaveBeenCalled();
      // The line ran, so it leaves the composer.
      expect(updateChat).toHaveBeenCalledWith('session-1', { input: '' });
    },
  );

  test('/side with no text opens the side chat with no question', async () => {
    const startSideChat = vi.fn<(question: string) => string | undefined>();
    await expect(run('/side', startSideChat).result).resolves.toBe(true);
    await expect(run('/SIDE   ', startSideChat).result).resolves.toBe(true);
    expect(startSideChat.mock.calls).toEqual([[''], ['']]);
  });

  test('a side chat that cannot start says why and keeps the question in the composer', async () => {
    const { result, addEphemeralMessage, updateChat } = run(
      '/side why this approach?',
      () => 'No finished reply yet',
      'claude',
    );
    await expect(result).resolves.toBe(true);
    expect(addEphemeralMessage).toHaveBeenCalledWith('session-1', {
      role: 'system',
      content: '/side didn’t run. No finished reply yet.',
    });
    expect(updateChat).not.toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ input: '' }),
    );
  });

  test('a longer command that starts with side is not /side', async () => {
    const startSideChat = vi.fn<(question: string) => string | undefined>();
    await expect(
      run('/sidebar open', startSideChat, 'claude').result,
    ).resolves.toBe('/sidebar open');
    expect(startSideChat).not.toHaveBeenCalled();
  });

  // The preview off: no surface passes the action, and `/side` behaves as it
  // did before the preview existed.
  test('without the action a claude chat still forwards /side to its engine', async () => {
    await expect(
      run('/side quick question', undefined, 'claude').result,
    ).resolves.toBe('/side quick question');
  });

  test('without the action /side is an unknown command elsewhere, and an apostrophe is still an unclosed quote', async () => {
    const unknown = run('/side quick question', undefined);
    await expect(unknown.result).resolves.toBe(true);
    expect(unknown.addEphemeralMessage).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        content: expect.stringContaining(
          'Unknown command: /side quick question',
        ),
      }),
    );
    const unread = run("/side what's this", undefined);
    await expect(unread.result).resolves.toBe(true);
    expect(unread.addEphemeralMessage).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        content: expect.stringContaining("Could not read /side what's this"),
      }),
    );
  });
});
