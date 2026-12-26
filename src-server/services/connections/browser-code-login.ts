import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { EngineAccountLogin } from '@kontourai/station-contracts/engine-accounts';
import {
  augmentedSpawnEnv,
  cliProgramInvocation,
} from '../../providers/auth/cli-auth.js';
import { createLogger } from '../../utils/logger.js';
import {
  spawnOwnedChild,
  terminateProcessTree,
} from '../infra/process-utils.js';
import {
  credentialNamespaceKey,
  enrolmentChildEnv,
  enrolmentHomeEnv,
  verifyEnrolment,
} from './credential-enrolment.js';
import {
  engineLoginCapabilities,
  mechanismEvidence,
} from './engine-login-capabilities.js';
import {
  afterSignIn,
  type LoginAttemptRegistry,
  type LoginPin,
  LoginRefusedError,
  loginAttempts,
  type SignInOutcome,
} from './login-attempts.js';

const logger = createLogger({ name: 'browser-code-login' });

// Claude Code 2.1.353 also prints an opaque authorization request in
// place of the separate state and challenge. Restrict that form to the
// observed provider endpoint. The CLI still owns exchange and verification.
function isClaudeAuthorization(url: URL): boolean {
  if (url.username || url.password || url.port || url.protocol !== 'https:')
    return false;
  const entry =
    (url.pathname === '/oauth/authorize' &&
      [
        'claude.ai',
        'claude.com',
        'platform.claude.com',
        'console.anthropic.com',
      ].includes(url.hostname)) ||
    (url.hostname === 'claude.com' && url.pathname === '/cai/oauth/authorize');
  if (!entry) return false;
  if (url.searchParams.get('code_challenge') && url.searchParams.get('state'))
    return true;
  return (
    url.hostname === 'claude.ai' &&
    !url.hash &&
    /^\?[A-Za-z]-[A-Za-z0-9_-]{43}$/.test(url.search)
  );
}

interface Session {
  record: EngineAccountLogin;
  /** The identity this session was registered under: engine and credential namespace. */
  readonly key: string;
  /** The sheet's id for this attempt, when it sent one: a cancel by id finds it here. */
  readonly attemptId?: string;
  /** The target this attempt was started against; every later step uses it. */
  readonly pin?: LoginPin;
  child?: ChildProcessWithoutNullStreams;
  output: string;
  timer?: ReturnType<typeof setTimeout>;
  submitted: boolean;
}
export interface BrowserCodeLoginDeps {
  env: () => Promise<NodeJS.ProcessEnv>;
  spawn: (
    command: string,
    args: string[],
    options: {
      env: NodeJS.ProcessEnv;
      windowsHide: boolean;
      stdio: ['pipe', 'pipe', 'pipe'];
    },
  ) => ChildProcessWithoutNullStreams;
  verify: typeof verifyEnrolment;
  capabilities: typeof engineLoginCapabilities;
  /**
   * Stop the login's whole process tree and resolve only once it has exited.
   * The default is the owned-process termination the Codex login uses.
   */
  terminate?: (child: ChildProcessWithoutNullStreams) => Promise<void>;
  /** Which attempts were cancelled by id; the runtime's shared one by default. */
  attempts?: LoginAttemptRegistry;
}

