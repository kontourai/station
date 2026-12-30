// @vitest-environment jsdom

import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const reactQueryMocks = vi.hoisted(() => ({
  invalidateQueries: vi.fn(),
  useMutation: vi.fn((options) => options),
  useQuery: vi.fn(),
}));

// station#3172 — pass through every REAL export via `importOriginal()` and
// override only what this file's hooks actually exercise. A plain-object
// factory that lists just `hashKey`/`useMutation`/`useQuery`/`useQueryClient`
// is missing `keepPreviousData`, which `query-core.ts`'s `useApiQuery` also
// imports from this module. That's silent today only because
// `useApiQuery` reads it behind `config?.keepPreviousData ? keepPreviousData
// : undefined` — none of the hooks this file exercises pass
// `keepPreviousData: true`, so the ternary's true branch, and the missing
// binding, is never reached. Vitest's own mock-module proxy throws
// (`[vitest] No "keepPreviousData" export is defined on the
// "@tanstack/react-query" mock...`) the moment code DOES read a name the
// factory omitted — which would surface as a confusing import error in
// whatever test first sets that flag, not as "your mock is incomplete".
// `importOriginal()` closes the whole class, not just this one binding.
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...actual,
    hashKey: (key: unknown) => JSON.stringify(key),
    useMutation: reactQueryMocks.useMutation,
    useQuery: reactQueryMocks.useQuery,
    useQueryClient: vi.fn(() => ({
      invalidateQueries: reactQueryMocks.invalidateQueries,
      getQueryDefaults: vi.fn(() => undefined),
    })),
  };
});

vi.mock('../api', () => ({
  _getApiBase: vi.fn().mockResolvedValue('http://example.test'),
}));

import {
  ConnectionCheckUnsupportedError,
  ProviderFormatsUnsupportedError,
  useAgentConnectionQuery,
  useCheckModelConnectionMutation,
  useCheckProviderFormatsMutation,
  useEngineConnectionsQuery,
  useModelConnectionsQuery,
  useModelPickerCatalogQuery,
  useSaveAgentConnectionMutation,
} from '../query-domains/workspaceConnections';
import {
  credentialRecoveryQueryKey,
  useApplyCredentialProfileMutation,
  useImportCredentialProfileSnapshotMutation,
  useSetCredentialProfileEnrollmentMutation,
  useSetCredentialRecoveryAutomaticPolicyMutation,
  useUpsertCredentialProfileMutation,
} from '../query-domains/workspaceCredentialRecovery';

function success(data: unknown) {
  vi.mocked(fetch).mockResolvedValue({
    ok: true,
    json: async () => ({ success: true, data }),
  } as Response);
}

function lastMutationOptions<TVariables>(): {
  mutationFn: (variables: TVariables) => Promise<unknown>;
  onSuccess: (data: unknown, variables: TVariables) => void;
} {
  const call = reactQueryMocks.useMutation.mock.lastCall;
  if (!call) throw new Error('Expected useMutation to be called.');
  return call[0] as {
    mutationFn: (variables: TVariables) => Promise<unknown>;
    onSuccess: (data: unknown, variables: TVariables) => void;
  };
}

