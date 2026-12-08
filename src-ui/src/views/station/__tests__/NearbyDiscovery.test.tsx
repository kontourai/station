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
  provenance: {} as Record<string, unknown>,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useConfigQuery: () => state.query,
  useConfigProvenanceQuery: () => ({ data: state.provenance }),
  useUpdateConfigMutation: () => state.update,
}));

import { NearbyDiscovery } from '../NearbyDiscovery';

const NAME = 'Let nearby devices find Studio Mac';

beforeEach(() => {
  vi.clearAllMocks();
  state.query.isPending = false;
  state.provenance = {};
});

it('names the Station, shows saved opt-in apart from loopback-only status, and sends only the intended setting', () => {
  render(<NearbyDiscovery stationName="Studio Mac" />);
  const toggle = screen.getByRole('switch', { name: NAME });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('status').textContent).toContain(
    'Configure a LAN listener.',
  );
  expect(screen.getByText(/same Wi-Fi see it in their list/)).toBeTruthy();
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
