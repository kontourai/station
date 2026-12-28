import {
  type Notification,
  TURN_COMPLETION_NOTIFICATION_SOURCE,
} from '@kontourai/station-contracts/notification';
import {
  LIVE_NOTIFICATION_STATUSES,
  useNotificationsQuery,
} from '@kontourai/station-sdk';
import { useEffect, useRef } from 'react';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { startOpenedNotificationCapture } from './orchestration/openedNotificationRead';
import { subscribeToTurnInput } from './orchestration/turnNotificationInput';
import type {
  OpenedNotificationRead,
  startTurnNotificationReads,
  TurnNotificationReader,
} from './orchestration/turnNotificationReads';
import { useIsStationMember } from './useStationPolicyReadOnly';

/** Share the OS-alert query, but load the reader only for a turn or an opened alert. */
export function useTurnNotificationReads(): void {
  // RD-7: the Station's notification feed is the owner's.
  const member = useIsStationMember();
  const { data } = useNotificationsQuery(
    { status: LIVE_NOTIFICATION_STATUSES },
    { enabled: !member },
  );
  const scope = useHostRequestAuthorityScope();
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const update = useRef<TurnNotificationReader['update'] | null>(null);
  // The URL is consumed once, even when Strict Mode restarts the effect.
  const pendingOpens = useRef<OpenedNotificationRead[]>([]);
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
          for (const target of opened.splice(0)) reader.markOpened(target);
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
      const authority = currentScope.current;
      if (!authority?.isCurrent()) return;
      const target = { id, authority };
      if (reader) reader.markOpened(target);
      else {
        opened.push(target);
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
