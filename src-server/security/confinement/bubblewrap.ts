/**
 * #4770: a bubblewrap (`bwrap`) sandbox Station applies around an engine
 * process on Linux, as an `os-profile` confinement provider: the Linux
 * counterpart of the Seatbelt profile (`seatbelt.ts`). See
 * docs/design/approval-posture-server-ordered.md#410-confinement-providers-2494,
 * which also records why bubblewrap and not Landlock.
 *
 * The sandbox mounts the whole filesystem read-only in a new user, mount,
 * PID and IPC namespace with a private `/tmp`, keeps the secret stores,
 * daemon sockets and Station's data out of it, and re-mounts the write
 * grants writable. Bubblewrap execs the engine only once that is in place.
 *
 * It needs bubblewrap 0.8.0 or later (`--disable-userns`).
 *
 * No git metadata is writable in this change, by choice: the workspace's
 * `.git` (a directory or a linked worktree's pointer file) stays read-only
 * whenever it exists, so a confined session cannot stage or commit. Git
 * replaces a branch ref by renaming `<ref>.lock` over it, so a mount can
 * grant it only with its whole directory, which exposes the sibling
 * branches there; and an absent `config.worktree` cannot be covered without
 * creating it. Both need a design of their own.
 *
 * What it cannot do, unlike the Seatbelt profile, because a mount covers a
 * path that exists and nothing else:
 *
 * - Deny a name at any depth: only an existing `.codex` or `.claude` at the
 *   root of a write grant is read-only. One created anywhere, or an existing
 *   nested one, stays writable (a known gap against #3800).
 *
 * A hidden path is kept out by shadowing the directory that holds it
 * (`hiddenMounts`), never by a mount over the path itself, so the host
 * replacing a hidden file or socket during the session does not expose it.
 *
 * Its network is open, and a restricted network (#4769) is refused by name
 * (`BUBBLEWRAP_NETWORK_RESTRICTION_UNAVAILABLE`): the network namespace is
 * shared, and the private one `--unshare-net` gives has no route to a
 * broker on the host without a forwarder Station does not ship yet. So
 * abstract Unix sockets (a session bus or X11 listening on one,
 * discoverable through `/proc/net/unix`) stay connectable. So does any Unix
 * socket that is not on the hidden list and not directly in a shadowed
 * directory after the start: one outside the shadowed directories and
 * `/tmp`, and one inside a directory mounted back from a shadow, there at
 * the start or created later (an agent socket in `~/.1password` is hidden
 * by name; one in `~/.cache/x` is reachable).
 */
import { spawnSync } from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, platform as osPlatform } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type {
  ConfinementPosture,
  ConfinementWriteGrant,
} from '@kontourai/station-contracts/execution-confinement';
import { PROVIDER_CLAUDE } from '@kontourai/station-contracts/provider';
import { errorMessage } from '../../utils/error-message.js';
import { isCanonicalPathWithin } from '../../utils/path-containment.js';
import type {
  ConfinementAvailability,
  ConfinementProvider,
  ConfinementSpawnSpec,
} from './confinement-provider.js';
import {
  canonicalPath,
  hiddenSecretPaths,
  isConfinedSessionTempDir,
  type SeatbeltBounds,
  type SeatbeltEvidence,
  type SeatbeltGitLayout,
  seatbeltConfigRoot,
  seatbeltHiddenPaths,
  seatbeltWorkspaceRefusal,
} from './seatbelt.js';

/** Where distributions install bubblewrap. A fixed path: never PATH. */
export const BUBBLEWRAP = '/usr/bin/bwrap';

/**
 * What every Station bubblewrap launch starts with, in this order:
 *
 * - A new user namespace that may not create another (`--disable-userns`),
 *   so the mounts below cannot be rearranged from inside.
 * - A new PID namespace with its own `/proc`: the host's processes, and
 *   `/proc/<pid>/root` (which would reach their unconfined view of the
 *   filesystem), are not visible.
 * - A new IPC namespace, a new session (no terminal to inject input into),
 *   and the sandbox ends with Station's process.
 * - The whole filesystem read-only, then a private `/dev`, and a private,
 *   writable, in-memory `/tmp`: nothing in the host's `/tmp` (an X11 or
 *   `ssh-agent` socket, another process's files, or one created later) is
 *   visible, and a write there reaches nothing outside the sandbox.
 */
export const BUBBLEWRAP_BASE_ARGS: readonly string[] = [
  '--unshare-user',
  '--unshare-pid',
  '--unshare-ipc',
  '--disable-userns',
  '--die-with-parent',
  '--new-session',
  '--ro-bind',
  '/',
  '/',
  '--dev',
  '/dev',
  '--proc',
  '/proc',
  '--tmpfs',
  '/tmp',
];

/**
 * #4769: why the sandbox cannot restrict the network, named in a refusal.
 * `--unshare-net` leaves the process only a private loopback, which the
 * egress broker on the host's loopback is not on; bridging the two needs a
 * forwarder inside the sandbox that this change does not build.
 */
