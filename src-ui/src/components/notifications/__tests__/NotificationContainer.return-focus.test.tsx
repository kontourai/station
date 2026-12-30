/** @vitest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ToastProvider, toastStore } from '../../../contexts/ToastContext';
import { NotificationContainer } from '../NotificationContainer';

vi.mock('../../../contexts/ActiveChatsContext', () => ({
  useActiveChatIds: () => [],
}));
vi.mock('../../../contexts/NavigationContext', () => {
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

afterEach(() => {
  cleanup();
  act(() => toastStore.dismissAll());
  toastStore.clearHistory();
});

test('closing a pop-up by keyboard returns to where the person was', async () => {
  render(
    <ToastProvider>
      <button type="button">Where I was</button>
      <NotificationContainer />
    </ToastProvider>,
  );
  const origin = screen.getByRole('button', { name: 'Where I was' });
  origin.focus();
  act(() => void toastStore.show('Report finished', undefined, 0));
  const close = await screen.findByRole('button', {
    name: 'Dismiss notification',
  });
  close.focus();
  fireEvent.click(close);
  await waitFor(() => expect(screen.queryByText('Report finished')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(origin));
});
