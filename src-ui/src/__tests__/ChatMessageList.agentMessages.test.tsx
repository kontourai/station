/**
 * @vitest-environment jsdom
 *
 * #3419: another agent's message, and the call that sent it, through the real
 * client seam: canonical runtime events shaped as the server persists them
 * (`clientOrigin.sender` beside the `internal` actor, the prompt framed by
 * `frameAgentMessage`; the server side is recorded by
 * `session-agent-message-provenance.integration.test.ts`) → the shared
 * transcript projection (`useActiveChatTranscript`) → `ChatMessageList` →
 * `MessageBubble` / `ToolCallDisplay`.
 *
 * Three speakers must read apart: the person, this Session's own agent, and
 * another agent. An agent's message that lost its provenance must not quietly
 * become a person's bubble, which is what the "drops its sender" test pins.
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { ClientOriginSender } from '@kontourai/station-contracts/client-origin';
import { _setApiBase } from '@kontourai/station-sdk';
import { frameAgentMessage } from '@kontourai/station-shared/agent-message-frame';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
  useAgentsLoaded: () => true,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://localhost:3242' }),
}));
vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn(), dismissToast: vi.fn() }),
}));
vi.mock('../hooks/useActiveChatSessions', () => ({
  useSendMessage: () => vi.fn(),
}));
vi.mock('../components/chat/StreamingMessage', () => ({
  StreamingMessage: () => <div data-testid="streaming-message">Streaming</div>,
}));
vi.mock('../components/chat/SessionSummaryCard', () => ({
  SessionSummaryCard: () => null,
}));
vi.mock('../components/chat/message-bubble/MessageRating', () => ({
  MessageRating: () => null,
}));
vi.mock('../components/icons/UserIcon', () => ({
  UserIcon: () => <span aria-hidden="true">U</span>,
}));

const { windowEvents, mobile } = vi.hoisted(() => ({
  mobile: { current: false },
  windowEvents: {
    current: [] as Array<{ sequence: number; event: unknown }>,
  },
}));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => mobile.current }));
vi.mock('../hooks/orchestration/useSessionEventWindow', () => ({
  useSessionEventWindow: () => ({
    events: windowEvents.current,
    handoffs: [],
    contextBoundaries: [],
    hasMore: false,
    loadOlder: () => undefined,
    reload: () => undefined,
    upgradeRequired: false,
    loading: false,
    settled: true,
    error: undefined,
  }),
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../app-shell/chat-workspace-preview';
import { ChatMessageList } from '../components/chat/ChatMessageList';
import { ActiveChatsProvider } from '../contexts/ActiveChatsContext';
import { navigationStore } from '../contexts/navigation-store';
import { openChatsStore } from '../contexts/open-chats-store';
import { useActiveChatTranscript } from '../hooks/orchestration/useActiveChatTranscript';
import type { ChatSession } from '../types';

const API_BASE = 'http://localhost:3242';
const THREAD = 'recipient-session';
const SENDER_THREAD = 'sender-session';

function chatSession(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'chat-tab',
    conversationId: THREAD,
    currentSessionId: THREAD,
    agentSlug: agentId('station'),
    agentName: 'Station',
    title: 'chat',
    source: 'manual',
    messages: [],
    input: '',
    attachments: [],
    queuedMessages: [],
    inputHistory: [],
    status: 'idle',
    error: null,
    createdAt: 0,
    updatedAt: 0,
    orchestrationSessionStarted: true,
    orchestrationHistoryRevision: 0,
    ...overrides,
  };
}

let sequence = 0;
function runtimeEvent(fields: Record<string, unknown>) {
  sequence += 1;
  return {
    sequence,
    event: {
      eventId: `evt-${sequence}`,
      provider: 'claude',
      threadId: THREAD,
      createdAt: `2026-10-05T10:00:${String(sequence).padStart(2, '0')}.000Z`,
      ...fields,
    },
  };
}

const SENDER = {
  kind: 'agent-session',
  sessionId: SENDER_THREAD,
  title: 'Fix login',
  engine: 'claude',
  requestKey: 'request-key-1',
} as const;
const OTHER_SENDER = {
  kind: 'agent-session',
  sessionId: 'other-sender',
  title: 'Release notes',
  agent: 'Writer',
  requestKey: 'request-key-2',
} as const;

/** The `clientOrigin` the server stamps on a turn another agent started. */
const agentOrigin = (sender: Record<string, unknown> = SENDER) => ({
  version: 1,
  actor: { kind: 'internal' },
  reported: { version: 1, surface: 'unknown', build: null },
  sender,
});
/** The `clientOrigin` of a turn its person typed. */
const personOrigin = {
  version: 1,
  actor: { kind: 'operator' },
  reported: { version: 1, surface: 'web', build: null },
};

