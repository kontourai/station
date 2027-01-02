import {
  approvalRefusalRemedy,
  defaultKeptScope,
  keptScopeForApproval,
  requestedScopeTokens,
} from '@kontourai/station-connect';
import {
  confirmOtherLogin,
  OWNER_ANSWER_FAILURE,
  ownLoginWarning,
} from '@kontourai/station-connect/device-owner-card';
import type {
  AttentionPeerRequestReference,
  AttentionRequestReference,
} from '@kontourai/station-contracts/attention';
import { canMarkAttentionItemDone } from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import type { PairingScope } from '@kontourai/station-contracts/environment-security';
import { actionsFromApprovalDecisions } from '@kontourai/station-contracts/notification';
import type {
  ApprovalAttentionItem,
  AttentionItem,
  DevicePairingAttentionItem,
  GateBlockedAttentionItem,
  GateRouteBackAttentionItem,
  LoginOwnerAttentionItem,
  NeedsInputAttentionItem,
  PluginLifecycleProposalAttentionItem,
  ProposedChangeAttentionItem,
  PullRequestFeedbackAttentionItem,
  ReviewPendingAttentionItem,
  SessionFailedAttentionItem,
} from '@kontourai/station-sdk';
import {
  evaluateFlowGate,
  useAcknowledgeAttentionItemMutation,
  useDismissNotificationMutation,
  useNotificationActionMutation,
  useQueryClient,
  useStationPeopleQuery,
  useSystemStatusForApiBaseQuery,
} from '@kontourai/station-sdk';
import { operatorCliCommand } from '@kontourai/station-shared/ports';
import { useMutation } from '@tanstack/react-query';
import {
  type ComponentType,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useThisStationName } from '../../hooks/useActiveStationName';
import { useIsMobile } from '../../hooks/useIsMobile';
import {
  ANSWER_ON_OWNER_DEVICE,
  useOperatorNarrowedByDevice,
} from '../../hooks/useOperatorNarrowedByDevice';
import {
  publishInboxDecision,
  useRecordInboxDecision,
} from '../../hooks/useRecordInboxDecision';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { keepFocusAfterRemoval } from '../../lib/focusAfterRemoval';
import { showUnsent } from '../../lib/showUnsent';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../../lib/startup-presentation';
import {
  explainSessionFailure,
  isAcknowledgeableAttentionItem,
  isApprovalLivePending,
  signInNeededName,
} from '../../utils/attention';
import {
  isPlainLeftClick,
  navigateToAttentionTarget,
  openThenAcknowledge,
} from '../../utils/attentionOpen';
import { attentionKindLabel } from '../../utils/notificationLabels';
import { formatNotificationTime } from '../../utils/notifications';
import {
  isPeerHostedAttentionItem,
  peerAttentionElsewhereText,
  peerRequestDecision,
} from '../../utils/peerAttention';
import { sessionFailedIdentity } from '../../utils/sessionFailureFacts';
import { describeStationFailure } from '../../utils/stationFailure';
import { StationToolLibraryProvider } from '../../views/agent-editor/ToolLibraryContext';
import { ConfirmWithPasskey } from '../../views/station/ConfirmWithPasskey';
import {
  LoginOwnerDestination,
  useLoginAnswer,
} from '../../views/station/TailscaleSignIns';
import {
  type AnchoredMenuAction,
  AnchoredMenuActions,
} from '../AnchoredMenuActions';
import { useApprovalAnswering } from '../conversation/useApprovalAnswering';
import { EngineSignInButton } from '../engine-sign-in/EngineSignInButton';
import { FlowGateDiagnostics } from '../flow/FlowGateDiagnostics';
import { contextMenuActions, useItemContextMenu } from '../ItemContextMenu';
import {
  CheckGlyph,
  MessageGlyph,
  PullRequestGlyph,
  SendGlyph,
  ToggleOffGlyph,
} from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import { ConfirmModal } from '../modals/ConfirmModal';
import { DecisionError } from '../notifications/DecisionError';
import {
  InboxContextLine,
  type InboxContextPart,
  requestHeading,
} from '../notifications/inboxContext';
import {
  attentionKindMark,
  InboxMarkTile,
  withEngineMark,
} from '../notifications/inboxPresentation';
import { NoticeAction } from '../notifications/NoticeAction';
import { ProviderAmbiguityRecovery } from '../ProviderAmbiguityRecovery';
import { SkeletonBlock, SkeletonList } from '../state';
import { AccessRequestReview } from './AccessRequestReview';
import { GuardianApprovalReason } from './GuardianApprovalReason';
import { InboxApprovalDecision } from './InboxApprovalDecision';
import { InboxOpenChat } from './InboxOpenChat';
import type { ExactRequestDecision } from './RequestInspectionDialog';
import { useAway, WhileAway } from './station-away';
import { useAttentionDraft } from './useAttentionDraft';
import {
  PULL_REQUEST_FEEDBACK_READER_REMEDY,
  usePullRequestFeedbackChange,
} from './usePullRequestFeedbackChange';
import './AttentionCard.css';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { useProposedChangeDecision } from '../review/proposedChangeDecision';
import {
  ACKNOWLEDGE_ATTENTION_ACTION,
  DISMISS_NOTIFICATION_ACTION,
} from './notificationRowActions';
import { SessionFailureFacts } from './SessionFailureFacts';

