import { type BigIntStats, type Dir, type Dirent, existsSync } from 'node:fs';
import { lstat, opendir, realpath } from 'node:fs/promises';
import {
  extname,
  join,
  relative,
  resolve,
  resolve as resolvePath,
  sep,
} from 'node:path';
import type {
  KnowledgeNamespaceConfig,
  KnowledgeSearchFilter,
} from '@kontourai/station-contracts/knowledge';
import { isRepoRelativePath } from '@kontourai/station-contracts/project-identity';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { execGit } from '../../utils/git-exec.js';
import { createLogger } from '../../utils/logger.js';
import { expandTilde } from '../../utils/paths.js';
import {
  type ProjectWorkspacePathOptions,
  resolveProjectWorkspaceOutcome,
} from '../projects/project-workspace-path.js';
import {
  isInsideScanRoot,
  readScanFile,
  type ScanFileIdentity,
  type ScanReadHooks,
  scanFileIdentity,
} from './knowledge-scan-reader.js';

const logger = createLogger({ name: 'knowledge-scan' });

const DEFAULT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.mdx',
  '.json',
  '.csv',
  '.html',
  '.htm',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.py',
  '.rs',
  '.go',
  '.java',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.sql',
  '.sh',
  '.bash',
  '.css',
  '.scss',
  '.less',
  '.svelte',
  '.vue',
]);

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.cache',
  '__pycache__',
  'target',
  '.next',
]);

export function matchesKnowledgeFilter(
  document: {
    path?: string;
    filename: string;
    status?: string;
    createdAt: string;
    metadata?: Record<string, unknown>;
  },
  filter: KnowledgeSearchFilter,
): boolean {
  if (
    filter.pathPrefix &&
    !(document.path || document.filename).startsWith(filter.pathPrefix)
  ) {
    return false;
  }
  if (filter.status && document.status !== filter.status) return false;
  if (filter.after && document.createdAt < filter.after) return false;
  if (filter.before && document.createdAt > filter.before) return false;
  if (filter.tags?.length) {
    const documentTags: string[] = (document.metadata?.tags as string[]) ?? [];
    if (!filter.tags.every((tag) => documentTags.includes(tag))) return false;
  }
  if (!filter.metadata) return true;

  for (const [key, value] of Object.entries(filter.metadata)) {
    const documentValue = document.metadata?.[key];
    if (Array.isArray(value)) {
      if (!value.includes(String(documentValue))) return false;
      continue;
    }
    if (String(documentValue) !== value) return false;
  }

  return true;
}

/**
 * archive#1501, seam S3 (`docs/design/portable-project-identity.md`
 * §2.2.1).
 *
 * The namespace's own `storageDir` still WINS over the project directory, and
 * still short-circuits before any project resolution happens: an explicitly
 * configured namespace store is a deliberate operator choice about where those
 * documents live, and it is not a project resource at all. Only the fallback —
 * "no `storageDir`, so scan the project's own tree" — moved onto the resolver.
 *
 * **Behavior delta for a project without a manifest — this migration fixes a
 * latent bug.** The previous last line was
 * `return project.workingDirectory ?? null` — the value UNEXPANDED, exactly as
 * the user typed it. A project stored as `~/dev/repo` therefore produced the
 * literal string `~/dev/repo`, `scanKnowledgeDirectories`' `existsSync` on it
 * failed, and the scan silently indexed nothing. Tilde-stored projects are the
 * norm for anything created through the UI, so **knowledge scanning has never
 * worked for them.** The resolver's compat branch returns
 * `resolve(expandTilde(...))`, so those projects now scan. A relative stored
 * value is likewise absolutized instead of being evaluated against the server
 * process's cwd.
 *
 * The second delta is the existence check: a project whose directory does not
 * exist now resolves `unbound` and returns `null` here, where it previously
 * returned the string and was rejected one call later by the caller's own
 * `existsSync`. Same observable outcome, one fewer place to get it wrong.
 *
 * `storageAdapter` is retained in the signature (and still gates the fallback)
 * so a caller with no storage wiring keeps getting `null` rather than a
 * resolver that would construct its own `FileStorageAdapter` over the ambient
 * home directory.
 *
 * **Disclosed bypass (slice 3b review, L3).** The source pinning below applies
 * to `options.resolverOptions`. A caller that passes a fully-built
 * `options.resolver` instead supplies its own project source, and this
 * function cannot override it — that is the point of accepting a pre-built
 * resolver at all (a route or poll loop holding one instance instead of
 * constructing stores per call). The bypass is left open deliberately: a
 * caller that constructs a resolver has already chosen its stores explicitly,
 * which is a different act from not thinking about it. What the pinning
 * prevents is the *silent* case — options carrying no source at all, where the
 * resolver would otherwise default to `new FileStorageAdapter(resolveHomeDir())`
 * and answer from `STATION_HOME` rather than from the adapter handed in here.
 */
