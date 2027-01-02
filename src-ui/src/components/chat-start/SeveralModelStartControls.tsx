import { type ReactNode, useId } from 'react';
import { Button } from '../Button';
import { PlusGlyph } from '../icons/Glyph';
import { RemovableStartChip } from './DraftStartChips';
import { MAX_START_MODELS } from './startChatSelection';

export function SeveralModelRow({
  control,
  count,
  onAdd,
}: {
  control: ReactNode;
  count: number;
  onAdd: (trigger: HTMLElement) => void;
}) {
  const modelLimitId = useId();
  const canAdd = count < MAX_START_MODELS;
  return (
    <>
      <div className="start-composer__model-row">
        {control}
        <Button
          type="button"
          variant="secondary"
          className="start-composer__add-model"
          aria-label="Add model"
          aria-haspopup="dialog"
          disabled={!canAdd}
          title="Add model"
          aria-describedby={canAdd ? undefined : modelLimitId}
          onClick={(event) => onAdd(event.currentTarget)}
        >
          <PlusGlyph />
        </Button>
      </div>
      {!canAdd && (
        <span id={modelLimitId} className="start-composer__start-reason">
          Up to {MAX_START_MODELS} models.
        </span>
      )}
    </>
  );
}

export function ExtraModelChip({
  label,
  onRemove,
}: {
  label: string;
  onRemove: () => void;
}) {
  return (
    <RemovableStartChip
      label={`Also on ${label}`}
      removeLabel={`Remove model ${label}`}
      onRemove={onRemove}
      className="start-composer__chip--extra-model"
    />
  );
}
