/** @vitest-environment jsdom */
import type {
  UsageRollup,
  UsageRollupRow,
} from '@kontourai/station-contracts/usage-rollup';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { schedulerJobDialogStore } from '../../../../contexts/scheduler-job-dialog-store';
import { TASK_SHAPING_EVENT } from '../../../../lib/task-shaping';
import { readCardSizes, writeCardSizes } from '../../home-chart-sizes';

const reads = vi.hoisted(() => ({
  usage: vi.fn(),
  jobs: undefined as unknown,
  tasks: undefined as unknown,
  tasksError: null as Error | null,
  remote: undefined as unknown,
}));
const scope = vi.hoisted(() => ({
  apiBase: 'http://station.test',
  authorityKey: 'owner',
  isCurrent: () => true,
}));
vi.mock('../../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../../contexts/ApiBaseContext')
  >()),
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('@kontourai/station-sdk/usage-rollup-query', async () => {
  const { useQuery } = await import('@tanstack/react-query');
  return {
    fetchUsageRollup: (query: { provider?: string }) => reads.usage(query),
    useUsageRollupQuery: (query: { provider?: string }) =>
      useQuery({
        queryKey: ['usage', query],
        queryFn: () => reads.usage(query),
        retry: false,
      }),
  };
});
vi.mock('@kontourai/station-sdk', async (importOriginal) => {
  const { useQuery } = await import('@tanstack/react-query');
  return {
    ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
    useSchedulerJobs: () =>
      useQuery({ queryKey: ['jobs'], queryFn: () => reads.jobs }),
    useTasksQuery: () => ({
      data: reads.tasks,
      error: reads.tasksError,
      dataUpdatedAt: 0,
      fetchStatus: 'idle',
      refetch: vi.fn(),
    }),
    useOrchestrationSessionsQuery: () => ({ data: [] }),
    useRemoteSessionsQuery: () => ({ data: reads.remote }),
  };
});
const navigate = vi.hoisted(() => vi.fn());
vi.mock('../../../../contexts/NavigationContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../../contexts/NavigationContext')
  >()),
  useNavigation: () => ({ navigate }),
}));
vi.mock('../../../../hooks/useActiveStationName', () => ({
  useActiveStationName: () => 'Anderson',
}));
vi.mock('../../../../components/home/HomeRecentWorkSection', () => ({
  HomeNeedsYou: ({ label }: { label: string }) => (
    <h3 id="home-needs-you-heading" tabIndex={-1}>
      {label}
    </h3>
  ),
}));

import { deviceSettingsStore } from '../../../../lib/device-settings-store';
import type { HomeWorkItem } from '../../home-view-model';
import { HomeDashboard, type HomeDashboardProps } from '../HomeDashboard';

const window14 = { from: '2026-12-09', to: '2026-12-22' };
const row = (day: string, extra: Partial<UsageRollupRow>): UsageRollupRow => ({
  key: `day:${day}`,
  day,
  stationId: 'local',
  provider: 'claude',
  pricingStatus: 'unpriced',
  receiptCount: 1,
  ...extra,
});
const rollup = (
  rows: UsageRollupRow[],
  coverage: Partial<UsageRollup['coverage'][number]> = {},
): UsageRollup => ({
  window: window14,
  rows,
  receipts: [],
  coverage: [
    {
      stationId: 'local',
      state: 'complete',
      window: window14,
      observedTurnCount: 3,
      usageReportedTurnCount: 3,
      providers: ['claude', 'codex'].map((provider) => ({
        provider,
        state: 'complete' as const,
        window: window14,
        observedTurnCount: 1,
      })),
      ...coverage,
    },
  ],
});
const usageRows = [
  row('2026-12-21', { inputTokens: 1_200 }),
  row('2026-12-22', {
    inputTokens: 3_000,
    outputTokens: 1_000,
    reportedCostBuckets: [
      { currency: 'USD', amount: 4.5 },
      { currency: 'EUR', amount: 2 },
    ],
    estimatedCostBuckets: [
      { currency: 'USD', amount: 9.25, pricingSnapshotId: 'p' },
    ],
  }),
];
const byEngine: Record<string, UsageRollupRow[]> = {
  claude: [
    row('2026-12-21', { inputTokens: 1_200 }),
    row('2026-12-22', { inputTokens: 3_000 }),
  ],
  codex: [row('2026-12-22', { outputTokens: 1_000 })],
};

