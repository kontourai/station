// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  devices: [] as unknown[],
  people: [] as unknown[],
  fetch: vi.fn(),
  isMobile: false,
}));

vi.mock('@kontourai/station-sdk', () => ({
  usePairedDevicesQuery: () => ({
    data: state.devices,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useStationPeopleQuery: () => ({ data: state.people }),
  authenticatedFetch: (...args: unknown[]) => state.fetch(...args),
  useConfirmDevicePairingRequestMutation: () => ({ mutate: vi.fn() }),
  useDenyDevicePairingRequestMutation: () => ({ mutate: vi.fn() }),
  StationStepUpRequiredError: class extends Error {},
  DevicePairingRequestActionError: class extends Error {},
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://studio.example.test:3141' }),
}));
vi.mock('../../../hooks/useIsMobile', () => ({
  useIsMobile: () => state.isMobile,
}));
vi.mock('../../../hooks/useAttentionInbox', () => ({
  useAttentionInbox: () => ({ items: [] }),
}));
vi.mock('../../../components/page-frame', () => ({
  PageFrameActions: ({ children }: { children: React.ReactNode }) => children,
}));

import { PAIRING_SCOPE_PRESETS } from '@kontourai/station-contracts/environment-security';
import { StationDevices } from '../StationDevices';

const READ_ONLY = PAIRING_SCOPE_PRESETS['read-only'].join(' ');
const STANDARD = PAIRING_SCOPE_PRESETS.standard.join(' ');

function device(overrides: Record<string, unknown>) {
  return {
    id: 'd1',
    name: 'Windows · Chrome',
    scope: STANDARD,
    kind: 'device',
    createdAt: Date.now() - 86_400_000,
    activityTracking: 'tracked-since-issued',
    lastSeenFrom: null,
    usageCount: 3,
    lastActiveDay: null,
    lastUsedAt: Date.now() - 5 * 60_000,
    revokedAt: null,
    ...overrides,
  };
}

function person(group: 'admin' | 'member', deviceId = 'd1') {
  return {
    principalId: 'p1',
    displayName: 'Sam',
    group,
    assigned: true,
    tokens: [],
    canHoldTokens: false,
    devices: [
      { id: deviceId, name: 'x', scope: STANDARD, effectiveScope: STANDARD },
    ],
  };
}

function renderDevices() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <StationDevices />
    </QueryClientProvider>,
  );
}

