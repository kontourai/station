/** @vitest-environment jsdom */

import type { SavedConnection } from '@kontourai/station-connect';
import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import {
  DEFAULT_NOTIFICATION_SOUND_PREFERENCES,
  DEVICE_SETTINGS_REGISTRY,
} from '@kontourai/station-contracts/device-settings';
import { DEVICE_SETUP_SETTINGS_PATH } from '@kontourai/station-contracts/device-toolchain';
import type { PairedDevice } from '@kontourai/station-contracts/environment-security';
import type {
  TelemetryChoiceCapabilities,
  TelemetryTierChoices,
} from '@kontourai/station-contracts/product-telemetry';
import type { StorageReport } from '@kontourai/station-contracts/system-status';
import type { TelemetryDeliveryStatus } from '@kontourai/station-contracts/telemetry-delivery';
import type { ModelConnectionConfig } from '@kontourai/station-contracts/tool';
import {
  authenticatedFetch,
  type CoreUpdateStatus,
} from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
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
import { type ComponentProps, Profiler, Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../app-shell/chat-workspace-preview';
import { installStationConnectionAuthorityCapture } from '../connections/station-connection-authority';
import { AccountPreferencesContext } from '../contexts/AccountPreferencesContext';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { consumePendingConnectionsModal } from '../lib/connectionModalEvents';
import * as tauri from '../platform/native/tauriInvoke';
import type { CoreUpdateCheck } from '../views/settings/CoreUpdateCheck';
import {
  matchingSettingsRows,
  OPERATOR_ONLY_SECTION_IDS,
  SETTINGS_CATALOG,
  SETTINGS_SECTIONS,
} from '../views/settings/settings-catalog';
import {
  SETTINGS_PAGES,
  settingsSectionsForView,
} from '../views/settings/settings-pages';
import { RESETTABLE_STATION_SETTING_KEYS } from '../views/settings/station-reset';
import { visibleCatalogIds } from './helpers/settings-catalog-visibility';

const deliveryObservation = {
  scope: 'current-process',
  observedAt: '2026-12-10T12:00:00.000Z',
  phase: 'unconfigured',
  endpointConfigured: false,
  probe: { phase: 'never', checkedAt: null, scope: null, failure: null },
} as const;
const exporter = {
  lastResult: 'never',
  attempts: 0,
  accepted: 0,
  failed: 0,
  lastAttemptAt: null,
  lastAcceptedAt: null,
  lastFailureAt: null,
} as const;
const catalogTelemetryDelivery: TelemetryDeliveryStatus = {
  protocol: 'station-telemetry-delivery/v1',
  product: {
    ...deliveryObservation,
    keyConfigured: false,
    enabled: false,
    disclosureAcknowledged: false,
    sending: false,
    queued: 0,
    counts: {
      buffered: 0,
      acknowledged: 0,
      overflowDropped: 0,
      withdrawn: 0,
      shutdownDropped: 0,
      rejected: 0,
      attempts: 0,
      failedAttempts: 0,
    },
    lastAttemptAt: null,
    lastAcknowledged: null,
    lastFailure: null,
  },
  otel: {
    ...deliveryObservation,
    identity: 'unconfigured',
    downstreamDelivery: 'unverified',
    metrics: exporter,
    traces: exporter,
  },
};

vi.mock(
  '@kontourai/station-sdk/external-session-history-settings-query',
  () => ({
    useExternalSessionHistorySettingsQuery: () => ({
      isLoading: false,
      error: null,
      data: {
        enabled: false,
        providers: {
          claude: false,
          codex: false,
          opencode: false,
          grok: false,
          acp: false,
        },
        acpListing: false,
      },
      refetch: vi.fn(),
    }),
    useUpdateExternalSessionHistorySettings: () => ({
      mutate: vi.fn(),
      isPending: false,
      error: null,
    }),
  }),
);
/**
 * Settings opens to the Overview, and each real page mounts only its own
 * sections. Row tests here edit rows from several pages in one draft, so they
 * open a test-only page that mounts every section through the same page body.
 * The catalog guards below walk the real pages instead.
 */
const EVERY_SECTION_VIEW = 'every-section';
vi.mock('../views/settings/settings-pages', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../views/settings/settings-pages')>();
  const sections = original.SETTINGS_PAGES.flatMap((page) => page.sections);
  return {
    ...original,
    SETTINGS_PAGES: [
      ...original.SETTINGS_PAGES,
      { id: 'every-section', title: 'Every section', sections },
    ],
    settingsSectionsForView: (view: string) =>
      view === 'every-section'
        ? sections
        : original.settingsSectionsForView(view),
  };
});
// The memory review panel has its own tests; this catalog test does not render it.
vi.mock('../views/settings/MemoryReview', () => ({ MemoryReview: () => null }));
vi.mock('../views/settings/DeviceHostsPanel', () => ({
  DeviceHostsPanel: () => null,
}));
let approvalGuardianEditorLoad: Promise<void> | undefined;
vi.mock('../views/settings/ApprovalGuardianEditor', async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import('../views/settings/ApprovalGuardianEditor')
    >();
  return {
    ...original,
    ApprovalGuardianEditor(
      props: ComponentProps<typeof original.ApprovalGuardianEditor>,
    ) {
      if (approvalGuardianEditorLoad) throw approvalGuardianEditorLoad;
      return <original.ApprovalGuardianEditor {...props} />;
    },
  };
});
const stationHealth = vi.hoisted(() => ({
  current: { status: 'connected' } as { status: string; reason?: string },
}));
vi.mock('@kontourai/station-connect', async () => ({
  // The real wording table, so a test reads the sentence a person reads.
  connectionFailureCopy: (
    await vi.importActual<typeof import('@kontourai/station-connect')>(
      '@kontourai/station-connect',
    )
  ).connectionFailureCopy,
  QRDisplay: () => <div />,
  useConnections: () => ({
    activeConnection: {
      id: 'local-station',
      name: 'Local',
      endpoints: [],
      url: activeOverviewUrl,
      ownerId: null,
      accessMethods: [],
      selectedAccessMethodId: null,
    },
    connections: savedOverviewStations,
    setActiveConnection: switchOverviewStation,
    apiBase: 'http://station.test',
    captureCredentialEvidence: () => null,
    isCredentialEvidenceCurrent: () => false,
  }),
  useHostUrl: () => ({ hostUrl: 'http://station.test', isDetecting: false }),
  // The settings view tree now reaches ConnectedServerUpdates → its context
  // hook's health composition; the catalog under test is the enumeration, so
  // a stable connected status is the neutral answer here.
  useConnectionStatus: () => stationHealth.current,
  // #3557: the People section summarizes each tied device's access.
  describeDeviceGrant: () => 'full device access',
  requestedScopeTokens: (scope: string) => scope.split(' ').filter(Boolean),
}));
let storagePreviewEnabled = false;
let legacyBudgetDisabled = false;
let settingsObservation: AuthorityObservation | null = null;
let activeOverviewUrl = 'http://station.test';
let savedOverviewStations: SavedConnection[] = [];
const switchOverviewStation = vi.fn(async (_id: string) => {});
const systemStatusRead = vi.hoisted(() => vi.fn());
// Host options' workload status. The ordinary case has no cleanup backlog,
// so the abandoned-workloads block renders nothing unless a test sets one.
const workloadCleanup = vi.hoisted(() => ({
  current: { pending: [], abandoned: [], abandonedDropped: 0 } as {
    pending: unknown[];
    abandoned: unknown[];
    abandonedDropped: number;
  },
}));
vi.mock('@kontourai/station-sdk', async () => {
  const { defaultNotificationPreferences } = await import(
    '@kontourai/station-contracts/notification-preferences'
  );
  return {
    authenticatedFetch: vi.fn(),
    // Voice playback preferences read the speech provider through it.
    noopSubscribe: () => () => {},
    // #4519: Pairing reads the managed policy; this host has none.
    useManagedPolicyStatusQuery: () => ({ data: { state: 'none' } }),
    useApiQuery: () => ({ data: undefined, isFetching: false, isError: false }),
    // #2586: the notification-delivery section. The ORDINARY case — defaults
    // in hand, nothing in flight — because the state under test here is the
    // settings catalog; without these the section fails into its own error
    // state and adds a second "Retry" that the save-retry tests collide with.
    useNotificationPreferencesQuery: () => ({
      data: defaultNotificationPreferences(),
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    }),
    useUpdateNotificationPreferencesMutation: () => ({
      mutate: vi.fn(),
      isPending: false,
    }),
    usePatchNotificationPreferencesMutation: () => ({
      mutate: vi.fn(),
      isPending: false,
    }),
    usePairedDevicesQuery: () => ({ data: [] }),
    fetchPairedDevices: async (): Promise<PairedDevice[]> => [
      {
        id: 'shared-device',
        name: 'Paired phone',
        scope: 'orchestration:read',
        kind: 'device',
        createdAt: 0,
        activityTracking: 'tracked-since-issued',
        lastSeenFrom: null,
        usageCount: 0,
        lastActiveDay: null,
        revokedAt: null,
        revocation: { state: 'not-revoked' },
      },
    ],
    useAgentsQuery: () => ({ data: [] }),
    useIntegrationsQuery: () => ({ data: [] }),
    useACPConnectionsQuery: () => ({ data: [] }),
    useProjectChatDefaultsQuery: () => ({ data: undefined }),
    useAutomationSources: () => ({
      data: { configurationFingerprint: 'f'.repeat(64), sources: [] },
    }),
    useAutomationRules: () => ({
      data: { configurationFingerprint: 'f'.repeat(64), rules: [] },
    }),
    useAutomationEpisodes: () => ({ data: { episodes: [] } }),
    useAutomationDeliveries: () => ({ data: { deliveries: [], polls: [] } }),
    // Exercise the catalog with a server that supports staged updates.
    useCoreUpdateStatusQuery: () => ({
      data: {
        installKind: 'archive-service',
        applyMethod: 'service-update',
        releaseCheck: 'verified',
        stagedUpdates: true,
        updateAvailable: false,
      } satisfies CoreUpdateStatus,
    }),
    StationReadOnlyError: class extends Error {},
    // #4402: "New Muse chats" renders only with a Muse engine; the catalog
    // lists it, so this Station has one and every row renders.
    useEngineConnectionsQuery: () => ({
      data: ['muse', 'opencode', 'acp', 'antigravity'].map((id) => ({
        id,
        config: { engineId: id },
      })),
    }),
    useModelConnectionsQuery: () => ({ data: modelConnections }),
    useModelsQuery: () => ({ data: [] }),
    useAnswerSharesQuery: () => ({ data: [] }),
    // #2067: the plugin-visibility section. The ORDINARY operator case — a
    // directory in hand with one paired person — because the state under test
    // here is the settings catalog, and a refusal would legitimately render
    // nothing and make the enumeration disagree for a reason unrelated to the
    // catalog.
    //
    // #2182 review M-b adds the REFUSED case, driven by `pluginVisibilityRefused`:
    // the route's answer to a non-operator, which is how the real query reports
    // one (no data, a forbidden error, settled).
    usePluginVisibilityQuery: () =>
      pluginVisibilityStale
        ? {
            // What the real query reports when a refresh fails after an
            // earlier success: the last success's data stays, and the failure
            // sits beside it. `isSuccess` is what says it no longer answers.
            data: { principals: [] },
            error: pluginVisibilityStale.error,
            isSuccess: false,
            isError: true,
            isLoading: false,
            isPending: false,
            refetch: vi.fn(),
          }
        : pluginVisibilityRefused
          ? {
              data: undefined,
              error: new Error('forbidden'),
              isError: true,
              isLoading: false,
              isPending: false,
            }
          : pluginVisibilityFailed
            ? {
                // A settled failure that is NOT a refusal: what an operator sees
                // when the one request (the query does not retry) hits a 5xx.
                data: undefined,
                error: new Error('network down'),
                isError: true,
                isLoading: false,
                isPending: false,
                refetch: vi.fn(),
              }
            : {
                isSuccess: true,
                data: {
                  principals: [
                    {
                      id: 'human:device:paired',
                      display: 'Paired device',
                      revoked: false,
                      plugins: [],
                      operator: false,
                    },
                  ],
                },
              },
    usePluginsQuery: () => ({ data: [] }),
    useSetPluginVisibilityMutation: () => ({ mutate: vi.fn(), isError: false }),
    // Discriminates on the refusal, not on "any error": a failure that is not
    // a refusal must stay distinguishable, or the failed-operator case below
    // would be indistinguishable from a non-operator.
    isPluginVisibilityForbidden: (error: unknown) =>
      error instanceof Error && error.message === 'forbidden',
    useRevokeAnswerShareMutation: () => ({ mutate: vi.fn(), isError: false }),
    // #3557: the People section, in the ORDINARY operator case — one person
    // with one tied device — for the same reason plugin visibility has data
    // here. A person's own token panel answers the refusal an operator gets
    // (it is not a person's device), so it renders nothing.
    useStationPeopleQuery: () => ({
      data: [
        {
          principalId: 'human:tailscale-serve:ada@example.com',
          displayName: 'ada@example.com',
          group: 'member',
          assigned: false,
          devices: [
            {
              id: 'dev-ada',
              name: 'Ada laptop',
              scope: 'orchestration:read',
              effectiveScope: 'orchestration:read',
            },
          ],
          tokens: [],
          canHoldTokens: true,
        },
      ],
      isPending: false,
      isError: false,
      error: null,
    }),
    useOwnAccessTokensQuery: () => ({
      data: undefined,
      isPending: false,
      isError: true,
      error: new Error('person_device_required'),
    }),
    isStationAccessUnavailable: (error: unknown) =>
      error instanceof Error && error.message === 'person_device_required',
    useSetStationPersonGroupMutation: () => ({
      mutateAsync: vi.fn(),
      isPending: false,
    }),
    useMintStationPersonTokenMutation: () => ({
      mutateAsync: vi.fn(),
      reset: vi.fn(),
    }),
    useRevokeStationPersonTokenMutation: () => ({ mutateAsync: vi.fn() }),
    useMintOwnAccessTokenMutation: () => ({
      mutateAsync: vi.fn(),
      reset: vi.fn(),
    }),
    useRevokeOwnAccessTokenMutation: () => ({ mutateAsync: vi.fn() }),
    isOperatorCredentialRequired: () => false,
    StationAccessError: class extends Error {},
    STATION_PEOPLE_QUERY_KEY: ['station-people'],
    // #2144 slice 3: the hook takes the selected project's slug, and the
    // server reports DIFFERENT provenance for a scoped read (`scope: 'project'`
    // on whatever the project overrides). The mock keys on the slug for the
    // same reason the cache does — serving the Station answer for a project
    // read is the exact confusion the key exists to prevent.
    useConfigProvenanceQuery: (slug?: string) => ({
      data: slug ? projectProvenance : configProvenance,
    }),
    useProjectsQuery: () => ({ data: projectList }),
    useProjectQuery: (slug: string) => ({
      data: slug ? projectRecord : undefined,
      dataUpdatedAt: projectReadAt,
    }),
    useUpdateProjectMutation: () => ({ mutateAsync: updateProjectAsync }),
    // Settings mounts `UsageTelemetryDisclosure`, and #1608 made its decision
    // hook read the shared `['config']` query and its write path so the offered
    // choice cannot contradict a setting changed since the inventory was
    // fetched. Both are reached before the disclosure's own early return, so
    // this factory has to answer them even though the surface renders nothing
    // in this file. The shapes are the ORDINARY case — config in hand, nothing
    // in flight, no error — because the state under test here is the settings
    // catalog, and a loading or failed telemetry read would make the decision
    // hook derive an unsettled state that is not what any assertion below is
    // about.
    useConfigQuery: () => ({ data: { telemetryEnabled: true } }),
    useUpdateConfigMutation: () => ({ mutate: vi.fn(), isPending: false }),
    useTelemetryDeliveryStatusQuery: () => {
      if (!projectSharingPreviewEnabled)
        throw new Error('Catalog fixture has no captured telemetry authority');
      return {
        data: catalogTelemetryDelivery,
        isFetching: false,
        isError: false,
      };
    },
    useCheckTelemetryConnectionMutation: () => ({
      isError: false,
      isPending: false,
      mutate: () => {
        throw new Error(
          'Catalog fixture must not initiate a telemetry connection check',
        );
      },
    }),
    useInvalidateQuery: () => invalidateQuery,
    useSystemStatusForApiBaseQuery: () => {
      systemStatusRead();
      return {
        data: {
          build: {},
          prerequisites: [
            {
              id: 'node',
              name: 'Node',
              description: 'ready',
              status: 'installed',
              category: 'required',
            },
          ],
        },
        isLoading: false,
      };
    },
    WorkloadBudgetsUnsupportedError: class extends Error {},
    useUpdateWorkloadBudgetSettingsMutation: () => ({
      mutate: vi.fn(),
      isPending: false,
      error: null,
    }),
    // A host that cannot say, so the switch stands without its live line.
    useKeepAwakeQuery: () => ({ data: null }),
    useWorkloadBudgetsQuery: () => ({
      isLoading: false,
      error: null,
      data: {
        enforcement: { state: 'ready', platform: 'linux' },
        hostMemoryBytes: 16 * 1024 ** 3,
        settings: {},
        settingsWritable: true,
        applies: 'new-scopes',
        activeScopes: 0,
        cleanup: workloadCleanup.current,
      },
      refetch: vi.fn(),
    }),
    useFeaturePreviewsQuery: () => ({
      isLoading: false,
      error: null,
      data: [
        {
          id: 'probe-preview',
          label: 'Probe preview',
          description: 'An engine-offered preview.',
          enabled: false,
        },
        // A host that serves Third-party history as a setting.
        // A personal Station lists Log requests in chat as graduated, which
        // shows its setting in Permissions and safety.
        {
          id: 'chat-server-log-approval',
          label: 'Log requests in chat',
          description: '',
          enabled: false,
          graduated: true,
        },
        // ...and Station tools in chats, which shows its setting there too.
        {
          id: 'station-default-tools',
          label: 'Station tools in chats',
          description: '',
          enabled: false,
          graduated: true,
        },
        {
          id: 'external-session-history',
          label: 'Third-party history',
          description: 'Now a setting in Host options.',
          enabled: false,
          graduated: true,
        },
        ...(legacyBudgetDisabled
          ? [
              {
                id: 'workload-budget-settings',
                enabled: false,
                label: 'Workload budget settings',
                description: 'Edit memory budgets.',
              },
            ]
          : []),
        // Graduated entries a personal Station lists: Settings shows the
        // settings that replaced these previews only beside them.
        {
          id: 'storage-report',
          label: 'Database storage report',
          description: 'Show database sizes.',
          enabled: storagePreviewEnabled,
          graduated: true,
        },
        {
          id: 'plugin-tool-gateway',
          label: 'Plugin tools for external engines',
          description: 'Now a setting.',
          enabled: false,
          graduated: true,
        },
        {
          id: 'codex-bound-browser-device-tools',
          label: 'Codex browser and device tools',
          description: 'Now a setting.',
          enabled: false,
          graduated: true,
        },
        {
          id: 'durable-station-agent',
          label: 'Crash-durable Station Agent',
          description: 'Now a setting.',
          enabled: false,
          graduated: true,
        },
        {
          id: 'peer-delegation-recovery',
          label: 'Remote delegation recovery',
          description: 'Now a setting.',
          enabled: false,
          graduated: true,
        },
        {
          id: 'fleet-consumer-probes',
          label: 'Fleet consumer probes',
          description: 'Now a setting.',
          enabled: false,
          graduated: true,
        },
        {
          id: 'dynamic-route-publications',
          label: 'Dynamic HTTPS routes',
          description: 'Now a setting.',
          enabled: false,
          graduated: true,
        },
        {
          id: 'local-v1-gateway',
          label: 'Local API gateway',
          description: 'Now a setting.',
          enabled: false,
          graduated: true,
        },
        {
          id: 'member-passkeys',
          label: 'Member passkeys',
          description: 'Now a setting.',
          enabled: false,
          graduated: true,
        },
        {
          id: 'private-memory',
          label: 'Private memory',
          description: 'Now a setting.',
          enabled: false,
          graduated: true,
        },
        {
          id: 'pull-request-agent-feedback',
          label: 'Pull request agent feedback',
          description: 'Now a setting.',
          enabled: false,
          graduated: true,
        },
        {
          id: 'task-tracker-follow-ups',
          label: 'Task tracker follow-ups',
          description: 'Now a setting.',
          enabled: false,
          graduated: true,
        },
      ],
      refetch: vi.fn(),
    }),
    useUpdateFeaturePreviewMutation: () => ({
      isPending: false,
      error: null,
      mutate: vi.fn(),
    }),
    useTerminalHistoryQuery: () => ({
      isLoading: false,
      error: null,
      data: {
        enabled: true,
        directory: '/home/terminal-journals',
        projects: [],
        terminals: 0,
        bytes: 0,
      },
      refetch: vi.fn(),
    }),
    useClearTerminalHistoryMutation: () => ({
      isPending: false,
      error: null,
      data: undefined,
      mutate: vi.fn(),
    }),
    TerminalHistoryUnsupportedError: class extends Error {},
    useKnowledgeAdaptersQuery: () => ({ data: [] }),
    useKnowledgeRootsQuery: () => ({ data: [] }),
    useCreateKnowledgeRootMutation: () => ({
      mutate: vi.fn(),
      isPending: false,
      isError: false,
    }),
    useValidateKnowledgeRootMutation: () => ({
      mutateAsync: vi.fn(),
      isPending: false,
    }),
  };
});
const updateAppLogLevel = vi.fn();
vi.mock('@kontourai/station-sdk/app-config', () => ({ updateAppLogLevel }));
vi.mock('@kontourai/station-sdk/local-accounts', async (load) => ({
  ...(await load<typeof import('@kontourai/station-sdk/local-accounts')>()),
  getLocalAccounts: async () => ({ kind: 'none' }),
  getAccountSharingSetting: async () => ({
    source: 'setting',
    lockedBy: [],
    active: {
      projectSharing: false,
      localAccounts: false,
      externalProvider: false,
    },
    stored: { enabled: false },
    origins: [],
    restart: 'unavailable',
  }),
}));
let projectSharingPreviewEnabled = false;
let deviceSetupScope: {
  apiBase: string;
  authorityKey: string;
  isCurrent?: () => boolean;
} | null = null;

