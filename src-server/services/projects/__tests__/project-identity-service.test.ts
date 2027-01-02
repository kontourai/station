import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type {
  ProjectConfig,
  RepositoryAcquisition,
} from '@kontourai/station-contracts/project';
import type { ProjectPortableIdentity } from '@kontourai/station-contracts/project-identity';
import { PROJECT_IDENTITY_NOT_PREPARED_CODE } from '@kontourai/station-contracts/project-identity';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import {
  FileStorageConflictError,
  FileStorageNotFoundError,
  FileStorageUnavailableError,
  type ProjectFileTransactionFaults,
  ProjectIdentityNotPreparedError,
} from '../../../domain/project-file-transactions.js';
import {
  ProjectIdentityValidationError,
  parseProjectPortableIdentity,
} from '../../../domain/project-identity-record.js';
import { createProjectIdentityRoutes } from '../../../routes/projects/project-identity-routes.js';
import {
  bindRuntimeLocalOperator,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { execGit } from '../../../utils/git-exec.js';
import {
  type CheckoutRemoteReader,
  readCheckoutRemotes,
} from '../checkout-remote-reader.js';
import { ProjectBindingsStore } from '../project-binding-store.js';
import { ProjectIdentityService } from '../project-identity-service.js';
import {
  ProjectManifestStore,
  projectManifestPath,
} from '../project-manifest-store.js';
import { ProjectResourceResolver } from '../project-resource-resolver.js';
import { ProjectService } from '../project-service.js';

const roots: string[] = [];
function directory() {
  const path = mkdtempSync(join(tmpdir(), 'station-project-identity-'));
  roots.push(path);
  return path;
}
afterEach(() => {
  for (const path of roots.splice(0))
    rmSync(path, { recursive: true, force: true });
});

function identity(): ProjectPortableIdentity {
  return {
    schemaVersion: 1,
    id: 'prj_shared',
    repos: [
      {
        kind: 'git',
        id: 'git.example/acme/repo',
        canonicalRemote: 'git.example/acme/repo',
      },
    ],
    createdAt: '2026-09-12T00:00:00.000Z',
    updatedAt: '2026-09-12T00:00:00.000Z',
  };
}
function project(): ProjectConfig {
  return {
    id: 'local-project',
    slug: 'local',
    name: 'Local',
    createdAt: '2026-09-12T00:00:00.000Z',
    updatedAt: '2026-09-12T00:00:00.000Z',
  };
}
const readRemotes: CheckoutRemoteReader = async () => ({
  ok: true,
  remotes: [{ name: 'origin', url: 'alice@git.example:acme/repo.git' }],
}); /** The real reader on a computer without Git. */
const withoutGit: CheckoutRemoteReader = (path, options) =>
  readCheckoutRemotes(path, { ...options, env: { PATH: directory() } });

function harness(
  options: {
    home?: string;
    faults?: ProjectFileTransactionFaults;
    reader?: CheckoutRemoteReader;
  } = {},
) {
  const home = options.home ?? directory();
  const storage = new FileStorageAdapter(home, options.faults);
  const reader = options.reader ?? readRemotes;
  const manifests = new ProjectManifestStore(home, storage, {
    readRemotes: reader,
  });
  const projects = new ProjectService(storage, manifests);
  const service = new ProjectIdentityService(
    projects,
    storage,
    manifests,
    reader,
    () => ({}),
  );
  return { home, storage, manifests, projects, service };
}

describe('portable Project attachment', () => {
  test('a narrowed device can read identity but cannot discover or change repositories', async () => {
    const folder = directory();
    const git = (...args: string[]) => execGit(args, { cwd: folder });
    await git('init', '-q');
    await git('remote', 'add', 'origin', 'https://git.example/acme/repo.git');
    await git('remote', 'add', 'upstream', 'https://git.example/acme/site.git');
    const { home, projects, service } = harness({
      reader: readCheckoutRemotes,
    });
    const local = await projects.createProject({
      name: 'Local',
      slug: 'local',
      workingDirectory: folder,
    });
    const before = await service.read('local');
    const app = createProjectIdentityRoutes(
      service,
      {
        acquisitions: { get: () => null, projectSource: vi.fn() },
        bindings: new ProjectBindingsStore(home),
        current: () => true,
      },
      () => true,
      () => false,
    );
    const request = (standing: 'owner-device' | 'narrowed', body?: object) => {
      const req = new Request(
        'https://station.test/local/identity' +
          (body ? '/repositories' : '?repositoryChoices=1'),
        body && {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      setRuntimeAuthenticatedRequestPrincipal(req, {
        kind: 'credential',
        credential: 'paired',
        authority: 'device-credential',
        deviceId: 'paired',
        deviceKind: 'device',
        source: 'bearer',
        standing,
      });
      bindRuntimeLocalOperator(req);
      return app.request(req);
    };
    const replaceWith = 'git.example/acme/site';
    expect(await (await request('owner-device')).json()).toEqual({
      success: true,
      data: { ...before, repositoryChoices: [replaceWith] },
    });
    expect(await (await request('narrowed')).json()).toEqual({
      success: true,
      data: before,
    });
    const expected = {
      expectedLocalProjectId: local.id,
      expectedIdentity: before.identity,
    };
    for (const action of [
      { replaceWith },
      { acquisitionId: randomUUID(), useForCode: true },
    ]) {
      const response = await request('narrowed', { ...expected, ...action });
      expect(response.status).toBe(403);
    }
    expect(await service.read('local')).toEqual(before);
  });

  test('a refused checkout is unavailable instead of an empty list of alternatives', async () => {
    const folder = directory();
    const git = (...args: string[]) => execGit(args, { cwd: folder });
    await git('init', '-q');
    await git('remote', 'add', 'origin', 'https://git.example/acme/repo.git');
    const { service, projects } = harness({ reader: readCheckoutRemotes });
    const local = await projects.createProject({
      name: 'Local',
      slug: 'local',
      workingDirectory: folder,
    });
    const held = () => false;
    const before = await service.read('local');
    const choices = async () =>
      (await service.repositoryChoices('local', held)).repositoryChoices;
    expect(await choices()).toEqual([]);
    await git('remote', 'add', 'upstream', 'https://git.example/acme/site');
    await git('config', '--local', 'core.excludesfile', 'untrusted-patterns');
    await expect(choices()).rejects.toThrow(FileStorageUnavailableError);
    await expect(
      service.correctRepository(
        'local',
        {
          expectedIdentity: before.identity,
          expectedLocalProjectId: local.id,
          replaceWith: 'git.example/acme/site',
        },
        held,
        () => {},
      ),
    ).rejects.toThrow(FileStorageUnavailableError);
    expect(await service.read('local')).toEqual(before);
    await git('config', '--local', '--unset', 'core.excludesfile');
    expect(await choices()).toEqual(['git.example/acme/site']);
  });

  test('corrects only to a current remote and rechecks sharing at publication', async () => {
    const folder = directory();
    const git = (...args: string[]) => execGit(args, { cwd: folder });
    await git('init', '-q');
    await git('remote', 'add', 'origin', 'https://git.example/acme/repo.git');
    await git('remote', 'add', 'local', '../mirror');
    await git(
      'remote',
      'add',
      'private',
      'https://person:example@git.example/acme/private',
    );
    await git('remote', 'add', 'upstream', 'git@git.example:acme/site.git');
    let shareOnLock = false;
    let shared = false;
    const held = () => shared;
    const { service, projects } = harness({
      reader: readCheckoutRemotes,
      faults: {
        afterLockAcquired: () => {
          if (shareOnLock) shared = true;
        },
      },
    });
    const local = await projects.createProject({
      name: 'Local',
      slug: 'local',
      workingDirectory: folder,
    });
    const expected = await service.updateExecutionRoot('local', {
      expectedIdentity: (await service.read('local')).identity,
      expectedLocalProjectId: local.id,
      executionRoot: { repoId: 'git.example/acme/repo', path: 'apps/web' },
    });
    const replaceWith = 'git.example/acme/site';
    expect(
      (await service.repositoryChoices('local', held)).repositoryChoices,
    ).toEqual([replaceWith]);
    const intent = {
      expectedIdentity: expected.identity,
      expectedLocalProjectId: local.id,
      replaceWith,
    };
    const change = (override: Partial<typeof intent> = {}) =>
      service.correctRepository(
        'local',
        { ...intent, ...override },
        held,
        () => {},
      );
    await expect(change({ replaceWith: '../mirror' })).rejects.toThrow(
      FileStorageConflictError,
    );
    await expect(change({ expectedLocalProjectId: 'another' })).rejects.toThrow(
      FileStorageConflictError,
    );
    await git('remote', 'remove', 'upstream');
    await expect(change()).rejects.toThrow(FileStorageConflictError);
    await git('remote', 'add', 'upstream', 'https://git.example/acme/site');
    shareOnLock = true;
    await expect(change()).rejects.toThrow(FileStorageConflictError);
    expect(shared).toBe(true);
    expect(await service.read('local')).toEqual(expected);
    shareOnLock = false;
    shared = false;
    const saved = await change();
    expect(saved).toEqual({
      ...expected,
      identity: {
        ...expected.identity,
        repos: [
          {
            ...expected.identity.repos[0],
            id: replaceWith,
            canonicalRemote: replaceWith,
          },
        ],
        executionRoot: { repoId: replaceWith, path: 'apps/web' },
        updatedAt: expect.any(String),
      },
    });
    expect(await service.read('local')).toEqual(saved);
    expect((await git('remote', 'get-url', 'origin')).stdout.trim()).toBe(
      'https://git.example/acme/repo.git',
    );
    await expect(change()).rejects.toThrow(FileStorageConflictError);
  });

  test('sets and clears an execution root without requiring a current binding', async () => {
    const { service, manifests } = harness();
    const attached = await service.attach({
      name: 'Local',
      slug: 'local',
      identity: identity(),
    });
    const set = await service.updateExecutionRoot('local', {
      expectedIdentity: attached.identity,
      expectedLocalProjectId: attached.association.localProjectId,
      executionRoot: { repoId: 'git.example/acme/repo', path: 'apps/web' },
    });
    expect(set.identity.executionRoot).toEqual({
      repoId: 'git.example/acme/repo',
      path: 'apps/web',
    });
    expect(manifests.readRecord('local')?.id).toBe('prj_shared');
    const cleared = await service.updateExecutionRoot('local', {
      expectedIdentity: set.identity,
      expectedLocalProjectId: set.association.localProjectId,
      executionRoot: null,
    });
    expect(cleared.identity.executionRoot).toBeUndefined();
    expect(cleared.identity.id).toBe('prj_shared');
  });

  test('an exact replay is idempotent and does not advance identity time', async () => {
    const { service } = harness();
    const attached = await service.attach({
      name: 'Local',
      slug: 'local',
      identity: identity(),
    });
    const first = await service.updateExecutionRoot('local', {
      expectedIdentity: attached.identity,
      expectedLocalProjectId: attached.association.localProjectId,
      executionRoot: { repoId: 'git.example/acme/repo', path: 'apps/web' },
    });
    expect(
      await service.updateExecutionRoot('local', {
        expectedIdentity: attached.identity,
        expectedLocalProjectId: attached.association.localProjectId,
        executionRoot: first.identity.executionRoot ?? null,
      }),
    ).toEqual(first);
  });

  test('a no-op waiter refuses an identity changed after its read and before its lock', async () => {
    let inject = false;
    const fixture = harness({
      faults: {
        afterLockAcquired: () => {
          if (!inject) return;
          inject = false;
          const path = projectManifestPath(fixture.home, 'local');
          const current = JSON.parse(readFileSync(path, 'utf8')) as Record<
            string,
            unknown
          >;
          writeFileSync(
            path,
            JSON.stringify({
              ...current,
              executionRoot: {
                repoId: 'git.example/acme/repo',
                path: 'apps/winner',
              },
              updatedAt: '2026-09-20T12:00:00.000Z',
            }),
          );
        },
      },
    });
    const attached = await fixture.service.attach({
      name: 'Local',
      slug: 'local',
      identity: identity(),
    });
    inject = true;
    await expect(
      fixture.service.updateExecutionRoot('local', {
        expectedIdentity: attached.identity,
        expectedLocalProjectId: attached.association.localProjectId,
        executionRoot: null,
      }),
    ).rejects.toBeInstanceOf(FileStorageConflictError);
    expect(
      (await fixture.service.read('local')).identity.executionRoot,
    ).toEqual({
      repoId: 'git.example/acme/repo',
      path: 'apps/winner',
    });
  });

  test('a directory choice refuses authority lost at final manifest rename and preserves the previous root', async () => {
    const h = harness();
    const attached = await h.service.attach({
      name: 'Local',
      slug: 'local',
      identity: identity(),
    });
    let refusedAtRename = false;
    const request = {
      expectedIdentity: attached.identity,
      expectedLocalProjectId: attached.association.localProjectId,
      executionRoot: { repoId: 'git.example/acme/repo', path: 'apps/web' },
    };
    await expect(
      h.service.updateExecutionRoot('local', request, () => {
        if (
          readdirSync(join(h.home, 'projects', 'local')).some(
            (name) =>
              name.startsWith('manifest.json.') && name.endsWith('.tmp'),
          )
        ) {
          refusedAtRename = true;
          throw new Error('Directory choice authority ended');
        }
      }),
    ).rejects.toThrow('Project storage mutation is unavailable');
    expect(refusedAtRename).toBe(true);
    expect((await h.service.read('local')).identity).toEqual(attached.identity);
    const recovered = await h.service.updateExecutionRoot('local', request);
    expect(recovered.identity.executionRoot).toEqual(request.executionRoot);
    expect(await h.service.updateExecutionRoot('local', request)).toEqual(
      recovered,
    );
  });

  test('stale concurrent identity mutation loses without replacing the winner', async () => {
    const { service } = harness();
    const attached = await service.attach({
      name: 'Local',
      slug: 'local',
      identity: identity(),
    });
    const [first, second] = await Promise.allSettled([
      service.updateExecutionRoot('local', {
        expectedIdentity: attached.identity,
        expectedLocalProjectId: attached.association.localProjectId,
        executionRoot: { repoId: 'git.example/acme/repo', path: 'apps/web' },
      }),
      service.updateExecutionRoot('local', {
        expectedIdentity: attached.identity,
        expectedLocalProjectId: attached.association.localProjectId,
        executionRoot: { repoId: 'git.example/acme/repo', path: 'apps/api' },
      }),
    ]);
    expect([first.status, second.status].sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    const winner =
      first.status === 'fulfilled'
        ? first.value
        : second.status === 'fulfilled'
          ? second.value
          : undefined;
    expect((await service.read('local')).identity).toEqual(winner?.identity);
  });

  test('a stale local guard cannot edit a same-slug replacement with the same portable identity', async () => {
    const { service, projects } = harness();
    const original = await service.attach({
      name: 'Local',
      slug: 'local',
      identity: identity(),
    });
    await projects.deleteProject('local');
    const replacement = await service.attach({
      name: 'Local',
      slug: 'local',
      identity: identity(),
    });
    expect(replacement.association.localProjectId).not.toBe(
      original.association.localProjectId,
    );
    await expect(
      service.updateExecutionRoot('local', {
        expectedIdentity: original.identity,
        expectedLocalProjectId: original.association.localProjectId,
        executionRoot: { repoId: 'git.example/acme/repo', path: 'apps/web' },
      }),
    ).rejects.toBeInstanceOf(FileStorageConflictError);
    expect(
      (await service.read('local')).identity.executionRoot,
    ).toBeUndefined();
  });

  test('invalid execution root input writes nothing', async () => {
    const { service } = harness();
    const attached = await service.attach({
      name: 'Local',
      slug: 'local',
      identity: identity(),
    });
    await expect(
      service.updateExecutionRoot('local', {
        expectedIdentity: attached.identity,
        expectedLocalProjectId: attached.association.localProjectId,
        executionRoot: {
          repoId: 'git.example/acme/repo',
          path: '../outside',
        },
      }),
    ).rejects.toBeInstanceOf(ProjectIdentityValidationError);
    expect((await service.read('local')).identity).toEqual(attached.identity);
  });

  test('unsupported manifest mutation capability refuses before writing', async () => {
    const fixture = harness();
    const attached = await fixture.service.attach({
      name: 'Local',
      slug: 'local',
      identity: identity(),
    });
    const originalRevision = fixture.storage.projectRevision.bind(
      fixture.storage,
    );
    vi.spyOn(fixture.storage, 'projectRevision').mockImplementation((slug) => {
      const { replaceManifest: _unsupported, ...revision } =
        originalRevision(slug);
      return revision;
    });
    await expect(
      fixture.service.updateExecutionRoot('local', {
        expectedIdentity: attached.identity,
        expectedLocalProjectId: attached.association.localProjectId,
        executionRoot: { repoId: 'git.example/acme/repo', path: 'apps/web' },
      }),
    ).rejects.toThrow('cannot atomically update');
    expect((await fixture.service.read('local')).identity).toEqual(
      attached.identity,
    );
  });

  test('attachment persists and reads a portable execution root on the destination', async () => {
    const checkout = directory();
    const app = join(checkout, 'apps', 'web');
    mkdirSync(app, { recursive: true });
    const { service, home, storage } = harness();
    const portable: ProjectPortableIdentity = {
      ...identity(),
      executionRoot: { repoId: 'git.example/acme/repo', path: 'apps/web' },
    };
    const attached = await service.attach({
      name: 'Local',
      slug: 'local',
      workingDirectory: checkout,
      identity: portable,
    });
    expect(attached.identity).toEqual(portable);
    expect((await service.read('local')).identity).toEqual(portable);
    expect(
      JSON.parse(readFileSync(projectManifestPath(home, 'local'), 'utf8')),
    ).toMatchObject({ executionRoot: portable.executionRoot });
    expect(
      await new ProjectResourceResolver({
        homeDir: home,
        source: storage,
        readRemotes,
      }).resolveProjectExecutionRoot('local'),
    ).toBe(realpathSync(app));
  });

  test('expands a tilde path for checkout verification while preserving its exact authored spelling and retry identity', async () => {
    const checkout = mkdtempSync(join(homedir(), '.station-identity-test-'));
    roots.push(checkout);
    const reader = vi.fn(readRemotes);
    const { service, storage } = harness({ reader });
    const workingDirectory = `~/${basename(checkout)}`;
    const input = {
      name: 'Local',
      slug: 'local',
      workingDirectory,
      identity: identity(),
    };

    expect((await service.attach(input)).outcome).toBe('created');
    expect(reader).toHaveBeenCalledWith(checkout);
    expect(storage.getProject('local').workingDirectory).toBe(workingDirectory);
    expect((await service.attach(input)).outcome).toBe('existing');
    await expect(
      service.attach({ ...input, workingDirectory: checkout }),
    ).rejects.toBeInstanceOf(FileStorageConflictError);
    expect(storage.getProject('local').workingDirectory).toBe(workingDirectory);
  });

  test('two isolated homes and real Git checkouts retain one portable identity and distinct local IDs and paths', async () => {
    const sourcePath = directory();
    const destinationPath = directory();
    for (const path of [sourcePath, destinationPath]) {
      await execGit(['init', '-q'], { cwd: path });
      await execGit(
        ['remote', 'add', 'origin', 'https://git.example/acme/repo.git'],
        { cwd: path },
      );
    }
    const source = harness({ reader: readCheckoutRemotes });
    const destination = harness({ reader: readCheckoutRemotes });
    const original = await source.projects.createProject({
      name: 'Source',
      slug: 'source',
      workingDirectory: sourcePath,
    });
    const snapshot = await source.service.read('source');
    expect(snapshot.identity.id).not.toBe(original.id);
    expect(JSON.stringify(snapshot.identity)).not.toContain(sourcePath);
    const attached = await destination.service.attach({
      name: 'Destination',
      slug: 'destination',
      workingDirectory: destinationPath,
      identity: snapshot.identity,
    });
    expect(attached.outcome).toBe('created');
    expect(attached.association.portableProjectId).toBe(snapshot.identity.id);
    expect(attached.association.localProjectId).not.toBe(original.id);
    expect(attached.association.localProjectSlug).toBe('destination');
    expect(attached.identity).toEqual(snapshot.identity);
    const resolver = new ProjectResourceResolver({
      homeDir: destination.home,
      source: destination.storage,
    });
    expect(await resolver.resolveProjectResource('destination')).toEqual({
      state: 'bound',
      resourceId: 'git.example/acme/repo',
      path: destinationPath,
    });
    await execGit(
      ['remote', 'set-url', 'origin', 'https://git.example/other/repo.git'],
      { cwd: destinationPath },
    );
    expect(await resolver.resolveProjectResource('destination')).toMatchObject({
      state: 'drifted',
      resourceId: 'git.example/acme/repo',
    });
  });

  test('concurrent identical requests reuse the existing local identity', async () => {
    const { service, storage } = harness();
    const input = { name: 'Local', slug: 'local', identity: identity() };
    const results = await Promise.all([
      service.attach(input),
      service.attach(input),
    ]);
    expect(results.map((value) => value.outcome).sort()).toEqual([
      'created',
      'existing',
    ]);
    expect(results[0].association).toEqual(results[1].association);
    expect(storage.listProjects()).toHaveLength(1);
  });

  test('an existing same-slug Project and its owned files are unchanged', async () => {
    const { service, projects, storage, home } = harness();
    const original = await projects.createProject({
      name: 'Local',
      slug: 'local',
    });
    const history = join(home, 'projects', 'local', 'owned-content.json');
    writeFileSync(history, '{"private":true}');
    const manifest = readFileSync(projectManifestPath(home, 'local'), 'utf8');
    await expect(
      service.attach({ name: 'Local', slug: 'local', identity: identity() }),
    ).rejects.toBeInstanceOf(FileStorageConflictError);
    expect(storage.getProject('local').id).toBe(original.id);
    expect(readFileSync(history, 'utf8')).toBe('{"private":true}');
    expect(readFileSync(projectManifestPath(home, 'local'), 'utf8')).toBe(
      manifest,
    );
  });

  test('identity reads do not backfill, and explicit preparation preserves the local Project ID', async () => {
    const { service, storage, home } = harness();
    await storage.createProject(project());
    await expect(service.read('local')).rejects.toThrow('no portable identity');
    expect(existsSync(projectManifestPath(home, 'local'))).toBe(false);
    const prepared = await service.prepare('local');
    expect(prepared.association.localProjectId).toBe('local-project');
    expect(prepared.association.portableProjectId).not.toBe('local-project');
    expect(await service.prepare('local')).toEqual(prepared);
    expect(await service.read('local')).toEqual(prepared);
  });

  test('a failure before directory publication leaves no visible partial Project', async () => {
    const home = directory();
    const { service, storage } = harness({
      home,
      faults: {
        afterProjectCreatePrepared: () => {
          expect(storage.listProjects()).toEqual([]);
          expect(existsSync(join(home, 'projects', 'local'))).toBe(false);
          throw new Error('injected before publication');
        },
      },
    });
    await expect(
      service.attach({ name: 'Local', slug: 'local', identity: identity() }),
    ).rejects.toThrow('publication is unavailable');
    expect(storage.listProjects()).toEqual([]);
    expect(existsSync(join(home, 'projects', 'local'))).toBe(false);
  });

  test('a post-commit fault reports the applied create and retry retains its identity', async () => {
    const { service } = harness({
      faults: {
        afterProjectCreateCommit: () => {
          throw new Error('lost acknowledgment');
        },
      },
    });
    const input = { name: 'Local', slug: 'local', identity: identity() };
    const first = await service.attach(input);
    expect(first.outcome).toBe('created');
    expect(await service.attach(input)).toEqual({
      ...first,
      outcome: 'existing',
    });
  });

  test('an occupied directory without a Project record is preserved', async () => {
    const { home, service } = harness();
    const occupied = join(home, 'projects', 'local');
    mkdirSync(occupied, { recursive: true });
    writeFileSync(join(occupied, 'keep.txt'), 'keep');
    await expect(
      service.attach({ name: 'Local', slug: 'local', identity: identity() }),
    ).rejects.toBeInstanceOf(FileStorageConflictError);
    expect(readFileSync(join(occupied, 'keep.txt'), 'utf8')).toBe('keep');
    expect(existsSync(join(occupied, 'project.json'))).toBe(false);
  });

  test('a different checkout never publishes a Project', async () => {
    const { storage, service } = harness({
      reader: async () => ({
        ok: true,
        remotes: [{ name: 'origin', url: 'https://git.example/other/repo' }],
      }),
    });
    await expect(
      service.attach({
        name: 'Local',
        slug: 'local',
        workingDirectory: directory(),
        identity: identity(),
      }),
    ).rejects.toThrow('does not verifiably realize');
    expect(storage.listProjects()).toEqual([]);
  });

  test('an unavailable checkout observation never publishes a Project', async () => {
    const { storage, service } = harness({
      reader: async () => ({ ok: false, reason: 'git unavailable' }),
    });
    await expect(
      service.attach({
        name: 'Local',
        slug: 'local',
        workingDirectory: directory(),
        identity: identity(),
      }),
    ).rejects.toThrow('repository could not be verified');
    expect(storage.listProjects()).toEqual([]);
  });

  test('a corrupt existing sidecar is preserved rather than replaced during attachment', async () => {
    const { storage, service, home } = harness();
    await storage.createProject(project());
    const path = projectManifestPath(home, 'local');
    writeFileSync(path, '{broken');
    await expect(
      service.attach({ name: 'Local', slug: 'local', identity: identity() }),
    ).rejects.toMatchObject({
      code: 'file_storage_unavailable',
      cause: expect.objectContaining({
        name: 'ProjectManifestUnreadableError',
      }),
    });
    expect(readFileSync(path, 'utf8')).toBe('{broken');
    expect(storage.getProject('local').id).toBe('local-project');
  });

  test('incoming identity objects cannot change while waiting for the write lock', async () => {
    const config = project();
    const portable = identity();
    const { storage, manifests } = harness({
      faults: {
        afterLockAcquired: () => {
          config.name = 'Changed';
          portable.id = 'prj_changed';
        },
      },
    });
    await storage.createProjectWithIdentity(config, portable);
    expect(storage.getProject('local').name).toBe('Local');
    expect(manifests.readRecord('local')?.id).toBe('prj_shared');
  });

  test('unsupported atomic storage refuses before creating an ordinary Project', async () => {
    const { storage, service } = harness();
    Object.defineProperty(storage, 'createProjectWithIdentity', {
      value: undefined,
    });
    await expect(
      service.attach({ name: 'Local', slug: 'local', identity: identity() }),
    ).rejects.toThrow('cannot atomically attach');
    expect(storage.listProjects()).toEqual([]);
  });

  test('HTTP preparation and attachment use the service and preserve typed status/refusals', async () => {
    const { service, storage } = harness();
    const app = withOperatorPrincipal(createProjectIdentityRoutes(service));
    await storage.createProject(project());
    expect((await app.request('/local/identity')).status).toBe(404);
    expect(
      (await app.request('/local/identity/prepare', { method: 'POST' })).status,
    ).toBe(200);
    const body = { name: 'Imported', slug: 'imported', identity: identity() };
    const request = () =>
      app.request('/attach', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await request()).status).toBe(201);
    expect((await request()).status).toBe(200);
    const invalid = await app.request('/attach', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...body,
        identity: { ...identity(), schemaVersion: 2 },
      }),
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      success: false,
      code: 'project_identity_invalid',
    });
    expect(
      (
        await app.request('/attach', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...body, slug: '../escape' }),
        })
      ).status,
    ).toBe(400);
    expect(
      (await createProjectIdentityRoutes(undefined).request('/local/identity'))
        .status,
    ).toBe(501);
  });

  test('HTTP preparation refuses to guess, says why, and writes nothing', async () => {
    const anchored = (repoId: string) => ({
      knowledgeNamespaces: [
        {
          id: 'runbooks',
          label: 'Runbooks',
          behavior: 'rag' as const,
          repoRoot: { repoId, path: 'docs' },
        },
      ],
    });
    const remotes =
      (...names: string[]): CheckoutRemoteReader =>
      async () => ({
        ok: true,
        remotes: names.map((name) => ({
          name,
          url: `https://git.example/${name}/repo.git`,
        })),
      });
    const folder = directory();
    const checkout = directory();
    mkdirSync(join(checkout, '.git'));
    const cases: [
      string,
      Partial<ProjectConfig>,
      CheckoutRemoteReader,
      string | undefined,
    ][] = [
      [
        'its folder is away',
        { workingDirectory: join(folder, 'away') },
        remotes('origin'),
        'folder_missing',
      ],
      [
        'a source belongs to another repository',
        { workingDirectory: folder, ...anchored('git.example/other/repo') },
        remotes('origin'),
        'source_repository_missing',
      ],
      [
        'a source belongs to a repository, and there is no folder',
        anchored('git.example/origin/repo'),
        remotes('origin'),
        'source_repository_missing',
      ],
      [
        'several remotes and none is origin',
        { workingDirectory: folder },
        remotes('mine', 'theirs'),
        'origin_unclear',
      ],
      [
        'Git gives no answer',
        { workingDirectory: folder },
        async () => ({ ok: false, reason: `git failed in ${folder}` }),
        'repository_unreadable',
      ],
      [
        'there is no Git, and the folder holds a repository',
        { workingDirectory: checkout },
        withoutGit,
        'git_missing',
      ],
      [
        'the source belongs to the repository in the folder',
        { workingDirectory: folder, ...anchored('git.example/origin/repo') },
        remotes('origin'),
        undefined,
      ],
    ];
    for (const [name, config, reader, obstacle] of cases) {
      const { service, storage, home, manifests } = harness({ reader });
      await storage.createProject({ ...project(), ...config });
      const response = await withOperatorPrincipal(
        createProjectIdentityRoutes(service),
      ).request('/local/identity/prepare', { method: 'POST' });
      const body = await response.text();
      expect
        .soft(existsSync(projectManifestPath(home, 'local')), name)
        .toBe(obstacle === undefined);
      expect.soft(response.status, name).toBe(obstacle ? 409 : 200);
      if (!obstacle) {
        // The whole Project can be read with the identity that was written.
        expect(manifests.readProjectManifest('local')?.knowledge).toHaveLength(
          1,
        );
        continue;
      }
      expect.soft(JSON.parse(body), name).toMatchObject({
        success: false,
        code: 'project_setup_unfinished',
        details: { obstacle },
      });
      // Whoever asks may not be allowed to know where the folder is.
      expect.soft(body, name).not.toContain(folder);
      expect.soft(body, name).not.toContain(checkout);
    }
  });

  test('a computer without Git makes a whole Project of a plain folder', async () => {
    const { projects, manifests } = harness({ reader: withoutGit });
    await projects.createProject({
      name: 'Trail Notes',
      slug: 'trail-notes',
      workingDirectory: directory(),
    });
    expect(manifests.readRecord('trail-notes')?.repos).toEqual([
      { kind: 'local-only', id: 'local:trail-notes' },
    ]);
  });

  test('a Project whose folder Git could not read while it was created is prepared later, and a folder without origin says what to do', async () => {
    let answer: Awaited<ReturnType<CheckoutRemoteReader>> = {
      ok: false,
      reason: 'git timed out',
    };
    const { projects, service } = harness({ reader: async () => answer });
    const app = withOperatorPrincipal(createProjectIdentityRoutes(service));
    const made = await projects.createProject({
      name: 'Trail Notes',
      slug: 'trail-notes',
      workingDirectory: directory(),
    });
    expect(made.slug).toBe('trail-notes');
    expect(
      await (await app.request('/trail-notes/identity')).json(),
    ).toMatchObject({ code: PROJECT_IDENTITY_NOT_PREPARED_CODE });
    const prepare = () =>
      app.request('/trail-notes/identity/prepare', { method: 'POST' });

    const busy = await prepare();
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({
      code: 'project_setup_unfinished',
      details: { obstacle: 'repository_unreadable' },
    });

    answer = {
      ok: true,
      remotes: [
        { name: 'upstream', url: 'git@git.example:acme/repo.git' },
        { name: 'mirror', url: 'git@git.other:acme/repo.git' },
      ],
    };
    const unnamed = await prepare();
    expect(unnamed.status).toBe(409);
    expect(await unnamed.json()).toMatchObject({
      code: 'project_setup_unfinished',
      details: { obstacle: 'origin_unclear' },
      error: expect.stringContaining('none is called origin'),
    });

    answer = {
      ok: true,
      remotes: [{ name: 'origin', url: 'git@git.example:acme/repo.git' }],
    };
    expect((await prepare()).status).toBe(200);
    expect((await app.request('/trail-notes/identity')).status).toBe(200);
  });

  test('HTTP identity read discriminates not-prepared from a removed Project', async () => {
    const { service, storage } = harness();
    const app = withOperatorPrincipal(createProjectIdentityRoutes(service));
    await storage.createProject(project());
    // Genuine missing: the Project exists, only its identity is unprepared.
    const missing = await app.request('/local/identity');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({
      success: false,
      code: PROJECT_IDENTITY_NOT_PREPARED_CODE,
    });
    // Removed Project: same status, the GENERIC storage code.
    const removed = await app.request('/removed/identity');
    expect(removed.status).toBe(404);
    expect(await removed.json()).toMatchObject({
      success: false,
      code: 'file_storage_not_found',
    });
    // The seam constant is the literal the route sent, not a drifted copy.
    expect(PROJECT_IDENTITY_NOT_PREPARED_CODE).toBe(
      'project_identity_not_prepared',
    );
    // Non-HTTP consumers stay distinguishable by type: the discriminated
    // error remains a FileStorageNotFoundError, the removed Project is not
    // the discriminated kind.
    await expect(service.read('local')).rejects.toBeInstanceOf(
      ProjectIdentityNotPreparedError,
    );
    await expect(service.read('removed')).rejects.toBeInstanceOf(
      FileStorageNotFoundError,
    );
    await expect(service.read('removed')).rejects.not.toBeInstanceOf(
      ProjectIdentityNotPreparedError,
    );
  });

  test('HTTP execution-root mutation returns the guarded current identity', async () => {
    const { service } = harness();
    const attached = await service.attach({
      name: 'Local',
      slug: 'local',
      identity: identity(),
    });
    const response = await withOperatorPrincipal(
      createProjectIdentityRoutes(service),
    ).request('/local/identity/execution-root', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        expectedIdentity: attached.identity,
        expectedLocalProjectId: attached.association.localProjectId,
        executionRoot: {
          repoId: 'git.example/acme/repo',
          path: 'apps/web',
        },
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: {
        identity: {
          id: 'prj_shared',
          executionRoot: {
            repoId: 'git.example/acme/repo',
            path: 'apps/web',
          },
        },
      },
    });
  });

  test('HTTP conflict responses do not reflect internal exception text', async () => {
    const { service } = harness();
    vi.spyOn(service, 'attach').mockRejectedValue(
      new FileStorageConflictError('DO-NOT-EXPOSE-private-location'),
    );
    const response = await withOperatorPrincipal(
      createProjectIdentityRoutes(service),
    ).request('/attach', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Local',
        slug: 'local',
        identity: identity(),
      }),
    });
    expect(response.status).toBe(409);
    const body = await response.text();
    expect(body).not.toContain('DO-NOT-EXPOSE');
    expect(JSON.parse(body)).toMatchObject({
      success: false,
      code: 'file_storage_conflict',
    });
  });
});

