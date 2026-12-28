/**
 * @vitest-environment jsdom
 *
 * #2316: the inline approval card (Allow once / Always Allow / Deny) must
 * answer an orchestration session's request through orchestration
 * `respondToRequest` — on the session that opened the request — and must say
 * so when the answer does not land.
 *
 * Real seam, end to end on the client: canonical runtime events → the shared
 * transcript projection (`useActiveChatTranscript`) → `ChatMessageList` →
 * `MessageBubble` → `ToolCallDisplay`'s buttons → the real `useToolApproval`
 * → the real SDK → `fetch`. Only the event window's transport and unrelated
 * app contexts are stubbed; the request the card sends is read off the wire.
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { publishApprovalDecisions } from '../../../src-server/services/orchestration/approval-choices';

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
  useAgentsLoaded: () => true,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://localhost:3242' }),
  useHostRequestAuthorityScope: () => requestScope,
}));
vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn(), dismissToast: vi.fn() }),
}));
vi.mock('../hooks/useActiveChatSessions', () => ({
  useSendMessage: () => vi.fn(),
}));
vi.mock('../components/chat/AttachAnswerToTaskButton', () => ({
  ConnectedAttachUserInputToTaskButton: () => null,
}));
vi.mock('../components/chat/StreamingMessage', () => ({
  StreamingMessage: ({ statusLabel }: { statusLabel?: string }) => (
    <div data-testid="streaming-message" data-status-label={statusLabel}>
      Streaming
    </div>
  ),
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

const { windowEvents } = vi.hoisted(() => ({
  windowEvents: {
    current: [] as Array<{ sequence: number; event: unknown }>,
    // The real window starts EMPTY and unsettled, then loads (#2344).
    settled: true,
  },
}));
// The bounded REST window is transport; the projection that turns its events
// into the card is the real one.
vi.mock('../hooks/orchestration/useSessionEventWindow', () => ({
  useSessionEventWindow: () => ({
    events: windowEvents.current.map(({ sequence, event }) => ({
      sequence,
      event: publishApprovalDecisions(event as CanonicalRuntimeEvent),
    })),
    handoffs: [],
    contextBoundaries: [],
    hasMore: false,
    loadOlder: () => undefined,
    reload: () => undefined,
    upgradeRequired: false,
    loading: !windowEvents.settled,
    settled: windowEvents.settled,
    error: undefined,
  }),
}));

import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../app-shell/chat-workspace-preview';
import { ChatMessageList } from '../components/chat/ChatMessageList';
import { ActiveChatsProvider } from '../contexts/ActiveChatsContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import { forgetApprovalAnswer } from '../hooks/orchestration/answerRequest';
import { forgetSettledRequests } from '../hooks/orchestration/heldDuringCatchUp';
import { useActiveChatTranscript } from '../hooks/orchestration/useActiveChatTranscript';
import type { ChatSession } from '../types';

const API_BASE = 'http://localhost:3242';
const requestScope = {
  apiBase: API_BASE,
  authorityKey: 'approval-review-fixture',
  isCurrent: () => true,
};
let queryClient: QueryClient;

/** The chat tab: a conversation whose CURRENT child is `claude-child-b`. */
function chatSession(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'chat-tab',
    conversationId: 'conversation-1',
    currentSessionId: 'claude-child-b',
    agentSlug: agentId('station'),
    agentName: 'Station',
    title: 'Plugin authoring',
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
      threadId: 'claude-child-b',
      createdAt: `2026-09-22T00:00:${String(sequence).padStart(2, '0')}.000Z`,
      ...fields,
    },
  };
}

/** Claude's `canUseTool` for a Bash call, as the adapter publishes it. */
function claudeBashAwaitingApproval() {
  return [
    runtimeEvent({
      method: 'turn.started',
      turnId: 'turn-1',
      prompt: 'List the plugin files',
    }),
    runtimeEvent({
      method: 'tool.started',
      turnId: 'turn-1',
      itemId: 'toolu-1',
      toolCallId: 'toolu-1',
      toolName: 'Bash',
      arguments: { command: 'ls plugins' },
    }),
    runtimeEvent({
      method: 'request.opened',
      requestId: 'req-claude-b',
      requestType: 'approval',
      title: 'Allow Bash',
      payload: {
        toolName: 'Bash',
        toolCallId: 'toolu-1',
        toolInput: { command: 'ls plugins' },
      },
    }),
  ];
}

function TranscriptHarness({ session }: { session: ChatSession }) {
  const transcript = useActiveChatTranscript(API_BASE, session);
  return (
    <ChatMessageList
      activeSession={{ ...session, messages: transcript.messages }}
      approvalEvents={transcript.enabled ? transcript.events : undefined}
      approvalEventsSettled={transcript.settled}
      fontSize={13}
      showReasoning={false}
    />
  );
}

interface WireCall {
  url: string;
  method: string;
  body: unknown;
}

function stubFetch(
  answer: (call: WireCall) => Response | Promise<Response>,
): WireCall[] {
  const calls: WireCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const call = {
        url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      };
      // The transcript's checkpoint read is unrelated to approvals.
      if (
        url.includes('/checkpoints') ||
        new URL(url).pathname === '/api/tasks'
      ) {
        return Response.json({ success: true, data: [] });
      }
      calls.push(call);
      return answer(call);
    }),
  );
  return calls;
}

const MORE = 'Allow for this session';

/**
 * The session choices live behind the row's overflow menu (#3045): opens the
 * `index`th card's menu and returns its items' labels. The menu is portalled,
 * so items are read from the screen.
 */
async function openGrantMenu(
  root: { findAllByRole: typeof screen.findAllByRole } = screen,
  index = 0,
) {
  const triggers = await root.findAllByRole('button', { name: MORE });
  fireEvent.click(triggers[index]);
  return screen.findAllByRole('menuitem');
}

/** Chooses one session grant through the overflow menu. */
async function pickGrant(
  name: string,
  root: { findAllByRole: typeof screen.findAllByRole } = screen,
  index = 0,
) {
  await openGrantMenu(root, index);
  fireEvent.click(await screen.findByRole('menuitem', { name }));
}

/** The labels the overflow menu offers; empty when the card has no menu. */
async function grantLabels(): Promise<string[]> {
  if (screen.queryAllByRole('button', { name: MORE }).length === 0) return [];
  const items = await openGrantMenu();
  const labels = items.map((item) => item.textContent ?? '');
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  return labels;
}

function renderCard(session = chatSession(), reviewInPlace = false) {
  const tree = (current: ChatSession) => (
    <QueryClientProvider client={queryClient}>
      <ActiveChatsProvider>
        <ChatWorkspacePreviewContext.Provider
          value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: reviewInPlace }}
        >
          <TranscriptHarness session={current} />
        </ChatWorkspacePreviewContext.Provider>
      </ActiveChatsProvider>
    </QueryClientProvider>
  );
  const rendered = render(tree(session));
  // Re-renders the SAME mount (the window's events are read at render).
  return {
    unmount: rendered.unmount,
    rerender: (next: ChatSession = session) => rendered.rerender(tree(next)),
  };
}

