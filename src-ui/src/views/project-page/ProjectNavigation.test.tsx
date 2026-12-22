/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  NavigationProvider,
  useNavigation,
} from '../../contexts/NavigationContext';
import { navigationStore } from '../../contexts/navigation-store';
import { ProjectFrame } from './ProjectFrame';
import { ProjectViewsCard } from './ProjectViewsCard';

vi.mock('../../contexts/ApiBaseContext', async (load) => ({
  ...(await load<typeof import('../../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => null,
}));
const mobile = vi.hoisted(() => ({ current: false }));
vi.mock('../../hooks/useIsMobile', () => ({
  useIsMobile: () => mobile.current,
}));
vi.mock('@kontourai/station-sdk', async (load) => ({
  ...(await load<typeof import('@kontourai/station-sdk')>()),
  useProjectLayoutsQuery: () => ({
    data: [
      { id: 'tasks', slug: 'tasks', name: 'Task board', type: 'tasks' },
      { id: 'notes', slug: 'notes', name: 'Notes', type: 'stack' },
    ],
  }),
  useBoardAvailabilityQuery: () => ({}),
  useAvailableProjectLayoutsQuery: () => ({}),
  useApplyProjectLayoutMutation: () => ({ reset: vi.fn() }),
}));
afterEach(() => {
  mobile.current = false;
  cleanup();
});

function Frame({
  member,
  branch,
  branchReserve,
}: {
  member: boolean;
  branch?: string;
  branchReserve?: number;
}) {
  const pathname = useNavigation((state) => state.pathname);
  const selected = pathname.endsWith('/files')
    ? '@files'
    : pathname.endsWith('/tasks')
      ? 'tasks'
      : pathname.endsWith('/settings')
        ? '@settings'
        : '@overview';
  return (
    <ProjectFrame
      project={{ id: 'project-a', slug: 'demo', name: 'Docs Site' }}
      selected={selected}
      member={member}
      branch={branch}
      branchReserve={branchReserve}
    >
      {member ? (
        'Shared project body'
      ) : (
        <ProjectViewsCard slug="demo" layouts={[]} />
      )}
    </ProjectFrame>
  );
}

function mount({ member = false, phone = false } = {}) {
  mobile.current = phone;
  navigationStore.navigate('/navigation-test-reset');
  navigationStore.navigate('/projects/demo');
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <NavigationProvider>
        <Frame member={member} />
      </NavigationProvider>
    </QueryClientProvider>,
  );
}

test('shows the project views and opens Files and Tasks through canonical navigation', async () => {
  mount();
  expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
    'Overview',
    'Tasks',
    'Notes',
    'Files',
  ]);
  const add = screen.getByRole('button', { name: 'Add a view' });
  const settings = screen.getByRole('button', { name: 'Settings' });
  expect(add.compareDocumentPosition(settings)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Files' }));
  expect(window.location.pathname).toBe('/projects/demo/files');
  const proceed: Array<() => void> = [];
  const unregister = navigationStore.registerNavigationGuard(
    Symbol('draft'),
    (accept) => proceed.push(accept),
  );
  try {
    fireEvent.click(screen.getByRole('tab', { name: 'Tasks' }));
    expect(proceed).toHaveLength(1);
    expect(window.location.pathname).toBe('/projects/demo/files');
    act(() => proceed[0]?.());
    expect(window.location.pathname).toBe('/projects/demo/layouts/tasks');
  } finally {
    unregister();
  }
  await act(async () => {
    window.history.back();
    await vi.waitFor(() =>
      expect(window.location.pathname).toBe('/projects/demo/files'),
    );
  });
  expect(
    screen.getByRole('tab', { name: 'Files', selected: true }),
  ).toBeTruthy();
});

test('a member sees Overview and Tasks only', () => {
  mount({ member: true });
  expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
    'Overview',
    'Tasks',
  ]);
  expect(screen.queryByRole('button', { name: 'Add a view' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Search/ })).toBeNull();
});

test('phone strip omits the repeated project name and Add view but shows Settings', () => {
  mount({ phone: true });
  expect(screen.queryByText('Docs Site')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Add a view' })).toBeNull();
  expect(screen.getByRole('tab', { name: 'Settings' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Search project' })).toBeTruthy();
});

test('the Views card opens the same Add view dialog at desktop and phone widths', () => {
  const desktop = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Add a view' }));
  expect(
    screen.getByRole('dialog', { name: 'Views in Docs Site' }),
  ).toBeTruthy();
  desktop.unmount();

  mount({ phone: true });
  expect(screen.queryByRole('button', { name: 'Add a view' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Add view' }));
  expect(
    screen.getByRole('dialog', { name: 'Views in Docs Site' }),
  ).toBeTruthy();
});

test('while git status is read the branch slot keeps the width its tag last had', () => {
  navigationStore.navigate('/projects/demo');
  const frame = (branch?: string, branchReserve?: number) => (
    <NavigationProvider>
      <Frame member={false} branch={branch} branchReserve={branchReserve} />
    </NavigationProvider>
  );
  const view = render(frame());
  const slot = () =>
    view.container.querySelector<HTMLElement>('.project-frame__branch');
  // Nothing remembered and nothing read: no slot.
  expect(slot()).toBeNull();
  view.rerender(frame(undefined, 176));
  expect(slot()?.style.inlineSize).toBe('176px');
  expect(slot()?.getAttribute('aria-hidden')).toBe('true');
  view.rerender(frame('main'));
  expect(slot()?.textContent).toBe('main');
  expect(slot()?.style.inlineSize).toBe('');
});
