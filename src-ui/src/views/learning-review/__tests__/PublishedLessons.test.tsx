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
import { MemberProjectLessons, PublishedLessons } from '../PublishedLessons';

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

function reader(citation?: string, wait?: Promise<void>) {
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
  const check = {
    ref: { ...ref, id: 'check', revision: 'c'.repeat(64) },
    title: 'Load test',
  };
  const view = {
    projectId: 'project',
    lessons: citation ? [summary, check] : [summary],
  };
  const requests = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ success: true, data: view }))
    .mockImplementationOnce(async () => {
      await wait;
      return Response.json({
        success: true,
        data: {
          ...view,
          selected: {
            ...summary,
            body: citation
              ? `Limit accepted work\n${citation}`
              : 'Limit accepted work',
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
      });
    });
  vi.stubGlobal('fetch', requests);
  return { authority, client, requests, ref };
}

test('a member opens the listed revision on demand and a refused refresh clears wording and cached data', async () => {
  const { authority, client, requests, ref } = reader();
  requests.mockResolvedValueOnce(
    Response.json({ success: false, error: 'Restricted' }, { status: 403 }),
  );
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
  fireEvent.click(
    screen.getByRole('button', { name: 'Citation and revisions' }),
  );
  expect(
    screen.getByText(
      `Source: station:a, learning lesson, revision ${ref.revision}`,
    ),
  ).toBeTruthy();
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

test('a pasted Task citation only matches its exact readable revision and never leaves this reader', async () => {
  const { authority, client, requests, ref } = reader();
  render(
    <QueryClientProvider client={client}>
      <MemberProjectLessons
        slug="demo"
        projectId="project"
        authority={authority}
      />
    </QueryClientProvider>,
  );
  const filter = await screen.findByRole('searchbox');
  for (const text of [
    'Private planning notes',
    `Source: station:b, learning lesson, revision ${ref.revision}`,
    `Source: station:a, learning lesson, revision ${'b'.repeat(64)}`,
    'Source: station:a, learning lesson, revision a',
  ]) {
    fireEvent.change(filter, { target: { value: text } });
    expect(screen.queryByText('Queue limits')).toBeNull();
  }
  fireEvent.change(filter, { target: { value: 'LIMITS' } });
  expect(screen.getByText('Queue limits')).toBeTruthy();
  fireEvent.change(filter, {
    target: {
      value: `> Source: station:a, learning lesson, revision ${ref.revision}`,
    },
  });
  expect(requests).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Queue limits'));
  expect(await screen.findByText('Limit accepted work')).toBeTruthy();
  expect(requests).toHaveBeenCalledTimes(2);
  expect(String(requests.mock.calls[1]?.[0])).toMatch(
    /\/published\/lessons\?id=lesson&revision=a{64}$/,
  );
  client.clear();
});

test('a reviewed decision opens only a listed supporting revision and withholds it after withdrawal', async () => {
  const { authority, client, requests } = reader(
    `Source: station:a, learning check, revision ${'c'.repeat(64)}\nSource: station:b, learning lesson, revision ${'a'.repeat(64)}`,
  );
  render(
    <QueryClientProvider client={client}>
      <MemberProjectLessons
        slug="demo"
        projectId="project"
        authority={authority}
      />
    </QueryClientProvider>,
  );
  const filter = await screen.findByRole('searchbox');
  fireEvent.change(filter, {
    target: { value: 'Why did we choose queue limits?' },
  });
  expect(screen.queryByText('Load test')).toBeNull();
  fireEvent.click(screen.getByText('Queue limits'));
  const linked = await screen.findByRole('region', { name: 'Cited lessons' });
  expect(linked.textContent).toContain('Load test');
  requests.mockResolvedValueOnce(
    Response.json({
      success: true,
      data: { projectId: 'project', lessons: [] },
    }),
  );
  fireEvent.click(screen.getByText('Load test'));
  expect(await screen.findByText(/This revision is unavailable/)).toBeTruthy();
  expect(String(requests.mock.calls[2]?.[0])).toMatch(
    /lessons\?id=check&revision=c{64}$/,
  );
  expect(screen.queryByText(/Limit accepted work/)).toBeNull();
  client.clear();
});

test.each(['withdrawn', 'revoked', 'withdrawn before delivery'])(
  'a %s lesson disappears from a second open reader when the first refreshes',
  async (outcome) => {
    const delayed = outcome === 'withdrawn before delivery';
    let resolve!: () => void;
    const promise = new Promise<void>((release) => {
      resolve = release;
    });
    const { authority, client, requests, ref } = reader(
      undefined,
      delayed ? promise : undefined,
    );
    const panel = (second = false) => (
      <QueryClientProvider client={client}>
        <MemberProjectLessons
          slug="demo"
          projectId="project"
          authority={authority}
        />
        {second && (
          <MemberProjectLessons
            slug="demo"
            projectId="project"
            authority={authority}
          />
        )}
      </QueryClientProvider>
    );
    const first = render(panel());
    fireEvent.click(await screen.findByText('Queue limits'));
    await waitFor(() => expect(requests).toHaveBeenCalledTimes(2));
    const pending = delayed
      ? client.fetchQuery({
          queryKey: [
            'published-lessons',
            authority.apiBase,
            authority.authorityKey,
            'project',
            'demo',
            ref,
          ],
        })
      : undefined;
    if (!delayed)
      expect(await screen.findByText('Limit accepted work')).toBeTruthy();
    requests.mockResolvedValueOnce(
      outcome === 'revoked'
        ? Response.json(
            { success: false, error: 'Restricted' },
            { status: 403 },
          )
        : Response.json({
            success: true,
            data: { projectId: 'project', lessons: [] },
          }),
    );
    first.rerender(panel(true));
    await waitFor(() => expect(requests).toHaveBeenCalledTimes(3));
    expect(
      await screen.findByText(/This revision is unavailable/),
    ).toBeTruthy();
    resolve();
    if (pending)
      await expect(pending).resolves.toEqual({
        projectId: 'project',
        lessons: [],
      });
    await waitFor(() =>
      expect(screen.queryByText('Limit accepted work')).toBeNull(),
    );
    expect(screen.queryByText('Queue limits')).toBeNull();
    expect(
      JSON.stringify(
        client.getQueriesData({ queryKey: ['published-lessons'] }),
      ),
    ).not.toMatch(/Limit accepted work|Queue limits/);
    client.clear();
  },
);