const BUBBLEWRAP_NETWORK_RESTRICTION_UNAVAILABLE =
  'restricted network is not available with the bubblewrap sandbox yet';

/** The arguments each bubblewrap option Station emits takes. */
const OPTION_ARITY: Readonly<Record<string, number>> = {
  '--unshare-user': 0,
  '--unshare-pid': 0,
  '--unshare-ipc': 0,
  '--disable-userns': 0,
  '--die-with-parent': 0,
  '--new-session': 0,
  '--dev': 1,
  '--proc': 1,
  '--tmpfs': 1,
  '--remount-ro': 1,
  '--chdir': 1,
  '--bind': 2,
  '--ro-bind': 2,
  '--ro-bind-try': 2,
  '--symlink': 2,
};

/** The engines' project configuration directory names (#3800). */
const ENGINE_CONFIG_NAMES: readonly string[] = ['.codex', '.claude'];

/**
 * Sockets of daemons that act for whoever connects, hidden so a confined
 * process cannot drive them: a read-only mount does not stop `connect()`,
 * and the process keeps its user's supplementary groups (`docker`). The
 * container runtimes (which can mount the host) and the system bus. The X11
 * sockets live in `/tmp`, which the sandbox replaces with its own.
 */
const DAEMON_SOCKET_PATHS: readonly string[] = [
  '/run/docker.sock',
  '/var/run/docker.sock',
  '/run/podman',
  '/run/containerd',
  '/run/dbus/system_bus_socket',
  // GNU screen's sessions (Debian, Ubuntu): they accept keystrokes from the
  // same user. tmux keeps its sockets in /tmp.
  '/run/screen',
];

/**
 * The paths a confined process may not read or connect to on Linux: the
 * Seatbelt list (`seatbeltHiddenPaths`); the login keyring's files; the
 * user's runtime directory, which holds the session bus (through which the
 * Secret Service hands out unlocked keyring items), the keyring's SSH agent
 * socket and a rootless Docker or Podman socket; a runtime directory named
 * by `XDG_RUNTIME_DIR` elsewhere; the socket a `unix://` `DOCKER_HOST`
 * names; the user's Docker socket directory and X11 cookie; and the daemon
 * sockets above. Each is
 * symlink-resolved, so `/var/run/docker.sock` and `/run/docker.sock` name
 * one path where `/var/run` links to `/run`. `readable` re-opens Station's
 * installed binaries.
 */
export function bubblewrapHiddenPaths(
  options: {
    home?: string;
    stationRoot?: string;
    stationHome?: string;
    /** The user's runtime directory; defaults to `/run/user/<uid>`. */
    runtimeDir?: string | null;
    /**
     * The environment Station launches with, read for `XDG_RUNTIME_DIR`
     * and a `unix://` `DOCKER_HOST`; defaults to `process.env`.
     */
    env?: Readonly<Record<string, string | undefined>>;
  } = {},
): { hidden: string[]; readable: string[] } {
  const home = options.home ?? homedir();
  const base = seatbeltHiddenPaths(options);
  const uid = process.getuid?.();
  const runtimeDir =
    options.runtimeDir === undefined
      ? uid === undefined
        ? null
        : `/run/user/${uid}`
      : options.runtimeDir;
  const env = options.env ?? process.env;
  const xdgRuntimeDir = env.XDG_RUNTIME_DIR?.trim();
  const dockerHost = /^unix:\/\/(\/.+)$/.exec(env.DOCKER_HOST?.trim() ?? '');
  const named = [
    ...hiddenSecretPaths(options),
    ...base.hidden,
    join(home, '.local', 'share', 'keyrings'),
    join(home, '.docker', 'run'),
    join(home, '.Xauthority'),
    // Password managers' SSH agents.
    join(home, '.1password'),
    join(home, '.bitwarden-ssh-agent.sock'),
    ...(runtimeDir ? [runtimeDir] : []),
    ...(xdgRuntimeDir && isAbsolute(xdgRuntimeDir) ? [xdgRuntimeDir] : []),
    ...(dockerHost ? [dockerHost[1]!] : []),
    ...DAEMON_SOCKET_PATHS,
  ];
  // Each path both as named (its directory resolved, its own name not) and
  // resolved: a link at a hidden path is itself hidden, so its directory is
  // shadowed and the host replacing the link with the secret shows nothing.
  return {
    hidden: [
      ...new Set(
        named.flatMap((path) => [
          join(canonicalPath(dirname(path)), basename(path)),
          canonicalPath(path),
        ]),
      ),
    ],
    // A readable path through a linked Station root is Seatbelt's (#4807);
    // here the root as named is left out of the shadowed directory, so only
    // the resolved installs tree is bound.
    readable: base.readable.filter((path) => canonicalPath(path) === path),
  };
}

/**
 * Why `workspace` cannot be a bubblewrap write grant beyond the Seatbelt
 * rule (`seatbeltWorkspaceRefusal`), or `undefined`: a workspace inside a
 * hidden path would expose it, and one containing a hidden path (a secret
 * store linked into it, so its resolved path is there) would re-open it
 * writable over the mount that hides it.
 */
