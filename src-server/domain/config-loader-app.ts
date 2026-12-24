import { randomUUID } from 'node:crypto';
import {
  type BigIntStats,
  constants,
  realpathSync,
  renameSync,
  statSync,
} from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  rm,
  stat,
} from 'node:fs/promises';
import { join } from 'node:path';
import type { AppConfig } from '@kontourai/station-contracts/config';
import {
  INTERNAL_APP_CONFIG_FIELDS,
  NULLABLE_APP_CONFIG_KEYS,
  RETIRED_APP_CONFIG_KEYS,
} from '@kontourai/station-contracts/settings-registry';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { FULL_TELEMETRY_ACKNOWLEDGEMENT_REVISION } from '@kontourai/station-shared/product-telemetry';
import { assertSafeContextText } from '../services/orchestration/context-safety.js';
import { APP_CONFIG_SEED } from './app-config-seed.js';
import { overlayManagedAppSettings } from './managed-settings.js';
import { validator } from './validator.js';
import { seedValleyDefault } from './workspace-background.js';

// The literal values live in `app-config-seed.ts`, a leaf module the
// provenance builder also reads so it can tell a value this loader SEEDED
// apart from one the operator chose (see that module's docblock). These
// names are the ones the rest of the server already imports.
export const DEFAULT_SYSTEM_PROMPT = APP_CONFIG_SEED.systemPrompt;
const DEFAULT_TEMPLATE_VARIABLES = APP_CONFIG_SEED.templateVariables;
export const DEFAULT_MODEL = APP_CONFIG_SEED.defaultModel;
const LEGACY_DEFAULT_MODELS = new Set([
  'us.anthropic.claude-sonnet-4-6',
  'us.anthropic.claude-sonnet-4-20250514-v1:0',
]);
const DEFAULT_INVOKE_MODEL = APP_CONFIG_SEED.invokeModel;
const DEFAULT_STRUCTURE_MODEL = APP_CONFIG_SEED.structureModel;
export const APP_CONFIG_MAX_BYTES = 2 * 1024 * 1024;
const APP_CONFIG_LOAD_MAX_ATTEMPTS = 8;

function getAppConfigPath(projectHomeDir: string): string {
  return join(projectHomeDir, 'config', 'app.json');
}

export class AppConfigConflictError extends Error {
  constructor() {
    super('App configuration changed before the update could commit.');
    this.name = 'AppConfigConflictError';
  }
}

