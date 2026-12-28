// What may reach the error log. The gateway handles push tokens, registration
// ids and sealed content, and Cloudflare keeps the log for days, so text this
// code did not write itself (a provider's answer, a runtime error) is never
// logged as received: a known code is, anything else becomes a fixed word.

/** Apple's documented reasons, plus the broadcast ones observed 2026-09-24. */
const APNS_REASONS = new Set([
  'BadCertificate',
  'BadCertificateEnvironment',
  'BadChannelId',
  'BadCollapseId',
  'BadDeviceToken',
  'BadEnvironmentKeyIdInToken',
  'BadExpirationDate',
  'BadMessageId',
  'BadPath',
  'BadPriority',
  'BadTopic',
  'BroadcastFeatureNotEnabled',
  'ChannelNotRegistered',
  'DeviceTokenNotForTopic',
  'DuplicateHeaders',
  'ExpiredProviderToken',
  'ExpiredToken',
  'Forbidden',
  'IdleTimeout',
  'InternalServerError',
  'InvalidProviderToken',
  'InvalidPushType',
  'MethodNotAllowed',
  'MissingDeviceToken',
  'MissingProviderToken',
  'MissingTopic',
  'PayloadEmpty',
  'PayloadTooLarge',
  'ServiceUnavailable',
  'Shutdown',
  'TooManyProviderTokenUpdates',
  'TooManyRequests',
  'TopicDisallowed',
  'Unregistered',
  'UnrelatedKeyIdInToken',
]);

/** The OAuth codes Google's token endpoint answers with. */
const TOKEN_ERRORS = new Set([
  'invalid_client',
  'invalid_grant',
  'invalid_request',
  'invalid_scope',
  'server_error',
  'temporarily_unavailable',
  'unauthorized_client',
  'unsupported_grant_type',
]);

const known = (codes: ReadonlySet<string>, value: unknown) =>
  typeof value === 'string' && codes.has(value) ? value : undefined;

export const apnsReasonForLog = (reason: string | undefined): string =>
  reason === undefined
    ? 'no reason'
    : (known(APNS_REASONS, reason) ?? 'unrecognised reason');

export const tokenErrorForLog = (error: unknown): string =>
  known(TOKEN_ERRORS, error) ?? 'unrecognised error';

/** An error whose message this gateway wrote, so it may be logged. */
export class GatewayFault extends Error {}

const ERROR_KINDS = new Set([
  'AbortError',
  'RangeError',
  'SyntaxError',
  'TimeoutError',
  'TypeError',
]);

/** The kind of an error, or `other`: a name is text its thrower chose. */
function errorKind(error: unknown): string {
  try {
    return known(ERROR_KINDS, (error as Error | null)?.name) ?? 'other';
  } catch {
    return 'other';
  }
}

/** Our own message; any other error only by its kind. */
export const faultForLog = (error: unknown): string =>
  error instanceof GatewayFault
    ? error.message
    : `unexpected error (${errorKind(error)})`;

/** Logs a crash: which part failed and the kind of error, never its text. */
export function logCrash(
  part: 'request' | 'follow-up' | 'sweep' | 'ledger',
  error: unknown,
): void {
  console.error(`gateway ${part} failed unexpectedly (${errorKind(error)})`);
}
