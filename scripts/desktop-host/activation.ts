// Runs under the desktop's install lock. Only the parent knows the home,
// stops the old process and accepts a trial after its startup proof.
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { writeJsonDurably } from '../../packages/shared/src/durable-json-file.js';
import {
  fsyncDirectorySync,
  fsyncFileSync,
  renamePathSyncRetrying,
} from '../../packages/shared/src/fs-windows-compat.js';
import { removeTree } from '../../packages/shared/src/installer/install.js';
import {
  acceptedReleasePath,
  compareStationReleaseVersions,
  readAcceptedRelease,
  recordAcceptedRelease,
} from '../../packages/shared/src/prebuilt-archive.js';
import {
  clearStationHomeRestoreMarker,
  markStationHomeRestoreFailed,
  readStationHomeRestoreMarker,
  writeStationHomeRestoreMarker,
} from '../../packages/shared/src/station-home-restore-record.js';
import { execFileSyncBounded } from '../lib/bounded-capture.mjs';
import { inspectInstalled } from './installer.js';

type Options = Parameters<typeof inspectInstalled>[0];
type Trial = {
  id: string;
  home: string;
  from: string;
  target: string;
  offer: string;
  phase: 'prepared' | 'trial' | 'committed' | 'restored';
};
const exists = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
const journal = (root: string) => join(root, 'trial.json');
const backup = (root: string, trial: Trial) =>
  join(root, `.backup-${trial.id}`);
function readTrial(root: string, home: string): Trial | undefined {
  const path = journal(root);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || info.nlink !== 1 || info.size > 16384)
    throw new Error('Invalid Station trial record.');
  const t = JSON.parse(readFileSync(path, 'utf8'));
  if (
    !t ||
    typeof t.id !== 'string' ||
    !/^[0-9a-f-]{36}$/.test(t.id) ||
    t.home !== home ||
    typeof t.offer !== 'string' ||
    !/^[a-f0-9]{64}$/.test(t.offer) ||
    typeof t.from !== 'string' ||
    typeof t.target !== 'string' ||
    compareStationReleaseVersions(t.target, t.from) !== 1 ||
    !['prepared', 'trial', 'committed', 'restored'].includes(t.phase)
  )
    throw new Error('Invalid Station trial or a different Station home.');
  return t;
}

// Use the previous verified release's own store registry and maintenance
// lease. The desktop must never guess which files belong to a newer home.
function updateHome(root: string, t: Trial, action: 'backup' | 'restore') {
  const dir = join(root, 'active', 'station');
  const result = execFileSyncBounded(
    join(
      dir,
      'runtime',
      process.platform === 'win32' ? 'node.exe' : 'bin/node',
    ),
    [
      join(dir, 'bin', 'station.mjs'),
      'service',
      'update-home',
      action,
      `--backup-dir=${backup(root, t)}`,
      `--base=${t.home}`,
    ],
    {
      cwd: dir,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30 * 60_000,
      maxBuffer: 65536,
    },
  );
  const report = JSON.parse(result);
  if (
    report?.ok !== true ||
    report.verb !== action ||
    (action === 'backup' && report.reused !== false)
  )
    throw new Error(`Station could not confirm the home ${action}.`);
}

function markerFor(root: string, t: Trial) {
  const dir = join(root, 'active', 'station');
  return {
    fromRelease: { root: dir, version: t.from },
    targetRelease: { root: dir, version: t.target },
    backupDir: backup(root, t),
  };
}

function readMarker(root: string, t: Trial) {
  const expected = markerFor(root, t);
  const read = readStationHomeRestoreMarker(t.home);
  if (read.kind === 'absent' && t.phase !== 'trial') return;
  if (
    read.kind !== 'present' ||
    read.marker.restoreFailed ||
    read.marker.backupDir !== expected.backupDir ||
    read.marker.fromRelease.version !== t.from ||
    read.marker.targetRelease.version !== t.target ||
    read.marker.fromRelease.root !== expected.fromRelease.root ||
    read.marker.targetRelease.root !== expected.targetRelease.root
  )
    throw new Error(
      'The home restore marker needs attention. Keep the Station backup.',
    );
  return read.marker;
}

function move(root: string, source: string, destination: string) {
  renamePathSyncRetrying(join(root, source), join(root, destination));
  fsyncDirectorySync(root);
}

