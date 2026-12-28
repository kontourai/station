/**
 * #4771: what became of a worktree Session's output, mounted under
 * `/api/orchestration`.
 *
 * `GET` reads the Session's record (or `null`) with Session read authority,
 * and the worktree its conversation holds (or `null`); `?inspect=1` adds what
 * a discard would lose now. `POST` settles it once: a person with Session mutation authority names the
 * outcome and a request key, and nothing else. Who settled it is the
 * request's authenticated principal; a body that names an actor is refused.
 * Agent callers are refused, as for every person-only Session control.
 *
 * #5990: a conversation's worktree belongs to its first Session, whose id is
 * the conversation's. Any Session of the conversation names it here: a later
 * Session's id resolves to that owner, and the caller needs authority over
 * both.
 */

import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import {
  type SessionWorktreeFacts,
  WORKTREE_DISCARD_REFUSAL_DETAIL,
  type WorktreeDiscardInspection,
  type WorktreeOutputSettlementRefusal,
  type WorktreeOutputSettlementRequest,
} from '@kontourai/station-contracts/workspace-isolation';
import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { isNarrowedDeviceRequest } from '../../security/narrowed-operator-device.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import {
  sessionWorktreeForSettlement,
  type WorktreeOutputSettlementService,
} from '../../services/projects/worktree-output-settlement-service.js';
import {
  GitOutputTooLargeError,
  WorktreeRemovalError,
  type WorktreeRemovalFailure,
} from '../../services/projects/worktree-provisioning-service.js';
import { isNonPersonCaller } from '../plugins/plugin-person-approval.js';
import { pullRequestLinkIdentitySchema } from '../pull-requests/conversation-pull-request-links.js';

const MAX_BODY_BYTES = 4 * 1024;
const NO_STORE = { 'Cache-Control': 'private, no-store' };

const requestKey = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

/** Strict: an `actor` (or any other field) is not the caller's to name. */
const settlementRequestSchema = z
  .discriminatedUnion('outcome', [
    z
      .object({
        requestKey,
        outcome: z.literal('discarded'),
        acceptUncommittedLoss: z.boolean().optional(),
        leaveFolder: z.literal(true).optional(),
        expectedAbsent: z.literal(true).optional(),
        expectedHead: z
          .string()
          .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
          .optional(),
      })
      .strict(),
    z.object({ requestKey, outcome: z.literal('kept') }).strict(),
    z
      .object({
        requestKey,
        outcome: z.literal('released'),
        pullRequest: pullRequestLinkIdentitySchema,
      })
      .strict(),
  ])
  .refine(
    (request) =>
      request.outcome !== 'discarded' ||
      !request.expectedAbsent ||
      (request.expectedHead === undefined &&
        request.leaveFolder === undefined &&
        request.acceptUncommittedLoss !== true),
  );

/**
 * What a person can do about each way `git worktree remove` fails; the
 * dialog shows this sentence as it is. Git's own text is not theirs to read.
 */
const REMOVAL_FAILED: Record<WorktreeRemovalFailure, string> = {
  locked:
    'This worktree is locked in Git. Unlock it with git worktree unlock, then discard again.',
  incomplete:
    'Git could not finish removing this worktree. If the folder is still there, check that it is writable and close any programs using it.',
  signaled:
    'Git was interrupted while removing this worktree. Open Discard again to see what remains.',
  refused:
    'Git refused to remove this worktree. Run git worktree remove on it yourself to see why.',
};

const DISCARD_REFUSAL_COPY: Partial<
  Record<WorktreeOutputSettlementRefusal, string>
