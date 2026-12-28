import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import type {
  WorktreeCleanupPreservation,
  WorktreeDiscardInspection,
  WorktreeOutputSettlement,
} from '@kontourai/station-contracts/workspace-isolation';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import type { WorktreeOutputSettlementService } from '../../../services/projects/worktree-output-settlement-service.js';
import {
  GitOutputTooLargeError,
  WorktreeRemovalError,
} from '../../../services/projects/worktree-provisioning-service.js';
import { createWorktreeOutputSettlementRoutes } from '../worktree-output-settlement.js';

const PRINCIPAL = 'human:test:owner';
// The shape Station's own worktree provisioning writes on `session.started`;
// the path and branch are bound to the Session id `exact`.
const SEGMENT = 'exact-fa79d4746c21cd960a17b92db8976dde';

function fixture(
  options: { worktreeOwner?: { kind: 'task'; taskId: string } } = {},
) {
  let person = true;
  let owner = true;
  let mayMutate = true;
  /** Sessions the caller may not act on, whatever `owner` says. */
  const foreign = new Set<string>();
  const recorded: WorktreeOutputSettlement = {
    sessionId: 'exact',
    state: 'settled',
    outcome: 'kept',
    actor: { kind: 'person', id: PRINCIPAL },
    requestKey: 'kept-1',
    repoPath: '/repo',
    worktreePath: `/repo-worktrees/${SEGMENT}`,
    branch: `station/session/${SEGMENT}`,
    baseRef: 'HEAD',
    evidence: { containingCommit: 'a'.repeat(40) },
    requestedAt: '2026-11-11T00:00:00.000Z',
    settledAt: '2026-11-11T00:00:00.000Z',
  };
  const settle = vi.fn(async (_input: { stillAuthorized: () => boolean }) => ({
    kind: 'recorded' as const,
    settlement: recorded,
  }));
  const read = vi.fn(
    (_id: string) => undefined as WorktreeOutputSettlement | undefined,
  );
  const inspection: WorktreeDiscardInspection = {
    state: 'present',
    head: 'b'.repeat(40),
    uncommittedChanges: true,
    ignoredFiles: 2,
    commitsNotOnBase: true,
    baseBranch: 'main',
    turnRunning: false,
    branchCheckedOutElsewhere: false,
  };
  const inspectForDiscard = vi.fn(async (_input: { sessionId: string }) => {
    return inspection;
  });
  const readCleanupPreservation = vi.fn(
    (_id: string) => undefined as WorktreeCleanupPreservation | undefined,
  );
  const readBranchChanges = vi.fn(
    async (input: { sessionId: string; branch: string }) =>
      input.branch === 'station/session/left'
        ? { baseBranch: 'main', diff: 'patch' }
        : undefined,
  );
  const settlements = {
    settle,
    read,
    readCleanupPreservation,
    readBranchChanges,
    inspectForDiscard,
  } as unknown as WorktreeOutputSettlementService;
  const routes = createWorktreeOutputSettlementRoutes({
    orchestration: {
      canUserReadSession: (id) => owner && !foreign.has(id),
      canUserMutateSession: (id) => owner && mayMutate && !foreign.has(id),
      // `later` is a later Session of the conversation `exact`.
      successorConversationId: (id) => (id === 'later' ? 'exact' : undefined),
      readSession: async () =>
        ({
          events: [
            {
              method: 'session.started',
              sessionId: 'exact',
              metadata: {
                worktree: {
                  mode: 'worktree',
                  repoPath: '/repo',
                  path: `/repo-worktrees/${SEGMENT}`,
                  branch: `station/session/${SEGMENT}`,
                  baseRef: 'HEAD',
                  cleanupPolicy: 'preserve',
                  preserveOnFailure: true,
                  createdAt: '2026-11-11T00:00:00.000Z',
                  ...(options.worktreeOwner
                    ? { owner: options.worktreeOwner }
                    : {}),
                },
              },
            },
          ],
        }) as never,
    },
    settlements: () => settlements,
    authority: () =>
      sessionReadAuthorityFromRequest(PRINCIPAL, undefined, undefined),
    current: () => true,
  });
  const app = new Hono();
  app.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      kind: person ? 'credential' : 'internal',
      credential: 'settlement-test-device',
      authority: 'device-credential',
      deviceId: 'settlement-test-device',
      deviceKind: 'device',
      source: 'bearer',
    });
    await next();
  });
  app.route('/', routes);
  return {
    app,
    settle,
    read,
    recorded,
    inspection,
    inspectForDiscard,
    readCleanupPreservation,
    readBranchChanges,
    forbid: (id: string) => foreign.add(id),
    asAgent: () => {
      person = false;
    },
    disown: () => {
      owner = false;
    },
    /** Read authority stays; mutation authority goes. */
    readOnly: () => {
      mayMutate = false;
    },
  };
}

