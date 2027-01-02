import { existsSync } from 'node:fs';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createTaskCodeReviewRoutes } from '../../../routes/evidence/task-code-reviews.js';
import { FileReviewReceiptStore } from '../review-receipt-store.js';
import { TaskCodeReviewError } from '../task-code-review-module.js';
import { fixture } from './task-code-review-fixture.js';

const makeTempDir = trackTempDirs();

const publication = vi.hoisted(() => {
  let afterReceiptSync: (() => void) | undefined;
  return {
    set(callback: (() => void) | undefined) {
      afterReceiptSync = callback;
    },
    take() {
      const callback = afterReceiptSync;
      afterReceiptSync = undefined;
      return callback;
    },
  };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const descriptor = await actual.open(...args);
      if (
        typeof args[0] === 'string' &&
        /\/receipts\/[0-9a-f]{64}\.json\..+\.tmp$/.test(
          args[0].replaceAll('\\', '/'),
        )
      ) {
        const sync = descriptor.sync.bind(descriptor);
        descriptor.sync = async () => {
          await sync();
          publication.take()?.();
        };
      }
      return descriptor;
    },
  };
});

afterEach(() => publication.set(undefined));

describe('Task code review producer and consumer', () => {
  it('refuses revocation after temporary receipt sync but before rename', async () => {
    const f = await fixture();
    publication.set(f.revoke);
    await expect(f.module.run(f.scope, f.request)).rejects.toThrow(
      'Task revoked',
    );
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(await f.store.list(f.scope.project.slug)).toEqual([]);
  });

  it('never pairs a Task receipt with a replacement Project admission', async () => {
    const f = await fixture();
    const completed = await f.module.run(f.scope, f.request);
    if (!completed.result) throw new Error('Task reviewer did not complete');
    const replacement = await realpath(
      makeTempDir('station-reader-replacement-'),
    );
    const other = new FileReviewReceiptStore(
      { workspace: () => replacement },
      { coordinationDirectory: join(replacement, 'coordination') },
    );
    await other.begin({
      request: {
        requestId: f.request.requestId,
        mode: 'initial',
        target: {
          kind: 'git-range',
          projectSlug: f.scope.project.slug,
          baseRevision: f.request.baseSha,
          headRevision: f.request.headSha,
        },
        implementerAgentSlug: 'implementer',
        reviewers: [
          {
            reviewerId: 'reviewer',
            executorAgentSlug: 'reviewer',
            lens: {
              id: 'correctness',
              instructions: 'Review the Project change.',
            },
          },
        ],
      },
      startedAt: '2026-11-15T00:00:00Z',
    });
    vi.spyOn(f.resolver, 'workspace')
      .mockReturnValueOnce(f.root)
      .mockReturnValue(replacement);
    expect(
      await f.reviews.read(
        completed.result.receipt.receiptId,
        f.scope.project.slug,
        false,
      ),
    ).toBeNull();
  });

  it('does not publish the old Task review into a replacement Project after execution', async () => {
    const f = await fixture();
    const replacement = await realpath(
      makeTempDir('station-replacement-review-'),
    );
    const worktrees = () => f.git('worktree', 'list', '--porcelain');
    const before = await worktrees();
    let reviewRoot = '';
    f.execute.mockImplementationOnce(async ({ workspace }) => {
      reviewRoot = await realpath(workspace.root);
      f.replaceWorkspace(replacement);
      return {
        kind: 'completed',
        workspaceRelease: 'safe',
        output: { findings: [], deltaAssessments: [] },
      };
    });
    await expect(f.module.run(f.scope, f.request)).rejects.toThrow();
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(existsSync(join(replacement, '.station'))).toBe(false);
    expect(reviewRoot).toBeTruthy();
    expect(existsSync(reviewRoot)).toBe(false);
    expect(await worktrees()).toBe(before);
  });

  it('rechecks Task authority at the actual receipt publication seam', async () => {
    let revoke = () => {};
    const f = await fixture({ beforeReceiptCommit: () => revoke() });
    revoke = f.revoke;
    await expect(f.module.run(f.scope, f.request)).rejects.toThrow(
      'Task revoked',
    );
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(await f.store.list(f.scope.project.slug)).toEqual([]);
  });

  it.each([
    { id: 'replacement-project', createdAt: '2026-01-01T00:00:00Z' },
    { id: 'project-1', createdAt: '2026-01-03T00:00:00Z' },
  ])(
    'refuses unadmitted saved intent after the Project incarnation changes to %j',
    async (replacement) => {
      const f = await fixture();
      const scope = {
        ...f.scope,
        project: { ...f.scope.project, ...replacement },
        task: { ...f.scope.task, projectId: f.scope.project.slug },
      };
      await expect(f.module.run(scope, f.request)).rejects.toMatchObject({
        code: 'project-changed',
      });
      expect(f.execute).not.toHaveBeenCalled();
      expect(
        await f.store.hasTaskRequest(scope.project.slug, f.request.requestId, {
          projectId: scope.project.id,
          projectCreatedAt: scope.project.createdAt,
          taskId: scope.task.id,
          taskCreatedAt: scope.task.createdAt,
        }),
      ).toBe(false);
      const current = await f.module.run(scope, {
        ...f.request,
        requestId: 'new-project-intent',
        projectId: scope.project.id,
        projectCreatedAt: scope.project.createdAt,
      });
      expect(current.state).toBe('completed');
      expect(f.execute).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps an exact Task review through retries and distinguishes moved HEAD from dirty files', async () => {
    const f = await fixture();
    let plan = 'Verify 1,000 rows';
    f.scope.readRequirements = async () => ({
      text: plan,
      revision: 'r',
      records: [],
    });
    const before = await f.module.read(f.scope);
    expect(before.workspace).toMatchObject({
      state: 'available',
      kind: 'project-checkout',
      headSha: f.request.headSha,
      dirty: false,
    });
    expect(before.requests).toEqual([]);
    const first = await f.module.run(f.scope, f.request);
    expect(first.state).toBe('completed');
    await f.module.run(f.scope, f.request);
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect((await f.module.read(f.scope)).requests).toMatchObject([
      {
        requestId: f.request.requestId,
        freshness: 'same-revision',
        requirementsFreshness: 'unchanged',
        findings: [],
      },
    ]);
    plan = 'Verify 10,001 rows';
    await f.module.run(f.scope, f.request);
    expect((await f.module.read(f.scope)).requests[0]).toMatchObject({
      freshness: 'same-revision',
      requirementsFreshness: 'changed',
    });
    expect(f.execute).toHaveBeenCalledTimes(1);
    await writeFile(join(f.root, 'work.txt'), 'uncommitted\n');
    const dirty = await f.module.read(f.scope);
    expect(dirty.workspace.dirty).toBe(true);
    expect(dirty.requests[0].freshness).toBe('same-revision');
    await f.git('commit', '-am', 'later change');
    expect((await f.module.read(f.scope)).requests[0]).toMatchObject({
      headSha: f.request.headSha,
      freshness: 'different-revision',
    });
    await f.module.run(f.scope, f.request);
    expect(f.execute).toHaveBeenCalledTimes(1);
    await expect(
      f.module.run(f.scope, { ...f.request, requestId: 'stale-new-request' }),
    ).rejects.toThrow('checkout changed');
    const missingWorkspace = {
      ...f.scope,
      task: {
        ...f.scope.task,
        workspaceBinding: { availability: 'unavailable' as const },
      },
    };
    await expect(
      f.module.run(missingWorkspace, {
        ...f.request,
        requestId: 'unavailable-new-request',
      }),
    ).rejects.toThrow('checkout changed or is unavailable');
    const replacement = {
      ...f.scope,
      task: { ...f.scope.task, createdAt: '2026-01-03T00:00:00Z' },
    };
    expect((await f.module.read(replacement)).requests).toEqual([]);
    await expect(
      f.module.run(replacement, {
        ...f.request,
        taskCreatedAt: replacement.task.createdAt,
      }),
    ).rejects.toThrow('identity collision');
    f.revoke();
    await expect(f.module.read(f.scope)).rejects.toThrow('Task revoked');
    expect(f.execute).toHaveBeenCalledTimes(1);
  });

  it('refuses a self reviewer before any review submission and separates corrupt history from empty history', async () => {
    const f = await fixture();
    await expect(
      f.module.run(f.scope, { ...f.request, reviewerAgentSlug: 'implementer' }),
    ).rejects.toThrow('independent reviewer');
    expect(f.execute).not.toHaveBeenCalled();
    await f.module.run(f.scope, f.request);
    await writeFile(
      join(f.root, '.station/review-evidence/receipts/.requests/bad.json'),
      '{}',
    );
    const view = await f.module.read(f.scope);
    expect(view.workspace.state).toBe('available');
    expect(view.requestsUnavailable).toBe(true);
  });
});

