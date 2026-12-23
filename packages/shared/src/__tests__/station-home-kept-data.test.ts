import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import {
  createStationHomeUpdateBackup,
  keepCurrentStationHomeData,
  keepRestoredStationHomeBackup,
  restoreStationHomeUpdateBackup,
  type StationHomeUpdateRestoreOptions,
  stationHomeStateFingerprint,
} from '../station-home-archive.js';
import {
  keptHomeDataDirectory,
  readKeptHomeDataRecord,
  StationHomeNewerDataError,
  writeKeptHomeDataRecord,
} from '../station-home-kept-data.js';
import { ensureStationHomeSchemaSync } from '../station-home-schema.js';

const makeTempDir = trackTempDirs();
let home = '';
let backupDir = '';
let keptDir = '';

const write = (path: string, text: string) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
};
const read = (...path: string[]) => readFileSync(join(home, ...path), 'utf8');
const restore = (options: Partial<StationHomeUpdateRestoreOptions> = {}) =>
  restoreStationHomeUpdateBackup({ homeDir: home, backupDir, ...options });
const fails = () => {
  throw new Error('the disk filled');
};

/** A home from before an update, then changed by the trial that failed. */
beforeEach(() => {
  const root = realpathSync(makeTempDir('station-kept-data-'));
  home = join(root, 'instances', 'stable');
  backupDir = join(root, 'backups', '0f8fad5b-d9cb-469f-a165-70867728950e');
  keptDir = keptHomeDataDirectory(home, backupDir);
  ensureStationHomeSchemaSync(home);
  write(join(home, 'projects', 'before', 'project.json'), '"before"');
  write(join(home, 'browser', 'sessions.json'), '"before"');
  write(join(home, 'browser', 'profiles', 'p1', 'cookies'), 'external');
  write(join(home, 'zz-store.bin'), 'z'.repeat(200_000));
  mkdirSync(join(root, 'backups'));
  createStationHomeUpdateBackup({ homeDir: home, backupDir });
  write(join(home, 'projects', 'before', 'project.json'), '"trial"');
  write(join(home, 'trial-only.json'), '"trial"');
  rmSync(join(home, 'zz-store.bin'));
});

describe('restoring the earlier data', () => {
  it('moves what the home held aside instead of deleting it', () => {
    const { replacedDir } = restore();
    expect(read('projects', 'before', 'project.json')).toBe('"before"');
    expect(existsSync(join(home, 'trial-only.json'))).toBe(false);
    expect(replacedDir).toBe(join(keptDir, 'replaced-1'));
    expect(
      readFileSync(join(replacedDir, 'projects/before/project.json'), 'utf8'),
    ).toBe('"trial"');
    expect(readFileSync(join(replacedDir, 'trial-only.json'), 'utf8')).toBe(
      '"trial"',
    );
    // The browser's own bytes never move.
    expect(read('browser', 'profiles', 'p1', 'cookies')).toBe('external');
    expect(existsSync(join(replacedDir, 'browser', 'profiles'))).toBe(false);
    expect(readKeptHomeDataRecord(keptDir)?.phase).toBe('replaced');
  });

  it('is not repeated, nor mistaken for later work, when only its note was lost', () => {
    const { replacedDir } = restore();
    expect(restore().replacedDir).toBe(replacedDir);
    expect(readdirSync(keptDir).sort()).toEqual(['record.json', 'replaced-1']);
    write(join(home, 'projects', 'mine', 'project.json'), '"mine"');
    expect(() => restore()).toThrow(StationHomeNewerDataError);
    expect(read('projects', 'mine', 'project.json')).toBe('"mine"');
  });

  it('accepts the copy an attempt kept before its caller could note it', () => {
    restore();
    // Across volumes the original stays after it was copied.
    cpSync(backupDir, join(keptDir, 'earlier'), { recursive: true });
    const earlier = keepRestoredStationHomeBackup(home, backupDir);
    expect(earlier).toBe(join(keptDir, 'earlier'));
    // The same for a person who then keeps the current data.
    expect(keepCurrentStationHomeData({ homeDir: home, backupDir })).toBe(
      earlier,
    );
    writeFileSync(join(earlier, 'station-home-backup.json'), '{}');
    expect(() => keepRestoredStationHomeBackup(home, backupDir)).toThrow(
      'already holds a different copy',
    );
  });

  it.skipIf(process.platform === 'win32')(
    'keeps the earlier copy beside what it replaced, however the backup is spelled',
    () => {
      const alias = join(home, '..', '..', 'alias');
      symlinkSync(join(backupDir, '..'), alias);
      renameSync(backupDir, join(backupDir, '..', 'by-hand'));
      const spelled = join(alias, 'by-hand');
      const { replacedDir } = restore({ backupDir: spelled });
      const earlier = keepRestoredStationHomeBackup(home, spelled);
      expect(join(earlier, '..')).toBe(join(replacedDir, '..'));
      expect(existsSync(join(earlier, 'home', 'zz-store.bin'))).toBe(true);
    },
  );

  it('leaves the home exactly as it was when the copy fails', () => {
    const before = stationHomeStateFingerprint(home);
    expect(() => restore({ afterRemove: fails })).toThrow('could not be');
    expect(stationHomeStateFingerprint(home)).toBe(before);
    expect(existsSync(backupDir)).toBe(true);
    restore();
    expect(read('projects', 'before', 'project.json')).toBe('"before"');
  });

  it.skipIf(process.platform === 'win32')(
    'loses nothing when moving the data aside fails partway',
    () => {
      const before = stationHomeStateFingerprint(home);
      // `browser` is descended into, and its file cannot be moved out.
      chmodSync(join(home, 'browser'), 0o500);
      try {
        expect(() => restore()).toThrow();
      } finally {
        chmodSync(join(home, 'browser'), 0o700);
      }
      expect(stationHomeStateFingerprint(home)).toBe(before);
      expect(read('trial-only.json')).toBe('"trial"');
    },
  );

  it('moves nothing when the earlier data would not fit', () => {
    const before = stationHomeStateFingerprint(home);
    expect(() =>
      restore({ statfs: () => ({ bavail: 1, bsize: 4096 }) }),
    ).toThrow('not enough free space for the earlier data');
    expect(stationHomeStateFingerprint(home)).toBe(before);
    expect(readdirSync(keptDir)).toEqual(['record.json']);
  });
});

