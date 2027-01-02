import { DatabaseSync } from 'node:sqlite';
import { CLIENT_ORIGIN_HEADER } from '@kontourai/station-contracts/client-origin';
import type { TaskHistory } from '@kontourai/station-contracts/task-graph';
import { beforeEach, expect, test } from 'vitest';
import { PROJECT_TASK_ROOM_REVISION_PUBLICATION_MIGRATION } from '../../../domain/migrations/008-project-task-room-revision-publication.js';
import { RECORDED_CHANGES_MIGRATION } from '../../../domain/migrations/035-recorded-changes.js';
import { personInStationClientRequest } from '../../../security/person-authorship.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import {
  createSqliteRecordedChangesStore,
  type RecordedChangesStore,
} from '../../../services/orchestration/recorded-changes-store.js';
import type { ChangeAuthor } from '../../../services/projects/task-change-author.js';
import { createTaskHistoryRoutes } from '../task-history.js';

/** `ALL` in TaskHistorySection.tsx. */
const ALL = 500;

const task = {
  id: 'task-1',
  projectId: 'harbor',
  title: 'Berths',
  createdAt: '2026-12-25T08:00:00.000Z',
};
const maya: ChangeAuthor = {
  kind: 'person',
  person: { id: 'human:tailscale-serve:maya@example.test', name: 'Maya' },
};
const scout: ChangeAuthor = {
  kind: 'agent',
  agent: 'scout',
  sessionId: 'session-1',
  owner: maya.kind === 'person' ? maya.person : undefined,
  actingFor: maya.kind === 'person' ? maya.person : undefined,
};

const TASKS = [
  task,
  { ...task, id: 'task-open', title: 'Regatta' },
  { ...task, id: 'task-private', title: 'Prize money' },
];

let store: RecordedChangesStore;
let may: { read: boolean; edit: boolean; plan: boolean };
let reader: string;
/** Unset: Station's own rule decides from the request. */
let person: boolean | undefined;
const change = (
  author: ChangeAuthor,
  texts: { field: string; before?: string; after?: string }[],
  status?: { before?: string; after: string },
) =>
  store.finish(
    store.begin('station-1', [
      {
        projectId: 'harbor',
        task,
        texts,
        author,
        ...(status ? { status } : {}),
      },
    ]),
  );
const app = () =>
  createTaskHistoryRoutes({
    graph: {
      readTask: (id) =>
        (TASKS.find((known) => known.id === id) ?? null) as never,
      listTaskWorkChats: () => [{ conversationId: 'chat-open', revision: 1 }],
      listKeptDeclaredPullRequests: () =>
        [482, 7].map((ref) => ({
          host: 'github.com',
          repository: { owner: 'harbor', name: 'plan' },
          ref: String(ref),
          provenance: { sessionId: ref === 7 ? 'private' : 'open' },
        })) as never,
    },
    chatTitle: () => 'Moorings',
    canReadSession: (_request, sessionId) => sessionId !== 'private',
    canReadPlan: async () => may.plan,
    store,
    access: {
      isCurrent: () => true,
      authorityForRequest: async () =>
        ({
          canReadTask: ({ id }: { id: string }) =>
            may.read && id !== 'task-private',
          canMutateTask: () => may.edit,
        }) as never,
    },
    readerId: () => reader,
    operatorId: 'human:local:operator',
    authorOf: () => ({ kind: 'person', person: { id: reader } }),
    isPersonInClient: (request) =>
      person ?? personInStationClientRequest(request),
  });
