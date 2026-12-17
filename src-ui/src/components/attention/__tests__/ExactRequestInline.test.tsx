// @vitest-environment jsdom

import type { ApprovalAttentionItem } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const reference = {
  threadId: 'session-a',
  requestId: 'request-a',
  requestEventId: 'event-a',
};
const authority = {
  apiBase: 'https://station.test',
  authorityKey: 'fixture-a',
  isCurrent: () => true,
};

vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => authority,
  useApiBase: () => ({ apiBase: authority.apiBase }),
}));

const openConversation = vi.fn();
vi.mock('../../../lib/openApprovalConversation', () => ({
  openApprovalConversation: (href: string) => openConversation(href),
}));

import { mountedDecisionSurfaces } from '../../../lib/custom-appearance/decision-surfaces';
import { AttentionCard } from '../AttentionCard';
import { AttentionHistoryItem } from '../AttentionHistoryItem';
import { ExactRequestInline } from '../ExactRequestInline';

const open = {
  state: 'open',
  reference,
  requestType: 'permission',
  provider: 'claude',
  title: 'Run a shell command',
  body: 'Command: pnpm install --frozen-lockfile',
  openedAt: '2026-09-04T00:00:00Z',
  answerability: { answerable: true },
  canRespond: true,
  allowedDecisions: approvalDecisions({ onceLabel: 'Approve once' }),
};
const ok = (data: unknown, extra: object = {}) =>
  new Response(JSON.stringify({ success: true, data, ...extra }), {
    headers: { 'Content-Type': 'application/json' },
  });

const fetchCalls = () =>
  (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls as [
    unknown,
    RequestInit | undefined,
  ][];

function wrap(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{node}</QueryClientProvider>,
  );
}

beforeEach(() => {
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    credential: 'fixture',
    requestAuthority: authority,
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
});

test('Approve once answers the exact request once, through the guarded path', async () => {
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) =>
    init?.method === 'POST'
      ? ok(null, { receipt: { commandId: 'receipt-a' } })
      : ok(open),
  );
  vi.stubGlobal('fetch', fetch);
  wrap(<ExactRequestInline reference={reference} openHref="/?chat=a" />);

  const approve = await screen.findByRole('button', { name: 'Approve once' });
  // Custom CSS is held off while this decision is on screen.
  expect(mountedDecisionSurfaces()).toContain('exact-request-decision');
  await waitFor(() =>
    expect((approve as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(approve);
  fireEvent.click(approve);

  expect(await screen.findByText(/Decision sent\./)).toBeTruthy();
  // As every accepted inbox approval does, it opens the conversation.
  expect(openConversation).toHaveBeenCalledWith('/?chat=a');
  const writes = fetch.mock.calls.filter((call) => call[1]?.method === 'POST');
  expect(writes).toHaveLength(1);
  expect(JSON.parse(String(writes[0]?.[1]?.body))).toMatchObject({
    expectedRequestEventId: 'event-a',
    decision: 'accept',
  });
});

test('Details shows the full request inline, on demand', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ok(open)),
  );
  wrap(<ExactRequestInline reference={reference} />);
  await screen.findByRole('button', { name: 'Approve once' });
  expect(
    screen.queryByText('Command: pnpm install --frozen-lockfile'),
  ).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Details' }));
  expect(
    await screen.findByText('Command: pnpm install --frozen-lockfile'),
  ).toBeTruthy();
  expect(screen.getByText(/Asked by Claude Code/)).toBeTruthy();
});

test('an already-answered request says so and offers no decision', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      ok({
        state: 'resolved',
        reference,
        message: 'This request was already answered.',
      }),
    ),
  );
  wrap(<ExactRequestInline reference={reference} openHref="/?chat=a" />);

  expect(
    await screen.findByText(/This request was already answered\./),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Approve once' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Open chat' })).toBeTruthy();
});