export async function resolveKnowledgeScanPath(
  projectSlug: string,
  namespace: string,
  storageAdapter: IStorageAdapter | undefined,
  getNamespaceConfig: (
    projectSlug: string,
    namespace: string,
  ) => KnowledgeNamespaceConfig | undefined,
  options: ProjectWorkspacePathOptions = {},
): Promise<string | null> {
  const namespaceConfig = getNamespaceConfig(projectSlug, namespace);
  if (namespaceConfig?.storageDir) {
    // THE SAME expansion resolveKnowledgeStorageDir does. These two functions
    // are two halves of one feature — the scan reads from here and then
    // writes each file through resolveStorageDir — so expanding only the
    // write half would send writes to $HOME/notes/files while the scan kept
    // looking under <cwd>/~/notes/files, making a directory scan a silent
    // permanent no-op. Expanding one side of a pair is the same defect class
    // as not expanding at all (archive#3155 review).
    const storageDir = resolve(expandTilde(namespaceConfig.storageDir));
    const filesDir = join(storageDir, 'files');
    return existsSync(filesDir) ? filesDir : storageDir;
  }

  if (!storageAdapter) return null;

  /*
   * archive#1503 — a namespace anchored to a NAMED repo resolves that
   * repo, not "the project's directory".
   *
   * Why this is the whole point of the slice for knowledge: with one repo per
   * project the two are the same place, so scanning the project directory is
   * accidentally right. With three, a namespace meaning "the docs in the API
   * repo" had no way to say so and the scan indexed whichever checkout the
   * project's working directory happened to hold — silently, and with the
   * indexed documents then answering questions about the wrong codebase.
   *
   * It asks the REPO-question (`resolveProjectWorkspaceOutcome`, `bound` only)
   * with the resource id, so:
   * - a repo bound elsewhere on this Station scans ITS checkout;
   * - a repo that is `unbound`/`missing`/`drifted`/`stale` scans NOTHING and
   *   returns `null`, rather than falling back to the project directory, which
   *   is where the wrong repo lives;
   * - an unknown `repoId` resolves `unbound` for that id (the resolver's
   *   decision 2: an unknown id is never quietly answered with the primary).
   *
   * The path is validated with the contract's own `isRepoRelativePath` — the
   * SAME rule the manifest validator applies — before it is joined onto a
   * resolved checkout. A second copy of a path-escape rule that guards a
   * `join()` is a directory traversal out of the repo the operator named, so
   * there is exactly one copy and this calls it.
   */
  const repoRoot = namespaceConfig?.repoRoot;
  if (repoRoot) {
    if (!isRepoRelativePath(repoRoot.path)) {
      // Fail closed and loudly, exactly as an unknown project does below: a
      // knowledge root Station refuses to join is not "indexed nothing", it is
      // a configuration error whose repair is the operator's.
      throw new Error(
        `Knowledge namespace "${namespace}" of project "${projectSlug}" anchors to repo "${repoRoot.repoId}" at "${repoRoot.path}", which is not a repo-relative path. Nothing was scanned.`,
      );
    }
    const repoOutcome = await resolveProjectWorkspaceOutcome(projectSlug, {
      ...options,
      resourceId: repoRoot.repoId,
      resolverOptions: {
        ...options.resolverOptions,
        source: options.resolverOptions?.source ?? storageAdapter,
      },
    });
    if (repoOutcome.available) {
      return pinNamedRepoFolder(repoOutcome.path, repoRoot.path);
    }
    if (repoOutcome.state === 'error') throw new Error(repoOutcome.reason);
    return null;
  }

  const outcome = await resolveProjectWorkspaceOutcome(projectSlug, {
    ...options,
    resolverOptions: {
      ...options.resolverOptions,
      // `storageAdapter` REMAINS the project source, exactly as it was when
      // this function read `storageAdapter.getProject(projectSlug)` directly.
      // Letting the resolver fall back to its own `FileStorageAdapter` over
      // the ambient Station home would silently answer from a different
      // project store than the caller handed us — the second-source-of-truth
      // defect this seam migration exists to remove, and it is reachable: the
      // parameter is an injection point.
      source: options.resolverOptions?.source ?? storageAdapter,
    },
  });
  if (outcome.available) return outcome.path;
  // The THROW IS PRESERVED. `storageAdapter.getProject(slug)` threw
  // `Project '<slug>' not found` for an unknown project and this function had
  // no catch, so the throw reached `scanKnowledgeDirectories`' caller.
  // Swallowing it now would turn "that project does not exist" into
  // "indexed: 0, skipped: 0" — a failure rendered as a successful empty scan,
  // which is precisely the honesty failure the delivery protocol §6 names. An
  // unreadable manifest joins it on the same fail-closed path (resolver
  // decision 7): there is nothing trustworthy to scan.
  if (outcome.state === 'error') throw new Error(outcome.reason);
  return null;
}