function TranscriptHarness({ session }: { session: ChatSession }) {
  const transcript = useActiveChatTranscript(API_BASE, session);
  return (
    <ChatMessageList
      activeSession={{ ...session, messages: transcript.messages }}
      approvalEvents={transcript.enabled ? transcript.events : undefined}
      approvalEventsSettled={transcript.settled}
      suppressStreamingRow={transcript.openTurnProjected}
      fontSize={13}
      showReasoning={false}
      showToolDetails={false}
    />
  );
}

function renderTranscript(session = chatSession(), chatWorkspace = false) {
  // The app mounts one QueryClientProvider above every surface; the sender's
  // row reads the Sessions list through it.
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatWorkspacePreviewContext.Provider
        value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: chatWorkspace }}
      >
        <ActiveChatsProvider>
          <TranscriptHarness session={session} />
        </ActiveChatsProvider>
      </ChatWorkspacePreviewContext.Provider>
    </QueryClientProvider>,
  );
}

/** The recipient's transcript: its person, then two other agents, one a steer. */
function recipientEvents(options: { keepSender?: boolean } = {}) {
  const sender = (value: Record<string, unknown>) =>
    options.keepSender === false ? undefined : value;
  const origin = (value: Record<string, unknown>) => ({
    ...agentOrigin(value),
    ...(options.keepSender === false ? { sender: undefined } : {}),
  });
  void sender;
  return [
    runtimeEvent({
      method: 'turn.started',
      turnId: 't1',
      prompt: 'Review the login patch',
      clientOrigin: personOrigin,
    }),
    runtimeEvent({
      method: 'content.text-delta',
      turnId: 't1',
      delta: 'Reading the patch. ',
    }),
    runtimeEvent({
      method: 'turn.started',
      turnId: 't1',
      inputKind: 'steer',
      prompt: frameAgentMessage(SENDER, 'Skip the lockfile.'),
      clientOrigin: origin(SENDER),
    }),
    runtimeEvent({
      method: 'content.text-delta',
      turnId: 't1',
      delta: 'Skipping it. ',
    }),
    runtimeEvent({ method: 'turn.completed', turnId: 't1' }),
    runtimeEvent({
      method: 'turn.started',
      turnId: 't2',
      prompt: frameAgentMessage(OTHER_SENDER, 'Please rebase onto main.'),
      clientOrigin: origin(OTHER_SENDER),
    }),
    runtimeEvent({
      method: 'content.text-delta',
      turnId: 't2',
      delta: 'Rebasing. ',
    }),
    runtimeEvent({ method: 'turn.completed', turnId: 't2' }),
  ];
}

beforeEach(() => {
  mobile.current = false;
  _setApiBase(API_BASE);
  sequence = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      Response.json({
        success: true,
        data: String(input).includes('/sessions/read-model')
          ? [
              {
                threadId: THREAD,
                provider: 'claude',
                displayTitle: 'Review the login patch',
              },
              {
                threadId: 'other-recipient',
                provider: 'codex',
                displayTitle: 'Release notes',
              },
            ]
          : [],
      }),
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  _setApiBase('');
});

