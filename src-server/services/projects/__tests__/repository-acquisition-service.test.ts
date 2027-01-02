import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { devNull } from 'node:os';
import { join } from 'node:path';
import { NO_GLOBAL_GIT_CONFIG_ENV } from '@kontourai/station-shared/git-no-global-config';
import * as mutationLocks from '@kontourai/station-shared/lifecycle-events';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { createRepositoryAcquisitionRoutes } from '../../../routes/projects/repository-acquisition-routes.js';
import * as gitExec from '../../../utils/git-exec.js';
import { execGitSync } from '../../../utils/git-exec.js';
import { checkRepositoryConfig } from '../git-repository-config.js';
import { ProjectPlaceError, ProjectPlaces } from '../project-places.js';
import {
  RepositoryAcquisitionInputError,
  RepositoryAcquisitionService,
} from '../repository-acquisition-service.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const makeTempDir = trackTempDirs();
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
function fixture() {
  const home = makeTempDir('station-acquisition-');
  const source = join(home, 'mirror');
  execGitSync(['init', '--initial-branch=main', source]);
  writeFileSync(join(source, 'README.md'), 'first revision');
  execGitSync(['add', '.'], { cwd: source });
  execGitSync(
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      'commit',
      '-m',
      'seed',
    ],
    { cwd: source },
  );
  const commit = execGitSync(['rev-parse', 'HEAD'], {
    cwd: source,
    encoding: 'utf8',
  })
    .toString()
    .trim();
  return {
    home,
    source,
    commit,
    service: new RepositoryAcquisitionService(home),
  };
}

test('a clone without Git on the computer says so, and works once Git is there', async () => {
  const f = fixture();
  const request = { requestId: randomUUID(), sourceUrl: f.source };
  // Everything but git: Station's own file lock asks `ps`.
  const bin = makeTempDir('station-no-git-');
  if (process.platform !== 'win32') symlinkSync('/bin/ps', join(bin, 'ps'));
  vi.stubEnv('PATH', bin);
  const failed = await f.service.acquire(request);
  expect(failed).toMatchObject({
    phase: 'failed',
    cause: 'git-missing',
    error:
      "Git isn't installed on the Station computer. Install it, then try again.",
  });
  // The record is read back as it was written.
  expect(
    new RepositoryAcquisitionService(f.home).get(request.requestId),
  ).toEqual(failed);
  vi.unstubAllEnvs();
  const ready = await f.service.acquire(request, true);
  expect(ready.phase).toBe('ready');
  expect(ready.cause).toBeUndefined();
});

test.each([
  ['github.com', 'github-sign-in'],
  ['git.example.com', undefined],
  [undefined, undefined],
])(
  'a clone refused for want of a sign-in to %s is recorded with the cause %s',
  async (host, cause) => {
    const f = fixture();
    const original = gitExec.spawnCancellableGit;
    const spy = vi.spyOn(gitExec, 'spawnCancellableGit');
    spy.mockImplementation((...args) => {
      const run = original(...args);
      return {
        ...run,
        completed: run.completed
          .catch(() => {})
          .then(() => {
            throw new gitExec.GitCloneIncomplete(host);
          }),
      };
    });
    const request = { requestId: randomUUID(), sourceUrl: f.source };
    const failed = await f.service.acquire(request);
    spy.mockRestore();
    expect(failed.phase).toBe('failed');
    expect(failed.cause).toBe(cause);
    // The record is read back as it was written.
    expect(
      new RepositoryAcquisitionService(f.home).get(request.requestId),
    ).toEqual(failed);
  },
);

test('a real clone pins content and duplicate requests retain it after the source branch moves', async () => {
  const f = fixture();
  const request = {
    requestId: randomUUID(),
    sourceUrl: f.source,
    sourceRef: 'main',
  };
  const [first, duplicate] = await Promise.all([
    f.service.acquire(request),
    f.service.acquire(request),
  ]);
  expect(first.phase).toBe('ready');
  expect(duplicate).toEqual(first);
  expect(first.resolvedCommit).toBe(f.commit);
  expect(readFileSync(join(first.checkoutPath, 'README.md'), 'utf8')).toBe(
    'first revision',
  );
  writeFileSync(join(f.source, 'README.md'), 'second revision');
  execGitSync(['add', '.'], { cwd: f.source });
  execGitSync(
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      'commit',
      '-m',
      'move',
    ],
    { cwd: f.source },
  );
  const restarted = new RepositoryAcquisitionService(f.home);
  expect(await restarted.acquire(request)).toEqual(first);
  expect(
    execGitSync(['rev-parse', 'HEAD'], {
      cwd: first.checkoutPath,
      encoding: 'utf8',
    })
      .toString()
      .trim(),
  ).toBe(f.commit);
  await expect(
    restarted.acquire({ ...request, sourceRef: 'other' }),
  ).rejects.toThrow('different repository or ref');
});

const git = (cwd: string, ...args: string[]) =>
  execGitSync(args, { cwd, encoding: 'utf8' }).toString().trim();