/** Claude's login as an owned, registered child: its descendants are Station's to stop. */
function spawnOwnedLogin(
  command: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv },
): ChildProcessWithoutNullStreams {
  const start = cliProgramInvocation(command, args);
  const { proc, release } = spawnOwnedChild(start.command, start.args, {
    env: options.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  proc.once('close', release);
  return proc as ChildProcessWithoutNullStreams;
}

const KILL_GRACE_MS = 5000;

/** Claude owns PKCE, code exchange and credential storage; Station relays its prompt. */
export class BrowserCodeLoginManager {
  private readonly sessions = new Map<string, Session>();
  private readonly pending = new Map<string, symbol>();
  /** The connection a start is for, while it is starting (see `hasLive`). */
  private readonly pendingOwners = new Map<symbol, string>();
  /** Attempt id to the identity of the start that carries it, while it is starting. */
  private readonly pendingAttempts = new Map<string, string>();
  /** Process trees being stopped: a retry waits until each is confirmed gone. */
  private readonly stopping = new Map<string, 'stopping' | 'unconfirmed'>();
  private closed = false;
  constructor(
    private readonly deps: BrowserCodeLoginDeps = {
      env: augmentedSpawnEnv,
      spawn: spawnOwnedLogin,
      verify: verifyEnrolment,
      capabilities: engineLoginCapabilities,
    },
  ) {}
  /** Every call names the same identity: the credential namespace, not a spelling of it. */
  private keyFor(dir: string, homeEnv?: Record<string, string>) {
    return credentialNamespaceKey('claude', dir, homeEnv);
  }
  get(dir: string, homeEnv?: Record<string, string>) {
    return this.sessions.get(this.keyFor(dir, homeEnv))?.record;
  }
  private get attempts() {
    return this.deps.attempts ?? loginAttempts();
  }
  /**
   * Cancel the login for this account. With an attempt id, only that attempt:
   * the id is remembered first, so a start still on its way (or still checking
   * the engine) finds it cancelled and never spawns, and a newer attempt is left
   * alone.
   */
  cancel(dir: string, homeEnv?: Record<string, string>, attemptId?: string) {
    const key = this.keyFor(dir, homeEnv);
    // Recorded for this namespace only: the id is never cancelled elsewhere.
    if (attemptId) this.attempts.cancel(attemptId, key);
    // By id it is that attempt's login, and only when it is in the namespace the
    // caller is authorized for: an id never reaches a login elsewhere.
    const session = attemptId
      ? [...this.sessions.values()].find(
          (s) => s.attemptId === attemptId && s.key === key,
        )
      : this.sessions.get(key);
    if (session && this.live(session)) this.finish(session, 'cancelled');
    const pendingKey = attemptId ? this.pendingAttempts.get(attemptId) : key;
    if (pendingKey && pendingKey === key) this.pending.delete(pendingKey);
    return session?.record ?? (attemptId ? this.cancelledRecord() : undefined);
  }
  /** An attempt by its id: its record and the target it was pinned to. */
  findByAttempt(
    attemptId: string,
    dir: string,
    homeEnv?: Record<string, string>,
  ) {
    const key = this.keyFor(dir, homeEnv);
    for (const session of this.sessions.values())
      if (session.attemptId === attemptId && session.key === key)
        return { record: session.record, pin: session.pin };
    return undefined;
  }
  /**
   * Whether a login for this connection is running or on its way (its target
   * must not change): a live child, and a start that has not spawned yet, which
   * is still asking the engine about the namespace it was pinned to.
   */
  hasLive(connectionId: string): boolean {
    for (const session of this.sessions.values())
      if (this.live(session) && session.pin?.connectionId === connectionId)
        return true;
    for (const owner of this.pendingOwners.values())
      if (owner === connectionId) return true;
    return false;
  }
  /**
   * Answer the attempt's own login with a code. The process is the one that
   * attempt started, not whichever login is awaiting a code on the namespace
   * now, so a stale sheet cannot hand its code to another attempt.
   */
  submitByAttempt(
    attemptId: string,
    code: string,
    current: () => boolean,
    pin: LoginPin,
  ) {
    // That attempt's login, in the pinned namespace, started for the pinned
    // connection: never one that merely carries the same id elsewhere.
    const key = this.keyFor(pin.dir, pin.homeEnv);
    const session = [...this.sessions.values()].find(
      (entry) =>
        entry.attemptId === attemptId &&
        entry.key === key &&
        entry.pin?.connectionId === pin.connectionId,
    );
    if (!session)
      throw new LoginRefusedError(
        'This sign-in is no longer accepting a code.',
      );
    return this.submitSession(session, code, current);
  }
  private cancelledRecord(): EngineAccountLogin {
    const now = new Date().toISOString();
    return {
      engine: 'claude',
      mechanism: 'browser-code',
      phase: 'cancelled',
      startedAt: now,
      expiresAt: now,
    };
  }
  close() {
    this.closed = true;
    this.pending.clear();
    for (const session of this.sessions.values())
      if (this.live(session)) this.finish(session, 'cancelled');
  }
  private live(session: Session) {
    return ['starting', 'awaiting-code', 'verifying'].includes(
      session.record.phase,
    );
  }
  private finish(
    session: Session,
    phase: 'failed' | 'cancelled' | 'completed',
    reason?: string,
  ) {
    if (!this.live(session)) return;
    if (session.timer) clearTimeout(session.timer);
    session.record = {
      ...session.record,
      phase,
      ...(reason ? { reason } : {}),
    };
    session.output = '';
    if (phase !== 'completed' && session.child) {
      // The whole tree, through the shared owned-process termination. The slot
      // stays reserved until the exit is confirmed, so a retry never starts a
      // second login beside one that is still running.
      const child = session.child;
      this.stopping.set(session.key, 'stopping');
      const terminate =
        this.deps.terminate ??
        ((target: ChildProcessWithoutNullStreams) =>
          terminateProcessTree(target, { graceMs: KILL_GRACE_MS }));
      void terminate(child).then(
        () => this.stopping.delete(session.key),
        (error: unknown) => {
          this.stopping.set(session.key, 'unconfirmed');
          logger.warn('Claude login process tree did not confirm exit', {
            error: String(error),
          });
        },
      );
    }
  }
  /**
   * `homeEnv` replaces the account's own config-home override. The default
   * account passes the environment its sessions run under (nothing, when it has
   * no override), so Claude signs in where a chat will look for the credential.
   *
   * `outcome.refused`: Claude itself refused a message on this account for its sign-in.
   * Its status still answers "signed in" then, so that answer protects
   * nothing any more and doesn't stop the sign-in.
   */
  async start(
    dir: string,
    current: () => boolean,
    homeEnv?: Record<string, string>,
    attemptId?: string,
    pin?: LoginPin,
    outcome?: SignInOutcome,
  ) {
    const key = this.keyFor(dir, homeEnv);
    if (this.attempts.isCancelled(attemptId, key))
      return this.cancelledRecord();
    for (const [name, session] of this.sessions) {
      if (
        !this.live(session) &&
        Date.parse(session.record.expiresAt) < Date.now() - 600000
      )
        this.sessions.delete(name);
    }
    const existing = this.sessions.get(key);
    if (existing && this.live(existing)) return existing.record;
    if (this.stopping.has(key))
      throw new LoginRefusedError(
        'Station is still stopping the previous sign-in for this account. Try again shortly.',
      );
    if (
      this.closed ||
      this.pending.has(key) ||
      this.pending.size +
        this.stopping.size +
        [...this.sessions.values()].filter((s) => this.live(s)).length >=
        4
    )
      throw new LoginRefusedError(
        'Another sign-in is starting. Try again shortly.',
      );
    const pending = Symbol(key);
    this.pending.set(key, pending);
    if (pin) this.pendingOwners.set(pending, pin.connectionId);
    if (attemptId) this.pendingAttempts.set(attemptId, key);
    try {
      const supported = mechanismEvidence(
        await this.deps.capabilities('claude'),
        'browser-code',
      );
      if (!supported?.argument)
        throw new LoginRefusedError(
          'This Claude installation does not offer browser sign-in.',
        );
      const auth = await this.deps.verify('claude', dir, undefined, homeEnv);
      if (
        auth.state !== 'unauthenticated' &&
        !(outcome?.refused && auth.state === 'authenticated')
      )
        throw new LoginRefusedError(
          auth.state === 'authenticated'
            ? 'This account is already signed in.'
            : 'Check this account’s sign-in status before trying again.',
        );
      const env = await this.deps.env();
      // A cancel by id that arrived while the engine was being asked: nothing
      // is spawned for an attempt nobody is waiting for.
      if (this.attempts.isCancelled(attemptId, key))
        return this.cancelledRecord();
      if (!current() || this.pending.get(key) !== pending || this.closed)
        throw new LoginRefusedError('Sign-in access changed.');
      const now = new Date();
      const session: Session = {
        key,
        ...(attemptId ? { attemptId } : {}),
        ...(pin ? { pin } : {}),
        record: {
          engine: 'claude',
          mechanism: 'browser-code',
          phase: 'starting',
          startedAt: now.toISOString(),
          expiresAt: new Date(now.getTime() + 15 * 60000).toISOString(),
        },
        output: '',
        submitted: false,
      };
      this.sessions.set(key, session);
      let child: ChildProcessWithoutNullStreams;
      try {
        child = this.deps.spawn(
          'claude',
          ['auth', 'login', supported.argument],
          {
            // The login's environment is Station's own: the scrubbed ambient
            // environment, the account's credential namespace, and the
            // BROWSER echo. A connection's saved overlay is not an input.
            env: enrolmentChildEnv(
              'claude',
              env,
              {
                ...(homeEnv ?? enrolmentHomeEnv('claude', dir)),
                BROWSER: process.platform === 'win32' ? 'cmd /c echo' : 'true',
              },
              process.platform,
              homeEnv === undefined,
            ),
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
          },
        );
      } catch {
        this.finish(session, 'failed', 'Claude could not start sign-in.');
        return session.record;
      }
      session.child = child;
      // Writable failures emit an error event even when the write callback handles them.
      child.stdin.on('error', () =>
        this.finish(
          session,
          'failed',
          'The code could not reach Claude. Check sign-in status before trying again.',
        ),
      );
      session.timer = setTimeout(
        () => this.finish(session, 'failed', 'Sign-in expired. Start again.'),
        15 * 60000,
      );
      session.timer.unref();
      const promptTimer = setTimeout(() => {
        if (session.record.phase === 'starting')
          this.finish(
            session,
            'failed',
            'Claude did not provide a sign-in link. Check its installation and try again.',
          );
      }, 90000);
      promptTimer.unref();
      const output = (chunk: Buffer) => {
        if (!this.live(session) || session.submitted) return;
        session.output += chunk
          .toString('utf8')
          .replace(
            new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g'),
            '',
          );
        if (session.output.length > 65536) {
          this.finish(
            session,
            'failed',
            'Claude returned an unexpected sign-in response.',
          );
          return;
        }
        for (const match of session.output.matchAll(
          new RegExp(`https://[^\\s${String.fromCharCode(27)}]+`, 'g'),
        )) {
          try {
            const url = new URL(match[0]);
            if (!isClaudeAuthorization(url)) continue;
            if (/paste code here/i.test(session.output))
              session.record = {
                ...session.record,
                phase: 'awaiting-code',
                verificationUri: url.href,
              };
          } catch {
            /* Incomplete stream URL; wait for the next chunk. */
          }
        }
      };
      child.stdout.on('data', output);
      child.stderr.on('data', output);
      child.on('error', () =>
        this.finish(session, 'failed', 'Claude could not start sign-in.'),
      );
      child.on('exit', async (code) => {
        clearTimeout(promptTimer);
        if (!this.live(session)) return;
        session.record = { ...session.record, phase: 'verifying' };
        try {
          const verified = await this.deps.verify(
            'claude',
            dir,
            undefined,
            homeEnv,
          );
          if (code === 0 && verified.state === 'authenticated')
            await afterSignIn(outcome);
          this.finish(
            session,
            code === 0 && verified.state === 'authenticated'
              ? 'completed'
              : 'failed',
            code === 0 && verified.state === 'authenticated'
              ? undefined
              : 'Claude Code stopped before it said you’re signed in.',
          );
        } catch {
          this.finish(
            session,
            'failed',
            'Could not confirm sign-in. Check the account before trying again.',
          );
        }
      });
      return session.record;
    } finally {
      this.pendingOwners.delete(pending);
      if (this.pending.get(key) === pending) this.pending.delete(key);
      if (attemptId) this.pendingAttempts.delete(attemptId);
    }
  }
  submit(
    dir: string,
    code: string,
    current: () => boolean,
    homeEnv?: Record<string, string>,
  ) {
    const session = this.sessions.get(this.keyFor(dir, homeEnv));
    return this.submitSession(session, code, current);
  }
  private submitSession(
    session: Session | undefined,
    code: string,
    current: () => boolean,
  ) {
    if (
      !current() ||
      !session ||
      session.record.phase !== 'awaiting-code' ||
      session.submitted ||
      !session.child
    )
      throw new LoginRefusedError(
        'This sign-in is no longer accepting a code.',
      );
    if (!/^[A-Za-z0-9._~#+/=-]{1,2048}$/.test(code))
      throw new LoginRefusedError('Paste the code shown by Claude.');
    session.submitted = true;
    session.record = { ...session.record, phase: 'verifying' };
    session.child.stdin.write(`${code}\n`, (error) => {
      if (error)
        this.finish(
          session,
          'failed',
          'The code could not reach Claude. Check sign-in status before trying again.',
        );
    });
    return session.record;
  }
}
let manager: BrowserCodeLoginManager | undefined;
export function browserCodeLoginManager() {
  if (!manager) manager = new BrowserCodeLoginManager();
  return manager;
}
export function closeBrowserCodeLogins() {
  manager?.close();
}