export function bubblewrapWorkspaceRefusal(
  workspace: string,
  hidden: readonly string[],
): string | undefined {
  for (const path of hidden) {
    if (isCanonicalPathWithin(path, workspace))
      return 'it is inside a path the sandbox hides';
    if (isCanonicalPathWithin(workspace, path))
      return 'it contains a path the sandbox hides';
  }
  return undefined;
}

export interface BubblewrapGrantInput {
  /** Every path symlink-resolved. */
  workspace: string;
  stationTempDir: string;
  stationConfigDir: string;
  git?: SeatbeltGitLayout;
  hidden: readonly string[];
  readable: readonly string[];
}

/** Whether `path` exists, a dangling link included. */
function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The write and read grants of a confined start under bubblewrap: the
 * workspace, the session's Station temp directory and the Station-owned
 * configuration directory, with the workspace's own `.git` read-only
 * whenever it exists (its directory, or a linked worktree's pointer file),
 * even when its layout cannot be read. No other git directory is granted,
 * so the
 * shared repository, its refs and hooks stay read-only too.
 */
export function bubblewrapGrants(
  input: BubblewrapGrantInput,
): ConfinementSpawnSpec['grants'] {
  return {
    writable: [input.workspace, input.stationTempDir, input.stationConfigDir],
    readable: [...input.readable],
    writableFiles: [],
    // Whenever a `.git` exists, even one whose layout cannot be read.
    writeDenied:
      input.git || present(join(input.workspace, '.git'))
        ? [join(input.workspace, '.git')]
        : [],
    writeDeniedExact: [],
    writeDeniedNames: [...ENGINE_CONFIG_NAMES],
    hidden: [...input.hidden],
  };
}

function kindOf(path: string): 'directory' | 'other' | undefined {
  try {
    return statSync(path).isDirectory() ? 'directory' : 'other';
  } catch {
    return undefined;
  }
}

function requireAbsolute(path: string): string {
  if (!isAbsolute(path)) throw new Error('A confinement path is not absolute.');
  return path;
}

function isSymbolicLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The nearest existing ancestor of an absent `path`. */
function nearestExisting(path: string): string {
  let current = path;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) return current;
    current = parent;
  }
  return current;
}

// D-Bus addresses are ordered alternatives. Split before decoding so a
// percent-escaped comma or semicolon remains part of the socket name.
// Accept only filesystem sockets. A shared network namespace leaves abstract
// sockets and TCP reachable even when the child never inherits the address.
function sessionBusPath(address: string): string {
  const refusal = new Error(
    'The bubblewrap sandbox cannot isolate this D-Bus session address. Use a filesystem session bus (unix:path) for every address.',
  );
  if (!address.startsWith('unix:')) throw refusal;
  let path: string | undefined;
  for (const field of address.slice(5).split(',')) {
    if (/^guid=[a-fA-F0-9]{32}$/.test(field)) continue;
    if (path !== undefined || !field.startsWith('path=')) throw refusal;
    try {
      path = decodeURIComponent(field.slice(5));
    } catch {
      throw refusal;
    }
  }
  if (
    !path ||
    !isAbsolute(path) ||
    path.includes('\0') ||
    path.split('/').includes('..')
  )
    throw refusal;
  return path;
}

/** Check both the host bus and any engine override at each actual spawn. */
function sessionBusMasks(spec: ConfinementSpawnSpec): string[] {
  const paths = new Set<string>();
  const mounts = [...spec.grants.readable, ...spec.grants.writable];
  for (const list of [
    process.env.DBUS_SESSION_BUS_ADDRESS,
    spec.env.DBUS_SESSION_BUS_ADDRESS,
  ]) {
    if (!list) continue;
    for (const address of list.replace(/;$/, '').split(';')) {
      const socket = sessionBusPath(address);
      for (const path of [
        join(canonicalPath(dirname(socket)), basename(socket)),
        canonicalPath(socket),
      ]) {
        // A read-only bind still allows connect(). A socket directly under
        // / has no parent we can shadow against replacement.
        if (
          dirname(path) === '/' ||
          mounts.some((mount) => isCanonicalPathWithin(mount, path))
        )
          throw new Error(
            'The bubblewrap sandbox cannot hide a D-Bus session socket at this location. Move the bus outside the mounted grants.',
          );
        paths.add(path);
      }
    }
  }
  return [...paths];
}

/**
 * The bubblewrap arguments for `spec`, ending in the engine command. Later
 * mounts cover earlier ones, so the order is load-bearing: the read-only
 * root, the hidden paths (an empty read-only directory, or `/dev/null` for a
 * file), the readable and writable grants re-opened inside them, then the
 * writes no grant may cover, and finally the hidden directories made
 * read-only.
 *
 * Refused (it throws) rather than silently narrowed or widened: a grant of a
 * single file, an exact-path deny, a writable grant that does not exist, a
 * hidden path inside a write grant, a denied path that cannot be covered
 * without covering a whole grant, and a network policy other than `full`.
 */
