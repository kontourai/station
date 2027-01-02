import { pluginLifecycleTargetName } from '@kontourai/station-sdk';
import { useRef, useState } from 'react';
import { AppViewPickerSurface } from '../components/app-views/AppViewPickerSurface';
import type { InstalledApp } from '../components/app-views/app-view-model';
import { Button } from '../components/Button';
import { PlugGlyph } from '../components/icons/Glyph';
import { LayoutIcon } from '../components/icons/LayoutIcon';
import { LazyBoundary, MissingPart } from '../components/LazyBoundary';
import { SplitPaneLayout } from '../components/SplitPaneLayout';
import { SkeletonBlock } from '../components/state';
import { useIsMobile } from '../hooks/useIsMobile';
import './PluginManagementView.css';
import './page-layout.css';
import './editor-layout.css';
import { ConfirmModal } from '../components/modals/ConfirmModal';
import { describePermission } from '../core/permission-vocabulary';
import { APPS_SUBTITLE } from './apps/appsCopy';
import { loadAskToAddPluginModal } from './plugin-management/loadAskToAddPluginModal';
import { NewPluginModal } from './plugin-management/NewPluginModal';
import { PluginDetailPanel } from './plugin-management/PluginDetailPanel';
import { PluginEmptyState } from './plugin-management/PluginEmptyState';
import { PluginModalStack } from './plugin-management/PluginModalStack';
import { isRejectedPlugin } from './plugin-management/types';
import { usePluginManagementAuthority } from './plugin-management/usePluginManagementAuthority';
import { usePluginManagementViewModel } from './plugin-management/usePluginManagementViewModel';
import { soleLayoutTargetProject } from './plugin-management/view-utils';

const loadProjectPicker = () =>
  import('../components/app-views/AddAppToProjectMenu');
