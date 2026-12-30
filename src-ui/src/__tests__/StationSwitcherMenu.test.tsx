/** @vitest-environment jsdom */

import { resolve } from 'node:path';
import type { SavedConnection } from '@kontourai/station-connect';
import {
  DEVICE_PAIRING_SCOPE,
  PAIRING_SCOPE_PRESETS,
  PAIRING_SCOPES,
} from '@kontourai/station-contracts';
import type { ManagedPolicySummary } from '@kontourai/station-contracts/managed-policy-status';
import { chromium } from '@playwright/test';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import StationSwitcherMenu from '../components/header/StationSwitcherMenu';

const previews = vi.hoisted(() => new Set<string>());
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => previews,
}));
// #4519: the managed limit, set per test.
const managed = vi.hoisted(() => ({
  limit: undefined as ManagedPolicySummary | undefined,
}));
vi.mock('../hooks/useManagedRemoteClientsRefusal', () => ({
  useManagedRemoteClientsLimit: () => managed.limit,
}));
// What the Station answers about this phone's own credential, set per test.
// The real hook runs over it, so a read that has not come back is a read that
// has not come back.
type Grant =
  | { kind: 'operator' }
  | { kind: 'device'; deviceId: string; grantedScopes: string[] };
const access = vi.hoisted(() => ({
  grant: undefined as Grant | undefined,
  /** Hold the answer until `release` is called. */
  hold: false,
  release: undefined as (() => void) | undefined,
  asked: 0,
  /** The authority read itself fails. */
  fail: false,
  /**
   * What the Station's pairing authority answers this credential: a remote
   * phone is refused (even holding a device-management scope); the browser the
   * launcher signed in on the Station's own computer is accepted.
   */
  pairing: 'refused' as 'accepted' | 'refused' | 'failed' | 'unavailable',
  holdPairing: false,
  releasePairing: undefined as (() => void) | undefined,
  pairingAsked: 0,
}));
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://one.example.test',
    authorityKey: 'test-authority',
    isCurrent: () => true,
  }),
}));
vi.mock('@kontourai/station-sdk/authority-observation', () => ({
  getAuthorityObservation: () => {
    access.asked += 1;
    if (access.fail) return Promise.reject(new Error('refused'));
    const answer = { grant: access.grant };
    if (!access.hold) return Promise.resolve(answer);
    return new Promise((resolve) => {
      access.release = () => resolve(answer);
    });
  },
}));
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  getJson: (url: string) => {
    if (!url.endsWith('/api/pairing/endpoint-suggestions'))
      throw new Error(`unexpected read ${url}`);
    access.pairingAsked += 1;
    const answer = () => {
      if (access.pairing === 'failed') throw new TypeError('Failed to fetch');
      if (access.pairing === 'unavailable')
        return Response.json({ error: 'unavailable' }, { status: 503 });
      return access.pairing === 'accepted'
        ? Response.json({ endpoints: [], source: 'tailscale-serve' })
        : Response.json(
            { error: 'forbidden', code: 'insufficient_scope' },
            { status: 403 },
          );
    };
    if (!access.holdPairing) return Promise.resolve().then(answer);
    return new Promise((resolve, reject) => {
      access.releasePairing = () => {
        try {
          resolve(answer());
        } catch (error) {
          reject(error);
        }
      };
    });
  },
}));
// Whether this browser keeps copies, and whether the reader was asked for.
const copies = vi.hoisted(() => ({ kept: false, open: vi.fn() }));
vi.mock('../hooks/useSavedCopies', () => ({
  useSavedCopies: (wanted: boolean) => wanted && copies.kept,
}));
vi.mock('../lib/offlineReader', () => ({ openOfflineReader: copies.open }));
// What Copy diagnostics puts on the clipboard.
const clipboard = vi.hoisted(() => ({ copy: vi.fn(async () => true) }));
vi.mock('../lib/clipboard', () => ({ copyToClipboard: clipboard.copy }));
// The "See all on the Station page" link navigates in place.
const navigation = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: navigation.navigate }),
}));

import { OPEN_STATION_DETAILS_EVENT } from '../components/notifications/stationDetailsEvents';
import { BANNER_IDS, bannerStore } from '../contexts/banner-store';
import { navigationStore } from '../contexts/navigation-store';
import { toastStore } from '../contexts/ToastContext';
import { MOBILE_MEDIA_QUERY } from '../hooks/useIsMobile';
import { stationQueryDefaults } from '../lib/queryDefaults';
import { recordStationUse } from '../lib/recentStations';
import {
  forgetStationProbe,
  isProbeable,
  probeStation,
} from '../lib/stationSwitcher';

const station: SavedConnection = {
  profileVersion: 4,
  id: 'one',
  name: 'Workstation',
  url: 'https://one.example.test',
  endpoints: [
    {
      endpointVersion: 1,
      id: 'one-endpoint',
      url: 'https://one.example.test',
      kind: 'manual',
      priority: 0,
    },
  ],
  selectedEndpointId: 'one-endpoint',
  accessMethods: [
    {
      accessVersion: 1,
      id: 'one-access',
      kind: 'direct-http',
      endpointId: 'one-endpoint',
    },
  ],
  selectedAccessMethodId: 'one-access',
  environmentId: null,
  authProtocolVersion: null,
  credentialRef: {
    credentialVersion: 1,
    kind: 'connection',
    id: 'one-credential',
  },
  capabilities: null,
  credentialState: 'saved',
};
const laptop: SavedConnection = {
  ...station,
  id: 'two',
  credentialRef: {
    credentialVersion: 1,
    kind: 'connection',
    id: 'two-credential',
  },
  name: 'Laptop',
  url: 'https://two.example.test',
  endpoints: [
    {
      endpointVersion: 1,
      id: 'two-endpoint',
      url: 'https://two.example.test',
      kind: 'manual',
      priority: 0,
    },
  ],
  selectedEndpointId: 'two-endpoint',
  accessMethods: [
    {
      accessVersion: 1,
      id: 'two-access',
      kind: 'direct-http',
      endpointId: 'two-endpoint',
    },
  ],
  selectedAccessMethodId: 'two-access',
};
const unregister: Array<() => void> = [];
const reachable = new Set<string>();
/** Origins answering something other than a readable Station handshake. */
const answers = new Map<string, (init?: RequestInit) => Response>();
const fetchMock = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const origin = new URL(String(input)).origin;
    const answer = answers.get(origin);
    if (answer) return answer(init);
    if (reachable.has(origin))
      return Response.json({
        schemaVersion: 1,
        environmentId: `env-${origin}`,
      });
    throw new TypeError('Failed to fetch');
  },
);
/** What the Station UI proxy answers while its host is down or restarting. */
const hostDown = () =>
  Response.json({ ready: false, status: 'unavailable' }, { status: 503 });
/**
 * A UI proxy whose host is down, seen cross-origin: its 503 carries no CORS
 * headers, so a readable request fails and only an opaque one gets through.
 */