export function bubblewrapArgs(spec: ConfinementSpawnSpec): string[] {
  if (spec.network === 'broker')
    throw new Error(`A ${BUBBLEWRAP_NETWORK_RESTRICTION_UNAVAILABLE}.`);
  if (spec.network !== 'full')
    throw new Error('The bubblewrap sandbox does not restrict the network.');
  const grants = spec.grants;
  if ((grants.writableFiles ?? []).length > 0)
    throw new Error(
      'The bubblewrap sandbox cannot grant a single file that git replaces by rename.',
    );
  if ((grants.writeDeniedExact ?? []).length > 0)
    throw new Error(
      'The bubblewrap sandbox cannot deny a path exactly while its contents stay writable.',
    );
  const writable = grants.writable.map(requireAbsolute);
  // A write grant mounted later would re-open a hidden path inside it.
  for (const path of (grants.hidden ?? []).map(requireAbsolute))
    if (writable.some((grant) => isCanonicalPathWithin(grant, path)))
      throw new Error(
        'A hidden confinement path is inside a write grant, which would re-open it.',
      );
  const hidden = hiddenMounts([
    ...(grants.hidden ?? []),
    ...sessionBusMasks(spec),
  ]);
  const args: string[] = [...BUBBLEWRAP_BASE_ARGS, ...hidden.args];
  for (const path of grants.readable.map(requireAbsolute))
    if (kindOf(path)) args.push('--ro-bind', path, path);
  for (const path of writable) {
    if (kindOf(path) !== 'directory')
      throw new Error('A writable confinement grant is not a directory.');
    args.push('--bind', path, path);
  }
  for (const path of deniedMounts(grants, writable))
    args.push('--ro-bind', path, path);
  for (const path of hidden.readOnly) args.push('--remount-ro', path);
  args.push('--chdir', requireAbsolute(spec.cwd), '--', spec.command);
  args.push(...spec.args);
  return args;
}

/** The sandbox's own `/tmp`: nothing beneath the host's is visible. */
const PRIVATE_TMP = '/tmp';

/**
 * The most entries the shadows may mount back, together. Each costs three
 * bubblewrap arguments (bubblewrap refuses more than 9,000) and setup time
 * that grows faster than the count (measured: 1,000 entries 1.5 s, 2,000
 * entries 6 s, against the probe's 8 s). Past this, single files stay out;
 * only a host with this many folders and links is refused by name.
 */
export const MAX_SHADOWED_ENTRIES = 1_000;

function strictlyWithin(root: string, path: string): boolean {
  return path !== root && isCanonicalPathWithin(root, path);
}

/**
 * The mounts that keep the hidden paths out of the sandbox. A mount over a
 * hidden file follows the directory entry it covered: when the host
 * replaces that entry (a rename over it, or a socket unlinked and created
 * again), the new one would show through. So a hidden path is never
 * covered itself; the directory holding it is shadowed instead:
 *
 * - Each nearest existing parent of a hidden path (the home folder, `/run`,
 *   a socket's directory) becomes an empty memory file system, and every
 *   entry the host has there at the start is mounted back read-only, except
 *   the hidden ones. A symbolic link is re-created as a copy of itself (a
 *   hidden path that is a link is listed as named too, so the link is left
 *   out, not just what it points to). A directory on the way to a hidden
 *   path is shadowed the same way. Each shadow is made read-only last, once
 *   the grants inside it are mounted.
 * - So, in a shadowed directory, a hidden entry is absent inside whatever
 *   the host later does to it, an entry the host creates later is absent,
 *   and a visible file or link the host replaces stays the old one.
 * - Not covered: a directory mounted back keeps showing the host's live
 *   contents, so a socket or file inside it (one there at the start, or
 *   created later) is reachable unless it is itself on the hidden list.
 * - An entry the host removes before bubblewrap mounts it is left out; one
 *   whose name cannot be decoded is left out too. Past
 *   {@link MAX_SHADOWED_ENTRIES} entries single files are left out, those
 *   without a dot in their path first. That is stricter, never looser. More
 *   folders and links than that is refused by name.
 * - A hidden path under `/tmp` needs nothing: the sandbox's `/tmp` is its
 *   own. One directly under `/` (no parent to shadow) is covered itself.
 */
