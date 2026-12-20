import type { Notification } from '@kontourai/station-contracts/notification';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { toastStore } from '../contexts/ToastContext';
import {
  activateNotification,
  agentAttributionLabel,
  notificationOpenTarget,
} from './notification-activation';

/**
 * The in-app toast for a delivered enveloped notification (#2587): the same
 * text as any other delivery, plus who sent it and an Open that goes to its
 * target and records the read. Loaded lazily so the envelope reader stays
 * out of the entry chunk; an invalid envelope falls back to the plain toast.
 *
 * Mute is not offered here: the toast handler runs outside any connection
 * context, and the inbox rows (which have one) carry it.
 */
export function showEnvelopeNotificationToast(
  data: Record<string, unknown>,
  duration: number,
  isCurrent: () => boolean = () => true,
): void {
  if (!isCurrent()) return;
  const title = data.title as string;
  const metadata = data.metadata as Record<string, unknown> | undefined;
  const notification: Pick<Notification, 'id' | 'metadata'> | undefined =
    typeof data.id === 'string' ? { id: data.id, metadata } : undefined;
  const body = typeof data.body === 'string' ? data.body : undefined;
  const envelope = readNotificationEnvelope(notification);
  if (envelope?.interrupt === 'silent') return;
  const source = envelope?.source.kind === 'agent' ? envelope.source : null;
  toastStore.show(
    title + (body ? ` — ${body}` : ''),
    undefined,
    duration,
    notification && envelope && notificationOpenTarget(envelope)
      ? [
          {
            label: 'Open',
            opensDestination: true,
            variant: 'primary',
            onClick: () => {
              if (isCurrent()) return activateNotification(notification);
            },
          },
        ]
      : undefined,
    source
      ? {
          ...metadata,
          attribution: agentAttributionLabel(
            source,
            typeof metadata?.chatTitle === 'string'
              ? metadata.chatTitle
              : undefined,
          ),
        }
      : metadata,
  );
}
