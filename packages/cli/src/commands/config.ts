/**
 * `station config get`/`station config set` — Station's own application
 * config (`config/app.json`).
 *
 * Station#175 (docs/design/settings-architecture.md §6, slice 6): before
 * this, `config set` always wrote `config/app.json` directly, bypassing a
 * running Station's `PUT /config/app` sanitize/validate/reload/event-emit
 * path entirely — a live Station would silently diverge from what was just
 * written to disk until its next restart. Now `config set` writes through
 * the live route by default (same as every other mutating CLI command:
 * `resolveApiBaseDetailed`/`configureApiCredential` per
 * `packages/cli/src/commands/core-api.ts`), getting the server's typed
 * violations and `ignoredKeys` warning for free. `--offline` opts back into
 * the direct file write for when no Station is running.
 *
 * Exactly what the offline path shares with the live route, and what it
 * does not (review round 1 MEDIUM 2(b) — stated precisely rather than as a
 * blanket "same validation" claim):
 *
 *   - SHARED: the registry sanitizer (`sanitizeAppConfigUpdate`, lifted to
 *     `@kontourai/station-contracts/settings-registry` in this slice
 *     precisely so both paths run the same function) — a typed violation is
 *     rejected and a runtime-derived/unknown key is dropped offline exactly
 *     as it is live. Also shared: the null-vs-undefined merge semantics
 *     (`mergeConfigUpdate` here mirrors `src-server/domain/
 *     config-loader-app.ts`'s `mergeAppConfigUpdate` — a registry-nullable
 *     key's explicit `null` is PERSISTED, not deleted; see
 *     `NULLABLE_APP_CONFIG_KEYS`). Also shared: atomic (temp-file +
 *     rename) persistence (`writeConfigFileAtomically`, through the shared
 *     durable writer, mirroring `saveAppConfigFile`'s essentials).
 *   - NOT SHARED: the AJV structural pass `saveAppConfigFile` runs against
 *     `schemas/app.schema.json` for `composite`-kind fields (e.g.
 *     `approvalGuardian`) — an offline write accepts any shape the
 *     sanitizer lets through (composite values are opaque to it by design)
 *     and only actually gets validated the next time Station boots and
 *     loads the file; the command names this in its confirmation line for
 *     exactly that field shape rather than silently claiming full parity.
 *     Also not shared: `saveAppConfigFile`'s cross-process file-mutation
 *     lock — a CLI invocation is a one-shot writer, not a long-lived server
 *     serializing concurrent mutators, so there is nothing else within this
 *     process to lock against; a concurrently RUNNING Station is the
 *     pre-existing, accepted, documented reason `--offline` exists to be
 *     used with caution. And, as always: the live reload/event-bus side
 *     effects a running Station applies are simply not something an
 *     offline write can do.
 *
 * `config get` has no divergence risk (reading is not writing), so it
 * quietly falls back to the file when no Station is reachable rather than
 * erroring — the pre-existing read-only behavior, now just tried through
 * the live route first so a reachable Station's provenance is available.
 */

import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import {
  type AppConfig,
  newHomeAppConfig,
} from '@kontourai/station-contracts/config';
import { projectAgentConnectionEnvironments } from '@kontourai/station-contracts/connection';
import {
  APP_SETTINGS_REGISTRY,
  NULLABLE_APP_CONFIG_KEYS,
  routeWrittenKeyRefusal,
  type SettingProvenanceEntry,
  sanitizeAppConfigUpdate,
} from '@kontourai/station-contracts/settings-registry';
import { updateAppLogLevel } from '@kontourai/station-sdk/app-config';
import { authenticatedFetch } from '@kontourai/station-sdk/client';
import { writeJsonDurably } from '@kontourai/station-shared/durable-json-file';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';
import {
  LOCAL_FILES_HOME_ADVICE,
  refuseRuntimeSelectors,
} from './cli-runtime-state.js';
import {
  configureApiCredential,
  type ParsedCoreArgs,
  resolveApiBaseDetailed,
} from './core-api.js';
import {
  explainRequestFailure,
  isIndeterminateWriteFailure,
} from './errors.js';
import { PROJECT_HOME } from './helpers.js';
import {
  appConfigOffline,
  withoutManagedNoOpsOffline,
} from './managed-settings-guard.js';

