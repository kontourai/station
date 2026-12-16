import { actionsFromApprovalDecisions } from '@kontourai/station-contracts/notification';
import type { AttentionItem } from '@kontourai/station-sdk';
import type { MouseEvent, ReactNode } from 'react';
import { useDeveloperFeatures } from '../../hooks/useDeveloperFeatures';
import { explainSessionFailure, isFlowGateKind } from '../../utils/attention';
import {
  isPlainLeftClick,
  navigateToAttentionTarget,
} from '../../utils/attentionOpen';
import { attentionKindLabel } from '../../utils/notificationLabels';
import {
  isPeerHostedAttentionItem,
  peerAttentionElsewhereText,
} from '../../utils/peerAttention';
import {
  InboxContextLine,
  type InboxContextPart,
} from '../notifications/inboxContext';
import {
  attentionKindMark,
  withEngineMark,
} from '../notifications/inboxPresentation';
import { NoticeAction } from '../notifications/NoticeAction';
import { NotificationHistoryRow } from '../notifications/NotificationHistoryRow';
import type { RowMenuItem } from '../notifications/RowMenu';
import { ExactRequestInline } from './ExactRequestInline';
import {
  ACKNOWLEDGE_ATTENTION_ACTION,
  DISMISS_NOTIFICATION_ACTION,
} from './notificationRowActions';
import { SessionFailureFacts } from './SessionFailureFacts';

