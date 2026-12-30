/**
 * @vitest-environment jsdom
 */

import type {
  AttentionProjection,
  ReviewPendingAttentionItem,
} from '@kontourai/station-contracts/attention';
import { activityDeepLink } from '@kontourai/station-contracts/surface-deep-link';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { restoreApprovalDecisions } from '../../../src-server/services/orchestration/approval-choices';

/**
 * Phase 1 of answering a paired-Station task from here: an APPROVAL the
 * paired Station reported (`peerRequestReference`) is decided through
 * `POST /api/orchestration/delegations/:taskId/respond` with the record's
 * `environmentId` — never a local request route — and only when this
 * Station's own checks pass for the reader (`viewerCanRespond`).
 *
 * Drives the real `InboxPage` and the Activity detail's
 * `SessionDetailAttention`; the SDK respond client is the only stub, so the
 * assertion is on exactly what the card sends.
 */
let attention: AttentionProjection = { items: [], pendingCount: 0 };
const respond = vi.fn();
const continueTask = vi.fn();
const scope = {
  apiBase: 'http://station.test',
  authorityKey: 'operator',
  isCurrent: () => true,
};

vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  respondToDelegatedTaskRequest: (...args: unknown[]) => respond(...args),
  continueDelegatedTask: (...args: unknown[]) => continueTask(...args),
}));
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
  useQueryClient,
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

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => scope,
}));

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));

import { SessionDetailAttention } from '../components/session-detail/SessionDetailAttention';
import { InboxPage } from '../pages/inbox/InboxPage';

const now = '2026-10-04T12:00:00.000Z';
const THREAD = 'peer-delegation:abc';

function peerApproval(
  overrides: Partial<ReviewPendingAttentionItem> = {},
): ReviewPendingAttentionItem {
  return {
    id: `review_pending:${THREAD}`,
    kind: 'review_pending',
    title: 'Tool call awaiting approval: Allow bash',
    createdAt: now,
    updatedAt: now,
    sessionId: THREAD,
    openHref: activityDeepLink({ sessionId: THREAD }),
    source: { threadId: THREAD },
    environmentKind: 'peer',
    environmentName: 'Station B',
    peerRequestReference: {
      environmentId: 'environment-peer',
      taskId: 'task-peer',
      requestId: 'req-peer-1',
      requestType: 'approval',
      allowedDecisions: approvalDecisions(),
    },
    viewerCanRespond: true,
    ...overrides,
  };
}

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <InboxPage onNavigate={vi.fn()} />
    </QueryClientProvider>,
  );
}

function card(): HTMLElement {
  const match = screen
    .getAllByTestId('attention-item')
    .find((row) => within(row).queryByText(/Allow bash/) !== null);
  if (!match) throw new Error('No peer approval card');
  return match;
}

beforeEach(() => {
  continueTask.mockReset();
  continueTask.mockResolvedValue({ status: 'dispatched' });
  respond.mockReset();
  respond.mockResolvedValue({ status: 'resolved', requestId: 'req-peer-1' });
  attention = { items: [peerApproval()], pendingCount: 1 };
});

