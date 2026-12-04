import {
  type EngineConnectionId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import {
  appHomeActive,
  sanitizeConnectionConfigHome,
} from '@kontourai/station-contracts/connection';
import type {
  CredentialProfile,
  CredentialProfileApplicationProjection,
} from '@kontourai/station-contracts/connection-recovery';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type {
  AgentConnectionView as AgentConnectionViewData,
  ConnectionConfig,
} from '@kontourai/station-contracts/tool';
import {
  useAgentConnectionCatalogQuery,
  useAgentConnectionQuery,
  useAppHomeProfileQuery,
  useApplyCredentialProfileMutation,
  useClearAppHomeProfileMutation,
  useCredentialRecoveryQuery,
  useDeleteACPConnectionMutation,
  useDeleteAgentConnectionMutation,
  useDeleteCredentialProfileMutation,
  useEngineConnectionsQuery,
  useImportAppHomeSnapshotMutation,
  useImportCredentialProfileSnapshotMutation,
  useReconnectACPConnectionMutation,
  useSaveAgentConnectionMutation,
  useSetCredentialProfileEnrollmentMutation,
  useSetCredentialRecoveryAutomaticPolicyMutation,
  useSkillsQuery,
  useSmokeAgentConnectionMutation,
  useTestAgentConnectionMutation,
  useUpsertCredentialProfileMutation,
} from '@kontourai/station-sdk';
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ActionOverflowMenu } from '../components/ActionOverflowMenu';
import { ACPConnectionDetailsField } from '../components/acp-connections/ACPConnectionDetailsField';
import { ConnectionIcon } from '../components/acp-connections/ConnectionIcon';
import { EngineStationTools } from '../components/acp-connections/EngineStationTools';
import { ACP_SLOW_LABEL } from '../components/acp-connections/utils';
import { Checkbox } from '../components/Checkbox';
import { ConnectionReadinessNotice } from '../components/connections/ConnectionReadinessNotice';
import { DetailHeader } from '../components/DetailHeader';
import { EngineInstallTerminal } from '../components/engine-install/EngineInstallTerminal';
import { NativeEngineInstall } from '../components/engine-install/NativeEngineInstall';
import { PublicRegistryUpdateNotice } from '../components/engine-install/PublicRegistry';
import { EngineSignInPanel } from '../components/engine-sign-in/EngineSignInPanel';
import { BrandIcon } from '../components/icons/BrandIcon';
import {
  ManagedEngineNotice,
  managedEngineFact,
  managedEnvironmentLocked,
} from '../components/ManagedEngineNotice';
import { ConfirmModal } from '../components/modals/ConfirmModal';
import { resourceRow } from '../components/resource-hub/resource-row';
import { SplitPaneLayout } from '../components/SplitPaneLayout';
import { CONNECTIONS_ENGINES_PANE_ID } from '../components/split-pane-metrics';
import {
  describeReadFailure,
  Empty,
  ErrorState,
  SkeletonBlock,
} from '../components/state';
import {
  type ACPConnectionInfo,
  useACPConnectionRegistry,
  useACPConnections,
  useUnregisteredACPConnections,
} from '../hooks/useACPConnections';
import { useDevicePresentation } from '../hooks/useDevicePresentation';
import { useManagedEngineStateFor } from '../hooks/useManagedEngines';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import type { AgentSummary, NavigationView } from '../types';
import {
  capabilityLabel,
  connectionEngineId,
  connectionStatusLabel,
  prerequisiteCategoryLabel,
  prerequisiteChip,
  runtimeCatalogSourceLabel,
  runtimeCatalogSourceSentence,
  runtimeCatalogVisibleModels,
} from '../utils/execution';
import { formatBytes } from '../utils/formatBytes';
import { modelOptionLabel } from '../utils/modelCapabilities';
import { describeStationFailure } from '../utils/stationFailure';
import { CredentialProfileEnrolment } from './CredentialProfileEnrolment';
import { CredentialProfileAccess } from './CredentialProfileLoginProfiles';
import {
  deriveConnectionHealth,
  engineHealthInput,
} from './connections-hub/connection-health';
import { EngineAccountOverview } from './EngineAccountOverview';
import { EngineAddFlow, type NotConnectedEngine } from './EngineAddFlow';
import { EngineProxySettings } from './EngineProxySettings';
import { NotConnectedEngineDetail } from './NotConnectedEngineDetail';
import { blockingPrerequisite } from './provider-settings/providerCatalog';
import './PluginManagementView.css';
import './page-layout.css';
import './editor-layout.css';

interface AgentConnectionViewProps {
  selectedRuntimeId?: EngineConnectionId | string;
  /**
   * With the add route: the catalogue entry to open on its confirm step
   * (`/customize/engines/new/<id>`; `custom` opens the custom form).
   */
  addChoiceId?: string;
  /** Agents, for an engine's connection details. */
  agents?: AgentSummary[];
  onNavigate: (view: NavigationView) => void;
}

/**
 * Whether this Station has ADDED an engine, as opposed to merely supporting it
 * (archive#3981).
 *
 * `available` means "supported here, but not yet added or usable"
 * (`AgentConnectionView['setup']`), so the configured list is right to omit
 * it — but it is then the ONLY thing the Add catalogue can usefully offer.
 * Both derivations ask this one question so they cannot disagree: Add used to
 * subtract every id in the inventory, which removed the very rows the list had
 * just dropped. A detected engine was then absent from BOTH surfaces, and the
 * emptied catalogue asserted "Every supported provider is already listed" —
 * the opposite of what the reader could see beside it, with no path left to
 * persist the engine at all.
 *
 * Module scope, not a component body: it closes over nothing, and as a
 * per-render arrow it destabilised the two memos that read it.
 */
function isAddedEngine(connection: AgentConnectionViewData): boolean {
  return connection.setup?.state !== 'available';
}

