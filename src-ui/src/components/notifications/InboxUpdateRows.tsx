import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import {
  BLOCKING_NOTIFICATION_CATEGORIES,
  type Notification,
  notificationSessionHref,
} from '@kontourai/station-contracts/notification';
import { useNotificationActionMutation } from '@kontourai/station-sdk';
import { useEngineAccountsQuery } from '@kontourai/station-sdk/engine-accounts';
import { useEngineSignInQuery } from '@kontourai/station-sdk/engine-sign-in';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { type ReactNode } from 'react';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import { useDeveloperFeatures } from '../../hooks/useDeveloperFeatures';
import { useNotificationAnswerability } from '../../hooks/useNotificationAnswerability';
import {
  activateNotification,
  agentAttributionLabel,
  notificationOpenTarget,
} from '../../lib/notification-activation';
import { notificationOpenTarget as parseOpenTarget } from '../../lib/notificationOpen';
import {
  attentionKindLabel,
  explainSessionFailure,
  isFlowGateKind,
} from '../../utils/attention';
import {
  isPlainLeftClick,
  navigateToAttentionTarget,
} from '../../utils/attentionOpen';
import { notificationCategoryLabel } from '../../utils/notificationLabels';
import {
  notificationBody,
  notificationDetail,
  notificationSessionTitle,
} from '../../utils/notifications';
import { Button } from '../Button';
import { undoPendingAction } from '../undo/undoable-actions';
import { DecisionError } from './DecisionError';
import type { InboxUpdate, useInboxUpdateCompletion } from './inbox-updates';
import { InboxContextLine, useInboxContext } from './inboxContext';
import {
  attentionKindMark,
  notificationMark,
  withEngineMark,
} from './inboxPresentation';
import { NoticeAction } from './NoticeAction';
import { NotificationHistoryRow } from './NotificationHistoryRow';
import type { RowMenuItem } from './RowMenu';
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
  inlineUndo = false,
  focusedNotificationId,
  onOpen,
  onManagementStart,
  deliveryFlag,
}: {
  rows: readonly InboxUpdate[];
  inbox: AttentionInboxController;
  completion: ReturnType<typeof useInboxUpdateCompletion>;
  inlineUndo?: boolean;
  focusedNotificationId?: string;
  onOpen?: () => void;
  onManagementStart?: () => void;
  deliveryFlag?: (notification: Notification) => ReactNode;
}) {
  const context = useInboxContext();
  const answerabilityFor = useNotificationAnswerability();
  const snooze = useInboxSnooze();
  const authority = inbox.authority;
  const { flow } = useDeveloperFeatures();
  if (!authority?.isCurrent()) return null;
  return rows.map((row) => {
    const key = completion.key(row);
    const phase = completion.phase(row);
    if (phase) {
      return inlineUndo ? (
        <div className="notification-history__done" key={key}>
          <span role="status">
            {phase === 'pending' ? 'Marked done' : 'Saving…'}
          </span>
          {phase === 'pending' && (
            <Button
              variant="ghost"
              tone="link"
              size="sm"
              onClick={() => {
                onManagementStart?.();
                undoPendingAction(key);
              }}
            >
              Undo
            </Button>
          )}
        </div>
      ) : null;
    }
    const menuItems: RowMenuItem[] = [];
    if (completion.eligible(row)) {
      menuItems.push({
        id: 'dismiss',
        label: 'Mark done',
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
      const answerability = answerabilityFor(notification);
      return (
        <NotificationUpdateRow
          key={key}
          notification={notification}
          authority={authority}
          menuItems={menuItems}
          onManagementStart={onManagementStart}
          onOpen={onOpen}
          focused={notification.id === focusedNotificationId}
          answerability={
            answerability.status === 'unknown' ||
            answerability.status === 'unanswerable'
              ? answerability.notice
              : undefined
          }
          context={context.forNotification(notification)}
          deliveryFlag={deliveryFlag?.(notification)}
        />
      );
    }
    const item = row.item;
    const failure =
      item.kind === 'session-failed' ? explainSessionFailure(item) : undefined;
    const chat =
      'openHref' in item && (flow || !isFlowGateKind(item.kind))
        ? item.openHref
        : undefined;
    const action =
      failure?.action ??
      (chat
        ? {
            href: chat,
            label:
              item.kind === 'setup-incomplete'
                ? 'Open providers'
                : isFlowGateKind(item.kind)
                  ? 'Open Flow'
                  : 'Open chat',
          }
        : undefined);
    const next = action ? (
      <UpdateLink {...action} authority={authority} onOpen={onOpen} />
    ) : undefined;
    const mark = attentionKindMark(item.kind);
    return (
      <NotificationHistoryRow
        key={key}
        items={menuItems}
        onManagementStart={onManagementStart}
        title={item.title}
        label={attentionKindLabel(item.kind)}
        mark={
          item.kind === 'session-failed'
            ? withEngineMark(mark, item.engine)
            : mark
        }
        updatedAt={item.updatedAt}
        openAction={
          failure?.signInEngine ? (
            <EngineSignInStep
              engine={failure.signInEngine}
              authority={authority}
              onOpen={onOpen}
              fallback={next}
            />
          ) : (
            next
          )
        }
      >
        {(failure?.cause ?? item.body) && (
          <div
            className="notification-history__detail"
            data-testid={failure ? 'attention-cause' : undefined}
          >
            {failure?.cause ?? item.body}
          </div>
        )}
        {failure?.details && (
          <details
            className="notification-history__raw"
            data-testid="attention-raw"
          >
            <summary>Details</summary>
            <p>{failure.details}</p>
          </details>
        )}
        <InboxContextLine parts={context.forAttention(item)} />
      </NotificationHistoryRow>
    );
  });
}

function UpdateLink({
  href,
  label,
  authority,
  onOpen,
}: {
  href: string;
  label: string;
  authority: Scope;
  onOpen?: () => void;
}) {
  return (
    <a
      href={href}
      className="notification-history__action"
      onClick={(event) => {
        if (!isPlainLeftClick(event)) return;
        event.preventDefault();
        if (!authority.isCurrent()) return;
        navigateToAttentionTarget(href);
        onOpen?.();
      }}
    >
      {label}
    </a>
  );
}

function EngineSignInStep({
  engine,
  authority,
  onOpen,
  fallback,
}: {
  engine: string;
  authority: Scope;
  onOpen?: () => void;
  fallback: ReactNode;
}) {
  const credential = ['codex', 'claude', 'muse'].includes(engine);
  const current = authority.isCurrent();
  const accounts = useEngineAccountsQuery(
    engine,
    authority,
    credential && current,
  );
  const signIn = useEngineSignInQuery(
    engine,
    authority,
    !credential && current,
  );
  const allowed = credential
    ? !accounts.isError &&
      accounts.data?.accounts.some(
        (account) =>
          account.ref === accounts.data?.activeProfileRef &&
          account.signInAllowed === true,
      )
    : !signIn.isError && signIn.data?.allowed.signIn === true;
  return allowed && current ? (
    <UpdateLink
      href={`/customize/engines/${encodeURIComponent(engine)}`}
      label={`Sign in to ${engineDisplayLabel(engine) ?? engine}`}
      authority={authority}
      onOpen={onOpen}
    />
  ) : (
    fallback
  );
}

function NotificationUpdateRow({
  notification,
  authority,
  menuItems,
  onManagementStart,
  onOpen,
  focused,
  answerability,
  context,
  deliveryFlag,
}: {
  notification: Notification;
  authority: Scope;
  menuItems: readonly RowMenuItem[];
  onManagementStart?: () => void;
  onOpen?: () => void;
  focused: boolean;
  answerability?: string;
  context: ReturnType<ReturnType<typeof useInboxContext>['forNotification']>;
  deliveryFlag?: ReactNode;
}) {
  const action = useNotificationActionMutation();
  const envelope = readNotificationEnvelope(notification);
  const target = envelope && notificationOpenTarget(envelope);
  const threadId =
    notification.metadata?.sessionId ?? notification.metadata?.threadId;
  const rawLink = notification.metadata?.link;
  const link =
    typeof rawLink === 'string' && parseOpenTarget(rawLink)
      ? rawLink
      : undefined;
  const declaredAction = notification.actions?.[0];
  const scheduler =
    notification.source === 'scheduler' &&
    ['job-failure', 'external-monitor', 'scheduler-unhealthy'].includes(
      notification.category,
    ) &&
    declaredAction?.id === 'view-scheduler';
  const blocking =
    Object.values(BLOCKING_NOTIFICATION_CATEGORIES).some(
      (category) => notification.category === category,
    ) || notification.source === 'approval-inbox';
  const sessionTitle = notificationSessionTitle(notification);
  const title = sessionTitle ?? notification.title;
  const body = sessionTitle ? undefined : notificationBody(notification);
  const detail = notificationDetail(notification);
  const execute = () => {
    if (
      !declaredAction ||
      blocking ||
      !authority.isCurrent() ||
      action.isPending
    )
      return;
    action.mutate(
      {
        id: notification.id,
        actionId: declaredAction.id,
        requestScope: authority,
      },
      {
        onSuccess: () => {
          if (!scheduler || !authority.isCurrent()) return;
          navigateToAttentionTarget('/automations');
          onOpen?.();
        },
      },
    );
  };
  let next: ReactNode;
  if (scheduler) {
    next = (
      <NoticeAction
        className="notification-history__action"
        onClick={execute}
        disabled={action.isPending}
      >
        Open Automations
      </NoticeAction>
    );
  } else if (target) {
    const query = new URLSearchParams(target.params).toString();
    next = (
      <a
        className="notification-history__action"
        href={query ? `${target.path}?${query}` : target.path}
        onClick={(event) => {
          if (!isPlainLeftClick(event)) return;
          event.preventDefault();
          if (!authority.isCurrent()) return;
          void activateNotification(notification, undefined, authority);
          onOpen?.();
        }}
      >
        {target.params?.chat || target.params?.session ? 'Open chat' : 'Open'}
      </a>
    );
  } else if (typeof threadId === 'string' && threadId) {
    next = (
      <UpdateLink
        href={notificationSessionHref({ sessionId: threadId })}
        label="Open chat"
        authority={authority}
        onOpen={onOpen}
      />
    );
  } else if (declaredAction && !blocking) {
    next = (
      <NoticeAction
        className="notification-history__action"
        onClick={execute}
        disabled={action.isPending}
      >
        {declaredAction.label}
      </NoticeAction>
    );
  } else if (link) {
    next = (
      <UpdateLink
        href={link}
        label="Open"
        authority={authority}
        onOpen={onOpen}
      />
    );
  }
  return (
    <NotificationHistoryRow
      items={menuItems}
      title={title}
      label={notificationCategoryLabel(notification.category)}
      mark={notificationMark(notification)}
      updatedAt={notification.updatedAt}
      focused={focused}
      onManagementStart={onManagementStart}
      openAction={next}
    >
      {body && <div className="notification-history__detail">{body}</div>}
      {detail && <div className="notification-history__detail">{detail}</div>}
      {answerability && (
        <div
          className="notification-history__detail"
          data-testid="notification-answerability"
        >
          {answerability}
        </div>
      )}
      {envelope?.source.kind === 'agent' &&
        !context.some((part) => part.kind === 'agent') && (
          <div className="notification-history__detail">
            {agentAttributionLabel(envelope.source)}
          </div>
        )}
      <InboxContextLine parts={context} compact />
      {deliveryFlag}
      {action.error && <DecisionError error={action.error} />}
    </NotificationHistoryRow>
  );
}