> = {
  'folder-left-behind':
    'Part of this worktree is still at its path. Delete it and discard again, or open Discard again to leave it there.',
  'worktree-replaced':
    "Something other than this chat's worktree is at its path. Open Discard again to leave it there and discard the branch.",
  'folder-is-worktree':
    "This chat's worktree is back at its path. Close this and open Discard again.",
  'worktree-path-returned':
    'Something is back at the worktree’s path. Close this and open Discard again.',
  'discard-not-empty':
    'There is still something to discard. Close this and open Discard again.',
  'worktree-other-branch':
    "Git lists a different branch name here. Rename the branch back or switch to the chat's branch, then open Discard.",
  'worktree-detached':
    "Git lists this folder with no branch checked out. Finish any rebase or bisect, then switch back to the chat's branch.",
  'worktree-path-not-a-directory':
    'Something other than a folder is at this worktree’s path. Move it, then discard again.',
  'settlement-pending':
    'Another discard of this worktree is still running. Wait a moment, then discard again.',
  'session-running': 'A turn is running here. Wait for it to finish.',
  'uncommitted-changes':
    'The folder has uncommitted changes. Close this and open Discard again to review them.',
  'worktree-status-unavailable':
    'Station could not check the worktree for changes. Check its status in Git, then discard again.',
  'worktree-has-submodules':
    'Git keeps submodule repositories for this worktree, and Station does not remove those. Remove it with Git yourself, then discard again.',
  'rebase-in-progress':
    'A rebase uses this branch. Finish or abort it, then discard again.',
  'bisect-in-progress':
    'A bisect uses this branch. Finish or reset it, then discard again.',
  'branch-moved':
    'The branch changed since you opened Discard. Close this and open Discard again to review it.',
  'branch-checked-out-elsewhere':
    'Its branch is checked out in another folder. Switch that folder to another branch first.',
};

function discardBlocker(
  inspection: WorktreeDiscardInspection,
): WorktreeOutputSettlementRefusal | undefined {
  if (inspection.state === 'left-behind') return 'folder-left-behind';
  if (inspection.state === 'different-checkout')
    return inspection.checkout === 'other-branch'
      ? 'worktree-other-branch'
      : 'worktree-detached';
  if (inspection.state === 'unreadable') return undefined;
  if (inspection.branchOperation) return inspection.branchOperation;
  if ('containsSubmodules' in inspection && inspection.containsSubmodules)
    return 'worktree-has-submodules';
  if (inspection.turnRunning) return 'session-running';
  if (inspection.branchCheckedOutElsewhere)
    return 'branch-checked-out-elsewhere';
  return undefined;
}

const REFUSAL_STATUS: Record<WorktreeOutputSettlementRefusal, 404 | 409> = {
  'authority-changed': 404,
  'session-running': 409,
  'branch-checked-out-elsewhere': 409,
  'worktree-other-branch': 409,
  'worktree-detached': 409,
  'worktree-path-not-a-directory': 409,
  'worktree-replaced': 409,
  'folder-is-worktree': 409,
  'discard-not-empty': 409,
  'worktree-path-returned': 409,
  'repository-missing': 409,
  'base-detached': 409,
  'base-is-session-branch': 409,
  'already-settled': 409,
  'request-key-mismatch': 409,
  'settlement-pending': 409,
  'not-a-worktree-session': 404,
  'task-owned-worktree': 409,
  'worktree-missing': 409,
  'unsafe-repository-config': 409,
  'uncommitted-changes': 409,
  'worktree-status-unavailable': 409,
  'worktree-has-submodules': 409,
  'branch-moved': 409,
  'rebase-in-progress': 409,
  'bisect-in-progress': 409,
  'branch-unreadable': 409,
  'removal-failed': 409,
  'folder-left-behind': 409,
  'no-new-commits': 409,
  'base-unresolvable': 409,
  'base-does-not-contain-head': 409,
  'pull-request-unavailable': 409,
  'pull-request-not-open-or-merged': 409,
  'pull-request-mismatch': 409,
};

