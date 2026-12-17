import { FOREGROUND_MESSAGE_INDETERMINATE_CODE } from '@kontourai/station-contracts/orchestration';
import { StationHttpError } from '../client/api-error-message';
import { ChatHttpError } from '../client/chatHttpError';
import { rethrowDeadline } from '../client/request-deadline';
import { isStationAnswer } from '../client/station-envelope';

/**
 * The `ChatHttpError` for a refused `POST /api/agents/:slug/chat`. A leaf
 * module, apart from `chatRuntimeStream`, so the ambient-base `streamMessage`
 * helper can use it without importing the query layer (`query-core` imports
 * `api`, which would make a cycle).
 */
export async function buildChatHttpError(
  response: Response,
): Promise<ChatHttpError> {
  try {
    const body = (await response.json()) as {
      error?: unknown;
      code?: unknown;
      details?: unknown;
      outcome?: unknown;
    } | null;
    const serverMessage =
      body && typeof body.error === 'string' && body.error.length > 0
        ? body.error
        : undefined;
    const code =
      body && typeof body.code === 'string' && body.code.length > 0
        ? body.code
        : undefined;
    // The failure form, so the envelope's `details` ride on the one field
    // `StationHttpError` carries them in (#1796's full-access refusal is
    // rendered from them, never from the prose).
    const error = new ChatHttpError(
      new StationHttpError(response.status, serverMessage, {
        code,
        details: body?.details ?? undefined,
      }),
      isStationAnswer(response, body),
    );
    // #3581: a keyed turn the agent may already have run. Callers branch on
    // `outcome` (the same marker the foreground send uses) and must not
    // resend it; every other refusal leaves `outcome` unset.
    if (
      code === FOREGROUND_MESSAGE_INDETERMINATE_CODE &&
      body?.outcome === 'indeterminate'
    )
      return Object.assign(error, { outcome: 'indeterminate' as const });
    return error;
  } catch (error) {
    rethrowDeadline(error);
    // Body isn't JSON (or is empty) — fall back to a generic status message
    // rather than failing to construct an error at all. Not Station's answer.
    return new ChatHttpError(response.status, undefined, undefined, false);
  }
}