test('a clone lies in a folder people find, on its branch, and follows the remote one', async () => {
  const f = fixture();
  execGitSync(['branch', 'draft'], { cwd: f.source });
  const parentDirectory = makeTempDir('station-clone-place-');
  const clone = (request: object = {}) =>
    f.service.acquire({
      requestId: randomUUID(),
      sourceUrl: f.source,
      projectName: 'Harbor map',
      parentDirectory,
      ...request,
    });
  const first = await clone();
  expect(first.checkoutPath).toBe(join(parentDirectory, 'harbor-map'));
  expect(first.workingDirectory).toBe(first.checkoutPath);
  expect(git(first.checkoutPath, 'status', '--porcelain', '--branch')).toBe(
    '## main...origin/main',
  );
  const second = await clone({ sourceRef: 'draft' });
  expect(second.checkoutPath).toBe(join(parentDirectory, 'harbor-map-2'));
  expect(git(second.checkoutPath, 'status', '--porcelain', '--branch')).toBe(
    '## draft...origin/draft',
  );
  execGitSync(['tag', 'v1'], { cwd: f.source });
  const tagged = await clone({ sourceRef: 'v1' });
  expect(git(tagged.checkoutPath, 'rev-parse', 'HEAD')).toBe(f.commit);
  // Nothing of the attempts stays, and the next one starts out here.
  expect(readdirSync(parentDirectory).sort()).toEqual([
    'harbor-map',
    'harbor-map-2',
    'harbor-map-3',
  ]);
  const next = await clone({
    parentDirectory: undefined,
    projectName: undefined,
  });
  expect(next.checkoutPath).toBe(join(parentDirectory, 'mirror'));
});

test.each(['-f', '--orphan=x', 'topic/one'])(
  'a clone stays on its branch and follows the remote one when it is called %s',
  async (name) => {
    const f = fixture();
    // Git's own commands refuse such a name; a repository can still have it.
    execGitSync(['update-ref', `refs/heads/${name}`, f.commit], {
      cwd: f.source,
    });
    execGitSync(['symbolic-ref', 'HEAD', `refs/heads/${name}`], {
      cwd: f.source,
    });
    const { phase, checkoutPath } = await f.service.acquire({
      requestId: randomUUID(),
      sourceUrl: f.source,
    });
    expect(phase).toBe('ready');
    expect(git(checkoutPath, 'symbolic-ref', 'HEAD')).toBe(
      `refs/heads/${name}`,
    );
    expect(
      git(
        checkoutPath,
        'for-each-ref',
        '--format=%(upstream)',
        `refs/heads/${name}`,
      ),
    ).toBe(`refs/remotes/origin/${name}`);
    expect(git(checkoutPath, 'status', '--porcelain')).toBe('');
    expect(readdirSync(checkoutPath)).toContain('README.md');
  },
);

test('a clone that fails leaves nothing where people look, and one refused place starts none', async () => {
  const f = fixture();
  const parentDirectory = makeTempDir('station-clone-place-');
  const requestId = randomUUID();
  const failed = await f.service.acquire({
    requestId,
    sourceUrl: f.source,
    // The clone is there, and only then turns out to be of no use.
    subdirectory: 'apps/missing',
    parentDirectory,
  });
  expect(failed).toMatchObject({ phase: 'failed' });
  expect(failed).not.toHaveProperty('cleanup');
  expect(readdirSync(parentDirectory)).toEqual([]);
  const inside = randomUUID();
  await expect(
    f.service.acquire({
      requestId: inside,
      sourceUrl: f.source,
      parentDirectory: f.home,
    }),
  ).rejects.toThrow('where Station keeps its own data');
  expect(f.service.get(inside)).toBeNull();
});

test('a clone whose access ends while it gets its place is not left under a Project’s name', async () => {
  const f = fixture();
  const parentDirectory = makeTempDir('station-clone-place-');
  const requestId = randomUUID();
  const service = new RepositoryAcquisitionService(f.home);
  await expect(
    service.acquire(
      { requestId, sourceUrl: f.source, parentDirectory },
      false,
      () => {
        if (existsSync(join(parentDirectory, 'mirror')))
          throw new Error('access ended');
      },
    ),
  ).rejects.toThrow('access ended');
  const attempt = `.station-clone-${requestId}-1`;
  expect(readdirSync(parentDirectory)).toEqual([attempt]);
  expect(service.get(requestId)?.checkoutPath).toBe(
    join(parentDirectory, attempt),
  );
  await service.reconcileInterrupted();
  expect(readdirSync(parentDirectory)).toEqual([]);
});

test('a folder that cannot be made ends the clone with the reason, and with nothing noted or left', async () => {
  const f = fixture();
  const parent = makeTempDir('station-clone-place-');
  // Gone between the look at the place and the clone: a full disk, a closed
  // folder and an unplugged drive end here in the same way.
  const places = new ProjectPlaces(f.home, () => []);
  vi.spyOn(places, 'prepareParent').mockResolvedValue(join(parent, 'gone'));
  const service = new RepositoryAcquisitionService(f.home, () => [], places);
  const requestId = randomUUID();
  await expect(
    service.acquire({ requestId, sourceUrl: f.source }),
  ).rejects.toThrow(new ProjectPlaceError('not-writable').message);
  expect(service.get(requestId)).toBeNull();
  expect(readdirSync(parent)).toEqual([]);
});