const post = (app: Hono, body: unknown) =>
  app.request('/sessions/exact/worktree-settlement', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

describe('worktree output settlement route (#4771)', () => {
  test('records the settlement as the authenticated person, never a named actor', async () => {
    const f = fixture();
    const response = await post(f.app, {
      requestKey: 'kept-1',
      outcome: 'kept',
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { status: 'recorded', settlement: f.recorded },
    });
    expect(f.settle).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'exact',
        actor: { kind: 'person', id: PRINCIPAL },
        request: { requestKey: 'kept-1', outcome: 'kept' },
        metadata: expect.objectContaining({
          branch: `station/session/${SEGMENT}`,
        }),
      }),
    );
    // The service asks again before any effect; losing access answers no.
    const { stillAuthorized } = f.settle.mock.calls[0][0];
    expect(stillAuthorized()).toBe(true);
    f.disown();
    expect(stillAuthorized()).toBe(false);
  });

  test('refuses a caller-asserted actor and settles nothing', async () => {
    const f = fixture();
    for (const actor of [
      { kind: 'person', id: 'human:test:someone-else' },
      { kind: 'station', id: 'worktree-cleanup-policy' },
      'human:test:someone-else',
    ]) {
      const response = await post(f.app, {
        requestKey: 'discard-1',
        outcome: 'discarded',
        actor,
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        success: false,
        error: expect.stringMatching(/cannot name an actor/),
      });
    }
    expect(f.settle).not.toHaveBeenCalled();
  });

  test('validates the request before any settlement', async () => {
    const f = fixture();
    for (const body of [
      'not json',
      {},
      { outcome: 'kept' },
      { requestKey: 'k', outcome: 'merged' },
      { requestKey: 'has space', outcome: 'kept' },
      { requestKey: 'x'.repeat(129), outcome: 'kept' },
      { requestKey: 'k', outcome: 'kept', acceptUncommittedLoss: true },
      { requestKey: 'k', outcome: 'released' },
      {
        requestKey: 'k',
        outcome: 'released',
        pullRequest: {
          provider: 'github',
          host: 'github.com',
          repository: { owner: 'acme', name: 'repo' },
          ref: 'not-a-number',
        },
      },
      { requestKey: 'k', outcome: 'discarded', acceptUncommittedLoss: 'yes' },
      {
        requestKey: 'k',
        outcome: 'cleaned-up-without-decision',
      },
    ]) {
      const response = await post(f.app, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(f.settle).not.toHaveBeenCalled();
  });

  test('refuses agents and callers without Session mutation authority', async () => {
    const agent = fixture();
    agent.asAgent();
    expect(
      (await post(agent.app, { requestKey: 'k', outcome: 'kept' })).status,
    ).toBe(404);
    const stranger = fixture();
    stranger.disown();
    expect(
      (await post(stranger.app, { requestKey: 'k', outcome: 'kept' })).status,
    ).toBe(404);
    expect(
      (await stranger.app.request('/sessions/exact/worktree-settlement'))
        .status,
    ).toBe(404);
    expect(agent.settle).not.toHaveBeenCalled();
    expect(stranger.settle).not.toHaveBeenCalled();
  });

  test('reading needs Session read authority; settling needs mutation authority', async () => {
    const f = fixture();
    f.readOnly();
    expect(
      (await f.app.request('/sessions/exact/worktree-settlement')).status,
    ).toBe(200);
    expect(
      (await post(f.app, { requestKey: 'k', outcome: 'kept' })).status,
    ).toBe(404);
    expect(f.settle).not.toHaveBeenCalled();
  });

  test('a Task-owned worktree is settled with its Task, not here', async () => {
    const f = fixture({ worktreeOwner: { kind: 'task', taskId: 'task-1' } });
    const response = await post(f.app, { requestKey: 'k', outcome: 'kept' });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'task-owned-worktree',
    });
    expect(f.settle).not.toHaveBeenCalled();
  });

  test('a refusal names its reason and the record in the way', async () => {
    const f = fixture();
    f.settle.mockResolvedValueOnce({
      kind: 'refused',
      reason: 'already-settled',
      detail: 'already recorded',
      settlement: f.recorded,
    } as never);
    const response = await post(f.app, {
      requestKey: 'discard-1',
      outcome: 'discarded',
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      success: false,
      code: 'already-settled',
      data: { settlement: f.recorded },
    });
  });

  test('reads the record, or null, and the worktree the conversation holds', async () => {
    const f = fixture();
    const worktree = {
      path: `/repo-worktrees/${SEGMENT}`,
      branch: `station/session/${SEGMENT}`,
      baseRef: 'HEAD',
      createdAt: '2026-11-11T00:00:00.000Z',
    };
    let response = await f.app.request('/sessions/exact/worktree-settlement');
    expect(await response.json()).toEqual({
      success: true,
      data: { settlement: null, worktree },
    });
    // No Git read unless it is asked for.
    expect(f.inspectForDiscard).not.toHaveBeenCalled();
    const preserved: WorktreeCleanupPreservation = {
      reason: 'unsaved-work',
      unsaved: { files: 2, commits: 0 },
    };
    f.readCleanupPreservation.mockReturnValue(preserved);
    response = await f.app.request('/sessions/later/worktree-settlement');
    expect(await response.json()).toEqual({
      success: true,
      data: { settlement: null, worktree, preserved },
    });
    expect(f.readCleanupPreservation).toHaveBeenLastCalledWith('exact');
    // A decision answers the question; the old reason is not repeated.
    f.read.mockReturnValue(f.recorded);
    response = await f.app.request('/sessions/exact/worktree-settlement');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      success: true,
      data: { settlement: f.recorded, worktree },
    });
  });

  test('shows a person the changes of a branch the worktree left, and nobody else', async () => {
    const f = fixture();
    const route = '/sessions/later/worktree-settlement?changes=';
    const left = `${route}${encodeURIComponent('station/session/left')}`;
    const response = await f.app.request(left);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      success: true,
      data: { baseBranch: 'main', diff: 'patch' },
    });
    expect(f.readBranchChanges).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'exact',
        branch: 'station/session/left',
      }),
    );
    expect((await f.app.request(`${route}main`)).status).toBe(404);
    f.readBranchChanges.mockRejectedValueOnce(
      new GitOutputTooLargeError('fixture'),
    );
    expect((await f.app.request(left)).status).toBe(413);
    f.readBranchChanges.mockClear();
    f.asAgent();
    expect((await f.app.request(left)).status).toBe(404);
    f.disown();
    expect((await f.app.request(left)).status).toBe(404);
    expect(f.readBranchChanges).not.toHaveBeenCalled();
  });

  test('a Task-owned worktree reads as no worktree of the conversation', async () => {
    const f = fixture({ worktreeOwner: { kind: 'task', taskId: 'task-1' } });
    const response = await f.app.request(
      '/sessions/exact/worktree-settlement?inspect=1',
    );
    expect(await response.json()).toEqual({
      success: true,
      data: { settlement: null, worktree: null },
    });
    expect(f.inspectForDiscard).not.toHaveBeenCalled();
  });

  // #5990: the worktree belongs to the conversation's first Session.
  describe('a later Session of the conversation', () => {
    test('reads and inspects the worktree its conversation holds', async () => {
      const f = fixture();
      const response = await f.app.request(
        '/sessions/later/worktree-settlement?inspect=1',
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        success: true,
        data: {
          settlement: null,
          worktree: { branch: `station/session/${SEGMENT}` },
          inspection: f.inspection,
        },
      });
      expect(f.read).toHaveBeenCalledWith('exact');
      expect(f.inspectForDiscard).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'exact' }),
      );
    });

    test('a discard that did not finish is still open to inspection', async () => {
      const f = fixture();
      f.read.mockReturnValue({ ...f.recorded, state: 'pending' });
      const response = await f.app.request(
        '/sessions/later/worktree-settlement?inspect=1',
      );
      expect(await response.json()).toMatchObject({
        data: { settlement: { state: 'pending' }, inspection: f.inspection },
      });
    });

    test('only a person is told what a discard would lose', async () => {
      const f = fixture();
      f.asAgent();
      const response = await f.app.request(
        '/sessions/later/worktree-settlement?inspect=1',
      );
      expect(response.status).toBe(200);
      expect(await response.json()).not.toHaveProperty('data.inspection');
      expect(f.inspectForDiscard).not.toHaveBeenCalled();
    });

    test('a settled worktree is not inspected again', async () => {
      const f = fixture();
      f.read.mockReturnValue(f.recorded);
      const response = await f.app.request(
        '/sessions/later/worktree-settlement?inspect=1',
      );
      expect(await response.json()).not.toHaveProperty('data.inspection');
      expect(f.inspectForDiscard).not.toHaveBeenCalled();
    });

    test('settles under the owning Session, with the head the person was shown', async () => {
      const f = fixture();
      const response = await f.app.request(
        '/sessions/later/worktree-settlement',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestKey: 'discard-1',
            outcome: 'discarded',
            acceptUncommittedLoss: true,
            expectedHead: 'b'.repeat(40),
          }),
        },
      );
      expect(response.status).toBe(201);
      expect(f.settle).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'exact',
          request: {
            requestKey: 'discard-1',
            outcome: 'discarded',
            acceptUncommittedLoss: true,
            expectedHead: 'b'.repeat(40),
          },
        }),
      );
    });

    test.each(['later', 'exact'])(
      'needs authority over both Sessions (none over %s)',
      async (forbidden) => {
        const f = fixture();
        f.forbid(forbidden);
        const read = await f.app.request('/sessions/later/worktree-settlement');
        expect(read.status).toBe(404);
        const settled = await f.app.request(
          '/sessions/later/worktree-settlement',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ requestKey: 'k', outcome: 'kept' }),
          },
        );
        expect(settled.status).toBe(404);
        expect(f.settle).not.toHaveBeenCalled();
      },
    );
  });

  test('a plain Git refusal says how to find out why', async () => {
    const f = fixture();
    f.settle.mockRejectedValue(
      new WorktreeRemovalError(
        'git worktree remove failed: submodules',
        'refused',
      ),
    );
    const response = await post(f.app, {
      requestKey: 'discard-1',
      outcome: 'discarded',
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string; error: string };
    expect(body.code).toBe('removal-failed');
    expect(body.error).toContain('Git refused to remove this worktree');
    expect(body.error).not.toContain('Delete what is left');
    expect(body.error).not.toContain('submodules');
  });

  // Any other failure removed nothing this route can vouch for, and is not
  // dressed as a removal failure.
  test('a failure that is not Git refusing the removal is not called one', async () => {
    const f = fixture();
    f.settle.mockRejectedValue(new Error('store is closed'));
    const response = await post(f.app, {
      requestKey: 'discard-1',
      outcome: 'discarded',
    });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('removal-failed');
  });

  test('an expected head that is not a commit id is refused before any settlement', async () => {
    const f = fixture();
    const response = await post(f.app, {
      requestKey: 'discard-1',
      outcome: 'discarded',
      expectedHead: 'main',
    });
    expect(response.status).toBe(400);
    expect(f.settle).not.toHaveBeenCalled();
  });
});
