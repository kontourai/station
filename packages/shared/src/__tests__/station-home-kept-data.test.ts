import { execFileSync } from 'node:child_process';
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
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { createStationHomeUpdateBackup } from '../station-home-archive.js';
import {
  keptHomeDataDirectory,
  listKeptHomeData,
  readKeptHomeDataRecord,
  removeKeptHomeData,
  StationHomeNewerDataError,
  writeKeptHomeDataRecord,
} from '../station-home-kept-data.js';
import { ensureStationHomeSchemaSync } from '../station-home-schema.js';
import { describeStationHomeUpdateChoices } from '../station-home-update-copy.js';
import { readStationHomeUpdateHold } from '../station-home-update-hold.js';
import {
  inspectStationHomeUpdateCopies,
  keepCurrentStationHomeData,
  keepEarlierStationHomeData,
  keepRestoredBackup,
  restoreStationHomeUpdateBackup,
  type StationHomeUpdateRestoreOptions,
  stationHomeStateFingerprint,
} from '../station-home-update-restore.js';
import {
  readStationHomeUpdateChoices,
  settleStationHomeUpdate,
} from '../station-home-update-settle.js';
import { windowsPowerShellProgram } from '../windows-system-utility.mjs';

/** The backup on another volume than the home, with `free` bytes there. */
const otherVolume = vi.hoisted(() => ({ backup: '', free: Infinity }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      const { backup } = otherVolume;
      if (backup && dirname(from) === dirname(backup) && to.startsWith(home))
        throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
      fs.renameSync(from, to);
    },
    statfsSync: (path: string) =>
      otherVolume.free === Infinity
        ? fs.statfsSync(path)
        : { bavail: otherVolume.free, bsize: 1 },
  };
});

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
/** The record, which has to be there and readable. */
const readRecord = () => {
  const record = readKeptHomeDataRecord(keptDir);
  if (!record || record === 'damaged') throw new Error('no record');
  return record;
};
const fails = () => {
  throw new Error('the disk filled');
};

