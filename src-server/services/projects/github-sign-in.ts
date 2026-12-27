/**
 * "Sign in to GitHub" without a terminal: Station runs GitHub's own tool,
 * shows the one-time code it prints, and waits until the person has entered
 * it at GitHub, on whatever device they hold.
 *
 * `gh` keeps the token. Station never reads, stores or logs it, and nothing
 * the tool prints reaches a log or a client except the code. The address is
 * GitHub's fixed one, never one read from the output.
 *
 * An exit code proves nothing. What decides is the question the repository
 * list asks, so "signed in" here means the list works.
 */
import {
  GITHUB_SIGN_IN_COMMAND,
  type GitHubSignIn,
  type GitHubSignInFailure,
  type GitHubSignInView,
} from '@kontourai/station-contracts/project';
import {
  augmentedSpawnEnv,
  findCliBinaryAsync,
} from '../../providers/auth/cli-auth.js';
import {
  readAddressCredentialHelpers,
  readGitPresence,
} from '../../utils/git-exec.js';
import { createLogger } from '../../utils/logger.js';
import {
  type DeviceCodeChildProcess,
  spawnSignInProgram,
  withoutTerminalSequences,
} from '../connections/device-code-login.js';
import { githubSignInChanged } from '../integrations/integration-status-service.js';
import { isStationsGitHubTool } from '../setup/station-tools.js';
import { RepositoryProviderCatalog } from './repository-provider-catalog.js';

const logger = createLogger({ name: 'github-sign-in' });

/** GitHub's codes last 15 minutes; the tool has no reason to outlive one. */
export const GITHUB_SIGN_IN_TIMEOUT_MS = 15 * 60_000;
/** How long the tool may take to print a code: it asks GitHub for one first. */
export const GITHUB_SIGN_IN_CODE_TIMEOUT_MS = 60_000;
/** How often the right to sign in is asked again while the code waits. */
export const GITHUB_SIGN_IN_ACCESS_CHECK_MS = 5_000;
const GIT_SETUP_TIMEOUT_MS = 10_000;
/** The tool also withdraws the sign-in at GitHub, over the network. */
const SIGN_OUT_TIMEOUT_MS = 30_000;
const OUTPUT_MAX_CHARS = 16 * 1024;

// "! First copy your one-time code: 4F2A-91CD", or, with gh's clipboard
// setting on, "! One-time code (4F2A-91CD) copied to clipboard".
const CODE_PATTERN =
  /one-time code(?:: | \()([A-Z0-9]{4}-[A-Z0-9]{4})(?![A-Z0-9-])/i;

/** The code in what `gh auth login` has printed so far, or nothing. */
export function readGitHubCode(output: string): string | undefined {
  return CODE_PATTERN.exec(withoutTerminalSequences(output))?.[1];
}

/** `gh auth setup-git` writes both, so both have to be free or its own. */
const GIT_ADDRESSES = ['https://github.com', 'https://gist.github.com'];

/** Whether a Git credential helper is GitHub's tool, as the tool itself tells. */
function isGitHubTool(helper: string): boolean {
  const [, quoted, single, plain] =
    /^!\s*(?:"([^"]+)"|'([^']+)'|((?:\\.|[^\s\\])+))/.exec(helper) ?? [];
  const program = (quoted ?? single ?? plain ?? '').split(/[\\/]/).pop();
  return program?.replace(/\.exe$/i, '') === 'gh';
}

/**
 * Whether the person's Git settings already name another sign-in for exactly
 * GitHub's address, which `gh auth setup-git` would replace.
 */
export async function gitKeepsOwnGitHubSignIn(): Promise<boolean | undefined> {
  const helpers = await readAddressCredentialHelpers(GIT_ADDRESSES);
  return helpers?.some((found) => {
    if (found.length === 0) return false;
    // An empty one cancels those before it; alone, somebody wants none here.
    const inForce = found.slice(found.lastIndexOf('') + 1);
    return (
      inForce.length === 0 || inForce.some((helper) => !isGitHubTool(helper))
    );
  });
}

interface Program {
  file: string;
  env: NodeJS.ProcessEnv;
}