describe('portable identity input boundary', () => {
  test.each([
    { ...identity(), schemaVersion: 2 },
    { ...identity(), path: '/private/checkout' },
    {
      ...identity(),
      repos: [{ ...identity().repos[0], credentials: 'private' }],
    },
    {
      ...identity(),
      repos: [
        {
          kind: 'git',
          id: 'git.example/acme/repo?token=private',
          canonicalRemote: 'git.example/acme/repo?token=private',
        },
      ],
    },
    {
      ...identity(),
      repos: [
        { kind: 'git', id: '/private/repo', canonicalRemote: '/private/repo' },
      ],
    },
  ])('refuses unknown versions or local/secret-bearing fields', (value) => {
    expect(() => parseProjectPortableIdentity(value)).toThrow();
  });
});

test.each([false, true])(
  'a knowledge Project attaches a verified acquisition with explicit code choice %s and retries without replacing its original resource',
  async (useForCode) => {
    const h = harness();
    await h.projects.createProject({
      name: 'Knowledge',
      slug: 'knowledge',
      knowledgeNamespaces: [{ id: 'notes', label: 'Notes', behavior: 'rag' }],
    });
    const prepared = await h.service.read('knowledge');
    const originalProject = h.storage.getProject('knowledge');
    const checkout = directory();
    mkdirSync(join(checkout, 'docs'));
    const acquisition: RepositoryAcquisition = {
      schemaVersion: 1,
      request: {
        requestId: randomUUID(),
        sourceUrl: 'https://git.example/acme/repo.git',
        subdirectory: 'docs',
      },
      phase: 'ready',
      attempt: 1,
      checkoutPath: checkout,
      workingDirectory: join(checkout, 'docs'),
      canonicalRemote: 'git.example/acme/repo',
      resolvedCommit: 'a'.repeat(40),
      updatedAt: '2026-10-22T00:00:00.000Z',
    };
    const verification = vi.fn(async () => ({
      workingDirectory: acquisition.workingDirectory!,
      repositorySource: {
        acquisitionId: acquisition.request.requestId,
        attempt: 1,
        sourceUrl: acquisition.request.sourceUrl,
        canonicalRemote: acquisition.canonicalRemote!,
        resolvedCommit: acquisition.resolvedCommit!,
        acquiredAt: acquisition.updatedAt,
      },
    }));
    const bindings = new ProjectBindingsStore(h.home);
    const deps = {
      acquisitions: { get: () => acquisition, projectSource: verification },
      bindings,
      assertCurrent: () => {},
    };
    const input = {
      expectedIdentity: prepared.identity,
      expectedLocalProjectId: originalProject.id,
      acquisitionId: acquisition.request.requestId,
      useForCode,
    };
    const attached = await h.service.attachRepository('knowledge', input, deps);
    expect(attached.identity.id).toBe(prepared.identity.id);
    expect(attached.identity.repos).toHaveLength(
      prepared.identity.repos.length + 1,
    );
    expect(attached.identity.repos[0]).toMatchObject({
      id: prepared.identity.repos[0].id,
      role: 'primary',
    });
    expect(attached.identity.executionRoot).toEqual(
      useForCode
        ? { repoId: acquisition.canonicalRemote, path: 'docs' }
        : prepared.identity.executionRoot,
    );
    if (useForCode)
      expect(
        await new ProjectResourceResolver({
          homeDir: h.home,
          source: h.storage,
          readRemotes,
        }).resolveProjectExecutionRoot('knowledge'),
      ).toBe(realpathSync(join(checkout, 'docs')));
    expect(h.storage.getProject('knowledge')).toEqual(originalProject);
    expect(
      bindings.findBinding(prepared.identity.id, acquisition.canonicalRemote!)
        ?.path,
    ).toBe(checkout);
    expect(
      (await h.service.attachRepository('knowledge', input, deps)).identity,
    ).toEqual(attached.identity);
    expect(
      (
        await h.service.attachRepository(
          'knowledge',
          { ...input, expectedIdentity: attached.identity },
          deps,
        )
      ).identity,
    ).toEqual(attached.identity);
    expect(verification).toHaveBeenCalledTimes(3);
    const empty = await h.service.attach({
      name: 'Empty',
      slug: 'empty',
      identity: { ...identity(), id: 'prj_empty', repos: [] },
    });
    await expect(
      h.service.attachRepository(
        'empty',
        {
          ...input,
          expectedIdentity: empty.identity,
          expectedLocalProjectId: empty.association.localProjectId,
          useForCode: false,
        },
        deps,
      ),
    ).rejects.toThrow('no existing resource to preserve');
    expect((await h.service.read('empty')).identity.repos).toEqual([]);

    const beforeRecovery = bindings.findBinding(
      prepared.identity.id,
      acquisition.canonicalRemote!,
    )!;
    verification.mockImplementationOnce(async () => {
      await bindings.upsertProjectBinding({
        ...beforeRecovery,
        path: directory(),
      });
      return {
        workingDirectory: acquisition.workingDirectory!,
        repositorySource: {
          acquisitionId: acquisition.request.requestId,
          attempt: 1,
          sourceUrl: acquisition.request.sourceUrl,
          canonicalRemote: acquisition.canonicalRemote!,
          resolvedCommit: acquisition.resolvedCommit!,
          acquiredAt: acquisition.updatedAt,
        },
      };
    });
    await expect(
      h.service.attachRepository(
        'knowledge',
        { ...input, expectedIdentity: attached.identity },
        deps,
      ),
    ).rejects.toThrow('binding changed during recovery');
    expect(
      bindings.findBinding(prepared.identity.id, acquisition.canonicalRemote!)
        ?.path,
    ).not.toBe(checkout);

    await expect(
      h.service.attachRepository(
        'knowledge',
        { ...input, expectedLocalProjectId: 'replacement' },
        deps,
      ),
    ).rejects.toThrow('local Project changed');
  },
);

