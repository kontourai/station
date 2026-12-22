import type { ConversationTurnActivity } from '@kontourai/station-contracts/orchestration';
import { memo, useEffect, useMemo, useState } from 'react';
import type {
  ChatActivityHint,
  ChatContentPart,
} from '../../contexts/active-chats-state';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useStreamingContent } from '../../hooks/useStreamingContent';
import { useStreamingHaptics } from '../../hooks/useStreamingHaptics';
import { scaledPx } from '../../lib/font-preferences';
import { retryActivityLabel } from '../../utils/chat-activity';
import { openTurnStartedAtMs } from '../../utils/conversation-activity';
import type { OwnerAttribution } from '../../utils/ownerAttribution';
import { ElapsedWait } from '../ElapsedWait';
import { LoadingDots } from '../LoadingDots';
import { HostImagesContext, STREAMING_HOST_IMAGES } from './HostImagesContext';
import { MessageAttribution } from './message-bubble/MessageAttribution';
import {
  hasVisibleStreamingParts,
  TranscriptParts,
  transcriptTextState,
  useTranscriptParts,
} from './message-bubble/MessageContent';
import { StreamingMarkdown } from './StreamingMarkdown';
import { TranscriptAppTools } from './TranscriptAppTools';
import { TurnActivityProgress } from './TurnActivityProgress';
import { deriveToolProgressSummary } from './tool-call-labels';

export type StreamingMessageProps = {
  sessionId: string;
  agentIcon: React.ReactNode;
  agentIconStyle: React.CSSProperties;
  fontSize: number;
  showReasoning?: boolean;
  renderToolCall?: (
    part: ChatContentPart,
    index: number,
    expanded?: boolean,
  ) => React.ReactNode;
  /** `live`: the step is the last thing the turn has produced so far. */
  renderReasoning?: (
    content: string,
    index: number,
    live: boolean,
  ) => React.ReactNode;
  /** Transient provider activity signal (thinking/compacting/…). */
  activityHint?: ChatActivityHint;
  elapsedMs?: number;
  /**
   * #2309: the conversation's server activity record. When present, the
   * working count is the open turn's duration by the SERVER's start (on this
   * client's clock, so skew shows up in it), and the row below shows what the
   * turn is doing. With a record but no open turn yet (this composer's send,
   * before the server opens it) the row states no duration at all.
   */
  conversationActivity?: ConversationTurnActivity;
  /**
   * #2304: the open turn's start as this client last witnessed it
   * (`ChatUIState.openTurnStartedAt`), used ONLY when there is no activity
   * record (an older server). Unknown there too, and the row states no
   * duration at all: it never guesses from its own mount.
   */
  turnStartedAt?: number;
  suppressActivity?: boolean;
  /** #2309: see `ChatMessageList`'s `progressSilenceShownElsewhere`. */
  hideProgressSilence?: boolean;
  statusLabel?: string;
  /**
   * Row attribution (archive#1424 fix): shown from the FIRST
   * frame of streaming, not just after the turn settles into a persisted
   * `MessageBubble` row — resolved from the current live agent binding,
   * which is the honest source while this turn is actually executing. No
   * `engine` prop here — see the doc comment on
   * `ChatMessageList`'s `streamingAttributionAgent` for why the engine chip
   * is suppressed on this row too, not just the persisted one.
   */
  attributionAgent?: { name: string } | null;
  owner?: OwnerAttribution | null;
  /** Lets the owning scroll surface follow streaming text-height growth. */
  onContentChange?: () => void;
};

/**
 * Human label for the pre-content phase, richest-signal-first: an explicit
 * provider hint beats the generic fallback. Exported for unit tests.
 */
export function deriveActivityLabel(
  activityHint: ChatActivityHint | undefined,
  hasReasoningPart: boolean,
): string {
  if (activityHint?.kind === 'retrying')
    return retryActivityLabel(activityHint);
  if (activityHint?.kind === 'thinking') {
    return activityHint.detail
      ? `Thinking… ${activityHint.detail}`
      : 'Thinking…';
  }
  if (activityHint?.kind === 'compacting') return 'Compacting context…';
  if (activityHint?.kind === 'requesting') return 'Preparing…';
  return hasReasoningPart ? 'Thinking…' : 'Working…';
}

/**
 * Renders a streaming assistant message with loading indicator.
 */
