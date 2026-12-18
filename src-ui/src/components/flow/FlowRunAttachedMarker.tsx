import { flowRunDisplayIdentity } from '@kontourai/station-contracts';
import type { FlowRunBinding } from '../../contexts/active-chats-state';
import {
  describeFlowRunFreshness,
  isFlowRunUngated,
} from '../../utils/flowRunFreshness';
import {
  StationPill,
  TranscriptChangeMarker,
} from '../chat/TranscriptChangeMarker';
import './flow-events.css';

interface FlowRunAttachedMarkerProps {
  binding: FlowRunBinding;
  /** The scroll anchor of the transcript row this marker is. */
  anchorKey?: string;
}

/**
 * A Flow run bound to this chat, as one of Station's own transcript markers:
 * the pill says whether the run gates the session, and the line under it
 * names the run and what it has evaluated.
 */
export function FlowRunAttachedMarker({
  binding,
  anchorKey,
}: FlowRunAttachedMarkerProps) {
  const freshness = describeFlowRunFreshness(binding);
  const ungated = isFlowRunUngated(binding);
  return (
    <TranscriptChangeMarker
      kind="event"
      className="flow-run-attached"
      anchorKey={anchorKey}
      pill={
        <StationPill>
          {ungated ? 'Flow-attached session' : 'Flow-gated session'}
          {binding.resumed ? ' (resumed)' : ''}
        </StationPill>
      }
      note={
        <>
          <span className="flow-run-attached__ids">
            {flowRunDisplayIdentity(binding.definitionId, binding.runId)}
          </span>
          {/* The binding on its own reads as progress; the run's actual
              evaluation state is the part an operator needs (station#189). */}
          {freshness ? (
            <span className="flow-run-attached__freshness">
              {`. ${freshness.charAt(0).toLocaleUpperCase()}${freshness.slice(1)}.`}
            </span>
          ) : null}
        </>
      }
    />
  );
}
