import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { ProjectDeletionPreview } from '@kontourai/station-contracts/project-lifecycle';
import {
  principalToolServerCredentialBucket,
  TOOL_SERVER_OAUTH_CREDENTIAL_KEYS,
  ToolServerCredentialStore,
} from '@kontourai/station-shared/tool-server-credential-store';
import { expect, test } from 'vitest';
import {
  browserProfileDir,
  browserProfileFor,
  browserProjectProfilesDir,
} from '../../../services/browser/browser-session-registry.js';
import {
  fillProjectStores,
  writeSharedRecords,
} from '../../../services/projects/__tests__/helpers/fill-project-stores.js';
import { deletionPlaces } from '../../../services/projects/__tests__/helpers/project-deletion-places.js';
import { ProjectMemoryStore } from '../../../services/projects/project-memory-store.js';
import {
  operatorAuthority,
  projectAuthorityFixture,
} from './helpers/project-authority-fixture.js';
import { tracesInHome } from './helpers/traces-in-home.js';

test('Delete counts Tasks by slug and ID, keeps them and removes only the selected Library', async () => {
  const f = await projectAuthorityFixture();
  const route = `/api/projects/${f.project.slug}`;
  const other = await f.projects.createProject({
    name: 'Review Project copy',
    slug: `${f.project.slug}-copy`,
  });
  const tasks = [];
  for (const projectId of [f.project.slug, f.project.id, other.slug]) {
    tasks.push(
      await f.graph.createTask({ projectId, title: 'Keep this Task' }),
    );
  }
  const otherRoute = `/api/projects/${other.slug}`;
  const otherUpload = await f.operatorRequest(
    `${otherRoute}/library/uploads?path=keep.md`,
    { method: 'PUT', body: '# Other notes' },
  );
  expect(otherUpload.status).toBe(201);
  const upload = await f.operatorRequest(
    `${route}/library/uploads?path=keep.md`,
    { method: 'PUT', body: '# Notes' },
  );
  expect(upload.status, await upload.clone().text()).toBe(201);
  const folder = join(f.home, 'project-library', f.project.id);
  expect(existsSync(folder)).toBe(true);
  const preview = await f.operatorRequest(`${route}/deletion-preview`);
  expect(preview.status).toBe(200);
  expect(await preview.json()).toMatchObject({
    data: { removes: { libraryFiles: 1 }, keeps: { tasks: 2 } },
  });
  // A Task names that ID, so only bringing a Project back may take it.
  const collision = await f.projects.createProject(
    { name: 'Different Project', slug: f.project.id },
    undefined,
    'take-back',
  );
  const unrelated = await f.operatorRequest(
    `/api/projects/${collision.slug}/deletion-preview`,
  );
  expect(unrelated.status).toBe(200);
  expect(await unrelated.json()).toMatchObject({
    data: { keeps: { tasks: 0 } },
  });
  const deleted = await f.operatorRequest(route, { method: 'DELETE' });
  expect(deleted.status, await deleted.clone().text()).toBe(200);
  expect(existsSync(folder)).toBe(false);
  for (const task of tasks) expect(f.graph.readTask(task.id)).toEqual(task);
  const remaining = await f.operatorRequest(`${otherRoute}/deletion-preview`);
  expect(remaining.status).toBe(200);
  expect(await remaining.json()).toMatchObject({
    data: { removes: { libraryFiles: 1 }, keeps: { tasks: 1 } },
  });
});

/** Every file and folder under `root`, so a removal nobody planned for shows up. */
function everything(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true }).map(
    (entry) => relative(root, join(entry.parentPath, entry.name)),
  );
}

