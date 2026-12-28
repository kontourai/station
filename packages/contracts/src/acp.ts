import {
  isManagedInstallId,
  MANAGED_RUNTIME_SCRIPT_TOKEN,
} from './managed-engine-install.js';
import { isObjectRecord } from './record-guard.js';

export interface EngineInstallTerminalView {
  projectSlug: string;
  projectId: string;
  bindingKey: string;
  terminalId: string;
  operationId?: string;
  status: 'starting' | 'running' | 'exited' | 'failed';
  exitCode: number | null;
}

/**
 * Why an installer that ended badly stopped, read from what it printed.
 * `needs-answer`: it waited for an answer nobody can give it, and was stopped.
 * `stopped` is the fallback: Station recognised nothing, so it says only that
 * the installer stopped.
 */
export const ENGINE_INSTALL_FAILURE_KINDS = [
  'missing-node',
  'missing-tool',
  'network',
  'permissions',
  'script-blocked',
  'needs-answer',
  'stopped',
] as const;
export type EngineInstallFailureKind =
  (typeof ENGINE_INSTALL_FAILURE_KINDS)[number];

/**
 * The programs an installer failure may name. A closed list: installer output
 * is text Station does not control, so a name it prints is never repeated.
 * Output naming any other program carries no name, and its detail stays in the
 * terminal that holds the raw output.
 */
export const ENGINE_INSTALL_TOOLS = [
  'npm',
  'npx',
  'node',
  'curl',
  'wget',
  'git',
  'python',
  'python3',
  'pip',
  'pip3',
  'bash',
  'sh',
  'tar',
  'unzip',
  'brew',
] as const;
export type EngineInstallTool = (typeof ENGINE_INSTALL_TOOLS)[number];

export interface EngineInstallFailure {
  kind: EngineInstallFailureKind;
  /**
   * The program the installer could not find, from {@link ENGINE_INSTALL_TOOLS}:
   * `npm`, `npx` or `node` for `missing-node`, another listed program for
   * `missing-tool`. Absent when the program is not on the list.
   */
  tool?: EngineInstallTool;
  /** The installer's exit code; `null` when it never reported one. */
  exitCode: number | null;
}

/**
 * What Station still holds of the latest installer's output: all of it, only
 * the end (the journal's early records were dropped), or none (unreadable).
 */
export type EngineInstallOutputState = 'complete' | 'truncated' | 'unavailable';

export interface EngineInstallTerminalSetup {
  name: string;
  command: string;
  /** The vendor's install guide, for a failure only a person can fix. */
  docsUrl?: string;
  allowed: boolean;
  canStop: boolean;
  terminal: EngineInstallTerminalView | null;
  /**
   * Set when the latest installer ended badly, or ended with exit code 0 but
   * downloaded nothing and its program is not there. Absent on a host that does
   * not classify installer output, and while the installer runs or succeeded.
   */
  failure?: EngineInstallFailure;
  /**
   * The latest installer ended badly, but the program it installs is there now
   * and starts, and was not there before. It counts as installed, so there is
   * no `failure`.
   */
  installed?: boolean;
  /** Set once the latest installer has ended. */
  output?: EngineInstallOutputState;
}

/** How an installation ended. */
export interface InstallationResult {
  exitCode: number | null;
  failure?: EngineInstallFailure;
  /** It ended badly, but its program is there now and starts. */
  installed?: true;
  /** Somebody stopped it, or Station did. */
  stopped?: true;
  /** A person said that it's over, where Station couldn't tell. */
  cleared?: true;
  /** Why it never began. */
  reason?: string;
}

/**
 * The one installation of a Station, whatever is installed. Every request that
 * changes it carries `number`; one that carries another number changes nothing
 * and is answered with the present record.
 */
export interface InstallationRecord {
  state: 'none' | 'preparing' | 'running' | 'ending' | 'ended';
  number: string;
  tool?: { id: string; name: string };
  terminalId?: string;
  /** While `ending`: Station can't tell whether the process is gone. */
  unclear?: true;
  /** Station's own download, without a process. */
  download?: true;
  /** Of those, one that can't be interrupted. */
  cannotStop?: true;
  result?: InstallationResult;
  /** Which of the operator's devices started it. Never sent to a client. */
  startedFrom?: string;
}

/** The record as a client reads it. */
export type InstallationView = Omit<InstallationRecord, 'startedFrom'> & {
  /** Another of the operator's devices started it. */
  startedElsewhere?: true;
};

export interface EngineStationToolsSetup {
  agentSlug: string | null;
  supported: boolean;
  selected: boolean;
  recommended?: { id: string; name: string; command: string; args: string[] };
}

