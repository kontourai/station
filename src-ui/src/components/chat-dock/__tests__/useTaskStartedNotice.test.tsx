// @vitest-environment jsdom

import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { ToastProvider, toastStore } from '../../../contexts/ToastContext';
import { NotificationContainer } from '../../notifications/NotificationContainer';
import { useTaskStartedNotice } from '../useTaskStartedNotice';

const showSurface = vi.hoisted(() => vi.fn());
vi.mock('../../../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurface,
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
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ToastProvider>{children}</ToastProvider>
  );
  const { result } = renderHook(() => useTaskStartedNotice(beforeNavigate), {
    wrapper,
  });
  act(() => result.current({ sessionId: 'session:remote' }, 'brian-media'));

  const toast = toastStore
    .getSnapshot()
    .find((entry) => entry.message === 'Task started on brian-media.');
  expect(toast).toBeDefined();
  const open = toast?.actions?.find((action) => action.label === 'Open task');
  expect(open).toBeDefined();
  expect(showSurface).not.toHaveBeenCalled();
  act(() => open!.onClick());
  expect(beforeNavigate).toHaveBeenCalledTimes(1);
  expect(showSurface).toHaveBeenCalledWith('chat', {
    session: 'session:remote',
  });
});

vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));
vi.mock('../../../contexts/ActiveChatsContext', () => ({
  useActiveChatIds: () => [],
}));

test('opening a grouped remote task leaves review and shows its own session', () => {
  const { result } = renderHook(() => useTaskStartedNotice(vi.fn()), {
    wrapper: ToastProvider,
  });
  for (const id of ['first', 'second', 'third'])
    act(() => result.current({ sessionId: id }, id));
  render(
    <ToastProvider>
      <NotificationContainer
        preview={{
          mode: 'all',
          animations: false,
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
  expect(showSurface).toHaveBeenCalledWith('chat', { session: 'second' });
  expect(screen.queryByRole('dialog')).toBeNull();
});
