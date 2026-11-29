/** Words a folder or repository name writes in capitals. */
const ACRONYM_SEGMENTS = new Set([
  'api',
  'cli',
  'sdk',
  'ui',
  'ux',
  'ai',
  'ml',
  'db',
  'sql',
  'css',
  'html',
  'http',
  'json',
  'url',
  'id',
  'aws',
]);

function titleCaseSegment(segment: string): string {
  if (!segment) return segment;
  // A segment that already has a capital is how its author spelled it.
  if (/[A-Z]/.test(segment)) return segment;
  if (ACRONYM_SEGMENTS.has(segment)) return segment.toUpperCase();
  return segment.charAt(0).toUpperCase() + segment.slice(1);
}

export function normalizeWorkingDirectory(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === '/' || trimmed === '~' || trimmed === '\\') {
    return trimmed;
  }
  // A drive root with its separator (`D:\`, `D:/`) is already a root;
  // stripping separators would corrupt it into the drive-RELATIVE `D:`.
  if (/^[A-Za-z]:[\\/]+$/.test(trimmed)) return trimmed;
  return trimmed.replace(/[\\/]+$/, '');
}

/**
 * Whether a typed working directory has enough shape to ask the server about
 * it: an absolute POSIX path, a `~/`-rooted path, or a Windows drive path,
 * with at least one segment past the root.
 *
 * This is a question about the STRING and nothing more. It never claims the
 * folder exists, is readable, or is a repository — only the server answers
 * those, and the New Project form treats a refusal from it as the verdict.
 * Its whole job is to keep a half-typed path (`/Us`, `~`, `code/`) from
 * becoming a request.
 */
export function looksLikeWorkspacePath(value: string): boolean {
  const normalized = normalizeWorkingDirectory(value);
  const root = /^(\/|~\/|[A-Za-z]:[\\/])/.exec(normalized);
  if (!root) return false;
  return (
    normalized.slice(root[0].length).split(/[\\/]/).filter(Boolean).length > 0
  );
}

/**
 * The slug a New Project submission will actually POST. Exported so the
 * modal's pre-POST duplicate check (4-HOME-007) tests the same string the
 * request carries — a check against a differently-derived slug would clear a
 * name the server then refuses.
 */
export function deriveProjectSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export function getWorkingDirectoryLeaf(value: string): string {
  const normalized = normalizeWorkingDirectory(value);
  if (!normalized || normalized === '/' || normalized === '~') {
    return '';
  }

  const pathWithoutHome = normalized.startsWith('~/')
    ? normalized.slice(2)
    : normalized;
  // A drive root has no leaf — `D:\` must not infer a project named "D".
  if (/^[A-Za-z]:[\\/]*$/.test(pathWithoutHome)) {
    return '';
  }
  // Both separators: a Windows path's leaf is after the last `\` just as a
  // POSIX path's is after the last `/` — splitting on `/` alone would treat
  // `C:\Users\me\myproject` as one segment and name the project after
  // the entire path.
  const parts = pathWithoutHome.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? '';
}

export function inferProjectNameFromPath(value: string): string {
  const leaf = getWorkingDirectoryLeaf(value);
  if (!leaf) return '';

  return leaf
    .split(/[-_.\s]+/g)
    .filter(Boolean)
    .map(titleCaseSegment)
    .join(' ');
}

/**
 * Whether a typed clone source has the shape Station accepts, so a typo is
 * caught before any request. This mirrors the three forms the server's own
 * check admits (an `https://` or `ssh://` URL with a host and a repository
 * path, an scp-style `user@host:owner/repo`, an absolute path to a local
 * mirror) and nothing more: a source that passes can still be refused by the
 * server or fail to clone, and the form shows that reason when it does.
 */
export function looksLikeGitUrl(value: string): boolean {
  const source = value.trim();
  if (!source) return false;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters never belong in a repository source.
  if (/[\u0000-\u001f\u007f]/.test(source)) return false;
  if (/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(source)) return true;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
    let url: URL;
    try {
      url = new URL(source);
    } catch {
      return false;
    }
    if (!['https:', 'ssh:'].includes(url.protocol)) return false;
    if (url.password || url.search || url.hash) return false;
    if (url.protocol === 'https:' && url.username) return false;
    return Boolean(url.hostname) && url.pathname !== '/' && url.pathname !== '';
  }
  return /^(?:[a-zA-Z0-9._-]+@)?[a-zA-Z0-9.-]+:[a-zA-Z0-9._/-]+$/.test(source);
}

/** The repository's own name in a clone source (`notes-api` for `…/notes-api.git`). */
export function repositoryNameFromUrl(value: string): string {
  const leaf = value
    .trim()
    .replace(/[\\/]+$/, '')
    .split(/[/:\\]/)
    .filter(Boolean)
    .pop();
  return leaf ? leaf.replace(/\.git$/i, '') : '';
}

/** The project name a clone source suggests, spelled like a folder's. */
export function inferProjectNameFromRepositoryUrl(value: string): string {
  return inferProjectNameFromPath(repositoryNameFromUrl(value));
}
