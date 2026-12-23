// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { createRef } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { SurfaceIntentRecord } from '../../../contexts/RegionModelContext';
import {
  type ChildWorkSessionSource,
  threadInChat,
  uniqueChatKey,
} from '../../../workspace-panes/agents/childWorkSelectors';
import {
  useChatDockOverlays,
  type WorkingParent,
} from '../useChatDockOverlays';

const offered = vi.hoisted(() => ({
  intent: undefined as SurfaceIntentRecord | undefined,
  consume: vi.fn(),
}));
vi.mock('../../../contexts/RegionModelContext', () => ({
  useRegionModelOptional: () => ({
    surfaceIntents: { chat: offered.intent },
    consumeSurfaceIntent: offered.consume,
  }),
}));
vi.mock('../../../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => ({ inboxOpen: false }),
}));
// The working chat, answering membership as `threadInChat` would: its own
// ids and an earlier session of its conversation.
const host = {
  id: 'working-tab',
  owns: (threadId: string | undefined) =>
    threadId !== undefined &&
    [
      'working-tab',
      'parent-conversation',
      'parent-session',
      'earlier-session',
    ].includes(threadId),
};
function mount(hostSession: typeof host | null = host) {
  const hostSessionRef = { current: hostSession };
  const args = {
    isMobile: false,
    composerMenuTriggerRef: createRef<HTMLButtonElement>(),
    setDeviceSetting: vi.fn(),
    setShowNewChatModalState: vi.fn(),
    hasConversationIntent: true,
    onReaderIntent: vi.fn(),
    hostSessionRef,
  };
  return renderHook(() => useChatDockOverlays(args));
}
beforeEach(() => {
  offered.intent = undefined;
  offered.consume.mockReset();
});
test('a child request reuses the bound working parent instead of replacing its draft with a record reader', () => {
  offered.intent = {
    session: 'parent-session',
    childId: 'engine-child',
    token: 1,
  };
  const { result } = mount();
  expect(result.current.importedSessionId).toBeNull();
  expect(result.current.readerSurfaceIntent).toMatchObject({
    workingSessionId: 'working-tab',
    childId: 'engine-child',
  });
  act(() => result.current.consumeChildIntent(1));
  expect(result.current.readerSurfaceIntent?.childId).toBeUndefined();
});
test('a delegated session uses the same parent admission without treating its session id as an engine child id', () => {
  offered.intent = {
    session: 'parent-session',
    childSessionId: 'delegate-session',
    token: 2,
  };
  const { result } = mount();
  expect(result.current.importedSessionId).toBeNull();
  expect(result.current.readerSurfaceIntent).toMatchObject({
    workingSessionId: 'working-tab',
    childSessionId: 'delegate-session',
  });
});
test('unknown or foreign parent authority falls back to the record reader', () => {
  offered.intent = {
    session: 'parent-session',
    childId: 'engine-child',
    token: 3,
  };
  const { result } = mount(null);
  expect(result.current.importedSessionId).toBe('parent-session');
  expect(result.current.readerSurfaceIntent?.workingSessionId).toBeUndefined();
});
test('exact message anchors retain the recorded-message reader even for the active parent', () => {
  offered.intent = {
    session: 'parent-session',
    messageAnchor: { direction: 'received', requestKey: 'request' },
    token: 4,
  };
  const { result } = mount();
  expect(result.current.importedSessionId).toBe('parent-session');
  expect(result.current.readerSurfaceIntent?.messageAnchor?.requestKey).toBe(
    'request',
  );
});
test('consuming an older child request cannot clear a later request', () => {
  offered.intent = { session: 'parent-session', childId: 'first', token: 5 };
  const { result, rerender } = mount();
  offered.intent = {
    session: 'parent-session',
    childSessionId: 'later',
    token: 6,
  };
  rerender();
  act(() => result.current.consumeChildIntent(5));
  expect(result.current.readerSurfaceIntent?.childSessionId).toBe('later');
  act(() => result.current.onOpenInboxSession('parent-session'));
  expect(result.current.readerSurfaceIntent).toBeUndefined();
});
test('a child reported by an earlier session of the working conversation opens over the working chat, not a record of that session', () => {
  offered.intent = {
    session: 'earlier-session',
    childId: 'engine-child',
    token: 6,
  };
  const { result } = mount();
  expect(result.current.importedSessionId).toBeNull();
  expect(result.current.readerSurfaceIntent?.workingSessionId).toBe(
    'working-tab',
  );
});

/** The session list, absent until its read settles. */
type LoadingList = { sessions?: ChildWorkSessionSource[] };
/**
 * The hook as the dock drives it on a cold load: the working chat is bound,
 * membership is the real `threadInChat` over the session list, and that list
 * is `undefined` until its read settles (a failed read settles as no rows).
 */