// #6294 qualification: Task review joins comment feedback with independent
// code review, which starts a reviewer agent. These pin that only an
// explicit, currently authorized request starts one, exactly once.
describe('Task code review starts a reviewer only on an explicit, current request', () => {
  it('reading the review, before and after a request, never starts a reviewer', async () => {
    const f = await fixture();
    for (let read = 0; read < 3; read += 1) {
      const view = await f.module.read(f.scope);
      expect(view).toMatchObject({ canRequest: true, requests: [] });
      expect(view.reviewers).toEqual([{ slug: 'reviewer', name: 'Reviewer' }]);
    }
    expect(f.execute).not.toHaveBeenCalled();
    expect(await f.store.list(f.scope.project.slug)).toEqual([]);
    await f.module.run(f.scope, f.request);
    expect(f.execute).toHaveBeenCalledTimes(1);
    for (let read = 0; read < 3; read += 1)
      expect((await f.module.read(f.scope)).requests).toHaveLength(1);
    expect(f.execute).toHaveBeenCalledTimes(1);
  });

  it('a preview switched off after the request is admitted starts nothing, and the same request runs once after it is back on', async () => {
    const f = await fixture();
    let enabled = true;
    const assertCurrent = f.scope.assertCurrent.bind(f.scope);
    f.scope.assertCurrent = () => {
      if (!enabled)
        throw new TaskCodeReviewError(
          'feature_preview_disabled',
          'Enable Task review in Settings → Advanced → Feature previews.',
        );
      assertCurrent();
    };
    // Switched off once the request passed authority, reviewer choice and
    // the duplicate check, while the checkout is about to be read.
    const hasTaskRequest = f.store.hasTaskRequest.bind(f.store);
    let switchOff = true;
    f.store.hasTaskRequest = async (...args) => {
      const existing = await hasTaskRequest(...args);
      if (switchOff) enabled = false;
      return existing;
    };
    await expect(f.module.run(f.scope, f.request)).rejects.toMatchObject({
      code: 'feature_preview_disabled',
    });
    expect(f.execute).not.toHaveBeenCalled();
    expect(await f.store.list(f.scope.project.slug)).toEqual([]);

    switchOff = false;
    enabled = true;
    const status = await f.module.run(f.scope, f.request);
    expect(status.state).toBe('completed');
    await f.module.run(f.scope, f.request);
    expect(f.execute).toHaveBeenCalledTimes(1);
  });

  it('an ended Task offers no request and refuses one before any reviewer starts', async () => {
    for (const status of ['done', 'canceled'] as const) {
      const f = await fixture();
      const ended = { ...f.scope, task: { ...f.scope.task, status } };
      ended.assertMayExecute = () => {
        throw new TaskCodeReviewError(
          'forbidden',
          'This Task cannot start a review with your current access.',
        );
      };
      expect(await f.module.read(ended)).toMatchObject({
        canRequest: false,
        requestUnavailableReason: 'task-ended',
      });
      await expect(f.module.run(ended, f.request)).rejects.toMatchObject({
        code: 'forbidden',
      });
      // Even an authority check that passes leaves an ended Task refused.
      ended.assertMayExecute = () => ended.assertCurrent();
      await expect(f.module.run(ended, f.request)).rejects.toMatchObject({
        code: 'invalid-request',
      });
      expect(f.execute).not.toHaveBeenCalled();
    }
  });

  it('a reviewer interrupted mid-run is recorded as failed, its retry starts no second reviewer, and a new request recovers', async () => {
    const f = await fixture();
    f.execute.mockImplementationOnce(async () => {
      throw new Error('reviewer process exited');
    });
    const interrupted = await f.module.run(f.scope, f.request);
    expect(interrupted.state).toBe('completed');
    expect(interrupted.result?.receipt.executions).toMatchObject([
      { status: 'failed', executorAgentSlug: 'reviewer' },
    ]);
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect((await f.module.read(f.scope)).requests).toMatchObject([
      { requestId: f.request.requestId, state: 'completed' },
    ]);

    // A lost response is retried with the same key: the failed receipt is
    // answered again and no reviewer is started a second time.
    const retry = await f.module.run(f.scope, f.request);
    expect(retry.result?.receipt.receiptId).toBe(
      interrupted.result?.receipt.receiptId,
    );
    expect(f.execute).toHaveBeenCalledTimes(1);

    // Asking again is a new, explicit request and starts exactly one more.
    const again = await f.module.run(f.scope, {
      ...f.request,
      requestId: 'review-2',
    });
    expect(again.result?.receipt.executions).toMatchObject([
      { status: 'completed' },
    ]);
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect((await f.module.read(f.scope)).requests).toHaveLength(2);
  });
});

