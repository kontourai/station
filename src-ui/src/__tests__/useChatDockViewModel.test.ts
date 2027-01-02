/**
 * @vitest-environment jsdom
 */

import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { OrchestrationSessionEventWindow } from '@kontourai/station-contracts/orchestration';
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { useChatDockViewModel } from '../components/chat-dock/useChatDockViewModel';
import {
  conversationCapabilitiesFromAuthority,
  type StationConnection,
} from '../connections/station-connection';

const queryState = vi.hoisted(() => ({
  agentConnections: [] as any[],
  modelConnections: [] as any[],
  project: undefined as
    | { name?: string; workingDirectory?: string }
    | undefined,
  gitStatusArgs: [] as (string | null | undefined)[],
  modelCatalogFetchedAfterMount: false,
  modelCatalogUpdatedAt: 0,
  modelCatalogError: undefined as Error | undefined,
  modelCatalogLoading: false,
  modelImageSupport: 'unknown' as 'yes' | 'no' | 'unknown',
  remoteWindow: undefined as OrchestrationSessionEventWindow | undefined,
  activityReads: vi.fn(),
  projectReads: vi.fn(),
  inventoryReads: vi.fn(),
  retryRemote: vi.fn(),
}));

vi.mock('@kontourai/station-sdk', () => ({
  useAgentsQuery: () => ({ data: [] }),
  useOrchestrationSessionsQuery: (...args: unknown[]) => {
    queryState.inventoryReads(...args);
    return {
      data: [],
      status: 'pending',
      isFetching: false,
    };
  },
  useOrchestrationSessionActivityQuery: (...args: unknown[]) => {
    queryState.activityReads(...args);
    return {
      data: queryState.remoteWindow,
      status: queryState.remoteWindow ? 'success' : 'pending',
      isFetching: false,
      refetch: queryState.retryRemote,
    };
  },
  // The real picker projection is credential-free and drops
  // `capabilityInventory` (workspaceConnections.ts `useModelPickerCatalogQuery`);
  // modelled faithfully so a consumer cannot read the live handshake off it.
  useModelPickerCatalogQuery: () => ({
    data: {
      agentConnections: queryState.agentConnections.map(
        ({ capabilityInventory: _inventory, ...connection }) => connection,
      ),
      modelConnections: queryState.modelConnections,
    },
    isFetchedAfterMount: queryState.modelCatalogFetchedAfterMount,
    dataUpdatedAt: queryState.modelCatalogUpdatedAt,
    error: queryState.modelCatalogError,
    isLoading: queryState.modelCatalogLoading,
  }),
  useProjectLayoutsQuery: () => ({ data: [] }),
  useEngineConnectionsQuery: () => ({ data: queryState.agentConnections }),
}));
vi.mock('../contexts/ModelCapabilitiesContext', () => ({
  useModelImageSupport: () => queryState.modelImageSupport,
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProject: (slug: string, connection?: StationConnection) => {
    queryState.projectReads(slug, connection);
    return { project: slug ? queryState.project : undefined };
  },
}));
vi.mock('../hooks/useGitStatus', () => ({
  // #2412: git reads name the Project first; this records the folder.
  useGitStatus: (
    _projectSlug: string | null | undefined,
    workingDirectory: string | null | undefined,
  ) => {
    queryState.gitStatusArgs.push(workingDirectory);
    return { data: undefined };
  },
}));

const agents = [{ slug: 'agent-1', model: 'model-a' }] as unknown as Parameters<
  typeof useChatDockViewModel
>[0]['agents'];

const sessions = [
  {
    id: 's1',
    agentSlug: 'agent-1',
    projectSlug: null,
    model: undefined,
  },
] as unknown as Parameters<typeof useChatDockViewModel>[0]['sessions'];

const availableModels = [{ id: 'model-a', name: 'Model A' }];

type Props = Parameters<typeof useChatDockViewModel>[0];

function renderVM(activeSessionId: string | null) {
  return renderHook((props: Props) => useChatDockViewModel(props), {
    initialProps: { activeSessionId, availableModels, agents, sessions },
  });
}

afterEach(() => {
  queryState.agentConnections = [];
  queryState.modelConnections = [];
  queryState.modelCatalogLoading = false;
  queryState.modelCatalogFetchedAfterMount = false;
  queryState.modelCatalogError = undefined;
  queryState.remoteWindow = undefined;
  queryState.activityReads.mockClear();
  queryState.projectReads.mockClear();
  queryState.inventoryReads.mockClear();
  queryState.retryRemote.mockClear();
});

