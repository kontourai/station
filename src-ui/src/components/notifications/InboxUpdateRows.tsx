import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { Notification } from '@kontourai/station-contracts/notification';
import { useEngineAccountsQuery } from '@kontourai/station-sdk/engine-accounts';
import { useEngineSignInQuery } from '@kontourai/station-sdk/engine-sign-in';
import { type ReactNode } from 'react';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import { useDeveloperFeatures } from '../../hooks/useDeveloperFeatures';
import { useNotificationAnswerability } from '../../hooks/useNotificationAnswerability';
import {
  attentionKindLabel,
  explainSessionFailure,
  isFlowGateKind,
} from '../../utils/attention';
import { navigateToAttentionTarget } from '../../utils/attentionOpen';
import { GateReEvaluateAction } from '../attention/AttentionCard';
import { Button } from '../Button';
import { undoPendingAction } from '../undo/undoable-actions';
import type { InboxUpdate, useInboxUpdateCompletion } from './inbox-updates';
import { InboxContextLine, useInboxContext } from './inboxContext';
import { attentionKindMark, withEngineMark } from './inboxPresentation';
import { NotificationHistoryItem, UpdateLink } from './NotificationHistoryItem';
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
          <span className="notification-history__done-label" role="status">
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
        <NotificationHistoryItem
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
    const canReevaluate =
      item.kind === 'gate-route-back' || item.kind === 'gate-blocked';
    if (canReevaluate && flow) {
      menuItems.unshift({
        id: 'open-flow',
        label: 'Open flow console',
        onSelect: () => {
          if (!authority.isCurrent()) return;
          navigateToAttentionTarget(item.openHref);
          onOpen?.();
        },
      });
    }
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
          canReevaluate ? (
            <GateReEvaluateAction
              item={item}
              showConsoleLink={false}
              authority={authority}
            />
          ) : failure?.signInEngine ? (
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
            className={`notification-history__detail${failure ? ' notification-history__detail--cause' : ''}`}
            data-testid={failure ? 'attention-cause' : undefined}
          >
            {failure?.cause ?? item.body}
          </div>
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
