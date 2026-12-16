/**
 * @vitest-environment jsdom
 */

import {
  AMBIGUOUS_AGENT_MODEL_CONNECTION_MESSAGE,
  AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE,
} from '@kontourai/station-contracts/managed-model-binding';
import type {
  ApprovalAttentionItem,
  GateBlockedAttentionItem,
  GateExceptionAttentionItem,
  GateReviewAttentionItem,
  GateRouteBackAttentionItem,
  ProposedChangeAttentionItem,
  SessionFailedAttentionItem,
} from '@kontourai/station-sdk';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const acknowledge = vi.fn();
const acknowledgeAsync = vi.fn(() => Promise.resolve());
const navigate = vi.fn();

vi.mock('../../../utils/attentionOpen', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../utils/attentionOpen')>()),
  navigateToAttentionTarget: (href: string) => navigate(href),
}));

vi.mock('@kontourai/station-sdk', () => ({
  useAcknowledgeAttentionItemMutation: () => ({
    isPending: false,
    error: null,
    mutate: acknowledge,
    mutateAsync: acknowledgeAsync,
  }),
}));

beforeEach(() => {
  acknowledge.mockReset();
  acknowledgeAsync.mockReset();
  acknowledgeAsync.mockResolvedValue(undefined);
  navigate.mockReset();
});

import {
  chooseRowAction,
  openRowAction,
} from '../../../__tests__/helpers/row-menu';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import { inboxContextParts } from '../../notifications/inboxContext';
import { AttentionHistoryItem } from '../AttentionHistoryItem';

function baseApproval(
  overrides: Partial<ApprovalAttentionItem> = {},
): ApprovalAttentionItem {
  const now = new Date().toISOString();
  return {
    id: 'approval:notif-1',
    kind: 'approval',
    title: 'Approval needed',
    createdAt: now,
    updatedAt: now,
    source: { notificationId: 'notif-1', notificationSource: 'approval-inbox' },
    actions: [],
    allowedDecisions: approvalDecisions(),
    ...overrides,
  };
}

