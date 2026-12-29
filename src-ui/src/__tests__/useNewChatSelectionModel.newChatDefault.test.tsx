// @vitest-environment jsdom
import {
  agentId,
  engineConnectionId,
  engineId,
} from '@kontourai/station-contracts/agent-identity';
import type { NewChatDefault } from '@kontourai/station-contracts/config';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  firstSignedInEngine,
  GLOBAL_CONTEXT,
  newChatDefaultRow,
  onlyReadyAgent,
} from '../components/modals/new-chat-modal-utils';
import type { AgentData } from '../contexts/AgentsContext';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import type { ProjectMetadata } from '../contexts/ProjectsContext';
import { useNewChatSelectionModel } from '../hooks/useNewChatSelectionModel';
import { trackContextAgent } from '../hooks/useRecentAgents';
import {
  clearDeclinedNewChatDefault,
  commitNewChatDefault,
  declineNewChatDefault,
  newChatDefaultReservedForTests,
  releaseNewChatDefault,
  reserveNewChatDefault,
  resetRecordNewChatDefaultForTests,
} from '../hooks/useRecordNewChatDefault';
import {
  resetStartChoicesForTests,
  useStartSelection,
} from '../hooks/useStartSelection';

const state = vi.hoisted(() => ({
  config: undefined as Record<string, unknown> | undefined,
  capability: true as boolean | null,
  connections: [] as unknown[],
  /** The engine connections read in full, prerequisites included. */
  engines: [] as unknown[],
  catalogFetching: false,
  catalogAgents: [] as AgentData[],
  agentUpdatedAt: 0,
  catalogState: undefined as 'reconciling' | undefined,
  record: vi.fn(),
  projects: [] as unknown[],
  projectConfig: {} as Record<string, unknown>,
  layout: undefined as Record<string, unknown> | undefined,
  navigation: {
    selectedProject: null as string | null,
    selectedProjectLayout: null as string | null,
  },
  activeChats: {} as Record<string, unknown>,
}));

vi.mock('@kontourai/station-sdk', () => ({
  useNewChatDefaultCapability: () => ({ data: state.capability }),
  useRecordNewChatDefaultMutation: () => ({ mutate: state.record }),
  useEngineConnectionsQuery: () => ({ data: state.engines, isFetching: false }),
  useAgentsQuery: () => ({
    data: state.catalogAgents,
    isSuccess: true,
    isPlaceholderData: false,
    isFetching: false,
    error: null,
    catalogState: state.catalogState,
    dataUpdatedAt: state.agentUpdatedAt,
    refetch: async () => ({}),
  }),
  useProjectsQuery: () => ({
    data: state.projects,
    isFetching: false,
    isSuccess: true,
    error: null,
    refetch: async () => ({}),
  }),
  useModelPickerCatalogQuery: () => ({
    // Absent until the first read has answered.
    data: state.connections && {
      agentConnections: state.connections,
      modelConnections: [],
    },
    isLoading: false,
    isFetching: state.catalogFetching,
    error: null,
    refetch: async () => ({}),
  }),
  useACPConnectionsQuery: () => ({
    data: [],
    isFetching: false,
    error: null,
    refetch: async () => ({}),
  }),
  useProjectLayoutQuery: () => ({ data: state.layout }),
  useProjectQuery: () => ({
    data: state.projectConfig,
    isFetching: false,
    isSuccess: true,
    error: null,
    refetch: async () => ({}),
  }),
  useProjectChatDefaultsQuery: () => ({
    data: undefined,
    isFetching: false,
    isPending: false,
  }),
}));
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'new-chat-default-authority',
    isCurrent: () => true,
  }),
}));
vi.mock('../contexts/ConfigContext', () => ({
  useConfig: () => state.config,
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => state.navigation,
}));
vi.mock('../contexts/ActiveChatsContext', () => ({
  activeChatsStore: { getSnapshot: () => state.activeChats },
}));

/** An engine's own Agent, as the enriched catalog serves a detected engine. */
function engineAgent(id: string, name: string, available: boolean): AgentData {
  return {
    slug: agentId(id),
    name,
    available,
    ...(available ? {} : { unavailableReason: `${name} is not signed in.` }),
    engineId: engineId(id),
    engineDisplayName: name,
    engineConnectionType: id,
    provenance: {
      origin: 'engine-detection',
      engineId: id,
      detectedAt: '2026-11-22T00:00:00Z',
    },
    execution: { agentConnectionId: engineConnectionId(id) },
  } as AgentData;
}

/**
 * The connection a ready engine is served with in the picker catalog, which
 * projects prerequisites away.
 */
function connection(id: string, name: string, status = 'ready') {
  return {
    id,
    name,
    type: id,
    kind: 'agent',
    config: {},
    enabled: true,
    status,
    capabilities: ['agent-runtime'],
    prerequisites: [],
  };
}

/**
 * The same connection as the engine connections read serves it, with the
 * rows `buildCliRuntimePrerequisites` writes: `verified` is a login Station
 * checked and found signed in; `unchecked` is the optional row it writes
 * for an engine with no sign-in check.
 */
