// @vitest-environment jsdom

import { encodeTaskToolResultReference } from '@kontourai/station-contracts';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import {
  MutationCache,
  QueryClient,
  QueryClientProvider,
  type UseQueryResult,
} from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { _getApiBaseSnapshot, _setApiBase } from '../api-core';
import {
  type ClientCredential,
  getJson,
  StationRequestAuthorityError,
  setClientCredentialResolver,
} from '../client/http';
import type { QueryConfig } from '../query-core';
import {
  useCheckACPConnectionMutation,
  useCreateACPConnectionMutation,
  useDeleteACPConnectionMutation,
  useInstallACPConnectionRegistryEntryMutation,
  useReconnectACPConnectionMutation,
  useUpdateACPConnectionMutation,
} from '../query-domains/acpWorkspace';
import {
  useConfigQuery,
  useConnectAndMaterializeEngineMutation,
  useCreateAgentDetailedMutation,
  useDeleteAgentMutation,
  useMaterializeEngineAgentMutation,
  useUpdateConfigMutation,
} from '../query-domains/agentAdmin';
import {
  useAppHomeProfileQuery,
  useClearAppHomeProfileMutation,
  useCredentialUsageQuery,
  useDeleteAgentConnectionMutation,
  useEnrolmentQuery,
  useImportAppHomeSnapshotMutation,
  useSaveAgentConnectionMutation,
  useSmokeAgentConnectionMutation,
  useTestAgentConnectionMutation,
} from '../query-domains/workspaceConnections';
import {
  useApplyCredentialProfileMutation,
  useCredentialRecoveryQuery,
  useSetCredentialRecoveryAutomaticPolicyMutation,
} from '../query-domains/workspaceCredentialRecovery';
import { useAttachTaskToolResultReferenceMutation } from '../task-tool-results';

afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});
const scopeA = {
  apiBase: 'http://same-station.test',
  authorityKey: 'authority-a',
};
const scopeB = {
  apiBase: 'http://same-station.test',
  authorityKey: 'authority-b',
};
const canonicalLink = {
  id: 'link-a',
  sourceType: 'task',
  sourceId: 'task-a',
  targetType: 'tool_result',
  targetId: encodeTaskToolResultReference('session-a', 'event-a'),
  relationType: 'references_tool_result',
  source: 'user',
  confidence: 1,
  createdAt: '2026-08-26T00:00:00.000Z',
};
const available = () =>
  new Response(JSON.stringify({ success: true, data: canonicalLink }));

