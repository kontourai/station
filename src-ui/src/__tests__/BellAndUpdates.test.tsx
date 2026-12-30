/** @vitest-environment jsdom */
import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { useCoreUpdateStatusQuery } from '@kontourai/station-sdk';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { markHomeStartPainted } from '../app-shell/after-home-paint';
import { desktopUpdateFixture } from '../components/desktop-update/__tests__/fakeNativeUpdater';
import { desktopUpdateControlView } from '../components/desktop-update/desktopUpdatePresentation';
import { HeaderBell } from '../components/header/HeaderBell';
import { UpdatesControl } from '../components/updates/UpdatesControl';
import {
  clearUpdateNotice,
  publishUpdateNotice,
} from '../components/updates/updatesEvents';

const time = '2026-12-27T08:00:00.000Z';
let items: AttentionItem[] = [];
let online = false;
let app = desktopUpdateFixture('checkFailed');

vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useAttentionQuery: () => ({ data: { items, pendingCount: items.length } }),
  useCoreUpdateStatusQuery: vi.fn(() => ({})),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.test',
    authorityKey: 'owner',
    isCurrent: () => true,
  }),
  useApiBase: () => ({ apiBase: 'https://station.test' }),
}));
vi.mock('../components/notifications/person-mentions', () => ({
  usePersonMentions: () => ({ mentions: [{ updatedAt: time }] }),
}));
vi.mock('../hooks/useConnectedServerUpdateContext', () => ({
  coreUpdateScopeFromContext: () => 'station',
  useConnectedServerUpdateContext: () => ({
    apiBase: 'https://station.test',
    identityReady: true,
    isCurrent: () => true,
    kind: 'installed-local-service',
    reachability: online ? 'connected' : 'unavailable',
  }),
}));
vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({
    isDesktop: true,
    isTauri: true,
    isDevBuild: true,
  }),
}));
vi.mock('../components/desktop-update/useDesktopUpdateState', () => ({
  useDesktopUpdateState: () => ({
    state: app,
    control: desktopUpdateControlView(app),
  }),
}));
vi.mock('../components/updates/usePostUpdateChangelog', () => ({
  usePostUpdateChangelog: () => ({ pendingVersion: null }),
}));

afterEach(() => {
  cleanup();
  clearUpdateNotice('launch-check-failed');
  clearUpdateNotice('server-download');
  clearUpdateNotice('launch-update');
  items = [];
  online = false;
  app = desktopUpdateFixture('checkFailed');
});

function controls(collapsed: boolean) {
  return (
    <>
      <HeaderBell
        showNotifications={false}
        onOpenNotifications={vi.fn()}
        onCloseNotifications={vi.fn()}
      />
      <UpdatesControl collapsed={collapsed} onNavigate={vi.fn()} />
    </>
  );
}

function expectFailure() {
  const bell = screen.getByRole('button', {
    name: 'Inbox, 1 needs you, including a failure',
  });
  expect(bell.querySelectorAll('.count-pill, .for-you-dot')).toHaveLength(1);
  expect(bell.querySelector('.count-pill--danger')?.textContent).toBe('1');
}

test.each([true, false])(
  'a failure keeps the bell while Updates shows the active download (collapsed=%s)',
  async (collapsed) => {
    markHomeStartPainted();
    publishUpdateNotice({
      id: 'launch-check-failed',
      target: 'desktop',
      message: 'Could not check for app updates.',
    });
    const view = render(controls(collapsed));
    await screen.findByText('New for you');
    const updates = screen.getByRole('button', { name: 'Updates' });
    const dots = () => updates.querySelectorAll('.updates-control__indicator');
    expect(dots()).toHaveLength(0);
    expect(
      vi.mocked(useCoreUpdateStatusQuery).mock.lastCall?.[1]?.enabled,
    ).toBe(false);

    items = [
      {
        id: 'session-failed:one',
        kind: 'session-failed',
        title: 'Failed chat',
        sessionId: 'one',
        source: { threadId: 'one' },
        createdAt: time,
        updatedAt: time,
        openHref: '/',
      },
    ];
    app = desktopUpdateFixture('available');
    view.rerender(controls(collapsed));
    expectFailure();
    expect(updates.getAttribute('aria-label')).toBe(
      'Updates: App update available',
    );
    expect(updates.querySelector('small')?.textContent).toBe(
      collapsed ? undefined : 'App update available',
    );
    expect(dots()).toHaveLength(collapsed ? 1 : 0);
    expect(
      updates.querySelector('.count-pill, [role="progressbar"]'),
    ).toBeNull();

    online = true;
    view.rerender(controls(collapsed));
    expect(
      vi.mocked(useCoreUpdateStatusQuery).mock.lastCall?.[1]?.enabled,
    ).toBe(true);
    act(() =>
      publishUpdateNotice({
        id: 'server-download',
        target: 'server',
        message: 'Downloading server update',
        summaryOnly: true,
        progress: {
          percent: 25,
          text: '25%',
          label: 'Downloading server update',
        },
      }),
    );
    expectFailure();
    expect(dots()).toHaveLength(0);
    expect(
      within(updates)
        .getByRole('progressbar', { name: 'Downloading server update' })
        .getAttribute('aria-valuenow'),
    ).toBe('25');
    expect(updates.getAttribute('aria-label')).toBe(
      'Updates: Server downloading 25%',
    );
    expect(updates.title).toBe('Updates: Server downloading 25%');
    expect(updates.querySelector('small')?.textContent).toBe(
      collapsed ? undefined : 'Server downloading 25%',
    );

    app = desktopUpdateFixture('downloading');
    view.rerender(controls(collapsed));
    expect(updates.title).toBe('Updates: App downloading 42%');
    expect(
      within(updates)
        .getByRole('progressbar', { name: 'Downloading app update' })
        .getAttribute('aria-valuenow'),
    ).toBe('42');
    app = desktopUpdateFixture('downloadFailed');
    view.rerender(controls(collapsed));
    expect(updates.title).toBe('Updates: App download failed');

    app = desktopUpdateFixture('upToDate');
    view.rerender(controls(collapsed));
    act(() =>
      publishUpdateNotice({
        id: 'launch-update',
        target: 'server',
        message: 'Server update available.',
        summaryOnly: true,
        updateAvailable: true,
      }),
    );
    expect(updates.title).toBe('Updates: Server downloading 25%');
    act(() => clearUpdateNotice('server-download'));
    expect(updates.title).toBe('Updates: Update available');
    expect(within(updates).queryByRole('progressbar')).toBeNull();
    expect(dots()).toHaveLength(collapsed ? 1 : 0);
    act(() => clearUpdateNotice('launch-update'));
    expect(updates.title).toBe('Updates');
    expect(dots()).toHaveLength(0);
    expectFailure();
  },
);
