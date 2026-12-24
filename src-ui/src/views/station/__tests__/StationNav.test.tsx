// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  name: 'Studio Mac' as string | undefined,
  counts: {
    devices: 3,
    pending: 1,
    people: 2,
    otherStations: 1,
    saved: 4,
  } as {
    devices: number | null;
    pending: number;
    people: number | null;
    otherStations: number | null;
    saved: number;
  },
}));

vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: state.navigate }),
}));
const fleet = vi.hoisted(() => ({
  flags: new Set<string>(),
  saved: 1,
  peers: [] as { environmentId: string }[],
  /** This device's grant: the operator, or a device without Access. */
  grant: { kind: 'operator' } as
    | { kind: 'operator' }
    | { kind: 'device'; grantedScopes: string[] },
  asked: [] as boolean[],
}));
vi.mock('../../../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({ observation: { grant: fleet.grant } }),
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => fleet.flags,
}));
vi.mock('../../../connections/StationConnectionsContext', () => ({
  useStationConnectionsOptional: () => ({ savedStationCount: fleet.saved }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  usePeerCredentialsQuery: ({ enabled }: { enabled: boolean }) => {
    fleet.asked.push(enabled);
    return { data: enabled ? fleet.peers : undefined };
  },
}));
vi.mock('../../../hooks/useActiveStationName', () => ({
  useThisStationName: () => state.name,
}));
vi.mock('../useStationData', () => ({
  useStationCounts: () => state.counts,
}));

import { StationNav } from '../StationNav';

beforeEach(() => {
  vi.clearAllMocks();
  fleet.flags = new Set();
  fleet.saved = 1;
  fleet.peers = [];
  fleet.grant = { kind: 'operator' };
  fleet.asked = [];
  state.name = 'Studio Mac';
  state.counts = {
    devices: 3,
    pending: 1,
    people: 2,
    otherStations: 1,
    saved: 4,
  };
});

describe('Fleet in the Station page’s list', () => {
  const fleetLink = () => screen.queryByRole('link', { name: /^Fleet/ });

  it('with one Station there is no Fleet entry', () => {
    render(<StationNav section="overview" />);
    expect(fleetLink()).toBeNull();
  });

  it.each([
    [
      'a paired Station',
      () => {
        fleet.peers = [{ environmentId: 'env-peer' }];
      },
    ],
    [
      'a second saved Station',
      () => {
        fleet.saved = 2;
      },
    ],
  ] as const)('%s brings the Fleet entry', (_label, arrange) => {
    arrange();
    render(<StationNav section="overview" />);
    expect(fleetLink()).toBeTruthy();
  });

  it('a device that may not list paired Stations never asks for them', () => {
    fleet.grant = { kind: 'device', grantedScopes: [] };
    fleet.peers = [{ environmentId: 'env-peer' }];
    render(<StationNav section="overview" />);
    expect(fleet.asked.length).toBeGreaterThan(0);
    expect(fleet.asked.every((enabled) => !enabled)).toBe(true);
    expect(fleetLink()).toBeNull();
  });
});

describe('the Station page’s left list', () => {
  it('titles the page with the Station’s own name', () => {
    render(<StationNav section="overview" />);
    expect(screen.getByText('Studio Mac')).toBeTruthy();
  });

  it('keeps the two scopes apart under their own headings', () => {
    render(<StationNav section="overview" />);
    const station = screen.getByRole('region', { name: 'This Station' });
    const device = screen.getByRole('region', { name: 'On this device' });
    expect(
      within(station)
        .getAllByRole('link')
        .map((link) => link.textContent?.replace(/\s+/g, ' ').trim()),
    ).toEqual([
      expect.stringMatching(/^Devices with access/),
      expect.stringMatching(/^People/),
      expect.stringMatching(/^Other Stations/),
    ]);
    // What this browser saved is never listed as the Station's.
    expect(within(station).queryByText('Stations you can open')).toBeNull();
    expect(
      within(device).getByRole('link', { name: /Stations you can open/ }),
    ).toBeTruthy();
    expect(within(device).queryByText('Devices with access')).toBeNull();
  });

  it('marks the current section, counts each and flags a request waiting on Devices', () => {
    render(<StationNav section="devices" />);
    const devices = screen.getByRole('link', { name: /Devices with access/ });
    expect(devices.getAttribute('aria-current')).toBe('page');
    expect(devices.textContent).toContain('3');
    expect(devices.textContent).toContain('1 request waiting');
    expect(
      screen
        .getByRole('link', { name: /Overview/ })
        .getAttribute('aria-current'),
    ).toBeNull();
  });

  it('shows no count rather than a zero where the Station refuses this device the read', () => {
    state.counts = { ...state.counts, devices: null, people: null, pending: 0 };
    render(<StationNav section="overview" />);
    const people = screen.getByRole('link', { name: 'People' });
    expect(people.textContent).toBe('People');
    expect(
      screen.getByRole('link', { name: 'Devices with access' }).textContent,
    ).not.toMatch(/\d/);
  });

  it('opens a section in place, and leaves a modified click to the browser', () => {
    render(<StationNav section="overview" />);
    fireEvent.click(screen.getByRole('link', { name: /^People/ }));
    expect(state.navigate).toHaveBeenCalledWith('/station/people');
    state.navigate.mockClear();
    fireEvent.click(screen.getByRole('link', { name: /^People/ }), {
      ctrlKey: true,
    });
    expect(state.navigate).not.toHaveBeenCalled();
  });
});