/**
 * What the person who ran the scan is told when Station will not start in the
 * folder. Fixed, and it names no path.
 */
export const SCAN_FOLDER_REFUSED_SENTENCE =
  "Station can't scan that folder: it is not inside the repository this knowledge namespace names. Nothing was scanned.";

/** A scan folder Station will not start in. */
export class KnowledgeScanFolderRefusedError extends Error {
  constructor() {
    super(SCAN_FOLDER_REFUSED_SENTENCE);
    this.name = 'KnowledgeScanFolderRefusedError';
  }
}

/**
 * The folder a namespace anchored to a named repo scans, established from the
 * checkout and not from the joined text: the real path of the checkout is
 * resolved first, the namespace's relative suffix is resolved under it, and the
 * result must still lie inside the checkout's real path. A link or junction in
 * the middle of the suffix would otherwise move the scan's root outside the
 * checkout while the last folder looked ordinary. The verified real path is what
 * the walk takes as its trusted root.
 *
 * `null` when the checkout or the folder is not there (nothing to scan). Any
 * other failure to resolve either, and a folder that leaves the checkout, is
 * refused with a fixed sentence.
 */
async function pinNamedRepoFolder(
  checkout: string,
  suffix: string,
): Promise<string | null> {
  const missing = (error: unknown) => {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR';
  };
  let checkoutReal: string;
  try {
    checkoutReal = await realpath(checkout);
  } catch (error) {
    if (missing(error)) return null;
    throw new KnowledgeScanFolderRefusedError();
  }
  let folderReal: string;
  try {
    // `.`/`./` name the repo root itself; `join` already collapses them.
    folderReal = await realpath(resolvePath(join(checkoutReal, suffix)));
  } catch (error) {
    if (missing(error)) return null;
    throw new KnowledgeScanFolderRefusedError();
  }
  if (!isInsideScanRoot(checkoutReal, folderReal)) {
    throw new KnowledgeScanFolderRefusedError();
  }
  return folderReal;
}

export function normalizeKnowledgeExtension(extension: string): string {
  return extension.startsWith('.') ? extension : `.${extension}`;
}

export function applyKnowledgeScanPatterns(
  files: string[],
  basePath: string,
  includePatterns?: string[],
  excludePatterns?: string[],
): string[] {
  if (!includePatterns?.length && !excludePatterns?.length) return files;

  return files.filter((filePath) => {
    // Patterns are written with `/`, whatever separator this host uses.
    const relativePath = relative(basePath, filePath).split(sep).join('/');
    if (
      includePatterns?.length &&
      !includePatterns.some((pattern) => globMatch(relativePath, pattern))
    ) {
      return false;
    }
    if (
      excludePatterns?.length &&
      excludePatterns.some((pattern) => globMatch(relativePath, pattern))
    ) {
      return false;
    }
    return true;
  });
}