export interface GitHubSignInDeps {
  /** Asked afresh every time. `undefined`: GitHub could not be asked. */
  signedIn: () => Promise<boolean | undefined>;
  /** The active account, asked afresh. */
  account: () => Promise<string | undefined>;
  /** Git must be there: `gh` starts it, and a Mac without it opens a window. */
  gitReady: () => Promise<boolean>;
  /** `undefined`: the settings can't be read, so nothing is written there. */
  gitKeepsOwn: () => Promise<boolean | undefined>;
  /** Whether the tool is Station's own copy, which only Station uses. */
  onlyForStation: () => Promise<boolean>;
  program: () => Promise<Program | undefined>;
  spawn: typeof spawnSignInProgram;
  /** The remembered sign-in state elsewhere in Station is out of date. */
  changed: () => void;
  now: () => number;
  /** Returns a cancel function. */
  schedule: (run: () => void, delayMs: number) => () => void;
}

function hostDeps(): GitHubSignInDeps {
  const catalog = new RepositoryProviderCatalog();
  return {
    signedIn: () => catalog.signedInToGitHub(),
    account: () => catalog.gitHubLogin(),
    gitReady: async () => (await readGitPresence()) === 'ready',
    gitKeepsOwn: gitKeepsOwnGitHubSignIn,
    onlyForStation: async () => {
      const file = await findCliBinaryAsync('gh');
      return file !== undefined && isStationsGitHubTool(file);
    },
    program: async () => {
      const file = await findCliBinaryAsync('gh');
      if (!file) return undefined;
      return {
        file,
        env: {
          ...(await augmentedSpawnEnv()),
          GH_PROMPT_DISABLED: '1',
          GH_NO_UPDATE_NOTIFIER: '1',
          NO_COLOR: '1',
        },
      };
    },
    spawn: spawnSignInProgram,
    changed: githubSignInChanged,
    now: Date.now,
    schedule: (run, delayMs) => {
      const timer = setTimeout(run, delayMs);
      timer.unref?.();
      return () => clearTimeout(timer);
    },
  };
}

interface Attempt {
  record: GitHubSignIn;
  /** The person who started it may still sign in here. */
  readonly isCurrent: () => boolean;
  child?: DeviceCodeChildProcess;
  readonly timers: Set<() => void>;
}

export type GitHubSignOutResult =
  | 'signed-out'
  /** Another account is active than the one the person was asked about. */
  | 'account-changed'
  | 'not-allowed'
  | 'failed';

const live = ({ phase }: GitHubSignIn) =>
  phase === 'starting' || phase === 'awaiting-approval' || phase === 'checking';

/** One sign-in at a time: there is one GitHub account per computer here. */
export class GitHubSignInManager {
  readonly #deps: GitHubSignInDeps;
  #attempt?: Attempt;
  #stopping: Promise<unknown> = Promise.resolve();
  #closed = false;
  #gitKeepsOwn: boolean | undefined;
  #onlyForStation = false;

  constructor(deps: GitHubSignInDeps = hostDeps()) {
    this.#deps = deps;
  }