/** A home from before an update, then changed by the trial that failed. */
beforeEach(() => {
  otherVolume.backup = '';
  otherVolume.free = Infinity;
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

const asUser = it.skipIf(
  process.platform === 'win32' || process.getuid?.() === 0,
);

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
    expect(readRecord().phase).toBe('replaced');
  });

  it('is not repeated, nor mistaken for later work, when only its note was lost', () => {
    const { replacedDir } = restore();
    expect(restore().replacedDir).toBe(replacedDir);
    expect(readdirSync(keptDir).sort()).toEqual(['record.json', 'replaced-1']);
    write(join(home, 'projects', 'mine', 'project.json'), '"mine"');
    expect(() => restore()).toThrow(StationHomeNewerDataError);
    expect(read('projects', 'mine', 'project.json')).toBe('"mine"');
  });

  it('keeps work from before the first attempt, and only a person deletes it', () => {
    // Nothing had been tried yet, so nothing tells this work from the trial's.
    write(join(home, 'projects', 'mine', 'project.json'), '"my afternoon"');
    const { replacedDir } = restore();
    keepRestoredBackup(home, backupDir);
    expect(
      readFileSync(join(replacedDir, 'projects/mine/project.json'), 'utf8'),
    ).toBe('"my afternoon"');
    const [kept] = listKeptHomeData(home);
    expect(kept?.copies.map(({ name }) => name)).toEqual([
      'earlier',
      'replaced-1',
    ]);
    if (kept) removeKeptHomeData(kept);
    expect(listKeptHomeData(home)).toEqual([]);
  });

  it('keeps the copies with their home when another one takes its path', () => {
    keepCurrentStationHomeData({ homeDir: home, backupDir });
    renameSync(home, `${home}-moved`);
    ensureStationHomeSchemaSync(home);
    expect(listKeptHomeData(home)).toEqual([]);
    const [kept] = listKeptHomeData(`${home}-moved`);
    expect(kept?.copies.map(({ name }) => name)).toEqual(['earlier']);
  });

  it.skipIf(process.platform === 'win32')(
    'keeps the earlier copy beside what it replaced, however the backup is spelled',
    () => {
      const alias = join(home, '..', '..', 'alias');
      symlinkSync(join(backupDir, '..'), alias);
      renameSync(backupDir, join(backupDir, '..', 'by-hand'));
      const spelled = join(alias, 'by-hand');
      const { replacedDir } = restore({ backupDir: spelled });
      const earlier = keepEarlierStationHomeData(home, spelled);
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

  asUser(
    'needs nothing outside the home, which may be a volume of its own',
    () => {
      const parent = join(home, '..');
      chmodSync(parent, 0o500);
      try {
        restore();
        keepRestoredBackup(home, backupDir);
      } finally {
        chmodSync(parent, 0o700);
      }
      expect(read('projects', 'before', 'project.json')).toBe('"before"');
      expect(readdirSync(keptDir)).toContain('earlier');
    },
  );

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

  it('says how much to free before either choice, when the disk is too full', () => {
    expect(
      inspectStationHomeUpdateCopies(home, backupDir).missingBytes,
    ).toEqual({ earlier: 0, current: 0 });
    otherVolume.free = 1_000;
    const { missingBytes } = inspectStationHomeUpdateCopies(home, backupDir);
    // The data and a margin; the earlier copy is only renamed on one disk.
    expect(missingBytes.earlier).toBeGreaterThan(200_000);
    expect(missingBytes.current).toBe(0);
    const choices = readStationHomeUpdateChoices(
      {
        homeDir: home,
        backupDir,
        instance: 's',
        installRoot: '/i',
        updateId: 'u',
        state: 'needs-operator',
      },
      'this-station',
    );
    expect(choices.problems).toEqual({ earlier: 'no-room' });
    expect(
      describeStationHomeUpdateChoices(choices).choices.earlier.problem,
    ).toMatch(/Free at least \d+\.\d MB, then try again$/);
  });

  it('needs no room and says what is where, once the earlier data is back', () => {
    restore();
    otherVolume.free = 1_000;
    const choices = readStationHomeUpdateChoices(
      {
        homeDir: home,
        backupDir,
        instance: 's',
        installRoot: '/i',
        updateId: 'u',
        state: 'needs-operator',
      },
      'this-station',
    );
    expect(choices.problems).toEqual({});
    const text = describeStationHomeUpdateChoices(choices);
    expect(text.summary).toContain('Your earlier data is already back');
    expect(text.choices.current.details.join(' ')).toContain(
      'Anything added since the update is only in the folder with the kept copies.',
    );
    // Used since, it is the current data again, and restoring needs room.
    write(join(home, 'mine.json'), '"mine"');
    const { current, missingBytes } = inspectStationHomeUpdateCopies(
      home,
      backupDir,
    );
    expect(current.isEarlierData).toBe(false);
    expect(missingBytes.earlier).toBeGreaterThan(0);
  });

  it('can be repeated when what ran it stopped before noting the result', () => {
    const { wholeBackup } = restore();
    // Everything in it is in the home, so whoever made the backup drops it.
    expect(wholeBackup).toBe(true);
    expect(existsSync(backupDir)).toBe(true);
    expect(restore().replacedDir).toBe(join(keptDir, 'replaced-1'));
    expect(readdirSync(keptDir).sort()).toEqual(['record.json', 'replaced-1']);
  });

  it('moves nothing when the earlier data would not fit', () => {
    const before = stationHomeStateFingerprint(home);
    expect(() =>
      restore({ statfs: () => ({ bavail: 1, bsize: 4096 }) }),
    ).toThrow(
      /not enough free space for the earlier data.*: free at least \d+(\.\d)? [KMG]B on the disk/,
    );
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
    expect(() => restore()).toThrow(StationHomeNewerDataError);
    // Undoing the change does not make it safe again.
    rmSync(join(home, 'projects', 'mine'), { recursive: true });
    expect(() => restore()).toThrow(StationHomeNewerDataError);
    expect(existsSync(backupDir)).toBe(true);
  });

  it('is replaced when a person chooses to, and their work is kept', () => {
    const { replacedDir } = restore({ chosenByPerson: true });
    expect(existsSync(join(home, 'projects', 'mine'))).toBe(false);
    expect(
      readFileSync(join(replacedDir, 'projects/mine/project.json'), 'utf8'),
    ).toBe('"my afternoon"');
  });
});

