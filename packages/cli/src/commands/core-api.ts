import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  ApiRequestScope,
  AuthenticatedFetchInit,
} from '@kontourai/station-sdk/client';
import {
  authenticatedFetch,
  DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
  envelopeDetailsMessage,
  getClientRequestTimeout,
  setClientCredentialResolver,
  setClientOriginResolver,
  setClientRequestTimeout,
} from '@kontourai/station-sdk/client';
import { readActiveLocalStation } from '@kontourai/station-shared/active-local-station';
import { DEFAULT_SERVER_PORT } from './helpers.js';
import {
  createLocalSelfHealCredentialResolver,
  isLocalSelfAuthCandidate,
} from './local-self-auth.js';
import { cliHostTransport, homeHasHostIdentity } from './pinned-local-host.js';
import {
  assertCredentialTransportAllowed,
  getProfileCredentialStore,
  isCliHostCredentialRef,
  readCliHostCredential,
} from './profile-credentials.js';
import {
  describeKnownProfiles,
  findProfile,
  resolveDefaultProfile,
  resolveProjectProfile,
} from './profile-store.js';

function requireDirectStationTarget(station: {
  name: string;
  relayRoute?: unknown;
}): void {
  if (station.relayRoute)
    throw new Error(
      `Station "${station.name}" has a saved broker route, not a direct CLI connection. Connect through a separately configured direct Station until CLI broker transport is available.`,
    );
}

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

type JsonEnvelope<T> = {
  success: boolean;
  data?: T;
  error?: unknown;
  message?: string;
  /**
   * Zod's `error.flatten()` as sent by the server's `validate()` middleware
   * (`src-server/routes/schemas/schema-validation.ts`).
   */
  details?: unknown;
};

/** Format an API diagnostic without losing structured server errors. */
export function describeApiError(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.length > 0) return value;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message) {
      return record.message;
    }
    if (typeof record.code === 'string' && record.code) return record.code;
    try {
      return JSON.stringify(value);
    } catch {}
  }
  return fallback;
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
 * Strips trailing slashes and a trailing `/api` path segment from an
 * `--api-base` value. Every resource path constant in
 * `core.ts`/`surfaces.ts` already includes a leading `/api` segment, so
 * `requestJson()` builds `${apiBase}${path}` — an `/api`-suffixed base
 * (e.g. copied from a browser Network-tab request URL) would otherwise
 * double up into `/api/api/...` and 404.
 *
 * Constraint: this makes a server genuinely mounted at a base path whose
 * final segment is literally `api` indistinguishable from the
 * doubled-prefix mistake this normalizes — that segment is stripped
 * either way. Accepted per the documented convention (`--api-base` is the
 * bare origin; the CLI owns the `/api` segment on every path constant).
 */
function normalizeApiBase(value: string): string {
  const withoutTrailingSlashes = value.replace(/\/+$/, '');
  const withoutApiSuffix = withoutTrailingSlashes.replace(/\/api$/, '');
  return withoutApiSuffix.replace(/\/+$/, '') || withoutTrailingSlashes;
}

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

/**
 * Resolves the Station a command talks to, in precedence order:
 *
 *   1. `--api-base=<origin>` — explicit direct bootstrap/diagnostic target
 *   2. `--station=<name>`
 *   3. `STATION_TARGET=<name>`
 *   4. an explicit owner-safe project-local Station selection
 *   5. the selected default Station
 *   6. the active local desktop Station, when its owner-safe record is live
 *   7. `http://127.0.0.1:${STATION_PORT||3141}`
 *
 * An explicit saved Station that is unknown is an error; it never falls
 * through to a local Station. Saved Stations replace the old host aliases.
 */
export function resolveApiBaseDetailed(
  parsed: ParsedCoreArgs,
): ResolvedApiBase {
  const resolved = computeApiBaseDetailed(parsed);
  rememberResolvedApiBase(resolved);
  if (parsed.flags.verbose === true) printResolvedTarget(resolved);
  return resolved;
}

