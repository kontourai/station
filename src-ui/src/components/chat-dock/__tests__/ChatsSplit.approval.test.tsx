// @vitest-environment jsdom

import { setClientCredentialResolver } from '@kontourai/station-sdk';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { KeyboardShortcutsProvider } from '../../../contexts/KeyboardShortcutsContext';
import type { HomeWorkItem } from '../../../views/home/home-view-model';
import type { WorkFacts } from '../../../views/home/work-facts';
import { ChatsSplit } from '../ChatsSplit';

const authority = {
  apiBase: 'https://station.test',
  authorityKey: 'fixture-a',
  isCurrent: () => true,
};

vi.mock('../../../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));
vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => authority,
  useApiBase: () => ({ apiBase: authority.apiBase }),
}));
vi.mock('../../../lib/openApprovalConversation', () => ({
  openApprovalConversation: vi.fn(),
}));

const NOW = Date.parse('2026-12-09T18:00:00Z');
const reference = {
  threadId: 'thread-waiting',
  requestId: 'request-a',
  requestEventId: 'event-a',
};
const waiting: HomeWorkItem = {
  id: 'waiting',
  kind: 'chat',
  kindLabel: 'Direct chat',
  title: 'Waiting on approval',
  projectLabel: 'Station',
  agentLabel: 'Coder',
  modelLabel: 'GPT-5',
  updatedAt: NOW - 30_000,
  lifecycleLabel: 'Needs attention',
  chatSessionId: 'waiting',
  orchestrationThreadId: reference.threadId,
};
const open: HomeWorkItem = {
  ...waiting,
  id: 'open',
  title: 'The open chat',
  lifecycleLabel: 'Ready',
  chatSessionId: 'open',
  orchestrationThreadId: 'thread-open',
};
const request = {
  state: 'open',
  reference,
  requestType: 'permission',
  provider: 'claude',
  title: 'Run a shell command',
  body: 'Command: pnpm install',
  openedAt: '2026-12-09T17:59:00Z',
  answerability: { answerable: true },
  canRespond: true,
  allowedDecisions: approvalDecisions({ onceLabel: 'Allow once' }),
};
const ok = (data: unknown, extra: object = {}) =>
  new Response(JSON.stringify({ success: true, data, ...extra }), {
    headers: { 'Content-Type': 'application/json' },
  });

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

test('a chat waiting on approval is answered from the column beside the open chat', async () => {
  const fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST')
      return ok(null, { receipt: { commandId: 'receipt-a' } });
    if (String(url).endsWith('/api/attention'))
      return ok({
        items: [
          {
            kind: 'approval',
            id: 'attention-a',
            title: request.title,
            requestReference: reference,
          },
        ],
      });
    return ok(request);
  });
  vi.stubGlobal('fetch', fetch);
  const onFocusChat = vi.fn();
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <KeyboardShortcutsProvider>
        <ChatsSplit
          items={[waiting, open]}
          activeChatSessionId="open"
          openChatSessionIds={['waiting', 'open']}
          onFocusChat={onFocusChat}
          onOpenConversation={vi.fn()}
          onOpenSession={vi.fn()}
          onCloseChat={vi.fn()}
          onOpenHistory={vi.fn()}
          workFacts={
            new Map<string, WorkFacts>([['waiting', { attention: 'approval' }]])
          }
          now={NOW}
        />
      </KeyboardShortcutsProvider>
    </QueryClientProvider>,
  );

  const column = within(screen.getByRole('complementary', { name: 'Chats' }));
  // The row is folded to one line; Review unfolds its decision.
  fireEvent.click(await column.findByRole('button', { name: /Review/ }));
  const allow = await column.findByRole('button', { name: 'Allow once' });
  await waitFor(() =>
    expect((allow as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(allow);

  // The receipt names the scoped decision that was sent.
  expect(await column.findByText(/Allowed once\./)).toBeTruthy();
  const writes = fetch.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(writes).toHaveLength(1);
  expect(JSON.parse(String(writes[0]?.[1]?.body))).toMatchObject({
    expectedRequestEventId: reference.requestEventId,
    decision: 'accept',
  });
  // Answering in the column leaves the open chat where it is.
  expect(onFocusChat).not.toHaveBeenCalled();
});
