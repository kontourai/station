import { type DraftQuote, parseDraftQuote } from '../utils/answer-quotes';

export interface PendingHandoffIntent {
  idempotencyKey: string;
  targetId: string;
  connectionId?: string;
  executionAgentId?: string;
  expectedDefinitionFingerprint?: string;
  modelId?: string;
  modelOptions?: Record<string, unknown>;
  message: string;
  /**
   * The raw composer draft and quotes `message` was prepared from (mentions
   * expanded, quotes composed in), so a later draft is compared like for like.
   */
  draft?: string;
  quotes?: readonly DraftQuote[];
}

export function pendingStorageKey(
  apiBase: string,
  conversationId: string,
): string {
  return `station.conversation-handoff.pending.v1:${encodeURIComponent(apiBase)}:${conversationId}`;
}

export function readPendingHandoffIntent(
  apiBase: string,
  conversationId: string,
): PendingHandoffIntent | null {
  try {
    const parsed = JSON.parse(
      sessionStorage.getItem(pendingStorageKey(apiBase, conversationId)) ??
        'null',
    ) as Partial<PendingHandoffIntent> | null;
    return parsed &&
      typeof parsed.idempotencyKey === 'string' &&
      typeof parsed.targetId === 'string' &&
      typeof parsed.message === 'string'
      ? {
          idempotencyKey: parsed.idempotencyKey,
          targetId: parsed.targetId,
          message: parsed.message,
          ...(typeof parsed.connectionId === 'string'
            ? { connectionId: parsed.connectionId }
            : {}),
          ...(typeof parsed.executionAgentId === 'string'
            ? { executionAgentId: parsed.executionAgentId }
            : {}),
          ...(typeof parsed.expectedDefinitionFingerprint === 'string'
            ? {
                expectedDefinitionFingerprint:
                  parsed.expectedDefinitionFingerprint,
              }
            : {}),
          ...(typeof parsed.modelId === 'string'
            ? { modelId: parsed.modelId }
            : {}),
          ...(parsed.modelOptions &&
          typeof parsed.modelOptions === 'object' &&
          !Array.isArray(parsed.modelOptions)
            ? { modelOptions: parsed.modelOptions }
            : {}),
          ...(typeof parsed.draft === 'string' ? { draft: parsed.draft } : {}),
          // Each quote is checked: an element that does not parse drops the
          // whole list, so a damaged record never consumes the wrong quote.
          ...(Array.isArray(parsed.quotes) &&
          parsed.quotes.every((quote) => parseDraftQuote(quote))
            ? { quotes: parsed.quotes as DraftQuote[] }
            : {}),
        }
      : null;
  } catch {
    return null;
  }
}
