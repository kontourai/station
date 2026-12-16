/** @vitest-environment jsdom */
import type { RoomStandbySetupView } from '@kontourai/station-sdk/project-rooms';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../../../../packages/sdk/src/client/http';
import { ProjectRoom } from './ProjectRoom';
import { RoomStandbySetup } from './RoomStandbySetup';

const connections = vi.hoisted(() => ({ ready: false, remoteEnabled: false }));
vi.mock('../../connections/StationConnectionsContext', () => ({
  useStationConnectionsOptional: () => connections,
}));
const open = vi.hoisted(() => vi.fn());
vi.mock('../../platform/openExternalLink', () => ({ openExternalLink: open }));
const flags = vi.hoisted(() => new Set<string>());
vi.mock('../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => flags,
}));

const scope = { apiBase: 'https://first.example', authorityKey: 'first-key' };
const choose: RoomStandbySetupView = {
  phase: 'choose',
  peers: [{ id: 'outbound', name: 'Studio' }],
  devices: [{ id: 'inbound', name: 'Laptop' }],
};
const ticket = '11111111-1111-4111-8111-111111111111';
const review = { phase: 'review', name: 'Studio', ticket } as const;

beforeEach(() => {
  flags.add('station-fleet-dashboard');
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: { ...scope, isCurrent: () => true },
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
});

function openRoom(
  empty: boolean,
  ...responses: (RoomStandbySetupView | number | Response)[]
) {
  const requests: unknown[] = [];
  const client = new QueryClient();
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/channels'))
      return Response.json({ success: true, data: { channels: [] } });
    if (url.endsWith('/room'))
      return Response.json(
        {
          success: false,
          error: 'Room not found',
          code: 'project_room_not_found',
        },
        { status: 404 },
      );
    requests.push([url, init?.body ? JSON.parse(String(init.body)) : 'read']);
    const next = responses.shift();
    if (next instanceof Response) return next;
    if (typeof next === 'number')
      return Response.json({ success: false }, { status: next });
    return Response.json({ success: true, data: next });
  });
  vi.stubGlobal('fetch', fetch);
  const panel = () => (
    <QueryClientProvider client={client}>
      {empty ? (
        <ProjectRoom requestScope={scope} slug="kites" projectId="project" />
      ) : (
        <RoomStandbySetup
          requestScope={scope}
          slug="kites"
          projectId="project"
          empty={false}
        />
      )}
    </QueryClientProvider>
  );
  const mounted = render(panel());
  return {
    requests,
    fetch,
    rerender: () => mounted.rerender(panel()),
    container: mounted.container,
  };
}
const endpoint =
  'https://first.example/api/home-authority/project-rooms/setup/kites/project';
const button = (name: string) => screen.findByRole('button', { name });

test('a source checks the selected peer and starts only on confirmation of its latest review', async () => {
  const newerTicket = '22222222-2222-4222-8222-222222222222';
  const expiresAt = Date.now() + 60000;
  const { requests } = openRoom(
    false,
    choose,
    { ...review, expiresAt },
    choose,
    { ...review, expiresAt, ticket: newerTicket },
    {
      phase: 'waiting',
      role: 'source',
      name: 'Studio',
      version: 0,
      updatedAt: null,
    },
  );
  fireEvent.click(await button('Keep a copy'));
  const check = await button('Check destination');
  expect(check.hasAttribute('disabled')).toBe(true);
  fireEvent.change(screen.getByRole('combobox', { name: 'Destination' }), {
    target: { value: 'outbound' },
  });
  expect(requests).toEqual([[endpoint, 'read']]);
  fireEvent.click(check);
  await screen.findByText(/writing here when the destination is offline/);
  expect(screen.getByText('Studio')).toBeTruthy();
  expect(requests.at(-1)).toEqual([
    endpoint,
    { kind: 'check', peerId: 'outbound' },
  ]);
  fireEvent.click(await button('Back'));
  fireEvent.click(await button('Check destination'));
  fireEvent.click(await button('Start copying'));
  await screen.findByText('Connecting');
  expect(requests).toEqual([
    [endpoint, 'read'],
    [endpoint, { kind: 'check', peerId: 'outbound' }],
    [endpoint, 'read'],
    [endpoint, { kind: 'check', peerId: 'outbound' }],
    [endpoint, { kind: 'start', ticket: newerTicket }],
  ]);
});

test('an unopened room offers Open room without a copy status request when Fleet is off', async () => {
  flags.clear();
  const { requests } = openRoom(true);
  await button('Open room');
  expect(screen.queryByRole('button', { name: 'Receive a copy' })).toBeNull();
  expect(requests).toEqual([]);
});

test('an unopened room shows the next day for an overnight approval and allows cancellation', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 14, 23, 58));
  const expiresAt = Date.now() + 300000;
  const { requests } = openRoom(
    true,
    choose,
    { phase: 'allowing', name: 'Laptop', expiresAt },
    choose,
  );
  fireEvent.click(await button('Receive a copy'));
  fireEvent.change(screen.getByRole('combobox', { name: 'Source Station' }), {
    target: { value: 'inbound' },
  });
  fireEvent.click(await button('Allow for 5 minutes'));
  const cancel = await button('Cancel approval');
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
  expect(
    screen.getByText(/check the destination before/).textContent,
  ).toContain(weekday.format(expiresAt));
  expect(screen.queryByRole('button', { name: 'Open room' })).toBeNull();
  expect(screen.queryByText('The room has not been opened yet.')).toBeNull();
  fireEvent.click(cancel);
  await button('Allow for 5 minutes');
  await button('Open room');
  expect(requests).toEqual([
    [endpoint, 'read'],
    [endpoint, { kind: 'allow', deviceId: 'inbound' }],
    [endpoint, { kind: 'cancel' }],
  ]);
});