const opaqueOnly = (init?: RequestInit) => {
  if (init?.mode !== 'no-cors') throw new TypeError('Failed to fetch');
  return new Response(null, { status: 200 });
};
beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  window.localStorage.clear();
  navigation.navigate.mockClear();
  previews.clear();
  access.grant = undefined;
  access.hold = false;
  access.release = undefined;
  access.asked = 0;
  access.fail = false;
  access.pairing = 'refused';
  access.holdPairing = false;
  access.releasePairing = undefined;
  access.pairingAsked = 0;
  clipboard.copy.mockClear();
  clipboard.copy.mockResolvedValue(true);
  bannerStore.reset();
  copies.kept = false;
  copies.open.mockClear();
  onlineManager.setOnline(true);
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  bannerStore.reset();
  unregister.splice(0).forEach((remove) => remove());
  for (const connection of [station, laptop, ...extras])
    forgetStationProbe(connection.url);
  reachable.clear();
  answers.clear();
  fetchMock.mockClear();
  vi.unstubAllGlobals();
});

function named(id: string, name: string): SavedConnection {
  const url = `https://${id}.example.test`;
  return {
    ...laptop,
    id,
    name,
    url,
    endpoints: [{ ...laptop.endpoints[0], id: `${id}-endpoint`, url }],
    selectedEndpointId: `${id}-endpoint`,
  };
}
const extras = [
  named('three', 'Build box'),
  named('four', 'Media server'),
  named('five', 'Old dev'),
];

type MenuProps = ComponentProps<typeof StationSwitcherMenu>;

function openMenu(
  connections: SavedConnection[] = [station, laptop],
  props: Partial<MenuProps> = {},
  client: QueryClient = new QueryClient(),
) {
  const anchor = document.createElement('button');
  document.body.append(anchor);
  anchor.focus();
  const select = vi.fn(async (_connection: SavedConnection) => {});
  const close = vi.fn();
  const manage = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <StationSwitcherMenu
        anchor={anchor}
        connections={connections}
        activeConnectionId="one"
        activeStatus="connected"
        activeStatusLabel="Connected"
        onSelect={select}
        onClose={close}
        onManage={manage}
        {...props}
      />
    </QueryClientProvider>,
  );
  unregister.push(() => anchor.remove());
  return { select, close, manage };
}

/** A Station row in the Switch to list, by the name it is saved under. */
function row(name: string | RegExp) {
  return screen.getByRole('menuitem', { name });
}
const stationRows = () =>
  [...document.querySelectorAll<HTMLElement>('[data-station-row]')].map(
    (item) => item.querySelector('.station-switcher__name')?.textContent,
  );
const stubCoarsePointer = () =>
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: query === '(pointer: coarse)',
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );

test('the header names the Station in use, with its state, how it is reached and when it was checked', () => {
  openMenu([station, laptop], { activeCheckedAt: Date.now() });
  const header = document.querySelector('.station-switcher__header');
  expect(header?.querySelector('.station-switcher__name')?.textContent).toBe(
    'Workstation',
  );
  // The same words the Station page uses for how it is reached, without "Reached".
  expect(header?.querySelector('.station-switcher__state')?.textContent).toBe(
    'Connected · at one.example.test · checked just now',
  );
  // The Station in use is the header, not a row to switch to.
  expect(stationRows()).toEqual(['Laptop']);
});

test('the header says Reconnecting… while the Station is, and names the state it is in', () => {
  openMenu([station, laptop], {
    activeStatus: 'connecting',
    activeStatusLabel: 'Reconnecting…',
  });
  expect(document.querySelector('.station-switcher__state')?.textContent).toBe(
    'Reconnecting… · at one.example.test',
  );
});

test('names the active seeded Station the way the chip does', () => {
  openMenu(
    [
      { ...station, name: 'Default' },
      { ...laptop, name: 'Default' },
    ],
    { activeDisplayName: 'Kontour' },
  );
  expect(
    document.querySelector('.station-switcher__header .station-switcher__name')
      ?.textContent,
  ).toBe('Kontour');
  // The peer's host is unknown here, so it keeps its saved name.
  expect(stationRows()).toEqual(['Default']);
});

test('Switch to says how many Stations this browser saved, and lists only the others', () => {
  openMenu([station, laptop, extras[0]]);
  const scope = document.querySelector('.station-switcher__scope');
  expect(scope?.textContent).toBe('Switch to on this device · 2');
  expect(stationRows()).toEqual(['Laptop', 'Build box']);
});

test('a row ends with one state word: Checking… until it answers, then Online', async () => {
  reachable.add('https://two.example.test');
  openMenu();
  const checking = row('Laptop, Checking…');
  expect(
    checking.querySelector('.station-switcher__word--muted')?.textContent,
  ).toBe('Checking…');
  const online = await screen.findByRole('menuitem', {
    name: 'Laptop, Online',
  });
  expect(online.querySelector('.station-switcher__word')?.textContent).toBe(
    'Online',
  );
  // No health sentence, no age: the Station page has the reasons.
  expect(online.textContent).toBe('Laptop Online');
  expect(screen.queryByText(/checked/)).toBeNull();
  // The active Station is not probed: its own status is already live.
  expect(fetchMock).toHaveBeenCalledOnce();
});