describe('another agent’s message in the recipient’s transcript (#3419)', () => {
  test('reads as a third speaker: its own bubble, a header naming the Session and agent, and the sender’s own words', async () => {
    windowEvents.current = recipientEvents();
    renderTranscript();

    const incoming = await waitFor(() => {
      const found = document.querySelectorAll<HTMLElement>('.agent-incoming');
      expect(found).toHaveLength(2);
      return found;
    });
    const [steer, start] = [...incoming];

    // Not the person's bubble, and not the person's avatar.
    for (const bubble of [steer!, start!]) {
      expect(bubble.classList.contains('user')).toBe(false);
      const row = bubble.closest('.message-row');
      expect(row?.classList.contains('message-row--user')).toBe(false);
      expect(row?.classList.contains('message-row--agent')).toBe(true);
      expect(row?.textContent).not.toMatch(/^U/u);
    }

    // The header says who sent it, in words and with an icon, and a screen
    // reader gets the same plus that it is not the person's message.
    expect(steer?.getAttribute('aria-label')).toBe(
      'Message from another agent: Fix login, Claude Code',
    );
    const header = steer!.querySelector('.agent-incoming__header')!;
    expect(header.textContent).toContain('From Fix login · Claude Code');
    expect(header.querySelector('svg')).not.toBeNull();
    expect(
      within(header as HTMLElement).getByText(
        'This is a message from another agent, not from you.',
      ).className,
    ).toBe('sr-only');
    expect(start?.getAttribute('aria-label')).toBe(
      'Message from another agent: Release notes, Writer',
    );

    // What they said is the sender's own words, not the frame the engine got.
    expect(steer?.textContent).toContain('Skip the lockfile.');
    expect(start?.textContent).toContain('Please rebase onto main.');
    expect(document.body.textContent).not.toContain('[Station:');
    expect(document.body.textContent).not.toContain('Its lines follow');
  });

  test('the person’s own message is still the person’s, and the two senders wear different accents', async () => {
    windowEvents.current = recipientEvents();
    renderTranscript();
    await waitFor(() =>
      expect(document.querySelectorAll('.agent-incoming')).toHaveLength(2),
    );

    const person = [...document.querySelectorAll<HTMLElement>('.message.user')];
    expect(person).toHaveLength(1);
    expect(person[0]?.textContent).toContain('Review the login patch');
    expect(person[0]?.classList.contains('agent-incoming')).toBe(false);

    const accents = [
      ...document.querySelectorAll<HTMLElement>('.message-row--agent'),
    ].map((row) => row.style.getPropertyValue('--agent-accent-light'));
    expect(accents).toHaveLength(2);
    expect(accents[0]).toMatch(/^#[0-9a-f]{6}$/u);
    expect(accents[1]).toMatch(/^#[0-9a-f]{6}$/u);
    expect(accents[0]).not.toBe(accents[1]);
  });

  test('a non-person input that drops its sender names the gap and never becomes a person bubble', async () => {
    windowEvents.current = recipientEvents({ keepSender: false });
    renderTranscript();
    await waitFor(() =>
      expect(document.querySelectorAll('.agent-incoming')).toHaveLength(2),
    );
    expect(document.querySelectorAll('.message.user')).toHaveLength(1);
    expect(
      screen.getAllByText('Automated message · sender unknown'),
    ).toHaveLength(2);
  });

  test('a delegated Task brief and an Automation run say which Station flow sent them, never the person', async () => {
    const internalOrigin = {
      version: 1,
      actor: { kind: 'internal' },
      reported: { version: 1, surface: 'unknown', build: null },
    };
    windowEvents.current = [
      runtimeEvent({
        method: 'turn.started',
        turnId: 't1',
        prompt: '# Task brief: fix the flaky login test',
        clientOrigin: internalOrigin,
        dispatchOrigin: 'delegation',
      }),
      runtimeEvent({ method: 'turn.completed', turnId: 't1' }),
      runtimeEvent({
        method: 'turn.started',
        turnId: 't2',
        prompt: 'The full test run on main finished red.',
        clientOrigin: internalOrigin,
        dispatchOrigin: 'automation',
      }),
      runtimeEvent({ method: 'turn.completed', turnId: 't2' }),
      runtimeEvent({
        method: 'turn.started',
        turnId: 't3',
        prompt: 'Thanks, now open the PR.',
        clientOrigin: personOrigin,
        dispatchOrigin: 'interactive',
        authoredBy: 'person',
      }),
      runtimeEvent({ method: 'turn.completed', turnId: 't3' }),
    ];
    renderTranscript();
    await waitFor(() =>
      expect(document.querySelectorAll('.agent-incoming')).toHaveLength(2),
    );
    expect(
      screen.getByText('Task brief from the delegating agent'),
    ).toBeTruthy();
    expect(screen.getByText('Automation run started by Station')).toBeTruthy();
    expect(screen.queryByText('Automated message · sender unknown')).toBeNull();
    const labels = [
      ...document.querySelectorAll<HTMLElement>('.agent-incoming[aria-label]'),
    ].map((row) => row.getAttribute('aria-label'));
    expect(labels).toEqual([
      'Task brief from the delegating agent, not from you',
      'Automation run started by Station, not from you',
    ]);
    const person = [...document.querySelectorAll<HTMLElement>('.message.user')];
    expect(person).toHaveLength(1);
    expect(person[0]?.textContent).toContain('Thanks, now open the PR.');
  });

  test("pull request feedback is labelled as Station's, not as an unknown sender or the person", async () => {
    windowEvents.current = [
      runtimeEvent({
        method: 'turn.started',
        turnId: 't1',
        prompt:
          '[Station: pull request feedback for acme/widgets#42 at a1b2c3d (1 item).]\n\nFailing checks (1):\n- `ci / unit-tests`: failure',
        clientOrigin: agentOrigin({
          kind: 'pull-request-feedback',
          sessionId: THREAD,
        }),
      }),
      runtimeEvent({ method: 'turn.completed', turnId: 't1' }),
    ];
    renderTranscript();
    await waitFor(() =>
      expect(document.querySelectorAll('.agent-incoming')).toHaveLength(1),
    );
    expect(document.querySelectorAll('.message.user')).toHaveLength(0);
    const row = document.querySelector('.agent-incoming');
    expect(row?.getAttribute('aria-label')).toBe(
      'Pull request feedback from Station, not from you',
    );
    expect(screen.getByText('Pull request feedback from Station').tagName).toBe(
      'P',
    );
    expect(document.body.textContent).not.toContain('sender unknown');
    // Nothing to open: no Session sent it.
    expect(row?.querySelector('a')).toBeNull();
  });

  /**
   * Two results Station delivered (#5606): the newer sender records the
   * finished chat; the older one predates that and has only its Agent.
   */
  function deliveredResultEvents() {
    const result = (sender: ClientOriginSender, turnId: string) => [
      runtimeEvent({
        method: 'turn.started',
        turnId,
        prompt: frameAgentMessage(
          sender,
          '[Station: the result of a task this Session delegated.]',
        ),
        clientOrigin: agentOrigin({ ...sender }),
      }),
      runtimeEvent({ method: 'turn.completed', turnId }),
    ];
    return [
      ...result(
        {
          kind: 'delegation-result',
          sessionId: SENDER_THREAD,
          title: 'Check the Inbox row',
          engine: 'claude',
          requestKey: 'delegation-result:dr-wake-1',
        },
        't1',
      ),
      ...result(
        {
          kind: 'delegation-result',
          sessionId: 'other-sender',
          agent: 'Reviewer',
          requestKey: 'wake-2',
        },
        't2',
      ),
    ];
  }

  test('a delivered result names the chat it came from, while an older one keeps its Agent', async () => {
    windowEvents.current = deliveredResultEvents();
    renderTranscript();
    const rows = await waitFor(() => {
      const found = document.querySelectorAll('.agent-incoming');
      expect(found).toHaveLength(2);
      return [...found];
    });
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Task result from Check the Inbox row',
      'Task result from Reviewer',
    ]);
    expect(
      rows[0]?.querySelector('.agent-incoming__header')?.textContent,
    ).toContain('Task result from Check the Inbox row · Claude Code');
    expect(
      rows[1]?.querySelector('.agent-incoming__header')?.textContent,
    ).toContain('Task result from Session other-se · Reviewer');
    const senderLink = within(rows[0] as HTMLElement).getByRole('link', {
      name: 'Open Check the Inbox row, the Session that sent this message',
    });
    expect(senderLink.getAttribute('href')).toBe(
      `/?surface=chat&session=${SENDER_THREAD}&messageSession=${SENDER_THREAD}&messageDirection=sent&messageRequest=delegation-result%3Adr-wake-1`,
    );
    expect(rows[1]?.querySelector('a')?.getAttribute('href')).toBe(
      '/?surface=chat&session=other-sender',
    );
  });

  test('a delivered result names the chat it came from on the phone cause row', async () => {
    mobile.current = true;
    windowEvents.current = deliveredResultEvents();
    renderTranscript();
    const disclosures = await waitFor(() => {
      const found = document.querySelectorAll<HTMLDetailsElement>(
        'details.agent-cause-disclosure',
      );
      expect(found).toHaveLength(2);
      return [...found];
    });
    expect(disclosures.map((row) => row.open)).toEqual([true, true]);
    expect(
      disclosures.map((row) => row.querySelector('summary')?.textContent),
    ).toEqual([
      'Task result from Check the Inbox row',
      'Task result from Reviewer',
    ]);
  });

  test('the header links to the Session that sent it', async () => {
    windowEvents.current = recipientEvents();
    const focus = vi
      .spyOn(openChatsStore, 'focus')
      .mockImplementation(() => {});
    renderTranscript();
    const link = await waitFor(() => {
      const found = document.querySelector<HTMLAnchorElement>(
        '.agent-incoming .agent-incoming__link',
      );
      expect(found).not.toBeNull();
      return found!;
    });
    expect(link.getAttribute('href')).toBe(
      `/?surface=chat&session=${SENDER_THREAD}&messageSession=${SENDER_THREAD}&messageDirection=sent&messageRequest=request-key-1`,
    );
    expect(link.getAttribute('aria-label')).toBe(
      'Open Fix login, the Session that sent this message',
    );
    // Not an open chat: Activity opens it, through the canonical deep link.
    const navigate = vi
      .spyOn(navigationStore, 'navigate')
      .mockImplementation(() => {});
    fireEvent.click(link);
    expect(navigate).toHaveBeenCalledWith(
      `/?surface=chat&session=${SENDER_THREAD}&messageSession=${SENDER_THREAD}&messageDirection=sent&messageRequest=request-key-1`,
    );
    expect(focus).not.toHaveBeenCalled();
    // Exact anchors keep opening the durable Activity record even for an open chat.
    vi.spyOn(openChatsStore, 'getSnapshot').mockReturnValue({
      [SENDER_THREAD]: { conversationId: SENDER_THREAD },
    } as never);
    navigate.mockClear();
    fireEvent.click(link);
    expect(focus).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(link.getAttribute('href'));
    // A modified click is the browser's (new tab), not ours. jsdom cannot
    // navigate, so the document absorbs the default action after React ran.
    const absorb = (event: Event) => event.preventDefault();
    document.addEventListener('click', absorb);
    focus.mockClear();
    fireEvent.click(link, { ctrlKey: true });
    document.removeEventListener('click', absorb);
    expect(focus).not.toHaveBeenCalled();
  });
});

