import type { DesktopUpdateState } from '@kontourai/station-contracts/desktop-update';
import {
  type CoreUpdateStatus,
  useCoreUpdateStatusQuery,
} from '@kontourai/station-sdk';
import { useEffect, useId, useRef, useState } from 'react';
import { readClientReleaseVersion } from '../../build-info';
import {
  type ConnectedServerUpdateContext,
  coreUpdateScopeFromContext,
  useConnectedServerUpdateContext,
} from '../../hooks/useConnectedServerUpdateContext';
import { useDeveloperFeatures } from '../../hooks/useDeveloperFeatures';
import { copyToClipboard } from '../../lib/clipboard';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { releaseVersionLabel } from '../../lib/releaseVersionLabel';
import { serverIdentityMatchesView } from '../../lib/serverUpdateStatus';
import {
  type PlatformProfile,
  usePlatformProfile,
} from '../../platform/PlatformProfileContext';
import { ConnectedServerUpdates } from '../../views/settings/ConnectedServerUpdates';
import { settingsDeepLinkUrl } from '../../views/settings/settings-deep-link';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { useDesktopUpdateState } from '../desktop-update/useDesktopUpdateState';
import { StatusSummary } from '../StatusSummary';
import { ChangelogPreference } from './ChangelogPreference';
import { appUpdateTitle, DesktopAppUpdateRow } from './DesktopAppUpdateRow';
import { SavedStationUpdates } from './SavedStationUpdates';
import {
  type ReleaseNotesSource,
  UpdatesReleaseNotes,
} from './UpdatesReleaseNotes';
import { type UpdateTarget, useUpdateNotices } from './updatesEvents';
import '../../views/SettingsView.css';

/** Plain-text facts a support thread needs, kept out of the dialog itself. */
function updatesDiagnostics({
  profile,
  appVersion,
  desktop,
  server,
  status,
}: {
  profile: PlatformProfile;
  appVersion: string | null;
  desktop: DesktopUpdateState | null;
  server: ConnectedServerUpdateContext;
  status: CoreUpdateStatus | undefined;
}): string {
  const lines = [
    'Station update diagnostics',
    `App: ${profile.isDesktop ? 'desktop' : profile.isMobile ? 'mobile' : 'web'} · ${profile.target ?? 'unknown'} · ${profile.channel ?? 'no channel'}`,
    `App version: ${appVersion ? `${appVersion} (${releaseVersionLabel(appVersion)})` : 'unknown'}`,
  ];
  if (desktop) {
    const { phase } = desktop;
    lines.push(
      `App update: ${phase.status}${'version' in phase ? ` ${phase.version}` : ''} · download policy ${desktop.policy}`,
    );
    if (desktop.error)
      lines.push(
        `App update error (${desktop.error.context}): ${desktop.error.message}`,
      );
  }
  lines.push(
    `Server: ${server.connectionName ?? 'unnamed'} · ${server.kind} · ${server.reachability}`,
    `Server address: ${server.apiBase}`,
    `Server instance: ${server.identity?.instanceId ?? 'unknown'}`,
  );
  if (status) {
    lines.push(
      `Server version: ${status.currentVersion ?? 'unknown'}${status.latestVersion ? ` · latest ${status.latestVersion}` : ''}`,
      `Server install: ${status.installKind} · ${status.applyMethod ?? 'no apply method'} · ${status.channel ?? 'no channel'}`,
    );
    if (status.technicalDetail)
      lines.push(`Server detail: ${status.technicalDetail}`);
  }
  return lines.join('\n');
}

function CopyDiagnostics({ text }: { text: () => string }) {
  const [result, setResult] = useState<boolean | null>(null);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        onClick={async () => setResult(await copyToClipboard(text()))}
      >
        Copy diagnostics
      </Button>
      <span role="status" className="updates-panel__copy-status">
        {result === null
          ? ''
          : result
            ? 'Copied'
            : 'Couldn’t copy to the clipboard'}
      </span>
    </>
  );
}