function engine(
  id: string,
  name: string,
  login:
    | 'verified'
    | 'signed-out'
    | 'unknown'
    | 'unchecked'
    | 'none' = 'verified',
) {
  const prerequisites = [
    {
      id: `${id}-cli`,
      name: `${name} CLI`,
      description: `Required to launch the ${name} engine.`,
      status: 'installed',
      category: 'required',
      installGuide: { steps: [`Install ${name}`] },
    },
    ...(login === 'none'
      ? []
      : [
          {
            id: `${id}-auth`,
            name: `${name} login`,
            description:
              login === 'verified'
                ? `${name} CLI credentials are present on this Station.`
                : login === 'signed-out'
                  ? `${name} CLI is not authenticated.`
                  : login === 'unknown'
                    ? `${name} CLI authentication could not be verified safely.`
                    : `${name} sign-in is not checked.`,
            status:
              login === 'verified'
                ? 'installed'
                : login === 'signed-out'
                  ? 'missing'
                  : 'error',
            category: login === 'unchecked' ? 'optional' : 'required',
            installGuide: { steps: [`Sign in to ${name}`] },
          },
        ]),
  ];
  return { ...connection(id, name), prerequisites };
}

/** Station's own Agent while no provider is set up for it. */
const STATION_NOT_SET_UP = {
  slug: agentId('station'),
  name: 'Station Assistant',
  available: false,
  unavailableReason: 'No provider is set up.',
} as AgentData;

const STATION = {
  slug: agentId('station'),
  name: 'Station Assistant',
  available: true,
} as AgentData;

function renderSelection(
  agents: AgentData[],
  context: string = GLOBAL_CONTEXT,
) {
  return renderHook(
    ({ list }) =>
      useNewChatSelectionModel({
        agents: list,
        projects: state.projects as ProjectMetadata[],
        selectedContext: context,
      }),
    {
      initialProps: { list: agents },
      wrapper: ({ children }) => (
        <AuthorityPersistenceContext.Provider value={PERSISTENCE}>
          {children}
        </AuthorityPersistenceContext.Provider>
      ),
    },
  );
}

const PERSISTENCE = {
  status: 'verified' as const,
  namespace: 'ns-new-chat-default',
  observation: null,
};

beforeEach(() => {
  resetRecordNewChatDefaultForTests();
  state.projects = [];
  state.projectConfig = {};
  state.layout = undefined;
  state.navigation = { selectedProject: null, selectedProjectLayout: null };
  state.activeChats = {};
  state.config = { defaultModel: '' };
  state.capability = true;
  state.catalogFetching = false;
  state.catalogAgents = [];
  state.agentUpdatedAt = Date.now();
  state.catalogState = undefined;
  state.connections = [];
  state.engines = [];
  state.record.mockReset();
  localStorage.clear();
});
afterEach(() => cleanup());

/** Each engine signed in as `engine()` describes, and ready in the catalog. */
function signedIn(...engines: ReturnType<typeof engine>[]) {
  state.engines = engines;
  state.connections = engines.map((entry) => connection(entry.id, entry.name));
}

