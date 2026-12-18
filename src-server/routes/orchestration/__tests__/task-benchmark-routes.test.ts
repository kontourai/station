import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  TaskBenchmarkDraftView,
  TaskBenchmarkExportView,
  TaskBenchmarkInspectView,
} from '@kontourai/station-contracts/task-benchmark';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type { WorktreeSessionMetadata } from '@kontourai/station-contracts/workspace-isolation';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { createLogger } from '../../../utils/logger.js';
import { createTaskBenchmarkRoutes } from '../task-benchmark-routes.js';

const makeTempDir = trackTempDirs();
const TOKEN = `ghp_${'b'.repeat(36)}`;
const CREATED = '2026-12-01T00:00:00.000Z';

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    {
      cwd,
      windowsHide: true,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
      },
    },
  ).trim();
}

interface Fixture {
  app: ReturnType<typeof createTaskBenchmarkRoutes>;
  registry: FeaturePreviewRegistry;
  task: TaskRecord;
  worktree: WorktreeSessionMetadata | undefined;
  base: string;
  head: string;
  reads: { task: number; worktree: number };
  authorized: { value: boolean };
}

async function fixture(options: { enabled?: boolean } = {}): Promise<Fixture> {
  const home = realpathSync(makeTempDir('task-benchmark-routes-'));
  const repo = join(home, 'widgets');
  mkdirSync(repo);
  git(repo, 'init', '--quiet', '--initial-branch=main');
  writeFileSync(join(repo, 'README.md'), 'start\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '--quiet', '-m', 'start');
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  git(repo, 'update-ref', 'refs/remotes/origin/main', base);
  writeFileSync(join(repo, 'fix.txt'), 'fixed\n');
  git(repo, 'add', 'fix.txt');
  git(repo, 'commit', '--quiet', '-m', 'the finished work');
  const head = git(repo, 'rev-parse', 'HEAD');
  const registry = new FeaturePreviewRegistry(
    join(home, 'station'),
    createLogger({ name: 'task-benchmark-routes-test' }),
  );
  const preview = registry.bind({
    id: 'open-factory-benchmarks',
    label: 'Open Factory benchmarks',
    description:
      'Save a done Task as an Open Factory benchmark case you review before download, and check benchmark files. Nothing runs.',
  });
  if (options.enabled !== false)
    await registry.setEnabled('open-factory-benchmarks', true);
  const task: TaskRecord = {
    id: 'task-1',
    projectId: 'project-1',
    title: 'Fix the retry bug',
    description: `Retries double charge. Token for staging: ${TOKEN}`,
    priority: 'normal',
    status: 'done',
    createdBy: 'user',
    createdAt: CREATED,
    updatedAt: CREATED,
  };
  const worktree: WorktreeSessionMetadata = {
    mode: 'worktree',
    repoPath: repo,
    path: join(home, 'worktrees', 'task-1'),
    branch: 'station/task-1',
    baseRef: 'origin/main',
    baseCommit: base,
    cleanupPolicy: 'preserve',
    preserveOnFailure: true,
    createdAt: CREATED,
    owner: { kind: 'task', taskId: 'task-1' },
  };
  const state: Fixture = {
    get app() {
      return app;
    },
    registry,
    task,
    worktree,
    base,
    head,
    reads: { task: 0, worktree: 0 },
    authorized: { value: true },
  };
  const app = createTaskBenchmarkRoutes({
    preview,
    // The composition's in-person check, reduced to a header for the test.
    inPersonPrincipal: (request) =>
      request.headers.get('x-test-person') === 'operator'
        ? 'human:local:operator'
        : undefined,
    authorizeTask: (_request, principalId, current) =>
      state.authorized.value &&
      principalId === 'human:local:operator' &&
      current.id === 'task-1',
    readTask: (taskId) => {
      state.reads.task += 1;
      return taskId === state.task.id ? state.task : null;
    },
    readTaskWorktree: () => {
      state.reads.worktree += 1;
      return state.worktree;
    },
    localRoots: () => [home, repo],
    now: () => new Date('2026-12-16T12:00:00.000Z'),
  });
  return state;
}

const PERSON = { 'x-test-person': 'operator' };

async function refusal(response: Response) {
  return (await response.json()) as { code?: string } & Record<string, unknown>;
}

function draftUrl(taskId = 'task-1', createdAt = CREATED) {
  return `/${taskId}/benchmark/open-factory?taskCreatedAt=${encodeURIComponent(createdAt)}`;
}

function post(
  app: Fixture['app'],
  path: string,
  body: unknown,
  headers: Record<string, string> = PERSON,
) {
  return app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

function exportBody(draft: TaskBenchmarkDraftView, overrides = {}) {
  return {
    taskCreatedAt: draft.taskCreatedAt,
    ...draft.fields,
    successCriteria: 'Concurrent retries record one charge.',
    includeStartingRef: true,
    ...overrides,
  };
}

async function readDraft(app: Fixture['app']) {
  const response = await app.request(draftUrl(), { headers: PERSON });
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: TaskBenchmarkDraftView }).data;
}

