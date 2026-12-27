import { chmodSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import {
  principalToolServerCredentialBucket,
  TOOL_SERVER_OAUTH_CREDENTIAL_KEYS,
  ToolServerCredentialStore,
} from '@kontourai/station-shared/tool-server-credential-store';
import { expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { DiscordGatewayConfigurationStore } from '../../../services/discord/discord-gateway-config-store.js';
import { fillProjectStores } from '../../../services/projects/__tests__/helpers/fill-project-stores.js';
import {
  type DeletionNote,
  type DeletionStep,
  ProjectDeletionCleanup,
} from '../../../services/projects/project-deletion-cleanup.js';
import { ProjectLibraryUploads } from '../../../services/projects/project-library-uploads.js';
import {
  operatorAuthority,
  projectAuthorityFixture,
} from './helpers/project-authority-fixture.js';
import { tracesInHome } from './helpers/traces-in-home.js';

/**
 * Deletions that don't get to their end, with the steps Station really uses.
 * Two of them do nothing here: the fixture has stand-ins for notifications and
 * schedules, which have tests of their own.
 */

type Fixture = Awaited<ReturnType<typeof projectAuthorityFixture>>;
interface Inside {
  work: { steps: readonly DeletionStep[]; report: () => void };
  active: Map<string, DeletionNote>;
}
const OPERATOR = 'human:local:operator';

/** What ends the clean-up instead of its own end. */
function instead(run: (cleanup: Inside, id: string) => Promise<boolean>) {
  vi.spyOn(ProjectDeletionCleanup.prototype, 'finish').mockImplementation(
    function (this: ProjectDeletionCleanup, id) {
      return run(this as unknown as Inside, id);
    },
  );
}

const signIns = (home: string) =>
  new ToolServerCredentialStore(home, 'principal');
const bucket = (projectSlug: string) =>
  principalToolServerCredentialBucket('github', {
    kind: 'principal-project',
    principalId: OPERATOR,
    projectSlug,
  });

/** A change of the Project itself, as the member routes will hand it over. */
const invited = (projectId: string, word: string) => ({
  id: `invited-${word}`,
  projectId,
  at: '2026-12-25T10:00:00.000Z',
  texts: [{ field: 'invited', after: word }],
  author: { kind: 'person' as const, person: { id: OPERATOR, name: word } },
});

async function filled(f: Fixture, name: string, word: string) {
  const project = await f.projects.createProject({
    name,
    slug: name,
    workingDirectory: f.checkout,
  });
  const { id, slug } = project;
  const send = async (path: string, init: RequestInit = {}) => {
    const response = await f.operatorRequest(`/api/projects/${slug}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json' },
    });
    expect(response.ok, `${path}: ${await response.clone().text()}`).toBe(true);
    return (await json(response)).data;
  };
  const post = (path: string, body: unknown) =>
    send(path, { method: 'POST', body: JSON.stringify(body) });
  const { scope } = await f.membership.service.enable(
    slug,
    id,
    operatorAuthority,
  );
  await f.membership.service.invite(
    scope,
    {
      email: `${word}@example.test`,
      role: 'viewer',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    },
    operatorAuthority,
  );
  await post('/knowledge/upload', { filename: `${word}.md`, content: word });
  await send(`/library/uploads?path=${word}.md`, { method: 'PUT', body: word });
  const { roomId } = await post('/room/init', { expectedProjectId: id });
  const { actor } = await send('/room');
  await post('/room/messages', {
    expectedRoomId: roomId,
    expectedProjectId: id,
    expectedActorId: actor.id,
    intentId: crypto.randomUUID(),
    text: word,
  });
  await fillProjectStores(f.home, { id, slug }, word);
  f.store.recordedChangesStore().add('station-1', invited(id, word));
  await signIns(f.home).upsert(
    bucket(slug),
    TOOL_SERVER_OAUTH_CREDENTIAL_KEYS[0]!,
    word,
  );
  return { id, slug, route: `/api/projects/${slug}` };
}

const notes = (home: string) =>
  JSON.parse(
    readFileSync(join(home, 'config', 'project-deletions.json'), 'utf8'),
  );

/** Every step is in exactly one group, however many there are. */
const GROUPS = 6;
test.each(Array.from({ length: GROUPS }, (_, group) => group))(
  'after a stop behind any step, the next start leaves nothing of the Project (steps %i, and every sixth after it)',
  async (group) => {
    const f = await projectAuthorityFixture();
    let steps = group + 1;
    const words: string[] = [];
    for (let last = group; last < steps; last += GROUPS) {
      const word = `qx${last}zimtlaterne`;
      const { id, slug, route } = await filled(f, `xylopier-${last}`, word);
      words.push(word, id, slug);
      let work: Inside['work'] | undefined;
      instead(async (cleanup, deleted) => {
        work = cleanup.work;
        const note = cleanup.active.get(deleted)!;
        for (const step of work.steps.slice(0, last)) await step.run(note);
        // The process is gone, and with it everything it knew.
        cleanup.active.delete(deleted);
        return false;
      });
      const response = await f.operatorRequest(route, { method: 'DELETE' });
      expect(response.status).toBe(200);
      vi.restoreAllMocks();
      steps = work!.steps.length;
      expect(notes(f.home)).toMatchObject([{ id, removed: true }]);

      await new ProjectDeletionCleanup(f.home, work as never).finishAll();

      expect(notes(f.home), `stopped behind step ${last}`).toEqual([]);
    }
    expect(steps).toBeGreaterThan(15);
    // A creation request keeps its bare ID, so that no repeat makes it again.
    expect(
      tracesInHome(f.home, words).filter(
        (place) => !place.startsWith('project-creation-requests/'),
      ),
    ).toEqual([]);
  },
  60_000,
);

test('a deleted Project takes its own history along, and leaves that of its Tasks', async () => {
  const f = await projectAuthorityFixture();
  const word = 'qxzimtlaterne';
  const { id, route } = await filled(f, 'xylopier', word);
  const record = f.store.recordedChangesStore();
  const task = { id: 'task-1', createdAt: '2026-12-25T09:00:00.000Z' };
  record.finish(
    record.begin('station-1', [
      {
        projectId: id,
        task,
        texts: [{ field: 'title', after: 'Berth plan' }],
        author: { kind: 'person', person: { id: OPERATOR, name: 'Maya' } },
      },
    ]),
  );
  const history = record.chain({ task });
  expect(record.chain({ projectId: id })).toHaveLength(1);

  const response = await f.operatorRequest(route, { method: 'DELETE' });
  expect((await json(response)).data).toEqual({ cleaned: true });

  expect(record.chain({ projectId: id })).toEqual([]);
  expect(tracesInHome(f.home, [word])).toEqual([]);
  expect(record.chain({ task })).toEqual(history);
  expect(record.texts(history[0]!.id)).toEqual([
    { field: 'title', after: 'Berth plan' },
  ]);
  expect(record.names(history[0]!.id)).toEqual({ person: 'Maya' });
});

test('a later attempt leaves the sign-ins and the Discord access of a new Project with the same name', async () => {
  const f = await projectAuthorityFixture();
  const { route, slug } = await filled(f, 'xylopier', 'qxzimtlaterne');
  let steps: readonly DeletionStep[] = [];
  const finish = ProjectDeletionCleanup.prototype.finish;
  instead(async (cleanup, id) => {
    steps = cleanup.work.steps;
    cleanup.work.steps = steps.map((step) =>
      step.name === 'browser'
        ? { ...step, run: () => Promise.reject(new Error('Still running')) }
        : step,
    );
    vi.mocked(ProjectDeletionCleanup.prototype.finish).mockRestore();
    return finish.call(cleanup as unknown as ProjectDeletionCleanup, id);
  });
  const response = await f.operatorRequest(route, { method: 'DELETE' });
  expect((await json(response)).data).toEqual({ cleaned: false });
  expect(signIns(f.home).bucketIds()).toEqual([]);

  // An unfinished Delete keeps the name in use, except for bringing it back.
  await f.projects.createProject(
    { name: slug, slug, workingDirectory: f.checkout },
    undefined,
    'take-back',
  );
  await signIns(f.home).upsert(
    bucket(slug),
    TOOL_SERVER_OAUTH_CREDENTIAL_KEYS[0]!,
    'new',
  );
  const discord = new DiscordGatewayConfigurationStore(f.home);
  const identities = [
    {
      discordUserId: 'theo',
      stationIdentity: 'operator',
      projectFileProjects: [slug],
    },
  ];
  discord.write({ schemaVersion: 1, identities });

  await new ProjectDeletionCleanup(f.home, {
    steps,
    report: () => {},
  }).finishAll();

  expect(notes(f.home)).toEqual([]);
  expect(signIns(f.home).bucketIds()).toEqual([bucket(slug)]);
  expect(discord.read().identities).toEqual(identities);
});

test('Library files that were moved aside before a stop go, too', async () => {
  const f = await projectAuthorityFixture();
  const word = 'qxzimtlaterne';
  const { id, route } = await filled(f, 'xylopier', word);
  const library = join(f.home, 'project-library');
  vi.spyOn(
    ProjectLibraryUploads.prototype,
    'removeProject',
  ).mockImplementationOnce(async (projectId, deleteProject) => {
    renameSync(
      join(library, projectId),
      join(library, `.retiring-${projectId}-${crypto.randomUUID()}`),
    );
    await deleteProject();
    throw new Error('Station stopped');
  });
  await f.operatorRequest(route, { method: 'DELETE' });
  expect(notes(f.home)).toEqual([]);
  expect(readdirSync(library).filter((name) => name.includes(id))).toEqual([]);
  expect(tracesInHome(library, [word])).toEqual([]);
});

test.skipIf(process.platform === 'win32')(
  'says that something is left while the Library files can’t be removed, and removes them later',
  async () => {
    const f = await projectAuthorityFixture();
    const word = 'qxzimtlaterne';
    const { id, route } = await filled(f, 'xylopier', word);
    const put = await f.operatorRequest(
      `${route}/library/uploads?path=notes/${word}.md`,
      { method: 'PUT', body: word },
    );
    expect(put.status).toBe(201);
    const library = join(f.home, 'project-library');
    chmodSync(join(library, id, 'notes'), 0o500);
    let work: Inside['work'] | undefined;
    const finish = ProjectDeletionCleanup.prototype.finish;
    instead(async (cleanup, deleted) => {
      work = cleanup.work;
      vi.mocked(ProjectDeletionCleanup.prototype.finish).mockRestore();
      return finish.call(cleanup as unknown as ProjectDeletionCleanup, deleted);
    });

    const response = await f.operatorRequest(route, { method: 'DELETE' });

    expect((await json(response)).data).toEqual({ cleaned: false });
    const [left] = readdirSync(library).filter((name) =>
      name.startsWith('.deleted-'),
    );
    chmodSync(join(library, left!, 'notes'), 0o700);
    await new ProjectDeletionCleanup(f.home, work as never).finishAll();
    expect(notes(f.home)).toEqual([]);
    expect(tracesInHome(library, [word])).toEqual([]);
  },
);