export function UpdatesPanel({
  open,
  onClose,
  onNavigate,
  returnFocusTarget,
  target,
  requestSequence,
}: {
  open: boolean;
  onClose: () => void;
  onNavigate: (path: string) => void;
  returnFocusTarget: HTMLElement | null;
  target?: UpdateTarget;
  requestSequence: number;
}) {
  const profile = usePlatformProfile();
  const { stationUpdates } = useDeveloperFeatures();
  const nativeApp = profile.isDesktop || profile.isMobile;
  const notices = useUpdateNotices();
  const server = useConnectedServerUpdateContext();
  const builtInServer =
    server.kind === 'embedded-sidecar' && !server.managedHost;
  // An observer of the query the server card (or the developer source
  // disclosure) asks for: it never fetches, so a built-in server's source
  // check still runs only when a developer opens that disclosure.
  const { data: serverStatus } = useCoreUpdateStatusQuery(
    server.apiBase,
    { enabled: false },
    {
      scopeKey: coreUpdateScopeFromContext(server),
      assertCurrent: server.isCurrent,
    },
  );
  const desktopRead = useDesktopUpdateState(profile.isDesktop);
  const desktop = desktopRead.state;
  const appUpdate = notices.find(
    (notice) =>
      notice.target === 'desktop' &&
      notice.updateAvailable &&
      notice.releaseVersion,
  );
  // The app release a notice names, offered or merely announced.
  const appRelease = notices.find(
    (notice) => notice.target === 'desktop' && notice.releaseVersion,
  )?.releaseVersion;
  const desktopRef = useRef<HTMLElement>(null);
  const serverRef = useRef<HTMLElement>(null);
  const id = useId();
  // A built-in server has no section of its own: it is part of the app's.
  const focusServer = () => (serverRef.current ?? desktopRef.current)?.focus();
  // biome-ignore lint/correctness/useExhaustiveDependencies: A repeated open request should focus its section again.
  useEffect(() => {
    if (!open || !target) return;
    if (target === 'desktop') desktopRef.current?.focus();
    else focusServer();
  }, [open, target, requestSequence]);
  const noticesFor = (section: UpdateTarget) =>
    notices
      // A summary-only notice drives the Updates control status; the
      // section already states the same fact itself.
      .filter(
        (notice) =>
          notice.target === section && (!notice.summaryOnly || notice.onHide),
      )
      .map((notice) => (
        <div key={notice.id} className="updates-panel__notice">
          {!notice.summaryOnly && <p role="status">{notice.message}</p>}
          {notice.detail && <p>{notice.detail}</p>}
          {notice.href && (
            <a href={notice.href} target="_blank" rel="noopener noreferrer">
              {notice.actionLabel ?? 'View release'}
            </a>
          )}
          {!notice.href && notice.onAction && (
            <Button onClick={notice.onAction}>
              {notice.actionLabel ?? 'Retry'}
            </Button>
          )}
          {notice.onHide && (
            <Button variant="ghost" onClick={notice.onHide}>
              Hide until it changes
            </Button>
          )}
        </div>
      ));
  const appVersion = profile.isDesktop
    ? (desktop?.currentVersion ?? null)
    : (readClientReleaseVersion() ?? null);
  const desktopPhase = desktop?.phase;
  const serverMatches =
    !!serverStatus && serverIdentityMatchesView(serverStatus, server.identity);
  const releaseSources: ReleaseNotesSource[] = [];
  if (nativeApp || appRelease)
    releaseSources.push({
      key: 'app',
      label: 'App',
      nativeApp: true,
      installed: appVersion,
      available:
        desktopPhase && 'version' in desktopPhase
          ? desktopPhase.version
          : (appRelease ?? null),
      availableNotes:
        desktopPhase?.status === 'available' ? desktopPhase.notes : null,
    });
  if (server.kind !== 'embedded-sidecar')
    releaseSources.push({
      key: 'server',
      label: 'Server',
      nativeApp: false,
      installed: serverMatches ? serverStatus.currentVersion : null,
      available:
        serverMatches &&
        serverStatus.updateAvailable &&
        serverStatus.releaseCheck === 'verified'
          ? serverStatus.latestVersion
          : null,
    });
  const showApp =
    profile.isDesktop ||
    profile.isMobile ||
    notices.some((notice) => notice.target === 'desktop');
  const serverUpdates = (
    <ConnectedServerUpdates
      variant="updates"
      updateAllApp={
        open && stationUpdates && profile.isDesktop && !desktopRead.error
          ? desktop
          : null
      }
      active={open}
      headingId={`${id}-server`}
      notices={noticesFor('server')}
    />
  );
  return (
    <Dialog
      open={open}
      title="Updates"
      closeLabel="Close Updates"
      onClose={onClose}
      returnFocusTarget={returnFocusTarget}
      size="md"
      footer={
        stationUpdates ? (
          <Button
            onClick={() => {
              onClose();
              openConnectionsModal({ mode: 'list' });
            }}
          >
            Manage Stations
          </Button>
        ) : undefined
      }
    >
      <div className="updates-panel content-stack content-stack--sections">
        {showApp && (
          <section
            ref={desktopRef}
            tabIndex={-1}
            aria-labelledby={`${id}-desktop`}
          >
            {profile.isDesktop ? (
              <DesktopAppUpdateRow
                managed={
                  stationUpdates &&
                  server.kind === 'embedded-sidecar' &&
                  server.managedHost
                }
                active={open}
                headingId={`${id}-desktop`}
                read={desktopRead}
              >
                {noticesFor('desktop')}
                {builtInServer && serverUpdates}
              </DesktopAppUpdateRow>
            ) : (
              <div className="content-stack">
                <StatusSummary
                  compact
                  headingId={`${id}-desktop`}
                  title={
                    nativeApp ? appUpdateTitle(profile.channel) : 'Station app'
                  }
                  current={appVersion ?? 'Version unavailable'}
                  target={appUpdate?.releaseVersion}
                  badge={
                    appUpdate
                      ? { label: 'Update available', tone: 'caution' }
                      : null
                  }
                />
                {noticesFor('desktop')}
              </div>
            )}
          </section>
        )}
        {!(builtInServer && showApp) && (
          <section
            ref={serverRef}
            tabIndex={-1}
            aria-labelledby={`${id}-server`}
          >
            {serverUpdates}
          </section>
        )}
        {stationUpdates && open && (
          <SavedStationUpdates onSwitched={focusServer} />
        )}
        <UpdatesReleaseNotes active={open} sources={releaseSources} />
        <ChangelogPreference />
        <div className="updates-panel__links">
          <CopyDiagnostics
            text={() =>
              updatesDiagnostics({
                profile,
                appVersion,
                desktop,
                server,
                status: serverMatches ? serverStatus : undefined,
              })
            }
          />
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              onNavigate(
                settingsDeepLinkUrl({
                  view: 'system',
                  highlight:
                    target === 'desktop'
                      ? 'desktop-app-updates'
                      : 'core-app-updates',
                }),
              )
            }
          >
            Update settings
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
