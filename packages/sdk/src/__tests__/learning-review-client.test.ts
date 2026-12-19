import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../client/http';
import {
  fetchProjectLearning,
  fetchProjectLearningDetail,
  fetchPublishedLessons,
} from '../client/learning-review';

const authority = {
  apiBase: 'http://learning.test',
  authorityKey: 'operator',
  isCurrent: () => true,
};
beforeEach(() =>
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
  })),
);
afterEach(() => {
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

test('old-host non-JSON 404 retains its status and an actionable update remedy', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('Not found', { status: 404 })),
  );
  await expect(
    fetchProjectLearning(authority.apiBase, 'work', {
      requestScope: authority,
      projectId: 'project-id',
    }),
  ).rejects.toMatchObject({
    status: 404,
    message:
      'Learning review is unsupported on this host. Enable its Feature Preview or update this Station.',
  });
});
test('restricted projections reject identity payloads and remain value-free', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        success: true,
        data: { state: 'restricted', id: 'protected', body: 'private' },
      }),
    ),
  );
  await expect(
    fetchProjectLearningDetail(authority.apiBase, 'work', 'known', undefined, {
      requestScope: authority,
      projectId: 'project-id',
    }),
  ).rejects.toThrow();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({ success: true, data: { state: 'restricted' } }),
    ),
  );
  expect(
    await fetchProjectLearningDetail(
      authority.apiBase,
      'work',
      'known',
      undefined,
      { requestScope: authority, projectId: 'project-id' },
    ),
  ).toEqual({ state: 'restricted' });
});

test('an owner refusal preserves structured error evidence for current-authority callers', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json(
        {
          success: false,
          error: 'Source access changed',
          code: 'restricted',
          details: { source: 'withdrawn' },
        },
        { status: 403 },
      ),
    ),
  );
  await expect(
    fetchProjectLearning(authority.apiBase, 'work', {
      requestScope: authority,
      projectId: 'project-id',
    }),
  ).rejects.toMatchObject({
    status: 403,
    code: 'restricted',
    details: { source: 'withdrawn' },
  });
});

test('a published citation must match the current Project, authority and active lesson index', async () => {
  const ref = {
    kind: 'learning',
    id: 'id',
    revision: 'a'.repeat(64),
    authority: 'station:a',
  };
  const selected = {
    ref,
    title: 'Decision',
    body: 'Use a bounded queue',
    publishedAt: '2026-12-14T11:00:00Z',
    author: 'author',
    curator: 'curator',
    replaces: [],
    source: {
      taskId: 'task',
      version: 3,
      revision: 'source',
      recordKind: 'decision',
    },
  };
  const options = { projectId: 'project', requestScope: authority };
  const read = () =>
    fetchPublishedLessons(authority.apiBase, 'work', ref, options);
  const summary = { title: selected.title, ref };
  for (const [projectId, actual, lessons] of [
    ['another', ref, [summary]],
    ['project', { ...ref, authority: 'station:b' }, [summary]],
    ['project', { ...ref, revision: 'b'.repeat(64) }, [summary]],
    ['project', ref, []],
    ['project', ref, [{ ...summary, title: 'Changed decision' }]],
    [
      'project',
      ref,
      [{ ...summary, ref: { ...ref, revision: 'b'.repeat(64) } }],
    ],
    ['project', ref, [summary, summary]],
  ] as const) {
    vi.stubGlobal('fetch', async () =>
      Response.json({
        success: true,
        data: {
          projectId,
          lessons,
          selected: { ...selected, ref: actual },
        },
      }),
    );
    await expect(read()).rejects.toMatchObject({ status: 409 });
  }
});