function computeApiBaseDetailed(parsed: ParsedCoreArgs): ResolvedApiBase {
  const explicit = parsed.flags['api-base'];
  if (explicit !== undefined && parsed.flags.station !== undefined) {
    throw new Error(
      '--api-base and --station select different target modes; pass exactly one.',
    );
  }
  if (typeof explicit === 'string' && explicit.length > 0) {
    try {
      const normalized = normalizeApiBase(explicit);
      const url = new URL(normalized);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error('unsupported protocol');
      }
      return { apiBase: normalized, source: 'api-base-flag' };
    } catch {
      throw new Error(
        '--api-base requires a full http(s) URL. Use --station=<name> for a Station saved on this device.',
      );
    }
  }

  const stationFlag = parsed.flags.station;
  if (stationFlag === true || stationFlag === '') {
    throw new Error(
      '--station requires a Station name, e.g. --station=kontour.',
    );
  }
  if (typeof stationFlag === 'string') {
    const station = findProfile(stationFlag);
    if (!station) {
      throw new Error(
        `No Station named "${stationFlag}". ${describeKnownProfiles()}`,
      );
    }
    requireDirectStationTarget(station);
    return {
      apiBase: station.endpoint,
      source: 'station-flag',
      station: station.name,
    };
  }

  const environmentTarget = process.env.STATION_TARGET;
  if (environmentTarget) {
    const station = findProfile(environmentTarget);
    if (!station) {
      throw new Error(
        `STATION_TARGET names no Station "${environmentTarget}". ${describeKnownProfiles()}`,
      );
    }
    requireDirectStationTarget(station);
    return {
      apiBase: station.endpoint,
      source: 'station-env',
      station: station.name,
    };
  }

  const projectStation = resolveProjectProfile();
  if (projectStation) {
    return {
      apiBase: projectStation.endpoint,
      source: 'project-station',
      station: projectStation.name,
    };
  }

  const defaultStation = resolveDefaultProfile();
  if (defaultStation) {
    return {
      apiBase: defaultStation.endpoint,
      source: 'default-station',
      station: defaultStation.name,
    };
  }

  const activeLocal = readActiveLocalStation();
  if (activeLocal) {
    return { apiBase: activeLocal, source: 'active-local' };
  }

  const port = process.env.STATION_PORT || String(DEFAULT_SERVER_PORT);
  return { apiBase: `http://127.0.0.1:${port}`, source: 'loopback' };
}

export function resolveApiBase(parsed: ParsedCoreArgs): string {
  return resolveApiBaseDetailed(parsed).apiBase;
}

/**
 * The base URL (and provenance) the current invocation actually resolved.
 *
 * A CLI process talks to exactly one Station, but the resolution happens deep
 * inside a command while the failure is reported at the top-level catch. This
 * records the answer so the error formatter can name the URL and where it came
 * from instead of printing a bare `fetch failed`.
 */
let lastResolvedApiBase: ResolvedApiBase | undefined;

export function rememberResolvedApiBase(resolved: ResolvedApiBase): void {
  lastResolvedApiBase = resolved;
}

export function getResolvedApiBase(): ResolvedApiBase | undefined {
  return lastResolvedApiBase;
}

/** Deliberate, secret-free target disclosure for mutations and scripts. */
export function printResolvedTarget(
  resolved: ResolvedApiBase = getResolvedApiBase()!,
): void {
  console.error(
    `Target: station=${resolved.station ?? 'direct'} endpoint=${resolved.apiBase} source=${resolved.source}`,
  );
}

/**
 * Puts a deadline on every Station request this process makes.
 *
 * Without one, a Station that accepts the TCP connection but never answers
 * leaves the CLI printing nothing, forever — the worst possible failure mode
 * for a command in a script. `STATION_REQUEST_TIMEOUT_MS` overrides the
 * default; `0` disables the deadline entirely for deliberately long work.
 *
 * Deliberately NOT covered (their bodies are open-ended by design, and a
 * deadline would kill healthy work): the orchestration/chat SSE streams and
 * the monitoring event stream (they pass their own `AbortSignal`, which opts
 * them out), `knowledge reindex`/`migrate` and `flow attach-command` (opted
 * out explicitly at their call sites), and the lifecycle readiness probes in
 * `lifecycle.ts`, which already enforce their own deadlines.
 */
