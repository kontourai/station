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
  useModelConnectionsQuery,
  useReconnectACPConnectionMutation,
  useSaveAgentConnectionMutation,
  useSetCredentialProfileEnrollmentMutation,
  useSetCredentialRecoveryAutomaticPolicyMutation,
  useSkillsQuery,
  useSmokeAgentConnectionMutation,
  useTestAgentConnectionMutation,
  useUpdateACPConnectionMutation,
  useUpsertCredentialProfileMutation,
} from '@kontourai/station-sdk';
import { useEngineSignInCheckMutation } from '@kontourai/station-sdk/engine-sign-in';
import { useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ActionRow } from '../components/ActionRow';
import { ACPConnectionDetailsField } from '../components/acp-connections/ACPConnectionDetailsField';
import { EngineStationTools } from '../components/acp-connections/EngineStationTools';
import { Button } from '../components/Button';
import { Checkbox } from '../components/Checkbox';
import { ConnectionReadinessNotice } from '../components/connections/ConnectionReadinessNotice';
import { DisclosureToggle } from '../components/DisclosureToggle';
import { EngineInstallTerminal } from '../components/engine-install/EngineInstallTerminal';
import { NativeEngineInstall } from '../components/engine-install/NativeEngineInstall';
import { PublicRegistryUpdateNotice } from '../components/engine-install/PublicRegistry';
import { EngineSignInPanel } from '../components/engine-sign-in/EngineSignInPanel';
import { hostLabel } from '../components/host-action/host-action-copy';
import { BrandIcon } from '../components/icons/BrandIcon';
import { RefreshGlyph } from '../components/icons/Glyph';
import {
  ManagedEngineNotice,
  managedEnvironmentLocked,
} from '../components/ManagedEngineNotice';
import { ConfirmModal } from '../components/modals/ConfirmModal';
import { PageFrameActions } from '../components/page-frame';
import { StatusChip } from '../components/StatusChip';
import {
  describeReadFailure,
  Empty,
  ErrorState,
  SkeletonBlock,
} from '../components/state';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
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
  runtimeCatalogVisibleModels,
} from '../utils/execution';
import { formatBytes } from '../utils/formatBytes';
import { modelOptionLabel } from '../utils/modelCapabilities';
import { describeStationFailure } from '../utils/stationFailure';
import { CredentialProfileEnrolment } from './CredentialProfileEnrolment';
import { CredentialProfileAccess } from './CredentialProfileLoginProfiles';
import { useCustomizeDetailHeader } from './CustomizeSectionFrame';
import {
  deriveConnectionHealth,
  engineHealthInput,
} from './connections-hub/connection-health';
import { CustomizeDetailTitle } from './customize/CustomizeDetailTitle';
import { EngineAccountCard, EngineActivity } from './EngineAccountOverview';
import { EngineAddFlow, type NotConnectedEngine } from './EngineAddFlow';
import { EngineAbout } from './engines/EngineAbout';
import { EngineAccountsRunOut } from './engines/EngineAccountsRunOut';
import { EngineDetails } from './engines/EngineDetails';
import { EngineRunsThrough } from './engines/EngineRunsThrough';
import {
  isProxyEngine,
  proxyFormatRefusalWords,
} from './engines/engine-proxy-format';
import { describeEngine } from './engines/engine-rows';
import { NotConnectedEngineDetail } from './NotConnectedEngineDetail';
import type { ProviderConnection } from './provider-settings/types';
import './PluginManagementView.css';
import './engines/EnginePage.css';
import './page-layout.css';
import './editor-layout.css';

