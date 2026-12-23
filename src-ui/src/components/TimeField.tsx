import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { useCoarsePointer } from '../hooks/useCoarsePointer';
import { HALF_HOURS, parseClock, readClock } from '../lib/clockTime';
import { AnchoredMenu } from './AnchoredMenu';
import { ClockGlyph } from './icons/Glyph';
import './PickerField.css';

const EMPTY = 'Choose a time';

const minutes = (value: string) =>
  Number(value.slice(0, 2)) * 60 + Number(value.slice(3));

/** The listed time closest to a value, so an odd one still opens in place. */
function nearest(value: string | undefined) {
  if (!value) return 0;
  return Math.min(HALF_HOURS.length - 1, Math.round(minutes(value) / 30));
}

/**
 * A time of day, stored as "HH:MM" and written as the reader writes it. With a
 * mouse it is a text field with a list of half hours; a finger gets the
 * phone's own time wheel, which people already know.
 */
export function TimeField({
  id,
  'aria-label': ariaLabel,
  value,
  disabled = false,
  refuse,
  onChange,
}: {
  id: string;
  'aria-label'?: string;
  value: string;
  disabled?: boolean;
  /** Why a time can't be used here; it is said where the list is. */
  refuse?: (value: string) => string | undefined;
  onChange: (value: string) => void;
}) {
  const coarse = useCoarsePointer();
  const listId = useId();
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  /** The text being typed; undefined while the field shows its value. */
  const [draft, setDraft] = useState<string>();
  const [active, setActive] = useState(0);
  const typed = draft === undefined ? undefined : parseClock(draft);
  const refusal = typed && refuse?.(typed);

  useEffect(() => {
    if (open)
      list.current?.children[active]?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active]);

  if (coarse)
    return (
      <span className="picker-field picker-field--time">
        <span
          className="control control--input picker-field__face"
          aria-hidden="true"
        >
          {readClock(value) || EMPTY}
        </span>
        <span className="picker-field__icon">
          <ClockGlyph />
        </span>
        <input
          id={id}
          type="time"
          className="picker-field__native"
          aria-label={ariaLabel}
          value={value}
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value;
            if (next && !refuse?.(next)) onChange(next);
          }}
        />
      </span>
    );

  function show() {
    setActive(nearest(typed ?? value));
    setOpen(true);
  }
  function close() {
    setOpen(false);
    setDraft(undefined);
  }
  function commit(next: string | undefined) {
    if (next && next !== value && !refuse?.(next)) onChange(next);
    close();
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) return show();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = Math.max(0, Math.min(HALF_HOURS.length - 1, active + step));
      setActive(next);
      setDraft(readClock(HALF_HOURS[next]!));
    } else if (event.key === 'Enter' && open) {
      // Take the time; a second Enter may send the form.
      event.preventDefault();
      if (draft !== undefined && (!typed || refusal)) return;
      commit(typed ?? HALF_HOURS[active]);
    } else if (event.key === 'Escape' && open) {
      // Only the list closes, not the dialog the field is in.
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }

  const invalid = draft !== undefined && draft !== '' && (!typed || !!refusal);
  return (
    <span className="picker-field picker-field--time">
      <input
        id={id}
        ref={field}
        type="text"
        role="combobox"
        className="control control--input"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${listId}-hint` : undefined}
        autoComplete="off"
        placeholder={EMPTY}
        spellCheck={false}
        disabled={disabled}
        value={draft ?? readClock(value)}
        onClick={() => {
          if (!open) show();
          field.current?.select();
        }}
        onChange={(event) => {
          setDraft(event.target.value);
          const next = parseClock(event.target.value);
          if (next) setActive(nearest(next));
          setOpen(true);
        }}
        onBlur={() => commit(typed)}
        onKeyDown={onKeyDown}
      />
      <span className="picker-field__icon">
        <ClockGlyph />
      </span>
      <AnchoredMenu
        open={open && !disabled}
        role="presentation"
        focusOnOpen={false}
        anchorRef={field}
        placement="start"
        gap={4}
        layer="--layer-surface-popover"
        className="menu-surface picker-field__times"
        onClose={close}
        style={{ minWidth: field.current?.offsetWidth }}
      >
        {invalid ? (
          <div
            id={`${listId}-hint`}
            className="picker-field__hint"
            role="status"
          >
            {refusal || `Try ${wallExample()}`}
          </div>
        ) : (
          <div ref={list} id={listId} role="listbox" aria-label="Times">
            {HALF_HOURS.map((time, index) => (
              // biome-ignore lint/a11y/useKeyWithClickEvents: the field keeps focus and owns the keys.
              <div
                key={time}
                id={`${listId}-${index}`}
                role="option"
                tabIndex={-1}
                aria-selected={index === active}
                className="picker-field__time"
                // Keep focus in the field: its blur would close the list first.
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => commit(time)}
              >
                {readClock(time)}
              </div>
            ))}
          </div>
        )}
      </AnchoredMenu>
    </span>
  );
}

/** Two ways to write a time, the first as this reader's locale does. */
function wallExample() {
  return `${readClock('08:15')} or 14:00`;
}