test.each(['moved', 'claimed'])(
  'a clone whose Station stops while it gets its place is finished or tried again: %s',
  async (stage) => {
    const f = fixture();
    const parentDirectory = makeTempDir('station-clone-place-');
    const request = {
      requestId: randomUUID(),
      sourceUrl: f.source,
      projectName: 'Harbor map',
      parentDirectory,
    };
    const receipt = join(
      f.home,
      'repository-acquisitions',
      request.requestId,
      'operation.json',
    );
    // What the receipt says from the start of the clone until it is ready.
    let before = '';
    const ready = await f.service.acquire(request, false, () => {
      if (!before && existsSync(receipt))
        before = readFileSync(receipt, 'utf8');
    });
    const attempt = JSON.parse(before).checkoutPath as string;
    writeFileSync(receipt, before);
    if (stage === 'claimed') {
      renameSync(ready.checkoutPath, attempt);
      // Only where an empty folder claims the name first.
      if (process.platform !== 'win32') mkdirSync(ready.checkoutPath);
    } else writeFileSync(join(ready.checkoutPath, 'mine.txt'), 'kept');

    const restarted = new RepositoryAcquisitionService(f.home);
    expect(restarted.get(request.requestId)?.phase).toBe('acquiring');
    await restarted.reconcileInterrupted();
    const after = restarted.get(request.requestId);
    if (stage === 'moved') {
      expect(after).toMatchObject({
        phase: 'ready',
        checkoutPath: join(parentDirectory, 'harbor-map'),
        workingDirectory: join(parentDirectory, 'harbor-map'),
        resolvedCommit: f.commit,
      });
      expect(readdirSync(parentDirectory)).toEqual(['harbor-map']);
      expect(
        readFileSync(join(parentDirectory, 'harbor-map', 'mine.txt'), 'utf8'),
      ).toBe('kept');
    } else {
      expect(after).toMatchObject({ phase: 'failed', interrupted: true });
      expect((await restarted.acquire(request, true)).checkoutPath).toBe(
        join(parentDirectory, 'harbor-map'),
      );
    }
  },
);

test('failed acquisition is durable and an explicit retry uses a new directory without overwriting prior files', async () => {
  const f = fixture();
  const request = {
    requestId: randomUUID(),
    sourceUrl: f.source,
    sourceRef: 'later',
  };
  const failed = await f.service.acquire(request);
  expect(failed.phase).toBe('failed');
  expect(failed.resolvedCommit).toBeUndefined();
  expect(
    new RepositoryAcquisitionService(f.home).get(request.requestId),
  ).toEqual(failed);
  execGitSync(['branch', 'later'], { cwd: f.source });
  expect(await f.service.acquire(request)).toEqual(failed);
  const retried = await f.service.acquire(request, true);
  expect(retried.phase).toBe('ready');
  expect(retried.checkoutPath).not.toBe(failed.checkoutPath);
  expect(retried.resolvedCommit).toBe(f.commit);
});

test('an interrupted receipt is held until explicit retry and the earlier checkout is preserved', async () => {
  const f = fixture();
  const request = { requestId: randomUUID(), sourceUrl: f.source };
  const ready = await f.service.acquire(request);
  expect(ready.phase).toBe('ready');
  const operationPath = join(
    f.home,
    'repository-acquisitions',
    request.requestId,
    'operation.json',
  );
  const interrupted = {
    ...ready,
    phase: 'acquiring',
    // Station stopped after the clone got its place and before it was noted.
    checkoutPath: join(
      `${f.home}-projects`,
      `.station-clone-${request.requestId}-1`,
    ),
    resolvedCommit: undefined,
    canonicalRemote: undefined,
  };
  writeFileSync(operationPath, JSON.stringify(interrupted));
  writeFileSync(
    join(ready.checkoutPath, 'README.md'),
    'edits after acquisition',
  );
  const restarted = new RepositoryAcquisitionService(f.home);
  expect((await restarted.acquire(request)).phase).toBe('acquiring');
  const retry = await restarted.acquire(request, true);
  expect(retry.phase).toBe('ready');
  expect(readFileSync(join(ready.checkoutPath, 'README.md'), 'utf8')).toBe(
    'edits after acquisition',
  );
  expect(readFileSync(join(retry.checkoutPath, 'README.md'), 'utf8')).toBe(
    'first revision',
  );
  writeFileSync(operationPath, '{}');
  await expect(restarted.acquire(request, true)).rejects.toThrow(
    'receipt is corrupt',
  );
  expect(readFileSync(operationPath, 'utf8')).toBe('{}');
});

test.each([
  'https://[broken/repo',
  'https://token@github.com/org/repo.git',
  'https://github.com/org/repo.git?token=private',
  'ext::sh -c touch marker',
  'file:///tmp/repo',
  'relative/repo',
])(
  'refuses unsupported or credential-bearing source %s before creating a receipt',
  async (sourceUrl) => {
    const f = fixture();
    const requestId = randomUUID();
    await expect(f.service.acquire({ requestId, sourceUrl })).rejects.toThrow(
      RepositoryAcquisitionInputError,
    );
    expect(f.service.get(requestId)).toBeNull();
  },
);

test('acquisition checks out repository bytes without running installed global filters', async () => {
  const f = fixture();
  const marker = join(f.home, 'filter-executed');
  writeFileSync(
    join(f.source, '.gitattributes'),
    'README.md filter=acquisition-review\n',
  );
  execGitSync(['add', '.'], { cwd: f.source });
  execGitSync(
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      'commit',
      '-m',
      'select installed filter',
    ],
    { cwd: f.source },
  );
  const config = join(f.home, 'global-config');
  writeFileSync(
    config,
    // Forward slashes: a backslash starts an escape in a git config value, so
    // a Windows path would make the whole file unreadable.
    `[filter "acquisition-review"]\n  smudge = "touch '${marker.replaceAll('\\', '/')}'; cat"\n`,
  );
  vi.stubEnv('GIT_CONFIG_GLOBAL', config);
  const acquired = await f.service.acquire({
    requestId: randomUUID(),
    sourceUrl: f.source,
  });
  expect(acquired.phase).toBe('ready');
  expect(existsSync(marker)).toBe(false);
  expect(readFileSync(join(acquired.checkoutPath, 'README.md'), 'utf8')).toBe(
    'first revision',
  );
});

