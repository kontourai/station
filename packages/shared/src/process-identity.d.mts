export const PROCESS_BIRTH_FINGERPRINT_TIMEOUT_MS: number;
export const WINDOWS_OWN_PROCESS_BIRTH_FIRST_TIMEOUT_MS: number;
/** @deprecated Use WINDOWS_OWN_PROCESS_BIRTH_FIRST_TIMEOUT_MS. */
export const WINDOWS_OWN_PROCESS_BIRTH_TIMEOUT_MS: number;
export const WINDOWS_OWN_PROCESS_BIRTH_RETRY_TIMEOUT_MS: number;
export const WINDOWS_OWN_PROCESS_BIRTH_RETRY_DELAY_MS: number;
export const WINDOWS_OWN_PROCESS_BIRTH_DEADLINE_MS: number;
export type ExactProcessIdentity = { pid: number; start: string };
export type ExactProcessIdentityProbe =
  | { state: 'dead' }
  | { state: 'unavailable' }
  | { state: 'exact'; identity: ExactProcessIdentity };
export type ProcessIdentityDependencies = {
  platform?: NodeJS.Platform;
  lookup?: (pid: number) => string | null;
  alive?: (pid: number) => 'alive' | 'dead' | 'unavailable';
  kill?: (pid: number, signal?: number) => void;
  timeoutMs?: number;
  wait?: (milliseconds: number) => void;
  now?: () => number;
  retryDelayMs?: number;
  deadlineMs?: number;
  /** Observes the one-based attempt number during own-process resolution. */
  onAttempt?: (attempt: number) => void;
  /**
   * Windows probe shell; absent means the absolute Windows PowerShell, and
   * `pwsh.exe` means PowerShell 7 at its standard install path, else PATH.
   */
  windowsShell?: string;
  /** Environment used to resolve the Windows PowerShell paths. */
  env?: NodeJS.ProcessEnv;
  /** existsSync-shaped seam for PowerShell 7's standard install path. */
  fileExists?: (path: string) => boolean;
  /**
   * The running Node.js whose `runtime` directory may carry the precompiled
   * birth helper (#2805); absent means `process.execPath`.
   */
  execPath?: string;
  /** execFileSync-shaped seam; #1669 added it to the impl but not here. */
  exec?: (
    file: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => string;
};
export function lookupProcessBirthFingerprint(
  pid: number,
  dependencies?: ProcessIdentityDependencies,
): string | null;
export const WINDOWS_PROCESS_IMAGE_IDENTITY_TIMEOUT_MS: number;
export type WindowsProcessImageIdentity = { birth: string; image: string };
export function lookupWindowsProcessImageIdentity(
  pid: number,
  dependencies?: Pick<
    ProcessIdentityDependencies,
    'exec' | 'env' | 'timeoutMs'
  >,
): WindowsProcessImageIdentity | null;
export type OwnProcessBirthProbeSchedule = {
  retryDelayMs: number;
  attempts: Array<{ timeoutMs: number; windowsShell: string | undefined }>;
};
export function ownProcessBirthProbeSchedule(
  platform?: NodeJS.Platform,
): OwnProcessBirthProbeSchedule;
export function describeRecentProcessBirthProbeFailures(pid: number): string;
export const WINDOWS_BIRTH_HELPER_FILENAME: string;
export const WINDOWS_BIRTH_HELPER_DIGEST_FILENAME: string;
export function resolveWindowsBirthHelper(
  dependencies?: Pick<ProcessIdentityDependencies, 'execPath' | 'fileExists'>,
): string | null;
export function describeProcessBirthProbe(
  platform?: NodeJS.Platform,
  env?: NodeJS.ProcessEnv,
): string;
export const PROCESS_BIRTH_FINGERPRINT_CACHE_TTL_MS: number;
export type ProcessIdentityAsyncDependencies = Omit<
  ProcessIdentityDependencies,
  'exec'
> & {
  readFile?: (path: string, encoding: 'utf8') => string | Promise<string>;
  /** callback-execFile-shaped async seam. */
  exec?: (
    file: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => Promise<string>;
};
export type ProcessIdentityCacheDependencies = {
  /** Bypass (and refresh) the cache for this lookup. */
  fresh?: boolean;
  ttlMs?: number;
  now?: () => number;
};
export function lookupProcessBirthFingerprintAsync(
  pid: number,
  dependencies?: ProcessIdentityAsyncDependencies,
): Promise<string | null>;
/**
 * Does a recorded birth fingerprint PROVE this pid was reused? Fail-open on
 * probe failure (the lookup returns null, never undefined, on failure).
 */
export function birthProvesReuse(
  recordedBirth: string | null | undefined,
  pid: number,
  dependencies?: Parameters<typeof lookupProcessBirthFingerprint>[1],
): boolean;
export function lookupProcessBirthFingerprintCached(
  pid: number,
  dependencies?: ProcessIdentityDependencies & ProcessIdentityCacheDependencies,
): string | null;
export function lookupProcessBirthFingerprintCachedAsync(
  pid: number,
  dependencies?: ProcessIdentityAsyncDependencies &
    ProcessIdentityCacheDependencies,
): Promise<string | null>;
export function clearProcessBirthFingerprintCache(): void;
export function isWindowsRoundTripUtcIso(value: string): boolean;

export function probeExactProcessIdentity(
  pid: number,
  dependencies?: ProcessIdentityDependencies,
): ExactProcessIdentityProbe;
export function resolveOwnProcessIdentity(
  pid: number,
  dependencies?: ProcessIdentityDependencies,
): ExactProcessIdentityProbe;
export function exactProcessIdentity(
  pid: number,
  dependencies?: ProcessIdentityDependencies,
): ExactProcessIdentity | null;
export type ProcessIdentityAsyncProbeDependencies = {
  platform?: NodeJS.Platform;
  lookup?: (pid: number) => Promise<string | null>;
  alive?: (pid: number) => 'alive' | 'dead' | 'unavailable';
  kill?: (pid: number, signal?: number) => void;
};
export function probeExactProcessIdentityAsync(
  pid: number,
  dependencies?: ProcessIdentityAsyncProbeDependencies,
): Promise<ExactProcessIdentityProbe>;
/**
 * True when the fingerprint's process was born before the current boot,
 * false when within it, null when either side cannot be read.
 */
export function processBirthPredatesCurrentBoot(
  fingerprint: string | null | undefined,
  dependencies?: {
    platform?: NodeJS.Platform;
    exec?: ProcessIdentityDependencies['exec'];
    readFile?: (path: string, encoding: 'utf8') => string;
  },
): boolean | null;
