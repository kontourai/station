import {
  CLAUDE_WORKSPACE_RULES_TOOL,
  SESSION_ALL_GRANT_LABEL,
} from '@kontourai/station-shared/tool-request-preview';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  getApprovalAnswerVersion,
  readApprovalAnswerState,
  subscribeApprovalAnswers,
} from '../../hooks/orchestration/answerRequest';
import {
  isSettledRequest,
  rememberSettledRequest,
  useHeldDuringCatchUp,
} from '../../hooks/orchestration/heldDuringCatchUp';
import type { PendingApprovalRequest } from '../../hooks/orchestration/pendingRequestRows';
import { pendingRequestKind } from '../../hooks/orchestration/pendingRequestRows';
import { useIsMobile } from '../../hooks/useIsMobile';
import { relativeTimeFromIso } from '../../utils/relativeTime';
import { attentionWord } from '../../views/home/work-status';
import { ActionOverflowMenu } from '../ActionOverflowMenu';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import {
  useAutomationChatHeld,
  useOptionalConversationConnection,
} from '../conversation/ConversationConnectionContext';
import { Dialog } from '../Dialog';
import { ArrowDownGlyph } from '../icons/Glyph';
import { LazyAutomationChatMarker } from '../LazyAutomationChatMarker';
import { LazyBoundary } from '../LazyBoundary';
import {
  REVEAL_APPROVAL_EVENT,
  type RevealApprovalDetail,
  type RevealApprovalEventDetail,
} from '../status/approvalReveal';
import {
  ApprovalSheetContext,
  requiresIndividualApproval,
} from './ApprovalSheetContext';
import { RequestSheet } from './RequestSheet';
import { type ToolApprovalOutcome, ToolCallDisplay } from './ToolCallDisplay';
import './ApprovalReviewActions.css';

type SheetAction =
  | 'once'
  | 'trust'
  | 'trust-server'
  | 'trust-rule'
  | 'trust-all'
  | 'deny';

const MAX_REMEMBERED = 256;
const remember = (set: Set<string>, key: string) => {
  set.add(key);
  for (const old of [...set].slice(0, Math.max(0, set.size - MAX_REMEMBERED)))
    set.delete(old);
};

const dismissed = new Set<string>();
const identity = (request: PendingApprovalRequest) =>
  `${request.approvalThreadId}:${request.approvalId}:${request.approvalEventId}`;
const isToolApproval = (request: PendingApprovalRequest) =>
  pendingRequestKind(request) === 'approval' &&
  !request.inputRequest &&
  !request.inputRequestUrl;
const isReviewApproval = (request: PendingApprovalRequest) =>
  isToolApproval(request) && !requiresIndividualApproval(request);
const loadInputRequest = () =>
  import('./InputRequestRequest').then((module) => ({
    default: module.InputRequestRequest,
  }));

