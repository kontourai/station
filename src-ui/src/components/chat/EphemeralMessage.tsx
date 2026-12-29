import type { BackgroundTaskNotice } from '../../contexts/active-chats-state';
import { scaledPx } from '../../lib/font-preferences';
import type { FullAccessRefusalNotice } from '../../utils/approvalMode';
import { Button } from '../Button';
import { CloseGlyph } from '../icons/Glyph';
import { inItsPlace, latePart } from '../LazyBoundary';
import { Skeleton } from '../state';
import { FullAccessRefusalCard } from './FullAccessRefusalCard';
import { LazyMarkdown } from './LazyMarkdown';
import { StandaloneTranscriptChild } from './message-bubble/MessageContent';
import {
  UnconfirmedDiscardConfirm,
  useUnconfirmedDiscardDisclosure,
} from './UnconfirmedDiscardConfirm';

// DOMPurify is ~118 KB of source and only the rare `contentType: 'html'`
// ephemeral message needs it, so the sanitizing renderer loads on demand.
const inTheMessage = inItsPlace('this message', <Skeleton variant="line" />);
const SanitizedHtml = latePart(
  () => import('./SanitizedHtml').then((m) => ({ default: m.SanitizedHtml })),
  inTheMessage,
);

const BackgroundTaskNoticeCard = latePart(
  () =>
    import('./BackgroundTaskNoticeCard').then((module) => ({
      default: module.BackgroundTaskNoticeCard,
    })),
  inTheMessage,
);

interface EphemeralAction {
  label: string;
  handler: () => void;
  /** Ask first, with the risk stated (`UnconfirmedDiscardConfirm`). */
  confirm?: 'unconfirmed-discard';
}

interface EphemeralMsg {
  id?: string;
  content: string;
  contentType?: 'html' | 'markdown';
  action?: EphemeralAction;
  secondAction?: Pick<EphemeralAction, 'label' | 'handler'>;
  contentParts?: { type: string; content?: string }[];
  /** #1796: rendered as a structured card, never as Markdown. */
  fullAccessRefusal?: FullAccessRefusalNotice;
  backgroundTaskNotice?: BackgroundTaskNotice;
}

interface EphemeralMessageProps {
  msg: EphemeralMsg;
  idx: number;
  fontSize: number;
  isRemoving: boolean;
  onDismiss: () => void;
  onAction?: () => void;
  onSecondAction?: () => void;
}

function safeWebHref(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Keep actionable web links usable while the Markdown renderer chunk loads.
 * The full renderer replaces this projection as soon as it is ready; this
 * deliberately recognizes only ordinary inline Markdown links and leaves all
 * other source text untouched.
 */
export function MarkdownLoadingProjection({ source }: { source: string }) {
  // This is intentionally bounded. The loading projection runs on message text
  // before the Markdown chunk arrives; an unclosed run of `[` used to make the
  // global matcher rescan almost the entire message from each character.
  const matches = [
    ...source.matchAll(/\[([^[\]]{1,512})\]\(([^)]{1,512})\)/gu),
  ];
  if (matches.length === 0) return source;

  const parts: React.ReactNode[] = [];
  let offset = 0;
  for (const match of matches) {
    const start = match.index ?? offset;
    parts.push(source.slice(offset, start));
    const href = safeWebHref(match[2] ?? '');
    parts.push(
      href ? (
        <a href={href} key={start}>
          {match[1]}
        </a>
      ) : (
        match[0]
      ),
    );
    offset = start + match[0].length;
  }
  parts.push(source.slice(offset));
  return <>{parts}</>;
}

export function EphemeralMessage({
  msg,
  idx,
  fontSize,
  isRemoving,
  onDismiss,
  onAction,
  onSecondAction,
}: EphemeralMessageProps) {
  const messageId = msg.id || `ephemeral-${idx}`;
  if (msg.backgroundTaskNotice?.child)
    return (
      <StandaloneTranscriptChild
        rowId={messageId}
        chatFontSize={fontSize}
        child={{
          item: msg.backgroundTaskNotice.child,
          stationName: msg.backgroundTaskNotice.stationName,
          toolAnchor: false,
        }}
      />
    );
  const textContent =
    msg.contentParts
      ?.filter((p) => p.type === 'text')
      .map((p) => p.content)
      .join('\n') ||
    msg.content ||
    '';

  // A task settle is one status line; the default notice padding would make
  // it as tall as the multi-paragraph notices this card replaced.
  const compact = Boolean(msg.backgroundTaskNotice);

  return (
    <div
      key={messageId}
      className={[
        'message system ephemeral-message',
        compact && 'ephemeral-message--compact',
        isRemoving && 'removing',
      ]
        .filter(Boolean)
        .join(' ')}
      // The chat's own text size, which the person chooses.
      style={{ fontSize: scaledPx(fontSize) }}
    >
      <Button
        variant="ghost"
        size="sm"
        className="ephemeral-message__dismiss"
        onClick={onDismiss}
        aria-label="Dismiss"
        title="Dismiss"
      >
        <CloseGlyph />
      </Button>
      {msg.fullAccessRefusal ? (
        <FullAccessRefusalCard notice={msg.fullAccessRefusal} />
      ) : msg.backgroundTaskNotice ? (
        <BackgroundTaskNoticeCard notice={msg.backgroundTaskNotice} />
      ) : msg.contentType === 'html' ? (
        <SanitizedHtml html={msg.content} />
      ) : (
        <LazyMarkdown
          loadingProjection={<MarkdownLoadingProjection source={textContent} />}
        >
          {textContent}
        </LazyMarkdown>
      )}
      {msg.action && onAction && msg.action.confirm ? (
        <ConfirmedAction label={msg.action.label} onConfirm={onAction} />
      ) : null}
      {msg.action && onAction && !msg.action.confirm && (
        <Button
          size="sm"
          className="ephemeral-message__action"
          onClick={onAction}
        >
          {msg.action.label}
        </Button>
      )}
      {msg.secondAction && onSecondAction ? (
        <Button
          variant="ghost"
          size="sm"
          className="ephemeral-message__action"
          onClick={onSecondAction}
        >
          {msg.secondAction.label}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * An action that runs only after the shared confirmation (#3596). Its button
 * stays put while the confirmation is open below it.
 */
function ConfirmedAction({
  label,
  onConfirm,
}: {
  label: string;
  onConfirm: () => void;
}) {
  const disclosure = useUnconfirmedDiscardDisclosure();
  return (
    <>
      <Button
        size="sm"
        className="ephemeral-message__action"
        {...disclosure.triggerProps}
      >
        {label}
      </Button>
      {disclosure.open ? (
        <div className="ephemeral-message__confirm">
          <UnconfirmedDiscardConfirm
            {...disclosure.confirmProps}
            onConfirm={onConfirm}
          />
        </div>
      ) : null}
    </>
  );
}
