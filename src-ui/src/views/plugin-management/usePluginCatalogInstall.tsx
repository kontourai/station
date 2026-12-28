import { pluginLifecycleUnapplied } from '@kontourai/station-contracts/plugin';
import {
  type RegistryCatalogTab,
  usePluginRegistryInstallMutation,
  usePluginRegistryPreviewMutation,
  usePluginsQuery,
  useReloadPluginsMutation,
} from '@kontourai/station-sdk';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import type { RegistryItem } from '../../components/registry/RegistryCatalog';
import {
  INSTALL_WORDS,
  SettledOutcome,
  writeWords,
} from '../../components/SettledOutcome';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useToast } from '../../contexts/ToastContext';
import { usePermissions } from '../../core/PermissionManager';
import { pluginRegistry } from '../../core/PluginRegistry';
import { useSettledWrite, type WriteState } from '../../hooks/useSettledWrite';
import { describeStationFailure } from '../../utils/stationFailure';
import { type AppPlacement, usePlaceInstalledApp } from './appPlacement';
import { InstallPreviewExtensionAccess } from './InstallPreviewExtensionAccess';
import { InstallPreviewModal } from './InstallPreviewModal';
import { installedDependencyPermissions, type PreviewData } from './types';
import {
  pendingInstallPermissions,
  unappliedMessage,
  unappliedTone,
} from './view-utils';

const REMOVE_WORDS = writeWords('Removed', 'Removing', 'Remove');

/** The catalog whose entries install as plugins, through the preview. */
export type PluginCatalogTab = Extract<RegistryCatalogTab, 'plugins'>;

/**
 * How a caller reports an install's outcome: the same callbacks it gives its
 * other catalog actions. `reportSuccess` replaces its default success line.
 */
export type PluginCatalogActionCallbacks = (
  tab: RegistryCatalogTab,
  item: RegistryItem,
  itemId: string,
  isInstalled: boolean,
  reportSuccess?: () => void,
) => { onError: (error: Error) => void; onSuccess: () => void };

/** One person's decision about one app. Several can be under way. */
interface PluginRun {
  key: string;
  id: string;
  removing: boolean;
  input: {
    variables: Parameters<
      ReturnType<typeof usePluginRegistryInstallMutation>['mutate']
    >[0];
    name?: string;
    present?: boolean;
    onSuccess: (result: unknown) => unknown;
  };
  state: WriteState;
}

/** Carries out one run and finds out how it ended, beside all others. */
function PluginRunner({
  run,
  onState,
}: {
  run: PluginRun;
  onState: (run: PluginRun, state: WriteState) => void;
}) {
  const scope = useHostRequestAuthorityScope();
  const pluginMutation = usePluginRegistryInstallMutation();
  const pluginsQuery = usePluginsQuery();
  // A catalog id need not be the installed name. Only a change from a
  // known starting state can settle this operation, never presence alone.
  const write = useSettledWrite<PluginRun['input'], unknown>({
    write: ({ variables }) => pluginMutation.mutateAsync(variables),
    isCurrent: scope?.isCurrent,
    readBack: async ({ name, present, variables }) => {
      const wanted = variables.action === 'install';
      if (!name || present === undefined || present === wanted)
        return 'untellable';
      const answer = await pluginsQuery.refetch();
      if (answer.isError || !answer.data) return 'unknown';
      const row = answer.data.find((row) => row.name === name);
      if (row && 'status' in row && row.status === 'rejected')
        return 'untellable';
      return Boolean(row) === wanted ? 'applied' : 'absent';
    },
    what: ({ name }) => name ?? 'The app',
    verb: 'changed',
    onSaved: (result, input) => {
      if (scope?.isCurrent()) void input.onSuccess(result);
    },
  });
  const { run: send, state } = write;
  const first = useRef(run);
  useEffect(() => {
    let gone = false;
    // After the commit, so that a mount tried twice sends it once.
    queueMicrotask(() => {
      if (!gone) void send(first.current.input);
    });
    return () => {
      gone = true;
    };
  }, [send]);
  useEffect(() => {
    if (state.kind !== 'idle') onState(first.current, state);
  }, [onState, state]);
  return null;
}

/**
 * The one way a catalog entry that resolves as a plugin is installed, shared
 * by Apps › Discover and the catalogue pages that still list plugins. It
 * previews the resolved source, takes the person's decision on what the
 * preview found, and sends that decision with the install (archive#4288).
 * Without it the server refuses any plugin that contributes code; the old
 * one-click path never built the bundle, so its layout components could never
 * register (#765 D1).
 */
