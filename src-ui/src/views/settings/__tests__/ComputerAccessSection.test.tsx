/** @vitest-environment jsdom */

import type { ComputerAccessStatus } from '@kontourai/station-contracts/computer-access';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const fetchMock = vi.fn();

vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  authenticatedFetch: (url: unknown, init?: RequestInit) =>
    fetchMock(String(url ?? ''), init),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station' }),
}));
vi.mock('../../../live-surface/LiveSurfaceCanvas', () => ({
  LiveSurfaceCanvas: ({ label }: { label: string }) => (
    <div data-testid="live-surface">{label}</div>
  ),
}));

const { ComputerAccessSection } = await import('../ComputerAccessSection');

function status(
  partial: Partial<ComputerAccessStatus> = {},
): ComputerAccessStatus {
  return {
    enabled: false,
    host: {
      platform: 'linux',
      blockers: [],
      driver: {
        source: 'path',
        path: '/usr/bin/cua-driver',
        version: '0.79.3',
      },
      permissions: { accessibility: 'unknown', screenRecording: 'unknown' },
    },
    requests: [],
    bindings: [],
    ...partial,
  };
}

function respond(body: unknown, statusCode = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status: statusCode,
      headers: { 'content-type': 'application/json' },
    }),
  );
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ComputerAccessSection />
    </QueryClientProvider>,
  );
}

beforeEach(() => fetchMock.mockReset());
afterEach(cleanup);

test('renders nothing for a caller the routes refuse', async () => {
  fetchMock.mockImplementation(() =>
    respond({ ok: false, code: 'operator-only' }, 403),
  );
  const { container } = renderSection();
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  await waitFor(() => expect(container.innerHTML).toBe(''));
});

test('is off by default and turning it on posts exactly { enabled: true }', async () => {
  fetchMock.mockImplementation((url = '') =>
    String(url).endsWith('/settings')
      ? respond({ ok: true, status: status({ enabled: true }) })
      : respond({ ok: true, status: status() }),
  );
  renderSection();
  const toggle = await screen.findByRole('switch', {
    name: 'Let agents ask to use a window',
  });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(screen.queryByText('Requests')).toBeNull();
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      'http://station/api/computer-access/settings',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ enabled: true }),
      }),
    ),
  );
  expect(await screen.findByText('No agent is asking right now.')).toBeTruthy();
});

test('names an actionable blocker such as Wayland', async () => {
  fetchMock.mockImplementation(() =>
    respond({
      ok: true,
      status: status({
        enabled: true,
        host: {
          ...status().host,
          blockers: ['wayland-unsupported'],
        },
      }),
    }),
  );
  renderSection();
  expect(await screen.findByText(/uses Wayland/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
});

test('says plainly that a helper program is missing, and names it behind Details', async () => {
  fetchMock.mockImplementation(() =>
    respond({
      ok: true,
      status: status({
        enabled: true,
        host: { ...status().host, blockers: ['driver-missing'] },
      }),
    }),
  );
  renderSection();
  expect(await screen.findByText('A helper program is missing.')).toBeTruthy();
  expect(screen.getByText(/Install cua-driver/).closest('details')?.open).toBe(
    false,
  );
});

test('approves a request for the exact chosen window with control', async () => {
  const request = {
    requestId: '11111111-1111-4111-8111-111111111111',
    agent: {
      sessionId: 'session-abcdef12',
      conversationId: 'c',
      projectId: 'p',
      projectSlug: 'demo',
    },
    wantsControl: true,
    reason: 'fill the form',
    createdAt: 0,
    expiresAt: 1,
    state: 'pending' as const,
  };
  fetchMock.mockImplementation((url = '') => {
    if (String(url).endsWith('/windows'))
      return respond({
        ok: true,
        windows: [
          { pid: 10, windowId: '20', title: 'Form', app: 'Editor' },
          { pid: 11, windowId: '21', title: 'Inbox', app: 'Mail' },
        ],
      });
    if (String(url).endsWith('/approve'))
      return respond({ ok: true, binding: {} });
    return respond({
      ok: true,
      status: status({ enabled: true, requests: [request] }),
    });
  });
  renderSection();
  expect(await screen.findByText(/fill the form/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Choose window' }));
  fireEvent.click(await screen.findByRole('radio', { name: /Editor Form/ }));
  fireEvent.click(
    screen.getByRole('checkbox', {
      name: 'Also allow clicking, scrolling and typing in this window',
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      `http://station/api/computer-access/requests/${request.requestId}/approve`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ pid: 10, windowId: '20', control: true }),
      }),
    ),
  );
});