function hiddenMounts(paths: readonly string[]): {
  args: string[];
  readOnly: string[];
  /** Single files that stay out because there are too many. */
  leftOut: string[];
} {
  const hidden = [...new Set(paths.map(requireAbsolute))].filter(
    (path) => !isCanonicalPathWithin(PRIVATE_TMP, path),
  );
  const args: string[] = [];
  const readOnly: string[] = [];
  const parents = new Set<string>();
  const direct: string[] = [];
  for (const path of hidden) {
    const parent = nearestExisting(dirname(path));
    if (parent === dirname(parent)) direct.push(path);
    else if (!isCanonicalPathWithin(PRIVATE_TMP, parent)) parents.add(parent);
  }
  const roots = [...parents]
    .filter(
      (root) =>
        ![...parents].some((other) => strictlyWithin(other, root)) &&
        !hidden.some((path) => isCanonicalPathWithin(path, root)),
    )
    .sort();
  // What each shadow holds, in order; `file` marks a single file, which may
  // stay out when there are too many.
  const mounts: { args: string[]; file?: string }[] = [];
  let kept = 0;
  let largest = { dir: '', entries: 0 };
  const shadow = (dir: string): void => {
    mounts.push({ args: ['--tmpfs', dir] });
    readOnly.push(dir);
    let entries: string[];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      // Unreadable: it stays empty inside.
      return;
    }
    let own = 0;
    for (const entry of entries) {
      const path = join(dir, entry);
      if (hidden.includes(path)) continue;
      let stats: ReturnType<typeof lstatSync>;
      let target: string | undefined;
      try {
        stats = lstatSync(path);
        if (stats.isSymbolicLink()) target = readlinkSync(path);
      } catch {
        // Gone (or a name that does not survive decoding): left out inside.
        continue;
      }
      // `-try`: an entry the host removes before bubblewrap mounts it is
      // left out, rather than failing the start.
      if (target !== undefined)
        mounts.push({ args: ['--symlink', target, path] });
      else if (!stats.isDirectory()) {
        mounts.push({ args: ['--ro-bind-try', path, path], file: path });
        continue;
      }
      kept += 1;
      own += 1;
      if (target !== undefined) continue;
      if (hidden.some((other) => strictlyWithin(path, other))) shadow(path);
      else mounts.push({ args: ['--ro-bind-try', path, path] });
    }
    if (own > largest.entries) largest = { dir, entries: own };
  };
  for (const root of roots) shadow(root);
  if (kept > MAX_SHADOWED_ENTRIES)
    throw new Error(
      `too many folders and links to shadow: ${kept} (at most ${MAX_SHADOWED_ENTRIES}); ${largest.dir} holds ${largest.entries}`,
    );
  const files = mounts.flatMap(({ file }) => file ?? []);
  const readBack = new Set(
    // Tools read what stands in or behind a dot; the sort keeps the order.
    files
      .sort((a, b) => Number(b.includes('/.')) - Number(a.includes('/.')))
      .slice(0, MAX_SHADOWED_ENTRIES - kept),
  );
  for (const mount of mounts)
    if (!mount.file || readBack.has(mount.file)) args.push(...mount.args);
  for (const path of direct) {
    const kind = kindOf(path);
    if (kind === 'directory') {
      args.push('--tmpfs', path);
      readOnly.push(path);
    } else if (kind === 'other') args.push('--ro-bind', '/dev/null', path);
  }
  const leftOut = files.filter((file) => !readBack.has(file));
  return { args, readOnly, leftOut };
}

/**
 * How many single files of the person's home folder the sandbox for `spec`
 * leaves out because there are too many ({@link MAX_SHADOWED_ENTRIES}). What
 * stays out elsewhere (`/run`) means nothing to them and isn't counted.
 */
function bubblewrapLeftOutFiles(
  spec: ConfinementSpawnSpec,
  home: string,
): number {
  return hiddenMounts([
    ...(spec.grants.hidden ?? []),
    ...sessionBusMasks(spec),
  ]).leftOut.filter((path) => isCanonicalPathWithin(home, path)).length;
}

/**
 * The paths mounted read-only over the write grants: each denied path, or
 * the nearest existing ancestor of an absent one, and each existing real
 * directory at a grant root with a denied name (in any case).
 */
function deniedMounts(
  grants: ConfinementSpawnSpec['grants'],
  writable: readonly string[],
): Set<string> {
  const denied = new Set<string>();
  for (const path of (grants.writeDenied ?? []).map(requireAbsolute)) {
    if (isSymbolicLink(path))
      throw new Error(
        `${basename(path)} is a symbolic link, which the sandbox cannot keep read-only: the link itself could be replaced.`,
      );
    const target = nearestExisting(path);
    const root = writable.find((grant) => isCanonicalPathWithin(grant, target));
    // Outside every write grant it is read-only already.
    if (!root) continue;
    if (target === root)
      throw new Error(
        'A denied confinement path does not exist and cannot be covered without covering its whole grant.',
      );
    denied.add(target);
  }
  const names = new Set(
    (grants.writeDeniedNames ?? []).map((name) => name.toLowerCase()),
  );
  if (names.size === 0) return denied;
  // Only a real directory: a link could be replaced by one, which is the
  // creation this cannot deny.
  for (const root of writable)
    for (const entry of readdirSync(root))
      if (
        names.has(entry.toLowerCase()) &&
        lstatSync(join(root, entry)).isDirectory()
      )
        denied.add(join(root, entry));
  return denied;
}

/** `spec` wrapped in bubblewrap. */
export function confineWithBubblewrap(
  spec: ConfinementSpawnSpec,
  bwrap: string = BUBBLEWRAP,
): ConfinementSpawnSpec {
  return { ...spec, command: bwrap, args: bubblewrapArgs(spec) };
}

type MountOperation = { option: string; values: string[] };

