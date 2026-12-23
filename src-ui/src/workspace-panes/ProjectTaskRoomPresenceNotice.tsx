import { AttachedNotice } from '../components/state/AttachedNotice';
import { useProjectTaskRoomContext } from './ProjectTaskRoomContext';

/**
 * Why this viewer is not shown as present in the Task. Station keeps trying, so
 * it goes away by itself. It hangs from its parent, a containing block.
 */
export function ProjectTaskRoomPresenceNotice({ taskId }: { taskId: string }) {
  const room = useProjectTaskRoomContext(taskId);
  return (
    <AttachedNotice
      place="over"
      className="task-room-presence-notice"
      notice={
        room?.presenceError
          ? {
              tone: 'warning',
              text: room.presenceError,
              action: { label: 'Try again', onClick: room.retryPresence },
            }
          : null
      }
    />
  );
}
