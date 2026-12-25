import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { createProjectMembershipRoutes } from '../../../routes/projects/project-membership-routes.js';
import {
  ProjectManifestStore,
  projectManifestPath,
} from '../project-manifest-store.js';
import {
  type ProjectMembershipAuthority,
  ProjectMembershipService,
} from '../project-membership-service.js';
import {
  ProjectMembershipRefusal,
  ProjectMembershipStore,
} from '../project-membership-store.js';
import { guardProjectResponse } from '../project-response-guard.js';
import { createProjectRoomRuntime } from '../project-room-store.js';
import { ProjectService } from '../project-service.js';

const owner = humanPrincipal('deployment', 'owner', 'Owner');
const invitee = humanPrincipal('deployment', 'invitee', 'Invitee');
const roots: string[] = [];
const tempDir = trackTempDirs();
const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
async function harness() {
  const home = mkdtempSync(join(tmpdir(), 'station-project-membership-'));
  roots.push(home);
  const storage = new FileStorageAdapter(home);
  const manifests = new ProjectManifestStore(home, storage);
  const projects = new ProjectService(storage, manifests);
  const project = await projects.createProject({
    name: 'Example',
    slug: 'example',
  });
  const db = new DatabaseSync(join(home, 'access.sqlite'));
  databases.push(db);
  const store = new ProjectMembershipStore(db, 'station-one');
  const service = new ProjectMembershipService(
    'station-one',
    storage,
    manifests,
    store,
  );
  let actor = owner;
  let operator = true;
  const access: ProjectMembershipAuthority = {
    current: vi.fn(async () => ({
      principal: actor,
      verifiedEmails: actor.id === invitee.id ? ['invitee@example.test'] : [],
    })),
    operator: vi.fn(async () => {
      if (!operator) throw new ProjectMembershipRefusal('forbidden');
    }),
  };
  const app = new Hono();
  app.route(
    '/api/projects',
    createProjectMembershipRoutes(service, () => access),
  );
  return {
    home,
    db,
    storage,
    projects,
    project,
    store,
    service,
    access,
    app,
    setActor: (value: typeof owner, isOperator = false) => {
      actor = value;
      operator = isOperator;
    },
  };
}
const invitation = () => ({
  email: 'invitee@example.test',
  role: 'viewer' as const,
  expiresAt: new Date(Date.now() + 3600_000).toISOString(),
});
const post = (app: Hono, path: string, body: unknown) =>
  app.request(`/api/projects/example/access${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('Project membership through revision and administration routes', () => {
  test('notifies subscribers after committed membership changes and stops on unsubscribe', async () => {
    const h = await harness();
    const observed: Array<{
      projectId: string;
      principalId: string;
      revision: number;
      status: string;
    }> = [];
    const unsubscribe = h.service.subscribe((change) => {
      const row = h.db
        .prepare(
          'SELECT record FROM project_members WHERE project_id=? AND principal_id=?',
        )
        .get(change.projectId, change.principalId) as { record: string };
      const stored = JSON.parse(row.record) as {
        revision: number;
        status: string;
      };
      expect(stored.revision).toBe(change.revision);
      observed.push({ ...change, status: stored.status });
    });
    const view = await h.service.enable('example', h.project.id, h.access);
    const offer = await h.service.invite(view.scope, invitation(), h.access);
    h.setActor(invitee);
    await h.service.accept(offer.token, h.access);
    h.setActor(owner, true);
    await h.service.changeMember(
      view.scope,
      invitee.id,
      1,
      { role: 'contributor', status: 'active' },
      h.access,
    );
    await expect(
      h.service.changeMember(
        view.scope,
        invitee.id,
        1,
        { role: 'viewer', status: 'revoked' },
        h.access,
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
    await h.service.changeMember(
      view.scope,
      invitee.id,
      2,
      { role: 'viewer', status: 'revoked' },
      h.access,
    );
    expect(observed).toEqual([
      {
        projectId: h.project.id,
        principalId: owner.id,
        revision: 1,
        status: 'active',
      },
      {
        projectId: h.project.id,
        principalId: invitee.id,
        revision: 1,
        status: 'active',
      },
      {
        projectId: h.project.id,
        principalId: invitee.id,
        revision: 2,
        status: 'active',
      },
      {
        projectId: h.project.id,
        principalId: invitee.id,
        revision: 3,
        status: 'revoked',
      },
    ]);
    unsubscribe();
    await h.service.changeMember(
      view.scope,
      invitee.id,
      3,
      { role: 'viewer', status: 'active' },
      h.access,
    );
    expect(observed).toHaveLength(4);
  });
  test('invitation preview discloses only its offered Project and fails after cancellation', async () => {
    const h = await harness();
    const access = await h.service.enable('example', h.project.id, h.access);
    const offer = await h.service.invite(
      access.scope,
      { ...invitation(), email: null },
      h.access,
    );
    expect(await h.service.previewInvitation(offer.token)).toEqual({
      projectName: 'Example',
      inviterName: owner.display,
      role: 'viewer',
      actions: ['view'],
      expiresAt: offer.invitation.expiresAt,
      recipientEmail: null,
    });
    expect(
      (await h.service.administration('example', h.access)).members,
    ).toHaveLength(1);
    await h.service.revokeInvitation(
      access.scope,
      offer.invitation.id,
      h.access,
    );
    await expect(
      h.service.previewInvitation(offer.token),
    ).rejects.toMatchObject({ code: 'invitation_invalid' });
    await expect(
      h.service.previewInvitation('x'.repeat(43)),
    ).rejects.toMatchObject({ code: 'invitation_invalid' });
  });
  test('membership body limits do not capture unrelated Project API operations', async () => {
    const h = await harness();
    h.app.post('/api/projects', async (c) =>
      c.json({ length: (await c.req.text()).length }),
    );
    const response = await h.app.request('/api/projects', {
      method: 'POST',
      body: 'x'.repeat(20 * 1024),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ length: 20 * 1024 });
    expect(
      (await post(h.app, '/enable', { localProjectId: 'x'.repeat(20 * 1024) }))
        .status,
    ).toBe(413);
  });

  test('sharing a Project without an identity says what is in the way, and shares nothing', async () => {
    const h = await harness();
    rmSync(projectManifestPath(h.home, 'example'));
    const revision = h.storage.projectRevision('example');
    await revision.replace({
      ...revision.value,
      workingDirectory: join(h.home, 'away'),
    });
    const refused = await post(h.app, '/enable', {
      localProjectId: h.project.id,
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: { code: 'project_setup_unfinished' },
      details: { obstacle: 'folder_missing' },
    });
    expect(existsSync(projectManifestPath(h.home, 'example'))).toBe(false);
    expect(h.service.isSharedForCatalogue('example')).toBe(false);
  });

  test('operator enables a real Project and administers invitation and member permissions through HTTP', async () => {
    const h = await harness();
    const enabled = await post(h.app, '/enable', {
      localProjectId: h.project.id,
    });
    expect(enabled.status).toBe(200);
    const view = await h.service.administration('example', h.access);
    expect(view.scope.localProjectId).toBe(h.project.id);
    const offered = await post(h.app, '/invitations', {
      scope: view.scope,
      ...invitation(),
    });
    expect(offered.status).toBe(200);
    const body = (await offered.json()) as { data: { token: string } };
    h.setActor(invitee);
    await h.service.accept(body.data.token, h.access);
    expect((await h.app.request('/api/projects/example/access')).status).toBe(
      403,
    );
    h.setActor(owner, true);
    const member = (
      await h.service.administration('example', h.access)
    ).members.find((entry) => entry.principal.id === invitee.id)!;
    const changed = await post(h.app, '/members', {
      scope: view.scope,
      principalId: invitee.id,
      revision: member.revision,
      role: 'admin',
      status: 'active',
    });
    expect(changed.status, await changed.clone().text()).toBe(200);
    h.setActor(invitee);
    expect((await h.app.request('/api/projects/example/access')).status).toBe(
      200,
    );
    expect(
      (await post(h.app, '/enable', { localProjectId: h.project.id })).status,
    ).toBe(403);
    expect(
      (
        await post(h.app, '/transfer', {
          scope: view.scope,
          recipientId: owner.id,
        })
      ).status,
    ).toBe(403);
  });

  test('a same-slug replacement cannot inherit a pending invitation or membership', async () => {
    const h = await harness();
    const view = await h.service.enable('example', h.project.id, h.access);
    const offered = await h.service.invite(view.scope, invitation(), h.access);
    expect(
      await h.service.mayRegister({
        invitation: offered.token,
        email: 'invitee@example.test',
      }),
    ).toBe(true);
    await h.storage.projectRevision('example').remove();
    const replacement = await h.projects.createProject({
      name: 'Replacement',
      slug: 'example',
    });
    expect(replacement.id).not.toBe(h.project.id);
    await expect(
      h.service.requireProjectScopeRead(view.scope, h.access),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(
      await h.service.mayRegister({
        invitation: offered.token,
        email: 'invitee@example.test',
      }),
    ).toBe(false);
    h.setActor(invitee);
    await expect(
      h.service.accept(offered.token, h.access),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(() => h.store.require(view.scope, invitee, 'view')).toThrow(
      'forbidden',
    );
  });

  test('outsiders are refused before Project metadata reads and in-flight identity changes cannot perform a management action', async () => {
    const h = await harness();
    const view = await h.service.enable('example', h.project.id, h.access);
    const read = vi.spyOn(h.storage, 'projectRevision');
    h.setActor(invitee);
    await expect(
      h.service.administration('example', h.access),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(read).not.toHaveBeenCalled();
    h.setActor(owner, true);
    vi.mocked(h.access.current)
      .mockResolvedValueOnce({ principal: owner, verifiedEmails: [] })
      .mockResolvedValueOnce({
        principal: invitee,
        verifiedEmails: ['invitee@example.test'],
      });
    await expect(
      h.service.invite(view.scope, invitation(), h.access),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(h.store.administration(view.scope, owner).invitations).toHaveLength(
      0,
    );
  });

  test('Project reads expose only current viewer memberships and revocation takes effect immediately', async () => {
    const h = await harness();
    const privateProject = await h.projects.createProject({
      name: 'Private marker',
      slug: 'private',
    });
    const view = await h.service.enable('example', h.project.id, h.access);
    const offer = await h.service.invite(view.scope, invitation(), h.access);
    h.setActor(invitee);
    await h.service.accept(offer.token, h.access);

    expect(
      (await h.service.readableProjectScopes(h.access)).map(
        (scope) => scope.localProjectSlug,
      ),
    ).toEqual(['example']);
    await expect(
      h.service.requireProjectRead('example', h.access),
    ).resolves.toEqual(view.scope);
    const privateRead = vi.spyOn(h.storage, 'projectRevision');
    await expect(
      h.service.requireProjectRead('private', h.access),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(privateRead).not.toHaveBeenCalledWith('private');

    h.setActor(owner, true);
    const member = h.store.require(view.scope, invitee, 'view');
    await h.service.changeMember(
      view.scope,
      invitee.id,
      member.revision,
      {
        role: 'viewer',
        status: 'revoked',
      },
      h.access,
    );
    h.setActor(invitee);
    expect(await h.service.readableProjectScopes(h.access)).toEqual([]);
    await expect(
      h.service.requireProjectRead('example', h.access),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(privateProject.slug).toBe('private');
  });

  test('catalogue admissions keep readable Projects when another membership ends during revalidation', async () => {
    const h = await harness();
    const other = await h.projects.createProject({
      name: 'Other shared Project',
      slug: 'other',
    });
    const revoked = await h.service.enable('example', h.project.id, h.access);
    const retained = await h.service.enable('other', other.id, h.access);
    const revokedOffer = await h.service.invite(
      revoked.scope,
      invitation(),
      h.access,
    );
    const retainedOffer = await h.service.invite(
      retained.scope,
      invitation(),
      h.access,
    );
    h.setActor(invitee);
    await h.service.accept(revokedOffer.token, h.access);
    await h.service.accept(retainedOffer.token, h.access);

    const readScopes = h.service.readableProjectScopes.bind(h.service);
    vi.spyOn(h.service, 'readableProjectScopes').mockImplementationOnce(
      async (authority) => {
        const scopes = await readScopes(authority);
        expect(scopes).toEqual([revoked.scope, retained.scope]);
        h.store.changeMember(revoked.scope, owner, invitee.id, 1, {
          role: 'viewer',
          status: 'revoked',
        });
        return scopes;
      },
    );
    await expect(
      h.service.readableProjectAdmissions(h.access),
    ).resolves.toEqual([
      {
        scope: retained.scope,
        member: h.store.require(retained.scope, invitee, 'view'),
      },
    ]);
  });

  test('a same-slug replacement with new membership cannot release the old Project response', async () => {
    const h = await harness();
    const view = await h.service.enable('example', h.project.id, h.access);
    const firstOffer = await h.service.invite(
      view.scope,
      invitation(),
      h.access,
    );
    h.setActor(invitee);
    await h.service.accept(firstOffer.token, h.access);
    const admitted = await h.service.requireProjectRead('example', h.access);
    const guarded = await guardProjectResponse(
      Response.json({ name: 'old private marker' }),
      async () => {
        try {
          await h.service.requireProjectScopeRead(admitted, h.access);
          return true;
        } catch (error) {
          if (error instanceof ProjectMembershipRefusal) return false;
          throw error;
        }
      },
    );

    await h.storage.projectRevision('example').remove();
    h.db.exec(
      `DELETE FROM project_invitations;
       DELETE FROM project_members;
       DELETE FROM shared_projects;`,
    );
    const replacement = await h.projects.createProject({
      name: 'Replacement',
      slug: 'example',
    });
    h.setActor(owner, true);
    const replacementView = await h.service.enable(
      'example',
      replacement.id,
      h.access,
    );
    const secondOffer = await h.service.invite(
      replacementView.scope,
      invitation(),
      h.access,
    );
    h.setActor(invitee);
    await h.service.accept(secondOffer.token, h.access);

    await expect(guarded.text()).rejects.toThrow(
      'Project authorization ended before response delivery',
    );
  });

  test('request-supplied principals and scopes cannot redirect a management action', async () => {
    const h = await harness();
    const view = await h.service.enable('example', h.project.id, h.access);
    expect(
      (
        await post(h.app, '/invitations', {
          scope: view.scope,
          ...invitation(),
          principal: owner,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await post(h.app, '/invitations', {
          scope: { ...view.scope, localProjectSlug: 'other' },
          ...invitation(),
        })
      ).status,
    ).toBe(409);
    expect(h.store.administration(view.scope, owner).invitations).toHaveLength(
      0,
    );
  });
});

test('scoped domain actions distinguish view, discussion and execution and recheck revocation at commit', async () => {
  const h = await harness();
  const enabled = await h.service.enable('example', h.project.id, h.access);
  const offer = await h.service.invite(
    enabled.scope,
    { ...invitation(), role: 'contributor', email: null },
    h.access,
  );
  h.setActor(invitee);
  await h.service.accept(offer.token, h.access);
  const apply = vi.fn((_actor, assertCurrent: () => void) => {
    assertCurrent();
    return 'committed';
  });
  expect(
    await h.service.withProjectAction(
      enabled.scope,
      'discuss',
      h.access,
      invitee.id,
      apply,
      () => true,
    ),
  ).toBe('committed');
  expect(
    await h.service.currentActionAdmission(
      enabled.scope,
      'execute',
      h.access,
      invitee.id,
      () => true,
    ),
  ).toBe(true);
  const live = h.store.require(enabled.scope, invitee, 'view');
  h.setActor(owner, true);
  await h.service.changeMember(
    enabled.scope,
    invitee.id,
    live.revision,
    { role: 'viewer', status: 'active' },
    h.access,
  );
  h.setActor(invitee);
  expect(
    await h.service.currentActionAdmission(
      enabled.scope,
      'view',
      h.access,
      invitee.id,
      () => true,
    ),
  ).toBe(true);
  expect(
    await h.service.currentActionAdmission(
      enabled.scope,
      'discuss',
      h.access,
      invitee.id,
      () => true,
    ),
  ).toBe(false);
  expect(
    await h.service.currentActionAdmission(
      enabled.scope,
      'execute',
      h.access,
      invitee.id,
      () => true,
    ),
  ).toBe(false);
  expect(apply).toHaveBeenCalledTimes(1);
  await expect(
    h.service.withProjectAction(
      enabled.scope,
      'view',
      h.access,
      owner.id,
      apply,
      () => true,
    ),
  ).rejects.toMatchObject({ code: 'forbidden' });
  let effect = false;
  await expect(
    h.service.withProjectAction(
      enabled.scope,
      'view',
      h.access,
      invitee.id,
      (_actor, assertCurrent) => {
        const member = h.store.require(enabled.scope, invitee, 'view');
        h.store.changeMember(
          enabled.scope,
          owner,
          invitee.id,
          member.revision,
          { role: 'viewer', status: 'revoked' },
        );
        assertCurrent();
        effect = true;
      },
      () => true,
    ),
  ).rejects.toMatchObject({ code: 'forbidden' });
  expect(effect).toBe(false);
});

test('enable notifies even when the post-commit administration read fails', async () => {
  const h = await harness();
  const changes: Array<{
    projectId: string;
    principalId: string;
    revision: number;
  }> = [];
  h.service.subscribe((c) => changes.push(c));
  vi.spyOn(h.store, 'administration').mockImplementationOnce(() => {
    throw new Error('postcommit-read');
  });
  await expect(
    h.service.enable('example', h.project.id, h.access),
  ).rejects.toThrow('Project storage mutation is unavailable');
  const row = h.db
    .prepare('SELECT record FROM project_members WHERE principal_id=?')
    .get(owner.id) as { record: string };
  expect(JSON.parse(row.record)).toMatchObject({
    role: 'owner',
    revision: 1,
    status: 'active',
  });
  expect(changes).toEqual([
    { projectId: h.project.id, principalId: owner.id, revision: 1 },
  ]);
});
test('joining records where every channel stands, and still works when they are unreadable', async () => {
  const h = await harness();
  const { scope } = await h.service.enable('example', h.project.id, h.access);
  const roomHome = tempDir('station-membership-rooms-');
  const rooms = createProjectRoomRuntime(roomHome);
  const current = () => {};
  const main = rooms.store.ensureRoom(scope, current).roomId;
  const quiet = rooms.store.createChannel(scope, { name: 'quiet' }, current);
  const actor = { id: owner.id, kind: 'person' as const, displayName: 'Owner' };
  for (const text of ['one', 'two'])
    rooms.store.append(
      scope,
      actor,
      { intentId: randomUUID(), text },
      current,
      main,
    );
  h.service.readChannelsFrom((of) => rooms.store.channelHeads(of));
  const joinOnce = async () => {
    h.setActor(owner, true);
    const offer = await h.service.invite(scope, invitation(), h.access);
    h.setActor(invitee);
    await h.service.accept(offer.token, h.access);
    h.setActor(owner, true);
  };
  await joinOnce();
  await h.service.changeMember(
    scope,
    invitee.id,
    1,
    { role: 'viewer', status: 'revoked' },
    h.access,
  );
  rooms.close();
  await joinOnce();
  const [first, second] = h.db
    .prepare(
      'SELECT record FROM project_member_joins WHERE principal_id=? ORDER BY seq',
    )
    .all(invitee.id)
    .map((row) => JSON.parse(String(row.record)));
  expect(
    new Map(
      first.joined.channels.map((head: { roomId: string; lastSeq: number }) => [
        head.roomId,
        head.lastSeq,
      ]),
    ),
  ).toEqual(
    new Map([
      [main, 2],
      [quiet.channelId, 0],
    ]),
  );
  expect(first.left).toEqual({
    at: expect.any(String),
    channels: first.joined.channels,
  });
  expect(second.joined).toEqual({ kind: 'known', at: expect.any(String) });
  // Nobody is shown it.
  const view = await h.service.administration('example', h.access);
  expect(JSON.stringify(view)).not.toMatch(/"joined"|lastSeq|"left"/);
});
test('accept notifies without a post-commit membership read', async () => {
  const h = await harness();
  const view = await h.service.enable('example', h.project.id, h.access);
  const offer = await h.service.invite(view.scope, invitation(), h.access);
  h.setActor(invitee);
  const changes: Array<{
    projectId: string;
    principalId: string;
    revision: number;
  }> = [];
  h.service.subscribe((c) => changes.push(c));
  let committed = false;
  const accept = h.store.accept.bind(h.store);
  vi.spyOn(h.store, 'accept').mockImplementation((...args) => {
    const result = accept(...args);
    committed = true;
    return result;
  });
  const require = h.store.require.bind(h.store);
  vi.spyOn(h.store, 'require').mockImplementation((...args) => {
    if (committed) throw new Error('postcommit-read');
    return require(...args);
  });
  await h.service.accept(offer.token, h.access);
  const row = h.db
    .prepare('SELECT record FROM project_members WHERE principal_id=?')
    .get(invitee.id) as { record: string };
  expect(JSON.parse(row.record)).toMatchObject({
    role: 'viewer',
    revision: 1,
    status: 'active',
  });
  expect(changes).toEqual([
    { projectId: h.project.id, principalId: invitee.id, revision: 1 },
  ]);
});
test('ownership transfer increments both revisions and notifies both principals', async () => {
  const h = await harness();
  const view = await h.service.enable('example', h.project.id, h.access);
  const offer = await h.service.invite(view.scope, invitation(), h.access);
  h.setActor(invitee);
  await h.service.accept(offer.token, h.access);
  h.setActor(owner, true);
  const changes: Array<{
    projectId: string;
    principalId: string;
    revision: number;
  }> = [];
  h.service.subscribe((c) => changes.push(c));
  await h.service.transferOwnership(view.scope, invitee.id, h.access);
  expect(changes.map((c) => [c.principalId, c.revision])).toEqual([
    [owner.id, 2],
    [invitee.id, 2],
  ]);
});
test('ownership transfer notifies without post-commit admission reads', async () => {
  const h = await harness();
  const view = await h.service.enable('example', h.project.id, h.access);
  const offer = await h.service.invite(view.scope, invitation(), h.access);
  h.setActor(invitee);
  await h.service.accept(offer.token, h.access);
  h.setActor(owner, true);
  const changes: Array<{
    projectId: string;
    principalId: string;
    revision: number;
  }> = [];
  h.service.subscribe((c) => changes.push(c));
  vi.spyOn(h.service, 'admissionsForResolvedPrincipal').mockImplementationOnce(
    () => {
      throw new Error('postcommit-read');
    },
  );
  await h.service.transferOwnership(view.scope, invitee.id, h.access);
  const rows = h.db
    .prepare('SELECT record FROM project_members ORDER BY principal_id')
    .all() as { record: string }[];
  expect(rows.map((r) => JSON.parse(r.record).revision)).toEqual([2, 2]);
  expect(rows.map((r) => JSON.parse(r.record).role).sort()).toEqual([
    'admin',
    'owner',
  ]);
  expect(changes.map((c) => [c.principalId, c.revision])).toEqual([
    [owner.id, 2],
    [invitee.id, 2],
  ]);
});
