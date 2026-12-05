import { type Dirent, existsSync } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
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
import { createLogger } from '../../utils/logger.js';
import { expandTilde } from '../../utils/paths.js';
import {
  type ProjectWorkspacePathOptions,
  resolveProjectWorkspaceOutcome,
} from '../projects/project-workspace-path.js';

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
      // `.`/`./` name the repo root itself; `join` already collapses them, and
      // `resolve` keeps the result absolute for the caller's `existsSync`.
      return resolvePath(join(repoOutcome.path, repoRoot.path));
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

/** A directory's entries, or none when it cannot be read. */
async function readScanDirectory(path: string): Promise<Dirent[]> {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    logger.debug('Failed to read directory during knowledge scan', {
      path,
      error,
    });
    return [];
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

/**
 * The `.gitignore` language Station honours: blank lines and `#` comments,
 * `!` to bring a path back, a trailing `/` for folders only, a leading or
 * inner `/` to anchor a pattern to the file's own folder, and `*`, `?` and
 * `**`. Character classes (`[abc]`) and escapes other than a leading `\#` or
 * `\!` are not interpreted: such a pattern matches only itself, so it leaves
 * out less than git would, never more. Case matters.
 */
function parseIgnoreRule(rawLine: string): IgnoreRule | null {
  let line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
  // Trailing spaces are dropped unless escaped; leading ones are part of it.
  line = line.replace(/(?<!\\)\s+$/, '');
  if (line === '' || line.startsWith('#')) return null;
  let negated = false;
  if (line.startsWith('!')) {
    negated = true;
    line = line.slice(1);
  } else if (line.startsWith('\\#') || line.startsWith('\\!')) {
    line = line.slice(1);
  }
  const directoryOnly = line.endsWith('/');
  if (directoryOnly) line = line.slice(0, -1);
  if (line === '') return null;
  const anchored = line.includes('/');
  const body = line.startsWith('/') ? line.slice(1) : line;
  if (body === '') return null;

  if (!GLOB_METACHARACTERS.test(body)) {
    return {
      negated,
      directoryOnly,
      matches: anchored
        ? (relativePath) => relativePath === body
        : (_relativePath, name) => name === body,
    };
  }
  // `*.log`, the commonest glob: a suffix of the entry's name.
  if (
    !anchored &&
    body.startsWith('*') &&
    !GLOB_METACHARACTERS.test(body.slice(1))
  ) {
    const suffix = body.slice(1);
    return {
      negated,
      directoryOnly,
      matches: (_relativePath, name) => name.endsWith(suffix),
    };
  }
  const glob = anchored ? body : `**/${body}`;
  // `globMatch` reads a leading `!` as negation, which a rule has already
  // taken off; a path that really starts with one matches nothing here.
  if (glob.startsWith('!')) {
    return { negated, directoryOnly, matches: () => false };
  }
  return {
    negated,
    directoryOnly,
    matches: (relativePath) => globMatch(relativePath, glob),
  };
}

/**
 * The rules of the `.gitignore` in `directory`, or `null` when it has none.
 * `unreadable` says there is one that could not be trusted (a link, too large,
 * or unreadable): the caller leaves the folder out rather than index files
 * the file may have meant to exclude.
 */
async function readIgnoreRules(
  directory: string,
): Promise<{ rules: IgnoreRule[] } | { unreadable: true } | null> {
  const path = join(directory, '.gitignore');
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(path);
  } catch {
    return null;
  }
  if (!info.isFile() || info.size > MAX_IGNORE_FILE_BYTES) {
    return { unreadable: true };
  }
  try {
    const rules: IgnoreRule[] = [];
    for (const line of (await readFile(path, 'utf-8')).split('\n')) {
      const rule = parseIgnoreRule(line);
      if (!rule) continue;
      if (rules.length >= MAX_IGNORE_RULES_PER_FILE)
        return { unreadable: true };
      rules.push(rule);
    }
    return { rules };
  } catch (error) {
    logger.debug('Failed to read a .gitignore during knowledge scan', {
      error,
    });
    return { unreadable: true };
  }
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

/**
 * Walks `dirPath` for files to index: regular files with an allowed extension
 * that `accept` keeps, at most `maxFiles` of them.
 *
 * `accept` (the scan's include/exclude patterns) is applied WHILE walking, so
 * the cap counts files that will actually be indexed. Capping first and
 * filtering afterwards indexed nothing whenever the first `maxFiles`
 * extension matches happened to sit outside the included paths.
 *
 * Symbolic links are never followed, to a file or to a directory. A link
 * inside a project tree (a cloned repository can carry one) may point
 * anywhere on the host, and following it would index files from outside the
 * directory the operator asked to scan. `readdir` reports the entry's own
 * type without resolving it, so nothing is read through a link. This matches
 * the project file tree, which skips links for the same reason.
 *
 * Left out, and counted in `ignored`: folders whose name starts with a dot,
 * the fixed list of build and dependency folders, and every path a
 * `.gitignore` inside the scanned folder covers. Only `.gitignore` files at or
 * below the scanned folder apply: Station does not read a parent repository's,
 * `.git/info/exclude` or a global ignore file. Entries are visited in name
 * order, so the files a capped scan reaches are the same each time.
 *
 * `limited` says the walk stopped at a cap (files, or entries examined)
 * before it had seen everything. `unreadable` counts folders left out because
 * their `.gitignore` could not be trusted.
 */
export async function collectKnowledgeFiles(
  dirPath: string,
  allowedExtensions: Set<string>,
  accept: (filePath: string) => boolean = () => true,
  maxFiles = MAX_KNOWLEDGE_SCAN_FILES,
  maxEntries = MAX_KNOWLEDGE_SCAN_ENTRIES,
): Promise<{
  files: string[];
  ignored: number;
  unreadable: number;
  limited: boolean;
}> {
  const files: string[] = [];
  let ignored = 0;
  let unreadable = 0;
  let examined = 0;
  let limited = false;
  const isWantedFile = (entry: Dirent): boolean =>
    entry.isFile() && allowedExtensions.has(extname(entry.name).toLowerCase());

  const walk = async (
    currentPath: string,
    depth: number,
    layers: readonly IgnoreLayer[],
  ): Promise<void> => {
    if (depth > 8) return;
    const entries = (await readScanDirectory(currentPath)).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    let inForce = layers;
    if (entries.some((entry) => entry.name === '.gitignore')) {
      const read = await readIgnoreRules(currentPath);
      if (read && 'unreadable' in read) {
        unreadable += 1;
        return;
      }
      if (read)
        inForce = [...layers, { directory: currentPath, rules: read.rules }];
    }

    for (const entry of entries) {
      if (files.length >= maxFiles || examined >= maxEntries) {
        limited = true;
        return;
      }
      examined += 1;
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
        await walk(fullPath, depth + 1, inForce);
        if (limited) return;
      } else if (isWantedFile(entry)) {
        if (isIgnoredByLayers(inForce, fullPath, entry.name, false)) {
          ignored += 1;
        } else if (accept(fullPath)) {
          files.push(fullPath);
        }
      }
    }
  };

  await walk(dirPath, 0, []);
  return { files, ignored, unreadable, limited };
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
