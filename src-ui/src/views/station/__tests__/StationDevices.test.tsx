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
  devicesError: null as Error | null,
  retryDevices: vi.fn(),
  removed: vi.fn(),
  current: true,
  people: [] as unknown[],
  peopleReadable: true,
  peopleRead: { isLoading: false, failureCount: 0 },
  attentionRead: { isLoading: false, failureCount: 0 },
  thisDeviceId: undefined as string | undefined,
  authorityKey: 'a',
  fetch: vi.fn(),
  isMobile: false,
  hostLocal: true,
  preview: false,
  managedLimit: undefined as unknown,
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  StationHttpError: (
    await importOriginal<typeof import('@kontourai/station-sdk')>()
  ).StationHttpError,
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'conversation-mcp', enabled: state.preview }],
  }),
  useAttentionQuery: () => ({
    ...state.attentionRead,
    data: state.attentionRead.isLoading
      ? undefined
      : { items: [], pendingCount: 0 },
  }),
  usePairedDevicesQuery: () => ({
    data: state.devices,
    isPending: false,
    isError: !!state.devicesError,
    error: state.devicesError,
    refetch: state.retryDevices,
  }),
  useStationPeopleQuery: () => ({
    ...state.peopleRead,
    data: state.peopleReadable ? state.people : undefined,
  }),
  authenticatedFetch: (...args: unknown[]) => state.fetch(...args),
  useConfirmDevicePairingRequestMutation: () => ({
    mutate: vi.fn(),
    reset: vi.fn(),
  }),
  useDenyDevicePairingRequestMutation: () => ({
    mutate: vi.fn(),
    reset: vi.fn(),
  }),
  StationStepUpRequiredError: class extends Error {},
  DevicePairingRequestActionError: class extends Error {},
}));
vi.mock('@kontourai/station-sdk/authority-observation', () => ({
  getAuthorityObservation: async () => ({
    grant: state.thisDeviceId
      ? { kind: 'device', deviceId: state.thisDeviceId, grantedScopes: [] }
      : { kind: 'operator' },
  }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://studio.example.test:3141' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://studio.example.test:3141',
    authorityKey: state.authorityKey,
    isCurrent: () => state.current,
  }),
}));
vi.mock('../../../hooks/useActiveStationName', () => ({
  useThisStationName: () => 'Studio Mac',
}));
vi.mock('../../../hooks/useIsMobile', () => ({
  useIsMobile: () => state.isMobile,
}));
vi.mock('../../../components/page-frame', () => ({
  PageFrameActions: ({ children }: { children: React.ReactNode }) => children,
}));

// Each has its own tests; here they are markers, so these stay about the devices
// table and still prove the page mounts them, in order, below it.
vi.mock('../AllowedAddresses', () => ({
  AllowedAddresses: ({ stationName }: { stationName: string }) => (
    <div data-testid="allowed-addresses">{stationName}</div>
  ),
}));
vi.mock('../NearbyDiscovery', () => ({
  NearbyDiscovery: ({ stationName }: { stationName: string }) => (
    <div data-testid="nearby-discovery">{stationName}</div>
  ),
}));
vi.mock('../../../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ isMobile: false, isTauri: false }),
}));
vi.mock('../../../platform/client-origin-surface', () => ({
  hasLocalStationForProfile: () => state.hostLocal,
}));
vi.mock('../../../hooks/useManagedRemoteClientsRefusal', () => ({
  useManagedRemoteClientsLimit: () => state.managedLimit,
}));

import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  PAIRING_SCOPE_PRESETS,
} from '@kontourai/station-contracts/environment-security';
import { PAIRING_LABELS } from '@kontourai/station-contracts/pairing-copy';
import { StationHttpError } from '@kontourai/station-sdk';
import { BrowserSessionRemoved } from '../../../contexts/BrowserSessionContext';
import { consumePendingConnectionsModal } from '../../../lib/connectionModalEvents';
import { StationDevices } from '../StationDevices';

const READ_ONLY = PAIRING_SCOPE_PRESETS['read-only'].join(' ');
const STANDARD = PAIRING_SCOPE_PRESETS.standard.join(' ');

function device(overrides: Record<string, unknown>) {
  return {
    id: 'd1',
    name: 'Windows · Chrome',
    scope: STANDARD,
    kind: 'device',
    createdAt: new Date(2026, 10, 18, 12).getTime(),
    activityTracking: 'tracked-since-issued',
    lastSeenFrom: null,
    usageCount: 3,
    lastActiveDay: null,
    lastUsedAt: Date.now() - 5 * 60_000,
    revokedAt: null,
    // What the Station says of this reader: it may name this device.
    viewerCanRename: true,
    ...overrides,
  };
}

function person(group: 'admin' | 'member', deviceId = 'd1', scope = STANDARD) {
  return {
    principalId: 'p1',
    displayName: 'Sam',
    group,
    assigned: true,
    tokens: [],
    canHoldTokens: false,
    devices: [{ id: deviceId, name: 'x', scope, effectiveScope: scope }],
  };
}

function renderDevices() {
  const client = new QueryClient();
  const page = () => (
    <QueryClientProvider client={client}>
      <BrowserSessionRemoved.Provider value={state.removed}>
        <StationDevices />
      </BrowserSessionRemoved.Provider>
    </QueryClientProvider>
  );
  const { rerender, unmount } = render(page());
  return { refresh: () => rerender(page()), unmount };
}

