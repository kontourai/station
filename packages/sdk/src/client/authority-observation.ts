/**
 * `GET /api/auth/authority` — the closed, credential-bound authority
 * observation (#481 groundwork).
 *
 * One authenticated read that returns what the serving Station resolves for
 * THIS request's credential: the current public `environmentId`, the
 * effective principal, and the verified grant tier. The response is parsed
 * CLOSED (`isAuthorityObservation`): unknown fields reject, so a future
 * server cannot flow unvalidated extras past this reader.
 *
 * The observation is authorization-neutral — it describes authority, grants
 * nothing, and contains no credential material. Requests fail closed: a
 * dead/absent credential is the boundary's `authentication_required`, never
 * a guessed identity. Pass `requestScope` (and any other
 * `ClientRequestOptions`) through so the read is partition- and
 * guard-consistent with the caller's other protected requests.
 */
import {
  AUTHORITY_OBSERVATION_SCHEMA_VERSION,
  type AuthorityObservation,
  isAuthorityObservation,
} from '@kontourai/station-contracts/authority-observation';
import { envelopeError, StationHttpError } from './api-error-message';
import { type ClientRequestOptions, getJson, readJsonBody } from './http';

export type {
  AuthorityObservation,
  AuthorityObservationGrant,
  AuthorityObservationPrincipal,
} from '@kontourai/station-contracts/authority-observation';
export { AUTHORITY_OBSERVATION_SCHEMA_VERSION };

/**
 * Whether a refusal says that the presented credential belonged to a device
 * somebody removed. Only the holder of exactly that credential is told, and
 * an older Station never says it.
 */
export function saysDeviceWasRemoved(body: unknown): boolean {
  const error =
    body && typeof body === 'object'
      ? (body as { error?: unknown }).error
      : undefined;
  return (
    !!error &&
    typeof error === 'object' &&
    (error as { reason?: unknown }).reason === 'device_removed'
  );
}

/** The 401 for a credential whose device was removed. */
export class DeviceRemovedError extends StationHttpError {
  constructor(message: string) {
    super(401, message, { code: 'authentication_required' });
    this.name = 'DeviceRemovedError';
  }
}

export async function getAuthorityObservation(
  apiBase: string,
  opts?: ClientRequestOptions,
): Promise<AuthorityObservation> {
  const response = await getJson(`${apiBase}/api/auth/authority`, opts);
  if (!response.ok) {
    // The sentences are this client's own; the refusal's status, `code` and
    // Retry-After ride on the error (#2708), and a refusal whose body is not
    // JSON keeps its status.
    const message =
      response.status === 401
        ? 'This Station did not accept the presented credential.'
        : `This Station refused the authority observation (HTTP ${response.status}).`;
    const body = await readJsonBody(response);
    if (response.status === 401 && saysDeviceWasRemoved(body))
      throw new DeviceRemovedError(message);
    throw envelopeError(response, body, message, { message });
  }
  const parsed: unknown = await response.json();
  if (!isAuthorityObservation(parsed)) {
    throw new Error(
      `This Station returned an incompatible authority observation.`,
    );
  }
  return parsed;
}
