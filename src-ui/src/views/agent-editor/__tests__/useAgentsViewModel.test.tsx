/**
 * @vitest-environment jsdom
 *
 * and for the Agents view model.
 *
 * after Create, the list must already contain the new Agent and it must
 * be the selected one, with no reload; and "Loading agent…" must be BOUNDED.
 * A detail read that never resolves used to leave that line on screen forever
 * with nothing to press.
 *
 * `engineDefault` is no longer a lock. It used to be, and a fresh
 * install's only four agents therefore opened as a six-tab editor with every
 * field disabled, a dead Delete, and a Save styled as an active primary that
 * could never save. The Skills tab's `+ Add` keys off the same `locked`, which
 * is why no skill could be attached to anything on a fresh home.
 */

import { StationHttpError } from '@kontourai/station-sdk/client';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { AgentData } from '../../../contexts/AgentsContext';
import { toastStore } from '../../../contexts/ToastContext';

const state = {
  agents: [] as AgentData[],
  selectedId: null as string | null,
  detail: undefined as unknown,
  detailDataUpdatedAt: 0,
  detailFetchedAfterMount: false,
  detailLoading: false,
  detailFetching: false,
  detailError: undefined as unknown,
  toolsFailed: false,
  toolsPending: false,
  toolsError: undefined as unknown,
  toolsFailureReason: undefined as unknown,
  catalogReconciling: false,
  catalogUpdatedAt: 1,
  /** The `dirty` the unsaved guard was last rendered with. */
  guardDirty: false,
};

const createAgent = vi.fn();
const updateAgent = vi.fn();
const materializeEngineAgent = vi.fn();
const deleteAgent = vi.fn();
const select = vi.fn((slug: string) => {
  state.selectedId = slug;
});
const navigate = vi.fn();

// Resolved queries retain their data identity across renders. Pending tools
// also exercise the real query's undefined data state below.
const CONNECTIONS = [
  {
    id: 'claude',
    kind: 'agent',
    type: 'claude',
    status: 'ready',
    enabled: true,
    capabilities: ['agent-runtime'],
    config: {},
  },
];
/** §4's Create gate asks whether Station's engine has a model to answer on. */
const MODEL_CONNECTIONS = [
  {
    id: 'stub-compat',
    kind: 'model',
    type: 'openai-compat',
    name: 'Stub compat',
    enabled: true,
    status: 'ready',
    capabilities: ['llm'],
    config: {},
  },
];
const EMPTY: never[] = [];
const refetchAgent = vi.fn();
/** Reads one agent by name, whichever is on screen. */
const readAgent = vi.fn();
const refetchCatalog = vi.fn();
const refetchAgentTools = vi.fn();
const useAgentToolsQuery = vi.fn();

vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'ui-scope-test-authority',
    isCurrent: () => true,
  }),
}));

vi.mock('@kontourai/station-sdk', async (original) => ({
  StationHttpError: (await original<typeof import('@kontourai/station-sdk')>())
    .StationHttpError,
  useEngineConnectionsQuery: () => ({ data: CONNECTIONS, isSuccess: true }),
  useModelPickerCatalogQuery: () => ({
    data: { agentConnections: CONNECTIONS },
    isSuccess: true,
  }),
  useModelConnectionsQuery: () => ({ data: MODEL_CONNECTIONS }),
  useAgentsQuery: () => ({
    data: state.agents,
    catalogState: state.catalogReconciling ? 'reconciling' : undefined,
    dataUpdatedAt: state.catalogUpdatedAt,
    isSuccess: true,
    refetch: refetchCatalog,
  }),
  useAgentQuery: () => ({
    data: state.detail,
    dataUpdatedAt: state.detailDataUpdatedAt,
    isError: state.detailError !== undefined,
    isFetchedAfterMount: state.detailFetchedAfterMount,
    isPending: state.detailLoading,
    isSuccess: state.detail !== undefined && state.detailError === undefined,
    isLoading: state.detailLoading,
    isFetching: state.detailFetching,
    error: state.detailError,
    refetch: refetchAgent,
  }),
  agentQueries: {
    agent: (slug: string) => ({ queryFn: () => readAgent(slug) }),
  },
  isAgentToolsActivatingError: (error: unknown) =>
    (error as { activating?: boolean } | undefined)?.activating === true,
  useAgentTemplatesQuery: () => ({ data: EMPTY }),
  useAgentToolsQuery: (...args: unknown[]) => {
    useAgentToolsQuery(...args);
    return {
      data: state.toolsPending ? undefined : EMPTY,
      isError: state.toolsFailed,
      error: state.toolsError,
      failureReason: state.toolsFailureReason,
      refetch: refetchAgentTools,
    };
  },
  useIntegrationsQuery: () => ({ data: EMPTY }),
  useProjectsQuery: () => ({ data: EMPTY }),
  useSkillsQuery: () => ({ data: EMPTY }),
  useMaterializeEngineAgentMutation: () => ({
    mutateAsync: materializeEngineAgent,
    isPending: false,
  }),
  useCreateAgentDetailedMutation: () => ({ mutateAsync: createAgent }),
  useUpdateAgentMutation: () => ({ mutateAsync: updateAgent }),
  useDeleteAgentMutation: () => ({ mutateAsync: deleteAgent }),
}));
vi.mock('../../../contexts/ConfigContext', () => ({ useConfig: () => ({}) }));
vi.mock('../../../contexts/navigation-store', () => ({
  navigationStore: { navigate },
}));
vi.mock('../../../hooks/useAIEnrich', () => ({
  useAIEnrich: () => ({ enrich: vi.fn(), isEnriching: false }),
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => undefined,
}));
vi.mock('../../../hooks/useUnsavedGuard', () => ({
  useUnsavedGuard: (dirty: boolean) => {
    state.guardDirty = dirty;
    return {
      guard: (cb: () => void) => cb(),
      DiscardModal: () => null,
    };
  },
}));
vi.mock('../../../hooks/useUrlSelection', () => ({
  useUrlSelection: () => ({
    selectedId: state.selectedId,
    select,
    deselect: vi.fn(() => {
      state.selectedId = null;
    }),
  }),
}));

const { resolveAuthoritativeLoadedAgent, useAgentsViewModel } = await import(
  '../useAgentsViewModel'
);

function agent(overrides: Record<string, unknown>): AgentData {
  return { slug: 'a', name: 'A', ...overrides } as unknown as AgentData;
}