/** What a power loss leaves: the record and files of a step that never ended. */
describe('a restore that stopped partway', () => {
  function interruptWhileCopying(): string {
    const trial = stationHomeStateFingerprint(home);
    restore();
    const record = readRecord();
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
    // The choice says that part of the data is only with the kept copies.
    expect(
      inspectStationHomeUpdateCopies(home, backupDir).current.partlyKeptAside,
    ).toBe(true);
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
    const record = readRecord();
    writeKeptHomeDataRecord(keptDir, { ...record, phase: 'moving' });
    mkdirSync(join(keptDir, record.replaced), { recursive: true });
    renameSync(
      join(home, 'projects'),
      join(keptDir, record.replaced, 'projects'),
    );
    expect(() => restore({ afterRemove: fails })).toThrow('could not be');
    expect(stationHomeStateFingerprint(home)).toBe(trial);
  });

  it('never puts moved data back over what the home has since', () => {
    interruptWhileCopying();
    const record = readRecord();
    // It stopped while moving: this had been moved out, and is there again.
    writeKeptHomeDataRecord(keptDir, { ...record, phase: 'moving' });
    write(join(home, 'trial-only.json'), '"mine"');
    expect(() => restore()).toThrow(StationHomeNewerDataError);
    expect(read('trial-only.json')).toBe('"mine"');
    expect(
      readFileSync(join(keptDir, 'replaced-1', 'trial-only.json'), 'utf8'),
    ).toBe('"trial"');
  });

  asUser('may be interrupted again while it is undone', () => {
    const trial = interruptWhileCopying();
    // The copies are gone and part of the data is back when this one stops.
    const stuck = join(keptDir, 'replaced-1', 'browser');
    chmodSync(stuck, 0o500);
    try {
      expect(() => restore()).toThrow();
    } finally {
      chmodSync(stuck, 0o700);
    }
    expect(readRecord().phase).toBe('moving');
    keepCurrentStationHomeData({ homeDir: home, backupDir });
    expect(stationHomeStateFingerprint(home)).toBe(trial);
  });

  it('still offers the current data, which undoing it brings back', () => {
    interruptWhileCopying();
    const { homeSchemaVersion } = inspectStationHomeUpdateCopies(
      home,
      backupDir,
    ).current;
    rmSync(join(home, '.station-home-schema.json'));
    const { current } = inspectStationHomeUpdateCopies(home, backupDir);
    expect(homeSchemaVersion).not.toBeNull();
    expect(current.homeSchemaVersion).toBe(homeSchemaVersion);
    keepCurrentStationHomeData({ homeDir: home, backupDir });
    expect(read('trial-only.json')).toBe('"trial"');
  });

  it('lets a person choose when its record cannot be read', () => {
    interruptWhileCopying();
    writeFileSync(join(keptDir, 'record.json'), '{"phase":');
    const before = stationHomeStateFingerprint(home);
    // Showing the choices works, changes nothing, and says where the rest is.
    expect(
      inspectStationHomeUpdateCopies(home, backupDir).current.partlyKeptAside,
    ).toBe(true);
    // Nothing automatic acts on a home nobody can tell the state of.
    expect(() => restore()).toThrow(StationHomeNewerDataError);
    expect(stationHomeStateFingerprint(home)).toBe(before);
    const { replacedDir } = restore({ chosenByPerson: true });
    expect(read('zz-store.bin')).toHaveLength(200_000);
    expect(replacedDir).toBe(join(keptDir, 'replaced-2'));
    expect(existsSync(join(keptDir, 'replaced-1', 'trial-only.json'))).toBe(
      true,
    );
    expect(existsSync(join(keptDir, 'record.damaged-1.json'))).toBe(true);
    const [kept] = listKeptHomeData(home);
    expect(kept?.copies.map(({ name }) => name)).toEqual([
      'replaced-1',
      'replaced-2',
    ]);
  });

  it('lets a person keep the current data when its record cannot be read', () => {
    writeKeptHomeDataRecord(keptDir, {
      schemaVersion: 'station.kept-home-data/v1',
      phase: 'attempted',
      fingerprint: '',
      newerData: false,
      replaced: '',
      earlierDataFrom: '',
      startedAt: '',
    });
    writeFileSync(join(keptDir, 'record.json'), '');
    keepCurrentStationHomeData({ homeDir: home, backupDir });
    expect(read('trial-only.json')).toBe('"trial"');
    expect(existsSync(join(keptDir, 'earlier'))).toBe(true);
  });

  it("is not stopped by Station's own leftover file", () => {
    expect(() => restore({ afterRemove: fails })).toThrow();
    // A power cut while the recovery record was being published.
    write(
      join(
        home,
        'station-home-recovery.json.7c9e6679-7425-40de-944b-e07fc1f90ae7.tmp',
      ),
      '{',
    );
    restore();
    expect(read('projects', 'before', 'project.json')).toBe('"before"');
  });
});