describe('credential recovery SDK workspace-connections domain', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', vi.fn());
  });

  it('keeps credential recovery cache keys scoped to one agent connection', () => {
    expect(credentialRecoveryQueryKey('codex')).toEqual([
      'connections',
      'agent',
      'codex',
      'credential-recovery',
    ]);
  });

  it('sends exact profile, enrollment, and default-off policy payloads', async () => {
    success({ profiles: [{ ref: 'profile-a' }], group: {}, policy: {} });
    useUpsertCredentialProfileMutation();
    const upsert = lastMutationOptions<{
      id: string;
      ref: string;
      label?: string;
    }>();
    await upsert.mutationFn({
      id: 'codex runtime',
      ref: 'profile / a',
      label: 'Account A',
    });
    expect(fetch).toHaveBeenLastCalledWith(
      'http://example.test/api/connections/agent/codex%20runtime/credential-recovery/profiles',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ ref: 'profile / a', label: 'Account A' }),
      }),
    );

    success({ profiles: [], group: {}, policy: {} });
    useSetCredentialProfileEnrollmentMutation();
    const enrollment = lastMutationOptions<{
      id: string;
      ref: string;
      enrolled: boolean;
    }>();
    await enrollment.mutationFn({
      id: 'codex',
      ref: 'profile-a',
      enrolled: true,
    });
    expect(fetch).toHaveBeenLastCalledWith(
      'http://example.test/api/connections/agent/codex/credential-recovery/profiles/profile-a/enrollment',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ enrolled: true }),
      }),
    );

    success({ profiles: [], group: {}, policy: { automatic: false } });
    useSetCredentialRecoveryAutomaticPolicyMutation();
    const policy = lastMutationOptions<{
      id: string;
      automatic: boolean;
      allowancePreference?: {
        windowId: string;
        minimumRemainingPercent: number;
      } | null;
    }>();
    await policy.mutationFn({ id: 'codex', automatic: false });
    expect(fetch).toHaveBeenLastCalledWith(
      'http://example.test/api/connections/agent/codex/credential-recovery/policy',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ automatic: false }),
      }),
    );
    const preference = { windowId: 'secondary', minimumRemainingPercent: 20 };
    await policy.mutationFn({
      id: 'codex',
      automatic: true,
      allowancePreference: preference,
    });
    expect(fetch).toHaveBeenLastCalledWith(
      'http://example.test/api/connections/agent/codex/credential-recovery/policy',
      expect.objectContaining({
        body: JSON.stringify({
          automatic: true,
          allowancePreference: preference,
        }),
      }),
    );
    await policy.mutationFn({
      id: 'codex',
      automatic: false,
      allowancePreference: null,
    });
    expect(fetch).toHaveBeenLastCalledWith(
      'http://example.test/api/connections/agent/codex/credential-recovery/policy',
      expect.objectContaining({
        body: JSON.stringify({ automatic: false, allowancePreference: null }),
      }),
    );
  });

  it('keeps candidate imports opt-in and returns only the route report', async () => {
    success({
      outcome: 'completed',
      copied: ['config.toml'],
      skipped: [{ path: 'auth.json', reason: 'credentials-excluded' }],
      provenanceUpdated: true,
    });
    useImportCredentialProfileSnapshotMutation();
    const mutation = lastMutationOptions<{
      id: string;
      ref: string;
      includeCredentials?: boolean;
    }>();
    const result = await mutation.mutationFn({
      id: 'codex',
      ref: 'profile-a',
    });

    expect(fetch).toHaveBeenCalledWith(
      'http://example.test/api/connections/agent/codex/credential-recovery/profiles/profile-a/import',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ includeCredentials: false }),
      }),
    );
    expect(JSON.stringify(result)).not.toContain('profileDir');
  });

  it('applies only with explicit confirmation and invalidates the consistent connection keys', async () => {
    success({
      capability: 'restart_resume',
      activeProfileRef: 'profile-a',
      outcome: 'rolled_back',
    });
    useApplyCredentialProfileMutation();
    const mutation = lastMutationOptions<{
      id: string;
      ref: string;
      confirmed: true;
      timeoutMs?: number;
    }>();
    const variables = {
      id: 'codex',
      ref: 'profile-a',
      confirmed: true as const,
      timeoutMs: 20_000,
    };
    const data = await mutation.mutationFn(variables);
    mutation.onSuccess(data, variables);

    expect(fetch).toHaveBeenCalledWith(
      'http://example.test/api/connections/agent/codex/credential-recovery/profiles/profile-a/apply',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ confirmed: true, timeoutMs: 20_000 }),
      }),
    );
    expect(reactQueryMocks.invalidateQueries).toHaveBeenNthCalledWith(1, {
      queryKey: ['connections'],
    });
    expect(reactQueryMocks.invalidateQueries).toHaveBeenNthCalledWith(2, {
      queryKey: ['connections', 'runtimes'],
    });
    expect(reactQueryMocks.invalidateQueries).toHaveBeenNthCalledWith(3, {
      queryKey: ['connections', 'codex'],
    });
    expect(reactQueryMocks.invalidateQueries).toHaveBeenNthCalledWith(4, {
      queryKey: credentialRecoveryQueryKey('codex'),
    });
  });
});

