import {
  approvalRefusalRemedy,
  defaultKeptScope,
  elevatedLabels,
  keptScopeForApproval,
  RequestedScopeChecklist,
  requestedScopeTokens,
} from '@kontourai/station-connect';
import type {
  AttentionPeerRequestReference,
  AttentionRequestReference,
} from '@kontourai/station-contracts/attention';
import { isNeedsYouAttentionItem } from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import type { PairingScope } from '@kontourai/station-contracts/environment-security';
import type {
  ApprovalAttentionItem,
  AttentionItem,
  DevicePairingAttentionItem,
  GateBlockedAttentionItem,
  GateExceptionAttentionItem,
  GateReviewAttentionItem,
  GateRouteBackAttentionItem,
  NeedsInputAttentionItem,
  ProposedChangeAttentionItem,
  PullRequestFeedbackAttentionItem,
  ReviewPendingAttentionItem,
  SessionFailedAttentionItem,
} from '@kontourai/station-sdk';
import {
  acceptFlowException,
  DevicePairingRequestActionError,
  evaluateFlowGate,
  useAcknowledgeAttentionItemMutation,
  useConfirmDevicePairingRequestMutation,
  useDenyDevicePairingRequestMutation,
  useDismissNotificationMutation,
  useNotificationActionMutation,
  useQueryClient,
  useSystemStatusForApiBaseQuery,
} from '@kontourai/station-sdk';
import { operatorCliCommand } from '@kontourai/station-shared/ports';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useDeveloperFeatures } from '../../hooks/useDeveloperFeatures';
import {
  publishInboxDecision,
  useRecordInboxDecision,
} from '../../hooks/useRecordInboxDecision';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { openApprovalConversation } from '../../lib/openApprovalConversation';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../../lib/startup-presentation';
import {
  attentionKindLabel,
  explainSessionFailure,
  isAcknowledgeableAttentionItem,
  isApprovalLivePending,
  isPeerHostedAttentionItem,
  peerAttentionElsewhereText,
  peerRequestDecision,
  sessionFailedIdentity,
} from '../../utils/attention';
import {
  isPlainLeftClick,
  navigateToAttentionTarget,
  openThenAcknowledge,
} from '../../utils/attentionOpen';
import { formatNotificationTime } from '../../utils/notifications';
import { describeStationFailure } from '../../utils/stationFailure';
import { StationToolLibraryProvider } from '../../views/agent-editor/ToolLibraryContext';
import { useApprovalAnswering } from '../conversation/useApprovalAnswering';
import { Dialog } from '../Dialog';
import { FlowGateDiagnostics } from '../flow/FlowGateDiagnostics';
import { LazyBoundary } from '../LazyBoundary';
import { DecisionError } from '../notifications/DecisionError';
import {
  InboxContextLine,
  type InboxContextPart,
} from '../notifications/inboxContext';
import {
  attentionKindMark,
  InboxMarkTile,
} from '../notifications/inboxPresentation';
import { NoticeAction } from '../notifications/NoticeAction';
import { RowMenu, type RowMenuItem } from '../notifications/RowMenu';
import { SkeletonList } from '../state';
import { GuardianApprovalReason } from './GuardianApprovalReason';
import { InboxApprovalDecision } from './InboxApprovalDecision';
import { InboxOpenChat } from './InboxOpenChat';
import type { ExactRequestDecision } from './RequestInspectionDialog';
import {
  PULL_REQUEST_FEEDBACK_READER_REMEDY,
  usePullRequestFeedbackChange,
} from './usePullRequestFeedbackChange';
import './AttentionCard.css';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { consentReviewUrl } from '../../utils/consentReviewUrl';
import { useProposedChangeDecision } from '../review/proposedChangeDecision';
import {
  ACKNOWLEDGE_ATTENTION_ACTION,
  DISMISS_NOTIFICATION_ACTION,
} from './notificationRowActions';

/** Recorded on a decision taken from the inbox. See `proposedChangeDecision`. */
const INBOX_DECISION_SURFACE = 'notifications';

const loadPluginProposalActions = () =>
  import('./PluginProposalAttentionActions').then((module) => ({
    default: module.PluginProposalAttentionActions,
  }));

const loadNeedsInputReply = () =>
  import('./NeedsInputReply').then((module) => ({
    default: module.NeedsInputReply,
  }));

export type InboxCardConfirmation = ExactRequestDecision | 'answered';

