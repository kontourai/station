/** @vitest-environment jsdom */

import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { AuthorityPersistenceContext } from '../../../contexts/AuthorityPersistenceContext';
import { HeaderUsageStatus } from '../HeaderUsageStatus';

const scope = {
  apiBase: 'https://allowances.example.test',
  authorityKey: 'allowance-owner',
  isCurrent: () => true,
};
const state = vi.hoisted(() => ({ enabled: true }));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'usage-status-capsule', enabled: state.enabled }],
  }),
  useEngineConnectionsQuery: () => ({
    isSuccess: true,
    data: [
      {
        id: 'codex',
        type: 'codex',
        name: 'Codex',
        enabled: true,
        config: {},
        prerequisites: [{ id: 'codex-auth', status: 'installed' }],
      },
    ],
  }),
  useModelConnectionsQuery: () => ({
    isSuccess: true,
    data: [{ id: 'ollama', name: 'Ollama' }],
  }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));

afterEach(() => setClientCredentialResolver(undefined));

function StationMenu() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-label="Station menu"
        aria-describedby="allowance-warning"
        onClick={() => setOpen(!open)}
      >
        Station menu
        <HeaderUsageStatus warningId="allowance-warning" />
      </button>
      {open && <HeaderUsageStatus />}
    </>
  );
}

function mountHeaderUsage(usedPercent: number) {
  const resetsAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const transport = vi.fn(async (url: RequestInfo | URL) => {
    const request = new URL(String(url));
    let data: unknown;
    if (request.pathname.endsWith('/codex/accounts')) {
      data = {
        engine: 'codex',
        activeProfileRef: 'primary',
        accounts: [
          {
            ref: 'primary',
            label: 'Work account',
            authState: 'authenticated',
            login: 'device-code',
          },
        ],
      };
    } else if (
      request.pathname.endsWith('/codex/account-usage') &&
      request.searchParams.get('profileRef') === 'primary'
    ) {
      data = {
        status: 'ok',
        fetchedAt: new Date().toISOString(),
        exhausted: false,
        windows: [
          { id: 'short', label: 'Five-hour limit', usedPercent: 32 },
          { id: 'week', label: 'Weekly limit', usedPercent, resetsAt },
        ],
      };
    } else
      throw new Error(
        `Unexpected allowance read ${request.pathname}${request.search}`,
      );
    return Response.json({ success: true, data });
  });
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport,
  }));
  const query = new QueryClient();
  const tree = () => (
    <QueryClientProvider client={query}>
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'allowance-owner',
          observation: {
            schemaVersion: 'station.authority-observation/v1',
            environmentId: 'test',
            principal: { kind: 'human', id: 'human:local:operator' },
            grant: { kind: 'operator' },
          },
        }}
      >
        <StationMenu />
      </AuthorityPersistenceContext.Provider>
    </QueryClientProvider>
  );
  const { rerender } = render(tree());
  return { transport, resetsAt, refreshPreview: () => rerender(tree()) };
}

test.each([
  [89, 11, false],
  [90, 10, false],
  [90.5, 9.5, true],
  [100, 0, true],
] as const)(
  'the header warns only below 10%% left (%s%% used)',
  async (used, left, warns) => {
    state.enabled = true;
    const { resetsAt } = mountHeaderUsage(used);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Station menu' }),
    );
    const dialog = within(
      await screen.findByRole('region', { name: 'Provider allowances' }),
    );
    const account = within(
      dialog.getByRole('region', { name: 'ChatGPT subscription' }),
    );
    expect(
      await account.findByRole('meter', {
        name: `Weekly limit: ${left}% left`,
      }),
    ).toBeTruthy();
    expect(
      account.getByRole('meter', { name: 'Five-hour limit: 68% left' }),
    ).toBeTruthy();
    expect(account.getByText(/resets/).getAttribute('datetime')).toBe(resetsAt);
    expect(
      account.getByText('ChatGPT subscription · Work account'),
    ).toBeTruthy();
    expect(dialog.getByText('Ollama')).toBeTruthy();
    expect(dialog.getByText('Allowance not reported')).toBeTruthy();
    expect(dialog.getAllByRole('meter')).toHaveLength(2);
    expect(
      dialog.getByRole('link', { name: 'Open Providers' }).getAttribute('href'),
    ).toBe('/customize/providers');
    const trigger = screen.getByRole('button', { name: 'Station menu' });
    expect(trigger.querySelector('.status-pill--caution') !== null).toBe(warns);
    fireEvent.click(trigger);
    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: 'Provider allowances' }),
      ).toBeNull(),
    );
  },
);

test('turning off the preview removes the usage entry and its allowance reads', async () => {
  state.enabled = false;
  const { transport, refreshPreview } = mountHeaderUsage(50);
  expect(screen.queryByRole('button', { name: 'Usage' })).toBeNull();
  expect(transport).not.toHaveBeenCalled();
  state.enabled = true;
  refreshPreview();
  fireEvent.click(await screen.findByRole('button', { name: 'Station menu' }));
  expect(
    await screen.findByRole('meter', { name: 'Weekly limit: 50% left' }),
  ).toBeTruthy();
  state.enabled = false;
  refreshPreview();
  expect(
    screen.queryByRole('region', { name: 'Provider allowances' }),
  ).toBeNull();
  expect(screen.queryByRole('button', { name: 'Usage' })).toBeNull();
});
