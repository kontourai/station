/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render as renderPage,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { phoneObservation } from '../../../../../tests/helpers/waiting-device';
import { AuthorityPersistenceContext } from '../../../contexts/AuthorityPersistenceContext';
import type { HomeWorkItem } from '../home-view-model';

// #928: Home reveals Activity as a region surface rather than navigating to a
// route, and `useShowSurface` reads the region model through a provider this
// file does not mount. The double is what the assertions below read.
const showSurface = vi.hoisted(() => vi.fn());
const showSurfacePage = vi.hoisted(() => vi.fn());
vi.mock('../../../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurface,
  useShowSurfacePage: () => showSurfacePage,
}));
// What is under the message box loads after the first view. These tests read
// it, so they start once that view has passed.
vi.mock('../../../app-shell/AfterFirstView', () => ({
  AfterFirstView: ({ children }: { children: ReactNode }) => children,
}));
// The rows' git locations and project colours are read from the session
// and Project queries (the dock's own hooks), and this file mounts no query
// client. The cross-surface agreement is pinned in ActivityList.test and
// ChatInboxHoverCard.test, which feed those reads.
vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../contexts/ApiBaseContext')
  >()),
  useHostRequestAuthorityScope: () => null,
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('../../../hooks/useGitLocationByThreadId', () => ({
  useGitLocationByThreadId: () => new Map(),
}));
const accentProbe = vi.hoisted(() => ({
  accents: new Map<string, string>(),
}));
vi.mock('../../../hooks/useProjectAccents', () => ({
  useProjectAccents: () => accentProbe.accents,
}));

// The start composer owns its own tests (`HomeStartComposer.test.tsx`); here
// it is the one "Start work" form whose place and compactness Home decides.
vi.mock('../../../components/home/HomeStartComposer', () => ({
  HomeStartComposer: ({ compact }: { compact?: boolean }) => (
    <form aria-label="Start work" data-compact={String(Boolean(compact))} />
  ),
}));
// What Station found on first run has its own tests (`FoundEngines.test.tsx`);
// Home only decides where it stands, and reads nothing from the server here.
vi.mock('../../../components/home/FoundEngines', () => ({
  useFoundEngines: () => ({
    rows: [],
    hostName: 'this computer',
    loading: false,
    error: false,
    refetch: () => undefined,
    lede: undefined,
  }),
  FoundEngines: () => <section aria-label="What Station found" />,
}));
vi.mock('../../../hooks/useProjectNames', () => ({
  useProjectNames: () => new Map(),
}));
vi.mock('../../../hooks/useProjectIcons', () => ({
  useProjectIcons: () => new Map(),
}));
// The coordinator card owns its own tests (`Coordinator.test.tsx`); here it
// is the pinned entry whose place Home decides.
vi.mock('../../../components/home/HomeCoordinatorCard', () => ({
  HomeCoordinatorCard: () => <section aria-label="Coordinator pin" />,
}));

// What Station found owns its own tests (`FoundEngines.test.tsx`); it reads
// the engine connections and the system status, which this file does not
// mount. Here it is the block a first visit puts where the action cards go.
vi.mock('../../../components/home/FoundEngines', () => ({
  useFoundEngines: () => ({ lede: undefined }),
  FoundEngines: () => <section aria-label="What Station found" />,
}));
// The card slot owns its own tests (`HomeCardSlot.routes.test.tsx`); here it
// is the one card whose place under the composer Home decides.
vi.mock('../../../components/home/HomeCardSlot', () => ({
  HomeCardSlot: ({ fresh }: { fresh: boolean }) => (
    <section aria-label="Home card" data-fresh={String(fresh)} />
  ),
}));

