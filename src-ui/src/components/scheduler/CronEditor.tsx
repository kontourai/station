import { useRef, useState } from 'react';

const CRON_FIELDS = [
  { label: 'minute', range: '0-59', allowed: [0, 59] },
  { label: 'hour', range: '0-23', allowed: [0, 23] },
  { label: 'day', range: '1-31', allowed: [1, 31] },
  { label: 'month', range: '1-12', allowed: [1, 12] },
  { label: 'weekday', range: '0-6', allowed: [0, 6] },
];

const CRON_SYNTAX = [
  { sym: '*', desc: 'any value' },
  { sym: ',', desc: 'value list separator' },
  { sym: '-', desc: 'range of values' },
  { sym: '/', desc: 'step values' },
];

function validateCronField(
  value: string,
  min: number,
  max: number,
): string | null {
  if (!value || value.trim() === '') return 'required';
  if (value === '*') return null;
  for (const part of value.split(',')) {
    const [range, step] = part.split('/');
    if (step && (Number.isNaN(+step) || +step < 1))
      return `invalid step "${step}"`;
    if (range === '*') continue;
    if (range.includes('-')) {
      const [a, b] = range.split('-').map(Number);
      if (Number.isNaN(a) || Number.isNaN(b))
        return `"${range}" is not a valid range`;
      if (a < min || b > max) return `range must be ${min}-${max}`;
      if (a > b) return `${a} > ${b} in range`;
    } else {
      const n = Number(range);
      if (Number.isNaN(n)) return `"${range}" is not a number`;
      if (n < min || n > max) return `must be ${min}-${max}`;
    }
  }
  return null;
}

export function CronEditor({
  value,
  onChange,
}: {
  value: string;
  onChange: (cron: string) => void;
}) {
  const parts = (value || '* * * * *').split(/\s+/);
  while (parts.length < 5) parts.push('*');
  const [active, setActive] = useState<number | null>(null);
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

  const setPart = (idx: number, val: string) => {
    const next = [...parts];
    next[idx] = val;
    onChange(next.join(' '));
  };

  const errors = parts.map((p, i) =>
    validateCronField(p, CRON_FIELDS[i].allowed[0], CRON_FIELDS[i].allowed[1]),
  );
  const hasError = errors.some((e) => e !== null);

  return (
    <div className="cron-editor">
      <div
        className={`cron-editor__fields ${hasError ? 'cron-editor__fields--error' : ''}`}
      >
        {parts.map((p, i) => (
          <input
            key={i}
            id={`cron-field-${i}`}
            ref={(el) => {
              inputRefs.current[i] = el;
            }}
            className={`cron-editor__input ${errors[i] ? 'cron-editor__input--error' : ''}`}
            aria-label={CRON_FIELDS[i].label}
            value={p}
            onChange={(e) => setPart(i, e.target.value)}
            onFocus={() => setActive(i)}
            onBlur={() => setActive(null)}
          />
        ))}
      </div>
      <div className="cron-editor__labels">
        {CRON_FIELDS.map((f, i) => (
          <label
            key={f.label}
            htmlFor={`cron-field-${i}`}
            className={`cron-editor__label ${!errors[i] && parts[i] !== '*' ? 'cron-editor__label--active' : ''} ${active === i ? 'cron-editor__label--focused' : ''} ${errors[i] ? 'cron-editor__label--error' : ''}`}
          >
            {f.label}
          </label>
        ))}
      </div>
      {(() => {
        const field = active !== null ? CRON_FIELDS[active] : null;
        const err = active !== null ? errors[active] : null;
        return (
          <div className="cron-editor__help">
            <table className="cron-editor__syntax">
              <tbody>
                {CRON_SYNTAX.map((s) => (
                  <tr key={s.sym}>
                    <td className="cron-editor__sym">{s.sym}</td>
                    <td>{s.desc}</td>
                  </tr>
                ))}
                <tr className={err ? 'cron-editor__syntax--error' : ''}>
                  <td className="cron-editor__sym">
                    {field ? field.range : '—'}
                  </td>
                  <td>
                    {err || (field ? 'allowed values' : 'select a field')}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        );
      })()}
    </div>
  );
}
