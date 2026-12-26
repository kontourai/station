import { ErrorState } from '../components/state';
import { useProjectTaskRoomContext } from './ProjectTaskRoomContext';

/** Why this viewer is not shown as present in the Task, and the way to retry. */
export function ProjectTaskRoomPresenceNotice({ taskId }: { taskId: string }) {
  const room = useProjectTaskRoomContext(taskId);
  if (!room?.presenceError) return null;
  return (
    <ErrorState
      variant="compact"
      title={room.presenceError}
      onRetry={room.retryPresence}
    />
  );
}
