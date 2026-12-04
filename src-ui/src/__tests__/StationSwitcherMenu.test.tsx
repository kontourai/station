/** @vitest-environment jsdom */
import type { SavedConnection } from '@kontourai/station-connect';
import type { ManagedPolicySummary } from '@kontourai/station-contracts/managed-policy-status';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { StationSwitcherMenu } from '../components/header/StationSwitcherMenu';

// #4519: the managed limit, set per test.
const managed = vi.hoisted(() => ({
  limit: undefined as ManagedPolicySummary | undefined,
}));
vi.mock('../hooks/useManagedRemoteClientsRefusal', () => ({
  useManagedRemoteClientsLimit: () => managed.limit,
}));
// What this phone's own credential grants, set per test.
const access = vi.hoisted(() => ({
  level: undefined as string | undefined,
  asked: 0,
}));
vi.mock('../hooks/useThisDeviceAccess', () => ({
  useThisDeviceAccessLevel: () => {
    access.asked += 1;
    return access.level;
  },
}));
// The "See all on the Station page" link navigates in place.
const navigation = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: navigation.navigate }),
}));

import { navigationStore } from '../contexts/navigation-store';
import { MOBILE_MEDIA_QUERY } from '../hooks/useIsMobile';
import {
  forgetStationProbe,
  isProbeable,
  probeStation,
  recordStationUse,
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
  access.level = undefined;
  access.asked = 0;
});
afterEach(() => {
  cleanup();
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
) {
  const anchor = document.createElement('button');
  document.body.append(anchor);
  anchor.focus();
  const select = vi.fn(async (_connection: SavedConnection) => {});
  const close = vi.fn();
  const manage = vi.fn();
  render(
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
    />,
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
  expect(scope?.textContent).toBe('Switch toon this device · 2');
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
  expect(online.textContent).toBe('LaptopOnline');
  expect(screen.queryByText(/checked/)).toBeNull();
  // The active Station is not probed: its own status is already live.
  expect(fetchMock).toHaveBeenCalledOnce();
});

test('an unreachable Station reads Unreachable, greyed out, and is never switched to', async () => {
  const { select } = openMenu();
  const down = await screen.findByRole('menuitem', {
    name: 'Laptop, Unreachable',
  });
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

test('offers Connect a device and Manage Station, and nothing else beside the Stations', () => {
  const connect = vi.fn();
  const { close, manage } = openMenu([station, laptop], {
    onConnectDevice: connect,
  });
  const menu = screen.getByRole('menu', { name: 'Choose Station' });
  expect(
    within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent),
  ).toEqual(['LaptopChecking…', 'Connect a device', 'Manage Station']);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Connect a device' }));
  expect(connect).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Manage Station' }));
  expect(manage).toHaveBeenCalledOnce();
});

test('what moved to the Station page is not in the menu: Forget, Details, Copy diagnostics and the Stations dialog', async () => {
  const down = {
    ...laptop,
    lastError: { reason: 'unreachable' as const, at: Date.now() },
  };
  openMenu([station, down, ...extras], {
    onConnectDevice: vi.fn(),
    activeStatus: 'error',
    activeStatusLabel: "Can't connect",
  });
  await screen.findAllByRole('menuitem', { name: /Unreachable/ });
  for (const name of [
    /^Forget/,
    /^Details/,
    /Station details/,
    'Copy diagnostics',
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

test('with Can’t connect the menu leads with Retry above Switch to', () => {
  const retry = vi.fn();
  openMenu([station, laptop], {
    activeStatus: 'error',
    activeStatusLabel: "Can't connect",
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

test('a connected Station offers no Retry', () => {
  openMenu([station, laptop], { onRetry: vi.fn() });
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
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

test('a phone that is itself a device says what it may do, in place of how it is reached, and offers no Connect a device', () => {
  stubPhone();
  access.level = 'Standard';
  openMenu([station, laptop], { onConnectDevice: vi.fn() });
  expect(document.querySelector('.station-switcher__state')?.textContent).toBe(
    'This phone has Standard access',
  );
  expect(document.querySelector('.station-switcher__scope')?.textContent).toBe(
    'Switch toon this phone · 1',
  );
  expect(
    screen.queryByRole('menuitem', { name: 'Connect a device' }),
  ).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'Manage Station' })).toBeTruthy();
});

test('a level whose name already ends in access is not doubled', () => {
  stubPhone();
  access.level = 'Full access';
  openMenu();
  expect(document.querySelector('.station-switcher__state')?.textContent).toBe(
    'This phone has Full access',
  );
});

test('a phone that is not a paired device keeps the Station line and Connect a device', () => {
  stubPhone();
  access.level = undefined;
  openMenu([station, laptop], { onConnectDevice: vi.fn() });
  expect(document.querySelector('.station-switcher__state')?.textContent).toBe(
    'Connected · at one.example.test',
  );
  expect(
    screen.getByRole('menuitem', { name: 'Connect a device' }),
  ).toBeTruthy();
});

test('a desktop never asks what this device may do', () => {
  access.level = 'Standard';
  openMenu([station, laptop], { onConnectDevice: vi.fn() });
  expect(access.asked).toBe(0);
  expect(
    screen.getByRole('menuitem', { name: 'Connect a device' }),
  ).toBeTruthy();
  expect(document.querySelector('.station-switcher__state')?.textContent).toBe(
    'Connected · at one.example.test',
  );
});

test('#4519: under the managed limit "Connect a device" is disabled and the managed sentence and Get help link show beside it', () => {
  const connect = vi.fn();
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
    const item = screen.getByRole('menuitem', { name: 'Connect a device' });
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
  const enabled = screen.getByRole('menuitem', { name: 'Connect a device' });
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