test('expected request authority is snapshotted before an asynchronous credential resolver', async () => {
  const expected = { ...scopeA };
  let release!: (value: ClientCredential) => void;
  setClientCredentialResolver(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(available());
  vi.stubGlobal('fetch', fetch);
  const pending = getJson(`${scopeA.apiBase}/api/tasks/task-a`, {
    requestScope: expected,
  }).then(
    () => 'published',
    () => 'withheld',
  );
  expected.authorityKey = scopeB.authorityKey;
  release({
    origin: scopeB.apiBase,
    requestAuthority: { ...scopeB, isCurrent: () => true },
  });
  expect(await pending).toBe('withheld');
  expect(fetch).not.toHaveBeenCalled();
});

test('a cloned scoped response cannot bypass the current-authority body guard', async () => {
  let current = true;
  setClientCredentialResolver(() => ({
    origin: scopeA.apiBase,
    requestAuthority: { ...scopeA, isCurrent: () => current },
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>().mockResolvedValue(available()),
  );
  const response = await getJson(`${scopeA.apiBase}/api/tasks/task-a`, {
    requestScope: scopeA,
  });
  const clone = response.clone();
  current = false;
  await expect(clone.json()).rejects.toThrow();
});

function delayedMutation(respond: () => Response) {
  let active = scopeA;
  setClientCredentialResolver(() => {
    const captured = active;
    return {
      origin: captured.apiBase,
      requestAuthority: { ...captured, isCurrent: () => active === captured },
    };
  });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async () => respond());
  vi.stubGlobal('fetch', fetch);
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const client = new QueryClient({
    mutationCache: new MutationCache({
      onMutate: async () => {
        entered();
        await blocked;
      },
    }),
  });
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
  return {
    client,
    wrapper,
    fetch,
    started,
    release,
    switchAccount: () => {
      active = scopeB;
    },
  };
}

test.each([
  'create',
  'delete',
  'enable',
  'registry',
  'binding',
  'native',
  'acp',
  'addCommand',
  'install',
  'check',
  'reconnect',
  'removeCommand',
  'removeNative',
  'verify',
  'refresh',
  'apply',
  'policy',
  'importAppHome',
  'clearAppHome',
] as const)(
  'Agent %s cannot resume under a different account on the same Station',
  async (action) => {
    const previous = _getApiBaseSnapshot();
    _setApiBase(scopeA.apiBase);
    const { client, wrapper, fetch, started, release, switchAccount } =
      delayedMutation(() =>
        Response.json({
          success: true,
          data: { id: 'claude', slug: 'writer' },
          agent: { data: { slug: 'writer' }, created: true },
        }),
      );
    try {
      const inventory =
        action === 'binding'
          ? ['config']
          : [
                'native',
                'apply',
                'policy',
                'removeNative',
                'verify',
                'refresh',
              ].includes(action)
            ? ['connections']
            : ['importAppHome', 'clearAppHome'].includes(action)
              ? ['connections', 'agent', 'claude', 'app-home']
              : ['agents'];
      client.setQueryData(inventory, []);
      const onSuccess = vi.fn();
      const observer = renderHook(
        (requestScope: typeof scopeA) => {
          const options = { requestScope, onSuccess };
          const create = useCreateAgentDetailedMutation(options);
          const remove = useDeleteAgentMutation(options);
          const enable = useMaterializeEngineAgentMutation(options);
          const registry = useConnectAndMaterializeEngineMutation(options);
          const binding = useUpdateConfigMutation(options);
          const native = useSaveAgentConnectionMutation(options);
          const acp = useUpdateACPConnectionMutation(options);
          const addCommand = useCreateACPConnectionMutation(options);
          const install = useInstallACPConnectionRegistryEntryMutation(options);
          const check = useCheckACPConnectionMutation(options);
          const reconnect = useReconnectACPConnectionMutation(options);
          const removeCommand = useDeleteACPConnectionMutation(options);
          const removeNative = useDeleteAgentConnectionMutation(options);
          const verify = useSmokeAgentConnectionMutation(options);
          const refresh = useTestAgentConnectionMutation(options);
          const apply = useApplyCredentialProfileMutation(options);
          const policy =
            useSetCredentialRecoveryAutomaticPolicyMutation(options);
          const importAppHome = useImportAppHomeSnapshotMutation(options);
          const clearAppHome = useClearAppHomeProfileMutation(options);
          return {
            importAppHome: () => importAppHome.mutateAsync({ id: 'claude' }),
            clearAppHome: () => clearAppHome.mutateAsync('claude'),
            apply: () =>
              apply.mutateAsync({ id: 'claude', ref: 'work', confirmed: true }),
            policy: () => policy.mutateAsync({ id: 'claude', automatic: true }),
            create: () => create.mutateAsync({ name: 'Writer' }),
            delete: () => remove.mutateAsync('writer'),
            enable: () => enable.mutateAsync('claude'),
            registry: () => registry.mutateAsync('kiro-cli'),
            binding: () =>
              binding.mutateAsync({
                builtinAgentEngineConnectionId: engineConnectionId('claude'),
              }),
            addCommand: () =>
              addCommand.mutateAsync({
                id: 'custom',
                command: 'fixture-engine',
              }),
            install: () =>
              install.mutateAsync({
                id: 'sample',
                confirmCommand: { command: 'fixture-engine', args: ['--acp'] },
              }),
            check: () => check.mutateAsync('custom'),
            reconnect: () => reconnect.mutateAsync('custom'),
            removeCommand: () => removeCommand.mutateAsync('custom'),
            removeNative: () =>
              removeNative.mutateAsync(engineConnectionId('claude')),
            verify: () =>
              verify.mutateAsync({
                id: engineConnectionId('claude'),
                confirmed: true,
              }),
            refresh: () => refresh.mutateAsync(engineConnectionId('claude')),
            acp: () =>
              acp.mutateAsync({ id: 'kiro-cli', updates: { enabled: true } }),
            native: () =>
              native.mutateAsync({
                connection: {
                  id: engineConnectionId('claude'),
                  kind: 'agent',
                  name: 'Claude Code',
                  type: 'claude',
                  enabled: true,
                  config: {},
                  status: 'ready',
                  capabilities: [],
                  prerequisites: [],
                  setup: { state: 'ready', detected: true, configured: true },
                },
              }),
          };
        },
        { wrapper, initialProps: scopeA },
      );
      const pending = observer.result.current[action]();
      await started;
      switchAccount();
      observer.rerender(scopeB);
      await act(async () => {
        release();
        await expect(pending).rejects.toBeInstanceOf(
          StationRequestAuthorityError,
        );
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(onSuccess).not.toHaveBeenCalled();
      expect(client.getQueryState(inventory)?.isInvalidated).toBe(false);
      await act(async () => {
        await observer.result.current[action]();
      });
      expect(fetch).toHaveBeenCalledOnce();
      expect(onSuccess).toHaveBeenCalledOnce();
      if (action === 'install') {
        expect(fetch.mock.calls[0][0]).toBe(
          'http://same-station.test/acp/registry/sample/install',
        );
        expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
          confirmCommand: { command: 'fixture-engine', args: ['--acp'] },
        });
      }
      if (action === 'importAppHome') {
        expect(fetch.mock.calls[0][0]).toBe(
          'http://same-station.test/api/connections/agent/claude/app-home/import',
        );
        expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
          includeCredentials: false,
        });
      }
      if (action === 'clearAppHome') {
        expect(fetch.mock.calls[0][0]).toBe(
          'http://same-station.test/api/connections/agent/claude/app-home',
        );
      }
      expect(client.getQueryState(inventory)?.isInvalidated).toBe(true);
      expect(fetch.mock.calls[0]?.[1]?.method).toBe(
        ['delete', 'removeCommand', 'removeNative', 'clearAppHome'].includes(
          action,
        )
          ? 'DELETE'
          : ['native', 'acp', 'policy', 'binding'].includes(action)
            ? 'PUT'
            : 'POST',
      );
    } finally {
      client.clear();
      _setApiBase(previous);
    }
  },
);

