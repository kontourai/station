/**
 * @vitest-environment jsdom
 */

import { ConnectionsProvider } from '@kontourai/station-connect';
import type { ChildWorkItem } from '@kontourai/station-contracts/child-work';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render as renderUI,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import capturedCodexEvents from './fixtures/codex-subagent-transcript-events.json';

const { authenticatedFetch, openPreview } = vi.hoisted(() => ({
  authenticatedFetch: vi.fn(),
  openPreview: vi.fn(),
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authenticatedFetch,
}));
vi.mock('../contexts/PreviewContext', () => ({
  usePreview: () => ({ openPreview }),
}));

vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));

const useStreamingContent = vi.fn();
vi.mock('../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => false,
}));
vi.mock('../hooks/useStreamingContent', () => ({
  useStreamingContent: (sessionId: string) => useStreamingContent(sessionId),
}));

import { resetAttachmentObjectUrls } from '../components/chat/attachment-object-urls';
import {
  MessageContent,
  TranscriptParts,
  useTranscriptParts,
} from '../components/chat/message-bubble/MessageContent';
import { StreamingMessage } from '../components/chat/StreamingMessage';
import { SubagentCardsForCalls } from '../components/chat/SubagentTranscriptCard';
import {
  TranscriptChildrenContext,
  TranscriptTurnContext,
} from '../components/chat/transcript-child-work';
import { foldTranscriptChildren } from '../components/chat/transcriptChildProjection';
import type { ChatContentPart } from '../contexts/active-chats-state';

const THREAD = 'claude-session-1';
const TOOL_CALL = 'toolu_agent_1';
const queryClient = new QueryClient();

function render(ui: ReactNode) {
  return renderUI(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <ConnectionsProvider seedDefault={false}>
          {children}
        </ConnectionsProvider>
      </QueryClientProvider>
    ),
  });
}

const child: ChildWorkItem = {
  producer: 'engine-subagent',
  reporterThreadId: THREAD,
  childId: 'a1b2c3',
  status: 'running',
  parent: { toolCallId: TOOL_CALL, turnId: 'turn-1' },
  title: 'Survey the decision records',
  kindLabel: 'Explore',
  model: { id: 'claude-haiku-5', source: 'subagent-reply' },
  backgrounded: false,
  startedAt: '2026-10-14T14:25:00.000Z',
  controls: { stop: 'provider-task-stop' },
};

function events(): { sequence: number; event: CanonicalRuntimeEvent }[] {
  return [
    {
      sequence: -1,
      event: {
        eventId: 'turn-start',
        provider: 'claude',
        threadId: THREAD,
        createdAt: child.startedAt!,
        method: 'turn.started',
        turnId: 'turn-1',
        prompt: 'Survey records',
      },
    },
    {
      sequence: 0,
      event: {
        eventId: 'tool-start',
        itemId: TOOL_CALL,
        provider: 'claude',
        threadId: THREAD,
        createdAt: child.startedAt!,
        method: 'tool.started',
        turnId: 'turn-1',
        toolCallId: TOOL_CALL,
        toolName: 'Agent',
        arguments: {},
      },
    },
    {
      sequence: 1,
      event: {
        eventId: 'evt-1',
        provider: 'claude',
        threadId: THREAD,
        createdAt: '2026-10-14T14:25:00.000Z',
        method: 'child-work.updated',
        delta: {
          kind: 'snapshot',
          producer: 'engine-subagent',
          reporterThreadId: THREAD,
          running: [child],
        },
      },
    },
    {
      sequence: 2,
      event: {
        eventId: 'evt-2',
        provider: 'claude',
        threadId: THREAD,
        createdAt: '2026-10-14T14:25:30.000Z',
        method: 'child-work.updated',
        delta: {
          kind: 'settle',
          producer: 'engine-subagent',
          reporterThreadId: THREAD,
          childId: 'a1b2c3',
          status: 'failed',
          result: {
            summary: 'Could not read docs/decisions: permission denied',
          },
          identity: {
            parent: child.parent,
            title: child.title,
            kindLabel: child.kindLabel,
            model: child.model,
            startedAt: child.startedAt,
            endedAt: '2026-10-14T14:25:30.000Z',
          },
        },
      },
    },
  ];
}

const toolPart = {
  type: 'tool-invocation',
  toolCallId: TOOL_CALL,
  toolName: 'Agent',
  state: 'result',
  args: { description: child.title, subagent_type: 'Explore' },
  result: 'Agent failed.',
};

const NO_APP_TOOLS = new Set<string>();

