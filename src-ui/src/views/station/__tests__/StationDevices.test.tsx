// @vitest-environment jsdom
import {
  QueryClient,
  QueryClientProvider,
  skipToken,
  useQuery,
} from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  devices: [] as unknown[],
  loginAnswers: undefined as unknown[] | undefined,
  stationLogin: undefined as string | null | undefined,
  devicesError: null as Error | null,
  retryDevices: vi.fn(),
  readInventory: undefined as (() => Promise<unknown[]>) | undefined,
  removed: vi.fn(),
  current: true,
  people: [] as unknown[],
  peopleReadable: true,
  readPeople: undefined as (() => Promise<unknown[]>) | undefined,
  peopleRead: { isLoading: false, failureCount: 0 },
  attentionRead: { isLoading: false, failureCount: 0 },
  attentionItems: [] as unknown[],
  navigate: vi.fn(),
  jobs: undefined as unknown[] | undefined,
  thisDeviceId: undefined as string | undefined,
  authorityKey: 'a',
  fetch: vi.fn(),
  isMobile: false,
  hostLocal: true,
  preview: false,
  managedLimit: undefined as unknown,
}));

function useInventory(view?: 'inventory') {
  const inventory = useQuery({
    queryKey: [
      'paired-devices',
      'https://studio.example.test:3141',
      state.authorityKey,
      ...(view ? [view] : []),
    ],
    queryFn: state.readInventory ?? state.retryDevices,
    enabled: !!state.readInventory,
    initialData: state.devices,
    staleTime: Infinity,
  });
  return state.readInventory
    ? inventory
    : {
        data: state.devices,
        isPending: false,
        isError: !!state.devicesError,
        error: state.devicesError,
        refetch: state.retryDevices,
      };
}

