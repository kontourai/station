// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => {
  const connection = (id: string, name: string, url: string) => ({
    id,
    name,
    url,
    endpoints: [{ id: `${id}-e`, url, kind: 'manual' }],
    selectedEndpointId: `${id}-e`,
  });
  return {
    name: 'Studio Mac',
    configReadable: true,
    nameProvenance: undefined as unknown,
    provenanceReadable: true,
    devices: [] as unknown[],
    statusError: false,
    pending: false,
    active: 0,
    thisDeviceId: undefined as string | undefined,
    version: '0.2.0' as string | undefined,
    connections: [
      connection('a', 'Default', 'https://studio.example.test'),
      connection('b', 'Build Box', 'https://build.example.test'),
      connection('c', 'Home Server', 'http://192.168.1.40:7420'),
      connection('d', 'Laptop', 'http://127.0.0.1:3141'),
      connection('e', 'Tailnet Mac', 'http://100.101.102.103:3141'),
    ],
    counts: {
      devices: 2,
      hasWaitingDevices: false,
      hasSuspendedDevices: false,
      pending: 0,
      people: 2,
      otherStations: 1,
      saved: 3,
    },
  };
});

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({
    activeConnection: state.connections[state.active],
    connections: state.connections,
  }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useConfigQuery: () => ({ isSuccess: state.configReadable }),
  useConfigProvenanceQuery: () => ({
    isSuccess: state.provenanceReadable,
    data: state.provenanceReadable
      ? { stationName: state.nameProvenance }
      : undefined,
  }),
  useUpdateConfigMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useSystemStatusForApiBaseQuery: () => ({
    isError: state.statusError,
    isSuccess: !state.statusError && !state.pending,
    dataUpdatedAt: Date.now() - 4 * 60_000,
    data: { build: { shortSha: 'abc1234', channel: 'stable' } },
  }),
}));
vi.mock('../../../lib/stationSwitcher', () => ({
  probeStation: async () => ({
    reachability: 'online',
    checkedAt: Date.now(),
    serverVersion: state.version,
  }),
}));
vi.mock('../useThisDevice', () => ({
  useThisDeviceId: () => state.thisDeviceId,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://studio.example.test' }),
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(),
}));
vi.mock('../../../hooks/useActiveStationName', () => ({
  useThisStationName: () => state.name,
}));
// One Station: the overview keeps Fleet out (useSecondStation's own tests
// cover when it appears).
vi.mock('../../../hooks/useSecondStation', () => ({
  useFleetVisible: () => false,
}));
vi.mock('../../../components/page-frame', () => ({
  PageFrameActions: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../useStationData', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../useStationData')>()),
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

import { OPEN_STATION_DETAILS_EVENT } from '../../../components/notifications/stationDetailsEvents';
import {
  openUpdates,
  takeOpenUpdatesRequest,
  useOpenUpdatesRequest,
} from '../../../components/updates/updatesEvents';
import {
  BANNER_IDS,
  BANNER_PRIORITY,
  bannerStore,
} from '../../../contexts/banner-store';
import { consumePendingConnectionsModal } from '../../../lib/connectionModalEvents';
import { StationIdentityLine } from '../StationIdentityLine';
import { StationOverview } from '../StationOverview';

/**
 * The overview and the identity line the page publishes as its header's
 * subtitle, wired the way the Station page wires them: the line's Rename opens
 * the editor in the body.
 */
function Page({ phone }: { phone: boolean }) {
  const [renaming, setRenaming] = useState(false);
  return (
    <>
      <p className="page__subtitle" data-testid="subtitle">
        <StationIdentityLine
          renaming={renaming}
          onRename={() => setRenaming(true)}
        />
      </p>
      <StationOverview
        phone={phone}
        onOpenUpdates={openUpdates}
        renaming={renaming}
        onRenameDone={() => setRenaming(false)}
      />
    </>
  );
}

function renderOverview(phone = false) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <Page phone={phone} />
    </QueryClientProvider>,
  );
}

afterEach(() => bannerStore.reset());

beforeEach(() => {
  bannerStore.reset();
  state.name = 'Studio Mac';
  state.configReadable = true;
  state.nameProvenance = undefined;
  state.provenanceReadable = true;
  state.statusError = false;
  state.pending = false;
  state.active = 0;
  state.thisDeviceId = undefined;
  state.version = '0.2.0';
  state.devices = [];
  state.counts.hasWaitingDevices = false;
  state.counts.hasSuspendedDevices = false;
  state.counts.devices = 2;
});

