import {
  type EngineConnectionId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import {
  appHomeActive,
  engineProgramCommand,
  hasConfigurableEngineProgram,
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
  useDeleteACPConnectionMutation,
  useDeleteAgentConnectionMutation,
  useDeleteCredentialProfileMutation,
  useEngineConnectionsQuery,
  useImportAppHomeSnapshotMutation,
  useImportCredentialProfileSnapshotMutation,
  useModelConnectionsQuery,
  useReconnectACPConnectionMutation,
  useRecordNewChatDefaultMutation,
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
import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ActionRow, type OverflowAction } from '../components/ActionRow';
import { ACPConnectionDetailsField } from '../components/acp-connections/ACPConnectionDetailsField';
import { EngineStationTools } from '../components/acp-connections/EngineStationTools';
import { useStartChatWithEngine } from '../components/acp-connections/useStartChatWithEngine';
import { Button } from '../components/Button';
import { Checkbox } from '../components/Checkbox';
import { ConnectionReadinessNotice } from '../components/connections/ConnectionReadinessNotice';
import { DisclosureToggle } from '../components/DisclosureToggle';
import { EngineInstallTerminal } from '../components/engine-install/EngineInstallTerminal';
import { NativeEngineInstall } from '../components/engine-install/NativeEngineInstall';
import { PublicRegistryUpdateNotice } from '../components/engine-install/PublicRegistry';
import { asksForSignIn } from '../components/engine-sign-in/account-sign-in-engine';
import { EngineSignInButton } from '../components/engine-sign-in/EngineSignInButton';
import { EngineSignInPanel } from '../components/engine-sign-in/EngineSignInPanel';
import {
  useMayNotSignIn,
  useRunsOnSavedAccount,
} from '../components/engine-sign-in/useMayNotSignIn';
import { hostLabel } from '../components/host-action/host-action-copy';
import { InlineLink } from '../components/InlineLink';
import { BrandIcon } from '../components/icons/BrandIcon';
import { RefreshGlyph } from '../components/icons/Glyph';
import {
  ManagedEngineNotice,
  managedEnvironmentLocked,
} from '../components/ManagedEngineNotice';
import { ConfirmModal } from '../components/modals/ConfirmModal';
import { useNewChatDefaultChoices } from '../components/NewChatDefaultChooser';
import { PageSectionGroup } from '../components/PageSection';
import { PageFrameActions } from '../components/page-frame';
import { StatusChip } from '../components/StatusChip';
import {
  describeReadFailure,
  Empty,
  ErrorState,
  SkeletonBlock,
} from '../components/state';
import { Tag } from '../components/Tag';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import {
  type ACPConnectionInfo,
  useACPConnectionRegistry,
  useACPConnections,
  useUnregisteredACPConnections,
} from '../hooks/useACPConnections';
import { useDevicePresentation } from '../hooks/useDevicePresentation';
import {
  accountSwitchWarning,
  useEngineAccountRead,
  useEngineRecovery,
} from '../hooks/useEngineRecovery';
import { useManagedEngineStateFor } from '../hooks/useManagedEngines';
import { chatEngineConnectionId } from '../hooks/useNewChatDefaultEngineId';
import { useSetEngineEnabled } from '../hooks/useSetEngineEnabled';
import { useSurfaceVisibilityFlags } from '../hooks/useSurfaceVisibilityFlags';
import type { AgentSummary, NavigationView } from '../types';
import { engineSettingsForSave } from '../utils/engineSettingsForSave';
import { connectionEngineId } from '../utils/execution';
import { formatBytes } from '../utils/formatBytes';
import { describeStationFailure } from '../utils/stationFailure';
import {
  authStateLabels,
  CredentialProfileEnrolment,
} from './CredentialProfileEnrolment';
import { CredentialProfileAccess } from './CredentialProfileLoginProfiles';
import { useCustomizeDetailHeader } from './CustomizeSectionFrame';
import {
  deriveConnectionHealth,
  engineHealthInput,
  UNCLEAR_ANSWER,
} from './connections-hub/connection-health';
import { CustomizeDetailTitle } from './customize/CustomizeDetailTitle';
import { EngineAccountCard, EngineActivity } from './EngineAccountOverview';
import { EngineAddFlow, type NotConnectedEngine } from './EngineAddFlow';
import { EngineAbout } from './engines/EngineAbout';
import { EngineAccountsRunOut } from './engines/EngineAccountsRunOut';
import { EngineCheckHelp } from './engines/EngineCheckHelp';
import { EngineDetails } from './engines/EngineDetails';
import { EngineModels } from './engines/EngineModels';
import { EnginePrerequisites } from './engines/EnginePrerequisites';
import { EngineProgramPathField } from './engines/EngineProgramPathField';
import { EngineRunsThrough } from './engines/EngineRunsThrough';
import { ENGINE_LAUNCH_SETTINGS_PREVIEW_ID } from './engines/engine-launch-settings-preview';
import {
  isProxyEngine,
  proxyFormatRefusalWords,
  routeConfig,
} from './engines/engine-proxy-format';
import { engineRepair, REPAIR_LABEL } from './engines/engine-repair';
import { describeEngine } from './engines/engine-rows';
import { NotConnectedEngineDetail } from './NotConnectedEngineDetail';
import type { ProviderConnection } from './provider-settings/types';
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

export function AgentConnectionView(props: AgentConnectionViewProps) {
  const hostScope = useHostRequestAuthorityScope();
  // A command draft, repair or confirmation belongs to one Station account.
  return (
    <EngineConnectionPage
      key={JSON.stringify([
        hostScope?.apiBase,
        hostScope?.authorityKey,
        props.selectedRuntimeId,
      ])}
      {...props}
      hostScope={hostScope}
    />
  );
}

function EngineConnectionPage({
  hostScope,
  selectedRuntimeId,
  addChoiceId,
  agents = [],
  onNavigate,
}: AgentConnectionViewProps & {
  hostScope: ReturnType<typeof useHostRequestAuthorityScope>;
}) {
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
  const form = runtime ?? null;
  const selectedNeverConnected =
    !runtime &&
    runtimeReadStatus === 404 &&
    notConnected.some(
      (engine) => engine.connection.id === selectedEngineConnectionId,
    );

  // One predicate for every off-engine sentence on this page: the connection
  // the page shows is turned off (a switch, or Station's ACP switch).
  const engineOn = runtime?.enabled !== false;

  const {
    setEnabled,
    pendingId: switchingId,
    error: switchError,
  } = useSetEngineEnabled();
  const defaultChoices = useNewChatDefaultChoices();
  const recordDefault = useRecordNewChatDefaultMutation();
  const [removing, setRemoving] = useState<{
    id: AgentConnectionViewData['id'];
    name: string;
    acp: boolean;
  } | null>(null);

  function finishRemove(id: string) {
    if (!hostScope?.isCurrent()) return;
    setRemoving(null);
    if (id === selectedRuntimeId) onNavigate({ type: 'connections-engines' });
  }

  const removeAgent = useDeleteAgentConnectionMutation({
    requestScope: hostScope,
    onSuccess: (_result, id) => finishRemove(id),
  });
  const removeAcp = useDeleteACPConnectionMutation({
    requestScope: hostScope,
    onSuccess: (_result, id) => finishRemove(id),
  });
  const removePending = removeAcp.isPending || removeAgent.isPending;
  const removeError = removeAcp.error ?? removeAgent.error;
  const affectedAgents = agents.filter(
    (agent) => form !== null && agent.execution?.agentConnectionId === form.id,
  );

  const testMutation = useSmokeAgentConnectionMutation({
    requestScope: hostScope,
  });
  const connectMutation = useTestAgentConnectionMutation({
    requestScope: hostScope,
  });
  // Two presses before the button is drawn as busy would send two messages.
  const checkRunning = useRef(false);
  const sendCheck = (id: string) => {
    if (checkRunning.current || !hostScope?.isCurrent()) return;
    checkRunning.current = true;
    testMutation.mutate(
      { id: engineConnectionId(id), confirmed: true },
      {
        onSettled: () => {
          checkRunning.current = false;
        },
      },
    );
  };

  // Connect the saved ACP connection again, including one without a live probe.
  const { data: acpBridgeConnections } = useACPConnections();
  const reconnectMutation = useReconnectACPConnectionMutation({
    requestScope: hostScope,
    onSuccess: () => {
      if (!hostScope?.isCurrent()) return;
      setError(null);
      // The engine's readiness travels through the engine-connections
      // projection, not the ACP status query the mutation invalidates.
      void refetchRuntimes();
    },
    onError: (mutationError: Error) => {
      if (!hostScope?.isCurrent()) return;
      setError(describeStationFailure(mutationError).body);
      // A failed check changed the engine's readiness too; re-read it so the
      // status beside this message does not keep saying Ready.
      void refetchRuntimes();
    },
  });
  const selectedAcpConnection = form
    ? (acpBridgeConnections?.find((entry) => entry.id === form.id) ?? null)
    : null;
  const selectedAcpConnectionId = selectedAcpConnection?.id ?? null;
  const updateAcp = useUpdateACPConnectionMutation({ requestScope: hostScope });
  // The sign-in options are read by the sign-in check, not by the reconnect:
  // Connect again asks for both, so the line under it that says the options
  // could not be listed is answered by the control it names.
  const signInCheck = useEngineSignInCheckMutation(
    selectedAcpConnectionId ?? '',
    hostScope as NonNullable<typeof hostScope>,
  );
  const connectAgain = (id: string) => {
    if (!hostScope?.isCurrent()) return;
    if (id !== selectedAcpConnectionId) {
      connectMutation.mutate(engineConnectionId(id));
      return;
    }
    reconnectMutation.mutate(id);
    signInCheck.mutate();
  };
  const queryClient = useQueryClient();
  const save = useSaveAgentConnectionMutation({ requestScope: hostScope });
  const saving = save.isPending || updateAcp.isPending;
  const [commit, setCommit] = useState<{
    id: string;
    section: 'models' | 'advanced' | 'provider';
    error?: unknown;
  } | null>(null);
  const [routeRefusedId, setRouteRefusedId] = useState<string | null>(null);
  const activeCommit = commit?.id === form?.id ? commit : null;
  useEffect(() => {
    if (!activeCommit || activeCommit.error) return;
    const timer = setTimeout(() => setCommit(null), 2500);
    return () => clearTimeout(timer);
  }, [activeCommit]);

  const controlsDisabled =
    !hostScope ||
    saving ||
    switchingId !== null ||
    removePending ||
    runtimeReadFailed;
  const pageCommitPending = useRef(false);

  async function saveField(
    section: 'models' | 'advanced' | 'provider',
    patch: Partial<Pick<ConnectionConfig, 'name' | 'config'>> & {
      proxyId?: string;
    },
  ) {
    if (!form || controlsDisabled || pageCommitPending.current) return false;
    pageCommitPending.current = true;
    const { id } = form;
    setCommit(null);
    setRouteRefusedId(null);
    try {
      if (!hostScope?.isCurrent()) {
        setCommit({
          id,
          section,
          error: new Error('Your access changed. Reopen the engine list.'),
        });
        return false;
      }
      if (form.type === 'acp' && selectedAcpConnection?.source !== 'plugin') {
        const updates =
          patch.name !== undefined
            ? { name: patch.name }
            : { config: { defaultModel: patch.config?.defaultModel ?? '' } };
        const updated = await updateAcp.mutateAsync({ id, updates });
        if (!hostScope.isCurrent()) return false;
        queryClient.setQueryData<AgentConnectionViewData | null>(
          ['connections', id],
          (record) =>
            record && {
              ...record,
              name: updated?.name ?? patch.name ?? record.name,
              config: { ...record.config, ...patch.config },
            },
        );
      } else {
        const config = engineSettingsForSave(form.config);
        const saved = await save.mutateAsync({
          connection: {
            ...form,
            name: patch.name ?? form.name,
            config:
              patch.proxyId === undefined
                ? { ...config, ...patch.config }
                : routeConfig(config, patch.proxyId),
          },
          isNew: false,
        });
        if (!hostScope.isCurrent()) return false;
        queryClient.setQueryData(['connections', id], saved);
      }
      setCommit({ id, section });
      return true;
    } catch (error) {
      if (hostScope && !hostScope.isCurrent()) return false;
      if ((error as { code?: string }).code === 'use_engine_route') {
        setRouteRefusedId(id);
      } else {
        setCommit({ id, section, error });
      }
      return false;
    } finally {
      pageCommitPending.current = false;
    }
  }

  function commitFeedback(section: 'models' | 'advanced' | 'provider') {
    if (!activeCommit || activeCommit.section !== section) return null;
    if (!activeCommit.error) {
      return (
        <p className="editor-help" role="status">
          Saved
        </p>
      );
    }
    const formatRefusal =
      section === 'provider' && form && isProxyEngine(form.type)
        ? proxyFormatRefusalWords(activeCommit.error, form.type, form.name)
        : undefined;
    return (
      <p className="editor-error" role="alert">
        {formatRefusal ?? describeStationFailure(activeCommit.error).body}
      </p>
    );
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

  // The row's verdict, read again for the selected engine: the Status tile,
  // the Ready step, the repair button and the readiness notice cannot say Ready
  // where the row (and dispatch) say otherwise.
  const health = form
    ? deriveConnectionHealth(engineHealthInput(form), {
        policyDisallowed: selectedManagedState?.disallowed === true,
      })
    : null;
  // The word and tone the Engines list shows for this engine, so the page's
  // status and the engine's row cannot disagree.
  const { data: providerList = [] } = useModelConnectionsQuery();
  const engineRow = form
    ? describeEngine(
        form,
        providerList as ProviderConnection[],
        selectedManagedState?.disallowed === true,
      )
    : null;
  const pageStatus = engineRow?.status;
  const engineLocked = selectedManagedState?.pin?.locked === true;
  const isStationEngine = connectionEngineId(form ?? undefined) === 'station';
  const matchesEngine = (agent: AgentSummary | undefined) =>
    form !== null && chatEngineConnectionId(agent) === form.id;
  const defaultChoice =
    defaultChoices.choices.find(
      (agent) => matchesEngine(agent) && String(agent.slug) === form?.id,
    ) ?? defaultChoices.choices.find(matchesEngine);
  const manage: OverflowAction[] = [];
  if (form) {
    if (!selectedManagedState?.disallowed && !engineLocked) {
      manage.push({
        key: 'switch-engine',
        label: switchingId ? 'Saving…' : engineOn ? 'Turn off' : 'Turn on',
        disabled: controlsDisabled,
        onSelect: () => void setEnabled(form, !engineOn),
      });
    }
    if (
      engineRow?.group === 'running' &&
      !matchesEngine(defaultChoices.current) &&
      defaultChoices.canChange &&
      defaultChoice
    ) {
      manage.push({
        key: 'use-for-new-chats',
        label: 'Use for new chats',
        disabled: recordDefault.isPending,
        onSelect: () =>
          recordDefault.mutate({ agent: defaultChoice.slug, reason: 'chosen' }),
      });
    }
    if (
      !isStationEngine &&
      (form.type !== 'acp' ||
        (acpBridgeConnections !== undefined &&
          selectedAcpConnection?.source !== 'plugin')) &&
      !engineLocked
    ) {
      manage.push({
        key: 'remove-engine',
        label: 'Remove engine',
        tone: 'danger',
        disabled: controlsDisabled,
        onSelect: () => {
          removeAcp.reset();
          removeAgent.reset();
          setRemoving({
            id: form.id,
            name: form.name,
            acp: form.type === 'acp',
          });
        },
      });
    }
  }

  const wantsSignIn = Boolean(form && asksForSignIn(form));
  const mayNotSignIn = useMayNotSignIn(form?.id, wantsSignIn);
  const onSavedAccount = useRunsOnSavedAccount(form?.id, wantsSignIn);
  const signsInAtTop = wantsSignIn && !mayNotSignIn && !onSavedAccount;
  // "Check again" repeats a check that failed or was unclear, "Connect again"
  // only asks one that can't be reached, or an added one with any other trouble.
  // A ready engine is checked with
  // Check connection; a policy refusal has no repair.
  const troubled =
    health !== null &&
    health.verdict !== 'off' &&
    health.verdict !== 'waiting' &&
    (health.verdict !== 'ready' || health.label === UNCLEAR_ANSWER) &&
    !selectedManagedState?.disallowed;
  const offered = engineRow?.attention?.silent
    ? 'connect'
    : troubled
      ? (engineRepair(health.action) ??
        (selectedAcpConnectionId ? 'connect' : undefined))
      : undefined;
  const checked =
    form &&
    testMutation.data?.smoke.testedAt !== undefined &&
    testMutation.data.smoke.testedAt === form.readinessEvidence?.smoke.testedAt
      ? testMutation.data.smoke
      : undefined;
  // Station finishes a pending check at the start. Opening New chat sends nothing.
  const startChat = useStartChatWithEngine();
  const offersNewChat =
    engineOn && (health?.verdict === 'ready' || health?.verdict === 'waiting');
  const devicePresentation = useDevicePresentation();

  const [checkOpen, setCheckOpen] = useState(false);
  // The Program field and Environment editor show while the host lists
  // `engine-launch-settings` as on: always on a current host, and only with
  // the preview on for an older one, which otherwise refuses a program
  // change. Off, the page has no field, no editor, and a missing program
  // still shows the install steps. The routes keep their own authority checks.
  const launchSettingsOn = useSurfaceVisibilityFlags().has(
    ENGINE_LAUNCH_SETTINGS_PREVIEW_ID,
  );
  const programCommand =
    launchSettingsOn && form && hasConfigurableEngineProgram(form.type)
      ? engineProgramCommand(form.type)
      : null;
  const programMissing = health?.label === 'Program not found';
  const programNotFound = programCommand !== null && programMissing;
  const [advancedChoice, setAdvancedChoice] = useState<{
    id: string;
    open: boolean;
  } | null>(null);
  const advancedOpen =
    advancedChoice?.id === form?.id
      ? advancedChoice?.open === true
      : programNotFound;
  const advancedId = useId();
  const advancedToggleId = useId();
  const modelsId = useId();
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
  const statusLabel =
    form?.config.signInRefused === true ? 'Sign-in expired' : pageStatus?.label;
  const statusTone = pageStatus?.tone;
  // One kind of engine has something a person must know at once: its work leaves
  // this computer. Any other line here was written for the program.
  const formDescription =
    engineIdOfForm === 'remote-task'
      ? form?.description?.trim() || undefined
      : undefined;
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
            tag={
              engineIdOfForm === 'copilot-sdk' ? (
                <Tag>Feature preview</Tag>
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
                signsInAtTop ? (
                  <EngineSignInButton
                    variant="primary"
                    engineId={form.id}
                    engineName={form.name}
                  />
                ) : offered === 'connect' ? (
                  <Button
                    onClick={() => connectAgain(form.id)}
                    pending={
                      reconnectMutation.isPending ||
                      signInCheck.isPending ||
                      connectMutation.isPending
                    }
                    pendingLabel="Connecting…"
                  >
                    <RefreshGlyph /> {REPAIR_LABEL.connect}
                  </Button>
                ) : offered === 'check' ? (
                  <Button
                    onClick={() => sendCheck(form.id)}
                    pending={testMutation.isPending}
                    pendingLabel="Checking…"
                  >
                    <RefreshGlyph /> {REPAIR_LABEL.check}
                  </Button>
                ) : engineOn && health?.verdict !== 'off' ? (
                  <Button
                    onClick={() => setCheckOpen(true)}
                    pending={testMutation.isPending}
                  >
                    <RefreshGlyph /> Check connection
                  </Button>
                ) : undefined
              }
              secondary={
                offersNewChat ? (
                  <Button
                    pending={startChat.pending}
                    pendingLabel="Starting…"
                    onClick={() => void startChat.start(form.id, form.name)}
                  >
                    New chat
                  </Button>
                ) : undefined
              }
              overflow={manage}
              overflowLabel={`Manage ${form.name}`}
            />
          </PageFrameActions>
          <div className="page-columns">
            <div className="page-columns__main">
              {/* The one place a check's answer is said. */}
              {checked?.status === 'passed' && (
                <p className="engine-page__status" role="status">
                  Connected. {form.name} answered.
                </p>
              )}
              {startChat.notice ? (
                <p className="engine-page__status" role="status">
                  {startChat.notice}
                </p>
              ) : null}
              {testMutation.error && (
                <p className="engine-page__status" role="status">
                  {describeStationFailure(testMutation.error).body}
                </p>
              )}
              {switchError?.id === form.id && (
                <p className="editor-error" role="alert">
                  {describeStationFailure(switchError.cause).body}
                </p>
              )}
              {recordDefault.isError && (
                <p className="editor-error" role="alert">
                  Couldn't change the default for new chats.
                </p>
              )}
              {error && (
                <p className="editor-error" role="alert">
                  {error}
                </p>
              )}
              {routeRefusedId === form.id && (
                <ErrorState
                  variant="compact"
                  title="Nothing was saved"
                  description="Station saves this engine's settings another way. Reload the page and save again."
                  action={
                    <Button
                      size="sm"
                      onClick={() => {
                        setRouteRefusedId(null);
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
              {troubled &&
                // While it is asked again, the old answer says nothing.
                !testMutation.isPending &&
                // The state beside the name and the button say it all.
                !signsInAtTop && (
                  <ConnectionReadinessNotice
                    variant="callout"
                    failing={health?.verdict === 'failing'}
                    ariaLabel={`${form.name} readiness`}
                    readiness={health?.label ?? ''}
                    detail={health?.reason ?? ''}
                    kind="agent"
                    prerequisites={form.prerequisites}
                    devicePresentation={devicePresentation}
                  >
                    {offered === 'check' && (
                      <EngineCheckHelp
                        key={form.readinessEvidence?.smoke.testedAt}
                        reason={health?.reason ?? ''}
                        detail={checked?.detail}
                        modelsId={modelsId}
                        advancedId={advancedToggleId}
                        onOpenAdvanced={() =>
                          setAdvancedChoice({ id: form.id, open: true })
                        }
                      />
                    )}
                  </ConnectionReadinessNotice>
                )}
              {/* An older host with the preview off still reports a saved
                  program that cannot run, but offers no field to change it. */}
              {programMissing && !launchSettingsOn && (
                <p className="editor-help" role="note">
                  To change the program, turn on{' '}
                  <InlineLink to="/settings?view=feature-previews&highlight=feature-previews">
                    Engine program and environment
                  </InlineLink>{' '}
                  in Feature previews.
                </p>
              )}
              <PublicRegistryUpdateNotice entry={registryEntry} />
              {(form.type === 'claude' || form.type === 'codex') && (
                <EngineRunsThrough
                  managedLocked={
                    selectedManagedState?.disallowed ||
                    managedEnvironmentLocked(selectedManagedState)
                  }
                  connection={form}
                  engineName={form.name}
                  engine={form.type}
                  saving={controlsDisabled}
                  onChange={(proxyId) =>
                    void saveField('provider', { proxyId })
                  }
                  onConfigChange={(config) => saveField('provider', { config })}
                  showEnvironment={launchSettingsOn}
                  feedback={commitFeedback('provider')}
                />
              )}
              {accountEngine && (
                <EngineAccountCard
                  connectionId={form.id}
                  engine={accountEngine}
                  engineOn={engineOn}
                  signsInAtTop={signsInAtTop}
                />
              )}
              {accountEngine && (
                <EngineActivity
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
                  // sign-in; its "Check sign-in" runs the check.
                  engineOn={engineOn}
                  repairedByPage={offered === 'connect'}
                  onSignedIn={() =>
                    reconnectMutation.mutate(selectedAcpConnectionId)
                  }
                />
              )}
              {/* Install sits under Sign-in: while the program is missing it holds the page's fix. Once installed it folds to "What the installer printed". */}
              {(form.type === 'claude' || form.type === 'codex') &&
              !form.config.proxyConnectionId &&
              !programNotFound ? (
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
              <div id={modelsId} tabIndex={-1}>
                <EngineModels
                  key={form.id}
                  connection={form}
                  engineOn={engineOn}
                  disabled={controlsDisabled}
                  onModelChange={(defaultModel) =>
                    void saveField('models', {
                      config: { defaultModel },
                    })
                  }
                  feedback={commitFeedback('models')}
                />
              </div>
              {selectedAcpConnectionId ? (
                <EngineStationTools
                  variant="section"
                  connectionId={selectedAcpConnectionId}
                />
              ) : null}
              <EngineAbout connection={form} />
              <div className="page-disclosure">
                <DisclosureToggle
                  id={advancedToggleId}
                  expanded={advancedOpen}
                  onToggle={() =>
                    setAdvancedChoice({ id: form.id, open: !advancedOpen })
                  }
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
                        htmlFor="agent-provider-name"
                      >
                        Name
                      </label>
                      <input
                        key={`${form.id}:${form.name}`}
                        id="agent-provider-name"
                        className="editor-input"
                        defaultValue={form.name}
                        disabled={controlsDisabled}
                        onBlur={(event) => {
                          const name = event.currentTarget.value.trim();
                          if (name && name !== form.name) {
                            void saveField('advanced', { name });
                          } else {
                            event.currentTarget.value = form.name;
                          }
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            event.currentTarget.blur();
                          }
                        }}
                      />
                    </div>
                    {programCommand && (
                      <EngineProgramPathField
                        key={`${form.id}:${form.config.binaryPath ?? ''}`}
                        binaryPath={form.config.binaryPath}
                        program={form.prerequisites?.find(
                          (item) => item.id === `${programCommand}-cli`,
                        )}
                        managed={Boolean(
                          // An unlocked pin only fills what the person left
                          // unset, so the field stays theirs.
                          selectedManagedState?.pin?.locked === true &&
                            selectedManagedState.pin.fields.includes(
                              'binaryPath',
                            ),
                        )}
                        hasSavedEnvironment={Boolean(
                          form.config.envConfigured?.length,
                        )}
                        disabled={controlsDisabled}
                        onSave={(config) =>
                          void saveField('advanced', { config })
                        }
                      />
                    )}
                    {form.type === 'claude' && (
                      <ClaudeSkillsMaterializationField
                        selectedSkillIds={
                          Array.isArray(form.config.provideSkills)
                            ? form.config.provideSkills.filter(
                                (id): id is string => typeof id === 'string',
                              )
                            : []
                        }
                        disabled={controlsDisabled}
                        onChange={(provideSkills) =>
                          void saveField('advanced', {
                            config: { provideSkills },
                          })
                        }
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
                          disabled={controlsDisabled}
                          onToggle={(useAppHome) =>
                            void saveField('advanced', {
                              config: { useAppHome },
                            })
                          }
                        />
                      </CredentialProfileAccess>
                    )}

                    {form.capabilityInventory?.slashCommands.length ? (
                      <PageSectionGroup title="Commands">
                        <dl className="page-facts">
                          {form.capabilityInventory.slashCommands.map(
                            (command) => (
                              <Fragment key={command.id}>
                                <dt>{command.name}</dt>
                                <dd>
                                  {command.description} <Tag>Read only</Tag>
                                </dd>
                              </Fragment>
                            ),
                          )}
                        </dl>
                      </PageSectionGroup>
                    ) : null}
                    <EnginePrerequisites
                      prerequisites={form.prerequisites}
                      engineOn={engineOn}
                    />
                    {selectedAcpConnection && (
                      <ACPConnectionDetailsField
                        connection={selectedAcpConnection}
                        agents={agents}
                      />
                    )}
                    {commitFeedback('advanced')}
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
                usedBy={affectedAgents}
              />
              {accountEngine && <EngineAccountsRunOut connectionId={form.id} />}
            </aside>
          </div>
          <ConfirmModal
            isOpen={checkOpen}
            title={`Check ${form.name}'s connection`}
            message={`Station sends ${form.name} one short message. It uses a little of the account's allowance.`}
            confirmLabel="Check"
            cancelLabel="Cancel"
            onCancel={() => setCheckOpen(false)}
            onConfirm={() => {
              setCheckOpen(false);
              sendCheck(form.id);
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
        title={removing ? `Remove ${removing.name}?` : 'Remove engine'}
        message={
          removing
            ? [
                'Its settings and Station sign-in bindings are removed. Existing chats stay readable.',
                ...(affectedAgents.length
                  ? [
                      `Agents using it: ${affectedAgents.map((agent) => agent.name).join(', ')}.`,
                    ]
                  : []),
                ...(!removing.acp
                  ? [
                      "Station won't add it again on its own. Add it from Engines whenever you want it back.",
                    ]
                  : []),
              ].join('\n\n')
            : ''
        }
        confirmLabel="Remove"
        pending={removePending}
        error={
          removeError ? describeStationFailure(removeError).body : undefined
        }
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={() => {
          if (!removing || removePending) return;
          if (!hostScope?.isCurrent()) return setRemoving(null);
          if (removing.acp) removeAcp.mutate(removing.id);
          else removeAgent.mutate(removing.id);
        }}
        onCancel={() => {
          if (!removePending) setRemoving(null);
        }}
      />
    </div>
  );
}

function ClaudeSkillsMaterializationField({
  selectedSkillIds,
  onChange,
  disabled,
}: {
  selectedSkillIds: string[];
  disabled: boolean;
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
      <fieldset className="editor-fieldset">
        <legend className="editor-label">Skills materialization</legend>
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
          <div className="editor-field">
            {skills.map((skill) => (
              <Checkbox
                key={skill.name}
                id={`claude-skill-${skill.name}`}
                checked={selectedSkillIds.includes(skill.name)}
                disabled={disabled}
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
  disabled,
}: {
  disabled: boolean;
  connectionId: string;
  engineLabel: string;
  config: AgentConnectionViewData['config'];
  onToggle: (value: boolean) => void;
}) {
  const useAppHome = appHomeActive(config);
  const hasConfiguredHome = !!sanitizeConnectionConfigHome(config.configHome);
  const hasSavedEnv = Boolean(config.envConfigured?.length);
  const [includeCredentials, setIncludeCredentials] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  // Read-only status peek (docs/design/agent-engine-unification.md §6.1) —
  // fetched regardless of the toggle so a profile left over from a prior
  // opt-in still shows its usage report and clear action after the toggle
  // is turned back off.
  const { scope: requestScope, config: accountRead } = useEngineAccountRead();
  const { data: status } = useAppHomeProfileQuery(connectionId, accountRead);
  const importMutation = useImportAppHomeSnapshotMutation({ requestScope });
  const clearMutation = useClearAppHomeProfileMutation({ requestScope });

  return (
    <div className="editor-field">
      <fieldset className="editor-fieldset">
        <legend className="editor-label">App home</legend>
        <Checkbox
          id={`${connectionId}-use-app-home`}
          checked={useAppHome}
          disabled={hasConfiguredHome || hasSavedEnv || disabled}
          onChange={onToggle}
        >
          Run sessions in a Station-managed app home
        </Checkbox>
        {hasConfiguredHome ? (
          <p className="editor-help">
            A custom home is configured for this Engine connection.
          </p>
        ) : hasSavedEnv ? (
          <p className="editor-help">
            Changing the app home requires re-entering saved environment values.
          </p>
        ) : (
          <p className="editor-help">
            Leaves your global {engineLabel} settings untouched. Uses{' '}
            <code>~/.station/app-homes/{connectionId}</code>.
          </p>
        )}
        {useAppHome && (
          <div className="editor-field">
            {status && (
              <p className="editor-help">
                {status.exists
                  ? `Contents: ${status.seededFrom === 'global-import' ? 'imported snapshot' : 'empty'} · ${authStateLabels[status.authState]}${status.keychainAuthPossible ? ' · macOS Keychain sign-in also works' : ''}`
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
                disabled={!requestScope || importMutation.isPending}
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
          <div className="editor-field">
            <p className="editor-help">
              {`Using ${formatBytes(status.usage.sizeBytes)} across ${status.usage.entryCount}${status.usage.truncated ? '+' : ''} items.`}
            </p>
            <div className="editor-row">
              <button
                type="button"
                className="editor-btn"
                disabled={
                  !requestScope || useAppHome || clearMutation.isPending
                }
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
  const state = useCredentialRecoveryState(connectionId);
  if (!state.hasAccess) return null;
  if (state.isLoading)
    return <SkeletonBlock count={2} label="Loading accounts" />;
  if (state.isError) {
    return (
      <ErrorState
        title="Couldn't load accounts"
        description={describeReadFailure(state.error)}
        action={<Button onClick={() => void state.refetch()}>Retry</Button>}
      />
    );
  }
  return (
    <CredentialRecoveryLayout
      connectionId={connectionId}
      engineLabel={engineLabel}
      state={state}
    />
  );
}

function useCredentialRecoveryState(connectionId: string) {
  const [profileToApply, setProfileToApply] = useState<string | null>(null);
  const {
    scope: requestScope,
    recovery: { data: recovery, isLoading, isError, error, refetch },
  } = useEngineRecovery(connectionId);
  const upsertMutation = useUpsertCredentialProfileMutation({ requestScope });
  const deleteMutation = useDeleteCredentialProfileMutation({ requestScope });
  const enrollmentMutation = useSetCredentialProfileEnrollmentMutation({
    requestScope,
  });
  const policyMutation = useSetCredentialRecoveryAutomaticPolicyMutation({
    requestScope,
  });
  const importMutation = useImportCredentialProfileSnapshotMutation({
    requestScope,
  });
  const applyMutation = useApplyCredentialProfileMutation({ requestScope });
  const hasCompleteRecoveryState =
    !!requestScope &&
    !isError &&
    recovery != null &&
    !Array.isArray(recovery) &&
    recovery.group != null &&
    recovery.policy != null &&
    recovery.application != null;

  const unsupported =
    !hasCompleteRecoveryState ||
    recovery.application.capability !== 'restart_resume';
  const confirmable =
    !unsupported &&
    !applyMutation.isPending &&
    !recovery?.application?.pendingProfileRef &&
    recovery?.profiles?.some((profile) => profile.ref === profileToApply);
  if (profileToApply && !confirmable) setProfileToApply(null);
  return {
    hasAccess: !!requestScope,
    recovery,
    isLoading,
    isError,
    error,
    refetch,
    profiles: recovery?.profiles ?? [],
    enrolledProfileRefs: recovery?.group?.enrolledProfileRefs ?? [],
    automatic: recovery?.policy?.automatic === true,
    unsupported,
    pendingRef: recovery?.application?.pendingProfileRef,
    applyingRef: applyMutation.isPending
      ? (applyMutation.variables?.ref ?? null)
      : null,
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
      if (profileToApply && confirmable && requestScope?.isCurrent()) {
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
      message={accountSwitchWarning}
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
      <Tag>
        {capability === 'restart_resume'
          ? 'Restart and resume'
          : capability === 'hot_apply'
            ? 'Apply without restart'
            : 'Not supported'}
      </Tag>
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
        placeholder="Label"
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
        placeholder="Label (optional)"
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
    <fieldset className="editor-fieldset">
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
    <fieldset className="editor-fieldset">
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
