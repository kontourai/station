import type { Dirent } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { execGit } from '../../utils/git-exec.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger({ name: 'file-mention-index' });

/**
 * Per-workspace path index for composer `@` file mentions (#6603).
 *
 * The previous lookup walked the workspace on every keystroke (readdir plus
 * lstat, realpath and stat per entry) and stopped after 5,000 entries, so a
 * file the depth-first walk reached later was never offered. This lists the
 * workspace once, keeps the relative paths in memory and ranks them per
 * query. The caller (`FileTreeService.searchFiles`) still verifies every
 * returned candidate on disk (no symlink, realpath inside the workspace),
 * so the index only decides what to look at, never what is disclosed.
 *
 * Listing: `git ls-files -co --exclude-standard` (tracked plus untracked,
 * honoring `.gitignore`, `.git/info/exclude` and `core.excludesFile`) through
 * the hardened git helper. Outside a work tree, or when git fails, an
 * ignore-aware walk reads `.gitignore` files on the way down and skips the
 * usual build and dependency folders.
 *
 * Freshness: there is no filesystem watcher. A recursive watcher on Linux
 * costs one inotify watch per directory, which a large monorepo exhausts,
 * for a lookup that only runs while someone types `@`. Instead an index is
 * fresh for `freshMs`; a query after that starts a rebuild and waits up to
 * `refreshWaitMs` for it, answering from the previous index if the rebuild
 * is slower. `invalidate` drops an index immediately; the service calls it
 * after its own mutations, and a candidate that fails on-disk verification
 * marks the index stale. An index nobody queried for `idleMs` is evicted, and
 * the total number of indexed paths across workspaces is capped.
 */

export interface IndexedPath {
  /** Workspace-relative path with `/` separators. */
  readonly path: string;
  /** `path` lowercased (the same string when already lowercase). */
  readonly lower: string;
  /** Index of the first basename character in `path`. */
  readonly nameStart: number;
  readonly type: 'file' | 'directory';
  /** Number of `/` in `path`, for the empty-query order. */
  readonly depth: number;
}

export interface FileMentionIndexOptions {
  now?: () => number;
  /** How long an index answers without a rebuild. */
  freshMs?: number;
  /** How long a stale query waits for its rebuild before using the old index. */
  refreshWaitMs?: number;
  /** An index not queried for this long is evicted. */
  idleMs?: number;
  /** Paths (files and folders) kept for one workspace. */
  maxEntriesPerWorkspace?: number;
  /** Paths kept across all workspaces; least recently used go first. */
  maxTotalEntries?: number;
  /** Replaceable listing, for tests. Returns `null` when not a git work tree. */
  listGitFiles?: (root: string) => Promise<string[] | null>;
}

interface WorkspaceIndex {
  root: string;
  entries: IndexedPath[];
  truncated: boolean;
  builtAt: number;
  lastUsed: number;
  stale: boolean;
}

export interface FileMentionQueryResult {
  /** Ranked best-first, at most `limit` long. */
  candidates: IndexedPath[];
  /** Total paths that matched the query, which may exceed `candidates`. */
  matched: number;
  /** The listing hit its cap, so some workspace paths are not indexed. */
  truncated: boolean;
}

const DEFAULT_FRESH_MS = 10_000;
const DEFAULT_REFRESH_WAIT_MS = 250;
const DEFAULT_IDLE_MS = 5 * 60_000;
const DEFAULT_MAX_ENTRIES_PER_WORKSPACE = 100_000;
const DEFAULT_MAX_TOTAL_ENTRIES = 250_000;
const GIT_LIST_TIMEOUT_MS = 15_000;
const GIT_LIST_MAX_BUFFER = 64 * 1024 * 1024;
const WALK_MAX_DEPTH = 24;

/** Folders the walk fallback never enters, ignore file or not. */
export const WALK_SKIP_DIRS: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.cache',
  '__pycache__',
]);