describe('the sending call in the sender’s transcript (#3419)', () => {
  /** The route's own answers, as `jsonToolResult` hands them to the engine. */
  const answer = (body: Record<string, unknown>) => [
    { type: 'text', text: JSON.stringify(body, null, 2) },
  ];
  const send = (
    id: string,
    mode: string,
    result: Record<string, unknown>,
    text = 'Please rebase onto main.',
  ) => [
    runtimeEvent({
      threadId: SENDER_THREAD,
      method: 'tool.started',
      turnId: 's1',
      itemId: id,
      toolCallId: id,
      toolName: 'mcp__station-control__send_to_session',
      arguments: {
        sessionId: 'other-recipient',
        text,
        mode,
        requestKey: `key-${id}`,
      },
    }),
    runtimeEvent({
      threadId: SENDER_THREAD,
      method: 'tool.completed',
      turnId: 's1',
      itemId: id,
      toolCallId: id,
      toolName: 'mcp__station-control__send_to_session',
      status: 'success',
      output: answer(result),
    }),
  ];

  test.each([false, true])(
    'Chat workspace %s: a start, a steer and a refusal each read as "Sent to <Session>" with their outcome and a link to it',
    async (chatWorkspace) => {
      windowEvents.current = recipientEvents();
      const incomingTranscript = renderTranscript();
      const incoming = await screen.findByRole('group', {
        name: 'Message from another agent: Fix login, Claude Code',
      });
      const incomingRow = incoming.closest<HTMLElement>('.message-row');
      const senderAccents = ['--agent-accent-light', '--agent-accent-dark'].map(
        (property) => incomingRow?.style.getPropertyValue(property),
      );
      expect(senderAccents).toEqual([
        expect.stringMatching(/^#[0-9a-f]{6}$/u),
        expect.stringMatching(/^#[0-9a-f]{6}$/u),
      ]);
      incomingTranscript.unmount();

      windowEvents.current = [
        runtimeEvent({
          threadId: SENDER_THREAD,
          method: 'turn.started',
          turnId: 's1',
          prompt: 'Tell them',
        }),
        ...send('c1', 'start', {
          success: true,
          data: {
            outcome: 'started',
            sessionId: 'other-recipient',
            turnId: 'turn-9',
            eventCursor: 0,
          },
        }),
        ...send('c2', 'steer', {
          success: true,
          data: {
            outcome: 'steered',
            sessionId: 'other-recipient',
            turnId: 'turn-9',
            eventCursor: 4,
          },
        }),
        ...send('c3', 'start', {
          success: false,
          code: 'session_busy',
          error: 'The Session is running a turn, so a start was refused.',
          outcome: 'session_busy',
          reason: 'turn-active',
          sessionId: 'other-recipient',
        }),
        runtimeEvent({
          threadId: SENDER_THREAD,
          method: 'turn.completed',
          turnId: 's1',
        }),
      ];
      renderTranscript(
        chatSession({
          conversationId: SENDER_THREAD,
          currentSessionId: SENDER_THREAD,
        }),
        chatWorkspace,
      );

      const rows = await waitFor(() => {
        const found = [
          ...document.querySelectorAll<HTMLElement>('.agent-outgoing'),
        ];
        expect(found).toHaveLength(3);
        return found;
      });
      // Each is its own row, not folded into a "used 3 tools" batch.
      await waitFor(() => {
        expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
          'Sent to Release notes: Started a turn',
          'Sent to Release notes: Steered the running turn',
          'Sent to Release notes: Refused: Session is busy',
        ]);
      });
      expect(
        rows.map(
          (row) => row.querySelector('.agent-outgoing__outcome')?.textContent,
        ),
      ).toEqual([
        'Started a turn',
        'Steered the running turn',
        'Refused: Session is busy',
      ]);
      for (const row of rows) {
        expect(
          ['--agent-accent-light', '--agent-accent-dark'].map((property) =>
            row.style.getPropertyValue(property),
          ),
        ).toEqual(chatWorkspace ? senderAccents : ['', '']);
        expect(row.querySelector('svg')).not.toBeNull();
        expect(row.querySelector('.agent-outgoing__text')?.textContent).toBe(
          'Please rebase onto main.',
        );
        expect(
          row.querySelector('a.agent-outgoing__link')?.getAttribute('href'),
        ).toContain('/?surface=chat&session=other-recipient');
      }
      expect(
        new URL(rows[0]!.querySelector('a')!.href).searchParams.get(
          'messageRequest',
        ),
      ).toBe('key-c1');
      expect(
        new URL(rows[1]!.querySelector('a')!.href).searchParams.get(
          'messageDirection',
        ),
      ).toBe('received');
      expect(
        new URL(rows[2]!.querySelector('a')!.href).searchParams.has(
          'messageRequest',
        ),
      ).toBe(false);
      expect(screen.queryByText(/Used \d tools/u)).toBeNull();
    },
  );

  test('a send that has not answered says it is sending, never that it sent', async () => {
    windowEvents.current = [
      runtimeEvent({
        method: 'turn.started',
        turnId: 's1',
        prompt: 'Tell them',
      }),
      runtimeEvent({
        method: 'tool.started',
        turnId: 's1',
        itemId: 'c1',
        toolCallId: 'c1',
        toolName: 'mcp__station-control__send_to_session',
        arguments: {
          sessionId: 'other-recipient',
          text: 'hi',
          mode: 'auto',
          requestKey: 'key-c1',
        },
      }),
    ];
    renderTranscript(
      chatSession({
        conversationId: SENDER_THREAD,
        currentSessionId: SENDER_THREAD,
      }),
    );
    const row = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('.agent-outgoing');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(row.getAttribute('aria-label')).toMatch(/^Sending to .*: Sending$/u);
  });
});

