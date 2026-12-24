import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { expect, test } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { AutomationStore } from '../../../services/automation/automation-store.js';
import { projectAuthorityFixture } from './helpers/project-authority-fixture.js';

/** A new Project with the name of a deleted one starts empty. */

type Fixture = Awaited<ReturnType<typeof projectAuthorityFixture>>;

const create = (f: Fixture, body: object) =>
  f.operatorRequest('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
async function made(f: Fixture, body: object): Promise<ProjectConfig> {
  const response = await create(f, body);
  expect(response.status, await response.clone().text()).toBe(201);
  return (await json(response)).data;
}
const fromName = { name: 'Pier', slug: 'pier', slugFromName: true };

function file(f: Fixture, path: string, text: string) {
  const at = join(f.home, path);
  mkdirSync(dirname(at), { recursive: true });
  writeFileSync(at, text);
  return () => rmSync(at);
}

function chatEvent(
  f: Fixture,
  method: 'session.started' | 'session.configured',
  projectSlug?: string,
) {
  f.events.appendEvent({
    eventId: method,
    provider: 'codex',
    threadId: 'chat-1',
    sessionId: 'chat-1',
    createdAt: '2026-12-01T10:00:00.000Z',
    method,
    metadata: projectSlug ? { projectSlug } : {},
  } as never);
}

/** What stays, how it gets there, and how the last of it goes. */
const STAYS: [
  string,
  (f: Fixture) => Promise<(() => unknown) | undefined> | (() => unknown),
][] = [
  [
    'a Task',
    async (f) => {
      await f.graph.createTask({
        projectId: 'pier',
        title: 'Paint the railing',
      });
      // A Task can't be deleted yet.
      return undefined;
    },
  ],
  [
    'a chat',
    (f) => {
      chatEvent(f, 'session.started', 'pier');
      return () => f.events.deleteThread('chat-1');
    },
  ],
  [
    'a chat that began outside a Project and was brought into it later',
    (f) => {
      chatEvent(f, 'session.started');
      chatEvent(f, 'session.configured', 'pier');
      return () => f.events.deleteThread('chat-1');
    },
  ],
  [
    'a chat of an earlier import',
    (f) =>
      file(
        f,
        'agents/scout/memory/conversations/c1.json',
        JSON.stringify({ id: 'c1', metadata: { projectSlug: 'pier' } }),
      ),
  ],
  [
    'an automation',
    async (f) => {
      const store = new AutomationStore(f.home);
      const { source } = await store.createSource({
        kind: 'github-poll',
        name: 'pier',
        repository: 'example/pier',
        grants: [
          { projectId: 'pier', agentId: 'scout', actions: ['dispatch-task'] },
        ],
      });
      return () => store.deleteSource({ id: source.id });
    },
  ],
  [
    'an agent',
    (f) => {
      f.agents.push({ slug: 'scout', project: 'pier' });
      return () => f.agents.pop();
    },
  ],
  [
    'a file in the work folder',
    (f) => file(f, 'workspaces/pier/notes.md', 'Only here'),
  ],
];

test.each(STAYS)(
  '%s of a deleted Project doesn’t belong to a new one with its name',
  async (_, keep) => {
    const f = await projectAuthorityFixture();
    const first = await made(f, { ...fromName, workingDirectory: f.checkout });
    expect(first.slug).toBe('pier');
    const removeLast = await keep(f);
    const deleted = await f.operatorRequest('/api/projects/pier', {
      method: 'DELETE',
    });
    expect(deleted.status).toBe(200);

    // The name stays; only the short name is another one.
    const second = await made(f, { ...fromName, workingDirectory: f.checkout });
    expect(second).toMatchObject({ name: 'Pier', slug: 'pier-2' });
    expect(f.graph.listTasks(second.slug)).toEqual([]);

    // Somebody who asks for exactly this short name hears that it is used.
    const refused = await create(f, {
      name: 'Pier',
      slug: 'PIER',
      workingDirectory: f.checkout,
    });
    expect(refused.status).toBe(409);
    expect(await json(refused)).toEqual({
      success: false,
      error: 'The short name “PIER” is already used. “PIER-3” is free.',
      data: { takenSlug: 'PIER', suggestedSlug: 'PIER-3' },
    });

    if (!removeLast) return;
    await removeLast();
    const third = await made(f, {
      name: 'Pier',
      slug: 'pier',
      workingDirectory: f.checkout,
    });
    expect(third.slug).toBe('pier');
  },
);

test('a Project that is there is still named as before', async () => {
  const f = await projectAuthorityFixture();
  await made(f, { ...fromName, workingDirectory: f.checkout });
  const again = await create(f, { ...fromName, workingDirectory: f.checkout });
  expect(again.status).toBe(409);
  expect((await json(again)).error).toBe(
    "A project called 'Pier' already exists.",
  );
});

test('two people make “Pier” at the same moment', async () => {
  const f = await projectAuthorityFixture();
  file(f, 'workspaces/pier/notes.md', 'Of a deleted one');
  // In the app the name counts: the second hears that it is taken, and gets
  // a free one offered.
  const both = await Promise.all([
    create(f, { ...fromName, workingDirectory: f.checkout }),
    create(f, { ...fromName, workingDirectory: f.checkout }),
  ]);
  expect(both.map(({ status }) => status)).toEqual([201, 409]);
  expect((await json(both[0]!)).data.slug).toBe('pier-2');
  expect(await json(both[1]!)).toEqual({
    success: false,
    error: "A project called 'Pier' already exists.",
    data: { takenSlug: 'pier', suggestedSlug: 'pier-3' },
  });
  // Without a short name, a request takes the next one, as before.
  const more = await Promise.all(
    [1, 2].map(() => made(f, { name: 'Pier', workingDirectory: f.checkout })),
  );
  expect(more.map(({ slug }) => slug)).toEqual(['pier-3', 'pier-4']);
});