beforeEach(() => {
  sessionStorage.clear();
  state.agents = [];
  state.selectedId = null;
  state.detail = undefined;
  state.detailDataUpdatedAt = 0;
  state.detailFetchedAfterMount = false;
  state.detailLoading = false;
  state.detailFetching = false;
  state.detailError = undefined;
  state.toolsFailed = false;
  state.toolsPending = false;
  state.toolsError = undefined;
  state.toolsFailureReason = undefined;
  state.catalogReconciling = false;
  state.catalogUpdatedAt = 1;
  refetchCatalog.mockClear();
  createAgent.mockReset().mockResolvedValue({ data: { slug: 'writer' } });
  updateAgent.mockReset().mockResolvedValue({ data: {} });
  deleteAgent.mockReset().mockResolvedValue(undefined);
  materializeEngineAgent
    .mockReset()
    .mockResolvedValue({ data: { slug: 'claude-code' }, created: true });
  select.mockClear();
  navigate.mockClear();
  useAgentToolsQuery.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  MODEL_CONNECTIONS.splice(1);
});

const editorAuthority = {
  apiBase: 'http://station.test',
  authorityKey: 'station-edit',
  isCurrent: () => true,
};

function render(
  authority:
    | Parameters<typeof useAgentsViewModel>[0]['authority']
    | null = editorAuthority,
) {
  const freshDetail =
    state.detail !== undefined &&
    state.detailError === undefined &&
    !state.detailLoading &&
    state.detailDataUpdatedAt === 0;
  const pendingDetail = state.detail;
  if (freshDetail) state.detail = undefined;
  const rendered = renderHook(() =>
    useAgentsViewModel({
      agents: state.agents,
      onNavigate: vi.fn(),
      authority: authority ?? undefined,
    }),
  );
  if (freshDetail) {
    act(() => {
      state.detail = pendingDetail;
      state.detailDataUpdatedAt = 1;
      state.detailFetchedAfterMount = true;
      rendered.rerender();
    });
  }
  return rendered;
}

test('a pending tools query does not prevent fresh agent detail from becoming editable', () => {
  state.selectedId = 'writer';
  state.detail = agent({ slug: 'writer', name: 'Writer' });
  state.toolsPending = true;
  let renders = 0;
  // Bound the old render loop so this regression fails without exhausting the
  // worker. A real pending or disabled query supplies undefined, not [].
  useAgentToolsQuery.mockImplementation(() => {
    if (++renders > 40) throw new Error('Agent editor render loop');
  });

  const { result, rerender } = render();
  expect(result.current.form.name).toBe('Writer');
  expect(result.current.isLoading).toBe(false);
  expect(result.current.integrationTools).toEqual({});
  rerender();
  expect(result.current.form.name).toBe('Writer');
});

describe('creating and opening an agent', () => {
  test('an explicitly broken provider refuses Create with an actionable error', async () => {
    MODEL_CONNECTIONS.push({
      id: 'broken-model',
      kind: 'model',
      type: 'openai-compat',
      name: 'Broken model',
      enabled: true,
      status: 'error',
      capabilities: ['llm'],
      config: {},
    });
    const { result } = render();
    act(() => {
      result.current.handleNew();
      result.current.setForm((form) => ({
        ...form,
        slug: 'writer',
        name: 'Writer',
        prompt: 'Write.',
        execution: {
          ...form.execution,
          modelConnectionId: 'broken-model',
        },
      }));
    });

    await act(async () => {
      await result.current.handleSave();
    });
    expect(createAgent).not.toHaveBeenCalled();
    expect(result.current.error).toBe(
      'Choose a ready engine or provider under Runs on.',
    );
  });

  test('the created slug comes from the response, not the typed form', async () => {
    // The server owns slug assignment; keying selection off the form would
    // select a slug that may not be the one persisted.
    createAgent.mockResolvedValue({ data: { slug: 'writer-2' } });
    const { result } = render();
    act(() => {
      result.current.handleNew();
    });
    act(() => {
      result.current.setForm((form) => ({
        ...form,
        slug: 'writer',
        name: 'Writer',
        prompt: 'Write.',
        // A ready engine binding: `validate` refuses to save without one.
        execution: { ...form.execution, agentConnectionId: 'claude' },
      }));
    });
    // The navigation is DEFERRED past the unsaved-changes guard on purpose
    // (see `handleSave`): inside the save handler the form still reads dirty,
    // `navigationStore.navigate` hands the navigation to the discard prompt,
    // and the app sits on `/agents/new` with the create form already torn
    // down. Asserting only that it eventually happens would not catch a
    // revert to the synchronous call, so this pins BOTH: nothing during the
    // save, then the created slug once the form is clean.
    await act(async () => {
      await result.current.handleSave();
      expect(navigate).not.toHaveBeenCalled();
    });
    expect(createAgent).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(navigate).toHaveBeenLastCalledWith('/agents/writer-2', {
        created: '1',
      }),
    );
  });
});