test('an unreachable Station reads Unreachable, greyed out, and is never switched to', async () => {
  const { select } = openMenu();
  const down = await screen.findByRole('menuitem', {
    name: 'Laptop, Unreachable',
  });
  expect(down.textContent).toBe('Laptop Unreachable');
  expect((down as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(down);
  expect(select).not.toHaveBeenCalled();
});

test('a Station whose host is down behind its UI proxy reads Unreachable and is never switched to', async () => {
  // The defect: an opaque probe counted the proxy's own 503 as Online.
  answers.set('https://two.example.test', hostDown);
  const { select } = openMenu();
  const recovering = await screen.findByRole('menuitem', {
    name: 'Laptop, Unreachable',
  });
  expect(recovering.textContent).toBe('Laptop Unreachable');
  expect(recovering.querySelector('[aria-label="error"]')).not.toBeNull();
  fireEvent.click(recovering);
  expect(select).not.toHaveBeenCalled();
});

test('a Station that refused this device reads Needs access, and its handshake answering does not make it Online', async () => {
  const refused = {
    ...laptop,
    lastError: {
      reason: 'authentication-failed' as const,
      at: Date.now() - 5 * 60_000,
    },
  };
  reachable.add('https://two.example.test');
  openMenu([station, refused]);
  expect(row('Laptop, Needs access')).toBeTruthy();
  await act(async () => {
    await probeStation(refused.url);
  });
  expect(row('Laptop, Needs access')).toBeTruthy();
  expect(
    row(/^Laptop/).querySelector('[aria-label="needs pairing"]'),
  ).not.toBeNull();
});

test('an answer this page cannot read is not shown as Online, and stays selectable', async () => {
  answers.set('https://two.example.test', opaqueOnly);
  const { select } = openMenu();
  const unconfirmed = await screen.findByRole('menuitem', {
    name: 'Laptop, Needs access',
  });
  expect(screen.queryByText('Online')).toBeNull();
  // Switching verifies access itself and says what failed.
  expect((unconfirmed as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(unconfirmed);
  expect(select).toHaveBeenCalledOnce();
});

test('a Station that is not running reads Unreachable and is never switched to', () => {
  const stopped: SavedConnection = {
    ...named('local', 'Local Station'),
    injected: true,
    injectedStatus: 'stopped',
  };
  const { select } = openMenu([station, laptop, extras[0], extras[1], stopped]);
  expect(row('Local Station, Unreachable')).toBeTruthy();
  const filter = screen.getByRole('searchbox', { name: 'Find a Station' });
  fireEvent.change(filter, { target: { value: 'local' } });
  fireEvent.keyDown(filter, { key: 'Enter' });
  expect(select).not.toHaveBeenCalled();
});

test('a Station this page cannot probe shows no state it has not learned', () => {
  // A broker route is never probed directly, so its saved result is all there is.
  const brokered = {
    ...laptop,
    brokerRoute: {
      routeId: 'route-1',
    } as unknown as SavedConnection['brokerRoute'],
    lastError: {
      reason: 'server-restarted' as const,
      at: Date.now() - 3 * 3_600_000,
    },
  };
  expect(isProbeable(brokered)).toBe(false);
  openMenu([station, brokered]);
  expect(row('Laptop, Unreachable')).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalled();
});

test('with one Station, Manage fleet does not appear', () => {
  openMenu([station]);
  expect(screen.queryByRole('menuitem', { name: 'Manage fleet' })).toBeNull();
});

test('a second saved Station brings Manage fleet, whatever the host lists', () => {
  openMenu([station, laptop]);
  expect(screen.getByRole('menuitem', { name: 'Manage fleet' })).toBeTruthy();
});

test('Manage fleet opens the current Station’s Fleet without switching profiles', () => {
  const { close, select } = openMenu([station, laptop]);
  fireEvent.click(row('Manage fleet'));
  expect(navigationStore.getSnapshot().pathname).toBe('/station/fleet');
  expect(close).toHaveBeenCalledOnce();
  expect(select).not.toHaveBeenCalled();
});

test('Manage fleet explains why it kept a draft on Home', () => {
  const toast = vi.spyOn(toastStore, 'upsert');
  const block = (event: WindowEventMap['station:manage-fleet']) => {
    event.preventDefault();
    event.detail.blocked = 'project';
  };
  window.addEventListener('station:manage-fleet', block);
  try {
    openMenu([station, laptop]);
    const before = navigationStore.getSnapshot().pathname;
    fireEvent.click(row('Manage fleet'));
    expect(navigationStore.getSnapshot().pathname).toBe(before);
    expect(toast).toHaveBeenCalledWith({
      message: 'Check the Project for this draft before opening Fleet.',
    });
  } finally {
    window.removeEventListener('station:manage-fleet', block);
    toast.mockRestore();
  }
});

test('beside the Stations, offers Connect a device, Manage fleet and Manage Station', async () => {
  const connect = vi.fn();
  access.grant = { kind: 'operator' };
  // The test now waits for the eligibility answer, long enough for the Laptop
  // probe to settle. A Station that answers keeps its focused row enabled; an
  // unreachable one went disabled, which closed the menu a second time.
  reachable.add('https://two.example.test');
  const { close, manage } = openMenu([station, laptop], {
    onConnectDevice: connect,
  });
  await screen.findByRole('menuitem', { name: 'Connect a device' });
  const menu = screen.getByRole('menu', { name: 'Choose Station' });
  // The Laptop row's state word depends on how far its probe got; the list is
  // the subject here.
  expect(
    within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent?.replace(/ (Checking…|Online)$/, '')),
  ).toEqual(['Laptop', 'Connect a device', 'Manage fleet', 'Manage Station']);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Connect a device' }));
  expect(connect).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Manage Station' }));
  expect(manage).toHaveBeenCalledOnce();
});

test('what moved to the Station page is not in the menu: Forget, Details and the Stations dialog', async () => {
  const down = {
    ...laptop,
    lastError: { reason: 'unreachable' as const, at: Date.now() },
  };
  openMenu([station, down, ...extras], {
    onConnectDevice: vi.fn(),
    activeStatus: 'error',
    activeStatusLabel: 'Offline',
  });
  await screen.findAllByRole('menuitem', { name: /Unreachable/ });
  for (const name of [
    /^Forget/,
    /^Details/,
    /Station details/,
    'Manage Stations',
    'Pair phone',
    'Connect another device',
  ])
    expect(screen.queryByRole('menuitem', { name })).toBeNull();
  expect(screen.queryByText('×')).toBeNull();
  // Delete on a row forgets nothing now.
  fireEvent.keyDown(row(/^Laptop/), { key: 'Delete' });
  expect(screen.queryByText('Forget on this device?')).toBeNull();
});

test('with Offline the menu leads with Retry above Switch to', () => {
  const retry = vi.fn();
  openMenu([station, laptop], {
    activeStatus: 'error',
    activeStatusLabel: 'Offline',
    onRetry: retry,
  });
  const button = screen.getByRole('button', { name: 'Retry' });
  const scope = document.querySelector('.station-switcher__scope') as Element;
  expect(
    button.compareDocumentPosition(scope) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(button);
  expect(retry).toHaveBeenCalledOnce();
});

describe('Offline', () => {
  const offline = {
    activeStatus: 'error',
    activeStatusLabel: 'Offline',
    onRetry: vi.fn(),
  } satisfies Partial<MenuProps>;
  const names = () =>
    screen.getAllByRole('button').map((button) => button.textContent);

  test('a device without a network says so, offers its copies first and no Retry', () => {
    copies.kept = true;
    onlineManager.setOnline(false);
    const { close } = openMenu([station, laptop], offline);
    expect(
      screen.getByText('Offline · this device has no network'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    const read = screen.getByRole('button', { name: 'Read saved copies' });
    expect(names().find((name) => name !== '')).toBe('Read saved copies');
    fireEvent.click(read);
    expect(close).toHaveBeenCalledOnce();
    expect(copies.open).toHaveBeenCalledOnce();
  });

  test('another Station’s state is not claimed without a network', () => {
    onlineManager.setOnline(false);
    openMenu([station, laptop], offline);
    const row = screen.getByRole('menuitem', { name: /^Laptop/ });
    expect(row.textContent?.trim()).toBe('Laptop');
    expect(row.getAttribute('aria-label')).toContain('without a network');
  });

  test('a Station that can’t be reached keeps Retry, after the copies', () => {
    copies.kept = true;
    openMenu([station, laptop], offline);
    expect(screen.queryByText(/no network/)).toBeNull();
    const [read, retry] = ['Read saved copies', 'Retry'].map((name) =>
      screen.getByRole('button', { name }),
    );
    expect(
      read.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test('without copies, or while connected, none are offered', () => {
    openMenu([station, laptop], offline);
    expect(
      screen.queryByRole('button', { name: 'Read saved copies' }),
    ).toBeNull();
    cleanup();
    copies.kept = true;
    openMenu([station, laptop]);
    expect(
      screen.queryByRole('button', { name: 'Read saved copies' }),
    ).toBeNull();
  });

  test('a Station on this computer that stopped is not the network’s fault', () => {
    onlineManager.setOnline(false);
    const local = { ...station, url: 'http://localhost:3141' };
    openMenu([local, laptop], offline);
    expect(screen.queryByText(/no network/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

test('a connected Station offers no Retry', () => {
  openMenu([station, laptop], { onRetry: vi.fn() });
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

test('opening on a failed Station focuses Retry first, even beside a filter', () => {
  openMenu([station, laptop, ...extras], {
    activeStatus: 'error',
    activeStatusLabel: 'Offline',
    onRetry: vi.fn(),
  });
  expect(
    screen.getByRole('searchbox', { name: 'Find a Station' }),
  ).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: 'Retry' }),
  );
});

test('a touch screen opening on a failed Station also starts on Retry', () => {
  stubCoarsePointer();
  recordStationUse('two');
  recordStationUse('one');
  openMenu([station, laptop], {
    activeStatus: 'error',
    activeStatusLabel: 'Offline',
    onRetry: vi.fn(),
  });
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: 'Retry' }),
  );
});

describe('Copy diagnostics', () => {
  const failed = {
    activeStatus: 'error',
    activeStatusLabel: 'Offline',
    onRetry: vi.fn(),
    activeReason: 'unreachable',
    activeCheckedAt: Date.UTC(2026, 11, 4, 12, 0, 0),
  } satisfies Partial<MenuProps>;

  test('sits directly under Retry while the Station cannot connect', () => {
    openMenu([station, laptop], failed);
    const retry = screen.getByRole('button', { name: 'Retry' });
    const copy = screen.getByRole('button', { name: 'Copy diagnostics' });
    expect(retry.nextElementSibling).toBe(copy);
  });

  test('is absent while connected, and with no reason to copy', () => {
    openMenu([station, laptop], { activeReason: 'unreachable' });
    expect(
      screen.queryByRole('button', { name: 'Copy diagnostics' }),
    ).toBeNull();
    cleanup();
    openMenu([station, laptop], { ...failed, activeReason: null });
    expect(
      screen.queryByRole('button', { name: 'Copy diagnostics' }),
    ).toBeNull();
  });

  test('copies the status, reason and check time, and says so', async () => {
    const toast = vi.spyOn(toastStore, 'upsert');
    try {
      openMenu([station, laptop], failed);
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', { name: 'Copy diagnostics' }),
        );
      });
      expect(clipboard.copy).toHaveBeenCalledOnce();
      expect(
        JSON.parse((clipboard.copy.mock.calls[0] as unknown as string[])[0]),
      ).toEqual({
        status: 'error',
        reason: 'unreachable',
        checkedAt: '2026-12-04T12:00:00.000Z',
      });
      expect(toast).toHaveBeenCalledWith({
        message: 'Connection diagnostics copied.',
      });
    } finally {
      toast.mockRestore();
    }
  });

  test('says when the clipboard refused', async () => {
    clipboard.copy.mockResolvedValue(false);
    const toast = vi.spyOn(toastStore, 'show');
    try {
      openMenu([station, laptop], failed);
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', { name: 'Copy diagnostics' }),
        );
      });
      expect(toast.mock.calls[0][0]).toBe(
        'Could not copy connection diagnostics.',
      );
    } finally {
      toast.mockRestore();
    }
  });
});

test('a failed Station’s Retry is the one inside the menu surface, not any Retry on the page', () => {
  // `tests/connect-retry.spec.ts` scopes its Retry to this surface, because
  // another pane's "Couldn't load" Retry shares the page with the menu.
  const decoy = document.createElement('button');
  decoy.textContent = 'Retry';
  document.body.append(decoy);
  unregister.push(() => decoy.remove());
  const onRetry = vi.fn();
  openMenu([station, laptop], {
    activeStatus: 'error',
    activeStatusLabel: 'Offline',
    onRetry,
  });
  expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(2);
  const surface = document.querySelector<HTMLElement>(
    '.app-toolbar__station-switcher',
  );
  expect(surface).not.toBeNull();
  const retry = within(surface as HTMLElement).getByRole('button', {
    name: 'Retry',
  });
  fireEvent.click(retry);
  expect(onRetry).toHaveBeenCalledOnce();
});

describe('Station notices', () => {
  const present = (id: string) =>
    bannerStore.present({
      id,
      priority: 80,
      tone: 'warning',
      message: 'A notice.',
    });

  test('two notices read "Review 2 Station notices", and opening them closes the menu and opens the Station details', () => {
    present(BANNER_IDS.offline);
    present(BANNER_IDS.credential);
    const { close } = openMenu();
    const opened = vi.fn();
    window.addEventListener(OPEN_STATION_DETAILS_EVENT, opened);
    try {
      fireEvent.click(
        screen.getByRole('button', { name: 'Review 2 Station notices' }),
      );
    } finally {
      window.removeEventListener(OPEN_STATION_DETAILS_EVENT, opened);
    }
    expect(close).toHaveBeenCalledOnce();
    expect(opened).toHaveBeenCalledOnce();
  });

  test('one notice is singular', () => {
    present(BANNER_IDS.offline);
    openMenu();
    expect(
      screen.getByRole('button', { name: 'Review 1 Station notice' }),
    ).toBeTruthy();
  });

  test('with none there is no row', () => {
    openMenu();
    expect(screen.queryByRole('button', { name: /Station notice/ })).toBeNull();
  });
});

const stubPhone = () =>
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: query === MOBILE_MEDIA_QUERY,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );

const deviceGrant = (scopes: readonly string[]): Grant => ({
  kind: 'device',
  deviceId: 'this-phone',
  grantedScopes: [...scopes],
});

test('a phone that is itself a device says its access in place of how it is reached, and offers no Connect a device', async () => {
  stubPhone();
  access.grant = deviceGrant(PAIRING_SCOPE_PRESETS.standard);
  openMenu([station, laptop], { onConnectDevice: vi.fn() });
  await screen.findByText('This phone’s access: Standard');
  expect(document.querySelector('.station-switcher__state')?.textContent).toBe(
    'This phone’s access: Standard',
  );
  expect(document.querySelector('.station-switcher__scope')?.textContent).toBe(
    'Switch to on this device · 1',
  );
  expect(
    screen.queryByRole('menuitem', { name: 'Connect a device' }),
  ).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'Manage Station' })).toBeTruthy();
});

test('the access line takes a level as the Devices page words it, with no regex artefact', async () => {
  stubPhone();
  access.grant = deviceGrant([DEVICE_PAIRING_SCOPE]);
  openMenu();
  expect(
    await screen.findByText(
      'This phone’s access: Standard + device management',
    ),
  ).toBeTruthy();
  cleanup();
  access.grant = deviceGrant(PAIRING_SCOPES);
  openMenu();
  expect(
    await screen.findByText('This phone’s access: Full access'),
  ).toBeTruthy();
});

test('a paired phone that cannot connect still says so, then its access', async () => {
  stubPhone();
  access.grant = deviceGrant(PAIRING_SCOPE_PRESETS.standard);
  openMenu([station, laptop], {
    activeStatus: 'error',
    activeStatusLabel: 'Offline',
    onRetry: vi.fn(),
  });
  expect(
    await screen.findByText('Offline · This phone’s access: Standard'),
  ).toBeTruthy();
});

test('a phone the Station says is its operator keeps the Station line and Connect a device', async () => {
  stubPhone();
  access.grant = { kind: 'operator' };
  openMenu([station, laptop], { onConnectDevice: vi.fn() });
  expect(
    await screen.findByRole('menuitem', { name: 'Connect a device' }),
  ).toBeTruthy();
  expect(document.querySelector('.station-switcher__state')?.textContent).toBe(
    'Connected · at one.example.test',
  );
});

test('the browser signed in on the Station’s own computer offers Connect a device at a phone’s width, with no phone access line', async () => {
  stubPhone();
  // The launcher's session is a device grant holding device management, and
  // the Station's pairing authority accepts it.
  access.grant = deviceGrant(DEVICE_PAIRING_SCOPE.split(' '));
  access.pairing = 'accepted';
  openMenu([station, laptop], { onConnectDevice: vi.fn() });
  expect(
    await screen.findByRole('menuitem', { name: 'Connect a device' }),
  ).toBeTruthy();
  expect(screen.queryByText(/This phone’s access/)).toBeNull();
  expect(document.querySelector('.station-switcher__state')?.textContent).toBe(
    'Connected · at one.example.test',
  );
});

test('a remote device holding device management is still refused by the Station, so a phone hides Connect a device and says its access', async () => {
  stubPhone();
  access.grant = deviceGrant(PAIRING_SCOPES);
  access.pairing = 'refused';
  openMenu([station, laptop], { onConnectDevice: vi.fn() });
  await screen.findByText('This phone’s access: Full access');
  expect(access.pairingAsked).toBe(1);
  expect(
    screen.queryByRole('menuitem', { name: 'Connect a device' }),
  ).toBeNull();
});

test('a phone offers nothing while the Station has not yet said whether it may invite, then follows its answer', async () => {
  stubPhone();
  access.grant = deviceGrant(PAIRING_SCOPE_PRESETS.standard);
  access.pairing = 'accepted';
  access.holdPairing = true;
  openMenu([station, laptop], { onConnectDevice: vi.fn() });
  await vi.waitFor(() => expect(access.pairingAsked).toBe(1));
  expect(
    screen.queryByRole('menuitem', { name: 'Connect a device' }),
  ).toBeNull();
  // Not the phone line either: that would be a guess it then takes back.
  expect(screen.queryByText(/This phone’s access/)).toBeNull();
  await act(async () => access.releasePairing?.());
  expect(
    await screen.findByRole('menuitem', { name: 'Connect a device' }),
  ).toBeTruthy();
});

test('a pairing-authority read that fails offers nothing and does not crash the menu', async () => {
  stubPhone();
  access.grant = deviceGrant(PAIRING_SCOPE_PRESETS.standard);
  access.pairing = 'failed';
  openMenu([station, laptop], { onConnectDevice: vi.fn() });
  await vi.waitFor(() => expect(access.pairingAsked).toBe(1));
  await act(async () => {});
  // No answer is not a refusal: the device's level is not stated on a guess.
  expect(screen.queryByText(/This phone’s access/)).toBeNull();
  expect(
    screen.queryByRole('menuitem', { name: 'Connect a device' }),
  ).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'Manage Station' })).toBeTruthy();
});

