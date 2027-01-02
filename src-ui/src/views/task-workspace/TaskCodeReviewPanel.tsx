import type {
  TaskCodeReviewEntry,
  TaskCodeReviewRequest,
} from '@kontourai/station-contracts/task-review';
import {
  useRequestTaskCodeReviewMutation,
  type useTaskCodeReviewQuery,
} from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Field, Textarea } from '@kontourai/ui/react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { ChoiceMenu } from '../../components/ChoiceMenu';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { AgentGlyph, BranchGlyph } from '../../components/icons/Glyph';
import { reviewRequirementsMessage } from '../../components/review/reviewEvidenceCopy';
import { StatusSummary } from '../../components/StatusSummary';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useBackgroundStatusReconciliation } from '../../hooks/useBackgroundStatusReconciliation';
import { errorText } from '../../utils/errorText';
import { absoluteTime, messageTime } from '../../utils/relativeTime';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { TaskAcceptance } from './TaskAcceptance';
import '../../components/detail-layout.css';
import './TaskCodeReviewPanel.css';

const stateLabels = {
  running: WORK_STATUS_WORDS.working,
  completed: 'Review details unavailable',
  rejected: 'Request rejected',
  indeterminate: 'Outcome unknown',
  'not-verified': 'Not verified',
};

