import { type KeyboardEvent, type ReactNode, useRef, useState } from 'react';
import { ArrowDownGlyph, CheckGlyph } from './icons/Glyph';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from './ResponsiveDialogSurface';
import { Empty, LastingState } from './state';
import './ChoiceMenu.css';
import './control-surfaces.css';
import './SearchableChoice.css';

export interface SearchableOption {
  id: string;
  label: string;
  /** Quieter text beside the label. The filter reads it too. */
  note?: string;
  detail?: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}

/** A long list opens on the current choice, as a select does. */
function reveal(option: HTMLElement | null) {
  if (!option) return;
  // The panel takes its height from its trigger after the first commit.
  const frame = requestAnimationFrame(() =>
    option.scrollIntoView?.({ block: 'nearest' }),
  );
  return () => cancelAnimationFrame(frame);
}

/**
 * One choice from a list that can grow long: a filter above rows that scroll by
 * themselves, a sheet on a phone. For a short, fixed list use `ChoiceMenu`.
 */
export function SearchableChoice({
  id,
  label,
  listLabel = label ?? 'Choose',
  listTitle = listLabel,
  noun,
  value,
  options,
  placeholder,
  disabled = false,
  trigger,
  onChange,
}: {
  /** The form field that names this choice; its label points at `id`. */
  id?: string;
  label?: string;
  /** Names the open list where no field does. */
  listLabel?: string;
  listTitle?: string;
  /** What the rows are, in the plural: "agents". */
  noun: string;
  value: string;
  options: readonly SearchableOption[];
  /** Shown while no option is chosen. */
  placeholder?: string;
  disabled?: boolean;
  /** Replaces the plain current value in the closed control. */
  trigger?: ReactNode;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const optionsRef = useRef<HTMLDivElement>(null);
  const current =
    options.find((option) => option.id === value)?.label ??
    placeholder ??
    value;
  const query = filter.trim().toLowerCase();
  const shown = query
    ? options.filter(({ label, note }) =>
        [label, note].some((text) => text?.toLowerCase().includes(query)),
      )
    : options;

  function close() {
    setOpen(false);
    setFilter('');
  }
  function choose(option: SearchableOption) {
    onChange(option.id);
    close();
  }
  /** Arrows walk the rows; Enter in the filter takes the first match. */
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const inFilter = event.target === filterRef.current;
    if (event.key === 'Enter' && inFilter) {
      // The filter may sit in a form, which Enter must not send.
      event.preventDefault();
      const first = shown.find((option) => !option.disabled);
      if (query && first) choose(first);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const rows = [
      ...(optionsRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled)',
      ) ?? []),
    ];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown' && at < 0)
      // Into the list on the current choice, or on the first match.
      (rows.find((row) => row.ariaCurrent === 'true') ?? rows[0])?.focus();
    else if (event.key === 'ArrowUp' && at <= 0) filterRef.current?.focus();
    else rows[event.key === 'ArrowDown' ? at + 1 : at - 1]?.focus();
  }

  return (
    <>
      <button
        type="button"
        id={id}
        ref={triggerRef}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label && `${label}, ${current}`}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          setOpen(true);
        }}
        className={`choice-trigger searchable-choice__trigger${id === undefined ? '' : ' choice-trigger--field'}`}
      >
        {trigger ?? <span className="choice-menu__value">{current}</span>}
        <ArrowDownGlyph className="choice-caret" />
      </button>
      {open && !disabled && (
        <ResponsiveDialogSurface
          layer="popover"
          ariaLabel={listLabel}
          onClose={close}
          historyMode="entry"
          anchorRef={triggerRef}
          returnFocusTarget={triggerRef.current}
          // A desktop list opens ready to type into; a phone sheet does not
          // raise the keyboard over the list it just opened.
          initialFocusRef={filterRef}
          initialFocusPolicy="desktop"
          onPanelKeyDown={onKeyDown}
          overlayClassName="composer-popover-overlay"
          panelClassName="composer-popover-panel searchable-choice__list"
        >
          <ResponsiveDialogHeader
            title={listTitle}
            closeLabel={`Close ${noun} list`}
            onClose={close}
          />
          {options.length > 1 && (
            <div className="searchable-choice__filter-wrap">
              <input
                ref={filterRef}
                aria-label={`Filter ${noun}`}
                value={filter}
                onChange={(event) => {
                  setFilter(event.target.value);
                  // Matches start at the top, wherever the list was.
                  if (optionsRef.current) optionsRef.current.scrollTop = 0;
                }}
                placeholder={`Filter ${noun}…`}
                onClick={(event) => event.stopPropagation()}
                className="searchable-choice__filter"
              />
            </div>
          )}
          <div ref={optionsRef} className="searchable-choice__options">
            {shown.map((option) => {
              const selected = option.id === value;
              return (
                <button
                  type="button"
                  key={option.id}
                  disabled={option.disabled}
                  ref={selected && !query ? reveal : undefined}
                  aria-current={selected || undefined}
                  onClick={() => choose(option)}
                  className={`searchable-choice__option${selected ? ' searchable-choice__option--selected' : ''}`}
                >
                  {option.icon}
                  <span className="searchable-choice__text">
                    <span className="searchable-choice__label">
                      {option.label}
                      <LastingState>
                        {option.note && (
                          <span className="searchable-choice__note">
                            {option.note}
                          </span>
                        )}
                      </LastingState>
                    </span>
                    {option.detail && (
                      <span className="searchable-choice__detail">
                        {option.detail}
                      </span>
                    )}
                  </span>
                  {selected && (
                    <span className="searchable-choice__check">
                      <CheckGlyph />
                    </span>
                  )}
                </button>
              );
            })}
            {shown.length === 0 && (
              /* empty-state action: filter reset is adjacent */
              <Empty variant="compact" label={`No matching ${noun}`} />
            )}
          </div>
        </ResponsiveDialogSurface>
      )}
    </>
  );
}