test('an authority read that fails offers nothing and does not crash the menu', async () => {
  stubPhone();
  access.fail = true;
  openMenu([station, laptop], { onConnectDevice: vi.fn() });
  await vi.waitFor(() => expect(access.asked).toBeGreaterThan(0));
  await act(async () => {});
  expect(access.pairingAsked).toBe(0);
  expect(
    screen.queryByRole('menuitem', { name: 'Connect a device' }),
  ).toBeNull();
  expect(screen.queryByText(/This phone’s access/)).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'Manage Station' })).toBeTruthy();
});

test('a phone offers no Connect a device while the Station has not said what it may do', async () => {
  stubPhone();
  access.hold = true;
  access.grant = deviceGrant(PAIRING_SCOPE_PRESETS.standard);
  openMenu([station, laptop], { onConnectDevice: vi.fn() });
  // The read is under way and held: nothing is confirmed yet.
  await vi.waitFor(() => expect(access.asked).toBeGreaterThan(0));
  expect(
    screen.queryByRole('menuitem', { name: 'Connect a device' }),
  ).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'Manage Station' })).toBeTruthy();
  // It then answers that this is a device: the invitation never appeared.
  await act(async () => access.release?.());
  await screen.findByText('This phone’s access: Standard');
  expect(
    screen.queryByRole('menuitem', { name: 'Connect a device' }),
  ).toBeNull();
});

