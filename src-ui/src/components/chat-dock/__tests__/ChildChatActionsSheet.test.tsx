/** @vitest-environment jsdom */

/**
 * A delegate's Details from the phone's chat actions: Work is fed the
 * delegate's own transcript (not an empty list), Setup names the delegate's
 * own engine and model, and Usage reads the delegate's own conversation.
 */

import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import {
  _setApiBase,
  setClientCredentialResolver,
} from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { NavigationProvider } from '../../../contexts/NavigationContext';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import type { ChatMessage } from '../../../types';

const scope = vi.hoisted(() => ({
  apiBase: 'http://station.test',
  authorityKey: 'host',
  isCurrent: () => true,
}));
const seen = vi.hoisted(() => ({
  work: undefined as { sessionId: string; messages: ChatMessage[] } | undefined,
  transcriptFor: undefined as string | undefined,
  chatDetails: true,
  status: 'ready' as string,
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () =>
    new Set(seen.chatDetails ? ['chat-workspace'] : []),
}));

vi.mock('../../../contexts/ApiBaseContext', async (load) => ({
  ...(await load<typeof import('../../../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('@kontourai/station-sdk', async (load) => ({
  ...(await load<typeof import('@kontourai/station-sdk')>()),
  useOrchestrationSessionsQuery: () => ({
    isSuccess: true,
    isFetching: false,
    data: [
      {
        threadId: 'delegate-thread',
        conversationId: 'delegate-conversation',
        provider: 'codex',
        status: seen.status,
        appliedModel: 'gpt-5-codex',
        createdAt: '2026-12-20T12:00:00Z',
        updatedAt: '2026-12-20T12:05:00Z',
      },
    ],
  }),
}));
let n = 0;
const ev = (e: Record<string, unknown>) =>
  ({
    eventId: `e${n++}`,
    provider: 'codex',
    threadId: 'delegate-thread',
    createdAt: '2026-12-20T12:00:00Z',
    ...e,
  }) as unknown as CanonicalRuntimeEvent;
vi.mock('../../../hooks/orchestration/useSessionTranscriptEvents', () => ({
  useSessionTranscriptEvents: (
    _apiBase: string,
    session: { threadId: string },
  ) => {
    seen.transcriptFor = session.threadId;
    return {
      events: [
        ev({ method: 'turn.started', turnId: 't1', prompt: 'audit the docs' }),
        ev({ method: 'content.text-delta', itemId: 'i1', delta: 'Audited.' }),
        ev({
          method: 'turn.completed',
          turnId: 't1',
          finishReason: 'stop',
          outputText: 'Audited.',
        }),
      ],
      settled: true,
    };
  },
}));
vi.mock('../ChatDetailsWork', () => ({
  ChatDetailsWork: (props: { sessionId: string; messages: ChatMessage[] }) => {
    seen.work = props;
    return <div data-testid="work" />;
  },
}));

// Exercise the real Usage section and SDK. Only the delegate's stats endpoint
// supplies this reading, so the parent or an unbound chat cannot pass.
const statsPath = '/agents/codex/conversations/delegate-conversation/stats';
const treePath =
  '/api/orchestration/conversations/delegate-conversation/usage-tree';

function serveDelegateUsage() {
  const reads = new Set<string>();
  _setApiBase(scope.apiBase);
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport: async (input) => {
      const path = new URL(String(input)).pathname;
      reads.add(path);
      if (path === statsPath)
        return Response.json({
          success: true,
          data: {
            modelId: 'gpt-5-codex',
            turns: 1,
            toolCalls: 0,
            inputTokens: 37,
            contextWindowPercentage: 37,
          },
        });
      // A Station without a usage tree can still report this chat's stats.
      if (path === treePath) return new Response(null, { status: 404 });
      throw new Error(`Unexpected delegate read: ${path}`);
    },
  }));
  return reads;
}

const { ChildChatActionsSheet } = await import('../ChildChatActionsSheet');

afterEach(() => {
  cleanup();
  seen.work = undefined;
  deviceSettingsStore.reset('chatDetailsCollapsed');
  setClientCredentialResolver(undefined);
  _setApiBase('');
  seen.transcriptFor = undefined;
  seen.chatDetails = true;
  seen.status = 'ready';
});

async function openDelegateDetails() {
  const reads = serveDelegateUsage();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NavigationProvider>
        <ChildChatActionsSheet
          entry={{
            title: 'Docs audit',
            threadId: 'delegate-thread',
            connection: { apiBase: scope.apiBase, requestScope: scope },
          }}
          trigger={null}
          onInbox={vi.fn()}
          onClose={vi.fn()}
        />
      </NavigationProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Details' }));
  // The sheet's chunk lands behind a pending "Details" surface; read the
  // dialog once its content has mounted.
  await screen.findByTestId('work');
  return { details: screen.getByRole('dialog', { name: 'Details' }), reads };
}

/** Details opens short: unfold a section as a person does. */
async function unfold(details: HTMLElement, section: 'Setup' | 'Usage') {
  const toggle = within(details).getByRole('button', { name: section });
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
  await within(details).findByRole('button', { name: section, expanded: true });
}

test.each([true, false])(
  'with Chat workspace %s, Details reads the delegate’s own transcript and usage',
  async (chatDetails) => {
    seen.chatDetails = chatDetails;
    const { details, reads } = await openDelegateDetails();
    await unfold(details, 'Usage');
    expect(seen.transcriptFor).toBe('delegate-thread');
    expect(seen.work?.sessionId).toBe('delegate-thread');
    expect(seen.work?.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(seen.work?.messages.at(-1)?.content).toContain('Audited.');
    const usage = within(details).getByRole('region', { name: 'Usage' });
    expect(await within(usage).findByText('37% full')).toBeTruthy();
    await waitFor(() => expect(reads).toEqual(new Set([statsPath, treePath])));
  },
);

test('with Chat workspace on, Setup names the delegate’s own engine and model', async () => {
  const { details } = await openDelegateDetails();
  // A delegate's Details has no top block: its first line names it and its
  // model before any section is opened.
  expect(within(details).getByText('Docs audit · gpt-5-codex')).toBeTruthy();
  await unfold(details, 'Setup');
  const setup = within(details).getByRole('region', { name: 'Setup' });
  expect(setup.textContent).toContain('gpt-5-codex');
  expect(setup.textContent).toContain('Codex');
});

test('with Chat workspace off, the sheet keeps the classic shape: no redesigned Setup', async () => {
  seen.chatDetails = false;
  const { details } = await openDelegateDetails();
  expect(details.textContent).not.toContain('Agent and model');
  expect(details.textContent).not.toContain('gpt-5-codex');
});

// A delegate read over its parent has no message box and no running line, so
// its Details says its state, in the Agents pane's words, beside the time of
// its last activity (coordinator, 2026-12-28). An ordinary chat says no state
// word (SessionContextCard.dock.test.tsx, "Details' first line").
test.each([
  ['running', 'Working'],
  ['error', 'Failed'],
  ['ready', 'Run finished'],
] as const)(
  'a %s delegate’s Details says “%s” beside its last activity',
  async (status, word) => {
    seen.status = status;
    const { details } = await openDelegateDetails();
    const summary = details.querySelector('.session-context-card__summary');
    expect(
      summary?.querySelector('.session-context-card__status')?.textContent,
    ).toBe(word);
    expect(summary?.querySelector('time')?.getAttribute('datetime')).toBe(
      '2026-12-20T12:05:00Z',
    );
  },
);
