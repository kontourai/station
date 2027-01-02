/**
 * @vitest-environment jsdom
 *
 * A destination the sidebar warmed opens like a return visit: the route
 * outlet's own lazy view renders in the navigation's first commit instead of
 * committing the route placeholder, which React would then hold for its
 * fallback throttle even though the code had arrived. Every assertion on the
 * first commit is made synchronously after `render`, before any promise the
 * render started could settle.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => ({ data: [] }),
}));
vi.mock('../../views/ScheduleView', () => ({
  ScheduleView: () => <div data-testid="schedule-view" />,
}));
vi.mock('../../views/customize/CustomizeLanding', () => ({
  CustomizeLanding: () => <div data-testid="customize-landing" />,
}));
vi.mock('../../views/customize/CustomizeNav', () => ({
  CustomizeNav: () => <nav aria-label="Customize" />,
}));
vi.mock('../../views/SettingsView', () => ({
  SettingsView: () => <div data-testid="settings-view" />,
}));
vi.mock('../RouteViewBoundary', () => ({
  RouteViewBoundary: ({ children }: { children: React.ReactNode }) => (
    <Suspense fallback={<div>Loading route</div>}>{children}</Suspense>
  ),
}));

import type { NavigationView } from '../../types';
import { AppViewContent } from '../AppViewContent';
import { preloadRoute, warmDestinations } from '../route-preload';

const baseProps = {
  agents: [],
  apiBase: 'http://localhost:3242',
  availableModels: [],
  onNavigate: vi.fn(),
  onShowHome: vi.fn(),
  onReturnToOutlet: vi.fn(),
  onSettingsSaved: vi.fn(),
};

function firstCommit(view: NavigationView) {
  render(<AppViewContent {...baseProps} currentView={view} />);
  return {
    placeholder: screen.queryByText('Loading route') !== null,
    schedule: screen.queryByTestId('schedule-view') !== null,
    customize: screen.queryByTestId('customize-landing') !== null,
    settings: screen.queryByTestId('settings-view') !== null,
  };
}

// Module state is the subject (a lazy resolves once per page), so the tests
// run in order: a destination is first seen cold, then warmed.
describe('route-preload', () => {
  afterEach(cleanup);

  test('a cold destination commits the route placeholder first', async () => {
    expect(firstCommit({ type: 'schedule' })).toMatchObject({
      placeholder: true,
      schedule: false,
    });
    await screen.findByTestId('schedule-view');
  });

  test('a destination warmed by its path renders in its first commit', async () => {
    await preloadRoute('/customize');
    expect(firstCommit({ type: 'customize' })).toMatchObject({
      placeholder: false,
      customize: true,
    });
  });

  test('idle warming reaches every sidebar destination, one per idle period, and waits while the tab is hidden', async () => {
    const idle: IdleRequestCallback[] = [];
    vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) =>
      idle.push(callback),
    );
    vi.stubGlobal('cancelIdleCallback', () => {});
    const runIdle = async () => {
      await vi.waitFor(() => expect(idle.length).toBe(1));
      idle.shift()?.({ didTimeout: false, timeRemaining: () => 50 });
    };
    let hidden = false;
    const visibility = vi
      .spyOn(document, 'hidden', 'get')
      .mockImplementation(() => hidden);
    const show = (visible: boolean) => {
      hidden = !visible;
      document.dispatchEvent(new Event('visibilitychange'));
    };
    try {
      // Automations now; Customize, then Settings, each in a later period.
      warmDestinations();
      await runIdle();
      await vi.waitFor(() => expect(idle.length).toBe(1));
      show(false);
      await runIdle();
      await new Promise((done) => setTimeout(done, 50));
      expect(idle.length).toBe(0);
      show(true);
      await runIdle();
      // The period after Settings has nothing left to warm.
      await vi.waitFor(() => expect(idle.length).toBe(1));
      // Once per page: a second call starts nothing.
      warmDestinations();
      expect(idle.length).toBe(1);
    } finally {
      visibility.mockRestore();
      vi.unstubAllGlobals();
    }
    expect(firstCommit({ type: 'settings' })).toMatchObject({
      placeholder: false,
      settings: true,
    });
  });

  test('an unknown or unwarmed path is a no-op', async () => {
    await expect(preloadRoute('/no-such-page')).resolves.toBeUndefined();
  });
});