test('a failed engine probe refreshes the scoped engine list', async () => {
  const { client, wrapper, started, release } = delayedMutation(() =>
    Response.json({ success: false, error: 'Engine unavailable' }),
  );
  const key = ['connections', scopeA.apiBase, scopeA.authorityKey, 'engines'];
  try {
    client.setQueryData(key, []);
    const view = renderHook(
      () => useReconnectACPConnectionMutation({ requestScope: scopeA }),
      { wrapper },
    );
    const pending = view.result.current.mutateAsync('custom');
    await started;
    await act(async () => {
      release();
      await expect(pending).rejects.toThrow(/Engine unavailable/);
    });
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  } finally {
    client.clear();
  }
});

test('the picker cannot recover an old account’s engine from config after a refused read', async () => {
  const { wrapper, client, fetch, switchAccount } = delayedMutation(() =>
    Response.json({
      success: true,
      data: { builtinAgentEngineConnectionId: 'claude' },
    }),
  );
  try {
    const view = renderHook(
      (scope: typeof scopeA) =>
        useConfigQuery({
          readTarget: { targetApiBase: scope.apiBase, requestScope: scope },
          retry: false,
        }),
      { wrapper, initialProps: scopeA },
    );
    await waitFor(() =>
      expect(view.result.current.data?.builtinAgentEngineConnectionId).toBe(
        'claude',
      ),
    );
    fetch.mockResolvedValueOnce(
      Response.json({ success: false, error: 'denied' }, { status: 403 }),
    );
    switchAccount();
    view.rerender(scopeB);
    expect(view.result.current.data).toBeUndefined();
    await waitFor(() => expect(view.result.current.isError).toBe(true));
    expect(
      client.getQueryData(['config', scopeB.apiBase, scopeB.authorityKey]),
    ).toBeUndefined();
    expect(
      client.getQueryData(['config', scopeA.apiBase, scopeA.authorityKey]),
    ).toEqual({ builtinAgentEngineConnectionId: 'claude' });
  } finally {
    client.clear();
  }
});