describe('the default for new chats', () => {
  test('a second engine becoming ready does not move the stored default', () => {
    const stored: NewChatDefault = {
      agent: agentId('codex'),
      reason: 'first-signed-in',
    };
    state.config = { defaultModel: '', newChatDefault: stored };
    signedIn(engine('codex', 'Codex'));
    const view = renderSelection([
      STATION,
      engineAgent('claude', 'Claude Code', false),
      engineAgent('codex', 'Codex', true),
    ]);
    expect(view.result.current.defaultSelection.agent?.slug).toBe('codex');

    // Claude Code signs in. It is first in the fixed order, and the default
    // stays on Codex because Codex is what Station recorded.
    signedIn(engine('claude', 'Claude Code'), engine('codex', 'Codex'));
    view.rerender({
      list: [
        STATION,
        engineAgent('claude', 'Claude Code', true),
        engineAgent('codex', 'Codex', true),
      ],
    });
    expect(view.result.current.defaultSelection.agent?.slug).toBe('codex');
    expect(view.result.current.newChatDefaultSlug).toBe('codex');
    expect(state.record).not.toHaveBeenCalled();
  });

  test('a stored default that cannot start stays selected beside others that can', () => {
    state.config = {
      defaultModel: '',
      newChatDefault: { agent: 'codex', reason: 'first-signed-in' },
    };
    signedIn(engine('claude', 'Claude Code'));
    const view = renderSelection([
      STATION_NOT_SET_UP,
      engineAgent('claude', 'Claude Code', true),
      engineAgent('codex', 'Codex', false),
    ]);
    expect(view.result.current.defaultSelection.agent?.slug).toBe('codex');
    expect(view.result.current.newChatDefaultSlug).toBe('codex');

    // Two others ready: no question either, and another Agent picked for this
    // chat does not replace the default that is only out of reach right now.
    view.rerender({
      list: [
        STATION,
        engineAgent('claude', 'Claude Code', true),
        engineAgent('codex', 'Codex', false),
      ],
    });
    const { defaultSelection, recordAnswer } = view.result.current;
    expect(defaultSelection.agent?.slug).toBe('codex');
    expect(defaultSelection.needsChoice).toBe(false);
    recordAnswer(engineAgent('claude', 'Claude Code', true));
    expect(state.record).not.toHaveBeenCalled();
  });

  test('a Project’s saved Agent stays selected too, and so does the Station’s in a Project without one', () => {
    state.projects = [{ slug: 'alpha', name: 'Alpha', layoutCount: 0 }];
    state.config = {
      defaultModel: '',
      newChatDefault: { agent: 'codex', reason: 'chosen' },
    };
    signedIn(engine('claude', 'Claude Code'));
    const agents = [
      engineAgent('claude', 'Claude Code', true),
      engineAgent('codex', 'Codex', false),
      engineAgent('goose', 'Goose', false),
    ];
    state.projectConfig = { defaultAgent: 'goose' };
    expect(
      renderSelection(agents, 'alpha').result.current.defaultSelection.agent
        ?.slug,
    ).toBe('goose');
    state.projectConfig = {};
    expect(
      renderSelection(agents, 'alpha').result.current.defaultSelection.agent
        ?.slug,
    ).toBe('codex');
  });

  test('while Station updates its Agents, a start waits for the stored default, whichever is back first', () => {
    state.config = {
      defaultModel: '',
      newChatDefault: { agent: 'codex', reason: 'chosen' },
    };
    signedIn(engine('claude', 'Claude Code'), engine('codex', 'Codex'));
    const updating = (agent: AgentData): AgentData => ({
      ...agent,
      available: false,
      unavailableReason: 'Station is updating its agents.',
      unavailableFix: { kind: 'none' },
    });
    const claude = engineAgent('claude', 'Claude Code', true);
    const codex = engineAgent('codex', 'Codex', true);
    const view = renderSelection([updating(claude), updating(codex)]);
    const now = () => view.result.current.defaultSelection;
    expect(now()).toMatchObject({ defaultUpdating: true, needsChoice: false });
    expect(now().agent).toBeUndefined();

    view.rerender({ list: [claude, updating(codex)] });
    expect(now()).toMatchObject({ defaultUpdating: true, needsChoice: false });
    expect(now().agent).toBeUndefined();

    // The list itself is not whole yet: it lacks the default, which is not
    // the same as this Station no longer having it.
    state.catalogState = 'reconciling';
    view.rerender({ list: [claude] });
    expect(now()).toMatchObject({ defaultUpdating: true, needsChoice: false });
    expect(now().agent).toBeUndefined();
    state.catalogState = undefined;
    view.rerender({ list: [claude] });
    // Really gone: the person's choice is still theirs, so nobody takes over.
    expect(now()).toMatchObject({ defaultUpdating: false, settledGone: true });
    expect(now().agent).toBeUndefined();

    view.rerender({ list: [claude, codex] });
    expect(now().defaultUpdating).toBe(false);
    expect(now().agent?.slug).toBe('codex');
  });

  test('a stale default Station recorded by itself is not reported as a missing Agent; one a person chose is', () => {
    state.config = {
      defaultModel: '',
      newChatDefault: { agent: 'deleted-agent', reason: 'first-signed-in' },
    };
    const view = renderSelection([engineAgent('claude', 'Claude Code', false)]);
    expect(view.result.current.defaultSelection.agent).toBeUndefined();
    expect(view.result.current.defaultSelection.settledGone).toBe(false);
    expect(view.result.current.settledAgent).toBeUndefined();

    state.config = {
      defaultModel: '',
      newChatDefault: { agent: 'deleted-agent', reason: 'chosen' },
    };
    // Another one is ready, and still nothing goes to it.
    view.rerender({ list: [engineAgent('claude', 'Claude Code', true)] });
    expect(view.result.current.settledAgent).toEqual({
      slug: 'deleted-agent',
      by: 'default',
    });
    expect(view.result.current.defaultSelection).toMatchObject({
      agent: undefined,
      settledGone: true,
      needsChoice: false,
    });
  });

  describe('a chosen default is judged by all this Station has, not by the list of one place', () => {
    const muse = engineAgent('muse', 'Muse Code', true);
    const claude = engineAgent('claude', 'Claude Code', true);
    const renderBox = (agents: AgentData[], context = GLOBAL_CONTEXT) => {
      state.catalogAgents = agents;
      return renderHook(
        () =>
          useStartSelection(
            useNewChatSelectionModel({
              agents,
              projects: state.projects as ProjectMetadata[],
              selectedContext: context,
            }),
            context,
          ),
        {
          wrapper: ({ children }) => (
            <AuthorityPersistenceContext.Provider value={PERSISTENCE}>
              {children}
            </AuthorityPersistenceContext.Provider>
          ),
        },
      );
    };
    const box = (agents: AgentData[], context = GLOBAL_CONTEXT) => {
      const { settled, waiting, problem, agent } = renderBox(agents, context)
        .result.current;
      return {
        counts: settled?.slug,
        waiting,
        problem,
        starts: problem || waiting ? undefined : agent?.slug,
      };
    };
    beforeEach(() => {
      state.config = {
        defaultModel: '',
        newChatDefault: { agent: 'muse', reason: 'chosen' },
      };
      state.projects = [{ slug: 'alpha', name: 'Alpha', layoutCount: 0 }];
      signedIn(engine('claude', 'Claude Code'), engine('muse', 'Muse Code'));
    });

    test('a Project without a list of its own starts it', () => {
      expect(box([claude, muse], 'alpha')).toEqual({
        counts: 'muse',
        waiting: false,
        problem: undefined,
        starts: 'muse',
      });
    });

    test('a Project that doesn’t offer it passes over it, and says nothing of it', () => {
      state.projectConfig = { agents: ['claude'] };
      expect(box([claude, muse], 'alpha')).toEqual({
        counts: undefined,
        waiting: false,
        problem: undefined,
        starts: 'claude',
      });
      // Outside that Project it counts as before.
      state.projectConfig = {};
      expect(box([claude, muse]).starts).toBe('muse');
    });

    test.each([
      ['isn’t ready', [connection('muse', 'Muse Code', 'error')]],
      ['is missing from the connections', []],
    ])('while its engine %s it is unavailable, never gone', (_, engines) => {
      state.connections = [connection('claude', 'Claude Code'), ...engines];
      for (const context of [GLOBAL_CONTEXT, 'alpha'])
        expect(box([claude, muse], context)).toEqual({
          counts: 'muse',
          waiting: false,
          problem: "Muse Code isn't available right now.",
          starts: undefined,
        });
    });

    test('the one used last is judged the same', () => {
      state.config = { defaultModel: '' };
      state.connections = [connection('claude', 'Claude Code')];
      trackContextAgent(PERSISTENCE.namespace, GLOBAL_CONTEXT, 'muse');
      expect(box([claude, muse]).problem).toBe(
        "Muse Code isn't available right now.",
      );
    });

    test('only one this Station has no more is gone', () => {
      // The restored list and the fresh answer both omit Muse.
      state.agentUpdatedAt = performance.timeOrigin - 1;
      const view = renderBox([claude]);
      expect(view.result.current).toMatchObject({
        settled: { slug: 'muse', by: 'default' },
        waiting: true,
        problem: undefined,
        agent: undefined,
      });

      state.agentUpdatedAt = Date.now();
      view.rerender();
      expect(view.result.current).toMatchObject({
        settled: { slug: 'muse', by: 'default' },
        waiting: false,
        problem: "Muse Code isn't available any more.",
        agent: undefined,
      });
    });

    test('on another Station it is not this one that says what is available', () => {
      state.connections = [connection('claude', 'Claude Code')];
      const list = [claude, muse];
      const view = renderHook(
        () =>
          useStartSelection(
            useNewChatSelectionModel({
              agents: list,
              projects: [],
              selectedContext: GLOBAL_CONTEXT,
            }),
            GLOBAL_CONTEXT,
          ),
        {
          wrapper: ({ children }) => (
            <AuthorityPersistenceContext.Provider value={PERSISTENCE}>
              {children}
            </AuthorityPersistenceContext.Provider>
          ),
        },
      );
      const now = () => view.result.current;
      expect(now().problem).toBe("Muse Code isn't available right now.");
      act(() => now().setExecutionEnvironment(muse, 'studio-mac'));
      expect(now().problem).toBeUndefined();
      expect(now().agent?.slug).toBe('muse');
      act(() => now().setExecutionEnvironment(muse, 'current'));
      expect(now().problem).toBe("Muse Code isn't available right now.");
      act(() => resetStartChoicesForTests());
    });

    test('until the engines are read, nobody is unavailable', () => {
      state.connections = undefined as never;
      expect(box([claude, muse])).toMatchObject({
        counts: 'muse',
        waiting: true,
        problem: undefined,
        starts: undefined,
      });
    });
  });

  test('with several ready and none stored, Station asks and records only the answer', () => {
    signedIn(engine('claude', 'Claude Code'), engine('codex', 'Codex'));
    const view = renderSelection([
      STATION_NOT_SET_UP,
      engineAgent('claude', 'Claude Code', true),
      engineAgent('codex', 'Codex', true),
    ]);
    expect(view.result.current.defaultSelection.agent).toBeUndefined();
    expect(view.result.current.defaultSelection.needsChoice).toBe(true);
    expect(state.record).not.toHaveBeenCalled();

    // Picking it in the menu also remembers it, before the chat has started.
    act(() =>
      trackContextAgent('ns-new-chat-default', GLOBAL_CONTEXT, 'codex'),
    );
    expect(view.result.current.defaultSelection.agent?.slug).toBe('codex');
    view.result.current.recordAnswer(engineAgent('codex', 'Codex', true));
    expect(state.record).toHaveBeenCalledExactlyOnceWith({
      agent: 'codex',
      reason: 'chosen',
    });
  });

  test('typing in the Agent search never makes Station choose', () => {
    signedIn(engine('claude', 'Claude Code'), engine('codex', 'Codex'));
    const view = renderHook(
      () =>
        useNewChatSelectionModel({
          agents: [
            engineAgent('claude', 'Claude Code', true),
            engineAgent('codex', 'Codex', true),
          ],
          projects: [],
          selectedContext: GLOBAL_CONTEXT,
          agentSearch: 'codex',
        }),
      {
        wrapper: ({ children }) => (
          <AuthorityPersistenceContext.Provider value={PERSISTENCE}>
            {children}
          </AuthorityPersistenceContext.Provider>
        ),
      },
    );
    expect(view.result.current.defaultSelection.agent).toBeUndefined();
    expect(view.result.current.defaultSelection.needsChoice).toBe(true);
  });

  test('with none stored and exactly one engine ready, Station records it', () => {
    signedIn(engine('codex', 'Codex'));
    const view = renderSelection([
      STATION_NOT_SET_UP,
      engineAgent('claude', 'Claude Code', false),
      engineAgent('codex', 'Codex', true),
    ]);
    expect(view.result.current.defaultSelection.agent?.slug).toBe('codex');
    expect(state.record).toHaveBeenCalledTimes(1);
    expect(state.record).toHaveBeenCalledWith({
      agent: 'codex',
      reason: 'first-signed-in',
    });
  });

  const OWNER = {};
  const RESERVATION = {
    agentSlug: 'codex',
    connectionId: 'codex',
    stationKey: '["http://station.test","new-chat-default-authority"]',
  };
  const ONLY_CLAUDE = [
    STATION_NOT_SET_UP,
    engineAgent('claude', 'Claude Code', true),
    engineAgent('codex', 'Codex', false),
  ];
  const TWO_ENGINES = [
    STATION,
    engineAgent('claude', 'Claude Code', true),
    engineAgent('codex', 'Codex', true),
  ];

  test('while a Sign in and start is held, nothing is recorded, not even the engine signed in to', () => {
    signedIn(
      engine('claude', 'Claude Code', 'signed-out'),
      engine('codex', 'Codex', 'signed-out'),
    );
    reserveNewChatDefault(OWNER, RESERVATION);
    const view = renderSelection([
      STATION,
      engineAgent('claude', 'Claude Code', false),
      engineAgent('codex', 'Codex', false),
    ]);
    expect(state.record).not.toHaveBeenCalled();

    // Both engines read as signed in on the same refresh. The held start has
    // not been checked against its target yet, so no default is written, for
    // Claude Code (first in the fixed order) or for Codex (the engine asked for).
    signedIn(engine('claude', 'Claude Code'), engine('codex', 'Codex'));
    view.rerender({ list: TWO_ENGINES });
    expect(state.record).not.toHaveBeenCalled();
  });

  test('a released reservation gives the default back to the ordinary rule', () => {
    signedIn(
      engine('claude', 'Claude Code', 'signed-out'),
      engine('codex', 'Codex', 'signed-out'),
    );
    reserveNewChatDefault(OWNER, RESERVATION);
    const view = renderSelection([
      STATION,
      engineAgent('claude', 'Claude Code', false),
      engineAgent('codex', 'Codex', false),
    ]);
    // The sign-in was cancelled, or its start was refused.
    releaseNewChatDefault(OWNER);
    signedIn(
      engine('claude', 'Claude Code'),
      engine('codex', 'Codex', 'signed-out'),
    );
    view.rerender({ list: ONLY_CLAUDE });
    expect(state.record).toHaveBeenCalledWith({
      agent: 'claude',
      reason: 'first-signed-in',
    });
  });

  test('a commit for anything but the complete reserved target does not record the reserved engine', () => {
    signedIn(engine('claude', 'Claude Code'), engine('codex', 'Codex'));
    reserveNewChatDefault(OWNER, RESERVATION);
    // Another connection, then another Station: neither is what was reserved.
    commitNewChatDefault(OWNER, { ...RESERVATION, connectionId: 'another' });
    renderSelection(TWO_ENGINES);
    // Codex, the engine that was reserved, is not recorded: the start was not its.
    expect(state.record).not.toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'codex' }),
      expect.anything(),
    );
    expect(state.record).not.toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'codex' }),
    );

    reserveNewChatDefault(OWNER, RESERVATION);
    commitNewChatDefault(OWNER, {
      ...RESERVATION,
      stationKey: 'another-station',
    });
    expect(newChatDefaultReservedForTests()).toBe(false);
  });

  test('the complete reserved target, once committed, is recorded for that engine only', () => {
    signedIn(engine('claude', 'Claude Code'), engine('codex', 'Codex'));
    reserveNewChatDefault(OWNER, RESERVATION);
    commitNewChatDefault(OWNER, RESERVATION);
    renderSelection(TWO_ENGINES);
    expect(state.record).toHaveBeenCalledTimes(1);
    expect(state.record).toHaveBeenCalledWith(
      { agent: 'codex', reason: 'first-signed-in' },
      expect.anything(),
    );
  });

  test('an engine whose held start did not go is not recorded by the ordinary rule', () => {
    signedIn(engine('claude', 'Claude Code'), engine('codex', 'Codex'));
    reserveNewChatDefault(OWNER, {
      ...RESERVATION,
      agentSlug: 'claude',
      connectionId: 'claude',
    });
    declineNewChatDefault(OWNER);
    renderSelection(ONLY_CLAUDE);
    // Claude Code is the only one ready, but its start was refused.
    expect(state.record).not.toHaveBeenCalled();
  });

  test('a decline lasts until a chat is next started on that engine, then the ordinary rule applies to it again', () => {
    signedIn(engine('claude', 'Claude Code'), engine('codex', 'Codex'));
    const claude = {
      agentSlug: 'claude',
      connectionId: 'claude',
      stationKey: RESERVATION.stationKey,
    };
    reserveNewChatDefault(OWNER, claude);
    declineNewChatDefault(OWNER);
    const view = renderSelection(ONLY_CLAUDE);
    expect(state.record).not.toHaveBeenCalled();

    // A chat is started on Claude Code by hand: it is eligible again.
    resetRecordNewChatDefaultForTests();
    reserveNewChatDefault(OWNER, claude);
    declineNewChatDefault(OWNER);
    clearDeclinedNewChatDefault(claude);
    view.rerender({ list: [...ONLY_CLAUDE] });
    renderSelection(ONLY_CLAUDE);
    expect(state.record).toHaveBeenCalledWith({
      agent: 'claude',
      reason: 'first-signed-in',
    });
  });

  test('a decline on another Station does not hold back the same engine here', () => {
    signedIn(engine('claude', 'Claude Code'), engine('codex', 'Codex'));
    reserveNewChatDefault(OWNER, {
      agentSlug: 'claude',
      connectionId: 'claude',
      stationKey: '["http://another.test","k"]',
    });
    declineNewChatDefault(OWNER);
    renderSelection(ONLY_CLAUDE);
    expect(state.record).toHaveBeenCalledWith({
      agent: 'claude',
      reason: 'first-signed-in',
    });
  });

  test('a reservation that is committed is not undone by a decline: its start was accepted', () => {
    signedIn(engine('claude', 'Claude Code'), engine('codex', 'Codex'));
    reserveNewChatDefault(OWNER, RESERVATION);
    commitNewChatDefault(OWNER, RESERVATION);
    declineNewChatDefault(OWNER);
    renderSelection(TWO_ENGINES);
    expect(state.record).toHaveBeenCalledWith(
      { agent: 'codex', reason: 'first-signed-in' },
      expect.anything(),
    );
  });

  test('a release by another owner does not give up a reservation that is not its own', () => {
    signedIn(engine('claude', 'Claude Code'), engine('codex', 'Codex'));
    reserveNewChatDefault(OWNER, RESERVATION);
    // A sign-in that was replaced releases late.
    releaseNewChatDefault({});
    renderSelection(TWO_ENGINES);
    expect(state.record).not.toHaveBeenCalled();
  });

  test('Station’s own engine alone is used but not recorded; once Claude Code signs in, Station asks', () => {
    signedIn(engine('claude', 'Claude Code', 'signed-out'));
    const view = renderSelection([
      STATION,
      engineAgent('claude', 'Claude Code', false),
    ]);
    expect(view.result.current.defaultSelection.agent?.slug).toBe('station');
    expect(view.result.current.defaultSelection.needsChoice).toBe(false);

    signedIn(engine('claude', 'Claude Code'));
    view.rerender({
      list: [STATION, engineAgent('claude', 'Claude Code', true)],
    });
    expect(view.result.current.defaultSelection.agent).toBeUndefined();
    expect(view.result.current.defaultSelection.needsChoice).toBe(true);
    expect(state.record).not.toHaveBeenCalled();
  });

  test('an engine whose sign-in Station cannot check is used when it is the only one, never recorded', () => {
    // first-run-03: Claude Code signed out, OpenCode runs with sign-in not
    // checked (no login row, as an ACP engine has none).
    // Gemini's check ran and could not tell: a required login row that is
    // errored, not met.
    signedIn(
      engine('claude', 'Claude Code', 'signed-out'),
      engine('opencode', 'OpenCode', 'none'),
      engine('muse', 'Muse Code', 'unchecked'),
      engine('gemini', 'Gemini CLI', 'unknown'),
    );
    const view = renderSelection([
      engineAgent('claude', 'Claude Code', false),
      engineAgent('opencode', 'OpenCode', true),
      engineAgent('muse', 'Muse Code', true),
      engineAgent('gemini', 'Gemini CLI', true),
    ]);
    expect(view.result.current.defaultSelection.needsChoice).toBe(true);

    view.rerender({
      list: [
        engineAgent('claude', 'Claude Code', false),
        engineAgent('opencode', 'OpenCode', true),
      ],
    });
    expect(view.result.current.defaultSelection.agent?.slug).toBe('opencode');
    expect(state.record).not.toHaveBeenCalled();
  });

  test('an Agent someone authored on Claude Code is not a second engine', () => {
    signedIn(engine('claude', 'Claude Code'), engine('codex', 'Codex'));
    const alias = {
      ...engineAgent('claude', 'Claude Code', true),
      engineDefault: true,
    } as AgentData;
    const reviewer = {
      slug: agentId('reviewer'),
      name: 'Reviewer',
      available: true,
      execution: { agentConnectionId: engineConnectionId('claude') },
    } as AgentData;
    const view = renderSelection([
      STATION_NOT_SET_UP,
      reviewer,
      alias,
      engineAgent('codex', 'Codex', false),
    ]);
    expect(state.record).toHaveBeenCalledWith({
      agent: 'claude',
      reason: 'first-signed-in',
    });
    expect(view.result.current.defaultSelection.agent?.slug).toBe('claude');
    // The chip and the tag name a row the menu shows, beside the authored
    // Agent.
    const rows = view.result.current.viewModel.flatList.map(
      (agent) => agent.slug,
    );
    expect(rows).toContain('claude');
    expect(rows).toContain('reviewer');
  });

  test('the selected and tagged Agent is always a row the menu shows', () => {
    state.config = {
      defaultModel: '',
      newChatDefault: { agent: 'claude', reason: 'first-signed-in' },
    };
    signedIn(engine('claude', 'Claude Code'), engine('codex', 'Codex'));
    const alias = {
      ...engineAgent('claude', 'Claude Code', true),
      engineDefault: true,
    } as AgentData;
    const reviewer = {
      slug: agentId('reviewer'),
      name: 'Reviewer',
      available: true,
      execution: { agentConnectionId: engineConnectionId('claude') },
    } as AgentData;
    // The engine later creates its own Agent, under a different id, on the
    // connection the stored alias names: the menu shows that Agent in the
    // alias's place, and so must the chip and the tag.
    const created = {
      ...engineAgent('claude', 'Claude Code', true),
      slug: agentId('claude-code'),
    } as AgentData;
    for (const [agents, expected] of [
      [
        [STATION, reviewer, alias, engineAgent('codex', 'Codex', true)],
        'claude',
      ],
      [
        [
          STATION,
          engineAgent('claude', 'Claude Code', true),
          engineAgent('codex', 'Codex', true),
        ],
        'claude',
      ],
      [
        [STATION, alias, created, engineAgent('codex', 'Codex', true)],
        'claude-code',
      ],
    ] as const) {
      const view = renderSelection([...agents]);
      const rows = view.result.current.viewModel.flatList.map(
        (agent) => agent.slug,
      );
      expect(view.result.current.defaultSelection.agent?.slug).toBe(expected);
      expect(view.result.current.newChatDefaultSlug).toBe(expected);
      expect(rows).toContain(view.result.current.defaultSelection.agent?.slug);
      expect(rows).toContain(view.result.current.newChatDefaultSlug);
      cleanup();
    }
  });

  test('with nothing saved, a list that is not whole yet holds nothing back', () => {
    state.catalogState = 'reconciling';
    const claude = engineAgent('claude', 'Claude Code', true);
    signedIn(engine('claude', 'Claude Code'));
    const view = renderSelection([claude]);
    expect(view.result.current.defaultSelection).toMatchObject({
      defaultUpdating: false,
      agent: { slug: 'claude' },
    });
    signedIn(engine('claude', 'Claude Code'), engine('codex', 'Codex'));
    view.rerender({ list: [claude, engineAgent('codex', 'Codex', true)] });
    expect(view.result.current.defaultSelection).toMatchObject({
      defaultUpdating: false,
      needsChoice: true,
    });
  });

  test('a saved engine that cannot start keeps its row beside an Agent someone wrote for it, for the Station and a Project', () => {
    const alias = {
      ...engineAgent('claude', 'Claude Code', false),
      engineDefault: true,
    } as AgentData;
    const reviewer = {
      slug: agentId('reviewer'),
      name: 'Reviewer',
      available: false,
      execution: { agentConnectionId: engineConnectionId('claude') },
    } as AgentData;
    const app = {
      ...engineAgent('claude', 'Claude Code', false),
      slug: agentId('claude-code'),
    } as AgentData;
    const codex = engineAgent('codex', 'Codex', true);
    signedIn(engine('codex', 'Codex'));
    state.projects = [{ slug: 'alpha', name: 'Alpha', layoutCount: 0 }];
    const read = (agents: AgentData[], context?: string) => {
      const { viewModel, defaultSelection } = renderSelection(agents, context)
        .result.current;
      return {
        rows: viewModel.flatList.map(({ slug }) => String(slug)),
        selected: defaultSelection.agent?.slug,
      };
    };
    // Not saved: a dead row beside the Agent someone wrote, as before.
    expect(read([reviewer, alias, codex]).rows).not.toContain('claude');
    for (const [config, projectConfig, context] of [
      [{ agent: 'claude', reason: 'chosen' }, {}, undefined],
      [undefined, { defaultAgent: 'claude' }, 'alpha'],
    ] as const) {
      state.config = { defaultModel: '', newChatDefault: config };
      state.projectConfig = projectConfig;
      const beside = read([reviewer, alias, codex], context);
      expect(beside.selected).toBe('claude');
      expect(beside.rows).toContain('claude');
      // The engine's own app takes the row's place, and the choice with it.
      const standIn = read([reviewer, alias, app, codex], context);
      expect(standIn.selected).toBe('claude-code');
      expect(standIn.rows).toContain('claude-code');
      expect(standIn.rows).not.toContain('claude');
    }
  });

  test('nothing is recorded while the only engine ready is not yet selectable', () => {
    // Claude Code is signed in and the catalog says it can run; its
    // connection has not turned ready.
    state.engines = [engine('claude', 'Claude Code')];
    state.connections = [connection('claude', 'Claude Code', 'degraded')];
    renderSelection([engineAgent('claude', 'Claude Code', true)]);
    expect(state.record).not.toHaveBeenCalled();
  });

  test('nothing is recorded while reads settle, or on a host without the record', () => {
    signedIn(engine('codex', 'Codex'));
    const agents = [engineAgent('codex', 'Codex', true)];
    state.catalogFetching = true;
    renderSelection(agents);
    cleanup();
    state.catalogFetching = false;
    state.capability = false;
    renderSelection(agents);
    cleanup();
    state.capability = true;
    state.config = undefined;
    renderSelection(agents);
    expect(state.record).not.toHaveBeenCalled();
  });
});

