/**
 * @vitest-environment jsdom
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ConversationConnectionProvider } from '../components/conversation/ConversationConnectionContext';

const directory = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk/client', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk/client')>()),
  getConversationTurnDirectory: directory,
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://localhost:3242' }),
  useHostRequestAuthorityScope: () => undefined,
}));

vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock('../hooks/useToolApproval', () => ({
  useToolApproval: () => vi.fn(),
}));

vi.mock('../hooks/useActiveChatSessions', () => ({
  useSendMessage: () => vi.fn(),
}));

vi.mock('../components/chat/SessionSummaryCard', () => ({
  SessionSummaryCard: () => null,
}));

/*
 * The virtualizer is the seam under test from this side: a turn jump must
 * reach it as `revealRowId` naming the turn's prompt row, with tail-follow
 * off. It mounts no rows here, as a long transcript's far turns are not
 * mounted; the rail must still offer every turn.
 * (`transcript-turn-rail.browser.test.tsx` drives the real virtualizer.)
 */
const virtualizerProps: Array<{
  rows: readonly { id: string }[];
  rowIndex: {
    keys: readonly string[];
    firstAssistantRows: ReadonlySet<number>;
  };
  revealRowId?: string;
  followTail?: boolean;
}> = [];
vi.mock('../components/chat/TranscriptVirtualizer', () => ({
  TranscriptVirtualizer: (props: (typeof virtualizerProps)[number]) => {
    virtualizerProps.push(props);
    return null;
  },
}));

import { ChatMessageList } from '../components/chat/ChatMessageList';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { useKeyboardShortcut } from '../hooks/useKeyboardShortcut';

const SESSION_ID = 'turn-rail-session';
const rowId = (turn: number) => `${SESSION_ID}:message:u-${turn}`;

class RecordingResizeObserver {
  static observers: RecordingResizeObserver[] = [];
  readonly targets = new Set<Element>();
  constructor(readonly callback: ResizeObserverCallback) {
    RecordingResizeObserver.observers.push(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
  }
}

/** Delivers a resize of `target` to every observer watching it. */
function deliverResize(target: Element) {
  act(() => {
    for (const observer of RecordingResizeObserver.observers)
      if (observer.targets.has(target))
        observer.callback(
          [{ target } as ResizeObserverEntry],
          observer as unknown as ResizeObserver,
        );
  });
}

function session(turns: number, tail = '') {
  return {
    id: SESSION_ID,
    agentSlug: agentId('dev-agent'),
    agentName: 'Dev Agent',
    title: 'Turn rail',
    input: '',
    attachments: [],
    queuedMessages: [],
    inputHistory: [],
    status: 'idle' as const,
    createdAt: 1,
    updatedAt: 1,
    source: 'manual' as const,
    messages: Array.from({ length: turns }, (_, turn) => [
      {
        id: `u-${turn}`,
        turnId: `t-${turn}`,
        role: 'user' as const,
        content: `Question ${turn}`,
        timestamp: turn * 2,
      },
      {
        id: `a-${turn}`,
        role: 'assistant' as const,
        turnId: `t-${turn}`,
        content: `Answer ${turn}${turn === turns - 1 ? tail : ''}`,
        timestamp: turn * 2 + 1,
      },
    ]).flat(),
  };
}

type Session = ReturnType<typeof session> & { conversationId?: string };

/** The same chat with `turns` more user turns of older history loaded. */
function withOlderTurns(base: Session, turns: number): Session {
  const older = Array.from({ length: turns }, (_, turn) => [
    {
      id: `older-u-${turn}`,
      turnId: `older-t-${turn}`,
      role: 'user' as const,
      content: `Older question ${turn}`,
      timestamp: -100 + turn * 2,
    },
    {
      id: `older-a-${turn}`,
      role: 'assistant' as const,
      turnId: `older-t-${turn}`,
      content: `Older answer ${turn}`,
      timestamp: -100 + turn * 2 + 1,
    },
  ]).flat();
  return { ...base, messages: [...older, ...base.messages] };
}

/** Another chat of the same shape, whose prompts say so. */
function anotherChat(turns: number): Session {
  const base = session(turns);
  return {
    ...base,
    id: 'another-chat',
    messages: base.messages.map((message) => ({
      ...message,
      content: message.content.replace('Question', 'Other question'),
    })),
  };
}

function renderList(
  activeSession: Session,
  extra: {
    hasOlderMessages?: boolean;
    onLoadTurn?: (turnId: string, signal?: AbortSignal) => Promise<boolean>;
  } = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });
  const element = (next: Session, nextExtra = extra) => {
    const body = (
      <ChatMessageList
        activeSession={next}
        fontSize={14}
        showReasoning={false}
        showToolDetails={false}
        renderOverride={(message) => <>{message.content}</>}
        {...nextExtra}
      />
    );
    return nextExtra.onLoadTurn ? (
      <QueryClientProvider client={client}>
        <ConversationConnectionProvider
          value={{
            apiBase: 'http://localhost:3242',
            requestScope: {
              apiBase: 'http://localhost:3242',
              authorityKey: 'person',
              isCurrent: () => true,
            },
          }}
        >
          {body}
        </ConversationConnectionProvider>
      </QueryClientProvider>
    ) : (
      body
    );
  };
  const view = render(element(activeSession));
  const scroller = screen.getByRole('log');
  // Rows are 100px tall from the content top, in a column wide enough for
  // the rail (it hides under 560px).
  const geometry = {
    scrollHeight: activeSession.messages.length * 100,
    clientWidth: 800,
  };
  Object.defineProperties(scroller, {
    clientHeight: { configurable: true, get: () => 400 },
    clientWidth: { configurable: true, get: () => geometry.clientWidth },
    scrollHeight: { configurable: true, get: () => geometry.scrollHeight },
  });
  scroller.getBoundingClientRect = () =>
    ({ top: 0, bottom: 400, height: 400 }) as DOMRect;
  for (const [index, node] of [
    ...scroller.querySelectorAll<HTMLElement>(':scope > .chat-message-anchor'),
  ].entries())
    node.getBoundingClientRect = () => {
      const top = index * 100 - scroller.scrollTop;
      return { top, bottom: top + 100, height: 100 } as DOMRect;
    };
  // The browser's first observation of the sized scroller pins it.
  deliverResize(scroller);
  return {
    scroller,
    geometry,
    rerender: (next: Session, nextExtra = extra) =>
      view.rerender(element(next, nextExtra)),
  };
}

