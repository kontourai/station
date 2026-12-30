/** @vitest-environment jsdom */

/**
 * The notice inside the app about chats that finished or failed elsewhere:
 * short, one line for several chats, and never in the way.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { NotificationContainer } from '../components/notifications/NotificationContainer';
import { planToasts } from '../components/notifications/toast-plan';
import { ToastProvider, toastStore } from '../contexts/ToastContext';

vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));
vi.mock('../contexts/ActiveChatsContext', () => ({
  useActiveChatIds: () => [],
}));

/** jsdom has no layout: every mounted card is on screen. */
class OnScreen {
  constructor(private callback: IntersectionObserverCallback) {}
  observe(target: Element) {
    const entry = { target, isIntersecting: true, intersectionRatio: 1 };
    this.callback(
      [entry as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
  unobserve() {}
  disconnect() {}
}

const openAll = vi.fn();
const ended = (name: string, failed = false, onNavigate = vi.fn()) => {
  act(() => {
    toastStore.showTurnActivity({
      sessionId: name,
      message: `Shop helper ${failed ? 'failed' : 'finished'}`,
      conversationTitle: name,
      failed,
      openAll,
      onNavigate,
    });
  });
  return onNavigate;
};
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const cards = () =>
  toastStore
    .getHistorySnapshot()
    .filter((item) => !item.dismissed)
    .map(({ message, conversationTitle }) => [message, conversationTitle]);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', OnScreen);
  openAll.mockReset();
  render(
    <ToastProvider>
      <NotificationContainer
        preview={{ mode: 'all', projects: [], perProject: {} }}
      />
    </ToastProvider>,
  );
});
afterEach(() => {
  act(() => {
    toastStore.dismissAll();
    toastStore.clearHistory();
  });
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('a finished chat leaves after five seconds, a failed one after eight', () => {
  ended('Bread order');
  ended('Oven check', true);
  pass(4900);
  expect(cards()).toHaveLength(2);
  pass(200);
  expect(cards()).toEqual([['Shop helper failed', 'Oven check']]);
  pass(3000);
  expect(cards()).toEqual([]);
});

test('chats that finish join one notice, which opens the list of them', () => {
  const first = ended('Bread order');
  ended('Menu');
  ended('Fruit list');
  expect(cards()).toEqual([
    ['3 chats finished', 'Fruit list, Menu, Bread order'],
  ]);
  // The same chat again is still one chat, now the newest.
  ended('Bread order');
  expect(cards()).toEqual([
    ['3 chats finished', 'Bread order, Fruit list, Menu'],
  ]);
  act(() => screen.getByRole('button', { name: 'Open' }).click());
  expect(openAll).toHaveBeenCalledTimes(1);
  expect(first).not.toHaveBeenCalled();
  expect(cards()).toEqual([]);
});

test('each chat that joins starts the time again, up to ten seconds in all', () => {
  ended('One');
  pass(4000);
  ended('Two');
  pass(4000);
  expect(cards()[0][0]).toBe('2 chats finished');
  ended('Three');
  pass(1900);
  expect(cards()[0][0]).toBe('3 chats finished');
  pass(200);
  expect(cards()).toEqual([]);
});

test('a failure is never folded into the line of those that finished', () => {
  ended('One');
  ended('Broken', true);
  ended('Two');
  ended('Also broken', true);
  const [failed, finished] = screen.getAllByTestId('toast-card');
  expect(failed.textContent).toContain('2 chats failed');
  expect(finished.textContent).toContain('2 chats finished');
});

test('a chat that failed after it finished is only told as failed', () => {
  ended('One');
  ended('Two');
  ended('Two', true);
  expect(cards().sort()).toEqual([
    ['Shop helper failed', 'Two'],
    ['Shop helper finished', 'One'],
  ]);
});

test('opening one of them lowers the number, and the last one has its name back', () => {
  ended('One');
  const two = ended('Two');
  ended('Three');
  const seen = (...names: string[]) =>
    act(() => toastStore.settleTurns((id) => names.includes(id)));
  const card = screen.getByTestId('toast-card');
  seen('Three');
  expect(cards()).toEqual([['2 chats finished', 'Two, One']]);
  seen('One');
  expect(cards()).toEqual([['Shop helper finished', 'Two']]);
  // The same card throughout, so nothing leaves and comes back.
  expect(screen.getByTestId('toast-card')).toBe(card);
  act(() => screen.getByRole('button', { name: 'Open' }).click());
  expect(two).toHaveBeenCalledTimes(1);
});

test('it waits while something is open, and its time waits with it', async () => {
  const open = document.createElement('div');
  open.setAttribute('aria-modal', 'true');
  document.body.append(open);
  ended('One');
  // Not even for a moment.
  expect(screen.queryByTestId('toast-card')).toBeNull();
  pass(20_000);
  open.remove();
  // The observer answers in a microtask, the look follows shortly after.
  await act(async () => {});
  pass(200);
  expect(screen.getByTestId('toast-card').textContent).toContain('One');
  pass(5100);
  expect(cards()).toEqual([]);
});

test('what found no room for a minute goes silently, newer news stays', async () => {
  const open = document.createElement('div');
  open.setAttribute('aria-modal', 'true');
  document.body.append(open);
  ended('Old');
  pass(40_000);
  ended('New');
  pass(21_000);
  expect(cards()).toEqual([['Shop helper finished', 'New']]);
  pass(40_000);
  expect(cards()).toEqual([]);
  open.remove();
});

test('it waits while a finger is on the top bar', () => {
  const bar = document.createElement('header');
  bar.className = 'app-toolbar';
  document.body.append(bar);
  ended('One');
  expect(screen.queryByTestId('toast-card')).not.toBeNull();
  act(() => {
    bar.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  });
  ended('Two');
  pass(20_000);
  expect(cards()).toHaveLength(1);
  act(() => {
    document.dispatchEvent(new Event('pointerup'));
  });
  expect(screen.getByText('2 chats finished')).toBeTruthy();
});

test('on a phone the failure comes first and the other one waits its turn', () => {
  ended('One');
  ended('Broken', true);
  const plan = planToasts(
    toastStore.getHistorySnapshot().filter((item) => !item.dismissed),
    true,
    { mode: 'all', projects: [], perProject: {} },
  );
  expect(plan.cards.map(({ message }) => message)).toEqual([
    'Shop helper failed',
  ]);
  expect(plan.group).toEqual([]);
});
