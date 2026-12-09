/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ProjectSidebarRow } from '../components/project-sidebar/ProjectSidebarRow';
import { NavigationProvider } from '../contexts/NavigationContext';
import type { ProjectMetadata } from '../contexts/ProjectsContext';

const moveBy = vi.hoisted(() => vi.fn());
vi.mock('../contexts/ApiBaseContext', async (load) => ({
  ...(await load<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.example.test',
    authorityKey: 'fixture',
    isCurrent: () => true,
  }),
}));
vi.mock('@kontourai/station-sdk', async (load) => ({
  ...(await load<typeof import('@kontourai/station-sdk')>()),
  useProjectLayoutsQuery: () => ({}),
  useBoardAvailabilityQuery: () => ({}),
  useUpdateProjectMutation: () => ({}),
  useProjectLifecycleMutation: () => ({}),
}));
afterEach(() => {
  cleanup();
  moveBy.mockReset();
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
  fireEvent.contextMenu(
    screen.getByRole('button', { name: 'Docs Site', exact: true }),
  );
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

test('a member row has no actions button or context menu', () => {
  mount(true);
  expect(
    screen.queryByRole('button', { name: 'Docs Site actions' }),
  ).toBeNull();
  fireEvent.contextMenu(
    screen.getByRole('button', { name: 'Docs Site', exact: true }),
  );
  expect(screen.queryByRole('menu')).toBeNull();
});