function receiverConnection(): StationConnection {
  return {
    environmentId: 'receiver',
    stationName: 'Receiver',
    stationKey: 'receiver',
    routeKind: 'relay',
    targetApiBase:
      'http://source.test/api/environments/peers/receiver/chat-api',
    requestScope: {
      apiBase: 'http://source.test',
      authorityKey: 'owner-device',
    },
    authorityNamespace: 'owner-device',
    runtimeKey: 'receiver-route',
    binding: {
      version: 1,
      environmentId: 'receiver',
      stationName: 'Receiver',
      affinity: {
        kind: 'peer',
        sourceEnvironmentId: 'source',
        sourceConnectionId: 'source',
        principalNamespace: 'owner-device',
      },
    },
    capabilities: conversationCapabilitiesFromAuthority(
      {
        schemaVersion: 'station.authority-observation/v1',
        environmentId: 'receiver',
        principal: { kind: 'human', id: 'owner' },
        grant: {
          kind: 'device',
          deviceId: 'owner-device',
          grantedScopes: ['orchestration:read'],
        },
      },
      { remote: true, mutationAllowed: true },
    ),
    isCurrent: () => true,
  };
}

test('a proposed receiver conversation is not read as an execution before dispatch confirms it', () => {
  const connection = receiverConnection();
  const initialProps: Props = {
    activeSessionId: 's1',
    availableModels,
    agents,
    connection,
    sessions: [
      {
        ...sessions[0],
        conversationId: 'proposed',
        stationBinding: connection.binding,
      },
    ],
  };
  const { rerender } = renderHook(
    (props: Props) => useChatDockViewModel(props),
    {
      initialProps,
    },
  );
  expect(queryState.activityReads).toHaveBeenLastCalledWith(
    '',
    connection.targetApiBase,
    expect.objectContaining({ enabled: false, readTarget: connection }),
  );
  // A server receipt may use the proposed id unchanged. That confirmation
  // must enable a new read, rather than retain an earlier missing-record error.
  rerender({
    ...initialProps,
    sessions: [{ ...initialProps.sessions[0]!, currentSessionId: 'proposed' }],
  });
  expect(queryState.activityReads).toHaveBeenLastCalledWith(
    'proposed',
    connection.targetApiBase,
    expect.objectContaining({ enabled: true, readTarget: connection }),
  );
});

test('remote record status comes from the exact receiver child without reading its inventory', () => {
  const connection = receiverConnection();
  queryState.remoteWindow = {
    protocolVersion: 1,
    watermark: 1,
    events: [],
    hasMore: false,
    session: {
      threadId: 'receiver-child',
      provider: 'station',
      status: 'ready',
      createdAt: '2026-11-05T00:00:00Z',
      updatedAt: '2026-11-05T00:00:00Z',
      controlMode: 'station-owned',
      isLoaded: true,
      isPersisted: true,
      eventCount: 1,
      answerability: { answerable: true },
      cwd: '/receiver/work',
    },
  };
  const { result } = renderHook(() =>
    useChatDockViewModel({
      activeSessionId: 's1',
      availableModels,
      agents,
      connection,
      sessions: [
        {
          ...sessions[0],
          currentSessionId: 'receiver-child',
          stationBinding: connection.binding,
          projectSlug: 'receiver-work',
          projectName: 'Receiver work',
        },
      ],
    }),
  );
  expect(queryState.inventoryReads).not.toHaveBeenCalled();
  expect(queryState.projectReads).toHaveBeenCalledWith('', connection);
  expect(result.current.sessionProjectName).toBe('Receiver work');
  expect(queryState.activityReads).toHaveBeenCalledWith(
    'receiver-child',
    connection.targetApiBase,
    {
      enabled: true,
      readTarget: connection,
      refetchInterval: 60_000,
    },
  );
  expect(result.current.activeOrchestrationSessionRead).toBe('present');
  expect(result.current.activeOrchestrationSession?.threadId).toBe(
    'receiver-child',
  );
  expect(result.current.sessionDisplayCwd).toBe('/receiver/work');
  result.current.retryRemoteSessionRead?.();
  expect(queryState.retryRemote).toHaveBeenCalledOnce();
});

