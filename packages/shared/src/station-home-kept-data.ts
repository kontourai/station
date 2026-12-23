/**
 * The copies of a Station home that settling a failed update keeps.
 *
 * Putting the earlier data back moves what the home held here instead of
 * deleting it, and using the current data moves the earlier copy here. So
 * whichever a person or the service launcher picks, the other is still there.
 * Nothing deletes them but a person who asks for it: they exist only after an
 * update failed, and any of them may turn out to be the one that is needed.
 *
 * They live in `<home>/service/kept-data/<update id>/`:
 * - `service/` is a `live` root in every version that has the launcher, so no
 *   update backup copies it and no restore, an older version's included,
 *   touches it;
 * - it is on the home's own volume, so moving data aside is a rename: it needs
 *   no free space and cannot stop halfway through a file;
 * - it goes where the home goes, so another home that takes this one's path
 *   can never be mistaken for the one the copies belong to.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { writeJsonDurably } from './durable-json-file.js';
import { fsyncDirectorySync } from './fs-windows-compat.js';
import { isObjectRecord } from './object-record.js';

const RECORD_FILE = 'record.json';
const UPDATE_ID = /^[0-9a-f-]{36}$/;
/** The home from before the update. */
export const KEPT_EARLIER_COPY = 'earlier';

const PHASES = ['attempted', 'moving', 'copying', 'replaced'] as const;

