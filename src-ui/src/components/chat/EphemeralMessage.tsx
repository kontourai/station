import { lazy, Suspense } from 'react';
import type { BackgroundTaskNotice } from '../../contexts/active-chats-state';
import { scaledPx } from '../../lib/font-preferences';
import type { FullAccessRefusalNotice } from '../../utils/approvalMode';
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
const SanitizedHtml = lazy(() =>
  import('./SanitizedHtml').then((m) => ({ default: m.SanitizedHtml })),
);

const BackgroundTaskNoticeCard = lazy(() =>
  import('./BackgroundTaskNoticeCard').then((module) => ({
    default: module.BackgroundTaskNoticeCard,
  })),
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
      className={`message system ephemeral-message ${isRemoving ? 'removing' : ''}`}
      style={{
        padding: compact ? '6px 40px 6px 12px' : '12px 40px 12px 12px',
        background: 'var(--bg-secondary)',
        border: '1px solid var(--border-primary)',
        borderRadius: '6px',
        marginTop: '8px',
        marginBottom: '0',
        position: 'relative',
        fontSize: scaledPx(fontSize),
        textAlign: 'left',
        alignSelf: 'flex-start',
        width: '100%',
        opacity: isRemoving ? 0 : 1,
        transform: isRemoving ? 'translateY(-10px)' : 'translateY(0px)',
        transition: 'opacity 0.3s ease, transform 0.3s ease',
      }}
    >
      <button
        type="button"
        onClick={onDismiss}
        style={{
          position: 'absolute',
          top: compact ? '2px' : '8px',
          right: '8px',
          background: 'none',
          border: 'none',
          cursor: 'pointer',
          fontSize: 'var(--st-heading)',
          color: 'var(--text-muted)',
          padding: '4px',
          lineHeight: 1,
        }}
        aria-label="Dismiss"
        title="Dismiss"
      >
        ×
      </button>
      {msg.fullAccessRefusal ? (
        <FullAccessRefusalCard notice={msg.fullAccessRefusal} />
      ) : msg.backgroundTaskNotice ? (
        <Suspense fallback={<Skeleton variant="line" />}>
          <BackgroundTaskNoticeCard notice={msg.backgroundTaskNotice} />
        </Suspense>
      ) : msg.contentType === 'html' ? (
        <Suspense fallback={<Skeleton variant="line" />}>
          <SanitizedHtml html={msg.content} />
        </Suspense>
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
        <button
          type="button"
          className="ephemeral-message__action"
          onClick={onAction}
          style={{
            marginTop: '12px',
            padding: '8px 16px',
            borderRadius: '6px',
            border: 'none',
            background: 'var(--color-primary)',
            color: 'white',
            cursor: 'pointer',
            fontSize: 'var(--st-body)',
            fontWeight: 500,
          }}
        >
          {msg.action.label}
        </button>
      )}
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
      <button
        type="button"
        className="ephemeral-message__action"
        {...disclosure.triggerProps}
        style={{
          marginTop: '12px',
          padding: '8px 16px',
          borderRadius: '6px',
          border: 'none',
          background: 'var(--color-primary)',
          color: 'white',
          cursor: 'pointer',
          fontSize: 'var(--st-body)',
          fontWeight: 500,
        }}
      >
        {label}
      </button>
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