// One eligibility decision at every width: the same credential gets the same
// answer at 390px and 1440px.
describe.each([
  ['a phone’s width', true],
  ['a desktop’s width', false],
])('Connect a device at %s', (_width, phone) => {
  const connect = () =>
    screen.queryByRole('menuitem', { name: 'Connect a device' });
  const stateLine = () =>
    document.querySelector('.station-switcher__state')?.textContent;

  test('a device the Station refuses is not offered it, and a phone says its access', async () => {
    if (phone) stubPhone();
    access.grant = deviceGrant(PAIRING_SCOPES);
    access.pairing = 'refused';
    openMenu([station, laptop], { onConnectDevice: vi.fn() });
    await vi.waitFor(() => expect(access.pairingAsked).toBe(1));
    if (phone) {
      await screen.findByText('This phone’s access: Full access');
    } else {
      await act(async () => {});
      expect(screen.queryByText(/This phone’s access/)).toBeNull();
      expect(stateLine()).toBe('Connected · at one.example.test');
    }
    expect(connect()).toBeNull();
    expect(
      screen.getByRole('menuitem', { name: 'Manage Station' }),
    ).toBeTruthy();
  });

  test('the browser the launcher signed in is offered it', async () => {
    if (phone) stubPhone();
    access.grant = deviceGrant(DEVICE_PAIRING_SCOPE.split(' '));
    access.pairing = 'accepted';
    openMenu([station, laptop], { onConnectDevice: vi.fn() });
    expect(
      await screen.findByRole('menuitem', { name: 'Connect a device' }),
    ).toBeTruthy();
    expect(access.pairingAsked).toBe(1);
    expect(screen.queryByText(/This phone’s access/)).toBeNull();
    expect(stateLine()).toBe('Connected · at one.example.test');
  });

  test('the operator is offered it without asking the pairing route', async () => {
    if (phone) stubPhone();
    access.grant = { kind: 'operator' };
    openMenu([station, laptop], { onConnectDevice: vi.fn() });
    expect(
      await screen.findByRole('menuitem', { name: 'Connect a device' }),
    ).toBeTruthy();
    expect(access.pairingAsked).toBe(0);
  });

  test('a device is offered nothing until the Station has answered', async () => {
    if (phone) stubPhone();
    access.grant = deviceGrant(PAIRING_SCOPE_PRESETS.standard);
    access.pairing = 'accepted';
    access.holdPairing = true;
    openMenu([station, laptop], { onConnectDevice: vi.fn() });
    await vi.waitFor(() => expect(access.pairingAsked).toBe(1));
    expect(connect()).toBeNull();
    await act(async () => access.releasePairing?.());
    expect(
      await screen.findByRole('menuitem', { name: 'Connect a device' }),
    ).toBeTruthy();
  });
});

