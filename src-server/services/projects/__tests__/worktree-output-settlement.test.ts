/**
 * #4771: settling a worktree Session's output, over real repositories in
 * temporary directories and a real orchestration SQLite store. The forge is
 * the only fake: a pull request provider answering by identity.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { OwnerIdentity } from '@kontourai/monument';
import type {
  IPullRequestProvider,
  PullRequest,
} from '@kontourai/station-contracts/pull-request-provider';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import {
  WORKTREE_DISCARD_REFUSAL_DETAIL,
  type WorktreeDiscardInspection,
  type WorktreeSessionMetadata,
} from '@kontourai/station-contracts/workspace-isolation';
import { exactProcessIdentity } from '@kontourai/station-shared/process-identity';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { gitPath } from '../../../__test-utils__/git-path.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createWorktreeOutputSettlementRoutes } from '../../../routes/orchestration/worktree-output-settlement.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { EventStore } from '../../orchestration/event-store.js';
import type { WorktreeOutputSettlementStore } from '../../orchestration/worktree-output-settlement-store.js';
import {
  separateCopiesOf,
  WorktreeOutputSettlementService,
} from '../worktree-output-settlement-service.js';
import {
  defaultTaskWorktreePath,
  SpawnGitCommandRunner,
  WorktreeProvisioningService,
  WorktreeRemovalError,
} from '../worktree-provisioning-service.js';
import { leftRefs, namedRefs } from '../worktree-unsaved-work.js';

// Windows lists a folder that a cloud drive keeps as a link (libuv's
// `fs__scandir` says so of every special folder). No test can make one, so
// here the listing says it of any folder with this name.
const CLOUD_FOLDER = 'kept-by-a-cloud-drive';
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    readdir: async (...args: Parameters<typeof real.readdir>) => {
      const entries = (await real.readdir(...args)) as unknown as Dirent[];
      for (const entry of entries)
        if (typeof entry === 'object' && entry.name === CLOUD_FOLDER) {
          entry.isSymbolicLink = () => true;
          entry.isDirectory = () => false;
        }
      return entries;
    },
  };
});

const makeTempDir = trackTempDirs();
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Station Test',
  GIT_AUTHOR_EMAIL: 'test@station.invalid',
  GIT_COMMITTER_NAME: 'Station Test',
  GIT_COMMITTER_EMAIL: 'test@station.invalid',
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: ENV,
    windowsHide: true,
  }).trim();
}

const branchExists = (repo: string, branch: string) => {
  try {
    git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
    return true;
  } catch {
    return false;
  }
};

const OWNER = { kind: 'person', id: 'human:test:owner' } as const;
const allowed = () => true;
const OTHER = { kind: 'person', id: 'human:test:other' } as const;

function repository(name = 'repo') {
  const parent = realpathSync(makeTempDir('worktree-settlement-'));
  const repo = join(parent, name);
  mkdirSync(repo);
  git(repo, 'init', '--quiet', '--initial-branch=main');
  writeFileSync(join(repo, 'README.md'), 'project\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '--quiet', '-m', 'initial');
  return { parent, repo };
}

async function sessionWorktree(
  repo: string,
  sessionId: string,
  options: { commit?: boolean; cleanup?: boolean } = {},
): Promise<{ metadata: WorktreeSessionMetadata; head: string }> {
  const metadata = await new WorktreeProvisioningService().provision({
    repoPath: repo,
    threadId: sessionId,
    providerKind: 'codex',
    isolation: {
      mode: 'worktree',
      policy: { cleanupOnCompletion: options.cleanup === true },
    },
  });
  if (!metadata) throw new Error('no worktree');
  if (options.commit !== false) {
    writeFileSync(join(metadata.path, `${sessionId}.txt`), `${sessionId}\n`);
    git(metadata.path, 'add', '.');
    git(metadata.path, 'commit', '--quiet', '-m', `work of ${sessionId}`);
  }
  return { metadata, head: git(metadata.path, 'rev-parse', 'HEAD') };
}

function storeAt(path: string): WorktreeOutputSettlementStore {
  const events = new EventStore(path);
  closers.push(async () => {
    await events.close();
  });
  return events.worktreeOutputSettlementStore();
}

function pullRequests(read: () => Partial<PullRequest> | undefined) {
  const provider = {
    id: 'github',
    canServeHost: (host: string) => host === 'github.com',
    getPullRequestByIdentity: async () => {
      const data = read();
      return data
        ? {
            available: true,
            data: {
              provider: 'github',
              host: 'github.com',
              repository: { owner: 'acme', name: 'repo' },
              ref: '7',
              url: 'https://github.com/acme/repo/pull/7',
              title: 'work',
              body: null,
              state: 'OPEN',
              author: { login: 'someone' },
              sourceBranch: '',
              targetBranch: 'main',
              commits: 1,
              reviewStatus: 'NONE',
              comments: 0,
              nativeId: 'PR_7',
              mergeability: 'unknown',
              ...data,
            },
          }
        : { available: false, reason: 'not found' };
    },
  } as unknown as IPullRequestProvider;
  return () => [provider];
}

const PULL_REQUEST = {
  provider: 'github',
  host: 'github.com',
  repository: { owner: 'acme', name: 'repo' },
  ref: '7',
};

function fixture(
  options: {
    store?: WorktreeOutputSettlementStore;
    forge?: () => Partial<PullRequest> | undefined;
    worktrees?: WorktreeProvisioningService;
    isWorkspaceBusy?: (path: string) => boolean;
    repoName?: string;
  } = {},
) {
  const { parent, repo } = repository(options.repoName);
  const dbPath = join(parent, 'orchestration.sqlite');
  const store = options.store ?? storeAt(dbPath);
  const service = new WorktreeOutputSettlementService({
    store,
    worktrees: options.worktrees ?? new WorktreeProvisioningService(),
    pullRequestProviders: pullRequests(options.forge ?? (() => undefined)),
    ...(options.isWorkspaceBusy
      ? { isWorkspaceBusy: options.isWorkspaceBusy }
      : {}),
  });
  return { parent, repo, dbPath, store, service };
}

function settlementRoute(
  service: WorktreeOutputSettlementService,
  metadata: WorktreeSessionMetadata,
  actor: typeof OWNER | typeof OTHER = OWNER,
) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      kind: 'credential',
      credential: 'settlement-test-device',
      authority: 'device-credential',
      deviceId: 'settlement-test-device',
      deviceKind: 'device',
      source: 'bearer',
    });
    await next();
  });
  app.route(
    '/',
    createWorktreeOutputSettlementRoutes({
      orchestration: {
        canUserReadSession: allowed,
        canUserEndSession: allowed,
        successorConversationId: () => undefined,
        readSession: async () =>
          ({
            events: [
              {
                method: 'session.started',
                sessionId: 'session-a',
                metadata: { worktree: metadata },
              },
            ],
          }) as never,
      },
      settlements: () => service,
      authority: () =>
        sessionReadAuthorityFromRequest(actor.id, undefined, undefined),
      current: allowed,
    }),
  );
  const path = '/sessions/session-a/worktree-settlement';
  return {
    inspect: async (): Promise<WorktreeDiscardInspection> => {
      const response = await app.request(`${path}?inspect=1`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        data: { inspection: WorktreeDiscardInspection };
      };
      return body.data.inspection;
    },
    discard: (
      requestKey: string,
      expectedHead: string | undefined,
      acceptUncommittedLoss?: boolean,
      choice?: { leaveFolder?: true; expectedAbsent?: true },
    ) =>
      app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestKey,
          outcome: 'discarded',
          expectedHead,
          acceptUncommittedLoss,
          ...choice,
        }),
      }),
  };
}

/** Instrument one worktree command before it execs real Git. */
function traceGitCommand(
  parent: string,
  subcommand: 'add' | 'remove',
  setup: string,
) {
  const gitPath = execFileSync('/bin/sh', ['-c', 'command -v git'], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
  const bin = join(parent, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh
case " $* " in
  *" worktree ${subcommand} "*) ${setup} ;;
esac
exec "$STATION_TEST_REAL_GIT" "$@"
`,
    { mode: 0o755 },
  );
  vi.stubEnv('STATION_TEST_REAL_GIT', gitPath);
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
}

function addSubmodule(parent: string, repo: string) {
  const source = join(parent, 'sub-source');
  mkdirSync(source);
  git(source, 'init', '--quiet', '--initial-branch=main');
  git(source, 'commit', '--quiet', '--allow-empty', '-m', 'submodule base');
  git(
    repo,
    '-c',
    'protocol.file.allow=always',
    'submodule',
    'add',
    '--quiet',
    source,
    'sub',
  );
  git(repo, 'commit', '--quiet', '-m', 'add submodule');
}

function initializeSubmodule(path: string) {
  git(
    path,
    '-c',
    'protocol.file.allow=always',
    'submodule',
    'update',
    '--init',
    '--quiet',
  );
  const sub = join(path, 'sub');
  git(sub, 'switch', '--quiet', '-c', 'keepme');
  git(sub, 'commit', '--quiet', '--allow-empty', '-m', 'local only');
  const head = git(sub, 'rev-parse', 'keepme');
  git(path, 'submodule', 'update', '--quiet');
  return { sub, head, gitDir: git(sub, 'rev-parse', '--absolute-git-dir') };
}

async function configuredSubmodule(parent: string, repo: string) {
  addSubmodule(parent, repo);
  const a = await sessionWorktree(repo, 'session-a', { commit: false });
  return { a, ...initializeSubmodule(a.metadata.path) };
}

describe('automatic worktree operations with local submodule commits', () => {
  test('Session-exit cleanup preserves a worktree with Git-stored submodule data', async () => {
    const { parent, repo, service } = fixture();
    addSubmodule(parent, repo);
    const a = await sessionWorktree(repo, 'session-a', {
      cleanup: true,
      commit: false,
    });
    const { sub, gitDir, head } = initializeSubmodule(a.metadata.path);
    expect(git(sub, 'rev-list', '--branches', '--not', '--remotes')).toBe(head);
    expect(
      git(a.metadata.path, 'status', '--porcelain', '--ignore-submodules=all'),
    ).toBe('');

    const outcome = await service.finalizeSessionExit({
      sessionId: 'session-a',
      metadata: a.metadata,
      terminalState: 'completed',
    });
    expect(outcome).toBe('preserved');
    expect(existsSync(gitDir)).toBe(true);
    expect(git(sub, 'rev-parse', 'refs/heads/keepme')).toBe(head);
    expect(service.read('session-a')).toBeUndefined();
    expect(service.readCleanupPreservation('session-a')).toEqual({
      reason: 'submodules',
    });
    expect(await settlementRoute(service, a.metadata).inspect()).toMatchObject({
      state: 'present',
      containsSubmodules: true,
    });
  });

  test('a preservation write failure still preserves the worktree with submodule data', async () => {
    const { parent, repo } = repository();
    const store = storeAt(join(parent, 'orchestration.sqlite'));
    const service = new WorktreeOutputSettlementService({
      store: {
        ...store,
        recordCleanupPreservation: () => {
          throw new Error('storage unavailable');
        },
      },
      worktrees: new WorktreeProvisioningService(),
      pullRequestProviders: () => [],
    });
    addSubmodule(parent, repo);
    const a = await sessionWorktree(repo, 'session-a', {
      cleanup: true,
      commit: false,
    });
    const { sub, head } = initializeSubmodule(a.metadata.path);
    expect(
      await service.finalizeSessionExit({
        sessionId: 'session-a',
        metadata: a.metadata,
        terminalState: 'completed',
      }),
    ).toBe('preserved');
    expect(git(sub, 'rev-parse', 'keepme')).toBe(head);
    expect(service.read('session-a')).toBeUndefined();
  });

  test('checks every stale Task worktree before forgetting any record', async () => {
    const { parent, repo } = fixture();
    addSubmodule(parent, repo);
    const provisioning = new WorktreeProvisioningService();
    const provisionAt = (worktreeBaseDir: string) =>
      provisioning.provisionForTask({
        repoPath: repo,
        taskId: 'task-a',
        providerKind: 'codex',
        isolation: { mode: 'worktree', policy: { worktreeBaseDir } },
      });
    const { metadata } = await provisionAt(join(parent, 'previous'));
    const plain = join(parent, 'aaa-plain');
    git(repo, 'worktree', 'add', '--force', plain, metadata.branch);
    const firstRecord = git(plain, 'rev-parse', '--absolute-git-dir');
    const { gitDir, head } = initializeSubmodule(metadata.path);
    const listed = git(repo, 'worktree', 'list', '--porcelain');
    expect(listed.indexOf(gitPath(plain))).toBeLessThan(
      listed.indexOf(gitPath(metadata.path)),
    );
    rmSync(plain, { recursive: true });
    rmSync(metadata.path, { recursive: true });

    await expect(provisionAt(join(parent, 'new'))).rejects.toThrow(
      'Git still holds submodule data',
    );
    expect(existsSync(firstRecord)).toBe(true);
    expect(
      git(
        repo,
        '--git-dir',
        gitDir,
        '--work-tree',
        repo,
        'rev-parse',
        'refs/heads/keepme',
      ),
    ).toBe(head);
  });

  test('preserves a stale Task record while its containing folder is offline', async () => {
    const { parent, repo } = fixture();
    const worktrees = new WorktreeProvisioningService();
    const provisionAt = (worktreeBaseDir: string) =>
      worktrees.provisionForTask({
        repoPath: repo,
        taskId: 'task-a',
        providerKind: 'codex',
        isolation: { mode: 'worktree', policy: { worktreeBaseDir } },
      });
    const previous = join(parent, 'previous');
    const { metadata } = await provisionAt(previous);
    const record = git(metadata.path, 'rev-parse', '--absolute-git-dir');
    const index = readFileSync(join(record, 'index'));
    const branch = git(metadata.path, 'rev-parse', 'HEAD');
    const readme = readFileSync(join(metadata.path, 'README.md'));
    const offline = join(parent, 'offline');
    renameSync(previous, offline);

    await expect(provisionAt(join(parent, 'next'))).rejects.toMatchObject({
      code: 'task-worktree-parent-unavailable',
      worktreePath: metadata.path,
    });
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(
      gitPath(metadata.path),
    );
    expect(git(repo, 'rev-parse', metadata.branch)).toBe(branch);
    expect(readFileSync(join(record, 'index'))).toEqual(index);
    expect(
      readFileSync(join(offline, basename(metadata.path), 'README.md')),
    ).toEqual(readme);
  });

  test.each([false, true])(
    'replaces an unlocked stale Task record and preserves a locked one (locked: %s)',
    async (locked) => {
      const { parent, repo } = fixture();
      const worktrees = new WorktreeProvisioningService();
      const provisionAt = (worktreeBaseDir: string) =>
        worktrees.provisionForTask({
          repoPath: repo,
          taskId: 'task-a',
          providerKind: 'codex',
          isolation: { mode: 'worktree', policy: { worktreeBaseDir } },
        });
      const { metadata } = await provisionAt(join(parent, 'previous'));
      if (locked) {
        const record = git(metadata.path, 'rev-parse', '--absolute-git-dir');
        writeFileSync(join(metadata.path, 'staged.txt'), 'staged work');
        git(metadata.path, 'add', 'staged.txt');
        const reason = 'Drive removed for travel';
        git(repo, 'worktree', 'lock', '--reason', reason, metadata.path);
        const recordFiles = ['locked', 'index', 'HEAD', join('logs', 'HEAD')];
        const contents = recordFiles.map((file) =>
          readFileSync(join(record, file)),
        );
        expect(contents[0]?.toString().trim()).toBe(reason);
        rmSync(metadata.path, { recursive: true });
        await expect(provisionAt(join(parent, 'next'))).rejects.toMatchObject({
          code: 'task-worktree-locked',
          worktreePath: metadata.path,
        });
        expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(
          gitPath(metadata.path),
        );
        expect(
          recordFiles.map((file) => readFileSync(join(record, file))),
        ).toEqual(contents);
        return;
      }
      rmSync(metadata.path, { recursive: true });

      const result = await provisionAt(join(parent, 'next'));
      expect(result.provenance).toBe('created');
      expect(result.metadata.path).not.toBe(metadata.path);
      expect(git(result.metadata.path, 'branch', '--show-current')).toBe(
        metadata.branch,
      );
      const records = git(repo, 'worktree', 'list', '--porcelain');
      expect(records).not.toContain(gitPath(metadata.path));
      expect(records).toContain(gitPath(result.metadata.path));
      expect(records).not.toContain('locked');
    },
  );

  test.skipIf(process.platform === 'win32')(
    'Task provisioning observes the hard stop when Git ignores SIGTERM',
    async () => {
      const { parent, repo } = fixture();
      const fifo = join(parent, 'git-add-trace');
      const pidFile = join(parent, 'git-add-pid');
      execFileSync('mkfifo', [fifo], { windowsHide: true });
      vi.stubEnv('STATION_TEST_GIT_TRACE', fifo);
      vi.stubEnv('STATION_TEST_GIT_PID', pidFile);
      traceGitCommand(
        parent,
        'add',
        'trap "" TERM; export GIT_TRACE2_EVENT="$STATION_TEST_GIT_TRACE"; printf "%s" "$$" > "$STATION_TEST_GIT_PID"',
      );
      try {
        const worktrees = new WorktreeProvisioningService(
          undefined,
          undefined,
          {
            commandTimeoutMs: 3_000,
          },
        );
        await expect(
          worktrees.provisionForTask({
            repoPath: repo,
            taskId: 'task-a',
            providerKind: 'codex',
            isolation: { mode: 'worktree' },
          }),
        ).rejects.toThrow(/git .*worktree add .*failed with SIGKILL/);
        expect(readFileSync(pidFile, 'utf8')).toMatch(/^\d+$/);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  test('failed Task worktree creation leaves a folder that appeared before Git ran', async () => {
    const { repo } = fixture();
    const taskId = 'task-a';
    const path = defaultTaskWorktreePath(repo, taskId);
    const file = join(path, 'created-by-someone-else.txt');
    const gitRunner = new SpawnGitCommandRunner();
    const service = new WorktreeProvisioningService({
      run: (args, options) => {
        if (args.includes('worktree') && args.includes('add')) {
          mkdirSync(path, { recursive: true });
          writeFileSync(file, 'keep this folder');
        }
        return gitRunner.run(args, options);
      },
    });
    await expect(
      service.provisionForTask({
        repoPath: repo,
        taskId,
        providerKind: 'codex',
        isolation: { mode: 'worktree' },
      }),
    ).rejects.toThrow(/already exists|not an empty directory/);
    expect(readFileSync(file, 'utf8')).toBe('keep this folder');
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(
      gitPath(path),
    );
  });

  test.each(['previous', 'current'])(
    'Task reprovisioning preserves Git-stored submodule data at a missing checkout (requested base: %s)',
    async (requestedBase) => {
      const { parent, repo } = fixture();
      addSubmodule(parent, repo);
      const worktrees = new WorktreeProvisioningService();
      const provisionAt = (worktreeBaseDir: string) =>
        worktrees.provisionForTask({
          repoPath: repo,
          taskId: 'task-a',
          providerKind: 'codex',
          isolation: { mode: 'worktree', policy: { worktreeBaseDir } },
        });
      const { metadata } = await provisionAt(join(parent, 'previous'));
      const { sub, gitDir, head } = initializeSubmodule(metadata.path);
      expect(git(sub, 'rev-list', '--branches', '--not', '--remotes')).toBe(
        head,
      );
      expect(
        git(metadata.path, 'status', '--porcelain', '--ignore-submodules=all'),
      ).toBe('');
      rmSync(metadata.path, { recursive: true });

      await expect(
        provisionAt(join(parent, requestedBase)),
      ).rejects.toMatchObject({
        message: expect.stringContaining(
          'Git still holds submodule data for the previous Task worktree.',
        ),
        worktreePath: metadata.path,
      });
      expect(existsSync(metadata.path)).toBe(false);
      expect(
        git(
          repo,
          '--git-dir',
          gitDir,
          '--work-tree',
          repo,
          'rev-parse',
          'refs/heads/keepme',
        ),
      ).toBe(head);
      expect(branchExists(repo, metadata.branch)).toBe(true);
    },
  );
});

describe('discard through the Session route (#6049)', () => {
  test.each([
    'clean',
    'dirty with confirmed loss',
    'deinitialised',
    'folder missing',
  ] as const)(
    'refuses a worktree with submodule data (%s) before recording a discard',
    async (state) => {
      const { parent, repo, service, store } = fixture();
      const { a, sub, gitDir, head } = await configuredSubmodule(parent, repo);
      expect(git(sub, 'rev-list', '--branches', '--not', '--remotes')).toBe(
        head,
      );
      const record = git(a.metadata.path, 'rev-parse', '--absolute-git-dir');
      const dirty = state === 'dirty with confirmed loss';
      if (dirty)
        writeFileSync(
          join(a.metadata.path, 'ordinary.txt'),
          'uncommitted main checkout change\n',
        );
      if (state === 'deinitialised')
        git(a.metadata.path, 'submodule', 'deinit', '--all', '--force');
      const missing = state === 'folder missing';
      if (missing) rmSync(a.metadata.path, { recursive: true });
      const route = settlementRoute(service, a.metadata);
      const inspection = await route.inspect();
      expect(inspection).toMatchObject({
        state: missing ? 'missing' : 'present',
        containsSubmodules: true,
        blockedDetail: expect.stringContaining('Remove it with Git yourself'),
      });
      const insert = vi.spyOn(store, 'insert');
      const refused = await route.discard('submodule-data', a.head, dirty);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({
        code: 'worktree-has-submodules',
        details: { kind: WORKTREE_DISCARD_REFUSAL_DETAIL },
        error:
          'blockedDetail' in inspection ? inspection.blockedDetail : undefined,
      });
      expect(insert).not.toHaveBeenCalled();
      expect(service.read('session-a')).toBeUndefined();
      expect(existsSync(a.metadata.path)).toBe(!missing);
      expect(existsSync(record)).toBe(true);
      expect(
        git(
          repo,
          '--git-dir',
          gitDir,
          '--work-tree',
          repo,
          'rev-parse',
          'refs/heads/keepme',
        ),
      ).toBe(head);
      expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(a.head);
    },
  );

  test('a populated gitlink without a modules directory is refused even with confirmed loss', async () => {
    const { parent, repo, service } = fixture();
    const { a, sub, gitDir, head } = await configuredSubmodule(parent, repo);
    const record = git(a.metadata.path, 'rev-parse', '--absolute-git-dir');
    const detached = join(parent, 'previous-submodule-storage');
    renameSync(join(record, 'modules'), detached);
    rmSync(sub, { recursive: true });
    git(a.metadata.path, 'clone', '--quiet', join(detached, 'sub'), 'sub');
    expect(existsSync(join(record, 'modules'))).toBe(false);
    const localHead = git(sub, 'rev-parse', 'refs/remotes/origin/keepme');
    expect(localHead).toBe(head);
    expect(existsSync(gitDir)).toBe(false);
    writeFileSync(
      join(a.metadata.path, 'ordinary.txt'),
      'uncommitted main checkout change\n',
    );

    const response = await settlementRoute(service, a.metadata).discard(
      'manual-gitlink',
      a.head,
      true,
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'worktree-has-submodules',
    });
    expect(git(sub, 'rev-parse', 'refs/remotes/origin/keepme')).toBe(head);
    expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(a.head);
  });

  test('reports nothing to discard only after the folder, branch and Git record are gone', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    rmSync(a.metadata.path, { recursive: true });
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).not.toHaveProperty('nothingLeftToDiscard');

    git(repo, 'worktree', 'remove', a.metadata.path);
    git(repo, 'update-ref', '-d', `refs/heads/${a.metadata.branch}`, a.head);
    expect(await route.inspect()).toMatchObject({
      state: 'missing',
      folderMissing: true,
      nothingLeftToDiscard: true,
    });
    expect(await route.discard('fully-gone', a.head)).toHaveProperty(
      'status',
      409,
    );
    expect(service.read('session-a')).toBeUndefined();
    const cleared = await route.discard('clear-record', undefined, undefined, {
      expectedAbsent: true,
    });
    expect(cleared.status).toBe(201);
    expect(await cleared.json()).toMatchObject({
      data: {
        settlement: {
          state: 'settled',
          outcome: 'discarded',
          evidence: {
            folderAlreadyMissing: true,
            removedWorktree: false,
            removedBranch: false,
          },
        },
      },
    });
  });

  test('a broken Session branch is unreadable even after the folder and Git record are gone', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'worktree', 'remove', a.metadata.path);
    writeFileSync(
      join(repo, '.git', 'refs', 'heads', a.metadata.branch),
      `${'f'.repeat(40)}\n`,
    );

    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({
      state: 'unreadable',
      detail: 'Git could not read this worktree’s branch.',
    });
    expect((await route.discard('broken-branch', a.head)).status).toBe(409);
    expect(service.read('session-a')).toBeUndefined();
  });

  test.each(['present', 'missing'] as const)(
    'a locked chat worktree shows the same refusal before and after a discard request (%s)',
    async (state) => {
      const { repo, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a');
      const record = git(a.metadata.path, 'rev-parse', '--absolute-git-dir');
      const reason = `<strong>External drive</strong>\n${'🚗'.repeat(200)}`;
      git(repo, 'worktree', 'lock', '--reason', reason, a.metadata.path);
      const files = ['locked', 'index', 'HEAD', join('logs', 'HEAD')];
      const before = files.map((file) => readFileSync(join(record, file)));
      if (state === 'missing') rmSync(a.metadata.path, { recursive: true });
      const route = settlementRoute(service, a.metadata);
      const message =
        'This worktree is locked in Git. Unlock it with git worktree unlock, then discard again.';
      expect(await route.inspect()).toMatchObject({
        state,
        ...(state === 'missing' ? { folderMissing: true } : {}),
        locked: true,
        lockReason: `<strong>External drive</strong> ${'🚗'.repeat(167)}…`,
        blockedDetail: message,
        head: a.head,
      });
      const response = await route.discard('locked', a.head);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: 'removal-failed',
        error: message,
      });
      expect(files.map((file) => readFileSync(join(record, file)))).toEqual(
        before,
      );
      expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(a.head);
      expect(existsSync(a.metadata.path)).toBe(state === 'present');
      if (state === 'present') {
        git(repo, 'worktree', 'unlock', a.metadata.path);
        expect(await route.inspect()).not.toHaveProperty('locked');
        expect((await route.discard('unlocked', a.head)).status).toBe(201);
        expect(existsSync(a.metadata.path)).toBe(false);
      }
    },
  );

  test('a present checkout on a deleted branch explains why discard is blocked', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'update-ref', '-d', `refs/heads/${a.metadata.branch}`, a.head);
    const inspection = await settlementRoute(service, a.metadata).inspect();
    expect(inspection).toMatchObject({
      state: 'missing',
      blockedDetail:
        "This worktree's branch is gone. Review the folder in Git before discarding it.",
    });
    expect(inspection).not.toHaveProperty('folderMissing');
    expect(existsSync(a.metadata.path)).toBe(true);
  });

  test('a present worktree with a malformed branch is unreadable and stays on disk', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    const ref = join(repo, '.git', 'refs', 'heads', a.metadata.branch);
    writeFileSync(ref, 'this is not a reference\n');
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({ state: 'unreadable' });
    const response = await route.discard('malformed-branch', a.head);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'branch-unreadable' });
    expect(readFileSync(ref, 'utf8')).toBe('this is not a reference\n');
    expect(readFileSync(join(a.metadata.path, 'session-a.txt'), 'utf8')).toBe(
      'session-a\n',
    );
    expect(service.read('session-a')).toBeUndefined();
  });

  test.each(['other-branch', 'detached', 'rebasing'] as const)(
    'refuses to discard an active worktree hosting a different checkout (%s)',
    async (checkout) => {
      const { repo, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a');
      let head = a.head;
      if (checkout === 'other-branch') {
        git(a.metadata.path, 'switch', '-c', 'elsewhere');
        writeFileSync(
          join(a.metadata.path, 'README.md'),
          'another branch work\n',
        );
      } else if (checkout === 'detached') {
        git(a.metadata.path, 'switch', '--detach');
        writeFileSync(join(a.metadata.path, 'README.md'), 'detached work\n');
      } else {
        writeFileSync(join(a.metadata.path, 'README.md'), 'worktree version\n');
        git(a.metadata.path, 'commit', '-am', 'worktree change');
        head = git(a.metadata.path, 'rev-parse', 'HEAD');
        writeFileSync(join(repo, 'README.md'), 'main version\n');
        git(repo, 'commit', '-am', 'upstream change');
        expect(() => git(a.metadata.path, 'rebase', 'main')).toThrow();
        expect(
          existsSync(
            join(
              git(a.metadata.path, 'rev-parse', '--absolute-git-dir'),
              'rebase-merge',
            ),
          ),
        ).toBe(true);
      }
      const before = readFileSync(join(a.metadata.path, 'README.md'));
      const route = settlementRoute(service, a.metadata);
      const report = await route.inspect();
      expect(report).toMatchObject({
        state: 'folder-not-worktree',
        leftByDiscard: false,
      });
      const response = await route.discard('different-checkout', head, true);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code:
          checkout === 'other-branch'
            ? 'worktree-other-branch'
            : checkout === 'rebasing'
              ? 'rebase-in-progress'
              : 'worktree-detached',
        error: expect.stringMatching(
          checkout === 'rebasing'
            ? /^A rebase uses this branch/
            : /^Git lists (?:a different branch name|this folder with no branch checked out)/,
        ),
      });
      expect(readFileSync(join(a.metadata.path, 'README.md'))).toEqual(before);
      expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(head);
      expect(service.read('session-a')).toBeUndefined();
    },
  );

  test('inspection says a folder without its Git record is still on disk before any discard', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    const record = git(a.metadata.path, 'rev-parse', '--absolute-git-dir');
    rmSync(record, { recursive: true });
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({
      state: 'folder-not-worktree',
      head: a.head,
      leftByDiscard: false,
    });
    const response = await route.discard('unregistered', a.head, true);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'worktree-replaced' });
    expect(existsSync(a.metadata.path)).toBe(true);
    expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(a.head);
    expect(service.read('session-a')).toBeUndefined();
  });

  test('another device gets the completed discard after a different key settled it', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    const route = settlementRoute(service, a.metadata);
    const first = await route.discard('first-device', a.head);
    expect(first.status).toBe(201);
    const settlement = service.read('session-a');
    expect(settlement).toMatchObject({
      state: 'settled',
      outcome: 'discarded',
    });
    expect(await first.json()).toMatchObject({
      data: { status: 'recorded', settlement },
    });

    const second = await route.discard('second-device', a.head);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({
      success: true,
      data: { status: 'existing', settlement },
    });
    const differentHead = await route.discard(
      'third-device',
      git(repo, 'rev-parse', 'main'),
    );
    expect(differentHead.status).toBe(409);
    expect(await differentHead.json()).toMatchObject({
      code: 'already-settled',
    });
    const noHead = await route.discard('fourth-device', undefined);
    expect(noHead.status).toBe(200);
    const mismatch = await route.discard('first-device', a.head, true);
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({
      code: 'request-key-mismatch',
    });
  });

  test.each(['running turn', 'checked out elsewhere'] as const)(
    'uses the same authored sentence for inspection and refusal when %s',
    async (blocker) => {
      const { parent, repo, service } = fixture({
        isWorkspaceBusy: () => blocker === 'running turn',
      });
      const a = await sessionWorktree(repo, 'session-a');
      if (blocker === 'checked out elsewhere')
        git(
          repo,
          'worktree',
          'add',
          '--force',
          join(parent, 'elsewhere'),
          a.metadata.branch,
        );
      const route = settlementRoute(service, a.metadata);
      const inspected = await route.inspect();
      expect(inspected).toMatchObject({
        blockedDetail: expect.any(String),
        ...(blocker === 'running turn'
          ? { turnRunning: true }
          : { branchCheckedOutElsewhere: true }),
      });
      const result = await route.discard('blocked', a.head);
      expect(result.status).toBe(409);
      expect(await result.json()).toMatchObject({
        code:
          blocker === 'running turn'
            ? 'session-running'
            : 'branch-checked-out-elsewhere',
        error:
          'blockedDetail' in inspected ? inspected.blockedDetail : undefined,
        details: { kind: WORKTREE_DISCARD_REFUSAL_DETAIL },
      });
    },
  );

  test.each([
    [
      'working trees containing submodules',
      'fatal: working trees containing submodules cannot be moved or removed',
    ],
    [
      'contains modified or untracked files, use --force',
      'contains modified or untracked files, use --force to delete it',
    ],
  ])(
    'a lock remains a lock when its path and reason contain %s',
    async (phrase, reason) => {
      const { repo, service } = fixture({ repoName: `repo ${phrase}` });
      const a = await sessionWorktree(repo, 'session-a');
      expect(a.metadata.path).toContain(phrase);
      writeFileSync(join(a.metadata.path, 'uncommitted.txt'), 'keep this\n');
      git(repo, 'worktree', 'lock', '--reason', reason, a.metadata.path);

      const response = await settlementRoute(service, a.metadata).discard(
        'locked-with-reason',
        a.head,
        true,
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: 'removal-failed',
        error: expect.stringContaining('This worktree is locked in Git.'),
      });
      expect(existsSync(join(a.metadata.path, 'uncommitted.txt'))).toBe(true);
      expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(a.head);
    },
  );

  test('accepted uncommitted changes can be removed from a path containing the submodule diagnostic', async () => {
    const phrase = 'working trees containing submodules';
    const { repo, service } = fixture({ repoName: `repo ${phrase}` });
    const a = await sessionWorktree(repo, 'session-a');
    expect(a.metadata.path).toContain(phrase);
    writeFileSync(join(a.metadata.path, 'uncommitted.txt'), 'accepted loss\n');

    const response = await settlementRoute(service, a.metadata).discard(
      'dirty-path',
      a.head,
      true,
    );
    expect(response.status).toBe(201);
    expect(existsSync(a.metadata.path)).toBe(false);
  });

  test.each([true, false])(
    'discards an already missing folder with its Git record retained: %s',
    async (registered) => {
      const { repo, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a');
      const other = await sessionWorktree(repo, 'session-b');
      if (registered) {
        writeFileSync(
          join(a.metadata.path, 'uncommitted.txt'),
          'last change\n',
        );
        rmSync(a.metadata.path, { recursive: true });
      } else {
        git(repo, 'worktree', 'remove', a.metadata.path);
      }
      // A stale record belonging to another chat must survive this discard.
      rmSync(other.metadata.path, { recursive: true });
      expect(
        git(repo, 'worktree', 'list', '--porcelain').includes(
          gitPath(a.metadata.path),
        ),
      ).toBe(registered);
      const route = settlementRoute(service, a.metadata);
      expect(await route.inspect()).toMatchObject({
        state: 'missing',
        folderMissing: true,
        head: a.head,
      });
      const response = await route.discard('missing-folder', a.head);
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({
        data: {
          settlement: {
            outcome: 'discarded',
            state: 'settled',
            headCommit: a.head,
            evidence: {
              folderAlreadyMissing: true,
              removedBranch: true,
              removedWorktree: registered,
            },
          },
        },
      });
      const record = service.read('session-a');
      expect(record?.evidence).not.toHaveProperty('hadUncommittedChanges');
      expect(record?.evidence).not.toHaveProperty('ignoredEntries');
      expect(branchExists(repo, a.metadata.branch)).toBe(false);
      const remaining = git(repo, 'worktree', 'list', '--porcelain');
      expect(remaining).not.toContain(gitPath(a.metadata.path));
      expect(remaining).toContain(gitPath(other.metadata.path));
      expect(branchExists(repo, other.metadata.branch)).toBe(true);
    },
  );

  test('keeps a branch that moves at deletion after its folder was already missing', async () => {
    const runner = new SpawnGitCommandRunner();
    let moveBranch: (() => void) | undefined;
    const worktrees = new WorktreeProvisioningService({
      run: (args, options) => {
        if (args.includes('update-ref') && args.includes('-d')) moveBranch?.();
        return runner.run(args, options);
      },
    });
    const { repo, service } = fixture({ worktrees });
    const a = await sessionWorktree(repo, 'session-a');
    const next = git(
      repo,
      'commit-tree',
      `${a.head}^{tree}`,
      '-p',
      a.head,
      '-m',
      'branch moved',
    );
    rmSync(a.metadata.path, { recursive: true });
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({
      state: 'missing',
      head: a.head,
    });
    moveBranch = () =>
      git(repo, 'update-ref', `refs/heads/${a.metadata.branch}`, next, a.head);
    const response = await route.discard('branch-race', a.head);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      data: {
        settlement: { evidence: { removedBranch: false, branchKept: 'moved' } },
      },
    });
    expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(next);
  });

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'distinguishes a missing folder from one left on disk when Git could not delete its record',
    async () => {
      const { repo, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a');
      const gitDir = git(a.metadata.path, 'rev-parse', '--absolute-git-dir');
      const route = settlementRoute(service, a.metadata);
      chmodSync(gitDir, 0o555);
      try {
        const first = await route.discard('first', a.head);
        expect(first.status).toBe(409);
        expect(await first.json()).toMatchObject({
          code: 'removal-failed',
          error: expect.stringContaining('could not finish removing'),
        });
        expect(existsSync(a.metadata.path)).toBe(false);
        expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(
          gitPath(a.metadata.path),
        );
        expect(await route.inspect()).toMatchObject({
          state: 'missing',
          folderMissing: true,
          head: a.head,
        });
      } finally {
        chmodSync(gitDir, 0o755);
      }
      const retry = await route.discard('retry', a.head);
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({
        data: {
          settlement: {
            state: 'settled',
            evidence: { removedWorktree: true, removedBranch: true },
          },
        },
      });
      expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(
        gitPath(a.metadata.path),
      );
    },
  );

  test.skipIf(process.platform === 'win32')(
    'a real Git removal interrupted by a signal leaves the folder and says it was interrupted',
    async () => {
      const { parent, repo, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a');
      const fifo = join(parent, 'git-trace');
      const pidFile = join(parent, 'git-removal-pid');
      execFileSync('mkfifo', [fifo], { windowsHide: true });
      vi.stubEnv('STATION_TEST_GIT_TRACE', fifo);
      vi.stubEnv('STATION_TEST_GIT_PID', pidFile);
      traceGitCommand(
        parent,
        'remove',
        'export GIT_TRACE2_EVENT="$STATION_TEST_GIT_TRACE"; printf "%s" "$$" > "$STATION_TEST_GIT_PID"',
      );
      const route = settlementRoute(service, a.metadata);
      const response = route.discard('first', a.head);
      let pid: number | undefined;
      try {
        // Trace2 blocks at startup on the pipe before Git reaches the removal.
        await vi.waitFor(
          () => {
            pid = Number(readFileSync(pidFile, 'utf8'));
            const command = execFileSync(
              'ps',
              ['-p', String(pid), '-o', 'comm='],
              {
                encoding: 'utf8',
                windowsHide: true,
              },
            ).trim();
            expect(basename(command)).toBe('git');
          },
          { timeout: 15_000 },
        );
      } finally {
        if (pid) process.kill(pid, 'SIGTERM');
        vi.unstubAllEnvs();
      }
      const interrupted = await response;
      expect(interrupted.status).toBe(409);
      expect(await interrupted.json()).toMatchObject({
        code: 'removal-failed',
        error:
          'Git was interrupted while removing this worktree. Open Discard again to see what remains.',
      });
      expect(await route.inspect()).toMatchObject({
        state: 'present',
        head: a.head,
      });
      expect(existsSync(join(a.metadata.path, 'session-a.txt'))).toBe(true);
      expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(a.head);
      expect((await route.discard('retry', a.head)).status).toBe(201);
    },
  );

  test.skipIf(process.platform === 'win32')(
    'classifies a real locked Git removal in a non-English environment with LC_ALL=C',
    async () => {
      const { parent, repo, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a');
      git(repo, 'worktree', 'lock', a.metadata.path);
      const localeFile = join(parent, 'git-removal-locale');
      const lang = 'fr_FR.UTF-8';
      vi.stubEnv('LANG', lang);
      vi.stubEnv('LC_ALL', undefined);
      vi.stubEnv('STATION_TEST_GIT_LOCALE', localeFile);
      traceGitCommand(
        parent,
        'remove',
        `printf "%s\\n%s" "\${LC_ALL-unset}" "$LANG" > "$STATION_TEST_GIT_LOCALE"`,
      );
      const route = settlementRoute(service, a.metadata);
      try {
        const refused = await route.discard('locked', a.head);
        expect(refused.status).toBe(409);
        expect(await refused.json()).toMatchObject({
          code: 'removal-failed',
          error: expect.stringContaining('git worktree unlock'),
        });
        // Some Git builds have no translation catalogs. Assert the actual removal
        // process's environment as well as its refusal at the HTTP boundary.
        expect(readFileSync(localeFile, 'utf8')).toBe(`C\n${lang}`);
      } finally {
        vi.unstubAllEnvs();
      }
      expect(existsSync(a.metadata.path)).toBe(true);
      expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(a.head);
    },
  );
});

describe('discard (#4771)', () => {
  test('removes exactly the Session worktree and branch Station created and records it, and the record outlives them', async () => {
    const { repo, dbPath, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    const b = await sessionWorktree(repo, 'session-b');
    git(repo, 'branch', 'feature/mine');
    const mainBefore = git(repo, 'rev-parse', 'main');

    const result = await service.settle({
      sessionId: 'session-a',
      metadata: a.metadata,
      actor: OWNER,
      stillAuthorized: allowed,
      request: { requestKey: 'discard-1', outcome: 'discarded' },
    });

    expect(result).toMatchObject({
      kind: 'recorded',
      settlement: {
        sessionId: 'session-a',
        state: 'settled',
        outcome: 'discarded',
        actor: OWNER,
        requestKey: 'discard-1',
        branch: a.metadata.branch,
        baseCommit: a.metadata.baseCommit,
        headCommit: a.head,
        evidence: {
          removedWorktree: true,
          removedBranch: true,
          hadUncommittedChanges: false,
          acceptedUncommittedLoss: false,
        },
      },
    });
    expect(existsSync(a.metadata.path)).toBe(false);
    expect(branchExists(repo, a.metadata.branch)).toBe(false);
    // Nothing Station did not create for this Session is touched.
    expect(existsSync(b.metadata.path)).toBe(true);
    expect(branchExists(repo, b.metadata.branch)).toBe(true);
    expect(branchExists(repo, 'feature/mine')).toBe(true);
    expect(git(repo, 'rev-parse', 'main')).toBe(mainBefore);
    // A new store over the same database still reads it.
    expect(storeAt(dbPath).read('session-a')?.record).toEqual(
      result.kind === 'recorded' ? result.settlement : undefined,
    );
  });

  test('never removes another Session worktree whose metadata is presented for this one', async () => {
    const { repo } = fixture();
    await sessionWorktree(repo, 'session-a');
    const b = await sessionWorktree(repo, 'session-b');

    await expect(
      new WorktreeProvisioningService().discardSessionWorktree({
        metadata: b.metadata,
        sessionId: 'session-a',
        expectedHead: b.head,
        acceptUncommittedLoss: true,
      }),
    ).rejects.toThrow(/not bound to its session/);
    expect(existsSync(b.metadata.path)).toBe(true);
    expect(branchExists(repo, b.metadata.branch)).toBe(true);
  });

  test('is refused with uncommitted changes unless the request accepts losing them, and records that it did', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    writeFileSync(join(a.metadata.path, 'unsaved.txt'), 'draft\n');

    const refusedResult = await service.settle({
      sessionId: 'session-a',
      metadata: a.metadata,
      actor: OWNER,
      stillAuthorized: allowed,
      request: { requestKey: 'discard-1', outcome: 'discarded' },
    });
    expect(refusedResult).toMatchObject({
      kind: 'refused',
      reason: 'uncommitted-changes',
    });
    expect(existsSync(join(a.metadata.path, 'unsaved.txt'))).toBe(true);
    expect(service.read('session-a')).toBeUndefined();

    const accepted = await service.settle({
      sessionId: 'session-a',
      metadata: a.metadata,
      actor: OWNER,
      stillAuthorized: allowed,
      request: {
        requestKey: 'discard-2',
        outcome: 'discarded',
        acceptUncommittedLoss: true,
      },
    });
    expect(accepted).toMatchObject({
      kind: 'recorded',
      settlement: {
        outcome: 'discarded',
        evidence: {
          hadUncommittedChanges: true,
          acceptedUncommittedLoss: true,
          removedWorktree: true,
          removedBranch: true,
        },
      },
    });
    expect(existsSync(a.metadata.path)).toBe(false);
  });
});

describe('authority is asked again before any effect (#4771)', () => {
  test('a caller that lost access to the Session records and removes nothing', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'merge', '--quiet', '--no-ff', '-m', 'merge', a.metadata.branch);
    let asked = 0;
    const revoked = () => {
      asked += 1;
      return false;
    };
    for (const request of [
      { requestKey: 'discard-1', outcome: 'discarded' as const },
      { requestKey: 'kept-1', outcome: 'kept' as const },
    ])
      expect(
        await service.settle({
          sessionId: 'session-a',
          metadata: a.metadata,
          actor: OWNER,
          stillAuthorized: revoked,
          request,
        }),
      ).toMatchObject({ kind: 'refused', reason: 'authority-changed' });

    expect(asked).toBe(2);
    expect(service.read('session-a')).toBeUndefined();
    expect(existsSync(a.metadata.path)).toBe(true);
    expect(branchExists(repo, a.metadata.branch)).toBe(true);
  });
});

describe('kept is derived from the base, never asserted (#4771)', () => {
  test('is refused until the base contains the head, then records the containing commit', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    const settleKept = (requestKey: string) =>
      service.settle({
        sessionId: 'session-a',
        metadata: a.metadata,
        actor: OWNER,
        stillAuthorized: allowed,
        request: { requestKey, outcome: 'kept' },
      });

    expect(await settleKept('kept-1')).toMatchObject({
      kind: 'refused',
      reason: 'base-does-not-contain-head',
    });
    expect(service.read('session-a')).toBeUndefined();

    git(repo, 'merge', '--quiet', '--no-ff', '-m', 'merge', a.metadata.branch);
    const tip = git(repo, 'rev-parse', 'HEAD');
    expect(await settleKept('kept-2')).toMatchObject({
      kind: 'recorded',
      settlement: {
        outcome: 'kept',
        headCommit: a.head,
        evidence: { containingCommit: tip, baseBranch: 'main' },
      },
    });
    // Recording `kept` performs no Git effect.
    expect(existsSync(a.metadata.path)).toBe(true);
    expect(branchExists(repo, a.metadata.branch)).toBe(true);
  });

  test('a squash merge is not kept; it is released through its merged pull request', async () => {
    let head = '';
    let branch = '';
    const { repo, service } = fixture({
      forge: () => ({ state: 'MERGED', sourceBranch: branch, headSha: head }),
    });
    const a = await sessionWorktree(repo, 'session-a');
    head = a.head;
    branch = a.metadata.branch;
    git(repo, 'merge', '--quiet', '--squash', a.metadata.branch);
    git(repo, 'commit', '--quiet', '-m', 'squashed');

    expect(
      await service.settle({
        sessionId: 'session-a',
        metadata: a.metadata,
        actor: OWNER,
        stillAuthorized: allowed,
        request: { requestKey: 'kept-1', outcome: 'kept' },
      }),
    ).toMatchObject({ kind: 'refused', reason: 'base-does-not-contain-head' });

    expect(
      await service.settle({
        sessionId: 'session-a',
        metadata: a.metadata,
        actor: OWNER,
        stillAuthorized: allowed,
        request: {
          requestKey: 'released-1',
          outcome: 'released',
          pullRequest: PULL_REQUEST,
        },
      }),
    ).toMatchObject({
      kind: 'recorded',
      settlement: {
        outcome: 'released',
        headCommit: a.head,
        evidence: {
          pullRequest: {
            ref: '7',
            state: 'MERGED',
            sourceBranch: a.metadata.branch,
            headSha: a.head,
          },
        },
      },
    });
  });

  test('a branch with nothing beyond its starting commit is not kept', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a', { commit: false });
    expect(
      await service.settle({
        sessionId: 'session-a',
        metadata: a.metadata,
        actor: OWNER,
        stillAuthorized: allowed,
        request: { requestKey: 'kept-1', outcome: 'kept' },
      }),
    ).toMatchObject({ kind: 'refused', reason: 'no-new-commits' });
  });
});

describe('released needs the forge to agree (#4771)', () => {
  test('a pull request at another head, closed, or unreadable is refused', async () => {
    let answer: Partial<PullRequest> | undefined;
    const { repo, service } = fixture({ forge: () => answer });
    const a = await sessionWorktree(repo, 'session-a');
    const release = () =>
      service.settle({
        sessionId: 'session-a',
        metadata: a.metadata,
        actor: OWNER,
        stillAuthorized: allowed,
        request: {
          requestKey: 'released-1',
          outcome: 'released',
          pullRequest: PULL_REQUEST,
        },
      });

    answer = undefined;
    expect(await release()).toMatchObject({
      reason: 'pull-request-unavailable',
    });
    answer = {
      state: 'OPEN',
      sourceBranch: a.metadata.branch,
      headSha: a.metadata.baseCommit,
    };
    expect(await release()).toMatchObject({ reason: 'pull-request-mismatch' });
    answer = { state: 'OPEN', sourceBranch: 'other', headSha: a.head };
    expect(await release()).toMatchObject({ reason: 'pull-request-mismatch' });
    answer = {
      state: 'CLOSED',
      sourceBranch: a.metadata.branch,
      headSha: a.head,
    };
    expect(await release()).toMatchObject({
      reason: 'pull-request-not-open-or-merged',
    });
    expect(service.read('session-a')).toBeUndefined();

    answer = {
      state: 'OPEN',
      sourceBranch: a.metadata.branch,
      headSha: a.head,
    };
    expect(await release()).toMatchObject({
      kind: 'recorded',
      settlement: { outcome: 'released' },
    });
  });
});

describe('at most one outcome per Session (#4771)', () => {
  test('a second settlement is refused and leaves the first record unchanged', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'merge', '--quiet', '--no-ff', '-m', 'merge', a.metadata.branch);
    const first = await service.settle({
      sessionId: 'session-a',
      metadata: a.metadata,
      actor: OWNER,
      stillAuthorized: allowed,
      request: { requestKey: 'kept-1', outcome: 'kept' },
    });
    expect(first.kind).toBe('recorded');
    const recorded = service.read('session-a');

    const second = await service.settle({
      sessionId: 'session-a',
      metadata: a.metadata,
      actor: OTHER,
      stillAuthorized: allowed,
      request: { requestKey: 'discard-1', outcome: 'discarded' },
    });

    expect(second).toMatchObject({
      kind: 'refused',
      reason: 'already-settled',
      settlement: recorded,
    });
    expect(service.read('session-a')).toEqual(recorded);
    expect(service.read('session-a')?.actor).toEqual(OWNER);
    // The refused discard removed nothing.
    expect(existsSync(a.metadata.path)).toBe(true);
    expect(branchExists(repo, a.metadata.branch)).toBe(true);
  });

  test('a retry with the same request key after a lost response returns the original record', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    const discard = () =>
      service.settle({
        sessionId: 'session-a',
        metadata: a.metadata,
        actor: OWNER,
        stillAuthorized: allowed,
        request: { requestKey: 'discard-1', outcome: 'discarded' },
      });
    const first = await discard();
    expect(first.kind).toBe('recorded');

    const retry = await discard();
    expect(retry).toEqual({
      kind: 'existing',
      settlement: first.kind === 'recorded' ? first.settlement : undefined,
    });

    // The same key naming a different request is not a replay.
    expect(
      await service.settle({
        sessionId: 'session-a',
        metadata: a.metadata,
        actor: OWNER,
        stillAuthorized: allowed,
        request: {
          requestKey: 'discard-1',
          outcome: 'discarded',
          acceptUncommittedLoss: true,
        },
      }),
    ).toMatchObject({ kind: 'refused', reason: 'request-key-mismatch' });
  });

  test('a moved base does not change a recorded outcome', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    const beforeMerge = git(repo, 'rev-parse', 'main');
    git(repo, 'merge', '--quiet', '--no-ff', '-m', 'merge', a.metadata.branch);
    const kept = () =>
      service.settle({
        sessionId: 'session-a',
        metadata: a.metadata,
        actor: OWNER,
        stillAuthorized: allowed,
        request: { requestKey: 'kept-1', outcome: 'kept' },
      });
    expect((await kept()).kind).toBe('recorded');
    const recorded = service.read('session-a');

    // The base moves on, then is rewound to before the merge: it no longer
    // contains the head. The record is a fact about when it was made.
    writeFileSync(join(repo, 'later.txt'), 'later\n');
    git(repo, 'add', 'later.txt');
    git(repo, 'commit', '--quiet', '-m', 'later');
    git(repo, 'reset', '--quiet', '--hard', beforeMerge);

    expect(service.read('session-a')).toEqual(recorded);
    expect(await kept()).toEqual({ kind: 'existing', settlement: recorded });
  });
});

describe('a crash between the Git effect and the record converges (#4771)', () => {
  /** A store that loses the first settle: the process died after the effect. */
  function crashingStore(store: WorktreeOutputSettlementStore) {
    let crashed = false;
    return {
      ...store,
      settlePending: (input: Parameters<typeof store.settlePending>[0]) => {
        if (!crashed) {
          crashed = true;
          throw new Error('process stopped before the record');
        }
        return store.settlePending(input);
      },
    };
  }

  test('the same request key records the requested discard, not a cleanup', async () => {
    const { parent, repo } = repository();
    const dbPath = join(parent, 'orchestration.sqlite');
    const a = await sessionWorktree(repo, 'session-a');
    const crashing = new WorktreeOutputSettlementService({
      store: crashingStore(storeAt(dbPath)),
      worktrees: new WorktreeProvisioningService(),
      pullRequestProviders: () => [],
    });
    const request = {
      sessionId: 'session-a',
      metadata: a.metadata,
      actor: OWNER,
      stillAuthorized: allowed,
      request: { requestKey: 'discard-1', outcome: 'discarded' as const },
    };

    await expect(crashing.settle(request)).rejects.toThrow(/process stopped/);
    expect(existsSync(a.metadata.path)).toBe(false);
    expect(branchExists(repo, a.metadata.branch)).toBe(false);
    expect(crashing.read('session-a')).toMatchObject({ state: 'pending' });

    // A restarted Station: a new service over a new store on the same file.
    const restarted = new WorktreeOutputSettlementService({
      store: storeAt(dbPath),
      worktrees: new WorktreeProvisioningService(),
      pullRequestProviders: () => [],
    });
    // Nothing but completing the discard can settle it now.
    expect(
      await restarted.settle({
        ...request,
        request: { requestKey: 'kept-1', outcome: 'kept' },
      }),
    ).toMatchObject({ kind: 'refused', reason: 'settlement-pending' });

    const retried = await restarted.settle(request);
    expect(retried).toMatchObject({
      kind: 'recorded',
      settlement: {
        state: 'settled',
        outcome: 'discarded',
        actor: OWNER,
        requestKey: 'discard-1',
        headCommit: a.head,
        // This attempt found both already gone.
        evidence: { removedWorktree: false, removedBranch: false },
      },
    });
  });

  test("another person's discard completes the recorded one and keeps its requester", async () => {
    const { parent, repo } = repository();
    const dbPath = join(parent, 'orchestration.sqlite');
    const a = await sessionWorktree(repo, 'session-a');
    const crashing = new WorktreeOutputSettlementService({
      store: crashingStore(storeAt(dbPath)),
      worktrees: new WorktreeProvisioningService(),
      pullRequestProviders: () => [],
    });
    await expect(
      crashing.settle({
        sessionId: 'session-a',
        metadata: a.metadata,
        actor: OWNER,
        stillAuthorized: allowed,
        request: { requestKey: 'discard-1', outcome: 'discarded' },
      }),
    ).rejects.toThrow(/process stopped/);

    const completed = await crashing.settle({
      sessionId: 'session-a',
      metadata: a.metadata,
      actor: OTHER,
      stillAuthorized: allowed,
      request: { requestKey: 'discard-2', outcome: 'discarded' },
    });
    expect(completed).toMatchObject({
      kind: 'existing',
      settlement: {
        outcome: 'discarded',
        actor: OWNER,
        requestKey: 'discard-1',
      },
    });
  });

  /** The process that wrote an intent: this one, or one that is gone. */
  function intentBy(
    store: WorktreeOutputSettlementStore,
    a: { metadata: WorktreeSessionMetadata; head: string },
    owner: OwnerIdentity | undefined,
    acceptedUncommittedLoss = false,
  ) {
    store.insert({
      requestDigest: 'sha256:stale',
      ...(owner ? { owner } : {}),
      record: {
        sessionId: 'session-a',
        state: 'pending',
        outcome: 'discarded',
        actor: OTHER,
        requestKey: 'discard-stale',
        repoPath: a.metadata.repoPath,
        worktreePath: a.metadata.path,
        branch: a.metadata.branch,
        baseRef: a.metadata.baseRef,
        headCommit: a.head,
        evidence: acceptedUncommittedLoss
          ? { acceptedUncommittedLoss: true, hadUncommittedChanges: true }
          : {},
        requestedAt: '2026-11-11T00:00:00.000Z',
      },
    });
  }
  /** This process under another writer's id; `birth` overrides its own. */
  const thisProcess = (birth?: string): OwnerIdentity => {
    const exact = exactProcessIdentity(process.pid);
    if (!exact) throw new Error('this process has no exact identity');
    return {
      id: 'another-writer',
      pid: process.pid,
      identityKind: 'exact',
      birth: birth ?? exact.start,
    };
  };

  test('pending branch-only discard refuses a branch recreated after a headless inspection', async () => {
    const { repo, store, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'worktree', 'remove', a.metadata.path);
    const ref = `refs/heads/${a.metadata.branch}`;
    git(repo, 'update-ref', '-d', ref, a.head);
    writeFileSync(a.metadata.path, 'keep my file');
    const previous = thisProcess('a-process-long-gone');
    intentBy(store, a, previous);
    const pending = store.read('session-a');
    if (!pending) throw new Error('No pending discard');
    expect(
      store.choosePendingLeaveFolder(pending, OTHER, previous),
    ).toBeDefined();
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({
      state: 'folder-not-worktree',
      pathKind: 'file-or-link',
      leftByDiscard: false,
      head: null,
    });
    git(repo, 'update-ref', ref, a.head, '');
    const refusal = await route.discard(
      'retry-recreated',
      undefined,
      undefined,
      {
        leaveFolder: true,
      },
    );
    expect(refusal.status).toBe(409);
    expect(await refusal.json()).toMatchObject({ code: 'branch-moved' });
    expect(git(repo, 'rev-parse', ref)).toBe(a.head);
    expect(readFileSync(a.metadata.path, 'utf8')).toBe('keep my file');
    expect(store.read('session-a')?.record.state).toBe('pending');
  });

  test('retrying an older discard preserves submodule storage after its folder was deleted', async () => {
    const { parent, repo, store, service } = fixture();
    const { a, gitDir, head } = await configuredSubmodule(parent, repo);
    const record = git(a.metadata.path, 'rev-parse', '--absolute-git-dir');
    intentBy(store, a, thisProcess('a-process-long-gone'), true);
    rmSync(a.metadata.path, { recursive: true });

    const result = await settlementRoute(service, a.metadata).discard(
      'retry-after-removal',
      a.head,
    );
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({
      code: 'worktree-has-submodules',
    });
    expect(existsSync(join(record, 'modules'))).toBe(true);
    expect(
      git(
        repo,
        '--git-dir',
        gitDir,
        '--work-tree',
        repo,
        'rev-parse',
        'refs/heads/keepme',
      ),
    ).toBe(head);
    expect(service.read('session-a')).toMatchObject({
      state: 'pending',
      requestKey: 'discard-stale',
    });
  });

  test('an intent from a process that is gone, whose worktree is intact, had no effect and gives way', async () => {
    const { repo, store, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'merge', '--quiet', '--no-ff', '-m', 'merge', a.metadata.branch);
    // Same pid, another birth: a process that has since gone.
    intentBy(store, a, thisProcess('a-process-long-gone'));

    expect(
      await service.settle({
        sessionId: 'session-a',
        metadata: a.metadata,
        actor: OWNER,
        stillAuthorized: allowed,
        request: { requestKey: 'kept-1', outcome: 'kept' },
      }),
    ).toMatchObject({
      kind: 'recorded',
      settlement: { outcome: 'kept', actor: OWNER },
    });
  });

  // #5990: Git drops a worktree's registration even when it could not delete
  // every file in it (one open in another program, a folder it may not
  // write). What is left is a folder Git no longer lists. Station deletes no
  // folder Git will not vouch for: it refuses, and a person deletes it.
  test('refuses an unfinished discard when its missing folder was restored and its branch advanced', async () => {
    const { parent, repo, store, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    intentBy(store, a, thisProcess('a-process-long-gone'));
    const moved = join(parent, 'moved-worktree');
    renameSync(a.metadata.path, moved);
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({
      state: 'missing',
      folderMissing: true,
      head: a.head,
    });
    renameSync(moved, a.metadata.path);
    git(
      a.metadata.path,
      'commit',
      '--allow-empty',
      '-m',
      'after the inspection',
    );
    const head = git(a.metadata.path, 'rev-parse', 'HEAD');
    expect(head).not.toBe(a.head);

    const response = await route.discard('confirmed', a.head);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'branch-moved' });
    expect(git(a.metadata.path, 'rev-parse', 'HEAD')).toBe(head);
    expect(branchExists(repo, a.metadata.branch)).toBe(true);
    expect(service.read('session-a')).toBeUndefined();
  });

  describe('a removal Git could not finish', () => {
    /**
     * Makes `folder` one Git cannot delete, the way a person's machine
     * does: a folder nothing may be removed from (POSIX), or a folder a
     * running program has as its working folder (Windows). Returns the undo.
     */
    async function undeletable(folder: string): Promise<() => Promise<void>> {
      mkdirSync(folder);
      writeFileSync(join(folder, 'held.txt'), 'held\n');
      if (process.platform !== 'win32') {
        chmodSync(folder, 0o555);
        return async () => chmodSync(folder, 0o755);
      }
      const holder = spawn(
        process.execPath,
        ['-e', "process.stdout.write('ready'); setInterval(() => {}, 1000);"],
        { cwd: folder, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
      );
      const exited = new Promise<void>((resolve) =>
        holder.once('exit', () => resolve()),
      );
      await new Promise<void>((resolve, reject) => {
        holder.once('error', reject);
        holder.stdout.once('data', () => resolve());
        // A holder that died before it was ready must not hang the test.
        void exited.then(() => reject(new Error('the holder exited early')));
      });
      return async () => {
        holder.kill();
        await exited;
      };
    }

    // The whole course against real Git, with nothing simulated: Git stops
    // partway (it exits 255, not the 128 of a refusal), Station says so
    // rather than failing, deletes nothing itself, and finishes once the
    // person has removed what was left. A file owner who may delete
    // anything (root) cannot stage this.
    test.skipIf(process.getuid?.() === 0)(
      'Git stopping partway is a removal failure, then a folder left behind, then a discard that finishes',
      async () => {
        const { repo, store, service } = fixture();
        const a = await sessionWorktree(repo, 'session-a');
        const held = join(a.metadata.path, 'held');
        const release = await undeletable(held);
        const discard = (requestKey: string) =>
          discardBy(service, a, { requestKey, acceptUncommittedLoss: true });
        const inspect = () =>
          service.inspectForDiscard({
            sessionId: 'session-a',
            metadata: a.metadata,
          });
        try {
          const failure = await discard('first').catch(
            (error: unknown) => error,
          );
          expect(failure).toBeInstanceOf(WorktreeRemovalError);
          expect((failure as WorktreeRemovalError).failure).toBe('incomplete');
          expect(store.read('session-a')?.record.state).toBe('pending');
          // The folder Git could not delete is still there (on Windows the
          // file in it is not: only the folder was held).
          expect(existsSync(held)).toBe(true);
          expect(branchExists(repo, a.metadata.branch)).toBe(true);
          // Git dropped the registration although the folder is still there.
          expect(git(repo, 'worktree', 'list')).not.toContain('session-a');

          expect(await inspect()).toMatchObject({
            state: 'folder-not-worktree',
            leftByDiscard: true,
          });
          expect(await discard('second')).toMatchObject({
            kind: 'refused',
            reason: 'folder-left-behind',
          });
          expect(existsSync(held)).toBe(true);
          expect(store.read('session-a')?.record.state).toBe('pending');
        } finally {
          await release();
        }
        rmSync(a.metadata.path, { recursive: true, force: true });
        expect(await discard('third')).toMatchObject({
          settlement: {
            state: 'settled',
            outcome: 'discarded',
            evidence: { removedBranch: true },
          },
        });
        expect(branchExists(repo, a.metadata.branch)).toBe(false);
      },
    );

    test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'a new requester may leave a folder after a partial discard',
      async () => {
        const { repo, store, service } = fixture();
        const a = await sessionWorktree(repo, 'session-a');
        const held = join(a.metadata.path, 'held');
        const release = await undeletable(held);
        try {
          const first = await settlementRoute(service, a.metadata).discard(
            'first',
            a.head,
            true,
          );
          expect(first.status).toBe(409);
          expect(await first.json()).toMatchObject({ code: 'removal-failed' });
          expect(store.read('session-a')?.record.state).toBe('pending');
          expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(
            gitPath(a.metadata.path),
          );
          const retry = settlementRoute(service, a.metadata, OTHER);
          expect(await retry.inspect()).toMatchObject({
            state: 'folder-not-worktree',
            leftByDiscard: true,
            head: a.head,
          });
          const result = await retry.discard(
            'leave-partial',
            a.head,
            undefined,
            { leaveFolder: true },
          );
          expect(result.status).toBe(200);
          expect(readFileSync(join(held, 'held.txt'), 'utf8')).toBe('held\n');
          expect(branchExists(repo, a.metadata.branch)).toBe(false);
          expect(store.read('session-a')?.record).toMatchObject({
            state: 'settled',
            actor: OWNER,
            requestKey: 'first',
            evidence: {
              leftFolder: true,
              leftFolderBy: OTHER,
              registrationLeft: false,
              removedWorktree: false,
              removedBranch: true,
            },
          });
          expect(store.read('session-a')?.record.evidence).not.toHaveProperty(
            'hadUncommittedChanges',
          );
        } finally {
          await release();
        }
      },
    );

    test('a worktree locked in Git is refused before anything is deleted, and discards once unlocked', async () => {
      const { repo, store, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a');
      git(repo, 'worktree', 'lock', a.metadata.path);
      const failure = await discardBy(service, a, {
        requestKey: 'first',
      }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(WorktreeRemovalError);
      expect((failure as WorktreeRemovalError).failure).toBe('locked');
      expect(existsSync(join(a.metadata.path, 'session-a.txt'))).toBe(true);
      expect(store.read('session-a')?.record.state).toBe('pending');
      git(repo, 'worktree', 'unlock', a.metadata.path);
      expect(
        await discardBy(service, a, { requestKey: 'second' }),
      ).toMatchObject({
        settlement: { state: 'settled', outcome: 'discarded' },
      });
      expect(existsSync(a.metadata.path)).toBe(false);
      expect(branchExists(repo, a.metadata.branch)).toBe(false);
    });

    async function halfRemoved() {
      const { repo, store, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a');
      writeFileSync(join(a.metadata.path, 'left.txt'), 'left behind\n');
      rmSync(join(repo, '.git', 'worktrees'), { recursive: true, force: true });
      expect(git(repo, 'worktree', 'list')).not.toContain('session-a');
      intentBy(store, a, thisProcess('a-process-long-gone'));
      const discard = (requestKey: string, acceptUncommittedLoss?: true) =>
        service.settle({
          sessionId: 'session-a',
          metadata: a.metadata,
          actor: OWNER,
          stillAuthorized: allowed,
          request: {
            requestKey,
            outcome: 'discarded',
            ...(acceptUncommittedLoss ? { acceptUncommittedLoss } : {}),
          },
        });
      const inspect = () =>
        service.inspectForDiscard({
          sessionId: 'session-a',
          metadata: a.metadata,
        });
      return { repo, store, a, discard, inspect };
    }

    test.each([[undefined], [true as const]])(
      'is never recorded as discarded, nor its folder deleted, while the folder is still there (accepting loss: %s)',
      async (accept) => {
        const { repo, store, a, discard, inspect } = await halfRemoved();
        expect(await inspect()).toMatchObject({
          state: 'folder-not-worktree',
          leftByDiscard: true,
        });
        const refusal = await discard('retry-1', accept);
        expect(refusal).toMatchObject({
          kind: 'refused',
          reason: 'folder-left-behind',
        });
        expect(existsSync(join(a.metadata.path, 'left.txt'))).toBe(true);
        expect(branchExists(repo, a.metadata.branch)).toBe(true);
        expect(store.read('session-a')?.record.state).toBe('pending');
      },
    );

    test('is finished by a discard once a person has deleted the folder', async () => {
      const { repo, a, discard, inspect } = await halfRemoved();
      rmSync(a.metadata.path, { recursive: true, force: true });
      expect(await inspect()).toMatchObject({
        state: 'missing',
        folderMissing: true,
        head: a.head,
      });
      expect(await discard('retry-1')).toMatchObject({
        kind: 'existing',
        settlement: {
          state: 'settled',
          outcome: 'discarded',
          evidence: { removedBranch: true },
        },
      });
      expect(branchExists(repo, a.metadata.branch)).toBe(false);
    });

    test('a folder that lost its .git file to the removal says the same, not "something else"', async () => {
      const { a, discard, inspect } = await halfRemoved();
      rmSync(join(a.metadata.path, '.git'));
      expect(await inspect()).toMatchObject({
        state: 'folder-not-worktree',
        leftByDiscard: true,
      });
      expect(await discard('retry-1', true)).toMatchObject({
        kind: 'refused',
        reason: 'folder-left-behind',
      });
      expect(existsSync(join(a.metadata.path, 'left.txt'))).toBe(true);
    });

    // The folder may be nobody's leftover at all: a person can have put it
    // to use since. It is theirs, and stays.
    test('a live worktree put on another branch at that path is left alone', async () => {
      const { repo, store, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a');
      intentBy(store, a, thisProcess('a-process-long-gone'));
      git(a.metadata.path, 'switch', '--quiet', '-c', 'someone-elses-work');
      writeFileSync(join(a.metadata.path, 'theirs.txt'), 'not committed\n');

      expect(
        await service.settle({
          sessionId: 'session-a',
          metadata: a.metadata,
          actor: OWNER,
          stillAuthorized: allowed,
          request: {
            requestKey: 'retry-1',
            outcome: 'discarded',
            acceptUncommittedLoss: true,
          },
        }),
      ).toMatchObject({ kind: 'refused', reason: 'worktree-other-branch' });
      expect(existsSync(join(a.metadata.path, 'theirs.txt'))).toBe(true);
      expect(git(a.metadata.path, 'symbolic-ref', '--short', 'HEAD')).toBe(
        'someone-elses-work',
      );
    });
  });

  test('an intent from a process that may still run it is never taken over', async () => {
    const { repo, store, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'merge', '--quiet', '--no-ff', '-m', 'merge', a.metadata.branch);
    for (const owner of [thisProcess(), undefined]) {
      intentBy(store, a, owner);
      for (const request of [
        { requestKey: 'kept-1', outcome: 'kept' as const },
        { requestKey: 'discard-1', outcome: 'discarded' as const },
      ])
        expect(
          await service.settle({
            sessionId: 'session-a',
            metadata: a.metadata,
            actor: OWNER,
            stillAuthorized: allowed,
            request,
          }),
        ).toMatchObject({ kind: 'refused', reason: 'settlement-pending' });
      expect(service.read('session-a')).toMatchObject({
        state: 'pending',
        requestKey: 'discard-stale',
      });
      store.abandonPending('session-a', 'discard-stale');
    }
    expect(existsSync(a.metadata.path)).toBe(true);
    expect(branchExists(repo, a.metadata.branch)).toBe(true);
  });

  test('two Station processes on one database: a second request waits for the first discard', async () => {
    const { parent, repo } = repository();
    const dbPath = join(parent, 'orchestration.sqlite');
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'merge', '--quiet', '--no-ff', '-m', 'merge', a.metadata.branch);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const paused = new WorktreeProvisioningService();
    const discard = paused.discardSessionWorktree.bind(paused);
    paused.discardSessionWorktree = async (request) => {
      entered();
      await gate;
      return discard(request);
    };
    const first = new WorktreeOutputSettlementService({
      store: storeAt(dbPath),
      worktrees: paused,
      pullRequestProviders: () => [],
    });
    const second = new WorktreeOutputSettlementService({
      store: storeAt(dbPath),
      worktrees: new WorktreeProvisioningService(),
      pullRequestProviders: () => [],
    });
    const discarding = first.settle({
      sessionId: 'session-a',
      metadata: a.metadata,
      actor: OWNER,
      stillAuthorized: allowed,
      request: { requestKey: 'discard-1', outcome: 'discarded' },
    });
    await inside;

    expect(
      await second.settle({
        sessionId: 'session-a',
        metadata: a.metadata,
        actor: OTHER,
        stillAuthorized: allowed,
        request: { requestKey: 'kept-1', outcome: 'kept' },
      }),
    ).toMatchObject({ kind: 'refused', reason: 'settlement-pending' });
    release();
    expect(await discarding).toMatchObject({
      kind: 'recorded',
      settlement: { outcome: 'discarded', actor: OWNER },
    });
    expect(second.read('session-a')).toMatchObject({
      state: 'settled',
      outcome: 'discarded',
    });
  });
});

/** A copy whose work is in its base branch: nothing goes with it. */
async function finishedWorktree(repo: string) {
  const a = await sessionWorktree(repo, 'session-a', { cleanup: true });
  git(repo, 'merge', '--quiet', '--ff-only', a.metadata.branch);
  return a;
}

describe('without a decision by a person nothing is lost', () => {
  const IGNORES =
    '.env*\nbuild/\nnode_modules/\nnotes/\n*.log\ntools/target\n.build/\n/out/\n/vendor/\n';
  const lost = {
    'a report in an ignored folder called out': (path: string) => {
      mkdirSync(join(path, 'out'));
      writeFileSync(join(path, 'out', 'report.pdf'), 'report\n');
      return { ignored: 1, names: ['out/report.pdf'] };
    },
    'a package written by hand in vendor': (path: string) => {
      mkdirSync(join(path, 'vendor', 'patched'), { recursive: true });
      writeFileSync(join(path, 'vendor', 'patched', 'index.js'), 'own\n');
      return { ignored: 1, names: ['vendor/patched/index.js'] };
    },
    'a changed file': (path: string) => {
      writeFileSync(join(path, 'README.md'), 'changed\n');
      return { names: ['README.md'] };
    },
    'a new file': (path: string) => {
      writeFileSync(join(path, 'notes.txt'), 'new\n');
      return { names: ['notes.txt'] };
    },
    'a deleted file': (path: string) => {
      rmSync(join(path, 'README.md'));
      return { names: ['README.md'] };
    },
    'a changed .env that Git ignores': (path: string) => {
      writeFileSync(join(path, '.env'), 'KEY=changed\n');
      return { ignored: 1, names: ['.env'] };
    },
    'an .envrc in a build folder': (path: string) => {
      mkdirSync(join(path, 'app', 'out'), { recursive: true });
      writeFileSync(join(path, 'app', 'out', '.envrc'), 'export KEY=1\n');
      return { ignored: 1, names: ['app/out/.envrc'] };
    },
    'a written file in a folder Git ignores': (path: string) => {
      mkdirSync(join(path, 'notes', 'deep'), { recursive: true });
      writeFileSync(join(path, 'notes', 'deep', 'plan.md'), 'plan\n');
      return { ignored: 1, names: ['notes/deep/plan.md'] };
    },
    'a change hidden by assume-unchanged': (path: string) => {
      git(path, 'update-index', '--assume-unchanged', 'README.md');
      writeFileSync(join(path, 'README.md'), 'hidden\n');
      return { names: ['README.md'] };
    },
    'a deletion hidden by skip-worktree': (path: string) => {
      git(path, 'update-index', '--skip-worktree', 'README.md');
      rmSync(join(path, 'README.md'));
      return { names: ['README.md'] };
    },
    'a change with the old size and time': (path: string) => {
      const file = join(path, 'README.md');
      const before = new Date('2026-01-01T00:00:00Z');
      git(path, 'config', 'core.trustctime', 'false');
      git(path, 'config', 'core.checkStat', 'minimal');
      utimesSync(file, before, before);
      git(path, 'update-index', '--refresh');
      writeFileSync(file, 'PROJECT\n');
      utimesSync(file, before, before);
      return { names: ['README.md'] };
    },
    'a deletion hidden by assume-unchanged': (path: string) => {
      git(path, 'update-index', '--assume-unchanged', 'README.md');
      rmSync(join(path, 'README.md'));
      return { names: ['README.md'] };
    },
    'an ignored file that is only called target': (path: string) => {
      mkdirSync(join(path, 'tools'));
      writeFileSync(join(path, 'tools', 'target'), 'by hand\n');
      return { ignored: 1, names: ['tools/target'] };
    },
    'a repository somebody made among the packages': (path: string) => {
      const local = join(path, 'app', 'node_modules', '@own', 'local');
      mkdirSync(local, { recursive: true });
      git(local, 'init', '--quiet');
      return {
        repositories: 1,
        names: ['app/node_modules/@own/local/'],
      };
    },
    'a repository in an ignored folder of notes, counted once': (
      path: string,
    ) => {
      const local = join(path, 'notes', 'local');
      mkdirSync(local, { recursive: true });
      git(local, 'init', '--quiet');
      writeFileSync(join(local, 'draft.md'), 'draft\n');
      return { repositories: 1, names: ['notes/local/'] };
    },
    'a repository in a folder that a cloud drive keeps': (path: string) => {
      const local = join(path, 'node_modules', CLOUD_FOLDER, 'local');
      mkdirSync(local, { recursive: true });
      git(local, 'init', '--quiet');
      return {
        repositories: 1,
        names: [`node_modules/${CLOUD_FOLDER}/local/`],
      };
    },
    'a repository whose .git is a file': (path: string) => {
      const local = join(path, 'build', 'deep', 'local');
      mkdirSync(local, { recursive: true });
      writeFileSync(join(local, '.git'), 'gitdir: ../elsewhere\n');
      return {
        repositories: 1,
        names: ['build/deep/local/'],
      };
    },
    'a change hidden by skip-worktree': (path: string) => {
      git(path, 'update-index', '--skip-worktree', 'README.md');
      writeFileSync(join(path, 'README.md'), 'hidden\n');
      return { names: ['README.md'] };
    },
  };

  async function ended(
    options: Parameters<typeof fixture>[0] = {},
    { ownCommit = false } = {},
  ) {
    const { parent, repo, service, store } = fixture(options);
    writeFileSync(join(repo, '.gitignore'), IGNORES);
    writeFileSync(join(repo, '.env'), 'KEY=project\n');
    git(repo, 'add', '.gitignore');
    git(repo, 'commit', '--quiet', '-m', 'ignore');
    const a = ownCommit
      ? await sessionWorktree(repo, 'session-a', { cleanup: true })
      : await finishedWorktree(repo);
    return {
      parent,
      repo,
      service,
      store,
      ...a,
      path: a.metadata.path,
      end: (
        terminalState: 'completed' | 'cancelled' | 'failed' = 'completed',
        metadata = a.metadata,
      ) =>
        service.finalizeSessionExit({
          sessionId: 'session-a',
          metadata,
          terminalState,
        }),
      expectKept: (kept: object, head = a.head) => {
        expect(existsSync(a.metadata.path)).toBe(true);
        expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(head);
        expect(service.read('session-a')).toBeUndefined();
        expect(service.readCleanupPreservation('session-a')).toEqual(kept);
      },
      /** The folder is gone; these branches have each this one commit more. */
      expectBranches: (branches: Record<string, string>) => {
        expect(existsSync(a.metadata.path)).toBe(false);
        for (const [branch, commit] of Object.entries(branches))
          expect(git(repo, 'rev-parse', `refs/heads/${branch}`)).toBe(commit);
        expect(service.read('session-a')?.evidence.branchesLeft).toEqual(
          Object.entries(branches).map(([branch, commit]) => ({
            branch,
            commits: 1,
            at: git(repo, 'show', '--no-patch', '--format=%cI', commit),
          })),
        );
      },
    };
  }

  test.each(
    (['completed', 'cancelled', 'failed'] as const).flatMap((terminalState) =>
      Object.keys(lost).map(
        (what) => [terminalState, what as keyof typeof lost] as const,
      ),
    ),
  )('%s, %s: the copy stays and says so', async (terminalState, what) => {
    const copy = await ended();
    const named = lost[what](copy.path);
    // Kept for its failure or for its work, the person hears what is in it.
    expect(await copy.end(terminalState)).toBe('preserved');
    copy.expectKept({
      reason: 'unsaved-work',
      unsaved: { files: 1, commits: 0, ...named },
    });
  });

  test('a clean copy with its own commit goes, and its branch stays', async () => {
    const copy = await ended({}, { ownCommit: true });
    expect(await copy.end()).toBe('removed');
    copy.expectBranches({ [copy.metadata.branch]: copy.head });
    expect(copy.service.readCleanupPreservation('session-a')).toBeUndefined();
  });

  test.each([
    ['.build/checkouts/parser', 'Package.swift', 'removed'],
    ['.build/checkouts/parser', undefined, 'preserved'],
    ['.build/checkouts/parser/own', 'Package.swift', 'removed'],
    ['.build/local', 'Package.swift', 'preserved'],
    ['build/_deps/json-src', 'build/CMakeCache.txt', 'removed'],
    ['build/_deps/json-src', undefined, 'preserved'],
    ['build/_deps/json', 'build/CMakeCache.txt', 'preserved'],
    ['build/_deps/a/json-src', 'build/CMakeCache.txt', 'preserved'],
  ] as const)(
    'a repository in %s, beside %s: %s',
    async (place, beside, result) => {
      const copy = await ended();
      if (beside === 'Package.swift') {
        writeFileSync(join(copy.path, beside), 'x\n');
        git(copy.path, 'add', beside);
        git(copy.path, 'commit', '--quiet', '-m', 'package');
      }
      mkdirSync(join(copy.path, place, '.git'), { recursive: true });
      if (beside?.startsWith('build/'))
        writeFileSync(join(copy.path, beside), 'x\n');
      expect(await copy.end()).toBe(result);
    },
  );

  test.each([
    ['ignored, with a tracked file in it', 'build', true],
    ['tracked', 'app', false],
  ])(
    'a repository in a folder that is %s is seen, whatever Git says',
    async (_what, folder, ignored) => {
      const copy = await ended();
      const inside = join(copy.path, folder);
      mkdirSync(inside, { recursive: true });
      writeFileSync(join(inside, '.gitkeep'), '');
      git(copy.path, 'add', ...(ignored ? ['--force'] : []), folder);
      git(copy.path, 'commit', '--quiet', '-m', 'keep the folder');
      const head = git(copy.path, 'rev-parse', 'HEAD');
      git(inside, 'init', '--quiet');
      git(inside, 'commit', '--quiet', '--allow-empty', '-m', 'only here');
      expect(git(copy.path, 'status', '--porcelain')).toBe('');
      expect(await copy.end()).toBe('preserved');
      copy.expectKept(
        {
          reason: 'unsaved-work',
          unsaved: {
            files: 1,
            commits: 0,
            repositories: 1,
            names: [`${folder}/`],
          },
        },
        head,
      );
    },
  );

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'packages Station cannot look through keep the copy, and it says so',
    async () => {
      const copy = await ended();
      const closed = join(copy.path, 'node_modules', 'closed');
      mkdirSync(closed, { recursive: true });
      chmodSync(closed, 0o000);
      try {
        expect(await copy.end()).toBe('preserved');
        copy.expectKept({ reason: 'status-unavailable' });
      } finally {
        chmodSync(closed, 0o755);
      }
    },
  );

  /** Changes a file so that Git's index can't tell: same size, same time. */
  const rewriteUnseen = (path: string, file: string) => {
    const at = join(path, file);
    const before = new Date('2026-01-01T00:00:00Z');
    utimesSync(at, before, before);
    git(path, 'update-index', '--refresh');
    writeFileSync(at, readFileSync(at, 'utf8').toUpperCase());
    utimesSync(at, before, before);
  };

  async function endedWith(files: Record<string, string>) {
    const copy = await ended();
    for (const [file, text] of Object.entries(files))
      writeFileSync(join(copy.path, file), text);
    git(copy.path, 'add', '.');
    git(copy.path, 'commit', '--quiet', '-m', 'files');
    git(copy.repo, 'merge', '--quiet', '--ff-only', copy.metadata.branch);
    return copy;
  }

  test('a rule for a filter proves nothing: the changed file stays, and Discard names it', async () => {
    const copy = await endedWith({
      '.gitattributes': 'data.bin filter=lfs\n',
      'data.bin': 'base\n',
    });
    rewriteUnseen(copy.path, 'data.bin');
    expect(await copy.end()).toBe('preserved');
    expect(
      await settlementRoute(copy.service, copy.metadata).inspect(),
    ).toMatchObject({ unsaved: { files: 1, names: ['data.bin'] } });
  });

  test.each([
    'saved',
    'changed',
    'not in the store',
    'broken in the store',
    'stored in what goes',
  ])(
    'a file that Git LFS manages goes only when the store has it: %s',
    async (what) => {
      const content = 'large content\n';
      const oid = createHash('sha256').update(content).digest('hex');
      // Another name than `lfs`, which this computer may have set up itself.
      const copy = await endedWith({
        '.gitattributes': 'big.bin filter=large-files\n',
      });
      // As Git LFS leaves it: the content in the folder, the pointer in Git,
      // and an index that knows the file by its size and time.
      const pointer = join(copy.parent, 'pointer');
      writeFileSync(
        pointer,
        `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${content.length}\n`,
      );
      const file = join(copy.path, 'big.bin');
      writeFileSync(file, content);
      const before = new Date('2026-01-01T00:00:00Z');
      utimesSync(file, before, before);
      git(
        copy.path,
        '-c',
        `filter.large-files.clean=cat '${pointer.replaceAll('\\', '/')}'`,
        'add',
        'big.bin',
      );
      git(copy.path, 'commit', '--quiet', '-m', 'big');
      git(copy.repo, 'merge', '--quiet', '--ff-only', copy.metadata.branch);
      expect(git(copy.path, 'show', 'HEAD:big.bin')).toContain(oid);
      expect(git(copy.path, 'status', '--porcelain')).toBe('');
      let objects = join(copy.repo, '.git/lfs/objects');
      if (what === 'stored in what goes') {
        const inside = join(
          git(copy.path, 'rev-parse', '--absolute-git-dir'),
          'lfs',
        );
        const config = join(copy.parent, 'gitconfig');
        git(copy.repo, 'config', '--file', config, 'lfs.storage', inside);
        vi.stubEnv('GIT_CONFIG_GLOBAL', config);
        objects = join(inside, 'objects');
      }
      if (what !== 'not in the store') {
        const store = join(objects, oid.slice(0, 2), oid.slice(2, 4));
        mkdirSync(store, { recursive: true });
        writeFileSync(
          join(store, oid),
          what === 'broken in the store' ? content.toUpperCase() : content,
        );
      }
      if (what === 'changed') {
        writeFileSync(file, content.toUpperCase());
        utimesSync(file, before, before);
      }
      try {
        expect(await copy.end()).toBe(
          what === 'saved' ? 'removed' : 'preserved',
        );
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  /** A file as it was added through this filter, in a copy that ended. */
  async function endedWithFilter(
    content: string,
    filter: { clean: string; smudge?: string },
    end: (copy: Awaited<ReturnType<typeof endedWith>>) => Promise<void>,
    driver = 'own',
    encoding: BufferEncoding = 'utf8',
  ) {
    const copy = await endedWith({
      '.gitattributes': `data.txt filter=${driver}\n`,
    });
    // The operator's own setting, where Station doesn't refuse it.
    const config = join(copy.parent, 'gitconfig');
    writeFileSync(config, '');
    for (const [name, program] of Object.entries(filter))
      git(
        copy.repo,
        'config',
        '--file',
        config,
        `filter.${driver}.${name}`,
        program,
      );
    for (const names of [config, join(copy.path, '.gitattributes')])
      writeFileSync(names, readFileSync(names, 'utf8'), encoding);
    const file = join(copy.path, 'data.txt');
    writeFileSync(file, content);
    const before = new Date('2026-01-01T00:00:00Z');
    utimesSync(file, before, before);
    execFileSync('git', ['add', '.'], {
      cwd: copy.path,
      env: { ...ENV, GIT_CONFIG_GLOBAL: config },
      windowsHide: true,
    });
    git(copy.path, 'commit', '--quiet', '-m', 'data');
    git(copy.repo, 'merge', '--quiet', '--ff-only', copy.metadata.branch);
    expect(git(copy.path, 'show', 'HEAD:data.txt')).not.toBe(content.trim());
    vi.stubEnv('GIT_CONFIG_GLOBAL', config);
    try {
      await end(copy);
    } finally {
      vi.unstubAllEnvs();
    }
  }

  test.each<[string, { smudge?: string }, string, BufferEncoding?]>([
    ['cleaning', {}, 'own'],
    // Git runs it in the copy, so it can give back what is about to go.
    ['checking out', { smudge: 'cat %f' }, 'own'],
    ['its name has an equals sign', { smudge: 'cat %f' }, 'own=v2'],
    ['its name is not in UTF-8', {}, 'r\u00e9daction', 'latin1'],
  ])(
    'a filter that replaces a part of the file is no answer when %s',
    (_when, smudge, driver, encoding) =>
      endedWithFilter(
        'token=localkey\n',
        { clean: "sed 's/^token=.*/token=REDACTED/'", ...smudge },
        async (copy) => expect(await copy.end()).toBe('preserved'),
        driver,
        encoding,
      ),
  );

  test('a filter program never runs for the look at the content', () =>
    endedWithFilter(
      'the whole text\n',
      { clean: 'tr a-z A-Z', smudge: 'echo ran >> ran.txt; tr A-Z a-z' },
      async (copy) => {
        expect(await copy.end()).toBe('preserved');
        expect(existsSync(join(copy.path, 'ran.txt'))).toBe(false);
      },
    ));

  test('a pointer longer than its file is no answer: the copy stays', () => {
    const content = 'the only copy\n';
    const oid = createHash('sha256').update(content).digest('hex');
    return endedWithFilter(
      content,
      {
        clean: `printf 'version https://git-lfs.github.com/spec/v1\\noid sha256:${oid}\\nsize ${content.length}\\n'`,
        // Git LFS would read it from a store that goes with the folder.
        smudge: `printf 'the only copy\\n'`,
      },
      async (copy) => expect(await copy.end()).toBe('preserved'),
    );
  });

  test.each([
    ['as Git wrote it', 'removed'],
    ['a note', 'preserved'],
    ['a marked note', 'preserved'],
  ] as const)('a file whose Id line is %s', async (what, result) => {
    const copy = await endedWith({
      '.gitattributes': 'notes.txt ident\n',
      'notes.txt': '$Id$\ntext\n',
    });
    const file = join(copy.path, 'notes.txt');
    unlinkSync(file);
    git(copy.path, 'checkout', '--', 'notes.txt');
    expect(readFileSync(file, 'utf8')).toMatch(/^\$Id: [0-9a-f]{40} \$/);
    if (what !== 'as Git wrote it') {
      if (what === 'a marked note')
        git(copy.path, 'update-index', '--skip-worktree', 'notes.txt');
      writeFileSync(
        file,
        readFileSync(file, 'utf8').replace(
          /[0-9a-f]{40}/,
          'ask about the tide tables'.padEnd(40, '.'),
        ),
      );
      // Git itself sees nothing.
      expect(git(copy.path, 'status', '--porcelain')).toBe('');
    }
    expect(await copy.end()).toBe(result);
  });

  test.skipIf(process.platform === 'win32')(
    'a file whose name starts with a quote is read as itself',
    async () => {
      const copy = await endedWith({ file: 'base\n', '"file"': 'base\n' });
      rewriteUnseen(copy.path, '"file"');
      expect(await copy.end()).toBe('preserved');
      expect(copy.service.readCleanupPreservation('session-a')).toMatchObject({
        unsaved: { files: 1, names: ['"file"'] },
      });
    },
  );

  test('packages, build output, logs and an untouched .env keep nothing', async () => {
    const copy = await ended();
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(copy.path, file)), { recursive: true });
      writeFileSync(join(copy.path, file), text);
    };
    write('package.json', '{}\n');
    git(copy.path, 'add', 'package.json');
    git(copy.path, 'commit', '--quiet', '-m', 'package');
    write('build/app.js', 'built\n');
    write('node_modules/pkg/.env.example', 'KEY=\n');
    write('app/node_modules/pkg/index.js', 'package\n');
    write('app/server.log', 'started\n');
    write('.env', 'KEY=project\n');
    expect(await copy.end()).toBe('removed');
    expect(existsSync(copy.path)).toBe(false);
  });

  // `build` or `out` can be anybody's folder: a build's own files show whose.
  test.each([
    ['build/app.js', undefined, 'preserved'],
    ['build/app.js', 'package.json', 'removed'],
    ['app/build/app.js', 'package.json', 'preserved'],
    ['build/app.bin', 'build/CMakeCache.txt', 'removed'],
    ['build/deep/report.pdf', 'package.json', 'preserved'],
    ['out/Shot.PNG', 'package.json', 'preserved'],
    ['out/.env', 'package.json', 'preserved'],
    ['vendor/patched/index.js', 'composer.json', 'preserved'],
    ['vendor/a/manual.pdf', 'vendor/composer/installed.json', 'removed'],
    ['vendor/a/a.go', 'vendor/modules.txt', 'removed'],
  ] as const)('%s, with %s: %s', async (file, proof, result) => {
    const copy = await ended();
    const write = (name: string) => {
      mkdirSync(dirname(join(copy.path, name)), { recursive: true });
      writeFileSync(join(copy.path, name), `${name}\n`);
    };
    if (proof) write(proof);
    if (proof && !proof.includes('/')) {
      git(copy.path, 'add', proof);
      git(copy.path, 'commit', '--quiet', '-m', 'project file');
    }
    write(file);
    expect(await copy.end()).toBe(result);
    if (result === 'preserved')
      expect(copy.service.readCleanupPreservation('session-a')).toMatchObject({
        reason: 'unsaved-work',
        unsaved: { files: 1, ignored: 1, names: [file] },
      });
  });

  test('a picture that a build copied from the commit is no work, a changed one is', async () => {
    const copy = await ended();
    writeFileSync(join(copy.path, 'package.json'), '{}\n');
    writeFileSync(join(copy.path, 'logo.png'), 'picture\r\n');
    writeFileSync(join(copy.path, 'guide.md'), 'one\ntwo\n');
    git(copy.path, 'add', '.');
    git(copy.path, 'commit', '--quiet', '-m', 'site');
    mkdirSync(join(copy.path, 'build', 'assets'), { recursive: true });
    writeFileSync(
      join(copy.path, 'build', 'assets', 'logo-1a2b.png'),
      'picture\r\n',
    );
    // As a checkout on Windows has it.
    writeFileSync(join(copy.path, 'build', 'guide.md'), 'one\r\ntwo\r\n');
    const changed = join(copy.path, 'build', 'shot.png');
    writeFileSync(changed, 'another\n');
    expect(
      await new WorktreeProvisioningService().readUnsavedWork(copy.metadata),
    ).toMatchObject({
      files: 1,
      names: ['build/shot.png'],
      buildFolders: ['build'],
    });
    rmSync(changed);
    expect(await copy.end()).toBe('removed');
  });

  // Only the chat tells that a build's file is somebody's result.
  test.each([
    ['out/report.html', 'preserved'],
    ['node_modules/pkg/patched.js', 'preserved'],
    ['coverage/index.html', 'preserved'],
    // A build's copy of a committed file, an empty folder's name, and nothing.
    ['out/page.html', 'removed'],
    ['out', 'removed'],
    [`out/${'x'.repeat(5000)}`, 'removed'],
    ['out/missing.html', 'removed'],
    [undefined, 'removed'],
  ] as const)('a chat that names %s: %s', async (named, result) => {
    const copy = await ended({
      worktrees: new WorktreeProvisioningService(undefined, undefined, {
        namedFiles: () => ({
          names: named ? [named] : [],
          kept: new Set(),
        }),
      }),
    });
    writeFileSync(join(copy.path, 'package.json'), '{}\n');
    writeFileSync(join(copy.path, 'page.html'), '<p>page</p>');
    git(copy.path, 'add', '.');
    git(copy.path, 'commit', '--quiet', '-m', 'site');
    writeFileSync(join(copy.repo, '.git', 'info', 'exclude'), '/coverage/\n');
    for (const [file, text] of [
      ['out/report.html', '<p>report</p>'],
      ['out/page.html', '<p>page</p>'],
      ['node_modules/pkg/patched.js', 'patched'],
      ['coverage/index.html', '<p>covered</p>'],
    ] as const) {
      mkdirSync(dirname(join(copy.path, file)), { recursive: true });
      writeFileSync(join(copy.path, file), text);
    }
    expect(await copy.end()).toBe(result);
    if (result === 'preserved')
      expect(copy.service.readCleanupPreservation('session-a')).toMatchObject({
        reason: 'unsaved-work',
        unsaved: { files: 1, ignored: 1, names: [named] },
      });
  });

  test('a delivered file that its chat has keeps no folder, a later version of it does', async () => {
    const delivered = '<p>report</p>';
    const kept = new Set([
      createHash('sha256').update(delivered).digest('hex'),
    ]);
    const copy = await ended({
      worktrees: new WorktreeProvisioningService(undefined, undefined, {
        namedFiles: () => ({ names: ['out/report.html'], kept }),
      }),
    });
    writeFileSync(join(copy.path, 'package.json'), '{}\n');
    git(copy.path, 'add', '.');
    git(copy.path, 'commit', '--quiet', '-m', 'site');
    const report = join(copy.path, 'out', 'report.html');
    mkdirSync(dirname(report));
    writeFileSync(report, '<p>a later report</p>');
    expect(await copy.end()).toBe('preserved');
    writeFileSync(report, delivered);
    expect(await copy.end()).toBe('removed');
  });

  test.each([
    [
      'the chat cannot be read',
      () => {
        throw new Error('unreadable');
      },
      { reason: 'status-unavailable' },
    ],
    [
      'the chat names more build files than Station compares',
      () => ({
        names: Array.from({ length: 201 }, (_, at) => `out/${at}.js`),
        kept: new Set<string>(),
      }),
      { reason: 'unsaved-work', unsaved: { files: 1, names: ['out/200.js'] } },
    ],
  ])('the copy stays when %s', async (_what, namedFiles, kept) => {
    const copy = await ended({
      worktrees: new WorktreeProvisioningService(undefined, undefined, {
        namedFiles,
      }),
    });
    writeFileSync(join(copy.path, 'package.json'), '{}\n');
    writeFileSync(join(copy.path, 'same.js'), 'same\n');
    git(copy.path, 'add', '.');
    git(copy.path, 'commit', '--quiet', '-m', 'site');
    mkdirSync(join(copy.path, 'out'));
    for (let at = 0; at < 201; at += 1)
      writeFileSync(join(copy.path, 'out', `${at}.js`), 'same\n');
    expect(await copy.end()).toBe('preserved');
    expect(copy.service.readCleanupPreservation('session-a')).toMatchObject(
      kept,
    );
  });

  test('a discard hears which build folders go with it, but no empty or installed ones', async () => {
    const copy = await ended();
    for (const file of [
      'package.json',
      'app/package.json',
      'app/build/a.js',
      'out/b.js',
      'node_modules/pkg/index.js',
    ]) {
      mkdirSync(dirname(join(copy.path, file)), { recursive: true });
      writeFileSync(join(copy.path, file), '{}\n');
    }
    mkdirSync(join(copy.path, 'build'));
    git(copy.path, 'add', '.');
    git(copy.path, 'commit', '--quiet', '-m', 'site');
    expect(
      await new WorktreeProvisioningService().readUnsavedWork(copy.metadata),
    ).toEqual({
      files: 0,
      commits: 1,
      buildFolders: ['app/build', 'out'],
    });
  });

  test('an ignored file is compared only inside the Project, never through a link', async () => {
    const copy = await ended();
    const outside = join(copy.parent, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'plan.md'), 'same\n');
    symlinkSync(outside, join(copy.repo, 'notes'), 'junction');
    mkdirSync(join(copy.path, 'notes'));
    writeFileSync(join(copy.path, 'notes', 'plan.md'), 'same\n');
    expect(await copy.end()).toBe('preserved');
    copy.expectKept({
      reason: 'unsaved-work',
      unsaved: { files: 1, commits: 0, ignored: 1, names: ['notes/plan.md'] },
    });
  });

  test.each([
    // Git's own look before a removal is the last chance to see this one,
    ['late.txt', 'worktree remove', 'normal', {}],
    ['late.txt', 'worktree remove', 'no', {}],
    // and it doesn't mind this one, so Station looks again before it.
    ['.env.local', 'status --porcelain', 'normal', { ignored: 1 }],
  ])(
    'a late %s, written before %s, stays (showUntrackedFiles %s)',
    async (file, command, shown, ignored) => {
      const runner = new SpawnGitCommandRunner();
      const [verb, option] = command.split(' ') as [string, string];
      let late: (() => void) | undefined;
      const copy = await ended({
        worktrees: new WorktreeProvisioningService({
          run: (args, options) => {
            // Station's first look asks with `-z`, the later one without.
            if (
              args.includes(verb) &&
              args.includes(option) &&
              !args.includes('-z')
            ) {
              late?.();
              late = undefined;
            }
            return runner.run(args, options);
          },
        }),
      });
      git(copy.repo, 'config', 'status.showUntrackedFiles', shown);
      late = () => writeFileSync(join(copy.path, file), 'late\n');
      expect(await copy.end()).toBe('preserved');
      expect(late).toBeUndefined();
      copy.expectKept({
        reason: 'unsaved-work',
        unsaved: { files: 1, commits: 0, names: [file], ...ignored },
      });
    },
  );

  test('the changes of a branch it left can be read, and of no other', async () => {
    const copy = await ended({}, { ownCommit: true });
    await copy.end();
    const { branch } = copy.metadata;
    const read = (name: string) =>
      copy.service.readBranchChanges({
        sessionId: 'session-a',
        metadata: copy.metadata,
        branch: name,
      });
    const changes = await read(branch);
    expect(changes?.baseBranch).toBe('main');
    expect(changes?.diff).toContain('+session-a');
    expect(await read('main')).toBeUndefined();
    // A tag called like the branch's full name is not the branch.
    git(copy.repo, 'update-ref', '-d', `refs/heads/${branch}`);
    git(copy.repo, 'tag', `refs/heads/${branch}`, 'main');
    expect(await read(branch)).toBeUndefined();
  });

  test('a base branch that moves in the last moment keeps the branch', async () => {
    const runner = new SpawnGitCommandRunner();
    let late: (() => void) | undefined;
    const copy = await ended({
      worktrees: new WorktreeProvisioningService({
        run: (args, options) => {
          if (args.includes('update-ref') && args.includes('--stdin')) {
            late?.();
            late = undefined;
          }
          return runner.run(args, options);
        },
      }),
    });
    late = () => git(copy.repo, 'reset', '--quiet', '--hard', 'HEAD~1');
    expect(await copy.end()).toBe('removed');
    expect(late).toBeUndefined();
    copy.expectBranches({ [copy.metadata.branch]: copy.head });
  });

  test('two copies on one commit, ended by two Stations at once, both leave it', async () => {
    const { repo, service, dbPath } = fixture();
    const a = await sessionWorktree(repo, 'session-a', { cleanup: true });
    const b = await sessionWorktree(repo, 'session-b', { cleanup: true });
    git(b.metadata.path, 'reset', '--quiet', '--hard', a.head);
    const other = new WorktreeOutputSettlementService({
      store: storeAt(dbPath),
      worktrees: new WorktreeProvisioningService(),
      pullRequestProviders: pullRequests(() => undefined),
    });
    const results = await Promise.all([
      service.finalizeSessionExit({
        sessionId: 'session-a',
        metadata: a.metadata,
        terminalState: 'completed',
      }),
      other.finalizeSessionExit({
        sessionId: 'session-b',
        metadata: b.metadata,
        terminalState: 'completed',
      }),
    ]);
    expect(results).toEqual(['removed', 'removed']);
    for (const { metadata } of [a, b])
      expect(git(repo, 'rev-parse', metadata.branch)).toBe(a.head);
  });

  test('a base that becomes a pointer to the branch in the last moment keeps it', async () => {
    const runner = new SpawnGitCommandRunner();
    let late: (() => void) | undefined;
    const { repo, service } = fixture({
      worktrees: new WorktreeProvisioningService({
        run: (args, options) => {
          if (args.includes('update-ref') && args.includes('--stdin')) {
            late?.();
            late = undefined;
          }
          return runner.run(args, options);
        },
      }),
    });
    const a = await sessionWorktree(repo, 'session-a', { cleanup: true });
    const own = `refs/heads/${a.metadata.branch}`;
    git(repo, 'branch', 'base', a.head);
    late = () => git(repo, 'symbolic-ref', 'refs/heads/base', own);
    expect(
      await service.finalizeSessionExit({
        sessionId: 'session-a',
        metadata: { ...a.metadata, baseRef: 'base' },
        terminalState: 'completed',
      }),
    ).toBe('removed');
    expect(late).toBeUndefined();
    expect(git(repo, 'rev-parse', own)).toBe(a.head);
  });

  test('a pushed commit stays on its branch: the remote can lose it unheard', async () => {
    const copy = await ended({}, { ownCommit: true });
    const remote = join(copy.parent, 'remote.git');
    git(copy.repo, 'init', '--quiet', '--bare', remote);
    git(copy.repo, 'remote', 'add', 'origin', remote);
    git(copy.path, 'push', '--quiet', 'origin', 'HEAD:refs/heads/work');
    expect(await copy.end()).toBe('removed');
    copy.expectBranches({ [copy.metadata.branch]: copy.head });
  });

  test('a base that only points at the branch of the copy keeps the branch', async () => {
    const copy = await ended({}, { ownCommit: true });
    const branch = `refs/heads/${copy.metadata.branch}`;
    git(copy.repo, 'symbolic-ref', 'refs/heads/alias', branch);
    expect(
      await copy.end('completed', { ...copy.metadata, baseRef: 'alias' }),
    ).toBe('removed');
    expect(git(copy.repo, 'rev-parse', branch)).toBe(copy.head);
  });

  describe('a commit made while no branch was checked out', () => {
    async function detached() {
      const copy = await ended();
      const commit = (file: string, message: string) => {
        writeFileSync(join(copy.path, file), `${file}\n`);
        git(copy.path, 'add', '.');
        git(copy.path, 'commit', '--quiet', '-m', message);
        return git(copy.path, 'rev-parse', 'HEAD');
      };
      const back = () =>
        git(copy.path, 'checkout', '--quiet', copy.metadata.branch);
      git(copy.path, 'checkout', '--quiet', '--detach');
      return { ...copy, commit, back };
    }

    test('gets a branch of its own, with a free number', async () => {
      const copy = await detached();
      git(copy.repo, 'branch', `${copy.metadata.branch}-1`);
      const taken = git(copy.repo, 'rev-parse', 'HEAD');
      const loose = copy.commit('loose.txt', 'loose');
      copy.back();
      expect(await copy.end()).toBe('removed');
      copy.expectBranches({ [`${copy.metadata.branch}-2`]: loose });
      expect(git(copy.repo, 'rev-parse', `${copy.metadata.branch}-1`)).toBe(
        taken,
      );
    });

    test('is found after a rebase that was finished', async () => {
      const copy = await detached();
      const first = copy.commit('README.md', 'one side');
      git(copy.repo, 'branch', 'original', first);
      git(copy.repo, 'checkout', '--quiet', '-b', 'side', 'HEAD~1');
      writeFileSync(join(copy.repo, 'README.md'), 'other side\n');
      git(copy.repo, 'commit', '--quiet', '-am', 'other side');
      git(copy.repo, 'checkout', '--quiet', 'main');
      expect(() => git(copy.path, 'rebase', '--quiet', 'side')).toThrow();
      writeFileSync(join(copy.path, 'README.md'), 'both\n');
      git(copy.path, 'add', '.');
      git(copy.path, '-c', 'core.editor=true', 'rebase', '--continue');
      const resolved = git(copy.path, 'rev-parse', 'HEAD');
      copy.back();
      expect(await copy.end()).toBe('removed');
      expect(git(copy.repo, 'rev-parse', `${copy.metadata.branch}-1`)).toBe(
        resolved,
      );
    });

    test('is never gone, whatever the history of Git says about it', async () => {
      const copy = await detached();
      const make = (...message: string[]) => {
        const commit = git(
          copy.path,
          'commit-tree',
          'HEAD^{tree}',
          '-p',
          'HEAD',
          '-m',
          `by hand ${message.length}`,
        );
        git(copy.path, 'update-ref', ...message, 'HEAD', commit);
        return commit;
      };
      // No words at all, and words that sound like only going somewhere.
      const silent = make();
      git(copy.path, 'checkout', '--quiet', '--detach', copy.head);
      const misleading = make('-m', 'checkout: moving from here to there');
      git(copy.path, 'checkout', '--quiet', '--detach', copy.head);
      const named = copy.commit('named.txt', 'feature: Fast-forward');
      copy.back();
      expect(await copy.end()).toBe('removed');
      const kept = git(
        copy.repo,
        'for-each-ref',
        '--format=%(objectname)',
        'refs/heads/station',
        'refs/station',
      );
      expect(new Set([silent, misleading, named]).size).toBe(3);
      for (const commit of [silent, misleading, named])
        expect(kept).toContain(commit);
    });

    test('is still named when only the second try removes the folder', async () => {
      const runner = new SpawnGitCommandRunner();
      let late: (() => void) | undefined;
      const copy = await ended({
        worktrees: new WorktreeProvisioningService({
          run: async (args, options) => {
            const result = await runner.run(args, options);
            if (args.includes('station: commit of a removed copy')) {
              late?.();
              late = undefined;
            }
            return result;
          },
        }),
      });
      git(copy.path, 'checkout', '--quiet', '--detach');
      git(copy.path, 'commit', '--quiet', '--allow-empty', '-m', 'loose');
      const loose = git(copy.path, 'rev-parse', 'HEAD');
      git(copy.path, 'checkout', '--quiet', copy.metadata.branch);
      // Somebody's own branch with such a name is nothing Station left.
      git(
        copy.repo,
        'checkout',
        '--quiet',
        '-b',
        `${copy.metadata.branch}-999`,
      );
      git(copy.repo, 'commit', '--quiet', '--allow-empty', '-m', 'own');
      git(copy.repo, 'checkout', '--quiet', 'main');
      late = () => writeFileSync(join(copy.path, '.env.local'), 'late\n');
      expect(await copy.end()).toBe('preserved');
      rmSync(join(copy.path, '.env.local'));
      // It is Station's also after a person went on with it.
      const rescued = `${copy.metadata.branch}-1`;
      expect(git(copy.repo, 'rev-parse', rescued)).toBe(loose);
      git(copy.repo, 'checkout', '--quiet', rescued);
      git(copy.repo, 'commit', '--quiet', '--allow-empty', '-m', 'further');
      git(copy.repo, 'checkout', '--quiet', 'main');
      expect(await copy.end()).toBe('removed');
      expect(
        copy.service.read('session-a')?.evidence.branchesLeft,
      ).toMatchObject([{ branch: rescued, commits: 2 }]);
    });

    test('is not named over another one that is kept there', async () => {
      const copy = await detached();
      const loose = copy.commit('loose.txt', 'loose');
      copy.back();
      const ref = `${leftRefs(copy.metadata.branch)}/${loose}`;
      git(copy.repo, 'update-ref', ref, copy.head);
      await expect(copy.end()).rejects.toThrow('Another commit is kept');
      expect(git(copy.repo, 'rev-parse', ref)).toBe(copy.head);
      expect(existsSync(copy.path)).toBe(true);
    });

    test('is kept out of sight by a discard, which does not count it as lost', async () => {
      const copy = await detached();
      const loose = copy.commit('loose.txt', 'loose');
      copy.back();
      const route = settlementRoute(copy.service, copy.metadata);
      expect(await route.inspect()).toMatchObject({
        unsaved: { files: 0, commits: 0 },
      });
      // Also when Git is in the middle of something by then.
      git(copy.repo, 'checkout', '--quiet', '-b', 'side');
      git(copy.repo, 'commit', '--quiet', '--allow-empty', '-m', 'side');
      git(copy.repo, 'checkout', '--quiet', 'main');
      git(copy.path, 'merge', '--quiet', '--no-commit', '--no-ff', 'side');
      expect((await route.discard('discard-1', copy.head)).status).toBe(201);
      expect(
        git(
          copy.repo,
          'for-each-ref',
          '--format=%(objectname)',
          'refs/station',
        ),
      ).toBe(loose);
    });

    test('shows the changes only of the commit it checked', async () => {
      const runner = new SpawnGitCommandRunner();
      let late: (() => void) | undefined;
      const copy = await ended({
        worktrees: new WorktreeProvisioningService({
          run: (args, options) => {
            if (args.some((arg) => arg.startsWith('refs/station/named/'))) {
              late?.();
              late = undefined;
            }
            return runner.run(args, options);
          },
        }),
      });
      git(copy.path, 'checkout', '--quiet', '--detach');
      git(copy.path, 'commit', '--quiet', '--allow-empty', '-m', 'loose');
      const loose = git(copy.path, 'rev-parse', 'HEAD');
      git(copy.path, 'checkout', '--quiet', copy.metadata.branch);
      expect(await copy.end()).toBe('removed');
      const branch = `${copy.metadata.branch}-1`;
      // Somebody's own work under the old name, put back between two reads.
      git(copy.repo, 'checkout', '--quiet', '-B', branch, 'main');
      writeFileSync(join(copy.repo, 'own.txt'), 'own\n');
      git(copy.repo, 'add', '.');
      git(copy.repo, 'commit', '--quiet', '-m', 'own');
      git(copy.repo, 'checkout', '--quiet', 'main');
      late = () => git(copy.repo, 'branch', '--force', branch, loose);
      expect(
        await copy.service.readBranchChanges({
          sessionId: 'session-a',
          metadata: copy.metadata,
          branch,
        }),
      ).toBeUndefined();
      expect(late).toBeUndefined();
    });

    test('is not counted by Discard once an earlier try has kept it', async () => {
      const { repo, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a', { cleanup: true });
      const { path, branch } = a.metadata;
      git(path, 'checkout', '--quiet', '--detach');
      git(path, 'commit', '--quiet', '--allow-empty', '-m', 'loose');
      const loose = git(path, 'rev-parse', 'HEAD');
      git(path, 'checkout', '--quiet', branch);
      git(repo, 'update-ref', `${leftRefs(branch)}/${loose}`, loose);
      expect(
        await settlementRoute(service, a.metadata).inspect(),
      ).toMatchObject({ unsaved: { files: 0, commits: 0 } });
    });

    test('leaves a branch and a mark that others have under its name', async () => {
      const copy = await detached();
      const loose = copy.commit('loose.txt', 'loose');
      copy.back();
      const { branch } = copy.metadata;
      git(copy.repo, 'update-ref', `${namedRefs(branch)}/1`, copy.head);
      // A person renamed Station's second one and uses its name for their own.
      git(copy.repo, 'update-ref', `${namedRefs(branch)}/2`, loose);
      git(copy.repo, 'branch', 'rescued', loose);
      git(copy.repo, 'checkout', '--quiet', '-b', `${branch}-2`);
      git(copy.repo, 'commit', '--quiet', '--allow-empty', '-m', 'own');
      git(copy.repo, 'checkout', '--quiet', 'main');
      git(copy.repo, 'branch', '-D', 'rescued');
      // A name that only points to nothing is taken as well.
      git(
        copy.repo,
        'symbolic-ref',
        `refs/heads/${branch}-3`,
        'refs/heads/someone',
      );
      expect(await copy.end()).toBe('removed');
      copy.expectBranches({ [`${branch}-4`]: loose });
      expect(branchExists(copy.repo, 'someone')).toBe(false);
      const changes = () =>
        copy.service.readBranchChanges({
          sessionId: 'session-a',
          metadata: copy.metadata,
          branch: `${branch}-4`,
        });
      expect((await changes())?.diff).toContain('+loose.txt');
      git(copy.repo, 'branch', '-m', `${branch}-4`, 'mine');
      git(copy.repo, 'branch', `${branch}-4`, `${branch}-2`);
      expect(await changes()).toBeUndefined();
      expect(git(copy.repo, 'rev-parse', `${namedRefs(branch)}/1`)).toBe(
        copy.head,
      );
    });

    test('is shown when it is a merge', async () => {
      const copy = await detached();
      git(copy.repo, 'checkout', '--quiet', '-b', 'side', 'HEAD~1');
      git(copy.repo, 'commit', '--quiet', '--allow-empty', '-m', 'side');
      git(copy.repo, 'checkout', '--quiet', 'main');
      git(copy.path, 'merge', '--quiet', '--no-ff', '--no-edit', 'side');
      const merged = git(copy.path, 'rev-parse', 'HEAD');
      copy.back();
      expect(await copy.end()).toBe('removed');
      expect(git(copy.repo, 'rev-parse', `${copy.metadata.branch}-1`)).toBe(
        merged,
      );
    });

    test('keeps the folder when Git wrote no history of it', async () => {
      const copy = await ended();
      const record = git(copy.path, 'rev-parse', '--absolute-git-dir');
      rmSync(join(record, 'logs'), { recursive: true });
      expect(await copy.end()).toBe('preserved');
      copy.expectKept({ reason: 'status-unavailable' });
    });

    test('keeps the folder when it cannot be named', async () => {
      const runner = new SpawnGitCommandRunner();
      const copy = await ended({
        worktrees: new WorktreeProvisioningService({
          run: (args, options) =>
            args.some((arg) => arg.startsWith('station: '))
              ? Promise.reject(new Error('fixture: no new branch'))
              : runner.run(args, options),
        }),
      });
      git(copy.path, 'checkout', '--quiet', '--detach');
      git(copy.path, 'commit', '--quiet', '--allow-empty', '-m', 'loose');
      git(copy.path, 'checkout', '--quiet', copy.metadata.branch);
      await expect(copy.end()).rejects.toThrow('no new branch');
      expect(existsSync(copy.path)).toBe(true);
    });
  });

  test('the copy of a failed agent stays and says so when nothing in it is unsaved', async () => {
    const copy = await ended();
    expect(await copy.end('failed')).toBe('preserved');
    copy.expectKept({ reason: 'agent-failed' });
  });

  test('a merge that is not finished stays: it can hold the only copy of an edit', async () => {
    const copy = await ended();
    git(copy.path, 'checkout', '--quiet', '-b', 'side', 'HEAD~1');
    writeFileSync(join(copy.path, 'side.txt'), 'side\n');
    git(copy.path, 'add', '.');
    git(copy.path, 'commit', '--quiet', '-m', 'side');
    git(copy.path, 'checkout', '--quiet', copy.metadata.branch);
    writeFileSync(join(copy.path, 'README.md'), 'edited\n');
    git(copy.path, 'merge', '--autostash', '--no-ff', '--no-commit', 'side');
    expect(await copy.end()).toBe('preserved');
    copy.expectKept({ reason: 'unfinished-operation' });
  });

  test('commits the branch itself gave up get no branch', async () => {
    const copy = await ended({}, { ownCommit: true });
    git(copy.path, 'commit', '--quiet', '--amend', '-m', 'better');
    git(copy.path, 'commit', '--quiet', '--allow-empty', '-m', 'more');
    git(copy.path, 'rebase', '--quiet', '--force-rebase', 'main');
    git(copy.repo, 'merge', '--quiet', '--ff-only', copy.metadata.branch);
    expect(await copy.end()).toBe('removed');
    expect(git(copy.repo, 'branch', '--list', 'station/*')).toBe('');
    expect(copy.service.read('session-a')?.evidence).not.toHaveProperty(
      'branchesLeft',
    );
  });

  test('a bisect that is not finished stays', async () => {
    const copy = await ended();
    git(copy.path, 'bisect', 'start', 'HEAD', 'HEAD~2');
    await expect(copy.end()).rejects.toThrow(/not registered/);
    copy.expectKept({ reason: 'unfinished-operation' });
  });

  test('files in a submodule folder that was never set up stay', async () => {
    const copy = await ended();
    const commit = git(copy.path, 'rev-parse', 'HEAD');
    git(
      copy.path,
      'update-index',
      '--add',
      '--cacheinfo',
      `160000,${commit},lib`,
    );
    git(copy.path, 'commit', '--quiet', '-m', 'submodule');
    git(copy.repo, 'merge', '--quiet', '--ff-only', copy.metadata.branch);
    const head = git(copy.path, 'rev-parse', 'HEAD');
    mkdirSync(join(copy.path, 'lib'), { recursive: true });
    writeFileSync(join(copy.path, 'lib', 'plan.md'), 'plan\n');
    expect(await copy.end()).toBe('preserved');
    expect(existsSync(join(copy.path, 'lib', 'plan.md'))).toBe(true);
    expect(git(copy.repo, 'rev-parse', copy.metadata.branch)).toBe(head);
    expect(copy.service.readCleanupPreservation('session-a')).toMatchObject({
      unsaved: { files: 1, names: ['lib'] },
    });
    // A file in its place is hidden just as well.
    rmSync(join(copy.path, 'lib'), { recursive: true });
    git(copy.path, 'update-index', '--skip-worktree', 'lib');
    writeFileSync(join(copy.path, 'lib'), 'plan\n');
    expect(await copy.end()).toBe('preserved');
    rmSync(join(copy.path, 'lib'));
    git(copy.path, 'update-index', '--no-skip-worktree', 'lib');
    mkdirSync(join(copy.path, 'lib'));
    git(
      copy.path,
      'update-index',
      '--cacheinfo',
      `160000,${git(copy.repo, 'rev-parse', 'main')},lib`,
    );
    expect(await copy.end()).toBe('preserved');
    git(copy.path, 'reset', '--quiet');
    expect(await copy.end()).toBe('removed');
  });

  test('staged work stays when the folder itself is gone', async () => {
    const copy = await ended();
    writeFileSync(join(copy.path, 'staged.txt'), 'staged\n');
    git(copy.path, 'add', '.');
    rmSync(copy.path, { recursive: true });
    expect(await copy.end()).toBe('preserved');
    expect(git(copy.repo, 'worktree', 'list', '--porcelain')).toContain(
      copy.metadata.branch,
    );
    expect(copy.service.readCleanupPreservation('session-a')).toEqual({
      reason: 'unsaved-work',
      unsaved: { files: 1, commits: 0, names: ['staged.txt'] },
    });
  });

  test('a copy on another branch stays and says so', async () => {
    const copy = await ended();
    git(copy.path, 'checkout', '--quiet', '-b', 'own-idea');
    await expect(copy.end()).rejects.toThrow(/not registered/);
    copy.expectKept({ reason: 'other-branch' });
  });

  test('a stash belongs to the repository and outlives the copy', async () => {
    const copy = await ended();
    writeFileSync(join(copy.path, 'README.md'), 'stashed\n');
    git(copy.path, 'stash');
    expect(await copy.end()).toBe('removed');
    expect(git(copy.repo, 'stash', 'show', '-p')).toContain('+stashed');
  });

  test('a discard is told the same, with the names', async () => {
    const copy = await ended({}, { ownCommit: true });
    lost['a changed .env that Git ignores'](copy.path);
    lost['a new file'](copy.path);
    expect(
      await settlementRoute(copy.service, copy.metadata).inspect(),
    ).toMatchObject({
      state: 'present',
      unsaved: {
        files: 2,
        commits: 1,
        ignored: 1,
        names: ['.env', 'notes.txt'],
      },
    });
  });
});

describe('cleanup policy without a decision (#4771)', () => {
  test('is recorded as exactly that, distinct from a person discarding', async () => {
    const { repo, service } = fixture();
    const a = await finishedWorktree(repo);

    expect(
      await service.finalizeSessionExit({
        sessionId: 'session-a',
        metadata: a.metadata,
        terminalState: 'completed',
      }),
    ).toBe('removed');

    expect(existsSync(a.metadata.path)).toBe(false);
    expect(service.read('session-a')).toMatchObject({
      state: 'settled',
      outcome: 'cleaned-up-without-decision',
      actor: { kind: 'station', id: 'worktree-cleanup-policy' },
      headCommit: a.head,
      evidence: {
        terminalState: 'completed',
        afterCleanup: { worktree: 'absent', branch: 'absent' },
      },
    });
    // A later discard cannot rewrite it as a person's decision.
    expect(
      await service.settle({
        sessionId: 'session-a',
        metadata: a.metadata,
        actor: OWNER,
        stillAuthorized: allowed,
        request: { requestKey: 'discard-1', outcome: 'discarded' },
      }),
    ).toMatchObject({ kind: 'refused', reason: 'already-settled' });
  });

  test.each(['clean', 'new branch head'] as const)(
    'Session cleanup starts without force and preserves a moved branch (%s)',
    async (state) => {
      const runner = new SpawnGitCommandRunner();
      const removals: string[][] = [];
      let exactlyBeforeRemoval: (() => void) | undefined;
      const worktrees = new WorktreeProvisioningService({
        run: (args, options) => {
          if (args.includes('worktree') && args.includes('remove')) {
            removals.push(args);
            exactlyBeforeRemoval?.();
            exactlyBeforeRemoval = undefined;
          }
          return runner.run(args, options);
        },
      });
      const { repo, service } = fixture({ worktrees });
      const a = await finishedWorktree(repo);
      let moved: string | undefined;
      if (state === 'new branch head') {
        exactlyBeforeRemoval = () => {
          git(a.metadata.path, 'commit', '--allow-empty', '-m', 'later change');
          moved = git(a.metadata.path, 'rev-parse', 'HEAD');
        };
      }
      expect(
        await service.finalizeSessionExit({
          sessionId: 'session-a',
          metadata: a.metadata,
          terminalState: 'completed',
        }),
      ).toBe('removed');
      expect(existsSync(a.metadata.path)).toBe(false);
      expect(removals.map((args) => args.includes('--force'))).toEqual([false]);
      expect(branchExists(repo, a.metadata.branch)).toBe(
        state === 'new branch head',
      );
      if (state === 'new branch head') {
        expect(moved).toMatch(/^[a-f0-9]{40}$/);
        expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(moved);
      }
      expect(service.read('session-a')?.evidence.afterCleanup).toMatchObject({
        worktree: 'absent',
        branch: state === 'new branch head' ? 'present' : 'absent',
      });
    },
  );

  test('a decision made first stands when cleanup later removes the worktree', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a', { cleanup: true });
    git(repo, 'merge', '--quiet', '--no-ff', '-m', 'merge', a.metadata.branch);
    await service.settle({
      sessionId: 'session-a',
      metadata: a.metadata,
      actor: OWNER,
      stillAuthorized: allowed,
      request: { requestKey: 'kept-1', outcome: 'kept' },
    });
    const kept = service.read('session-a');

    await service.finalizeSessionExit({
      sessionId: 'session-a',
      metadata: a.metadata,
      terminalState: 'completed',
    });

    expect(existsSync(a.metadata.path)).toBe(false);
    expect(service.read('session-a')).toEqual(kept);
  });

  test('a preserved worktree records nothing', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    expect(
      await service.finalizeSessionExit({
        sessionId: 'session-a',
        metadata: a.metadata,
        terminalState: 'completed',
      }),
    ).toBe('preserved');
    expect(service.read('session-a')).toBeUndefined();
  });
});

/** A provisioning service whose branch deletion stops the process first. */
function stoppingBeforeBranchDeletion() {
  const worktrees = new WorktreeProvisioningService();
  Reflect.set(worktrees, 'deleteOwnBranch', async () => {
    throw new Error('process stopped after the worktree was removed');
  });
  return worktrees;
}

const discardBy = (
  service: WorktreeOutputSettlementService,
  a: { metadata: WorktreeSessionMetadata },
  options: { requestKey?: string; acceptUncommittedLoss?: boolean } = {},
) =>
  service.settle({
    sessionId: 'session-a',
    metadata: a.metadata,
    actor: OWNER,
    stillAuthorized: allowed,
    request: {
      requestKey: options.requestKey ?? 'discard-1',
      outcome: 'discarded',
      ...(options.acceptUncommittedLoss ? { acceptUncommittedLoss: true } : {}),
    },
  });

describe('a branch another checkout has (#4771)', () => {
  test('a fresh discard is refused before anything is removed', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(
      repo,
      'checkout',
      '--quiet',
      '--ignore-other-worktrees',
      a.metadata.branch,
    );

    expect(await discardBy(service, a)).toMatchObject({
      kind: 'refused',
      reason: 'branch-checked-out-elsewhere',
    });
    expect(existsSync(a.metadata.path)).toBe(true);
    expect(branchExists(repo, a.metadata.branch)).toBe(true);
    expect(git(repo, 'symbolic-ref', 'HEAD')).toBe(
      `refs/heads/${a.metadata.branch}`,
    );
    expect(git(repo, 'rev-parse', '--verify', 'HEAD')).toBe(a.head);
    expect(service.read('session-a')).toBeUndefined();
  });

  test('a crash after the worktree was removed converges: the branch is deleted, or kept when checked out since', async () => {
    for (const checkedOutSince of [false, true]) {
      const { parent, repo } = repository();
      const dbPath = join(parent, 'orchestration.sqlite');
      const a = await sessionWorktree(repo, 'session-a');
      const crashing = new WorktreeOutputSettlementService({
        store: storeAt(dbPath),
        worktrees: stoppingBeforeBranchDeletion(),
        pullRequestProviders: () => [],
      });
      await expect(discardBy(crashing, a)).rejects.toThrow(/process stopped/);
      expect(existsSync(a.metadata.path)).toBe(false);
      expect(branchExists(repo, a.metadata.branch)).toBe(true);
      if (checkedOutSince) git(repo, 'switch', '--quiet', a.metadata.branch);

      const restarted = new WorktreeOutputSettlementService({
        store: storeAt(dbPath),
        worktrees: new WorktreeProvisioningService(),
        pullRequestProviders: () => [],
      });
      expect(await discardBy(restarted, a)).toMatchObject({
        kind: 'recorded',
        settlement: {
          outcome: 'discarded',
          evidence: checkedOutSince
            ? {
                removedWorktree: false,
                removedBranch: false,
                branchKept: 'checked-out-elsewhere',
              }
            : { removedWorktree: false, removedBranch: true },
        },
      });
      expect(branchExists(repo, a.metadata.branch)).toBe(checkedOutSince);
      // The base checkout still resolves its HEAD either way.
      expect(git(repo, 'rev-parse', '--verify', 'HEAD')).toMatch(/^[0-9a-f]+$/);
    }
  });
});

describe('kept against a base of HEAD (#4771)', () => {
  const keep = (
    service: WorktreeOutputSettlementService,
    a: { metadata: WorktreeSessionMetadata },
    requestKey: string,
  ) =>
    service.settle({
      sessionId: 'session-a',
      metadata: a.metadata,
      actor: OWNER,
      stillAuthorized: allowed,
      request: { requestKey, outcome: 'kept' },
    });

  test('a detached base checkout, or one on the Session branch, is not a base', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    expect(a.metadata.baseRef).toBe('HEAD');

    git(repo, 'checkout', '--quiet', '--detach', a.head);
    expect(await keep(service, a, 'kept-1')).toMatchObject({
      kind: 'refused',
      reason: 'base-detached',
    });
    git(
      repo,
      'checkout',
      '--quiet',
      '--ignore-other-worktrees',
      a.metadata.branch,
    );
    expect(await keep(service, a, 'kept-2')).toMatchObject({
      kind: 'refused',
      reason: 'base-is-session-branch',
    });
    expect(service.read('session-a')).toBeUndefined();
  });

  test('a fast-forward merge is kept, naming the branch HEAD named', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'merge', '--quiet', '--ff-only', a.metadata.branch);

    expect(await keep(service, a, 'kept-1')).toMatchObject({
      kind: 'recorded',
      settlement: {
        headCommit: a.head,
        evidence: { containingCommit: a.head, baseBranch: 'main' },
      },
    });
  });
});

describe('what a discard checks and records (#4771)', () => {
  test('is refused while a turn runs in the Session worktree', async () => {
    const busy: string[] = [];
    const { repo, service } = fixture({
      isWorkspaceBusy: (path) => busy.includes(path),
    });
    const a = await sessionWorktree(repo, 'session-a');
    busy.push(a.metadata.path);

    expect(await discardBy(service, a)).toMatchObject({
      kind: 'refused',
      reason: 'session-running',
    });
    expect(existsSync(a.metadata.path)).toBe(true);
    expect(service.read('session-a')).toBeUndefined();
    busy.length = 0;
    expect((await discardBy(service, a)).kind).toBe('recorded');
  });

  test('ignored files go without acceptance, and the record counts them', async () => {
    const { repo, service } = fixture();
    writeFileSync(join(repo, '.gitignore'), '.env\n');
    git(repo, 'add', '.gitignore');
    git(repo, 'commit', '--quiet', '-m', 'ignore');
    const a = await sessionWorktree(repo, 'session-a');
    writeFileSync(join(a.metadata.path, '.env'), 'SECRET=local\n');

    expect(await discardBy(service, a)).toMatchObject({
      kind: 'recorded',
      settlement: {
        evidence: { hadUncommittedChanges: false, ignoredEntries: 1 },
      },
    });
  });

  test('a branch that moved after inspection is refused with nothing removed', async () => {
    const worktrees = new WorktreeProvisioningService();
    const discard = worktrees.discardSessionWorktree.bind(worktrees);
    let a!: { metadata: WorktreeSessionMetadata; head: string };
    worktrees.discardSessionWorktree = async (request) => {
      writeFileSync(join(a.metadata.path, 'late.txt'), 'late\n');
      git(a.metadata.path, 'add', 'late.txt');
      git(a.metadata.path, 'commit', '--quiet', '-m', 'late');
      return discard(request);
    };
    const { repo, service } = fixture({ worktrees });
    a = await sessionWorktree(repo, 'session-a');

    expect(await discardBy(service, a)).toMatchObject({
      kind: 'refused',
      reason: 'branch-moved',
    });
    expect(existsSync(join(a.metadata.path, 'late.txt'))).toBe(true);
    expect(branchExists(repo, a.metadata.branch)).toBe(true);
    expect(service.read('session-a')).toBeUndefined();
  });

  test('a repository config that names a program refuses without running it', async () => {
    const { parent, repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    const marker = join(parent, 'filter-ran');
    git(repo, 'config', 'filter.evil.clean', `sh -c 'touch ${marker}; cat'`);
    writeFileSync(join(a.metadata.path, '.gitattributes'), '* filter=evil\n');

    expect(await discardBy(service, a)).toMatchObject({
      kind: 'refused',
      reason: 'unsafe-repository-config',
    });
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(a.metadata.path)).toBe(true);
  });

  test('a branch turned into a symbolic ref is refused and its target kept', async () => {
    const { repo } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'worktree', 'remove', a.metadata.path);
    git(repo, 'update-ref', '-d', `refs/heads/${a.metadata.branch}`);
    git(
      repo,
      'symbolic-ref',
      `refs/heads/${a.metadata.branch}`,
      'refs/heads/main',
    );

    expect(
      await new WorktreeProvisioningService().discardSessionWorktree({
        metadata: a.metadata,
        sessionId: 'session-a',
        expectedHead: a.head,
        acceptUncommittedLoss: true,
      }),
    ).toMatchObject({ kind: 'refused', reason: 'unsafe-config' });
    expect(branchExists(repo, 'main')).toBe(true);
  });
});

describe('a worktree path that is no longer the worktree (#4771)', () => {
  test('a symlink, another repository, or a moved repository is refused and nothing behind it is touched', async () => {
    // A symlink to the moved worktree: `git worktree remove` would delete
    // through it.
    {
      const { parent, repo, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a');
      mkdirSync(join(parent, 'moved'));
      const moved = join(parent, 'moved', basename(a.metadata.path));
      renameSync(a.metadata.path, moved);
      symlinkSync(moved, a.metadata.path);
      expect(
        await discardBy(service, a, { acceptUncommittedLoss: true }),
      ).toMatchObject({
        kind: 'refused',
        reason: 'worktree-path-not-a-directory',
      });
      expect(existsSync(join(moved, 'session-a.txt'))).toBe(true);
      expect(branchExists(repo, a.metadata.branch)).toBe(true);
    }
    {
      const { repo, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a');
      rmSync(a.metadata.path, { recursive: true, force: true });
      mkdirSync(a.metadata.path);
      git(a.metadata.path, 'init', '--quiet');
      writeFileSync(join(a.metadata.path, 'precious.txt'), 'mine\n');
      expect(
        await discardBy(service, a, { acceptUncommittedLoss: true }),
      ).toMatchObject({ kind: 'refused', reason: 'worktree-replaced' });
      expect(existsSync(join(a.metadata.path, 'precious.txt'))).toBe(true);
    }
    {
      const { parent, repo, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a');
      renameSync(repo, join(parent, 'repo-moved'));
      expect(await discardBy(service, a)).toMatchObject({
        kind: 'refused',
        reason: 'repository-missing',
      });
      expect(service.read('session-a')).toBeUndefined();
    }
  });
});

describe('cleanup records what is actually gone (#4771)', () => {
  test.each(['unsafe-config', 'status-unavailable'] as const)(
    'records cleanup preservation when changes cannot be checked (%s)',
    async (reason) => {
      const real = new SpawnGitCommandRunner();
      const worktrees = new WorktreeProvisioningService({
        run: (args, options) => {
          if (reason === 'status-unavailable' && args.includes('status'))
            return Promise.reject(new Error('status fixture unavailable'));
          return real.run(args, options);
        },
      });
      const { repo, service, store } = fixture({ worktrees });
      const a = await sessionWorktree(repo, 'session-a', { cleanup: true });
      if (reason === 'unsafe-config')
        git(repo, 'config', 'filter.fixture.clean', 'cat');
      expect(
        await service.finalizeSessionExit({
          sessionId: 'session-a',
          metadata: a.metadata,
          terminalState: 'completed',
        }),
      ).toBe('preserved');
      expect(store.readCleanupPreservation('session-a')).toEqual({ reason });
      expect(existsSync(a.metadata.path)).toBe(true);
      expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(a.head);
      expect(service.read('session-a')).toBeUndefined();
    },
  );

  test('cleanup does not run on a worktree path that is now a symlink', async () => {
    const { parent, repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a', { cleanup: true });
    mkdirSync(join(parent, 'moved'));
    const moved = join(parent, 'moved', basename(a.metadata.path));
    renameSync(a.metadata.path, moved);
    symlinkSync(moved, a.metadata.path);

    await expect(
      service.finalizeSessionExit({
        sessionId: 'session-a',
        metadata: a.metadata,
        terminalState: 'completed',
      }),
    ).rejects.toThrow(/symlink or not a directory/);
    expect(existsSync(join(moved, 'session-a.txt'))).toBe(true);
    expect(service.read('session-a')).toBeUndefined();
  });

  test('a branch the cleanup could not delete is recorded as still present', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a', { cleanup: true });
    git(
      repo,
      'checkout',
      '--quiet',
      '--ignore-other-worktrees',
      a.metadata.branch,
    );

    expect(
      await service.finalizeSessionExit({
        sessionId: 'session-a',
        metadata: a.metadata,
        terminalState: 'completed',
      }),
    ).toBe('removed');
    expect(branchExists(repo, a.metadata.branch)).toBe(true);
    expect(service.read('session-a')).toMatchObject({
      outcome: 'cleaned-up-without-decision',
      evidence: { afterCleanup: { worktree: 'absent', branch: 'present' } },
    });
  });
});

describe('the forge read is bounded (#4771)', () => {
  test('a forge that never answers is refused as unavailable', async () => {
    const { repo, store } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    const silent = {
      id: 'github',
      canServeHost: () => true,
      getPullRequestByIdentity: () => new Promise(() => undefined),
    } as unknown as IPullRequestProvider;
    const service = new WorktreeOutputSettlementService({
      store,
      worktrees: new WorktreeProvisioningService(),
      pullRequestProviders: () => [silent],
      forgeDeadlineMs: 50,
    });

    expect(
      await service.settle({
        sessionId: 'session-a',
        metadata: a.metadata,
        actor: OWNER,
        stillAuthorized: allowed,
        request: {
          requestKey: 'released-1',
          outcome: 'released',
          pullRequest: PULL_REQUEST,
        },
      }),
    ).toMatchObject({
      kind: 'refused',
      reason: 'pull-request-unavailable',
      detail: 'The forge did not answer in time.',
    });
  });
});

describe('the intent precedes the Git effect (#4771)', () => {
  test('the pending intent is already recorded when the removal runs', async () => {
    const worktrees = new WorktreeProvisioningService();
    const discard = worktrees.discardSessionWorktree.bind(worktrees);
    const seen: Array<ReturnType<WorktreeOutputSettlementStore['read']>> = [];
    let store!: WorktreeOutputSettlementStore;
    worktrees.discardSessionWorktree = async (request) => {
      seen.push(store.read('session-a'));
      return discard(request);
    };
    const fixed = fixture({ worktrees });
    store = fixed.store;
    const a = await sessionWorktree(fixed.repo, 'session-a');

    expect((await discardBy(fixed.service, a)).kind).toBe('recorded');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.record).toMatchObject({
      state: 'pending',
      outcome: 'discarded',
      requestKey: 'discard-1',
      headCommit: a.head,
    });
  });
});

describe('a base that moved with an edit to the same file (#4771)', () => {
  test('kept is refused until a merge that resolves the overlap contains the head', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a', { commit: false });
    writeFileSync(
      join(a.metadata.path, 'README.md'),
      'project, Session edit\n',
    );
    git(a.metadata.path, 'commit', '--quiet', '-am', 'session edit');
    const head = git(a.metadata.path, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'README.md'), 'project, base edit\n');
    git(repo, 'commit', '--quiet', '-am', 'base edit');
    const keep = (requestKey: string) =>
      service.settle({
        sessionId: 'session-a',
        metadata: a.metadata,
        actor: OWNER,
        stillAuthorized: allowed,
        request: { requestKey, outcome: 'kept' },
      });

    expect(await keep('kept-1')).toMatchObject({
      kind: 'refused',
      reason: 'base-does-not-contain-head',
    });
    expect(service.read('session-a')).toBeUndefined();

    // The merge conflicts on README.md; the person resolves it.
    expect(() =>
      git(
        repo,
        'merge',
        '--quiet',
        '--no-ff',
        '-m',
        'merge',
        a.metadata.branch,
      ),
    ).toThrow();
    writeFileSync(join(repo, 'README.md'), 'project, both edits\n');
    git(repo, 'add', 'README.md');
    git(repo, 'commit', '--quiet', '--no-edit');
    const merged = git(repo, 'rev-parse', 'HEAD');

    expect(await keep('kept-2')).toMatchObject({
      kind: 'recorded',
      settlement: {
        headCommit: head,
        evidence: { containingCommit: merged, baseBranch: 'main' },
      },
    });
  });
});

describe('what names the base (#4771)', () => {
  const keepAgainst = (
    service: WorktreeOutputSettlementService,
    a: { metadata: WorktreeSessionMetadata },
    baseRef: string,
  ) =>
    service.settle({
      sessionId: 'session-a',
      metadata: { ...a.metadata, baseRef },
      actor: OWNER,
      stillAuthorized: allowed,
      request: { requestKey: `kept-${baseRef}`, outcome: 'kept' },
    });

  test('every spelling of a detached HEAD is detached', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'checkout', '--quiet', '--detach', a.head);

    expect(await keepAgainst(service, a, '@')).toMatchObject({
      kind: 'refused',
      reason: 'base-detached',
    });
    // `head` names `.git/HEAD` only where the filesystem folds case; on a
    // case-sensitive one it names nothing. Either way nothing is kept.
    const foldsCase = existsSync(join(repo, '.git', 'head'));
    expect(await keepAgainst(service, a, 'head')).toMatchObject({
      kind: 'refused',
      reason: foldsCase ? 'base-detached' : 'base-unresolvable',
    });
    expect(service.read('session-a')).toBeUndefined();
  });

  test('a tag with the branch name does not stand in for the branch', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'tag', 'main', a.head);

    expect(await keepAgainst(service, a, 'main')).toMatchObject({
      kind: 'refused',
      reason: 'base-does-not-contain-head',
    });
    expect(service.read('session-a')).toBeUndefined();
  });

  test('a remote-tracking branch, or a branch with a slash in its name, is a base', async () => {
    for (const [baseRef, baseBranch] of [
      ['origin/main', 'origin/main'],
      ['refs/remotes/origin/main', 'origin/main'],
      ['release/2026', 'release/2026'],
    ] as const) {
      const { repo, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a');
      git(
        repo,
        'merge',
        '--quiet',
        '--no-ff',
        '-m',
        'merge',
        a.metadata.branch,
      );
      const tip = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'update-ref', 'refs/remotes/origin/main', tip);
      git(repo, 'branch', 'release/2026', tip);

      expect(await keepAgainst(service, a, baseRef)).toMatchObject({
        kind: 'recorded',
        settlement: { evidence: { containingCommit: tip, baseBranch } },
      });
    }
  });

  test('a special ref such as ORIG_HEAD is unresolvable, not detached', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'update-ref', 'ORIG_HEAD', a.head);

    expect(await keepAgainst(service, a, 'ORIG_HEAD')).toMatchObject({
      kind: 'refused',
      reason: 'base-unresolvable',
    });
    expect(service.read('session-a')).toBeUndefined();
  });

  test('a commit id or a tag names no branch to keep onto', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'tag', 'v1', a.head);

    for (const baseRef of [a.head, 'v1', 'refs/tags/v1'])
      expect(await keepAgainst(service, a, baseRef)).toMatchObject({
        kind: 'refused',
        reason: 'base-unresolvable',
      });
    expect(service.read('session-a')).toBeUndefined();
  });
});

describe('registrations of the branch elsewhere (#4771)', () => {
  test.each(['discard', 'cleanup'] as const)(
    '%s keeps the branch while another checkout is offline',
    async (operation) => {
      const { parent, repo, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a', {
        cleanup: operation === 'cleanup',
      });
      const other = join(parent, 'other-checkout');
      const offline = join(parent, 'offline-checkout');
      git(repo, 'worktree', 'add', '--force', other, a.metadata.branch);
      renameSync(other, offline);
      expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(
        'prunable ',
      );
      expect(() => git(repo, 'branch', '-D', a.metadata.branch)).toThrow(
        'used by worktree',
      );
      if (operation === 'discard') {
        const result = await settlementRoute(service, a.metadata).discard(
          'offline-other',
          a.head,
        );
        expect(branchExists(repo, a.metadata.branch)).toBe(true);
        expect(result.status).toBe(409);
        expect(await result.json()).toMatchObject({
          code: 'branch-checked-out-elsewhere',
        });
        expect(service.read('session-a')).toBeUndefined();
        expect(existsSync(a.metadata.path)).toBe(true);
      } else {
        expect(
          await service.finalizeSessionExit({
            sessionId: 'session-a',
            metadata: a.metadata,
            terminalState: 'completed',
          }),
        ).toBe('removed');
        expect(branchExists(repo, a.metadata.branch)).toBe(true);
        expect(existsSync(a.metadata.path)).toBe(false);
      }
      renameSync(offline, other);
      expect(git(other, 'rev-parse', 'HEAD')).toBe(a.head);
      expect(git(other, 'status', '--porcelain')).toBe('');
    },
  );
});

describe('Session exit under the preserve policy (#4771)', () => {
  test('a symlinked worktree path is left untouched, quietly', async () => {
    const { parent, repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    expect(a.metadata.cleanupPolicy).toBe('preserve');
    mkdirSync(join(parent, 'moved'));
    const moved = join(parent, 'moved', basename(a.metadata.path));
    renameSync(a.metadata.path, moved);
    symlinkSync(moved, a.metadata.path);

    expect(
      await service.finalizeSessionExit({
        sessionId: 'session-a',
        metadata: a.metadata,
        terminalState: 'completed',
      }),
    ).toBe('preserved');
    expect(existsSync(join(moved, 'session-a.txt'))).toBe(true);
    expect(service.read('session-a')).toBeUndefined();
  });
});

describe('discard while leaving an unrelated folder (#6049)', () => {
  test('branch-only discard leaves the folder and both prunable Git records', async () => {
    const runner = new SpawnGitCommandRunner();
    const commands: string[][] = [];
    const worktrees = new WorktreeProvisioningService({
      run: (args, options) => {
        commands.push(args);
        return runner.run(args, options);
      },
    });
    const { repo, service } = fixture({ worktrees });
    const a = await sessionWorktree(repo, 'session-a');
    const other = await sessionWorktree(repo, 'session-other');
    const record = git(a.metadata.path, 'rev-parse', '--absolute-git-dir');
    const unrelated = git(
      other.metadata.path,
      'rev-parse',
      '--absolute-git-dir',
    );
    rmSync(a.metadata.path, { recursive: true });
    rmSync(other.metadata.path, { recursive: true });
    mkdirSync(a.metadata.path);
    const file = join(a.metadata.path, 'personal.bin');
    const original = Buffer.from([0xff, 0, 1, 0xfe]);
    writeFileSync(file, original);
    const initial = git(repo, 'worktree', 'list', '--porcelain');
    expect(initial.match(/^prunable /gm)).toHaveLength(2);
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({
      state: 'folder-not-worktree',
      head: a.head,
      pathKind: 'folder',
      leftByDiscard: false,
    });

    const refused = await route.discard('ordinary', a.head);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'worktree-replaced' });
    expect(service.read('session-a')).toBeUndefined();
    expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(a.head);
    expect(readFileSync(file)).toEqual(original);

    const result = await route.discard('leave-folder', a.head, undefined, {
      leaveFolder: true,
    });
    expect(result.status).toBe(201);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file)).toEqual(original);
    expect(existsSync(record)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
    expect(git(repo, 'rev-parse', other.metadata.branch)).toBe(other.head);
    expect(branchExists(repo, a.metadata.branch)).toBe(false);
    expect(
      commands.some(
        (args) => args.includes('worktree') && args.includes('remove'),
      ),
    ).toBe(false);
    expect(service.read('session-a')?.evidence).toMatchObject({
      leftFolder: true,
      leftFolderBy: OWNER,
      registrationLeft: true,
      removedWorktree: false,
      removedBranch: true,
    });
    expect(service.read('session-a')?.evidence).not.toHaveProperty(
      'hadUncommittedChanges',
    );
  });

  test.each(['personal', 'detached'] as const)(
    'branch-only discard keeps the %s checkout registered at the path',
    async (checkout) => {
      const { repo, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a');
      const change =
        checkout === 'detached' ? ['--detach', a.head] : ['-c', checkout];
      git(a.metadata.path, 'switch', ...change);
      const file = join(a.metadata.path, 'personal.txt');
      writeFileSync(file, 'work in progress');
      const route = settlementRoute(service, a.metadata);
      expect(await route.inspect()).toMatchObject({
        state: 'folder-not-worktree',
        head: a.head,
        checkout: checkout === 'detached' ? 'detached' : 'other-branch',
        pathListed: true,
      });
      const response = await route.discard(
        'leave-checkout',
        a.head,
        undefined,
        {
          leaveFolder: true,
        },
      );
      expect(response.status).toBe(201);
      expect(branchExists(repo, a.metadata.branch)).toBe(false);
      expect(git(a.metadata.path, 'branch', '--show-current')).toBe(
        checkout === 'detached' ? '' : checkout,
      );
      expect(git(a.metadata.path, 'rev-parse', 'HEAD')).toBe(a.head);
      expect(readFileSync(file, 'utf8')).toBe('work in progress');
      expect(service.read('session-a')?.evidence).toMatchObject({
        registrationLeft: true,
        leftFolder: true,
      });
    },
  );

  test('branch-only discard refuses when the real worktree is intact', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    const route = settlementRoute(service, a.metadata);
    const response = await route.discard('intact', a.head, true, {
      leaveFolder: true,
    });
    expect(branchExists(repo, a.metadata.branch)).toBe(true);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'folder-is-worktree' });
    expect(service.read('session-a')).toBeUndefined();
    expect(git(a.metadata.path, 'rev-parse', 'HEAD')).toBe(a.head);
  });

  test.each(['classifier output', 'shared pointer parser'] as const)(
    'branch-only discard independently refuses the real checkout when the %s says foreign',
    async (fault) => {
      const worktrees = new WorktreeProvisioningService();
      const { repo, service } = fixture({ worktrees });
      const a = await sessionWorktree(repo, 'session-a');
      const pointerParser = await import('../git-directory-confinement.js');
      const shape = { shape: 'foreign' } as const;
      const stub =
        fault === 'shared pointer parser'
          ? vi
              .spyOn(pointerParser, 'linkedWorktreeLocation')
              .mockResolvedValue(shape)
          : vi.fn().mockResolvedValue(shape);
      if (fault === 'classifier output')
        Object.defineProperty(worktrees, 'sessionWorktreeLocation', {
          value: stub,
        });

      try {
        const route = settlementRoute(service, a.metadata);
        expect(await route.inspect()).toMatchObject({
          state: 'folder-not-worktree',
        });
        const response = await route.discard(
          'foreign-classification',
          a.head,
          undefined,
          { leaveFolder: true },
        );
        expect(branchExists(repo, a.metadata.branch)).toBe(true);
        expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(a.head);
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
          code: 'folder-is-worktree',
        });
        expect(stub).toHaveBeenCalled();
        expect(service.read('session-a')?.state).not.toBe('settled');
      } finally {
        vi.restoreAllMocks();
      }
    },
  );

  test.each(['moved', 'checked-out-elsewhere'] as const)(
    'branch-only discard refuses when the branch is %s',
    async (change) => {
      const { repo, parent, service } = fixture();
      const a = await sessionWorktree(repo, 'session-a');
      git(repo, 'worktree', 'remove', a.metadata.path);
      const file = a.metadata.path;
      writeFileSync(file, 'keep my file');
      const route = settlementRoute(service, a.metadata);
      expect(await route.inspect()).toMatchObject({
        state: 'folder-not-worktree',
        head: a.head,
        pathKind: 'file-or-link',
      });
      if (change === 'moved') {
        git(
          repo,
          'update-ref',
          `refs/heads/${a.metadata.branch}`,
          git(repo, 'rev-parse', 'main'),
        );
      } else {
        git(
          repo,
          'worktree',
          'add',
          join(parent, 'another-checkout'),
          a.metadata.branch,
        );
      }
      const head = git(repo, 'rev-parse', a.metadata.branch);
      const response = await route.discard(
        'protected-branch',
        a.head,
        undefined,
        { leaveFolder: true },
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code:
          change === 'moved' ? 'branch-moved' : 'branch-checked-out-elsewhere',
      });
      expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(head);
      expect(readFileSync(file, 'utf8')).toBe('keep my file');
      expect(service.read('session-a')).toBeUndefined();
    },
  );

  test('a checkout from another repository is recognized before any pending discard', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    const originalRecord = git(
      a.metadata.path,
      'rev-parse',
      '--absolute-git-dir',
    );
    const { repo: foreign } = repository('foreign-repo');
    rmSync(a.metadata.path, { recursive: true });
    git(foreign, 'worktree', 'add', '-b', 'foreign-work', a.metadata.path);
    const foreignRecord = git(
      a.metadata.path,
      'rev-parse',
      '--absolute-git-dir',
    );
    const foreignHead = git(a.metadata.path, 'rev-parse', 'HEAD');
    writeFileSync(
      join(a.metadata.path, 'foreign.txt'),
      'work in progress in the other repository',
    );
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(
      gitPath(a.metadata.path),
    );
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({
      state: 'folder-not-worktree',
      head: a.head,
      leftByDiscard: false,
    });
    for (const key of ['first', 'second', 'third']) {
      const refusal = await route.discard(key, a.head, true);
      expect(refusal.status).toBe(409);
      expect(await refusal.json()).toMatchObject({ code: 'worktree-replaced' });
      expect(service.read('session-a')).toBeUndefined();
    }
    const result = await route.discard('leave-foreign', a.head, undefined, {
      leaveFolder: true,
    });
    expect(result.status).toBe(201);
    expect(existsSync(originalRecord)).toBe(true);
    expect(existsSync(foreignRecord)).toBe(true);
    expect(git(a.metadata.path, 'rev-parse', 'HEAD')).toBe(foreignHead);
    expect(readFileSync(join(a.metadata.path, 'foreign.txt'), 'utf8')).toBe(
      'work in progress in the other repository',
    );
    expect(branchExists(repo, a.metadata.branch)).toBe(false);
    expect(service.read('session-a')?.evidence).toMatchObject({
      registrationLeft: true,
      leftFolder: true,
    });
  });

  test('an independent clone at the path is refused by ordinary discard', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    const { repo: foreign } = repository('foreign-repo');
    rmSync(a.metadata.path, { recursive: true });
    git(repo, 'clone', foreign, a.metadata.path);
    const foreignHead = git(a.metadata.path, 'rev-parse', 'HEAD');
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({
      state: 'folder-not-worktree',
      head: a.head,
    });
    const refusal = await route.discard('clone', a.head, true);
    expect(refusal.status).toBe(409);
    expect(await refusal.json()).toMatchObject({ code: 'worktree-replaced' });
    expect(service.read('session-a')).toBeUndefined();
    expect(git(a.metadata.path, 'rev-parse', 'HEAD')).toBe(foreignHead);
    expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(a.head);
  });

  test('clear record makes no Git writes and refuses mutually exclusive choices', async () => {
    const runner = new SpawnGitCommandRunner();
    const commands: string[][] = [];
    const worktrees = new WorktreeProvisioningService({
      run: (args, options) => {
        commands.push(args);
        return runner.run(args, options);
      },
    });
    const { repo, service } = fixture({ worktrees });
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'worktree', 'remove', a.metadata.path);
    git(repo, 'update-ref', '-d', `refs/heads/${a.metadata.branch}`, a.head);
    commands.length = 0;

    const route = settlementRoute(service, a.metadata);
    const invalid = await route.discard('both-choices', a.head, undefined, {
      expectedAbsent: true,
    });
    expect(invalid.status).toBe(400);
    expect(service.read('session-a')).toBeUndefined();
    const result = await route.discard('clear', undefined, undefined, {
      expectedAbsent: true,
    });
    expect(result.status).toBe(201);
    expect(
      commands.some(
        (args) =>
          args.includes('update-ref') ||
          (args.includes('worktree') &&
            ['add', 'remove', 'prune'].some((action) => args.includes(action))),
      ),
    ).toBe(false);
  });

  test('a missing checkout that returns during discard keeps its folder and branch', async () => {
    const runner = new SpawnGitCommandRunner();
    const commands: string[][] = [];
    let returnCheckout: (() => void) | undefined;
    const worktrees = new WorktreeProvisioningService({
      run: (args, options) => {
        commands.push(args);
        if (
          returnCheckout &&
          args.includes('symbolic-ref') &&
          service.read('session-a')?.state === 'pending'
        ) {
          returnCheckout();
          returnCheckout = undefined;
        }
        return runner.run(args, options);
      },
    });
    const { repo, parent, service } = fixture({ worktrees });
    const a = await sessionWorktree(repo, 'session-a');
    const offline = join(parent, 'offline');
    renameSync(a.metadata.path, offline);
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({
      state: 'missing',
      folderMissing: true,
      head: a.head,
    });
    returnCheckout = () => renameSync(offline, a.metadata.path);

    const result = await route.discard('returned', a.head);

    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({
      code: 'worktree-path-returned',
    });
    expect(git(a.metadata.path, 'rev-parse', 'HEAD')).toBe(a.head);
    expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(a.head);
    expect(
      commands.some(
        (args) => args.includes('worktree') && args.includes('remove'),
      ),
    ).toBe(false);
    expect(service.read('session-a')).toBeUndefined();
  });

  test('a branch-only choice becomes an ordinary discard if the folder was removed', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    const record = git(a.metadata.path, 'rev-parse', '--absolute-git-dir');
    rmSync(a.metadata.path, { recursive: true });
    mkdirSync(a.metadata.path);
    writeFileSync(join(a.metadata.path, 'personal.txt'), 'leave this alone');
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({
      state: 'folder-not-worktree',
      head: a.head,
    });
    rmSync(a.metadata.path, { recursive: true });
    const result = await route.discard('left-then-gone', a.head, undefined, {
      leaveFolder: true,
    });
    expect(result.status).toBe(201);
    expect(existsSync(record)).toBe(false);
    expect(branchExists(repo, a.metadata.branch)).toBe(false);
    expect(service.read('session-a')?.evidence).toMatchObject({
      leftFolder: false,
      folderAlreadyMissing: true,
      removedWorktree: true,
      removedBranch: true,
    });
    expect(service.read('session-a')?.evidence).not.toHaveProperty(
      'leftFolderBy',
    );
  });

  test('clear record writes nothing when Git cannot list worktrees', async () => {
    const real = new SpawnGitCommandRunner();
    let refuseList = false;
    const worktrees = new WorktreeProvisioningService({
      run: (args, options) => {
        if (refuseList && args.includes('worktree') && args.includes('list'))
          return Promise.reject(new Error('listing temporarily unavailable'));
        return real.run(args, options);
      },
    });
    const { repo, service } = fixture({ worktrees });
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'worktree', 'remove', a.metadata.path);
    git(repo, 'branch', '-D', a.metadata.branch);
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({ canClearRecord: true });
    refuseList = true;
    expect(
      (
        await route.discard('no-list', undefined, undefined, {
          expectedAbsent: true,
        })
      ).ok,
    ).toBe(false);
    expect(service.read('session-a')).toBeUndefined();
  });

  test('removes an owned checkout with Git relative paths', async ({
    skip,
  }) => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'worktree', 'remove', a.metadata.path);
    try {
      git(
        repo,
        'worktree',
        'add',
        '--relative-paths',
        a.metadata.path,
        a.metadata.branch,
      );
    } catch (error) {
      if (
        error instanceof Error &&
        /unknown option.*relative-paths/.test(error.message)
      )
        return skip('Git cannot create relative worktrees');
      throw error;
    }
    expect(readFileSync(join(a.metadata.path, '.git'), 'utf8')).toMatch(
      /^gitdir: \.\./,
    );
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({
      state: 'present',
      head: a.head,
    });
    expect((await route.discard('relative', a.head)).status).toBe(201);
    expect(existsSync(a.metadata.path)).toBe(false);
    expect(branchExists(repo, a.metadata.branch)).toBe(false);
  });

  test('refuses to discard a branch that another rebase is set to update', async () => {
    const { repo, parent, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a', { commit: false });
    const other = join(parent, 'rebase-checkout');
    git(repo, 'worktree', 'add', '-b', 'rebasing', other, 'main');
    writeFileSync(join(other, 'README.md'), 'rebase content\n');
    git(other, 'commit', '-am', 'first change');
    const head = git(other, 'rev-parse', 'HEAD');
    git(other, 'commit', '--allow-empty', '-m', 'another change');
    git(a.metadata.path, 'switch', '--detach');
    git(repo, 'update-ref', `refs/heads/${a.metadata.branch}`, head);
    writeFileSync(join(repo, 'README.md'), 'conflicting upstream content\n');
    git(repo, 'commit', '-am', 'upstream');
    expect(() => git(other, 'rebase', '--update-refs', 'main')).toThrow();
    const admin = git(other, 'rev-parse', '--absolute-git-dir');
    expect(
      readFileSync(join(admin, 'rebase-merge', 'update-refs'), 'utf8'),
    ).toContain(`refs/heads/${a.metadata.branch}\n`);
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({
      state: 'folder-not-worktree',
      branchOperation: 'rebase-in-progress',
    });
    const refusal = await route.discard('update-refs', head, undefined, {
      leaveFolder: true,
    });
    expect(refusal.status).toBe(409);
    expect(await refusal.json()).toMatchObject({ code: 'rebase-in-progress' });
    expect(service.read('session-a')).toBeUndefined();
    expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(head);
    git(other, 'rebase', '--abort');
  });

  test('clear record refuses a branch recreated after inspection', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    git(repo, 'worktree', 'remove', a.metadata.path);
    const ref = `refs/heads/${a.metadata.branch}`;
    git(repo, 'update-ref', '-d', ref, a.head);
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({
      state: 'missing',
      nothingLeftToDiscard: true,
      canClearRecord: true,
    });
    git(repo, 'update-ref', ref, a.head, '');
    const refusal = await route.discard('recreated', undefined, undefined, {
      expectedAbsent: true,
    });
    expect(branchExists(repo, a.metadata.branch)).toBe(true);
    expect(refusal.status).toBe(409);
    expect(await refusal.json()).toMatchObject({ code: 'discard-not-empty' });
    expect(service.read('session-a')).toBeUndefined();
    expect(git(repo, 'rev-parse', ref)).toBe(a.head);
  });

  test('refuses discard while the offline checkout is in a detached rebase', async () => {
    const { repo, parent, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    writeFileSync(join(a.metadata.path, 'README.md'), 'local content\n');
    git(a.metadata.path, 'commit', '-am', 'local changes');
    const head = git(a.metadata.path, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'README.md'), 'conflicting content\n');
    git(repo, 'commit', '-am', 'upstream changes');
    expect(() => git(a.metadata.path, 'rebase', 'main')).toThrow();
    const admin = git(a.metadata.path, 'rev-parse', '--absolute-git-dir');
    const headName = join(admin, 'rebase-merge', 'head-name');
    const storedBranch = readFileSync(headName, 'utf8');
    expect(storedBranch.trim()).toBe(`refs/heads/${a.metadata.branch}`);
    renameSync(a.metadata.path, join(parent, 'offline-checkout'));
    const list = git(repo, 'worktree', 'list', '--porcelain');
    expect(list).toContain('detached');
    expect(list).not.toContain(`branch refs/heads/${a.metadata.branch}`);
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({
      state: 'missing',
      folderMissing: true,
      head,
    });
    const result = await route.discard('offline', head);
    expect(branchExists(repo, a.metadata.branch)).toBe(true);
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ code: 'rebase-in-progress' });
    expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(head);
    expect(readFileSync(headName, 'utf8')).toBe(storedBranch);
    expect(service.read('session-a')).toBeUndefined();
  });

  test('refuses a branch-only discard during bisect and succeeds when it ends', async () => {
    const { repo, service } = fixture();
    const a = await sessionWorktree(repo, 'session-a');
    const base = git(repo, 'rev-parse', 'main');
    for (const index of [1, 2, 3]) {
      git(
        a.metadata.path,
        'commit',
        '--allow-empty',
        '-m',
        `Bisect fixture ${index}`,
      );
    }
    const head = git(a.metadata.path, 'rev-parse', 'HEAD');
    git(a.metadata.path, 'bisect', 'start', head, base);
    expect(git(a.metadata.path, 'branch', '--show-current')).toBe('');
    const route = settlementRoute(service, a.metadata);
    expect(await route.inspect()).toMatchObject({
      state: 'folder-not-worktree',
      head,
    });

    const result = await route.discard('bisect', head, undefined, {
      leaveFolder: true,
    });
    expect(branchExists(repo, a.metadata.branch)).toBe(true);
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ code: 'bisect-in-progress' });
    expect(service.read('session-a')).toBeUndefined();
    expect(await route.inspect()).toMatchObject({
      branchOperation: 'bisect-in-progress',
      blockedDetail:
        'A bisect uses this branch. Finish or reset it, then discard again.',
    });
    git(a.metadata.path, 'bisect', 'reset');
    expect(git(a.metadata.path, 'branch', '--show-current')).toBe(
      a.metadata.branch,
    );
    expect(git(a.metadata.path, 'rev-parse', 'HEAD')).toBe(head);
    expect((await route.discard('bisect-ended', head)).status).toBe(201);
    expect(branchExists(repo, a.metadata.branch)).toBe(false);
    expect(existsSync(a.metadata.path)).toBe(false);
  });

  test.each([false, true])(
    'restores the recorded branch when a checkout appears at deletion (offline: %s)',
    async (offline) => {
      const runner = new SpawnGitCommandRunner();
      let onDelete: (() => void) | undefined;
      const worktrees = new WorktreeProvisioningService({
        run: (args, options) => {
          if (args.includes('update-ref') && args.includes('-d')) onDelete?.();
          return runner.run(args, options);
        },
      });
      const { repo, parent, service } = fixture({ worktrees });
      const a = await sessionWorktree(repo, 'session-a');
      const raced = join(parent, 'late-checkout');
      const unplugged = join(parent, 'late-checkout-offline');
      onDelete = () => {
        git(repo, 'worktree', 'add', '--force', raced, a.metadata.branch);
        if (offline) renameSync(raced, unplugged);
      };
      const response = await settlementRoute(service, a.metadata).discard(
        'delete-race',
        a.head,
      );
      expect(response.status).toBe(201);
      expect(branchExists(repo, a.metadata.branch)).toBe(true);
      expect(git(repo, 'rev-parse', a.metadata.branch)).toBe(a.head);
      if (offline) renameSync(unplugged, raced);
      expect(git(raced, 'branch', '--show-current')).toBe(a.metadata.branch);
      expect(git(raced, 'status', '--porcelain')).toBe('');
      expect(service.read('session-a')?.evidence).toMatchObject({
        removedWorktree: true,
        removedBranch: false,
        branchKept: 'checked-out-elsewhere',
      });
    },
  );
  test.each(['list-failure', 'recreated', 'recreated-before-restore'] as const)(
    'keeps the branch when the post-delete check sees %s',
    async (event) => {
      const real = new SpawnGitCommandRunner();
      let afterDelete: (() => void) | undefined;
      let failList = false;
      const worktrees = new WorktreeProvisioningService({
        run: async (args, options) => {
          if (failList && args.includes('worktree') && args.includes('list')) {
            failList = false;
            throw new Error('post-delete listing failed');
          }
          const result = await real.run(args, options);
          if (args.includes('update-ref') && args.includes('-d'))
            afterDelete?.();
          return result;
        },
      });
      const { repo, parent, service } = fixture({ worktrees });
      const a = await sessionWorktree(repo, 'session-a');
      git(a.metadata.path, 'switch', '--detach');
      const ref = `refs/heads/${a.metadata.branch}`;
      const newTip = git(repo, 'rev-parse', 'main');
      afterDelete = () => {
        if (event === 'list-failure') failList = true;
        else {
          git(repo, 'update-ref', ref, newTip, '');
          if (event === 'recreated-before-restore')
            git(
              repo,
              'worktree',
              'add',
              join(parent, 'new-checkout'),
              a.metadata.branch,
            );
        }
      };
      const route = settlementRoute(service, a.metadata);
      const result = await route.discard('post-delete', a.head, undefined, {
        leaveFolder: true,
      });
      if (event === 'list-failure') {
        expect(git(repo, 'rev-parse', ref)).toBe(a.head);
        expect(result.status).toBe(409);
        expect(await result.json()).toMatchObject({
          code: 'branch-unreadable',
        });
        expect(service.read('session-a')).toBeUndefined();
      } else {
        expect(git(repo, 'rev-parse', ref)).toBe(newTip);
        expect(result.status).toBe(201);
        expect(service.read('session-a')?.evidence).toMatchObject({
          removedBranch: false,
          branchKept:
            event === 'recreated-before-restore'
              ? 'checked-out-elsewhere'
              : 'recreated',
        });
      }
      expect(existsSync(a.metadata.path)).toBe(true);
    },
  );

  test('two branch-only discards converge when the first delete wins', async () => {
    const real = new SpawnGitCommandRunner();
    let started!: () => void;
    let release!: () => void;
    const deleting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const allowDelete = new Promise<void>((resolve) => {
      release = resolve;
    });
    const worktrees = new WorktreeProvisioningService({
      run: async (args, options) => {
        if (args.includes('update-ref') && args.includes('-d')) {
          started();
          await allowDelete;
        }
        return real.run(args, options);
      },
    });
    const { repo, parent, service } = fixture({ worktrees });
    const a = await sessionWorktree(repo, 'session-a');
    git(a.metadata.path, 'switch', '--detach');
    const other = new WorktreeOutputSettlementService({
      store: storeAt(join(parent, 'other-station.sqlite')),
      worktrees: new WorktreeProvisioningService(),
      pullRequestProviders: () => [],
    });
    const slower = Promise.resolve(
      settlementRoute(service, a.metadata).discard(
        'slower',
        a.head,
        undefined,
        { leaveFolder: true },
      ),
    );
    await Promise.race([
      deleting,
      slower.then(() => {
        throw new Error('discard did not reach branch deletion');
      }),
    ]);
    try {
      const faster = await settlementRoute(other, a.metadata).discard(
        'faster',
        a.head,
        undefined,
        { leaveFolder: true },
      );
      expect(faster.status).toBe(201);
      expect(branchExists(repo, a.metadata.branch)).toBe(false);
    } finally {
      release();
      expect((await slower).status).toBe(201);
    }
    expect(service.read('session-a')?.state).toBe('settled');
    expect(existsSync(a.metadata.path)).toBe(true);
  });
});

test('a chat’s separate copies are named with their uncommitted changes, and only those still there', async () => {
  const { repo, service } = fixture();
  const changed = await sessionWorktree(repo, 'session-a');
  const committed = await sessionWorktree(repo, 'session-b');
  const removed = await sessionWorktree(repo, 'session-c');
  const ofTask = await sessionWorktree(repo, 'session-d');
  writeFileSync(join(changed.metadata.path, 'draft.txt'), 'not committed\n');
  rmSync(removed.metadata.path, { recursive: true });
  const worktrees: Record<string, unknown> = {
    'session-a': changed.metadata,
    'session-b': committed.metadata,
    'session-c': removed.metadata,
    'session-d': { ...ofTask.metadata, owner: { kind: 'task', id: 'task-a' } },
  };
  const copies = (settlements?: typeof service) =>
    separateCopiesOf([...Object.keys(worktrees), 'session-without'], {
      startEvents: async (sessionId) => [
        {
          method: 'session.started',
          sessionId,
          metadata: { worktree: worktrees[sessionId] },
        },
      ],
      ...(settlements ? { settlements } : {}),
    });
  expect(await copies(service)).toEqual([
    { path: changed.metadata.path, uncommittedChanges: true },
    { path: committed.metadata.path, uncommittedChanges: false },
  ]);
  // Whether there are changes is not known, which is not "none".
  expect(await copies()).toEqual([
    { path: changed.metadata.path },
    { path: committed.metadata.path },
  ]);
});