describe('model picker persistence projection', () => {
  it('serializes an exact credential-free allowlist and drops unexpected nested fields', async () => {
    const responses = [
      {
        success: true,
        data: [
          {
            id: 'codex',
            kind: 'agent',
            type: 'codex',
            name: 'Codex',
            enabled: true,
            capabilities: ['agent-runtime'],
            status: 'degraded',
            readiness: 'checking',
            prerequisites: [],
            config: {
              engineId: 'codex',
              signInRefused: true,
              secret: 'drop-me',
            },
            setup: {
              state: 'ready',
              detected: true,
              configured: true,
              token: 'drop-me',
            },
            runtimeCatalog: {
              source: 'live',
              fetchedAt: '2026-08-14T00:00:00.000Z',
              reason: null,
              models: [
                {
                  id: 'x',
                  name: 'X',
                  originalId: 'x',
                  capabilities: { supportsEffort: true, token: 'drop-me' },
                },
              ],
              builtInModels: [],
              token: 'drop-me',
            },
          },
        ],
      },
      { success: true, data: [] },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => ({
        json: async () => responses.shift(),
      })),
    );
    reactQueryMocks.useQuery.mockImplementation((options) => options);
    const { result: queryResult } = renderHook(() =>
      useModelPickerCatalogQuery(),
    );
    const query = queryResult.current as unknown as {
      queryFn: (context: { signal: AbortSignal }) => Promise<unknown>;
    };

    const result = await query.queryFn({
      signal: new AbortController().signal,
    });

    expect(result).toEqual({
      agentConnections: [
        {
          id: 'codex',
          kind: 'agent',
          type: 'codex',
          name: 'Codex',
          enabled: true,
          capabilities: ['agent-runtime'],
          status: 'degraded',
          readiness: 'checking',
          prerequisites: [],
          config: { engineId: 'codex', signInRefused: true },
          setup: { state: 'ready', detected: true, configured: true },
          runtimeCatalog: {
            source: 'live',
            fetchedAt: '2026-08-14T00:00:00.000Z',
            reason: null,
            models: [
              {
                id: 'x',
                name: 'X',
                originalId: 'x',
                capabilities: { supportsEffort: true },
              },
            ],
            builtInModels: [],
          },
        },
      ],
      modelConnections: [],
      excluded: { agents: 0, models: 0 },
    });
    expect(JSON.stringify(result)).not.toContain('drop-me');
    expect(JSON.stringify(result)).not.toContain('token');
  });

  // #1208 review: identity is decided server-side from the route family. The
  // client must carry a well-formed reference through and must NOT mint one
  // itself -- a route whose id happens to be curated but arrived undecorated
  // stays undecorated, because the server is the only party that knows which
  // family issued that id.
  it('carries server-decided identity through and never derives its own', async () => {
    const identity = {
      canonicalId: 'anthropic:claude-sonnet-4-5',
      verifiedAgainst: 'reviewed 2026-08-31',
    };
    const responses = [
      {
        success: true,
        data: [
          {
            id: 'claude',
            kind: 'agent',
            type: 'claude',
            name: 'Claude Code',
            enabled: true,
            capabilities: ['agent-runtime'],
            status: 'ready',
            prerequisites: [],
            config: { engineId: 'claude' },
            setup: { state: 'ready', detected: true, configured: true },
            runtimeCatalog: {
              source: 'live',
              fetchedAt: '2026-08-14T00:00:00.000Z',
              reason: null,
              models: [
                {
                  id: 'sonnet',
                  name: 'Sonnet',
                  originalId: 'sonnet',
                  canonicalModelIdentity: identity,
                },
                {
                  id: 'claude-sonnet-4-5',
                  name: 'Undecorated',
                  originalId: 'claude-sonnet-4-5',
                },
                {
                  id: 'bad',
                  name: 'Bad',
                  originalId: 'bad',
                  canonicalModelIdentity: 'anthropic:x',
                },
              ],
              builtInModels: [],
            },
          },
        ],
      },
      { success: true, data: [] },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => ({
        json: async () => responses.shift(),
      })),
    );
    reactQueryMocks.useQuery.mockImplementation((options) => options);
    const { result: queryResult } = renderHook(() =>
      useModelPickerCatalogQuery(),
    );
    const query = queryResult.current as unknown as {
      queryFn: (context: { signal: AbortSignal }) => Promise<{
        agentConnections: Array<{
          runtimeCatalog: { models: Array<Record<string, unknown>> };
        }>;
      }>;
    };
    const result = await query.queryFn({
      signal: new AbortController().signal,
    });
    const models = result.agentConnections[0]!.runtimeCatalog.models;
    expect(models.map((m) => [m.id, m.canonicalModelIdentity])).toEqual([
      ['sonnet', identity],
      ['claude-sonnet-4-5', undefined],
      ['bad', undefined],
    ]);
  });

  it('keeps that an engine needs a sign-in, without what that is read from', async () => {
    const engine = (id: string, config = {}) => ({
      id,
      kind: 'agent',
      type: id,
      name: id,
      enabled: true,
      capabilities: ['agent-runtime'],
      status: 'missing_prerequisites',
      prerequisites: [
        { id: `${id}-auth`, status: 'missing', description: 'drop-me' },
      ],
      config,
      setup: { state: 'ready', detected: true, configured: true },
    });
    const responses = [
      {
        success: true,
        data: [engine('claude'), engine('codex', { proxyConnectionId: 'p' })],
      },
      { success: true, data: [] },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => ({
        json: async () => responses.shift(),
      })),
    );
    reactQueryMocks.useQuery.mockImplementation((options) => options);
    const { result: queryResult } = renderHook(() =>
      useModelPickerCatalogQuery(),
    );
    const query = queryResult.current as unknown as {
      queryFn: (context: { signal: AbortSignal }) => Promise<{
        agentConnections: { config: unknown; prerequisites: unknown }[];
      }>;
    };
    const { agentConnections } = await query.queryFn({
      signal: new AbortController().signal,
    });
    expect(
      agentConnections.map(({ config, prerequisites }) => [
        config,
        prerequisites,
      ]),
    ).toEqual([
      [{ signInNeeded: true }, []],
      [{}, []],
    ]);
  });

  /**
   * station#3390. `connection.setup.state` was read without a guard, so ONE
   * record missing `setup` threw out of the map and BOTH lists came back empty
   * for the whole app — the composer fell back to raw model ids and the picker
   * rendered disabled, silently. The claim here is totality: the healthy
   * record survives its malformed neighbour, and the loss is counted rather
   * than absorbed.
   */
  it('excludes only the malformed record and counts it', async () => {
    const healthy = {
      id: 'codex',
      kind: 'agent',
      type: 'codex',
      name: 'Codex',
      enabled: true,
      capabilities: ['agent-runtime'],
      status: 'ready',
      prerequisites: [],
      config: { engineId: 'codex' },
      setup: { state: 'ready', detected: true, configured: true },
    };
    const responses = [
      // Second record omits `setup`, which `AgentConnectionView` requires —
      // the exact shape 15 of 17 e2e fixtures were shipping.
      {
        success: true,
        data: [healthy, { ...healthy, id: 'claude', setup: undefined }],
      },
      {
        success: true,
        // `capabilities.filter` and `config` are read unguarded too, so the
        // isolation has to cover more than the field that was reported.
        data: [
          {
            id: 'ollama',
            kind: 'model',
            type: 'ollama',
            name: 'Ollama',
            enabled: true,
            capabilities: ['llm'],
            status: 'ready',
            prerequisites: [],
            config: {},
          },
          { id: 'broken', kind: 'model', type: 'x', name: 'X', enabled: true },
        ],
      },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => ({
        json: async () => responses.shift(),
      })),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    reactQueryMocks.useQuery.mockImplementation((options) => options);
    const { result: queryResult } = renderHook(() =>
      useModelPickerCatalogQuery(),
    );
    const query = queryResult.current as unknown as {
      queryFn: (context: { signal: AbortSignal }) => Promise<unknown>;
    };

    const result = (await query.queryFn({
      signal: new AbortController().signal,
    })) as {
      agentConnections: { id: string }[];
      modelConnections: { id: string }[];
      excluded: { agents: number; models: number };
    };

    expect(result.agentConnections.map((c) => c.id)).toEqual(['codex']);
    expect(result.modelConnections.map((c) => c.id)).toEqual(['ollama']);
    expect(result.excluded).toEqual({ agents: 1, models: 1 });
    // Counted AND said out loud — the defect was that nothing anywhere
    // reported it. One line per fetch, not one per record.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('excluded 1 engine and 1 model');
    warn.mockRestore();
  });

  it('throws on a non-array payload rather than reporting a silent zero', async () => {
    const responses = [
      { success: true, data: null },
      { success: true, data: undefined },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => ({
        json: async () => responses.shift(),
      })),
    );
    reactQueryMocks.useQuery.mockImplementation((options) => options);
    const { result: queryResult } = renderHook(() =>
      useModelPickerCatalogQuery(),
    );
    const query = queryResult.current as unknown as {
      queryFn: (context: { signal: AbortSignal }) => Promise<unknown>;
    };

    // station#3390 review B-1: swallowing this would report `excluded: 0` —
    // "nothing was dropped" — about a response that dropped everything, and
    // would do it with no warn and no error state. Per-record isolation is for
    // RECORDS; a broken envelope must stay loud.
    await expect(
      query.queryFn({ signal: new AbortController().signal }),
    ).rejects.toThrow(/came back as null, not a list/);
  });
});