/** Safe setup facts: no commands, paths, accounts, or credential values. */
export interface ACPEngineSetupEntry {
  id: string;
  name: string;
  source: 'core' | 'plugin' | 'custom';
  detected: boolean | null;
  configured: boolean;
  enabled: boolean;
  status: ACPStatusValue | 'not-connected';
  setupPath: string;
  handshakeObservedAt: string | null;
  /** An advertised channel is not proof that tools were delivered to a turn. */
  httpTools: 'advertised' | 'not-advertised' | 'unknown';
  connectionId: string | null;
  relatedConnectionIds: string[];
  nextAction:
    | 'install'
    | 'connect'
    | 'enable'
    | 'check'
    | 'inspect'
    | 'review-setup'
    | 'choose-existing';
}

export interface ACPConnectionConfig {
  id: string;
  name: string;
  command: string;
  args?: string[];
  icon?: string;
  cwd?: string;
  enabled: boolean;
  source?: 'user' | 'plugin';
  interactive?: {
    args: string[];
  };
  /**
   * Explicit opt-in (docs/design/connections-onboarding.md §5): ids of
   * Station tool servers (`ToolDef.id`, kind 'mcp') to pass through to this
   * ACP-connected agent's sessions via `session/new`'s `mcpServers`. Absent
   * or empty means no passthrough — OFF by default; the hygiene rule is
   * "never silent" (§5), so this must always be a deliberate per-connection
   * choice, never inferred. Only stdio-transport tool servers can be
   * resolved today; others are skipped with a logged reason (http/sse
   * passthrough is a follow-up, see connections-onboarding.md §5/§6).
   */
  provideToolServers?: string[];
  /**
   * Set when the connection was added from the public agent registry: which
   * listing it came from, so a later listing change can be reported rather
   * than applied.
   */
  publicRegistry?: ACPPublicRegistryProvenance;
}

export interface ACPPublicRegistryProvenance {
  id: string;
  version: string;
}

/**
 * A connection's arguments without empty strings. Station's custom-engine
 * form once saved blank arguments as `['']`, which launches the command with
 * one empty argument and makes an unchanged command compare as changed.
 */
export function normalizeACPArgs(args: readonly string[]): string[] {
  return args.filter((arg) => arg !== '');
}

export interface ACPConnectionRegistryEntry {
  id: string;
  name: string;
  command: string;
  args?: string[];
  icon?: string;
  cwd?: string;
  description?: string;
  tags?: string[];
  /** `registry`: listed by the public agent registry, never a built-in. */
  source?: 'core' | 'plugin' | 'registry';
  sourceName?: string;
  /**
   * The public agent registry's listing. On a `registry` entry it is where
   * the entry came from; on a built-in it is display-only enrichment and
   * never changes the built-in's command, arguments or environment.
   */
  publicRegistry?: ACPPublicRegistryListing;
  /** The provider executable was found on this Station host. */
  detected?: boolean;
  /** A connection for this provider is configured in Station. */
  installed?: boolean;
  installedSource?: 'user' | 'plugin';
  interactive?: {
    args: string[];
  };
  /** How to install the engine's CLI, per host platform. Station never runs it. */
  install?: ACPEngineInstallRecipes;
  /**
   * Non-secret variables Station sets when it launches a connection whose
   * executable has this entry's `command` name. Applied only from built-in
   * entries; a plugin entry that carries any is refused. The environment
   * Station would otherwise launch with wins on a conflict.
   */
  launchEnv?: Record<string, string>;
  /**
   * The host platforms this entry launches on; absent means all. On any other
   * platform the server reports the entry as not detected.
   */
  platforms?: ACPEngineInstallPlatform[];
  /** How Station checks and offers sign-in for this engine. */
  auth?: ACPEngineAuthDescriptor;
  /** Data only, not yet applied: nothing renders it today. */
  homepageUrl?: string;
  /**
   * An engine runtime Station installs itself from a pinned manifest
   * (`@kontourai/station-contracts/managed-engine-install`) and runs with
   * these arguments. Accepted only from built-in entries; a plugin entry that
   * carries one is refused, like `launchEnv`.
   */
  managedRuntime?: ACPManagedRuntimeDescriptor;
  /**
   * The oldest engine version this entry's `args` work with. Read only from
   * built-in entries, and only after a check of the engine has failed for a
   * reason other than sign-in, so an older install is named as one instead of
   * a startup that never answers.
   */
  minimumVersion?: ACPEngineMinimumVersion;
  /**
   * Server projection: `install` for the platform Station runs on. Not part
   * of a descriptor; producers leave it unset.
   */
  hostInstall?: ACPEngineInstallRecipe;
}

