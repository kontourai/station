import type { PullRequestFeedbackAttentionItem } from '@kontourai/station-contracts/attention';
import { type ReactNode } from 'react';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import { useMaySignInEngine } from '../../hooks/useMaySignInEngine';
import { explainSessionFailure, isFlowGateKind } from '../../utils/attention';
import { navigateToAttentionTarget } from '../../utils/attentionOpen';
import { attentionKindLabel } from '../../utils/notificationLabels';
import { describeStationFailure } from '../../utils/stationFailure';
import type { AnchoredMenuAction } from '../AnchoredMenuActions';
import { GateReEvaluateAction } from '../attention/AttentionCard';
import {
  ACKNOWLEDGE_ATTENTION_ACTION,
  DISMISS_NOTIFICATION_ACTION,
} from '../attention/notificationRowActions';
import { SessionFailureFacts } from '../attention/SessionFailureFacts';
import {
  PULL_REQUEST_FEEDBACK_READER_REMEDY,
  usePullRequestFeedbackChange,
} from '../attention/usePullRequestFeedbackChange';
import { EngineSignInButton } from '../engine-sign-in/EngineSignInButton';
import {
  CheckGlyph,
  MessageGlyph,
  PullRequestGlyph,
  SendGlyph,
  ToggleOffGlyph,
} from '../icons/Glyph';
import { ProviderAmbiguityRecovery } from '../ProviderAmbiguityRecovery';
import { ErrorState } from '../state';
import { InboxDeliveryFlag } from './InboxDeliveryFlag';
import {
  type InboxUpdate,
  type useInboxUpdateCompletion,
} from './inbox-updates';
import {
  InboxContextLine,
  type InboxContextPart,
  useInboxContext,
} from './inboxContext';
import { attentionKindMark, withEngineMark } from './inboxPresentation';
import { NoticeAction } from './NoticeAction';
import { NotificationHistoryItem, UpdateLink } from './NotificationHistoryItem';
import { NotificationHistoryRow } from './NotificationHistoryRow';
import {
  isDeferredNotification,
  snoozeMenuItems,
  useInboxSnooze,
} from './snooze';
import './NotificationHistory.css';

type Scope = NonNullable<AttentionInboxController['authority']>;

export function InboxUpdateRows({
  rows,
  inbox,
  completion,
  onOpen,
  onManagementStart,
}: {
  rows: readonly InboxUpdate[];
  inbox: AttentionInboxController;
  completion: ReturnType<typeof useInboxUpdateCompletion>;
  onOpen?: () => void;
  onManagementStart?: () => void;
}) {
  const context = useInboxContext();
  const snooze = useInboxSnooze();
  const authority = inbox.authority;
  if (!authority?.isCurrent()) return null;
  return rows.map((row) => {
    const key = completion.key(row);
    if (completion.phase(row)) return null;
    const menuItems: AnchoredMenuAction[] = [];
    if (completion.eligible(row)) {
      menuItems.push({
        id: 'dismiss',
        label:
          row.kind === 'attention'
            ? ACKNOWLEDGE_ATTENTION_ACTION.label
            : DISMISS_NOTIFICATION_ACTION.label,
        icon: <CheckGlyph />,
        onSelect: () => completion.offer([row]),
      });
    }
    if (snooze.enabled) {
      if (row.kind === 'attention')
        menuItems.push(
          ...snoozeMenuItems(
            (until) => snooze.attention(row.item, until),
            snooze.pending,
          ),
        );
      else if (
        (row.item.status === 'delivered' || row.item.status === 'pending') &&
        !isDeferredNotification(row.item)
      )
        menuItems.push(
          ...snoozeMenuItems(
            (until) => snooze.notification(row.item, until),
            snooze.pending,
          ),
        );
    }
    if (row.kind === 'notification') {
      const notification = row.item;
      return (
        <NotificationHistoryItem
          key={key}
          notification={notification}
          authority={authority}
          menuItems={menuItems}
          onManagementStart={onManagementStart}
          onOpen={onOpen}
          context={context.forNotification(notification)}
          deliveryFlag={
            <InboxDeliveryFlag
              notification={notification}
              authority={authority}
            />
          }
        />
      );
    }
    const item = row.item;
    if (item.kind === 'pull-request-feedback') {
      return (
        <PullRequestFeedbackUpdate
          key={key}
          item={item}
          authority={authority}
          context={context.forAttention(item)}
          menuItems={menuItems}
          onOpen={onOpen}
          onManagementStart={onManagementStart}
        />
      );
    }
    const canReevaluate =
      item.kind === 'gate-route-back' || item.kind === 'gate-blocked';
    const failure =
      item.kind === 'session-failed' ? explainSessionFailure(item) : undefined;
    const chat = 'openHref' in item ? item.openHref : undefined;
    const action = chat
      ? {
          href: chat,
          label:
            item.kind === 'setup-incomplete'
              ? 'Open providers'
              : ['follow-up-due', 'notice'].includes(item.kind)
                ? 'Open'
                : 'environmentKind' in item && item.environmentKind === 'peer'
                  ? 'Open task'
                  : isFlowGateKind(item.kind)
                    ? 'Open the run'
                    : 'Open chat',
        }
      : undefined;
    const next = action ? (
      <UpdateLink {...action} authority={authority} onOpen={onOpen} />
    ) : undefined;
    const mark = attentionKindMark(item);
    return (
      <NotificationHistoryRow
        key={key}
        items={menuItems}
        onManagementStart={onManagementStart}
        title={item.title}
        label={attentionKindLabel(item)}
        mark={
          item.kind === 'session-failed'
            ? withEngineMark(mark, item.engine)
            : mark
        }
        updatedAt={item.updatedAt}
        openAction={
          canReevaluate ? (
            <>
              <GateReEvaluateAction
                item={item}
                showRunLink={false}
                authority={authority}
              />
              <UpdateLink
                href={item.openHref}
                label="Open the run"
                authority={authority}
                onOpen={onOpen}
              />
            </>
          ) : failure?.recovery === 'providers' ? (
            <ProviderAmbiguityRecovery
              target="active-station"
              className="notification-history__action"
              onOpen={(href) => {
                if (!authority.isCurrent()) return;
                navigateToAttentionTarget(href);
                onOpen?.();
              }}
            />
          ) : failure?.signInEngine ? (
            <EngineSignInStep
              engine={failure.signInEngine}
              authority={authority}
              fallback={next}
            />
          ) : (
            next
          )
        }
      >
        {(failure?.cause ?? item.body) && (
          <div
            className={`notification-history__detail${failure ? ' notification-history__detail--cause' : ''}`}
            data-testid={failure ? 'attention-cause' : undefined}
          >
            {failure?.cause ?? item.body}
          </div>
        )}
        {item.kind === 'session-failed' && (
          <SessionFailureFacts
            item={item}
            className="notification-history__detail"
          />
        )}
        {failure && (failure.details || failure.cause.length > 150) && (
          <details
            className="notification-history__raw"
            data-testid="attention-raw"
          >
            <summary>Details</summary>
            <p>{failure.details ?? failure.cause}</p>
          </details>
        )}
        <InboxContextLine parts={context.forAttention(item)} />
      </NotificationHistoryRow>
    );
  });
}