export function ApprovalSheetProvider({
  requests: openRequests,
  apiBase,
  reviewInPlace = false,
  conversationLabel,
  describeRequest,
  catchingUp: requestedHold = false,
  onApprove,
  onCheck,
  onSettledElsewhere,
  children,
}: {
  requests: readonly PendingApprovalRequest[];
  apiBase?: string;
  reviewInPlace?: boolean;
  conversationLabel?: string;
  describeRequest?: (
    request: PendingApprovalRequest,
  ) => { agent?: string; createdAt: string; title?: string } | undefined;
  /**
   * The event stream is replaying what this view missed. Requests opened and
   * resolved inside the replay would otherwise flash through the sheet and
   * its count, so the sheet holds what it last showed until the replay ends.
   */
  catchingUp?: boolean;
  onApprove(
    request: PendingApprovalRequest,
    action: SheetAction,
  ): Promise<ToolApprovalOutcome>;
  children: ReactNode;
  onCheck?: (
    request: PendingApprovalRequest,
  ) => Promise<'pending' | 'already-settled'>;
  /**
   * Station said a request this sheet still lists is no longer open: this
   * view missed its resolution, and may be missing the request that replaced
   * it. The caller catches the transcript up.
   */
  onSettledElsewhere?: (request: PendingApprovalRequest) => void;
}) {
  const mobile = useIsMobile();
  const automationChatHeld = useAutomationChatHeld();
  const target = useOptionalConversationConnection();
  const authorityKey = target?.requestScope?.authorityKey;
  useSyncExternalStore(
    subscribeApprovalAnswers,
    getApprovalAnswerVersion,
    getApprovalAnswerVersion,
  );
  const isAnswering = useCallback(
    (request: PendingApprovalRequest) =>
      apiBase !== undefined &&
      Boolean(
        request.approvalThreadId &&
          request.approvalId &&
          request.approvalEventId &&
          readApprovalAnswerState({
            apiBase,
            authorityKey,
            threadId: request.approvalThreadId,
            requestId: request.approvalId,
            requestEventId: request.approvalEventId,
          }),
      ),
    [apiBase, authorityKey],
  );
  const [selection, setSelection] = useState<{
    initial: Set<string>;
    selected: Set<string>;
  }>();
  const [open, setOpen] = useState(false);
  // Bumped whenever the module-wide settled set changes, so the filter reruns.
  const [settledVersion, setSettledVersion] = useState(0);
  const listed = useHeldDuringCatchUp(openRequests, requestedHold);
  const catchingUp = listed !== openRequests;
  // A request Station reports settled stays off the sheet and out of its
  // count even before this view's transcript sees its resolution. Kept on
  // screen with live buttons, it read as the request to answer while the one
  // actually blocking the turn was missing from the sheet.
  // biome-ignore lint/correctness/useExhaustiveDependencies: settledVersion re-reads the module-wide set.
  const requests = useMemo(
    () => listed.filter((request) => !isSettledRequest(request.approvalId)),
    [listed, settledVersion],
  );
  const settledElsewhere = useCallback(
    (request: PendingApprovalRequest, catchUp: boolean) => {
      rememberSettledRequest(request.approvalId);
      setSettledVersion((version) => version + 1);
      if (catchUp) onSettledElsewhere?.(request);
    },
    [onSettledElsewhere],
  );
  const [failedRequests, setFailedRequests] = useState<Set<string>>(
    () => new Set(),
  );
  const returnFocusTarget = useRef<HTMLElement | null>(null);
  const shouldAutoOpen =
    mobile &&
    !reviewInPlace &&
    !catchingUp &&
    requests.some((request) => !dismissed.has(identity(request)));
  useEffect(() => {
    if (shouldAutoOpen) setOpen(true);
  }, [shouldAutoOpen]);

  // Ask Station once about each request the open sheet lists. A transcript
  // that missed a resolution (a reconnect whose replay or history window did
  // not reach it) would otherwise keep the request, its count and the
  // session's "needs approval" state forever. `onCheck` catches the
  // transcript up on a settled answer itself.
  // Each opening checks afresh: a request confirmed open last time may have
  // been settled since.
  const checked = useRef(new Set<string>());
  useEffect(() => {
    if (!open) checked.current.clear();
  }, [open]);
  useEffect(() => {
    if (!open || catchingUp || !onCheck) return;
    for (const request of requests) {
      const key = identity(request);
      if (checked.current.has(key)) continue;
      checked.current.add(key);
      onCheck(request)
        .then((outcome) => {
          if (outcome === 'already-settled') settledElsewhere(request, false);
        })
        // Unknown stays listed: a failed check never hides a request. It is
        // not retried until the next opening (the key is cleared on close),
        // so a failing Station is not asked again on every render.
        .catch(() => undefined);
    }
  }, [open, catchingUp, requests, onCheck, settledElsewhere]);

  const openSheet = useCallback(() => {
    if (reviewInPlace) {
      const initial = requests.filter(isReviewApproval);
      const keys = new Set(initial.map(identity));
      const selected = new Set(
        initial.filter((request) => !isAnswering(request)).map(identity),
      );
      setSelection((current) => current ?? { initial: keys, selected });
    }
    setOpen(true);
  }, [isAnswering, requests, reviewInPlace]);

  const show = useCallback(
    (detail: RevealApprovalDetail) => {
      if (
        (!mobile && !reviewInPlace) ||
        !requests.some(
          (request) =>
            request.approvalId === detail.requestId &&
            (detail.threadId === undefined ||
              request.approvalThreadId === detail.threadId),
        )
      )
        return false;
      returnFocusTarget.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      openSheet();
      return true;
    },
    [mobile, openSheet, reviewInPlace, requests],
  );
  useEffect(() => {
    const reveal = (event: Event) => {
      const detail = (event as CustomEvent<RevealApprovalEventDetail>).detail;
      if (detail?.requestId && !detail.presentedInSheet && show(detail))
        detail.presentedInSheet = true;
    };
    window.addEventListener(REVEAL_APPROVAL_EVENT, reveal);
    return () => window.removeEventListener(REVEAL_APPROVAL_EVENT, reveal);
  }, [show]);
  const check = useCallback(
    (detail: RevealApprovalDetail) => {
      const request = requests.find(
        (candidate) =>
          candidate.approvalId === detail.requestId &&
          (detail.threadId === undefined ||
            candidate.approvalThreadId === detail.threadId),
      );
      if (!request || !onCheck)
        return Promise.reject(
          new Error('Open this conversation to check the request.'),
        );
      return onCheck(request).then((outcome) => {
        setFailedRequests((current) => {
          const next = new Set(current);
          next.delete(identity(request));
          return next;
        });
        // `onCheck` itself catches the transcript up on this outcome.
        if (outcome === 'already-settled') settledElsewhere(request, false);
        return outcome;
      });
    },
    [requests, onCheck, settledElsewhere],
  );
  const context = useMemo(() => {
    const approvals = requests.filter(isReviewApproval);
    const first = approvals[0];
    return {
      apiBase,
      insideSheet: false,
      show,
      check,
      ...(reviewInPlace && {
        review: {
          first: first?.approvalId
            ? {
                requestId: first.approvalId,
                threadId: first.approvalThreadId,
                requestEventId: first.approvalEventId,
              }
            : undefined,
          approvalCount: approvals.length,
          requiresIndividualApproval,
        },
      }),
    };
  }, [apiBase, show, check, requests, reviewInPlace]);
  const sheetContext = useMemo(
    () => ({ apiBase, insideSheet: true, show, check }),
    [apiBase, show, check],
  );
  const dismiss = () => {
    for (const request of requests) remember(dismissed, identity(request));
    setSelection(undefined);
    setOpen(false);
  };
  useEffect(() => {
    if (requests.length === 0) {
      setSelection(undefined);
      setOpen(false);
    }
  }, [requests.length]);
  const answer = async (
    request: PendingApprovalRequest,
    action: SheetAction,
  ) => {
    try {
      const outcome = await onApprove(request, action);
      setFailedRequests((current) => {
        const next = new Set(current);
        next.delete(identity(request));
        return next;
      });
      if (outcome === 'already-settled') settledElsewhere(request, true);
      return outcome;
    } catch (error) {
      setFailedRequests((current) => new Set([...current, identity(request)]));
      throw error;
    }
  };
  const bulkEligible = requests.filter(
    (request) =>
      isReviewApproval(request) &&
      !isAnswering(request) &&
      // Allowing a project's settings file outlives this chat: never in bulk.
      request.toolName !== CLAUDE_WORKSPACE_RULES_TOOL,
  );
  const selected = reviewInPlace
    ? bulkEligible.filter((request) =>
        selection?.selected.has(identity(request)),
      )
    : bulkEligible;
  const canAnswer =
    !target?.station ||
    (target.station.isCurrent() &&
      target.station.capabilities.approvalAnswer.state === 'allowed');
  const canGrant =
    canAnswer &&
    (!target?.station ||
      target.station.capabilities.approvalTrustTool.state === 'allowed');
  const canAllowOnce = (request: PendingApprovalRequest) =>
    request.allowedDecisions?.some((choice) => choice.decision === 'accept');
  const onceDecision =
    canAnswer && selected.length > 0 && selected.every(canAllowOnce);
  const toolDecision =
    canGrant &&
    selected.length > 0 &&
    selected.every((request) =>
      request.allowedDecisions?.some(
        (choice) =>
          choice.decision === 'acceptForSession' && choice.bulkToolGrant,
      ),
    );
  const sessionWide =
    reviewInPlace && canGrant
      ? selected.find(
          (request) =>
            request.approvalThreadId &&
            request.allowedDecisions?.some(
              (choice) =>
                choice.decision === 'acceptForSession' &&
                choice.sessionGrantScope === 'all',
            ) &&
            selected.every(
              (candidate) =>
                candidate.approvalThreadId === request.approvalThreadId &&
                (candidate === request || canAllowOnce(candidate)),
            ),
        )
      : undefined;
  const [bulk, setBulk] = useState<'once' | 'trust' | 'trust-all' | null>(null);
  const bulkAdmission = useRef(false);
  const allowAll = async (action: 'once' | 'trust' | 'trust-all') => {
    const offered =
      action === 'once'
        ? onceDecision
        : action === 'trust'
          ? toolDecision
          : sessionWide !== undefined;
    if (bulkAdmission.current || !offered) return;
    bulkAdmission.current = true;
    setBulk(action);
    try {
      if (
        action === 'trust-all' &&
        (!sessionWide ||
          isAnswering(sessionWide) ||
          (await answer(sessionWide, action).catch(() => null)) !== 'answered')
      ) {
        return;
      }
      for (const request of selected) {
        if (
          isAnswering(request) ||
          (action === 'trust-all' && request === sessionWide)
        )
          continue;
        await answer(request, action === 'trust' ? 'trust' : 'once').catch(
          () => undefined,
        );
      }
    } finally {
      bulkAdmission.current = false;
      setBulk(null);
    }
  };
  const allowOnce = onceDecision ? (
    <Button
      variant="primary"
      disabled={bulk !== null || selected.length === 0}
      pending={bulk === 'once'}
      pendingLabel="Allowing…"
      onClick={() => void allowAll('once')}
    >
      {reviewInPlace
        ? selected.length === bulkEligible.length
          ? `Allow all ${selected.length} once`
          : `Allow selected (${selected.length}) once`
        : `Allow all (${selected.length})`}
    </Button>
  ) : undefined;
  const toolGrant = {
    key: 'allow-all-session',
    label: 'Allow these tools for this session',
    disabled: bulk !== null,
    onSelect: () => void allowAll('trust'),
  };
  const sessionActions = [
    ...(toolDecision ? [toolGrant] : []),
    ...(sessionWide
      ? [
          {
            key: 'allow-everything-session',
            label: SESSION_ALL_GRANT_LABEL,
            onSelect: () => void allowAll('trust-all'),
          },
        ]
      : []),
  ];
  const bulkActions =
    bulkEligible.length > 1 ||
    (reviewInPlace &&
      bulkEligible.some(
        (request) => !selection?.initial.has(identity(request)),
      )) ? (
      reviewInPlace ? (
        <ActionRow
          className="approval-review-footer"
          primaryFirst
          overflowLabel="More approval actions"
          primary={allowOnce}
          secondary={
            sessionActions.length > 0 && (
              <ActionOverflowMenu
                label="For this session"
                triggerText="For this session"
                triggerGlyph={<ArrowDownGlyph />}
                disabled={bulk !== null}
                actions={sessionActions}
              />
            )
          }
        />
      ) : (
        <ActionRow
          className="approval-decision-row"
          overflowLabel="More ways to allow every request"
          primary={allowOnce}
          overflow={toolDecision ? [toolGrant] : undefined}
        />
      )
    ) : null;
  const hasApprovals = requests.some(
    reviewInPlace
      ? isReviewApproval
      : (request) => pendingRequestKind(request) === 'approval',
  );
  const hasQuestions = requests.some(
    (request) => pendingRequestKind(request) === 'input',
  );
  const title =
    reviewInPlace && context.review && context.review.approvalCount > 0
      ? `Approvals (${context.review.approvalCount})`
      : requests.length === 1
        ? attentionWord(hasApprovals ? 'approval' : 'answer')
        : `${attentionWord(hasApprovals ? 'approval' : 'answer')} (${requests.length})`;
  const rows = (
    <div className="approval-sheet__requests">
      {requests.map((request) => {
        const key = identity(request);
        const description =
          mobile && reviewInPlace ? describeRequest?.(request) : undefined;
        const metadata =
          description &&
          [description.agent, relativeTimeFromIso(description.createdAt)]
            .filter(Boolean)
            .join(' · ');
        if (reviewInPlace && !isToolApproval(request)) {
          const form = (
            <LazyBoundary
              key={key}
              load={loadInputRequest}
              pending={null}
              componentProps={{ request, withinReview: mobile }}
            />
          );
          const question = pendingRequestKind(request) === 'input';
          const title =
            description?.title || request.inputRequest?.message || request.name;
          return mobile ? (
            <details key={key} className="approval-review-question">
              <summary>
                {question && description?.agent
                  ? `${description.agent} also asked a question`
                  : question
                    ? 'Question'
                    : 'Request'}
                {title && ` · ${title}`}
                {' · '}
                {question ? 'Answer' : 'Review'}
              </summary>
              {form}
            </details>
          ) : (
            form
          );
        }
        return (
          <div
            key={key}
            className={reviewInPlace ? 'approval-review-row' : undefined}
          >
            {reviewInPlace && bulkActions && bulkEligible.includes(request) && (
              <label className="approval-review-row__select">
                <input
                  type="checkbox"
                  checked={selection?.selected.has(key) ?? false}
                  disabled={bulk !== null}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setSelection((previous) => {
                      if (!previous) return previous;
                      const selected = new Set(previous.selected);
                      if (checked) selected.add(key);
                      else selected.delete(key);
                      return { ...previous, selected };
                    });
                  }}
                />
                {selection && !selection.initial.has(key) && (
                  <span className="approval-review-row__new" aria-hidden="true">
                    New
                  </span>
                )}
                <span className="sr-only">
                  Include {request.toolName || request.name} in Allow all
                </span>
              </label>
            )}
            <div inert={bulk !== null}>
              {metadata && <small>{metadata}</small>}
              <ToolCallDisplay
                toolCall={request}
                onApprove={(action) => answer(request, action)}
              />
              {reviewInPlace && failedRequests.has(key) && (
                <p role="status">Review this request before trying again.</p>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
  return (
    <ApprovalSheetContext.Provider value={context}>
      {children}
      {(mobile || reviewInPlace) &&
        !open &&
        requests.some((request) => failedRequests.has(identity(request))) && (
          <div className="approval-sheet__notice" role="alert">
            <span>
              A decision needs attention. Open approvals to check its status.
            </span>
            <Button onClick={openSheet}>Open approvals</Button>
          </div>
        )}
      {(mobile || reviewInPlace) && requests.length > 0 && (
        <ApprovalSheetContext.Provider value={sheetContext}>
          {mobile ? (
            <RequestSheet
              open={open}
              title={title}
              subtitle={reviewInPlace ? conversationLabel : undefined}
              returnFocusTarget={returnFocusTarget.current}
              onDismiss={dismiss}
              actions={bulkActions}
            >
              {/* #5869: a held chat's approvals say so where they are answered. */}
              <LazyAutomationChatMarker held={automationChatHeld} />
              {rows}
              {reviewInPlace &&
                bulkActions &&
                (sessionActions.length > 0 || hasQuestions) && (
                  <p className="approval-review-note">
                    {toolDecision &&
                      sessionWide &&
                      `“For this session” offers these ${selected.length}, or everything. `}
                    {sessionActions.length > 0 &&
                      'Grants end with the session.'}
                    {sessionActions.length > 0 && hasQuestions && ' '}
                    {hasQuestions && 'Questions are never answered in bulk.'}
                  </p>
                )}
            </RequestSheet>
          ) : (
            <Dialog
              open={open}
              title={title}
              returnFocusTarget={returnFocusTarget.current}
              onClose={dismiss}
              closeLabel="Close approvals"
              footer={bulkActions}
            >
              {/* #5869: a held chat's approvals say so where they are answered. */}
              <LazyAutomationChatMarker held={automationChatHeld} />
              {rows}
            </Dialog>
          )}
        </ApprovalSheetContext.Provider>
      )}
    </ApprovalSheetContext.Provider>
  );
}