/**
 * How a built-in entry runs a managed install. `installId` names the pin; the
 * install's runtime is the program, and `argv` its arguments, where exactly one
 * argument is `{script}`, replaced by the install's entry script.
 */
export interface ACPManagedRuntimeDescriptor {
  installId: string;
  argv: string[];
}

export const ACP_PUBLIC_REGISTRY_DISTRIBUTIONS = [
  'binary',
  'npx',
  'uvx',
] as const;
export type ACPPublicRegistryDistributionKind =
  (typeof ACP_PUBLIC_REGISTRY_DISTRIBUTIONS)[number];

/** One public agent registry listing, as Station read it. */
export interface ACPPublicRegistryListing {
  /** The registry's own id for the agent. */
  id: string;
  version: string;
  /** The registry's `authors`, in its order. */
  publishers: string[];
  license?: string;
  websiteUrl?: string;
  repositoryUrl?: string;
  /** The distribution kinds the registry lists, supported or not. */
  distributions: ACPPublicRegistryDistributionKind[];
  /** The `os-arch` keys (e.g. `darwin-aarch64`) the binary distribution lists. */
  binaryPlatforms: string[];
  /** Packages the registry runs through a package runner. Shown, never run. */
  packages?: Array<{
    kind: Exclude<ACPPublicRegistryDistributionKind, 'binary'>;
    package: string;
    args: string[];
  }>;
  /**
   * What connecting runs on this host: the program found by name on the
   * host's PATH, with the registry's arguments. Absent when this host cannot
   * connect it; `unavailableReason` then says why.
   */
  hostLaunch?: { command: string; args: string[] };
  unavailableReason?: string;
  /**
   * Environment the registry lists for this host's distribution. Station
   * never applies it; it is shown as a recommended setting.
   */
  recommendedEnv?: Record<string, string>;
  /**
   * On an added connection whose saved command, or the version it was added
   * at, no longer matches the listing. Information only: the saved
   * connection is never changed.
   */
  update?: { version: string; command?: string; args?: string[] };
}

/** Where the public agent registry listing currently comes from. */
export interface ACPPublicRegistrySourceStatus {
  /** False when this Station does not read the public registry. */
  enabled: boolean;
  /**
   * `network`: fetched by this Station process. `cache`: the copy saved on
   * disk by an earlier fetch. `none`: no usable listing yet.
   */
  origin: 'network' | 'cache' | 'none';
  /** When the listing in use was downloaded. */
  fetchedAt: string | null;
  /** When Station last tried to download it. */
  checkedAt: string | null;
  /** Why the last attempt failed or its index was refused, when it was. */
  lastError: string | null;
  refreshing: boolean;
  /** Listings refused one by one, with every reason. */
  refused: Array<{ id: string; reasons: string[] }>;
}

export const ACP_ENGINE_INSTALL_PLATFORMS = [
  'darwin',
  'linux',
  'win32',
] as const;
export type ACPEngineInstallPlatform =
  (typeof ACP_ENGINE_INSTALL_PLATFORMS)[number];

export interface ACPEngineInstallRecipe {
  /** One copyable shell command for that platform's default shell. */
  command?: string;
  docsUrl?: string;
  /** e.g. an unsupported architecture, or a prerequisite. */
  note?: string;
}

export type ACPEngineInstallRecipes = Partial<
  Record<ACPEngineInstallPlatform, ACPEngineInstallRecipe>
>;

/**
 * How Station tells an engine install is too old for its built-in entry.
 * The version is the first `major.minor.patch` the command prints on stdout;
 * output without one leaves the version unknown, never "too old".
 */
export interface ACPEngineMinimumVersion {
  /** A non-interactive command (argv, no shell) documented to print the installed version. */
  versionCommand: string[];
  /** The oldest working version, `major.minor.patch`. */
  minimum: string;
  /** How to update, in one sentence. Shown, never run. */
  updateHint: string;
}

/** `major.minor.patch` with plain decimal parts. */
const PLAIN_SEMVER = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

/** The first `major.minor.patch` in a version command's output, or undefined. */
export function readEngineVersion(output: string): string | undefined {
  return /\b\d{1,6}\.\d{1,6}\.\d{1,6}\b/.exec(output)?.[0];
}

/** Negative when `a` is older than `b`; both must be plain `major.minor.patch`. */
export function compareEngineVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < 3; index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