test('monorepo acquisition retains the root receipt and verifies the selected starting directory again before creation', async () => {
  const f = fixture();
  mkdirSync(join(f.source, 'apps', 'web'), { recursive: true });
  writeFileSync(join(f.source, 'apps', 'web', 'README.md'), 'web application');
  execGitSync(['add', '.'], { cwd: f.source });
  execGitSync(
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      'commit',
      '-m',
      'monorepo',
    ],
    { cwd: f.source },
  );
  const request = {
    requestId: randomUUID(),
    sourceUrl: f.source,
    subdirectory: 'apps/web',
  };
  const record = await f.service.acquire(request);
  expect(record.phase).toBe('ready');
  expect(record.workingDirectory).toBe(
    join(record.checkoutPath, 'apps', 'web'),
  );
  const selected = await f.service.projectSource(
    request.requestId,
    record.workingDirectory,
  );
  expect(selected.workingDirectory).toBe(record.workingDirectory);
  expect(selected.repositorySource.subdirectory).toBe('apps/web');
  const storage = new FileStorageAdapter(f.home);
  const now = new Date().toISOString();
  await storage.createProject({
    id: randomUUID(),
    slug: 'monorepo',
    name: 'Monorepo',
    createdAt: now,
    updatedAt: now,
    ...selected,
  });
  expect(
    new FileStorageAdapter(f.home).getProject('monorepo').repositorySource
      ?.subdirectory,
  ).toBe('apps/web');
  await expect(
    f.service.projectSource(request.requestId, record.checkoutPath),
  ).rejects.toThrow('no longer matches');
  rmSync(join(record.checkoutPath, 'apps', 'web'), { recursive: true });
  symlinkSync(f.source, join(record.checkoutPath, 'apps', 'web'), 'dir');
  await expect(f.service.projectSource(request.requestId)).rejects.toThrow(
    'subdirectory is unavailable',
  );
});

test.each([
  '../outside',
  '/absolute',
  'apps/../web',
  'apps\\web',
  '.git',
  'apps//web',
])(
  'rejects unsafe repository subdirectory %s before cloning',
  async (subdirectory) => {
    const f = fixture();
    await expect(
      f.service.acquire({
        requestId: randomUUID(),
        sourceUrl: f.source,
        subdirectory,
      }),
    ).rejects.toBeInstanceOf(RepositoryAcquisitionInputError);
  },
);

test('missing repository subdirectory leaves a durable failed acquisition instead of silently using the root', async () => {
  const f = fixture();
  const request = {
    requestId: randomUUID(),
    sourceUrl: f.source,
    subdirectory: 'missing',
  };
  const record = await f.service.acquire(request);
  expect(record.phase).toBe('failed');
  expect(f.service.get(request.requestId)).toEqual(record);
});

test('durable cancellation wins against an in-flight clone and cannot be retried or bound after restart', async () => {
  const f = fixture();
  const request = { requestId: randomUUID(), sourceUrl: f.source };
  const original = gitExec.spawnCancellableGit;
  const cloned = deferred<void>();
  const resume = deferred<void>();
  vi.spyOn(gitExec, 'spawnCancellableGit').mockImplementation((...args) => {
    const run = original(...args);
    return {
      ...run,
      completed: run.completed.then(async () => {
        cloned.resolve();
        await resume.promise;
      }),
    };
  });
  const pending = f.service.acquire(request);
  await cloned.promise;
  const otherProcess = new RepositoryAcquisitionService(f.home);
  const cancelling = otherProcess.cancel(request.requestId);
  try {
    await expect
      .poll(() => otherProcess.get(request.requestId)?.phase)
      .toBe('cancelled');
    expect(
      existsSync(
        join(otherProcess.get(request.requestId)!.checkoutPath, '.git'),
      ),
    ).toBe(true);
  } finally {
    resume.resolve();
    await pending;
  }
  const cancelled = await cancelling;
  expect(cancelled?.phase).toBe('cancelled');
  expect(existsSync(cancelled!.checkoutPath)).toBe(false);
  expect((await pending).phase).toBe('cancelled');
  expect((await f.service.acquire(request, true)).phase).toBe('cancelled');
  const restarted = new RepositoryAcquisitionService(f.home);
  expect(restarted.get(request.requestId)?.phase).toBe('cancelled');
  await expect(restarted.projectSource(request.requestId)).rejects.toThrow(
    'Acquire and verify',
  );
  expect((await restarted.cancel(request.requestId))?.phase).toBe('cancelled');
});

test('cancelling a completed checkout refuses without revoking its verified receipt or deleting files', async () => {
  const f = fixture();
  const request = { requestId: randomUUID(), sourceUrl: f.source };
  const ready = await f.service.acquire(request);
  await expect(f.service.cancel(request.requestId)).rejects.toThrow(
    'already available',
  );
  expect(f.service.get(request.requestId)).toEqual(ready);
  expect(readFileSync(join(ready.checkoutPath, 'README.md'), 'utf8')).toBe(
    'first revision',
  );
  expect(await f.service.cancel(randomUUID())).toBeNull();
});