describe('Inbox: a paired-Station approval', () => {
  test('Allow posts the paired request id and environment to the respond route', async () => {
    renderPage();
    // No local request inspection is offered for the other Station's id.
    expect(
      within(card()).queryByRole('button', { name: 'Inspect request' }),
    ).toBeNull();
    fireEvent.click(within(card()).getByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(respond).toHaveBeenCalledTimes(1));
    expect(respond).toHaveBeenCalledWith(
      'http://station.test',
      'task-peer',
      {
        requestId: 'req-peer-1',
        decision: 'accept',
        environmentId: 'environment-peer',
      },
      { requestScope: scope },
    );
    expect(await within(card()).findByText('Allowed.')).toBeTruthy();
    expect(within(card()).queryByRole('button', { name: 'Allow' })).toBeNull();
  });

  test('Deny sends decline', async () => {
    renderPage();
    fireEvent.click(within(card()).getByRole('button', { name: 'Deny' }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(
        'http://station.test',
        'task-peer',
        expect.objectContaining({ decision: 'decline' }),
        expect.anything(),
      ),
    );
  });

  test("a paired Station's refusal is shown, not swallowed", async () => {
    respond.mockRejectedValue(
      Object.assign(new Error('private_scope_diagnostic'), {
        status: 403,
        stationEnvelope: true,
      }),
    );
    renderPage();
    fireEvent.click(within(card()).getByRole('button', { name: 'Allow once' }));
    expect((await within(card()).findByRole('alert')).textContent).toContain(
      "Station didn't accept this message.",
    );
  });

  test.each([
    { origin: 'legacy paired observation', known: false, expected: [] },
    { origin: 'restored Codex URL request', known: true, expected: ['Deny'] },
  ])(
    '$origin renders only the forwarded choices or Open',
    ({ known, expected }) => {
      const opening = restoreApprovalDecisions({
        method: 'request.opened',
        provider: 'codex',
        threadId: 'paired-thread',
        eventId: 'evt-paired-url',
        requestId: 'req-peer-1',
        requestType: 'approval',
        title: 'Open MCP site',
        createdAt: now,
        payload: { mode: 'url', serverName: 'fixture' },
      });
      if (opening.method !== 'request.opened')
        throw new Error('Missing opening');
      const item = peerApproval();
      if (!item.peerRequestReference) throw new Error('Missing peer reference');
      item.peerRequestReference.allowedDecisions = known
        ? opening.allowedDecisions
        : undefined;
      attention = { items: [item], pendingCount: 1 };
      renderPage();
      const row = within(card());
      expect(
        row
          .queryAllByRole('button', { name: /^(Allow|Deny)/ })
          .map((button) => button.textContent),
      ).toEqual(expected);
      expect(row.getByRole('link', { name: 'Open in activity' })).toBeTruthy();
      expect(respond).not.toHaveBeenCalled();
    },
  );

  test('without the grant: no decision, the note says why', () => {
    attention = {
      items: [peerApproval({ viewerCanRespond: false })],
      pendingCount: 1,
    };
    renderPage();
    expect(
      within(card()).queryByRole('button', { name: 'Allow once' }),
    ).toBeNull();
    expect(
      within(card()).getByTestId('attention-peer-elsewhere').textContent,
    ).toBe(
      "Your access to this Station doesn't allow answering paired-Station requests from here. Answer this on Station B, the paired Station that runs the task.",
    );
  });

  test('unknown grant (absent) fails closed', () => {
    const item = peerApproval();
    delete item.viewerCanRespond;
    attention = { items: [item], pendingCount: 1 };
    renderPage();
    expect(
      within(card()).queryByRole('button', { name: 'Allow once' }),
    ).toBeNull();
  });

  test('an older paired Station (no request data) keeps the note', () => {
    const item = peerApproval();
    delete item.peerRequestReference;
    attention = { items: [item], pendingCount: 1 };
    renderPage();
    expect(
      within(card()).queryByRole('button', { name: 'Allow once' }),
    ).toBeNull();
    expect(
      within(card()).getByTestId('attention-peer-elsewhere').textContent,
    ).toBe('Answer this on Station B, the paired Station that runs the task.');
  });

  test('an input question keeps the note in this phase', () => {
    attention = {
      items: [
        peerApproval({
          peerRequestReference: {
            environmentId: 'environment-peer',
            taskId: 'task-peer',
            requestId: 'req-peer-q',
            requestType: 'input',
          },
        }),
      ],
      pendingCount: 1,
    };
    renderPage();
    expect(
      within(card()).queryByRole('button', { name: 'Allow once' }),
    ).toBeNull();
    expect(within(card()).queryByRole('textbox')).toBeNull();
  });
});

describe('Activity detail: the same decision on a paired record', () => {
  test('a peer record (answerHere false) offers the forwarded decision', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SessionDetailAttention
          checkFailed={false}
          errorMessage=""
          onRetry={vi.fn()}
          items={[peerApproval()]}
          answerHere={false}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(
        'http://station.test',
        'task-peer',
        expect.objectContaining({
          requestId: 'req-peer-1',
          environmentId: 'environment-peer',
        }),
        expect.anything(),
      ),
    );
  });
});

function peerQuestion(
  reference: Partial<
    NonNullable<ReviewPendingAttentionItem['peerRequestReference']>
  > = {},
  overrides: Partial<ReviewPendingAttentionItem> = {},
): ReviewPendingAttentionItem {
  return peerApproval({
    title: 'Which bucket?',
    body: 'The release needs a destination bucket.',
    peerRequestReference: {
      environmentId: 'environment-peer',
      taskId: 'task-peer',
      requestId: 'req-question',
      requestType: 'input',
      threadId: 'peer-session',
      requestEventId: 'evt-question',
      callerCanRespond: true,
      ...reference,
    },
    ...overrides,
  });
}

function questionCard(): HTMLElement {
  const match = screen
    .getAllByTestId('attention-item')
    .find((row) => within(row).queryByText('Which bucket?') !== null);
  if (!match) throw new Error('No peer question card');
  return match;
}

