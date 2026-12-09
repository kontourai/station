/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ProjectSidebarRow } from '../components/project-sidebar/ProjectSidebarRow';
import { NavigationProvider } from '../contexts/NavigationContext';
import type { ProjectMetadata } from '../contexts/ProjectsContext';

const moveBy = vi.hoisted(() => vi.fn());
const fixture = vi.hoisted(() => ({
  phone: false,
  current: true,
  mutate: vi.fn().mockResolvedValue({}),
  scopeRead: vi.fn(),
}));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => fixture.phone }));
vi.mock('../contexts/ApiBaseContext', async (load) => ({
  ...(await load<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.example.test',
    authorityKey: 'fixture',
    isCurrent: () => fixture.current,
  }),
}));
vi.mock('@kontourai/station-sdk', async (load) => ({
  ...(await load<typeof import('@kontourai/station-sdk')>()),
  useProjectLayoutsQuery: () => ({}),
  useBoardAvailabilityQuery: () => ({}),
  useUpdateProjectMutation: () => ({}),
  useProjectLifecycleMutation: (...args: unknown[]) => {
    fixture.scopeRead(...args);
    return { mutateAsync: fixture.mutate };
  },
}));
afterEach(() => {
  cleanup();
  moveBy.mockReset();
  fixture.mutate.mockClear();
  fixture.scopeRead.mockClear();
  fixture.phone = false;
  fixture.current = true;
  vi.useRealTimers();
});

function mount(member = false) {
  const project: ProjectMetadata & { kind?: string } = {
    id: 'test-project',
    slug: 'docs-site',
    name: 'Docs Site',
    hasKnowledge: false,
    layoutCount: 0,
    hasWorkingDirectory: true,
    ...(member
      ? { kind: 'member-project' }
      : { workingDirectory: '/fixture/docs-site' }),
  };
  return render(
    <NavigationProvider>
      <ProjectSidebarRow
        project={project}
        isActive={false}
        collapsed={false}
        activeLayout={null}
        reorder={{
          count: 2,
          index: 0,
          dragging: false,
          dropEdge: null,
          moveBy,
          registerRow: () => {},
          handleProps: {
            onPointerDown: () => {},
            onPointerMove: () => {},
            onPointerUp: () => {},
            onPointerCancel: () => {},
            onKeyDown: () => {},
          },
        }}
      />
    </NavigationProvider>,
  );
}

test('right-click opens the operator actions in order and Move down calls the shared reorder', async () => {
  mount();
  expect(
    screen.getByRole('button', { name: 'Docs Site actions' }),
  ).toBeTruthy();
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Docs Site' }));
  const rows = await screen.findAllByRole('menuitem');
  expect(rows.map((row) => row.textContent)).toEqual([
    'New chat in project',
    'New task',
    'Rename',
    'Change icon',
    'Project settings',
    'Copy folder path',
    'Move up',
    'Move down',
    'Archive',
    'Delete…',
  ]);
  expect(screen.getByRole('menuitem', { name: 'Move up' })).toHaveProperty(
    'disabled',
    true,
  );
  fireEvent.click(screen.getByRole('menuitem', { name: 'Move down' }));
  expect(moveBy).toHaveBeenCalledWith(1);
});

test('a member row has no actions button, context menu or long-press sheet', () => {
  mount(true);
  expect(
    screen.queryByRole('button', { name: 'Docs Site actions' }),
  ).toBeNull();
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Docs Site' }));
  expect(screen.queryByRole('menu')).toBeNull();

  cleanup();
  fixture.phone = true;
  vi.useFakeTimers();
  mount(true);
  const project = screen.getByRole('button', { name: 'Docs Site' });
  fireEvent.pointerDown(project, { button: 0, pointerType: 'touch' });
  vi.advanceTimersByTime(600);
  fireEvent.pointerUp(project, { button: 0, pointerType: 'touch' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Docs Site actions' }),
  ).toBeNull();
});

test('Archive carries the captured Station scope and refuses a stale scope', async () => {
  mount();
  const row = screen.getByRole('button', { name: 'Docs Site' });
  fireEvent.contextMenu(row);
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  expect(fixture.scopeRead).toHaveBeenCalledWith(
    'docs-site',
    expect.objectContaining({
      authorityKey: 'fixture',
      apiBase: 'https://station.example.test',
    }),
  );
  expect(fixture.mutate).toHaveBeenCalledExactlyOnceWith('archive');

  fireEvent.contextMenu(row);
  fixture.current = false;
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
  expect(fixture.mutate).toHaveBeenCalledTimes(1);
});
