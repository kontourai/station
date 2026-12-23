import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import { Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import {
  modelIdentityLabel,
  modelOptionLabel,
  type SelectableModel,
} from '../../utils/modelCapabilities';
import { Button } from '../Button';

/**
 * The queue is waiting for a model: the engine no longer offers the one its
 * first message asks for, so Station sent nothing. Only the person who queued
 * it can answer; anyone else reads why the queue is not moving.
 */
export function HeldModelNotice({
  entry,
  waiting,
  models,
  busy,
  onChoose,
}: {
  entry: ConversationInboxEntry & { heldModel: string };
  /** This person's messages waiting, the held one included. */
  waiting: number;
  models: readonly SelectableModel[];
  busy?: boolean;
  onChoose?: (model: string, all: boolean) => void;
}) {
  const id = useId();
  const offered = models.filter(
    (model) =>
      !model.unlisted &&
      model.available !== false &&
      model.id !== entry.heldModel,
  );
  const [picked, setPicked] = useState<string>();
  const model = offered.some(({ id }) => id === picked)
    ? picked
    : offered[0]?.id;
  const answer =
    entry.ownedByCaller && onChoose && model ? onChoose : undefined;
  return (
    <div className="queued-messages__hold queued-messages__hold--model">
      <p className="queued-messages__failure-text" role="status">
        {`${modelIdentityLabel(entry.heldModel)} is no longer offered. ${
          waiting === 1 ? '1 message is' : `${waiting} messages are`
        } waiting, and new ones will wait too.`}
      </p>
      {answer && model && (
        <div className="queued-messages__hold-answer">
          <label className="sr-only" htmlFor={id}>
            Model to use instead
          </label>
          <Select
            id={id}
            value={model}
            disabled={busy}
            onChange={(event) => setPicked(event.target.value)}
          >
            {offered.map((option) => (
              <option key={option.id} value={option.id}>
                {/* As the sentence above names models: the version must fit. */}
                {modelOptionLabel(option).replace(/^Claude (?=\S)/, '')}
              </option>
            ))}
          </Select>
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={() => answer(model, waiting > 1)}
          >
            {waiting > 1 ? `Use for all ${waiting}` : 'Use for this message'}
          </Button>
          {waiting > 1 && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => answer(model, false)}
            >
              Only the first
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