describe('station#3748 — an inventory read that failed is not an empty inventory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reactQueryMocks.useQuery.mockImplementation((options) => options);
  });

  function queryFnOf(hook: () => unknown) {
    const { result } = renderHook(hook);
    return (
      result.current as unknown as {
        queryFn: (context: { signal: AbortSignal }) => Promise<unknown>;
      }
    ).queryFn;
  }

  function respondWith(...payloads: unknown[]) {
    const queue = [...payloads];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => ({
        ok: true,
        json: async () => queue.shift(),
      })),
    );
  }

  it('names the unreadable connections instead of resolving to []', async () => {
    respondWith({
      success: true,
      data: [],
      failures: [
        {
          connectionId: 'broken-1',
          name: 'Broken Connection',
          reason: 'capabilities.filter is not a function',
        },
      ],
    });

    // The whole defect: this used to resolve `[]`, which every consumer
    // renders as "you have no model connections" beside a disabled Create.
    await expect(
      queryFnOf(useModelConnectionsQuery)({
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(
      /A model connection could not be read — Broken Connection: capabilities\.filter is not a function/,
    );
  });

  it('applies the same rule to the engine inventory', async () => {
    respondWith({
      success: true,
      data: [],
      failures: [
        { connectionId: 'a', name: 'A', reason: 'boom' },
        { connectionId: 'b', name: 'B', reason: 'bang' },
      ],
    });

    await expect(
      queryFnOf(useEngineConnectionsQuery)({
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(
      /2 engine connections could not be read — A: boom; B: bang/,
    );
  });

  it('keeps the rows it could read when only some rows failed', async () => {
    respondWith({
      success: true,
      data: [
        {
          id: 'anthropic-1',
          kind: 'model',
          type: 'anthropic',
          name: 'Anthropic',
          enabled: true,
          capabilities: ['llm'],
          status: 'ready',
          prerequisites: [],
          config: {},
        },
      ],
      failures: [{ connectionId: 'broken-1', name: 'Broken', reason: 'boom' }],
    });

    // A partial inventory beats none: withholding four working connections
    // because a fifth is malformed is the all-or-nothing behaviour #3748
    // removed.
    await expect(
      queryFnOf(useModelConnectionsQuery)({
        signal: new AbortController().signal,
      }),
    ).resolves.toHaveLength(1);
  });

  it('a legacy response with no failures field still resolves to an empty list', async () => {
    respondWith({ success: true, data: [] });

    await expect(
      queryFnOf(useModelConnectionsQuery)({
        signal: new AbortController().signal,
      }),
    ).resolves.toEqual([]);
  });
});

describe('checking a provider before it is kept', () => {
  const connection = {
    id: 'zai',
    kind: 'model',
    type: 'openai-compat',
    name: 'Z.AI',
    enabled: true,
    capabilities: ['llm'],
    config: { baseUrl: 'https://api.z.ai/v4', apiKey: 'k' },
  } as never;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', vi.fn());
  });

  it('posts the candidate to the check route and hands the signal to the request', async () => {
    success({ status: 'passed', models: [], testMessage: 'not-sent' });
    useCheckModelConnectionMutation();
    const check = lastMutationOptions<{
      connection: never;
      signal?: AbortSignal;
    }>();
    const controller = new AbortController();

    const answer = await check.mutationFn({
      connection,
      signal: controller.signal,
    });

    expect(answer).toMatchObject({ status: 'passed' });
    expect(fetch).toHaveBeenLastCalledWith(
      'http://example.test/api/connections/check',
      expect.objectContaining({ method: 'POST', signal: controller.signal }),
    );
  });

  it('answers an older host as one that needs updating, never as a save', async () => {
    useCheckModelConnectionMutation();
    const check = lastMutationOptions<{ connection: never }>();

    vi.mocked(fetch).mockResolvedValue({
      status: 404,
      ok: false,
      json: async () => ({ success: false, error: 'Not found' }),
    } as Response);
    await expect(check.mutationFn({ connection })).rejects.toBeInstanceOf(
      ConnectionCheckUnsupportedError,
    );

    // A page that is not JSON is the same answer.
    vi.mocked(fetch).mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => {
        throw new SyntaxError('Unexpected token <');
      },
    } as unknown as Response);
    await expect(check.mutationFn({ connection })).rejects.toBeInstanceOf(
      ConnectionCheckUnsupportedError,
    );
    // Only the check route was called: nothing was saved.
    expect(
      vi
        .mocked(fetch)
        .mock.calls.every(([url]) => String(url).endsWith('/check')),
    ).toBe(true);
  });

  it('carries a refusal of the route as its own words', async () => {
    useCheckModelConnectionMutation();
    const check = lastMutationOptions<{ connection: never }>();
    vi.mocked(fetch).mockResolvedValue({
      status: 403,
      ok: false,
      json: async () => ({
        success: false,
        error:
          'Checking a provider’s key is done from the Station operator’s device.',
      }),
    } as Response);

    await expect(check.mutationFn({ connection })).rejects.toThrow(
      /Station operator/,
    );
  });
});

