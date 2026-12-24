import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { expect, test } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { AutomationStore } from '../../../services/automation/automation-store.js';
import { DiscordGatewayConfigurationStore } from '../../../services/discord/discord-gateway-config-store.js';
import { ProposedChangeService } from '../../../services/projects/proposed-change-service.js';
import {
  PullRequestFeedbackStore,
  pullRequestFeedbackStorePath,
} from '../../../services/pull-requests/pull-request-feedback-store.js';
import { createSchedulerLedger } from '../../../services/scheduling/scheduler-ledger.js';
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
    (f) =>
      file(f, 'agents/scout/agent.json', JSON.stringify({ project: 'pier' })),
  ],
  [
    'a paused schedule that works in it',
    (f) => {
      const ledger = createSchedulerLedger({
        directory: join(f.home, 'scheduler'),
      });
      ledger.create({
        name: 'tides',
        prompt: 'Write the tide report',
        enabled: false,
        createdAt: '2026-12-01T09:00:00.000Z',
        target: {
          kind: 'dedicated',
          agent: 'scout',
          workspace: { kind: 'project', projectSlug: 'pier' },
        },
      } as never);
      return () => {
        ledger.remove('tides');
        ledger.close();
      };
    },
  ],
  [
    'a webhook',
    (f) =>
      file(
        f,
        'security/inbound-webhooks.json',
        JSON.stringify({
          schemaVersion: 1,
          tokens: [
            {
              id: 'pier',
              name: 'Pier',
              secret: 's'.repeat(40),
              starts: [{ agentId: 'scout', projectSlug: 'pier' }],
            },
          ],
        }),
      ),
  ],
  [
    'a rule',
    (f) =>
      file(
        f,
        'config/delegation-grants.json',
        JSON.stringify([{ grant: { projects: ['pier'] } }]),
      ),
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

test('a shared Project is attached under the suggested name when its own is in use', async () => {
  const f = await projectAuthorityFixture();
  file(f, 'workspaces/pier/notes.md', 'Of a deleted one');
  const repo = 'git.example/acme/pier';
  execFileSync('git', ['remote', 'add', 'origin', `https://${repo}.git`], {
    cwd: f.checkout,
    windowsHide: true,
  });
  const attach = (name: string, slug: string) =>
    f.operatorRequest('/api/projects/attach', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        slug,
        workingDirectory: f.checkout,
        identity: {
          schemaVersion: 1,
          id: 'prj_shared',
          repos: [{ kind: 'git', id: repo, canonicalRemote: repo }],
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      }),
    });
  const refused = await attach('Pier', 'pier');
  expect(refused.status).toBe(409);
  const { data } = await json(refused);
  expect(data).toEqual({ takenSlug: 'pier', suggestedSlug: 'pier-2' });

  const attached = await attach('Pier 2', data.suggestedSlug);
  expect(attached.status, await attached.clone().text()).toBe(201);
  // The page refuses an answer about another Project than the one it asked for.
  expect((await json(attached)).data).toMatchObject({
    outcome: 'created',
    identity: { id: 'prj_shared' },
    association: { localProjectSlug: 'pier-2' },
  });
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

test('one damaged Project doesn’t stop another one from being made', async () => {
  const f = await projectAuthorityFixture();
  file(f, 'projects/pier-9/project.json', '{"id"');
  const project = await made(f, { ...fromName, workingDirectory: f.checkout });
  expect(project.slug).toBe('pier');
});

test('changes and reviews that an earlier Station left keep the name used', async () => {
  const f = await projectAuthorityFixture();
  // Delete removes them now. A Station before that left them.
  await new ProposedChangeService(f.home).create({
    sessionId: 'session-1',
    projectId: 'pier',
    path: 'README.md',
    changeType: 'modify',
    contentKind: 'markdown',
    baseSnapshot: { content: 'old' },
    proposedSnapshot: { content: 'new' },
    sourceRuntime: 'claude',
    createdAt: '2026-12-01T00:00:00.000Z',
  });
  const reviews = new PullRequestFeedbackStore(
    pullRequestFeedbackStorePath(f.home),
  );
  reviews.writeHeadReview({
    prKey: 'github.com/example/ferry#1',
    headSha: 'a'.repeat(40),
    projectSlug: 'ferry',
    state: 'reviewed',
    requiredIds: [],
    findings: [],
    others: 0,
    startedAt: '2026-12-01T00:00:00.000Z',
    rerun: 0,
  });
  reviews.close();
  new DiscordGatewayConfigurationStore(f.home).write({
    schemaVersion: 1,
    identities: [
      {
        discordUserId: 'theo',
        stationIdentity: 'operator',
        projectFileProjects: ['harbor'],
      },
    ],
  });
  for (const [name, slug] of [
    ['Pier', 'pier'],
    ['Ferry', 'ferry'],
    ['Harbor', 'harbor'],
  ])
    expect(
      (
        await made(f, {
          name,
          slug,
          slugFromName: true,
          workingDirectory: f.checkout,
        })
      ).slug,
    ).toBe(`${slug}-2`);
});
