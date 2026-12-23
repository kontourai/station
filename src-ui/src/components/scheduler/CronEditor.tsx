import { useId, useState } from 'react';

const CRON_FIELDS = [
  { label: 'minute', range: '0-59', allowed: [0, 59] },
  { label: 'hour', range: '0-23', allowed: [0, 23] },
  { label: 'day', range: '1-31', allowed: [1, 31] },
  { label: 'month', range: '1-12', allowed: [1, 12] },
  { label: 'weekday', range: '0-7', allowed: [0, 7] },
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
  if (!value.trim()) return 'required';
  if (/\s/.test(value)) return 'use one field without spaces';
  for (const part of value.split(',')) {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!match) return 'use a number, range or * with an optional step';
    const [, range, step] = match;
    if (step && Number(step) < 1) return 'step must be at least 1';
    if (range === '*') continue;
    if (range.includes('-')) {
      const [a, b] = range.split('-').map(Number);
      if (a < min || b > max) return `range must be ${min}-${max}`;
      if (a > b) return `${a} > ${b} in range`;
    } else {
      const n = Number(range);
      if (n < min || n > max) return `must be ${min}-${max}`;
    }
  }
  return null;
}

// Parse only when opening the editor. A blank input is still a field, and
// a paste containing spaces must never move the neighbouring values.
export function cronFields(expr: string): string[] {
  const parts = expr.trim().split(/\s+/);
  return CRON_FIELDS.map((_, index) =>
    index === CRON_FIELDS.length - 1
      ? parts.slice(index).join(' ')
      : (parts[index] ?? ''),
  );
}

function fieldErrors(parts: string[]) {
  return CRON_FIELDS.map(({ allowed: [min, max] }, index) =>
    validateCronField(parts[index], min, max),
  );
}

export function cronExpression(parts: string[]): string {
  return fieldErrors(parts).some(Boolean) ? '' : parts.join(' ');
}

export function CronEditor({
  parts,
  onChange,
}: {
  parts: string[];
  onChange: (parts: string[]) => void;
}) {
  const helpId = useId();
  const [active, setActive] = useState<number | null>(null);

  const setPart = (idx: number, val: string) => {
    const next = [...parts];
    next[idx] = val;
    onChange(next);
  };

  const errors = fieldErrors(parts);

  return (
    <div className="cron-editor">
      <div className="cron-editor__fields">
        {CRON_FIELDS.map((field, i) => (
          <label key={field.label} className="cron-editor__field">
            <input
              aria-describedby={active === i ? helpId : undefined}
              aria-invalid={Boolean(errors[i])}
              value={parts[i]}
              onChange={(e) => setPart(i, e.target.value)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
            />
            <span
              className={`cron-editor__label ${!errors[i] && parts[i] !== '*' ? 'cron-editor__label--active' : ''}`}
            >
              {field.label}
            </span>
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
                <tr
                  id={helpId}
                  className={err ? 'cron-editor__syntax--error' : ''}
                >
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