export function createWorktreeOutputSettlementRoutes(deps: {
  orchestration: Pick<
    OrchestrationService,
    | 'canUserReadSession'
    | 'canUserEndSession'
    | 'readSession'
    | 'successorConversationId'
  >;
  /** Read per request: absent when this Station has no orchestration store. */
  settlements: () => WorktreeOutputSettlementService | undefined;
  authority(request: Request): SessionReadAuthority;
  current(request: Request): boolean;
}) {
  const app = new Hono();
  const path = '/sessions/:threadId/worktree-settlement';
  const notFound = (c: Context) =>
    c.json({ success: false, error: 'Session not found' }, 404, NO_STORE);
  const unavailable = (c: Context) =>
    c.json(
      { success: false, error: 'Worktree settlement is unavailable.' },
      503,
      NO_STORE,
    );
  const person = (request: Request) =>
    stationControlRequestAuthority(request) === undefined &&
    getRuntimeAuthenticatedRequestPrincipal(request)?.kind === 'credential' &&
    !isNonPersonCaller(request);

  /** The Session that owns the worktree of `id`'s conversation. */
  const ownerOf = (id: string) =>
    deps.orchestration.successorConversationId(id) ?? id;
  const ownWorktree = async (
    owner: string,
    authority: SessionReadAuthority,
  ) => {
    const detail = await deps.orchestration.readSession(owner, authority, {
      eventMethods: ['session.started'],
    });
    return detail && sessionWorktreeForSettlement(detail.events, owner);
  };

  app.get(path, async (c) => {
    const id = c.req.param('threadId');
    const owner = ownerOf(id);
    const authority = deps.authority(c.req.raw);
    if (
      !deps.current(c.req.raw) ||
      ![id, owner].every((session) =>
        deps.orchestration.canUserReadSession(session, authority),
      )
    )
      return notFound(c);
    const settlements = deps.settlements();
    if (!settlements) return unavailable(c);
    const settlement = settlements.read(owner) ?? null;
    const found = await ownWorktree(owner, authority);
    const metadata = found?.kind === 'session' ? found.metadata : undefined;
    const branch = c.req.query('changes');
    if (branch !== undefined) {
      const refuse = (status: 404 | 413, error: string) =>
        c.json({ success: false, error }, status, NO_STORE);
      try {
        const changes =
          metadata &&
          person(c.req.raw) &&
          (await settlements.readBranchChanges({
            sessionId: owner,
            metadata,
            branch,
          }));
        if (changes)
          return c.json({ success: true, data: changes }, 200, NO_STORE);
      } catch (error) {
        if (error instanceof GitOutputTooLargeError)
          return refuse(
            413,
            'These changes are too large to show here. Compare the branch in Git.',
          );
      }
      return refuse(
        404,
        'Station can’t compare this branch. It may be gone, or its base branch is.',
      );
    }
    const worktree: SessionWorktreeFacts | null = metadata
      ? {
          path: metadata.path,
          branch: metadata.branch,
          baseRef: metadata.baseRef,
          createdAt: metadata.createdAt,
        }
      : null;
    const preserved =
      metadata && settlement?.state !== 'settled'
        ? settlements.readCleanupPreservation(owner)
        : undefined;
    // Git is read only when a person asks (it is their decision to make, and
    // the read spawns Git), and only for a worktree still open to a
    // decision: none recorded, or a discard that did not finish.
    const inspection: WorktreeDiscardInspection | undefined =
      metadata &&
      settlement?.state !== 'settled' &&
      c.req.query('inspect') === '1' &&
      person(c.req.raw)
        ? await settlements.inspectForDiscard({ sessionId: owner, metadata })
        : undefined;
    const blocker = inspection && discardBlocker(inspection);
    const blockedDetail =
      (inspection?.state === 'missing' || inspection?.state === 'present') &&
      inspection.locked
        ? REMOVAL_FAILED.locked
        : blocker && DISCARD_REFUSAL_COPY[blocker];
    return c.json(
      {
        success: true,
        data: {
          settlement,
          worktree,
          ...(preserved ? { preserved } : {}),
          ...(inspection
            ? {
                inspection: blockedDetail
                  ? { ...inspection, blockedDetail }
                  : inspection,
              }
            : {}),
        },
      },
      200,
      NO_STORE,
    );
  });

  app.post(path, async (c) => {
    const requested = c.req.param('threadId');
    const id = ownerOf(requested);
    const authority = deps.authority(c.req.raw);
    const mayMutate = () =>
      [requested, id].every((session) =>
        deps.orchestration.canUserEndSession(
          session,
          authority.userId,
          authority.tenantExecutionContext,
          isNarrowedDeviceRequest(c.req.raw),
        ),
      );
    if (!deps.current(c.req.raw) || !person(c.req.raw) || !mayMutate())
      return notFound(c);
    const parsed = await readSettlementRequest(c.req.raw);
    if ('error' in parsed)
      return c.json({ success: false, error: parsed.error }, 400, NO_STORE);
    const settlements = deps.settlements();
    if (!settlements) return unavailable(c);
    const worktree = await ownWorktree(id, authority);
    if (!worktree) return notFound(c);
    if (worktree.kind !== 'session')
      return refusal(
        c,
        worktree.kind === 'task-owned'
          ? 'task-owned-worktree'
          : 'not-a-worktree-session',
        worktree.kind === 'task-owned'
          ? "This Session runs in its Task's worktree, which is settled with the Task."
          : 'This Session did not start in a worktree of its own.',
      );
    const result = await settlements
      .settle({
        sessionId: id,
        metadata: worktree.metadata,
        actor: { kind: 'person', id: authority.userId },
        request: parsed.request,
        stillAuthorized: () => deps.current(c.req.raw) && mayMutate(),
      })
      // Only Git's own failure to remove the worktree is answered here; its
      // text is not a person's to read. Any other failure stays a failure.
      .catch((error: unknown) => {
        if (error instanceof WorktreeRemovalError) return error;
        throw error;
      });
    if (result instanceof WorktreeRemovalError)
      return refusal(
        c,
        'removal-failed',
        REMOVAL_FAILED[result.failure],
        undefined,
        true,
      );
    const discarding = parsed.request.outcome === 'discarded';
    if (result.kind === 'refused') {
      const copy = discarding ? DISCARD_REFUSAL_COPY[result.reason] : undefined;
      return refusal(
        c,
        result.reason,
        copy ?? result.detail ?? 'Station could not settle this worktree.',
        result.settlement,
        copy !== undefined,
      );
    }
    return c.json(
      {
        success: true,
        data: {
          status: result.kind,
          settlement: result.settlement,
        },
      },
      result.kind === 'recorded' ? 201 : 200,
      NO_STORE,
    );
  });
  return app;
}

