import type { Ref } from 'react';
import { CheckboxGlyph } from './Checkbox';
import './DecisionChoices.css';

/** Native choices inside the caller's labelled fieldset. The caller owns the answer and submission. */
export function DecisionChoices<T extends string>({
  name,
  options,
  multiple = false,
  disabled,
  selected,
  onChoose,
  firstInputRef,
  invalid,
}: {
  name: string;
  options: readonly { value: T; label: string; description?: string }[];
  multiple?: boolean;
  disabled?: boolean;
  selected: (value: T) => boolean;
  onChoose: (value: T) => void;
  firstInputRef?: Ref<HTMLInputElement>;
  invalid?: boolean;
}) {
  return (
    <div className="decision-choices">
      {options.map((option, index) => {
        const checked = selected(option.value);
        return (
          <label key={option.value} className="decision-choices__option">
            <input
              ref={index === 0 ? firstInputRef : undefined}
              type={multiple ? 'checkbox' : 'radio'}
              name={name}
              checked={checked}
              disabled={disabled}
              aria-invalid={invalid}
              onChange={() => onChoose(option.value)}
            />
            {multiple ? (
              <CheckboxGlyph checked={checked} />
            ) : (
              <span className="decision-choices__radio" aria-hidden="true" />
            )}
            <span className="decision-choices__text">
              <strong>{option.label}</strong>
              {option.description && <span>{option.description}</span>}
            </span>
          </label>
        );
      })}
    </div>
  );
}