describe('the answer is fresh each time the menu opens', () => {
  /** A client with the application's defaults, which keep an answer cached. */
  const appClient = () =>
    new QueryClient({
      defaultOptions: { queries: { ...stationQueryDefaults(), retry: false } },
    });
  const connect = () =>
    screen.queryByRole('menuitem', { name: 'Connect a device' });

  test('an accept the Station no longer gives hides the action on reopen', async () => {
    stubPhone();
    const client = appClient();
    access.grant = deviceGrant(DEVICE_PAIRING_SCOPE.split(' '));
    access.pairing = 'accepted';
    openMenu([station, laptop], { onConnectDevice: vi.fn() }, client);
    await screen.findByRole('menuitem', { name: 'Connect a device' });
    cleanup();
    access.pairing = 'unavailable';
    access.holdPairing = true;
    openMenu([station, laptop], { onConnectDevice: vi.fn() }, client);
    await vi.waitFor(() => expect(access.pairingAsked).toBe(2));
    // The cached accept is not shown while the new answer is on its way...
    expect(connect()).toBeNull();
    await act(async () => access.releasePairing?.());
    await act(async () => {});
    // ...and the 503 is no yes either, nor a refusal to word as a phone's level.
    expect(connect()).toBeNull();
    expect(screen.queryByText(/This phone’s access/)).toBeNull();
  });

  test('a refusal the Station no longer gives offers the action on reopen', async () => {
    stubPhone();
    const client = appClient();
    access.grant = deviceGrant(PAIRING_SCOPES);
    access.pairing = 'refused';
    openMenu([station, laptop], { onConnectDevice: vi.fn() }, client);
    await screen.findByText('This phone’s access: Full access');
    cleanup();
    access.pairing = 'accepted';
    openMenu([station, laptop], { onConnectDevice: vi.fn() }, client);
    expect(
      await screen.findByRole('menuitem', { name: 'Connect a device' }),
    ).toBeTruthy();
    expect(access.pairingAsked).toBe(2);
    expect(screen.queryByText(/This phone’s access/)).toBeNull();
  });

  describe('while the browser is offline', () => {
    afterEach(() => onlineManager.setOnline(true));

    test('a cached accept is not shown on reopen, and the paused read says nothing about the level', async () => {
      stubPhone();
      const client = appClient();
      access.grant = deviceGrant(DEVICE_PAIRING_SCOPE.split(' '));
      access.pairing = 'accepted';
      openMenu([station, laptop], { onConnectDevice: vi.fn() }, client);
      await screen.findByRole('menuitem', { name: 'Connect a device' });
      cleanup();
      onlineManager.setOnline(false);
      openMenu([station, laptop], { onConnectDevice: vi.fn() }, client);
      await screen.findByRole('menuitem', { name: 'Manage Station' });
      await act(async () => {});
      // The refresh is paused: no new request, neither eligibility outcome.
      expect(access.pairingAsked).toBe(1);
      expect(connect()).toBeNull();
      expect(screen.queryByText(/This phone’s access/)).toBeNull();
    });

    test('a cached refusal does not word the phone’s access on reopen either', async () => {
      stubPhone();
      const client = appClient();
      access.grant = deviceGrant(PAIRING_SCOPES);
      access.pairing = 'refused';
      openMenu([station, laptop], { onConnectDevice: vi.fn() }, client);
      await screen.findByText('This phone’s access: Full access');
      cleanup();
      onlineManager.setOnline(false);
      openMenu([station, laptop], { onConnectDevice: vi.fn() }, client);
      await screen.findByRole('menuitem', { name: 'Manage Station' });
      await act(async () => {});
      expect(access.pairingAsked).toBe(1);
      expect(connect()).toBeNull();
      expect(screen.queryByText(/This phone’s access/)).toBeNull();
    });

    test('back online, the refresh completes and the action shows', async () => {
      stubPhone();
      const client = appClient();
      access.grant = deviceGrant(DEVICE_PAIRING_SCOPE.split(' '));
      access.pairing = 'accepted';
      openMenu([station, laptop], { onConnectDevice: vi.fn() }, client);
      await screen.findByRole('menuitem', { name: 'Connect a device' });
      cleanup();
      onlineManager.setOnline(false);
      openMenu([station, laptop], { onConnectDevice: vi.fn() }, client);
      await screen.findByRole('menuitem', { name: 'Manage Station' });
      await act(async () => {});
      expect(connect()).toBeNull();
      await act(async () => onlineManager.setOnline(true));
      expect(
        await screen.findByRole('menuitem', { name: 'Connect a device' }),
      ).toBeTruthy();
      expect(access.pairingAsked).toBe(2);
    });
  });

  test('a Station that cannot be asked is not a refusal: the launcher browser is not called a phone', async () => {
    stubPhone();
    access.grant = deviceGrant(DEVICE_PAIRING_SCOPE.split(' '));
    access.pairing = 'unavailable';
    openMenu([station, laptop], { onConnectDevice: vi.fn() });
    await vi.waitFor(() => expect(access.pairingAsked).toBe(1));
    await act(async () => {});
    expect(connect()).toBeNull();
    expect(screen.queryByText(/This phone’s access/)).toBeNull();
    expect(
      document.querySelector('.station-switcher__state')?.textContent,
    ).toBe('Connected · at one.example.test');
  });
});