function refusal(
  c: Context,
  code: WorktreeOutputSettlementRefusal,
  error: string,
  settlement?: unknown,
  discardCopy = false,
) {
  return c.json(
    {
      success: false,
      code,
      error,
      ...(discardCopy
        ? { details: { kind: WORKTREE_DISCARD_REFUSAL_DETAIL } }
        : {}),
      ...(settlement ? { data: { settlement } } : {}),
    },
    REFUSAL_STATUS[code],
    NO_STORE,
  );
}

async function readSettlementRequest(
  request: Request,
): Promise<{ request: WorktreeOutputSettlementRequest } | { error: string }> {
  const read = await readBoundedRequestBody(request, MAX_BODY_BYTES);
  if (read.status === 'too-large')
    return { error: 'The settlement request is too large.' };
  let body: unknown;
  try {
    body = read.status === 'ok' ? JSON.parse(read.body) : undefined;
  } catch {
    body = undefined;
  }
  if (body && typeof body === 'object' && 'actor' in body)
    return {
      error:
        'Station records who settled a worktree from the signed-in person; the request cannot name an actor.',
    };
  const parsed = settlementRequestSchema.safeParse(body);
  if (!parsed.success)
    return {
      error:
        'Use a valid request key and a supported worktree decision. Clear record cannot be combined with a head or another discard choice.',
    };
  const value = parsed.data;
  return {
    request:
      value.outcome === 'released'
        ? {
            ...value,
            pullRequest: {
              ...value.pullRequest,
              host: value.pullRequest.host.toLowerCase(),
            },
          }
        : value,
  };
}
