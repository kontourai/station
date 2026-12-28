// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { createRef, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatDockInboxPanel } from '../components/chat-dock/ChatDockInboxPanel';
import {
  type InboxFailedRead,
  inboxFailedReads,
} from '../components/chat-dock/inboxRetry';
import { MobileInboxPanel } from '../components/chat-dock/MobileInboxPanel';
import { HiddenWarningsPreviewContext } from '../components/notifications/hidden-warnings';
import type { ListRefresh } from '../components/refresh/ListRefresh';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { deviceSettingsStore } from '../lib/device-settings-store';
import type { HomeWorkItem } from '../views/home/home-view-model';
import { HiddenWarnings } from '../views/settings/HiddenWarnings';
import { renderChatList as render } from './helpers/chat-list-providers';

vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));

const NOW = Date.parse('2026-12-09T18:00:00Z');
const HELD = Date.parse('2026-12-09T16:52:00Z');
const chat: HomeWorkItem = {
  id: 'one',
  kind: 'chat',
  kindLabel: 'Direct chat',
  title: 'A held chat',
  projectLabel: 'Station',
  agentLabel: 'Coder',
  modelLabel: 'GPT-5',
  updatedAt: NOW - 60_000,
  lifecycleLabel: 'Ready',
  chatSessionId: 'one',
};
const refresh = { phase: 'idle', recovering: false, run: vi.fn() };
const hide = { name: 'Hide until it changes' };
const showAgain = { name: 'Show again: Chats could not be refreshed' };

const outage = new TypeError('Failed to fetch');
const refusal = Object.assign(new Error('Forbidden'), {
  status: 403,
  stationEnvelope: true,
});
const healthy = { failed: false, error: null };

function withWarnings(node: ReactNode) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <HiddenWarningsPreviewContext.Provider value={true}>
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'inbox-warning-test',
            observation: null,
          }}
        >
          {node}
          <HiddenWarnings />
        </AuthorityPersistenceContext.Provider>
      </HiddenWarningsPreviewContext.Provider>
    </QueryClientProvider>
  );
}

/** A read that has not answered: reset to pending, or a retry in flight. */
interface Unanswered {
  pending?: boolean;
  recovering?: boolean;
}

function syncRefresh({ recovering = false }: Unanswered) {
  return {
    ...refresh,
    phase: recovering ? 'refreshing' : 'idle',
    recovering,
  } as ListRefresh;
}

function desktop(
  failedReads: readonly InboxFailedRead[],
  heldSince = HELD,
  unanswered: Unanswered = {},
) {
  return withWarnings(
    <ChatDockInboxPanel
      items={[chat]}
      activeChatSessionId={null}
      openChatSessionIds={[]}
      onFocusChat={vi.fn()}
      onOpenConversation={vi.fn()}
      onOpenSession={vi.fn()}
      onCloseChat={vi.fn()}
      now={NOW}
      sync={{
        failed: failedReads.length > 0,
        failedReads,
        pending: unanswered.pending === true,
        updating: false,
        heldSince,
        refresh: syncRefresh(unanswered),
      }}
    />,
  );
}

function phone(
  failedReads: readonly InboxFailedRead[],
  heldSince = HELD,
  unanswered: Unanswered = {},
) {
  return withWarnings(
    <MobileInboxPanel
      open
      tasks={[chat]}
      activeChatSessionId={null}
      triggerRef={createRef<HTMLButtonElement>()}
      onClose={vi.fn()}
      onFocusChat={vi.fn()}
      onOpenConversation={vi.fn()}
      onOpenSession={vi.fn()}
      now={NOW}
      loadError={failedReads.length > 0}
      failedReads={failedReads}
      heldSince={heldSince}
      pending={unanswered.pending === true}
      refresh={syncRefresh(unanswered)}
    />,
  );
}

const tasksDown = inboxFailedReads({
  orchestration: healthy,
  inventory: healthy,
  tasks: { failed: true, error: outage, retainedAt: HELD },
  remote: healthy,
});
const remoteDown = inboxFailedReads({
  orchestration: healthy,
  inventory: healthy,
  tasks: healthy,
  remote: { failed: true, error: outage },
});

