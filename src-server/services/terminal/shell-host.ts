import { spawnChildWorkload } from '@kontourai/station-shared/child-workload';
import type { IPtyAdapter, IPtyProcess } from '../../domain/pty-adapter.js';
import {
  isPtyUnavailableError,
  PtyUnavailableError,
} from '../../domain/pty-adapter.js';
import {
  childProcessEnvironment,
  scrubBootInternalSecrets,
} from '../../utils/child-process-environment.js';
import { spawnCommandProcess } from './command-process.js';
import type { TerminalJournal } from './terminal-journal.js';
import {
  resolveTerminalShellCandidates,
  terminalShellInstalled,
} from './terminal-shells.js';

/** Where a session's journal lives, for a host that journals output itself. */
export interface ShellJournalSpec {
  directory: string;
  options: Record<string, number | boolean>;
}

/** A program the server resolved; never taken from a request. */
export interface ShellLaunch {
  file: string;
  args: readonly string[];
  /** Added to the scrubbed child environment, or all of it (`environment`). */
  env?: Readonly<Record<string, string>>;
  /**
   * `replace`: `env` is the child's whole environment. Nothing of the
   * server's is copied in; only the terminal's own variables (`TERM`,
   * `COLORTERM`) are generated at the launch. For a program that must not
   * inherit what the server holds, such as an engine installer.
   */
  environment?: 'overlay' | 'replace';
}

/**
 * `interactive` runs in a PTY. `command` runs a named launch without one,
 * stdout and stderr together, and is ended once its output passes
 * `outputCapBytes` (see `command-process.ts`).
 */
export type ShellSpawnKind =
  | { kind?: 'interactive' }
  | { kind: 'command'; outputCapBytes: number };

/** Handles may be local PTYs or proxies to supervisor-owned workloads. */
export interface ShellHost {
  spawn(
    input: {
      terminalId: string;
      cwd: string;
      cols: number;
      rows: number;
      journal: ShellJournalSpec;
      maxRuntimeMs?: number;
      authorize?: () => Promise<void>;
      /** Absent: the configured interactive shell. A command requires one. */
      launch?: ShellLaunch;
    } & ShellSpawnKind,
  ): Promise<IPtyProcess>;
  /**
   * A shell this host kept running while the core restarted; `'ended'` when
   * it ended while this host kept running; null when this host does not know
   * it (the host itself restarted). Only hosts that outlive the core (the
   * supervisor's) have one.
   */
  attach?(
    terminalId: string,
    journal: ShellJournalSpec,
  ): Promise<HostedShellProcess | 'ended' | null>;
}

/**
 * A shell whose host journals its output (a supervisor workload). Its
 * output is read from `journal`, never appended by the core.
 */
export interface HostedShellProcess extends IPtyProcess {
  readonly journal: Pick<
    TerminalJournal,
    | 'read'
    | 'flush'
    | 'discard'
    | 'seal'
    | 'append'
    | 'resize'
    | 'backpressured'
    | 'drained'
  >;
  /** Calls back once more output is journaled and readable. */
  onOutput(listener: () => void): () => void;
  /** Stops listening without ending the shell: it outlives this core. */
  detach(): void;
}

export function isHostedShellProcess(
  process: IPtyProcess,
): process is HostedShellProcess {
  return 'detach' in process && 'onOutput' in process;
}

/**
 * Spawns the first candidate shell. Permission, cwd and backend failures must
 * not silently select a different shell; only a missing executable moves on.
 */
export async function spawnFirstShell(
  pty: IPtyAdapter,
  candidates: readonly { shell: string; args?: string[] }[],
  input: { cwd: string; cols: number; rows: number; env: NodeJS.ProcessEnv },
): Promise<IPtyProcess> {
  for (const candidate of candidates) {
    try {
      return await pty.spawn({
        shell: candidate.shell,
        args: candidate.args,
        ...input,
      });
    } catch (error) {
      if (
        isPtyUnavailableError(error) ||
        !(error instanceof Error) ||
        !('code' in error) ||
        error.code !== 'ENOENT'
      )
        throw error;
    }
  }
  throw new Error('No terminal shell is installed');
}

export function terminalShellEnvironment(
  extra?: Readonly<Record<string, string>>,
  mode: 'overlay' | 'replace' = 'overlay',
): NodeJS.ProcessEnv {
  if (mode === 'replace')
    return scrubBootInternalSecrets({
      ...extra,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
    });
  return childProcessEnvironment({
    ...extra,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
  });
}

/**
 * A command has no terminal: it is not told it can draw colors or a pager,
 * unless its launch asks for them.
 */
export function commandEnvironment(
  extra?: Readonly<Record<string, string>>,
  mode: 'overlay' | 'replace' = 'overlay',
): NodeJS.ProcessEnv {
  if (mode === 'replace') return scrubBootInternalSecrets({ ...extra });
  return childProcessEnvironment(extra ? { ...extra } : undefined);
}

/** The one program a command session runs; it has no shell fallback. */
export function commandLaunch(launch: ShellLaunch | undefined): ShellLaunch {
  if (!launch) throw new Error('A command session needs a named launch');
  return launch;
}

/**
 * The programs a host may start for a spawn: a named launch has exactly one,
 * with no fallback, so a missing executable is reported instead of another
 * program starting in its place.
 */
export async function shellCandidates(
  launch: ShellLaunch | undefined,
  configuredShell:
    | (() => string | undefined | Promise<string | undefined>)
    | undefined,
  isInstalled: (shell: string) => boolean = (shell) =>
    terminalShellInstalled(shell),
): Promise<{ shell: string; args?: string[] }[]> {
  if (launch) return [{ shell: launch.file, args: [...launch.args] }];
  const candidates = resolveTerminalShellCandidates({
    configuredShell: await configuredShell?.(),
    platform: process.platform,
    env: process.env,
  });
  const installed = candidates.filter(({ shell }) => isInstalled(shell));
  if (installed.length === 0)
    throw new PtyUnavailableError(
      `No shell found on this computer. Station looked for ${[...new Set(candidates.map(({ shell }) => shell))].join(', ')}. Install one of them, or name another in Settings under "Terminal shell".`,
    );
  return installed;
}

export class InProcessShellHost implements ShellHost {
  constructor(
    private readonly pty: IPtyAdapter,
    private readonly configuredShell?: () =>
      | string
      | undefined
      | Promise<string | undefined>,
  ) {}

  async spawn(input: Parameters<ShellHost['spawn']>[0]): Promise<IPtyProcess> {
    if (input.kind === 'command') {
      const launch = commandLaunch(input.launch);
      await input.authorize?.();
      // Through the child-workload launcher, so a host that scopes child
      // resources scopes an agent's command as it did before #3994.
      return spawnCommandProcess(
        {
          command: launch.file,
          args: launch.args,
          cwd: input.cwd,
          env: commandEnvironment(launch.env, launch.environment),
          outputCapBytes: input.outputCapBytes,
        },
        spawnChildWorkload,
      );
    }
    const candidates = await shellCandidates(
      input.launch,
      this.configuredShell,
    );
    await input.authorize?.();
    return spawnFirstShell(this.pty, candidates, {
      cwd: input.cwd,
      cols: input.cols,
      rows: input.rows,
      env: terminalShellEnvironment(
        input.launch?.env,
        input.launch?.environment,
      ),
    });
  }
}