test('cancellation rechecks authority after waiting for publication and leaves the receipt untouched on revocation', async () => {
  const f = fixture();
  const request = {
    requestId: randomUUID(),
    sourceUrl: f.source,
    sourceRef: 'missing',
  };
  const failed = await f.service.acquire(request);
  expect(failed.phase).toBe('failed');
  const release = await acquireFileMutationLockAsync(
    join(
      f.home,
      'repository-acquisitions',
      request.requestId,
      'publication.mutation',
    ),
  );
  let allowed = true;
  const cancellation = f.service.cancel(request.requestId, () => {
    if (!allowed) throw new Error('Authority ended');
  });
  allowed = false;
  await release();
  await expect(cancellation).rejects.toThrow('Authority ended');
  expect(f.service.get(request.requestId)).toEqual(failed);
});

test('matching retained checkouts are explicitly reverified without cloning and drift refuses without overwriting edits', async () => {
  const f = fixture();
  const acquired = await f.service.acquire({
    requestId: randomUUID(),
    sourceUrl: f.source,
    sourceRef: 'main',
  });
  const observed = vi.spyOn(gitExec, 'execGit');
  const candidates = await f.service.findReusable(
    { sourceUrl: f.source, sourceRef: 'main' },
    () => {},
  );
  expect(candidates.map((x) => x.request.requestId)).toEqual([
    acquired.request.requestId,
  ]);
  expect(
    await f.service.findReusable(
      { sourceUrl: f.source, sourceRef: 'other' },
      () => {},
    ),
  ).toEqual([]);
  expect(
    await f.service.findReusable(
      { sourceUrl: f.source, sourceRef: 'main', subdirectory: 'apps' },
      () => {},
    ),
  ).toEqual([]);
  const reused = await f.service.reuse(acquired.request.requestId, () => {});
  expect(reused.checkoutPath).toBe(acquired.checkoutPath);
  expect(reused.resolvedCommit).toBe(f.commit);
  expect(observed.mock.calls.some(([args]) => args.includes('clone'))).toBe(
    false,
  );
  writeFileSync(join(acquired.checkoutPath, 'README.md'), 'operator edits');
  await expect(
    f.service.reuse(acquired.request.requestId, () => {}),
  ).rejects.toThrow('changed or could not be verified');
  expect(readFileSync(join(acquired.checkoutPath, 'README.md'), 'utf8')).toBe(
    'operator edits',
  );
});

function mounted(f: ReturnType<typeof fixture>, current: () => boolean) {
  const app = new Hono().route(
    '/',
    createRepositoryAcquisitionRoutes(f.service, current),
  );
  return {
    app,
    acquire: (request: { requestId: string; sourceUrl: string }) =>
      app.request('/repository-acquisitions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      }),
  };
}

test.each(['operation', 'publication'])(
  'mounted acquisition loses authority during %s lock wait without launching Git',
  async (lock) => {
    const f = fixture();
    const request = { requestId: randomUUID(), sourceUrl: f.source };
    const directory = join(
      f.home,
      'repository-acquisitions',
      request.requestId,
    );
    mkdirSync(directory, { recursive: true });
    const release = await acquireFileMutationLockAsync(
      join(directory, `${lock}.mutation`),
    );
    let allowed = true;
    let admitted!: () => void;
    const admission = new Promise<void>((resolve) => {
      admitted = resolve;
    });
    const originalLock = mutationLocks.acquireFileMutationLockAsync;
    vi.spyOn(mutationLocks, 'acquireFileMutationLockAsync').mockImplementation(
      (path, ...options) => {
        const pending = originalLock(path, ...options);
        if (path === join(directory, `${lock}.mutation`)) admitted();
        return pending;
      },
    );
    const route = mounted(f, () => allowed);
    const git = vi.spyOn(gitExec, 'execGit');
    const pending = route.acquire(request);
    await admission;
    allowed = false;
    await release();
    const response = await pending;
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain(directory);
    expect(git).not.toHaveBeenCalled();
    expect(f.service.get(request.requestId)).toBeNull();
    allowed = true;
    const renewed = await route.acquire(request);
    expect(renewed.status).toBe(200);
    expect(
      ((await renewed.json()) as { data: { phase: string } }).data.phase,
    ).toBe('ready');
  },
);

test('an admitted clone settles after its browser response disconnects', async () => {
  const f = fixture();
  const route = mounted(f, () => true);
  const controller = new AbortController();
  const original = gitExec.spawnCancellableGit;
  const cloned = deferred<void>();
  const resume = deferred<void>();
  vi.spyOn(gitExec, 'spawnCancellableGit').mockImplementation((...args) => {
    const run = original(...args);
    return {
      ...run,
      completed: run.completed.then(async () => {
        cloned.resolve();
        await resume.promise;
      }),
    };
  });
  const requestId = randomUUID();
  const pending = route.app.request('/repository-acquisitions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId, sourceUrl: f.source }),
    signal: controller.signal,
  });
  await cloned.promise;
  controller.abort();
  resume.resolve();
  expect((await pending).status).toBe(403);
  const inspected = await route.app.request(
    `/repository-acquisitions/${requestId}`,
  );
  expect(await inspected.json()).toMatchObject({
    success: true,
    data: { phase: 'ready', resolvedCommit: f.commit },
  });
});

