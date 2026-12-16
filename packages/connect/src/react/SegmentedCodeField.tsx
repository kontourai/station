import './SegmentedCodeField.css';
import { Fragment, type InputHTMLAttributes, type Ref } from 'react';

export function SegmentedCodeField({
  length,
  groupAt,
  separator,
  value,
  inputProps,
  inputRef,
}: {
  length: 10 | 6;
  groupAt: 5 | 3;
  separator: 'dash' | 'gap';
  value: string;
  inputProps: InputHTMLAttributes<HTMLInputElement>;
  inputRef: Ref<HTMLInputElement>;
}) {
  return (
    <div
      className={
        separator === 'dash'
          ? 'pairing-code-field'
          : 'pairing-code-field pairing-code-field--number'
      }
    >
      <div className="pairing-code-field__cells" aria-hidden="true">
        {Array.from({ length }, (_, index) => (
          <Fragment key={index}>
            {index === groupAt ? (
              separator === 'dash' ? (
                <span className="pairing-code-field__dash">–</span>
              ) : (
                <span className="pairing-code-field__gap" />
              )
            ) : null}
            <span
              className="pairing-code-field__cell"
              data-filled={value[index] ? 'true' : undefined}
              data-current={index === value.length ? 'true' : undefined}
            >
              {value[index] ?? ''}
            </span>
          </Fragment>
        ))}
      </div>
      <input
        ref={inputRef}
        className="pairing-code-field__input"
        {...inputProps}
      />
    </div>
  );
}
