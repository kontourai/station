import { Input, Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { PageRow } from '../components/PageRow';
import { AppearanceResetButton } from '../components/TextSizeControl';
import { useUiLabels } from '../i18n/UiMessages';
import {
  CUSTOM_FAMILY_MAX_LENGTH,
  customFontChoice,
  FONT_PRESETS,
  type FontRole,
  resolveFont,
  sanitizeFontFamily,
} from '../lib/font-preferences';

const CUSTOM = 'custom';

/**
 * A font choice: Station's own, a few stacks of fonts every device has, or a
 * family name typed in. The name is committed on Enter or when the field
 * loses focus, and only when it passes `sanitizeFontFamily`; until then the
 * font in force does not change and the field says what it accepts.
 */
export function FontChoiceRow({
  kind,
  title,
  description,
  value,
  onChange,
}: {
  kind: FontRole;
  title: string;
  description: string;
  value: unknown;
  onChange: (choice: string) => void;
}) {
  const text = useUiLabels();
  const id = useId();
  const resolved = resolveFont(kind, value);
  const committed = resolved.kind === 'custom' ? resolved.family : '';
  // null follows the stored value; a string is what is being typed.
  const [draft, setDraft] = useState<string | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const showCustom = resolved.kind === 'custom' || customOpen;
  const typed = draft ?? committed;
  const invalid =
    draft !== null && draft.trim() !== '' && !sanitizeFontFamily(draft);
  // The select always names the font in force. Choosing Custom… only reveals
  // the field; it reads Custom… once a valid name has been applied.
  const selected =
    resolved.kind === 'custom'
      ? CUSTOM
      : resolved.kind === 'preset'
        ? resolved.id
        : 'default';
  const blank = draft === null || draft.trim() === '';

  const commit = () => {
    if (draft === null) return;
    const choice = customFontChoice(draft);
    if (choice) {
      onChange(choice);
      setDraft(null);
    }
  };
  const reset = () => {
    setCustomOpen(false);
    setDraft(null);
    onChange('default');
  };

  return (
    <PageRow
      title={title}
      description={description}
      control={
        <div className="appearance-field">
          <Select
            id={`${id}-select`}
            aria-label={title}
            value={selected}
            onChange={(event) => {
              const next = event.target.value;
              setDraft(null);
              if (next === CUSTOM) {
                setCustomOpen(true);
                // After the field is in the tree.
                queueMicrotask(() =>
                  document.getElementById(`${id}-custom`)?.focus(),
                );
                return;
              }
              setCustomOpen(false);
              onChange(next);
            }}
          >
            {FONT_PRESETS[kind].map((preset) => (
              <option key={preset.id} value={preset.id}>
                {text(preset.label)}
              </option>
            ))}
            <option value={CUSTOM}>Custom…</option>
          </Select>
          {resolved.kind !== 'default' && (
            <AppearanceResetButton
              label={`Reset ${title.toLowerCase()}`}
              onClick={reset}
            />
          )}
        </div>
      }
    >
      {showCustom && (
        <div className="appearance-font__custom">
          <Input
            id={`${id}-custom`}
            type="text"
            aria-label={`${title} family name`}
            aria-describedby={`${id}-hint`}
            placeholder="Font family name"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            maxLength={CUSTOM_FAMILY_MAX_LENGTH}
            invalid={invalid}
            value={typed}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => {
              commit();
              // An empty field that was only opened has nothing to keep.
              if (resolved.kind !== 'custom' && blank) setCustomOpen(false);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commit();
              } else if (event.key === 'Escape') {
                event.stopPropagation();
                setDraft(null);
                if (resolved.kind !== 'custom') setCustomOpen(false);
              }
            }}
          />
          <p
            id={`${id}-hint`}
            className="appearance__hint"
            role={invalid ? 'alert' : undefined}
          >
            {invalid
              ? 'Use letters, numbers, spaces and . _ + - only.'
              : 'Used when it is installed on this device.'}
          </p>
        </div>
      )}
    </PageRow>
  );
}
