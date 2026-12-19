/**
 * @vitest-environment jsdom
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://localhost:3242' }),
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

let releaseApprovalChunk: () => void;
const approvalChunk = new Promise<void>((resolve) => {
  releaseApprovalChunk = resolve;
});
vi.mock('../components/chat/ToolApprovalControls', async (importOriginal) => {
  await approvalChunk;
  return importOriginal();
});

import { ChatMessageList } from '../components/chat/ChatMessageList';
import { ToolCallDisplay } from '../components/chat/ToolCallDisplay';
import {
  focusRenderedApprovalCard,
  revealApprovalCard,
} from '../components/status/approvalReveal';

/*
 * Transcript scroll stability (tests/transcript-load-stability.spec.ts owns
 * the real-layout journey). jsdom lays nothing out, so each test owns the
 * scroller's geometry and drives the two browser deliveries the transcript
 * depends on: animation frames (fake timers) and ResizeObserver callbacks
 * (a recording stub).
 */

const observers: Array<{
  callback: ResizeObserverCallback;
  targets: Set<Element>;
}> = [];

class RecordingResizeObserver {
  private readonly entry: (typeof observers)[number];
  constructor(callback: ResizeObserverCallback) {
    this.entry = { callback, targets: new Set() };
    observers.push(this.entry);
  }
  observe(target: Element) {
    this.entry.targets.add(target);
  }
  unobserve(target: Element) {
    this.entry.targets.delete(target);
  }
  disconnect() {
    this.entry.targets.clear();
  }
}

/** Delivers a resize of `target` to every observer watching it. */
function deliverResize(target: Element) {
  act(() => {
    for (const observer of observers)
      if (observer.targets.has(target))
        observer.callback(
          [{ target } as ResizeObserverEntry],
          observer as unknown as ResizeObserver,
        );
  });
}

function stubMotion(reduce: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: reduce && query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

function session(messageCount = 10) {
  return {
    id: 'stability-session',
    agentSlug: agentId('dev-agent'),
    agentName: 'Dev Agent',
    title: 'Stability chat',
    input: '',
    attachments: [],
    queuedMessages: [],
    inputHistory: [],
    status: 'idle' as const,
    createdAt: 1,
    updatedAt: 1,
    source: 'manual' as const,
    messages: Array.from({ length: messageCount }, (_, index) => ({
      role: 'user' as const,
      content: `message ${index}`,
      timestamp: index,
    })),
  };
}

type Props = Partial<Parameters<typeof ChatMessageList>[0]>;

function DisclosureRow({ content }: { content?: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}
    >
      {content}
    </button>
  );
}

function renderList(props: Props = {}) {
  const base = session();
  const view = render(
    <ChatMessageList
      activeSession={base}
      fontSize={14}
      showReasoning={false}
      showToolDetails={false}
      renderOverride={(message) => <>{message.content}</>}
      {...props}
    />,
  );
  const scroller = screen.getByRole('log');
  // Rows are 100px tall from the content top; a row above the reader can
  // grow by `shift` pixels.
  const geometry = { scrollHeight: 2_000, clientHeight: 400, shift: 0 };
  Object.defineProperties(scroller, {
    clientHeight: { configurable: true, get: () => geometry.clientHeight },
    scrollHeight: { configurable: true, get: () => geometry.scrollHeight },
  });
  scroller.getBoundingClientRect = () =>
    ({ top: 0, bottom: geometry.clientHeight }) as DOMRect;
  for (const [index, node] of [
    ...scroller.querySelectorAll<HTMLElement>('.chat-message-anchor'),
  ].entries())
    node.getBoundingClientRect = () => {
      const top =
        index * 100 + (index > 0 ? geometry.shift : 0) - scroller.scrollTop;
      return { top, bottom: top + 100 } as DOMRect;
    };
  // The browser's first observation of the sized scroller.
  deliverResize(scroller);
  const rerender = (next: Props) =>
    view.rerender(
      <ChatMessageList
        activeSession={base}
        fontSize={14}
        showReasoning={false}
        showToolDetails={false}
        renderOverride={(message) => <>{message.content}</>}
        {...props}
        {...next}
      />,
    );
  return { view, scroller, geometry, base, rerender };
}

function clampScrollTop(
  scroller: HTMLElement,
  geometry: { scrollHeight: number; clientHeight: number },
) {
  let scrollTop = Math.min(
    scroller.scrollTop,
    geometry.scrollHeight - geometry.clientHeight,
  );
  Object.defineProperty(scroller, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (top: number) => {
      scrollTop = Math.max(
        0,
        Math.min(top, geometry.scrollHeight - geometry.clientHeight),
      );
    },
  });
}

