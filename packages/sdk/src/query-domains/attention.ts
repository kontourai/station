import {
  type AttentionProjection,
  readAttentionItem,
} from '@kontourai/station-contracts/attention';
import { apiErrorMessage } from '../api-core';
import { envelopeError } from '../client/api-error-message';
import {
  type ApiRequestScope,
  authenticatedFetch,
  type ClientRequestOptions,
  readEnvelopeOrThrow,
  readJsonBody,
} from '../client/http';
import { unlessDeadline } from '../client/request-deadline';
import {
  type QueryConfig,
  resolveApiBase,
  useApiMutation,
  useApiQuery,
} from '../query-core';
export async function fetchAttention(
  apiBase?: string,
  options?: ClientRequestOptions,
): Promise<AttentionProjection> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/attention`,
    options,
  );
  const data = await readEnvelopeOrThrow<AttentionProjection>(response);
  if (!isAttentionProjection(data))
    throw new Error('Station’s answer about what needs you could not be read');
  return { ...data, items: data.items.map(readAttentionItem) };
}

/**
 * Whether an answer can be counted and listed. Every surface reads its items,
 * the bell on every page included, so one that has none is an unread answer,
 * not an empty one.
 */
function isAttentionProjection(data: unknown): data is AttentionProjection {
  if (typeof data !== 'object' || data === null) return false;
  const { items, needsYouCount } = data as Partial<AttentionProjection>;
  return (
    Array.isArray(items) &&
    items.every(
      (item: unknown) =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as { kind?: unknown }).kind === 'string',
    ) &&
    (needsYouCount === undefined || Number.isFinite(needsYouCount))
  );
}

export function useAttentionQuery(
  target?: string | ApiRequestScope,
  config?: QueryConfig<AttentionProjection>,
) {
  const requestScope = typeof target === 'object' ? target : undefined;
  const apiBase = typeof target === 'string' ? target : requestScope?.apiBase;
  return useApiQuery(
    requestScope
      ? ['attention', requestScope.apiBase, requestScope.authorityKey]
      : ['attention', apiBase ?? 'default'],
    (signal) => fetchAttention(apiBase, { signal, requestScope }),
    { refetchInterval: 10_000, ...config },
  );
}

/**
 * The one message `POST /api/attention/:id/ack` sends with a 404. The route
 * has a single 404 site (`src-server/routes/orchestration/attention.ts`) and
 * its own route test pins this exact string, so matching it here is a
 * two-sided contract rather than a guess about the wire. Matching the MESSAGE
 * and not the bare status is what keeps the no-op below narrow: a 404 that a
 * later change introduces for some other reason carries a different message
 * and therefore still propagates to the caller.
 */
const NOT_ACKNOWLEDGEABLE = 'Attention item is not acknowledgeable';

/**
 * Acknowledge the current version of an attention item without resolving its
 * source. The server supports every projected kind, including pending device
 * pairing requests whose source must remain pending after acknowledgement.
 *
 * archive#1914: a `NOT_ACKNOWLEDGEABLE` 404 is a NO-OP, not a failure. The
 * server returns it when the item is not in the current projection — already
 * resolved, or resolved by someone else inside the 10s `useAttentionQuery`
 * poll window. That is the ordinary outcome of dismissing a row that has just
 * gone stale on screen, and the caller's next refetch is the source of truth
 * for whether it is gone. Surfacing it would report a failure for an item the
 * user has already got their way about.
 *
 * Every other outcome — any non-404, any 404 carrying a different message, a
 * transport error, or a `success: false` body — throws, so a dismissal that
 * genuinely did not happen still reaches the caller's error surface.
 */
export async function acknowledgeAttentionItem(
  itemId: string,
  apiBase?: string,
): Promise<void> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/attention/${encodeURIComponent(itemId)}/ack`,
    { method: 'POST' },
  );
  // Read tolerantly: the stale-item branch needs the body, and a body that is
  // not JSON must still report its status rather than a parse exception.
  const result = (await readJsonBody(response)) as
    | { success?: boolean; error?: unknown }
    | null
    | undefined;
  if (response.status === 404 && result?.error === NOT_ACKNOWLEDGEABLE) return;
  if (!response.ok || !result?.success) {
    throw envelopeError(response, result, `HTTP ${response.status}`);
  }
}

export function useAcknowledgeAttentionItemMutation(apiBase?: string) {
  const mutationFn = (itemId: string) =>
    acknowledgeAttentionItem(itemId, apiBase);
  // Prefix key, matching every other attention/notification mutation in
  // this file (e.g. `useDismissNotificationMutation`) — React Query's
  // `invalidateQueries` matches by key PREFIX, so `['attention']` reaches
  // `useAttentionQuery`'s `['attention', apiBase]` regardless of which
  // apiBase that read used, without this mutation needing to know it too.
  return useApiMutation(mutationFn, {
    invalidateKeys: [['attention']],
  });
}

function attentionSnoozeError(
  response: Response,
  result: { error?: string; code?: string } | null,
): Error {
  const message = apiErrorMessage(result, `HTTP ${response.status}`);
  if (
    response.status === 404 &&
    result?.code !== 'feature_preview_disabled' &&
    result?.error !== 'Attention item not found'
  ) {
    return new Error(
      `${message}. Attention snooze is not supported by this host. Try updating Station.`,
    );
  }
  return new Error(message);
}

/** Snooze a current attention version. A 404 means unavailable, never success. */
export async function snoozeAttentionItem(
  itemId: string,
  until: string,
  apiBase?: string,
): Promise<{ snoozedUntil: string }> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/attention/${encodeURIComponent(itemId)}/snooze`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ until }),
    },
  );
  const result = (await response.json().catch(unlessDeadline(() => null))) as {
    success?: boolean;
    data?: { snoozedUntil: string };
    error?: string;
    code?: string;
  } | null;
  if (!response.ok || !result?.success || !result.data) {
    throw attentionSnoozeError(response, result);
  }
  return result.data;
}

/** Remove the caller's snooze. Hosts without this route report unsupported. */
export async function unsnoozeAttentionItem(
  itemId: string,
  apiBase?: string,
): Promise<void> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/attention/${encodeURIComponent(itemId)}/snooze`,
    { method: 'DELETE' },
  );
  const result = (await response.json().catch(unlessDeadline(() => null))) as {
    success?: boolean;
    error?: string;
    code?: string;
  } | null;
  if (!response.ok || !result?.success) {
    throw attentionSnoozeError(response, result);
  }
}

export function useSnoozeAttentionItemMutation(apiBase?: string) {
  return useApiMutation(
    (input: { itemId: string; until: string }) =>
      snoozeAttentionItem(input.itemId, input.until, apiBase),
    { invalidateKeys: [['attention']] },
  );
}

export function useUnsnoozeAttentionItemMutation(apiBase?: string) {
  return useApiMutation(
    (itemId: string) => unsnoozeAttentionItem(itemId, apiBase),
    {
      invalidateKeys: [['attention']],
    },
  );
}
