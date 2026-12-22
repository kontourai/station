// @vitest-environment jsdom
/**
 * The sign-in sheet reads the engine's accounts itself, with the real SDK
 * query. A row beside it may already have cached an answer (the query is shared,
 * and fresh for 30 seconds), but the terminal command is for the account the
 * sheet has just read: a cached positive is not a read, and a read that fails
 * hides the command rather than leaving the cached one on screen.
 */

import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

const scope = {
  apiBase: 'https://sheet.example.test',
  authorityKey: 'sheet-cache-test',
  isCurrent: () => true,
};
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('../../../platform/openExternalLink', () => ({
  openExternalLink: async () => undefined,
}));

import { EngineAccountSignInSheet } from '../EngineAccountSignInSheet';

afterEach(() => {
  setClientCredentialResolver(undefined);
});

const ACCOUNTS = {
  engine: 'claude',
  activeProfileRef: null,
  allowed: { signIn: true },
  accounts: [
    {
      ref: null,
      label: 'Default account',
      authState: 'unauthenticated',
      // Station cannot start this login itself, so the command is the way.
      login: 'unavailable',
      terminalSignIn: true,
    },
  ],
};

function mount(
  answer: () => Response | Promise<Response>,
  /** How long before the sheet opened the row's cached answer was read (0: the same millisecond). */
  cachedAgoMs = 60_000,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  // What a row beside the sheet read a minute ago.
  client.setQueryData(
    [
      'engine-accounts',
      scope.apiBase,
      scope.authorityKey,
      'claude',
      'accounts',
      null,
    ],
    ACCOUNTS,
    { updatedAt: Date.now() - cachedAgoMs },
  );
  const reads = vi.fn();
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport: async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith('/accounts')) {
        reads();
        return answer();
      }
      return new Response(
        JSON.stringify({ success: true, data: { login: null } }),
        {
          headers: { 'Content-Type': 'application/json' },
        },
      );
    },
  }));
  render(
    <QueryClientProvider client={client}>
      <EngineAccountSignInSheet
        engineId="claude"
        engineName="Claude Code"
        command="claude auth login"
        hostName="Studio Mac"
        messageKept={false}
        onClose={() => undefined}
        onSignedIn={() => undefined}
      />
    </QueryClientProvider>,
  );
  return { reads };
}

test.each([
  ['a minute before the sheet opened', 60_000],
  ['the same millisecond the sheet opened', 0],
])(
  'a cached positive (read %s) is read again before the command shows, and a failing read hides it',
  async (_when, cachedAgoMs) => {
    let answer: (response: Response) => void = () => undefined;
    const { reads } = mount(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
      cachedAgoMs,
    );

    // While the read is on its way the row's cached answer is not enough.
    await waitFor(() => expect(reads).toHaveBeenCalled());
    expect(screen.queryByText('claude auth login')).toBeNull();
    expect(screen.queryByText(/Prefer your own terminal/)).toBeNull();
    await act(async () => {
      answer(
        new Response(JSON.stringify({ success: false }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    // The cached answer says the command reaches the account; the sheet reads
    // again and the read fails: no command, and the reason is shown.
    await screen.findByText(/Station could not check Claude Code’s sign-in/);
    expect(reads).toHaveBeenCalled();
    expect(screen.queryByText('claude auth login')).toBeNull();
    expect(screen.queryByText(/Prefer your own terminal/)).toBeNull();
  },
);

test('the command shows once a read made since the sheet opened says it reaches the account', async () => {
  mount(
    () =>
      new Response(JSON.stringify({ success: true, data: ACCOUNTS }), {
        headers: { 'Content-Type': 'application/json' },
      }),
  );
  await waitFor(() =>
    expect(screen.getByText('claude auth login')).toBeTruthy(),
  );
});

test.each([null, 'work'])(
  'a double mount only starts a default login when it is the active account (%s)',
  async (activeProfileRef) => {
    const onNamedAccount = vi.fn();
    const onSignedIn = vi.fn();
    const starts: string[] = [];
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    setClientCredentialResolver(() => ({
      origin: scope.apiBase,
      requestAuthority: scope,
      transport: async (url, init) => {
        const u = new URL(String(url));
        const reply = (data: unknown) =>
          new Response(JSON.stringify({ success: true, data }), {
            headers: { 'Content-Type': 'application/json' },
          });
        if (u.pathname.endsWith('/accounts'))
          return reply({
            ...ACCOUNTS,
            activeProfileRef,
            accounts: [{ ...ACCOUNTS.accounts[0], login: 'browser-code' }],
          });
        if (u.pathname.endsWith('/account-login')) {
          if (init?.method === 'POST') {
            starts.push(String(init.body));
            return reply({ login: null, attempt: 'yours' });
          }
          return reply({ login: null });
        }
        return new Response('{}', { status: 404 });
      },
    }));
    render(
      <StrictMode>
        <QueryClientProvider client={client}>
          <EngineAccountSignInSheet
            engineId="claude"
            engineName="Claude Code"
            command="claude auth login"
            hostName="Studio Mac"
            messageKept={false}
            onClose={() => undefined}
            onNamedAccount={onNamedAccount}
            onSignedIn={onSignedIn}
          />
        </QueryClientProvider>
      </StrictMode>,
    );
    if (activeProfileRef) {
      await waitFor(() => expect(onNamedAccount).toHaveBeenCalledTimes(1));
      expect(starts).toHaveLength(0);
      expect(onSignedIn).not.toHaveBeenCalled();
      expect(screen.queryByText('claude auth login')).toBeNull();
      return;
    }
    await waitFor(() => expect(starts).toHaveLength(1));
    expect(onNamedAccount).not.toHaveBeenCalled();
    expect(starts[0]).toContain('attemptId');
  },
);