test('mounted clone revocation preserves uncertain bytes and exact explicit retry recovers with renewed authority', async () => {
  const f = fixture();
  const request = { requestId: randomUUID(), sourceUrl: f.source };
  let allowed = true;
  const route = mounted(f, () => allowed);
  const original = gitExec.spawnCancellableGit;
  const cloned = deferred<void>();
  const hold = deferred<void>();
  const git = vi
    .spyOn(gitExec, 'spawnCancellableGit')
    .mockImplementation((...args) => {
      const run = original(...args);
      return {
        ...run,
        completed: run.completed.then(async () => {
          cloned.resolve();
          await hold.promise;
        }),
      };
    });
  const pending = route.acquire(request);
  await cloned.promise;
  allowed = false;
  hold.resolve();
  const refused = await pending;
  expect(refused.status).toBe(403);
  expect(await refused.text()).not.toContain(f.home);
  expect(git.mock.calls).toHaveLength(1);
  const uncertain = new RepositoryAcquisitionService(f.home).get(
    request.requestId,
  )!;
  expect(uncertain.phase).toBe('acquiring');
  expect(existsSync(join(uncertain.checkoutPath, '.git'))).toBe(true);
  expect(existsSync(join(uncertain.checkoutPath, 'README.md'))).toBe(false);
  expect(
    (await route.app.request(`/repository-acquisitions/${request.requestId}`))
      .status,
  ).toBe(403);
  expect(
    (
      await route.app.request(
        `/repository-acquisitions/${request.requestId}/retry`,
        { method: 'POST' },
      )
    ).status,
  ).toBe(403);
  allowed = true;
  const duplicate = await route.acquire(request);
  expect(((await duplicate.json()) as { data: unknown }).data).toEqual(
    uncertain,
  );
  expect(git.mock.calls).toHaveLength(1);
  const recovered = await route.app.request(
    `/repository-acquisitions/${request.requestId}/retry`,
    { method: 'POST' },
  );
  const ready = (
    (await recovered.json()) as {
      data: NonNullable<ReturnType<RepositoryAcquisitionService['get']>>;
    }
  ).data;
  expect(ready.phase).toBe('ready');
  expect(ready.request).toEqual(request);
  expect(ready.attempt).toBe(2);
  expect(ready.resolvedCommit).toBe(f.commit);
  expect(ready.checkoutPath).not.toBe(uncertain.checkoutPath);
  expect(existsSync(join(uncertain.checkoutPath, '.git'))).toBe(true);
  expect(readFileSync(join(ready.checkoutPath, 'README.md'), 'utf8')).toBe(
    'first revision',
  );
});

test.each(['create', 'inspect', 'cancel', 'retry'])(
  'mounted %s metadata is withheld on revocation before body release',
  async (action) => {
    const f = fixture();
    let allowed = true;
    const route = mounted(f, () => allowed);
    const request = {
      requestId: randomUUID(),
      sourceUrl: f.source,
      sourceRef: 'missing',
    };
    if (action !== 'create') await f.service.acquire(request);
    const response =
      action === 'create'
        ? await route.acquire(request)
        : await route.app.request(
            `/repository-acquisitions/${request.requestId}${action === 'inspect' ? '' : `/${action}`}`,
            { method: action === 'inspect' ? 'GET' : 'POST' },
          );
    expect(response.status).toBe(200);
    allowed = false;
    await expect(response.text()).rejects.toThrow('authorization ended');
  },
);

const slashed = (path: string) => path.replaceAll('\\', '/');
/** A shell command that records it ran, then passes the file through. */
const smudgeTo = (marker: string) => `touch '${slashed(marker)}'; cat`;
/**
 * The spelling the host reads as a config variable's name. Windows compares
 * names without case, and Node keeps the parent's spelling, so a lowercase
 * `git_config_global` is the case that matters there; elsewhere git reads only
 * the upper-case one.
 */
const spell = (name: string) =>
  process.platform === 'win32' ? name.toLowerCase() : name;

/** Commit `.gitattributes` that routes files to named filter drivers. */
function selectFilters(source: string, files: Record<string, string>) {
  writeFileSync(
    join(source, '.gitattributes'),
    `${Object.entries(files)
      .map(([file, filter]) => `${file} filter=${filter}`)
      .join('\n')}\n`,
  );
  for (const file of Object.keys(files)) {
    if (file !== 'README.md') writeFileSync(join(source, file), `${file}\n`);
  }
  execGitSync(['add', '.'], { cwd: source });
  execGitSync(
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      'commit',
      '-m',
      'select filters',
    ],
    { cwd: source },
  );
}

/**
 * A user's global git configuration planted where git looks for it: a
 * ~/.gitconfig (HOME and USERPROFILE) carrying an obvious key, a filter that
 * writes a marker when a file is checked out, an unconditional include and an
 * includeIf that matches every repository, and a hooks path holding a REAL
 * `post-checkout` hook that writes its own marker. If any step read it, a
 * marker or the key would show.
 */
