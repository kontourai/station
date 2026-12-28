// The desktop installer writes this record without embedding the host’s
// database and restore code. Keep the format and exclusive write shared.
import { randomUUID } from 'node:crypto';
import {
  linkSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fsyncDirectorySync, fsyncFileSync } from './fs-windows-compat.js';
import { createPrivateDirectorySync } from './station-home-folder.js';

export const STATION_HOME_RESTORE_MARKER = 'update-restore.json';
const MARKER_SCHEMA = 1;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;

/**
 * Which release a process is: its version and the real path of the release
 * root it runs from (an archive's version directory, a checkout's root).
 * Both must match for two identities to be one release.
 */
export interface StationReleaseIdentity {
  version: string;
  root: string;
}

export interface StationHomeRestoreMarker {
  schemaVersion: typeof MARKER_SCHEMA;
  /** The release the apply left; a boot of it means a rollback. */
  fromRelease: StationReleaseIdentity;
  /** The release the apply handed off to. */
  targetRelease: StationReleaseIdentity;
  /** The home backup taken before the handoff (absolute, outside the home). */
  backupDir: string;
  createdAt: string;
  /**
   * A boot's restore from `backupDir` failed (round 2 item 3): later boots
   * refuse rather than try again, so a service manager restarting a failed
   * boot never runs a restore beside the operator's.
   */
  restoreFailed?: { at: string; error: string };
}

export type StationHomeRestoreMarkerRead =
  | { kind: 'absent' }
  | { kind: 'invalid'; reason: string }
  | { kind: 'present'; marker: StationHomeRestoreMarker };

export type StationHomeRestoreDecision =
  | { action: 'none' }
  | { action: 'restore'; marker: StationHomeRestoreMarker }
  | { action: 'await-commit'; marker: StationHomeRestoreMarker }
  | {
      action: 'refuse';
      reason: string;
      /** The marker, when it could be read: its backup is the way back. */
      marker?: StationHomeRestoreMarker;
    };

export function stationHomeRestoreMarkerPath(homeDir: string): string {
  return join(homeDir, STATION_HOME_RESTORE_MARKER);
}

function isIdentity(value: unknown): value is StationReleaseIdentity {
  if (!value || typeof value !== 'object') return false;
  const { version, root } = value as Record<string, unknown>;
  return (
    typeof version === 'string' &&
    VERSION.test(version) &&
    typeof root === 'string' &&
    isAbsolute(root)
  );
}

export function parseStationHomeRestoreMarker(
  text: string,
): StationHomeRestoreMarker | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const marker = value as Record<string, unknown>;
  if (
    marker.schemaVersion !== MARKER_SCHEMA ||
    !isIdentity(marker.fromRelease) ||
    !isIdentity(marker.targetRelease) ||
    typeof marker.backupDir !== 'string' ||
    !isAbsolute(marker.backupDir) ||
    typeof marker.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(marker.createdAt))
  )
    return null;
  const failed = marker.restoreFailed as Record<string, unknown> | undefined;
  if (
    failed !== undefined &&
    (!failed ||
      typeof failed !== 'object' ||
      typeof failed.at !== 'string' ||
      typeof failed.error !== 'string')
  )
    return null;
  return {
    schemaVersion: MARKER_SCHEMA,
    fromRelease: {
      version: marker.fromRelease.version,
      root: marker.fromRelease.root,
    },
    targetRelease: {
      version: marker.targetRelease.version,
      root: marker.targetRelease.root,
    },
    backupDir: marker.backupDir,
    createdAt: marker.createdAt,
    ...(failed
      ? {
          restoreFailed: {
            at: failed.at as string,
            error: failed.error as string,
          },
        }
      : {}),
  };
}

/** Thrown when a marker is already present: an earlier handoff is unresolved. */
export class StationHomeRestoreMarkerExistsError extends Error {
  constructor(path: string) {
    super(
      `${path} already records an unfinished update handoff; resolve it before applying another`,
    );
    this.name = 'StationHomeRestoreMarkerExistsError';
  }
}

/**
 * Records a handoff, durably and exclusively: the marker appears complete or
 * not at all, and an existing marker (an unresolved earlier handoff) is
 * never replaced. Call it after the backup is complete, before the handoff.
 */
export function writeStationHomeRestoreMarker(
  homeDir: string,
  input: Omit<StationHomeRestoreMarker, 'schemaVersion' | 'createdAt'> & {
    createdAt?: string;
  },
): StationHomeRestoreMarker {
  const marker: StationHomeRestoreMarker = {
    schemaVersion: MARKER_SCHEMA,
    fromRelease: input.fromRelease,
    targetRelease: input.targetRelease,
    backupDir: input.backupDir,
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
  const text = `${JSON.stringify(marker, null, 2)}\n`;
  if (!parseStationHomeRestoreMarker(text))
    throw new Error('Not a valid Station home restore marker');
  createPrivateDirectorySync(homeDir);
  const path = stationHomeRestoreMarkerPath(homeDir);
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, text, { mode: 0o600, flag: 'wx' });
  try {
    fsyncFileSync(temp);
    linkSync(temp, path);
    fsyncDirectorySync(homeDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new StationHomeRestoreMarkerExistsError(path);
    throw error;
  } finally {
    rmSync(temp, { force: true });
  }
  return marker;
}

export function readStationHomeRestoreMarker(
  homeDir: string,
): StationHomeRestoreMarkerRead {
  let text: string;
  try {
    text = readFileSync(stationHomeRestoreMarkerPath(homeDir), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { kind: 'absent' };
    return {
      kind: 'invalid',
      reason: `cannot be read (${(error as Error).message})`,
    };
  }
  const marker = parseStationHomeRestoreMarker(text);
  return marker
    ? { kind: 'present', marker }
    : { kind: 'invalid', reason: 'is not a restore marker this Station reads' };
}

/**
 * Records on the marker that a boot's restore failed, replacing it in place
 * (the marker exists: this is no new handoff).
 */
export function markStationHomeRestoreFailed(
  homeDir: string,
  marker: StationHomeRestoreMarker,
  error: string,
): void {
  const path = stationHomeRestoreMarkerPath(homeDir);
  // Only onto the marker that failed (round 3 item 6): an operator who
  // removed it, or a new handoff's marker, is not overwritten.
  const current = readStationHomeRestoreMarker(homeDir);
  if (
    current.kind !== 'present' ||
    current.marker.createdAt !== marker.createdAt
  )
    return;
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(
    temp,
    `${JSON.stringify(
      { ...marker, restoreFailed: { at: new Date().toISOString(), error } },
      null,
      2,
    )}\n`,
    { mode: 0o600, flag: 'wx' },
  );
  try {
    renameSync(temp, path);
  } catch (caught) {
    rmSync(temp, { force: true });
    throw caught;
  }
}

/** Removes the marker: the handoff it records is resolved. */
export function clearStationHomeRestoreMarker(homeDir: string): void {
  rmSync(stationHomeRestoreMarkerPath(homeDir), { force: true });
}
