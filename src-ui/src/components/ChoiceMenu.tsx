import { type ReactNode, useRef } from 'react';
import {
  ActionOverflowMenu,
  type OverflowMenuHandle,
} from './ActionOverflowMenu';
import { ArrowDownGlyph } from './icons/Glyph';
import './ChoiceMenu.css';

const TYPING_PAUSE_MS = 600;

/** Open on the current choice, and jump to a typed name, as a select does. */
function startOnChoice(open: boolean) {
  const menu = open
    ? document.activeElement?.closest<HTMLElement>('[role="menu"]')
    : null;
  if (!menu) return;
  const rows = [
    ...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
  ];
  rows.find((row) => row.getAttribute('aria-checked') === 'true')?.focus();
  let typed = '';
  let typedAt = 0;
  menu.addEventListener('keydown', (event) => {
    if (event.key.length !== 1 || event.ctrlKey || event.metaKey) return;
    if (event.timeStamp - typedAt > TYPING_PAUSE_MS) typed = '';
    // Space chooses the row, unless it is part of a name being typed.
    if (event.key === ' ' && !typed) return;
    event.preventDefault();
    typed += event.key.toLowerCase();
    typedAt = event.timeStamp;
    // One letter again and again steps through the names it starts.
    const repeated = [...typed].every((letter) => letter === typed[0]);
    const query = repeated ? typed.charAt(0) : typed;
    const current = rows.indexOf(document.activeElement as HTMLElement);
    const from = current + (repeated ? 1 : 0);
    [...rows.slice(from), ...rows.slice(0, from)]
      .find((row) => row.textContent?.trim().toLowerCase().startsWith(query))
      ?.focus();
  });
}

/** A short, single-choice list. Keep the active value visible when closed. */
export function ChoiceMenu<T extends string>({
  label,
  value,
  options,
  icon,
  showLabel = false,
  appearance = 'pill',
  fieldId,
  placeholder,
  disabled = false,
  describedBy,
  testId,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly {
    id: T;
    label: string;
    icon?: ReactNode;
    /** Rows that name the same group stand together under it. */
    group?: string;
    /** Why this row can't be chosen now. It stays in the list. */
    unavailable?: string;
  }[];
  icon?: ReactNode;
  showLabel?: boolean;
  /** Match adjacent action buttons. A labelled Field always uses input styling. */
  appearance?: 'pill' | 'action';
  /** In a form `Field`: the id its label points at. Looks like its inputs. */
  fieldId?: string;
  /** Shown while no option is chosen. */
  placeholder?: string;
  disabled?: boolean;
  describedBy?: string;
  testId?: string;
  onChange: (value: T) => void;
}) {
  const menu = useRef<OverflowMenuHandle>(null);
  const kind = fieldId === undefined ? appearance : 'field';
  const selected = options.find((option) => option.id === value);
  const current = selected?.label ?? placeholder ?? value;
  return (
    <ActionOverflowMenu
      handleRef={menu}
      label={`${label}, ${current}`}
      menuLabel={label}
      disabled={disabled}
      triggerSize={kind === 'action' ? 'md' : 'sm'}
      matchTriggerWidth={kind !== 'pill'}
      closeOnBack={kind !== 'pill'}
      triggerProps={{
        id: fieldId,
        'aria-describedby': describedBy,
        'data-testid': testId,
        onKeyDown: (event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          menu.current?.open();
        },
      }}
      onOpenChange={startOnChoice}
      triggerClassName={`choice-trigger choice-menu${kind === 'pill' ? '' : ` choice-trigger--${kind}`}`}
      triggerText={
        <>
          {selected?.icon ?? icon}
          {showLabel && <span className="choice-menu__label">{label} </span>}
          <span className="choice-menu__value">{current}</span>
        </>
      }
      triggerGlyph={<ArrowDownGlyph className="choice-caret" />}
      actions={options.map((option, index) => ({
        key: option.id,
        label: option.label,
        ...(option.group && option.group !== options[index - 1]?.group
          ? { heading: option.group, separatorBefore: true }
          : {}),
        disabled: option.unavailable !== undefined,
        disabledReason: option.unavailable,
        glyph: option.icon,
        exclusive: true,
        checked: option.id === value,
        onSelect: () => onChange(option.id),
      }))}
      showIndicators
    />
  );
}
