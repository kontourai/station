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
vi.mock('@kontourai/station-sdk', () => ({ mutateJson: request }));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.test',
    authorityKey: 'current',
    isCurrent: () => true,
  }),
}));
afterEach(cleanup);
test('linked reports require a deliberate choice and deletion requires confirmation', async () => {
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
        population: 'internal',
      },
    });
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InstallationAnalytics />
    </QueryClientProvider>,
  );
  const optIn = await screen.findByText('Agree and share linked reports');
  expect(request.mock.calls.map((call) => call[3].action)).toEqual(['status']);
  fireEvent.change(screen.getByRole('combobox'), {
    target: { value: 'internal' },
  });
  fireEvent.click(optIn);
  await screen.findByText('Stop linked reports');
  expect(request.mock.calls[1][3]).toEqual({
    action: 'enroll',
    population: 'internal',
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
});