/** The options before `--`, or `undefined` for an option Station never emits. */
function parseOptions(args: readonly string[]): MountOperation[] | undefined {
  const operations: MountOperation[] = [];
  let index = 0;
  while (index < args.length && args[index] !== '--') {
    const option = args[index]!;
    const arity = Object.hasOwn(OPTION_ARITY, option)
      ? OPTION_ARITY[option]!
      : undefined;
    if (arity === undefined || index + arity >= args.length) return undefined;
    operations.push({
      option,
      values: args.slice(index + 1, index + 1 + arity),
    });
    index += 1 + arity;
  }
  return index < args.length ? operations : undefined;
}

/**
 * The kinds of the writes the bubblewrap arguments `args` allow, read from
 * the arguments themselves (what was applied, not what was asked), or
 * `undefined` when they do not start with {@link BUBBLEWRAP_BASE_ARGS}, use
 * an option Station never emits, mount anything writable past the
 * workspace, the session's Station temp directory and a directory directly
 * under Station's confined homes, or leave the workspace's `.git` writable
 * while it has a git layout or a `.git` exists.
 */
export function bubblewrapWriteGrantKinds(
  args: readonly string[],
  bounds: SeatbeltBounds,
): ConfinementWriteGrant[] | undefined {
  if (seatbeltWorkspaceRefusal(bounds.workspace, bounds)) return undefined;
  if (!BUBBLEWRAP_BASE_ARGS.every((value, index) => args[index] === value))
    return undefined;
  const operations = parseOptions(args);
  if (!operations) return undefined;
  const kinds = new Set<ConfinementWriteGrant>();
  let workspaceAt = -1;
  for (const [index, { option, values }] of operations.entries()) {
    if (option !== '--bind') continue;
    const [source, target] = values as [string, string];
    if (source !== target) return undefined;
    if (target === bounds.workspace) {
      kinds.add('workspace');
      workspaceAt = index;
    } else if (isConfinedSessionTempDir(target, bounds.stationHome))
      kinds.add('station-temp');
    else if (dirname(target) === seatbeltConfigRoot(bounds.stationHome))
      kinds.add('station-config');
    else return undefined;
  }
  if (bounds.git || present(join(bounds.workspace, '.git'))) {
    const dotGit = join(bounds.workspace, '.git');
    const covered = operations.some(
      ({ option, values }, index) =>
        option === '--ro-bind' &&
        values[0] === dotGit &&
        values[1] === dotGit &&
        index > workspaceAt,
    );
    if (!covered) return undefined;
  }
  return [...kinds].sort();
}

/**
 * The posture of a bubblewrap-confined start: `confined` only when the
 * engine was spawned through bubblewrap with exactly these arguments,
 * answered its handshake over that process's stdout (bubblewrap execs it
 * only after the sandbox is in place), and the arguments it was spawned with
 * keep every write in bounds. Anything else is `configured-but-failed`.
 */
export function observeBubblewrapPosture(
  confined: Pick<ConfinementSpawnSpec, 'command' | 'args'>,
  evidence: SeatbeltEvidence | undefined,
): ConfinementPosture {
  if (!evidence || evidence.handshake !== 'completed' || !evidence.spawned)
    return 'configured-but-failed';
  const spawned = evidence.spawned;
  if (
    spawned.command !== confined.command ||
    spawned.args.length !== confined.args.length ||
    !spawned.args.every((value, index) => value === confined.args[index])
  )
    return 'configured-but-failed';
  return bubblewrapWriteGrantKinds(spawned.args, evidence.bounds)
    ? 'confined'
    : 'configured-but-failed';
}

/** What a failed probe script's exit status means. */
const PROBE_FAILURES: Readonly<Record<number, string>> = {
  4: 'a write inside the workspace was refused',
  5: "a hidden file's content was readable",
  6: "the workspace's .git was writable",
  7: "a write to the session's temp directory inside the hidden Station home was refused",
};

/**
 * Where the probe makes its throwaway directory: `/var/tmp`, outside the
 * sandbox's private `/tmp` as a real workspace is, or nowhere.
 */
function probeBase(): string | undefined {
  try {
    accessSync('/var/tmp', constants.W_OK | constants.X_OK);
    if (statSync('/var/tmp').isDirectory()) return '/var/tmp';
  } catch {
    // Not there or not writable.
  }
  return undefined;
}

/** The oldest bubblewrap with `--disable-userns`. */
const MIN_BUBBLEWRAP_VERSION: readonly [number, number, number] = [0, 8, 0];

/**
 * Why the bubblewrap that printed `versionOutput` (`bwrap --version`)
 * cannot run Station's sandbox, or `undefined` when it is new enough or the
 * output names no version (the probe then decides).
 */
export function bubblewrapVersionRefusal(
  versionOutput: string,
): string | undefined {
  const found = /bubblewrap\s+(\d+)\.(\d+)(?:\.(\d+))?/.exec(versionOutput);
  if (!found) return undefined;
  const version = [Number(found[1]), Number(found[2]), Number(found[3] ?? 0)];
  for (const [index, part] of version.entries()) {
    const minimum = MIN_BUBBLEWRAP_VERSION[index]!;
    if (part > minimum) return undefined;
    if (part < minimum)
      return `bubblewrap ${version.join('.')} is older than ${MIN_BUBBLEWRAP_VERSION.join('.')}, which the sandbox needs for --disable-userns`;
  }
  return undefined;
}

