import { CLIENT_PROTOCOL_UNSUPPORTED_ERROR_CODE } from '@kontourai/station-contracts/environment-security';
import { pairingUpgradeCopy } from '@kontourai/station-contracts/pairing-copy';

/**
 * What the host said went wrong, if it said anything a client can key on.
 *
 * `pairingFetch` copies the host's own `error` field onto the thrown error as
 * `code` (see the `!response.ok` branch above); a transport failure carries
 * `network_unreachable` from the branch before it. The pattern bound is not a
 * validity check on our own vocabulary — an unrecognized code is still worth
 * showing — but a bound on what a *remote* host can put on this device's
 * screen, since the joiner is by definition talking to a Station it has not
 * yet established any trust in.
 */
function pairingFailureCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(code)
    ? code
    : undefined;
}

/**
 * The remedy for a refused pairing request, named from the host's own reason.
 *
 * The host computes a precise cause for every refusal — an offer that ran out
 * of time, an offer another device already claimed, an operator who said no,
 * a rate limit — and the joining device threw all of it away to print "The
 * pairing offer is invalid, expired, or already used." Those are three
 * conditions with three different next actions (scan a fresh code / have the
 * host make a new one for this device / stop, someone refused you), and the
 * person holding the phone could not tell which had happened.
 *
 * Codes that cannot arise from a join request are deliberately absent:
 * `device_active`, `device_revoked`, and `device_not_found` belong to the
 * host's own Paired Devices actions, and inventing joiner-facing copy for
 * them would be describing a screen this one can never reach.
 */
const PAIRING_REQUEST_FAILURE_MESSAGES: Readonly<Record<string, string>> = {
  ...pairingUpgradeCopy,
  match_number_missing:
    'The Station didn’t send a number with this request, so this device stopped waiting. Ask again.',
  network_unreachable:
    'Could not reach the Station at that address. Check that it is running and that this device can reach it.',
  rate_limited:
    'This Station is refusing further pairing attempts for now. Wait a minute, then try again.',
  account_identity_conflict:
    "An account is signed in here that doesn't belong to this device. Sign out of it, then try again.",
  invalid_offer:
    'This Station has no open pairing offer matching that code. Create a new code on the Station.',
  offer_expired:
    'That pairing code has expired. Create a new code on the Station and use it before it runs out.',
  offer_unavailable:
    'That pairing code has already been claimed by another device. Create a new code on the Station for this one.',
  offer_capacity_reached:
    'This Station already has as many pairing codes open as it allows. Finish or cancel one on the Station, then try again.',
  insufficient_scope:
    'This Station refused this access request. Ask its operator to review permissions.',
  origin_forbidden:
    'This page’s address isn’t on the Station’s allowed addresses, so nothing was sent. Use the Station app instead (scan the QR code with your phone’s Camera app), or allow this address in Manage Station › Devices with access › Allowed addresses.',
  invalid_request:
    'This Station rejected these pairing details. Check the code and the device name, then try again.',
  request_denied:
    'Someone on the Station denied this request. Ask them to approve the next one before trying again.',
  request_not_found:
    'This Station has no record of this request — it was already finished or cleared. Start pairing again.',
  request_not_confirmed:
    'Nobody has approved this request yet. Approve it on the Station, then try again.',
  approval_requires_operator:
    'This request has to be approved on the Station itself: in the Station desktop app in Manage Station › Devices with access, or with its CLI’s “environment access approve”.',
  identity_credential_quota_reached:
    'This Station has already granted you as many devices as it allows. Remove one in Manage Station › Devices with access, then try again.',
  unattributed_credential_quota_reached:
    'This Station has already granted as many devices as it allows. Remove one in Manage Station › Devices with access, then try again.',
  // #4519: the Station's managed policy allows no remote clients.
  'managed-policy-remote-clients':
    'This Station’s organization allows only its own computer to connect. Ask its administrator for help.',
  [CLIENT_PROTOCOL_UNSUPPORTED_ERROR_CODE]:
    'This Station no longer supports this version of the app. Install the latest Station app on this device, then connect again.',
};

/**
 * Turns a failure from a pairing request into one sentence naming
 * the condition and its remedy. See
 * {@link PAIRING_REQUEST_FAILURE_MESSAGES} for why this exists.
 *
 * An unrecognized code still gets shown verbatim rather than dressed as one of
 * the known cases — the same shape as `deviceRevokeError`'s `(HTTP ${status})`
 * fallback, and for the same reason: a specific wrong answer is worse than an
 * honest one carrying the detail someone can search for.
 */
export function describePairingRequestFailure(error: unknown): string {
  const code = pairingFailureCode(error);
  const known = code ? PAIRING_REQUEST_FAILURE_MESSAGES[code] : undefined;
  if (typeof known === 'string') return known;
  return code
    ? `This Station refused the pairing request (${code}). Create a new code on the Station and try again.`
    : 'This Station refused the pairing request. Create a new code on the Station and try again.';
}

/** The Station address as a person reads it: without its scheme. */
export function stationAddressForDisplay(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return endpoint.replace(/^https?:\/\//iu, '');
  }
}

/** What a refused access request says: nothing was sent, and where to go instead. */
function accessRequestOwnAddressMessage(endpoint: string | undefined): string {
  const where = endpoint
    ? `Open ${stationAddressForDisplay(endpoint)}`
    : 'Open the Station’s own address';
  return `The Station takes access requests only from its own address, so nothing was sent. ${where} and ask there, or use a code from the Station.`;
}

export function describeAccessRequestFailure(
  error: unknown,
  endpoint?: string,
): string {
  const code = pairingFailureCode(error);
  const known = code ? PAIRING_REQUEST_FAILURE_MESSAGES[code] : undefined;
  const status = (error as { status?: number } | null)?.status;
  if (code === 'origin_forbidden')
    return accessRequestOwnAddressMessage(endpoint);
  if (code !== 'rate_limited' && typeof known === 'string') return known;
  if (status === 403) return accessRequestOwnAddressMessage(endpoint);
  if (status === 429)
    return 'Too many access requests. Wait a moment, then try again.';
  return 'Could not send your request. Check the connection and try again.';
}
