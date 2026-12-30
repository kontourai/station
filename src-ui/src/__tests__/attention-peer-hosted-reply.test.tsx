/**
 * @vitest-environment jsdom
 */

import type {
  AttentionProjection,
  NeedsInputAttentionItem,
  ReviewPendingAttentionItem,
} from '@kontourai/station-contracts/attention';
import { activityDeepLink } from '@kontourai/station-contracts/surface-deep-link';
import { setClientCredentialResolver } from '@kontourai/station-sdk';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * A `needs_input` item for a task running on a PAIRED Station names this
 * Station's lifecycle record, not a session that can take a turn: the server
 * refuses a local turn on it ("Peer delegation Activity records are
 * read-only."). The inbox must therefore not offer the local inline reply for
 * it, and must say where it is answered — the rule the Activity detail
 * already applies to the same record.
 *
 * Drives the real callers (`InboxPage` → `AttentionCard`, and the bell's `NotificationHistory` →
 * `AttentionHistoryItem`) with the item shape the projection emits for a peer
 * record: no `inputReference` (the peer's request events never reach this
 * Station), `environmentKind: 'peer'`, and an Activity `openHref`.
 */
let attention: AttentionProjection = { items: [], pendingCount: 0 };
const sendTurn = vi.fn();

// Snooze is a Feature Preview; off unless a test turns it on.
const snoozePreviews: { id: string; enabled: boolean }[] = [];
const snoozeAttention = vi.fn();
const unsnoozeAttention = vi.fn();
const snoozeNotification = vi.fn();
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));

// What is running has its own tests (`WorkingNow.test.tsx`).
vi.mock('../views/home/useHomeViewModel', () => ({
  useHomeViewModel: () => ({ workItems: [], workFacts: new Map() }),
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  // The page's For you section (#4799): this reader has no mentions.
  usePersonNotificationsQuery: () => ({
    data: [],
    isSuccess: true,
    isError: false,
  }),
  useMarkPersonNotificationReadMutation: () => ({ mutateAsync: vi.fn() }),
  LIVE_NOTIFICATION_STATUSES: ['pending', 'delivered'],
  useNotificationsQuery: () => ({ data: [], error: null, isLoading: false }),
  useAttentionQuery: () => ({
    data: attention,
    isLoading: false,
    refetch: vi.fn(async () => undefined),
  }),
  useSchedulerJobs: () => ({ data: [], isPending: false, isLoading: false }),
  useConversationInventoryQuery: () => ({ data: [] }),
  useDevicePresentation: () => undefined,
  useFeaturePreviewsQuery: () => ({ data: snoozePreviews }),
  useSnoozeAttentionItemMutation: () => ({
    mutate: snoozeAttention,
    isPending: false,
  }),
  useUnsnoozeAttentionItemMutation: () => ({
    mutate: unsnoozeAttention,
    isPending: false,
  }),
  useSnoozeNotificationMutation: () => ({
    mutate: snoozeNotification,
    isPending: false,
  }),
  useOrchestrationSessionsQuery: () => ({ data: [], isSuccess: true }),
  sendOrchestrationTurn: (...args: unknown[]) => sendTurn(...args),
  useClearNotificationActivityMutation: () => ({ mutate: vi.fn() }),
  useDismissNotificationMutation: () => ({ isPending: false, mutate: vi.fn() }),
  useNotificationActionMutation: () => ({ isPending: false, mutate: vi.fn() }),
  DevicePairingRequestActionError: class extends Error {},
  useConfirmDevicePairingRequestMutation: () => ({
    isPending: false,
    error: null,
    mutate: vi.fn(),
  }),
  useDenyDevicePairingRequestMutation: () => ({
    isPending: false,
    error: null,
    mutate: vi.fn(),
  }),
  useAcknowledgeAttentionItemMutation: () => ({
    isPending: false,
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
  }),
  acknowledgeAttentionItem: vi.fn(),
}));

const scope = {
  apiBase: 'http://station.test',
  authorityKey: 'operator',
  isCurrent: () => true,
};

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: scope.apiBase }),
  useHostRequestAuthorityScope: () => scope,
}));

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
  useNavigationActions: () => ({ navigate: vi.fn() }),
  useNavigationOptional: () => null,
}));

