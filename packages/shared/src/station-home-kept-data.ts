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
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { writeJsonDurably } from './durable-json-file.js';
import { fsyncDirectorySync } from './fs-windows-compat.js';
import { isObjectRecord } from './object-record.js';

const RECORD_FILE = 'record.json';
/** The home from before the update; `replaced-<n>` is what a restore moved. */
export const KEPT_EARLIER_COPY = 'earlier';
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
  /**
   * A Station has run well on the home since it was settled. Until then a
   * kept copy may be the only good one, and nothing may delete it.
   */
  provenAt?: string;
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
    ...(typeof value.provenAt === 'string' ? { provenAt: value.provenAt } : {}),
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

/** One update's kept copies, for a person to see and remove. */
export interface KeptHomeData {
  id: string;
  path: string;
  bytes: number;
  /** When the update was settled or first failed; null without a record. */
  since: string | null;
  /** Why nothing may delete it yet; null once a person may. */
  heldBy: 'unfinished-restore' | 'undecided' | 'unproven' | null;
}

function bytesBelow(path: string): number {
  const stats = lstatSync(path);
  if (!stats.isDirectory() || stats.isSymbolicLink()) return stats.size;
  return readdirSync(path).reduce(
    (total, name) => total + bytesBelow(join(path, name)),
    0,
  );
}

function keptDataHeldBy(
  record: KeptHomeDataRecord | null,
): KeptHomeData['heldBy'] {
  if (record?.phase === 'moving' || record?.phase === 'copying')
    return 'unfinished-restore';
  // Settled: the earlier data is back, or a person chose the current data.
  if (record?.phase !== 'replaced' && !record?.keepUntilRemoved)
    return 'undecided';
  return record.provenAt === undefined ? 'unproven' : null;
}

/** Said after "nothing was removed", and in place of how to remove it. */
export const KEPT_DATA_HELD_REASONS: Record<
  NonNullable<KeptHomeData['heldBy']>,
  string
> = {
  'unfinished-restore': 'it is needed to finish a restore',
  undecided:
    'it may be your only good copy; first choose which data Station uses',
  unproven:
    'it may be your only good copy; Station has to run for 10 minutes on the data you chose first',
};

export function listKeptHomeData(homeDir: string): KeptHomeData[] {
  const root = keptHomeDataRoot(homeDir);
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .sort()
    .flatMap((id) => {
      const path = join(root, id);
      const copies = lstatSync(path).isDirectory()
        ? readdirSync(path).filter((name) => name !== RECORD_FILE)
        : [];
      if (copies.length === 0) return [];
      let record: KeptHomeDataRecord | null = null;
      let heldBy: KeptHomeData['heldBy'];
      try {
        record = readKeptHomeDataRecord(path);
        heldBy = keptDataHeldBy(record);
      } catch {
        // Unknown is needed: nothing says what the copy is for.
        heldBy = 'unfinished-restore';
      }
      return [
        {
          id,
          path,
          bytes: copies.reduce(
            (total, name) => total + bytesBelow(join(path, name)),
            0,
          ),
          since: record?.startedAt ?? null,
          heldBy,
        },
      ];
    });
}

/** Deletes one update's kept copies. Only a person asks for this. */
export function removeKeptHomeData(homeDir: string, id: string): KeptHomeData {
  const kept = listKeptHomeData(homeDir).find((entry) => entry.id === id);
  if (!kept) throw new Error(`no kept data named ${id} beside ${homeDir}`);
  if (kept.heldBy)
    throw new Error(
      `nothing was removed from ${kept.path}: ${KEPT_DATA_HELD_REASONS[kept.heldBy]}`,
    );
  rmSync(kept.path, { recursive: true, force: true });
  return kept;
}

/**
 * Called once a Station has run well on a restored home. The earlier copy is
 * then only a second copy of what the home was restored to, so it goes. What
 * the restore set aside goes too when it held nothing but the failed update's
 * own writes: never a copy a person chose to leave, nor one from a home that
 * was used after its update failed.
 */
export async function pruneSettledKeptHomeData(
  homeDir: string,
): Promise<string[]> {
  const root = keptHomeDataRoot(homeDir);
  if (!existsSync(root)) return [];
  const removed: string[] = [];
  for (const id of readdirSync(root)) {
    const path = join(root, id);
    let record: KeptHomeDataRecord | null;
    try {
      record = readKeptHomeDataRecord(path);
    } catch {
      // Nothing says what this copy is for, so it stays.
      continue;
    }
    if (record === null) continue;
    const held = keptDataHeldBy(record);
    if (held === 'unfinished-restore' || held === 'undecided') continue;
    if (held === 'unproven')
      writeKeptHomeDataRecord(path, {
        ...record,
        provenAt: new Date().toISOString(),
      });
    if (record.phase !== 'replaced') continue;
    const onlyFailedUpdate = !record.newerData && !record.keepUntilRemoved;
    const target = onlyFailedUpdate ? path : join(path, KEPT_EARLIER_COPY);
    if (!existsSync(target)) continue;
    // A home can be many gigabytes; the server serves while this runs.
    await rm(target, { recursive: true, force: true });
    removed.push(target);
  }
  return removed;
}
