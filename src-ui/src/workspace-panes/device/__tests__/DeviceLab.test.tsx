// @vitest-environment jsdom
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  authorizeScope,
  renderInQueryClient,
} from '../../__tests__/deviceWorkspacePaneHarness';
import DeviceLab from '../DeviceLab';

const scope = { apiBase: 'http://station.test', authorityKey: 'authority-1' };
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setClientCredentialResolver();
});
function setup(active = false, operator = false) {
  const expiresAt = Date.now() + 60000;
  authorizeScope(scope);
  const writes: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (
        !url.pathname.endsWith('/toolchain/lab') ||
        url.searchParams.get('projectSlug') !== 'alpha'
      )
        return new Response(null, { status: 404 });
      if (init?.method === 'POST') writes.push(JSON.parse(String(init.body)));
      if (
        init?.method === 'POST' &&
        JSON.parse(String(init.body)).kind === 'screen'
      )
        return Response.json({
          success: true,
          data: { image: 'iVBORw0KGgoAAA==' },
        });
      return Response.json({
        success: true,
        data: {
          operator,
          projects: [],
          enabled: ['browserstack'],
          slots: [
            {
              id: 'shared',
              label: 'Shared phone',
              provider: 'browserstack',
              platform: 'ios',
              owner: 'operator',
              storage: 'file',
              granted: true,
              remainingMinutes: 30,
              usage: {
                dailyMinutes: 60,
                projects: [{ slug: 'alpha', minutes: 10 }],
              },
              state: active ? 'active' : 'available',
              ...(active ? { reservation: { id: 'lease-1', expiresAt } } : {}),
              waiting: 0,
              position: 0,
            },
          ],
        },
      });
    }),
  );
  renderInQueryClient(
    <DeviceLab scope={scope} projectSlug="alpha" onClose={() => {}} />,
  );
  return writes;
}
test('a paid reservation names the payer and sends nothing on cancel', async () => {
  const writes = setup();
  const reserve = await screen.findByRole('button', { name: 'Reserve' });
  fireEvent.click(reserve);
  expect(
    await screen.findByText(/15 minutes on the operator account/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(writes).toEqual([]);
  fireEvent.click(reserve);
  fireEvent.click(screen.getByRole('button', { name: 'Reserve and charge' }));
  await waitFor(() =>
    expect(writes).toEqual([
      { kind: 'reserve', slot: 'shared', minutes: 15, confirmCharge: true },
    ]),
  );
});
test('a Project admin can save a separate key without operator controls or an automatic start', async () => {
  const writes = setup();
  fireEvent.click(await screen.findByRole('button', { name: 'Accounts' }));
  expect(screen.queryByRole('button', { name: 'Providers' })).toBeNull();
  const change = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  change('Display name', 'Our phone');
  change('Device model', 'iPhone');
  change('bs:// app ID', 'bs://test');
  change('Username', 'test');
  change('Access key', 'fixture');
  fireEvent.click(screen.getByRole('button', { name: 'Save account' }));
  await waitFor(() =>
    expect(writes).toEqual([
      expect.objectContaining({
        kind: 'connect',
        owner: 'project',
        storage: 'keyring',
        account: expect.objectContaining({
          secret: 'fixture',
          provider: 'browserstack',
        }),
      }),
    ]),
  );
  expect(screen.queryByDisplayValue('fixture')).toBeNull();
});

test('Usage separates this Project from the shared allowance without starting a session', async () => {
  const writes = setup();
  fireEvent.click(await screen.findByRole('button', { name: 'Usage' }));
  expect(
    screen
      .getByRole('meter', { name: /Shared phone.*30 of 60 min left/ })
      .getAttribute('value'),
  ).toBe('50');
  expect(
    screen.getByText('alpha', { selector: 'span' }).parentElement?.textContent,
  ).toContain('10 min');
  expect(screen.getByText('Other usage').parentElement?.textContent).toContain(
    '20 min',
  );
  expect(screen.queryByRole('button', { name: 'Reserve' })).toBeNull();
  expect(writes).toEqual([]);
});
test('closing the viewer stops refresh without returning the reservation', async () => {
  const writes = setup(true);
  fireEvent.click(await screen.findByRole('button', { name: 'View screen' }));
  await screen.findByAltText('Remote device screenshot');
  expect(writes).toEqual([
    { kind: 'screen', slot: 'shared', reservation: 'lease-1' },
  ]);
  await waitFor(() => expect(writes).toHaveLength(2), { timeout: 3000 });
  fireEvent.click(screen.getByRole('button', { name: 'Close screen' }));
  expect(screen.queryByAltText('Remote device screenshot')).toBeNull();
  expect(screen.getByRole('button', { name: 'Return device' })).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(writes).toHaveLength(2);
});

test('the account removal icon identifies the slot and leaves sharing and storage intact on cancel', async () => {
  const writes = setup(false, true);
  fireEvent.click(await screen.findByRole('button', { name: 'Accounts' }));
  expect(screen.getByRole('button', { name: 'Move to keychain' })).toBeTruthy();
  expect(
    screen.getByRole('button', { name: 'Revoke from alpha' }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Remove Shared phone' }));
  expect(await screen.findByText('Remove this account?')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(writes).toEqual([]);
});