export function AttentionCard({
  item,
  focused = false,
  context = [],
  menuItems,
  onMarkDone,
  onOpen,
  confirmedDecision,
  onDecisionConfirmed,
}: {
  item: AttentionItem;
  focused?: boolean;
  /** Station · Project · Chat · Agent · Engine, from `useInboxContext`. */
  context?: readonly InboxContextPart[];
  /**
   * The inbox page's ⋯ menu items (snooze). PRESENT puts the card in menu
   * mode: its dismiss joins them in the corner menu instead of a footer
   * button. Absent — every other surface that renders this card — keeps the
   * visible dismiss exactly as it was.
   */
  menuItems?: readonly RowMenuItem[];
  /**
   * The inbox page's Mark done, which holds the write behind an Undo and
   * also marks done the notifications this row stands for. Absent, the menu
   * writes at once.
   */
  onMarkDone?: (item: AttentionItem) => void;
  onOpen?: () => void;
  confirmedDecision?: string;
  onDecisionConfirmed?: (
    decision: InboxCardConfirmation,
    hadFocus: boolean,
  ) => void;
}) {
  const cardRef = useRef<HTMLElement>(null);
  const menuMode = menuItems !== undefined;
  const { apiBase } = useApiBase();
  const acknowledge = useAcknowledgeAttentionItemMutation(apiBase);
  // #1536 D8: a standing notice is not dismissible, and archive#3779: the
  // labels come from the shared action model.
  const dismissItems: RowMenuItem[] =
    menuMode &&
    !isNeedsYouAttentionItem(item) &&
    item.kind !== 'approval' &&
    isAcknowledgeableAttentionItem(item)
      ? [
          {
            id: 'dismiss',
            label: ACKNOWLEDGE_ATTENTION_ACTION.label,
            disabled: acknowledge.isPending,
            onSelect: () =>
              onMarkDone ? onMarkDone(item) : acknowledge.mutate(item.id),
          },
        ]
      : [];
  useEffect(() => {
    if (!focused) return;
    const focusRow = () => cardRef.current?.focus();
    if (initialStartupIsActive()) return afterInitialStartup(focusRow);
    focusRow();
  }, [focused]);
  return (
    <article
      ref={cardRef}
      className={`attention-item${focused ? ' attention-item--focused' : ''}`}
      data-testid="attention-item"
      tabIndex={focused ? -1 : undefined}
    >
      <InboxMarkTile mark={attentionKindMark(item.kind)} />
      <header className="attention-item__header">
        <div className="attention-item__content">
          <div className="attention-item__meta">
            <span className="attention-item__type">
              {!confirmedDecision && attentionKindLabel(item.kind)}
            </span>
            <span className="attention-item__corner">
              <time className="attention-item__time" dateTime={item.updatedAt}>
                {formatNotificationTime(item.updatedAt)}
              </time>
              {menuMode ? (
                <RowMenu items={[...dismissItems, ...(menuItems ?? [])]} />
              ) : null}
            </span>
          </div>
          <div className="attention-item__message">{item.title}</div>
          {item.kind === 'session-failed' ? (
            <SessionFailedDetail
              item={item}
              showIdentity={context.length === 0}
            />
          ) : (
            item.body && (
              <div className="attention-item__detail">{item.body}</div>
            )
          )}
          {item.kind === 'approval' && !item.requestReference && (
            <GuardianApprovalReason reason={item.guardianReason} />
          )}
          {item.kind === 'gate-route-back' && (
            <GateRouteBackDetail item={item} />
          )}
          <InboxContextLine parts={context} />
        </div>
      </header>
      <div className="attention-item__footer">
        <AttentionAction
          item={item}
          dismissInMenu={menuMode}
          onOpen={onOpen}
          confirmedDecision={confirmedDecision}
          onDecisionConfirmed={
            onDecisionConfirmed
              ? (decision) =>
                  onDecisionConfirmed(
                    decision,
                    cardRef.current?.contains(document.activeElement) ?? false,
                  )
              : undefined
          }
        />
        {/* #1536 D8: a standing notice is not dismissible — acknowledging the
          only row that says why chat cannot start would leave the inbox
          claiming nothing needs you while it still does. One predicate, shared
          with "Dismiss all" and with the server's own refusal. */}
        {!menuMode &&
          item.kind !== 'approval' &&
          isAcknowledgeableAttentionItem(item) && (
            <div className="attention-item__quiet">
              <DismissAttentionItem item={item} />
            </div>
          )}
        {menuMode && <MutationError error={acknowledge.error} />}
      </div>
    </article>
  );
}

/**
 * archive#3203: the cause and the identity of a failed session. The cause is
 * rendered unconditionally — an absent `body` means no reason was recorded,
 * and saying that is what distinguishes it from a row that simply forgot to
 * show one (the reported "'Session failed' tells me nothing"). The identity
 * line renders only what the projection carried.
 */
function SessionFailedDetail({
  item,
  showIdentity,
}: {
  item: SessionFailedAttentionItem;
  /** False when the card's context line already names engine and agent. */
  showIdentity: boolean;
}) {
  const identity = showIdentity ? sessionFailedIdentity(item) : null;
  const { cause, details } = explainSessionFailure(item);
  return (
    <>
      <div
        className="attention-item__detail attention-item__detail--cause"
        data-testid="attention-cause"
      >
        {cause}
      </div>
      {details && (
        <details className="attention-item__raw" data-testid="attention-raw">
          <summary>Details</summary>
          <p>{details}</p>
        </details>
      )}
      {identity && (
        <div
          className="attention-item__identity"
          data-testid="attention-identity"
        >
          {identity}
        </div>
      )}
    </>
  );
}

const loadToolRequestPanel = () =>
  import('../profile/ToolRequestsPanel').then((module) => ({
    default: module.ToolRequestsPanel,
  }));

export function AttentionDecisionReceipt({
  item,
  label,
  onOpen,
}: {
  item: AttentionItem;
  label: string;
  onOpen?: () => void;
}) {
  return (
    <p className="exact-request__note" role="status">
      {label}{' '}
      {isPeerHostedAttentionItem(item) ? (
        <OpenSessionLink href={item.openHref} label="Open in Activity" />
      ) : item.kind === 'approval' ||
        item.kind === 'review_pending' ||
        item.kind === 'needs_input' ? (
        <InboxOpenChat href={item.openHref} onOpen={onOpen} />
      ) : null}
    </p>
  );
}

