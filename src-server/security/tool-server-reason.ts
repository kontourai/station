import {
  MISSING_TOOL_SERVER_ARGUMENT_VALUE,
  TOOL_SERVER_ARGUMENTS_UNVERIFIED,
  UNSAVED_TOOL_SERVER_SECURE_FIELD,
} from '@kontourai/station-contracts/tool-server-arguments';

const FALLBACK_TOOL_SERVER_REASON =
  'protocol_error: Tool server returned an unexpected protocol response';

export const OAUTH_CLIENT_ID_REQUIRED_REASON =
  'client_id_required: This server does not register OAuth clients automatically; add your own client ID';
export const OAUTH_CLIENT_CHANGED_REASON = 'OAuth client changed';

const STATION_OWNED_TOOL_SERVER_REASONS = new Set([
  OAUTH_CLIENT_ID_REQUIRED_REASON,
  OAUTH_CLIENT_CHANGED_REASON,
  'invalid_client: OAuth client credentials were rejected',
  'invalid_grant: OAuth authorization grant was rejected or expired',
  'access_denied: OAuth authorization was denied',
  'server_error: OAuth authorization server failed to complete the request',
  'network_error: OAuth authorization server could not be reached',
  'unexpected_response: OAuth authorization server returned an unexpected response',
  'transport_error: Tool server transport failed',
  'transport_error: ' + MISSING_TOOL_SERVER_ARGUMENT_VALUE,
  'transport_error: ' + TOOL_SERVER_ARGUMENTS_UNVERIFIED,
  'transport_error: ' + UNSAVED_TOOL_SERVER_SECURE_FIELD,
  'network_error: Tool server could not be reached',
  'authentication_error: Tool server authentication failed',
  FALLBACK_TOOL_SERVER_REASON,
  'Tool server endpoint changed',
  'OAuth credentials were cleared when the integration was disabled',
  'Stored refresh token was rejected; operator consent is required',
]);

/**
 * Legacy integration files can contain pre-classification free text. Preserve
 * only exact Station-owned reasons; collapse every other value to a fixed
 * protocol reason before it reaches a projection.
 */
export function normalizePersistedToolServerReason(input: unknown): string {
  return typeof input === 'string' &&
    STATION_OWNED_TOOL_SERVER_REASONS.has(input)
    ? input
    : FALLBACK_TOOL_SERVER_REASON;
}