describe('AC5 — a tools read that lands mid-activation is a wait, not an error', () => {
  // A create now returns as soon as its write is durable, so opening the new
  // Agent immediately can outrun its activation and the tools read answers
  // 503. Showing an empty tool list would read as "this Agent has no tools",
  // and an error would name a failure that has not happened.
  const activating = { activating: true };

  test.each([
    ['the catalog has no selected row', [], false],
    [
      'the selected row is from a reconciling catalog',
      [agent({ slug: 'writer', name: 'Writer', engineId: 'station' })],
      true,
    ],
  ])(
    '%s does not request runtime tools',
    (_case, agents, catalogReconciling) => {
      state.selectedId = 'writer';
      state.agents = agents;
      state.catalogReconciling = catalogReconciling;

      render();

      expect(useAgentToolsQuery).toHaveBeenLastCalledWith(
        'writer',
        expect.objectContaining({ enabled: false }),
      );
    },
  );

  test('a refreshing list is read again until it settles, without Retry', () => {
    vi.useFakeTimers();
    state.agents = [agent({ slug: 'writer', engineId: 'station' })];
    state.selectedId = 'writer';
    state.detail = state.agents[0];
    state.detailFetchedAfterMount = true;
    state.catalogReconciling = true;
    const view = render();
    expect(view.result.current.readinessAgent).toBeUndefined();
    act(() => vi.advanceTimersByTime(1_000));
    expect(refetchCatalog).toHaveBeenCalledTimes(1);

    // Still refreshing: the next answer arms one more read.
    state.catalogUpdatedAt = 2;
    view.rerender();
    act(() => vi.advanceTimersByTime(1_000));
    expect(refetchCatalog).toHaveBeenCalledTimes(2);

    state.catalogReconciling = false;
    state.catalogUpdatedAt = 3;
    view.rerender();
    expect(view.result.current.readinessAgent?.slug).toBe('writer');
    act(() => vi.advanceTimersByTime(10_000));
    expect(refetchCatalog).toHaveBeenCalledTimes(2);
  });

  test('a stable selected Station row requests its runtime tools', () => {
    state.selectedId = 'writer';
    state.agents = [
      agent({ slug: 'writer', name: 'Writer', engineId: 'station' }),
    ];

    render();

    expect(useAgentToolsQuery).toHaveBeenLastCalledWith(
      'writer',
      expect.objectContaining({ enabled: true }),
    );
  });

  test('while the retry is in flight the pane reports activating, not failure', () => {
    state.agents = [
      agent({ slug: 'writer', name: 'Writer', engineId: 'station' }),
    ];
    state.selectedId = 'writer';
    state.detail = { slug: 'writer', name: 'Writer' };
    // react-query keeps `error` null while it is still retrying; the last
    // attempt's reason is the only signal that says "still trying".
    state.toolsFailureReason = activating;
    const { result } = render();
    expect(result.current.toolsActivating).toBe(true);
    expect(result.current.toolsActivationTimedOut).toBe(false);
  });

  test('once the retries are spent it stops implying it might still arrive', () => {
    state.agents = [
      agent({ slug: 'writer', name: 'Writer', engineId: 'station' }),
    ];
    state.selectedId = 'writer';
    state.detail = { slug: 'writer', name: 'Writer' };
    state.toolsFailed = true;
    state.toolsError = activating;
    const { result } = render();
    expect(result.current.toolsActivating).toBe(false);
    expect(result.current.toolsActivationTimedOut).toBe(true);
  });

  test('an abandoned activation surfaces the reason and a retry', () => {
    // The catalog carries the runtime's own record. "Hasn't finished
    // activating" was true for a while and then became a lie; this is the
    // state that replaces it, and it has an action.
    state.agents = [
      agent({
        slug: 'writer',
        name: 'Writer',
        engineId: 'station',
        activationFailure: {
          reason: 'prompt template references a missing variable',
          at: '2026-08-20T00:00:00.000Z',
        },
      }),
    ];
    state.selectedId = 'writer';
    state.detail = { slug: 'writer', name: 'Writer' };
    const { result } = render();
    expect(result.current.activationFailure).toMatchObject({
      reason: 'prompt template references a missing variable',
    });
    expect(typeof result.current.onRetryActivation).toBe('function');
    act(() => {
      result.current.onRetryActivation();
    });
    expect(refetchAgent).toHaveBeenCalled();
  });

  test('a healthy agent carries no activation failure', () => {
    state.agents = [
      agent({ slug: 'writer', name: 'Writer', engineId: 'station' }),
    ];
    state.selectedId = 'writer';
    state.detail = { slug: 'writer', name: 'Writer' };
    const { result } = render();
    expect(result.current.activationFailure).toBeUndefined();
  });

  test('a non-activating tools failure claims neither state', () => {
    // A 409 is a real answer about a genuinely inactive Agent; retrying it or
    // calling it "activating" would both be wrong.
    state.agents = [
      agent({ slug: 'writer', name: 'Writer', engineId: 'station' }),
    ];
    state.selectedId = 'writer';
    state.detail = { slug: 'writer', name: 'Writer' };
    state.toolsFailed = true;
    state.toolsError = { activating: false };
    const { result } = render();
    expect(result.current.toolsActivating).toBe(false);
    expect(result.current.toolsActivationTimedOut).toBe(false);
  });
});

describe('AC5 — "Loading agent…" is bounded', () => {
  test('a detail read that never resolves becomes an actionable failure state', async () => {
    vi.useFakeTimers();
    state.selectedId = 'writer';
    state.detailLoading = true;
    const { result, rerender } = render();
    expect(result.current.isLoading).toBe(true);
    expect(result.current.loadError).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(9_000);
    });
    rerender();
    // The spinner stops claiming progress it is not making, and the pane
    // gets an error state with Retry / Back instead.
    expect(result.current.isLoading).toBe(false);
    expect(result.current.loadError).toMatch(/longer than expected/i);
  });

  test('a read that answers inside the window never degrades', async () => {
    vi.useFakeTimers();
    state.selectedId = 'writer';
    state.detailLoading = true;
    const { result, rerender } = render();
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });
    state.detailLoading = false;
    state.detail = { slug: 'writer', name: 'Writer' };
    state.detailDataUpdatedAt = 1;
    state.detailFetchedAfterMount = true;
    act(() => rerender());
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    rerender();
    expect(result.current.isLoading).toBe(false);
    expect(result.current.loadError).toBeNull();
  });
});