interface ReviewedTerminalAuthMethod {
  id: string;
  name: string;
  args: string[];
  helpArgs: string[];
  requiredHelpText: string;
}

export interface ACPEngineAuthDescriptor {
  /** Reviewed actions for a login shared by connections on this host. */
  terminalAccount?: {
    scope: string;
    signOut: ReviewedTerminalAuthMethod;
    signInMethods: ReviewedTerminalAuthMethod[];
  };
  /** Reviewed built-in CLI login, offered only after its help advertises the required flag. */
  terminalLogin?: ReviewedTerminalAuthMethod;
  /**
   * A non-interactive command (argv, no shell) documented to report sign-in
   * status. Run only from built-in entries, and only together with
   * `statusRule`: without a rule there is no reading of its output.
   */
  statusCommand?: string[];
  /** How `statusCommand`'s result reads as signed in or signed out. */
  statusRule?: ACPEngineAuthStatusRule;
  /** How to sign in, in one or two sentences. */
  signInHint?: string;
  /**
   * Names of credential environment variables the engine accepts. A value is
   * kept in Station's engine credential store and given to that one
   * connection's processes; never in a descriptor or `acp.json`.
   */
  credentialEnvVars?: string[];
  /** Advertised sign-in method ids Station does not offer (e.g. one an API key field replaces). */
  hiddenAuthMethodIds?: string[];
  /** Sign-in routes whose provider's terms may restrict use in other tools. */
  subscriptionTermsNotices?: ACPEngineSubscriptionTermsNotice[];
}

/**
 * Reads a status command's result. Anything no field matches is `unknown`:
 * an exit code of 0 alone never means signed in unless the vendor documents
 * a non-zero exit when signed out (`exitZeroMeansSignedIn`).
 */
export interface ACPEngineAuthStatusRule {
  /**
   * A top-level boolean field of the command's JSON stdout: `false` is signed
   * out, `true` is signed in on exit 0. Read before the text fragments.
   */
  signedInJsonField?: string;
  /** Case-insensitive output fragments (stdout or stderr) that mean signed out. */
  signedOutText?: string[];
  /** Exit codes the vendor documents for "signed out". */
  signedOutExitCodes?: number[];
  /** Case-insensitive output fragments that mean signed in, read only on exit 0. */
  signedInText?: string[];
  /** The vendor documents a non-zero exit when signed out, so exit 0 is signed in. */
  exitZeroMeansSignedIn?: boolean;
}

/** A neutral note shown beside sign-in routes that use a subscription login. */
export interface ACPEngineSubscriptionTermsNotice {
  /** The provider whose subscription it is, e.g. `Anthropic`. */
  provider: string;
  /** The provider's page on using that subscription in other tools. */
  termsUrl: string;
  /** Advertised sign-in method ids it applies to; absent means every route. */
  authMethodIds?: string[];
}

const ACP_DESCRIPTOR_TEXT_MAX = 400;
const ACP_DESCRIPTOR_LIST_MAX = 16;
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
/**
 * The only prefixes a `launchEnv` name may carry: engine-scoped vendor
 * settings the built-in catalogue actually sets. Anything else (a loader,
 * PATH, proxy, TLS or language-runtime variable) can change what the launched
 * process runs or trusts, so it is refused rather than reviewed case by case.
 * Add a prefix only alongside the built-in entry that needs it.
 */
export const ACP_LAUNCH_ENV_PREFIXES = [
  'GOOSE_',
  'DROID_',
  'FACTORY_',
  'AUGMENT_',
  // KIRO_CLI_CLIENT_APPLICATION names the client to kiro-cli.
  'KIRO_CLI_',
] as const;
/**
 * Characters that render as nothing (Unicode Default_Ignorable_Code_Point:
 * soft hyphen, zero-width and joiner marks, Hangul fillers, variation
 * selectors, tag characters and the like).
 */
const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;

/**
 * C0/C1 controls (including line breaks), bidi embedding/override/isolate
 * marks, the Arabic letter mark, line and paragraph separators, and every
 * character that renders as nothing. Descriptor text is a name, a sentence
 * or a command argument; none of them needs one, and each can hide a
 * difference a person is asked to trust. This also refuses emoji built with
 * a zero-width joiner or a variation selector.
 */
export function hasUnsafeTextChar(value: string): boolean {
  if (DEFAULT_IGNORABLE.test(value)) return true;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x061c ||
      (code >= 0x2028 && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    )
      return true;
  }
  return false;
}
/**
 * Name segments that mark a variable as credential-bearing. Matched per
 * `_`-separated segment so `GOOSE_DISABLE_KEYRING` is not mistaken for a key.
 */
