// @vitest-environment jsdom
/**
 * #2312 — discarding a Draft, and folding day-old Drafts, through the two
 * rendered inbox hosts: the desktop dock panel and the mobile switcher sheet.
 * Rows are built the way ChatDock.tsx builds them (see
 * draft-inbox-rendered.test.tsx), and the discard is observed at the SDK
 * command it dispatches — the server delete — not at local state.
 */
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { createRef, type ReactNode } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadMenus } from '../components/menu-loader';
import { renderChatList as render } from './helpers/chat-list-providers';

const dispatch = vi.hoisted(() => vi.fn());
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'draft-discard-test',
    isCurrent: () => true,
  }),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  dispatchOrchestrationCommandWithReceipt: dispatch,
}));

import { ChatDockInboxPanel } from '../components/chat-dock/ChatDockInboxPanel';
import { MobileInboxPanel } from '../components/chat-dock/MobileInboxPanel';
import { DISCARD_DRAFT_FAILED } from '../components/drafts/DiscardDraftButton';
import type { ChatUIState } from '../contexts/active-chats-state';
import { activeChatsStore } from '../contexts/active-chats-store';
import { deviceSettingsStore } from '../lib/device-settings-store';
import {
  buildActiveChatTaskItems,
  buildHomeWorkItems,
} from '../views/home/home-view-model';
import { chooseOverflow } from './helpers/overflow-menu';

const NOW = Date.parse('2026-09-23T20:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const iso = (ageMs: number) => new Date(NOW - ageMs).toISOString();

function draft(
  threadId: string,
  ageMs: number,
  slug: string,
): OrchestrationSessionSummary {
  return {
    provider: 'acp',
    threadId,
    status: 'ready',
    controlMode: 'station-owned',
    answerability: { answerable: true },
    createdAt: iso(ageMs),
    updatedAt: iso(ageMs),
    isLoaded: false,
    isPersisted: true,
    eventCount: 34,
    lifecycleState: 'queued',
    pendingReview: false,
    assignedAgentSlug: agentId(slug),
    projectSlug: 'example-project',
    conversationId: threadId,
    lastEventAt: iso(ageMs),
    lastEventMethod: 'policy.hooks-attached',
    hasActiveTurn: false,
    draft: true,
    displayTitle: `Draft ${threadId}`,
  };
}

// No open chat: the orchestration-only shape the issue says had no way out.
const FRESH = draft('grok-build:fresh', 23 * HOUR, 'fresh-agent');
const STALE = draft('grok-build:stale', 25 * HOUR, 'stale-agent');
const WORKED: OrchestrationSessionSummary = {
  ...draft('claude:worked', HOUR, 'worked-agent'),
  provider: 'claude',
  lifecycleState: 'running',
  lastEventMethod: 'turn.completed',
  draft: false,
};

function items(
  sessions: OrchestrationSessionSummary[],
  chats: Record<string, Partial<ChatUIState>> = {},
) {
  const chatItems = buildActiveChatTaskItems({
    chats: chats as Record<string, ChatUIState>,
    agents: [],
    sessions,
  });
  return buildHomeWorkItems({ chats: {}, sessions, agents: [], chatItems });
}

function titleOf(rows: ReturnType<typeof items>, threadId: string): string {
  const row = rows.find((item) => item.orchestrationThreadId === threadId);
  if (!row) throw new Error(`no row for ${threadId}`);
  return row.title;
}

let queryClient: QueryClient;
function withQueryClient({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

function renderPanel(
  rows: ReturnType<typeof items>,
  openChatSessionIds: string[] = [],
) {
  const onCloseChat = vi.fn();
  render(
    <ChatDockInboxPanel
      items={rows}
      activeChatSessionId={undefined as never}
      openChatSessionIds={openChatSessionIds}
      onFocusChat={vi.fn()}
      onOpenConversation={vi.fn()}
      onOpenSession={vi.fn()}
      onCloseChat={onCloseChat}
      now={NOW}
    />,
    { wrapper: withQueryClient },
  );
  return { onCloseChat };
}

function accepted(threadId: string) {
  return {
    receipt: {
      commandId: 'discard-1',
      threadId,
      commandType: 'discardDraft',
      status: 'accepted',
      createdAt: new Date(NOW).toISOString(),
    },
    result: null,
  };
}

async function discardAfterUndoWindow(
  button: HTMLElement,
  during?: () => void,
) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.click(button);
  await act(async () => {});
  during?.();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(8000);
  });
  vi.useRealTimers();
}