export function PluginManagementView() {
  const {
    activeProposal,
    cancelProposedUpdate,
    canAddView,
    cancelRemove,
    closeInstallModal,
    closePreview,
    reinstall,
    reinstallFromSource,
    selectedLocalSource,
    confirmProposedUpdate,
    updateConfirm,
    addLayoutToProjects,
    addPluginLayout,
    assigningLayout,
    changelogData,
    changelogExpanded,
    createProjectForLayout,
    deselectPlugin,
    expandedProviders,
    filtered,
    install,
    installMessage,
    installMutation,
    installSource,
    isLoading,
    pluginsError,
    refetchPlugins,
    reloadRejectedPending,
    reloadRejectedPlugin,
    items,
    apps,
    projectViews,
    placement,
    personalApps = [],
    retrySettings,
    layoutAssignment,
    loadingProviderDetails,
    message,
    openProjectView,
    setMessage,
    plugins,
    previewData,
    previewMutation,
    previewSkips,
    projects,
    providerDetails,
    queryClient,
    quickProjectName,
    remove,
    removeConfirm,
    requestRevokePermission,
    revokeConfirm,
    revokePermission,
    revokingPermissions,
    setRevokeConfirm,
    requestConsent,
    savePluginSetting,
    search,
    selected,
    selectedPlugin,
    selectedProjects,
    selectPlugin,
    setChangelogExpanded,
    setInstallMessage,
    setInstallSourceAndReset,
    setLayoutAssignment,
    askToRemove,
    setSearch,
    setShowFolderPicker,
    setShowInstallModal,
    showFolderPicker,
    showInstallModal,
    settingsData,
    toggleExpandedProviders,
    togglePreviewSkip,
    toggleProjectSelection,
    toggleProvider,
    updateCheck,
    updateMutation,
    updatePlugin,
    updates,
  } = usePluginManagementViewModel();
  const [showNewPlugin, setShowNewPlugin] = useState(false);
  // Only the operator installs, updates, removes or configures an app. Anyone
  // else gets "Ask to add", which the operator sees as a request.
  const canManage = usePluginManagementAuthority();
  const [askToAdd, setAskToAdd] = useState(false);
  const [appForProject, setAppForProject] = useState<InstalledApp>();
  const removeReturnFocus = useRef<HTMLElement | null>(null);
  const pickerAnchor = useRef<HTMLButtonElement>(null);
  const mobile = useIsMobile();
  const closePicker = () => setAppForProject(undefined);
  const checkStatus = updateCheck.isError
    ? 'unavailable'
    : updateCheck.data?.status;
  const checkMessage = updateCheck.isFetching
    ? 'Checking for plugin updates…'
    : checkStatus === 'unavailable'
      ? 'Plugin update check unavailable.'
      : checkStatus === 'partial'
        ? 'Some plugin update sources could not be checked.'
        : checkStatus === 'unknown'
          ? 'This Station did not report whether the update check completed.'
          : updateCheck.data?.managedByPolicy?.length
            ? 'Some plugin updates are managed by policy.'
            : checkStatus === 'complete' && updates.length === 0
              ? 'No plugin updates found.'
              : null;

  return (
    <>
      <SplitPaneLayout
        label="apps"
        listClassName="plugins__list"
        title="Apps"
        subtitle={APPS_SUBTITLE}
        items={items.map((item) => {
          const app = personalApps.find((board) => board.plugin === item.id);
          return {
            ...item,
            icon: <LayoutIcon layout={app ?? { name: item.name }} />,
          };
        })}
        loading={isLoading}
        error={pluginsError}
        onRetry={() => void refetchPlugins()}
        listErrorTitle="Couldn't load plugins"
        // Keep the URL while loading. After removal or rejection, an old
        // link must not hide the list or select a different row by name.
        selectedId={isLoading || selected ? selectedPlugin : null}
        onSelect={selectPlugin}
        onDeselect={deselectPlugin}
        onSearch={setSearch}
        searchValue={search}
        listFilteredEmptyNoun="plugins"
        collectionEmpty={plugins.length === 0}
        searchPlaceholder="Search plugins..."
        // While the operator answer is unknown, offer neither action.
        onAdd={
          canManage === undefined
            ? undefined
            : () => {
                if (!canManage) {
                  setAskToAdd(true);
                  return;
                }
                setInstallMessage(null);
                setShowInstallModal(true);
              }
        }
        addLabel={canManage ? 'Install plugin' : 'Ask to add'}
        listEmptyTitle="No plugins installed yet"
        listEmptyDescription={
          canManage === false
            ? "This Station's operator adds apps. Ask to add one you'd like."
            : 'Find apps in Discover, or install a plugin from a folder or Git URL.'
        }
        headerActions={
          // Beside Install plugin: someone looking to add a plugin is also the
          // person who might want to build one. It writes to the Station's
          // computer, so it is there for whoever may install one.
          canManage && (
            <Button
              variant="secondary"
              className="plugins__registry-btn"
              onClick={() => setShowNewPlugin(true)}
            >
              New plugin
            </Button>
          )
        }
        listIntro={
          canManage &&
          checkMessage && (
            <div className="plugins__update-check">
              <span role="status">{checkMessage}</span>
              {checkStatus && checkStatus !== 'complete' && (
                <Button
                  size="sm"
                  disabled={updateCheck.isFetching}
                  onClick={() => void updateCheck.refetch()}
                >
                  Retry update check
                </Button>
              )}
            </div>
          )
        }
        emptyIcon={<PlugGlyph />}
        emptyDescription="Select a plugin from the list or install a new one"
        emptyContent={
          <PluginEmptyState
            updates={updates}
            filteredPlugins={filtered}
            message={message}
            onUpdateAll={() =>
              updates.forEach((update) => updatePlugin(update.name))
            }
          />
        }
      >
        {selected && (
          <PluginDetailPanel
            canManage={canManage ?? null}
            selected={selected}
            apps={apps}
            projectViews={projectViews}
            placement={placement}
            retrySettings={retrySettings}
            updates={updates}
            message={message}
            settingsData={settingsData}
            changelogData={changelogData}
            expandedProviders={expandedProviders}
            providerDetails={providerDetails}
            loadingProviderDetails={loadingProviderDetails}
            changelogExpanded={changelogExpanded}
            updatePending={updateMutation.isPending}
            updateTarget={
              updateMutation.variables === undefined
                ? undefined
                : pluginLifecycleTargetName(updateMutation.variables)
            }
            onUpdate={updatePlugin}
            onCheckUpdates={() =>
              queryClient.invalidateQueries({
                queryKey: ['plugin-updates'],
              })
            }
            onRemove={(name, trigger) => {
              removeReturnFocus.current = trigger ?? null;
              askToRemove(name);
            }}
            onRecoveryOutcome={setMessage}
            onToggleProviders={toggleExpandedProviders}
            onToggleProvider={toggleProvider}
            onSaveSetting={savePluginSetting}
            onToggleChangelog={() => setChangelogExpanded((value) => !value)}
            revokingPermissions={revokingPermissions}
            onReloadRejected={() => void reloadRejectedPlugin()}
            onInstallAgain={() => {
              setInstallMessage(null);
              setShowInstallModal(true);
            }}
            reloadRejectedPending={reloadRejectedPending}
            layoutTargetProjectName={
              canAddView
                ? null
                : (soleLayoutTargetProject(projects)?.name ?? null)
            }
            addLayoutPending={assigningLayout}
            localSource={selectedLocalSource}
            localSourceProjectName={
              projects.find(
                (project) => project.slug === selectedLocalSource?.projectSlug,
              )?.name
            }
            reinstallPending={!!reinstall && previewMutation.isPending}
            onReinstallFromSource={() => {
              if (isRejectedPlugin(selected) || !selectedLocalSource) return;
              reinstallFromSource(selected, selectedLocalSource);
            }}
            onAddLayout={(event) => {
              if (isRejectedPlugin(selected)) return;
              if (!canAddView) {
                void addPluginLayout(selected);
                return;
              }
              pickerAnchor.current = event.currentTarget;
              setAppForProject({
                name: selected.name,
                displayName: selected.displayName,
              });
            }}
            onRevokePermission={(entry) =>
              requestRevokePermission(
                selected.name,
                entry,
                describePermission(entry.permission),
              )
            }
            onReviewPermissions={async () => {
              if (isRejectedPlugin(selected)) return;
              const approved = await requestConsent(
                selected.name,
                selected.displayName || selected.name,
                selected.permissions?.missing || [],
              );
              if (approved) {
                queryClient.invalidateQueries({
                  queryKey: ['plugins'],
                });
              }
            }}
          />
        )}
      </SplitPaneLayout>

      {/* archive#3815: only a TRUSTED withdrawal asks. Removing any grant
          is safe — it narrows what a plugin may do — but a trusted one is
          expensive to restore (the separate host review page), and that
          asymmetry is what the prompt is about. It says so, rather than
          asking "are you sure" about something the person already decided. */}
      <ConfirmModal
        isOpen={revokeConfirm !== null}
        role="alertdialog"
        variant="warning"
        title="Remove this trusted permission?"
        message={
          revokeConfirm
            ? `${revokeConfirm.label} stops for new work immediately. Running work finishes and registered providers are removed; the result says if cleanup is still winding down. Granting it again needs the separate host review page.`
            : ''
        }
        confirmLabel="Remove"
        onConfirm={() => {
          if (!revokeConfirm) return;
          void revokePermission(
            revokeConfirm.pluginName,
            revokeConfirm.permission,
          );
        }}
        onCancel={() => setRevokeConfirm(null)}
      />

      {showNewPlugin && (
        <NewPluginModal onClose={() => setShowNewPlugin(false)} />
      )}

      {askToAdd && (
        <LazyBoundary
          load={loadAskToAddPluginModal}
          componentProps={{
            onClose: () => setAskToAdd(false),
            onSent: (text: string) => setMessage({ type: 'success', text }),
          }}
          opens={{ title: 'Ask to add an app', closeLabel: 'Close ask to add' }}
        />
      )}

      {appForProject && (
        <LazyBoundary
          load={loadProjectPicker}
          componentProps={{
            app: appForProject,
            presentation: mobile ? 'sheet' : 'menu',
            anchorRef: pickerAnchor,
            onClose: closePicker,
            onAdded: (projectSlug, viewSlug) => {
              closePicker();
              openProjectView(projectSlug, viewSlug);
            },
          }}
          pending={
            <AppViewPickerSurface
              title="Add to a project"
              closeLabel="Close projects"
              anchorRef={pickerAnchor}
              onClose={closePicker}
            >
              <SkeletonBlock count={1} label="Loading projects" />
            </AppViewPickerSurface>
          }
          unavailable={(action) => (
            <AppViewPickerSurface
              title="Add to a project"
              closeLabel="Close projects"
              anchorRef={pickerAnchor}
              onClose={closePicker}
            >
              <MissingPart title="Couldn't open projects" action={action} />
            </AppViewPickerSurface>
          )}
        />
      )}
      <PluginModalStack
        showInstallModal={showInstallModal}
        showFolderPicker={showFolderPicker}
        previewData={previewData}
        previewSkips={previewSkips}
        installPending={installMutation.isPending}
        previewPending={previewMutation.isPending}
        installSource={installSource}
        installMessage={installMessage}
        message={message}
        removeConfirm={removeConfirm}
        removeReturnFocus={removeReturnFocus.current}
        removalRetainsData={plugins.some(
          (plugin) =>
            plugin.name === removeConfirm &&
            !('status' in plugin) &&
            plugin.retainedOnRemoval === true,
        )}
        removalBringsAgents={plugins.some(
          (plugin) =>
            plugin.name === removeConfirm &&
            !('status' in plugin) &&
            Boolean(plugin.agents?.length),
        )}
        layoutAssignment={layoutAssignment}
        projects={projects.flatMap((project) =>
          project.layoutCount === undefined
            ? []
            : [{ ...project, layoutCount: project.layoutCount }],
        )}
        quickProjectName={quickProjectName}
        selectedProjects={selectedProjects}
        assigningLayout={assigningLayout}
        onChangeSource={setInstallSourceAndReset}
        onBrowse={() => setShowFolderPicker(true)}
        onInstall={() => install()}
        onCloseInstall={closeInstallModal}
        onSelectFolder={setInstallSourceAndReset}
        onCloseFolderPicker={() => setShowFolderPicker(false)}
        onClosePreview={closePreview}
        onToggleSkip={togglePreviewSkip}
        onConfirmInstall={(dataPolicy, agentEngines, placement) =>
          install(Array.from(previewSkips), dataPolicy, {
            agentEngines,
            placement,
          })
        }
        onCancelRemove={() => {
          removeReturnFocus.current = null;
          cancelRemove();
        }}
        onConfirmRemove={(name, appSlugs) => {
          removeReturnFocus.current = null;
          remove(name, appSlugs);
        }}
        onCloseLayoutAssignment={() => setLayoutAssignment(null)}
        onToggleProject={toggleProjectSelection}
        onCreateProject={createProjectForLayout}
        onAddToProjects={addLayoutToProjects}
        proposal={activeProposal}
        updateConfirm={updateConfirm}
        onConfirmUpdate={confirmProposedUpdate}
        onCancelUpdate={cancelProposedUpdate}
        reinstall={reinstall}
      />
    </>
  );
}