export function TaskCodeReviewPanel({
  authority,
  projectId,
  taskId,
  taskCreatedAt,
  query,
}: {
  authority: ApiRequestScope & { draftRecoveryKey?: string };
  projectId: string;
  taskId: string;
  taskCreatedAt: string;
  query: ReturnType<typeof useTaskCodeReviewQuery>;
}) {
  const { navigate } = useNavigationActions();
  const mutation = useRequestTaskCodeReviewMutation(
    authority,
    projectId,
    taskId,
    taskCreatedAt,
  );
  const [details, setDetails] = useState(false);
  const [mode, setMode] = useState<'check' | 'general'>();
  const [reviewer, setReviewer] = useState('');
  const [base, setBase] = useState<string | null>(null);
  const recoveryKey = JSON.stringify([
    'task-code-review',
    authority.apiBase,
    authority.draftRecoveryKey ?? authority.authorityKey,
    projectId,
    taskId,
    taskCreatedAt,
  ]);
  const [operation, setOperation] = useState<TaskCodeReviewRequest | null>(
    () => {
      try {
        const saved = JSON.parse(sessionStorage.getItem(recoveryKey) ?? 'null');
        return saved?.projectId === projectId &&
          typeof saved.projectCreatedAt === 'string' &&
          saved.projectCreatedAt.length > 0 &&
          saved.taskCreatedAt === taskCreatedAt &&
          typeof saved.requestId === 'string' &&
          typeof saved.reviewerAgentSlug === 'string' &&
          /^[0-9a-f]{40}$/.test(saved.baseSha) &&
          /^[0-9a-f]{40}$/.test(saved.headSha)
          ? saved
          : null;
      } catch {
        return null;
      }
    },
  );
  const [recoveryError, setRecoveryError] = useState(false);
  const sending = useRef(false);
  const id = useId();
  const view = query.data;
  const tracked = operation
    ? view?.requests.find(
        (request) => request.requestId === operation.requestId,
      )
    : undefined;
  // The receipt can replace the trigger as the pending request settles.
  // Restore keyboard focus only after the matching receipt is in the DOM.
  const returnToCheck = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!returnToCheck.current) return;
    if (mode || query.error || returnToCheck.current !== operation?.requestId) {
      returnToCheck.current = null;
      return;
    }
    if (!tracked) return;
    returnToCheck.current = null;
    if (document.activeElement === document.body)
      document.getElementById(`${id}-check-trigger`)?.focus();
  }, [id, mode, operation?.requestId, query.error, tracked]);
  const refused =
    mutation.error instanceof StationHttpError &&
    (mutation.error.status === 400 ||
      (mutation.error.status === 409 &&
        mutation.error.code === 'review_request_conflict'));
  const uncertain = Boolean(
    view && operation && !mutation.isPending && !refused && !tracked,
  );
  const reviewReconcile = useBackgroundStatusReconciliation({
    active: uncertain,
    resetKey: operation?.requestId ?? '',
    initialDelayMs: 1_500,
    intervalsMs: [3_000, 6_000],
    check: async () => {
      const result = await query.refetch();
      return result.data?.requests.some(
        (request) => request.requestId === operation?.requestId,
      )
        ? 'settled'
        : 'pending';
    },
  });
  useEffect(() => {
    if (tracked) {
      try {
        sessionStorage.removeItem(recoveryKey);
      } catch {
        /* The confirmed server record owns recovery now. */
      }
    }
  }, [tracked, recoveryKey]);
  const refresh = (label: string) => (
    <Button
      size="sm"
      aria-label={label}
      onClick={() => void query.refetch()}
      pending={query.isFetching}
    >
      {label}
    </Button>
  );
  if (query.error)
    return (
      <ErrorState
        variant="compact"
        title="Code review unavailable"
        description={
          query.error instanceof StationHttpError &&
          (query.error.status === 401 || query.error.status === 403)
            ? 'Access to this Task changed. Reopen it to continue.'
            : query.error instanceof StationHttpError &&
                query.error.status === 404
              ? 'Update this Station or enable the Task review preview.'
              : 'Review data could not be read. Reload it to check the current status.'
        }
        action={refresh('Reload review data')}
      />
    );
  if (!view) return <SkeletonBlock label="Loading code review" />;
  const requestsWithoutReceipt = view.requests.filter(
    (entry) => !entry.receiptId,
  );
  const checkoutLabel =
    view.workspace.versionControl ??
    (view.workspace.branch === 'HEAD'
      ? 'Detached head'
      : view.workspace.branch);
  const selectedReviewer = reviewer || view.reviewers[0]?.slug || '';
  const selectedBase = base ?? view.workspace.baseSha ?? '';
  const blocked = !view.canRequest
    ? view.requestUnavailableReason === 'task-ended'
      ? 'This Task has ended. Its review history remains available.'
      : 'Your current access permits inspection but cannot start a review.'
    : !view.implementerAgentSlug
      ? 'Assign a lead agent to this Task before requesting review.'
      : !view.reviewers.length
        ? 'Configure a separate Codex agent to review this Task.'
        : view.workspace.state !== 'available' || !view.workspace.headSha
          ? 'The Task checkout must be available to request review.'
          : undefined;
  const invalidReview =
    selectedBase.trim().toLowerCase() === view.workspace.headSha ||
    !/^[a-f0-9]{40}$/i.test(selectedBase.trim()) ||
    !view.reviewers.some((agent) => agent.slug === selectedReviewer);
  const chooseScope =
    !uncertain && Boolean(view.requirements || view.requirementsUnavailable);
  const reviewerPicker = (
    <ChoiceMenu
      appearance="action"
      label="Independent reviewer"
      icon={<AgentGlyph />}
      value={
        uncertain && operation ? operation.reviewerAgentSlug : selectedReviewer
      }
      onChange={setReviewer}
      disabled={uncertain || mutation.isPending}
      options={view.reviewers.map((agent) => ({
        id: agent.slug,
        label: agent.name,
      }))}
    />
  );
  function toggleMode(next: 'check' | 'general') {
    setMode(mode === next ? undefined : next);
    if (mode !== next) void query.refetch();
  }
  async function requestReview(check?: TaskCodeReviewRequest['check']) {
    if (sending.current || !view?.workspace.headSha) return;
    const request: TaskCodeReviewRequest =
      uncertain && operation
        ? operation
        : {
            ...(check ? { check } : {}),
            requestId: randomCorrelationId(),
            projectId,
            projectCreatedAt: view.projectCreatedAt,
            taskCreatedAt,
            baseSha: selectedBase.trim().toLowerCase(),
            headSha: view.workspace.headSha,
            reviewerAgentSlug: selectedReviewer,
          };
    try {
      sessionStorage.setItem(recoveryKey, JSON.stringify(request));
      setRecoveryError(false);
    } catch {
      setRecoveryError(true);
      return;
    }
    const form = check && document.getElementById(`${id}-check`);
    const restoreFocus = form?.contains(document.activeElement);
    sending.current = true;
    setOperation(request);
    try {
      const result = await mutation.mutateAsync(request);
      // A later response must not close a form the person reopened.
      if (form?.isConnected && result?.state === 'completed') {
        if (
          restoreFocus &&
          (document.activeElement === document.body ||
            form.contains(document.activeElement))
        ) {
          returnToCheck.current = request.requestId;
        }
        setMode(undefined);
      }
    } catch (error) {
      if (
        error instanceof StationHttpError &&
        (error.status === 400 ||
          (error.status === 409 && error.code === 'review_request_conflict'))
      ) {
        try {
          sessionStorage.removeItem(recoveryKey);
        } catch {
          /* Retain a conservative recovery marker when storage is unavailable. */
        }
        setOperation(null);
      }
    } finally {
      sending.current = false;
    }
  }
  return (
    <section
      className="task-code-review task-workspace__section content-stack detail-controls"
      aria-labelledby={`${id}-title`}
    >
      <div className="detail-heading">
        <h3 id={`${id}-title`}>Code review</h3>
      </div>
      <DisclosureToggle
        aria-label="Checkout and comparison"
        expanded={details}
        onToggle={() => {
          setDetails(!details);
          if (!details) void query.refetch();
        }}
        controls={`${id}-details`}
      >
        <span className="task-code-review__checkout">
          <span>
            {view.workspace.kind === 'task-worktree'
              ? 'Task worktree'
              : view.workspace.kind === 'project-checkout'
                ? 'Project checkout'
                : 'Checkout unknown'}
          </span>
          {checkoutLabel && (
            <span className="detail-meta">
              {!view.workspace.versionControl && <BranchGlyph />}
              {checkoutLabel}
            </span>
          )}
        </span>
      </DisclosureToggle>
      {view.workspace.state === 'unavailable' && <p>Checkout unavailable</p>}
      {Boolean(view.workspace.writers?.length) && (
        <div>
          <p>
            Active chats working in this folder (up to five). Coordinate edits
            in these chats or wait for their work to finish.
          </p>
          <ul>
            {view.workspace.writers?.map((writer) => (
              <li key={writer.conversationId}>
                <Button
                  onClick={() =>
                    navigate('/', { chat: writer.conversationId, dock: 'open' })
                  }
                >
                  {writer.title}
                  {view.workspace.writers?.some(
                    (other) =>
                      other.conversationId !== writer.conversationId &&
                      other.title === writer.title,
                  ) && ` · ${writer.conversationId.slice(-8)}`}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {view.workspace.dirty && (
        <p className="task-code-review__note">
          Uncommitted changes are outside this review.
        </p>
      )}
      {details && (
        <div id={`${id}-details`} className="task-code-review__details">
          <dl>
            <div>
              <dt>Checked</dt>
              <dd title={absoluteTime(query.dataUpdatedAt)}>
                {messageTime(query.dataUpdatedAt, Date.now())}
              </dd>
            </div>
            <div>
              <dt>Path</dt>
              <dd>{view.workspace.path ?? 'Unavailable'}</dd>
            </div>
            {!checkoutLabel && (
              <div>
                <dt>Branch</dt>
                <dd>Unavailable</dd>
              </div>
            )}
            <div>
              <dt>Head commit</dt>
              <dd>
                {view.workspace.headSha ? (
                  <code>{view.workspace.headSha}</code>
                ) : (
                  'Unavailable'
                )}
              </dd>
            </div>
          </dl>
          <Field label="Base commit" htmlFor={`${id}-base`}>
            <Textarea
              rows={2}
              autoCapitalize="none"
              className="task-code-review__base"
              id={`${id}-base`}
              value={selectedBase}
              onChange={(event) =>
                setBase(event.target.value.replace(/[\r\n]/g, ''))
              }
              placeholder="Full commit SHA"
              spellCheck={false}
              disabled={uncertain || mutation.isPending}
            />
          </Field>
        </div>
      )}
      {blocked ? (
        <Empty
          variant="compact"
          label="Review cannot start"
          description={blocked}
          action={
            view.canRequest &&
            view.implementerAgentSlug &&
            !view.reviewers.length ? (
              <Button size="sm" onClick={() => navigate('/agents')}>
                Open Agents
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="task-code-review__request">
          {chooseScope && (
            <>
              <DisclosureToggle
                id={`${id}-check-trigger`}
                expanded={mode === 'check'}
                controls={`${id}-check`}
                onToggle={() => toggleMode('check')}
              >
                Check requirements
              </DisclosureToggle>
              {mode === 'check' && (
                <div id={`${id}-check`} className="task-code-review__request">
                  <TaskAcceptance
                    key={JSON.stringify([
                      view.requirements?.revision,
                      view.workspace.headSha,
                    ])}
                    view={view}
                    reviewer={reviewerPicker}
                    disabled={invalidReview || query.isFetching}
                    pending={mutation.isPending}
                    onRun={(check) => void requestReview(check)}
                  />
                </div>
              )}
              <DisclosureToggle
                expanded={mode === 'general'}
                controls={`${id}-general`}
                onToggle={() => toggleMode('general')}
              >
                General code review
              </DisclosureToggle>
            </>
          )}
          {(!chooseScope || mode === 'general') && (
            <div id={`${id}-general`} className="task-code-review__request">
              <div className="task-code-review__controls">
                {reviewerPicker}
                <ActionRow
                  overflowLabel="More review request actions"
                  primary={
                    <Button
                      onClick={() => void requestReview()}
                      pending={mutation.isPending}
                      pendingLabel="Requesting review…"
                      disabled={
                        !uncertain && (invalidReview || query.isFetching)
                      }
                    >
                      {uncertain ? 'Retry request' : 'Request review'}
                    </Button>
                  }
                />
              </div>
              <p className="task-code-review__note">
                {uncertain
                  ? 'Same request and commits.'
                  : 'Committed changes only.'}{' '}
                Charges may apply.
              </p>
            </div>
          )}
          {(!selectedBase ||
            selectedBase.trim().toLowerCase() === view.workspace.headSha) && (
            <p>Expand the checkout to choose an earlier base commit.</p>
          )}
        </div>
      )}
      {recoveryError && (
        <ErrorState
          variant="compact"
          title="Request recovery could not be saved"
          description="Allow browser storage before requesting review."
          action={refresh('Check status')}
        />
      )}
      {uncertain && !reviewReconcile.exhausted && (
        <p role="status">Confirming review request…</p>
      )}
      {((uncertain && reviewReconcile.exhausted) ||
        (mutation.isError && !tracked && !uncertain)) && (
        <ErrorState
          variant="compact"
          title={
            uncertain ? 'Request outcome unknown' : 'Request could not complete'
          }
          description={
            uncertain
              ? 'Check delivery or retry the original request.'
              : errorText(mutation.error)
          }
          action={refresh('Check request')}
        />
      )}
      {mutation.isPending && (
        <p role="status">
          Review requested. Waiting for the provider response…
        </p>
      )}
      {view.requestsUnavailable && (
        <ErrorState
          variant="compact"
          title="Some review history is unavailable"
          description="Some review records could not be read."
          action={refresh('Retry history')}
        />
      )}
      {requestsWithoutReceipt.length > 0 && (
        <div className="task-code-review__history">
          {requestsWithoutReceipt.map((entry) => (
            <ReviewEntry key={entry.requestId} entry={entry} />
          ))}
        </div>
      )}
      {view.omittedRequests > 0 && (
        <p className="task-code-review__note">
          {view.omittedRequests} older requests are not shown.
        </p>
      )}
    </section>
  );
}

function ReviewEntry({ entry }: { entry: TaskCodeReviewEntry }) {
  const requirements = reviewRequirementsMessage(entry.requirementsFreshness);
  return (
    <article className="task-code-review__entry">
      <StatusSummary
        title="Code review"
        badge={{
          label: stateLabels[entry.state],
          tone: entry.state === 'running' ? 'active' : 'caution',
        }}
      />
      <p className="task-code-review__note">
        Requested {new Date(entry.startedAt).toLocaleString()}
      </p>
      {requirements && <p>{requirements}</p>}
      {entry.failureReason && <p>{entry.failureReason}</p>}
    </article>
  );
}
