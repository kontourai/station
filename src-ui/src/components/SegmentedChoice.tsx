import type { ReactNode } from 'react';
import './Segmented.css';

export function SegmentedChoice<T extends string | number>({
  name,
  label,
  options,
  preview,
  value,
  onChange,
}: {
  name: string;
  label: string;
  preview?: (value: T) => ReactNode;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      className="segmented segmented--choice"
      data-preview={preview ? true : undefined}
      role="radiogroup"
      aria-label={label}
    >
      {options.map((option) => (
        <label
          key={option.value}
          className={`segmented__option${value === option.value ? ' is-selected' : ''}`}
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          {preview?.(option.value)}
          {option.label}
        </label>
      ))}
    </div>
  );
}
