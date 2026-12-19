// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  query: {
    data: {
      lanDiscoveryEnabled: true,
      lanDiscoveryStatus: {
        state: 'loopback-only',
        message: 'Configure a LAN listener.',
      },
    },
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  },
  update: { mutate: vi.fn(), isPending: false, isError: false },
  confirm: {
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    error: undefined as unknown,
  },
  provenance: {} as Record<string, unknown>,
}));
const openConnectionsModal = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/connectionModalEvents', () => ({
  openConnectionsModal,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useConfigQuery: () => state.query,
  useConfigProvenanceQuery: () => ({ data: state.provenance }),
  useUpdateConfigMutation: () => state.update,
  useConfirmLanListenerNetworkMutation: () => state.confirm,
}));

import { NearbyDiscovery } from '../NearbyDiscovery';

const NAME = 'Let nearby devices find Studio Mac';

beforeEach(() => {
  vi.clearAllMocks();
  state.query.isPending = false;
  state.provenance = {};
  state.confirm.isError = false;
  state.confirm.error = undefined;
});

it('names the Station, shows saved opt-in apart from loopback-only status, and sends only the intended setting', () => {
  render(<NearbyDiscovery stationName="Studio Mac" />);
  const toggle = screen.getByRole('switch', { name: NAME });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('status').textContent).toContain(
    'Configure a LAN listener.',
  );
  expect(screen.getByText(/same Wi-Fi see it in their list/)).toBeTruthy();
  // A listener reachable on the LAN shares no tailnet address.
  expect(screen.queryByText(/tailnet address/)).toBeNull();
  fireEvent.click(toggle);
  expect(state.update.mutate).toHaveBeenCalledWith({
    lanDiscoveryEnabled: false,
  });
});

it('keeps discovery disabled while reading the host status', () => {
  state.query.isPending = true;
  render(<NearbyDiscovery stationName="Studio Mac" />);
  expect(
    screen.getByRole('status', { name: 'Reading discovery status' }),
  ).toBeTruthy();
  expect(screen.getByRole('switch', { name: NAME })).toHaveProperty(
    'disabled',
    true,
  );
  expect(state.update.mutate).not.toHaveBeenCalled();
});

it('#4517: a managed lock disables the toggle and names the organization', () => {
  state.provenance = {
    lanDiscoveryEnabled: {
      source: 'managed',
      locked: true,
      organization: 'Acme',
      supportUrl: 'https://help.example/station',
    },
  };
  render(<NearbyDiscovery stationName="Studio Mac" />);
  const toggle = screen.getByRole('switch', { name: NAME });
  expect(toggle).toHaveProperty('disabled', true);
  expect(screen.getByText('Managed by Acme')).toBeTruthy();
  expect(
    screen.getByRole('link', { name: 'Get help' }).closest('button'),
  ).toBeNull();
  fireEvent.click(toggle);
  expect(state.update.mutate).not.toHaveBeenCalled();
});

it('says nothing about its status when it is Off, or On and found', () => {
  const { unmount } = render(<NearbyDiscovery stationName="Studio Mac" />);
  unmount();
  state.query.data = {
    lanDiscoveryEnabled: false,
    lanDiscoveryStatus: { state: 'disabled', message: 'Discovery is off.' },
  } as never;
  const off = render(<NearbyDiscovery stationName="Studio Mac" />);
  expect(screen.queryByRole('status')).toBeNull();
  off.unmount();
  state.query.data = {
    lanDiscoveryEnabled: true,
    lanDiscoveryStatus: {
      state: 'published',
      message: 'Visible on the local network.',
      serviceName: 'Studio',
      addresses: ['192.0.2.4'],
      port: 3141,
    },
  } as never;
  render(<NearbyDiscovery stationName="Studio Mac" />);
  expect(screen.queryByRole('status')).toBeNull();
});

