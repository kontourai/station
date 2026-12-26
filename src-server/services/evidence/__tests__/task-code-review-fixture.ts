import { realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { execGit } from '../../../utils/git-exec.js';
import { GitReviewWorkspaceSource } from '../git-review-workspace-source.js';
import {
  ReviewEvidenceModule,
  type ReviewExecutionInput,
  type ReviewExecutionOutcome,
} from '../review-evidence-module.js';
import { FileReviewReceiptStore } from '../review-receipt-store.js';
import {
  TaskCodeReviewModule,
  type TaskCodeReviewScope,
} from '../task-code-review-module.js';

const makeTempDir = trackTempDirs();

export async function fixture(
  options: { beforeReceiptCommit?: () => void } = {},
) {
  const root = await realpath(makeTempDir('station-task-code-review-'));
  const git = async (...args: string[]) =>
    (await execGit(args, { cwd: root, timeout: 5000 })).stdout.trim();
  await git('init', '-b', 'main');
  await git('config', 'user.name', 'Review fixture');
  await git('config', 'user.email', 'review@example.test');
  await writeFile(
    join(root, '.gitignore'),
    '.station/\ncoordination/\nreview-workspaces/\n',
  );
  await writeFile(join(root, 'work.txt'), 'base\n');
  await git('add', '.');
  await git('commit', '-m', 'base');
  const base = await git('rev-parse', 'HEAD');
  await writeFile(join(root, 'work.txt'), 'changed\n');
  await git('commit', '-am', 'change');
  const head = await git('rev-parse', 'HEAD');
  const project = {
    id: 'project-1',
    slug: 'project',
    name: 'Project',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    workingDirectory: root,
    agents: [],
  };
  let workspace = root;
  let current = true;
  const scope: TaskCodeReviewScope = {
    project,
    task: {
      id: 'task-1',
      projectId: project.id,
      title: 'Review the change',
      description: '',
      priority: 'normal',
      status: 'in_progress',
      agentId: 'implementer',
      createdBy: 'operator',
      createdAt: '2026-01-02T00:00:00Z',
      updatedAt: '2026-01-02T00:00:00Z',
      workspaceBinding: { availability: 'available', workingDirectory: root },
    },
    owner: { ownerUserId: 'operator' },
    assertCurrent() {
      if (!current) throw new Error('Task revoked');
    },
    assertMayExecute() {
      this.assertCurrent();
    },
  };
  const resolver = { workspace: () => workspace };
  const store = new FileReviewReceiptStore(resolver, {
    coordinationDirectory: join(root, 'coordination'),
    ...options,
  });
  const execute = vi.fn<
    (input: ReviewExecutionInput) => Promise<ReviewExecutionOutcome>
  >(async () => ({
    kind: 'completed' as const,
    workspaceRelease: 'safe' as const,
    output: { findings: [], deltaAssessments: [] },
  }));
  const reviews = new ReviewEvidenceModule({
    source: new GitReviewWorkspaceSource(
      { workspace: () => root },
      join(root, 'review-workspaces'),
    ),
    receipts: store,
    submissions: store,
    executor: { workspaceAccess: 'read-only', execute },
    principals: {
      resolveAgent: async (slug) => ({ actorId: `agent:${slug}` }),
    },
    observer: { record() {}, diagnostic() {} },
  });
  const module = new TaskCodeReviewModule({
    reviews,
    submissions: store,
    baseCommit: () => base,
    reviewers: async () => [{ slug: 'reviewer', name: 'Reviewer' }],
    reportError() {},
  });
  const request = {
    requestId: 'review-1',
    projectId: project.id,
    projectCreatedAt: project.createdAt,
    taskCreatedAt: scope.task.createdAt,
    baseSha: base,
    headSha: head,
    reviewerAgentSlug: 'reviewer',
  };
  return {
    root,
    git,
    module,
    reviews,
    resolver,
    scope,
    store,
    execute,
    request,
    revoke: () => {
      current = false;
    },
    replaceWorkspace: (replacement: string) => {
      workspace = replacement;
      current = false;
    },
  };
}