const work = (id: string, lifecycleLabel: HomeWorkItem['lifecycleLabel']) =>
  ({
    id,
    stableId: id,
    kind: 'orchestration',
    title: id,
    projectLabel: 'Web',
    updatedAt: Date.now(),
    lifecycleLabel,
  }) as never;
const noLanes = {
  childrenById: new Map(),
  needsYou: [],
  running: [],
  idle: [],
  recentlyFinished: [],
  snoozed: [],
  settled: [],
  snoozedUntil: new Map(),
  now: Date.now(),
  isWoken: () => false,
  snooze: () => {},
  wake: () => {},
} as HomeDashboardProps['lanes'];

function mount(
  lanes: Partial<HomeDashboardProps['lanes']> = {},
  listed: Partial<HomeDashboardProps['lanes']> = lanes,
  model: Record<string, unknown> = {},
  fullCharts: HomeDashboardProps['fullCharts'] = [],
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // Home mounts the two parts around Continue and owns the table switch.
  const Board = () => {
    const [tables, setTables] = useState(false);
    const props: HomeDashboardProps = {
      lanes: { ...noLanes, ...lanes },
      listedLanes: { ...noLanes, ...listed },
      continueId: 'continue',
      model: {
        apiBase: 'http://station.test',
        projects: [{ slug: 'web', name: 'Web' }],
        agents: [],
        remoteUnavailable: [],
        remoteAuthenticationRequired: [],
        continueWork: vi.fn(),
        ...model,
      } as never,
      resolveProjectOpen: () => null,
      tables,
      onTables: setTables,
      fullCharts,
      onShown: () => {},
    };
    return (
      <>
        <HomeDashboard part="lead" {...props} />
        <section id="continue" tabIndex={-1} aria-label="Continue" />
        <HomeDashboard part="rest" {...props} />
      </>
    );
  };
  const view = render(
    <QueryClientProvider client={client}>
      <Board />
    </QueryClientProvider>,
  );
  return { ...view, client };
}

beforeEach(() => {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  Element.prototype.scrollIntoView = vi.fn();
  reads.jobs = [];
  reads.tasks = [];
  reads.tasksError = null;
  reads.remote = undefined;
  reads.usage.mockImplementation(async ({ provider }: { provider?: string }) =>
    rollup(provider ? (byEngine[provider] ?? []) : usageRows),
  );
});
afterEach(() => {
  navigate.mockReset();
  reads.usage.mockReset();
});

