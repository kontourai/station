import {
  PAIRING_SCOPE_ACCESS_APPROVE,
  PAIRING_SCOPE_ACCESS_DEVICES,
  PAIRING_SCOPE_ACCESS_MANAGE,
  PAIRING_SCOPE_APPROVAL_FULL_ACCESS,
  PAIRING_SCOPE_CODING_EXEC,
  PAIRING_SCOPE_CONSENT_DECIDE,
  PAIRING_SCOPE_DESCRIPTIONS,
  PAIRING_SCOPE_ENGINE_LOGIN,
  PAIRING_SCOPE_HOME_CONTROL,
  PAIRING_SCOPE_HOME_TRANSFER,
  PAIRING_SCOPE_PRESETS,
  PAIRING_SCOPE_RELAY_MANAGE,
  PAIRING_SCOPE_TELEMETRY_MANAGE,
  PAIRING_SCOPE_TERMINAL_OBSERVE,
  type PairingScope,
  type PairingScopePreset,
  parsePairingScope,
} from '@kontourai/station-contracts/environment-security';
import { useState } from 'react';
import { DEVICE_ACCESS_LEVELS } from '../../core/deviceAccessLevels';

/**
 * Inline editor for a paired device's access (station#3816).
 *
 * A device's scope was fixed at pairing time; the only mutation was revoking
 * the whole device. So narrowing a phone from Standard to Read-only meant
 * unpairing it — losing its identity and history — which quietly pushes
 * people to over-grant at pairing time, because the alternative is worse.
 *
 * Shape of the control, and why:
 *
 *  - The BASE level reuses the pairing-time preset vocabulary (Read-only /
 *    Delegation / Standard), because that is the choice the person already
 *    made once and understands. No new taxonomy to learn for an edit.
 *  - The ELEVATED grants — home control, approving pairing requests, deciding
 *    consent, and starting an engine sign-in — are separate switches, not
 *    presets, because that is what they are in the contracts:
 *    `operator-promotion` tokens, in no preset, granted deliberately to an
 *    already-paired device. The switch plus Apply is the same
 *    two-deliberate-acts weight the revoke control carries. Every
 *    `operator-promotion` token must appear in this list, and a test enforces
 *    it: the list is hand-written, the contracts vocabulary grows on its own,
 *    and the two drifted the first time it did.
 *  - Narrowing and widening use the same editor. The asymmetry lives in the
 *    copy, not in friction: widening is labelled as elevated where it is
 *    offered, rather than interrogated after being chosen.
 *
 * Inline rather than a modal, matching the revoke confirm in this family —
 * and `window.confirm` is ruled out repo-wide.
 */

const BASE_PRESETS: ReadonlyArray<{
  preset: PairingScopePreset;
  label: string;
  detail: string;
}> = [
  { preset: 'read-only', ...DEVICE_ACCESS_LEVELS['read-only'] },
  { preset: 'delegation', ...DEVICE_ACCESS_LEVELS.delegation },
  { preset: 'standard', ...DEVICE_ACCESS_LEVELS.standard },
];

/**
 * #488 invited-admin slice: the base choice an operator approves for a
 * collaborator's account-bound browser. It grants exactly the delegation
 * token set (`orchestration:read` + `orchestration:operate`) — the device
 * half of invited-admin management — and deliberately nothing else: no
 * terminal, no device management, never the standard personal preset. The
 * grant alone confers no Project membership; the person must separately be
 * a Project admin, and joining a Project never escalates this grant.
 */
export const COLLABORATOR_MANAGEMENT_CHOICE =
  'collaborator-management' as const;
export type ScopeBaseChoice =
  | PairingScopePreset
  | typeof COLLABORATOR_MANAGEMENT_CHOICE;
const COLLABORATOR_MANAGEMENT_OPTION = {
  choice: COLLABORATOR_MANAGEMENT_CHOICE,
  label: DEVICE_ACCESS_LEVELS['collaborator-management'].label,
  detail: DEVICE_ACCESS_LEVELS['collaborator-management'].detail,
} as const;

