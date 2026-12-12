import {
  acpCompletionFailureMessage,
  type CanonicalRuntimeEvent,
  isDeferredRetriableTurnError,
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
      return (
        !!(event.prompt || event.attachments?.length) &&
        !isProviderTriggeredTurn(event)
      );
    case 'content.text-delta':
      return !!event.delta;
    case 'runtime.error':
      return !isDeferredRetriableTurnError(event);
    case 'content.host-images':
    case 'tool.completed':
    case 'turn.completed':
    case 'turn.aborted':
      return true;
    default:
      return false;
  }
}

// A steer starts a new message inside the same execution turn. Only
// text since this prompt participates in reconciling a final answer.
function precedingPrompt(events: VisitEvents, index: number) {
  const { event } = events[index];
  const deltas: string[] = [];
  for (let i = index - 1; i >= 0; i--) {
    const prior = events[i].event;
    if (prior.threadId !== event.threadId || prior.turnId !== event.turnId)
      continue;
    if (prior.method === 'turn.started')
      return { promptId: prior.eventId, deltas };
    if (
      event.method === 'turn.completed' &&
      prior.method === 'content.text-delta'
    )
      deltas.push(prior.delta);
  }
  return { promptId: undefined, deltas };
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
    if (!readable(event)) continue;
    if (event.method === 'turn.started')
      return { event, promptId: event.eventId };

    const terminal =
      event.method === 'turn.completed' && !acpCompletionFailureMessage(event);
    if (terminal && !event.outputText) continue;
    const { promptId, deltas } = precedingPrompt(events, i);
    // Finishing a streamed answer still advances the bookmark. Only a
    // terminal-only answer or a missing suffix adds a new message.
    if (terminal && deltas.length) {
      const text = deltas.reverse().join('');
      const output = event.outputText;
      if (
        typeof output !== 'string' ||
        output.length <= text.length ||
        !output.startsWith(text)
      )
        continue;
    }
    return { event, promptId };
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
