import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { homedir, platform, userInfo } from 'node:os';
import { join } from 'node:path';
import { engineAllowedByManagedPolicy } from '../../security/managed-engine-limits.js';
import type { CliAuthState, CliCommandResult } from './cli-auth.js';
import { shareKeychainRead } from './shared-cli-probe.js';

type ClaudeCredentials = {
  claudeAiOauth?: {
    accessToken?: unknown;
    refreshToken?: unknown;
  };
};

export function hasOAuthCredential(value: unknown): boolean {
  if (!value || typeof value !== 'object' || !('claudeAiOauth' in value))
    return false;
  const oauth = value.claudeAiOauth;
  return (
    !!oauth &&
    typeof oauth === 'object' &&
    (('accessToken' in oauth &&
      typeof oauth.accessToken === 'string' &&
      oauth.accessToken.length > 0) ||
      ('refreshToken' in oauth &&
        typeof oauth.refreshToken === 'string' &&
        oauth.refreshToken.length > 0))
  );
}

/** Reads the selected engine login and returns only its sign-in state. */
export function readKeychainSignIn(
  service: string,
  account: string,
  hasCredential: (value: unknown) => boolean,
): Promise<CliAuthState | undefined> {
  return shareKeychainRead(JSON.stringify([service, account]), () =>
    readKeychainOnce(service, account, hasCredential),
  );
}

function readKeychainOnce(
  service: string,
  account: string,
  hasCredential: (value: unknown) => boolean,
): Promise<CliAuthState | undefined> {
  return new Promise((complete) => {
    execFile(
      '/usr/bin/security',
      ['find-generic-password', '-a', account, '-w', '-s', service],
      { timeout: 5000, maxBuffer: 65536, encoding: 'utf8', windowsHide: true },
      (error, stdout) => {
        if (error) {
          // security returns errSecItemNotFound (-25300) as exit 44.
          complete(error.code === 44 && !error.killed ? undefined : 'unknown');
          return;
        }
        try {
          complete(
            hasCredential(JSON.parse(stdout)) ? 'authenticated' : 'unknown',
          );
        } catch {
          complete('unknown');
        }
      },
    );
  });
}

/**
 * When a login in the Keychain was last written. It asks for the entry's
 * attributes only, never for the login itself.
 */
export function readKeychainChangedAt(
  service: string,
  account: string,
): Promise<Date | undefined> {
  return new Promise((complete) => {
    execFile(
      '/usr/bin/security',
      ['find-generic-password', '-a', account, '-s', service],
      { timeout: 5000, maxBuffer: 65536, encoding: 'utf8', windowsHide: true },
      (error, stdout) => complete(error ? undefined : keychainDate(stdout)),
    );
  });
}

function keychainDate(attributes: string): Date | undefined {
  const at = /"mdat"<timedate>=.*"(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z/.exec(
    attributes,
  );
  if (!at) return undefined;
  const [year, month, day, hour, minute, second] = at.slice(1).map(Number);
  return new Date(Date.UTC(year!, month! - 1, day, hour, minute, second));
}

export async function fileChangedAt(path: string): Promise<Date | undefined> {
  return stat(path).then(
    ({ mtime }) => mtime,
    () => undefined,
  );
}

/** The latest of the places a login may be kept in. */
export const latest = (dates: readonly (Date | undefined)[]) =>
  dates.reduce((a, b) => (!a || (b && b > a) ? b : a), undefined);

function keychainEntry(
  env: NodeJS.ProcessEnv,
  configDir: string,
  defaultNamespace: boolean,
): { service: string; account: string } | undefined {
  let account: string;
  try {
    account = env.USER || userInfo().username;
  } catch {
    return undefined;
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(account)) return undefined;
  const suffix = createHash('sha256')
    .update(configDir.normalize('NFC'))
    .digest('hex')
    .slice(0, 8);
  const service = defaultNamespace
    ? 'Claude Code-credentials'
    : `Claude Code-credentials-${suffix}`;
  return { service, account };
}