describe('the earlier copy', () => {
  const earlier = () => join(keptDir, 'earlier');
  const stored = () => readFileSync(join(earlier(), 'home', 'zz-store.bin'));

  it('is only believed kept when every byte of it is there', () => {
    // Across volumes the original stays after it was copied, so an attempt
    // whose note was lost finds both.
    cpSync(backupDir, earlier(), { recursive: true });
    expect(keepEarlierStationHomeData(home, backupDir)).toBe(earlier());
    expect(existsSync(backupDir)).toBe(true);
    // The same size and the same list, and still not the data.
    writeFileSync(join(earlier(), 'home', 'zz-store.bin'), 'x'.repeat(200_000));
    keepEarlierStationHomeData(home, backupDir);
    expect(stored().equals(Buffer.alloc(200_000, 'z'))).toBe(true);
    expect(readdirSync(keptDir).sort()).toEqual(['damaged-1', 'earlier']);
  });

  it('is copied whole from another volume', () => {
    otherVolume.backup = backupDir;
    keepCurrentStationHomeData({ homeDir: home, backupDir });
    expect(stored()).toHaveLength(200_000);
    expect(existsSync(backupDir)).toBe(true);
    expect(readdirSync(keptDir).sort()).toEqual(['earlier', 'record.json']);
  });

  it('leaves no partial copy behind when it does not fit', () => {
    otherVolume.backup = backupDir;
    otherVolume.free = 1_000;
    expect(() => keepEarlierStationHomeData(home, backupDir)).toThrow(
      'not enough free space for a copy of the earlier data',
    );
    expect(readdirSync(keptDir)).toEqual([]);
    expect(existsSync(backupDir)).toBe(true);
  });

  it('is kept as it is when it is damaged, also from another volume', () => {
    otherVolume.backup = backupDir;
    rmSync(join(backupDir, 'home', 'projects'), { recursive: true });
    const kept = keepCurrentStationHomeData({ homeDir: home, backupDir });
    expect(kept).toBe(join(keptDir, 'damaged-1'));
    expect(existsSync(join(kept, 'home', 'zz-store.bin'))).toBe(true);
    expect(read('trial-only.json')).toBe('"trial"');
  });

  asUser('leaves a damaged one that cannot be read on its own volume', () => {
    otherVolume.backup = backupDir;
    chmodSync(join(backupDir, 'home', 'zz-store.bin'), 0o000);
    const kept = keepCurrentStationHomeData({ homeDir: home, backupDir });
    expect(existsSync(join(kept, 'home', 'zz-store.bin'))).toBe(true);
    expect(readdirSync(keptDir)).toEqual(['record.json']);
    // Out of the folder that an older launcher clears.
    expect(dirname(kept)).not.toBe(dirname(backupDir));
    expect(existsSync(backupDir)).toBe(false);
  });

  it.each([
    ['damaged', Infinity],
    ['whole, but too large for the disk', 1_000],
  ])(
    'another backup on another volume never blocks a choice (%s)',
    (what, free) => {
      const installRoot = join(home, '..', '..', 'install');
      const backups = join(installRoot, 'runtime', 'update-backups');
      const other = join(backups, '7c9e6679-7425-40de-944b-e07fc1f90ae7');
      const own = join(backups, '0f8fad5b-d9cb-469f-a165-70867728950e');
      mkdirSync(backups, { recursive: true });
      if (what === 'damaged') mkdirSync(other);
      else cpSync(backupDir, other, { recursive: true });
      renameSync(backupDir, own);
      write(
        join(home, 'service', 's.json'),
        JSON.stringify({ platform: process.platform, installRoot }),
      );
      const state = join(installRoot, 'runtime', 'service-state.json');
      write(
        state,
        JSON.stringify({
          protocol: 1,
          activeVersion: '1.0.0',
          update: {
            id: '0f8fad5b-d9cb-469f-a165-70867728950e',
            status: 'needs-operator',
            fromVersion: '1.0.0',
            targetVersion: '1.1.0',
            attempts: 1,
          },
        }),
      );
      const hold = readStationHomeUpdateHold(home);
      if (!hold) throw new Error('the home is not held');
      // The update's own is damaged too: only the current data can be used.
      rmSync(join(own, 'home', 'projects'), { recursive: true });
      otherVolume.backup = own;
      otherVolume.free = free;
      const said = vi.spyOn(console, 'error').mockReturnValue(undefined);
      settleStationHomeUpdate(hold, 'current');
      said.mockRestore();
      expect(readStationHomeUpdateHold(home)).toBeNull();
      expect(JSON.parse(readFileSync(state, 'utf8')).update.reason).toBe(
        'current-data-chosen',
      );
      expect(readdirSync(backups)).toEqual([]);
      if (what !== 'damaged')
        expect(
          existsSync(
            join(
              installRoot,
              'runtime/kept-update-backups/7c9e6679-7425-40de-944b-e07fc1f90ae7/home/zz-store.bin',
            ),
          ),
        ).toBe(true);
    },
  );

  it('does not fail a finished restore when a second copy does not fit', () => {
    restore();
    otherVolume.backup = backupDir;
    otherVolume.free = 1_000;
    const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    keepRestoredBackup(home, backupDir);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
    expect(existsSync(backupDir)).toBe(true);
  });
});