const SECRET_ENV_SEGMENTS = new Set([
  'KEY',
  'APIKEY',
  'TOKEN',
  'SECRET',
  'PASSWORD',
  'PASSWD',
  'CREDENTIAL',
  'CREDENTIALS',
  'AUTH',
  'COOKIE',
  'SESSION',
]);

function looksLikeSecretEnvName(name: string): boolean {
  return name
    .toUpperCase()
    .split('_')
    .some((segment) => SECRET_ENV_SEGMENTS.has(segment));
}

function isBoundedText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    !hasUnsafeTextChar(value) &&
    value.length <= ACP_DESCRIPTOR_TEXT_MAX
  );
}

function isHttpsUrl(value: unknown): boolean {
  if (!isBoundedText(value)) return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function boundedStringList(
  value: unknown,
  field: string,
  errors: string[],
  item: (entry: string) => boolean = isBoundedText,
): void {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > ACP_DESCRIPTOR_LIST_MAX
  ) {
    errors.push(
      `${field} must be a list of 1-${ACP_DESCRIPTOR_LIST_MAX} entries`,
    );
    return;
  }
  value.forEach((entry, index) => {
    if (typeof entry !== 'string' || !item(entry)) {
      errors.push(`${field}[${index}] is not valid`);
    }
  });
}

function validateStatusRule(
  rule: unknown,
  statusCommand: unknown,
  errors: string[],
): void {
  if (!isObjectRecord(rule)) {
    errors.push('auth.statusRule must be an object');
    return;
  }
  if (statusCommand === undefined) {
    errors.push('auth.statusRule needs auth.statusCommand');
  }
  const {
    signedInJsonField,
    signedOutText,
    signedOutExitCodes,
    signedInText,
    exitZeroMeansSignedIn,
    ...rest
  } = rule;
  if (Object.keys(rest).length > 0) {
    errors.push(
      `auth.statusRule: unknown field ${Object.keys(rest).join(', ')}`,
    );
  }
  if (
    signedInJsonField !== undefined &&
    (typeof signedInJsonField !== 'string' ||
      !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(signedInJsonField))
  ) {
    errors.push('auth.statusRule.signedInJsonField must be a field name');
  }
  if (signedOutText !== undefined) {
    boundedStringList(signedOutText, 'auth.statusRule.signedOutText', errors);
  }
  if (signedInText !== undefined) {
    boundedStringList(signedInText, 'auth.statusRule.signedInText', errors);
  }
  if (signedOutExitCodes !== undefined) {
    if (
      !Array.isArray(signedOutExitCodes) ||
      signedOutExitCodes.length === 0 ||
      signedOutExitCodes.length > ACP_DESCRIPTOR_LIST_MAX ||
      !signedOutExitCodes.every(
        (code) => Number.isInteger(code) && code >= 1 && code <= 255,
      )
    ) {
      errors.push(
        'auth.statusRule.signedOutExitCodes must be exit codes 1-255',
      );
    }
  }
  if (
    exitZeroMeansSignedIn !== undefined &&
    typeof exitZeroMeansSignedIn !== 'boolean'
  ) {
    errors.push('auth.statusRule.exitZeroMeansSignedIn must be a boolean');
  }
  if (
    signedInJsonField === undefined &&
    signedInText === undefined &&
    exitZeroMeansSignedIn !== true &&
    signedOutText === undefined &&
    signedOutExitCodes === undefined
  ) {
    errors.push('auth.statusRule reads nothing');
  }
}

function validateTermsNotices(notices: unknown, errors: string[]): void {
  if (
    !Array.isArray(notices) ||
    notices.length === 0 ||
    notices.length > ACP_DESCRIPTOR_LIST_MAX
  ) {
    errors.push(
      `auth.subscriptionTermsNotices must be a list of 1-${ACP_DESCRIPTOR_LIST_MAX} entries`,
    );
    return;
  }
  notices.forEach((notice, index) => {
    const at = `auth.subscriptionTermsNotices[${index}]`;
    if (!isObjectRecord(notice)) {
      errors.push(`${at} must be an object`);
      return;
    }
    const { provider, termsUrl, authMethodIds, ...rest } = notice;
    if (Object.keys(rest).length > 0) {
      errors.push(`${at}: unknown field ${Object.keys(rest).join(', ')}`);
    }
    if (!isBoundedText(provider)) errors.push(`${at}.provider is not valid`);
    if (!isHttpsUrl(termsUrl))
      errors.push(`${at}.termsUrl must be an https URL`);
    if (authMethodIds !== undefined) {
      boundedStringList(authMethodIds, `${at}.authMethodIds`, errors);
    }
  });
}

