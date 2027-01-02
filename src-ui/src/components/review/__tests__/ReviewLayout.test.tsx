/**
 * @vitest-environment jsdom
 *
 * #2065 (D4): the `review` layout kind is the project-scoped successor to the
 * retired global `/review-queue`. These tests prove the home of every action
 * the mapping on the issue assigns to this layout, and the one property the
 * global queue could not have: everything here belongs to the layout's owner.
 */

import type { ProposedChange } from '@kontourai/station-contracts/proposed-change';
import type {
  IndependentReviewReceipt,
  ReviewEvidenceUnavailableProject,
} from '@kontourai/station-contracts/review-evidence';
import type {
  SurveyFlowReviewItemVM,
  SurveyFlowReviewUnavailableReason,
} from '@kontourai/station-sdk';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const approve = vi.fn();
const reject = vi.fn();
const bulkReject = vi.fn();
const runReview = vi.fn();
let changes: ProposedChange[] = [];
let surveyReviews: SurveyFlowReviewItemVM[] = [];
let reviewReceipts: IndependentReviewReceipt[] = [];
let unavailableReviewProjects: ReviewEvidenceUnavailableProject[] = [];
let unavailableSurveyProjects: Array<{
  projectSlug: string;
  reason: SurveyFlowReviewUnavailableReason;
}> = [];
let proposedChangesErrored = false;
/** A failed refresh keeps the rows already held, unlike a failed first read. */
let proposedChangesRefreshFailed = false;
let proposedChangesFetchStatus: 'idle' | 'fetching' = 'idle';
let singleDecisionPending = false;
let bulkDecisionPending = false;
const refetchChanges = vi.fn();
let agentsFailed = false;
const retryAgents = vi.fn();

vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'ui-scope-test-authority',
    isCurrent: () => true,
  }),
}));

vi.mock('@kontourai/station-sdk', () => ({
  useAgentsQuery: () => ({
    data: agentsFailed
      ? undefined
      : [
          { slug: 'station', name: 'Station' },
          { slug: 'sol', name: 'Sol', available: false },
          { slug: 'security', name: 'Security' },
        ],
    isLoading: false,
    isSuccess: !agentsFailed,
    isError: agentsFailed,
    isFetching: false,
    refetch: retryAgents,
  }),
  useApproveProposedChangeMutation: () => ({
    isPending: singleDecisionPending,
    mutateAsync: async (...args: unknown[]) => approve(...args),
  }),
  useBulkRejectProposedChangesMutation: () => ({
    isPending: bulkDecisionPending,
    mutateAsync: async (...args: unknown[]) => bulkReject(...args),
  }),
  useProjectsQuery: () => ({
    data: [
      { slug: 'project-a', name: 'Project A' },
      { slug: 'project-b', name: 'Project B' },
    ],
    isLoading: false,
  }),
  useProposedChangesQuery: () => ({
    data: proposedChangesErrored ? [] : changes,
    isLoading: false,
    isError: proposedChangesErrored || proposedChangesRefreshFailed,
    fetchStatus: proposedChangesFetchStatus,
    refetch: refetchChanges,
  }),
  useRejectProposedChangeMutation: () => ({
    isPending: false,
    mutateAsync: async (...args: unknown[]) => reject(...args),
  }),
  useReviewEvidenceQuery: () => ({
    data: {
      receipts: reviewReceipts,
      unavailableProjects: unavailableReviewProjects,
    },
    isLoading: false,
  }),
  useRunIndependentReviewMutation: () => ({
    isError: false,
    isPending: false,
    mutate: runReview,
  }),
  useSurveyFlowReviewsQuery: () => ({
    data: {
      items: surveyReviews,
      unavailableProjects: unavailableSurveyProjects,
    },
    isLoading: false,
  }),
}));

import { NavigationProvider } from '../../../contexts/NavigationContext';
import { mountedDecisionSurfaces } from '../../../lib/custom-appearance/decision-surfaces';
import { ReviewLayout } from '../ReviewLayout';

function layout(projectSlug = 'project-a') {
  return (
    <NavigationProvider>
      <ReviewLayout projectSlug={projectSlug} layoutSlug="review" config={{}} />
    </NavigationProvider>
  );
}

function renderLayout(projectSlug?: string) {
  return render(layout(projectSlug));
}

function expectDecisionsHeld(held: boolean) {
  expect(detailButton('Approve').disabled).toBe(held);
  expect(detailButton('Reject').disabled).toBe(held);
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Reject all' })
      .disabled,
  ).toBe(held);
}

