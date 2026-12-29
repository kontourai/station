/** @vitest-environment jsdom */

import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import {
  PUBLIC_HANDSHAKE_SCHEMA_VERSION,
  PUBLIC_STATION_HANDSHAKE_PATH,
  REMOTE_AUTH_PROTOCOL_VERSION,
  STATION_COMPAT_MIN_CLIENT_PROTOCOL,
  STATION_COMPAT_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import {
  STATION_ENVELOPE_HEADER,
  STATION_ENVELOPE_HEADER_VALUE,
} from '@kontourai/station-contracts/http';
import {
  APPROVAL_FULL_ACCESS_NOT_GRANTED_CODE,
  FOREGROUND_MESSAGE_INDETERMINATE_CODE,
} from '@kontourai/station-contracts/orchestration';
import type { ProjectChatDefaultsView } from '@kontourai/station-contracts/project-chat-defaults';
import type { STTProvider } from '@kontourai/station-sdk';
import * as sdk from '@kontourai/station-sdk';
import {
  type ForegroundMessageInput,
  setClientCredentialResolver,
} from '@kontourai/station-sdk/client';
import type { fetchEngineAccounts } from '@kontourai/station-sdk/engine-accounts';
import { CHAT_INPUT_MAX_CHARS } from '@shared/chat-input-limits';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ComponentProps, useEffect } from 'react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest';
import { phoneObservation } from '../../../tests/helpers/waiting-device';
import { markHomeStartPainted } from '../app-shell/after-home-paint';
import {
  durableMentionAuthority,
  mentionToken,
} from '../components/chat/composer-mentions';
import { ChatWorkspacePane } from '../components/chat-dock/ChatDock';
import { DockShell } from '../components/chat-dock/DockShell';
import { readStartChatSelection } from '../components/chat-start/startChatSelection';
import { GLOBAL_CONTEXT } from '../components/modals/new-chat-modal-utils';
import { AccountPreferencesContext } from '../contexts/AccountPreferencesContext';
import { ActiveChatsProvider } from '../contexts/ActiveChatsContext';
import type { AgentData } from '../contexts/AgentsContext';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import * as configContext from '../contexts/ConfigContext';
import { ConversationsProvider } from '../contexts/ConversationsContext';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { MessageContextContext } from '../contexts/MessageContextContext';
import * as modelsContext from '../contexts/ModelsContext';
import { NavigationProvider } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import {
  RegionModelProvider,
  type RegionModelValue,
  useRegionModel,
} from '../contexts/RegionModelContext';
import { ToastProvider, toastStore } from '../contexts/ToastContext';
import { projectOutboundQueueEntries } from '../hooks/outboundQueueProjection';
import { MOBILE_MEDIA_QUERY } from '../hooks/useIsMobile';
import { resetStartChoicesForTests } from '../hooks/useStartSelection';
import { dispatchBackgroundStart } from '../lib/background-start';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { discardMessage } from '../lib/messageDeliveryActions';
import {
  dispatchNewChatIntent,
  type NewChatIntent,
  stationIdentityKey,
} from '../lib/newChatIntent';
import {
  _resetOutboundQueueStorage,
  _setOutboundQueueStorage,
  noteCurrentStation,
  outboundDispatch,
} from '../lib/outboundQueue';
import { toRegionArrangementRecord } from '../regions/region-arrangement-record';
import {
  DEFAULT_DEVICE_REGION_ARRANGEMENT,
  updateRegion,
} from '../regions/region-model';
import { flushHistoryTraversals } from './fixtures/history-traversals';

const fixture = vi.hoisted(() => ({
  projectError: null as Error | null,
  refreshTasks: vi.fn(),
  preview: true,
  workspacePreview: false,
  sendAnother: false,
  mobile: false,
  effort: false,
  autopilot: false,
  paired: false,
  visualSkills: false,
  approvalSupported: true,
  approvalDefault: undefined as 'auto' | 'never' | undefined,
  secondApprovalDefault: undefined as 'ask' | 'auto' | undefined,
  voice: null as STTProvider | null,
  backgroundMounted: new Set<string>(),
  authorityCurrent: true,
  preferencesLoading: false,
  preferencesScopeStale: false,
  dispatchStart: undefined as (() => void) | undefined,
  worktreeBase: 'commit' as ProjectChatDefaultsView['worktreeBase'],
  workspaceChoice: undefined as ProjectChatDefaultsView['workspaceChoice'],
  project: {
    slug: 'sample',
    name: 'Sample',
    workingDirectory: '/work/sample',
    defaultWorkspaceIsolation: 'worktree',
  },
  scope: {
    apiBase: 'http://station.test',
    authorityKey: 'test-start-authority',
    isCurrent: (): boolean => true,
    requiresEnrolledCredential: false,
  },
  credential: {
    origin: 'http://station.test',
    connectionId: 'test',
    authorityGeneration: 1,
    credentialState: 'anonymous',
  },
}));
const skill = JSON.parse(
  readFileSync(
    new NodeURL(
      '../../../examples/visual-skill-experience/io.kontourai.station/experiences/stress-test-idea.json',
      import.meta.url,
    ),
    'utf8',
  ),
);
const agents = [
  {
    slug: agentId('sample-agent'),
    name: 'Sample Agent',
    available: true,
    definitionFingerprint: 'sample-profile',
    execution: {
      agentConnectionId: engineConnectionId('muse'),
      modelId: 'model-a',
    },
    modelOptions: [{ id: 'model-a', name: 'Model A' }],
  },
  {
    slug: agentId('second-engine'),
    name: 'Second Engine',
    available: true,
    executionDefault: true,
    engineConnectionType: 'acp',
    execution: {
      agentConnectionId: engineConnectionId('second-engine'),
      modelId: 'model-b',
    },
    modelOptions: ['B', 'C', 'D', 'E'].map((letter) => ({
      id: `model-${letter.toLowerCase()}`,
      name: `Model ${letter}`,
    })),
  },
];
const effortAgents = agents.map((agent) => ({
  ...agent,
  modelOptions: agent.modelOptions.map((model) => ({
    ...model,
    capabilities: {
      supportsEffort: true,
      supportedEffortLevels: ['low', 'high'],
    },
  })),
}));
const agentConnections = [
  {
    id: 'muse',
    name: 'First Engine',
    kind: 'agent',
    type: 'muse',
    enabled: true,
    status: 'ready',
    config: {},
    capabilities: ['agent-runtime', 'file-input'],
  },
  {
    id: 'second-engine',
    name: 'Second Engine',
    kind: 'agent',
    type: 'acp',
    enabled: true,
    status: 'ready',
    config: {},
    capabilities: ['agent-runtime'],
  },
];

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: { id: 'test', name: 'Test Station' },
    captureCredentialEvidence: () => fixture.credential,
  }),
}));
vi.mock('../contexts/VoiceProviderContext', () => ({
  useVoiceProviderContext: () => ({
    activeSTT: fixture.voice,
    activeTTS: null,
    dictationStatus: 'ready',
  }),
  useOptionalVoiceProviderContext: () =>
    fixture.voice && {
      activeSTT: fixture.voice,
      activeTTS: null,
      dictationStatus: 'ready',
    },
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => () => {},
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: fixture.scope.apiBase }),
  useHostRequestAuthorityScope: () => fixture.scope,
}));
vi.mock('../contexts/ConfigContext', () => ({
  useConfig: () => ({
    defaultChatFontSize: 14,
    defaultApprovalMode: fixture.approvalDefault,
  }),
  CONFIG_DEFAULTS: { defaultChatFontSize: 14 },
}));
vi.mock('../contexts/ModelsContext', () => ({
  useModelsCatalog: () => ({
    models: [],
    isLiveConfirmed: true,
    modelsLoading: false,
  }),
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [fixture.project] }),
  useScopedProjectsQuery: () => ({
    data: [fixture.project],
    isSuccess: !fixture.projectError,
    error: fixture.projectError,
  }),
  useScopedProjectQuery: (slug: string) => ({
    data: slug ? fixture.project : undefined,
    isSuccess: true,
  }),
  useScopedProjectChatDefaultsQuery: (slug: string) => ({
    data: slug
      ? ({
          version: 'station.project-chat-defaults/v1',
          projectSlug: slug,
          worktreeBase: fixture.worktreeBase,
          workspaceChoice: fixture.workspaceChoice,
          model: { selection: 'fixed', lastUsed: [] },
          approvalMode: { selection: 'fixed', resolved: { source: 'none' } },
        } satisfies ProjectChatDefaultsView)
      : undefined,
    isPending: false,
  }),
  useScopedProjectRunLocationsQuery: () => ({ data: {} }),
  useProject: () => ({ project: fixture.project, isLoading: false }),
}));
vi.mock('../hooks/useExitTransition', () => ({
  useExitTransition: (open: boolean) => ({ mounted: open, exiting: false }),
}));
vi.mock('../hooks/orchestration/ensureOrchestrationEventStream', () => ({
  ensureOrchestrationEventStream: () => {},
}));
vi.mock('../components/chat/ShareIntakeController', () => ({
  ShareIntakeController: () => null,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  telemetry: { track: () => {} },
  useAgentsQuery: () => ({
    data: fixture.secondApprovalDefault
      ? agents.map((agent) =>
          agent.slug === 'second-engine'
            ? {
                ...agent,
                execution: {
                  ...agent.execution,
                  approvalMode: fixture.secondApprovalDefault,
                },
              }
            : agent,
        )
      : fixture.effort
        ? effortAgents
        : agents,
    isSuccess: true,
  }),
  useModelPickerCatalogQuery: () => ({
    data: { agentConnections, modelConnections: [] },
  }),
  useEngineConnectionsQuery: () => ({ data: agentConnections }),
  useACPConnectionsQuery: () => ({
    data: [
      {
        id: 'second-engine',
        command: 'sample-engine',
        ...(fixture.approvalSupported ? { stationApprovalRequests: true } : {}),
      },
    ],
  }),
  useConversationInventoryQuery: () => ({ data: [] }),
  useFeaturePreviewsQuery: () => ({
    data: [
      { id: 'several-model-start', enabled: fixture.preview },
      { id: 'start-workspace-choice', enabled: fixture.workspacePreview },
      { id: 'send-and-start-another', enabled: fixture.sendAnother },
      { id: 'autopilot-mode', enabled: fixture.autopilot },
      { id: 'paired-station-chats', enabled: fixture.paired },
      { id: 'visual-skills', enabled: fixture.visualSkills },
    ],
  }),
  useSkillExperienceInventoryQuery: () => ({
    data: {
      executionContract: '1.0',
      experiences: fixture.visualSkills
        ? [
            {
              definition: skill,
              identity: {
                pluginId: 'sample',
                pluginVersion: '1.0.0',
                experienceId: skill.id,
                incarnation: 'sample-installation',
                materialization: 'sample-materialization',
                contentDigest: 'sample-content',
                definitionDigest: 'sample-definition',
              },
            },
          ]
        : [],
      diagnostics: [],
    },
  }),
  useTasksQuery: () => ({
    data: [],
    status: 'success',
    isPending: false,
    isError: false,
    refetch: fixture.refreshTasks,
  }),
  useRemoteSessionsQuery: () => ({
    data: { environments: [] },
    status: 'success',
    isPending: false,
    isError: false,
    refetch: () => {},
  }),
  useOrchestrationSessionsQuery: () => ({
    data: [],
    status: 'success',
    refetch: () => {},
  }),
}));
vi.mock(
  '../components/chat-dock/BackgroundDraftStart',
  async (importOriginal) => {
    const real =
      await importOriginal<
        typeof import('../components/chat-dock/BackgroundDraftStart')
      >();
    return {
      ...real,
      BackgroundDraftStart: (
        props: ComponentProps<typeof real.BackgroundDraftStart>,
      ) => {
        const { sessionId } = props.request;
        useEffect(() => {
          fixture.backgroundMounted.add(sessionId);
          return () => {
            fixture.backgroundMounted.delete(sessionId);
          };
        }, [sessionId]);
        return <real.BackgroundDraftStart {...props} />;
      },
    };
  },
);
vi.mock('../components/chat-start/StartComposer', async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import('../components/chat-start/StartComposer')
    >();
  return {
    ...real,
    StartComposer: (props: ComponentProps<typeof real.StartComposer>) => {
      fixture.dispatchStart = props.onStart;
      return <real.StartComposer {...props} />;
    },
  };
});
vi.mock('@kontourai/station-sdk/engine-accounts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchEngineAccounts: () =>
    new Promise<Awaited<ReturnType<typeof fetchEngineAccounts>>>((resolve) => {
      finishAccountRead = resolve;
    }),
}));

const message = 'Describe the sample project.';
const starts: ForegroundMessageInput[] = [];
const replies: Array<(response: Response) => void> = [];
const disconnects: Array<(error: Error) => void> = [];
const interrupts: string[] = [];
const attachmentRequests: string[] = [];
let finishFileRead: ((status?: number) => void) | undefined;
let finishAccountRead:
  | ((accounts: Awaited<ReturnType<typeof fetchEngineAccounts>>) => void)
  | undefined;