const CONFIG_PATH = join(PROJECT_HOME, 'config', 'app.json');

type IgnoredKey = { key: string; reason: 'unknown' | 'runtime-derived' };

const NO_FLAGS: ParsedCoreArgs = {
  flags: {},
  positionals: [],
  repeatedFlags: {},
};

/**
 * Reads `config/app.json` for a caller that will merge into it and write it
 * back. A file that cannot be read as a JSON object is refused rather than
 * treated as empty: every writer here replaces the whole file, so "empty" would
 * silently discard whatever the operator had in it (a hand-edit typo must not
 * cost them their settings). Shared with `station registry <url>`
 * (`install-registry.ts`), which writes the same file.
 */
function loadConfigFile(): Record<string, unknown> | undefined {
  ensureStationHomeSchemaSync(PROJECT_HOME);
  if (!existsSync(CONFIG_PATH)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(CONFIG_PATH, 'utf-8'));
  } catch (error) {
    throw new Error(
      `${CONFIG_PATH} is not valid JSON (${error instanceof Error ? error.message : String(error)}). Fix or remove the file and retry; it was left unchanged.`,
    );
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      `${CONFIG_PATH} must contain a JSON object. Fix or remove the file and retry; it was left unchanged.`,
    );
  }
  return parsed as Record<string, unknown>;
}

/** Seed only an absent file. An existing empty object is still an existing home. */
export function configFileForWriting(): Record<string, unknown> {
  return loadConfigFile() ?? { ...newHomeAppConfig() };
}

/**
 * Publishes `config/app.json` through the shared durable writer (exclusive
 * same-directory temporary, fsync, rename, directory fsync), so a CLI one-shot
 * offline write can't leave the file half-written if the process dies
 * mid-write, or torn mid-read by a concurrent reader — `rename(2)` is atomic
 * within a filesystem. The bytes match `saveAppConfigFile` in
 * `src-server/domain/config-loader-app.ts`: two-space indent, no trailing
 * newline, owner-only file. NOT mirrored, deliberately: `saveAppConfigFile`'s
 * cross-process file-mutation lock and expected-source-signature conflict
 * check — a CLI invocation is a single one-shot writer, not a long-lived
 * server serializing concurrent mutators, so there is no concurrent writer
 * within THIS process to lock against (a concurrently running Station is
 * exactly why `--offline` writes bypass its serialization in the first place —
 * that gap is accepted and documented, not something a local lock here would
 * close).
 */
export function writeConfigFileAtomically(
  config: Record<string, unknown>,
): void {
  const configDir = join(PROJECT_HOME, 'config');
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  // The shared writer refuses a symlinked parent directory. The server's own
  // writer follows one, and so did this command, so resolve the directory
  // first: a home whose `config` is a link keeps working offline too.
  writeJsonDurably(join(realpathSync(configDir), 'app.json'), config, {
    trailingNewline: false,
  });
}

/**
 * Booleans and all-digit strings parse; a composite setting is JSON where its
 * value is an object or an array, and keeps a bare string where its schema
 * allows one; everything else stays a string. `"null"` is handled by the caller
 * (an explicit clear, not a stored string).
 */
