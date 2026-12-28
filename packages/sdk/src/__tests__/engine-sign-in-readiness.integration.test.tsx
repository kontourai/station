/** @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { _setApiBase } from '../api-core';
import { setClientCredentialResolver } from '../client/http';
import {
  useEngineCredentialMutation,
  useEngineHostAuthLoginQuery,
  useEngineHostAuthSignOutMutation,
  useEngineSignInAttemptQuery,
  useEngineSignInCheckMutation,
  useEngineSignInMutation,
  useEngineSignInQuery,
} from '../engine-sign-in';
import { useAgentsQuery } from '../query-domains/agentAdmin';
import { useEngineConnectionsQuery } from '../query-domains/workspaceConnections';

afterEach(() => {
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
});

let client = new QueryClient();
function Wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const API = 'https://station.example.test';
const scope = { apiBase: API, authorityKey: 'sign-in-readiness' };

/** The Claude Code connection as `/api/connections/agents` serves it. */
function claudeConnection(signedIn: boolean) {
  return {
    id: 'claude',
    kind: 'agent',
    type: 'claude',
    name: 'Claude Code',
    status: signedIn ? 'ready' : 'missing_prerequisites',
    enabled: true,
    capabilities: ['agent-runtime'],
    config: {},
    setup: { state: 'ready', detected: true, configured: true },
    prerequisites: [
      {
        id: 'claude-auth',
        name: 'Claude Code login',
        description: signedIn
          ? 'Claude Code CLI credentials are present on this Station.'
          : 'Claude Code CLI is not authenticated.',
        status: signedIn ? 'installed' : 'missing',
        category: 'required',
        installGuide: { steps: ['Sign in to Claude Code'] },
      },
    ],
  };
}

const attempt = (state: 'running' | 'succeeded') => ({
  id: 'attempt-1',
  methodId: 'claude-login',
  kind: 'terminal',
  state,
  startedAt: '2026-11-23T00:00:00.000Z',
});

test('a sign-in this client sees finish re-reads the engine connections without a remount', async () => {
  _setApiBase(API);
  setClientCredentialResolver(() => ({
    origin: API,
    requestAuthority: { ...scope, isCurrent: () => true },
  }));
  let signedIn = false;
  let attemptState: 'running' | 'succeeded' = 'running';
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/api/connections/agents'))
      return Response.json({
        success: true,
        data: [claudeConnection(signedIn)],
      });
    if (url.endsWith('/acp/connections/claude/sign-in/attempt'))
      return Response.json({ success: true, data: attempt(attemptState) });
    return Response.json(
      { success: false, error: `unexpected ${url}` },
      { status: 404 },
    );
  });
  vi.stubGlobal('fetch', fetchMock);
  // The engines read keeps its data for minutes; only the sign-in's own
  // refresh can bring the new sign-in state in.
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 5 * 60_000 } },
  });
  const view = renderHook(
    () => ({
      engines: useEngineConnectionsQuery(),
      attempt: useEngineSignInAttemptQuery('claude', scope, true),
    }),
    { wrapper: Wrapper },
  );
  const authStatus = () =>
    view.result.current.engines.data?.[0]?.prerequisites.find(
      (prerequisite) => prerequisite.id === 'claude-auth',
    )?.status;
  try {
    await waitFor(() => expect(authStatus()).toBe('missing'));
    await waitFor(() =>
      expect(
        view.result.current.attempt.data?.state,
        String(view.result.current.attempt.error),
      ).toBe('running'),
    );
    // The person approves the sign-in; the attempt's next poll says so.
    signedIn = true;
    attemptState = 'succeeded';
    await waitFor(() => expect(authStatus()).toBe('installed'), {
      timeout: 5_000,
    });
  } finally {
    view.unmount();
    client.clear();
  }
});

/** A stubbed Station: the engines read, plus the given sign-in routes. */
function station(routes: Record<string, () => unknown>) {
  const state = { signedIn: false };
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/api/connections/agents'))
      return Response.json({
        success: true,
        data: [claudeConnection(state.signedIn)],
      });
    for (const [suffix, answer] of Object.entries(routes))
      if (url.endsWith(suffix))
        return Response.json({ success: true, data: await answer() });
    return Response.json(
      { success: false, error: `unexpected ${url}` },
      { status: 404 },
    );
  });
  vi.stubGlobal('fetch', fetchMock);
  _setApiBase(API);
  setClientCredentialResolver(() => ({
    origin: API,
    requestAuthority: { ...scope, isCurrent: () => true },
  }));
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 5 * 60_000 } },
  });
  return state;
}