function answer(
  index: number,
  mode: 'worktree' | 'shared' | 'refused' | 'directory' | 'missing',
) {
  const workspace =
    mode === 'directory'
      ? { kind: 'directory', cwd: '/work/sample' }
      : mode === 'missing'
        ? undefined
        : { kind: 'project', workspaceIsolation: { mode } };
  const { conversationId } = starts[index];
  replies[index](
    mode === 'refused'
      ? Response.json(
          {
            success: false,
            code: 'worktree_unavailable',
            error:
              'Station could not resolve worktree base HEAD to a Git commit.',
          },
          {
            status: 409,
            headers: {
              [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE,
            },
          },
        )
      : Response.json({
          success: true,
          data: {
            sessionId: `execution-${index}`,
            conversationId: `accepted-${conversationId}`,
            providerTurnId: `turn-${index}`,
            resolution: { workspace },
          },
        }),
  );
}

// The dock loads these when it first opens a chat or sends a start. Reading
// them from a busy disk is not what the tests below wait for.
beforeAll(async () => {
  await Promise.all([
    import('../components/chat-dock/ChatDockBody'),
    import('../components/chat-dock/ChatDockInboxPanel'),
    import('../components/chat-dock/ChatDockWorkspaceControls'),
    import('../components/chat-dock/ChatWorkspaceHeader'),
    import('../components/chat-dock/ChatsSplit'),
    import('../components/chat-dock/DockStartComposer'),
    import('../components/chat-dock/conversationOpenController'),
    import('../components/chat-dock/reportDraftStart'),
    import('../components/chat-dock/severalModelStart'),
    import('../components/chat/ComposerAttachmentStrip'),
    import('../components/badges/ComposerModeSheet'),
    import('../hooks/composer-file-selection'),
    import('../lib/attachment-staging-queue'),
    import('../lib/composerForegroundDispatch'),
    import('../lib/deliveryLookup'),
    import('../lib/outboundQueue'),
    import('../platform/native/pinnedUpload'),
  ]);
});

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: fixture.mobile && media === MOBILE_MEDIA_QUERY,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  }));
  fixture.projectError = null;
  fixture.refreshTasks.mockClear();
  fixture.preview = true;
  fixture.workspacePreview = false;
  fixture.sendAnother = false;
  fixture.mobile = false;
  fixture.effort = false;
  fixture.autopilot = false;
  fixture.paired = false;
  fixture.visualSkills = false;
  fixture.approvalSupported = true;
  fixture.approvalDefault = undefined;
  fixture.secondApprovalDefault = undefined;
  fixture.voice = null;
  fixture.backgroundMounted.clear();
  fixture.authorityCurrent = true;
  fixture.preferencesLoading = false;
  fixture.preferencesScopeStale = false;
  fixture.dispatchStart = undefined;
  fixture.worktreeBase = 'commit';
  fixture.workspaceChoice = undefined;
  fixture.scope.isCurrent = () => fixture.authorityCurrent;
  fixture.project.defaultWorkspaceIsolation = 'worktree';
  window.localStorage.clear();
  toastStore.clear();
  resetStartChoicesForTests();
  starts.length = 0;
  replies.length = 0;
  disconnects.length = 0;
  interrupts.length = 0;
  attachmentRequests.length = 0;
  finishAccountRead = undefined;
  finishFileRead = undefined;
  navigationStore.navigate('/', { dock: 'open', maximize: null, chat: null });
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, options?: RequestInit) => {
      const target = new URL(String(input), fixture.scope.apiBase);
      if (target.pathname.includes('attachment'))
        attachmentRequests.push(target.pathname);
      if (
        target.pathname === '/api/orchestration/attachment-staging/capability'
      ) {
        return new Promise<Response>((resolve) => {
          finishFileRead = (status = 404) =>
            resolve(new Response(null, { status }));
        });
      }
      if (
        String(input) === `http://station.test${PUBLIC_STATION_HANDSHAKE_PATH}`
      ) {
        return Response.json({
          schemaVersion: PUBLIC_HANDSHAKE_SCHEMA_VERSION,
          environmentId: 'sample-station',
          authentication: {
            scheme: 'bearer',
            protocolVersion: REMOTE_AUTH_PROTOCOL_VERSION,
          },
          transports: {
            http: REMOTE_AUTH_PROTOCOL_VERSION,
            sse: REMOTE_AUTH_PROTOCOL_VERSION,
            websocket: REMOTE_AUTH_PROTOCOL_VERSION,
          },
          compatibility: {
            serverVersion: '0.4.1',
            protocolVersion: STATION_COMPAT_PROTOCOL_VERSION,
            minClientProtocol: STATION_COMPAT_MIN_CLIENT_PROTOCOL,
          },
        });
      }
      if (
        fixture.autopilot &&
        String(input).startsWith(
          'http://station.test/config/autopilot-grants/sessions/',
        ) &&
        (options?.method ?? 'GET') === 'GET'
      ) {
        return Response.json({ success: true, data: { active: false } });
      }
      if (
        String(input) === 'http://station.test/api/orchestration/chat' &&
        options?.method === 'POST'
      ) {
        starts.push(JSON.parse(String(options.body)));
        return new Promise<Response>((resolve, reject) => {
          replies.push(resolve);
          disconnects.push(reject);
        });
      }
      if (
        String(input) === 'http://station.test/api/orchestration/commands' &&
        options?.method === 'POST'
      ) {
        const command = JSON.parse(String(options.body));
        if (command.type === 'interruptTurn') {
          interrupts.push(command.threadId);
          return Response.json({
            success: true,
            data: {
              outcome: 'cooperative',
              threadId: command.threadId,
              turnId: 'turn-0',
            },
          });
        }
      }
      throw new Error(`Unmodeled Station request: ${String(input)}`);
    },
  );
});

afterEach(() => {
  cleanup();
  _resetOutboundQueueStorage();
  for (const id of Object.keys(activeChatsStore.getSnapshot()))
    activeChatsStore.removeChat(id);
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  navigationStore.navigate('/', { dock: null, maximize: null, chat: null });
  vi.unstubAllGlobals();
});

/** The dock's region, for tests that mount the dock with its region model. */
let regionModel: RegionModelValue | undefined;
function CaptureRegionModel() {
  regionModel = useRegionModel();
  return null;
}

function mountDock({
  withRegions = false,
  observation = null,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
}: {
  withRegions?: boolean;
  observation?: ReturnType<typeof phoneObservation> | null;
  client?: QueryClient;
} = {}) {
  // Built per render, so a refresh reaches the dock.
  const dock = () => (
    <DockShell>
      {(shellChrome) => (
        <ChatWorkspacePane placement="dock" shellChrome={shellChrome} />
      )}
    </DockShell>
  );
  const tree = () => (
    <QueryClientProvider client={client}>
      <AccountPreferencesContext.Provider
        value={{
          status: fixture.preferencesLoading ? 'loading' : 'device',
          saving: false,
          retrying: false,
          waitingForConnection: false,
          error: false,
          conflict: false,
          requestScope: fixture.preferencesScopeStale
            ? { ...fixture.scope, isCurrent: () => false }
            : undefined,
          save: () => {},
          retry: () => {},
        }}
      >
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: observation?.principal.id ?? 'sample-operator',
            observation,
          }}
        >
          <ActiveChatsProvider>
            <ConversationsProvider>
              <ToastProvider>
                <KeyboardShortcutsProvider>
                  <MessageContextContext>
                    <NavigationProvider>
                      {withRegions ? (
                        <RegionModelProvider>
                          <CaptureRegionModel />
                          {dock()}
                        </RegionModelProvider>
                      ) : (
                        dock()
                      )}
                    </NavigationProvider>
                  </MessageContextContext>
                </KeyboardShortcutsProvider>
              </ToastProvider>
            </ConversationsProvider>
          </ActiveChatsProvider>
        </AuthorityPersistenceContext.Provider>
      </AccountPreferencesContext.Provider>
    </QueryClientProvider>
  );
  const mounted = render(tree());
  return () => mounted.rerender(tree());
}

// Exercise the same QueryClient as the draft, including a failed read retained
// after its last enabled observer unmounted.
async function mountForPrincipal(
  principalId: string,
  retainedFailures: string[] = [],
) {
  sdk._setApiBase(fixture.scope.apiBase);
  onTestFinished(() => sdk._setApiBase(''));
  const actual = await vi.importActual<typeof sdk>('@kontourai/station-sdk');
  const config = await vi.importActual<typeof configContext>(
    '../contexts/ConfigContext',
  );
  const models = await vi.importActual<typeof modelsContext>(
    '../contexts/ModelsContext',
  );
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  vi.spyOn(configContext, 'useConfig').mockImplementation(config.useConfig);
  vi.spyOn(modelsContext, 'useModelsCatalog').mockImplementation(
    models.useModelsCatalog,
  );
  vi.spyOn(sdk, 'useACPConnectionsQuery').mockImplementation(
    actual.useACPConnectionsQuery,
  );
  vi.spyOn(sdk, 'useModelPickerCatalogQuery').mockImplementation(
    actual.useModelPickerCatalogQuery,
  );
  vi.spyOn(sdk, 'useEngineConnectionsQuery').mockImplementation(
    actual.useEngineConnectionsQuery,
  );
  vi.spyOn(sdk, 'useConversationInventoryQuery').mockImplementation(
    actual.useConversationInventoryQuery,
  );
  vi.spyOn(sdk, 'useSkillExperienceInventoryQuery').mockImplementation(
    actual.useSkillExperienceInventoryQuery,
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  for (const key of retainedFailures) {
    await expect(
      client.fetchQuery({
        queryKey: [key],
        queryFn: async () => {
          throw new Error('station_owner_only');
        },
      }),
    ).rejects.toThrow('station_owner_only');
  }
  deviceSettingsStore.set('inboxOpen', true);
  onTestFinished(() => deviceSettingsStore.reset('inboxOpen'));
  mountDock({ client, observation: phoneObservation(principalId) });
}

const guest = 'human:tailscale-serve:guest@example.test';
const owner = 'human:local:operator';
const loadingChats = { name: 'Loading chats and tasks' };

function observeOwnerReads(inventory?: Promise<Response>) {
  const reads: string[] = [];
  const other = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(
        input instanceof Request ? input.url : String(input),
        fixture.scope.apiBase,
      ).pathname;
      if (
        ![
          '/api/conversations',
          '/api/connections/agents',
          '/api/connections/models',
          '/acp/connections',
          '/config/app',
          '/api/models',
          '/api/environments/ssh',
          '/api/environments/peers',
          '/api/skills/experiences',
        ].includes(path)
      )
        return other(input, init);
      reads.push(path);
      if (path === '/api/conversations' && inventory)
        return (await inventory).clone();
      return Response.json(
        {
          success: false,
          code: 'station_owner_only',
          error: 'station_owner_only',
        },
        { status: 403 },
      );
    },
  );
  return reads;
}

test('an empty guest dock settles without waiting for the owner’s chats', async () => {
  const reads = observeOwnerReads();
  await mountForPrincipal(guest);
  const inbox = within(
    await screen.findByRole('complementary', { name: 'Chats' }),
  );
  expect(await inbox.findByText('No chats yet')).toBeTruthy();
  expect(inbox.queryByRole('status', loadingChats)).toBeNull();
  expect(reads).not.toContain('/api/conversations');
});

test('a guest can refresh chats despite a retained inventory refusal', async () => {
  const reads = observeOwnerReads();
  await mountForPrincipal(guest, ['conversation-inventory']);
  expect(await screen.findByText('No chats yet')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'More dock actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Refresh chats' }));
  await waitFor(() => expect(fixture.refreshTasks).toHaveBeenCalled());
  expect(reads).not.toContain('/api/conversations');
  expect(screen.getByText('No chats yet')).toBeTruthy();
});

test('the owner sees loading rows until the conversation inventory answers', async () => {
  let finish!: (response: Response) => void;
  const reads = observeOwnerReads(
    new Promise<Response>((resolve) => {
      finish = resolve;
    }),
  );
  await mountForPrincipal(owner);
  const inbox = within(
    await screen.findByRole('complementary', { name: 'Chats' }),
  );
  expect(await inbox.findByRole('status', loadingChats)).toBeTruthy();
  expect(reads).toContain('/api/conversations');
  expect(inbox.queryByText('No chats yet')).toBeNull();
  finish(Response.json({ success: true, data: { items: [], hasMore: false } }));
  expect(await inbox.findByText('No chats yet')).toBeTruthy();
  expect(inbox.queryByRole('status', loadingChats)).toBeNull();
});

