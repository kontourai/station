import '../AddPhone.css';
import {
  DEVICE_REQUESTABLE_EXTRA_SCOPES,
  PAIRING_SCOPE_DESCRIPTIONS,
  PAIRING_SCOPE_PRESETS,
  PAIRING_SCOPES,
  type PairingScope,
  parsePairingScope,
} from '@kontourai/station-contracts/environment-security';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import {
  primaryBtnStyle,
  secondaryBtnStyle,
} from '../connection-manager-modal/styles';

const EXTRAS: readonly PairingScope[] = DEVICE_REQUESTABLE_EXTRA_SCOPES;

const BASES = [
  {
    preset: 'read-only',
    label: 'Only look',
    detail: 'See chats, files and activity.',
  },
  {
    preset: 'standard',
    label: 'Work with you',
    detail: 'Chat, start work, open a terminal.',
  },
] as const;

const EXTRA_WORDS: Partial<
  Record<PairingScope, { label: string; detail: string }>
> = {
  'coding:exec': {
    label: 'Run commands directly',
    detail: 'As you, on the computer Station runs on.',
  },
  'approval:full-access': {
    label: 'Skip approvals',
    detail: 'Agents it starts don’t ask first.',
  },
};

/** A scope in the vocabulary's order, as the routes compare it. */
function scopeOf(tokens: Iterable<PairingScope>): string {
  const held = new Set(tokens);
  return PAIRING_SCOPES.filter((token) => held.has(token)).join(' ');
}

/**
 * What a device may do, as a choice: look, or work with you, and two further
 * permissions that are off until somebody ticks them. `within` limits it to
 * what the device asked for, because an approval can only keep less. Anything
 * else the device holds is left as it is, and named, so nothing stays unseen.
 * `draft` with `onDraft` keeps an unsaved choice when its host is drawn again.
 */
export function DeviceAccessChoice({
  scope,
  within,
  busy = false,
  draft,
  onDraft,
  onSave,
  onCancel,
}: {
  scope: string;
  within?: string;
  busy?: boolean;
  draft?: string;
  onDraft?: (scope: string) => void;
  onSave: (scope: string) => void;
  onCancel: () => void;
}) {
  const name = useId();
  const held = parsePairingScope(scope) ?? [];
  const standard: readonly PairingScope[] = PAIRING_SCOPE_PRESETS.standard;
  const untouched = held.filter(
    (token) => !standard.includes(token) && !EXTRAS.includes(token),
  );
  const shown = draft === undefined ? held : (parsePairingScope(draft) ?? []);
  // An access that is neither choice starts with none, so that opening this
  // and saving never widens it.
  const [base, setBase] = useState<
    (typeof BASES)[number]['preset'] | undefined
  >(
    standard.every((token) => shown.includes(token))
      ? 'standard'
      : shown.includes('orchestration:operate')
        ? undefined
        : 'read-only',
  );
  const [extras, setExtras] = useState<ReadonlySet<PairingScope>>(
    () => new Set(shown.filter((token) => EXTRAS.includes(token))),
  );
  const limit = within === undefined ? null : (parsePairingScope(within) ?? []);
  const bases = BASES.filter(
    ({ preset }) =>
      limit === null ||
      PAIRING_SCOPE_PRESETS[preset].every((token) => limit.includes(token)),
  );
  const offered = EXTRAS.filter(
    (token) => limit === null || limit.includes(token),
  );
  const scopeFor = (
    chosen: typeof base,
    allowed: ReadonlySet<PairingScope>,
  ): string =>
    scopeOf([
      ...(chosen ? PAIRING_SCOPE_PRESETS[chosen] : []),
      ...(chosen === 'standard' ? allowed : []),
      ...untouched,
    ]);
  const next = scopeFor(base, extras);
  const kept = new Intl.ListFormat('en').format(
    untouched.map((token) => PAIRING_SCOPE_DESCRIPTIONS[token].label),
  );
  // The button that opened this is gone, so its focus moves into the choice.
  const choices = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    const inputs = choices.current;
    (
      inputs?.querySelector<HTMLInputElement>('input:checked') ??
      inputs?.querySelector<HTMLInputElement>('input')
    )?.focus();
  }, []);
  return (
    <div className="device-access-choice">
      <fieldset ref={choices} disabled={busy} aria-label="What it may do">
        {bases.map(({ preset, label, detail }) => (
          <label key={preset}>
            <input
              type="radio"
              name={name}
              checked={base === preset}
              onChange={() => {
                setBase(preset);
                onDraft?.(scopeFor(preset, extras));
              }}
            />
            <span>
              <strong>{label}</strong>
              <small>{detail}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {offered.length > 0 && (
        <fieldset
          disabled={busy || base !== 'standard'}
          aria-label="Also allow"
        >
          <p>Also allow</p>
          {offered.map((token) => (
            <label key={token}>
              <input
                type="checkbox"
                checked={base === 'standard' && extras.has(token)}
                onChange={(event) => {
                  const chosen = new Set(extras);
                  if (event.target.checked) chosen.add(token);
                  else chosen.delete(token);
                  setExtras(chosen);
                  onDraft?.(scopeFor(base, chosen));
                }}
              />
              <span>
                <strong>{EXTRA_WORDS[token]?.label}</strong>
                <small>{EXTRA_WORDS[token]?.detail}</small>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {kept ? <p className="add-phone__quiet">It keeps {kept}.</p> : null}
      <div className="add-phone__pair">
        <button
          type="button"
          style={primaryBtnStyle}
          disabled={busy || !base}
          onClick={() => (next === scopeOf(held) ? onCancel() : onSave(next))}
        >
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button type="button" style={secondaryBtnStyle} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
