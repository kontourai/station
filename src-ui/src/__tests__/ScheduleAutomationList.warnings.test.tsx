/**
 * @vitest-environment jsdom
 *
 * #6863: a row names the tool server its automation has lost, from the same
 * reads as the automation's page.
 */
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

const reads = vi.hoisted(() => ({
  servers: [] as Array<Record<string, unknown>>,
  refetchInterval: undefined as number | undefined,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useIntegrationInventoryQuery: (config: { refetchInterval?: number }) => {
    reads.refetchInterval = config.refetchInterval;
    return {
      data: {
        servers: reads.servers,
        gaps: { unreadable: [], complete: true },
      },
      isError: false,
    };
  },
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'scheduled-check-scripts', enabled: false }],
    isError: false,
  }),
}));
vi.mock('../hooks/useScheduler', () => ({
  useSchedulerProviders: () => ({
    data: [{ id: 'built-in', capabilities: ['check-scripts'] }],
  }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../views/schedule/useRunNow', () => ({
  useRunNow: () => ({
    state: { kind: 'idle' },
    ranFailed: null,
    pending: false,
    start: vi.fn(),
    check: vi.fn(),
    retry: vi.fn(),
  }),
}));

import { ScheduleAutomationList } from '../views/schedule/ScheduleAutomationList';

const NOW = Date.parse('2026-11-21T12:00:00.000Z');
const base = {
  provider: 'built-in',
  prompt: 'x',
  enabled: true,
  agent: 'helper',
  schedule: { kind: 'cron', expr: '0 8 * * *', timezone: 'UTC' },
} as const;
const list = (jobs: SchedulerJob[]) => (
  <ScheduleAutomationList
    jobs={jobs}
    agents={
      [
        {
          slug: 'helper',
          name: 'Helper',
          toolsConfig: { mcpServers: ['linear'] },
        },
      ] as never
    }
    projectName={() => undefined}
    onOpen={() => {}}
    isRunning={() => false}
    getMissedCount={() => 0}
    actions={{} as never}
    now={NOW}
  />
);
const row = (name: string) => within(screen.getByTestId(`job-row-${name}`));

beforeEach(() => {
  reads.servers = [];
});

test('names the one problem, counts several, and clears when the server is back', () => {
  const jobs: SchedulerJob[] = [
    { ...base, name: 'plain' },
    { ...base, name: 'checked', check: { script: 'exit 42' } },
  ];
  const view = render(list(jobs));
  expect(row('plain').getByText(/linear isn't on this Station/)).toBeTruthy();
  expect(
    row('checked').getByText(/2 things to fix before it runs/),
  ).toBeTruthy();
  reads.servers = [{ id: 'linear', enabled: true }];
  view.rerender(list([...jobs]));
  expect(row('plain').queryByText(/linear/)).toBeNull();
  expect(row('checked').getByText(/Check scripts are turned off/)).toBeTruthy();
});

test('a finished one-time automation has no next run to warn about', () => {
  render(
    list([
      {
        ...base,
        name: 'once',
        schedule: { kind: 'at', timeMs: NOW - 60_000 },
        lastRun: new Date(NOW - 60_000).toISOString(),
      },
    ]),
  );
  expect(row('once').queryByText(/isn't on this Station/)).toBeNull();
});

test('a change made elsewhere reaches a page left open within a minute', () => {
  render(list([{ ...base, name: 'plain' }]));
  expect(reads.refetchInterval).toBeLessThanOrEqual(60_000);
  expect(reads.refetchInterval).toBeGreaterThan(0);
});
