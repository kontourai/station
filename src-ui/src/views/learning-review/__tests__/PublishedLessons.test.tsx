/** @vitest-environment jsdom */
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { PublishedLessons } from '../PublishedLessons';

const flags = vi.hoisted(() => new Set<string>());
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => flags,
}));
afterEach(() => {
  cleanup();
  flags.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

test('a member opens the listed revision on demand and a refused refresh clears wording and cached data', async () => {
  const authority = {
    apiBase: 'http://learning.test',
    authorityKey: 'member',
    isCurrent: () => true,
  };
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
  }));
  const client = new QueryClient();
  const ref = {
    kind: 'learning',
    id: 'lesson',
    revision: 'a'.repeat(64),
    authority: 'station:a',
  };
  const summary = { ref, title: 'Queue limits' };
  const view = { projectId: 'project', lessons: [summary] };
  const requests = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ success: true, data: view }))
    .mockResolvedValueOnce(
      Response.json({
        success: true,
        data: {
          ...view,
          selected: {
            ...summary,
            body: 'Limit accepted work',
            publishedAt: '2026-12-14T11:00:00Z',
            curator: 'operator',
            author: 'reviewer',
            source: {
              taskId: 'task',
              version: 2,
              revision: 'exact',
              recordKind: 'decision',
            },
            replaces: [],
          },
        },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ success: false, error: 'Restricted' }, { status: 403 }),
    );
  vi.stubGlobal('fetch', requests);
  const panel = () => (
    <QueryClientProvider client={client}>
      <PublishedLessons slug="demo" projectId="project" authority={authority} />
    </QueryClientProvider>
  );
  const mounted = render(panel());
  expect(screen.queryByText('Read Project lessons')).toBeNull();
  flags.add('learning-lifecycle-review');
  mounted.rerender(panel());
  expect(requests).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Read Project lessons'));
  fireEvent.click(await screen.findByText('Queue limits'));
  expect(await screen.findByText('Limit accepted work')).toBeTruthy();
  expect(screen.getByText('task · decision · v2')).toBeTruthy();
  expect(String(requests.mock.calls[1]?.[0])).toContain(
    '/api/projects/demo/learning/published/lessons?id=lesson&revision=' +
      ref.revision,
  );
  await client.invalidateQueries({ queryKey: ['published-lessons'] });
  expect(await screen.findByText('Project lessons unavailable')).toBeTruthy();
  expect(screen.queryByText('Limit accepted work')).toBeNull();
  await waitFor(() =>
    expect(
      JSON.stringify(
        client.getQueriesData({ queryKey: ['published-lessons'] }),
      ),
    ).not.toMatch(/Limit accepted work|Queue limits/),
  );
  client.clear();
});