export function configureRequestTimeout(): void {
  const raw = process.env.STATION_REQUEST_TIMEOUT_MS;
  if (raw === undefined || raw.trim() === '') {
    setClientRequestTimeout(DEFAULT_CLIENT_REQUEST_TIMEOUT_MS);
    return;
  }
  const parsedMs = Number(raw);
  if (!Number.isFinite(parsedMs) || parsedMs < 0) {
    throw new Error(
      `STATION_REQUEST_TIMEOUT_MS must be a non-negative number of milliseconds (got "${raw}"). Use 0 to disable the request deadline.`,
    );
  }
  setClientRequestTimeout(parsedMs);
}

/**
 * #2459: declare this client's surface as the CLI, through the SDK's one
 * client-origin mechanism (the same one the web app sets from its platform
 * profile). The SDK attaches it only to authenticated same-Station requests,
 * and Station records it as display-only provenance — so a delegation started
 * here reads "Started from the CLI" rather than "No parent". No build is
 * claimed.
 */
export function configureClientOrigin(): void {
  setClientOriginResolver(() => ({ version: 1, surface: 'cli', build: null }));
}

/**
 * Adds the configured deadline to a raw `fetch` init. Used by the handful of
 * CLI call sites that talk to Station (or a plugin registry) through the
 * global `fetch` rather than the SDK client. Streaming call sites pass their
 * own `signal` and are left alone.
 */
export function withRequestTimeout(init: RequestInit = {}): RequestInit {
  const timeoutMs = getClientRequestTimeout();
  if (timeoutMs === undefined || init.signal) return init;
  return { ...init, signal: AbortSignal.timeout(timeoutMs) };
}

/**
 * The public identity of the one credential this CLI process holds for
 * `apiBase`, for an SDK fetcher that binds its request to a host authority
 * (`ClientRequestOptions.requestScope`, e.g. unified search). It names the
 * origin only: never the credential or anything derived from it. The
 * resolver below settles with the same key, and a CLI process never switches
 * credential mid-run, so the binding is always current.
 */
export function cliRequestScope(apiBase: string): ApiRequestScope {
  return { apiBase, authorityKey: `station-cli:${new URL(apiBase).origin}` };
}