test('phone input uses a cause disclosure with full sender details and exact navigation behind the tap', async () => {
  mobile.current = true;
  windowEvents.current = recipientEvents();
  renderTranscript();
  const disclosures = await waitFor(() => {
    const found = document.querySelectorAll<HTMLDetailsElement>(
      'details.agent-cause-disclosure',
    );
    expect(found).toHaveLength(2);
    return found;
  });
  const accents = [...disclosures].map((disclosure) =>
    (disclosure.closest('.message-row') as HTMLElement).style.getPropertyValue(
      '--agent-accent-light',
    ),
  );
  expect(accents[0]).toMatch(/^#[0-9a-f]{6}$/u);
  expect(accents[1]).toMatch(/^#[0-9a-f]{6}$/u);
  expect(accents[0]).not.toBe(accents[1]);
  const details = disclosures[0]!;
  expect(details.open).toBe(false);
  expect(
    details.closest('.message-row')?.getAttribute('data-message-mobile'),
  ).toBe('true');
  const summary = details.querySelector('summary')!;
  expect(summary.textContent).toContain('From Fix login · Claude Code');
  fireEvent.click(summary);
  expect(details.open).toBe(true);
  expect(details.textContent).toContain('Skip the lockfile.');
  const link = details.querySelector('a')!;
  expect(new URL(link.href).searchParams.get('messageRequest')).toBe(
    'request-key-1',
  );
  expect(new URL(link.href).searchParams.get('messageDirection')).toBe('sent');
});