test('repository attachment refuses changed Project identity during acquisition verification and publishes no binding', async () => {
  const h = harness();
  await h.projects.createProject({ name: 'Notes', slug: 'notes' });
  const prepared = await h.service.read('notes');
  const p = h.storage.getProject('notes');
  const bindings = new ProjectBindingsStore(h.home);
  const acquired: RepositoryAcquisition = {
    schemaVersion: 1,
    request: {
      requestId: randomUUID(),
      sourceUrl: 'https://git.example/acme/repo.git',
    },
    phase: 'ready',
    attempt: 1,
    checkoutPath: directory(),
    canonicalRemote: 'git.example/acme/repo',
    resolvedCommit: 'a'.repeat(40),
    updatedAt: '2026-10-22T00:00:00.000Z',
  };
  const deps = {
    bindings,
    assertCurrent: () => {},
    acquisitions: {
      get: () => acquired,
      projectSource: async () => {
        await h.projects.updateProject('notes', { name: 'Edited meanwhile' });
        return {
          workingDirectory: acquired.checkoutPath,
          repositorySource: {
            acquisitionId: acquired.request.requestId,
            attempt: 1,
            sourceUrl: acquired.request.sourceUrl,
            canonicalRemote: acquired.canonicalRemote!,
            resolvedCommit: acquired.resolvedCommit!,
            acquiredAt: acquired.updatedAt,
          },
        };
      },
    },
  };
  await expect(
    h.service.attachRepository(
      'notes',
      {
        expectedIdentity: prepared.identity,
        expectedLocalProjectId: p.id,
        acquisitionId: acquired.request.requestId,
        useForCode: true,
      },
      deps,
    ),
  ).rejects.toThrow('Project changed');
  expect(
    bindings.findBinding(prepared.identity.id, acquired.canonicalRemote!),
  ).toBeUndefined();
  expect((await h.service.read('notes')).identity).toEqual(prepared.identity);
});

