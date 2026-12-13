import { useEffect, useId, useRef } from 'react';
import { readClientReleaseVersion } from '../../build-info';
import { useDeveloperFeatures } from '../../hooks/useDeveloperFeatures';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { ConnectedServerUpdates } from '../../views/settings/ConnectedServerUpdates';
import { DesktopUpdateCheck } from '../../views/settings/DesktopUpdateCheck';
import { settingsDeepLinkUrl } from '../../views/settings/settings-deep-link';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { StatusSummary } from '../StatusSummary';
import { ChangelogPreference } from './ChangelogPreference';
import { ReleaseHistory, ReleaseNotes } from './ReleaseNotes';
import { SavedStationUpdates } from './SavedStationUpdates';
import { type UpdateTarget, useUpdateNotices } from './updatesEvents';
import '../../views/SettingsView.css';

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
  const appUpdate = notices.find(
    (notice) =>
      notice.target === 'desktop' &&
      notice.updateAvailable &&
      notice.releaseVersion,
  );
  const desktopRef = useRef<HTMLElement>(null);
  const serverRef = useRef<HTMLElement>(null);
  const id = useId();
  // biome-ignore lint/correctness/useExhaustiveDependencies: A repeated open request should focus its section again.
  useEffect(() => {
    if (open && target)
      (target === 'desktop' ? desktopRef : serverRef).current?.focus();
  }, [open, target, requestSequence]);
  const noticesFor = (section: UpdateTarget) =>
    notices
      // A summary-only notice drives the Updates control status; the
      // section already states the same fact itself.
      .filter((notice) => notice.target === section && !notice.summaryOnly)
      .map((notice) => (
        <div key={notice.id} className="updates-panel__notice">
          <p role="status">{notice.message}</p>
          {notice.detail && <p>{notice.detail}</p>}
          {!profile.isDesktop &&
            notice.target === 'desktop' &&
            notice.releaseVersion && (
              <ReleaseNotes
                version={notice.releaseVersion}
                nativeApp
                active={open}
              />
            )}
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
        </div>
      ));
  return (
    <Dialog
      open={open}
      title="Updates"
      closeLabel="Close Updates"
      onClose={onClose}
      returnFocusTarget={returnFocusTarget}
      size={stationUpdates ? 'lg' : 'md'}
      footer={
        <>
          {stationUpdates && (
            <Button
              onClick={() => {
                onClose();
                openConnectionsModal({ mode: 'list' });
              }}
            >
              Manage Stations
            </Button>
          )}
          <Button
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
            Update policies and details
          </Button>
        </>
      }
    >
      <div className="updates-panel content-stack content-stack--sections">
        {(profile.isDesktop ||
          profile.isMobile ||
          notices.some((notice) => notice.target === 'desktop')) && (
          <section
            ref={desktopRef}
            tabIndex={-1}
            aria-labelledby={`${id}-desktop`}
          >
            {!profile.isDesktop && (
              <StatusSummary
                headingId={`${id}-desktop`}
                title={
                  stationUpdates
                    ? 'This app'
                    : profile.channel
                      ? `Station app · ${profile.channel}`
                      : 'Station app'
                }
                current={readClientReleaseVersion() ?? 'Version unavailable'}
                target={appUpdate?.releaseVersion}
                badge={
                  appUpdate
                    ? { label: 'Update available', tone: 'caution' }
                    : null
                }
              />
            )}
            {noticesFor('desktop')}
            {profile.isDesktop && (
              <DesktopUpdateCheck
                active={open}
                title={stationUpdates ? 'This app' : undefined}
                showPolicy={false}
                showReleaseNotes
                headingId={`${id}-desktop`}
              />
            )}
          </section>
        )}
        <section
          className={stationUpdates ? 'content-stack' : undefined}
          ref={serverRef}
          tabIndex={-1}
          aria-labelledby={stationUpdates ? `${id}-stations` : `${id}-server`}
        >
          {stationUpdates && <h3 id={`${id}-stations`}>Stations</h3>}
          <ConnectedServerUpdates
            active={open}
            showUpdateOwnership={stationUpdates}
            showReleaseNotes
            headingId={`${id}-server`}
            notices={noticesFor('server')}
          />
          {stationUpdates && open && (
            <SavedStationUpdates
              onSwitched={() => serverRef.current?.focus()}
            />
          )}
        </section>
        {stationUpdates ? (
          <>
            {nativeApp && <ReleaseHistory active={open} kind="app" />}
            <ReleaseHistory active={open} kind="server" />
          </>
        ) : (
          <ReleaseHistory active={open} nativeApp={nativeApp} />
        )}
        <ChangelogPreference />
      </div>
    </Dialog>
  );
}
