import type { ReactNode } from 'react';
import { ActionOverflowMenu } from './ActionOverflowMenu';
import { ArrowDownGlyph } from './icons/Glyph';
import './ChoiceMenu.css';

/** A short, single-choice list. Keep the active value visible when closed. */
export function ChoiceMenu<T extends string>({
  label,
  value,
  options,
  icon,
  showLabel = false,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { id: T; label: string; icon?: ReactNode }[];
  icon?: ReactNode;
  showLabel?: boolean;
  onChange: (value: T) => void;
}) {
  const selected = options.find((option) => option.id === value);
  const current = selected?.label ?? value;
  return (
    <ActionOverflowMenu
      label={`${label}, ${current}`}
      menuLabel={label}
      triggerClassName="choice-trigger choice-menu"
      triggerText={
        <>
          {selected?.icon ?? icon}
          {showLabel && <span className="choice-menu__label">{label}</span>}
          <span className="choice-menu__value">{current}</span>
        </>
      }
      triggerGlyph={<ArrowDownGlyph className="choice-caret" />}
      actions={options.map((option) => ({
        key: option.id,
        label: option.label,
        glyph: option.icon,
        exclusive: true,
        checked: option.id === value,
        onSelect: () => onChange(option.id),
      }))}
      showIndicators
    />
  );
}