function enableProjectSharingSetting() {
  projectSharingPreviewEnabled = true;
  deviceSetupScope = {
    apiBase: 'http://station.test',
    authorityKey: 'operator',
    isCurrent: () => true,
  };
}

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => deviceSetupScope,
}));
const updateConfig = vi.fn();
const INITIAL_CONFIG = { logLevel: 'info', templateVariables: [] };
// Per-field provenance. Mutable because "which settings are stored" is what
// decides what a reset clears, and it has to differ between tests.
let configProvenance: Record<string, { source: string }> = {};
// #2144 slice 3: what a `?project=<slug>` read reports, and the project the
// selector offers. Mutable for the same reason `configProvenance` is — which
// keys a project overrides is what every assertion below varies.
let projectProvenance: Record<string, { source: string; scope?: string }> = {};
let projectList: { slug: string; name?: string }[] = [];
let projectRecord: Record<string, unknown> | undefined;
let projectReadAt = 1;
const updateProjectAsync = vi.fn(async () => ({}));
const invalidateQuery = vi.fn((_key: unknown) => Promise.resolve());
// The reconciliation effect reads the fetch generation, not just the values, so
// tests drive both: `config` is what the server last returned and
// `dataUpdatedAt` is when that fetch succeeded.
let configSnapshot: {
  config: Record<string, unknown> | null;
  dataUpdatedAt: number;
  error?: unknown;
  retry?: () => void;
};
vi.mock('../contexts/ConfigContext', () => ({
  useConfigSnapshot: () => configSnapshot,
  useConfig: () => configSnapshot.config,
  useConfigActions: () => ({ updateConfig, isSaving: false }),
}));
// `chatFontSize` is mutable because `null` (no device value) and a number
// are two different rows: the "Use Station default" action exists only in
// the second. `setDeviceSetting`/`resetDeviceSetting` are module-level spies
// rather than fresh `vi.fn()`s per call, so a test can assert what a click
// actually reached.
let deviceChatFontSize: number | null = 14;
const setDeviceSetting = vi.fn();
const resetDeviceSetting = vi.fn();
const resetDeviceSettings = vi.fn();
/**
 * #2144 slice 6 item D: what the disclosure query reports about a telemetry
 * DESTINATION. Partial mock — only the shared hook is replaced, so the real
 * `UsageTelemetryDisclosure` card and the real summary function still run.
 */
let telemetryEndpointConfigured: boolean | undefined;
let telemetryDisclosureRevision = 'settings-revision';
let telemetryAuthorDestination: string | undefined;
/** The read's own state, which the row must not speak ahead of. */
let telemetryDisclosureSettled = true;
let telemetryDisclosureIsError = false;
/** What the disclosure reports this caller may choose; absent = older host. */
let telemetryCapabilities: TelemetryChoiceCapabilities | undefined;
/** Only the MAIN disclosure read failed (`isError` also covers the author read). */
let telemetryDisclosureReadError = false;
let telemetryDnt = false;
let telemetryStatusFailed = false;
vi.mock('../hooks/useTelemetryStatus', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../hooks/useTelemetryStatus')>();
  return {
    ...actual,
    useTelemetryStatus: () => ({
      isError: telemetryStatusFailed,
      data: telemetryStatusFailed
        ? undefined
        : {
            authorEndpoint: telemetryAuthorDestination,
            liteInventoryRevision: 'settings-counts-revision',
            liteInventory: { event: { domain: ['station_daily'] } },
            liteNotices: {},
            publishers: Object.fromEntries(
              ['kontour', 'operator'].map((id) => [
                id,
                {
                  tier: telemetryDnt ? 'off' : 'lite',
                  reason: telemetryDnt ? 'DNT' : 'user',
                  fullAvailable:
                    id === 'operator' || !!telemetryAuthorDestination,
                  userChoice: (
                    configSnapshot.config?.telemetryTier as
                      | TelemetryTierChoices
                      | undefined
                  )?.[id as 'kontour' | 'operator'],
                },
              ]),
            ),
          },
    }),
  };
});
vi.mock('../components/UsageTelemetryDisclosure', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../components/UsageTelemetryDisclosure')
    >();
  return {
    ...actual,
    useUsageTelemetryDisclosureState: () => ({
      data:
        telemetryEndpointConfigured === undefined
          ? undefined
          : {
              endpointConfigured: telemetryEndpointConfigured,
              inventoryRevision: telemetryDisclosureRevision,
              ...(telemetryCapabilities
                ? { capabilities: telemetryCapabilities }
                : {}),
              ...(telemetryAuthorDestination
                ? {
                    authorDisclosure: {
                      destination: telemetryAuthorDestination,
                      inventoryRevision: telemetryDisclosureRevision,
                      events: {},
                    },
                  }
                : {}),
              events: {
                station_started: {
                  description: 'Station completed startup.',
                  properties: { platform: { domain: ['linux'] } },
                },
              },
            },
      isError: telemetryDisclosureIsError,
      readError: telemetryDisclosureReadError,
      settled: telemetryDisclosureSettled,
      outstanding: false,
    }),
  };
});

/**
 * The device store folds registry defaults in, so the harness starts from
 * the real default object rather than `{}` — an empty object is a device
 * that differs from its defaults in every field, which is not what an
 * untouched device looks like (#2144 slice 6 items B and F).
 */
const DEFAULT_DEVICE_FEATURE_SETTINGS = DEVICE_SETTINGS_REGISTRY.find(
  (definition) => definition.key === 'featureSettings',
)!.defaultValue as unknown as Record<string, unknown>;
let deviceFeatureSettings: Record<string, unknown> =
  DEFAULT_DEVICE_FEATURE_SETTINGS;
/**
 * #2144 slice 4: the five chat rows that had a device-settings contract row
 * and no Settings row. Seeded from the REGISTRY's own defaults rather than
 * hand-written literals, so the fixture is the shape the real store hands a
 * device nobody has touched — a hand-picked `true` here would make a row that
 * silently ignores its stored value look correct.
 */
function deviceDefault<T>(key: string): T {
  return DEVICE_SETTINGS_REGISTRY.find((definition) => definition.key === key)!
    .defaultValue as unknown as T;
}
let deviceChatSettings = {
  showEstimatedCosts: deviceDefault<boolean>('showEstimatedCosts'),
  chatDockAutoHide: deviceDefault<boolean>('chatDockAutoHide'),
  diffStyle: deviceDefault<'unified' | 'split'>('diffStyle'),
  diffWrap: deviceDefault<boolean>('diffWrap'),
};
vi.mock('../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => ({
    chatFontSize: deviceChatFontSize,
    ...deviceChatSettings,
    // #2144 slice 6 item B: the Answer delivery row reads this.
    featureSettings: deviceFeatureSettings,
    hapticsEnabled: true,
    accentColor: null,
    developerToolsEnabled,
    // #2144 slice 6 item E: the Confirmations group (in Chat since #2182).
    confirmConversationDelete: true,
    sidebarSections: {
      openChatsCollapsed: false,
      openChatsHidden: false,
      draftsCollapsed: false,
      draftsHidden: false,
    },
  }),
  useDeviceSettingsActions: () => ({
    setDeviceSetting,
    resetDeviceSetting,
    resetDeviceSettings,
  }),
}));
let developerToolsEnabled = false;
let isMobile = false;
let isDesktop = false;
let pluginVisibilityRefused = false;
let pluginVisibilityFailed = false;
let pluginVisibilityStale: { error: Error } | null = null;
vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ isMobile, isDesktop }),
}));
const moveRegionPanes = vi.hoisted(() => vi.fn());
let dockRegionMounted = false;
vi.mock('../contexts/RegionModelContext', async (load) => {
  const real = await load<typeof import('../contexts/RegionModelContext')>();
  const { DEFAULT_DEVICE_REGION_ARRANGEMENT } = await import(
    '../regions/region-model'
  );
  return {
    ...real,
    useRegionModelOptional: () =>
      dockRegionMounted
        ? { regions: DEFAULT_DEVICE_REGION_ARRANGEMENT, moveRegionPanes }
        : null,
  };
});

const navigateMock = vi.hoisted(() => vi.fn());
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: navigateMock }),
  // #2059: the page's nav-only rows navigate to other DESTINATIONS (Agents,
  // Skills, Engines & Models, …) rather than to a `?view=` section of this
  // page, so the section nav reads the navigation actions directly. Where
  // those rows sit and where they point is covered by
  // `SettingsSectionNav.test.tsx` and `developer-reachable.test.ts`; here the
  // nav only has to mount.
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));
vi.mock('../contexts/KeyboardShortcutsContext', () => {
  const store = {
    getAllShortcuts: () => [],
    getDisplay: () => '',
    isMac: true,
    restoreBinding: vi.fn(),
    setBinding: vi.fn(),
    register: () => vi.fn(),
  };
  return {
    useKeyboardShortcuts: () => store,
    useShortcutRegistry: () => store,
  };
});
vi.mock('../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => false,
}));
vi.mock('../hooks/useFeatureSettings', () => ({
  useFeatureSettings: () => ({
    settings: {
      voiceS2SEnabled: false,
      mobilePairingEnabled: false,
      ttsReadbackEnabled: false,
      pushNotificationsEnabled: false,
      notificationSounds: DEFAULT_NOTIFICATION_SOUND_PREFERENCES,
    },
    toggle: vi.fn(),
  }),
}));
vi.mock('../contexts/PushNotificationsContext', () => ({
  usePushNotificationsState: () => ({ supported: false }),
}));
vi.mock('../contexts/VoiceProviderContext', () => {
  const voice = {
    availableSTT: [],
    availableTTS: [],
    activeSTT: null,
    activeTTS: null,
    dictationStatus: 'unset',
    dictationChoice: '',
    playbackChoice: '',
    localSpeech: 'off',
    stationName: 'Studio',
    setSTTProvider: vi.fn(),
    setTTSProvider: vi.fn(),
  };
  return {
    useVoiceProviderContext: () => voice,
    useOptionalVoiceProviderContext: () => voice,
  };
});
vi.mock('../contexts/MessageContextContext', () => ({
  useMessageContextContext: () => ({ providers: [], toggleProvider: vi.fn() }),
}));
let exerciseModelSelection = false;
let modelConnections: ModelConnectionConfig[] = [];
vi.mock('../components/ModelSelector', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../components/ModelSelector')>();
  return {
    ModelSelector: (props: ComponentProps<typeof actual.ModelSelector>) =>
      exerciseModelSelection ? (
        <actual.ModelSelector {...props} />
      ) : (
        <input aria-label="Default Model" readOnly />
      ),
  };
});
// The order the page renders and commits in, for the search-echo test: the
// Appearance section's theme control logs each render, the harness's
// Profiler each commit.
const renderLog = vi.hoisted(() => ({ events: [] as string[] }));
vi.mock('../components/header/ThemeToggle', () => ({
  ThemeToggle: () => {
    renderLog.events.push('page');
    return <button type="button">theme</button>;
  },
}));
vi.mock('../views/settings/CoreUpdateCheck', () => ({
  CoreUpdateCheck: ({
    downloadPolicy,
  }: ComponentProps<typeof CoreUpdateCheck>) => (
    <>
      <button type="button">check</button>
      {downloadPolicy}
    </>
  ),
}));

/**
 * The save error's own Retry. A settings section that failed to load shows a
 * Retry of its own on the same page, so the save one is asked for by its alert.
 */
const saveRetry = () =>
  within(screen.getByRole('alert', { name: 'Settings save error' })).getByRole(
    'button',
    { name: 'Retry' },
  );

const originalMatchMedia = Object.getOwnPropertyDescriptor(
  window,
  'matchMedia',
);

/** A device that matches every media query, for highlight scrolling. */
function stubMatchMedia() {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
}