  /** What a client reads. Git's settings are not read at every poll. */
  async view(): Promise<GitHubSignInView> {
    const before = this.status();
    if (!before || !live(before)) await this.#look();
    return {
      signIn: this.status() ?? null,
      ...(this.#gitKeepsOwn === undefined
        ? {}
        : { gitKeepsOwnSignIn: this.#gitKeepsOwn }),
      ...(this.#onlyForStation ? { onlyForStation: true } : {}),
    };
  }

  async #look(): Promise<void> {
    [this.#gitKeepsOwn, this.#onlyForStation] = await Promise.all([
      this.#deps.gitKeepsOwn(),
      this.#deps.onlyForStation(),
    ]);
  }

  status(): GitHubSignIn | undefined {
    const attempt = this.#attempt;
    if (attempt) this.#endIfRefused(attempt);
    return attempt?.record;
  }

  /** Answers at once; the code follows in `status`. A running one is joined. */
  start(isCurrent: () => boolean): GitHubSignIn {
    const running = this.#attempt;
    if (running && live(running.record) && !this.#endIfRefused(running))
      return running.record;
    const attempt: Attempt = {
      record: {
        phase: this.#closed ? 'cancelled' : 'starting',
        expiresAt: new Date(
          this.#deps.now() + GITHUB_SIGN_IN_TIMEOUT_MS,
        ).toISOString(),
      },
      isCurrent,
      timers: new Set(),
    };
    this.#attempt = attempt;
    if (this.#closed) return attempt.record;
    this.#watchAccess(attempt);
    void this.#run(attempt).catch(() => this.#fail(attempt, 'not-started'));
    return attempt.record;
  }

  cancel(): GitHubSignIn | undefined {
    const attempt = this.#attempt;
    if (attempt) this.#settle(attempt, { phase: 'cancelled' });
    return attempt?.record;
  }

  /**
   * Signs this account out in GitHub's tool, for everything on this computer
   * that uses the tool. Newer versions withdraw it at GitHub first and keep it
   * when that fails, so only the account's absence afterwards counts.
   */
  async signOut(
    account: string,
    isCurrent: () => boolean,
  ): Promise<GitHubSignOutResult> {
    this.cancel();
    await this.#stopping;
    // The tool asks Git to forget saved passwords, too; see `gitReady`.
    if (!(await this.#deps.gitReady())) return 'failed';
    const program = await this.#deps.program();
    if (!program) return 'failed';
    if ((await this.#deps.account()) !== account) return 'account-changed';
    // Everything above waited, so who may is asked once more, here.
    if (this.#closed || !isCurrent()) return 'not-allowed';
    const args = ['auth', 'logout', '--hostname', 'github.com'];
    const named = await this.#runTool(
      program,
      [...args, '--user', account],
      SIGN_OUT_TIMEOUT_MS,
    );
    // Versions before 2.40 know one account only, and no such flag.
    if (named.code !== 0 && /unknown flag: --user/.test(named.output)) {
      if (!isCurrent()) return 'not-allowed';
      await this.#runTool(program, args, SIGN_OUT_TIMEOUT_MS);
    }
    this.#deps.changed();
    if ((await this.#deps.account()) === account) return 'failed';
    this.#attempt = undefined;
    return 'signed-out';
  }

  /** For Station's shutdown: ends a live sign-in and starts no other. */
  close(): void {
    this.#closed = true;
    this.cancel();
  }

  async #run(attempt: Attempt): Promise<void> {
    // The tool of a cancelled sign-in may still be on its way out.
    await this.#stopping;
    if (this.#over(attempt)) return;
    const signedIn = await this.#deps.signedIn();
    if (this.#over(attempt)) return;
    if (!(await this.#deps.gitReady()))
      return this.#fail(attempt, 'git-missing');
    const program = await this.#deps.program();
    if (!program) return this.#fail(attempt, 'tool-missing');
    if (signedIn) {
      // Signed in elsewhere, but Git may never have been told.
      if (this.#over(attempt)) return;
      await this.#letGitUseIt(program);
      return this.#complete(attempt);
    }
    // Everything above waited, so who may is asked once more, here.
    if (this.#over(attempt)) return;

    const [, ...args] = GITHUB_SIGN_IN_COMMAND;
    const child = this.#deps.spawn(program.file, args, { env: program.env });
    attempt.child = child;
    const ended = new Promise<void>((resolve, reject) => {
      child.on('exit', () => resolve());
      child.on('error', reject);
    });
    this.#readCode(attempt, child.stdout);
    this.#readCode(attempt, child.stderr);
    this.#after(attempt, GITHUB_SIGN_IN_CODE_TIMEOUT_MS, () => {
      if (attempt.record.phase === 'starting') this.#fail(attempt, 'no-code');
    });
    this.#after(attempt, GITHUB_SIGN_IN_TIMEOUT_MS, () => {
      if (attempt.record.phase !== 'checking') this.#fail(attempt, 'expired');
    });
    await ended;
    attempt.child = undefined;
    if (this.#over(attempt)) return;
    if (attempt.record.phase === 'starting')
      return this.#fail(attempt, 'no-code');
    attempt.record = {
      phase: 'checking',
      expiresAt: attempt.record.expiresAt,
    };
    if (!(await this.#deps.signedIn()))
      return this.#fail(attempt, 'not-confirmed');
    if (this.#over(attempt)) return;
    await this.#letGitUseIt(program);
    this.#complete(attempt);
  }

  #readCode(attempt: Attempt, stream: NodeJS.ReadableStream | null): void {
    let output = '';
    stream?.on('data', (chunk: Buffer | string) => {
      if (attempt.record.phase !== 'starting') return;
      output = (output + chunk.toString()).slice(0, OUTPUT_MAX_CHARS);
      const userCode = readGitHubCode(output);
      if (!userCode) return;
      attempt.record = {
        phase: 'awaiting-approval',
        expiresAt: attempt.record.expiresAt,
        userCode,
      };
    });
  }

  /**
   * In a terminal the tool asks whether Git may use this sign-in, with yes as
   * its default; without one it can't ask and leaves Git out, and a private
   * repository would be listed but not cloned. The window says it beforehand.
   * It covers GitHub's addresses only, and an entry of the person's own for
   * them stays, asked again right before. Station's own copy of the tool is
   * never named there: Station lends it to its own clone and push instead. Failing here doesn't undo the sign-in: a clone
   * says itself when Git is refused.
   */
  async #letGitUseIt(program: Program): Promise<void> {
    try {
      await this.#look();
      if (this.#gitKeepsOwn !== false || this.#onlyForStation) return;
      const { code } = await this.#runTool(
        program,
        ['auth', 'setup-git', '--hostname', 'github.com'],
        GIT_SETUP_TIMEOUT_MS,
      );
      if (code !== 0) throw new Error('ended without success');
    } catch {
      logger.warn('Git was not set up to use the GitHub sign-in');
    }
  }

  /** One short command of the tool. Its output is for this class only. */
  #runTool(
    program: Program,
    args: readonly string[],
    timeoutMs: number,
  ): Promise<{ code: number | null; output: string }> {
    const child = this.#deps.spawn(program.file, args, { env: program.env });
    let output = '';
    child.stdout?.on('data', () => {});
    child.stderr?.on('data', (chunk: Buffer | string) => {
      output = (output + chunk.toString()).slice(0, OUTPUT_MAX_CHARS);
    });
    return new Promise((resolve, reject) => {
      const stop = this.#deps.schedule(() => {
        void child.stop().catch(() => undefined);
        resolve({ code: null, output });
      }, timeoutMs);
      child.on('exit', (code) => {
        stop();
        resolve({ code, output });
      });
      child.on('error', (error) => {
        stop();
        reject(error);
      });
    });
  }

  #complete(attempt: Attempt): void {
    this.#deps.changed();
    this.#settle(attempt, { phase: 'completed' });
  }

  #fail(attempt: Attempt, reason: GitHubSignInFailure): void {
    this.#settle(attempt, { phase: 'failed', reason });
  }

  /** The first end stands. The code goes with it: it is of no more use. */
  #settle(attempt: Attempt, end: Pick<GitHubSignIn, 'phase' | 'reason'>): void {
    if (!live(attempt.record)) return;
    attempt.record = { ...end, expiresAt: attempt.record.expiresAt };
    for (const stop of attempt.timers) stop();
    attempt.timers.clear();
    const child = attempt.child;
    attempt.child = undefined;
    if (child)
      this.#stopping = child.stop().catch(() => {
        logger.warn('The GitHub sign-in tool did not confirm its end');
      });
  }

  #over(attempt: Attempt): boolean {
    return !live(attempt.record) || this.#endIfRefused(attempt);
  }

  #endIfRefused(attempt: Attempt): boolean {
    if (!live(attempt.record) || attempt.isCurrent()) return false;
    this.#settle(attempt, { phase: 'cancelled' });
    return true;
  }

  #watchAccess(attempt: Attempt): void {
    this.#after(attempt, GITHUB_SIGN_IN_ACCESS_CHECK_MS, () => {
      if (!this.#over(attempt)) this.#watchAccess(attempt);
    });
  }

  #after(attempt: Attempt, delayMs: number, run: () => void): void {
    const stop = this.#deps.schedule(() => {
      attempt.timers.delete(stop);
      run();
    }, delayMs);
    attempt.timers.add(stop);
  }
}

let shared: GitHubSignInManager | undefined;

/** The runtime's single one. Tests make their own. */
export function gitHubSignIn(): GitHubSignInManager {
  shared ??= new GitHubSignInManager();
  return shared;
}

/** For shutdown; does nothing when nobody ever signed in here. */
export function closeSharedGitHubSignIn(): void {
  shared?.close();
}