function AttentionAction({
  item,
  onOpen,
  dismissInMenu,
  confirmedDecision,
  onDecisionConfirmed,
}: {
  item: AttentionItem;
  onOpen?: () => void;
  /** The card's dismiss lives in its ⋯ menu; render none here. */
  dismissInMenu: boolean;
  confirmedDecision?: string;
  onDecisionConfirmed?: (decision: InboxCardConfirmation) => void;
}) {
  if (confirmedDecision)
    return (
      <div className="exact-request">
        <AttentionDecisionReceipt
          item={item}
          label={confirmedDecision}
          onOpen={onOpen}
        />
      </div>
    );
  // A task running on a paired Station: its thread id here names only the
  // local lifecycle record, so a reply or request inspection would address
  // nothing. Same rule, and same note, as the Activity detail's peer branch.
  if (isPeerHostedAttentionItem(item)) return <PeerHostedAction item={item} />;
  switch (item.kind) {
    case 'tool-request':
      return (
        <StationToolLibraryProvider>
          <LazyBoundary
            load={loadToolRequestPanel}
            componentProps={{ requestId: item.source.requestId }}
            pending={<SkeletonList count={1} />}
          />
        </StationToolLibraryProvider>
      );
    case 'approval':
      return dismissInMenu ? (
        <InboxApprovalDecision
          item={item}
          onOpen={onOpen}
          onDecisionConfirmed={onDecisionConfirmed}
        />
      ) : item.requestReference ? (
        <ExactRequestAction
          reference={item.requestReference}
          openHref={item.openHref}
        />
      ) : (
        <ApprovalActions item={item} />
      );
    case 'needs_input':
      return (
        <NeedsInputAction
          item={item}
          onOpen={onOpen}
          onAnswered={
            onDecisionConfirmed && (() => onDecisionConfirmed('answered'))
          }
        />
      );
    case 'review_pending':
      return dismissInMenu ? (
        <InboxApprovalDecision
          item={item}
          onOpen={onOpen}
          onDecisionConfirmed={onDecisionConfirmed}
        />
      ) : item.requestReference ? (
        <ExactRequestAction
          reference={item.requestReference}
          openHref={item.openHref}
        />
      ) : (
        <OpenSessionAction item={item} />
      );
    case 'session-failed':
      return <SessionFailedAction item={item} />;
    case 'gate-route-back':
    case 'gate-blocked':
      return <GateReEvaluateAction item={item} />;
    case 'gate-exception':
      return <GateExceptionAction item={item} />;
    case 'device-pairing':
      return <DevicePairingActions item={item} inline={dismissInMenu} />;
    // #2064 D4: the two kinds that moved in from Review.
    case 'proposed-change':
      return <ProposedChangeActions item={item} />;
    case 'gate-review':
      return <GateReviewAction item={item} />;
    // #2323 S5: an agent asked for a plugin change it cannot make itself.
    // Loaded on demand: the summary stays off the first paint.
    case 'plugin-lifecycle-proposal':
      return (
        <LazyBoundary
          load={loadPluginProposalActions}
          componentProps={{ item }}
          pending={<SkeletonList count={1} label="Loading plugin proposal" />}
        />
      );
    // #1536 D8: the requirement's own route out. No secondary action —
    // the item resolves by configuring a connection, not by answering here.
    case 'setup-incomplete':
      return <OpenModelConnectionsLink href={item.openHref} />;
    case 'pull-request-feedback':
      return <PullRequestFeedbackActions item={item} />;
  }
}

/**
 * Pull request feedback that needs a person. Paused: Send again is the
 * primary action (one more round). The agent stopped: Send again would
 * answer "not paused", so the way forward is the chat itself. Turning
 * feedback off resolves either. A reader who may not change it gets the
 * remedy instead of buttons that could only be refused.
 */
function PullRequestFeedbackActions({
  item,
}: {
  item: PullRequestFeedbackAttentionItem;
}) {
  const scope = useHostRequestAuthorityScope();
  const { change, sendAgain } = usePullRequestFeedbackChange(item, scope);
  return (
    <>
      {/* The one primary action first, so on a narrow card it leads the
          first row instead of wrapping alone onto the last. */}
      <div className="notice-actions">
        {sendAgain ? (
          <NoticeAction
            type="button"
            className="notice-action--primary"
            disabled={change.isPending}
            onClick={() => change.mutate('send-again')}
          >
            Send again
          </NoticeAction>
        ) : (
          <a
            className="button notice-action notice-action--primary"
            href={item.openHref}
          >
            Open chat
          </a>
        )}
        {item.pullRequestUrl && (
          <a
            className="button notice-action"
            href={item.pullRequestUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open pull request
          </a>
        )}
        {item.viewerMayChange && (
          <NoticeAction
            type="button"
            disabled={change.isPending}
            onClick={() => change.mutate('turn-off')}
          >
            Turn off agent feedback
          </NoticeAction>
        )}
      </div>
      {!item.viewerMayChange && (
        <div
          className="attention-item__detail"
          data-testid="attention-pr-feedback-remedy"
        >
          {PULL_REQUEST_FEEDBACK_READER_REMEDY}
        </div>
      )}
      <MutationError error={change.error} />
    </>
  );
}

const loadRequestInspection = () =>
  import('./RequestInspectionDialog').then((module) => ({
    default: module.RequestInspectionDialog,
  }));

function ExactRequestAction({
  reference,
  openHref,
}: {
  reference: AttentionRequestReference;
  openHref?: string;
}) {
  const authority = useHostRequestAuthorityScope();
  const [selected, setSelected] = useState<{
    reference: AttentionRequestReference;
    authority: NonNullable<typeof authority>;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (
      selected &&
      (authority?.authorityKey !== selected.authority.authorityKey ||
        !selected.authority.isCurrent())
    )
      setSelected(null);
  }, [authority, selected]);
  return (
    <>
      <NoticeAction
        type="button"
        className="notice-action--primary"
        onClick={() => {
          if (!authority?.isCurrent()) {
            setError('Reconnect to inspect this request.');
            return;
          }
          setError(null);
          setSelected({ reference: { ...reference }, authority });
        }}
      >
        Inspect request
      </NoticeAction>
      {error ? <p role="alert">{error}</p> : null}
      {selected ? (
        <LazyBoundary
          load={loadRequestInspection}
          componentProps={{
            ...selected,
            openHref,
            onClose: () => setSelected(null),
          }}
          pending={
            <SkeletonList count={1} label="Opening request inspection" />
          }
        />
      ) : null}
    </>
  );
}

/**
 * #765 D5: Approve/Deny for a pending inbound pairing request, posting to
 * the SAME gated `/api/pairing/requests/:requestId` routes the Connections
 * pairing panel and `station environment access approve|deny` use — the
 * pairing family's authorization at the HTTP boundary decides, never this
 * card. On success both projections refresh and the item resolves out of
 * Needs attention; refusals render the honest remedy (mirrors
 * `HostDevicePairingPanel`'s copy for the same statuses).
 */