describe('independent Task requirement checks', () => {
  it('pins description requirements when the saved plan is empty', async () => {
    const f = await fixture();
    f.scope.readRequirements = async () => ({
      text: '',
      revision: 'empty',
      records: [],
    });
    f.scope.task.description = '## Done when\n- [ ] Original';
    const { requirements } = await f.module.read(f.scope);
    if (!requirements) throw new Error('Missing description requirements');
    expect(requirements.items).toEqual([{ line: 2, text: 'Original' }]);
    f.scope.task.description = '## Done when\n- [ ] Replacement';
    await expect(
      f.module.run(f.scope, {
        ...f.request,
        check: { revision: requirements.revision, lines: [2] },
      }),
    ).rejects.toThrow('plan changed');
    expect(f.execute).not.toHaveBeenCalled();
  });
  it('pins chosen plan lines through HTTP, the detached checkout, retry, reload and a new plan', async () => {
    const f = await fixture();
    let revision = 'rev-1';
    const plan =
      '## Done when\n- [ ] Show changed\n- [ ] Show original\n- [ ] Show changed\n- [ ] Sign in\n- [ ] Private unselected';
    f.scope.readRequirements = async () => ({
      revision,
      text: plan,
      records: [],
    });
    const app = createTaskCodeReviewRoutes({
      module: f.module,
      authorize: async () => f.scope,
      reportError(error) {
        throw error;
      },
    });
    const post = (lines: number[], rev = revision) =>
      app.request('/task-1/review/code', {
        method: 'POST',
        body: JSON.stringify({ ...f.request, check: { revision: rev, lines } }),
      });
    for (const lines of [[1], [2, 2], [4, 2], [9], []])
      expect((await post(lines)).status).toBe(400);
    expect((await post([2], 'rev-0')).status).toBe(400);
    expect(f.execute).not.toHaveBeenCalled();
    const command = 'cat work.txt';
    f.execute.mockImplementationOnce(async ({ workspace, prompt }) => {
      const value = (
        await readFile(join(workspace.root, 'work.txt'), 'utf8')
      ).trim();
      expect(workspace.root).not.toBe(f.root);
      expect(prompt).not.toContain('Private unselected');
      expect(prompt).toContain('Show original');
      return {
        kind: 'completed',
        workspaceRelease: 'safe',
        output: {
          headSha: workspace.target.headSha,
          items: [
            {
              line: 2,
              observation: { outcome: 'observed', command, detail: value },
            },
            {
              line: 3,
              observation: {
                outcome: 'failed',
                command,
                detail: `Expected original, read ${value}`,
              },
            },
            {
              line: 4,
              observation: { outcome: 'observed', command, detail: value },
            },
            {
              line: 5,
              observation: {
                outcome: 'unverified',
                detail: 'No sign-in available',
              },
            },
          ],
        },
      };
    });
    for (let i = 0; i < 2; i++)
      expect((await post([2, 3, 4, 5])).status).toBe(200);
    expect(f.execute).toHaveBeenCalledTimes(1);
    const read = async () => {
      const response = await app.request(
        '/task-1/review/code?taskCreatedAt=' +
          encodeURIComponent(f.request.taskCreatedAt),
      );
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await read()).toMatchObject({
      data: {
        requests: [
          {
            requirementsFreshness: 'unchanged',
            freshness: 'same-revision',
            headSha: f.request.headSha,
            check: {
              revision: 'rev-1',
              items: [
                {
                  line: 2,
                  text: 'Show changed',
                  observation: { outcome: 'observed', detail: 'changed' },
                },
                {
                  line: 3,
                  text: 'Show original',
                  observation: { outcome: 'failed', command },
                },
                {
                  line: 4,
                  text: 'Show changed',
                  observation: { outcome: 'observed' },
                },
                {
                  line: 5,
                  observation: {
                    outcome: 'unverified',
                    detail: 'No sign-in available',
                  },
                },
              ],
            },
          },
        ],
      },
    });
    const { slug } = f.scope.project;
    const receiptId = (await f.module.read(f.scope)).requests[0].receiptId;
    if (!receiptId) throw new Error('Missing task check');
    expect(await f.reviews.read(receiptId, slug)).toBeNull();
    expect(await f.reviews.status(f.request.requestId, slug)).toBeNull();
    expect(await f.reviews.list(slug)).toEqual([]);
    expect(await f.reviews.listAll([slug])).toMatchObject({ receipts: [] });
    revision = 'rev-2';
    await writeFile(join(f.root, 'work.txt'), 'fixed');
    await f.git('commit', '-am', 'fix');
    expect(await read()).toMatchObject({
      data: {
        requests: [
          {
            requirementsFreshness: 'changed',
            freshness: 'different-revision',
            check: { revision: 'rev-1' },
          },
        ],
      },
    });
  });

  it.each([
    'wrong HEAD',
    'missing item',
    'absent command',
    'timed out',
  ] as const)('keeps %s explicitly incomplete', async (scenario) => {
    const f = await fixture();
    f.scope.readRequirements = async () => ({
      revision: 'r',
      text: '## Done when\n- [ ] Show changed',
      records: [],
    });
    f.execute.mockResolvedValueOnce(
      scenario === 'timed out'
        ? { kind: 'timed-out', reason: 'timeout', workspaceRelease: 'safe' }
        : {
            kind: 'completed',
            workspaceRelease: 'safe',
            output: {
              headSha:
                scenario === 'wrong HEAD'
                  ? f.request.baseSha
                  : f.request.headSha,
              items:
                scenario === 'missing item'
                  ? []
                  : [
                      {
                        line: 2,
                        observation: {
                          outcome: 'observed',
                          detail: 'Yes',
                          ...(scenario === 'absent command'
                            ? {}
                            : { command: 'cat work.txt' }),
                        },
                      },
                    ],
            },
          },
    );
    await f.module.run(f.scope, {
      ...f.request,
      check: { revision: 'r', lines: [2] },
    });
    const [entry] = (await f.module.read(f.scope)).requests;
    expect(entry.reviewers[0].status).toBe(
      scenario === 'timed out' ? 'timed-out' : 'invalid-output',
    );
    expect(entry.failureReason).toBeTruthy();
    expect(entry.check?.items).toEqual([{ line: 2, text: 'Show changed' }]);
  });
});