/**
 * Validates what a registry entry shows and how it launches: its `name`,
 * `description` and `sourceName` text and the descriptor fields (`install`,
 * `launchEnv`, `platforms`, `auth`, `homepageUrl`). Returns every problem
 * found; an empty list means the entry is usable. Fields that are absent are
 * valid.
 */
export function validateACPEngineDescriptor(
  entry: Partial<
    Pick<
      ACPConnectionRegistryEntry,
      | 'name'
      | 'description'
      | 'sourceName'
      | 'install'
      | 'launchEnv'
      | 'platforms'
      | 'auth'
      | 'homepageUrl'
      | 'managedRuntime'
      | 'minimumVersion'
    >
  >,
): string[] {
  const errors: string[] = [];
  for (const field of ['name', 'description', 'sourceName'] as const) {
    if (entry[field] !== undefined && !isBoundedText(entry[field])) {
      errors.push(`${field} is not valid`);
    }
  }
  if (entry.platforms !== undefined) {
    if (!Array.isArray(entry.platforms) || entry.platforms.length === 0) {
      errors.push('platforms must be a non-empty list');
    } else {
      entry.platforms.forEach((platform, index) => {
        if (
          !(ACP_ENGINE_INSTALL_PLATFORMS as readonly string[]).includes(
            platform,
          )
        ) {
          errors.push(`platforms[${index}]: unknown platform`);
        }
      });
    }
  }
  if (entry.homepageUrl !== undefined && !isHttpsUrl(entry.homepageUrl)) {
    errors.push('homepageUrl must be an https URL');
  }

  if (entry.install !== undefined) {
    if (!isObjectRecord(entry.install)) {
      errors.push('install must be an object keyed by platform');
    } else {
      for (const [platform, recipe] of Object.entries(entry.install)) {
        const at = `install.${platform}`;
        if (
          !(ACP_ENGINE_INSTALL_PLATFORMS as readonly string[]).includes(
            platform,
          )
        ) {
          errors.push(`${at}: unknown platform`);
          continue;
        }
        if (!isObjectRecord(recipe)) {
          errors.push(`${at} must be an object`);
          continue;
        }
        const { command, docsUrl, note, ...rest } = recipe;
        if (Object.keys(rest).length > 0) {
          errors.push(`${at}: unknown field ${Object.keys(rest).join(', ')}`);
        }
        if (
          command === undefined &&
          docsUrl === undefined &&
          note === undefined
        ) {
          errors.push(`${at} needs a command, docsUrl or note`);
        }
        if (command !== undefined && !isBoundedText(command)) {
          errors.push(`${at}.command is not valid`);
        }
        if (docsUrl !== undefined && !isHttpsUrl(docsUrl)) {
          errors.push(`${at}.docsUrl must be an https URL`);
        }
        if (note !== undefined && !isBoundedText(note)) {
          errors.push(`${at}.note is not valid`);
        }
      }
    }
  }

  const credentialEnvVars = new Set(entry.auth?.credentialEnvVars ?? []);
  if (entry.launchEnv !== undefined) {
    if (!isObjectRecord(entry.launchEnv)) {
      errors.push('launchEnv must be an object');
    } else {
      const names = Object.keys(entry.launchEnv);
      if (names.length > ACP_DESCRIPTOR_LIST_MAX) {
        errors.push(
          `launchEnv may set at most ${ACP_DESCRIPTOR_LIST_MAX} variables`,
        );
      }
      for (const [name, value] of Object.entries(entry.launchEnv)) {
        if (!ENV_NAME_PATTERN.test(name)) {
          errors.push(`launchEnv.${name}: not a variable name`);
        } else if (
          looksLikeSecretEnvName(name) ||
          credentialEnvVars.has(name)
        ) {
          errors.push(`launchEnv.${name}: credentials never go in launchEnv`);
        } else if (
          !ACP_LAUNCH_ENV_PREFIXES.some((prefix) => name.startsWith(prefix))
        ) {
          errors.push(
            `launchEnv.${name}: not an engine-scoped launch variable`,
          );
        }
        if (
          typeof value !== 'string' ||
          hasUnsafeTextChar(value) ||
          value.length > ACP_DESCRIPTOR_TEXT_MAX
        ) {
          errors.push(`launchEnv.${name}: value must be a short string`);
        }
      }
    }
  }

  if (entry.auth !== undefined) {
    if (!isObjectRecord(entry.auth)) {
      errors.push('auth must be an object');
    } else {
      const auth = entry.auth;
      if (auth.terminalLogin !== undefined)
        validateReviewedTerminalAuthMethod(
          auth.terminalLogin,
          'auth.terminalLogin',
          errors,
        );
      if (auth.terminalAccount !== undefined) {
        const account = auth.terminalAccount;
        if (
          !isObjectRecord(account) ||
          !isBoundedText(account.scope) ||
          !Array.isArray(account.signInMethods) ||
          account.signInMethods.length > 8 ||
          !auth.statusCommand ||
          !auth.statusRule
        ) {
          errors.push(
            'auth.terminalAccount requires a bounded scope, sign-in methods and a status check',
          );
        } else {
          validateReviewedTerminalAuthMethod(
            account.signOut,
            'auth.terminalAccount.signOut',
            errors,
          );
          for (const method of account.signInMethods)
            validateReviewedTerminalAuthMethod(
              method,
              'auth.terminalAccount.signInMethods',
              errors,
            );
        }
      }
      if (auth.statusCommand !== undefined) {
        boundedStringList(auth.statusCommand, 'auth.statusCommand', errors);
      }
      if (auth.signInHint !== undefined && !isBoundedText(auth.signInHint)) {
        errors.push('auth.signInHint is not valid');
      }
      if (auth.credentialEnvVars !== undefined) {
        boundedStringList(
          auth.credentialEnvVars,
          'auth.credentialEnvVars',
          errors,
          (name) => ENV_NAME_PATTERN.test(name),
        );
      }
      if (auth.hiddenAuthMethodIds !== undefined) {
        boundedStringList(
          auth.hiddenAuthMethodIds,
          'auth.hiddenAuthMethodIds',
          errors,
        );
      }
      if (auth.statusRule !== undefined) {
        validateStatusRule(auth.statusRule, auth.statusCommand, errors);
      }
      if (auth.subscriptionTermsNotices !== undefined) {
        validateTermsNotices(auth.subscriptionTermsNotices, errors);
      }
    }
  }
  if (entry.managedRuntime !== undefined) {
    validateManagedRuntime(entry.managedRuntime, errors);
  }
  if (entry.minimumVersion !== undefined) {
    validateMinimumVersion(entry.minimumVersion, errors);
  }
  return errors;
}

