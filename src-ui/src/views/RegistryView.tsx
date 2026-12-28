import {
  type RegistryCatalogTab,
  useInstalledRegistryItemsQuery,
  useInvalidateQuery,
  useRegistryIntegrationActionMutation,
  useRegistryItemsQuery,
  useRegistryLayoutActionMutation,
} from '@kontourai/station-sdk';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '../components/Button';
import { KitCatalog } from '../components/registry/KitCatalog';
import {
  getRegistryItemId,
  RegistryCatalog,
  type RegistryItem,
} from '../components/registry/RegistryCatalog';
import {
  layoutActionSuccessVerb,
  type RegistryLayoutAction,
} from '../components/registry/RegistryLayoutActions';
import { getRegistrySkillInstallRefusal } from '../components/registry/registryCatalogModel';
import { useNavigation } from '../contexts/NavigationContext';
import { AgentToolCatalog } from './agent-editor/AgentToolCatalog';
import { usePluginCatalogInstall } from './plugin-management/usePluginCatalogInstall';
import './PluginManagementView.css';
import './RegistryView.css';
import './page-layout.css';

function registryInstallationKey(tab: RegistryCatalogTab, itemId: string) {
  return `${tab}:${itemId}`;
}

export function RegistryView({
  initialTab,
  toolPicker = false,
  onInstalled,
  installTarget,
}: {
  initialTab?: RegistryCatalogTab;
  toolPicker?: boolean;
  onInstalled?: () => void;
  installTarget?: string;
} = {}) {
  const { navigate } = useNavigation();
  const invalidateQuery = useInvalidateQuery();
  const [activeTab, setActiveTab] = useState<RegistryCatalogTab>(
    initialTab ?? 'layouts',
  );
  // The URL is authoritative: Back/Forward (or any in-app navigation that
  // changes /registry/:tab while this view stays mounted) must re-sync the
  // rendered tab — initializer-only state desyncs on popstate (archive#2678).
  useEffect(() => {
    setActiveTab(initialTab ?? 'layouts');
  }, [initialTab]);
  // The agent editor's tool picker switches its own tabs in place.
  const selectTab = (tab: RegistryCatalogTab) => setActiveTab(tab);
  const [message, setMessage] = useState<string | null>(null);
  const [search, setSearch] = useState(installTarget ?? '');
  const [selectedSource, setSelectedSource] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [inspectedSelection, setInspectedSelection] = useState<{
    tab: RegistryCatalogTab;
    item: RegistryItem;
  } | null>(null);
  const [installationOverrides, setInstallationOverrides] = useState(
    () => new Map<string, boolean>(),
  );
  const {
    data: availableData,
    error: availableError,
    isLoading: loadingAvailable,
    dataUpdatedAt: availableUpdatedAt,
    refetch: refetchAvailable,
  } = useRegistryItemsQuery<RegistryItem>(
    activeTab === 'kits' ? 'layouts' : activeTab,
    { enabled: activeTab !== 'kits' },
  );
  const {
    data: installedData,
    error: installedError,
    isLoading: loadingInstalled,
    refetch: refetchInstalled,
  } = useInstalledRegistryItemsQuery<RegistryItem>(
    activeTab === 'kits' ? 'layouts' : activeTab,
    { enabled: activeTab !== 'kits' },
  );
  useEffect(() => {
    if (availableUpdatedAt || availableError)
      void invalidateQuery(['registry', 'sources']);
  }, [availableError, availableUpdatedAt, invalidateQuery]);
  const available = availableData ?? [];
  const installed = installedData ?? [];
  const integrationMutation = useRegistryIntegrationActionMutation();
  const layoutMutation = useRegistryLayoutActionMutation();
  const {
    startInstall,
    previewMutation,
    pluginMutation,
    pendingItem,
    outcomeFor,
    remove,
    modal: pluginInstallModal,
  } = usePluginCatalogInstall({
    // Read when an install settles, after `actionCallbacks` below exists.
    actionCallbacks: (...args) => actionCallbacks(...args),
    setMessage,
    onInstalled,
  });

  const installedIds = useMemo(
    () => new Set(installed.map(getRegistryItemId)),
    [installed],
  );
  const isInstalled = (item: RegistryItem, itemId: string) => {
    const override = installationOverrides.get(
      registryInstallationKey(activeTab, itemId),
    );
    return override ?? (installedIds.has(itemId) || !!item.installed);
  };
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const items =
      selectedSource === 'all'
        ? available
        : available.filter((item) => item.catalog?.sourceId === selectedSource);
    if (!query) return items;
    return items.filter((item) =>
      [
        getRegistryItemId(item),
        item.displayName,
        item.description,
        item.source,
        item.version,
      ].some((value) => value?.toLowerCase().includes(query)),
    );
  }, [available, search, selectedSource]);
  const selectedItem = useMemo(() => {
    if (inspectedSelection?.tab === activeTab) {
      const { item } = inspectedSelection;
      if (activeTab !== 'layouts') return item;
      const id = getRegistryItemId(item);
      return (
        availableData?.find((layout) => getRegistryItemId(layout) === id) ??
        item
      );
    }
    if (filtered.length === 0) return null;
    return (
      filtered.find((item) => getRegistryItemId(item) === selectedId) ??
      filtered[0]
    );
  }, [filtered, selectedId, inspectedSelection, activeTab, availableData]);

  useEffect(() => {
    if (filtered.length === 0) {
      setSelectedId(null);
    } else if (!selectedItem) {
      setSelectedId(getRegistryItemId(filtered[0]));
    }
  }, [filtered, selectedItem]);

  const selectedItemId = selectedItem ? getRegistryItemId(selectedItem) : null;
  const selectedInstalled = selectedItem
    ? isInstalled(selectedItem, selectedItemId ?? '')
    : false;
  const pendingId =
    activeTab === 'integrations'
      ? integrationMutation.variables?.id
      : activeTab === 'layouts'
        ? layoutMutation.variables?.id
        : (pendingItem ?? pluginMutation.variables?.id);
  const mutationPending =
    activeTab === 'integrations'
      ? integrationMutation.isPending
      : activeTab === 'layouts'
        ? layoutMutation.isPending
        : !!pendingItem || pluginMutation.isPending;

  const runLayoutAction = (
    item: RegistryItem,
    itemId: string,
    action: RegistryLayoutAction,
  ) => {
    setMessage(null);
    layoutMutation.mutate(
      { id: itemId, action },
      {
        onError: (error: Error) => setMessage(error.message),
        onSuccess: () =>
          setMessage(
            `${layoutActionSuccessVerb(action)} ${item.name || itemId}`,
          ),
      },
    );
  };

  const actionCallbacks = (
    tab: RegistryCatalogTab,
    item: RegistryItem,
    itemId: string,
    isInstalled: boolean,
    /**
     * How the outcome is reported. The default is the page's inline row; a
     * plugin install passes the shared toast instead (#1536 G7) — a grey
     * inline bar reading "Installed Getting Started Starter" sat directly
     * above the catalog and read as another result rather than as the answer
     * to what had just been asked for.
     */
    reportSuccess?: () => void,
  ) => ({
    onError: (error: Error) => setMessage(error.message),
    onSuccess: () => {
      if (!isInstalled && tab === 'integrations') onInstalled?.();
      const installationKey = registryInstallationKey(tab, itemId);
      setInstallationOverrides((current) => {
        const next = new Map(current);
        next.set(installationKey, !isInstalled);
        return next;
      });
      if (reportSuccess) {
        reportSuccess();
      } else {
        setMessage(
          `${isInstalled ? 'Removed' : 'Installed'} ${item.displayName || itemId}`,
        );
      }
      void refetchInstalled().finally(() => {
        setInstallationOverrides((current) => {
          const next = new Map(current);
          next.delete(installationKey);
          return next;
        });
      });
    },
  });

  const runAction = (
    item: RegistryItem,
    itemId: string,
    isInstalled: boolean,
  ) => {
    const action = isInstalled ? 'uninstall' : 'install';
    const refusal = isInstalled
      ? null
      : getRegistrySkillInstallRefusal(activeTab, item);
    if (refusal) {
      setMessage(refusal);
      return;
    }
    // Installing a plugin (the tool picker's Plugins tab) starts at the
    // preview: the decision the server needs is about the previewed bytes,
    // so there is nothing honest to send until the preview has been shown.
    if (action === 'install' && activeTab === 'plugins') {
      startInstall(activeTab, item, itemId);
      return;
    }
    const callbacks = actionCallbacks(activeTab, item, itemId, isInstalled);
    if (activeTab === 'integrations') {
      integrationMutation.mutate({ id: itemId, action }, callbacks);
    } else if (activeTab === 'plugins' && isInstalled) {
      remove(itemId, item.installedPluginName ?? itemId, callbacks.onSuccess);
    } else {
      pluginMutation.mutate(
        {
          id: isInstalled ? (item.installedPluginName ?? itemId) : itemId,
          action,
        },
        callbacks,
      );
    }
  };

  // Each catalogue is a page entered from where its kind is used. The
  // remote extension code controls live with installed apps (Apps ›
  // Library) and Discover, where extension code is added and runs.
  return (
    <div className="registry-view">
      {installTarget ? (
        <div>
          <div className="settled-outcome-host">
            <Button
              variant="primary"
              disabled={
                previewMutation.isPending || mutationPending || !selectedItem
              }
              onClick={() => {
                if (selectedItem)
                  runAction(
                    selectedItem,
                    getRegistryItemId(selectedItem),
                    isInstalled(selectedItem, getRegistryItemId(selectedItem)),
                  );
              }}
            >
              Review {selectedItem?.displayName || 'tool'} permissions
            </Button>
            {outcomeFor(selectedItemId)}
          </div>
          {message && <p role="status">{message}</p>}
        </div>
      ) : toolPicker ? (
        <AgentToolCatalog
          tab={activeTab}
          onTab={selectTab}
          search={search}
          onSearch={setSearch}
          source={selectedSource}
          onSource={setSelectedSource}
          items={filtered}
          loading={loadingAvailable && availableData === undefined}
          error={availableError as Error | null}
          message={message}
          installed={isInstalled}
          pendingId={
            previewMutation.isPending ? previewMutation.variables : pendingId
          }
          pending={mutationPending || previewMutation.isPending}
          outcomeFor={activeTab === 'plugins' ? outcomeFor : undefined}
          onInstall={runAction}
        />
      ) : (
        <RegistryCatalog
          model={{
            activeTab,
            search,
            message,
            isLoading: loadingAvailable && availableData === undefined,
            loadError: availableError as Error | null,
            isCheckingInstalled:
              (loadingInstalled && installedData === undefined) ||
              !!installedError,
            installedStatusError: installedError as Error | null,
            available,
            filtered,
            installedIds,
            installationOverrides,
            selectedItem,
            selectedItemId,
            selectedInstalled,
            selectedActionPending:
              (mutationPending && pendingId === selectedItemId) ||
              (previewMutation.isPending &&
                previewMutation.variables === selectedItemId),
            layoutPendingId: layoutMutation.variables?.id,
            layoutPending: layoutMutation.isPending,
          }}
          actions={{
            setSearch,
            clearMessage: () => setMessage(null),
            select: (id) => {
              setSelectedId(id);
              const item = available.find(
                (item) => getRegistryItemId(item) === id,
              );
              if (item) setInspectedSelection({ tab: activeTab, item });
            },
            runAction,
            runLayoutAction,
            onUseLayout: (id) => {
              setSelectedId(id);
              setMessage(
                'Choose a project, then select Add layout to apply this ready layout.',
              );
            },
            retryInstalled: () => {
              void refetchInstalled();
            },
            retryCatalog: () => {
              void refetchAvailable();
            },
            renderKits: () => <KitCatalog />,
            openOwner: navigate,
          }}
        />
      )}
      {pluginInstallModal}
    </div>
  );
}