test('repository attachment refuses lost authority at the manifest rename while retaining an honest recoverable binding', async () => {
  const h = harness();
  await h.projects.createProject({ name: 'Notes', slug: 'notes' });
  const prepared = await h.service.read('notes');
  const project = h.storage.getProject('notes');
  const acquired: RepositoryAcquisition = {
    schemaVersion: 1,
    request: {
      requestId: randomUUID(),
      sourceUrl: 'https://git.example/acme/repo.git',
    },
    phase: 'ready',
    attempt: 1,
    checkoutPath: directory(),
    canonicalRemote: 'git.example/acme/repo',
    resolvedCommit: 'a'.repeat(40),
    updatedAt: '2026-10-22T00:00:00.000Z',
  };
  const bindings = new ProjectBindingsStore(h.home);
  let refusedAtRename = false;
  const deps = {
    bindings,
    acquisitions: {
      get: () => acquired,
      projectSource: async () => ({
        workingDirectory: acquired.checkoutPath,
        repositorySource: {
          acquisitionId: acquired.request.requestId,
          attempt: 1,
          sourceUrl: acquired.request.sourceUrl,
          canonicalRemote: acquired.canonicalRemote!,
          resolvedCommit: acquired.resolvedCommit!,
          acquiredAt: acquired.updatedAt,
        },
      }),
    },
    assertCurrent: () => {
      if (
        readdirSync(join(h.home, 'projects', 'notes')).some(
          (name) => name.startsWith('manifest.json.') && name.endsWith('.tmp'),
        )
      ) {
        refusedAtRename = true;
        throw new Error('Authority ended at publication');
      }
    },
  };
  const input = {
    expectedIdentity: prepared.identity,
    expectedLocalProjectId: project.id,
    acquisitionId: acquired.request.requestId,
    useForCode: false,
  };
  await expect(
    h.service.attachRepository('notes', input, deps),
  ).rejects.toThrow('Project storage mutation is unavailable');
  expect(refusedAtRename).toBe(true);
  expect((await h.service.read('notes')).identity).toEqual(prepared.identity);
  expect(
    bindings.findBinding(prepared.identity.id, acquired.canonicalRemote!)?.path,
  ).toBe(acquired.checkoutPath);
  const recovered = await h.service.attachRepository('notes', input, {
    ...deps,
    assertCurrent: () => {},
  });
  expect(
    recovered.identity.repos.some(
      (repo) => repo.id === acquired.canonicalRemote,
    ),
  ).toBe(true);
});
