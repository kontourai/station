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
  async function confirm() {
    setPending(undefined);
    if (!lease.active || !scope?.isCurrent() || !session || !site) return;
    try {
      const [currentAccess, current] = await Promise.all([
        api.access(session.projectSlug),
        api.sessionSummary(session.browserSessionId),
      ]);
      if (!lease.active || !scope.isCurrent()) return;
      if (
        !ownsSession(currentAccess, current) ||
        current.projectId !== site.projectId ||
        current.principalKey !== site.principalKey ||
        current.browserSessionId !== session.browserSessionId ||
        current.generation !== session.generation ||
        projectSiteOrigin(current.url) !== site.origin
      ) {
        notify(
          'The page or your access changed. Check the current site and try again.',
        );
        return;
      }
      await manageProjectSite(site, action);
      if (!forget) {
        lease.opened = true;
        if (!lease.active || !scope.isCurrent())
          await manageProjectSite(site, 'close');
      } else if (lease.active && scope.isCurrent())
        notify('Local site data cleared.');
    } catch {
      if (lease.active && scope.isCurrent())
        notify(
          forget
            ? 'Could not clear site data. Close the separate window and try again.'
            : 'Could not open a separate site on this device. Check that your system webview is up to date.',
        );
    }
  }

  return {
    items,
    confirmation: (
      <ConfirmModal
        isOpen
        title={forget ? 'Clear local site data?' : 'Open site on this device?'}
        message={
          forget
            ? `Remove cookies and storage for ${origin} in your local Project browser? This signs you out there. The shared Browser is unchanged.`
            : `Open ${origin} from its home page, outside the shared session. Agents cannot see this window. ${temporary ? 'Closing it clears browsing data.' : 'This device remembers cookies for this Project and site.'}`
        }
        variant={forget ? 'danger' : 'default'}
        confirmLabel={forget ? 'Clear data' : 'Open site'}
        onConfirm={() => void confirm()}
        onCancel={() => setPending(undefined)}
      />
    ),
  };
}
