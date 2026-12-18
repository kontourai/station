import { readEnvelopeOrThrow } from '../client/http';

/**
 * Reads through the canonical envelope reader, so a refusal keeps its status
 * and `code` and a body that is not JSON (a proxy's error page, an empty
 * body) reports the status instead of a parse exception.
 */
export async function readApiResult<T>(response: Response): Promise<T> {
  const data = await readEnvelopeOrThrow<T>(response);
  if (data === undefined) throw new Error('Task response is missing data');
  return data;
}
