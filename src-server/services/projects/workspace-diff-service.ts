import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type Stats,
} from 'node:fs';
import { devNull } from 'node:os';
import { join } from 'node:path';
import { execGit } from '../../utils/git-exec.js';
import { fromPatch, type GitName, NAMES, textOf } from './git-names.js';
import type { ReadRepository } from './git-read-repository.js';
import type { WorkspaceFilePreviewFsPort } from './workspace-file-preview-service.js';

const MAX_FILES = 128;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_CONTENT_BYTES = 2 * 1024 * 1024;
const MAX_PATCH_BYTES = 4 * 1024 * 1024;
/** Names only: as many as the list of files to commit may hold. */
const MAX_NAMES_BYTES = 16 * 1024 * 1024;
const DEADLINE_MS = 30_000;
/** Of it, for naming what the first part left no time to draw. */
const SPARE_MS = 5_000;

const filesystem: WorkspaceFilePreviewFsPort = {
  noFollow: constants.O_NOFOLLOW,
  realpath: realpathSync,
  lstat: lstatSync,
  open: openSync,
  fstat: fstatSync,
  read: readSync,
  close: closeSync,
};

/** Why one file is not drawn. */
export type UndrawnReason =
  | 'secret'
  | 'link'
  /** By itself, or together with what is drawn already. */
  | 'large'
  | 'full'
  /** Station may not open it. */
  | 'closed'
  /** Its name is no text. */
  | 'name'
  /** Staged, but in the folder it is as in the last commit. */
  | 'staged'
  /** Git lists a change, but shows none. */
  | 'unclear'
  | 'changed';

class DiffRefused extends Error {
  constructor(
    reason: string,
    readonly why: UndrawnReason,
  ) {
    super(
      `Worktree diff unavailable: ${reason}. No partial patch was returned`,
    );
  }
}

function refuse(reason: string, why: UndrawnReason = 'changed'): never {
  throw new DiffRefused(reason, why);
}

/** For a caller that has no place to say that files are changing. */
export const filesChanged = () =>
  new DiffRefused('files changed during the read', 'changed');

function whyNot(error: unknown): UndrawnReason {
  if (error instanceof DiffRefused) return error.why;
  const { code } = error as NodeJS.ErrnoException;
  return code === 'EACCES' || code === 'EPERM' ? 'closed' : 'changed';
}

function same(left: Stats, right: Stats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.mode === right.mode &&
    left.nlink === right.nlink &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs
  );
}

/** The preview's descriptor port, with per-component pre/post checks as well.
 * These are observed identities, not an atomic openat filesystem snapshot. */