function validateReviewedTerminalAuthMethod(
  method: unknown,
  field: string,
  errors: string[],
): void {
  if (
    !isObjectRecord(method) ||
    !isBoundedText(method.id) ||
    !isBoundedText(method.name) ||
    !isBoundedText(method.requiredHelpText)
  ) {
    errors.push(`${field} needs bounded id, name and requiredHelpText`);
    return;
  }
  boundedStringList(method.args, `${field}.args`, errors);
  boundedStringList(method.helpArgs, `${field}.helpArgs`, errors);
}

function validateMinimumVersion(value: unknown, errors: string[]): void {
  if (!isObjectRecord(value)) {
    errors.push('minimumVersion must be an object');
    return;
  }
  const { versionCommand, minimum, updateHint, ...rest } = value;
  if (Object.keys(rest).length > 0) {
    errors.push(
      `minimumVersion: unknown field ${Object.keys(rest).join(', ')}`,
    );
  }
  boundedStringList(versionCommand, 'minimumVersion.versionCommand', errors);
  if (typeof minimum !== 'string' || !PLAIN_SEMVER.test(minimum)) {
    errors.push('minimumVersion.minimum must be major.minor.patch');
  }
  if (!isBoundedText(updateHint)) {
    errors.push('minimumVersion.updateHint is not valid');
  }
}

function validateManagedRuntime(value: unknown, errors: string[]): void {
  if (!isObjectRecord(value)) {
    errors.push('managedRuntime must be an object');
    return;
  }
  const { installId, argv, ...rest } = value;
  if (Object.keys(rest).length > 0) {
    errors.push(
      `managedRuntime: unknown field ${Object.keys(rest).join(', ')}`,
    );
  }
  if (!isManagedInstallId(installId)) {
    errors.push('managedRuntime.installId is not valid');
  }
  if (argv === undefined) {
    errors.push('managedRuntime.argv is required');
    return;
  }
  const before = errors.length;
  boundedStringList(argv, 'managedRuntime.argv', errors);
  if (errors.length > before) return;
  const scripts = (argv as string[]).filter(
    (arg) => arg === MANAGED_RUNTIME_SCRIPT_TOKEN,
  ).length;
  if (scripts !== 1) {
    errors.push(
      `managedRuntime.argv must contain ${MANAGED_RUNTIME_SCRIPT_TOKEN} exactly once`,
    );
  }
}

