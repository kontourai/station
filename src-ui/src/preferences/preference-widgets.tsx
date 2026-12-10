import { Select } from '@kontourai/ui/react';
import { Toggle } from '../components/Toggle';
import type { PreferenceDescriptor } from './preference-descriptor';

export function PreferenceControl({
  control,
  label,
  name,
  value,
  disabled,
  onChange,
}: {
  control: PreferenceDescriptor['control'];
  label: string;
  name: string;
  value: unknown;
  disabled: boolean;
  onChange: (value: unknown) => void;
}) {
  if (control.kind === 'switch')
    return (
      <Toggle
        label={label}
        checked={Boolean(value)}
        onChange={onChange}
        disabled={disabled || undefined}
      />
    );
  if (control.kind !== 'choice') return null;
  if (control.look === 'select') {
    return (
      <Select
        aria-label={label}
        value={String(value)}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {control.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    );
  }
  return (
    <div className="appearance-mode">
      <div className="segmented" role="radiogroup" aria-label={label}>
        {control.options.map((option) => (
          <label
            key={option.value}
            className={`segmented__option appearance-mode__option${value === option.value ? ' is-selected' : ''}`}
          >
            <input
              type="radio"
              className="appearance__radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              disabled={disabled || undefined}
              onChange={() => onChange(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
    </div>
  );
}
