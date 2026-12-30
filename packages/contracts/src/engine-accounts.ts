export type EngineAccountAuthState =
  | 'authenticated'
  | 'unauthenticated'
  | 'unknown';
/** The engines with credential-profile accounts (an app-home channel). */
export type EngineAccountEngine = 'claude' | 'codex' | 'muse';
export type EngineAccountSignInUnavailable =
  | 'own-folder'
  | 'connect-through'
  | 'connection-key';
export const PROVIDER_ALLOWANCE_NOTICE_REVISION = '1';
export interface ProviderAllowanceChoice {
  accountKey: string;
  provider: 'Anthropic' | 'OpenAI';
  notice: string;
  noticeRevision: string;
  enabled: boolean;
}

export interface EngineAccount {
  ref: string | null;
  label: string;
  authState: EngineAccountAuthState;
  login: 'device-code' | 'browser-code' | 'unavailable';
  /**
   * The default account only: whether the engine's own command, run in a
   * terminal on the host, signs in the account this entry's state is read from.
   * False when sessions run under a config home of their own, which the bare
   * command does not reach.
   */
  terminalSignIn?: boolean;
  /**
   * The default account only, when Station does not sign it in from here: why.
   * `own-folder`: sessions run under a config home or credential store of their own.
   * `connect-through`: a saved proxy's key authenticates the launch.
   * `connection-key`: an explicit credential in the connection's settings does.
   * Absent where Station signs the account in from here, and for Muse or an unknown engine.
   */
  signInUnavailable?: EngineAccountSignInUnavailable;
  /**
   * Whether this caller may start, answer and cancel this account's sign-in:
   * the default account and a saved profile are admitted by different checks,
   * so each says its own. Absent from an older Station, where the default
   * account's answer is `EngineAccounts.allowed` and a screen falls back to
   * the caller's grant for a profile.
   */
  signInAllowed?: boolean;
  /**
   * The engine refused a message on this account because its login no longer
   * works, whatever its status says. `authState` is `unauthenticated` then.
   */
  signInExpired?: boolean;
  /**
   * For the default account: an opaque name for the credential namespace its
   * sessions and its sign-in use (an engine's own home, or Station's app home
   * for the connection). It carries no path, and changes when the connection is
   * switched to another namespace, so a start held for a sign-in can tell that
   * the account it was asked for is no longer the one chats would run on.
   */
  namespace?: string;
  providerAllowance?: ProviderAllowanceChoice;
}
export interface EngineAccounts {
  engine: EngineAccountEngine;
  accounts: EngineAccount[];
  activeProfileRef: string | null;
  /**
   * What this caller may do, decided by the same check the login routes admit
   * with: whether it may start, answer and cancel the default account's
   * sign-in. Absent from an older Station, where a screen falls back to the
   * caller's grant.
   */
  allowed?: { signIn: boolean };
}
export interface EngineAccountUsageWindow {
  /** Set only for a provider observation known to cover the whole account. */
  scope?: 'account';
  id: string;
  label: string;
  usedPercent: number;
  resetsAt?: string;
  durationSeconds?: number;
  resetAfterSeconds?: number;
  meteredFeature?: string;
  allowed?: boolean;
  limitReached?: boolean;
  model?: string;
}
export interface EngineAccountProviderMoney {
  amountMinor: number;
  currency: string;
  exponent: number;
}
/** Safe projection of a live provider response; never credential material. */
export interface EngineAccountUsageMetadata {
  identity?: { email?: string; accountId?: string; userId?: string };
  credits?: {
    available?: boolean;
    unlimited?: boolean;
    balance?: number;
    overageLimitReached?: boolean;
    approximateLocalMessages?: number[];
    approximateCloudMessages?: number[];
  };
  extraUsage?: {
    enabled?: boolean;
    used?: number;
    monthlyLimit?: number;
    usedPercent?: number;
    limitReached?: boolean;
    userDisabled?: boolean;
    everEnabled?: boolean;
    currency?: string;
    decimalPlaces?: number;
    disabledReason?: string;
  };
  spending?: {
    used?: EngineAccountProviderMoney;
    limit?: EngineAccountProviderMoney;
    balance?: EngineAccountProviderMoney;
    cap?: EngineAccountProviderMoney;
    usedPercent?: number;
    severity?: string;
    enabled?: boolean;
    disabledReason?: string;
    disclaimer?: string;
    canPurchaseCredits?: boolean;
    canToggle?: boolean;
  };
  limitDetails?: Array<{
    kind?: string;
    group?: string;
    usedPercent?: number;
    severity?: string;
    resetsAt?: string;
    active?: boolean;
    model?: string;
    modelId?: string;
    surface?: string;
  }>;
  weeklyBreakdown?: {
    asOf?: string;
    windowStartedAt?: string;
    rows: Array<{ key: string; label: string; usedPercent?: number }>;
  };
  memberDashboardAvailable?: boolean;
  resetCredits?: { available?: number; applicable?: number };
  models?: Array<{
    id: string;
    available?: boolean;
    availableAt?: string;
    creditsWouldEnable?: boolean;
  }>;
  /** Shape audit only: no unrecognized response values leave the server. */
  capture: {
    source: 'claude-oauth-usage' | 'codex-wham-usage';
    credentialStorage?: 'secure-store' | 'file';
    unhandledFields: string[];
    excludedFields: string[];
    truncated: boolean;
  };
}
export interface EngineAccountUsageHistory {
  status: 'ok' | 'unavailable';
  retentionDays: number;
  observations: Array<{
    fetchedAt: string;
    status: 'ok' | 'unknown';
    windows: Array<{
      id: string;
      label: string;
      usedPercent: number;
      resetsAt?: string;
      durationSeconds?: number;
    }>;
  }>;
}
export type EngineAccountUsage =
  | {
      status: 'ok';
      fetchedAt: string;
      planLabel?: string;
      windows: EngineAccountUsageWindow[];
      exhausted: boolean;
      metadata?: EngineAccountUsageMetadata;
      history?: EngineAccountUsageHistory;
    }
  | {
      status: 'unknown';
      fetchedAt: string;
      planLabel?: string;
      reason: string;
      metadata?: EngineAccountUsageMetadata;
      history?: EngineAccountUsageHistory;
    };
export interface EngineAccountLogin {
  engine: EngineAccountEngine;
  mechanism: 'browser-code' | 'device-code';
  phase:
    | 'starting'
    | 'awaiting-approval'
    | 'awaiting-code'
    | 'verifying'
    | 'completed'
    | 'failed'
    | 'cancelled';
  startedAt: string;
  expiresAt: string;
  verificationUri?: string;
  userCode?: string;
  reason?: string;
}
