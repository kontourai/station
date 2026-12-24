import { expect, test } from 'vitest';
import { projectAuthorityFixture } from './helpers/project-authority-fixture.js';
import { tracesInHome } from './helpers/traces-in-home.js';

/**
 * A page can still be open, or an upload on its way, after its Project was
 * deleted. Whatever Station kept then would be hidden until a new Project with
 * the same name shows it.
 */
const GONE = 'qxzimtlaterne';
const at = `/api/projects/${GONE}`;

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
const text = { filename: `${GONE}.md`, content: `# ${GONE}` };

test.each<[string, string, RequestInit]>([
  ['a document', '/knowledge/upload', json('POST', text)],
  [
    'a document in a category',
    '/knowledge/ns/rules/upload',
    json('POST', text),
  ],
  [
    'a new category',
    '/knowledge/namespaces',
    json('POST', { id: 'field', label: 'Field', behavior: 'rag' }),
  ],
  [
    'a Library file',
    `/library/uploads?path=${GONE}.md`,
    { method: 'PUT', body: GONE },
  ],
  ['a memory note', '/memory', json('POST', { title: GONE, body: GONE })],
  [
    'a view',
    '/layouts',
    json('POST', { slug: 'v', name: GONE, type: 'tasks', config: {} }),
  ],
  ['instructions', '', json('PUT', { instructions: GONE })],
  [
    'a channel',
    '/room/init',
    json('POST', { expectedProjectId: crypto.randomUUID() }),
  ],
  ['the list of its documents', '/knowledge', {}],
  ['the state of its documents', '/knowledge/status', {}],
])(
  '%s for a Project that is gone: not found, and nothing is kept',
  async (_, path, init) => {
    const f = await projectAuthorityFixture();
    const response = await f.operatorRequest(at + path, init);
    expect(response.status, await response.clone().text()).toBe(404);
    expect(tracesInHome(f.home, [GONE])).toEqual([]);
  },
);

test('what starts work, invites people or publishes keeps nothing of a Project that is gone', async () => {
  const f = await projectAuthorityFixture();
  const localProjectId = crypto.randomUUID();
  const revision = (letter: string) => letter.repeat(40);
  for (const [path, body] of [
    ['/access/enable', { localProjectId }],
    [
      '/access/invitations',
      {
        scope: { ...f.scope, localProjectId, localProjectSlug: GONE },
        email: null,
        role: 'viewer',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    ],
    [
      '/operator-setup/preview',
      {
        id: crypto.randomUUID(),
        expectedProjectId: localProjectId,
        command: 'npm ci',
        inputPaths: ['package.json'],
      },
    ],
    ['/plugin-scaffold', { name: 'harbour-lamp' }],
    [
      '/plugin-publish',
      {
        remoteUrl: 'https://git.example/lamp.git',
        branch: 'main',
        message: 'x',
      },
    ],
    [
      '/reviews',
      {
        requestId: crypto.randomUUID(),
        mode: 'initial',
        target: {
          kind: 'git-range',
          projectSlug: GONE,
          baseRevision: revision('a'),
          headRevision: revision('b'),
        },
        implementerAgentSlug: 'scout',
        reviewers: [
          {
            reviewerId: 'one',
            executorAgentSlug: 'helper',
            lens: { id: 'correctness', instructions: 'Look closely.' },
          },
        ],
      },
    ],
  ] as const) {
    const response = await f.operatorRequest(at + path, json('POST', body));
    const answer = await response.text();
    expect(response.status, answer).toBeGreaterThanOrEqual(400);
    // Refused for the Project, not for the shape of what was sent.
    expect(answer, path).not.toMatch(/Validation failed|_rejected|invalid_/);
    expect(tracesInHome(f.home, [GONE, localProjectId]), path).toEqual([]);
  }
});

test('no request under the address of a missing Project leaves anything', async () => {
  const f = await projectAuthorityFixture();
  const routes = new Set(
    f.app.routes
      .filter(
        ({ method, path }) =>
          method !== 'ALL' && /^\/api\/projects\/:/.test(path),
      )
      // A stream stays open; it reads, and nothing else.
      .filter(({ path }) => !/\/(events|live)$/.test(path))
      .map(({ method, path }) => `${method} ${path}`),
  );
  expect(routes.size).toBeGreaterThan(150);
  const kept: string[] = [];
  let before = 0;
  for (const route of routes) {
    const [method, path] = route.split(' ') as [string, string];
    await f.operatorRequest(
      path
        .replace(/:(slug|projectSlug)/, GONE)
        .replace(/:\w+(\{[^}]*\})?\??/g, 'x1')
        .replaceAll('*', 'x'),
      method === 'GET' ? {} : json(method, {}),
    );
    const left = tracesInHome(f.home, [GONE]).length;
    if (left > before) kept.push(route);
    before = left;
  }
  expect(kept).toEqual([]);
});