test('the question before Delete names everything that Delete takes away', async () => {
  const f = await projectAuthorityFixture();
  const { slug, id } = f.project;
  const route = `/api/projects/${slug}`;
  const folder = join(f.home, 'projects', slug);
  const json = (body: unknown) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const send = async (path: string, init: RequestInit, status = 201) => {
    const response = await f.operatorRequest(path, init);
    expect(response.status, await response.clone().text()).toBe(status);
    return response;
  };

  const chosen = join(f.home, 'chosen-folder');
  await send(
    `${route}/knowledge/namespaces`,
    json({
      id: 'field',
      label: 'Field notes',
      behavior: 'rag',
      storageDir: chosen,
    }),
  );
  for (const [at, filename] of [
    ['knowledge', 'opening.md'],
    ['knowledge', 'refunds.md'],
    ['knowledge/ns/rules', 'project-rules.md'],
    ['knowledge/ns/field', 'stays.md'],
  ])
    await send(
      `${route}/${at}/upload`,
      json({ filename, content: `Words of ${filename}` }),
    );
  await new ProjectMemoryStore(f.home).createNote(
    slug,
    { title: 'Launch', body: 'Moved to 14 March.' },
    { kind: 'person', label: 'Operator' },
  );
  await send(`${route}/library/uploads?path=keep.md`, {
    method: 'PUT',
    body: '# Notes',
  });
  await send(
    `${route}/layouts`,
    json({ slug: 'main', name: 'Main', type: 'chat' }),
  );
  for (const path of [
    'walkthroughs/9868ad69-8b8b-4e1c-94bf-226fed473f89',
    // Where an earlier Station put the recording of a Task.
    `walkthroughs/.task-clips/${'a'.repeat(64)}/1f0a6d0e-5a57-4d7a-9a35-0f0d9a1f7c11`,
    'skills/check-the-tide',
    'plugin-data/tide-table',
    'knowledge-store/records',
    // Something this version of Station has never heard of.
    'a-new-kind-of-content',
  ])
    mkdirSync(join(folder, path), { recursive: true });
  const root = (name: string, storeRoot: string) => ({
    id: `root:${name}`,
    scope: { kind: 'project' as const, projectSlug: slug },
    projectId: id,
    adapterId: 'kit-default-store',
    storeRoot,
    displayName: name,
    createdAt: '2026-12-01T00:00:00.000Z',
  });
  const kept = join(f.home, 'knowledge', 'projects', id, 'store');
  mkdirSync(kept, { recursive: true });
  await f.storage.saveKnowledgeStoreRoot(
    root('Old library', join(folder, 'knowledge-store')),
  );
  await f.storage.saveKnowledgeStoreRoot(root('Pier library', kept));

  // Two people used the Browser here, and somebody in another Project.
  for (const [project, actor] of [
    [id, { kind: 'operator' }],
    [id, { kind: 'project-admin', principalId: 'human:deployment:admin' }],
    ['other-project', { kind: 'operator' }],
  ] as const) {
    const profile = browserProfileDir(
      f.home,
      browserProfileFor(project, actor)!.profileRef,
    );
    mkdirSync(join(profile, 'Default'), { recursive: true });
    writeFileSync(join(profile, 'Default', 'Cookies'), 'logged in');
  }

  const response = await send(`${route}/deletion-preview`, {}, 200);
  const { data } = (await response.json()) as { data: ProjectDeletionPreview };
  const { removes, keeps, channels } = data;
  expect(channels).toEqual({
    messages: 0,
    byOtherPeople: 0,
    agentChats: 0,
    copies: [],
    losingAccess: f.people.length,
  });
  expect(removes).toEqual({
    layouts: 1,
    knowledgeDocuments: 3,
    memoryNotes: 1,
    recordings: 1,
    skills: 1,
    appData: 1,
    knowledgeLibraries: 1,
    libraryFiles: 1,
    browserData: true,
    terminalHistory: false,
    schedules: 0,
    otherFiles: 1,
    workRecords: false,
  });
  expect(keeps).toMatchObject({
    automations: null,
    knowledgeLibraries: ['Pier library'],
  });

  const before = everything(f.home);
  await send(route, { method: 'DELETE' }, 200);
  const after = new Set(everything(f.home));
  // Where a removed path may be, and the count that speaks for it. A path
  // that is in none of these places went without being named.
  const spokenFor = [
    [join('projects', slug), 'the entries counted above'],
    [join('project-library', id), 'libraryFiles'],
    [join('vectordb', `project-${slug}`), 'knowledgeDocuments'],
    [relative(f.home, browserProjectProfilesDir(f.home, id)), 'browserData'],
  ];
  const unnamed = before.filter(
    (path) =>
      !after.has(path) && !spokenFor.some(([place]) => path.startsWith(place)),
  );
  expect(unnamed).toEqual([]);
  expect(existsSync(folder)).toBe(false);
  expect(readdirSync(join(f.home, 'vectordb'))).toEqual([]);
  expect(existsSync(join(chosen, 'files', 'stays.md'))).toBe(true);
  expect(existsSync(kept)).toBe(true);
  // The Task stays, and so does its recording.
  expect(readdirSync(join(f.home, 'task-recordings', 'a'.repeat(64)))).toEqual([
    '1f0a6d0e-5a57-4d7a-9a35-0f0d9a1f7c11',
  ]);
  expect(existsSync(browserProjectProfilesDir(f.home, id))).toBe(false);
  expect(existsSync(browserProjectProfilesDir(f.home, 'other-project'))).toBe(
    true,
  );
});

/**
 * Places that may still name a deleted Project or hold its words. Anything
 * else is a place Delete was never told about. The question before Delete
 * names what is kept on purpose.
 */
