import {
  type Notification,
  TURN_COMPLETION_NOTIFICATION_SOURCE,
} from '@kontourai/station-contracts/notification';
import {
  LIVE_NOTIFICATION_STATUSES,
  useNotificationsQuery,
} from '@kontourai/station-sdk';
import { useEffect, useRef } from 'react';
import { startOpenedNotificationCapture } from './orchestration/openedNotificationRead';
import { subscribeToTurnInput } from './orchestration/turnNotificationInput';
import type {
  startTurnNotificationReads,
  TurnNotificationReader,
} from './orchestration/turnNotificationReads';

/** Share the OS-alert query, but load the reader only for a turn or an opened alert. */
export function useTurnNotificationReads(): void {
  const { data } = useNotificationsQuery({
    status: LIVE_NOTIFICATION_STATUSES,
  });
  const update = useRef<TurnNotificationReader['update'] | null>(null);
  // The URL is consumed once, even when Strict Mode restarts the effect.
  const pendingOpens = useRef<string[]>([]);
  useEffect(() => {
    let reader: ReturnType<typeof startTurnNotificationReads> | undefined;
    let latest: readonly Notification[] = [];
    let loading = false;
    let unmounted = false;
    const opened = pendingOpens.current;
    // A turn can finish just after the person interacts with its chat.
    // Hand the reader the actual input time, never the time its chunk arrived.
    let lastInputAt = Number.NEGATIVE_INFINITY;
    const stopInput = subscribeToTurnInput(() => {
      lastInputAt = Date.now();
    });
    const load = () => {
      if (loading) return;
      loading = true;
      void import('./orchestration/turnNotificationReads')
        .then((module) => {
          if (unmounted) return;
          stopInput();
          reader = module.startTurnNotificationReads(lastInputAt);
          for (const id of opened.splice(0)) reader.markOpened(id);
          reader.update(latest);
        })
        .catch(() => {
          if (unmounted) return;
          // A later alert or query update can try loading the reader again.
          opened.length = 0;
          loading = false;
        });
    };
    if (opened.length) load();
    const stopCapture = startOpenedNotificationCapture((id) => {
      if (reader) reader.markOpened(id);
      else {
        opened.push(id);
        load();
      }
    });
    update.current = (notifications) => {
      latest = notifications;
      if (reader) return reader.update(latest);
      if (
        latest.some(
          (item) => item.source === TURN_COMPLETION_NOTIFICATION_SOURCE,
        )
      )
        load();
    };
    return () => {
      unmounted = true;
      update.current = null;
      stopCapture();
      stopInput();
      reader?.stop();
    };
  }, []);
  useEffect(() => {
    update.current?.(data ?? []);
  }, [data]);
}
