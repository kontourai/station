/**
 * @vitest-environment jsdom
 */

import {
  act,
  createEvent,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ProjectMetadata } from '../contexts/ProjectsContext';

const { setProject, setLayout, navigate, route } = vi.hoisted(() => ({
  setProject: vi.fn(),
  setLayout: vi.fn(),
  navigate: vi.fn(),
  route: { pathname: '/' },
}));
const layoutsQueryMock = vi.fn();
const boardAvailabilityQueryMock = vi.fn();

vi.mock('@kontourai/station-sdk', () => ({
  useProjectLayoutsQuery: (...args: unknown[]) => layoutsQueryMock(...args),
  useBoardAvailabilityQuery: (...args: unknown[]) =>
    boardAvailabilityQueryMock(...args),
}));

vi.mock('../contexts/NavigationContext', () => {
  // NavigationContext publishes two read hooks: `useNavigation` (subscribes to
  // the store, optionally through a selector) and `useNavigationActions` (the
  // memoized actions, no subscription). This mock answers both from one value.
  const navigation = () => ({
    navigate,
    setProject,
    setLayout,
    // The row selects `pathname` to style the Session Board entry.
    pathname: route.pathname,
  });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

import { ProjectSidebarRow } from '../components/project-sidebar/ProjectSidebarRow';
import { navigationStore } from '../contexts/navigation-store';
import { openProjectRoom } from '../views/project-page/project-room-navigation';

const project: ProjectMetadata = {
  id: 'proj-1',
  slug: 'demo',
  name: 'Demo Project',
  hasWorkingDirectory: true,
  layoutCount: 1,
  hasKnowledge: false,
};

describe('ProjectSidebarRow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    route.pathname = '/';
    boardAvailabilityQueryMock.mockReset();
    boardAvailabilityQueryMock.mockReturnValue({
      data: { hasBuilderRun: true },
    });
  });

  describe('the current page', () => {
    const workspaceButton = () =>
      screen.getByRole('button', { name: 'Demo Project' });
    const renderRow = (props: {
      isActive: boolean;
      activeLayout: string | null;
    }) => {
      layoutsQueryMock.mockReturnValue({
        data: [{ id: 'view-a', slug: 'triage', name: 'Triage', type: 'tasks' }],
      });
      render(
        <ProjectSidebarRow project={project} collapsed={false} {...props} />,
      );
    };

    test('the expanded Project marks Overview current on its own page', async () => {
      route.pathname = '/projects/demo';
      renderRow({ isActive: true, activeLayout: null });

      expect(workspaceButton().getAttribute('aria-current')).toBeNull();
      expect(
        await screen.findByRole('button', {
          name: 'Overview',
          current: 'page',
        }),
      ).toBeTruthy();
    });

    test('Overview is not current any more once the same page shows the channels', async () => {
      route.pathname = '/projects/demo';
      window.history.replaceState(null, '', '/projects/demo');
      renderRow({ isActive: true, activeLayout: null });
      await screen.findByRole('button', { name: 'Overview', current: 'page' });
      try {
        // The path stays; only the section after it changes.
        act(() => openProjectRoom('demo', undefined));
        expect(
          screen
            .getByRole('button', { name: 'Overview' })
            .getAttribute('aria-current'),
        ).toBeNull();
        expect(workspaceButton().getAttribute('aria-current')).toBe('page');
      } finally {
        act(() => navigationStore.navigate('/', { section: null }));
      }
    });

    test('another project is not', () => {
      renderRow({ isActive: false, activeLayout: null });

      expect(workspaceButton().getAttribute('aria-current')).toBeNull();
    });

    test('the expanded Project marks its open view current', async () => {
      route.pathname = '/projects/demo/layouts/triage';
      renderRow({ isActive: true, activeLayout: 'triage' });

      expect(workspaceButton().getAttribute('aria-current')).toBeNull();
      expect(
        await screen.findByRole('button', { name: 'Triage', current: 'page' }),
      ).toBeTruthy();
    });

    test('a Project named session-board still marks its Overview current', async () => {
      layoutsQueryMock.mockReturnValue({ data: [] });
      route.pathname = '/projects/session-board';
      render(
        <ProjectSidebarRow
          project={{ ...project, slug: 'session-board', name: 'Board Club' }}
          collapsed={false}
          isActive
          activeLayout={null}
        />,
      );

      expect(
        screen
          .getByRole('button', { name: 'Board Club' })
          .getAttribute('aria-current'),
      ).toBeNull();
      expect(
        await screen.findByRole('button', {
          name: 'Overview',
          current: 'page',
        }),
      ).toBeTruthy();
    });

    test('on its Session Board the Board is current, not the row', () => {
      route.pathname = '/projects/demo/session-board';
      renderRow({ isActive: true, activeLayout: null });

      expect(workspaceButton().getAttribute('aria-current')).toBeNull();
    });
  });

  test('renders an authorized member Project without requiring private host metadata', () => {
    layoutsQueryMock.mockReturnValue({ data: [] });
    render(
      <ProjectSidebarRow
        project={{
          version: 'station.member-project/v1',
          kind: 'member-project',
          id: 'shared-id',
          slug: 'shared',
          name: 'Shared Project',
          actions: ['view'],
        }}
        isActive={false}
        activeLayout={null}
        collapsed={false}
      />,
    );

    expect(screen.getByText('Shared Project')).toBeTruthy();
    expect(layoutsQueryMock).toHaveBeenCalledWith('shared', { enabled: false });
  });

  /**
   * #2063 moved the gate from the row's own `expanded` state to selection:
   * the chip row renders for the project the reader is in. The property the
   * old gate existed for is the one under test — rows all mount with the
   * project list, so an ungated read is one layouts request per project on
   * every boot.
   */
  test('defers the layouts request until the row is the selected project', () => {
    layoutsQueryMock.mockReturnValue({ data: [] });
    const { rerender } = render(
      <ProjectSidebarRow
        project={project}
        isActive={false}
        activeLayout={null}
        collapsed={false}
      />,
    );

    expect(layoutsQueryMock).toHaveBeenLastCalledWith('demo', {
      enabled: false,
    });

    rerender(
      <ProjectSidebarRow
        project={project}
        isActive
        activeLayout={null}
        collapsed={false}
      />,
    );
    expect(layoutsQueryMock).toHaveBeenLastCalledWith('demo', {
      enabled: true,
    });
  });

  /** The collapsed rail shows no chips, so it asks for none either. */
  test('asks for no layouts on the collapsed rail even for the selected project', () => {
    layoutsQueryMock.mockReturnValue({ data: [] });
    render(
      <ProjectSidebarRow
        project={project}
        isActive
        activeLayout={null}
        collapsed
      />,
    );

    expect(layoutsQueryMock).toHaveBeenLastCalledWith('demo', {
      enabled: false,
    });
  });

  test('renders no chip row for a project that is not selected', () => {
    layoutsQueryMock.mockReturnValue({
      data: [{ slug: 'coding', name: 'Coding', type: 'coding' }],
    });

    render(
      <ProjectSidebarRow
        project={project}
        isActive={false}
        activeLayout={null}
        collapsed={false}
      />,
    );

    expect(
      screen.queryByRole('toolbar', { name: 'Demo Project layouts' }),
    ).toBeNull();
  });

  test('a collapsed project shows its attention count, and the open project puts the count on Tasks', async () => {
    const view = (isActive: boolean) => (
      <ProjectSidebarRow
        project={project}
        isActive={isActive}
        activeLayout={null}
        collapsed={false}
        attentionCount={3}
        waitingOnYou={1}
      />
    );
    layoutsQueryMock.mockReturnValue({
      data: [{ id: 'tasks', slug: 'tasks', name: 'Tasks', type: 'tasks' }],
    });
    const { rerender } = render(view(false));
    expect(
      screen.getByRole('button', { name: /demo project.*needs you: 3/i }),
    ).toBeTruthy();
    expect(screen.queryByText('Tasks')).toBeNull();

    rerender(view(true));
    expect(screen.queryByText('Needs you: 3')).toBeNull();
    expect(
      (await screen.findByRole('button', { name: /^Tasks/ })).textContent,
    ).toContain('1');
  });

  test('keeps the hardcoded Board shortcut for a project without the layout', async () => {
    layoutsQueryMock.mockReturnValue({
      data: [{ slug: 'tasks', name: 'Tasks', type: 'tasks' }],
    });

    render(
      <ProjectSidebarRow
        project={project}
        isActive
        activeLayout={null}
        collapsed={false}
      />,
    );

    await screen.findByRole('button', { name: 'Tasks' });

    expect(
      screen.getAllByRole('button', { name: 'Session board' }),
    ).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Tasks' })).toBeTruthy();
  });

  /**
   * D8: the shortcut is the NAV half of the one Builder-run predicate. With
   * the server answering `false` the entry is not offered at all — the same
   * answer the route guard acts on, so a reader is never shown a Board they
   * would immediately be redirected out of.
   */
  test('offers no Board shortcut when the server reports no Builder run', async () => {
    boardAvailabilityQueryMock.mockReturnValue({
      data: { hasBuilderRun: false },
    });
    layoutsQueryMock.mockReturnValue({
      data: [{ slug: 'tasks', name: 'Tasks', type: 'tasks' }],
    });

    render(
      <ProjectSidebarRow
        project={project}
        isActive
        activeLayout={null}
        collapsed={false}
      />,
    );

    await screen.findByRole('button', { name: 'Tasks' });

    expect(screen.getByRole('button', { name: 'Tasks' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Session board' })).toBeNull();
  });

  /**
   * The availability read is gated exactly like the layouts read beside it:
   * the server answers it by scanning the project's workflow sidecar
   * directory, and the entry it decides only exists inside the chip row.
   */
  test('defers the board-availability request until the row is the selected project', () => {
    layoutsQueryMock.mockReturnValue({ data: [] });
    render(
      <ProjectSidebarRow
        project={project}
        isActive={false}
        activeLayout={null}
        collapsed={false}
      />,
    );

    expect(boardAvailabilityQueryMock).toHaveBeenCalledWith('demo', {
      enabled: false,
    });
  });

  test('keeps one Session board when a legacy session-board layout is stored', async () => {
    layoutsQueryMock.mockReturnValue({
      data: [
        { slug: 'tasks', name: 'Tasks', type: 'tasks' },
        {
          slug: 'session-board',
          name: 'Session Board',
          type: 'session-board',
        },
      ],
    });

    render(
      <ProjectSidebarRow
        project={project}
        isActive
        activeLayout={null}
        collapsed={false}
      />,
    );

    await screen.findByRole('button', { name: 'Session board' });

    expect(
      screen.getAllByRole('button', { name: 'Session board' }),
    ).toHaveLength(1);
  });

  test('does not render the shortcut when the project has no layouts yet', () => {
    layoutsQueryMock.mockReturnValue({ data: [] });

    render(
      <ProjectSidebarRow
        project={project}
        isActive
        activeLayout={null}
        collapsed={false}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Session Board' })).toBeNull();
  });

  test('uses the set-aware accent prop when provided', () => {
    layoutsQueryMock.mockReturnValue({ data: [] });
    const { container } = render(
      <ProjectSidebarRow
        project={project}
        isActive={false}
        activeLayout={null}
        collapsed={false}
        accent="var(--event-tool-result)"
      />,
    );

    const accent = container.querySelector('.sidebar__project-icon-slot');
    expect(accent?.getAttribute('style')).toContain('var(--event-tool-result)');
  });
});

describe('collapsed project view navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());
  test('opens views on demand, selects the layout and returns focus on Escape', async () => {
    layoutsQueryMock.mockReturnValue({
      data: [{ slug: 'reports', name: 'Reports' }],
      isPending: false,
      isError: false,
    });
    const onNavigate = vi.fn();
    render(
      <StrictMode>
        <ProjectSidebarRow
          project={project}
          isActive={false}
          activeLayout={null}
          collapsed
          onNavigate={onNavigate}
        />
      </StrictMode>,
    );
    const trigger = screen.getByRole('button', { name: /^Demo Project views/ });
    trigger.focus();
    fireEvent.click(trigger);
    expect(
      screen.getByRole('dialog', { name: 'Demo Project views' }),
    ).toBeTruthy();
    expect(setProject).not.toHaveBeenCalled();
    expect(layoutsQueryMock).toHaveBeenLastCalledWith('demo', {
      enabled: true,
    });
    const press = createEvent.pointerDown(trigger, {
      bubbles: true,
      cancelable: true,
    });
    fireEvent(trigger, press);
    if (!press.defaultPrevented) act(() => trigger.focus());
    fireEvent.click(trigger);
    expect(
      screen.queryByRole('dialog', { name: 'Demo Project views' }),
    ).toBeNull();
    fireEvent.click(trigger);
    fireEvent.keyDown(
      screen.getByRole('dialog', { name: 'Demo Project views' }),
      { key: 'Escape' },
    );
    expect(
      screen.queryByRole('dialog', { name: 'Demo Project views' }),
    ).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('button', { name: 'Reports' }));
    expect(setLayout).toHaveBeenCalledWith('demo', 'reports');
    expect(onNavigate).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole('dialog', { name: 'Demo Project views' }),
    ).toBeNull();
  });

  test('a failed view read offers recovery rather than cached layout navigation', () => {
    const retry = vi.fn();
    layoutsQueryMock.mockReturnValue({
      data: [{ slug: 'reports', name: 'Reports' }],
      isPending: false,
      isError: true,
      refetch: retry,
    });
    render(
      <ProjectSidebarRow
        project={project}
        isActive={false}
        activeLayout={null}
        collapsed
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: /^Demo Project views/ }),
    );
    const popup = screen.getByRole('dialog', {
      name: 'Demo Project views',
    });
    expect(within(popup).getByRole('alert').textContent).toContain(
      "Couldn't load views",
    );
    expect(within(popup).queryByRole('button', { name: 'Reports' })).toBeNull();
    fireEvent.click(within(popup).getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledOnce();
  });
});
