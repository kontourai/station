import { MCP_SIGN_IN_REQUIRED_CODE } from './provider-failure.js';

/**
 * Provider-neutral, non-secret connection-recovery contract. Recovery refers
 * back to the canonical `turn.started` event; it never contains the prompt,
 * attachments, credential material, account identity, or a raw error.
 */
export type ConnectionRecoveryFailureKind =
  | 'authentication'
  | 'rate-limit'
  | 'capacity'
  | 'unknown';

const AUTH_CODE_PATTERN =
  /(?:^|_)(?:401|invalid_grant|unauthenticated|unauthorized|authentication_(?:error|failed|required)|sign_in_required|invalid_(?:api_key|token|credentials?))(?:$|_)/;
const AUTH_MESSAGE_PATTERNS = [
  /\b(?:401|unauthenticated|unauthorized)\b/i,
  /\bplease\s+(?:log\s*in|login|sign\s*in)\b/i,
  /\bnot\s+(?:logged|signed)\s+in\b/i,
  /\b(?:authentication|credentials?)\b.{0,80}\b(?:failed|invalid|expired|required|missing|rejected|revoked)\b/i,
  /\b(?:failed|invalid|expired|required|missing|rejected|revoked)\b.{0,80}\b(?:authentication|credentials?)\b/i,
  /\b(?:invalid|expired|revoked|missing)\b.{0,40}\b(?:(?:x-)?api[\s-]*key|(?:oauth|access|refresh)\s+token)\b/i,
  // Claude Code and Codex say a lapsed login this way.
  /\b(?:oauth\s+session|login|sign-?in)\b.{0,60}\b(?:expired|has\s+ended|reached\s+its\s+time\s+limit|cannot\s+be\s+renewed|could\s+not\s+be\s+refreshed)\b/i,
  /\b(?:oauth|refresh|access)\s+token\b.{0,100}\b(?:already\s+used|expired|invalid|revoked|could\s+not\s+be\s+refreshed|failed)\b/i,
];
const INTERRUPTION_CODE_PATTERN =
  /(?:^|_)(?:abort(?:_?(?:err|error))?|aborted|cancelled|canceled|interrupted)(?:$|_)/;
const INTERRUPTION_MESSAGE_PATTERN =
  /\b(?:aborted|cancelled|canceled|interrupted)\b/i;

/** A model selector on one engine connection. No provider error text or login data. */
export interface ModelRouteFailure {
  model: string;
  reason: 'limit' | 'authentication';
}

/** A provider refusal is distinct from a tool login or a lost engine connection. */
export function connectionFailureKind(error: {
  code?: string;
  kind?: string;
  message: string;
  details?: Record<string, unknown>;
}): ConnectionRecoveryFailureKind | 'quota' | 'transport' {
  const code =
    error.code
      ?.trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_') ?? '';
  if (
    code === MCP_SIGN_IN_REQUIRED_CODE ||
    INTERRUPTION_CODE_PATTERN.test(code) ||
    INTERRUPTION_MESSAGE_PATTERN.test(error.message)
  )
    return 'unknown';
  if (AUTH_CODE_PATTERN.test(code) || error.kind === 'auth')
    return 'authentication';
  if (
    /OpenCode (?:server|refused the prompt)|ECONNREFUSED|ECONNRESET/i.test(
      error.message,
    )
  )
    return 'transport';
  // "The <engine> turn failed" says nothing about the credentials mentioned later.
  const message = error.message.replace(/^The .{1,128}? turn failed:\s*/i, '');
  const evidence = `${code} ${message}`;
  if (
    error.kind === 'rate_limited' ||
    error.details?.usageLimit === true ||
    /(?:^|\W|_)(?:429|(?:rate|usage)[\s_-]*limit(?:ed|s|ing)?|too[\s_-]+many[\s_-]+requests)(?=$|\W|_)/i.test(
      evidence,
    )
  )
    return 'rate-limit';
  if (/(?:^|\W|_)quota(?:$|\W|_)/i.test(evidence)) return 'quota';
  if (AUTH_MESSAGE_PATTERNS.some((pattern) => pattern.test(message)))
    return 'authentication';
  if (/capacity|overloaded|unavailable/i.test(evidence)) return 'capacity';
  return 'unknown';
}

