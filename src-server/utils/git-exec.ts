/**
 * Central git execution helper.
 *
 * Every production git invocation MUST go through one of the helpers here, so
 * three things are applied uniformly:
 *
 * 1. ENVIRONMENT SCRUB. An inherited `GIT_DIR` / `GIT_WORK_TREE` silently
 *    retargets every spawned `git` at the wrong repository, which has caused
 *    real `core.bare` corruption of the surrounding checkout (archive#104).
 *    The same is true of `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`,
 *    `GIT_CONFIG_PARAMETERS` and the rest of `INHERITED_GIT_ENV`, so those
 *    are removed from what this process INHERITED. A caller may still pass
 *    one deliberately through `opts.env` (the checkpoint store uses a
 *    temporary `GIT_INDEX_FILE`); only `GIT_DIR`/`GIT_WORK_TREE` are refused
 *    even then.
 *
 * 2. HARDENING (#2363). A Project folder can be written by people other than
 *    the operator (a shared Project member, an agent session, a synced
 *    folder), and Station runs git in it as the operator, with the
 *    operator's keys. A repository's own `.git/config` must not be able to
 *    run a program or send the operator's credentials somewhere. Every call
 *    therefore carries command-line settings, which outrank every config
 *    file:
 *
 *    - `core.hooksPath` = the null device: NO repository hook runs, from
 *      `.git/hooks` or from the repository's own `core.hooksPath`. Even
 *      "read-only" commands write: `diff` refreshes the index and ran a
 *      planted `post-index-change` hook despite `GIT_OPTIONAL_LOCKS=0`;
 *      `checkout` and `worktree add` run `post-checkout`; ref updates run
 *      `reference-transaction`. The one opt-in is `operatorHooks`, for the
 *      operator-clicked Commit and Push, which run hooks as the operator's
 *      terminal would (owner decision on #2363).
 *    - `core.fsmonitor=false`: a repo-local fsmonitor hook would otherwise
 *      run on `git status`, which the Project page calls on mount.
 *    - NO SUBMODULE IS ENTERED OR REPORTED. `diff.ignoreSubmodules=all`,
 *      `status.submoduleSummary=false`, and
 *      `--ignore-submodules=all` forced onto `status` and every command that
 *      prints a diff (the flag, because a `.gitmodules`
 *      `submodule.<name>.ignore=none` outranks the setting). A nested
 *      repository's git directory and config are the member's own and
 *      nothing has checked them: with `diff.submodule=diff` or `log`, git
 *      runs ANOTHER git inside it, which ran that repository's
 *      `diff.external` and printed another repository's commits and file
 *      content through its `alternates`; and merely comparing a gitlink
 *      resolves the nested repository's HEAD, so a nested `.git` file naming
 *      another repository printed that repository's commit id (measured on
 *      git 2.50). So a changed submodule is not reported at all: Station
 *      shows nothing from inside one.
 *    - NO DIFF PROGRAM. `--no-ext-diff` and `--no-textconv` forced onto
 *      every command that prints a diff: a repository's `diff.external`,
 *      `diff.<driver>.command` and `diff.<driver>.textconv` never run,
 *      whatever its config says by the time git reads it. (Both flags are
 *      needed: `--no-ext-diff` alone still ran a textconv.)
 *    - `core.pager=cat`, `core.editor=true`: no pager or editor program from
 *      the repository (and `GIT_PAGER`/`GIT_EDITOR` are not inherited).
 *    - `core.sshCommand` = batch-mode ssh, doubled by `GIT_SSH_COMMAND`
 *      (the environment variable outranks config; the `-c` keeps the value
 *      should a tool drop the variable). Removing only one of the two
 *      leaves the other holding the line, deliberately. For a network
 *      command the variable carries the OPERATOR's choice instead, when
 *      they made one (see 3).
 *    - `protocol.allow=never` with https and ssh allowed. On its own that is
 *      NOT enough: a repo-local `protocol.ext.allow=always` outranks the
 *      general `protocol.allow`. `GIT_ALLOW_PROTOCOL=https:ssh` overrides
 *      every config file, and is the setting that actually holds the line
 *      against `ext::` (runs a command), `fd::` and `file://` (a push to a
 *      local path runs the TARGET repository's hooks). A plain local path is
 *      the `file` transport too. `allowFileProtocol` is the one opt-in; see
 *      {@link GitHardeningOptions}.
 *    - `safe.bareRepository=explicit`: a folder whose own files make it look
 *      like a bare repository is not treated as one by discovery.
 *    - `commit.gpgSign=false`, `tag.gpgSign=false`, `log.showSignature=false`:
 *      with signing and signature display off, nothing Station runs invokes
 *      `gpg.program`, so a repo-local program is never reached (an empty
 *      `gpg.program=` override would instead break the one commit that is
 *      meant to sign). The explicit operator commit opts back into the
 *      operator's own signing (`operatorSigning`), and that route refuses a
 *      repository whose own config sets any `gpg.*` key.
 *    - `diff.noprefix`, `diff.mnemonicPrefix`, `diff.srcPrefix` and
 *      `diff.dstPrefix` back to git's own `a/` and `b/`: a patch is read by
 *      programs here, which would take `w/src/a.txt` for the file's name.
 *    - `submodule.recurse=false`, `push.recurseSubmodules=no`,
 *      `fetch.recurseSubmodules=false`: git never walks into a submodule,
 *      whose config and hooks nothing here has looked at.
 *    - `GIT_TERMINAL_PROMPT=0` and an EMPTY `GIT_ASKPASS` (git then skips
 *      `core.askPass` as well).
 *    - `GIT_OPTIONAL_LOCKS=0`: `status` otherwise refreshes and rewrites
 *      the index opportunistically. It does not stop every index write
 *      (`diff` still refreshed it); the hooks setting above is what keeps
 *      a write from running anything.
 *
 *    - NO NETWORK AND NO CREDENTIAL HELPER, for every command that is not
 *      itself a network command (`NETWORK_SUBCOMMANDS`). A repository can
 *      declare itself a partial clone (`extensions.partialClone`, a promisor
 *      remote) with an object missing; ANY command that then touches that
 *      object (`diff`, `log`, `status`, `show`, `checkout`) "lazily" fetches
 *      it from the repository's own remote, and that fetch runs the
 *      repository's own `credential.helper`: a program, as the operator.
 *      Measured on git 2.50: `git diff` in such a repository ran the planted
 *      helper and connected to the planted address. Three settings, each of
 *      which stops it alone (measured the same way), all on the environment
 *      so the `git fetch` child git starts inherits them:
 *      - `GIT_ALLOW_PROTOCOL` naming no transport: the fetch is refused
 *        before any helper or connection ("transport 'https' not allowed").
 *        This one works on every git version, which is why there is no
 *        version check: the next two are not what holds the line on an old
 *        git.
 *      - `GIT_NO_LAZY_FETCH=1` (git 2.45 and later; older gits ignore it):
 *        the fetch is not attempted at all.
 *      - a command-scope `credential.helper=`: every helper collected from
 *        config files is dropped, the repository's included.
 *      The cost: in a GENUINE partial clone (`--filter=blob:none`), a
 *      command that needs an object git has not fetched yet fails instead of
 *      fetching it. Fetch it with a network command, or from a terminal.
 *      This is what makes a partial clone safe to READ, so the read refusal
 *      (`git-repository-config.ts`) does not refuse one.
 *
 *    `GIT_CONFIG_NOSYSTEM` is deliberately NOT set. The system file is not
 *    writable by anyone this defends against (writing it takes the
 *    operator's own account or an administrator's), and it carries settings
 *    git needs: Git for Windows keeps `core.autocrlf`, its TLS backend and
 *    its credential manager there, and Apple's Xcode git keeps `osxkeychain`
 *    in a distribution file that NOSYSTEM also drops. Setting it would make
 *    `status` report every CRLF checkout dirty on Windows and break https
 *    fetch and clone, for no gain against a Project member.
 *
 * 3. OPERATOR SETTINGS, for commands that can talk to a remote
 *    (`NETWORK_SUBCOMMANDS`). They are read with `git config --show-scope`
 *    IN THE SAME REPOSITORY the command runs in (same cwd, same `-C` or
 *    `--git-dir`), so a global `includeIf "gitdir:…"` selects the same
 *    work identity it would in a terminal; the repository's own scopes
 *    (`local`, `worktree`) and the command line are dropped.
 *    - Credentials: a command-scope `credential.helper=` (passed as
 *      `GIT_CONFIG_COUNT` pairs, see `credentialSettings`) clears every helper
 *      collected from config files, then the operator's
 *      `credential.*.helper|useHttpPath|username` settings are re-added in
 *      the order plain git reads them, empty resets included. So a
 *      repo-local `credential.helper=!cmd` never runs, and the operator's
 *      helpers (system, global, included, and Xcode's distribution file,
 *      which git reports as scope "unknown") run as in a terminal.
 *    - ssh: the operator's own `GIT_SSH_COMMAND` or `GIT_SSH` (this
 *      process's environment), else their own `core.sshCommand`, else
 *      batch-mode ssh (`operatorSshEnv`). A repo-local `core.sshCommand`
 *      is never used.
 *
 * What this layer does NOT do, stated so nobody assumes it does:
 * - It does not stop a repo-local clean/smudge filter or diff driver. Those
 *   are selected per file by `.gitattributes` and cannot be neutralized
 *   generically; the coding routes refuse such a repository instead
 *   (`git-repository-config.ts`), and so do checkpoint capture and restore
 *   (#2410) and worktree provisioning (#2411). A new caller that runs
 *   `status`, `diff`, `add` or `checkout` in a Project folder must apply
 *   the same refusal.
 * - It does not stop a repo-local `url.*.insteadOf` rewriting a remote to
 *   another https/ssh address. The coding push route refuses one.
 * - The operator's OWN global configuration applies, by design.
 */