function DevicePairingActions({
  item,
  inline,
}: {
  item: DevicePairingAttentionItem;
  inline: boolean;
}) {
  useDecisionSurface('device-pairing-review');
  const recordDecision = useRecordInboxDecision();
  const confirmMutation = useConfirmDevicePairingRequestMutation();
  const denyMutation = useDenyDevicePairingRequestMutation();
  const busy = confirmMutation.isPending || denyMutation.isPending;
  // The approve command names this Station's own CLI, read from its build.
  const { apiBase } = useApiBase();
  const operatorCli = operatorCliCommand(
    useSystemStatusForApiBaseQuery(apiBase).data?.build?.channel,
  );
  // What the approver keeps of what the device asked for; all of it unless
  // limited. An older Station sends no requested scope: no list, and
  // Approve keeps whatever the request carries.
  const requestedScope = item.requestedScope ?? '';
  // A delegation's scope is only described: it is approved exactly as asked,
  // so it is never sent back and never offered as boxes to untick.
  const shownScope = requestedScope || (item.delegationScope ?? '');
  const [kept, setKept] = useState<ReadonlySet<PairingScope>>(() =>
    defaultKeptScope(shownScope),
  );
  // The card only says a device is asking; the details and the decision
  // open in a dialog.
  const [reviewing, setReviewing] = useState(false);
  const [decided, setDecided] = useState(false);
  const visibleInline =
    inline && item.viewerCanDecide && !item.requiresAccountBinding;
  // An operator session can be established after this attention item was read.
  // The approval endpoint remains the authority for the submitted decision.
  const error = confirmMutation.error as
    | (Error & {
        status?: number;
        signInUrl?: string;
        transaction?: { reviewUrl?: string };
      })
    | null;
  const safeConsentUrl = (value: string | undefined) =>
    consentReviewUrl(apiBase, value);
  const signInUrl = safeConsentUrl(error?.signInUrl);
  const reviewUrl =
    error?.status === 202
      ? safeConsentUrl(error.transaction?.reviewUrl)
      : undefined;
  const decision = (
    <div className="notice-actions">
      {item.viewerCanApprove !== false && (
        <NoticeAction
          type="button"
          className="notice-action--primary"
          disabled={busy}
          onClick={() => {
            const record = recordDecision(
              requestInstanceKey(item),
              'Approved.',
            );
            const scope = requestedScope
              ? keptScopeForApproval(requestedScope, kept)
              : undefined;
            publishInboxDecision(
              confirmMutation.mutateAsync(
                scope === undefined
                  ? item.source.requestId
                  : { requestId: item.source.requestId, scope },
                {
                  onSuccess: () => {
                    setReviewing(false);
                    setDecided(true);
                  },
                },
              ),
              record,
            );
          }}
        >
          Approve
        </NoticeAction>
      )}
      {item.viewerCanDeny !== false && (
        <NoticeAction
          type="button"
          className="notice-action--danger"
          disabled={busy}
          onClick={() => {
            const record = recordDecision(requestInstanceKey(item), 'Denied.');
            publishInboxDecision(
              denyMutation.mutateAsync(item.source.requestId, {
                onSuccess: () => {
                  setReviewing(false);
                  setDecided(true);
                },
              }),
              record,
            );
          }}
        >
          Deny
        </NoticeAction>
      )}
    </div>
  );
  const review = (
    <>
      {shownScope ? (
        <RequestedScopeChecklist
          deviceName={item.deviceName}
          requestedScope={shownScope}
          kept={kept}
          onChange={setKept}
          disabled={busy}
          // A delegation is approved exactly as asked.
          allowLimit={item.requestKind !== 'delegation'}
        />
      ) : (
        <p className="attention-item__detail">{item.body}</p>
      )}
      {reviewUrl && (
        <p>
          Approval is pending.{' '}
          <a href={reviewUrl} target="_blank" rel="noopener noreferrer">
            Review and confirm with passkey
          </a>
          .
        </p>
      )}
      {signInUrl && (
        <p>
          <a href={signInUrl} target="_blank" rel="noopener noreferrer">
            Sign in as operator
          </a>
          , then return and approve again.
        </p>
      )}
      <MutationError
        safeDescription={describePairingActionError(
          reviewUrl ? null : confirmMutation.error,
          item,
          'approve',
          operatorCli,
          // What the refused approval sent, not the boxes as they are now.
          submittedKept(confirmMutation.variables, requestedScope) ?? kept,
        )}
      />
      <MutationError
        safeDescription={describePairingActionError(
          denyMutation.error,
          item,
          'deny',
          operatorCli,
          kept,
        )}
      />
    </>
  );
  if (visibleInline) {
    return decided ? (
      <p role="status">Pairing request answered.</p>
    ) : (
      <>
        {review}
        {decision}
      </>
    );
  }
  return (
    <>
      <div className="notice-actions">
        <NoticeAction
          type="button"
          className="notice-action--primary"
          onClick={() => {
            if (item.requiresAccountBinding)
              openConnectionsModal({ mode: 'pair-host' });
            else setReviewing(true);
          }}
        >
          Review
        </NoticeAction>
      </div>
      {!item.viewerCanDecide && (
        <div
          className="attention-item__detail"
          data-testid="attention-pairing-remedy"
        >
          {pairingApprovalRemedy(item, operatorCli, kept)}
        </div>
      )}
      {reviewing && (
        <Dialog
          title={`${item.deviceName} is asking to connect`}
          closeLabel="Close pairing request"
          // Not closable while a decision is in flight, so its outcome shows.
          dismissible={!busy}
          hideClose={busy}
          onClose={() => setReviewing(false)}
          footer={decision}
        >
          {review}
        </Dialog>
      )}
    </>
  );
}

/**
 * The remedy for a session that cannot decide: the SAME sentence the panel
 * and the 403 error path print, because it is the same fact arriving earlier
 * — before a doomed request instead of after one.
 */