/** The owner of the exhausted capacity, never an account selector. */
export type ConnectionRecoveryScope =
  | 'account'
  | 'provider'
  | 'server'
  | 'unknown';

export interface ConnectionRecoveryTiming {
  /** Preferred provider-declared reset time. */
  resetAt?: string;
  /** A bounded derived schedule when the runtime only gives a retry delay. */
  retryAfterMs?: number;
}

/** Optional declaration: omitting it is a hard opt-out. */
export interface ConnectionRecoveryCapability {
  sameSession: true;
  /** Total Station dispatch attempts for one durable intent. */
  maxAttempts?: number;
  /**
   * How an adapter can apply a selected credential profile. Omission is an
   * opt-out and projects as `unsupported`; it is never inferred from the
   * adapter or provider name.
   */
  application?: CredentialProfileApplicationCapability;
  /**
   * Evidence an Adapter can provide after it invokes a recovery dispatch.
   * A local queue write or `turn.started` observation is not provider
   * acceptance. Omission therefore fails closed after an invocation.
   */
  dispatchSettlement?: 'provider-response';
}

/** Truthful adapter declaration for selected credential-profile application. */
export type CredentialProfileApplicationCapability =
  | 'hot_apply'
  | 'restart_resume'
  | 'unsupported';

/** Returns the fail-closed projection for an optional adapter declaration. */
export function resolveCredentialProfileApplicationCapability(
  capability?: ConnectionRecoveryCapability,
): CredentialProfileApplicationCapability {
  return capability?.application ?? 'unsupported';
}

/** Non-secret registry metadata; the opaque ref is the only runtime identity. */
export interface CredentialProfile {
  ref: string;
  /** Optional display label. Never use as account identity. */
  label?: string;
  /**
   * Optional non-secret environment overlay applied to engine sessions that
   * run under this profile (for example a proxy base URL). An empty-string
   * value masks an inherited variable. Credential-shaped names and values
   * are refused by a heuristic (names such as `*_KEY`, `*_TOKEN`, `*_AUTH`,
   * `*_HEADERS`; values carrying URL userinfo or an authorization header),
   * as are the profile-home keys and Station-internal names. It is visible
   * to anyone who can read connection settings and to the engine's tools.
   */
  env?: Record<string, string>;
}

/**
 * Value-free marker for a saved env overlay that breaks the env rules (for
 * example after a hand edit that pasted a key). Lists the offending
 * variable NAMES only, never values; malformed names are not echoed.
 */
export interface CredentialProfileEnvInvalid {
  names: string[];
}

/**
 * A profile as persisted in `CredentialProfileRegistryState`. `env`, when
 * present, is a valid overlay. When a saved overlay breaks the env rules,
 * normalization drops its values and persists `envInvalid` instead (and no
 * `env`), so the pasted text is not retained while unrelated writes keep
 * the profile refused rather than silently un-routed. Sessions under a
 * profile carrying `envInvalid` fail closed until its overlay is replaced.
 */
export interface CredentialProfileRecord extends CredentialProfile {
  envInvalid?: CredentialProfileEnvInvalid;
}

/** Management projection of a profile. */
export interface CredentialProfileProjection extends CredentialProfile {
  /**
   * Present when the saved overlay breaks the env rules (see
   * `CredentialProfileRecord`). Sessions under this profile fail closed
   * until the overlay is replaced; `env` is then omitted.
   */
  envInvalid?: CredentialProfileEnvInvalid;
}

/** Minimal profile metadata for an explicitly delegated engine sign-in. */
export interface EngineLoginProfile extends CredentialProfile {
  authState: 'authenticated' | 'unauthenticated' | 'unknown';
  mechanisms: Array<'device-code'>;
}

export interface EngineLoginProfiles {
  profiles: EngineLoginProfile[];
}

/** Explicit membership required before a profile can be automatically selected. */
export interface CredentialRecoveryGroup {
  profileRefs: string[];
  enrolledProfileRefs: string[];
}

