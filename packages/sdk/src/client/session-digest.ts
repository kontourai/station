import { type ClientRequestOptions, getJson } from './http';

/** What Station recorded about one turn, as a person may read it. */
export interface SessionDigestTurn {
  turnId: string;
  startedAt: string;
  /** The first line of what was asked; absent for a turn nobody asked for. */
  request?: string;
  outcome: 'completed' | 'failed' | 'interrupted' | 'open';
  /** The files an engine reported changing; `false` when it does not say. */
  files?: string[];
  filesTotal?: number;
  filesReported?: false;
  pullRequests?: { host: string; repository: string; ref: string }[];
}

/**
 * The latest turn of a conversation, or `null` when this Station does not
 * offer it or this person may not read it: the caller shows what it knows.
 */
export async function getLatestTurnDigest(
  apiBase: string,
  conversationId: string,
  options?: ClientRequestOptions,
): Promise<SessionDigestTurn | null> {
  const response = await getJson(
    `${apiBase}/api/orchestration/session-reads/${encodeURIComponent(conversationId)}/digest?turnLimit=1`,
    options,
  );
  if (response.status === 403 || response.status === 404) return null;
  const result = (await response.json()) as {
    success?: boolean;
    data?: { turns?: SessionDigestTurn[] };
  };
  if (!response.ok || !result.success)
    throw new Error('Could not read what the chat did.');
  return result.data?.turns?.[0] ?? null;
}
