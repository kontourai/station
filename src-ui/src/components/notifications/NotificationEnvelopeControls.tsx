import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import type {
  Notification,
  NotificationSource,
} from '@kontourai/station-contracts/notification';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import {
  activateNotification,
  agentAttributionLabel,
  notificationOpenTarget,
} from '../../lib/notification-activation';
import {
  createNotificationPreferencesClient,
  type NotificationMuteTarget,
} from '../../lib/notification-preferences-client';
import { isPlainLeftClick } from '../../utils/attentionOpen';
import { notificationSessionTitle } from '../../utils/notifications';
import { LazyProviderAmbiguityRecovery } from '../LazyProviderAmbiguityRecovery';
import { NoticeAction } from './NoticeAction';

/**
 * Inbox row additions for an enveloped notification (#2587): who sent it,
 * and its available mute actions. Renders nothing for a legacy record.
 *
 * Mute is feature-detected: it appears only once the preferences route has
 * answered (#2586). On a Station without it the buttons are absent rather
 * than offering an action that cannot work.
 */
export function NotificationEnvelopeControls({
  notification,
  showAttribution = true,
  detailClassName,
  actionsClassName,
  actionClassName,
}: {
  notification: Pick<Notification, 'id' | 'metadata' | 'body'>;
  showAttribution?: boolean;
  detailClassName: string;
  actionsClassName: string;
  actionClassName: string;
}) {
  const envelope = readNotificationEnvelope(notification);
  if (!envelope) return null;
  if (
    notification.body &&
    envelope.audience.kind === 'session-readers' &&
    notification.metadata?.failureCode === MODEL_PROVIDER_AMBIGUOUS_CODE
  ) {
    return (
      <LazyProviderAmbiguityRecovery
        target="active-station"
        className={actionClassName}
      />
    );
  }
  if (envelope.source.kind !== 'agent') return null;
  return (
    <div data-testid="notification-envelope-controls">
      {showAttribution && (
        <div className={detailClassName} data-testid="notification-attribution">
          {agentAttributionLabel(envelope.source)}
        </div>
      )}
      <div className={actionsClassName}>
        <MuteActions
          source={envelope.source}
          actionClassName={actionClassName}
        />
      </div>
    </div>
  );
}

function MuteActions({
  source,
  actionClassName,
}: {
  source: Extract<NotificationSource, { kind: 'agent' }>;
  actionClassName: string;
}) {
  const { apiBase } = useApiBase();
  const queryClient = useQueryClient();
  const client = useMemo(
    () => createNotificationPreferencesClient({ apiBase }),
    [apiBase],
  );
  const queryKey = ['notification-preferences', apiBase];
  const preferences = useQuery({
    queryKey,
    queryFn: () => client.read(),
    staleTime: 60_000,
  });
  const mute = useMutation({
    mutationFn: (target: NotificationMuteTarget) => client.mute(target),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
  if (preferences.data !== 'ok') return null;
  const targets: Array<{ label: string; target: NotificationMuteTarget }> = [];
  if (source.agent) {
    targets.push({
      label: 'Mute this agent',
      target: { kind: 'agent', agent: source.agent },
    });
  }
  if (source.projectId) {
    targets.push({
      label: 'Mute this project',
      target: { kind: 'project', projectId: source.projectId },
    });
  }
  return (
    <>
      {targets.map(({ label, target }) => (
        <NoticeAction
          key={label}
          type="button"
          className={actionClassName}
          disabled={mute.isPending}
          onClick={() => mute.mutate(target)}
        >
          {label}
        </NoticeAction>
      ))}
      {mute.data && (
        <span role="status">
          {mute.data === 'muted' ? 'Muted' : 'Could not mute'}
        </span>
      )}
    </>
  );
}

export function NotificationTitle({
  notification,
  onOpen,
}: {
  notification: Notification;
  onOpen?: () => void;
}) {
  const envelope = readNotificationEnvelope(notification);
  const target = envelope && notificationOpenTarget(envelope);
  const title = notificationSessionTitle(notification) ?? notification.title;
  if (!target) return title;
  const search = new URLSearchParams(target.params).toString();
  return (
    <a
      className="notification-row-title-link"
      href={search ? `${target.path}?${search}` : target.path}
      onClick={(event) => {
        if (!isPlainLeftClick(event)) return;
        event.preventDefault();
        void activateNotification(notification);
        onOpen?.();
      }}
    >
      {title}
    </a>
  );
}
