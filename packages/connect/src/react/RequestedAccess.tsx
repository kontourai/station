import './RequestedAccess.css';
import {
  DEVICE_REQUESTABLE_EXTRA_SCOPES,
  PAIRING_SCOPE_DESCRIPTIONS,
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  PAIRING_SCOPE_TERMINAL_OPERATE,
  PAIRING_SCOPES,
  type PairingScope,
  parsePairingScope,
  unchosenApprovalScope,
} from '@kontourai/station-contracts/environment-security';
import {
  formatMatchNumber,
  normalizeMatchNumberEntry,
  pairingApprovalCopy,
} from '@kontourai/station-contracts/pairing-copy';
import { type Ref, useId, useState } from 'react';
import { FULL_DEVICE_ACCESS_SCOPE } from '../core/deviceActivity';
import { SegmentedCodeField } from './SegmentedCodeField';

export { FULL_DEVICE_ACCESS_SCOPE };

const REQUESTABLE_EXTRAS: readonly PairingScope[] =
  DEVICE_REQUESTABLE_EXTRA_SCOPES;

/** The tokens of a requested scope, in the vocabulary's order. */
export function requestedScopeTokens(scope: string): PairingScope[] {
  const tokens = new Set(parsePairingScope(scope) ?? []);
  return PAIRING_SCOPES.filter((token) => tokens.has(token));
}

/**
 * What an approval keeps before the approver changes it: the request without
 * its elevated extras, unless the operator put them in the pairing code.
 */
export function defaultKeptScope(
  scope: string,
  source?: Parameters<typeof unchosenApprovalScope>[0]['source'],
): Set<PairingScope> {
  return new Set(
    requestedScopeTokens(unchosenApprovalScope({ scope, source })),
  );
}

/**
 * Whether an approval has to wait for a choice: the request asks only for
 * elevated access and none is allowed yet. A request whose access this app
 * cannot read has nothing to choose, so the Station decides it.
 */
export function awaitsAccessChoice(
  requestedScope: string,
  kept: ReadonlySet<PairingScope>,
): boolean {
  return kept.size === 0 && requestedScopeTokens(requestedScope).length > 0;
}

/**
 * The scope to send with an approval. `undefined` (the route's bodyless
 * approval) only when a request without extras is kept whole. Anything with an
 * extra is said in full, kept or not: an older Station grants a bodyless
 * approval everything that was asked for.
 */
export function keptScopeForApproval(
  requestedScope: string,
  kept: ReadonlySet<PairingScope>,
): string | undefined {
  const requested = requestedScopeTokens(requestedScope);
  const keptTokens = requested.filter((token) => kept.has(token));
  return keptTokens.length === requested.length &&
    !requested.some((token) => REQUESTABLE_EXTRAS.includes(token))
    ? undefined
    : keptTokens.join(' ');
}

/**
 * The grant in a few words: "full device access" when it is exactly what the
 * Station app asks for, otherwise every permission by name, so nothing a
 * broader request carries (an operator offer's `access:manage`, say) hides
 * behind the phrase.
 */
export function describeDeviceGrant(tokens: Iterable<PairingScope>): string {
  const given = new Set(tokens);
  const granted = PAIRING_SCOPES.filter((token) => given.has(token));
  const full = requestedScopeTokens(FULL_DEVICE_ACCESS_SCOPE);
  if (
    granted.length === full.length &&
    full.every((token) => granted.includes(token))
  )
    return 'full device access';
  return granted
    .map((token) => PAIRING_SCOPE_DESCRIPTIONS[token].label)
    .join(', ');
}

/** The elevated permissions a kept set includes, by label. */
export function elevatedLabels(kept: ReadonlySet<PairingScope>): string[] {
  return REQUESTABLE_EXTRAS.filter((token) => kept.has(token)).map(
    (token) => PAIRING_SCOPE_DESCRIPTIONS[token].label,
  );
}

/**
 * Whether a connecting Station may see how busy this machine is. On to start
 * with, and part of the approval, so the owner decides before it is shared.
 */
export function ShareMachineLoadChoice({
  deviceName,
  checked,
  onChange,
  disabled = false,
}: {
  deviceName: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="requested-access__option">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        Share machine load
        <span className="requested-access__detail">
          {deviceName} can see this Station’s CPU, memory and disk space.
        </span>
      </span>
    </label>
  );
}

/**
 * What a pending request asks for, said in one line, with the permissions in
 * a collapsed list to change. The elevated ones start unticked; at least one
 * permission must stay.
 *
 * The Station owner's own device that may work and open a terminal acts as the
 * owner, so it runs commands and skips prompts whatever is ticked. There the
 * two are no choice: the line says so and the list leaves them out.
 */
