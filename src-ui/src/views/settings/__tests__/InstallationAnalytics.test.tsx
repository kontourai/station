/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { InstallationAnalytics } from '../InstallationAnalytics';

const request = vi.hoisted(() => vi.fn());
const device = vi.hoisted(() => ({ developerToolsEnabled: false }));
vi.mock('@kontourai/station-sdk', () => ({ mutateJson: request }));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.test',
    authorityKey: 'current',
    isCurrent: () => true,
  }),
}));
vi.mock('../../../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => device,
}));
afterEach(() => {
  cleanup();
  request.mockReset();
});
// Only Kontour's own people choose a group, with Developer tools on.
test.each([
  [false, 'external'],
  [true, 'internal'],
])(
  'linked reports require a deliberate choice and deletion requires confirmation (Developer tools: %s)',
  async (developerToolsEnabled, population) => {
    device.developerToolsEnabled = developerToolsEnabled;
    let active = false;
    request.mockImplementation(async (_url, _method, _opts, body) => {
      if (body.action === 'enroll') active = true;
      if (body.action === 'erase') active = false;
      return Response.json({
        data: {
          active,
          enrolled: active,
          available: true,
          pending: 0,
          expired: 0,
          history: [],
          population,
        },
      });
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <InstallationAnalytics />
      </QueryClientProvider>,
    );
    const optIn = await screen.findByText('Agree and share linked reports');
    expect(request.mock.calls.map((call) => call[3].action)).toEqual([
      'status',
    ]);
    if (developerToolsEnabled)
      fireEvent.change(screen.getByRole('combobox'), {
        target: { value: population },
      });
    else expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.click(optIn);
    await screen.findByText('Stop linked reports');
    expect(request.mock.calls[1][3]).toEqual({
      action: 'enroll',
      population,
      revision: 'station-installation/v1',
    });
    fireEvent.click(screen.getByText('Delete linked reports'));
    expect(active).toBe(true);
    expect(
      screen.queryByRole('button', { name: 'Stop linked reports' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(active).toBe(true);
    expect(
      screen.getByRole('button', { name: 'Stop linked reports' }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Delete linked reports' }),
    );
    fireEvent.click(screen.getByText('Confirm deletion'));
    await waitFor(() => expect(active).toBe(false));
    expect(
      await screen.findByText('Agree and share linked reports'),
    ).toBeTruthy();
  },
);

test('the turn breakdown totals confirmed days and leaves pending reports separate', async () => {
  request.mockResolvedValueOnce(
    Response.json({
      data: {
        enrolled: true,
        active: true,
        available: true,
        population: 'internal',
        pending: 3,
        expired: 1,
        history: [
          {
            day: '2026-12-09',
            version: '0.2.0',
            completed: 8,
            failed: 2,
            aborted: 0,
          },
          {
            day: '2026-12-11',
            version: '0.2.1',
            completed: 5,
            failed: 0,
            aborted: 4,
          },
        ],
      },
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InstallationAnalytics />
    </QueryClientProvider>,
  );
  expect(await screen.findByText('13 completed')).toBeTruthy();
  expect(screen.getByText('2 failed')).toBeTruthy();
  expect(screen.getByText('4 canceled')).toBeTruthy();
  expect(screen.getByText('3')).toBeTruthy();
  fireEvent.click(screen.getByText('Daily reports · UTC'));
  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual(
    [
      expect.stringContaining('2026-12-11 · v0.2.1'),
      expect.stringContaining('2026-12-09 · v0.2.0'),
    ],
  );
});

test('a failed status read can be retried without changing consent', async () => {
  request
    .mockReset()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({
        data: {
          available: true,
          enrolled: false,
          active: false,
          pending: 0,
          expired: 0,
          history: [],
        },
      }),
    );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InstallationAnalytics />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(
    await screen.findByText('Agree and share linked reports'),
  ).toBeTruthy();
  expect(request.mock.calls.map((call) => call[3].action)).toEqual([
    'status',
    'status',
  ]);
});