describe('Home’s figures', () => {
  test('state their period, keep currencies and estimates apart, and open Usage', async () => {
    mount();
    const cost = await screen.findByRole('link', {
      name: /^Reported cost \$4\.50 · €2\.00 Last 14 days · \$9\.25 est\.$/,
    });
    expect(
      screen.getByRole('link', { name: /^Tokens 5\.2k Last 14 days$/ }),
    ).toBeTruthy();
    fireEvent.click(cost);
    expect(navigate).toHaveBeenCalledWith('/usage');
  });

  test('"Show estimates" off leaves the estimate out', async () => {
    deviceSettingsStore.set('showEstimatedCosts', false);
    mount();
    await screen.findByRole('link', { name: /Reported cost \$4\.50/ });
    expect(screen.queryByText(/est\./)).toBeNull();
  });

  test('nothing reported is said in words, never as zero', async () => {
    reads.usage.mockResolvedValue(rollup([row('2026-12-22', {})]));
    mount();
    expect(
      await screen.findByRole('link', { name: /^Tokens Not reported/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: /^Reported cost Not reported/ }),
    ).toBeTruthy();
    expect(screen.getByText('No tokens reported in this period')).toBeTruthy();
  });

  test('a Station that has run nothing says none is recorded', async () => {
    reads.usage.mockResolvedValue(
      rollup([], {
        state: 'unknown',
        observedTurnCount: 0,
        usageReportedTurnCount: 0,
      }),
    );
    mount();
    expect(
      await screen.findByRole('link', {
        name: /^Tokens None recorded Last 14 days$/,
      }),
    ).toBeTruthy();
    expect(screen.getByText('No usage recorded in this period')).toBeTruthy();
  });

  test('a partial read says how much it covers', async () => {
    reads.usage.mockResolvedValue(
      rollup(usageRows, {
        state: 'partial',
        observedTurnCount: 52,
        usageReportedTurnCount: 41,
      }),
    );
    mount();
    expect(
      await screen.findByRole('link', {
        name: /^Tokens 5\.2k Last 14 days · From 41 of 52 turns$/,
      }),
    ).toBeTruthy();
  });

  test('a failed read is unavailable with a Retry, and the work figures stay', async () => {
    reads.usage.mockRejectedValue(new Error('busy'));
    mount({ running: [work('a', 'Running')] });
    expect(
      await screen.findByRole('link', { name: /^Tokens Unavailable/ }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Working 1 Now/ })).toBeTruthy();
    reads.usage.mockImplementation(async () => rollup(usageRows));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(
      await screen.findByRole('link', { name: /^Tokens 5\.2k/ }),
    ).toBeTruthy();
  });

  test('usage held over a failed refresh says how old it is', async () => {
    const { client } = mount();
    await screen.findByRole('link', { name: /^Tokens 5\.2k Last 14 days$/ });
    reads.usage.mockRejectedValue(new StationHttpError(503));
    await act(() => client.refetchQueries({ queryKey: ['usage'] }));
    expect(
      await screen.findByRole('link', {
        name: /^Tokens\s?, As of .+ 5\.2k Last 14 days$/,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', {
        name: /^Reported cost\s?, As of .+ \$4\.50 · €2\.00 Last 14 days · \$9\.25 est\.$/,
      }),
    ).toBeTruthy();
  });

  test('a card says what is wrong in the line of its period, with the way to fix it', async () => {
    const { client } = mount();
    await screen.findByRole('slider', { name: 'Tokens on a day' });
    const card = screen.getByRole('region', { name: 'Tokens by engine' });
    const heading = card.querySelector<HTMLElement>(
      '.home-dash__card-heading',
    )!;
    expect(heading.textContent).toContain('Last 14 days, by UTC day');
    const below = () => [...card.children].slice(1).map((n) => n.className);
    const before = below();
    reads.usage.mockRejectedValue(new StationHttpError(503));
    await act(() => client.refetchQueries({ queryKey: ['usage'] }));
    const notice = await within(heading).findByRole('status');
    expect(notice.textContent).toMatch(/^From /);
    expect(heading.textContent).not.toContain('by UTC day');
    // Nothing was added under the heading.
    expect(below()).toEqual(before);
    reads.usage.mockImplementation(async () => rollup(usageRows));
    fireEvent.click(within(notice).getByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(heading.textContent).toContain('Last 14 days, by UTC day'),
    );
  });

  test('usage this device may no longer read is taken away', async () => {
    const { client } = mount();
    await screen.findByRole('link', { name: /^Tokens 5\.2k/ });
    reads.usage.mockRejectedValue(new StationHttpError(403));
    await act(() => client.refetchQueries({ queryKey: ['usage'] }));
    expect(
      await screen.findByRole('link', { name: /^Tokens Unavailable/ }),
    ).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByText(/4\.50/)).toBeNull();
  });

  test('offline with nothing held says Offline, not loading', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    mount();
    expect(
      screen.getByRole('link', { name: /^Tokens Unavailable/ }),
    ).toBeTruthy();
    expect(screen.getAllByText('Offline')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    vi.restoreAllMocks();
  });

  test('Needs you counts the item in Continue, and leads to what is listed', async () => {
    const both = [work('a', 'Needs attention'), work('b', 'Needs attention')];
    mount({ needsYou: both }, { needsYou: [both[1]] });
    fireEvent.click(screen.getByRole('button', { name: /^Needs you 2 Now/ }));
    expect(document.activeElement?.textContent).toBe('Also needs you');
  });

  test('with its only item in Continue, Needs you leads there', () => {
    mount({ needsYou: [work('a', 'Needs attention')] }, {});
    fireEvent.click(screen.getByRole('button', { name: /^Needs you 1 Now/ }));
    expect(document.activeElement?.id).toBe('continue');
  });

  test('one Station is named once; paired ones are counted, and a missing one is said', () => {
    const { unmount } = mount();
    expect(
      screen.getByRole('heading', { name: 'At a glance on Anderson' }),
    ).toBeTruthy();
    unmount();
    reads.remote = { environments: [{}, {}] };
    mount(
      {},
      {},
      {
        remoteUnavailable: [{ environmentId: 'e', environmentName: 'Mini' }],
      },
    );
    expect(
      screen.getAllByText((_, node) =>
        /^Now on 3 Stations ·.1 Station missing$/.test(node?.textContent ?? ''),
      ),
    ).toHaveLength(2);
  });

  test('work held over a failed read says how old it is, not "now"', () => {
    mount(
      {},
      {},
      {
        workHeld: { since: Date.now() - 3_600_000, failed: true },
      },
    );
    expect(screen.getAllByText(/^As of /)).toHaveLength(2);
  });

  test('Tasks that could not be read say so, with a Retry', () => {
    reads.tasks = undefined;
    reads.tasksError = new Error('busy');
    mount();
    const card = within(
      screen.getByRole('region', { name: 'Open Tasks by Project' }),
    );
    expect(card.getByText("Couldn't load Tasks")).toBeTruthy();
    expect(card.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

describe('Home’s charts', () => {
  test('arrow keys move through the days, and a day without a record says so', async () => {
    mount();
    const plot = await screen.findByRole('slider', { name: 'Tokens on a day' });
    await screen.findByRole('list', { name: 'Engines' });
    expect(plot.getAttribute('aria-valuetext')).toMatch(
      /Dec 22: 4k tokens \(.*Claude Code 3k.*Codex 1k|Dec 22: 4k tokens \(.*Codex 1k.*Claude Code 3k/,
    );
    fireEvent.keyDown(plot, { key: 'Home' });
    expect(plot.getAttribute('aria-valuetext')).toBe(
      'Dec 9: no usage recorded',
    );
    expect(plot.getAttribute('aria-valuenow')).toBe('0');
  });

  test('every chart has a table, behind one switch', async () => {
    reads.tasks = [
      {
        id: 't',
        projectId: 'web',
        status: 'todo',
        createdAt: '',
        updatedAt: '',
      },
    ];
    reads.jobs = [
      {
        name: 'nightly',
        displayName: 'Nightly check',
        provider: 'built-in',
        recentOutcomes: { outcomes: ['worked', 'failed'], more: false },
      },
    ];
    mount({
      idle: [
        work('a', 'Ready'),
        { ...(work('b', 'Ready') as object), projectLabel: 'Api' } as never,
      ],
    });
    await screen.findByRole('link', { name: /Nightly check/ });
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show tables' }));
    const tokens = await screen.findByRole('table', {
      name: 'Tokens by engine',
    });
    expect(
      within(tokens).getByRole('row', { name: /Dec 22 4,000/ }),
    ).toBeTruthy();
    expect(within(tokens).getAllByText('No record')).toHaveLength(12);
    for (const name of [
      'Open Tasks by Project',
      'Automation runs',
      'Where the work has been',
    ])
      expect(screen.getByRole('table', { name })).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
  });

  test('the chart shows eight runs a row and its table all twelve', async () => {
    reads.jobs = [
      {
        name: 'nightly',
        provider: 'built-in',
        recentOutcomes: {
          outcomes: [...Array(4).fill('failed'), ...Array(8).fill('worked')],
          more: true,
        },
      },
    ];
    mount();
    expect(
      await screen.findByRole('link', {
        name: /^nightly Last 8 runs: 8 worked/,
      }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show tables' }));
    expect(screen.getByText('Last 12 runs: 8 worked, 4 failed')).toBeTruthy();
  });

  test('each Project and automation row opens its own page', async () => {
    reads.tasks = [
      {
        id: 't',
        projectId: 'web',
        status: 'todo',
        createdAt: '',
        updatedAt: '',
      },
    ];
    reads.jobs = [
      {
        name: 'nightly',
        provider: 'built-in',
        recentOutcomes: { outcomes: ['worked'], more: false },
      },
    ];
    mount();
    fireEvent.click(
      await screen.findByRole('link', { name: /^Web 1 open: 1 Backlog/ }),
    );
    expect(navigate).toHaveBeenLastCalledWith('/projects/web/layouts/tasks');
    fireEvent.click(await screen.findByRole('link', { name: /^nightly/ }));
    expect(navigate).toHaveBeenLastCalledWith('/automations/nightly');
  });

  test('a card with nothing in it says so in its place, and one Project is no comparison', async () => {
    mount({ idle: [work('a', 'Ready')] });
    expect(await screen.findByText('No automations yet')).toBeTruthy();
    expect(
      within(
        screen.getByRole('region', { name: 'Open Tasks by Project' }),
      ).getByText('No open Tasks'),
    ).toBeTruthy();
    expect(
      screen.queryByRole('region', { name: 'Where the work has been' }),
    ).toBeNull();
  });

  test('charts with figures grow together, the rest stay a row, and the device remembers', async () => {
    reads.tasks = undefined;
    const view = mount();
    const size = (name: string) =>
      screen.getByRole('region', { name }).hasAttribute('data-full');
    // The usage has answered, the Tasks have not: its total, in one row.
    expect(
      await screen.findByText('5.2k tokens in the last 14 days'),
    ).toBeTruthy();
    expect(size('Tokens by engine')).toBe(false);
    reads.tasks = [];
    fireEvent.click(screen.getByRole('button', { name: 'Show tables' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show charts' }));
    await waitFor(() => expect(size('Tokens by engine')).toBe(true));
    expect(size('Open Tasks by Project')).toBe(false);
    expect(size('Automation runs')).toBe(false);
    expect(readCardSizes('http://station.test')).toEqual({
      charts: ['tokens'],
      needs: 0,
    });
    view.unmount();
    // Next time it is full before anything has answered.
    reads.usage.mockReturnValue(new Promise(() => {}));
    mount({}, {}, {}, readCardSizes('http://station.test').charts);
    expect(size('Tokens by engine')).toBe(true);
  });

  test('a read that fails takes one row, and does not forget there were figures', async () => {
    writeCardSizes('http://station.test', { charts: ['tokens'], needs: 0 });
    reads.usage.mockRejectedValue(new Error('busy'));
    mount();
    const card = within(
      screen.getByRole('region', { name: 'Tokens by engine' }),
    );
    expect(await card.findByText("Couldn't load usage")).toBeTruthy();
    expect(card.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(
      screen
        .getByRole('region', { name: 'Tokens by engine' })
        .hasAttribute('data-full'),
    ).toBe(false);
  });

  test('an empty card starts the first Task or automation from where it is', async () => {
    const shape = vi.fn();
    const open = vi.spyOn(schedulerJobDialogStore, 'open');
    window.addEventListener(TASK_SHAPING_EVENT, shape);
    try {
      mount({ idle: [work('a', 'Ready')] });
      fireEvent.click(
        await screen.findByRole('button', { name: 'New automation' }),
      );
      expect(open).toHaveBeenCalledWith({ authority: scope });
      fireEvent.click(screen.getByRole('button', { name: 'New task' }));
      expect(shape).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener(TASK_SHAPING_EVENT, shape);
      open.mockRestore();
    }
  });
});