describe('deleting kept copies', () => {
  it('refuses while a stopped restore needs them', () => {
    restore();
    const record = readRecord();
    writeKeptHomeDataRecord(keptDir, { ...record, phase: 'copying' });
    const [kept] = listKeptHomeData(home);
    expect(kept?.inUse).toBe(true);
    if (kept) expect(() => removeKeptHomeData(kept)).toThrow('is needed');
    expect(existsSync(join(keptDir, 'replaced-1'))).toBe(true);
  });

  it.runIf(process.platform === 'win32')(
    'gives no account more access than the home does',
    () => {
      keepCurrentStationHomeData({ homeDir: home, backupDir });
      const access = (path: string) =>
        execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            windowsPowerShellProgram(
              `(Get-Acl -LiteralPath '${path}').Access | ForEach-Object { "$($_.IdentityReference)|$($_.AccessControlType)|$($_.FileSystemRights)" }`,
            ),
          ],
          { encoding: 'utf8', windowsHide: true },
        )
          .split(/\r?\n/)
          .filter(Boolean);
      const allowed = access(home);
      expect(allowed.length).toBeGreaterThan(0);
      for (const path of [
        keptDir,
        join(keptDir, 'earlier'),
        join(keptDir, 'earlier', 'home', 'zz-store.bin'),
      ])
        for (const rule of access(path)) expect(allowed).toContain(rule);
    },
    60_000,
  );

  it.skipIf(process.platform === 'win32')('is only for their owner', () => {
    restore();
    const mode = (path: string) => statSync(path).mode & 0o777;
    expect(mode(keptDir)).toBe(0o700);
    expect(mode(join(keptDir, 'replaced-1'))).toBe(0o700);
  });
});