export function usePluginCatalogInstall({
  actionCallbacks,
  setMessage,
  onInstalled,
  onReviewRemoval,
}: {
  actionCallbacks: PluginCatalogActionCallbacks;
  setMessage: (message: string | null) => void;
  onInstalled?: () => void;
  onReviewRemoval?: (item: RegistryItem, plugin: string) => void;
}) {
  const { navigate } = useNavigation();
  const scope = useHostRequestAuthorityScope();
  const { showToast } = useToast();
  const [pluginInstallPreview, setPluginInstallPreview] = useState<{
    tab: RegistryCatalogTab;
    item: RegistryItem;
    itemId: string;
    data: PreviewData;
  } | null>(null);
  const [previewSkips, setPreviewSkips] = useState<Set<string>>(
    () => new Set(),
  );
  const previewMutation = usePluginRegistryPreviewMutation();
  const reloadPluginsMutation = useReloadPluginsMutation();
  const { requestConsent, requestInstallConsent } = usePermissions();
  const placeInstalledApp = usePlaceInstalledApp();
  const [runs, setRuns] = useState<PluginRun[]>([]);
  const settle = useCallback(
    (ended: PluginRun, state: WriteState) =>
      setRuns((all) =>
        all.map((run) => (run.key === ended.key ? { ...run, state } : run)),
      ),
    [],
  );
  /** A new decision about an app replaces what its last one left behind. */
  const begin = (id: string, removing: boolean, input: PluginRun['input']) =>
    setRuns((all) => [
      ...all.filter((run) => run.id !== id),
      {
        key: randomCorrelationId(),
        id,
        removing,
        input,
        state: { kind: 'saving' },
      },
    ]);
  const isRunning = (id?: string | null) =>
    runs.some((run) => run.id === id && run.state.kind === 'saving');
  const pluginsQuery = usePluginsQuery();
  const { data: installedPluginRows } = pluginsQuery;
  function present(name?: string) {
    if (!name || !installedPluginRows || pluginsQuery.isError) return undefined;
    return installedPluginRows.some((row) => row.name === name);
  }
  function remove(
    itemId: string,
    name: string,
    onSuccess: (result: unknown) => void,
  ) {
    begin(itemId, true, {
      variables: { id: name, action: 'uninstall' },
      name,
      present: present(name),
      onSuccess,
    });
  }
  function outcomeFor(itemId?: string | null) {
    const run = runs.find((one) => one.id === itemId);
    if (!run || run.state.kind === 'idle' || run.state.kind === 'saved')
      return null;
    return (
      <SettledOutcome
        dismissible
        state={run.state}
        words={run.removing ? REMOVE_WORDS : INSTALL_WORDS}
      />
    );
  }

  /**
   * Starts an install at the preview: the decision the server needs is about
   * the previewed bytes, so there is nothing honest to send until the preview
   * has been shown.
   */
  const startInstall = (
    tab: PluginCatalogTab,
    item: RegistryItem,
    itemId: string,
  ) => {
    setMessage(null);
    // A failed preview is terminal mutation state, not a disabled install
    // action. Clear it before each attempt so the selected-card entry point
    // remains live after a refusal, transport error, or malformed response.
    previewMutation.reset();
    previewMutation.mutate(itemId, {
      onSuccess: (data: PreviewData & { code?: string }) => {
        if (
          !data.valid ||
          !data.contentDigest ||
          !data.permissions ||
          !Array.isArray(data.components) ||
          !Array.isArray(data.conflicts)
        ) {
          setMessage(
            data.error ||
              `Could not preview ${item.displayName || itemId} before install`,
          );
          return;
        }
        setPreviewSkips(
          new Set(
            data.conflicts.map((conflict) => {
              return `${conflict.type}:${conflict.id}`;
            }),
          ),
        );
        setPluginInstallPreview({ tab, item, itemId, data });
      },
      onError: (error: Error) => setMessage(error.message),
    });
  };

  const confirmPluginInstall = async (
    installAgainWhileInactive = false,
    agentEngines?: Record<string, string | null>,
    placement?: AppPlacement,
  ) => {
    const preview = pluginInstallPreview;
    if (!preview) return;
    const { data, item, itemId, tab } = preview;
    if (!data.contentDigest || !data.permissions) return;
    const displayName =
      data.manifest?.displayName ||
      data.manifest?.name ||
      item.displayName ||
      itemId;
    const inactiveName = (installedPluginRows ?? []).find(
      (row) =>
        !('status' in row && row.status === 'rejected') &&
        row.name === data.manifest?.name &&
        'installationReadiness' in row &&
        row.installationReadiness?.state === 'pending' &&
        !('activationInFlight' in row && row.activationInFlight),
    )?.name;
    if (inactiveName && !installAgainWhileInactive) {
      // Recovered, not installed again: see Library's install.
      showToast(
        `${displayName} is already installed but not active. Recover it to activate it; installing it again adds another copy of its code.`,
        undefined,
        undefined,
        [
          {
            label: 'Recover plugin',
            variant: 'primary' as const,
            onClick: () => {
              setPluginInstallPreview(null);
              navigate(`/apps/library/${encodeURIComponent(inactiveName)}`);
            },
          },
          {
            label: 'Install again anyway',
            onClick: () =>
              void confirmPluginInstall(true, agentEngines, placement),
          },
        ],
        'warning',
      );
      return;
    }
    const pendingConsent = pendingInstallPermissions(
      data.permissions,
      data.dependencies,
    );
    if (pendingConsent.length > 0) {
      const approved = await requestInstallConsent(
        data.manifest?.name || itemId,
        displayName,
        pendingConsent,
      );
      if (!approved) {
        setPluginInstallPreview(null);
        setMessage(
          `Install declined for ${displayName}. Nothing was added or changed.`,
        );
        return;
      }
    }
    setPluginInstallPreview(null);
    // The installed plugin's own name, which is what selects it in Plugins —
    // a registry id is only the catalog's handle for it.
    const installedPluginName = data.manifest?.name;
    // The preview's own component list is what the modal just showed the
    // operator, and the server derives it from the staged manifest — so the
    // offer to place a layout is made exactly when a layout was reviewed.
    const addsLayout = data.components.some(
      (component) => component.type === 'layout',
    );
    const baseCallbacks = actionCallbacks(tab, item, itemId, false, () => {
      setMessage(null);
      showToast(
        `Installed ${displayName}`,
        undefined,
        undefined,
        // Named for what it DOES. It navigates to the installed
        // plugin's detail page, where "What it adds" carries the action that
        // actually places the layout (and adds it outright when there is only
        // one project); calling it "Add to project" promised an add this button
        // does not perform.
        addsLayout && installedPluginName
          ? [
              {
                label: 'Open plugin',
                variant: 'primary' as const,
                onClick: () =>
                  navigate(
                    `/apps/library/${encodeURIComponent(installedPluginName)}`,
                  ),
              },
            ]
          : undefined,
        'success',
      );
    });
    const onSuccess = async (result: unknown) => {
      const unapplied = pluginLifecycleUnapplied(result);
      if (unapplied) {
        // Saved, not applied: the same outcome Library reports.
        // No dependency host review now; it refuses a plugin that is not
        // active, and the plugin's own row finishes the activation.
        actionCallbacks(tab, item, itemId, false, () => {
          setMessage(null);
          showToast(
            unappliedMessage('installed', displayName, unapplied),
            undefined,
            undefined,
            installedPluginName
              ? [
                  {
                    label: 'Open plugin',
                    variant: 'primary' as const,
                    onClick: () =>
                      navigate(
                        `/apps/library/${encodeURIComponent(installedPluginName)}`,
                      ),
                  },
                ]
              : undefined,
            unappliedTone(unapplied),
          );
        }).onSuccess();
        if (unapplied.kind === 'projection')
          await reloadPluginsMutation.mutateAsync().catch(() => {});
        return;
      }
      baseCallbacks.onSuccess();
      void pluginRegistry.reload();
      const dependencyStatus = installedDependencyPermissions(result);
      if (
        dependencyStatus === undefined &&
        (data.dependencies?.length ?? 0) > 0
      ) {
        setMessage(
          `${displayName} is installed, but Station did not report current dependency approval status. Check the app in Library on the Station host.`,
        );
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
          setMessage(
            `${displayName} is installed, but dependency ${dependency.id} still requires host approval.`,
          );
          break;
        }
      }
      await reloadPluginsMutation.mutateAsync().catch((error) => {
        setMessage(
          `Installed ${displayName}, but plugin activation could not be refreshed: ${describeStationFailure(error).body}`,
        );
      });
      // The server announces the install over SSE too; reloading here makes
      // the new layout components register without depending on that
      // connection being up.
      await pluginRegistry.reload();
      // #5462: where the review said to put it.
      if (placement && installedPluginName) {
        const failures = await placeInstalledApp(
          installedPluginName,
          displayName,
          placement,
        );
        if (failures.length > 0) setMessage(failures.join(' '));
      }
      onInstalled?.();
    };
    const variables = {
      id: itemId,
      action: 'install' as const,
      consent: {
        registryTrustRevision: data.registryTrustRevision,
        ...(data.grantRevision !== undefined
          ? { grantRevision: data.grantRevision }
          : {}),
        permissions: data.permissions.required,
        contentDigest: data.contentDigest,
        dependencies: (data.dependencies ?? []).map(
          (dependency) => dependency.id,
        ),
        ...((data.dependencies ?? []).some((dependency) => dependency.consent)
          ? {
              dependencyApprovals: (data.dependencies ?? []).flatMap(
                (dependency) =>
                  dependency.consent
                    ? [
                        {
                          id: dependency.id,
                          registryTrustRevision:
                            dependency.consent.registryTrustRevision,
                          ...(dependency.consent.grantRevision !== undefined
                            ? {
                                grantRevision: dependency.consent.grantRevision,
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
      skip: Array.from(previewSkips),
      // #6085: the engine picked for each contributed Agent in the preview.
      ...(agentEngines ? { agentEngines } : {}),
    };
    begin(itemId, false, {
      variables,
      name: installedPluginName,
      present: present(installedPluginName),
      onSuccess,
    });
  };

  // Only the staged manifest identifies the package the listing will write.
  // Do not solicit install consent for an occupied target the server refuses.
  const target = pluginInstallPreview?.data.manifest?.name;
  const existing =
    target && installedPluginRows?.find((row) => row.name === target);
  const canReviewRemoval =
    existing &&
    !('status' in existing) &&
    !existing.activationInFlight &&
    existing.installationReadiness?.state !== 'pending' &&
    !pluginsQuery.isError;
  const closePreview = () => setPluginInstallPreview(null);
  const modal: ReactNode =
    pluginInstallPreview &&
    onReviewRemoval &&
    target &&
    (existing || pluginInstallPreview.data.installationRevision) ? (
      <Dialog
        title="This app name is already in use"
        onClose={closePreview}
        closeLabel="Cancel"
        footer={
          <>
            {canReviewRemoval && (
              <Button
                variant="secondary"
                onClick={() => {
                  closePreview();
                  onReviewRemoval(pluginInstallPreview.item, existing.name);
                }}
              >
                Review removal
              </Button>
            )}
            <Button
              variant="primary"
              onClick={() => {
                closePreview();
                navigate(`/apps/library/${encodeURIComponent(target)}`);
              }}
            >
              Open in library
            </Button>
          </>
        }
      >
        <p>
          <strong>
            {target}
            {existing && 'version' in existing ? ` v${existing.version}` : ''}
          </strong>{' '}
          is already in your Library. This listing can’t replace it because it
          was installed separately.
        </p>
        <p>
          {canReviewRemoval
            ? 'To switch sources, remove the installed app, then review this listing again. The new installation may start with separate data.'
            : 'Check its status and recovery options in Library before trying again.'}
        </p>
      </Dialog>
    ) : pluginInstallPreview ? (
      <InstallPreviewModal
        previewData={pluginInstallPreview.data}
        extensionAccess={
          <InstallPreviewExtensionAccess preview={pluginInstallPreview.data} />
        }
        previewSkips={previewSkips}
        installPending={isRunning(pluginInstallPreview.itemId)}
        onClose={closePreview}
        onToggleSkip={(key) =>
          setPreviewSkips((current) => {
            const next = new Set(current);
            if (next.has(key)) {
              next.delete(key);
            } else {
              next.add(key);
            }
            return next;
          })
        }
        installRoute="registry"
        onConfirm={(_dataPolicy, agentEngines, placement) =>
          void confirmPluginInstall(false, agentEngines, placement)
        }
      />
    ) : null;

  return {
    pluginsQuery,
    startInstall,
    previewMutation,
    modal: (
      <>
        {runs.map((run) => (
          <PluginRunner key={run.key} run={run} onState={settle} />
        ))}
        {modal}
      </>
    ),
    outcomeFor,
    isRunning,
    anyRunning: runs.some((run) => run.state.kind === 'saving'),
    remove,
  };
}
