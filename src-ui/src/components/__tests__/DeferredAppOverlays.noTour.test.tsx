// @vitest-environment jsdom
/**
 * The app-level overlays never run a guided tour. The coachmark tour used to
 * follow a person between pages and send Home to Notifications until it was
 * skipped; what it was resumed from (a saved tour step) and what started it
 * (its start event) must now do nothing at all.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { deviceSettingsStore } from '../../lib/device-settings-store';

const navigate = vi.hoisted(() => vi.fn());
const showSurface = vi.hoisted(() => vi.fn());

vi.mock('../../platform/native', () => ({
  nativePlatformPromise: Promise.resolve({
    subscribeToTrayNavigation: () => ({ dispose() {} }),
    subscribeToAgentActivityLaunchRoutes: () => ({
      dispose() {},
      ready: Promise.resolve(),
    }),
    takeAgentActivityLaunchRoute: async () => ({
      status: 'ok',
      value: { route: null },
    }),
  }),
}));
vi.mock('../../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({
    isTauri: false,
    isMobile: false,
    isDesktop: false,
    target: 'web',
  }),
}));
vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    connections: [],
    activeConnection: null,
    setActiveConnection: vi.fn(),
    captureCredentialEvidence: () => ({ connectionId: 'none' }),
  }),
}));
vi.mock('../../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate }),
  useNavigation: () => ({ navigate, pathname: '/' }),
}));
vi.mock('../../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurface,
}));
vi.mock('../CommandPalette', () => ({ CommandPalette: () => null }));
vi.mock('../report-problem/ReportProblemHost', () => ({
  ReportProblemHost: () => null,
}));
vi.mock('../troubleshoot/TroubleshootHost', () => ({
  TroubleshootHost: () => null,
}));
vi.mock('../scheduler/SchedulerJobDialogHost', () => ({
  SchedulerJobDialogHost: () => null,
}));
vi.mock('../remote-session/RemoteSessionReaderHost', () => ({
  RemoteSessionReaderHost: () => null,
}));
vi.mock('../notifications/HomeRecoveryBannerSource', () => ({
  HomeRecoveryBannerSource: () => null,
}));
vi.mock('../notifications/NotificationStationOpener', () => ({
  NotificationStationOpener: () => null,
}));
vi.mock('../AgentActivityRefresher', () => ({
  AgentActivityRefresher: () => null,
  AgentActivityLaunchRoutes: () => null,
}));

const { default: DeferredAppOverlays } = await import('../DeferredAppOverlays');

beforeEach(() => {
  navigate.mockReset();
  showSurface.mockReset();
});
afterEach(() => {
  cleanup();
  deviceSettingsStore.reset('firstRunProgress');
});

describe('DeferredAppOverlays — no tour', () => {
  test('a saved tour step is not resumed: no coachmark mounts and nothing navigates', async () => {
    deviceSettingsStore.set('firstRunProgress', {
      chapter: 'tour',
      tourStepId: 'decisions',
    });
    render(<DeferredAppOverlays />);
    await act(async () => {});

    expect(screen.queryByTestId('first-run-coachmark')).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    expect(showSurface).not.toHaveBeenCalled();
  });

  test('the old tour start event does nothing: Home is not redirected to Notifications', async () => {
    render(<DeferredAppOverlays />);
    await act(async () => {
      window.dispatchEvent(new CustomEvent('station-start-first-run-tour'));
    });

    expect(screen.queryByTestId('first-run-coachmark')).toBeNull();
    expect(navigate).not.toHaveBeenCalledWith(
      expect.stringContaining('notifications'),
    );
    expect(navigate).not.toHaveBeenCalled();
    expect(showSurface).not.toHaveBeenCalled();
  });
});
