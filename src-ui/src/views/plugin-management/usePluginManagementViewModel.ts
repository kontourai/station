import { pluginProposalInstance } from '@kontourai/station-contracts/attention-request-instance';
import {
  type PermissionTier,
  PLUGIN_PROPOSAL_QUERY_KEY,
  type PluginLifecycleProposal,
  type PluginLocalSourceStatus,
  pluginLifecycleUnapplied,
} from '@kontourai/station-contracts/plugin';
import {
  type PluginProviderDetail,
  type PluginSettingField,
  reloadPlugins,
  useAddProjectLayoutFromPluginMutation,
  useCreateProjectMutation,
  usePluginChangelogQuery,
  usePluginInstallMutation,
  usePluginLifecycleProposalQuery,
  usePluginPreviewMutation,
  usePluginProvidersQuery,
  usePluginProviderToggleMutation,
  usePluginRemoveMutation,
  usePluginSettingsMutation,
  usePluginSettingsQuery,
  usePluginsQuery,
  usePluginUpdateCheckQuery,
  usePluginUpdateMutation,
  useReloadPluginsMutation,
  useRemovePluginPaneAppsMutation,
  useRevokePluginPermissionMutation,
  waitForAgentHealth,
} from '@kontourai/station-sdk';
import { readProjectSettingsCapabilities } from '@kontourai/station-sdk/client';
import { usePluginLocalSourcesQuery } from '@kontourai/station-sdk/plugin-local-sources-query';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useProjects } from '../../contexts/ProjectsContext';
import { useToast } from '../../contexts/ToastContext';
import { usePermissions } from '../../core/PermissionManager';
import { pluginRegistry } from '../../core/PluginRegistry';
import {
  describePermission,
  revokeNeedsConfirmation,
} from '../../core/permission-vocabulary';
import {
  publishInboxDecision,
  useRecordInboxDecision,
} from '../../hooks/useRecordInboxDecision';
import { useUrlSelection } from '../../hooks/useUrlSelection';
import { installMatchesProposal } from '../../utils/pluginProposal';
import { type AppPlacement, usePlaceInstalledApp } from './appPlacement';
import { appsKeptMessage } from './RemovePluginModal';
import {
  installedDependencyPermissions,
  isRejectedPlugin,
  type Plugin,
  type PluginMessage,
  type PreviewData,
  type ReadyPlugin,
  type ReinstallFromSource,
} from './types';
import { useInstalledAppPlacements } from './useInstalledAppPlacements';
import {
  buildPluginListItems,
  consentFailureMessage,
  filterPlugins,
  pendingInstallPermissions,
  pluginSelectionId,
  slugifyProjectName,
  soleLayoutTargetProject,
  toggleSetValue,
  unappliedMessage,
  unappliedTone,
} from './view-utils';

export { consentFailureMessage } from './view-utils';

/**
 * What a DECLINED install left behind (archive#4288): nothing, and the
 * message says so rather than reporting a failure the reader would have to
 * investigate. Consent is now taken before the install request is made, so
 * declining is not an error — it is the operator's answer, honoured.
 */
export function installDeclinedMessage(pluginName: string) {
  return `${pluginName} was not installed. Nothing was added or changed.`;
}

/**
 * #2323 S5: the proposal a Needs attention row linked to
 * (`/apps/library?proposal=<id>`), read once from the URL the view opened on.
 */
function readRequestedProposalId(): string | null {
  try {
    return new URLSearchParams(window.location.search).get(
      PLUGIN_PROPOSAL_QUERY_KEY,
    );
  } catch {
    return null;
  }
}