describe('settings catalog completeness', () => {
  afterEach(() => {
    if (originalMatchMedia)
      Object.defineProperty(window, 'matchMedia', originalMatchMedia);
    else Reflect.deleteProperty(window, 'matchMedia');
  });

  beforeEach(() => {
    storagePreviewEnabled = false;
    projectSharingPreviewEnabled = false;
    deviceSetupScope = null;
    settingsObservation = {
      schemaVersion: 'station.authority-observation/v1',
      environmentId: 'local-station',
      principal: { kind: 'human', id: 'human:local:operator' },
      grant: { kind: 'operator' },
    };
    activeOverviewUrl = 'http://station.test';
    savedOverviewStations = [];
    switchOverviewStation.mockClear();
    telemetryDisclosureRevision = 'settings-revision';
    telemetryAuthorDestination = undefined;
    vi.mocked(authenticatedFetch).mockReset();
    telemetryDnt = false;
    telemetryStatusFailed = false;
    isMobile = false;
    isDesktop = false;
    pluginVisibilityRefused = false;
    pluginVisibilityFailed = false;
    pluginVisibilityStale = null;
    updateConfig.mockReset();
    systemStatusRead.mockClear();
    exerciseModelSelection = false;
    modelConnections = [];
    updateAppLogLevel.mockReset();
    configSnapshot = { config: { ...INITIAL_CONFIG }, dataUpdatedAt: 1 };
    configProvenance = {};
    projectProvenance = {};
    projectList = [{ slug: 'atlas', name: 'Atlas' }];
    projectRecord = undefined;
    projectReadAt = 1;
    updateProjectAsync.mockClear();
    invalidateQuery.mockReset();
    invalidateQuery.mockImplementation(() => Promise.resolve());
    deviceChatFontSize = 14;
    deviceFeatureSettings = DEFAULT_DEVICE_FEATURE_SETTINGS;
    deviceChatSettings = {
      showEstimatedCosts: deviceDefault<boolean>('showEstimatedCosts'),
      chatDockAutoHide: deviceDefault<boolean>('chatDockAutoHide'),
      diffStyle: deviceDefault<'unified' | 'split'>('diffStyle'),
      diffWrap: deviceDefault<boolean>('diffWrap'),
    };
    telemetryEndpointConfigured = undefined;
    telemetryDisclosureSettled = true;
    telemetryDisclosureIsError = false;
    telemetryCapabilities = undefined;
    telemetryDisclosureReadError = false;
    setDeviceSetting.mockClear();
    resetDeviceSetting.mockClear();
    resetDeviceSettings.mockClear();
    window.history.replaceState({}, '', `/settings?view=${EVERY_SECTION_VIEW}`);
    workloadCleanup.current = {
      pending: [],
      abandoned: [],
      abandonedDropped: 0,
    };
  });

  async function renderSettings(chatWorkspaceEnabled = false) {
    const { SettingsView } = await import('../views/SettingsView');
    const client = new QueryClient();
    // A fresh element every time: React bails out of re-rendering when handed
    // the identical element object, which would make `applyServerSnapshot` a
    // no-op.
    const tree = () => (
      <QueryClientProvider client={client}>
        <AuthorityPersistenceContext.Provider
          value={{
            status: settingsObservation ? 'verified' : 'unavailable',
            observation: settingsObservation,
            namespace: null,
          }}
        >
          <Suspense
            fallback={<div role="status" aria-label="Loading Settings page" />}
          >
            <Profiler
              id="settings"
              onRender={() => renderLog.events.push('commit')}
            >
              <ChatWorkspacePreviewContext.Provider
                value={{
                  ...DEFAULT_CHAT_WORKSPACE_PREVIEW,
                  enabled: chatWorkspaceEnabled,
                }}
              >
                <SettingsView onBack={vi.fn()} />
              </ChatWorkspacePreviewContext.Provider>
            </Profiler>
          </Suspense>
        </AuthorityPersistenceContext.Provider>
      </QueryClientProvider>
    );
    const result = render(tree());
    // Catalog evidence includes explicitly expanded Advanced controls.
    const advanced = result.container.querySelector(
      '[data-catalog-id="usage-telemetry"] > details > summary',
    );
    if (advanced?.parentElement?.tagName === 'DETAILS') {
      advanced.parentElement.setAttribute('open', '');
      fireEvent(advanced.parentElement, new Event('toggle'));
    }
    return {
      container: result.container,
      unmount: result.unmount,
      /** Re-renders with the current `configSnapshot`, as a refetch would. */
      applyServerSnapshot: () => act(() => result.rerender(tree())),
    };
  }

  test.each([
    ['https://desk.example:4443/path', 'desk.example'],
    ['invalid address', undefined],
  ] as const)(
    'shows the Station row without URL.parse for %s',
    async (url, host) => {
      activeOverviewUrl = url;
      window.history.replaceState({}, '', '/settings');
      class WebViewURL extends URL {}
      Object.defineProperty(WebViewURL, 'parse', { value: undefined });
      vi.stubGlobal('URL', WebViewURL);
      try {
        const overview = await renderSettings();
        const row = (await screen.findByText('Connected')).closest('tr');
        if (!row) throw new Error('Station row missing');
        const endpoint = row.querySelector('.settings-overview__endpoint');
        expect(endpoint?.textContent).toBe(host);
        overview.unmount();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  test('the Settings landing groups cards by scope and opens their owning pages', async () => {
    settingsObservation = {
      schemaVersion: 'station.authority-observation/v1',
      environmentId: 'local-station',
      principal: { kind: 'human', id: 'human:local:operator' },
      grant: { kind: 'operator' },
    };
    configSnapshot = {
      config: { ...INITIAL_CONFIG, defaultApprovalMode: 'ask' },
      dataUpdatedAt: 2,
    };
    window.history.replaceState({}, '', '/settings');
    const overview = await renderSettings();
    const accountGroup = await screen.findByRole('region', {
      name: /^You\s*Account$/,
    });
    const deviceGroup = screen.getByRole('region', { name: 'This device' });
    const stationGroup = screen.getByRole('region', {
      name: /^Your Stations\s*Station$/,
    });
    const account = within(accountGroup);
    const device = within(deviceGroup);
    const station = within(stationGroup);
    const scopes = screen.getAllByRole('region', {
      name: /^(You\s*Account|This device|Your Stations\s*Station)$/,
    });
    expect(scopes).toEqual([accountGroup, deviceGroup, stationGroup]);
    expect(station.getByText('Owner')).toBeTruthy();
    expect(station.getByText('Connected')).toBeTruthy();
    const activeRow = station.getByText('Connected').closest('tr');
    if (!(activeRow instanceof HTMLElement))
      throw new Error('Station row missing');
    const facts = within(activeRow);
    expect(facts.getByRole('cell', { name: 'Ask first' })).toBeTruthy();
    expect(
      facts.getByRole('link', { name: /^Open / }).getAttribute('href'),
    ).toBe('/station');
    expect(
      account.getByRole('link', { name: 'Open account' }).getAttribute('href'),
    ).toBe('/settings?view=account-preferences');
    expect(
      device
        .getByRole('link', { name: 'Open layout and panes' })
        .getAttribute('href'),
    ).toBe('/settings?view=chat');
    expect(
      screen.getByRole('link', { name: 'Open Customize' }).getAttribute('href'),
    ).toBe('/customize');
    expect(facts.getByText('Devices with access')).toBeTruthy();
    expect(facts.getByText('Tokens, 7 days')).toBeTruthy();
    expect(
      device.getByRole('link', { name: 'Show estimates' }).closest('.page-row')
        ?.textContent,
    ).toContain('On');
    const destinations = [
      [account, 'Account', 'account-status'],
      [account, 'Theme', 'theme'],
      [device, 'Notifications', 'push-notifications'],
      [device, 'Keyboard shortcuts', 'keyboard-shortcuts'],
      [account, 'Chat', 'model-picker-preferences'],
      [device, 'Show estimates', 'show-estimated-costs'],
      [device, 'Chat layout', 'chat-dock-position'],
      [device, 'Sounds', null],
      [device, 'Voice', 'speech-to-text'],
      [station, 'Permissions and safety', 'default-approval-mode'],
      [station, 'Workspaces and terminals', 'default-workspace-isolation'],
      [station, 'Privacy & sharing', 'usage-telemetry'],
      [station, 'Memory', 'knowledge-conversation-history'],
      [station, 'Updates and backup', 'core-app-updates'],
    ] as const;
    const links = destinations.map(([group, title, setting]) => ({
      title,
      setting,
      href: group.getByRole<HTMLAnchorElement>('link', { name: title }).href,
    }));
    fireEvent.click(
      station.getByRole('link', { name: 'Permissions and safety' }),
    );
    expect(navigateMock).toHaveBeenCalledWith('/settings?view=permissions');
    overview.unmount();

    for (const { href, setting, title } of links) {
      window.history.replaceState({}, '', href);
      const page = await renderSettings();
      if (setting) {
        await waitFor(() =>
          expect(
            page.container.querySelector(`[data-catalog-id="${setting}"]`),
            title,
          ).toBeTruthy(),
        );
        if (title !== 'Permissions and safety')
          expect(new URL(href).searchParams.get('highlight')).toBe(setting);
      } else {
        const sounds = screen.getByText('Notification sounds', {
          selector: 'summary',
        });
        fireEvent.click(sounds);
        expect(
          screen.getByRole('combobox', { name: 'Approval requests sound' }),
        ).toBeTruthy();
      }
      if (title === 'Show estimates') {
        const showCosts = screen.getByRole('switch', {
          name: 'Show estimated costs',
        });
        expect(showCosts.getAttribute('aria-checked')).toBe('true');
        fireEvent.click(showCosts);
        expect(setDeviceSetting).toHaveBeenCalledWith(
          'showEstimatedCosts',
          false,
        );
      }
      page.unmount();
    }
  });

  test('Dock position moves the existing Chat region', async () => {
    dockRegionMounted = true;
    try {
      window.history.replaceState(
        {},
        '',
        '/settings?view=chat&highlight=chat-dock-position',
      );
      await renderSettings();
      const dock = await screen.findByRole('combobox', {
        name: 'Dock position',
      });
      expect(dock).toHaveProperty('value', 'bottom');
      fireEvent.change(dock, { target: { value: 'right' } });
      expect(moveRegionPanes).toHaveBeenCalledExactlyOnceWith(
        'bottom',
        'right',
      );
    } finally {
      dockRegionMounted = false;
    }
  });

  test('a Member can explore permission settings but cannot edit them', async () => {
    pluginVisibilityRefused = true;
    settingsObservation = {
      schemaVersion: 'station.authority-observation/v1',
      environmentId: 'local-station',
      principal: { kind: 'human', id: 'human:account:member' },
      grant: {
        kind: 'device',
        deviceId: 'paired-device',
        grantedScopes: ['config:read'],
      },
    };
    configSnapshot = {
      config: {
        ...INITIAL_CONFIG,
        defaultApprovalMode: 'ask',
        approvalGuardian: { enabled: true },
      },
      dataUpdatedAt: 2,
    };
    window.history.replaceState({}, '', '/settings?view=permissions');
    await renderSettings();
    const approval = await screen.findByRole<HTMLSelectElement>('combobox', {
      name: 'Default approval mode',
    });
    expect(approval.value).toBe('ask');
    expect(approval.matches(':disabled')).toBe(true);
    const info = screen.getByRole('button', { name: 'More about This chat' });
    expect(info.matches(':disabled')).toBe(false);
    fireEvent.click(info);
    expect(screen.getByRole('tooltip').textContent).toContain(
      'picked in the composer',
    );
    expect(
      screen
        .getByRole('link', { name: 'Permissions and safety' })
        .getAttribute('aria-current'),
    ).toBe('location');
    expect(
      screen
        .getByRole('combobox', { name: 'Preview engine' })
        .matches(':disabled'),
    ).toBe(false);
    expect(
      (await screen.findByRole('combobox', { name: 'Guardian mode' })).matches(
        ':disabled',
      ),
    ).toBe(true);
    const guardianInfo = screen.getByRole('button', {
      name: 'More about Approval guardian',
    });
    expect(guardianInfo.matches(':disabled')).toBe(false);
    fireEvent.click(guardianInfo);
    expect(
      screen
        .getAllByRole('tooltip')
        .some((tip) => tip.textContent?.includes('Judges each call')),
    ).toBe(true);
    expect(
      screen.getByText(
        'Members can view Station settings. Owners can change them.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(updateConfig).not.toHaveBeenCalled();
  });

  test('saved Stations use their own verified access when listed in Overview', async () => {
    const remote: SavedConnection = {
      profileVersion: 4,
      id: 'shared',
      name: 'Shared Station',
      environmentId: 'shared-environment',
      url: 'https://shared.example.test',
      endpoints: [],
      selectedEndpointId: '',
      accessMethods: [],
      selectedAccessMethodId: '',
      authProtocolVersion: null,
      credentialRef: { credentialVersion: 1, kind: 'connection', id: 'shared' },
      capabilities: null,
      credentialState: 'device-session',
    };
    savedOverviewStations = [remote];
    deviceSetupScope = {
      apiBase: 'http://station.test',
      authorityKey: 'owner',
      isCurrent: () => true,
    };
    const requestScope = {
      apiBase: remote.url,
      authorityKey: 'member',
      isCurrent: () => true,
    };
    const restore = installStationConnectionAuthorityCapture(async (id) => {
      expect(id).toBe(remote.id);
      return {
        requestScope,
        mutationAllowed: false,
        isCurrent: requestScope.isCurrent,
        release: () => {},
      };
    });
    setClientCredentialResolver(() => ({
      origin: remote.url,
      requestAuthority: requestScope,
      transport: async (url) => {
        const path = new URL(String(url)).pathname;
        if (path === '/config/app')
          return Response.json({
            success: true,
            data: { defaultApprovalMode: 'auto' },
          });
        if (path === '/api/analytics/usage-rollup') {
          return Response.json({
            success: true,
            data: {
              coverage: [],
              rows: [{ day: '2026-12-10', inputTokens: 100, outputTokens: 23 }],
            },
          });
        }
        expect(String(url)).toBe(`${remote.url}/api/auth/authority`);
        return Response.json({
          schemaVersion: 'station.authority-observation/v1',
          environmentId: remote.environmentId,
          principal: { kind: 'human', id: 'human:account:member' },
          grant: {
            kind: 'device',
            deviceId: 'shared-device',
            grantedScopes: ['orchestration:read'],
          },
        });
      },
    }));
    window.history.replaceState({}, '', '/settings?view=overview');
    try {
      await renderSettings();
      expect(await screen.findByText('Member')).toBeTruthy();
      expect(screen.getByText('Reachable')).toBeTruthy();
      const facts = screen
        .getByRole('button', { name: 'Open Shared Station' })
        .closest('tr');
      expect(facts?.textContent).toContain('Default modeAuto');
      expect(facts?.textContent).toContain('shared.example.test');
      expect(facts?.textContent).toContain('Devices with accessPaired phone');
      expect(facts?.textContent).toContain('Tokens, 7 days123');
      expect(
        screen.getByRole('img', { name: '2026-12-10: 123 tokens' }),
      ).toBeTruthy();
      fireEvent.click(
        screen.getByRole('button', { name: 'Open Shared Station' }),
      );
      await waitFor(() =>
        expect(switchOverviewStation).toHaveBeenCalledWith('shared'),
      );
    } finally {
      setClientCredentialResolver(undefined);
      restore();
      deviceSetupScope = null;
    }
  });

  test('Diagnostics opens a database storage report and shows the store warning', async () => {
    storagePreviewEnabled = true;
    window.history.replaceState({}, '', '/settings?view=diagnostics');
    const report: StorageReport = {
      sampledAt: 1795000000000,
      inventoryComplete: true,
      stores: [
        {
          path: 'data/orchestration.sqlite',
          fileBytes: 3 * 1024 ** 3,
          walBytes: 4096,
          growth1DayBytes: 1024 ** 3,
          growth7DaysBytes: null,
          warnings: ['size', 'daily_growth'],
          pages: { count: 786432, size: 4096, freelistCount: 0 },
          largestTables: [
            { name: 'orchestration_events', bytes: 4096, rows: 14 },
          ],
        },
      ],
      largestSessions: [{ sessionId: 'fixture-session', estimatedBytes: 1024 }],
    };
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      if (new URL(url).pathname !== '/api/diagnostics/storage')
        throw new Error(`Unexpected Diagnostics request ${url}`);
      return Response.json({ success: true, data: report });
    });
    vi.stubGlobal('fetch', fetch);
    try {
      await renderSettings();
      const open = await screen.findByRole('button', {
        name: 'Storage report',
      });
      expect(fetch).not.toHaveBeenCalled();
      fireEvent.click(open);

      const store = await screen.findByText(
        /orchestration\.sqlite.*Storage warning/,
      );
      fireEvent.click(store);
      expect(screen.getByText('Database and log exceed 2 GiB.')).toBeTruthy();
      expect(
        screen.getByText(
          'Storage grew by more than 500 MiB since yesterday’s sample.',
        ),
      ).toBeTruthy();
      expect(screen.getByText(/orchestration_events.*14 rows/)).toBeTruthy();
      fireEvent.click(
        screen.getByText('Largest Sessions by stored event size'),
      );
      expect(screen.getByText(/fixture-session/)).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  async function renderedCatalogIds(): Promise<string[]> {
    const { container } = await renderSettings();
    const view = new URLSearchParams(window.location.search).get('view') ?? '';
    const sections = settingsSectionsForView(view);
    if (projectSharingPreviewEnabled && sections.includes('system')) {
      await screen.findByRole('switch', {
        name: 'Project sharing with local accounts',
      });
    }
    if (sections.includes('telemetry')) {
      await screen.findByRole('group', { name: 'Usage sharing' });
      const advanced = container.querySelector(
        '[data-catalog-id="usage-telemetry"] > details',
      );
      if (!advanced) throw new Error('Missing sharing Advanced controls');
      advanced.setAttribute('open', '');
      fireEvent(advanced, new Event('toggle'));
    }
    return [
      ...container.querySelectorAll<HTMLElement>('[data-catalog-id]'),
    ].map((node) => node.dataset.catalogId!);
  }

  /**
   * The guard: open every real Settings page in turn, as a person would from
   * the navigation, and collect what each one renders.
   */
  async function renderedCatalogIdsOnEveryPage(): Promise<string[]> {
    const rendered: string[] = [];
    const views: readonly string[] = SETTINGS_PAGES.map(({ id }) => id);
    for (const view of views) {
      if (view === EVERY_SECTION_VIEW) continue;
      window.history.replaceState({}, '', `/settings?view=${view}`);
      rendered.push(...(await renderedCatalogIds()));
      cleanup();
    }
    return rendered;
  }

  function expectExactCatalog(rendered: string[], expected: string[]) {
    const renderedWithoutCatalog = rendered.filter(
      (id) => !expected.includes(id),
    );
    const catalogWithoutRendered = expected.filter(
      (id) => !rendered.includes(id),
    );
    expect(
      { renderedWithoutCatalog, catalogWithoutRendered },
      `Settings catalog mismatch: rendered without catalog=[${renderedWithoutCatalog.join(', ')}]; catalog without rendered=[${catalogWithoutRendered.join(', ')}]`,
    ).toEqual({ renderedWithoutCatalog: [], catalogWithoutRendered: [] });
    expect(rendered).toHaveLength(expected.length);
  }

  test.each(['skipped', 'disabled'])(
    'desktop setup stays reachable from default Settings with no config and preview state %s',
    async (choice) => {
      isDesktop = true;
      configSnapshot = { config: null, dataUpdatedAt: 0 };
      window.history.replaceState({}, '', '/settings');
      const invoke = vi.spyOn(tauri, 'invokeTauri').mockResolvedValue(choice);
      try {
        consumePendingConnectionsModal();
        await renderSettings();
        fireEvent.click(
          await screen.findByRole('button', {
            name: 'Set up on this computer',
          }),
        );
        expect(consumePendingConnectionsModal()).toEqual({
          mode: 'desktop-setup',
        });
        expect(invoke).toHaveBeenCalledExactlyOnceWith('desktop_setup', {
          action: 'status',
        });
      } finally {
        invoke.mockRestore();
      }
    },
  );

  // `useConfigSnapshot` logged the config query's error and
  // returned `config: null` — the same shape an in-flight read has — so the
  // `if (!configData)` branch below drew the loading skeleton FOREVER on a
  // failed initial read. A page that cannot say "this failed" says "still
  // loading" instead, indefinitely.
  test('a failed config read renders the failure, not a permanent skeleton', async () => {
    const retry = vi.fn();
    configSnapshot = {
      config: null,
      dataUpdatedAt: 0,
      error: new Error('config read failed'),
      retry,
    };

    const { container } = await renderSettings();

    expect(container.querySelector('.settings__skeleton')).toBeNull();
    expect(screen.getByText('Unable to load settings')).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    // 6-OPS-23: the frame the page owns does not depend on the read — the
    // title is the page frame's (page-frame-registry.ts), rendered by the
    // shell above this body, so the page itself renders only the failure.

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  describe('a failed config read while the header says "Can\'t connect"', () => {
    afterEach(() => {
      stationHealth.current = { status: 'connected' };
    });

    test.each([
      ['an error that names no cause', new Error('config read failed')],
      ['a dropped connection', new TypeError('Load failed')],
    ])('%s names the Station that cannot be reached', async (_case, error) => {
      stationHealth.current = { status: 'error', reason: 'unreachable' };
      configSnapshot = {
        config: null,
        dataUpdatedAt: 0,
        error,
        retry: vi.fn(),
      };
      await renderSettings();
      expect(screen.getByText('Unable to load settings')).toBeTruthy();
      expect(
        screen.getByText(
          /^Can't reach .+ It may be off, asleep, or on another network\.$/,
        ),
      ).toBeTruthy();
      expect(screen.queryByText('Try again in a moment.')).toBeNull();
      expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    });

    test('a refusal Station explained keeps its own words', async () => {
      stationHealth.current = { status: 'error', reason: 'unreachable' };
      configSnapshot = {
        config: null,
        dataUpdatedAt: 0,
        error: Object.assign(new Error('Forbidden'), {
          status: 403,
          stationEnvelope: true,
        }),
        retry: vi.fn(),
      };
      await renderSettings();
      expect(screen.getByText(/refused this device access\./)).toBeTruthy();
      expect(screen.queryByText(/Can't reach/)).toBeNull();
    });
  });

  // #207: a cold start with the Station unreachable failed the config read
  // and every section showed "Unable to load settings", hiding the settings
  // this device stores itself.
  test('a failed config read keeps this device’s Chat settings usable and says the Station’s chat rows could not load', async () => {
    const retry = vi.fn();
    configSnapshot = {
      config: null,
      dataUpdatedAt: 0,
      error: new Error('config read failed'),
      retry,
    };
    deviceChatSettings = { ...deviceChatSettings, showEstimatedCosts: false };
    window.history.replaceState({}, '', '/settings?view=chat');

    const { container } = await renderSettings();

    expect(container.querySelector('.settings__skeleton')).toBeNull();
    const chat = container.querySelector('#section-chat') as HTMLElement;
    expect(chat).toBeTruthy();
    // No Station default is claimed while the Station's settings are unread.
    expect(chat.textContent).not.toContain('Station default');
    // The Station's own chat rows say they could not load, in the section,
    // with a way back; they are not silently dropped.
    expect(
      within(chat).getByText("Couldn't load Station chat settings"),
    ).toBeTruthy();
    expect(screen.queryByLabelText('Default chat font size')).toBeNull();
    fireEvent.click(within(chat).getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole('switch', { name: 'Show estimated costs' }),
    );
    expect(setDeviceSetting.mock.calls).toEqual([['showEstimatedCosts', true]]);
  });

  test('a failed config read answers a search for a Station chat row with the failure, not nothing', async () => {
    configSnapshot = {
      config: null,
      dataUpdatedAt: 0,
      error: new Error('config read failed'),
      retry: vi.fn(),
    };
    window.history.replaceState({}, '', '/settings?view=chat');
    await renderSettings();
    fireEvent.change(
      screen.getByRole('searchbox', { name: 'Filter settings' }),
      { target: { value: 'chat title model' } },
    );
    expect(
      await screen.findByText("Couldn't load Station chat settings"),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  test('a failed config read on a mixed page renders the device section beside the Station failure', async () => {
    const retry = vi.fn();
    configSnapshot = {
      config: null,
      dataUpdatedAt: 0,
      error: new Error('config read failed'),
      retry,
    };
    window.history.replaceState({}, '', '/settings?view=advanced');

    const { container } = await renderSettings();

    expect(screen.getByText('Unable to load settings')).toBeTruthy();
    expect(container.querySelector('#section-developer-tools')).toBeTruthy();
    expect(
      screen.getByRole('switch', { name: 'Enable developer tools' }),
    ).toBeTruthy();
    expect(
      container.querySelector('[aria-label="This Station settings"]'),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  test('an in-flight config read still renders the skeleton, not a failure', async () => {
    configSnapshot = { config: null, dataUpdatedAt: 0 };

    const { container } = await renderSettings();

    expect(container.querySelector('.settings__skeleton')).toBeTruthy();
    expect(screen.queryByText('Unable to load settings')).toBeNull();
  });

  test('Host options lists engine workloads Station couldn’t stop with Developer tools off', async () => {
    workloadCleanup.current = {
      pending: [],
      abandoned: [
        {
          unit: 'station-engine-abandoned.scope',
          attempts: 3,
          errorKind: 'bus_unavailable',
          lastError: 'Failed to connect to bus',
          firstFailedAt: '2026-11-10T11:00:00.000Z',
          abandonedAt: '2026-11-10T12:00:00.000Z',
        },
      ],
      abandonedDropped: 0,
    };
    window.history.replaceState({}, '', '/settings?view=host-runtime');
    const { container } = await renderSettings();
    const section = container.querySelector('#section-host-runtime');
    expect(section).toBeTruthy();
    const heading = within(section as HTMLElement).getByRole('heading', {
      name: 'Workloads Station couldn’t stop',
    });
    expect(
      within(heading.closest('section') as HTMLElement).getByText(
        'station-engine-abandoned.scope',
      ),
    ).toBeTruthy();
  });

  test.each([
    ['owner', false, true],
    ['member', false, false],
    ['owner', true, false],
  ] as const)(
    'Host options with Developer tools for %s and a disabled legacy preview %s shows the editor %s',
    async (role, disabled, visible) => {
      developerToolsEnabled = true;
      legacyBudgetDisabled = disabled;
      if (role === 'member') {
        settingsObservation = {
          schemaVersion: 'station.authority-observation/v1',
          environmentId: 'local-station',
          principal: { kind: 'human', id: 'human:account:member' },
          grant: {
            kind: 'device',
            deviceId: 'paired-device',
            grantedScopes: ['orchestration:read'],
          },
        };
      }
      try {
        window.history.replaceState({}, '', '/settings?view=host-runtime');
        const { container } = await renderSettings();
        expect(container.querySelector('#section-host-runtime')).toBeTruthy();
        expect(
          Boolean(screen.queryByLabelText('Per-engine memory (MiB)')),
        ).toBe(visible);
      } finally {
        developerToolsEnabled = false;
        legacyBudgetDisabled = false;
      }
    },
  );

  test('Host options hides the editor with Developer tools off and has no abandoned workload notice when all workloads stopped', async () => {
    window.history.replaceState({}, '', '/settings?view=host-runtime');
    const { container } = await renderSettings();
    expect(container.querySelector('#section-host-runtime')).toBeTruthy();
    expect(screen.queryByText('Workloads Station couldn’t stop')).toBeNull();
    expect(screen.queryByLabelText('Per-engine memory (MiB)')).toBeNull();
  });

  test('the rendered desktop Settings view and catalog enumerate the same exact ids', async () => {
    enableProjectSharingSetting();
    const rendered = await renderedCatalogIdsOnEveryPage();
    const expected = visibleCatalogIds({
      isMobile: false,
      isDesktop,
      isOperator: true,
      projectSharingSettingEnabled: true,
    });
    expectExactCatalog(rendered, expected);
  });

  // #4470: the Settings row inlines the open-event literal (lazy-chunk
  // reason at the call site). Listening on the constant binds them.
  test('the Diagnostics troubleshoot row dispatches the troubleshoot open event', async () => {
    const { OPEN_TROUBLESHOOT_EVENT } = await import(
      '../lib/troubleshootEvents'
    );
    const listener = vi.fn();
    window.addEventListener(OPEN_TROUBLESHOOT_EVENT, listener);
    try {
      const { container } = await renderSettings();
      const row = await waitFor(() => {
        const found = container.querySelector<HTMLElement>(
          '[data-catalog-id="diagnostics-troubleshoot"]',
        );
        if (!found) throw new Error('troubleshoot row not mounted');
        return found;
      });
      fireEvent.click(
        within(row).getByRole('button', { name: 'Troubleshoot' }),
      );
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(OPEN_TROUBLESHOOT_EVENT, listener);
    }
  });

  /**
   * #2182. The Station default for chat font size renders inside the "This
   * device" box, beside the device slider that falls back to it — the one row
   * on the page whose own scope differs from its container's caption, which
   * is what `containerScope` exists for (#2144 slice 7): the chip is a
   * DIFFERENCE from the caption, not a label printed on every line.
   *
   * WHAT THIS PINS. `scopeBadgeLabel` reads an absent container as the
   * pre-slice-7 always-label behaviour, so for a STATION row
   * `containerScope="device"` and no `containerScope` at all print the same
   * chip, and no rendered assertion can tell them apart. This test catches
   * the Chat mount naming the WRONG box (`"station"` there makes the chip
   * vanish). The absent-prop case is caught by the compiler instead:
   * `containerScope` is required on `StationConfigSection`.
   *
   * Every test in this block awaits the element it reads rather than querying
   * synchronously after `renderSettings()`: run alone with `-t`, a synchronous
   * query reads a page that has not mounted yet and fails for a reason that
   * has nothing to do with the assertion.
   */
  test('a Station row in the device box prints a Station chip', async () => {
    await renderSettings();

    const stationDefault = (
      await screen.findByLabelText('Default chat font size')
    ).closest('.page-row');
    expect(stationDefault).toBeTruthy();
    expect(
      stationDefault?.querySelector('.setting-row-status')?.textContent,
    ).toContain('Station');
  });

  /**
   * The other half of the difference rule, and the half with full power: the
   * SAME `station` scope prints NOTHING inside the box whose caption already
   * said it. This pins the Sources mount's `containerScope="station"` — drop
   * it and Registry URL grows a chip that only restates the caption above it,
   * which is the per-row noise #2144 slice 7 removed.
   */
  test('a Station row in the Station box prints no chip', async () => {
    const { container } = await renderSettings();

    const row = (await screen.findByLabelText('Registry URL')).closest(
      '.page-row',
    );
    expect(
      row?.querySelector('.setting-row-status'),
      'the assertion below is vacuous without a status strip to read',
    ).toBeTruthy();
    expect(
      row?.querySelector('.setting-row-status')?.textContent,
    ).not.toContain('Station');
    // The caption this row is being compared against, so "no chip" is read as
    // "the box already said it" rather than "no box said anything".
    expect(
      container.querySelector(
        '[aria-label="This Station settings"] .settings__scope-caption',
      )?.textContent,
    ).toContain('Station');
  });

  /**
   * #2182 review M2 / L-d. The nav strip and the page body must list sections
   * in the same order: a body that mounts in a different sequence
   * desynchronises the strip a reader skims from the page they scroll, and
   * nothing else would say so — every section still renders, every deep link
   * still resolves, only the sequence lies. (This branch did exactly that for
   * one commit.)
   *
   * The expectation comes from `settingsSectionNavItems` — what the nav
   * ACTUALLY lists — not from `SETTINGS_SECTIONS`, so the test means what its
   * name says. And it is exact: the sections this fixture should NOT render
   * are removed by id (`OPERATOR_ONLY_SECTION_IDS`, for a non-operator), not
   * absorbed by a count tolerance, so a section that fails to mount is named
   * in the diff instead of being forgiven anonymously.
   */
  test('the page body mounts its sections in the order the nav lists them', async () => {
    const { container } = await renderSettings();
    const operator = !pluginVisibilityRefused;
    const expected = SETTINGS_SECTIONS.map((section) => section.id)
      .filter((key) => operator || !OPERATOR_ONLY_SECTION_IDS.has(key))
      // Routes renders only behind the Station routes preview, off here.
      .filter((key) => key !== 'station-routes')
      // SSH device hosts are hidden for the first release (Developer tools).
      .filter((key) => key !== 'device-hosts')
      .map((key) => `section-${key}`);
    // The expectation itself must not be empty, or the comparison below is
    // satisfied by an empty page.
    expect(expected.length).toBeGreaterThan(10);

    // Every catalog section anchor the page rendered — including any it
    // should NOT have, so an operator-only section leaking to a non-operator
    // fails this as surely as a missing one does.
    const rendered = () =>
      [...container.querySelectorAll('[id^="section-"]')]
        .map((element) => element.id)
        .filter((id) =>
          SETTINGS_SECTIONS.some((section) => `section-${section.id}` === id),
        );
    await waitFor(() => expect(rendered()).toEqual(expected));
  });

  /**
   * `station-reset.ts` says its key list is "in the order the page renders
   * them". That was a claim about the catalog, and the catalog only agrees
   * with the page while the bodies mount in section order. Checked here
   * against the DOM rather than restated.
   */
  test('the reset key order is the order those rows appear on the page', async () => {
    const { container } = await renderSettings();

    const idForKey = new Map(
      SETTINGS_CATALOG.filter((entry) => entry.configKeys?.length).map(
        (entry) => [entry.configKeys?.[0] as string, entry.id],
      ),
    );
    const expected: string[] = RESETTABLE_STATION_SETTING_KEYS.map(
      (key) => idForKey.get(key as string) as string,
    ).filter(
      (id) =>
        id !== 'surface-trust' &&
        id !== 'station-routes' &&
        // Hidden for the first release (Developer tools).
        id !== 'device-helper-url',
    );
    expect(expected.filter(Boolean)).toHaveLength(expected.length);
    const domOrder = () =>
      [...container.querySelectorAll('[data-catalog-id]')]
        .map((element) => element.getAttribute('data-catalog-id'))
        .filter((id): id is string => id !== null)
        .filter((id) => expected.includes(id));
    await waitFor(() => expect(domOrder()).toEqual(expected));
  });

  /**
   * #2182 review L7. Each `.settings__scope-group` opens with the storage
   * rule its sections are saved under. Three of the four rendered that
   * caption unconditionally, so opening ONE section printed the other groups'
   * promises over nothing. A caption is a claim about contents; with no
   * contents it is a claim about nothing.
   */
  describe('scope-group indicators', () => {
    const CONTROL_CAPTION = 'Station';
    const STATION_CAPTION = 'Station';

    function captions(container: HTMLElement) {
      return [...container.querySelectorAll('.settings__scope-caption')].map(
        (node) => node.textContent?.replace(/\s+/g, ' ').trim(),
      );
    }

    test("a single-section view shows only that section group's caption", async () => {
      window.history.replaceState({}, '', '/settings?view=permissions');
      const { container } = await renderSettings();

      // The section body first, so the caption count below is read from a
      // mounted page rather than one that has not rendered anything yet.
      await waitFor(() =>
        expect(container.querySelector('#section-permissions')).toBeTruthy(),
      );
      expect(captions(container)).toEqual([CONTROL_CAPTION]);
    });

    test('personal preferences show their scope beside the row instead of an explanatory caption', async () => {
      window.history.replaceState({}, '', '/settings?view=chat');
      const { container } = await renderSettings();

      await waitFor(() =>
        expect(container.querySelector('#section-chat')).toBeTruthy(),
      );
      expect(captions(container)).toEqual([]);
      expect(
        within(container.querySelector('#section-chat')!).getAllByText(
          'This device',
        ).length,
      ).toBeGreaterThan(0);
    });

    test('the overview shows every group, which is what makes the two above a filter and not a break', async () => {
      const { container } = await renderSettings();
      await waitFor(() =>
        expect(container.querySelector('#section-knowledge')).toBeTruthy(),
      );
      expect(captions(container)).toEqual([
        STATION_CAPTION,
        CONTROL_CAPTION,
        STATION_CAPTION,
      ]);
    });

    /**
     * #2182 review M-b. An operator-only view for a caller who is not the
     * operator selects NOTHING, so no caption is printed over the box the
     * section refuses to fill. The "loaded" signal is the project selector,
     * which renders only once the page has its config — without it, "no
     * caption" would also be true of a page that had not mounted.
     */
    test('a non-operator on the Plugin visibility view sees no caption over an empty box', async () => {
      pluginVisibilityRefused = true;
      window.history.replaceState({}, '', '/settings?view=plugin-visibility');
      const { container } = await renderSettings();

      await waitFor(() =>
        expect(
          container.querySelector('#section-plugin-visibility'),
        ).toBeNull(),
      );
      expect(captions(container)).toEqual([]);
      expect(container.querySelector('#section-plugin-visibility')).toBeNull();
    });

    /**
     * An operator whose single directory request FAILED (not refused) still
     * gets the section, and with it the error and its Retry. Gating on data
     * alone filtered this operator into a blank body with no way back.
     */
    test('an operator whose visibility request failed still sees its error and a Retry', async () => {
      pluginVisibilityFailed = true;
      window.history.replaceState({}, '', '/settings?view=plugin-visibility');
      const { container } = await renderSettings();

      await screen.findByText('Plugin visibility could not be listed');
      expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
      expect(captions(container)).toEqual([STATION_CAPTION]);
    });

    /** The same URL for the operator still opens the section under its caption. */
    test('the operator on the Plugin visibility view sees it under the Station caption', async () => {
      window.history.replaceState({}, '', '/settings?view=plugin-visibility');
      const { container } = await renderSettings();

      await waitFor(() =>
        expect(captions(container)).toEqual([STATION_CAPTION]),
      );
    });
  });

  /**
   * #2182 dissolved the `station-config` section across six others. A link
   * carrying a real `highlight` is healed to the section its control is in
   * NOW; that is the whole reason a section id is allowed to move while a row
   * id is not. Two rows, landing in two different sections, each asserted to
   * the same depth — URL, section, focused control, no unavailable notice —
   * because a healer that sent everything to one place, or that corrected
   * the URL without revealing the row, would satisfy a weaker case.
   */
  describe('links to the retired station-config view', () => {
    test('a host setting heals to Station host and is focused', async () => {
      window.history.replaceState(
        {},
        '',
        '/settings?view=station-config&highlight=terminal-shell',
      );
      const { container } = await renderSettings();

      await waitFor(() =>
        expect(window.location.search).toBe('?view=host-runtime'),
      );
      expect(container.querySelector('#section-host-runtime')).toBeTruthy();
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole('textbox', { name: 'Terminal shell' }),
        ),
      );
      expect(
        screen.queryByText('That Settings target is no longer available.'),
      ).toBeNull();
    });

    test('a per-run ceiling heals to Agent runs and is focused', async () => {
      window.history.replaceState(
        {},
        '',
        '/settings?view=station-config&highlight=default-max-turns',
      );
      const { container } = await renderSettings();

      await waitFor(() =>
        expect(window.location.search).toBe('?view=agent-runs'),
      );
      expect(container.querySelector('#section-agent-runs')).toBeTruthy();
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByLabelText('Default max turns'),
        ),
      );
      expect(
        screen.queryByText('That Settings target is no longer available.'),
      ).toBeNull();
    });
  });

  test('the rendered mobile Settings view and catalog enumerate the same exact ids', async () => {
    isMobile = true;
    enableProjectSharingSetting();
    const rendered = await renderedCatalogIdsOnEveryPage();
    const expected = visibleCatalogIds({
      isMobile: true,
      isDesktop,
      isOperator: true,
      projectSharingSettingEnabled: true,
    });
    expectExactCatalog(rendered, expected);
    expect(rendered).toContain('haptic-feedback');
  });

  test('a rejected save preserves its draft and Retry sends that draft again', async () => {
    const sdk = await import('@kontourai/station-sdk/app-config');
    vi.mocked(sdk.updateAppLogLevel).mockRejectedValueOnce(
      new Error('unreachable'),
    );
    vi.mocked(sdk.updateAppLogLevel).mockResolvedValueOnce({
      value: 'debug',
      revision: 'revision-2',
      operationId: 'config-edit-00000001',
    });
    await renderedCatalogIds();

    const logLevel = screen.getByLabelText('Log Level');
    fireEvent.change(logLevel, { target: { value: 'debug' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText(
        'Log Level could not be saved. Your change is kept here until you retry.',
      ),
    ).toBeTruthy();
    expect((logLevel as HTMLSelectElement).value).toBe('debug');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    expect(updateConfig).not.toHaveBeenCalled();
    expect(sdk.updateAppLogLevel).toHaveBeenLastCalledWith(
      'http://station.test',
      'debug',
    );

    fireEvent.click(saveRetry());
    await waitFor(() => expect(sdk.updateAppLogLevel).toHaveBeenCalledTimes(2));
    expect(updateConfig).not.toHaveBeenCalled();
  });

  test('saves ordinary settings when Log Level fails and keeps only the Log Level draft', async () => {
    const sdk = await import('@kontourai/station-sdk/app-config');
    updateConfig.mockResolvedValueOnce(undefined);
    vi.mocked(sdk.updateAppLogLevel).mockRejectedValueOnce(
      new Error('internal route contract'),
    );
    await renderedCatalogIds();

    fireEvent.change(screen.getByLabelText('Log Level'), {
      target: { value: 'debug' },
    });
    fireEvent.change(screen.getByLabelText('Default max turns'), {
      target: { value: '201' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText(
        'Log Level could not be saved. Other settings were saved; your Log Level change is kept here until you retry.',
      ),
    ).toBeTruthy();
    expect(updateConfig).toHaveBeenCalledWith(
      expect.objectContaining({ defaultMaxTurns: 201 }),
    );
    expect(sdk.updateAppLogLevel).toHaveBeenCalledWith(
      'http://station.test',
      'debug',
    );
    expect(
      (screen.getByLabelText('Log Level') as HTMLSelectElement).value,
    ).toBe('debug');

    vi.mocked(sdk.updateAppLogLevel).mockResolvedValueOnce({
      value: 'debug',
      revision: 'revision-2',
      operationId: 'config-edit-00000001',
    });
    fireEvent.click(saveRetry());
    await waitFor(() => expect(sdk.updateAppLogLevel).toHaveBeenCalledTimes(2));
    expect(updateConfig).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  test('retries only the plain subset after Log Level saves', async () => {
    const sdk = await import('@kontourai/station-sdk/app-config');
    updateConfig.mockRejectedValueOnce(new Error('plain failure'));
    updateConfig.mockResolvedValueOnce(undefined);
    vi.mocked(sdk.updateAppLogLevel).mockResolvedValueOnce({
      value: 'debug',
      revision: 'revision-2',
      operationId: 'config-edit-00000001',
    });
    await renderedCatalogIds();

    fireEvent.change(screen.getByLabelText('Log Level'), {
      target: { value: 'debug' },
    });
    fireEvent.change(screen.getByLabelText('Default max turns'), {
      target: { value: '201' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await screen.findByText(
      /Some settings were saved. Unsaved changes are kept here/,
    );
    fireEvent.click(saveRetry());
    await waitFor(() => expect(updateConfig).toHaveBeenCalledTimes(2));
    expect(sdk.updateAppLogLevel).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  test('names both outcomes when both save requests fail', async () => {
    const sdk = await import('@kontourai/station-sdk/app-config');
    updateConfig.mockRejectedValueOnce(new Error('plain failure'));
    vi.mocked(sdk.updateAppLogLevel).mockRejectedValueOnce(
      new Error('log failure'),
    );
    await renderedCatalogIds();

    fireEvent.change(screen.getByLabelText('Log Level'), {
      target: { value: 'debug' },
    });
    fireEvent.change(screen.getByLabelText('Default max turns'), {
      target: { value: '201' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText(
        'Log Level and other settings could not be saved. Your changes are kept here until you retry.',
      ),
    ).toBeTruthy();
  });

  test('#2436: a full-access default this device may not set says why, not "retry"', async () => {
    const refusal =
      'Full access was not applied. You asked for full access, but only this Station\'s operator can allow it, for device "Laptop CLI" (154d4e68). Ask the operator to add the approval:full-access scope to it: on the Station\'s host, run: station environment access scope 154d4e68 --add approval:full-access; or in the Station desktop app on its host, open Station › Devices with access → Laptop CLI → Change access → Skip approval prompts → Apply.';
    updateConfig.mockRejectedValueOnce(
      Object.assign(new Error(refusal), {
        code: 'approval-full-access-not-granted',
      }),
    );
    await renderedCatalogIds();

    fireEvent.change(screen.getByLabelText('Default approval mode'), {
      target: { value: 'never' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const banner = await screen.findByText(
      `${refusal} Nothing in this save was stored. Choose a stricter default approval mode to save your other changes.`,
    );
    expect(banner).toBeTruthy();
    expect(updateConfig).toHaveBeenCalledWith(
      expect.objectContaining({ defaultApprovalMode: 'never' }),
    );
    expect(screen.queryByText(/until you retry/)).toBeNull();
  });

  test('prevents a second Log Level-only save while the first is pending', async () => {
    const sdk = await import('@kontourai/station-sdk/app-config');
    let release:
      | ((value: {
          value: 'debug';
          revision: string;
          operationId: string;
        }) => void)
      | undefined;
    vi.mocked(sdk.updateAppLogLevel).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await renderedCatalogIds();
    fireEvent.change(screen.getByLabelText('Log Level'), {
      target: { value: 'debug' },
    });

    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(sdk.updateAppLogLevel).toHaveBeenCalledTimes(1);
    expect(
      (screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    release?.({
      value: 'debug',
      revision: 'revision-2',
      operationId: 'config-edit-00000001',
    });
    await waitFor(() =>
      expect(screen.queryByText('Unsaved changes')).toBeNull(),
    );
  });

  test('date format validation explains invalid input and only saves valid JSON options', async () => {
    configSnapshot.config = {
      ...INITIAL_CONFIG,
      templateVariables: [{ key: 'YEAR', type: 'date', format: '' }],
    };
    updateConfig.mockResolvedValueOnce(undefined);
    await renderSettings();
    const format = screen.getByPlaceholderText('Format (optional)');
    fireEvent.change(format, { target: { value: 'YYYY-MM-DD' } });
    expect(screen.getByText(/Format for "YEAR"/)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Fix errors' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.change(format, { target: { value: '{"year":"numeric"}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(updateConfig).toHaveBeenCalledWith({
        templateVariables: [
          { key: 'YEAR', type: 'date', format: '{"year":"numeric"}' },
        ],
      }),
    );
  });

  test('clearing Region sends the clear signal and stays clear after successful readback', async () => {
    configSnapshot.config = { ...INITIAL_CONFIG, region: 'us-east-1' };
    updateConfig.mockResolvedValueOnce(undefined);
    const { applyServerSnapshot } = await renderSettings();
    const region = screen.getByLabelText('Default Region') as HTMLInputElement;
    fireEvent.change(region, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(updateConfig).toHaveBeenCalledWith({ region: null }),
    );
    await waitFor(() =>
      expect(screen.queryByText('Unsaved changes')).toBeNull(),
    );
    configSnapshot = {
      config: { ...INITIAL_CONFIG },
      dataUpdatedAt: Date.now() + 1,
    };
    await applyServerSnapshot();
    expect(region.value).toBe('');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  test('a plain-only save goes through the standard config document, not the log-level endpoint', async () => {
    const sdk = await import('@kontourai/station-sdk/app-config');
    updateConfig.mockResolvedValueOnce(undefined);
    await renderedCatalogIds();

    fireEvent.change(screen.getByLabelText('Default max turns'), {
      target: { value: '201' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(updateConfig).toHaveBeenCalledTimes(1));
    expect(updateConfig).toHaveBeenCalledWith({ defaultMaxTurns: 201 });
    expect(sdk.updateAppLogLevel).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByText('Unsaved changes')).toBeNull(),
    );
  });

  describe('Past conversations in Knowledge (knowledgeStores)', () => {
    test('renders in the Your knowledge card, off by default, and saving writes knowledgeStores', async () => {
      window.history.replaceState(
        {},
        '',
        '/settings?view=knowledge&highlight=knowledge-conversation-history',
      );
      updateConfig.mockResolvedValueOnce(undefined);
      const { container } = await renderSettings();

      const card = container.querySelector('#section-knowledge');
      if (!card) throw new Error('Missing the Your knowledge card');
      const row = card.querySelector(
        '[data-catalog-id="knowledge-conversation-history"]',
      );
      if (!(row instanceof HTMLElement))
        throw new Error('Missing the past conversations row');
      const toggle = within(row).getByRole('switch', {
        name: 'Past conversations in Knowledge',
      });
      // Nothing stored: the registry default, off.
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      // Before turning it on, a person sees without opening Details that it
      // needs a reindex and cannot be undone by turning it off.
      const visible = row.cloneNode(true) as HTMLElement;
      for (const details of visible.querySelectorAll('details'))
        details.remove();
      expect(visible.textContent).toContain(
        'Searchable after a Knowledge reindex',
      );
      expect(visible.textContent).toContain(
        'Turning it off later does not remove them',
      );

      fireEvent.click(toggle);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(updateConfig).toHaveBeenCalledTimes(1));
      expect(updateConfig).toHaveBeenCalledWith({ knowledgeStores: true });
    });

    test('shows a stored true as on and turning it off saves false', async () => {
      configSnapshot.config = { ...INITIAL_CONFIG, knowledgeStores: true };
      window.history.replaceState({}, '', '/settings?view=knowledge');
      updateConfig.mockResolvedValueOnce(undefined);
      await renderSettings();

      const toggle = screen.getByRole('switch', {
        name: 'Past conversations in Knowledge',
      });
      expect(toggle.getAttribute('aria-checked')).toBe('true');

      fireEvent.click(toggle);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(updateConfig).toHaveBeenCalledTimes(1));
      expect(updateConfig).toHaveBeenCalledWith({ knowledgeStores: false });
    });
  });

  // Private memory replaced its preview on 2026-12-24 and starts off:
  // collected memories cannot be deleted yet.
  describe('Private memory (privateMemory)', () => {
    test('renders in the Your knowledge card, off on a fresh home, and saving writes privateMemory', async () => {
      window.history.replaceState(
        {},
        '',
        '/settings?view=knowledge&highlight=private-memory',
      );
      updateConfig.mockResolvedValueOnce(undefined);
      const { container } = await renderSettings();
      const card = container.querySelector('#section-knowledge');
      if (!card) throw new Error('Missing the Your knowledge card');
      const row = card.querySelector('[data-catalog-id="private-memory"]');
      if (!(row instanceof HTMLElement))
        throw new Error('Missing the private memory row');
      const toggle = within(row).getByRole('switch', {
        name: 'Private memory',
      });
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      fireEvent.click(toggle);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(updateConfig).toHaveBeenCalledTimes(1));
      expect(updateConfig).toHaveBeenCalledWith({ privateMemory: true });
    });

    test('a home whose preview was on shows it on', async () => {
      configSnapshot.config = { ...INITIAL_CONFIG, privateMemory: true };
      window.history.replaceState({}, '', '/settings?view=knowledge');
      await renderSettings();
      expect(
        screen
          .getByRole('switch', { name: 'Private memory' })
          .getAttribute('aria-checked'),
      ).toBe('true');
    });
  });

  test('imported settings save without transferring first-run progress', async () => {
    configSnapshot.config = {
      ...INITIAL_CONFIG,
      firstRun: {
        status: 'completed',
        completedAt: '2026-10-02T00:00:00.000Z',
      },
    };
    updateConfig.mockResolvedValueOnce(undefined);
    const { container } = await renderSettings();
    const file = new File([], 'station-settings.json', {
      type: 'application/json',
    });
    Object.defineProperty(file, 'text', {
      value: async () =>
        JSON.stringify({
          version: 2,
          station: {
            firstRun: {
              status: 'skipped',
              skippedAt: '2026-10-01T00:00:00.000Z',
            },
            defaultMaxTurns: 201,
          },
        }),
    });
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });
    await waitFor(() =>
      expect(screen.getByText('Unsaved changes')).toBeDefined(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledTimes(1));
    expect(updateConfig).toHaveBeenCalledWith({ defaultMaxTurns: 201 });
    await waitFor(() =>
      expect(screen.queryByText('Unsaved changes')).toBeNull(),
    );
  });

  test('a snapshot that arrives while the form is dirty is adopted once it is clean', async () => {
    const sdk = await import('@kontourai/station-sdk/app-config');
    configSnapshot = {
      config: { ...INITIAL_CONFIG, defaultMaxTurns: 100 },
      dataUpdatedAt: 1000,
    };
    vi.mocked(sdk.updateAppLogLevel).mockRejectedValueOnce(
      new Error('unreachable'),
    );
    const { applyServerSnapshot } = await renderSettings();

    fireEvent.change(screen.getByLabelText('Log Level'), {
      target: { value: 'debug' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/Log Level could not be saved/);

    // Another client edits a key this form never touched, while the draft is
    // still pending. The snapshot must be remembered, not consumed.
    configSnapshot = {
      config: { ...INITIAL_CONFIG, defaultMaxTurns: 500 },
      dataUpdatedAt: 2000,
    };
    applyServerSnapshot();
    expect(
      (screen.getByLabelText('Log Level') as HTMLSelectElement).value,
    ).toBe('debug');
    expect(
      (screen.getByLabelText('Default max turns') as HTMLInputElement).value,
    ).toBe('100');

    vi.mocked(sdk.updateAppLogLevel).mockResolvedValueOnce({
      value: 'debug',
      revision: 'revision-2',
      operationId: 'config-edit-00000001',
    });
    fireEvent.click(saveRetry());

    await waitFor(() =>
      expect(
        (screen.getByLabelText('Default max turns') as HTMLInputElement).value,
      ).toBe('500'),
    );
    // The retry's own write is newer than that snapshot, so it survives it.
    expect(
      (screen.getByLabelText('Log Level') as HTMLSelectElement).value,
    ).toBe('debug');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  test('adopts a newer snapshot whose values equal an older one', async () => {
    const now = Date.now();
    configSnapshot = {
      config: { ...INITIAL_CONFIG, defaultMaxTurns: 100 },
      dataUpdatedAt: now - 60_000,
    };
    updateConfig.mockResolvedValueOnce(undefined);
    const { applyServerSnapshot } = await renderSettings();

    fireEvent.change(screen.getByLabelText('Default max turns'), {
      target: { value: '201' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.queryByText('Unsaved changes')).toBeNull(),
    );
    expect(
      (screen.getByLabelText('Default max turns') as HTMLInputElement).value,
    ).toBe('201');

    // Another client restores the original value. The payload is byte-identical
    // to the first snapshot, so only the fetch generation says it is new.
    configSnapshot = {
      config: { ...INITIAL_CONFIG, defaultMaxTurns: 100 },
      dataUpdatedAt: now + 60_000,
    };
    applyServerSnapshot();

    await waitFor(() =>
      expect(
        (screen.getByLabelText('Default max turns') as HTMLInputElement).value,
      ).toBe('100'),
    );
  });

  test('a save that never settles is released at the deadline with its drafts kept', async () => {
    // Keep JSDOM's rendering/focus interval alive across timer restoration.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const sdk = await import('@kontourai/station-sdk/app-config');
      const { SETTINGS_SAVE_DEADLINE_MS } = await import(
        '../views/SettingsView'
      );
      vi.mocked(sdk.updateAppLogLevel).mockImplementationOnce(
        () => new Promise(() => {}),
      );
      await renderSettings();

      fireEvent.change(screen.getByLabelText('Log Level'), {
        target: { value: 'debug' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(
        (screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DEADLINE_MS);
      });

      expect(screen.getByText(/Save timed out/)).toBeTruthy();
      expect(
        (screen.getByLabelText('Log Level') as HTMLSelectElement).value,
      ).toBe('debug');
      expect(screen.getByText('Unsaved changes')).toBeTruthy();
      expect(
        (screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test('Discard restores the partial-save baseline instead of stale config data', async () => {
    const sdk = await import('@kontourai/station-sdk/app-config');
    updateConfig.mockResolvedValueOnce(undefined);
    vi.mocked(sdk.updateAppLogLevel).mockRejectedValueOnce(
      new Error('log failure'),
    );
    await renderedCatalogIds();
    fireEvent.change(screen.getByLabelText('Log Level'), {
      target: { value: 'debug' },
    });
    fireEvent.change(screen.getByLabelText('Default max turns'), {
      target: { value: '201' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/Log Level could not be saved/);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));

    expect(
      (screen.getByLabelText('Log Level') as HTMLSelectElement).value,
    ).toBe('info');
    expect(
      (screen.getByLabelText('Default max turns') as HTMLInputElement).value,
    ).toBe('201');
  });

  // archive#3313: nothing pinned that `?view=` resolves at all. The
  // test below passes `view=system` but asserts only the `highlight`
  // behaviour, so making `?view=` a no-op left 161 tests green — and this
  // branch retires the standalone /feature-previews route in favour of a
  // redirect to `/settings?view=feature-previews`, which makes the query the
  // ONLY way to reach that surface directly.
  test('?view= narrows the page to that one section and focuses it', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    window.history.replaceState({}, '', '/settings?view=feature-previews');
    const rendered = await renderedCatalogIds();

    // Narrowed: the section the query names, and nothing else.
    expect(rendered).toEqual(['feature-previews']);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        document.getElementById('section-feature-previews'),
      ),
    );
  });

  test('an unknown ?view= falls back to the Overview and strips itself', async () => {
    window.history.replaceState({}, '', '/settings?view=not-a-section');
    const { container } = await renderSettings();
    expect(
      await screen.findByRole('region', { name: 'This device' }),
    ).toBeTruthy();
    expect(container.querySelector('#section-agent-runs')).toBeNull();
    expect(
      screen
        .getByRole('link', { name: 'Overview' })
        .getAttribute('aria-current'),
    ).toBe('location');
    expect(window.location.search).toBe('');
  });

  test('a row deep link focuses once and strips only highlight', async () => {
    stubMatchMedia();
    Element.prototype.scrollIntoView = vi.fn();
    window.history.replaceState(
      {},
      '',
      '/settings?keep=1&section=appearance&view=system&highlight=core-app-updates',
    );
    const { container } = await renderSettings();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('combobox', { name: 'Automatic server download' }),
      ),
    );
    expect(window.location.search).toBe('?keep=1&view=system');
    expect(
      container
        .querySelector('#core-app-updates')
        ?.classList.contains('settings__highlight-pulse'),
    ).toBe(true);
  });

  describe('Device hosts needs the operator and Developer tools', () => {
    const hostsSection = (container: HTMLElement) =>
      container.querySelector('#section-device-hosts');
    afterEach(() => {
      developerToolsEnabled = false;
    });

    test('is mounted for an operator whose operator read answered, with Developer tools on', async () => {
      developerToolsEnabled = true;
      window.history.replaceState({}, '', '/settings?view=device-hosts');
      const { container } = await renderSettings();
      await waitFor(() => expect(hostsSection(container)).toBeTruthy());
    });

    // The page asks for this view by name, so a section that is not mounted is
    // refused by the page's own rule, not absent because nothing selected it.
    const mountedHosts = async () => {
      window.history.replaceState({}, '', '/settings?view=device-hosts');
      const { container } = await renderSettings();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      return hostsSection(container);
    };

    test('is not mounted with Developer tools off, whatever the operator read says', async () => {
      expect(await mountedHosts()).toBeNull();
    });

    test('is not mounted when the operator read is refused (403)', async () => {
      developerToolsEnabled = true;
      pluginVisibilityRefused = true;
      expect(await mountedHosts()).toBeNull();
    });

    test('is not mounted when the operator read failed (500); the section that owns the read keeps its Retry', async () => {
      developerToolsEnabled = true;
      pluginVisibilityFailed = true;
      expect(await mountedHosts()).toBeNull();
    });

    // The same read, answered once and then refreshed into a failure in the
    // same session: the query keeps the earlier data, so the mount has to ask
    // whether the read succeeded, not whether it has data.
    test.each([
      ['refused (403)', 'forbidden'],
      ['failed (500)', 'Server error'],
    ])(
      'stops being mounted when a refresh of an answered operator read is %s',
      async (_label, message) => {
        developerToolsEnabled = true;
        window.history.replaceState({}, '', '/settings?view=device-hosts');
        const { container, applyServerSnapshot } = await renderSettings();
        await waitFor(() => expect(hostsSection(container)).toBeTruthy());

        pluginVisibilityStale = { error: new Error(message) };
        await applyServerSnapshot();

        await waitFor(() => expect(hostsSection(container)).toBeNull());
      },
    );
  });

  test('the device setup link scrolls to the row with Open device setup', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    deviceSetupScope = {
      apiBase: 'http://station.test',
      authorityKey: 'device-setup',
    };
    // Device setup is hidden for the first release unless Developer tools are on.
    developerToolsEnabled = true;
    try {
      window.history.replaceState({}, '', DEVICE_SETUP_SETTINGS_PATH);
      const { SettingsView } = await import('../views/SettingsView');
      render(
        <QueryClientProvider client={new QueryClient()}>
          <SettingsView onBack={vi.fn()} />
        </QueryClientProvider>,
      );
      const button = await screen.findByRole('button', {
        name: 'Open device setup',
      });
      const row = button.closest('#device-setup');
      expect(row).not.toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(row));
      expect(scroll.mock.instances).toContain(row);
      expect(window.location.search).toBe('?view=browser-devices');
    } finally {
      deviceSetupScope = null;
      developerToolsEnabled = false;
    }
  });

  test('the desktop-only update row deep-links and pulses when desktop', async () => {
    isDesktop = true;
    stubMatchMedia();
    Element.prototype.scrollIntoView = vi.fn();
    window.history.replaceState(
      {},
      '',
      '/settings?keep=1&view=system&highlight=desktop-app-updates',
    );
    const { SettingsView } = await import('../views/SettingsView');
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <SettingsView onBack={vi.fn()} />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        container.querySelector('#desktop-app-updates'),
      ),
    );
    expect(
      container
        .querySelector('#desktop-app-updates')
        ?.classList.contains('settings__highlight-pulse'),
    ).toBe(true);
  });

  test('the tray update destinations land on their catalog highlights through the real navigation store', async () => {
    isDesktop = true;
    stubMatchMedia();
    Element.prototype.scrollIntoView = vi.fn();
    const { trayNavigationTarget } = await import('../lib/trayNavigation');
    const { navigationStore } = await import('../contexts/navigation-store');
    const { container } = await renderSettings();

    // The tray emits closed destinations, not URLs. Drive the canonical
    // store exactly as DeferredAppOverlays' navigate does and require both
    // update rows to resolve: the desktop row is desktop-only, so this also
    // proves the desktop-platform mock shape renders it.
    for (const [destination, id] of [
      ['desktopUpdates', 'desktop-app-updates'],
      ['serverUpdates', 'core-app-updates'],
    ] as const) {
      const target = trayNavigationTarget(destination);
      expect(target?.pathname).toBe('/settings');
      navigationStore.navigate(target!.pathname, target!.params);
      await waitFor(() => {
        const target =
          destination === 'serverUpdates'
            ? screen.getByRole('combobox', {
                name: 'Automatic server download',
              })
            : container.querySelector(`#${id}`);
        expect(document.activeElement).toBe(target);
      });
      expect(
        container
          .querySelector(`#${id}`)
          ?.classList.contains('settings__highlight-pulse'),
      ).toBe(true);
    }
    await waitFor(() => expect(window.location.search).toBe('?view=system'));
  });

  test('a desktop-only row highlight outside the desktop shell strips itself with the honest reason', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    window.history.replaceState(
      {},
      '',
      '/settings?view=system&highlight=desktop-app-updates',
    );
    const { SettingsView } = await import('../views/SettingsView');
    const { container } = await render(
      <QueryClientProvider client={new QueryClient()}>
        <SettingsView onBack={vi.fn()} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(window.location.search).toBe('?view=system'));
    expect(container.querySelector('#desktop-app-updates')).toBeNull();
    expect(screen.getByText('Available in the desktop app.')).toBeTruthy();
  });

  test('repeats the same mounted leaf request and focuses its editable control', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    window.history.replaceState(
      {},
      '',
      '/settings?view=chat&highlight=chat-font-size',
    );
    const { container } = await renderSettings();

    await waitFor(() =>
      expect(document.activeElement).toBe(
        container.querySelector<HTMLInputElement>('#chatFontSize'),
      ),
    );
    window.history.pushState(
      {},
      '',
      '/settings?view=chat&highlight=chat-font-size',
    );
    fireEvent(window, new PopStateEvent('popstate'));
    await waitFor(() =>
      expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(2),
    );
    expect(window.location.search).toBe('?view=chat');
  });

  // #2144 slice 4 moved `chat-font-size` and `smooth-answer-reveal` out of
  // Appearance into the new Chat section. Their IDS did not change, so every
  // recorded link and every palette entry still names a row that exists — but
  // an old link names the wrong `view`. This is the documented soft break, and
  // what it must NOT do is strand the reader on a section the row is not in:
  // the stale view is corrected to the row's own, and the row is revealed.
  test.each([
    ['chat-font-size', '#chatFontSize'],
    ['smooth-answer-reveal', '[data-catalog-id="smooth-answer-reveal"]'],
  ])(
    'a pre-move link to ?view=appearance&highlight=%s still lands on the row',
    async (highlight, selector) => {
      window.history.replaceState(
        {},
        '',
        `/settings?view=appearance&highlight=${highlight}`,
      );
      const { container } = await renderSettings();

      await waitFor(() =>
        expect(container.querySelector(selector)).toBeTruthy(),
      );
      await waitFor(() => expect(window.location.search).toBe('?view=chat'));
      // And it is not merely that some element matched: Appearance's own rows
      // are not on screen, so the page really did move to the Chat section.
      expect(container.querySelector('#section-appearance')).toBeNull();
      expect(container.querySelector('#section-chat')).toBeTruthy();
    },
  );

  // The reverse of the case above, and not covered by it: the healing is
  // driven by the ENTRY's own section, so a link that names `chat` for a row
  // that lives in Appearance has to be corrected the other way. A fix that
  // only ever moved a reader towards `chat` — the direction #2144's move
  // went — would satisfy the pair above and fail here.
  test('a link naming ?view=chat for a row that lives in Appearance lands on Appearance', async () => {
    window.history.replaceState({}, '', '/settings?view=chat&highlight=theme');
    const { container } = await renderSettings();

    await waitFor(() =>
      expect(container.querySelector('[data-catalog-id="theme"]')).toBeTruthy(),
    );
    await waitFor(() =>
      expect(window.location.search).toBe('?view=appearance'),
    );
    expect(container.querySelector('#section-chat')).toBeNull();
    expect(container.querySelector('#section-appearance')).toBeTruthy();
  });

  // The theme and accent controls moved to the Appearance page. Their rows
  // stayed, as links there, so a recorded link and the palette's
  // `settings:theme` / `settings:accent-color` targets still reveal a row
  // rather than reporting a target that no longer exists.
  test.each([
    ['theme', 'Theme', 'Open Appearance', '/appearance'],
    [
      'accent-color',
      'Accent color',
      'Choose accent',
      '/appearance?section=accent',
    ],
  ])(
    'a recorded highlight=%s link reveals its row, which opens Appearance',
    async (highlight, title, label, path) => {
      navigateMock.mockClear();
      window.history.replaceState(
        {},
        '',
        `/settings?view=appearance&highlight=${highlight}`,
      );
      const { container } = await renderSettings();

      expect(
        await screen.findByText(`${title} revealed in Settings.`),
      ).toBeTruthy();
      const row = container.querySelector<HTMLElement>(
        `[data-catalog-id="${highlight}"]`,
      )!;
      fireEvent.click(
        within(row).getByRole('button', {
          name: label,
        }),
      );
      expect(navigateMock).toHaveBeenCalledWith(path);
    },
  );

  test.each([
    ['catppuccin', 'theme'],
    ['color theme', 'theme'],
    ['accent', 'accent-color'],
  ])('Settings search for "%s" still finds the %s row', (query, id) => {
    expect(matchingSettingsRows(query).map((entry) => entry.id)).toContain(id);
  });

  test('focuses a deep-linked editable field in the Agent runs section', async () => {
    // The `.agent-defaults__disclosure` assertion that used to close this
    // test is gone with the disclosure itself: these fields render directly
    // under the section intro, so there is nothing left to open. The focus
    // assertion is the part that was ever about the deep link.
    window.history.replaceState(
      {},
      '',
      '/settings?view=agent-runs&highlight=default-region',
    );
    const { container } = await renderSettings();

    await waitFor(() =>
      expect(document.activeElement).toBe(
        container.querySelector<HTMLInputElement>('#region'),
      ),
    );
    expect(container.querySelector('.agent-defaults__disclosure')).toBeNull();
  });

  /**
   * #2182 renamed the section id `agent-defaults` to `agent-runs`. A section
   * id is the one identity in the catalog that is allowed to move, and these
   * two tests are what makes that a decision rather than an accident: a link
   * carrying a real highlight is healed to the new section, and a link
   * carrying only the stale view is NOT — it lands on the overview, silently.
   */
  test('a deep link to the retired agent-defaults view heals when it carries a highlight', async () => {
    window.history.replaceState(
      {},
      '',
      '/settings?view=agent-defaults&highlight=default-region',
    );
    const { container } = await renderSettings();

    // The view is corrected to the section the control is in now; the
    // highlight is then consumed by the reveal, which is why it is not in
    // the final URL.
    await waitFor(() =>
      expect(window.location.search).toBe('?view=agent-runs'),
    );
    expect(container.querySelector('#section-agent-runs')).toBeTruthy();
    expect(
      screen.getByText('Default Region revealed in Settings.'),
    ).toBeTruthy();
    // The healer's other branch announces this for an unknown HIGHLIGHT, and
    // a stale VIEW must not reach it.
    expect(
      screen.queryByText('That Settings target is no longer available.'),
    ).toBeNull();
  });

  test('a bare retired view lands on the overview, which is the documented cost of renaming a section', async () => {
    window.history.replaceState({}, '', '/settings?view=agent-defaults');
    const { container } = await renderSettings();

    // The Overview, not the one section the stale link named.
    // `useSectionNavigation` also drops the unresolvable `view` from the URL
    // (it preserves any other query state), so nothing is left saying the
    // reader asked for somewhere else.
    expect(
      await screen.findByRole('region', { name: 'This device' }),
    ).toBeTruthy();
    expect(container.querySelector('#section-agent-runs')).toBeNull();
    await waitFor(() => expect(window.location.search).toBe(''));
    // No announcement: nothing failed from the reader's point of view, and
    // that silence is exactly what makes this a soft break rather than an
    // error. It is the cost of letting a section be renamed at all.
    expect(
      screen.queryByText('That Settings target is no longer available.'),
    ).toBeNull();
  });

  test('the developer-tools row explains navigation and experimental opt-ins', async () => {
    window.history.replaceState({}, '', '/settings?view=developer-tools');
    const { container } = await renderSettings();
    expect(
      container.querySelector(
        '[data-catalog-id="enable-developer-tools"] .page-row__description',
      )?.textContent,
    ).toContain('experimental feature opt-ins');
  });

  test('opens the Overview by default and switches topics without leaving Settings', async () => {
    window.history.replaceState({}, '', '/settings');
    const { container } = await renderSettings();
    expect(
      await screen.findByRole('region', { name: 'This device' }),
    ).toBeTruthy();
    expect(container.querySelector('#section-agent-runs')).toBeNull();
    expect(
      screen
        .getByRole('link', { name: 'Overview' })
        .getAttribute('aria-current'),
    ).toBe('location');
    fireEvent.click(screen.getByRole('link', { name: 'General' }));
    await waitFor(() =>
      expect(container.querySelector('#section-agent-runs')).toBeTruthy(),
    );
    expect(container.querySelector('#section-permissions')).toBeNull();
    expect(container.querySelector('#section-system')).toBeNull();
    expect(
      screen
        .getByRole('link', { name: 'General' })
        .getAttribute('aria-current'),
    ).toBe('location');
    fireEvent.click(screen.getByRole('link', { name: 'Appearance' }));
    await waitFor(() =>
      expect(container.querySelector('#section-appearance')).toBeTruthy(),
    );
    expect(window.location.pathname).toBe('/settings');
    expect(container.querySelector('#section-agent-runs')).toBeNull();
    expect(screen.queryByLabelText('Defaults for')).toBeNull();
  });

  test('finds quiet hours and text size from the names people see', async () => {
    window.history.replaceState({}, '', '/settings?view=chat');
    await renderSettings();
    const filter = screen.getByRole('searchbox', { name: 'Filter settings' });
    fireEvent.change(filter, { target: { value: 'quiet hours' } });
    expect(
      await screen.findByRole('checkbox', { name: 'Quiet hours' }),
    ).toBeTruthy();
    fireEvent.change(filter, { target: { value: 'text size' } });
    const size = screen.getByRole('radiogroup', { name: 'Text size' });
    fireEvent.click(within(size).getByRole('radio', { name: '125%' }));
    expect(setDeviceSetting).toHaveBeenCalledWith('textSize', 125);
    expect(
      screen.queryByRole('button', { name: 'Open Appearance' }),
    ).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Quiet hours' })).toBeNull();
  });

  test('filters Chat down to the matching controls and restores the full page on clear', async () => {
    settingsObservation = null;
    window.history.replaceState({}, '', '/settings?view=chat');
    await renderSettings();
    const search = screen.getByRole('searchbox', { name: 'Filter settings' });
    const costs = () =>
      screen.queryByRole('switch', { name: 'Show estimated costs' });
    expect(costs()).toBeTruthy();
    fireEvent.change(search, { target: { value: 'auto-hide chat dock' } });
    const autoHide = screen.getByRole('switch', {
      name: 'Auto-hide chat dock',
    });
    expect(costs()).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Confirmations' })).toBeNull();
    expect(
      screen.queryByRole('group', { name: 'Station chat settings' }),
    ).toBeNull();
    expect(screen.queryByText('Default chat font size')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open providers' })).toBeNull();
    fireEvent.click(autoHide);
    expect(setDeviceSetting).toHaveBeenCalledWith(
      'chatDockAutoHide',
      !deviceChatSettings.chatDockAutoHide,
    );
    fireEvent.change(search, { target: { value: 'defaultChatFontSize' } });
    expect(
      screen
        .getByRole('spinbutton', { name: 'Default chat font size' })
        .matches(':disabled'),
    ).toBe(true);
    expect(
      screen.queryByRole('switch', { name: 'Auto-hide chat dock' }),
    ).toBeNull();
    fireEvent.change(search, { target: { value: '' } });
    expect(costs()).toBeTruthy();
  });

  test.each([
    [
      'Haptic feedback',
      'Available on a mobile device with haptic feedback support.',
    ],
    ['Open last Station on launch', 'Available in the mobile app.'],
    ['Desktop app updates', 'Available in the desktop app.'],
  ])(
    'explains where to find %s when searching on the web',
    async (title, reason) => {
      window.history.replaceState({}, '', '/settings?view=chat');
      await renderSettings();
      const filter = screen.getByRole('searchbox', { name: 'Filter settings' });
      fireEvent.change(filter, { target: { value: title } });
      expect(screen.getByRole('status').textContent).toContain(reason);
      fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
      expect(document.activeElement).toBe(filter);
      expect(
        screen.getByRole('switch', { name: 'Show estimated costs' }),
      ).toBeTruthy();
    },
  );

  test('keeps the Settings filter focused while a result editor loads', async () => {
    configSnapshot = {
      config: { ...INITIAL_CONFIG, approvalGuardian: { enabled: true } },
      dataUpdatedAt: 1,
    };
    window.history.replaceState({}, '', '/settings');
    await renderSettings();
    const filter = () =>
      screen.getByRole('searchbox', { name: 'Filter settings' });
    let releaseEditor!: () => void;
    approvalGuardianEditorLoad = new Promise<void>((resolve) => {
      releaseEditor = resolve;
    });
    try {
      filter().focus();
      fireEvent.change(filter(), { target: { value: 'approval guardian' } });
      await screen.findByRole('status', {
        name: /^Loading settings (section|page)$/i,
      });
      expect(document.activeElement).toBe(filter());
    } finally {
      approvalGuardianEditorLoad = undefined;
      await act(async () => releaseEditor());
    }
    expect(
      await screen.findByRole('combobox', { name: 'Guardian mode' }),
    ).toBeTruthy();
    fireEvent.change(filter(), { target: { value: '' } });
    expect(document.activeElement).toBe(filter());
  });

  test('commits each Settings filter key before the page renders its results', async () => {
    window.history.replaceState({}, '', '/settings?view=appearance');
    await renderSettings();
    const filter = screen.getByRole('searchbox', { name: 'Filter settings' });
    // Opening a view moves focus to its section on the next frame; type
    // after it.
    await waitFor(() =>
      expect(document.activeElement?.id).toBe('section-appearance'),
    );
    filter.focus();
    for (const value of ['t', 'th', 'the', 'them', 'theme', 'them', '']) {
      renderLog.events = [];
      fireEvent.change(filter, { target: { value } });
      await act(async () => {});
      // The key's own commit comes first; the page follows it, so mounting
      // the matching sections never holds the typed character back.
      expect(renderLog.events.slice(0, 2), `after "${value}"`).toEqual([
        'commit',
        'page',
      ]);
      expect(filter).toHaveProperty('value', value);
      expect(document.activeElement, `focus after "${value}"`).toBe(filter);
    }
    expect(screen.getByRole('button', { name: 'theme' })).toBeTruthy();
  });

  test('searches across topics and restores the selected topic when cleared', async () => {
    window.history.replaceState({}, '', '/settings?view=appearance');
    const { container } = await renderSettings();
    fireEvent.change(
      screen.getByRole('searchbox', { name: 'Filter settings' }),
      { target: { value: 'defaultMaxTurns' } },
    );
    await waitFor(() =>
      expect(container.querySelector('#section-agent-runs')).toBeTruthy(),
    );
    fireEvent.change(
      screen.getByRole('searchbox', { name: 'Filter settings' }),
      { target: { value: 'nothing-matches-this-setting' } },
    );
    expect(screen.getByRole('status').textContent).toContain(
      'No settings match',
    );
    const picker = screen.getByRole('combobox', {
      name: 'Settings section',
    }) as HTMLSelectElement;
    expect(picker.selectedOptions[0]?.text).toBe('All sections');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(picker.selectedOptions[0]?.text).toBe('Appearance');
    const search = screen.getByRole('searchbox', { name: 'Filter settings' });
    expect(document.activeElement).toBe(search);
    expect(search).toHaveProperty('value', '');
    expect(container.querySelector('#section-appearance')).toBeTruthy();
    expect(container.querySelector('#section-agent-runs')).toBeNull();
  });

  test('removes an invalid highlight without disturbing route and shell query state', async () => {
    window.history.replaceState(
      {},
      '',
      '/settings?dock=true&locale=fr&view=appearance&highlight=retired-control',
    );
    const { container } = await renderSettings();

    await waitFor(() =>
      expect(container.textContent).toContain(
        'That Settings target is no longer available.',
      ),
    );
    expect(window.location.search).toBe('?dock=true&locale=fr&view=appearance');
  });

  // Both halves of the link wrong at once, which is what a bookmark from two
  // renames ago looks like. Neither correction can lean on the other here: the
  // view is not in the section vocabulary, so the resolver drops it rather
  // than opening it, and the id is not in the catalog, so there is no entry to
  // heal the view towards. The page lands on overview — not blank, not on a
  // section that does not exist — and says the target is gone.
  test('drops a retired highlight and the retired view named beside it', async () => {
    window.history.replaceState(
      {},
      '',
      '/settings?view=manage&highlight=retired-control',
    );
    const { container } = await renderSettings();

    await waitFor(() =>
      expect(container.textContent).toContain(
        'That Settings target is no longer available.',
      ),
    );
    await waitFor(() => expect(window.location.search).toBe(''));
    // Sections on screen, rather than the reader stranded on the one the
    // dead `view` named.
    expect(container.querySelector('#section-agent-runs')).toBeTruthy();
  });

  // #2144 slice 4 renamed these, and nothing asserted them — so the rename was
  // free. Each box also opens with a caption stating its rule in words
  // (`tests/settings.spec.ts` pins those); the landmark name is what a reader
  // moving by region hears WITHOUT entering the box, which is the only way to
  // tell which run of sections you are about to walk into. Two of the four
  // name something other than a storage location: `Control` is an authority
  // relationship and `Knowledge` is a topic.
  test('each scope group is a landmark named for what it holds', async () => {
    window.history.replaceState({}, '', `/settings?view=${EVERY_SECTION_VIEW}`);
    const { container } = await renderSettings();

    await waitFor(() =>
      expect(container.querySelector('.settings__scope-group')).toBeTruthy(),
    );
    const groups = [
      ...container.querySelectorAll<HTMLElement>('.settings__scope-group'),
    ];
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual([
      'This Station settings',
      'Control settings',
      'Personal and device settings',
      'Knowledge settings',
    ]);
    // Named regions, not styling wrappers: the name has to reach the
    // accessibility tree or it is decoration.
    for (const group of groups) {
      expect(
        screen.getByRole('region', {
          name: group.getAttribute('aria-label')!,
        }),
      ).toBe(group);
    }
  });

  test('does not steal focus from a person while a config-gated target mounts', async () => {
    window.history.replaceState(
      {},
      '',
      '/settings?view=chat&highlight=chat-font-size',
    );
    configSnapshot = { config: null, dataUpdatedAt: 0 };
    const { container, applyServerSnapshot } = await renderSettings();
    const person = document.createElement('input');
    document.body.append(person);
    person.focus();
    configSnapshot = { config: { ...INITIAL_CONFIG }, dataUpdatedAt: 1 };
    applyServerSnapshot();

    await waitFor(() =>
      expect(container.querySelector('#chatFontSize')).toBeTruthy(),
    );
    expect(document.activeElement).toBe(person);
    person.remove();
  });

  // The persistence behaviour `settings-save-model.test.ts` used to guard by
  // scanning SettingsView source for a call with an exact indentation. That
  // pinned formatting, not behaviour: nesting the control one level deeper
  // reddened Nightly while the call itself was untouched and correct. The
  // property is asserted here instead, where the control is really driven.
  test('the Appearance font-size control persists through device settings', async () => {
    window.history.replaceState({}, '', '/settings?view=chat');
    const { container } = await renderSettings();
    const input = await waitFor(() => {
      const found = container.querySelector<HTMLInputElement>('#chatFontSize');
      if (!found) throw new Error('font-size control never mounted');
      return found;
    });

    fireEvent.change(input, { target: { value: '18' } });

    // The number matters as much as the key: an earlier shape wrote the
    // Station-wide `defaultChatFontSize` through updateConfig instead, so a
    // device-scoped write with a parsed integer is the whole property.
    expect(setDeviceSetting).toHaveBeenCalledWith('chatFontSize', 18);
    expect(updateConfig).not.toHaveBeenCalled();
  });

  test('a cold section choice cancels its pending leaf before config mounts', async () => {
    configSnapshot = { config: null, dataUpdatedAt: 0 };
    window.history.replaceState(
      {},
      '',
      '/settings?view=system&highlight=log-level',
    );
    const { container, applyServerSnapshot } = await renderSettings();
    fireEvent.click(screen.getByRole('link', { name: 'Chat' }));
    await waitFor(() => expect(window.location.search).toBe('?view=chat'));
    configSnapshot = { config: { ...INITIAL_CONFIG }, dataUpdatedAt: 1 };
    applyServerSnapshot();

    await waitFor(() =>
      expect(container.querySelector('#chatFontSize')).toBeTruthy(),
    );
    expect(container.querySelector('#log-level')).toBeNull();
    expect(container.querySelector('.settings__highlight-pulse')).toBeNull();
  });

  test('keeps an unsaved draft through a target switch and browser Back', async () => {
    window.history.replaceState({}, '', '/settings?view=system');
    await renderSettings();
    fireEvent.change(screen.getByLabelText('Log Level'), {
      target: { value: 'debug' },
    });
    window.history.pushState(
      {},
      '',
      '/settings?view=agent-runs&highlight=default-max-turns',
    );
    fireEvent(window, new PopStateEvent('popstate'));
    await waitFor(() =>
      expect(window.location.search).toBe('?view=agent-runs'),
    );
    // Simulate the browser restoring the previous same-page history entry.
    // The Settings instance remains mounted, so its draft must remain local.
    window.history.replaceState({}, '', '/settings?view=system');
    fireEvent(window, new PopStateEvent('popstate'));
    await waitFor(() =>
      expect(
        (screen.getByLabelText('Log Level') as HTMLSelectElement).value,
      ).toBe('debug'),
    );
  });

  test('honestly consumes unavailable mobile haptics without inventing a target', async () => {
    isMobile = false;
    window.history.replaceState(
      {},
      '',
      '/settings?view=appearance&highlight=haptic-feedback',
    );
    const { container } = await renderSettings();

    await waitFor(() =>
      expect(container.textContent).toContain(
        'Available on a mobile device with haptic feedback support.',
      ),
    );
    expect(window.location.search).toBe('?view=appearance');
    expect(container.querySelector('#haptic-feedback')).toBeNull();
  });

  test('keeps unavailable mobile feedback visible while Settings is still loading', async () => {
    isMobile = false;
    configSnapshot = { config: null, dataUpdatedAt: 0 };
    window.history.replaceState(
      {},
      '',
      '/settings?view=appearance&highlight=haptic-feedback',
    );
    const { container } = await renderSettings();

    expect(
      await screen.findByText(
        'Available on a mobile device with haptic feedback support.',
      ),
    ).toBeTruthy();
    expect(container.querySelector('.settings__skeleton')).toBeTruthy();
  });

  test('keeps a cold target timeout visible while Settings is still loading', async () => {
    // Keep JSDOM's rendering/focus interval alive across timer restoration.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      configSnapshot = { config: null, dataUpdatedAt: 0 };
      window.history.replaceState(
        {},
        '',
        '/settings?view=system&highlight=log-level',
      );
      const { container } = await renderSettings();
      // Let the mounted target observer register its timeout on a real frame.
      await act(async () => {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_100);
      });

      expect(container.textContent).toContain(
        'This Settings control is not available yet. Try again or search Settings.',
      );
      expect(container.querySelector('.settings__skeleton')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  test('Advanced defers the host-status request until diagnostics or build details are opened', async () => {
    window.history.replaceState({}, '', '/settings?view=advanced');
    await renderSettings();
    expect(
      screen.getByText('Host diagnostics', { selector: 'summary' }),
    ).toBeTruthy();
    expect(
      screen.getByText('Build details', { selector: 'summary' }),
    ).toBeTruthy();
    expect(systemStatusRead).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByText('Host diagnostics', { selector: 'summary' }),
    );
    await waitFor(() => expect(systemStatusRead).toHaveBeenCalled());
  });

  test('can reveal the persistent host-runtime status row', async () => {
    window.history.replaceState(
      {},
      '',
      '/settings?view=host-runtime&highlight=host-runtime',
    );
    const { container } = await renderSettings();

    await waitFor(() =>
      expect(document.activeElement).toBe(
        container.querySelector('#host-runtime'),
      ),
    );
    expect(window.location.search).toBe('?view=host-runtime');
  });

  // The reset button used to send `updateConfig({})`: an empty body the route
  // sanitizes to an empty accepted set, so the dialog promised a factory reset
  // and the request wrote nothing. These two assert the wiring — the button
  // reaches the delta builder, and the delta reaches the write.
  describe('Reset Station settings', () => {
    test('clears the stored Station settings and nothing else', async () => {
      configProvenance = {
        terminalShell: { source: 'file' },
        systemPrompt: { source: 'file' },
        // Already the factory resolution; clearing it would change nothing.
        mcpUiHost: { source: 'default' },
        // Required: the sanitizer refuses `null` for it.
        defaultModel: { source: 'file' },
      };
      updateConfig.mockResolvedValueOnce({ data: {} });
      await renderSettings();

      fireEvent.click(
        screen.getByRole('button', { name: 'Reset Station settings' }),
      );
      // A bare string name is an exact full-string match in RTL, so this is
      // the danger button and not `Close Reset Station settings`.
      fireEvent.click(screen.getByRole('button', { name: 'Reset' }));

      await waitFor(() => expect(updateConfig).toHaveBeenCalledTimes(1));
      expect(updateConfig).toHaveBeenCalledWith({
        terminalShell: null,
        systemPrompt: null,
      });
    });

    // A required setting is outside the reset plan, so "every setting uses
    // its default" would be false while it still holds a stored value.
    test('an empty plan says only the clearable settings are at their defaults', async () => {
      configProvenance = { defaultModel: { source: 'file' } };
      await renderSettings();

      expect(
        screen.getByText(
          'Restores most Station settings to their defaults. Device settings are kept.',
        ),
      ).toBeTruthy();
      fireEvent.click(
        screen.getByRole('button', { name: 'Reset Station settings' }),
      );
      expect(
        screen.getByText(
          'Nothing to reset. The settings a reset can clear already use their defaults.',
        ),
      ).toBeTruthy();
      expect(
        (screen.getByRole('button', { name: 'Reset' }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    });

    test('is refused while the form holds an unsaved draft', async () => {
      // A reset writes what the SERVER stores; the draft is not part of it,
      // so a Save afterwards would re-store the very values just cleared.
      configProvenance = { terminalShell: { source: 'file' } };
      await renderSettings();

      fireEvent.change(screen.getByLabelText('Default max turns'), {
        target: { value: '201' },
      });
      await waitFor(() => expect(screen.getByText('Unsaved changes')));

      const reset = screen.getByRole('button', {
        name: 'Reset Station settings',
      }) as HTMLButtonElement;
      expect(reset.disabled).toBe(true);
      expect(
        screen.getByText('Save or discard your changes first.'),
      ).toBeTruthy();
      fireEvent.click(reset);
      expect(updateConfig).not.toHaveBeenCalled();
    });

    test('refuses to confirm when no Station setting is stored', async () => {
      await renderSettings();

      fireEvent.click(
        screen.getByRole('button', { name: 'Reset Station settings' }),
      );
      const confirm = screen.getByRole('button', {
        name: 'Reset',
      }) as HTMLButtonElement;
      expect(confirm.disabled).toBe(true);
      fireEvent.click(confirm);
      expect(updateConfig).not.toHaveBeenCalled();
    });
  });

  /**
   * Clearing the personal override resumes the shared Station font default.
   */
  describe('Reset Chat font size to default', () => {
    test('an account font override offers one reset action', async () => {
      deviceChatFontSize = 18;
      const { SettingsView } = await import('../views/SettingsView');
      const view = render(
        <QueryClientProvider client={new QueryClient()}>
          <AccountPreferencesContext.Provider
            value={{
              status: 'account',
              saving: false,
              retrying: false,
              waitingForConnection: false,
              error: false,
              conflict: false,
              data: { schemaVersion: 1, values: { chatFontSize: 18 } },
              save: vi.fn(),
              retry: vi.fn(),
            }}
          >
            <SettingsView onBack={vi.fn()} />
          </AccountPreferencesContext.Provider>
        </QueryClientProvider>,
      );
      const slider = await screen.findByRole('slider', {
        name: 'Chat font size',
      });
      const row = slider.closest<HTMLElement>('[data-catalog-id]')!;
      const resetActions = within(row).getAllByRole('button');
      expect(resetActions).toHaveLength(1);
      fireEvent.click(resetActions[0]!);
      expect(resetDeviceSetting).toHaveBeenCalledWith('chatFontSize');
      view.unmount();
    });

    test('is absent while this device follows the Station default', async () => {
      deviceChatFontSize = null;
      const { container } = await renderSettings();

      expect(container.querySelector('#chatFontSize')).toBeTruthy();
      expect(
        screen.queryByRole('button', {
          name: 'Reset Chat font size to default',
        }),
      ).toBeNull();
    });

    test('appears once this device has its own size, and clears it', async () => {
      deviceChatFontSize = 18;
      await renderSettings();

      const button = screen.getByRole('button', {
        name: 'Reset Chat font size to default',
      });
      fireEvent.click(button);

      // `reset`, not `setDeviceSetting(…, 14)`: writing the Station's
      // current value would pin this device to today's number and stop it
      // following a later change to the Station default.
      expect(resetDeviceSetting).toHaveBeenCalledTimes(1);
      expect(resetDeviceSetting).toHaveBeenCalledWith('chatFontSize');
      expect(setDeviceSetting).not.toHaveBeenCalled();
    });
  });

  /**
   * #585 / #2144 slice 6 item B. The chat gear panel's half of this is in
   * ChatSettingsPanel.test.tsx; this is the Settings row, and the point of
   * having both is that they write the SAME device key with the same
   * meaning rather than two controls that happen to look alike.
   */
  /**
   * #2144 slice 4. Each of these had a device-settings contract row and no
   * Settings row, so nothing on this page could change them.
   * `chatDockAutoHide` was reachable only from the in-chat gear panel (the
   * reasoning and tool-detail toggles that shared it are retired); the two
   * diff keys were
   * reachable only from `DiffPanel`'s own toolbar, which is why this file
   * covers both directions for every one of them rather than trusting the
   * other surface's test. Both directions per row, because either half alone
   * passes for a broken control: a write-only assertion passes for a row
   * that ignores what is stored, and a read-only one passes for a row that
   * writes NOTHING — or, the failure an orchestrator injection actually
   * produced here, writes its NEIGHBOUR's key, which every other test in this
   * file was blind to.
   */
  describe('Chat section device rows', () => {
    test.each([
      // label, stored value to seed, device key, value the click must write
      ['Auto-hide chat dock', 'chatDockAutoHide', true, false],
      ['Diff line wrap', 'diffWrap', true, false],
    ] as const)(
      '%s reads %s and writes it back',
      async (label, key, stored, written) => {
        deviceChatSettings = { ...deviceChatSettings, [key]: stored };
        const { unmount } = await renderSettings();

        const toggle = screen.getByRole('switch', { name: label });
        // Read direction: the control shows what is STORED, not a literal.
        expect(toggle.getAttribute('aria-checked')).toBe(String(stored));

        fireEvent.click(toggle);
        // Write direction, keyed: `toHaveBeenCalledWith` alone would pass for
        // a row writing a sibling's key with the same boolean.
        expect(setDeviceSetting.mock.calls).toEqual([[key, written]]);
        unmount();
      },
    );

    test('Diff view style reads and writes diffStyle in both directions', async () => {
      deviceChatSettings = { ...deviceChatSettings, diffStyle: 'split' };
      const { unmount } = await renderSettings();

      const select = screen.getByLabelText(
        'Diff view style',
      ) as HTMLSelectElement;
      expect(select.value).toBe('split');
      expect([...select.options].map((option) => option.value)).toEqual([
        'unified',
        'split',
      ]);

      fireEvent.change(select, { target: { value: 'unified' } });
      expect(setDeviceSetting.mock.calls).toEqual([['diffStyle', 'unified']]);
      unmount();

      setDeviceSetting.mockClear();
      deviceChatSettings = { ...deviceChatSettings, diffStyle: 'unified' };
      const second = await renderSettings();
      const reopened = screen.getByLabelText(
        'Diff view style',
      ) as HTMLSelectElement;
      expect(reopened.value).toBe('unified');
      fireEvent.change(reopened, { target: { value: 'split' } });
      expect(setDeviceSetting.mock.calls).toEqual([['diffStyle', 'split']]);
      second.unmount();
    });

    test('the two rows that moved out of Appearance render under Chat, not Appearance', async () => {
      window.history.replaceState({}, '', '/settings?view=chat');
      const { container, unmount } = await renderSettings();
      const chat = container.querySelector('#section-chat')!;
      expect(container.querySelector('#section-appearance')).toBeNull();
      for (const id of ['chat-font-size', 'smooth-answer-reveal']) {
        expect(chat.querySelector(`[data-catalog-id="${id}"]`)).toBeTruthy();
      }
      unmount();
    });
  });

  describe('Answer delivery', () => {
    test('writes smoothReveal in both directions from the Chat row', async () => {
      const { unmount } = await renderSettings();
      const select = screen.getByLabelText(
        'Answer delivery',
      ) as HTMLSelectElement;
      expect(select.value).toBe('token');

      fireEvent.change(select, { target: { value: 'smooth' } });
      expect(setDeviceSetting).toHaveBeenCalledWith(
        'featureSettings',
        expect.objectContaining({
          smoothReveal: true,
          bufferedDelivery: false,
        }),
      );

      setDeviceSetting.mockClear();
      deviceFeatureSettings = { smoothReveal: true };
      unmount();
      const second = await renderSettings();
      const reopened = screen.getByLabelText(
        'Answer delivery',
      ) as HTMLSelectElement;
      expect(reopened.value).toBe('smooth');
      fireEvent.change(reopened, { target: { value: 'token' } });
      expect(setDeviceSetting).toHaveBeenCalledWith(
        'featureSettings',
        expect.objectContaining({
          smoothReveal: false,
          bufferedDelivery: false,
        }),
      );
      second.unmount();
    });

    test('the retired mechanism-named toggle is gone', async () => {
      await renderSettings();
      expect(
        screen.queryByRole('switch', { name: 'Smooth answer reveal' }),
      ).toBeNull();
    });
  });

  /**
   * #2144 slice 6 item D. The toggle beside this row decides whether Station
   * WOULD send; this row says whether there is anywhere to send to. Both
   * answers are the host's, and the host itself is never named.
   */
  test('saving a publisher edit excludes a stale untouched Full choice after another device withdraws it', async () => {
    window.history.replaceState({}, '', '/settings?view=telemetry');
    configSnapshot = {
      config: {
        ...INITIAL_CONFIG,
        telemetryTier: { kontour: 'off', operator: 'full' },
      },
      dataUpdatedAt: 1,
    };
    await renderSettings();
    // Another device persists Off while this form still holds the old snapshot.
    let persisted = { kontour: 'off', operator: 'off' };
    updateConfig.mockImplementation(async (delta) => {
      persisted = { ...persisted, ...delta.telemetryTier };
    });
    fireEvent.change(
      screen.getByRole('combobox', { name: 'Kontour telemetry' }),
      {
        target: { value: 'lite' },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(updateConfig).toHaveBeenCalledWith({
        telemetryTier: { kontour: 'lite' },
      }),
    );
    expect(persisted).toEqual({ kontour: 'lite', operator: 'off' });
  });

  test.each([
    { label: 'Operator telemetry', publisher: 'operator' },
    { label: 'fixture telemetry', publisher: 'publisher:fixture' },
  ])(
    'viewing Privacy writes nothing; Save submits only the changed choice for $publisher',
    async ({ label, publisher }) => {
      window.history.replaceState({}, '', '/settings?view=telemetry');
      configSnapshot = {
        config: {
          ...INITIAL_CONFIG,
          telemetryTier: {
            kontour: 'off',
            operator: 'off',
            'publisher:fixture': 'off',
          },
        },
        dataUpdatedAt: 1,
      };
      await renderSettings();
      fireEvent.click(screen.getByText('Advanced', { selector: 'summary' }));
      const choice = screen.getByRole('combobox', {
        name: label,
      });
      const telemetryPosts = () =>
        vi
          .mocked(authenticatedFetch)
          .mock.calls.filter(
            ([url, init]) =>
              String(url).includes('/api/usage-telemetry/') &&
              init?.method === 'POST',
          );
      expect((choice as HTMLSelectElement).value).toBe('off');
      expect(updateConfig).not.toHaveBeenCalled();
      expect(telemetryPosts()).toEqual([]);

      fireEvent.change(choice, { target: { value: 'lite' } });
      expect(updateConfig).not.toHaveBeenCalled();
      expect(telemetryPosts()).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Save' })).toBeNull(),
      );
      expect(updateConfig.mock.calls).toEqual([
        [{ telemetryTier: { [publisher]: 'lite' } }],
      ]);
      expect(telemetryPosts()).toEqual([]);
    },
  );

  test('saving two deliberate publisher edits retains both choices', async () => {
    window.history.replaceState({}, '', '/settings?view=telemetry');
    configSnapshot = {
      config: {
        ...INITIAL_CONFIG,
        telemetryTier: { kontour: 'off', operator: 'off' },
      },
      dataUpdatedAt: 1,
    };
    await renderSettings();
    for (const name of ['Kontour telemetry', 'Operator telemetry'])
      fireEvent.change(screen.getByRole('combobox', { name }), {
        target: { value: 'lite' },
      });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(updateConfig).toHaveBeenCalledWith({
        telemetryTier: { operator: 'lite' },
      }),
    );
    expect(updateConfig).toHaveBeenCalledWith({
      telemetryTier: { kontour: 'lite' },
    });
    expect(updateConfig).toHaveBeenCalledTimes(2);
  });

  test.each([false, true])(
    'Settings stages feedback with the publisher write and skips the offer under DNT=%s',
    async (dnt) => {
      telemetryDnt = dnt;
      window.history.replaceState({}, '', '/settings?view=telemetry');
      configSnapshot = {
        config: {
          ...INITIAL_CONFIG,
          telemetryTier: { kontour: 'lite', operator: 'full' },
        },
        dataUpdatedAt: 1,
      };
      await renderSettings();
      fireEvent.change(
        screen.getByRole('combobox', { name: 'Operator telemetry' }),
        { target: { value: 'off' } },
      );
      if (dnt)
        expect(
          screen.queryByText(/(?:Why lower|Lowering) Operator/),
        ).toBeNull();
      else {
        expect(updateConfig).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Privacy' }));
      }
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(updateConfig).toHaveBeenCalledWith({
          telemetryTier: { operator: 'off' },
          ...(dnt ? {} : { telemetryFeedbackReason: 'privacy' }),
        }),
      );
    },
  );

  test('an unrelated setting failure does not prevent the publisher withdrawal', async () => {
    configSnapshot = {
      config: {
        ...INITIAL_CONFIG,
        telemetryTier: { operator: 'lite', kontour: 'off' },
      },
      dataUpdatedAt: 1,
    };
    updateConfig.mockImplementation(async (delta) => {
      if (!delta.telemetryTier)
        throw Object.assign(new Error('Full access refused.'), {
          code: 'approval-full-access-not-granted',
        });
    });
    await renderSettings();
    fireEvent.change(screen.getByLabelText('Default max turns'), {
      target: { value: '201' },
    });
    fireEvent.change(
      screen.getByRole('combobox', { name: 'Operator telemetry' }),
      { target: { value: 'off' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledTimes(2));
    expect(updateConfig.mock.calls[0][0]).toEqual({
      telemetryTier: { operator: 'off' },
    });
    expect(updateConfig.mock.calls[1][0]).toEqual({ defaultMaxTurns: 201 });
    await screen.findByText(
      /Some settings were saved. Unsaved changes are kept here./,
    );
    expect(screen.queryByText(/Nothing in this save was stored/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledTimes(3));
    expect(updateConfig.mock.calls[2][0]).toEqual({ defaultMaxTurns: 201 });
  });

  test('failed status with no saved choices keeps both built-in controls and disables Full', async () => {
    telemetryStatusFailed = true;
    window.history.replaceState({}, '', '/settings?view=telemetry');
    await renderSettings();
    expect(screen.getByText(/Couldn't load the sharing status/)).toBeTruthy();
    for (const name of ['Kontour telemetry', 'Operator telemetry']) {
      const select = screen.getByRole('combobox', { name });
      expect(
        (
          within(select).getByRole('option', {
            name: 'Detailed usage to help improve Station (unavailable)',
          }) as HTMLOptionElement
        ).disabled,
      ).toBe(true);
      expect(
        (
          within(select).getByRole('option', {
            name: "Don't share",
          }) as HTMLOptionElement
        ).disabled,
      ).toBe(false);
    }
  });

  test('a draft raise followed by Lite compares with saved Off and sends no lowering reason', async () => {
    configSnapshot = {
      config: {
        ...INITIAL_CONFIG,
        telemetryTier: { operator: 'off', kontour: 'off' },
      },
      dataUpdatedAt: 1,
    };
    await renderSettings();
    const select = screen.getByRole('combobox', { name: 'Operator telemetry' });
    fireEvent.change(select, { target: { value: 'full' } });
    fireEvent.change(select, { target: { value: 'lite' } });
    expect(screen.queryByText(/(?:Why lower|Lowering) Operator/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(updateConfig).toHaveBeenCalledWith({
        telemetryTier: { operator: 'lite' },
      }),
    );
  });

  test.each(['button', 'Escape'])(
    'cancelling a Settings reason with %s restores the draft and sends nothing',
    async (method) => {
      configSnapshot = {
        config: {
          ...INITIAL_CONFIG,
          telemetryTier: { operator: 'full', kontour: 'off' },
        },
        dataUpdatedAt: 1,
      };
      await renderSettings();
      const select = screen.getByRole('combobox', {
        name: 'Operator telemetry',
      }) as HTMLSelectElement;
      fireEvent.change(select, { target: { value: 'off' } });
      expect(select.value).toBe('off');
      const heading = screen.getByRole('heading', {
        name: "Changing sharing with Operator to “Don't share” — why? (optional)",
      });
      if (method === 'Escape') fireEvent.keyDown(heading, { key: 'Escape' });
      else fireEvent.click(screen.getByRole('button', { name: /^Cancel$/ }));
      expect(screen.queryByText(/(?:Why lower|Lowering) Operator/)).toBeNull();
      expect(select.value).toBe('full');
      expect(document.activeElement).toBe(select);
      expect(screen.queryByText('Unsaved changes')).toBeNull();
      expect(updateConfig).not.toHaveBeenCalled();
    },
  );

  test('discarding an optional reason does not attach it to an imported tier change', async () => {
    window.history.replaceState({}, '', `/settings?view=${EVERY_SECTION_VIEW}`);
    configSnapshot = {
      config: {
        ...INITIAL_CONFIG,
        telemetryTier: { operator: 'lite', kontour: 'off' },
      },
      dataUpdatedAt: 1,
    };
    const { container } = await renderSettings();
    fireEvent.change(
      screen.getByRole('combobox', { name: 'Operator telemetry' }),
      { target: { value: 'off' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Privacy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    const file = new File([], 'station-settings.json', {
      type: 'application/json',
    });
    Object.defineProperty(file, 'text', {
      value: async () =>
        JSON.stringify({
          version: 2,
          station: { telemetryTier: { operator: 'off' } },
        }),
    });
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });
    await screen.findByText('Unsaved changes');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(updateConfig).toHaveBeenCalledWith({
        telemetryTier: { operator: 'off' },
      }),
    );
  });

  test.each([
    ['combined', 200],
    ['combined', 403],
    ['kontour-only', 200],
    ['kontour-stale-sibling', 200],
    ['advanced-kontour-first', 200],
    ['advanced-operator-first', 200],
  ] as const)(
    'Settings %s Detailed binds author acknowledgement; response %s',
    async (mode, status) => {
      telemetryEndpointConfigured = true;
      telemetryAuthorDestination = 'https://kontour.test/counts';
      window.history.replaceState({}, '', '/settings?view=telemetry');
      configSnapshot = {
        config: {
          ...INITIAL_CONFIG,
          telemetryTier: {
            kontour: 'lite',
            operator: mode === 'kontour-stale-sibling' ? 'full' : 'off',
          },
        },
        dataUpdatedAt: 1,
      };
      let remoteOperator: string = 'off';
      const order: string[] = [];
      vi.mocked(authenticatedFetch).mockImplementation(async (url, init) => {
        if (String(url).endsWith('/acknowledgements')) {
          const body = JSON.parse(String(init?.body));
          order.push(body.publisher ?? 'operator');
          return new Response(null, {
            status: body.publisher === 'kontour' ? status : 200,
          });
        }
        return new Response(null, { status: 503 });
      });
      updateConfig.mockImplementation(async (patch) => {
        order.push('config');
        if (patch.telemetryTier?.operator)
          remoteOperator = patch.telemetryTier.operator;
        return {};
      });
      await renderSettings();
      if (mode === 'combined')
        fireEvent.click(
          screen.getByRole('radio', {
            name: 'Detailed usage to help improve Station',
          }),
        );
      else if (mode.startsWith('advanced-')) {
        const names =
          mode === 'advanced-kontour-first'
            ? ['Kontour telemetry', 'Operator telemetry']
            : ['Operator telemetry', 'Kontour telemetry'];
        for (const name of names)
          fireEvent.change(screen.getByRole('combobox', { name }), {
            target: { value: 'full' },
          });
      } else
        fireEvent.change(
          screen.getByRole('combobox', { name: 'Kontour telemetry' }),
          { target: { value: 'full' } },
        );
      expect(
        screen.getByRole('region', { name: "What's included" }),
      ).toBeTruthy();
      expect(order).toEqual([]);
      expect(
        screen.getByText('Changes wait until you select Save.'),
      ).toBeTruthy();
      expect(
        screen.getByText(
          "Review what's included, then select Save to confirm detailed sharing.",
        ),
      ).toBeTruthy();
      expect(
        screen.queryByText(/You can change this in Privacy & sharing/),
      ).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(authenticatedFetch).toHaveBeenCalledWith(
          'http://station.test/api/usage-telemetry/disclosure/acknowledgements',
          expect.objectContaining({
            body: JSON.stringify({
              acknowledgementProtocol: 2,
              inventoryRevision: 'settings-revision',
              publisher: 'kontour',
              destination: 'https://kontour.test/counts',
            }),
          }),
        ),
      );
      if (status === 403) {
        await screen.findByText(
          'Some settings could not be saved. Your changes are kept here until you retry.',
        );
        expect(updateConfig).not.toHaveBeenCalled();
        expect(order).toEqual(['kontour']);
      } else {
        await waitFor(() =>
          expect(updateConfig).toHaveBeenCalledWith({
            telemetryTier: { kontour: 'full' },
          }),
        );
        await waitFor(() =>
          expect(screen.queryByRole('button', { name: 'Save' })).toBeNull(),
        );
        expect(order).toEqual(
          mode === 'combined' || mode.startsWith('advanced-')
            ? ['kontour', 'operator', 'config', 'config']
            : ['kontour', 'config'],
        );
        if (mode === 'kontour-stale-sibling')
          expect(remoteOperator).toBe('off');
      }
    },
  );

  test.each([
    [200, 'lite'],
    [403, 'lite'],
    [409, 'lite'],
    [200, 'full'],
  ] as const)(
    'Settings Detailed save acknowledges the displayed revision before config; acknowledgement status %s, saved %s',
    async (status, savedTier) => {
      telemetryEndpointConfigured = false;
      window.history.replaceState({}, '', '/settings?view=telemetry');
      configSnapshot = {
        config: {
          ...INITIAL_CONFIG,
          telemetryTier: { kontour: 'lite', operator: savedTier },
        },
        dataUpdatedAt: 1,
      };
      const order: string[] = [];
      vi.mocked(authenticatedFetch).mockImplementation(async (url) => {
        if (String(url).endsWith('/acknowledgements')) {
          order.push('acknowledge');
          return new Response(null, { status });
        }
        return new Response(null, { status: 503 });
      });
      updateConfig.mockImplementation(async () => {
        order.push('config');
        return {};
      });
      await renderSettings();
      fireEvent.click(
        screen.getByRole('radio', {
          name: 'Detailed usage to help improve Station',
        }),
      );
      expect(
        screen.getByRole('region', { name: "What's included" }),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(authenticatedFetch).toHaveBeenCalledWith(
          'http://station.test/api/usage-telemetry/disclosure/acknowledgements',
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({
              acknowledgementProtocol: 2,
              inventoryRevision: 'settings-revision',
            }),
          }),
        ),
      );
      if (status === 200) {
        await waitFor(() =>
          expect(updateConfig).toHaveBeenCalledWith({
            telemetryTier: { operator: 'full' },
          }),
        );
        expect(order).toEqual(['acknowledge', 'config', 'config']);
      } else {
        await screen.findByText(
          'Some settings could not be saved. Your changes are kept here until you retry.',
        );
        expect(updateConfig).not.toHaveBeenCalled();
        expect(order).toEqual(['acknowledge']);
      }
      vi.mocked(authenticatedFetch).mockReset();
    },
  );

  test('importing Detailed from Advanced saves a latent choice without acknowledging unseen details', async () => {
    window.history.replaceState({}, '', '/settings?view=advanced');
    configSnapshot = {
      config: {
        ...INITIAL_CONFIG,
        telemetryTier: { kontour: 'lite', operator: 'lite' },
      },
      dataUpdatedAt: 1,
    };
    updateConfig.mockResolvedValue({});
    const { container } = await renderSettings();
    const file = new File([], 'sharing.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', {
      value: async () =>
        JSON.stringify({
          version: 2,
          station: { telemetryTier: { operator: 'full' } },
        }),
    });
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });
    await screen.findByText('Unsaved changes');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(updateConfig).toHaveBeenCalledWith({
        telemetryTier: { operator: 'full' },
      }),
    );
    expect(
      vi
        .mocked(authenticatedFetch)
        .mock.calls.filter(([url]) =>
          String(url).endsWith('/acknowledgements'),
        ),
    ).toHaveLength(0);
  });

  test('a changed disclosure requires another explicit Detailed choice before Settings can acknowledge it', async () => {
    telemetryEndpointConfigured = false;
    window.history.replaceState({}, '', '/settings?view=telemetry');
    configSnapshot = {
      config: {
        ...INITIAL_CONFIG,
        telemetryTier: { kontour: 'lite', operator: 'lite' },
      },
      dataUpdatedAt: 1,
    };
    updateConfig.mockResolvedValue({});
    vi.mocked(authenticatedFetch).mockImplementation(
      async (url) =>
        new Response(null, {
          status: String(url).endsWith('/acknowledgements') ? 200 : 503,
        }),
    );
    const view = await renderSettings();
    fireEvent.click(
      screen.getByRole('radio', {
        name: 'Detailed usage to help improve Station',
      }),
    );
    telemetryDisclosureRevision = 'changed-revision';
    view.applyServerSnapshot();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(
      'Sharing details changed. Choose Detailed again to review and save. Your unsaved changes are kept here.',
    );
    expect(updateConfig).not.toHaveBeenCalled();
    expect(
      vi
        .mocked(authenticatedFetch)
        .mock.calls.filter(([url]) =>
          String(url).endsWith('/acknowledgements'),
        ),
    ).toHaveLength(0);
    fireEvent.click(
      screen.getByRole('radio', {
        name: 'Detailed usage to help improve Station',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(authenticatedFetch).toHaveBeenCalledWith(
        'http://station.test/api/usage-telemetry/disclosure/acknowledgements',
        expect.objectContaining({
          body: JSON.stringify({
            acknowledgementProtocol: 2,
            inventoryRevision: 'changed-revision',
          }),
        }),
      ),
    );
    await waitFor(() =>
      expect(updateConfig).toHaveBeenCalledWith({
        telemetryTier: { operator: 'full' },
      }),
    );
  });

  /**
   * Settings offers a usage-sharing choice only once the disclosure has
   * settled successfully, because its capabilities say what this caller may
   * choose. A host that settles WITHOUT capabilities is an older host and
   * keeps every choice, as before.
   */
  describe('usage-sharing choices wait for the disclosure', () => {
    const radios = () =>
      [
        "Don't share",
        'Anonymous usage counts',
        'Detailed usage to help improve Station',
      ].map(
        (name) =>
          (screen.getByRole('radio', { name }) as HTMLInputElement).disabled,
      );

    test.each([
      {
        state: 'still loading',
        settled: false,
        isError: false,
        disabled: [true, true, true],
      },
      {
        // Nothing has ever answered. Withdrawing stays possible (the server
        // still enforces), and nothing else is offered.
        state: 'the first main read failed',
        settled: true,
        isError: true,
        readError: true,
        noData: true,
        disabled: [false, true, true],
        limit:
          "Couldn't load the sharing options. You can try turning sharing off, or try again. Retry loading",
      },
      {
        // An older host already answered without capabilities; a failed
        // background refetch keeps that answer.
        state: 'a refetch failed after an older host answered',
        settled: true,
        isError: true,
        readError: true,
        disabled: [false, false, false],
      },
      {
        state: 'a refetch failed after capabilities were reported',
        settled: true,
        isError: true,
        readError: true,
        capabilities: {
          acknowledge: false,
          recordNotice: false,
          lower: true,
          raise: false,
          defaults: { kontour: 'lite', operator: 'lite' },
        } satisfies TelemetryChoiceCapabilities,
        disabled: [false, false, true],
      },
      {
        // An older host that reports no capabilities keeps every choice even
        // when its Kontour author read fails: that read is not the main one.
        state: 'only the Kontour author read failed, on an older host',
        settled: true,
        isError: true,
        readError: false,
        disabled: [false, false, false],
      },
      {
        // The author read says nothing about what this caller may choose.
        state: 'only the Kontour author read failed',
        settled: true,
        isError: true,
        readError: false,
        capabilities: {
          acknowledge: false,
          recordNotice: false,
          lower: true,
          raise: false,
          defaults: { kontour: 'lite', operator: 'lite' },
        } satisfies TelemetryChoiceCapabilities,
        disabled: [false, false, true],
        limit:
          'This device can keep or reduce sharing. More sharing is chosen on the host computer.',
      },
      {
        state: 'settled on an older host',
        settled: true,
        isError: false,
        disabled: [false, false, false],
      },
      {
        state: 'settled for a standard device',
        settled: true,
        isError: false,
        capabilities: {
          acknowledge: false,
          recordNotice: false,
          lower: true,
          raise: false,
          defaults: { kontour: 'lite', operator: 'lite' },
        } satisfies TelemetryChoiceCapabilities,
        disabled: [false, false, true],
      },
    ] as {
      state: string;
      settled: boolean;
      isError: boolean;
      readError?: boolean;
      noData?: boolean;
      capabilities?: TelemetryChoiceCapabilities;
      disabled: boolean[];
      limit?: string;
    }[])(
      '$state',
      async ({
        settled,
        isError,
        readError = false,
        noData = false,
        capabilities,
        disabled,
        limit,
      }) => {
        // `undefined` makes the mocked state carry no data at all.
        telemetryEndpointConfigured = noData ? undefined : false;
        telemetryDisclosureSettled = settled;
        telemetryDisclosureIsError = isError;
        telemetryDisclosureReadError = readError;
        telemetryCapabilities = capabilities;
        window.history.replaceState({}, '', '/settings?view=telemetry');
        configSnapshot = {
          config: {
            ...INITIAL_CONFIG,
            telemetryTier: { kontour: 'lite', operator: 'lite' },
          },
          dataUpdatedAt: 1,
        };
        await renderSettings();
        expect(radios()).toEqual(disabled);
        if (limit)
          expect(screen.getByTestId('usage-sharing-limit').textContent).toBe(
            limit,
          );
      },
    );

    test('after a failed main read, Retry loading re-reads the disclosure', async () => {
      telemetryEndpointConfigured = undefined;
      telemetryDisclosureIsError = true;
      telemetryDisclosureReadError = true;
      window.history.replaceState({}, '', '/settings?view=telemetry');
      await renderSettings();
      invalidateQuery.mockClear();
      fireEvent.click(
        within(screen.getByTestId('usage-sharing-limit')).getByRole('button', {
          name: 'Retry loading',
        }),
      );
      expect(invalidateQuery).toHaveBeenCalledWith([
        'usage-telemetry-disclosure',
      ]);
    });
  });

  describe('Telemetry destination', () => {
    test('a failed Kontour author read alone still reports the destination', async () => {
      // `isError` also covers the author read; the destination is the main
      // read's answer, which arrived.
      telemetryDisclosureIsError = true;
      telemetryDisclosureReadError = false;
      telemetryEndpointConfigured = false;
      await renderSettings();
      expect(
        screen.getByText('No additional destination configured.'),
      ).toBeTruthy();
      expect(
        screen.queryByText(
          'Could not read whether a destination is configured.',
        ),
      ).toBeNull();
    });

    test('reports a configured destination without naming it', async () => {
      telemetryEndpointConfigured = true;
      await renderSettings();
      expect(
        screen.getByText('Additional destination configured.'),
      ).toBeTruthy();
    });

    test('reports that nothing is sent when no destination exists', async () => {
      telemetryEndpointConfigured = false;
      await renderSettings();
      expect(
        screen.getByText('No additional destination configured.'),
      ).toBeTruthy();
    });

    test('a host that did not report the field is not folded into either answer', async () => {
      telemetryEndpointConfigured = undefined;
      await renderSettings();
      expect(
        screen.getByText(
          'This Station has not reported whether a destination is configured.',
        ),
      ).toBeTruthy();
      expect(
        screen.queryByText('No additional destination configured.'),
      ).toBeNull();
    });

    test('an in-flight read claims nothing about the host', async () => {
      // Fix round 1: every fresh Settings mount starts here, and the row
      // used to state "has not reported" before the request had landed.
      telemetryDisclosureSettled = false;
      telemetryEndpointConfigured = undefined;
      const { container } = await renderSettings();

      expect(
        screen.queryByText(
          'This Station has not reported whether a destination is configured.',
        ),
      ).toBeNull();
      expect(
        screen.queryByText('No additional destination configured.'),
      ).toBeNull();
      // The row itself stays, so the catalog still enumerates it.
      expect(
        container.querySelector('[data-catalog-id="telemetry-destination"]'),
      ).toBeTruthy();
    });

    test('a failed read says the read failed, not what the host holds', async () => {
      telemetryDisclosureIsError = true;
      telemetryDisclosureReadError = true;
      telemetryEndpointConfigured = undefined;
      await renderSettings();

      expect(
        screen.getByText('Could not read whether a destination is configured.'),
      ).toBeTruthy();
      expect(
        screen.queryByText(
          'This Station has not reported whether a destination is configured.',
        ),
      ).toBeNull();
    });
  });

  /**
   * #2144 slice 6 item E. The consumer half — that ConversationHistory
   * actually skips the modal — is in ConversationHistory.test.tsx; this is
   * the control that writes it.
   */
  describe('Ask before deleting a conversation', () => {
    test('renders on by default under a Confirmations group in Chat and round-trips', async () => {
      const { container } = await renderSettings();
      // #2182 moved the group out of Appearance and into Chat. The SECTION
      // is asserted, not merely the heading's existence: a heading that
      // stayed behind in Appearance would satisfy a page-wide search while
      // the row's own `?view=` said `chat`.
      const chat = container.querySelector('#section-chat');
      expect(chat).toBeTruthy();
      expect(
        [...(chat?.querySelectorAll('.settings__group-title') ?? [])].map(
          (node) => node.textContent,
        ),
      ).toContain('Confirmations');
      expect(
        [
          ...(container
            .querySelector('#section-appearance')
            ?.querySelectorAll('.settings__group-title') ?? []),
        ].map((node) => node.textContent),
      ).not.toContain('Confirmations');
      const toggle = screen.getByRole('switch', {
        name: 'Ask before deleting a conversation',
      });
      expect(toggle.getAttribute('aria-checked')).toBe('true');
      fireEvent.click(toggle);
      expect(setDeviceSetting).toHaveBeenCalledWith(
        'confirmConversationDelete',
        false,
      );
    });
  });

  /**
   * #2144 slice 6 item F. The plan builder's own cases are in
   * settings-station-reset.test.ts; these assert the wiring — the button
   * reflects the plan, names it in the dialog, and confirming reaches the
   * device store once per listed key.
   */
  describe('Restore device defaults', () => {
    function button() {
      return screen.getByRole('button', {
        name: 'Restore device defaults',
      }) as HTMLButtonElement;
    }

    test('is refused, and says so, on a device that has changed nothing', async () => {
      deviceChatFontSize = null as unknown as number;
      await renderSettings();
      expect(button().disabled).toBe(true);
      // Scoped to what the plan computes (PREFERENCE_DEVICE_KEYS), not to
      // every setting the device holds.
      expect(
        screen.getByText(
          'Every setting you can restore here is already at its default.',
        ),
      ).toBeTruthy();
    });

    test('names exactly the changed settings and restores each one', async () => {
      // This device follows its defaults everywhere except the chat font.
      deviceChatFontSize = 20;
      await renderSettings();
      expect(button().disabled).toBe(false);

      fireEvent.click(button());
      const dialog = screen.getByText(/This restores 1 setting on this device/);
      expect(dialog.textContent).toContain('Chat font size');
      // Not a list of everything: a plan that over-reported would promise to
      // undo choices nobody made.
      expect(dialog.textContent).not.toContain('Theme');
      expect(dialog.textContent).not.toContain('Chat dock height');

      fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
      // One envelope write for the whole plan, not one per key.
      expect(resetDeviceSettings.mock.calls).toEqual([[['chatFontSize']]]);
    });

    test('a multi-setting plan reads as plural in the dialog', async () => {
      deviceChatFontSize = 20;
      deviceFeatureSettings = {
        ...DEFAULT_DEVICE_FEATURE_SETTINGS,
        mobilePairingEnabled: true,
      };
      await renderSettings();

      fireEvent.click(button());
      const dialog = screen.getByText(
        /This restores 2 settings on this device to their defaults/,
      );
      // The composite names the member a reader would not expect it to
      // restore.
      expect(dialog.textContent).toContain(
        'Features, including notification sounds',
      );
    });

    test('cancelling restores nothing', async () => {
      deviceChatFontSize = 20;
      await renderSettings();
      fireEvent.click(button());
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(resetDeviceSettings).not.toHaveBeenCalled();
    });
  });

  /**
   * #2144 slice 3 — the project scope selector and the override draft it
   * owns. `defaultWorkspaceIsolation` is the exercised row because it is the
   * one overridable key that renders through the generic registry row; the
   * setting-key-to-record-field mapping the other two need is proven in
   * `project-override-draft.test.ts`, which is where that rule lives.
   */
  describe('project scope', () => {
    const WORKSPACE_ROW = 'New chat workspace';

    function selectAtlas() {
      fireEvent.change(screen.getByLabelText('Defaults for'), {
        target: { value: 'atlas' },
      });
    }

    test('choosing a project model edits only that project and preserves its provider', async () => {
      exerciseModelSelection = true;
      configSnapshot.config = {
        ...INITIAL_CONFIG,
        defaultModel: 'station-model',
        defaultLLMProvider: 'station-connection',
      };
      projectRecord = {
        slug: 'atlas',
        defaultModel: 'project-model',
        defaultProviderId: 'project-connection',
      };
      modelConnections = [
        {
          id: 'project-connection',
          kind: 'model',
          type: 'openai',
          name: 'Project connection',
          enabled: true,
          status: 'ready',
          capabilities: ['llm'],
          prerequisites: [],
          config: {
            modelOptions: [
              {
                id: 'project-model',
                name: 'Project model',
                originalId: 'project-model',
              },
            ],
          },
        },
      ];
      await renderSettings();
      selectAtlas();
      const model = screen.getByPlaceholderText('Select a model…');
      fireEvent.focus(model);
      fireEvent.change(model, { target: { value: 'new-project-model' } });
      fireEvent.mouseDown(screen.getByText('Use “new-project-model”'));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(
          updateProjectAsync.mock.calls.length + updateConfig.mock.calls.length,
        ).toBe(1),
      );
      expect(updateConfig).not.toHaveBeenCalled();
      expect(updateProjectAsync).toHaveBeenCalledWith({
        slug: 'atlas',
        defaultModel: 'new-project-model',
      });
      expect(updateConfig).not.toHaveBeenCalled();
      expect(updateAppLogLevel).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(screen.queryByText('Unsaved changes')).toBeNull(),
      );
      fireEvent.change(screen.getByLabelText('Defaults for'), {
        target: { value: '' },
      });
      expect(
        (screen.getByPlaceholderText('Select a model…') as HTMLInputElement)
          .value,
      ).toBe('station-model');
    });

    test('changing the selector with a dirty Station draft asks before discarding', async () => {
      configSnapshot = {
        config: { ...INITIAL_CONFIG, registryUrl: 'https://one.test' },
        dataUpdatedAt: 1,
      };
      await renderSettings();

      const registry = screen.getByLabelText('Registry URL');
      fireEvent.change(registry, { target: { value: 'https://two.test' } });
      expect(screen.getByText('Unsaved changes')).toBeTruthy();

      selectAtlas();
      // The selector is a LOCAL state change, so it arbitrates through the
      // guard's explicit callback rather than the navigation store.
      expect(screen.getByText('Unsaved Changes')).toBeTruthy();
      expect(
        (screen.getByLabelText('Defaults for') as HTMLSelectElement).value,
      ).toBe('');

      // The page's save pill also offers "Discard"; this one is the modal's.
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', {
          name: 'Discard',
        }),
      );
      await waitFor(() =>
        expect(
          (screen.getByLabelText('Defaults for') as HTMLSelectElement).value,
        ).toBe('atlas'),
      );
      expect((registry as HTMLInputElement).value).toBe('https://one.test');
    });

    test('an overridden row reads the project’s value and says the project owns it', async () => {
      configSnapshot = {
        config: { ...INITIAL_CONFIG, defaultWorkspaceIsolation: 'shared' },
        dataUpdatedAt: 1,
      };
      projectRecord = { slug: 'atlas', defaultWorkspaceIsolation: 'worktree' };
      projectProvenance = {
        defaultWorkspaceIsolation: { source: 'file', scope: 'project' },
        registryUrl: { source: 'file', scope: 'station' },
      };
      await renderSettings();

      const workspace = screen.getByLabelText(
        WORKSPACE_ROW,
      ) as HTMLSelectElement;
      expect(workspace.value).toBe('shared');

      selectAtlas();

      await waitFor(() => expect(workspace.value).toBe('worktree'));
      const row = workspace.closest('.page-row')!;
      expect(row.querySelector('.setting-row-status')!.textContent).toContain(
        'Project',
      );
      // #2144 slice 7: a plain Station row inside the box captioned "Saved
      // to this Station" prints NO scope chip — the caption said it once for
      // the whole box. The project-overridden row above still says Project,
      // because that IS a difference from the caption.
      const stationRow = screen
        .getByLabelText('Registry URL')
        .closest('.page-row')!;
      expect(
        stationRow.querySelector('.setting-row-status')!.textContent,
      ).not.toContain('Station');
    });

    test('an override edit saves to the project, not to the Station config', async () => {
      configSnapshot = {
        config: { ...INITIAL_CONFIG, defaultWorkspaceIsolation: 'shared' },
        dataUpdatedAt: 1,
      };
      projectRecord = { slug: 'atlas' };
      projectProvenance = {};
      await renderSettings();

      selectAtlas();
      fireEvent.change(screen.getByLabelText(WORKSPACE_ROW), {
        target: { value: 'worktree' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(updateProjectAsync).toHaveBeenCalledTimes(1));
      expect(updateProjectAsync).toHaveBeenCalledWith({
        slug: 'atlas',
        defaultWorkspaceIsolation: 'worktree',
      });
      // The Station document is untouched: the edit was the project's.
      expect(updateConfig).not.toHaveBeenCalled();
    });

    test('reset to inherited sends null, which is what drops the override', async () => {
      configSnapshot = {
        config: { ...INITIAL_CONFIG, defaultWorkspaceIsolation: 'shared' },
        dataUpdatedAt: 1,
      };
      projectRecord = { slug: 'atlas', defaultWorkspaceIsolation: 'worktree' };
      projectProvenance = {
        defaultWorkspaceIsolation: { source: 'file', scope: 'project' },
      };
      await renderSettings();

      selectAtlas();
      const resets = await screen.findAllByRole('button', {
        name: 'Reset to inherited',
      });
      expect(resets).toHaveLength(1);
      fireEvent.click(resets[0]);
      // Pending, not applied: the row falls back to the Station value and the
      // save pill arms.
      await waitFor(() =>
        expect(
          (screen.getByLabelText(WORKSPACE_ROW) as HTMLSelectElement).value,
        ).toBe('shared'),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(updateProjectAsync).toHaveBeenCalledTimes(1));
      expect(updateProjectAsync).toHaveBeenCalledWith({
        slug: 'atlas',
        defaultWorkspaceIsolation: null,
      });
    });

    test('a Station reset never offers a project override as a stored Station value', async () => {
      // The Station stores NOTHING for the workspace key; the project
      // overrides it. A scoped provenance read reports that override as
      // `{ source: 'file' }` for the same key, so a reset plan built from it
      // would list a Station setting nobody stored and send `null` for it to
      // the Station document.
      configSnapshot = { config: { ...INITIAL_CONFIG }, dataUpdatedAt: 1 };
      configProvenance = { terminalShell: { source: 'file' } };
      projectProvenance = {
        terminalShell: { source: 'file', scope: 'station' },
        defaultWorkspaceIsolation: { source: 'file', scope: 'project' },
      };
      projectRecord = { slug: 'atlas', defaultWorkspaceIsolation: 'worktree' };
      updateConfig.mockResolvedValueOnce({ data: {} });
      await renderSettings();

      selectAtlas();
      await waitFor(() =>
        expect(
          (screen.getByLabelText(WORKSPACE_ROW) as HTMLSelectElement).value,
        ).toBe('worktree'),
      );

      fireEvent.click(
        screen.getByRole('button', { name: 'Reset Station settings' }),
      );
      const dialog = screen.getByRole('alertdialog');
      expect(dialog.textContent).not.toContain(WORKSPACE_ROW);
      fireEvent.click(screen.getByRole('button', { name: 'Reset' }));

      await waitFor(() => expect(updateConfig).toHaveBeenCalledTimes(1));
      expect(updateConfig).toHaveBeenCalledWith({ terminalShell: null });
    });

    test('Discard clears the project draft as well as the Station draft', async () => {
      configSnapshot = {
        config: { ...INITIAL_CONFIG, defaultWorkspaceIsolation: 'shared' },
        dataUpdatedAt: 1,
      };
      projectRecord = { slug: 'atlas', defaultWorkspaceIsolation: 'worktree' };
      projectProvenance = {
        defaultWorkspaceIsolation: { source: 'file', scope: 'project' },
      };
      await renderSettings();

      selectAtlas();
      const workspace = screen.getByLabelText(
        WORKSPACE_ROW,
      ) as HTMLSelectElement;
      await waitFor(() => expect(workspace.value).toBe('worktree'));

      // One edit per draft, so each half has its own witness.
      fireEvent.change(workspace, { target: { value: 'shared' } });
      const registry = screen.getByLabelText(
        'Registry URL',
      ) as HTMLInputElement;
      fireEvent.change(registry, { target: { value: 'https://two.test' } });
      expect(screen.getByText('Unsaved changes')).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));

      // The project row is back to its SAVED override and the Station row is
      // back to `savedConfig`; the pill going means BOTH drafts are empty,
      // not merely that one of them is.
      await waitFor(() => expect(workspace.value).toBe('worktree'));
      expect(registry.value).toBe('');
      expect(screen.queryByText('Unsaved changes')).toBeNull();
    });

    test('a refused project write keeps its draft while the Station write still lands', async () => {
      configSnapshot = {
        config: { ...INITIAL_CONFIG, defaultWorkspaceIsolation: 'shared' },
        dataUpdatedAt: 1,
      };
      projectRecord = { slug: 'atlas' };
      updateConfig.mockResolvedValueOnce({ data: {} });
      updateProjectAsync.mockRejectedValueOnce(
        new Error('project write failed'),
      );
      await renderSettings();

      selectAtlas();
      fireEvent.change(screen.getByLabelText(WORKSPACE_ROW), {
        target: { value: 'worktree' },
      });
      fireEvent.change(screen.getByLabelText('Registry URL'), {
        target: { value: 'https://two.test' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() =>
        expect(
          screen.getByText(
            "This project's overrides could not be saved. Your changes to them are kept here until you retry.",
          ),
        ).toBeTruthy(),
      );
      // The Station document was written; only the project's was refused.
      expect(updateConfig).toHaveBeenCalledWith({
        registryUrl: 'https://two.test',
      });
      // And the refused edit is still here to retry, not silently dropped.
      expect(
        (screen.getByLabelText(WORKSPACE_ROW) as HTMLSelectElement).value,
      ).toBe('worktree');
      expect(screen.getByText('Unsaved changes')).toBeTruthy();
    });

    test('reset to inherited disappears once the draft already resets the key', async () => {
      configSnapshot = {
        config: { ...INITIAL_CONFIG, defaultWorkspaceIsolation: 'shared' },
        dataUpdatedAt: 1,
      };
      projectRecord = { slug: 'atlas', defaultWorkspaceIsolation: 'worktree' };
      projectProvenance = {
        defaultWorkspaceIsolation: { source: 'file', scope: 'project' },
      };
      await renderSettings();

      selectAtlas();
      const reset = await screen.findByRole('button', {
        name: 'Reset to inherited',
      });
      fireEvent.click(reset);

      // The row already shows the inherited value; a second click would write
      // the same `null` again and report an action with no work to do.
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Reset to inherited' }),
        ).toBeNull(),
      );
    });

    test('an unsettled project read never becomes "this project overrides nothing"', async () => {
      configSnapshot = {
        config: { ...INITIAL_CONFIG, defaultWorkspaceIsolation: 'shared' },
        dataUpdatedAt: 1,
      };
      // The record has not arrived. `savedOverrides` is derived from it, so
      // writing now would compare a real draft against an empty baseline.
      projectRecord = undefined;
      await renderSettings();

      selectAtlas();
      fireEvent.change(screen.getByLabelText(WORKSPACE_ROW), {
        target: { value: 'worktree' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(screen.queryByText('Saving…')).toBeNull());
      expect(updateProjectAsync).not.toHaveBeenCalled();
    });

    test('the saved Project value survives a stalled refresh until a newer read arrives', async () => {
      configSnapshot = {
        config: { ...INITIAL_CONFIG, defaultWorkspaceIsolation: 'shared' },
        dataUpdatedAt: 1,
      };
      projectRecord = { slug: 'atlas', id: 'atlas-id' };
      updateProjectAsync.mockResolvedValueOnce({
        ...projectRecord,
        defaultWorkspaceIsolation: 'worktree',
      });
      const { applyServerSnapshot } = await renderSettings();

      selectAtlas();
      const workspace = screen.getByLabelText(
        WORKSPACE_ROW,
      ) as HTMLSelectElement;
      expect(workspace.value).toBe('shared');
      fireEvent.change(workspace, { target: { value: 'worktree' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(updateProjectAsync).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(screen.queryByText('Unsaved changes')).toBeNull(),
      );
      expect(workspace.value).toBe('worktree');
      fireEvent.change(workspace, { target: { value: 'shared' } });
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      expect(workspace.value).toBe('worktree');

      // A later read can confirm the original value with structural sharing.
      projectReadAt++;
      applyServerSnapshot();
      expect(workspace.value).toBe('shared');
    });

    test('an edit made during a Project save can still be discarded to the confirmed value', async () => {
      configSnapshot = {
        config: { ...INITIAL_CONFIG, defaultWorkspaceIsolation: 'shared' },
        dataUpdatedAt: 1,
      };
      projectRecord = { slug: 'atlas', id: 'atlas-id' };
      let finishSave!: () => void;
      const save = new Promise<void>((resolve) => {
        finishSave = resolve;
      });
      updateProjectAsync.mockImplementationOnce(async () => {
        await save;
        return { ...projectRecord, defaultWorkspaceIsolation: 'worktree' };
      });
      await renderSettings();
      selectAtlas();
      const workspace = screen.getByLabelText(
        WORKSPACE_ROW,
      ) as HTMLSelectElement;
      fireEvent.change(workspace, { target: { value: 'worktree' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(updateProjectAsync).toHaveBeenCalledTimes(1));
      const scope = screen.getByLabelText('Defaults for');
      const discard = () => screen.getByRole('button', { name: 'Discard' });
      expect(scope.matches(':disabled')).toBe(true);
      expect(discard().matches(':disabled')).toBe(true);
      fireEvent.change(workspace, { target: { value: 'shared' } });
      await act(async () => {
        finishSave();
        await save;
      });
      expect(workspace.value).toBe('shared');
      expect(scope.matches(':disabled')).toBe(false);
      expect(discard().matches(':disabled')).toBe(false);
      fireEvent.click(discard());
      expect(workspace.value).toBe('worktree');
    });

    test('a clean override draft issues no project write, however dirty the Station draft is', async () => {
      configSnapshot = {
        config: { ...INITIAL_CONFIG, registryUrl: 'https://one.test' },
        dataUpdatedAt: 1,
      };
      // Settled, and carrying a real override — so "nothing was sent" cannot
      // be explained by an unread record or by there being nothing to send.
      projectRecord = { slug: 'atlas', defaultWorkspaceIsolation: 'worktree' };
      projectProvenance = {
        defaultWorkspaceIsolation: { source: 'file', scope: 'project' },
      };
      updateConfig.mockResolvedValueOnce({ data: {} });
      await renderSettings();

      selectAtlas();
      const workspace = screen.getByLabelText(
        WORKSPACE_ROW,
      ) as HTMLSelectElement;
      await waitFor(() => expect(workspace.value).toBe('worktree'));

      // Touched and put BACK. An untouched row would make "no project write"
      // true by construction; this reaches the delta's equality
      // normalisation, which is the thing that has to hold.
      fireEvent.change(workspace, { target: { value: 'shared' } });
      expect(screen.getByText('Unsaved changes')).toBeTruthy();
      fireEvent.change(workspace, { target: { value: 'worktree' } });

      fireEvent.change(screen.getByLabelText('Registry URL'), {
        target: { value: 'https://two.test' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(updateConfig).toHaveBeenCalledTimes(1));
      expect(updateConfig).toHaveBeenCalledWith({
        registryUrl: 'https://two.test',
      });
      // Re-writing an unchanged override would restate the project's values
      // on every unrelated Station save.
      expect(updateProjectAsync).not.toHaveBeenCalled();
    });

    test('an unsaved override makes the row’s source explanation say so', async () => {
      // The whole path, once: SettingsView derives the pending map,
      // StationConfigSection routes it per key, registry-row hands it to the
      // status strip, and the lazily-loaded layer list withholds its "in
      // effect" claim. Every layer of that is unit-tested; nothing else
      // proves they are actually wired to each other.
      configSnapshot = {
        config: { ...INITIAL_CONFIG, defaultWorkspaceIsolation: 'shared' },
        dataUpdatedAt: 1,
      };
      projectRecord = { slug: 'atlas', defaultWorkspaceIsolation: 'worktree' };
      projectProvenance = {
        defaultWorkspaceIsolation: { source: 'file', scope: 'project' },
      };
      await renderSettings();
      await waitFor(() =>
        expect(document.activeElement?.id).toBe(
          `section-${EVERY_SECTION_VIEW}`,
        ),
      );

      selectAtlas();
      const workspace = screen.getByLabelText(
        WORKSPACE_ROW,
      ) as HTMLSelectElement;
      await waitFor(() => expect(workspace.value).toBe('worktree'));

      const trigger = within(workspace.closest('.page-row')!).getByRole(
        'button',
        { name: `Where ${WORKSPACE_ROW} comes from` },
      );

      const closeSources = async () => {
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(trigger));
      };
      const historyLength = window.history.length;
      // Saved state first: the project layer is claimed as in effect.
      trigger.focus();
      fireEvent.click(trigger);
      expect(await screen.findByText('in effect')).toBeTruthy();
      expect(window.history.length).toBe(historyLength);
      await closeSources();

      fireEvent.change(workspace, { target: { value: 'shared' } });
      trigger.focus();
      fireEvent.click(trigger);
      expect(
        await screen.findByText(
          'Unsaved change: the layers above describe what is saved.',
        ),
      ).toBeTruthy();
      expect(screen.queryByText('in effect')).toBeNull();
      await closeSources();
    });
  });

  test('System links focus the labeled row without selecting an account, restore or reset action', async () => {
    for (const target of [
      'local-accounts',
      'backup-restore',
      'reset-defaults',
    ] as const) {
      window.history.replaceState(
        {},
        '',
        `/settings?view=system&highlight=${target}`,
      );
      const { container, unmount } = await renderSettings();
      const row = container.querySelector<HTMLElement>(`#${target}`)!;
      await waitFor(() => expect(document.activeElement).toBe(row));
      expect(row.querySelector('input[type="file"]')).not.toBe(
        document.activeElement,
      );
      expect(row.querySelector('button')).not.toBe(document.activeElement);
      unmount();
    }
  });
  test('the Chat settings page opens reply signature customization with the preview enabled', async () => {
    window.history.replaceState(
      {},
      '',
      '/settings?view=chat&highlight=reply-signature',
    );
    const regular = await renderSettings();
    expect(screen.queryByRole('button', { name: 'Customize' })).toBeNull();
    regular.unmount();

    await renderSettings(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Customize' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Reply signature',
    });
    expect(
      within(dialog).getByRole('switch', { name: 'Duration' }),
    ).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Close reply signature' }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Reply signature' }),
      ).toBeNull(),
    );
  });
});
