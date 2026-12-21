import type { DesktopUpdateState } from '@kontourai/station-contracts/desktop-update';
import {
  type CoreUpdateStatus,
  useCoreUpdateStatusQuery,
} from '@kontourai/station-sdk';
import type { ReactNode } from 'react';
import { LocalStationLifetime } from '../../components/host-lifecycle/LocalStationLifetime';
import { StatusSummary } from '../../components/StatusSummary';
import { ManagedHostUpdate } from '../../components/updates/ManagedHostUpdate';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import type { ConnectedServerUpdateContext } from '../../hooks/useConnectedServerUpdateContext';
import {
  coreUpdateScopeFromContext,
  useConnectedServerUpdateContext,
} from '../../hooks/useConnectedServerUpdateContext';
import { isArchiveInstall } from '../../lib/serverUpdateStatus';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { CoreUpdateCheck } from './CoreUpdateCheck';
import { SourceInstallerDisclosure } from './SourceInstallerDisclosure';

function serverHost(apiBase: string): string {
  try {
    return new URL(apiBase).host;
  } catch {
    return apiBase;
  }
}

const KNOWN_INSTALL_KINDS: ReadonlySet<CoreUpdateStatus['installKind']> =
  new Set(['source-checkout', 'desktop-bundle', 'archive', 'archive-service']);

/**
 * The server's own answer, once it has given one, outranks what the
 * connection alone can say: a status naming its install kind resolves the
 * "method unknown" guess, and one that can apply an update from here makes
 * "manage updates on that host" untrue.
 */
function statusResolvesMethod(status: CoreUpdateStatus | undefined): boolean {
  return KNOWN_INSTALL_KINDS.has(status?.installKind);
}

function statusAppliesFromHere(status: CoreUpdateStatus | undefined): boolean {
  return (
    !!status &&
    !status.selfUpdateUnavailableReason &&
    (status.applyMethod === 'service-update' ||
      status.applyMethod === 'git-pull')
  );
}

/** What needs attention about the connection itself: one line each. */
function ServerIdentityAlerts({
  context,
  status,
}: {
  context: ConnectedServerUpdateContext;
  status: CoreUpdateStatus | undefined;
}) {
  if (context.reachability === 'checking') {
    return <p className="settings__field-hint">Checking the connection</p>;
  }

  if (context.reachability !== 'connected') {
    return (
      <p className="settings__update-msg settings__update-msg--warning">
        Connected server unavailable. Reconnect to check its update status.
      </p>
    );
  }

  return (
    <>
      {context.kind === 'unresolved' &&
        context.identitySettled &&
        !statusResolvesMethod(status) && (
          <p className="settings__update-msg settings__update-msg--warning">
            Server update method unknown.
          </p>
        )}
      {context.kind === 'remote-server' && !statusAppliesFromHere(status) && (
        <p className="settings__update-msg">Manage updates on that host.</p>
      )}
    </>
  );
}

/** Where the server is and how it is installed: folded into Details. */
function ServerIdentityDetails({
  context,
}: {
  context: ConnectedServerUpdateContext;
}) {
  const profile = usePlatformProfile();
  if (context.reachability !== 'connected') return null;
  return (
    <>
      <p className="settings__field-hint">Address: {context.apiBase}</p>
      <p className="settings__field-hint">
        Instance: {context.identity?.instanceId ?? 'Identity unavailable'}
      </p>
      {context.kind === 'installed-local-service' && (
        <p className="settings__field-hint">
          {profile.target === 'macos'
            ? 'Installed service on this Mac.'
            : 'Installed local service.'}{' '}
          It is updated separately from the desktop app.
        </p>
      )}
      {context.kind === 'remote-server' && (
        <p className="settings__field-hint">
          Updates apply to the server at this address and affect its connected
          clients.
        </p>
      )}
    </>
  );
}

/**
 * The connected-server controls in System settings and Updates. Their shape
 * follows the correlated server identity: an established embedded sidecar
 * presents the desktop app as its update path, everything else keeps the
 * server-side source check gated on a settled identity and reachability.
 *
 * `variant="updates"` is the Updates dialog's shape: a built-in server is one
 * muted line under the app, an independent server is a compact card, and
 * identity facts go to the dialog's diagnostics instead of a Details fold.
 * Source installation details are a developer disclosure in both shapes.
 */
