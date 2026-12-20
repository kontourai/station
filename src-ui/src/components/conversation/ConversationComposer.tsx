import type React from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { Button } from '../Button';
import type { ChatInputArea } from '../chat/ChatInputArea';
import { LazyBoundary } from '../LazyBoundary';
import { ErrorState, SkeletonList } from '../state';
import { ConversationStopControl } from './ConversationStopControl';

const loadChatInputArea = () =>
  import('../chat/ChatInputArea').then((module) => ({
    default: module.ChatInputArea,
  }));

export function ConversationComposer(
  props: React.ComponentProps<typeof ChatInputArea>,
) {
  // The phone composer's compact one-row bar, decided as ChatInputArea
  // decides it, so the placeholder takes the bar's shape too.
  const phoneCompact =
    useIsMobile() && !('childReply' in props && props.childReply);
  const pendingControls = (
    <div className="chat-controls-row">
      <div className="chat-input__activity" ref={props.activityRef}>
        {props.activity}
      </div>
      <span className="chat-controls-row__spacer" />
      {props.turnInFlight && !props.stopInActivity && (
        <ConversationStopControl
          onCancel={props.onCancel}
          stopPending={props.stopPending}
        />
      )}
    </div>
  );
  return (
    <LazyBoundary
      load={loadChatInputArea}
      componentProps={props}
      pending={
        // The composer's own frame: one row, about the height of an empty
        // field, inside the capsule the field arrives in, so the transcript
        // above keeps its place when the composer arrives. The capsule is
        // what lays field and controls side by side on a phone; without it
        // the placeholder stacked them, twice the real height (112px for 54).
        <div
          className="chat-input"
          data-phone-compact={phoneCompact || undefined}
        >
          <div className="chat-input__capsule">
            <SkeletonList count={1} compact label="Loading composer" />
            {pendingControls}
          </div>
        </div>
      }
      unavailable={(retry) => (
        <div className="chat-input">
          <ErrorState
            title="Couldn't load the composer"
            description="Your draft is retained. Retry to continue writing."
            action={<Button onClick={retry}>Retry composer</Button>}
          />
          {pendingControls}
        </div>
      )}
    />
  );
}