beforeEach(() => {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('the reads behind the Inbox warning', () => {
  it('names each failed read, sorted, with its retained time and classified failure', () => {
    const reads = inboxFailedReads({
      tasks: { failed: true, error: outage, retainedAt: HELD },
      orchestration: { failed: true, error: refusal },
      inventory: healthy,
      remote: healthy,
    });
    expect(reads.map(([read, retainedAt]) => [read, retainedAt])).toEqual([
      ['orchestration', 0],
      ['tasks', HELD],
    ]);
    expect(reads[0]?.[2]).not.toBe(reads[1]?.[2]);
    expect(
      inboxFailedReads({
        orchestration: healthy,
        inventory: healthy,
        tasks: healthy,
        remote: healthy,
      }),
    ).toEqual([]);
  });
});

describe.each([
  ['desktop', desktop],
  ['phone', phone],
] as const)('the %s Inbox refresh warning', (_shell, ui) => {
  it('hides until a different read fails over the same held rows', () => {
    const { rerender } = render(ui(tasksDown));
    expect(screen.getByText('A held chat')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', hide));
    expect(screen.queryByRole('button', hide)).toBeNull();
    expect(screen.getByRole('button', showAgain)).toBeTruthy();
    // The held rows stay on screen.
    expect(screen.getByText('A held chat')).toBeTruthy();

    rerender(ui(tasksDown));
    expect(screen.queryByRole('button', hide)).toBeNull();

    // Same held time, a different read: a different fact.
    rerender(ui(remoteDown));
    expect(screen.getByRole('button', hide)).toBeTruthy();
    expect(screen.queryByRole('button', showAgain)).toBeNull();
  });

  it('stays hidden while healthy reads refresh the held rows around the same failure', () => {
    const { rerender } = render(ui(tasksDown));
    fireEvent.click(screen.getByRole('button', hide));
    // Conversations answered again: the newest held time moves, the failed
    // read and its retained answer do not.
    rerender(ui(tasksDown, HELD + 60_000));
    expect(screen.queryByRole('button', hide)).toBeNull();
    expect(screen.getByRole('button', showAgain)).toBeTruthy();
  });

  it('returns when the failed read’s retained answer changes', () => {
    const { rerender } = render(ui(tasksDown));
    fireEvent.click(screen.getByRole('button', hide));
    rerender(
      ui(
        inboxFailedReads({
          orchestration: healthy,
          inventory: healthy,
          tasks: { failed: true, error: outage, retainedAt: HELD + 60_000 },
          remote: healthy,
        }),
      ),
    );
    expect(screen.getByRole('button', hide)).toBeTruthy();
  });

  it('a refetch that resets the failed read to pending keeps the choice', () => {
    const { rerender } = render(ui(tasksDown));
    fireEvent.click(screen.getByRole('button', hide));
    // react-query clears a read's error while a refetch with no answer is
    // pending; that is not a recovery.
    rerender(ui([], HELD, { pending: true }));
    expect(screen.getByRole('button', showAgain)).toBeTruthy();
    rerender(ui(tasksDown));
    expect(screen.queryByRole('button', hide)).toBeNull();
    expect(screen.getByRole('button', showAgain)).toBeTruthy();
  });

  it('a retry in flight keeps a hidden warning hidden', () => {
    const { rerender } = render(ui(tasksDown));
    fireEvent.click(screen.getByRole('button', hide));
    rerender(ui([], HELD, { recovering: true }));
    expect(screen.queryByText("Couldn't refresh your chats")).toBeNull();
    expect(document.querySelector('.held-read-note')).toBeNull();
    expect(screen.getByRole('button', showAgain)).toBeTruthy();
    rerender(ui(tasksDown));
    expect(screen.queryByRole('button', hide)).toBeNull();
  });

  it('a recovery forgets the hidden choice', () => {
    const { rerender } = render(ui(tasksDown));
    fireEvent.click(screen.getByRole('button', hide));
    rerender(ui([]));
    expect(screen.queryByRole('button', showAgain)).toBeNull();
    rerender(ui(tasksDown));
    expect(screen.getByRole('button', hide)).toBeTruthy();
  });
});

it('hiding on the desktop hides the same failure on the phone', () => {
  const first = render(desktop(tasksDown));
  fireEvent.click(screen.getByRole('button', hide));
  first.unmount();
  render(phone(tasksDown));
  expect(screen.queryByRole('button', hide)).toBeNull();
  expect(screen.getByRole('button', showAgain)).toBeTruthy();
});

it('a first load that failed keeps Retry and offers no Hide', () => {
  render(
    withWarnings(
      <ChatDockInboxPanel
        items={[]}
        activeChatSessionId={null}
        openChatSessionIds={[]}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        onCloseChat={vi.fn()}
        now={NOW}
        sync={{
          failed: true,
          failedReads: tasksDown,
          pending: false,
          updating: false,
          refresh: refresh as ListRefresh,
        }}
      />,
    ),
  );
  expect(screen.getByRole('alert').textContent).toContain(
    "Couldn't load your chats",
  );
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(screen.queryByRole('button', hide)).toBeNull();
});