describe('Task benchmark routes', () => {
  let state: Fixture;
  beforeEach(async () => {
    state = await fixture();
  });

  test('refuse every route with the preview off, before reading the Task', async () => {
    const off = await fixture({ enabled: false });
    const responses = [
      await off.app.request(draftUrl(), { headers: PERSON }),
      await post(off.app, '/task-1/benchmark/open-factory/export', {}),
      await post(off.app, '/task-1/benchmark/open-factory/inspect', {}),
    ];
    for (const response of responses) {
      expect(response.status).toBe(404);
      expect(await refusal(response)).toEqual({
        success: false,
        code: 'feature_preview_disabled',
        error:
          'Enable Open Factory benchmarks in Settings → Advanced → Feature previews.',
        previewId: 'open-factory-benchmarks',
        settingsPath:
          '/settings?view=feature-previews&highlight=feature-previews',
      });
    }
    expect(off.reads).toEqual({ task: 0, worktree: 0 });
  });

  test('follow a preview choice changed after composition', async () => {
    expect(
      (await state.app.request(draftUrl(), { headers: PERSON })).status,
    ).toBe(200);
    await state.registry.setEnabled('open-factory-benchmarks', false);
    const response = await state.app.request(draftUrl(), { headers: PERSON });
    expect(response.status).toBe(404);
    expect((await refusal(response)).code).toBe('feature_preview_disabled');
  });

  test('answer the operator in person a draft pinned to the recorded base, not HEAD', async () => {
    const response = await state.app.request(draftUrl(), { headers: PERSON });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const draft = ((await response.json()) as { data: TaskBenchmarkDraftView })
      .data;
    expect(draft.startingPoint).toEqual({
      state: 'pinned',
      ref: expect.objectContaining({
        ref: `github.com:acme/widgets@${state.base}`,
        seenOnRemote: 'yes',
      }),
    });
    expect(JSON.stringify(draft)).not.toContain(state.head);
    expect(draft.fields.successCriteria).toBe('');
    expect(draft.fields.prompt).not.toContain(TOKEN);
    expect(draft.redactedFields).toEqual(['prompt']);
  });

  test('refuse a request that is not the operator in person, or lacks Task access', async () => {
    const anonymous = await state.app.request(draftUrl());
    expect(anonymous.status).toBe(403);
    expect((await refusal(anonymous)).code).toBe(
      'task_benchmark_not_permitted',
    );
    const anonymousExport = await post(
      state.app,
      '/task-1/benchmark/open-factory/export',
      {},
      {},
    );
    expect(anonymousExport.status).toBe(403);
    state.authorized.value = false;
    const refused = await state.app.request(draftUrl(), { headers: PERSON });
    expect(refused.status).toBe(403);
    // A missing Task answers the same as a refused one.
    state.authorized.value = true;
    const missing = await state.app.request(draftUrl('task-404'), {
      headers: PERSON,
    });
    expect(missing.status).toBe(403);
    expect((await refusal(missing)).code).toBe('task_benchmark_not_permitted');
  });

  test('refuse another incarnation and a Task that is not done', async () => {
    const changed = await state.app.request(
      draftUrl('task-1', '2026-12-02T00:00:00.000Z'),
      { headers: PERSON },
    );
    expect(changed.status).toBe(409);
    expect((await refusal(changed)).code).toBe('task_benchmark_task_changed');
    state.task = { ...state.task, status: 'in_progress' };
    const running = await state.app.request(draftUrl(), { headers: PERSON });
    expect(running.status).toBe(409);
    expect((await refusal(running)).code).toBe('task_benchmark_not_done');
  });

  test('export the reviewed fields and re-read the starting point itself', async () => {
    const draft = await readDraft(state.app);
    const response = await post(
      state.app,
      '/task-1/benchmark/open-factory/export',
      exportBody(draft),
    );
    expect(response.status).toBe(200);
    const view = ((await response.json()) as { data: TaskBenchmarkExportView })
      .data;
    expect(view.files.map((file) => file.path)).toEqual([
      'benchmarks/fix-the-retry-bug/suite.yaml',
      'benchmarks/fix-the-retry-bug/tasks/fix-the-retry-bug.yaml',
    ]);
    expect(view.files[1]?.content).toContain(
      `startingRepoRefs:\n  - github.com:acme/widgets@${state.base}\n`,
    );
    expect(view.files[1]?.content).toContain(
      'successCriteria: Concurrent retries record one charge.',
    );
    // A request cannot supply its own commit.
    const forged = await post(
      state.app,
      '/task-1/benchmark/open-factory/export',
      {
        ...exportBody(draft),
        startingRepoRefs: [`github.com:acme/widgets@${state.head}`],
      },
    );
    expect(forged.status).toBe(400);
    expect((await refusal(forged)).code).toBe('task_benchmark_invalid');
  });

  test('export an unpinned case when the Task has no worktree record', async () => {
    state.worktree = undefined;
    const draft = await readDraft(state.app);
    expect(draft.startingPoint).toEqual({
      state: 'unpinned',
      reason: 'no-task-worktree',
    });
    const response = await post(
      state.app,
      '/task-1/benchmark/open-factory/export',
      exportBody(draft),
    );
    const view = ((await response.json()) as { data: TaskBenchmarkExportView })
      .data;
    expect(view.files[1]?.content).not.toContain('startingRepoRefs');
    expect(view.files[1]?.content).toContain(
      'unpinnedReason: no-task-worktree',
    );
  });

  test('refuse credentials and host paths with the field, never the text', async () => {
    const draft = await readDraft(state.app);
    const response = await post(
      state.app,
      '/task-1/benchmark/open-factory/export',
      exportBody(draft, {
        prompt: `Call the API with ${TOKEN}`,
        successCriteria: `Tests in ${state.worktree?.repoPath}/test pass.`,
      }),
    );
    expect(response.status).toBe(422);
    const body = await refusal(response);
    expect(body).toMatchObject({
      success: false,
      code: 'task_benchmark_privacy',
      findings: [
        { field: 'prompt', kind: 'credential' },
        { field: 'successCriteria', kind: 'local-path' },
      ],
    });
    expect(JSON.stringify(body)).not.toContain(TOKEN);
  });

  test('refuse an oversized export body without reading the Task', async () => {
    const response = await post(
      state.app,
      '/task-1/benchmark/open-factory/export',
      {
        taskCreatedAt: CREATED,
        prompt: 'x'.repeat(70 * 1024),
      },
    );
    expect(response.status).toBe(413);
    expect((await refusal(response)).code).toBe('task_benchmark_too_large');
    expect(state.reads.task).toBe(0);
  });

  test('refuses a single file over the byte limit before inspecting it', async () => {
    const response = await post(
      state.app,
      '/task-1/benchmark/open-factory/inspect',
      {
        taskCreatedAt: CREATED,
        files: [{ name: 'suite.yaml', content: '界'.repeat(45_000) }],
      },
    );
    expect(response.status).toBe(413);
    expect((await refusal(response)).code).toBe('task_benchmark_too_large');
    expect(state.reads.worktree).toBe(0);
  });

  test('inspect the exported files: valid, byte-identical and from this Task', async () => {
    const draft = await readDraft(state.app);
    const exported = (
      (await (
        await post(
          state.app,
          '/task-1/benchmark/open-factory/export',
          exportBody(draft),
        )
      ).json()) as { data: TaskBenchmarkExportView }
    ).data;
    const response = await post(
      state.app,
      '/task-1/benchmark/open-factory/inspect',
      {
        taskCreatedAt: CREATED,
        files: exported.files.map((file) => ({
          name: file.path,
          content: file.content,
        })),
      },
    );
    expect(response.status).toBe(200);
    const view = ((await response.json()) as { data: TaskBenchmarkInspectView })
      .data;
    expect(view.valid).toBe(true);
    expect(view.tasks).toEqual([
      expect.objectContaining({ pinned: true, matchesThisTask: true }),
    ]);
    expect(view.roundTrip).toMatchObject({
      stable: true,
      canonicalFiles: exported.files.map((file) => file.path),
    });
    expect(view.roundTrip?.files.map((file) => file.content)).toEqual(
      exported.files.map((file) => file.content),
    );
  });

  test('inspect reports problems by file and saves nothing', async () => {
    const before = { ...state.reads };
    const response = await post(
      state.app,
      '/task-1/benchmark/open-factory/inspect',
      {
        taskCreatedAt: CREATED,
        files: [
          {
            name: 'suite.yaml',
            content: 'name: S\nscopeMode: task\ntasks: [a]\n',
          },
          { name: 'b.yaml', content: 'title: B\nprompt: P\n' },
        ],
      },
    );
    const view = ((await response.json()) as { data: TaskBenchmarkInspectView })
      .data;
    expect(view.valid).toBe(false);
    expect(view.issues).toEqual(
      expect.arrayContaining([
        { file: 'request', path: 'files', message: 'has no task file for a' },
        { file: 'b.yaml', path: 'successCriteria', message: 'is required' },
      ]),
    );
    expect(view.roundTrip).toBeUndefined();
    expect(state.reads.task).toBe(before.task + 1);
  });

  test('report an unreadable starting point as unavailable without the error text', async () => {
    const warn = vi.fn();
    const app = createTaskBenchmarkRoutes({
      preview: { select: (branches) => branches.enabled() },
      inPersonPrincipal: () => 'human:local:operator',
      authorizeTask: () => true,
      readTask: () => state.task,
      readTaskWorktree: () => state.worktree,
      localRoots: () => [],
      resolveStartingPoint: async () => {
        throw new Error('disk /home/alex/private failed');
      },
      logger: { warn },
    });
    const response = await app.request(draftUrl());
    expect(response.status).toBe(503);
    const body = await refusal(response);
    expect(body.code).toBe('task_benchmark_unavailable');
    expect(JSON.stringify(body)).not.toContain('/home/alex');
    expect(warn).toHaveBeenCalledOnce();
  });
});
