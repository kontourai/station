import {
  cpSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from '../../../../scripts/__tests__/helpers/test-process.js';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import {
  assertStationHomeUpdateSettled,
  describeStationHomeUpdateHold,
  readStationHomeUpdateHold,
  STATION_HOME_UPDATE_UNFINISHED,
  type StationHomeUpdateHold,
  startedByHoldingLauncher,
  stationHomeUpdateRecoverCommand,
} from '../station-home-update-hold.js';

const { cases } = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      'fixtures',
      'station-home-update-hold-cases.json',
    ),
    'utf8',
  ),
) as {
  cases: {
    name: string;
    state: string | null;
    backups: string[];
    held: string | null;
  }[];
};
const makeTempDir = trackTempDirs();
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
let root = '';
let home = '';
let installRoot = '';
let backupDir = '';

/** The record a launcher installed before this check existed leaves behind. */
const NEEDS_OPERATOR = {
  id: ID,
  fromVersion: '1.0.0',
  targetVersion: '1.1.0',
  requestId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  status: 'needs-operator',
  reason: 'prepared-timeout',
  attempts: 1,
  restoreAttempts: 3,
  finishedAt: '2026-12-23T04:44:59.275Z',
};

function writeState(update: object | undefined): void {
  writeFileSync(
    join(installRoot, 'runtime', 'service-state.json'),
    `${JSON.stringify({ protocol: 1, activeVersion: '1.0.0', ...(update ? { update } : {}) }, null, 2)}\n`,
  );
}

function writeManifest(overrides: object = {}): void {
  writeFileSync(
    join(home, 'service', 'stable.json'),
    JSON.stringify({
      platform: process.platform,
      instanceId: 'stable',
      unitPath: '/unused',
      kind: 'archive',
      baseDir: home,
      installRoot,
      ...overrides,
    }),
  );
}

beforeEach(() => {
  root = realpathSync(makeTempDir('station-update-hold-'));
  home = join(root, 'instances', 'stable');
  installRoot = join(root, 'installs', 'stable');
  backupDir = join(installRoot, 'runtime', 'update-backups', ID);
  mkdirSync(join(home, 'service'), { recursive: true });
  mkdirSync(backupDir, { recursive: true });
  writeManifest();
  writeState(NEEDS_OPERATOR);
});

describe('readStationHomeUpdateHold', () => {
  it("holds a home whose launcher's restore needs a person", () => {
    expect(readStationHomeUpdateHold(home)).toEqual({
      homeDir: home,
      instance: 'stable',
      installRoot,
      updateId: ID,
      backupDir,
      fromVersion: '1.0.0',
      targetVersion: '1.1.0',
      state: 'needs-operator',
    });
  });

  it('holds from the first failed restore, before the launcher gives up', () => {
    writeState({
      ...NEEDS_OPERATOR,
      status: 'pending',
      phase: 'restoring',
      restoreAttempts: 1,
    });
    expect(readStationHomeUpdateHold(home)?.state).toBe('pending');
  });

  it.each(['committed', 'rolled-back', 'failed'])(
    'does not hold a %s update whose backup is not swept yet',
    (status) => {
      writeState({ ...NEEDS_OPERATOR, status });
      expect(readStationHomeUpdateHold(home)).toBeNull();
    },
  );

  it('does not hold when no earlier copy is left to put back', () => {
    rmSync(backupDir, { recursive: true });
    expect(readStationHomeUpdateHold(home)).toBeNull();
  });

  it('holds a damaged record only while an earlier copy is there', () => {
    const state = join(installRoot, 'runtime', 'service-state.json');
    writeFileSync(state, '{"protocol":1,"activeVer');
    expect(readStationHomeUpdateHold(home)).toMatchObject({
      state: 'unreadable',
      backupDir,
    });
    rmSync(backupDir, { recursive: true });
    expect(readStationHomeUpdateHold(home)).toBeNull();
  });

  it('ignores a half-written backup copy', () => {
    rmSync(backupDir, { recursive: true });
    mkdirSync(join(installRoot, 'runtime', 'update-backups', `.${ID}.1.x.tmp`));
    writeFileSync(join(installRoot, 'runtime', 'service-state.json'), 'x');
    expect(readStationHomeUpdateHold(home)).toBeNull();
  });

  it('does not block a home whose service install was removed', () => {
    rmSync(installRoot, { recursive: true });
    expect(readStationHomeUpdateHold(home)).toBeNull();
  });

  it('does not block a copy of the home, or a home moved elsewhere', () => {
    const copy = join(root, 'instances', 'copy');
    cpSync(home, copy, { recursive: true });
    expect(readStationHomeUpdateHold(copy)).toBeNull();
    expect(readStationHomeUpdateHold(home)).not.toBeNull();
  });

  it("does not block a home for another channel's unfinished update", () => {
    const nightly = join(root, 'instances', 'nightly');
    mkdirSync(join(nightly, 'service'), { recursive: true });
    expect(readStationHomeUpdateHold(nightly)).toBeNull();
  });

  it('does not hold a home without a launcher service', () => {
    writeManifest({ installRoot: undefined, kind: 'source' });
    expect(readStationHomeUpdateHold(home)).toBeNull();
    writeFileSync(join(home, 'service', 'stable.json'), 'not json');
    expect(readStationHomeUpdateHold(home)).toBeNull();
  });
});

