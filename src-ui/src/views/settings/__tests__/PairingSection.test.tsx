/** @vitest-environment jsdom */

import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { consumePendingConnectionsModal } from '../../../lib/connectionModalEvents';

vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));

let nativePhone = false;
vi.mock('../../../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ isMobile: nativePhone, isTauri: nativePhone }),
}));

// #4519: the connected Station's managed policy status, as the SDK query
// returns it; the real hook derives the refusal from it.
let managedClients: Array<'desktop' | 'local-browser' | 'remote'> | undefined;
let supportUrl: string | null = null;
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://127.0.0.1:43141' }),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useManagedPolicyStatusQuery: () => ({
    data: managedClients
      ? {
          state: 'loaded',
          summary: {
            organization: 'Acme',
            supportUrl,
            lockedSettings: [],
            limits: { clients: managedClients },
          },
        }
      : { state: 'none' },
  }),
}));

vi.mock('../OwnAccessTokensPanel', () => ({
  OwnAccessTokensPanel: () => <div data-testid="own-access-tokens" />,
}));

import { PairingSection } from '../PairingSection';

describe('Settings device pairing', () => {
  beforeEach(() => {
    consumePendingConnectionsModal();
    nativePhone = false;
    managedClients = undefined;
    supportUrl = null;
  });

  test('points at the Station page instead of offering to pair a device here', () => {
    render(<PairingSection />);
    // Pairing, people and other Stations are on the Station page now.
    expect(screen.queryByRole('button', { name: '+ Pair device' })).toBeNull();
    expect(screen.queryByText(/Invite a phone/)).toBeNull();
    expect(
      screen.queryByRole('switch', { name: /mobile pairing/i }),
    ).toBeNull();
    const row = document.getElementById('station-page') as HTMLElement;
    expect(row.getAttribute('data-catalog-id')).toBe('station-page');
    expect(within(row).getByText('Station')).toBeTruthy();
    expect(
      within(row).getByText(
        'Devices with access, people and other Stations are on the Station page.',
      ),
    ).toBeTruthy();
    const link = within(row).getByRole('link', {
      name: 'Open the Station page',
    });
    expect(link.getAttribute('href')).toBe('/station');
  });

  test('a person’s own access tokens sit in the Pairing section', () => {
    render(<PairingSection />);
    expect(screen.getByTestId('own-access-tokens')).toBeTruthy();
  });

  test('a native phone opens the joining-device scan flow rather than promising a host invitation', () => {
    nativePhone = true;
    render(<PairingSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect phone' }));
    expect(consumePendingConnectionsModal()).toEqual({ mode: 'pair-device' });
    expect(screen.queryByRole('button', { name: '+ Pair device' })).toBeNull();
  });

  test('#4519: a managed policy without remote clients hides nearby discovery and says why', () => {
    managedClients = ['desktop', 'local-browser'];
    render(<PairingSection />);
    expect(consumePendingConnectionsModal()).toBeNull();
    expect(document.getElementById('lan-discovery')).toBeNull();
    expect(
      screen.getByText(
        "Acme's policy manages remote access: only this computer can connect to Station. Contact your administrator for help.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Get help' })).toBeNull();
  });

  test('#4519: the policy support URL is a "Get help" link, not text', () => {
    managedClients = ['desktop', 'local-browser'];
    supportUrl = 'https://help.acme.example/station';
    render(<PairingSection />);
    const link = screen.getByRole('link', { name: 'Get help' });
    expect(link.getAttribute('href')).toBe(supportUrl);
    expect(document.body.textContent).not.toContain(`visit ${supportUrl}`);
  });

  test('#4519: a policy that lists remote clients leaves pairing alone', () => {
    managedClients = ['desktop', 'local-browser', 'remote'];
    render(<PairingSection />);
    expect(screen.queryByText(/policy manages remote access/)).toBeNull();
    // Nearby discovery moved to the Station page; Settings keeps the way there.
    const row = document.getElementById('lan-discovery') as HTMLElement;
    expect(
      within(row).getByText('Let nearby devices find this Station'),
    ).toBeTruthy();
    expect(
      within(row)
        .getByRole('link', { name: 'Open Devices with access' })
        .getAttribute('href'),
    ).toBe('/station/devices');
    expect(within(row).queryByRole('switch')).toBeNull();
  });

  test('#4519: a phone joining another Station is not affected by that Station’s own policy read', () => {
    nativePhone = true;
    managedClients = ['desktop', 'local-browser'];
    render(<PairingSection />);
    expect(
      (
        screen.getByRole('button', {
          name: 'Connect phone',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(screen.queryByText(/policy manages remote access/)).toBeNull();
  });
});