const ok = (body: unknown = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
const refused = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const stepUp = (id: string) =>
  new Response(
    JSON.stringify({
      status: 'step_up_required',
      transaction: {
        id,
        reviewUrl: `https://studio.example.test/review/${id}`,
        expiresAt: Date.now() + 60_000,
      },
    }),
    { status: 202 },
  );

/** Rename is one of the rows behind "⋯"; on a phone Change and Remove are too. */
function fromMenu(name: string, row: string) {
  fireEvent.click(screen.getByRole('button', { name: `More for ${name}` }));
  fireEvent.click(screen.getByRole('menuitem', { name: row }));
}

function openAccess(name: string) {
  if (state.isMobile) fromMenu(name, 'Change what it may do');
  else
    fireEvent.click(
      screen.getByRole('button', { name: `Change what ${name} may do` }),
    );
}

function startRename(name: string, to: string) {
  fromMenu(name, 'Rename');
  fireEvent.change(screen.getByLabelText(`New name for ${name}`), {
    target: { value: to },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  state.fetch.mockReset();
  state.devicesError = null;
  state.isMobile = false;
  state.authorityKey = 'a';
  state.current = true;
  state.hostLocal = true;
  state.preview = false;
  state.managedLimit = undefined;
  state.peopleReadable = true;
  state.thisDeviceId = undefined;
  state.devices = [
    device({}),
    device({
      id: 'd2',
      name: 'Phone · Safari',
      scope: READ_ONLY,
      createdAt: new Date(2026, 9, 3, 12).getTime(),
      lastUsedAt: Date.now() - 3 * 86_400_000,
    }),
  ];
  state.people = [];
  state.peopleRead = { isLoading: false, failureCount: 0 };
  state.attentionRead = { isLoading: false, failureCount: 0 };
});

afterEach(() => vi.useRealTimers());

describe('Your devices', () => {
  it('keeps allowed addresses visible without suggesting a retry or access edits for a refused device list', () => {
    state.isMobile = true;
    state.devicesError = new StationHttpError(403, 'Forbidden');
    renderDevices();
    expect(screen.getByText('Device list restricted')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByText(/confirm the access change/i)).toBeNull();
    expect(screen.queryByText('Windows · Chrome')).toBeNull();
    expect(screen.getByTestId('allowed-addresses')).toBeTruthy();
  });

  it('lets a temporary inventory failure be retried without blaming permissions', () => {
    state.devicesError = new StationHttpError(503, 'Unavailable');
    renderDevices();
    expect(screen.queryByText(/Manage device access/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(state.retryDevices).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    'opens host pairing from Add (mobile %s)',
    (isMobile) => {
      state.isMobile = isMobile;
      consumePendingConnectionsModal();
      renderDevices();
      const connect = screen.getByRole('button', {
        name: PAIRING_LABELS.connectDevice,
      });
      expect(connect.textContent).toBe('Add');
      fireEvent.click(connect);
      expect(consumePendingConnectionsModal()).toMatchObject({
        mode: 'pair-host',
      });
    },
  );

  it.each([false, true])(
    'keeps the account visible and edits one device field at a time (mobile %s)',
    (isMobile) => {
      state.isMobile = isMobile;
      state.devices = [
        device({ principalBinding: { kind: 'account', displayName: 'Sam' } }),
      ];
      renderDevices();
      const more = { name: 'More for Windows · Chrome' };
      fromMenu('Windows · Chrome', 'Rename');
      const draft = screen.getByRole('textbox', {
        name: 'New name for Windows · Chrome',
      });
      expect(document.activeElement).toBe(draft);
      expect(screen.getByText('Account: Sam')).toBeTruthy();
      expect(screen.queryByRole('button', more)).toBeNull();
      fireEvent.change(draft, { target: { value: 'Discard me' } });
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(document.activeElement).toBe(screen.getByRole('button', more));
      fromMenu('Windows · Chrome', 'Rename');
      expect(screen.getByRole('textbox')).toHaveProperty(
        'value',
        'Windows · Chrome',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      openAccess('Windows · Chrome');
      expect(screen.queryByRole('button', more)).toBeNull();
      expect(screen.getByText('Account: Sam')).toBeTruthy();
      expect(state.fetch).not.toHaveBeenCalled();
    },
  );

  it('preserves drafts and the original save precondition when a resize changes the layout', async () => {
    state.devices = [device({ scope: READ_ONLY })];
    state.fetch.mockResolvedValueOnce(ok({}));
    const { refresh } = renderDevices();
    fromMenu('Windows · Chrome', 'Rename');
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Office computer' },
    });
    state.isMobile = true;
    refresh();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('textbox')).toHaveProperty(
      'value',
      'Office computer',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    openAccess('Windows · Chrome');
    fireEvent.click(screen.getByRole('radio', { name: /^Work with you/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^Skip approvals/ }));
    state.devices = [device({ scope: STANDARD })];
    state.isMobile = false;
    refresh();
    expect(screen.getByRole('table')).toBeTruthy();
    expect(
      screen.getByRole('radio', { name: /^Work with you/ }),
    ).toHaveProperty('checked', true);
    expect(
      screen.getByRole('checkbox', { name: /^Skip approvals/ }),
    ).toHaveProperty('checked', true);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(state.fetch).toHaveBeenCalledOnce());
    expect(JSON.parse(state.fetch.mock.calls[0]![1].body)).toEqual({
      scope: [...PAIRING_SCOPE_PRESETS.standard, 'approval:full-access'],
      expectedScope: READ_ONLY,
    });
  });

  it('opens MCP setup from Devices only when the preview and device access are enabled', async () => {
    const { refresh } = renderDevices();
    const setup = { name: /Use Station in another app/ };
    expect(screen.queryByRole('button', setup)).toBeNull();
    state.preview = true;
    refresh();
    fireEvent.click(await screen.findByRole('button', setup));
    expect(await screen.findByLabelText('Connection name')).toBeTruthy();
    state.managedLimit = true;
    refresh();
    expect(screen.queryByRole('button', setup)).toBeNull();
    expect(screen.queryByLabelText('Connection name')).toBeNull();
  });

  it('puts MCP setup last, where loading late moves nothing', async () => {
    state.preview = true;
    renderDevices();
    const setup = await screen.findByRole('button', {
      name: /Use Station in another app/,
    });
    for (const earlier of [
      screen.getByRole('table'),
      screen.getByTestId('allowed-addresses'),
      screen.getByTestId('nearby-discovery'),
    ])
      expect(
        earlier.compareDocumentPosition(setup) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
  });

  it.each(['attentionRead', 'peopleRead'] as const)(
    'shows devices once the first %s answers or fails, so it cannot push them down',
    (read) => {
      state[read] = { isLoading: true, failureCount: 0 };
      const { refresh } = renderDevices();
      expect(screen.getByLabelText('Loading devices')).toBeTruthy();
      expect(screen.queryByText('Windows · Chrome')).toBeNull();
      expect(screen.queryByText(/confirm the access change/i)).toBeNull();

      // Still retrying: a read in trouble must not hide the devices.
      state[read] = { isLoading: true, failureCount: 1 };
      refresh();
      expect(screen.getByText('Windows · Chrome')).toBeTruthy();

      state[read] = { isLoading: false, failureCount: 0 };
      refresh();
      expect(screen.getByText('Windows · Chrome')).toBeTruthy();
      expect(screen.queryByLabelText('Loading devices')).toBeNull();
    },
  );

  it('shows Allowed addresses, then nearby discovery, below the devices (station-17 changes 2 and 3)', () => {
    renderDevices();
    const table = screen.getByRole('table');
    const addresses = screen.getByTestId('allowed-addresses');
    const nearby = screen.getByTestId('nearby-discovery');
    expect(addresses.textContent).toBe('Studio Mac');
    expect(nearby.textContent).toBe('Studio Mac');
    expect(
      table.compareDocumentPosition(addresses) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      addresses.compareDocumentPosition(nearby) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('offers nearby discovery only where this device is on the Station’s computer and no policy limits remote clients', () => {
    state.hostLocal = false;
    const { unmount } = renderDevices();
    expect(screen.queryByTestId('nearby-discovery')).toBeNull();
    expect(screen.getByTestId('allowed-addresses')).toBeTruthy();
    unmount();
    state.hostLocal = true;
    state.managedLimit = { organization: 'Acme' };
    renderDevices();
    expect(screen.queryByTestId('nearby-discovery')).toBeNull();
  });

  it('lists your own devices first, and says more only where access differs', () => {
    state.people = [person('member', 'd2', READ_ONLY)];
    renderDevices();
    const own = within(screen.getByRole('table', { name: 'Your devices' }));
    expect(own.getAllByRole('row')).toHaveLength(2);
    expect(own.getByText('Windows · Chrome')).toBeTruthy();
    expect(own.getByText('Normal access')).toBeTruthy();
    // Your own devices need no column that says whose they are.
    expect(own.queryByRole('columnheader', { name: 'Person' })).toBeNull();

    const others = within(
      screen.getByRole('table', {
        name: 'Linked to a person or another Station',
      }),
    );
    expect(others.getAllByRole('row')).toHaveLength(2);
    expect(others.getByText('Phone · Safari')).toBeTruthy();
    expect(others.getByText('Sam')).toBeTruthy();
    expect(others.getByText('Read-only')).toBeTruthy();
    const change = others.getByRole('button', {
      name: 'Change what Phone · Safari may do',
    });
    expect(change.textContent).toBe('Change');
    expect(change.getAttribute('aria-expanded')).toBe('false');
  });

  it('says the whole of what a device can do under Change, and that it manages others only when the Station says so', () => {
    state.devices = [
      device({ ownerStanding: true }),
      device({ id: 'd2', name: 'Phone · Safari' }),
    ];
    renderDevices();
    expect(screen.queryByText(/add or remove devices/)).toBeNull();
    openAccess('Windows · Chrome');
    expect(
      screen.getByText(
        'It can chat, start work, open a terminal, and add or remove devices. It can’t skip approvals.',
      ),
    ).toBeTruthy();
    openAccess('Phone · Safari');
    expect(
      screen.getByText(
        'It can chat, start work, and open a terminal. It can’t skip approvals.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/add or remove devices/)).toBeNull();
  });

  it('never asks for a passkey before one is needed', () => {
    renderDevices();
    expect(screen.queryByText(/passkey/i)).toBeNull();
  });

  it.each([false, true])(
    'offers to sign out this device instead of removing it (phone %s)',
    async (isMobile) => {
      state.isMobile = isMobile;
      state.thisDeviceId = 'd1';
      renderDevices();
      // The Station says which device this is a moment after the list.
      if (isMobile)
        fireEvent.click(
          screen.getByRole('button', { name: 'More for Windows · Chrome' }),
        );
      fireEvent.click(
        await screen.findByRole(isMobile ? 'menuitem' : 'button', {
          name: 'Sign out this device',
        }),
      );
      const confirm = screen.getByRole('alertdialog', {
        name: 'Sign out this device?',
      });
      expect(
        within(confirm).getByRole('button', { name: 'Sign out' }),
      ).toBeTruthy();
      expect(state.fetch).not.toHaveBeenCalled();
    },
  );

  it('shows one plain list to somebody who is alone', () => {
    renderDevices();
    expect(screen.getAllByRole('table')).toHaveLength(1);
    expect(
      screen.queryByRole('heading', { name: /Linked to a person/ }),
    ).toBeNull();
  });

  it.each([false, true])(
    'offers Remove on the row, or in its menu on a phone, and asks first (phone %s)',
    (isMobile) => {
      state.isMobile = isMobile;
      renderDevices();
      if (isMobile) fromMenu('Phone · Safari', 'Remove');
      else
        fireEvent.click(
          screen.getByRole('button', { name: 'Remove Phone · Safari' }),
        );
      expect(
        screen.getByRole('alertdialog', { name: 'Remove Phone · Safari?' }),
      ).toBeTruthy();
    },
  );

  it('says when each device connected as a short date, never an issued stamp', () => {
    renderDevices();
    expect(screen.getByText(/^Connected Nov 18\b/)).toBeTruthy();
    expect(screen.getByText(/^Connected Oct 3\b/)).toBeTruthy();
    expect(screen.queryByText(/Issued/)).toBeNull();
  });

  it('stacks the same facts as cards on a phone, each with one menu', () => {
    state.isMobile = true;
    renderDevices();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getAllByText('Last used')).toHaveLength(2);
    expect(screen.getByText('Windows · Chrome')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^More for / })).toHaveLength(
      2,
    );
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

  describe('who a device belongs to is only said when the Station said it', () => {
    it('has no Person column at all when this device may not read People, and never says "You"', () => {
      state.peopleReadable = false;
      renderDevices();
      expect(screen.queryByRole('columnheader', { name: 'Person' })).toBeNull();
      expect(screen.queryByText('You')).toBeNull();
    });

    it('shows a dash with a label for a device tied to nobody, never "You"', () => {
      state.people = [person('member', 'd2')];
      state.devices = [
        device({ name: 'Studio', kind: 'delegation' }),
        device({ id: 'd2', name: 'Phone · Safari' }),
      ];
      renderDevices();
      const rows = within(screen.getByRole('table')).getAllByRole('row');
      const untied = within(rows[1]!).getByLabelText('Not linked to a person');
      expect(untied.textContent).toBe('—');
      expect(screen.queryByText('You')).toBeNull();
    });

    it('marks this browser’s own device, from the Station’s own answer about its credential', async () => {
      state.thisDeviceId = 'd2';
      renderDevices();
      const rows = within(screen.getByRole('table')).getAllByRole('row');
      await waitFor(() =>
        expect(within(rows[2]!).getByText('This device')).toBeTruthy(),
      );
      expect(within(rows[1]!).queryByText('This device')).toBeNull();
    });

    // The Station refuses a rename of the caller's own record or of the
    // operator's credentials from a delegated browser, so it does not offer it.
    // The answer is the Station's, per device: the tag proves nothing either way
    // (the operator may rename its own browser).
    it.each([
      ['says it may not', { viewerCanRename: false }],
      ['does not say (an older Station)', { viewerCanRename: undefined }],
    ])('offers no Rename on a device the Station %s', (_label, overrides) => {
      state.thisDeviceId = 'd2';
      state.devices = [
        device({}),
        device({ id: 'd2', name: 'Phone · Safari', ...overrides }),
      ];
      renderDevices();
      expect(
        screen.getByRole('button', { name: 'More for Windows · Chrome' }),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'More for Phone · Safari' }),
      ).toBeNull();
      // The row still reads as a device that connected, without a dangling dot.
      const row = within(screen.getByRole('table')).getAllByRole('row')[2]!;
      expect(row.textContent).toMatch(/Connected .*\d{4}|Connected [A-Z]/u);
      expect(row.textContent).not.toMatch(/·\s*$/u);
    });

    it('still offers Rename on this browser’s own row when the Station allows it', async () => {
      state.thisDeviceId = 'd2';
      state.devices = [
        device({}),
        device({ id: 'd2', name: 'Phone · Safari', viewerCanRename: true }),
      ];
      renderDevices();
      await waitFor(() => expect(screen.getByText('This device')).toBeTruthy());
      expect(
        screen.getByRole('button', { name: 'More for Phone · Safari' }),
      ).toBeTruthy();
    });
  });

  describe('every change goes to the existing route and waits for the passkey step-up', () => {
    it('renames through POST /name and applies nothing until the step-up is approved', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      state.fetch
        // The rename itself: the Station asks for a passkey first.
        .mockResolvedValueOnce(stepUp('tx1'))
        // The transaction is still pending, then approved.
        .mockResolvedValueOnce(ok({ status: 'pending' }))
        .mockResolvedValueOnce(ok({ status: 'approved', effect: {} }));
      renderDevices();
      startRename('Windows · Chrome', 'Work laptop');

      // The rename request went to the name route with the new name only.
      await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
      const [url, init] = state.fetch.mock.calls[0]!;
      expect(url).toBe(
        'https://studio.example.test:3141/api/pairing/devices/d1/name',
      );
      expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
      expect(JSON.parse(init.body)).toEqual({ name: 'Work laptop' });

      // "Confirm it's you" is offered with one button that opens the
      // Station's own confirmation page, never a raw link.
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      const dialog = await screen.findByRole('dialog', {
        name: 'Confirm it’s you',
      });
      expect(within(dialog).queryByRole('link')).toBeNull();
      expect(
        within(dialog).getByText(/Studio Mac opens a page where you confirm/),
      ).toBeTruthy();
      expect(within(dialog).getByRole('status').textContent).toBe(
        'Waiting for your confirmation…',
      );
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Confirm with passkey' }),
      );
      expect(open).toHaveBeenCalledWith(
        'https://studio.example.test/review/tx1',
        '_blank',
        'noopener',
      );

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

    it.each(['pending', 'approved', 'denied'])(
      'Escape during a status read checks the next result (%s) without resubmitting',
      async (status) => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        let finishRead!: (response: Response) => void;
        const reading = new Promise<Response>((resolve) => {
          finishRead = resolve;
        });
        state.fetch
          .mockResolvedValueOnce(stepUp('tx-close'))
          .mockReturnValueOnce(reading)
          .mockResolvedValueOnce(ok({ status }));
        renderDevices();
        startRename('Windows · Chrome', 'Work laptop');
        const dialog = await screen.findByRole('dialog', {
          name: 'Confirm it’s you',
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1_600);
        });
        expect(state.fetch).toHaveBeenCalledTimes(2);
        fireEvent.keyDown(dialog, { key: 'Escape' });
        await act(async () => {
          finishRead(ok({ status: 'pending' }));
          await vi.advanceTimersByTimeAsync(1_600);
        });
        expect(screen.queryByRole('dialog')).toBeNull();
        if (status !== 'approved') {
          expect(screen.getByRole('alert').textContent).toContain(
            status === 'denied'
              ? 'Cancelled. Nothing was applied.'
              : 'Confirmation was still pending',
          );
          expect(screen.getByRole('textbox')).toHaveProperty(
            'value',
            'Work laptop',
          );
        } else {
          expect(screen.queryByRole('alert')).toBeNull();
          expect(screen.queryByRole('textbox')).toBeNull();
        }
        expect(
          state.fetch.mock.calls.map(([url]) => new URL(url).pathname),
        ).toEqual([
          '/api/pairing/devices/d1/name',
          '/api/pairing/device-access-transactions/tx-close',
          '/api/pairing/device-access-transactions/tx-close',
        ]);
      },
    );

    it('says "Cancelled. Nothing was applied." next to the device, not at the bottom of the page', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      state.fetch
        .mockResolvedValueOnce(stepUp('tx2'))
        .mockResolvedValueOnce(ok({ status: 'denied' }));
      renderDevices();
      // Opened on the second device, so the sentence has to find that one.
      openAccess('Phone · Safari');
      fireEvent.click(screen.getByRole('radio', { name: /^Work with you/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_600);
      });
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Nothing was applied');
      // In the editor of the device it concerns.
      const editor = screen
        .getByRole('group', { name: 'What it may do' })
        .closest('.station-access-editor') as HTMLElement;
      expect(editor.contains(alert)).toBe(true);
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
      startRename('Windows · Chrome', 'Work laptop');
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
      openAccess('Windows · Chrome');
      fireEvent.click(screen.getByRole('radio', { name: /^Only look/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
      const trigger = await screen.findByRole('button', {
        name: 'Change what Windows · Chrome may do',
      });
      expect(document.activeElement).toBe(trigger);
      const [url, init] = state.fetch.mock.calls[0]!;
      expect(url).toBe(
        'https://studio.example.test:3141/api/pairing/devices/d1/scope',
      );
      expect(JSON.parse(init.body)).toEqual({
        scope: [...PAIRING_SCOPE_PRESETS['read-only']],
        expectedScope: STANDARD,
      });
    });

    it('refreshes a conflicting grant before reopening without replacing the draft', async () => {
      state.fetch.mockResolvedValueOnce(
        refused(409, { error: 'scope_changed' }),
      );
      state.retryDevices.mockImplementationOnce(() => {
        state.devices = [
          device({ scope: PAIRING_SCOPE_PRESETS.delegation.join(' ') }),
        ];
      });
      renderDevices();
      openAccess('Windows · Chrome');
      fireEvent.click(screen.getByRole('radio', { name: /^Only look/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect((await screen.findByRole('alert')).textContent).toContain(
        'changed somewhere else',
      );
      expect(screen.getByRole('radio', { name: /^Only look/ })).toHaveProperty(
        'checked',
        true,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      openAccess('Windows · Chrome');
      // Neither choice is what it holds now, so neither is chosen for it.
      for (const choice of screen.getAllByRole('radio'))
        expect(choice).toHaveProperty('checked', false);
      expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty(
        'disabled',
        true,
      );
      expect(state.fetch).toHaveBeenCalledOnce();
    });

    it('leaves the next device draft focused when the first save completes', async () => {
      let finishSave!: (response: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        finishSave = resolve;
      });
      state.fetch.mockReturnValueOnce(pending);
      renderDevices();
      openAccess('Windows · Chrome');
      fireEvent.click(screen.getByRole('radio', { name: /^Only look/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(state.fetch).toHaveBeenCalledOnce();
      openAccess('Phone · Safari');
      const draft = screen.getByRole('radio', { name: /^Work with you/ });
      draft.focus();
      fireEvent.click(draft);
      await act(async () => finishSave(ok()));
      expect(
        screen.getByRole('radio', { name: /^Work with you/ }),
      ).toHaveProperty('checked', true);
      expect(document.activeElement).toBe(draft);
      expect(state.fetch).toHaveBeenCalledOnce();
    });

    it('labels incoming task access and confirms revocation on the receiver', async () => {
      state.devices = [
        device({
          name: 'Studio',
          kind: 'delegation',
          scope: PAIRING_SCOPE_PRESETS.delegation.join(' '),
          viewerCanRevoke: true,
        }),
      ];
      state.fetch.mockResolvedValueOnce(ok());
      renderDevices();
      expect(screen.getByText('Incoming Station · Delegation')).toBeTruthy();
      openAccess('Studio');
      fireEvent.click(
        screen.getByRole('button', { name: 'Revoke access for Studio' }),
      );
      const confirm = await screen.findByRole('alertdialog');
      expect(confirm.textContent).toContain(
        'sending Station keeps its saved connection',
      );
      expect(state.fetch).not.toHaveBeenCalled();
      fireEvent.click(
        within(confirm).getByRole('button', { name: 'Revoke access' }),
      );
      await waitFor(() =>
        expect(state.fetch).toHaveBeenCalledWith(
          'https://studio.example.test:3141/api/pairing/devices/d1',
          expect.objectContaining({
            method: 'DELETE',
            requestScope: {
              apiBase: 'https://studio.example.test:3141',
              authorityKey: 'a',
            },
          }),
        ),
      );
    });

    it('turns machine load sharing on for one connected Station', async () => {
      const studio = device({
        name: 'Studio',
        kind: 'delegation',
        sharesMachineLoad: false,
        viewerCanShareLoad: true,
      });
      state.devices = [studio, device({ id: 'd2', name: 'Phone' })];
      state.fetch.mockResolvedValueOnce(ok());
      const { refresh } = renderDevices();
      // A phone has nothing to share it with.
      const toggle = screen.getByRole('switch', {
        name: 'Share machine load with Studio',
      });
      expect(screen.getAllByRole('switch')).toHaveLength(1);
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      fireEvent.click(toggle);
      await waitFor(() =>
        expect(state.fetch).toHaveBeenCalledWith(
          'https://studio.example.test:3141/api/pairing/devices/d1/machine-load',
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({ shared: true }),
          }),
        ),
      );
      state.devices = [{ ...studio, viewerCanShareLoad: false }];
      refresh();
      expect(
        screen
          .getByRole('switch', { name: 'Share machine load with Studio' })
          .hasAttribute('disabled'),
      ).toBe(true);
    });

    it('drops the incoming grant confirmation when the receiver sign-in changes', async () => {
      state.devices = [
        device({ name: 'Studio', kind: 'delegation', viewerCanRevoke: true }),
      ];
      const { refresh } = renderDevices();
      openAccess('Studio');
      fireEvent.click(
        screen.getByRole('button', { name: 'Revoke access for Studio' }),
      );
      expect(await screen.findByRole('alertdialog')).toBeTruthy();
      state.authorityKey = 'b';
      refresh();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(state.fetch).not.toHaveBeenCalled();
    });

    it('dismisses incoming Station edits and confirmation when permission is lost during a resize', async () => {
      const peer = device({
        name: 'Studio',
        kind: 'delegation',
        scope: PAIRING_SCOPE_PRESETS.delegation.join(' '),
        viewerCanRevoke: true,
        viewerCanRename: false,
      });
      state.devices = [peer];
      const { refresh } = renderDevices();
      openAccess('Studio');
      fireEvent.click(
        screen.getByRole('button', { name: 'Revoke access for Studio' }),
      );
      expect(await screen.findByRole('alertdialog')).toBeTruthy();

      state.devices = [{ ...peer, viewerCanRevoke: false }];
      state.isMobile = true;
      refresh();
      expect(screen.queryByRole('table')).toBeNull();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(
        screen.getByText('Ask the operator to revoke this Station’s access.'),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: /access for Studio/ }),
      ).toBeNull();
      state.devices = [peer];
      refresh();
      expect(
        screen.getByRole('button', { name: 'More for Studio' }),
      ).toBeTruthy();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(state.fetch).not.toHaveBeenCalled();
    });

    it('removes through the existing revoke route, only after a confirmation that names the device', async () => {
      state.fetch.mockResolvedValueOnce(ok({}));
      renderDevices();
      const remove = screen.getByRole('button', {
        name: 'Remove Windows · Chrome',
      });
      // The word the Stations manager's device list shows too.
      expect(remove.textContent).toBe(PAIRING_LABELS.removeDevice);
      fireEvent.click(remove);
      // Nothing is sent until the person confirms.
      expect(state.fetch).not.toHaveBeenCalled();
      const confirm = await screen.findByRole('alertdialog');
      expect(
        within(confirm).getByRole('heading', {
          name: 'Remove Windows · Chrome?',
        }),
      ).toBeTruthy();
      expect(
        within(confirm).getByText(
          'Windows · Chrome loses access to Studio Mac immediately. It can connect again later.',
        ),
      ).toBeTruthy();
      fireEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));
      await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
      const [url, init] = state.fetch.mock.calls[0]!;
      expect(url).toBe(
        'https://studio.example.test:3141/api/pairing/devices/d1',
      );
      expect(init).toMatchObject({ method: 'DELETE' });
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(state.removed).not.toHaveBeenCalled();
    });

    it('docks the Remove confirmation as the shared bottom sheet on a phone, as “Confirm it’s you” is', async () => {
      renderDevices();
      fireEvent.click(
        screen.getByRole('button', { name: 'Remove Windows · Chrome' }),
      );

      const confirm = await screen.findByRole('alertdialog');

      expect(confirm.closest('.responsive-sheet')).not.toBeNull();
    });

    it.each(['success', 'refused', 'unavailable', 'switched'])(
      'signs this browser out only on confirmed removal of the current session (%s)',
      async (outcome) => {
        state.fetch.mockImplementationOnce(async () => {
          if (outcome === 'switched') state.current = false;
          if (outcome === 'refused') return refused(403);
          if (outcome === 'unavailable') throw new TypeError('Failed to fetch');
          return ok();
        });
        state.thisDeviceId = 'd1';
        renderDevices();
        await waitFor(() =>
          expect(screen.getAllByText('This device')).toHaveLength(1),
        );
        fireEvent.click(
          screen.getByRole('button', { name: 'Sign out this device' }),
        );
        const confirm = await screen.findByRole('alertdialog');
        expect(
          within(confirm).getByText(
            'This browser loses access to Studio Mac immediately. To use it here again you will need a new sign-in link or code.',
          ),
        ).toBeTruthy();
        expect(state.removed).not.toHaveBeenCalled();
        fireEvent.click(
          within(confirm).getByRole('button', { name: 'Sign out' }),
        );
        await waitFor(() =>
          expect(screen.queryByRole('alertdialog')).toBeNull(),
        );
        expect(state.fetch).toHaveBeenCalledTimes(1);
        expect(state.removed).toHaveBeenCalledTimes(
          outcome === 'success' ? 1 : 0,
        );
      },
    );

    it('says who may change it, in the Station’s own words, when the caller is refused', async () => {
      state.fetch.mockResolvedValueOnce(refused(403));
      renderDevices();
      startRename('Windows · Chrome', 'Work laptop');
      expect((await screen.findByRole('alert')).textContent).toBe(
        'Only the Station’s operator, or a device allowed to manage device access, can change this.',
      );
    });

    it('asks to sign in again on a 401', async () => {
      state.fetch.mockResolvedValueOnce(refused(401));
      renderDevices();
      startRename('Windows · Chrome', 'Work laptop');
      expect((await screen.findByRole('alert')).textContent).toBe(
        'Sign in again to change device access.',
      );
    });
  });

  describe('renaming', () => {
    it('keeps what was typed and says so, under the field, when the name is taken', async () => {
      state.fetch.mockResolvedValueOnce(
        refused(409, { error: 'device_name_taken' }),
      );
      renderDevices();
      startRename('Windows · Chrome', 'Phone · Safari');

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(
        'Another device is already called “Phone · Safari”. Choose a different name.',
      );
      const field = screen.getByLabelText(
        'New name for Windows · Chrome',
      ) as HTMLInputElement;
      // The draft is still open, as typed, beside the sentence about it.
      expect(field.value).toBe('Phone · Safari');
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(field.closest('form')?.contains(alert)).toBe(true);
    });

    it('says what a valid name needs when the Station refuses the text', async () => {
      state.fetch.mockResolvedValueOnce(
        refused(400, { error: 'invalid_request' }),
      );
      renderDevices();
      startRename('Windows · Chrome', 'Bad\u200Bname');
      expect((await screen.findByRole('alert')).textContent).toBe(
        'A device name needs 1 to 64 characters, with no hidden characters.',
      );
    });

    it('closes the draft only once the Station has applied the name', async () => {
      state.fetch.mockResolvedValueOnce(ok({}));
      renderDevices();
      startRename('Windows · Chrome', 'Work laptop');
      await waitFor(() =>
        expect(
          screen.queryByLabelText('New name for Windows · Chrome'),
        ).toBeNull(),
      );
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  describe('changing access never takes away what the editor does not show', () => {
    const LAUNCHER_DEFAULT = DEFAULT_GRANT_PAIRING_SCOPE;

    it('sends nothing for an unchanged choice, and names what a lower choice leaves in place', async () => {
      state.devices = [
        device({ id: 'host', name: 'This browser', scope: LAUNCHER_DEFAULT }),
      ];
      state.fetch.mockResolvedValueOnce(ok({}));
      renderDevices();
      openAccess('This browser');
      const chosen = screen.getByRole('radio', { name: /^Work with you/ });
      expect(chosen).toHaveProperty('checked', true);
      expect(document.activeElement).toBe(chosen);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(screen.queryByRole('radio')).toBeNull();
      expect(state.fetch).not.toHaveBeenCalled();

      openAccess('This browser');
      expect(screen.getByText('It keeps Manage access.')).toBeTruthy();
      fireEvent.click(screen.getByRole('radio', { name: /^Only look/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
      expect(JSON.parse(state.fetch.mock.calls[0]![1].body)).toEqual({
        scope: ['orchestration:read', 'access:manage'],
        expectedScope: LAUNCHER_DEFAULT,
      });
    });

    it('keeps device administration and home control through an edit', async () => {
      state.devices = [
        device({
          id: 'admin',
          name: 'Admin phone',
          scope: `${STANDARD} access:devices home:control`,
        }),
      ];
      state.fetch.mockResolvedValueOnce(ok({}));
      renderDevices();
      openAccess('Admin phone');
      expect(
        screen.getByText('It keeps Manage device access and Home control.'),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('radio', { name: /^Only look/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
      expect(JSON.parse(state.fetch.mock.calls[0]![1].body).scope).toEqual([
        'orchestration:read',
        'access:devices',
        'home:control',
      ]);
    });

    it('gives commands and skipped approvals only when somebody ticks them', async () => {
      state.fetch.mockResolvedValueOnce(ok({}));
      renderDevices();
      openAccess('Phone · Safari');
      const skip = screen.getByRole('checkbox', { name: /^Skip approvals/ });
      expect(skip).toHaveProperty('checked', false);
      // They mean nothing to a device that only looks.
      expect(skip.closest('fieldset')).toHaveProperty('disabled', true);
      fireEvent.click(screen.getByRole('radio', { name: /^Work with you/ }));
      fireEvent.click(skip);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
      expect(JSON.parse(state.fetch.mock.calls[0]![1].body)).toEqual({
        scope: [...PAIRING_SCOPE_PRESETS.standard, 'approval:full-access'],
        expectedScope: READ_ONLY,
      });
    });
  });

  describe('access is shown as the Station applies it, and its limits are visible', () => {
    it('shows what the device may use now, and says so when a role holds it below what it was granted', () => {
      state.devices = [device({ scope: STANDARD, effectiveScope: READ_ONLY })];
      state.people = [person('member')];
      renderDevices();
      const row = within(screen.getByRole('table')).getAllByRole('row')[1]!;
      // The access the row reads is the effective one, not the granted one.
      expect(within(row).getAllByText('Read-only').length).toBeGreaterThan(0);
      expect(
        within(row).getByText(
          /Sam’s Member role caps this device to Read-only\. It was granted Standard\./,
        ),
      ).toBeTruthy();
    });

    it('states the cap without a person when People cannot be read', () => {
      state.peopleReadable = false;
      state.devices = [device({ scope: STANDARD, effectiveScope: READ_ONLY })];
      renderDevices();
      expect(
        screen.getByText(/A person’s role caps this device to Read-only/),
      ).toBeTruthy();
    });

    it('repeats the cap in the editor, and edits against the granted scope', async () => {
      state.devices = [device({ scope: STANDARD, effectiveScope: READ_ONLY })];
      state.people = [person('member')];
      state.fetch.mockResolvedValueOnce(ok({}));
      renderDevices();
      openAccess('Windows · Chrome');
      const editor = document.querySelector(
        '.station-access-editor',
      ) as HTMLElement;
      expect(editor.textContent).toContain(
        'role caps this device to Read-only',
      );
      fireEvent.click(
        within(editor).getByRole('radio', { name: /Delegation/ }),
      );
      fireEvent.click(
        within(editor).getByRole('button', { name: 'Save access' }),
      );
      await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
      expect(JSON.parse(state.fetch.mock.calls[0]![1].body).expectedScope).toBe(
        STANDARD,
      );
    });

    it.each([false, true])(
      'Cancel discards the guest grant edit and returns focus without a write (mobile %s)',
      (mobile) => {
        state.isMobile = mobile;
        state.devices = [
          device({
            scope: READ_ONLY,
            principalBinding: { kind: 'account', displayName: 'Sam' },
          }),
        ];
        renderDevices();
        const trigger = {
          name: mobile
            ? 'More for Windows · Chrome'
            : 'Change what Windows · Chrome may do',
        };
        openAccess('Windows · Chrome');
        expect(screen.queryByRole('button', trigger)).toBeNull();
        const read = screen.getByRole('radio', {
          name: /^Read-only.*without replying/,
        });
        expect(document.activeElement).toBe(read);
        fireEvent.click(
          screen.getByRole('radio', {
            name: /Participate in shared Projects.*every shared Project/,
          }),
        );
        const save = screen.getByRole('button', { name: 'Save access' });
        expect(save.textContent).toBe('Save');
        expect(save).toHaveProperty('disabled', false);
        fireEvent.click(
          screen.getByRole('button', { name: 'Cancel access change' }),
        );
        expect(screen.queryByRole('group', { name: /Access for/ })).toBeNull();
        expect(document.activeElement).toBe(
          screen.getByRole('button', trigger),
        );
        openAccess('Windows · Chrome');
        expect(
          screen.getByRole('radio', { name: /^Read-only/ }),
        ).toHaveProperty('checked', true);
        expect(
          screen.getByRole('button', { name: 'Save access' }),
        ).toHaveProperty('disabled', true);
        expect(state.fetch).not.toHaveBeenCalled();
      },
    );

    it.each([false, true])(
      'shows the saved participation grant in the list and editor (mobile %s)',
      (mobile) => {
        state.isMobile = mobile;
        state.devices = [
          device({
            scope: [...PAIRING_SCOPE_PRESETS.delegation].reverse().join(' '),
            principalBinding: { kind: 'account', displayName: 'Sam' },
          }),
        ];
        renderDevices();
        expect(screen.getByText('Participate in shared Projects')).toBeTruthy();
        expect(screen.getByText('Account: Sam')).toBeTruthy();
        openAccess('Windows · Chrome');
        expect(
          screen.getByRole('radio', {
            name: /Participate in shared Projects.*every shared Project/,
          }),
        ).toHaveProperty('checked', true);
        expect(screen.queryByRole('radio', { name: /^Delegation/ })).toBeNull();
        expect(
          screen.getByRole('radio', {
            name: /^Standard.*Guest accounts still can’t open a terminal/,
          }),
        ).toHaveProperty('checked', false);
        expect(
          screen.getByRole('button', { name: 'Save access' }),
        ).toHaveProperty('disabled', true);
      },
    );

    it.each([
      STANDARD,
      [...PAIRING_SCOPE_PRESETS.delegation, 'home:control'].join(' '),
    ])(
      'warns before replacing %s with only the participation grant',
      async (scope) => {
        state.fetch.mockResolvedValueOnce(ok({}));
        state.devices = [
          device({
            scope,
            principalBinding: { kind: 'account', displayName: 'Sam' },
          }),
        ];
        renderDevices();
        openAccess('Windows · Chrome');
        expect(
          screen.getByRole('radio', {
            name: scope === STANDARD ? /^Standard/ : /^Delegation/,
          }),
        ).toHaveProperty('checked', true);
        const save = screen.getByRole('button', { name: 'Save access' });
        expect(save).toHaveProperty('disabled', true);
        fireEvent.click(
          screen.getByRole('radio', { name: /Participate in shared Projects/ }),
        );
        expect(
          screen.getByRole('button', {
            name: 'Save access',
            description:
              scope === STANDARD
                ? 'Saving removes Terminal.'
                : 'Saving removes Home control.',
          }),
        ).toBe(save);
        expect(save).toHaveProperty('disabled', false);
        fireEvent.click(save);
        await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
        expect(JSON.parse(state.fetch.mock.calls[0]![1].body)).toEqual({
          scope: [...PAIRING_SCOPE_PRESETS.delegation],
          expectedScope: scope,
        });
      },
    );

    it('never mentions people or Projects for your own device', () => {
      renderDevices();
      openAccess('Windows · Chrome');
      expect(
        screen.queryByRole('radio', { name: /Participate|Delegation/ }),
      ).toBeNull();
      expect(screen.getAllByRole('radio')).toHaveLength(2);
    });

    it('offers Participate to another Station only with its reason', () => {
      state.devices = [device({ name: 'Studio', kind: 'delegation' })];
      renderDevices();
      openAccess('Studio');
      expect(
        screen.getByRole('radio', { name: /Participate in shared Projects/ }),
      ).toHaveProperty('disabled', true);
      expect(
        screen.getByText('Only for a browser signed in to an account.'),
      ).toBeTruthy();
    });
  });
});