vi.mock('../../../contexts/NavigationContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigationActions: () => ({ navigate: vi.fn() }),
  useNavigation: () => ({ navigate: state.navigate }),
}));

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({ connections: [] }),
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(),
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
      : { items: state.attentionItems, pendingCount: 0 },
  }),
  usePeerCredentialsQuery: () => ({ isSuccess: false }),
  usePairedDevicesQuery: () => useInventory(),
  usePairedDeviceInventoryQuery: () => {
    const query = useInventory('inventory');
    return {
      ...query,
      data: {
        devices: query.data,
        loginAnswers: state.loginAnswers,
        stationLogin: state.stationLogin,
      },
    };
  },
  useStationPeopleQuery: () => {
    const people = useQuery({
      queryKey: ['people'],
      queryFn: state.readPeople ?? skipToken,
      retry: false,
    });
    return state.readPeople
      ? people
      : {
          ...state.peopleRead,
          data: state.peopleReadable ? state.people : undefined,
        };
  },
  useSchedulerJobs: () => ({ data: state.jobs }),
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
vi.mock('../OldSignInRetirement', () => ({
  OldSignInRetirement: () => <div data-testid="old-sign-in-retirement" />,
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
import { signedInOwnerDevice } from '../../../../../tests/helpers/account-replies';
import { BrowserSessionRemoved } from '../../../contexts/BrowserSessionContext';
import { consumePendingConnectionsModal } from '../../../lib/connectionModalEvents';
import { StationDevices } from '../StationDevices';
import { StationNav } from '../StationNav';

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

function renderDevices({ withNav = false } = {}) {
  const client = new QueryClient();
  const page = () => (
    <QueryClientProvider client={client}>
      <BrowserSessionRemoved.Provider value={state.removed}>
        {withNav && <StationNav section="devices" />}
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

function startRename(name: string, to: string) {
  fireEvent.click(screen.getByRole('button', { name: `Rename ${name}` }));
  fireEvent.change(screen.getByLabelText(`New name for ${name}`), {
    target: { value: to },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  state.fetch.mockReset();
  state.devicesError = null;
  state.stationLogin = undefined;
  state.loginAnswers = undefined;
  state.readInventory = undefined;
  state.isMobile = false;
  state.authorityKey = 'a';
  state.current = true;
  state.hostLocal = true;
  state.preview = false;
  state.managedLimit = undefined;
  state.peopleReadable = true;
  state.readPeople = undefined;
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
  state.attentionItems = [];
  state.navigate.mockClear();
  state.jobs = undefined;
});

afterEach(() => vi.useRealTimers());

describe('Devices with access', () => {
  describe('owner notices after a refused People read', () => {
    const login = 'sam@example.test';
    const failure =
      'Your answer wasn’t saved. Try again, or answer on the computer Station runs on.';
    const button = (name: string, description?: string) =>
      screen.getByRole('button', { name, description });

    async function open(
      removed: ReturnType<typeof device>[] = [],
      answer: Record<string, unknown> = { decision: 'open', ownLogin: true },
    ) {
      const forbidden = new StationHttpError(403, 'Forbidden');
      let finish!: () => void;
      const renewed = new Promise<never>((_, reject) => {
        finish = () => reject(forbidden);
      });
      const read = vi
        .fn()
        .mockRejectedValue(forbidden)
        .mockRejectedValueOnce(forbidden)
        .mockReturnValueOnce(renewed);
      state.readPeople = read;
      state.loginAnswers = [{ login, preparedDeviceIds: [], ...answer }];
      state.devices = [
        device({
          name: 'Phone',
          ownerConfirmation: 'unconfirmed',
          viewerCanAnswerOwner: true,
        }),
        ...removed,
      ];
      const { refresh } = renderDevices();
      expect(screen.getByLabelText('Loading devices')).toBeTruthy();
      await screen.findByText(login);
      return {
        async renew() {
          await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
          refresh();
          const hidden = !!screen.queryByLabelText('Loading devices');
          await act(async () => finish());
          await screen.findByText(login);
          return hidden;
        },
        remount() {
          state.devicesError = new StationHttpError(503, 'Unavailable');
          refresh();
          expect(screen.queryByText(login)).toBeNull();
          state.devicesError = null;
          refresh();
        },
      };
    }

    it.each([
      [null, 'It’s me', '/logins/owner', 'mine'],
      ['Somebody else’s', 'Yes, somebody else’s', '/logins/owner', 'keep'],
      [
        'This is my device',
        'Yes, this device is mine',
        '/devices/d1/owner',
        'mine',
      ],
    ] as const)(
      'keeps the failed answer at %s / %s through renewal and retry',
      async (first, name, path, decision) => {
        state.fetch
          .mockResolvedValueOnce(refused(503))
          .mockResolvedValueOnce(ok());
        const page = await open();
        if (first) fireEvent.click(button(first));
        fireEvent.click(button(name));
        const hidden = await page.renew();
        expect
          .soft(hidden, 'list hidden during the second People read')
          .toBe(false);
        expect(
          screen.queryByRole('button', { name, description: failure }),
        ).toBeTruthy();
        page.remount();
        fireEvent.click(button(name, failure));
        await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(2));
        expect(state.fetch).toHaveBeenLastCalledWith(
          expect.stringContaining(path),
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify(
              path === '/logins/owner' ? { login, decision } : { decision },
            ),
          }),
        );
        expect(screen.queryByText(failure)).toBeNull();
      },
    );

    it('keeps a dismissal through a remount and shows a fresh failure', async () => {
      state.fetch.mockImplementation(async () => refused(503));
      const page = await open();
      fireEvent.click(button('It’s me'));
      await page.renew();
      fireEvent.click(button('Dismiss'));
      page.remount();
      expect(screen.queryByText(failure)).toBeNull();
      fireEvent.click(button('It’s me'));
      await screen.findByRole('button', {
        name: 'It’s me',
        description: failure,
      });
    });

    it.each([
      [null, /Tailscale hasn’t answered yet/],
      [login, /The sign-in on Station’s computer is sam@example.test/],
    ] as const)(
      'keeps Check again’s result (%s) through renewal',
      async (stationLogin, description) => {
        state.stationLogin = null;
        state.fetch.mockResolvedValueOnce(ok({ stationLogin }));
        const page = await open();
        fireEvent.click(button('Check again'));
        const hidden = await page.renew();
        expect
          .soft(hidden, 'list hidden during the second People read')
          .toBe(false);
        expect(
          screen.queryByRole('button', { name: 'Check again', description }),
        ).toBeTruthy();
        page.remount();
        expect(
          screen.getByRole('button', { name: 'Check again', description }),
        ).toBeTruthy();
      },
    );

    it('keeps a failed “Take back” at its button, and says after the retry what came back', async () => {
      const gone = device({
        id: 'gone',
        name: 'Old phone',
        ownerConfirmation: 'unconfirmed',
        viewerCanAnswerOwner: true,
        revokedAt: new Date(2026, 5, 20, 12).getTime(),
      });
      state.jobs = [];
      state.fetch
        .mockResolvedValueOnce(refused(503))
        .mockResolvedValueOnce(ok());
      const page = await open([gone]);
      const name = 'Take back: Old phone';
      fireEvent.click(button(name));
      expect(await page.renew(), 'list hidden').toBe(false);
      page.remount();
      expect(screen.queryByText(/^Taken back/)).toBeNull();
      const phone = state.devices[0];
      state.readInventory = async () => {
        state.devices = [phone, { ...gone, ownerConfirmation: undefined }];
        return state.devices;
      };
      fireEvent.click(button(name, failure));
      const done =
        'Taken back. Its older chats are yours again. To use the device, connect it again.';
      await screen.findByText(done);
      expect(state.fetch).toHaveBeenCalledTimes(2);
      expect(state.fetch).toHaveBeenLastCalledWith(
        expect.stringContaining('/devices/gone/owner'),
        expect.objectContaining({ body: JSON.stringify({ decision: 'mine' }) }),
      );
      expect(screen.queryByText(failure)).toBeNull();
      state.readInventory = undefined;
      page.remount();
      expect(screen.getByText(done)).toBeTruthy();
    });

    it('keeps a failed removal of a sign-in’s name at its button through renewal and retry', async () => {
      state.fetch
        .mockResolvedValueOnce(refused(503))
        .mockResolvedValueOnce(ok());
      const page = await open([], { decision: 'keep', usedBy: {} });
      const name = `Remove the name ${login}`;
      fireEvent.click(button(name));
      fireEvent.click(button(name));
      expect(await page.renew(), 'list hidden').toBe(false);
      page.remount();
      // Still the question: the next press sends it again.
      expect(button(name, failure).textContent).toBe('Yes, remove it');
      fireEvent.click(button(name, failure));
      await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(2));
      expect(state.fetch).toHaveBeenLastCalledWith(
        expect.stringContaining('/logins/remove'),
        expect.objectContaining({ body: JSON.stringify({ login }) }),
      );
      await waitFor(() => expect(screen.queryByText(failure)).toBeNull());
    });

    it('puts a refused removal at Not mine through a remount', async () => {
      state.fetch.mockResolvedValueOnce(refused(503));
      const page = await open();
      fireEvent.click(button('Not mine'));
      const dialog = await screen.findByRole('alertdialog', {
        name: 'Is Phone not yours?',
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Not mine' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      page.remount();
      expect(
        screen.queryByRole('button', {
          name: 'Not mine',
          description: /This Station refused the change \(HTTP 503\)/,
        }),
      ).toBeTruthy();
    });
  });

  describe('Tailscale sign-ins', () => {
    const login = 'sam@example.test';
    const warning =
      'sam@example.test is the sign-in of Station’s computer. Your own phones under it stop working until you change this answer on that computer.';
    const aftermath =
      'This sign-in doesn’t act as you. If it did before, what it did stays: check your devices and automations.';
    const signIns = () =>
      screen.getByRole('region', { name: 'Tailscale sign-ins' });
    const press = (name: string) =>
      fireEvent.click(within(signIns()).getByRole('button', { name }));

    it('checks once on request and shows the computer’s sign-in even without a matching card', async () => {
      state.loginAnswers = [{ login, decision: 'open', preparedDeviceIds: [] }];
      state.stationLogin = null;
      const host = 'host@example.test';
      state.fetch.mockResolvedValueOnce(ok({ stationLogin: host }));
      state.readInventory = async () => {
        state.stationLogin = host;
        return state.devices;
      };
      renderDevices();
      expect(signIns().textContent).toContain(
        'Station couldn’t read its computer’s Tailscale sign-in yet. Until then, phones with full access keep it, and phones with limited access wait.',
      );
      expect(state.fetch).not.toHaveBeenCalled();
      expect(signIns().textContent).not.toContain(host);
      press('Check again');
      await waitFor(() => expect(signIns().textContent).toContain(host));
      expect(state.fetch).toHaveBeenCalledTimes(1);
      expect(state.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/pairing/devices?checkOwnLogin=1'),
        expect.anything(),
      );
      expect(
        within(signIns()).queryByRole('button', { name: 'Check again' }),
      ).toBeNull();
    });

    it('shows this computer’s sign-in even when there is nothing under it', () => {
      state.loginAnswers = [];
      state.stationLogin = login;
      renderDevices();
      expect(signIns().textContent).toContain(login);
      expect(within(signIns()).queryByRole('button')).toBeNull();
    });

    it('does not assume a guest ever acted as the owner', () => {
      state.loginAnswers = [{ login, decision: 'keep', preparedDeviceIds: [] }];
      renderDevices();
      expect(signIns().textContent).toContain(aftermath);
    });

    it('opens the sign-in section once the inventory arrives at the linked address', async () => {
      const original = window.location.href;
      try {
        window.history.replaceState(
          null,
          '',
          '/station/devices?section=tailscale-sign-ins',
        );
        state.loginAnswers = [
          { login, decision: 'keep', preparedDeviceIds: [] },
        ];
        state.peopleRead = { isLoading: true, failureCount: 0 };
        const page = renderDevices();
        expect(screen.queryByText(login)).toBeNull();
        state.peopleRead = { isLoading: false, failureCount: 0 };
        page.refresh();
        expect(document.activeElement).toBe(signIns());
      } finally {
        window.history.replaceState(null, '', original);
      }
    });

    it('shows the own warning, asks before changing the answer and keeps the individual removal after reopening', async () => {
      const issuedAt = new Date(2026, 5, 17, 12).getTime();
      const phone = device({ id: 'new', name: 'New phone', issuedAt });
      state.devices = [phone, device({})];
      const row = { login, ownLogin: true, preparedDeviceIds: ['new'] };
      state.loginAnswers = [{ ...row, decision: 'mine' }];
      state.fetch
        .mockResolvedValueOnce(ok({ login, decision: 'keep' }))
        .mockResolvedValueOnce(ok());
      state.readInventory = async () => {
        state.loginAnswers = [{ ...row, decision: 'keep' }];
        return state.devices;
      };
      const page = renderDevices();
      expect(signIns().textContent).toContain(
        'It’s me · Sign-in on Station’s computer',
      );
      expect(signIns().textContent).not.toContain(warning);
      press('Somebody else’s');
      expect(state.fetch).not.toHaveBeenCalled();
      expect(signIns().textContent).toContain(warning);
      expect(signIns().textContent).toContain(
        'It will no longer act as you. What it did until now stays: check your devices and automations.',
      );
      expect(signIns().textContent).toContain('Check your other devices too.');
      expect(
        within(signIns()).getAllByRole('button', { name: 'Remove' }),
      ).toHaveLength(1);
      press('Yes, somebody else’s');
      await waitFor(() =>
        expect(state.fetch).toHaveBeenCalledWith(
          expect.stringMatching(/logins\/owner$/),
          expect.objectContaining({
            body: JSON.stringify({ login, decision: 'keep' }),
          }),
        ),
      );
      page.unmount();
      renderDevices();
      expect(signIns().textContent).toContain(aftermath);
      expect(signIns().textContent).toContain('New phone');
      expect(signIns().textContent).toContain(
        new Date(issuedAt).toLocaleDateString(),
      );
      press('Remove');
      expect(state.fetch).toHaveBeenCalledTimes(1);
      const dialog = await screen.findByRole('alertdialog', {
        name: 'Remove New phone?',
      });
      fireEvent.click(
        within(dialog).getByRole('button', {
          name: PAIRING_LABELS.removeDevice,
        }),
      );
      await waitFor(() =>
        expect(state.fetch).toHaveBeenCalledWith(
          expect.stringMatching(/devices\/new$/),
          expect.objectContaining({ method: 'DELETE' }),
        ),
      );
    });

    it('a login without a device stays editable until the viewer changes to one without answers', async () => {
      state.devices = [];
      state.loginAnswers = [{ login, decision: 'keep', preparedDeviceIds: [] }];
      state.fetch
        .mockResolvedValueOnce(stepUp('login'))
        .mockResolvedValueOnce(ok({ status: 'approved' }));
      state.readInventory = async () => {
        state.loginAnswers = [
          { login, decision: 'mine', preparedDeviceIds: [] },
        ];
        return [];
      };
      const page = renderDevices();
      expect(signIns().textContent).not.toContain(
        'Check your other devices too.',
      );
      expect(
        within(signIns()).queryByRole('button', { name: 'Remove' }),
      ).toBeNull();
      press('It’s me');
      expect(state.fetch).not.toHaveBeenCalled();
      expect(signIns().textContent).toContain(
        'Only if sam@example.test is your own. Everything under it will act as you, the Station owner, and can run commands on Station’s computer.',
      );
      press('Yes, it’s me');
      await screen.findByRole('dialog', { name: 'Confirm it’s you' });
      await waitFor(
        () =>
          expect(
            within(signIns()).getByRole('button', { name: 'Somebody else’s' }),
          ).toBeTruthy(),
        { timeout: 4000 },
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      state.authorityKey = 'member';
      state.loginAnswers = undefined;
      page.refresh();
      expect(screen.queryByText(login)).toBeNull();
      expect(screen.queryByText('Tailscale sign-ins')).toBeNull();
    });

    it('a denied device review shows the failure at the question', async () => {
      state.devices = [
        device({
          ownerConfirmation: 'unconfirmed',
          viewerCanAnswerOwner: true,
        }),
      ];
      state.fetch
        .mockResolvedValueOnce(stepUp('device'))
        .mockResolvedValueOnce(ok({ status: 'denied' }));
      renderDevices();
      const card = screen.getByRole('region', { name: /Whose is/ });
      fireEvent.click(
        within(card).getByRole('button', { name: 'This is my device' }),
      );
      fireEvent.click(
        within(card).getByRole('button', { name: 'Yes, this device is mine' }),
      );
      await screen.findByRole('dialog', { name: 'Confirm it’s you' });
      expect(
        await within(card).findByRole(
          'button',
          {
            name: 'Yes, this device is mine',
            description:
              'Your answer wasn’t saved. Try again, or answer on the computer Station runs on.',
          },
          { timeout: 4000 },
        ),
      ).toBeTruthy();
    });
  });

  describe('confirming older devices', () => {
    const phone = device({
      id: 'phone',
      name: 'Code phone',
      issuedAt: new Date(2026, 5, 12, 12).getTime(),
      approvedBy: { kind: 'device', deviceId: 'another', deviceName: 'Tablet' },
    });
    const waiting = {
      ownerConfirmation: 'unconfirmed',
      viewerCanAnswerOwner: true,
    };

    it('Not mine opens the existing removal confirmation for that phone', async () => {
      state.devices = [{ ...phone, ...waiting }];
      renderDevices();
      fireEvent.click(screen.getByRole('button', { name: 'Not mine' }));
      const dialog = await screen.findByRole('alertdialog', {
        name: 'Is Code phone not yours?',
      });
      expect(dialog.textContent).toContain(
        'It loses access right away. You can take this back later, under Removed.',
      );
      expect(
        within(dialog).getByRole('button', { name: 'Not mine' }),
      ).toBeTruthy();
      expect(state.fetch).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(state.fetch).not.toHaveBeenCalled();
    });

    it.each([
      [
        'another device',
        true,
        [],
        'Station then asks you about your other devices. ',
      ],
      [
        'automations',
        false,
        ['automations-held'],
        'Station then holds older automations until you confirm them. ',
      ],
      [
        'all of it',
        true,
        ['automations-held', 'access-tokens-waiting'],
        'Station then asks you about your other devices, and holds older automations and access tokens until you confirm them. ',
      ],
    ])(
      '“Not mine” names what waits then: %s',
      async (_what, other, kinds, says) => {
        state.devices = [
          { ...phone, ...waiting },
          ...(other ? [device({ id: 'b', name: 'Tablet', ...waiting })] : []),
        ];
        state.attentionItems = kinds.map((kind) => ({ kind }));
        renderDevices();
        const card = screen.getByRole('region', {
          name: 'Whose is Code phone?',
        });
        fireEvent.click(within(card).getByRole('button', { name: 'Not mine' }));
        const dialog = await screen.findByRole('alertdialog');
        expect(dialog.textContent).toContain(
          `It loses access right away. ${says}You can take this back later, under Removed.`,
        );
      },
    );

    it('a refused phone stays under Removed until the owner says it was theirs after all', async () => {
      const refused = {
        ...phone,
        ...waiting,
        revokedAt: new Date(2026, 5, 20, 12).getTime(),
      };
      state.devices = [device({}), refused];
      state.readInventory = async () => [
        device({}),
        { ...refused, ownerConfirmation: undefined },
      ];
      state.fetch.mockResolvedValueOnce(ok({ device: phone }));
      const job = (more: object) => ({
        enabled: true,
        wontRun: 'no-creator',
        createdBy: { userId: 'human:device:phone' },
        ...more,
      });
      // Two stand still; one is off, one runs, one is another device's.
      state.jobs = [
        job({}),
        job({}),
        job({ enabled: false }),
        job({ wontRun: undefined }),
        job({ createdBy: { userId: 'human:device:tablet' } }),
      ];
      renderDevices();
      expect(
        screen.getByRole('region', { name: 'Removed devices' }).textContent,
      ).toContain(
        'If it was yours, its older chats are yours again and its 2 automations start again.',
      );
      // It has no access, so it is no device with access, nor asked about there.
      expect(within(screen.getByRole('table')).queryByText('Code phone')).toBe(
        null,
      );
      expect(screen.queryByRole('region', { name: /Whose is/ })).toBeNull();
      const removed = screen.getByRole('region', { name: 'Removed devices' });
      fireEvent.click(
        within(removed).getByRole('button', {
          name: 'Take back: Code phone',
        }),
      );
      await waitFor(() =>
        expect(within(removed).getByRole('status').textContent).toBe(
          'Taken back. Its older chats are yours again and its 2 automations started again. To use the device, connect it again.',
        ),
      );
      expect(removed.textContent).not.toContain('Still on hold');
      const [path, init] = state.fetch.mock.calls[0]!;
      expect(String(path)).toMatch(/\/api\/pairing\/devices\/phone\/owner$/);
      expect(JSON.parse(String(init?.body))).toEqual({ decision: 'mine' });
      expect(state.fetch).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        'both',
        ['automations-held', 'access-tokens-waiting'],
        'Still on hold: other automations and access tokens.',
        ['/automations', '/station/people'],
      ],
      [
        'automations',
        ['automations-held'],
        'Still on hold: other automations.',
        ['/automations'],
      ],
      [
        'access tokens',
        ['access-tokens-waiting'],
        'Still on hold: access tokens.',
        ['/station/people'],
      ],
    ])(
      'after taking the answer back, what still waits is named and leads there: %s',
      async (_what, kinds, says, hrefs) => {
        const refused = { ...phone, ...waiting, revokedAt: Date.now() };
        state.devices = [device({}), refused];
        state.readInventory = async () => [
          device({}),
          { ...refused, ownerConfirmation: undefined },
        ];
        state.fetch.mockResolvedValueOnce(ok({ device: phone }));
        state.attentionItems = kinds.map((kind) => ({
          kind,
          openHref:
            kind === 'automations-held' ? '/automations' : '/station/people',
        }));
        renderDevices();
        const removed = screen.getByRole('region', { name: 'Removed devices' });
        expect(removed.textContent).not.toContain('Still on hold');
        fireEvent.click(
          within(removed).getByRole('button', {
            name: 'Take back: Code phone',
          }),
        );
        await waitFor(() => expect(removed.textContent).toContain(says));
        expect(
          within(removed)
            .getAllByRole('link')
            .map((link) => link.getAttribute('href')),
        ).toEqual(hrefs);
        // Opens in place, as every link in the app.
        fireEvent.click(within(removed).getAllByRole('link')[0]!);
        expect(state.navigate).toHaveBeenCalledWith(hrefs[0]);
      },
    );

    it.each([
      [0, 'its older chats are yours again.'],
      [1, 'its older chats are yours again and its automation starts again.'],
      [
        undefined,
        'its older chats are yours again and its older automations start again.',
      ],
    ])(
      'a refused phone with %s automations says what comes back',
      (count, says) => {
        state.devices = [
          device({}),
          { ...phone, ...waiting, revokedAt: Date.now() },
        ];
        state.jobs =
          count === undefined
            ? undefined
            : Array.from({ length: count }, () => ({
                enabled: true,
                wontRun: 'no-creator',
                createdBy: { userId: 'human:device:phone' },
              }));
        renderDevices();
        expect(
          screen.getByRole('region', { name: 'Removed devices' }).textContent,
        ).toContain(`If it was yours, ${says}`);
      },
    );

    it.each([
      ['nobody here may answer', { viewerCanAnswerOwner: false }],
      ['the owner answered it', { ownerConfirmation: undefined }],
      [
        'its sign-in answers it',
        {
          requester: { provider: 'tailscale-serve', login: 'sam@example.test' },
        },
      ],
    ])('a removed phone isn’t listed when %s', (_why, change) => {
      state.devices = [
        device({}),
        { ...phone, ...waiting, revokedAt: Date.now(), ...change },
      ];
      renderDevices();
      expect(
        screen.queryByRole('region', { name: 'Removed devices' }),
      ).toBeNull();
    });

    it('a phone that waits stands there once, as its question; one with a sign-in stays listed to be removed', () => {
      state.devices = [
        device({}),
        { ...phone, ...waiting },
        {
          ...phone,
          ...waiting,
          id: 'login',
          name: 'Login phone',
          requester: { provider: 'tailscale-serve', login: 'sam@example.test' },
        },
      ];
      renderDevices({ withNav: true });
      expect(
        screen.getByRole('link', { name: 'Devices with access 1' }),
      ).toBeTruthy();
      const table = within(screen.getByRole('table'));
      expect(screen.getAllByText('Code phone')).toHaveLength(1);
      expect(table.queryByText('Code phone')).toBeNull();
      const row = within(table.getByText('Login phone').closest('tr')!);
      expect(row.getByText('Waiting for your answer')).toBeTruthy();
    });

    it('with only a waiting phone the page says that nothing has access yet', () => {
      state.devices = [{ ...phone, ...waiting }];
      renderDevices({ withNav: true });
      expect(
        screen.getByRole('link', { name: 'Devices with access 0' }),
      ).toBeTruthy();
      expect(screen.queryByRole('table')).toBeNull();
      expect(
        screen.getByText('Devices appear here once you answer for them'),
      ).toBeTruthy();
    });

    it('confirms the selected phone, clears its question and lists it', async () => {
      state.devices = [
        device({}),
        { ...phone, ...waiting, effectiveScope: STANDARD },
      ];
      state.readInventory = async () => [device({}), phone];
      state.fetch.mockResolvedValueOnce(ok({ device: phone }));
      renderDevices({ withNav: true });
      expect(
        screen.getByRole('link', { name: 'Devices with access 1' }),
      ).toBeTruthy();
      expect(screen.getAllByText(phone.name)).toHaveLength(1);
      expect(
        within(screen.getByRole('table')).queryByText(phone.name),
      ).toBeNull();
      const question = screen.getByRole('region', {
        name: 'Whose is Code phone?',
      });
      expect(
        question.compareDocumentPosition(screen.getByRole('table')) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      fireEvent.click(
        within(question).getByRole('button', { name: 'This is my device' }),
      );
      expect(question.textContent).toContain(
        'Connected with a code, no sign-in.',
      );
      expect(question.textContent).toContain(
        new Date(2026, 5, 12, 12).toLocaleDateString(),
      );
      expect(question.textContent).toContain('Approved by Tablet');
      expect(state.fetch).not.toHaveBeenCalled();
      fireEvent.click(
        within(question).getByRole('button', {
          name: 'Yes, this device is mine',
        }),
      );
      await waitFor(() =>
        expect(screen.queryByRole('region', { name: /Whose is/ })).toBeNull(),
      );
      expect(state.fetch).toHaveBeenCalledExactlyOnceWith(
        'https://studio.example.test:3141/api/pairing/devices/phone/owner',
        expect.objectContaining({
          method: 'POST',
          credentials: 'include',
          requestScope: {
            apiBase: 'https://studio.example.test:3141',
            authorityKey: 'a',
          },
          body: JSON.stringify({ decision: 'mine' }),
        }),
      );
      expect(
        within(screen.getByRole('table')).getByText(phone.name),
      ).toBeTruthy();
      expect(
        await screen.findByRole('link', { name: 'Devices with access 2' }),
      ).toBeTruthy();
    });

    it('keeps a device under review listed and counted under its existing sign-in', () => {
      state.devices = [
        device({}),
        {
          ...phone,
          ownerConfirmation: 'self-binding-review',
          principalBinding: {
            provider: 'tailscale-serve',
            subject: 'sam@example.test',
          },
          viewerCanAnswerOwner: false,
        },
      ];
      state.people = [person('member', phone.id)];
      renderDevices({ withNav: true });
      expect(
        screen.getByRole('link', { name: 'Devices with access 2' }),
      ).toBeTruthy();
      const row = within(screen.getByText(phone.name).closest('tr')!);
      expect(row.getByText('Sam')).toBeTruthy();
      expect(row.getByText(/still acts as the signed-in person/i)).toBeTruthy();
      expect(screen.queryByText('Waiting for the owner’s answer')).toBeNull();
      expect(screen.queryByRole('region', { name: /Whose is/ })).toBeNull();
    });

    it('answers once from a second computer for both devices on one login and leaves the code phone waiting', async () => {
      state.hostLocal = false;
      state.thisDeviceId = 'd1';
      const login = 'casey@example.test';
      const tablet = device({ id: 'tablet', name: 'Work tablet' });
      const laptop = device({ id: 'laptop', name: 'Work laptop' });
      state.loginAnswers = [{ login, decision: 'open', preparedDeviceIds: [] }];
      const codePhone = { ...phone, ...waiting };
      state.devices = [
        device({}),
        codePhone,
        {
          ...tablet,
          ...waiting,
          requester: { provider: 'tailscale-serve', login },
        },
        {
          ...laptop,
          viewerCanAnswerOwner: true,
          ownerConfirmation: 'self-binding-review',
          principalBinding: { provider: 'tailscale-serve', subject: login },
        },
      ];
      state.readInventory = async () => [device({}), codePhone, tablet, laptop];
      state.fetch.mockResolvedValueOnce(ok({ device: laptop }));
      renderDevices();
      expect(screen.getAllByRole('region', { name: /Whose is/ })).toHaveLength(
        3,
      );
      for (const name of [tablet.name, laptop.name]) {
        const card = screen.getByRole('region', { name: `Whose is ${name}?` });
        expect(card.textContent).toContain(name);
        expect(card.textContent).toContain(
          'You can change this under Tailscale sign-ins below.',
        );
        expect(card.textContent).toContain(`Came in as ${login}`);
        expect(card.textContent).toContain(
          'Your answer covers everything under this sign-in: devices, chats and automations.',
        );
      }
      const card = screen.getByRole('region', {
        name: 'Whose is Work laptop?',
      });
      fireEvent.click(
        within(card).getByRole('button', { name: 'This is mine' }),
      );
      expect(state.fetch).not.toHaveBeenCalled();
      fireEvent.click(
        within(card).getByRole('button', { name: `Yes, ${login} is mine` }),
      );
      await waitFor(() =>
        expect(
          screen.getAllByRole('region', { name: /Whose is/ }),
        ).toHaveLength(1),
      );
      expect(
        screen.getByRole('region', { name: 'Whose is Code phone?' }),
      ).toBeTruthy();
      expect(state.fetch).toHaveBeenCalledExactlyOnceWith(
        'https://studio.example.test:3141/api/pairing/devices/laptop/owner',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ decision: 'mine' }),
        }),
      );
    });

    it.each([false, undefined])(
      'keeps the list but offers no answer without permission (%s)',
      (viewerCanAnswerOwner) => {
        state.isMobile = true;
        state.thisDeviceId = 'd1';
        state.devices = [
          device({ scope: READ_ONLY }),
          { ...phone, ...waiting, viewerCanAnswerOwner },
        ];
        renderDevices({ withNav: true });
        expect(
          screen.getByRole('link', { name: 'Devices with access 1' }),
        ).toBeTruthy();
        const card = within(screen.getByText(phone.name).closest('li')!);
        expect(card.getByText('Waiting for the owner’s answer')).toBeTruthy();
        expect(card.getByText(/on Station’s computer/)).toBeTruthy();
        expect(screen.queryByRole('region', { name: /Whose is/ })).toBeNull();
        expect(
          screen.queryByRole('button', { name: 'This is my device' }),
        ).toBeNull();
      },
    );
  });

  it('a signed-in owner phone gets sign-out help on Devices with access', async () => {
    const { fetchPairedDevices } = await vi.importActual<
      typeof import('@kontourai/station-sdk')
    >('@kontourai/station-sdk');
    const { status, body } = signedInOwnerDevice;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(body, { status })),
    );
    try {
      const failure = await fetchPairedDevices(
        'https://studio.example.test:3141',
      ).catch((error: unknown) => error);
      if (!(failure instanceof StationHttpError))
        throw new Error('Expected device list refusal');
      state.devicesError = failure;
      renderDevices();
      expect(
        await screen.findByRole('button', { name: 'Sign out on this device' }),
      ).toBeTruthy();
      expect(screen.queryByText('Device list restricted')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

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
    'opens host pairing from Connect (mobile %s)',
    (isMobile) => {
      state.isMobile = isMobile;
      consumePendingConnectionsModal();
      renderDevices();
      const connect = screen.getByRole('button', {
        name: PAIRING_LABELS.connectDevice,
      });
      expect(connect.textContent).toBe('Connect');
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
      const rename = { name: 'Rename Windows · Chrome' };
      const access = { name: 'Change access for Windows · Chrome' };
      fireEvent.click(screen.getByRole('button', rename));
      const draft = screen.getByRole('textbox', {
        name: 'New name for Windows · Chrome',
      });
      expect(document.activeElement).toBe(draft);
      expect(screen.getByText('Account: Sam')).toBeTruthy();
      expect(screen.queryByRole('button', access)).toBeNull();
      fireEvent.change(draft, { target: { value: 'Discard me' } });
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(document.activeElement).toBe(screen.getByRole('button', rename));
      fireEvent.click(screen.getByRole('button', rename));
      expect(screen.getByRole('textbox')).toHaveProperty(
        'value',
        'Windows · Chrome',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      fireEvent.click(screen.getByRole('button', access));
      expect(screen.queryByRole('button', rename)).toBeNull();
      expect(screen.getByText('Account: Sam')).toBeTruthy();
      expect(state.fetch).not.toHaveBeenCalled();
    },
  );

  it('preserves drafts and the original save precondition when a resize changes the layout', async () => {
    state.devices = [device({ scope: READ_ONLY })];
    state.fetch.mockResolvedValueOnce(ok({}));
    const { refresh } = renderDevices();
    fireEvent.click(
      screen.getByRole('button', { name: 'Rename Windows · Chrome' }),
    );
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
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Change access for Windows · Chrome',
      }),
    );
    fireEvent.click(screen.getByRole('radio', { name: /^Delegation/ }));
    state.devices = [device({ scope: STANDARD })];
    state.isMobile = false;
    refresh();
    expect(screen.getByRole('table')).toBeTruthy();
    expect(screen.getByRole('radio', { name: /^Delegation/ })).toHaveProperty(
      'checked',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save access' }));
    await waitFor(() => expect(state.fetch).toHaveBeenCalledOnce());
    expect(JSON.parse(state.fetch.mock.calls[0]![1].body)).toEqual({
      scope: [...PAIRING_SCOPE_PRESETS.delegation],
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
    // #6019: retiring the old sign-in comes last; it renders only for a
    // pinned connection, which its own tests cover.
    expect(
      nearby.compareDocumentPosition(
        screen.getByTestId('old-sign-in-retirement'),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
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

  it('lists each device by name with its person, last use and access as text, and a visible Change access', () => {
    state.people = [person('member', 'd2', READ_ONLY)];
    renderDevices();
    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row');
    // Header, two devices.
    expect(rows).toHaveLength(3);
    expect(within(rows[1]!).getByText('Windows · Chrome')).toBeTruthy();
    expect(within(rows[2]!).getByText('Phone · Safari')).toBeTruthy();
    expect(within(rows[2]!).getByText('Sam')).toBeTruthy();
    // Access reads as text; the control that edits it is its own button.
    expect(within(rows[2]!).getByText('Read-only')).toBeTruthy();
    expect(within(rows[1]!).getByText('Standard')).toBeTruthy();
    const change = within(rows[2]!).getByRole('button', {
      name: 'Change access for Phone · Safari',
    });
    expect(change.textContent).toBe('Change access');
    expect(change.getAttribute('aria-expanded')).toBe('false');
  });

  it('says when each device connected as a short date, never an issued stamp', () => {
    renderDevices();
    expect(screen.getByText(/^Connected Nov 18\b/)).toBeTruthy();
    expect(screen.getByText(/^Connected Oct 3\b/)).toBeTruthy();
    expect(screen.queryByText(/Issued/)).toBeNull();
  });

  it('stacks the same facts as cards on a phone, each ending in Change access', () => {
    state.isMobile = true;
    renderDevices();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getAllByText('Last used')).toHaveLength(2);
    expect(screen.getByText('Windows · Chrome')).toBeTruthy();
    expect(
      screen.getAllByRole('button', { name: /^Change access for / }),
    ).toHaveLength(2);
  });

  it('never lists a revoked device as one with access', () => {
    state.devices = [
      ...state.devices,
      device({ id: 'd3', name: 'Old laptop', revokedAt: Date.now() }),
    ];
    renderDevices({ withNav: true });
    expect(
      screen.getByRole('link', { name: 'Devices with access 2' }),
    ).toBeTruthy();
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
        screen.getByRole('button', { name: 'Rename Windows · Chrome' }),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Rename Phone · Safari' }),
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
        screen.getByRole('button', { name: 'Rename Phone · Safari' }),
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
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Change access for Phone · Safari',
        }),
      );
      fireEvent.click(screen.getByRole('radio', { name: /Standard/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save access' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_600);
      });
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Nothing was applied');
      // In the editor of the device it concerns.
      const editor = screen
        .getByRole('group', { name: 'Access for Phone · Safari' })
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
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Change access for Windows · Chrome',
        }),
      );
      fireEvent.click(screen.getByRole('radio', { name: /Read-only/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save access' }));
      await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
      const trigger = await screen.findByRole('button', {
        name: 'Change access for Windows · Chrome',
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
      const change = { name: 'Change access for Windows · Chrome' };
      fireEvent.click(screen.getByRole('button', change));
      fireEvent.click(screen.getByRole('radio', { name: /^Read-only/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save access' }));
      expect((await screen.findByRole('alert')).textContent).toContain(
        'changed somewhere else',
      );
      expect(screen.getByRole('radio', { name: /^Read-only/ })).toHaveProperty(
        'checked',
        true,
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'Cancel access change' }),
      );
      fireEvent.click(screen.getByRole('button', change));
      expect(screen.getByRole('radio', { name: /^Delegation/ })).toHaveProperty(
        'checked',
        true,
      );
      expect(
        screen.getByRole('button', { name: 'Save access' }),
      ).toHaveProperty('disabled', true);
      expect(state.fetch).toHaveBeenCalledOnce();
    });

    it('leaves the next device draft focused when the first save completes', async () => {
      let finishSave!: (response: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        finishSave = resolve;
      });
      state.fetch.mockReturnValueOnce(pending);
      renderDevices();
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Change access for Windows · Chrome',
        }),
      );
      fireEvent.click(screen.getByRole('radio', { name: /^Read-only/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save access' }));
      expect(state.fetch).toHaveBeenCalledOnce();
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Change access for Phone · Safari',
        }),
      );
      const draft = screen.getByRole('radio', { name: /^Delegation/ });
      draft.focus();
      fireEvent.click(draft);
      await act(async () => finishSave(ok()));
      expect(screen.getByRole('radio', { name: /^Delegation/ })).toHaveProperty(
        'checked',
        true,
      );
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
      fireEvent.click(
        screen.getByRole('button', { name: 'Change access for Studio' }),
      );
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
      fireEvent.click(
        screen.getByRole('button', { name: 'Change access for Studio' }),
      );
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
      fireEvent.click(
        screen.getByRole('button', { name: 'Change access for Studio' }),
      );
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
        screen.getByRole('button', { name: 'Change access for Studio' }),
      ).toBeTruthy();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(state.fetch).not.toHaveBeenCalled();
    });

    it('removes through the existing revoke route, only after a confirmation that names the device', async () => {
      state.fetch.mockResolvedValueOnce(ok({}));
      renderDevices();
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Change access for Windows · Chrome',
        }),
      );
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
        screen.getByRole('button', {
          name: 'Change access for Windows · Chrome',
        }),
      );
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
          screen.getByRole('button', {
            name: 'Change access for Windows · Chrome',
          }),
        );
        fireEvent.click(
          screen.getByRole('button', { name: 'Remove Windows · Chrome' }),
        );
        const confirm = await screen.findByRole('alertdialog');
        expect(
          within(confirm).getByText(
            'This browser loses access to Studio Mac immediately. To use it here again you will need a new sign-in link or code.',
          ),
        ).toBeTruthy();
        expect(state.removed).not.toHaveBeenCalled();
        fireEvent.click(
          within(confirm).getByRole('button', { name: 'Remove' }),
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

    it('leaves Save off for an unchanged selection, and keeps access:manage when the base level changes', async () => {
      state.devices = [
        device({ id: 'host', name: 'This browser', scope: LAUNCHER_DEFAULT }),
      ];
      state.fetch.mockResolvedValueOnce(ok({}));
      renderDevices();
      fireEvent.click(
        screen.getByRole('button', { name: 'Change access for This browser' }),
      );
      const save = screen.getByRole('button', { name: 'Save access' });
      // Nothing changed, so there is nothing to send.
      expect((save as HTMLButtonElement).disabled).toBe(true);

      fireEvent.click(
        screen.getByRole('radio', { name: /^Read-only.*without replying/ }),
      );
      expect(
        screen.getByRole('button', {
          name: 'Save access',
          description: 'Saving keeps Manage access.',
        }),
      ).toBe(save);
      expect((save as HTMLButtonElement).disabled).toBe(false);
      // Choosing it back is no change either.
      fireEvent.click(screen.getByRole('radio', { name: /^Standard/ }));
      expect((save as HTMLButtonElement).disabled).toBe(true);

      fireEvent.click(screen.getByRole('radio', { name: /Read-only/ }));
      fireEvent.click(save);
      await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
      const body = JSON.parse(state.fetch.mock.calls[0]![1].body) as {
        scope: string[];
        expectedScope: string;
      };
      expect(body.scope).toEqual(['orchestration:read', 'access:manage']);
      expect(body.expectedScope).toBe(LAUNCHER_DEFAULT);
    });

    it('keeps device administration and home control through a base-level edit', async () => {
      const held = `${STANDARD} access:devices home:control`;
      state.devices = [
        device({ id: 'admin', name: 'Admin phone', scope: held }),
      ];
      state.fetch.mockResolvedValueOnce(ok({}));
      renderDevices();
      fireEvent.click(
        screen.getByRole('button', { name: 'Change access for Admin phone' }),
      );
      fireEvent.click(screen.getByRole('radio', { name: /Delegation/ }));
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Save access',
          description: 'Saving keeps Manage device access and Home control.',
        }),
      );
      await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
      const { scope } = JSON.parse(state.fetch.mock.calls[0]![1].body) as {
        scope: string[];
      };
      expect(scope).toEqual([
        'orchestration:read',
        'orchestration:operate',
        'access:devices',
        'home:control',
      ]);
    });
  });

  it.each([false, true])(
    'opens a read-only permission summary without starting an edit (phone %s)',
    (mobile) => {
      state.isMobile = mobile;
      state.devices = [device({ effectiveScope: READ_ONLY })];
      state.people = [person('member')];
      const { refresh } = renderDevices();
      const button = () =>
        screen.getByRole('button', {
          name: 'Permissions for Windows · Chrome',
        });
      expect(button().getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(button());
      const summary = screen.getByRole('region', {
        name: 'Permissions for Windows · Chrome',
      });
      expect(summary.id).toBe(button().getAttribute('aria-controls'));
      expect(summary.textContent).toContain('Current permissions');
      expect(summary.textContent).toContain('Read');
      expect(summary.textContent).not.toContain('Terminal');
      expect(screen.queryByRole('radio')).toBeNull();
      state.isMobile = !mobile;
      refresh();
      expect(button().getAttribute('aria-expanded')).toBe('true');
      fireEvent.click(button());
      expect(
        screen.queryByRole('region', {
          name: 'Permissions for Windows · Chrome',
        }),
      ).toBeNull();
      expect(state.fetch).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    'lets a viewer inspect an incoming Station with Enter and Space without gaining edit controls (phone %s)',
    async (mobile) => {
      const user = userEvent.setup();
      state.isMobile = mobile;
      state.peopleReadable = false;
      state.devices = [
        device({
          name: 'Studio',
          kind: 'delegation',
          viewerCanRename: false,
          viewerCanRevoke: false,
          effectiveScope: READ_ONLY,
        }),
      ];
      renderDevices();
      const name = 'Permissions for Studio';
      const toggle = screen.getByRole('button', { name });
      act(() => toggle.focus());
      await user.keyboard('{Enter}');
      const details = screen.getByRole('region', { name });
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(toggle.getAttribute('aria-controls')).toBe(details.id);
      expect(document.activeElement).toBe(toggle);
      expect(details.textContent).toContain('Read');
      expect(details.textContent).not.toContain('Terminal');
      expect(
        screen.queryByRole('button', {
          name: /^(Change access for|Rename|Revoke access for) Studio$/,
        }),
      ).toBeNull();
      expect(screen.queryByRole('radio')).toBeNull();
      await user.keyboard(' ');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(toggle.hasAttribute('aria-controls')).toBe(false);
      expect(screen.queryByRole('region', { name })).toBeNull();
      expect(document.activeElement).toBe(toggle);
      expect(state.fetch).not.toHaveBeenCalled();
    },
  );

  it('keeps only still-readable permissions open when a device leaves and returns', () => {
    const { refresh } = renderDevices();
    const laptop = 'Permissions for Windows · Chrome';
    const phone = 'Permissions for Phone · Safari';
    for (const name of [laptop, phone]) {
      fireEvent.click(screen.getByRole('button', { name }));
      expect(screen.getByRole('region', { name })).toBeTruthy();
    }
    const both = state.devices;
    state.devices = both.slice(1);
    refresh();
    expect(screen.queryByRole('button', { name: laptop })).toBeNull();
    expect(screen.getByRole('region', { name: phone })).toBeTruthy();
    state.devices = both;
    refresh();
    expect(
      screen
        .getByRole('button', { name: laptop })
        .getAttribute('aria-expanded'),
    ).toBe('false');
    expect(screen.getByRole('region', { name: phone })).toBeTruthy();
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it('closes the disclosure when the device inventory becomes restricted', () => {
    const { refresh } = renderDevices();
    const name = 'Permissions for Windows · Chrome';
    fireEvent.click(screen.getByRole('button', { name }));
    expect(screen.getByRole('region', { name })).toBeTruthy();
    expect(
      screen.queryByRole('region', { name: 'Permissions for Phone · Safari' }),
    ).toBeNull();

    state.devicesError = new StationHttpError(403, 'Forbidden');
    refresh();
    expect(screen.getByText('Device list restricted')).toBeTruthy();
    expect(screen.queryByRole('region', { name })).toBeNull();
    expect(screen.queryByRole('button', { name })).toBeNull();

    state.devicesError = null;
    refresh();
    expect(
      screen.getByRole('button', { name }).getAttribute('aria-expanded'),
    ).toBe('false');
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it('drops expanded permissions and the draft when the same device ID appears under another account', () => {
    state.devices = [
      device({
        scope: STANDARD,
        principalBinding: { kind: 'account', displayName: 'Sam' },
      }),
    ];
    const { refresh } = renderDevices({ withNav: true });
    const button = () =>
      screen.getByRole('button', { name: 'Permissions for Windows · Chrome' });
    fireEvent.click(button());
    const summary = screen.getByRole('region', {
      name: 'Permissions for Windows · Chrome',
    });
    expect(summary.textContent).toContain('Saved permissions');
    expect(summary.textContent).toContain('This person can’t open a terminal.');
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Change access for Windows · Chrome',
      }),
    );
    expect(screen.getByRole('button', { name: 'Save access' })).toBeTruthy();
    state.authorityKey = 'another';
    state.devices = [device({ scope: READ_ONLY, effectiveScope: READ_ONLY })];
    refresh();
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Save access' })).toBeNull();
    expect(screen.queryByText(/Account: Sam/)).toBeNull();
    fireEvent.click(button());
    expect(
      screen.getByRole('region', { name: 'Permissions for Windows · Chrome' })
        .textContent,
    ).not.toContain('Terminal');
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it('keeps suspended devices manageable and shows only their saved permissions', () => {
    state.devices = [
      device({
        suspended: { by: 'managed-policy', organization: 'Studio' },
        effectiveScope: READ_ONLY,
      }),
    ];
    renderDevices({ withNav: true });
    expect(
      screen.getByRole('link', { name: 'Devices with access 0' }),
    ).toBeTruthy();
    expect(screen.getByText('Suspended by policy')).toBeTruthy();
    const name = 'Permissions for Windows · Chrome';
    fireEvent.click(screen.getByRole('button', { name }));
    const details = screen.getByRole('region', { name });
    expect(details.textContent).toContain('Suspended by Studio’s policy.');
    expect(details.textContent).toContain('Saved permissions');
    expect(details.textContent).toContain('Terminal');
    expect(screen.queryByText(/caps this device/)).toBeNull();
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['', 'No permissions'],
    ['future:grant', 'Permission details unavailable'],
  ])(
    'distinguishes an empty effective grant from an unknown grant (%s)',
    (effectiveScope, label) => {
      state.devices = [device({ effectiveScope })];
      renderDevices();
      expect(screen.getByText(label)).toBeTruthy();
      const name = 'Permissions for Windows · Chrome';
      fireEvent.click(screen.getByRole('button', { name }));
      const details = screen.getByRole('region', { name });
      expect(details.textContent).toContain(label);
      expect(details.textContent).not.toContain('Terminal');
      expect(document.body.textContent).not.toContain('future:grant');
      expect(!!screen.queryByText(/caps this device/)).toBe(
        effectiveScope === '',
      );
      expect(state.fetch).not.toHaveBeenCalled();
    },
  );

  it('does not advertise a waiting device’s saved grant as current permissions', () => {
    state.devices = [
      device({
        ownerConfirmation: 'unconfirmed',
        viewerCanAnswerOwner: false,
        effectiveScope: STANDARD,
      }),
    ];
    renderDevices();
    expect(
      screen.queryByRole('button', {
        name: 'Permissions for Windows · Chrome',
      }),
    ).toBeNull();
    expect(screen.getByText('Waiting for the owner’s answer')).toBeTruthy();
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
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Change access for Windows · Chrome',
        }),
      );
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
        const trigger = { name: 'Change access for Windows · Chrome' };
        fireEvent.click(screen.getByRole('button', trigger));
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
        fireEvent.click(screen.getByRole('button', trigger));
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
        fireEvent.click(
          screen.getByRole('button', {
            name: 'Change access for Windows · Chrome',
          }),
        );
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
        fireEvent.click(
          screen.getByRole('button', {
            name: 'Change access for Windows · Chrome',
          }),
        );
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