describe('#2312 discarding Drafts from the inbox', () => {
  beforeAll(async () => {
    await loadMenus();
  });

  beforeEach(() => {
    localStorage.clear();
    deviceSettingsStore.reloadFromStorage();
    dispatch.mockReset();
    queryClient = new QueryClient();
  });

  it('right-click uses the same discard and Undo window as the row button', async () => {
    const rows = items([FRESH]);
    renderPanel(rows);
    const title = titleOf(rows, FRESH.threadId);
    const button = screen.getByRole('button', {
      name: `Discard draft ${title}`,
    });
    fireEvent.contextMenu(button);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Discard draft' }));
      await act(async () => {});
      expect(
        screen.getByRole('button', { name: `Undo discard of ${title}` }),
      ).toBe(button);
      fireEvent.contextMenu(button);
      fireEvent.click(
        screen.getByRole('menuitem', { name: 'Undo draft discard' }),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8000);
      });
      expect(dispatch).not.toHaveBeenCalled();
      expect(
        screen.getByRole('button', { name: `Discard draft ${title}` }),
      ).toBe(button);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retains Search focus after a delayed discard while still closing its open tab', async () => {
    dispatch.mockResolvedValue(accepted(FRESH.threadId));
    const rows = items([FRESH, WORKED], {
      [FRESH.threadId]: {
        agentSlug: 'fresh-agent',
        status: 'idle',
        orchestrationSessionStarted: true,
        currentSessionId: FRESH.threadId,
        conversationId: FRESH.threadId,
        createdAt: NOW - 23 * HOUR,
        messages: [],
      },
    });
    const { onCloseChat } = renderPanel(rows, [FRESH.threadId]);
    const search = screen.getByRole('searchbox', { name: 'Search chats' });
    const discard = screen.getByRole('button', {
      name: `Discard draft ${titleOf(rows, FRESH.threadId)}`,
    });
    discard.focus();
    await discardAfterUndoWindow(discard, () => search.focus());
    await waitFor(() =>
      expect(onCloseChat).toHaveBeenCalledWith(FRESH.threadId),
    );
    expect(document.activeElement).toBe(search);
  });

  it('an orchestration-only Draft is discarded by the server command, and the session list is re-read', async () => {
    dispatch.mockResolvedValue(accepted(FRESH.threadId));
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const rows = items([FRESH, WORKED]);
    const { onCloseChat } = renderPanel(rows);
    const drafts = screen.getByRole('region', { name: /^Not started/ });
    const discard = within(drafts).getByRole('button', {
      name: `Discard draft ${titleOf(rows, FRESH.threadId)}`,
    });
    discard.focus();
    await discardAfterUndoWindow(discard);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: /^Draft claude:worked[, ]/ }),
    );

    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: ['orchestration-sessions'],
      }),
    );
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toEqual({
      type: 'discardDraft',
      threadId: FRESH.threadId,
    });
    // No tab was open, so there was none to close.
    expect(onCloseChat).not.toHaveBeenCalled();
  });

  it('a row that is not a Draft offers no discard', () => {
    const rows = items([FRESH, WORKED]);
    renderPanel(rows);
    expect(
      screen.queryByRole('button', {
        name: `Discard draft ${titleOf(rows, WORKED.threadId)}`,
      }),
    ).toBeNull();
    expect(
      screen.getAllByRole('button', { name: /^Discard draft / }),
    ).toHaveLength(1);
  });

  it('a Draft open in a tab is discarded on the server, then its tab closes', async () => {
    dispatch.mockResolvedValue(accepted(FRESH.threadId));
    const rows = items([FRESH], {
      [FRESH.threadId]: {
        agentSlug: 'fresh-agent',
        status: 'idle',
        orchestrationSessionStarted: true,
        currentSessionId: FRESH.threadId,
        conversationId: FRESH.threadId,
        createdAt: NOW - 23 * HOUR,
        messages: [],
      } as Partial<ChatUIState>,
    });
    const row = rows.find((item) => item.chatSessionId === FRESH.threadId);
    // Fixture guard: the merged row is the open chat AND the server Draft.
    expect(row?.lifecycleLabel).toBe('Draft');
    expect(row?.orchestrationThreadId).toBe(FRESH.threadId);
    const { onCloseChat } = renderPanel(rows, [FRESH.threadId]);

    await discardAfterUndoWindow(
      screen.getByRole('button', { name: `Discard draft ${row?.title}` }),
    );

    await waitFor(() =>
      expect(onCloseChat).toHaveBeenCalledWith(FRESH.threadId),
    );
    expect(dispatch.mock.calls[0]?.[0]).toEqual({
      type: 'discardDraft',
      threadId: FRESH.threadId,
    });
  });

  // Verifier L6: the server deletes the whole conversation, so every local
  // chat bound to it closes — not just the first one found.
  it('closes every local chat bound to the discarded conversation', async () => {
    dispatch.mockResolvedValue(accepted(FRESH.threadId));
    activeChatsStore.initChat('tab-by-conversation');
    activeChatsStore.updateChat('tab-by-conversation', {
      conversationId: FRESH.threadId,
    });
    activeChatsStore.initChat('tab-by-session');
    activeChatsStore.updateChat('tab-by-session', {
      currentSessionId: FRESH.threadId,
    });
    activeChatsStore.initChat('unrelated-tab');
    const rows = items([FRESH]);
    renderPanel(rows);

    await discardAfterUndoWindow(
      screen.getByRole('button', {
        name: `Discard draft ${titleOf(rows, FRESH.threadId)}`,
      }),
    );

    await waitFor(() =>
      expect(
        activeChatsStore.getChatKeyForExecutionSession(FRESH.threadId),
      ).toBeUndefined(),
    );
    expect(
      activeChatsStore.getChatKeyForExecutionSession('unrelated-tab'),
    ).toBe('unrelated-tab');
    activeChatsStore.removeChat('unrelated-tab');
  });

  it('a refused discard says so, keeps the tab, and still re-reads the list', async () => {
    dispatch.mockRejectedValue(new Error('Only a Draft can be discarded'));
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const rows = items([FRESH]);
    const { onCloseChat } = renderPanel(rows, [FRESH.threadId]);

    await discardAfterUndoWindow(
      screen.getByRole('button', {
        name: `Discard draft ${titleOf(rows, FRESH.threadId)}`,
      }),
    );

    expect((await screen.findByRole('alert')).textContent).toBe(
      DISCARD_DRAFT_FAILED,
    );
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['orchestration-sessions'],
    });
    expect(onCloseChat).not.toHaveBeenCalled();
  });

  it("a busy refusal shows the server's retryable wording, not the generic failure", async () => {
    const BUSY =
      'This draft is starting on another device or tab, so it was not discarded. Try again in a moment.';
    dispatch.mockRejectedValue(
      Object.assign(new Error(BUSY), { code: 'draft_busy' }),
    );
    const rows = items([FRESH]);
    renderPanel(rows);

    await discardAfterUndoWindow(
      screen.getByRole('button', {
        name: `Discard draft ${titleOf(rows, FRESH.threadId)}`,
      }),
    );

    expect((await screen.findByRole('alert')).textContent).toBe(BUSY);
  });

  it('keeps older drafts directly available under Not started and discardable', () => {
    const rows = items([FRESH, STALE]);
    renderPanel(rows);
    const open = screen.getByRole('region', { name: /^Not started/ });
    expect(within(open).getByText(titleOf(rows, FRESH.threadId))).toBeTruthy();
    const staleTitle = titleOf(rows, STALE.threadId);
    expect(within(open).getByText(staleTitle)).toBeTruthy();
    expect(
      within(open).getByRole('button', { name: `Discard draft ${staleTitle}` }),
    ).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Drafts' })).toBeNull();
  });

  it('engine housekeeping does not erase an unsent session’s Draft status', () => {
    const restarted = {
      ...draft('grok-build:restarted', 30 * HOUR, 'restarted-agent'),
      updatedAt: iso(HOUR),
      lastEventAt: iso(HOUR),
    };
    const rows = items([restarted]);
    renderPanel(rows);
    const open = screen.getByRole('region', { name: /^Not started/ });
    expect(
      within(open).getByText(titleOf(rows, restarted.threadId)),
    ).toBeTruthy();
    expect(
      within(open).getByText('Draft', { selector: '.inbox-row__word' }),
    ).toBeTruthy();
    expect(
      within(open).getByRole('button', {
        name: `Discard draft ${titleOf(rows, restarted.threadId)}`,
      }),
    ).toBeTruthy();
  });

  it('moves phone Details focus on discard and preserves newer focus after a late reply', async () => {
    dispatch.mockResolvedValue(accepted(STALE.threadId));
    const rows = items([FRESH, STALE]);
    render(
      <MobileInboxPanel
        open
        tasks={rows}
        activeChatSessionId={null}
        triggerRef={createRef<HTMLButtonElement>()}
        onClose={vi.fn()}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        now={NOW}
      />,
      { wrapper: withQueryClient },
    );
    const staleTitle = titleOf(rows, STALE.threadId);
    expect(screen.getByText(staleTitle)).toBeTruthy();
    const details = screen
      .getByText(staleTitle, { exact: true })
      .closest('button')!;
    details.focus();
    fireEvent.contextMenu(details);
    chooseOverflow('More for selected conversations', 'Details');
    const sheet = await screen.findByRole('dialog', {
      name: `Details for ${staleTitle}`,
    });
    const discard = within(sheet).getByRole('button', {
      name: `Discard draft ${staleTitle}`,
    });
    discard.focus();
    await discardAfterUndoWindow(discard);
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: `Details for ${staleTitle}` }),
      ).toBeNull(),
    );
    expect(document.activeElement).toBe(
      screen.getByText(titleOf(rows, FRESH.threadId)).closest('button'),
    );

    await waitFor(() =>
      expect(dispatch.mock.calls[0]?.[0]).toEqual({
        type: 'discardDraft',
        threadId: STALE.threadId,
      }),
    );

    const freshTitle = titleOf(rows, FRESH.threadId);
    let accept!: (result: ReturnType<typeof accepted>) => void;
    const response = new Promise<ReturnType<typeof accepted>>((resolve) => {
      accept = resolve;
    });
    dispatch.mockImplementationOnce(() => response);
    const freshDetails = screen
      .getByText(freshTitle, { exact: true })
      .closest('button')!;
    freshDetails.focus();
    fireEvent.contextMenu(freshDetails);
    chooseOverflow('More for selected conversations', 'Details');
    const freshSheet = await screen.findByRole('dialog', {
      name: `Details for ${freshTitle}`,
    });
    const freshDiscard = within(freshSheet).getByRole('button', {
      name: `Discard draft ${freshTitle}`,
    });
    freshDiscard.focus();
    await discardAfterUndoWindow(freshDiscard);
    expect(dispatch.mock.calls[1]?.[0]).toEqual({
      type: 'discardDraft',
      threadId: FRESH.threadId,
    });
    fireEvent.click(
      within(freshSheet).getByRole('button', { name: 'Close details' }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: `Details for ${freshTitle}` }),
      ).toBeNull(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
    const search = screen.getByRole('searchbox', {
      name: 'Search chats and tasks',
    });
    expect(document.activeElement).toBe(search);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await act(async () => accept(accepted(FRESH.threadId)));
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['orchestration-sessions'],
    });
    expect(document.activeElement).toBe(search);
  });

  it('the mobile inbox names a completed parent with reported background work as active', () => {
    const parent: OrchestrationSessionSummary = {
      ...WORKED,
      status: 'ready',
      lifecycleState: 'completed',
      hasActiveTurn: false,
      conversationActivity: {
        conversationId: WORKED.threadId,
        // The server names the current execution; only it reads Running.
        currentThreadId: WORKED.threadId,
        asOfSequence: 8,
        runningChildWork: { count: 1, producers: ['engine-subagent'] },
      },
    };
    const rows = items([parent]);
    expect(rows[0]?.lifecycleLabel).toBe('Running');
    render(
      <MobileInboxPanel
        open
        tasks={rows}
        activeChatSessionId={null}
        triggerRef={createRef<HTMLButtonElement>()}
        onClose={vi.fn()}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        now={NOW}
      />,
      { wrapper: withQueryClient },
    );
    expect(screen.getAllByText('Working').length).toBeGreaterThan(0);
  });
});
