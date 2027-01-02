/** @vitest-environment jsdom */
import { _setApiBase } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ProjectSidebarRow } from '../components/project-sidebar/ProjectSidebarRow';
import {
  NavigationProvider,
  navigationStore,
} from '../contexts/NavigationContext';
import type { ProjectMetadata } from '../contexts/ProjectsContext';
import { flushHistoryTraversals } from './fixtures/history-traversals';

// Suspend at the row's real lazy boundary until the first gesture has ended.
// A warm module in a preceding test must not make this test pass.
const download = vi.hoisted(() => ({
  pending: undefined as Promise<void> | undefined,
}));
vi.mock('../components/project-sidebar/ProjectRowMenu', async (load) => {
  const menu =
    await load<typeof import('../components/project-sidebar/ProjectRowMenu')>();
  return {
    ProjectRowMenu(props: React.ComponentProps<typeof menu.ProjectRowMenu>) {
      if (download.pending) throw download.pending;
      return <menu.ProjectRowMenu {...props} />;
    },
  };
});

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
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  await flushHistoryTraversals();
  // The phone sheet restores its history entry. Keep the route store and URL
  // together so that restore cannot dismiss the next test's Project actions.
  if (window.location.pathname !== '/') {
    navigationStore.navigate('/', undefined, { replace: true });
  }
  _setApiBase('');
  vi.unstubAllGlobals();
  moveBy.mockReset();
  fixture.mutate.mockClear();
  fixture.scopeRead.mockClear();
  fixture.phone = false;
  fixture.current = true;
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
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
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
              onLostPointerCapture: () => {},
              onPointerCancel: () => {},
              onKeyDown: () => {},
            },
          }}
        />
      </NavigationProvider>
    </QueryClientProvider>,
  );
}

test.each([
  'right-click',
  'menu key',
  'Shift+F10',
  'phone hold',
  'tablet hold',
  'platform hold',
])(
  'the first %s opens the project menu after a slow download',
  async (gesture) => {
    let release!: () => void;
    download.pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    fixture.phone = gesture === 'phone hold';
    try {
      mount();
      const button = screen.getByRole('button', { name: 'Docs Site' });
      button.focus();
      if (gesture.endsWith('hold')) {
        vi.useFakeTimers();
        fireEvent.pointerDown(button, { pointerType: 'touch', button: 0 });
        if (gesture === 'platform hold') {
          expect(fireEvent.contextMenu(button)).toBe(false);
          fireEvent.pointerCancel(button, { pointerType: 'touch' });
        } else {
          act(() => {
            vi.advanceTimersByTime(500);
          });
          fireEvent.pointerUp(button, { pointerType: 'touch' });
        }
        expect(fireEvent.click(button)).toBe(false);
        vi.useRealTimers();
      } else if (gesture === 'right-click') {
        expect(
          fireEvent.contextMenu(button, {
            button: 2,
            clientX: 71,
            clientY: 94,
          }),
        ).toBe(false);
      } else {
        expect(
          fireEvent.keyDown(
            button,
            gesture === 'menu key'
              ? { key: 'ContextMenu' }
              : { key: 'F10', shiftKey: true },
          ),
        ).toBe(false);
      }
      expect(screen.queryByRole('menuitem')).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Docs Site actions' }),
      ).toHaveProperty('disabled', true);
    } finally {
      download.pending = undefined;
      await act(async () => release());
    }
    expect(
      await screen.findByRole('menuitem', { name: 'New task' }),
    ).toBeTruthy();
    if (gesture === 'right-click') {
      const menu = screen.getByRole('menu');
      expect([menu.style.left, menu.style.top]).toEqual(['71px', '94px']);
    }
  },
);

test.each(['Escape', 'outside press', 'second right-click'])(
  '%s while downloading abandons the first opening',
  async (action) => {
    let release!: () => void;
    download.pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      mount();
      const button = screen.getByRole('button', { name: 'Docs Site' });
      const actions = () =>
        screen.getByRole('button', { name: 'Docs Site actions' });
      fireEvent.contextMenu(button, { button: 2, clientX: 31, clientY: 49 });
      expect(actions()).toHaveProperty('disabled', true);
      if (action === 'Escape') {
        expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false);
      } else if (action === 'outside press') {
        fireEvent.pointerDown(document.body);
      } else {
        fireEvent.pointerDown(button, { pointerType: 'mouse', button: 2 });
        fireEvent.contextMenu(button, { button: 2, clientX: 152, clientY: 89 });
      }
      expect(actions()).toHaveProperty(
        'disabled',
        action === 'second right-click',
      );
    } finally {
      download.pending = undefined;
      await act(async () => release());
    }
    if (action === 'second right-click') {
      const menu = await screen.findByRole('menu');
      expect([menu.style.left, menu.style.top]).toEqual(['152px', '89px']);
    } else {
      expect(screen.queryByRole('menu')).toBeNull();
    }
  },
);