const read = async (query = '') => {
  const response = await app().request(
    `/task-1/history?taskCreatedAt=${encodeURIComponent(task.createdAt)}${query}`,
  );
  return {
    status: response.status,
    text: await response.clone().text(),
    data: ((await response.json()) as { data?: TaskHistory }).data,
  };
};
const removeTexts = (id: string) =>
  app().request(`/task-1/history/${id}/remove-texts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ taskCreatedAt: task.createdAt }),
  });

beforeEach(() => {
  const db = new DatabaseSync(':memory:');
  db.exec(RECORDED_CHANGES_MIGRATION);
  db.exec(PROJECT_TASK_ROOM_REVISION_PUBLICATION_MIGRATION);
  store = createSqliteRecordedChangesStore(db);
  may = { read: true, edit: true, plan: true };
  reader = 'human:local:operator';
  person = true;
  change(maya, [{ field: 'created' }, { field: 'title', after: 'Boats' }], {
    after: 'todo',
  });
  change(scout, [{ field: 'title', before: 'Boats', after: 'Berths' }]);
});

test('tells who did what, newest first, without a number or a sign-in', async () => {
  const { data, text } = await read();
  expect(data).toMatchObject({
    total: 2,
    complete: true,
    entries: [
      { by: { kind: 'agent', id: 'scout', for: { name: 'Maya' } } },
      { by: { kind: 'person', name: 'Maya' }, status: { after: 'todo' } },
    ],
    states: [{ status: { after: 'todo' } }],
  });
  expect(text).not.toMatch(/tailscale|maya@/);
  expect(text).not.toContain(
    store.person('human:tailscale-serve:maya@example.test'),
  );
  expect(text).not.toContain('session-1');
});

test('says that something was linked, and names only what this reader may open', async () => {
  change(maya, [
    { field: 'chat', after: 'conversation-secret' },
    { field: 'given_to_agent', after: 'session-secret' },
    { field: 'parent', before: '{"taskId":"task-secret"}' },
    { field: 'link', after: 'spawned_session session-secret' },
    { field: 'kept_pull_request', after: 'github.com/harbor/plan#482' },
    { field: 'kept_pull_request', after: 'github.com/harbor/plan#7' },
    { field: 'something_new', after: 'nobody decided on this yet' },
  ]);
  const { data, text } = await read();
  expect(text).not.toMatch(/secret|nobody decided|plan#7/);
  expect(data?.entries[0]?.texts).toEqual([
    { field: 'chat', link: 'added' },
    { field: 'given_to_agent', link: 'added' },
    { field: 'parent', link: 'taken_off' },
    { field: 'link', link: 'added' },
    { field: 'kept_pull_request', after: 'github.com/harbor/plan#482' },
    { field: 'kept_pull_request', link: 'added' },
    { field: 'something_new', link: 'added' },
  ]);
});

test('calls the reader "you"', async () => {
  reader = 'human:tailscale-serve:maya@example.test';
  expect((await read()).data?.entries[1]?.by).toEqual({
    kind: 'person',
    name: 'Maya',
    you: true,
  });
});

test('goes on where the last page ended', async () => {
  const first = await read('&limit=1');
  expect(first.data?.entries).toHaveLength(1);
  const second = await read(`&limit=1&before=${first.data?.before}`);
  expect(second.data?.entries[0]?.by.kind).toBe('person');
  expect(second.data?.before).toBeUndefined();
});

test('takes what the page asks for, and stays small enough to read', async () => {
  for (let i = 0; i < 120; i += 1)
    change(maya, [
      { field: 'description', after: `${i} ${'x'.repeat(12_000)}` },
    ]);
  const { status, text, data } = await read(`&limit=${ALL}`);
  expect(status).toBe(200);
  expect(Buffer.byteLength(text)).toBeLessThan(2 * 1024 * 1024);
  expect(data!.entries.length).toBeGreaterThan(50);
  expect(data!.total).toBe(122);
  const rest = await read(`&limit=${ALL}&before=${data!.before}`);
  expect(data!.entries.length + rest.data!.entries.length).toBe(122);
});

test('whoever may not read the Task gets nothing, and it looks like no Task', async () => {
  may.read = false;
  const { status, text } = await read();
  expect(status).toBe(404);
  expect(text).not.toContain('Maya');
});

test('removing a text takes the right to edit, and leaves the line', async () => {
  const id = (await read()).data!.entries[0]!.id;
  may.edit = false;
  expect((await removeTexts(id)).status).toBe(404);
  expect((await read()).text).toContain('Boats');
  may.edit = true;
  expect((await removeTexts(id)).status).toBe(200);
  const after = await read();
  expect(after.text).not.toContain('Boats');
  expect(after.data?.total).toBe(2);
  expect(after.data?.entries[0]).toMatchObject({
    texts: [{ field: 'title', removed: true }],
    textsRemovedBy: { kind: 'person', you: true },
  });
  expect((await removeTexts('unknown')).status).toBe(404);
});

test('shows the changed Plan only to somebody who may read the Plan', async () => {
  store.planChanged('station-1', {
    projectId: 'harbor',
    task,
    author: maya,
    before: 'By length',
    after: 'By draught',
  });
  expect((await read()).data?.entries[0]?.texts).toEqual([
    { field: 'plan', before: 'By length', after: 'By draught' },
  ]);
  may.plan = false;
  const { data, text } = await read();
  expect(data?.entries[0]?.texts).toEqual([{ field: 'plan', link: 'added' }]);
  expect(text).not.toMatch(/length|draught/);
  // Nobody removes what they cannot see, though they may edit the Task.
  const [{ id }] = store.chain({ task }).slice(-1);
  expect((await removeTexts(id)).status).toBe(404);
  expect(store.texts(id)).toMatchObject([{ after: 'By draught' }]);
  may.plan = true;
  expect((await removeTexts(id)).status).toBe(200);
  expect(store.texts(id)).toEqual([{ field: 'plan', removed: true }]);
});

test('an agent that may edit the Task cannot remove a text, and is not offered it', async () => {
  const before = await read();
  expect(before.data?.canRemoveTexts).toBe(true);
  person = false;
  expect((await read()).data?.canRemoveTexts).toBe(false);
  const refused = await removeTexts(before.data!.entries[0]!.id);
  expect(refused.status).toBe(403);
  expect((await read()).data?.entries).toEqual(before.data?.entries);
});

test("by Station's own rule, the same sign-in removes a text in the window and not as an agent", async () => {
  person = undefined;
  const { id } = (await read()).data!.entries[0]!;
  const remove = async (headers: Record<string, string>) => {
    const request = new Request(
      `http://station.test/task-1/history/${id}/remove-texts`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ taskCreatedAt: task.createdAt }),
      },
    );
    setRuntimeAuthenticatedRequestPrincipal(request, {
      kind: 'credential',
      credential: 'operator',
      authority: 'operator-credential',
      source: 'bearer',
    });
    return (await app().request(request)).status;
  };
  const web = { [CLIENT_ORIGIN_HEADER]: '1;web;9.9.9+abcdef0' };
  expect(
    await remove({ ...web, 'x-station-control-origin': 'agent-tool' }),
  ).toBe(403);
  expect(await remove({ [CLIENT_ORIGIN_HEADER]: '1;cli;9.9.9+abcdef0' })).toBe(
    403,
  );
  expect((await read()).text).toContain('Boats');
  expect(await remove(web)).toBe(200);
  expect((await read()).text).not.toContain('Boats');
});

test('names a linked chat or Task only to a reader who may open it', async () => {
  const parent = (id: string) =>
    JSON.stringify({ taskId: id, taskCreatedAt: task.createdAt });
  change(maya, [
    { field: 'chat', after: 'chat-open' },
    { field: 'chat', after: 'chat-private' },
    { field: 'parent', after: parent('task-open') },
    { field: 'parent', before: parent('task-private') },
    { field: 'parent', after: parent('task-gone') },
    { field: 'parent', after: 'not an identity' },
  ]);
  const { data, text } = await read();
  expect(data?.entries[0]?.texts).toEqual([
    {
      field: 'chat',
      link: 'added',
      opens: { kind: 'chat', conversationId: 'chat-open', title: 'Moorings' },
    },
    { field: 'chat', link: 'added' },
    {
      field: 'parent',
      link: 'added',
      opens: { kind: 'task', taskId: 'task-open', title: 'Regatta' },
    },
    { field: 'parent', link: 'taken_off' },
    { field: 'parent', link: 'added' },
    { field: 'parent', link: 'added' },
  ]);
  expect(text).not.toMatch(/chat-private|task-private|task-gone|Prize/);
});
