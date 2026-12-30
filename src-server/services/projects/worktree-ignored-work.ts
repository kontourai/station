import { createHash } from 'node:crypto';
import { constants, type Dirent } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isMissingPathError } from '../../utils/path-containment.js';

/**
 * Which of the files Git ignores in a separate copy somebody wrote. Station
 * removes the folder of a copy by itself, so a file only counts as made by a
 * tool when its place or its kind shows it.
 */

/** Enough to say "a lot"; a folder of ignored files is not walked further. */
const MAX_IGNORED_FILES = 1000;
const MAX_NAMED_FILES = 200;
const MAX_COMPARED_BYTES = 8 * 1024 * 1024;
/** A look through the folders that takes longer hasn't seen everything. */
export const MAX_FOLDERS_LOOK_MS = 60_000;

/** Folders only a tool calls this: installed packages, caches and reports. */
const TOOL_FOLDERS: ReadonlySet<string> = new Set([
  '.build',
  '.cache',
  '.gradle',
  '.mypy_cache',
  '.next',
  '.nuxt',
  '.nyc_output',
  '.output',
  '.parcel-cache',
  '.pnpm-store',
  '.pytest_cache',
  '.ruff_cache',
  '.svelte-kit',
  '.tox',
  '.turbo',
  '.venv',
  '.vite',
  'DerivedData',
  'Pods',
  '__pycache__',
  'bower_components',
  'node_modules',
  'playwright-report',
  'test-results',
  'venv',
]);

/**
 * Names a person or an agent also gives a folder for results. One of these is
 * a tool's only when a file shows it: a project file beside it, or what the
 * tool leaves in it.
 */
const PROJECT_FILE =
  /^(?:package\.json|deno\.jsonc?|Cargo\.toml|CMakeLists\.txt|meson\.build|Makefile|pom\.xml|(?:build|settings)\.gradle(?:\.kts)?|build\.sbt|go\.mod|mix\.exs|pubspec\.yaml|Gemfile|composer\.json|pyproject\.toml|setup\.py|Package\.swift|.+\.(?:cs|fs|vb|vcx)proj|.+\.sln)$/;
interface SharedFolder {
  beside?: RegExp;
  inside: readonly string[];
  /** Whether a person's results in one count although a tool made it. */
  results?: boolean;
}
const BUILD: SharedFolder = {
  beside: PROJECT_FILE,
  inside: ['CMakeCache.txt'],
  results: true,
};
const SHARED_FOLDERS: ReadonlyMap<string, SharedFolder> = new Map([
  ['build', BUILD],
  ['dist', BUILD],
  ['obj', BUILD],
  ['out', BUILD],
  ['target', BUILD],
  // Reports and packages have pictures and documents of their own.
  ['coverage', { ...BUILD, results: false }],
  [
    'vendor',
    { inside: ['modules.txt', 'composer/installed.json', 'bundle/ruby'] },
  ],
]);

/** What people keep in such a folder too, and a build seldom makes. */
const RESULT_FILE =
  /\.(?:csv|docx?|epub|gif|heic|jpe?g|key|m4v|md|mov|mp4|numbers|od[pst]|pages|pdf|png|pptx?|rtf|tsv|webm|webp|xlsx?)$/i;

const GENERATED_FILE =
  /(?:^(?:\.DS_Store|Thumbs\.db|desktop\.ini|\.eslintcache|\.stylelintcache)|\.(?:class|log|o|obj|pyc|pyo|tsbuildinfo))$/i;

/** Settings are written by hand, wherever Git names them themselves. */
const isSettingsFile = (file: string) => /^\.env/.test(basename(file));

export const exists = (path: string) =>
  lstat(path).catch((error: unknown) => {
    if (isMissingPathError(error)) return undefined;
    throw error;
  });

/** Text can hold what no file can be called. */
const existsByName = (path: string) =>
  exists(path).catch((error: unknown) => {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENAMETOOLONG' || code === 'ERR_INVALID_ARG_VALUE')
      return undefined;
    throw error;
  });

/**
 * Whether an entry is a folder of the copy itself. Windows lists one that a
 * cloud drive such as OneDrive keeps as a link, although it stands where it is.
 */
export async function isOwnFolder(
  path: string,
  entry: Dirent,
): Promise<boolean> {
  if (!entry.isSymbolicLink()) return entry.isDirectory();
  const there = await exists(path);
  return !!there?.isDirectory() && (await realpath(path)) === path;
}

