/**
 * Who installed each plugin, and for which scope (authority model v2 §4.3).
 *
 * Every plugin is a Station plugin today, installed by the operator, so the
 * scope is always `station`. The record exists so that user and project
 * plugins can be added later without a migration: an installation already
 * names its scope and its installer.
 *
 * The record is written by the server after an install, update or recovery
 * succeeds, from the principal the operator check admitted. It is never
 * taken from a request body. It is display and audit data, not authority:
 * every lifecycle route re-checks the operator on its own, and nothing reads
 * this file to decide who may act.
 */
import { join } from 'node:path';
import {
  isCanonicalPluginId,
  type PluginInstallAttribution,
  STATION_PLUGIN_INSTALL_SCOPE,
} from '@kontourai/station-contracts/plugin';
import { principalIdMatchesKind } from '@kontourai/station-contracts/principal';
import {
  mutateJsonFile,
  readJsonFile,
} from '@kontourai/station-shared/json-file-storage';

const RECORD_VERSION = 1;
/** Bounded: one entry is a plugin name, a principal id and a timestamp. */
const MAX_BYTES = 256 * 1024;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

interface AttributionEntry {
  scope: 'station';
  installedBy: string;
  installedAt: string;
}

interface AttributionRecord {
  version: number;
  installs: Record<string, AttributionEntry>;
}

/**
 * The principal a Station service records when it changes an installation on
 * its own, with no person in the request: the managed update rollout.
 */
export const PLUGIN_ROLLOUT_SERVICE_PRINCIPAL_ID = 'service:plugin-rollouts';

/** A person, or one of Station's own services. Never blank. */
function isInstallerId(id: string): boolean {
  return (
    principalIdMatchesKind(id, 'human') || principalIdMatchesKind(id, 'service')
  );
}

function recordPath(projectHomeDir: string): string {
  return join(projectHomeDir, 'config', 'plugin-install-attribution.json');
}

/**
 * Re-validated on every read: the file sits in the Station home and a
 * hand-edited or partly written entry is dropped, never repaired.
 */
function normalize(value: unknown): AttributionRecord {
  const raw =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as { installs?: unknown }).installs
      : undefined;
  const installs: Record<string, AttributionEntry> = Object.create(null);
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    for (const [name, entry] of Object.entries(raw)) {
      if (!isCanonicalPluginId(name)) continue;
      if (typeof entry !== 'object' || entry === null) continue;
      const { scope, installedBy, installedAt } = entry as Record<
        string,
        unknown
      >;
      if (
        scope !== 'station' ||
        typeof installedBy !== 'string' ||
        !isInstallerId(installedBy) ||
        typeof installedAt !== 'string' ||
        !ISO_INSTANT.test(installedAt)
      )
        continue;
      installs[name] = { scope, installedBy, installedAt };
    }
  }
  return { version: RECORD_VERSION, installs };
}

/** What a plugin row says about its installation. Never throws. */
export function readPluginInstallAttributions(
  projectHomeDir: string,
): (pluginName: string) => PluginInstallAttribution {
  let record: AttributionRecord;
  try {
    record = normalize(
      readJsonFile<unknown>(recordPath(projectHomeDir), null, {
        maxBytes: MAX_BYTES,
        label: 'plugin install attribution record',
      }),
    );
  } catch {
    // Display data only: an unreadable record reads as "not recorded".
    record = { version: RECORD_VERSION, installs: Object.create(null) };
  }
  return (pluginName) => {
    const entry = Object.hasOwn(record.installs, pluginName)
      ? record.installs[pluginName]
      : undefined;
    return {
      scope: STATION_PLUGIN_INSTALL_SCOPE,
      installedBy: entry?.installedBy ?? null,
      installedAt: entry?.installedAt ?? null,
    };
  };
}

/**
 * Record that `installedBy` installed these plugins for the Station scope.
 * Replaces any earlier entry for the same name: the latest install is the
 * one the installation now is.
 */
export async function recordPluginInstallAttribution(
  projectHomeDir: string,
  pluginNames: readonly string[],
  installedBy: string,
  now: Date = new Date(),
): Promise<void> {
  if (!isInstallerId(installedBy))
    throw new Error('A plugin installer must be a person or a Station service');
  const names = pluginNames.filter(isCanonicalPluginId);
  if (names.length === 0) return;
  const installedAt = now.toISOString();
  await mutateJsonFile<AttributionRecord>(
    recordPath(projectHomeDir),
    { version: RECORD_VERSION, installs: {} },
    (current) => {
      const next = normalize(current);
      for (const name of names)
        next.installs[name] = { scope: 'station', installedBy, installedAt };
      return { version: RECORD_VERSION, installs: { ...next.installs } };
    },
    { maxBytes: MAX_BYTES, label: 'plugin install attribution record' },
  );
}

/** Forget a removed plugin's entry, so a later install starts clean. */
export async function forgetPluginInstallAttribution(
  projectHomeDir: string,
  pluginName: string,
): Promise<void> {
  if (!isCanonicalPluginId(pluginName)) return;
  await mutateJsonFile<AttributionRecord>(
    recordPath(projectHomeDir),
    { version: RECORD_VERSION, installs: {} },
    (current) => {
      const next = normalize(current);
      delete next.installs[pluginName];
      return { version: RECORD_VERSION, installs: { ...next.installs } };
    },
    { maxBytes: MAX_BYTES, label: 'plugin install attribution record' },
  );
}

/**
 * A managed update the rollout applied on its own keeps the installation's
 * original installer; an installation that predates the record is attributed
 * to the rollout service. Never blank.
 */
export async function recordRolloutInstallAttribution(
  projectHomeDir: string,
  pluginName: string,
  now: Date = new Date(),
): Promise<void> {
  const previous = readPluginInstallAttributions(projectHomeDir)(pluginName);
  await recordPluginInstallAttribution(
    projectHomeDir,
    [pluginName],
    previous.installedBy ?? PLUGIN_ROLLOUT_SERVICE_PRINCIPAL_ID,
    now,
  );
}
