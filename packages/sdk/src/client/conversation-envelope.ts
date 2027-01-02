import { envelopeError } from './api-error-message';
import { rethrowDeadline } from './request-deadline';

export interface ConversationEnvelope<T> {
  success: boolean;
  data?: T;
  error?: string;
}

/**
 * The parsed envelope. A failure whose body is not JSON (a proxy's HTML 502)
 * throws the envelope helper's `StationHttpError` with the status it arrived
 * under (#2708); an unreadable 2xx is a protocol failure and rethrows the
 * parse error.
 */
export async function readConversationEnvelope<T>(
  response: Response,
): Promise<ConversationEnvelope<T>> {
  try {
    return (await response.json()) as ConversationEnvelope<T>;
  } catch (error) {
    rethrowDeadline(error);
    if (!response.ok) {
      throw envelopeError(
        response,
        undefined,
        `Conversation API error: ${response.status}`,
      );
    }
    throw error;
  }
}