export function configureApiCredential(
  parsed: ParsedCoreArgs,
  apiBase: string,
): boolean {
  const explicit = parsed.flags.credential;
  if (explicit === true || explicit === '') {
    throw new Error('--credential requires a non-empty value.');
  }
  const origin = new URL(apiBase).origin;
  const requestAuthority = {
    ...cliRequestScope(apiBase),
    isCurrent: () => true,
  };
  const resolved = getResolvedApiBase();
  const station = resolved?.station ? findProfile(resolved.station) : undefined;
  const stationCredential = station?.credentialRef;
  // Explicit credential injection stays useful for bootstrap/pairing. Saved
  // saved-Station credentials are resolved only through the platform credential
  // store; no file-backed fallback exists.
  const overridden =
    typeof explicit === 'string' || Boolean(process.env.STATION_API_CREDENTIAL);
  const pinnedRef =
    !overridden &&
    stationCredential !== undefined &&
    isCliHostCredentialRef(stationCredential);
  const credential =
    typeof explicit === 'string'
      ? explicit
      : process.env.STATION_API_CREDENTIAL ||
        (stationCredential && !pinnedRef
          ? getProfileCredentialStore().get(stationCredential)
          : undefined);
  // #6019: a saved Station the CLI enrolled with over the pinned local
  // listener, or one with no credential whose home now has a host identity,
  // is reached only over that listener. None of its requests go to the
  // plain listener, with or without a credential.
  if (
    station &&
    new URL(station.endpoint).origin === origin &&
    (pinnedRef ||
      (!credential &&
        isLocalSelfAuthCandidate(station) &&
        homeHasHostIdentity(station.localService.baseDir)))
  ) {
    const pinned =
      pinnedRef && stationCredential
        ? readCliHostCredential(stationCredential)
        : undefined;
    if (pinned) {
      setClientCredentialResolver(() => ({
        credential: pinned.credential,
        origin,
        requestAuthority,
        transport: cliHostTransport(pinned, origin),
      }));
      return true;
    }
    const selfHeal = createLocalSelfHealCredentialResolver(
      station.name,
      origin,
    );
    const refused = async (): Promise<Response> => {
      throw new Error(
        `Station "${station.name}" is reached only over its private connection to this computer, and the CLI holds no credential for it there. Run \`station mcp-clients authorize --station=${station.name}\` to connect.`,
      );
    };
    setClientCredentialResolver(async () => {
      const healed = await selfHeal?.();
      return healed?.pinned
        ? {
            credential: healed.credential,
            origin,
            requestAuthority,
            transport: cliHostTransport(healed.pinned, origin),
          }
        : { origin, requestAuthority, transport: refused };
    });
    return true;
  }
  if (!credential) {
    // #1098 self-heal: a saved Station with an installed loopback local
    // service but no materialized credential (the state every pre-fix
    // `station setup local` left behind, and the state after a lost keyring
    // entry) can prove home possession via the per-boot local-grant secret.
    // Install a one-shot resolver that performs that exchange before the
    // first authenticated request; if it cannot, the request proceeds
    // unauthenticated and fails exactly as it always did.
    const selfHeal = resolved?.station
      ? createLocalSelfHealCredentialResolver(resolved.station, origin)
      : undefined;
    if (selfHeal) {
      assertCredentialTransportAllowed(origin);
      setClientCredentialResolver(async () => {
        const healed = await selfHeal();
        if (!healed) return undefined;
        // The home can gain an identity key between this choice and the
        // first request, and self-authorization then enrolls over the
        // pinned listener. That credential travels only there (#6019).
        return healed.pinned
          ? {
              credential: healed.credential,
              origin,
              requestAuthority,
              transport: cliHostTransport(healed.pinned, origin),
            }
          : {
              credential: healed.credential,
              origin: healed.origin,
              requestAuthority,
            };
      });
      return true;
    }
    setClientCredentialResolver(undefined);
    return false;
  }

  assertCredentialTransportAllowed(origin);
  setClientCredentialResolver(() => ({ credential, origin, requestAuthority }));
  return true;
}

export function printJson(data: unknown): void {
  console.log(JSON.stringify(data, null, 2));
}

/**
 * Prints the result of a `@kontourai/station-sdk/client` fetcher call.
 * Hoisted here (#167 iteration-2, M2) from byte-identical local copies in
 * `core.ts` and `surfaces.ts`.
 *
 * Every canonical client fetcher (#167) unwraps a `{success,data}` envelope
 * to just `data` and throws on `!success` — but several bare-success routes
 * (e.g. `DELETE /agents/:slug`, `DELETE /api/projects/:slug`,
 * `DELETE /api/skills/:name`, `DELETE /integrations/:id`) respond with
 * `{success:true}` and no `data` field, so the unwrapped result is
 * `undefined`. The CLI's original `requestJson` handled this by falling
 * back to `{success:true, message}` before printing; this helper preserves
 * that exact printed-output contract for the migrated call sites (AC4:
 * refactor-only, no observable CLI output change).
 */
export function printFetched(data: unknown): void {
  printJson(data === undefined ? { success: true } : data);
}

/**
 * Prints `data` as compact single-line JSON when `jsonMode` is set, else
 * pretty-printed via `printJson`. Hoisted (#165 iteration-2 code-review LOW
 * fix) from byte-identical local two-branch copies in `approvals.ts`'s
 * `printApprovals` and `runApprovalsRespond`.
 */
export function printJsonMode(data: unknown, jsonMode: boolean): void {
  if (jsonMode) {
    console.log(JSON.stringify(data));
    return;
  }
  printJson(data);
}