describe('a home used since its update failed', () => {
  beforeEach(() => {
    expect(() => restore({ afterRemove: fails })).toThrow();
    write(join(home, 'projects', 'mine', 'project.json'), '"my afternoon"');
  });

  it('is never replaced automatically, then or later', () => {
    const before = stationHomeStateFingerprint(home);
    expect(() => restore()).toThrow(StationHomeNewerDataError);
    // Undoing the change does not make it safe again.
    rmSync(join(home, 'projects', 'mine'), { recursive: true });
    expect(() => restore()).toThrow(StationHomeNewerDataError);
    write(join(home, 'projects', 'mine', 'project.json'), '"my afternoon"');
    expect(existsSync(backupDir)).toBe(true);
    expect(before).not.toBe('');
  });

  it('is replaced when a person chooses to, and their work is kept', () => {
    const { replacedDir } = restore({ chosenByPerson: true });
    expect(existsSync(join(home, 'projects', 'mine'))).toBe(false);
    expect(
      readFileSync(join(replacedDir, 'projects/mine/project.json'), 'utf8'),
    ).toBe('"my afternoon"');
    expect(readKeptHomeDataRecord(keptDir)?.keepUntilRemoved).toBe(true);
  });
});

/** What a power loss leaves: the record and files of a step that never ended. */
describe('a restore that stopped partway', () => {
  function interruptWhileCopying(): string {
    const trial = stationHomeStateFingerprint(home);
    restore();
    const record = readKeptHomeDataRecord(keptDir);
    if (!record) throw new Error('no record');
    writeKeptHomeDataRecord(keptDir, { ...record, phase: 'copying' });
    truncateSync(join(home, 'zz-store.bin'), 70_000);
    rmSync(join(home, 'browser', 'sessions.json'));
    return trial;
  }

  it('is undone and finished by the next attempt', () => {
    interruptWhileCopying();
    const { replacedDir } = restore();
    expect(read('zz-store.bin')).toHaveLength(200_000);
    expect(read('browser', 'sessions.json')).toBe('"before"');
    expect(readFileSync(join(replacedDir, 'trial-only.json'), 'utf8')).toBe(
      '"trial"',
    );
  });

  it('is left alone when someone used the half-restored home', () => {
    interruptWhileCopying();
    write(join(home, 'projects', 'mine', 'project.json'), '"mine"');
    expect(() => restore()).toThrow(StationHomeNewerDataError);
    expect(read('projects', 'mine', 'project.json')).toBe('"mine"');
    expect(existsSync(join(keptDir, 'replaced-1', 'trial-only.json'))).toBe(
      true,
    );
    // Chosen anyway: both the trial's data and the later work are kept.
    const { replacedDir } = restore({ chosenByPerson: true });
    expect(replacedDir).toBe(join(keptDir, 'replaced-2'));
    expect(existsSync(join(replacedDir, 'projects', 'mine'))).toBe(true);
    expect(existsSync(join(keptDir, 'replaced-1', 'trial-only.json'))).toBe(
      true,
    );
  });

  it('puts back data that was only partly moved aside', () => {
    const trial = stationHomeStateFingerprint(home);
    expect(() => restore({ afterRemove: fails })).toThrow();
    const record = readKeptHomeDataRecord(keptDir);
    if (!record) throw new Error('no record');
    writeKeptHomeDataRecord(keptDir, { ...record, phase: 'moving' });
    mkdirSync(join(keptDir, record.replaced), { recursive: true });
    renameSync(
      join(home, 'projects'),
      join(keptDir, record.replaced, 'projects'),
    );
    expect(() => restore({ afterRemove: fails })).toThrow('could not be');
    expect(stationHomeStateFingerprint(home)).toBe(trial);
  });

  it('acts on nothing when its record cannot be read', () => {
    interruptWhileCopying();
    writeFileSync(join(keptDir, 'record.json'), '{"phase":');
    const before = stationHomeStateFingerprint(home);
    expect(() => restore({ chosenByPerson: true })).toThrow();
    expect(stationHomeStateFingerprint(home)).toBe(before);
  });
});