function view(state: 'authenticated' | 'unauthenticated') {
  return {
    connectionId: 'claude',
    engineName: 'Claude Code',
    status: {
      state,
      source: 'status-command',
      observedAt: '2026-11-23T00:00:00.000Z',
      checkable: true,
    },
    credentials: [],
    allowed: { signIn: true, terminal: true },
  };
}

test('a confirmed action supersedes earlier reads and checks for the cache and their callers', async () => {
  let release!: () => void;
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  const oldView = {
    ...view('authenticated'),
    connectionId: 'kiro',
    engineName: 'Kiro CLI',
  };
  const read = vi.fn(async () => oldView);
  const delayedView = vi.fn(async () => {
    await slow;
    return oldView;
  });
  const readAttempt = vi.fn(async () => {
    await slow;
    return null;
  });
  station({
    '/sign-in': read,
    '/sign-in/check': delayedView,
    '/sign-in/attempt': readAttempt,
    '/sign-in/start': () => ({
      ...attempt('succeeded'),
      methodId: 'station:cli-sign-out',
      operation: 'sign-out',
    }),
  });
  const hook = renderHook(
    () => ({
      view: useEngineSignInQuery('kiro', scope, true),
      attempt: useEngineSignInAttemptQuery('kiro', scope, false),
      check: useEngineSignInCheckMutation('kiro', scope),
      action: useEngineSignInMutation('kiro', scope),
    }),
    { wrapper: Wrapper },
  );
  const key = ['engine-sign-in', API, scope.authorityKey, 'kiro'];
  const confirmed = { status: { state: 'unauthenticated' } };
  try {
    await waitFor(() => expect(hook.result.current.view.data).toEqual(oldView));
    read.mockImplementationOnce(delayedView);
    const earlierView = hook.result.current.view.refetch({
      throwOnError: true,
    });
    const earlierCheck = hook.result.current.check.mutateAsync();
    const earlierAttempt = hook.result.current.attempt.refetch({
      throwOnError: true,
    });
    await waitFor(() => {
      expect(delayedView).toHaveBeenCalledTimes(2);
      expect(readAttempt).toHaveBeenCalledOnce();
    });
    const result = await act(() =>
      hook.result.current.action.mutateAsync({
        kind: 'sign-out',
        methodId: 'station:cli-sign-out',
      }),
    );
    expect(client.getQueryData([...key, 'view'])).toMatchObject(confirmed);
    release();
    expect((await earlierView).data).toMatchObject(confirmed);
    expect(await earlierCheck).toMatchObject(confirmed);
    expect((await earlierAttempt).data).toEqual(result);
    expect(client.getQueryData([...key, 'attempt'])).toEqual(result);
    expect(client.getQueryData([...key, 'view'])).toMatchObject(confirmed);
    // A later independent check can still see a change outside Station.
    expect(await hook.result.current.check.mutateAsync()).toEqual(oldView);
    expect(client.getQueryData([...key, 'view'])).toEqual(oldView);
  } finally {
    release();
    hook.unmount();
    client.clear();
  }
});

test('a cancelled read without a replacement remains cancelled', async () => {
  let release!: () => void;
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  const read = vi.fn(async () => {
    await slow;
    return {
      ...view('authenticated'),
      connectionId: 'kiro',
      engineName: 'Kiro CLI',
    };
  });
  station({ '/sign-in': read });
  const hook = renderHook(() => useEngineSignInQuery('kiro', scope, false), {
    wrapper: Wrapper,
  });
  const key = ['engine-sign-in', API, scope.authorityKey, 'kiro', 'view'];
  try {
    const waiting = hook.result.current.refetch({ throwOnError: true });
    const cancelled = expect(waiting).rejects.toThrow('CancelledError');
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    await client.cancelQueries({ queryKey: key });
    await cancelled;
    expect(client.getQueryData(key)).toBeUndefined();
  } finally {
    release();
    hook.unmount();
    client.clear();
  }
});

test('a sign-in check that answers authenticated re-reads the engine connections', async () => {
  const stationState = station({
    '/acp/connections/claude/sign-in/check': () =>
      view(stationState.signedIn ? 'authenticated' : 'unauthenticated'),
  });
  const hook = renderHook(
    () => ({
      engines: useEngineConnectionsQuery(),
      check: useEngineSignInCheckMutation('claude', scope),
    }),
    { wrapper: Wrapper },
  );
  const authStatus = () =>
    hook.result.current.engines.data?.[0]?.prerequisites.find(
      (prerequisite) => prerequisite.id === 'claude-auth',
    )?.status;
  try {
    await waitFor(() => expect(authStatus()).toBe('missing'));
    // The person signed in in a terminal; Check sign-in sees it.
    stationState.signedIn = true;
    await act(() => hook.result.current.check.mutateAsync());
    await waitFor(() => expect(authStatus()).toBe('installed'));
  } finally {
    hook.unmount();
    client.clear();
  }
});

