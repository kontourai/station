/** @vitest-environment jsdom */

import {
  ConnectionStore,
  ConnectionsProvider,
  useConnections,
} from '@kontourai/station-connect';
import { fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { LocalUiSessionGate } from '../components/LocalUiSessionGate';
import { resetLocalUiBootstrapForTests } from '../lib/local-ui-bootstrap';

const local = window.location.origin;
const remote = 'https://remote.example.test';

function SelectedStation() {
  const { apiBase } = useConnections();
  return <main>Managing {apiBase}</main>;
}

function launch(path: string, selectRemote = true, apiBase = local) {
  window.history.replaceState(null, '', path);
  const storage = new Map<string, string>();
  const store = new ConnectionStore({
    storage: {
      get: (key) => storage.get(key) ?? null,
      set: (key, value) => {
        storage.set(key, value);
      },
      remove: (key) => storage.delete(key),
    },
    locks: null,
  });
  const host = store.add('Host', local);
  const other = store.add('Remote', remote);
  store.setActive(selectRemote ? other.id : host.id);
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({}),
  );
  vi.stubGlobal('fetch', fetch);
  render(
    <StrictMode>
      <ConnectionsProvider store={store} defaultUrl={local}>
        <LocalUiSessionGate apiBase={apiBase}>
          <SelectedStation />
        </LocalUiSessionGate>
      </ConnectionsProvider>
    </StrictMode>,
  );
  return { store, fetch };
}

afterEach(() => {
  resetLocalUiBootstrapForTests();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

test.each([
  '/station',
  '/station/devices',
  '/settings?view=system&highlight=core-app-updates',
])(
  'holds %s until the operator switches to the local Station',
  async (path) => {
    const { store } = launch(
      `${path + (path.includes('?') ? '&' : '?')}stationTarget=local`,
    );
    const button = await screen.findByRole('button', {
      name: 'Switch to local Station',
    });
    expect(store.getActive()?.url).toBe(remote);
    expect(screen.getByRole('main').contains(button)).toBe(true);
    expect(screen.queryByText(/^Managing /)).toBeNull();
    fireEvent.click(button);
    const controls = await screen.findByText(`Managing ${local}`);
    expect(screen.getByRole('main')).toBe(controls);
    expect(window.location.pathname + window.location.search).toBe(path);
  },
);

test('exchanges a CLI link once on the host and never shows remote controls', async () => {
  const { fetch } = launch(
    `/station?stationTarget=local#station-ui-bootstrap=${'a'.repeat(43)}`,
  );
  const button = await screen.findByRole('button', {
    name: 'Switch to local Station',
  });
  expect(window.location.hash).toBe('');
  expect(fetch).toHaveBeenCalledWith(
    `${local}/.well-known/station/v1/pairing/ui-bootstrap`,
    expect.objectContaining({ method: 'POST' }),
  );
  fireEvent.click(button);
  await screen.findByText(`Managing ${local}`);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('a browser already on the host opens management directly', async () => {
  launch('/station?stationTarget=local', false);
  await screen.findByText(`Managing ${local}`);
  expect(window.location.search).toBe('');
});

test('ordinary Station links still use the selected connection', async () => {
  launch('/station');
  await screen.findByText(`Managing ${remote}`);
});

test('never exchanges a host token against an API override', async () => {
  const { fetch, store } = launch(
    `/station?stationTarget=local#station-ui-bootstrap=${'b'.repeat(43)}`,
    true,
    remote,
  );
  const notice = await screen.findByText('Local controls unavailable');
  expect(screen.getByRole('main').contains(notice)).toBe(true);
  expect(window.location.hash).toBe('');
  expect(store.getActive()?.url).toBe(remote);
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.queryByText(/^Managing /)).toBeNull();
});

test('only opens a fixed management route, without an old chat overlay', async () => {
  launch('/station/devices?stationTarget=local&surface=chat&chat=old', false);
  await screen.findByText(`Managing ${local}`);
  expect(window.location.pathname).toBe('/station/devices');
  expect(window.location.search).toBe('');
});

test('does not redirect unrelated pages to a different Station', async () => {
  launch('/settings?view=appearance&stationTarget=local');
  await screen.findByText(`Managing ${remote}`);
});