function plantGlobalConfig(root: string, filterMarker: string) {
  const home = join(root, 'planted-home');
  const hooks = join(home, 'hooks');
  const hookMarker = join(root, 'planted-hook-ran');
  mkdirSync(hooks, { recursive: true });
  writeFileSync(
    join(hooks, 'post-checkout'),
    `#!/bin/sh\ntouch '${slashed(hookMarker)}'\n`,
  );
  chmodSync(join(hooks, 'post-checkout'), 0o755);
  writeFileSync(
    join(home, 'included.gitconfig'),
    `[filter "acquisition-review"]\n  smudge = "${smudgeTo(filterMarker)}"\n`,
  );
  writeFileSync(
    join(home, '.gitconfig'),
    [
      '[user]',
      '  name = PLANTED-GLOBAL',
      '[core]',
      `  hooksPath = ${slashed(hooks)}`,
      '[include]',
      `  path = ${slashed(join(home, 'included.gitconfig'))}`,
      '[includeIf "gitdir:**"]',
      `  path = ${slashed(join(home, 'included.gitconfig'))}`,
      '',
    ].join('\n'),
  );
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('XDG_CONFIG_HOME', join(home, 'xdg'));
  return { home, hookMarker };
}

/**
 * The argv of every top-level git process whose configuration included the
 * planted global file, from a Trace2 event log. Trace2 reports each config
 * value it is asked to (`GIT_TRACE2_CONFIG_PARAMS`) with the scope it came
 * from, for the process and the git processes it spawned.
 */
