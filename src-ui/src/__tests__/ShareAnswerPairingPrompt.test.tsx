/** @vitest-environment jsdom */
import {
  clearPendingExchange,
  loadPendingExchange,
} from '@kontourai/station-connect';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * archive#1423. The reviewer's ruling, as tests: do the pairing REQUEST
 * inline, never the confirm, and say what the grant actually is.
 *
 * The continuity flow ends in `DEFAULT_GRANT_PAIRING_SCOPE` — full authority
 * over the Station, `access:manage` included — so the host-side approve step
 * follows a public access request and never creates protected-route authority
 * from a loopback position.
 * Auto-confirming here would functionally reopen.
 */

const requestCurrentStationAccess = vi.fn();
const navigate = vi.fn();

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({
    activeConnection: {
      id: 'station-connection',
      url: 'http://station.test:3141',
      name: 'Station',
    },
  }),
  requestCurrentStationAccess: (input: unknown) =>
    requestCurrentStationAccess(input),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test:3141' }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate }),
}));

const { ShareAnswerPairingPrompt } = await import(
  '../components/chat/ShareAnswerPairingPrompt'
);

beforeEach(() => {
  requestCurrentStationAccess.mockReset();
  clearPendingExchange('http://station.test:3141', 'direct');
  requestCurrentStationAccess.mockResolvedValue({
    environmentId: 'station-identity',
    requestId: 'r1',
    offerId: 'offer-id',
    proof: 'request-proof',
    expiresAt: Date.now() + 60_000,
    deviceName: 'This browser',
    matchNumber: '482913',
  });
  navigate.mockReset();
});

describe('ShareAnswerPairingPrompt', () => {
  it('says the grant is full Station access, not a sharing permission', () => {
    const { container } = render(<ShareAnswerPairingPrompt />);
    const text = container.textContent ?? '';

    expect(text).toContain('full access to this Station');
    expect(text).toContain('managing devices');
    expect(text).toContain('opening terminals');
  });

  it('sends only the REQUEST, and never confirms it', async () => {
    render(<ShareAnswerPairingPrompt />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Request pairing for this browser' }),
    );

    expect(requestCurrentStationAccess).toHaveBeenCalledWith({
      endpoint: 'http://station.test:3141',
      deviceName: 'This browser',
    });
    const number = await screen.findByText('482 913');
    const status = screen.getByRole('status');
    expect(status.textContent).toBe(
      'Requested. Approve this browser in Devices with access, then share again.',
    );
    expect(within(status).queryByText('482 913')).toBeNull();
    expect(
      screen.getByText('Whoever approves types this number.'),
    ).toBeTruthy();
    const openDevices = screen.getByRole('button', {
      name: 'Open Devices with access',
    });
    expect(
      status.compareDocumentPosition(number) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      number.compareDocumentPosition(openDevices) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      loadPendingExchange('http://station.test:3141', 'direct'),
    ).toMatchObject({
      requestId: 'r1',
      targetConnectionId: 'station-connection',
      matchNumber: '482913',
    });
    expect(screen.queryByText(/request-proof/)).toBeNull();
  });

  it('points at the surface where the operator approves it themselves', async () => {
    render(<ShareAnswerPairingPrompt />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Request pairing for this browser' }),
    );

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Open Devices with access',
      }),
    );
    expect(navigate).toHaveBeenCalledWith('/station/devices');
  });

  it('reports a failed request rather than implying the browser is now paired', async () => {
    requestCurrentStationAccess.mockRejectedValue(
      new Error('origin_forbidden'),
    );
    render(<ShareAnswerPairingPrompt />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Request pairing for this browser' }),
    );

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText(/Request sent/)).toBeNull();
  });
});