/**
 * The base ladder covers ORCHESTRATION access only, and `none` is a real
 * rung: a fleet-inference node holds no orchestration tokens at all.
 * Modelling inference as a base rung instead (the first attempt) made valid
 * MIXED scopes unrepresentable — the server composes `inference:invoke`
 * freely with the ladder, so `orchestration:read inference:invoke` would
 * have initialised as Read-only and silently dropped inference on Apply
 * (review). Capabilities compose; bases exclude. Each token belongs to
 * whichever of those two shapes it actually has.
 */
const NO_BASE_OPTION = {
  preset: null,
  label: 'No work access',
  detail: 'Cannot read or operate. Use with a capability below.',
} as const;

/** Each token's label and meaning, from the contracts (#1796). */
function scopeCopy(token: PairingScope): { label: string; detail: string } {
  const { label, summary } = PAIRING_SCOPE_DESCRIPTIONS[token];
  return { label, detail: summary };
}

const ELEVATED_GRANTS: ReadonlyArray<{
  token: PairingScope;
  label: string;
  detail: string;
  elevated: boolean;
}> = [
  {
    token: 'inference:invoke' as PairingScope,
    ...scopeCopy('inference:invoke' as PairingScope),
    // Not elevated: it is a `preset` grant path, offered at pairing time.
    elevated: false,
  },
  {
    token: PAIRING_SCOPE_HOME_TRANSFER,
    ...scopeCopy(PAIRING_SCOPE_HOME_TRANSFER),
    // This is a dedicated pairing preset, not an operator-promotion grant.
    elevated: false,
  },
  {
    token: PAIRING_SCOPE_HOME_CONTROL,
    ...scopeCopy(PAIRING_SCOPE_HOME_CONTROL),
    elevated: true,
  },
  {
    token: PAIRING_SCOPE_TELEMETRY_MANAGE,
    ...scopeCopy(PAIRING_SCOPE_TELEMETRY_MANAGE),
    elevated: true,
  },
  {
    token: PAIRING_SCOPE_RELAY_MANAGE,
    ...scopeCopy(PAIRING_SCOPE_RELAY_MANAGE),
    elevated: true,
  },
  {
    token: PAIRING_SCOPE_TERMINAL_OBSERVE,
    ...scopeCopy(PAIRING_SCOPE_TERMINAL_OBSERVE),
    elevated: true,
  },
  {
    token: PAIRING_SCOPE_ACCESS_DEVICES,
    ...scopeCopy(PAIRING_SCOPE_ACCESS_DEVICES),
    elevated: true,
  },
  {
    token: PAIRING_SCOPE_ACCESS_APPROVE,
    ...scopeCopy(PAIRING_SCOPE_ACCESS_APPROVE),
    elevated: true,
  },
  {
    token: PAIRING_SCOPE_CONSENT_DECIDE,
    ...scopeCopy(PAIRING_SCOPE_CONSENT_DECIDE),
    elevated: true,
  },
  {
    token: PAIRING_SCOPE_ENGINE_LOGIN,
    ...scopeCopy(PAIRING_SCOPE_ENGINE_LOGIN),
    elevated: true,
  },
  {
    token: PAIRING_SCOPE_CODING_EXEC,
    ...scopeCopy(PAIRING_SCOPE_CODING_EXEC),
    elevated: true,
  },
  {
    token: PAIRING_SCOPE_APPROVAL_FULL_ACCESS,
    ...scopeCopy(PAIRING_SCOPE_APPROVAL_FULL_ACCESS),
    elevated: true,
  },
];

/** The closest base preset to an existing scope, for initialising the form. */
export function closestBasePreset(scope: string): PairingScopePreset | null {
  const tokens = new Set(parsePairingScope(scope) ?? []);
  const covers = (preset: PairingScopePreset) =>
    PAIRING_SCOPE_PRESETS[preset].every((token) => tokens.has(token));
  if (covers('standard')) return 'standard';
  if (covers('delegation')) return 'delegation';
  if (covers('read-only')) return 'read-only';
  // No orchestration access at all — a fleet-inference node, or an
  // unparseable legacy scope. Either way the narrowest answer is the honest
  // one: initialising generously would make the first Apply a silent
  // widening.
  return null;
}