import {
  type ExecFileSyncOptions,
  execFile,
  execFileSync,
  type SpawnOptions,
  spawn,
} from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitCommand } from '@kontourai/station-shared/git';
import {
  omitEnv,
  overlayEnv,
  readEnv,
} from '@kontourai/station-shared/git-no-global-config';
import { scrubBootInternalSecrets } from './child-process-environment.js';

import {
  OWN_PROCESS_GROUP,
  runInProcessGroup,
  stopProcessTree,
  trackGroup,
} from './process-group-exec.js';

export {
  killProcessTree as killGitProcessTree,
  stopLiveProcessGroups as stopLiveGitProcessGroups,
} from './process-group-exec.js';

/**
 * Inherited variables that would retarget or reconfigure a spawned git, or
 * replace one of the overrides (`GIT_PAGER` outranks `core.pager`). Removed
 * from what this process inherited; see the header. This is a FIXED list of
 * the variables known to matter (git reads many `GIT_*` variables; tracing
 * and similar ones are left alone), not a scrub of every `GIT_*` name.
 * `GIT_SSH`/`GIT_SSH_COMMAND` are the operator's own and are re-applied for
 * network commands only (`operatorSshEnv`).
 */
const INHERITED_GIT_ENV = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  // Legacy: `git config` reads it as `--file`, replacing every scope (the
  // repository's own included), whatever GIT_CONFIG_GLOBAL says.
  'GIT_CONFIG',
  'GIT_NAMESPACE',
  'GIT_CEILING_DIRECTORIES',
  'GIT_PAGER',
  'GIT_EDITOR',
  'GIT_SEQUENCE_EDITOR',
  'GIT_EXTERNAL_DIFF',
  'GIT_ATTR_SOURCE',
  'GIT_PROXY_COMMAND',
  'GIT_SSH',
  'GIT_SSH_COMMAND',
] as const;
/** Written for the upper-case spelling; `omitEnv` folds names on Windows. */
const INHERITED_GIT_CONFIG_PAIR = /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/;