function PullRequestFeedbackUpdate({
  item,
  authority,
  context,
  menuItems,
  onOpen,
  onManagementStart,
}: {
  item: PullRequestFeedbackAttentionItem;
  authority: Scope;
  context: readonly InboxContextPart[];
  menuItems: readonly AnchoredMenuAction[];
  onOpen?: () => void;
  onManagementStart?: () => void;
}) {
  const { change, sendAgain } = usePullRequestFeedbackChange(item, authority);
  const items: AnchoredMenuAction[] = [];
  if (sendAgain) {
    items.push({
      id: 'open-chat',
      icon: <MessageGlyph />,
      label: 'Open chat',
      onSelect: () => {
        if (!authority.isCurrent()) return;
        navigateToAttentionTarget(item.openHref);
        onOpen?.();
      },
    });
  }
  const pullRequestUrl = item.pullRequestUrl;
  if (pullRequestUrl && /^https?:\/\//i.test(pullRequestUrl)) {
    items.push({
      id: 'open-pull-request',
      icon: <PullRequestGlyph />,
      label: 'Open pull request',
      onSelect: () => {
        if (authority.isCurrent())
          window.open(pullRequestUrl, '_blank', 'noopener,noreferrer');
      },
    });
  }
  if (item.viewerMayChange) {
    items.push({
      id: 'turn-off-feedback',
      icon: <ToggleOffGlyph />,
      label: 'Turn off agent feedback',
      disabled: change.isPending,
      onSelect: () => change.mutate('turn-off'),
    });
  }
  return (
    <NotificationHistoryRow
      items={[...items, ...menuItems]}
      title={item.title}
      label={attentionKindLabel(item)}
      mark={attentionKindMark(item)}
      updatedAt={item.updatedAt}
      onManagementStart={onManagementStart}
      openAction={
        sendAgain ? (
          <NoticeAction
            className="notification-history__action"
            pending={change.isPending && change.variables === 'send-again'}
            disabled={change.isPending}
            onClick={() => change.mutate('send-again')}
          >
            <SendGlyph />
            Send again
          </NoticeAction>
        ) : (
          <UpdateLink
            href={item.openHref}
            label="Open chat"
            icon={<MessageGlyph />}
            authority={authority}
            onOpen={onOpen}
          />
        )
      }
    >
      {item.body && (
        <div className="notification-history__detail">{item.body}</div>
      )}
      {!item.viewerMayChange && (
        <p className="notification-history__detail">
          {PULL_REQUEST_FEEDBACK_READER_REMEDY}
        </p>
      )}
      {change.error && (
        <ErrorState
          className="attention-error"
          variant="compact"
          mark="glyph"
          title={describeStationFailure(change.error).body}
        />
      )}
      <InboxContextLine parts={context} />
    </NotificationHistoryRow>
  );
}

function EngineSignInStep({
  engine,
  authority,
  fallback,
}: {
  engine: string;
  authority: Scope;
  fallback: ReactNode;
}) {
  return useMaySignInEngine(engine, authority) ? (
    <EngineSignInButton engineId={engine} size="sm" fallback={fallback} />
  ) : (
    fallback
  );
}