const ok = (body: unknown = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

beforeEach(() => {
  vi.clearAllMocks();
  state.isMobile = false;
  state.devices = [
    device({}),
    device({
      id: 'd2',
      name: 'Phone · Safari',
      scope: READ_ONLY,
      lastUsedAt: Date.now() - 3 * 86_400_000,
    }),
  ];
  state.people = [];
});

afterEach(() => vi.useRealTimers());

describe('Devices with access', () => {
  it('lists each device by its readable name with its person, last use and access', () => {
    state.people = [person('member', 'd2')];
    renderDevices();
    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row');
    // Header, two devices.
    expect(rows).toHaveLength(3);
    expect(within(rows[1]!).getByText('Windows · Chrome')).toBeTruthy();
    expect(within(rows[1]!).getByText('You')).toBeTruthy();
    expect(within(rows[2]!).getByText('Phone · Safari')).toBeTruthy();
    expect(within(rows[2]!).getByText('Sam')).toBeTruthy();
    expect(within(rows[2]!).getByText('Read-only')).toBeTruthy();
    expect(within(rows[1]!).getByText('Standard')).toBeTruthy();
  });

  it('stacks the same facts as cards on a phone', () => {
    state.isMobile = true;
    renderDevices();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getAllByText('Last used')).toHaveLength(2);
    expect(screen.getByText('Windows · Chrome')).toBeTruthy();
  });

  it('never lists a revoked device as one with access', () => {
    state.devices = [
      ...state.devices,
      device({ id: 'd3', name: 'Old laptop', revokedAt: Date.now() }),
    ];
    // The page reads through `useDevicesWithAccess`, which drops revoked records.
    renderDevices();
    expect(screen.queryByText('Old laptop')).toBeNull();
  });

  describe('every change goes to the existing route and waits for the passkey step-up', () => {
    it('renames through POST /name and applies nothing until the step-up is approved', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      state.fetch
        // The rename itself: the Station asks for a passkey first.
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              status: 'step_up_required',
              transaction: {
                id: 'tx1',
                reviewUrl: 'https://studio.example.test/review/tx1',
                expiresAt: Date.now() + 60_000,
              },
            }),
            { status: 202 },
          ),
        )
        // The transaction is still pending, then approved.
        .mockResolvedValueOnce(ok({ status: 'pending' }))
        .mockResolvedValueOnce(ok({ status: 'approved', effect: {} }));
      renderDevices();
      fireEvent.click(
        screen.getByRole('button', { name: 'Rename Windows · Chrome' }),
      );
      const input = screen.getByLabelText('New name for Windows · Chrome');
      fireEvent.change(input, { target: { value: 'Work laptop' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      // The rename request went to the name route with the new name only.
      await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
      const [url, init] = state.fetch.mock.calls[0]!;
      expect(url).toBe(
        'https://studio.example.test:3141/api/pairing/devices/d1/name',
      );
      expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
      expect(JSON.parse(init.body)).toEqual({ name: 'Work laptop' });

      // "Confirm it's you" is offered, with the Station's own confirmation link.
      const dialog = await screen.findByRole('dialog', {
        name: 'Confirm it’s you',
      });
      expect(
        within(dialog)
          .getByRole('link', { name: 'Open the confirmation' })
          .getAttribute('href'),
      ).toBe('https://studio.example.test/review/tx1');

      // Only after the Station reports it approved does the page finish.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_600);
      });
      expect(state.fetch).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('alert')).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_600);
      });
      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', { name: 'Confirm it’s you' }),
        ).toBeNull(),
      );
      expect(state.fetch).toHaveBeenCalledTimes(3);
      expect(String(state.fetch.mock.calls[1]![0])).toContain(
        '/api/pairing/device-access-transactions/tx1',
      );
    });

    it('says nothing was applied when the passkey check is denied', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      state.fetch
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              status: 'step_up_required',
              transaction: {
                id: 'tx2',
                reviewUrl: 'https://studio.example.test/review/tx2',
                expiresAt: Date.now() + 60_000,
              },
            }),
            { status: 202 },
          ),
        )
        .mockResolvedValueOnce(ok({ status: 'denied' }));
      renderDevices();
      fireEvent.click(
        screen.getByRole('button', { name: 'Rename Windows · Chrome' }),
      );
      fireEvent.change(screen.getByLabelText('New name for Windows · Chrome'), {
        target: { value: 'Work laptop' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_600);
      });
      expect((await screen.findByRole('alert')).textContent).toContain(
        'Nothing was applied',
      );
    });

    it('refuses a confirmation link that is not on the Station’s own host', async () => {
      state.fetch.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: 'step_up_required',
            transaction: {
              id: 'tx3',
              reviewUrl: 'https://evil.example.net/review/tx3',
              expiresAt: Date.now() + 60_000,
            },
          }),
          { status: 202 },
        ),
      );
      renderDevices();
      fireEvent.click(
        screen.getByRole('button', { name: 'Rename Windows · Chrome' }),
      );
      fireEvent.change(screen.getByLabelText('New name for Windows · Chrome'), {
        target: { value: 'Work laptop' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect((await screen.findByRole('alert')).textContent).toContain(
        'invalid confirmation',
      );
      expect(
        screen.queryByRole('dialog', { name: 'Confirm it’s you' }),
      ).toBeNull();
    });

    it('saves access through POST /scope with the scope it was opened against', async () => {
      state.fetch.mockResolvedValueOnce(ok({}));
      renderDevices();
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Change access for Windows · Chrome',
        }),
      );
      fireEvent.click(screen.getByRole('radio', { name: /Read-only/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save access' }));
      await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
      const [url, init] = state.fetch.mock.calls[0]!;
      expect(url).toBe(
        'https://studio.example.test:3141/api/pairing/devices/d1/scope',
      );
      expect(JSON.parse(init.body)).toEqual({
        scope: [...PAIRING_SCOPE_PRESETS['read-only']],
        expectedScope: STANDARD,
      });
    });

    it('removes through the existing revoke route, only after a confirmation', async () => {
      state.fetch.mockResolvedValueOnce(ok({}));
      renderDevices();
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Change access for Windows · Chrome',
        }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Remove device' }));
      // Nothing is sent until the person confirms.
      expect(state.fetch).not.toHaveBeenCalled();
      const confirm = await screen.findByRole('alertdialog');
      fireEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));
      await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
      const [url, init] = state.fetch.mock.calls[0]!;
      expect(url).toBe(
        'https://studio.example.test:3141/api/pairing/devices/d1',
      );
      expect(init).toMatchObject({ method: 'DELETE' });
    });

    it('shows the Station’s refusal for a caller without device administration', async () => {
      state.fetch.mockResolvedValueOnce(new Response('{}', { status: 403 }));
      renderDevices();
      fireEvent.click(
        screen.getByRole('button', { name: 'Rename Windows · Chrome' }),
      );
      fireEvent.change(screen.getByLabelText('New name for Windows · Chrome'), {
        target: { value: 'Work laptop' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect((await screen.findByRole('alert')).textContent).toContain(
        'Only the Station operator can grant',
      );
    });
  });

  describe('access is capped by the person’s role', () => {
    it('says when a role holds a device below what it was granted', () => {
      state.devices = [device({ scope: STANDARD })];
      state.people = [
        {
          ...person('member'),
          devices: [
            {
              id: 'd1',
              name: 'x',
              scope: STANDARD,
              effectiveScope: READ_ONLY,
            },
          ],
        },
      ];
      renderDevices();
      expect(
        screen.getByText(/Member role caps this device to Read-only/),
      ).toBeTruthy();
    });

    it('offers Participate only to a browser signed in to an account', () => {
      renderDevices();
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Change access for Windows · Chrome',
        }),
      );
      const participate = screen.getByRole('radio', {
        name: /Participate in shared Projects/,
      });
      expect(participate).toHaveProperty('disabled', true);
      expect(
        screen.getByText('Only for a browser signed in to an account.'),
      ).toBeTruthy();
    });
  });
});