/** Batch mode: never prompt, fail instead. */
const SSH_BATCH_COMMAND = 'ssh -o BatchMode=yes';

/** A hooks path with no hooks in it: git looks for `<path>/<hook>`, and
 * finds nothing under the null device. */
const HOOKS_DISABLED = process.platform === 'win32' ? 'NUL' : '/dev/null';

/**
 * Subcommands that print a diff. Each gets `--no-ext-diff`, `--no-textconv`
 * and `--ignore-submodules=all`; see the header.
 */
const DIFF_SUBCOMMANDS = new Set([
  'diff',
  'diff-files',
  'diff-index',
  'diff-tree',
  'log',
  'show',
  'whatchanged',
  'format-patch',
]);

const IGNORE_SUBMODULES = '--ignore-submodules=all';

/**
 * Subcommands that can reach a remote, and so need the operator's
 * credential helpers. `credential` consults the helpers directly; `remote`
 * because `remote update`/`remote show` fetch.
 */
const NETWORK_SUBCOMMANDS = new Set([
  'clone',
  'fetch',
  'pull',
  'push',
  'ls-remote',
  'remote',
  'submodule',
  'credential',
]);

export interface GitHardeningOptions {
  /**
   * Also allow git's `file` transport (local paths and `file://`). Every
   * caller that sets this says why at the call site. In production: cloning
   * or updating a PLUGIN from a local git path the operator, or a registry
   * the operator configured, named. Never a Project folder: a push to a
   * local path runs the target repository's hooks.
   */
  allowFileProtocol?: boolean;
  /**
   * Leave `commit.gpgSign` to the operator's own configuration instead of
   * forcing it off. ONLY for the explicit operator commit, which refuses a
   * repository whose own config sets any `gpg.*` key.
   */
  operatorSigning?: boolean;
  /**
   * Run the repository's hooks (its `.git/hooks`, or its own
   * `core.hooksPath`, such as husky's). Every other call runs with hooks
   * off. ONLY for the operator-clicked Commit and Push, which behave as
   * `git commit`/`git push` in the operator's terminal would (owner
   * decision on #2363).
   */
  operatorHooks?: boolean;
  /**
   * The program file of Station's own copy of GitHub's tool, to answer for
   * github.com in this one command. For a clone or a push the operator asked
   * for: that copy is never named in the operator's own Git settings. An entry of
   * theirs for exactly that address wins.
   */
  githubTool?: string;
}