/** The folder and the Keychain entry Claude Code keeps its login in. */
function claudeLoginPlace(env: NodeJS.ProcessEnv, home: string) {
  const configDir = (env.CLAUDE_CONFIG_DIR ?? join(home, '.claude')).normalize(
    'NFC',
  );
  const storageOverride = env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
  const loginDir =
    storageOverride === undefined
      ? configDir
      : (storageOverride || join(home, '.claude')).normalize('NFC');
  return {
    configDir,
    loginDir,
    keychain: () =>
      keychainEntry(
        env,
        loginDir,
        storageOverride === undefined
          ? !env.CLAUDE_CONFIG_DIR && home === homedir()
          : storageOverride.length === 0,
      ),
  };
}

/** When Claude Code's own login was last written, by a sign-in or a renewal. */
export async function claudeLoginChangedAt(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): Promise<Date | undefined> {
  if (!engineAllowedByManagedPolicy('claude')) return undefined;
  const { loginDir, keychain } = claudeLoginPlace(env, home);
  const entry = platform() === 'darwin' ? keychain() : undefined;
  return latest(
    await Promise.all([
      entry && readKeychainChangedAt(entry.service, entry.account),
      fileChangedAt(join(loginDir, '.credentials.json')),
    ]),
  );
}

/**
 * Asks the Claude CLI itself whether it is logged in (`claude auth status`),
 * for the case the credentials file cannot answer: on macOS the login lives
 * in the Keychain and `.credentials.json` is absent (#3303). The caller owns
 * the command, its env and its deadline; this only runs it.
 */
export type ClaudeAuthStatusProbe = () => Promise<CliCommandResult | null>;

/**
 * Reads `claude auth status` output. Only an explicit boolean `loggedIn` is an
 * answer, taken from stdout whatever the exit code (the CLI exits 1 when logged
 * out, still printing the JSON). A timeout, output cut at the capture bound,
 * or anything unparseable is `unknown`: a probe failure must never read as authenticated.
 */
export function parseClaudeAuthStatus(
  result: CliCommandResult | null,
): CliAuthState {
  if (!result || result.timedOut || result.outputTruncated) return 'unknown';
  const output = result.stdout.trim();
  if (output.length === 0) return 'unknown';
  try {
    const parsed: unknown = JSON.parse(output);
    const loggedIn =
      parsed && typeof parsed === 'object'
        ? (parsed as { loggedIn?: unknown }).loggedIn
        : undefined;
    if (loggedIn === true) return 'authenticated';
    if (loggedIn === false) return 'unauthenticated';
  } catch {
    // Not JSON (a banner, or a CLI that does not know the command): unknown.
  }
  return 'unknown';
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export async function detectClaudeAuthState(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  /**
   * Consulted only when neither the environment nor the credentials file
   * established auth. Omit it (the credential-profile route does) to keep the
   * local credential answer.
   */
  probe?: ClaudeAuthStatusProbe,
): Promise<CliAuthState> {
  // #4515: a disallowed engine's credentials are not read.
  if (!engineAllowedByManagedPolicy('claude')) return 'unknown';
  if (
    env.ANTHROPIC_API_KEY?.trim() ||
    env.ANTHROPIC_AUTH_TOKEN?.trim() ||
    env.CLAUDE_CODE_OAUTH_TOKEN?.trim()
  ) {
    return 'authenticated';
  }

  const { configDir, loginDir, keychain } = claudeLoginPlace(env, home);
  if (platform() === 'darwin') {
    const entry = keychain();
    const secure = entry
      ? await readKeychainSignIn(
          entry.service,
          entry.account,
          hasOAuthCredential,
        )
      : 'unknown';
    if (secure !== undefined) return secure;
  }
  try {
    const parsed = JSON.parse(
      await readFile(join(loginDir, '.credentials.json'), 'utf8'),
    ) as ClaudeCredentials;
    const oauth = parsed.claudeAiOauth;
    if (
      (typeof oauth?.accessToken === 'string' &&
        oauth.accessToken.length > 0) ||
      (typeof oauth?.refreshToken === 'string' && oauth.refreshToken.length > 0)
    ) {
      return 'authenticated';
    }
    return 'unauthenticated';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // The CLI itself writes into its config dir even to answer `auth
      // status`, so a dir that does not exist yet is never probed: a login
      // would have created it, and a readiness read must create nothing.
      if (
        !probe ||
        !(await isDirectory(loginDir)) ||
        (loginDir !== configDir && !(await isDirectory(configDir)))
      )
        return 'unauthenticated';
      return parseClaudeAuthStatus(await probe().catch(() => null));
    }
    return 'unknown';
  }
}
