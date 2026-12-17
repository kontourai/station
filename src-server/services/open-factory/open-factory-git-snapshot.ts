/**
 * #6584: a trusted, revision-bound snapshot of a Project's Open Factory files,
 * read from Git objects at one resolved commit — never from the working tree,
 * which can change under a run.
 *
 * Every git call goes through the hardened `execGit` owner
 * (src-server/utils/git-exec.ts): no hooks, no fsmonitor, no diff or textconv
 * program, no transport and no lazy fetch. Only plumbing that reads objects
 * runs here (`rev-parse`, `ls-tree`, `cat-file blob`, `diff-tree`, `config
 * --get`); `cat-file blob` applies no clean/smudge filter. Nothing writes the
 * index, a ref or the working tree.
 *
 * Fail closed: a symlink, submodule or non-blob entry in the Factory layout,
 * bytes that do not round-trip as UTF-8 (so the planner would digest
 * something other than the object), an oversized tree or a missing object
 * is refused by name rather than skipped.
 */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { execGit } from '../../utils/git-exec.js';

/** Directories and files the Open Factory 0.2.0 layout names (SPEC §4). */
export const OPEN_FACTORY_LAYOUT = Object.freeze([
  'factory.yaml',
  'workers',
  'skills',
  'automations',
  'runners',
  'webhooks',
  'scorers',
  'benchmarks',
]);

const MAX_ENTRIES = 512;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_CHANGE_PATHS = 2000;
const GIT_TIMEOUT_MS = 15_000;

export class OpenFactorySnapshotError extends Error {
  constructor(
    readonly code:
      | 'checkout-unavailable'
      | 'revision-unresolved'
      | 'entry-refused'
      | 'too-large'
      | 'not-utf8'
      | 'object-missing',
    message: string,
    readonly path?: string,
  ) {
    super(message);
    this.name = 'OpenFactorySnapshotError';
  }
}

export interface OpenFactoryGitSnapshot {
  readonly commit: string;
  /** Factory root inside the repository (`''` for the repository root). */
  readonly root: string;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

export interface OpenFactoryChangeFacts {
  readonly base: string;
  readonly head: string;
  readonly totalPaths: number;
  readonly truncated: boolean;
  readonly paths: ReadonlyArray<{
    path: string;
    status: string;
    added: number | null;
    deleted: number | null;
  }>;
}

export interface OpenFactoryGitReader {
  /** Resolves a revision to a full commit id in the checkout. */
  resolveCommit(checkoutRoot: string, revision: string): Promise<string>;
  /** Reads the Factory layout at `commit`. */
  readSnapshot(
    checkoutRoot: string,
    commit: string,
  ): Promise<OpenFactoryGitSnapshot>;
  /** Adds exact extra paths (stage prompt files) from the same commit. */
  readExtraFiles(
    checkoutRoot: string,
    snapshot: OpenFactoryGitSnapshot,
    paths: readonly string[],
  ): Promise<OpenFactoryGitSnapshot>;
  /** What Git reports changed between two commits; contents are not read. */
  readChangeFacts(
    checkoutRoot: string,
    base: string,
    head: string,
  ): Promise<OpenFactoryChangeFacts>;
  /** The raw `remote.origin.url`, or undefined. Never fetched or rewritten. */
  readOriginUrl(checkoutRoot: string): Promise<string | undefined>;
}

type RunGit = (
  args: string[],
  options: { cwd: string; maxBuffer?: number },
) => Promise<{ stdout: string }>;

const defaultRunGit: RunGit = (args, options) =>
  execGit(args, {
    cwd: options.cwd,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
  });

/** A Factory-relative POSIX path with no `.`/`..`/empty segment or `.git`. */
export function safeFactoryPath(candidate: string): string | undefined {
  if (
    candidate.length === 0 ||
    candidate.length > 1024 ||
    candidate.startsWith('/') ||
    candidate.includes('\\') ||
    candidate.includes('\0')
  )
    return undefined;
  const segments = candidate.split('/');
  for (const segment of segments)
    if (
      segment === '' ||
      segment === '.' ||
      segment === '..' ||
      segment.toLowerCase() === '.git'
    )
      return undefined;
  return candidate;
}

function gitObjectId(bytes: Uint8Array, format: 'sha1' | 'sha256'): string {
  return createHash(format)
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex');
}

interface TreeEntry {
  mode: string;
  type: string;
  oid: string;
  size: number | null;
  path: string;
}

function parseLsTree(stdout: string): TreeEntry[] {
  const entries: TreeEntry[] = [];
  for (const record of stdout.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type, oid, size] = record.slice(0, tab).split(/\s+/);
    entries.push({
      mode: mode ?? '',
      type: type ?? '',
      oid: oid ?? '',
      size: size === undefined || size === '-' ? null : Number(size),
      path: record.slice(tab + 1),
    });
  }
  return entries;
}