function pairingApprovalRemedy(
  item: DevicePairingAttentionItem,
  operatorCli: string,
  kept: ReadonlySet<PairingScope>,
  /** The elevated permissions a refused approval kept, by label. */
  keptElevated: readonly string[] = [],
): string {
  return approvalRefusalRemedy({
    deviceName: item.deviceName,
    requestId: item.source.requestId,
    operatorCli,
    // The printed command grants exactly what this card would have kept.
    keptScope: item.requestedScope
      ? keptScopeForApproval(item.requestedScope, kept)
      : undefined,
    keptElevated,
  });
}

/** The scope an approval mutation sent: all requested for a bodyless one. */
function submittedKept(
  variables: string | { requestId: string; scope?: string } | undefined,
  requestedScope: string,
): ReadonlySet<PairingScope> | undefined {
  if (variables === undefined || !requestedScope) return undefined;
  return new Set(
    requestedScopeTokens(
      typeof variables === 'string'
        ? requestedScope
        : (variables.scope ?? requestedScope),
    ),
  );
}

/**
 * Same status → copy mapping `HostDevicePairingPanel.actOnRequest` renders,
 * so the two approve surfaces describe a refusal identically. 403 on approve
 * is the pairing service's "a request cannot approve itself" refusal
 * (`approval_requires_operator`): the remedy is a credentialed session, so
 * the message names the one that always exists on the host.
 */
function describePairingActionError(
  error: unknown,
  item: DevicePairingAttentionItem,
  action: 'approve' | 'deny',
  operatorCli: string,
  kept: ReadonlySet<PairingScope>,
): string | null {
  if (error == null) return null;
  if (!(error instanceof DevicePairingRequestActionError))
    return describeStationFailure(error).body;
  if (error.status === 401) {
    return "This device's access to this Station needs review. Reconnect it, then try again.";
  }
  if (error.status === 403 && action === 'approve') {
    return pairingApprovalRemedy(item, operatorCli, kept, elevatedLabels(kept));
  }
  if (error.status === 404 || error.status === 410) {
    return 'That access request has already expired or been removed.';
  }
  return `This Station could not ${action} that access request. Try again.`;
}

/**
 * #2064 (D4): decide a proposed change from the inbox.
 *
 * The decision goes through `useProposedChangeDecision`, the module
 * `ReviewQueueView` also calls, so both surfaces POST to
 * `/api/proposed-changes/:id/approve|reject` with the same payload shape and
 * invalidate the same key. What differs is the recorded surface name, which
 * is the point: the change's decision record says where a human decided it.
 *
 * No bulk affordance here, deliberately (#2064): "Approve all" over a list
 * whose rows the reader has not opened is a decision made by a button, and
 * the inbox is where individual asks land. Bulk stays on Review.
 */
function ProposedChangeActions({
  item,
}: {
  item: ProposedChangeAttentionItem;
}) {
  useDecisionSurface('proposed-change');
  const decision = useProposedChangeDecision(INBOX_DECISION_SURFACE);
  return (
    <>
      <div className="notice-actions">
        <NoticeAction
          type="button"
          className="notice-action--primary"
          disabled={decision.pending}
          onClick={() =>
            decision.decide(item.source.proposedChangeId, 'approve')
          }
        >
          Approve
        </NoticeAction>
        <NoticeAction
          type="button"
          className="notice-action--danger"
          disabled={decision.pending}
          onClick={() =>
            decision.decide(item.source.proposedChangeId, 'reject')
          }
        >
          Reject
        </NoticeAction>
      </div>
      {/* The diff itself is not in the inbox; deciding blind is not the only
          option offered. */}
      <a
        className="button notice-action notice-action--secondary"
        href={item.openHref}
      >
        Open in Review
      </a>
      <MutationError error={decision.error} />
    </>
  );
}

/**
 * #2064 (D4): a paused gate review's only affordance is to go read it.
 *
 * There is nothing to decide from a row: the Review page makes no mutation
 * for these sessions either, and the continuation endpoint is driven from the
 * review workbench with the reviewer's own resolutions attached. An
 * Approve-shaped button here would claim an authority this surface does not
 * have.
 */
function GateReviewAction({ item }: { item: GateReviewAttentionItem }) {
  return (
    <a
      className="button notice-action notice-action--secondary"
      href={item.openHref}
    >
      Open review
    </a>
  );
}

function ApprovalActions({
  item,
  dismissInMenu = false,
}: {
  item: ApprovalAttentionItem;
  dismissInMenu?: boolean;
}) {
  const recordDecision = useRecordInboxDecision();
  const mutation = useNotificationActionMutation();
  const dismissMutation = useDismissNotificationMutation();
  const livePending = isApprovalLivePending(item);
  useDecisionSurface('attention-approval-actions', livePending);
  // archive#3779: measured — this does NOT delete. `DELETE /notifications/:id`
  // sets `status: 'dismissed'` and keeps the record; what differs from the bulk
  // acknowledge is the subject and terminality, not destruction.
  const dismiss = () => {
    const record = recordDecision(requestInstanceKey(item), 'Dismissed.');
    publishInboxDecision(
      dismissMutation.mutateAsync(item.source.notificationId),
      record,
    );
  };
  const lastAction = useRef<string | null>(null);
  const decide = (actionId: string) => {
    const record = recordDecision(
      requestInstanceKey(item),
      actionId === 'decline'
        ? 'Denied.'
        : actionId === 'accept'
          ? 'Allowed once.'
          : 'Decision saved.',
    );
    lastAction.current = actionId;
    publishInboxDecision(
      mutation.mutateAsync(
        { actionId, id: item.source.notificationId },
        {
          onSuccess: () => {
            if (item.openHref) openApprovalConversation(item.openHref);
          },
        },
      ),
      record,
    );
  };
  return (
    <>
      <div className="notice-actions">
        {item.actions.map((action) => (
          <NoticeAction
            key={action.id}
            type="button"
            className={`notice-action--${action.variant ?? 'secondary'}`}
            disabled={mutation.isPending}
            onClick={() => decide(action.id)}
          >
            {action.label}
          </NoticeAction>
        ))}
        {/*
         * Non-actionable/terminal (no live actions, or no resolvable
         * session to view the decision in): dismiss sits at full
         * prominence right alongside whatever actions do exist — there is
         * nothing else useful left to do with this item.
         */}
        {!livePending && !dismissInMenu && (
          <NoticeAction
            type="button"
            className="notice-action--ghost"
            disabled={dismissMutation.isPending}
            onClick={dismiss}
          >
            {DISMISS_NOTIFICATION_ACTION.label}
          </NoticeAction>
        )}
      </div>
      {item.openHref && <OpenSessionLink href={item.openHref} />}
      {/*
       * Genuinely-pending (live actions AND a resolvable session): dismiss
       * stays available but visually secondary so approve/deny stay
       * primary and a casual click can't discard a live decision.
       */}
      {livePending && !dismissInMenu && (
        <button
          type="button"
          className="attention-dismiss-link"
          disabled={dismissMutation.isPending}
          onClick={dismiss}
        >
          {DISMISS_NOTIFICATION_ACTION.label}
        </button>
      )}
      {mutation.error ? (
        <DecisionError
          error={mutation.error}
          openHref={item.openHref}
          onRetry={
            lastAction.current
              ? () => decide(lastAction.current as string)
              : undefined
          }
        />
      ) : null}
      <MutationError error={dismissMutation.error} />
    </>
  );
}

