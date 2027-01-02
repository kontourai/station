import type { LayoutMetadata } from '@kontourai/station-contracts/layout';
import {
  type PluginLocalSourceStatus,
  permissionTier,
} from '@kontourai/station-contracts/plugin';
import type {
  PluginProviderDetail,
  PluginSettingField,
} from '@kontourai/station-sdk';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import type { MouseEvent } from 'react';
import { useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { DetailHeader } from '../../components/DetailHeader';
import { LayoutIcon } from '../../components/icons/LayoutIcon';
import { inItsPlace, latePart } from '../../components/LazyBoundary';
import { ErrorState, Skeleton } from '../../components/state';
import { Toggle } from '../../components/Toggle';
import { AppDetailFacts, installedAppFacts } from './AppDetailFacts';
import {
  ConfirmInterruptedChange,
  UNCONFIRMED_CHANGE,
} from './ConfirmInterruptedChange';
import { InstalledAppActions } from './InstalledAppActions';
import {
  InstalledAppViews,
  type Placement,
  type ProjectViews,
} from './InstalledAppViews';
import { LayoutAppAction, PaneAppAction } from './PaneAppAction';
import { PluginFilesPutAsideNotice } from './PluginFilesPutAsideNotice';
import {
  type PluginPermissionEntry,
  PluginPermissionsSection,
} from './PluginPermissionsSection';
import { PluginRecoveryPanel } from './PluginRecoveryPanel';
import { PluginRegistryTrustSection } from './PluginRegistryTrustSection';
import { PluginSettingFieldRow } from './PluginSettingFieldRow';
import {
  isRejectedPlugin,
  type Plugin,
  type PluginMessage,
  type PluginUpdateSummary,
} from './types';
import { pluginContributions } from './view-utils';
import { WorkspaceHomeRoleSection } from './WorkspaceHomeRoleSection';

/**
 * The plugin's HELD permissions, paired with their tier.
 *
 * The tier comes from the SAME contracts-level map the server enforces with
 * (`permissionTier`), not from the payload. An earlier version recovered it
 * from the `missing` entries and defaulted the rest to `trusted` — but a
 * GRANTED permission is by definition not missing, so every held row would
 * have rendered "Trusted" regardless of its real tier. That is a label the
 * data does not support, on the surface whose whole job is telling someone
 * accurately what a plugin can do.
 */
function grantedPermissionEntries(selected: {
  permissions?: { granted: string[] };
}): PluginPermissionEntry[] {
  return (selected.permissions?.granted ?? []).map((permission) => ({
    permission,
    tier: permissionTier(permission),
  }));
}

const PluginUpdates = latePart(
  () => import('./PluginUpdates'),
  inItsPlace('updates', <Skeleton variant="line" />),
);
function UpdatePreview({
  name,
  onManaged,
}: {
  name: string;
  onManaged: (name: string | null) => void;
}) {
  const enabled = useFeaturePreviewsQuery().data?.some(
    (p) => p.id === 'plugin-updates' && p.enabled,
  );
  return enabled ? <PluginUpdates name={name} onManaged={onManaged} /> : null;
}
export function PluginDetailPanel({
  selected,
  apps,
  projectViews = [],
  placement,
  retrySettings,
  updates,
  message,
  settingsData,
  changelogData,
  expandedProviders,
  providerDetails,
  loadingProviderDetails,
  changelogExpanded,
  updatePending,
  updateTarget,
  onUpdate,
  onCheckUpdates,
  onRemove,
  onRecoveryOutcome,
  onToggleProviders,
  onToggleProvider,
  onSaveSetting,
  onToggleChangelog,
  onReviewPermissions,
  onRevokePermission,
  revokingPermissions,
  onReloadRejected,
  onInstallAgain,
  reloadRejectedPending,
  layoutTargetProjectName,
  onAddLayout,
  addLayoutPending,
  localSource,
  localSourceProjectName,
  onReinstallFromSource,
  reinstallPending = false,
  canManage = true,
}: {
  /**
   * Whether this viewer may update, recover, remove, configure, grant
   * permissions to, or turn off this plugin: the operator in person or their
   * own device (`usePluginManagementAuthority`). Anyone else sees what the
   * app is and adds it to their own sidebar, with none of those controls; the
   * server refuses them either way. `null` is not known yet: no
   * management controls and no member note until the answer arrives.
   */
  canManage?: boolean | null;
  /**
   * #2323 S4: whether the Project folder this plugin was installed from
   * still holds the installed code. Absent when the plugin has no Project
   * folder as its source, or the viewer is not the operator.
   */
  localSource?: PluginLocalSourceStatus;
  localSourceProjectName?: string;
  onReinstallFromSource?: () => void;
  reinstallPending?: boolean;
  selected: Plugin;
  apps?: LayoutMetadata[];
  projectViews?: ProjectViews;
  placement?: Placement;
  retrySettings?: () => void;
  updates: PluginUpdateSummary[];
  message: PluginMessage | null;
  settingsData:
    | {
        schema: PluginSettingField[];
        values: Record<string, unknown>;
      }
    | undefined;
  changelogData:
    | {
        entries: Array<{
          hash: string;
          short: string;
          subject: string;
          author: string;
          date: string;
        }>;
      }
    | undefined;
  expandedProviders: Set<string>;
  providerDetails: PluginProviderDetail[] | undefined;
  loadingProviderDetails: boolean;
  changelogExpanded: boolean;
  updatePending: boolean;
  updateTarget: string | undefined;
  onUpdate: (name: string) => void;
  onCheckUpdates: () => void;
  onRemove: (name: string, trigger?: HTMLElement) => void;
  /** Where a recovery reports its outcome once its panel has unmounted. */
  onRecoveryOutcome?: (message: PluginMessage) => void;
  onToggleProviders: (pluginName: string) => void;
  onToggleProvider: (
    pluginName: string,
    providerType: string,
    currentlyEnabled: boolean,
  ) => void;
  onSaveSetting: (name: string, key: string, value: unknown) => void;
  onToggleChangelog: () => void;
  onReviewPermissions: () => Promise<void>;
  onRevokePermission: (entry: PluginPermissionEntry) => void;
  revokingPermissions: ReadonlySet<string>;
  onReloadRejected: () => void;
  /** Opens the installer, for a plugin this Station cannot use. */
  onInstallAgain?: () => void;
  reloadRejectedPending: boolean;
  /**
   * The one project an "Add to project" would target without asking, by name,
   * or null when the picker has to ask (no projects, or several).
   */
  layoutTargetProjectName: string | null;
  onAddLayout: (event: MouseEvent<HTMLButtonElement>) => void;
  addLayoutPending: boolean;
}) {
  const [managed, setManaged] = useState<string | null>(null);
  if (isRejectedPlugin(selected)) {
    if (canManage !== true)
      return (
        <div className="detail-panel">
          <DetailHeader
            title={selected.displayName}
            subtitle={
              canManage === false
                ? "This app isn't working on this Station. Its operator can repair it."
                : undefined
            }
          />
        </div>
      );
    const unconfirmed = selected.changeUnconfirmed;
    // Reading again brings nothing back once its files are gone.
    const filesGone =
      selected.rejection.code === 'manifest-missing' &&
      selected.rejection.recovery.kind === 'reinstall-plugin';
    return (
      <div className="detail-panel">
        {message && (
          <div className={`plugins__message plugins__message--${message.type}`}>
            {message.text}
          </div>
        )}
        <DetailHeader
          title={selected.displayName}
          subtitle="Installed, but this Station can’t use it."
          badge={{ label: 'Not working', variant: 'warning' as const }}
        >
          {unconfirmed ? (
            <ConfirmInterruptedChange
              name={selected.name}
              change={unconfirmed}
              dataFolder={selected.dataFolder}
            />
          ) : (
            <ActionRow
              overflowLabel="More plugin actions"
              primary={
                onInstallAgain &&
                !selected.installBlocked && (
                  <Button variant="primary" onClick={onInstallAgain}>
                    Install again
                  </Button>
                )
              }
              secondary={
                <Button
                  onClick={(event) =>
                    onRemove(selected.name, event.currentTarget)
                  }
                >
                  Remove
                </Button>
              }
              overflow={
                filesGone
                  ? []
                  : [
                      {
                        key: 'reload',
                        label: reloadRejectedPending
                          ? 'Reloading…'
                          : 'Reload plugins',
                        disabled: reloadRejectedPending,
                        onSelect: onReloadRejected,
                      },
                    ]
              }
            />
          )}
        </DetailHeader>
        <div className="detail-panel__body">
          <PluginFilesPutAsideNotice plugin={selected} />
          <div
            className="plugins__message plugins__message--error"
            role="alert"
          >
            {selected.rejection.reason}
          </div>
          <div className="detail-panel__section">
            <strong>What you can do</strong>
            <p>
              {unconfirmed
                ? `${UNCONFIRMED_CHANGE} Say that none is, then install it again or remove it.`
                : selected.rejection.recovery.instruction}
            </p>
          </div>
        </div>
      </div>
    );
  }
  if (
    !canManage &&
    selected.installationReadiness &&
    selected.installationReadiness.state !== 'ready'
  )
    return (
      <div className="detail-panel">
        <DetailHeader
          title={selected.displayName || selected.name}
          subtitle="This app isn't ready on this Station. Its operator can repair it."
        />
      </div>
    );
  if (
    selected.installationReadiness &&
    selected.installationReadiness.state !== 'ready'
  )
    return (
      <PluginRecoveryPanel
        key={selected.name}
        plugin={selected}
        message={message}
        onRemove={onRemove}
        onOutcome={onRecoveryOutcome}
      />
    );
  const update = updates.find((entry) => entry.name === selected.name);
  const providersExpanded = expandedProviders.has(selected.name);
  const contributions = pluginContributions(selected);
  const appFacts = installedAppFacts(selected);
  const needsReview =
    !!selected.permissions?.missing.length ||
    selected.permissions?.contentBinding === 'changed';
  const permissions = (
    <PluginPermissionsSection
      granted={grantedPermissionEntries(selected)}
      missing={selected.permissions?.missing ?? []}
      revoking={revokingPermissions}
      contentBinding={selected.permissions?.contentBinding}
      withheld={selected.permissions?.withheld}
      onRevoke={canManage === true ? onRevokePermission : undefined}
      onReviewPermissions={canManage === true ? onReviewPermissions : undefined}
    />
  );
  // The list only identifies the owning plugin. Never assume which screen a
  // row belongs to when a plugin offers several targets.
  const personalUnknown =
    placement && (!placement.current || !placement.personal.isSuccess);
  const projectUnknown =
    placement &&
    (!placement.current ||
      !placement.list?.isSuccess ||
      placement.list.isPlaceholderData ||
      !placement.projectSettings.isSuccess ||
      (placement.layouts && !placement.layouts.isSuccess));
  const placed =
    !!apps?.length &&
    contributions.filter((entry) => entry.appPaneId || entry.layoutSlug)
      .length === 1;

  return (
    <div className="detail-panel">
      {message && (
        <div className={`plugins__message plugins__message--${message.type}`}>
          <span>{message.text}</span>
          {message.action && (
            <Button onClick={message.action.invoke}>
              {message.action.label}
            </Button>
          )}
        </div>
      )}

      <DetailHeader
        icon={
          <LayoutIcon
            size={32}
            layout={
              apps?.[0] ?? { name: selected.displayName || selected.name }
            }
          />
        }
        title={selected.displayName || selected.name}
        subtitle={selected.description}
        badge={{
          label: `v${selected.version}`,
          variant: 'muted' as const,
        }}
      >
        {canManage === true && (
          <ActionRow
            overflowLabel="More plugin actions"
            primary={
              managed === selected.name ? undefined : update ||
                (selected.retainedOnRemoval && selected.git?.remote) ? (
                <Button
                  variant="primary"
                  onClick={() => onUpdate(selected.name)}
                  disabled={updatePending && updateTarget === selected.name}
                >
                  {updatePending && updateTarget === selected.name
                    ? 'Updating…'
                    : !update
                      ? 'Update from source'
                      : update.source === 'git'
                        ? `Update (${update.latestVersion})`
                        : `Update to v${update.latestVersion}`}
                </Button>
              ) : (
                <Button onClick={onCheckUpdates}>Check for updates</Button>
              )
            }
            secondary={
              localSource?.status === 'changed' && onReinstallFromSource ? (
                <Button
                  onClick={onReinstallFromSource}
                  disabled={reinstallPending}
                >
                  {reinstallPending
                    ? 'Checking source…'
                    : 'Reinstall from source'}
                </Button>
              ) : undefined
            }
            overflow={[
              {
                key: 'remove',
                label: 'Remove',
                tone: 'danger' as const,
                onSelect: (trigger) => onRemove(selected.name, trigger),
              },
            ]}
          />
        )}
      </DetailHeader>
      {localSource && (
        <LocalSourceNote
          status={localSource}
          projectName={localSourceProjectName ?? localSource.projectSlug}
        />
      )}
      <div className="detail-panel__body">
        <PluginFilesPutAsideNotice plugin={selected} />
        {canManage === false &&
          selected.installAttribution?.scope.kind === 'station' && (
            <p
              className="plugins__retention"
              data-testid="plugin-install-scope"
            >
              Added to this Station by its operator. Only they can update, turn
              off or remove it.
            </p>
          )}
        {needsReview && permissions}
        {apps && (
          <InstalledAppActions
            key={selected.name}
            plugin={selected}
            apps={apps}
            isCurrent={placement?.isCurrent}
          />
        )}
        <InstalledAppViews placement={placement} projectViews={projectViews} />
        {retrySettings && (
          <ErrorState
            variant="compact"
            title="Couldn't load app settings"
            action={<Button onClick={retrySettings}>Retry</Button>}
          />
        )}
        <div className="detail-panel__caps">
          {/* Layouts, agents and connection types are listed by name under
              "What it adds", so they get no manifest-syntax chip here. */}
          {selected.hasBundle && (
            <span className="plugins__cap plugins__cap--bundle">Interface</span>
          )}
          {selected.git && (
            <span className="plugins__cap plugins__cap--ref">
              {selected.git.branch}@{selected.git.hash?.slice(0, 7)}
            </span>
          )}
        </div>

        {canManage === true && selected.retainedOnRemoval && (
          <UpdatePreview name={selected.name} onManaged={setManaged} />
        )}

        {/* #1536 G2: manifest chips did not say that a layout arrived, what
            it is called, or how to reach it — installing a starter and then finding nothing to open
            was the whole complaint. A layout gets "Add to project", and a pane
            that needs no project gets "Add to my apps" (#6000); nothing else
            has to be placed. */}
        {contributions.length > 0 && (
          <div className="detail-panel__section">
            <div className="plugins__contributions-header">What it adds</div>
            <ul className="plugins__contributions">
              {contributions.map((contribution) => (
                <li key={contribution.id} className="plugins__contribution">
                  <span className="plugins__contribution-kind">
                    {contribution.kindLabel}
                  </span>
                  <span className="plugins__contribution-name">
                    {contribution.name}
                  </span>
                  {contribution.kind === 'layout' && (
                    <Button
                      variant="secondary"
                      size="sm"
                      className="plugins__contribution-action"
                      disabled={addLayoutPending || !!projectUnknown}
                      onClick={onAddLayout}
                    >
                      {addLayoutPending
                        ? 'Adding…'
                        : projectViews.length && layoutTargetProjectName
                          ? 'Add another view'
                          : layoutTargetProjectName
                            ? `Add to ${layoutTargetProjectName}`
                            : 'Add to project…'}
                    </Button>
                  )}
                  {contribution.kind === 'layout' &&
                    !personalUnknown &&
                    !placed &&
                    contribution.layoutSlug &&
                    appFacts?.opensAs.includes('screen') && (
                      <LayoutAppAction
                        pluginName={selected.name}
                        layoutSlug={contribution.layoutSlug}
                        layoutName={contribution.name}
                      />
                    )}
                  {!personalUnknown && !placed && contribution.appPaneId && (
                    <PaneAppAction
                      pluginName={selected.name}
                      workspacePaneId={contribution.appPaneId}
                      paneName={contribution.name}
                    />
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {appFacts && (
          <AppDetailFacts
            facts={appFacts}
            capabilities={selected.capabilities ?? []}
          />
        )}

        {selected.providers && selected.providers.length > 0 && (
          <div className="detail-panel__section">
            <button
              type="button"
              className="plugins__providers-toggle"
              onClick={() => onToggleProviders(selected.name)}
            >
              <span
                className={`plugins__providers-arrow${providersExpanded ? ' plugins__providers-arrow--expanded' : ''}`}
              >
                ▶
              </span>{' '}
              Connection types ({selected.providers.length})
            </button>
            {providersExpanded &&
              (loadingProviderDetails && !providerDetails ? (
                <Skeleton variant="line" />
              ) : (
                providerDetails && (
                  <div className="plugins__providers-list">
                    {providerDetails.map((provider: PluginProviderDetail) => (
                      <div
                        key={provider.type}
                        className="plugins__provider-row"
                      >
                        <span className="plugins__cap plugins__cap--provider">
                          {provider.type}
                        </span>
                        {provider.layout && (
                          <span className="plugins__provider-scope">
                            {provider.layout}
                          </span>
                        )}
                        <div className="plugins__provider-toggle">
                          <Toggle
                            checked={provider.enabled}
                            disabled={canManage !== true}
                            onChange={() =>
                              onToggleProvider(
                                selected.name,
                                provider.type,
                                provider.enabled,
                              )
                            }
                            size="sm"
                            label={
                              provider.enabled
                                ? 'Disable provider'
                                : 'Enable provider'
                            }
                          />
                          {provider.enabled ? 'Enabled' : 'Disabled'}
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ))}
          </div>
        )}

        <WorkspaceHomeRoleSection pluginName={selected.name} />

        {canManage === true &&
        selected.hasSettings &&
        settingsData?.schema?.length ? (
          <div className="detail-panel__section">
            <div className="plugins__settings-header">Settings</div>
            <div className="plugins__settings-form">
              {settingsData.schema.map((field: PluginSettingField) => (
                <PluginSettingFieldRow
                  key={field.key}
                  field={field}
                  value={settingsData.values[field.key]}
                  onChange={(value) =>
                    onSaveSetting(selected.name, field.key, value)
                  }
                />
              ))}
            </div>
          </div>
        ) : null}

        {selected.git && changelogData?.entries?.length ? (
          <div className="detail-panel__section">
            <button
              type="button"
              className="plugins__providers-toggle"
              onClick={onToggleChangelog}
            >
              <span
                className={`plugins__providers-arrow${changelogExpanded ? ' plugins__providers-arrow--expanded' : ''}`}
              >
                ▶
              </span>{' '}
              Changelog ({changelogData.entries.length})
            </button>
            {changelogExpanded && (
              <div className="plugins__changelog-list">
                {changelogData.entries.map((entry) => (
                  <div key={entry.hash} className="plugins__changelog-entry">
                    <code className="plugins__changelog-hash">
                      {entry.short}
                    </code>
                    <span className="plugins__changelog-subject">
                      {entry.subject}
                    </span>
                    <span className="plugins__changelog-meta">
                      {entry.author} ·{' '}
                      {new Date(entry.date).toLocaleDateString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {selected.retainedOnRemoval && (
          <p className="plugins__retention">
            Updates preserve stored data. Removing this plugin retains its data
            and prior code versions.
          </p>
        )}

        <PluginRegistryTrustSection
          trust={selected.registryTrust}
          context="installed"
        />

        {!needsReview && permissions}
      </div>
    </div>
  );
}

/**
 * #2323 S4: what Station knows about the Project folder this plugin was
 * installed from. Nothing is said for `unchanged`: there is nothing to act on.
 */
function LocalSourceNote({
  status,
  projectName,
}: {
  status: PluginLocalSourceStatus;
  projectName: string;
}) {
  if (status.status === 'unchanged') return null;
  if (status.status === 'changed')
    return (
      <p data-testid="plugin-local-source-note">
        The {projectName} folder has changed since this plugin was installed.
        Reinstalling shows what changed before anything is replaced, and keeps
        the plugin&rsquo;s data.
      </p>
    );
  return (
    <p data-testid="plugin-local-source-note">
      This plugin was installed from the {projectName} folder, but Station
      cannot tell whether it changed: {unknownSourceReason(status.reason)}
    </p>
  );
}

function unknownSourceReason(
  reason: PluginLocalSourceStatus['reason'],
): string {
  switch (reason) {
    case 'too-large':
      return 'the folder is too large to compare.';
    case 'unreadable':
      return 'the folder could not be read.';
    case 'too-many-sources':
      return 'more Project folders are installed plugins’ sources than Station compares in one check, so this one was not compared.';
    case 'not-recorded':
      return 'the installation has no record of its source to compare with.';
    case 'source-path-not-absolute':
      return 'the Project stores its folder as a ~ path. Set an absolute folder path on the Project to reinstall from it.';
    default:
      return 'no reason was reported.';
  }
}