export async function appConfigFileSignature(
  projectHomeDir: string,
): Promise<string | null> {
  try {
    const stats = await stat(getAppConfigPath(projectHomeDir), {
      bigint: true,
    });
    return [
      stats.dev,
      stats.ino,
      stats.size,
      stats.mtimeNs,
      stats.ctimeNs,
    ].join(':');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function appConfigFileSignatureSync(projectHomeDir: string): string | null {
  try {
    const stats = statSync(getAppConfigPath(projectHomeDir), {
      bigint: true,
    });
    return [
      stats.dev,
      stats.ino,
      stats.size,
      stats.mtimeNs,
      stats.ctimeNs,
    ].join(':');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function assertSafeAppConfig(config: AppConfig): void {
  if (
    typeof config.systemPrompt === 'string' &&
    config.systemPrompt.length > 0
  ) {
    assertSafeContextText(config.systemPrompt, {
      source: 'app system prompt',
    });
  }
}

async function readAppConfigBounded(
  path: string,
  expectedIdentity?: string,
): Promise<string> {
  const handle = await open(
    path,
    expectedIdentity === undefined
      ? 'r'
      : constants.O_RDONLY |
          (constants.O_NOFOLLOW ?? 0) |
          (constants.O_NONBLOCK ?? 0),
  );
  try {
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isFile() ||
      (expectedIdentity !== undefined &&
        [
          opened.dev,
          opened.ino,
          opened.size,
          opened.mtimeNs,
          opened.ctimeNs,
        ].join(':') !== expectedIdentity)
    )
      throw new AppConfigConflictError();
    if (opened.size > APP_CONFIG_MAX_BYTES) {
      throw new Error('app config exceeds the byte limit.');
    }
    const bytes = Buffer.alloc(APP_CONFIG_MAX_BYTES + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > APP_CONFIG_MAX_BYTES) {
      throw new Error('app config exceeds the byte limit.');
    }
    return bytes.subarray(0, offset).toString('utf8');
  } finally {
    await handle.close();
  }
}

/** Bounded observation only: never initializes, migrates, chmods or repairs configuration. */
export async function observeAppConfigFile(
  projectHomeDir: string,
): Promise<Readonly<Record<string, unknown>> | null> {
  const path = getAppConfigPath(projectHomeDir);
  let before: BigIntStats;
  try {
    before = await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const signature = (value: BigIntStats) =>
    [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs].join(':');
  // Preserve an existing stable app-config symlink supported by ConfigLoader.
  // Open its captured physical target, never a freshly followed replacement.
  if (!before.isFile() && !before.isSymbolicLink())
    throw new AppConfigConflictError();
  const target = before.isSymbolicLink() ? realpathSync.native(path) : path;
  const targetBefore = before.isSymbolicLink()
    ? await lstat(target, { bigint: true })
    : before;
  if (!targetBefore.isFile() || targetBefore.isSymbolicLink())
    throw new AppConfigConflictError();
  const content = await readAppConfigBounded(target, signature(targetBefore));
  const after = await lstat(path, { bigint: true });
  const targetAfter = await lstat(target, { bigint: true });
  if (
    signature(after) !== signature(before) ||
    signature(targetAfter) !== signature(targetBefore) ||
    !targetAfter.isFile() ||
    targetAfter.isSymbolicLink() ||
    (before.isSymbolicLink() && realpathSync.native(path) !== target)
  )
    throw new AppConfigConflictError();
  const value: unknown = JSON.parse(content);
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('app config must be an object');
  // #4517: observers decide with it (registry trust, plugin admission), so
  // they see the managed policy's values like every other reader.
  return overlayManagedAppSettings(value as Record<string, unknown>);
}

interface AppConfigFileMutationOptions {
  expectedSourceSignature?: string | null;
}

/** An active, module-issued capability for one app-config mutation lock. */
type AppConfigMutationAuthority = object;

const activeAppConfigMutationAuthorities = new WeakSet<object>();

function assertActiveAppConfigMutationAuthority(
  authority: AppConfigMutationAuthority,
): void {
  if (!activeAppConfigMutationAuthorities.has(authority)) {
    throw new Error('app configuration mutation authority is no longer active');
  }
}

/**
 * Own one app config's cross-process authority for the duration of `operation`.
 * The capability is module-issued and becomes unusable before the lock releases,
 * so callers cannot forge or retain a lock-bypass flag.
 */
export async function withAppConfigMutationAuthority<T>(
  projectHomeDir: string,
  operation: (authority: AppConfigMutationAuthority) => Promise<T>,
): Promise<T> {
  const path = getAppConfigPath(projectHomeDir);
  const configDirectory = join(projectHomeDir, 'config');
  await mkdir(configDirectory, { recursive: true, mode: 0o700 });
  await chmod(configDirectory, 0o700);
  const release = await acquireFileMutationLockAsync(`${path}.mutation`);
  const authority = Object.freeze({});
  activeAppConfigMutationAuthorities.add(authority);
  try {
    return await operation(authority);
  } finally {
    activeAppConfigMutationAuthorities.delete(authority);
    await release();
  }
}

export async function saveAppConfigFile(
  projectHomeDir: string,
  config: AppConfig,
  options: AppConfigFileMutationOptions = {},
): Promise<void> {
  return saveAppConfigFileInternal(projectHomeDir, config, options);
}

export async function saveAppConfigFileWithMutationAuthority(
  projectHomeDir: string,
  authority: AppConfigMutationAuthority,
  config: AppConfig,
  options: AppConfigFileMutationOptions = {},
): Promise<void> {
  assertActiveAppConfigMutationAuthority(authority);
  return saveAppConfigFileInternal(projectHomeDir, config, options, authority);
}

async function saveAppConfigFileInternal(
  projectHomeDir: string,
  config: AppConfig,
  options: AppConfigFileMutationOptions,
  authority?: AppConfigMutationAuthority,
): Promise<void> {
  validator.validateAppConfig(config);
  assertSafeAppConfig(config);

  const path = getAppConfigPath(projectHomeDir);
  const configDirectory = join(projectHomeDir, 'config');
  await mkdir(configDirectory, { recursive: true, mode: 0o700 });
  await chmod(configDirectory, 0o700);
  const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  const serialized = JSON.stringify(config, null, 2);
  if (Buffer.byteLength(serialized) > APP_CONFIG_MAX_BYTES) {
    throw new Error('app config exceeds the byte limit.');
  }
  try {
    const temporary = await open(temporaryPath, 'wx', 0o600);
    try {
      await temporary.writeFile(serialized, 'utf-8');
      await temporary.sync();
    } finally {
      await temporary.close();
    }
    const commit = (): void => {
      if (
        Object.hasOwn(options, 'expectedSourceSignature') &&
        appConfigFileSignatureSync(projectHomeDir) !==
          options.expectedSourceSignature
      ) {
        throw new AppConfigConflictError();
      }
      renameSync(temporaryPath, path);
    };
    if (authority) {
      // The callback may have returned without awaiting this write. Recheck at
      // the commit seam so a retained capability cannot publish after its lock
      // has been released.
      assertActiveAppConfigMutationAuthority(authority);
      commit();
      return;
    }
    // Async acquisition (archive#2646): a contended cross-process lock wait must not
    // freeze the server's event loop. The held section stays synchronous.
    const release = await acquireFileMutationLockAsync(`${path}.mutation`);
    try {
      commit();
    } finally {
      await release();
    }
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

export async function loadAppConfigFile(
  projectHomeDir: string,
): Promise<AppConfig> {
  return loadAppConfigFileInternal(projectHomeDir);
}

export async function loadAppConfigFileWithMutationAuthority(
  projectHomeDir: string,
  authority: AppConfigMutationAuthority,
): Promise<AppConfig> {
  assertActiveAppConfigMutationAuthority(authority);
  return loadAppConfigFileInternal(projectHomeDir, authority);
}

async function loadAppConfigFileInternal(
  projectHomeDir: string,
  authority?: AppConfigMutationAuthority,
): Promise<AppConfig> {
  const path = getAppConfigPath(projectHomeDir);
  for (let attempt = 0; attempt < APP_CONFIG_LOAD_MAX_ATTEMPTS; attempt += 1) {
    const sourceSignature = await appConfigFileSignature(projectHomeDir);
    if (sourceSignature === null) {
      const defaultConfig: AppConfig = {
        defaultModel: DEFAULT_MODEL,
        invokeModel: DEFAULT_INVOKE_MODEL,
        structureModel: DEFAULT_STRUCTURE_MODEL,
        systemPrompt: DEFAULT_SYSTEM_PROMPT,
        templateVariables: [...DEFAULT_TEMPLATE_VARIABLES],
        // The ONLY place `pending` is ever written (UX audit RT-02). This
        // branch runs when there is no `config/app.json` at all, i.e. for a
        // home being created right now — so `pending` means exactly "this
        // home is new and nobody has answered the first-run chapter yet".
        //
        // Deliberately NOT a self-healing back-fill like the migrations
        // below: adding the field to an EXISTING home would claim a home
        // already in use had never been set up, and re-run the guided chapter
        // on every Station that upgrades. Absent stays absent, and the UI
        // reads absent as "not offered" (`resolveFirstRunOffer`).
        firstRun: { status: 'pending' },
        attachedSessionsOutsideProjects: false,
      };
      try {
        await saveAppConfigFileInternal(
          projectHomeDir,
          defaultConfig,
          { expectedSourceSignature: null },
          authority,
        );
        await seedValleyDefault(projectHomeDir);
        return defaultConfig;
      } catch (error) {
        if (error instanceof AppConfigConflictError) continue;
        throw error;
      }
    }

    const content = await readAppConfigBounded(path);
    if ((await appConfigFileSignature(projectHomeDir)) !== sourceSignature) {
      continue;
    }
    const data = JSON.parse(content) as AppConfig & {
      templateVariables?: Array<{ key: string }>;
    };
    let shouldPersist = false;
    if (
      data.telemetryTier === undefined &&
      typeof data.telemetryEnabled === 'boolean'
    ) {
      let acknowledged = false;
      try {
        const receipt: unknown = JSON.parse(
          await readFile(
            join(projectHomeDir, 'config', 'usage-telemetry-disclosure.json'),
            'utf8',
          ),
        );
        acknowledged =
          receipt !== null &&
          typeof receipt === 'object' &&
          'inventoryRevision' in receipt &&
          receipt.inventoryRevision ===
            FULL_TELEMETRY_ACKNOWLEDGEMENT_REVISION &&
          'acknowledgedAt' in receipt &&
          typeof receipt.acknowledgedAt === 'string';
      } catch {
        // An unreadable or malformed receipt cannot grant Full consent.
      }
      data.telemetryTier = {
        kontour: data.telemetryEnabled ? 'lite' : 'off',
        operator: data.telemetryEnabled
          ? acknowledged
            ? 'full'
            : 'lite'
          : 'off',
      };
      shouldPersist = true;
    }
    if (data.telemetryEnabled !== undefined) {
      delete data.telemetryEnabled;
      shouldPersist = true;
    }

    // Purge any runtime-derived or retired field that ended up persisted in
    // the file — e.g. a client that GETs `/config/app` (which injects
    // `mcpUiFrameOrigin`) and PUTs the response straight back, before
    // `sanitizeAppConfigUpdate` existed to strip it. Self-healing, same
    // pattern as the migrations below: delete on read, persist once.
    // Without this, a polluted file leaks the stale value back out of GET,
    // and the sanitizer (which always ignores these keys on PUT) can never
    // be used to clear it.
    for (const internalKey of INTERNAL_APP_CONFIG_FIELDS) {
      if (data[internalKey] !== undefined) {
        delete data[internalKey];
        shouldPersist = true;
      }
    }
    for (const retiredKey of RETIRED_APP_CONFIG_KEYS) {
      if (Object.hasOwn(data, retiredKey)) {
        Reflect.deleteProperty(data, retiredKey);
        shouldPersist = true;
      }
    }

    if (
      LEGACY_DEFAULT_MODELS.has(data.defaultModel || '') &&
      !data.defaultLLMProvider
    ) {
      data.defaultModel = DEFAULT_MODEL;
      shouldPersist = true;
    }
    if (typeof data.invokeModel !== 'string') {
      data.invokeModel = DEFAULT_INVOKE_MODEL;
      shouldPersist = true;
    }
    if (typeof data.structureModel !== 'string') {
      data.structureModel = DEFAULT_STRUCTURE_MODEL;
      shouldPersist = true;
    }
    if (!data.systemPrompt) {
      data.systemPrompt = DEFAULT_SYSTEM_PROMPT;
      if (!data.templateVariables?.some((v) => v.key === 'AGENT_NAME')) {
        data.templateVariables = [
          ...(data.templateVariables || []),
          ...DEFAULT_TEMPLATE_VARIABLES,
        ];
      }
      shouldPersist = true;
    }
    // Cleared, as Reset Station settings does, or never stored: a prompt that
    // names {{AGENT_NAME}} needs it. An empty list is a person's choice.
    if (data.templateVariables === undefined) {
      data.templateVariables = [...DEFAULT_TEMPLATE_VARIABLES];
      shouldPersist = true;
    }

    validator.validateAppConfig(data);
    assertSafeAppConfig(data);
    if (!shouldPersist) return data;
    try {
      await saveAppConfigFileInternal(
        projectHomeDir,
        data,
        { expectedSourceSignature: sourceSignature },
        authority,
      );
      return data;
    } catch (error) {
      if (error instanceof AppConfigConflictError) continue;
      throw error;
    }
  }
  throw new AppConfigConflictError();
}

/**
 * Merges a partial update onto an existing app config, treating an own key
 * in `updates` whose value is `null` or `undefined` as a request to CLEAR
 * that field rather than assign it. `{ ...existing, ...updates }` alone
 * would instead persist a literal `null`, which then fails AJV validation
 * deep inside `saveAppConfigFile` — a 400 from the wrong layer, and nothing
 * actually cleared (station#settings-revamp slice-1 finding 2). Required
 * keys (`sanitizeAppConfigUpdate`'s registry-driven guard) are rejected
 * before persistence and never reach here as null/undefined.
 */
export function mergeAppConfigUpdate(
  existing: AppConfig,
  updates: Partial<AppConfig>,
): AppConfig {
  const merged: Record<string, unknown> = { ...existing };
  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined) {
      delete merged[key];
    } else if (value === null) {
      // For most keys `null` means "clear this field". For registry-declared
      // nullable keys (e.g. `builtinAgentEngineConnectionId`, where absent =
      // re-derived each boot but null = sticky explicit Station), `null` is
      // the stored value itself and must be persisted, not deleted.
      if (NULLABLE_APP_CONFIG_KEYS.has(key as keyof AppConfig)) {
        merged[key] = null;
      } else {
        delete merged[key];
      }
    } else if (key === 'providerAllowanceReceipts') {
      const receipts = { ...existing.providerAllowanceReceipts };
      for (const [account, revision] of Object.entries(
        updates.providerAllowanceReceipts ?? {},
      )) {
        if (revision === null) delete receipts[account];
        else receipts[account] = revision;
      }
      merged[key] = receipts;
    } else if (key === 'telemetryTier') {
      merged[key] = { ...existing.telemetryTier, ...updates.telemetryTier };
    } else if (key === 'telemetryEnabled' && typeof value === 'boolean') {
      // Older consent clients remain able to withdraw. Enabling never manufactures a receipt.
      merged.telemetryTier = {
        ...existing.telemetryTier,
        kontour: existing.telemetryTier?.kontour ?? (value ? 'lite' : 'off'),
        operator: value ? 'full' : 'off',
        ...updates.telemetryTier,
      };
    } else {
      merged[key] = value;
    }
  }
  // Older clients can PUT an entire readback including an unchanged tier map.
  // Withdrawal must win over that copied map, independent of JSON field order.
  if (updates.telemetryEnabled === false) {
    merged.telemetryTier = Object.fromEntries(
      [
        ...new Set([
          'kontour',
          'operator',
          ...Object.keys(existing.telemetryTier ?? {}),
          ...Object.keys(updates.telemetryTier ?? {}),
        ]),
      ].map((id) => [id, 'off']),
    );
  }

  delete merged.telemetryEnabled;
  return merged as unknown as AppConfig;
}