test('a guest draft ignores retained owner failures and makes no owner reads', async () => {
  const reads = observeOwnerReads();
  await mountForPrincipal(guest, ['model-picker-catalog', 'acp-connections']);
  await showDraft(GLOBAL_CONTEXT, undefined, undefined, false);
  expect(await screen.findByDisplayValue(message)).toBeTruthy();
  expect.soft(screen.queryByRole('alert')).toBeNull();
  expect.soft(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(reads).toEqual([]);
});

test.each([
  ['owner connection', owner],
  ['guest Project', guest],
])(
  'a failed %s read still offers recovery in the draft',
  async (_, principalId) => {
    const reads = observeOwnerReads();
    if (principalId === guest)
      fixture.projectError = new Error('Projects unavailable');
    await mountForPrincipal(principalId);
    await showDraft(GLOBAL_CONTEXT, undefined, undefined, false);
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeTruthy();
    if (principalId === owner)
      expect(reads).toContain('/api/connections/agents');
    else expect(reads).toEqual([]);
  },
);

async function openDraft({
  context = 'sample',
  initialFiles,
  intent,
  runSetup = true,
}: {
  context?: string;
  initialFiles?: File[];
  intent?: Partial<NewChatIntent>;
  runSetup?: boolean;
} = {}) {
  const refresh = mountDock();
  await showDraft(context, initialFiles, intent, runSetup);
  return refresh;
}

async function showDraft(
  context = 'sample',
  initialFiles?: File[],
  intent?: Partial<NewChatIntent>,
  runSetup = true,
) {
  act(() => {
    expect(
      dispatchNewChatIntent({
        initialPrompt: message,
        initialFiles,
        selection: {
          context,
          agentSlug: 'sample-agent',
          model: { modelId: 'model-a', providerOptions: {} },
        },
        ...intent,
      }),
    ).toBe(true);
  });
  if (intent?.startWithDefault) return;
  await screen.findByRole('form', { name: 'Start work' });
  if (runSetup) openRunSettings();
}

function openRunSettings() {
  fireEvent.click(
    within(screen.getByRole('form', { name: 'Start work' })).getByTestId(
      'run-setup-trigger',
    ),
  );
}

async function choosePermissions() {
  fireEvent.click(screen.getByRole('button', { name: /^Permissions:/ }));
  fireEvent.click(await screen.findByRole('radio', { name: /^Ask first/ }));
}

async function openAddModel() {
  if (!screen.queryByRole('button', { name: 'Add model' })) openRunSettings();
  fireEvent.click(screen.getByRole('button', { name: 'Add model' }));
}

async function chooseModels(models: string[]) {
  await choosePermissions();
  for (const model of models) {
    await openAddModel();
    fireEvent.click(
      await screen.findByRole('button', {
        name: new RegExp(`^Model ${model}`),
      }),
    );
  }
}

async function selectSeveral(models = ['B']) {
  const refresh = await openDraft();
  await chooseModels(models);
  return refresh;
}

async function startSeveral(models = ['B']) {
  const refresh = await selectSeveral(models);
  fireEvent.click(
    screen.getByRole('button', { name: `Start ${models.length + 1} chats` }),
  );
  await waitFor(() => expect(starts).toHaveLength(1));
  return refresh;
}

function draftField() {
  return screen.getByRole<HTMLTextAreaElement>('textbox', {
    name: 'What would you like done?',
  });
}

async function sendAndStartAnother() {
  fireEvent.click(
    screen.getByRole('button', { name: 'Send and start another' }),
  );
  await waitFor(() => expect(starts).toHaveLength(1));
  expect(fixture.backgroundMounted.size).toBe(1);
}

test.each(['worktree', 'refused'] as const)(
  'a dismissed starting draft reports a %s answer and only restores unsent text',
  async (outcome) => {
    fixture.sendAnother = true;
    await openDraft({ runSetup: false });
    await sendAndStartAnother();
    fireEvent.keyDown(draftField(), { key: 'Escape' });
    expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
    if (outcome === 'worktree') {
      act(() => {
        expect(dispatchNewChatIntent({})).toBe(true);
      });
      await screen.findByRole('form', { name: 'Start work' });
      expect(draftField().value).toBe('');
    }
    await act(async () => answer(0, outcome));
    expect(fixture.backgroundMounted.size).toBe(0);
    await waitFor(() => {
      const notice = toastStore.getSnapshot().at(-1);
      expect(toastStore.getSnapshot()).toHaveLength(1);
      if (outcome === 'worktree') {
        expect(notice?.message).toBe(`Started “${message}”`);
        expect(
          notice?.actions?.some((action) => action.label === 'Open chat'),
        ).toBe(true);
      } else {
        expect(notice?.message).toMatch(
          /separate copy.*text is in the chat draft/i,
        );
        expect(
          notice?.actions?.some((action) => action.label === 'Open chat'),
        ).toBe(true);
      }
    });
    if (outcome === 'refused') {
      act(() => navigationStore.setDockState(false, false));
      expect(navigationStore.getSnapshot().isDockOpen).toBe(false);
      const openChat = toastStore
        .getSnapshot()
        .at(-1)
        ?.actions?.find((action) => action.label === 'Open chat');
      act(() => openChat?.onClick());
      expect(navigationStore.getSnapshot().isDockOpen).toBe(true);
      expect(await screen.findByDisplayValue(message)).toBeTruthy();
      return;
    }
    act(() => {
      expect(dispatchNewChatIntent({})).toBe(true);
    });
    await screen.findByRole('form', { name: 'Start work' });
    expect(draftField().value).toBe('');
  },
);

test('focuses a fresh draft only after the sent chat is accepted', async () => {
  fixture.sendAnother = true;
  fixture.preview = false;
  await openDraft();
  await sendAndStartAnother();
  expect(draftField().value).toBe(message);
  expect(draftField().readOnly).toBe(true);
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => {
    expect(draftField().value).toBe('');
    expect(document.activeElement).toBe(draftField());
  });
  expect(navigationStore.getSnapshot().activeChat).toBeNull();
  const sent = activeChatsStore.getSnapshot()[starts[0].conversationId!];
  expect(sent.conversationId).toBe(`accepted-${starts[0].conversationId}`);
  expect(sent.messages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ role: 'user', content: message }),
    ]),
  );
  expect(screen.getByRole('button', { name: 'Project: Sample' })).toBeTruthy();
  expect(screen.getByRole('button', { name: /1 working/ })).toBeTruthy();
});

test('keeps the draft files read-only while Station answers', async () => {
  fixture.sendAnother = true;
  await openDraft({ runSetup: false });
  await sendAndStartAnother();
  const form = screen.getByRole('form', { name: 'Start work' });
  expect(
    within(form).getByRole<HTMLButtonElement>('button', {
      name: 'Attach files',
    }).disabled,
  ).toBe(true);
  fireEvent.paste(draftField(), {
    clipboardData: {
      files: [new File(['image'], 'pasted.png', { type: 'image/png' })],
      items: [],
    },
  });
  expect(within(form).queryByText('pasted.png')).toBeNull();
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(draftField().value).toBe(''));
  expect(
    within(form).getByRole<HTMLButtonElement>('button', {
      name: 'Attach files',
    }).disabled,
  ).toBe(false);
});

test('starting stops the draft microphone before Station answers', async () => {
  fixture.sendAnother = true;
  const listeners = new Set<() => void>();
  let state: STTProvider['state'] = 'idle';
  const setState = (next: typeof state) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const stopListening = vi.fn(() => setState('idle'));
  fixture.voice = {
    id: 'sample-mic',
    name: 'Sample microphone',
    isSupported: true,
    get state() {
      return state;
    },
    transcript: '',
    startListening: () => setState('listening'),
    stopListening,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  await openDraft({ runSetup: false });
  fireEvent.click(
    await screen.findByRole('button', { name: 'Dictate message' }),
  );
  expect(state).toBe('listening');
  await sendAndStartAnother();
  expect(stopListening).toHaveBeenCalledTimes(1);
  expect(state).toBe('idle');
  expect(starts[0].message).toBe(message);
  await act(async () => answer(0, 'worktree'));
  expect(draftField().value).toBe('');
});

test('a thrown start unlocks the described setup and Project controls', async () => {
  fixture.sendAnother = true;
  await openDraft({ runSetup: false });
  const field = draftField();
  const setup = screen.getByRole<HTMLFieldSetElement>('group', {
    name: 'Chat setup',
  });
  const project = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Project: Sample',
  });
  const throwingOpen = vi
    .spyOn(activeChatsStore, 'initChat')
    .mockImplementationOnce(() => {
      throw new Error('The chat could not open.');
    });
  onTestFinished(() => throwingOpen.mockRestore());
  fireEvent.click(
    screen.getByRole('button', { name: 'Send and start another' }),
  );
  expect(setup.disabled).toBe(true);
  expect(project.disabled).toBe(true);
  const reasonId = field.getAttribute('aria-describedby');
  expect(reasonId).toBeTruthy();
  expect(setup.getAttribute('aria-describedby')).toBe(reasonId);
  expect(project.getAttribute('aria-describedby')).toBe(reasonId);
  expect(document.getElementById(reasonId!)?.textContent).toContain(
    'Wait before editing the draft.',
  );
  await waitFor(() => {
    expect(setup.disabled).toBe(false);
    expect(project.disabled).toBe(false);
    expect(setup.getAttribute('aria-describedby')).toBeNull();
    expect(project.getAttribute('aria-describedby')).toBeNull();
  });
  expect(field.value).toBe(message);
  expect(starts).toHaveLength(0);
  expect(fixture.backgroundMounted.size).toBe(0);
  await sendAndStartAnother();
  await act(async () => answer(0, 'worktree'));
});

test('a collapsed dock reports a thrown several-model start once', async () => {
  fixture.sendAnother = true;
  await selectSeveral();
  const throwingOpen = vi
    .spyOn(activeChatsStore, 'initChat')
    .mockImplementationOnce(() => {
      throw new Error('The chat could not open.');
    });
  onTestFinished(() => throwingOpen.mockRestore());
  fireEvent.click(
    screen.getByRole('button', { name: 'Send and start another' }),
  );
  act(() => navigationStore.setDockState(false, false));
  await waitFor(() => expect(toastStore.getSnapshot()).toHaveLength(1));
  expect(toastStore.getSnapshot()[0].type).toBe('warning');
  expect(starts).toHaveLength(0);
  expect(fixture.backgroundMounted.size).toBe(0);
  act(() => navigationStore.setDockState(true, false));
  expect(draftField().value).toBe(message);
  expect(screen.getByRole('status', { name: 'Start result' }).textContent).toBe(
    '',
  );
});

async function holdFileStart(background: boolean) {
  fixture.sendAnother = background;
  fixture.preview = background;
  setClientCredentialResolver(() => ({
    origin: fixture.scope.apiBase,
    requestAuthority: fixture.scope,
  }));
  onTestFinished(() => setClientCredentialResolver(undefined));
  const refresh = await openDraft({
    runSetup: false,
    initialFiles: [
      new File(['test attachment'], 'notes.txt', { type: 'text/plain' }),
    ],
  });
  fireEvent.click(
    screen.getByRole('button', {
      name: background ? 'Send and start another' : 'Start',
    }),
  );
  await waitFor(() =>
    expect(finishFileRead, attachmentRequests.join(', ')).toBeTypeOf(
      'function',
    ),
  );
  const chatId = Object.keys(activeChatsStore.getSnapshot())[0];
  if (background) await openReceivingChat(chatId);
  return { chatId, refresh };
}

async function openReceivingChat(chatId: string) {
  act(() => {
    navigationStore.setDockState(true, false);
    navigationStore.navigate('/', { chat: chatId });
  });
  await waitFor(() => {
    expect(navigationStore.getSnapshot().activeChat).toBe(chatId);
    expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
    // The start form can disappear while the reply composer is still loading.
    expect(screen.queryByRole('textbox', { name: 'Message' })).not.toBeNull();
  });
}

test('Enter cannot send before the receiving chat has read its attachment', async () => {
  fixture.sendAnother = true;
  setClientCredentialResolver(() => ({
    origin: fixture.scope.apiBase,
    requestAuthority: fixture.scope,
  }));
  onTestFinished(() => setClientCredentialResolver(undefined));
  const file = new File(['test attachment'], 'notes.txt', {
    type: 'text/plain',
  });
  const read = FileReader.prototype.readAsDataURL;
  let releaseRead: (() => void) | undefined;
  const hold = vi
    .spyOn(FileReader.prototype, 'readAsDataURL')
    .mockImplementation(function (this: FileReader, blob: Blob) {
      if (blob === file) releaseRead = () => read.call(this, blob);
      else read.call(this, blob);
    });
  onTestFinished(() => hold.mockRestore());
  await openDraft({ runSetup: false, initialFiles: [file] });
  fireEvent.click(
    screen.getByRole('button', { name: 'Send and start another' }),
  );
  await waitFor(() => expect(releaseRead).toBeTypeOf('function'));
  await openReceivingChat(Object.keys(activeChatsStore.getSnapshot())[0]);
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message',
  });
  expect(field.readOnly).toBe(true);
  expect(field.value).toBe(message);
  await act(async () => {
    field.focus();
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
  });
  await waitFor(() =>
    expect(field.value === message || starts.length > 0).toBe(true),
  );
  expect(starts).toHaveLength(0);
  expect(field.value).toBe(message);
  releaseRead?.();
  await waitFor(() => expect(finishFileRead).toBeTypeOf('function'));
  await act(async () => finishFileRead?.());
  await waitFor(() => expect(starts).toHaveLength(1));
  expect(starts[0]).toMatchObject({
    message,
    attachments: [expect.objectContaining({ name: 'notes.txt' })],
  });
  await act(async () => answer(0, 'worktree'));
  expect(starts).toHaveLength(1);
  expect(field.value).toBe('');
});

test.each([false, true])(
  'one Start owns the prompt while a file stages (background %s)',
  async (background) => {
    await holdFileStart(background);
    const send = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'Send',
    });
    expect(send.disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), {
      key: 'Enter',
      ctrlKey: true,
    });
    expect(starts).toHaveLength(0);
    await act(async () => finishFileRead?.());
    await waitFor(() => expect(starts).toHaveLength(1));
    expect(starts[0]).toMatchObject({
      message,
      attachments: [expect.objectContaining({ name: 'notes.txt' })],
    });
    await act(async () => answer(0, 'worktree'));
    expect(starts).toHaveLength(1);
    expect(
      activeChatsStore.getSnapshot()[starts[0].conversationId!].input ?? '',
    ).toBe('');
  },
);

test('a background start cannot send a prompt another writer already consumed', async () => {
  const { chatId } = await holdFileStart(true);
  // Another view can consume the prompt without using this reader's Send button.
  act(() =>
    activeChatsStore.updateChat(chatId, {
      input: '',
      messages: [
        {
          id: 'prior-message',
          role: 'user',
          content: message,
          timestamp: Date.now(),
        },
      ],
    }),
  );
  await act(async () => finishFileRead?.());
  await waitFor(() => {
    expect(starts).toHaveLength(0);
    expect(toastStore.getSnapshot().at(-1)?.message).toContain('Not sent.');
  });
  const chat = activeChatsStore.getSnapshot()[chatId];
  expect(chat.messages).toHaveLength(1);
  expect(fixture.backgroundMounted.size).toBe(0);
  act(() => {
    expect(dispatchNewChatIntent({ initialPrompt: message })).toBe(true);
  });
  await screen.findByRole('form', { name: 'Start work' });
  await sendAndStartAnother();
  await act(async () => answer(0, 'worktree'));
});