/** Whether an entry launches on a host platform (`process.platform` value). */
export function engineSupportsPlatform(
  entry: Pick<ACPConnectionRegistryEntry, 'platforms'>,
  platform: string,
): boolean {
  return (
    !entry.platforms ||
    (entry.platforms as readonly string[]).includes(platform)
  );
}

/** How Git, a tool beside the engines, gets onto the computer Station runs on. */
export type GitInstallPlan =
  /** Station runs it. `asks` names the window that may ask on that computer. */
  | {
      how: 'run';
      command: string;
      asks?: 'apple' | 'windows' | 'linux';
      /** The same by hand, for a person who isn't at that computer. */
      byHand?: string;
      /** Station runs in a container: what it installs goes with it. */
      container?: true;
    }
  /** A person runs it on that computer; Station notices when Git is there. */
  | {
      how: 'copy';
      command: string;
      /** Git is there, but Apple's licence for its tools isn't accepted. */
      why?: 'apple-licence';
    }
  /** No known way here: only Git's own download page helps. */
  | { how: 'guide' };

/** Whether Git works on that computer. */
export interface GitReadiness {
  ready: boolean;
  /** Only when it was asked for and Git is missing. */
  install?: GitInstallPlan;
}

/** The install recipe for one host platform (`process.platform` values). */
export function installRecipeForPlatform(
  install: ACPEngineInstallRecipes | undefined,
  platform: string,
): ACPEngineInstallRecipe | undefined {
  if (!install) return undefined;
  return (ACP_ENGINE_INSTALL_PLATFORMS as readonly string[]).includes(platform)
    ? install[platform as ACPEngineInstallPlatform]
    : undefined;
}

export interface ACPConfig {
  connections: ACPConnectionConfig[];
}

/** ACP protocol identifier, preserved losslessly for unstable/future values. */
export type ACPLlmProtocol = string;

/** Non-secret provider routing state observed from `providers/list`. */
export interface ACPProviderInfo {
  providerId: string;
  supported: ACPLlmProtocol[];
  required: boolean;
  current?: { apiType: ACPLlmProtocol; baseUrl: string } | null;
}

/**
 * Declared-vs-observed provider evidence, parallel to RuntimeCatalogStatus.
 * `source: 'none'` plus its reason distinguishes no observation from an
 * observed initialize handshake that advertised no provider capability.
 */
export interface ACPProviderRoutingStatus {
  source: 'live' | 'stale' | 'none';
  fetchedAt?: string | null;
  reason?: string | null;
  providers: ACPProviderInfo[];
}

/** Write-only API shape; binding ids are metadata, never secret values. */
export interface ACPSetProviderRequest {
  providerId: string;
  apiType: ACPLlmProtocol;
  baseUrl: string;
  /** Every header value crosses Station's secret boundary; literal values are not accepted. */
  secretHeaderRefs?: Record<string, string>;
}

export const ACPStatus = {
  AVAILABLE: 'available',
  UNAVAILABLE: 'unavailable',
  PROBING: 'probing',
  SLOW: 'slow',
} as const;

export type ACPStatusValue = (typeof ACPStatus)[keyof typeof ACPStatus];

/**
 * #2569: advertised ACP session mode ids known to skip the agent's own
 * permission prompts: the ACP equivalent of approval `never`. ACP's
 * `SessionMode` carries no semantics of its own, so this is an explicit list
 * of what real agents advertise, checked against their source:
 *
 * - `bypassPermissions`: claude-code-acp (`src/session-mode.ts`, "Accepts all
 *   permissions"; it also declares `_meta.kind: "full_access"`).
 * - `full-access`: codex-acp (`src/thread.rs`, the no-sandbox
 *   `PermissionProfile::Disabled` preset).
 * - `yolo`: gemini-cli (`packages/cli/src/acp/acpUtils.ts`, "Auto-approves
 *   all tools").
 *
 * Deliberately not guessed from other names; the server also classifies a
 * mode an agent declares with `_meta.kind: "full_access"`.
 */
export const KNOWN_FULL_ACCESS_ACP_MODE_IDS: readonly string[] = [
  'bypassPermissions',
  'full-access',
  'yolo',
];

/** Whether `value` names a mode on {@link KNOWN_FULL_ACCESS_ACP_MODE_IDS}. */
export function isKnownFullAccessAcpModeId(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    KNOWN_FULL_ACCESS_ACP_MODE_IDS.includes(value.trim())
  );
}
