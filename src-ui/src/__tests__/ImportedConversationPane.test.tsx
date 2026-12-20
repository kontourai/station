/** @vitest-environment jsdom */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import ImportedConversationPane from '../components/chat-dock/ImportedConversationPane';
import { SessionReaderBindingProvider } from '../components/conversation/SessionReaderBinding';
import type { ChatStationBindingV1 } from '../connections/station-connection';
import { AuthorityHarness } from '../contexts/__tests__/paneRelationsHarness';
import {
  handOffAttachedContinuation,
  takeAttachedContinuationHandoff,
} from '../lib/attached-continuation-handoff';

const query = vi.hoisted(() => vi.fn());
const receiptQuery = vi.hoisted(() => vi.fn().mockReturnValue({ data: [] }));
const sendMessage = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const updateChat = vi.hoisted(() => vi.fn());
type HostTab = {
  conversationId: string;
  agentSlug: string;
  stationBinding?: ChatStationBindingV1;
};
const hostTabs = vi.hoisted(() => vi.fn<() => Record<string, HostTab>>());
vi.mock('../hooks/useActiveChatSessionMessaging', () => ({
  useSendMessage: () => sendMessage,
}));
vi.mock('../contexts/ActiveChatsContext', () => ({
  useActiveChatActions: () => ({ updateChat }),
}));
vi.mock('../contexts/active-chats-store', () => ({
  activeChatsStore: {
    getSnapshot: () => ({
      remote: {
        conversationId: 'conversation-1',
        agentSlug: 'remote-agent',
        stationBinding: {
          version: 1,
          environmentId: 'station-a',
          stationName: 'Receiver',
          affinity: {
            kind: 'device',
            connectionId: 'receiver',
            principalNamespace: 'operator',
          },
        },
      },
      formerHost: {
        conversationId: 'conversation-1',
        agentSlug: 'previous-agent',
        stationBinding: {
          version: 1,
          environmentId: 'station-b',
          stationName: 'Previous host',
          affinity: { kind: 'host' },
        },
      },
      ...hostTabs(),
    }),
  },
}));
vi.mock('@kontourai/station-sdk', () => ({
  useOrchestrationSessionQuery: query,
  useOrchestrationCommandReceiptsQuery: receiptQuery,
}));
vi.mock('../components/session-detail/SessionDetail', () => ({
  SessionDetail: ({
    onAdopted,
    getSelectionIntent,
    evidenceReveal,
  }: {
    onAdopted: (
      child: { threadId: string },
      intent: number,
      message: string,
    ) => void;
    getSelectionIntent: () => number;
    evidenceReveal?: { threadId: string; token: number };
  }) => (
    <div>
      <p>Original conversation</p>
      {evidenceReveal && (
        <output aria-label="Evidence activation">
          {evidenceReveal.threadId}:{evidenceReveal.token}
        </output>
      )}
      <button
        type="button"
        onClick={() =>
          onAdopted(
            { threadId: 'continued' },
            getSelectionIntent(),
            'My exact message',
          )
        }
      >
        Confirm continuation
      </button>
    </div>
  ),
}));
function setup(
  onContinueInDock = vi.fn().mockResolvedValue(true),
  refetchContinued: () => Promise<unknown> = vi.fn(),
) {
  sendMessage.mockClear();
  updateChat.mockClear();
  hostTabs.mockReset().mockReturnValue({
    tab: { conversationId: 'conversation-1', agentSlug: 'claude' },
  });
  query.mockImplementation((id: string) => ({
    ...(id === 'continued' ? { refetch: refetchContinued } : {}),
    data:
      id === 'source'
        ? { session: { threadId: 'source', controlMode: 'read-only-attached' } }
        : id === 'continued'
          ? {
              session: {
                threadId: 'continued',
                conversationId: 'conversation-1',
                controlMode: 'station-owned',
              },
            }
          : undefined,
    ...(id === 'continued' ? {} : { refetch: vi.fn() }),
  }));
  const onContinuationReady = vi.fn();
  const view = render(
    <AuthorityHarness initial={{ station: 'station-a' }}>
      <ImportedConversationPane
        threadId="source"
        apiBase=""
        onContinueInDock={onContinueInDock}
        onContinuationReady={onContinuationReady}
      />
    </AuthorityHarness>,
  );
  return { ...view, onContinueInDock, onContinuationReady };
}
describe('imported conversation in the dock', () => {
  test('a peer task keeps its reader without a second provider line on phones', () => {
    query.mockReturnValue({
      data: {
        session: {
          threadId: 'remote',
          delegation: { environmentKind: 'peer' },
        },
      },
    });
    render(
      <AuthorityHarness initial={{ station: 'station-a' }}>
        <ImportedConversationPane
          apiBase=""
          threadId="remote"
          originLabel="Started in Station"
          showOrigin
          onContinueInDock={vi.fn()}
          onContinuationReady={vi.fn()}
        />
      </AuthorityHarness>,
    );
    expect(screen.getByText('Original conversation')).toBeTruthy();
    expect(screen.queryByText('Started in Station')).toBeNull();
  });
  test('closing the pane drops a hand-off it never took (#3552)', () => {
    handOffAttachedContinuation({ threadId: 'source', draft: 'stale' });
    const view = setup();
    view.unmount();
    expect(takeAttachedContinuationHandoff('source')).toBeNull();
  });
  test('closing the pane leaves another conversation’s hand-off alone', () => {
    handOffAttachedContinuation({ threadId: 'other', draft: 'keep' });
    const view = setup();
    view.unmount();
    expect(takeAttachedContinuationHandoff('other')).toBe('keep');
  });
  test('renders inline without opening a dialog or continuing automatically', () => {
    const { onContinueInDock } = setup();
    expect(screen.getByRole('region', { name: 'Conversation' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Original conversation')).toBeTruthy();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(onContinueInDock).not.toHaveBeenCalled();
  });
  test.each([
    ['a CLI-reported start', 'startSession', true],
    ['a later CLI-reported send', 'sendTurn', false],
  ])(
    'only identifies %s when it started the conversation',
    (_label, commandType, expected) => {
      query.mockReturnValue({
        data: {
          session: {
            threadId: 'delegated-session',
            controlMode: 'station-owned',
            inputOrigin: { kind: 'delegation', taskId: 'delegated-session' },
          },
        },
      });
      receiptQuery.mockImplementation(
        (threadId: string, options: { enabled: boolean }) => ({
          data:
            threadId === 'delegated-session' && options.enabled
              ? [
                  {
                    threadId,
                    commandType,
                    status: 'accepted',
                    clientOrigin: {
                      actor: { kind: 'operator' },
                      reported: { version: 1, surface: 'cli', build: null },
                    },
                  },
                ]
              : [],
        }),
      );
      try {
        render(
          <AuthorityHarness initial={{ station: 'station-a' }}>
            <ImportedConversationPane
              apiBase="http://example.test"
              threadId="delegated-session"
              onContinueInDock={vi.fn()}
              onContinuationReady={vi.fn()}
            />
          </AuthorityHarness>,
        );
        expect(Boolean(screen.queryByText('Started from CLI (reported)'))).toBe(
          expected,
        );
        expect(screen.getByText('Original conversation')).toBeTruthy();
      } finally {
        receiptQuery.mockReturnValue({ data: [] });
      }
    },
  );
  test('writes and sends the continuation draft only on the current host when conversation IDs collide', async () => {
    const view = setup();
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm continuation' }),
    );
    await waitFor(() =>
      expect(view.onContinueInDock).toHaveBeenCalledWith(
        'conversation-1',
        expect.any(Function),
      ),
    );
    expect(updateChat).toHaveBeenCalledExactlyOnceWith('tab', {
      input: 'My exact message',
    });
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
      'tab',
      'claude',
      'conversation-1',
      'My exact message',
    );
    const isCurrent = view.onContinueInDock.mock.calls[0][1];
    expect(isCurrent()).toBe(true);
    view.unmount();
    expect(isCurrent()).toBe(false);
  });
  test('a missing host tab keeps the draft for retry on the explicitly bound host', async () => {
    const view = setup();
    hostTabs.mockReturnValue({});
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm continuation' }),
    );
    const retry = await screen.findByRole('button', { name: 'Retry opening' });
    expect(screen.getByText('Original conversation')).toBeTruthy();
    expect(view.onContinuationReady).not.toHaveBeenCalled();
    expect(updateChat).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    hostTabs.mockReturnValue({
      bound: {
        conversationId: 'conversation-1',
        agentSlug: 'claude',
        stationBinding: {
          version: 1,
          environmentId: 'station-a',
          stationName: 'Current host',
          affinity: { kind: 'host' },
        },
      },
    });
    fireEvent.click(retry);
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
        'bound',
        'claude',
        'conversation-1',
        'My exact message',
      ),
    );
    expect(updateChat).toHaveBeenCalledExactlyOnceWith('bound', {
      input: 'My exact message',
    });
    expect(view.onContinueInDock).toHaveBeenCalledTimes(2);
    expect(view.onContinuationReady).toHaveBeenCalledOnce();
  });
  test('failed opening retains the original and retries opening, not adoption', async () => {
    const onContinue = vi.fn().mockResolvedValue(false);
    setup(onContinue);
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm continuation' }),
    );
    const retry = await screen.findByRole('button', { name: 'Retry opening' });
    expect(screen.getByText('Original conversation')).toBeTruthy();
    expect(sendMessage).not.toHaveBeenCalled();
    onContinue.mockResolvedValue(true);
    fireEvent.click(retry);
    await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  });
  // #3429: a continuation Station created without an Agent (its engine had
  // none here) can never open as a chat tab. The pane says so, from a fresh
  // read of the continuation, instead of offering a retry that cannot work.
  test('a continuation with no Agent explains why it cannot open, without a retry', async () => {
    const onContinue = vi.fn().mockResolvedValue(false);
    const refetch = vi.fn().mockResolvedValue({
      data: {
        session: {
          threadId: 'continued',
          conversationId: 'conversation-1',
          controlMode: 'station-owned',
          provider: 'claude',
        },
      },
    });
    setup(onContinue, refetch);
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm continuation' }),
    );
    expect(
      await screen.findByText("This continuation can't open as a chat"),
    ).toBeTruthy();
    expect(
      screen.getByText(/Station has no Claude Code agent/).textContent,
    ).toContain('Set up Claude Code in New Chat');
    expect(screen.queryByText('Could not open the continuation')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry opening' })).toBeNull();
    expect(screen.getByText('Original conversation')).toBeTruthy();
    expect(refetch).toHaveBeenCalledOnce();
    expect(sendMessage).not.toHaveBeenCalled();
  });
  test('a continuation that has an Agent but failed to open keeps the retry', async () => {
    const onContinue = vi.fn().mockResolvedValue(false);
    const refetch = vi.fn().mockResolvedValue({
      data: {
        session: {
          threadId: 'continued',
          conversationId: 'conversation-1',
          controlMode: 'station-owned',
          provider: 'claude',
          assignedAgentSlug: 'claude',
        },
      },
    });
    setup(onContinue, refetch);
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm continuation' }),
    );
    expect(
      await screen.findByRole('button', { name: 'Retry opening' }),
    ).toBeTruthy();
    expect(
      screen.queryByText("This continuation can't open as a chat"),
    ).toBeNull();
  });
  test('uses the dock-sized box, not a fixed viewport overlay', async () => {
    setup();
    const markup = screen.getByRole('region', {
      name: 'Conversation',
    }).outerHTML;
    const css = resolveCssImports(
      resolve(
        import.meta.dirname,
        '../components/chat-dock/ImportedConversationPane.css',
      ),
    );
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1200, height: 800 },
      });
      await page.setContent(
        `<style>${css}</style><main style="display:flex;width:600px;height:400px;margin:60px">${markup}</main>`,
      );
      const box = await page
        .getByRole('region', { name: 'Conversation' })
        .boundingBox();
      const host = await page.locator('main').boundingBox();
      expect(box).toEqual(host);
    } finally {
      await browser.close();
    }
  });
});