/**
 * The environment for a spawned git (or a tool, such as `gh`, that runs git
 * to discover a repository). `extra` is layered over the scrubbed inherited
 * environment; `GIT_DIR`/`GIT_WORK_TREE` are removed even from `extra`, so
 * git always discovers the repository from its `cwd` or an explicit
 * `--git-dir`, and so is the legacy `GIT_CONFIG`, which would make
 * `git config` read one file instead of the repository's own scopes.
 */
export function gitEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Names are compared the way the host compares them: on Windows
  // `git_config_parameters` is `GIT_CONFIG_PARAMETERS`, so every spelling goes.
  const inherited = omitEnv(process.env, INHERITED_GIT_ENV, [
    INHERITED_GIT_CONFIG_PAIR,
  ]);
  const env = scrubBootInternalSecrets(overlayEnv(inherited, extra ?? {}));
  return omitEnv(env, ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_CONFIG']);
}

/** {@link gitEnv} plus the hardening variables. Applied last, so no
 * caller-supplied `env` can undo them. */
export function hardenedGitEnv(
  extra?: NodeJS.ProcessEnv,
  options: GitHardeningOptions = {},
): NodeJS.ProcessEnv {
  return overlayEnv(gitEnv(extra), {
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    GIT_SSH_COMMAND: SSH_BATCH_COMMAND,
    // No opportunistic index write, so a read-only `status` never writes
    // the index and never runs a planted `post-index-change` hook.
    GIT_OPTIONAL_LOCKS: '0',
    GIT_ALLOW_PROTOCOL: options.allowFileProtocol
      ? 'https:ssh:file'
      : 'https:ssh',
  });
}

/** A `GIT_ALLOW_PROTOCOL` value that names no transport git has. */
const NO_TRANSPORT = 'none';

/**
 * The environment for a command that is not a network command: no transport,
 * no lazy fetch. See "NO NETWORK AND NO CREDENTIAL HELPER" in the header.
 */
const LOCAL_ONLY_ENV: NodeJS.ProcessEnv = {
  GIT_ALLOW_PROTOCOL: NO_TRANSPORT,
  GIT_NO_LAZY_FETCH: '1',
};

/**
 * The `-c key=value` settings every git call carries. See the header.
 * `network` is whether the command may talk to a remote; without it no
 * transport is allowed at all.
 */
function hardeningSettings(
  options: GitHardeningOptions,
  network: boolean,
): string[] {
  return [
    ...(options.operatorHooks ? [] : [`core.hooksPath=${HOOKS_DISABLED}`]),
    'diff.ignoreSubmodules=all',
    // Whoever reads a patch takes the names behind `a/` and `b/`. A person may
    // have git write others for their own eyes.
    'diff.noprefix=false',
    'diff.mnemonicPrefix=false',
    'diff.srcPrefix=a/',
    'diff.dstPrefix=b/',
    'status.submoduleSummary=false',
    'core.fsmonitor=false',
    'core.pager=cat',
    'core.editor=true',
    `core.sshCommand=${SSH_BATCH_COMMAND}`,
    'safe.bareRepository=explicit',
    'log.showSignature=false',
    ...(options.operatorSigning
      ? []
      : ['commit.gpgSign=false', 'tag.gpgSign=false']),
    'submodule.recurse=false',
    'push.recurseSubmodules=no',
    'fetch.recurseSubmodules=false',
    'protocol.allow=never',
    ...(network
      ? [
          'protocol.https.allow=always',
          'protocol.ssh.allow=always',
          ...(options.allowFileProtocol ? ['protocol.file.allow=always'] : []),
        ]
      : []),
  ];
}

/** Global options that take a separate value, so the value is not the verb. */
const GLOBAL_OPTIONS_WITH_VALUE = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
]);

/** The git subcommand in `args` (the first non-option argument). */
export function gitSubcommand(args: readonly string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (GLOBAL_OPTIONS_WITH_VALUE.has(arg)) {
      index += 1;
      continue;
    }
    if (arg.startsWith('-')) continue;
    return arg;
  }
  return undefined;
}

const OPERATOR_NETWORK_KEYS =
  '^(credential\\.(.*\\.)?(helper|usehttppath|username)|core\\.sshcommand)$';
const REPOSITORY_SCOPES = new Set(['local', 'worktree', 'command']);

/** The operator's own settings that matter to a network command. */
interface OperatorNetworkSettings {
  /** `key=value` credential settings, in the order git reads them. */
  credentials: string[];
  /** The operator's own `core.sshCommand`, if any (last one wins). */
  sshCommand?: string;
}

/** Parses `git config --show-scope --null --get-regexp`, dropping the
 * repository's and the command line's scopes. */
