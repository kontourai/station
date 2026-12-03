// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  name: 'Studio Mac',
  configReadable: true,
  devices: [] as unknown[],
  statusError: false,
  connections: [
    { id: 'a', name: 'Default', url: 'https://studio.example.test' },
    { id: 'b', name: 'Build Box', url: 'https://build.example.test' },
    { id: 'c', name: 'Home Server', url: 'http://192.168.1.40:7420' },
  ],
  counts: {
    devices: 2,
    pending: 0,
    people: 2,
    otherStations: 1,
    saved: 3,
  },
}));

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({
    activeConnection: state.connections[0],
    connections: state.connections,
  }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useConfigQuery: () => ({ isSuccess: state.configReadable }),
  useConfigProvenanceQuery: () => ({ data: {} }),
  useUpdateConfigMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useSystemStatusForApiBaseQuery: () => ({
    isError: state.statusError,
    data: { build: { shortSha: 'abc1234', channel: 'stable' } },
  }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://studio.example.test' }),
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../../../hooks/useActiveStationName', () => ({
  useThisStationName: () => state.name,
}));
vi.mock('../../../components/page-frame', () => ({
  PageFrameActions: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../useStationData', () => ({
  useStationCounts: () => state.counts,
  useDevicesWithAccess: () => ({ devices: state.devices }),
  usePendingDeviceRequests: () => [],
}));
vi.mock('../PendingAccessRequests', () => ({
  PendingAccessRequests: () => null,
}));
vi.mock('../../settings/StationNameControl', () => ({
  StationNameControl: ({ currentName }: { currentName: string }) => (
    <div data-testid="name-editor">{currentName}</div>
  ),
}));

import { StationOverview } from '../StationOverview';

beforeEach(() => {
  state.name = 'Studio Mac';
  state.configReadable = true;
  state.statusError = false;
  state.devices = [];
});

describe('the Station page overview', () => {
  it('keeps the Station’s scope and this browser’s scope under their own headings and notes', () => {
    render(<StationOverview phone={false} />);
    const station = screen.getByRole('region', { name: /^This Station/ });
    const device = screen.getByRole('region', { name: /^On this device/ });
    expect(
      within(station).getByText('Kept on Studio Mac · same for everyone'),
    ).toBeTruthy();
    expect(within(device).getByText('Saved in this browser only')).toBeTruthy();
    // What each device saved is under "On this device" and nowhere in the
    // Station's group: a per-browser list is never labelled as the Station's.
    expect(
      within(device).getByRole('link', { name: /Stations you can open/ }),
    ).toBeTruthy();
    expect(within(station).queryByText(/Stations you can open/)).toBeNull();
    expect(within(station).getByRole('link', { name: /People/ })).toBeTruthy();
    expect(
      within(station).getByRole('link', { name: /Other Stations/ }),
    ).toBeTruthy();
    expect(within(device).queryByText(/People/)).toBeNull();
  });

  it('says how many Stations this browser saved, and that forgetting one leaves the Station as it was', () => {
    render(<StationOverview phone={false} />);
    expect(
      screen.getByText(
        '3 saved. Forgetting one removes it from this device only.',
      ),
    ).toBeTruthy();
  });

  it('lists the first devices with access and points at the rest', () => {
    state.devices = [1, 2, 3, 4].map((n) => ({
      id: `d${n}`,
      name: `Device ${n}`,
      scope: 'orchestration:read',
      createdAt: Date.now(),
      activityTracking: 'tracked-since-issued',
      revokedAt: null,
      lastUsedAt: Date.now() - n * 60_000,
    }));
    render(<StationOverview phone={false} />);
    expect(screen.getByText('Device 1')).toBeTruthy();
    expect(screen.getByText('Device 3')).toBeTruthy();
    expect(screen.queryByText('Device 4')).toBeNull();
    expect(
      screen.getByRole('link', { name: 'All 4 devices with access' }),
    ).toBeTruthy();
  });

  it('offers Rename on the page, starting from the name every device shows', () => {
    render(<StationOverview phone={false} />);
    expect(screen.queryByTestId('name-editor')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect(screen.getByTestId('name-editor').textContent).toBe('Studio Mac');
    // The link makes way for the editor while it is open.
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull();
  });

  it('omits Rename where this device cannot read the Station’s settings', () => {
    state.configReadable = false;
    render(<StationOverview phone={false} />);
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull();
  });

  it('says the Station answered, or that it did not', () => {
    const { rerender } = render(<StationOverview phone={false} />);
    expect(screen.getByText('Connected')).toBeTruthy();
    state.statusError = true;
    rerender(<StationOverview phone={false} />);
    expect(screen.getByText('Can’t connect')).toBeTruthy();
  });

  it('on a phone is a section list grouped by scope, each row a way into its section', () => {
    render(<StationOverview phone />);
    const station = screen.getByRole('region', { name: /^This Station/ });
    const device = screen.getByRole('region', { name: /^On this device/ });
    expect(
      within(station)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual([
      '/station/devices',
      '/station/people',
      '/station/other-stations',
    ]);
    expect(
      within(device)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual(['/station/saved']);
  });
});