test('a failed refresh preserves history and explains that updates are unavailable', () => {
  const view = setup();
  query.mockImplementation((id: string) => ({
    data:
      id === 'source'
        ? { session: { threadId: 'source', controlMode: 'read-only-attached' } }
        : undefined,
    isError: id === 'source',
    refetch: vi.fn(),
  }));
  view.rerender(
    <AuthorityHarness initial={{ station: 'station-a' }}>
      <ImportedConversationPane
        threadId="source"
        apiBase=""
        onContinueInDock={view.onContinueInDock}
        onContinuationReady={view.onContinuationReady}
      />
    </AuthorityHarness>,
  );
  expect(screen.getByRole('alert').textContent).toContain(
    'Could not refresh this conversation',
  );
  expect(screen.getByText('Original conversation')).toBeTruthy();
  expect(screen.queryByText("Couldn't load this conversation")).toBeNull();
});

test('the imported reader forwards the consumed evidence intent for the matching Session', () => {
  query.mockImplementation(() => ({
    data: { session: { threadId: 'source', controlMode: 'station-owned' } },
    isError: false,
  }));
  const renderReader = (token: number) => (
    <SessionReaderBindingProvider
      binding={{
        apiBase: 'http://station.test',
        sessionId: 'source',
        focus: 'evidence',
        intentToken: token,
      }}
    >
      <AuthorityHarness initial={{ station: 'station-a' }}>
        <ImportedConversationPane
          threadId="source"
          apiBase="http://station.test"
          onContinueInDock={async () => true}
          onContinuationReady={vi.fn()}
        />
      </AuthorityHarness>
    </SessionReaderBindingProvider>
  );
  const view = render(renderReader(12));
  expect(
    screen.getByRole('status', { name: 'Evidence activation' }).textContent,
  ).toBe('source:12');
  view.rerender(renderReader(13));
  expect(
    screen.getByRole('status', { name: 'Evidence activation' }).textContent,
  ).toBe('source:13');
});