/**
 * Reads at most `budget` entries of a directory, charging each as it is read
 * rather than listing the whole directory first, so a folder of millions of
 * names costs `budget` reads and no more. `truncated` says there was at least
 * one more. The batch is sorted by name, so a tree that fits the budget is
 * visited in the same order every time.
 *
 * The directory is held by the open handle and checked before any entry is
 * read: it must still be the directory the walk saw (not a link or junction put
 * in its place), and its real path must lie inside `root`. A directory that
 * fails either check, cannot be opened or cannot be read through returns
 * `null`: half a listing is not trusted.
 */
async function readBoundedEntries(
  path: string,
  budget: number,
  root: string,
  hooks: ScanReadHooks,
): Promise<{ entries: Dirent[]; truncated: boolean } | null> {
  let dir: Dir | undefined;
  try {
    const before = await lstat(path, { bigint: true });
    if (before.isSymbolicLink() || !before.isDirectory()) return null;
    await hooks.beforeOpenDirectory?.(path);
    dir = await opendir(path, { bufferSize: Math.min(256, budget + 1) });
    const [after, real] = await Promise.all([
      lstat(path, { bigint: true }),
      realpath(path),
    ]);
    if (
      after.isSymbolicLink() ||
      !after.isDirectory() ||
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      !isInsideScanRoot(root, real)
    ) {
      return null;
    }
    const entries: Dirent[] = [];
    let truncated = false;
    for await (const entry of dir) {
      if (entries.length >= budget) {
        truncated = true;
        break;
      }
      entries.push(entry);
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { entries, truncated };
  } catch (error) {
    logger.debug('Failed to read directory during knowledge scan', {
      path,
      error,
    });
    return null;
  } finally {
    await dir?.close().catch(() => undefined);
  }
}

/** Most files one directory scan hands to the indexer. */
const MAX_KNOWLEDGE_SCAN_FILES = 200;
/**
 * Most directory entries one scan looks at. A scan stops at its file cap, but
 * a tree of many folders and few matching files would otherwise be walked end
 * to end, so the walk is bounded by what it examines as well.
 */
const MAX_KNOWLEDGE_SCAN_ENTRIES = 20_000;
/** Largest `.gitignore` the scan reads, and most rules it keeps from one. */
const MAX_IGNORE_FILE_BYTES = 256 * 1024;
const MAX_IGNORE_RULES_PER_FILE = 2_000;

/** One `.gitignore` line, ready to test an entry's path against. */
interface IgnoreRule {
  negated: boolean;
  directoryOnly: boolean;
  matches(relativePath: string, name: string): boolean;
}

const GLOB_METACHARACTERS = /[*?[]/;

/** A rule whose syntax Station does not interpret. */
const UNSUPPORTED_IGNORE_RULE = Symbol('unsupported-ignore-rule');

/**
 * The `.gitignore` language Station honours: blank lines and `#` comments,
 * `!` to bring a path back, a trailing `/` for folders only, a leading or
 * inner `/` to anchor a pattern to the file's own folder, `*`, `?` and `**`,
 * and the escapes `\#`, `\!` and `\ ` (a literal `#`, `!` or space). Case
 * matters, unless `ignoreCase` says the checkout's Git matches without it.
 *
 * A rule that uses anything else (a character class such as `[abc]`, or any
 * other backslash escape) is `UNSUPPORTED_IGNORE_RULE`, not a literal name:
 * Station cannot tell what Git would leave out, so the caller leaves the whole
 * folder out rather than index a file the rule may have named.
 */
function parseIgnoreRule(
  rawLine: string,
  ignoreCase: boolean,
): IgnoreRule | null | typeof UNSUPPORTED_IGNORE_RULE {
  let line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
  // Trailing spaces are dropped unless escaped; leading ones are part of it.
  line = line.replace(/(?<!\\)\s+$/, '');
  if (line === '' || line.startsWith('#')) return null;
  let negated = false;
  if (line.startsWith('!')) {
    negated = true;
    line = line.slice(1);
  }
  let unescaped = '';
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]!;
    if (character === '[') return UNSUPPORTED_IGNORE_RULE;
    if (character !== '\\') {
      unescaped += character;
      continue;
    }
    const escaped = line[index + 1];
    if (escaped !== '#' && escaped !== '!' && escaped !== ' ') {
      return UNSUPPORTED_IGNORE_RULE;
    }
    unescaped += escaped;
    index += 1;
  }
  line = unescaped;
  const directoryOnly = line.endsWith('/');
  if (directoryOnly) line = line.slice(0, -1);
  if (line === '') return null;
  const anchored = line.includes('/');
  const body = line.startsWith('/') ? line.slice(1) : line;
  if (body === '') return null;

  // Where Git matches names without regard to case, the rule's text and the
  // path are both folded, so one comparison serves either mode.
  const fold = (text: string) => (ignoreCase ? text.toLowerCase() : text);
  if (!GLOB_METACHARACTERS.test(body)) {
    const literal = fold(body);
    return {
      negated,
      directoryOnly,
      matches: anchored
        ? (relativePath) => fold(relativePath) === literal
        : (_relativePath, name) => fold(name) === literal,
    };
  }
  // `*.log`, the commonest glob: a suffix of the entry's name.
  if (
    !anchored &&
    body.startsWith('*') &&
    !GLOB_METACHARACTERS.test(body.slice(1))
  ) {
    const suffix = fold(body.slice(1));
    return {
      negated,
      directoryOnly,
      matches: (_relativePath, name) => fold(name).endsWith(suffix),
    };
  }
  const glob = fold(anchored ? body : `**/${body}`);
  // `globMatch` reads a leading `!` as negation, which a rule has already
  // taken off. A glob that really starts with one cannot be matched here, and
  // a rule that matches nothing would index what Git leaves out.
  if (glob.startsWith('!')) return UNSUPPORTED_IGNORE_RULE;
  return {
    negated,
    directoryOnly,
    matches: (relativePath) => globMatch(fold(relativePath), glob),
  };
}

