import { describe, expect, test, vi } from 'vitest';
import '../builtins';
import '../tools';
import { getCommand } from '../registry';

/**
 * A failed read says what it could not load, in the one voice
 * ("Couldn't load {thing}"), then the reason Station can give. It never opens
 * with "Error:" or prints the raw error object.
 */
function context(overrides: Record<string, unknown> = {}) {
  const addEphemeralMessage = vi.fn();
  return {
    addEphemeralMessage,
    context: {
      sessionId: 'session-1',
      chatState: { agentSlug: 'station', sessionAutoApprove: [] },
      agent: { slug: 'station' },
      args: [],
      apiBase: 'http://127.0.0.1:1',
      bindingStatus: {
        capabilityState: { mcp: true, tool_execution: true },
      },
      updateChat: vi.fn(),
      addEphemeralMessage,
      queryClient: {
        fetchQuery: vi.fn().mockRejectedValue(new Error('the read failed')),
      },
      sendMessage: vi.fn(),
      autocomplete: {
        openModel: vi.fn(),
        closeCommand: vi.fn(),
        closeAll: vi.fn(),
      },
      ...overrides,
    },
  };
}

describe('/mcp and /tools when the read fails', () => {
  test.each([
    ['mcp', "Couldn't load MCP servers."],
    ['tools', "Couldn't load tools."],
  ])('/%s opens with "%s", with no Error: prefix', async (name, opening) => {
    const handler = getCommand(name);
    expect(handler, `/${name} is not registered`).toBeDefined();
    const { context: ctx, addEphemeralMessage } = context();
    await handler?.(ctx as never);

    expect(addEphemeralMessage).toHaveBeenCalledOnce();
    const message = addEphemeralMessage.mock.calls[0]?.[1] as {
      content: string;
    };
    expect(message.content.startsWith(opening)).toBe(true);
    expect(message.content).not.toMatch(/^Error:/);
    expect(message.content).not.toContain('[object');
    // The reason follows the opening sentence.
    expect(message.content.length).toBeGreaterThan(opening.length + 1);
  });
});
