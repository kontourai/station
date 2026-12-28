import {
  type SessionWorktreeFacts,
  WORKTREE_DISCARD_REFUSAL_DETAIL,
  type WorktreeCleanupPreservation,
  type WorktreeDiscardInspection,
  type WorktreeOutputSettlement,
  type WorktreeOutputSettlementRequest,
} from '@kontourai/station-contracts/workspace-isolation';
import { envelopeError } from './api-error-message';
import { ChatHttpError } from './chatHttpError';
import {
  type ClientRequestOptions,
  getJson,
  mutateJson,
  readEnvelopeData,
  readJsonBody,
} from './http';
import { hasStationEnvelopeMarker } from './station-envelope';

/** The sentence Station marked for display in the discard dialog. */
export function discardRefusalMessage(error: unknown): string | undefined {
  if (
    error instanceof ChatHttpError &&
    error.stationEnvelope &&
    typeof error.code === 'string' &&
    error.details !== null &&
    typeof error.details === 'object' &&
    'kind' in error.details &&
    error.details.kind === WORKTREE_DISCARD_REFUSAL_DETAIL
  )
    return error.serverMessage;
  return undefined;
}

/** What Station knows of the worktree a chat holds. */
export interface SessionWorktreeSettlementRead {
  /** What became of it; `null` while it is open to a decision. */
  settlement: WorktreeOutputSettlement | null;
  /** `null` when the chat has no worktree of its own. */
  worktree: SessionWorktreeFacts | null;
  /** Why the Session's end left the worktree there, when Station chose to. */
  preserved?: WorktreeCleanupPreservation;
  /** Present when asked for and the worktree is open to a decision. */
  inspection?: WorktreeDiscardInspection;
}

/** What a branch of a removed worktree has over its base branch. */
export interface WorktreeBranchChanges {
  baseBranch: string;
  diff: string;
}

const read = <T>(response: Response) =>
  readEnvelopeData<T>(response, 'Worktree unavailable');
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

/** One of the settlement's `branchesLeft` against the base branch. */
export async function getWorktreeBranchChanges(
  apiBase: string,
  sessionId: string,
  branch: string,
  options?: ClientRequestOptions,
): Promise<WorktreeBranchChanges> {
  return read<WorktreeBranchChanges>(
    await getJson(
      `${path(apiBase, sessionId)}?changes=${encodeURIComponent(branch)}`,
      options,
    ),
  );
}

/**
 * Only a signed-in person may discard. Send the displayed `head` as
 * `expectedHead` and use `acceptUncommittedLoss` for uncommitted changes.
 * Use `leaveFolder` to leave an unrelated path or `expectedAbsent` to clear
 * a record after everything is gone. Reuse `requestKey` to retry.
 */
export async function discardSessionWorktree(
  apiBase: string,
  sessionId: string,
  request: Omit<
    Extract<WorktreeOutputSettlementRequest, { outcome: 'discarded' }>,
    'outcome'
  >,
  options?: ClientRequestOptions,
): Promise<{ settlement: WorktreeOutputSettlement }> {
  const response = await mutateJson(path(apiBase, sessionId), 'POST', options, {
    ...request,
    outcome: 'discarded',
  });
  if (response.ok) return read(response);
  const body = await readJsonBody(response);
  const failure = envelopeError(response, body, 'Worktree unavailable');
  if (
    hasStationEnvelopeMarker(response) &&
    typeof body === 'object' &&
    body !== null &&
    'success' in body &&
    body.success === false
  )
    throw new ChatHttpError(failure, true);
  throw failure;
}
