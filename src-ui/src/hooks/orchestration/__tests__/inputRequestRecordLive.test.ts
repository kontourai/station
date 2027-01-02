/**
 * @vitest-environment jsdom
 */

/**
 * #3390 (#3331 R1/R7): the live half of an input request's transcript
 * record. The open turn is drawn by the streaming shell, not the projection,
 * so `request.opened` writes the record into the shell and `request.resolved`
 * — however it was answered, here or on another device — records its
 * outcome there. Folded through the real live handlers and the real store.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';

vi.mock('../../../contexts/ToastContext', () => ({
  toastStore: {
    dismiss: vi.fn(),
    show: vi.fn(),
    showToolApproval: vi.fn(() => 'toast-1'),
    dismissApprovalRequest: vi.fn(),
  },
}));

let activeChatsStore: import('../../../contexts/active-chats-store').ActiveChatsStore;
let toastStore: typeof import('../../../contexts/ToastContext').toastStore;
let handleRequestOpenedEvent: typeof import('../approvalHandlers').handleRequestOpenedEvent;
let handleRequestResolvedEvent: typeof import('../approvalHandlers').handleRequestResolvedEvent;
let handleToolStartedEvent: typeof import('../streamHandlers').handleToolStartedEvent;

const form = {
  schema: 'station.input-request/v1',
  source: 'mcp:fixture',
  requester: 'fixture',
  message: 'Who should the report go to?',
  body: {
    kind: 'form',
    fields: [{ name: 'name', required: true, kind: 'string' }],
  },
};

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.doMock('../../../contexts/active-chats-store', async () => {
    const actual = await vi.importActual<
      typeof import('../../../contexts/active-chats-store')
    >('../../../contexts/active-chats-store');
    const store = new actual.ActiveChatsStore({
      storage: { getItem: () => null, setItem: () => {} },
    });
    return { ...actual, activeChatsStore: store };
  });
  ({ activeChatsStore } = await import('../../../contexts/active-chats-store'));
  ({ handleRequestOpenedEvent, handleRequestResolvedEvent } = await import(
    '../approvalHandlers'
  ));
  ({ handleToolStartedEvent } = await import('../streamHandlers'));
  ({ toastStore } = await import('../../../contexts/ToastContext'));
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('../../../contexts/active-chats-store');
  vi.resetModules();
});

beforeEach(() => {
  for (const threadId of Object.keys(activeChatsStore.getSnapshot()))
    activeChatsStore.removeChat(threadId);
  activeChatsStore.initChat('thread-1', {
    agentSlug: 'dev',
    agentName: 'Dev',
    title: 'Live record',
    orchestrationSessionStarted: true,
  });
  activeChatsStore.updateChat('thread-1', {
    orchestrationTurnOpen: true,
    openTurnId: 'turn-1',
    streamingMessage: {
      role: 'assistant',
      content: '',
      contentParts: [{ type: 'text', content: 'Working…' }],
    } as never,
  });
});

const shellRecords = () =>
  (
    activeChatsStore.getSnapshot()['thread-1']?.streamingMessage
      ?.contentParts ?? []
  )
    .filter((part) => part.type === 'input-request')
    .map((part) => part.inputRequestRecord);

function opened(
  requestId: string,
  payload: Record<string, unknown>,
  provider = 'codex',
) {
  return {
    eventId: `evt-${requestId}`,
    provider,
    threadId: 'thread-1',
    turnId: 'turn-1',
    createdAt: '2026-10-05T00:00:00.000Z',
    method: 'request.opened',
    requestId,
    requestType: 'approval',
    title: 'fixture needs your input',
    payload,
  } as never;
}

function resolved(requestId: string, status: string) {
  return {
    eventId: `res-${requestId}`,
    provider: 'codex',
    threadId: 'thread-1',
    createdAt: '2026-10-05T00:00:01.000Z',
    method: 'request.resolved',
    requestId,
    status,
  } as never;
}

describe('#3390 live input request record', () => {
  test('the live transcript keeps the question when another device answers it', () => {
    const prompt = 'Should climbs under 5 m count?';
    handleRequestOpenedEvent(
      'http://localhost:0',
      opened('climbs', {
        inputRequest: {
          ...form,
          source: 'harness:claude',
          requester: 'Claude',
          message: 'The agent has questions for you',
          body: {
            kind: 'form',
            fields: [
              { name: 'height', kind: 'string', title: prompt, required: true },
            ],
          },
        },
      }),
    );
    handleRequestResolvedEvent(resolved('climbs', 'approved'));
    expect(shellRecords()).toMatchObject([
      {
        requester: 'Claude Code',
        message: prompt,
        questions: [prompt],
        outcome: 'accepted',
      },
    ]);
  });

  test('a form opens pending in the streaming shell and records an answer given elsewhere', () => {
    handleRequestOpenedEvent(
      'http://localhost:0',
      opened('form-1', { inputRequest: form }),
    );
    expect(shellRecords()).toEqual([
      {
        requestId: 'form-1',
        threadId: 'thread-1',
        eventId: 'evt-form-1',
        kind: 'form',
        requester: 'fixture',
        message: 'Who should the report go to?',
        outcome: 'pending',
      },
    ]);
    // Nothing was answered on this client: only the resolution arrives.
    handleRequestResolvedEvent(resolved('form-1', 'approved'));
    expect(shellRecords().map((record) => record?.outcome)).toEqual([
      'accepted',
    ]);
  });

  test.each([
    ['station-agent', 'expired', 'mcp-form-hour-elapsed', true],
    ['station-agent', 'expired', 'turn-interrupted', undefined],
    ['station-agent', 'cancelled', 'mcp-form-hour-elapsed', undefined],
    ['codex', 'expired', 'mcp-form-hour-elapsed', undefined],
  ] as const)(
    'settles a live form from the full event (%s, %s, %s)',
    (provider, status, reason, expiredAfterHour) => {
      handleRequestOpenedEvent(
        'http://localhost:0',
        opened('details', { inputRequest: form }, provider),
      );
      expect(shellRecords()).toMatchObject([
        { requestId: 'details', kind: 'form', outcome: 'pending' },
      ]);
      handleRequestResolvedEvent({
        eventId: 'res-details',
        provider,
        threadId: 'thread-1',
        method: 'request.resolved',
        requestId: 'details',
        createdAt: '2026-10-05T01:00:00.000Z',
        status,
        response: { reason },
      });
      expect(shellRecords()).toMatchObject([
        { requestId: 'details', outcome: status },
      ]);
      expect(shellRecords()[0]?.formExpiredAfterHour).toBe(expiredAfterHour);
      expect(
        activeChatsStore.getSnapshot()['thread-1']?.pendingApprovals,
      ).toEqual([]);
    },
  );

  test('a link opens pending as a link, raises no one-click toast, and records opened', () => {
    vi.mocked(toastStore.showToolApproval).mockClear();
    handleRequestOpenedEvent(
      'http://localhost:0',
      opened('link-1', {
        inputRequest: {
          schema: 'station.input-request/v1',
          source: 'harness:kiro',
          requester: 'Kiro',
          message: 'Sign in to the docs MCP server',
          body: {
            kind: 'url',
            url: 'https://auth.example.com/authorize?x=1',
            purpose: 'mcp-sign-in',
          },
        },
      }),
    );
    expect(shellRecords()).toEqual([
      {
        requestId: 'link-1',
        threadId: 'thread-1',
        eventId: 'evt-link-1',
        kind: 'url',
        requester: 'Kiro',
        message: 'Sign in to the docs MCP server',
        outcome: 'pending',
      },
    ]);
    // An Allow on a toast would say a link nobody showed was opened.
    expect(toastStore.showToolApproval).not.toHaveBeenCalled();
    handleRequestResolvedEvent(resolved('link-1', 'approved'));
    expect(shellRecords().map((record) => record?.outcome)).toEqual(['opened']);
  });

  test('an approval with no call on the shell records allowed or denied; one bound to a call does not', () => {
    handleToolStartedEvent({
      eventId: 'tool-evt',
      provider: 'codex',
      threadId: 'thread-1',
      turnId: 'turn-1',
      createdAt: '2026-10-05T00:00:00.000Z',
      method: 'tool.started',
      toolCallId: 'call-1',
      toolName: 'Bash',
      arguments: { command: 'ls' },
    } as never);
    handleRequestOpenedEvent(
      'http://localhost:0',
      opened('bound', { toolName: 'Bash', toolCallId: 'call-1' }),
    );
    handleRequestOpenedEvent(
      'http://localhost:0',
      opened('unbound', { command: 'git push' }),
    );
    handleRequestResolvedEvent(resolved('unbound', 'denied'));
    expect(shellRecords()).toEqual([
      expect.objectContaining({
        requestId: 'unbound',
        kind: 'decision',
        requester: 'A tool call',
        outcome: 'denied',
      }),
    ]);
  });

  test('no streaming turn: nothing is written, the projection owns the row', () => {
    activeChatsStore.updateChat('thread-1', {
      orchestrationTurnOpen: false,
      streamingMessage: undefined,
    });
    handleRequestOpenedEvent(
      'http://localhost:0',
      opened('form-2', { inputRequest: form }),
    );
    expect(shellRecords()).toEqual([]);
  });

  test('a long form message is recorded as its first line, as the projection does', () => {
    handleRequestOpenedEvent(
      'http://station.test',
      opened('plan-1', {
        inputRequest: {
          ...form,
          message:
            'Session storage on SQLite\n\n# Migrate\n\nA long plan body.',
        },
      }),
    );
    expect(shellRecords()[0]?.message).toBe('Session storage on SQLite…');
  });
});
