import type { ConversationTurnActivity } from '@kontourai/station-contracts/orchestration';
import { openTurnStartedAtMs } from '../../utils/conversation-activity';
import { ElapsedDuration } from '../ElapsedDuration';
import { TurnActivityProgress } from './TurnActivityProgress';
import './ChatRunStrip.css';

export function ChatRunStrip({
  activity,
  startedAt,
}: {
  activity?: ConversationTurnActivity;
  startedAt?: number;
}) {
  const since = activity ? openTurnStartedAtMs(activity) : startedAt;
  return (
    <div className="chat-run-strip" role="status" data-testid="chat-run-strip">
      <span
        className="button__spinner chat-run-strip__spinner"
        aria-hidden="true"
      />
      <span>Working</span>
      {since !== undefined && Number.isFinite(since) && (
        <ElapsedDuration since={since} />
      )}
      <TurnActivityProgress activity={activity} showSilence={false} />
    </div>
  );
}