/** Recorded on a decision taken from the inbox. See `proposedChangeDecision`. */
const INBOX_DECISION_SURFACE = 'notifications';

const loadPluginProposalActions = () =>
  import('./PluginProposalAttentionActions').then((module) => ({
    default: module.PluginProposalAttentionActions,
  }));

// Only an update leaves these, so they stay off the first paint.
const loadDeviceOwnerActions = () =>
  import('./OwnerAnswerAttentionActions').then((module) => ({
    default: module.DeviceOwnerAttentionActions,
  }));
const loadKeepWaitingToken = () =>
  import('./OwnerAnswerAttentionActions').then((module) => ({
    default: module.KeepWaitingTokenAction,
  }));

const loadNeedsInputReply = () =>
  import('./NeedsInputReply').then((module) => ({
    default: module.NeedsInputReply,
  }));

export type InboxCardConfirmation = ExactRequestDecision | 'answered';

type ProposalActions = ComponentType<{
  item: PluginLifecycleProposalAttentionItem;
  /** Told when the card leads away, so a panel can close behind it. */
  onOpen?: () => void;
}>;

export function AttentionCard({
  item,
  focused = false,
  pendingPairingCount = 1,
  context = [],
  menuItems,
  onOpen,
  confirmedDecision,
  onDecisionConfirmed,
  compactContext,
  proposalActions,
  markDoneAvailable = true,
  within,
  chatLinked = false,
  gone = false,
}: {
  item: AttentionItem;
  focused?: boolean;
  pendingPairingCount?: number;
  /** Station · Project · Chat · Agent · Engine, from `useInboxContext`. */
  context?: readonly InboxContextPart[];
  /**
   * The inbox page's ⋯ menu items (snooze). PRESENT puts the card in menu
   * mode: its dismiss joins them in the corner menu instead of a footer
   * button. Absent — every other surface that renders this card — keeps the
   * visible dismiss exactly as it was.
   */
  menuItems?: readonly AnchoredMenuAction[];
  onOpen?: () => void;
  confirmedDecision?: string;
  onDecisionConfirmed?: (
    decision: InboxCardConfirmation,
    hadFocus: boolean,
  ) => void;
  markDoneAvailable?: boolean;
  /** The name of the chat whose card it stands in, which says it already. */
  within?: string;
  /** That name leads to the chat, so the card needs no link of its own. */
  chatLinked?: boolean;
  /** It no longer waits, and only keeps its place. */
  gone?: boolean;
  /** The bell's narrow panel: only the facts that tell work apart. */
  compactContext?: boolean | 'with-station';
  /**
   * How an agent's request to change an app is drawn. A list brings it along,
   * so the card has its height from the start; without it the card loads it.
   */
  proposalActions?: ProposalActions;
}) {
  const heading = requestHeading(item, context);
  const named = within !== undefined && heading.title === within;
  // Under the chat's name the first line is what is asked.
  const line = named ? (heading.ask ?? item.body) : heading.title;
  // A receipt is shorter than what it replaces, and a wrapped kind label can
  // span two lines before it clears. Keep both heights so nothing below moves
  // under the next press.
  const meta = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<{ meta?: string; footer?: string }>();
  if (confirmedDecision && room === undefined && footer.current)
    // To the fraction: rounded, it moves what stands below by half a pixel.
    setRoom({
      meta: meta.current ? getComputedStyle(meta.current).height : undefined,
      footer: getComputedStyle(footer.current).height,
    });
  const cardRef = useRef<HTMLElement>(null);
  // While its review dialog is open, the row says nothing the dialog doesn't,
  // so it steps aside instead of showing the same request twice behind it.
  const [reviewOpen, setReviewOpen] = useState(false);
  const signInNeeded =
    item.kind === 'session-failed' && item.signInNeeded ? item : undefined;
  const openOnly =
    item.kind === 'approval'
      ? !item.requestReference &&
        item.source.notificationSource === 'approval-inbox' &&
        !item.allowedDecisions?.length
      : (item.kind === 'needs_input' || item.kind === 'review_pending') &&
        item.peerRequestReference?.requestType === 'approval' &&
        item.peerRequestReference.allowedDecisions === undefined;
  const menuMode = menuItems !== undefined && !openOnly;
  const { apiBase } = useApiBase();
  const acknowledge = useAcknowledgeAttentionItemMutation(apiBase);
  // #1536 D8: a standing notice is not dismissible, and archive#3779: the
  // labels come from the shared action model.
  const dismissItems: AnchoredMenuAction[] =
    menuMode &&
    markDoneAvailable &&
    canMarkAttentionItemDone(item) &&
    item.kind !== 'approval'
      ? [
          {
            id: 'dismiss',
            label: ACKNOWLEDGE_ATTENTION_ACTION.label,
            disabled: acknowledge.isPending,
            onSelect: () => acknowledge.mutate(item.id),
          },
        ]
      : [];
  const rowMenuItems = menuMode ? [...dismissItems, ...menuItems] : [];
  // A held finger here selects the request's text, so only a right-click and
  // the menu key open the `⋯`.
  const { menu, gesture } = useItemContextMenu({
    label: `Actions for ${item.title}`,
    actions: contextMenuActions(rowMenuItems, () =>
      cardRef.current?.querySelector('.row-menu button'),
    ),
  });
  useEffect(() => {
    if (!focused) return;
    const focusRow = () => cardRef.current?.focus();
    if (initialStartupIsActive()) return afterInitialStartup(focusRow);
    focusRow();
  }, [focused]);
  useLayoutEffect(() => {
    const card = cardRef.current;
    return () => keepFocusAfterRemoval(card);
  }, []);
  return (
    <article
      ref={cardRef}
      className={`attention-item${focused ? ' attention-item--focused' : ''}${reviewOpen ? ' attention-item--behind-review' : ''}`}
      data-testid="attention-item"
      tabIndex={focused ? -1 : undefined}
      {...gesture}
    >
      <InboxMarkTile
        mark={
          signInNeeded
            ? withEngineMark(attentionKindMark(item), signInNeeded.engine)
            : attentionKindMark(item)
        }
      />
      <header className="attention-item__header">
        <div className="attention-item__content">
          <div
            className="attention-item__meta"
            ref={meta}
            style={
              confirmedDecision && room?.meta
                ? { minHeight: room.meta }
                : undefined
            }
          >
            <span className="attention-item__type">
              {/* An empty line would be lower than one with the word. */}
              {confirmedDecision
                ? '\u00a0'
                : signInNeeded
                  ? 'Sign-in'
                  : attentionKindLabel(item)}
            </span>
            <span className="attention-item__corner">
              <time className="attention-item__time" dateTime={item.updatedAt}>
                {formatNotificationTime(item.updatedAt)}
              </time>
              {menuMode ? <AnchoredMenuActions items={rowMenuItems} /> : null}
            </span>
          </div>
          {(signInNeeded || line) && (
            <div className="attention-item__message">
              {signInNeeded
                ? `${signInNeededName(signInNeeded)} needs a sign-in`
                : line}
            </div>
          )}
          {!signInNeeded && !named && heading.ask && (
            <div className="attention-item__detail">{heading.ask}</div>
          )}
          {signInNeeded ? (
            <div className="attention-item__detail">
              {signInNeeded.earlierFailureCount
                ? `Agents on it can't work. It stopped ${signInNeeded.earlierFailureCount + 1} times, last in: ${item.title}`
                : `Agents on it can't work. It stopped: ${item.title}`}
            </div>
          ) : item.kind === 'session-failed' ? (
            <SessionFailedDetail
              item={item}
              showIdentity={context.length === 0}
            />
          ) : (
            item.body &&
            item.body !== line && (
              <div className="attention-item__detail">{item.body}</div>
            )
          )}
          {item.kind === 'access-tokens-waiting' &&
            item.tokenNames?.map((name, index) => (
              <div
                className="attention-item__detail"
                key={item.source.tokenIds[index]}
              >
                <bdi>{name}</bdi>
              </div>
            ))}
          {item.kind === 'approval' && !item.requestReference && (
            <GuardianApprovalReason reason={item.guardianReason} />
          )}
          {item.kind === 'gate-route-back' && (
            <GateRouteBackDetail item={item} />
          )}
          {!signInNeeded && within === undefined && (
            <InboxContextLine
              parts={heading.context}
              compact={compactContext}
            />
          )}
        </div>
      </header>
      <div
        className="attention-item__footer"
        data-kind={item.kind}
        ref={footer}
        data-answered={confirmedDecision ? '' : undefined}
        style={
          confirmedDecision && room?.footer
            ? { minHeight: room.footer }
            : undefined
        }
      >
        <AttentionAction
          item={item}
          dismissInMenu={menuMode}
          onOpen={onOpen}
          chatLinked={chatLinked}
          gone={gone}
          confirmedDecision={confirmedDecision}
          proposalActions={proposalActions}
          onDecisionConfirmed={
            onDecisionConfirmed
              ? (decision) =>
                  onDecisionConfirmed(
                    decision,
                    cardRef.current?.contains(document.activeElement) ?? false,
                  )
              : undefined
          }
          pendingPairingCount={pendingPairingCount}
          onReviewOpenChange={setReviewOpen}
        />
        {/* #1536 D8: a standing notice is not dismissible — acknowledging the
          only row that says why chat cannot start would leave the inbox
          claiming nothing needs you while it still does. One predicate, shared
          with "Dismiss all" and with the server's own refusal. */}
        {(!menuMode || item.kind === 'access-tokens-waiting') &&
          item.kind !== 'approval' &&
          isAcknowledgeableAttentionItem(item) && (
            <div className="attention-item__quiet">
              <DismissAttentionItem item={item} />
            </div>
          )}
        {menuMode && <MutationError error={acknowledge.error} />}
      </div>
      {menu}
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
      <SessionFailureFacts item={item} className="attention-item__detail" />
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
  chatLinked = false,
  onOpen,
}: {
  chatLinked?: boolean;
  item: AttentionItem;
  label: string;
  onOpen?: () => void;
}) {
  return (
    <p className="exact-request__note" role="status">
      {label}{' '}
      {item.kind === 'login-owner' ? (
        <LoginOwnerDestination onOpen={onOpen} />
      ) : isPeerHostedAttentionItem(item) ? (
        <OpenSessionLink href={item.openHref} label="Open in activity" />
      ) : chatLinked ? null : item.kind === 'approval' ||
        item.kind === 'review_pending' ||
        item.kind === 'needs_input' ? (
        <InboxOpenChat href={item.openHref} onOpen={onOpen} />
      ) : null}
    </p>
  );
}