test('#4519: under the managed limit "Connect a device" is disabled and the managed sentence and Get help link show beside it', async () => {
  const connect = vi.fn();
  access.grant = { kind: 'operator' };
  managed.limit = {
    organization: 'Acme',
    supportUrl: 'https://help.acme.example/station',
    lockedSettings: [],
    limits: { clients: ['desktop', 'local-browser'] },
  } as ManagedPolicySummary;
  try {
    const { unmount } = (() => {
      openMenu([station], { onConnectDevice: connect });
      return { unmount: cleanup };
    })();
    const item = await screen.findByRole('menuitem', {
      name: 'Connect a device',
    });
    expect((item as HTMLButtonElement).disabled).toBe(true);
    // Visible text, not a hover tooltip.
    expect(item.getAttribute('title')).toBeNull();
    const note = screen.getByText(/Acme.s policy manages remote access/);
    expect(item.getAttribute('aria-describedby')).toBe(note.id);
    const help = screen.getByRole('link', { name: 'Get help' });
    expect(help.getAttribute('href')).toBe('https://help.acme.example/station');
    expect(note.contains(help)).toBe(true);
    fireEvent.click(item);
    expect(connect).not.toHaveBeenCalled();
    unmount();
  } finally {
    managed.limit = undefined;
  }
  openMenu([station], { onConnectDevice: connect });
  const enabled = await screen.findByRole('menuitem', {
    name: 'Connect a device',
  });
  expect((enabled as HTMLButtonElement).disabled).toBe(false);
  expect(screen.queryByText(/policy manages remote access/)).toBeNull();
  fireEvent.click(enabled);
  expect(connect).toHaveBeenCalledOnce();
});

test('four saved Stations show no filter', () => {
  openMenu([station, laptop, extras[0], extras[1]]);
  expect(
    screen.queryByRole('searchbox', { name: 'Find a Station' }),
  ).toBeNull();
});

test('five saved Stations add a filter, and non-matching ones become a count with a way to the Station page', () => {
  const { close } = openMenu([station, laptop, ...extras]);
  const filter = screen.getByRole('searchbox', { name: 'Find a Station' });
  expect(filter.getAttribute('placeholder')).toBe('Find a Station');
  expect(document.activeElement).toBe(filter);
  expect(screen.queryByText(/more don.t match/)).toBeNull();
  fireEvent.change(filter, { target: { value: 'media' } });
  expect(stationRows()).toEqual(['Media server']);
  const more = screen.getByText(/3 more don.t match/);
  const link = within(more).getByRole('link', {
    name: 'See all on the Station page',
  });
  expect(link.getAttribute('href')).toBe('/station/saved');
  fireEvent.click(link);
  expect(navigation.navigate).toHaveBeenCalledWith('/station/saved');
  expect(close).toHaveBeenCalledOnce();
});

test('a filter that matches nothing still says how many are hidden and where to see them', () => {
  openMenu([station, laptop, ...extras]);
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a Station' }), {
    target: { value: 'zzz' },
  });
  expect(stationRows()).toEqual([]);
  expect(screen.getByText(/4 more don.t match/)).toBeTruthy();
});

test('filters by typing, and Enter switches to the best match', async () => {
  const { select } = openMenu([station, laptop, ...extras]);
  const filter = screen.getByRole('searchbox', { name: 'Find a Station' });
  fireEvent.change(filter, { target: { value: 'media' } });
  fireEvent.keyDown(filter, { key: 'Enter' });
  await act(async () => {});
  expect(select).toHaveBeenCalledExactlyOnceWith(extras[1]);
  fireEvent.change(filter, { target: { value: '' } });
  expect(stationRows()).toHaveLength(4);
});

test('waits for the registered unsaved-work decision before switching', async () => {
  let proceed: (() => void) | undefined;
  unregister.push(
    navigationStore.registerNavigationGuard(Symbol('dirty-editor'), (next) => {
      proceed = next;
    }),
  );
  const { select, close } = openMenu();
  const laptopRow = row(/^Laptop/);
  laptopRow.focus();
  fireEvent.click(laptopRow);
  expect(proceed).toBeTypeOf('function');
  expect(select).not.toHaveBeenCalled();
  await act(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
  });
  expect(close).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(laptopRow);
  await act(async () => proceed?.());
  expect(select).toHaveBeenCalledExactlyOnceWith(laptop);
  expect(close).toHaveBeenCalledOnce();
});

test('cancelling an unsaved-work decision keeps the Station and permits another attempt', () => {
  let cancel: (() => void) | undefined;
  unregister.push(
    navigationStore.registerNavigationGuard(
      Symbol('dirty-editor'),
      (_next, cancelled) => {
        cancel = cancelled;
      },
    ),
  );
  const { select } = openMenu();
  fireEvent.click(row(/^Laptop/));
  act(() => cancel?.());
  expect(select).not.toHaveBeenCalled();
  expect(row(/^Laptop/).hasAttribute('disabled')).toBe(false);
});

test('lists the others by recent use, and focuses the previous one', () => {
  recordStationUse('four');
  recordStationUse('two');
  recordStationUse('one');
  // Saved order is the reverse of use, so only recency can produce the order.
  openMenu([extras[0], laptop, station]);
  expect(stationRows()).toEqual(['Laptop', 'Build box']);
  // Below the filter threshold, focus lands on the previous Station, so the
  // switcher shortcut and Enter flip back.
  expect(document.activeElement).toBe(row(/^Laptop/));
});

test('Space stays on its row to activate it, while a letter goes to the filter', () => {
  const { select } = openMenu([station, laptop, ...extras]);
  const laptopRow = row(/^Laptop/);
  laptopRow.focus();
  fireEvent.keyDown(laptopRow, { key: ' ' });
  expect(document.activeElement).toBe(laptopRow);
  fireEvent.keyDown(laptopRow, { key: 'b' });
  expect(document.activeElement).toBe(
    screen.getByRole('searchbox', { name: 'Find a Station' }),
  );
  expect(select).not.toHaveBeenCalled();
});

test('a touch screen opens on the previous Station, not the filter keyboard', () => {
  stubCoarsePointer();
  recordStationUse('two');
  recordStationUse('one');
  openMenu([station, laptop, ...extras]);
  expect(document.activeElement).toBe(row(/^Laptop/));
});

test('a touch screen keeps the keyboard down even when the previous Station is not running', () => {
  stubCoarsePointer();
  const stopped: SavedConnection = {
    ...named('local', 'Local Station'),
    injected: true,
    injectedStatus: 'stopped',
  };
  openMenu([station, stopped, ...extras]);
  expect(document.activeElement).not.toBe(
    screen.getByRole('searchbox', { name: 'Find a Station' }),
  );
  expect(document.activeElement).toBe(row(/^Build box/));
});