describe('useChatDockViewModel (memoized bindingStatus/effectiveModels)', () => {
  test.each(['codex', undefined])(
    'a Claude profile running on Codex never offers Claude aliases (override %s)',
    (executionAgentId) => {
      queryState.agentConnections = [
        {
          id: 'codex',
          kind: 'agent',
          type: 'codex',
          engineId: 'codex',
          name: 'Codex',
          enabled: true,
          status: 'ready',
          config: {},
          capabilities: ['agent-runtime'],
          runtimeCatalog: {
            source: 'live',
            models: [
              {
                id: 'gpt-6.1-terra',
                name: 'GPT 6.1 Terra',
                originalId: 'gpt-6.1-terra',
              },
            ],
            builtInModels: [],
          },
        },
      ];
      const { result } = renderHook(() =>
        useChatDockViewModel({
          activeSessionId: 's1',
          availableModels: [],
          agents: [
            {
              slug: agentId('claude'),
              name: 'Claude',
              model: 'default',
              execution: { agentConnectionId: engineConnectionId('claude') },
              modelOptions: [
                { id: 'default', name: 'Default', originalId: 'default' },
                { id: 'opus', name: 'Opus', originalId: 'opus' },
              ],
            },
            {
              slug: agentId('codex'),
              name: 'Codex',
              model: 'gpt-6.1-terra',
              execution: { agentConnectionId: engineConnectionId('codex') },
            },
          ],
          sessions: [
            {
              ...sessions[0],
              agentSlug: agentId('claude'),
              executionAgentId,
              executionMode: 'external',
              agentConnectionId: engineConnectionId('codex'),
              defaultModel: 'default',
              model: 'gpt-6.1-terra',
            },
          ],
        }),
      );
      expect(result.current.effectiveModels.map((model) => model.id)).toEqual([
        'gpt-6.1-terra',
      ]);
      expect(
        result.current.bindingStatus.visibleModels.map((model) => model.id),
      ).toEqual(['gpt-6.1-terra']);
      expect(result.current.agentDefaultModelId).toBe(
        executionAgentId ? 'gpt-6.1-terra' : undefined,
      );
    },
  );

  test('an engine-reported model missing from the catalog keeps its display name', () => {
    const { result } = renderHook(() =>
      useChatDockViewModel({
        activeSessionId: 's1',
        availableModels,
        agents,
        sessions: [{ ...sessions[0], model: 'claude-opus-5' }],
      }),
    );
    expect(
      result.current.effectiveModels.find(
        (model) => model.id === 'claude-opus-5',
      )?.name,
    ).toBe('Claude Opus 5');
  });

  test('marks hydrated catalog data until a live fetch succeeds after mount', () => {
    queryState.modelCatalogFetchedAfterMount = false;
    const { result, rerender } = renderVM('s1');
    expect(result.current.modelsStale).toBe(true);

    queryState.modelCatalogFetchedAfterMount = true;
    rerender({ activeSessionId: 's1', availableModels, agents, sessions });
    expect(result.current.modelsStale).toBe(false);
    queryState.modelCatalogFetchedAfterMount = false;
  });

  // Another part of the page often reads the list first.
  test('confirms a list read just before the dock looked, not an old one', () => {
    queryState.modelCatalogFetchedAfterMount = false;
    queryState.modelCatalogUpdatedAt = Date.now() - 5_000;
    expect(renderVM('s1').result.current.modelsStale).toBe(false);
    queryState.modelCatalogUpdatedAt = Date.now() - 10 * 60_000;
    expect(renderVM('s1').result.current.modelsStale).toBe(true);
    queryState.modelCatalogUpdatedAt = 0;
  });

  test.each([
    { catalog: { source: 'live', models: [] }, partial: false },
    { catalog: { source: 'live', truncated: true, models: [] }, partial: true },
    // The engine could not list its models: read successfully, and empty.
    { catalog: { source: 'none', models: [] }, partial: true },
    { catalog: { source: 'built-in', models: [] }, partial: true },
  ])(
    'knows when an engine list cannot show a model is gone: $catalog',
    ({ catalog, partial }) => {
      queryState.modelCatalogFetchedAfterMount = true;
      queryState.agentConnections = [
        {
          id: 'runtime',
          engineId: 'claude',
          config: {},
          capabilities: [],
          runtimeCatalog: catalog,
        },
      ];
      const { result } = renderHook(() =>
        useChatDockViewModel({
          activeSessionId: 's1',
          availableModels,
          agents: [
            {
              ...agents[0],
              execution: { agentConnectionId: engineConnectionId('runtime') },
            },
          ],
          sessions: [
            {
              ...sessions[0],
              executionMode: 'external',
              agentConnectionId: 'runtime',
            } as any,
          ],
        }),
      );
      expect(result.current).toMatchObject({
        modelsStale: false,
        modelsPartial: partial,
        modelsUnchecked: partial,
      });
      queryState.modelCatalogFetchedAfterMount = false;
    },
  );

  test('selects model-picker loading for Station and external runtime catalogs, but global for the exact fallback', () => {
    queryState.modelCatalogLoading = true;
    queryState.modelCatalogFetchedAfterMount = true;
    const station = {
      ...sessions[0],
      executionMode: 'station',
      providerId: 'model-connection',
    } as any;
    queryState.modelConnections = [
      {
        id: 'model-connection',
        kind: 'model',
        enabled: true,
        status: 'ready',
        config: {},
        runtimeCatalog: { models: [] },
      },
    ];
    const stationResult = renderHook(() =>
      useChatDockViewModel({
        activeSessionId: 's1',
        availableModels,
        globalModelsLoading: false,
        globalModelsLiveConfirmed: true,
        agents,
        sessions: [station],
      }),
    );
    expect(stationResult.result.current).toMatchObject({
      modelsLoading: true,
      modelsStale: false,
    });

    const runtime = {
      id: 'runtime',
      engineId: 'claude',
      config: {},
      capabilities: [],
      runtimeCatalog: { models: [] },
    };
    queryState.modelConnections = [];
    queryState.agentConnections = [runtime];
    const externalResult = renderHook(() =>
      useChatDockViewModel({
        activeSessionId: 's1',
        availableModels,
        globalModelsLoading: false,
        globalModelsLiveConfirmed: true,
        agents: [
          {
            ...agents[0],
            execution: { agentConnectionId: engineConnectionId('runtime') },
          },
        ],
        sessions: [
          {
            ...sessions[0],
            executionMode: 'external',
            agentConnectionId: 'runtime',
          } as any,
        ],
      }),
    );
    // The model-picker query is still the loading authority for an external
    // runtime catalog, even while the unrelated global list is settled.
    expect(externalResult.result.current.modelsLoading).toBe(true);

    queryState.agentConnections = [
      {
        ...runtime,
        engineId: 'station',
        config: { engineId: 'station' },
        runtimeCatalog: { models: [] },
      },
    ];
    const globalResult = renderHook(() =>
      useChatDockViewModel({
        activeSessionId: 's1',
        availableModels,
        globalModelsLoading: false,
        globalModelsLiveConfirmed: true,
        agents: [
          {
            ...agents[0],
            execution: { agentConnectionId: engineConnectionId('runtime') },
          },
        ],
        sessions: [
          {
            ...sessions[0],
            executionMode: 'external',
            agentConnectionId: 'runtime',
          } as any,
        ],
      }),
    );
    expect(globalResult.result.current).toMatchObject({
      modelsLoading: false,
      modelsStale: false,
    });
    queryState.modelCatalogLoading = false;
    queryState.modelCatalogFetchedAfterMount = false;
    queryState.modelConnections = [];
  });

  test('bindingStatus and effectiveModels keep referential identity across an unrelated re-render', () => {
    // `availableModels`/`agents`/`sessions` module-level arrays are passed by
    // the same reference on rerender — this is the case a parent re-render
    // that doesn't touch any of this hook's real inputs (e.g. a resize
    // drag's per-frame render) reproduces.
    const { result, rerender } = renderVM('s1');
    const firstBinding = result.current.bindingStatus;
    const firstModels = result.current.effectiveModels;

    rerender({ activeSessionId: 's1', availableModels, agents, sessions });

    expect(result.current.bindingStatus).toBe(firstBinding);
    expect(result.current.effectiveModels).toBe(firstModels);
  });

  test('bindingStatus and effectiveModels recompute when the active session actually changes', () => {
    const { result, rerender } = renderVM('s1');
    const firstBinding = result.current.bindingStatus;
    const firstModels = result.current.effectiveModels;

    rerender({ activeSessionId: null, availableModels, agents, sessions });

    expect(result.current.bindingStatus).not.toBe(firstBinding);
    expect(result.current.effectiveModels).not.toBe(firstModels);
  });

  test('does not promote image-only runtime support to document support', () => {
    queryState.agentConnections = [
      {
        id: 'codex',
        name: 'Codex',
        capabilities: ['agent-runtime', 'image-input'],
        config: { executionClass: 'external' },
      },
    ];
    const imageOnlySessions = [
      {
        ...sessions[0],
        agentConnectionId: 'codex',
      },
    ] as typeof sessions;
    const { result } = renderHook(
      (props: Props) => useChatDockViewModel(props),
      {
        initialProps: {
          activeSessionId: 's1',
          availableModels,
          agents,
          sessions: imageOnlySessions,
        },
      },
    );

    expect(result.current.modelSupportsAttachments).toBe(true);
    expect(result.current.fileAttachmentsSupported).toBe(false);
    queryState.agentConnections = [];
  });

  // archive#3344. The composer's image gate used to be
  // `selectedModelSupportsImages || runtimeConnection.capabilities.includes(
  // 'image-input') || agent.supportsAttachments`, and an ordinary Station
  // chat satisfies none of those: no AWS credentials means an empty Bedrock
  // model catalog, an unbound Station agent has no engine connection at all,
  // and nothing on the server ever wrote `supportsAttachments`. The engine
  // that relays images to /chat (archive#1885) was the one engine whose
  // pastes were refused.
  test('a Station-engine chat with no engine connection can attach images', () => {
    queryState.agentConnections = [];
    queryState.modelImageSupport = 'unknown';
    const { result } = renderVM('s1');

    expect(result.current.modelSupportsAttachments).toBe(true);
    expect(result.current.imageAttachmentRefusal).toBeUndefined();
  });

  // A live Station chat carries an `agentConnectionId` that names no loaded
  // engine connection — the shape the browser fixture reproduced. The
  // connection-record resolver answers `unknown` there, which is right for a
  // connected engine whose record is missing and wrong for Station, whose
  // engine the session names itself.
  test('a Station-engine chat whose agentConnectionId matches no loaded connection can still attach images', () => {
    queryState.agentConnections = [];
    queryState.modelImageSupport = 'unknown';
    const danglingSessions = [
      {
        ...sessions[0],
        executionMode: 'station',
        agentConnectionId: 'not-a-loaded-connection',
      },
    ] as typeof sessions;
    const { result } = renderHook(
      (props: Props) => useChatDockViewModel(props),
      {
        initialProps: {
          activeSessionId: 's1',
          availableModels,
          agents,
          sessions: danglingSessions,
        },
      },
    );

    expect(result.current.modelSupportsAttachments).toBe(true);
    expect(result.current.imageAttachmentRefusal).toBeUndefined();
  });

  describe('an ACP engine reads its live handshake from the engine inventory', () => {
    const grokBuild = (promptImage: boolean | undefined) => ({
      id: 'grok-build',
      name: 'Grok Build',
      type: 'acp',
      capabilities: [
        'agent-runtime',
        'session-lifecycle',
        'tool-calls',
        'interrupt',
        'approvals',
        'acp',
        'image-input',
      ],
      config: { engineId: 'acp' },
      capabilityInventory: {
        providerId: 'acp',
        connectionId: 'grok-build',
        displayName: 'Grok Build',
        status: 'ready',
        authStatus: 'unknown',
        freshness: 'live',
        source: 'provider',
        models: [],
        skills: [],
        slashCommands: [],
        ...(promptImage === undefined
          ? {}
          : {
              sessionSurfaces: {
                loadSession: true,
                mcpTransports: ['stdio'],
                promptImage,
              },
            }),
      },
    });
    const render = () =>
      renderHook((props: Props) => useChatDockViewModel(props), {
        initialProps: {
          activeSessionId: 's1',
          availableModels,
          agents,
          sessions: [
            { ...sessions[0], agentConnectionId: 'grok-build' },
          ] as typeof sessions,
        },
      });

    test('a handshake that advertised image: false refuses at attach time', () => {
      queryState.agentConnections = [grokBuild(false)];
      const { result } = render();
      expect(result.current.modelSupportsAttachments).toBe(false);
      expect(result.current.imageAttachmentRefusal).toBe(
        'Grok Build reported that it cannot accept images.',
      );
    });

    test('an engine-wide yes is quiet, except for an engine whose model decides (OpenCode)', () => {
      queryState.agentConnections = [grokBuild(true)];
      expect(render().result.current.imageAttachmentCaveat).toBeUndefined();
      queryState.agentConnections = [
        { ...grokBuild(true), id: 'opencode', name: 'OpenCode' },
      ];
      const { result } = renderHook(
        (props: Props) => useChatDockViewModel(props),
        {
          initialProps: {
            activeSessionId: 's1',
            availableModels,
            agents,
            sessions: [
              { ...sessions[0], agentConnectionId: 'opencode' },
            ] as typeof sessions,
          },
        },
      );
      expect(result.current.imageAttachmentCaveat).toMatch(
        /OpenCode accepts images, but Station can't confirm/,
      );
    });

    test('no handshake yet attaches, and says the answer is unknown', () => {
      queryState.agentConnections = [grokBuild(undefined)];
      const { result } = render();
      expect(result.current.modelSupportsAttachments).toBe(true);
      expect(result.current.imageAttachmentCaveat).toBe(
        'Grok Build has not reported whether it accepts images yet. Station checks when you send.',
      );
    });
  });

  test('Muse permits images when its live adapter advertises delivery', () => {
    queryState.agentConnections = [
      {
        id: 'muse',
        name: 'Muse Code',
        capabilities: ['agent-runtime', 'image-input'],
        config: { engineId: 'muse', executionClass: 'external' },
        type: 'muse',
      },
    ];
    const museSessions = [
      { ...sessions[0], agentConnectionId: 'muse' },
    ] as typeof sessions;
    const { result } = renderHook(
      (props: Props) => useChatDockViewModel(props),
      {
        initialProps: {
          activeSessionId: 's1',
          availableModels,
          agents,
          sessions: museSessions,
        },
      },
    );

    expect(result.current.modelSupportsAttachments).toBe(true);
    expect(result.current.imageAttachmentRefusal).toBeUndefined();
    queryState.agentConnections = [];
  });

  test('a model the catalog positively reports as image-blind outranks a capable engine', () => {
    queryState.agentConnections = [];
    queryState.modelImageSupport = 'no';
    const modelSessions = [
      { ...sessions[0], model: 'text-only-model' },
    ] as typeof sessions;
    const { result } = renderHook(
      (props: Props) => useChatDockViewModel(props),
      {
        initialProps: {
          activeSessionId: 's1',
          availableModels,
          agents,
          sessions: modelSessions,
        },
      },
    );

    expect(result.current.modelSupportsAttachments).toBe(false);
    expect(result.current.imageAttachmentRefusal).toContain('Text Only Model');
    queryState.modelImageSupport = 'unknown';
  });

  test('exposes exact ready provider/model choices and explains an unavailable active provider', () => {
    queryState.modelConnections = [
      {
        id: 'codex-work',
        kind: 'model',
        type: 'codex',
        name: 'Codex · Work',
        enabled: false,
        status: 'disabled',
        capabilities: ['llm'],
        config: { modelOptions: [{ id: 'shared', name: 'Shared model' }] },
      },
      {
        id: 'bedrock-prod',
        kind: 'model',
        type: 'bedrock',
        name: 'Bedrock · Prod',
        enabled: true,
        status: 'ready',
        capabilities: ['llm'],
        config: { modelOptions: [{ id: 'shared', name: 'Other account' }] },
      },
    ];
    const stationSessions = [
      {
        ...sessions[0],
        executionMode: 'station',
        providerId: 'codex-work',
        provider: 'codex',
        model: 'shared',
      },
    ] as typeof sessions;

    const { result } = renderHook(
      (props: Props) => useChatDockViewModel(props),
      {
        initialProps: {
          activeSessionId: 's1',
          availableModels,
          agents,
          sessions: stationSessions,
        },
      },
    );

    expect(result.current.modelProviders).toEqual([
      expect.objectContaining({
        id: 'codex-work',
        available: false,
        detail: 'Disabled',
      }),
      expect.objectContaining({ id: 'bedrock-prod', available: true }),
    ]);
    expect(result.current.effectiveModels).toEqual([
      expect.objectContaining({
        id: 'shared',
        providerId: 'codex-work',
        name: 'Shared',
        available: false,
        unavailableReason: 'Disabled',
      }),
      expect.objectContaining({
        id: 'shared',
        providerId: 'bedrock-prod',
        name: 'Other account',
        providerType: 'bedrock',
      }),
    ]);
    queryState.modelConnections = [];
  });
});