function parseConfigValue(key: string, value: string): unknown {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null') return null;
  if (/^\d+$/.test(value)) return parseInt(value, 10);
  const shape = compositeShape(key);
  if (!shape) return value;
  // A setting with a string arm (`distributionProfile minimal`) takes its bare
  // name as it always did; only a value written as an object is parsed.
  if (shape === 'name-or-object' && !/^\s*[{"]/.test(value)) return value;
  const sentence =
    shape === 'name-or-object'
      ? `${key} takes a built-in profile name (standard or minimal) or a JSON object`
      : `${key} takes a JSON ${shape}`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`${sentence}. That value is not valid JSON.`);
  }
  const isArray = Array.isArray(parsed);
  const isObject = typeof parsed === 'object' && parsed !== null && !isArray;
  const fits =
    shape === 'array'
      ? isArray
      : isObject || (shape === 'name-or-object' && typeof parsed === 'string');
  if (!fits) throw new Error(`${sentence}. That value is not one.`);
  return parsed;
}

/**
 * What a composite setting's value is written as. Everything the registry holds
 * opaquely is a JSON object except the settings named here; a test checks this
 * against the config schema for every composite setting.
 */
const COMPOSITE_SHAPE_EXCEPTIONS: Readonly<
  Record<string, 'array' | 'name-or-object'>
> = {
  templateVariables: 'array',
  publicTelemetryRegistries: 'array',
  distributionProfile: 'name-or-object',
};

function compositeShape(
  key: string,
): 'object' | 'array' | 'name-or-object' | undefined {
  const composite =
    APP_SETTINGS_REGISTRY.find((candidate) => candidate.key === key)?.descriptor
      .kind === 'composite';
  return composite ? (COMPOSITE_SHAPE_EXCEPTIONS[key] ?? 'object') : undefined;
}

/**
 * The engines whose proxy route an `agentConnections` value would set or
 * replace, against the route the stored file already has. An unchanged route is
 * not one: writing back what is already there asks nothing new.
 */
function changedEngineProxyRoutes(stored: unknown, next: unknown): string[] {
  const routeOf = (connections: unknown, engine: string): unknown => {
    if (!connections || typeof connections !== 'object') return undefined;
    const entry = (connections as Record<string, unknown>)[engine];
    const config =
      entry && typeof entry === 'object'
        ? (entry as { config?: unknown }).config
        : undefined;
    return config && typeof config === 'object'
      ? (config as { proxyConnectionId?: unknown }).proxyConnectionId
      : undefined;
  };
  if (!next || typeof next !== 'object') return [];
  return Object.keys(next).filter((engine) => {
    const route = routeOf(next, engine);
    return (
      typeof route === 'string' &&
      route !== '' &&
      route !== routeOf(stored, engine)
    );
  });
}

/**
 * An engine's proxy route is saved only after Station has asked the proxy for
 * the engine's format, and an offline write cannot ask. It is refused, and the
 * live command is named instead.
 */
const OFFLINE_ENGINE_ROUTE_REFUSAL =
  'An engine proxy route cannot be written offline: Station checks that the proxy answers the engine’s format before it saves the route, and an offline write cannot ask. Start Station and run station config set agentConnections <json> without --offline, or choose the proxy on the engine’s page under Providers.';

function printIgnoredKeysWarning(ignored: readonly IgnoredKey[]): void {
  if (ignored.length === 0) return;
  const names = ignored
    .map((entry) => `${entry.key} (${entry.reason})`)
    .join(', ');
  console.error(`  ! ignored: ${names}`);
}

function violationsError(
  violations: readonly { key: string; message: string }[],
): Error {
  return new Error(violations.map((violation) => violation.message).join('; '));
}

interface RawEnvelope {
  success?: boolean;
  error?: unknown;
  message?: unknown;
  [key: string]: unknown;
}

/**
 * Parses a `{ success, data?, error?, message? }` envelope, returning the
 * WHOLE payload (not just `.data`) — `PUT /config/app` and `GET /config/app`
 * both carry siblings of `data` (`ignoredKeys`, `provenance`) that
 * `core-api.ts`'s `requestJson` deliberately discards for its many
 * `data`-only callers. Mirrors `requestJson`'s exact
 * `error || message || 'Request failed with HTTP <status>'` fallback chain
 * so the two stay consistent for a reader used to that CLI convention.
 */
async function parseFullEnvelope<T>(response: Response): Promise<T> {
  let payload: RawEnvelope | null = null;
  try {
    payload = (await response.json()) as RawEnvelope;
  } catch {
    if (!response.ok) {
      throw new Error(`Request failed with HTTP ${response.status}`);
    }
    throw new Error('Expected JSON response');
  }

  if (!response.ok || !payload?.success) {
    const error = payload?.error;
    const message = payload?.message;
    const code = payload?.code;
    // #1796: keep the envelope's code and the status, so a refusal (e.g.
    // `approval-full-access-not-granted`) is rendered as one, not as text.
    throw Object.assign(
      new Error(
        (typeof error === 'string' && error) ||
          (typeof message === 'string' && message) ||
          `Request failed with HTTP ${response.status}`,
      ),
      {
        status: response.status,
        ...(typeof code === 'string' && /^[a-z][a-z_-]{0,63}$/.test(code)
          ? { code }
          : {}),
        ...(payload?.details !== undefined ? { details: payload.details } : {}),
      },
    );
  }

  return payload as unknown as T;
}

interface AppConfigEnvelope {
  data: Record<string, unknown>;
  provenance?: Record<string, SettingProvenanceEntry>;
}

async function fetchLiveAppConfig(apiBase: string): Promise<AppConfigEnvelope> {
  const response = await authenticatedFetch(`${apiBase}/config/app`);
  return parseFullEnvelope<AppConfigEnvelope>(response);
}

interface UpdateAppConfigEnvelope {
  data: Record<string, unknown>;
  ignoredKeys?: IgnoredKey[];
}

async function putLiveAppConfig(
  apiBase: string,
  updates: Record<string, unknown>,
): Promise<UpdateAppConfigEnvelope> {
  const query = Object.hasOwn(updates, 'telemetryTier')
    ? '?telemetryConfirmation=cli'
    : '';
  const response = await authenticatedFetch(`${apiBase}/config/app${query}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updates),
  });
  return parseFullEnvelope<UpdateAppConfigEnvelope>(response);
}

/**
 * The sentence appended to a transport failure so `config set`'s two ways
 * forward are always both named — never just "can't reach Station".
 */
const UNREACHABLE_SET_HINT =
  "station config set writes through Station's live config route by " +
  "default so a running Station's own sanitize/validate/reload path " +
  'stays authoritative and never diverges from disk (#175). Retry once ' +
  'Station is reachable, or pass --offline to write config/app.json ' +
  'directly.';

/**
 * The hint for the one failure `UNREACHABLE_SET_HINT` must not be appended to.
 *
 * When the PUT missed its deadline, Station's reachability is not in question
 * and neither way forward that hint names is safe: "retry once Station is
 * reachable" is the blind retry of a write whose outcome is unknown, and
 * `--offline` writes `config/app.json` behind a running Station — which is the
 * disk/server divergence #175's live route exists to prevent, and which
 * becomes real precisely if the PUT did land. Naming the check by verb
 * (`station config get <key>`) rather than by a generic "matching list
 * command" also matters here: `config` has no `list`.
 */
const INDETERMINATE_SET_HINT =
  'Read it back with station config get <key> before doing anything else. ' +
  'Do not pass --offline here: it writes config/app.json directly, which ' +
  'would diverge from a running Station that did apply the write (#175).';

/**
 * Describes a stored (or about-to-be-stored) value for the confirmation
 * line — distinct from the plain `value ?? '(unset)'` this used to be,
 * which is wrong for a registry-nullable key (`NULLABLE_APP_CONFIG_KEYS`):
 * `null ?? '(unset)'` prints `(unset)` even though `null` — not absence —
 * is exactly what was just persisted (review round 1 HIGH 1). `undefined`
 * (the key is genuinely absent, cleared or never set) is the only case
 * that prints `(unset)`.
 */
function describeStoredValue(value: unknown): string {
  if (value === undefined) return '(unset)';
  if (value === null) return 'null';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * Merges one sanitized `{ accepted }` update onto the loaded file config,
 * mirroring `src-server/domain/config-loader-app.ts`'s `mergeAppConfigUpdate`
 * exactly: `undefined` clears a key, and `null` clears it too UNLESS the key
 * is registry-declared nullable (`NULLABLE_APP_CONFIG_KEYS` —
 * `builtinAgentEngineConnectionId` is the one today: absent means
 * "re-derive each boot", `null` means "sticky, explicit Station", and the
 * two are not interchangeable). Review round 1 HIGH 1: the offline path
 * used to delete on `null` unconditionally, which persisted the OPPOSITE of
 * what `station config set builtinAgentEngineConnectionId null --offline`
 * asked for, while the live route (which already runs
 * `mergeAppConfigUpdate`) got it right.
 */
function mergeConfigUpdate(
  config: Record<string, unknown>,
  accepted: Record<string, unknown>,
): void {
  for (const [acceptedKey, acceptedValue] of Object.entries(accepted)) {
    if (acceptedValue === undefined) {
      delete config[acceptedKey];
    } else if (acceptedValue === null) {
      if (NULLABLE_APP_CONFIG_KEYS.has(acceptedKey as keyof AppConfig)) {
        config[acceptedKey] = null;
      } else {
        delete config[acceptedKey];
      }
    } else {
      config[acceptedKey] = acceptedValue;
    }
  }
}

/**
 * `--offline`: writes `config/app.json` directly. See the module docstring
 * for exactly what this shares with the live route and what it does not.
 */
function writeConfigOffline(key: string, rawValue: string): void {
  if (key === 'projectParallelWriterPolicies')
    throw new Error(
      'Project parallel writer policies require a running Station to verify operator authority.',
    );
  // Shared with the live route: a key with its own route is never written
  // here, so its rule (forward-only first run, a default recorded once)
  // cannot be skipped offline.
  const routeWritten = routeWrittenKeyRefusal({ [key]: true });
  if (routeWritten) throw new Error(routeWritten);
  const config = configFileForWriting();
  const parsedValue = parseConfigValue(key, rawValue);
  const { accepted, ignored, violations } = sanitizeAppConfigUpdate({
    [key]: parsedValue,
  });
  if (violations.length > 0) {
    throw violationsError(violations);
  }
  if (
    key === 'agentConnections' &&
    changedEngineProxyRoutes(config[key], accepted[key]).length > 0
  ) {
    throw new Error(OFFLINE_ENGINE_ROUTE_REFUSAL);
  }
  printIgnoredKeysWarning(ignored);
  // #4517: a locked key is refused; its own locked value writes nothing.
  const writable = withoutManagedNoOpsOffline(accepted);
  if (Object.hasOwn(accepted, key) && !Object.hasOwn(writable, key)) {
    console.log(`  ✓ ${key} is already that value (managed by policy)`);
    return;
  }

  mergeConfigUpdate(config, accepted);
  writeConfigFileAtomically(config);

  const stored = key in accepted ? accepted[key as keyof AppConfig] : undefined;
  const definition = APP_SETTINGS_REGISTRY.find(
    (candidate) => candidate.key === key,
  );
  const structuralNote =
    definition?.descriptor.kind === 'composite'
      ? ' (offline — structural validation of this field runs at next Station boot, not now)'
      : ' (offline)';
  console.log(`  ✓ ${key} = ${describeStoredValue(stored)}${structuralNote}`);
}

export async function configSet(
  key: string,
  value: string,
  parsed: ParsedCoreArgs = NO_FLAGS,
): Promise<void> {
  if (!key || value === undefined) {
    console.error('Usage: station config set <key> <value> [--offline]');
    process.exit(1);
  }

  if (parsed.flags.offline) {
    refuseRuntimeSelectors(parsed.flags, LOCAL_FILES_HOME_ADVICE);
    writeConfigOffline(key, value);
    return;
  }

  const resolved = resolveApiBaseDetailed(parsed);
  configureApiCredential(parsed, resolved.apiBase);
  const parsedValue = parseConfigValue(key, value);

  let result: UpdateAppConfigEnvelope;
  try {
    result =
      key === 'logLevel'
        ? {
            data: {
              logLevel: (
                await updateAppLogLevel(
                  resolved.apiBase,
                  parsedValue as AppConfig['logLevel'],
                )
              ).value,
            },
          }
        : await putLiveAppConfig(resolved.apiBase, { [key]: parsedValue });
  } catch (error) {
    const transportMessage = explainRequestFailure(error, resolved);
    if (transportMessage) {
      throw new Error(
        `${transportMessage} ${
          isIndeterminateWriteFailure(error)
            ? INDETERMINATE_SET_HINT
            : UNREACHABLE_SET_HINT
        }`,
      );
    }
    // Review round 1 LOW 2: a reachable Station that 404s on this exact
    // route (no envelope, no `violations`) is most likely running a build
    // that predates PUT /config/app — reachable, but not this route, so
    // `explainRequestFailure` (transport-only) correctly says nothing.
    // `--offline` is still the honest way forward here, same as a
    // genuinely unreachable Station, so the same hint applies.
    if (error instanceof Error && /HTTP 404/.test(error.message)) {
      throw new Error(
        `${error.message} — Station at ${resolved.apiBase} may be running a ` +
          `build that predates PUT /config/app. ${UNREACHABLE_SET_HINT}`,
      );
    }
    throw error;
  }

  printIgnoredKeysWarning(result.ignoredKeys ?? []);
  const stored = result.data[key];
  console.log(`  ✓ ${key} = ${describeStoredValue(stored)}`);
}

function printConfigValue(config: Record<string, unknown>, key?: string): void {
  if (!key) {
    console.log(JSON.stringify(config, null, 2));
    return;
  }
  const value = config[key];
  if (value === undefined) {
    console.log('(not set)');
  } else {
    console.log(typeof value === 'string' ? value : JSON.stringify(value));
  }
}

function printConfigFromFile(key?: string): void {
  // #4517: the values in effect, with the installed policy's locks and
  // defaults applied; the file itself is not changed. The note is the live
  // read's, from the same installed policy.
  const { config, provenance } = appConfigOffline(loadConfigFile() ?? {});
  printConfigValue(
    Object.hasOwn(config, 'agentConnections')
      ? {
          ...config,
          agentConnections: projectAgentConnectionEnvironments(
            config.agentConnections,
          ),
        }
      : config,
    key,
  );
  const note = key ? describeProvenanceNote(key, provenance) : undefined;
  if (note) console.error(`  (${note})`);
}

/**
 * A key's provenance note names the environment as the SOURCE of a value,
 * never as an override of one (station#1557). The note this replaced said
 * "`AWS_REGION` is set and overrides this value" whenever the var existed —
 * which was false: the resolver reads the stored value first, so the note
 * told users their `config set` had not taken effect when it had.
 *
 * `source: 'file'|'default'` prints nothing extra — the unremarkable case.
 * `source: 'managed'` names the organization whose policy supplied it.
 */
function describeProvenanceNote(
  key: string,
  provenance: Record<string, SettingProvenanceEntry> | undefined,
): string | undefined {
  const entry = provenance?.[key];
  if (!entry) return undefined;
  if (entry.source === 'env') {
    return entry.envVar
      ? `value comes from ${entry.envVar} (nothing stored)`
      : 'value comes from the environment (nothing stored)';
  }
  // #4517: the machine's managed policy supplied the value.
  if (entry.source === 'managed') {
    const organization = entry.organization ?? 'the managed policy';
    return entry.locked
      ? `managed by ${organization}; it cannot be changed here`
      : `default from ${organization}; set a value to replace it`;
  }
  return undefined;
}

function printLiveAppConfig(
  key: string | undefined,
  envelope: AppConfigEnvelope,
): void {
  printConfigValue(envelope.data, key);
  const note = key
    ? describeProvenanceNote(key, envelope.provenance)
    : undefined;
  if (note) {
    console.error(`  (${note})`);
  }
}

export async function configGet(
  key?: string,
  parsed: ParsedCoreArgs = NO_FLAGS,
): Promise<void> {
  if (parsed.flags.offline) {
    refuseRuntimeSelectors(parsed.flags, LOCAL_FILES_HOME_ADVICE);
    printConfigFromFile(key);
    return;
  }

  const resolved = resolveApiBaseDetailed(parsed);
  configureApiCredential(parsed, resolved.apiBase);

  try {
    const envelope = await fetchLiveAppConfig(resolved.apiBase);
    printLiveAppConfig(key, envelope);
  } catch (error) {
    if (explainRequestFailure(error, resolved)) {
      // Unlike `config set`, a read has no divergence risk — fall back to
      // the file quietly rather than erroring; provenance just isn't
      // available offline.
      console.error(
        `(Station at ${resolved.apiBase} is not reachable — showing local config/app.json.)`,
      );
      printConfigFromFile(key);
      return;
    }
    throw error;
  }
}
