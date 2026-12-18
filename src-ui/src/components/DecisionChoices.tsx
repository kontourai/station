import type { Ref } from 'react';
import './DecisionChoices.css';

/** Native choices inside the caller's labelled fieldset. The caller owns the answer and submission. */
export function DecisionChoices({
  name,
  options,
  multiple = false,
  selected,
  onChoose,
  firstInputRef,
  invalid,
}: {
  name: string;
  options: readonly { value: string; label: string; description?: string }[];
  multiple?: boolean;
  selected: (value: string) => boolean;
  onChoose: (value: string) => void;
  firstInputRef?: Ref<HTMLInputElement>;
  invalid?: boolean;
}) {
  return (
    <div className="decision-choices">
      {options.map((option, index) => (
        <label key={option.value} className="decision-choices__option">
          <input
            ref={index === 0 ? firstInputRef : undefined}
            type={multiple ? 'checkbox' : 'radio'}
            name={name}
            checked={selected(option.value)}
            aria-invalid={invalid}
            onChange={() => onChoose(option.value)}
          />
          <span>
            <strong>{option.label}</strong>
            {option.description && <span>{option.description}</span>}
          </span>
        </label>
      ))}
    </div>
  );
}
