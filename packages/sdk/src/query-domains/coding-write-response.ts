import { envelopeError, envelopeSentence } from '../client/api-error-message';
import { type JsonEnvelope, readJsonBody } from '../client/http';

/** Keep the coding SDK's sentence-only validation messages alongside status and code. */
export async function readCodingWriteResponse<T>(
  response: Response,
  fallback: string,
): Promise<T | undefined> {
  const result = (await readJsonBody(response)) as JsonEnvelope<T> | undefined;
  if (!response.ok || !result?.success) {
    throw envelopeError(response, result, fallback, {
      message: envelopeSentence(result, fallback),
    });
  }
  return result.data;
}