test('the receiving composer stays read-only until a refusal preserves a newer draft', async () => {
  const { chatId } = await holdFileStart(true);
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message',
  });
  expect(field.readOnly).toBe(true);
  expect(field).toHaveProperty('value', message);
  expect(
    document.getElementById(field.getAttribute('aria-describedby') ?? '')
      ?.textContent,
  ).toContain('Wait before editing the draft.');
  const user = userEvent.setup();
  await user.type(field, 'This cannot edit the pending draft.');
  expect(field.value).toBe(message);
  await act(async () => finishFileRead?.());
  await waitFor(() => expect(starts).toHaveLength(1));
  act(() => activeChatsStore.updateChat(chatId, { input: 'A newer draft.' }));
  await act(async () => answer(0, 'refused'));
  expect(activeChatsStore.getSnapshot()[chatId]?.input).toBe('A newer draft.');
  expect(starts).toHaveLength(1);
});

test('an upload failure leaves a newer receiving draft intact without sending', async () => {
  const { chatId } = await holdFileStart(true);
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message',
  });
  await userEvent.setup().type(field, 'Attempted edit.');
  expect(field.value).toBe(message);
  act(() => activeChatsStore.updateChat(chatId, { input: 'A newer draft.' }));
  await act(async () => finishFileRead?.(503));
  await waitFor(() => {
    expect(fixture.backgroundMounted.size).toBe(0);
    expect(toastStore.getSnapshot().at(-1)?.message).toContain(
      'Your original text is in the chat notice.',
    );
  });
  expect(starts).toHaveLength(0);
  expect(field.value).toBe('A newer draft.');
  // The toast comes first; the notice in the chat may render after it.
  expect(
    await screen.findByText(/Original message \(not sent\):/),
  ).toBeTruthy();
});

test('ordinary Start waits through a connection change during upload and sends the file once', async () => {
  const { refresh } = await holdFileStart(false);
  fixture.authorityCurrent = false;
  await act(async () => refresh());
  expect(starts).toHaveLength(0);
  fixture.authorityCurrent = true;
  await act(async () => {
    refresh();
    finishFileRead?.();
  });
  await waitFor(() => expect(starts).toHaveLength(1));
  expect(starts[0]).toMatchObject({
    message,
    attachments: [expect.objectContaining({ name: 'notes.txt' })],
  });
  await act(async () => answer(0, 'worktree'));
  expect(starts).toHaveLength(1);
});

test('keeps one notice for a dismissed several-model start', async () => {
  fixture.sendAnother = true;
  await openDraft();
  await chooseModels(['B']);
  await sendAndStartAnother();
  fireEvent.keyDown(draftField(), { key: 'Escape' });
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(2));
  await act(async () => answer(1, 'worktree'));
  const notices = toastStore.getSnapshot();
  expect(notices).toHaveLength(1);
  expect(notices[0].message).toContain('Started 2 of 2 chats.');
  expect(notices[0].message).toContain(message);
  expect(notices[0].actions?.[0]?.label).toBe('Open chat');
});

test.each([false, true])(
  'a start explains a thrown file read without sending (background %s)',
  async (background) => {
    fixture.preview = false;
    fixture.sendAnother = background;
    const file = new File(['broken attachment'], 'notes.txt', {
      type: 'text/plain',
    });
    vi.spyOn(file, 'slice').mockImplementation(() => {
      throw new Error('Test file read failed');
    });
    await openDraft({ initialFiles: [file], runSetup: false });
    fireEvent.click(
      screen.getByRole('button', {
        name: background ? 'Send and start another' : 'Start',
      }),
    );
    if (background) {
      expect(
        await screen.findByText(/files could not be attached/i),
      ).toBeTruthy();
    } else {
      await waitFor(() =>
        expect(toastStore.getSnapshot().at(-1)?.message).toBe(
          'The files could not be attached.',
        ),
      );
    }
    expect(starts).toHaveLength(0);
    expect(fixture.backgroundMounted.size).toBe(0);
  },
);

test('unmounting the pane releases its background sender', async () => {
  fixture.sendAnother = true;
  await openDraft({ runSetup: false });
  await sendAndStartAnother();
  cleanup();
  expect(fixture.backgroundMounted.size).toBe(0);
  await act(async () => answer(0, 'worktree'));
  expect(starts).toHaveLength(1);
});

test('names the accepted chat when the dock was collapsed during the send', async () => {
  fixture.sendAnother = true;
  await openDraft({ runSetup: false });
  await sendAndStartAnother();
  act(() => navigationStore.setDockState(false, false));
  await act(async () => answer(0, 'worktree'));
  await waitFor(() =>
    expect(toastStore.getSnapshot()).toEqual([
      expect.objectContaining({
        message: `Started “${message}”`,
        actions: [expect.objectContaining({ label: 'Open chat' })],
      }),
    ]),
  );
  act(() => navigationStore.setDockState(true, false));
  const status = await screen.findByRole('status', { name: 'Start result' });
  expect(status.textContent).toBe('');
  expect(draftField().value).toBe('');
});