export class FileMentionIndex {
  private readonly indexes = new Map<string, WorkspaceIndex>();
  private readonly building = new Map<string, Promise<WorkspaceIndex>>();
  private readonly now: () => number;
  private readonly freshMs: number;
  private readonly refreshWaitMs: number;
  private readonly idleMs: number;
  private readonly maxEntriesPerWorkspace: number;
  private readonly maxTotalEntries: number;
  private readonly listGitFiles: (root: string) => Promise<string[] | null>;
  private sweepTimer: ReturnType<typeof setInterval> | undefined;

  constructor(options: FileMentionIndexOptions = {}) {
    this.now = options.now ?? Date.now;
    this.freshMs = options.freshMs ?? DEFAULT_FRESH_MS;
    this.refreshWaitMs = options.refreshWaitMs ?? DEFAULT_REFRESH_WAIT_MS;
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
    this.maxEntriesPerWorkspace =
      options.maxEntriesPerWorkspace ?? DEFAULT_MAX_ENTRIES_PER_WORKSPACE;
    this.maxTotalEntries = options.maxTotalEntries ?? DEFAULT_MAX_TOTAL_ENTRIES;
    this.listGitFiles = options.listGitFiles ?? listGitWorkspaceFiles;
  }

  /**
   * Rank the paths under `root` (an already realpath-resolved workspace
   * folder) for `query`.
   */
  async query(
    root: string,
    query: string,
    limit: number,
    match: PathMatch = 'mention',
  ): Promise<FileMentionQueryResult> {
    const index = await this.current(root);
    index.lastUsed = this.now();
    // Keep the map in least-recently-used order for the total cap.
    if (this.indexes.get(root) === index) {
      this.indexes.delete(root);
      this.indexes.set(root, index);
    }
    this.sweep();
    const ranked = rankIndexedPaths(index.entries, query, limit, match);
    return { ...ranked, truncated: index.truncated };
  }

  /**
   * Drop every index that `path` (absolute) could change: indexes rooted at
   * or above it, and indexes rooted inside it (a deleted or renamed folder).
   */
  invalidate(path: string): void {
    for (const [root, index] of this.indexes) {
      if (isWithinOrEqual(root, path) || isWithinOrEqual(path, root)) {
        this.indexes.delete(root);
        index.stale = true;
      }
    }
    // A build already under way may have listed before the change.
    for (const root of this.building.keys())
      if (isWithinOrEqual(root, path) || isWithinOrEqual(path, root))
        this.building.delete(root);
    this.stopSweepWhenEmpty();
  }

  /** Mark `root`'s index stale so the next query rebuilds it. */
  markStale(root: string): void {
    const index = this.indexes.get(root);
    if (index) index.stale = true;
  }

  /** Indexed workspace roots, least recently used first. */
  roots(): string[] {
    return [...this.indexes.keys()];
  }

  dispose(): void {
    this.indexes.clear();
    this.building.clear();
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
  }

