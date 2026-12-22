import type {
  SpatialBoard,
  SpatialBoardPin,
  WorkReference,
} from '@kontourai/station-contracts';
import {
  SpatialBoardRequestError,
  useCleanupSpatialBoardPinsMutation,
  useCreateSpatialBoardPinMutation,
  useSetSpatialBoardCameraMutation,
  useSetSpatialBoardTitleMutation,
} from '@kontourai/station-sdk/spatial-board';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import type { FormEvent } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/Button';

export function BoardMutationError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p className="spatial-board__mutation-error" role="alert">
      {error instanceof SpatialBoardRequestError && error.conflict
        ? 'The Board change was refused. Review the latest Board before trying again.'
        : 'The Board change could not be confirmed. Refresh the Board before trying again.'}
    </p>
  );
}

export function BoardTitleEditor({ board }: { board: SpatialBoard }) {
  const title = useSetSpatialBoardTitleMutation();
  const [value, setValue] = useState(board.title);
  const [editing, setEditing] = useState(false);
  const next = value.trim();
  const canSave = next.length > 0 && next !== board.title;
  const observedBoardTitle = useRef(board.title);
  useEffect(() => {
    if (observedBoardTitle.current === board.title) return;
    observedBoardTitle.current = board.title;
    if (!editing) setValue(board.title);
  }, [board.title, editing]);
  return (
    <form
      className="spatial-board__title"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave && !title.isPending)
          title.mutate({ expectedRevision: board.revision, title: next });
      }}
    >
      <label>
        Board title
        <input
          className="editor-input"
          aria-label="Board title"
          value={value}
          onFocus={() => setEditing(true)}
          onBlur={() => setEditing(false)}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
      <Button
        size="sm"
        type="submit"
        disabled={!canSave}
        pending={title.isPending}
      >
        Save title
      </Button>
      <BoardMutationError error={title.error} />
    </form>
  );
}

export function CameraControls({ board }: { board: SpatialBoard }) {
  const camera = useSetSpatialBoardCameraMutation();
  const set = (zoom: number, reset = false) =>
    camera.mutate({
      expectedRevision: board.revision,
      camera: reset
        ? { x: 0, y: 0, zoom: 1 }
        : { ...board.camera, zoom: Math.max(0.1, Math.min(8, zoom)) },
    });
  return (
    <fieldset className="spatial-board__camera">
      <legend>Canvas zoom</legend>
      <Button
        size="sm"
        pending={camera.isPending}
        aria-label="Zoom out"
        onClick={() => set(board.camera.zoom / 1.25)}
      >
        −
      </Button>
      <output aria-label="Zoom level">
        {Math.round(board.camera.zoom * 100)}%
      </output>
      <Button
        size="sm"
        pending={camera.isPending}
        aria-label="Zoom in"
        onClick={() => set(board.camera.zoom * 1.25)}
      >
        +
      </Button>
      <Button
        size="sm"
        pending={camera.isPending}
        aria-label="Reset canvas"
        onClick={() => set(1, true)}
      >
        Reset
      </Button>
      <BoardMutationError error={camera.error} />
    </fieldset>
  );
}

export function CleanupMissingPins({
  board,
  missingReferences,
}: {
  board: SpatialBoard;
  missingReferences: readonly WorkReference[];
}) {
  const cleanup = useCleanupSpatialBoardPinsMutation();
  if (!missingReferences.length) return null;
  return (
    <div className="spatial-board__cleanup">
      <Button
        size="sm"
        onClick={() =>
          cleanup.mutate({
            expectedRevision: board.revision,
            missingReferences,
          })
        }
        pending={cleanup.isPending}
        aria-label={`Remove ${missingReferences.length} confirmed missing pins`}
      >
        Remove missing ({missingReferences.length})
      </Button>
      <BoardMutationError error={cleanup.error} />
    </div>
  );
}

type PinKind =
  | 'project'
  | 'task'
  | 'session'
  | 'approval'
  | 'agent'
  | 'scheduler-receipt'
  | 'review-receipt'
  | 'flow-run'
  | 'artifact';

