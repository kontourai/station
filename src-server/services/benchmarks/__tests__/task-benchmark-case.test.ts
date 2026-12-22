import type {
  TaskBenchmarkExportRequest,
  TaskBenchmarkStartingPoint,
} from '@kontourai/station-contracts/task-benchmark';
import { describe, expect, test } from 'vitest';
import { readOpenFactoryBenchmark } from '../open-factory-benchmark.js';
import {
  taskBenchmarkDraft,
  taskBenchmarkExport,
  taskBenchmarkPrivacyFindings,
} from '../task-benchmark-case.js';

const SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const TOKEN = `ghp_${'a'.repeat(36)}`;
const NOW = new Date('2026-12-16T12:00:00.000Z');
const ROOTS = ['/home/alex', '/home/alex/code/widgets'];

const pinned: TaskBenchmarkStartingPoint = {
  state: 'pinned',
  ref: {
    ref: `github.com:acme/widgets@${SHA}`,
    host: 'github.com',
    owner: 'acme',
    repo: 'widgets',
    commit: SHA,
    source: 'task-worktree-record',
    seenOnRemote: 'yes',
  },
};

function request(
  overrides: Partial<TaskBenchmarkExportRequest> = {},
): TaskBenchmarkExportRequest {
  return {
    taskCreatedAt: '2026-12-01T00:00:00.000Z',
    suiteName: 'Widgets',
    suiteSlug: 'widgets',
    taskSlug: 'fix-retry',
    description: '',
    title: 'Fix retry',
    prompt: 'Make retries idempotent.',
    successCriteria: 'A concurrency test passes.',
    tags: ['backend'],
    includeStartingRef: true,
    ...overrides,
  };
}

