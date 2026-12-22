import { Button } from '../components/Button';
import { useProjectTaskRoomContext } from './ProjectTaskRoomContext';

/** Why this viewer is not shown as present in the Task, and the way to retry. */
export function ProjectTaskRoomPresenceNotice({ taskId }: { taskId: string }) {
  const room = useProjectTaskRoomContext(taskId);
  if (!room?.presenceError) return null;
  return (
    <p className="task-room-inline-status" role="alert">
      {room.presenceError}{' '}
      <Button variant="ghost" size="sm" onClick={room.retryPresence}>
        Retry
      </Button>
    </p>
  );
}
