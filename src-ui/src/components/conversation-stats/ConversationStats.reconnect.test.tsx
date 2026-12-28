// @vitest-environment jsdom

import type { EngineCommandOutcome } from '@kontourai/station-contracts/engine-commands';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  ChatDetailsToolServers,
  engineMcpReconnectNotice,
} from '../chat-dock/ChatDetailsSetup';

const mutateAsync = vi.hoisted(() => vi.fn());

const scope = {
  apiBase: 'http://station.test',
  authorityKey: 'reader',
  isCurrent: () => true,
};

vi.mock('@kontourai/station-sdk', async (load) => ({
  ...(await load<typeof import('@kontourai/station-sdk')>()),
  reconnectOrchestrationEngineMcpServer: mutateAsync,
}));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
// A reconnect's outcome is a toast, not a line in Details.
const showToast = vi.hoisted(() => vi.fn());
vi.mock('../../contexts/ToastContext', () => ({
  useToast: () => ({ showToast }),
}));
const toastText = () => showToast.mock.calls.at(-1)?.[0];

const SERVERS = [
  {
    name: 'docs',
    state: 'needs-auth' as const,
    scope: 'engine-config' as const,
  },
  { name: 'tracker', state: 'failed' as const, scope: 'session' as const },
];

function panel(
  executionThreadId?: string,
  engineMcpReconnect = true,
  canMutate = true,
) {
  return (
    <ChatDetailsToolServers
      sessionId={executionThreadId}
      servers={SERVERS}
      canReconnect={engineMcpReconnect ? true : undefined}
      canMutate={canMutate}
    />
  );
}

afterEach(() => {
  cleanup();
  mutateAsync.mockReset();
});

describe('Chat Details tool servers', () => {
  test('Sign in asks the Session’s engine to start the sign-in and says what came of it', async () => {
    mutateAsync.mockResolvedValue({ kind: 'answered', success: true });
    const view = render(panel('thread-live'));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in: docs' }),
    );
    expect(mutateAsync).toHaveBeenCalledWith({
      apiBase: scope.apiBase,
      requestScope: scope,
      threadId: 'thread-live',
      serverName: 'docs',
      startOAuth: true,
    });
    await waitFor(() =>
      expect(toastText()).toBe(
        'Asked the engine to sign in to docs. Its sign-in link appears in the chat.',
      ),
    );
    view.unmount();
    render(panel('thread-live'));
    expect(screen.queryByText(/Its sign-in link appears/)).toBeNull();
  });

  test('an engine error text containing https:// renders as text, with no link', () => {
    const url = 'https://sign-in.example.test/oauth?state=abc';
    const view = render(
      <ChatDetailsToolServers
        sessionId="thread-live"
        servers={[
          {
            name: 'docs',
            state: 'failed',
            scope: 'engine-config',
            error: `Sign-in expired. Visit ${url} to continue.`,
          },
        ]}
        canReconnect
        canMutate
      />,
    );
    expect(view.container.textContent).toContain(url);
    expect(view.container.querySelector('a')).toBeNull();
  });

  test('a read-only chat shows server state without an action', () => {
    render(panel('thread-live', true, false));
    expect(screen.getByText('Sign in')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /Sign in|Reconnect/ }),
    ).toBeNull();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  test('Reconnect sends no sign-in, and an engine refusal is shown as the engine said it', async () => {
    mutateAsync.mockResolvedValue({
      kind: 'answered',
      success: false,
      text: 'Server tracker is not configured',
    });
    render(panel('thread-live'));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Reconnect: tracker' }),
    );
    expect(mutateAsync).toHaveBeenCalledWith({
      apiBase: scope.apiBase,
      requestScope: scope,
      threadId: 'thread-live',
      serverName: 'tracker',
      startOAuth: false,
    });
    await waitFor(() =>
      expect(toastText()).toBe('Server tracker is not configured'),
    );
  });

  test('a failed request is said, not swallowed', async () => {
    mutateAsync.mockRejectedValue(new Error('Session not live'));
    render(panel('thread-live'));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in: docs' }),
    );
    await waitFor(() => expect(toastText()).toBe('Couldn’t reconnect docs.'));
    // A refusal offers the next step beside it, in the notice.
    expect(showToast.mock.calls.at(-1)?.[3]?.[0]?.label).toBe('Try again');
    // The button is usable again once the request settled.
    expect(
      (
        screen.getByRole('button', {
          name: 'Sign in: docs',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  test('with no live Session to command, the panel offers no action', async () => {
    render(panel());
    expect(
      await screen.findByRole('region', { name: 'Tool servers' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /Sign in:|Reconnect:/ }),
    ).toBeNull();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  test('a live Session whose engine cannot reconnect (Codex) gets no action', async () => {
    render(panel('thread-live', false));
    expect(
      await screen.findByRole('region', { name: 'Tool servers' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /Sign in:|Reconnect:/ }),
    ).toBeNull();
  });

  test.each<[EngineCommandOutcome, string]>([
    [{ kind: 'not-declared' }, "This engine can't reconnect its MCP servers."],
    [
      { kind: 'unsupported' },
      "This Station can't reconnect an engine's MCP servers. Updating Station may add it.",
    ],
    [{ kind: 'failed', message: 'boom' }, 'boom'],
    [{ kind: 'answered', success: false }, 'docs did not reconnect.'],
  ])('outcome %j reads %s', (outcome, text) => {
    expect(engineMcpReconnectNotice('docs', false, outcome)).toBe(text);
  });
});