function AttentionAction({
  item,
  proposalActions: ProposalActionsNow,
  onOpen,
  chatLinked,
  gone,
  dismissInMenu,
  confirmedDecision,
  onDecisionConfirmed,
  pendingPairingCount,
  onReviewOpenChange,
}: {
  chatLinked: boolean;
  gone: boolean;
  item: AttentionItem;
  proposalActions?: ProposalActions;
  onOpen?: () => void;
  pendingPairingCount: number;
  /** Whether a device's review dialog, opened from this row, is open. */
  onReviewOpenChange?: (open: boolean) => void;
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
          chatLinked={chatLinked}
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
          {/* A sentence and its buttons, in room that is there before them. */}
          <div className="attention-item__buttons">
            <LazyBoundary
              load={loadToolRequestPanel}
              componentProps={{
                requestId: item.source.requestId,
                onLeave: onOpen,
              }}
              pending={
                <SkeletonBlock
                  count={1}
                  label="Loading tool request"
                  className="attention-item__waiting"
                />
              }
            />
          </div>
        </StationToolLibraryProvider>
      );
    case 'approval':
      if (
        !item.requestReference &&
        item.source.notificationSource === 'approval-inbox' &&
        !item.allowedDecisions?.length
      ) {
        return <InboxOpenChat href={item.openHref} onOpen={onOpen} />;
      }
      // No chat shows it whole, and nothing is allowed unseen.
      if (!item.requestReference && !item.openHref)
        return (
          <ApprovalActions item={item} dismissInMenu={dismissInMenu} denyOnly />
        );
      return dismissInMenu ? (
        <InboxApprovalDecision
          item={item}
          chatLinked={chatLinked}
          gone={gone}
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
          chatLinked={chatLinked}
          gone={gone}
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
          chatLinked={chatLinked}
          gone={gone}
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
      return (
        <OneStepThere
          href={item.openHref}
          label="Open the run"
          onOpen={onOpen}
        />
      );
    case 'task-question':
      return (
        <OneStepThere href={item.openHref} label="Answer" onOpen={onOpen} />
      );
    case 'message-delivery':
      return (
        <OneStepThere
          href={item.openHref}
          label="Open chat"
          onOpen={() => {
            showUnsent(item.conversationId);
            onOpen?.();
          }}
        />
      );
    case 'device-pairing':
      return (
        <DevicePairingActions
          item={item}
          pendingCount={pendingPairingCount}
          onReviewOpenChange={onReviewOpenChange}
        />
      );
    // #2064 D4: the two kinds that moved in from Review.
    case 'proposed-change':
      return <ProposedChangeActions item={item} onOpen={onOpen} />;
    case 'gate-review':
      // There is nothing to decide from a row: the review is read there.
      return (
        <OneStepThere
          href={item.openHref}
          label="Open review"
          onOpen={onOpen}
        />
      );
    // #2323 S5: an agent asked for a plugin change it cannot make itself.
    // Loaded on demand: the summary stays off the first paint.
    case 'plugin-lifecycle-proposal':
      return ProposalActionsNow ? (
        <ProposalActionsNow item={item} onOpen={onOpen} />
      ) : (
        <LazyBoundary
          load={loadPluginProposalActions}
          componentProps={{ item, onOpen }}
          pending={<SkeletonList count={1} label="Loading plugin proposal" />}
        />
      );
    // #1536 D8: the requirement's own route out. No secondary action —
    // the item resolves by configuring a connection, not by answering here.
    case 'setup-incomplete':
      return <OpenModelConnectionsLink href={item.openHref} />;
    // Taken over, paused or deleted on its own page, where what it does stands.
    case 'automations-held':
      return (
        <OneStepThere
          href={item.openHref}
          label={
            item.source.jobIds.length === 1
              ? 'Open automation'
              : 'Open automations'
          }
          onOpen={onOpen}
        />
      );
    case 'access-tokens-waiting':
      // One at a time, where Station takes the answer from here.
      return item.nextToKeep ? (
        <LazyBoundary
          load={loadKeepWaitingToken}
          componentProps={{ item }}
          pending={null}
          surface={{ id: 'attention-token', label: 'the answers' }}
        />
      ) : (
        <OpenPeople href={item.openHref} onOpen={onOpen} />
      );
    case 'device-owner':
      return (
        <LazyBoundary
          load={loadDeviceOwnerActions}
          componentProps={{ item }}
          pending={null}
          surface={{ id: 'attention-device-owner', label: 'the answers' }}
        />
      );
    case 'login-owner':
      return <LoginOwnerActions item={item} onOpen={onOpen} />;
    case 'automation-stopped':
      return (
        <OneStepThere
          href={item.openHref}
          label="View automation"
          onOpen={onOpen}
        />
      );
    case 'pull-request-feedback':
      return <PullRequestFeedbackActions item={item} />;
    case 'follow-up-due':
      return <OpenSessionLink href={item.openHref} label="Open" />;
    case 'notice':
      return item.openHref ? (
        <OpenSessionLink href={item.openHref} label="Open" />
      ) : null;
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
            <SendGlyph />
            Send again
          </NoticeAction>
        ) : (
          <a
            className="button notice-action notice-action--primary"
            href={item.openHref}
          >
            <MessageGlyph />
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
            <PullRequestGlyph />
            Open pull request
          </a>
        )}
        {item.viewerMayChange && (
          <NoticeAction
            type="button"
            disabled={change.isPending}
            onClick={() => change.mutate('turn-off')}
          >
            <ToggleOffGlyph />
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
  pendingCount,
  onReviewOpenChange,
}: {
  item: DevicePairingAttentionItem;
  pendingCount: number;
  onReviewOpenChange?: (open: boolean) => void;
}) {
  useDecisionSurface('device-pairing-review');
  const { apiBase } = useApiBase();
  const operatorCli = operatorCliCommand(
    useSystemStatusForApiBaseQuery(apiBase).data?.build?.channel,
  );
  const reviewTarget = JSON.stringify([apiBase, requestInstanceKey(item)]);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const reviewOpen = reviewing === reviewTarget;
  // Before paint, so the row is back before the closing dialog returns focus
  // to its Review button.
  useLayoutEffect(() => {
    onReviewOpenChange?.(reviewOpen);
    return () => onReviewOpenChange?.(false);
  }, [reviewOpen, onReviewOpenChange]);
  return (
    <>
      <div className="notice-actions">
        <NoticeAction
          type="button"
          className="notice-action--primary"
          onClick={() => {
            if (item.requiresAccountBinding)
              openConnectionsModal({
                mode: 'pair-host',
                focusRequestId: item.source.requestId,
              });
            else setReviewing(reviewTarget);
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
          {pairingApprovalRemedy(
            item,
            operatorCli,
            item.unchosenScope
              ? new Set(requestedScopeTokens(item.unchosenScope))
              : defaultKeptScope(item.requestedScope ?? ''),
          )}
        </div>
      )}
      {reviewOpen && (
        <AccessRequestReview
          key={reviewTarget}
          request={item}
          pendingCount={pendingCount}
          operatorCli={operatorCli}
          onClose={() => setReviewing(null)}
        />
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

/**
 * #2064 (D4): decide a proposed change from the inbox.
 *
 * The decision goes through `useProposedChangeDecision`, the module
 * `ReviewQueueView` also calls, so both surfaces POST to
 * `/api/proposed-changes/:id/approve|reject` with the same payload shape and
 * invalidate the same key. What differs is the recorded surface name, which
 * is the point: the change's decision record says where a human decided it.
 *
 * No bulk affordance here, deliberately (#2064): the inbox is
 * where individual asks land. **Reject all** is on Review; nothing approves
 * several changes at once.
 */
function ProposedChangeActions({
  item,
  onOpen,
}: {
  item: ProposedChangeAttentionItem;
  onOpen?: () => void;
}) {
  useDecisionSurface('proposed-change');
  const decision = useProposedChangeDecision(INBOX_DECISION_SURFACE);
  const away = useAway();
  useAttentionDraft(false, decision.pending);
  return (
    <>
      <WhileAway away={away} className="notice-actions">
        <NoticeAction
          type="button"
          className="notice-action--primary"
          data-allows=""
          disabled={away || decision.pending}
          onClick={() =>
            decision.decide(item.source.proposedChangeId, 'approve')
          }
        >
          Approve
        </NoticeAction>
        <NoticeAction
          type="button"
          className="notice-action--danger"
          disabled={away || decision.pending}
          onClick={() =>
            decision.decide(item.source.proposedChangeId, 'reject')
          }
        >
          Reject
        </NoticeAction>
      </WhileAway>
      {/* The diff itself is not in the inbox; deciding blind is not the only
          option offered. */}
      <OneStepThere
        className="button notice-action notice-action--secondary"
        href={item.openHref}
        label="Open in review"
        onOpen={onOpen}
      />
      <MutationError error={decision.error} />
    </>
  );
}

function OpenPeople({ href, onOpen }: { href: string; onOpen?: () => void }) {
  const people = useStationPeopleQuery(undefined, { refetchOnMount: 'always' });
  if (!people.isSuccess) return null;
  return <OneStepThere href={href} label="Open People" onOpen={onOpen} />;
}

/** "Is <login> you?": one answer for everything under that login. */
function LoginOwnerActions({
  item,
  onOpen,
}: {
  item: LoginOwnerAttentionItem;
  onOpen?: () => void;
}) {
  const stationName = useThisStationName() ?? 'This Station';
  const [confirming, setConfirming] = useState<'mine' | 'keep' | null>(null);
  const { busy, failed, review, answer } = useLoginAnswer(item);
  useAttentionDraft(false, busy);
  if (useOperatorNarrowedByDevice())
    return (
      <p className="notice-actions__elsewhere">{ANSWER_ON_OWNER_DEVICE}</p>
    );
  const { login, ownLogin } = item.source;
  return (
    <>
      <div className="notice-actions">
        <NoticeAction
          type="button"
          className="notice-action--primary"
          disabled={busy}
          onClick={() => (ownLogin ? void answer(true) : setConfirming('mine'))}
        >
          It’s me
        </NoticeAction>
        <NoticeAction
          type="button"
          className="notice-action--secondary"
          disabled={busy}
          onClick={() => setConfirming('keep')}
        >
          Somebody else’s
        </NoticeAction>
      </div>
      <MutationError safeDescription={failed ? OWNER_ANSWER_FAILURE : null} />
      <p className="exact-request__note">
        <LoginOwnerDestination onOpen={onOpen} />
      </p>
      <ConfirmModal
        isOpen={confirming !== null}
        role="alertdialog"
        variant="warning"
        title={
          confirming === 'mine'
            ? `Is ${login} you?`
            : `Is ${login} somebody else?`
        }
        message={
          confirming === 'mine'
            ? confirmOtherLogin(login)
            : `${ownLogin ? ownLoginWarning(login) + ' ' : ''}Station then treats ${login} as another person: chats made under it leave your list, and its automations stay but don’t run. Nothing is deleted.`
        }
        details={
          <LoginOwnerDestination
            onOpen={() => {
              setConfirming(null);
              onOpen?.();
            }}
          />
        }
        confirmLabel={
          confirming === 'mine' ? 'Yes, it’s me' : 'Yes, somebody else’s'
        }
        onConfirm={() => {
          setConfirming(null);
          void answer(confirming === 'mine');
        }}
        onCancel={() => setConfirming(null)}
      />
      {review && (
        <ConfirmWithPasskey
          stationName={stationName}
          reviewUrl={review.reviewUrl}
          onClose={review.close}
        />
      )}
    </>
  );
}

function ApprovalActions({
  item,
  dismissInMenu = false,
  denyOnly = false,
}: {
  item: ApprovalAttentionItem;
  dismissInMenu?: boolean;
  /** Station can't show the whole request, so nobody can allow it from here. */
  denyOnly?: boolean;
}) {
  const recordDecision = useRecordInboxDecision();
  const away = useAway();
  const mutation = useNotificationActionMutation();
  const dismissMutation = useDismissNotificationMutation();
  useAttentionDraft(false, mutation.isPending);
  const livePending = isApprovalLivePending(item);
  useDecisionSurface('attention-approval-actions', livePending);
  // RD-1: the operator through a narrowed device cannot answer here.
  const narrowed = useOperatorNarrowedByDevice();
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
    // A decision answers in place, as every approval action does: the
    // request settles in its chat without taking the person there.
    publishInboxDecision(
      mutation.mutateAsync({ actionId, id: item.source.notificationId }),
      record,
    );
  };
  const actions = (
    item.source.notificationSource === 'approval-inbox'
      ? actionsFromApprovalDecisions(item.allowedDecisions)
      : item.actions
  ).filter(({ id }) => !denyOnly || id === 'decline');
  if (narrowed && livePending)
    return (
      <p
        className="notice-actions__elsewhere"
        data-approval-controls="elsewhere"
      >
        {ANSWER_ON_OWNER_DEVICE}
      </p>
    );
  return (
    <>
      {denyOnly && (
        <p className="attention-item__detail">
          Station can't show everything it asks for, so it can only be denied
          here.
        </p>
      )}
      <WhileAway away={away} className="notice-actions">
        {actions.map((action) => (
          <NoticeAction
            key={action.id}
            type="button"
            className={`notice-action--${action.variant ?? 'secondary'}`}
            data-allows={action.id === 'decline' ? undefined : ''}
            disabled={away || mutation.isPending}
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
      </WhileAway>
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
          key={requestInstanceKey(item)}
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
      <OpenSessionLink href={item.openHref} label="Open in activity" />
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
  const away = useAway();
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
  useAttentionDraft(false, mutation.isPending);
  return (
    <>
      <WhileAway away={away} className="notice-actions">
        {(reference.allowedDecisions ?? []).map((choice) => {
          const decision = choice.decision;
          if (decision !== 'accept' && decision !== 'decline') return null;
          return (
            <NoticeAction
              key={decision}
              type="button"
              data-allows={decision === 'accept' ? '' : undefined}
              className={
                decision === 'accept'
                  ? 'notice-action--primary'
                  : 'notice-action--danger'
              }
              disabled={
                away ||
                !scope?.isCurrent() ||
                mutation.isPending ||
                mutation.isSuccess
              }
              onClick={() => mutation.mutate(decision)}
            >
              {choice.label}
            </NoticeAction>
          );
        })}
      </WhileAway>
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
  const away = useAway();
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
  useAttentionDraft(Boolean(answer), mutation.isPending);
  return (
    <>
      <form
        className="attention-answer"
        onSubmit={(event) => {
          event.preventDefault();
          if (answer.trim() && !away) mutation.mutate(answer);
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
        <WhileAway away={away} className="notice-actions">
          <NoticeAction
            type="submit"
            className="notice-action--primary"
            disabled={
              away || !answer.trim() || mutation.isPending || mutation.isSuccess
            }
          >
            Send answer
          </NoticeAction>
        </WhileAway>
      </form>
      <MutationError error={mutation.error} />
    </>
  );
}

function NeedsInputAction({
  item,
  chatLinked,
  gone,
  onOpen,
  onAnswered,
}: {
  item: NeedsInputAttentionItem;
  chatLinked: boolean;
  gone: boolean;
  onOpen?: () => void;
  onAnswered?: () => void;
}) {
  return item.requestType === 'input' && item.inputReference ? (
    <ScopedInputReply
      item={{ ...item, inputReference: item.inputReference }}
      chatLinked={chatLinked}
      gone={gone}
      onOpen={onOpen}
      onAnswered={onAnswered}
    />
  ) : (
    <LegacyNeedsInputAction item={item} />
  );
}
function ScopedInputReply({
  item,
  chatLinked,
  gone,
  onOpen,
  onAnswered,
}: {
  chatLinked: boolean;
  gone: boolean;
  onOpen?: () => void;
  onAnswered?: () => void;
  item: NeedsInputAttentionItem & { inputReference: AttentionRequestReference };
}) {
  const scope = useHostRequestAuthorityScope();
  const mobile = useIsMobile();
  return (
    <>
      {scope?.isCurrent() ? (
        <LazyBoundary
          key={`${scope.apiBase}:${scope.authorityKey}:${item.source.threadId}`}
          load={loadNeedsInputReply}
          componentProps={{ item, scope, onAnswered, gone }}
          pending={
            <div
              className="attention-answer attention-answer--room"
              data-phone={mobile || undefined}
            >
              <SkeletonBlock
                count={1}
                label="Loading answer controls"
                className="attention-item__waiting"
              />
            </div>
          }
        />
      ) : (
        <p role="status">Connect to this Station to answer.</p>
      )}
      {!chatLinked && <InboxOpenChat href={item.openHref} onOpen={onOpen} />}
    </>
  );
}
function LegacyNeedsInputAction({ item }: { item: NeedsInputAttentionItem }) {
  return (
    <OpenSessionLink
      href={item.openHref}
      label={item.interrupted ? 'Continue in chat' : 'Answer'}
    />
  );
}

function OpenSessionAction({ item }: { item: ReviewPendingAttentionItem }) {
  return (
    <a className="attention-open-link" href={item.openHref}>
      Open chat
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
  const { recovery } = explainSessionFailure(item);
  // Opening the chat leaves the row: only the sign-in settles it.
  if (item.signInNeeded && item.engine)
    return (
      <>
        <EngineSignInButton
          variant="primary"
          engineId={item.engine}
          engineName={signInNeededName(item)}
        />
        <OpenSessionLink href={item.openHref} label="Open chat" />
      </>
    );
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
      {recovery === 'providers' && (
        <ProviderAmbiguityRecovery
          target="active-station"
          className="attention-open-link"
          onOpen={(href) =>
            void openThenAcknowledge({
              acknowledge: () => mutation.mutateAsync(item.id),
              navigate: () => navigateToAttentionTarget(href),
            })
          }
        />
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
        {item.kind === 'pull-request-feedback' && <CheckGlyph />}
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
  showRunLink = true,
  authority,
}: {
  item: GateRouteBackAttentionItem | GateBlockedAttentionItem;
  showRunLink?: boolean;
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
      {showRunLink && (
        <OneStepThere href={item.openHref} label="Open the run" />
      )}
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
 * An entry that is settled somewhere else: a stopped run on its page, which
 * shows everything that is missing, and an agent's question in its Task. The
 * entry says what it is about and has the one step there.
 */
function OneStepThere({
  href,
  label,
  onOpen,
  className = 'attention-open-link',
}: {
  href: string;
  label: string;
  onOpen?: () => void;
  className?: string;
}) {
  return (
    <a
      className={className}
      href={href}
      onClick={(event) => {
        if (!isPlainLeftClick(event)) return;
        event.preventDefault();
        navigateToAttentionTarget(href);
        onOpen?.();
      }}
    >
      {label}
    </a>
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
  label = 'Open chat',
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