test.each(['ask', 'auto'] as const)(
  'a fresh draft carries Auto only if the added engine also inherits Auto (%s)',
  async (secondDefault) => {
    fixture.sendAnother = true;
    fixture.approvalDefault = 'auto';
    fixture.secondApprovalDefault = secondDefault;
    await openDraft();
    await openAddModel();
    fireEvent.click(await screen.findByRole('button', { name: /^Model B/ }));
    await choosePermissions();
    fireEvent.click(screen.getByRole('button', { name: /^Permissions:/ }));
    fireEvent.click(await screen.findByRole('radio', { name: /^Auto/ }));
    await sendAndStartAnother();
    await act(async () => answer(0, 'worktree'));
    await waitFor(() => expect(starts).toHaveLength(2));
    expect(starts.map(({ setApprovalMode }) => setApprovalMode)).toEqual([
      'auto',
      'auto',
    ]);
    await act(async () => answer(1, 'worktree'));
    expect(draftField().value).toBe('');
    expect(
      screen.getByRole('status', { name: 'Start result' }).textContent,
    ).toBe(
      secondDefault === 'ask'
        ? `Sent. ${message} Auto was not kept for the next chat.`
        : `Sent. ${message}`,
    );
    fireEvent.change(draftField(), {
      target: { value: 'Try the next request.' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Send and start another' }),
    );
    await waitFor(() => expect(starts).toHaveLength(3));
    await act(async () => answer(2, 'worktree'));
    await waitFor(() => expect(starts).toHaveLength(4));
    const expected = secondDefault === 'auto' ? 'auto' : undefined;
    expect(
      starts.slice(2).map(({ setApprovalMode }) => setApprovalMode),
    ).toEqual([expected, expected]);
    await act(async () => answer(3, 'worktree'));
  },
);

test.each([
  {
    label: 'Full access',
    pick: 'never',
    carried: undefined,
    approvalDefault: undefined,
  },
  {
    label: 'Ask first',
    pick: 'ask',
    carried: 'ask',
    approvalDefault: undefined,
  },
  {
    label: 'Auto',
    pick: 'auto',
    carried: undefined,
    approvalDefault: undefined,
  },
  { label: 'Auto', pick: 'auto', carried: 'auto', approvalDefault: 'auto' },
  { label: 'Auto', pick: 'auto', carried: 'auto', approvalDefault: 'never' },
] as const)(
  'keeps only non-elevated permissions after an accepted start ($label, default $approvalDefault)',
  async ({ label, pick, carried, approvalDefault }) => {
    fixture.sendAnother = true;
    const refresh = await openDraft();
    const announcement = screen.getByRole('status', { name: 'Start result' });
    fireEvent.click(screen.getByRole('button', { name: /^Permissions:/ }));
    fireEvent.click(
      await screen.findByRole('radio', { name: new RegExp(`^${label}`) }),
    );
    if (pick === 'never')
      fireEvent.click(
        await screen.findByRole('button', { name: 'Enable full access' }),
      );
    if (approvalDefault) {
      fixture.approvalDefault = approvalDefault;
      await act(async () => refresh());
    }
    await sendAndStartAnother();
    expect(starts[0].setApprovalMode).toBe(pick);
    await act(async () => answer(0, 'worktree'));
    await waitFor(() => expect(draftField().value).toBe(''));
    expect(screen.getByRole('status', { name: 'Start result' })).toBe(
      announcement,
    );
    expect(announcement.textContent).toContain(`Sent. ${message}`);
    if (carried) expect(announcement.textContent).not.toContain('was not kept');
    else
      expect(announcement.textContent).toBe(
        `Sent. ${message} ${label} was not kept for the next chat.`,
      );
    fireEvent.change(draftField(), {
      target: { value: 'Send a new request.' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Send and start another' }),
    );
    await waitFor(() => expect(starts).toHaveLength(2));
    expect(starts[1].setApprovalMode).toBe(carried);
    await act(async () => answer(1, 'worktree'));
  },
);

test.each(['refused', 'unconfirmed'] as const)(
  'send and start another keeps the draft when the send is %s',
  async (outcome) => {
    fixture.sendAnother = true;
    await openDraft();
    await sendAndStartAnother();
    await act(async () =>
      outcome === 'refused'
        ? answer(0, 'refused')
        : disconnects[0](new TypeError('Failed to fetch')),
    );
    await screen.findByText(
      outcome === 'refused'
        ? /couldn.t make a separate copy/i
        : /start was not confirmed/i,
    );
    expect(draftField().value).toBe(message);
    expect(navigationStore.getSnapshot().activeChat).toBeNull();
    expect(starts).toHaveLength(1);
    expect(fixture.backgroundMounted.size).toBe(0);
    expect(toastStore.getSnapshot()).toHaveLength(0);
    if (outcome === 'unconfirmed') {
      fireEvent.click(screen.getByRole('button', { name: /^Agent & model:/ }));
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Start' })
          .disabled,
      ).toBe(true);
      expect(screen.getByText(/start was not confirmed/i)).toBeTruthy();
    }
  },
);

test.each([true, false])(
  'a 503 is definitive only with a Station answer (%s)',
  async (stationAnswer) => {
    fixture.sendAnother = true;
    await openDraft();
    await sendAndStartAnother();
    await act(async () =>
      replies[0](
        Response.json(
          {
            success: false,
            code: 'worktree_unavailable',
            error:
              'Station could not resolve worktree base HEAD to a Git commit.',
          },
          {
            status: 503,
            headers: stationAnswer
              ? {
                  [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE,
                }
              : {},
          },
        ),
      ),
    );
    const result = stationAnswer
      ? /couldn.t make a separate copy/i
      : /start was not confirmed/i;
    expect(await screen.findByText(result)).toBeTruthy();
    expect(draftField().value).toBe(message);
    expect(fixture.backgroundMounted.size).toBe(0);
  },
);

test('a late acceptance clears the unconfirmed draft and announces the chat once', async () => {
  fixture.sendAnother = true;
  await openDraft({ runSetup: false });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    fireEvent.click(
      screen.getByRole('button', { name: 'Send and start another' }),
    );
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.getByText(/start was not confirmed/i)).toBeTruthy();
    await act(async () => answer(0, 'worktree'));
    expect(draftField().value).toBe('');
    expect(screen.queryByText(/start was not confirmed/i)).toBeNull();
    expect(
      screen.getByRole('status', { name: 'Start result' }).textContent,
    ).toContain(`Sent. ${message}`);
    expect(toastStore.getSnapshot()).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

test('a pending reservation reports the same message and releases it on late refusal', async () => {
  fixture.sendAnother = true;
  await openDraft({ runSetup: false });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    fireEvent.click(
      screen.getByRole('button', { name: 'Send and start another' }),
    );
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    fireEvent.keyDown(draftField(), { key: 'Escape' });
    act(() => {
      expect(dispatchNewChatIntent({ initialPrompt: message })).toBe(true);
    });
    await vi.waitFor(() => expect(draftField().value).toBe(message));
    fireEvent.click(
      screen.getByRole('button', { name: 'Send and start another' }),
    );
    expect(
      screen.getByText('This message is already being sent.'),
    ).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Start' }).disabled,
    ).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    await act(async () => answer(0, 'refused'));
    fireEvent.click(
      screen.getByRole('button', { name: 'Send and start another' }),
    );
    await vi.waitFor(() => expect(starts).toHaveLength(2));
    await act(async () => answer(1, 'worktree'));
    expect(fixture.backgroundMounted.size).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test.each(['remove chat', 'change Station'] as const)(
  'a checked start releases its reservation when you %s',
  async (ending) => {
    fixture.sendAnother = true;
    const refresh = await openDraft({ runSetup: false });
    const scope = fixture.scope;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.click(
        screen.getByRole('button', { name: 'Send and start another' }),
      );
      await vi.waitFor(() => expect(starts).toHaveLength(1));
      await act(async () => vi.advanceTimersByTimeAsync(30_000));
      expect(screen.getByText(/start was not confirmed/i)).toBeTruthy();
      act(() => {
        if (ending === 'remove chat') {
          activeChatsStore.removeChat(starts[0].conversationId!);
        } else {
          fixture.authorityCurrent = false;
          fixture.scope = {
            ...scope,
            authorityKey: 'another-start-authority',
            isCurrent: () => true,
          };
          refresh();
        }
      });
      fireEvent.keyDown(draftField(), { key: 'Escape' });
      act(() => {
        expect(dispatchNewChatIntent({ initialPrompt: message })).toBe(true);
      });
      await vi.waitFor(() => expect(draftField().value).toBe(message));
      fireEvent.click(
        screen.getByRole('button', { name: 'Send and start another' }),
      );
      await vi.waitFor(() => expect(starts).toHaveLength(2));
      await act(async () => answer(1, 'worktree'));
    } finally {
      fixture.scope = scope;
      vi.useRealTimers();
    }
  },
);

test('discarding a checked outbox message lets a new draft send the same words', async () => {
  fixture.sendAnother = true;
  const station = {
    apiBase: fixture.scope.apiBase,
    authorityNamespace: 'sample-operator',
    host: true,
  };
  noteCurrentStation(station);
  const storage = new Map<string, unknown>();
  _setOutboundQueueStorage({
    getItem: async (key) => storage.get(key),
    setItem: async (key, value) => {
      storage.set(key, value);
    },
    updateItem: async (key, update) => {
      storage.set(key, update(storage.get(key)));
    },
  });
  await openDraft({ runSetup: false });
  await sendAndStartAnother();
  const { conversationId, clientTurnId } = starts[0];
  await act(async () => disconnects[0](new TypeError('Failed to fetch')));
  await screen.findByText(/start was not confirmed/i);
  await act(async () =>
    projectOutboundQueueEntries(await outboundDispatch.snapshot()),
  );
  expect(
    activeChatsStore.getSnapshot()[conversationId!]?.outboundQueuedTurns?.[0]
      ?.clientTurnId,
  ).toBe(clientTurnId);
  await act(async () => {
    expect(
      await discardMessage(conversationId!, clientTurnId!, 'unconfirmed'),
    ).toBe('removed');
    projectOutboundQueueEntries(
      await outboundDispatch.snapshot(),
      await outboundDispatch.retiredKeys(),
    );
    activeChatsStore.updateChat(conversationId!, { status: 'idle' });
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Send and start another' }),
  );
  await waitFor(() => expect(starts).toHaveLength(2));
  await act(async () => answer(1, 'worktree'));
});

test('shows the worktree recovery reason on a refused start', async () => {
  fixture.sendAnother = true;
  await openDraft();
  await sendAndStartAnother();
  await act(async () => answer(0, 'refused'));
  expect(
    await screen.findByText(/make a commit on the current branch/i),
  ).toBeTruthy();
  expect(draftField().value).toBe(message);
});

test('keeps the draft and shows Full access recovery on refusal', async () => {
  fixture.sendAnother = true;
  await openDraft({ runSetup: false });
  await sendAndStartAnother();
  await act(async () =>
    replies[0](
      Response.json(
        {
          success: false,
          code: APPROVAL_FULL_ACCESS_NOT_GRANTED_CODE,
          error: 'Full access was refused.',
        },
        {
          status: 403,
          headers: { [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE },
        },
      ),
    ),
  );
  expect(await screen.findByText('Full access recovery')).toBeTruthy();
  expect(draftField().value).toBe(message);
});

test('leaving for another chat works while a start sends in the background', async () => {
  fixture.sendAnother = true;
  await openDraft({ runSetup: false });
  act(() =>
    activeChatsStore.initChat('existing-chat', {
      agentSlug: 'sample-agent',
      agentName: 'Sample Agent',
      title: 'Existing chat',
      projectSlug: 'sample',
      projectName: 'Sample',
    }),
  );
  await sendAndStartAnother();
  const tab = await screen.findByRole('button', { name: /^Existing chat/ });
  fireEvent.click(tab);
  await waitFor(() =>
    expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull(),
  );
  expect(navigationStore.getSnapshot().activeChat).toBe('existing-chat');
  expect(
    document.querySelector('.chat-dock__active-identity-title')?.textContent,
  ).toBe('Existing chat');
  await act(async () => answer(0, 'worktree'));
  expect(navigationStore.getSnapshot().activeChat).toBe('existing-chat');
});

describe('a start handed over by a page the person has left', () => {
  // The dock listens once the first view is there.
  beforeEach(markHomeStartPainted);
  const agent = () =>
    ({ slug: 'sample-agent', name: 'Sample Agent' }) as unknown as AgentData;
  const handOver = async (onOpened: () => void) => {
    // The preview for starting another chat is off: this is no part of it.
    fixture.sendAnother = false;
    await openDraft({ runSetup: false });
    fireEvent.change(draftField(), { target: { value: 'Something else' } });
    act(() => navigationStore.setDockState(false, false));
    const before = navigationStore.getSnapshot();
    await waitFor(() => {
      expect(
        dispatchBackgroundStart({
          draftText: message,
          sender: { isCurrent: () => false, onResult: () => {}, onOpened },
          start: {
            label: 'A',
            selection: {
              ...readStartChatSelection([
                agent(),
                'sample',
                'Sample',
                message,
                'model-a',
                'session override',
              ]),
              sendInitialMessage: true,
            },
          },
        }),
      ).toBe(true);
    });
    return before;
  };

  test('sends once, opens nothing and names the chat', async () => {
    const onOpened = vi.fn();
    const before = await handOver(onOpened);
    await waitFor(() => expect(starts).toHaveLength(1));
    expect(starts[0]).toMatchObject({
      message,
      target: { agent: 'sample-agent', model: { override: 'model-a' } },
    });
    expect(onOpened).toHaveBeenCalledOnce();
    await act(async () => answer(0, 'worktree'));
    await waitFor(() =>
      expect(toastStore.getSnapshot()).toEqual([
        expect.objectContaining({
          message: `Started “${message}”`,
          actions: [expect.objectContaining({ label: 'Open chat' })],
        }),
      ]),
    );
    // One press, one request, one chat.
    expect(starts).toHaveLength(1);
    expect(Object.keys(activeChatsStore.getSnapshot())).toHaveLength(1);
    const after = navigationStore.getSnapshot();
    expect(after.isDockOpen).toBe(before.isDockOpen);
    expect(after.activeChat).toBe(before.activeChat);
    // The dock's own draft is somebody else's text.
    act(() => navigationStore.setDockState(true, false));
    expect(draftField().value).toBe('Something else');
  });

  test('a refusal leaves the message in that chat, with a way to it', async () => {
    await handOver(vi.fn());
    await waitFor(() => expect(starts).toHaveLength(1));
    await act(async () => answer(0, 'refused'));
    await waitFor(() =>
      expect(toastStore.getSnapshot()).toEqual([
        expect.objectContaining({
          type: 'warning',
          message: expect.stringContaining('Your text is in the chat draft.'),
          actions: [expect.objectContaining({ label: 'Open chat' })],
        }),
      ]),
    );
    expect(
      Object.values(activeChatsStore.getSnapshot()).map(({ input }) => input),
    ).toContain(message);
  });

  test('without a Station to start on, the page gets its message back', async () => {
    const onResult = vi.fn();
    await openDraft({ runSetup: false });
    fixture.authorityCurrent = false;
    await waitFor(() => {
      const taken = dispatchBackgroundStart({
        draftText: message,
        sender: { isCurrent: () => true, onResult },
        start: {
          label: 'A',
          selection: readStartChatSelection([
            agent(),
            'sample',
            'Sample',
            message,
          ]),
        },
      });
      expect(taken).toBe(true);
    });
    await waitFor(() => expect(onResult).toHaveBeenCalledOnce());
    expect(onResult.mock.calls[0][0]).toBe('not-sent');
    expect(starts).toHaveLength(0);
    fixture.authorityCurrent = true;
  });
});

test('the phone menu starts a chat by keyboard and waits for a tap to focus the fresh prompt', async () => {
  fixture.sendAnother = true;
  fixture.mobile = true;
  const keyboard = userEvent.setup();
  await openDraft({ runSetup: false });
  const trigger = screen.getByRole('button', { name: 'Composer actions' });
  trigger.focus();
  await keyboard.keyboard('{Enter}');
  const action = await screen.findByRole('menuitem', {
    name: /Send and start another/,
  });
  const mac = navigator.platform.toUpperCase().includes('MAC');
  expect(action.getAttribute('aria-keyshortcuts')).toBe(
    mac ? 'Meta+Shift+Enter' : 'Control+Shift+Enter',
  );
  const attach = screen.getByRole('menuitem', { name: 'Attach files' });
  expect(document.activeElement).toBe(attach);
  await keyboard.keyboard('{ArrowDown}');
  expect(document.activeElement).toBe(action);
  await keyboard.keyboard('{Enter}');
  await waitFor(() => expect(starts).toHaveLength(1));
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(draftField().value).toBe(''));
  expect(document.activeElement).not.toBe(draftField());
});

test('opens a fresh several-model draft after the first receipt while the second sends', async () => {
  fixture.sendAnother = true;
  await selectSeveral();
  await sendAndStartAnother();
  expect(draftField().value).toBe(message);
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => {
    expect(draftField().value).toBe('');
    expect(document.activeElement).toBe(draftField());
    expect(starts).toHaveLength(2);
  });
  expect(
    screen.getByRole('button', { name: /^Remove model Model B/ }),
  ).toBeTruthy();
  expect(starts[1].message).toBe(message);
  await act(async () => answer(1, 'worktree'));
});

test('overlapping sequences wait for their own receipts', async () => {
  fixture.sendAnother = true;
  await selectSeveral(['B', 'C']);
  await sendAndStartAnother();
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(2));

  const nextMessage = 'Compare a new sample.';
  fireEvent.change(draftField(), { target: { value: nextMessage } });
  fireEvent.click(
    screen.getByRole('button', { name: 'Send and start another' }),
  );
  await waitFor(() => expect(starts).toHaveLength(3));
  expect(starts[2].message).toBe(nextMessage);
  expect(starts[2].target.model?.override).toBe('model-a');

  await act(async () => answer(1, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(4));
  expect(starts[3].message).toBe(message);
  expect(starts[3].target.model?.override).toBe('model-c');

  await act(async () => answer(2, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(5));
  expect(starts[4].message).toBe(nextMessage);
  expect(starts[4].target.model?.override).toBe('model-b');
  await act(async () => answer(4, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(6));
  expect(starts[5].message).toBe(nextMessage);
  expect(starts[5].target.model?.override).toBe('model-c');
  await act(async () => {
    answer(3, 'worktree');
    answer(5, 'worktree');
  });
});

test('the start-another shortcut sends and focuses the next draft', async () => {
  fixture.sendAnother = true;
  await openDraft({ runSetup: false });
  const field = draftField();
  const mac = navigator.platform.toUpperCase().includes('MAC');
  expect(
    screen
      .getByRole('button', { name: 'Send and start another' })
      .getAttribute('title'),
  ).toBe(mac ? '⌘⇧Enter' : 'Ctrl+Shift+Enter');
  expect(
    screen
      .getByRole('button', { name: 'Send and start another' })
      .getAttribute('aria-keyshortcuts'),
  ).toBe(mac ? 'Meta+Shift+Enter' : 'Control+Shift+Enter');
  field.focus();
  await act(async () => {
    expect(
      fireEvent.keyDown(field, {
        isComposing: true,
        key: 'Enter',
        ctrlKey: !mac,
        metaKey: mac,
        shiftKey: true,
      }),
    ).toBe(true);
  });
  expect(starts).toHaveLength(0);
  fireEvent.keyDown(field, {
    key: 'Enter',
    ctrlKey: !mac,
    metaKey: mac,
    shiftKey: true,
  });
  await waitFor(() => expect(starts).toHaveLength(1));
  expect(field.value).toBe(message);
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(draftField().value).toBe(''));
});

test('starts the same model twice with distinct thinking effort', async () => {
  fixture.effort = true;
  await openDraft({
    intent: {
      selection: {
        context: 'sample',
        agentSlug: 'sample-agent',
        model: { modelId: 'model-a', providerOptions: { effort: 'low' } },
      },
    },
  });
  await openAddModel();
  fireEvent.click(await screen.findByRole('button', { name: /^Model A/ }));
  fireEvent.click(await screen.findByRole('radio', { name: 'High' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add this model' }));
  expect(
    screen.getByRole('button', { name: 'Remove model Model A · High' }),
  ).toBeTruthy();
  await openAddModel();
  const picker = await screen.findByRole('dialog', {
    name: 'Agent & model',
  });
  fireEvent.click(within(picker).getByRole('button', { name: /^Model A/ }));
  fireEvent.click(await within(picker).findByRole('radio', { name: 'High' }));
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Add this model' })
      .disabled,
  ).toBe(true);
  expect(screen.getByText('Already chosen')).toBeTruthy();
  fireEvent.keyDown(picker, { key: 'Escape' });
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'Agent & model' })).toBeNull(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Start 2 chats' }));
  await waitFor(() => expect(starts).toHaveLength(1));
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(2));
  expect(starts[0].target.model).toEqual({
    override: 'model-a',
    options: { effort: 'low' },
  });
  expect(starts[1].target).toEqual({
    ...starts[0].target,
    model: { override: 'model-a', options: { effort: 'high' } },
  });
  expect(starts[1].message).toBe(starts[0].message);
  expect(starts[1].conversationId).not.toBe(starts[0].conversationId);
  await act(async () => answer(1, 'worktree'));
  expect(
    await screen.findByText('Model A · High', {
      selector: '.inbox-row__comparison-model',
    }),
  ).toBeTruthy();
});

test.each(['first', 'later'] as const)(
  'reports an unsent %s chat while account preferences load',
  async (position) => {
    fixture.preferencesLoading = position === 'first';
    const refresh = await selectSeveral();
    fireEvent.click(screen.getByRole('button', { name: 'Start 2 chats' }));
    if (position === 'later') {
      await waitFor(() => expect(starts).toHaveLength(1));
      fixture.preferencesLoading = true;
      refresh();
      await act(async () => answer(0, 'worktree'));
    }
    await waitFor(() =>
      expect(toastStore.getSnapshot().at(-1)?.message).toMatch(
        position === 'first'
          ? /Started 0 of 2 chats.*The first chat was not sent/i
          : /Started 1 of 2 chats.*Model B.*did not start.*drafts keep your message/i,
      ),
    );
    expect(starts).toHaveLength(position === 'first' ? 0 : 1);
    expect(Object.values(activeChatsStore.getSnapshot()).at(-1)?.input).toBe(
      message,
    );
  },
);

test('reports the first chat unsent when its preferences request scope is stale', async () => {
  fixture.preferencesScopeStale = true;
  await openDraft();
  await openAddModel();
  fireEvent.click(await screen.findByRole('button', { name: /^Model B/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Start 2 chats' }));
  await waitFor(() =>
    expect(toastStore.getSnapshot().at(-1)?.message).toMatch(
      /Started 0 of 2 chats.*The first chat was not sent/i,
    ),
  );
  expect(starts).toHaveLength(0);
  expect(Object.values(activeChatsStore.getSnapshot())[0]?.input).toBe(message);
});

test('starts two chats in order and keeps the first chat open', async () => {
  await startSeveral(['C']);
  expect(Object.keys(activeChatsStore.getSnapshot())).toHaveLength(1);
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(2));
  expect(
    activeChatsStore.getSnapshot()[starts[1].conversationId!]?.defaultModel,
  ).toBe('model-b');
  await act(async () => answer(1, 'worktree'));
  expect(starts.map((start) => start.message)).toEqual([message, message]);
  expect(starts[0].target.model?.override).toBe('model-a');
  expect(starts[1].target.model?.override).toBe('model-c');
  expect(starts.map((start) => start.setApprovalMode)).toEqual(['ask', 'ask']);
  expect(starts[1].target.agent).toMatchObject({
    executionAgent: 'second-engine',
  });
  expect(starts[0].conversationId).not.toBe(starts[1].conversationId);
  expect(starts[0].clientTurnId).not.toBe(starts[1].clientTurnId);
  expect(Object.keys(activeChatsStore.getSnapshot())).toHaveLength(2);
  await waitFor(() =>
    expect(navigationStore.getSnapshot().activeChat).toBe(
      `accepted-${starts[0].conversationId}`,
    ),
  );
});

test('keeps a later refusal in its own chat', async () => {
  await startSeveral();
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(2));
  await act(async () => answer(1, 'refused'));
  await waitFor(() =>
    expect(
      activeChatsStore.getSnapshot()[starts[1].conversationId!]?.input,
    ).toBe(message),
  );
  expect(toastStore.getSnapshot()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        message: expect.stringMatching(/Started 1 of 2 chats.*Model B/),
      }),
    ]),
  );

  expect(navigationStore.getSnapshot().activeChat).toBe(
    `accepted-${starts[0].conversationId}`,
  );
});

test('stops the remaining starts after a later shared receipt', async () => {
  await startSeveral(['B', 'C']);
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(2));
  await act(async () => answer(1, 'shared'));
  expect(
    await screen.findByText(/Model C.*This Project shares one folder/i),
  ).toBeTruthy();
  expect(starts).toHaveLength(2);
});

test('links to an unconfirmed middle chat after its request settles', async () => {
  await startSeveral(['B', 'C']);
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(2));
  await act(async () => disconnects[1](new TypeError('Failed to fetch')));
  await waitFor(() =>
    expect(toastStore.getSnapshot()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringMatching(
            /Model B[^.]*was not confirmed. Open it to check/i,
          ),
          actions: [expect.objectContaining({ label: 'Open chat' })],
        }),
      ]),
    ),
  );
  const note = await screen.findByText(
    /Model B[^.]*was not confirmed.*Model C[^.]*did not start/,
  );
  expect(note.textContent).not.toContain('Still checking');
  fireEvent.click(await screen.findByRole('button', { name: 'Open chat' }));
  expect(navigationStore.getSnapshot().activeChat).toBe(
    starts[1].conversationId,
  );
  expect(starts).toHaveLength(2);
});