describe('AC7 — engineDefault is not a lock', () => {
  test('a materialized engine agent is editable, deletable, and can add skills', async () => {
    // `locked` gates Save, Delete, and the Skills tab's `+ Add`.
    state.agents = [
      agent({
        slug: 'claude-code',
        name: 'Claude Code',
        execution: { agentConnectionId: 'claude' },
      }),
    ];
    state.selectedId = 'claude-code';
    const { result } = render();
    expect(result.current.locked).toBe(false);
    expect(result.current.selectedIsUnmaterializedEngine).toBe(false);
  });

  test('`locked` is blind to engineDefault — the same Agent locks the same either way', () => {
    // The property, stated so re-adding the flag to `locked` cannot pass:
    // ownership (plugin / ACP connection) decides, and nothing else.
    const base = {
      slug: 'claude-code',
      name: 'Claude Code',
      execution: { agentConnectionId: 'claude' },
    };
    state.agents = [agent(base)];
    state.selectedId = 'claude-code';
    const plain = render();
    const withoutFlag = plain.result.current.locked;

    state.agents = [agent({ ...base, engineDefault: true })];
    const flagged = render();
    expect(flagged.result.current.locked).toBe(withoutFlag);
    expect(withoutFlag).toBe(false);
  });

  test.each([
    ['Agent not found', true],
    ['Service unavailable', false],
  ] as const)(
    'Back to agents after %s refreshes only a missing record',
    (message, missing) => {
      state.agents = [agent({ slug: 'writer' })];
      state.selectedId = 'writer';
      state.detailError = new Error(message);
      const { result } = render();
      expect(result.current.notFound).toBe(missing);
      expect(refetchCatalog).not.toHaveBeenCalled();
      act(() => result.current.handleDeselect());
      expect(refetchCatalog).toHaveBeenCalledTimes(missing ? 1 : 0);
    },
  );

  test('an engine identity with no file gets a Not-set-up pane, not a dead editor', () => {
    state.agents = [
      agent({
        slug: 'claude',
        name: 'Claude Code',
        engineDefault: true,
        execution: { agentConnectionId: 'claude' },
        available: false,
        unavailableReason: "Agent 'claude' has no authored Agent definition.",
        enable: { engineConnectionId: 'claude' },
      }),
    ];
    state.selectedId = 'claude';
    // The detail read 404s for an identity with no file; that must not read
    // as "Agent not found".
    state.detailError = new Error('Agent not found');
    const { result } = render();
    expect(result.current.selectedIsUnmaterializedEngine).toBe(true);
    expect(result.current.notFound).toBe(false);
    expect(result.current.readinessAgent).toMatchObject({
      available: false,
      unavailableReason: "Agent 'claude' has no authored Agent definition.",
      enable: { engineConnectionId: 'claude' },
    });
    act(() => result.current.handleDeselect());
    expect(refetchCatalog).not.toHaveBeenCalled();
  });

  test('its Enable materializes the engine and selects the resulting Agent', async () => {
    state.agents = [
      agent({
        slug: 'claude',
        name: 'Claude Code',
        engineDefault: true,
        execution: { agentConnectionId: 'claude' },
        available: false,
        unavailableReason: 'no definition',
        enable: { engineConnectionId: 'claude' },
      }),
    ];
    state.selectedId = 'claude';
    const { result } = render();
    await act(async () => {
      result.current.handleEnableSelected();
    });
    await waitFor(() =>
      expect(materializeEngineAgent).toHaveBeenCalledWith('claude'),
    );
    expect(select).toHaveBeenLastCalledWith('claude-code');
    // The picker's Enable posts the same thing — see NewChatModal's suite.
    expect(createAgent).not.toHaveBeenCalled();
  });

  test('Enable cannot reopen an engine after leaving its setup page', async () => {
    state.agents = [
      agent({
        slug: 'claude',
        engineDefault: true,
        available: false,
        enable: { engineConnectionId: 'claude' },
      }),
    ];
    state.selectedId = 'claude';
    const { result, rerender } = render();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    materializeEngineAgent.mockImplementationOnce(async () => {
      await pending;
      return { data: { slug: 'claude-code' } };
    });
    act(() => result.current.handleEnableSelected());
    expect(materializeEngineAgent).toHaveBeenCalledWith('claude');
    state.selectedId = null;
    rerender();
    await act(async () => {
      finish();
      await pending;
    });
    expect(select).not.toHaveBeenCalled();
    expect(state.selectedId).toBeNull();
  });

  // #2708 A-3a: an Enable refused by the validation middleware, as the REAL
  // agent fetcher throws it, reads as the server's reason.
  test('a refused Enable shows the reason from the real agent fetcher', async () => {
    const { materializeEngineAgent: realMaterialize } = await import(
      '@kontourai/station-sdk/client'
    );
    const refusal = await realValidationRefusal(
      () => realMaterialize('http://station.test', 'claude'),
      'Choose a detected engine.',
      'engineId',
    );
    materializeEngineAgent.mockRejectedValueOnce(refusal);
    state.agents = [
      agent({
        slug: 'claude',
        name: 'Claude Code',
        engineDefault: true,
        execution: { agentConnectionId: 'claude' },
        available: false,
        unavailableReason: 'no definition',
        enable: { engineConnectionId: 'claude' },
      }),
    ];
    state.selectedId = 'claude';
    const { result } = render();
    await act(async () => {
      await result.current.handleEnableSelected();
    });

    expect(result.current.error).toBe('Choose a detected engine.');
  });

  test('a read-only ACP agent keeps its lock and gets a Connections action', () => {
    state.agents = [
      agent({
        slug: 'opencode',
        name: 'OpenCode',
        engineConnectionType: 'acp',
        provenance: {
          origin: 'engine-detection',
          engineId: 'oc',
          detectedAt: '2026-01-01T00:00:00Z',
        },
        execution: { agentConnectionId: 'oc' },
      }),
    ];
    state.selectedId = 'opencode';
    const { result } = render();
    expect(result.current.locked).toBe(true);
    act(() => {
      result.current.handleConfigureConnection();
    });
    expect(navigate).toHaveBeenCalledWith('/customize/engines/oc');
  });
});