function pinReference(
  kind: PinKind,
  id: string,
  scope: string,
  gateId: string,
): WorkReference | null {
  if (!id) return null;
  switch (kind) {
    case 'task':
      return scope ? { kind, id, projectId: scope } : null;
    case 'scheduler-receipt':
      return { kind: 'receipt', owner: 'scheduler-run', id };
    case 'review-receipt':
      return scope
        ? {
            kind: 'receipt',
            owner: 'independent-review',
            id,
            projectSlug: scope,
          }
        : null;
    case 'flow-run':
      return scope
        ? {
            kind: 'run',
            owner: 'flow',
            id,
            projectId: scope,
            ...(gateId ? { gateId } : {}),
          }
        : null;
    case 'artifact':
      return scope
        ? { kind: 'artifact', owner: 'run-output', id, runId: scope }
        : null;
    default:
      return { kind, id };
  }
}

export function AddPinForm({ board }: { board: SpatialBoard }) {
  const create = useCreateSpatialBoardPinMutation();
  const [open, setOpen] = useState(true);
  const initialFieldRef = useRef<HTMLSelectElement>(null);
  const [kind, setKind] = useState<PinKind>('task');
  const [id, setId] = useState('');
  const [scope, setScope] = useState('');
  const [gateId, setGateId] = useState('');
  const reference = pinReference(kind, id.trim(), scope.trim(), gateId.trim());
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!reference || create.isPending) return;
    const pin: SpatialBoardPin = {
      id: randomCorrelationId(),
      reference,
      x: 24 + (board.pins.length % 4) * 220,
      y: 24 + Math.floor(board.pins.length / 4) * 280,
      width: 200,
      height: 240,
      order: board.pins.length,
    };
    create.mutate(
      { expectedRevision: board.revision, pin },
      { onSuccess: () => setId((current) => (current === id ? '' : current)) },
    );
  };
  return (
    <details
      className="spatial-board__add-disclosure"
      open={open}
      onToggle={(event) => {
        const expanded = event.currentTarget.open;
        // Wait for the browser to reveal the field. Initial mount also fires toggle.
        if (expanded && !open) initialFieldRef.current?.focus();
        setOpen(expanded);
      }}
    >
      <summary>Add a pin</summary>
      <form className="spatial-board__add" onSubmit={submit}>
        <label>
          Reference kind
          <select
            className="editor-select"
            ref={initialFieldRef}
            value={kind}
            onChange={(event) => setKind(event.target.value as typeof kind)}
          >
            <option value="task">Task</option>
            <option value="session">Session</option>
            <option value="project">Project</option>
            <option value="approval">Approval request</option>
            <option value="scheduler-receipt">Scheduled outcome</option>
            <option value="review-receipt">Review result</option>
            <option value="flow-run">Gate or run</option>
            <option value="artifact">Artifact</option>
            <option value="agent">Agent</option>
          </select>
        </label>
        <label>
          Exact reference ID
          <input
            className="editor-input"
            value={id}
            onChange={(event) => setId(event.target.value)}
          />
        </label>
        {['task', 'review-receipt', 'flow-run', 'artifact'].includes(kind) && (
          <label>
            {kind === 'task'
              ? 'Exact Task Project slug'
              : kind === 'flow-run'
                ? 'Exact Project ID'
                : kind === 'review-receipt'
                  ? 'Exact Project slug'
                  : 'Exact run ID'}
            <input
              className="editor-input"
              value={scope}
              onChange={(event) => setScope(event.target.value)}
            />
          </label>
        )}
        {kind === 'flow-run' && (
          <label>
            Exact gate ID (optional)
            <input
              className="editor-input"
              value={gateId}
              onChange={(event) => setGateId(event.target.value)}
            />
          </label>
        )}
        <Button
          type="submit"
          variant="primary"
          disabled={!reference}
          pending={create.isPending}
        >
          Pin work
        </Button>
        <BoardMutationError error={create.error} />
      </form>
    </details>
  );
}
