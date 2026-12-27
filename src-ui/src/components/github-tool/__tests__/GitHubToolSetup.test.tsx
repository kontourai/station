// @vitest-environment jsdom
import type { GitHubToolView } from '@kontourai/station-contracts/github-tool';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { GitHubToolSetup } from '../GitHubToolSetup';

const scope = {
  apiBase: 'https://github-tool.test',
  authorityKey: 'owner',
  isCurrent: () => true,
};
const device = vi.hoisted(() => ({ deviceClass: 'host' }));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => device,
}));

/** A host as its route answers; the test moves `view` on. */
function host(view: Partial<GitHubToolView> = {}, status = 200) {
  const state = {
    view: {
      version: '2.108.0',
      bytes: 14_320_655,
      number: 'fixture.1',
      ...view,
    } as GitHubToolView,
    sent: [] as [string, unknown][],
    lose: false,
  };
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport: async (_url, init) => {
      const reply = (body: unknown, code = 200) =>
        new Response(JSON.stringify(body), {
          status: code,
          headers: { 'content-type': 'application/json' },
        });
      if (status !== 200)
        return reply(
          { success: false, code: 'operator_only', error: 'refused' },
          status,
        );
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        const { number } = JSON.parse(String(init?.body));
        state.sent.push([method, number]);
        if (state.lose) throw new TypeError('connection lost');
        if (number !== state.view.number || state.view.other)
          return reply({ success: false, code: 'x', error: 'refused' }, 409);
        const { failure: _before, ...rest } = state.view;
        state.view =
          method === 'POST'
            ? { ...rest, number: 'fixture.2', received: 0 }
            : { ...rest, ending: true };
      }
      return reply({ success: true, data: state.view });
    },
  }));
  return state;
}
const ready = vi.fn();
const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <GitHubToolSetup
        authority={scope}
        stationName="Team Station"
        onReady={ready}
        fallback={<p>Install it yourself</p>}
      />
    </QueryClientProvider>,
  );
const tick = (ms = 50) => act(() => vi.advanceTimersByTimeAsync(ms));
const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await tick();
};
const button = (name: string) => screen.queryByRole('button', { name });

beforeEach(() => {
  vi.useFakeTimers();
  device.deviceClass = 'host';
  ready.mockClear();
});
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.useRealTimers();
});

test('says what one press fetches, shows how far it is, and goes on by itself', async () => {
  const state = host();
  mount();
  await tick();
  expect(
    screen.getByText('Station gets GitHub’s own tool, then you sign in.'),
  ).toBeTruthy();
  expect(screen.getByText('14 MB, only for Station')).toBeTruthy();
  await press('Details');
  expect(screen.getByText(/GitHub CLI 2\.108\.0/)).toBeTruthy();
  expect(
    screen.getByText(
      /The sign-in stays in GitHub’s own place on Team Station\. To remove the sign-in too, sign out here first\./,
    ),
  ).toBeTruthy();
  await press('Set up GitHub');
  expect(state.sent).toEqual([['POST', 'fixture.1']]);
  expect(button('Getting it…')).toBeTruthy();
  state.view = { ...state.view, received: 9_400_000 };
  await tick(1_100);
  expect(screen.getByText('9 of 14 MB')).toBeTruthy();
  expect(ready).not.toHaveBeenCalled();
  const { received: _done, ...rest } = state.view;
  state.view = { ...rest, found: 'station' };
  await tick(1_100);
  expect(ready).toHaveBeenCalledOnce();
  expect(button('Set up GitHub')).toBeNull();
});

test('there by now: it goes on without a press', async () => {
  host({ found: 'person' });
  mount();
  await tick();
  expect(ready).toHaveBeenCalledOnce();
});

test('Stop ends it, and it can be pressed again', async () => {
  const state = host({ number: 'fixture.2', received: 1 });
  mount();
  await tick();
  await press('Stop');
  expect(state.sent).toEqual([['DELETE', 'fixture.2']]);
  const { received: _done, ending: _ended, ...rest } = state.view;
  state.view = rest;
  await tick(1_100);
  expect(button('Set up GitHub')).toBeTruthy();
  expect(screen.queryByText(/Couldn’t|wasn’t/)).toBeNull();
});

test.each([
  ['host', 'Check your internet connection.'],
  ['paired', 'Check the connection of Team Station.'],
])(
  'GitHub can’t be reached, on a %s device: whose connection',
  async (deviceClass, detail) => {
    device.deviceClass = deviceClass;
    host({ failure: 'unreachable' });
    mount();
    await tick();
    expect(screen.getByText('Couldn’t reach GitHub')).toBeTruthy();
    expect(screen.getByText(detail)).toBeTruthy();
    await press('Try again');
    expect(screen.queryByText('Couldn’t reach GitHub')).toBeNull();
    expect(button('Getting it…')).toBeTruthy();
  },
);

test('something else is being installed: said at the press, and free again by itself', async () => {
  const state = host({ other: 'Goose' });
  mount();
  await tick();
  const says = 'Goose is being installed. Wait for it to finish.';
  expect(screen.queryByText(says)).toBeNull();
  await press('Set up GitHub');
  expect(screen.getByText(says)).toBeTruthy();
  const { other: _over, ...rest } = state.view;
  state.view = rest;
  await tick(3_100);
  expect(screen.queryByText(says)).toBeNull();
  expect(state.sent).toHaveLength(1);
});

test('no answer: it says so, and sends nothing by itself', async () => {
  const state = host();
  mount();
  await tick();
  state.lose = true;
  await press('Set up GitHub');
  expect(screen.getByText('Station didn’t answer. Try again.')).toBeTruthy();
  await tick(60_000);
  expect(state.sent).toHaveLength(1);
});

test.each([
  ['anyone but the operator', () => host({}, 403)],
  ['an older host', () => host({}, 404)],
  ['a computer GitHub has no build for', () => host({ bytes: undefined })],
])('%s keeps the plain way', async (_who, serve) => {
  serve();
  mount();
  await tick();
  expect(screen.getByText('Install it yourself')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});