export async function requestJson<T>(
  apiBase: string,
  path: string,
  init?: AuthenticatedFetchInit,
): Promise<T | { success: true; message?: string }> {
  const response = await authenticatedFetch(`${apiBase}${path}`, {
    method: init?.method || 'GET',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
  });

  let payload: JsonEnvelope<T> | null = null;
  try {
    payload = (await response.json()) as JsonEnvelope<T>;
  } catch {
    if (!response.ok) {
      // The status rides along as it does for a JSON refusal, so a caller
      // can tell "the server refused" from "no usable reply".
      throw Object.assign(
        new Error(`Request failed with HTTP ${response.status}`),
        { status: response.status },
      );
    }
    throw new Error('Expected JSON response');
  }

  if (!response.ok || !payload.success) {
    const summary = describeApiError(
      payload.error ?? payload.message,
      `Request failed with HTTP ${response.status}`,
    );
    // station#2871: "Validation failed" alone names neither the field nor
    // the rule. The SDK's field-qualified rendering is the one every client
    // shares (#2708), so the CLI and the SDK print the same sentence.
    const fields = envelopeDetailsMessage(payload.details);
    const code = (payload as { code?: unknown }).code;
    // Keep a stable refusal code (#1796) so a caller branches on it.
    // `details` rides along untouched; a renderer parses it (#1796).
    throw Object.assign(new Error(fields ? `${summary}: ${fields}` : summary), {
      status: response.status,
      ...(typeof code === 'string' ? { code } : {}),
      ...(payload.details !== undefined ? { details: payload.details } : {}),
    });
  }

  if (payload.data !== undefined) {
    return payload.data;
  }

  return { success: true, message: payload.message };
}

/**
 * Fetches a route that returns a RAW body (not the {success,data} envelope) —
 * e.g. conversation exports, which emit thread JSON or markdown directly.
 * Error statuses still carry the JSON envelope, so failures surface its
 * `error` message when present, with the HTTP `status` (and envelope `code`)
 * on the thrown error.
 */
export async function requestText(
  apiBase: string,
  path: string,
  init?: AuthenticatedFetchInit,
): Promise<{ body: string; contentType: string }> {
  const response = await authenticatedFetch(`${apiBase}${path}`, {
    method: init?.method || 'GET',
    ...init,
  });
  const body = await response.text();
  if (!response.ok) {
    let message = `Request failed with HTTP ${response.status}`;
    let code: unknown;
    try {
      const envelope = JSON.parse(body) as {
        error?: unknown;
        message?: string;
        code?: unknown;
      };
      message = describeApiError(envelope.error ?? envelope.message, message);
      code = envelope.code;
    } catch {
      // Non-JSON error body; keep the status message.
    }
    // The status (and a stable refusal code, when the envelope names one)
    // ride along as they do for `requestJson`, so a caller can branch on a
    // 404 instead of matching the message text.
    throw Object.assign(new Error(message), {
      status: response.status,
      ...(typeof code === 'string' && /^[a-z][a-z_-]{0,63}$/.test(code)
        ? { code }
        : {}),
    });
  }
  return { body, contentType: response.headers.get('content-type') ?? '' };
}

export function requirePositional(
  parsed: ParsedCoreArgs,
  index: number,
  name: string,
): string {
  const value = parsed.positionals[index];
  if (!value) {
    throw new Error(`Missing required argument: ${name}`);
  }
  return value;
}

/**
 * Reads an optional `--<name>=<value>` flag, rejecting a bare `--<name>` (no
 * `=value`) or an empty value rather than silently treating it as unset —
 * hoisted here (#977) from a byte-identical private copy in `core.ts` so
 * `delegate.ts` can share the same flag-parsing contract instead of forking
 * a second copy.
 */
export function optionalValueFlag(
  parsed: ParsedCoreArgs,
  name: string,
): string | undefined {
  const value = parsed.flags[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`--${name} requires a non-empty value.`);
  }
  return value;
}

interface WholeNumberBounds {
  /** Smallest accepted value. Defaults to 0. */
  min?: number;
  /** Largest accepted value. Unbounded when omitted. */
  max?: number;
}

function wholeNumberRequirement(
  label: string,
  bounds: WholeNumberBounds,
): string {
  const min = bounds.min ?? 0;
  const range =
    bounds.max !== undefined
      ? `a whole number from ${min} to ${bounds.max}`
      : min === 0
        ? 'a whole number'
        : min === 1
          ? 'a positive integer'
          : `a whole number of at least ${min}`;
  return `${label} must be ${range}.`;
}

