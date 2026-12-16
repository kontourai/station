/** @vitest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { NotificationContainer } from '../components/notifications/NotificationContainer';
import { reviewAppMessage } from '../components/notifications/ToastActivity';
import { ToastProvider, toastStore } from '../contexts/ToastContext';
import { PRESENCE_FALLBACK_MS } from '../hooks/usePresenceList';

vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));
vi.mock('../contexts/ActiveChatsContext', () => ({
  useActiveChatIds: () => [],
}));

// Visibility is browser input. jsdom has no layout; these tests drive the
// same observer notifications the mounted cards receive in a browser.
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
  toastStore.dismissAll();
  toastStore.clearHistory();
  localStorage.clear();
  toastStore.bindScope('station-a');
});
afterEach(() => {
  cleanup();
  toastStore.dismissAll();
  toastStore.clearHistory();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const mount = () =>
  render(
    <ToastProvider stationScope="station-a">
      <NotificationContainer />
    </ToastProvider>,
  );
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

test('overflow waits to become visible before its expiration starts', () => {
  // A desktop shows two cards (toast-stack-layout), so the third waits.
  for (const message of ['Waiting', 'Second', 'First'])
    toastStore.show(message, undefined, 1000);
  advance(30000);
  mount();
  expect(
    // One waiting toast is "1 more notification", in the singular.
    screen.getByRole('button', { name: '1 more notification · View all' }),
  ).toBeTruthy();
  expect(screen.queryByText('Waiting')).toBeNull();
  advance(1000);
  expect(screen.getByText('Waiting')).toBeTruthy();
  advance(999);
  expect(screen.getByText('Waiting')).toBeTruthy();
  advance(1);
  advance(PRESENCE_FALLBACK_MS);
  expect(screen.queryByText('Waiting')).toBeNull();
});

test('hover, focus, open details and a hidden app pause the remaining reading time', () => {
  toastStore.upsert({
    message: 'Read me',
    detail: 'More context',
    duration: 1000,
  });
  mount();
  advance(400);
  const card = screen.getByTestId('toast-card');
  fireEvent.mouseEnter(card);
  advance(5000);
  fireEvent.focus(screen.getByRole('button', { name: 'Dismiss notification' }));
  fireEvent.mouseLeave(card);
  advance(5000);
  const details = screen.getByText('More context').closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  fireEvent.blur(screen.getByRole('button', { name: 'Dismiss notification' }), {
    relatedTarget: document.body,
  });
  advance(5000);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  details.open = false;
  fireEvent(details, new Event('toggle'));
  advance(5000);
  expect(screen.getByText('Read me')).toBeTruthy();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  fireEvent(document, new Event('visibilitychange'));
  advance(599);
  expect(screen.getByText('Read me')).toBeTruthy();
  advance(1);
  advance(PRESENCE_FALLBACK_MS);
  expect(screen.queryByText('Read me')).toBeNull();
});

test('async actions are pending once, survive failure and retry with adequate reading time', async () => {
  let reject: (reason: Error) => void = () => {
    throw new Error('Action was not started');
  };
  const retry = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, no) => {
          reject = no;
        }),
    )
    .mockResolvedValueOnce(undefined);
  toastStore.upsert({
    message: 'Reconnect',
    duration: 1000,
    actions: [{ label: 'Retry', onClick: retry }],
  });
  mount();
  advance(6000);
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  const pending = screen.getByRole('button', {
    name: 'Working…',
  }) as HTMLButtonElement;
  expect(pending.disabled).toBe(true);
  fireEvent.click(pending);
  expect(retry).toHaveBeenCalledTimes(1);
  advance(30000);
  await act(async () => reject(new Error('secret-provider-token')));
  expect(screen.getByRole('alert').textContent).toBe(
    'Action failed. Try again.',
  );
  expect(screen.queryByText(/secret-provider/)).toBeNull();
  advance(30000);
  expect(screen.getByText('Reconnect')).toBeTruthy();
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'Retry' })),
  );
  expect(retry).toHaveBeenCalledTimes(2);
  advance(PRESENCE_FALLBACK_MS);
  expect(screen.queryByText('Reconnect')).toBeNull();
});

test('operation updates and explicit groups replace actions; old completions cannot dismiss a newer revision', async () => {
  let finish: () => void = () => {
    throw new Error('Action was not started');
  };
  const old = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const latest = vi.fn();
  const id = toastStore.upsert({
    id: 'sync',
    message: 'Syncing',
    duration: 0,
    actions: [{ label: 'Old action', onClick: old }],
  });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Old action' }));
  act(() =>
    toastStore.update(id, {
      message: 'Sync needs retry',
      actions: [{ label: 'New action', onClick: latest }],
    }),
  );
  await act(async () => finish());
  expect(screen.getByText('Sync needs retry')).toBeTruthy();
  expect(screen.queryByText('Old action')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'New action' }));
  expect(latest).toHaveBeenCalledOnce();
  const stale = vi.fn();
  act(() => {
    toastStore.upsert({
      dedupeKey: 'reconnect',
      message: 'Offline',
      actions: [{ label: 'Retry stale', onClick: stale }],
    });
    toastStore.upsert({
      dedupeKey: 'reconnect',
      message: 'Offline',
      actions: [{ label: 'Retry current', onClick: latest }],
    });
  });
  // The repeat is the compact "×2", named in words for assistive tech.
  expect(screen.getByRole('img', { name: 'repeated 2 times' })).toBeTruthy();
  expect(screen.queryByText('Retry stale')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry current' }));
  expect(stale).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledTimes(2);
});

test('recall persists only bounded safe text, scoped to its Station, with no replayable actions', () => {
  toastStore.upsert({ message: 'Private transient diagnostic', duration: 0 });
  mount();
  expect(localStorage.length).toBe(0);
  const action = vi.fn();
  for (let index = 0; index < 55; index++)
    toastStore.upsert({
      message: `raw secret ${index}`,
      recallText: `Safe summary ${index} ${'x'.repeat(600)}`,
      duration: 0,
      detail: 'sensitive diagnostic',
      sessionId: 'private-thread',
      actions: [{ label: 'Do not save', onClick: action }],
    });
  const saved = localStorage.getItem('station:toast-recall:v1:station-a')!;
  expect(saved).not.toMatch(
    /raw secret|sensitive diagnostic|private-thread|Do not save|onClick/,
  );
  const entries = JSON.parse(saved) as Array<{ message: string }>;
  expect(entries).toHaveLength(50);
  expect(entries.every((entry) => entry.message.length <= 500)).toBe(true);
  toastStore.bindScope('station-b');
  expect(toastStore.getHistorySnapshot()).toHaveLength(0);
  expect(
    toastStore.upsert({
      message: 'Late Station A result',
      stationScope: 'station-a',
    }),
  ).toBe('');
  toastStore.bindScope('station-a');
  expect(toastStore.getSnapshot()).toHaveLength(0);
  expect(toastStore.getHistorySnapshot()).toHaveLength(50);
  expect(
    toastStore
      .getHistorySnapshot()
      .every(
        (entry) =>
          entry.dismissed &&
          !entry.actions &&
          !entry.metadata &&
          !entry.sessionId,
      ),
  ).toBe(true);
  toastStore.runAction(toastStore.getHistorySnapshot()[0]!.id, 0);
  expect(action).not.toHaveBeenCalled();
  toastStore.clearRecentMessages();
  expect(
    JSON.parse(localStorage.getItem('station:toast-recall:v1:station-a')!),
  ).toEqual([]);
});

test('approval requests remain durable under transient traffic and clear by request identity', () => {
  toastStore.showToolApproval({
    sessionId: 'chat-a',
    requestId: 'request-a',
    toolName: 'Bash',
    agentName: 'Agent',
    actions: [],
  });
  for (let index = 0; index < 110; index++) toastStore.show(`notice ${index}`);
  mount();
  advance(60000);
  expect(
    screen.getByRole('button', { name: '1 pending approval' }),
  ).toBeTruthy();
  act(() => toastStore.dismissApprovalRequest('chat-a', 'request-a'));
  expect(
    screen.queryByRole('button', { name: '1 pending approval' }),
  ).toBeNull();
});

test('keyboard activation of a nested action cannot navigate the card behind it', async () => {
  const navigate = vi.fn();
  toastStore.showTurnActivity({
    sessionId: 'background-chat',
    message: 'Needs attention',
    conversationTitle: 'Background work',
    failed: true,
    onNavigate: navigate,
  });
  mount();
  const open = screen.getByRole('button', { name: 'Open' });
  fireEvent.keyDown(open, { key: 'Enter' });
  expect(navigate).not.toHaveBeenCalled();
  fireEvent.click(open);
  expect(navigate).toHaveBeenCalledTimes(1);
  advance(PRESENCE_FALLBACK_MS);
  expect(screen.queryByText('Needs attention')).toBeNull();
});

test.each(['hover', 'focus', 'details'] as const)(
  'a card demoted while paused by %s resumes its remaining time when remounted',
  (reason) => {
    toastStore.upsert({
      message: 'Read after promotion',
      detail: 'More context',
      duration: 1000,
    });
    mount();
    advance(400);
    const card = screen.getByTestId('toast-card');
    if (reason === 'hover') fireEvent.mouseEnter(card);
    if (reason === 'focus')
      fireEvent.focus(
        screen.getByRole('button', { name: 'Dismiss notification' }),
      );
    if (reason === 'details') {
      const details = screen.getByText('More context').closest('details')!;
      details.open = true;
      fireEvent(details, new Event('toggle'));
    }
    const newer: string[] = [];
    act(() => {
      for (const message of ['New first', 'New second', 'New third']) {
        newer.push(toastStore.show(message, undefined, 0));
      }
    });
    expect(screen.queryByText('Read after promotion')).toBeNull();
    advance(30000);
    act(() => {
      for (const id of newer) toastStore.dismiss(id);
    });
    expect(screen.getByText('Read after promotion')).toBeTruthy();
    expect(screen.getByText('More context').closest('details')!.open).toBe(
      false,
    );
    advance(599);
    expect(screen.getByText('Read after promotion')).toBeTruthy();
    advance(1);
    advance(PRESENCE_FALLBACK_MS);
    expect(screen.queryByText('Read after promotion')).toBeNull();
  },
);

const preview = (mode: 'all' | 'important' | 'quiet' = 'all') =>
  render(
    <ToastProvider stationScope="station-a">
      <NotificationContainer
        preview={{ mode, animations: false, projects: [], perProject: {} }}
      />
    </ToastProvider>,
  );

test('a burst becomes one reviewable group without displacing a failure or replaying stale cards', () => {
  const retry = vi.fn();
  toastStore.upsert({
    message: 'Upload paused',
    tone: 'error',
    actions: [{ label: 'Retry', onClick: retry }],
  });
  for (let i = 1; i <= 8; i++)
    toastStore.show(
      `Done ${i}`,
      undefined,
      5000,
      undefined,
      undefined,
      'success',
    );
  preview();
  expect(screen.getAllByTestId('toast-card')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Review 8 updates' }));
  const group = screen.getByRole('dialog');
  expect(group.textContent).toContain('Done 1');
  expect(group.textContent).toContain('Done 8');
  expect(group.textContent).not.toContain('Upload paused');
  fireEvent.click(screen.getByRole('button', { name: 'Close updates' }));
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss updates' }));
  expect(screen.queryByText('Done 1')).toBeNull();
  advance(500);
  act(() => {
    toastStore.show('Done 1', undefined, 5000, undefined, undefined, 'success');
  });
  expect(toastStore.getHistorySnapshot()[0]).toMatchObject({
    message: 'Done 1',
    occurrences: 2,
    timestamp: Date.now(),
  });
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(retry).toHaveBeenCalledOnce();
});

test('a card opens details without running its command, and a destination opens once', () => {
  const remove = vi.fn();
  const open = vi.fn();
  toastStore.upsert({
    message: 'Draft ready',
    actions: [{ label: 'Delete', onClick: remove }],
  });
  toastStore.upsert({
    message: 'Thread ready',
    actions: [{ label: 'Open', opensDestination: true, onClick: open }],
  });
  preview();
  fireEvent.click(screen.getByRole('button', { name: 'Open Thread ready' }));
  expect(open).toHaveBeenCalledOnce();
  fireEvent.click(
    screen.getByRole('button', { name: 'Details for Draft ready' }),
  );
  expect(screen.getByRole('dialog').textContent).toContain('Draft ready');
  expect(remove).not.toHaveBeenCalled();
});

test('Important only keeps failures and requests, while Project Off also quiets failures', () => {
  for (const [projectId, urgency] of [
    ['muted', 'failed'],
    ['active', 'attention'],
    ['active', 'done'],
  ]) {
    toastStore.show(`${projectId} ${urgency}`, undefined, 5000, undefined, {
      envelope: {
        v: 1,
        source: { kind: 'system', subsystem: 'build', projectId },
        audience: { kind: 'owner' },
        urgency,
        interrupt: 'default',
      },
    });
  }
  toastStore.showTurnActivity({
    sessionId: 'other',
    conversationTitle: 'Review',
    message: 'Turn stopped',
    failed: true,
    onNavigate: vi.fn(),
  });
  render(
    <ToastProvider stationScope="station-a">
      <NotificationContainer
        preview={{
          mode: 'important',
          animations: false,
          projects: [{ id: 'active', name: 'Ship it', slug: 'release' }],
          perProject: { muted: 'off' },
        }}
      />
    </ToastProvider>,
  );
  expect(screen.getByText('Turn stopped')).toBeTruthy();
  expect(screen.getByText('active attention')).toBeTruthy();
  expect(screen.getByText('Ship it')).toBeTruthy();
  expect(screen.queryByText('muted failed')).toBeNull();
  expect(screen.queryByText('active done')).toBeNull();
  expect(
    toastStore
      .getHistorySnapshot()
      .filter((item) => item.presentation === 'quiet'),
  ).toHaveLength(2);
});

test('Quiet retains actions in memory, leaves approval decisions explicit and drops callbacks on a Station change', () => {
  const approve = vi.fn();
  const retry = vi.fn();
  toastStore.showToolApproval({
    sessionId: 'a',
    agentName: 'Alex',
    toolName: 'Read',
    actions: [{ label: 'Allow', onClick: approve }],
  });
  const id = toastStore.upsert({
    message: 'Sync failed',
    tone: 'error',
    actions: [{ label: 'Retry', onClick: retry }],
  });
  preview('quiet');
  expect(screen.queryByText('Sync failed')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '1 pending approval' }));
  expect(screen.getByRole('button', { name: 'Allow' })).toBeTruthy();
  expect(approve).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: 'Escape' });
  act(() => reviewAppMessage(id));
  expect(screen.getByRole('dialog').textContent).toContain('Sync failed');
  const action = screen.getByRole('button', { name: 'Retry' });
  act(() => toastStore.bindScope('station-b'));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(action);
  expect(retry).not.toHaveBeenCalled();
});

test('review holds the selected group steady while later messages join the summary, and the group settles without a replay', () => {
  for (const text of ['One', 'Two', 'Three']) toastStore.show(text);
  preview();
  fireEvent.click(screen.getByRole('button', { name: 'Review 3 updates' }));
  act(() => {
    toastStore.show('Four');
  });
  advance(12000);
  expect(screen.getByRole('dialog').textContent).not.toContain('Four');
  fireEvent.click(screen.getByRole('button', { name: 'Close updates' }));
  const summary = screen.getByRole('button', { name: 'Review 4 updates' });
  fireEvent.blur(summary, { relatedTarget: document.body });
  advance(8000);
  expect(screen.queryByRole('button', { name: 'Review 4 updates' })).toBeNull();
  expect(screen.queryByTestId('toast-card')).toBeNull();
  expect(
    toastStore
      .getHistorySnapshot()
      .filter((item) => item.presentation === 'quiet'),
  ).toHaveLength(4);
});

test('a minimized Undo that fails can be dismissed', async () => {
  toastStore.upsert({
    message: 'Snoozed',
    undo: true,
    actions: [
      {
        label: 'Undo',
        onClick: async () => {
          throw new Error('offline');
        },
      },
    ],
  });
  preview('quiet');
  fireEvent.click(screen.getByRole('button', { name: 'Minimize undo notice' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  });
  expect(screen.getByRole('alert').textContent).toContain('Try again');
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
  advance(PRESENCE_FALLBACK_MS);
  expect(screen.queryByText('Snoozed')).toBeNull();
});

test('agent preferences override Project delivery and the Station default', () => {
  for (const agent of ['builder', 'reviewer', 'writer']) {
    toastStore.show(agent, undefined, 5000, undefined, {
      envelope: {
        v: 1,
        source: {
          kind: 'agent',
          agent,
          sessionId: agent,
          assurance: 'bound',
          projectId: 'a',
        },
        audience: { kind: 'owner' },
        urgency: 'attention',
        interrupt: 'default',
      },
    });
  }
  render(
    <ToastProvider stationScope="station-a">
      <NotificationContainer
        preview={{
          mode: 'all',
          animations: false,
          projects: [],
          agentNotifications: 'all',
          perProject: { a: 'off' },
          perAgent: { builder: 'all', reviewer: 'off' },
        }}
      />
    </ToastProvider>,
  );
  expect(screen.getByText('builder')).toBeTruthy();
  expect(screen.queryByText('reviewer')).toBeNull();
  expect(screen.queryByText('writer')).toBeNull();
});