const KEPT_ON_PURPOSE = [
  // Its Tasks and chats.
  /^task-graph\.json(\.previous)?$/,
  /^orchestration\.sqlite#/,
  // Its knowledge libraries, and where they are registered.
  /^knowledge\/projects\//,
  /^config\/knowledge-store-roots\.json(\.previous)?$/,
  // Its bare ID, so that a late repeat of the request can't make it again.
  /^project-creation-requests\//,
];
test('after Delete nothing else in the home still knows the Project', async () => {
  const f = await projectAuthorityFixture();
  const word = 'qxzimtlaterne';
  const { id } = f.project;
  const slug = f.project.slug;
  const route = `/api/projects/${slug}`;
  const json = (body: unknown, method = 'POST') => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const send = async <T>(
    path: string,
    init: RequestInit,
    as: typeof f.operatorRequest = f.operatorRequest,
  ) => {
    const response = await as(path, init);
    expect(
      response.ok,
      `${path}: ${response.status} ${await response.clone().text()}`,
    ).toBe(true);
    return (await response.json()) as { data: T };
  };
  await send(
    `${route}/knowledge/upload`,
    json({ filename: `${word}.md`, content: `${word} opens at six` }),
  );
  await new ProjectMemoryStore(f.home).createNote(
    slug,
    { title: word, body: word },
    { kind: 'person', label: 'Operator' },
  );
  await send(`${route}/library/uploads?path=${word}.md`, {
    method: 'PUT',
    body: word,
  });
  await f.graph.createTask({ projectId: id, title: `${word} repair` });
  await f.membership.service.invite(
    f.scope,
    {
      email: `${word}@example.test`,
      role: 'viewer',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    },
    operatorAuthority,
  );

  const [member] = f.people;
  const asMember: typeof f.operatorRequest = (path, init) =>
    f.request(member!, path, init);
  const { data: room } = await send<{ roomId: string }>(
    `${route}/room/init`,
    json({ expectedProjectId: id }),
  );
  for (const as of [f.operatorRequest, asMember]) {
    const { data } = await send<{ actor: { id: string } }>(
      `${route}/room`,
      {},
      as,
    );
    await send(
      `${route}/room/messages`,
      json({
        expectedRoomId: room.roomId,
        expectedProjectId: id,
        expectedActorId: data.actor.id,
        intentId: crypto.randomUUID(),
        text: `${word} is cracked`,
      }),
      as,
    );
  }
  // A file the owner added in a channel and never sent. They wrote nothing
  // there, and nobody lists the owner among the members.
  const { data: owner } = await send<{ actor: { id: string } }>(
    `${route}/room`,
    {},
  );
  const { data: made } = await send<{ channelId: string }>(
    `${route}/channels`,
    json({
      expectedProjectId: id,
      expectedActorId: owner.actor.id,
      name: 'lanterns',
    }),
  );
  const there = `${route}/channels/${made.channelId}`;
  const { data: channel } = await send<{ actor: { id: string } }>(there, {});
  await send(
    `${there}/attachments`,
    json({
      expectedRoomId: made.channelId,
      expectedProjectId: id,
      expectedActorId: channel.actor.id,
      attachments: [
        {
          kind: 'file',
          name: `${word}-unsent.txt`,
          mimeType: 'text/plain',
          size: word.length,
          dataUrl: `data:text/plain;base64,${Buffer.from(word).toString('base64')}`,
        },
      ],
    }),
  );
  const preview = await send<ProjectDeletionPreview>(
    `${route}/deletion-preview`,
    {},
  );
  expect(preview.data.channels).toMatchObject({
    messages: 2,
    byOtherPeople: 1,
    losingAccess: f.people.length,
  });
  await fillProjectStores(f.home, { id, slug }, word);
  writeSharedRecords(f.home, [{ id, slug }]);
  await send(
    `${route}/layouts`,
    json({ slug: 'main', name: word, type: 'chat' }),
  );
  for (const path of ['walkthroughs/recording', 'skills/check-the-tide']) {
    const at = join(f.home, 'projects', slug, path);
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, 'note.md'), word);
  }
  // A person signed in to a tool, for this Project only.
  const signIns = new ToolServerCredentialStore(f.home, 'principal');
  await signIns.upsert(
    principalToolServerCredentialBucket('github', {
      kind: 'principal-project',
      principalId: member!.principal.id,
      projectSlug: slug,
    }),
    TOOL_SERVER_OAUTH_CREDENTIAL_KEYS[0]!,
    word,
  );
  const words = [word, id, slug];
  // The search does see these places while the Project is there.
  const before = tracesInHome(f.home, words);
  for (const place of [
    ...deletionPlaces({ id, slug }),
    `vectordb/project-${slug}/vectors.json`,
    'security/tool-server-principal-credentials.json',
  ])
    expect(
      before.some((found) => found.startsWith(place)),
      place,
    ).toBe(true);

  await send(route, { method: 'DELETE' });

  const unexplained = tracesInHome(f.home, words).filter(
    (place) => !KEPT_ON_PURPOSE.some((known) => known.test(place)),
  );
  expect(unexplained).toEqual([]);
});