/**
 * The rules of the `.gitignore` in `directory`, or `null` when it has none.
 * `unreadable` says there is one that could not be trusted: a link, too large,
 * read through a path that left the scanned folder, unreadable for any reason
 * other than not existing, or using syntax Station does not interpret. The
 * caller leaves the folder out rather than index files the file may have meant
 * to exclude, or whose rules need a case decision Station cannot make (see
 * `decideIgnoreCase`). Only a file that is not there at all means "no rules".
 */
async function readIgnoreRules(
  directory: string,
  root: string,
  hooks: ScanReadHooks,
  decideIgnoreCase: (directory: string) => Promise<boolean | null>,
): Promise<{ rules: IgnoreRule[] } | { unreadable: true } | null> {
  const path = join(directory, '.gitignore');
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    logger.debug('Failed to look at a .gitignore during knowledge scan', {
      error,
    });
    return { unreadable: true };
  }
  if (!info.isFile() || info.size > BigInt(MAX_IGNORE_FILE_BYTES)) {
    return { unreadable: true };
  }
  const read = await readScanFile(
    path,
    info,
    root,
    MAX_IGNORE_FILE_BYTES,
    hooks,
  );
  if (read.status !== 'read') return { unreadable: true };
  const lines = read.bytes.toString('utf-8').split('\n');
  const parse = (ignoreCase: boolean): IgnoreRule[] | null => {
    const rules: IgnoreRule[] = [];
    for (const line of lines) {
      const rule = parseIgnoreRule(line, ignoreCase);
      if (rule === UNSUPPORTED_IGNORE_RULE) return null;
      if (!rule) continue;
      if (rules.length >= MAX_IGNORE_RULES_PER_FILE) return null;
      rules.push(rule);
    }
    return rules;
  };
  const sensitive = parse(false);
  if (!sensitive) return { unreadable: true };
  // A file with no rules needs no case decision.
  if (sensitive.length === 0) return { rules: sensitive };
  const ignoreCase = await decideIgnoreCase(directory);
  if (ignoreCase === null) return { unreadable: true };
  return { rules: ignoreCase ? (parse(true) ?? []) : sensitive };
}

/** Longest the scan waits for Git to say how the checkout treats case. */
const GIT_CONFIG_TIMEOUT_MS = 15_000;

/**
 * What `core.ignorecase` is for the folder: `true` or `false` as Git reports
 * it, `'unset'` when no config file sets it, `null` when Git could not be asked
 * (not installed, timed out, refused the folder).
 */
