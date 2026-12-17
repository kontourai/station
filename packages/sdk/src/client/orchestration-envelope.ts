import { envelopeError } from './api-error-message';
import { rethrowDeadline } from './request-deadline';

export interface OrchestrationEnvelope<T> {
  success: boolean;
  data?: T;
  error?: string;
  receipt?: unknown;
}

export async function unwrapOrchestrationResponse<T>(
  response: Response,
): Promise<T> {
  const fallback = `Orchestration API error: ${response.status}`;
  let result: OrchestrationEnvelope<T> | null = null;
  try {
    result = (await response.json()) as OrchestrationEnvelope<T>;
  } catch (error) {
    rethrowDeadline(error);
    // A body that is not JSON says nothing about the STATUS, and the status is
    // what a caller's retry classification reads. Throwing a bare Error here
    // made an intermediary's non-JSON 401/403 — a reverse proxy, a tunnel, an
    // access gateway — indistinguishable from a transient failure, so a
    // consumer classifying terminality by `instanceof StationHttpError`
    // retried a request that could never clear (station#3378 review, HIGH).
    // An unreadable 2xx is a protocol failure: there is no failure status.
    if (!response.ok) throw envelopeError(response, undefined, fallback);
    // The cause keeps why the body was unreadable (a byte ceiling, say).
    // Assigned rather than passed: this package's lib predates ES2022's
    // `ErrorOptions`.
    throw Object.assign(new Error(fallback), { cause: error });
  }
  if (!response.ok || !result.success) {
    // #2708: status, `code` (a station-control authority refusal, #2377),
    // `details` and `Retry-After` survive. A 2xx `success:false` is a refusal
    // too and keeps its observed status (200); every classifier here branches
    // on the status as well as the class, so a 200 is never read as terminal.
    throw envelopeError(response, result, fallback);
  }
  return result.data as T;
}