describe('an engine detail read keeps the status it failed with', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reactQueryMocks.useQuery.mockImplementation((options) => options);
  });

  async function detailRead(response: {
    ok: boolean;
    status: number;
    payload?: unknown;
  }) {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        headers: new Headers(),
        json: async () => {
          if (response.payload === undefined) throw new SyntaxError('not JSON');
          return response.payload;
        },
        ok: response.ok,
        status: response.status,
      }),
    );
    const { result } = renderHook(() =>
      useAgentConnectionQuery('lab' as never),
    );
    return (
      result.current as unknown as {
        queryFn: (context: { signal: AbortSignal }) => Promise<unknown>;
      }
    ).queryFn({ signal: new AbortController().signal });
  }

  it('a 404 is an error carrying 404, the one status that means the engine is absent', async () => {
    await expect(
      detailRead({
        ok: false,
        status: 404,
        payload: { success: false, error: 'Connection not found' },
      }),
    ).rejects.toMatchObject({ status: 404, message: 'Connection not found' });
  });

  it('a gateway timeout whose body is not JSON is an error carrying 504, never a 404', async () => {
    await expect(detailRead({ ok: false, status: 504 })).rejects.toMatchObject({
      status: 504,
    });
  });

  it('a read that succeeds returns the connection', async () => {
    await expect(
      detailRead({
        ok: true,
        status: 200,
        payload: { success: true, data: { id: 'lab' } },
      }),
    ).resolves.toEqual({ id: 'lab' });
  });
});

