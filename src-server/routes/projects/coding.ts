import { existsSync, realpathSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { execFileChildWorkload as execFile } from '@kontourai/station-shared/child-workload';
import { type Context, Hono, type Next } from 'hono';
import { z } from 'zod';
import type { AccountMemberCaller } from '../../runtime/bootstrap/account-member-caller.js';
import {
  isOperatorInPersonNotAgent,
  mayRunCommandsOnHost,
} from '../../security/coding-authority.js';
import {
  operatorHostCli,
  requestingDeviceShortId,
} from '../../security/full-access-refusal.js';
import {
  grantedPairingScope,
  type PairingScopeContextStore,
} from '../../security/pairing-route-scopes.js';
import {
  branchesOpenElsewhere,
  folderName,
} from '../../services/projects/branches-open-elsewhere.js';
import {
  type CheckoutRemoteReader,
  readCheckoutRemotes,
} from '../../services/projects/checkout-remote-reader.js';
import {
  type CodingGitRefusal,
  commitRepository,
  pushRepository,
  type RepositoryScope,
  readCommitFiles,
} from '../../services/projects/coding-git-actions.js';
import {
  FilePreviewError,
  type FileTreeService,
  isAccessRefusal,
} from '../../services/projects/file-tree-service.js';
import {
  type GitName,
  NAMES,
  textOf,
} from '../../services/projects/git-names.js';
import {
  type LiveRepository,
  openLiveRepository,
  type ProjectRepositoryReadOptions,
  type ReadRepository,
  readProjectRepository,
  resolveProjectRepositoryForRead,
} from '../../services/projects/git-read-repository.js';
import type { TrackChanges } from '../../services/projects/track-changes/track-changes.js';
import { listVerifiedWorktrees } from '../../services/projects/verified-worktrees.js';
import {
  jjWorkspace,
  usesJj,
  versionControlFact,
} from '../../services/projects/version-control.js';
import {
  filesChanged,
  readWorkspaceDiff,
  type UndrawnReason,
} from '../../services/projects/workspace-diff-service.js';
import {
  gitIsReady,
  readGitReadiness,
} from '../../services/setup/git-install.js';
import { codingOps } from '../../telemetry/metrics.js';
import { mapWithConcurrency } from '../../utils/bounded-async.js';
import { childProcessEnvironment } from '../../utils/child-process-environment.js';
import { execGit } from '../../utils/git-exec.js';
import { isCanonicalPathWithin } from '../../utils/path-containment.js';
import { expandTilde } from '../../utils/paths.js';
import {
  operatorOnly,
  type PluginPrincipalResolution,
} from '../plugins/plugin-identity-enumeration.js';
import {
  errorMessage,
  execCommandSchema,
  fileCreateSchema,
  fileDeleteSchema,
  fileRenameSchema,
  getBody,
  gitCheckoutSchema,
  gitCommitSchema,
  gitPushSchema,
  trackChangesSchema,
  validate,
} from '../schemas/schemas.js';

const fileTreeQuerySchema = z.object({
  depth: z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(0).max(10))
    .optional(),
  maxEntries: z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(50_000))
    .optional(),
});

/**
 * #2412, owner decision: `POST /exec` stays at the operate tier, and a
 * paired device additionally needs `coding:exec`, which the operator grants
 * once per device (the device access editor, `operator-promotion`) and can
 * take away there. The operator in person is always allowed.
 */
function codingExecAllowed(c: Context): boolean {
  return mayRunCommandsOnHost(
    c.req.raw,
    grantedPairingScope(c as unknown as PairingScopeContextStore),
  );
}

/**
 * The stable refusal a device without the exec grant receives. The host
 * command names this Station's own CLI and, when a paired device asked, that
 * device, so the operator can run it as written.
 */
function codingExecNotGranted(request: Request) {
  const cli = operatorHostCli(request);
  const device = requestingDeviceShortId(request);
  const command = device
    ? `${cli} environment access scope ${device} --add coding:exec`
    : `${cli} environment access devices, then ${cli} environment access scope <this device> --add coding:exec`;
  return {
    success: false as const,
    code: 'coding-exec-not-granted' as const,
    error: `This device is not allowed to run commands on this Station's computer. The Station's operator can allow it: on the Station's host, run: ${command}; or in the Station desktop app on its host, open Station › Devices with access → this device → Change access → Run commands → Apply.`,
  };
}

/**
 * Bounds on every git call these routes make (#2363). A
 * repository's own config can make git wait forever (an `include.path` of
 * a named pipe blocked status, log and branches indefinitely); on the
 * deadline `execFile` kills the child and the route answers 504 instead of
 * holding the request open. Quick: rev-parse and ref checks. Read: status,
 * log, branches. Diff reads every changed file. Checkout writes the tree.
 */
const GIT_QUICK_TIMEOUT_MS = 10_000;
/** One answer about everything that has changed, all its readings together. */
const CHANGES_DEADLINE_MS = 30_000;
/** Of it, for the look at the list that says whether anything changed. */
const LIST_AGAIN_MS = 5_000;
const GIT_READ_TIMEOUT_MS = 20_000;
const GIT_CHECKOUT_TIMEOUT_MS = 60_000;

const GIT_TIMEOUT_MESSAGE =
  'git did not answer in time and was stopped. The repository may be very large, or its configuration names something that never answers (such as an include of a pipe)';

/** `execFile` marks a child it killed on its deadline. */
function timedOut(error: unknown): boolean {
  const failure = error as { killed?: unknown; signal?: unknown };
  return failure?.killed === true || failure?.signal === 'SIGTERM';
}

/** The route answer for a git call that failed: 504 on a deadline. */
function gitFailure(c: Context, error: unknown): Response {
  // Before the time limit: Git is ended for this one, too.
  if (
    (error as { code?: unknown } | null)?.code ===
    'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
  )
    return c.json(
      {
        success: false,
        error:
          'There are more changed files here than Station can list. Name what doesn’t belong in .gitignore, or commit some of them in a terminal.',
        code: 'too-many-changes',
      },
      400,
    );
  if (timedOut(error)) {
    return c.json(
      {
        success: false,
        error: GIT_TIMEOUT_MESSAGE,
        code: 'git-timeout',
      },
      504,
    );
  }
  if (objectNotFetched(error)) {
    return c.json(
      {
        success: false,
        error:
          'This repository is a partial clone, and this needs an object that has not been fetched. Station does not fetch on a read; fetch it from a terminal (for example `git fetch --refetch`, or run the same git command there), then try again',
        code: 'object-not-available',
      },
      409,
    );
  }
  return c.json({ success: false, error: errorMessage(error) }, 400);
}

/**
 * git's words when a partial clone needs an object it does not have and the
 * runner would not let it fetch (`utils/git-exec.ts`): the lazy-fetch
 * notice on git 2.45 and later, the refused transport or promisor failure
 * before that.
 */
function objectNotFetched(error: unknown): boolean {
  const stderr = (error as { stderr?: unknown })?.stderr;
  return (
    typeof stderr === 'string' &&
    /lazy fetching disabled|from promisor remote|transport '[^']*' not allowed/.test(
      stderr,
    )
  );
}

// Directories that never contain a user's repos but are expensive to walk.
const REPO_SCAN_SKIP = new Set([
  'node_modules',
  'dist',
  'build',
  'target',
  'vendor',
  '.cache',
  '.next',
  '.turbo',
]);

/**
 * Discovery stops here: a folder picker needs the first handful of
 * repositories, not every checkout under a broad root. A workspace such as
 * `~/dev/github` can hold hundreds of worktrees, and `/repos` used to start
 * one git process per discovered root all at once — minutes of answer time
 * and an event loop too starved to serve anything else on the server.
 */