test('stops when delivery confirms the first chat without its worktree receipt', async () => {
  await startSeveral();
  const { conversationId, clientTurnId } = starts[0];
  await act(async () => {
    activeChatsStore.updateChat(conversationId!, {
      deliveryChecks: { [clientTurnId!]: 'started' },
    });
    disconnects[0](new TypeError('Failed to fetch'));
  });
  expect(
    await screen.findByText(/Model B.*could not confirm Model A.s folder/i),
  ).toBeTruthy();
  expect(starts).toHaveLength(1);
});

test.each(['preview', 'authority'] as const)(
  'stops after the in-flight start when the %s changes',
  async (change) => {
    const refresh = await startSeveral();
    if (change === 'preview') fixture.preview = false;
    else fixture.authorityCurrent = false;
    refresh();
    await act(async () => answer(0, 'worktree'));
    if (change === 'preview') {
      expect(
        await screen.findByText(
          /Model B.*preview or Station connection changed/i,
        ),
      ).toBeTruthy();
    } else {
      await waitFor(() =>
        expect(toastStore.getSnapshot().at(-1)?.message).toMatch(
          /Station connection changed/i,
        ),
      );
    }
    expect(starts).toHaveLength(1);
  },
);

test('continues past a definite middle refusal', async () => {
  await startSeveral(['B', 'C']);
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(2));
  await act(async () => answer(1, 'refused'));
  await waitFor(() => expect(starts).toHaveLength(3));
  expect(starts[2].target.model?.override).toBe('model-c');
  await act(async () => answer(2, 'worktree'));
  await waitFor(() =>
    expect(toastStore.getSnapshot().at(-1)?.message).toMatch(
      /Started 2 of 3 chats.*Model B.*did not start/i,
    ),
  );
});

test.each([
  ['worktree', 'started in its own separate copy', 2],
  ['shared', 'started in the shared Project folder', 2],
  ['refused', 'did not start', 1],
] as const)(
  'Stop skips the rest and updates the notice after a late %s reply',
  async (mode, result, count) => {
    await startSeveral(['B', 'C']);
    await act(async () => answer(0, 'worktree'));
    await waitFor(() => expect(starts).toHaveLength(2));
    fireEvent.click(
      (
        await screen.findAllByRole('button', { name: 'Stop the current turn' })
      )[0],
    );
    await waitFor(() => expect(interrupts).toEqual(['execution-0']));
    const pending = await screen.findByText(
      /Still checking Model B.*Model C.*A chat was stopped/i,
    );
    const toastId = toastStore.getSnapshot().at(-1)?.id;
    expect(toastStore.getSnapshot().at(-1)?.message).toMatch(
      /Started 1 of 3 chats.*Still checking Model B/i,
    );
    await act(async () => answer(1, mode));
    expect(starts).toHaveLength(2);
    await screen.findByText(
      new RegExp(
        `Model B.*${result}.*Model C.*did not start.*A chat was stopped`,
      ),
    );
    expect(
      pending.isConnected && pending.textContent?.includes('Still checking'),
    ).toBeFalsy();
    expect(toastStore.getSnapshot().at(-1)).toMatchObject({
      id: toastId,
      type: mode === 'shared' ? 'warning' : 'info',
      message: expect.stringMatching(
        new RegExp(`^Started ${count} of 3 chats.*Model B[^.]*${result}`),
      ),
    });
    const openChat = await screen.findByRole('button', {
      name: 'Open chat',
    });
    fireEvent.click(openChat);
    await waitFor(() =>
      expect(navigationStore.getSnapshot().activeChat).toBe(
        mode === 'refused'
          ? starts[1].conversationId
          : `accepted-${starts[1].conversationId}`,
      ),
    );
  },
);