async function begin(options: Options, home: string, offer: string) {
  const { root } = options;
  const active = await inspectInstalled(options, join(root, 'active'));
  const staged = await inspectInstalled(options, join(root, 'staged'));
  const from = active.payload.version,
    target = staged.payload.version;
  const mark = readAcceptedRelease(root, options.channel);
  if (
    mark.state !== 'recorded' ||
    mark.version !== from ||
    staged.offer !== offer ||
    compareStationReleaseVersions(target, from) !== 1
  )
    throw new Error('The staged host or accepted version changed.');
  if (readStationHomeRestoreMarker(home).kind !== 'absent')
    throw new Error('Another home restore is pending.');
  const t: Trial = {
    id: randomUUID(),
    home,
    from,
    target,
    offer,
    phase: 'prepared',
  };
  removeTree(join(root, 'previous'));
  updateHome(root, t, 'backup');
  writeJsonDurably(journal(root), t);
  writeStationHomeRestoreMarker(home, markerFor(root, t));
  move(root, 'active', 'previous');
  move(root, 'staged', 'active');
  writeJsonDurably(journal(root), { ...t, phase: 'trial' });
  return { state: 'trial', version: target, id: t.id };
}

async function rollback(options: Options, t: Trial) {
  const { root } = options;
  const marker = readMarker(root, t);
  const prior = exists(join(root, 'previous')) ? 'previous' : 'active';
  const old = await inspectInstalled(options, join(root, prior));
  if (old.payload.version !== t.from)
    throw new Error('The previous host does not match the backup.');
  if (prior === 'previous') {
    if (exists(join(root, 'active'))) move(root, 'active', `.failed-${t.id}`);
    move(root, 'previous', 'active');
  }
  if (t.phase === 'trial' && marker) {
    try {
      updateHome(root, t, 'restore');
    } catch (error) {
      markStationHomeRestoreFailed(
        t.home,
        marker,
        'Desktop restore failed. Keep the backup and repair the home.',
      );
      throw error;
    }
  }
  writeJsonDurably(journal(root), { ...t, phase: 'restored' });
}

function finish(options: Options, t: Trial) {
  const { root } = options;
  const committed = t.phase === 'committed';
  const marker = readMarker(root, t);
  if (committed) {
    recordAcceptedRelease(root, options.channel, t.target);
    fsyncFileSync(acceptedReleasePath(root));
    fsyncDirectorySync(root);
  }
  if (marker) {
    clearStationHomeRestoreMarker(t.home);
    fsyncDirectorySync(t.home);
  }
  const outcome = {
    state: committed ? 'committed' : 'rolled-back',
    current: committed ? t.target : t.from,
    version: t.target,
    offer: t.offer,
  };
  writeJsonDurably(join(root, 'last-update.json'), outcome);
  rmSync(journal(root));
  fsyncDirectorySync(root);
  // Cleanup cannot change an already durable decision.
  for (const path of [backup(root, t), join(root, `.failed-${t.id}`)]) {
    try {
      removeTree(path);
    } catch {
      /* Windows can still have a scanner in this tree. */
    }
  }
  return outcome;
}

export async function activateHost(
  options: Options,
  homeDir: string,
  request:
    | { action: 'begin'; offer: string }
    | { action: 'commit'; id: string }
    | { action: 'recover' },
) {
  if (!isAbsolute(homeDir))
    throw new Error('Expected an absolute Station home.');
  const home = realpathSync(homeDir);
  const { root } = options;
  const t = readTrial(root, home);
  if (request.action === 'begin') {
    if (t) throw new Error('A Station trial is pending.');
    return begin(options, home, request.offer);
  }
  if (!t) {
    if (request.action === 'recover') return { state: 'settled' };
    throw new Error('No Station trial to commit.');
  }
  if (request.action === 'commit' || t.phase === 'committed') {
    if (
      request.action === 'commit' &&
      (t.phase !== 'trial' || t.id !== request.id)
    )
      throw new Error('Stale Station trial confirmation.');
    readMarker(root, t);
    const active = await inspectInstalled(options, join(root, 'active'));
    if (active.offer !== t.offer || active.payload.version !== t.target)
      throw new Error('The running trial changed.');
    // Once committed, recovery can only finish accepting this version.
    t.phase = 'committed';
    writeJsonDurably(journal(root), t);
  } else if (t.phase !== 'restored') {
    await rollback(options, t);
    t.phase = 'restored';
  }
  return finish(options, t);
}