export const DISCOVER_MAX_ROOTS = 24;
/** Defensive stop for a tree that keeps yielding directories without repos. */
const DISCOVER_MAX_VISITED_DIRS = 4_000;
/** Distinct git processes repository enrichment may run at once. */
const ENRICH_CONCURRENCY = 4;

/**
 * Discover the git repos within a workspace. Handles the multi-root case where
 * the folder a user opens is not itself a repo but contains several (e.g.
 * `~/dev/github/org` holding `repo-a`, `repo-b`). Stops descending at a repo
 * boundary, skips heavy directories, and stops entirely at
 * {@link DISCOVER_MAX_ROOTS} roots or {@link DISCOVER_MAX_VISITED_DIRS}
 * visited directories so the scan stays cheap.
 */
async function discoverRepos(
  workspace: string,
  maxDepth = 4,
): Promise<string[]> {
  const roots: string[] = [];
  let visited = 0;
  // Resolves `false` once a bound was reached and the walk must stop.
  async function walk(dir: string, depth: number): Promise<boolean> {
    if (roots.length >= DISCOVER_MAX_ROOTS) return false;
    if (visited >= DISCOVER_MAX_VISITED_DIRS) return false;
    visited += 1;
    if (existsSync(join(dir, '.git'))) {
      roots.push(dir);
      return roots.length < DISCOVER_MAX_ROOTS;
    }
    if (depth >= maxDepth) return true;
    const entries = await readdir(dir, { withFileTypes: true }).then(
      (e) => e,
      () => null,
    );
    if (!entries) return true;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || REPO_SCAN_SKIP.has(entry.name))
        continue;
      if (!(await walk(join(dir, entry.name), depth + 1))) return false;
    }
    return true;
  }
  await walk(workspace, 0);
  return roots;
}

/** Whether a folder above this one holds a repository's marker. */
function isInsideMarkedFolder(folder: string): boolean {
  for (let at = dirname(folder); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return true;
    if (at === dirname(at)) return false;
  }
}

/** What a patch leaves out, by name. Names that are no text are a number. */
function namedUndrawn(undrawn: ReadonlyMap<GitName, UndrawnReason>) {
  const reasons = new Map<string, UndrawnReason>();
  for (const [name, reason] of undrawn) {
    const path = textOf(name);
    if (path !== null) reasons.set(path, reason);
  }
  return {
    undrawn: [...reasons.keys()].sort(),
    undrawnReasons: Object.fromEntries(reasons),
  };
}

/** The `/repos` answer body for one workspace. */
async function scanWorkspaceRepos(
  projectRoot: string,
  workspace: string,
  worktrees: ProjectRepositoryReadOptions['registeredWorktrees'],
  projectScoped: boolean,
) {
  const readBranch = (folder: string) =>
    readProjectRepository(
      projectRoot,
      folder,
      { registeredWorktrees: worktrees, timeoutMs: GIT_QUICK_TIMEOUT_MS },
      (repository) =>
        execGit([...repository.repoArgs, 'rev-parse', '--abbrev-ref', 'HEAD'], {
          cwd: repository.top,
          encoding: 'utf-8',
          timeout: GIT_QUICK_TIMEOUT_MS,
        }).then(
          ({ stdout }) => stdout.trim(),
          () => '',
        ),
    );
  const describeRepo = async (
    root: string,
    branch: string,
    known?: { versionControl: 'jj' },
  ) => ({
    root,
    name: basename(root),
    relativePath: relative(workspace, root).split(sep).join('/') || '.',
    branch,
    ...(known ?? (await versionControlFact(root))),
  });

  const roots = await discoverRepos(workspace);
  const workspaceHasMarker = roots.includes(workspace);
  // A standalone jj workspace may sit under an unrelated Git checkout.
  // Keep any nested Git repositories selectable, but never name an
  // unadmitted parent of the Project or of a registered copy.
  const jj =
    projectScoped && !workspaceHasMarker
      ? await jjWorkspace(workspace)
      : undefined;
  const standalone =
    jj && !jj.colocated
      ? await describeRepo(
          isWithin(jj.root, projectRoot) ? jj.root : workspace,
          '',
          { versionControl: 'jj' },
        )
      : undefined;
  // Only an admitted Project read can name the enclosing repository. The
  // same confined reader supplies both its identity and its branch.
  const enclosingRead =
    projectScoped && !workspaceHasMarker && !standalone
      ? await readBranch(workspace)
      : null;
  const enclosing =
    enclosingRead?.ok && isCanonicalPathWithin(enclosingRead.top, workspace)
      ? await describeRepo(enclosingRead.top, enclosingRead.value)
      : undefined;

  const first = standalone ?? enclosing;
  const repos = await mapWithConcurrency(
    roots.slice(0, DISCOVER_MAX_ROOTS - (first ? 1 : 0)),
    ENRICH_CONCURRENCY,
    async (root) => {
      const read = await readBranch(root);
      // Unreadable roots still list so their own status can explain why.
      return describeRepo(root, read.ok ? read.value : '');
    },
  );
  if (first) repos.unshift(first);
  // The New Project form shows what it found in the folder it is about to
  // make a Project: the branch and how many files differ from the last
  // commit. Only the form asks (its folder is the repository root, and there
  // is no Project to read `/git/status` through), so a Project read pays
  // nothing for it.
  const workspaceStatus =
    !projectScoped && workspaceHasMarker
      ? await readWorkspaceStatus(projectRoot, workspace, worktrees)
      : undefined;
  // Asked only when no repository could be read at all.
  // Without Git nothing names the repository the folder is inside of either:
  // then its marker further up is enough to offer Git, and stays unnamed.
  const gitMissing =
    projectScoped &&
    !standalone &&
    (repos.length > 0 || isInsideMarkedFolder(workspace)) &&
    repos.every(({ branch }) => branch === '') &&
    !(await gitIsReady());
  return {
    workspace,
    workspaceIsRepo: workspaceHasMarker || !!enclosing,
    repos,
    ...(gitMissing ? { gitMissing } : {}),
    ...(workspaceStatus ? { workspaceStatus } : {}),
  };
}

/** Branch and uncommitted-change count of a repository root, or nothing. */
async function readWorkspaceStatus(
  projectRoot: string,
  workspace: string,
  worktrees: ProjectRepositoryReadOptions['registeredWorktrees'],
) {
  const read = await readProjectRepository(
    projectRoot,
    workspace,
    { registeredWorktrees: worktrees, timeoutMs: GIT_READ_TIMEOUT_MS },
    async (repository) => {
      const opts = {
        cwd: repository.top,
        encoding: 'utf-8' as const,
        timeout: GIT_READ_TIMEOUT_MS,
      };
      const [branch, status, versionControl] = await Promise.all([
        execGit(
          [...repository.repoArgs, 'rev-parse', '--abbrev-ref', 'HEAD'],
          opts,
        ),
        execGit([...repository.repoArgs, 'status', '--porcelain'], opts),
        versionControlFact(repository.top),
      ]);
      return {
        ...versionControl,
        branch: branch.stdout.trim(),
        uncommittedChanges: status.stdout
          .split('\n')
          .filter((line) => line.trim().length > 0).length,
      };
    },
  ).catch(() => undefined);
  return read?.ok ? read.value : undefined;
}

/**
 * Scans currently running for `/repos`. The New Project form asks once per
 * typed path prefix and a retry lands while the first scan still runs;
 * concurrent identical asks share one walk instead of multiplying it. Entries
 * remove themselves as they settle, so the map only ever holds live work.
 */
