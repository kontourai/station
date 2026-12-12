import {
  type CanonicalRuntimeEvent,
  isProviderTriggeredTurn,
} from '@kontourai/station-contracts/runtime-events';
import {
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { transcriptWindowCacheGeneration } from '../../hooks/orchestration/transcriptWindowCache';

export type VisitEvents = readonly { event: CanonicalRuntimeEvent }[];
type Boundary = { eventId: string; threadId: string };
// Visit markers outlive evicted transcript pages but stay local to this window.
const MAX_RECENT_VISITS = 12;
const visits = new Map<string, Boundary>();

function readable(event: CanonicalRuntimeEvent) {
  switch (event.method) {
    case 'turn.started':
      return !!event.prompt && !isProviderTriggeredTurn(event);
    case 'content.text-delta':
    case 'content.host-images':
    case 'tool.completed':
    case 'turn.completed':
    case 'turn.aborted':
    case 'runtime.error':
      return true;
    default:
      return false;
  }
}

export function firstNewEvent(events: VisitEvents, previous?: Boundary) {
  if (!previous) return;
  const boundary = events.findIndex(
    ({ event }) =>
      event.threadId === previous.threadId &&
      event.eventId === previous.eventId,
  );
  if (boundary < 0) return 'missing';
  for (let i = boundary + 1; i < events.length; i++) {
    const { event } = events[i];
    if (readable(event)) return event;
  }
}

// Keep the prior visit fixed while replies stream. Conversation read receipts
// can advance immediately on focus and carry no transcript position.
export function useTurnVisit(
  key: string | undefined,
  events: VisitEvents | undefined,
  visible: boolean,
  ready: boolean,
  isCurrent: () => boolean,
  element: { current: HTMLElement | null },
) {
  const scope = key && JSON.stringify([transcriptWindowCacheGeneration(), key]);
  const active = useRef<string | undefined>(undefined);
  const [visit, setVisit] = useState<{ scope: string; previous?: Boundary }>();
  const observe = useCallback(() => {
    if (
      !scope ||
      document.visibilityState !== 'visible' ||
      !document.hasFocus() ||
      !visible ||
      !element.current?.clientHeight ||
      !isCurrent()
    ) {
      active.current = undefined;
      return;
    }
    if (!ready || !events?.length) return;
    if (active.current !== scope) {
      active.current = scope;
      setVisit({ scope, previous: visits.get(scope) });
    }
    let last: CanonicalRuntimeEvent | undefined;
    for (let i = events.length - 1; i >= 0; i--) {
      if (readable(events[i].event)) {
        last = events[i].event;
        break;
      }
    }
    if (!last?.eventId) return;
    visits.delete(scope);
    visits.set(scope, { eventId: last.eventId, threadId: last.threadId });
    if (visits.size > MAX_RECENT_VISITS) {
      for (const oldest of visits.keys()) {
        visits.delete(oldest);
        break;
      }
    }
  }, [scope, events, visible, ready, isCurrent, element]);
  useLayoutEffect(observe, [observe]);
  const check = useEffectEvent(observe);
  // Only an open preview reader needs window events. Recheck its latest
  // transcript on return even when the stream has already stopped.
  useLayoutEffect(() => {
    if (!scope || !visible) return;
    window.addEventListener('focus', check);
    window.addEventListener('blur', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.removeEventListener('focus', check);
      window.removeEventListener('blur', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [scope, visible]);
  return visit?.scope === scope ? visit?.previous : undefined;
}