/** Optional ranking within the existing authorized recovery candidates. */
export interface AllowanceRoutingPreference {
  /** Optimize this provider-reported window; other rolling resets do not rank. */
  windowId: string;
  minimumRemainingPercent: number;
}

/** Absence is deliberately equivalent to the default `automatic: false`. */
export interface CredentialRecoveryPolicy {
  automatic?: boolean;
  /** Explicit opt-in; omitted policy retains enrollment order. */
  allowancePreference?: AllowanceRoutingPreference;
}

export const DEFAULT_CREDENTIAL_RECOVERY_POLICY = {
  automatic: false,
} as const satisfies Pick<CredentialRecoveryPolicy, 'automatic'>;

/** No profile is automatically selected unless this exact opt-in is present. */
export function isAutomaticCredentialRecoveryEnabled(
  policy?: CredentialRecoveryPolicy,
): boolean {
  return policy?.automatic === true;
}

export type CredentialProfileApplicationOutcome =
  | 'staged'
  | 'adopted'
  | 'failed'
  | 'rolled_back'
  | 'rejected'
  | 'unsupported';

/**
 * Persisted, non-secret credential-profile state. Credential values belong to
 * the selected app-home directory, never to this record: a profile's `env`
 * overlay is refused (heuristically) when a name or value looks like a
 * credential, except an empty masking value.
 */
export interface CredentialProfileRegistryState {
  profiles?: CredentialProfileRecord[];
  group?: CredentialRecoveryGroup;
  policy?: CredentialRecoveryPolicy;
  activeProfileRef?: string;
  outcome?: CredentialProfileApplicationOutcome;
}

/** API/CLI/UI-safe current application state; contains no credential material. */
export interface CredentialProfileApplicationProjection {
  capability: CredentialProfileApplicationCapability;
  activeProfileRef?: string;
  pendingProfileRef?: string;
  outcome?: CredentialProfileApplicationOutcome;
}

/** Non-secret connection projection for profile management and recovery state. */
export interface CredentialRecoveryGroupProjection {
  profiles: CredentialProfileProjection[];
  group: CredentialRecoveryGroup;
  policy: CredentialRecoveryPolicy & { automatic: boolean };
  application: CredentialProfileApplicationProjection;
}

export type ConnectionRecoveryDecision =
  | 'retry-now'
  | 'wait-until-reset'
  | 'reconnect'
  | 'manual'
  | 'unsupported';

export type ConnectionRecoveryOutcome =
  | 'armed'
  /** A recovery decision that Station intentionally leaves to the user. */
  | 'manual'
  | 'resumed'
  /** Durable, identity-free marker that profile-state compensation must retry. */
  | 'compensation-required'
  | 'succeeded'
  | 'failed'
  | 'canceled'
  | 'unsupported'
  /** A provider invocation may have happened but Station cannot settle it. */
  | 'indeterminate';

/** Stored durably with opaque canonical event/turn identifiers only. */
export interface ConnectionRecoveryIntent {
  fingerprint: string;
  threadId: string;
  provider: string;
  sourceEventId: string;
  sourceTurnId: string;
  failureKind: ConnectionRecoveryFailureKind;
  scope: ConnectionRecoveryScope;
  decision: ConnectionRecoveryDecision;
  dueAt?: string;
  attempts: number;
  maxAttempts: number;
  outcome: ConnectionRecoveryOutcome;
  /** Provider acceptance is distinct from local canonical observation. */
  dispatchSettlement?: 'prepared' | 'accepted';
  /** Whether the prepared dispatch had staged a credential profile. */
  dispatchKind?: 'due' | 'profile';
  resumedTurnId?: string;
  /** Why Station left this intent to the user or retired it unsent. */
  outcomeReason?: ConnectionRecoveryOutcomeReason;
  /**
   * #3157: armed from a provider usage-limit stop (`UsageLimitFailureDetails`).
   * Only these intents are gated by `usageLimitAutoResume` and re-checked
   * against the conversation before an unattended resume.
   */
  usageLimit?: true;
  createdAt: string;
  updatedAt: string;
}