// The board's own reads are `HomeBoard.test.tsx`'s; here they are empty, and
// the work is what Home hands down.
vi.mock('@kontourai/station-sdk/usage-rollup-query', async (original) => ({
  ...(await original<
    typeof import('@kontourai/station-sdk/usage-rollup-query')
  >()),
  useUsageRollupQuery: () => ({ fetchStatus: 'idle' }),
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useApiQuery: () => ({ fetchStatus: 'idle' }),
  useNotificationsQuery: () => ({ data: [] }),
  useSchedulerJobs: () => ({ data: [] }),
  useTasksQuery: () => ({ data: [] }),
  useOrchestrationSessionsQuery: () => ({ data: [] }),
  useConversationInventoryQuery: () => ({ data: [] }),
  useFeaturePreviewsQuery: () => ({ data: [] }),
  useSnoozeAttentionItemMutation: () => ({ mutate: vi.fn() }),
  useUnsnoozeAttentionItemMutation: () => ({ mutate: vi.fn() }),
  useSnoozeNotificationMutation: () => ({ mutate: vi.fn() }),
}));
const bell = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock('../../../hooks/useScopedAttention', () => ({
  useScopedAttention: () => ({ attention: bell, query: {} }),
}));
vi.mock('../../../contexts/NavigationContext', async (original) => ({
  ...(await original<typeof import('../../../contexts/NavigationContext')>()),
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));
vi.mock('../../../hooks/useActiveStationName', () => ({
  useActiveStationName: () => undefined,
}));
vi.mock('../../../components/InlineLink', () => ({
  InlineLink: ({ to, children }: { to: string; children: ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));

import { forgetOpener, peekOpener } from '../../../hooks/sectionFocusIntent';
import { OVERVIEW_PRODUCT_NAME } from '../../../lib/productNames';
import {
  dismissInboxItem,
  restoreInboxItems,
} from '../../../utils/inbox-dismissal-store';
import { HomeSurface } from '../HomeSurface';

const NOW = Date.now();
const min = (n: number) => NOW - n * 60_000;

function item(
  id: string,
  title: string,
  project: string,
  minutesAgo: number,
  lifecycleLabel: HomeWorkItem['lifecycleLabel'] = 'Completed',
  extra: Partial<HomeWorkItem> = {},
): HomeWorkItem {
  return {
    id,
    kind: 'orchestration',
    kindLabel: 'Session',
    title,
    projectLabel: project,
    agentLabel: 'Codex',
    modelLabel: 'gpt-5.4',
    updatedAt: min(minutesAgo),
    lifecycleLabel,
    ...extra,
  } as HomeWorkItem;
}

function model(overrides: Record<string, unknown> = {}) {
  return {
    projects: [{ id: 'p1', slug: 'station', name: 'Station' }],
    agents: [{ slug: 'codex-agent', name: 'Codex' }],
    defaultSelection: {
      agent: { slug: 'codex-agent', name: 'Codex' },
      effectiveModel: { label: 'gpt-5.4' },
    },
    workItems: [] as HomeWorkItem[],
    workLoading: false,
    workDegraded: false,
    workError: false,
    retryWork: vi.fn(),
    remoteUnavailable: [],
    remoteAuthenticationRequired: [],
    apiBase: 'http://station.test',
    startReady: true,
    startIdentity: 'Codex · gpt-5.4',
    primaryWorkItem: undefined,
    continueWork: vi.fn(),
    ...overrides,
    // Cast through `unknown` to the real prop type rather than `any`: the
    // double is deliberately partial, but naming the target keeps a field
    // rename visible here instead of silently absorbed.
  } as unknown as Parameters<typeof HomeSurface>[0]['model'];
}

async function settleBoard() {
  await vi.dynamicImportSettled();
  await waitFor(() => expect(document.querySelector('.home-frame')).toBeNull());
}

/** With a query client, whose record a snooze refreshes. */
function render(page: ReactElement) {
  const client = new QueryClient();
  return renderPage(page, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

async function renderHome(
  overrides: Record<string, unknown> = {},
  onNavigate = vi.fn(),
) {
  const m = model(overrides);
  render(<HomeSurface model={m} onNavigate={onNavigate} />);
  await settleBoard();
  return { model: m, onNavigate };
}

test('Home refreshes from the page top and leaves nested scrolling to the list', async () => {
  const run = vi.fn();
  const work = item('a', 'Review current work', 'Station', 2, 'Running');
  const { container } = render(
    <HomeSurface
      model={model({
        workItems: [work],
        refreshWork: { run, phase: 'idle', recovering: false },
      })}
      onNavigate={vi.fn()}
    />,
  );
  await settleBoard();
  container.style.overflowY = 'auto';
  Object.defineProperty(container, 'scrollHeight', { value: 1000 });
  const [row] = screen.getAllByText(work.title);
  const list = row.closest('ul')!;
  const pull = (target: Element) => {
    const point = { identifier: 1, clientX: 10, clientY: 0 };
    const end = { ...point, clientY: 100 };
    fireEvent.touchStart(target, { touches: [point] });
    const unclaimed = fireEvent.touchMove(target, { touches: [end] });
    fireEvent.touchEnd(target, { touches: [], changedTouches: [end] });
    return unclaimed;
  };

  container.scrollTop = 100;
  expect(pull(row)).toBe(true);
  container.scrollTop = 0;
  list.style.overflowY = 'auto';
  Object.defineProperty(list, 'scrollHeight', { value: 200 });
  expect(pull(row)).toBe(true);
  expect(run).not.toHaveBeenCalled();

  list.style.overflowY = 'visible';
  expect(pull(row)).toBe(false);
  expect(run).toHaveBeenCalledTimes(1);
  expect(pull(screen.getByRole('form', { name: 'Start work' }))).toBe(false);
  expect(run).toHaveBeenCalledTimes(2);
});

describe('HomeSurface composition', () => {
  beforeEach(() => {
    localStorage.clear();
    bell.items = [];
    showSurface.mockClear();
    showSurfacePage.mockClear();
  });

  test('an empty Station keeps its accessible page heading', async () => {
    await renderHome({ workItems: [] });
    expect(
      screen.getByRole('heading', { level: 1, name: OVERVIEW_PRODUCT_NAME }),
    ).toBeTruthy();
    expect(screen.getByText('Nothing needs you')).toBeTruthy();
    expect(screen.getByText('None of your chats is running')).toBeTruthy();
  });

  test('the message box, what needs you, what runs, what finished, the Projects, then the last days', async () => {
    bell.items = [
      {
        id: 'needs_input:a',
        kind: 'needs_input',
        title: 'Pick a region',
        sessionId: 'a',
        source: { threadId: 'a' },
        updatedAt: new Date().toISOString(),
      },
    ];
    await renderHome({
      workItems: [
        item('a', 'Pick a region', 'Station', 3, 'Needs attention'),
        item('b', 'Trim the bundle', 'Station', 4, 'Running'),
        item('c', 'Write the guide', 'Station', 5, 'Ready', { unread: true }),
      ],
    });
    const skip = screen.getByRole('link', { name: 'Skip to what needs you' });
    const needs = screen.getByRole('heading', { name: 'Needs you 1' });
    expect(skip.getAttribute('href')).toBe(`#${needs.id}`);
    const order = [
      screen.getByRole('form', { name: 'Start work' }),
      needs,
      screen.getByRole('heading', { name: 'Working now 1' }),
      screen.getByRole('heading', { name: 'Finished 1' }),
      screen.getByRole('heading', { name: 'Your projects' }),
      screen.getByRole('heading', { name: 'The last 14 days' }),
      screen.getByRole('region', { name: 'Home card' }),
      screen.getByRole('region', { name: 'Coordinator pin' }),
    ];
    for (const [index, part] of order.slice(1).entries())
      expect(
        order[index].compareDocumentPosition(part) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    // Each thing once, and the newest also where to pick up.
    for (const [title, times] of [
      ['Pick a region', 2],
      ['Trim the bundle', 1],
      ['Write the guide', 1],
    ] as const)
      expect(screen.getAllByText(title)).toHaveLength(times);
  });

  // #3312: a section and the form inside it were both named "Start work",
  // two landmarks with one name. The form is the one.
  test.each([[[]], [[item('a', 'Some work', 'Station', 3, 'Running')]]])(
    'Home has one "Start work" landmark, the form (work: %#)',
    async (workItems) => {
      await renderHome({ workItems });
      expect(screen.getAllByRole('form', { name: 'Start work' })).toHaveLength(
        1,
      );
      expect(screen.queryAllByRole('region', { name: 'Start work' })).toEqual(
        [],
      );
    },
  );

  test('the start composer is compact on established Home even without recent work', async () => {
    await renderHome({ firstSession: false, workItems: [] });
    expect(
      screen.getByRole('form', { name: 'Start work' }).dataset.compact,
    ).toBe('true');
  });

  test('the first-run welcome keeps the roomy start composer', async () => {
    await renderHome({ firstSession: true, projects: [], workItems: [] });
    expect(
      screen.getByRole('form', { name: 'Start work' }).dataset.compact,
    ).toBe('false');
  });

  test('keeps the welcome once it opens while a first-run engine becomes ready', () => {
    const home = (firstSession: boolean, available: boolean) => (
      <HomeSurface
        model={model({
          firstSession,
          projects: [],
          agents: [{ slug: 'codex-agent', name: 'Codex', available }],
        })}
        onNavigate={vi.fn()}
      />
    );
    const welcome = () =>
      screen.queryByRole('region', { name: 'What Station found' });
    const view = render(home(false, false));
    expect(welcome()).toBeNull();
    fireEvent.focus(screen.getByRole('form', { name: 'Start work' }));
    view.rerender(home(true, false));
    expect(welcome()).not.toBeNull();
    view.rerender(home(true, true));
    expect(welcome()).not.toBeNull();
  });

  test('a finished chat marked done is not listed as Finished', async () => {
    const done = item('a', 'Tidy the notes', 'Station', 2, 'Ready', {
      unread: true,
    });
    const next = item('b', 'Write the guide', 'Station', 3, 'Ready', {
      unread: true,
    });
    dismissInboxItem(done);
    try {
      await renderHome({ workItems: [done, next] });
      const finished = within(
        screen.getByRole('region', { name: 'Finished 1' }),
      );
      expect(finished.getByText('Write the guide')).toBeTruthy();
    } finally {
      restoreInboxItems([done]);
    }
  });

  test('New project names itself, so closing the route can return focus to it', async () => {
    const { onNavigate } = await renderHome({
      workItems: [item('a', 'Some work', 'Station', 3, 'Running')],
    });
    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    expect(onNavigate).toHaveBeenCalledWith({ type: 'project-new' });
    expect(peekOpener()).toBe('home-new-project');
    forgetOpener();
  });
});

describe('work that could not be read', () => {
  beforeEach(() => localStorage.clear());

  test.each([
    [{ workError: true }, "Couldn't load your work · Trying again"],
    [
      { workDegraded: true },
      'Your work is taking longer than expected · Trying again',
    ],
  ])(
    'is said once and asks nothing of the person: %j',
    async (state, words) => {
      await renderHome(state);
      expect(
        screen
          .getAllByRole('status')
          .map((note) => note.textContent)
          .filter(Boolean),
      ).toEqual([words]);
      expect(screen.queryByText('Nothing needs you')).toBeNull();
      expect(
        screen.queryByRole('button', { name: /Retry|Refresh/ }),
      ).toBeNull();
    },
  );

  test('rows held over a failed refresh stay, with their age', async () => {
    await renderHome({
      workItems: [item('a', 'Held work', 'Station', 3, 'Running')],
      workHeld: { since: min(5), failed: true },
    });
    expect(screen.getAllByText('Held work')).not.toHaveLength(0);
    expect(screen.getAllByText(/^From /)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Retry|Refresh/ })).toBeNull();
  });

  test('offline, held rows read Offline · from {time}', async () => {
    const { onlineManager } = await import('@tanstack/react-query');
    onlineManager.setOnline(false);
    try {
      await renderHome({
        workItems: [item('a', 'Held work', 'Station', 3, 'Running')],
        workHeld: { since: min(5), failed: false },
      });
      expect(screen.getAllByText(/^Offline · from /)).toHaveLength(1);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  test.each([
    [
      { remoteUnavailable: [{ environmentId: 'e', environmentName: 'Mini' }] },
      'Mini can’t be reached',
    ],
    [
      {
        remoteAuthenticationRequired: [
          { environmentId: 'e', environmentName: 'Mini' },
        ],
      },
      'Mini must be paired again',
    ],
  ])('another Station left out is named: %j', async (state, words) => {
    await renderHome({
      workItems: [item('a', 'Some work', 'Station', 3, 'Running')],
      ...state,
    });
    expect(
      screen
        .getAllByRole('status')
        .map((note) => note.textContent)
        .filter(Boolean),
    ).toEqual([words]);
  });

  test.each([false, true])(
    'a member sees their work without owner setup or creation controls (shared Project: %s)',
    async (shared) => {
      const work = item('mine', 'My unfinished chat', 'Station', 2, 'Running');
      render(
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'ben',
            observation: phoneObservation(
              'human:tailscale-serve:ben@example.test',
            ),
          }}
        >
          <HomeSurface
            model={model(
              shared
                ? { workItems: [work], primaryWorkItem: work }
                : {
                    firstSession: true,
                    workItems: [],
                    projects: [],
                    agents: [],
                  },
            )}
            continuation={null}
            onNavigate={vi.fn()}
          />
        </AuthorityPersistenceContext.Provider>,
      );
      await settleRecentWork();
      if (shared)
        expect(screen.getAllByText(work.title).length).toBeGreaterThan(0);
      expect(screen.queryByText('New Project')).toBeNull();
      expect(
        screen.getByText(
          shared
            ? 'You can use the Projects you’ve been added to.'
            : 'You haven’t been added to a Project yet. Ask the Station’s owner to add you.',
        ),
      ).toBeTruthy();
      expect(screen.queryByRole('form', { name: 'Start work' })).toBeNull();
    },
  );
});

describe('HomeSurface card slot', () => {
  beforeEach(() => localStorage.clear());

  test('a first visit puts the one card after what Station found', async () => {
    await renderHome({ firstSession: true, projects: [], workItems: [] });
    const found = screen.getByRole('region', { name: 'What Station found' });
    const card = screen.getByRole('region', { name: 'Home card' });
    expect(card.getAttribute('data-fresh')).toBe('true');
    expect(
      found.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getAllByRole('region', { name: 'Home card' })).toHaveLength(
      1,
    );
  });

  test('a page with work puts the one card after the board, not as a first visit', async () => {
    await renderHome({
      firstSession: false,
      workItems: [item('a', 'Wire the verbs', 'Station', 2)],
    });
    const composer = screen.getByRole('form', { name: 'Start work' });
    const card = screen.getByRole('region', { name: 'Home card' });
    const recent = screen.getByText('Wire the verbs');
    expect(card.getAttribute('data-fresh')).toBe('false');
    expect(
      composer.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      recent.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getAllByRole('region', { name: 'Home card' })).toHaveLength(
      1,
    );
  });
});