describe('Inbox: a paired-Station input question (bound answers)', () => {
  test('showing another entry asks before discarding a paired answer', () => {
    // Three columns: the entry in the middle is the only one with its card.
    const width = vi
      .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockReturnValue(1800);
    try {
      attention = {
        // Another chat's: two requests of one chat are one card.
        items: [
          peerQuestion(),
          peerApproval({
            id: 'review_pending:other',
            sessionId: 'peer-delegation:other',
            source: { threadId: 'peer-delegation:other' },
          }),
        ],
        pendingCount: 2,
      };
      renderPage();
      const answer = screen.getByLabelText('Answer on the paired Station');
      fireEvent.change(answer, { target: { value: 'Use staging' } });
      const showOther = () => {
        fireEvent.click(
          within(card()).getByRole('button', { name: 'More actions' }),
        );
        fireEvent.click(
          screen.getByRole('menuitem', { name: 'Show beside the list' }),
        );
      };
      showOther();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(
        screen.getByLabelText('Answer on the paired Station'),
      ).toHaveProperty('value', 'Use staging');
      showOther();
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      expect(screen.queryByDisplayValue('Use staging')).toBeNull();
      expect(continueTask).not.toHaveBeenCalled();
    } finally {
      width.mockRestore();
    }
  });

  test('the answer posts to continue bound to exactly that request', async () => {
    attention = { items: [peerQuestion()], pendingCount: 1 };
    renderPage();
    fireEvent.change(
      within(questionCard()).getByLabelText('Answer on the paired Station'),
      { target: { value: 'Use staging' } },
    );
    fireEvent.click(
      within(questionCard()).getByRole('button', { name: 'Send answer' }),
    );
    await waitFor(() => expect(continueTask).toHaveBeenCalledTimes(1));
    expect(continueTask).toHaveBeenCalledWith(
      'http://station.test',
      'task-peer',
      {
        message: 'Use staging',
        environmentId: 'environment-peer',
        expectedInputRequest: {
          threadId: 'peer-session',
          requestId: 'req-question',
          requestEventId: 'evt-question',
        },
      },
      { requestScope: scope },
    );
  });

  test('without the binding (an older paired Station) there is no answer box', () => {
    attention = {
      items: [peerQuestion({ threadId: undefined, requestEventId: undefined })],
      pendingCount: 1,
    };
    renderPage();
    expect(within(questionCard()).queryByRole('textbox')).toBeNull();
    expect(
      within(questionCard()).getByTestId('attention-peer-elsewhere'),
    ).toBeTruthy();
  });

  test('the paired Station saying it would refuse shows the note, not a box', () => {
    attention = {
      items: [peerQuestion({ callerCanRespond: false })],
      pendingCount: 1,
    };
    renderPage();
    expect(within(questionCard()).queryByRole('textbox')).toBeNull();
    expect(
      within(questionCard()).getByTestId('attention-peer-elsewhere')
        .textContent,
    ).toContain(
      "The paired Station doesn't allow this Station to answer its requests.",
    );
  });

  test('an absent paired-Station check still offers the answer (refusal shown if it comes)', () => {
    attention = {
      items: [peerQuestion({ callerCanRespond: undefined })],
      pendingCount: 1,
    };
    renderPage();
    expect(
      within(questionCard()).getByLabelText('Answer on the paired Station'),
    ).toBeTruthy();
  });

  test('this Station withholding the grant shows the note', () => {
    attention = {
      items: [peerQuestion({}, { viewerCanRespond: false })],
      pendingCount: 1,
    };
    renderPage();
    expect(within(questionCard()).queryByRole('textbox')).toBeNull();
  });

  test('a changed request comes back as a visible refusal', async () => {
    continueTask.mockRejectedValue(
      Object.assign(new Error('private_request_changed'), {
        status: 409,
        stationEnvelope: true,
      }),
    );
    attention = { items: [peerQuestion()], pendingCount: 1 };
    renderPage();
    fireEvent.change(
      within(questionCard()).getByLabelText('Answer on the paired Station'),
      { target: { value: 'Use staging' } },
    );
    fireEvent.click(
      within(questionCard()).getByRole('button', { name: 'Send answer' }),
    );
    expect(
      (await within(questionCard()).findByRole('alert')).textContent,
    ).toContain('Try again in a moment.');
    expect(questionCard().textContent).not.toMatch(
      /private_request_changed|could not confirm/i,
    );
  });

  test('a paired-Station refusal flag also withholds Allow/Deny', () => {
    attention = {
      items: [
        peerApproval({
          peerRequestReference: {
            environmentId: 'environment-peer',
            taskId: 'task-peer',
            requestId: 'req-peer-1',
            requestType: 'approval',
            callerCanRespond: false,
          },
        }),
      ],
      pendingCount: 1,
    };
    renderPage();
    expect(
      within(card()).queryByRole('button', { name: 'Allow once' }),
    ).toBeNull();
  });
});