function parseOperatorSettings(stdout: string): OperatorNetworkSettings {
  const tokens = stdout.split('\0');
  const settings: OperatorNetworkSettings = { credentials: [] };
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    const scope = tokens[index];
    const record = tokens[index + 1];
    if (REPOSITORY_SCOPES.has(scope)) continue;
    const newline = record.indexOf('\n');
    // A key with no value at all is a bare boolean, not a setting we use.
    if (newline <= 0) continue;
    const key = record.slice(0, newline);
    const value = record.slice(newline + 1);
    if (key.toLowerCase() === 'core.sshcommand') settings.sshCommand = value;
    else settings.credentials.push(`${key}=${value}`);
  }
  return settings;
}

/** The global options (`-C`, `--git-dir`, …) before the subcommand. */
function globalOptions(args: readonly string[]): string[] {
  const verb = gitSubcommand(args);
  const index = verb === undefined ? args.length : args.indexOf(verb);
  return args.slice(0, index).filter((arg, i, all) => {
    // `-c key=value` pairs are the caller's own settings, not a location.
    return arg !== '-c' && all[i - 1] !== '-c';
  });
}

/**
 * Reads the operator's credential and ssh settings AS GIT WOULD SEE THEM FOR
 * THIS COMMAND: in the same directory, with the same `--git-dir`/`-C`, so a
 * global `includeIf "gitdir:…"` (a work identity's helper) applies exactly
 * as it does in a terminal. The repository's own scopes are dropped. The
 * read runs with the hardening settings (hooks off, no fsmonitor), and
 * `git config` itself runs no filter, hook or helper.
 */
function operatorReadArgs(args: readonly string[]): string[] {
  return hardenedArgs(
    [
      ...globalOptions(args),
      'config',
      '--show-scope',
      '--null',
      '--get-regexp',
      OPERATOR_NETWORK_KEYS,
    ],
    {},
  );
}

/** The git a call with `env` starts; none on a Mac without developer tools. */
function startedGit(env?: NodeJS.ProcessEnv): string {
  return gitCommand(env ? { ...process.env, ...env } : process.env);
}

async function queryOperatorSettings(
  args: readonly string[],
  cwd: string | URL | undefined,
  env?: NodeJS.ProcessEnv,
): Promise<OperatorNetworkSettings> {
  const { stdout } = await runInProcessGroup(
    startedGit(env),
    operatorReadArgs(args),
    {
      cwd,
      // The caller's own environment, so a command run with no global
      // configuration (`NO_GLOBAL_GIT_CONFIG_ENV`) does not read the account's
      // files here either.
      env: hardenedGitEnv(env),
      timeout: 5000,
    },
  );
  return parseOperatorSettings(stdout);
}

/**
 * The helpers the operator's own Git settings name for exactly each of these
 * addresses, in git's order; an empty one cancels those before it. A general
 * `credential.helper`, such as the Mac's keychain, is not among them.
 * `undefined`: the settings could not be read, which is not "none".
 */
export async function readAddressCredentialHelpers(
  addresses: readonly string[],
): Promise<string[][] | undefined> {
  try {
    const { credentials } = await queryOperatorSettings([], tmpdir());
    return addresses.map((address) =>
      credentials.flatMap((setting) => {
        const [prefix] = /^credential\.(.*?)\/?\.helper=/i.exec(setting) ?? [];
        return prefix &&
          prefix.slice('credential.'.length).replace(/\/?\.helper=$/i, '') ===
            address
          ? [setting.slice(prefix.length)]
          : [];
      }),
    );
  } catch (error) {
    // Git's own answer for "no such setting".
    return (error as { code?: unknown } | undefined)?.code === 1
      ? addresses.map(() => [])
      : undefined;
  }
}

async function readOperatorSettings(
  args: readonly string[],
  cwd: string | URL | undefined,
  env?: NodeJS.ProcessEnv,
): Promise<OperatorNetworkSettings> {
  try {
    return await queryOperatorSettings(args, cwd, env);
  } catch {
    // Exit 1: none set. Anything else: the command then runs with no
    // helper and fails to authenticate, which is safe.
    return { credentials: [] };
  }
}

