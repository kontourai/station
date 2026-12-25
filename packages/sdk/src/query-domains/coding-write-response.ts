import { envelopeError, envelopeSentence } from '../client/api-error-message';
import { type JsonEnvelope, readJsonBody } from '../client/http';

/** Keep the coding SDK's sentence-only messages alongside status and code, and
 * the refusal's `details`: which files a commit was refused for. */
export async function readCodingWriteResponse<T>(
  response: Response,
  fallback: string,
): Promise<T | undefined> {
  const result = (await readJsonBody(response)) as JsonEnvelope<T> | undefined;
  if (!response.ok || !result?.success) {
    const error = envelopeError(response, result, fallback, {
      message: envelopeSentence(result, fallback),
    });
    const details = (result as { details?: unknown } | undefined)?.details;
    throw details === undefined ? error : Object.assign(error, { details });
  }
  return result.data;
}
