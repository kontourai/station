import { envelopeError } from './api-error-message';
import { type ClientRequestOptions, mutateJson, readJsonBody } from './http';

export type EngineModeMutationResult =
  | { state: 'applied'; modeId: string }
  | { state: 'refused'; reason: string }
  | { state: 'indeterminate' }
  | { state: 'unsupported' };

/** Apply an advertised mode to a live session without starting a turn. */
export async function setSessionEngineMode(
  apiBase: string,
  sessionId: string,
  modeId: string,
  options?: ClientRequestOptions,
): Promise<EngineModeMutationResult> {
  if (!sessionId || sessionId.length > 512 || !modeId || modeId.length > 512)
    throw Error('An exact session and engine mode are required.');
  const response = await mutateJson(
    `${apiBase}/api/orchestration/sessions/${encodeURIComponent(sessionId)}/engine-mode`,
    'POST',
    options,
    { modeId },
  );
  const body = await readJsonBody(response);
  if (response.status === 404)
    return body &&
      typeof body === 'object' &&
      'code' in body &&
      body.code === 'session-unavailable'
      ? { state: 'refused', reason: body.code }
      : { state: 'unsupported' };
  if (!response.ok)
    throw envelopeError(response, body, 'Engine mode could not be changed');
  if (
    body &&
    typeof body === 'object' &&
    'success' in body &&
    body.success === true &&
    'data' in body &&
    body.data &&
    typeof body.data === 'object' &&
    'state' in body.data
  ) {
    const data = body.data;
    if (data.state === 'applied' && 'modeId' in data && data.modeId === modeId)
      return { state: 'applied', modeId };
    if (
      data.state === 'refused' &&
      'reason' in data &&
      typeof data.reason === 'string'
    )
      return { state: 'refused', reason: data.reason };
  }
  return { state: 'indeterminate' };
}