describe('the Station page overview', () => {
  it.each([true, false])(
    'opens pairing and targets server updates (phone %s)',
    (phone) => {
      renderOverview(phone);
      const controls = within(
        screen.getByRole('group', { name: 'Server controls' }),
      );
      const updates = renderHook(useOpenUpdatesRequest);
      consumePendingConnectionsModal();
      fireEvent.click(
        controls.getByRole('button', { name: 'Connect a device' }),
      );
      expect(consumePendingConnectionsModal()).toEqual({ mode: 'pair-host' });
      fireEvent.click(controls.getByRole('button', { name: 'Server updates' }));
      expect(updates.result.current).toMatchObject({
        target: 'server',
        pending: true,
      });
      act(() => {
        takeOpenUpdatesRequest(updates.result.current.sequence);
      });
    },
  );

  it('keeps the Station’s scope and this browser’s scope under their own headings and notes', () => {
    renderOverview();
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
    renderOverview();
    expect(
      screen.getByText(
        '3 saved. Forgetting one removes it from this device only.',
      ),
    ).toBeTruthy();
  });

  it.each([true, false])(
    'points to the owner’s answer when every device is waiting (phone %s)',
    (phone) => {
      state.counts.hasWaitingDevices = true;
      state.counts.devices = 0;
      renderOverview(phone);
      const link = screen.getByRole('link', { name: 'Devices with access' });
      expect(link.getAttribute('href')).toBe('/station/devices');
      expect(
        screen.getByText('Waiting for the Station owner’s answer'),
      ).toBeTruthy();
      expect(screen.queryByText(/Choose Connect a device/)).toBeNull();
    },
  );

  it.each([true, false])(
    'explains a suspended inventory without suggesting pairing (phone %s)',
    (phone) => {
      state.counts.hasSuspendedDevices = true;
      state.counts.devices = 0;
      renderOverview(phone);
      expect(
        screen.getByText('Device access is suspended by policy.'),
      ).toBeTruthy();
      expect(screen.queryByText(/Choose Connect a device/)).toBeNull();
    },
  );

  it('lists the first devices with access, each row a link to the Devices page, and points at the rest', () => {
    state.devices = [1, 2, 3, 4].map((n) => ({
      id: `d${n}`,
      name: `Device ${n}`,
      scope: 'orchestration:read',
      createdAt: Date.now(),
      activityTracking: 'tracked-since-issued',
      revokedAt: null,
      lastUsedAt: Date.now() - n * 60_000,
    }));
    renderOverview();
    expect(screen.getByText('Device 1')).toBeTruthy();
    expect(screen.getByText('Device 3')).toBeTruthy();
    expect(screen.queryByText('Device 4')).toBeNull();
    expect(
      screen.getByRole('link', { name: 'All 4 devices with access' }),
    ).toBeTruthy();
    // No row repeats a bare "Manage": the row itself is the way in.
    expect(screen.queryByRole('link', { name: /^Manage/ })).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Device 1' }).getAttribute('href'),
    ).toBe('/station/devices');
  });

  it('marks this browser’s own device in the list', () => {
    state.thisDeviceId = 'd2';
    state.devices = [1, 2].map((n) => ({
      id: `d${n}`,
      name: `Device ${n}`,
      scope: 'orchestration:read',
      createdAt: Date.now(),
      activityTracking: 'tracked-since-issued',
      revokedAt: null,
      lastUsedAt: Date.now() - n * 60_000,
    }));
    renderOverview();
    expect(screen.getAllByText('This device')).toHaveLength(1);
  });

  it('offers Rename on the page, starting from the name every device shows', () => {
    renderOverview();
    expect(screen.queryByTestId('name-editor')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect(screen.getByTestId('name-editor').textContent).toBe('Studio Mac');
    // The link makes way for the editor while it is open.
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull();
  });

  it('omits Rename where this device cannot read the Station’s settings', () => {
    state.configReadable = false;
    renderOverview();
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull();
  });

  it('omits Rename for a name the managed policy fixes', () => {
    state.nameProvenance = { source: 'managed', locked: true };
    renderOverview();
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull();
  });

  it('offers no Rename until the Station has said whether the name is locked', () => {
    state.provenanceReadable = false;
    renderOverview();
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull();
  });

  it('still offers Rename when the name is managed but not locked', () => {
    state.nameProvenance = { source: 'managed', locked: false };
    renderOverview();
    expect(screen.getByRole('button', { name: 'Rename' })).toBeTruthy();
  });

  // A lone transient notice never earns the workspace's Review Station, so the
  // page is its only visible way in besides the header menu.
  it('offers Review Station for a lone transient notice, and opens the Station details with it', () => {
    bannerStore.present({
      id: BANNER_IDS.offline,
      priority: BANNER_PRIORITY.connectionTransient,
      tone: 'warning',
      message: 'Check this Station address.',
    });
    const opened = vi.fn();
    window.addEventListener(OPEN_STATION_DETAILS_EVENT, opened);
    try {
      renderOverview();
      const subtitle = screen.getByTestId('subtitle');
      act(() => {
        fireEvent.click(
          within(subtitle).getByRole('button', { name: 'Review Station' }),
        );
      });
      expect(opened).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(OPEN_STATION_DETAILS_EVENT, opened);
    }
  });

  it('offers no Review Station while the Station has no notices', () => {
    renderOverview();
    expect(screen.queryByRole('button', { name: 'Review Station' })).toBeNull();
  });

  it('does not announce a connection after skipping setup with no active Station', () => {
    state.active = -1;
    state.pending = true;
    renderOverview();
    expect(screen.getByTestId('subtitle').textContent).toBe(
      'No Station connected',
    );
  });

  it('says the Station answered, or that it did not', () => {
    const { rerender } = renderOverview();
    expect(screen.getByText('Connected')).toBeTruthy();
    state.statusError = true;
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <Page phone={false} />
      </QueryClientProvider>,
    );
    expect(screen.getByText('Offline')).toBeTruthy();
  });

  describe('how the Station is reached', () => {
    it.each([
      [0, 'Reached at studio.example.test.'],
      [3, 'Reached on this computer.'],
      [4, 'Reached over Tailscale.'],
      [2, 'Reached on your local network.'],
    ])('connection %i: %s', (active, sentence) => {
      state.active = active;
      renderOverview();
      const line = screen
        .getByText(/The Station you are using now\./)
        .closest('p') as HTMLElement;
      expect(line.textContent).toContain(
        `The Station you are using now. ${sentence}`,
      );
      // The raw address belongs to Details, not to the sentence.
      expect(line.textContent).not.toContain('http');
    });

    it('C2: the identity line is the page header’s subtitle, and the Rename editor stays in the body', () => {
      renderOverview();
      const subtitle = screen.getByTestId('subtitle');
      expect(subtitle.textContent).toContain('The Station you are using now.');
      expect(
        within(subtitle).getByRole('button', { name: 'Rename' }),
      ).toBeTruthy();
      expect(
        document.querySelector('.station-overview')?.textContent,
      ).not.toContain('The Station you are using now.');
      fireEvent.click(within(subtitle).getByRole('button', { name: 'Rename' }));
      const editor = screen.getByTestId('name-editor');
      expect(subtitle.contains(editor)).toBe(false);
      expect(editor.closest('.station-overview')).not.toBeNull();
    });

    it('keeps Rename inside the same sentence, as a link-styled button', () => {
      renderOverview();
      const line = screen
        .getByText(/The Station you are using now\./)
        .closest('p') as HTMLElement;
      expect(within(line).getByRole('button', { name: 'Rename' })).toBeTruthy();
    });
  });

  describe('the details', () => {
    it('C1: on a phone shows the same Details group, after "On this device"', async () => {
      renderOverview(true);
      await screen.findByText('0.2.0');
      const device = screen.getByRole('region', { name: /^On this device/ });
      const details = screen.getByRole('region', { name: /^Details/ });
      expect(
        device.compareDocumentPosition(details) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const group = screen.getByRole('region', { name: /^Details/ });
      expect(
        within(group).getByText('https://studio.example.test'),
      ).toBeTruthy();
      expect(within(group).getByText('0.2.0')).toBeTruthy();
      expect(within(group).getByText('abc1234 · stable')).toBeTruthy();
      expect(within(group).getByText(/^Checked /)).toBeTruthy();
    });

    it('lists the address, version, build and health in one card', () => {
      renderOverview();
      return screen.findByText('0.2.0').then(() => {
        const details = screen.getByRole('region', { name: /^Details/ });
        expect(
          within(details).getByText('https://studio.example.test'),
        ).toBeTruthy();
        expect(within(details).getByText('Address')).toBeTruthy();
        expect(within(details).getByText('Version')).toBeTruthy();
        expect(within(details).getByText('0.2.0')).toBeTruthy();
        expect(within(details).getByText('abc1234 · stable')).toBeTruthy();
        expect(within(details).getByText('Health')).toBeTruthy();
        expect(within(details).getByText(/^Checked /)).toBeTruthy();
      });
    });

    it('says "Can’t reach it" in place of a time when the Station does not answer', () => {
      state.statusError = true;
      renderOverview();
      const details = screen.getByRole('region', { name: /^Details/ });
      expect(within(details).getByText('Can’t reach it')).toBeTruthy();
      expect(within(details).queryByText(/^Checked /)).toBeNull();
    });

    it('leaves the version out when the Station does not report one', async () => {
      state.version = undefined;
      renderOverview();
      const details = screen.getByRole('region', { name: /^Details/ });
      await Promise.resolve();
      expect(within(details).queryByText('Version')).toBeNull();
    });
  });

  it('on a phone is a section list grouped by scope, each row a way into its section with its description', () => {
    renderOverview(true);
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
    expect(within(station).getByText('2 with access')).toBeTruthy();
    expect(
      within(station).getByText(
        'A person’s role caps what their devices can do.',
      ),
    ).toBeTruthy();
    expect(
      within(station).getByText('Connect another Station to run tasks.'),
    ).toBeTruthy();
    expect(within(device).getByText('3 saved on this device.')).toBeTruthy();
  });
});