function readAddition(
  root: string,
  path: string,
  fs: WorkspaceFilePreviewFsPort,
) {
  const parts = path.split('/');
  if (
    path.length > 4096 ||
    parts.length > 64 ||
    parts.some(
      (part) =>
        !part || part === '.' || part === '..' || part.toLowerCase() === '.git',
    ) ||
    path.includes('\\') ||
    /^[A-Za-z]:/.test(path)
  ) {
    refuse('an untracked path cannot be safely represented', 'name');
  }
  // Non-ignored credentials still need an explicit refusal, never an automatic read.
  if (
    parts.some(
      (part) =>
        /^(?:\.env(?:\..*)?|\.ssh|\.aws|\.gnupg|\.netrc|\.npmrc|\.pypirc|\.git-credentials|credentials(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?)$/i.test(
          part,
        ) || /\.(?:pem|key|p12|pfx)$/i.test(part),
    )
  ) {
    refuse(
      'an untracked path may contain credentials; inspect it separately',
      'secret',
    );
  }
  const chain: Array<{ path: string; stat: Stats }> = [];
  for (let i = 0; i < parts.length; i++) {
    const directory = join(root, ...parts.slice(0, i));
    const stat = fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      refuse('an untracked parent is not a regular directory');
    chain.push({ path: directory, stat });
  }
  const target = join(root, ...parts);
  const before = fs.lstat(target);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1)
    refuse('an untracked entry is not a single-link regular file', 'link');
  if (before.size > MAX_FILE_BYTES)
    refuse('an untracked file exceeds 256 KiB', 'large');
  const recheck = () => {
    for (const directory of chain) {
      if (!same(directory.stat, fs.lstat(directory.path)))
        refuse('an untracked directory changed during the read');
    }
    if (fs.realpath(target) !== target || !same(before, fs.lstat(target)))
      refuse('an untracked file changed during the read');
  };
  recheck();
  const descriptor = fs.open(
    target,
    constants.O_RDONLY | (fs.noFollow ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    if (!same(before, fs.fstat(descriptor)))
      refuse('an untracked file changed while opening');
    recheck();
    const bytes = Buffer.alloc(before.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = fs.read(
        descriptor,
        bytes,
        length,
        bytes.length - length,
        length,
      );
      if (count === 0) break;
      length += count;
    }
    if (length !== before.size || !same(before, fs.fstat(descriptor)))
      refuse('an untracked file changed while reading');
    recheck();
    return {
      bytes: bytes.subarray(0, length),
      executable: (before.mode & 0o111) !== 0,
      recheck,
    };
  } finally {
    fs.close(descriptor);
  }
}

/** Git C quoting, including octal UTF-8 bytes, as Pierre decodes it. */
function quote(path: string): string {
  const bytes = Buffer.from(path);
  if (
    !bytes.some(
      (byte) => byte <= 32 || byte >= 127 || byte === 34 || byte === 92,
    )
  )
    return path;
  return `"${[...bytes]
    .map((byte) => {
      if (byte < 32 || byte >= 127)
        return `\\${byte.toString(8).padStart(3, '0')}`;
      if (byte === 34 || byte === 92) return `\\${String.fromCharCode(byte)}`;
      return String.fromCharCode(byte);
    })
    .join('')}"`;
}

function additionPatch(
  path: string,
  bytes: Buffer,
  executable: boolean,
): string {
  const oldPath = quote(`a/${path}`);
  const newPath = quote(`b/${path}`);
  const header = `diff --git ${oldPath} ${newPath}\nnew file mode ${executable ? '100755' : '100644'}\n`;
  if (bytes.length === 0) return header;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
    if (bytes.includes(0)) throw new Error('binary');
  } catch {
    return `${header}Binary files /dev/null and ${newPath} differ\n`;
  }
  const lines = text.split('\n');
  const hasNewline = text.endsWith('\n');
  if (hasNewline) lines.pop();
  return `${header}--- /dev/null\n+++ ${newPath}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}\n`).join('')}${hasNewline ? '' : '\\ No newline at end of file\n'}`;
}

export interface WorkspaceDiff {
  diff: string;
  /** What the patch shows. */
  drawn: ReadonlySet<GitName>;
  /** What it leaves out and why, when the caller asked to have it named. */
  undrawn: ReadonlyMap<GitName, UndrawnReason>;
  /** Files changed during the read: what is here is older. */
  changing: boolean;
}

const HEADER = /^diff --(?:git|cc|combined) /gm;

/** The folders git may not open: it warns (in the `C` locale) and goes on. */
export function closedFolders(warnings: string): string[] {
  const said = warnings.matchAll(
    /^warning: could not open directory '(.*)': /gm,
  );
  return [...new Set([...said].map(([, path = '']) => path))];
}

/** A few very large files are set aside one by one; then the rest is named. */
const PATCH_ATTEMPTS = 5;

const names = (answer: string) => answer.split('\0').filter(Boolean);

/** The lines above the changes of one part, as far as they arrived whole. */
function headOf(part: string): string {
  const lines = part.slice(0, part.lastIndexOf('\n') + 1);
  const hunk = lines.search(/^@@/m);
  return hunk < 0 ? lines : lines.slice(0, hunk);
}

/** The file one part of a patch is about. */
export function patchedName(part: string): GitName | undefined {
  const head = headOf(part);
  const value = (pattern: RegExp) => pattern.exec(head)?.[1];
  /** Without the `a/` or `b/` in front of it. */
  const bare = (side: string) => fromPatch(side).slice(2);
  // Git ends a name that has a space in it with a tab here.
  for (const side of [/^\+\+\+ (.+?)\t?$/m, /^--- (.+?)\t?$/m]) {
    const name = value(side);
    if (name && name !== '/dev/null') return bare(name);
  }
  const alone = value(/^(?:rename to|diff --(?:cc|combined)) (.+)$/m);
  if (alone) return fromPatch(alone);
  // `a/name b/name`: the same name twice, whatever is in it.
  const both = value(/^diff --git (.+)$/m) ?? '';
  const half = both.slice(0, (both.length - 1) / 2);
  const other = both.slice(half.length + 1);
  return half && bare(half) === bare(other) ? bare(half) : undefined;
}

/** Every name a part accounts for: a renamed file has two. */
function namesIn(part: string): GitName[] {
  const before = /^rename from (.+)$/m.exec(headOf(part))?.[1];
  return [patchedName(part), before && fromPatch(before)].filter(
    (name) => name !== undefined,
  );
}

/** A patch as one part per file; a link that became a file has two. */
function patchParts(patch: string): string[] {
  const starts = [...patch.matchAll(HEADER)].map(({ index }) => index);
  return starts.map((start, at) => patch.slice(start, starts[at + 1]));
}

/** Tracked edits against the last commit plus non-ignored untracked additions.
 *
 * Git's own lists are complete for a person: beside a broken `.git` marker, a
 * pipe or a socket it still names every ordinary file. So nothing here walks
 * through the folders, and how many files a repository holds is no limit. A
 * folder git may not open is named like a file that is not drawn.
 *
 * Every Git call uses the caller's judged read snapshot; no add, hash-object,
 * index write or member object write is needed. What cannot be drawn (a
 * credential, a link, whatever exceeds a limit) refuses the whole read, unless
 * the caller sets `nameUndrawn` and so has somewhere to say it: then what fits
 * is drawn, and the rest named. */
export async function readWorkspaceDiff(
  { top, repoArgs }: ReadRepository,
  fs: WorkspaceFilePreviewFsPort = filesystem,
  {
    nameUndrawn = false,
    deadline = Date.now() + DEADLINE_MS,
  }: { nameUndrawn?: boolean; deadline?: number } = {},
): Promise<WorkspaceDiff> {
  const run = (
    args: string[],
    maxBuffer: number,
    { spare = 0, ...how }: { spare?: number; encoding?: 'latin1' } = {},
  ) => {
    const remaining = deadline - spare - Date.now();
    if (remaining <= 0) refuse('the 30 second read deadline was exceeded');
    return execGit([...repoArgs, ...args], {
      cwd: top,
      encoding: 'utf8',
      timeout: remaining,
      maxBuffer,
      env: { LC_ALL: 'C' },
      ...how,
    });
  };
  const git = async (args: string[]) =>
    (await run(args, MAX_NAMES_BYTES, NAMES)).stdout;
  const undrawn = new Map<GitName, UndrawnReason>();
  /** Not drawn: named, where there is a place to name it. */
  const leave = (
    paths: readonly GitName[],
    why: UndrawnReason,
    reason: string,
  ) => {
    if (paths.length > 0 && !nameUndrawn) refuse(reason, why);
    for (const path of paths) undrawn.set(path, why);
  };
  // Against the last commit, staged or not: what Commit would record. Without
  // a commit yet, everything is new.
  const base = await git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
    .then((sha) => sha.trim())
    .catch(async () =>
      (await git(['hash-object', '-t', 'tree', devNull])).trim(),
    );
  let patch = '';
  let changing = false;
  for (let attempt = 1; ; attempt += 1) {
    const others = [
      base,
      '--',
      '.',
      ...[...undrawn.keys()]
        .map(textOf)
        .filter((path) => path !== null)
        .map((path) => `:(exclude,top,literal)${path}`),
    ];
    try {
      patch = (
        await run(
          // Names are ASCII then, whatever the person has set for themselves.
          ['-c', 'core.quotePath=true', 'diff', '--no-color', ...others],
          MAX_PATCH_BYTES,
          { spare: SPARE_MS },
        )
      ).stdout;
      break;
    } catch (error) {
      const { code, killed, stdout } = error as {
        code?: unknown;
        killed?: boolean;
        stdout?: string;
      };
      const full = code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
      if (!full && !killed) throw error;
      if (!nameUndrawn)
        refuse(full ? 'the patch exceeds 4 MiB' : 'the diff took too long');
      // Whole files up to where it was cut off; that one is named instead,
      // with whatever came of it before.
      const parts = patchParts(stdout ?? '');
      const cut = patchedName(parts.pop() ?? '');
      const whole = parts
        .map((text) => ({ text, name: patchedName(text) }))
        .filter(({ name }) => name === undefined || name !== cut);
      patch = whole.map(({ text }) => text).join('');
      // The list is a second read, and files may have changed since the
      // first: a name counts as drawn only when its own part is there.
      const shown = new Set(whole.map(({ name }) => name));
      const listed = names(await git(['diff', '--name-only', '-z', ...others]));
      const rest = listed.filter((name) => !shown.has(name));
      const large = cut === undefined ? rest[0] : cut;
      changing =
        (cut !== undefined && !rest.includes(cut)) ||
        listed.length - rest.length < shown.size;
      const last =
        !full ||
        patch.length > MAX_PATCH_BYTES / 2 ||
        attempt === PATCH_ATTEMPTS ||
        // Git can't be told to leave out what is no text.
        (large !== undefined && textOf(large) === null);
      for (const name of rest)
        if (name === large || last)
          undrawn.set(name, name === large ? 'large' : 'full');
      if (last || rest.length === 0) break;
    }
  }
  const others = await run(
    ['ls-files', '--others', '--exclude-standard', '-z'],
    MAX_NAMES_BYTES,
    NAMES,
  );
  const closed = closedFolders(others.stderr).map((path) =>
    Buffer.from(path).toString('latin1'),
  );
  leave(closed, 'closed', 'a folder cannot be opened');
  if (others.stdout && !others.stdout.endsWith('\0'))
    refuse('the untracked listing is incomplete');
  // One ending in `/` is a repository of its own, which no commit records.
  const paths = names(others.stdout).filter((path) => !path.endsWith('/'));
  leave(paths.splice(MAX_FILES), 'full', 'more than 128 untracked files');
  const rechecks: Array<() => void> = [];
  let contentBytes = 0;
  const draw = (name: GitName) => {
    const path = textOf(name);
    if (path === null)
      refuse('an untracked filename is not supported UTF-8', 'name');
    const file = readAddition(top, path, fs);
    if (contentBytes + file.bytes.length > MAX_CONTENT_BYTES)
      refuse('untracked contents exceed 2 MiB', 'full');
    const next = patch + additionPatch(path, file.bytes, file.executable);
    if (Buffer.byteLength(next) > MAX_PATCH_BYTES)
      refuse('the patch exceeds 4 MiB', 'full');
    contentBytes += file.bytes.length;
    patch = next;
    rechecks.push(file.recheck);
  };
  try {
    for (const [at, path] of paths.entries()) {
      if (Date.now() >= deadline - SPARE_MS) {
        leave(
          paths.slice(at),
          'full',
          'the 30 second read deadline was exceeded',
        );
        break;
      }
      if (!nameUndrawn) {
        draw(path);
        continue;
      }
      try {
        draw(path);
      } catch (error) {
        undrawn.set(path, whyNot(error));
      }
    }
    try {
      for (const recheck of rechecks) recheck();
    } catch (error) {
      // Each file was whole when it was drawn: that is still worth showing.
      if (!nameUndrawn) throw error;
      changing = true;
    }
  } catch (error) {
    if (error instanceof DiffRefused) throw error;
    refuse('an untracked entry could not be read safely');
  }
  return {
    diff: patch,
    drawn: new Set(patchParts(patch).flatMap(namesIn)),
    undrawn,
    changing,
  };
}