test('a failed decision stays on the row, checks in the background, and falls back to Check again', async () => {
  let reads = 0;
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') {
      return new Response(JSON.stringify({ success: false, error: 'boom' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    reads += 1;
    if (reads === 1) return ok(open);
    return new Response(JSON.stringify({ success: false, error: 'offline' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetch);
  wrap(<ExactRequestInline reference={reference} />);
  const approve = await screen.findByRole('button', { name: 'Approve once' });
  await waitFor(() =>
    expect((approve as HTMLButtonElement).disabled).toBe(false),
  );
  await act(async () => {
    fireEvent.click(approve);
  });

  expect(await screen.findByText("Couldn't confirm the decision")).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  // An unconfirmed attempt is never re-sent from here.
  expect(
    (screen.getByRole('button', { name: 'Approve once' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  await act(async () => {
    window.dispatchEvent(new Event('online'));
  });
  await waitFor(() => expect(reads).toBeGreaterThanOrEqual(2));
  expect(
    fetch.mock.calls.filter((call) => call[1]?.method === 'POST'),
  ).toHaveLength(1);
});

test("the tray row answers an exact request inline and never through the notification's own action", async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ok(open)),
  );
  const onAction = vi.fn();
  const item: ApprovalAttentionItem = {
    id: 'approval:notif-1',
    kind: 'approval',
    title: 'Run a shell command',
    createdAt: '2026-09-04T00:00:00Z',
    updatedAt: '2026-09-04T00:00:00Z',
    openHref: '/?chat=session-a',
    source: { notificationId: 'notif-1', notificationSource: 'approval-inbox' },
    actions: [{ id: 'accept', label: 'Allow once', variant: 'primary' }],
    allowedDecisions: open.allowedDecisions,
    requestReference: reference,
  };
  wrap(
    <AttentionHistoryItem
      onMarkDone={vi.fn()}
      item={item}
      isPending={false}
      isDismissPending={false}
      onAction={onAction}
      onClose={vi.fn()}
      onDismiss={vi.fn()}
    />,
  );

  expect(screen.getByTestId('exact-request-inline')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  const approve = await screen.findByRole('button', { name: 'Approve once' });
  await waitFor(() =>
    expect((approve as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(approve);
  // Answered through the exact-request route, never the notification action.
  await waitFor(() =>
    expect(fetchCalls().some((call) => call[1]?.method === 'POST')).toBe(true),
  );
  expect(onAction).not.toHaveBeenCalled();
});

test('a newer exact request on the same row can be answered again', async () => {
  const fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST')
      return ok(null, { receipt: { commandId: 'r' } });
    const eventId =
      new URL(String(url)).searchParams.get('eventId') ?? 'event-a';
    return ok({
      ...open,
      reference: { ...reference, requestEventId: eventId },
    });
  });
  vi.stubGlobal('fetch', fetch);
  const view = wrap(<ExactRequestInline reference={reference} />);
  const click = async () => {
    const approve = await screen.findByRole('button', { name: 'Approve once' });
    await waitFor(() =>
      expect((approve as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(approve);
  };
  await click();
  await screen.findByText(/Decision sent\./);

  view.rerender(
    <QueryClientProvider client={new QueryClient()}>
      <ExactRequestInline
        reference={{ ...reference, requestEventId: 'event-b' }}
      />
    </QueryClientProvider>,
  );
  await click();
  await waitFor(() =>
    expect(
      fetch.mock.calls.filter((call) => call[1]?.method === 'POST'),
    ).toHaveLength(2),
  );
});

test('outside the inbox an approval card keeps Inspect request', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ok(open)),
  );
  wrap(
    <AttentionCard
      item={{
        id: 'approval:notif-1',
        kind: 'approval',
        title: 'Run a shell command',
        createdAt: '2026-09-04T00:00:00Z',
        updatedAt: '2026-09-04T00:00:00Z',
        source: {
          notificationId: 'notif-1',
          notificationSource: 'approval-inbox',
        },
        actions: [],
        allowedDecisions: open.allowedDecisions,
        requestReference: reference,
      }}
    />,
  );
  expect(screen.getByRole('button', { name: 'Inspect request' })).toBeTruthy();
  expect(screen.queryByTestId('exact-request-inline')).toBeNull();
});

test('an AskUserQuestion form keeps an exact Attention inspection route and input pill', async () => {
  const { mapServerRequestToEvent } = await import(
    '../../../../../src-server/providers/adapters/codex-adapter-events'
  );
  const { attentionRequestReference } = await import(
    '../../../../../src-server/services/orchestration/request-inspection'
  );
  const { unansweredApprovalRequests } = await import(
    '../../../hooks/orchestration/pendingRequestRows'
  );
  const { deriveChatStatus } = await import('../../status/chatStatus');
  const { ChatStatusPill } = await import('../../status/ChatStatusPill');
  const event = mapServerRequestToEvent(
    'session-a',
    'request-a',
    'item/tool/requestUserInput',
    {
      questions: [
        {
          id: 'q',
          header: 'Choice',
          question: 'Which option?',
          options: [
            { label: 'A', description: '' },
            { label: 'B', description: '' },
          ],
        },
      ],
    },
    '2026-11-01T00:00:00Z',
  )!;
  expect(event.requestType).toBe('approval');
  const exact = attentionRequestReference(event, 'session-a');
  expect(exact).toEqual({
    threadId: 'session-a',
    requestId: 'request-a',
    requestEventId: event.eventId,
  });
  const [row] = unansweredApprovalRequests([], [event]);
  expect(row.requestKind).toBe('input');
  const fetch = vi.fn(async () =>
    ok({ ...open, reference: exact, requiresAnswers: true }),
  );
  vi.stubGlobal('fetch', fetch);
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  wrap(
    <>
      <ChatStatusPill
        status={deriveChatStatus({
          approvalCount: row.requestKind === 'approval' ? 1 : 0,
          inputCount: row.requestKind === 'input' ? 1 : 0,
          turnLive: true,
          waitingOnUser: true,
        })}
      />
      <AttentionCard
        item={{
          id: 'review_pending:session-a',
          kind: 'review_pending',
          title: event.title,
          createdAt: event.createdAt,
          updatedAt: event.createdAt,
          source: { threadId: 'session-a' },
          sessionId: 'session-a',
          openHref: '/?chat=session-a',
          requestReference: exact!,
        }}
      />
    </>,
  );
  expect(screen.getAllByText('Needs you').length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: 'Inspect request' }));
  expect(
    await screen.findByText('Answer the agent’s questions in the chat.'),
  ).toBeTruthy();
  expect(fetch.mock.calls.length).toBeGreaterThan(0);
  expect(screen.queryByRole('textbox')).toBeNull();
});

describe('an approval answered away from a chat an automation rule started (#5869)', () => {
  const ruleReference = {
    threadId: 'task-rule-task-1',
    requestId: 'request-r',
    requestEventId: 'event-r',
  };
  const stubStation = (held: boolean, answered = ruleReference) => {
    const holdReads: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        const path = String(url);
        if (path.endsWith('/automation-hold')) {
          holdReads.push(path);
          return ok({ held });
        }
        return ok({ ...open, reference: answered });
      }),
    );
    return holdReads;
  };
  const historyItem = (
    requestReference: typeof reference,
  ): ApprovalAttentionItem => ({
    id: 'approval:notif-r',
    kind: 'approval',
    title: 'Run a shell command',
    createdAt: '2026-09-04T00:00:00Z',
    updatedAt: '2026-09-04T00:00:00Z',
    openHref: `/?chat=${requestReference.threadId}`,
    source: { notificationId: 'notif-r', notificationSource: 'approval-inbox' },
    actions: [{ id: 'accept', label: 'Allow once', variant: 'primary' }],
    allowedDecisions: approvalDecisions({}),
    requestReference,
  });

  test('the notification list and the chat’s inbox row show the marker for a held chat', async () => {
    const holdReads = stubStation(true);
    wrap(
      <AttentionHistoryItem
        onMarkDone={vi.fn()}
        item={historyItem(ruleReference)}
        isPending={false}
        isDismissPending={false}
        onAction={vi.fn()}
        onClose={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    const marker = await screen.findByTestId('automation-chat-marker');
    expect(marker.textContent).toContain('Automation chat');
    expect(holdReads[0]).toContain(
      '/api/orchestration/sessions/task-rule-task-1/automation-hold',
    );
    cleanup();
    stubStation(true);
    wrap(<ExactRequestInline reference={ruleReference} conversationRow />);
    expect(await screen.findByTestId('automation-chat-marker')).toBeTruthy();
  });

  test('a chat Station says is not held shows none', async () => {
    const holdReads = stubStation(false);
    wrap(<ExactRequestInline reference={ruleReference} conversationRow />);
    await screen.findByRole('button', { name: 'Approve once' });
    await waitFor(() => expect(holdReads).toHaveLength(1));
    await act(async () => {});
    expect(screen.queryByTestId('automation-chat-marker')).toBeNull();
  });

  // Away from its chat, a row asks only about a Task's Session or a later
  // Session of that conversation, so a list does not cost a read per row.
  test('a chat with no Task is never asked about a hold', async () => {
    const holdReads = stubStation(true, reference);
    wrap(<ExactRequestInline reference={reference} conversationRow />);
    await screen.findByRole('button', { name: 'Approve once' });
    await act(async () => {});
    expect(holdReads).toEqual([]);
    expect(screen.queryByTestId('automation-chat-marker')).toBeNull();
  });

  test("a later Session of a rule's chat is asked, and shows the mark", async () => {
    const continuation = {
      ...ruleReference,
      threadId: 'task-rule-task-1:session:0b8f2a7e-5c1d-4e7a-9f3b-2d6c8e1a4b5f',
    };
    const holdReads = stubStation(true, continuation);
    wrap(<ExactRequestInline reference={continuation} conversationRow />);
    expect(await screen.findByTestId('automation-chat-marker')).toBeTruthy();
    expect(holdReads).toEqual([
      `https://station.test/api/orchestration/sessions/${encodeURIComponent(continuation.threadId)}/automation-hold`,
    ]);
  });
});