describe('the cases the desktop app checks too', () => {
  it.each(cases)('$name', ({ state, backups, held }) => {
    rmSync(backupDir, { recursive: true });
    for (const name of backups)
      mkdirSync(join(installRoot, 'runtime', 'update-backups', name));
    const record = join(installRoot, 'runtime', 'service-state.json');
    if (state === null) rmSync(record);
    else writeFileSync(record, state);
    expect(readStationHomeUpdateHold(home)?.state ?? null).toBe(held);
  });
});

describe('startedByHoldingLauncher', () => {
  const LAUNCHER = 100;
  const SUPERVISOR = 200;
  let hold: StationHomeUpdateHold;
  const parents = new Map([
    [SUPERVISOR, LAUNCHER],
    [300, SUPERVISOR], // the trialled server
    [400, 300], // a shell that server opened
  ]);
  const dependencies = (parentPid: number, env = {}) => ({
    env: {
      STATION_SERVICE_LAUNCHER: JSON.stringify({
        protocol: 1,
        installRoot,
        version: '1.1.0',
        role: 'trial',
        updateId: ID,
      }),
      ...env,
    },
    parentPid,
    parentOf: (pid: number) => parents.get(pid) ?? null,
    birthOf: () => 'launcher-birth',
  });

  beforeEach(() => {
    writeState({ ...NEEDS_OPERATOR, status: 'pending', phase: 'trial' });
    hold = readStationHomeUpdateHold(home) as StationHomeUpdateHold;
    writeFileSync(
      join(installRoot, 'runtime', 'service-state.lock'),
      JSON.stringify({ pid: LAUNCHER, birth: 'launcher-birth', token: 't' }),
    );
  });

  it("admits the server the launcher's own child started", () => {
    expect(startedByHoldingLauncher(hold, dependencies(SUPERVISOR))).toBe(true);
    expect(() =>
      assertStationHomeUpdateSettled(home, dependencies(SUPERVISOR)),
    ).not.toThrow();
  });

  it('admits one more level only for a server with a channel to its supervisor', () => {
    // launcher -> service run -> process supervisor (300) -> this server
    expect(
      startedByHoldingLauncher(hold, {
        ...dependencies(300),
        supervised: true,
      }),
    ).toBe(true);
    expect(startedByHoldingLauncher(hold, dependencies(300))).toBe(false);
    expect(
      startedByHoldingLauncher(hold, {
        ...dependencies(400),
        supervised: true,
      }),
    ).toBe(false);
  });

  it('refuses a start from a shell the trialled Station opened, even with its environment', () => {
    expect(startedByHoldingLauncher(hold, dependencies(400))).toBe(false);
    expect(startedByHoldingLauncher(hold, dependencies(300))).toBe(false);
  });

  it('refuses an ordinary start, and says what to run', () => {
    expect(() =>
      assertStationHomeUpdateSettled(home, {
        ...dependencies(SUPERVISOR),
        env: {},
      }),
    ).toThrow(
      `${STATION_HOME_UPDATE_UNFINISHED}: The update to Station 1.1.0 didn't finish`,
    );
  });

  it.runIf(process.platform === 'win32')(
    "finds the launcher from PowerShell 7, whose modules Windows' own cannot load",
    () => {
      const modules = join(root, 'modules');
      mkdirSync(join(modules, 'CimCmdlets'), { recursive: true });
      writeFileSync(
        join(modules, 'CimCmdlets', 'CimCmdlets.psd1'),
        "@{ ModuleVersion = '99.0'; RootModule = 'missing.dll'; CmdletsToExport = @('Get-CimInstance') }",
      );
      writeFileSync(
        join(installRoot, 'runtime', 'service-state.lock'),
        JSON.stringify({
          pid: process.ppid,
          birth: 'launcher-birth',
          token: 't',
        }),
      );
      const { env, birthOf } = dependencies(0);
      vi.stubEnv('PSModulePath', modules);
      try {
        expect(
          startedByHoldingLauncher(hold, {
            env,
            birthOf,
            parentPid: process.pid,
          }),
        ).toBe(true);
      } finally {
        vi.unstubAllEnvs();
      }
    },
    60_000,
  );

  it('refuses when the lock names a process that has since been replaced', () => {
    expect(
      startedByHoldingLauncher(hold, {
        ...dependencies(SUPERVISOR),
        birthOf: () => 'someone-else',
      }),
    ).toBe(false);
  });
});