async function readGitIgnoreCase(
  directory: string,
): Promise<boolean | 'unset' | null> {
  try {
    const { stdout } = await execGit(
      ['config', '--type=bool', '--get', 'core.ignorecase'],
      { cwd: directory, timeout: GIT_CONFIG_TIMEOUT_MS, maxBuffer: 1024 },
    );
    const value = stdout.trim();
    if (value === 'true') return true;
    if (value === 'false') return false;
    return null;
  } catch (error) {
    // `git config --get` exits 1 for a key that no config file sets.
    if ((error as { code?: unknown }).code === 1) return 'unset';
    logger.debug('Failed to read core.ignorecase during knowledge scan', {
      error,
    });
    return null;
  }
}

/**
 * Whether `directory`'s file system treats a name's case as the same name,
 * found by asking for its own `.gitignore` in other case and seeing whether it
 * is that file. Nothing is written. `directory` holds a `.gitignore`; `null`
 * when that cannot be told.
 */
async function folderIgnoresCase(directory: string): Promise<boolean | null> {
  let own: BigIntStats;
  try {
    own = await lstat(join(directory, '.gitignore'), { bigint: true });
  } catch {
    return null;
  }
  try {
    const other = await lstat(join(directory, '.GITIGNORE'), { bigint: true });
    return own.dev === other.dev && own.ino === other.ino;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? false : null;
  }
}

/**
 * Whether `.gitignore` names and suffixes are matched without regard to case,
 * as Git matches them for `directory` (a folder holding a `.gitignore`): by its
 * Git config when that says (`core.ignorecase`, true or false), and otherwise
 * by whether the folder's file system tells `A.md` from `a.md`. `null` when
 * Station cannot tell which applies; the caller then leaves the folder out
 * rather than guess.
 *
 * When Git cannot be asked, a case-insensitive file system still settles it as
 * insensitive (leaving out more than Git would is the lesser harm); a
 * case-sensitive one does not, because the config may still say otherwise.
 */
async function detectIgnoreCase(directory: string): Promise<boolean | null> {
  const config = await readGitIgnoreCase(directory);
  if (typeof config === 'boolean') return config;
  const insensitiveFolder = await folderIgnoresCase(directory);
  if (config === null) return insensitiveFolder === true ? true : null;
  return insensitiveFolder;
}

/** The `.gitignore` files in force for a folder, outermost first. */
interface IgnoreLayer {
  directory: string;
  rules: IgnoreRule[];
}

/** Whether the layers leave `fullPath` out: the last rule that matches wins. */
function isIgnoredByLayers(
  layers: readonly IgnoreLayer[],
  fullPath: string,
  name: string,
  isDirectory: boolean,
): boolean {
  let ignored = false;
  for (const layer of layers) {
    const relativePath = relative(layer.directory, fullPath)
      .split(sep)
      .join('/');
    for (const rule of layer.rules) {
      if (rule.directoryOnly && !isDirectory) continue;
      if (rule.matches(relativePath, name)) ignored = !rule.negated;
    }
  }
  return ignored;
}

/** Deepest folder, counting the scanned folder as 0, the walk reads. */
const MAX_KNOWLEDGE_SCAN_DEPTH = 8;

/**
 * Walks `dirPath` for files to index: regular files with an allowed extension
 * that `accept` keeps, at most `maxFiles` of them.
 *
 * `accept` (the scan's include/exclude patterns) is applied WHILE walking, so
 * the cap counts files that will actually be indexed. Capping first and
 * filtering afterwards indexed nothing whenever the first `maxFiles`
 * extension matches happened to sit outside the included paths.
 *
 * Symbolic links, and on Windows junctions, are never followed, to a file or to
 * a directory. A link inside a project tree (a cloned repository can carry
 * one) may point anywhere on the host, and following it would index files from
 * outside the directory the operator asked to scan. The directory listing
 * reports each entry's own type without resolving it, and every directory is
 * checked again once it is open (`readBoundedEntries`), so a folder swapped for
 * a link after the walk saw it is not entered. The real path of the scanned
 * folder is resolved once, here, and every directory and every file read after
 * it must still lie inside that path. Each file the walk keeps is returned with
 * the identity its own directory entry had, for the read to hold it to.
 *
 * Left out, and counted in `ignored`: files and folders whose name starts with
 * a dot, the fixed list of build and dependency folders, and every path a
 * `.gitignore` inside the scanned folder covers. Only `.gitignore` files at or
 * below the scanned folder apply: Station does not read a parent repository's,
 * `.git/info/exclude` or a global ignore file. Entries are visited in name
 * order within each directory's bounded batch, so the files a capped scan
 * reaches are the same each time.
 *
 * `limited` says the walk stopped at a cap (files, entries read, or depth)
 * before it had seen everything. `unreadable` counts folders left out because
 * their `.gitignore` could not be trusted, and `tooDeep` folders left unread
 * because they sit below the depth cap.
 */
