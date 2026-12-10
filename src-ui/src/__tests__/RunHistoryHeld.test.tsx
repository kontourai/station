// @vitest-environment jsdom
/**
 * Run history held from an earlier answer, after a refresh that failed and
 * while offline: the runs stay under the one held note ("From {time} ·
 * Refresh", or "Offline · from {time}" with no action). "Couldn't load run
 * history" and its Retry are for a read with nothing to show.
 *
 * Each case seeds the run history the way an earlier answer would have, then
 * lets the real query's refresh be refused (HTTP 503) or paused (offline).
 */
import type { RunSummary } from '@kontourai/station-contracts/runs';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  _setApiBase,
  setClientCredentialResolver,
} from '@kontourai/station-sdk';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { JobDetail } from '../components/scheduler/JobDetail';
import { useLinkArrival } from '../components/scheduler/useDeepLinkRunFocus';
import { NavigationProvider } from '../contexts/NavigationContext';
import {
  AutomationRunsSection,
  useAutomationRunRows,
} from '../views/schedule/AutomationRunsSection';

const authority = {
  apiBase: 'https://station.test',
  authorityKey: 'run-history-held:1',
  isCurrent: () => true,
};

const held: RunSummary = {
  runId: 'schedule:built-in:daily-repo-digest:cached-run',
  source: 'schedule',
  sourceId: 'daily-repo-digest',
  providerId: 'built-in',
  status: 'completed',
  startedAt: '2026-11-27T15:00:00.000Z',
  updatedAt: '2026-11-27T15:00:03.000Z',
  completedAt: '2026-11-27T15:00:03.000Z',
  attempt: 1,
  maxAttempts: 1,
  retryEligible: false,
  metadata: { durationSecs: 3, legacyLogId: 'cached-run' },
} as unknown as RunSummary;

const job = {
  name: 'daily-repo-digest',
  provider: 'built-in',
  enabled: true,
  agent: 'release-helper',
  schedule: { kind: 'cron', expr: '0 8 * * 1-5', timezone: 'UTC' },
  prompt: 'Summarize.',
  target: undefined,
} as unknown as SchedulerJob;

let client: QueryClient;
let reads: number;

beforeEach(() => {
  reads = 0;
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  _setApiBase(authority.apiBase);
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
  }));
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      if (url.pathname === '/scheduler/jobs')
        return json({ success: true, data: [] });
      if (url.pathname === '/api/runs') {
        reads += 1;
        return json({ success: false, error: 'Refresh refused' }, 503);
      }
      throw new Error(`Unexpected request ${url.href}`);
    }),
  );
});

afterEach(async () => {
  cleanup();
  onlineManager.setOnline(true);
  await client.cancelQueries();
  client.clear();
  setClientCredentialResolver(undefined);
  _setApiBase('');
  vi.unstubAllGlobals();
});

/** The cache holds an answer from five minutes ago, so its refresh is due. */
function seedHeld(runs: RunSummary[] = [held]) {
  client.setQueryData(['runs'], runs, { updatedAt: Date.now() - 5 * 60_000 });
}

function Runs() {
  const { query, rows } = useAutomationRunRows(job);
  return (
    <AutomationRunsSection
      job={job}
      rows={rows}
      query={query}
      runTarget={null}
      linkArrival={useLinkArrival(null)}
      destinations={
        { openChat: vi.fn(), openTask: vi.fn() } as unknown as Parameters<
          typeof AutomationRunsSection
        >[0]['destinations']
      }
    />
  );
}

const notes = () => document.querySelectorAll('.held-read-note');

for (const [label, ui] of [
  ['the automation page', <Runs key="page" />],
  [
    'the run table',
    <JobDetail key="table" name="daily-repo-digest" providerId="built-in" />,
  ],
] as const) {
  describe(label, () => {
    const mount = () =>
      render(
        <QueryClientProvider client={client}>
          <NavigationProvider>{ui}</NavigationProvider>
        </QueryClientProvider>,
      );

    test('cached runs and a refused refresh read From {time} · Refresh, never "Couldn\'t refresh run history"', async () => {
      seedHeld();
      mount();
      await waitFor(() => expect(notes()).toHaveLength(1));
      expect(notes()[0].textContent).toMatch(/^From .+·Refresh$/);
      expect(
        screen.queryByText(/couldn.t (refresh|load) run history/i),
      ).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      // The runs stay.
      expect(
        document.querySelector('.automation-page__runs, .schedule__logs'),
      ).toBeTruthy();
      // Refresh asks again, in place.
      const before = reads;
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      await waitFor(() => expect(reads).toBeGreaterThan(before));
    });

    test('offline it reads Offline · from {time}, with no Refresh and no Retry', async () => {
      seedHeld();
      await act(async () => onlineManager.setOnline(false));
      mount();
      await waitFor(() => expect(notes()).toHaveLength(1));
      expect(notes()[0].textContent).toMatch(/^Offline · from /);
      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(
        screen.queryByText(/couldn.t (refresh|load) run history/i),
      ).toBeNull();
    });

    test('with no runs held, a refused read is "Couldn\'t load run history" with one Retry', async () => {
      mount();
      expect(await screen.findByText("Couldn't load run history")).toBeTruthy();
      expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
      expect(notes()).toHaveLength(0);
    });
  });
}