describe('what a refusal says to do', () => {
  const hold = (homeDir: string) => ({
    homeDir,
    instance: 'stable',
    installRoot,
    updateId: ID,
    backupDir,
    state: 'needs-operator' as const,
  });
  const program = () => join(installRoot, 'current', 'bin', 'station');
  const installRecover = () => {
    mkdirSync(join(installRoot, 'current', 'bin'), { recursive: true });
    writeFileSync(
      join(installRoot, 'current', 'bin', 'station-launcher.mjs'),
      'run station service recover',
    );
  };

  it('names no command the installed version does not have', () => {
    expect(stationHomeUpdateRecoverCommand(hold(home))).toBeNull();
    const text = describeStationHomeUpdateHold(hold(home));
    expect(text).toContain('run the current Station installer');
    expect(text).not.toContain('service recover');
    expect(text).toContain("Don't restart its service");
  });

  it.skipIf(process.platform === 'win32')(
    'names the installed version by path, as one harmless word per value',
    () => {
      installRecover();
      const folder = '/tmp/it\'s $(touch pwned) `id` "x"/home';
      const command = stationHomeUpdateRecoverCommand(hold(folder)) ?? '';
      expect(command.startsWith(program())).toBe(true);
      const printed = execFileSync('sh', ['-c', `printf '%s\\n' ${command}`], {
        encoding: 'utf8',
        windowsHide: true,
      });
      expect(printed.split('\n')).toEqual([
        program(),
        'service',
        'recover',
        `--base=${folder}`,
        '',
      ]);
    },
  );

  it.runIf(process.platform === 'win32')(
    'prints a command PowerShell runs, also from a folder with a space',
    () => {
      installRoot = join(root, 'with space');
      installRecover();
      writeFileSync(
        join(installRoot, 'current', 'bin', 'station.cmd'),
        '@echo %*\r\n',
      );
      const command = stationHomeUpdateRecoverCommand(hold('C:\\a b')) ?? '';
      const printed = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', command],
        { encoding: 'utf8', windowsHide: true },
      );
      expect(printed).toContain('service recover');
      expect(printed).toContain('--base=C:\\a b');
    },
  );

  it('prints no command when a value cannot be pasted', () => {
    installRecover();
    expect(stationHomeUpdateRecoverCommand(hold('/tmp/two\nlines'))).toBeNull();
  });
});