/** The reader scrolls the transcript to `top` with a wheel. */
function readerScrollsTo(scroller: HTMLElement, top: number) {
  fireEvent.wheel(scroller);
  scroller.scrollTop = top;
  fireEvent.scroll(scroller);
}

function advanceFrames(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

const scrollToBottomButton = () =>
  screen.queryByRole('button', { name: 'Scroll to bottom' });

/**
 * The list's own mark that the reader has left the end. Scroll to bottom
 * waits until the end is far below them, so near the end it cannot say so.
 */
const readerAway = (scroller: HTMLElement) =>
  scroller.hasAttribute('data-reader-away');

beforeEach(() => {
  observers.length = 0;
  vi.stubGlobal('ResizeObserver', RecordingResizeObserver);
});

afterEach(() => {
  // A message-link hash holds every transcript in this file; leave none.
  window.location.hash = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Scroll to bottom', () => {
  beforeEach(() => {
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

  test('glides over several frames, then hands the transcript back to tail-follow', () => {
    stubMotion(false);
    const { scroller, geometry, base, rerender } = renderList();
    readerScrollsTo(scroller, 1_300);
    advanceFrames(1_000);
    fireEvent.click(scrollToBottomButton()!);
    // The control leaves at once; its row must not resize the transcript at
    // the end of the glide.
    expect(scrollToBottomButton()).toBeNull();
    const tops: number[] = [];
    for (let frame = 0; frame < 30; frame += 1) {
      advanceFrames(16);
      tops.push(scroller.scrollTop);
    }
    const travelling = tops.filter((top) => top > 1_300 && top < 2_000);
    expect(
      travelling.length,
      'positions between start and end',
    ).toBeGreaterThan(5);
    for (let index = 1; index < tops.length; index += 1)
      expect(tops[index]).toBeGreaterThanOrEqual(tops[index - 1]);
    expect(scroller.scrollTop).toBe(2_000);
    expect(scrollToBottomButton()).toBeNull();
    // Following again: the next answer re-pins without another press.
    geometry.scrollHeight = 2_500;
    rerender({
      activeSession: {
        ...base,
        messages: [
          ...base.messages,
          { role: 'assistant', content: 'new answer', timestamp: 11 },
        ],
      },
    });
    expect(scroller.scrollTop).toBe(2_500);
  });

  test.each(['wheel', 'touchStart', 'pointerDown', 'keyDown'] as const)(
    'fresh %s input cancels the glide where it is and brings the control back',
    (input) => {
      stubMotion(false);
      const { scroller } = renderList();
      readerScrollsTo(scroller, 1_300);
      advanceFrames(1_000);
      fireEvent.click(scrollToBottomButton()!);
      advanceFrames(48);
      const stopped = scroller.scrollTop;
      expect(stopped).toBeGreaterThan(1_300);
      expect(stopped).toBeLessThan(1_600);
      fireEvent[input](scroller, {
        key: 'ArrowUp',
        pointerType: 'mouse',
        button: 0,
      });
      advanceFrames(500);
      expect(scroller.scrollTop).toBe(stopped);
      expect(scrollToBottomButton()).not.toBeNull();
    },
  );

  test("a scroll past the glide's own write is not the reader: no history load, the glide carries on", () => {
    stubMotion(false);
    const onLoadOlder = vi.fn(async () => {});
    const { scroller } = renderList({ hasOlderMessages: true, onLoadOlder });
    readerScrollsTo(scroller, 150);
    advanceFrames(1_000);
    fireEvent.click(scrollToBottomButton()!);
    advanceFrames(16);
    // A layout correction (virtualizer compensation) moves the transcript
    // further along the glide's direction, with no reader input.
    scroller.scrollTop += 40;
    fireEvent.scroll(scroller);
    advanceFrames(500);
    expect(onLoadOlder).not.toHaveBeenCalled();
    expect(scroller.scrollTop).toBe(2_000);
    expect(scrollToBottomButton()).toBeNull();
  });

  test.each([2_000, 2_200])(
    'pre-existing momentum cannot cancel an explicit return to latest at height %i',
    (height) => {
      stubMotion(false);
      const { scroller, geometry } = renderList();
      readerScrollsTo(scroller, 1_300);
      advanceFrames(1_000);
      fireEvent.click(scrollToBottomButton()!);
      advanceFrames(32);
      const glided = scroller.scrollTop;
      geometry.scrollHeight = height;
      // No input event: iOS momentum keeps moving up after the tap.
      scroller.scrollTop = glided - 120;
      fireEvent.scroll(scroller);
      advanceFrames(500);
      expect(scroller.scrollTop).toBe(height);
      expect(scrollToBottomButton()).toBeNull();
    },
  );

  test.each([
    { change: 'shrinks', height: 1_600 },
    { change: 'shrinks then grows before its scroll event', height: 1_735 },
    { change: 'shrinks then returns to its original height', height: 2_000 },
  ])(
    'content that $change under the glide still lands the reader at the new end',
    ({ height }) => {
      stubMotion(false);
      const { scroller, geometry } = renderList();
      readerScrollsTo(scroller, 1_300);
      advanceFrames(1_000);
      fireEvent.click(scrollToBottomButton()!);
      advanceFrames(64);
      // A streaming row is replaced by a shorter saved one: the browser clamps.
      geometry.scrollHeight = height;
      scroller.scrollTop = 1_200;
      fireEvent.scroll(scroller);
      advanceFrames(500);
      expect(scroller.scrollTop).toBe(height);
      expect(scrollToBottomButton()).toBeNull();
    },
  );

  test.each(['End', 'PageDown', 'ArrowDown', ' '])(
    'an external reader %j command reaches the tail without the glide pulling it back',
    (key) => {
      stubMotion(false);
      const scroller = document.createElement('div');
      document.body.append(scroller);
      Object.defineProperties(scroller, {
        clientHeight: { configurable: true, value: 400 },
        scrollHeight: { configurable: true, value: 2_000 },
      });
      render(
        <ChatMessageList
          activeSession={session()}
          fontSize={14}
          showReasoning={false}
          showToolDetails={false}
          externalScrollContainerRef={{ current: scroller }}
          renderOverride={(message) => <>{message.content}</>}
        />,
        { container: scroller },
      );
      deliverResize(scroller);
      readerScrollsTo(scroller, 1_300);
      advanceFrames(1_000);
      fireEvent.click(scrollToBottomButton()!);
      advanceFrames(160);
      expect(scroller.scrollTop).toBeLessThan(1_600);
      expect(scroller.scrollTop).toBeGreaterThan(1_560);
      fireEvent.keyDown(scroller, { key });
      expect(scroller.scrollTop).toBe(2_000);
      advanceFrames(16);
      expect(scroller.scrollTop).toBe(2_000);
      advanceFrames(16);
      expect(scroller.scrollTop).toBe(2_000);
      advanceFrames(16);
      expect(scroller.scrollTop).toBe(2_000);
      advanceFrames(500);
      expect(scroller.scrollTop).toBe(2_000);
    },
  );

  test.each(['nested control', 'prevented key'])(
    'End respects a %s',
    (target) => {
      const { scroller } = renderList({
        renderOverride: (message, index) =>
          index === 0 ? (
            <input aria-label="Transcript form value" />
          ) : (
            <>{message.content}</>
          ),
      });
      readerScrollsTo(scroller, 1_300);
      const event = new KeyboardEvent('keydown', {
        key: 'End',
        bubbles: true,
        cancelable: true,
      });
      if (target === 'prevented key') event.preventDefault();
      fireEvent(
        target === 'nested control'
          ? screen.getByRole('textbox', { name: 'Transcript form value' })
          : scroller,
        event,
      );
      advanceFrames(1_000);
      expect(scroller.scrollTop).toBe(1_300);
      expect(scrollToBottomButton()).not.toBeNull();
    },
  );

  test('reduced motion lands at once', () => {
    stubMotion(true);
    const { scroller } = renderList();
    readerScrollsTo(scroller, 1_300);
    fireEvent.click(scrollToBottomButton()!);
    expect(scroller.scrollTop).toBe(2_000);
    expect(scrollToBottomButton()).toBeNull();
  });

  test.each(
    (
      [
        ['status pill', revealApprovalCard],
        ['approval queue', focusRenderedApprovalCard],
      ] as const
    ).flatMap(([source, reveal]) =>
      (
        [
          'visible at the bottom',
          'in a fallback card at the bottom',
          'offscreen during a glide',
          'at the edge when the composer expands',
          'below the viewport',
        ] as const
      ).map((position) => [source, position, reveal] as const),
    ),
  )(
    'a mounted approval reveal from the %s with the request %s',
    async (_source, position, reveal) => {
      stubMotion(false);
      const base = session();
      const { scroller, geometry } = renderList({
        activeSession: {
          ...base,
          messages: base.messages.map((message, index) =>
            index === 3 && position !== 'in a fallback card at the bottom'
              ? {
                  ...message,
                  contentParts: [
                    {
                      type: 'tool-invocation',
                      toolCallId: 'reveal-call',
                      toolName: 'Bash',
                      args: { command: 'echo approved' },
                      state: 'awaiting-approval',
                      needsApproval: true,
                      approvalId: 'reveal-request',
                      approvalThreadId: 'reveal-thread',
                    },
                  ],
                }
              : message,
          ),
        },
        renderOverride: (message, index) =>
          index === 3 ? (
            <div
              data-approval-id="reveal-request"
              data-approval-thread="reveal-thread"
              className="tool-call"
            >
              <div className="action-row approval-decision-row">
                <button type="button" className="button button--primary">
                  Allow
                </button>
              </div>
            </div>
          ) : (
            message.content
          ),
      });
      const card = scroller.querySelector<HTMLElement>('[data-approval-id]')!;
      const approve = screen.getByRole('button', { name: 'Allow' });
      clampScrollTop(scroller, geometry);
      const atBottom =
        position === 'visible at the bottom' ||
        position === 'in a fallback card at the bottom';
      const composerExpands =
        position === 'at the edge when the composer expands';
      const interruptsGlide =
        composerExpands || position === 'offscreen during a glide';
      if (!atBottom) {
        readerScrollsTo(scroller, 1_300);
        advanceFrames(1_000);
      }
      if (interruptsGlide) {
        fireEvent.click(scrollToBottomButton()!);
        advanceFrames(48);
      }
      const buttonTop = {
        'visible at the bottom': 1_700,
        'in a fallback card at the bottom': 1_700,
        'offscreen during a glide': 400,
        'at the edge when the composer expands':
          scroller.scrollTop + geometry.clientHeight - 32,
        'below the viewport': 1_970,
      }[position];
      card.getBoundingClientRect = () =>
        ({ width: 300, height: 100 }) as DOMRect;
      card.scrollIntoView = () => {
        scroller.scrollTop = 1_350;
      };
      approve.getBoundingClientRect = () => {
        const top = buttonTop - scroller.scrollTop;
        return { top, bottom: top + 30 } as DOMRect;
      };
      await act(async () => {
        expect(
          await reveal(
            { requestId: 'reveal-request', threadId: 'reveal-thread' },
            scroller,
          ),
        ).toBe(true);
      });
      if (composerExpands) {
        geometry.clientHeight -= 60;
        deliverResize(scroller);
      }
      advanceFrames(500);
      expect(scroller.scrollTop).toBeCloseTo(
        {
          'visible at the bottom': 1_600,
          'in a fallback card at the bottom': 1_600,
          'offscreen during a glide': 400,
          'at the edge when the composer expands':
            buttonTop + 30 - geometry.clientHeight,
          'below the viewport': 1_600,
        }[position],
      );
      expect(document.activeElement).toBe(approve);
      expect(Boolean(scrollToBottomButton())).toBe(interruptsGlide);
    },
  );

  test('waits for the real approval controls before focusing Allow', async () => {
    vi.useRealTimers();
    const onApprove = vi.fn();
    const { container } = render(
      <ToolCallDisplay
        toolCall={{
          type: 'tool-invocation',
          toolCallId: 'lazy-call',
          toolName: 'Bash',
          args: { command: 'echo approved' },
          state: 'awaiting-approval',
          needsApproval: true,
          approvalId: 'lazy-request',
          approvalThreadId: 'reveal-thread',
          allowedDecisions: approvalDecisions(),
        }}
        onApprove={onApprove}
      />,
    );
    let result: ReturnType<typeof revealApprovalCard>;
    try {
      const card = container.querySelector<HTMLElement>(
        '[data-approval-id="lazy-request"]',
      );
      expect(card).not.toBeNull();
      card!.getBoundingClientRect = () => new DOMRect(0, 0, 300, 100);
      expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
      result = revealApprovalCard(
        { requestId: 'lazy-request', threadId: 'reveal-thread' },
        container,
      );
    } finally {
      releaseApprovalChunk();
      await act(async () => {
        await vi.dynamicImportSettled();
      });
    }
    const allow = await screen.findByRole('button', { name: 'Allow once' });
    expect(await result).toBe(true);
    expect(document.activeElement).toBe(allow);
    expect(onApprove).not.toHaveBeenCalled();
  });

  test('a new message link supersedes a running glide', () => {
    stubMotion(false);
    const { scroller } = renderList();
    const row = scroller.querySelectorAll<HTMLElement>(
      '[data-chat-message-key]',
    )[3]!;
    row.scrollIntoView = vi.fn(() => {
      scroller.scrollTop = 400;
    });
    readerScrollsTo(scroller, 1_300);
    advanceFrames(1_000);
    fireEvent.click(scrollToBottomButton()!);
    advanceFrames(48);
    act(() => {
      window.location.hash = '#station-message=3%3Auser%3Amessage%203';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    advanceFrames(500);
    expect(scroller.scrollTop).toBe(400);
  });

  test.each(['Scroll to bottom', 'End'])(
    'a followed message link releases its hold for %s',
    (command) => {
      stubMotion(false);
      // jsdom lays nothing out; the reveal's own centreing is not under test.
      const scrollIntoView = vi.fn();
      Element.prototype.scrollIntoView = scrollIntoView;
      // A deep link into one message (a notification link, a quoted jump):
      // its reveal holds the transcript on that message, "scrolled up".
      window.location.hash = '#station-message=abc';
      const { scroller, geometry, base, rerender } = renderList();
      expect(readerAway(scroller)).toBe(true);
      // Where a browser's centreing leaves the linked message: far above the
      // end, as the next observation of the transcript finds it.
      scroller.scrollTop = 400;
      deliverResize(scroller);
      expect(scrollToBottomButton()).not.toBeNull();
      if (command === 'End') fireEvent.keyDown(scroller, { key: 'End' });
      else fireEvent.click(scrollToBottomButton()!);
      advanceFrames(1_000);
      expect(scroller.scrollTop).toBe(2_000);
      // Asking for the latest is "going elsewhere": the link stops holding.
      expect(window.location.hash).toBe('');
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      // The next settled message follows, instead of yanking the reader back
      // to the linked message and re-raising the control.
      geometry.scrollHeight = 2_500;
      rerender({
        activeSession: {
          ...base,
          messages: [
            ...base.messages,
            { role: 'assistant', content: 'new answer', timestamp: 11 },
          ],
        },
      });
      expect(scrollToBottomButton()).toBeNull();
      expect(scroller.scrollTop).toBe(2_500);
    },
  );
});

describe('content that grows after the pin', () => {
  test.each(['resize', 'scroll before resize'])(
    'a pinned transcript follows late row growth delivered by %s',
    (delivery) => {
      const { scroller, geometry } = renderList();
      scroller.scrollTop = 1_600;
      fireEvent.scroll(scroller);
      // The Markdown renderer replaces a row's readable source: the content
      // grows, the scroller's own box does not.
      geometry.scrollHeight = 2_600;
      if (delivery === 'scroll before resize') fireEvent.scroll(scroller);
      else deliverResize(scroller.querySelector('.chat-message-anchor')!);
      expect(scroller.scrollTop).toBe(2_600);
      expect(scrollToBottomButton()).toBeNull();
      deliverResize(scroller.querySelector('.chat-message-anchor')!);
      expect(scroller.scrollTop).toBe(2_600);
      expect(scrollToBottomButton()).toBeNull();
    },
  );

  test('late row growth follows the tail after successive one-pixel viewport clamps', () => {
    const { scroller, geometry } = renderList();
    clampScrollTop(scroller, geometry);
    fireEvent.scroll(scroller);
    geometry.clientHeight = 404;
    deliverResize(scroller);
    expect(scroller.scrollTop).toBe(1_596);
    geometry.clientHeight = 405;
    scroller.scrollTop = 1_595;
    fireEvent.scroll(scroller);
    geometry.clientHeight = 406;
    scroller.scrollTop = 1_594;
    geometry.scrollHeight = 2_147;
    fireEvent.scroll(scroller);
    expect(scroller.scrollTop).toBe(1_741);
    expect(scrollToBottomButton()).toBeNull();
    deliverResize(scroller.querySelector('.chat-message-anchor')!);
    expect(scroller.scrollTop).toBe(1_741);
    expect(scrollToBottomButton()).toBeNull();
  });

  test('a reader keeps their row when a row above it grows', () => {
    const { scroller, geometry } = renderList();
    readerScrollsTo(scroller, 350);
    expect(scrollToBottomButton()).not.toBeNull();
    // The row the reader is on starts 50px above the viewport (row 3 at 300).
    geometry.shift = 240;
    geometry.scrollHeight = 2_240;
    deliverResize(scroller.querySelector('.chat-message-anchor')!);
    expect(scroller.scrollTop).toBe(590);
  });
});

describe('a pinned transcript clamped by layout', () => {
  test.each(['wheel', 'touchStart', 'pointerDown', 'keyDown'] as const)(
    'fractional %s reader motion survives a recent clamped pin',
    (input) => {
      vi.useFakeTimers({ toFake: ['performance'] });
      const { scroller, geometry, base, rerender } = renderList();
      clampScrollTop(scroller, geometry);
      scroller.scrollTop = 1_599;
      deliverResize(scroller.querySelector('.chat-message-anchor')!);
      expect(scroller.scrollTop).toBe(1_600);
      fireEvent[input](scroller, {
        deltaY: -0.4,
        pointerType: 'mouse',
        button: 0,
        key: 'ArrowUp',
      });
      for (const top of [1_599.6, 1_599.2, 1_598.8]) {
        scroller.scrollTop = top;
        fireEvent.scroll(scroller);
      }
      geometry.scrollHeight = 2_050;
      rerender({
        activeSession: {
          ...base,
          messages: [
            ...base.messages.slice(0, -1),
            { role: 'assistant', content: 'a streamed token', timestamp: 9 },
          ],
        },
      });
      expect(scroller.scrollTop).toBe(1_598.8);
      expect(readerAway(scroller)).toBe(true);
    },
  );

  test('lands short with no reader input: re-pinned', () => {
    const { scroller } = renderList();
    scroller.scrollTop = 1_600;
    fireEvent.scroll(scroller);
    // A sibling measuring itself briefly gave the transcript more height;
    // the browser clamped scrollTop 21px short of the end.
    scroller.scrollTop = 1_579;
    fireEvent.scroll(scroller);
    expect(scroller.scrollTop).toBe(2_000);
    expect(scrollToBottomButton()).toBeNull();
  });

  test('keeps a virtualized tail pinned when geometry changes before a programmatic scroll settles', () => {
    const { scroller, geometry } = renderList({ activeSession: session(240) });
    expect(screen.getByTestId('virtualized-transcript-spacer')).toBeTruthy();
    clampScrollTop(scroller, geometry);

    geometry.clientHeight = 380;
    deliverResize(scroller);
    expect(scroller.scrollTop).toBe(1620);

    geometry.scrollHeight += 47;
    fireEvent.scroll(scroller);
    expect(scroller.scrollTop).toBe(1667);
    expect(scrollToBottomButton()).toBeNull();
  });

  test('the same small move from a wheel is the reader, not a clamp', () => {
    const { scroller } = renderList();
    scroller.scrollTop = 1_600;
    fireEvent.scroll(scroller);
    readerScrollsTo(scroller, 1_579);
    expect(scroller.scrollTop).toBe(1_579);
  });
});

describe('a finger on the transcript', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance'] });
  });

  /**
   * The order a browser dispatches for a touch drag: the pointer is
   * cancelled as soon as the finger starts panning, long before it lifts.
   */
  function fingerDown(scroller: HTMLElement) {
    fireEvent.pointerDown(scroller, { pointerType: 'touch' });
    fireEvent.touchStart(scroller);
    fireEvent.pointerCancel(window, { pointerType: 'touch' });
  }

  test('dragging up from the pinned end is the reader, not a clamp, while the finger is down', () => {
    const { scroller } = renderList();
    vi.advanceTimersByTime(2_000);
    fingerDown(scroller);
    for (const top of [1_595, 1_588, 1_580]) {
      scroller.scrollTop = top;
      fireEvent.scroll(scroller);
      expect(scroller.scrollTop).toBe(top);
    }
  });

  test('momentum after the finger lifts is the reader for as long as it moves, then ends', () => {
    const { scroller } = renderList();
    vi.advanceTimersByTime(2_000);
    fingerDown(scroller);
    fireEvent.touchEnd(window);
    // Momentum frames for 1.65s, longer than the lift's own grace: scrolls
    // with no input event, still carrying the reader up inside the 32px band.
    for (let frame = 0; frame < 11; frame += 1) {
      vi.advanceTimersByTime(150);
      const top = 1_598 - frame * 2;
      scroller.scrollTop = top;
      fireEvent.scroll(scroller);
      expect(scroller.scrollTop).toBe(top);
    }
    // Once it has stopped, a short landing with no input is a clamp again.
    vi.advanceTimersByTime(1_500);
    scroller.scrollTop = 1_579;
    fireEvent.scroll(scroller);
    expect(scroller.scrollTop).toBe(2_000);
  });

  test('a lift on a row that left the document still ends the touch', () => {
    const { scroller } = renderList();
    vi.advanceTimersByTime(2_000);
    const row = document.createElement('span');
    scroller.append(row);
    fireEvent.touchStart(row);
    // The virtualizer recycles the row mid-drag: its touchend never reaches
    // the window.
    row.remove();
    row.dispatchEvent(new Event('touchend'));
    vi.advanceTimersByTime(1_500);
    scroller.scrollTop = 1_579;
    fireEvent.scroll(scroller);
    expect(scroller.scrollTop).toBe(2_000);
  });

  test('one finger lifting while another stays down is still a touch', () => {
    const { scroller } = renderList();
    vi.advanceTimersByTime(2_000);
    fingerDown(scroller);
    const stillDown = new Event('touchend');
    Object.defineProperty(stillDown, 'touches', { value: [{}] });
    window.dispatchEvent(stillDown);
    vi.advanceTimersByTime(1_500);
    scroller.scrollTop = 1_590;
    fireEvent.scroll(scroller);
    expect(scroller.scrollTop).toBe(1_590);
  });

  test('a secondary press (context menu) does not hold the transcript', () => {
    const { scroller } = renderList();
    vi.advanceTimersByTime(2_000);
    fireEvent.pointerDown(scroller, { pointerType: 'mouse', button: 2 });
    // The context menu swallows the release.
    vi.advanceTimersByTime(1_500);
    scroller.scrollTop = 1_579;
    fireEvent.scroll(scroller);
    expect(scroller.scrollTop).toBe(2_000);
  });

  test('a fling that overshoots and settles back at the end stays pinned', () => {
    const { scroller } = renderList();
    vi.advanceTimersByTime(2_000);
    fingerDown(scroller);
    fireEvent.touchEnd(window);
    // Rubber-band: past the end, then back to it, all inside the momentum.
    for (const top of [1_612, 1_606, 1_600]) {
      vi.advanceTimersByTime(16);
      scroller.scrollTop = top;
      fireEvent.scroll(scroller);
    }
    expect(scrollToBottomButton()).toBeNull();
  });

  test('a clamp to the end while the reader acts (viewport growing) stays pinned', () => {
    const { scroller, geometry } = renderList();
    vi.advanceTimersByTime(2_000);
    fireEvent.pointerDown(scroller, { pointerType: 'mouse', button: 0 });
    fireEvent.pointerUp(window, { pointerType: 'mouse' });
    // The keyboard closes in sub-threshold steps; scrollTop clamps to the end.
    for (let step = 1; step <= 3; step += 1) {
      geometry.clientHeight = 400 + step * 2;
      scroller.scrollTop = 2_000 - geometry.clientHeight;
      fireEvent.scroll(scroller);
    }
    expect(scrollToBottomButton()).toBeNull();
  });

  for (const release of ['blur', 'contextmenu'] as const)
    test(`a press whose release is lost to ${release} does not hold the transcript`, () => {
      const { scroller } = renderList();
      vi.advanceTimersByTime(2_000);
      fireEvent.pointerDown(scroller, { pointerType: 'mouse', button: 0 });
      window.dispatchEvent(new Event(release));
      vi.advanceTimersByTime(1_500);
      scroller.scrollTop = 1_579;
      fireEvent.scroll(scroller);
      expect(scroller.scrollTop).toBe(2_000);
    });

  test('a slow drag up while an answer streams is not undone by the stream', () => {
    const { scroller, geometry, base, rerender } = renderList();
    vi.advanceTimersByTime(2_000);
    fingerDown(scroller);
    // Three pixels a frame: never past the 32px tolerance on its own.
    scroller.scrollTop = 1_597;
    fireEvent.scroll(scroller);
    geometry.scrollHeight = 2_050;
    rerender({
      activeSession: {
        ...base,
        messages: [
          ...base.messages.slice(0, -1),
          { role: 'assistant', content: 'a streamed token', timestamp: 9 },
        ],
      },
    });
    expect(scroller.scrollTop).toBe(1_597);
    expect(readerAway(scroller)).toBe(true);
  });

  const withDisclosure = {
    renderOverride: (message: { content?: string }, index: number) =>
      index === 9 ? (
        <DisclosureRow content={message.content} />
      ) : (
        <>{message.content}</>
      ),
  } as Props;
  /** The last row reports `height` from now on. */
  function lastRowGrowsTo(scroller: HTMLElement, height: number) {
    const rows = scroller.querySelectorAll<HTMLElement>('.chat-message-anchor');
    const last = rows[rows.length - 1]!;
    last.getBoundingClientRect = () => {
      const top = (rows.length - 1) * 100 - scroller.scrollTop;
      return { top, bottom: top + height, height } as DOMRect;
    };
    return last;
  }

  test.each([
    ['resize', 'return to end'],
    ['scroll before resize', 'return to end'],
    ['resize', 'close row'],
    ['scroll before resize', 'close row'],
  ])(
    'a row the reader opens near the end stays in place with %s, then %s',
    (delivery, ending) => {
      const { scroller, geometry, base, rerender } = renderList(withDisclosure);
      vi.advanceTimersByTime(2_000);
      scroller.scrollTop = 1_600;
      fireEvent.scroll(scroller);
      // A press on the last row's disclosure expands it: content grows below.
      fireEvent.pointerDown(screen.getByRole('button', { expanded: false }), {
        pointerType: 'mouse',
        button: 0,
      });
      fireEvent.pointerUp(window, { pointerType: 'mouse' });
      fireEvent.click(screen.getByRole('button', { expanded: false }));
      // Past the press's own scroll grace: only the interaction window holds.
      vi.advanceTimersByTime(600);
      geometry.scrollHeight = 2_300;
      const expandedRow = lastRowGrowsTo(scroller, 400);
      if (delivery === 'scroll before resize') {
        fireEvent.scroll(scroller);
        expect(scroller.scrollTop).toBe(1_600);
      }
      deliverResize(expandedRow);
      expect(scroller.scrollTop).toBe(1_600);
      // What it opened can finish rendering well after the interaction (a
      // code-split detail): the reader's row still stays where it is.
      vi.advanceTimersByTime(2_000);
      geometry.scrollHeight = 2_400;
      deliverResize(lastRowGrowsTo(scroller, 500));
      expect(scroller.scrollTop).toBe(1_600);
      if (ending === 'close row') {
        const toggle = screen.getByRole('button', { expanded: true });
        fireEvent.pointerDown(toggle, { pointerType: 'mouse', button: 0 });
        fireEvent.pointerUp(window, { pointerType: 'mouse' });
        fireEvent.click(toggle);
        geometry.scrollHeight = 2_000;
        deliverResize(lastRowGrowsTo(scroller, 100));
        vi.advanceTimersByTime(2_000);
        geometry.scrollHeight = 2_100;
        deliverResize(lastRowGrowsTo(scroller, 200));
        expect(scroller.scrollTop).toBe(2_100);
        expect(scrollToBottomButton()).toBeNull();
        return;
      }
      // A new answer arriving while held is not followed either.
      geometry.scrollHeight = 2_500;
      const answer = { role: 'assistant' as const, timestamp: 99 };
      rerender({
        ...withDisclosure,
        activeSession: {
          ...base,
          messages: [...base.messages, { ...answer, content: 'a new answer' }],
        },
      });
      expect(scroller.scrollTop).toBe(1_600);
      // Back at the end, new content is followed again.
      fireEvent.wheel(scroller, { deltaY: 500 });
      scroller.scrollTop = 2_500 - geometry.clientHeight;
      fireEvent.scroll(scroller);
      geometry.scrollHeight = 2_700;
      rerender({
        ...withDisclosure,
        activeSession: {
          ...base,
          messages: [
            ...base.messages,
            { ...answer, content: 'a new answer' },
            { ...answer, content: 'another answer', timestamp: 100 },
          ],
        },
      });
      expect(scroller.scrollTop).toBe(2_700);
    },
  );

  test('untouched late growth is followed, after an incidental press too', () => {
    const { scroller, geometry } = renderList(withDisclosure);
    vi.advanceTimersByTime(2_000);
    scroller.scrollTop = 1_600;
    fireEvent.scroll(scroller);
    // A press on text, not a disclosure.
    fireEvent.pointerDown(scroller.querySelector('.chat-message-anchor')!, {
      pointerType: 'mouse',
      button: 0,
    });
    fireEvent.pointerUp(window, { pointerType: 'mouse' });
    vi.advanceTimersByTime(600);
    geometry.scrollHeight = 2_300;
    fireEvent.scroll(scroller);
    expect(scroller.scrollTop).toBe(1_600);
    deliverResize(lastRowGrowsTo(scroller, 400));
    // Inside the interaction window nothing moves...
    expect(scroller.scrollTop).toBe(1_600);
    // ...and growth after it is the content's own: followed.
    vi.advanceTimersByTime(2_000);
    geometry.scrollHeight = 2_400;
    deliverResize(lastRowGrowsTo(scroller, 500));
    expect(scroller.scrollTop).toBe(2_400);
  });
});