function readerScrollsTo(scroller: HTMLElement, top: number) {
  fireEvent.wheel(scroller);
  scroller.scrollTop = top;
  fireEvent.scroll(scroller);
}

const turnRail = () =>
  screen.queryByRole('navigation', { name: 'Conversation turns' });

const tick = (turn: number) =>
  within(turnRail()!).getByRole('button', {
    name: new RegExp(`^(Loaded turn|Turn) ${turn + 1} of `),
  });

/** The browser's scroll event and the frames after it. */
function settle(scroller: HTMLElement) {
  fireEvent.scroll(scroller);
  act(() => {
    vi.advanceTimersByTime(32);
  });
}

/** Press a turn step and let its announcement frame run. */
function step(name: 'Previous turn' | 'Next turn') {
  fireEvent.click(screen.getByRole('button', { name }));
  act(() => {
    vi.advanceTimersByTime(32);
  });
}

const announcement = () =>
  screen.getByTestId('transcript-turn-announcement').textContent;

beforeEach(() => {
  virtualizerProps.length = 0;
  RecordingResizeObserver.observers.length = 0;
  vi.stubGlobal('ResizeObserver', RecordingResizeObserver);
  vi.useFakeTimers({
    toFake: [
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'performance',
      'setTimeout',
      'clearTimeout',
    ],
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('turn navigation availability', () => {
  test('a transcript without user turns has no turn navigation', () => {
    const base = session(1);
    renderList({
      ...base,
      messages: base.messages.filter((message) => message.role === 'assistant'),
    });
    expect(turnRail()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Previous turn' })).toBeNull();
  });

  test('the first user turn gets a rail tick', () => {
    renderList(session(1));
    expect(within(turnRail()!).getAllByRole('button')).toHaveLength(1);
    expect(tick(0).getAttribute('aria-label')).toBe('Turn 1 of 1: Question 0');
  });

  test.each([5, 6])(
    '%i user turns keep navigation separate from Scroll to bottom',
    (turns) => {
      const { scroller } = renderList(session(turns));
      expect(within(turnRail()!).getAllByRole('button')).toHaveLength(turns);
      readerScrollsTo(scroller, 200);
      const group = screen.getByRole('group', { name: 'Turn navigation' });
      expect(
        within(group)
          .getAllByRole('button', { name: /^(Previous|Next) turn$/ })
          .map((button) => button.getAttribute('aria-label')),
      ).toEqual(['Previous turn', 'Next turn']);
      expect(
        within(group).queryByRole('button', { name: 'Scroll to bottom' }),
      ).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Scroll to bottom' }),
      ).toBeTruthy();
    },
  );

  test('History replay keeps its own timeline: no live rail', () => {
    renderList({ ...session(8), replay: { elapsedMs: 0 } } as Session);
    expect(turnRail()).toBeNull();
  });
});

describe('jumping to a turn in a virtualized transcript', () => {
  test('a hidden background strip leaves offscreen tool ids unread until work arrives', () => {
    const chat = session(30);
    const toolId = vi.fn(() => 'call-0');
    const messages = chat.messages.map((message, index) =>
      index === 1
        ? {
            ...message,
            contentParts: [
              {
                type: 'tool-invocation' as const,
                toolName: 'Bash',
                get toolCallId() {
                  return toolId();
                },
              },
            ],
          }
        : message,
    );
    const view = renderList({ ...chat, messages });
    expect(virtualizerProps.at(-1)?.rows).toHaveLength(60);
    expect(toolId).not.toHaveBeenCalled();
    const working = {
      ...chat,
      messages,
      backgroundTasks: [
        { taskId: 'call-0', backgrounded: true, description: 'Already shown' },
        { taskId: 'other', backgrounded: true, description: 'New job' },
      ],
    };
    view.rerender(working);
    expect(screen.getByText('New job')).toBeTruthy();
    expect(screen.queryByText('Already shown')).toBeNull();
    expect(toolId).toHaveBeenCalled();
  });

  test('a tail edit leaves earlier prompts unread and updates the last turn preview', () => {
    const chat = session(30);
    const readPrompt = vi.fn(() => 'First question');
    const messages = chat.messages.map((message, index) =>
      index === 0
        ? {
            ...message,
            get content() {
              return readPrompt();
            },
          }
        : message,
    );
    const view = renderList({ ...chat, messages });
    expect(tick(0).getAttribute('aria-label')).toContain('First question');
    const keys = virtualizerProps.at(-1)!.rowIndex.keys;
    expect(keys[58]).toBe(rowId(29));
    readPrompt.mockClear();
    view.rerender({
      ...chat,
      messages: [
        ...messages.slice(0, -1),
        { ...messages.at(-1)!, content: 'Updated reply' },
      ],
    });
    expect(readPrompt).not.toHaveBeenCalled();
    expect(virtualizerProps.at(-1)!.rowIndex.keys).toBe(keys);
    act(() => tick(29).focus());
    expect(screen.getByRole('tooltip').textContent).toContain('Updated reply');
  });

  test('the first assistant row follows a corrected turn even when row ids stay fixed', () => {
    const chat = session(30);
    const view = renderList(chat);
    expect(virtualizerProps.at(-1)!.rowIndex.firstAssistantRows.has(59)).toBe(
      true,
    );
    view.rerender({
      ...chat,
      messages: [
        ...chat.messages.slice(0, -1),
        { ...chat.messages.at(-1)!, turnId: 't-28' },
      ],
    });
    const updated = virtualizerProps.at(-1)!.rowIndex;
    expect(updated.firstAssistantRows.has(57)).toBe(true);
    expect(updated.firstAssistantRows.has(59)).toBe(false);
  });

  test("every turn has a tick though no row is mounted, and a tick reveals that turn's prompt row", () => {
    renderList(session(30));
    expect(virtualizerProps.at(-1)?.rows).toHaveLength(60);
    expect(document.querySelectorAll('[data-chat-message-key]')).toHaveLength(
      0,
    );
    expect(within(turnRail()!).getAllByRole('button')).toHaveLength(30);

    const before = virtualizerProps.length;
    fireEvent.click(tick(7));
    const reveal = virtualizerProps
      .slice(before)
      .find((props) => props.revealRowId !== undefined);
    expect(reveal?.revealRowId).toBe(rowId(7));
    expect(reveal?.followTail).toBe(false);
    // One reveal per jump: the request clears so the same turn can be asked
    // for again.
    expect(virtualizerProps.at(-1)?.revealRowId).toBeUndefined();
  });

  test('arrow keys on the rail move to the neighbouring turn and keep focus on the rail', () => {
    renderList(session(30));
    act(() => tick(7).focus());
    fireEvent.keyDown(tick(7), { key: 'ArrowUp' });
    expect(
      virtualizerProps.find((props) => props.revealRowId)?.revealRowId,
    ).toBe(rowId(6));
    expect(document.activeElement).toBe(tick(6));
    expect(tick(6).getAttribute('tabindex')).toBe('0');
  });

  test('a jump releases a followed message link so it cannot pull the reader back', () => {
    window.history.replaceState(null, '', '/#station-message=a-2');
    renderList(session(30));
    expect(virtualizerProps.at(-1)?.revealRowId).toBe(
      `${SESSION_ID}:message:a-2`,
    );
    const before = virtualizerProps.length;
    fireEvent.click(tick(20));
    expect(window.location.hash).toBe('');
    const after = virtualizerProps.slice(before);
    expect(after.some((props) => props.revealRowId === rowId(20))).toBe(true);
    expect(
      after.some((props) => props.revealRowId === `${SESSION_ID}:message:a-2`),
    ).toBe(false);
  });

  test('text still streaming does not return a revealed older turn to the end', () => {
    const { scroller, geometry, rerender } = renderList(session(30));
    expect(scroller.scrollTop).toBe(6_000);
    fireEvent.click(tick(3));
    // Where the virtualizer's reveal put the reader.
    scroller.scrollTop = 1_200;
    let streamed = '';
    for (let flush = 0; flush < 5; flush += 1) {
      streamed += ' more streamed text';
      geometry.scrollHeight += 40;
      rerender(session(30, streamed));
      act(() => {
        vi.advanceTimersByTime(32);
      });
      for (const observer of RecordingResizeObserver.observers)
        for (const target of observer.targets)
          observer.callback(
            [{ target } as ResizeObserverEntry],
            observer as unknown as ResizeObserver,
          );
    }
    expect(scroller.scrollTop).toBe(1_200);
    expect(virtualizerProps.at(-1)?.followTail).toBe(false);
    expect(
      screen.getByRole('button', { name: 'Scroll to bottom' }),
    ).toBeTruthy();
  });
});

describe('jumping to a turn in a short transcript', () => {
  test("centres the turn's prompt row, every row being mounted", () => {
    const { scroller } = renderList(session(10));
    expect(scroller.scrollTop).toBe(2_000);
    fireEvent.click(tick(3));
    // Row 6 (turn 3's prompt) starts 600px down; centred in 400px is 600 - 150.
    expect(scroller.scrollTop).toBe(450);
    expect(
      screen.getByRole('button', { name: 'Scroll to bottom' }),
    ).toBeTruthy();
  });

  test('Previous turn keeps focus on itself and steps back from the turn in view', () => {
    const { scroller } = renderList(session(10));
    fireEvent.click(tick(5));
    expect(scroller.scrollTop).toBe(850);
    // The browser's scroll event for that write; the rail follows it.
    fireEvent.scroll(scroller);
    act(() => {
      vi.advanceTimersByTime(32);
    });
    expect(tick(5).getAttribute('aria-current')).toBe('location');
    const previous = screen.getByRole('button', { name: 'Previous turn' });
    act(() => previous.focus());
    fireEvent.click(previous);
    // Turn 4's prompt is row 8: centred is 800 - 150.
    expect(scroller.scrollTop).toBe(650);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Previous turn' }),
    );
  });
});

describe('turn positions with older history unloaded', () => {
  test('a complete transcript numbers its turns absolutely', () => {
    renderList(session(30));
    expect(tick(0).getAttribute('aria-label')).toBe('Turn 1 of 30: Question 0');
  });

  test('with older history unloaded, a position is only among the loaded turns', () => {
    renderList(session(30), { hasOlderMessages: true });
    expect(tick(0).getAttribute('aria-label')).toBe(
      'Loaded turn 1 of 30: Question 0',
    );
    act(() => tick(0).focus());
    expect(screen.getByRole('tooltip').textContent).toContain(
      'Loaded turn 1 of 30',
    );
    expect(screen.getByRole('tooltip').textContent).not.toMatch(/^Turn /);
  });
});

describe('the turn preview and announcements', () => {
  test('Escape dismisses a focus preview, keeps focus, and the next turn previews again', () => {
    renderList(session(30));
    act(() => tick(7).focus());
    expect(screen.getByRole('tooltip').textContent).toContain('Question 7');
    const notCancelled = fireEvent.keyDown(tick(7), { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    // Handled here: the surface behind the rail does not also close.
    expect(notCancelled).toBe(false);
    expect(document.activeElement).toBe(tick(7));
    fireEvent.keyDown(tick(7), { key: 'ArrowDown' });
    expect(screen.getByRole('tooltip').textContent).toContain('Question 8');
  });

  test('Previous and Next say where they landed in a polite live region', () => {
    const { scroller } = renderList(session(10));
    expect(announcement()).toBe('');
    expect(
      screen.getByTestId('transcript-turn-announcement').getAttribute('role'),
    ).toBe('status');
    fireEvent.click(tick(5));
    settle(scroller);
    step('Previous turn');
    expect(announcement()).toBe('Turn 5 of 10: Question 4');
    settle(scroller);
    step('Next turn');
    expect(announcement()).toBe('Turn 6 of 10: Question 5');
  });

  test('with older history unloaded, an announcement claims only a loaded position', () => {
    const { scroller } = renderList(session(10), { hasOlderMessages: true });
    fireEvent.click(tick(5));
    settle(scroller);
    step('Previous turn');
    expect(announcement()).toBe('Loaded turn 5 of 10: Question 4');
  });

  test('scrolling, ticks and arrow keys announce nothing; only a step does', () => {
    const { scroller } = renderList(session(10));
    for (const top of [1_600, 1_100, 700, 300, 0, 900]) {
      readerScrollsTo(scroller, top);
      settle(scroller);
      expect(announcement()).toBe('');
    }
    fireEvent.click(tick(2));
    settle(scroller);
    act(() => tick(2).focus());
    fireEvent.keyDown(tick(2), { key: 'ArrowDown' });
    settle(scroller);
    expect(announcement()).toBe('');
    step('Next turn');
    expect(announcement()).toBe('Turn 5 of 10: Question 4');
    // A later reader scroll does not replace what the step said.
    readerScrollsTo(scroller, 200);
    settle(scroller);
    expect(announcement()).toBe('Turn 5 of 10: Question 4');
  });

  test('a repeat step to the same turn empties the region first, so it is said again', () => {
    const { scroller } = renderList(session(10));
    fireEvent.click(tick(5));
    settle(scroller);
    step('Previous turn');
    expect(announcement()).toBe('Turn 5 of 10: Question 4');
    fireEvent.click(tick(5));
    settle(scroller);
    fireEvent.click(screen.getByRole('button', { name: 'Previous turn' }));
    expect(announcement()).toBe('');
    act(() => {
      vi.advanceTimersByTime(32);
    });
    expect(announcement()).toBe('Turn 5 of 10: Question 4');
  });

  test('a chat switch or a change in loaded history clears a stale announcement', () => {
    const { scroller, rerender } = renderList(session(10));
    fireEvent.click(tick(5));
    settle(scroller);
    step('Previous turn');
    expect(announcement()).toBe('Turn 5 of 10: Question 4');
    rerender(session(10), { hasOlderMessages: true });
    expect(announcement()).toBe('');

    step('Next turn');
    expect(announcement()).not.toBe('');
    rerender({ ...session(10), id: 'another-chat' });
    expect(announcement()).toBe('');
  });
});

describe('#3862 follow-ups', () => {
  test('another page of older history clears a stale announcement while older history remains', () => {
    const first = session(10);
    const { scroller, rerender } = renderList(first, {
      hasOlderMessages: true,
    });
    fireEvent.click(tick(5));
    settle(scroller);
    step('Previous turn');
    expect(announcement()).toBe('Loaded turn 5 of 10: Question 4');
    // A second page of older history: still more beyond it, so the flag
    // does not change, but every loaded position has moved.
    rerender(withOlderTurns(first, 2), { hasOlderMessages: true });
    expect(announcement()).toBe('');
  });

  test("a chat switch drops a hover preview instead of showing the new chat's turn at the old index", () => {
    const { rerender } = renderList(session(30));
    const rail = turnRail()!;
    rail.getBoundingClientRect = () =>
      ({ top: 0, bottom: 600, height: 600 }) as DOMRect;
    // 60 rows over 600px: turn 10's prompt (row 20) is at 200px.
    fireEvent.pointerMove(rail, { clientY: 200, pointerId: 1 });
    expect(screen.getByRole('tooltip').textContent).toContain('Question 10');
    rerender(anotherChat(30));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  test('a column that shrinks under a resting pointer unmounts the preview, so Escape is not spent on it', () => {
    const onUp = vi.fn();
    function GoUp() {
      useKeyboardShortcut(
        'app.escapeUp',
        'Escape',
        [],
        'Go up one level',
        onUp,
        true,
        -100,
      );
      return null;
    }
    render(
      <KeyboardShortcutsProvider>
        <GoUp />
        <ChatMessageList
          activeSession={session(30)}
          fontSize={14}
          showReasoning={false}
          showToolDetails={false}
          renderOverride={(message) => <>{message.content}</>}
        />
      </KeyboardShortcutsProvider>,
    );
    const scroller = screen.getByRole('log');
    const geometry = { clientWidth: 800 };
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, get: () => 400 },
      clientWidth: { configurable: true, get: () => geometry.clientWidth },
    });
    deliverResize(scroller);
    const rail = turnRail()!;
    rail.getBoundingClientRect = () =>
      ({ top: 0, bottom: 600, height: 600 }) as DOMRect;
    fireEvent.pointerMove(rail, { clientY: 200, pointerId: 1 });
    expect(screen.getByRole('tooltip')).toBeTruthy();

    geometry.clientWidth = 400;
    deliverResize(scroller);
    expect(
      document
        .querySelector('.transcript-turn-rail-host')
        ?.hasAttribute('data-unavailable'),
    ).toBe(true);
    expect(screen.queryByRole('tooltip')).toBeNull();
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onUp).toHaveBeenCalledTimes(1);
  });

  test('narrow columns keep both turn steps beside the transcript, preserving focus across navigation', () => {
    const { scroller } = renderList(session(10));
    Object.defineProperty(scroller, 'clientWidth', {
      configurable: true,
      get: () => 390,
    });
    deliverResize(scroller);
    const group = screen.getByRole('group', { name: 'Turn navigation' });
    expect(
      within(group)
        .getAllByRole('button', { name: /^(Previous|Next) turn$/ })
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Previous turn', 'Next turn']);
    expect(
      screen.queryByRole('button', { name: 'Scroll to bottom' }),
    ).toBeNull();
    const previous = within(group).getByRole('button', {
      name: 'Previous turn',
    });
    act(() => previous.focus());
    step('Previous turn');
    expect(announcement()).toBe('Turn 9 of 10: Question 8');
    expect(document.activeElement).toBe(previous);
    // One turn up the end is still near: the reader is away from it, and
    // Scroll to bottom waits until it is far below.
    expect(scroller.hasAttribute('data-reader-away')).toBe(true);
    expect(scroller.scrollHeight - scroller.scrollTop - 400).toBeLessThan(160);
    expect(
      screen.queryByRole('button', { name: 'Scroll to bottom' }),
    ).toBeNull();
    // The browser's scroll event for each write; the rail follows it.
    fireEvent.scroll(scroller);
    step('Previous turn');
    fireEvent.scroll(scroller);
    expect(
      screen.getByRole('button', { name: 'Scroll to bottom' }),
    ).toBeTruthy();
    expect(document.activeElement).toBe(previous);
  });
});

describe('Escape with the app shortcut dispatcher', () => {
  /** App.tsx's "Go up one level": a window Escape at priority -100. */
  function GoUp({ onUp }: { onUp: () => void }) {
    useKeyboardShortcut(
      'app.escapeUp',
      'Escape',
      [],
      'Go up one level',
      onUp,
      true,
      -100,
    );
    return null;
  }

  test('with focus on the page, Escape closes a hover preview before it goes up a level', () => {
    const onUp = vi.fn();
    render(
      <KeyboardShortcutsProvider>
        <GoUp onUp={onUp} />
        <ChatMessageList
          activeSession={session(30)}
          fontSize={14}
          showReasoning={false}
          showToolDetails={false}
          renderOverride={(message) => <>{message.content}</>}
        />
      </KeyboardShortcutsProvider>,
    );
    const scroller = screen.getByRole('log');
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, get: () => 400 },
      clientWidth: { configurable: true, get: () => 800 },
    });
    deliverResize(scroller);
    const rail = turnRail()!;
    rail.getBoundingClientRect = () =>
      ({ top: 0, bottom: 600, height: 600 }) as DOMRect;
    // 60 rows over 600px: turn 10's prompt (row 20) is at 200px.
    fireEvent.pointerMove(rail, { clientY: 200, pointerId: 1 });
    expect(screen.getByRole('tooltip').textContent).toContain('Question 10');
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(onUp).toHaveBeenCalledTimes(0);

    // With no preview showing, Escape is the app's again.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onUp).toHaveBeenCalledTimes(1);
  });
});

test.each(['Scroll to bottom', 'End'])(
  '%s retires an unloaded indexed jump before a late history response',
  async (command) => {
    const first = { ...session(36), conversationId: 'conversation' };
    directory.mockResolvedValue({
      session: { conversationId: 'conversation', turnCount: 37 },
      turns: [
        ...Array.from({ length: 36 }, (_, index) => ({
          turnId: `t-${35 - index}`,
          request: `Question ${35 - index}`,
          outcome: 'completed',
        })),
        {
          turnId: 'older-t-0',
          request: 'Original request',
          outcome: 'completed',
        },
      ],
      nextCursor: null,
    });
    let finish!: (found: boolean) => void;
    const load = vi.fn(
      (_id: string, _signal?: AbortSignal) =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    const { scroller, rerender } = renderList(first, {
      hasOlderMessages: true,
      onLoadTurn: load,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Turn 1 of 37: Original request' }),
    );
    readerScrollsTo(scroller, 200);
    settle(scroller);
    if (command === 'End') fireEvent.keyDown(scroller, { key: 'End' });
    else
      fireEvent.click(screen.getByRole('button', { name: 'Scroll to bottom' }));
    expect(load.mock.calls[0][1]?.aborted).toBe(true);
    await act(async () => {
      rerender(withOlderTurns(first, 1));
      finish(true);
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(
      virtualizerProps.some(
        (props) => props.revealRowId === `${SESSION_ID}:message:older-u-0`,
      ),
    ).toBe(false);
  },
);

test('an indexed step announces its destination after loading an older history window', async () => {
  const first = { ...session(1), conversationId: 'conversation' };
  directory.mockResolvedValue({
    session: { conversationId: 'conversation', turnCount: 2 },
    turns: [
      { turnId: 't-0', request: 'Question 0', outcome: 'completed' },
      {
        turnId: 'older-t-0',
        request: 'Original request',
        outcome: 'completed',
      },
    ],
    nextCursor: null,
  });
  let finish!: (found: boolean) => void;
  const load = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  const { rerender } = renderList(first, {
    hasOlderMessages: true,
    onLoadTurn: load,
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  fireEvent.click(screen.getByRole('button', { name: 'Previous turn' }));
  expect(load).toHaveBeenCalledOnce();
  await act(async () => {
    finish(true);
    await Promise.resolve();
    await Promise.resolve();
    rerender(withOlderTurns(first, 1), {
      hasOlderMessages: false,
      onLoadTurn: load,
    });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(announcement()).toBe('Turn 1 of 2: Original request');
});
