import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { useCreateTaskReferenceMutation } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { AttachmentGlyph } from '../../components/icons/Glyph';
import { describeWriteFailure, ErrorState } from '../../components/state';

export function IssueReference({
  url,
  tasks,
  onOpen,
}: {
  url: string;
  tasks: readonly TaskRecord[];
  onOpen: (id: string) => void;
}) {
  const [target, setTarget] = useState('');
  const attach = useCreateTaskReferenceMutation();
  const open = tasks.filter(
    (task) => task.status !== 'done' && task.status !== 'canceled',
  );
  if (!open.length) return null;
  return (
    <details>
      <summary>
        <AttachmentGlyph /> Attach to an existing Task
      </summary>
      <p>The Task keeps its primary issue.</p>
      <div className="issue-import__filters">
        <Select
          aria-label="Existing Task"
          value={target}
          disabled={attach.isPending}
          onChange={(event) => setTarget(event.target.value)}
        >
          <option value="">Choose a Task</option>
          {open.map((task) => (
            <option key={task.id} value={task.id}>
              {task.title}
            </option>
          ))}
        </Select>
        <Button
          disabled={!open.some((task) => task.id === target)}
          pending={attach.isPending}
          pendingLabel="Attaching…"
          onClick={() =>
            attach.mutate(
              {
                taskId: target,
                kind: 'external',
                targetId: url,
                sourceSurface: 'ui',
              },
              { onSuccess: () => onOpen(target) },
            )
          }
        >
          Attach link
        </Button>
      </div>
      {attach.error && (
        <ErrorState
          variant="compact"
          title="Couldn’t attach link"
          description={describeWriteFailure(attach.error, 'attach the link')}
        />
      )}
    </details>
  );
}
