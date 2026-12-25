import type { ComponentPropsWithoutRef } from 'react';
import { CalendarGlyph } from './icons/Glyph';
import './PickerField.css';

/** A date, or a date and time: Station's field, the browser's calendar. */
export function DateField({
  type = 'date',
  className = '',
  ...input
}: Omit<ComponentPropsWithoutRef<'input'>, 'type'> & {
  type?: 'date' | 'datetime-local';
}) {
  return (
    <span className="picker-field">
      <input
        {...input}
        type={type}
        className={`control control--input ${className}`.trim()}
      />
      <span className="picker-field__icon">
        <CalendarGlyph />
      </span>
    </span>
  );
}