interface AgentConnectionViewProps {
  /** The engine this page shows; `new` opens the add flow. */
  selectedRuntimeId: EngineConnectionId | string;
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

/**
 * Names the engine's page in the Customize frame's header: its mark, name and
 * state as the one title, and its description under it. Rendered only while an
 * engine is on screen, so the frame keeps the list's header otherwise.
 */
function EngineHeader({
  detail,
}: {
  detail: Parameters<typeof useCustomizeDetailHeader>[0];
}) {
  useCustomizeDetailHeader(detail);
  return null;
}

export function AgentConnectionView({
  selectedRuntimeId,
  addChoiceId,
  agents = [],
  onNavigate,
}: AgentConnectionViewProps) {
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

  const selectedEngineConnectionId = !isAddRoute
    ? engineConnectionId(selectedRuntimeId)
    : undefined;
  // The canonical detail is always read for the selected id: the inventories
  // are read separately and either can lag, so neither one's list decides
  // whether the engine exists. The registered record is the engine's whenever
  // that read finds it.
  const {
    data: runtime,
    isLoading: runtimeLoading,
    error: runtimeReadError,
    refetch: refetchRuntime,
  } = useAgentConnectionQuery(selectedEngineConnectionId, {
    enabled: !!selectedEngineConnectionId,
  });
  // A saved engine that never connected has no runtime record to read (its
  // read is a 404): it is shown from the not-connected list instead, and only
  // once the canonical read has confirmed that absence. A read that failed any
  // other way (a timeout, a server error) says nothing about the engine: the
  // saved row must not stand in for an engine that may well be registered.
  const runtimeReadStatus = (runtimeReadError as { status?: number } | null)
    ?.status;
  const runtimeReadFailed = !!runtimeReadError && runtimeReadStatus !== 404;
  // Absence is an explicit 404, never a missing error: a query that is paused
  // before its fetch has no data and no error, and says nothing about the engine.
  // No data and no error is a read that has not happened yet (loading, or
  // paused before its fetch), not an engine that is absent.
  const runtimeNotYetRead =
    !!selectedEngineConnectionId && !runtime && !runtimeReadError;
  const selectedNeverConnected =
    !runtime &&
    runtimeReadStatus === 404 &&
    notConnected.some(
      (engine) => engine.connection.id === selectedEngineConnectionId,
    );

  // One predicate for every off-engine sentence on this page: the connection
  // the page shows is turned off (a switch, or Station's ACP switch).
  const engineOn = runtime?.enabled !== false;

  const [dirty, setDirty] = useState(false);
  const { guard, DiscardModal } = useUnsavedGuard(dirty);
  const seededConnectionId = useRef<string | null>(null);
  // The engine the form shows now, and whether its last save was refused
  // because the engine saves another way. A late refusal is shown only for the
  // engine that was submitted.
  const shownConnectionId = useRef<string | null>(null);
  const [routeRefused, setRouteRefused] = useState(false);

  useEffect(() => {
    shownConnectionId.current = form?.id ?? null;
    // A refusal belongs to the engine it was shown for.
    setRouteRefused(false);
  }, [form?.id]);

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
    onError: (mutationError: Error, submitted) => {
      // A user ACP connection that reached the generic save is refused before
      // anything is written. Nothing is sent again: the person reloads what
      // Station knows about the engine and saves again from there. A refusal
      // for an engine that is no longer on screen is not this view's to show.
      if ((mutationError as { code?: string }).code === 'use_engine_route') {
        if (submitted?.connection.id === shownConnectionId.current) {
          setError(null);
          setRouteRefused(true);
        }
        return;
      }
      setError(
        (form && isProxyEngine(form.type)
          ? proxyFormatRefusalWords(mutationError, form.type, form.name)
          : undefined) ?? describeStationFailure(mutationError).body,
      );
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
  const updateAcp = useUpdateACPConnectionMutation();
  const hostScope = useHostRequestAuthorityScope();
  // The sign-in options are read by the sign-in check, not by the reconnect:
  // Retry check asks for both, so the line under it that says the options
  // could not be listed is answered by the control it names.
  const signInCheck = useEngineSignInCheckMutation(
    selectedAcpConnectionId ?? '',
    hostScope as NonNullable<typeof hostScope>,
  );
  const retryEngineCheck = (id: string) => {
    reconnectMutation.mutate(id);
    if (hostScope) signInCheck.mutate();
  };
  const queryClient = useQueryClient();
  /**
   * Where a save goes is read from the connection's own canonical detail, never
   * from the ACP inventory (a separate read that can lag, fail or come back
   * empty): a user ACP engine's name, Enabled switch and default model belong
   * to its ACP route, and every other engine's settings are saved by the
   * generic connection save. Until the detail is read (still loading, or its
   * read failed) the owner is unknown, and Save says so instead of guessing.
   */
  const saveOwner: 'acp' | 'generic' | 'unknown' =
    !form || !runtime || runtime.id !== form.id || runtimeReadFailed
      ? 'unknown'
      : runtime.type === 'acp'
        ? 'acp'
        : 'generic';
  const saveBlockedReason =
    saveOwner !== 'unknown'
      ? null
      : runtimeReadFailed
        ? "Save is off because Station couldn't read where this engine saves. Retry reading it."
        : 'Save is off until Station has read where this engine saves.';

  /** The fields the ACP route saves, as the form differs from the saved record. */
  function acpUpdatesFor(
    current: AgentConnectionViewData,
    saved: AgentConnectionViewData,
  ) {
    const updates: Record<string, unknown> = {};
    if (current.enabled !== saved.enabled) updates.enabled = current.enabled;
    if (current.name !== saved.name) updates.name = current.name;
    const savedModel = String(saved.config?.defaultModel ?? '').trim();
    const formModel = String(current.config?.defaultModel ?? '').trim();
    if (formModel !== savedModel) updates.config = { defaultModel: formModel };
    return updates;
  }

  function saveThroughAcp() {
    if (!form || !runtime) return;
    const acpUpdates = acpUpdatesFor(form, runtime);
    if (Object.keys(acpUpdates).length === 0) {
      setDirty(false);
      setError(null);
      return;
    }
    const formModel = String(form.config?.defaultModel ?? '').trim();
    updateAcp.mutate(
      { id: form.id, updates: acpUpdates },
      {
        onSuccess: (updated) => {
          const settled = {
            ...form,
            enabled: updated?.enabled ?? runtime.enabled ?? form.enabled,
            name: updated?.name ?? form.name,
          };
          if ('enabled' in acpUpdates && updated?.enabled !== form.enabled) {
            if (shownConnectionId.current !== settled.id) return;
            setForm(settled);
            setError(
              `Station couldn't turn ${form.name} ${form.enabled ? 'on' : 'off'}. It is still ${updated?.enabled === false ? 'off' : 'on'}.`,
            );
            return;
          }
          // The ACP route's answer is the saved state. The engine's record
          // takes it now, so the form re-seeding from it does not show the old
          // values until the re-read lands.
          queryClient.setQueryData<AgentConnectionViewData | null>(
            ['connections', form.id],
            (record) => {
              if (!record) return record;
              const config = { ...record.config };
              if ('config' in acpUpdates) {
                if (formModel) config.defaultModel = formModel;
                else delete config.defaultModel;
              }
              return {
                ...record,
                enabled: settled.enabled,
                name: settled.name,
                config,
              };
            },
          );
          // The engine on screen may have changed while this was in flight:
          // the saved record above is updated, the form below is not.
          if (shownConnectionId.current !== settled.id) return;
          setForm(settled);
          setDirty(false);
          seededConnectionId.current = settled.id;
          setError(null);
        },
        onError: (mutationError: Error) => {
          if (shownConnectionId.current !== form.id) return;
          setError(describeStationFailure(mutationError).body);
        },
      },
    );
  }

  function saveForm() {
    if (!form || saveOwner === 'unknown') return;
    setRouteRefused(false);
    if (saveOwner === 'acp') {
      saveThroughAcp();
      return;
    }
    saveMutation.mutate({ connection: form, isNew: false });
  }
  // #4520: what the machine's managed policy says about each engine row.
  const managedStateFor = useManagedEngineStateFor();
  const selectedManagedState = form ? managedStateFor(form) : null;

  // #1054 stopped excluding Station here: the Station engine is a row this
  // view legitimately shows, and its test asserts so. This branch renames the
  // binding and must not reinstate the filter that rename predates.
  const externalEngines = runtimes;
  const addedEngineNames = useMemo(
    () =>
      externalEngines
        .filter(isAddedEngine)
        .map((connection) =>
          connectionEngineId(connection) === 'station'
            ? "Station's own engine"
            : connection.name,
        ),
    [externalEngines],
  );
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
  const selectedNotConnected =
    repair && repair.engine.connection.id === selectedRuntimeId
      ? repair.engine
      : selectedNeverConnected
        ? notConnected.find(
            ({ connection }) => connection.id === selectedRuntimeId,
          )
        : undefined;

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
  // The word and tone the Engines list shows for this engine, so the page's
  // status and the engine's row cannot disagree.
  const { data: providerList = [] } = useModelConnectionsQuery();
  const pageStatus = form
    ? describeEngine(
        form,
        providerList as ProviderConnection[],
        selectedManagedState?.disallowed === true,
      ).status
    : null;
  // "Retry check" repairs a check that failed. A ready engine is checked with
  // Check connection and an off one by the sign-in panel's own Check again, so
  // each engine is offered one check, not two; a policy refusal has no repair.
  const offersRetryCheck =
    health !== null &&
    health.verdict !== 'ready' &&
    health.verdict !== 'off' &&
    !selectedManagedState?.disallowed;
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const devicePresentation = useDevicePresentation();
  const visibleModels = runtimeCatalogVisibleModels(form);
  const reportedModelCount = visibleModels.length;
  // Off and nothing listed: the list is empty because Station did not ask.
  const modelsNotListedWhileOff =
    !engineOn &&
    (runtimeCatalog?.source ?? 'none') === 'none' &&
    reportedModelCount === 0;

  const [checkOpen, setCheckOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedId = useId();
  // Claude Code, Codex and Muse have accounts of their own to show, unless the
  // engine goes through a saved provider's key instead.
  const accountEngine: 'claude' | 'codex' | 'muse' | undefined =
    form &&
    !form.config.proxyConnectionId &&
    (form.type === 'claude' || form.type === 'codex' || form.type === 'muse')
      ? form.type
      : undefined;
  const engineIdOfForm = form ? connectionEngineId(form) : undefined;
  const proxyId =
    typeof form?.config.proxyConnectionId === 'string'
      ? form.config.proxyConnectionId
      : '';
  const proxyName = (providerList as ProviderConnection[]).find(
    (provider) => provider.id === proxyId,
  )?.name;
  // Where the engine's sign-in lives, in the words Details and Runs through
  // share: a saved provider's key, or the engine's own on this computer.
  const signInOwner = !form
    ? ''
    : proxyId
      ? proxyName
        ? `${proxyName}'s key, saved in Station`
        : "A saved provider's key"
      : engineIdOfForm === 'station'
        ? "Station's own"
        : `${form.name}'s own, on ${hostLabel(devicePresentation)}`;
  const registryEntry = acpRegistryEntries.find(
    (entry) =>
      entry.installed &&
      entry.id === (selectedAcpConnection?.registryId ?? form?.id),
  );
  // The listed version is the installed one only while the saved connection
  // still matches the listing.
  const reportedVersion =
    registryEntry?.publicRegistry && !registryEntry.publicRegistry.update
      ? registryEntry.publicRegistry.version
      : undefined;
  const formName = form?.name;
  const formId = form?.id;
  const formIcon =
    typeof form?.config.icon === 'string' ? form.config.icon : undefined;
  const statusLabel = pageStatus?.label;
  const statusTone = pageStatus?.tone;
  const formDescription = form?.description?.trim() || undefined;
  const notConnectedName = selectedNotConnected?.connection.name;
  const detailHeader = useMemo(
    () => ({
      title:
        formName && formId ? (
          <CustomizeDetailTitle
            icon={
              <BrandIcon
                name={formName}
                id={formId}
                engineId={engineIdOfForm}
                icon={formIcon}
                size={24}
              />
            }
            name={formName}
            status={
              statusLabel && statusTone ? (
                <StatusChip tone={statusTone}>{statusLabel}</StatusChip>
              ) : undefined
            }
          />
        ) : (
          (notConnectedName ?? 'Engine')
        ),
      subtitle: formName ? formDescription : undefined,
    }),
    [
      formName,
      formId,
      engineIdOfForm,
      formIcon,
      statusLabel,
      statusTone,
      formDescription,
      notConnectedName,
    ],
  );

  if (isAddRoute)
    return (
      <div className="engine-setup-flow page-measure">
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
          added={addedEngineNames}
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
          onRefresh={() => {
            void refetchCatalog();
            void refetchRegistry();
            void refetchRuntimes();
          }}
        />
      </div>
    );

  return (
    <div className="engine-page">
      {form && repair?.engine.connection.id !== selectedRuntimeId ? (
        <>
          <EngineHeader detail={detailHeader} />
          <PageFrameActions>
            <ActionRow
              primary={
                offersRetryCheck && selectedAcpConnectionId ? (
                  <Button
                    onClick={() => retryEngineCheck(selectedAcpConnectionId)}
                    pending={
                      reconnectMutation.isPending || signInCheck.isPending
                    }
                  >
                    <RefreshGlyph /> Retry check
                  </Button>
                ) : engineOn && health?.verdict !== 'off' ? (
                  <Button
                    onClick={() => setCheckOpen(true)}
                    pending={testMutation.isPending}
                    disabled={dirty}
                    aria-describedby={
                      dirty ? 'engine-check-blocked' : undefined
                    }
                  >
                    <RefreshGlyph /> Check connection
                  </Button>
                ) : undefined
              }
              overflow={
                selectedAcpConnection &&
                selectedAcpConnection.source !== 'plugin' &&
                !selectedManagedState?.pin?.locked
                  ? [
                      {
                        key: 'remove-engine',
                        label: 'Remove engine',
                        tone: 'danger',
                        onSelect: () => openRemove(form.id, form.name),
                      },
                    ]
                  : []
              }
              overflowLabel={`Manage ${form.name}`}
            />
          </PageFrameActions>
          <div className="page-columns">
            <div className="page-columns__main">
              {/* The one place a check's answer is said. */}
              {testMutation.data &&
                testMutation.data.smoke.testedAt ===
                  form.readinessEvidence?.smoke.testedAt && (
                  <p className="engine-page__status" role="status">
                    {testMutation.data.smoke.status === 'passed'
                      ? `Connected. ${form.name} answered.`
                      : `${form.name} didn't answer. Check its settings under Advanced, then try again.`}
                  </p>
                )}
              {testMutation.error && (
                <p className="engine-page__status" role="status">
                  {describeStationFailure(testMutation.error).body}
                </p>
              )}
              {dirty && engineOn && (
                <p className="engine-page__quiet" id="engine-check-blocked">
                  Save your changes under Advanced first.
                </p>
              )}
              {error && (
                <p className="editor-error" role="alert">
                  {error}
                </p>
              )}
              {routeRefused && (
                <ErrorState
                  variant="compact"
                  title="Nothing was saved"
                  description="Station saves this engine's settings another way. Reload the page and save again."
                  action={
                    <Button
                      size="sm"
                      onClick={() => {
                        setRouteRefused(false);
                        void refetchRuntime();
                      }}
                    >
                      Reload
                    </Button>
                  }
                />
              )}
              <ManagedEngineNotice state={selectedManagedState} />
              {/* #4520: a policy-disallowed engine is explained by the managed
                  notice; "turn this on" would offer a fix the policy refuses. */}
              {health?.verdict !== 'ready' &&
                health?.verdict !== 'off' &&
                !selectedManagedState?.disallowed && (
                  <ConnectionReadinessNotice
                    variant="callout"
                    failing={health?.verdict === 'failing'}
                    ariaLabel={`${form.name} readiness`}
                    readiness={health?.label ?? ''}
                    detail={health?.reason ?? ''}
                    kind="agent"
                    prerequisites={form.prerequisites}
                    devicePresentation={devicePresentation}
                  />
                )}
              <PublicRegistryUpdateNotice entry={registryEntry} />
              {(form.type === 'claude' || form.type === 'codex') && (
                <EngineRunsThrough
                  managedLocked={managedEnvironmentLocked(selectedManagedState)}
                  connection={form}
                  engineName={form.name}
                  engine={form.type}
                  savedProxyId={
                    typeof runtime?.config.proxyConnectionId === 'string'
                      ? runtime.config.proxyConnectionId
                      : ''
                  }
                  saving={saveMutation.isPending}
                  onChange={(config) => setField('config', config)}
                  onSave={saveForm}
                />
              )}
              {accountEngine && (
                <EngineAccountCard
                  connectionId={form.id}
                  engine={accountEngine}
                  engineOn={engineOn}
                />
              )}
              {selectedAcpConnectionId && (
                <EngineSignInPanel
                  variant="section"
                  connectionId={selectedAcpConnectionId}
                  // A turned-off engine's page runs nothing and starts no
                  // sign-in; its "Check again" runs the check.
                  engineOn={engineOn}
                  repairedByPage={offersRetryCheck}
                  onSignedIn={() =>
                    reconnectMutation.mutate(selectedAcpConnectionId)
                  }
                />
              )}
              {/* Install sits under Sign-in: while the program is missing it holds the page's fix. Once installed it folds to "What the installer printed". */}
              {(form.type === 'claude' || form.type === 'codex') &&
              !form.config.proxyConnectionId ? (
                <NativeEngineInstall
                  pageLevel
                  engineId={connectionEngineId(form) ?? form.type}
                  onChecked={() => void refetchRuntimes()}
                />
              ) : null}
              {selectedAcpConnection?.installerId ? (
                <EngineInstallTerminal
                  pageLevel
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
                <EngineStationTools
                  variant="section"
                  connectionId={selectedAcpConnectionId}
                />
              ) : null}
              <EngineAbout connection={form} />
              {accountEngine && (
                <EngineActivity
                  connectionId={form.id}
                  engine={accountEngine}
                  engineOn={engineOn}
                />
              )}
              <div className="page-disclosure">
                <DisclosureToggle
                  expanded={advancedOpen}
                  onToggle={() => setAdvancedOpen((value) => !value)}
                  controls={advancedId}
                >
                  Advanced
                </DisclosureToggle>
                {advancedOpen && (
                  <div
                    id={advancedId}
                    className="provider-detail__advanced-fields"
                  >
                    <div className="editor-field">
                      <label
                        className="editor-label"
                        htmlFor="agent-default-model"
                      >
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
                              {String(form.config.defaultModel)} (not currently
                              listed)
                            </option>
                          )}
                        {runtimeCatalogVisibleModels(form).map((model) => (
                          <option key={model.id} value={model.id}>
                            {modelOptionLabel(model, true)}
                          </option>
                        ))}
                      </select>
                      {dirty && (
                        <p className="editor-help">
                          Save changes before refreshing.
                        </p>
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
                          dirty ||
                          refreshMutation.isPending ||
                          modelsNotListedWhileOff
                        }
                      >
                        {refreshMutation.isPending
                          ? 'Refreshing…'
                          : 'Refresh models'}
                      </button>
                      {refreshMutation.variables === form.id &&
                        refreshMutation.error && (
                          <p className="editor-error" role="status">
                            Couldn’t refresh models.{' '}
                            {describeStationFailure(refreshMutation.error).body}
                          </p>
                        )}
                    </div>

                    <div className="editor-field">
                      <label
                        className="editor-label"
                        htmlFor="agent-provider-name"
                      >
                        Name
                      </label>
                      <input
                        id="agent-provider-name"
                        className="editor-input"
                        value={form.name}
                        onChange={(event) =>
                          setField('name', event.target.value)
                        }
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
                        {/* The effective switch's word, as the pill beside the
                        name says it, not the raw stored status. */}
                        {health?.verdict === 'off' && pageStatus
                          ? pageStatus.label
                          : connectionStatusLabel(form.status)}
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
                              {continuity.resume === 'same-session'
                                ? 'Yes'
                                : 'No'}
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
                          onToggle={(value) =>
                            setConfigField('useAppHome', value)
                          }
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
                              {capabilityInventory.slashCommands.map(
                                (command) => (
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
                                ),
                              )}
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
                            const chip = prerequisiteChip(item, engineOn);
                            return (
                              <div
                                key={item.id}
                                className="plugins__registry-item"
                              >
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
                                          fontSize: 'var(--st-meta)',
                                          color: 'var(--text-secondary)',
                                        }}
                                      >
                                        {item.installGuide.steps.map(
                                          (step, i) => (
                                            <li
                                              key={i}
                                              style={{ marginBottom: 4 }}
                                            >
                                              {step}
                                            </li>
                                          ),
                                        )}
                                      </ol>
                                      {item.installGuide.links?.map(
                                        (link, i) => (
                                          <a
                                            key={i}
                                            href={link}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            style={{
                                              display: 'inline-block',
                                              marginTop: 4,
                                              marginRight: 12,
                                              fontSize: 'var(--st-meta)',
                                              color: 'var(--accent-primary)',
                                            }}
                                          >
                                            Documentation →
                                          </a>
                                        ),
                                      )}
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
                        disabled={
                          saveMutation.isPending || resetMutation.isPending
                        }
                      >
                        {resetMutation.isPending
                          ? 'Resetting…'
                          : 'Reset to defaults'}
                      </button>
                    </div>
                    <div className="editor-field">
                      {dirty && (
                        <Button
                          onClick={saveForm}
                          pending={
                            saveMutation.isPending || updateAcp.isPending
                          }
                          disabled={
                            saveMutation.isPending ||
                            updateAcp.isPending ||
                            resetMutation.isPending ||
                            saveOwner === 'unknown'
                          }
                          aria-describedby={
                            saveBlockedReason ? 'agent-save-blocked' : undefined
                          }
                        >
                          Save
                        </Button>
                      )}
                      {saveBlockedReason && (
                        <p className="editor-help" id="agent-save-blocked">
                          {saveBlockedReason}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
            <aside className="page-columns__aside">
              <EngineDetails
                connection={form}
                engineOn={engineOn}
                signInOwner={signInOwner}
                version={reportedVersion}
              />
              {accountEngine && <EngineAccountsRunOut connectionId={form.id} />}
            </aside>
          </div>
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

          <ConfirmModal
            isOpen={checkOpen}
            title={`Check ${form.name}'s connection`}
            message={`Station sends ${form.name} one short message. It uses a little of the account's allowance.`}
            confirmLabel="Check"
            cancelLabel="Cancel"
            onCancel={() => setCheckOpen(false)}
            onConfirm={() => {
              setCheckOpen(false);
              testMutation.mutate({
                id: engineConnectionId(form.id),
                confirmed: true,
              });
            }}
          />
        </>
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
      ) : runtimeLoading ||
        isLoading ||
        unregisteredPending ||
        runtimeNotYetRead ? (
        <SkeletonBlock count={3} label="Loading this engine" />
      ) : runtimesError || runtimeReadFailed ? (
        <ErrorState
          variant="compact"
          title="Couldn't read this engine"
          description="Station could not ask its engines how they are."
          action={
            <Button
              size="sm"
              onClick={() => {
                void refetchRuntimes();
                void refetchRuntime();
              }}
            >
              Retry
            </Button>
          }
        />
      ) : (
        <Empty
          variant="compact"
          label="This engine isn't here"
          description="It may have been removed. Go back to Engines to see what Station has."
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
    </div>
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
