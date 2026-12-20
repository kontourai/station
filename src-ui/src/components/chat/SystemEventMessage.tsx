import type { TroubleshootRequest } from '../../lib/troubleshootEvents';
import { Button } from '../Button';
import { TroubleshootAction } from '../troubleshoot/TroubleshootAction';
import { LazyMarkdown } from './LazyMarkdown';
import { interruptionMarker } from './message-bubble/visibleContent';
import {
  MarkerDisclosure,
  StationPill,
  TranscriptChangeMarker,
} from './TranscriptChangeMarker';
import './chat.css';
import '../control-surfaces.css';

/** The longest plain note a pill carries whole. */
const NOTE_PILL_MAX = 60;

interface SystemEventMessageProps {
  /**
   * The event's text: an error's copy, a note's words, or the reason
   * recovery stored for an interruption.
   */
  content: string;
  messageKey: string;
  /** What the row reports; see the component. */
  event?: 'error' | 'interrupted' | 'note';
  /** Raw engine text, offered behind Details — never the card body. */
  details?: string;
  /**
   * Optional recovery affordance rendered under the message: used by the
   * failed-turn card so a cut-short turn can be resent without retyping
   * (#797), and by an interruption for Continue.
   */
  action?: { label: string; onClick: () => void };
  /**
   * #4470: the failed turn's facts. When set, the marker offers
   * "Troubleshoot this", which opens troubleshooting seeded with them.
   */
  troubleshoot?: TroubleshootRequest;
}

export function ChatErrorDetails({ raw }: { raw: string }) {
  return (
    <details className="chat-error-details">
      <summary>Details</summary>
      <pre className="chat-error-details__raw">{raw}</pre>
    </details>
  );
}

/**
 * A `[SYSTEM_EVENT]` row. Two drawings, by whether it needs the person:
 *
 * - `interrupted` and `note` state a fact, so they are transcript markers
 *   (`TranscriptChangeMarker`), like every other Station line between
 *   messages. An interruption may offer Continue under its pill.
 * - `error` (the default) is a failed turn with its recovery, so it stays a
 *   card with its action, Details and troubleshooting.
 */
export function SystemEventMessage({
  content,
  messageKey,
  event = 'error',
  details,
  action,
  troubleshoot,
}: SystemEventMessageProps) {
  if (event === 'interrupted') {
    const marker = interruptionMarker(content);
    return (
      <TranscriptChangeMarker
        key={messageKey}
        kind="interrupted"
        pill={<StationPill>{marker.label}</StationPill>}
        note={marker.note}
      >
        {marker.detail ? (
          <MarkerDisclosure summary="What Station recorded">
            <LazyMarkdown>{marker.detail}</LazyMarkdown>
          </MarkerDisclosure>
        ) : null}
        {action ? (
          <div className="transcript-change__action">
            <Button size="sm" onClick={action.onClick}>
              {action.label}
            </Button>
          </div>
        ) : null}
      </TranscriptChangeMarker>
    );
  }
  if (event === 'note') {
    // One short line is the pill itself; anything longer folds.
    const line = content.trim();
    const short = line.length <= NOTE_PILL_MAX && !line.includes('\n');
    return (
      <TranscriptChangeMarker
        key={messageKey}
        kind="note"
        pill={<StationPill>{short ? line : 'Station note'}</StationPill>}
      >
        {short ? null : (
          <MarkerDisclosure summary="Station added a note to this chat">
            <LazyMarkdown>{content}</LazyMarkdown>
          </MarkerDisclosure>
        )}
      </TranscriptChangeMarker>
    );
  }
  return (
    <div key={messageKey} className="message system-event">
      <LazyMarkdown>{content}</LazyMarkdown>
      {details ? <ChatErrorDetails raw={details} /> : null}
      {action && (
        <button
          type="button"
          className="system-event__action"
          onClick={action.onClick}
        >
          {action.label}
        </button>
      )}
      {troubleshoot && (
        <TroubleshootAction
          size="sm"
          className="system-event__troubleshoot"
          request={troubleshoot}
        >
          Troubleshoot this
        </TroubleshootAction>
      )}
    </div>
  );
}
