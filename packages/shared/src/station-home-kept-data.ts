/**
 * The copies of a Station home that settling a failed update keeps.
 *
 * Putting the earlier data back moves what the home held here instead of
 * deleting it, and using the current data moves the earlier copy here. So
 * whichever a person or the service launcher picks, the other is still there.
 *
 * It sits BESIDE the home, `.<home name>.kept-data/<update id>/`:
 * - not inside it, where a Station that does not know the name would treat it
 *   as its own state and delete it in a restore;
 * - not in the install root, which an uninstall removes;
 * - on the home's volume, so moving data aside is a rename: it needs no free
 *   space and cannot stop halfway through a file.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { writeJsonDurably } from './durable-json-file.js';
import { fsyncDirectorySync } from './fs-windows-compat.js';
import { isObjectRecord } from './object-record.js';

const RECORD_FILE = 'record.json';
const UPDATE_ID = /^[0-9a-f-]{36}$/;
const REPLACED = /^replaced-[1-9][0-9]*$/;

const PHASES: readonly KeptHomeDataRecord['phase'][] = [
  'attempted',
  'moving',
  'copying',
  'replaced',
];

export interface KeptHomeDataRecord {
  schemaVersion: 'station.kept-home-data/v1';
  /**
   * `attempted`: the home is as it was before the restore that was tried.
   * `moving`: the home's data is being moved aside, or that stopped partway.
   *   What is still in the home is as much the person's as what was moved.
   * `copying`: all of it was moved; the earlier data is being copied in.
   * `replaced`: the earlier data is back, and `replaced` holds the other.
   */
  phase: 'attempted' | 'moving' | 'copying' | 'replaced';
  /** What the home held at the first attempt. */
  fingerprint: string;
  /** What it held once the earlier data was back; set with `replaced`. */
  restoredFingerprint?: string;
  /** The home was used after the first attempt; nothing automatic may act. */
  newerData: boolean;
  /** The directory the home's data was last moved to, or empty. */
  replaced: string;
  /** When the earlier copy was made. */
  earlierDataFrom: string;
  startedAt: string;
  /** Someone chose; only they remove what was kept. */
  keepUntilRemoved?: boolean;
}

/** The home changed since the update failed, so nothing was replaced. */
export class StationHomeNewerDataError extends Error {
  readonly code = 'STATION_HOME_NEWER_DATA';

  constructor(
    readonly homeDir: string,
    readonly backupDir: string,
  ) {
    super(
      `STATION_HOME_NEWER_DATA: ${homeDir} was used after its update failed, so the earlier data was not put back over it. Nothing was changed; the earlier copy is still at ${backupDir}`,
    );
    this.name = 'StationHomeNewerDataError';
  }
}

export function keptHomeDataRoot(homeDir: string): string {
  return join(dirname(homeDir), `.${basename(homeDir)}.kept-data`);
}

/** One update's kept data, named by its backup. */
export function keptHomeDataDirectory(
  homeDir: string,
  backupDir: string,
): string {
  const name = basename(backupDir);
  return join(
    keptHomeDataRoot(homeDir),
    UPDATE_ID.test(name)
      ? name
      : createHash('sha256').update(backupDir).digest('hex').slice(0, 32),
  );
}

/** Null when there is none. A record that cannot be read throws. */
export function readKeptHomeDataRecord(
  keptDir: string,
): KeptHomeDataRecord | null {
  const path = join(keptDir, RECORD_FILE);
  if (!existsSync(path)) return null;
  const record = keptHomeDataRecord(JSON.parse(readFileSync(path, 'utf8')));
  // Without it nothing says whether the home is whole, so nothing may act.
  if (!record)
    throw new Error(`${path} is not a kept-data record this Station can read`);
  return record;
}

function keptHomeDataRecord(value: unknown): KeptHomeDataRecord | null {
  if (
    !isObjectRecord(value) ||
    value.schemaVersion !== 'station.kept-home-data/v1' ||
    typeof value.fingerprint !== 'string' ||
    typeof value.newerData !== 'boolean' ||
    typeof value.replaced !== 'string' ||
    typeof value.earlierDataFrom !== 'string' ||
    typeof value.startedAt !== 'string'
  )
    return null;
  const phase = PHASES.find((known) => known === value.phase);
  if (
    !phase ||
    (value.replaced !== '' && !REPLACED.test(value.replaced)) ||
    (phase !== 'attempted' && value.replaced === '')
  )
    return null;
  return {
    schemaVersion: value.schemaVersion,
    phase,
    fingerprint: value.fingerprint,
    newerData: value.newerData,
    replaced: value.replaced,
    earlierDataFrom: value.earlierDataFrom,
    startedAt: value.startedAt,
    ...(typeof value.restoredFingerprint === 'string'
      ? { restoredFingerprint: value.restoredFingerprint }
      : {}),
    ...(value.keepUntilRemoved === true ? { keepUntilRemoved: true } : {}),
  };
}

export function writeKeptHomeDataRecord(
  keptDir: string,
  record: KeptHomeDataRecord,
): void {
  mkdirSync(keptDir, { recursive: true, mode: 0o700 });
  writeJsonDurably(join(keptDir, RECORD_FILE), record);
  fsyncDirectorySync(keptDir);
}

/** A name no earlier attempt used: what an attempt kept is never reused. */
export function nextReplacedDirectory(keptDir: string): string {
  const used = existsSync(keptDir)
    ? readdirSync(keptDir)
        .filter((name) => REPLACED.test(name))
        .map((name) => Number(name.slice('replaced-'.length)))
    : [];
  return `replaced-${Math.max(0, ...used) + 1}`;
}