/** Bounded reasons why automatic recovery cannot establish admission. */
export type RecoveryAdmissionRefusalReason =
  | 'scan-unavailable'
  | 'reconciliation-indeterminate';

/** Shared API/CLI session detail projection; intentionally content-free. */
export interface ConnectionRecoveryProjection {
  /** Runtime admission status; it does not change the durable intent's outcome. */
  admission?: {
    state: 'blocked';
    reason: RecoveryAdmissionRefusalReason;
    retryAt?: string;
  };
  failureKind: ConnectionRecoveryFailureKind;
  scope: ConnectionRecoveryScope;
  decision: ConnectionRecoveryDecision;
  outcome: ConnectionRecoveryOutcome;
  dueAt?: string;
  attempts: number;
  maxAttempts: number;
  outcomeReason?: ConnectionRecoveryOutcomeReason;
  /** #3157: the intent came from a provider usage-limit stop. */
  usageLimit?: true;
  /**
   * #3157: on a usage-limit intent still waiting (`armed`), whether the
   * `usageLimitAutoResume` setting currently lets it run unattended at
   * `dueAt`. The setting is applied only when the resume is due, so this can
   * change while it waits. Absent when the reader did not consult it.
   */
  autoResume?: boolean;
  /**
   * A person's choice on this stop, which decides `autoResume` in place of
   * the setting: `resume` at the reset, or `hold` (do not resume on its own).
   */
  autoResumeChoice?: 'resume' | 'hold';
  updatedAt: string;
}

/** A credential profile a usage-limit stop can be continued on. */
export interface UsageLimitContinueOnProfile {
  ref: string;
  /** Display label only; never an account identity. */
  label?: string;
}

/**
 * The enrolled credential profiles a usage-limit stop still waiting may be
 * continued on ("Continue on <label>"), in enrollment order. Each passes the
 * same selector as automatic credential recovery except the `automatic`
 * opt-in, which the person's click replaces; the automatic path's optional
 * allowance ranking and exclusion are not applied. Station does not know
 * whether these accounts are themselves limited. Empty when the engine cannot
 * switch profiles (Claude Code today), none qualifies, the stop is not
 * waiting, credential-recovery admission is blocked, or the Station is hosted.
 */
export interface UsageLimitContinueOnOptions {
  /**
   * Equality token for the waiting stop these accounts are offered for;
   * present whenever `profiles` is not empty. "Continue on" sends it back
   * unchanged, and a stop that is no longer the waiting one refuses the click.
   * It is derived from Session and turn ids, so it is neither secret nor
   * unguessable and grants nothing; clients must not parse it.
   */
  stopId?: string;
  profiles: UsageLimitContinueOnProfile[];
}

/**
 * #3157: why a usage-limit intent did not resume on its own. A `manual`
 * intent carries `auto-resume-off`. A `canceled` intent carries
 * `superseded`, `request-pending`, `session-ended`, `access-ended` or
 * `user-canceled` when one of those retired it; other cancellations (a Stop, shutdown) carry no reason.
 */
export type ConnectionRecoveryOutcomeReason =
  /** The user has not turned on automatic resume after usage limits. */
  | 'auto-resume-off'
  /** A newer turn started in the conversation before the resume ran. */
  | 'superseded'
  /** The Session was waiting on an open request when the resume was due. */
  | 'request-pending'
  /** The Session closed or no longer exists. */
  | 'session-ended'
  /** The device or Station the conversation is for has no access any more. */
  | 'access-ended'
  /** The user chose Cancel auto-resume on the banner while it waited. */
  | 'user-canceled';

/**
 * #3157: `runtime.error` details an engine adapter attaches when the provider
 * itself reported a usage limit. The classifier reads `usageLimit` as a
 * `rate-limit` failure; `resetAt` is the provider's own reset time and is
 * absent when the provider gave none, which keeps the stop manual. Adapters
 * never derive it from message text (#2265).
 */
export interface UsageLimitFailureDetails {
  usageLimit: true;
  scope: 'account';
  /** ISO 8601 instant the limited window resets, as the provider reported it. */
  resetAt?: string;
}