function PeerHostedAction({
  item,
}: {
  item: NeedsInputAttentionItem | ReviewPendingAttentionItem;
}) {
  const decision = peerRequestDecision(item);
  return (
    <>
      {decision.kind === 'decide' ? (
        <PeerRequestDecisionActions
          reference={decision.reference}
          instanceKey={requestInstanceKey(item)}
        />
      ) : decision.kind === 'answer' ? (
        <PeerInputAnswer
          reference={decision.reference}
          instanceKey={requestInstanceKey(item)}
        />
      ) : (
        <div
          className="attention-item__detail"
          data-testid="attention-peer-elsewhere"
        >
          {decision.reason ? `${decision.reason} ` : ''}
          {peerAttentionElsewhereText(item.environmentName)}
        </div>
      )}
      {/* The projection links a peer item to the Activity detail. */}
      <OpenSessionLink href={item.openHref} label="Open in Activity" />
    </>
  );
}

/**
 * Allow/Deny for the paired Station's own open request, forwarded through
 * `POST /api/orchestration/delegations/:taskId/respond` with the record's
 * `environmentId` — the paired Station re-checks that the request is still
 * open and decides it there. Never a local `respondToRequest`: the request
 * id names a request on the other Station.
 */
function PeerRequestDecisionActions({
  reference,
  instanceKey,
}: {
  reference: AttentionPeerRequestReference;
  instanceKey: string;
}) {
  useDecisionSurface('peer-request-decision');
  const scope = useHostRequestAuthorityScope();
  const answer = useApprovalAnswering(scope?.apiBase ?? '');
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (decision: 'accept' | 'decline') => {
      if (!scope?.isCurrent())
        throw new Error('Reconnect to this Station to decide this request.');
      return answer.task(reference, decision, scope, instanceKey);
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['attention'] }),
        queryClient.invalidateQueries({ queryKey: ['orchestration-sessions'] }),
      ]);
    },
  });
  return (
    <>
      <div className="notice-actions">
        <NoticeAction
          type="button"
          className="notice-action--primary"
          disabled={
            !scope?.isCurrent() || mutation.isPending || mutation.isSuccess
          }
          onClick={() => mutation.mutate('accept')}
        >
          Allow
        </NoticeAction>
        <NoticeAction
          type="button"
          className="notice-action--danger"
          disabled={
            !scope?.isCurrent() || mutation.isPending || mutation.isSuccess
          }
          onClick={() => mutation.mutate('decline')}
        >
          Deny
        </NoticeAction>
      </div>
      <MutationError error={mutation.error} />
    </>
  );
}

/**
 * A reply to the paired Station's own open input question, delivered through
 * `POST /api/orchestration/delegations/:taskId/continue` with the record's
 * `environmentId` and `expectedInputRequest` naming exactly that request on
 * the paired Station. This Station forwards it only to a Station that
 * advertises enforcing the binding; the paired Station refuses it when the
 * question was answered or replaced, and that refusal is shown.
 */
function PeerInputAnswer({
  reference,
  instanceKey,
}: {
  reference: AttentionPeerRequestReference & {
    threadId: string;
    requestEventId: string;
  };
  instanceKey: string;
}) {
  const scope = useHostRequestAuthorityScope();
  const itemId = useId();
  const answering = useApprovalAnswering(scope?.apiBase ?? '');
  const queryClient = useQueryClient();
  const [answer, setAnswer] = useState('');
  const mutation = useMutation({
    mutationFn: (message: string) => {
      if (!scope?.isCurrent())
        throw new Error('Reconnect to this Station to answer this request.');
      return answering.taskInput(reference, message, scope, instanceKey);
    },
    onSuccess: async () => {
      setAnswer('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['attention'] }),
        queryClient.invalidateQueries({ queryKey: ['orchestration-sessions'] }),
      ]);
    },
  });
  return (
    <>
      <form
        className="attention-answer"
        onSubmit={(event) => {
          event.preventDefault();
          if (answer.trim()) mutation.mutate(answer);
        }}
      >
        {/* Same scale as the item's own detail line, and the same compact
            action row as Allow/Deny. */}
        <label
          className="attention-item__detail"
          htmlFor={`attention-peer-answer-${itemId}`}
        >
          Answer on the paired Station
        </label>
        <textarea
          id={`attention-peer-answer-${itemId}`}
          value={answer}
          onChange={(event) => setAnswer(event.target.value)}
        />
        <div className="notice-actions">
          <NoticeAction
            type="submit"
            className="notice-action--primary"
            disabled={
              !answer.trim() || mutation.isPending || mutation.isSuccess
            }
          >
            Send answer
          </NoticeAction>
        </div>
      </form>
      <MutationError error={mutation.error} />
    </>
  );
}