function StreamingMessageWithApps({
  sessionId,
  agentIcon,
  agentIconStyle,
  fontSize,
  showReasoning = true,
  renderToolCall,
  renderReasoning,
  activityHint,
  elapsedMs,
  conversationActivity,
  turnStartedAt,
  suppressActivity,
  hideProgressSilence,
  statusLabel,
  attributionAgent,
  owner,
  onContentChange,
  streamingText,
  contentParts,
  contentRevision,
  appTools,
}: StreamingMessageProps & {
  streamingText: string;
  hasContent: boolean;
  contentParts: ChatContentPart[];
  contentRevision: number;
  appTools: ReadonlySet<string>;
}) {
  const isMobile = useIsMobile();
  // The status-labelled wait's clock: this row's mount, exactly as before
  // #2304. It is not the wait's own start — nothing resets it when the status
  // arrives — a pre-existing limitation, deliberately left alone.
  const [mountedAt] = useState(Date.now);
  // ONE working clock (#2309 over #2304): the server record's open-turn start
  // when a record exists, the witnessed `turn.started` start only on a server
  // without one. When neither is known — before the server opens the turn, a
  // remount before a seed, a reconnect catch-up awaiting its refetch — the row
  // states no duration rather than guess one.
  const workingStartedAt = conversationActivity
    ? openTurnStartedAtMs(conversationActivity)
    : turnStartedAt;
  useStreamingHaptics(sessionId, streamingText.length);
  const progressSummary = deriveToolProgressSummary(contentParts);
  const { hasReasoningPart, hasAnswerText: hasCommittedText } =
    transcriptTextState(contentParts);
  const hasAnswerText = Boolean(streamingText.trim()) || hasCommittedText;
  const activityLabel = deriveActivityLabel(activityHint, hasReasoningPart);
  const workingLabel =
    activityHint?.kind === 'retrying'
      ? activityLabel
      : progressSummary && !renderToolCall
        ? progressSummary.label
        : activityLabel;
  const parts = useMemo<ChatContentPart[]>(
    () =>
      streamingText
        ? [...contentParts, { type: 'text', content: streamingText }]
        : contentParts,
    [contentParts, streamingText],
  );
  const visibleReasoning = showReasoning && Boolean(renderReasoning);
  const transcript = useTranscriptParts(parts, appTools, visibleReasoning);
  useEffect(() => {
    // The numeric revision is intentionally read here: it is the O(1)
    // dependency that replaces rebuilding the complete transcript string.
    void contentRevision;
    onContentChange?.();
  }, [contentRevision, onContentChange]);

  // Same rule as the settled row (`visibleContent.ts`). When the host shows
  // the turn's status elsewhere (the composer pill), a row with no content
  // yet would be a header over an empty card: draw nothing until the first
  // text, reasoning or tool row arrives, then the bubble eases in.
  const hasVisibleContent = hasVisibleStreamingParts(
    transcript.blocks,
    visibleReasoning,
    Boolean(renderToolCall),
  );
  if (suppressActivity && !hasVisibleContent) return null;

  return (
    <div
      className={`streaming-message${isMobile ? ' message-row--compact' : ''}`}
    >
      {!isMobile && (
        <div className="streaming-message-icon" style={agentIconStyle}>
          {agentIcon}
        </div>
      )}
      <div
        className="message assistant"
        style={{ fontSize: scaledPx(fontSize) }}
      >
        {!isMobile && (
          <MessageAttribution
            agent={attributionAgent ?? null}
            engine={null}
            owner={owner}
          />
        )}

        <TranscriptParts
          transcript={transcript}
          contentParts={contentParts}
          messageKey={sessionId}
          chatFontSize={fontSize}
          showReasoning={visibleReasoning}
          renderToolCall={renderToolCall}
          streaming={{
            renderReasoning,
            renderText(content, index, key, last) {
              const current = index === contentParts.length;
              return (
                <div
                  className={current ? 'streaming-tip' : undefined}
                  key={key}
                >
                  <HostImagesContext.Provider value={STREAMING_HOST_IMAGES}>
                    <StreamingMarkdown content={content} />
                  </HostImagesContext.Provider>
                  {current && last && (
                    <div className="stream-caret-line" aria-hidden="true">
                      <span className="stream-caret" />
                    </div>
                  )}
                </div>
              );
            },
          }}
        />

        {!suppressActivity &&
          (activityHint?.kind === 'retrying' ||
            statusLabel ||
            workingStartedAt !== undefined ||
            elapsedMs !== undefined ||
            (!hasAnswerText && !(progressSummary && renderToolCall))) && (
            <div
              className="streaming-activity"
              role="status"
              title={progressSummary?.toolName}
            >
              {!statusLabel && <LoadingDots />}
              {activityHint?.kind === 'retrying' ? (
                <span className="elapsed-wait">{activityLabel}</span>
              ) : statusLabel ||
                elapsedMs !== undefined ||
                workingStartedAt !== undefined ? (
                <ElapsedWait
                  // The clock is the TURN's (server open-turn start), so the
                  // timed label names the turn, never the current phase:
                  // "Thinking for 6:59" claimed seven minutes of thinking
                  // across a turn that spent them running a command. What
                  // the turn is doing now is the progress row's to say.
                  label={statusLabel ?? 'Working for'}
                  separator={statusLabel ? ' · ' : ' '}
                  startedAt={statusLabel ? mountedAt : workingStartedAt}
                  elapsedMs={elapsedMs}
                />
              ) : (
                <span className="elapsed-wait" aria-live="off">
                  {workingLabel}
                </span>
              )}
            </div>
          )}
        {!suppressActivity && (
          <TurnActivityProgress
            activity={conversationActivity}
            showSilence={!hideProgressSilence}
          />
        )}
      </div>
    </div>
  );
}

export function StreamingMessageView(
  props: Omit<Parameters<typeof StreamingMessageWithApps>[0], 'appTools'>,
) {
  return (
    <TranscriptAppTools calls={props.contentParts}>
      {(appTools) => (
        <StreamingMessageWithApps {...props} appTools={appTools} />
      )}
    </TranscriptAppTools>
  );
}

function StreamingMessageComponent(props: StreamingMessageProps) {
  const state = useStreamingContent(props.sessionId);
  return <StreamingMessageView {...props} {...state} />;
}

export const StreamingMessage = memo(StreamingMessageComponent);