test('a first-chat timeout waits for its late receipt and skips the other model', async () => {
  await selectSeveral();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Start 2 chats' }));
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(
      screen.getByText(
        /Still checking Model A.*Model B.*did not answer in time/i,
      ),
    ).toBeTruthy();
    await act(async () => answer(0, 'worktree'));
    expect(
      screen.getByText(
        /Model A started in its own separate copy.*Model B.*did not start/i,
      ),
    ).toBeTruthy();
    expect(starts).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

test('a timed-out request is still checking and the next model is skipped', async () => {
  await startSeveral(['B', 'C']);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await act(async () => answer(0, 'worktree'));
    await vi.waitFor(() => expect(starts).toHaveLength(2));
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(
      screen.getByText(
        /Still checking Model B.*Model C.*did not answer in time/i,
      ),
    ).toBeTruthy();
    expect(toastStore.getSnapshot().at(-1)?.message).toMatch(
      /Started 1 of 3 chats.*Still checking Model B.*Model C.*did not start/i,
    );
    await act(async () => answer(1, 'worktree'));
    expect(
      screen.getByText(
        /Model B.*started in its own separate copy.*Model C.*did not start/i,
      ),
    ).toBeTruthy();
    expect(toastStore.getSnapshot().at(-1)?.message).toMatch(
      /Started 2 of 3 chats.*Model B.*started/i,
    );
    expect(starts).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

test('leaves the first send under outbox custody without starting another chat', async () => {
  const station = {
    apiBase: fixture.scope.apiBase,
    authorityNamespace: 'sample-operator',
    host: true,
  };
  noteCurrentStation(station);
  const storage = new Map<string, unknown>();
  _setOutboundQueueStorage({
    getItem: async (key) => storage.get(key),
    setItem: async (key, value) => {
      storage.set(key, value);
    },
    updateItem: async (key, update) => {
      storage.set(key, update(storage.get(key)));
    },
  });
  await startSeveral();
  await act(async () => disconnects[0](new TypeError('Failed to fetch')));
  await waitFor(() =>
    expect(toastStore.getSnapshot().at(-1)?.message).toMatch(
      /Started 0 of 2 chats.*Model B.*did not start.*Model A was not confirmed/i,
    ),
  );
  expect(await outboundDispatch.snapshot()).toEqual([
    expect.objectContaining({ clientTurnId: starts[0].clientTurnId }),
  ]);
  expect(starts).toHaveLength(1);
});

test('stops after a later indeterminate Station response', async () => {
  await startSeveral(['B', 'C']);
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(2));
  await act(async () =>
    replies[1](
      Response.json(
        {
          success: false,
          code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
          outcome: 'indeterminate',
          receiptStatus: 'unavailable',
          receipt: {},
          session: { threadId: 'execution-1' },
        },
        { status: 409 },
      ),
    ),
  );
  expect(
    await screen.findByText(
      /Model B[^.]*was not confirmed. Open it to check.*Model C.*did not start/i,
    ),
  ).toBeTruthy();
  expect(starts).toHaveLength(2);
});

test('closing the dock retires the sequence with a request still out', async () => {
  await startSeveral(['B', 'C']);
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(2));
  cleanup();
  await waitFor(() =>
    expect(toastStore.getSnapshot().at(-1)?.message).toMatch(
      /Still checking Model B.*Model C.*The chat pane closed/i,
    ),
  );
  await act(async () => answer(1, 'worktree'));
  expect(starts).toHaveLength(2);
});

test('a double submit still starts each selected model once', async () => {
  await selectSeveral();
  const form = screen.getByRole('form', { name: 'Start work' });
  act(() => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  await waitFor(() => expect(starts).toHaveLength(1));
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(2));
  await act(async () => answer(1, 'worktree'));
  await waitFor(() =>
    expect(toastStore.getSnapshot().at(-1)?.message).toBe(
      'Started 2 of 2 chats.',
    ),
  );
  expect(starts).toHaveLength(2);
});

test('caps starts at four choices and lets an extra model be removed', async () => {
  await selectSeveral(['B', 'C', 'D']);
  fireEvent.click(screen.getByTestId('run-setup-trigger'));
  const add = screen.getByRole('button', { name: 'Add model' });
  expect((add as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText('Up to 4 models.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Start 4 chats' })).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', { name: /^Remove model Model C/ }),
  );
  expect(
    screen.queryByRole('button', { name: /^Remove model Model C/ }),
  ).toBeNull();
  expect(screen.getByRole('button', { name: 'Start 3 chats' })).toBeTruthy();
  await openAddModel();
  fireEvent.click(await screen.findByRole('button', { name: /^Model E/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Start 4 chats' }));
  for (let index = 0; index < 4; index += 1) {
    await waitFor(() => expect(starts).toHaveLength(index + 1));
    await act(async () => answer(index, 'worktree'));
  }
  await waitFor(() =>
    expect(toastStore.getSnapshot().at(-1)?.message).toBe(
      'Started 4 of 4 chats.',
    ),
  );
  expect(starts.map((turn) => turn.target.model?.override)).toEqual([
    'model-a',
    'model-b',
    'model-d',
    'model-e',
  ]);
});

test('keeps the selected models visible and Start disabled without a message', async () => {
  await selectSeveral();
  fireEvent.change(
    screen.getByRole('textbox', { name: 'What would you like done?' }),
    {
      target: { value: '' },
    },
  );
  expect(
    screen.getByRole('button', { name: /^Remove model Model B/ }),
  ).toBeTruthy();
  expect(
    (screen.getByRole('button', { name: 'Start 2 chats' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(
    screen.getByText('Write a message to start these chats.'),
  ).toBeTruthy();
});

test('refuses a stale added model before sending', async () => {
  const refresh = await selectSeveral();
  agentConnections[1].status = 'error';
  try {
    refresh();
    fireEvent.click(screen.getByRole('button', { name: 'Start 2 chats' }));
    expect(
      await screen.findByText(/Model B.*is unavailable. Remove it to start/i),
    ).toBeTruthy();
    expect(starts).toHaveLength(0);
  } finally {
    agentConnections[1].status = 'ready';
  }
});

test.each([
  'shared project',
  'no project',
  'files attached',
  'slash command',
] as const)('does not offer add model with %s', async (condition) => {
  if (condition === 'shared project') {
    fixture.project.defaultWorkspaceIsolation = 'shared';
    fixture.worktreeBase = undefined;
  }
  await openDraft({
    context: condition === 'no project' ? GLOBAL_CONTEXT : 'sample',
    initialFiles:
      condition === 'files attached'
        ? [new File(['example text'], 'example.txt')]
        : undefined,
  });
  if (condition === 'slash command') {
    fireEvent.change(
      screen.getByRole('textbox', { name: 'What would you like done?' }),
      {
        target: { value: '/help' },
      },
    );
  }
  expect(screen.queryByRole('button', { name: 'Add model' })).toBeNull();
});

test.each([
  ['no-commits', 'worktree', false],
  [undefined, 'worktree', false],
  ['unchecked', 'shared', true],
] as const)(
  'uses Station’s worktree base %s with Project metadata %s for Add model',
  async (worktreeBase, projectIsolation, offered) => {
    fixture.worktreeBase = worktreeBase;
    fixture.project.defaultWorkspaceIsolation = projectIsolation;
    await openDraft();
    expect(Boolean(screen.queryByRole('button', { name: 'Add model' }))).toBe(
      offered,
    );
  },
);

test('the compact draft shows a full model name and opens Add model from Run settings', async () => {
  const model = agents[0].modelOptions[0];
  const name = model.name;
  model.name = 'Model A · Preview';
  onTestFinished(() => {
    model.name = name;
  });
  await openDraft({ runSetup: false });
  const draft = screen.getByRole('form', { name: 'Start work' });
  const trigger = within(draft).getByTestId('run-setup-trigger');
  // This Agent is one a person made, so its name comes first.
  expect(within(trigger).getByText(/Model A · Preview$/)).toBeTruthy();
  fireEvent.click(trigger);
  expect(screen.getByRole('dialog', { name: 'Run settings' })).toBeTruthy();
  await openAddModel();
  expect(await screen.findByRole('button', { name: /^Model B/ })).toBeTruthy();
});

test.each([false, true])(
  'sends the chosen workspace from New chat only with the workspace preview %s',
  async (enabled) => {
    fixture.workspacePreview = enabled;
    if (enabled)
      fixture.workspaceChoice = {
        defaultMode: 'worktree',
        locked: false,
        worktreeBase: 'commit',
      };
    await openDraft({ runSetup: false });
    const form = screen.getByRole('form', { name: 'Start work' });
    if (enabled) {
      fireEvent.click(
        within(form).getByRole('button', { name: 'Workspace, Separate copy' }),
      );
      fireEvent.click(
        await screen.findByRole('menuitemradio', {
          name: 'The folder',
          checked: false,
        }),
      );
      expect(
        within(form).getByRole('button', { name: 'Workspace, The folder' }),
      ).toBeTruthy();
    } else {
      expect(
        within(form).queryByRole('button', { name: /^Workspace,/ }),
      ).toBeNull();
    }
    fireEvent.click(within(form).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(starts).toHaveLength(1));
    expect(starts[0]).toMatchObject(
      enabled
        ? { startWorkspaceMode: 'shared' }
        : { target: { workspace: { projectSlug: 'sample' } } },
    );
    if (!enabled) expect(starts[0]).not.toHaveProperty('startWorkspaceMode');
    await act(async () => answer(0, enabled ? 'shared' : 'worktree'));
  },
);

test('starts a new worktree from a shared-default Project and offers Add model after choosing it', async () => {
  fixture.workspacePreview = true;
  fixture.worktreeBase = undefined;
  fixture.workspaceChoice = {
    defaultMode: 'shared',
    locked: false,
    worktreeBase: 'commit',
  };
  await openDraft({ runSetup: false });
  fireEvent.click(
    screen.getByRole('button', { name: 'Workspace, The folder' }),
  );
  fireEvent.click(
    await screen.findByRole('menuitemradio', {
      name: 'Separate copy',
      checked: false,
    }),
  );
  expect(
    screen.getByRole('button', { name: 'Workspace, Separate copy' }),
  ).toBeTruthy();
  // The choice says it; nothing beside it repeats it or names the folder.
  expect(
    document.querySelector(
      '.start-composer__folder:not(.start-composer__model)',
    ),
  ).toBeNull();
  await openAddModel();
  expect(await screen.findByRole('button', { name: /^Model B/ })).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  await waitFor(() => expect(starts).toHaveLength(1));
  expect(starts[0]).toHaveProperty('startWorkspaceMode', 'worktree');
  await act(async () => answer(0, 'worktree'));
});

test.each([
  ['not-git', false, 'needs a Git repository'],
  ['no-commits', false, 'needs a first commit'],
  ['jj', false, 'not with jj yet'],
  ['commit', true, ''],
] as const)(
  'keeps the shared checkout when the worktree choice is %s (managed %s)',
  async (worktreeBase, locked, reason) => {
    fixture.workspacePreview = true;
    fixture.worktreeBase = undefined;
    fixture.workspaceChoice = { defaultMode: 'shared', locked, worktreeBase };
    await openDraft({ runSetup: false });
    const chip = screen.getByRole('button', { name: 'Workspace, The folder' });
    expect(chip).toHaveProperty('disabled', locked);
    fireEvent.click(chip);
    if (locked) {
      expect(
        screen.queryByRole('menuitemradio', { name: 'Separate copy' }),
      ).toBeNull();
    } else {
      const copy = await screen.findByRole('menuitemradio', {
        name: 'Separate copy',
        checked: false,
      });
      expect(copy.getAttribute('aria-disabled')).toBe('true');
      expect(copy.getAttribute('aria-describedby')).toBe(
        within(copy).getByText(reason).id,
      );
      fireEvent.click(copy);
      expect(
        screen.getByRole('menuitemradio', {
          name: 'The folder',
          checked: true,
        }),
      ).toBeTruthy();
      fireEvent.click(
        screen.getByRole('menuitemradio', { name: 'The folder' }),
      );
    }
    // Nothing is wrong while the folder is the choice: only the menu says it.
    expect(chip.getAttribute('aria-describedby')).toBe(
      locked
        ? screen.getByText('Workspace is managed by your organization.').id
        : null,
    );
    expect(document.querySelector('.start-composer__reason') !== null).toBe(
      locked,
    );
    openRunSettings();
    expect(screen.queryByRole('button', { name: 'Add model' })).toBeNull();
  },
);

test('allows a single start and hides Add model when the worktree base is unchecked', async () => {
  fixture.workspacePreview = true;
  fixture.worktreeBase = 'unchecked';
  fixture.workspaceChoice = {
    defaultMode: 'worktree',
    locked: false,
    worktreeBase: 'unchecked',
  };
  await openDraft({ runSetup: false });
  const start = screen.getByRole('button', { name: 'Start' });
  expect(start).toHaveProperty('disabled', false);
  openRunSettings();
  expect(screen.queryByRole('button', { name: 'Add model' })).toBeNull();
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.click(start);
  await waitFor(() => expect(starts).toHaveLength(1));
  await act(async () => answer(0, 'worktree'));
});

test('blocks Start for a worktree-default Project in a non-Git folder', async () => {
  fixture.workspacePreview = true;
  fixture.worktreeBase = 'unchecked';
  fixture.workspaceChoice = {
    defaultMode: 'worktree',
    locked: false,
    worktreeBase: 'not-git',
  };
  await openDraft({ runSetup: false });
  const start = screen.getByRole('button', { name: 'Start' });
  expect(start).toHaveProperty('disabled', true);
  const reason = document.getElementById(
    start.getAttribute('aria-describedby') ?? '',
  );
  expect(reason?.textContent).toBe('A separate copy needs a Git repository.');
  // Once, not again under the box.
  expect(
    screen.getAllByText('A separate copy needs a Git repository.'),
  ).toHaveLength(1);
  expect(fixture.dispatchStart).toBeDefined();
  await act(async () => fixture.dispatchStart!());
  expect(starts).toHaveLength(0);
  expect(draftField().value).toBe(message);
});

test('describes why the workspace choice is disabled during a pending start', async () => {
  fixture.sendAnother = true;
  fixture.workspacePreview = true;
  fixture.workspaceChoice = {
    defaultMode: 'worktree',
    locked: false,
    worktreeBase: 'commit',
  };
  await openDraft({ runSetup: false });
  fireEvent.click(
    screen.getByRole('button', { name: 'Send and start another' }),
  );
  await waitFor(() => expect(starts).toHaveLength(1));
  const chip = screen.getByRole('button', { name: 'Workspace, Separate copy' });
  expect(chip).toHaveProperty('disabled', true);
  fireEvent.click(chip);
  expect(
    screen.queryByRole('menuitemradio', { name: 'The folder' }),
  ).toBeNull();
  const reason = screen.getByText(
    'Starting this chat. Wait before editing the draft.',
  );
  expect(chip.getAttribute('aria-describedby')).toBe(reason.id);
  expect(draftField().getAttribute('aria-describedby')).toBe(reason.id);
  await act(async () => answer(0, 'worktree'));
});

test('keeps a several-model draft unsent when its branch has no commit at Start', async () => {
  const refresh = await selectSeveral();
  expect(screen.getByRole('button', { name: 'Start 2 chats' })).toBeTruthy();
  fixture.worktreeBase = 'no-commits';
  refresh();

  const reason = await screen.findByText(/Make a first commit/);
  const start = screen.getByRole<HTMLButtonElement>('button', {
    name: /^Start/,
  });
  expect(start.disabled).toBe(true);
  expect(start.getAttribute('aria-describedby')).toBe(reason.id);
  const composer = screen.getByRole('form', { name: 'Start work' });
  expect(fixture.dispatchStart).toBeDefined();
  await act(async () => fixture.dispatchStart!());

  expect(starts).toHaveLength(0);
  expect(Object.keys(activeChatsStore.getSnapshot())).toHaveLength(0);
  expect(within(composer).getByDisplayValue(message)).toBeTruthy();
});

test('disables added engines that cannot honour the chosen permissions', async () => {
  fixture.approvalSupported = false;
  await openDraft();
  await choosePermissions();
  await openAddModel();
  const model = await screen.findByRole('button', { name: /^Model B/ });
  expect(model.getAttribute('disabled')).not.toBeNull();
  expect(model.textContent).toContain('Cannot use these permissions');
  fireEvent.click(model);
  expect(screen.queryByRole('button', { name: 'Start 2 chats' })).toBeNull();
  expect(starts).toHaveLength(0);
});

test('offers an unsupported engine with its own default when no permissions are picked', async () => {
  fixture.approvalSupported = false;
  await openDraft();
  await openAddModel();
  fireEvent.click(await screen.findByRole('button', { name: /^Model B/ }));
  expect(screen.getByText(/Each chat bills separately/)).toBeTruthy();
  expect(screen.getByText(/Model B.*Engine default/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Start 2 chats' }));
  await waitFor(() => expect(starts).toHaveLength(1));
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(2));
  expect(starts[1].setApprovalMode).toBeUndefined();
  await act(async () => answer(1, 'worktree'));
});

test('an added model blocks Start if it cannot honour a later permission pick', async () => {
  fixture.approvalSupported = false;
  await openDraft();
  await openAddModel();
  fireEvent.click(await screen.findByRole('button', { name: /^Model B/ }));
  if (!screen.queryByRole('button', { name: /^Permissions:/ }))
    openRunSettings();
  await choosePermissions();
  expect(
    screen.getByText('Remove models that cannot use these permissions.'),
  ).toBeTruthy();
  const start = screen.getByRole('button', { name: 'Start 2 chats' });
  expect(start.getAttribute('disabled')).not.toBeNull();
  expect(fixture.dispatchStart).toBeDefined();
  await act(async () => fixture.dispatchStart!());
  expect(starts).toHaveLength(0);
});

test('prepares the same first request for a single start and a several-model start', async () => {
  await openDraft();
  const edit = () =>
    fireEvent.change(
      screen.getByRole('textbox', { name: 'What would you like done?' }),
      { target: { value: `  [SYSTEM_EVENT] ${message}  ` } },
    );
  edit();
  fireEvent.click(screen.getByRole('button', { name: /^Start$/ }));
  await waitFor(() => expect(starts).toHaveLength(1));
  await act(async () => answer(0, 'worktree'));
  await showDraft();
  edit();
  // The ordinary start used default permissions. Keep the same choice.
  if (!screen.queryByRole('button', { name: 'Add model' })) openRunSettings();
  fireEvent.click(screen.getByRole('button', { name: 'Add model' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Model B/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Start 2 chats' }));
  await waitFor(() => expect(starts).toHaveLength(2));
  const body = ({
    conversationId,
    clientTurnId,
    ...request
  }: ForegroundMessageInput) => request;
  expect(starts[0].message).toBe(message);
  expect(body(starts[1])).toEqual(body(starts[0]));
  await act(async () => answer(1, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(3));
  expect(starts[2].message).toBe(message);
  await act(async () => answer(2, 'worktree'));
});

test.each(['directory', 'missing'] as const)(
  'stops after a later accepted receipt with a %s workspace',
  async (mode) => {
    await startSeveral(['B', 'C']);
    await act(async () => answer(0, 'worktree'));
    await waitFor(() => expect(starts).toHaveLength(2));
    await act(async () => answer(1, mode));
    expect(
      await screen.findByText(
        /Model C.*did not start.*could not confirm Model B[^.]*’s folder/i,
      ),
    ).toBeTruthy();
    expect(toastStore.getSnapshot().at(-1)?.message).toMatch(
      /Started 2 of 3 chats/i,
    );
    expect(starts).toHaveLength(2);
  },
);

test.each(['shared', 'refused'] as const)(
  'stops after the first chat when its result is %s',
  async (mode) => {
    await startSeveral();
    await act(async () => answer(0, mode));
    expect(await screen.findByText(/Model B.*did not start/i)).toBeTruthy();
    expect(starts).toHaveLength(1);
    expect(Object.keys(activeChatsStore.getSnapshot())).toHaveLength(1);
  },
);

test.each([
  'remote engine',
  'target Station',
  'sign-in-held start',
  'task shaping',
] as const)('does not offer added models for a %s', async (condition) => {
  fixture.paired = condition === 'target Station';
  const binding =
    condition === 'sign-in-held start'
      ? {
          stationKey: stationIdentityKey(fixture.scope),
          station: 'current',
          connectionId: 'muse',
          agentSlug: 'sample-agent',
          account: 'default' as const,
        }
      : undefined;
  await openDraft({
    intent: {
      taskShaping: condition === 'task shaping',
      ...(binding ? { binding } : {}),
      selection: {
        context: 'sample',
        agentSlug: 'sample-agent',
        model: {
          modelId: 'model-a',
          providerOptions: {},
          ...(condition === 'remote engine' || condition === 'target Station'
            ? { environmentId: 'paired-sample' }
            : {}),
        },
      },
    },
  });
  if (condition === 'target Station') {
    expect(
      screen.getByLabelText('Checking which project the chat starts in'),
    ).toBeTruthy();
  }
  expect(screen.queryByRole('button', { name: 'Add model' })).toBeNull();
});

test('choosing a visual skill removes the Add model offer', async () => {
  fixture.visualSkills = true;
  await openDraft();
  expect(screen.getByRole('button', { name: 'Add model' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'More start options' }));
  fireEvent.click(
    await screen.findByRole('menuitemcheckbox', { name: 'Use a visual skill' }),
  );
  const skillChoice = await screen.findByRole('button', {
    name: new RegExp(skill.title),
  });
  fireEvent.click(skillChoice);
  expect(skillChoice.getAttribute('aria-pressed')).toBe('true');
  if (!screen.queryByRole('button', { name: /^Permissions:/ }))
    openRunSettings();
  expect(screen.queryByRole('button', { name: 'Add model' })).toBeNull();
});

test('sends the expanded mention and restores the written draft after a middle refusal', async () => {
  await selectSeveral(['B', 'C']);
  const authority = durableMentionAuthority({
    apiBase: fixture.credential.origin,
    connectionId: fixture.credential.connectionId,
    authorityGeneration: fixture.credential.authorityGeneration,
    credentialState: fixture.credential.credentialState,
  });
  const token = mentionToken({
    label: 'sample.txt',
    path: 'sample.txt',
    type: 'file',
    authority,
    workspace: fixture.project.workingDirectory,
  });
  fireEvent.change(
    screen.getByRole('textbox', { name: 'What would you like done?' }),
    {
      target: { value: `Read ${token}  ` },
    },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Start 3 chats' }));
  await waitFor(() => expect(starts).toHaveLength(1));
  await act(async () => answer(0, 'worktree'));
  await waitFor(() => expect(starts).toHaveLength(2));
  expect(starts.map(({ message: text }) => text)).toEqual([
    'Read @"/work/sample/sample.txt"',
    'Read @"/work/sample/sample.txt"',
  ]);
  await act(async () => answer(1, 'refused'));
  await waitFor(() => expect(starts).toHaveLength(3));
  expect(activeChatsStore.getSnapshot()[starts[1].conversationId!]?.input).toBe(
    `Read ${token}  `,
  );
  await act(async () => answer(2, 'worktree'));
});

test('an over-long first draft is kept and nothing is sent', async () => {
  await selectSeveral();
  fireEvent.change(
    screen.getByRole('textbox', { name: 'What would you like done?' }),
    {
      target: { value: 'w'.repeat(CHAT_INPUT_MAX_CHARS + 1) },
    },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Start 2 chats' }));
  await waitFor(() =>
    expect(toastStore.getSnapshot().at(-1)?.message).toMatch(
      /Started 0 of 2 chats.*The first chat was not sent/i,
    ),
  );
  expect(starts).toHaveLength(0);
  expect(Object.values(activeChatsStore.getSnapshot())[0]?.input).toHaveLength(
    CHAT_INPUT_MAX_CHARS + 1,
  );
});

test.each([true, false])(
  'keeps Autopilot in the reply composer with the several-model preview %s',
  async (preview) => {
    fixture.preview = preview;
    fixture.autopilot = true;
    setClientCredentialResolver(() => ({
      origin: fixture.scope.apiBase,
      requestAuthority: fixture.scope,
    }));
    onTestFinished(() => setClientCredentialResolver(undefined));
    await openDraft();
    expect(screen.queryByRole('button', { name: 'Autopilot off' })).toBeNull();
    if (preview) {
      await chooseModels(['B']);
      expect(
        screen.getByRole('button', { name: /^Remove model Model B/ }),
      ).toBeTruthy();
      if (!screen.queryByRole('button', { name: 'Add model' }))
        openRunSettings();
      expect(screen.getByRole('button', { name: 'Add model' })).toBeTruthy();
    } else {
      expect(screen.queryByRole('button', { name: 'Add model' })).toBeNull();
    }

    fireEvent.click(
      screen.getByRole('button', { name: preview ? 'Start 2 chats' : 'Start' }),
    );
    await waitFor(() => expect(starts).toHaveLength(1));
    await act(async () => answer(0, 'worktree'));
    if (preview) {
      await waitFor(() => expect(starts).toHaveLength(2));
      await act(async () => answer(1, 'worktree'));
    }

    const chip = await screen.findByRole('button', { name: 'Autopilot off' });
    expect(screen.queryByRole('button', { name: 'Add model' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: /^Remove model Model B/ }),
    ).toBeNull();
    fireEvent.click(chip);
    expect(screen.getByRole('dialog', { name: 'Autopilot' })).toBeTruthy();
  },
);

test('preview off sends the ordinary first message and its retry', async () => {
  fixture.preview = false;
  await openDraft();
  expect(screen.queryByRole('button', { name: 'Add model' })).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Send and start another' }),
  ).toBeNull();
  openRunSettings();
  const field = draftField();
  const mac = navigator.platform.toUpperCase().includes('MAC');
  const unsent = 'The preview-off shortcut must not send this.';
  fireEvent.change(field, { target: { value: unsent } });
  field.focus();
  await act(async () => {
    expect(
      fireEvent.keyDown(field, {
        key: 'Enter',
        ctrlKey: !mac,
        metaKey: mac,
        shiftKey: true,
      }),
    ).toBe(true);
  });
  fireEvent.change(field, { target: { value: message } });
  fireEvent.click(screen.getByRole('button', { name: /^Start$/ }));
  await waitFor(() => expect(starts).toHaveLength(1));
  expect(starts[0]).toEqual({
    conversationId: expect.any(String),
    clientTurnId: expect.any(String),
    attachments: [],
    message,
    target: {
      agent: 'sample-agent',
      model: { override: 'model-a', options: {} },
      workspace: { kind: 'project', projectSlug: 'sample' },
    },
  });
  await act(async () => answer(0, 'refused'));
  fireEvent.click(await screen.findByRole('button', { name: /^Send$/ }));
  await waitFor(() => expect(starts).toHaveLength(2));
  expect(starts[1]).toEqual({ ...starts[0], clientTurnId: expect.any(String) });
  expect(starts[1].clientTurnId).not.toBe(starts[0].clientTurnId);
  await act(async () => answer(1, 'worktree'));
});

test.each([false, true])(
  'preview off waits for sign-in and refuses a held start if its file is unreadable (%s)',
  async (fileFails) => {
    fixture.preview = false;
    const verdict = vi.fn();
    const file = new File(['broken attachment'], 'notes.txt', {
      type: 'text/plain',
    });
    vi.spyOn(file, 'slice').mockImplementation(() => {
      throw new Error('Test file read failed');
    });
    await openDraft({
      initialFiles: fileFails ? [file] : undefined,
      intent: {
        startWithDefault: true,
        onBoundStart: verdict,
        binding: {
          stationKey: stationIdentityKey(fixture.scope),
          station: 'current',
          connectionId: 'muse',
          agentSlug: 'sample-agent',
          account: 'default',
          namespace: 'sample-account',
        },
      },
    });
    await waitFor(() => {
      expect(verdict).not.toHaveBeenCalled();
      expect(finishAccountRead).toBeDefined();
    });
    expect(starts).toHaveLength(0);
    await act(async () =>
      finishAccountRead?.({
        engine: 'muse',
        activeProfileRef: null,
        accounts: [
          {
            ref: null,
            label: 'Sample account',
            authState: 'authenticated',
            login: 'unavailable',
            namespace: 'sample-account',
          },
        ],
      }),
    );
    if (fileFails) {
      await waitFor(() =>
        expect(verdict).toHaveBeenCalledExactlyOnceWith('refused'),
      );
      expect(starts).toHaveLength(0);
      expect(toastStore.getSnapshot().at(-1)?.message).toBe(
        'The files could not be attached.',
      );
      return;
    }
    await waitFor(() => expect(starts).toHaveLength(1));
    expect(starts[0]).toEqual({
      conversationId: expect.any(String),
      clientTurnId: expect.any(String),
      attachments: [],
      message,
      target: {
        agent: 'sample-agent',
        model: { override: 'model-a', options: {} },
        workspace: { kind: 'project', projectSlug: 'sample' },
        expectedCredential: { profileRef: null, namespace: 'sample-account' },
      },
    });
    expect(verdict).not.toHaveBeenCalled();
    await act(async () => answer(0, 'worktree'));
    expect(verdict).toHaveBeenCalledExactlyOnceWith('verified');
  },
);

/**
 * The dock's own start box (#5592: an open dock with no chat) and the pages
 * beside it. The dock is open either because the address says so (`dock=open`)
 * or only because this device remembers it (the stored region arrangement),
 * which the address then never mentions.
 */
const OPEN_BY = ['the address', 'this device alone'] as const;

async function openDockWithoutChat(openBy: (typeof OPEN_BY)[number]) {
  onTestFinished(async () => {
    cleanup();
    await flushHistoryTraversals();
    regionModel = undefined;
    deviceSettingsStore.reset('regionArrangement');
    deviceSettingsStore.reset('chatDockProjectSlug');
  });
  if (openBy === 'this device alone') {
    navigationStore.navigate('/', { dock: null, maximize: null, chat: null });
    deviceSettingsStore.set(
      'regionArrangement',
      toRegionArrangementRecord(
        updateRegion(
          structuredClone(DEFAULT_DEVICE_REGION_ARRANGEMENT),
          'bottom',
          { visible: true },
        ),
      ),
    );
  }
  mountDock({ withRegions: true });
  await flushHistoryTraversals();
  expect(dockIsOpen()).toBe(true);
  expect(navigationStore.getSnapshot().isDockOpen).toBe(
    openBy === 'the address',
  );
}

function dockIsOpen() {
  return regionModel!.regions.bottom.visible;
}

async function goTo(pathname: string) {
  act(() => navigationStore.navigate(pathname));
  await flushHistoryTraversals();
}

async function writeInStartBox() {
  await screen.findByRole('form', { name: 'Start work' });
  fireEvent.change(draftField(), {
    target: { value: 'Round the tide times' },
  });
  fireEvent.paste(draftField(), {
    clipboardData: {
      files: [new File(['image'], 'tide-table.png', { type: 'image/png' })],
      items: [],
    },
  });
  await screen.findByText('tide-table.png');
  return draftField();
}

function expectStartBoxKept(field: HTMLTextAreaElement) {
  // The same field, not a new box that was given the kept text.
  expect(draftField()).toBe(field);
  expect(field.value).toBe('Round the tide times');
  expect(screen.getByText('tide-table.png')).toBeTruthy();
  expect(dockIsOpen()).toBe(true);
}

test.each(OPEN_BY)(
  'going from page to page keeps the dock open by %s, with its own start box, text and file',
  async (openBy) => {
    await openDockWithoutChat(openBy);
    const field = await writeInStartBox();

    await goTo('/projects/sample/files');
    expectStartBoxKept(field);
    await goTo('/projects/sample');
    expectStartBoxKept(field);
    await goTo('/');
    expectStartBoxKept(field);
    expect(starts).toHaveLength(0);
  },
);

test.each(OPEN_BY)(
  'Back to the page before keeps the start box of a dock open by %s',
  async (openBy) => {
    await openDockWithoutChat(openBy);
    const field = await writeInStartBox();
    await goTo('/projects/sample');

    act(() => window.history.back());
    await flushHistoryTraversals();

    expect(navigationStore.getSnapshot().pathname).toBe('/');
    expectStartBoxKept(field);
  },
);

test.each(
  OPEN_BY.flatMap((openBy) => [
    [openBy, 'on the page it opened on', []] as const,
    [openBy, 'after a page change', ['/projects/sample']] as const,
  ]),
)(
  'Escape folds a dock open by %s, %s, and it stays folded',
  async (openBy, _when, pages) => {
    await openDockWithoutChat(openBy);
    await screen.findByRole('form', { name: 'Start work' });
    for (const page of pages) await goTo(page);

    fireEvent.keyDown(draftField(), { key: 'Escape' });
    await flushHistoryTraversals();

    expect(dockIsOpen()).toBe(false);
    expect(navigationStore.getSnapshot().isDockOpen).toBe(false);
    expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();

    // Opened again, it has a start box again, not an empty area.
    act(() => regionModel!.setRegion('bottom', { visible: true }));
    expect(
      await screen.findByRole('form', { name: 'Start work' }),
    ).toBeTruthy();
  },
);

test('a New chat someone opened is still dismissed by a page change', async () => {
  await openDockWithoutChat('the address');
  const onClosed = vi.fn();
  await showDraft('sample', undefined, { onClosed }, false);

  await goTo('/projects/sample');

  expect(onClosed).toHaveBeenCalledExactlyOnceWith('dismissed', message);
});

test('a phone shows Chats, not a start box, and a page change folds its dock', async () => {
  fixture.mobile = true;
  await openDockWithoutChat('the address');
  expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();

  await goTo('/projects/sample');

  expect(dockIsOpen()).toBe(false);
  expect(navigationStore.getSnapshot().isDockOpen).toBe(false);
  expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
});

test('a New chat opened on a phone is dismissed by a page change, and the dock is as it was before', async () => {
  fixture.mobile = true;
  await openDockWithoutChat('the address');
  const onClosed = vi.fn();
  await showDraft('sample', undefined, { onClosed }, false);

  await goTo('/projects/sample');

  expect(onClosed).toHaveBeenCalledExactlyOnceWith('dismissed', message);
  // It was open, with Chats, before New chat took it to full height.
  expect(dockIsOpen()).toBe(true);
  expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
});