/** True when the scope holds exactly the delegation token set, no more. */
export function isExactDelegationScope(scope: string): boolean {
  const tokens = parsePairingScope(scope) ?? [];
  return (
    tokens.length === PAIRING_SCOPE_PRESETS.delegation.length &&
    PAIRING_SCOPE_PRESETS.delegation.every((token) => tokens.includes(token))
  );
}

/**
 * The tokens the editor's current selection resolves to, including the
 * collaborator-management choice: exactly the delegation token set, full
 * stop. Extra permissions stay in the draft if the operator switches back
 * to a base preset before applying.
 */
export function scopeChoiceTokens(
  choice: ScopeBaseChoice | null,
  capabilities: ReadonlySet<PairingScope>,
): PairingScope[] {
  if (choice === COLLABORATOR_MANAGEMENT_CHOICE)
    return [...PAIRING_SCOPE_PRESETS.delegation];
  const base = choice ? PAIRING_SCOPE_PRESETS[choice] : [];
  return [
    ...base,
    ...ELEVATED_GRANTS.map(({ token }) => token).filter((token) =>
      capabilities.has(token),
    ),
  ];
}

export function DeviceScopeEditor({
  deviceName,
  currentScope,
  busy,
  accountBound = false,
  onApply,
  onCancel,
}: {
  deviceName: string;
  currentScope: string;
  busy: boolean;
  /**
   * Whether the device carries an account binding (an account-bound
   * collaborator browser rather than a personal or peer device). Only with
   * a binding does an exact read+operate grant reopen as the
   * collaborator-management choice it was approved under — without one the
   * same tokens stay Delegation, so the two choices never read as
   * duplicates. This names the device's stored binding, never membership.
   */
  accountBound?: boolean;
  /** `expectedScope` is what this editor was opened against (station#3816). */
  onApply: (scope: PairingScope[], expectedScope: string) => void;
  onCancel: () => void;
}) {
  const [openedScope] = useState(currentScope);
  const held = parsePairingScope(openedScope) ?? [];
  const showStandard =
    !accountBound || closestBasePreset(openedScope) === 'standard';
  const [choice, setChoice] = useState<ScopeBaseChoice | null>(() =>
    accountBound && isExactDelegationScope(currentScope)
      ? COLLABORATOR_MANAGEMENT_CHOICE
      : closestBasePreset(currentScope),
  );
  const [elevated, setElevated] = useState<ReadonlySet<PairingScope>>(
    () => new Set(held),
  );
  // Never collapse an existing custom grant into a simpler choice.
  const [expanded, setExpanded] = useState(
    () =>
      !accountBound ||
      !(
        isExactDelegationScope(openedScope) ||
        (held.length === 1 && closestBasePreset(openedScope) === 'read-only')
      ),
  );
  const participating = choice === COLLABORATOR_MANAGEMENT_CHOICE;
  const scope = scopeChoiceTokens(choice, elevated);
  // Only an inherited grant can carry access:manage across a base edit.
  const inherited = held.includes(PAIRING_SCOPE_ACCESS_MANAGE);
  if (inherited && !participating && scope.length > 0)
    scope.push(PAIRING_SCOPE_ACCESS_MANAGE);
  const grants = ELEVATED_GRANTS.filter(
    ({ token }) =>
      !accountBound ||
      token !== PAIRING_SCOPE_TERMINAL_OBSERVE ||
      held.includes(token),
  );

  return (
    <div className="station-connect-scope-editor">
      <div
        className="station-connect-scope-editor__group"
        role="radiogroup"
        aria-label={`Access level for ${deviceName}`}
      >
        {[
          ...BASE_PRESETS.filter(
            ({ preset }) => preset !== 'standard' || showStandard,
          ).map(({ preset: option, label, detail }) => ({
            option: option as ScopeBaseChoice | null,
            label,
            detail:
              accountBound && option === 'standard'
                ? DEVICE_ACCESS_LEVELS.standard.accountDetail
                : detail,
          })),
          {
            option:
              COLLABORATOR_MANAGEMENT_OPTION.choice as ScopeBaseChoice | null,
            label: COLLABORATOR_MANAGEMENT_OPTION.label,
            detail: accountBound
              ? COLLABORATOR_MANAGEMENT_OPTION.detail
              : 'Only for a browser signed in to an account.',
          },
          {
            option: NO_BASE_OPTION.preset as ScopeBaseChoice | null,
            label: NO_BASE_OPTION.label,
            detail: NO_BASE_OPTION.detail,
          },
        ]
          .filter(
            ({ option }) =>
              expanded ||
              option === 'read-only' ||
              option === COLLABORATOR_MANAGEMENT_CHOICE,
          )
          .map(({ option, label, detail }) => (
            <label
              className="station-connect-scope-editor__option"
              key={option ?? 'none'}
            >
              <input
                type="radio"
                name={`scope-${deviceName}`}
                checked={choice === option}
                disabled={
                  busy ||
                  (option === COLLABORATOR_MANAGEMENT_CHOICE && !accountBound)
                }
                onChange={() => setChoice(option)}
              />
              <span>
                <strong>{label}</strong>
                <span className="station-connect-scope-editor__detail">
                  {detail}
                </span>
              </span>
            </label>
          ))}
      </div>

      {expanded && (
        <div className="station-connect-scope-editor__group">
          <div className="station-connect-scope-editor__elevated-header">
            Also allowed
          </div>
          {participating && held.some((token) => !scope.includes(token)) && (
            <p className="station-connect-scope-editor__notice">
              Participation removes extra permissions.
            </p>
          )}
          {grants.map(({ token, label, detail, elevated: isElevated }) => (
            <label className="station-connect-scope-editor__option" key={token}>
              <input
                type="checkbox"
                checked={!participating && elevated.has(token)}
                disabled={busy || participating}
                onChange={(event) => {
                  setElevated((current) => {
                    const next = new Set(current);
                    if (event.target.checked) next.add(token);
                    else next.delete(token);
                    return next;
                  });
                }}
              />
              <span>
                <strong>{label}</strong>
                {isElevated && (
                  <span className="station-connect-scope-editor__elevated-tag">
                    Elevated
                  </span>
                )}
                <span className="station-connect-scope-editor__detail">
                  {accountBound && token === PAIRING_SCOPE_TERMINAL_OBSERVE
                    ? 'Guest accounts can’t watch terminals.'
                    : detail}
                </span>
              </span>
            </label>
          ))}
        </div>
      )}

      {inherited && participating && (
        <p className="station-connect-scope-editor__notice">
          {/* The first version called this "device management access", which
              is wrong: a paired device is refused the pairing family
              regardless. What access:manage actually gates is a different
              set of sensitive surfaces, and the notice has to name them or
              it is asking for a decision the reader cannot make (review). */}
          This device inherited access to telemetry disclosure, fleet receipts,
          share management, unattended grants, peer credentials, and credential
          recovery. Once removed, there is no way to grant it back.
        </p>
      )}

      <div className="station-connect-row__actions station-connect-row__actions--static">
        {!expanded && (
          <button
            type="button"
            disabled={busy}
            className="station-connect-btn station-connect-btn--quiet station-connect-btn--inline"
            onClick={() => setExpanded(true)}
          >
            More options
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="station-connect-btn station-connect-btn--secondary station-connect-btn--inline"
        >
          Cancel
        </button>
        <button
          type="button"
          // An empty scope is not a valid grant and the server refuses it.
          // Saying so by disabling the control is better than letting
          // someone submit a change that cannot mean anything; revoking is
          // the control for "no access at all", and it is right there.
          disabled={busy || scope.length === 0}
          onClick={() => onApply(scope, openedScope)}
          className="station-connect-btn station-connect-btn--primary station-connect-btn--inline"
        >
          Apply
        </button>
      </div>
    </div>
  );
}