describe('persisted detail remains authoritative while the collection reconciles', () => {
  test('a successful mismatch suppresses established authority before effect cleanup', () => {
    const established = agent({ slug: 'writer', name: 'Writer' });
    expect(
      resolveAuthoritativeLoadedAgent(
        { generation: 3, agent: established },
        3,
        'writer',
        true,
      ),
    ).toBeUndefined();
    expect(
      resolveAuthoritativeLoadedAgent(
        { generation: 3, agent: established },
        3,
        'writer',
        false,
      ),
    ).toBe(established);
  });

  test('a cached exact detail cannot authorize the editor before a mount refresh', async () => {
    state.selectedId = 'writer';
    state.agents = [];
    state.detail = agent({
      slug: 'writer',
      name: 'Stale Writer',
      description: 'Before the saved update',
    });
    state.detailDataUpdatedAt = 1;
    state.detailFetchedAfterMount = false;
    state.detailFetching = true;

    const { result } = render();

    expect(result.current.selectedAgent).toBeUndefined();
    expect(result.current.form.name).toBe('');
    expect(result.current.isLoading).toBe(true);
    await act(async () => {
      await result.current.handleSave();
    });
    expect(updateAgent).not.toHaveBeenCalled();
  });

  test('a completed data update can establish authority when fetched-after-mount resets', () => {
    state.selectedId = 'writer';
    state.detail = agent({ slug: 'writer', name: 'Cached Writer' });
    state.detailDataUpdatedAt = 1;
    state.detailFetchedAfterMount = false;
    state.detailFetching = true;
    const { result, rerender } = render();
    expect(result.current.selectedAgent).toBeUndefined();

    act(() => {
      state.detail = agent({ slug: 'writer', name: 'Fresh Writer' });
      state.detailDataUpdatedAt = 2;
      state.detailFetching = false;
      // Query observer remounts can reset this flag after the response; the
      // advanced data timestamp remains the positive completion signal.
      state.detailFetchedAfterMount = false;
      rerender();
    });
    expect(result.current.selectedAgent?.name).toBe('Fresh Writer');
  });

  test('a newer exact detail establishes authority during a later background fetch', () => {
    state.selectedId = 'writer';
    state.detail = agent({ slug: 'writer', name: 'Cached Writer' });
    state.detailDataUpdatedAt = 1;
    state.detailFetchedAfterMount = false;
    state.detailFetching = true;
    const { result, rerender } = render();
    expect(result.current.selectedAgent).toBeUndefined();

    act(() => {
      state.detail = agent({ slug: 'writer', name: 'Fresh Writer' });
      state.detailDataUpdatedAt = 2;
      // Catalog reconciliation can invalidate this query immediately after a
      // successful response. The newer exact data remains valid authority
      // while that subsequent fetch is active.
      state.detailFetching = true;
      rerender();
    });

    expect(result.current.selectedAgent?.name).toBe('Fresh Writer');
    expect(result.current.isLoading).toBe(false);
  });

  test('a cancelled fetch cannot promote unchanged cached detail', () => {
    state.selectedId = 'writer';
    state.detail = agent({ slug: 'writer', name: 'Cached Writer' });
    state.detailDataUpdatedAt = 1;
    state.detailFetchedAfterMount = false;
    state.detailFetching = true;
    const { result, rerender } = render();
    expect(result.current.selectedAgent).toBeUndefined();

    act(() => {
      state.detailFetching = false;
      // Cancellation restores the prior successful query state without a
      // data update or an error. Request start alone must not authorize it.
      state.detailFetchedAfterMount = false;
      rerender();
    });
    expect(result.current.selectedAgent).toBeUndefined();
    expect(result.current.isLoading).toBe(true);
  });

  test('a failed first mount refresh cannot promote cached detail into write authority', async () => {
    state.selectedId = 'writer';
    state.agents = [];
    state.detail = agent({
      slug: 'writer',
      name: 'Stale Writer',
      description: 'Before the saved update',
    });
    // TanStack reports fetched-after-mount for this error update even though
    // the only data is still the pre-mount cache entry.
    state.detailDataUpdatedAt = 1;
    state.detailFetchedAfterMount = true;
    state.detailError = new Error('Refresh failed');

    const { result } = render();

    expect(result.current.selectedAgent).toBeUndefined();
    expect(result.current.form.name).toBe('');
    expect(result.current.loadError).toBe('Try again in a moment.');
    await act(async () => {
      await result.current.handleSave();
    });
    expect(updateAgent).not.toHaveBeenCalled();
  });

  test('A to pending B to cached A requires a new A response', () => {
    state.selectedId = 'agent-a';
    state.detail = agent({ slug: 'agent-a', name: 'Agent A' });
    const { result, rerender } = render();
    expect(result.current.selectedAgent?.slug).toBe('agent-a');

    act(() => {
      state.selectedId = 'agent-b';
      state.detail = undefined;
      state.detailDataUpdatedAt = 0;
      state.detailFetchedAfterMount = false;
      state.detailLoading = true;
      rerender();
    });
    expect(result.current.selectedAgent).toBeUndefined();

    act(() => {
      state.selectedId = 'agent-a';
      state.detail = agent({ slug: 'agent-a', name: 'Cached Agent A' });
      state.detailDataUpdatedAt = 1;
      state.detailFetchedAfterMount = false;
      state.detailLoading = false;
      state.detailFetching = true;
      rerender();
    });
    expect(result.current.selectedAgent).toBeUndefined();
    expect(result.current.isLoading).toBe(true);
  });

  test('leaving a record by URL drops its unsaved edit and its errors', () => {
    // #2992: Agents keeps one surface across its routes, so this hook now
    // outlives a selection. Back/Forward does not pass the discard guard, and
    // an edit left dirty kept the guard armed for a form nobody could see.
    state.selectedId = 'agent-a';
    state.detail = agent({ slug: 'agent-a', name: 'Agent A' });
    const { result, rerender } = render();
    act(() => {
      result.current.setIsLocked(false);
      result.current.setForm((current) => ({ ...current, name: 'Edited' }));
    });
    expect(result.current.dirty).toBe(true);

    act(() => {
      state.selectedId = null;
      state.detail = undefined;
      rerender();
    });
    expect(result.current.dirty).toBe(false);
    expect(result.current.form.name).toBe('');
    expect(result.current.isLocked).toBe(true);
    expect(result.current.validationErrors).toEqual({});
  });

  test('coming back to a cached Agent asks for the response its authority needs', () => {
    // Found live: A -> B -> A ended on "Couldn't load agent" once the surface
    // stopped remounting, because a fresh cache entry is not refetched on a
    // key change and nothing else asked.
    state.selectedId = 'agent-a';
    state.detail = agent({ slug: 'agent-a', name: 'Agent A' });
    refetchAgent.mockClear();
    const { rerender } = render();
    // The mount itself is `refetchOnMount`'s job, not this request's.
    expect(refetchAgent).not.toHaveBeenCalled();

    act(() => {
      state.selectedId = 'agent-b';
      state.detail = undefined;
      state.detailLoading = true;
      rerender();
    });
    expect(refetchAgent).toHaveBeenCalledTimes(1);

    act(() => {
      state.selectedId = 'agent-a';
      state.detail = agent({ slug: 'agent-a', name: 'Cached Agent A' });
      state.detailFetchedAfterMount = false;
      state.detailLoading = false;
      rerender();
    });
    expect(refetchAgent).toHaveBeenCalledTimes(2);
    expect(refetchAgent).toHaveBeenLastCalledWith({ cancelRefetch: false });
    // A rerender of the same selection does not ask again.
    rerender();
    expect(refetchAgent).toHaveBeenCalledTimes(2);
  });

  test('selecting away from an unsaved edit asks through the route guard only', () => {
    // The route change is what the unsaved guard arbitrates. When the hook
    // also held the navigation behind its own prompt, one decision took two
    // "Discard?" dialogs: its own, then the route guard's.
    state.selectedId = 'agent-a';
    state.detail = agent({ slug: 'agent-a', name: 'Agent A' });
    const { result } = render();
    act(() => {
      result.current.setForm((current) => ({ ...current, name: 'Edited' }));
    });
    expect(result.current.dirty).toBe(true);
    select.mockClear();

    act(() => result.current.handleNew());
    expect(select).toHaveBeenLastCalledWith('new');
    // Still the loaded record until the navigation is admitted.
    expect(result.current.isCreating).toBe(false);
  });

  test('a save that settles after the reader moved on leaves the new record clean', async () => {
    // The hook outlives a selection (#2992), so the awaited half of a save
    // can land on a different record: its snapshot made that record read
    // dirty against a form it never had.
    state.selectedId = 'agent-a';
    state.detail = agent({
      slug: 'agent-a',
      name: 'Agent A',
      prompt: 'Answer.',
    });
    let settle: (value: { data: object }) => void = () => {};
    updateAgent.mockImplementation(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    const { result, rerender } = render();
    act(() => {
      result.current.setForm((current) => ({ ...current, name: 'Edited A' }));
    });
    act(() => {
      void result.current.handleSave();
    });
    expect(updateAgent).toHaveBeenCalledTimes(1);

    act(() => {
      state.selectedId = 'agent-b';
      state.detail = undefined;
      state.detailLoading = true;
      rerender();
    });
    act(() => {
      state.detail = agent({
        slug: 'agent-b',
        name: 'Agent B',
        prompt: 'Answer.',
      });
      state.detailDataUpdatedAt = 10;
      state.detailLoading = false;
      rerender();
    });
    expect(result.current.form.name).toBe('Agent B');
    expect(result.current.dirty).toBe(false);

    await act(async () => {
      settle({ data: {} });
    });
    expect(result.current.form.name).toBe('Agent B');
    expect(result.current.dirty).toBe(false);
    expect(result.current.isSaving).toBe(false);
  });

  test('Duplicate from an unsaved edit navigates only once the copy reads clean', () => {
    // The real guard registers with the route store while the form is dirty,
    // so a navigation made in that state is intercepted and asks "Discard?"
    // again — after the reader had already answered the hook's own prompt
    // (the guard here stands in for an answered one). The seam is the state
    // the guard was rendered with when the navigation happened.
    state.selectedId = 'agent-a';
    state.detail = agent({
      slug: 'agent-a',
      name: 'Agent A',
      prompt: 'Answer.',
    });
    const { result } = render();
    act(() => {
      result.current.setForm((current) => ({ ...current, name: 'Edited' }));
    });
    expect(result.current.dirty).toBe(true);
    const guardDirtyAtNavigation: boolean[] = [];
    select.mockImplementation((slug: string) => {
      guardDirtyAtNavigation.push(state.guardDirty);
      state.selectedId = slug;
    });

    act(() =>
      result.current.handleDuplicate(
        agent({ slug: 'agent-a', name: 'Agent A', prompt: 'Answer.' }),
      ),
    );
    expect(select).toHaveBeenCalledExactlyOnceWith('new');
    expect(guardDirtyAtNavigation).toEqual([false]);
    expect(result.current.form.name).toBe('Agent A copy');
    expect(result.current.isCreating).toBe(true);
    select.mockImplementation((slug: string) => {
      state.selectedId = slug;
    });
  });

  test('a successful mismatched detail revokes established authority', () => {
    state.selectedId = 'writer';
    state.detail = agent({ slug: 'writer', name: 'Writer' });
    const { result, rerender } = render();
    expect(result.current.selectedAgent?.slug).toBe('writer');

    act(() => {
      state.detail = agent({ slug: 'someone-else', name: 'Someone else' });
      state.detailDataUpdatedAt = 2;
      rerender();
    });
    expect(result.current.selectedAgent).toBeUndefined();
    expect(result.current.loadError).toMatch(/did not match/i);
  });

  test('a later refresh error retains already-established exact authority', () => {
    state.selectedId = 'writer';
    state.detail = agent({ slug: 'writer', name: 'Writer' });
    const { result, rerender } = render();
    expect(result.current.selectedAgent?.slug).toBe('writer');

    act(() => {
      state.detailError = new Error('Later refresh failed');
      rerender();
    });
    expect(result.current.selectedAgent?.slug).toBe('writer');
    expect(result.current.error).toBe('Try again in a moment.');
  });

  test('an exact loaded custom Agent restores its actions without a collection row', () => {
    state.selectedId = 'writer';
    state.agents = [];
    state.detail = agent({
      slug: 'writer',
      name: 'Writer',
      engineId: 'station',
    });

    const { result } = render();

    expect(result.current.selectedAgent).toBe(state.detail);
    expect(result.current.isAcpManaged).toBe(false);
    expect(result.current.isPlugin).toBe(false);
    expect(result.current.locked).toBe(false);
  });

  test('an exact loaded ACP Agent remains read-only without a collection row', () => {
    state.selectedId = 'opencode';
    state.agents = [];
    state.detail = agent({
      slug: 'opencode',
      name: 'OpenCode',
      engineConnectionType: 'acp',
      provenance: {
        origin: 'engine-detection',
        engineId: 'oc',
        detectedAt: '2026-01-01T00:00:00Z',
      },
      execution: { agentConnectionId: 'oc' },
    });

    const { result } = render();

    expect(result.current.selectedAgent).toBe(state.detail);
    expect(result.current.isAcpManaged).toBe(true);
    expect(result.current.locked).toBe(true);
  });

  test('an exact loaded plugin Agent keeps its ownership lock without a collection row', () => {
    state.selectedId = 'plugin-agent';
    state.agents = [];
    state.detail = agent({
      slug: 'plugin-agent',
      name: 'Plugin Agent',
      plugin: 'example-plugin',
    });

    const { result } = render();

    expect(result.current.selectedAgent).toBe(state.detail);
    expect(result.current.isPlugin).toBe(true);
    expect(result.current.locked).toBe(true);
  });

  test('a mismatched detail cannot hydrate or write the selected route', async () => {
    state.selectedId = 'writer';
    state.agents = [];
    state.detail = agent({ slug: 'someone-else', name: 'Someone else' });

    const { result } = render();

    expect(result.current.selectedAgent).toBeUndefined();
    expect(result.current.form.name).toBe('');
    expect(result.current.loadError).toMatch(/did not match/i);

    act(() => {
      result.current.setForm((form) => ({
        ...form,
        slug: 'writer',
        name: 'Injected Writer',
        prompt: 'This must not be written.',
      }));
    });
    await act(async () => {
      await result.current.handleSave();
    });
    expect(updateAgent).not.toHaveBeenCalled();
  });
});

// archive#3662: an ABSENT engine binding is Station's own engine, not "no
// engine", so the editor must offer the Model-connection choice for it. The
// old predicate answered the other way and the one Agent shape that always
// needs a Model connection was the shape never offered one.
describe('an Agent with no engine binding edits as a Station-engine Agent (archive#3662)', () => {
  test('an absent binding selects the Model-connection engine kind', () => {
    state.selectedId = 'writer';
    state.detail = agent({
      slug: 'writer',
      name: 'Writer',
      execution: { agentConnectionId: '' },
    });
    const { result } = render();
    expect(result.current.form.name).toBe('Writer');
    expect(result.current.engineKind).toBe('model');
  });

  test('a binding to an external engine selects the CLI engine kind', () => {
    state.selectedId = 'writer';
    state.detail = agent({
      slug: 'writer',
      name: 'Writer',
      execution: { agentConnectionId: 'claude' },
    });
    const { result } = render();
    expect(result.current.form.name).toBe('Writer');
    expect(result.current.engineKind).toBe('cli');
  });
});

/**
 * archive#4521: does the editor actually let the user SET the
 * agent's model/provider binding — read from a loaded agent, and written
 * back through the SDK mutation on Save.
 */
describe('the Provider binding round-trips through Save (station#4521 item 2)', () => {
  test('reads the persisted binding into the form on load', () => {
    state.selectedId = 'station';
    state.detail = {
      slug: 'station',
      name: 'Station',
      execution: { agentConnectionId: '', modelConnectionId: 'stub-compat' },
    };
    const { result } = render();
    expect(result.current.form.execution.modelConnectionId).toBe('stub-compat');
  });

  test('a chosen connection is written back through the agent-update contract on Save', async () => {
    state.selectedId = 'station';
    state.detail = {
      slug: 'station',
      name: 'Station',
      // archive#4521: the exact wire shape reported — `execution`
      // OMITTED entirely, not an object with empty strings. A Station agent
      // that has never had its execution configured has no `spec.execution`
      // at all; `formFromAgent` already reads it with optional chaining, so
      // this omission is what actually exercises that path.
      available: false,
      unavailableReason: 'No enabled LLM provider connection is configured.',
      unavailableFix: { kind: 'model-connection' },
    };
    const { result } = render();
    expect(result.current.form.execution.modelConnectionId).toBe('');

    act(() => {
      result.current.setForm((form) => ({
        ...form,
        execution: { ...form.execution, modelConnectionId: 'stub-compat' },
      }));
    });
    expect(result.current.dirty).toBe(true);

    await act(async () => {
      await result.current.handleSave();
    });

    expect(updateAgent).toHaveBeenCalledTimes(1);
    expect(updateAgent).toHaveBeenCalledWith({
      slug: 'station',
      agent: expect.objectContaining({
        execution: expect.objectContaining({
          modelConnectionId: 'stub-compat',
        }),
      }),
      requestScope: editorAuthority,
    });
  });
});

test('Save carries the policy through an approval edit even when its model is unavailable', async () => {
  const sharedTurns = {
    version: 'station.agent-shared-turns/v1',
    mode: 'model-only',
    allowedModelIds: ['offline:latest'],
  };
  state.selectedId = 'writer';
  state.detail = agent({
    slug: 'writer',
    name: 'Writer',
    prompt: 'Write',
    execution: { modelConnectionId: 'offline', sharedTurns },
  });
  const { result } = render();
  act(() =>
    result.current.setForm((form) => ({
      ...form,
      execution: { ...form.execution, approvalMode: 'ask' },
    })),
  );
  await act(async () => {
    await result.current.handleSave();
  });
  expect(updateAgent).toHaveBeenCalledWith({
    slug: 'writer',
    agent: expect.objectContaining({
      execution: expect.objectContaining({
        modelConnectionId: 'offline',
        sharedTurns,
        approvalMode: 'ask',
      }),
      editorSave: { expectedSharedTurns: sharedTurns },
    }),
    requestScope: editorAuthority,
  });
});

describe('the built-in Station Agent saves its fields, not its resolved engine (station#923)', () => {
  test.each([
    { tools: undefined, kept: 1, name: 'is kept until it is settled' },
    {
      tools: { env: { API_KEY: 'secret' } },
      kept: 0,
      name: 'is never kept in the browser when it carries env values',
    },
  ])('an edit whose save is on its way $name', async ({ tools, kept }) => {
    state.selectedId = 'agent-a';
    state.detail = agent({
      slug: 'agent-a',
      name: 'Agent A',
      prompt: 'Answer.',
      toolsConfig: tools,
    });
    updateAgent.mockImplementation(() => new Promise(() => {}));
    const { result, unmount } = render();
    act(() => {
      result.current.setForm((current) => ({ ...current, name: 'Edited A' }));
    });
    act(() => {
      void result.current.handleSave();
    });
    expect(updateAgent).toHaveBeenCalledTimes(1);
    expect(sessionStorage.length).toBe(kept);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('secret');
    unmount();
  });

  test('a save whose answer got lost is looked up once and never sent again by itself', async () => {
    vi.useFakeTimers();
    state.selectedId = 'agent-a';
    state.detail = agent({
      slug: 'agent-a',
      name: 'Agent A',
      prompt: 'Answer.',
    });
    updateAgent.mockRejectedValue(new TypeError('Failed to fetch'));
    const { result, unmount } = render();
    refetchAgent.mockReset().mockResolvedValue({
      isError: false,
      data: agent({ slug: 'agent-a', name: 'Edited A', prompt: 'Answer.' }),
    });
    act(() => {
      result.current.setForm((current) => ({ ...current, name: 'Edited A' }));
    });
    act(() => {
      void result.current.handleSave();
    });
    await act(() => vi.advanceTimersByTimeAsync(2_500));
    expect(result.current.saveState).toEqual({ kind: 'saved' });
    expect(result.current.dirty).toBe(false);
    expect(refetchAgent).toHaveBeenCalledTimes(1);
    expect(updateAgent).toHaveBeenCalledTimes(1);
    unmount();
  });

  test('a save whose answer got lost after the person moved on is read by its own name', async () => {
    vi.useFakeTimers();
    const toast = vi.spyOn(toastStore, 'show');
    state.selectedId = 'agent-a';
    state.detail = agent({
      slug: 'agent-a',
      name: 'Agent A',
      prompt: 'Answer.',
    });
    let lose = (_: Error) => {};
    updateAgent.mockImplementation(
      () =>
        new Promise((_, reject) => {
          lose = reject;
        }),
    );
    readAgent
      .mockReset()
      .mockResolvedValue(
        agent({ slug: 'agent-a', name: 'Edited A', prompt: 'Answer.' }),
      );
    refetchAgent.mockReset();
    const { result, rerender, unmount } = render();
    act(() => {
      result.current.setForm((current) => ({ ...current, name: 'Edited A' }));
    });
    act(() => {
      void result.current.handleSave();
    });
    act(() => {
      state.selectedId = 'agent-b';
      state.detail = undefined;
      state.detailLoading = true;
      rerender();
    });
    act(() => {
      state.detail = agent({ slug: 'agent-b', name: 'Agent B' });
      state.detailDataUpdatedAt = 10;
      state.detailLoading = false;
      rerender();
    });
    // The person starts on the next one while the first is looked up.
    act(() => {
      result.current.setForm((form) => ({ ...form, description: 'New words' }));
    });
    refetchAgent.mockClear();
    await act(async () => {
      lose(new TypeError('Failed to fetch'));
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(readAgent).toHaveBeenCalledExactlyOnceWith('agent-a');
    expect(refetchAgent).not.toHaveBeenCalled();
    expect(updateAgent).toHaveBeenCalledTimes(1);
    // It was saved, so nobody is told anything.
    expect(toast).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
    expect(result.current.form).toMatchObject({
      name: 'Agent B',
      description: 'New words',
    });
    toast.mockRestore();
    unmount();
  });

  test('an unrelated edit succeeds without submitting the projected binding', async () => {
    state.selectedId = 'station';
    state.agents = [
      agent({ slug: 'station', name: 'Station', engineId: 'station' }),
    ];
    state.detail = {
      slug: 'station',
      name: 'Station',
      execution: { agentConnectionId: 'codex' },
    };
    const { result } = render();

    act(() => {
      result.current.setForm((form) => ({
        ...form,
        description: 'Owner-authored description',
      }));
    });
    await act(async () => {
      await result.current.handleSave();
    });

    expect(updateAgent).toHaveBeenCalledTimes(1);
    expect(updateAgent).toHaveBeenCalledWith({
      slug: 'station',
      agent: expect.objectContaining({
        description: 'Owner-authored description',
      }),
      requestScope: editorAuthority,
    });
    expect(JSON.stringify(updateAgent.mock.calls[0][0].agent)).not.toContain(
      'agentConnectionId',
    );
    expect(result.current.error).toBeNull();
  });

  test('the structured refusal renders the short Settings action', async () => {
    state.selectedId = 'station';
    state.detail = { slug: 'station', name: 'Station' };
    updateAgent.mockRejectedValue({
      code: 'STATION_ENGINE_IS_APP_SETTING',
      message: 'server implementation detail must not render',
    });
    const { result } = render();

    act(() => {
      result.current.setForm((form) => ({
        ...form,
        description: 'Trigger save',
      }));
    });
    await act(async () => {
      await result.current.handleSave();
    });

    expect(result.current.saveState).toMatchObject({
      kind: 'refused',
      said: 'Change the built-in Agent engine in Settings, then save your changes again.',
    });
  });

  // #2708 A-3a: a save refused by the validation middleware, as the REAL
  // agent fetcher throws it, reads as the server's reason, not the schema key.
  test('a validation refusal from the real agent fetcher shows its reason', async () => {
    const { updateAgentRaw } = await import('@kontourai/station-sdk/client');
    const refusal = await realValidationRefusal(
      () => updateAgentRaw('http://station.test', 'station', {}),
      'Name must not be empty.',
      'name',
    );
    state.selectedId = 'station';
    state.detail = { slug: 'station', name: 'Station' };
    updateAgent.mockRejectedValue(refusal);
    const { result } = render();

    act(() => {
      result.current.setForm((form) => ({
        ...form,
        description: 'Trigger save',
      }));
    });
    await act(async () => {
      await result.current.handleSave();
    });

    expect(result.current.saveState).toMatchObject({
      kind: 'refused',
      said: 'Name must not be empty.',
    });
  });

  test.each([
    [409, 'Another device changed it', true],
    [403, 'This Agent is managed by your organization.', false],
  ])(
    'a %i before anything was stored keeps the Station’s own reason',
    async (status, reason, retryable) => {
      state.selectedId = 'writer';
      state.detail = { slug: 'writer', name: 'Writer' };
      updateAgent.mockRejectedValue(
        new StationHttpError(status, reason, { persisted: false }),
      );
      const { result } = render();
      act(() => {
        result.current.setForm((form) => ({
          ...form,
          description: 'Trigger save',
        }));
      });
      await act(async () => {
        await result.current.handleSave();
      });
      expect(result.current.saveState).toMatchObject({
        kind: 'refused',
        said: reason,
        retryable,
      });
    },
  );

  test.each([
    {
      slug: 'generated',
      engineConnectionType: 'acp',
      execution: { agentConnectionId: 'oc' },
      provenance: {
        origin: 'engine-detection',
        engineId: 'oc',
        detectedAt: '2026-01-01T00:00:00Z',
      },
    },
    { slug: 'managed', plugin: 'managed-plugin' },
  ])('locked $slug rejects save and delete at the handler', async (record) => {
    state.selectedId = record.slug;
    state.detail = agent({ ...record, prompt: 'Keep this' });
    const { result } = render();
    act(() =>
      result.current.setForm((form) => ({ ...form, description: 'Change' })),
    );
    expect(result.current.dirty).toBe(true);
    await act(async () => {
      await result.current.handleSave();
      await result.current.handleDelete();
    });
    expect(updateAgent).not.toHaveBeenCalled();
    expect(deleteAgent).not.toHaveBeenCalled();
    if (result.current.isAcpManaged) {
      act(() => result.current.handleDuplicate(agent(record)));
      expect(result.current.isCreating).toBe(false);
    }
  });

  test('missing Station authority blocks a confirmed delete and explains how to recover', async () => {
    state.selectedId = 'writer';
    state.detail = agent({ slug: 'writer', name: 'Writer' });
    const { result } = render(null);
    await act(async () => {
      await result.current.handleDelete();
    });
    expect(deleteAgent).not.toHaveBeenCalled();
    expect(result.current.error).toMatch(/reopen this agent/i);
    expect(state.selectedId).toBe('writer');
  });

  test.each(['success', 'refusal'])(
    'a late delete %s leaves the next Agent open and unchanged',
    async (outcome) => {
      state.selectedId = 'writer';
      state.detail = agent({ slug: 'writer', name: 'Writer' });
      const { result, rerender } = render();
      let settle!: () => void;
      deleteAgent.mockImplementationOnce(
        () =>
          new Promise<void>((resolve, reject) => {
            settle = () =>
              outcome === 'success'
                ? resolve()
                : reject(new Error('Writer is still in use.'));
          }),
      );
      const pending = result.current.handleDelete();
      expect(deleteAgent).toHaveBeenCalledWith('writer');
      state.selectedId = 'reader';
      state.detail = agent({ slug: 'reader', name: 'Reader' });
      rerender();
      state.detailDataUpdatedAt++;
      rerender();
      expect(result.current.form.name).toBe('Reader');
      await act(async () => {
        settle();
        await pending;
      });
      expect(state.selectedId).toBe('reader');
      expect(result.current.error).toBeFalsy();
    },
  );

  test('a refused delete shows the reason from the real agent fetcher', async () => {
    const { deleteAgentRaw } = await import('@kontourai/station-sdk/client');
    const refusal = await realValidationRefusal(
      () => deleteAgentRaw('http://station.test', 'writer'),
      'This Agent is still in use.',
      'slug',
    );
    state.selectedId = 'writer';
    state.detail = { slug: 'writer', name: 'Writer' };
    deleteAgent.mockRejectedValueOnce(refusal);
    const { result } = render();

    await act(async () => {
      await result.current.handleDelete();
    });

    expect(result.current.error).toBe('This Agent is still in use.');
  });
});

/** The refusal the REAL SDK fetcher throws for a validation 400 (#2708). */
async function realValidationRefusal(
  call: () => Promise<unknown>,
  reason: string,
  field: string,
): Promise<unknown> {
  const previous = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        success: false,
        error: 'Validation failed',
        persisted: false,
        details: { formErrors: [], fieldErrors: { [field]: [reason] } },
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    )) as typeof fetch;
  try {
    return await call().catch((caught: unknown) => caught);
  } finally {
    globalThis.fetch = previous;
  }
}

test('a default that arrives after the first words still decides what a new agent runs on', () => {
  state.selectedId = 'new';
  state.agents = [];
  const { result, rerender } = render();
  act(() =>
    result.current.setForm((form) => ({
      ...form,
      name: 'Support Agent',
      slug: 'support-agent',
    })),
  );
  state.agents = [
    agent({
      slug: 'claude',
      name: 'Claude Code',
      available: true,
      execution: { agentConnectionId: 'claude' },
    }),
  ];
  act(() => rerender());
  expect(result.current.form).toMatchObject({
    name: 'Support Agent',
    execution: { agentConnectionId: 'claude' },
  });

  // What the person chose stays, whatever arrives later.
  act(() =>
    result.current.setForm((form) => ({
      ...form,
      execution: { ...form.execution, agentConnectionId: 'codex' },
    })),
  );
  state.agents = [
    agent({
      slug: 'kiro',
      name: 'Kiro',
      available: true,
      execution: { agentConnectionId: 'kiro' },
    }),
  ];
  act(() => rerender());
  expect(result.current.form.execution.agentConnectionId).toBe('codex');
  expect(result.current.form.name).toBe('Support Agent');
});