function mountWhileListLoads({
  bound = true,
  chats = {
    'working-tab': {
      conversationId: 'parent-conversation',
      currentSessionId: 'parent-session',
    },
  },
}: {
  bound?: boolean;
  chats?: Parameters<typeof uniqueChatKey>[0];
} = {}) {
  offered.consume.mockImplementation((_surface: string, token: number) => {
    if (offered.intent?.token === token) offered.intent = undefined;
  });
  const hostSessionRef = { current: null as WorkingParent | null };
  const heldChildIntentRef = { current: null as (() => void) | null };
  // The dock's own reader-choice callback drops a held child request.
  const onReaderIntent = vi.fn(() => heldChildIntentRef.current?.());
  const args = {
    isMobile: false,
    composerMenuTriggerRef: createRef<HTMLButtonElement>(),
    setDeviceSetting: vi.fn(),
    setShowNewChatModalState: vi.fn(),
    hasConversationIntent: true,
    onReaderIntent,
    hostSessionRef,
    heldChildIntentRef,
  };
  const view = renderHook(
    ({ sessions }: LoadingList) => {
      hostSessionRef.current = bound
        ? {
            id: 'working-tab',
            owns: threadInChat(
              {
                sessions: sessions ?? [],
                chatKeyFor: (threadId) => uniqueChatKey(chats, threadId),
              },
              'working-tab',
            ),
          }
        : null;
      return useChatDockOverlays({
        ...args,
        chatMembershipPending: sessions === undefined,
      });
    },
    { initialProps: {} as LoadingList },
  );
  return { ...view, onReaderIntent };
}
const earlierSession: ChildWorkSessionSource = {
  threadId: 'earlier-session',
  conversationId: 'parent-conversation',
};
const earlierChild = (token: number): SurfaceIntentRecord => ({
  session: 'earlier-session',
  childId: 'engine-child',
  token,
});
test('a child of an earlier session waits for the session list, then opens over the working chat', () => {
  offered.intent = earlierChild(7);
  const { result, rerender, onReaderIntent } = mountWhileListLoads();
  expect(result.current.importedSessionId).toBeNull();
  expect(result.current.readerSurfaceIntent).toBeUndefined();
  expect(result.current.readerIntentPending).toBe(true);
  expect(onReaderIntent).not.toHaveBeenCalled();
  expect(offered.consume).not.toHaveBeenCalled();

  rerender({ sessions: [earlierSession] });
  expect(result.current.importedSessionId).toBeNull();
  expect(result.current.readerSurfaceIntent).toMatchObject({
    workingSessionId: 'working-tab',
    childId: 'engine-child',
  });
  expect(offered.consume).toHaveBeenCalledExactlyOnceWith('chat', 7);
});
test.each<{
  answer: string;
  sessions: ChildWorkSessionSource[];
  chats?: Parameters<typeof uniqueChatKey>[0];
}>([
  { answer: 'fails or lists nothing', sessions: [] },
  {
    answer: 'places the session in another conversation',
    sessions: [{ ...earlierSession, conversationId: 'other-conversation' }],
  },
  {
    answer: 'names a conversation two open chats carry',
    sessions: [earlierSession],
    chats: {
      'working-tab': { conversationId: 'parent-conversation' },
      'other-tab': { conversationId: 'parent-conversation' },
    },
  },
])(
  'a waiting child request opens the record reader when the list $answer',
  ({ sessions, chats }) => {
    offered.intent = earlierChild(8);
    const { result, rerender } = mountWhileListLoads({ chats });
    expect(result.current.importedSessionId).toBeNull();
    rerender({ sessions });
    expect(result.current.importedSessionId).toBe('earlier-session');
    expect(result.current.readerSurfaceIntent?.childId).toBe('engine-child');
    expect(
      result.current.readerSurfaceIntent?.workingSessionId,
    ).toBeUndefined();
  },
);
test('a child of a session the working chat owns by id does not wait for the session list', () => {
  offered.intent = {
    session: 'parent-session',
    childId: 'engine-child',
    token: 9,
  };
  const { result } = mountWhileListLoads();
  expect(result.current.readerSurfaceIntent?.workingSessionId).toBe(
    'working-tab',
  );
});
test.each<{ request: string; intent: SurfaceIntentRecord; bound?: boolean }>([
  {
    request: 'a session link',
    intent: { session: 'earlier-session', token: 10 },
  },
  {
    request: 'an exact message link',
    intent: {
      ...earlierChild(10),
      messageAnchor: { direction: 'received', requestKey: 'request' },
    },
  },
  {
    request: 'a child link with no working chat on this Station',
    intent: earlierChild(10),
    bound: false,
  },
])(
  '$request opens its reader without waiting for the session list',
  ({ intent, bound }) => {
    offered.intent = intent;
    const { result } = mountWhileListLoads({ bound });
    expect(result.current.importedSessionId).toBe('earlier-session');
  },
);
test('a chat chosen while a child request waits is not replaced when the list arrives', () => {
  offered.intent = earlierChild(11);
  const { result, rerender } = mountWhileListLoads();
  act(() => result.current.onOpenInboxSession('chosen-session'));
  expect(offered.consume).toHaveBeenCalledExactlyOnceWith('chat', 11);
  rerender({ sessions: [earlierSession] });
  expect(result.current.importedSessionId).toBe('chosen-session');
  expect(result.current.readerSurfaceIntent).toBeUndefined();
});
test('a later child request replaces the one waiting', () => {
  offered.intent = earlierChild(12);
  const { result, rerender } = mountWhileListLoads();
  offered.intent = { ...earlierChild(13), childId: 'later-child' };
  rerender({});
  rerender({ sessions: [earlierSession] });
  expect(result.current.readerSurfaceIntent).toMatchObject({
    workingSessionId: 'working-tab',
    childId: 'later-child',
  });
  expect(offered.consume).toHaveBeenCalledExactlyOnceWith('chat', 13);
});
