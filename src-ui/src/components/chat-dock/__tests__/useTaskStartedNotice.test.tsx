// @vitest-environment jsdom

import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ToastProvider, toastStore } from '../../../contexts/ToastContext';
import { NotificationContainer } from '../../notifications/NotificationContainer';
import { useTaskStartedNotice } from '../useTaskStartedNotice';

const showSurface = vi.hoisted(() => vi.fn());
vi.mock('../../../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurface,
}));

vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));
vi.mock('../../../contexts/ActiveChatsContext', () => ({
  useActiveChatIds: () => [],
}));

afterEach(() => {
  act(() => {
    toastStore.clear();
    toastStore.clearHistory();
  });
  showSurface.mockReset();
});

test('a remote start names its Station and opens its task in Activity', () => {
  const beforeNavigate = vi.fn();
  const { result } = renderHook(() => useTaskStartedNotice(beforeNavigate), {
    wrapper: ToastProvider,
  });
  const task = {
    sessionId: 'session:remote',
    activityThreadId: 'activity:local',
  };
  act(() => result.current(task, 'brian-media'));

  const toast = toastStore
    .getSnapshot()
    .find((entry) => entry.message === 'Task started on brian-media.');
  expect(toast?.sessionId).toBe('activity:local');
  const open = toast?.actions?.find((action) => action.label === 'Open task');
  expect(open).toBeDefined();
  expect(showSurface).not.toHaveBeenCalled();
  act(() => open!.onClick());
  expect(beforeNavigate).toHaveBeenCalledTimes(1);
  expect(showSurface).toHaveBeenCalledWith('chat', {
    session: 'activity:local',
  });
});

test('a remote receipt without a sender record never links to a receiver session', () => {
  const { result } = renderHook(() => useTaskStartedNotice(vi.fn()), {
    wrapper: ToastProvider,
  });
  const task = { sessionId: 'session:remote', activityThreadId: undefined };
  act(() => result.current(task, 'brian-media'));
  const toast = toastStore
    .getSnapshot()
    .find((entry) => entry.message === 'Task started on brian-media.');
  expect(toast).toBeDefined();
  expect(toast?.sessionId).toBeUndefined();
  expect(toast?.actions ?? []).toHaveLength(0);
});

test('opening a grouped remote task closes review and shows its sender Activity record', () => {
  const { result } = renderHook(() => useTaskStartedNotice(vi.fn()), {
    wrapper: ToastProvider,
  });
  for (const id of ['first', 'second', 'third']) {
    const task = { sessionId: `remote:${id}`, activityThreadId: `local:${id}` };
    act(() => result.current(task, id));
  }
  render(
    <ToastProvider>
      <NotificationContainer
        preview={{
          mode: 'all',
          projects: [],
          perProject: {},
        }}
      />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review 3 updates' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Open Task started on second.' }),
  );
  expect(showSurface).toHaveBeenCalledWith('chat', { session: 'local:second' });
  expect(screen.queryByRole('dialog')).toBeNull();
});
