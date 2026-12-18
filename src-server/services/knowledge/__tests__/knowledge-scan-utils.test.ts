import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { putProject } from '../../../domain/__tests__/file-storage-test-helpers.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import type { CheckoutRemoteReader } from '../../projects/checkout-remote-reader.js';
import { ProjectBindingsStore } from '../../projects/project-binding-store.js';
import { scanKnowledgeDirectories } from '../knowledge-filesystem.js';
import type { ScanReadHooks } from '../knowledge-scan-reader.js';
import {
  applyKnowledgeScanPatterns,
  collectKnowledgeFiles,
  KnowledgeScanFolderRefusedError,
  normalizeKnowledgeExtension,
  resolveKnowledgeScanPath,
} from '../knowledge-scan-utils.js';

const tmpRoots: string[] = [];

afterEach(() => {
  while (tmpRoots.length > 0) {
    const dir = tmpRoots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpRoots.push(dir);
  return dir;
}

async function saveProject(
  adapter: FileStorageAdapter,
  overrides: Partial<ProjectConfig> & { slug: string },
): Promise<ProjectConfig> {
  const now = new Date().toISOString();
  const project: ProjectConfig = {
    id: randomUUID(),
    name: 'Acme',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  await putProject(adapter, project);
  return project;
}

/** The real call shape: no namespace `storageDir`, so the project directory. */
function scanPath(
  adapter: FileStorageAdapter,
  slug: string,
  home: string,
): Promise<string | null> {
  return resolveKnowledgeScanPath(slug, 'code', adapter, () => undefined, {
    resolverOptions: { homeDir: home },
  });
}

describe('knowledge-scan-utils', () => {
  test('normalizeKnowledgeExtension preserves dotted extensions and prefixes bare ones', () => {
    expect(normalizeKnowledgeExtension('md')).toBe('.md');
    expect(normalizeKnowledgeExtension('.ts')).toBe('.ts');
  });

  test('applyKnowledgeScanPatterns applies include and exclude globs', () => {
    expect(
      applyKnowledgeScanPatterns(
        ['/repo/src/a.ts', '/repo/src/b.ts', '/repo/docs/readme.md'],
        '/repo',
        ['src/**'],
        ['**/b.ts'],
      ),
    ).toEqual(['/repo/src/a.ts']);
  });

  test('preserves ?, negation, globstar root matches, and Unicode filenames', () => {
    expect(
      applyKnowledgeScanPatterns(
        ['/repo/a.ts', '/repo/ab.ts', '/repo/dir/a.ts', '/repo/emoji-😀.ts'],
        '/repo',
        ['?.ts'],
      ),
    ).toEqual(['/repo/a.ts']);

    expect(
      applyKnowledgeScanPatterns(
        ['/repo/a.ts', '/repo/dir/a.ts', '/repo/emoji-😀.ts'],
        '/repo',
        ['**/*.ts', 'emoji-?.ts'],
      ),
    ).toEqual(['/repo/a.ts', '/repo/dir/a.ts', '/repo/emoji-😀.ts']);

    expect(
      applyKnowledgeScanPatterns(
        ['/repo/a.ts', '/repo/ab.ts', '/repo/dir/a.ts', '/repo/emoji-😀.ts'],
        '/repo',
        ['!**/*.test.ts'],
      ),
    ).toEqual([
      '/repo/a.ts',
      '/repo/ab.ts',
      '/repo/dir/a.ts',
      '/repo/emoji-😀.ts',
    ]);
    expect(
      applyKnowledgeScanPatterns(['/repo/a.test.ts', '/repo/a.ts'], '/repo', [
        '!**/*.test.ts',
      ]),
    ).toEqual(['/repo/a.ts']);
  });

  test('matches **/ only at complete directory boundaries', () => {
    expect(
      applyKnowledgeScanPatterns(
        ['/repo/a.ts', '/repo/x/a.ts', '/repo/x/y/a.ts', '/repo/fooa.ts'],
        '/repo',
        ['**/a.ts'],
      ),
    ).toEqual(['/repo/a.ts', '/repo/x/a.ts', '/repo/x/y/a.ts']);
  });

  test('matches a valid glob longer than 512 code points', () => {
    const directory = 'a'.repeat(600);
    expect(
      applyKnowledgeScanPatterns([`/repo/${directory}/target.ts`], '/repo', [
        `${directory}/target.ts`,
      ]),
    ).toEqual([`/repo/${directory}/target.ts`]);
  });

  test('resolveKnowledgeScanPath prefers namespace storageDir/files when present', async () => {
    expect(
      await resolveKnowledgeScanPath(
        'proj',
        'code',
        {
          getProject: () => ({ workingDirectory: '/workspace' }),
        } as any,
        () => ({
          id: 'code',
          label: 'Code',
          behavior: 'rag',
          storageDir: '/tmp/ns',
        }),
      ),
    ).toBe(resolve('/tmp/ns'));
  });
});

/**
 * archive#1501, seam S3
 * (`docs/design/portable-project-identity.md` §2.2.1).
 */
describe('resolveKnowledgeScanPath — migrated onto resolveProjectResource', () => {
  test('the namespace storageDir STILL WINS, and short-circuits before any project resolution', async () => {
    const home = tempDir('station-1501-ks-home-');
    const adapter = new FileStorageAdapter(home);
    const storageDir = tempDir('station-1501-ks-ns-');
    const workspace = tempDir('station-1501-ks-ws-');
    await saveProject(adapter, { slug: 'acme', workingDirectory: workspace });

    expect(
      await resolveKnowledgeScanPath(
        'acme',
        'code',
        adapter,
        () => ({
          id: 'code',
          label: 'Code',
          behavior: 'rag',
          storageDir,
        }),
        { resolverOptions: { homeDir: home } },
      ),
    ).toBe(storageDir);

    // …and it wins even for a project that does not exist at all, proving the
    // precedence is a short-circuit and not a fallback ordering.
    expect(
      await resolveKnowledgeScanPath(
        'no-such-project',
        'code',
        adapter,
        () => ({ id: 'code', label: 'Code', behavior: 'rag', storageDir }),
        { resolverOptions: { homeDir: home } },
      ),
    ).toBe(storageDir);
  });

  test('BEHAVIOR DELTA: a tilde-stored working directory is now EXPANDED, so its knowledge is scannable at last', async () => {
    const home = tempDir('station-1501-ks-tilde-');
    const adapter = new FileStorageAdapter(home);
    await saveProject(adapter, { slug: 'acme', workingDirectory: '~' });

    // Before this slice the last line was `return project.workingDirectory ??
    // null`, so this asserted the literal string `'~'` and every caller's
    // `existsSync('~')` then failed — the scan silently indexed nothing.
    expect(await scanPath(adapter, 'acme', home)).toBe(homedir());
  });

  test('a working directory that does not exist yields null rather than an unusable string', async () => {
    const home = tempDir('station-1501-ks-gone-');
    const adapter = new FileStorageAdapter(home);
    await saveProject(adapter, {
      slug: 'acme',
      workingDirectory: '/definitely/not/here/station-1501',
    });
    expect(await scanPath(adapter, 'acme', home)).toBe(null);
  });

  /**
   * archive#1501 review, L3. The migration pins the resolver's
   * project source to the `storageAdapter` this function was HANDED, because
   * an unpinned resolver constructs its own `FileStorageAdapter` over the
   * ambient home and would answer from a different project store than the
   * caller's — a second source of truth about where a project lives, which is
   * the defect class the seam migration exists to remove.
   *
   * The guard is only provable when the two disagree, so this test makes them
   * disagree: one slug, two homes, two different working directories.
   */
  test('the project source is PINNED to the caller’s storage adapter, not to the resolver’s ambient home', async () => {
    const callerHome = tempDir('station-1501-ks-pin-caller-');
    const ambientHome = tempDir('station-1501-ks-pin-ambient-');
    const callerAdapter = new FileStorageAdapter(callerHome);
    const ambientAdapter = new FileStorageAdapter(ambientHome);
    const callerWorkspace = tempDir('station-1501-ks-pin-a-');
    const ambientWorkspace = tempDir('station-1501-ks-pin-b-');
    await saveProject(callerAdapter, {
      slug: 'acme',
      workingDirectory: callerWorkspace,
    });
    await saveProject(ambientAdapter, {
      slug: 'acme',
      workingDirectory: ambientWorkspace,
    });

    const resolved = await resolveKnowledgeScanPath(
      'acme',
      'code',
      callerAdapter,
      () => undefined,
      // Manifest/binding stores live under the ambient home; the PROJECT
      // record must still come from `callerAdapter`.
      { resolverOptions: { homeDir: ambientHome } },
    );

    expect(resolved).toBe(callerWorkspace);
    expect(resolved).not.toBe(ambientWorkspace);
  });

  test('an unknown project still THROWS — a missing project must never render as an empty scan', async () => {
    const home = tempDir('station-1501-ks-unknown-');
    const adapter = new FileStorageAdapter(home);
    await expect(scanPath(adapter, 'nope', home)).rejects.toThrow(/not found/);
  });

  test('A → B → A: the project gains a working directory, loses it, and regains it', async () => {
    const home = tempDir('station-1501-ks-aba-');
    const adapter = new FileStorageAdapter(home);
    const dirA = tempDir('station-1501-ks-a-');
    const dirB = tempDir('station-1501-ks-b-');
    const project = await saveProject(adapter, { slug: 'acme' });

    expect(await scanPath(adapter, 'acme', home)).toBe(null);

    await putProject(adapter, { ...project, workingDirectory: dirA });
    expect(await scanPath(adapter, 'acme', home)).toBe(dirA);

    await putProject(adapter, { ...project, workingDirectory: dirB });
    expect(await scanPath(adapter, 'acme', home)).toBe(dirB);

    await putProject(adapter, { ...project, workingDirectory: undefined });
    expect(await scanPath(adapter, 'acme', home)).toBe(null);

    await putProject(adapter, { ...project, workingDirectory: dirA });
    expect(await scanPath(adapter, 'acme', home)).toBe(dirA);
  });

  test('the DIRECTORY itself is deleted and recreated', async () => {
    const home = tempDir('station-1501-ks-dir-');
    const adapter = new FileStorageAdapter(home);
    const workspace = tempDir('station-1501-ks-dir-ws-');
    await saveProject(adapter, { slug: 'acme', workingDirectory: workspace });

    expect(await scanPath(adapter, 'acme', home)).toBe(workspace);
    rmSync(workspace, { recursive: true, force: true });
    expect(await scanPath(adapter, 'acme', home)).toBe(null);
    mkdirSync(workspace, { recursive: true });
    expect(await scanPath(adapter, 'acme', home)).toBe(workspace);
  });

  test('restart-after-write: a store rebuilt from disk answers identically', async () => {
    const home = tempDir('station-1501-ks-restart-');
    const workspace = tempDir('station-1501-ks-restart-ws-');
    await saveProject(new FileStorageAdapter(home), {
      slug: 'acme',
      workingDirectory: workspace,
    });
    expect(await scanPath(new FileStorageAdapter(home), 'acme', home)).toBe(
      workspace,
    );
    // A completely fresh object graph over the same home: nothing may be
    // answered from memory.
    expect(await scanPath(new FileStorageAdapter(home), 'acme', home)).toBe(
      workspace,
    );
  });

  test('upgrade path: a project with project.json and NO manifest sidecar scans, and the read writes nothing under its home', async () => {
    const home = tempDir('station-1501-ks-upgrade-');
    const adapter = new FileStorageAdapter(home);
    const workspace = tempDir('station-1501-ks-upgrade-ws-');
    await saveProject(adapter, { slug: 'acme', workingDirectory: workspace });

    const before = listHome(home);
    expect(await scanPath(adapter, 'acme', home)).toBe(workspace);
    expect(listHome(home)).toEqual(before);
  });
});

/** Every path under `home`, sorted — a write of any kind changes this. */
function listHome(home: string): string[] {
  const walk = (dir: string, prefix: string): string[] => {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      return entry.isDirectory()
        ? [rel, ...walk(join(dir, entry.name), rel)]
        : [rel];
    });
  };
  return walk(home, '').sort();
}

// ── archive#1503 — knowledge roots reference repos by id ───────────

describe('resolveKnowledgeScanPath — a namespace anchored to a NAMED repo', () => {
  interface RepoHarness {
    home: string;
    adapter: FileStorageAdapter;
    apiCheckout: string;
    webCheckout: string;
  }

  /**
   * A two-repo project with BOTH repos bound to different checkouts, and a
   * `workingDirectory` pointing at the API one. That last part is what makes
   * the assertions load-bearing: a scanner that fell back to "the project's
   * directory" would silently index the API repo for a namespace that names
   * the WEB one, and the test would still find files.
   */
  async function createRepoHarness(): Promise<RepoHarness> {
    const home = tempDir('station-know-repo-home-');
    const adapter = new FileStorageAdapter(home);
    const apiCheckout = tempDir('station-know-api-');
    const webCheckout = tempDir('station-know-web-');
    await saveProject(adapter, { slug: 'acme', workingDirectory: apiCheckout });
    mkdirSync(join(home, 'projects', 'acme'), { recursive: true });
    writeFileSync(
      join(home, 'projects', 'acme', 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'prj_multi',
        repos: [
          {
            kind: 'git',
            id: 'github.com/acme/api',
            canonicalRemote: 'github.com/acme/api',
            role: 'primary',
          },
          {
            kind: 'git',
            id: 'github.com/acme/web',
            canonicalRemote: 'github.com/acme/web',
            role: 'secondary',
          },
        ],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }),
    );
    const bindings = new ProjectBindingsStore(home);
    for (const [resourceId, path, url] of [
      ['github.com/acme/api', apiCheckout, 'git@github.com:acme/api.git'],
      ['github.com/acme/web', webCheckout, 'git@github.com:acme/web.git'],
    ] as const) {
      await bindings.upsertProjectBinding({
        projectId: 'prj_multi',
        resourceId,
        kind: 'git-checkout',
        path,
        remotes: [url],
        verifiedAt: Date.UTC(2026, 0, 1),
        state: 'bound',
      });
    }
    return { home, adapter, apiCheckout, webCheckout };
  }

  function repoAwareRemotes(harness: RepoHarness): CheckoutRemoteReader {
    return async (path) => ({
      ok: true,
      remotes: [
        {
          name: 'origin',
          url:
            path === harness.webCheckout
              ? 'git@github.com:acme/web.git'
              : 'git@github.com:acme/api.git',
        },
      ],
    });
  }

  function scanRepoRooted(
    harness: RepoHarness,
    repoRoot: { repoId: string; path: string } | undefined,
  ): Promise<string | null> {
    return resolveKnowledgeScanPath(
      'acme',
      'code',
      harness.adapter,
      () => ({
        id: 'code',
        label: 'Code',
        behavior: 'rag',
        ...(repoRoot ? { repoRoot } : {}),
      }),
      {
        resolverOptions: {
          homeDir: harness.home,
          source: harness.adapter,
          readRemotes: repoAwareRemotes(harness),
        },
      },
    );
  }

  test('scans the NAMED repo’s checkout, not the project’s working directory', async () => {
    const harness = await createRepoHarness();
    mkdirSync(join(harness.webCheckout, 'docs'));

    const resolved = await scanRepoRooted(harness, {
      repoId: 'github.com/acme/web',
      path: 'docs',
    });

    // The verified real path, which is what the walk takes as its trusted root.
    expect(resolved).toBe(
      realpathSync.native(join(harness.webCheckout, 'docs')),
    );
    // The negative half: the project directory (the API checkout) is NOT what
    // a namespace naming the web repo resolves to.
    expect(resolved).not.toContain(realpathSync.native(harness.apiCheckout));
  });

  test('`.` names the repo root itself', async () => {
    const harness = await createRepoHarness();

    expect(
      await scanRepoRooted(harness, {
        repoId: 'github.com/acme/web',
        path: '.',
      }),
    ).toBe(realpathSync.native(harness.webCheckout));
  });

  test('a folder the checkout does not hold scans nothing', async () => {
    const harness = await createRepoHarness();

    expect(
      await scanRepoRooted(harness, {
        repoId: 'github.com/acme/web',
        path: 'docs',
      }),
    ).toBeNull();
  });

  test('a link inside the checkout that stays inside it is followed to its real folder', async () => {
    const harness = await createRepoHarness();
    mkdirSync(join(harness.webCheckout, 'real-docs'));
    symlinkSync(
      join(harness.webCheckout, 'real-docs'),
      join(harness.webCheckout, 'docs'),
      'junction',
    );

    expect(
      await scanRepoRooted(harness, {
        repoId: 'github.com/acme/web',
        path: 'docs',
      }),
    ).toBe(realpathSync.native(join(harness.webCheckout, 'real-docs')));
  });

  test('a suffix that passes through a link or junction to an outside folder is refused, and nothing outside is listed or stored', async () => {
    const harness = await createRepoHarness();
    const outside = tempDir('station-know-outside-');
    mkdirSync(join(outside, 'inner'), { recursive: true });
    writeFileSync(
      join(outside, 'inner', 'secret.md'),
      '# outside the checkout',
    );
    // `docs` is the link; `docs/inner` is then an ordinary folder, which is
    // what the walk would have trusted as its root.
    symlinkSync(outside, join(harness.webCheckout, 'docs'), 'junction');
    const repoRoot = { repoId: 'github.com/acme/web', path: 'docs/inner' };

    await expect(scanRepoRooted(harness, repoRoot)).rejects.toThrow(
      KnowledgeScanFolderRefusedError,
    );

    const uploadDocument = vi.fn(async () => ({}));
    const listDocuments = vi.fn(async () => []);
    const updateDocument = vi.fn(async () => ({}));
    const prepareNamespace = vi.fn(async () => undefined);
    await expect(
      scanKnowledgeDirectories({
        projectSlug: 'acme',
        namespace: 'code',
        extensions: ['md'],
        storageAdapter: harness.adapter,
        workspacePathOptions: {
          resolverOptions: {
            homeDir: harness.home,
            source: harness.adapter,
            readRemotes: repoAwareRemotes(harness),
          },
        },
        getNamespaceConfig: () => ({
          id: 'code',
          label: 'Code',
          behavior: 'rag',
          repoRoot,
        }),
        uploadDocument,
        listDocuments,
        updateDocument,
        prepareNamespace,
      }),
    ).rejects.toThrow(/can't scan that folder/);

    expect(uploadDocument).not.toHaveBeenCalled();
    expect(updateDocument).not.toHaveBeenCalled();
    expect(listDocuments).not.toHaveBeenCalled();
    expect(prepareNamespace).not.toHaveBeenCalled();
  });

  test('a namespace with NO repoRoot still resolves the project directory', async () => {
    // The negative control: nothing about the existing behaviour changed for a
    // namespace that names no repo.
    const harness = await createRepoHarness();

    expect(await scanRepoRooted(harness, undefined)).toBe(harness.apiCheckout);
  });

  test('a repo that does NOT resolve scans NOTHING, never the project directory', async () => {
    const harness = await createRepoHarness();

    // `github.com/acme/docs` is not declared by this manifest at all, so the
    // resolver answers `unbound` for it (never the primary). Falling back to
    // the project directory here is precisely the silent wrong-repo index this
    // slice exists to remove.
    expect(
      await scanRepoRooted(harness, {
        repoId: 'github.com/acme/docs',
        path: 'docs',
      }),
    ).toBeNull();
  });

  test.each([
    ['an absolute path', '/etc'],
    ['a tilde path', '~/secrets'],
    ['a parent escape', '../../etc'],
    ['a nested parent escape', 'docs/../../etc'],
    ['a windows separator escape', 'docs\\..\\..\\etc'],
    ['an empty path', ''],
  ])('REFUSES %s rather than joining it onto a checkout', async (_l, path) => {
    const harness = await createRepoHarness();

    await expect(
      scanRepoRooted(harness, { repoId: 'github.com/acme/web', path }),
    ).rejects.toThrow(/not a repo-relative path/);
  });

  test('an explicit storageDir still WINS over a repo anchor', async () => {
    // `storageDir` is a deliberate operator choice about where documents live
    // and is not a project resource at all — slice 3b's precedence, unchanged.
    const harness = await createRepoHarness();
    const storageDir = tempDir('station-know-storage-');

    const resolved = await resolveKnowledgeScanPath(
      'acme',
      'code',
      harness.adapter,
      () => ({
        id: 'code',
        label: 'Code',
        behavior: 'rag',
        storageDir,
        repoRoot: { repoId: 'github.com/acme/web', path: 'docs' },
      }),
      { resolverOptions: { homeDir: harness.home, source: harness.adapter } },
    );

    expect(resolved).toBe(storageDir);
  });
});

describe('collectKnowledgeFiles — what a scan leaves out', () => {
  const markdown = new Set(['.md']);

  /** Writes `files` (relative paths, with `/`) under a fresh folder and walks it. */
  async function walkTree(
    files: Record<string, string>,
    options: {
      maxFiles?: number;
      maxEntries?: number;
      extensions?: Set<string>;
      hooks?: ScanReadHooks;
      /** Runs on the empty folder before the files are written. */
      setup?: (root: string) => void;
    } = {},
  ) {
    const root = tempDir('knowledge-collect-');
    options.setup?.(root);
    for (const [path, content] of Object.entries(files)) {
      const full = join(root, ...path.split('/'));
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, content);
    }
    const walk = await collectKnowledgeFiles(
      root,
      options.extensions ?? markdown,
      () => true,
      options.maxFiles,
      options.maxEntries,
      options.hooks,
    );
    return {
      ...walk,
      root,
      names: walk.files
        .map((file) =>
          file
            .slice(root.length + 1)
            .split(/[\\/]/)
            .join('/'),
        )
        .sort(),
    };
  }

  test('skips folders that start with a dot, and counts them', async () => {
    const walked = await walkTree({
      'a.md': '# a',
      '.config/keys.md': '# keys',
      'docs/.private/notes.md': '# notes',
      'docs/guide.md': '# guide',
    });

    expect(walked.names).toEqual(['a.md', 'docs/guide.md']);
    expect(walked.ignored).toBe(2);
  });

  test('follows a .gitignore: names, folders, anchoring, globs and negation', async () => {
    const walked = await walkTree({
      '.gitignore': [
        '# comments and blank lines are not rules',
        '',
        'build/',
        '/top-only.md',
        '*.draft.md',
        'logs/**/*.md',
        '!logs/keep/important.md',
        'notes',
      ].join('\n'),
      'readme.md': '# r',
      'top-only.md': '# anchored to the root',
      'sub/top-only.md': '# the same name below the root is not named',
      'a.draft.md': '# glob',
      'sub/b.draft.md': '# glob at depth',
      'build/out.md': '# folder',
      'sub/build/out.md': '# folder at depth',
      'logs/one.md': '# globstar',
      'logs/deep/two.md': '# globstar at depth',
      'notes/plan.md': '# a folder named by a bare name',
    });

    expect(walked.names).toEqual(['readme.md', 'sub/top-only.md']);
  });

  test('a ! rule brings a file back, but never one inside a folder that is left out', async () => {
    const walked = await walkTree({
      '.gitignore': '*.md\n!keep.md\nout/\n!out/inner.md\n',
      'keep.md': '# back',
      'drop.md': '# out',
      'out/inner.md': '# its folder is out, so it stays out',
    });

    expect(walked.names).toEqual(['keep.md']);
  });

  test('a folder directory-only rule does not match a file of that name', async () => {
    const walked = await walkTree({
      '.gitignore': 'target/\n',
      'target.md': '# a file called target.md is not the folder target/',
    });

    expect(walked.names).toEqual(['target.md']);
    expect(walked.ignored).toBe(0);
  });

  test('a nested .gitignore applies below its own folder only', async () => {
    const walked = await walkTree({
      'pkg/.gitignore': 'generated.md\n',
      'pkg/generated.md': '# out',
      'pkg/inner/generated.md': '# out below pkg too',
      'generated.md': '# the root has no such rule',
    });

    expect(walked.names).toEqual(['generated.md']);
  });

  test('a .gitignore that is a symbolic link is not read, and its folder is left out', async () => {
    const root = tempDir('knowledge-collect-link-');
    const outside = tempDir('knowledge-collect-outside-');
    writeFileSync(join(outside, 'rules'), '*.md\n');
    writeFileSync(join(root, 'a.md'), '# a');
    try {
      symlinkSync(join(outside, 'rules'), join(root, '.gitignore'));
    } catch {
      return; // This host does not allow links for this user.
    }

    const walk = await collectKnowledgeFiles(root, markdown);

    expect(walk.files).toEqual([]);
    expect(walk.unreadable).toBe(1);
  });

  test('a .gitignore too large to trust leaves its folder out instead of guessing', async () => {
    const walked = await walkTree({
      '.gitignore': '*.log\n'.repeat(60_000),
      'a.md': '# a',
    });

    expect(walked.names).toEqual([]);
    expect(walked.unreadable).toBe(1);
  });

  test('stops at the file cap and says it stopped', async () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 8; index += 1) files[`f${index}.md`] = '# f';

    const walked = await walkTree(files, { maxFiles: 3 });

    expect(walked.names).toHaveLength(3);
    expect(walked.limited).toBe(true);
    // The same first three every time: entries are visited in name order.
    expect(walked.names).toEqual(['f0.md', 'f1.md', 'f2.md']);
  });

  test('a missing sibling leaves room at the cap and a nested file keeps its walk position', async () => {
    const root = tempDir('knowledge-collect-order-');
    const a = join(root, 'a.md');
    const b = join(root, 'b.md');
    const nested = join(root, 'c', 'note.md');
    const d = join(root, 'd.md');
    mkdirSync(join(root, 'c'));
    for (const path of [a, b, nested, d, join(root, 'e.md')])
      writeFileSync(path, '# note');
    const walk = await collectKnowledgeFiles(
      root,
      markdown,
      (path) => {
        if (path === b) unlinkSync(path);
        return true;
      },
      3,
    );
    expect(walk.files).toEqual([a, nested, d]);
    expect([...walk.identities.keys()]).toEqual(walk.files);
    expect(walk.incomplete).toBe(true);
    expect(walk.limited).toBe(true);
  });

  test('stops after looking at its entry bound, though few files match', async () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 40; index += 1)
      files[`dir${String(index).padStart(2, '0')}/note.txt`] = 'not markdown';
    files['zzz.md'] = '# last';

    const walked = await walkTree(files, { maxEntries: 10 });

    expect(walked.limited).toBe(true);
    expect(walked.names).toEqual([]);
  });

  test('says it did not stop early when it saw everything', async () => {
    const walked = await walkTree({ 'a.md': '# a' });

    expect(walked.limited).toBe(false);
  });

  test('leaves out files whose name starts with a dot, and counts only the ones it would have read', async () => {
    const walked = await walkTree(
      {
        'readme.md': '# r',
        '.env.json': '{"token":"x"}',
        'config/.secrets.yaml': 'token: x',
        // No extension Station reads, so it is not a file the scan would have
        // taken: it is not counted either.
        '.DS_Store': 'binary',
        'config/app.json': '{}',
      },
      { extensions: new Set(['.md', '.json', '.yaml']) },
    );

    expect(walked.names).toEqual(['config/app.json', 'readme.md']);
    expect(walked.ignored).toBe(2);
  });

  test('a .gitignore that cannot be opened when it is read leaves its folder out', async () => {
    // The file is there when the walk looks for it and gone when it is read.
    // Treating that as "no .gitignore" would index what the file may have named.
    const walked = await walkTree(
      { '.gitignore': '*.md\n', 'a.md': '# a', 'docs/b.md': '# b' },
      {
        hooks: {
          beforeOpen: (path) => {
            if (path.endsWith('.gitignore')) unlinkSync(path);
          },
        },
      },
    );

    // The root folder is left out; the unreadable count is what says so.
    expect(walked.names).toEqual([]);
    expect(walked.unreadable).toBe(1);
  });

  test('a .gitignore that is not readable by this user leaves its folder out', async () => {
    const root = tempDir('knowledge-collect-private-');
    writeFileSync(join(root, '.gitignore'), '*.md\n');
    writeFileSync(join(root, 'a.md'), '# a');
    chmodSync(join(root, '.gitignore'), 0o000);
    try {
      const walk = await collectKnowledgeFiles(root, markdown);
      // A host (Windows, or running as the superuser) where the mode does not
      // stop the read has nothing to assert here: the rules were read and
      // `*.md` left the file out.
      if (walk.unreadable === 0 && walk.ignored === 1) return;
      expect(walk.unreadable).toBe(1);
      expect(walk.files).toEqual([]);
    } finally {
      chmodSync(join(root, '.gitignore'), 0o600);
    }
  });

  test.each([
    ['a character class', 'config[0-9].md\n'],
    ['an escaped star', 'a\\*b.md\n'],
    ['an escape Station does not read', '\\a.md\n'],
  ])(
    'a .gitignore with %s leaves its folder out instead of guessing',
    async (_label, rules) => {
      const walked = await walkTree({
        '.gitignore': rules,
        'readme.md': '# r',
        'config1.md': '# the rule may have named this',
      });

      expect(walked.names).toEqual([]);
      expect(walked.unreadable).toBe(1);
    },
  );

  test('the escapes Station reads still apply: a literal # and !, and an escaped space', async () => {
    const walked = await walkTree({
      '.gitignore': '\\#notes.md\n\\!bang.md\nspace\\ name.md\n',
      '#notes.md': '# out',
      '!bang.md': '# out',
      'space name.md': '# out',
      'kept.md': '# kept',
    });

    expect(walked.unreadable).toBe(0);
    expect(walked.names).toEqual(['kept.md']);
  });

  /** Makes the scanned folder a Git checkout with `core.ignorecase` as given. */
  const gitCheckout = (ignoreCase: 'true' | 'false') => (root: string) => {
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: root,
        stdio: 'ignore',
        windowsHide: true,
      });
    git('init', '--quiet');
    git('config', 'core.ignorecase', ignoreCase);
  };

  describe('a .gitignore names files the way the checkout’s Git matches them', () => {
    const rules = ['casenote.md', '*.DRAFT.md', '/Docs/Private.md'].join('\n');
    const tree = {
      '.gitignore': rules,
      'CaseNote.md': '# a name in other case',
      'sub/CASENOTE.md': '# at depth, in other case',
      'a.draft.md': '# a suffix in other case',
      'docs/private.md': '# an anchored path in other case',
      'kept.md': '# kept',
    };

    test('with core.ignorecase=true, a name, a suffix and an anchored path match in any case', async () => {
      const walked = await walkTree(tree, { setup: gitCheckout('true') });

      expect(walked.unreadable).toBe(0);
      expect(walked.names).toEqual(['kept.md']);
    });

    test('with core.ignorecase=false the match stays case-sensitive, whatever the file system does', async () => {
      const walked = await walkTree(tree, { setup: gitCheckout('false') });

      expect(walked.unreadable).toBe(0);
      expect(walked.names).toEqual([
        'CaseNote.md',
        'a.draft.md',
        'docs/private.md',
        'kept.md',
        'sub/CASENOTE.md',
      ]);
    });

    /** Whether this host's file system finds `probe.md` as `PROBE.MD`. */
    function fileSystemIgnoresCase(): boolean {
      const probe = tempDir('knowledge-case-probe-');
      writeFileSync(join(probe, 'probe.md'), '#');
      return existsSync(join(probe, 'PROBE.MD'));
    }

    test('with no Git setting, the folder’s own file system decides', async () => {
      const walked = await walkTree(tree);

      expect(walked.unreadable).toBe(0);
      expect(walked.names.length === 1).toBe(fileSystemIgnoresCase());
    });

    test('when Station cannot tell which applies, the folder is left out instead of guessed at', async () => {
      const walked = await walkTree(tree, {
        hooks: { decideIgnoreCase: () => null },
      });

      expect(walked.names).toEqual([]);
      expect(walked.unreadable).toBe(1);
    });

    test('a checkout whose Git config cannot be read is settled by a case-insensitive file system, and otherwise left out', async () => {
      const walked = await walkTree(tree, {
        setup: (root) => {
          execFileSync('git', ['init', '--quiet'], {
            cwd: root,
            stdio: 'ignore',
            windowsHide: true,
          });
          writeFileSync(join(root, '.git', 'config'), '[core\n\tbroken = =\n');
        },
      });

      if (fileSystemIgnoresCase()) {
        expect(walked.names).toEqual(['kept.md']);
        expect(walked.unreadable).toBe(0);
      } else {
        expect(walked.names).toEqual([]);
        expect(walked.unreadable).toBe(1);
      }
    });

    test('a folder with no rules never needs the answer', async () => {
      const walked = await walkTree(
        { '.gitignore': '# only a comment\n', 'a.md': '# a' },
        { hooks: { decideIgnoreCase: () => null } },
      );

      expect(walked.names).toEqual(['a.md']);
      expect(walked.unreadable).toBe(0);
    });
  });

  test('a folder deeper than the walk reads is counted, and the walk says it stopped', async () => {
    const deep = `${'d/'.repeat(10)}deep.md`;
    const walked = await walkTree({ 'a.md': '# a', [deep]: '# too deep' });

    expect(walked.names).toEqual(['a.md']);
    expect(walked.tooDeep).toBe(1);
    expect(walked.limited).toBe(true);
  });

  test('reads no more of one folder than its entry bound, however many names it holds', async () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 60; index += 1)
      files[`n${String(index).padStart(2, '0')}.md`] = '# n';

    const walked = await walkTree(files, { maxEntries: 5 });

    // Five entries were read of sixty, so five at most were considered. The
    // old walk listed and sorted all sixty before it counted any.
    expect(walked.files.length).toBeLessThanOrEqual(5);
    expect(walked.limited).toBe(true);
  });

  test('a folder swapped for a link after the walk saw it is not entered', async () => {
    const outside = tempDir('knowledge-collect-outside-');
    writeFileSync(join(outside, 'secret.md'), '# outside');
    const walked = await walkTree(
      { 'a.md': '# a', 'docs/b.md': '# b' },
      {
        hooks: {
          beforeOpenDirectory: (path) => {
            if (!path.endsWith('docs')) return;
            rmSync(path, { recursive: true, force: true });
            // A junction needs no privilege on Windows; elsewhere the type is
            // ignored and this is an ordinary symbolic link.
            symlinkSync(outside, path, 'junction');
          },
        },
      },
    );

    expect(walked.names).toEqual(['a.md']);
    expect(walked.files.some((file) => file.includes('secret'))).toBe(false);
  });

  test('a folder whose parent is swapped for a link is refused by where it really is', async () => {
    const outside = tempDir('knowledge-collect-moved-');
    mkdirSync(join(outside, 'inner'), { recursive: true });
    writeFileSync(join(outside, 'inner', 'secret.md'), '# outside');
    const walked = await walkTree(
      { 'a.md': '# a', 'docs/inner/b.md': '# b' },
      {
        hooks: {
          beforeOpenDirectory: (path) => {
            // `docs` is read, then `docs/inner` is replaced by a link to a
            // folder outside the scanned one.
            if (!path.endsWith(join('docs', 'inner'))) return;
            renameSync(path, `${path}-moved`);
            symlinkSync(join(outside, 'inner'), path, 'junction');
          },
        },
      },
    );

    expect(walked.files.some((file) => file.includes('secret'))).toBe(false);
  });
});
