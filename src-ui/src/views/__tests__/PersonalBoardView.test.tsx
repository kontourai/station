/**
 * @vitest-environment jsdom
 */

/**
 * #2062 / #2082 — the Board host, smoke-tested.
 *
 * This view had no test at all, which mattered more once the command-palette
 * "New Board" entry started sending first-time users straight at it: on a
 * Station where nobody has made a Board, the palette is the only way in, and
 * this is where it lands.
 *
 * Three cases:
 *
 * 1. The view hands the Board through `layoutWorkspaceShape` — the real one,
 *    it is not stubbed — so the stored `config.tabs` arrive as the renderer's
 *    top-level `tabs` rather than the view reimplementing the translation.
 *    `LayoutRenderer` IS stubbed, so this proves the shape the renderer is
 *    handed and NOT that the real renderer accepts it; see the gap noted
 *    below.
 * 2. A 404 is reported as a missing Board rather than as a failure, and
 *    WITHOUT a retry affordance — retrying a Board that no longer exists
 *    cannot succeed, and the ordinary way a Board's URL stops resolving is
 *    the user promoting it into a project.
 * 3. A failure that is not a 404 keeps its retry — the discriminating half,
 *    without which a view that answered "Board not found" for every error
 *    would pass case 2.
 *
 * NOT COVERED (#2062 review L5): no test in this repo renders a Board through
 * the REAL `LayoutRenderer`. `LayoutView.test.tsx` stubs it too, so neither
 * host proves the renderer accepts its own input. What is true by
 * construction is that both hosts import the same renderer module and call
 * the same derivation; what is unproven is the renderer's behaviour on a
 * Board-shaped layout.
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

const StationHttpError = vi.hoisted(
  () =>
    class StationHttpError extends Error {
      readonly status: number;
      constructor(status: number, message?: string) {
        super(message ?? `HTTP ${status}`);
        this.name = 'StationHttpError';
        this.status = status;
      }
    },
);

const boardQuery = vi.hoisted(() => ({
  refetch: vi.fn(),
  state: {
    data: undefined as unknown,
    isLoading: false,
    error: undefined as unknown,
  },
}));

vi.mock('@kontourai/station-sdk', () => ({
  useAgentsQuery: () => ({
    data: [
      {
        slug: 'watch',
        plugin: 'drops',
        available: false,
        unavailableFix: { kind: 'model-connection' },
      },
    ],
  }),
  FullScreenLoader: () => <div data-testid="loader" />,
  LayoutNavigationProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  StationHttpError,
  usePersonalLayoutQuery: () => ({
    ...boardQuery.state,
    refetch: boardQuery.refetch,
  }),
}));

const route = vi.hoisted(() => ({
  activeTab: '',
  updateParams: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock('../../contexts/NavigationContext', () => ({
  useNavigation: (select?: (state: typeof route) => string) =>
    select ? select(route) : route,
  useNavigationActions: () => route,
}));

const rendered = vi.hoisted(() => ({
  activeTabId: undefined as string | undefined,
  onTabChange: undefined as ((tab: string) => void) | undefined,
  layout: undefined as any,
  canLaunchPrompts: 'unset' as unknown,
  showIdentity: 'unset' as unknown,
  appName: 'unset' as unknown,
}));

vi.mock('../../core/SDKAdapter', () => ({
  SDKAdapter: ({
    children,
    appName,
  }: {
    children: React.ReactNode;
    appName?: string;
  }) => {
    rendered.appName = appName;
    return <>{children}</>;
  },
}));
vi.mock('../../layouts', () => ({
  LayoutRenderer: ({
    layout,
    activeTabId,
    onTabChange,
    canLaunchPrompts,
    showIdentity,
  }: {
    layout: unknown;
    activeTabId?: string;
    onTabChange?: (tab: string) => void;
    canLaunchPrompts?: boolean;
    showIdentity?: boolean;
  }) => {
    rendered.layout = layout;
    rendered.activeTabId = activeTabId;
    rendered.onTabChange = onTabChange;
    rendered.canLaunchPrompts = canLaunchPrompts;
    rendered.showIdentity = showIdentity;
    return <div data-testid="layout-renderer" />;
  },
}));

import { PersonalBoardView } from '../PersonalBoardView';

describe('PersonalBoardView (#2062, #2082)', () => {
  test('links can reopen a different tab on the mounted Board and stale links fall back safely', () => {
    boardQuery.state = {
      data: {
        slug: 'notes',
        name: 'Notes',
        config: {
          tabs: [
            { id: 'write', label: 'Write', component: 'editor' },
            { id: 'read', label: 'Read', component: 'reader' },
          ],
        },
      },
      isLoading: false,
      error: undefined,
    };
    route.activeTab = 'read';
    const view = render(<PersonalBoardView boardSlug="notes" />);
    expect(rendered.activeTabId).toBe('read');
    rendered.onTabChange?.('write');
    expect(route.updateParams).toHaveBeenCalledWith({ tab: 'write' });
    route.activeTab = 'removed';
    view.rerender(<PersonalBoardView boardSlug="notes" />);
    expect(rendered.activeTabId).toBe('write');
    route.activeTab = '';
  });

  test('renders the Board through the shared layout renderer', () => {
    boardQuery.state = {
      data: {
        slug: 'daily',
        name: 'Daily brief',
        config: {
          tabs: [{ id: 'overview', label: 'Overview', component: 'standard' }],
        },
      },
      isLoading: false,
      error: undefined,
    };
    rendered.layout = undefined;

    render(<PersonalBoardView boardSlug="daily" />);

    expect(screen.getByTestId('layout-renderer')).toBeTruthy();
    // The stored record keeps panes under `config`; the renderer takes them at
    // the top level. Seeing them here is what says the translation ran.
    expect(rendered.layout).toMatchObject({
      slug: 'daily',
      name: 'Daily brief',
      tabs: [{ id: 'overview', label: 'Overview', component: 'standard' }],
    });
    // A Board has no project, so the host offers no global action bar and the
    // shape must not carry one — `hostOwnsGlobalActions: false` is what keeps
    // a Board's own declared actions renderable rather than dropped.
    expect(rendered.layout.actions).toBeUndefined();
    // #2171 M1: a Board has no launcher and now SAYS so; omitting the handler
    // alone left the header rendering the prompts wired to a no-op.
    expect(rendered.canLaunchPrompts).toBe(false);
    // #5463: a person's own Board is not an app: no app bar name, and a chat
    // it starts is not labelled as sent from an app.
    expect(rendered.showIdentity).toBe(false);
    expect(rendered.appName).toBeUndefined();
  });

  test('a plugin pane added as an app renders its plugin tab with no dashboard builder (#6000)', () => {
    const tab = {
      id: 'main',
      label: 'Drops',
      component: { kind: 'plugin-component', name: 'drops-workspace' },
    };
    boardQuery.state = {
      data: {
        slug: 'drops',
        name: 'Drops',
        config: { plugin: 'drops', tabs: [tab] },
      },
      isLoading: false,
      error: undefined,
    };
    rendered.layout = undefined;

    render(<PersonalBoardView boardSlug="drops" />);

    expect(rendered.layout).toMatchObject({ slug: 'drops', tabs: [tab] });
    // #5463: the app bar names the app, and a chat it starts says so.
    expect(rendered.showIdentity).toBe(true);
    screen.getByRole('button', { name: 'Connect a model' }).click();
    expect(route.navigate).toHaveBeenCalledWith('/connections/models');
    expect(rendered.appName).toBe('Drops');
    expect(
      screen.queryByRole('button', { name: 'Build dashboard' }),
    ).toBeNull();
  });

  test("a person's own Board with tabs still offers Build dashboard", () => {
    boardQuery.state = {
      data: {
        slug: 'daily',
        name: 'Daily brief',
        config: {
          tabs: [{ id: 'overview', label: 'Overview', component: 'standard' }],
        },
      },
      isLoading: false,
      error: undefined,
    };

    render(<PersonalBoardView boardSlug="daily" />);

    expect(
      screen.getByRole('button', { name: 'Build dashboard' }),
    ).toBeTruthy();
  });

  test('a 404 reads as a missing Board, with no retry to offer', () => {
    boardQuery.state = {
      data: undefined,
      isLoading: false,
      error: new StationHttpError(404),
    };

    render(<PersonalBoardView boardSlug="gone" />);

    expect(screen.getByText('Board not found')).toBeTruthy();
    // Named, because it is the case a user reaches by promoting their own
    // Board into a project.
    expect(screen.getByText(/moved into a project/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  test('a failure that is not a 404 keeps its retry', () => {
    // The discriminating half: without it, a view that showed "Board not
    // found" for every error would satisfy the case above.
    boardQuery.state = {
      data: undefined,
      isLoading: false,
      error: new StationHttpError(500, 'Board storage is unavailable'),
    };

    render(<PersonalBoardView boardSlug="daily" />);

    expect(screen.getByText('Could not open this Board')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

test('a cached private definition stays hidden until admission and remains hidden on refusal', () => {
  const data = {
    slug: 'mine',
    name: 'Private plan',
    config: { workReview: { version: 1 } },
  };
  boardQuery.refetch.mockClear();
  boardQuery.state = { data, isLoading: false, error: undefined };
  const ui = render(<PersonalBoardView boardSlug="mine" />);
  expect(
    screen.getByRole('status', { name: 'Checking private view' }),
  ).toBeTruthy();
  expect(screen.queryByText('Private plan')).toBeNull();
  expect(boardQuery.refetch).toHaveBeenCalledTimes(1);
  boardQuery.state.error = new StationHttpError(403);
  ui.rerender(<PersonalBoardView boardSlug="mine" />);
  expect(screen.getByText('Private view unavailable')).toBeTruthy();
  expect(screen.queryByText('Private plan')).toBeNull();
  expect(screen.queryByTestId('layout-renderer')).toBeNull();
});
