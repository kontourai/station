import type { TaskRoomContextSnapshot } from '@kontourai/station-contracts/task-room-work';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';

export function TaskRoomBriefPreview({
  brief,
  changed,
  onClose,
  onAccept,
  onRemove,
}: {
  brief: TaskRoomContextSnapshot;
  changed: boolean;
  onClose(): void;
  onAccept(): void;
  onRemove(): void;
}) {
  return (
    <Dialog
      title={changed ? 'Brief changed' : 'Task brief'}
      subtitle={
        changed
          ? 'Review the new version before sending.'
          : 'Saved Task and recent private chat. File names only for earlier attachments.'
      }
      closeLabel="Close brief preview"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onRemove}>
            Message only
          </Button>
          <Button variant="primary" onClick={onAccept}>
            {changed ? 'Use updated brief' : 'Done'}
          </Button>
        </>
      }
    >
      <div className="task-room-brief-preview">
        <strong>{brief.title}</strong>
        {brief.description && <p>{brief.description}</p>}
        {brief.text && <p>{brief.text}</p>}
        <details>
          <summary>Version details</summary>
          <dl>
            <dt>Document revision</dt>
            <dd>{brief.documentRevision}</dd>
            <dt>Attachment fingerprint</dt>
            <dd>{brief.digest}</dd>
          </dl>
        </details>
      </div>
    </Dialog>
  );
}