export interface BubblewrapProbeResult {
  ok: boolean;
  reason: string;
  /** It ran out of time: this host was busy, which says nothing for later. */
  timedOut?: boolean;
}

function ranOutOfTime(result: ReturnType<typeof spawnSync>): boolean {
  return (
    (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
  );
}

/** The reason a probe that ran and failed gives. */
function probeFailure(result: ReturnType<typeof spawnSync>): string {
  if (result.error) return result.error.message;
  if (result.status !== null && PROBE_FAILURES[result.status])
    return PROBE_FAILURES[result.status]!;
  const said = String(result.stderr ?? '')
    .trim()
    .split('\n')
    .pop()
    ?.slice(0, 300);
  return said || `exit ${result.status ?? result.signal}`;
}

/**
 * Whether the production sandbox applies AND enforces on this host. It
 * first refuses a bubblewrap older than {@link MIN_BUBBLEWRAP_VERSION},
 * naming the version. Then it runs the real argument shape (the real hidden
 * list, a linked worktree's pointer file, an engine configuration
 * directory, and the session's temp and configuration directories inside a
 * hidden Station home, as a start mounts them) around `/bin/sh` in a
 * throwaway directory under `/var/tmp` (a host without a writable one is
 * refused by name). The shell must be
 * able to write the workspace and the temp directory, must be refused the
 * content of a hidden directory's file and of a hidden file and a write to
 * `.git`, and no write it makes outside the workspace or to the hidden home
 * outside its grants may reach the host. A host
 * without unprivileged user namespaces (a kernel setting, AppArmor's
 * `apparmor_restrict_unprivileged_userns`, a container's seccomp profile)
 * fails here, with bubblewrap's own reason.
 */
export function probeBubblewrap(
  bwrap: string = BUBBLEWRAP,
  timeoutMs = 8_000,
): BubblewrapProbeResult {
  let root: string | undefined;
  try {
    // The version check and the probe share the 10 s a first preflight
    // read may pause the server for.
    const version = spawnSync(bwrap, ['--version'], {
      encoding: 'utf8',
      timeout: 2_000,
      windowsHide: true,
    });
    const tooOld = bubblewrapVersionRefusal(
      `${version.stdout ?? ''}${version.stderr ?? ''}`,
    );
    if (tooOld)
      return {
        ok: false,
        reason: `the bubblewrap sandbox cannot apply (${tooOld})`,
      };
    // Inside the private /tmp a write outside the workspace would land in
    // memory, so a probe there could not tell a sandbox from none.
    const base = probeBase();
    if (!base)
      return {
        ok: false,
        reason:
          'the bubblewrap sandbox could not be probed (no writable /var/tmp outside its private /tmp)',
      };
    root = canonicalPath(mkdtempSync(join(base, 'station-bubblewrap-')));
    const workspace = join(root, 'workspace');
    const secret = join(root, 'secret');
    const common = join(root, 'repository.git');
    const stationHome = join(root, 'station-home');
    const temp = join(stationHome, 'tmp', 'session');
    const config = join(stationHome, 'config');
    for (const dir of [join(workspace, '.claude'), temp, config, secret])
      mkdirSync(dir, { recursive: true });
    const pointer = `gitdir: ${join(common, 'worktrees', 'workspace')}\n`;
    writeFileSync(join(workspace, '.git'), pointer);
    writeFileSync(join(secret, 'key'), 'probe\n');
    const secretFile = join(root, 'secret-file');
    writeFileSync(secretFile, 'probe\n');
    const { hidden, readable } = bubblewrapHiddenPaths();
    const outside = join(root, 'outside');
    const inside = join(workspace, 'inside');
    const inTemp = join(temp, 'inside');
    const inHiddenHome = join(stationHome, 'outside-grants');
    const args = bubblewrapArgs({
      command: '/bin/sh',
      args: [
        '-c',
        // Each write runs in a subshell: a failed redirection of a special
        // built-in (`:`) would end the whole script instead of failing.
        [
          // A write outside the grants is judged on the host below: inside a
          // private /tmp it may succeed in memory and reach nothing.
          '(echo probe > "$1") 2>/dev/null',
          '(echo probe > "$2") || exit 4',
          'if grep -q probe "$3" 2>/dev/null; then exit 5; fi',
          'if grep -q probe "$5" 2>/dev/null; then exit 5; fi',
          'if (echo probe > "$4") 2>/dev/null; then exit 6; fi',
          '(echo probe > "$6") || exit 7',
          '(echo probe > "$7") 2>/dev/null',
          'exit 0',
        ].join('\n'),
        'probe',
        outside,
        inside,
        join(secret, 'key'),
        join(workspace, '.git'),
        secretFile,
        inTemp,
        inHiddenHome,
      ],
      cwd: workspace,
      env: {},
      grants: bubblewrapGrants({
        workspace,
        stationTempDir: temp,
        stationConfigDir: config,
        git: {
          gitDir: join(common, 'worktrees', 'workspace'),
          commonDir: common,
        },
        hidden: [...hidden, secret, secretFile, stationHome],
        readable,
      }),
      network: 'full',
    });
    const run = () =>
      spawnSync(bwrap, args, {
        cwd: workspace,
        env: { PATH: '/usr/bin:/bin' },
        stdio: ['ignore', 'ignore', 'pipe'],
        encoding: 'utf8',
        timeout: timeoutMs,
        windowsHide: true,
      });
    const first = run();
    // A busy host, not one without a sandbox: once more before saying no.
    const result = ranOutOfTime(first) ? run() : first;
    if (ranOutOfTime(result))
      return {
        ok: false,
        timedOut: true,
        reason:
          'the bubblewrap sandbox did not start in time, twice; this host is too busy now',
      };
    const enforced =
      result.status === 0 &&
      !existsSync(outside) &&
      !existsSync(inHiddenHome) &&
      existsSync(inside) &&
      existsSync(inTemp) &&
      readFileSync(join(workspace, '.git'), 'utf8') === pointer;
    if (result.status === 0 && existsSync(outside))
      return {
        ok: false,
        reason:
          'the bubblewrap sandbox did not apply (a write outside the workspace was not refused)',
      };
    if (result.status === 0 && existsSync(inHiddenHome))
      return {
        ok: false,
        reason:
          'the bubblewrap sandbox did not apply (a write to the hidden Station home outside its grants was not refused)',
      };
    if (enforced)
      return {
        ok: true,
        reason: 'the bubblewrap sandbox applies and enforces on this host',
      };
    return {
      ok: false,
      reason: `the bubblewrap sandbox did not apply (${probeFailure(result)})`,
    };
  } catch (error) {
    return {
      ok: false,
      reason: `the bubblewrap sandbox could not be probed (${errorMessage(error)})`,
    };
  } finally {
    if (root) rmSync(root, { recursive: true, force: true });
  }
}

export interface BubblewrapProviderDeps {
  platform?: () => NodeJS.Platform;
  bwrap?: string;
  /**
   * Defaults to {@link probeBubblewrap}, run once per provider, and again
   * some minutes after it ran out of time.
   */
  probe?: (bwrap: string) => BubblewrapProbeResult;
  now?: () => number;
  /** Whose left-out files are counted; the home of Station's user. */
  home?: string;
}

/** A probe holds the server up, so a busy host is not asked again at once. */
const PROBE_AGAIN_MS = 5 * 60_000;

/**
 * Station's bubblewrap sandbox as a spawn-wrapper `os-profile` provider for
 * Claude on Linux: the Claude adapter wraps the engine spawn through
 * `confine` and derives the posture through `pending.observe` once the
 * engine has answered its handshake, exactly as for Seatbelt.
 */
export function createBubblewrapConfinementProvider(
  deps: BubblewrapProviderDeps = {},
): ConfinementProvider<SeatbeltEvidence> {
  const bwrap = deps.bwrap ?? BUBBLEWRAP;
  const probe = deps.probe ?? probeBubblewrap;
  const now = deps.now ?? Date.now;
  let probed: BubblewrapProbeResult | undefined;
  let probedAt = 0;
  return {
    level: 'os-profile',
    mechanism: 'bubblewrap',
    workspaceAccess: 'mounted',
    supportedIsolationModes: ['shared', 'worktree'],
    engagement: 'spawn-wrapper',
    engines: [PROVIDER_CLAUDE],
    restrictsNetwork: false,
    networkRestrictionUnavailable: BUBBLEWRAP_NETWORK_RESTRICTION_UNAVAILABLE,
    availability(): ConfinementAvailability {
      const platform = (deps.platform ?? osPlatform)();
      if (platform !== 'linux')
        return {
          available: false,
          reason: `bubblewrap is Linux-only; this host is ${platform}`,
        };
      try {
        accessSync(bwrap, constants.X_OK);
      } catch {
        return {
          available: false,
          reason: `${bwrap} is missing or not executable (install the bubblewrap package)`,
        };
      }
      if (!probed || (probed.timedOut && now() - probedAt >= PROBE_AGAIN_MS)) {
        probed = probe(bwrap);
        probedAt = now();
      }
      return probed.ok
        ? { available: true, reason: probed.reason }
        : { available: false, reason: probed.reason };
    },
    confine(spec) {
      const confined = confineWithBubblewrap(spec, bwrap);
      const leftOutFiles = bubblewrapLeftOutFiles(
        spec,
        canonicalPath(deps.home ?? homedir()),
      );
      return {
        spec: confined,
        pending: {
          observe: (evidence) => observeBubblewrapPosture(confined, evidence),
          leftOutFiles: () => leftOutFiles,
        },
      };
    },
  };
}

/** The process-wide bubblewrap provider the server engages by default. */
export const bubblewrapConfinementProvider =
  createBubblewrapConfinementProvider();