function readOperatorSettingsSync(
  args: readonly string[],
  cwd: string | URL | undefined,
  env?: NodeJS.ProcessEnv,
): OperatorNetworkSettings {
  try {
    const stdout = execFileSync(startedGit(env), operatorReadArgs(args), {
      cwd,
      env: hardenedGitEnv(env),
      encoding: 'utf-8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return parseOperatorSettings(stdout);
  } catch {
    return { credentials: [] };
  }
}

function toConfigArgs(settings: readonly string[]): string[] {
  return settings.flatMap((setting) => ['-c', setting]);
}

/**
 * Full argv for a call: the hardening settings, then the caller's args,
 * with the submodule and diff-program flags forced onto the commands they
 * apply to (a caller's own `--ignore-submodules` is replaced).
 */
function hardenedArgs(
  args: readonly string[],
  options: GitHardeningOptions,
): string[] {
  let command = [...args];
  const verb = gitSubcommand(command);
  if (verb !== undefined && (verb === 'status' || DIFF_SUBCOMMANDS.has(verb))) {
    const at = command.indexOf(verb);
    // Options end at `--`; a path after it may be named like the flag.
    const end = command.indexOf('--', at);
    const options = command
      .slice(at + 1, end === -1 ? undefined : end)
      .filter((arg) => !arg.startsWith('--ignore-submodules'));
    command = [
      ...command.slice(0, at + 1),
      IGNORE_SUBMODULES,
      ...(verb === 'status' ? [] : ['--no-ext-diff', '--no-textconv']),
      ...options,
      ...(end === -1 ? [] : command.slice(end)),
    ];
  }
  return [
    ...toConfigArgs(
      hardeningSettings(
        options,
        verb !== undefined && NETWORK_SUBCOMMANDS.has(verb),
      ),
    ),
    ...command,
  ];
}

/**
 * The operator's ssh choice, for a network command, in git's own order:
 * `GIT_SSH_COMMAND`, then `GIT_SSH`, from THIS process's environment (the
 * operator's), then the operator's own `core.sshCommand`, else batch-mode
 * ssh. A repository's `core.sshCommand` never gets a say: the environment
 * variable set here outranks every config file.
 */
/** POSIX single-quoting, which git's `sh -c` for `GIT_SSH_COMMAND` reads. */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function operatorSshEnv(settings: OperatorNetworkSettings): NodeJS.ProcessEnv {
  const inheritedCommand = process.env.GIT_SSH_COMMAND;
  if (inheritedCommand) return { GIT_SSH_COMMAND: inheritedCommand };
  const inheritedProgram = process.env.GIT_SSH;
  if (inheritedProgram) {
    // `GIT_SSH` ranks BELOW `core.sshCommand` in git, so the batch-mode
    // `-c core.sshCommand` would silently replace it. Carried as
    // `GIT_SSH_COMMAND` (which outranks config) naming the same program,
    // shell-quoted; git's ssh-variant detection (plink, tortoiseplink)
    // reads the program name either way.
    return { GIT_SSH_COMMAND: shellQuote(inheritedProgram) };
  }
  return { GIT_SSH_COMMAND: settings.sshCommand ?? SSH_BATCH_COMMAND };
}

/**
 * The ssh choice for a network command (`operatorSshEnv`); for any other
 * command (`settings` is null), no transport and no lazy fetch.
 */
function networkEnv(
  settings: OperatorNetworkSettings | null,
): NodeJS.ProcessEnv {
  if (settings === null) return LOCAL_ONLY_ENV;
  return operatorSshEnv(settings);
}

/**
 * Appends `key=value` settings to `env` as `GIT_CONFIG_COUNT`/`KEY_n`/
 * `VALUE_n` pairs, after any pairs `env` already carries. git reads them as
 * command-line scope, exactly like `-c`, in order; and they reach every git
 * a tool spawns, which `-c` in that tool's argv could not.
 */
function appendConfigPairs(
  env: NodeJS.ProcessEnv,
  settings: readonly string[],
): NodeJS.ProcessEnv {
  if (settings.length === 0) return env;
  const existing = Number.parseInt(readEnv(env, 'GIT_CONFIG_COUNT') ?? '0', 10);
  const start = Number.isInteger(existing) && existing > 0 ? existing : 0;
  const added: NodeJS.ProcessEnv = {
    GIT_CONFIG_COUNT: String(start + settings.length),
  };
  settings.forEach((setting, offset) => {
    const equals = setting.indexOf('=');
    added[`GIT_CONFIG_KEY_${start + offset}`] = setting.slice(0, equals);
    added[`GIT_CONFIG_VALUE_${start + offset}`] = setting.slice(equals + 1);
  });
  return overlayEnv(env, added);
}

/**
 * The credential settings for a command: a `credential.helper=` that clears
 * every helper collected from config files (including the repository's),
 * then, for a network command only, the operator's own. Passed as
 * environment pairs rather than argv because a failed command's error
 * message quotes its argv, and a helper setting can carry a token; and so
 * that a git this git starts (a lazy fetch) reads them too.
 */
function credentialSettings(
  settings: OperatorNetworkSettings | null,
  { githubTool }: GitHardeningOptions = {},
): string[] {
  const operators = settings?.credentials ?? [];
  const github = 'credential.https://github.com.helper=';
  const lendTool =
    settings !== null &&
    githubTool !== undefined &&
    !operators.some((setting) =>
      /^credential\.https:\/\/github\.com\/?\.helper=/i.test(setting),
    );
  return [
    'credential.helper=',
    ...operators,
    // The empty one first, as the tool itself sets it up: only it answers.
    ...(lendTool
      ? [github, `${github}!${shellQuote(githubTool)} auth git-credential`]
      : []),
  ];
}

function needsOperatorSettings(args: readonly string[]): boolean {
  const verb = gitSubcommand(args);
  return verb !== undefined && NETWORK_SUBCOMMANDS.has(verb);
}

/** Merges, deleting the keys whose value is `undefined`. A later layer
 * replaces every spelling of a name an earlier one set (Windows folds case). */
function mergeEnv(...layers: NodeJS.ProcessEnv[]): NodeJS.ProcessEnv {
  let env: NodeJS.ProcessEnv = {};
  for (const layer of layers) env = overlayEnv(env, layer);
  return env;
}

type Hardened<T> = T & { hardening?: GitHardeningOptions };

/**
 * What `execGit` and `execGitContextCommand` honour. Deliberately narrow:
 * the process-group runner decodes output as UTF-8 and stops a call only by
 * its own deadline, so `encoding` other than UTF-8, `killSignal` and an
 * `AbortSignal` are not accepted rather than silently ignored. `maxBuffer`
 * bounds bytes on each of stdout and stderr. `input` is written to stdin
 * (only `execGit` accepts it); without it stdin is the null device.
 */
export interface GitRunOptions {
  /** Current caller authority, checked before setup and again at process launch. */
  assertCurrent?: () => void;
  cwd?: string | URL;
  env?: NodeJS.ProcessEnv;
  timeout?: number;
  maxBuffer?: number;
  input?: Buffer | string;
  /** `latin1` keeps every byte, for names that may be no text. */
  encoding?: 'utf8' | 'utf-8' | 'latin1';
  windowsHide?: boolean;
}

function splitHardening<T extends object>(
  opts: Hardened<T>,
): [T, GitHardeningOptions] {
  const { hardening, ...rest } = opts;
  return [rest as T, hardening ?? {}];
}

/** Promisified `execFile('git', …)`, scrubbed and hardened (see header). */
export async function execGit(
  args: string[],
  opts: Hardened<GitRunOptions> = {},
): Promise<{ stdout: string; stderr: string }> {
  const [execOptions, hardening] = splitHardening(opts);
  execOptions.assertCurrent?.();
  const operator = needsOperatorSettings(args)
    ? await readOperatorSettings(args, execOptions.cwd, execOptions.env)
    : null;
  execOptions.assertCurrent?.();
  return runInProcessGroup(
    startedGit(execOptions.env),
    hardenedArgs(args, hardening),
    {
      cwd: execOptions.cwd,
      timeout: execOptions.timeout,
      maxBuffer: execOptions.maxBuffer,
      ...(execOptions.encoding === 'latin1' ? { encoding: 'latin1' } : {}),
      input: execOptions.input,
      env: appendConfigPairs(
        mergeEnv(
          hardenedGitEnv(execOptions.env, hardening),
          networkEnv(operator),
        ),
        credentialSettings(operator, hardening),
      ),
    },
  );
}

/**
 * Command execution for tools (such as `gh` and `glab`) which run git
 * themselves. Two defences:
 * - The tool runs in a FRESH EMPTY directory, removed afterwards, never in
 *   a Project folder: every call names its repository (`--repo`) and the
 *   branch it means (`--head`), so the tool has no reason to inspect a
 *   checkout, and none to inspect. (`gh pr create` without `--head` runs its
 *   own `git status` in its cwd, which a submodule's config can steer.)
 * - Any git it does spawn inherits the scrubbed environment, the hardening
 *   variables, and the hardening settings as `GIT_CONFIG_COUNT` pairs (git
 *   reads them like `-c`), appended after pairs the caller passed.
 * The tool runs in its own process group, killed as a group on the deadline.
 */
export async function execGitContextCommand(
  command: string,
  args: string[],
  opts: Omit<GitRunOptions, 'cwd' | 'input'> & { signal?: AbortSignal } = {},
): Promise<{ stdout: string; stderr: string }> {
  const neutral = await mkdtemp(join(tmpdir(), 'station-git-tool-'));
  try {
    return await runInProcessGroup(command, args, {
      cwd: neutral,
      timeout: opts.timeout,
      maxBuffer: opts.maxBuffer,
      ...(opts.signal ? { signal: opts.signal } : {}),
      env: appendConfigPairs(
        hardenedGitEnv(opts.env),
        hardeningSettings({}, true),
      ),
    });
  } finally {
    await rm(neutral, { recursive: true, force: true });
  }
}

/** Whether this computer has a git Station can run. */
export type GitPresence = 'ready' | 'not_installed' | 'error';

/**
 * Asks the git a call would start (`startedGit`), so on a Mac without Apple's
 * developer tools this starts nothing, however often it is asked: starting
 * `/usr/bin/git` there would open Apple's install window every time.
 */
export function readGitPresence(signal?: AbortSignal): Promise<GitPresence> {
  return new Promise((resolve) => {
    execFile(
      startedGit(),
      ['--version'],
      { windowsHide: true, timeout: 1_500, ...(signal ? { signal } : {}) },
      (error) =>
        resolve(
          !error
            ? 'ready'
            : error.code === 'ENOENT'
              ? 'not_installed'
              : 'error',
        ),
    );
  });
}

/** `execFileSync('git', …)`, scrubbed and hardened (see header). */
export function execGitSync(
  args: string[],
  opts: Hardened<ExecFileSyncOptions> = {},
): string | Buffer {
  const [execOptions, hardening] = splitHardening(opts);
  const operator = needsOperatorSettings(args)
    ? readOperatorSettingsSync(args, execOptions.cwd, execOptions.env)
    : null;
  return execFileSync(
    startedGit(execOptions.env),
    hardenedArgs(args, hardening),
    {
      ...execOptions,
      env: appendConfigPairs(
        mergeEnv(
          hardenedGitEnv(execOptions.env, hardening),
          networkEnv(operator),
        ),
        credentialSettings(operator, hardening),
      ),
      windowsHide: true,
    },
  );
}

/** `spawn('git', …)`, scrubbed and hardened (see header). */
export function spawnGit(
  args: string[],
  opts: Hardened<SpawnOptions> & Pick<GitRunOptions, 'assertCurrent'> = {},
) {
  const { assertCurrent, ...options } = opts;
  const [spawnOptions, hardening] = splitHardening(options);
  assertCurrent?.();
  const operator = needsOperatorSettings(args)
    ? readOperatorSettingsSync(args, spawnOptions.cwd, spawnOptions.env)
    : null;
  assertCurrent?.();
  // Its own process group, so a caller that stops it can stop everything
  // under it (`killGitProcessTree`).
  return trackGroup(
    spawn(startedGit(spawnOptions.env), hardenedArgs(args, hardening), {
      detached: OWN_PROCESS_GROUP,
      ...spawnOptions,
      env: appendConfigPairs(
        mergeEnv(
          hardenedGitEnv(spawnOptions.env, hardening),
          networkEnv(operator),
        ),
        credentialSettings(operator, hardening),
      ),
      windowsHide: true,
    }),
  );
}

/** A clone that ended without success. */
export class GitCloneIncomplete extends Error {
  constructor(
    /**
     * The host git had no sign-in at all for. The only thing taken from its
     * output: the rest can hold an address with a password in it.
     */
    readonly noSignInFor?: string,
  ) {
    super('Git clone did not complete.');
  }
}

const CLONE_OUTPUT_KEPT = 8 * 1024;

function hostWithoutSignIn(output: string): string | undefined {
  const address =
    /could not read (?:Username|Password) for '(https:\/\/[^'\s]+)'/.exec(
      output,
    )?.[1];
  try {
    return address && new URL(address).hostname;
  } catch {
    return undefined;
  }
}