test('arrow keys step between Stations, beside a filter that sits outside the menu', () => {
  recordStationUse('two');
  recordStationUse('one');
  openMenu([station, laptop, ...extras]);
  const menu = screen.getByRole('menu', { name: 'Choose Station' });
  // A menu may own only its items; the filter is its sibling.
  expect(
    menu.contains(screen.getByRole('searchbox', { name: 'Find a Station' })),
  ).toBe(false);
  const laptopRow = row(/^Laptop/);
  laptopRow.focus();
  fireEvent.keyDown(laptopRow, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(row(/^Build box/));
});

test('ArrowDown in the filter moves to the first row that can be chosen', () => {
  const stopped: SavedConnection = {
    ...named('build-stopped', 'Build stopped'),
    injected: true,
    injectedStatus: 'stopped',
  };
  const ready = named('build-ready', 'Build ready');
  recordStationUse('build-ready');
  recordStationUse('build-stopped');
  recordStationUse('one');
  openMenu([station, laptop, ...extras, stopped, ready]);
  const filter = screen.getByRole('searchbox', { name: 'Find a Station' });
  fireEvent.change(filter, { target: { value: 'build' } });
  const [first] =
    document.querySelectorAll<HTMLButtonElement>('[data-station-row]');
  expect(first.disabled).toBe(true);
  fireEvent.keyDown(filter, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(row('Build ready, Checking…'));
});

test('ArrowDown in the filter stays there when no match can be chosen', () => {
  const stopped: SavedConnection = {
    ...named('local', 'Local Station'),
    injected: true,
    injectedStatus: 'stopped',
  };
  openMenu([station, laptop, ...extras, stopped]);
  const filter = screen.getByRole('searchbox', { name: 'Find a Station' });
  fireEvent.change(filter, { target: { value: 'local' } });
  expect(stationRows()).toEqual(['Local Station']);
  fireEvent.keyDown(filter, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(filter);
});

test('Escape closes the menu', () => {
  const { close } = openMenu();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
});

test('reuses an answer, but re-checks a Station that did not answer', async () => {
  reachable.add('https://two.example.test');
  const first = await probeStation(laptop.url);
  expect(first.reachability).toBe('online');
  // A reused answer keeps the time it was learned.
  expect(await probeStation(laptop.url)).toBe(first);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(await probeStation(extras[0].url)).toMatchObject({
    reachability: 'unreachable',
    failure: 'network',
  });
  reachable.add('https://three.example.test');
  expect((await probeStation(extras[0].url)).reachability).toBe('online');
  // The failed probe also sent an opaque request to tell why it failed.
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

test('a probe that runs out its deadline is unreachable, and is not cached', async () => {
  fetchMock.mockImplementationOnce(async () => {
    throw new DOMException('The operation timed out.', 'TimeoutError');
  });
  expect(await probeStation(laptop.url)).toMatchObject({
    reachability: 'unreachable',
    failure: 'timeout',
  });
  // The failed probe was not cached, so this opening probes again.
  fetchMock.mockImplementationOnce(async () => {
    throw new DOMException('The operation timed out.', 'TimeoutError');
  });
  openMenu([station, laptop]);
  expect(
    await screen.findByRole('menuitem', { name: 'Laptop, Unreachable' }),
  ).toBeTruthy();
});

test('an HTTPS page does not probe a plain-HTTP address it could not reach', () => {
  const lan = named('lan', 'LAN box');
  expect(
    isProbeable({ ...lan, url: 'http://192.168.1.20:3141' }, 'https:'),
  ).toBe(false);
  expect(isProbeable({ ...lan, url: 'http://127.0.0.1:3141' }, 'https:')).toBe(
    true,
  );
  expect(
    isProbeable({ ...lan, url: 'http://192.168.1.20:3141' }, 'http:'),
  ).toBe(true);
  expect(
    isProbeable({ ...lan, url: 'https://lan.example.test' }, 'https:'),
  ).toBe(true);
});

test('the open menu checks again, so a Station that went down stops reading Online', async () => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'Date'],
    shouldAdvanceTime: true,
  });
  try {
    reachable.add('https://two.example.test');
    openMenu();
    expect(
      await screen.findByRole('menuitem', { name: 'Laptop, Online' }),
    ).toBeTruthy();
    answers.set('https://two.example.test', hostDown);
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    expect(
      await screen.findByRole('menuitem', { name: 'Laptop, Unreachable' }),
    ).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

// P1: with no other Station to list, the header's rule and the footer's rule
// sat 20px apart with nothing between them. The footer is the first thing in
// the menu list then, and drops its own rule and spacing. A Retry row or a
// notice above the list keeps the footer's rule.
describe('the footer beside the header', () => {
  const footerOf = () =>
    document.querySelector<HTMLElement>('.station-switcher__footer')!;
  // The selector control-surfaces.css uses to drop the footer's own rule.
  const BESIDE_HEADER =
    ".station-switcher__header + [role='menu'] > .station-switcher__footer:first-child";

  test('is the menu list’s first child right after the header with no other Station, and not otherwise', () => {
    openMenu([station]);
    expect(footerOf().matches(BESIDE_HEADER)).toBe(true);
    cleanup();
    openMenu([station, laptop]);
    expect(footerOf().matches(BESIDE_HEADER)).toBe(false);
    cleanup();
    openMenu([station], {
      activeStatus: 'error',
      activeStatusLabel: 'Unreachable',
      onRetry: vi.fn(),
    });
    expect(footerOf().matches(BESIDE_HEADER)).toBe(false);
  });

  const chromiumAvailable = chromiumIsInstalled(
    resolve(import.meta.dirname, '../../..'),
  );
  // A run that requires a browser must fail without one, never skip to green.
  if (chromiumRequired() && !chromiumAvailable)
    throw new Error('Chromium is required for this run and is not installed');

  test.skipIf(!chromiumAvailable)(
    'leaves one rule between the header and its first action, not two with a band between',
    async () => {
      const css = ['../index.css', '../components/control-surfaces.css']
        .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
        .join('\n');
      const measure = async (
        connections: SavedConnection[],
        props: Partial<MenuProps> = {},
      ) => {
        openMenu(connections, props);
        const html = document.querySelector('.menu-surface')!.outerHTML;
        cleanup();
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage({
            viewport: { width: 1440, height: 900 },
          });
          await page.setContent(
            `<!doctype html><style>${css}</style><div style="padding:24px">${html}</div>`,
          );
          return await page.evaluate(() => {
            const header = document.querySelector(
              '.station-switcher__header',
            ) as HTMLElement;
            const footer = document.querySelector(
              '.station-switcher__footer',
            ) as HTMLElement;
            const first = footer.querySelector('.menu-row') as HTMLElement;
            return {
              band:
                first.getBoundingClientRect().top -
                header.getBoundingClientRect().bottom,
              footerRule: getComputedStyle(footer).borderTopWidth,
              footerMargin: getComputedStyle(footer).marginTop,
              footerPadding: getComputedStyle(footer).paddingTop,
            };
          });
        } finally {
          await browser.close();
        }
      };
      const alone = await measure([station]);
      expect(alone.footerRule).toBe('0px');
      expect(alone.footerMargin).toBe('0px');
      expect(alone.footerPadding).toBe('0px');
      // The header's own margin and the list's padding are all that separate
      // its rule from the first action; with the footer's rule, margin and
      // padding too, the band measured about 29px.
      expect(alone.band).toBeLessThan(20);
      const withOthers = await measure([station, laptop]);
      expect(withOthers.footerRule).not.toBe('0px');
      const retrying = await measure([station], {
        activeStatus: 'error',
        activeStatusLabel: 'Unreachable',
        onRetry: vi.fn(),
      });
      expect(retrying.footerRule).not.toBe('0px');
    },
    60_000,
  );
});
