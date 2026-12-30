/**
 * @vitest-environment jsdom
 */

import type {
  AttentionProjection,
  GateReviewAttentionItem,
  ProposedChangeAttentionItem,
} from '@kontourai/station-contracts/attention';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * #2064 (D4): the two kinds that moved in from `/review-queue` are DECIDABLE
 * from Notifications, through the same server calls the Review page makes.
 *
 * The assertions are on which SDK mutation the row invokes and with what
 * payload. That is the seam this change owns: the URL each of those mutations
 * posts to is pinned separately and already
 * (`packages/sdk/src/__tests__/proposedChanges.test.ts` asserts
 * `POST /api/proposed-changes/change-1/approve`), so a row that calls the
 * approve mutation with this payload reaches that endpoint. Pointing the row
 * at any other mutation — reject instead of approve, a diff-comment delete,
 * a hand-rolled `useMutation` — fails here.
 *
 * It drives the real `InboxPage`, not `AttentionCard` in isolation:
 * the item has to survive the page's pending filter and its section
 * rendering to reach a button at all.
 */
const approveChange = vi.fn();
const rejectChange = vi.fn();
const resolveComment = vi.fn();
let attention: AttentionProjection = { items: [], pendingCount: 0 };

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
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  sendOrchestrationTurn: vi.fn(),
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
  }),
  acknowledgeAttentionItem: vi.fn(),
  useApproveProposedChangeMutation: () => ({
    isPending: false,
    error: null,
    mutateAsync: async (...args: unknown[]) => approveChange(...args),
  }),
  useRejectProposedChangeMutation: () => ({
    isPending: false,
    error: null,
    mutateAsync: async (...args: unknown[]) => rejectChange(...args),
  }),
  useResolveDiffCommentMutation: () => ({
    isPending: false,
    error: null,
    mutate: resolveComment,
  }),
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
}));

import { ACKNOWLEDGE_ATTENTION_ACTION } from '../components/attention/notificationRowActions';
import { InboxPage } from '../pages/inbox/InboxPage';

const now = '2026-09-13T12:00:00.000Z';

function proposedChangeItem(): ProposedChangeAttentionItem {
  return {
    id: 'proposed-change:change-1',
    kind: 'proposed-change',
    title: 'src/index.ts',
    body: 'modify from claude',
    createdAt: now,
    updatedAt: now,
    projectSlug: 'orchard',
    path: 'src/index.ts',
    contentKind: 'code',
    sourceRuntime: 'claude',
    openHref: '/projects/orchard/layouts/review?change=change-1',
    source: { proposedChangeId: 'change-1', projectSlug: 'orchard' },
  };
}

function gateReviewItem(): GateReviewAttentionItem {
  return {
    id: 'gate-review:review-session-1',
    kind: 'gate-review',
    title: 'Survey gate review',
    body: '2 awaiting a decision · flow:build#7',
    createdAt: now,
    updatedAt: now,
    projectSlug: 'orchard',
    pendingDecisions: 2,
    openHref: '/projects/orchard/layouts/review?review=review-session-1',
    source: {
      reviewSessionRef: 'review-session-1',
      projectSlug: 'orchard',
      workflowSubjectRef: 'flow:build#7',
    },
  };
}

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <InboxPage onNavigate={vi.fn()} />
    </QueryClientProvider>,
  );
}

/** The Inbox shows one request's card at a time: select its row first. */
function attentionRow(title: string): HTMLElement {
  const listed = screen.queryByRole('button', { name: title });
  if (listed) fireEvent.click(listed);
  const row = screen
    .getAllByTestId('attention-item')
    .find((candidate) => within(candidate).queryByText(title) !== null);
  if (!row) throw new Error(`No attention row titled ${title}`);
  return row;
}

describe('deciding review work from the attention inbox', () => {
  beforeEach(() => {
    approveChange.mockClear();
    rejectChange.mockClear();
    resolveComment.mockClear();
    attention = { items: [], pendingCount: 0 };
  });

  test('Approve posts the proposed-change approval, naming the surface that decided', () => {
    attention = { items: [proposedChangeItem()], pendingCount: 1 };
    renderPage();

    fireEvent.click(
      within(attentionRow('src/index.ts')).getByRole('button', {
        name: 'Approve',
      }),
    );

    expect(approveChange).toHaveBeenCalledWith({
      id: 'change-1',
      decision: { reason: 'Approved from notifications' },
    });
    expect(rejectChange).not.toHaveBeenCalled();
    expect(resolveComment).not.toHaveBeenCalled();
  });

  test('Reject posts the proposed-change rejection, not the approval', () => {
    attention = { items: [proposedChangeItem()], pendingCount: 1 };
    renderPage();

    fireEvent.click(
      within(attentionRow('src/index.ts')).getByRole('button', {
        name: 'Reject',
      }),
    );

    expect(rejectChange).toHaveBeenCalledWith({
      id: 'change-1',
      decision: { reason: 'Rejected from notifications' },
    });
    expect(approveChange).not.toHaveBeenCalled();
  });

  test('a paused gate review opens the exact review session, and offers no decision it cannot make', () => {
    attention = { items: [gateReviewItem()], pendingCount: 1 };
    renderPage();

    const row = attentionRow('Survey gate review');
    expect(
      within(row)
        .getByRole('link', { name: 'Open review' })
        .getAttribute('href'),
    ).toBe('/projects/orchard/layouts/review?review=review-session-1');
    // The Review page makes no mutation for these sessions either; an
    // Approve-shaped button here would claim an authority this surface and
    // that one both lack.
    expect(within(row).queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  /**
   * #2064 product decision (a): the decision IS the resolution, so there is no
   * honest acknowledgement to offer. Without the refusal a user could dismiss
   * a live, blocking ask out of the bell and out of its project's count while
   * the change stayed undecided — and it would never come back, because the
   * item re-derives with the same `updatedAt` on every read.
   */
  test('neither decidable kind offers to be dismissed', () => {
    attention = {
      items: [proposedChangeItem(), gateReviewItem()],
      pendingCount: 2,
    };
    renderPage();

    for (const title of ['src/index.ts', 'Survey gate review']) {
      expect(
        within(attentionRow(title)).queryByRole('button', {
          name: ACKNOWLEDGE_ATTENTION_ACTION.label,
        }),
      ).toBeNull();
    }
    expect(screen.queryByRole('button', { name: 'Mark all done' })).toBeNull();
  });

  /**
   * #2064 review (c): a project whose review sessions Station could not read
   * contributes zero gate items, and zero items must never render as "nothing
   * needs you" on the one surface whose job is saying what needs you.
   */
  test('a source the read could not cover is stated, not silently absent', () => {
    attention = {
      items: [],
      pendingCount: 0,
      unavailableSources: [
        {
          source: 'gate-reviews',
          projectSlug: 'orchard',
          reason: 'workspace-unreadable',
        },
      ],
    };
    renderPage();

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('orchard (workspace-unreadable)');
    expect(alert.textContent).toContain('may be incomplete');
    expect(screen.queryByText('Nothing needs you')).toBeNull();
  });

  test('a fully-covered read renders no gap notice at all', () => {
    attention = { items: [proposedChangeItem()], pendingCount: 1 };
    renderPage();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('the change row links into Review at the exact change, never the bare list', () => {
    attention = { items: [proposedChangeItem()], pendingCount: 1 };
    renderPage();

    expect(
      within(attentionRow('src/index.ts'))
        .getByRole('link', { name: 'Open in review' })
        .getAttribute('href'),
    ).toBe('/projects/orchard/layouts/review?change=change-1');
  });
});