function NeedsInputAction({
  item,
  onOpen,
  onAnswered,
}: {
  item: NeedsInputAttentionItem;
  onOpen?: () => void;
  onAnswered?: () => void;
}) {
  return item.requestType === 'input' && item.inputReference ? (
    <ScopedInputReply
      item={{ ...item, inputReference: item.inputReference }}
      onOpen={onOpen}
      onAnswered={onAnswered}
    />
  ) : (
    <LegacyNeedsInputAction item={item} />
  );
}
function ScopedInputReply({
  item,
  onOpen,
  onAnswered,
}: {
  onOpen?: () => void;
  onAnswered?: () => void;
  item: NeedsInputAttentionItem & { inputReference: AttentionRequestReference };
}) {
  const scope = useHostRequestAuthorityScope();
  return (
    <>
      {scope?.isCurrent() ? (
        <LazyBoundary
          key={`${scope.apiBase}:${scope.authorityKey}:${item.source.threadId}`}
          load={loadNeedsInputReply}
          componentProps={{ item, scope, onAnswered }}
          pending={
            <div className="attention-answer">
              <SkeletonList count={1} label="Loading answer controls" />
            </div>
          }
        />
      ) : (
        <p role="status">Connect to this Station to answer.</p>
      )}
      <InboxOpenChat href={item.openHref} onOpen={onOpen} />
    </>
  );
}
function LegacyNeedsInputAction({ item }: { item: NeedsInputAttentionItem }) {
  return (
    <>
      <p>Open the session to answer this request.</p>
      <OpenSessionLink href={item.openHref} />
    </>
  );
}

function OpenSessionAction({ item }: { item: ReviewPendingAttentionItem }) {
  return (
    <a className="attention-open-link" href={item.openHref}>
      Open session
    </a>
  );
}

/**
 * archive#1914: `session-failed` is DERIVED on every read (see the item's
 * own doc comment), so "Mark done" here (the shared action model's label) does
 * not delete anything — it records an acknowledgement of
 * THIS version of the failure (`AttentionProjectionService.acknowledge`) and
 * the item drops out of the actionable count while staying visible as
 * history. A session that fails again later (a newer `updatedAt`) surfaces
 * as unacknowledged again, on its own, with no extra plumbing here.
 */
function SessionFailedAction({ item }: { item: SessionFailedAttentionItem }) {
  const { apiBase } = useApiBase();
  const mutation = useAcknowledgeAttentionItemMutation(apiBase);
  const { action } = explainSessionFailure(item);
  return (
    <>
      {/*
       * archive#3203: opening records the SAME acknowledgement Dismiss does.
       * The asymmetry between the two was the bug — both are the user acting
       * on this row, and only one of them decremented the badge.
       *
       * `onOpen` is what makes that true: without it `OpenSessionLink`
       * navigates and records nothing. D9 (ed3e767) once dropped the prop,
       * and its own test was left red on main to say so.
       */}
      <OpenSessionLink
        href={item.openHref}
        onOpen={() => mutation.mutateAsync(item.id)}
      />
      {action && (
        <a
          className="attention-open-link"
          href={action.href}
          onClick={(event) => {
            if (!isPlainLeftClick(event)) return;
            event.preventDefault();
            void openThenAcknowledge({
              acknowledge: () => mutation.mutateAsync(item.id),
              navigate: () => navigateToAttentionTarget(action.href),
            });
          }}
        >
          {action.label}
        </a>
      )}
    </>
  );
}

/**
 * A dismissal hides an attention fact; it does not resolve its source, and it
 * destroys nothing. Its label, "Mark done", is read from the shared action
 * model (archive#3779) rather than written here.
 */
function DismissAttentionItem({ item }: { item: AttentionItem }) {
  const { apiBase } = useApiBase();
  const mutation = useAcknowledgeAttentionItemMutation(apiBase);
  return (
    <div className="notice-actions">
      <NoticeAction
        type="button"
        className="notice-action--ghost"
        disabled={mutation.isPending}
        onClick={() => mutation.mutate(item.id)}
      >
        {ACKNOWLEDGE_ATTENTION_ACTION.label}
      </NoticeAction>
      <MutationError error={mutation.error} />
    </div>
  );
}

function GateRouteBackDetail({ item }: { item: GateRouteBackAttentionItem }) {
  if (!item.routeBackTo && typeof item.attempt !== 'number') return null;
  return (
    <div className="attention-item__detail">
      {item.routeBackTo && <>Routes back to {item.routeBackTo}. </>}
      {typeof item.attempt === 'number' && (
        <>
          Attempt {item.attempt}
          {typeof item.maxAttempts === 'number'
            ? ` of ${item.maxAttempts}`
            : ''}
          .
        </>
      )}
    </div>
  );
}

/**
 * Shared affordance for `gate-route-back` and `gate-blocked`: Re-evaluate,
 * which posts to the same `POST .../runs/:runId/evaluate` route the console
 * uses (so the run history is identical), plus a link to the Flow run console
 * while the Flow preview is on.
 */
