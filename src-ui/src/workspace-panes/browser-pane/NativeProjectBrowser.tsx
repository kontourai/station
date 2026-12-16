import type {
  BrowserPaneAccessView,
  BrowserSessionView,
} from '@kontourai/station-contracts/workspace-browser-pane';
import { useEffect, useMemo, useState } from 'react';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { isMainDesktopWindow } from '../../platform/native/mainWindow';
import {
  manageProjectSite,
  type ProjectSite,
  projectSiteOrigin,
} from '../../platform/native/projectBrowser';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import type { PaneMenuItem } from '../PaneOverflowMenu';
import type { BrowserPaneApi } from './browserPaneApi';

function ownsSession(
  access: BrowserPaneAccessView,
  session: BrowserSessionView,
) {
  return (
    access.browser === 'ready' &&
    access.canDrive !== false &&
    session.state === 'live' &&
    access.projectId === session.projectId &&
    access.principalKey === session.principalKey &&
    !!access.principalKey
  );
}

function sameSite(
  session: BrowserSessionView,
  current: BrowserSessionView,
  site: ProjectSite,
) {
  return (
    current.projectId === site.projectId &&
    current.principalKey === site.principalKey &&
    current.browserSessionId === session.browserSessionId &&
    current.generation === session.generation &&
    projectSiteOrigin(current.url) === site.origin
  );
}

function siteMessage(site: ProjectSite, forget: boolean, temporary: boolean) {
  if (forget)
    return `Clear cookies and storage for ${site.origin}? This signs you out only in this Project’s local browser.`;
  const retention = temporary
    ? 'Closing the window clears its data.'
    : 'This device remembers cookies for this Project and site.';
  return `Open the home page of ${site.origin} outside the shared session? ${retention}`;
}

export function useNativeProjectBrowser({
  enabled,
  access,
  session,
  scope,
  api,
  notify,
}: {
  enabled: boolean;
  access: BrowserPaneAccessView;
  session?: BrowserSessionView;
  scope: ReturnType<typeof useHostRequestAuthorityScope>;
  api: BrowserPaneApi;
  notify: (message: string) => void;
}) {
  const { isTauri, target } = usePlatformProfile();
  const temporary = target === 'linux';
  const [pending, setPending] = useState<{
    site: ProjectSite;
    action: 'open' | 'forget';
  }>();
  const station = scope?.draftRecoveryKey;
  const { projectId, principalKey } = access;
  const origin =
    enabled &&
    isTauri &&
    ['macos', 'windows', 'ios', 'linux'].includes(target) &&
    isMainDesktopWindow() &&
    session &&
    ownsSession(access, session)
      ? projectSiteOrigin(session.url)
      : undefined;
  const site = useMemo(
    () =>
      origin && station && principalKey
        ? { origin, station, projectId, principalKey }
        : undefined,
    [origin, station, projectId, principalKey],
  );

  // An admission belongs to the exact site the person saw in the dialog.
  // Revoke it if the pane leaves that site or the Station changes.
  const lease = useMemo(() => ({ site, active: false, opened: false }), [site]);
  useEffect(() => {
    lease.active = true;
    return () => {
      lease.active = false;
      if (lease.site && lease.opened)
        void manageProjectSite(lease.site, 'close').catch(() =>
          console.warn('Could not close Project site.'),
        );
    };
  }, [lease]);

  const items: PaneMenuItem[] = [];
  if (!site || !session || !scope) return { items, confirmation: null };
  items.push(
    { kind: 'heading', id: 'native-site', label: 'Only on this device' },
    {
      kind: 'action',
      id: 'native-open',
      label: 'Open site separately…',
      onSelect: () => setPending({ site, action: 'open' }),
    },
  );
  if (!temporary)
    items.push({
      kind: 'action',
      id: 'native-forget',
      label: 'Clear local site data…',
      onSelect: () => setPending({ site, action: 'forget' }),
    });
  if (pending?.site !== site) return { items, confirmation: null };

  const { action } = pending;
  const forget = action === 'forget';
  const isCurrent = () => lease.active && scope.isCurrent();
  const applySiteAction = async () => {
    setPending(undefined);
    if (!isCurrent()) return;
    try {
      const [currentAccess, current] = await Promise.all([
        api.access(session.projectSlug),
        api.sessionSummary(session.browserSessionId),
      ]);
      if (!isCurrent()) return;
      if (
        !ownsSession(currentAccess, current) ||
        !sameSite(session, current, site)
      ) {
        notify(
          'The page or your access changed. Check the current site and try again.',
        );
        return;
      }
      await manageProjectSite(site, action);
      if (!forget) {
        lease.opened = true;
        if (!isCurrent()) await manageProjectSite(site, 'close');
      } else if (isCurrent()) notify('Local site data cleared.');
    } catch {
      if (isCurrent())
        notify(
          forget
            ? 'Could not clear site data. Close the separate window and try again.'
            : 'Could not open a separate site on this device. Check that your system webview is up to date.',
        );
    }
  };

  return {
    items,
    confirmation: (
      <ConfirmModal
        isOpen
        title={forget ? 'Clear local site data?' : 'Open site on this device?'}
        message={siteMessage(site, forget, temporary)}
        variant={forget ? 'danger' : 'default'}
        confirmLabel={forget ? 'Clear data' : 'Open site'}
        onConfirm={() => void applySiteAction()}
        onCancel={() => setPending(undefined)}
      />
    ),
  };
}