describe('nearer defaults outrank the Station default', () => {
  const claude = engineAgent('claude', 'Claude Code', true);
  const codex = engineAgent('codex', 'Codex', true);
  const opencode = engineAgent('opencode', 'OpenCode', true);
  const gemini = engineAgent('gemini', 'Gemini CLI', true);
  const agents = [STATION, claude, codex, opencode, gemini];

  beforeEach(() => {
    // Recorded long ago; every nearer default below names someone else.
    state.config = {
      defaultModel: '',
      newChatDefault: { agent: 'gemini', reason: 'chosen' },
    };
    signedIn(
      engine('claude', 'Claude Code'),
      engine('codex', 'Codex'),
      engine('opencode', 'OpenCode'),
      engine('gemini', 'Gemini CLI'),
    );
  });

  const selected = (context?: string) =>
    renderSelection(agents, context).result.current.defaultSelection.agent
      ?.slug;

  test('the Agent the person last chose here', () => {
    trackContextAgent(PERSISTENCE.namespace, GLOBAL_CONTEXT, 'codex');
    expect(selected()).toBe('codex');
  });

  test('an Agent the person recently chatted with here', () => {
    state.activeChats = {
      chat: { agentSlug: 'opencode', messages: [{}], lastActivity: 1 },
    };
    expect(selected()).toBe('opencode');
  });

  test('the Project’s default Agent', () => {
    state.projects = [{ slug: 'alpha', name: 'Alpha', layoutCount: 0 }];
    state.projectConfig = { defaultAgent: 'claude' };
    expect(selected('alpha')).toBe('claude');
  });

  test('the view’s default Agent', () => {
    state.navigation = {
      selectedProject: 'alpha',
      selectedProjectLayout: 'board',
    };
    state.layout = {
      name: 'Board',
      availableAgents: [],
      defaultAgent: 'codex',
    };
    expect(selected()).toBe('codex');
  });

  test('with none of them, the Station default is used, with several ready', () => {
    expect(onlyReadyAgent(agents)).toBeUndefined();
    expect(selected()).toBe('gemini');
  });
});

