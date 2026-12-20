import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { activeChatsStore } from '../../contexts/active-chats-store';
import {
  getActiveReplay,
  getConversationTimelineContext,
  returnToLatestConversation,
  selectConversationTimelineExecution,
} from '../../hooks/orchestration/replay/controller';
import {
  activeTimelineLandmarkIndex,
  conversationTimelineLandmarks,
} from '../../hooks/orchestration/replay/timeline';
import { describeStationFailure } from '../../utils/stationFailure';
import { ArrowLeftGlyph, ArrowRightGlyph } from '../icons/Glyph';
import { type ForkTurnSource, forkTurnSource } from './fork-turn-source';
import { SessionOutline } from './SessionOutline';
import './ConversationTimeline.css';

function tapeDateRange(
  events: readonly { createdAt: string }[],
): string | undefined {
  const first = events[0]?.createdAt;
  const last = events.at(-1)?.createdAt;
  if (!first || !last) return undefined;
  const formatter = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const format = (value: string) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : formatter.format(date);
  };
  const firstLabel = format(first);
  const lastLabel = format(last);
  if (!firstLabel || !lastLabel) return undefined;
  return first === last ? firstLabel : `${firstLabel} – ${lastLabel}`;
}

export function ConversationTimeline({
  sessionId,
  onForkFromTurn,
  showOutline,
}: {
  showOutline?: boolean;
  sessionId: string;
  onForkFromTurn?: (source: ForkTurnSource) => void;
}) {
  const pendingScrubIndex = useRef<number | undefined>(undefined);
  const scrubFrame = useRef<number | undefined>(undefined);
  const [switchingExecution, setSwitchingExecution] = useState(false);
  const [switchError, setSwitchError] = useState<string>();
  const observation = useSyncExternalStore(
    (listener) => {
      const replay = getActiveReplay();
      return replay?.replayId === sessionId
        ? replay.player.subscribe(listener)
        : () => {};
    },
    () => getActiveReplay()?.player.lastObservation,
    () => null,
  );
  useEffect(
    () => () => {
      if (scrubFrame.current !== undefined)
        cancelAnimationFrame(scrubFrame.current);
    },
    [],
  );
  const replay = getActiveReplay();
  const context = getConversationTimelineContext();
  if (!replay || replay.replayId !== sessionId || !context || !observation)
    return null;
  const landmarks = conversationTimelineLandmarks(replay.player);
  const activeIndex = activeTimelineLandmarkIndex(
    landmarks,
    observation.cursor.index,
  );
  const active = landmarks[activeIndex];
  const dateRange = tapeDateRange(replay.player.tape.events);
  const seek = (index: number) => {
    const landmark = landmarks[index];
    if (landmark) replay.player.seek(landmark.endFrame);
  };
  const cancelScrub = () => {
    if (scrubFrame.current !== undefined) {
      cancelAnimationFrame(scrubFrame.current);
      scrubFrame.current = undefined;
      pendingScrubIndex.current = undefined;
    }
  };
  const seekFromControl = (index: number) => {
    cancelScrub();
    seek(index);
  };
  const scheduleSeek = (index: number) => {
    if (index === activeIndex || index === pendingScrubIndex.current) return;
    pendingScrubIndex.current = index;
    if (scrubFrame.current !== undefined) return;
    scrubFrame.current = requestAnimationFrame(() => {
      scrubFrame.current = undefined;
      const target = pendingScrubIndex.current;
      pendingScrubIndex.current = undefined;
      if (target !== undefined) seek(target);
    });
  };
  const replayMessages = activeChatsStore.getSnapshot()[sessionId]?.messages;
  const forkCandidate = active?.forkable
    ? [...(replayMessages ?? [])]
        .reverse()
        .find(
          (message) =>
            message.role === 'assistant' && message.turnId === active.turnId,
        )
    : undefined;
  const validatedForkSource = forkCandidate
    ? forkTurnSource(forkCandidate, {
        agentSlug: replay.player.tape.source.agentSlug,
      })
    : null;
  const forkSource: ForkTurnSource | undefined = validatedForkSource
    ? {
        ...validatedForkSource,
        sessionId: context.selectedExecutionId,
      }
    : undefined;
  return (
    <section
      className="conversation-timeline"
      aria-label="Historical conversation view"
    >
      <div className="conversation-timeline__status" role="status">
        <div className="conversation-timeline__summary">
          <strong>
            <span className="conversation-timeline__history-full">
              Earlier in this conversation
            </span>
            <span
              className="conversation-timeline__history-compact"
              aria-hidden="true"
            >
              History
            </span>
          </strong>
          <span>
            {activeIndex + 1} of {landmarks.length} user turns
          </span>
          {(dateRange || replay.player.tape.stoppedReason) && (
            <details className="conversation-timeline__details">
              <summary>Details</summary>
              <div>
                {dateRange && <span>{dateRange}</span>}
                {replay.player.tape.stoppedReason && (
                  <span>
                    Archive incomplete: {replay.player.tape.stoppedReason}
                  </span>
                )}
              </div>
            </details>
          )}
        </div>
        {context.executions.length > 1 && (
          <label className="conversation-timeline__execution">
            <span className="conversation-timeline__execution-label">
              Conversation section
            </span>
            <select
              className="editor-select"
              value={context.selectedExecutionId}
              disabled={switchingExecution}
              onChange={(event) => {
                setSwitchingExecution(true);
                setSwitchError(undefined);
                void selectConversationTimelineExecution(
                  event.currentTarget.value,
                )
                  .catch((error: unknown) =>
                    setSwitchError(describeStationFailure(error).body),
                  )
                  .finally(() => setSwitchingExecution(false));
              }}
            >
              {context.executions.map((execution, index) => (
                <option key={execution.sessionId} value={execution.sessionId}>
                  {index + 1}. {execution.agentName ?? 'Conversation'}
                </option>
              ))}
            </select>
          </label>
        )}
        {switchError && <span role="alert">{switchError}</span>}
      </div>
      {showOutline && landmarks.length > 0 && (
        <SessionOutline
          key={sessionId}
          frames={replay.player.frames}
          turns={landmarks}
          active={activeIndex}
          seek={seekFromControl}
          seekFrame={(index) => {
            cancelScrub();
            replay.player.seek(index);
          }}
        />
      )}
      <label className="conversation-timeline__map">
        <span className="conversation-timeline__map-label">
          Turn {activeIndex + 1}: {active?.label ?? 'No turns recorded'}
        </span>
        <input
          type="range"
          min={0}
          max={Math.max(0, landmarks.length - 1)}
          value={Math.max(0, activeIndex)}
          disabled={landmarks.length === 0}
          aria-label="Conversation position"
          onChange={(event) => scheduleSeek(Number(event.currentTarget.value))}
        />
      </label>
      <div className="conversation-timeline__actions">
        <button
          type="button"
          className="button button--secondary"
          aria-label="Previous turn"
          title="Previous turn"
          disabled={activeIndex <= 0}
          onClick={() => seekFromControl(activeIndex - 1)}
        >
          {/* #3045: stepping is an icon pair; the row's two labelled actions
              are Return to latest and Fork. */}
          <ArrowLeftGlyph />
        </button>
        <button
          type="button"
          className="button button--secondary"
          aria-label="Next turn"
          title="Next turn"
          disabled={activeIndex < 0 || activeIndex >= landmarks.length - 1}
          onClick={() => seekFromControl(activeIndex + 1)}
        >
          <ArrowRightGlyph />
        </button>
        <button
          type="button"
          className="button button--secondary"
          aria-label="Return to latest"
          onClick={returnToLatestConversation}
        >
          <span className="conversation-timeline__action-full">
            Return to latest
          </span>
          <span className="conversation-timeline__action-compact">Latest</span>
        </button>
        <button
          type="button"
          className="button button--primary"
          aria-label="Fork from here…"
          disabled={!forkSource || !onForkFromTurn}
          title={
            forkSource && onForkFromTurn
              ? 'Create a new conversation from this completed turn'
              : 'This point has no supported fork source'
          }
          onClick={() => forkSource && onForkFromTurn?.(forkSource)}
        >
          <span className="conversation-timeline__action-full">
            Fork from here…
          </span>
          <span className="conversation-timeline__action-compact">Fork</span>
        </button>
      </div>
    </section>
  );
}