function processesThatReadThePlant(traceFile: string): string[][] {
  if (!existsSync(traceFile)) return [];
  const argvOf = new Map<string, string[]>();
  const readers = new Set<string>();
  for (const line of readFileSync(traceFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const event = JSON.parse(line) as Record<string, unknown>;
    const sid = String(event.sid);
    const root = sid.split('/')[0];
    if (event.event === 'start' && sid === root)
      argvOf.set(root, (event.argv as string[]).slice(1));
    if (
      event.event === 'def_param' &&
      event.scope === 'global' &&
      event.value === 'PLANTED-GLOBAL'
    )
      readers.add(root);
  }
  return [...readers].map((root) => argvOf.get(root) ?? ['<unknown>']);
}
const traceReads = (traceFile: string) => {
  vi.stubEnv('GIT_TRACE2_EVENT', traceFile);
  vi.stubEnv('GIT_TRACE2_CONFIG_PARAMS', 'user.name');
};

test('a planted global git config is read by no offline acquisition git step, and a real local clone is ready (#5721)', async () => {
  const f = fixture();
  const filterMarker = join(f.home, 'planted-filter-ran');
  selectFilters(f.source, { 'README.md': 'acquisition-review' });
  const { home: planted, hookMarker } = plantGlobalConfig(f.home, filterMarker);

  // Controls: with the planted config readable, real git DOES run its filter
  // and its hook on a plain clone, so the planted config is effective in this
  // environment and the absences below prove something.
  const control = join(f.home, 'control-checkout');
  // Plain git, not Station's hardened wrapper, which would also decline file clones.
  execFileSync('git', ['clone', '--no-local', f.source, control], {
    windowsHide: true,
    stdio: 'ignore',
  });
  expect(existsSync(filterMarker), 'control: the planted filter ran').toBe(
    true,
  );
  expect(existsSync(hookMarker), 'control: the planted hook ran').toBe(true);
  rmSync(filterMarker);
  rmSync(hookMarker);
  expect(
    execFileSync('git', ['config', '--get', 'user.name'], {
      cwd: control,
      encoding: 'utf8',
      windowsHide: true,
    }).trim(),
  ).toBe('PLANTED-GLOBAL');

  const seen: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = [];
  const real = gitExec.execGit;
  vi.spyOn(gitExec, 'execGit').mockImplementation((args, options) => {
    seen.push({ args: [...args], env: { ...(options?.env ?? {}) } });
    return real(args, options);
  });
  const acquireTrace = join(f.home, 'acquire.trace2');
  traceReads(acquireTrace);

  const acquired = await f.service.acquire({
    requestId: randomUUID(),
    sourceUrl: f.source,
    sourceRef: 'main',
  });

  // Real git, a real local clone: ready on every host, including Windows,
  // where the null device is not a file Git can open as configuration.
  expect(acquired.phase).toBe('ready');
  expect(readFileSync(join(acquired.checkoutPath, 'README.md'), 'utf8')).toBe(
    'first revision',
  );
  // Nothing the planted config says took effect: not its filter, not its hook.
  expect(existsSync(filterMarker)).toBe(false);
  expect(existsSync(hookMarker)).toBe(false);
  expect(existsSync(join(planted, 'hook-ran'))).toBe(false);

  // Every step but two says no global config, in so many words: an empty
  // global file, never the null device, never a file. The two that keep the
  // account's configuration are the clone and the first remote read.
  const keepsAccount = (step: { args: string[] }) =>
    step.args.includes('clone');
  const firstRemoteRead = seen.findIndex((step) =>
    step.args.includes('remote'),
  );
  expect(
    firstRemoteRead,
    'the clone identity read happened',
  ).toBeGreaterThanOrEqual(0);
  seen.forEach((step, index) => {
    const label = step.args.filter((arg) => !arg.startsWith('-')).join(' ');
    if (keepsAccount(step) || index === firstRemoteRead) {
      expect(step.env.GIT_CONFIG_GLOBAL, label).toBeUndefined();
    } else {
      expect(step.env.GIT_CONFIG_GLOBAL, label).toBe('');
      expect(step.env.GIT_CONFIG_NOSYSTEM, label).toBe('1');
    }
    expect(Object.values(step.env)).not.toContain(devNull);
  });
  expect(
    seen.filter((step) => step.env.GIT_CONFIG_GLOBAL === '').length,
  ).toBeGreaterThanOrEqual(3);

  // And real git agrees: of the processes Station ran, only the clone, the
  // first remote read and the settings reads that precede them (`config
  // --get-regexp`, which only a network-class command triggers) loaded the
  // planted file. A rev-parse, a config listing and the checkout did not.
  const acquireReaders = processesThatReadThePlant(acquireTrace);
  expect(acquireReaders.length).toBeGreaterThan(0);
  for (const argv of acquireReaders)
    expect(
      argv.some((arg) => ['clone', 'remote', '--get-regexp'].includes(arg)),
      `an offline step read the planted config: ${argv.join(' ')}`,
    ).toBe(true);

  // Reuse (the other call site) reads none of it, in any process.
  const reuseTrace = join(f.home, 'reuse.trace2');
  traceReads(reuseTrace);
  seen.length = 0;
  const reused = await f.service.reuse(acquired.request.requestId, () => {});
  expect(reused.phase).toBe('ready');
  expect(seen.length).toBeGreaterThanOrEqual(5);
  for (const step of seen)
    expect(step.env.GIT_CONFIG_GLOBAL, step.args.join(' ')).toBe('');
  expect(existsSync(reuseTrace), 'reuse ran git under the trace').toBe(true);
  expect(processesThatReadThePlant(reuseTrace)).toEqual([]);
  expect(existsSync(filterMarker)).toBe(false);
  expect(existsSync(hookMarker)).toBe(false);
  // Last, because this plain read of the checkout loads the planted file
  // itself and would show in the traces above.
  expect(
    execGitSync(['config', '--local', '--list'], {
      cwd: acquired.checkoutPath,
      encoding: 'utf8',
    })
      .toString()
      .includes('PLANTED'),
  ).toBe(false);
});

test('inherited git config variables, in the spelling the host reads, reach no acquisition step', async () => {
  const f = fixture();
  const markers = {
    pair: join(f.home, 'pair-ran'),
    parameters: join(f.home, 'parameters-ran'),
    global: join(f.home, 'global-ran'),
  };
  selectFilters(f.source, {
    'README.md': 'f-pair',
    'b.txt': 'f-parameters',
    'c.txt': 'f-global',
  });
  const elsewhere = join(f.home, 'elsewhere.gitconfig');
  writeFileSync(
    elsewhere,
    `[filter "f-global"]\n  smudge = "${smudgeTo(markers.global)}"\n`,
  );
  const quoted = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  vi.stubEnv(spell('GIT_CONFIG_COUNT'), '1');
  vi.stubEnv(spell('GIT_CONFIG_KEY_0'), 'filter.f-pair.smudge');
  vi.stubEnv(spell('GIT_CONFIG_VALUE_0'), smudgeTo(markers.pair));
  vi.stubEnv(
    spell('GIT_CONFIG_PARAMETERS'),
    quoted(`filter.f-parameters.smudge=${smudgeTo(markers.parameters)}`),
  );
  vi.stubEnv(spell('GIT_CONFIG_GLOBAL'), elsewhere);
  // The legacy single-file selector: `git config` reads only this file.
  const alternate = join(f.home, 'alternate.gitconfig');
  writeFileSync(
    alternate,
    `[alt]
  inherited = VISIBLE
`,
  );
  vi.stubEnv(spell('GIT_CONFIG'), alternate);

  // Control: plain git in this environment runs all three filters.
  const control = join(f.home, 'control-checkout');
  execFileSync('git', ['clone', '--no-local', f.source, control], {
    windowsHide: true,
    stdio: 'ignore',
  });
  for (const [name, marker] of Object.entries(markers))
    expect(existsSync(marker), `control: the ${name} filter ran`).toBe(true);
  for (const marker of Object.values(markers)) rmSync(marker);

  const acquired = await f.service.acquire({
    requestId: randomUUID(),
    sourceUrl: f.source,
    sourceRef: 'main',
  });
  expect(acquired.phase).toBe('ready');
  for (const file of ['README.md', 'b.txt', 'c.txt'])
    expect(existsSync(join(acquired.checkoutPath, file)), file).toBe(true);
  for (const [name, marker] of Object.entries(markers))
    expect(existsSync(marker), `the ${name} filter did not run`).toBe(false);

  // Reuse verification (a status over a rebuilt index) sees none of it either.
  const reused = await f.service.reuse(acquired.request.requestId, () => {});
  expect(reused.phase).toBe('ready');

  // The inspection still sees the checkout's OWN scopes, not the legacy file:
  // a key it refuses, set in the checkout's config, must be found, while plain
  // git with the same environment lists the alternate file instead.
  execGitSync(['config', '--local', 'filter.review.clean', 'cat'], {
    cwd: acquired.checkoutPath,
  });
  const plainList = execFileSync('git', ['config', '--list'], {
    cwd: acquired.checkoutPath,
    encoding: 'utf8',
    windowsHide: true,
  });
  expect(plainList).toContain('alt.inherited=VISIBLE');
  expect(plainList).not.toContain('filter.review.clean');
  const verdict = await checkRepositoryConfig(
    acquired.checkoutPath,
    'read',
    [],
    { ...NO_GLOBAL_GIT_CONFIG_ENV },
  );
  expect(verdict).toMatchObject({
    ok: false,
    code: 'repository-config-refused',
  });
  expect(verdict.ok ? [] : (verdict as { keys?: string[] }).keys).toContain(
    'filter.review.clean',
  );
  for (const [name, marker] of Object.entries(markers))
    expect(existsSync(marker), `reuse: the ${name} filter did not run`).toBe(
      false,
    );
});
