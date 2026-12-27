/** @vitest-environment jsdom */
/**
 * #4688 — the General Undo primitive, driven through the real toast card and
 * the real shortcut registry. The deferred write is a spy standing in for the
 * server, so "committed" and "never committed" are observations of the write
 * itself, not of local state.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { UndoneRow } from '../components/needs/UndoneRow';
import { NotificationContainer } from '../components/notifications/NotificationContainer';
import { UndoableActionShortcut } from '../components/undo/UndoableActionShortcut';
import {
  offerUndoableAction,
  pendingUndoKeys,
  resetUndoableActionsForTest,
  UNDO_WINDOW_MS,
  type UndoableAction,
  undoPendingAction,
} from '../components/undo/undoable-actions';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { ToastProvider, toastStore } from '../contexts/ToastContext';
import { PRESENCE_FALLBACK_MS } from '../hooks/usePresenceList';

vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));
vi.mock('../contexts/ActiveChatsContext', () => ({
  useActiveChatIds: () => [],
}));

class VisibleObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = '0px';
  readonly scrollMargin = '0px';
  readonly thresholds = [0, 0.95, 1];
  takeRecords() {
    return [];
  }
  unobserve() {}
  constructor(private callback: IntersectionObserverCallback) {}
  observe(target: Element) {
    this.callback(
      [
        {
          target,
          isIntersecting: true,
          intersectionRatio: 1,
        } as IntersectionObserverEntry,
      ],
      this,
    );
  }
  disconnect() {}
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', VisibleObserver);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  resetUndoableActionsForTest();
  toastStore.dismissAll();
  toastStore.clearHistory();
  localStorage.clear();
  toastStore.bindScope('station-a');
});
afterEach(() => {
  cleanup();
  resetUndoableActionsForTest();
  toastStore.dismissAll();
  toastStore.clearHistory();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const mount = () =>
  render(
    <ToastProvider stationScope="station-a">
      <KeyboardShortcutsProvider>
        <UndoableActionShortcut>
          <input aria-label="Notes" />
          <button type="button">Elsewhere</button>
        </UndoableActionShortcut>
      </KeyboardShortcutsProvider>
      <NotificationContainer />
    </ToastProvider>,
  );
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const flush = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

function offer(overrides: Partial<UndoableAction> = {}) {
  const commit = vi.fn(async () => undefined);
  const onUndo = vi.fn();
  act(() =>
    offerUndoableAction({
      key: 'record:a',
      pendingMessage: 'Deleting Alpha…',
      message: 'Deleted Alpha',
      restoredMessage: 'Kept Alpha',
      failureMessage: 'Alpha was not deleted.',
      commit,
      onUndo,
      ...overrides,
    }),
  );
  return { commit, onUndo };
}

test.each([true, false])(
  'Quiet keeps minimized Undo available for the remaining window (undo=%s)',
  async (cancel) => {
    render(
      <ToastProvider stationScope="station-a">
        <NotificationContainer
          preview={{
            mode: 'quiet',
            projects: [],
            perProject: {},
          }}
        />
      </ToastProvider>,
    );
    const { commit, onUndo } = offer();
    advance(2000);
    fireEvent.click(
      screen.getByRole('button', { name: 'Minimize undo notice' }),
    );
    advance(UNDO_WINDOW_MS - 2001);
    expect(commit).not.toHaveBeenCalled();
    const undo = screen.getByRole('button', { name: 'Undo' });
    if (cancel) fireEvent.click(undo);
    advance(1);
    await flush();
    expect(onUndo).toHaveBeenCalledTimes(cancel ? 1 : 0);
    expect(commit).toHaveBeenCalledTimes(cancel ? 0 : 1);
  },
);

test('the write waits for the window, then commits once when it expires', async () => {
  mount();
  const { commit } = offer();
  // Nothing is deleted yet, and the notice must not say so.
  expect(screen.getByText('Deleting Alpha…')).toBeTruthy();
  expect(screen.queryByText('Deleted Alpha')).toBeNull();
  expect(pendingUndoKeys().has('record:a')).toBe(true);
  advance(UNDO_WINDOW_MS - 1);
  expect(commit).not.toHaveBeenCalled();
  advance(1);
  await flush();
  expect(commit).toHaveBeenCalledTimes(1);
  expect(pendingUndoKeys().has('record:a')).toBe(false);
  expect(screen.getByText('Deleted Alpha')).toBeTruthy();
  advance(PRESENCE_FALLBACK_MS);
  expect(screen.queryByText('Deleting Alpha…')).toBeNull();
});

test('Undo cancels the write, restores the record and announces it', async () => {
  mount();
  const { commit, onUndo } = offer();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(onUndo).toHaveBeenCalledTimes(1);
  expect(pendingUndoKeys().has('record:a')).toBe(false);
  // The container is the polite live region the restore is announced in.
  const live = document.querySelector('[aria-live="polite"]');
  expect(live?.textContent).toContain('Kept Alpha');
  advance(UNDO_WINDOW_MS * 3);
  await flush();
  expect(commit).not.toHaveBeenCalled();
});

test('a second control undoes the same entry as the notice: one entry, one write, the notice closes', async () => {
  mount();
  const { commit, onUndo } = offer();
  act(() => undoPendingAction('record:a'));
  expect(onUndo).toHaveBeenCalledTimes(1);
  expect(pendingUndoKeys().has('record:a')).toBe(false);
  advance(PRESENCE_FALLBACK_MS);
  expect(screen.queryByText('Deleted Alpha')).toBeNull();
  // The notice's own Undo is gone with it, so the entry cannot be undone twice
  // and the closed notice does not commit what was undone.
  act(() => undoPendingAction('record:a'));
  expect(onUndo).toHaveBeenCalledTimes(1);
  advance(UNDO_WINDOW_MS * 3);
  await flush();
  expect(commit).not.toHaveBeenCalled();
});

test('undoing by key once the write started does nothing', async () => {
  mount();
  const { commit, onUndo } = offer();
  advance(UNDO_WINDOW_MS);
  await flush();
  expect(commit).toHaveBeenCalledTimes(1);
  act(() => undoPendingAction('record:a'));
  expect(onUndo).not.toHaveBeenCalled();
});

test('closing the notice commits rather than discarding the action', async () => {
  mount();
  const { commit } = offer();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
  await flush();
  expect(commit).toHaveBeenCalledTimes(1);
});

test('a row that offers the same Undo holds the window open too, and lets go when it leaves', async () => {
  mount();
  const row = render(
    <ul>
      <UndoneRow of="finished-row" phase="pending" undoKeys={['record:a']} />
    </ul>,
  );
  const { commit } = offer();
  const item = within(row.container).getByRole('listitem');
  advance(UNDO_WINDOW_MS - 1);
  // Undo can't leave under the pointer, however long the click takes.
  fireEvent.mouseEnter(item);
  advance(UNDO_WINDOW_MS * 3);
  await flush();
  expect(commit).not.toHaveBeenCalled();
  // The keyboard alone holds it too, also when the mouse goes.
  act(() => within(item).getByRole('button', { name: 'Undo' }).focus());
  fireEvent.mouseLeave(item);
  advance(UNDO_WINDOW_MS * 3);
  await flush();
  expect(commit).not.toHaveBeenCalled();
  // The panel closes with the keyboard still on the row.
  row.unmount();
  advance(1);
  await flush();
  expect(commit).toHaveBeenCalledTimes(1);
});

test('hover and focus hold the window open (WCAG 2.2.1)', async () => {
  mount();
  const { commit } = offer();
  const card = screen.getByTestId('toast-card');
  fireEvent.mouseEnter(card);
  advance(UNDO_WINDOW_MS * 5);
  expect(commit).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
  fireEvent.mouseLeave(card);
  act(() => screen.getByRole('button', { name: 'Undo' }).focus());
  advance(UNDO_WINDOW_MS * 5);
  expect(commit).not.toHaveBeenCalled();
  act(() => screen.getByRole('button', { name: 'Elsewhere' }).focus());
  advance(UNDO_WINDOW_MS);
  await flush();
  expect(commit).toHaveBeenCalledTimes(1);
});

test('an Undo that is no longer valid says why and leaves the write pending', async () => {
  mount();
  const { commit, onUndo } = offer({
    undoUnavailableReason: () => 'Alpha was changed on another device.',
  });
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(screen.getByRole('alert').textContent).toBe(
    'Alpha was changed on another device.',
  );
  expect(onUndo).not.toHaveBeenCalled();
  expect(pendingUndoKeys().has('record:a')).toBe(true);
  expect(commit).not.toHaveBeenCalled();
});

test('a failed write is shown and the record is released back', async () => {
  mount();
  offer({
    commit: vi.fn(async () => {
      throw new Error('Board storage is unavailable');
    }),
  });
  advance(UNDO_WINDOW_MS);
  await flush();
  expect(pendingUndoKeys().has('record:a')).toBe(false);
  expect(screen.getByText('Alpha was not deleted.')).toBeTruthy();
  // Error toasts do not expire on their own.
  advance(UNDO_WINDOW_MS * 5);
  expect(screen.getByText('Alpha was not deleted.')).toBeTruthy();
});

test.each(['saved', 'refused'])(
  'an action’s result shows where it was started (%s)',
  async (result) => {
    mount();
    let current = true;
    let finish!: () => void;
    const commit = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = () => {
            if (result === 'saved') resolve();
            else reject(new Error('Unavailable'));
          };
        }),
    );
    offer({ commit, isCurrent: () => current });
    advance(UNDO_WINDOW_MS);
    expect(commit).toHaveBeenCalledOnce();
    expect(screen.queryByText('Deleted Alpha')).toBeNull();
    act(() => {
      current = false;
      toastStore.bindScope('station-b');
    });
    finish();
    await flush();
    expect(toastStore.getHistorySnapshot()).toEqual([]);
    expect(toastStore.getSnapshot()).toEqual([]);
  },
);

test('a Station change drops the pending write instead of sending it there', async () => {
  mount();
  const { commit } = offer();
  act(() => toastStore.bindScope('station-b'));
  advance(UNDO_WINDOW_MS * 2);
  await flush();
  expect(commit).not.toHaveBeenCalled();
  expect(pendingUndoKeys().has('record:a')).toBe(false);
});

test('an authority that is no longer current drops the write', async () => {
  mount();
  const { commit } = offer({ isCurrent: () => false });
  advance(UNDO_WINDOW_MS);
  await flush();
  expect(commit).not.toHaveBeenCalled();
});

test('Mod+Z undoes the most recent action, but never inside a text field', async () => {
  mount();
  const first = offer({ key: 'record:a' });
  const second = offer({ key: 'record:b', message: 'Deleted Beta' });
  const input = screen.getByRole('textbox', { name: 'Notes' });
  act(() => input.focus());
  const inField = fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
  // Not prevented: the field keeps its own native Undo.
  expect(inField).toBe(true);
  expect(second.onUndo).not.toHaveBeenCalled();
  expect(pendingUndoKeys().size).toBe(2);

  act(() => screen.getByRole('button', { name: 'Elsewhere' }).focus());
  fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
  expect(second.onUndo).toHaveBeenCalledTimes(1);
  expect(first.onUndo).not.toHaveBeenCalled();
  expect([...pendingUndoKeys()]).toEqual(['record:a']);

  fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
  expect(first.onUndo).toHaveBeenCalledTimes(1);
  advance(UNDO_WINDOW_MS * 2);
  await flush();
  expect(first.commit).not.toHaveBeenCalled();
  expect(second.commit).not.toHaveBeenCalled();
});

test('Mod+Z with nothing to undo is left to the browser', () => {
  mount();
  act(() => screen.getByRole('button', { name: 'Elsewhere' }).focus());
  expect(fireEvent.keyDown(window, { key: 'z', ctrlKey: true })).toBe(true);
});