const accountReads: [
  subject: string,
  path: string,
  first: object,
  second: object,
  useRead: (config: QueryConfig<unknown>) => UseQueryResult<unknown>,
  /** The part of the answer the hook returns, when it is not all of it. */
  returned?: (answer: object) => unknown,
][] = [
  [
    'recovery permissions and account names',
    '/api/connections/agent/claude/credential-recovery',
    { profiles: [{ ref: 'first' }] },
    { profiles: [{ ref: 'second' }] },
    (config) => useCredentialRecoveryQuery('claude', config),
  ],
  [
    'app-home profile details',
    '/api/connections/agent/claude/app-home',
    { profileDir: '/fixture/first', exists: true, authState: 'authenticated' },
    { profileDir: '/fixture/second', exists: false, authState: 'unknown' },
    (config) => useAppHomeProfileQuery('claude', config),
  ],
  [
    'profile sign-in details',
    '/api/connections/agent/claude/enrolment/work',
    { authState: 'authenticated', detail: 'first@example.test' },
    { authState: 'unauthenticated' },
    (config) => useEnrolmentQuery('claude', 'work', config),
  ],
  [
    'account allowances',
    '/api/connections/agent/claude/credential-usage',
    { credentials: [{ ref: null, label: 'First account' }] },
    { credentials: [{ ref: null, label: 'Second account' }] },
    (config) => useCredentialUsageQuery('claude', config),
    (answer) => (answer as { credentials: unknown }).credentials,
  ],
];

function renderAccountRead(
  useRead: (typeof accountReads)[number][4],
  wrapper: ReturnType<typeof delayedMutation>['wrapper'],
) {
  return renderHook(
    (scope: typeof scopeA) =>
      useRead({
        readTarget: { targetApiBase: scope.apiBase, requestScope: scope },
        retry: false,
      }),
    { wrapper, initialProps: scopeA },
  );
}

test.each(accountReads)(
  '%s follow the signed-in account even at the same URL',
  async (_subject, path, first, second, useRead, returned = (all) => all) => {
    const previous = _getApiBaseSnapshot();
    // The selected Station differs, so only the read target names this URL.
    _setApiBase('http://selected-station.test');
    const { wrapper, client, fetch, switchAccount } = delayedMutation(() =>
      Response.json({ success: true, data: first }),
    );
    try {
      const view = renderAccountRead(useRead, wrapper);
      await waitFor(() =>
        expect(view.result.current.data).toEqual(returned(first)),
      );
      fetch.mockResolvedValueOnce(
        Response.json(
          { success: false, error: 'access denied' },
          { status: 403 },
        ),
      );
      switchAccount();
      view.rerender(scopeB);
      expect(view.result.current.data).toBeUndefined();
      await waitFor(() => expect(view.result.current.isError).toBe(true));
      expect(view.result.current.data).toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(2);

      fetch.mockResolvedValueOnce(
        Response.json({ success: true, data: second }),
      );
      await act(async () => {
        await view.result.current.refetch();
      });
      await waitFor(() =>
        expect(view.result.current.data).toEqual(returned(second)),
      );
      expect(fetch.mock.calls.map(([url]) => url)).toEqual(
        Array(3).fill(`${scopeB.apiBase}${path}`),
      );
      view.unmount();
    } finally {
      client.clear();
      _setApiBase(previous);
    }
  },
);

