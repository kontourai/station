export interface ParsedCoreArgs {
  flags: Record<string, string | boolean>;
  positionals: string[];
  /**
   * Every value seen for each `--flag=value` occurrence, in argv order —
   * `flags` only keeps the last (a bare `--flag` with no `=value` is never
   * recorded here). Needed for a genuinely repeatable flag like
   * `--model-option=key=value` (archive#978 AC7, `collectModelOptions`);
   * every other flag ignores this and reads `flags` exactly as before —
   * fully additive, no behavior change for existing callers.
   */
  repeatedFlags: Record<string, string[]>;
}

export function parseCoreArgs(args: string[]): ParsedCoreArgs {
  const flags: Record<string, string | boolean> = {};
  const repeatedFlags: Record<string, string[]> = {};
  const positionals: string[] = [];

  for (const arg of args) {
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }

    const trimmed = arg.slice(2);
    const equalsIndex = trimmed.indexOf('=');
    if (equalsIndex === -1) {
      if (trimmed === 'model-option') {
        throw new Error('--model-option requires --model-option=key=value.');
      }
      if (trimmed === 'verbose') {
        // A global diagnostic flag: command-specific allow-lists enumerate
        // flags, so keep it readable but non-enumerable everywhere.
        Object.defineProperty(flags, 'verbose', {
          configurable: true,
          enumerable: false,
          value: true,
        });
      } else {
        flags[trimmed] = true;
      }
      continue;
    }

    const key = trimmed.slice(0, equalsIndex);
    const value = trimmed.slice(equalsIndex + 1);
    flags[key] = value;
    if (!repeatedFlags[key]) {
      repeatedFlags[key] = [];
    }
    repeatedFlags[key].push(value);
  }

  return { flags, positionals, repeatedFlags };
}

/**
 * They pick a Station for the commands that run one (`start`, `stop`, `open`,
 * `service`).
 */
export const RUNTIME_SELECTORS = ['home', 'base', 'instance'] as const;

/**
 * Refuses the {@link RUNTIME_SELECTORS} for every other command: ignoring them
 * would act on another Station than the one meant.
 */
export function refuseRuntimeSelectors(
  flags: ParsedCoreArgs['flags'],
  advice: string,
): void {
  const given = RUNTIME_SELECTORS.filter((name) => flags[name] !== undefined);
  if (given.length === 0) return;
  throw new Error(
    `This command doesn't take ${given.map((name) => `--${name}`).join(' or ')}. ${advice}`,
  );
}

/** For a command that asks a Station. */
export const STATION_TARGET_ADVICE =
  'To choose the Station it talks to, use --station=<name> or --api-base=http://127.0.0.1:<port>.';

/** For a command that reads or writes this computer's files directly. */
export const LOCAL_FILES_HOME_ADVICE =
  'It works on the files of one Station home. To choose another, set STATION_HOME=<directory> for this command.';

/** Where a resolved API base came from — used for legible errors and tests. */
export type ApiBaseSource =
  | 'api-base-flag'
  | 'station-flag'
  | 'station-env'
  | 'project-station'
  | 'default-station'
  | 'active-local'
  | 'loopback';

export interface ResolvedApiBase {
  apiBase: string;
  source: ApiBaseSource;
  /** Set when the base came from a named saved Station. */
  station?: string;
}

let lastResolvedApiBase: ResolvedApiBase | undefined;

export function rememberResolvedApiBase(resolved: ResolvedApiBase): void {
  lastResolvedApiBase = resolved;
}

export function getResolvedApiBase(): ResolvedApiBase | undefined {
  return lastResolvedApiBase;
}

export interface ChatOperationFailure {
  clientTurnId: string;
  conversationId: string;
  jsonMode: boolean;
}

const chatOperationFailures = new WeakMap<object, ChatOperationFailure>();

export function recordChatOperationFailure(
  error: unknown,
  failure: ChatOperationFailure,
): void {
  if (typeof error === 'object' && error !== null) {
    chatOperationFailures.set(error, failure);
  }
}

export function getChatOperationFailure(
  error: unknown,
): ChatOperationFailure | undefined {
  return typeof error === 'object' && error !== null
    ? chatOperationFailures.get(error)
    : undefined;
}

export function parseAllowedOriginFlag(value: string): string {
  const trimmed = value.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`Invalid --allowed-origin (not a URL): ${value}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Invalid --allowed-origin (must be http/https): ${value}`);
  }
  if (url.origin !== trimmed) {
    throw new Error(
      `Invalid --allowed-origin (must be a bare origin like ${url.origin}): ${value}`,
    );
  }
  return url.origin;
}

export function parseRequestTimeoutEnv(): number | undefined {
  const raw = process.env.STATION_REQUEST_TIMEOUT_MS;
  if (raw === undefined || raw.trim() === '') return undefined;
  const parsedMs = Number(raw);
  if (!Number.isFinite(parsedMs) || parsedMs < 0) {
    throw new Error(
      `STATION_REQUEST_TIMEOUT_MS must be a non-negative number of milliseconds (got "${raw}"). Use 0 to disable the request deadline.`,
    );
  }
  return parsedMs;
}

export function normalizeEnvironmentArgsForParsing(args: string[]): string[] {
  const valueFlags = new Set([
    '--ssh',
    '--project',
    '--name',
    '--remote-port',
    '--api-base',
    '--credential',
    '--device-name',
    '--timeout',
    '--station',
    '--environment-id',
    '--scope',
    '--label',
    '--advertise-url',
    // #1796: `access scope`'s scope lists.
    '--add',
    '--remove',
    '--set',
    '--tailscale-serve-port',
    // `operator passkeys approve --device <id-prefix>`.
    '--device',
  ]);
  const normalized: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    const next = args[index + 1];
    if (valueFlags.has(value) && next && !next.startsWith('--')) {
      normalized.push(`${value}=${next}`);
      index += 1;
    } else {
      normalized.push(value);
    }
  }
  return normalized;
}