describe('#2316 inline approval card', () => {
  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    forgetApprovalAnswer('claude-child-b', 'req-claude-b');
    // A decision sent in one test must not read as in flight in the next:
    // the chosen button now carries that state ("Denying…").
    forgetApprovalAnswer('claude-child-b', 'req-subagent');
    // What the mounted `ApiBaseProvider` does in the app; the registry route
    // resolves its base from here.
    _setApiBase(API_BASE);
    sequence = 0;
    windowEvents.current = claudeBashAwaitingApproval();
  });

  afterEach(async () => {
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    cleanup();
    queryClient.clear();
    windowEvents.settled = true;
    vi.unstubAllGlobals();
    _setApiBase('');
    forgetSettledRequests();
  });

  test('Review all lists approvals and questions, and the bulk answer goes only to approvals', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query.includes('max-width: 768px'),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    const permissionId = 'req-review-permission';
    const permission = runtimeEvent({
      method: 'request.opened',
      requestId: permissionId,
      requestType: 'permission',
      title: 'Allow file read',
      createdAt: new Date(Date.now() - 65_000).toISOString(),
      payload: {
        toolName: 'Bash',
        toolInput: { command: 'cat notes.md' },
        sessionGrantAll: true,
      },
    });
    const question = runtimeEvent({
      method: 'request.opened',
      requestId: 'req-review-question',
      requestType: 'input',
      title: 'Choose deployment branch',
      payload: {
        inputRequest: {
          schema: 'station.input-request/v1',
          source: 'harness:claude-code',
          requester: 'Claude Code',
          message: 'Which branch?',
          body: {
            kind: 'form',
            fields: [
              {
                name: 'branch',
                title: 'Branch',
                kind: 'string',
                required: true,
              },
            ],
          },
        },
      },
    });
    windowEvents.current.push(permission);
    setClientCredentialResolver(() => ({
      origin: API_BASE,
      requestAuthority: requestScope,
    }));
    const calls = stubFetch((call) =>
      Response.json({
        success: true,
        data: call.method === 'POST' ? {} : { state: 'open', canRespond: true },
      }),
    );
    try {
      const mounted = renderCard(
        chatSession({ agentName: 'Reviewer', projectName: 'Station' }),
        true,
      );
      const review = await screen.findByRole('button', {
        name: '1 of 2 · Review all',
      });
      expect(
        screen.getAllByRole('button', { name: 'Allow once' }),
      ).toHaveLength(1);
      expect(screen.queryByRole('dialog')).toBeNull();
      await act(async () => fireEvent.click(review));
      const sheet = await screen.findByRole('dialog', {
        name: 'Approvals (2)',
      });
      expect(
        within(sheet).getByText('Plugin authoring · Station'),
      ).toBeTruthy();
      expect(within(sheet).getByText('Reviewer · 1m')).toBeTruthy();
      expect(
        within(sheet).getByText(
          '“For this session” offers these 2, or everything. Grants end with the session.',
          { exact: true },
        ),
      ).toBeTruthy();
      expect(
        within(sheet).queryByText(/Questions are never answered in bulk/),
      ).toBeNull();
      fireEvent.click(
        within(sheet).getByRole('button', {
          name: 'For this session',
        }),
      );
      expect(
        await screen.findByRole('menuitem', {
          name: 'Allow these tools for this session',
        }),
      ).toBeTruthy();
      expect(
        screen.getByRole('menuitem', {
          name: 'Allow everything for this session',
        }),
      ).toBeTruthy();
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: 'Escape',
      });
      windowEvents.current.push(question);
      mounted.rerender();
      expect(
        within(sheet).getByText(/Grants end with the session/),
      ).toBeTruthy();
      const questionRow = await within(sheet).findByText(
        'Reviewer also asked a question · Choose deployment branch · Answer',
      );
      expect(questionRow.closest('details')?.open).toBe(false);
      expect(
        within(sheet).getByText(/Questions are never answered in bulk/),
      ).toBeTruthy();
      expect(within(sheet).getAllByRole('checkbox')).toHaveLength(2);
      const allowAll = within(sheet).getByRole('button', {
        name: 'Allow all 2 once',
      });
      await act(async () => fireEvent.click(allowAll));
      await waitFor(() => {
        expect(
          calls
            .filter((call) => call.method === 'POST')
            .map((call) => call.body),
        ).toEqual([
          expect.objectContaining({
            requestId: 'req-claude-b',
            decision: 'accept',
          }),
          expect.objectContaining({
            requestId: permissionId,
            decision: 'accept',
          }),
        ]);
      });
      expect(
        within(sheet).queryByRole('button', { name: /Allow all/ }),
      ).toBeNull();
      const details = questionRow.closest('details');
      if (!details) throw new Error('Question disclosure is missing');
      // jsdom does not perform the native summary activation.
      details.open = true;
      fireEvent.change(
        await within(sheet).findByRole('textbox', { name: /Branch/ }),
        {
          target: { value: 'main' },
        },
      );
      fireEvent.click(within(sheet).getByRole('button', { name: 'Send' }));
      await waitFor(() =>
        expect(
          calls.filter((call) => call.method === 'POST').at(-1)?.body,
        ).toMatchObject({
          requestId: 'req-review-question',
          decision: 'accept',
          content: { branch: 'main' },
        }),
      );
    } finally {
      setClientCredentialResolver(undefined);
      forgetApprovalAnswer('claude-child-b', permissionId);
      forgetApprovalAnswer('claude-child-b', 'req-review-question');
    }
  });

  test('the fallback live row shows Needs you for a known input request before coarse process status', async () => {
    windowEvents.current = [];
    stubFetch(() => Response.json({ success: true, data: [] }));
    renderCard(
      chatSession({
        status: 'sending',
        orchestrationStatus: 'running',
        orchestrationTurnOpen: true,
        isThinking: true,
        pendingApprovals: ['question'],
        pendingRequestKinds: { question: 'input' },
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('streaming-message').dataset.statusLabel).toBe(
        'Needs you',
      ),
    );
  });

  test('remounting an accepted decision keeps it locked until the request resolves', async () => {
    const calls = stubFetch((call) =>
      Response.json({
        success: true,
        data:
          call.method === 'POST'
            ? {}
            : {
                state: 'resolved',
                reference: {
                  threadId: 'claude-child-b',
                  requestId: 'req-claude-b',
                  requestEventId: 'evt-3',
                },
                message: 'Answered elsewhere.',
              },
      }),
    );
    const first = renderCard();
    fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));
    // The chosen button carries the in-flight state; no sentence or premature
    // Check status row jumps in while the accepted decision waits to settle.
    await screen.findByRole('button', { name: 'Allowing…' });
    await waitFor(() =>
      expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1),
    );
    expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
    first.unmount();
    const second = renderCard(
      chatSession({ answeredApprovals: ['req-claude-b'] }),
    );
    expect(
      (await screen.findByRole('button', { name: 'Allowing…' })).hasAttribute(
        'disabled',
      ),
    ).toBe(true);
    expect(screen.queryByText(/Decision sent/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    window.dispatchEvent(new Event('online'));
    await screen.findByText('Already answered.');
    expect(calls.filter((call) => call.method === 'GET')).toEqual([
      {
        url: `${API_BASE}/api/orchestration/sessions/claude-child-b/requests/req-claude-b?eventId=evt-3`,
        method: 'GET',
        body: null,
      },
    ]);
    windowEvents.current = [
      ...windowEvents.current,
      runtimeEvent({
        method: 'request.resolved',
        requestId: 'req-claude-b',
        decision: 'accept',
      }),
    ];
    second.rerender();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull(),
    );
  });

  test('an accepted approval stays quiet until background checks exhaust, then offers Check status', async () => {
    vi.useFakeTimers();
    try {
      const calls = stubFetch((call) =>
        call.method === 'POST'
          ? Response.json({ success: true, data: {} })
          : Response.json(
              { success: false, error: 'temporary outage' },
              { status: 503 },
            ),
      );
      renderCard();
      await act(async () => {
        await Promise.resolve();
      });
      const allow = screen.getByRole('button', { name: 'Allow once' });
      await act(async () => {
        fireEvent.click(allow);
        await Promise.resolve();
      });
      expect(screen.getByRole('button', { name: 'Allowing…' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_499);
      });
      expect(calls.filter((call) => call.method === 'GET')).toHaveLength(0);
      expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(16_000);
      });
      expect(calls.filter((call) => call.method === 'GET')).toHaveLength(4);
      expect(screen.getByRole('button', { name: 'Check status' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  test('remounting an uncertain approval keeps decisions locked and status checking visible', async () => {
    const calls = stubFetch((call) =>
      call.method === 'POST'
        ? Promise.reject(new TypeError('Reply lost'))
        : Response.json({
            success: true,
            data: {
              state: 'unavailable',
              reference: {
                threadId: 'claude-child-b',
                requestId: 'req-claude-b',
                requestEventId: 'evt-3',
              },
              message: 'Inspection unavailable',
            },
          }),
    );
    const first = renderCard();
    fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));
    await screen.findByText(/Delivery is not confirmed/);
    first.unmount();
    renderCard();
    expect(
      (await screen.findByRole('button', { name: 'Allow once' })).hasAttribute(
        'disabled',
      ),
    ).toBe(true);
    expect(
      screen.getByRole('button', { name: 'Deny' }).hasAttribute('disabled'),
    ).toBe(true);
    expect(screen.getByRole('button', { name: 'Check status' })).toBeTruthy();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  });

  test.each([
    ['Allow once', 'accept'],
    // #2316 review: the same words as the toast for the same grant — every
    // later Bash call in this session, not "always".
    ['Allow all Bash commands for this session', 'acceptForSession'],
    ['Deny', 'decline'],
  ] as const)(
    '%s answers the Claude session’s request through orchestration respondToRequest (%s)',
    async (label, decision) => {
      const calls = stubFetch(() => Response.json({ success: true, data: {} }));
      renderCard();

      if (label.endsWith('for this session')) await pickGrant(label);
      else fireEvent.click(await screen.findByRole('button', { name: label }));

      await waitFor(() => expect(calls).toHaveLength(1));
      expect(calls[0]).toEqual({
        url: `${API_BASE}/api/orchestration/commands`,
        method: 'POST',
        // The request's OWN session — not the chat tab id, not the
        // conversation id — is the only thread that can answer it.
        body: {
          type: 'respondToRequest',
          threadId: 'claude-child-b',
          requestId: 'req-claude-b',
          // The exact prompt the user saw (the request.opened event id).
          expectedRequestEventId: 'evt-3',
          decision,
        },
      });
      // A decision that landed is not offered again; the chosen button says
      // it is in flight until the request resolves.
      await waitFor(() =>
        expect(
          (
            screen.getByRole('button', {
              name: decision === 'decline' ? 'Denying…' : 'Allowing…',
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(true),
      );
      expect(screen.queryByText(/Your decision was not delivered/)).toBeNull();
    },
  );

  test.each([
    [
      'the session no longer holds the request',
      () =>
        Response.json(
          {
            success: false,
            error: 'Unknown Claude permission request: req-claude-b',
          },
          { status: 404 },
        ),
      /Your decision was not delivered/,
    ],
    [
      'the network fails',
      () => Promise.reject(new TypeError('Failed to fetch')),
      /Failed to fetch/,
    ],
  ])('reports the delivery outcome when %s', async (_case, failure, reason) => {
    stubFetch(failure);
    renderCard();

    fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));

    // The card's own alert (the transcript may carry unrelated ones, e.g.
    // a lazy Task action that did not load in this environment).
    const alert = await screen.findByText(
      _case === 'the network fails'
        ? /Delivery is not confirmed/
        : /Your decision was not delivered/,
    );
    expect(alert.closest('[role="alert"]')).not.toBeNull();
    if (_case !== 'the network fails')
      expect(alert.closest('[role="alert"]')?.textContent).toMatch(reason);
    // The request is still open: the card must not pretend it is settled.
    for (const name of ['Allow once', 'Deny']) {
      expect(
        (screen.getByRole('button', { name }) as HTMLButtonElement).disabled,
      ).toBe(_case === 'the network fails');
    }
    if (_case !== 'the network fails') {
      await openGrantMenu();
      expect(
        screen
          .getByRole('menuitem', {
            name: 'Allow all Bash commands for this session',
          })
          .hasAttribute('disabled'),
      ).toBe(false);
    }
  });

  test.each([
    ['on the card', false],
    ['in the phone’s sheet', true],
  ])(
    "a request in a chat with a part of somebody else's, %s: says why it can't be approved, and Deny goes out",
    async (_where, phone) => {
      if (phone)
        vi.stubGlobal('matchMedia', (query: string) => ({
          matches: query.includes('max-width'),
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }));
      const calls = stubFetch((call) =>
        (call.body as { decision?: string } | null)?.decision === 'decline'
          ? Response.json({
              success: true,
              data: null,
              receipt: {
                commandId: 'receipt-1',
                status: 'accepted',
                threadId: 'claude-child-b',
                commandType: 'respondToRequest',
              },
            })
          : Response.json(
              {
                success: false,
                error:
                  'Somebody else started all or part of this chat, so this request can’t be approved. You can still deny it.',
                code: 'chat-part-somebody-elses',
              },
              { status: 400 },
            ),
      );
      renderCard();
      if (phone) {
        fireEvent.click(await screen.findByRole('button', { name: 'Answer' }));
        await screen.findByRole('dialog');
      }
      fireEvent.click(
        await screen.findByRole('button', { name: 'Allow once' }),
      );
      const alert = await screen.findByText(/You can still deny it\./);
      const said = alert.closest('[role="alert"]')?.textContent;
      expect(said).toContain('Not approved');
      expect(said).not.toMatch(/try again|not delivered/i);
      expect(
        (
          screen.getByRole('button', {
            name: 'Allow once',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
      await openGrantMenu();
      expect(
        screen
          .getByRole('menuitem', {
            name: 'Allow all Bash commands for this session',
          })
          .hasAttribute('disabled'),
      ).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
      await waitFor(() =>
        expect(
          calls.flatMap((call) => {
            const decision = (call.body as { decision?: string } | null)
              ?.decision;
            return decision ? [decision] : [];
          }),
        ).toEqual(['accept', 'decline']),
      );
    },
  );

  test('a card without its request’s session falls back to the registry route and surfaces its refusal', async () => {
    // A part that does not carry `approvalThreadId` (not produced by the
    // current projection) keeps the ApprovalRegistry route — whose
    // `success: false` used to be ignored.
    const calls = stubFetch(() =>
      Response.json(
        { success: false, error: 'Approval request not found' },
        { status: 404 },
      ),
    );
    render(
      <QueryClientProvider client={queryClient}>
        <ActiveChatsProvider>
          <ChatMessageList
            activeSession={chatSession({
              orchestrationSessionStarted: false,
              messages: [
                {
                  role: 'assistant',
                  content: '',
                  contentParts: [
                    {
                      type: 'tool-invocation',
                      toolCallId: 'registry-call',
                      toolName: 'shell_exec',
                      state: 'awaiting-approval',
                      needsApproval: true,
                      approvalId: 'registry-approval-1',
                      allowedDecisions: approvalDecisions(),
                    },
                  ],
                },
              ],
            })}
            fontSize={13}
            showReasoning={false}
          />
        </ActiveChatsProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));

    const alert = await screen.findByText(/Your decision was not delivered/);
    expect(alert.closest('[role="alert"]')).not.toBeNull();
    expect(alert.closest('[role="alert"]')?.textContent).toMatch(
      /Your decision was not delivered/,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: `${API_BASE}/tool-approval/registry-approval-1`,
      method: 'POST',
      body: { approved: true },
    });
  });

  test('the session grant is labelled with its tool and its session scope, never "Always Allow"', async () => {
    stubFetch(() => Response.json({ success: true, data: {} }));
    renderCard();
    await screen.findByRole('button', { name: MORE });
    expect(await grantLabels()).toEqual([
      'Allow all Bash commands for this session',
    ]);
    expect(screen.queryByRole('button', { name: /Always Allow/ })).toBeNull();
  });

  test.each([
    [
      'Read',
      'the engine suggests a folder rule',
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'Read', ruleContent: '//work/b/**' }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
      'Allow reading this folder for this session',
    ],
    [
      'Read',
      'nothing can be forwarded (an ask rule)',
      undefined,
      // Owner decision (2026-11-16): offered on every tool approval.
      'Allow all Read calls for this session',
    ],
    [
      'Edit',
      'the engine suggests acceptEdits',
      [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
      'Auto-accept file edits for this session',
    ],
    [
      'Edit',
      'a sensitive file is asked for in acceptEdits',
      [],
      'Allow all Edit calls for this session',
    ],
  ])(
    '#2915: a %s card when %s',
    async (toolName, _case, suggestions, label) => {
      stubFetch(() => Response.json({ success: true, data: {} }));
      windowEvents.current = claudeBashAwaitingApproval().map((entry) => {
        const event = entry.event as Record<string, unknown>;
        if (event.method === 'tool.started') {
          return {
            ...entry,
            event: {
              ...event,
              toolName,
              arguments: { file_path: '/work/b/notes.md' },
            },
          };
        }
        if (event.method === 'request.opened') {
          return {
            ...entry,
            event: {
              ...event,
              title: `Allow ${toolName}`,
              payload: {
                ...(event.payload as Record<string, unknown>),
                toolName,
                toolInput: { file_path: '/work/b/notes.md' },
                ...(suggestions ? { suggestions } : {}),
              },
            },
          };
        }
        return entry;
      });
      renderCard();
      await screen.findByRole('button', { name: 'Allow once' });
      expect((await grantLabels())[0]).toBe(label);
    },
  );

  describe('the command-prefix grant (Claude Bash)', () => {
    const WHOLE = 'Allow all Bash commands for this session';
    const PREFIX = 'Allow "npm ls *" for this session';
    /** A Claude Bash ask as the adapter publishes it, with its suggestions. */
    function withClaudeBash(suggestions: unknown[]) {
      windowEvents.current = claudeBashAwaitingApproval().map((entry) => {
        const event = entry.event as Record<string, unknown>;
        if (event.method !== 'request.opened') return entry;
        return {
          ...entry,
          event: {
            ...event,
            payload: {
              ...(event.payload as Record<string, unknown>),
              toolInput: { command: 'npm ls react' },
              decisionReason: 'This command requires approval',
              claudeAsk: { decisionReasonType: 'other' },
              suggestions,
            },
          },
        };
      });
    }
    const rule = (ruleContent: string) => ({
      type: 'addRules',
      rules: [{ toolName: 'Bash', ruleContent }],
      behavior: 'allow',
      destination: 'localSettings',
    });

    test('a suggested prefix offers both choices, and the prefix one sends the rule scope', async () => {
      const calls = stubFetch(() => Response.json({ success: true, data: {} }));
      withClaudeBash([rule('npm ls *')]);
      renderCard();
      await screen.findByRole('button', { name: 'Allow once' });
      expect(await grantLabels()).toEqual([PREFIX, WHOLE]);
      await pickGrant(PREFIX);
      await waitFor(() => expect(calls).toHaveLength(1));
      expect(calls[0].body).toMatchObject({
        type: 'respondToRequest',
        requestId: 'req-claude-b',
        decision: 'acceptForSession',
        sessionGrantScope: 'rule',
      });
    });

    test('chat-14: Allow once and Deny are the only labelled buttons, and the grants sit in one menu', async () => {
      stubFetch(() => Response.json({ success: true, data: {} }));
      withClaudeBash([rule('npm ls *')]);
      renderCard();
      const allow = await screen.findByRole('button', { name: 'Allow once' });
      const row = allow.closest<HTMLElement>('.approval-decision-row');
      if (!row) throw new Error('no approval row');
      const labelled = within(row)
        .getAllByRole('button')
        .filter((button) => button.getAttribute('aria-haspopup') !== 'menu')
        .map((button) => button.textContent);
      expect(labelled).toEqual(['Deny', 'Allow once']);
      expect(within(row).getByRole('button', { name: MORE })).toBeTruthy();
      expect(await grantLabels()).toEqual([PREFIX, WHOLE]);
    });

    test('the whole-tool choice sends no scope', async () => {
      const calls = stubFetch(() => Response.json({ success: true, data: {} }));
      withClaudeBash([rule('npm ls *')]);
      renderCard();
      await pickGrant(WHOLE);
      await waitFor(() => expect(calls).toHaveLength(1));
      expect(calls[0].body).toMatchObject({ decision: 'acceptForSession' });
      expect(calls[0].body).not.toHaveProperty('sessionGrantScope');
    });

    test.each([
      ['an exact-command suggestion', [rule('npm --version')]],
      ['no suggestion', []],
    ])('%s offers only the whole tool', async (_label, suggestions) => {
      stubFetch(() => Response.json({ success: true, data: {} }));
      withClaudeBash(suggestions);
      renderCard();
      await screen.findByRole('button', { name: 'Allow once' });
      expect(await grantLabels()).toEqual([WHOLE]);
    });

    test('a Bash command-analysis warning offers the whole tool', async () => {
      stubFetch(() => Response.json({ success: true, data: {} }));
      withClaudeBash([]);
      windowEvents.current = windowEvents.current.map((entry) => {
        const event = entry.event as Record<string, unknown>;
        if (event.method !== 'request.opened') return entry;
        return {
          ...entry,
          event: {
            ...event,
            payload: {
              ...(event.payload as Record<string, unknown>),
              decisionReason:
                "A variable in this command can't be checked before it runs",
            },
          },
        };
      });
      renderCard();
      await screen.findByRole('button', { name: 'Allow once' });
      expect(await grantLabels()).toEqual([WHOLE]);
    });
  });

  describe('the Station browser server grant', () => {
    const LABEL = 'Allow the Station browser for this session';
    const TOOL = 'mcp__station-browser__browser_click';

    const openedEventId = () => {
      const opened = windowEvents.current.find(
        (entry) =>
          (entry.event as Record<string, unknown>).method === 'request.opened',
      );
      if (!opened) throw new Error('no request.opened event');
      return (opened.event as Record<string, unknown>).eventId;
    };

    /** The browser call as the Claude adapter publishes it. */
    function useBrowserCall(authentic: boolean) {
      windowEvents.current = claudeBashAwaitingApproval().map((entry) => {
        const event = entry.event as Record<string, unknown>;
        if (event.method === 'tool.started')
          return { ...entry, event: { ...event, toolName: TOOL } };
        if (event.method === 'request.opened')
          return {
            ...entry,
            event: {
              ...event,
              title: `Allow ${TOOL}`,
              payload: {
                ...(event.payload as Record<string, unknown>),
                toolName: TOOL,
                ...(authentic ? { stationBrowserServer: true } : {}),
              },
            },
          };
        return entry;
      });
    }

    test('an authentic call offers the choice beside the per-tool one, and choosing it sends the typed scope', async () => {
      const calls = stubFetch(() => Response.json({ success: true, data: {} }));
      useBrowserCall(true);
      renderCard();

      const labels = (await openGrantMenu()).map((item) => item.textContent);
      expect(labels).toEqual([
        'Allow all station-browser.browser_click calls for this session',
        LABEL,
      ]);
      fireEvent.click(await screen.findByRole('menuitem', { name: LABEL }));

      await waitFor(() => expect(calls).toHaveLength(1));
      expect(calls[0].body).toEqual({
        type: 'respondToRequest',
        threadId: 'claude-child-b',
        requestId: 'req-claude-b',
        // The exact prompt the user saw.
        expectedRequestEventId: openedEventId(),
        decision: 'acceptForSession',
        sessionGrantScope: 'server',
      });
    });

    test('the per-tool choice sends no scope', async () => {
      const calls = stubFetch(() => Response.json({ success: true, data: {} }));
      useBrowserCall(true);
      renderCard();

      await pickGrant(
        'Allow all station-browser.browser_click calls for this session',
      );
      await waitFor(() => expect(calls).toHaveLength(1));
      expect(calls[0].body).toMatchObject({ decision: 'acceptForSession' });
      expect(calls[0].body).not.toHaveProperty('sessionGrantScope');
    });

    test('a call the adapter did not find authentic does not show it, whatever its name', async () => {
      stubFetch(() => Response.json({ success: true, data: {} }));
      useBrowserCall(false);
      renderCard();
      await screen.findByRole('button', { name: 'Allow once' });
      expect(await grantLabels()).toEqual([
        'Allow all station-browser.browser_click calls for this session',
      ]);
      expect(screen.queryByText(LABEL)).toBeNull();
    });

    test('an ordinary tool card never shows it', async () => {
      stubFetch(() => Response.json({ success: true, data: {} }));
      renderCard();
      await screen.findByRole('button', { name: 'Allow once' });
      expect(await grantLabels()).toEqual([
        'Allow all Bash commands for this session',
      ]);
      expect(screen.queryByText(LABEL)).toBeNull();
    });
  });

  describe('the session-wide grant', () => {
    const LABEL = 'Allow everything for this session';

    /** The Bash card, with its request marked the way an adapter that honours `all` marks it. */
    function useMarkedRequest(marked: boolean) {
      windowEvents.current = claudeBashAwaitingApproval().map((entry) => {
        const event = entry.event as Record<string, unknown>;
        if (event.method !== 'request.opened') return entry;
        return {
          ...entry,
          event: {
            ...event,
            payload: {
              ...(event.payload as Record<string, unknown>),
              ...(marked ? { sessionGrantAll: true } : {}),
            },
          },
        };
      });
    }

    test('a marked request offers it last, and choosing it sends the typed scope', async () => {
      const calls = stubFetch(() => Response.json({ success: true, data: {} }));
      useMarkedRequest(true);
      renderCard();
      await screen.findByRole('button', { name: MORE });
      expect(await grantLabels()).toEqual([
        'Allow all Bash commands for this session',
        LABEL,
      ]);
      await pickGrant(LABEL);
      await waitFor(() => expect(calls).toHaveLength(1));
      expect(calls[0].body).toMatchObject({
        type: 'respondToRequest',
        decision: 'acceptForSession',
        sessionGrantScope: 'all',
      });
    });

    test('an unmarked request does not offer it', async () => {
      stubFetch(() => Response.json({ success: true, data: {} }));
      useMarkedRequest(false);
      renderCard();
      await screen.findByRole('button', { name: 'Allow once' });
      expect(await grantLabels()).toEqual([
        'Allow all Bash commands for this session',
      ]);
      expect(screen.queryByText(LABEL)).toBeNull();
    });
  });

  test('the inline single-call Claude approval offers only Allow once and Deny', async () => {
    stubFetch(() => Response.json({ success: true, data: {} }));
    const toolName = 'mcp__reports__read';
    windowEvents.current = claudeBashAwaitingApproval().map((entry) => {
      const event = entry.event as Record<string, unknown>;
      if (event.method === 'tool.started')
        return { ...entry, event: { ...event, toolName } };
      if (event.method !== 'request.opened') return entry;
      return {
        ...entry,
        event: {
          ...event,
          title: 'Allow Reports',
          payload: {
            ...(event.payload as Record<string, unknown>),
            toolName,
            singleCallApproval: true,
          },
        },
      };
    });
    renderCard();
    await screen.findByRole('button', { name: 'Allow once' });
    expect(screen.getByRole('button', { name: 'Deny' })).toBeTruthy();
    expect(await grantLabels()).toEqual([]);
  });

  test('the pending approvals strip offers no session choice for a single-call Claude request', async () => {
    stubFetch(() => Response.json({ success: true, data: {} }));
    windowEvents.current = [
      runtimeEvent({
        method: 'turn.started',
        turnId: 'turn-1',
        prompt: 'Review reports',
      }),
      runtimeEvent({
        method: 'request.opened',
        requestId: 'req-reports',
        requestType: 'approval',
        title: 'Allow Reports',
        payload: {
          toolName: 'mcp__reports__read',
          toolCallId: 'toolu-reports',
          agentId: 'agent-1',
          singleCallApproval: true,
        },
      }),
    ];
    renderCard();
    const strip = within(
      await screen.findByRole('region', { name: 'Approvals waiting on you' }),
    );
    expect(
      await strip.findByRole('button', { name: 'Allow once' }),
    ).toBeTruthy();
    expect(strip.getByRole('button', { name: 'Deny' })).toBeTruthy();
    expect(strip.queryByRole('button', { name: MORE })).toBeNull();
  });

  test('#2916: a plan exit card offers no session grant', async () => {
    stubFetch(() => Response.json({ success: true, data: {} }));
    windowEvents.current = claudeBashAwaitingApproval().map((entry) => {
      const event = entry.event as Record<string, unknown>;
      if (event.method === 'tool.started') {
        return {
          ...entry,
          event: {
            ...event,
            toolName: 'ExitPlanMode',
            arguments: { plan: 'Step 1' },
          },
        };
      }
      if (event.method === 'request.opened') {
        return {
          ...entry,
          event: {
            ...event,
            title: 'Allow ExitPlanMode',
            payload: {
              ...(event.payload as Record<string, unknown>),
              toolName: 'ExitPlanMode',
              toolInput: { plan: 'Step 1' },
            },
          },
        };
      }
      return entry;
    });
    renderCard();
    await screen.findByRole('button', { name: 'Allow once' });
    expect(screen.getByRole('button', { name: 'Deny' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: MORE })).toBeNull();
  });

  describe('a second answer for a request that is already settled', () => {
    const refusedAsResolved = (call: WireCall) =>
      call.method === 'POST'
        ? Response.json(
            {
              success: false,
              error: 'This request has already been resolved.',
              code: 'request_event_changed',
            },
            { status: 409 },
          )
        : null;

    test('reads settled, not failed, when the request itself says it was answered', async () => {
      const calls = stubFetch(
        (call) =>
          refusedAsResolved(call) ??
          Response.json({
            success: true,
            data: {
              state: 'resolved',
              reference: {
                threadId: 'claude-child-b',
                requestId: 'req-claude-b',
                requestEventId: 'evt-3',
              },
              message: 'This request has already been resolved.',
            },
          }),
      );
      renderCard();

      fireEvent.click(
        await screen.findByRole('button', { name: 'Allow once' }),
      );

      const status = await screen.findByText('Already answered.');
      expect(status.getAttribute('role')).toBe('status');
      expect(screen.queryByText(/Your decision was not delivered/)).toBeNull();
      // Settledness is read from the exact request, not guessed from the
      // refusal text.
      expect(calls[1]).toMatchObject({
        method: 'GET',
        url: `${API_BASE}/api/orchestration/sessions/claude-child-b/requests/req-claude-b?eventId=evt-3`,
      });
    });

    test('stays a loud failure when the request is still open', async () => {
      stubFetch(
        (call) =>
          refusedAsResolved(call) ??
          Response.json({
            success: true,
            data: {
              state: 'changed',
              reference: {
                threadId: 'claude-child-b',
                requestId: 'req-claude-b',
                requestEventId: 'evt-3',
              },
              message: 'This request changed.',
            },
          }),
      );
      renderCard();

      fireEvent.click(
        await screen.findByRole('button', { name: 'Allow once' }),
      );

      const alert = await screen.findByText(/Your decision was not delivered/);
      expect(alert.closest('[role="alert"]')).not.toBeNull();
      expect(screen.queryByText('Already answered.')).toBeNull();
    });

    test('stays a loud failure when the request cannot be verified', async () => {
      stubFetch(
        (call) =>
          refusedAsResolved(call) ??
          Response.json({
            success: true,
            data: {
              state: 'unavailable',
              reference: {
                threadId: 'claude-child-b',
                requestId: 'req-claude-b',
                requestEventId: 'evt-3',
              },
              message: 'This request could not be verified.',
            },
          }),
      );
      renderCard();

      fireEvent.click(
        await screen.findByRole('button', { name: 'Allow once' }),
      );

      const alert = await screen.findByText(/Your decision was not delivered/);
      expect(alert.closest('[role="alert"]')).not.toBeNull();
      expect(screen.queryByText('Already answered.')).toBeNull();
    });

    test('a refused session grant on an already-answered request grants nothing locally', async () => {
      activeChatsStore.initChat('chat-tab', {
        agentSlug: 'station',
        agentName: 'Station',
        title: 'Plugin authoring',
      });
      try {
        stubFetch(
          (call) =>
            refusedAsResolved(call) ??
            Response.json({
              success: true,
              data: {
                state: 'resolved',
                reference: {
                  threadId: 'claude-child-b',
                  requestId: 'req-claude-b',
                  requestEventId: 'evt-3',
                },
                message: 'This request has already been resolved.',
              },
            }),
        );
        renderCard();

        await pickGrant('Allow all Bash commands for this session');

        await screen.findByText('Already answered.');
        // Which decision settled it is not ours to claim: no local grant.
        expect(
          activeChatsStore.getSnapshot()['chat-tab']?.sessionAutoApprove ?? [],
        ).toEqual([]);
      } finally {
        activeChatsStore.removeChat('chat-tab');
      }
    });
  });

  test('a subagent request whose exact call id misses a same-named main call goes to the strip, not onto that call', async () => {
    sequence = 0;
    windowEvents.current = [
      runtimeEvent({
        method: 'turn.started',
        turnId: 'turn-1',
        prompt: 'Delegate the tests',
      }),
      runtimeEvent({
        method: 'tool.started',
        turnId: 'turn-1',
        itemId: 'main-bash',
        toolCallId: 'main-bash',
        toolName: 'Bash',
        arguments: { command: 'ls' },
      }),
      runtimeEvent({
        method: 'request.opened',
        requestId: 'req-sub',
        requestType: 'approval',
        title: 'Allow Bash',
        payload: { toolName: 'Bash', toolCallId: 'sub-call', agentId: 'a1' },
      }),
    ];
    stubFetch(() => Response.json({ success: true, data: {} }));
    renderCard();

    const strip = await screen.findByRole('region', {
      name: 'Approvals waiting on you',
    });
    expect(
      await within(strip).findByRole('button', { name: 'Allow once' }),
    ).toBeTruthy();
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    // Exactly one card offers buttons: the strip's.
    expect(screen.getAllByRole('button', { name: 'Allow once' })).toHaveLength(
      1,
    );
  });

  describe('an approval with no card of its own (e.g. a Claude subagent call)', () => {
    /** After a reload: the window alone, no live toast or streaming shell. */
    function subagentBashAwaitingApproval() {
      return [
        runtimeEvent({
          method: 'turn.started',
          turnId: 'turn-1',
          prompt: 'Review the plugin with a subagent',
        }),
        runtimeEvent({
          method: 'tool.started',
          turnId: 'turn-1',
          itemId: 'toolu-task',
          toolCallId: 'toolu-task',
          toolName: 'Task',
          arguments: { description: 'Review' },
        }),
        // The subagent's own Bash tool_use never enters the main transcript,
        // so this request's exact call id binds to no row.
        runtimeEvent({
          method: 'request.opened',
          requestId: 'req-subagent',
          requestType: 'approval',
          title: 'Allow Bash',
          payload: {
            toolName: 'Bash',
            toolCallId: 'toolu-subagent-bash',
            toolInput: { command: 'npm test' },
            agentId: 'agent-1',
          },
        }),
      ];
    }

    test('stays answerable from the chat after a reload, naming its own request', async () => {
      sequence = 0;
      windowEvents.current = subagentBashAwaitingApproval();
      const calls = stubFetch(() => Response.json({ success: true, data: {} }));
      renderCard();

      fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));

      await waitFor(() => expect(calls).toHaveLength(1));
      expect(calls[0]?.body).toEqual({
        type: 'respondToRequest',
        threadId: 'claude-child-b',
        requestId: 'req-subagent',
        expectedRequestEventId: 'evt-3',
        decision: 'decline',
      });
      // It was not re-bound onto the parent's same-turn call.
      expect(screen.getAllByRole('button', { name: MORE })).toHaveLength(1);
    });

    test('offers nothing once the request is resolved, its session exited, or a recovery aborted its turn', async () => {
      for (const settle of [
        {
          method: 'request.resolved',
          requestId: 'req-subagent',
          status: 'approved',
        },
        { method: 'session.exited', exitCode: 0 },
        // A boot recovery's abort: no process holds the request any more.
        {
          method: 'turn.aborted',
          turnId: 'turn-1',
          reason: 'interrupted by restart',
          recoveryTerminal: true,
        },
      ]) {
        cleanup();
        sequence = 0;
        windowEvents.current = [
          ...subagentBashAwaitingApproval(),
          runtimeEvent(settle),
        ];
        stubFetch(() => Response.json({ success: true, data: {} }));
        renderCard();
        await screen.findByText(/Review the plugin with a subagent/);
        expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
        expect(
          screen.queryByRole('region', { name: 'Approvals waiting on you' }),
        ).toBeNull();
      }
    });

    test.each([['completed', { method: 'turn.completed', turnId: 'turn-1' }]])(
      'stays answerable after the MAIN turn %s — a background subagent outlives it',
      async (_name, end) => {
        sequence = 0;
        windowEvents.current = [
          ...subagentBashAwaitingApproval(),
          runtimeEvent(end),
        ];
        stubFetch(() => Response.json({ success: true, data: {} }));
        renderCard();
        const strip = await screen.findByRole('region', {
          name: 'Approvals waiting on you',
        });
        expect(
          await within(strip).findByRole('button', { name: 'Deny' }),
        ).toBeTruthy();
      },
    );

    test('a main-thread request with no card is retired by its turn end', async () => {
      sequence = 0;
      windowEvents.current = [
        runtimeEvent({
          method: 'turn.started',
          turnId: 'turn-1',
          prompt: 'Go',
        }),
        // Codex-shaped: no tool name, no call id, no agent id.
        runtimeEvent({
          method: 'request.opened',
          requestId: 'req-codex',
          requestType: 'approval',
          title: 'rm -rf build',
          payload: { command: 'rm -rf build' },
        }),
        runtimeEvent({
          method: 'turn.aborted',
          turnId: 'turn-1',
          reason: 'interrupted',
        }),
      ];
      stubFetch(() => Response.json({ success: true, data: {} }));
      renderCard();
      await screen.findByText('Go');
      expect(
        screen.queryByRole('region', { name: 'Approvals waiting on you' }),
      ).toBeNull();
    });

    test('is offered in the pending-approvals strip, never as a transcript message', async () => {
      sequence = 0;
      windowEvents.current = subagentBashAwaitingApproval();
      stubFetch(() => Response.json({ success: true, data: {} }));
      renderCard();

      const strip = await screen.findByRole('region', {
        name: 'Approvals waiting on you',
      });
      expect(
        await within(strip).findByRole('button', { name: 'Allow once' }),
      ).toBeTruthy();
      // Not a message row: no message anchor holds it, and no transcript row
      // was invented for it.
      expect(strip.closest('[data-chat-message-key]')).toBeNull();
      for (const row of document.querySelectorAll('[data-chat-message-key]')) {
        expect(row.getAttribute('data-chat-message-key')).not.toMatch(
          /pending/,
        );
      }
    });

    // #2344: the strip's live region is mounted before any request waits —
    // a region created together with its first message is often not read.
    test('announces a waiting request through a polite region that was already there', async () => {
      sequence = 0;
      windowEvents.current = [
        runtimeEvent({
          method: 'turn.started',
          turnId: 'turn-1',
          prompt: 'Nothing to approve yet',
        }),
      ];
      stubFetch(() => Response.json({ success: true, data: {} }));
      const card = renderCard();
      await screen.findByText('Nothing to approve yet');
      const region = screen.getByRole('status', {
        name: 'Approval announcements',
      });
      expect(region.getAttribute('aria-live')).toBe('polite');
      expect(region.textContent).toBe('');

      // The request arrives on the SAME mount, into the region that was
      // already there.
      sequence = 0;
      windowEvents.current = subagentBashAwaitingApproval();
      card.rerender();
      expect(
        screen.getByRole('status', { name: 'Approval announcements' }),
      ).toBe(region);
      await waitFor(() =>
        expect(
          screen.getByRole('status', { name: 'Approval announcements' })
            .textContent,
        ).toBe('Needs approval: Bash'),
      );
    });

    /** The polite region's current text. */
    const announced = () =>
      screen.getByRole('status', { name: 'Approval announcements' })
        .textContent;

    test('opening a chat whose request was already waiting announces nothing, though history loads after mount', async () => {
      // As the real window does: unsettled at first render, with no request
      // yet. (One turn is shown so the list renders at all; the dock mounts
      // it only once there is a message.)
      sequence = 0;
      const [firstTurn, ...rest] = subagentBashAwaitingApproval();
      windowEvents.current = [firstTurn!];
      windowEvents.settled = false;
      stubFetch(() => Response.json({ success: true, data: {} }));
      const card = renderCard();
      await screen.findByText(/Review the plugin with a subagent/);
      expect(announced()).toBe('');

      // …then history arrives, carrying a request that was waiting all
      // along, in the same render that settles the window.
      windowEvents.current = [firstTurn!, ...rest];
      windowEvents.settled = true;
      card.rerender();
      await screen.findByRole('region', { name: 'Approvals waiting on you' });
      expect(announced()).toBe('');

      // A request that arrives AFTER the window settled is news.
      windowEvents.current = [
        ...windowEvents.current,
        runtimeEvent({
          method: 'request.opened',
          requestId: 'req-late',
          requestType: 'approval',
          title: 'Allow Write',
          payload: {
            toolName: 'Write',
            toolCallId: 'toolu-late',
            agentId: 'agent-1',
          },
        }),
      ];
      card.rerender();
      await waitFor(() => expect(announced()).toBe('Needs approval: Write'));
    });

    test('the replay-to-live flip announces nothing already waiting, and a later request is announced', async () => {
      sequence = 0;
      windowEvents.current = subagentBashAwaitingApproval();
      stubFetch(() => Response.json({ success: true, data: {} }));
      const replaying = chatSession({
        replay: {
          mode: 'timeline',
          sourceThreadId: 'claude-child-b',
          tapeEventCount: 0,
        },
      });
      const card = renderCard(replaying);
      await screen.findByText(/Review the plugin with a subagent/);
      expect(
        screen.queryByRole('region', { name: 'Approvals waiting on you' }),
      ).toBeNull();

      card.rerender(chatSession());
      await screen.findByRole('region', { name: 'Approvals waiting on you' });
      expect(announced()).toBe('');

      windowEvents.current = [
        ...windowEvents.current,
        runtimeEvent({
          method: 'request.opened',
          requestId: 'req-after-flip',
          requestType: 'approval',
          title: 'Allow Edit',
          payload: {
            toolName: 'Edit',
            toolCallId: 'toolu-after-flip',
            agentId: 'agent-1',
          },
        }),
      ];
      card.rerender(chatSession());
      await waitFor(() => expect(announced()).toBe('Needs approval: Edit'));
    });

    test('lists only requests with no answerable card, and never takes the last row’s buttons', async () => {
      sequence = 0;
      windowEvents.current = [
        ...subagentBashAwaitingApproval(),
        // The parent's own Bash call, bound to its own request.
        runtimeEvent({
          method: 'tool.started',
          turnId: 'turn-1',
          itemId: 'toolu-parent-bash',
          toolCallId: 'toolu-parent-bash',
          toolName: 'Bash',
          arguments: { command: 'ls' },
        }),
        runtimeEvent({
          method: 'request.opened',
          requestId: 'req-parent',
          requestType: 'approval',
          title: 'Allow Bash',
          payload: { toolName: 'Bash', toolCallId: 'toolu-parent-bash' },
        }),
      ];
      const calls = stubFetch(() => Response.json({ success: true, data: {} }));
      renderCard();

      const strip = await screen.findByRole('region', {
        name: 'Approvals waiting on you',
      });
      // One card in the strip: the subagent's. The parent's card stays on
      // its own row, the last one, with its buttons.
      await waitFor(() =>
        expect(screen.getAllByRole('button', { name: 'Deny' })).toHaveLength(2),
      );
      expect(
        within(strip).getAllByRole('button', { name: 'Deny' }),
      ).toHaveLength(1);
      const rowDeny = screen
        .getAllByRole('button', { name: 'Deny' })
        .find((button) => !strip.contains(button));
      fireEvent.click(rowDeny!);
      await waitFor(() => expect(calls).toHaveLength(1));
      expect(calls[0]?.body).toMatchObject({ requestId: 'req-parent' });
    });

    test('each session in a lineage offers its own request', async () => {
      sequence = 0;
      windowEvents.current = [
        runtimeEvent({
          method: 'turn.started',
          threadId: 'claude-child-a',
          turnId: 'turn-a',
          prompt: 'Earlier session',
        }),
        runtimeEvent({
          method: 'request.opened',
          threadId: 'claude-child-a',
          requestId: 'req-same-id',
          requestType: 'approval',
          title: 'Allow Read',
          payload: {
            toolName: 'Read',
            toolCallId: 'toolu-a',
            // The engine's outside-working-directory ask (#2915).
            suggestions: [
              {
                type: 'addRules',
                rules: [{ toolName: 'Read', ruleContent: '//work/b/**' }],
                behavior: 'allow',
                destination: 'session',
              },
            ],
          },
        }),
        runtimeEvent({
          method: 'turn.started',
          turnId: 'turn-b',
          prompt: 'Current session',
        }),
        runtimeEvent({
          method: 'request.opened',
          requestId: 'req-same-id',
          requestType: 'approval',
          title: 'Allow Bash',
          payload: { toolName: 'Bash', toolCallId: 'toolu-b' },
        }),
      ];
      const calls = stubFetch(() => Response.json({ success: true, data: {} }));
      renderCard();

      const strip = await screen.findByRole('region', {
        name: 'Approvals waiting on you',
      });
      await pickGrant(
        'Allow reading this folder for this session',
        within(strip),
        0,
      );
      await pickGrant(
        'Allow all Bash commands for this session',
        within(strip),
        1,
      );
      await waitFor(() => expect(calls).toHaveLength(2));
      expect(calls.map((call) => call.body)).toEqual([
        expect.objectContaining({
          threadId: 'claude-child-a',
          requestId: 'req-same-id',
          expectedRequestEventId: 'evt-2',
        }),
        expect.objectContaining({
          threadId: 'claude-child-b',
          requestId: 'req-same-id',
          expectedRequestEventId: 'evt-4',
        }),
      ]);
    });
  });

  test('a bound card answers from a row that is not the last one', async () => {
    sequence = 0;
    windowEvents.current = [
      ...claudeBashAwaitingApproval(),
      // A later turn puts another row after the card's row.
      runtimeEvent({
        method: 'turn.started',
        turnId: 'turn-2',
        prompt: 'And another thing',
      }),
    ];
    const calls = stubFetch(() => Response.json({ success: true, data: {} }));
    renderCard();

    await screen.findByText('And another thing');
    // Still on its own row: nothing was moved to the strip.
    expect(
      screen.queryByRole('region', { name: 'Approvals waiting on you' }),
    ).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toMatchObject({
      requestId: 'req-claude-b',
      expectedRequestEventId: 'evt-3',
      decision: 'accept',
    });
  });

  test.each([
    [
      'aborted',
      { method: 'turn.aborted', turnId: 'turn-1', reason: 'interrupted' },
    ],
    ['completed', { method: 'turn.completed', turnId: 'turn-1' }],
    ['exited', { method: 'session.exited', exitCode: 0 }],
  ])(
    'an old bound card offers no buttons once its turn %s',
    async (_name, end) => {
      sequence = 0;
      windowEvents.current = [
        ...claudeBashAwaitingApproval(),
        runtimeEvent(end),
        runtimeEvent({
          method: 'turn.started',
          turnId: 'turn-2',
          prompt: 'Later work',
        }),
        runtimeEvent({
          method: 'turn.completed',
          turnId: 'turn-2',
          outputText: 'Done later',
        }),
      ];
      stubFetch(() => Response.json({ success: true, data: {} }));
      renderCard();

      await screen.findByText('Later work');
      expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
      expect(
        screen.queryByRole('region', { name: 'Approvals waiting on you' }),
      ).toBeNull();
      // It says it never ran, rather than reading as a call with no result.
      // A stopped reply ends with the same word, in italics.
      expect(
        screen.getAllByText('Canceled').filter((node) => !node.closest('em')),
      ).toHaveLength(1);
      expect(screen.queryByText('No result recorded')).toBeNull();
    },
  );

  test('a card whose request was settled as cancelled reads Canceled', async () => {
    sequence = 0;
    windowEvents.current = [
      ...claudeBashAwaitingApproval(),
      runtimeEvent({
        method: 'request.resolved',
        requestId: 'req-claude-b',
        status: 'cancelled',
      }),
    ];
    stubFetch(() => Response.json({ success: true, data: {} }));
    renderCard();
    expect(await screen.findByText('Canceled')).toBeTruthy();
    expect(screen.queryByText('No result recorded')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  });

  test('a request on the turn the live streaming shell holds is answerable from the strip', async () => {
    const calls = stubFetch(() => Response.json({ success: true, data: {} }));
    // The shell renders the open turn, so its projected row (with the bound
    // card) is left out of the transcript.
    renderCard(
      chatSession({
        orchestrationTurnOpen: true,
        openTurnId: 'turn-1',
        status: 'sending',
      }),
    );

    const strip = await screen.findByRole('region', {
      name: 'Approvals waiting on you',
    });
    fireEvent.click(
      await within(strip).findByRole('button', { name: 'Allow once' }),
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toMatchObject({
      threadId: 'claude-child-b',
      requestId: 'req-claude-b',
      expectedRequestEventId: 'evt-3',
    });
  });
});