/**
 * archive#1146. The dock's directory label used to be
 * `sessionProject?.workingDirectory ?? null` — the project's directory, read
 * AFTER the session had already started. For a chat on an engine connection
 * carrying its own Working Directory inside a project with none, that printed
 * "~ (defaults to home)" while the engine ran in the connection's directory.
 */
describe('useChatDockViewModel — station#1146 session directory', () => {
  const chatSession = {
    id: 'acp-elsewhere:1',
    conversationId: 'acp-elsewhere:1',
    agentSlug: 'agent-1',
    projectSlug: 'default',
  } as unknown as Props['sessions'][number];

  function render(
    overrides: Partial<Props> & {
      project?: { name?: string; workingDirectory?: string };
    } = {},
  ) {
    const { project, ...props } = overrides;
    queryState.project = project;
    queryState.gitStatusArgs = [];
    return renderHook((p: Props) => useChatDockViewModel(p), {
      initialProps: {
        activeSessionId: chatSession.id,
        availableModels,
        agents,
        sessions: [chatSession],
        ...props,
      } as Props,
    });
  }

  afterEach(() => {
    queryState.project = undefined;
    queryState.gitStatusArgs = [];
  });

  test("reports the session's own cwd, not the directoryless project's '~', for a chat running elsewhere", () => {
    const { result } = render({
      orchestrationSessions: [
        { threadId: chatSession.id, cwd: '/tmp/s1146-elsewhere' },
      ] as any,
    });

    expect(result.current.sessionDisplayCwd).toBe('/tmp/s1146-elsewhere');
  });

  test("prefers the session's cwd over a project directory that disagrees with it", () => {
    const { result } = render({
      project: { workingDirectory: '~/dev/project-root' },
      orchestrationSessions: [
        { threadId: chatSession.id, cwd: '/Users/someone/dev/worktrees/wt-9' },
      ] as any,
    });

    expect(result.current.sessionDisplayCwd).toBe(
      '/Users/someone/dev/worktrees/wt-9',
    );
  });

  test('correlates on the conversation id, and ignores a session that does not correlate', () => {
    const { result } = render({
      orchestrationSessions: [
        { threadId: 'some-other-thread', cwd: '/tmp/not-this-one' },
      ] as any,
    });

    expect(result.current.sessionDisplayCwd).toBe(null);
  });

  test('falls back to the store key when the chat has no conversation id yet', () => {
    const withoutConversationId = {
      ...chatSession,
      conversationId: undefined,
    } as typeof chatSession;

    const { result } = render({
      sessions: [withoutConversationId],
      orchestrationSessions: [
        { threadId: withoutConversationId.id, cwd: '/tmp/s1146-elsewhere' },
      ] as any,
    });

    expect(result.current.sessionDisplayCwd).toBe('/tmp/s1146-elsewhere');
  });

  test("falls back to the project's directory when no session has started yet", () => {
    const { result } = render({
      project: { workingDirectory: '~/dev/project-root' },
      orchestrationSessions: [] as any,
    });

    expect(result.current.sessionDisplayCwd).toBe('~/dev/project-root');
  });

  test('falls back to null (the "~ (defaults to home)" branch) with neither a session cwd nor a project directory', () => {
    const { result } = render({ orchestrationSessions: [] as any });

    expect(result.current.sessionDisplayCwd).toBe(null);
  });

  test('treats a present-but-empty session cwd as absent rather than blanking the label', () => {
    const { result } = render({
      project: { workingDirectory: '~/dev/project-root' },
      orchestrationSessions: [{ threadId: chatSession.id, cwd: '   ' }] as any,
    });

    expect(result.current.sessionDisplayCwd).toBe('~/dev/project-root');
  });

  /**
   * archive#3213: the same correlation now also carries the session's
   * lifecycle to `ChatDockBody`'s failure banner. Without this the dock has no
   * record to fold and renders nothing on a cold arrival at a failed session —
   * the reported defect.
   */
  test('exposes the correlated server session record, not just its cwd', () => {
    const failed = {
      threadId: chatSession.id,
      cwd: '/tmp/s1146-elsewhere',
      lifecycleState: 'failed',
      blockedReason: 'ECONNREFUSED api.example.com:443',
    };

    const { result } = render({ orchestrationSessions: [failed] as any });

    expect(result.current.activeOrchestrationSession).toBe(failed);
  });

  test('prefers the current lineage Session over the durable Conversation id', () => {
    const current = {
      threadId: 'session-current',
      cwd: '/tmp/current-session',
      lifecycleState: 'running',
    };
    const { result } = render({
      sessions: [
        {
          ...chatSession,
          conversationId: 'conversation-root',
          currentSessionId: 'session-current',
        },
      ],
      orchestrationSessions: [
        { threadId: 'conversation-root', cwd: '/tmp/stale-root' },
        current,
      ] as any,
    });

    expect(result.current.activeOrchestrationSession).toBe(current);
    expect(result.current.sessionDisplayCwd).toBe('/tmp/current-session');
  });

  test('a session that does not correlate is reported as no record, never the wrong one', () => {
    const { result } = render({
      orchestrationSessions: [
        { threadId: 'some-other-thread', lifecycleState: 'failed' },
      ] as any,
    });

    expect(result.current.activeOrchestrationSession).toBeNull();
  });

  // `orchestrationSessions` is `[]` while the query is pending
  // and while it has failed, so "not in this array" answered a different
  // question from "the serving Station has no such session". The dock read
  // the first as the second and claimed "Session record missing" on every
  // reload of a healthy session.
  test.each([
    ['pending', 'pending'],
    ['error', 'error'],
    ['success', 'absent'],
  ])(
    'reads a not-found session under query status %s as %s',
    (status, expected) => {
      const { result } = render({
        orchestrationSessions: [] as any,
        orchestrationSessionsStatus: status as never,
      });

      expect(result.current.activeOrchestrationSession).toBeNull();
      expect(result.current.activeOrchestrationSessionRead).toBe(expected);
    },
  );

  // Post-send invalidate: `status` stays `success` with the pre-child cache
  // while the refetch is in flight. That window must read as `pending`
  // (skeleton), never as established `absent` ("Session record missing").
  test.each([
    ['success', true, 'pending'],
    ['success', false, 'absent'],
    ['error', true, 'pending'],
    ['error', false, 'error'],
  ])(
    'reads a not-found session under query status %s fetching %s as %s',
    (status, fetching, expected) => {
      const { result } = render({
        orchestrationSessions: [] as any,
        orchestrationSessionsStatus: status as never,
        orchestrationSessionsFetching: fetching,
      });

      expect(result.current.activeOrchestrationSession).toBeNull();
      expect(result.current.activeOrchestrationSessionRead).toBe(expected);
    },
  );

  test('a found session reads present regardless of the query status field', () => {
    const { result } = render({
      orchestrationSessions: [{ threadId: chatSession.id }] as any,
      orchestrationSessionsStatus: 'pending' as never,
    });

    expect(result.current.activeOrchestrationSessionRead).toBe('present');
  });

  test('git speaks about the folder the chat works in, its separate copy too', () => {
    const project = { workingDirectory: '~/dev/project-root' };
    render({
      project,
      orchestrationSessions: [
        { threadId: chatSession.id, cwd: '/work/project-root-copies/chat-1' },
      ] as any,
    });
    expect(new Set(queryState.gitStatusArgs)).toEqual(
      new Set(['/work/project-root-copies/chat-1']),
    );

    // A Session that has just taken over and names no folder yet: the chat
    // still works where it worked, as the tools beside it say too.
    queryState.gitStatusArgs = [];
    render({
      project,
      orchestrationSessions: [
        {
          threadId: chatSession.id,
          conversationId: 'lineage',
          createdAt: '2026-12-24T10:00:00.000Z',
        },
        {
          threadId: 'before',
          conversationId: 'lineage',
          cwd: '/work/project-root-copies/chat-1',
          createdAt: '2026-12-24T09:00:00.000Z',
        },
      ] as any,
      sessions: [{ ...chatSession, conversationId: 'lineage' }],
    } as any);
    expect(new Set(queryState.gitStatusArgs)).toEqual(
      new Set(['/work/project-root-copies/chat-1']),
    );

    // Before its first message a chat has no folder of its own.
    queryState.gitStatusArgs = [];
    render({ project, orchestrationSessions: [] });
    expect(new Set(queryState.gitStatusArgs)).toEqual(
      new Set(['~/dev/project-root']),
    );
  });
});
