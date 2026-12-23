// @vitest-environment jsdom
import {
  _setApiBase,
  setClientCredentialResolver,
} from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { StationOtherStations } from '../StationOtherStations';

const state = vi.hoisted(() => ({
  scope: {
    apiBase: 'http://localhost:4567',
    authorityKey: 'owner',
    isCurrent: () => true,
  },
  operator: true,
  remove: vi.fn(),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => state.scope,
}));
vi.mock('../../../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({
    observation: {
      grant: state.operator
        ? { kind: 'operator' }
        : { kind: 'device', grantedScopes: ['access:manage'] },
    },
  }),
}));
vi.mock('../../../hooks/useActiveStationName', () => ({
  useThisStationName: () => 'Laptop',
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));

const revision = 'a'.repeat(43);
const peer = {
  environmentId: 'studio#1',
  apiBase: 'https://studio.example.test',
  label: 'Studio',
  scope: 'orchestration:read orchestration:operate',
  updatedAt: 1,
  createdAt: 1,
  removalRevision: revision,
};
const base = `${state.scope.apiBase}/api/environments/peers`;
let rows: (typeof peer)[];

beforeEach(() => {
  state.operator = true;
  state.scope.authorityKey = 'owner';
  state.remove.mockReset();
  _setApiBase(state.scope.apiBase);
  setClientCredentialResolver(() => ({
    origin: state.scope.apiBase,
    requestAuthority: { ...state.scope },
  }));
  rows = [peer];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') return state.remove(url, init);
    if (url === base) return Response.json({ success: true, data: rows });
    if (url === `${base}/enrollments`)
      return Response.json({ success: true, data: { canEnroll: false } });
    throw new Error(`Unexpected URL ${url}`);
  });
});

afterEach(() => {
  setClientCredentialResolver(undefined);
  _setApiBase('');
  vi.unstubAllGlobals();
});

function show() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = () => (
    <QueryClientProvider client={client}>
      <StationOtherStations />
    </QueryClientProvider>
  );
  const { rerender } = render(view());
  return { client, refresh: () => rerender(view()) };
}

async function review() {
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Remove task connection to Studio',
    }),
  );
  const dialog = await screen.findByRole('alertdialog');
  return within(dialog);
}

test('cancel leaves the sender untouched and confirmation removes only the reviewed connection', async () => {
  state.remove.mockImplementation(() => {
    rows = [];
    return Response.json({ success: true });
  });
  const { client } = show();
  const key = [
    'orchestration-delegation-options',
    state.scope.apiBase,
    peer.environmentId,
  ];
  client.setQueryData(key, {});
  const dialog = await review();
  expect(dialog.getByText(/Laptop will forget/).textContent).toContain(
    'Devices with access on Studio',
  );
  expect(dialog.getByText(/studio.example.test/).textContent).toContain(
    peer.environmentId,
  );
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(state.remove).not.toHaveBeenCalled();
  fireEvent.click(
    (await review()).getByRole('button', { name: 'Remove connection' }),
  );
  await screen.findByText(/connected a Station for tasks yet/);
  expect(state.remove).toHaveBeenCalledExactlyOnceWith(
    `${base}/studio%231/revisions/${revision}`,
    expect.objectContaining({ method: 'DELETE', redirect: 'error' }),
  );
  expect(client.getQueryState(key)?.isInvalidated).toBe(true);
});

test('a stale confirmation cannot remove a replacement or retry automatically', async () => {
  state.remove.mockResolvedValueOnce(
    Response.json({ success: false }, { status: 409 }),
  );
  show();
  const dialog = await review();
  const confirm = dialog.getByRole('button', { name: 'Remove connection' });
  fireEvent.click(confirm);
  await dialog.findByText(/This connection changed/);
  expect(confirm.hasAttribute('disabled')).toBe(true);
  expect(state.remove).toHaveBeenCalledOnce();
});

test('changing operator authority at the same origin closes the previous review', async () => {
  const { refresh } = show();
  await review();
  state.scope.authorityKey = 'another-operator';
  refresh();
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  await screen.findByText('Studio');
  expect(state.remove).not.toHaveBeenCalled();
});

test('an inventory reader never gets operator controls even with a cached revision', async () => {
  state.operator = false;
  show();
  await screen.findByText('Studio');
  const setup = within(screen.getByRole('region', { name: 'Add Station' }));
  await setup.findByText(
    /check Local task connections and the approval address/,
  );
  expect(setup.queryByRole('button', { name: 'Connect for tasks' })).toBeNull();
  expect(
    setup.getByRole('link', { name: 'Open another Station' }),
  ).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: /Remove task connection/ }),
  ).toBeNull();
});
