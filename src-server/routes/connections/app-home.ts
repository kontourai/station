/**
 * App-home profile status + explicit import (archive#896,
 * `docs/design/agent-engine-unification.md` §6.1's overlay model, channel
 * 2). Wave 1 supported `claude` only; wave 2 adds `codex`, and #1942 adds
 * `muse`, to the same table (`APP_HOME_ENGINES`) — any other connection id
 * 404s.
 * Mounted at `/api/connections` alongside (not merged into) `connections.ts`
 * so its `/agent/:id/app-home…` path never collides with that file's
 * `/agents` (plural, existing) or `/:id` (catch-all) routes.
 */
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type {
  CredentialProfileApplicationProjection,
  CredentialRecoveryGroupProjection,
  EngineLoginProfiles,
} from '@kontourai/station-contracts/connection-recovery';
import {
  type EngineAccountEngine,
  type EngineAccountLogin,
  type EngineAccounts,
  type EngineAccountUsage,
  PROVIDER_ALLOWANCE_NOTICE_REVISION,
  type ProviderAllowanceChoice,
} from '@kontourai/station-contracts/engine-accounts';
import { type Context, Hono } from 'hono';
import { defaultClaudeGlobalConfigDirs } from '../../providers/adapters/claude-skills-materialization.js';
import {
  appHomeProfileDir,
  claudeAppHomeEnv,
  clearAppHomeProfile,
  codexAppHomeEnv,
  ensureAppHomeProfile,
  type ImportClaudeGlobalSnapshotResult,
  importClaudeGlobalSnapshot,
  importCodexGlobalSnapshot,
  importMuseGlobalSnapshot,
  markAppHomeProfileImported,
  museAppHomeEnv,
  readAppHomeProfileStatus,
  readAppHomeProfileUsage,
} from '../../providers/app-home/app-home-profiles.js';
import {
  credentialProfileAppHomeDir,
  credentialProfileStorageId,
  ensureCredentialProfileAppHome,
  normalizeCredentialProfileRegistry,
} from '../../providers/app-home/credential-profile-registry.js';
import { detectClaudeAuthState } from '../../providers/auth/claude-auth.js';
import { type CliAuthState } from '../../providers/auth/cli-auth.js';
import {
  defaultCodexGlobalConfigDir,
  detectCodexAuthState,
} from '../../providers/auth/codex-auth.js';
import {
  defaultMuseConfigRoot,
  defaultMuseGlobalConfigDir,
  museCredentialState,
  withoutAmbientMuseApiKey,
} from '../../providers/auth/muse-auth.js';
import { savedAccountEnv } from '../../providers/auth/saved-account-env.js';
import { forgetCliProbes } from '../../providers/auth/shared-cli-probe.js';
import {
  maySignInEngines,
  maySignInSavedProfile,
} from '../../security/engine-login-authority.js';
import {
  managedEngineRefusalBody,
  managedEngineRefusalFor,
} from '../../security/managed-engine-limits.js';
import { engineAccountChanged } from '../../services/acp/engine-auth-status.js';
import {
  type BrowserCodeLoginManager,
  browserCodeLoginManager,
} from '../../services/connections/browser-code-login.js';
import {
  appHomeActive,
  type ConnectionEnvEngine,
  connectionSpawnEnv,
} from '../../services/connections/connection-env.js';
import { withConnectionNamespaceLock } from '../../services/connections/connection-namespace-lock.js';
import type { ConnectionService } from '../../services/connections/connection-service.js';
import {
  credentialNamespaceKey,
  type EnrolmentEngine,
  enrolmentCommand,
  verifyEnrolment,
} from '../../services/connections/credential-enrolment.js';
import {
  readOptedInCredentialUsage,
  type UsageFetchDeps,
} from '../../services/connections/credential-usage.js';
import {
  type DeviceCodeLoginManager,
  deviceCodeLoginManager,
} from '../../services/connections/device-code-login.js';
import { recordEngineAccountUsage } from '../../services/connections/engine-account-history.js';
import { readEngineAccountQuota } from '../../services/connections/engine-account-quota.js';
import {
  type EngineLoginCapabilities,
  engineLoginCapabilities,
  loginMechanisms,
} from '../../services/connections/engine-login-capabilities.js';
import { resolveLaunchCredential } from '../../services/connections/launch-credential.js';
import {
  type LoginAttemptRegistry,
  type LoginPin,
  LoginRefusedError,
  loginAttempts,
  readAttemptId,
  type SignInOutcome,
} from '../../services/connections/login-attempts.js';
import { NO_ENGINE_CHECKS } from '../../services/connections/no-engine-checks.js';
import { appHomeCleared, appHomeImport } from '../../telemetry/metrics.js';
import { mapWithConcurrency } from '../../utils/bounded-async.js';
import { resolveHomeDir } from '../../utils/paths.js';
import {
  appHomeImportRequestSchema,
  CREDENTIAL_PROFILE_ENV_REQUEST_MAX_BYTES,
  credentialProfileApplyRequestSchema,
  credentialProfileEnrollmentRequestSchema,
  credentialProfileEnvRequestSchema,
  credentialProfileImportRequestSchema,
  credentialProfileRefSchema,
  credentialProfileUpsertRequestSchema,
  credentialRecoveryPolicyRequestSchema,
  errorMessage,
  getBody,
  param,
  validate,
} from '../schemas/schemas.js';

interface AppHomeEngine {
  provider: EnrolmentEngine;
  credentialProfileEngineId: EnrolmentEngine;
  /** The global config folder an import copies from. */
  globalDir: () => string;
  /**
   * The engine's config-home variable and its env for a home — the one
   * definition sessions use too (`*AppHomeEnv`).
   */
  homeKey: string;
  /** Other variables the engine's auth reader honours to relocate its credential store. */
  credentialStoreKeys?: readonly string[];
  homeEnv: (dir: string) => Record<string, string>;
  /**
   * The value `homeKey` holds when nothing overrides it: the global home the
   * default account reads. Differs from {@link globalDir} only where the
   * home variable names a ROOT above the engine's own folder (Muse's
   * `XDG_CONFIG_HOME`).
   */
  defaultHome: () => string;
  /** The per-connection env layer, for engines that have one (#2072). */
  connectionEnvEngine?: ConnectionEnvEngine;
  importSnapshot: (opts: {
    globalDir: string;
    profileDir: string;
    includeCredentials: boolean;
  }) => Promise<ImportClaudeGlobalSnapshotResult>;
  /** `savedAccount`: read without the logins Station itself inherited. */
  detectAuthState: (
    profileDir: string,
    savedAccount?: boolean,
  ) => Promise<CliAuthState>;
  keychainAuthPossible: boolean;
}

/**
 * archive#896 wave 2: the two-entry engine table replacing wave 1's
 * claude-only guard. The claude entry preserves wave 1's behavior
 * byte-for-byte; the codex entry is new this wave (Step 4's import
 * allowlist, Step 3's `auth.json` auth detection).
 */
const APP_HOME_ENGINES: Record<string, AppHomeEngine> = {
  claude: {
    provider: 'claude',
    credentialProfileEngineId: 'claude',
    globalDir: () =>
      defaultClaudeGlobalConfigDirs()[0] ?? join(homedir(), '.claude'),
    homeKey: 'CLAUDE_CONFIG_DIR',
    credentialStoreKeys: ['CLAUDE_SECURESTORAGE_CONFIG_DIR'],
    homeEnv: claudeAppHomeEnv,
    defaultHome: () =>
      defaultClaudeGlobalConfigDirs()[0] ?? join(homedir(), '.claude'),
    connectionEnvEngine: 'claude',
    importSnapshot: importClaudeGlobalSnapshot,
    detectAuthState: (dir, savedAccount) =>
      detectClaudeAuthState({
        ...process.env,
        ...(savedAccount
          ? savedAccountEnv('claude', undefined, process.env)
          : {}),
        CLAUDE_CONFIG_DIR: dir,
      }),
    // macOS auth lives in the Keychain, config-dir-independent — an
    // 'unauthenticated' profile authState there does not mean sign-in will
    // actually prompt (docs/design/connections-onboarding.md §1.1).
    keychainAuthPossible: process.platform === 'darwin',
  },
  codex: {
    provider: 'codex',
    credentialProfileEngineId: 'codex',
    globalDir: () => defaultCodexGlobalConfigDir(),
    homeKey: 'CODEX_HOME',
    homeEnv: codexAppHomeEnv,
    defaultHome: () => defaultCodexGlobalConfigDir(),
    connectionEnvEngine: 'codex',
    importSnapshot: importCodexGlobalSnapshot,
    detectAuthState: (dir) => detectCodexAuthState(dir),
    // Codex auth is `auth.json`-based only — no macOS Keychain analog
    // (Ambiguity D); a `cli_auth_credentials_store = "keychain"` user reads
    // as `unauthenticated` here, disclosed in docs.
    keychainAuthPossible: false,
  },
  // #1942: Muse's home variable is `XDG_CONFIG_HOME`, a ROOT holding the
  // engine's `muse/` folder (`museAppHomeEnv`). It has no connection env
  // layer. Its credential is the `auth.json` file there (or META_API_KEY):
  // with an empty XDG root `muse usage` answers "not logged in" on a host
  // whose global home is signed in (live, Muse Code 1.4.18, macOS), so no
  // Keychain stands behind it.
  muse: {
    provider: 'muse',
    credentialProfileEngineId: 'muse',
    globalDir: () => defaultMuseGlobalConfigDir(),
    homeKey: 'XDG_CONFIG_HOME',
    homeEnv: museAppHomeEnv,
    defaultHome: () => defaultMuseConfigRoot(),
    importSnapshot: importMuseGlobalSnapshot,
    detectAuthState: async (dir) =>
      museCredentialState(
        withoutAmbientMuseApiKey({ ...process.env, XDG_CONFIG_HOME: dir }),
        existsSync,
      ),
    keychainAuthPossible: false,
  },
};