test('Shift+right-click and plain F10 stay with the platform', () => {
  mount();
  const button = screen.getByRole('button', { name: 'Docs Site' });
  expect(fireEvent.contextMenu(button, { button: 2, shiftKey: true })).toBe(
    true,
  );
  expect(fireEvent.keyDown(button, { key: 'F10' })).toBe(true);
  expect(
    screen.getByRole('button', { name: 'Docs Site actions' }),
  ).toHaveProperty('disabled', false);
  expect(screen.queryByRole('menu')).toBeNull();
});

test('the chevron answers a right-click too, but not a finger’s hold', async () => {
  mount();
  const chevron = screen.getByRole('button', {
    name: /Docs Site (views|contents)$/,
  });
  const hold = createEvent.contextMenu(chevron);
  Object.defineProperty(hold, 'pointerType', { value: 'touch' });
  fireEvent(chevron, hold);
  expect(hold.defaultPrevented).toBe(false);
  expect(fireEvent.contextMenu(chevron)).toBe(false);
  expect(await screen.findByRole('menu')).toBeTruthy();
});

test('right-click opens the operator actions in order and Move down calls the shared reorder', async () => {
  mount();
  expect(
    screen.getByRole('button', { name: 'Docs Site actions' }),
  ).toBeTruthy();
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Docs Site' }));
  const rows = await screen.findAllByRole('menuitem');
  expect(rows.map((row) => row.textContent)).toEqual([
    'Open in a new tab',
    'Copy link',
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
  fireEvent.click(screen.getByRole('button', { name: 'Docs Site actions' }));
  expect(screen.getByRole('menuitem', { name: 'New task' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: 'Copy link' })).toBeNull();
});

test('New task opens the Project Tasks layout with the new form selected', async () => {
  mount();
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Docs Site' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'New task' }));
  await waitFor(() =>
    expect(window.location.pathname).toBe('/projects/docs-site/layouts/tasks'),
  );
  expect(new URLSearchParams(window.location.search).get('compose')).toBe(
    'task',
  );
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

test('the phone returns from Delete to this Project’s actions on Cancel and Escape', async () => {
  fixture.phone = true;
  _setApiBase('https://station.example.test');
  const request = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );
      expect(url.pathname).toBe('/api/projects/docs-site/deletion-preview');
      expect(init?.method ?? 'GET').toBe('GET');
      return Response.json({
        success: true,
        data: {
          removes: { layouts: 0, knowledgeDocuments: 0, schedules: 0 },
          stops: { runningSessions: 0 },
          keeps: { tasks: 2, sessions: 0 },
        },
      });
    },
  );
  vi.stubGlobal('fetch', request);
  mount();
  const trigger = () =>
    screen.getByRole('button', { name: 'Docs Site actions' });
  for (const method of ['Cancel', 'Escape']) {
    fireEvent.click(trigger());
    const action = await screen.findByRole('menuitem', { name: 'Delete…' });
    action.focus();
    fireEvent.click(action);
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Delete “Docs Site”?',
    });
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    const stays = await within(dialog).findByRole('region', { name: 'Stays' });
    expect(stays.textContent).toContain('2 Tasks');
    expect(document.activeElement).toBe(cancel);
    if (method === 'Escape') fireEvent.keyDown(cancel, { key: 'Escape' });
    else fireEvent.click(cancel);
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
  }
  expect(
    request.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET'),
  ).toBe(true);
});

test('Delete… says what goes and what stays before confirming', async () => {
  _setApiBase('https://station.example.test');
  const request = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(
      input instanceof Request ? input.url : input.toString(),
    );
    expect(url.pathname).toBe('/api/projects/docs-site/deletion-preview');
    if (request.mock.calls.length === 1) {
      return Response.json(
        { success: false, error: 'Unavailable' },
        { status: 503 },
      );
    }
    return Response.json({
      success: true,
      data: {
        removes: { layouts: 2, knowledgeDocuments: 3, schedules: 1 },
        stops: { runningSessions: 1 },
        keeps: { tasks: 4, sessions: 5 },
      },
    });
  });
  vi.stubGlobal('fetch', request);
  mount();
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Docs Site' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
  const dialog = await screen.findByRole('alertdialog', {
    name: 'Delete “Docs Site”?',
  });
  const confirmation = within(dialog);
  // Nobody has to ask again: Station does.
  await confirmation.findByText(/couldn’t count what this removes/);
  expect(confirmation.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(
    await confirmation.findByRole(
      'region',
      { name: 'Gone for good' },
      { timeout: 5000 },
    ),
  ).toBeTruthy();
  const lines = (name: string) =>
    within(confirmation.getByRole('region', { name }))
      .getAllByRole('listitem')
      .map((item) => item.textContent?.trim());
  expect(lines('Gone for good')).toEqual([
    '3 knowledge documents',
    '1 schedule',
    '2 saved views',
    'Project settingsSuch as tools, agent teams and invitations',
  ]);
  expect(lines('Stops')).toEqual(['1 running chat']);
  expect(lines('Stays').slice(0, 2)).toEqual([
    '4 TasksFind them with Search. Only title and status can still be opened',
    '5 chats',
  ]);
  expect(request).toHaveBeenCalledTimes(2);
  fireEvent.click(confirmation.getByRole('button', { name: 'Cancel' }));
  expect(
    screen.queryByRole('alertdialog', { name: 'Delete “Docs Site”?' }),
  ).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});