test.each(accountReads)(
  '%s cannot be re-read for the previous account after sign-in changes',
  async (_subject, _path, first, second, useRead, returned = (all) => all) => {
    const previous = _getApiBaseSnapshot();
    _setApiBase(scopeA.apiBase);
    const { wrapper, client, fetch, switchAccount } = delayedMutation(() =>
      Response.json({ success: true, data: first }),
    );
    try {
      const view = renderAccountRead(useRead, wrapper);
      await waitFor(() =>
        expect(view.result.current.data).toEqual(returned(first)),
      );
      expect(fetch).toHaveBeenCalledOnce();
      fetch.mockResolvedValue(Response.json({ success: true, data: second }));
      switchAccount();
      let refused!: Awaited<ReturnType<typeof view.result.current.refetch>>;
      await act(async () => {
        refused = await view.result.current.refetch();
      });
      expect(refused.error).toBeInstanceOf(StationRequestAuthorityError);
      expect(refused.data).toEqual(returned(first));
      expect(fetch).toHaveBeenCalledOnce();
      view.unmount();
    } finally {
      client.clear();
      _setApiBase(previous);
    }
  },
);

test.each(['import', 'clear'] as const)(
  'a completed app-home %s refreshes the mounted app-home read for that account',
  async (action) => {
    const previous = _getApiBaseSnapshot();
    _setApiBase(scopeA.apiBase);
    const { wrapper, client, fetch, release } = delayedMutation(available);
    const onSuccess = vi.fn();
    let exists = action === 'clear';
    fetch.mockImplementation(async (_url, init) => {
      if (init?.method === 'POST' || init?.method === 'DELETE') {
        exists = init.method === 'POST';
        return Response.json({ success: true, data: {} });
      }
      return Response.json({ success: true, data: { exists } });
    });
    release();
    try {
      const view = renderHook(
        () => {
          const options = { requestScope: scopeA, onSuccess };
          const importAppHome = useImportAppHomeSnapshotMutation(options);
          const clearAppHome = useClearAppHomeProfileMutation(options);
          return {
            read: useAppHomeProfileQuery('claude', {
              readTarget: {
                targetApiBase: scopeA.apiBase,
                requestScope: scopeA,
              },
              retry: false,
            }),
            import: () => importAppHome.mutateAsync({ id: 'claude' }),
            clear: () => clearAppHome.mutateAsync('claude'),
          };
        },
        { wrapper },
      );
      await waitFor(() =>
        expect(view.result.current.read.data?.exists).toBe(action === 'clear'),
      );
      await act(async () => {
        await view.result.current[action]();
      });
      await waitFor(() =>
        expect(view.result.current.read.data?.exists).toBe(action === 'import'),
      );
      expect(onSuccess).toHaveBeenCalledOnce();
      expect(fetch).toHaveBeenCalledTimes(3);
      view.unmount();
    } finally {
      client.clear();
      _setApiBase(previous);
    }
  },
);

test('a global mutation scheduling delay cannot rebind an invocation or its callbacks to a later scope', async () => {
  const { client, wrapper, fetch, started, release, switchAccount } =
    delayedMutation(available);
  const oldError = vi.fn();
  const newError = vi.fn();
  const oldSuccess = vi.fn();
  const newSuccess = vi.fn();
  const observer = renderHook(
    ({ requestScope, onError, onSuccess }) =>
      useAttachTaskToolResultReferenceMutation({
        requestScope,
        onError,
        onSuccess,
      }),
    {
      wrapper,
      initialProps: {
        requestScope: scopeA,
        onError: oldError,
        onSuccess: oldSuccess,
      },
    },
  );
  let pending!: Promise<string>;
  await act(async () => {
    pending = observer.result.current
      .mutateAsync({
        taskId: 'task-a',
        sessionId: 'session-a',
        eventId: 'event-a',
      })
      .then(
        () => 'published',
        () => 'withheld',
      );
    await started;
  });
  switchAccount();
  observer.rerender({
    requestScope: scopeB,
    onError: newError,
    onSuccess: newSuccess,
  });
  await act(async () => {
    release();
    await pending;
  });
  expect(await pending).toBe('withheld');
  expect(fetch).not.toHaveBeenCalled();
  expect(newSuccess).not.toHaveBeenCalled();
  expect(newError).not.toHaveBeenCalled();
  expect(oldSuccess).not.toHaveBeenCalled();
  expect(oldError).toHaveBeenCalledOnce();
  observer.unmount();
  client.clear();
});