/**
 * Parses a whole number an operator typed: decimal digits only, so `7abc`,
 * `30s`, `1e3`, `-1` and the empty string are refused instead of being
 * truncated or coerced (`parseInt('30s')` is 30, `Number('')` is 0). `label`
 * names the input in the error as the operator typed it (`--limit`, or a
 * positional's name).
 */
export function parseWholeNumber(
  raw: string,
  label: string,
  bounds: WholeNumberBounds = {},
): number {
  const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (
    !Number.isSafeInteger(value) ||
    value < (bounds.min ?? 0) ||
    (bounds.max !== undefined && value > bounds.max)
  ) {
    throw new Error(`${wholeNumberRequirement(label, bounds)} Got: ${raw}`);
  }
  return value;
}

/**
 * Reads an optional `--<name>=<n>` whole-number flag through
 * `parseWholeNumber`. A bare `--<name>` (which is what `--<name> <n>` parses
 * to) is refused like any other malformed value rather than read as unset.
 */
export function parseWholeNumberFlag(
  parsed: ParsedCoreArgs,
  name: string,
  bounds: WholeNumberBounds = {},
): number | undefined {
  const raw = parsed.flags[name];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw new Error(
      `${wholeNumberRequirement(`--${name}`, bounds)} Pass it as --${name}=<n>.`,
    );
  }
  return parseWholeNumber(raw, `--${name}`, bounds);
}

async function readStdin(): Promise<string> {
  return await new Promise<string>((resolvePromise, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolvePromise(data));
    process.stdin.on('error', reject);
  });
}

export async function loadJsonPayload(
  parsed: ParsedCoreArgs,
): Promise<Record<string, unknown>> {
  const inline = parsed.flags.data;
  if (typeof inline === 'string' && inline.length > 0) {
    return JSON.parse(inline) as Record<string, unknown>;
  }

  const file = parsed.flags.file;
  if (typeof file === 'string' && file.length > 0) {
    return JSON.parse(readFileSync(resolve(file), 'utf8')) as Record<
      string,
      unknown
    >;
  }

  if (!process.stdin.isTTY) {
    const stdin = (await readStdin()).trim();
    if (stdin.length > 0) {
      return JSON.parse(stdin) as Record<string, unknown>;
    }
  }

  throw new Error(
    'Provide JSON input with --data=<json>, --file=<path>, or piped stdin.',
  );
}

export async function loadTextInput(
  parsed: ParsedCoreArgs,
  startIndex = 0,
): Promise<string> {
  const inline = parsed.positionals.slice(startIndex).join(' ').trim();
  if (inline.length > 0) {
    return inline;
  }

  const dataFlag = parsed.flags.data;
  if (typeof dataFlag === 'string' && dataFlag.length > 0) {
    return dataFlag;
  }

  const fileFlag = parsed.flags.file;
  if (typeof fileFlag === 'string' && fileFlag.length > 0) {
    return readFileSync(resolve(fileFlag), 'utf8');
  }

  if (!process.stdin.isTTY) {
    const stdin = await readStdin();
    if (stdin.trim().length > 0) {
      return stdin;
    }
  }

  throw new Error(
    'Provide message text as positional args, --data=<text>, --file=<path>, or piped stdin.',
  );
}

/**
 * Resolves after `ms`, or at once when `signal` aborts (or already has), so a
 * polling wait ends on Ctrl-C instead of sleeping out its interval. It never
 * rejects, and leaves neither a timer nor an abort listener behind.
 */
export function abortableSleep(
  ms: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

export async function streamSse(
  response: Response,
  onEvent: (event: Record<string, unknown>) => void,
): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('No response body available for streaming');
  }

  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const segments = buffer.split('\n\n');
      buffer = segments.pop() || '';

      for (const segment of segments) {
        const line = segment
          .split('\n')
          .find((entry) => entry.startsWith('data: '));
        if (!line) {
          continue;
        }

        const payload = line.slice(6);
        if (payload === '[DONE]') {
          return;
        }

        onEvent(JSON.parse(payload) as Record<string, unknown>);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
}
