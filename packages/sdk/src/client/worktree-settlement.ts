import type {
  SessionWorktreeFacts,
  WorktreeDiscardInspection,
  WorktreeOutputSettlement,
} from '@kontourai/station-contracts/workspace-isolation';
import { envelopeError } from './api-error-message';
import {
  type ClientRequestOptions,
  getJson,
  mutateJson,
  readJsonBody,
} from './http';

/** What Station knows of the worktree a chat holds. */
export interface SessionWorktreeSettlementRead {
  /** What became of it; `null` while it is open to a decision. */
  settlement: WorktreeOutputSettlement | null;
  /** `null` when the chat has no worktree of its own. */
  worktree: SessionWorktreeFacts | null;
  /** Present when asked for and the worktree is open to a decision. */
  inspection?: WorktreeDiscardInspection;
}

type Envelope<T> = { success?: boolean; data?: T; error?: string };
async function read<T>(response: Response): Promise<T> {
  const body = (await readJsonBody(response)) as Envelope<T> | undefined;
  if (!response.ok || !body?.success || body.data === undefined)
    throw envelopeError(response, body, 'Worktree unavailable');
  return body.data;
}
const path = (apiBase: string, sessionId: string) => {
  if (!sessionId) throw new Error('Session identity is required');
  return `${apiBase}/api/orchestration/sessions/${encodeURIComponent(sessionId)}/worktree-settlement`;
};

/**
 * The worktree a chat holds and what became of it. Any Session of the chat
 * names it. `inspect` also reads, from Git, what a discard would lose now.
 */
export async function getSessionWorktreeSettlement(
  apiBase: string,
  sessionId: string,
  options?: ClientRequestOptions & { inspect?: boolean },
): Promise<SessionWorktreeSettlementRead> {
  const { inspect, ...request } = options ?? {};
  return read<SessionWorktreeSettlementRead>(
    await getJson(
      `${path(apiBase, sessionId)}${inspect ? '?inspect=1' : ''}`,
      request,
    ),
  );
}

/**
 * Removes a chat's worktree and branch. Only a signed-in person may. Send the
 * `head` the person was shown as `expectedHead`; `acceptUncommittedLoss` is
 * required when changes are not committed. Reuse `requestKey` to retry.
 */
export async function discardSessionWorktree(
  apiBase: string,
  sessionId: string,
  request: {
    requestKey: string;
    expectedHead?: string;
    acceptUncommittedLoss?: boolean;
  },
  options?: ClientRequestOptions,
): Promise<{ settlement: WorktreeOutputSettlement }> {
  return read<{ settlement: WorktreeOutputSettlement }>(
    await mutateJson(path(apiBase, sessionId), 'POST', options, {
      ...request,
      outcome: 'discarded',
    }),
  );
}