/** A clone whose caller owns the child and can cancel it explicitly. */
export function spawnCancellableGit(
  args: string[],
  {
    timeout,
    ...options
  }: Hardened<Pick<GitRunOptions, 'assertCurrent' | 'cwd' | 'env' | 'timeout'>>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const child = spawnGit(args, {
    ...options,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let output = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-CLONE_OUTPUT_KEPT);
  });
  const completed = new Promise<void>((resolve, reject) => {
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      stopProcessTree(child, { onlyWhileRunning: true });
      // Nothing a stopped clone still holds open may delay its end.
      child.stderr?.destroy();
    };
    const deadline = timeout ? setTimeout(stop, timeout) : undefined;
    const release = () => {
      clearTimeout(deadline);
      signal.removeEventListener('abort', stop);
    };
    child.once('error', (error) => {
      release();
      reject(error);
    });
    child.once('close', (code) => {
      release();
      if (code === 0 && !stopped) resolve();
      else
        reject(
          new GitCloneIncomplete(
            stopped ? undefined : hostWithoutSignIn(output),
          ),
        );
    });
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
  });
  return { child, completed };
}

/**
 * True when `source` names a repository on this machine (a path, or
 * `file://`) rather than an https, ssh or scp-style remote. For the callers
 * that may clone from a local path the operator named, so they can opt into
 * the `file` transport for exactly that case.
 */
export function isLocalGitSource(source: string): boolean {
  if (/^file:\/\//i.test(source)) return true;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(source)) return false;
  if (/^[A-Za-z][A-Za-z0-9+.-]*::/.test(source)) return false; // remote helper
  if (process.platform === 'win32' && /^[A-Za-z]:[\\/]/.test(source)) {
    return true;
  }
  // scp-style `[user@]host:path`; a path with a colon after a slash is local.
  return !/^[^/:]+:/.test(source);
}
