/** @vitest-environment jsdom */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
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
  fireEvent.click(screen.getByText('Edit profile on this device'));
  fireEvent.change(screen.getByLabelText('Display name'), {
    target: { value: 'Alexandra' },
  });
  fireEvent.change(screen.getByLabelText('Avatar'), {
    target: { value: 'AL' },
  });
  click('Save profile');
  expect(screen.getByText('Alexandra')).toBeTruthy();
  expect(screen.getByText('AL')).toBeTruthy();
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

test('daily views filter, compare, persist and restore without exposing operator pages', () => {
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
  fireEvent.click(screen.getByText('Customize and save views'));
  fireEvent.click(screen.getByLabelText('Comparison'));
  click('Reorder Comparison');
  click('Move to position 1');
  expect(screen.getByText('Previous period')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('View name'), {
    target: { value: 'Review' },
  });
  click('Save view');
  page.unmount();
  open('?section=usage');
  fireEvent.click(screen.getByText('Customize and save views'));
  click('Review');
  const shown = () =>
    screen
      .getAllByRole('heading', { name: /^(Summary|Previous period)$/ })
      .map((el) => el.textContent);
  expect(shown()).toEqual(['Previous period', 'Summary']);
  const records = screen.getByRole('switch', { name: 'Daily records' });
  const preview = () =>
    records.querySelector('svg.section-layout__preview')?.innerHTML;
  const spaced = preview();
  expect(spaced).toBeTruthy();
  click('Compact rows');
  expect(preview()).not.toEqual(spaced);
  expect(
    screen
      .getAllByRole('img', { name: /Input tokens by day/ })
      .map((el) => el.getAttribute('aria-label')),
  ).toEqual([
    'Input tokens by day, 0 of 30 days recorded',
    'Input tokens by day, 1 of 30 days recorded',
  ]);
  click('Show bars');
  expect(screen.queryByRole('img', { name: /Input tokens by day/ })).toBeNull();
  expect(screen.getByText('71')).toBeTruthy();
  expect(screen.getByText('Previous period')).toBeTruthy();
  click('Restore defaults');
  expect(screen.getByText('43')).toBeTruthy();
  expect(screen.queryByText('Previous period')).toBeNull();
});

test('saving and deleting from two open usage editors preserve each other’s changes on reload', () => {
  function editor() {
    const page = open('?section=usage');
    const controls = within(page.container);
    fireEvent.click(controls.getByText('Customize and save views'));
    return {
      save(name: string) {
        fireEvent.change(controls.getByLabelText('View name'), {
          target: { value: name },
        });
        fireEvent.click(controls.getByRole('button', { name: 'Save view' }));
      },
      controls,
    };
  }
  const first = editor();
  const second = editor();
  first.save('Review');
  second.save('Planning');
  expect(second.controls.getByRole('button', { name: 'Review' })).toBeTruthy();
  first.save('Weekly');
  fireEvent.click(
    second.controls.getByRole('button', { name: 'Delete Review' }),
  );
  fireEvent.click(
    second.controls.getByRole('button', { name: 'Compact rows' }),
  );
  second.save('Review');
  fireEvent.click(
    first.controls.getByRole('button', { name: 'Delete Review' }),
  );
  expect(first.controls.getByText(/Saved views changed/)).toBeTruthy();
  fireEvent.click(first.controls.getByRole('button', { name: 'Review' }));
  expect(
    first.controls
      .getByRole('button', { name: 'Compact rows' })
      .getAttribute('aria-pressed'),
  ).toBe('true');
  fireEvent.click(
    second.controls.getByRole('button', { name: 'Delete Review' }),
  );
  first.save('Monthly');
  cleanup();
  deviceSettingsStore.reloadFromStorage();
  const { controls } = editor();
  for (const name of ['Planning', 'Weekly', 'Monthly'])
    expect(controls.getByRole('button', { name })).toBeTruthy();
  expect(controls.queryByRole('button', { name: 'Review' })).toBeNull();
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