export function ConnectedServerUpdates({
  active = true,
  headingId,
  updateAllApp,
  notices,
  downloadPolicy,
  variant = 'settings',
}: {
  active?: boolean;
  /** Renders the server's name as the heading this id labels (Updates). */
  headingId?: string;
  updateAllApp?: DesktopUpdateState | null;
  /** Update notices for this server, shown under its header. */
  notices?: ReactNode;
  downloadPolicy?: ReactNode;
  variant?: 'settings' | 'updates';
}) {
  const context = useConnectedServerUpdateContext();
  const { developerToolsEnabled } = useDeviceSettings();
  // The same query (same key) CoreUpdateCheck and the source disclosure
  // mount: this observer never fetches on its own, it only reads the answer
  // they asked for.
  const { data: status } = useCoreUpdateStatusQuery(
    context.apiBase,
    { enabled: false },
    {
      scopeKey: coreUpdateScopeFromContext(context),
      assertCurrent: context.isCurrent,
    },
  );
  const name = context.connectionName ?? serverHost(context.apiBase);
  const updates = variant === 'updates';
  const title = updates ? name : `Server · ${name}`;
  const sourceDisclosure = developerToolsEnabled && (
    <SourceInstallerDisclosure context={context} />
  );

  // CoreUpdateCheck owns hooks internally, so this is a conditional RETURN,
  // not a conditional prop: for a built-in sidecar the source check must not
  // mount — and therefore not request /api/system/core-update — at all. The
  // developer source disclosure below is the only path back to those facts,
  // and it fetches only while a person has it open.
  if (context.kind === 'embedded-sidecar') {
    if (context.managedHost && context.identity && context.isCurrent()) {
      return (
        <div className="server-update content-stack">
          {active && (
            <ManagedHostUpdate
              key={coreUpdateScopeFromContext(context)}
              apiBase={context.apiBase}
              updateAllApp={updateAllApp}
              headingId={headingId}
              isCurrent={context.isCurrent}
            />
          )}
          {/* Settings shows this beside the desktop app's own controls. */}
          {active && updates && <LocalStationLifetime variant="updates" />}
          {notices}
          {sourceDisclosure}
        </div>
      );
    }
    if (updates)
      return (
        <div className="server-update content-stack">
          {notices}
          <p className="updates-panel__built-in" role="status">
            Built-in server updates with the app.
          </p>
          {sourceDisclosure}
        </div>
      );
    return (
      <div className="server-update content-stack">
        <StatusSummary title={title} headingId={headingId} />
        {notices}
        <p className="settings__update-msg" role="status">
          Built-in server — updated with this desktop app.
        </p>
        {sourceDisclosure}
      </div>
    );
  }

  return (
    // Fail-closed enablement: identity SUCCESS (not merely settled), no
    // pending native observation on a supervising desktop, no unresolved
    // claim on the observed native owner, and a connected server. An
    // identity error, a not-yet-delivered native snapshot, or a claimed
    // owner the correlation could not establish each keep the automatic
    // source check off.
    <CoreUpdateCheck
      compact={updates}
      downloadPolicy={downloadPolicy}
      active={active}
      apiBase={context.apiBase}
      context={context}
      enabled={
        context.identityReady &&
        !context.nativeObservationPending &&
        !context.claimedOwnerUnresolved &&
        context.reachability === 'connected'
      }
      title={title}
      headingId={headingId}
      alerts={
        <>
          {updates && context.kind === 'installed-local-service' && (
            <p className="settings__field-hint">
              Runs on this computer · Updates separately from this app
            </p>
          )}
          {notices}
          <ServerIdentityAlerts context={context} status={status} />
        </>
      }
      details={
        <>
          {!updates && <ServerIdentityDetails context={context} />}
          {/* A prebuilt release has no source installation to disclose. */}
          {!(status && isArchiveInstall(status)) && sourceDisclosure}
        </>
      }
    />
  );
}
