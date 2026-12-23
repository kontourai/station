import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../domain/file-storage-adapter.js';
import { deploymentAccountPrincipal } from '../identity/deployment-authentication-service.js';
import { ProjectManifestStore } from './project-manifest-store.js';
import { createProjectMembershipRuntime } from './project-membership-runtime.js';
import type { ProjectMembershipAuthority } from './project-membership-service.js';
import { ProjectService } from './project-service.js';

const makeTempDir = trackTempDirs();
const mara = humanPrincipal('fixture', 'mara', 'Mara');
const theo = humanPrincipal('fixture', 'theo', 'Theo');
const lena = humanPrincipal('fixture', 'lena', 'Lena');
const EMAIL = 'quokka@example.test';
const as = (principal: typeof mara): ProjectMembershipAuthority => ({
  current: async () => ({ principal, verifiedEmails: [] }),
  operator: async () => {},
});
const expiresAt = () => new Date(Date.now() + 86_400_000).toISOString();

describe('deleting a shared Project forgets who could see it', () => {
  let home: string;
  let storage: FileStorageAdapter;
  let projects: ProjectService;
  let membership: ReturnType<typeof createProjectMembershipRuntime>;
  beforeEach(() => {
    home = makeTempDir('project-membership-deletion-');
    storage = new FileStorageAdapter(home);
    projects = new ProjectService(
      storage,
      new ProjectManifestStore(home, storage),
    );
    membership = createProjectMembershipRuntime(home, 'station', storage);
  });
  afterEach(() => membership.close());

  async function share(name: string) {
    const project = await projects.createProject({ name, slug: name });
    await membership.service.enable(name, project.id, as(mara));
    const scope = await membership.service.requireProjectRead(name, as(mara));
    const join = async (person: typeof mara) => {
      const { token } = await membership.service.invite(
        scope,
        { email: null, role: 'contributor', expiresAt: expiresAt() },
        as(mara),
      );
      await membership.service.accept(token, as(person));
    };
    return { project, scope, join };
  }
  const holding = (word: string) =>
    readdirSync(join(home, 'security'), { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((file) => readFileSync(file).includes(word));

  it('counts the invited people who lose access, never the owner under another device', async () => {
    const { project, join } = await share('ferry');
    const count = (asking: string) =>
      membership.service.countMembers(project.id, asking);
    // The owner shared it on the computer and asks on the phone.
    expect(count('human:device:phone')).toBe(0);
    const guest = deploymentAccountPrincipal('station', 'theo', 'Theo');
    await join(guest);
    expect(count('human:device:phone')).toBe(1);
    expect(count(mara.id)).toBe(1);
    expect(count(guest.id)).toBe(0);
  });

  it('frees the name, wipes invitations and members, and lets nobody into the new Project', async () => {
    const old = await share('pricing');
    await old.join(theo);
    await old.join(lena);
    // Lena left before the deletion; a file of theirs may still be there.
    const people = await membership.service.administration('pricing', as(mara));
    const left = people.members.find((m) => m.principal.id === lena.id)!;
    await membership.service.changeMember(
      old.scope,
      lena.id,
      left.revision,
      { role: 'contributor', status: 'revoked' },
      as(mara),
    );
    const open = await membership.service.invite(
      old.scope,
      { email: EMAIL, role: 'viewer', expiresAt: expiresAt() },
      as(mara),
    );
    membership.sharedTasks.share({
      scope: old.scope,
      taskId: 'task',
      taskCreatedAt: new Date().toISOString(),
      sharedBy: mara.id,
    });
    const other = await share('handbook');
    await other.join(theo);
    expect(holding(EMAIL).length).toBeGreaterThan(0);

    // Never for a Project that is still there.
    expect(() => membership.service.deleteProject(old.project.id)).toThrow(
      'conflict',
    );
    expect(membership.service.everMembers(old.project.id)).toEqual(
      [lena.id, mara.id, theo.id].sort(),
    );

    await storage.deleteProject('pricing');
    // Still readable after the Project is gone, for the steps before this one.
    expect(membership.service.everMembers(old.project.id)).toHaveLength(3);
    const told: string[] = [];
    membership.service.subscribe(({ principalId }) => told.push(principalId));
    membership.service.deleteProject(old.project.id);
    expect(told.sort()).toEqual([lena.id, mara.id, theo.id].sort());
    expect(membership.service.eraseLeftovers()).toBe(true);
    expect(holding(EMAIL)).toEqual([]);
    expect(holding(old.project.id)).toEqual([]);
    expect(membership.sharedTasks.admission('task')).toBeUndefined();
    membership.service.deleteProject(old.project.id);
    // Whoever opens the link learns that the Project is gone, not its name.
    await expect(
      membership.service.previewInvitation(open.token),
    ).rejects.toMatchObject({
      code: 'project_gone',
      message: expect.not.stringContaining('pricing'),
    });

    const fresh = await share('pricing');
    expect(fresh.project.id).not.toBe(old.project.id);
    await expect(
      membership.service.requireProjectRead('pricing', as(theo)),
    ).rejects.toThrow('Project access');
    await expect(
      membership.service.accept(open.token, as(theo)),
    ).rejects.toThrow('invitation_invalid');
    // The other Project is as it was.
    await expect(
      membership.service.requireProjectRead('handbook', as(theo)),
    ).resolves.toMatchObject({ localProjectId: other.project.id });
  });

  it('waits while a Project’s record can’t be read: that is not gone', async () => {
    const { project } = await share('pricing');
    const record = join(home, 'projects', 'pricing', 'project.json');
    const text = readFileSync(record, 'utf8');
    writeFileSync(record, '{');
    expect(() => membership.service.deleteProject(project.id)).toThrow();
    writeFileSync(record, text);
    await expect(
      membership.service.requireProjectRead('pricing', as(mara)),
    ).resolves.toMatchObject({ localProjectId: project.id });
  });
});