export async function collectKnowledgeFiles(
  dirPath: string,
  allowedExtensions: Set<string>,
  accept: (filePath: string) => boolean = () => true,
  maxFiles = MAX_KNOWLEDGE_SCAN_FILES,
  maxEntries = MAX_KNOWLEDGE_SCAN_ENTRIES,
  hooks: ScanReadHooks = {},
  signal?: AbortSignal,
): Promise<{
  files: string[];
  /** What each returned file was when the walk saw it. */
  identities: Map<string, ScanFileIdentity>;
  /** The real path of the scanned folder, which every read must stay inside. */
  root: string;
  ignored: number;
  unreadable: number;
  tooDeep: number;
  limited: boolean;
  /** A directory or file identity could not be read. */
  incomplete: boolean;
}> {
  const files: string[] = [];
  const identities = new Map<string, ScanFileIdentity>();
  let ignored = 0;
  let unreadable = 0;
  let tooDeep = 0;
  let examined = 0;
  let limited = false;
  let incomplete = false;
  let root: string;
  try {
    root = await realpath(dirPath);
  } catch (error) {
    logger.debug('Failed to resolve the scanned folder', { error });
    return {
      files,
      identities,
      root: dirPath,
      ignored,
      unreadable,
      tooDeep,
      limited,
      incomplete: true,
    };
  }
  // Asked once per scan, the first time a `.gitignore` has rules to apply, and
  // for the folder that holds it.
  let ignoreCase: Promise<boolean | null> | undefined;
  const decideIgnoreCase = (directory: string) =>
    (ignoreCase ??= hooks.decideIgnoreCase
      ? Promise.resolve(hooks.decideIgnoreCase(directory))
      : detectIgnoreCase(directory));
  const isWantedFile = (entry: Dirent): boolean =>
    entry.isFile() && allowedExtensions.has(extname(entry.name).toLowerCase());

  const walk = async (
    currentPath: string,
    depth: number,
    layers: readonly IgnoreLayer[],
  ): Promise<void> => {
    signal?.throwIfAborted();
    if (depth > MAX_KNOWLEDGE_SCAN_DEPTH) {
      tooDeep += 1;
      limited = true;
      return;
    }
    const listing = await readBoundedEntries(
      currentPath,
      Math.max(0, maxEntries - examined),
      root,
      hooks,
    );
    if (!listing) {
      incomplete = true;
      return;
    }
    examined += listing.entries.length;
    if (listing.truncated) limited = true;
    // Looked for by name, not found in the listing: a folder bigger than the
    // entry bound is only partly listed, and its rules must still apply.
    let inForce = layers;
    const read = await readIgnoreRules(
      currentPath,
      root,
      hooks,
      decideIgnoreCase,
    );
    if (read && 'unreadable' in read) {
      unreadable += 1;
      return;
    }
    if (read)
      inForce = [...layers, { directory: currentPath, rules: read.rules }];

    // Resolve a bounded run of sibling files together, then commit identities
    // in walk order. Failed lookups leave room for later candidates. Never
    // start checks beyond the remaining file budget or across a directory.
    const pending: string[] = [];
    async function flushFiles() {
      const batch = await Promise.all(pending.map(scanFileIdentity));
      signal?.throwIfAborted();
      for (const [index, identity] of batch.entries()) {
        if (identity) {
          files.push(pending[index]);
          identities.set(pending[index], identity);
        } else incomplete = true;
      }
      pending.length = 0;
    }

    for (const entry of listing.entries) {
      signal?.throwIfAborted();
      if (files.length >= maxFiles) {
        limited = true;
        return;
      }
      if (entry.isSymbolicLink()) continue;
      const fullPath = join(currentPath, entry.name);
      if (entry.isDirectory()) {
        if (
          entry.name.startsWith('.') ||
          SKIP_DIRS.has(entry.name) ||
          isIgnoredByLayers(inForce, fullPath, entry.name, true)
        ) {
          ignored += 1;
          continue;
        }
        if (pending.length) await flushFiles();
        await walk(fullPath, depth + 1, inForce);
        // Out of entries to read: nothing further down can be looked at.
        if (limited && examined >= maxEntries) return;
      } else if (isWantedFile(entry)) {
        if (
          entry.name.startsWith('.') ||
          isIgnoredByLayers(inForce, fullPath, entry.name, false)
        ) {
          ignored += 1;
        } else if (accept(fullPath)) {
          pending.push(fullPath);
          if (pending.length >= Math.min(16, maxFiles - files.length))
            await flushFiles();
        }
      }
    }
    if (pending.length) await flushFiles();
  };

  await walk(dirPath, 0, []);
  return {
    files,
    identities,
    root,
    ignored,
    unreadable,
    tooDeep,
    limited,
    incomplete,
  };
}