function Dispatch({ parts }: { parts: ChatContentPart[] }) {
  const transcript = useTranscriptParts(parts, NO_APP_TOOLS, false);
  return (
    <TranscriptParts
      transcript={transcript}
      contentParts={parts}
      messageKey="shared-dispatch"
      chatFontSize={14}
      showReasoning={false}
      hasAnswerText={false}
      renderToolCall={(part, index) => <div key={index}>{part.toolCallId}</div>}
    />
  );
}
afterEach(() => {
  cleanup();
  resetAttachmentObjectUrls();
  queryClient.clear();
  useStreamingContent.mockReset();
});

describe('transcript dispatch and child work', () => {
  test('a second child preserves an expanded card and its keyboard focus', () => {
    const tree = (items: ChildWorkItem[]) => (
      <TranscriptChildrenContext.Provider
        value={
          new Map(
            items.map((item) => [
              item.childId,
              { item, toolAnchor: true, provider: 'claude' },
            ]),
          )
        }
      >
        <SubagentCardsForCalls calls={[{ part: toolPart, index: 0 }]} />
      </TranscriptChildrenContext.Provider>
    );
    const first = { ...child, progress: 'Reading the decision records' };
    const view = render(tree([first]));
    const disclosure = screen.getByRole('button', { expanded: false });
    disclosure.focus();
    fireEvent.click(disclosure);
    expect(screen.getByText('Reading the decision records')).toBeTruthy();
    view.rerender(
      tree([first, { ...child, childId: 'second', title: 'Second review' }]),
    );
    expect(document.activeElement).toBe(disclosure);
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    expect(
      screen
        .getByRole('button', { name: /2 subagents/ })
        .getAttribute('aria-expanded'),
    ).toBe('true');
    expect(screen.getByText('Second review')).toBeTruthy();
  });

  test('settled phone folding keeps separate spawn runs out of one roster', () => {
    const other = {
      ...child,
      childId: 'second',
      title: 'Second review',
      parent: { toolCallId: 'toolu_second', turnId: 'turn-1' },
    };
    const tree = (foldWork: boolean) => (
      <TranscriptChildrenContext.Provider
        value={
          new Map(
            [child, other].map((item) => [
              item.childId,
              { item, toolAnchor: true, provider: 'claude' },
            ]),
          )
        }
      >
        <MessageContent
          contentParts={[
            toolPart,
            {
              type: 'text',
              content: 'A separate decision before the next child.',
            },
            { ...toolPart, toolCallId: 'toolu_second' },
            { type: 'text', content: 'Both reviews are underway.' },
          ]}
          textContent=""
          chatFontSize={14}
          showReasoning={false}
          showToolDetails={false}
          isStreamingMessage={false}
          foldWork={foldWork}
        />
      </TranscriptChildrenContext.Provider>
    );
    const view = render(tree(false));
    const second = within(screen.getAllByTestId('subagent-card')[1]).getByRole(
      'button',
      { expanded: false },
    );
    second.focus();
    fireEvent.click(second);
    view.rerender(tree(true));
    expect(document.activeElement).toBe(second);
    expect(second.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByTestId('subagent-card')).toHaveLength(2);
    expect(screen.queryByText('2 subagents')).toBeNull();
  });

  test('Codex streaming text keeps a spawned card between pre-spawn and post-spawn prose before the turn settles', () => {
    const captured = capturedCodexEvents[0];
    const spawnAt = captured.findIndex(
      (event) => event.method === 'child-work.updated',
    );
    const children = foldTranscriptChildren(
      captured
        .slice(0, spawnAt + 1)
        .map((event) => ({ event: event as CanonicalRuntimeEvent })),
    );
    const before = captured
      .slice(0, spawnAt)
      .filter((event) => event.method === 'content.text-delta')
      .map((event) => ('delta' in event ? event.delta : ''))
      .join('');
    useStreamingContent.mockReturnValue({
      streamingText: `${before}After spawning the child.`,
      hasContent: true,
      contentRevision: 1,
      contentParts: [],
    });
    render(
      <TranscriptChildrenContext.Provider value={children}>
        <TranscriptTurnContext.Provider
          value={{
            threadId: 'thread-codex',
            turnId: '00000000-0000-7000-8000-000000000002',
          }}
        >
          <StreamingMessage
            sessionId="chat-tab"
            agentIcon={<span>AI</span>}
            agentIconStyle={{}}
            fontSize={14}
          />
        </TranscriptTurnContext.Provider>
      </TranscriptChildrenContext.Provider>,
    );
    const card = screen.getByTestId('subagent-card');
    expect(within(card).getByText('Working')).toBeTruthy();
    const text = document.body.textContent ?? '';
    const cardAt = text.indexOf(card.textContent ?? '');
    expect(cardAt).toBeGreaterThan(text.indexOf(before));
    expect(text.indexOf('After spawning the child.')).toBeGreaterThan(cardAt);
  });

  test('a live whole-turn row keeps the Codex spawn before and after a same-turn steer', () => {
    const captured = capturedCodexEvents[0];
    const spawnAt = captured.findIndex(
      (event) => event.method === 'child-work.updated',
    );
    const turnId = '00000000-0000-7000-8000-000000000002';
    const envelope = {
      provider: 'codex' as const,
      threadId: 'thread-codex',
      createdAt: captured[0].createdAt,
      turnId,
    };
    const start: CanonicalRuntimeEvent = {
      ...envelope,
      eventId: 'start',
      method: 'turn.started',
      prompt: 'Start',
    };
    const steer: CanonicalRuntimeEvent = {
      ...envelope,
      eventId: 'steer',
      method: 'turn.started',
      inputKind: 'steer',
      prompt: 'Change direction',
    };
    const before = captured
      .slice(0, spawnAt)
      .filter((event) => event.method === 'content.text-delta')
      .map((event) => ('delta' in event ? event.delta : ''))
      .join('');
    useStreamingContent.mockReturnValue({
      streamingText: `${before}Still working.`,
      hasContent: true,
      contentRevision: 1,
      contentParts: [],
    });
    const tree = (steered: boolean) => (
      <TranscriptChildrenContext.Provider
        value={foldTranscriptChildren(
          [
            start,
            ...(captured.slice(0, spawnAt + 1) as CanonicalRuntimeEvent[]),
            ...(steered ? [steer] : []),
          ].map((event) => ({ event })),
        )}
      >
        <TranscriptTurnContext.Provider
          value={{ threadId: 'thread-codex', turnId, wholeTurn: true }}
        >
          <StreamingMessage
            sessionId="chat-tab"
            agentIcon={<span>AI</span>}
            agentIconStyle={{}}
            fontSize={14}
          />
        </TranscriptTurnContext.Provider>
      </TranscriptChildrenContext.Provider>
    );
    const view = render(tree(false));
    for (const steered of [false, true]) {
      view.rerender(tree(steered));
      const card = screen.getByTestId('subagent-card');
      expect(screen.getAllByTestId('subagent-card')).toHaveLength(1);
      const text = document.body.textContent ?? '';
      expect(text.indexOf(card.textContent ?? '')).toBeGreaterThan(
        text.indexOf(before),
      );
      expect(text.indexOf('Still working.')).toBeGreaterThan(
        text.indexOf(card.textContent ?? ''),
      );
    }
  });

  test('the shared dispatcher renders a child card and opens a tool image', async () => {
    const ref = `sha256-${'b'.repeat(64)}`;
    const parts = [
      toolPart,
      {
        type: 'tool-invocation',
        toolCallId: 'unbound',
        toolName: 'mcp__browser__screenshot',
        state: 'completed',
        sourceEventId: 'tool-done',
        result: 'Captured the page.',
      },
      {
        type: 'file',
        name: 'image-1.png',
        mediaType: 'image/png',
        blobRef: ref,
        toolCallId: 'unbound',
        sourceEventId: 'tool-done',
      },
    ];
    authenticatedFetch.mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    );
    Object.assign(URL, {
      createObjectURL: vi.fn(() => 'blob:tool-screenshot'),
      revokeObjectURL: vi.fn(),
    });
    render(
      <TranscriptChildrenContext.Provider
        value={foldTranscriptChildren(events())}
      >
        <Dispatch parts={parts} />
      </TranscriptChildrenContext.Provider>,
    );
    const card = within(screen.getByTestId('subagent-card'));
    expect(screen.getAllByTestId('subagent-card')).toHaveLength(1);
    expect(screen.queryByText(TOOL_CALL)).toBeNull();
    expect(screen.getByText('unbound')).toBeTruthy();
    expect(card.getByText('Survey the decision records')).toBeTruthy();
    expect(card.getByText('Failed')).toBeTruthy();
    expect(card.getByText('30s')).toBeTruthy();
    expect(
      card.getByText('Could not read docs/decisions: permission denied'),
    ).toBeTruthy();
    expect(card.queryByText('Haiku 5')).toBeNull();
    fireEvent.click(card.getByRole('button', { expanded: false }));
    expect(card.getByText('Haiku 5')).toBeTruthy();

    const preview = await screen.findByRole('button', {
      name: 'Preview image-1.png',
    });
    expect(authenticatedFetch).toHaveBeenCalledWith(
      `http://station.test/api/attachments/${ref}`,
      { requestScope: undefined, signal: expect.any(AbortSignal) },
    );
    await waitFor(() =>
      expect(
        within(preview).getByAltText('image-1.png').getAttribute('src'),
      ).toBe('blob:tool-screenshot'),
    );
    fireEvent.click(preview);
    expect(openPreview).toHaveBeenCalledWith(
      {
        url: 'blob:tool-screenshot',
        mediaType: 'image/png',
        name: 'image-1.png',
      },
      expect.any(Array),
    );
  });
});