export function AttentionHistoryItem({
  item,
  isPending,
  isDismissPending,
  onAction,
  onClose,
  onMarkDone,
  onDismiss,
  context = [],
  feedback,
  menuItems = [],
  onManagementStart,
}: {
  item: AttentionItem;
  isPending: boolean;
  isDismissPending: boolean;
  onAction: (notificationId: string, actionId: string) => void;
  onClose: () => void;
  /** Mark a failed Session done: the shared, undoable acknowledgement. */
  onMarkDone: (item: AttentionItem) => void;
  onDismiss: (notificationId: string) => void;
  /** Station · Project · Chat · Agent · Engine, from `useInboxContext`. */
  context?: readonly InboxContextPart[];
  /** This row's own action outcome (an error with its recovery), if any. */
  feedback?: ReactNode;
  /** Extra items for the row's ⋯ menu (snooze), before its dismiss. */
  menuItems?: readonly RowMenuItem[];
  onManagementStart?: () => void;
}) {
  /*
   * archive#3203: this row used to be the kind eyebrow and the title, and
   * nothing else — so the projection's `body` (the failure's own cause) and
   * `updatedAt` were both carried to this surface and dropped. The body, the
   * time and now the context line are the same fields `AttentionCard` and
   * `NotificationHistoryItem` render, in the same layout, so the kinds of row
   * in one popover cannot drift apart.
   *
   * Layout: the meta line ends in the time and the row's ⋯ menu (snooze,
   * dismiss) on every row; the footer holds only the row's actions, right
   * aligned with the primary one last, and is absent when there are none.
   */
  const openOnly =
    item.kind === 'approval' &&
    item.source.notificationSource === 'approval-inbox' &&
    !item.allowedDecisions?.length;
  const exactRequest =
    item.kind === 'approval' && item.allowedDecisions
      ? item.requestReference
      : undefined;
  // archive#1914: a failed session has no notification to delete; its
  // dismissal acknowledges this version of the failure. The host holds that
  // write behind an Undo, the same one the Notifications page offers. It is
  // housekeeping, so it lives in the ⋯ menu and, on a phone, the swipe
  // shortcut (the row's `dismiss` slot); the footer keeps the next step.
  const markDone: RowMenuItem = {
    id: 'dismiss',
    label: ACKNOWLEDGE_ATTENTION_ACTION.label,
    onSelect: () => onMarkDone(item),
  };
  const rowItems: RowMenuItem[] = openOnly
    ? []
    : item.kind === 'approval'
      ? [
          {
            id: 'dismiss',
            label: DISMISS_NOTIFICATION_ACTION.label,
            disabled: isDismissPending,
            onSelect: () => onDismiss(item.source.notificationId),
          },
          ...menuItems,
        ]
      : item.kind === 'session-failed'
        ? [...menuItems, markDone]
        : [...menuItems];
  // Same rule as the live card's `OpenFlowConsoleLink`.
  const { flow } = useDeveloperFeatures();
  const opensFlowConsole = isFlowGateKind(item.kind);
  const failure =
    item.kind === 'session-failed' ? explainSessionFailure(item) : null;
  const href = flow || !opensFlowConsole ? item.openHref : undefined;
  const follow = (event: MouseEvent<HTMLAnchorElement>, target: string) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    navigateToAttentionTarget(target);
    onClose();
  };
  const title = href ? (
    <a
      className="notification-row-title-link"
      href={href}
      onClick={(event) => follow(event, href)}
    >
      {item.title}
    </a>
  ) : (
    item.title
  );
  const recoveryAction = failure?.action;
  const recovery = recoveryAction && (
    <a
      className="notification-history__action"
      href={recoveryAction.href}
      onClick={(event) => follow(event, recoveryAction.href)}
    >
      {recoveryAction.label}
    </a>
  );
  // A failed row's one footer action is its next step: the cause's own
  // recovery when the failure names one, otherwise the session itself.
  const failedNextStep =
    item.kind === 'session-failed'
      ? (recovery ??
        (href ? (
          <a
            className="notification-history__action"
            href={href}
            onClick={(event) => follow(event, href)}
          >
            Open session
          </a>
        ) : undefined))
      : undefined;
  const kindMark = attentionKindMark(item.kind);
  return (
    <NotificationHistoryRow
      items={rowItems}
      onManagementStart={onManagementStart}
      title={title}
      label={attentionKindLabel(item.kind)}
      mark={
        item.kind === 'session-failed'
          ? withEngineMark(kindMark, item.engine)
          : kindMark
      }
      updatedAt={item.updatedAt}
      openAction={failedNextStep}
    >
      {item.kind === 'session-failed' ? (
        <>
          <div
            className="notification-history__detail notification-history__detail--cause"
            data-testid="attention-cause"
          >
            {failure?.cause}
          </div>
          <SessionFailureFacts
            item={item}
            className="notification-history__detail"
          />
          {failure?.details && (
            <details
              className="notification-history__raw"
              data-testid="attention-raw"
            >
              <summary>Details</summary>
              <p>{failure.details}</p>
            </details>
          )}
        </>
      ) : (
        item.body && (
          <div className="notification-history__detail">{item.body}</div>
        )
      )}
      {/* The popover offers no reply, but its row must not read as one
            to answer here: say where, as the inbox card and detail do. */}
      {isPeerHostedAttentionItem(item) && (
        <div
          className="notification-history__detail"
          data-testid="attention-peer-elsewhere"
        >
          {peerAttentionElsewhereText(item.environmentName)}
        </div>
      )}
      <InboxContextLine parts={context} compact />
      {feedback}
      {exactRequest ? (
        <ExactRequestInline
          reference={exactRequest}
          openHref={item.openHref}
          onOpen={onClose}
        />
      ) : (
        <div className="notification-history__footer-row">
          <div className="notification-history__actions">
            {openOnly && href && (
              <a
                className="notification-history__action"
                href={href}
                onClick={(event) => follow(event, href)}
              >
                Open
              </a>
            )}
            {item.kind === 'needs_input' &&
              item.inputReference &&
              !isPeerHostedAttentionItem(item) &&
              href && (
                <a
                  className="notification-history__action"
                  href={href}
                  onClick={(event) => follow(event, href)}
                >
                  Reply
                </a>
              )}
            {/* Only reached without an exact request: that one answers
                  through its inline decision, never this generic action. */}
            {item.kind === 'approval' &&
              (item.source.notificationSource === 'approval-inbox'
                ? actionsFromApprovalDecisions(item.allowedDecisions)
                : item.actions
              ).map((action) => (
                <NoticeAction
                  key={action.id}
                  type="button"
                  className={`notification-history__action notice-action--${action.variant ?? 'secondary'}`}
                  data-variant={action.variant ?? 'secondary'}
                  onClick={() =>
                    onAction(item.source.notificationId, action.id)
                  }
                  disabled={isPending}
                >
                  {action.label}
                </NoticeAction>
              ))}
          </div>
        </div>
      )}
    </NotificationHistoryRow>
  );
}