describe('which engine Station may choose', () => {
  const claude = engineAgent('claude', 'Claude Code', true);
  const codex = engineAgent('codex', 'Codex', true);
  const opencode = engineAgent('opencode', 'OpenCode', true);
  const gemini = engineAgent('gemini', 'Gemini CLI', true);
  const authored = {
    slug: agentId('reviewer'),
    name: 'Reviewer',
    available: true,
    execution: { agentConnectionId: engineConnectionId('claude') },
  } as AgentData;

  test('the only engine ready; with more, none', () => {
    for (const one of [claude, codex, opencode, STATION])
      expect(onlyReadyAgent([authored, one])).toBe(one);
    expect(onlyReadyAgent([authored, STATION, codex])).toBeUndefined();
    expect(onlyReadyAgent([opencode, gemini])).toBeUndefined();
    expect(onlyReadyAgent([authored])).toBeUndefined();
  });

  test('of several verified, the reserved-start rule reads them by engine id, whatever the list order', () => {
    const verified = () => true;
    expect(firstSignedInEngine([opencode, gemini], verified)).toBe(gemini);
    expect(firstSignedInEngine([gemini, opencode], verified)).toBe(gemini);
  });

  test('only a verified engine is recordable, and Station never is', () => {
    const verifiedIds = new Set(['codex']);
    const verified = (agent: AgentData) => verifiedIds.has(agent.slug);
    expect(firstSignedInEngine([STATION, claude, codex], verified)).toBe(codex);
    expect(firstSignedInEngine([STATION, opencode], () => true)).toBe(opencode);
    expect(firstSignedInEngine([STATION], () => true)).toBeUndefined();
  });

  test('an engine alias another of that engine’s own Agents stands in for is never picked', () => {
    const alias = { ...claude, engineDefault: true } as AgentData;
    const materialized = {
      ...claude,
      slug: agentId('claude-code'),
    } as AgentData;
    expect(onlyReadyAgent([alias, materialized])).toBe(materialized);
    expect(onlyReadyAgent([authored, alias])).toBe(alias);
  });
});

describe('the row standing in for a stored engine alias', () => {
  const alias = {
    ...engineAgent('claude', 'Claude Code', true),
    engineDefault: true,
  } as AgentData;
  /** Another of Claude Code's own Agents, on the alias's connection. */
  const standIn = (id: string, available: boolean) =>
    ({
      ...engineAgent('claude', 'Claude Code', available),
      slug: agentId(id),
    }) as AgentData;

  test('a stand-in that can start wins over one whose id sorts first', () => {
    expect(
      newChatDefaultRow(
        [alias, standIn('claude-a', false), standIn('claude-b', true)],
        'claude',
      ),
    ).toBe('claude-b');
  });

  test('between stand-ins that can both start, the lower id wins', () => {
    expect(
      newChatDefaultRow(
        [alias, standIn('claude-b', true), standIn('claude-a', true)],
        'claude',
      ),
    ).toBe('claude-a');
  });
});
