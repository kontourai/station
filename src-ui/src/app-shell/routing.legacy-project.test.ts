import { expect, test } from 'vitest';
import { getLegacyPathRedirect, resolveViewFromPath } from './routing';

test.each([
  ['/projects/demo?section=overview', '/projects/demo'],
  ['/projects/demo?section=sources', '/projects/demo/files'],
  [
    '/projects/demo?section=tasks&tasksView=list',
    '/projects/demo/layouts/tasks?view=list',
  ],
  [
    '/projects/demo/edit?section=access',
    '/projects/demo/settings?section=access',
  ],
  [
    '/projects/demo/layouts/review',
    '/projects/demo/layouts/tasks?lane=in-review',
  ],
  ['/projects/demo/layouts/review?receipt=receipt-1', null],
  ['/projects/demo?section=room&channel=general', null],
])('%s has its canonical Project address', (previous, next) => {
  expect(getLegacyPathRedirect(previous)).toBe(next);
  if (next) expect(resolveViewFromPath(next).type).not.toBe('not-found');
});

test.each([
  '/projects/docs/layouts/coding',
  '/projects/docs/layouts/coding/files',
])('%s resolves directly to project-filtered Chats', (path) => {
  expect(getLegacyPathRedirect(path)).toBe('/chats?project=docs');
  expect(getLegacyPathRedirect(`${path}/panes/files`)).toBeNull();
});

test('the retired Coding address preserves the selected chat in Chats', () => {
  const next = getLegacyPathRedirect(
    '/projects/docs/layouts/coding?chat=conv%3Aone',
  );
  expect(next).toBe('/chats/conv%3Aone?project=docs');
});

test.each(['%2f%2fexample.test', '%2e%2e', 'one%2ftwo'])(
  'a redirect with the encoded slug %s stays under /projects/',
  (slug) => {
    const destination = getLegacyPathRedirect(
      `/projects/${slug}?section=sources`,
    );
    if (!destination) throw new Error('Expected a local redirect');
    expect(
      new URL(destination, 'https://station.example.test').pathname.startsWith(
        '/projects/',
      ),
    ).toBe(true);
  },
);