describe('an engine save keeps the refusal it came back with', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function save(response: {
    ok: boolean;
    status: number;
    payload?: unknown;
  }) {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        headers: new Headers(),
        json: async () => {
          if (response.payload === undefined) throw new SyntaxError('not JSON');
          return response.payload;
        },
        ok: response.ok,
        status: response.status,
      }),
    );
    renderHook(() => useSaveAgentConnectionMutation());
    return lastMutationOptions<{ connection: { id: string } }>().mutationFn({
      connection: { id: 'lab' },
    });
  }

  it('a use_engine_route refusal is an error carrying its status and code, not a plain Error', async () => {
    await expect(
      save({
        ok: false,
        status: 400,
        payload: {
          success: false,
          error: 'Lab is saved through its engine setup.',
          code: 'use_engine_route',
        },
      }),
    ).rejects.toMatchObject({
      name: 'StationHttpError',
      status: 400,
      code: 'use_engine_route',
      message: 'Lab is saved through its engine setup.',
    });
  });

  it('a gateway failure that is not JSON is an error carrying its status', async () => {
    await expect(save({ ok: false, status: 502 })).rejects.toMatchObject({
      status: 502,
    });
  });
});

describe('useCheckProviderFormatsMutation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', vi.fn());
  });

  const answer = {
    formats: {
      'openai-chat': 'answers',
      'openai-responses': 'does-not-answer',
      'anthropic-messages': 'unknown',
    },
    checkedAt: '2026-12-05T10:00:00.000Z',
  };

  function reply(status: number, body: unknown) {
    vi.mocked(fetch).mockResolvedValue(
      new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }

  function formatsMutationFn() {
    return lastMutationOptions<string>();
  }

  it('supported success: asks the saved provider by its id, answers the validated shape, and refetches what reads it', async () => {
    reply(200, { success: true, data: answer });
    useCheckProviderFormatsMutation();
    const options = formatsMutationFn();

    await expect(options.mutationFn('cli proxy')).resolves.toEqual(answer);
    expect(fetch).toHaveBeenLastCalledWith(
      'http://example.test/api/connections/cli%20proxy/formats',
      expect.objectContaining({ method: 'POST' }),
    );

    options.onSuccess(answer, 'cli proxy');
    expect(reactQueryMocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['connections', 'cli proxy'],
    });
  });

  it('an older host that has no such route is "this Station can’t check formats", not a failed check', async () => {
    reply(404, { success: false, error: 'Not found' });
    useCheckProviderFormatsMutation();
    const failure = await formatsMutationFn()
      .mutationFn('p')
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ProviderFormatsUnsupportedError);
    expect((failure as Error).message).toBe(
      "This Station can't check formats. Update Station to check them.",
    );
  });

  it('a 404 with no JSON body at all is the same older host', async () => {
    reply(404, '<html>404</html>');

    useCheckProviderFormatsMutation();
    await expect(formatsMutationFn().mutationFn('p')).rejects.toBeInstanceOf(
      ProviderFormatsUnsupportedError,
    );
  });

  it('a host that knows the route but not the provider says so in its own words', async () => {
    reply(404, {
      success: false,
      code: 'connection_not_found',
      error: "Connection 'p' not found",
    });
    useCheckProviderFormatsMutation();
    const failure = await formatsMutationFn()
      .mutationFn('p')
      .catch((error: unknown) => error);

    expect(failure).not.toBeInstanceOf(ProviderFormatsUnsupportedError);
    expect((failure as Error).message).toBe("Connection 'p' not found");
  });

  it('an authorization refusal carries the host’s own words and is not an unsupported host', async () => {
    reply(403, {
      success: false,
      code: 'operator_only',
      error:
        'Checking a provider’s formats is done from the Station operator’s device.',
    });
    useCheckProviderFormatsMutation();
    const failure = await formatsMutationFn()
      .mutationFn('p')
      .catch((error: unknown) => error);

    expect(failure).not.toBeInstanceOf(ProviderFormatsUnsupportedError);
    expect((failure as Error).message).toBe(
      'Checking a provider’s formats is done from the Station operator’s device.',
    );
  });

  it('an answer that is not the enumerated shape is a failed check, and nothing of it is passed on', async () => {
    reply(200, {
      success: true,
      data: {
        formats: { 'openai-chat': '<script>alert(1)</script>' },
        checkedAt: 'now',
      },
    });

    useCheckProviderFormatsMutation();
    await expect(formatsMutationFn().mutationFn('p')).rejects.toThrow(
      'Format check failed',
    );
  });

  it('a body past the byte ceiling is refused instead of being read whole', async () => {
    reply(200, {
      success: true,
      data: { ...answer, padding: 'x'.repeat(40 * 1024) },
    });

    useCheckProviderFormatsMutation();
    await expect(formatsMutationFn().mutationFn('p')).rejects.toThrow();
  });
});
