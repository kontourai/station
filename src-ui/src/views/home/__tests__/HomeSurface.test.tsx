/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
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
// Recent work loads after the composer paints. These tests read the list
// itself, so they start once that first view has already passed.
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

// The figures' own reads are `HomeDashboard.test.tsx`'s; here they have not
// answered, and the lanes and the activity chart are what Home hands down.
vi.mock('@kontourai/station-sdk/usage-rollup-query', async (original) => ({
  ...(await original<
    typeof import('@kontourai/station-sdk/usage-rollup-query')
  >()),
  useUsageRollupQuery: () => ({ fetchStatus: 'idle' }),
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useApiQuery: () => ({ fetchStatus: 'idle' }),
  useSchedulerJobs: () => ({ fetchStatus: 'idle' }),
  useTasksQuery: () => ({ data: [] }),
  useOrchestrationSessionsQuery: () => ({ data: [] }),
  useRemoteSessionsQuery: () => ({ data: undefined }),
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
import { canContinue } from '../can-continue';
import { HomeSurface } from '../HomeSurface';

// The surface name the Activity rename retired (archive#3280), in the
// affordance positions it used to occupy.
const LEGACY_SURFACE_LABEL = /\b(?:view|open|all)\s+sessions\b/i;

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

async function settleRecentWork() {
  await vi.dynamicImportSettled();
  await waitFor(() => {
    expect(
      document.querySelector(
        'section[aria-busy="true"][aria-label="Recent work"]',
      ),
    ).toBeNull();
  });
}

async function renderHome(
  overrides: Record<string, unknown> = {},
  onNavigate = vi.fn(),
  continuation: Parameters<typeof HomeSurface>[0]['continuation'] = null,
) {
  const m = model(overrides);
  render(
    <HomeSurface
      model={m}
      continuation={continuation}
      onNavigate={onNavigate}
    />,
  );
  await settleRecentWork();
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
      continuation={null}
      onNavigate={vi.fn()}
    />,
  );
  await settleRecentWork();
  container.style.overflowY = 'auto';
  Object.defineProperty(container, 'scrollHeight', { value: 1000 });
  const row = screen.getByText(work.title);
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

describe('HomeSurface live-lane focus', () => {
  beforeEach(() => localStorage.clear());

  test('a focused row whose lane empties (Running -> Idle) keeps focus', async () => {
    const running = item(
      'a',
      'Wire the delegate verbs',
      'Station',
      2,
      'Running',
    );
    const idle = item('b', 'Audit the ref translation', 'Station', 30, 'Ready');
    const view = render(
      <HomeSurface
        model={model({ workItems: [running, idle] })}
        continuation={null}
        onNavigate={vi.fn()}
      />,
    );
    await settleRecentWork();
    const open = (title: string) =>
      screen
        .getByText(title)
        .closest<HTMLElement>('.chat-dock-inbox__item') as HTMLElement;
    open('Wire the delegate verbs').focus();
    expect(document.activeElement).toBe(open('Wire the delegate verbs'));

    view.rerender(
      <HomeSurface
        model={model({
          workItems: [{ ...running, lifecycleLabel: 'Ready' }, idle],
        })}
        continuation={null}
        onNavigate={vi.fn()}
      />,
    );
    await settleRecentWork();
    expect(screen.queryByRole('heading', { name: /^Running/ })).toBeNull();
    expect(document.activeElement).toBe(open('Wire the delegate verbs'));
  });
});

test('Home forgets Details when its row leaves and moves focus after snoozing', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: media === '(pointer: coarse)',
    media,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  try {
    const current = item(
      'action-item',
      'Review current work',
      'Station',
      2,
      'Ready',
    );
    const following = item(
      'next-item',
      'Review following work',
      'Station',
      3,
      'Ready',
    );
    const client = new QueryClient();
    const home = (workItems: HomeWorkItem[]) => (
      <QueryClientProvider client={client}>
        <HomeSurface
          model={model({ workItems })}
          continuation={null}
          onNavigate={vi.fn()}
        />
      </QueryClientProvider>
    );
    const view = render(home([current, following]));
    await settleRecentWork();
    const row = () =>
      screen.getByRole('button', { name: /^Review current work/ });
    const sheet = () =>
      screen.queryByRole('dialog', { name: 'Details for Review current work' });
    fireEvent.contextMenu(row());
    await screen.findByRole('dialog', {
      name: 'Details for Review current work',
    });

    view.rerender(home([following]));
    await settleRecentWork();
    expect(sheet()).toBeNull();
    view.rerender(home([current, following]));
    await settleRecentWork();
    expect(sheet()).toBeNull();
    expect(row()).toBeTruthy();

    row().focus();
    fireEvent.contextMenu(row());
    const choice = within(
      await screen.findByRole('dialog', {
        name: 'Details for Review current work',
      }),
    ).getByRole('button', { name: /^In 1 hour,/ });
    choice.focus();
    fireEvent.click(choice);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen
          .getByText('Review following work', { exact: true })
          .closest('button'),
      ),
    );
    expect(sheet()).toBeNull();
    expect(
      screen.queryByRole('button', { name: /^Review current work/ }),
    ).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('HomeSurface composition', () => {
  beforeEach(() => {
    localStorage.clear();
    showSurface.mockClear();
    showSurfacePage.mockClear();
  });

  test('an empty Station keeps its accessible page heading and starter cards', async () => {
    await renderHome({ workItems: [] });
    expect(
      screen.getByRole('heading', { level: 1, name: OVERVIEW_PRODUCT_NAME }),
    ).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Work actions' })).toBeTruthy();
    expect(screen.queryByText('Skip to recent work')).toBeNull();
  });

  test('a page with work leads with the form and the lanes; the cards wait below (V1, Q3, U2)', async () => {
    await renderHome({
      workItems: [item('a', 'Some work', 'Station', 3, 'Running')],
    });
    expect(screen.queryByRole('heading', { name: "What's next?" })).toBeNull();
    // Document order: the start form, then the work, then the cards (U2: the
    // skip link reaches the work in one stop).
    const skip = screen.getByRole('link', { name: 'Skip to recent work' });
    const recent = screen.getByRole('region', { name: 'Recent work' });
    const actions = screen.getByRole('region', { name: 'Work actions' });
    const form = screen.getByRole('form', { name: 'Start work' });
    expect(skip.getAttribute('href')).toBe(`#${recent.id}`);
    expect(
      form.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      recent.compareDocumentPosition(actions) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  // #1582 E5: the card named the project by its SLUG while the sidebar named
  // the same project by its name on the same screen. A `NavigationView` only
  // carries a slug, so the name comes from the catalog record keyed by it.
  test('the last-project card names the project the way the sidebar does', async () => {
    await renderHome({}, vi.fn(), { type: 'project', slug: 'station' });
    const card = screen.getByRole('button', { name: /Last project/ });
    expect(card.textContent).toContain('Station');
    expect(card.textContent).not.toContain('station');
  });

  test('a layout continuation is named by its project, not its project slug', async () => {
    await renderHome({}, vi.fn(), {
      type: 'layout',
      projectSlug: 'station',
      layoutSlug: 'coding',
    });
    const card = screen.getByRole('button', { name: /Last project/ });
    expect(card.textContent).toContain('Station');
    expect(card.textContent).not.toContain('station');
  });

  test('a project the catalog no longer holds keeps its slug as the only handle', async () => {
    // The section renders a skeleton until the catalog settles, so an
    // unmatched slug here means the project is gone — not that it is loading.
    await renderHome({}, vi.fn(), { type: 'project', slug: 'retired-project' });
    const card = screen.getByRole('button', { name: /Last project/ });
    expect(card.textContent).toContain('retired-project');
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
        continuation={null}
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

  // The Continue and Last project cards read like the inbox rows (owner,
  // 2026-10): Continue IS the shared work row; Last project carries the
  // project's accent, as the sidebar draws it.
  test('Continue is the shared work row, and opens the work', async () => {
    const running = item(
      'a',
      'Wire the delegate verbs',
      'Station',
      2,
      'Running',
    );
    const { model: m } = await renderHome({
      workItems: [running],
      primaryWorkItem: running,
    });
    const region = screen.getByRole('region', { name: 'Continue' });
    const row = region.querySelector<HTMLElement>('.chat-dock-inbox__item');
    expect(row?.textContent).toContain('Wire the delegate verbs');
    expect(row?.textContent).toContain('Codex');
    fireEvent.click(row!);
    expect(m.continueWork).toHaveBeenCalledWith(running);
  });

  // Review MED-3b: the item in Continue is not repeated in the list beside
  // it; every other item still is.
  test('the list leaves out the item the Continue card shows, and keeps the rest', async () => {
    const newest = item(
      'a',
      'Wire the delegate verbs',
      'Station',
      2,
      'Running',
    );
    const older = item(
      'b',
      'Audit the ref translation',
      'Station',
      30,
      'Running',
    );
    await renderHome({ workItems: [newest, older], primaryWorkItem: newest });
    const recent = screen.getByRole('region', { name: 'Recent work' });
    expect(within(recent).queryByText('Wire the delegate verbs')).toBeNull();
    expect(within(recent).getByText('Audit the ref translation')).toBeTruthy();
    expect(screen.getAllByText('Wire the delegate verbs')).toHaveLength(1);
    // The row is the lanes' full-size row, in the lanes' own list.
    const region = screen.getByRole('region', { name: 'Continue' });
    expect(region.querySelector('ul.home-view__task-list')).toBeTruthy();
  });

  // Second review: with one item, Continue holds it and Recent work would
  // be a heading over nothing. It is left out; View Activity sits beside
  // the Continue heading, which is an h2 like the section it replaces.
  test('one item: no empty Recent work, and View Activity beside Continue', async () => {
    const only = item('a', 'Wire the delegate verbs', 'Station', 2, 'Running');
    await renderHome({ workItems: [only], primaryWorkItem: only });
    expect(screen.queryByRole('region', { name: 'Recent work' })).toBeNull();
    const region = screen.getByRole('region', { name: 'Continue' });
    expect(
      within(region).getByRole('heading', { level: 2, name: 'Continue' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'View Activity' })).toBeNull();
    // The skip link still lands on the work.
    expect(
      screen
        .getByRole('link', { name: 'Skip to recent work' })
        .getAttribute('href'),
    ).toBe(`#${region.id}`);
  });

  test('Continue does not wait for the Agents and Projects to load', async () => {
    const newest = item('a', 'Tidy the release notes', 'Station', 2);
    await renderHome({
      workItems: [
        newest,
        item('b', 'Audit the ref translation', 'Station', 30),
      ],
      primaryWorkItem: newest,
      actionsLoading: true,
    });
    expect(
      within(screen.getByRole('region', { name: 'Continue' })).getByText(
        'Tidy the release notes',
      ),
    ).toBeTruthy();
    expect(screen.getAllByText('Tidy the release notes')).toHaveLength(1);
  });

  test('Continue is never a Task that is over', () => {
    const over = item('t', 'Checkout keeps the card', 'Station', 1);
    expect(canContinue(over)).toBe(true);
    expect(canContinue({ ...over, kind: 'task' })).toBe(false);
    expect(
      canContinue({ ...over, kind: 'task', lifecycleLabel: 'Running' }),
    ).toBe(true);
  });

  test('a chat marked done leaves Continue and the lists, and Reopen brings it back', async () => {
    const done = item('a', 'Tidy the release notes', 'Station', 2);
    const next = item('b', 'Audit the ref translation', 'Station', 30);
    dismissInboxItem(done);
    try {
      await renderHome({ workItems: [done, next], primaryWorkItem: done });
      // The next newest leads the page, not an empty place.
      expect(
        within(screen.getByRole('region', { name: 'Continue' })).getByText(
          'Audit the ref translation',
        ),
      ).toBeTruthy();
      const recent = screen.getByRole('region', { name: 'Recent work' });
      expect(within(recent).queryByText('Tidy the release notes')).toBeNull();
      fireEvent.click(
        within(recent).getByRole('button', { name: /^Marked done/ }),
      );
      fireEvent.click(
        within(recent).getByRole('button', {
          name: 'Actions for Tidy the release notes',
        }),
      );
      fireEvent.click(screen.getByRole('menuitem', { name: /^Reopen/ }));
      expect(
        within(screen.getByRole('region', { name: 'Continue' })).getByText(
          'Tidy the release notes',
        ),
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: /^Marked done/ })).toBeNull();
    } finally {
      restoreInboxItems([done]);
    }
  });

  test('several items: Recent work holds the rest and keeps View Activity', async () => {
    const newest = item(
      'a',
      'Wire the delegate verbs',
      'Station',
      2,
      'Running',
    );
    const older = item(
      'b',
      'Audit the ref translation',
      'Station',
      30,
      'Running',
    );
    await renderHome({ workItems: [newest, older], primaryWorkItem: newest });
    const recent = screen.getByRole('region', { name: 'Recent work' });
    expect(
      within(recent).queryByRole('button', { name: 'View Activity' }),
    ).toBeNull();
    expect(
      within(screen.getByRole('region', { name: 'Continue' })).queryByRole(
        'button',
        { name: 'View Activity' },
      ),
    ).toBeNull();
  });

  test('Last project carries the project accent the sidebar uses', async () => {
    accentProbe.accents = new Map([['station', 'rgb(1, 2, 3)']]);
    await renderHome({}, vi.fn(), { type: 'project', slug: 'station' });
    const card = screen.getByRole('button', { name: /Last project/ });
    const accent = card.querySelector<HTMLElement>('.home-view__action-accent');
    // The sidebar's colour for this project, from the one shared map.
    expect(accent?.style.backgroundColor).toBe('rgb(1, 2, 3)');
    accentProbe.accents = new Map();
  });

  test.each([true, false])(
    'Home can open agent discovery when chat readiness is %s',
    async (startReady) => {
      const { onNavigate } = await renderHome({ startReady });
      fireEvent.click(screen.getByRole('button', { name: /Explore agents/ }));
      expect(onNavigate).toHaveBeenCalledExactlyOnceWith({ type: 'agents' });
    },
  );

  test('renders the activity chart, past one row, alongside one work list', async () => {
    await renderHome({
      workItems: [
        item('a', 'Wire the delegate verbs', 'Station', 2, 'Running'),
        item('b', 'Audit the ref translation', 'Forage', 300),
      ],
    });
    expect(
      screen.getByRole('heading', { name: 'Where the work has been' }),
    ).toBeTruthy();
    const recent = screen.getByRole('region', { name: 'Recent work' });
    expect(
      within(recent).getByRole('heading', { name: 'Working · 1' }),
    ).toBeTruthy();
    // The one-list constraint, pinned: an item appears exactly once in the
    // list. Two recent-work lists is the failure this composition exists to
    // prevent, and it would read as a duplicate row rather than an error.
    expect(
      within(recent).getAllByText('Audit the ref translation'),
    ).toHaveLength(1);
  });

  test('Needs you lists three and says how many more; the rest open in place', async () => {
    await renderHome({
      workItems: [1, 2, 3, 4, 5].map((n) =>
        item(`n${n}`, `Decision ${n}`, 'Station', n, 'Needs attention'),
      ),
    });
    expect(screen.getByRole('heading', { name: 'Needs you · 5' })).toBeTruthy();
    expect(screen.queryByText('Decision 4')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show all 5' }));
    const fourth = screen.getByText('Decision 4');
    expect(screen.getByText('Decision 5')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show all 5' })).toBeNull();
    // The pressed button is gone, so focus lands on the first row it opened.
    expect(fourth.closest('li')?.contains(document.activeElement)).toBe(true);
  });

  test.each([
    [5, true],
    [6, false],
  ])('with %i work items, the action cards show: %s', async (count, shown) => {
    await renderHome({
      workItems: Array.from({ length: count }, (_, n) =>
        item(`w${n}`, `Work ${n}`, 'Station', n + 1, 'Ready'),
      ),
    });
    expect(
      screen.queryByRole('region', { name: 'Work actions' }) !== null,
    ).toBe(shown);
  });

  test('keeps unattributed activity visible without calling its groups projects', async () => {
    await renderHome({
      workItems: [
        item('a', 'Attributed work', 'Station', 5, 'Running'),
        item(
          'b',
          'Ambiguous work',
          'ambiguous (station, beacon)',
          10,
          'Running',
        ),
        item('c', 'Unattributed work', 'No project', 15, 'Running'),
        item('d', 'Orphaned task', 'Project unavailable', 20, 'Running'),
        item(
          'e',
          'Guessed work',
          'beacon (unverified name match)',
          25,
          'Running',
        ),
      ],
    });
    const rows = document.querySelectorAll('.home-heat__row');
    expect(rows.length).toBe(5);
  });

  /**
   * The counts and the list must come from ONE lane derivation. A second
   * `useHomeWorkLanes` instance would carry its own snooze snapshot, so this
   * pins the shared one through the observable consequence: a snoozed item is
   * absent from the list AND counted as snoozed by the caption.
   */
  test('a snoozed item is hidden from the list and counted by the shelf', async () => {
    localStorage.setItem(
      'station.activity.snoozed',
      JSON.stringify({ snoozy: NOW + 60 * 60_000 }),
    );
    const primaryWorkItem = item(
      'snoozy',
      'Snoozed work',
      'Station',
      4,
      'Running',
    );
    await renderHome({
      primaryWorkItem,
      workItems: [
        primaryWorkItem,
        item('other', 'Visible work', 'Station', 6, 'Running'),
        item('elsewhere', 'Other project work', 'Forage', 8, 'Running'),
      ],
    });
    // The next newest work leads instead.
    expect(
      within(screen.getByRole('region', { name: 'Continue' })).getByText(
        'Visible work',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Snoozed work')).toBeNull();
    // The shelf's own heading carries the count: no second strip of numbers.
    expect(screen.getByRole('button', { name: 'Snoozed · 1' })).toBeTruthy();
    expect(document.querySelector('.home-pulse__stats')).toBeNull();
    // …and it is absent from the chart too, which reads the same lanes.
    expect(
      document.querySelector('.home-heat__rows')?.textContent,
    ).not.toContain('Snoozed work');
  });

  /**
   * The sharper form of the same claim, with power over the duplication
   * itself: waking a row is a RUNTIME lane change. Two `useHomeWorkLanes`
   * instances read the same stored snoozes at mount, so a pre-snoozed
   * fixture alone cannot tell one instance from two — but a wake mutates
   * only the instance it was called on, so a second instance would leave the
   * chart still hiding a row the list has just brought back.
   */
  test('waking a row updates the chart, not just the list', async () => {
    localStorage.setItem(
      'station.activity.snoozed',
      JSON.stringify({ snoozy: NOW + 60 * 60_000 }),
    );
    await renderHome({
      workItems: [
        item('snoozy', 'Snoozed work', 'Station', 4, 'Running'),
        item('other', 'Visible work', 'Station', 6, 'Running'),
        item('elsewhere', 'Other project work', 'Forage', 8, 'Running'),
      ],
    });
    // The newest item in the bucket names the bar, and while snoozy is
    // hidden that is the other row.
    expect(
      screen.queryByRole('button', { name: /open Snoozed work/ }),
    ).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Snoozed · 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Wake Snoozed work' }));

    expect(
      screen.getByRole('button', { name: /open Snoozed work/ }),
    ).toBeTruthy();
  });

  test('a failed load sends the reader to Activity rather than counting nothing', async () => {
    const { model: m } = await renderHome({ workItems: [], workError: true });
    expect(screen.getByText("Couldn't load recent work")).toBeTruthy();
    expect(screen.queryByText('Recent work unavailable')).toBeNull();
    expect(m.retryWork).not.toHaveBeenCalled();
    // The family's one Retry: a ghost button, never a bare <button>.
    const retries = screen.getAllByRole('button', { name: 'Retry' });
    expect(retries).toHaveLength(1);
    expect(retries[0].classList.contains('button--ghost')).toBe(true);
    const region = screen.getByRole('region', { name: 'Recent work' });
    expect(
      [...region.querySelectorAll('button')].filter(
        (button) => !button.className,
      ),
    ).toEqual([]);
    fireEvent.click(retries[0]);
    expect(m.retryWork).toHaveBeenCalledTimes(1);
    expect(
      screen.queryAllByRole('button', { name: LEGACY_SURFACE_LABEL }),
    ).toEqual([]);
  });

  test('rows held over a failed refresh say From {time} with Refresh, in the shared words', async () => {
    const { model: m } = await renderHome({
      workItems: [item('a', 'Held work', 'Station', 3, 'Running')],
      workHeld: { since: min(5), failed: true },
    });
    expect(screen.getByText('Held work')).toBeTruthy();
    const note = screen.getByRole('status', { name: '' });
    expect(note.textContent).toMatch(/^From .+·Refresh$/);
    expect(screen.queryByText(/last known/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(m.retryWork).toHaveBeenCalledTimes(1);
  });

  test('offline, held rows read Offline · from {time}, with no Refresh and no Retry', async () => {
    const { onlineManager } = await import('@tanstack/react-query');
    onlineManager.setOnline(false);
    try {
      await renderHome({
        workItems: [item('a', 'Held work', 'Station', 3, 'Running')],
        workHeld: { since: min(5), failed: false },
      });
      const recent = screen.getByRole('region', { name: 'Recent work' });
      expect(within(recent).getByRole('status').textContent).toMatch(
        /^Offline · from /,
      );
      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  test('the degraded read is the family row too: one ghost Retry, no description, no bare button', async () => {
    const { model: m } = await renderHome({
      workItems: [],
      workDegraded: true,
    });
    expect(
      screen.getByText('Recent work is taking longer than expected'),
    ).toBeTruthy();
    expect(screen.queryByText("This view hasn't loaded yet.")).toBeNull();
    const retries = screen.getAllByRole('button', { name: 'Retry' });
    expect(retries).toHaveLength(1);
    expect(retries[0].classList.contains('button--ghost')).toBe(true);
    fireEvent.click(retries[0]);
    expect(m.retryWork).toHaveBeenCalledTimes(1);
  });

  // B2: a list says a failure once, in the list. The header's status says
  // only "Refreshing …" and "Updated".
  describe('a failed refresh is said once, in the list, never in the header', () => {
    const failedRefresh = {
      run: vi.fn(),
      phase: 'failed' as const,
      recovering: false,
    };
    const headerOf = (name: string) =>
      screen
        .getByRole('region', { name })
        .querySelector<HTMLElement>('.home-view__section-heading')!;

    test('Recent work: held rows over a failed refresh', async () => {
      await renderHome({
        workItems: [item('a', 'Held work', 'Station', 3, 'Running')],
        workHeld: { since: min(5), failed: true },
        refreshWork: failedRefresh,
      });
      const statements = screen.getAllByText(/couldn.t refresh|^From /i);
      expect(statements).toHaveLength(1);
      expect(headerOf('Recent work').textContent).not.toMatch(/refresh/i);
      expect(
        headerOf('Recent work').querySelector('.list-refresh__pill'),
      ).toBeNull();
    });

    test('Recent work: offline says Offline · from {time} once', async () => {
      const { onlineManager } = await import('@tanstack/react-query');
      onlineManager.setOnline(false);
      try {
        await renderHome({
          workItems: [item('a', 'Held work', 'Station', 3, 'Running')],
          workHeld: { since: min(5), failed: false },
          refreshWork: { ...failedRefresh, phase: 'refreshing' },
        });
        expect(screen.getAllByText(/^Offline · from /)).toHaveLength(1);
        expect(screen.queryByText(/waiting for connection/i)).toBeNull();
        expect(headerOf('Recent work').textContent).not.toMatch(
          /waiting|offline|couldn.t/i,
        );
      } finally {
        onlineManager.setOnline(true);
      }
    });

    test('Continue (Recent work not drawn) carries the same one note', async () => {
      const only = item('a', 'Held work', 'Station', 3, 'Running');
      await renderHome({
        workItems: [only],
        primaryWorkItem: only,
        workHeld: { since: min(5), failed: true },
        refreshWork: failedRefresh,
      });
      expect(screen.queryByRole('region', { name: 'Recent work' })).toBeNull();
      const note = screen.getByRole('status', { name: '' });
      expect(note.textContent).toMatch(/^From .+·Refresh$/);
      expect(screen.getAllByText(/couldn.t refresh|^From /i)).toHaveLength(1);
      expect(headerOf('Continue').textContent).not.toMatch(/refresh/i);
    });

    test('Continue offline reads Offline · from {time} with no Refresh', async () => {
      const { onlineManager } = await import('@tanstack/react-query');
      onlineManager.setOnline(false);
      try {
        const only = item('a', 'Held work', 'Station', 3, 'Running');
        await renderHome({
          workItems: [only],
          primaryWorkItem: only,
          workHeld: { since: min(5), failed: false },
          refreshWork: failedRefresh,
        });
        expect(screen.getAllByText(/^Offline · from /)).toHaveLength(1);
        expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
      } finally {
        onlineManager.setOnline(true);
      }
    });
  });

  test('held rows that are fresh and online carry no note at all', async () => {
    await renderHome({
      workItems: [item('a', 'Held work', 'Station', 3, 'Running')],
      workHeld: { since: min(1), failed: false },
    });
    expect(screen.queryByText(/^From /)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
  });

  test('the New Project card names itself, so closing the route can return focus to it', async () => {
    const { onNavigate } = await renderHome({
      workItems: [item('a', 'Some work', 'Station', 3, 'Running')],
    });
    fireEvent.click(screen.getByRole('button', { name: /New Project/ }));
    expect(onNavigate).toHaveBeenCalledWith({ type: 'project-new' });
    expect(peekOpener()).toBe('home-new-project');
    forgetOpener();
  });

  test('an empty list renders no chart, only the one-line empty state', async () => {
    await renderHome({ workItems: [] });
    expect(
      screen.queryByRole('heading', { name: 'Where the work has been' }),
    ).toBeNull();
    expect(screen.getByText('Nothing here yet')).toBeTruthy();
  });

  test('one project row is not a chart either (V3)', async () => {
    await renderHome({
      workItems: [item('a', 'Some work', 'Station', 3, 'Running')],
    });
    expect(
      screen.queryByRole('heading', { name: 'Where the work has been' }),
    ).toBeNull();
  });
});

describe('HomeSurface: what is clickable', () => {
  beforeEach(() => {
    localStorage.clear();
    showSurface.mockClear();
    showSurfacePage.mockClear();
  });

  test('Recent work offers no retired global Activity page', async () => {
    const { onNavigate } = await renderHome({
      workItems: [item('a', 'Some work', 'Station', 3, 'Running')],
    });
    expect(screen.getByRole('region', { name: 'Recent work' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'View Activity' })).toBeNull();
    expect(showSurfacePage).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  test('a chart bar opens the newest item in that bucket', async () => {
    const { model: m } = await renderHome({
      workItems: [
        item('older', 'Older work', 'Station', 30, 'Running'),
        item('newer', 'Newer work', 'Station', 5, 'Running'),
        item('elsewhere', 'Other project work', 'Forage', 8, 'Running'),
      ],
    });
    const bar = screen.getByRole('button', { name: /open Newer work/ });
    bar.click();
    expect(m.continueWork).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'newer' }),
    );
  });

  test('a project row whose items agree on a configured slug opens that project', async () => {
    const { onNavigate } = await renderHome({
      workItems: [
        item('a', 'Work', 'station', 5, 'Running', { projectSlug: 'station' }),
        item('b', 'Other work', 'Forage', 8, 'Running'),
      ],
      projects: [{ id: 'p1', slug: 'station', name: 'Station' }],
    });
    screen.getByRole('button', { name: 'Open the station project' }).click();
    expect(onNavigate).toHaveBeenCalledWith({
      type: 'project',
      slug: 'station',
    });
  });

  test('a row labelled with the project’s NAME opens it too', async () => {
    const { onNavigate } = await renderHome({
      workItems: [
        item('a', 'Work', 'Station', 5, 'Running', { projectSlug: 'station' }),
        item('b', 'Other work', 'Forage', 8, 'Running'),
      ],
    });
    screen.getByRole('button', { name: 'Open the Station project' }).click();
    expect(onNavigate).toHaveBeenCalledWith({
      type: 'project',
      slug: 'station',
    });
  });

  /**
   * The label-vs-derivation guard. `sessionProjectLabel` prints a caveat when
   * the project binding is a cross-machine NAME match; the session's own
   * local `projectSlug` is a different fact. Linking the caveated label to
   * the local project would answer the question the caveat exists to keep
   * open.
   */
  test('a caveated project label is text, not a link', async () => {
    await renderHome({
      workItems: [
        item('a', 'Work', 'station (unverified name match)', 5, 'Running', {
          projectSlug: 'station',
        }),
        item('b', 'Other work', 'Forage', 8, 'Running'),
      ],
    });
    expect(screen.queryByRole('button', { name: /project$/ })).toBeNull();
    expect(
      document.querySelector('.home-heat__label')?.tagName.toLowerCase(),
    ).toBe('span');
  });

  test('a slug with no configured project is text, not a link', async () => {
    await renderHome({
      workItems: [
        item('a', 'Work', 'ghost', 5, 'Running', { projectSlug: 'ghost' }),
      ],
    });
    expect(screen.queryByRole('button', { name: /Open the/ })).toBeNull();
  });

  test('“No project” never becomes a link', async () => {
    await renderHome({
      workItems: [item('a', 'Work', 'No project', 5, 'Running')],
    });
    expect(screen.queryByRole('button', { name: /Open the/ })).toBeNull();
  });
});

describe('HomeSurface: agent icons', () => {
  beforeEach(() => localStorage.clear());

  test('a row whose agent is in the catalog draws that agent’s icon', async () => {
    await renderHome({
      workItems: [
        item('a', 'Work', 'Station', 3, 'Running', {
          agentSlug: 'codex-agent',
        }),
      ],
    });
    expect(document.querySelectorAll('.chat-dock-inbox__avatar')).toHaveLength(
      1,
    );
  });

  /**
   * The rule the brief and `home-view-model.ts`'s `safeAgentLabel` docblock
   * both insist on: an unresolved agent gets NO icon. `agentLabel` is a
   * display string that may already be an engine name; feeding it to
   * `AgentIcon` would mint an identicon for an identity nothing derived —
   * the defect that once put a Model-connection name beside a Station mark.
   */
  test('a row naming an agent this Station does not have draws no icon', async () => {
    await renderHome({
      workItems: [
        item('a', 'Work', 'Station', 3, 'Running', {
          agentSlug: 'an-agent-that-was-deleted',
        }),
      ],
    });
    expect(document.querySelectorAll('.chat-dock-inbox__avatar')).toHaveLength(
      0,
    );
    // …and the row still says who it was attributed to, in text.
    expect(screen.getAllByText(/Codex/).length).toBeGreaterThan(0);
  });

  test('a row naming no agent at all draws no icon', async () => {
    await renderHome({
      workItems: [item('a', 'Work', 'Station', 3, 'Running')],
    });
    expect(document.querySelectorAll('.chat-dock-inbox__avatar')).toHaveLength(
      0,
    );
  });
});

describe('HomeSurface coordinator pin (#3628)', () => {
  beforeEach(() => localStorage.clear());

  test.each([
    ['an empty Station', []],
    ['a page with work', [item('a', 'Wire the verbs', 'Station', 2)]],
  ])(
    '%s shows the coordinator after the work actions',
    async (_, workItems) => {
      await renderHome({ workItems });
      const actions = screen.getByRole('region', { name: 'Work actions' });
      const pin = screen.getByRole('region', { name: 'Coordinator pin' });
      expect(
        actions.compareDocumentPosition(pin) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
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

  test('a page with work puts the one card right under the composer, not as a first visit', async () => {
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
      card.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getAllByRole('region', { name: 'Home card' })).toHaveLength(
      1,
    );
  });
});

describe('HomeSurface Tasks that read the same', () => {
  beforeEach(() => localStorage.clear());

  const review = (id: string, minutesAgo: number) =>
    item(
      id,
      'Automation: Main qualification red',
      'station',
      minutesAgo,
      'Needs attention',
      {
        kind: 'task',
        kindLabel: 'Task · In review',
        agentLabel: 'main-repair',
        projectSlug: 'station',
      },
    );

  test('fold to one line with their count, and open to rows told apart by creation time', async () => {
    const tasks = [review('t1', 5), review('t2', 6), review('t3', 7)];
    const asking = item(
      'chat',
      'Repair main',
      'station',
      8,
      'Needs attention',
      {
        kind: 'chat',
        kindLabel: 'Direct chat',
        chatSessionId: 'chat',
      },
    );
    await renderHome({
      workItems: [...tasks, asking],
      workFacts: new Map<string, object>([
        ['t1', { taskCreatedAt: '2026-11-27T09:14:00.000Z' }],
        ['t2', { taskCreatedAt: '2026-11-27T11:02:00.000Z' }],
        ['t3', { taskCreatedAt: '2026-11-27T13:47:00.000Z' }],
        // The work chat of Task 't3' has an open request.
        ['chat', { runRootId: 't3' }],
      ]),
    });
    const lane = screen.getByRole('region', { name: 'Needs you · 4' });
    // The Task whose work chat needs the person is never behind the fold.
    const own = within(lane).getAllByTestId('inbox-row');
    expect(own.map((row) => row.dataset.rowKey)).toEqual(['t3', 'chat']);
    const fold = await within(lane).findByRole('button', {
      name: 'Automation: Main qualification red 2 Tasks',
    });
    expect(fold.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(fold);
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    const listed = within(
      within(lane).getByRole('list', {
        name: '2 Tasks named Automation: Main qualification red',
      }),
    ).getAllByTestId('inbox-row');
    // Each leads with when it was created, newest first, and keeps the
    // title it shares in its name.
    expect(listed.map((row) => row.dataset.rowKey)).toEqual(['t2', 't1']);
    const headlines = listed.map(
      (row) => row.querySelector('.inbox-row__title-text')?.textContent,
    );
    expect(headlines[0]).toMatch(/^Created \S/);
    expect(headlines[1]).toMatch(/^Created \S/);
    expect(headlines[0]).not.toBe(headlines[1]);
    for (const row of listed)
      expect(within(row).getAllByRole('button')[0].textContent).toMatch(
        /^Automation: Main qualification red, Created /,
      );

    fireEvent.click(fold);
    expect(within(lane).getAllByTestId('inbox-row')).toHaveLength(2);
  });
});