export { DEFAULT_EXTENSIONS };

/**
 * Longest scan pattern Station will evaluate. Real include/exclude globs are
 * tens of characters; this sits three orders of magnitude above them so no
 * genuine configuration reaches it.
 */
const MAX_GLOB_PATTERN_CHARACTERS = 1_024;

function globMatch(path: string, pattern: string): boolean {
  // Scan configuration is project-controlled. The former regex conversion
  // turned repeated `**` into adjacent `.*` groups, whose failing near-misses
  // have exponential backtracking. This NFA never backtracks and preserves
  // the advertised glob language: ?, !, **/ root matches, and Unicode
  // code-point paths.
  const patternCharacters = Array.from(pattern);

  // Removing the backtracking bounds the *shape* of the work, not its size:
  // the NFA still costs tokens x path length for every file scanned, so
  // `'**'.repeat(50_000)` buys ~100k live states per character. Station
  // refuses to evaluate a pattern this far outside the shape of real scan
  // configuration instead of spending that. The refusal is returned ahead of
  // the `!` negation deliberately — it is not a match decision, and an
  // unevaluated pattern must select nothing in either polarity rather than
  // selecting everything when negated.
  if (patternCharacters.length > MAX_GLOB_PATTERN_CHARACTERS) return false;

  const negated = patternCharacters[0] === '!';
  const source = negated ? patternCharacters.slice(1) : patternCharacters;
  const tokens: Array<'*' | '**' | '**/' | '?' | string> = [];
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === '*' && source[index + 1] === '*') {
      if (source[index + 2] === '/') {
        tokens.push('**/');
        index += 2;
      } else {
        tokens.push('**');
        index += 1;
      }
    } else {
      tokens.push(source[index]!);
    }
  }

  const addEmptyTransitions = (
    states: Uint8Array,
    directoryBoundary: boolean,
  ) => {
    for (let index = 0; index < tokens.length; index += 1) {
      if (
        states[index] &&
        (tokens[index] === '*' ||
          tokens[index] === '**' ||
          (tokens[index] === '**/' && directoryBoundary))
      ) {
        states[index + 1] = 1;
      }
    }
  };
  let states = new Uint8Array(tokens.length + 1);
  states[0] = 1;
  addEmptyTransitions(states, true);

  for (const character of path) {
    const next = new Uint8Array(tokens.length + 1);
    for (let index = 0; index < tokens.length; index += 1) {
      if (!states[index]) continue;
      const token = tokens[index];
      if (
        token === '**' ||
        // A globstar slash can consume any complete directory prefix, but it
        // may move to the following token only at a directory boundary.
        token === '**/' ||
        (token === '*' && character !== '/')
      ) {
        next[index] = 1;
      } else if (token === '?' && character !== '/') {
        next[index + 1] = 1;
      } else if (token === character) {
        next[index + 1] = 1;
      }
    }
    addEmptyTransitions(next, character === '/');
    states = next;
  }

  const matches = states[tokens.length] === 1;
  return negated ? !matches : matches;
}