import NotificationHistory from '../components/notifications/NotificationHistory';
import { InboxPage } from '../pages/inbox/InboxPage';

const now = '2026-10-04T12:00:00.000Z';
const PEER_THREAD = 'peer-delegation-record-1';
// The projection's own link for a peer item (attention-projection.ts).
const PEER_HREF = activityDeepLink({ sessionId: PEER_THREAD });

function localItem(): NeedsInputAttentionItem {
  return {
    id: 'needs_input:thread-local',
    kind: 'needs_input',
    title: 'Local task needs input',
    createdAt: now,
    updatedAt: now,
    sessionId: 'thread-local',
    projectSlug: 'orchard',
    openHref: '/projects/orchard?chat=thread-local&dock=open',
    source: { threadId: 'thread-local' },
  };
}

function peerItem(): NeedsInputAttentionItem {
  return {
    id: `needs_input:${PEER_THREAD}`,
    kind: 'needs_input',
    title: 'Peer task needs input',
    createdAt: now,
    updatedAt: now,
    sessionId: PEER_THREAD,
    projectSlug: 'orchard',
    openHref: PEER_HREF,
    source: { threadId: PEER_THREAD },
    environmentKind: 'peer',
    environmentName: 'Station B',
  };
}

/**
 * A peer `review_pending` carrying a `requestReference`. The projection never
 * builds one (the peer's request events never reach this Station), but if a
 * reference ever rides along, inspecting it here would still address the
 * local record, so the card must not offer it.
 */
function reviewItem(
  title: string,
  threadId: string,
  peer: boolean,
): ReviewPendingAttentionItem {
  return {
    id: `review_pending:${threadId}`,
    kind: 'review_pending',
    title,
    createdAt: now,
    updatedAt: now,
    sessionId: threadId,
    openHref: peer
      ? activityDeepLink({ sessionId: threadId })
      : `/projects/orchard?chat=${threadId}&dock=open`,
    source: { threadId },
    requestType: 'approval',
    requestReference: {
      threadId,
      requestId: 'req-1',
      requestEventId: 'evt-1',
    },
    // No `environmentName`: the record did not carry one.
    ...(peer ? { environmentKind: 'peer' as const } : {}),
  };
}

function row(testId: string, title: string): HTMLElement {
  // The Inbox shows one request's card at a time: select its row first.
  const inbox = document.querySelector<HTMLElement>('.notification-inbox');
  const listed = inbox && within(inbox).queryByRole('button', { name: title });
  if (listed) fireEvent.click(listed);
  const match = screen
    .getAllByTestId(testId)
    .find((candidate) => within(candidate).queryByText(title) !== null);
  if (!match) throw new Error(`No ${testId} row titled ${title}`);
  return match;
}

beforeEach(() => {
  attention = { items: [localItem(), peerItem()], pendingCount: 2 };
  sendTurn.mockReset();
});

describe('Inbox: a paired-Station item offers no local reply', () => {
  function renderPage() {
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <InboxPage onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );
  }

  test('a local item without a request reference opens its session to answer (control)', () => {
    renderPage();
    const local = row('attention-item', 'Local task needs input');
    expect(
      within(local).getByRole('link', { name: 'Answer' }).getAttribute('href'),
    ).toBe(localItem().openHref);
    expect(within(local).queryByRole('textbox')).toBeNull();
    expect(sendTurn).not.toHaveBeenCalled();
    expect(within(local).queryByTestId('attention-peer-elsewhere')).toBeNull();
  });

  test('the peer item has no reply, says where to answer, and opens Activity', () => {
    renderPage();
    const peer = row('attention-item', 'Peer task needs input');
    expect(within(peer).queryByLabelText('Answer this request')).toBeNull();
    expect(within(peer).queryByRole('textbox')).toBeNull();
    expect(
      within(peer).queryByRole('button', { name: 'Send answer' }),
    ).toBeNull();
    expect(
      within(peer).getByTestId('attention-peer-elsewhere').textContent,
    ).toBe('Answer this on Station B, the paired Station that runs the task.');
    expect(
      within(peer)
        .getByRole('link', { name: 'Open in activity' })
        .getAttribute('href'),
    ).toBe(PEER_HREF);
    expect(sendTurn).not.toHaveBeenCalled();
  });
});

