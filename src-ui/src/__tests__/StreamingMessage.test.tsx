/**
 * @vitest-environment jsdom
 */

import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const useStreamingContent = vi.fn();
const mobile = vi.hoisted(() => ({ current: false }));
vi.mock('../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => mobile.current,
}));

vi.mock('../hooks/useStreamingContent', () => ({
  useStreamingContent: (sessionId: string) => useStreamingContent(sessionId),
}));

import {
  SmoothRevealCursor,
  type SmoothRevealFrameSource,
  useSmoothRevealText,
} from '../components/chat/SmoothStreamingMessage';
import { StreamingMessage } from '../components/chat/StreamingMessage';
import { activeChatsStore } from '../contexts/active-chats-store';
import { handleTurnStartedEvent } from '../hooks/orchestration/turnHandlers';

describe('StreamingMessage', () => {
  beforeEach(() => {
    useStreamingContent.mockReset();
    mobile.current = false;
  });

  afterEach(() => vi.unstubAllGlobals());

  test('committing the live text part preserves its mounted highlighted code', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const text = '```ts\nconst value = 1;\n```';
    useStreamingContent.mockReturnValue({
      streamingText: text,
      hasContent: true,
      contentRevision: 1,
      contentParts: [],
    });
    const tree = () => (
      <StreamingMessage
        sessionId="commit-text"
        agentIcon={<div>AI</div>}
        agentIconStyle={{}}
        fontSize={14}
      />
    );
    const view = render(tree());
    await waitFor(() =>
      expect(view.container.querySelector('pre code')).not.toBeNull(),
    );
    const code = view.container.querySelector('pre code');
    expect(code?.textContent).toContain('const value = 1;');
    useStreamingContent.mockReturnValue({
      streamingText: 'Next paragraph',
      hasContent: true,
      contentRevision: 2,
      contentParts: [{ type: 'text', content: text }],
    });
    view.rerender(tree());
    await screen.findByText('Next paragraph');
    expect(view.container.querySelector('pre code')).toBe(code);
  });

  describe('while the composer pill carries the turn status', () => {
    const tree = (sessionId: string) => (
      <StreamingMessage
        sessionId={sessionId}
        agentIcon={<div>AI</div>}
        agentIconStyle={{}}
        fontSize={14}
        suppressActivity
        attributionAgent={{ name: 'Station' }}
        renderToolCall={(part, index) => (
          <div key={index}>tool {String(part.toolName)}</div>
        )}
        renderReasoning={(content, index) => <div key={index}>{content}</div>}
      />
    );

    test('draws no assistant card before the first content, then shows it once text arrives', () => {
      useStreamingContent.mockReturnValue({
        streamingText: '',
        hasContent: false,
        contentRevision: 0,
        contentParts: [],
      });
      const view = render(tree('pre-content'));
      expect(view.container.querySelector('.streaming-message')).toBeNull();
      expect(screen.queryByText('Station')).toBeNull();

      useStreamingContent.mockReturnValue({
        streamingText: 'First words',
        hasContent: true,
        contentRevision: 1,
        contentParts: [],
      });
      view.rerender(tree('pre-content'));
      expect(view.container.querySelector('.streaming-message')).not.toBeNull();
      expect(screen.getByText('First words')).toBeTruthy();
    });

    test('a tool row or reasoning counts as content; whitespace does not', () => {
      useStreamingContent.mockReturnValue({
        streamingText: '\n\n',
        hasContent: true,
        contentRevision: 1,
        contentParts: [],
      });
      const view = render(tree('whitespace'));
      expect(view.container.querySelector('.streaming-message')).toBeNull();

      useStreamingContent.mockReturnValue({
        streamingText: '',
        hasContent: true,
        contentRevision: 2,
        contentParts: [
          { type: 'tool-invocation', toolName: 'read_file', toolCallId: 'c1' },
        ],
      });
      view.rerender(tree('whitespace'));
      expect(screen.getByText('tool read_file')).toBeTruthy();

      useStreamingContent.mockReturnValue({
        streamingText: '',
        hasContent: true,
        contentRevision: 3,
        contentParts: [{ type: 'reasoning', content: 'Thinking it over' }],
      });
      view.rerender(tree('whitespace'));
      expect(screen.getByText('Thinking it over')).toBeTruthy();
    });
  });

  test('without a status pill the pre-content row still shows its working line', () => {
    useStreamingContent.mockReturnValue({
      streamingText: '',
      hasContent: false,
      contentRevision: 0,
      contentParts: [],
    });
    const view = render(
      <StreamingMessage
        sessionId="no-pill"
        agentIcon={<div>AI</div>}
        agentIconStyle={{}}
        fontSize={14}
      />,
    );
    expect(view.container.querySelector('.streaming-message')).not.toBeNull();
    expect(screen.getByRole('status')).toBeTruthy();
  });

  test('mobile streaming uses the same compact message layout and omits elapsed wording', () => {
    mobile.current = true;
    useStreamingContent.mockReturnValue({
      streamingText: '',
      hasContent: false,
      contentRevision: 0,
      contentParts: [],
    });
    const view = render(
      <StreamingMessage
        sessionId="mobile"
        agentIcon={<div>Avatar</div>}
        agentIconStyle={{}}
        fontSize={14}
        attributionAgent={{ name: 'Codex' }}
        turnStartedAt={Date.now()}
      />,
    );
    expect(
      view.container.querySelector('.streaming-message.message-row--compact'),
    ).not.toBeNull();
    expect(screen.queryByText('Avatar')).toBeNull();
    expect(screen.queryByText('Codex')).toBeNull();
    expect(view.container.textContent).not.toContain('Elapsed');
    expect(view.container.textContent).toContain('0s');
  });

  test('the ordinary renderer is a true pass-through with no frame callback', () => {
    const requestFrame = vi.fn();
    vi.stubGlobal('requestAnimationFrame', requestFrame);
    useStreamingContent.mockReturnValue({
      streamingText: 'arrived text',
      hasContent: true,
      contentRevision: 1,
      contentParts: [],
    });

    render(
      <StreamingMessage
        sessionId="session-pass-through"
        agentIcon={<div>AI</div>}
        agentIconStyle={{}}
        fontSize={14}
      />,
    );

    expect(screen.getByText('arrived text')).toBeTruthy();
    expect(requestFrame).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  test('renders tool progress status for a running tool with progress text', () => {
    useStreamingContent.mockReturnValue({
      streamingText: '',
      hasContent: true,
      contentRevision: 1,
      contentParts: [
        {
          type: 'tool-invocation',
          toolCallId: 'tool-1',
          toolName: 'search_files',
          state: 'running',
          progressMessage: 'Scanning project files',
        },
      ],
    });

    render(
      <StreamingMessage
        sessionId="session-1"
        agentIcon={<div>AI</div>}
        agentIconStyle={{}}
        fontSize={14}
      />,
    );

    expect(screen.getByRole('status').textContent).toContain(
      'Scanning project files',
    );
    expect(screen.getByTitle('search files')).toBeTruthy();
  });

  test('renders fallback progress text for a running tool without progress text', () => {
    useStreamingContent.mockReturnValue({
      streamingText: '',
      hasContent: true,
      contentRevision: 1,
      contentParts: [
        {
          type: 'tool-invocation',
          toolCallId: 'tool-2',
          toolName: 'run_tests',
          state: 'running',
        },
      ],
    });

    render(
      <StreamingMessage
        sessionId="session-2"
        agentIcon={<div>AI</div>}
        agentIconStyle={{}}
        fontSize={14}
      />,
    );

    // The running row's own words, not "Working · run tests".
    expect(screen.getByRole('status').textContent).toContain(
      'Running run tests',
    );
  });

  test('a running-state call waiting on approval is not reported as running', () => {
    // The row reads "Awaiting approval" (`isToolCallActive` is false); the
    // streaming status must not claim the tool is running.
    useStreamingContent.mockReturnValue({
      streamingText: '',
      hasContent: true,
      contentRevision: 1,
      contentParts: [
        {
          type: 'tool-invocation',
          toolCallId: 'tool-3',
          toolName: 'run_tests',
          state: 'running',
          needsApproval: true,
          approvalId: 'approval-3',
        },
      ],
    });

    render(
      <StreamingMessage
        sessionId="session-3"
        agentIcon={<div>AI</div>}
        agentIconStyle={{}}
        fontSize={14}
      />,
    );

    // Neither the running label nor the older "Working · <tool>" form.
    expect(screen.getByRole('status').textContent).not.toContain(
      'Running run tests',
    );
    expect(document.body.textContent).not.toContain('Working · run tests');
  });

  test('renders ui blocks emitted from tool output parts', async () => {
    useStreamingContent.mockReturnValue({
      streamingText: '',
      hasContent: true,
      contentRevision: 1,
      contentParts: [
        {
          type: 'ui-block',
          uiBlock: {
            type: 'card',
            title: 'Build Summary',
            body: 'All checks passed',
            fields: [{ label: 'Coverage', value: '98%' }],
          },
        },
      ],
    });

    render(
      <StreamingMessage
        sessionId="session-3"
        agentIcon={<div>AI</div>}
        agentIconStyle={{}}
        fontSize={14}
      />,
    );

    expect(await screen.findByText('Build Summary')).toBeTruthy();
    expect(screen.getByText('All checks passed')).toBeTruthy();
    expect(screen.getByText('98%')).toBeTruthy();
  });

  test('notifies scroll ownership from the cheap content revision without concatenating transcript text', () => {
    const onContentChange = vi.fn();
    useStreamingContent.mockReturnValue({
      streamingText: 'same length',
      hasContent: true,
      contentRevision: 1,
      contentParts: [],
    });
    const view = render(
      <StreamingMessage
        sessionId="session-growth"
        agentIcon={<div>AI</div>}
        agentIconStyle={{}}
        fontSize={14}
        onContentChange={onContentChange}
      />,
    );
    expect(onContentChange).toHaveBeenCalledTimes(1);

    useStreamingContent.mockReturnValue({
      streamingText: 'same length',
      hasContent: true,
      contentRevision: 2,
      contentParts: [],
    });
    view.rerender(
      <StreamingMessage
        sessionId="session-growth"
        agentIcon={<div>AI</div>}
        agentIconStyle={{}}
        fontSize={14}
        onContentChange={onContentChange}
      />,
    );
    expect(onContentChange).toHaveBeenCalledTimes(2);
  });

  describe('station#1424 review fix (S3, then round 3 NEW-1): attribution renders from the first streaming frame, with the SAME fields a persisted row shows', () => {
    beforeEach(() => {
      useStreamingContent.mockReturnValue({
        streamingText: 'Working on it…',
        hasContent: true,
        contentRevision: 1,
        contentParts: [],
      });
    });

    test('renders the live agent identity and owner chip while still streaming — not only once the turn settles into a persisted row', () => {
      render(
        <StreamingMessage
          sessionId="session-4"
          agentIcon={<div>AI</div>}
          agentIconStyle={{}}
          fontSize={14}
          attributionAgent={{ name: 'Release Reviewer' }}
          owner={{ id: 'casey', label: 'Casey Example' }}
        />,
      );
      expect(screen.getByText('Release Reviewer')).toBeTruthy();
      expect(screen.getByText(/via Casey Example/)).toBeTruthy();
    });

    test('station#1424 review round 3 (NEW-1): never renders an engine chip while streaming — no `engine` prop exists on this component any more, so there is nothing that could assert an engine identity here only to retract it once the row persists', () => {
      const { container } = render(
        <StreamingMessage
          sessionId="session-4b"
          agentIcon={<div>AI</div>}
          agentIconStyle={{}}
          fontSize={14}
          attributionAgent={{ name: 'Release Reviewer' }}
          owner={{ id: 'casey', label: 'Casey Example' }}
        />,
      );
      expect(container.querySelector('.engine-chip')).toBeNull();
    });

    test('renders no attribution strip at all when none of the props are supplied (default call sites unaffected)', () => {
      const { container } = render(
        <StreamingMessage
          sessionId="session-5"
          agentIcon={<div>AI</div>}
          agentIconStyle={{}}
          fontSize={14}
        />,
      );
      expect(container.querySelector('.message-attribution')).toBeNull();
    });
  });

  test.each([false, true])(
    'a whitespace-only delta keeps reasoning expanded without a tool renderer (with tool: %s)',
    (withTool) => {
      // The streaming consumer derives `hasAnswerText` itself and hands it to
      // the reasoning disclosure. Models routinely emit "\n\n" as the first
      // delta after a reasoning block: treating that as an answer collapses the
      // reasoning while the answer area is still visually empty. Asserted on
      // the value StreamingMessage actually passes down, since MessageContent
      // (the settled consumer) has its own already-trimmed derivation and
      // cannot witness this defect.
      const seen: boolean[] = [];
      const renderReasoning = (
        _content: string,
        index: number,
        hasAnswerText: boolean,
      ) => {
        seen.push(hasAnswerText);
        return <span key={index}>reasoning</span>;
      };

      useStreamingContent.mockReturnValue({
        streamingText: '\n\n',
        hasContent: true,
        contentRevision: 1,
        contentParts: [
          { type: 'reasoning', content: 'weighing the options' },
          ...(withTool
            ? [
                {
                  type: 'tool-invocation',
                  toolCallId: 'quiet-tool',
                  toolName: 'Read',
                  state: 'completed',
                },
              ]
            : []),
        ],
      });

      render(
        <StreamingMessage
          sessionId="session-ws"
          agentIcon={<div>AI</div>}
          agentIconStyle={{}}
          fontSize={14}
          showReasoning
          renderReasoning={renderReasoning}
        />,
      );

      expect(seen).toContain(false);
      expect(seen).not.toContain(true);
    },
  );

  test('a real first token IS an answer (station#55)', () => {
    const seen: boolean[] = [];
    useStreamingContent.mockReturnValue({
      streamingText: 'pong',
      hasContent: true,
      contentRevision: 2,
      contentParts: [{ type: 'reasoning', content: 'weighing the options' }],
    });

    render(
      <StreamingMessage
        sessionId="session-answer"
        agentIcon={<div>AI</div>}
        agentIconStyle={{}}
        fontSize={14}
        showReasoning
        renderReasoning={(_c, index, hasAnswerText) => {
          seen.push(hasAnswerText);
          return <span key={index}>reasoning</span>;
        }}
      />,
    );

    expect(seen).toContain(true);
  });
});

describe('station#585 smooth reveal cursor', () => {
  test('derives target rate from backlog and slews toward it with tau 0.15', () => {
    const cursor = new SmoothRevealCursor();
    cursor.updateAvailable(100, 0);

    const snapshot = cursor.advance(150);
    // 100 chars over a 0.4 s window targets 250 cps; one 0.15 s tau from the
    // 50 cps floor reaches 50 + 200 * (1 - e^-1).
    expect(snapshot.rateCharsPerSecond).toBeCloseTo(176.4241, 4);
    expect(snapshot.visibleLength).toBe(26);
  });

  test('clamps a small backlog to the 50 cps floor', () => {
    const cursor = new SmoothRevealCursor();
    cursor.updateAvailable(10, 0);

    const snapshot = cursor.advance(100);

    expect(snapshot.rateCharsPerSecond).toBe(50);
    expect(snapshot.visibleLength).toBe(5);
  });

  test('clamps a large backlog to the 600 cps ceiling', () => {
    const cursor = new SmoothRevealCursor();
    cursor.updateAvailable(10_000, 0);

    const snapshot = cursor.advance(2_000);

    expect(snapshot.rateCharsPerSecond).toBeCloseTo(600, 2);
    expect(snapshot.rateCharsPerSecond).toBeLessThanOrEqual(600);
  });

  test('drains every remaining character at the 2.5 second escape hatch', () => {
    const cursor = new SmoothRevealCursor();
    cursor.updateAvailable(10_000, 0);

    const beforeEscape = cursor.advance(2_499);
    expect(beforeEscape.visibleLength).toBeLessThan(10_000);
    expect(beforeEscape.needsFrame).toBe(true);

    const escaped = cursor.advance(2_500);
    expect(escaped.visibleLength).toBe(10_000);
    expect(escaped.needsFrame).toBe(false);
  });

  test('publishes React state only when the floored cursor advances', () => {
    let now = 0;
    const callbacks: ((time: number) => void)[] = [];
    const frames: SmoothRevealFrameSource = {
      now: () => now,
      request: vi.fn((callback: (time: number) => void) => {
        callbacks.push(callback);
        return callbacks.length;
      }),
      cancel: vi.fn(),
    };
    const hook = renderHook(() => useSmoothRevealText('x'.repeat(100), frames));

    expect(hook.result.current).toEqual({ text: '', revision: 0 });
    expect(frames.request).toHaveBeenCalledTimes(1);

    act(() => {
      now = 1;
      callbacks.shift()?.(now);
    });
    expect(hook.result.current).toEqual({ text: '', revision: 0 });

    act(() => {
      now = 20;
      callbacks.shift()?.(now);
    });
    expect(hook.result.current.revision).toBe(1);
    expect(hook.result.current.text.length).toBe(1);
  });
});

/**
 * #2304: "Working for MM:SS" used to count from the streaming row's MOUNT, so
 * any remount (navigating away and back, dock teardown, a virtualizer drop)
 * restarted a 12-minute turn at 0:00. The count now derives from the
 * server's `turn.started.createdAt`, stamped by the real turn handler. The
 * server start is deliberately 12 minutes BEFORE the fake clock's "now" (the
 * mount time): a test seeding the start from the component's own clock could
 * not tell the two derivations apart.
 */
describe('working clock reads the turn start, not the mount (#2304)', () => {
  const chatId = 'working-clock-2304';
  const now = Date.parse('2026-09-22T12:12:00.000Z');
  const serverStart = '2026-09-22T12:00:00.000Z';

  beforeEach(() => {
    vi.useFakeTimers({ now });
    useStreamingContent.mockReset();
    mobile.current = false;
    useStreamingContent.mockReturnValue({
      streamingText: '',
      hasContent: false,
      contentRevision: 0,
      contentParts: [],
    });
    activeChatsStore.initChat(chatId, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Working clock',
    });
  });

  afterEach(() => {
    activeChatsStore.removeChat(chatId);
    vi.useRealTimers();
  });

  function row(turnStartedAt: number | undefined, statusLabel?: string) {
    return (
      <StreamingMessage
        sessionId={chatId}
        agentIcon={<div />}
        agentIconStyle={{}}
        fontSize={14}
        turnStartedAt={turnStartedAt}
        statusLabel={statusLabel}
      />
    );
  }

  function renderRow(turnStartedAt: number | undefined, statusLabel?: string) {
    return render(row(turnStartedAt, statusLabel));
  }

  /** The working line with no duration: the label, and no m:ss anywhere. */
  function expectNoDuration(view: { container: HTMLElement }) {
    expect(view.container.textContent).toContain('Working…');
    expect(view.container.textContent).not.toMatch(/\d+(?:h|m|s)\b/u);
  }

  function stampTurn() {
    handleTurnStartedEvent({
      eventId: 'turn-started-2304',
      method: 'turn.started',
      provider: 'codex',
      threadId: chatId,
      turnId: 'turn-2304',
      createdAt: serverStart,
      prompt: 'why did you stop?',
    });
    return activeChatsStore.getSnapshot()[chatId]?.openTurnStartedAt;
  }

  test('a row mounted 12 minutes into the turn reads 12m 0s, and a remount keeps counting', () => {
    const turnStartedAt = stampTurn();
    expect(turnStartedAt).toBe(Date.parse(serverStart));

    const first = renderRow(turnStartedAt);
    expect(first.container.textContent).toContain('Working for 12m 0s');
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(first.container.textContent).toContain('Working for 12m 3s');
    first.unmount();

    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    const remounted = renderRow(
      activeChatsStore.getSnapshot()[chatId]?.openTurnStartedAt,
    );
    expect(remounted.container.textContent).toContain('Working for 12m 5s');
    expect(remounted.container.textContent).not.toContain('Working for 0s');
    remounted.unmount();
  });

  test('closing the turn fold clears the start, so the next turn cannot inherit it', () => {
    expect(stampTurn()).toBe(Date.parse(serverStart));
    activeChatsStore.updateChat(chatId, { orchestrationTurnOpen: false });
    expect(
      activeChatsStore.getSnapshot()[chatId]?.openTurnStartedAt,
    ).toBeUndefined();
  });

  test('a server start ahead of this clock reads 0s, never negative time', () => {
    const view = renderRow(now + 30_000);
    expect(view.container.textContent).toContain('Working for 0s');
    expect(view.container.textContent).not.toContain('-');
    view.unmount();
  });

  // The wait clock itself still counts from this row's mount, a known
  // limitation; these tests pin only what stays true once it is fixed.
  test.todo(
    'a status-labelled wait counts from the approval request, not the row mount',
  );

  test('a status-labelled wait never reads the turn duration', () => {
    const view = renderRow(Date.parse(serverStart), 'Waiting for approval');
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(view.container.textContent).toContain('Waiting for approval · 4s');
    expect(view.container.textContent).not.toContain('12m 4s');
    view.unmount();
  });

  test('rule 3: a row with no known start states no duration', () => {
    const view = renderRow(undefined);
    expectNoDuration(view);
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expectNoDuration(view);
    view.unmount();
  });

  test('rule 3: a cleared start shows no duration until one returns, then the true duration', () => {
    // F2's shape: the row mounted an hour into turn 1.
    const view = renderRow(now - 3_600_000);
    expect(view.container.textContent).toContain('Working for 1h');
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    // A catch-up clears the start; the row cannot tell whether turn 1 is
    // still running or turn 2 started in the gap.
    view.rerender(row(undefined));
    expectNoDuration(view);
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expectNoDuration(view);
    // The reseed says the SAME turn is still running: its true duration.
    view.rerender(row(now - 3_600_000));
    expect(view.container.textContent).toContain('Working for 1h 1m');
    view.rerender(row(undefined));
    // … or a different turn started 35s ago: that turn's duration.
    view.rerender(row(Date.now() - 35_000));
    expect(view.container.textContent).toContain('Working for 35s');
    view.unmount();
  });

  test("rule 1: a mounted row that sees the next turn's start reads that turn", () => {
    const view = renderRow(Date.parse(serverStart));
    expect(view.container.textContent).toContain('Working for 12m 0s');
    act(() => {
      vi.advanceTimersByTime(600_000);
    });
    view.rerender(row(Date.now() - 5_000));
    expect(view.container.textContent).toContain('Working for 5s');
    view.unmount();
  });

  test("the sender's row states no duration before turn.started, then counts from the server start", () => {
    // Mounted at send: no start exists yet, so no count exists to jump back.
    const view = renderRow(undefined);
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expectNoDuration(view);
    // turn.started lands with the server's start: counting begins there.
    view.rerender(row(Date.now()));
    expect(view.container.textContent).toContain('Working for 0s');
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(view.container.textContent).toContain('Working for 2s');
    view.unmount();
  });

  test('a status-labelled wait does not restart across a same-turn reconnect', () => {
    const view = renderRow(Date.parse(serverStart), 'Waiting for approval');
    act(() => {
      vi.advanceTimersByTime(300_000);
    });
    view.rerender(row(undefined, 'Waiting for approval'));
    view.rerender(row(Date.parse(serverStart), 'Waiting for approval'));
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(view.container.textContent).toContain(
      'Waiting for approval · 5m 2s',
    );
    expect(view.container.textContent).not.toContain(
      'Waiting for approval · 0s',
    );
    expect(view.container.textContent).not.toContain('17m 2s');
    view.unmount();
  });
});

test('profiles mounted smooth reveal on a 120 Hz frame source', () => {
  let now = 0;
  let next: ((time: number) => void) | null = null;
  const frames: SmoothRevealFrameSource = {
    now: () => now,
    request: (callback) => {
      next = callback;
      return 1;
    },
    cancel: () => {
      next = null;
    },
  };
  const mounted = renderHook(() =>
    useSmoothRevealText('x'.repeat(10000), frames),
  );
  for (let frame = 1; frame <= 240; frame++) {
    act(() => {
      now = (frame * 1000) / 120;
      next?.(now);
    });
  }
  process.stdout.write(
    `SMOOTH_PROFILE ${JSON.stringify({ updates: mounted.result.current.revision, visible: mounted.result.current.text.length })}\n`,
  );
  expect(mounted.result.current.text.length).toBeGreaterThan(0);
  expect(mounted.result.current.revision).toBeLessThanOrEqual(61);
  act(() => {
    now = 2500;
    next?.(now);
  });
  expect(mounted.result.current.text).toBe('x'.repeat(10000));
  mounted.unmount();
});