  private async current(root: string): Promise<WorkspaceIndex> {
    const existing = this.indexes.get(root);
    if (!existing) return this.build(root);
    const age = this.now() - existing.builtAt;
    if (!existing.stale && age < this.freshMs) return existing;
    const refresh = this.build(root);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = await Promise.race([
      refresh.then(
        (next) => next,
        () => existing,
      ),
      new Promise<WorkspaceIndex>((resolveWait) => {
        timer = setTimeout(() => resolveWait(existing), this.refreshWaitMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    return waited;
  }

  private build(root: string): Promise<WorkspaceIndex> {
    const pending = this.building.get(root);
    if (pending) return pending;
    // Set below, before the first await inside can resume.
    let promise: Promise<WorkspaceIndex> | undefined;
    promise = (async () => {
      const listed = await listWorkspacePaths(
        root,
        this.maxEntriesPerWorkspace,
        this.listGitFiles,
      );
      const time = this.now();
      const index: WorkspaceIndex = {
        root,
        entries: listed.entries,
        truncated: listed.truncated,
        builtAt: time,
        lastUsed: time,
        stale: false,
      };
      // An invalidation while listing drops this result: it may predate the
      // change. The waiting query still gets it; the next one rebuilds.
      if (this.building.get(root) === promise) {
        this.indexes.delete(root);
        this.indexes.set(root, index);
        this.enforceTotalCap(root);
        this.startSweep();
      } else {
        index.stale = true;
      }
      return index;
    })().finally(() => {
      if (this.building.get(root) === promise) this.building.delete(root);
    });
    this.building.set(root, promise);
    return promise;
  }

  private enforceTotalCap(keep: string): void {
    let total = 0;
    for (const index of this.indexes.values()) total += index.entries.length;
    for (const [root, index] of this.indexes) {
      if (total <= this.maxTotalEntries) break;
      if (root === keep) continue;
      this.indexes.delete(root);
      total -= index.entries.length;
    }
  }

  private sweep(): void {
    const cutoff = this.now() - this.idleMs;
    for (const [root, index] of this.indexes)
      if (index.lastUsed < cutoff) this.indexes.delete(root);
    this.stopSweepWhenEmpty();
  }

  private startSweep(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(
      () => this.sweep(),
      Math.max(1_000, Math.floor(this.idleMs / 2)),
    );
    this.sweepTimer.unref?.();
  }

  private stopSweepWhenEmpty(): void {
    if (this.indexes.size > 0 || !this.sweepTimer) return;
    clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
  }
}

function isWithinOrEqual(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

// ── Listing ────────────────────────────────────────────────────────────────

async function listWorkspacePaths(
  root: string,
  maxEntries: number,
  listGit: (root: string) => Promise<string[] | null>,
): Promise<{ entries: IndexedPath[]; truncated: boolean }> {
  let files: string[] | null = null;
  try {
    files = await listGit(root);
  } catch (error) {
    logger.debug('git listing failed; walking the workspace instead', {
      root,
      error,
    });
  }
  // An empty git answer can mean the folder is itself ignored by an
  // enclosing repository; the walk still finds what is on disk.
  if (files && files.length > 0) return indexFromFiles(files, maxEntries);
  return walkWorkspace(root, maxEntries);
}

/** `git ls-files -z -co --exclude-standard` in `root`, or `null` outside git. */
export async function listGitWorkspaceFiles(
  root: string,
): Promise<string[] | null> {
  let stdout: string;
  try {
    ({ stdout } = await execGit(
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      {
        cwd: root,
        timeout: GIT_LIST_TIMEOUT_MS,
        maxBuffer: GIT_LIST_MAX_BUFFER,
        windowsHide: true,
      },
    ));
  } catch (error) {
    logger.debug('git ls-files unavailable', { root, error });
    return null;
  }
  return stdout.split('\0').filter(Boolean);
}

/**
 * Build entries from file paths, adding every ancestor folder. A path git
 * reports with a trailing `/` (an untracked nested repository) is a folder.
 */
export function indexFromFiles(
  files: readonly string[],
  maxEntries: number,
): { entries: IndexedPath[]; truncated: boolean } {
  const seen = new Set<string>();
  const entries: IndexedPath[] = [];
  let truncated = false;
  const add = (path: string, type: IndexedPath['type']): boolean => {
    if (seen.has(path)) return true;
    if (entries.length >= maxEntries) {
      truncated = true;
      return false;
    }
    seen.add(path);
    entries.push(indexedPath(path, type));
    return true;
  };
  outer: for (const raw of files) {
    const normalized = raw.replaceAll('\\', '/');
    const isDir = normalized.endsWith('/');
    const path = isDir ? normalized.replace(/\/+$/, '') : normalized;
    if (!path || path.startsWith('../') || path.startsWith('/')) continue;
    let slash = path.indexOf('/');
    while (slash !== -1) {
      if (!add(path.slice(0, slash), 'directory')) break outer;
      slash = path.indexOf('/', slash + 1);
    }
    if (!add(path, isDir ? 'directory' : 'file')) break;
  }
  return { entries, truncated };
}

function indexedPath(path: string, type: IndexedPath['type']): IndexedPath {
  const lower = path.toLowerCase();
  let depth = 0;
  for (let i = 0; i < path.length; i += 1) if (path[i] === '/') depth += 1;
  return {
    path,
    lower: lower === path ? path : lower,
    nameStart: path.lastIndexOf('/') + 1,
    type,
    depth,
  };
}

/**
 * Breadth-first walk that applies `.gitignore` files found on the way down,
 * never follows a symlink and never enters `WALK_SKIP_DIRS`.
 */
async function walkWorkspace(
  root: string,
  maxEntries: number,
): Promise<{ entries: IndexedPath[]; truncated: boolean }> {
  const entries: IndexedPath[] = [];
  let truncated = false;
  let queue: { rel: string; rules: readonly IgnoreRule[]; depth: number }[] = [
    { rel: '', rules: [], depth: 0 },
  ];
  while (queue.length > 0) {
    const next: typeof queue = [];
    for (const folder of queue) {
      const abs = folder.rel ? join(root, folder.rel) : root;
      let names: Dirent[];
      try {
        names = await readdir(abs, { withFileTypes: true });
      } catch (error) {
        logger.debug('Skipping unreadable folder', { path: abs, error });
        continue;
      }
      names.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      const rules = names.some((d) => d.name === '.gitignore' && d.isFile())
        ? [
            ...folder.rules,
            ...(await readIgnoreRules(join(abs, '.gitignore'), folder.rel)),
          ]
        : folder.rules;
      for (const dirent of names) {
        let isDir = dirent.isDirectory();
        let isFile = dirent.isFile();
        if (dirent.isSymbolicLink()) continue;
        if (!isDir && !isFile) {
          try {
            const stat = await lstat(join(abs, dirent.name));
            if (stat.isSymbolicLink()) continue;
            isDir = stat.isDirectory();
            isFile = stat.isFile();
          } catch {
            continue;
          }
          if (!isDir && !isFile) continue;
        }
        if (isDir && WALK_SKIP_DIRS.has(dirent.name)) continue;
        const rel = folder.rel ? `${folder.rel}/${dirent.name}` : dirent.name;
        if (isIgnored(rules, rel, isDir)) continue;
        if (entries.length >= maxEntries) {
          truncated = true;
          return { entries, truncated };
        }
        entries.push(indexedPath(rel, isDir ? 'directory' : 'file'));
        if (isDir) {
          if (folder.depth + 1 < WALK_MAX_DEPTH)
            next.push({ rel, rules, depth: folder.depth + 1 });
          else truncated = true;
        }
      }
    }
    queue = next;
  }
  return { entries, truncated };
}

// ── .gitignore subset ──────────────────────────────────────────────────────

export interface IgnoreRule {
  /** Folder (workspace-relative, `/`-separated) holding the ignore file. */
  readonly base: string;
  readonly negate: boolean;
  readonly dirOnly: boolean;
  readonly pattern: RegExp;
}

async function readIgnoreRules(
  file: string,
  base: string,
): Promise<IgnoreRule[]> {
  try {
    return parseIgnoreRules(await readFile(file, 'utf8'), base);
  } catch (error) {
    logger.debug('Unreadable ignore file', { file, error });
    return [];
  }
}

/**
 * The common `.gitignore` forms: comments, `!` negation, a trailing `/` for
 * folders only, anchoring by a leading or inner `/`, and `*`, `?`, `**` and
 * `[…]` globs. Enough to keep dependency and build output out of the walk;
 * inside a git work tree git itself applies the full rules.
 */
export function parseIgnoreRules(text: string, base: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.replace(/(?<!\\)\s+$/, '');
    if (!line || line.startsWith('#')) continue;
    let negate = false;
    if (line.startsWith('!')) {
      negate = true;
      line = line.slice(1);
    } else if (line.startsWith('\\!') || line.startsWith('\\#')) {
      line = line.slice(1);
    }
    let dirOnly = false;
    if (line.endsWith('/')) {
      dirOnly = true;
      line = line.replace(/\/+$/, '');
    }
    if (!line) continue;
    const anchored = line.includes('/');
    if (line.startsWith('/')) line = line.slice(1);
    const body = globToRegExp(line);
    rules.push({
      base,
      negate,
      dirOnly,
      pattern: new RegExp(anchored ? `^${body}$` : `^(?:.*/)?${body}$`),
    });
  }
  return rules;
}

function globToRegExp(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i];
    if (char === '*') {
      if (glob[i + 1] === '*') {
        const atStart = i === 0 || glob[i - 1] === '/';
        const atEnd = i + 2 === glob.length || glob[i + 2] === '/';
        if (atStart && atEnd) {
          if (i + 2 === glob.length) out += '.*';
          else {
            out += '(?:.*/)?';
            i += 1; // skip the following '/'
          }
          i += 1;
          continue;
        }
      }
      out += '[^/]*';
    } else if (char === '?') {
      out += '[^/]';
    } else if (char === '[') {
      const close = glob.indexOf(']', i + 2);
      if (close === -1) out += '\\[';
      else {
        let cls = glob.slice(i + 1, close).replaceAll('\\', '\\\\');
        if (cls.startsWith('!')) cls = `^${cls.slice(1)}`;
        out += `[${cls}]`;
        i = close;
      }
    } else if (char === '\\' && i + 1 < glob.length) {
      i += 1;
      out += escapeRegExp(glob[i] ?? '');
    } else {
      out += escapeRegExp(char ?? '');
    }
  }
  return out;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** Last matching rule wins, as in git. */
export function isIgnored(
  rules: readonly IgnoreRule[],
  rel: string,
  isDir: boolean,
): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    let local = rel;
    if (rule.base) {
      if (!rel.startsWith(`${rule.base}/`)) continue;
      local = rel.slice(rule.base.length + 1);
    }
    if (rule.pattern.test(local)) ignored = !rule.negate;
  }
  return ignored;
}

// ── Ranking ────────────────────────────────────────────────────────────────

/**
 * Match tiers, best first. Within a tier, a match inside the basename beats
 * one only in a folder name, then an earlier/tighter match, then a shorter
 * path, then plain code-unit order, so equal queries always rank the same.
 */
const MatchTier = {
  Exact: 0,
  Prefix: 1,
  Boundary: 2,
  Contains: 3,
  Fuzzy: 4,
} as const;

interface Scored {
  entry: IndexedPath;
  tier: number;
  /** 0 when the match lies in the basename, 1 otherwise. */
  inName: number;
  /** Position or span: lower is better. */
  detail: number;
}

const BOUNDARY_CHARS = new Set(['/', '.', '-', '_', ' ']);

function isBoundary(entry: IndexedPath, at: number): boolean {
  if (at === 0) return true;
  const previous = entry.path[at - 1] ?? '';
  if (BOUNDARY_CHARS.has(previous)) return true;
  const current = entry.path[at] ?? '';
  // camelCase: a capital after a lowercase letter.
  return (
    current !== current.toLowerCase() && previous === previous.toLowerCase()
  );
}

/** Normalize a typed mention query: `\` to `/`, no leading `./` or `/`. */
function normalizeMentionQuery(query: string): string {
  return query
    .replaceAll('\\', '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '')
    .toLowerCase();
}

/**
 * How a query picks paths. `mention` forgives: scattered letters match too.
 * `name` is a list's filter: the name holds the query as typed, or the path
 * does once the query names a folder with a `/`.
 */
export type PathMatch = 'mention' | 'name';

function nameHolds({ lower, nameStart }: IndexedPath, q: string): boolean {
  return lower.indexOf(q, q.includes('/') ? 0 : nameStart) !== -1;
}

function score(entry: IndexedPath, q: string): Scored | undefined {
  const { lower, nameStart } = entry;
  const name = nameStart === 0 ? lower : lower.slice(nameStart);
  if (name === q || lower === q)
    return { entry, tier: MatchTier.Exact, inName: 0, detail: 0 };
  if (name.startsWith(q))
    return { entry, tier: MatchTier.Prefix, inName: 0, detail: 0 };
  if (lower.startsWith(q))
    return { entry, tier: MatchTier.Prefix, inName: 1, detail: 0 };
  const first = lower.indexOf(q);
  if (first !== -1) {
    // Prefer the best occurrence: a boundary in the basename, then any
    // boundary, then the basename, then the first occurrence.
    let best: Scored | undefined;
    for (let at = first; at !== -1; at = lower.indexOf(q, at + 1)) {
      const candidate: Scored = {
        entry,
        tier: isBoundary(entry, at) ? MatchTier.Boundary : MatchTier.Contains,
        inName: at >= nameStart ? 0 : 1,
        detail: at,
      };
      if (!best || compareScore(candidate, best) < 0) best = candidate;
    }
    return best;
  }
  // Fuzzy subsequence: the tightest window that holds the query in order,
  // preferring one that starts inside the basename.
  let best: Scored | undefined;
  for (
    let start = lower.indexOf(q[0] ?? '');
    start !== -1;
    start = lower.indexOf(q[0] ?? '', start + 1)
  ) {
    let qi = 1;
    let at = start;
    while (qi < q.length) {
      at = lower.indexOf(q[qi] ?? '', at + 1);
      if (at === -1) break;
      qi += 1;
    }
    if (qi < q.length) break; // no later start can match either
    const candidate: Scored = {
      entry,
      tier: MatchTier.Fuzzy,
      inName: start >= nameStart ? 0 : 1,
      detail: at - start,
    };
    if (!best || compareScore(candidate, best) < 0) best = candidate;
  }
  return best;
}

function compareScore(a: Scored, b: Scored): number {
  return (
    a.tier - b.tier ||
    a.inName - b.inName ||
    a.detail - b.detail ||
    a.entry.path.length - b.entry.path.length ||
    (a.entry.path < b.entry.path ? -1 : a.entry.path > b.entry.path ? 1 : 0)
  );
}

function compareEmpty(a: IndexedPath, b: IndexedPath): number {
  return (
    a.depth - b.depth ||
    (a.type === b.type ? 0 : a.type === 'directory' ? -1 : 1) ||
    (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  );
}

/**
 * The best `limit` entries for `query`, without sorting every match: a
 * bounded insertion keeps the cost near linear in the index size.
 */
export function rankIndexedPaths(
  entries: readonly IndexedPath[],
  query: string,
  limit: number,
  match: PathMatch = 'mention',
): { candidates: IndexedPath[]; matched: number } {
  const bound = Math.max(0, Math.floor(limit));
  const q = normalizeMentionQuery(query);
  if (!q) {
    const top: IndexedPath[] = [];
    for (const entry of entries) insertBounded(top, entry, bound, compareEmpty);
    return { candidates: top, matched: entries.length };
  }
  const top: Scored[] = [];
  let matched = 0;
  for (const entry of entries) {
    if (match === 'name' && !nameHolds(entry, q)) continue;
    const scored = score(entry, q);
    if (!scored) continue;
    matched += 1;
    insertBounded(top, scored, bound, compareScore);
  }
  return { candidates: top.map((scored) => scored.entry), matched };
}

function insertBounded<T>(
  top: T[],
  item: T,
  bound: number,
  compare: (a: T, b: T) => number,
): void {
  if (bound === 0) return;
  if (top.length === bound) {
    const worst = top[top.length - 1] as T;
    if (compare(item, worst) >= 0) return;
    top.pop();
  }
  let lo = 0;
  let hi = top.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (compare(top[mid] as T, item) <= 0) lo = mid + 1;
    else hi = mid;
  }
  top.splice(lo, 0, item);
}