const inFlightRepoScans = new Map<
  string,
  ReturnType<typeof scanWorkspaceRepos>
>();

/** Letters, digits, `.`, `_`, `-` and `/`, not starting with `-` or `.`,
 * and a valid ref by git's own rules (no `..`, no `.lock`, …). */
const BRANCH_NAME = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/;

async function isBranchName(dir: string, branch: string): Promise<boolean> {
  if (!BRANCH_NAME.test(branch)) return false;
  try {
    await execGit(['check-ref-format', `refs/heads/${branch}`], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: GIT_QUICK_TIMEOUT_MS,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * What a repository-config refusal says: which keys, and what the operator
 * can do about them. The keys come from `git-repository-config.ts`.
 */
function configRefusedMessage(keys: readonly string[]): string {
  const named = keys.length > 0 ? keys.join(', ') : 'options';
  // `git lfs install --local` is the common way to end up here; the global
  // install is the operator's own configuration, which applies by design.
  const lfs = keys.some((key) => key.toLowerCase().startsWith('filter.lfs.'))
    ? ' For Git LFS, install its filters for the user Station runs as instead (`git lfs install`, without `--local`)'
    : '';
  return `This repository's own .git/config sets ${named}. Station runs git as its own computer user, and does not while a repository's own configuration names a program to run, an address to connect to, or a file outside the repository to read. To use Station's git panel here, remove ${keys.length === 1 ? 'it' : 'them'} (\`git config --local --unset <key>\`; an included file from outside the repository is \`include.path\`)${lfs ? `.${lfs}` : ''}, or use git from a terminal`;
}

const CONFIG_UNREADABLE_MESSAGE =
  "git could not read this repository's configuration";

/**
 * The answer for a folder whose repository is not the Project's own (see
 * `git-read-repository.ts`): the read refusal's shape and status. `reason`
 * names entries relative to `.git`, never a host path.
 */
function repositoryRefused(c: Context, reason: string): Response {
  return c.json(
    {
      success: false,
      error: `That folder's .git leads outside this Project (${reason}), so Station does not read it`,
      code: 'git-dir-outside-project',
    },
    409,
  );
}

/** jj and git each keep their own record of a write; Station makes git's. */
const USES_JJ_MESSAGE =
  'This repository uses jj. Commit, switch and push with jj, or ask an agent';

/** One sentence per refusal; the route never words git's own output. */
function refusalMessage(refusal: CodingGitRefusal): string {
  switch (refusal.code) {
    case 'repository-config-refused':
      return configRefusedMessage(refusal.keys);
    case 'repository-config-unreadable':
      return CONFIG_UNREADABLE_MESSAGE;
    case 'git-dir-outside-project':
      return `That folder's .git leads outside this Project (${refusal.reason}), so Station will not commit or push from it`;
    case 'secrets':
      return `Not committed: ${refusal.files
        .map((file) => `${file.path} (${file.reason})`)
        .join(
          ', ',
        )} look${refusal.files.length === 1 ? 's' : ''} like secrets. Add them to .gitignore or remove them, then commit again`;
    case 'nothing-to-commit':
      return 'There is nothing to commit';
    case 'changes-moved':
      return 'Nothing was committed: the files changed after this list was read. Look at the new list, then commit again';
    case 'partial-merge':
      return 'Nothing was committed: this repository is in the middle of a merge, cherry-pick or revert, which git records as a whole. Choose every file, or finish it in a terminal';
    case 'no-author':
      return 'Git does not know your name and email yet. Set them on the computer Station runs on with git config --global user.name "Your name" and git config --global user.email "you@example.com", then commit again';
    case 'unresolved-conflicts':
      return 'Resolve and stage the conflicting files in Git, then commit again';
    case 'too-many-changes':
      return 'More than 5000 files would be committed. Add build output and dependencies to .gitignore, or commit from a terminal';
    case 'uses-jj':
      return USES_JJ_MESSAGE;
    case 'detached-head':
      return 'The repository is not on a branch (detached HEAD). Check out or create a branch, then try again';
    case 'invalid-branch':
      return 'That is not a branch Station can push';
    case 'invalid-remote-name':
      return 'That is not a valid remote name';
    case 'remote-missing':
      return `This repository has no remote named ${refusal.remote}`;
    case 'remote-local-host':
      return `Not pushed: ${refusal.remote} (${refusal.url}) is on the computer Station runs on, or a local-only address`;
    case 'remote-credentials-in-url':
      return `Not pushed: ${refusal.remote}'s address contains a password or token. Remove it; Station pushes with the git credentials of the computer it runs on`;
    case 'remote-unsupported-transport':
      return `Not pushed: Station pushes only to https:// or SSH addresses. This repository's remote is ${
        /^(?:file:|[a-z]:[\\/]|[^-:][^:]*$)/i.test(refusal.url)
          ? 'a folder on the computer Station runs on'
          : 'another kind of address'
      }`;
    default:
      return `Not pushed: ${refusal.remote}'s address is not one Station can push to`;
  }
}

/** Refusals that describe the request rather than the repository's state. */
const REQUEST_REFUSALS = new Set<CodingGitRefusal['code']>([
  'invalid-branch',
  'invalid-remote-name',
]);

function refusalResponse(c: Context, refusal: CodingGitRefusal): Response {
  const { code } = refusal;
  const status =
    code === 'git-dir-outside-project'
      ? 403
      : REQUEST_REFUSALS.has(code)
        ? 400
        : 409;
  return c.json(
    {
      success: false,
      error: refusalMessage(refusal),
      code,
      ...('keys' in refusal ? { keys: refusal.keys } : {}),
      // `details` is what the client library hands a caller.
      ...('files' in refusal
        ? { files: refusal.files, details: { files: refusal.files } }
        : {}),
    },
    status,
  );
}

function isWithin(target: string, root: string): boolean {
  return isCanonicalPathWithin(root, target);
}

const worktreesByRequest = new WeakMap<
  Request,
  Map<string, Promise<readonly string[]>>
>();

/**
 * The verified worktrees of the repository containing `projectRoot`
 * (`listVerifiedWorktrees`, #2412 review), once per request and Project.
 */
function registeredWorktrees(
  c: Context,
  projectRoot: string,
): Promise<readonly string[]> {
  let perRequest = worktreesByRequest.get(c.req.raw);
  if (!perRequest) {
    perRequest = new Map();
    worktreesByRequest.set(c.req.raw, perRequest);
  }
  let pending = perRequest.get(projectRoot);
  if (!pending) {
    pending = listVerifiedWorktrees(projectRoot, GIT_QUICK_TIMEOUT_MS);
    perRequest.set(projectRoot, pending);
  }
  return pending;
}

export function createCodingRoutes(
  fileTreeService: FileTreeService,
  deps: {
    /**
     * How this route observes a checkout's remotes (#1536 G5, review L10).
     * Injectable for the same reason `PullRequestRepositoryContextResolver`
     * takes it: the reader's REFUSAL path decides whether Push is disabled on
     * evidence or on a guess, and no filesystem state reaches it through this
     * route — every way of breaking `.git/config` also fails the
     * repository resolution above it, so the branch is only executable with
     * the reader supplied.
     */
    readRemotes?: CheckoutRemoteReader;
    /**
     * A Project's working directory, by slug (#2363). Commit and push run
     * only in the Project's own folder or a repository inside it; a request
     * path outside it is refused. Absent means no composition supplied it,
     * and both routes refuse.
     */
    resolveProjectFolder?: (slug: string) => string | undefined;
    /** Classifies requests subject to account membership. Members and requests
     * that cannot be classified get the same 404 to conceal Project existence. */
    memberCaller?: (request: Request) => Promise<AccountMemberCaller>;
    /** The request's principal, for the operator check on commit and push.
     * Absent means both routes refuse (`operatorOnly`'s contract). */
    visibility?: PluginPrincipalResolution;
    /** Absent means "Track changes" is not offered. */
    trackChanges?: Pick<TrackChanges, 'offer' | 'start' | 'undo'>;
    /**
     * TEST ONLY: let the push use git's `file` transport, so a test's
     * global `insteadOf` can route a validated https remote to a bare
     * repository on disk. Construction throws outside Vitest.
     */
    testOnlyAllowFileTransport?: true;
  } = {},
) {
  if (deps.testOnlyAllowFileTransport && process.env.VITEST !== 'true') {
    throw new Error(
      'testOnlyAllowFileTransport is for tests and cannot be enabled here',
    );
  }
  const readRemotes = deps.readRemotes ?? readCheckoutRemotes;
  const app = new Hono();

  // #2363: commit and push run with this computer's git credentials and
  // signing, so they are the host owner's act. The check runs before body
  // validation, so a non-operator learns nothing about the request shape.
  const requireOperator =
    (what: string) =>
    (c: Context, next: Next): Response | Promise<Response> =>
      operatorOnly(
        deps.visibility,
        what,
      )(async () => {
        await next();
        return c.res;
      })(c);

  /**
   * The folder a coding request acts on (#2363 commit/push, #2412 every
   * route that takes a client path), resolved through symlinks on both
   * sides so neither `..` nor a link leads anywhere the rule below did not
   * admit:
   *
   * - `project` (commit, push): the Project's own folder or inside it.
   * - `write` (file edits, checkout, exec): that, or a checkout git reports
   *   as a registered worktree of the Project's repository (a worktree
   *   session, wherever its policy put it), except one that CONTAINS the
   *   Project from above.
   * - `read` (listings, file reads, status, log, diff, branches, repos):
   *   that, and also the repository's checkout that contains the Project
   *   from above. A Project that is one folder of a larger repository is
   *   still that repository's work: git already reports the whole
   *   repository's status and diff from inside the Project, and a Task's
   *   workspace names the repository root. Reading it adds no git the
   *   Project could not already run; editing or running commands above the
   *   Project would, so those stay refused there.
   *
   * A registered worktree is admitted only when its own `.git` leads back to
   * the Project's repository (`registeredWorktrees`), so a repository cannot
   * claim an arbitrary folder by writing `.git/worktrees/<x>/gitdir`.
   * Anything else is refused.
   *
   * What this does NOT stop: whoever may choose a Project's folder decides
   * where these routes act; that is reserved for the operator in person and
   * devices allowed to run commands (the project routes' working-directory
   * gate).
   */
  const projectLocation = async (
    c: Context,
    slug: string | undefined,
    requested: string | undefined,
    reach: 'write' | 'read',
  ): Promise<{ target: string; projectRoot: string } | Response> => {
    if (!slug) {
      return c.json(
        {
          success: false,
          error: 'Name the Project this request is for (projectSlug)',
          code: 'project-required',
        },
        400,
      );
    }
    const projectNotFound = () =>
      c.json({ success: false, error: 'Project not found' }, 404);
    try {
      if (
        !deps.memberCaller ||
        (await deps.memberCaller(c.req.raw)) !== undefined
      ) {
        return projectNotFound();
      }
    } catch {
      return projectNotFound();
    }
    const configured = deps.resolveProjectFolder?.(slug)?.trim();
    if (!configured) {
      return c.json(
        {
          success: false,
          error: 'This Project has no working directory',
          code: 'no-working-directory',
        },
        409,
      );
    }
    let projectRoot: string;
    let target: string;
    try {
      projectRoot = realpathSync(resolve(expandTilde(configured)));
      target = requested
        ? realpathSync(resolve(expandTilde(requested)))
        : projectRoot;
    } catch {
      return c.json(
        {
          success: false,
          error: 'That folder does not exist',
          code: 'folder-missing',
        },
        409,
      );
    }
    if (isWithin(target, projectRoot)) return { target, projectRoot };
    for (const worktree of await registeredWorktrees(c, projectRoot)) {
      if (!isWithin(target, worktree)) continue;
      const aboveProject =
        worktree !== projectRoot && isWithin(projectRoot, worktree);
      if (!aboveProject || reach === 'read') return { target, projectRoot };
    }
    return c.json(
      {
        success: false,
        error: "That folder is not part of this Project's working directory",
        code: 'outside-project',
      },
      403,
    );
  };

  /** A coding read: the Project, its worktrees, the repository above it. */
  const readLocation = (
    c: Context,
    slug: string | undefined,
    requested: string | undefined,
  ) => projectLocation(c, slug, requested, 'read');

  /**
   * One git read of a folder `readLocation` admitted. That folder is
   * member-writable, so the repository git would discover from it is not
   * trusted: `read` gets the repository that was resolved and checked, and
   * every git call it makes names it (`repoArgs`). The repository's own
   * config is judged first (#2363), on every read: a filter or diff driver
   * runs on status and diff, and a partial clone makes ANY read fetch.
   * `notRepository` is the route's answer for a folder with no repository.
   */
  const gitRead = async <T>(
    c: Context,
    location: { target: string; projectRoot: string },
    notRepository: unknown,
    read: (repository: ReadRepository) => Promise<T>,
  ): Promise<Response> => {
    const outcome = await readProjectRepository(
      location.projectRoot,
      location.target,
      {
        registeredWorktrees: () => registeredWorktrees(c, location.projectRoot),
        timeoutMs: GIT_QUICK_TIMEOUT_MS,
      },
      read,
    );
    if (outcome.ok) return c.json({ success: true, data: outcome.value });
    switch (outcome.state) {
      case 'not-a-repository':
        return c.json({ success: true, data: notRepository });
      case 'refused':
        return repositoryRefused(c, outcome.reason);
      case 'config-refused':
        return c.json(
          {
            success: false,
            error: configRefusedMessage(outcome.keys),
            code: 'repository-config-refused',
            keys: outcome.keys,
          },
          409,
        );
      case 'config-unreadable':
        return c.json(
          {
            success: false,
            error: CONFIG_UNREADABLE_MESSAGE,
            code: 'repository-config-unreadable',
          },
          409,
        );
      default:
        // Not a refusal: the repository was being written (a commit
        // landing, objects being added) each time Station read it, and a
        // read is only answered from a repository that held still.
        c.header('Retry-After', '1');
        return c.json(
          {
            success: false,
            error:
              'The repository was being changed while Station read it. Nothing is wrong with it; try again in a moment',
            code: 'repository-busy',
            retryable: true,
          },
          503,
        );
    }
  };

  /** A coding edit, checkout or command: the Project or its worktrees. */
  const writeLocation = (
    c: Context,
    slug: string | undefined,
    requested: string | undefined,
  ) => projectLocation(c, slug, requested, 'write');

  /**
   * The repository a commit or push acts on: the Project's folder, or a
   * repository INSIDE it that the toolbar selected (a multi-repo
   * workspace), or the root of one of its own worktrees: the separate copy a
   * chat works in, on its own branch. A repository nested in such a copy is
   * not the Project's.
   */
  const projectRepository = async (
    c: Context,
    slug: string,
    requested: string | undefined,
  ): Promise<{ root: string; scope: RepositoryScope } | Response> => {
    const location = await projectLocation(c, slug, requested, 'write');
    if (location instanceof Response) return location;
    const copy = !isWithin(location.target, location.projectRoot);
    if (
      copy &&
      !(await registeredWorktrees(c, location.projectRoot)).includes(
        location.target,
      )
    )
      return c.json(
        {
          success: false,
          error: "Choose the copy's own folder, not one inside it",
          code: 'outside-project',
        },
        403,
      );
    if (!existsSync(join(location.target, '.git'))) {
      if (await usesJj(location.target))
        return refusalResponse(c, { code: 'uses-jj' });
      return c.json(
        {
          success: false,
          error: 'That folder is not the root of a git repository',
          code: 'not-a-repository',
        },
        409,
      );
    }
    // Where its `.git` leads is checked by the actions themselves.
    return {
      root: location.target,
      scope: {
        projectRoot: location.projectRoot,
        ...(copy ? { copy: location.target } : {}),
      },
    };
  };

  // git's own output (a hook's refusal, a rejected push) reaches the operator
  // through the route-seam sanitizer, as every route-catch message does.
  const commandFailure = (c: Context, error: unknown) =>
    c.json({ success: false, error: errorMessage(error) }, 400);

  const fileNameFailure = (c: Context, error: unknown) =>
    error instanceof Error && 'code' in error && error.code === 'EEXIST'
      ? c.json(
          {
            success: false,
            code: 'file-exists',
            error: 'A file or folder with that name already exists.',
          },
          409,
        )
      : commandFailure(c, error);

  app.get('/files', async (c) => {
    codingOps.add(1, { operation: 'files' });
    try {
      const location = await readLocation(
        c,
        c.req.query('projectSlug'),
        c.req.query('path'),
      );
      if (location instanceof Response) return location;
      const dir = location.target;
      const options = fileTreeQuerySchema.safeParse(c.req.query());
      if (!options.success)
        return c.json(
          {
            success: false,
            error:
              'depth must be an integer from 0 to 10; maxEntries must be an integer from 1 to 50000.',
          },
          400,
        );
      const { entries, truncated, total } = await fileTreeService.listDirectory(
        dir,
        options.data,
      );
      return c.json({
        success: true,
        data: entries,
        total,
        ...(truncated && { truncated }),
      });
    } catch (e: unknown) {
      if (isAccessRefusal(e))
        return c.json(
          {
            success: false,
            error: 'Station may not read this folder',
            code: 'folder-unreadable',
          },
          409,
        );
      return c.json({ success: false, error: errorMessage(e) }, 400);
    }
  });

  app.get('/files/search', async (c) => {
    codingOps.add(1, { operation: 'search' });
    try {
      const location = await readLocation(
        c,
        c.req.query('projectSlug'),
        c.req.query('path'),
      );
      if (location instanceof Response) return location;
      const dir = location.target;
      const query = c.req.query('query');
      if (query === undefined)
        return c.json({ success: false, error: 'query required' }, 400);
      const requestedMax = Number(c.req.query('maxResults') ?? 50);
      const maxResults = Number.isInteger(requestedMax)
        ? Math.min(Math.max(requestedMax, 1), 201)
        : 50;
      const result = await fileTreeService.searchFiles(
        dir,
        query,
        maxResults,
        c.req.query('match') === 'name' ? 'name' : 'mention',
      );
      return c.json({
        success: true,
        data: result.entries,
        scanTruncated: result.scanTruncated,
      });
    } catch (e: unknown) {
      return c.json({ success: false, error: errorMessage(e) }, 400);
    }
  });

  app.get('/files/content', async (c) => {
    codingOps.add(1, { operation: 'content' });
    const file = c.req.query('file');
    if (!file) return c.json({ success: false, error: 'file required' }, 400);
    try {
      // `path` is the workspace root; `file` is relative to it. The file tree
      // emits workspace-relative paths, so resolving against the root (not the
      // server cwd) is what makes the preview/attach actually read the right
      // file — and keeps the read inside the workspace.
      const location = await readLocation(
        c,
        c.req.query('projectSlug'),
        c.req.query('path'),
      );
      if (location instanceof Response) return location;
      const content = await fileTreeService.readFilePreviewWithin(
        location.target,
        file,
      );
      return c.json({ success: true, data: { path: file, content } });
    } catch (e: unknown) {
      if (e instanceof FilePreviewError)
        return c.json(
          { success: false, code: e.code, error: errorMessage(e) },
          e.code === 'file-too-large'
            ? 413
            : e.code === 'not-found'
              ? 500
              : 400,
        );
      return c.json({ success: false, error: errorMessage(e) }, 500);
    }
  });

  app.post('/files/create', validate(fileCreateSchema), async (c) => {
    codingOps.add(1, { operation: 'file-create' });
    try {
      const { projectSlug, path, target, type } = getBody(c);
      const location = await writeLocation(c, projectSlug, path);
      if (location instanceof Response) return location;
      const entry = fileTreeService.createEntry(location.target, target, type);
      return c.json({ success: true, data: entry });
    } catch (e: unknown) {
      return fileNameFailure(c, e);
    }
  });

  app.post('/files/rename', validate(fileRenameSchema), async (c) => {
    codingOps.add(1, { operation: 'file-rename' });
    try {
      const { projectSlug, path, from, to } = getBody(c);
      const location = await writeLocation(c, projectSlug, path);
      if (location instanceof Response) return location;
      const entry = fileTreeService.renameEntry(location.target, from, to);
      return c.json({ success: true, data: entry });
    } catch (e: unknown) {
      return fileNameFailure(c, e);
    }
  });

  app.post('/files/delete', validate(fileDeleteSchema), async (c) => {
    codingOps.add(1, { operation: 'file-delete' });
    try {
      const { projectSlug, path, target } = getBody(c);
      const location = await writeLocation(c, projectSlug, path);
      if (location instanceof Response) return location;
      fileTreeService.deleteEntry(location.target, target);
      return c.json({ success: true });
    } catch (e: unknown) {
      return c.json({ success: false, error: errorMessage(e) }, 400);
    }
  });

  app.get('/git/status', async (c) => {
    codingOps.add(1, { operation: 'git-status' });
    try {
      const location = await readLocation(
        c,
        c.req.query('projectSlug'),
        c.req.query('path'),
      );
      if (location instanceof Response) return location;
      const compareProjectBase = c.req.query('compareProjectBase') === '1';

      return await gitRead(
        c,
        location,
        { isRepo: false },
        // #2363: `status` runs a repository-defined clean filter.
        async (repository) => {
          const opts = {
            cwd: repository.top,
            encoding: 'utf-8' as const,
            windowsHide: true,
            timeout: GIT_READ_TIMEOUT_MS,
          };
          const git = (args: string[]) =>
            execGit([...repository.repoArgs, ...args], opts);

          const [
            branchOut,
            statusOut,
            logOut,
            trackingOut,
            remotes,
            versionControl,
          ] = await Promise.all([
            git(['rev-parse', '--abbrev-ref', 'HEAD']),
            git(['status', '--porcelain']),
            git(['log', '-1', '--format=%H|%an|%ar|%s']).catch(() => ({
              stdout: '',
            })),
            git([
              'rev-list',
              '--left-right',
              '--count',
              'HEAD...@{upstream}',
            ]).catch(() => ({ stdout: '' })),
            // #1536 G5: whether Push has anywhere to go. Through the shared
            // reader, which is the one place that keeps "this checkout has
            // no remotes" and "git could not be run" apart — collapsing
            // them would disable Push over an unreadable config, which is
            // a different fact.
            readRemotes(repository.top, { gitArgs: repository.repoArgs }),
            versionControlFact(repository.top),
          ]);

          const changes = statusOut.stdout
            .split('\n')
            .filter((l) => l.trim().length > 0);

          // Change breakdown
          let staged = 0,
            unstaged = 0,
            untracked = 0;
          for (const line of changes) {
            const x = line[0],
              y = line[1];
            if (x === '?') {
              untracked++;
            } else {
              if (x !== ' ' && x !== '?') staged++;
              if (y !== ' ' && y !== '?') unstaged++;
            }
          }

          // Last commit
          let lastCommit = null;
          const logParts = logOut.stdout.trim().split('|');
          if (logParts.length >= 4) {
            lastCommit = {
              sha: logParts[0].slice(0, 8),
              author: logParts[1],
              relativeTime: logParts[2],
              message: logParts.slice(3).join('|'),
            };
          }

          // Ahead/behind
          let ahead = 0,
            behind = 0;
          const trackParts = trackingOut.stdout.trim().split(/\s+/);
          if (trackParts.length === 2) {
            ahead = parseInt(trackParts[0], 10) || 0;
            behind = parseInt(trackParts[1], 10) || 0;
          }
          // A branch that follows nothing yet, as a chat's separate copy
          // starts on, is ahead of no branch; what no remote has is still to
          // be pushed.
          const unpushed =
            trackParts.length === 2
              ? ahead
              : await git(['rev-list', '--count', 'HEAD', '--not', '--remotes'])
                  .then(({ stdout }) => Number.parseInt(stdout, 10) || 0)
                  .catch(() => 0);

          const projectBase = compareProjectBase
            ? await (async () => {
                const project = await resolveProjectRepositoryForRead(
                  location.projectRoot,
                  location.projectRoot,
                  { timeoutMs: GIT_QUICK_TIMEOUT_MS },
                );
                if (!project.ok || project.commonDir !== repository.commonDir)
                  return null;
                try {
                  const symbolic = await git([
                    'symbolic-ref',
                    '--quiet',
                    'refs/remotes/origin/HEAD',
                  ]);
                  const ref = symbolic.stdout.trim();
                  if (!ref.startsWith('refs/remotes/origin/')) return null;
                  const tip = await git([
                    'rev-parse',
                    '--verify',
                    '--end-of-options',
                    `${ref}^{commit}`,
                  ]);
                  const commit = tip.stdout.trim();
                  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit))
                    return null;
                  const distance = await git([
                    'rev-list',
                    '--left-right',
                    '--count',
                    `HEAD...${commit}`,
                    '--',
                  ]);
                  const match = /^(\d+)\s+(\d+)$/.exec(distance.stdout.trim());
                  return match
                    ? { ref, ahead: Number(match[1]), behind: Number(match[2]) }
                    : null;
                } catch {
                  return null;
                }
              })()
            : undefined;

          return {
            isRepo: true,
            // The repo that actually contains the folder: for a path inside
            // a nested repo this is that nested repo's root, not the
            // workspace. Lets the UI know which repo the active path
            // belongs to.
            repoRoot: repository.top,
            ...versionControl,
            branch: branchOut.stdout.trim(),
            unpushed,
            changes,
            staged,
            unstaged,
            untracked,
            lastCommit,
            ahead,
            behind,
            ...(projectBase === undefined ? {} : { projectBase }),
            // Three states, never two: `unknown` is a read that could not
            // answer, and a surface that treated it as `absent` would take
            // Push away on no evidence (#1536 G5).
            remote: remotes.ok
              ? remotes.remotes.length > 0
                ? ('present' as const)
                : ('absent' as const)
              : ('unknown' as const),
          };
        },
      );
    } catch (e: unknown) {
      return gitFailure(c, e);
    }
  });

  app.get('/git/log', async (c) => {
    try {
      const location = await readLocation(
        c,
        c.req.query('projectSlug'),
        c.req.query('path'),
      );
      if (location instanceof Response) return location;

      // `git log -<n>` takes the number verbatim: a non-numeric or negative
      // count falls back to the default instead of reaching git as `-NaN` or
      // `--5`.
      const requestedCount = parseInt(c.req.query('count') || '5', 10);
      const count =
        Number.isInteger(requestedCount) && requestedCount >= 0
          ? Math.min(requestedCount, 20)
          : 5;
      // Non-repo: no commits. git/status drives the "not a git repository"
      // empty state; keep this shape an array for a stable contract.
      return await gitRead(c, location, [], async (repository) => {
        const raw = (
          await execGit(
            [
              ...repository.repoArgs,
              'log',
              `-${count}`,
              '--format=%H|%an|%ar|%s',
            ],
            {
              cwd: repository.top,
              encoding: 'utf-8',
              timeout: GIT_READ_TIMEOUT_MS,
            },
          )
        ).stdout;
        return raw
          .split('\n')
          .filter((l) => l.trim())
          .map((line) => {
            const parts = line.split('|');
            return {
              sha: parts[0].slice(0, 8),
              author: parts[1],
              relativeTime: parts[2],
              message: parts.slice(3).join('|'),
            };
          });
      });
    } catch (e: unknown) {
      return gitFailure(c, e);
    }
  });

  app.get('/git/diff', async (c) => {
    let shown:
      | Omit<Awaited<ReturnType<typeof readCommitFiles>>, 'changes'>
      | undefined;
    // For the whole answer, however often the repository has to be read.
    const deadline = Date.now() + CHANGES_DEADLINE_MS;
    // Only a caller that can say what is missing gets a partial patch.
    const nameUndrawn = c.req.query('undrawn') === 'named';
    try {
      const location = await readLocation(
        c,
        c.req.query('projectSlug'),
        c.req.query('path'),
      );
      if (location instanceof Response) return location;
      const jj = await jjWorkspace(location.target);
      if (jj && !jj.colocated)
        return c.json(
          {
            success: false,
            code: 'uses-jj',
            error:
              'This workspace uses jj. Run jj status or jj diff in Terminal to review changes.',
          },
          409,
        );
      // A multi-repo workspace root isn't itself a repo; return an empty diff
      // instead of letting `git diff` fail with "not a git repository".
      return await gitRead(
        c,
        location,
        { diff: '', files: [], nested: [], revision: null },
        async (repository) => {
          const list = () =>
            readCommitFiles(
              repository.top,
              async (args) =>
                (
                  await execGit([...repository.repoArgs, ...args], {
                    cwd: repository.top,
                    ...NAMES,
                    timeout: Math.max(
                      1,
                      Math.min(GIT_QUICK_TIMEOUT_MS, deadline - Date.now()),
                    ),
                    maxBuffer: 16 * 1024 * 1024,
                  })
                ).stdout,
            );
          for (let attempt = 1; ; attempt += 1) {
            const began = Date.now();
            // What Commit takes back. Read before the patch and after it: only
            // when both are the same did the patch show this list. If they
            // aren't, the older one stands here, and a commit from this answer
            // is refused rather than recording the unseen.
            const { changes, ...files } = await list();
            shown = files;
            const read = await readWorkspaceDiff(repository, undefined, {
              nameUndrawn,
              deadline: deadline - LIST_AGAIN_MS,
            });
            const changing =
              read.changing || (await list()).revision !== files.revision;
            // An agent writes there: once more, while there is time for it.
            const again = 2 * (Date.now() - began);
            if (changing && attempt < 3 && Date.now() + again < deadline)
              continue;
            if (!nameUndrawn) {
              if (changing) throw filesChanged();
              return { diff: read.diff, ...files };
            }
            const undrawn = new Map(read.undrawn);
            // Every file of the list is shown or named.
            for (const [name, status] of changes)
              if (
                // Added and removed again: nothing is left of it.
                status !== 'AD' &&
                !read.drawn.has(name) &&
                !undrawn.has(name)
              )
                undrawn.set(
                  name,
                  changing
                    ? 'changed'
                    : /^[MADRCT]/.test(status)
                      ? 'staged'
                      : 'unclear',
                );
            return {
              diff: read.diff,
              ...namedUndrawn(undrawn),
              ...(changing && { changing }),
              ...files,
            };
          }
        },
      );
    } catch (e: unknown) {
      const failure = gitFailure(c, e);
      // A patch Station cannot draw does not hide which files changed: they
      // can still be chosen and committed.
      return shown && failure.status === 400
        ? c.json(
            {
              success: false,
              error: errorMessage(e),
              code: 'patch-unavailable',
              ...shown,
            },
            400,
          )
        : failure;
    }
  });

  app.get('/git/branches', async (c) => {
    try {
      const location = await readLocation(
        c,
        c.req.query('projectSlug'),
        c.req.query('path'),
      );
      if (location instanceof Response) return location;
      return await gitRead(c, location, [], async (repository) => {
        const git = async (args: string[]) =>
          (
            await execGit([...repository.repoArgs, ...args], {
              cwd: repository.top,
              encoding: 'utf-8',
              timeout: GIT_READ_TIMEOUT_MS,
            })
          ).stdout;
        const [raw, elsewhere] = await Promise.all([
          git([
            'branch',
            '-a',
            '--format=%(refname:short)|%(objectname:short)|%(committerdate:relative)|%(HEAD)',
          ]),
          branchesOpenElsewhere(repository, git),
        ]);
        return raw
          .split('\n')
          .filter((l) => l.trim())
          .map((line) => {
            const [name, sha, date, head] = line.split('|');
            const folder = elsewhere.get(name.trim());
            return {
              name: name.trim(),
              sha,
              date,
              current: head?.trim() === '*',
              ...(folder && { openIn: folderName(folder) }),
            };
          });
      });
    } catch (e: unknown) {
      return gitFailure(c, e);
    }
  });

  app.get('/repos', async (c) => {
    codingOps.add(1, { operation: 'repos' });
    try {
      // realpath so discovered roots line up with git's --show-toplevel (which
      // resolves symlinks); lets the UI match the active file's repo to a row.
      // #2412: confined like every read. The one exception is the New
      // Project form, which asks whether a folder it is ABOUT to make a
      // Project holds repositories: that question has no Project to name,
      // and is answered for the operator in person only, never for a
      // request that may be an agent's (Station's internal principal reads
      // as the operator to `isOperatorInPerson` alone).
      const slug = c.req.query('projectSlug');
      let workspace: string;
      // The Project a found root must belong to for its branch to be read.
      // Without one (the New Project form) the folder being asked about
      // stands in for it: a repository found there must be that folder's own.
      let projectRoot: string;
      let worktrees: ProjectRepositoryReadOptions['registeredWorktrees'];
      if (!slug && isOperatorInPersonNotAgent(c.req.raw)) {
        const raw = c.req.query('path');
        if (!raw)
          return c.json({ success: false, error: 'path required' }, 400);
        try {
          workspace = realpathSync(resolve(expandTilde(raw)));
        } catch {
          return c.json(
            {
              success: false,
              error: 'That folder does not exist',
              code: 'folder-missing',
            },
            409,
          );
        }
        projectRoot = workspace;
      } else {
        const location = await readLocation(c, slug, c.req.query('path'));
        if (location instanceof Response) return location;
        workspace = location.target;
        projectRoot = location.projectRoot;
        worktrees = () => registeredWorktrees(c, location.projectRoot);
      }
      // Concurrent identical asks (per-prefix typing, double submits) share
      // one scan; the key carries the Project slug because the form path and
      // the Project path answer through different authority.
      const scanKey = `${slug ?? '\u0000form'}\u0000${projectRoot}\u0000${workspace}`;
      let scan = inFlightRepoScans.get(scanKey);
      if (!scan) {
        scan = scanWorkspaceRepos(
          projectRoot,
          workspace,
          worktrees,
          !!slug,
        ).finally(() => {
          inFlightRepoScans.delete(scanKey);
        });
        inFlightRepoScans.set(scanKey, scan);
      }
      // A rejected shared scan reaches every waiter here, inside the
      // handler's try, so each request still gets its own gitFailure answer.
      return c.json({ success: true, data: await scan });
    } catch (e: unknown) {
      return gitFailure(c, e);
    }
  });

  app.post('/git/checkout', validate(gitCheckoutSchema), async (c) => {
    codingOps.add(1, { operation: 'git-checkout' });
    try {
      const { projectSlug, path, branch, create } = getBody(c);
      const location = await writeLocation(c, projectSlug, path);
      if (location instanceof Response) return location;
      if (await jjWorkspace(location.target))
        return refusalResponse(c, { code: 'uses-jj' });
      // #2363: a branch name only. `.` would discard every change, and `-f`
      // or `--orphan=…` would be read as options.
      if (!(await isBranchName(location.target, branch))) {
        return c.json(
          {
            success: false,
            error: 'That is not a valid branch name',
            code: 'invalid-branch',
          },
          400,
        );
      }
      // The folder is member-writable: the repository git would discover
      // from it is not trusted (see `gitRead`), and a checkout through a
      // planted `.git` would move ANOTHER repository's HEAD and write its
      // files here. A write cannot be discarded as a read's output can, so
      // the repository is checked again immediately before git starts (the
      // checks themselves take several git calls), and its identity is
      // compared afterwards. A `.git` swapped in the moment between that
      // last check and git opening it is still followed.
      //
      // #2363: `checkout` runs smudge filters the repository's config
      // defines. git runs with Station's copy of that config as its common
      // directory (`git-read-repository.ts`), the copy that was judged, so
      // a config rewritten in place after the judgement is never read.
      let repository: LiveRepository | undefined;
      for (let attempt = 0; attempt < 3 && !repository; attempt += 1) {
        const opened = await openLiveRepository(
          location.projectRoot,
          location.target,
          {
            registeredWorktrees: () =>
              registeredWorktrees(c, location.projectRoot),
            timeoutMs: GIT_QUICK_TIMEOUT_MS,
          },
        );
        if (!opened.ok) {
          switch (opened.state) {
            case 'refused':
              return repositoryRefused(c, opened.reason);
            case 'config-refused':
              return c.json(
                {
                  success: false,
                  error: configRefusedMessage(opened.keys),
                  code: 'repository-config-refused',
                  keys: opened.keys,
                },
                409,
              );
            case 'config-unreadable':
              return c.json(
                {
                  success: false,
                  error: CONFIG_UNREADABLE_MESSAGE,
                  code: 'repository-config-unreadable',
                },
                409,
              );
            default:
              return c.json(
                {
                  success: false,
                  error: 'That folder is not in a git repository',
                  code: 'not-a-repository',
                },
                409,
              );
          }
        }
        if (await opened.repository.unchanged()) repository = opened.repository;
        else await opened.repository.dispose();
      }
      if (!repository) {
        return repositoryRefused(
          c,
          '.git kept changing while Station was checking it',
        );
      }
      try {
        const opts = {
          cwd: repository.top,
          encoding: 'utf-8' as const,
          windowsHide: true,
          timeout: GIT_CHECKOUT_TIMEOUT_MS,
          env: repository.env,
        };
        const { repoArgs } = repository;
        const holder =
          !create &&
          (
            await branchesOpenElsewhere(
              repository,
              async (args) =>
                (
                  await execGit([...repoArgs, ...args], opts)
                ).stdout,
            )
          ).get(branch);
        if (holder)
          return c.json(
            {
              success: false,
              error: `${branch} is already open in another folder: ${folderName(holder)}`,
              code: 'branch-open-elsewhere',
            },
            409,
          );
        if (await jjWorkspace(location.target))
          return refusalResponse(c, { code: 'uses-jj' });
        await execGit(
          [
            ...repoArgs,
            ...(create
              ? ['checkout', '-b', branch, 'HEAD', '--']
              : ['checkout', branch, '--']),
          ],
          opts,
        );
        // A write cannot be discarded, but it can be reported: if what was
        // checked is no longer the same files, the checkout may have landed
        // somewhere else, and nothing about it is echoed back.
        if (!(await repository.sameIdentity())) {
          return c.json(
            {
              success: false,
              error:
                'The repository changed while Station was checking out. The checkout may not have applied here; check the branch from a terminal',
              code: 'repository-changed-during-write',
            },
            409,
          );
        }
        const { stdout } = await execGit(
          [...repository.repoArgs, 'rev-parse', '--abbrev-ref', 'HEAD'],
          opts,
        );
        return c.json({ success: true, data: { branch: stdout.trim() } });
      } finally {
        await repository.dispose();
      }
    } catch (e: unknown) {
      return gitFailure(c, e);
    }
  });

  /**
   * Whether Git works here, and with `?install` how to get it. Without, it is
   * asked again and again while a person or a window installs it.
   */
  app.get('/git/ready', requireOperator('look for Git'), async (c) =>
    c.json({
      success: true,
      data:
        c.req.query('install') === undefined
          ? { ready: await gitIsReady() }
          : await readGitReadiness(),
    }),
  );

  /**
   * Only the folder the Changes view shows, and only when that is the
   * Project's own: a layout may show a folder inside it, and a history of the
   * whole Project would save files the person doesn't see there.
   */
  const mayTrack = requireOperator('track changes');
  /** The same person, and the same folder, asked again when it is about to be. */
  const stillTheirs = (c: Context, slug: string) => async (folder: string) => {
    const answer = await operatorOnly(
      deps.visibility,
      'track changes',
    )(async () => {
      const now = await writeLocation(c, slug, undefined);
      if (now instanceof Response) return now;
      return c.body(null, now.projectRoot === folder ? 204 : 409);
    })(c);
    return answer.status === 204;
  };
  app.get('/git/track-changes', mayTrack, async (c) => {
    const location = await readLocation(
      c,
      c.req.query('projectSlug'),
      c.req.query('path'),
    );
    if (location instanceof Response) return location;
    return c.json({
      success: true,
      data:
        deps.trackChanges && location.target === location.projectRoot
          ? await deps.trackChanges.offer(location.projectRoot)
          : { state: 'none' },
    });
  });

  app.post(
    '/git/track-changes',
    mayTrack,
    validate(trackChangesSchema),
    async (c) => {
      codingOps.add(1, { operation: 'git-track-changes' });
      const { projectSlug, path, fingerprint } = getBody(c);
      const location = await writeLocation(c, projectSlug, path);
      if (location instanceof Response) return location;
      return c.json({
        success: true,
        data:
          deps.trackChanges && location.target === location.projectRoot
            ? await deps.trackChanges.start(
                location.projectRoot,
                fingerprint,
                stillTheirs(c, projectSlug),
              )
            : { state: 'look-again', offer: { state: 'none' } },
      });
    },
  );

  app.delete(
    '/git/track-changes',
    mayTrack,
    validate(trackChangesSchema),
    async (c) => {
      codingOps.add(1, { operation: 'git-track-changes-undo' });
      const { projectSlug, path } = getBody(c);
      const location = await writeLocation(c, projectSlug, path);
      if (location instanceof Response) return location;
      return c.json({
        success: true,
        data:
          deps.trackChanges && location.target === location.projectRoot
            ? await deps.trackChanges.undo(
                location.projectRoot,
                stillTheirs(c, projectSlug),
              )
            : { state: 'not-possible' },
      });
    },
  );

  app.post(
    '/git/commit',
    requireOperator('commit from Station'),
    validate(gitCommitSchema),
    async (c) => {
      codingOps.add(1, { operation: 'git-commit' });
      const { projectSlug, path, message, revision, paths } = getBody(c);
      const repository = await projectRepository(c, projectSlug, path);
      if (repository instanceof Response) return repository;
      try {
        const outcome = await commitRepository(
          repository.root,
          message,
          { revision, paths },
          repository.scope,
        );
        if (!outcome.ok) return refusalResponse(c, outcome.refusal);
        return c.json({ success: true, data: outcome.value });
      } catch (e: unknown) {
        return commandFailure(c, e);
      }
    },
  );

  app.post(
    '/git/push',
    requireOperator('push from Station'),
    validate(gitPushSchema),
    async (c) => {
      codingOps.add(1, { operation: 'git-push' });
      const { projectSlug, path, remote, branch, setUpstream } = getBody(c);
      const repository = await projectRepository(c, projectSlug, path);
      if (repository instanceof Response) return repository;
      try {
        const outcome = await pushRepository(
          repository.root,
          { remote, branch, setUpstream },
          {
            ...repository.scope,
            allowFileProtocol: deps.testOnlyAllowFileTransport === true,
          },
        );
        if (!outcome.ok) return refusalResponse(c, outcome.refusal);
        return c.json({
          success: true,
          data: { output: outcome.value.output, remote: outcome.value.remote },
        });
      } catch (e: unknown) {
        return commandFailure(c, e);
      }
    },
  );

  /**
   * Runs a shell command as the operator (#2412). Threat model: whoever
   * reaches this runs anything this computer's account can, with its keys.
   * So besides the operate tier, a paired device needs the `coding:exec`
   * grant the operator gives it once (checked BEFORE the body is read, so a
   * refused caller learns nothing about the request shape), and the command
   * runs in the named Project's folder or one of its worktrees.
   */
  app.post('/exec', async (c, next) => {
    if (codingExecAllowed(c)) return next();
    codingOps.add(1, { operation: 'exec-refused' });
    return c.json(codingExecNotGranted(c.req.raw), 403);
  });
  app.post('/exec', validate(execCommandSchema), async (c) => {
    codingOps.add(1, { operation: 'exec' });
    try {
      const { projectSlug, command, cwd } = getBody(c);
      const location = await writeLocation(c, projectSlug, cwd);
      if (location instanceof Response) return location;
      const dir = location.target;
      const shell =
        process.platform === 'win32'
          ? (process.env.comspec ?? process.env.ComSpec ?? 'cmd.exe')
          : '/bin/sh';
      const args =
        process.platform === 'win32'
          ? ['/d', '/s', '/c', `"${command}"`]
          : ['-c', command];
      const result = await execFile(shell, args, {
        cwd: dir,
        // #6019 S3: the operator's command, never the server's credentials
        // or supervisor settings.
        env: childProcessEnvironment(),
        encoding: 'utf-8',
        timeout: 30000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        windowsVerbatimArguments: process.platform === 'win32',
      });
      return c.json({
        success: true,
        data: { stdout: result.stdout, stderr: result.stderr, exitCode: 0 },
      });
    } catch (e: unknown) {
      const execErr = e as {
        code?: number;
        status?: number;
      };
      return c.json({
        success: false,
        error: {
          code: 'command_failed',
          exitCode:
            typeof execErr.status === 'number'
              ? execErr.status
              : typeof execErr.code === 'number'
                ? execErr.code
                : 1,
        },
        // Do not send raw CLI stderr to a browser. It may contain absolute
        // paths, provider credentials, or the command's own secret output.
      });
    }
  });

  return app;
}