test('a failed start rechecks durable status without repeating the write', async () => {
  const { requests } = openRoom(
    false,
    choose,
    { ...review, expiresAt: Date.now() + 60000 },
    503,
    {
      phase: 'ready',
      role: 'source',
      name: 'Studio',
      version: 3,
      updatedAt: 1234,
    },
  );
  fireEvent.click(await button('Keep a copy'));
  fireEvent.change(screen.getByRole('combobox'), {
    target: { value: 'outbound' },
  });
  fireEvent.click(await button('Check destination'));
  fireEvent.click(await button('Start copying'));
  fireEvent.click(await button('Check status'));
  await screen.findByText('Copy ready');
  expect(requests.slice(2)).toEqual([
    [endpoint, { kind: 'start', ticket }],
    [endpoint, 'read'],
  ]);
});

test('Fleet gates the first read and unsupported Stations leave no controls', async () => {
  flags.clear();
  const { requests, rerender, container } = openRoom(false, 403);
  expect(requests).toHaveLength(0);
  flags.add('station-fleet-dashboard');
  rerender();
  await waitFor(() => expect(requests).toEqual([[endpoint, 'read']]));
  await waitFor(() => expect(container.childElementCount).toBe(0));
});

test('empty pairing options guide the operator and refresh without a write', async () => {
  const { requests } = openRoom(
    false,
    { phase: 'choose', peers: [], devices: [] },
    choose,
  );
  fireEvent.click(await button('Keep a copy'));
  fireEvent.click(await button('Pairing guide'));
  expect(open).toHaveBeenCalledWith(
    expect.stringContaining('home-transfer-controller.md#set-up-the-pair'),
  );
  fireEvent.click(await button('Refresh'));
  await button('Check destination');
  expect(requests).toEqual([
    [endpoint, 'read'],
    [endpoint, 'read'],
  ]);
});

test('an interrupted standby rediscovers the room after a move and allows another read if it is still missing', async () => {
  const standby = {
    role: 'standby',
    name: 'Laptop',
    version: 2,
    updatedAt: 1234,
  } as const;
  const { requests, fetch } = openRoom(
    true,
    { ...standby, phase: 'interrupted' },
    { ...standby, phase: 'active' },
  );
  const reads = () =>
    fetch.mock.calls.filter(([url]) => url.endsWith('/room')).length;
  const check = await button('Check status');
  expect(screen.getByRole('status').textContent).toBe('Copy interrupted');
  expect(reads()).toBe(1);
  fireEvent.click(check);
  const refresh = await button('Refresh room');
  await waitFor(() => expect(reads()).toBe(2));
  expect(screen.queryByRole('button', { name: 'Open room' })).toBeNull();
  fireEvent.click(refresh);
  await waitFor(() => expect(reads()).toBe(3));
  expect(requests).toEqual([
    [endpoint, 'read'],
    [endpoint, 'read'],
  ]);
});

test.each([
  ['room_standby_files', /linked files/],
  ['room_standby_capacity', /1 MiB/],
  ['room_standby_conflict', /pending Agent requests/],
] as const)(
  'explains %s without sending the operator back to pairing',
  async (code, message) => {
    openRoom(
      false,
      choose,
      Response.json(
        { success: false, code, error: 'This room is not ready to mirror.' },
        { status: 409 },
      ),
    );
    fireEvent.click(await button('Keep a copy'));
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'outbound' },
    });
    fireEvent.click(await button('Check destination'));
    const failure = await screen.findByRole('alert');
    expect(failure.textContent).toMatch(message);
    expect(failure.textContent).not.toMatch(/Allow this Station/);
    expect(screen.queryByRole('button', { name: 'Start copying' })).toBeNull();
  },
);

test.each(['ready', 'behind'] as const)(
  'a %s copy stays local until a separate one-way move is confirmed',
  async (phase) => {
    const copy = {
      role: 'source',
      name: 'Studio',
      version: 7,
      updatedAt: Date.parse('2026-12-14T07:30:00Z'),
    } as const;
    const { requests } = openRoom(
      false,
      { ...copy, phase, moveTicket: ticket },
      { ...copy, phase: 'moving' },
    );
    fireEvent.click(await button('Move room'));
    await screen.findByText(/one-way/);
    expect(screen.getByText(/Copy 7/)).toBeTruthy();
    fireEvent.click(await button('Back'));
    expect(requests).toEqual([[endpoint, 'read']]);
    fireEvent.click(await button('Move room'));
    fireEvent.click(await button('Confirm move'));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('Moving…'),
    );
    expect(requests).toEqual([
      [endpoint, 'read'],
      [endpoint, { kind: 'move', ticket }],
    ]);
    expect(screen.queryByRole('button', { name: 'Move room' })).toBeNull();
  },
);