describe('Inbox: a paired-Station review offers no request inspection', () => {
  const command = 'npm run test:focused -- report.test.ts';
  const localReview = reviewItem('Local review', 'thread-local-review', false);
  const inspect = vi.fn(async (url: string) => {
    const request = new URL(url);
    expect(request.pathname).toBe(
      '/api/orchestration/sessions/thread-local-review/requests/req-1',
    );
    expect(request.searchParams.get('eventId')).toBe('evt-1');
    return Response.json({
      success: true,
      data: {
        state: 'open',
        reference: localReview.requestReference,
        requestType: 'approval',
        provider: 'acp',
        title: localReview.title,
        decisionBody: command,
        allowedDecisions: approvalDecisions({ onceLabel: 'Approve once' }),
        openedAt: now,
        canRespond: true,
        answerability: { answerable: true },
      },
    });
  });

  beforeEach(() => {
    attention = {
      items: [
        localReview,
        reviewItem('Peer review', 'peer-delegation-review', true),
      ],
      pendingCount: 2,
    };
    inspect.mockClear();
    vi.stubGlobal('fetch', inspect);
    setClientCredentialResolver(() => ({
      origin: scope.apiBase,
      credential: 'fixture',
      requestAuthority: scope,
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setClientCredentialResolver(undefined);
  });

  function renderPage() {
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <InboxPage onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );
  }

  test('the local review reads the exact request and offers a decision (control)', async () => {
    renderPage();
    const local = row('attention-item', 'Local review');
    expect(await within(local).findByText(command)).toBeTruthy();
    expect(
      within(local).getByRole('button', { name: 'Approve once' }),
    ).toBeTruthy();
    // Every request read is the local review's exact request: the peer
    // review is never inspected here.
    expect(inspect).toHaveBeenCalled();
    for (const [url] of inspect.mock.calls)
      expect(new URL(url).pathname).toBe(
        '/api/orchestration/sessions/thread-local-review/requests/req-1',
      );
  });

  test('the peer review offers no local decision and uses the generic sentence without a name', async () => {
    renderPage();
    await within(row('attention-item', 'Local review')).findByText(command);
    const peer = row('attention-item', 'Peer review');
    expect(within(peer).queryByRole('button', { name: 'Details' })).toBeNull();
    expect(
      within(peer).queryByRole('button', { name: 'Allow once' }),
    ).toBeNull();
    // Every request read is the local review's exact request: the peer
    // review is never inspected here.
    expect(inspect).toHaveBeenCalled();
    for (const [url] of inspect.mock.calls)
      expect(new URL(url).pathname).toBe(
        '/api/orchestration/sessions/thread-local-review/requests/req-1',
      );
    expect(
      within(peer).getByTestId('attention-peer-elsewhere').textContent,
    ).toBe('Answer this on the paired Station that runs the task.');
    expect(
      within(peer)
        .getByRole('link', { name: 'Open in activity' })
        .getAttribute('href'),
    ).toBe(activityDeepLink({ sessionId: 'peer-delegation-review' }));
  });
});

describe('Bell popover: a paired-Station item says where it is answered', () => {
  function renderBell() {
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <NotificationHistory
          isOpen={true}
          onClose={vi.fn()}
          onViewAll={vi.fn()}
        />
      </QueryClientProvider>,
    );
  }

  test('the peer row carries the note and no reply; the local row carries neither', () => {
    const { container } = renderBell();
    expect(container.querySelector('textarea')).toBeNull();
    const notes = screen.getAllByTestId('attention-peer-elsewhere');
    expect(notes).toHaveLength(1);
    expect(notes[0].textContent).toBe(
      'Answer this on Station B, the paired Station that runs the task.',
    );
    const peerRow = row('attention-item', 'Peer task needs input');
    expect(within(peerRow).getByTestId('attention-peer-elsewhere')).toBe(
      notes[0],
    );
    expect(
      within(peerRow)
        .getByRole('link', { name: 'Open in activity' })
        .getAttribute('href'),
    ).toBe(PEER_HREF);
  });
});