/** The file's bytes, read only through `root`'s own folders; else undefined. */
async function readOwnFile(
  root: string,
  file: string,
): Promise<Buffer | undefined> {
  const path = join(root, file);
  try {
    // A link among the folders would lead the read out of the checkout.
    if ((await realpath(dirname(path))) !== dirname(path)) return undefined;
    if (!(await lstat(path)).isFile()) return undefined;
    const handle = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const stat = await handle.stat();
      return stat.isFile() && stat.size <= MAX_COMPARED_BYTES
        ? await handle.readFile()
        : undefined;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

/** Whether the Project's own folder has the same file at the same place. */
async function projectHasSame(
  copy: string,
  project: string,
  file: string,
): Promise<boolean> {
  // A name that isn't in UTF-8 can be read as another file's.
  if (file.includes('\uFFFD')) return false;
  const own = await readOwnFile(copy, file);
  const other = own && (await readOwnFile(project, file));
  return !!other && own.equals(other);
}

export interface NamedFiles {
  /** Files that a chat named or handed over: work, whoever made them. */
  names: readonly string[];
  /** SHA-256 of the delivered files whose content is stored with their chat. */
  kept: ReadonlySet<string>;
}

/** Whether these are the bytes of a file in the commit, as a build copies it. */
function isCommitted(own: Buffer, committed: ReadonlySet<string>): boolean {
  const [some = ''] = committed;
  const hash = some.length === 64 ? 'sha256' : 'sha1';
  const has = (bytes: Buffer) =>
    committed.has(
      createHash(hash)
        .update(`blob ${bytes.length}\0`)
        .update(bytes)
        .digest('hex'),
    );
  // A checkout on Windows can have other line endings than the commit.
  return (
    has(own) ||
    has(Buffer.from(own.toString('latin1').replaceAll('\r\n', '\n'), 'latin1'))
  );
}

/**
 * Finds the ignored files that are neither made by a tool nor saved in the
 * Project's folder, and the build folders that go with the copy unnamed.
 */
export async function ignoredWork(input: {
  copy: string;
  project: string;
  entries: readonly string[];
  /** One with a repository of its own is named as a whole. */
  repositories: ReadonlySet<string>;
  named: NamedFiles;
  /** The object names of all files in the copy's commit. */
  readCommitted: () => Promise<ReadonlySet<string>>;
}): Promise<{ ignored: string[]; buildFolders: string[] }> {
  const { copy, project, repositories } = input;
  const top = await realpath(copy);
  const until = performance.now() + MAX_FOLDERS_LOOK_MS;
  const proven = new Map<string, Promise<boolean>>();
  let committed: Promise<ReadonlySet<string>> | undefined;

  const prove = async (folder: string): Promise<boolean> => {
    const { beside, inside } = SHARED_FOLDERS.get(basename(folder))!;
    for (const file of inside)
      if (await exists(join(copy, folder, file))) return true;
    if (!beside) return false;
    const around = await readdir(join(copy, dirname(folder)), {
      withFileTypes: true,
    });
    return around.some((entry) => entry.isFile() && beside.test(entry.name));
  };
  const isToolsOwn = (folder: string) => {
    const known = proven.get(folder) ?? prove(folder);
    proven.set(folder, known);
    return known;
  };
  /** The outermost folder on the way to an entry that belongs to a tool. */
  const toolFolder = async (entry: string) => {
    // A file may be called `build` or `target` without being made by a tool.
    const names = entry.split('/').slice(0, -1);
    if (names.some((name) => TOOL_FOLDERS.has(name))) return 'tool';
    for (const [at, name] of names.entries()) {
      const folder = names.slice(0, at + 1).join('/');
      if (SHARED_FOLDERS.has(name) && (await isToolsOwn(folder))) return folder;
    }
    return undefined;
  };
  const isSaved = async (file: string, orCommitted: boolean) => {
    if (await projectHasSame(copy, project, file)) return true;
    const own =
      (orCommitted || input.named.kept.size > 0) &&
      (await readOwnFile(copy, file));
    if (!own) return false;
    if (input.named.kept.has(createHash('sha256').update(own).digest('hex')))
      return true;
    if (!orCommitted) return false;
    committed ??= input.readCommitted();
    return isCommitted(own, await committed);
  };

  const ignored: string[] = [];
  const buildFolders = new Set<string>();
  let seen = 0;
  const waiting = [...input.entries].reverse();
  while (waiting.length > 0) {
    if (performance.now() > until)
      throw new Error('The ignored files could not be looked through in time.');
    const entry = waiting.pop()!;
    if (repositories.has(entry)) continue;
    const isFolder = entry.endsWith('/');
    const settings = !isFolder && isSettingsFile(entry);
    const folder = await toolFolder(entry);
    if (folder === 'tool' && !settings) continue;
    const inBuild = folder !== undefined && folder !== 'tool';
    if (isFolder) {
      const children = await readdir(join(copy, entry), {
        withFileTypes: true,
      });
      if (inBuild && children.length > 0) buildFolders.add(folder);
      if (inBuild && !SHARED_FOLDERS.get(basename(folder))!.results) continue;
      for (const child of children.reverse()) {
        const inside = await isOwnFolder(join(top, entry, child.name), child);
        waiting.push(`${entry}${child.name}${inside ? '/' : ''}`);
      }
      continue;
    }
    if (inBuild) buildFolders.add(folder);
    const counts =
      settings ||
      (inBuild
        ? SHARED_FOLDERS.get(basename(folder))!.results &&
          RESULT_FILE.test(entry)
        : !GENERATED_FILE.test(basename(entry)));
    if (!counts) continue;
    if (!inBuild) seen += 1;
    // Too many to look at: the next one counts as work, never as nothing.
    if (seen > MAX_IGNORED_FILES) {
      if (ignored.length === 0) ignored.push(entry);
      break;
    }
    if (!(await isSaved(entry, inBuild))) ignored.push(entry);
  }
  // Git tells about every other file; of an ignored one, only the chat does.
  const places = new Set(input.entries.map((entry) => entry.toLowerCase()));
  const isIgnored = (file: string) => {
    const parts = file.toLowerCase().split('/');
    return parts.some((_, at) =>
      places.has(
        parts.slice(0, at + 1).join('/') + (at < parts.length - 1 ? '/' : ''),
      ),
    );
  };
  const known = new Set(ignored);
  let namedFiles = 0;
  for (const file of input.named.names) {
    if (known.has(file) || !isIgnored(file)) continue;
    const there = await existsByName(join(copy, file));
    if (!there || there.isDirectory()) continue;
    namedFiles += 1;
    // Too many to compare: this one counts as work, never as nothing.
    if (namedFiles > MAX_NAMED_FILES || !(await isSaved(file, true)))
      ignored.push(file);
    if (namedFiles > MAX_NAMED_FILES) break;
  }
  return { ignored, buildFolders: [...buildFolders].sort() };
}