type DefaultAccountTarget =
  | {
      ok: true;
      engine: EnrolmentEngine;
      dir: string;
      homeEnv: Record<string, string>;
      /** The engine's bare command signs in the account the status check reads. */
      terminalSignIn: boolean;
    }
  | {
      ok: false;
      reason: string;
      /** Why no sign-in is offered; absent for Muse and an unknown engine. */
      unavailable?: 'own-folder' | 'connect-through' | 'connection-key';
      /**
       * Only where the account's own login state is still worth reading though
       * no sign-in is offered (the launch authenticates with something else):
       * the home the status check reads.
       */
      statusHome?: { dir: string; homeEnv: Record<string, string> };
    };

/** What the sheet and the route say for a default account that is not signed in from here. */
const OWN_SIGN_IN_REASON =
  'This connection keeps its sign-in in a folder of its own. Sign in with the engine’s own command on the computer Station runs on.';
const CONNECT_THROUGH_REASON =
  'This connection goes through a saved proxy, so its chats don’t use the engine’s own sign-in. Choose the engine’s own account under Runs through to sign in here.';
const CONNECTION_KEY_REASON =
  'This connection’s custom settings give the engine a key of its own, so its chats don’t use the engine’s own sign-in. Choose the engine’s own account under Runs through to sign in here.';

/**
 * Where an engine's default account keeps its credential, from the connection's
 * saved settings and nothing else: the engine's own default home, or Station's
 * app home when the connection uses it. A connection whose sessions run under a
 * config home of its own has no such place (its sign-in is the engine's own
 * command on the host), and neither does an engine Station does not sign in.
 * One definition for the login routes, the accounts read and the runtime's
 * check of what a first send was bound to.
 */
export function defaultAccountTarget(
  id: string,
  config: Record<string, unknown> | undefined,
): DefaultAccountTarget {
  const home = defaultAccountHome(id, config);
  // The default account is signed in to only where a launch would use it: a
  // **Runs through** route or an explicit credential in the connection's
  // environment authenticates the session instead, so a sign-in to the CLI
  // account would not be the credential the chat runs on. That is decided
  // first, from the launch credential itself, so a connection that also keeps
  // a config home of its own is not told to sign in to that home: the launch
  // would not use its login. The custom home keeps its restriction, though: its
  // login state is not read (no status home) and nothing is signed in there.
  const engine = APP_HOME_ENGINES[id]?.connectionEnvEngine;
  const launch = engine
    ? resolveLaunchCredential(engine, config).kind
    : undefined;
  if (launch === 'proxy' || launch === 'override')
    return {
      ok: false,
      reason:
        launch === 'proxy' ? CONNECT_THROUGH_REASON : CONNECTION_KEY_REASON,
      unavailable: launch === 'proxy' ? 'connect-through' : 'connection-key',
      ...(home.ok
        ? { statusHome: { dir: home.dir, homeEnv: home.homeEnv } }
        : {}),
    };
  return home;
}

function defaultAccountHome(
  id: string,
  config: Record<string, unknown> | undefined,
): DefaultAccountTarget {
  const engine = APP_HOME_ENGINES[id];
  if (!engine) return { ok: false, reason: 'Unknown engine connection.' };
  if (engine.provider === 'muse')
    return {
      ok: false,
      reason: 'Station signs in Claude Code and Codex from here.',
    };
  const overlay = engine.connectionEnvEngine
    ? connectionSpawnEnv(config, engine.connectionEnvEngine)
    : undefined;
  // Every variable the engine's own auth reader honours to find its
  // credential, not only the config home: Claude Code's secure-storage
  // override moves the credential store on its own, so a connection that sets
  // it keeps its sign-in somewhere this default account does not read.
  const selectors = new Set(
    [engine.homeKey, ...(engine.credentialStoreKeys ?? [])].map((k) =>
      k.toUpperCase(),
    ),
  );
  if (
    overlay &&
    Object.keys(overlay).some((k) => selectors.has(k.toUpperCase()))
  )
    return {
      ok: false,
      reason: OWN_SIGN_IN_REASON,
      unavailable: 'own-folder',
    };
  if (appHomeActive(config)) {
    const dir = appHomeProfileDir(id);
    return {
      ok: true,
      engine: engine.provider,
      dir,
      homeEnv: engine.homeEnv(dir),
      terminalSignIn: false,
    };
  }
  return {
    ok: true,
    engine: engine.provider,
    dir: engine.defaultHome(),
    homeEnv: {},
    terminalSignIn: true,
  };
}

/**
 * An opaque name for a credential namespace: it changes when the namespace
 * does and carries no path, so it may be shown to a paired device and held by
 * a client as what it expects.
 */
export function credentialNamespaceName(
  engine: EnrolmentEngine,
  dir: string,
  homeEnv?: Record<string, string>,
): string {
  return createHash('sha256')
    .update(credentialNamespaceKey(engine, dir, homeEnv))
    .digest('hex')
    .slice(0, 32);
}

/**
 * The credential selection a session on this engine connection is given when
 * the Agent pins nothing: the active saved account, else the default account
 * and the namespace it runs in. From the connection's saved settings, the same
 * ones the session's environment is built from.
 */
export function selectCredentialFromSettings(
  connectionId: string,
  settings:
    | { credentialRecovery?: unknown; config?: Record<string, unknown> }
    | undefined,
): {
  activeProfileRef: string | null;
  namespace?: string;
  launch?: 'proxy' | 'override';
} {
  const activeProfileRef =
    normalizeCredentialProfileRegistry(settings?.credentialRecovery)
      .activeProfileRef ?? null;
  if (activeProfileRef) return { activeProfileRef };
  const target = defaultAccountTarget(connectionId, settings?.config);
  // What actually authenticates a launch, from the same settings: a proxy key
  // or an explicit credential replaces the CLI login a default sign-in is for.
  const launchEngine = APP_HOME_ENGINES[connectionId]?.connectionEnvEngine;
  const launchKind = launchEngine
    ? resolveLaunchCredential(launchEngine, settings?.config).kind
    : 'cli-login';
  return {
    activeProfileRef: null,
    ...(launchKind !== 'cli-login' ? { launch: launchKind } : {}),
    ...(target.ok
      ? {
          namespace: credentialNamespaceName(
            target.engine,
            target.dir,
            target.homeEnv,
          ),
        }
      : {}),
  };
}

function sameEnv(
  left: Record<string, string>,
  right: Record<string, string>,
): boolean {
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && right[key] === left[key])
  );
}

/**
 * A sign-in state read from the engine's own files, which starts nothing. Where
 * the credential can live outside those files (the macOS Keychain), an absent
 * file does not show signed out, so it reads as unknown.
 */
async function authStateFromFiles(
  engine: AppHomeEngine,
  dir: string,
  savedAccount = false,
): Promise<CliAuthState> {
  const state = await engine.detectAuthState(dir, savedAccount);
  return state === 'unauthenticated' && engine.keychainAuthPossible
    ? 'unknown'
    : state;
}

function unsupportedConnectionResponse(id: string) {
  return {
    success: false as const,
    error: `App home profiles are not available for '${id}'.`,
  };
}

/** Plain-language messages for `ImportClaudeGlobalSnapshotResult`'s machine-readable `reason` — the raw reason string is still returned in `data.reason` for API/test consumers. */
const IMPORT_FAILURE_MESSAGES: Record<string, string> = {
  'global-config-dir-missing':
    'No global engine config folder was found to import from.',
  'global-config-dir-unreadable':
    'The global engine config folder could not be read.',
  'profile-dir-outside-app-homes-root':
    'The app home profile could not be resolved to a safe location.',
};

function importFailureMessage(reason: string | undefined): string {
  return (
    (reason && IMPORT_FAILURE_MESSAGES[reason]) ||
    `App home import failed${reason ? `: ${reason}` : '.'}`
  );
}

/**
 * archive#896 wave 2: DELETE-while-enabled guard copy — verbatim, this is the
 * spec (Accepted gap, Ambiguity F: the saved-config 409 proxy does not
 * close the window where a session already live under the profile keeps
 * running after a clear; documented in docs/design/connections-onboarding.md
 * §1.1, not solved this wave).
 *
 * MED (security review 1a028fde, accepted — no serialization built): the
 * `isUseAppHomeEnabled` check and the `clearAppHomeProfile` call below are
 * not atomic with a concurrent connection save — a save that flips
 * `useAppHome` back on between them can leave it enabled with the profile
 * just removed. This self-heals: `getAppHomeEnv`'s closure runs
 * `ensureAppHomeProfile` per session, lazily recreating the profile at the
 * next session start, and the only actor able to race this window is the
 * user's own UI acting on their own Station-owned config — not a
 * cross-user or cross-trust-boundary hazard.
 */
const APP_HOME_ENABLED_CLEAR_REFUSAL =
  'Turn off "Run sessions in a Station-managed app home" for this connection before clearing its app home.';

type CredentialRecoveryConnectionService = Pick<
  ConnectionService,
  | 'getConnection'
  | 'getCredentialRecovery'
  | 'upsertCredentialProfile'
  | 'deleteCredentialProfile'
  | 'setCredentialProfileEnrollment'
  | 'setCredentialProfileEnv'
  | 'setCredentialRecoveryAutomaticPolicy'
  | 'applyCredentialProfile'
> &
  Partial<
    Pick<
      ConnectionService,
      'readQuotaSnapshot' | 'signInRefusal' | 'noteSignedInAgain'
    >
  >;

/** What an allowance read answers for an engine that is turned off. */
const ENGINE_OFF_ALLOWANCE_REASON =
  'Station reads this once the engine is turned on.';