export function AgentConnectionView({
  selectedRuntimeId,
  addChoiceId,
  agents = [],
  onNavigate,
}: AgentConnectionViewProps) {
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<AgentConnectionViewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * The section frame owns this section's single add action (design P3), and
   * it navigates to `/customize/engines/new` rather than reaching into this
   * component's state. `new` is not a connection id: it selects nothing, and
   * opens the add flow in the detail pane.
   */
  const isAddRoute = selectedRuntimeId === 'new';
  // A repair started on a not-connected engine keeps its page until Done,
  // even once the engine connects and leaves the not-connected list.
  const [repair, setRepair] = useState<{
    engine: NotConnectedEngine;
    mode: 'recheck' | 'edit';
  } | null>(null);

  const {
    data: runtimes = [],
    isLoading,
    error: runtimesError,
    refetch: refetchRuntimes,
  } = useEngineConnectionsQuery() as {
    data?: AgentConnectionViewData[];
    isLoading?: boolean;
    error?: unknown;
    refetch: () => unknown;
  };
  const {
    data: catalog = [],
    isPending: catalogPending,
    error: catalogError,
    refetch: refetchCatalog,
  } = useAgentConnectionCatalogQuery();
  // The merged Add-engine catalogue's second population (#592 slice 2):
  // registry entries not yet installed as a connection. `installed` already
  // reflects a configured connection.
  const {
    data: acpRegistryEntries = [],
    isPending: registryPending,
    error: registryError,
    refetch: refetchRegistry,
  } = useACPConnectionRegistry();
  const availableCommandEntries = useMemo(
    () => acpRegistryEntries.filter((entry) => !entry.installed),
    [acpRegistryEntries],
  );
  // Saved connections whose engine never registered (a failed first add).
  // Listed for repair here and in Add; never counted as engines Station has
  // (station#1548). Only a connection no catalogue entry names is custom.
  const { data: unregistered = [], isPending: unregisteredPending } =
    useUnregisteredACPConnections() as {
      data?: ACPConnectionInfo[];
      isPending: boolean;
    };
  const notConnected = useMemo<NotConnectedEngine[]>(
    () =>
      unregistered.map((connection) => ({
        connection,
        custom: !acpRegistryEntries.some(
          (entry) => entry.id === (connection.registryId ?? connection.id),
        ),
      })),
    [unregistered, acpRegistryEntries],
  );

  const selectedEngineConnectionId =
    selectedRuntimeId && !isAddRoute
      ? engineConnectionId(selectedRuntimeId)
      : undefined;
  // A saved engine that never connected has no runtime record to read (its
  // read is a 404): it is shown from the not-connected list instead.
  const selectedNeverConnected = notConnected.some(
    (engine) => engine.connection.id === selectedEngineConnectionId,
  );
  const { data: runtime } = useAgentConnectionQuery(
    selectedEngineConnectionId,
    {
      enabled:
        !!selectedEngineConnectionId &&
        !unregisteredPending &&
        !selectedNeverConnected,
    },
  );

  // One predicate for every off-engine sentence on this page: the connection
  // the page shows is turned off (a switch, or Station's ACP switch).
  const engineOn = runtime?.enabled !== false;

  const [dirty, setDirty] = useState(false);
  const { guard, DiscardModal } = useUnsavedGuard(dirty);
  const seededConnectionId = useRef<string | null>(null);

  function guardedNavigate(view: NavigationView) {
    guard(() => onNavigate(view));
  }

  useEffect(() => {
    if (!runtime) {
      setForm(null);
      setDirty(false);
      seededConnectionId.current = null;
      setError(null);
      return;
    }
    /*
     * A refetch used to overwrite the form unconditionally, so pressing
     * "Re-check prerequisites" -- or any background invalidation, or the
     * five-minute stale window elapsing -- silently discarded whatever the user
     * had typed. The server copy wins only when the user has not edited this
     * connection; selecting a DIFFERENT engine always re-seeds, which is what
     * the id comparison distinguishes.
     *
     * Deliberately not a merge: reconciling a stale edit against a changed
     * server record is a conflict, and quietly picking a winner per field is
     * how you get a form that is neither.
     */
    // Re-seeding is keyed on which connection the form was last seeded FROM,
    // not on the form's current contents: selecting a different engine must
    // always re-seed even mid-edit, while a refetch of the same one must not.
    if (seededConnectionId.current === runtime.id && dirty) {
      setError(null);
      return;
    }
    seededConnectionId.current = runtime.id;
    setForm({
      ...runtime,
      capabilities: [...runtime.capabilities],
      config: { ...runtime.config },
      prerequisites: [...runtime.prerequisites],
    });
    setDirty(false);
    setError(null);
  }, [runtime, dirty]);

  const saveMutation = useSaveAgentConnectionMutation({
    onSuccess: (saved) => {
      setForm(saved);
      // Saved edits are no longer unsaved: the next refetch must be allowed to
      // re-seed, or the form would pin itself to a stale copy forever.
      setDirty(false);
      seededConnectionId.current = saved.id;
      setError(null);
      onNavigate({ type: 'connections-engine-edit', id: saved.id });
    },
    onError: (mutationError: Error) => {
      setError(describeStationFailure(mutationError).body);
    },
  });

  const resetMutation = useDeleteAgentConnectionMutation({
    onSuccess: () => {
      setError(null);
    },
    onError: (mutationError: Error) => {
      setError(describeStationFailure(mutationError).body);
    },
  });

  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(
    null,
  );
  const removeAcp = useDeleteACPConnectionMutation({
    onSuccess: (_data, id) => {
      setRemoving(null);
      if (selectedRuntimeId === id) {
        setDirty(false);
        onNavigate({ type: 'connections-engines' });
      }
    },
  });
  const resetRemoveAcp = removeAcp.reset;
  const openRemove = useCallback(
    (id: string, name: string) => {
      guard(() => {
        resetRemoveAcp();
        setRemoving({ id, name });
      });
    },
    [guard, resetRemoveAcp],
  );
  const affectedAgents = removing
    ? (agents
        ?.filter((agent) => agent.execution?.agentConnectionId === removing.id)
        .map((agent) => agent.name) ?? [])
    : [];
  const testMutation = useSmokeAgentConnectionMutation();
  const refreshMutation = useTestAgentConnectionMutation();

  // Retry the saved ACP connection, including one without a live probe.
  // Native engines retain their own connection check.
  const { data: acpBridgeConnections = [] } = useACPConnections();
  const reconnectMutation = useReconnectACPConnectionMutation({
    onSuccess: () => {
      setError(null);
      // The engine's readiness travels through the engine-connections
      // projection, not the ACP status query the mutation invalidates.
      void refetchRuntimes();
    },
    onError: (mutationError: Error) => {
      setError(describeStationFailure(mutationError).body);
      // A failed check changed the engine's readiness too; re-read it so the
      // status beside this message does not keep saying Ready.
      void refetchRuntimes();
    },
  });
  const selectedAcpConnection = form
    ? (acpBridgeConnections.find((entry) => entry.id === form.id) ?? null)
    : null;
  const selectedAcpConnectionId = selectedAcpConnection?.id ?? null;
  // #4520: what the machine's managed policy says about each engine row.
  const managedStateFor = useManagedEngineStateFor();
  const selectedManagedState = form ? managedStateFor(form) : null;

  // #1054 stopped excluding Station here: the Station engine is a row this
  // view legitimately shows, and its test asserts so. This branch renames the
  // binding and must not reinstate the filter that rename predates.
  const externalEngines = runtimes;
  const availableEngines = useMemo(() => {
    const addedIds = new Set(
      externalEngines.filter(isAddedEngine).map(({ id }) => id),
    );
    return (
      catalog
        .filter((connection) => connectionEngineId(connection) !== 'station')
        // Review fix (#592 slice 2, M1): the catalog endpoint is not
        // registration-authoritative — it can carry entries this Station
        // already considers 'ready'/'configured' (an adapter the runtime
        // inventory hasn't registered yet). Only a genuinely `available` row
        // belongs in the Add catalogue; `isAddedEngine` is the one place that
        // question is answered, so the negation of it — not "not yet in
        // addedIds" — is the filter, mirroring
        // ProviderSettingsView.tsx's `agentChoices` derivation.
        .filter((connection) => !isAddedEngine(connection))
        .filter((connection) => !addedIds.has(connection.id))
    );
  }, [catalog, externalEngines]);
  const addedEngines = useMemo(
    () => externalEngines.filter(isAddedEngine),
    [externalEngines],
  );
  const items = useMemo(
    () => [
      ...addedEngines
        .filter((connection) => {
          if (!search) return true;
          const query = search.toLowerCase();
          return (
            connection.name.toLowerCase().includes(query) ||
            connection.type.toLowerCase().includes(query)
          );
        })
        .map((connection) => {
          const managed = managedStateFor(connection);
          const row = resourceRow({
            id: connection.id,
            name:
              connection.config.modelRoute &&
              typeof connection.config.modelRoute === 'object' &&
              'label' in connection.config.modelRoute
                ? `${connection.name} · via ${String(connection.config.modelRoute.label)}`
                : connection.name,
            // The rail and the resolver read this same verdict.
            status: deriveConnectionHealth(engineHealthInput(connection), {
              policyDisallowed: managed?.disallowed === true,
            }),
            // The row is already named; the facts say what is true of it.
            facts: [
              managedEngineFact(managed),
              connection.enabled === false &&
              (connection.runtimeCatalog?.source ?? 'none') === 'none' &&
              runtimeCatalogVisibleModels(connection).length === 0
                ? 'Models listed when on'
                : runtimeCatalogSourceSentence(
                    connection.runtimeCatalog?.source ?? 'none',
                  ),
            ],
            icon: (
              <BrandIcon
                name={connection.name}
                id={connection.id}
                engineId={connectionEngineId(connection)}
                icon={
                  typeof connection.config.icon === 'string'
                    ? connection.config.icon
                    : undefined
                }
                size={22}
              />
            ),
          });
          if (
            acpBridgeConnections.some(
              (entry) =>
                entry.id === connection.id && entry.source !== 'plugin',
            ) &&
            !managed?.pin?.locked
          ) {
            row.swipeAction = {
              label: 'Remove',
              onSelect: () => openRemove(connection.id, connection.name),
            };
          }
          return row;
        }),
      // A failed first add is listed beside the engines, never as one: its
      // row says so, and its page offers only the repairs.
      ...notConnected
        .filter(
          ({ connection }) =>
            !search ||
            connection.name.toLowerCase().includes(search.toLowerCase()),
        )
        .map(({ connection }) => {
          const item = {
            id: connection.id,
            name: connection.name,
            icon: (
              <ConnectionIcon
                icon={connection.icon}
                name={connection.name}
                id={connection.id}
                size={22}
              />
            ),
          };
          return connection.status === 'slow'
            ? resourceRow({
                ...item,
                status: { label: ACP_SLOW_LABEL, tone: 'caution' },
              })
            : { ...item, subtitle: 'Not connected yet' };
        }),
    ],
    [
      addedEngines,
      notConnected,
      search,
      managedStateFor,
      acpBridgeConnections,
      openRemove,
    ],
  );
  const selectedNotConnected =
    repair && repair.engine.connection.id === selectedRuntimeId
      ? repair.engine
      : notConnected.find(
          ({ connection }) => connection.id === selectedRuntimeId,
        );

  function setField<K extends keyof ConnectionConfig>(
    key: K,
    value: ConnectionConfig[K],
  ) {
    setDirty(true);
    setForm((current) => (current ? { ...current, [key]: value } : current));
  }

  function setConfigField(key: string, value: unknown) {
    setDirty(true);
    setForm((current) =>
      current
        ? {
            ...current,
            config: {
              ...current.config,
              [key]: value,
            },
          }
        : current,
    );
  }

  const providerLabel = form
    ? typeof form.config?.providerLabel === 'string' &&
      form.config.providerLabel.trim()
      ? form.config.providerLabel
      : form.name.trim() ||
        engineDisplayLabel(connectionEngineId(form) ?? form.type) ||
        form.type
    : '';
  const runtimeCatalog = (form as AgentConnectionViewData | null)
    ?.runtimeCatalog;
  const capabilityInventory = (form as AgentConnectionViewData | null)
    ?.capabilityInventory;
  const continuity = (form as AgentConnectionViewData | null)?.continuity;
  // The row's verdict, read again for the selected engine: the Status tile,
  // the Ready step, Retry check and the readiness notice cannot say Ready
  // where the row (and dispatch) say otherwise.
  const health = form
    ? deriveConnectionHealth(engineHealthInput(form), {
        policyDisallowed: selectedManagedState?.disallowed === true,
      })
    : null;
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const devicePresentation = useDevicePresentation();
  // The SAME derivation the presentation used, not a second copy of it.
  const blocker = form ? blockingPrerequisite(form.prerequisites) : undefined;
  /*
   * Each step is a fact, not a decoration. "Choose" is complete because this
   * page only ever shows an engine that has been added. "Connect" is complete
   * when nothing required is still unmet -- Station can launch it. "Ready" is
   * the connection verdict, the same one the Status tile and the row read.
   */
  const engineSetupSteps = [
    { label: 'Choose', complete: true },
    { label: 'Connect', complete: !blocker },
    { label: 'Ready', complete: health?.verdict === 'ready' },
  ];
  const visibleModels = runtimeCatalogVisibleModels(form);
  const reportedModelCount = visibleModels.length;
  // Off and nothing listed: the list is empty because Station did not ask.
  const modelsNotListedWhileOff =
    !engineOn &&
    (runtimeCatalog?.source ?? 'none') === 'none' &&
    reportedModelCount === 0;

  if (isAddRoute)
    return (
      <div className="engine-setup-flow">
        <EngineAddFlow
          initialChoiceId={addChoiceId}
          catalogPending={catalogPending || registryPending}
          catalogError={catalogError ?? registryError}
          onRetryCatalog={() => {
            void refetchCatalog();
            void refetchRegistry();
          }}
          notConnected={notConnected}
          connections={availableEngines}
          commandEntries={availableCommandEntries}
          onDone={(id) =>
            onNavigate(
              id
                ? { type: 'connections-engine-edit', id }
                : { type: 'connections-engines' },
            )
          }
          onOpenEngine={(id) =>
            onNavigate({ type: 'connections-engine-edit', id })
          }
        />
      </div>
    );

  return (
    <SplitPaneLayout
      paneId={CONNECTIONS_ENGINES_PANE_ID}
      listClassName="entrance-stagger"
      label={
        selectedRuntimeId
          ? 'Customize / Engines / Detail'
          : 'Customize / Engines'
      }
      breadcrumbLinks={
        selectedRuntimeId
          ? {
              customize: () => guardedNavigate({ type: 'customize' }),
              engines: () =>
                guardedNavigate({
                  type: 'connections-engines',
                } as NavigationView),
            }
          : { customize: () => guardedNavigate({ type: 'customize' }) }
      }
      title="Engines"
      subtitle="Connect installed engines for chats and delegated work"
      loading={isLoading}
      error={runtimesError}
      onRetry={() => void refetchRuntimes()}
      items={items}
      selectedId={isAddRoute ? null : (selectedRuntimeId ?? null)}
      onSelect={(id) => {
        if (id === selectedRuntimeId) return;
        setRepair(null);
        guardedNavigate({ type: 'connections-engine-edit', id });
      }}
      onDeselect={() => {
        setRepair(null);
        guardedNavigate({ type: 'connections-engines' } as NavigationView);
      }}
      onSearch={setSearch}
      searchValue={search}
      listFilteredEmptyNoun="engines"
      collectionEmpty={addedEngines.length === 0 && notConnected.length === 0}
      /* empty-state action: the section frame's "Add engine" is adjacent. Copy
         stays action-shaped (matching the sibling providers list) rather than
         a bespoke "No engines yet" — the state-primitives ratchet exists to
         stop every view minting its own "No X" restatement of its noun. */
      listEmptyTitle="Add an engine to get started"
      listEmptyDescription="Detected and supported engines appear here once one is connected."
      emptyDescription="Select an engine to review its status and setup."
      searchPlaceholder="Search engines…"
    >
      {form && repair?.engine.connection.id !== selectedRuntimeId ? (
        <div className="editor-layout">
          <DetailHeader
            title={form.name}
            icon={
              <BrandIcon
                name={form.name}
                id={form.id}
                engineId={connectionEngineId(form)}
                icon={
                  typeof form.config.icon === 'string'
                    ? form.config.icon
                    : undefined
                }
                size={28}
              />
            }
          >
            {/* Retry check is the repair for a failed check. A Ready engine
                is checked with Check connection below, so it gets one
                check action, not two; a policy refusal has no repair. */}
            {selectedAcpConnectionId &&
              health?.verdict !== 'ready' &&
              !selectedManagedState?.disallowed && (
                <button
                  type="button"
                  className="editor-btn"
                  disabled={reconnectMutation.isPending}
                  onClick={() =>
                    reconnectMutation.mutate(selectedAcpConnectionId)
                  }
                >
                  {reconnectMutation.isPending ? 'Checking…' : 'Retry check'}
                </button>
              )}
            {selectedAcpConnection &&
              selectedAcpConnection.source !== 'plugin' &&
              !selectedManagedState?.pin?.locked && (
                <ActionOverflowMenu
                  label={`Manage ${form.name}`}
                  actions={[
                    {
                      key: 'remove-engine',
                      label: 'Remove engine',
                      tone: 'danger',
                      onSelect: () => openRemove(form.id, form.name),
                    },
                  ]}
                />
              )}
          </DetailHeader>
          <div className="agent-editor__section">
            {/*
             * Three static spans used to sit here with the first hardcoded
             * complete, so the rail read "Choose" forever and a fully working
             * engine displayed exactly what a broken one did. Each step is now
             * the fact it names. The sibling model-connection form fixed the
             * identical markup under RT-18; this is that fix, applied to the
             * page it was never applied to.
             */}
            <nav
              className="provider-detail__progress"
              aria-label="Engine setup"
            >
              {engineSetupSteps.map((step, index) => (
                <Fragment key={step.label}>
                  {index > 0 && <span aria-hidden="true">→</span>}
                  <span
                    className={`provider-detail__progress-step${
                      step.complete
                        ? ' provider-detail__progress-step--complete'
                        : ''
                    }`}
                    // Announced, not left to a colour and a private class
                    // name. Exactly one step carries it: the first incomplete.
                    aria-current={
                      !step.complete &&
                      engineSetupSteps
                        .slice(0, index)
                        .every((earlier) => earlier.complete)
                        ? 'step'
                        : undefined
                    }
                  >
                    {step.label}
                  </span>
                </Fragment>
              ))}
            </nav>

            <div className="provider-detail__summary" aria-live="polite">
              <div>
                <span className="provider-detail__summary-label">Status</span>
                <strong>{health?.label}</strong>
              </div>
              <div>
                <span className="provider-detail__summary-label">Models</span>
                <strong>
                  {reportedModelCount > 0
                    ? reportedModelCount
                    : modelsNotListedWhileOff
                      ? 'Listed when on'
                      : 'Not reported'}
                </strong>
              </div>
              {/*
               * A "Last check" tile stood here and was a constant. Only a
               * model connection ever gets `lastCheckedAt` written
               * (`connection-service.ts` sets it behind `kind === 'model'`),
               * so for an engine it is permanently null and the tile read
               * "Not checked" forever, beside a button that could not change
               * it. A constant rendered as a measurement is worse than an
               * absent one, so it is absent.
               */}
            </div>

            <ManagedEngineNotice state={selectedManagedState} />
            {(form.type === 'claude' || form.type === 'codex') && (
              <EngineProxySettings
                managedLocked={managedEnvironmentLocked(selectedManagedState)}
                connection={form}
                onChange={(config) => setField('config', config)}
                onManageModels={() =>
                  onNavigate({ type: 'connections-models' })
                }
              />
            )}
            {!form.config.proxyConnectionId &&
              (form.type === 'claude' ||
                form.type === 'codex' ||
                form.type === 'muse') && (
                <EngineAccountOverview
                  connectionId={form.id}
                  engine={form.type}
                  engineOn={engineOn}
                />
              )}
            <PublicRegistryUpdateNotice
              entry={acpRegistryEntries.find(
                (entry) =>
                  entry.installed &&
                  entry.id === (selectedAcpConnection?.registryId ?? form.id),
              )}
            />
            {selectedAcpConnectionId && (
              <EngineSignInPanel
                connectionId={selectedAcpConnectionId}
                // A turned-off engine's page runs nothing and starts no
                // sign-in; its "Check again" runs the check.
                engineOn={engineOn}
                onSignedIn={() =>
                  reconnectMutation.mutate(selectedAcpConnectionId)
                }
              />
            )}
            {(form.type === 'claude' || form.type === 'codex') &&
            !form.config.proxyConnectionId ? (
              <NativeEngineInstall
                engineId={connectionEngineId(form) ?? form.type}
                onChecked={() => void refetchRuntimes()}
              />
            ) : null}
            {selectedAcpConnection?.installerId ? (
              <EngineInstallTerminal
                id={selectedAcpConnection.installerId}
                installNeeded={
                  selectedAcpConnection.installerDetected !== true &&
                  selectedAcpConnection.status !== 'available'
                }
                engineOn={engineOn}
                onFinished={() => {
                  void refetchRuntimes();
                }}
              />
            ) : null}
            {selectedAcpConnectionId ? (
              <EngineStationTools connectionId={selectedAcpConnectionId} />
            ) : null}
            {/* #4520: a policy-disallowed engine is explained by the managed
                notice; "turn this on" would offer a fix the policy refuses. */}
            {health?.verdict !== 'ready' &&
              !selectedManagedState?.disallowed && (
                <ConnectionReadinessNotice
                  readiness={health?.label ?? ''}
                  detail={health?.reason ?? ''}
                  kind="agent"
                  prerequisites={form.prerequisites}
                  devicePresentation={devicePresentation}
                />
              )}

            <div className="editor-field">
              <label className="editor-label" htmlFor="agent-default-model">
                Default model
              </label>
              <select
                id="agent-default-model"
                className="editor-input"
                value={String(form.config.defaultModel || '')}
                onChange={(event) =>
                  setConfigField('defaultModel', event.target.value)
                }
              >
                <option value="">Let the engine choose</option>
                {Boolean(form.config.defaultModel) &&
                  !runtimeCatalogVisibleModels(form).some(
                    (model) => model.id === form.config.defaultModel,
                  ) && (
                    <option value={String(form.config.defaultModel)}>
                      {String(form.config.defaultModel)} (not currently listed)
                    </option>
                  )}
                {runtimeCatalogVisibleModels(form).map((model) => (
                  <option key={model.id} value={model.id}>
                    {modelOptionLabel(model, true)}
                  </option>
                ))}
              </select>
              {dirty && (
                <p className="editor-help">Save changes before refreshing.</p>
              )}
              {modelsNotListedWhileOff && (
                <p className="editor-help">
                  Turn this engine on to list its models.
                </p>
              )}
              <button
                type="button"
                className="editor-btn"
                onClick={() => refreshMutation.mutate(form.id)}
                disabled={
                  dirty || refreshMutation.isPending || modelsNotListedWhileOff
                }
              >
                {refreshMutation.isPending ? 'Refreshing…' : 'Refresh models'}
              </button>
              {refreshMutation.variables === form.id &&
                refreshMutation.error && (
                  <p className="editor-error" role="status">
                    Couldn’t refresh models.{' '}
                    {describeStationFailure(refreshMutation.error).body}
                  </p>
                )}
            </div>

            <details className="provider-detail__advanced">
              <summary>Advanced</summary>
              <div className="provider-detail__advanced-fields">
                <div className="editor-field">
                  <label className="editor-label" htmlFor="agent-provider-name">
                    Name
                  </label>
                  <input
                    id="agent-provider-name"
                    className="editor-input"
                    value={form.name}
                    onChange={(event) => setField('name', event.target.value)}
                  />
                </div>

                <div className="editor-field">
                  <span className="editor-label">Type</span>
                  <div className="editor-readonly">
                    {engineDisplayLabel(
                      connectionEngineId(form) ?? form.type,
                    ) ?? form.type}
                  </div>
                </div>

                <div className="editor-field">
                  <span className="editor-label">Status</span>
                  <div className="editor-readonly">
                    {connectionStatusLabel(form.status)}
                  </div>
                </div>

                <div className="editor-field">
                  <span className="editor-label">Catalog</span>
                  <div className="editor-readonly">
                    {modelsNotListedWhileOff
                      ? 'Not read while off'
                      : runtimeCatalogSourceLabel(
                          runtimeCatalog?.source ?? 'none',
                        )}
                  </div>
                  {runtimeCatalog?.reason && (
                    <p className="editor-help">{runtimeCatalog.reason}</p>
                  )}
                </div>

                <div className="editor-field">
                  <span className="editor-label">Model backend</span>
                  <div className="editor-readonly">
                    {providerLabel || 'Unknown'}
                  </div>
                </div>

                <div className="editor-field">
                  <label className="editor-label" htmlFor="runtime-enabled">
                    Enabled
                  </label>
                  <Checkbox
                    id="runtime-enabled"
                    checked={form.enabled}
                    onChange={(checked) => setField('enabled', checked)}
                  >
                    Expose this engine in Customize and agent setup
                  </Checkbox>
                </div>

                <div className="editor-field">
                  <span className="editor-label">Capabilities</span>
                  <div className="plugins__caps">
                    {form.capabilities.map((capability) => (
                      <span key={capability} className="plugins__cap">
                        {capabilityLabel(capability)}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="editor-field">
                  <span className="editor-label">Description</span>
                  <p className="editor-help">
                    {form.description || 'No description available.'}
                  </p>
                </div>

                <div className="editor-field">
                  <span className="editor-label">Continuity</span>
                  {continuity ? (
                    // Shares the engine account overview's fact-list layout;
                    // its stylesheet loads with this view.
                    <dl className="engine-account-overview__facts editor-help">
                      <div>
                        <dt>Resume</dt>
                        <dd>
                          {continuity.resume === 'same-session' ? 'Yes' : 'No'}
                        </dd>
                      </div>
                      <div>
                        <dt>Branch</dt>
                        <dd>
                          {continuity.fork === 'native'
                            ? 'Yes'
                            : continuity.fork === 'replay-seed'
                              ? 'Copies the transcript only'
                              : 'No'}
                        </dd>
                      </div>
                      <div>
                        <dt>Rewind</dt>
                        <dd>
                          {continuity.rewind === 'in-place' ? 'Yes' : 'No'}
                        </dd>
                      </div>
                    </dl>
                  ) : (
                    <p className="editor-help">Not reported</p>
                  )}
                </div>

                {form.type === 'claude' && (
                  <ClaudeSkillsMaterializationField
                    selectedSkillIds={
                      Array.isArray(form.config.provideSkills)
                        ? form.config.provideSkills.filter(
                            (id): id is string => typeof id === 'string',
                          )
                        : []
                    }
                    onChange={(ids) => setConfigField('provideSkills', ids)}
                  />
                )}

                {(form.type === 'claude' ||
                  form.type === 'codex' ||
                  form.type === 'muse') && (
                  <CredentialProfileAccess
                    connectionId={form.id}
                    engineOn={engineOn}
                    managementOnly
                  >
                    <AppHomeProfileField
                      connectionId={form.id}
                      engineLabel={
                        engineDisplayLabel(
                          connectionEngineId(form) ?? form.type,
                        ) ?? form.name
                      }
                      config={form.config}
                      onToggle={(value) => setConfigField('useAppHome', value)}
                    />
                  </CredentialProfileAccess>
                )}

                {runtimeCatalog && (
                  <div className="editor-field">
                    <span className="editor-label">Models</span>
                    <p className="editor-help">
                      {visibleModels.length > 0
                        ? runtimeCatalog.source === 'built-in'
                          ? `${visibleModels.length} built-in models available.`
                          : `${visibleModels.length} live or cached models available.`
                        : modelsNotListedWhileOff
                          ? 'Not listed while this engine is off.'
                          : 'No models reported.'}
                    </p>
                    <div className="plugins__caps">
                      {visibleModels.map((model) => (
                        <span key={model.id} className="plugins__cap">
                          {modelOptionLabel(model, true)}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {capabilityInventory && (
                  <div className="editor-field">
                    <span className="editor-label">Capabilities</span>
                    <p className="editor-help">
                      {capabilityInventory.displayName} ·{' '}
                      {capabilityInventory.freshness} inventory ·{' '}
                      {capabilityInventory.status}
                    </p>
                    {capabilityInventory.message && (
                      <p className="editor-help">
                        {capabilityInventory.message}
                      </p>
                    )}
                    {capabilityInventory.models.length > 0 && (
                      <>
                        <div className="editor-label">Models</div>
                        <div className="plugins__caps">
                          {capabilityInventory.models.map((model) => (
                            <span key={model.id} className="plugins__cap">
                              {modelOptionLabel(model, true)}
                            </span>
                          ))}
                        </div>
                      </>
                    )}
                    {capabilityInventory.slashCommands.length > 0 && (
                      <>
                        <div className="editor-label">Native commands</div>
                        <div className="plugins__registry-list">
                          {capabilityInventory.slashCommands.map((command) => (
                            <div
                              key={command.id}
                              className="plugins__registry-item"
                            >
                              <div className="plugins__registry-info">
                                <div className="plugins__registry-name">
                                  {command.name}
                                  <span className="plugins__cap plugins__cap--ref">
                                    read-only
                                  </span>
                                </div>
                                {command.description && (
                                  <div className="plugins__registry-desc">
                                    {command.description}
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                )}

                <div className="editor-field">
                  <span className="editor-label">Prerequisites</span>
                  {form.prerequisites.length > 0 ? (
                    <div className="plugins__registry-list">
                      {form.prerequisites.map((item) => {
                        const chip = prerequisiteChip(item);
                        return (
                          <div key={item.id} className="plugins__registry-item">
                            <div className="plugins__registry-info">
                              <div className="plugins__registry-name">
                                {item.name}
                                <span className="plugins__cap plugins__cap--ref">
                                  {prerequisiteCategoryLabel(item.category)}
                                </span>
                                <span
                                  className={`plugins__cap plugins__cap--ref${chip.tone === 'neutral' ? '' : ` plugins__cap--${chip.tone}`}`}
                                >
                                  {chip.label}
                                </span>
                              </div>
                              {item.description && (
                                <div className="plugins__registry-desc">
                                  {item.description}
                                </div>
                              )}
                              {item.installGuide && (
                                <div style={{ marginTop: 8 }}>
                                  <ol
                                    style={{
                                      margin: '4px 0 0',
                                      paddingLeft: 20,
                                      fontSize: 12,
                                      color: 'var(--text-secondary)',
                                    }}
                                  >
                                    {item.installGuide.steps.map((step, i) => (
                                      <li key={i} style={{ marginBottom: 4 }}>
                                        {step}
                                      </li>
                                    ))}
                                  </ol>
                                  {item.installGuide.links?.map((link, i) => (
                                    <a
                                      key={i}
                                      href={link}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      style={{
                                        display: 'inline-block',
                                        marginTop: 4,
                                        marginRight: 12,
                                        fontSize: 12,
                                        color: 'var(--accent-primary)',
                                      }}
                                    >
                                      Documentation →
                                    </a>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="editor-help">None reported.</p>
                  )}
                </div>
                {selectedAcpConnection && (
                  <>
                    <ACPConnectionDetailsField
                      connection={selectedAcpConnection}
                      agents={agents}
                    />
                  </>
                )}
                <div className="editor-field">
                  <button
                    type="button"
                    className="editor-btn editor-btn--ghost"
                    onClick={() => setConfirmResetOpen(true)}
                    disabled={saveMutation.isPending || resetMutation.isPending}
                  >
                    {resetMutation.isPending
                      ? 'Resetting…'
                      : 'Reset to defaults'}
                  </button>
                </div>
              </div>
            </details>

            {/*
             * "Reset to defaults" is a DELETE. It removes the settings
             * override and calls `agentRegistry.unregister`, which drops the
             * engine out of the list entirely -- and it had no confirmation,
             * while "Clear this app home" five fields away, which is less
             * destructive, did. The label also said nothing about losing the
             * connection, so the message says it.
             */}
            <ConfirmModal
              isOpen={confirmResetOpen}
              title="Reset this engine"
              message={`Removes ${form.name}'s saved settings and disconnects it. This cannot be undone.`}
              confirmLabel="Reset"
              cancelLabel="Cancel"
              onCancel={() => setConfirmResetOpen(false)}
              onConfirm={() => {
                setConfirmResetOpen(false);
                resetMutation.mutate(engineConnectionId(form.id));
              }}
            />

            <div className="editor-field">
              <span className="editor-label">Actions</span>
              <div className="editor-row">
                <button
                  type="button"
                  className="editor-btn"
                  onClick={() =>
                    saveMutation.mutate({ connection: form, isNew: false })
                  }
                  disabled={saveMutation.isPending || resetMutation.isPending}
                >
                  {saveMutation.isPending ? 'Saving…' : 'Save'}
                </button>
                <button
                  type="button"
                  className="editor-btn"
                  onClick={() =>
                    testMutation.mutate({
                      id: engineConnectionId(form.id),
                      confirmed: true,
                    })
                  }
                  disabled={testMutation.isPending || dirty}
                >
                  {testMutation.isPending ? 'Checking…' : 'Check connection'}
                </button>
              </div>
              {/*
               * This used to print "Healthy · <status>" from a boolean the
               * agent branch derived from the prerequisites already rendered
               * above -- a restatement presented as a verdict from a check
               * that never ran. Status and the readiness notice are the live
               * region; they update from the refetch. All this needs to say is
               * that the refetch happened.
               */}
              <p className="editor-help">
                Sends one short message (uses a little model allowance). Save
                changes first.
              </p>
              {testMutation.data &&
                testMutation.data.smoke.testedAt ===
                  form.readinessEvidence?.smoke.testedAt && (
                  <p className="editor-help">
                    {testMutation.data.smoke.status === 'passed'
                      ? 'Connected — your engine answered successfully.'
                      : 'Couldn’t connect. Check the connection settings, then try again.'}
                  </p>
                )}
              {testMutation.error && (
                <p className="editor-error">
                  {describeStationFailure(testMutation.error).body}
                </p>
              )}
              {error && <p className="editor-error">{error}</p>}
            </div>
          </div>
        </div>
      ) : selectedNotConnected ? (
        <NotConnectedEngineDetail
          key={selectedNotConnected.connection.id}
          engine={selectedNotConnected}
          repairing={
            repair?.engine.connection.id === selectedNotConnected.connection.id
              ? repair.mode
              : null
          }
          onRepairingChange={(mode) =>
            setRepair(mode ? { engine: selectedNotConnected, mode } : null)
          }
          onRemoved={() =>
            onNavigate({ type: 'connections-engines' } as NavigationView)
          }
        />
      ) : (
        <Empty
          variant="prominent"
          label="Select an engine to review its status and setup."
        />
      )}
      <ConfirmModal
        isOpen={removing !== null}
        title="Remove engine"
        message={
          removing
            ? [
                `Remove ${removing.name} from this Station?`,
                'Its saved setup and Station credentials will be removed. Existing chats stay readable.',
                ...(affectedAgents.length
                  ? [`Agents using this engine: ${affectedAgents.join(', ')}.`]
                  : []),
              ].join('\n\n')
            : ''
        }
        confirmLabel="Remove"
        pending={removeAcp.isPending}
        error={
          removeAcp.error
            ? describeStationFailure(removeAcp.error).body
            : undefined
        }
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={() => {
          if (removing && !removeAcp.isPending) removeAcp.mutate(removing.id);
        }}
        onCancel={() => {
          if (!removeAcp.isPending) setRemoving(null);
        }}
      />
      <DiscardModal />
    </SplitPaneLayout>
  );
}

/**
 * Skills materialization opt-in (docs/design/connections-onboarding.md §5):
 * an accessible multiselect of installed Station skills, scoped to the
 * claude connection only. Off by default — nothing is selected
 * until the user checks a box, and the resulting id list is only persisted
 * when the surrounding form's "Save Changes" button is pressed (mirrors how
 * Default Model above is edited, unlike the ACP tool-servers modal's
 * auto-save-per-toggle pattern).
 */
function ClaudeSkillsMaterializationField({
  selectedSkillIds,
  onChange,
}: {
  selectedSkillIds: string[];
  onChange: (ids: string[]) => void;
}) {
  const { data: skills = [] } = useSkillsQuery() as {
    data?: Array<{ name: string; description?: string }>;
  };

  function toggleSkill(id: string, checked: boolean) {
    onChange(
      checked
        ? [...new Set([...selectedSkillIds, id])]
        : selectedSkillIds.filter((existing) => existing !== id),
    );
  }

  return (
    <div className="editor-field">
      <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
        <legend className="editor-label" style={{ padding: 0 }}>
          Skills materialization
        </legend>
        <p className="editor-help">
          Checked skills are copied into the session's{' '}
          <code>.claude/skills/</code> and removed when it ends.
        </p>
        {skills.length === 0 ? (
          <p className="editor-help">
            No skills installed yet. Browse skills in Customize › Skills to add
            one.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {skills.map((skill) => (
              <Checkbox
                key={skill.name}
                id={`claude-skill-${skill.name}`}
                checked={selectedSkillIds.includes(skill.name)}
                onChange={(checked) => toggleSkill(skill.name, checked)}
              >
                {skill.name}
                {skill.description ? ` — ${skill.description}` : ''}
              </Checkbox>
            ))}
          </div>
        )}
      </fieldset>
    </div>
  );
}

/**
 * App-home profile opt-in (#896,
 * docs/design/agent-engine-unification.md §6.1's overlay model): a
 * Station-managed config home for the connection's sessions, off by
 * default. Parameterized over `engineLabel` (#896  — claude
 * and codex both render this field). Import is a separate,
 * explicit user action — never triggered by the toggle or a form save —
 * and always renders its copied/skipped report, never silent.
 */
function AppHomeProfileField({
  connectionId,
  engineLabel,
  config,
  onToggle,
}: {
  connectionId: string;
  engineLabel: string;
  config: Record<string, unknown>;
  onToggle: (value: boolean) => void;
}) {
  const useAppHome = appHomeActive(config);
  const hasConfiguredHome = !!sanitizeConnectionConfigHome(config.configHome);
  const [includeCredentials, setIncludeCredentials] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  // Read-only status peek (docs/design/agent-engine-unification.md §6.1) —
  // fetched regardless of the toggle so a profile left over from a prior
  // opt-in still shows its usage report and clear action after the toggle
  // is turned back off.
  const { data: status } = useAppHomeProfileQuery(connectionId);
  const importMutation = useImportAppHomeSnapshotMutation();
  const clearMutation = useClearAppHomeProfileMutation();

  return (
    <div className="editor-field">
      <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
        <legend className="editor-label" style={{ padding: 0 }}>
          App home
        </legend>
        <Checkbox
          id={`${connectionId}-use-app-home`}
          checked={useAppHome}
          disabled={hasConfiguredHome}
          onChange={onToggle}
        >
          Run sessions in a Station-managed app home
        </Checkbox>
        {hasConfiguredHome ? (
          <p className="editor-help">
            A custom home is configured for this Engine connection.
          </p>
        ) : (
          <p className="editor-help">
            Leaves your global {engineLabel} settings untouched. Uses{' '}
            <code>~/.station/app-homes/{connectionId}</code>.
          </p>
        )}
        {useAppHome && (
          <div style={{ marginTop: 8 }}>
            {status && (
              <p className="editor-help">
                {status.exists
                  ? `Contents: ${status.seededFrom === 'global-import' ? 'imported snapshot' : 'empty'} · Sign-in: ${status.authState}${status.keychainAuthPossible ? ' · macOS Keychain sign-in also works' : ''}`
                  : 'Created on the first session with this on.'}
              </p>
            )}
            <Checkbox
              id={`${connectionId}-app-home-include-credentials`}
              checked={includeCredentials}
              onChange={setIncludeCredentials}
            >
              Include sign-in credentials
            </Checkbox>
            <div className="editor-row">
              <button
                type="button"
                className="editor-btn"
                disabled={importMutation.isPending}
                onClick={() =>
                  importMutation.mutate({
                    id: connectionId,
                    includeCredentials,
                  })
                }
              >
                {importMutation.isPending
                  ? 'Importing…'
                  : `Import a snapshot of your global ${engineLabel} settings`}
              </button>
            </div>
            {importMutation.data && (
              <p className="editor-help">
                Copied:{' '}
                {importMutation.data.copied.length > 0
                  ? importMutation.data.copied.join(', ')
                  : 'nothing'}
                {importMutation.data.skipped.length > 0 && (
                  <>
                    {' '}
                    · Skipped:{' '}
                    {importMutation.data.skipped
                      .map((entry) => `${entry.path} (${entry.reason})`)
                      .join(', ')}
                  </>
                )}
                {!importMutation.data.provenanceUpdated && (
                  <> · Not marked as imported.</>
                )}
              </p>
            )}
            {importMutation.error && (
              <p className="editor-error">
                {describeStationFailure(importMutation.error).body}
              </p>
            )}
          </div>
        )}
        <CredentialRecoveryField
          connectionId={connectionId}
          engineLabel={engineLabel}
        />
        {status?.exists && status.usage && (
          <div style={{ marginTop: 8 }}>
            <p className="editor-help">
              {`Using ${formatBytes(status.usage.sizeBytes)} across ${status.usage.entryCount}${status.usage.truncated ? '+' : ''} items.`}
            </p>
            <div className="editor-row">
              <button
                type="button"
                className="editor-btn"
                disabled={useAppHome || clearMutation.isPending}
                title={
                  useAppHome
                    ? 'Turn the app home off and save before clearing it.'
                    : undefined
                }
                onClick={() => setConfirmClearOpen(true)}
              >
                {clearMutation.isPending ? 'Clearing…' : 'Clear this app home'}
              </button>
            </div>
            {useAppHome && (
              <p className="editor-help">
                Turn the app home off and save before clearing it.
              </p>
            )}
            {clearMutation.error && (
              <p className="editor-error">
                {describeStationFailure(clearMutation.error).body}
              </p>
            )}
          </div>
        )}
      </fieldset>
      <ConfirmModal
        isOpen={confirmClearOpen}
        title="Clear app home"
        message={`Deletes ~/.station/app-homes/${connectionId}, including imported settings. This cannot be undone.`}
        confirmLabel="Clear"
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={() => {
          setConfirmClearOpen(false);
          clearMutation.mutate(connectionId);
        }}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </div>
  );
}

/**
 * Credential profiles are an explicit layer over an app home: refs are opaque
 * handles for Station's managed profile directories, while labels are only a
 * management convenience. This view deliberately never receives or renders
 * credential values, account identities, or filesystem paths.
 */
function CredentialRecoveryField({
  connectionId,
  engineLabel,
}: {
  connectionId: string;
  engineLabel: string;
}) {
  return (
    <CredentialRecoveryLayout
      connectionId={connectionId}
      engineLabel={engineLabel}
      state={useCredentialRecoveryState(connectionId)}
    />
  );
}

function useCredentialRecoveryState(connectionId: string) {
  const [profileToApply, setProfileToApply] = useState<string | null>(null);
  const {
    data: recovery,
    isLoading,
    isError,
    error,
    refetch,
  } = useCredentialRecoveryQuery(connectionId);
  const upsertMutation = useUpsertCredentialProfileMutation();
  const deleteMutation = useDeleteCredentialProfileMutation();
  const enrollmentMutation = useSetCredentialProfileEnrollmentMutation();
  const policyMutation = useSetCredentialRecoveryAutomaticPolicyMutation();
  const importMutation = useImportCredentialProfileSnapshotMutation();
  const applyMutation = useApplyCredentialProfileMutation();
  const hasCompleteRecoveryState =
    recovery != null &&
    !Array.isArray(recovery) &&
    recovery.group != null &&
    recovery.policy != null &&
    recovery.application != null;

  return {
    recovery,
    isLoading,
    isError,
    error,
    refetch,
    profiles: recovery?.profiles ?? [],
    enrolledProfileRefs: recovery?.group?.enrolledProfileRefs ?? [],
    automatic: recovery?.policy?.automatic === true,
    unsupported:
      !hasCompleteRecoveryState ||
      recovery?.application?.capability !== 'restart_resume',
    pendingRef: recovery?.application?.pendingProfileRef,
    applyingRef: applyMutation.isPending ? profileToApply : null,
    outcome: applyMutation.data?.outcome ?? recovery?.application?.outcome,
    errors: [
      upsertMutation.error,
      deleteMutation.error,
      enrollmentMutation.error,
      policyMutation.error,
      importMutation.error,
      applyMutation.error,
    ],
    profileToApply,
    importResult: importMutation.data,
    importPending: importMutation.isPending,
    policyPending: policyMutation.isPending,
    profileMutating: {
      upsert: upsertMutation.isPending,
      remove: deleteMutation.isPending,
      enrollment: enrollmentMutation.isPending,
    },
    upsert: (ref: string, label: string | undefined, onSuccess?: () => void) =>
      upsertMutation.mutate({ id: connectionId, ref, label }, { onSuccess }),
    remove: (ref: string) => deleteMutation.mutate({ id: connectionId, ref }),
    setEnrollment: (ref: string, enrolled: boolean) =>
      enrollmentMutation.mutate({ id: connectionId, ref, enrolled }),
    setAutomatic: (automatic: boolean) =>
      policyMutation.mutate({ id: connectionId, automatic }),
    importProfile: (ref: string, includeCredentials: boolean) =>
      importMutation.mutate({ id: connectionId, ref, includeCredentials }),
    requestApply: setProfileToApply,
    cancelApply: () => setProfileToApply(null),
    confirmApply: () => {
      if (profileToApply) {
        applyMutation.mutate({
          id: connectionId,
          ref: profileToApply,
          confirmed: true,
        });
      }
      setProfileToApply(null);
    },
  };
}

function CredentialRecoveryLayout({
  connectionId,
  engineLabel,
  state,
}: {
  connectionId: string;
  engineLabel: string;
  state: ReturnType<typeof useCredentialRecoveryState>;
}) {
  return (
    <section
      className="credential-recovery"
      aria-labelledby={`${connectionId}-credential-profiles-heading`}
    >
      <div>
        <h3
          id={`${connectionId}-credential-profiles-heading`}
          className="editor-label"
        >
          Accounts
        </h3>
        <p className="editor-help">
          Station keeps a reference to each account here, never its credentials.
        </p>
      </div>

      <CredentialRecoveryStatus application={state.recovery?.application} />
      <CredentialRecoveryManagement
        connectionId={connectionId}
        engineLabel={engineLabel}
        state={state}
      />
      <CredentialRecoveryFeedback
        outcome={state.outcome}
        errors={state.errors}
      />
      <CredentialProfileApplyConfirmation state={state} />
    </section>
  );
}

function CredentialRecoveryManagement({
  connectionId,
  engineLabel,
  state,
}: {
  connectionId: string;
  engineLabel: string;
  state: ReturnType<typeof useCredentialRecoveryState>;
}) {
  if (state.isLoading) {
    return <SkeletonBlock count={2} label="Loading accounts" />;
  }
  // archive#771: this used to fall straight through to the (empty) management
  // UI on a settled error, reading as "no accounts" instead of "the
  // read failed". A retry that never had cached data has nothing to preserve.
  if (state.isError && !state.recovery) {
    return (
      <ErrorState
        title="Couldn't load accounts"
        description={describeReadFailure(state.error)}
        action={
          <button type="button" onClick={() => state.refetch()}>
            Retry
          </button>
        }
      />
    );
  }
  return (
    <>
      <CredentialProfileEditor connectionId={connectionId} state={state} />
      <CredentialProfileProvisioning
        connectionId={connectionId}
        engineLabel={engineLabel}
        profiles={state.profiles}
        pending={state.importPending}
        result={state.importResult}
        onImport={state.importProfile}
      />
      <CredentialRecoveryPolicy
        connectionId={connectionId}
        automatic={state.automatic}
        unsupported={state.unsupported}
        pending={state.policyPending}
        onChange={state.setAutomatic}
      />
    </>
  );
}

function CredentialRecoveryFeedback({
  outcome,
  errors,
}: {
  outcome?: string;
  errors: unknown[];
}) {
  const isFailure =
    outcome === 'failed' ||
    outcome === 'rolled_back' ||
    outcome === 'rejected' ||
    outcome === 'unsupported';
  return (
    <>
      {outcome && (
        <p
          className={`credential-recovery__outcome${isFailure ? ' credential-recovery__outcome--failure' : ''}`}
          role={isFailure ? 'alert' : 'status'}
        >
          {/* 'failed' also covers indeterminate and superseded applications
              (connection-service), so it cannot promise the account held.
              'rejected' and 'unsupported' are defensive: the projection does
              not send them today. */}
          {isFailure
            ? outcome === 'rolled_back'
              ? 'Account not changed. The switch was undone.'
              : outcome === 'failed'
                ? "Station couldn't confirm the switch. Check which account is active before trying again."
                : "Account not changed. The switch didn't finish."
            : outcome === 'adopted'
              ? 'Switched accounts.'
              : 'Switching accounts. Station is checking the new account.'}
        </p>
      )}
      <CredentialRecoveryErrors errors={errors} />
    </>
  );
}

function CredentialProfileApplyConfirmation({
  state,
}: {
  state: ReturnType<typeof useCredentialRecoveryState>;
}) {
  return (
    <ConfirmModal
      isOpen={state.profileToApply !== null}
      title="Switch to this account"
      message="One engine turn checks this account first and may be billed. If the check fails, the current account stays active."
      confirmLabel="Check and switch"
      cancelLabel="Cancel"
      variant="warning"
      onConfirm={state.confirmApply}
      onCancel={state.cancelApply}
    />
  );
}

function CredentialRecoveryStatus({
  application,
}: {
  application?: CredentialProfileApplicationProjection;
}) {
  const capability = application?.capability ?? 'unsupported';
  return (
    <div className="credential-recovery__status" aria-live="polite">
      <span className="plugins__cap plugins__cap--ref">
        {capability === 'restart_resume'
          ? 'Restart and resume'
          : capability === 'hot_apply'
            ? 'Apply without restart'
            : 'Not supported'}
      </span>
      {application?.activeProfileRef && (
        <span className="credential-recovery__status-value">
          Active: {application.activeProfileRef}
        </span>
      )}
      {application?.pendingProfileRef && (
        <span className="credential-recovery__status-value">
          Pending verification: {application.pendingProfileRef}
        </span>
      )}
    </div>
  );
}

function CredentialProfileEditor({
  connectionId,
  state,
}: {
  connectionId: string;
  state: ReturnType<typeof useCredentialRecoveryState>;
}) {
  return (
    <>
      <CredentialProfileList connectionId={connectionId} state={state} />
      <CredentialProfileCreateForm
        pending={state.profileMutating.upsert}
        onUpsert={state.upsert}
      />
    </>
  );
}

function CredentialProfileList({
  connectionId,
  state,
}: {
  connectionId: string;
  state: ReturnType<typeof useCredentialRecoveryState>;
}) {
  const { profiles } = state;
  return (
    <>
      <div className="credential-recovery__profile-list">
        {profiles.map((profile) => (
          <CredentialProfileRow
            connectionId={connectionId}
            key={profile.ref}
            profile={profile}
            state={state}
          />
        ))}
      </div>
      {profiles.length === 0 && (
        <p className="credential-recovery__notice">None added yet.</p>
      )}
    </>
  );
}

function CredentialProfileRow({
  connectionId,
  profile,
  state,
}: {
  connectionId: string;
  profile: CredentialProfile;
  state: ReturnType<typeof useCredentialRecoveryState>;
}) {
  const enrolled = state.enrolledProfileRefs.includes(profile.ref);
  return (
    <div className="credential-recovery__profile">
      <div className="credential-recovery__profile-copy">
        <CredentialProfileMetadata profile={profile} state={state} />
        <CredentialProfileEnrolment
          connectionId={connectionId}
          profileRef={profile.ref}
        />
        <Checkbox
          id={`${connectionId}-credential-profile-${profile.ref}-enrolled`}
          checked={enrolled}
          onChange={(enabled) => state.setEnrollment(profile.ref, enabled)}
          disabled={state.profileMutating.enrollment}
        >
          Use as backup
        </Checkbox>
      </div>
      <CredentialProfileActions profile={profile} state={state} />
    </div>
  );
}

function CredentialProfileMetadata({
  profile,
  state,
}: {
  profile: CredentialProfile;
  state: ReturnType<typeof useCredentialRecoveryState>;
}) {
  const [label, setLabel] = useState(profile.label ?? '');
  return (
    <>
      <div className="credential-recovery__profile-name">
        {profile.label || profile.ref}
      </div>
      {profile.label && (
        <p className="credential-recovery__profile-ref">Ref: {profile.ref}</p>
      )}
      <CredentialProfileLabelEditor
        label={label}
        pending={state.profileMutating.upsert}
        profileRef={profile.ref}
        onChange={setLabel}
        onSave={() => state.upsert(profile.ref, label.trim() || undefined)}
      />
    </>
  );
}

function CredentialProfileLabelEditor({
  label,
  pending,
  profileRef,
  onChange,
  onSave,
}: {
  label: string;
  pending: boolean;
  profileRef: string;
  onChange: (value: string) => void;
  onSave: () => void;
}) {
  return (
    <div className="credential-recovery__profile-actions">
      <input
        className="editor-input"
        aria-label={`Label for ${profileRef}`}
        value={label}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Management label"
      />
      <button
        type="button"
        className="editor-btn editor-btn--ghost"
        disabled={pending}
        onClick={onSave}
      >
        Save label
      </button>
    </div>
  );
}

function CredentialProfileActions({
  profile,
  state,
}: {
  profile: CredentialProfile;
  state: ReturnType<typeof useCredentialRecoveryState>;
}) {
  const applyDisabled =
    state.unsupported ||
    state.applyingRef !== null ||
    Boolean(state.pendingRef);
  return (
    <div className="credential-recovery__profile-actions">
      <button
        type="button"
        className="editor-btn"
        disabled={applyDisabled}
        onClick={() => state.requestApply(profile.ref)}
      >
        {state.applyingRef === profile.ref
          ? 'Switching…'
          : 'Switch to this account'}
      </button>
      <button
        type="button"
        className="editor-btn editor-btn--ghost"
        disabled={state.profileMutating.remove || Boolean(state.pendingRef)}
        onClick={() => state.remove(profile.ref)}
      >
        Remove
      </button>
    </div>
  );
}

function CredentialProfileCreateForm({
  pending,
  onUpsert,
}: {
  pending: boolean;
  onUpsert: (
    ref: string,
    label: string | undefined,
    onSuccess?: () => void,
  ) => void;
}) {
  const [profileRef, setProfileRef] = useState('');
  const [profileLabel, setProfileLabel] = useState('');
  const addProfile = () => {
    const ref = profileRef.trim();
    if (!ref) return;
    onUpsert(ref, profileLabel.trim() || undefined, () => {
      setProfileRef('');
      setProfileLabel('');
    });
  };

  return (
    <div className="credential-recovery__add-row">
      <input
        className="editor-input"
        aria-label="Account reference"
        value={profileRef}
        onChange={(event) => setProfileRef(event.target.value)}
        placeholder="Account reference"
      />
      <input
        className="editor-input"
        aria-label="Account label"
        value={profileLabel}
        onChange={(event) => setProfileLabel(event.target.value)}
        placeholder="Management label (optional)"
      />
      <button
        type="button"
        className="editor-btn"
        disabled={pending || profileRef.trim().length === 0}
        onClick={addProfile}
      >
        {pending ? 'Adding…' : 'Add account'}
      </button>
    </div>
  );
}

function CredentialProfileProvisioning({
  connectionId,
  engineLabel,
  profiles,
  pending,
  result,
  onImport,
}: {
  connectionId: string;
  engineLabel: string;
  profiles: CredentialProfile[];
  pending: boolean;
  result?: {
    copied: string[];
    skipped: Array<unknown>;
    provenanceUpdated: boolean;
  };
  onImport: (ref: string, includeCredentials: boolean) => void;
}) {
  const [includeCredentials, setIncludeCredentials] = useState(false);
  return (
    <fieldset>
      <legend className="editor-label">Import settings</legend>
      <p className="editor-help">
        Copies your global {engineLabel} settings into an account. Sign-in
        credentials are copied only if you check the box below.
      </p>
      <Checkbox
        id={`${connectionId}-credential-profile-include-credentials`}
        checked={includeCredentials}
        onChange={setIncludeCredentials}
      >
        Also copy sign-in credentials into the account
      </Checkbox>
      <div className="credential-recovery__profile-actions">
        {profiles.map((profile) => (
          <button
            key={profile.ref}
            type="button"
            className="editor-btn editor-btn--ghost"
            disabled={pending}
            onClick={() => onImport(profile.ref, includeCredentials)}
          >
            {pending
              ? 'Importing…'
              : `Import into ${profile.label || profile.ref}`}
          </button>
        ))}
      </div>
      {result && <CredentialProfileImportResult result={result} />}
    </fieldset>
  );
}

function CredentialProfileImportResult({
  result,
}: {
  result: {
    copied: string[];
    skipped: Array<unknown>;
    provenanceUpdated: boolean;
  };
}) {
  return (
    <p
      className="credential-recovery__outcome"
      role="status"
      aria-label="Import result"
    >
      Import finished: {result.copied.length}{' '}
      {result.copied.length === 1 ? 'item' : 'items'} copied,{' '}
      {result.skipped.length} {result.skipped.length === 1 ? 'item' : 'items'}{' '}
      skipped.{' '}
      {result.provenanceUpdated
        ? 'This account is marked as imported.'
        : 'Nothing was copied, so this account is not marked as imported.'}
    </p>
  );
}

function CredentialRecoveryPolicy({
  connectionId,
  automatic,
  unsupported,
  pending,
  onChange,
}: {
  connectionId: string;
  automatic: boolean;
  unsupported: boolean;
  pending: boolean;
  onChange: (enabled: boolean) => void;
}) {
  return (
    <fieldset>
      <legend className="editor-label">Automatic switching</legend>
      <Checkbox
        id={`${connectionId}-credential-recovery-automatic`}
        checked={automatic}
        onChange={onChange}
        disabled={unsupported || pending}
      >
        Switch to a backup account when this one hits a usage or rate limit
      </Checkbox>
      <p className="editor-help">
        {unsupported
          ? "This engine can't switch accounts automatically."
          : 'Only accounts marked as backup are used.'}
      </p>
    </fieldset>
  );
}

function CredentialRecoveryErrors({ errors }: { errors: unknown[] }) {
  const messages = [
    ...new Set(errors.map(mutationErrorMessage).filter(Boolean)),
  ];
  return messages.length > 0 ? (
    <div className="credential-recovery__errors" aria-live="assertive">
      {messages.map((message) => (
        <p className="editor-error" role="alert" key={message}>
          {message}
        </p>
      ))}
    </div>
  ) : null;
}

function mutationErrorMessage(error: unknown): string | null {
  if (!error) return null;
  return describeStationFailure(error).body;
}