export interface KeptHomeDataRecord {
  schemaVersion: 'station.kept-home-data/v1';
  /**
   * `attempted`: the home is as it was before the restore that was tried.
   * `moving`: the person's data is partly in the home, partly in `replaced`.
   * `copying`: all of it is in `replaced`; the earlier data is being copied.
   * `replaced`: the earlier data is back.
   */
  phase: (typeof PHASES)[number];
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
  return join(homeDir, 'service', 'kept-data');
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

export function newKeptHomeDataRecord(
  fingerprint: string,
  earlierDataFrom: string,
): KeptHomeDataRecord {
  return {
    schemaVersion: 'station.kept-home-data/v1',
    phase: 'attempted',
    fingerprint,
    newerData: false,
    replaced: '',
    earlierDataFrom,
    startedAt: new Date().toISOString(),
  };
}

/** Null when there is none, `damaged` when nobody can say what it said. */
export function readKeptHomeDataRecord(
  keptDir: string,
): KeptHomeDataRecord | 'damaged' | null {
  const path = join(keptDir, RECORD_FILE);
  if (!existsSync(path)) return null;
  try {
    return parseRecord(readFileSync(path, 'utf8')) ?? 'damaged';
  } catch {
    return 'damaged';
  }
}

/**
 * Sets a damaged record aside and starts another. Whether a restore had
 * stopped partway is lost, so the home counts as used since: nothing
 * automatic acts on it, and what a person chooses moves nothing back.
 */
export function replaceDamagedRecord(
  keptDir: string,
  fingerprint: string,
  earlierDataFrom: string,
): KeptHomeDataRecord {
  const names = readdirSync(keptDir);
  let n = 1;
  while (names.includes(`record.damaged-${n}.json`)) n += 1;
  renameSync(
    join(keptDir, RECORD_FILE),
    join(keptDir, `record.damaged-${n}.json`),
  );
  const record: KeptHomeDataRecord = {
    ...newKeptHomeDataRecord(fingerprint, earlierDataFrom),
    newerData: true,
    replaced: names.filter((name) => /^replaced-\d+$/.test(name)).at(-1) ?? '',
  };
  writeKeptHomeDataRecord(keptDir, record);
  return record;
}

function parseRecord(text: string): KeptHomeDataRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !isObjectRecord(value) ||
    value.schemaVersion !== 'station.kept-home-data/v1' ||
    typeof value.newerData !== 'boolean'
  )
    return null;
  const field = (key: string) =>
    typeof value[key] === 'string' ? value[key] : null;
  const phase = PHASES.find((known) => known === value.phase);
  const fingerprint = field('fingerprint');
  const replaced = field('replaced');
  const earlierDataFrom = field('earlierDataFrom');
  const startedAt = field('startedAt');
  if (
    !phase ||
    fingerprint === null ||
    replaced === null ||
    earlierDataFrom === null ||
    startedAt === null
  )
    return null;
  // It is joined to a path, and a stopped restore is undone from it.
  const name = phase === 'attempted' ? /^(replaced-\d+)?$/ : /^replaced-\d+$/;
  if (!name.test(replaced)) return null;
  const restoredFingerprint = field('restoredFingerprint');
  return {
    schemaVersion: value.schemaVersion,
    phase,
    fingerprint,
    newerData: value.newerData,
    replaced,
    earlierDataFrom,
    startedAt,
    ...(restoredFingerprint === null ? {} : { restoredFingerprint }),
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

/** `<kind>-<n>` that no earlier attempt used: what one kept is never reused. */
export function nextKeptName(
  keptDir: string,
  kind: 'replaced' | 'damaged',
): string {
  const names = existsSync(keptDir) ? readdirSync(keptDir) : [];
  let next = 1;
  while (names.includes(`${kind}-${next}`)) next += 1;
  return `${kind}-${next}`;
}

/** In the install's `runtime`: backups that could not go to the home's disk. */
export function backupsKeptAsideRoot(installRoot: string): string {
  return join(installRoot, 'runtime', 'kept-update-backups');
}

// --- for a person ------------------------------------------------------------

/** One kept copy: `earlier`, `replaced-<n>` or `damaged-<n>`. */
export interface KeptHomeDataCopy {
  name: string;
  bytes: number;
  /** When its data was last changed, or for `earlier` when it was made. */
  from: string | null;
}

export interface KeptHomeData {
  id: string;
  path: string;
  bytes: number;
  copies: KeptHomeDataCopy[];
  /** A stopped restore needs them. */
  inUse: boolean;
}

function measure(path: string): { bytes: number; changed: number } {
  const stats = lstatSync(path);
  if (!stats.isDirectory() || stats.isSymbolicLink())
    return { bytes: stats.size, changed: stats.mtimeMs };
  let bytes = 0;
  let changed = 0;
  for (const name of readdirSync(path)) {
    const below = measure(join(path, name));
    bytes += below.bytes;
    changed = Math.max(changed, below.changed);
  }
  return { bytes, changed };
}

function keptData(root: string, id: string): KeptHomeData | null {
  const path = join(root, id);
  if (!lstatSync(path).isDirectory()) return null;
  // Not the record, a damaged one, or what a power cut left of writing one.
  const names = readdirSync(path).filter((name) => !name.startsWith('record.'));
  if (names.length === 0) return null;
  const found = readKeptHomeDataRecord(path);
  const record = found === 'damaged' ? null : found;
  const inUse = record?.phase === 'moving' || record?.phase === 'copying';
  const copies = names.sort().map((name): KeptHomeDataCopy => {
    const { bytes, changed } = measure(join(path, name));
    const made = name === KEPT_EARLIER_COPY ? record?.earlierDataFrom : '';
    return {
      name,
      bytes,
      from: made || (changed === 0 ? null : new Date(changed).toISOString()),
    };
  });
  return {
    id,
    path,
    bytes: copies.reduce((total, copy) => total + copy.bytes, 0),
    copies,
    inUse,
  };
}

export function listKeptHomeData(homeDir: string): KeptHomeData[] {
  const root = keptHomeDataRoot(homeDir);
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .sort()
    .flatMap((id) => keptData(root, id) ?? []);
}

/** Backups that stayed with the install (`setBackupAside`). */
export function listBackupsKeptAside(
  installRoot: string,
): { path: string; bytes: number }[] {
  const root = backupsKeptAsideRoot(installRoot);
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .sort()
    .map((name) => {
      const path = join(root, name);
      try {
        return { path, bytes: measure(path).bytes };
      } catch {
        // It may be here because it could not be read.
        return { path, bytes: 0 };
      }
    });
}

/**
 * Deletes one update's kept copies. The caller has shown them to the person
 * and has made sure that no update of this home is waiting for a decision.
 */
export function removeKeptHomeData(kept: KeptHomeData): void {
  if (kept.inUse)
    throw new Error(
      `nothing was deleted: ${kept.path} is needed to finish a restore`,
    );
  // The record goes last, so an interrupted deletion can be repeated.
  for (const { name } of kept.copies)
    rmSync(join(kept.path, name), { recursive: true, force: true });
  rmSync(kept.path, { recursive: true, force: true });
}