function openBulk() {
  fireEvent.click(screen.getByRole('button', { name: 'Reject all' }));
  return screen.getByRole('alertdialog');
}

function confirmButton(dialog: HTMLElement) {
  return within(dialog).getByRole<HTMLButtonElement>('button', {
    name: 'Reject all',
  });
}

function detailButton(name: 'Approve' | 'Reject') {
  return within(
    screen.getByTestId('review-queue-detail'),
  ).getByRole<HTMLButtonElement>('button', { name });
}

function makeChange(overrides: Partial<ProposedChange> = {}): ProposedChange {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    id: 'change-1',
    sessionId: 'session-1',
    projectId: 'project-a',
    path: 'src/index.ts',
    changeType: 'modify',
    contentKind: 'code',
    baseSnapshot: { content: 'const value = 1;' },
    proposedSnapshot: { content: 'const value = 2;' },
    createdAt: now,
    updatedAt: now,
    sourceRuntime: 'codex',
    status: 'pending',
    decisions: [],
    ...overrides,
  };
}

function makeSurveyReview(
  overrides: Partial<SurveyFlowReviewItemVM> = {},
): SurveyFlowReviewItemVM {
  return {
    reviewSessionRef: 'review-session-1',
    projectSlug: 'project-a',
    projectionSource: 'flow:gate',
    workflowSubjectRef: 'run-1#gate-review',
    sessionName: 'Gate review for run-1',
    updatedAt: '2026-01-01T00:00:00.000Z',
    pendingDecisions: 2,
    summary: {
      accepted: 0,
      keptCurrent: 0,
      rejected: 0,
      escalated: 2,
      unresolved: 0,
    },
    items: [
      {
        target: 'claim-1',
        targetLabel: 'Claim 1',
        statusLabel: 'Escalated',
        traceRefs: [],
        candidates: [
          {
            roleLabel: 'Proposed',
            valueLabel: 'value',
            valueText: 'two',
            sourceLabel: 'source',
            sourceText: 'extraction',
            traceRefs: [],
          },
        ],
      },
    ],
    ...overrides,
  } as SurveyFlowReviewItemVM;
}

function makeReceipt(
  overrides: Partial<IndependentReviewReceipt> = {},
): IndependentReviewReceipt {
  const finding = {
    findingId: 'f'.repeat(64),
    reviewerId: 'sol-1',
    lensId: 'failure-totality',
    location: { file: 'src/module.ts', line: 42 },
    scenario: {
      stateOrInput: 'the write commits and an observer throws',
      wrongOutcome: 'the caller is invited to retry the committed effect',
    },
    severity: 'high' as const,
    confidence: 'high' as const,
    basis: 'reasoned-from-code' as const,
    summary: 'Observer fault overturns committed truth.',
  };
  return {
    schemaVersion: 1,
    receiptId: 'a'.repeat(64),
    requestId: 'request-1',
    mode: 'initial',
    target: {
      kind: 'git-range',
      projectSlug: 'project-a',
      baseRevision: 'origin/main',
      headRevision: 'HEAD',
      repositoryId: 'github.com/kontourai/station',
      baseSha: '1'.repeat(40),
      headSha: '2'.repeat(40),
      diffSha256: '3'.repeat(64),
    },
    requestedBy: { actorId: 'user:operator' },
    implementer: { actorId: 'agent:terra' },
    startedAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:01:00.000Z',
    executions: [
      {
        reviewerId: 'sol-1',
        executorAgentSlug: 'reviewer-agent',
        actor: { actorId: 'agent:sol' },
        lens: {
          id: 'failure-totality',
          instructions: 'Review exact outcomes.',
        },
        status: 'completed',
        startedAt: '2026-01-01T00:00:00.000Z',
        completedAt: '2026-01-01T00:01:00.000Z',
        findings: [finding],
        deltaAssessments: [],
      },
    ],
    findings: [finding],
    deltaAssessments: [],
    interpretation: {
      kind: 'review-findings',
      decision: 'input-only',
      gateVerdict: null,
    },
    ...overrides,
  } as IndependentReviewReceipt;
}