it('says a computer that only accepts local connections can’t be reached directly, On or Off, and offers Connect a device', () => {
  for (const lanDiscoveryEnabled of [false, true]) {
    state.query.data = {
      lanDiscoveryEnabled,
      lanDiscoveryStatus: lanDiscoveryEnabled
        ? {
            state: 'loopback-only',
            message: 'Server sentence.',
            localOnly: true,
          }
        : { state: 'disabled', message: 'Discovery is off.', localOnly: true },
    } as never;
    const view = render(<NearbyDiscovery stationName="Studio Mac" />);
    expect(screen.getByRole('status').textContent).toBe(
      'This computer only accepts local connections, so nearby devices can’t reach it directly.',
    );
    // Its consent wording names what turning it on may share, and where.
    expect(
      screen.getByText(
        /may share the tailnet address of this computer with the local network, on any Wi-Fi it joins\./,
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Connect a device' }));
    expect(openConnectionsModal).toHaveBeenLastCalledWith({
      mode: 'pair-host',
    });
    view.unmount();
  }
  expect(openConnectionsModal).toHaveBeenCalledTimes(2);
});

it('names the HTTPS app address nearby devices are pointed to', () => {
  state.query.data = {
    lanDiscoveryEnabled: true,
    lanDiscoveryStatus: {
      state: 'published-app-origin',
      message: 'Server sentence.',
      appOrigin: 'https://studio.example.ts.net:8460',
      localOnly: true,
      serviceName: 'Studio',
      addresses: ['192.0.2.4'],
      port: 8460,
    },
  } as never;
  render(<NearbyDiscovery stationName="Studio Mac" />);
  expect(screen.getByRole('status').textContent).toBe(
    'Nearby devices are pointed to https://studio.example.ts.net:8460 (they must be on your tailnet).',
  );
  expect(screen.queryByRole('button', { name: 'Connect a device' })).toBeNull();
});

const WIFI = 'Accept connections from this Wi-Fi';

it('#6048: without the Wi-Fi connections preview the page offers no Wi-Fi switch', () => {
  state.query.data = {
    lanDiscoveryEnabled: false,
    lanDiscoveryStatus: {
      state: 'disabled',
      message: 'Discovery is off.',
      localOnly: true,
    },
  } as never;
  render(<NearbyDiscovery stationName="Studio Mac" />);
  expect(screen.queryByRole('switch', { name: WIFI })).toBeNull();
  expect(screen.getAllByRole('switch')).toHaveLength(1);
});

it('#6048: a local-only host offers the Wi-Fi switch first, with its consequence, and sends only that setting', () => {
  state.query.data = {
    lanDiscoveryEnabled: false,
    lanListenerEnabled: false,
    lanDiscoveryStatus: {
      state: 'disabled',
      message: 'Discovery is off.',
      localOnly: true,
    },
    lanListenerStatus: {
      state: 'disabled',
      message: 'Only this computer can connect.',
    },
  } as never;
  render(<NearbyDiscovery stationName="Studio Mac" />);
  const switches = screen.getAllByRole('switch');
  expect(switches.map((s) => s.getAttribute('aria-label'))).toEqual([
    WIFI,
    NAME,
  ]);
  expect(switches[0]?.getAttribute('aria-checked')).toBe('false');
  expect(
    screen.getByText(
      'Devices on the same network can reach this Station over unencrypted HTTP. Connecting still needs a code or your approval.',
    ),
  ).toBeTruthy();
  // Off, the listener is the whole story: still local-only.
  expect(screen.getByRole('status').textContent).toBe(
    'This computer only accepts local connections, so nearby devices can’t reach it directly.',
  );
  fireEvent.click(switches[0] as HTMLElement);
  expect(state.update.mutate).toHaveBeenCalledWith({
    lanListenerEnabled: true,
  });
});

it('#6048: listening on the Wi-Fi, it says where and over what, and discovery describes the local network', () => {
  state.query.data = {
    lanDiscoveryEnabled: true,
    lanListenerEnabled: true,
    lanDiscoveryStatus: {
      state: 'published',
      message: 'Advertising on this local network.',
      serviceName: 'Studio',
      addresses: ['192.0.2.4'],
      port: 3141,
      localOnly: false,
    },
    lanListenerStatus: {
      state: 'listening',
      message:
        'Devices on this network can connect over unencrypted HTTP at 192.0.2.4:3141.',
      addresses: ['192.0.2.4'],
      port: 3141,
    },
  } as never;
  render(<NearbyDiscovery stationName="Studio Mac" />);
  expect(
    screen.getByRole('switch', { name: WIFI }).getAttribute('aria-checked'),
  ).toBe('true');
  expect(screen.getAllByRole('status').map((s) => s.textContent)).toEqual([
    'Devices on this network can connect over unencrypted HTTP at 192.0.2.4:3141.',
  ]);
  expect(screen.getByText(/same Wi-Fi see it in their list/)).toBeTruthy();
  expect(screen.queryByText(/tailnet address/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Connect a device' })).toBeNull();
});

it('#6048: a host already reachable on the network offers no Wi-Fi switch', () => {
  state.query.data = {
    lanDiscoveryEnabled: false,
    lanListenerEnabled: false,
    lanDiscoveryStatus: { state: 'disabled', message: 'Discovery is off.' },
    lanListenerStatus: {
      state: 'not-needed',
      message: 'This Station already accepts connections from the network.',
    },
  } as never;
  render(<NearbyDiscovery stationName="Studio Mac" />);
  expect(screen.queryByRole('switch', { name: WIFI })).toBeNull();
});

it('#6048: the managed policy disables the Wi-Fi switch and says why', () => {
  state.query.data = {
    lanDiscoveryEnabled: false,
    lanListenerEnabled: false,
    lanDiscoveryStatus: {
      state: 'disabled',
      message: "Acme's policy manages remote access.",
      localOnly: true,
    },
    lanListenerStatus: {
      state: 'disabled',
      message: "Acme's policy manages remote access.",
      managedPolicy: true,
    },
  } as never;
  render(<NearbyDiscovery stationName="Studio Mac" />);
  const toggle = screen.getByRole('switch', { name: WIFI });
  expect(toggle).toHaveProperty('disabled', true);
  expect(
    screen
      .getAllByRole('status')
      .some((s) => s.textContent === "Acme's policy manages remote access."),
  ).toBe(true);
  fireEvent.click(toggle);
  expect(state.update.mutate).not.toHaveBeenCalled();
});

it('#6048: on another network the listener says it is paused and offers Use this network, which sends only that confirmation', () => {
  state.query.data = {
    lanDiscoveryEnabled: false,
    lanListenerEnabled: true,
    lanDiscoveryStatus: {
      state: 'disabled',
      message: 'Discovery is off.',
      localOnly: true,
    },
    lanListenerStatus: {
      state: 'paused',
      message: 'Paused: this computer is on a different network.',
    },
  } as never;
  render(<NearbyDiscovery stationName="Studio Mac" />);
  expect(
    screen.getByRole('switch', { name: WIFI }).getAttribute('aria-checked'),
  ).toBe('true');
  expect(
    screen
      .getAllByRole('status')
      .some(
        (s) =>
          s.textContent === 'Paused: this computer is on a different network.',
      ),
  ).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Use this network' }));
  expect(state.confirm.mutate).toHaveBeenCalledOnce();
  expect(state.update.mutate).not.toHaveBeenCalled();
});

it('#6048: a refused Use this network says why, and listening offers no confirmation', () => {
  state.query.data = {
    lanDiscoveryEnabled: false,
    lanListenerEnabled: true,
    lanDiscoveryStatus: { state: 'disabled', message: 'Discovery is off.' },
    lanListenerStatus: {
      state: 'paused',
      message: 'Paused: this computer is on a different network.',
    },
  } as never;
  state.confirm.isError = true;
  state.confirm.error = Object.assign(
    new Error(
      'Only this Station’s local operator can let devices on this Wi-Fi connect.',
    ),
    { status: 403 },
  );
  const { unmount } = render(<NearbyDiscovery stationName="Studio Mac" />);
  expect(screen.getByRole('alert').textContent).toContain(
    'Only this Station’s local operator can let devices on this Wi-Fi connect.',
  );
  unmount();
  state.confirm.isError = false;
  state.query.data = {
    ...(state.query.data as object),
    lanListenerStatus: {
      state: 'listening',
      message:
        'Devices on this network can connect over unencrypted HTTP at 192.0.2.4:3141.',
      addresses: ['192.0.2.4'],
      port: 3141,
    },
  } as never;
  render(<NearbyDiscovery stationName="Studio Mac" />);
  expect(screen.queryByRole('button', { name: 'Use this network' })).toBeNull();
});