describe('Task benchmark case', () => {
  test('suggests only from the Task title and description and leaves success criteria empty', () => {
    const draft = taskBenchmarkDraft({
      task: {
        id: 'task-1',
        createdAt: '2026-12-01T00:00:00.000Z',
        title: 'Fix the retry bug!',
        description: `Use token ${TOKEN} when calling the API.`,
      },
      startingPoint: pinned,
      localRoots: ROOTS,
    });
    expect(draft.fields).toMatchObject({
      suiteName: 'Fix the retry bug!',
      suiteSlug: 'fix-the-retry-bug',
      taskSlug: 'fix-the-retry-bug',
      title: 'Fix the retry bug!',
      successCriteria: '',
      tags: [],
    });
    expect(draft.fields.prompt).not.toContain(TOKEN);
    expect(draft.redactedFields).toEqual(['prompt']);
    expect(draft.findings).toEqual([]);
    expect(draft.spec).toEqual({
      version: '0.2.0',
      revision: 'b1eb020dfc8de1c475c6bfdc8d2a9b6274370785',
    });
  });

  test('flags a suggestion that names a path on this host', () => {
    const draft = taskBenchmarkDraft({
      task: {
        id: 'task-1',
        createdAt: '2026-12-01T00:00:00.000Z',
        title: 'Fix',
        description: 'See /home/alex/code/widgets/src/retry.ts',
      },
      startingPoint: pinned,
      localRoots: ROOTS,
    });
    expect(draft.findings).toEqual([{ field: 'prompt', kind: 'local-path' }]);
  });

  test('exports the exact pinned files with provenance', () => {
    const outcome = taskBenchmarkExport({
      request: request(),
      startingPoint: pinned,
      localRoots: ROOTS,
      now: NOW,
    });
    expect(outcome.kind).toBe('ok');
    if (outcome.kind !== 'ok') return;
    const [suite, task] = outcome.view.files;
    expect(suite?.path).toBe('benchmarks/widgets/suite.yaml');
    expect(suite?.content).toBe(
      'name: Widgets\nscopeMode: task\nconfigurations:\n  - name: baseline\ntasks:\n  - fix-retry\n',
    );
    expect(task?.path).toBe('benchmarks/widgets/tasks/fix-retry.yaml');
    expect(task?.content).toBe(
      [
        'title: Fix retry',
        'prompt: Make retries idempotent.',
        'successCriteria: A concurrency test passes.',
        'tags:',
        '  - backend',
        'startingRepoRefs:',
        `  - github.com:acme/widgets@${SHA}`,
        'x-station:',
        '  generator: Station',
        '  openFactorySpec: 0.2.0',
        '  openFactorySpecRevision: b1eb020dfc8de1c475c6bfdc8d2a9b6274370785',
        "  exportedAt: '2026-12-16T12:00:00.000Z'",
        '  startingRefSource: task-worktree-record',
        "  startingRefSeenOnRemote: 'yes'",
        '',
      ].join('\n'),
    );
    expect(task?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(task?.bytes).toBe(Buffer.byteLength(task?.content ?? '', 'utf8'));
    const read = readOpenFactoryBenchmark(
      outcome.view.files.map((file) => ({
        name: file.path,
        content: file.content,
      })),
      'unused',
    );
    expect(read.issues).toEqual([]);
  });

  test.each<[Partial<TaskBenchmarkExportRequest>, string]>([
    [{ taskSlug: 'suite' }, 'taskSlug'],
    [
      { prompt: 'Make retries safe. A concurrency TEST   passes.' },
      'successCriteria',
    ],
    [{ tags: ['backend', ' backend '] }, 'tags'],
  ])('refuses ambiguous or contaminated case %j', (change, field) => {
    const outcome = taskBenchmarkExport({
      request: request(change),
      startingPoint: pinned,
      localRoots: ROOTS,
      now: NOW,
    });
    expect(outcome).toMatchObject({ kind: 'invalid', issues: [{ field }] });
  });

  test('does not suggest a filename that collides with suite.yaml or expose private key contents', () => {
    const draft = taskBenchmarkDraft({
      task: {
        id: 'task-1',
        createdAt: NOW.toISOString(),
        title: 'Suite',
        description:
          'Review signing.\n-----BEGIN PRIVATE KEY-----\nprivate-material\n-----END PRIVATE KEY-----',
      },
      startingPoint: pinned,
      localRoots: ROOTS,
    });
    expect(draft.fields.taskSlug).not.toBe('suite');
    expect(draft.fields.prompt).not.toContain('private-material');
    expect(draft.redactedFields).toContain('prompt');
  });

  test('can only leave the verified starting commit out', () => {
    const outcome = taskBenchmarkExport({
      request: request({ includeStartingRef: false }),
      startingPoint: pinned,
      localRoots: ROOTS,
      now: NOW,
    });
    expect(outcome.kind).toBe('ok');
    if (outcome.kind !== 'ok') return;
    expect(outcome.view.startingPoint).toEqual({
      state: 'unpinned',
      reason: 'excluded-by-person',
    });
    expect(outcome.view.files[1]?.content).not.toContain('startingRepoRefs');
    expect(outcome.view.files[1]?.content).toContain(
      'unpinnedReason: excluded-by-person',
    );
  });

  test('refuses credentials and host paths in any field without echoing them', () => {
    const outcome = taskBenchmarkExport({
      request: request({
        successCriteria: `Authorization: Bearer ${TOKEN}`,
        tags: ['ok', '/home/alex/secret-notes'],
        description: '-----BEGIN OPENSSH PRIVATE KEY-----',
      }),
      startingPoint: pinned,
      localRoots: ROOTS,
      now: NOW,
    });
    expect(outcome).toEqual({
      kind: 'privacy',
      findings: [
        { field: 'description', kind: 'credential' },
        { field: 'successCriteria', kind: 'credential' },
        { field: 'tags', kind: 'local-path' },
      ],
    });
    expect(JSON.stringify(outcome)).not.toContain(TOKEN);
  });

  test('answers field problems before rendering', () => {
    const outcome = taskBenchmarkExport({
      request: request({
        successCriteria: '   ',
        suiteSlug: 'Not A Slug',
        tags: ['a', 'a'],
      }),
      startingPoint: pinned,
      localRoots: ROOTS,
      now: NOW,
    });
    expect(outcome.kind).toBe('invalid');
    if (outcome.kind !== 'invalid') return;
    expect(outcome.issues.map((issue) => issue.field)).toEqual([
      'successCriteria',
      'suiteSlug',
      'tags',
    ]);
  });

  test('ignores roots too short to identify this host', () => {
    expect(
      taskBenchmarkPrivacyFindings({ prompt: 'Edit /src/app.ts' }, [
        '/',
        '/src',
        'C:\\',
      ]),
    ).toEqual([]);
  });
});