test('a Station-run sign-in that completes re-reads the engine connections', async () => {
  let phase: 'awaiting-approval' | 'completed' = 'awaiting-approval';
  const stationState = station({
    '/acp/connections/claude/host-auth/login': () => ({
      kind: 'openai.chatgpt-auth-tokens',
      phase,
      startedAt: '2026-11-23T00:00:00.000Z',
      expiresAt: '2026-11-23T00:15:00.000Z',
    }),
  });
  const hook = renderHook(
    () => ({
      engines: useEngineConnectionsQuery(),
      login: useEngineHostAuthLoginQuery('claude', scope, true),
    }),
    { wrapper: Wrapper },
  );
  const authStatus = () =>
    hook.result.current.engines.data?.[0]?.prerequisites.find(
      (prerequisite) => prerequisite.id === 'claude-auth',
    )?.status;
  try {
    await waitFor(() => expect(authStatus()).toBe('missing'));
    await waitFor(() =>
      expect(hook.result.current.login.data?.phase).toBe('awaiting-approval'),
    );
    // The person approves on the provider's page; the next poll completes.
    stationState.signedIn = true;
    phase = 'completed';
    await waitFor(() => expect(authStatus()).toBe('installed'), {
      timeout: 5_000,
    });
  } finally {
    hook.unmount();
    client.clear();
  }
});

const claudeAgent = (state: object) => ({
  slug: 'claude',
  name: 'Claude Code',
  execution: { agentConnectionId: 'claude' },
  ...state,
});
const signOut = (state: 'running' | 'succeeded') => ({
  ...attempt(state),
  operation: 'sign-out',
});

test.each([
  [
    'signing out of Station’s own sign-in',
    { '/acp/connections/claude/host-auth/sign-out': () => signedOutView() },
    () => {
      const change = useEngineHostAuthSignOutMutation('claude', scope);
      return () => change.mutate();
    },
  ],
  [
    'removing its key',
    { '/acp/connections/claude/credentials/KEY': () => signedOutView() },
    () => {
      const change = useEngineCredentialMutation('claude', scope);
      return () => change.mutate({ name: 'KEY', value: null });
    },
  ],
  [
    'a sign-out this client sees finish',
    {
      '/acp/connections/claude/sign-in/start': () => signOut('running'),
      '/acp/connections/claude/sign-in/attempt': () => signOut('succeeded'),
    },
    () => {
      const change = useEngineSignInMutation('claude', scope);
      useEngineSignInAttemptQuery('claude', scope, change.isSuccess);
      return () => change.mutate({ kind: 'sign-out', methodId: 'claude-out' });
    },
  ],
])(
  'after %s the engine’s Agents are never shown as ready again',
  async (_what, routes: Record<string, () => unknown>, useChange) => {
    const state = station({
      ...routes,
      '/api/agents': async () => {
        // Slow enough for the page to be drawn before the new answer.
        if (!state.signedIn) await new Promise((r) => setTimeout(r, 100));
        return [
          claudeAgent(
            state.signedIn
              ? { available: true }
              : { available: false, unavailableReason: 'Signed out.' },
          ),
          { slug: 'codex', name: 'Codex', available: true },
        ];
      },
    });
    state.signedIn = true;
    const seen: string[] = [];
    const hook = renderHook(
      () => {
        const agents = useAgentsQuery().data;
        const claude = agents?.find(({ slug }) => slug === 'claude');
        if (claude)
          seen.push(
            claude.readiness ?? (claude.available ? 'ready' : 'refused'),
          );
        return { agents, change: useChange() };
      },
      { wrapper: Wrapper },
    );
    try {
      await waitFor(() => expect(seen[seen.length - 1]).toBe('ready'));
      state.signedIn = false;
      act(() => hook.result.current.change());
      await waitFor(() => expect(seen).toContain('checking'), {
        timeout: 5_000,
      });
      await waitFor(() => expect(seen[seen.length - 1]).toBe('refused'));
      const after = seen.slice(seen.indexOf('checking'));
      expect(after).not.toContain('ready');
      // Another engine's Agent keeps what it was.
      expect(hook.result.current.agents?.[1]).toMatchObject({
        slug: 'codex',
        available: true,
      });
    } finally {
      hook.unmount();
      client.clear();
    }
  },
);

function signedOutView() {
  return view('unauthenticated');
}
