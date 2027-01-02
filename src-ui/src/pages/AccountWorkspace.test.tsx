/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { AccountWorkspace } from './AccountWorkspace';

vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => null,
}));
vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: { id: state.station },
    connections: [],
  }),
}));
const state = vi.hoisted(() => ({
  station: 'Studio',
  operator: false,
  navigate: vi.fn(),
  date: new Date().toISOString().slice(0, 10),
}));
vi.mock('../contexts/NavigationContext', () => ({
  navigationStore: { subscribe: () => () => {} },
  useNavigationActions: () => ({ navigate: state.navigate }),
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { alias: 'alex', name: 'Alex' } }),
}));
vi.mock('../views/agent-editor/ToolLibraryContext', () => ({
  StationToolLibraryProvider: ({ children }: { children: React.ReactNode }) =>
    children,
  useToolLibraryClient: () => ({}),
}));
vi.mock('@kontourai/station-sdk/tool-library', () => ({
  useOwnToolAccess: () => ({
    data: {
      station: { operator: state.operator, name: state.station },
      projects: [{ id: 'a', slug: 'demo', name: 'Demo', role: 'admin' }],
    },
  }),
}));
vi.mock('../components/profile/MyAccessPanel', () => ({
  MyAccessPanel: () => <p>Project rights</p>,
}));
vi.mock('../components/profile/ToolRequestsPanel', () => ({
  ToolRequestsPanel: () => <p>Pending tool decisions</p>,
}));
vi.mock('../components/profile/StationPeoplePanel', () => ({
  StationPeoplePanel: () => <p>Paired devices</p>,
}));
vi.mock('../components/icons/UserIcon', () => ({ UserIcon: () => null }));
vi.mock('../components/modals/UserDetailModal', () => ({
  UserDetailModal: () => null,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'station-fleet-dashboard', enabled: true }],
  }),
  AuthStatusBadge: () => <p>Signed in</p>,
}));
vi.mock('../components/monitoring/InsightsDashboard', () => ({
  InsightsDashboard: () => null,
}));
vi.mock('../components/ActivityTimeline', () => ({
  ActivityTimeline: () => null,
}));
vi.mock('../components/badges/AchievementsBadge', () => ({
  AchievementsBadge: () => null,
}));
vi.mock('../components/usage-stats/StationUsagePanel', () => ({
  StationUsagePanel: () => null,
}));
vi.mock('../components/usage-stats/UsageRollupPanel', () => ({
  UsageRollupPanel: () => null,
}));
vi.mock('../components/usage-stats/UsageStatsPanel', () => ({
  UsageStatsPanel: () => null,
  UsagePeriodSection: ({ from, to }: { from: string; to: string }) => (
    <p>
      {from} to {to}
    </p>
  ),
}));
vi.mock('../core/PluginRegistry', () => ({
  pluginRegistry: { getLinks: () => [] },
}));
vi.mock('../lib/cost-formatting', () => ({
  useShowEstimatedCosts: () => false,
}));
vi.mock('../contexts/AnalyticsContext', () => ({
  useAnalytics: () => ({
    usageStats: {
      lifetime: {},
      byDate: {
        [state.date]: {
          messages: 43,
          inputTokens: 71,
          tokenReports: { input: 1 },
        },
        '2020-01-03': { messages: 1234 },
      },
    },
  }),
}));
afterEach(() => {
  cleanup();
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  state.station = 'Studio';
  state.operator = false;
  window.history.replaceState({}, '', '/');
});
function open(section: string) {
  window.history.replaceState({}, '', '/profile' + section);
  return render(<AccountWorkspace />);
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
test('legacy link opens identity alone and navigates to preferences', () => {
  open('');
  expect(screen.getByText('Alex')).toBeTruthy();
  expect(screen.queryByText('Project rights')).toBeNull();
  expect(screen.queryByText('Overview')).toBeNull();
  expect(screen.queryByText('Edit profile on this device')).toBeNull();
  expect(screen.getByText('@alex')).toBeTruthy();
  click('Appearance →');
  expect(state.navigate).toHaveBeenCalledWith('/appearance');
  click('Notifications →');
  expect(state.navigate).toHaveBeenCalledWith('/settings', {
    section: 'notifications',
  });
  click('Account preferences →');
  expect(state.navigate).toHaveBeenCalledWith('/settings', {
    section: 'account-preferences',
  });
});
test('project administration stays independent of Station management and withdraws decisions on role loss', () => {
  const page = open('?section=access');
  expect(screen.queryByText('Requests')).toBeNull();
  click('Projects');
  click('Demo · admin →');
  expect(state.navigate).toHaveBeenCalledWith('/projects/demo/settings', {
    section: 'access',
  });
  state.operator = true;
  page.rerender(<AccountWorkspace />);
  click('Requests');
  expect(screen.getByText('Pending tool decisions')).toBeTruthy();
  state.operator = false;
  page.rerender(<AccountWorkspace />);
  expect(screen.queryByText('Pending tool decisions')).toBeNull();
  expect(screen.getByText('Project rights')).toBeTruthy();
});
test('delegated runs are available without granting operator access', () => {
  open('?section=usage');
  click('Delegated runs');
  expect(
    screen.getByText('Connect to this Station to view delegated runs.'),
  ).toBeTruthy();
  expect(screen.queryByText('Across Stations')).toBeNull();
});

test('daily usage has fixed sections and preset dates without exposing operator pages', () => {
  const page = open('?section=usage');
  expect(screen.queryByText('Breakdown')).toBeNull();
  expect(screen.getByText('43')).toBeTruthy();
  expect(
    screen.getByRole('img', { name: 'Messages by day, 1 of 30 days recorded' }),
  ).toBeTruthy();
  expect(screen.queryByText('2020-01-03')).toBeNull();
  expect(
    page.container.querySelector('select, input[type=checkbox]'),
  ).toBeNull();
  click('Daily metric, Messages');
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Input tokens' }));
  expect(screen.getByText('71')).toBeTruthy();
  expect(screen.queryByText(/Customize and save views/)).toBeNull();
  expect(screen.queryByRole('button', { name: /Reorder/ })).toBeNull();
  expect(screen.queryByLabelText('View name')).toBeNull();
  click('Period (UTC), 30 days');
  expect(screen.queryByRole('menuitemradio', { name: 'Custom' })).toBeNull();
  fireEvent.click(screen.getByRole('menuitemradio', { name: '7 days' }));
  expect(
    screen.getByRole('img', { name: /Input tokens by day, 1 of 7 days/ }),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Export JSON' })).toBeTruthy();
  fireEvent.click(screen.getByText('Display'));
  fireEvent.click(screen.getByRole('switch', { name: 'Show bars' }));
  expect(screen.queryByRole('img', { name: /Input tokens by day/ })).toBeNull();
  expect(screen.getByText('71')).toBeTruthy();
});

test('switching between operator Stations resets the selected administration panel', () => {
  state.operator = true;
  const page = open('?section=access');
  click('Requests');
  expect(screen.getByText('Pending tool decisions')).toBeTruthy();
  state.station = 'Garden';
  page.rerender(<AccountWorkspace />);
  expect(screen.getByRole('heading', { name: 'Garden' })).toBeTruthy();
  expect(screen.queryByText('Pending tool decisions')).toBeNull();
  expect(screen.getByText('Project rights')).toBeTruthy();
  click('Devices');
  expect(screen.getByText(/revoke access on Garden/)).toBeTruthy();
});