export function RequestedScopeChecklist({
  deviceName,
  requestedScope,
  kept,
  onChange,
  disabled = false,
  allowLimit = true,
  ownDevice = false,
}: {
  deviceName: string;
  requestedScope: string;
  kept: ReadonlySet<PairingScope>;
  onChange: (next: Set<PairingScope>) => void;
  disabled?: boolean;
  allowLimit?: boolean;
  /** Approving makes it a device that acts as the owner, as the Station says. */
  ownDevice?: boolean;
}) {
  const asked = requestedScopeTokens(requestedScope);
  const actsAsOwner =
    ownDevice &&
    kept.has(PAIRING_SCOPE_ORCHESTRATION_OPERATE) &&
    kept.has(PAIRING_SCOPE_TERMINAL_OPERATE);
  const tokens = actsAsOwner
    ? asked.filter((token) => !REQUESTABLE_EXTRAS.includes(token))
    : asked;
  const limited = kept.size < tokens.length;
  // Opened by the person; never closed under them by a tick.
  const [open, setOpen] = useState(kept.size === 0);
  if (tokens.length === 0) return null;
  return (
    <div className="requested-access">
      <p className="requested-access__summary">
        {actsAsOwner ? (
          <>
            {deviceName} can do <strong>everything you can do here</strong>,
            also run commands and skip approval prompts. To allow less, turn off
            Terminal under Change.
          </>
        ) : (
          <>
            {deviceName} asks for <strong>{describeDeviceGrant(tokens)}</strong>
            .{kept.size === 0 && ' Choose what it may do first.'}
            {limited && kept.size > 0 && (
              <>
                {' '}
                Approving grants only{' '}
                <strong>{describeDeviceGrant(kept)}</strong>.
              </>
            )}
          </>
        )}
      </p>
      {allowLimit && (
        <details
          className="requested-access__limit"
          open={open}
          onToggle={(event) => setOpen(event.currentTarget.open)}
        >
          <summary>Change</summary>
          <fieldset
            className="requested-access__list"
            disabled={disabled}
            aria-label={`What ${deviceName} may do`}
          >
            {tokens.map((token) => {
              const isOnlyKept = kept.has(token) && kept.size === 1;
              return (
                <label key={token} className="requested-access__option">
                  <input
                    type="checkbox"
                    checked={kept.has(token)}
                    disabled={isOnlyKept}
                    onChange={(event) => {
                      const next = new Set(kept);
                      if (event.target.checked) next.add(token);
                      else next.delete(token);
                      onChange(next);
                    }}
                  />
                  <span>
                    {PAIRING_SCOPE_DESCRIPTIONS[token].label}
                    {REQUESTABLE_EXTRAS.includes(token) && (
                      <span className="requested-access__tag">Elevated</span>
                    )}
                    <span className="requested-access__detail">
                      {PAIRING_SCOPE_DESCRIPTIONS[token].summary}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
        </details>
      )}
    </div>
  );
}

export function MatchNumber({
  value,
  note,
  compact = false,
}: {
  value: string;
  note?: string;
  compact?: boolean;
}) {
  const { visual, spoken } = formatMatchNumber(value);
  const Wrapper = compact ? 'span' : 'div';
  return (
    <Wrapper
      className={
        compact ? 'match-number match-number--compact' : 'match-number'
      }
    >
      <span aria-hidden="true" className="pairing-card-label">
        Your number
      </span>
      <strong aria-hidden="true" className="match-number__value">
        {visual}
      </strong>
      <span className="match-number__spoken">Your number: {spoken}.</span>
      {note ? <span className="match-number__note">{note}</span> : null}
    </Wrapper>
  );
}

export function MatchNumberApprovalLocations({
  stationName,
}: {
  stationName: string;
}) {
  return (
    <div className="pairing-wait__destinations">
      <strong className="pairing-card-label">Where to approve it</strong>
      <span>In Notifications on {stationName}</span>
      <span>At the top of Manage Station › Devices with access</span>
    </div>
  );
}

export function MatchNumberField({
  deviceName,
  includeDeviceName,
  value,
  onChange,
  error,
  onError,
  inputRef,
  disabled,
}: {
  deviceName: string;
  includeDeviceName?: boolean;
  value: string;
  onChange: (value: string) => void;
  error: string | null;
  onError: (error: string | null) => void;
  inputRef: Ref<HTMLInputElement>;
  disabled?: boolean;
}) {
  const id = useId();
  const helpId = id + '-help';
  const errorId = id + '-error';
  return (
    <div className="match-number-field">
      <label className="pairing-card-label" htmlFor={id}>
        {pairingApprovalCopy.numberLabel}
      </label>
      <SegmentedCodeField
        length={6}
        groupAt={3}
        separator="gap"
        value={value}
        inputRef={inputRef}
        inputProps={{
          id,
          value,
          disabled,
          inputMode: 'numeric',
          pattern: '[0-9]*',
          autoComplete: 'off',
          autoCorrect: 'off',
          autoCapitalize: 'off',
          spellCheck: false,
          enterKeyHint: 'done',
          'aria-label': includeDeviceName
            ? `${pairingApprovalCopy.numberLabel} for ${deviceName}`
            : undefined,
          'aria-describedby': error ? helpId + ' ' + errorId : helpId,
          'aria-invalid': error ? true : undefined,
          onChange: (event) => {
            const digits = normalizeMatchNumberEntry(event.currentTarget.value);
            if (digits.length > 6) {
              onChange('');
              onError(pairingApprovalCopy.overlong);
              return;
            }
            onChange(digits);
            onError(null);
          },
          onPaste: (event) => {
            event.preventDefault();
            const digits = normalizeMatchNumberEntry(
              event.clipboardData.getData('text'),
            );
            if (digits.length > 6) {
              onChange('');
              onError(pairingApprovalCopy.overlong);
              return;
            }
            onChange(digits);
            onError(null);
          },
        }}
      />
      <p id={helpId} className="match-number__note">
        {pairingApprovalCopy.numberHelp(deviceName)}
      </p>
      {error && (
        <p id={errorId} role="alert" className="pairing-error">
          {error}
        </p>
      )}
    </div>
  );
}
