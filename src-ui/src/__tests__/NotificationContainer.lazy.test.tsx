/**
 * @vitest-environment jsdom
 */

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

/**
 * The toast stack is loaded after the entry bundle (`main.tsx`), to keep the
 * first-paint budget. The store is eager, so a toast raised before the chunk
 * has arrived is waiting in it, and the stack must draw it when it does.
 */
const notifications: Array<Record<string, unknown>> = [
  {
    id: 'raised-early',
    message: 'Raised before the stack loaded',
    type: 'info',
    timestamp: Date.now(),
    dismissed: false,
  },
];

// The stack plans alerts from this Station's delivery preferences and Projects.
const preferences = vi.hoisted(() => ({
  isLoading: false,
  data: undefined as undefined,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useNotificationPreferencesQuery: () => preferences,
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [], isLoading: false }),
}));
vi.mock('../contexts/ToastContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ToastContext')>()),
  useNotificationHistory: () => notifications,
  useToast: () => ({ dismissToast: vi.fn(), dismissAllToasts: vi.fn() }),
}));
vi.mock('../contexts/NavigationContext', () => {
  const navigation = () => ({
    setProject: vi.fn(),
    setLayout: vi.fn(),
    navigate: vi.fn(),
  });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

import { LazyNotificationContainer } from '../components/notifications/LazyNotificationContainer';

afterEach(cleanup);

test('a toast raised before the lazily loaded stack arrives is drawn when it does', async () => {
  render(<LazyNotificationContainer />);
  // Nothing is drawn while the chunk is in flight, and nothing is lost.
  expect(screen.queryByText('Raised before the stack loaded')).toBeNull();
  expect(
    await screen.findByText('Raised before the stack loaded'),
  ).toBeTruthy();
});

test('an early chat alert waits for the delivery preferences before starting its timer', async () => {
  notifications[0] = { ...notifications[0], sessionId: 'session-1' };
  preferences.isLoading = true;
  const { default: ConnectedNotificationContainer } = await import(
    '../components/notifications/NotificationContainer'
  );
  const view = render(<ConnectedNotificationContainer openRequest={0} />);
  expect(screen.queryByText('Raised before the stack loaded')).toBeNull();
  preferences.isLoading = false;
  view.rerender(<ConnectedNotificationContainer openRequest={0} />);
  expect(screen.getByText('Raised before the stack loaded')).toBeTruthy();
});