describe('AttentionHistoryItem — approval kind', () => {
  test('links the approval title to its session', () => {
    render(
      <AttentionHistoryItem
        onMarkDone={vi.fn()}
        item={baseApproval({ openHref: '/?surface=activity&session=thread-1' })}
        isPending={false}
        isDismissPending={false}
        onAction={vi.fn()}
        onClose={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    const link = screen.getByRole('link', { name: 'Approval needed' });
    expect(link.getAttribute('href')).toBe(
      '/?surface=activity&session=thread-1',
    );
  });

  test('leaves the title as text when the item has no target', () => {
    render(
      <AttentionHistoryItem
        onMarkDone={vi.fn()}
        item={baseApproval()}
        isPending={false}
        isDismissPending={false}
        onAction={vi.fn()}
        onClose={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(screen.queryByRole('link', { name: 'Approval needed' })).toBeNull();
    expect(screen.getByText('Approval needed')).toBeTruthy();
  });
});

function baseFailure(
  overrides: Partial<SessionFailedAttentionItem> = {},
): SessionFailedAttentionItem {
  const now = new Date().toISOString();
  return {
    id: 'session-failed:thread-boom',
    kind: 'session-failed',
    title: 'Fix the login redirect',
    createdAt: now,
    updatedAt: now,
    openHref: '/?surface=activity&session=thread-boom',
    source: { threadId: 'thread-boom' },
    ...overrides,
  };
}

function renderRow(
  item: Parameters<typeof AttentionHistoryItem>[0]['item'],
  props: Partial<Parameters<typeof AttentionHistoryItem>[0]> = {},
) {
  return render(
    <AttentionHistoryItem
      onMarkDone={vi.fn()}
      item={item}
      isPending={false}
      isDismissPending={false}
      onAction={vi.fn()}
      onClose={vi.fn()}
      onDismiss={vi.fn()}
      {...props}
    />,
  );
}

describe('AttentionHistoryItem — session-failed kind', () => {
  // archive#1914: the popover's own Dismiss for a derived kind, wired
  // independently of the notification-delete `onDismiss` prop — there is no
  // notification id for a session-failed item to route through it.
  test('Mark done hands the failed Session to the host, not to onDismiss', () => {
    const onDismiss = vi.fn();
    const onMarkDone = vi.fn();
    const item = baseFailure();
    render(
      <AttentionHistoryItem
        item={item}
        isPending={false}
        isDismissPending={false}
        onAction={vi.fn()}
        onClose={vi.fn()}
        onDismiss={onDismiss}
        onMarkDone={onMarkDone}
      />,
    );

    // Housekeeping, so it lives in the row menu rather than the footer.
    expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();
    chooseRowAction('Mark done');

    // The write is the host's to hold behind an Undo; the row sends nothing.
    expect(onMarkDone).toHaveBeenCalledWith(item);
    expect(acknowledge).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  /*
   * archive#3203. THIS is the surface the owner was reading: the tray row
   * rendered only the kind eyebrow and the title, so the projection's `body`
   * — the failure's own cause — and its `updatedAt` were both carried here
   * and thrown away, and three failures were one indistinguishable row
   * repeated three times.
   */
  test('the row carries the cause, the identity, and the time', () => {
    const item = baseFailure({
      body: 'ECONNREFUSED api.example.com:443',
      engine: 'claude',
      agent: 'reviewer',
    });
    // The identity (engine · agent) now travels on the context line, built
    // by the same resolver the tray uses from the item's own fields.
    renderRow(item, {
      context: inboxContextParts({
        title: item.title,
        engine: item.engine,
        agent: item.agent,
      }),
    });

    expect(screen.getByText('Fix the login redirect')).toBeTruthy();
    expect(screen.getByTestId('attention-cause').textContent).toBe(
      'ECONNREFUSED api.example.com:443',
    );
    // The tray's one-line context keeps the engine; the agent is on the page.
    const context = screen.getByTestId('inbox-context');
    expect(context.textContent).toContain('Engine: Claude Code');
    // `formatNotificationTime` renders a fresh stamp as "now" — the
    // point is that a <time> exists at all, which it did not before.
    expect(screen.getByText('now')).toBeTruthy();
  });

  test('a chat that failed in earlier Sessions says how many times, beside its cause', () => {
    renderRow(
      baseFailure({
        body: 'Usage limit reached for 5 hour.',
        failure: {
          kind: 'quota_exhausted',
          retryAfter: '2099-01-01T10:00:00Z',
        },
        earlierFailureCount: 1,
      }),
    );

    expect(screen.getByTestId('attention-cause').textContent).toBe(
      'Usage limit reached for 5 hour.',
    );
    expect(screen.getByText(/^Resets /)).toBeTruthy();
    expect(screen.getByText('Failed 2 times in this chat')).toBeTruthy();
  });

  test('an unclassified failure shows no extra facts', () => {
    renderRow(baseFailure({ body: 'Engine exited with code 1' }));

    expect(screen.queryByTestId('attention-failure-fact')).toBeNull();
  });

  test('an unrecorded cause says so rather than rendering nothing', () => {
    renderRow(baseFailure());

    expect(screen.getByTestId('attention-cause').textContent).toBe(
      'No failure detail was recorded for this session.',
    );
  });

  test('three failures from three sessions render three distinct rows', () => {
    const rows = [
      baseFailure({
        title: 'Fix the login redirect',
        body: 'ECONNREFUSED api.example.com:443',
        engine: 'claude',
      }),
      baseFailure({
        title: 'Migrate the invoice table',
        body: 'Engine exited with code 1',
        engine: 'codex',
      }),
      baseFailure({ title: 'Draft the release notes', engine: 'claude' }),
    ].map((item) => {
      const { container, unmount } = renderRow(item);
      const text = container.querySelector(
        '.notification-history__item',
      )?.textContent;
      unmount();
      return text;
    });

    expect(new Set(rows).size).toBe(3);
  });

  // archive#3203 defect 2: the count stayed at 4 after acting on a row.
  test('opening a failure navigates without marking it done', () => {
    const onClose = vi.fn();
    renderRow(baseFailure(), { onClose });

    screen.getByRole('link', { name: 'Open session' }).click();

    expect(onClose).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(
      '/?surface=activity&session=thread-boom',
    );
    expect(acknowledge).not.toHaveBeenCalled();
    expect(acknowledgeAsync).not.toHaveBeenCalled();
  });

  test('opening an approval row acknowledges nothing', () => {
    // Only `session-failed` is acknowledgeable server-side; an ack recorded
    // against any other kind is discarded, so firing one would be a write
    // that claims the row was seen and changes nothing.
    renderRow(
      baseApproval({ openHref: '/?surface=activity&session=thread-1' }),
    );

    screen.getByRole('link', { name: 'Approval needed' }).click();

    expect(acknowledgeAsync).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(
      '/?surface=activity&session=thread-1',
    );
  });
});

describe('AttentionHistoryItem — dismiss affordance', () => {
  test("an approval's dismiss lives in the row menu, never beside Allow/Deny", () => {
    const onDismiss = vi.fn();
    render(
      <AttentionHistoryItem
        onMarkDone={vi.fn()}
        item={baseApproval({ openHref: '/?surface=activity&session=thread-1' })}
        isPending={false}
        isDismissPending={false}
        onAction={vi.fn()}
        onClose={vi.fn()}
        onDismiss={onDismiss}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();
    chooseRowAction('Mark done');
    expect(onDismiss).toHaveBeenCalledWith('notif-1');
  });

  test('disables the dismiss item while a dismiss mutation is pending', () => {
    render(
      <AttentionHistoryItem
        onMarkDone={vi.fn()}
        item={baseApproval()}
        isPending={false}
        isDismissPending={true}
        onAction={vi.fn()}
        onClose={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(openRowAction('Mark done').disabled).toBe(true);
  });
});

/**
 * #2064 review LOW-5: the two kinds that moved in from Review have no session
 * behind them at all — a proposed change is a file decision and a paused gate
 * review is a Survey session — so the popover's default "Open session" label
 * named a destination that does not exist and does not match where the link
 * goes.
 */
describe('AttentionHistoryItem — decision kinds', () => {
  const now = '2026-09-13T12:00:00.000Z';

  test('an acknowledged proposed change opens in Review, not in a session', () => {
    render(
      <AttentionHistoryItem
        onMarkDone={vi.fn()}
        item={
          {
            id: 'proposed-change:change-1',
            kind: 'proposed-change',
            title: 'src/index.ts',
            createdAt: now,
            updatedAt: now,
            projectSlug: 'campfit',
            path: 'src/index.ts',
            contentKind: 'code',
            sourceRuntime: 'claude',
            openHref: '/projects/campfit/layouts/review?change=change-1',
            source: {
              proposedChangeId: 'change-1',
              projectSlug: 'campfit',
            },
          } as ProposedChangeAttentionItem
        }
        isPending={false}
        isDismissPending={false}
        onAction={vi.fn()}
        onClose={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    const link = screen.getByRole('link', { name: 'src/index.ts' });
    expect(link.getAttribute('href')).toBe(
      '/projects/campfit/layouts/review?change=change-1',
    );
    expect(screen.queryByRole('link', { name: 'Open session' })).toBeNull();
  });

  test('an acknowledged gate review opens the review', () => {
    render(
      <AttentionHistoryItem
        onMarkDone={vi.fn()}
        item={
          {
            id: 'gate-review:review-session-1',
            kind: 'gate-review',
            title: 'Survey gate review',
            createdAt: now,
            updatedAt: now,
            projectSlug: 'campfit',
            pendingDecisions: 2,
            openHref:
              '/projects/campfit/layouts/review?review=review-session-1',
            source: {
              reviewSessionRef: 'review-session-1',
              projectSlug: 'campfit',
              workflowSubjectRef: 'flow:build#7',
            },
          } as GateReviewAttentionItem
        }
        isPending={false}
        isDismissPending={false}
        onAction={vi.fn()}
        onClose={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(
      screen
        .getByRole('link', { name: 'Survey gate review' })
        .getAttribute('href'),
    ).toBe('/projects/campfit/layouts/review?review=review-session-1');
    expect(screen.queryByRole('link', { name: 'Open session' })).toBeNull();
  });
});

describe('AttentionHistoryItem Flow gate rows', () => {
  const FLOW_HREF = '/projects/station/flow-console?run=run-1';
  const base = {
    createdAt: '2026-06-28T00:00:02.000Z',
    updatedAt: '2026-06-28T00:00:02.000Z',
    openHref: FLOW_HREF,
    source: {
      threadId: 'thread-1',
      runId: 'run-1',
      gateId: 'verify',
      projectSlug: 'station',
    },
  };
  const rows = [
    {
      ...base,
      id: 'gate-route-back:run-1:verify',
      kind: 'gate-route-back',
      title: 'Route back: verify',
    } as GateRouteBackAttentionItem,
    {
      ...base,
      id: 'gate-blocked:run-1:verify',
      kind: 'gate-blocked',
      title: 'Blocked: verify',
    } as GateBlockedAttentionItem,
    {
      ...base,
      id: 'gate-exception:run-1:verify',
      kind: 'gate-exception',
      title: 'Exception needed: verify',
      limitExceeded: true,
    } as GateExceptionAttentionItem,
  ].map((item) => ({ item }));

  const renderRow = (item: (typeof rows)[number]['item']) =>
    render(
      <AttentionHistoryItem
        onMarkDone={vi.fn()}
        item={item}
        isPending={false}
        isDismissPending={false}
        onAction={vi.fn()}
        onClose={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

  afterEach(() =>
    deviceSettingsStore.resetMany([
      'developerToolsEnabled',
      'experimentalFlowEnabled',
    ]),
  );

  test.each(rows)(
    '$item.kind: with the Flow preview off, the row offers no flow console link',
    ({ item }) => {
      // Developer tools on but the Flow switch off: still off on this device.
      deviceSettingsStore.set('developerToolsEnabled', true);
      deviceSettingsStore.set('experimentalFlowEnabled', false);
      renderRow(item);

      expect(screen.getByText(item.title)).toBeTruthy();
      expect(screen.queryByRole('link')).toBeNull();
    },
  );

  test.each(rows)(
    '$item.kind: with the Flow preview on, the row links to the run console',
    ({ item }) => {
      deviceSettingsStore.set('developerToolsEnabled', true);
      deviceSettingsStore.set('experimentalFlowEnabled', true);
      renderRow(item);

      expect(
        screen.getByRole('link', { name: item.title }).getAttribute('href'),
      ).toBe(FLOW_HREF);
    },
  );

  test('a non-Flow row keeps its link with the Flow preview off', () => {
    deviceSettingsStore.set('developerToolsEnabled', false);
    deviceSettingsStore.set('experimentalFlowEnabled', false);
    render(
      <AttentionHistoryItem
        onMarkDone={vi.fn()}
        item={baseApproval({ openHref: '/?surface=activity&session=thread-1' })}
        isPending={false}
        isDismissPending={false}
        onAction={vi.fn()}
        onClose={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(
      screen
        .getByRole('link', { name: 'Approval needed' })
        .getAttribute('href'),
    ).toBe('/?surface=activity&session=thread-1');
  });
});

// One fixture per server sentence: the provider service's ("application
// default") and an unbound agent's ("explicit default"), each as the
// station-agent relay records it.
const AMBIGUITY_CASES = [
  ['the provider service', AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE],
  ['an unbound agent', AMBIGUOUS_AGENT_MODEL_CONNECTION_MESSAGE],
] as const;

describe.each(AMBIGUITY_CASES)(
  'AttentionHistoryItem: a failed turn refused by %s (slice 0.17)',
  (_source, message) => {
    const RAW = `Station agent did not accept the task turn: ${message}`;

    test('the bell row says it in plain words, raw text only under Details, with one fixing step', () => {
      renderRow(baseFailure({ body: RAW }));

      expect(screen.getByTestId('attention-cause').textContent).toBe(
        'Couldn’t start: more than one provider is turned on and Station can’t tell which one to use.',
      );
      const details = screen.getByTestId('attention-raw');
      // Closed until asked for.
      expect((details as HTMLDetailsElement).open).toBe(false);
      expect(details.textContent).toContain(RAW);
      const outside = document.body.cloneNode(true) as HTMLElement;
      outside.querySelector('[data-testid="attention-raw"]')?.remove();
      expect(outside.textContent).not.toContain(message);

      // The recovery is the row's one next step, in place of Open session.
      expect(screen.queryByRole('link', { name: 'Open session' })).toBeNull();
      fireEvent.click(screen.getByRole('link', { name: 'Open providers' }));
      expect(navigate).toHaveBeenCalledWith('/customize/providers');
      expect(acknowledgeAsync).not.toHaveBeenCalled();
    });
  },
);
