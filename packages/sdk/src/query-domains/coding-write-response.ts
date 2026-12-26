import type { QueryClient } from '@tanstack/react-query';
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

/**
 * Read a folder again after a write to it. Loaded with the first write: the
 * start page shows no folder. A part that can't be loaded doesn't turn a write
 * that worked into a failed one; then everything on screen is read.
 */
export async function refreshWrittenFolder(
  client: QueryClient,
  folder: string,
): Promise<void> {
  const reads = await import('./folderReads').catch(() => undefined);
  await (reads
    ? reads.refreshFolderReads(client, folder)
    : client.invalidateQueries());
}
