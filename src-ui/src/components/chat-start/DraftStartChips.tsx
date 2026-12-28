import type { InitialChatMemoryMode } from '@kontourai/station-contracts/knowledge-memory';
import { CloseGlyph } from '../icons/Glyph';

// Only the dock can open a draft with these choices. Keep the controls in
// its chunk so they arrive with the draft and Home never has to load them.
export function RemovableStartChip({
  label,
  removeLabel,
  onRemove,
  disabled,
  className,
}: {
  label: string;
  removeLabel: string;
  onRemove: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <span
      className={`start-composer__chip start-composer__chip--removable${className ? ` ${className}` : ''}`}
    >
      <span className="start-composer__chip-text">{label}</span>
      <button
        type="button"
        className="start-composer__chip-remove"
        aria-label={removeLabel}
        disabled={disabled}
        onClick={onRemove}
      >
        <CloseGlyph />
      </button>
    </span>
  );
}

export function DraftMemoryChip({
  mode,
  onRemove,
  disabled,
}: {
  mode: InitialChatMemoryMode;
  onRemove: () => void;
  disabled?: boolean;
}) {
  return (
    <RemovableStartChip
      label={mode === 'temporary' ? 'Temporary' : 'Don’t remember'}
      removeLabel="Reset private memory to Normal"
      onRemove={onRemove}
      disabled={disabled}
    />
  );
}

export function DraftSkillChip({
  title,
  onRemove,
}: {
  title: string;
  onRemove: () => void;
}) {
  return (
    <RemovableStartChip
      label={title}
      removeLabel={`Remove visual skill ${title}`}
      onRemove={onRemove}
    />
  );
}

export function DraftContextChips({
  items,
  selectedIds,
  onToggle,
  disabledReason,
}: {
  items: readonly { id: string; label: string; detail: string }[];
  selectedIds: readonly string[];
  onToggle: (id: string) => void;
  disabledReason?: string;
}) {
  if (!items.length) return null;
  return (
    <fieldset
      className="start-composer__context"
      aria-label="Context for this chat"
      disabled={!!disabledReason}
      aria-describedby={disabledReason}
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className="start-composer__context-chip"
          disabled={!!disabledReason}
          aria-describedby={disabledReason}
          aria-pressed={selectedIds.includes(item.id)}
          aria-label={`${item.label}: ${item.detail}`}
          title={item.detail}
          onClick={() => onToggle(item.id)}
        >
          <span className="start-composer__context-label">{item.label}</span>
          <span className="start-composer__context-detail">{item.detail}</span>
        </button>
      ))}
    </fieldset>
  );
}