describe('the review layout kind', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/projects/project-a/layouts/review');
    approve.mockReset();
    reject.mockReset();
    bulkReject.mockReset().mockReturnValue([]);
    runReview.mockReset();
    changes = [makeChange()];
    surveyReviews = [makeSurveyReview()];
    reviewReceipts = [makeReceipt()];
    unavailableReviewProjects = [];
    unavailableSurveyProjects = [];
    proposedChangesErrored = false;
    proposedChangesRefreshFailed = false;
    proposedChangesFetchStatus = 'idle';
    singleDecisionPending = false;
    bulkDecisionPending = false;
    agentsFailed = false;
    retryAgents.mockReset();
    // React Query marks the read as fetching before `refetch()` returns.
    refetchChanges.mockReset().mockImplementation(() => {
      proposedChangesFetchStatus = 'fetching';
    });
    vi.restoreAllMocks();
    vi.stubGlobal('matchMedia', () => ({
      addEventListener: vi.fn(),
      matches: false,
      removeEventListener: vi.fn(),
    }));
  });

  /**
   * The property the global queue could not have. Every source Station exposes
   * is a cross-project aggregate, so a layout that did not narrow them would
   * render another Project's pending work under this Project's name — and a
   * bulk decision here would then apply to it.
   */
  test('shows only the owning Project’s work, from three cross-project sources', () => {
    changes = [
      makeChange(),
      makeChange({
        id: 'change-other',
        projectId: 'project-b',
        path: 'other/file.ts',
      }),
    ];
    surveyReviews = [
      makeSurveyReview(),
      makeSurveyReview({
        reviewSessionRef: 'review-session-other',
        projectSlug: 'project-b',
        sessionName: 'Gate review for another project',
      }),
    ];
    reviewReceipts = [
      makeReceipt(),
      makeReceipt({
        receiptId: 'b'.repeat(64),
        target: { ...makeReceipt().target, projectSlug: 'project-b' },
      }),
    ];

    renderLayout('project-a');

    expect(screen.getByText('src/index.ts')).toBeTruthy();
    expect(screen.getByText('Gate review for run-1')).toBeTruthy();
    expect(screen.queryByText('other/file.ts')).toBeNull();
    expect(screen.queryByText('Gate review for another project')).toBeNull();
    // One receipt row, not two: both receipts render the same headline, so a
    // name assertion could not tell one Project's from the other's.
    expect(screen.getAllByText('1 independent finding')).toHaveLength(1);
  });

  /**
   * The paused Survey gate's workbench content — the item, its status and its
   * candidate set. The attention inbox carries the count and the link only, so
   * this is the only place a gate decision can be informed.
   */
  test('opens the exact paused gate session a ?review= deep link names', () => {
    window.history.replaceState(
      {},
      '',
      '/projects/project-a/layouts/review?review=review-session-1',
    );

    renderLayout();

    const detail = screen.getByTestId('survey-flow-review-detail');
    expect(within(detail).getByText('Gate review for run-1')).toBeTruthy();
    expect(within(detail).getByText('run-1#gate-review')).toBeTruthy();
    expect(within(detail).getByText('2 awaiting a decision')).toBeTruthy();
    expect(within(detail).getByText('Claim 1')).toBeTruthy();
    expect(within(detail).getByText('Proposed: two · extraction')).toBeTruthy();
  });

  /** The before/after snapshots, and the two single-change decision controls. */
  test('opens a ?change= deep link on its snapshots and decides it', async () => {
    window.history.replaceState(
      {},
      '',
      '/projects/project-a/layouts/review?change=change-1',
    );

    renderLayout();

    const detail = screen.getByTestId('review-queue-detail');
    // Which lines are marked is drawn: see file-comparison.browser.test.
    await waitFor(() =>
      expect(detail.querySelector('.diff-stat')?.textContent).toBe(
        '+1 −1 lines',
      ),
    );

    // Custom CSS is held off while this decision is on screen.
    expect(mountedDecisionSurfaces()).toContain('proposed-change');
    fireEvent.click(within(detail).getByRole('button', { name: 'Approve' }));
    // The recorded reason names the surface that decided, the same way the
    // inbox's own test pins "from notifications" — two surfaces, one payload
    // builder, distinguishable in the audit record.
    expect(approve).toHaveBeenCalledWith({
      id: 'change-1',
      decision: { reason: 'Approved from review layout' },
    });
    expect(reject).not.toHaveBeenCalled();
  });

  test('opens a ?receipt= deep link on that receipt’s findings', () => {
    window.history.replaceState(
      {},
      '',
      `/projects/project-a/layouts/review?receipt=${'a'.repeat(64)}`,
    );

    renderLayout();

    expect(
      screen.getByText('Observer fault overturns committed truth.'),
    ).toBeTruthy();
  });

  /**
   * A stale link must not open a different item. The queue this replaces had
   * the same rule; keeping it is what makes "opens the exact one" above a
   * property rather than a coincidence of the fixture.
   */
  test('refuses to substitute a different item for a stale deep link', () => {
    window.history.replaceState(
      {},
      '',
      '/projects/project-a/layouts/review?change=change-decided',
    );

    renderLayout();

    const notice = screen.getByRole('status');
    expect(notice.textContent).toBe('That review is no longer waiting.');
    // The first row of the list, not a line above it or over the page.
    const list = notice.closest('.split-pane__list')!;
    expect(list.firstElementChild).toBe(notice);
    expect(within(list as HTMLElement).getByText('src/index.ts')).toBeTruthy();
    expect(screen.queryByTestId('review-queue-detail')).toBeNull();
  });

  test('an empty list says in its own row that the linked review is gone', () => {
    changes = [];
    surveyReviews = [];
    reviewReceipts = [];
    window.history.replaceState(
      {},
      '',
      '/projects/project-a/layouts/review?change=change-decided',
    );
    renderLayout();
    expect(
      screen.getAllByText('That review is no longer waiting.'),
    ).toHaveLength(1);
    expect(screen.getByText('Nothing else to review.')).toBeTruthy();
    expect(screen.queryByText('Nothing to review')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  });

  test.each([
    ['picks a review', () => fireEvent.click(screen.getByText('src/index.ts'))],
    [
      'searches',
      () =>
        fireEvent.change(screen.getByPlaceholderText('Search reviews…'), {
          target: { value: 'index' },
        }),
    ],
    [
      'closes it',
      () => fireEvent.click(screen.getByRole('button', { name: 'Close' })),
    ],
  ])(
    'the notice about a gone review leaves when the person %s',
    (_case, act) => {
      window.history.replaceState(
        {},
        '',
        '/projects/project-a/layouts/review?change=change-decided',
      );
      renderLayout();
      expect(
        screen.getByText('That review is no longer waiting.'),
      ).toBeTruthy();
      act();
      expect(
        screen.queryByText('That review is no longer waiting.'),
      ).toBeNull();
    },
  );

  /** Unread is not decided: the source notice is the only thing Station knows. */
  test.each([
    {
      link: `receipt=${'b'.repeat(64)}`,
      notice: 'Independent review evidence is unavailable',
    },
    {
      link: 'review=review-session-gone',
      notice: 'Flow reviews are unavailable',
    },
  ])('does not call a link decided while $notice', ({ link, notice }) => {
    unavailableReviewProjects = [
      { projectSlug: 'project-a', reason: 'receipts-unreadable' },
    ];
    unavailableSurveyProjects = [
      { projectSlug: 'project-a', reason: 'workspace-unreadable' },
    ];
    window.history.replaceState(
      {},
      '',
      `/projects/project-a/layouts/review?${link}`,
    );

    renderLayout();

    expect(screen.queryByText('That review is no longer waiting.')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain(notice);
    expect(screen.getByText('Select an item')).toBeTruthy();
  });

  /** Rejecting is narrowed to this Project's pending ids. */
  test('bulk rejection applies to the owning Project’s pending changes only', async () => {
    changes = [
      makeChange(),
      makeChange({ id: 'change-2', path: 'src/two.ts' }),
      makeChange({ id: 'change-other', projectId: 'project-b' }),
    ];

    renderLayout('project-a');

    fireEvent.click(confirmButton(openBulk()));

    expect(bulkReject).toHaveBeenCalledWith(
      expect.objectContaining({ ids: ['change-1', 'change-2'] }),
    );
    expect(approve).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  describe('approving one change after another', () => {
    const files = ['one', 'two', 'three'];
    const openAt = (name: string) => {
      changes = files.map((file) =>
        makeChange({ id: `change-${file}`, path: `src/${file}.ts` }),
      );
      window.history.replaceState(
        {},
        '',
        `/projects/project-a/layouts/review?change=change-${name}`,
      );
      return renderLayout();
    };
    const shown = () =>
      within(screen.getByTestId('review-queue-detail')).getByRole('heading')
        .textContent;
    /** The write answers, and the list has been read again without the change. */
    const decide = async (
      view: ReturnType<typeof renderLayout>,
      action: 'Approve' | 'Reject',
      id: string,
    ) => {
      fireEvent.click(detailButton(action));
      await act(async () => {});
      changes = changes.filter((change) => change.id !== id);
      view.rerender(layout());
    };

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    test('offers no way to approve several at once', () => {
      openAt('one');
      expect(screen.queryByRole('button', { name: /approve all/i })).toBeNull();
      expect(screen.getAllByRole('button', { name: /approve/i })).toHaveLength(
        1,
      );
    });

    test.each(['Approve', 'Reject'] as const)(
      'opens the next waiting change after %s, read from its top',
      async (action) => {
        const view = openAt('two');
        await decide(view, action, 'change-two');
        expect(shown()).toBe('src/three.ts');
        expect(document.activeElement).toBe(
          screen.getByTestId('review-queue-detail'),
        );
        await act(async () => vi.advanceTimersByTime(700));
        // After the last one, those before it still wait.
        await decide(view, action, 'change-three');
        expect(shown()).toBe('src/one.ts');
        await act(async () => vi.advanceTimersByTime(700));
        await decide(view, action, 'change-one');
        expect(screen.queryByTestId('review-queue-detail')).toBeNull();
        expect(
          screen.queryByText('That review is no longer waiting.'),
        ).toBeNull();
      },
    );

    test('a double press does not decide the change that opened under it', async () => {
      const view = openAt('one');
      await decide(view, 'Approve', 'change-one');
      expect(shown()).toBe('src/two.ts');
      expect(detailButton('Approve').disabled).toBe(true);
      expect(detailButton('Reject').disabled).toBe(true);
      fireEvent.click(detailButton('Approve'));
      expect(approve).toHaveBeenCalledTimes(1);

      await act(async () => vi.advanceTimersByTime(700));
      fireEvent.click(detailButton('Approve'));
      expect(approve).toHaveBeenCalledTimes(2);
      expect(approve.mock.lastCall?.[0]).toMatchObject({ id: 'change-two' });
      await act(async () => {});
    });

    test('leaves the reader on the change they opened meanwhile', async () => {
      let answer = () => {};
      approve.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          answer = resolve;
        }),
      );
      openAt('one');
      fireEvent.click(detailButton('Approve'));
      fireEvent.click(screen.getByText('src/three.ts'));
      await act(async () => answer());
      expect(shown()).toBe('src/three.ts');
    });

    test('stays on the change when the decision is not confirmed', async () => {
      approve.mockRejectedValueOnce(new Error('socket hang up'));
      openAt('one');
      fireEvent.click(detailButton('Approve'));
      await act(async () => {});
      expect(shown()).toBe('src/one.ts');
      expect(screen.getByText('Approval not confirmed')).toBeTruthy();
    });
  });

  /**
   * A confirmation covers the changes it was opened for. The list can refresh
   * behind the dialog, and an equal count hides that from the reader.
   */
  test.each([
    {
      name: 'a same-count replacement',
      next: ['change-1', 'change-3'],
    },
    {
      name: 'a same-count replacement of every change',
      next: ['change-3', 'change-4'],
    },
    {
      name: 'a new arrival',
      next: ['change-1', 'change-2', 'change-3'],
    },
  ])(
    'bulk rejection is refused after $name until it is confirmed again',
    async ({ next }) => {
      changes = ['change-1', 'change-2'].map((id) => makeChange({ id }));
      const view = renderLayout();
      const dialog = openBulk();

      changes = next.map((id) => makeChange({ id }));
      view.rerender(layout());

      fireEvent.click(confirmButton(dialog));
      expect(bulkReject).not.toHaveBeenCalled();
      expect(within(dialog).getByRole('alert').textContent).toContain(
        'The pending changes are different now.',
      );

      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      const reopened = openBulk();
      fireEvent.click(confirmButton(reopened));
      expect(bulkReject).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ ids: next }),
      );
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    },
  );

  test('a bulk confirmation does not follow the reader to another Project', () => {
    changes = [
      makeChange(),
      makeChange({ id: 'change-other', projectId: 'project-b' }),
    ];
    const view = renderLayout('project-a');
    openBulk();

    view.rerender(layout('project-b'));

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(bulkReject).not.toHaveBeenCalled();
  });

  test('a bulk confirmation counts the changes a search is hiding', async () => {
    changes = [
      makeChange(),
      makeChange({ id: 'change-2', path: 'src/two.ts' }),
    ];
    renderLayout();
    fireEvent.change(screen.getByPlaceholderText('Search reviews…'), {
      target: { value: 'two' },
    });
    expect(screen.queryByText('src/index.ts')).toBeNull();

    const dialog = openBulk();
    expect(dialog.textContent).toContain(
      '2 proposed changes pending in project-a? This includes 1 hidden by your search.',
    );
    fireEvent.click(confirmButton(dialog));
    expect(bulkReject).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ ids: ['change-1', 'change-2'] }),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  test('a failed refresh pauses every decision on the rows still shown', () => {
    window.history.replaceState(
      {},
      '',
      '/projects/project-a/layouts/review?change=change-1',
    );
    const view = renderLayout();
    const dialog = openBulk();

    proposedChangesRefreshFailed = true;
    view.rerender(layout());

    fireEvent.click(confirmButton(dialog));
    expect(bulkReject).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expectDecisionsHeld(true);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetchChanges).toHaveBeenCalledTimes(1);
  });

  test.each(['single', 'bulk'])(
    'a %s decision in flight holds back both kinds',
    (inFlight) => {
      singleDecisionPending = inFlight === 'single';
      bulkDecisionPending = inFlight === 'bulk';
      window.history.replaceState(
        {},
        '',
        '/projects/project-a/layouts/review?change=change-1',
      );

      renderLayout();

      expectDecisionsHeld(true);
    },
  );

  /** The write may have landed, so only a fresh read can offer it again. */
  test('a failed decision is offered again only after the list is read again', async () => {
    reject.mockRejectedValue(new Error('socket hang up'));
    window.history.replaceState(
      {},
      '',
      '/projects/project-a/layouts/review?change=change-1',
    );
    const view = renderLayout();

    fireEvent.click(detailButton('Reject'));

    expect(await screen.findByText('Rejection not confirmed')).toBeTruthy();
    expect(refetchChanges).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText('May still be pending: src/index.ts.'),
    ).toBeTruthy();
    expectDecisionsHeld(true);

    proposedChangesFetchStatus = 'idle';
    view.rerender(layout());
    expect(screen.getByText('Still pending: src/index.ts.')).toBeTruthy();
    expectDecisionsHeld(false);
    expect(reject).toHaveBeenCalledTimes(1);

    fireEvent.click(detailButton('Reject'));
    expect(reject).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Rejection not confirmed')).toBeNull();
    expect(await screen.findByText('Rejection not confirmed')).toBeTruthy();

    // This time the read shows that the write had landed.
    changes = [];
    proposedChangesFetchStatus = 'idle';
    view.rerender(layout());
    expect(screen.getByText('No longer pending: src/index.ts.')).toBeTruthy();
    expect(screen.queryByTestId('review-queue-detail')).toBeNull();
  });

  test('a late bulk failure is reported in the Project without reopening the dialog', async () => {
    let fail = (_error: Error) => {};
    bulkReject.mockReturnValueOnce(
      new Promise((_resolve, rejectWrite) => {
        fail = rejectWrite;
      }),
    );
    window.history.replaceState(
      {},
      '',
      '/projects/project-a/layouts/review?change=change-1',
    );
    const view = renderLayout();
    fireEvent.click(confirmButton(openBulk()));
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await act(async () => fail(new TypeError('Failed to fetch')));
    proposedChangesFetchStatus = 'idle';
    view.rerender(layout());

    expect(screen.queryByRole('alertdialog')).toBeNull();
    const notice = screen.getByRole('alert').textContent;
    expect(notice).toContain('Rejection not confirmed');
    expect(notice).toContain('Still pending: 1 proposed change.');
    expect(notice).toContain('Could not reach Station.');
    expect(screen.getByTestId('review-queue-detail')).toBeTruthy();
    expect(bulkReject).toHaveBeenCalledTimes(1);
  });

  test('a failure that arrives after leaving a Project is not shown in the next one', async () => {
    let fail = (_error: Error) => {};
    bulkReject.mockReturnValueOnce(
      new Promise((_resolve, rejectWrite) => {
        fail = rejectWrite;
      }),
    );
    changes = [
      makeChange(),
      makeChange({ id: 'change-other', projectId: 'project-b' }),
    ];
    const view = renderLayout('project-a');
    fireEvent.click(confirmButton(openBulk()));
    expect(bulkReject).toHaveBeenCalledTimes(1);

    view.rerender(layout('project-b'));
    await act(async () => fail(new Error('socket hang up')));
    // The list is still read again: every Project shares it.
    expect(refetchChanges).toHaveBeenCalledTimes(1);
    view.rerender(layout('project-b'));

    expect(screen.queryByText('Rejection not confirmed')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  /** The run action, with no project picker to contradict the layout's owner. */
  test('runs an independent review locked to the owning Project', () => {
    renderLayout('project-b');

    fireEvent.click(
      screen.getByRole('button', { name: 'Run independent review' }),
    );
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByLabelText('Project')).toBeNull();
    fireEvent.click(within(dialog).getByLabelText('Implementing agent'));
    const agents = within(
      screen.getByRole('dialog', { name: 'Implementing agent' }),
    );
    fireEvent.change(agents.getByLabelText('Filter agents'), {
      target: { value: 'sec' },
    });
    expect(agents.queryByRole('button', { name: /Sol/ })).toBeNull();
    fireEvent.click(agents.getByRole('button', { name: /Security/ }));
    expect(
      within(dialog)
        .getByLabelText('Implementing agent')
        .getAttribute('aria-label'),
    ).toBe('Implementing agent, Security');
    fireEvent.change(within(dialog).getByLabelText('Reviewer agent slugs'), {
      target: { value: 'sol' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Run review' }));

    expect(runReview).toHaveBeenCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({ projectSlug: 'project-b' }),
        implementerAgentSlug: 'security',
      }),
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  test('Back closes only the review form, which keeps what was typed', async () => {
    // The last test's dialog takes its own step back only after that test.
    await new Promise((settled) => setTimeout(settled, 50));
    // Without an item the address belongs to Tasks (`app-shell/routing.ts`).
    window.history.replaceState(
      {},
      '',
      '/projects/project-a/layouts/review?change=change-1',
    );
    changes = [
      makeChange(),
      makeChange({ id: 'change-2', path: 'src/two.ts' }),
    ];
    renderLayout();
    const shown = () =>
      within(screen.getByTestId('review-queue-detail')).getByRole('heading')
        .textContent;
    fireEvent.click(screen.getByText('src/two.ts'));
    expect(shown()).toBe('src/two.ts');
    const open = () =>
      fireEvent.click(
        screen.getByRole('button', { name: 'Run independent review' }),
      );
    open();
    fireEvent.change(screen.getByLabelText('Reviewer agent slugs'), {
      target: { value: 'sol' },
    });
    const address = window.location.href;
    window.history.back();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(window.location.href).toBe(address);
    // The address still names the first change; the reader had moved on.
    expect(shown()).toBe('src/two.ts');

    open();
    expect(
      screen.getByLabelText<HTMLInputElement>('Reviewer agent slugs').value,
    ).toBe('sol');
  });

  test('says the agent list failed to load and offers to try again', () => {
    agentsFailed = true;
    renderLayout();
    fireEvent.click(
      screen.getByRole('button', { name: 'Run independent review' }),
    );
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/Couldn't load agents/)).toBeTruthy();
    // The form still sends this value, so the field keeps showing it.
    expect(dialog.getByLabelText('Implementing agent').textContent).toBe(
      'station',
    );
    fireEvent.click(dialog.getByRole('button', { name: 'Retry' }));
    expect(retryAgents).toHaveBeenCalledTimes(1);
  });

  /** The form scrolls, so an error is only useful at the field that caused it. */
  test('a refused review request names and focuses the field to fix', () => {
    renderLayout();
    fireEvent.click(
      screen.getByRole('button', { name: 'Run independent review' }),
    );
    const dialog = within(screen.getByRole('dialog'));
    const refused = (label: string, message: string) => {
      fireEvent.click(dialog.getByRole('button', { name: 'Run review' }));
      const field = dialog.getByLabelText(label);
      expect(document.activeElement).toBe(field);
      expect(field.getAttribute('aria-invalid')).toBe('true');
      const error = document.getElementById(
        field.getAttribute('aria-describedby') ?? '',
      );
      expect(error?.textContent).toContain(message);
      return field;
    };

    const reviewers = refused(
      'Reviewer agent slugs',
      'Add at least one reviewer Agent.',
    );
    fireEvent.change(reviewers, { target: { value: 'sol, sol' } });
    expect(reviewers.getAttribute('aria-invalid')).toBeNull();
    expect(dialog.queryByText('Add at least one reviewer Agent.')).toBeNull();
    refused('Reviewer agent slugs', 'Use a distinct Agent for each reviewer.');
    fireEvent.change(reviewers, { target: { value: 'sol' } });
    fireEvent.click(dialog.getByLabelText('Mode'));
    fireEvent.click(
      screen.getByRole('menuitemradio', { name: 'Delta review' }),
    );
    const prior = refused('Prior review ID', 'Add the prior review ID.');
    fireEvent.change(prior, { target: { value: 'c'.repeat(64) } });
    refused('Finding IDs', 'Add the finding IDs to check again.');

    expect(runReview).not.toHaveBeenCalled();
  });

  /**
   * A failed fetch defaults its list to `[]`. Without the error gate this
   * surface would announce "Nothing to review" for a Project that has pending
   * decisions Station simply could not read.
   */
  test('a failed source is named instead of reading as an empty queue', () => {
    proposedChangesErrored = true;
    surveyReviews = [];
    reviewReceipts = [];

    renderLayout();

    expect(screen.queryByText('Nothing to review')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain(
      "Couldn't load: proposed changes",
    );
  });

  /**
   * A partial result is not a failed source — the source DID load. It gets its
   * own copy naming this Project's reason, because the remedy differs.
   */
  test('an unreadable Project is named with its reason while its siblings render', () => {
    unavailableSurveyProjects = [
      { projectSlug: 'project-a', reason: 'workspace-unreadable' },
      // project-b's failure belongs to project-b's layout, not this one.
      { projectSlug: 'project-b', reason: 'projection-failed' },
    ];

    renderLayout('project-a');

    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toContain('workspace path unreadable');
    expect(alert).not.toContain('review list could not be built');
    expect(screen.getByText('src/index.ts')).toBeTruthy();
  });
  /**
   * The run action lives in the header, not in the list, so a Project with
   * nothing recorded yet can still produce its first receipt.
   */
  test('offers the run action when every source is empty', () => {
    changes = [];
    surveyReviews = [];
    reviewReceipts = [];

    renderLayout();

    expect(screen.getByText('Nothing to review')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Run independent review' }),
    ).toBeTruthy();
  });

  /**
   * The review-evidence feed's own per-Project unavailability. A Project
   * Station could not read has receipts it cannot show; rendering that as
   * "Nothing to review" would be absence-as-success. Another Project's
   * unavailability belongs to that Project's layout.
   */
  test('a Project whose review evidence could not be read is named, not read as no receipts', () => {
    changes = [];
    surveyReviews = [];
    reviewReceipts = [];
    unavailableReviewProjects = [
      { projectSlug: 'project-a', reason: 'lock-unavailable' },
      { projectSlug: 'project-b', reason: 'receipts-unreadable' },
    ];

    renderLayout('project-a');

    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toContain(
      'Independent review evidence is unavailable for project-a',
    );
    expect(alert).toContain(
      'contended — another Station process or a long repair',
    );
    expect(alert).not.toContain('receipts unreadable');
    expect(screen.queryByText('Nothing to review')).toBeNull();
  });

  test('another Project’s review-evidence unavailability is not reported here', () => {
    changes = [];
    surveyReviews = [];
    reviewReceipts = [];
    unavailableReviewProjects = [
      { projectSlug: 'project-b', reason: 'receipts-unreadable' },
    ];

    renderLayout('project-a');

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Nothing to review')).toBeTruthy();
  });

  /**
   * No findings is only a clean review when every reviewer completed. A
   * receipt whose reviewer failed and recorded nothing is incomplete
   * evidence, and must not read as "no concrete findings".
   */
  test('a receipt with no findings is clean only when every reviewer completed', () => {
    const base = makeReceipt();
    const [execution] = base.executions;
    reviewReceipts = [
      makeReceipt({
        findings: [],
        executions: [
          { ...execution, findings: [] },
          {
            ...execution,
            reviewerId: 'security-1',
            actor: { actorId: 'agent:security' },
            status: 'failed',
            failureReason: 'reviewer exited',
            findings: [],
          },
        ],
      }),
      makeReceipt({
        receiptId: 'c'.repeat(64),
        findings: [],
        executions: [{ ...execution, findings: [] }],
      }),
    ];
    window.history.replaceState(
      {},
      '',
      `/projects/project-a/layouts/review?receipt=${'a'.repeat(64)}`,
    );

    const { unmount } = renderLayout();

    let detail = screen.getByTestId('independent-review-receipt-detail');
    expect(detail.textContent).toContain(
      "Not every reviewer finished, so no findings doesn't mean a clean review.",
    );
    expect(detail.textContent).not.toContain('All reviewers completed');
    unmount();

    window.history.replaceState(
      {},
      '',
      `/projects/project-a/layouts/review?receipt=${'c'.repeat(64)}`,
    );
    renderLayout();

    expect(
      screen.getByText('Unfinished review, 0 independent findings'),
    ).toBeTruthy();
    expect(screen.getByText('0 independent findings')).toBeTruthy();

    detail = screen.getByTestId('independent-review-receipt-detail');
    expect(detail.textContent).toContain(
      'All reviewers finished with no findings.',
    );
    expect(detail.textContent).not.toContain('Not every reviewer finished');
  });
});
