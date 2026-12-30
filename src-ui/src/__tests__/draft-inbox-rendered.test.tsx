// @vitest-environment jsdom
/**
 * #2310 — the Draft lane through the RENDERED dock inbox, built the way
 * production builds it (ChatDock.tsx -> `useInboxWorkItems`:
 * `buildHomeWorkItems({ chats: {}, sessions, chatItems })`, where the chat
 * items come from `useOpenChatInbox`, i.e. `buildActiveChatTaskItems`).
 * Ported from the independent verifier's production-path probe; the
 * sending-device case (AC2) failed on 088a2b359 and passes since its fix.
 */
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatDockInboxPanel } from '../components/chat-dock/ChatDockInboxPanel';
import type { ChatUIState } from '../contexts/active-chats-state';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { deviceSettingsStore } from '../lib/device-settings-store';
import {
  buildActiveChatTaskItems,
  buildHomeWorkItems,
} from '../views/home/home-view-model';
import { renderWithIsolatedConnections } from './renderWithIsolatedConnections';

const THREAD = 'grok-build:1790099828990';
const NOW = Date.parse('2026-09-22T20:00:00.000Z');

// The field shape the server builder emits for a never-prompted session
// (hand-transcribed; see draft-inbox-lanes.test.ts for provenance).
const SERVER_DRAFT: OrchestrationSessionSummary = {
  provider: 'acp',
  threadId: THREAD,
  status: 'ready',
  controlMode: 'station-owned',
  answerability: { answerable: true },
  createdAt: '2026-09-22T17:58:14.194Z',
  updatedAt: '2026-09-22T17:58:15.194Z',
  isLoaded: false,
  isPersisted: true,
  eventCount: 34,
  lifecycleState: 'queued',
  pendingReview: false,
  assignedAgentSlug: agentId('grok-build'),
  projectSlug: 'example-project',
  conversationId: THREAD,
  environmentId: 'env-test',
  lastEventAt: '2026-09-22T17:58:14.534Z',
  lastEventMethod: 'policy.hooks-attached',
  hasActiveTurn: false,
  draft: true,
};

const HISTORY: OrchestrationSessionSummary = {
  ...SERVER_DRAFT,
  threadId: 'claude:1790000000000',
  conversationId: 'claude:1790000000000',
  provider: 'claude',
  assignedAgentSlug: agentId('claude-code'),
  lifecycleState: 'running',
  lastEventMethod: 'turn.completed',
  draft: false,
};

const AFTER_FIRST_TURN_DONE: OrchestrationSessionSummary = {
  ...SERVER_DRAFT,
  lifecycleState: 'running',
  status: 'running',
  lastEventMethod: 'turn.completed',
  hasActiveTurn: false,
  draft: false,
};

function panelItems(
  sessions: OrchestrationSessionSummary[],
  chats: Record<string, Partial<ChatUIState>> = {},
) {
  // Production (ChatDock.tsx -> useInboxWorkItems): buildHomeWorkItems({
  // chats: {}, sessions, chatItems }) where chatItems come from
  // useOpenChatInbox = buildActiveChatTaskItems({ chats, agents, sessions }).
  const chatItems = buildActiveChatTaskItems({
    chats: chats as Record<string, ChatUIState>,
    agents: [],
    sessions,
  });
  return buildHomeWorkItems({ chats: {}, sessions, agents: [], chatItems });
}

// #2312: Draft rows carry "Discard draft", a server mutation, so the panel
// needs the QueryClient production mounts it under.
function withQueryClient({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      {children}
    </QueryClientProvider>
  );
}

function renderInbox(items: ReturnType<typeof panelItems>) {
  return renderWithIsolatedConnections(
    <KeyboardShortcutsProvider>
      <ChatDockInboxPanel
        items={items}
        activeChatSessionId={undefined as never}
        openChatSessionIds={[]}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        onCloseChat={vi.fn()}
        now={NOW}
      />
    </KeyboardShortcutsProvider>,
    { wrapper: withQueryClient },
  );
}

function earlierSection() {
  return screen.getByRole('region', { name: /^Earlier/ });
}

describe('#2310 Drafts through the rendered dock inbox', () => {
  beforeEach(() => {
    localStorage.clear();
    deviceSettingsStore.reloadFromStorage();
  });

  it('files a never-prompted conversation under Not started and one with history under Earlier', () => {
    renderInbox(panelItems([SERVER_DRAFT, HISTORY]));
    const notStarted = screen.getByRole('region', { name: /^Not started/ });
    expect(within(notStarted).getByText('Draft')).toBeTruthy();
    expect(notStarted.textContent).toContain('grok-build');
    const earlier = earlierSection();
    // An engine-marked row names its agent in the marks' tooltip.
    const names = (region: HTMLElement, agent: string) =>
      [...region.querySelectorAll('[data-testid="identity-marks"]')].some(
        (marks) => marks.getAttribute('title')?.includes(agent),
      );
    expect(names(earlier, 'claude-code')).toBe(true);
    expect(names(notStarted, 'claude-code')).toBe(false);
    expect(screen.queryByRole('region', { name: 'Drafts' })).toBeNull();
  });

  it('takes the conversation out of Not started after its first turn', () => {
    const view = renderInbox(panelItems([SERVER_DRAFT, HISTORY]));
    expect(screen.getByText('Draft')).toBeTruthy();
    view.rerender(
      <ChatDockInboxPanel
        items={panelItems([AFTER_FIRST_TURN_DONE, HISTORY])}
        activeChatSessionId={null}
        openChatSessionIds={[]}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        onCloseChat={vi.fn()}
        now={NOW}
      />,
    );
    expect(
      screen.queryByText('Draft', { selector: '.inbox-row__word' }),
    ).toBeNull();
    expect(screen.queryByRole('region', { name: /^Not started/ })).toBeNull();
    expect(earlierSection().textContent).toContain('grok-build');
  });

  it('AC2 sending device: first turn completed locally, sessions cache NOT refetched, row is not a Draft', () => {
    // Chat store after the first prompt's turn completed on this device.
    // orchestrationSessionStarted/currentSessionId are what session.started
    // (eventHandlers.ts) / conversation reopen set BEFORE the first send, which
    // makes useActiveChatSessionMessaging skip invalidate(['orchestration-sessions']).
    renderInbox(
      panelItems([SERVER_DRAFT, HISTORY], {
        [THREAD]: {
          agentSlug: 'grok-build',
          status: 'idle',
          orchestrationStatus: 'running',
          orchestrationSessionStarted: true,
          currentSessionId: THREAD,
          conversationId: THREAD,
          createdAt: Date.parse('2026-09-22T17:58:14.000Z'),
          messages: [
            { role: 'user', content: 'first prompt', timestamp: NOW - 60_000 },
            { role: 'assistant', content: 'answer', timestamp: NOW - 30_000 },
          ],
        } as Partial<ChatUIState>,
      }),
    );
    expect(
      screen.queryByText('Draft', { selector: '.inbox-row__word' }),
    ).toBeNull();
    expect(screen.queryByRole('region', { name: /^Not started/ })).toBeNull();
    expect(
      screen.getByRole('region', { name: /^Just finished/ }).textContent,
    ).toContain('grok-build');
  });
});