export function createAppHomeRoutes(deps?: {
  isUseAppHomeEnabled?: (id: string) => Promise<boolean>;
  connectionService?: CredentialRecoveryConnectionService;
  /**
   * Injected so a route test observes a login surface without spawning the
   * engine's CLI. The default probes for real: what an engine supports is not
   * something this file is allowed to assert on its own.
   */
  isLoginReadCurrent?: (request: Request) => boolean;
  loginCapabilities?: (
    engine: EnrolmentEngine,
  ) => Promise<EngineLoginCapabilities>;
  deviceCodeLogins?: DeviceCodeLoginManager;
  /** Station adds a signed-in engine and its Agent; the sign-in waits for it. */
  engineSignedIn?: (engine: LoginPin['engine']) => Promise<void>;
  /** Which sign-in attempts were cancelled by id; the runtime's shared one by default. */
  loginAttempts?: LoginAttemptRegistry;
  /**
   * Who may sign in (a saved profile, or the default account). The shared
   * predicate by default; injected so a route test needs no auth boundary.
   */
  mayLogin?: (c: Context, savedProfile: boolean) => boolean;
  accountAuth?: typeof verifyEnrolment;
  accountUsage?: typeof readEngineAccountQuota;
  loadProviderAllowanceReceipts?: () => Promise<
    Readonly<Record<string, string | null>> | undefined
  >;
  privateAllowanceDeps?: UsageFetchDeps;
}) {
  const app = new Hono();

  // #4515: setting up an engine the managed policy does not allow is
  // refused: these writes import its global credentials into a profile,
  // change a profile's credentials, or start its sign-in. Removal (DELETE)
  // is never refused. Reads report the engine unavailable at their seams
  // (usage, sign-in status) without reading its credentials.
  app.use('/agent/:id/*', async (c, next) => {
    if (['POST', 'PUT', 'PATCH'].includes(c.req.method)) {
      const engine = Object.hasOwn(APP_HOME_ENGINES, param(c, 'id'))
        ? APP_HOME_ENGINES[param(c, 'id')]
        : undefined;
      const refusal = engine ? managedEngineRefusalFor(engine.provider) : null;
      if (refusal) return c.json(managedEngineRefusalBody(refusal), 403);
    }
    await next();
  });
  const readLoginCapabilities =
    deps?.loginCapabilities ?? ((engine) => engineLoginCapabilities(engine));
  const deviceCodeLogins = () =>
    deps?.deviceCodeLogins ?? deviceCodeLoginManager();
  const readAccountAuth = deps?.accountAuth ?? verifyEnrolment;
  const readAccountUsage = deps?.accountUsage ?? readEngineAccountQuota;

  const credentialRecoveryContext = async (
    id: string,
  ): Promise<
    | {
        engine?: AppHomeEngine;
        recovery: CredentialRecoveryGroupProjection;
        service: CredentialRecoveryConnectionService;
        connection: NonNullable<
          Awaited<
            ReturnType<CredentialRecoveryConnectionService['getConnection']>
          >
        >;
      }
    | undefined
  > => {
    const service = deps?.connectionService;
    if (!service) return undefined;
    // Its kind, capabilities and switch are all this read needs, so it is not
    // inspected (inspection can start the engine).
    const connection = await service.getConnection(id, NO_ENGINE_CHECKS);
    if (
      connection?.kind !== 'agent' ||
      !connection.capabilities.includes('agent-runtime')
    ) {
      return undefined;
    }
    const recovery = await service.getCredentialRecovery(id);
    return { engine: APP_HOME_ENGINES[id], recovery, service, connection };
  };

  const credentialRecoveryUnavailable = () => ({
    success: false as const,
    error: 'Credential recovery is not available for this connection.',
  });

  const credentialRecoveryConflict = (
    application?: CredentialProfileApplicationProjection,
  ) => ({
    success: false as const,
    error:
      'Credential recovery state changed before the request could complete.',
    ...(application ? { data: application } : {}),
  });

  const profileRefFromParam = (value: string) => {
    const parsed = credentialProfileRefSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  };

  const accountTarget = async (id: string, ref: string | undefined) => {
    const context = await credentialRecoveryContext(id);
    if (!context?.engine) return undefined;
    if (ref !== undefined) {
      if (
        !profileRefFromParam(ref) ||
        !context.recovery.profiles.some((p) => p.ref === ref)
      )
        return undefined;
      return {
        ...context,
        engine: context.engine,
        dir: credentialProfileAppHomeDir(
          context.engine.credentialProfileEngineId,
          ref,
        ),
        ref,
      };
    }
    const engine = context.engine;
    const env: Record<string, string> = {
      ...(engine.connectionEnvEngine
        ? connectionSpawnEnv(
            context.connection.config,
            engine.connectionEnvEngine,
          )
        : {}),
      ...(appHomeActive(context.connection.config)
        ? engine.homeEnv(appHomeProfileDir(id))
        : {}),
    };
    return {
      ...context,
      engine: context.engine,
      dir: env[engine.homeKey]?.trim() || engine.defaultHome(),
      env,
      ref: undefined,
    };
  };
  const currentAccountRequest = (request: Request) =>
    deps?.isLoginReadCurrent?.(request) === true;
  const allowanceBinding = (
    engine: EngineAccountEngine,
    id: string,
    account: { dir: string; ref?: string | null; env?: NodeJS.ProcessEnv },
  ) => {
    if (!deps?.loadProviderAllowanceReceipts || engine === 'muse') return;
    const env = { ...process.env, ...account.env };
    const defaultClaudeDir = join(homedir(), '.claude').normalize('NFC');
    const override =
      account.ref == null ? env.CLAUDE_SECURESTORAGE_CONFIG_DIR : undefined;
    const claudeNamespace =
      engine === 'claude'
        ? {
            dir: (override === undefined
              ? account.dir
              : override || defaultClaudeDir
            ).normalize('NFC'),
            defaultNamespace:
              account.ref == null &&
              (override === '' ||
                (override === undefined &&
                  !env.CLAUDE_CONFIG_DIR &&
                  account.dir === defaultClaudeDir)),
          }
        : undefined;
    const dir = claudeNamespace?.dir ?? account.dir;
    let physicalDir = dir;
    try {
      physicalDir = realpathSync(dir);
    } catch {
      // The account can be configured before its credential store exists.
    }
    // Bind consent to the selected config home without exposing local paths.
    const accountKey = createHash('sha256')
      .update(
        JSON.stringify([
          resolveHomeDir(),
          id,
          engine,
          account.ref ?? null,
          dir,
          physicalDir,
          claudeNamespace?.defaultNamespace,
          claudeNamespace && process.env.USER,
        ]),
      )
      .digest('hex');
    const provider: ProviderAllowanceChoice['provider'] =
      engine === 'claude' ? 'Anthropic' : 'OpenAI';
    return { accountKey, provider, dir, claudeNamespace };
  };
  const engineIsOff = (target: {
    connection: { enabled?: boolean };
  }): boolean => target.connection.enabled === false;
  const readPrivateAllowance = async (
    request: Request,
    id: string,
    target: NonNullable<Awaited<ReturnType<typeof accountTarget>>>,
  ) => {
    // A turned-off engine is never asked: the opt-in read authenticates to the
    // provider with the account's stored credential, which an off engine has
    // no business using.
    if (engineIsOff(target)) return;
    const binding = allowanceBinding(target.engine.provider, id, target);
    if (!binding) return;
    return readOptedInCredentialUsage(
      target.engine.provider,
      binding.dir,
      async () => {
        if (request.signal.aborted || !currentAccountRequest(request)) return;
        const revision = (await deps?.loadProviderAllowanceReceipts?.())?.[
          binding.accountKey
        ];
        if (
          revision !== PROVIDER_ALLOWANCE_NOTICE_REVISION ||
          request.signal.aborted ||
          !currentAccountRequest(request)
        )
          return undefined;
        const current = await accountTarget(id, target.ref);
        if (
          !current ||
          allowanceBinding(current.engine.provider, id, current)?.accountKey !==
            binding.accountKey ||
          request.signal.aborted ||
          !currentAccountRequest(request)
        )
          return;
        const confirmed = (await deps?.loadProviderAllowanceReceipts?.())?.[
          binding.accountKey
        ];
        return !request.signal.aborted && currentAccountRequest(request)
          ? confirmed
          : undefined;
      },
      {
        claudeNamespace: binding.claudeNamespace,
        deps: deps?.privateAllowanceDeps,
      },
    ).catch(() => undefined);
  };

  const accountRefusal = (c: Context) =>
    c.json({ error: { code: 'insufficient_scope' } }, 403);
  const loginProjection = (
    record: ReturnType<DeviceCodeLoginManager['status']>,
  ): EngineAccountLogin | undefined => {
    if (!record) return undefined;
    const {
      engine,
      phase,
      startedAt,
      expiresAt,
      verificationUri,
      userCode,
      reason,
    } = record;
    return {
      engine,
      mechanism: 'device-code',
      phase,
      startedAt,
      expiresAt,
      ...(verificationUri ? { verificationUri } : {}),
      ...(userCode ? { userCode } : {}),
      ...(reason ? { reason } : {}),
    };
  };
  app.get('/agent/:id/accounts', async (c) => {
    if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
    const withSignIn = c.req.query('fields') === 'sign-in';
    try {
      const base = await accountTarget(param(c, 'id'), undefined);
      if (!base) return c.json(credentialRecoveryUnavailable(), 404);
      if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
      // Listing the accounts of an engine that is turned off reads files only:
      // asking how it signs in, or whether an account is signed in, runs the
      // engine's program, so its sign-in states come from the engine's files.
      const mayStart = base.connection.enabled;
      const capabilities = mayStart
        ? await readLoginCapabilities(base.engine.provider)
        : undefined;
      const login =
        capabilities && loginMechanisms(capabilities).includes('browser-code')
          ? 'browser-code'
          : capabilities &&
              loginMechanisms(capabilities).includes('device-code')
            ? 'device-code'
            : 'unavailable';
      const receipts = await deps
        ?.loadProviderAllowanceReceipts?.()
        .catch(() => undefined);
      const accounts: EngineAccounts['accounts'] = [];
      for (const item of [
        {
          ref: null,
          label: 'Default account',
          dir: base.dir,
          env: 'env' in base ? base.env : undefined,
        },
        ...base.recovery.profiles.map((p) => ({
          ref: p.ref,
          label: p.label || p.ref,
          dir: credentialProfileAppHomeDir(
            base.engine.credentialProfileEngineId,
            p.ref,
          ),
        })),
      ]) {
        if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
        // The default account's status check runs from the same trusted resolver
        // as its login: Station's scrubbed environment plus the namespace
        // Station derives, never the connection's saved overlay. A connection
        // that keeps a config home of its own has no resolver, so no
        // subprocess runs for it and its state reads unknown.
        const at =
          item.ref === null ? loginTarget(param(c, 'id'), base) : undefined;
        // Where its login state is read: the default account's home, also for
        // a launch that authenticates with something else (a proxy key, an
        // explicit credential), whose CLI login is still a fact worth showing.
        const statusHome = at?.ok
          ? { dir: at.dir, homeEnv: at.homeEnv }
          : at?.statusHome;
        const state =
          item.ref === null
            ? statusHome
              ? // A turned-off engine is not run to read a state: it comes
                // from the engine's files (the engine-off words, 2.21).
                mayStart
                ? (
                    await readAccountAuth(
                      base.engine.provider,
                      statusHome.dir,
                      undefined,
                      statusHome.homeEnv,
                    )
                  ).state
                : await authStateFromFiles(base.engine, statusHome.dir)
              : base.engine.provider === 'muse'
                ? mayStart
                  ? (
                      await readAccountAuth(
                        base.engine.provider,
                        item.dir,
                        undefined,
                        item.env,
                      )
                    ).state
                  : await authStateFromFiles(base.engine, item.dir)
                : ('unknown' as const)
            : !existsSync(item.dir)
              ? 'unauthenticated'
              : mayStart
                ? (await readAccountAuth(base.engine.provider, item.dir)).state
                : await authStateFromFiles(base.engine, item.dir, true);
        // The engine's own refusal counts more than its status.
        const expired =
          state === 'authenticated' &&
          !!base.service.signInRefusal?.(base.engine.provider, item.ref);
        const binding = allowanceBinding(
          base.engine.provider,
          param(c, 'id'),
          item,
        );
        const providerAllowance: ProviderAllowanceChoice | undefined = binding
          ? {
              accountKey: binding.accountKey,
              provider: binding.provider,
              notice: `Station reads this from an undocumented ${binding.provider} endpoint using this account's saved sign-in. It identifies as Station. The provider may change or block it.`,
              noticeRevision: PROVIDER_ALLOWANCE_NOTICE_REVISION,
              enabled:
                receipts?.[binding.accountKey] ===
                PROVIDER_ALLOWANCE_NOTICE_REVISION,
            }
          : undefined;
        // The default account is offered a login only where the login route
        // will run one, and says whether the engine's bare command reaches the
        // account this check reads.
        accounts.push({
          ref: item.ref,
          ...(providerAllowance ? { providerAllowance } : {}),
          label: item.label,
          authState: expired ? 'unauthenticated' : state,
          login: at && !at.ok ? 'unavailable' : login,
          // The sign-in fields are for a client that asked for them
          // (`?fields=sign-in`): an older client's strict parser would refuse
          // an account entry that carries a field it does not know.
          ...(withSignIn
            ? {
                ...(at?.ok ? { terminalSignIn: at.terminalSignIn } : {}),
                ...(at && !at.ok ? { terminalSignIn: false } : {}),
                ...(at && !at.ok && at.unavailable
                  ? { signInUnavailable: at.unavailable }
                  : {}),
                // Each account says what this caller may do with it: the
                // default account and a saved profile are admitted by
                // different checks.
                ...(expired && c.req.query('expired') !== undefined
                  ? { signInExpired: true }
                  : {}),
                signInAllowed: mayLogin(c, item.ref !== null),
                ...(at?.ok
                  ? {
                      namespace: credentialNamespaceName(
                        at.engine,
                        at.dir,
                        at.homeEnv,
                      ),
                    }
                  : {}),
              }
            : {}),
        });
      }
      if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
      return c.json({
        success: true,
        data: {
          engine: base.engine.provider,
          accounts,
          activeProfileRef: base.recovery.application.activeProfileRef ?? null,
          // The same predicate the login routes admit with, so a screen never
          // offers what the route would refuse.
          ...(withSignIn ? { allowed: { signIn: mayLogin(c, false) } } : {}),
        } satisfies EngineAccounts,
      });
    } catch {
      return c.json(
        { success: false, error: 'Accounts could not be loaded.' },
        500,
      );
    }
  });
  app.get('/agent/:id/account-usage', async (c) => {
    if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
    const requestStartedAt = new Date().toISOString();
    try {
      const target = await accountTarget(
        param(c, 'id'),
        c.req.query('profileRef'),
      );
      if (!target) return c.json(credentialRecoveryUnavailable(), 404);
      if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
      const connectionId = param(c, 'id');
      // Neither allowance path (the provider read the person opted into, nor
      // the engine's own reading) runs for an engine that is turned off.
      const privateUsage = engineIsOff(target)
        ? undefined
        : await readPrivateAllowance(c.req.raw, connectionId, target);
      if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
      const data: EngineAccountUsage =
        privateUsage ??
        (engineIsOff(target)
          ? {
              status: 'unknown',
              fetchedAt: new Date().toISOString(),
              reason: ENGINE_OFF_ALLOWANCE_REASON,
            }
          : await readAccountUsage(target.engine.provider, () =>
              target.service.readQuotaSnapshot?.(
                connectionId,
                target.ref ?? null,
              ),
            ));
      if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
      const history = await recordEngineAccountUsage(
        {
          engine: target.engine.provider,
          connectionId: param(c, 'id'),
          ref: target.ref ?? null,
          dir: target.dir,
        },
        data,
        {
          requestStartedAt,
          beforeCommit: () => {
            if (!currentAccountRequest(c.req.raw))
              throw new Error('Account read authority changed.');
          },
        },
      ).catch(() => ({
        status: 'unavailable' as const,
        retentionDays: 30,
        observations: [],
      }));
      if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
      if (data.status === 'ok' && c.req.query('fields') !== 'window-scope') {
        const windows = data.windows.map(
          ({ scope: _scope, ...window }) => window,
        );
        return c.json({ success: true, data: { ...data, windows, history } });
      }
      return c.json({ success: true, data: { ...data, history } });
    } catch {
      return c.json(
        { success: false, error: 'Account limits could not be loaded.' },
        500,
      );
    }
  });
  /**
   * Where a sign-in for this target runs and is read, resolved once per request
   * and then used for every call it makes (status, start, code, cancel), so one
   * request cannot read one namespace and act on another.
   *
   * A saved profile signs in under its own home. The default account signs in
   * only where Station itself can name the credential's home: the engine's own
   * default home, or Station's app home when the connection uses it. The
   * connection's saved overlay (its variables, a config home) is never an input
   * to a login, so a connection edit made with the ordinary operate grant cannot
   * change which program runs, with what environment, or where it writes. A
   * connection whose sessions run under a config home of its own is refused
   * here: its sign-in is the engine's own command on the host.
   */
  const loginTarget = (
    id: string,
    target: NonNullable<Awaited<ReturnType<typeof accountTarget>>>,
  ):
    | DefaultAccountTarget
    | {
        ok: true;
        engine: EnrolmentEngine;
        dir: string;
        homeEnv?: Record<string, string>;
        /** The engine's bare command signs in the account the status check reads. */
        terminalSignIn: boolean;
      } => {
    const engine = target.engine.provider;
    if (target.ref !== undefined)
      return { ok: true, engine, dir: target.dir, terminalSignIn: false };
    return defaultAccountTarget(id, target.connection.config);
  };
  const attempts = () => deps?.loginAttempts ?? loginAttempts();
  const mayLogin = (c: Context, savedProfile: boolean) =>
    (
      deps?.mayLogin ??
      ((ctx, saved) =>
        saved ? maySignInSavedProfile(ctx) : maySignInEngines(ctx))
    )(c, savedProfile);
  const readQueryAttemptId = (c: Context) =>
    readAttemptId(c.req.query('attemptId'));
  /** A pin's target, shaped as the managers take it. */
  const pinnedTarget = (pin: LoginPin) => ({
    ok: true as const,
    engine: pin.engine,
    dir: pin.dir,
    ...(pin.homeEnv ? { homeEnv: pin.homeEnv } : {}),
  });
  /**
   * Resolve the login a request is about, once, or the response that ends it.
   *
   * An attempt the server already pinned is addressed by its pin, never by the
   * connection's current configuration: a status read, a code or a cancel for
   * attempt X reaches X's own namespace even if the connection was edited since,
   * and is authorized against the account that attempt was started for.
   * Anything else resolves from the current configuration.
   */
  const resolveLogin = async (c: Context, attemptId?: string) => {
    const id = param(c, 'id');
    // Who may do this is decided before anything about the target is looked up,
    // so a refusal never tells a caller whether a saved profile exists.
    if (
      !attempts().pinFor(attemptId) &&
      !mayLogin(c, c.req.query('profileRef') !== undefined)
    )
      return { response: accountRefusal(c) };
    const selector = c.req.query('profileRef');
    /** An id this server pinned is that attempt's, for its own account only. */
    const pinnedResolution = (pinned: LoginPin) => {
      // Another connection's id, or an account the request names that is not
      // the pinned one, is nobody's attempt here: nothing is shown or done.
      if (
        pinned.connectionId !== id ||
        (selector === undefined
          ? pinned.accountRef !== null
          : selector !== pinned.accountRef)
      )
        return {
          response: c.json({
            success: true,
            data: { login: null, attempt: 'none' },
          }),
        };
      if (!mayLogin(c, pinned.accountRef !== null))
        return { response: accountRefusal(c) };
      return { at: pinnedTarget(pinned), pin: pinned };
    };
    const pinned = attempts().pinFor(attemptId);
    if (pinned) return pinnedResolution(pinned);
    const target = await accountTarget(id, selector);
    if (!target)
      return { response: c.json(credentialRecoveryUnavailable(), 404) };
    if (!currentAccountRequest(c.req.raw))
      return { response: accountRefusal(c) };
    if (!mayLogin(c, target.ref !== undefined))
      return { response: accountRefusal(c) };
    // A start for this id may have pinned it while the target was being
    // resolved: the pin, not the target just read, is the attempt's.
    const pinnedMeanwhile = attempts().pinFor(attemptId);
    if (pinnedMeanwhile) return pinnedResolution(pinnedMeanwhile);
    const at = loginTarget(id, target);
    if (!at.ok)
      return { response: c.json({ success: true, data: { login: null } }) };
    return { at, pin: undefined };
  };
  app.get('/agent/:id/account-login', async (c) => {
    if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
    const attemptId = readQueryAttemptId(c);
    if (attemptId === null)
      return c.json({ success: false, error: 'Invalid sign-in request.' }, 400);
    const resolved = await resolveLogin(c, attemptId);
    if ('response' in resolved) return resolved.response;
    const { at } = resolved;
    if (!attemptId) {
      const login =
        at.engine === 'claude'
          ? browserCodeLoginManager().get(at.dir, at.homeEnv)
          : loginProjection(
              deviceCodeLogins().status(at.dir, at.engine, at.homeEnv),
            );
      return c.json({ success: true, data: { login: login ?? null } });
    }
    // Asked for by attempt id: whose login is this? The sheet's own attempt
    // (`yours`), a login somebody else started on the same account (`other`,
    // shown as already running, never adopted), or nothing live.
    // An attempt id belongs to the connection and engine it was started on:
    // asked for under another connection it is nobody's, never shown.
    const heldHere = (pin: LoginPin | undefined) =>
      pin?.connectionId === param(c, 'id') && pin.engine === at.engine;
    const claudeFound =
      at.engine === 'claude'
        ? browserCodeLoginManager().findByAttempt(attemptId, at.dir, at.homeEnv)
        : undefined;
    const deviceFound =
      at.engine === 'claude'
        ? undefined
        : deviceCodeLogins().findByAttempt(
            attemptId,
            at.engine,
            at.dir,
            at.homeEnv,
          );
    const own = claudeFound
      ? heldHere(claudeFound.pin)
        ? claudeFound.record
        : undefined
      : deviceFound && heldHere(deviceFound.pin)
        ? loginProjection(deviceFound.record)
        : undefined;
    if (own)
      return c.json({ success: true, data: { login: own, attempt: 'yours' } });
    const current =
      at.engine === 'claude'
        ? browserCodeLoginManager().get(at.dir, at.homeEnv)
        : loginProjection(
            deviceCodeLogins().status(at.dir, at.engine, at.homeEnv),
          );
    const live =
      current &&
      ['starting', 'awaiting-code', 'awaiting-approval', 'verifying'].includes(
        current.phase,
      );
    return c.json({
      success: true,
      data: live
        ? { login: current, attempt: 'other' }
        : { login: null, attempt: 'none' },
    });
  });
  app.delete('/agent/:id/account-login', async (c) => {
    if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
    const attemptId = readQueryAttemptId(c);
    if (attemptId === null)
      return c.json({ success: false, error: 'Invalid sign-in request.' }, 400);
    // The default account is only ever cancelled as one named attempt: a cancel
    // with no id would stop whichever login is running on the namespace. (A
    // saved profile keeps its no-id cancel: its namespace is its own.)
    if (!attemptId && c.req.query('profileRef') === undefined)
      return c.json(
        { success: false, error: 'A sign-in request names its attempt.' },
        400,
      );
    // Who and what this is is decided first, then the id is remembered: a
    // start still on its way finds its id cancelled and never spawns, whether
    // or not a login is registered yet, and a caller who may not cancel records
    // nothing. The record is scoped to the namespace this caller was authorized
    // for, so it never cancels the same id somewhere else.
    const resolved = await resolveLogin(c, attemptId);
    if ('response' in resolved) return resolved.response;
    const { at } = resolved;
    if (attemptId)
      attempts().cancel(
        attemptId,
        credentialNamespaceKey(at.engine, at.dir, at.homeEnv),
      );
    const login =
      at.engine === 'claude'
        ? browserCodeLoginManager().cancel(at.dir, at.homeEnv, attemptId)
        : loginProjection(
            deviceCodeLogins().cancel(at.dir, at.engine, at.homeEnv, attemptId),
          );
    return c.json({ success: true, data: { login: login ?? null } });
  });
  app.post('/agent/:id/account-login', async (c) => {
    if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
    let attemptId: string | undefined;
    // The namespace this start was authorized for, once known: a cancellation
    // is read under the same scope wherever it is read, including after a throw.
    let startScope: string | undefined;
    try {
      const id = param(c, 'id');
      if (!mayLogin(c, c.req.query('profileRef') !== undefined))
        return accountRefusal(c);
      const target = await accountTarget(id, c.req.query('profileRef'));
      if (!target) return c.json(credentialRecoveryUnavailable(), 404);
      if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
      // What was read about this account before is about to change.
      forgetCliProbes();
      const body: unknown = await c.req.json();
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some(
          (key) => key !== 'code' && key !== 'attemptId' && key !== 'namespace',
        )
      )
        return c.json(
          { success: false, error: 'Invalid sign-in request.' },
          400,
        );
      const sent = readAttemptId(
        'attemptId' in body ? body.attemptId : undefined,
      );
      if (sent === null)
        return c.json(
          { success: false, error: 'Invalid sign-in request.' },
          400,
        );
      attemptId = sent;
      if (!attemptId && c.req.query('profileRef') === undefined)
        return c.json(
          { success: false, error: 'A sign-in request names its attempt.' },
          400,
        );
      const code = 'code' in body ? body.code : undefined;
      // The namespace the person was shown when they asked to sign in. A start
      // for the default account must carry it (below it is compared with the
      // namespace as it is when the start runs).
      const openingNamespace =
        'namespace' in body && typeof body.namespace === 'string'
          ? body.namespace
          : undefined;
      if (
        'namespace' in body &&
        (typeof body.namespace !== 'string' ||
          body.namespace.length < 8 ||
          body.namespace.length > 64)
      )
        return c.json(
          { success: false, error: 'Invalid sign-in request.' },
          400,
        );
      if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
      if (code !== undefined) {
        // A code goes to the login of the attempt that is waiting for it: the
        // pinned target and that attempt's own process, never whichever login
        // is awaiting a code on the namespace now. A default account's code
        // names its attempt; only a saved profile's legacy flow may not.
        const pinned = attempts().pinFor(attemptId);
        if (target.ref === undefined && !(pinned && pinned.connectionId === id))
          return c.json(
            {
              success: false,
              error: 'This sign-in is no longer accepting a code.',
            },
            409,
          );
        if (
          typeof code !== 'string' ||
          (pinned?.engine ?? target.engine.provider) !== 'claude'
        )
          return c.json(
            { success: false, error: 'Invalid sign-in code.' },
            400,
          );
        const stillCurrent = () => currentAccountRequest(c.req.raw);
        let login: ReturnType<BrowserCodeLoginManager['submit']>;
        if (
          attemptId &&
          pinned &&
          (pinned.connectionId !== id ||
            pinned.accountRef !== (target.ref ?? null))
        )
          // An id pinned to another connection or account is not this
          // request's attempt.
          return c.json(
            {
              success: false,
              error: 'This sign-in is no longer accepting a code.',
            },
            409,
          );
        if (attemptId && pinned) {
          login = browserCodeLoginManager().submitByAttempt(
            attemptId,
            code,
            stillCurrent,
            pinned,
          );
        } else {
          // A saved profile's own flow, which sends no attempt id (or one this
          // server never pinned): its namespace is its own profile folder.
          const legacy = loginTarget(id, target);
          if (!legacy.ok)
            return c.json({ success: false, error: legacy.reason }, 409);
          login = browserCodeLoginManager().submit(
            legacy.dir,
            code,
            stillCurrent,
            legacy.homeEnv,
          );
        }
        return c.json({ success: true, data: { login } });
      }
      // One critical section per connection with the writes of the settings that
      // choose the namespace: the target is read again inside it, so a write that
      // began first has committed and is what this start compares against, and a
      // write that comes next waits for this start (then finds it live or
      // pending and is refused).
      return await withConnectionNamespaceLock(id, async () => {
        const target = await accountTarget(id, c.req.query('profileRef'));
        if (!target) return c.json(credentialRecoveryUnavailable(), 404);
        if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
        const at = loginTarget(id, target);
        if (!at.ok)
          return c.json(
            {
              success: false,
              error: at.reason,
              data: { outcome: 'unsupported' },
            },
            409,
          );
        const nsKey = credentialNamespaceKey(at.engine, at.dir, at.homeEnv);
        startScope = nsKey;
        if (attempts().isCancelled(attemptId, nsKey))
          return c.json(
            {
              success: false,
              error: 'This sign-in was cancelled.',
              data: { outcome: 'cancelled' },
            },
            409,
          );
        // What the person was shown must be what this start would use. The
        // default account's start names the namespace it was shown; one that
        // differs (the connection was switched meanwhile) is refused before an
        // id is reserved or anything is spawned, and the sheet says why.
        if (target.ref === undefined) {
          if (openingNamespace === undefined)
            return c.json(
              {
                success: false,
                error: 'A sign-in request names the namespace it was shown.',
              },
              400,
            );
          if (
            openingNamespace !==
            credentialNamespaceName(at.engine, at.dir, at.homeEnv)
          )
            return c.json(
              {
                success: false,
                error:
                  'Where this engine keeps its sign-in changed since you opened this. Open the sign-in again.',
                code: 'sign_in_namespace_changed',
                data: { outcome: 'namespace-changed' },
              },
              409,
            );
        }
        // The target is fixed here, for this attempt: engine, account and the
        // credential namespace. A second request naming the same id for another
        // target is refused, and every later step uses this pin.
        const wanted: LoginPin = {
          connectionId: id,
          accountRef: target.ref ?? null,
          engine: at.engine,
          dir: at.dir,
          ...(at.homeEnv ? { homeEnv: at.homeEnv } : {}),
        };
        const pin = attemptId ? attempts().pin(attemptId, wanted) : wanted;
        if (
          pin.connectionId !== wanted.connectionId ||
          pin.accountRef !== wanted.accountRef ||
          pin.engine !== wanted.engine ||
          pin.dir !== wanted.dir ||
          JSON.stringify(pin.homeEnv ?? {}) !==
            JSON.stringify(wanted.homeEnv ?? {})
        )
          return c.json(
            {
              success: false,
              error: 'This sign-in was started for another account.',
            },
            409,
          );
        if (target.ref)
          await ensureCredentialProfileAppHome(
            target.engine.credentialProfileEngineId,
            target.ref,
          );
        else if (pin.homeEnv && Object.keys(pin.homeEnv).length > 0)
          await mkdir(pin.dir, { recursive: true, mode: 0o700 });
        if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
        // Current means the person is still allowed to do this and has not
        // cancelled this attempt: checked again by the manager after every step
        // that awaits, so a cancel that lands mid-start stops it before a spawn.
        const stillWanted = () =>
          currentAccountRequest(c.req.raw) &&
          !attempts().isCancelled(attemptId, nsKey);
        // The engine refused this account, whatever its status says: signing
        // in replaces nothing that works.
        const refused = Boolean(
          target.service.signInRefusal?.(pin.engine, pin.accountRef),
        );
        const outcome: SignInOutcome = {
          refused,
          onSignedIn: async () => {
            // Kept while it ran, such as a Keychain that wasn't opened.
            forgetCliProbes();
            engineAccountChanged(pin.connectionId);
            if (refused)
              target.service.noteSignedInAgain?.(pin.engine, pin.accountRef);
            // Whoever waits for this sign-in can start a chat when it is done.
            if (pin.accountRef === null && pin.connectionId === pin.engine)
              await deps?.engineSignedIn?.(pin.engine);
          },
        };
        if (pin.engine === 'claude') {
          const login = await browserCodeLoginManager().start(
            pin.dir,
            stillWanted,
            pin.homeEnv,
            attemptId,
            pin,
            outcome,
          );
          if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
          const owned = attemptId
            ? browserCodeLoginManager().findByAttempt(
                attemptId,
                pin.dir,
                pin.homeEnv,
              ) !== undefined
            : undefined;
          return c.json({
            success: true,
            data: {
              login,
              ...(owned === undefined
                ? {}
                : { attempt: owned ? 'yours' : 'other' }),
            },
          });
        }
        const result = await deviceCodeLogins().start(
          pin.engine,
          pin.dir,
          stillWanted,
          pin.homeEnv,
          attemptId,
          pin,
          outcome,
        );
        if (!currentAccountRequest(c.req.raw)) return accountRefusal(c);
        if (result.kind === 'started' || result.kind === 'existing') {
          const owned = attemptId
            ? deviceCodeLogins().findByAttempt(
                attemptId,
                pin.engine,
                pin.dir,
                pin.homeEnv,
              ) !== undefined
            : undefined;
          return c.json({
            success: true,
            data: {
              login: loginProjection(result.record),
              ...(owned === undefined
                ? {}
                : { attempt: owned ? 'yours' : 'other' }),
            },
          });
        }
        return c.json(
          {
            success: false,
            error:
              'reason' in result
                ? result.reason
                : 'Sign-in did not start. Check its status before trying again.',
            data: { outcome: result.kind },
          },
          409,
        );
      });
    } catch (error) {
      if (attemptId && attempts().isCancelled(attemptId, startScope))
        return c.json(
          {
            success: false,
            error: 'This sign-in was cancelled.',
            data: { outcome: 'cancelled' },
          },
          409,
        );
      return c.json(
        {
          success: false,
          error:
            error instanceof LoginRefusedError
              ? error.message
              : 'Sign-in could not complete. Check its status before trying again.',
        },
        409,
      );
    }
  });

  // Credential recovery is a separate management surface. Unlike the legacy
  // app-home status route above, it never returns a profile directory: refs
  // are opaque registry identity only and resolve server-side to hashed paths.
  app.get('/agent/:id/device-code-profiles', async (c) => {
    const current = () => deps?.isLoginReadCurrent?.(c.req.raw) === true;
    const refused = () =>
      c.json({ error: { code: 'insufficient_scope' } }, 403);
    if (!current()) return refused();
    try {
      const context = await credentialRecoveryContext(param(c, 'id'));
      if (!context?.engine) return c.json(credentialRecoveryUnavailable(), 404);
      if (!current()) return refused();
      const engine = context.engine;
      // A turned-off engine is not run to list its profiles (see the
      // accounts read above): its sign-in states come from its files, and it
      // lists no sign-in options.
      const mayStart = context.connection.enabled;
      const capabilities = mayStart
        ? await readLoginCapabilities(engine.provider)
        : undefined;
      const mechanisms: Array<'device-code'> =
        capabilities && loginMechanisms(capabilities).includes('device-code')
          ? ['device-code']
          : [];
      const profiles: EngineLoginProfiles['profiles'] = [];
      for (const profile of context.recovery.profiles) {
        if (!current()) return refused();
        const dir = credentialProfileAppHomeDir(
          engine.credentialProfileEngineId,
          profile.ref,
        );
        // No target store exists yet: POST creates it before starting login.
        const authState = !existsSync(dir)
          ? 'unauthenticated'
          : mayStart
            ? (await verifyEnrolment(engine.provider, dir)).state
            : await authStateFromFiles(engine, dir, true);
        profiles.push({
          ref: profile.ref,
          ...(profile.label ? { label: profile.label } : {}),
          authState,
          mechanisms,
        });
      }
      if (!current()) return refused();
      return c.json({
        success: true,
        data: { profiles } satisfies EngineLoginProfiles,
      });
    } catch {
      return c.json(
        { success: false, error: 'Sign-in profiles could not be loaded.' },
        500,
      );
    }
  });

  app.get('/agent/:id/credential-recovery', async (c) => {
    try {
      const context = await credentialRecoveryContext(param(c, 'id'));
      if (!context) return c.json(credentialRecoveryUnavailable(), 404);
      return c.json({ success: true, data: context.recovery });
    } catch {
      return c.json(
        { success: false, error: 'Credential recovery could not be loaded.' },
        500,
      );
    }
  });

  app.post(
    '/agent/:id/credential-recovery/profiles',
    validate(credentialProfileUpsertRequestSchema),
    async (c) => {
      try {
        const context = await credentialRecoveryContext(param(c, 'id'));
        if (!context) return c.json(credentialRecoveryUnavailable(), 404);
        const body = getBody(c) as { ref: string; label?: string };
        const data = await context.service.upsertCredentialProfile(
          param(c, 'id'),
          body,
        );
        const profile = data.profiles.find(
          (candidate) => candidate.ref === body.ref,
        );
        if (!profile) {
          return c.json(credentialRecoveryConflict(), 409);
        }
        return c.json({ success: true, data });
      } catch {
        return c.json(credentialRecoveryConflict(), 409);
      }
    },
  );

  app.delete('/agent/:id/credential-recovery/profiles/:ref', async (c) => {
    const ref = profileRefFromParam(param(c, 'ref'));
    if (!ref)
      return c.json({ success: false, error: 'Validation failed' }, 400);
    try {
      const context = await credentialRecoveryContext(param(c, 'id'));
      if (!context) return c.json(credentialRecoveryUnavailable(), 404);
      if (!context.recovery.profiles.some((profile) => profile.ref === ref)) {
        return c.json(
          { success: false, error: 'Credential profile not found.' },
          404,
        );
      }
      const data = await context.service.deleteCredentialProfile(
        param(c, 'id'),
        ref,
      );
      if (data.profiles.some((profile) => profile.ref === ref)) {
        return c.json(credentialRecoveryConflict(), 409);
      }
      return c.json({ success: true, data });
    } catch {
      return c.json(credentialRecoveryConflict(), 409);
    }
  });

  app.put(
    '/agent/:id/credential-recovery/profiles/:ref/enrollment',
    validate(credentialProfileEnrollmentRequestSchema),
    async (c) => {
      const ref = profileRefFromParam(param(c, 'ref'));
      if (!ref)
        return c.json({ success: false, error: 'Validation failed' }, 400);
      try {
        const context = await credentialRecoveryContext(param(c, 'id'));
        if (!context) return c.json(credentialRecoveryUnavailable(), 404);
        if (!context.recovery.profiles.some((profile) => profile.ref === ref)) {
          return c.json(
            { success: false, error: 'Credential profile not found.' },
            404,
          );
        }
        const body = getBody(c) as { enrolled: boolean };
        const data = await context.service.setCredentialProfileEnrollment(
          param(c, 'id'),
          ref,
          body.enrolled,
        );
        if (data.group.enrolledProfileRefs.includes(ref) !== body.enrolled) {
          return c.json(credentialRecoveryConflict(), 409);
        }
        return c.json({ success: true, data });
      } catch {
        return c.json(credentialRecoveryConflict(), 409);
      }
    },
  );

  // #2966: replaces the profile's non-secret env overlay wholesale; `{}`
  // clears it. The schema refuses credential-shaped literals with a 400.
  app.put(
    '/agent/:id/credential-recovery/profiles/:ref/env',
    validate(credentialProfileEnvRequestSchema, {
      maxBodyBytes: CREDENTIAL_PROFILE_ENV_REQUEST_MAX_BYTES,
    }),
    async (c) => {
      const ref = profileRefFromParam(param(c, 'ref'));
      if (!ref)
        return c.json({ success: false, error: 'Validation failed' }, 400);
      try {
        const context = await credentialRecoveryContext(param(c, 'id'));
        if (!context) return c.json(credentialRecoveryUnavailable(), 404);
        if (!context.recovery.profiles.some((profile) => profile.ref === ref)) {
          return c.json(
            { success: false, error: 'Credential profile not found.' },
            404,
          );
        }
        const body = getBody(c) as { env: Record<string, string> };
        const data = await context.service.setCredentialProfileEnv(
          param(c, 'id'),
          ref,
          body.env,
        );
        const saved =
          data.profiles.find((profile) => profile.ref === ref)?.env ?? {};
        if (!sameEnv(saved, body.env)) {
          return c.json(credentialRecoveryConflict(), 409);
        }
        return c.json({ success: true, data });
      } catch {
        return c.json(credentialRecoveryConflict(), 409);
      }
    },
  );

  app.put(
    '/agent/:id/credential-recovery/policy',
    validate(credentialRecoveryPolicyRequestSchema),
    async (c) => {
      try {
        const context = await credentialRecoveryContext(param(c, 'id'));
        if (!context) return c.json(credentialRecoveryUnavailable(), 404);
        const body = getBody(c) as {
          automatic: boolean;
          allowancePreference?: {
            windowId: string;
            minimumRemainingPercent: number;
          } | null;
        };
        if (
          body.automatic &&
          context.recovery.application.capability === 'unsupported'
        ) {
          return c.json(
            {
              success: false,
              error:
                'Automatic credential recovery is unsupported for this connection.',
              data: context.recovery,
            },
            409,
          );
        }
        const data = await context.service.setCredentialRecoveryAutomaticPolicy(
          param(c, 'id'),
          body.automatic,
          body.allowancePreference,
        );
        if (data.policy.automatic !== body.automatic) {
          return c.json(credentialRecoveryConflict(), 409);
        }
        return c.json({ success: true, data });
      } catch {
        return c.json(credentialRecoveryConflict(), 409);
      }
    },
  );

  app.post(
    '/agent/:id/credential-recovery/profiles/:ref/import',
    validate(credentialProfileImportRequestSchema),
    async (c) => {
      const ref = profileRefFromParam(param(c, 'ref'));
      if (!ref)
        return c.json({ success: false, error: 'Validation failed' }, 400);
      try {
        const context = await credentialRecoveryContext(param(c, 'id'));
        if (!context) return c.json(credentialRecoveryUnavailable(), 404);
        if (!context.engine)
          return c.json(credentialRecoveryUnavailable(), 404);
        if (!context.recovery.profiles.some((profile) => profile.ref === ref)) {
          return c.json(
            { success: false, error: 'Credential profile not found.' },
            404,
          );
        }
        const body = getBody(c) as { includeCredentials?: boolean };
        const includeCredentials = body.includeCredentials === true;
        const profileId = credentialProfileStorageId(
          context.engine.credentialProfileEngineId,
          ref,
        );
        const { dir } = await ensureCredentialProfileAppHome(
          context.engine.credentialProfileEngineId,
          ref,
        );
        const result = await context.engine.importSnapshot({
          globalDir: context.engine.globalDir(),
          profileDir: dir,
          includeCredentials,
        });
        let provenanceUpdated = false;
        if (result.outcome === 'completed' && result.copied.length > 0) {
          const marked = await markAppHomeProfileImported(profileId, dir);
          if (!marked.ok) {
            return c.json(
              {
                success: false,
                error:
                  'Credential profile import could not update its provenance.',
              },
              500,
            );
          }
          provenanceUpdated = true;
        }
        appHomeImport.add(1, {
          provider: context.engine.provider,
          outcome:
            result.outcome === 'completed'
              ? result.copied.length > 0
                ? 'copied'
                : 'nothing-copied'
              : 'failed',
          credentials: includeCredentials ? 'included' : 'excluded',
        });
        if (result.outcome === 'failed') {
          return c.json(
            { success: false, error: importFailureMessage(result.reason) },
            400,
          );
        }
        return c.json({
          success: true,
          data: {
            outcome: 'completed',
            copied: result.copied,
            skipped: result.skipped,
            provenanceUpdated,
          },
        });
      } catch {
        return c.json(
          {
            success: false,
            error: 'Credential profile import could not complete.',
          },
          400,
        );
      }
    },
  );

  app.post(
    '/agent/:id/credential-recovery/profiles/:ref/apply',
    validate(credentialProfileApplyRequestSchema),
    async (c) => {
      const ref = profileRefFromParam(param(c, 'ref'));
      // Up to the switch itself nothing is changed, and the answer says so.
      if (!ref)
        return c.json(
          { success: false, error: 'Validation failed', persisted: false },
          400,
        );
      try {
        const context = await credentialRecoveryContext(param(c, 'id'));
        if (!context)
          return c.json(
            { ...credentialRecoveryUnavailable(), persisted: false },
            404,
          );
        if (context.recovery.application.capability === 'unsupported') {
          return c.json(
            {
              ...credentialRecoveryConflict(context.recovery.application),
              persisted: false,
            },
            409,
          );
        }
        if (!context.recovery.profiles.some((profile) => profile.ref === ref)) {
          return c.json(
            {
              success: false,
              error: 'Credential profile not found.',
              persisted: false,
            },
            404,
          );
        }
        const body = getBody(c) as { confirmed: true; timeoutMs?: number };
        const data = await context.service.applyCredentialProfile(
          param(c, 'id'),
          ref,
          body,
        );
        if (data.outcome !== 'adopted') {
          return c.json(credentialRecoveryConflict(data), 409);
        }
        return c.json({ success: true, data });
      } catch {
        return c.json(
          {
            success: false,
            error: 'Credential profile application could not be completed.',
          },
          409,
        );
      }
    },
  );

  app.get('/agent/:id/app-home', async (c) => {
    const id = param(c, 'id');
    const engine = APP_HOME_ENGINES[id];
    if (!engine) {
      return c.json(unsupportedConnectionResponse(id), 404);
    }
    try {
      const status = await readAppHomeProfileStatus(id);
      const authState = await engine.detectAuthState(status.dir);
      const usage = status.exists
        ? await readAppHomeProfileUsage(id)
        : undefined;
      return c.json({
        success: true,
        data: {
          profileDir: status.dir,
          exists: status.exists,
          seededFrom: status.seededFrom,
          importedAt: status.importedAt,
          authState,
          keychainAuthPossible: engine.keychainAuthPossible,
          ...(usage ? { usage } : {}),
        },
      });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  /**
   * archive#3552: this engine's accounts and how much of each account's quota
   * the provider says is spent.
   *
   * One entry per credential Station can actually reach: the connection's own
   * signed-in account (the engine's global config) plus every enrolled
   * credential profile. Reading is per-credential and independent — one
   * account's failure never suppresses another's, and a failure is reported as
   * `unknown` with a reason rather than a zeroed meter.
   */
  /**
   * archive#3549: what to run to sign this profile in, whether it already is,
   * and which login mechanisms the installed CLI was OBSERVED to offer.
   *
   * `command` is still returned rather than run: a terminal command Station
   * describes is the path for a mechanism Station cannot drive. `login` is
   * the second half — the engine's own answer about what it supports, and the
   * state of any device-code login already in flight for this profile.
   * Neither field is a static claim: `authState` comes from asking the
   * ENGINE (on macOS the credential can live in the Keychain, so an absent
   * file proves nothing) and every entry in `login.evidence` carries the argv
   * that produced it. `login.mechanisms` is derived here from that evidence,
   * so no mechanism can be reported that nothing observed.
   */
  app.get('/agent/:id/enrolment/:ref', async (c) => {
    const id = param(c, 'id');
    const engine = APP_HOME_ENGINES[id];
    if (!engine) return c.json(unsupportedConnectionResponse(id), 404);
    const ref = profileRefFromParam(param(c, 'ref'));
    if (!ref)
      return c.json({ success: false, error: 'Validation failed' }, 400);
    try {
      const recovery = await deps?.connectionService?.getCredentialRecovery(id);
      if (!recovery?.profiles.some((profile) => profile.ref === ref)) {
        return c.json(
          { success: false, error: 'Credential profile not found.' },
          404,
        );
      }
      const dir = credentialProfileAppHomeDir(
        engine.credentialProfileEngineId,
        ref,
      );
      const command = enrolmentCommand(engine.provider, dir);
      // A turned-off engine is not run for a mounted profile: its state comes
      // from its files and it offers no sign-in mechanism.
      const mayStart =
        (await deps?.connectionService?.getConnection(id, NO_ENGINE_CHECKS))
          ?.enabled === true;
      const [verification, capabilities] = mayStart
        ? await Promise.all([
            verifyEnrolment(engine.provider, dir),
            readLoginCapabilities(engine.provider),
          ])
        : [
            { state: await authStateFromFiles(engine, dir, true) } as Awaited<
              ReturnType<typeof verifyEnrolment>
            >,
            {
              engine: engine.provider,
              evidence: [],
              observedAt: new Date().toISOString(),
              unavailableReason:
                'This engine is turned off, so Station did not ask it how it signs in.',
            } as EngineLoginCapabilities,
          ];
      const deviceCode = deviceCodeLogins().status(dir);
      return c.json({
        success: true,
        data: {
          profileDir: dir,
          authState: verification.state,
          ...(verification.detail ? { detail: verification.detail } : {}),
          command: {
            command: command.command,
            args: command.args,
            env: command.env,
            description: command.description,
          },
          login: {
            mechanisms: loginMechanisms(capabilities),
            evidence: capabilities.evidence,
            observedAt: capabilities.observedAt,
            ...(capabilities.unavailableReason
              ? { unavailableReason: capabilities.unavailableReason }
              : {}),
            ...(deviceCode ? { deviceCode } : {}),
          },
        },
      });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  /**
   * Device-code enrolment (start / read / cancel).
   *
   * These three leaves start the engine's own login, on explicit request,
   * with the device-code flag its help output was observed to offer. Device
   * code is the mechanism that can be finished on a device other than the
   * host: the CLI prints a URL and a code, the user approves wherever they
   * are, and the CLI writes its own credential store. The route above still
   * returns a command rather than running it, because a browser-based login
   * would open its browser on the host.
   *
   * `POST` is single-flight per profile: a second start while one is live
   * returns the SAME login rather than a second process.
   */
  const deviceCodeContext = async (
    context: Context,
  ): Promise<
    | { engine: AppHomeEngine; ref: string; dir: string }
    | { failure: { body: object; status: 400 | 404 } }
  > => {
    const id = param(context, 'id');
    const engine = APP_HOME_ENGINES[id];
    if (!engine) {
      return {
        failure: { body: unsupportedConnectionResponse(id), status: 404 },
      };
    }
    const ref = profileRefFromParam(param(context, 'ref'));
    if (!ref) {
      return {
        failure: {
          body: { success: false, error: 'Validation failed' },
          status: 400,
        },
      };
    }
    const recovery = await deps?.connectionService?.getCredentialRecovery(id);
    if (!recovery?.profiles.some((profile) => profile.ref === ref)) {
      return {
        failure: {
          body: { success: false, error: 'Credential profile not found.' },
          status: 404,
        },
      };
    }
    return {
      engine,
      ref,
      dir: credentialProfileAppHomeDir(engine.credentialProfileEngineId, ref),
    };
  };

  app.post('/agent/:id/enrolment/:ref/device-code', async (c) => {
    try {
      const context = await deviceCodeContext(c);
      if ('failure' in context) {
        return c.json(context.failure.body, context.failure.status);
      }
      // Profile homes are created lazily (on import and at session start), so
      // a profile that has never been used has no directory yet. Pointed at a
      // missing CODEX_HOME, `codex login status` reports a configuration error
      // rather than "Not logged in"; that reads as an unknown sign-in state and
      // would refuse exactly the first-time login this route exists for.
      // Creating the empty, marker-only home first gives the engine a real
      // profile to answer about. Reads (GET) and cancels (DELETE) never create.
      const { dir } = await ensureCredentialProfileAppHome(
        context.engine.credentialProfileEngineId,
        context.ref,
      );
      const result = await deviceCodeLogins().start(
        context.engine.provider,
        dir,
      );
      if (result.kind === 'unsupported') {
        return c.json(
          {
            success: false,
            error: result.reason,
            data: { outcome: result.kind },
          },
          409,
        );
      }
      if (
        result.kind === 'already-signed-in' ||
        result.kind === 'sign-in-state-unknown'
      ) {
        return c.json(
          {
            success: false,
            error: result.reason,
            data: { outcome: result.kind },
          },
          409,
        );
      }
      if (result.kind === 'busy') {
        return c.json(
          {
            success: false,
            error: result.reason,
            data: { outcome: result.kind },
          },
          429,
        );
      }
      if (result.kind === 'closed') {
        return c.json(
          {
            success: false,
            error: result.reason,
            data: { outcome: result.kind },
          },
          503,
        );
      }
      if (result.kind === 'cancelled') {
        // Cancelled before it spawned: nothing is waiting for approval, so this
        // is not a success.
        return c.json(
          {
            success: false,
            error: 'The login was cancelled before it started.',
            data: { outcome: result.kind, login: result.record },
          },
          409,
        );
      }
      if (result.kind === 'failed') {
        // Nothing is waiting for approval, so this is not a success carrying a
        // failed record inside it.
        return c.json(
          {
            success: false,
            error: result.record.reason ?? 'The login could not be started.',
            data: { outcome: result.kind, login: result.record },
          },
          502,
        );
      }
      return c.json({
        success: true,
        data: { outcome: result.kind, login: result.record },
      });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.get('/agent/:id/enrolment/:ref/device-code', async (c) => {
    try {
      const context = await deviceCodeContext(c);
      if ('failure' in context) {
        return c.json(context.failure.body, context.failure.status);
      }
      const record = deviceCodeLogins().status(context.dir);
      if (!record) {
        return c.json(
          { success: false, error: 'No device login has been started.' },
          404,
        );
      }
      return c.json({ success: true, data: { login: record } });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.delete('/agent/:id/enrolment/:ref/device-code', async (c) => {
    try {
      const context = await deviceCodeContext(c);
      if ('failure' in context) {
        return c.json(context.failure.body, context.failure.status);
      }
      const record = deviceCodeLogins().cancel(context.dir);
      if (!record) {
        return c.json(
          { success: false, error: 'No device login is waiting for approval.' },
          404,
        );
      }
      return c.json({ success: true, data: { login: record } });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.get('/agent/:id/credential-usage', async (c) => {
    const id = param(c, 'id');
    const engine = APP_HOME_ENGINES[id];
    if (!engine) {
      return c.json(unsupportedConnectionResponse(id), 404);
    }
    try {
      const recovery = await deps?.connectionService?.getCredentialRecovery(id);
      const targets = [
        { ref: null, label: "This connection's account" },
        ...(recovery?.profiles ?? []).map((profile) => ({
          ref: profile.ref,
          label: profile.label || profile.ref,
        })),
      ];
      const credentials = await mapWithConcurrency(
        targets,
        4,
        async ({ ref, label }) => {
          const target =
            deps?.loadProviderAllowanceReceipts &&
            currentAccountRequest(c.req.raw)
              ? await accountTarget(id, ref ?? undefined).catch(() => undefined)
              : undefined;
          const privateUsage = target
            ? await readPrivateAllowance(c.req.raw, id, target)
            : undefined;
          const usage =
            privateUsage ??
            (await readEngineAccountQuota(engine.provider).catch(() => ({
              status: 'unknown' as const,
              fetchedAt: new Date().toISOString(),
              reason: 'This account could not be read.',
            })));
          return { ref, label, usage };
        },
      );
      return c.json({ success: true, data: { credentials } });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.delete('/agent/:id/app-home', async (c) => {
    const id = param(c, 'id');
    const engine = APP_HOME_ENGINES[id];
    if (!engine) {
      return c.json(unsupportedConnectionResponse(id), 404);
    }
    try {
      const enabled = (await deps?.isUseAppHomeEnabled?.(id)) === true;
      if (enabled) {
        return c.json(
          { success: false, error: APP_HOME_ENABLED_CLEAR_REFUSAL },
          409,
        );
      }
      const result = await clearAppHomeProfile(id);
      if (!result.ok) {
        return c.json(
          {
            success: false,
            error:
              'The app home profile could not be resolved to a safe location.',
          },
          500,
        );
      }
      appHomeCleared.add(1, { provider: engine.provider });
      return c.json({ success: true, data: { cleared: result.cleared } });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.post(
    '/agent/:id/app-home/import',
    validate(appHomeImportRequestSchema),
    async (c) => {
      const id = param(c, 'id');
      const engine = APP_HOME_ENGINES[id];
      if (!engine) {
        return c.json(unsupportedConnectionResponse(id), 404);
      }
      const body = getBody(c) as { includeCredentials?: boolean };
      const includeCredentials = body?.includeCredentials === true;
      try {
        const { dir: profileDir } = await ensureAppHomeProfile(id);
        const globalDir = engine.globalDir();
        const result = await engine.importSnapshot({
          globalDir,
          profileDir,
          includeCredentials,
        });

        // MED-3 / item 3 (security review, rounds 1-2): provenance
        // (`seededFrom: 'global-import'`) only ever advances on a
        // genuinely `'completed'` import that ACTUALLY COPIED SOMETHING —
        // an unreadable/absent global config dir never reaches here
        // (`outcome: 'failed'`, handled below), and a `'completed'` import
        // that copied zero entries (an empty global dir, or every entry
        // refused/skipped) is a real, honest success — it just has nothing
        // to record as imported, so the profile stays `seededFrom: 'empty'`
        // rather than being falsely marked as seeded from an import that
        // brought nothing over.
        let provenanceUpdateFailed = false;
        let provenanceUpdated = false;
        if (result.outcome === 'completed' && result.copied.length > 0) {
          const marked = await markAppHomeProfileImported(id, profileDir);
          provenanceUpdateFailed = !marked.ok;
          provenanceUpdated = marked.ok;
        }

        appHomeImport.add(1, {
          provider: engine.provider,
          outcome:
            result.outcome === 'completed'
              ? result.copied.length > 0
                ? 'copied'
                : 'nothing-copied'
              : 'failed',
          credentials: includeCredentials ? 'included' : 'excluded',
        });

        if (result.outcome === 'failed') {
          return c.json(
            {
              success: false,
              error: importFailureMessage(result.reason),
              data: { profileDir, ...result },
            },
            400,
          );
        }
        if (provenanceUpdateFailed) {
          // Files were genuinely copied (real, true) but Station's own
          // provenance marker could not be safely updated afterward (e.g.
          // it was replaced by something other than a regular file between
          // requests) — surfaced distinctly rather than silently reported
          // as a clean success.
          return c.json(
            {
              success: false,
              error:
                'App home import copied files but could not update its own provenance marker; the app home profile may be tampered with.',
              data: { profileDir, ...result },
            },
            500,
          );
        }
        return c.json({
          success: true,
          data: {
            profileDir,
            ...result,
            // Says so plainly (item 3): `false` whenever this import
            // copied nothing — the operation still succeeded, but the
            // profile's `seededFrom` provenance was NOT advanced.
            provenanceUpdated,
          },
        });
      } catch (error: unknown) {
        appHomeImport.add(1, {
          provider: engine.provider,
          outcome: 'error',
          credentials: includeCredentials ? 'included' : 'excluded',
        });
        return c.json({ success: false, error: errorMessage(error) }, 400);
      }
    },
  );

  return app;
}