export function GateReEvaluateAction({
  item,
  showConsoleLink = true,
  authority,
}: {
  item: GateRouteBackAttentionItem | GateBlockedAttentionItem;
  showConsoleLink?: boolean;
  authority?: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: () =>
      evaluateFlowGate(
        {
          projectSlug: item.source.projectSlug,
          runId: item.source.runId,
          gate: item.source.gateId,
        },
        authority,
      ),
    onSuccess: () => invalidateGateQueries(queryClient, item.source),
  });
  return (
    <>
      <div className="notice-actions">
        <NoticeAction
          type="button"
          className="notice-action--secondary"
          disabled={mutation.isPending}
          onClick={() => {
            if (!authority || authority.isCurrent()) mutation.mutate();
          }}
        >
          Re-evaluate
        </NoticeAction>
      </div>
      {showConsoleLink && <OpenFlowConsoleLink href={item.openHref} />}
      <MutationError error={mutation.error} />
      {mutation.data?.reopened && (
        <div className="attention-item__detail" role="status">
          <p>
            The completed run reopened after {mutation.data.reopened.gateId}{' '}
            returned {mutation.data.reopened.verdict}.
          </p>
          {mutation.data.reopened.missing.length > 0 && (
            <p>
              Evidence still needed for{' '}
              {mutation.data.reopened.missing.join(', ')}.
            </p>
          )}
          <FlowGateDiagnostics details={mutation.data.reopened.diagnostics} />
        </div>
      )}
    </>
  );
}

/**
 * `gate-exception`: the gate's retry budget is exhausted, so re-evaluating
 * cannot resolve it — a human exception decision is genuinely pending. The
 * dialog posts to the EXISTING `POST .../runs/:runId/exception` endpoint
 * (receipt parity with accepting the exception from the run console).
 */
function GateExceptionAction({ item }: { item: GateExceptionAttentionItem }) {
  const [isOpen, setIsOpen] = useState(false);
  const recordDecision = useRecordInboxDecision();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async (input: { reason: string; authority: string }) => {
      const record = recordDecision(
        requestInstanceKey(item),
        'Exception accepted.',
      );
      const result = await acceptFlowException({
        projectSlug: item.source.projectSlug,
        runId: item.source.runId,
        gate: item.source.gateId,
        reason: input.reason,
        authority: input.authority,
      });
      record();
      return result;
    },
    onSuccess: () => {
      invalidateGateQueries(queryClient, item.source);
      setIsOpen(false);
    },
  });
  return (
    <>
      <div className="notice-actions">
        <NoticeAction
          type="button"
          className="notice-action--primary"
          onClick={() => setIsOpen(true)}
        >
          Accept exception…
        </NoticeAction>
      </div>
      <OpenFlowConsoleLink href={item.openHref} />
      <MutationError error={mutation.error} />
      {isOpen && (
        <AcceptExceptionDialog
          isPending={mutation.isPending}
          onCancel={() => setIsOpen(false)}
          onSubmit={(input) => mutation.mutate(input)}
        />
      )}
    </>
  );
}

function AcceptExceptionDialog({
  isPending,
  onCancel,
  onSubmit,
}: {
  isPending: boolean;
  onCancel: () => void;
  onSubmit: (input: { reason: string; authority: string }) => void;
}) {
  useDecisionSurface('gate-exception');
  const [reason, setReason] = useState('');
  const [authority, setAuthority] = useState('');
  const reasonId = useId();
  const authorityId = useId();
  const canSubmit = reason.trim().length > 0 && authority.trim().length > 0;
  return (
    <Dialog
      title="Accept exception"
      closeLabel="Close accept exception"
      onClose={onCancel}
      historyMode="none"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit && !isPending) onSubmit({ reason, authority });
        }}
      >
        <div className="attention-exception-fields">
          <label htmlFor={reasonId}>Reason</label>
          <textarea
            id={reasonId}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            required
          />
          <label htmlFor={authorityId}>Authority</label>
          <input
            id={authorityId}
            type="text"
            value={authority}
            onChange={(event) => setAuthority(event.target.value)}
            required
          />
        </div>
        <div className="notice-actions">
          <NoticeAction type="button" onClick={onCancel}>
            Cancel
          </NoticeAction>
          <NoticeAction
            type="submit"
            className="notice-action--primary"
            disabled={!canSubmit}
            pending={isPending}
          >
            Accept exception
          </NoticeAction>
        </div>
      </form>
    </Dialog>
  );
}

function invalidateGateQueries(
  queryClient: ReturnType<typeof useQueryClient>,
  source: { projectSlug: string; runId: string },
) {
  queryClient.invalidateQueries({ queryKey: ['attention'] });
  queryClient.invalidateQueries({
    queryKey: ['flow-run-console', source.projectSlug, source.runId],
  });
  queryClient.invalidateQueries({
    queryKey: ['flow-runs', source.projectSlug],
  });
}

/**
 * A plain click opens `href` inside the running app, never a document
 * reload; a modified click keeps the browser's own gesture. `onOpen`, when
 * supplied, records the acknowledgement after the navigation (archive#3203,
 * `openThenAcknowledge`). Only `session-failed` supplies one: the server
 * ignores an ack recorded against any other kind
 * (`decorateAcknowledgement` returns early for them).
 */
function OpenSessionLink({
  href,
  onOpen,
  label = 'Open session',
}: {
  href: string;
  onOpen?: () => Promise<unknown>;
  label?: string;
}) {
  return (
    <a
      className="attention-open-link"
      href={href}
      onClick={(event) => {
        if (!isPlainLeftClick(event)) return;
        event.preventDefault();
        void openThenAcknowledge({
          acknowledge: onOpen,
          navigate: () => navigateToAttentionTarget(href),
        });
      }}
    >
      {label}
    </a>
  );
}

/** No link while the Flow preview is off: the console would only say so. */
function OpenFlowConsoleLink({ href }: { href: string }) {
  const { flow } = useDeveloperFeatures();
  if (!flow) return null;
  return (
    <a className="attention-open-link" href={href}>
      Open flow console
    </a>
  );
}

function OpenModelConnectionsLink({ href }: { href: string }) {
  return (
    <a className="attention-open-link" href={href}>
      Open providers
    </a>
  );
}

function MutationError({
  error,
  safeDescription,
}: {
  error?: unknown;
  safeDescription?: string | null;
}) {
  if (error == null && safeDescription == null) return null;
  return (
    <p className="attention-error" role="alert">
      {safeDescription ?? describeStationFailure(error).body}
    </p>
  );
}