export function createOpenFactoryGitReader(
  runGit: RunGit = defaultRunGit,
): OpenFactoryGitReader {
  const git = async (cwd: string, args: string[], maxBuffer?: number) => {
    try {
      return (await runGit(args, { cwd, maxBuffer })).stdout;
    } catch {
      throw new OpenFactorySnapshotError(
        'checkout-unavailable',
        `Git could not read the checkout (${args[0]}).`,
      );
    }
  };

  const objectFormat = async (cwd: string): Promise<'sha1' | 'sha256'> => {
    const format = (await git(cwd, ['rev-parse', '--show-object-format']))
      .trim()
      .toLowerCase();
    if (format !== 'sha1' && format !== 'sha256')
      throw new OpenFactorySnapshotError(
        'checkout-unavailable',
        `Unsupported Git object format ${format}.`,
      );
    return format;
  };

  /** The Factory root: the Project folder's path inside its repository. */
  const factoryRoot = async (checkoutRoot: string): Promise<string> => {
    const inside = (
      await git(checkoutRoot, ['rev-parse', '--is-inside-work-tree'])
    ).trim();
    if (inside !== 'true')
      throw new OpenFactorySnapshotError(
        'checkout-unavailable',
        'The Project folder is not a Git working tree.',
      );
    const prefix = (await git(checkoutRoot, ['rev-parse', '--show-prefix']))
      .replace(/\n$/, '')
      .replace(/\/$/, '');
    if (prefix && !safeFactoryPath(prefix))
      throw new OpenFactorySnapshotError(
        'checkout-unavailable',
        'The Project folder is not a plain path inside its repository.',
      );
    return prefix;
  };

  const readBlobs = async (
    cwd: string,
    entries: readonly TreeEntry[],
    root: string,
    format: 'sha1' | 'sha256',
    files: Map<string, Uint8Array>,
    budget: { bytes: number },
  ) => {
    for (const entry of entries) {
      const relative =
        root && entry.path.startsWith(`${root}/`)
          ? entry.path.slice(root.length + 1)
          : entry.path;
      if (!safeFactoryPath(relative))
        throw new OpenFactorySnapshotError(
          'entry-refused',
          'A Factory path is not a plain relative path.',
          relative,
        );
      if (
        entry.type !== 'blob' ||
        (entry.mode !== '100644' && entry.mode !== '100755')
      )
        throw new OpenFactorySnapshotError(
          'entry-refused',
          entry.mode === '120000'
            ? `${relative} is a symbolic link.`
            : entry.mode === '160000'
              ? `${relative} is a submodule.`
              : `${relative} is not a regular file.`,
          relative,
        );
      if (entry.size === null || entry.size > MAX_FILE_BYTES)
        throw new OpenFactorySnapshotError(
          'too-large',
          `${relative} exceeds ${MAX_FILE_BYTES} bytes.`,
          relative,
        );
      budget.bytes += entry.size;
      if (budget.bytes > MAX_TOTAL_BYTES)
        throw new OpenFactorySnapshotError(
          'too-large',
          `The Factory files exceed ${MAX_TOTAL_BYTES} bytes.`,
        );
      let text: string;
      try {
        text = (
          await runGit(['cat-file', 'blob', entry.oid], {
            cwd,
            maxBuffer: MAX_FILE_BYTES + 1,
          })
        ).stdout;
      } catch {
        throw new OpenFactorySnapshotError(
          'object-missing',
          `The object for ${relative} is not available locally.`,
          relative,
        );
      }
      const bytes = new Uint8Array(Buffer.from(text, 'utf8'));
      // The runner decodes stdout as UTF-8. Only bytes that survive the round
      // trip are the object; anything else would plan different bytes.
      if (gitObjectId(bytes, format) !== entry.oid)
        throw new OpenFactorySnapshotError(
          'not-utf8',
          `${relative} is not valid UTF-8 text.`,
          relative,
        );
      files.set(relative, bytes);
    }
  };

  const listEntries = async (
    cwd: string,
    commit: string,
    root: string,
    paths: readonly string[],
  ) => {
    const stdout = await git(
      cwd,
      [
        'ls-tree',
        '-r',
        '-l',
        '-z',
        '--full-tree',
        commit,
        '--',
        ...paths.map((path) => (root ? `${root}/${path}` : path)),
      ],
      MAX_ENTRIES * 1024,
    );
    const entries = parseLsTree(stdout);
    if (entries.length > MAX_ENTRIES)
      throw new OpenFactorySnapshotError(
        'too-large',
        `The Factory layout has more than ${MAX_ENTRIES} entries.`,
      );
    return entries;
  };

  return {
    async resolveCommit(checkoutRoot, revision) {
      const cwd = resolve(checkoutRoot);
      await factoryRoot(cwd);
      try {
        const commit = (
          await runGit(
            [
              'rev-parse',
              '--verify',
              '--quiet',
              '--end-of-options',
              `${revision}^{commit}`,
            ],
            { cwd },
          )
        ).stdout.trim();
        if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit))
          throw new Error('not a commit');
        return commit;
      } catch {
        throw new OpenFactorySnapshotError(
          'revision-unresolved',
          `${revision} does not name a commit in this checkout.`,
        );
      }
    },

    async readSnapshot(checkoutRoot, commit) {
      const cwd = resolve(checkoutRoot);
      const root = await factoryRoot(cwd);
      const format = await objectFormat(cwd);
      const entries = await listEntries(cwd, commit, root, OPEN_FACTORY_LAYOUT);
      const files = new Map<string, Uint8Array>();
      await readBlobs(cwd, entries, root, format, files, { bytes: 0 });
      return { commit, root, files };
    },

    async readExtraFiles(checkoutRoot, snapshot, paths) {
      const wanted = paths.filter((path) => !snapshot.files.has(path));
      if (wanted.length === 0) return snapshot;
      for (const path of wanted)
        if (!safeFactoryPath(path))
          throw new OpenFactorySnapshotError(
            'entry-refused',
            'A stage prompt file is not a plain relative path.',
            path,
          );
      const cwd = resolve(checkoutRoot);
      const format = await objectFormat(cwd);
      const entries = (
        await listEntries(cwd, snapshot.commit, snapshot.root, wanted)
      ).filter((entry) => {
        const relative = snapshot.root
          ? entry.path.slice(snapshot.root.length + 1)
          : entry.path;
        // `ls-tree -- dir` lists a directory's contents; only exact files count.
        return wanted.includes(relative);
      });
      const files = new Map(snapshot.files);
      let bytes = 0;
      for (const value of files.values()) bytes += value.length;
      await readBlobs(cwd, entries, snapshot.root, format, files, { bytes });
      return { ...snapshot, files };
    },

    async readChangeFacts(checkoutRoot, base, head) {
      const cwd = resolve(checkoutRoot);
      const statusOut = await git(
        cwd,
        ['diff-tree', '-r', '-z', '--no-renames', '--name-status', base, head],
        8 * 1024 * 1024,
      );
      const numstatOut = await git(
        cwd,
        ['diff-tree', '-r', '-z', '--no-renames', '--numstat', base, head],
        8 * 1024 * 1024,
      );
      const status = new Map<string, string>();
      const parts = statusOut.split('\0').filter(Boolean);
      for (let index = 0; index + 1 < parts.length; index += 2)
        status.set(parts[index + 1] as string, parts[index] as string);
      const counts = new Map<
        string,
        { added: number | null; deleted: number | null }
      >();
      for (const line of numstatOut.split('\0')) {
        if (!line) continue;
        const [added, deleted, ...rest] = line.split('\t');
        const path = rest.join('\t');
        counts.set(path, {
          added: added === '-' ? null : Number(added),
          deleted: deleted === '-' ? null : Number(deleted),
        });
      }
      const all = [...status.keys()].sort();
      return {
        base,
        head,
        totalPaths: all.length,
        truncated: all.length > MAX_CHANGE_PATHS,
        paths: all.slice(0, MAX_CHANGE_PATHS).map((path) => ({
          path,
          status: status.get(path) as string,
          added: counts.get(path)?.added ?? null,
          deleted: counts.get(path)?.deleted ?? null,
        })),
      };
    },

    async readOriginUrl(checkoutRoot) {
      try {
        const url = (
          await runGit(['config', '--get', 'remote.origin.url'], {
            cwd: resolve(checkoutRoot),
          })
        ).stdout.trim();
        return url || undefined;
      } catch {
        return undefined;
      }
    },
  };
}
