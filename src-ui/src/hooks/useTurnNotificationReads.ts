import type { Notification } from '@kontourai/station-contracts/notification';
import {
  LIVE_NOTIFICATION_STATUSES,
  useNotificationsQuery,
} from '@kontourai/station-sdk';
import { useEffect, useRef } from 'react';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import {
  NOTIFICATION_READ_INPUT_EVENTS,
  startOpenedNotificationCapture,
} from './orchestration/openedNotificationRead';
import type {
  OpenedNotificationRead,
  TurnNotificationReader,
} from './orchestration/turnNotificationReads';

/**
 * Mount once, in App: marks a turn-completion record read while the person
 * attends to its chat — on screen in a focused window with recent input
 * (`turnNotificationReads.ts`). Shares the live-notification query the
 * OS-alert hook reads; the reader loads when input or an opened alert can
 * mark a record read. The app captures the alert URL before loading it.
 */
export function useTurnNotificationReads(): void {
  const { data } = useNotificationsQuery({
    status: LIVE_NOTIFICATION_STATUSES,
  });
  const scope = useHostRequestAuthorityScope();
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const reader = useRef<TurnNotificationReader | undefined>(undefined);
  const latest = useRef<readonly Notification[]>([]);
  latest.current = data ?? [];
  useEffect(() => {
    let stop: (() => void) | undefined;
    let unmounted = false;
    let lastInputAt = Number.NEGATIVE_INFINITY;
    let loading = false;
    let failed = false;
    const opened: OpenedNotificationRead[] = [];
    let markOpened: ((target: OpenedNotificationRead) => void) | undefined;
    const detachBootstrapInput = () => {
      for (const type of NOTIFICATION_READ_INPUT_EVENTS) {
        window.removeEventListener(type, onInput, true);
      }
    };
    const loadReader = () => {
      if (loading) return;
      loading = true;
      void import('./orchestration/turnNotificationReads')
        .then((module) => {
          if (unmounted) return;
          detachBootstrapInput();
          const started = module.startTurnNotificationReads(lastInputAt);
          reader.current = started;
          stop = started.stop;
          markOpened = started.markOpened;
          for (const target of opened.splice(0)) started.markOpened(target);
          started.update(latest.current);
        })
        .catch(() => {
          failed = true;
          detachBootstrapInput();
          opened.length = 0;
        });
    };
    function onInput() {
      lastInputAt = Date.now();
      loadReader();
    }
    for (const type of NOTIFICATION_READ_INPUT_EVENTS) {
      window.addEventListener(type, onInput, { passive: true, capture: true });
    }
    const stopCapture = startOpenedNotificationCapture((id) => {
      const authority = currentScope.current;
      if (failed || !authority?.isCurrent()) return;
      const target = { id, authority };
      if (markOpened) markOpened(target);
      else {
        opened.push(target);
        loadReader();
      }
    });
    return () => {
      unmounted = true;
      reader.current = undefined;
      detachBootstrapInput();
      stopCapture();
      stop?.();
    };
  }, []);
  useEffect(() => {
    reader.current?.update(data ?? []);
  }, [data]);
}