export function usePluginManagementViewModel() {
  const recordDecision = useRecordInboxDecision();
  const captureProposal = (id: string | undefined) => {
    if (!id) return undefined;
    const record = recordDecision(pluginProposalInstance(id), 'Completed.');
    return (result: object) => {
      const proposal = 'proposal' in result ? result.proposal : undefined;
      if (
        proposal &&
        typeof proposal === 'object' &&
        'id' in proposal &&
        proposal.id === id &&
        'status' in proposal &&
        proposal.status === 'completed'
      )
        record();
    };
  };
  const { apiBase } = useApiBase();
  const { setLayout, updateParams } = useNavigation();
  const queryClient = useQueryClient();
  const { requestConsent, requestInstallConsent } = usePermissions();
  const toast = useToast(true);
  const { projects } = useProjects();
  const {
    selectedId: selectedPlugin,
    select: selectPlugin,
    deselect: deselectPlugin,
  } = useUrlSelection('/apps/library');
  const selectedPluginRef = useRef(selectedPlugin);
  selectedPluginRef.current = selectedPlugin;

  // `error`/`refetch` too, or a failed read renders the definitive
  // "No plugins installed yet" over plugins Station simply could not read.
  const {
    data: plugins = [],
    error: pluginsError,
    isLoading,
    refetch: refetchPlugins,
  } = usePluginsQuery() as {
    data: Plugin[];
    error?: unknown;
    isLoading: boolean;
    refetch: () => Promise<{
      data?: Plugin[];
      error: unknown;
      isError: boolean;
    }>;
  };
  const updateCheck = usePluginUpdateCheckQuery();
  const updates = updateCheck.isError ? [] : (updateCheck.data?.updates ?? []);
  // #2323 S4: which installed plugins' source folders changed. Empty for
  // anyone but the operator (the server answers 404, read as "none").
  const { data: localSources = [] } = usePluginLocalSourcesQuery() as {
    data?: PluginLocalSourceStatus[];
  };
  // The installed plugin a "Reinstall from source" preview is for, while
  // that preview and its install are in flight.
  const [reinstall, setReinstall] = useState<ReinstallFromSource | null>(null);

  const [installSource, setInstallSource] = useState('');
  const [showFolderPicker, setShowFolderPicker] = useState(false);
  const [showInstallModal, setShowInstallModal] = useState(false);
  const [previewData, setPreviewData] = useState<PreviewData | null>(null);
  const [previewSkips, setPreviewSkips] = useState<Set<string>>(new Set());
  const [expandedProviders, setExpandedProviders] = useState<Set<string>>(
    new Set(),
  );
  const [removeConfirm, setRemoveConfirm] = useState<{
    name: string;
    /** What the person saw when they asked, however the list changes since. */
    revision?: string;
  } | null>(null);
  const pluginsRef = useRef(plugins);
  pluginsRef.current = plugins;
  const askToRemove = useCallback(
    (name: string) =>
      setRemoveConfirm({
        name,
        revision: pluginsRef.current.find((plugin) => plugin.name === name)
          ?.removalRevision,
      }),
    [],
  );
  const [message, setMessage] = useState<PluginMessage | null>(null);
  const [search, setSearch] = useState('');
  const [layoutAssignment, setLayoutAssignment] = useState<{
    pluginName: string;
    displayName: string;
    layoutSlug: string;
  } | null>(null);
  const [selectedProjects, setSelectedProjects] = useState<Set<string>>(
    new Set(),
  );
  const [quickProjectName, setQuickProjectName] = useState('');
  const [assigningLayout, setAssigningLayout] = useState(false);
  const [installMessage, setInstallMessage] = useState<PluginMessage | null>(
    null,
  );
  const [changelogExpanded, setChangelogExpanded] = useState(false);
  // #2323 S5: the agent proposal the person is completing, if they came from
  // one. It travels to the preview as provenance and to the change request
  // as `proposalId`, so the server can close it once the change succeeds.
  // It is never a decision: the preview and consent below still are.
  const [requestedProposalId] = useState(readRequestedProposalId);
  const [activeProposal, setActiveProposal] =
    useState<PluginLifecycleProposal | null>(null);
  const [updateConfirm, setUpdateConfirm] =
    useState<PluginLifecycleProposal | null>(null);
  const handledProposalId = useRef<string | null>(null);
  const { data: requestedProposal, error: requestedProposalError } =
    usePluginLifecycleProposalQuery(requestedProposalId);
  const rejectedReloadInFlight = useRef(false);
  const [reloadRejectedPending, setReloadRejectedPending] = useState(false);

  const selected = plugins.find(
    (plugin) => pluginSelectionId(plugin) === selectedPlugin,
  );
  const projectSettings = useQuery({
    queryKey: ['project-settings-capabilities', apiBase],
    queryFn: () => readProjectSettingsCapabilities(apiBase),
    enabled: !!apiBase && selected !== undefined && !isRejectedPlugin(selected),
  });
  const selectedReady =
    selected &&
    !isRejectedPlugin(selected) &&
    (!selected.installationReadiness ||
      selected.installationReadiness.state === 'ready')
      ? selected
      : undefined;

  const selectedLocalSource = selectedReady
    ? preferredLocalSource(localSources, selectedReady.name)
    : undefined;

  const placements = useInstalledAppPlacements(
    selectedReady,
    soleLayoutTargetProject(projects),
    !!plugins.length,
  );
  const settings = usePluginSettingsQuery(selectedReady?.name, {
    enabled: !!selectedReady?.hasSettings,
  });

  const settingsData = settings.isError ? undefined : settings.data;
  const { data: changelogData } = usePluginChangelogQuery(selectedReady?.name, {
    enabled: !!selectedReady?.git,
  });

  const saveSettingsMutation = usePluginSettingsMutation({
    onError: (error) => setMessage({ type: 'error', text: error.message }),
  });
  const previewMutation = usePluginPreviewMutation();
  const resetPreview = previewMutation.reset;
  const closePreview = useCallback(() => {
    // Detach the request callbacks so a late response cannot reopen a
    // dismissed review or show another source's permissions.
    resetPreview();
    setPreviewData(null);
    setReinstall(null);
  }, [resetPreview]);
  const installMutation = usePluginInstallMutation();
  const createProjectMutation = useCreateProjectMutation();
  const addLayoutFromPluginMutation = useAddProjectLayoutFromPluginMutation();
  const placeInstalledApp = usePlaceInstalledApp();
  const reloadPluginsMutation = useReloadPluginsMutation();
  const revokePermissionMutation = useRevokePluginPermissionMutation();
  // archive#3815: the permission being withdrawn, so its own row shows the
  // pending state instead of the whole section going busy.
  // A SET, not one string — the UI deliberately leaves every
  // other row actionable, so two removals can be in flight at once. With a
  // single slot the second replaced the first, and whichever settled first
  // cleared the pending state of the one still running.
  const [revokingPermissions, setRevokingPermissions] = useState<Set<string>>(
    () => new Set(),
  );
  // A trusted grant is cheap to remove and expensive to restore (the
  // isolated host review page), so that one asks first. The others do not:
  // making the safe direction slow is how people stop taking it.
  const [revokeConfirm, setRevokeConfirm] = useState<{
    pluginName: string;
    permission: string;
    label: string;
  } | null>(null);
  const updateMutation = usePluginUpdateMutation();
  const removeMutation = usePluginRemoveMutation();
  const removeAppsMutation = useRemovePluginPaneAppsMutation();
  const toggleProviderMutation = usePluginProviderToggleMutation();

  const { data: providerDetails, isLoading: loadingProviderDetails } =
    usePluginProvidersQuery(selectedReady?.name, {
      enabled: !!selectedReady && expandedProviders.has(selectedReady.name),
    });

  const filtered = useMemo(
    () => filterPlugins(plugins, search),
    [plugins, search],
  );
  const items = useMemo(
    () => buildPluginListItems(filtered, updates),
    [filtered, updates],
  );

  useEffect(() => {
    if (!requestedProposalId) return;
    if (handledProposalId.current === requestedProposalId) return;
    if (!requestedProposal && !requestedProposalError) return;
    handledProposalId.current = requestedProposalId;
    // The link has done its job; a reload must not reopen the dialog.
    updateParams({ [PLUGIN_PROPOSAL_QUERY_KEY]: null });
    if (!requestedProposal) {
      setMessage({
        type: 'error',
        text: 'That plugin proposal could not be found.',
      });
      return;
    }
    if (requestedProposal.status !== 'open') {
      setMessage({
        type: 'success',
        text: `That plugin proposal was already ${requestedProposal.status}.`,
      });
      return;
    }
    setActiveProposal(requestedProposal);
    if (requestedProposal.kind === 'install') {
      closePreview();
      setInstallSource(requestedProposal.source ?? '');
      setInstallMessage(null);
      setShowInstallModal(true);
    } else if (requestedProposal.kind === 'update') {
      setUpdateConfirm(requestedProposal);
    } else if (requestedProposal.pluginName) {
      askToRemove(requestedProposal.pluginName);
    }
  }, [
    askToRemove,
    requestedProposalId,
    requestedProposal,
    requestedProposalError,
    closePreview,
    updateParams,
  ]);

  async function reloadClientPluginRegistry(changed?: readonly string[]) {
    try {
      const registryState = await pluginRegistry.reload(changed);
      if (registryState === 'degraded') {
        throw new Error('browser plugin registry is still degraded');
      }
    } catch (error) {
      console.warn('Plugin registry reload failed', error);
    }
  }

  async function reloadRejectedPlugin() {
    if (rejectedReloadInFlight.current) return;
    const selectionAtStart = selectedPlugin;
    const rejectedDirectoryAtStart =
      selected && isRejectedPlugin(selected) ? selected.name : null;
    rejectedReloadInFlight.current = true;
    setReloadRejectedPending(true);
    setMessage(null);
    try {
      // Use the direct request rather than the generic mutation hook here.
      // That hook invalidates the collection as soon as the server answers,
      // which can refetch before the browser registry has finished reloading.
      const { notLoaded = [] } = await reloadPlugins();
      // Recovery is one ordered operation. A stale client registry means the
      // repaired package is not ready even if the server reload succeeded.
      const registryState = await pluginRegistry.reload();
      if (registryState === 'degraded') {
        throw new Error('browser plugin registry is still degraded');
      }
      // The canonical reload mutation invalidates these plugin-derived graph
      // caches. Preserve that contract after the ordered server -> browser
      // registry boundary; the plugin collection itself is explicitly
      // refetched below so its failure remains observable here.
      for (const queryKey of [
        ['plugin-updates'],
        ['layouts'],
        ['agents'],
        ['projects'],
      ]) {
        queryClient.invalidateQueries({ queryKey });
      }
      const refreshed = await refetchPlugins();
      if (refreshed.isError) {
        throw refreshed.error instanceof Error
          ? refreshed.error
          : new Error('Plugin collection refresh failed');
      }
      if (
        selectionAtStart &&
        selectedPluginRef.current === selectionAtStart &&
        rejectedDirectoryAtStart
      ) {
        const repaired = refreshed.data?.find(
          (plugin) =>
            !isRejectedPlugin(plugin) &&
            plugin.name === rejectedDirectoryAtStart,
        );
        const stillRejected = refreshed.data?.find(
          (plugin): plugin is Extract<Plugin, { status: 'rejected' }> =>
            isRejectedPlugin(plugin) &&
            pluginSelectionId(plugin) === selectionAtStart,
        );
        // A valid manifest in another directory can use this directory's
        // name. The exact rejected selection remains authoritative until its
        // row disappears; a same-name valid row alone does not prove repair.
        if (stillRejected) {
          setMessage({
            type: 'error',
            text: `${stillRejected.displayName} is still rejected. ${stillRejected.rejection.reason}`,
          });
        } else if (repaired) {
          selectPlugin(repaired.name);
          if (notLoaded.includes(repaired.name))
            setMessage({
              type: 'error',
              text: `Part of ${isRejectedPlugin(repaired) ? repaired.name : repaired.displayName || repaired.name} could not start. Station's log says why.`,
            });
        } else deselectPlugin();
      }
    } catch (error) {
      setMessage({
        type: 'error',
        text:
          error instanceof Error
            ? `Plugins were not reloaded: ${error.message}`
            : 'Plugins were not reloaded.',
      });
    } finally {
      rejectedReloadInFlight.current = false;
      setReloadRejectedPending(false);
    }
  }

  function toggleProvider(
    pluginName: string,
    providerType: string,
    currentlyEnabled: boolean,
  ) {
    if (!providerDetails) return;
    const disabled = providerDetails
      .filter((provider) =>
        provider.type === providerType ? currentlyEnabled : !provider.enabled,
      )
      .map((provider) => provider.type);
    toggleProviderMutation.mutate(
      { pluginName, disabled },
      {
        onError: (error) => setMessage({ type: 'error', text: error.message }),
        onSuccess: () =>
          queryClient.invalidateQueries({
            queryKey: ['plugin-providers', pluginName],
          }),
      },
    );
  }

  // The phone list hides the detail pane after removal or a declined install.
  function reportListOutcome(text: string) {
    if (toast) {
      setMessage(null);
      toast.showToast(text, undefined, undefined, undefined, 'success');
    } else setMessage({ type: 'success', text });
  }

  async function install(
    skipList?: string[],
    dataPolicy: 'preserve' | 'retain-and-reset' = 'preserve',
    options?: {
      installAgainWhileInactive?: boolean;
      /** #5995: the engine each contributed Agent runs on. */
      agentEngines?: Record<string, string | null>;
      /** #5462: where the review said to put the app; absent if it did not ask. */
      placement?: AppPlacement;
    },
  ) {
    const source = installSource.trim();
    if (!source) return;

    if (!previewData && !skipList) {
      setInstallMessage(null);
      previewMutation.mutate(source, {
        onSuccess: (data: PreviewData) => {
          if (!data.valid) {
            setInstallMessage({
              type: 'error',
              text: data.error || 'Invalid plugin',
            });
            return;
          }
          setPreviewSkips(
            new Set(data.conflicts.map((entry) => `${entry.type}:${entry.id}`)),
          );
          setPreviewData(data);
        },
        onError: (error) =>
          setInstallMessage({ type: 'error', text: error.message }),
      });
      return;
    }

    // archive#4288. The gate, and the reason it is HERE rather than in
    // `onSuccess`: `installMutation.mutate` is the mutation. Asking after it
    // resolves asks about a plugin that is already on disk — and for the
    // contributions that run in the browser, already able to have run. So the
    // decision is taken first, and it travels with the request as the thing
    // the server refuses to mutate without.
    //
    // `previewData` is the whole basis: the server derived it from the copy it
    // staged, and it carries the digest that binds the answer to those bytes.
    // No preview, no basis, no install — the client cannot assemble a decision
    // it never showed anyone.
    const basis = previewData;
    if (!basis?.contentDigest || !basis.permissions) {
      setInstallMessage({
        type: 'error',
        text: 'Preview this plugin before installing it — approval happens on what the preview found.',
      });
      return;
    }

    const displayName =
      basis.manifest?.displayName || basis.manifest?.name || source;
    // #2323 S4: a reinstall from source is this same install, bound to the
    // same preview and asked the same consent. It differs only in what the
    // success says and in not offering the layout placement again.
    const reinstalling =
      reinstall && reinstall.pluginName === basis.manifest?.name
        ? reinstall
        : null;
    // A plugin already installed but not active (Needs recovery) is
    // recovered, not installed again: another install adds another copy of
    // its code and asks for consent again. Installing again stays possible,
    // explicitly, for a source that changed since.
    const inactive = plugins.find(
      (plugin) =>
        !isRejectedPlugin(plugin) &&
        plugin.name === basis.manifest?.name &&
        plugin.installationReadiness?.state === 'pending' &&
        !plugin.activationInFlight,
    );
    if (inactive && !reinstalling && !options?.installAgainWhileInactive) {
      setShowInstallModal(false);
      selectPlugin(inactive.name);
      setMessage({
        type: 'warning',
        text: `${displayName} is already installed but not active. Recover it to activate it; installing it again adds another copy of its code.`,
        action: {
          label: 'Install again anyway',
          invoke: () => {
            void install(skipList, dataPolicy, {
              ...options,
              installAgainWhileInactive: true,
            });
          },
        },
      });
      return;
    }
    const pendingConsent = pendingInstallPermissions(
      basis.permissions,
      basis.dependencies,
    );
    if (pendingConsent.length > 0) {
      const approved = await requestInstallConsent(
        basis.manifest?.name || displayName,
        displayName,
        pendingConsent,
      );
      if (!approved) {
        setPreviewData(null);
        setShowInstallModal(false);
        setReinstall(null);
        reportListOutcome(installDeclinedMessage(displayName));
        return;
      }
    }

    setMessage(null);
    setPreviewData(null);
    const proposalId = installMatchesProposal(activeProposal, source)
      ? activeProposal?.id
      : undefined;
    const confirmProposal = captureProposal(proposalId);
    const mutation = installMutation.mutateAsync(
      {
        source,
        ...(proposalId ? { proposalId } : {}),
        skip: skipList || Array.from(previewSkips),
        dataPolicy,
        ...(options?.agentEngines
          ? { agentEngines: options.agentEngines }
          : {}),
        expectedInstallation: basis.installationRevision,
        consent: {
          registryTrustRevision: basis.registryTrustRevision,
          ...(basis.grantRevision !== undefined
            ? { grantRevision: basis.grantRevision }
            : {}),
          permissions: basis.permissions.required,
          contentDigest: basis.contentDigest,
          ...(basis.gitMetadata ? { gitMetadata: basis.gitMetadata } : {}),
          dependencies: (basis.dependencies ?? []).map(
            (dependency) => dependency.id,
          ),
          ...((basis.dependencies ?? []).some(
            (dependency) => dependency.consent,
          )
            ? {
                dependencyApprovals: (basis.dependencies ?? []).flatMap(
                  (dependency) =>
                    dependency.consent
                      ? [
                          {
                            id: dependency.id,
                            registryTrustRevision:
                              dependency.consent.registryTrustRevision,
                            ...(dependency.consent.grantRevision !== undefined
                              ? {
                                  grantRevision:
                                    dependency.consent.grantRevision,
                                }
                              : {}),
                            permissions: dependency.consent.permissions,
                            contentDigest: dependency.consent.contentDigest,
                            dependencies: dependency.consent.dependencies,
                          },
                        ]
                      : [],
                ),
              }
            : {}),
        },
      },
      {
        onSuccess: async (data) => {
          setShowInstallModal(false);
          if (reinstalling) setReinstall(null);
          if (proposalId) setActiveProposal(null);
          const unapplied = pluginLifecycleUnapplied(data);
          if (unapplied) {
            // Installed but not active. Trusted permissions stay owed, but
            // their host review refuses a plugin that is not active, so
            // asking now would take a yes that cannot be recorded; the row's
            // permissions ask once recovery activates it.
            setInstallSource('');
            const installedName =
              data.plugin?.displayName || data.plugin?.name || displayName;
            setMessage({
              type: unappliedTone(unapplied),
              text: unappliedMessage('installed', installedName, unapplied),
            });
            if (data.plugin?.name) selectPlugin(data.plugin.name);
            // The server's own instruction for an unlisted selection; a
            // reload replays nothing the person approved.
            if (unapplied.kind === 'projection') {
              await reloadPluginsMutation.mutateAsync().catch(() => {});
              await reloadClientPluginRegistry();
            }
            return;
          }
          const installedPlugin = data.plugin;
          if (!installedPlugin) {
            setMessage({
              type: 'error',
              text: 'Station did not return installed plugin details. Refresh Apps › Library before continuing.',
            });
            await reloadPluginsMutation.mutateAsync().catch(() => {});
            await reloadClientPluginRegistry();
            return;
          }
          const pluginName =
            installedPlugin.displayName || installedPlugin.name;
          const pending = data.permissions?.pendingConsent;
          // #5462: the app is installed whatever is answered about its
          // trusted permissions, so where the review said it goes still
          // holds. A failed placement is reported after `prefix`.
          const placement = reinstalling ? undefined : options?.placement;
          const placeAsReviewed = async (prefix?: string) => {
            if (!placement) return;
            const failures = await placeInstalledApp(
              installedPlugin.name,
              pluginName,
              placement,
            );
            if (failures.length > 0)
              setMessage({
                type: 'error',
                text: [prefix, ...failures].filter(Boolean).join(' '),
              });
          };

          if (pending?.length) {
            const approved = await requestConsent(
              installedPlugin.name,
              pluginName,
              pending,
            );
            if (!approved) {
              const declined = consentFailureMessage(pluginName, pending);
              setMessage({ type: 'error', text: declined });
              await reloadPluginsMutation.mutateAsync().catch((error) => {
                console.warn('Plugin reload failed', error);
              });
              await reloadClientPluginRegistry();
              await placeAsReviewed(declined);
              return;
            }
          }
          const dependencyStatus = installedDependencyPermissions(data);
          if (
            dependencyStatus === undefined &&
            (basis.dependencies?.length ?? 0) > 0
          ) {
            setMessage({
              type: 'error',
              text: `${pluginName} is installed, but Station did not report current dependency approval status. Check Apps › Library on the Station host.`,
            });
            await reloadPluginsMutation.mutateAsync().catch(() => {});
            await reloadClientPluginRegistry();
            return;
          }
          for (const dependency of dependencyStatus ?? []) {
            const dependencyPending = dependency.pendingConsent;
            if (dependencyPending.length === 0) continue;
            const approved = await requestConsent(
              dependency.id,
              dependency.id,
              dependencyPending,
            );
            if (!approved) {
              const declined = consentFailureMessage(
                `Dependency ${dependency.id}`,
                dependencyPending,
              );
              setMessage({ type: 'error', text: declined });
              await reloadPluginsMutation.mutateAsync().catch(() => {});
              await reloadClientPluginRegistry();
              await placeAsReviewed(declined);
              return;
            }
          }

          setInstallSource('');
          setMessage({
            type: 'success',
            text: `Installed ${pluginName}. Setting up tools...`,
          });

          try {
            await reloadPluginsMutation.mutateAsync();
          } catch (error) {
            console.warn('Plugin reload failed', error);
          }
          await reloadClientPluginRegistry();

          const agents = installedPlugin.agents || [];
          if (agents.length > 0) {
            const slug = agents[0].slug;
            const health = await waitForAgentHealth(slug);
            if (!health) {
              console.warn('Agent health poll timed out', { slug });
            }
          }

          queryClient.invalidateQueries({ queryKey: ['agents'] });
          queryClient.invalidateQueries({ queryKey: ['projects'] });
          setMessage({
            type: 'success',
            text: reinstalling
              ? `Reinstalled ${pluginName} from ${reinstalling.projectName}.${reinstalledDataSentence(data)}`
              : `${pluginName} is ready.`,
          });

          if (placement) {
            await placeAsReviewed();
          } else if (data.layout?.slug && !reinstalling) {
            setQuickProjectName(pluginName);
            setSelectedProjects(new Set());
            setLayoutAssignment({
              pluginName: installedPlugin.name,
              displayName: pluginName,
              layoutSlug: data.layout.slug,
            });
          }
        },
        onError: (error) => {
          if (reinstalling) {
            setReinstall(null);
            setMessage({
              type: 'error',
              text: `${displayName} was not reinstalled: ${error.message}`,
            });
            return;
          }
          setInstallMessage({ type: 'error', text: error.message });
        },
      },
    );
    publishInboxDecision(mutation, confirmProposal);
  }

  /**
   * #2323 S4: "Reinstall from source" for a local-folder plugin whose
   * Project folder changed. It is the ordinary install: preview the folder,
   * show what changed against the installed plugin, take the same consent,
   * then install with the data kept (`dataPolicy: 'preserve'` and the
   * installation revision the preview saw, via {@link install}).
   */
  function reinstallFromSource(
    plugin: ReadyPlugin,
    status: PluginLocalSourceStatus,
  ) {
    const project = projects.find((entry) => entry.slug === status.projectSlug);
    const folder = project?.workingDirectory?.trim();
    if (!project || !folder) {
      setMessage({
        type: 'error',
        text: `Station could not find the folder for ${plugin.displayName || plugin.name}'s Project. Open the Project and check its folder.`,
      });
      return;
    }
    const context: ReinstallFromSource = {
      pluginName: plugin.name,
      projectName: project.name,
      installedVersion: plugin.version,
      grantedPermissions: plugin.permissions?.granted ?? [],
      installedGrants: Object.fromEntries(
        plugins.flatMap((entry) =>
          isRejectedPlugin(entry)
            ? []
            : [[entry.name, entry.permissions?.granted ?? []]],
        ),
      ),
      ...(status.installedSourceDigest
        ? { installedSourceDigest: status.installedSourceDigest }
        : {}),
    };
    const refuse = (text: string) => {
      setReinstall(null);
      setMessage({ type: 'error', text });
    };
    setMessage(null);
    setInstallMessage(null);
    setActiveProposal(null);
    setPreviewData(null);
    setInstallSource(folder);
    setReinstall(context);
    previewMutation.mutate(folder, {
      onSuccess: (data: PreviewData) => {
        if (!data.valid) {
          refuse(data.error || 'That folder is not a valid plugin now.');
          return;
        }
        if (data.manifest?.name !== plugin.name) {
          refuse(
            `${project.name}'s folder now holds ${data.manifest?.name ? `'${data.manifest.name}'` : 'a different plugin'}, not ${plugin.name}. Nothing was changed.`,
          );
          return;
        }
        setPreviewSkips(
          new Set(data.conflicts.map((entry) => `${entry.type}:${entry.id}`)),
        );
        setPreviewData(data);
      },
      onError: (error) => refuse(error.message),
    });
  }

  function updatePlugin(name: string, proposalId?: string) {
    setMessage(null);
    const confirmProposal = captureProposal(proposalId);
    const target = proposalId ? { name, proposalId } : name;
    const mutation = updateMutation.mutateAsync(target, {
      onSuccess: (data) => {
        const unapplied = pluginLifecycleUnapplied(data);
        if (unapplied) {
          // Saved, not applied. The receipt's `recovery` says whether the
          // row now needs recovery; open it either way.
          setMessage({
            type: unappliedTone(unapplied),
            text: unappliedMessage(
              'updated',
              data.plugin?.name || name,
              unapplied,
            ),
          });
          selectPlugin(data.plugin?.name || name);
          if (unapplied.kind === 'projection')
            void reloadPluginsMutation.mutateAsync().catch(() => {});
          return;
        }
        setMessage({
          type: 'success',
          text: `Updated ${data.plugin?.name || name} to v${data.plugin?.version}`,
        });
      },
      onError: (error) => setMessage({ type: 'error', text: error.message }),
    });
    publishInboxDecision(mutation, confirmProposal);
  }

  /** #2323 S5: the open update proposal the person confirmed. */
  function confirmProposedUpdate() {
    const proposal = updateConfirm;
    setUpdateConfirm(null);
    setActiveProposal(null);
    if (!proposal?.pluginName) return;
    updatePlugin(proposal.pluginName, proposal.id);
  }

  function cancelProposedUpdate() {
    setUpdateConfirm(null);
    setActiveProposal(null);
  }

  /** `appSlugs`: the apps the remove question said go with the plugin. */
  function remove(name: string, appSlugs: readonly string[] = []) {
    setRemoveConfirm(null);
    const proposalId =
      activeProposal?.kind === 'remove' && activeProposal.pluginName === name
        ? activeProposal.id
        : undefined;
    if (activeProposal?.kind === 'remove') setActiveProposal(null);
    const confirmProposal = captureProposal(proposalId);
    const revision =
      removeConfirm?.name === name ? removeConfirm.revision : undefined;
    const target =
      proposalId || revision ? { name, proposalId, revision } : name;
    const mutation = removeMutation.mutateAsync(target, {
      onSuccess: async (result) => {
        // Short on purpose: the toast sits over the top of a phone's list and
        // must stay within two lines at 320px so it covers no control.
        const kept = result.lifecycle?.reclamation === 'not-proven';
        // A removal activates nothing, so a saved removal whose runtime reload
        // did not finish is completed by Station's next reconciliation.
        const unloading = Boolean(pluginLifecycleUnapplied(result));
        reportListOutcome(
          unloading
            ? kept
              ? `Removed ${name}, still unloading. Data and code kept.`
              : `Removed ${name}. It finishes unloading in the background.`
            : kept
              ? `Removed ${name}. Its data and code are retained.`
              : `Removed ${name}.`,
        );
        deselectPlugin();
        if (appSlugs.length > 0)
          removeAppsMutation.mutate(
            { plugin: name, slugs: [...appSlugs] },
            {
              onError: () =>
                setMessage({ type: 'error', text: appsKeptMessage(name) }),
            },
          );
        await reloadClientPluginRegistry([name]);
      },
      onError: (error) => setMessage({ type: 'error', text: error.message }),
    });
    publishInboxDecision(mutation, confirmProposal);
  }

  async function revokePermission(pluginName: string, permission: string) {
    setRevokingPermissions((current) => new Set(current).add(permission));
    setMessage(null);
    try {
      const outcome = await revokePermissionMutation.mutateAsync({
        name: pluginName,
        permissions: [permission],
      });
      const label = describePermission(permission);
      const operation = outcome.reconciliation.operationId
        ? ` Cleanup operation ${outcome.reconciliation.operationId}.`
        : '';
      const action =
        outcome.reconciliation.status === 'winding-down' ||
        outcome.reconciliation.status === 'incomplete'
          ? {
              label:
                outcome.reconciliation.status === 'winding-down'
                  ? 'Check cleanup'
                  : 'Retry cleanup',
              invoke: () => {
                void revokePermission(pluginName, permission);
              },
            }
          : undefined;
      setMessage({
        type: 'success',
        text:
          outcome.reconciliation.status === 'completed'
            ? `${label} was removed and its runtime capability is retired.`
            : outcome.reconciliation.status === 'winding-down'
              ? `${label} was removed. Existing work is still winding down.${operation}`
              : outcome.reconciliation.status === 'superseded'
                ? `${label} changed again while runtime state was reconciling; the latest grant state won.`
                : `${label} was removed, but runtime cleanup is incomplete.${operation}`,
        ...(action ? { action } : {}),
      });
    } catch (error) {
      // A failed withdrawal used to be silent: the row stopped spinning, the
      // confirmation closed, and the permission was still there. Nothing is more misleading on a permission surface than a
      // removal that looks like it happened.
      setMessage({
        type: 'error',
        text:
          error instanceof Error
            ? `${describePermission(permission)} was not removed: ${error.message}`
            : `${describePermission(permission)} was not removed.`,
      });
    } finally {
      setRevokingPermissions((current) => {
        const next = new Set(current);
        next.delete(permission);
        return next;
      });
      setRevokeConfirm(null);
    }
  }

  function requestRevokePermission(
    pluginName: string,
    entry: { permission: string; tier: PermissionTier },
    label: string,
  ) {
    if (revokeNeedsConfirmation(entry.tier)) {
      setRevokeConfirm({ pluginName, permission: entry.permission, label });
      return;
    }
    void revokePermission(pluginName, entry.permission);
  }

  function savePluginSetting(name: string, key: string, value: unknown) {
    // The server merges keys. Replaying cached values can undo another edit.
    saveSettingsMutation.mutate({ name, settings: { [key]: value } });
  }

  async function createProjectForLayout() {
    if (!layoutAssignment) return;
    setAssigningLayout(true);
    try {
      const { slug } = await createProjectMutation.mutateAsync({
        name: quickProjectName,
        slug: slugifyProjectName(quickProjectName),
        slugFromName: true,
      });
      const createdLayout = await addLayoutFromPluginMutation.mutateAsync({
        projectSlug: slug,
        plugin: layoutAssignment.pluginName,
      });
      setLayoutAssignment(null);
      setLayout(slug, createdLayout.slug);
    } catch (error) {
      console.warn('Quick project creation failed', error);
      setMessage({
        type: 'error',
        text: 'Failed to create a project for the plugin layout.',
      });
    } finally {
      setAssigningLayout(false);
    }
  }

  /**
   * "Add to project" from the plugin detail page (#1536 G2). Installing a
   * starter opened this picker once and never again, so a layout the operator
   * skipped past — or installed from Registry — had no route to a project at
   * all. With exactly one project the destination is not a question: add the
   * layout and open it. Otherwise the existing picker asks, unchanged.
   */
  async function addPluginLayout(plugin: {
    name: string;
    displayName?: string;
    layout?: { slug: string };
  }) {
    const layoutSlug = plugin.layout?.slug;
    if (!layoutSlug) return;
    const displayName = plugin.displayName || plugin.name;
    const sole = soleLayoutTargetProject(projects);
    if (!sole) {
      setMessage(null);
      setQuickProjectName(displayName);
      setSelectedProjects(new Set());
      setLayoutAssignment({
        pluginName: plugin.name,
        displayName,
        layoutSlug,
      });
      return;
    }
    setAssigningLayout(true);
    try {
      const createdLayout = await addLayoutFromPluginMutation.mutateAsync({
        projectSlug: sole.slug,
        plugin: plugin.name,
      });
      setLayout(sole.slug, createdLayout.slug);
    } catch (error) {
      console.warn('Layout assignment failed', error);
      setMessage({
        type: 'error',
        text: `Failed to add the ${displayName} layout to ${sole.name}.`,
      });
    } finally {
      setAssigningLayout(false);
    }
  }

  async function addLayoutToProjects() {
    if (!layoutAssignment) return;
    setAssigningLayout(true);
    try {
      let firstCreated: { projectSlug: string; layoutSlug: string } | undefined;
      for (const slug of selectedProjects) {
        const createdLayout = await addLayoutFromPluginMutation.mutateAsync({
          projectSlug: slug,
          plugin: layoutAssignment.pluginName,
        });
        firstCreated ??= { projectSlug: slug, layoutSlug: createdLayout.slug };
      }
      setLayoutAssignment(null);
      if (firstCreated)
        setLayout(firstCreated.projectSlug, firstCreated.layoutSlug);
    } catch (error) {
      console.warn('Layout assignment failed', error);
      setMessage({
        type: 'error',
        text: 'Failed to add the plugin layout to one or more projects.',
      });
    } finally {
      setAssigningLayout(false);
    }
  }

  return {
    activeProposal,
    cancelProposedUpdate,
    canAddView: projectSettings.data?.views === true,
    openProjectView: setLayout,
    confirmProposedUpdate,
    updateConfirm,
    cancelRemove: () => {
      setRemoveConfirm(null);
      if (activeProposal?.kind === 'remove') setActiveProposal(null);
    },
    closePreview,
    reinstall,
    reinstallFromSource,
    selectedLocalSource,
    closeInstallModal: () => {
      closePreview();
      setShowInstallModal(false);
      if (activeProposal?.kind === 'install') setActiveProposal(null);
    },
    addPluginLayout,
    apiBase,
    assigningLayout,
    pluginsError,
    refetchPlugins,
    reloadRejectedPlugin,
    reloadRejectedPending,
    changelogData,
    changelogExpanded,
    createProjectForLayout,
    filtered,
    install,
    installMessage,
    installMutation,
    installSource,
    isLoading,
    items,
    ...placements,
    retrySettings: settings.isError ? () => void settings.refetch() : undefined,
    layoutAssignment,
    loadingProviderDetails,
    message,
    /** A recovery outcome outlives its panel, so the view keeps it. */
    setMessage,
    plugins,
    previewData,
    previewMutation,
    previewSkips,
    projects,
    providerDetails: providerDetails as PluginProviderDetail[] | undefined,
    queryClient,
    quickProjectName,
    remove,
    removeConfirm: removeConfirm?.name ?? null,
    requestConsent,
    revokeConfirm,
    revokePermission,
    revokingPermissions,
    requestRevokePermission,
    setRevokeConfirm,
    savePluginSetting,
    search,
    selected,
    selectedPlugin,
    selectedProjects,
    selectPlugin,
    deselectPlugin,
    setChangelogExpanded,
    setInstallMessage,
    setLayoutAssignment,
    setQuickProjectName,
    askToRemove,
    setSearch,
    setShowFolderPicker,
    setShowInstallModal,
    settingsData: settingsData
      ? {
          schema: settingsData.schema as PluginSettingField[],
          values: settingsData.values,
        }
      : undefined,
    showFolderPicker,
    showInstallModal,
    setInstallSourceAndReset: (value: string) => {
      setInstallSource(value);
      setInstallMessage(null);
      closePreview();
      // Editing the source means this is no longer the proposed install.
      if (activeProposal && !installMatchesProposal(activeProposal, value))
        setActiveProposal(null);
    },
    toggleExpandedProviders: (pluginName: string) =>
      setExpandedProviders((current) => toggleSetValue(current, pluginName)),
    expandedProviders,
    togglePreviewSkip: (key: string) =>
      setPreviewSkips((current) => toggleSetValue(current, key)),
    toggleProjectSelection: (slug: string, checked: boolean) =>
      setSelectedProjects((current) =>
        checked ? new Set(current).add(slug) : toggleSetValue(current, slug),
      ),
    toggleProvider,
    updateCheck,
    updateMutation,
    updatePlugin,
    updates,
    addLayoutToProjects,
  };
}

/**
 * The source status to show for an installed plugin. One folder can be the
 * source for only one installation, but two Projects can share a folder;
 * any of them that changed is the one worth offering.
 */
function preferredLocalSource(
  sources: readonly PluginLocalSourceStatus[],
  pluginName: string,
): PluginLocalSourceStatus | undefined {
  const matching = sources.filter((entry) => entry.pluginName === pluginName);
  return matching.find((entry) => entry.status === 'changed') ?? matching[0];
}

/**
 * What the server reported doing with the plugin's data, in words. Read
 * from the install result's `lifecycle.data`; nothing is said when the
 * server did not report it.
 */
function reinstalledDataSentence(result: unknown): string {
  const data = (result as { lifecycle?: { data?: unknown } } | null)?.lifecycle
    ?.data;
  if (data === 'preserved') return ' Its data was kept.';
  if (data === 'reset-with-prior-retained')
    return ' It starts with new data; the previous data is retained.';
  return '';
}
