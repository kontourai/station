// @vitest-environment jsdom
/**
 * Mark done on a chat a restart cut off: the bell's entry goes with the row,
 * and not before Undo is gone.
 */
import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { toastStore } from '../../../contexts/ToastContext';
import { readInboxDismissals } from '../../../utils/inbox-dismissal-store';
import type { HomeWorkItem } from '../../../views/home/home-view-model';
import {
  resetUndoableActionsForTest,
  undoLatestAction,
} from '../../undo/undoable-actions';
import { useInboxDismissActions } from '../inbox-dismissals';
import { useCutOffDone } from '../useCutOffDone';

const station = vi.hoisted(() => ({
  items: [] as unknown[],
  save: vi.fn(),
  authority: {
    apiBase: 'http://localhost',
    authorityKey: 'me',
    isCurrent: () => true,
  },
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: station.authority.apiBase }),
}));
vi.mock('../../../hooks/useScopedAttention', () => ({
  useScopedAttention: () => ({ attention: { items: station.items } }),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  completeInboxUpdate: station.save,
}));

const at = '2026-12-27T20:00:00.000Z';
const entry = (chat: string, interrupted = true): AttentionItem => ({
  id: `needs_input:${chat}-session`,
  kind: 'needs_input',
  title: 'Ferry times',
  createdAt: at,
  updatedAt: at,
  sessionId: `${chat}-session`,
  openHref: '/',
  source: { threadId: `${chat}-session` },
  ...(interrupted ? { interrupted: { conversationId: chat } } : {}),
});
const chat = (id: string): HomeWorkItem => ({
  id,
  conversationId: id,
  orchestrationThreadId: `${id}-session`,
  kind: 'orchestration',
  kindLabel: 'Conversation',
  title: id,
  projectLabel: 'Island guide',
  agentLabel: 'Scout',
  modelLabel: 'Model not reported',
  lifecycleLabel: 'Needs attention',
  updatedAt: Date.parse(at),
});
const ferry = chat('ferry');
const museum = chat('museum');

const mount = () => {
  const client = new QueryClient();
  return renderHook(
    () => {
      const cutOff = useCutOffDone(station.authority);
      const actions = useInboxDismissActions(
        [ferry, museum],
        undefined,
        cutOff,
      );
      return { cutOff, actions };
    },
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  ).result;
};
const says = () => toastStore.getSnapshot().map(({ message }) => message);
const putAway = () => Object.keys(readInboxDismissals()).length;
/** The notice leaves the screen, so Undo is gone. */
const undoGone = () =>
  act(async () => {
    for (const { id } of toastStore.getSnapshot()) toastStore.dismiss(id);
  });

beforeEach(() => {
  localStorage.clear();
  toastStore.clear();
  resetUndoableActionsForTest();
  station.items = [entry('ferry'), entry('museum')];
  station.save.mockReset().mockResolvedValue(true);
});
afterEach(() => toastStore.clear());

test('the bell’s entry and the row go together, once Undo is gone', async () => {
  const list = mount();
  act(() => list.current.actions.dismiss(ferry));
  expect(says()).toEqual(['Marking done…']);
  expect(station.save).not.toHaveBeenCalled();
  expect(putAway()).toBe(0);

  await undoGone();
  expect(station.save).toHaveBeenCalledTimes(1);
  expect(station.save.mock.calls[0][0]).toEqual({
    kind: 'attention',
    id: 'needs_input:ferry-session',
    version: at,
  });
  expect(putAway()).toBe(1);
  expect(says()).toEqual(['Marked done']);
});

test('Undo leaves both as they were', async () => {
  const list = mount();
  act(() => list.current.actions.dismiss(ferry));
  act(() => {
    expect(undoLatestAction()).toBe(true);
  });
  await undoGone();
  expect(station.save).not.toHaveBeenCalled();
  expect(putAway()).toBe(0);
});

test('a refused save says so, and the row stays', async () => {
  station.save.mockRejectedValue(new Error('Station is busy.'));
  const list = mount();
  act(() => list.current.actions.dismiss(ferry));
  await undoGone();
  expect(says()).toEqual(["Couldn't mark it done."]);
  expect(putAway()).toBe(0);
});

test('several chosen at once are one notice', async () => {
  const list = mount();
  act(() => list.current.cutOff.done([ferry, museum]));
  expect(says()).toEqual(['Marking 2 updates done…']);
  await undoGone();
  expect(station.save).toHaveBeenCalledTimes(2);
  expect(putAway()).toBe(2);
});

test.each([{ acknowledgedAt: at }, { snoozedUntil: '2999-01-01T00:00:00Z' }])(
  'an entry the bell no longer lists (%o) leaves the row its ordinary Mark done',
  (dealtWith) => {
    station.items = [{ ...entry('ferry'), ...dealtWith }];
    const list = mount();
    expect(list.current.cutOff.is(ferry)).toBe(false);
    act(() => list.current.actions.dismiss(ferry));
    expect(putAway()).toBe(1);
    expect(station.save).not.toHaveBeenCalled();
  },
);

test('a question is not marked done this way, nor a chat on another Station', () => {
  station.items = [entry('ferry', false), entry('museum')];
  const list = mount();
  expect(list.current.cutOff.is(ferry)).toBe(false);
  expect(list.current.cutOff.is(museum)).toBe(true);
  expect(
    list.current.cutOff.is({ ...museum, environmentId: 'elsewhere' }),
  ).toBe(false);
});
