/** @vitest-environment jsdom */

/**
 * "Archive older conversations" in the storage report, mounted with the real
 * SDK hooks; only the network is stubbed. The host decides whether there is
 * enough to gain: the panel offers the action only when its report carries an
 * `archiveOffer`.
 */
import type {
  StorageReport,
  StorageReportArchiveOffer,
} from '@kontourai/station-contracts/system-status';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { StorageReportPanel } from '../StorageReport';

const API = 'http://station.test';
const OFFER: StorageReportArchiveOffer = {
  sessions: 42,
  estimatedBytes: 300 * 1024 ** 2,
  days: 30,
  running: false,
};

let archiveOffer: StorageReportArchiveOffer | null | undefined;
let archiveStatus = 200;
const requests: { method: string; path: string }[] = [];

const respond = (data: unknown, status = 200) =>
  Response.json(
    status < 400 ? { success: true, data } : { success: false, error: data },
    { status },
  );

beforeEach(() => {
  archiveOffer = undefined;
  archiveStatus = 200;
  requests.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), API);
      const method = init?.method ?? 'GET';
      requests.push({ method, path: url.pathname });
      if (url.pathname.endsWith('/api/feature-previews'))
        return respond([
          {
            id: 'storage-report',
            label: 'Database storage report',
            description: 'Graduated.',
            enabled: true,
            graduated: true,
          },
        ]);
      if (url.pathname.endsWith('/storage/archive-conversations')) {
        if (archiveStatus !== 200)
          return respond(
            'Only the Station operator can archive conversations.',
            archiveStatus,
          );
        if (archiveOffer) archiveOffer = { ...archiveOffer, running: true };
        return respond({ running: true });
      }
      if (url.pathname.endsWith('/api/diagnostics/storage')) {
        const report: StorageReport = {
          sampledAt: Date.now(),
          inventoryComplete: true,
          stores: [],
          largestSessions: [],
          ...(archiveOffer !== undefined ? { archiveOffer } : {}),
        };
        return respond(report);
      }
      return respond('not found', 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openReport() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={client}>
      <StorageReportPanel apiBase={API} />
    </QueryClientProvider>,
  );
  fireEvent.click(
    await screen.findByRole('button', { name: /Storage report/ }),
  );
  await screen.findByRole('button', { name: 'Refresh report' });
}

test.each([
  ['too little to gain', null],
  ['a Station that cannot archive', undefined],
] as const)('%s: no offer', async (_label, offer) => {
  archiveOffer = offer;
  await openReport();
  expect(screen.queryByText('Archive older conversations')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
});

test('enough to gain: the offer says how much, and Archive starts the run', async () => {
  archiveOffer = OFFER;
  await openReport();
  expect(await screen.findByText('Archive older conversations')).toBeTruthy();
  expect(screen.getByText(/Could free up to 300/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
  await screen.findByText('Archiving');
  expect(
    requests.filter(
      (r) =>
        r.method === 'POST' &&
        r.path.endsWith('/storage/archive-conversations'),
    ),
  ).toHaveLength(1);
  // The report read again says the run is going.
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull(),
  );
});

test('a refused start is said on the offer', async () => {
  archiveOffer = OFFER;
  archiveStatus = 403;
  await openReport();
  fireEvent.click(await screen.findByRole('button', { name: 'Archive' }));
  expect(await screen.findByText('Not started')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Archive' })).toBeTruthy();
});
