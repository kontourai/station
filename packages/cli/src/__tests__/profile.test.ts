import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { lookupProcessBirthFingerprint } from '@kontourai/station-shared/process-identity';
import {
  assertWindowsPathsTrusted,
  hardenWindowsPathsTrusted,
  runWindowsTrustCommand,
} from '@kontourai/station-shared/windows-path-trust';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { runStationsCommand } from '../commands/profile-command.js';
import {
  ensureProfileStoreGenesis,
  findProfile,
  profilesPath,
  readProfileStore,
  removeProfile,
  resolveDefaultProfile,
  setDefaultProfile,
  setProfileStoreLockTimingForTests,
  upsertProfile,
  withProfileStoreLock,
  writeProfileStore,
} from '../commands/profile-store.js';

let home: string;
let previousHome: string | undefined;
let previousRoot: string | undefined;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'station-profile-'));
  previousHome = process.env.STATION_HOME;
  previousRoot = process.env.STATION_ROOT;
  process.env.STATION_HOME = home;
  process.env.STATION_ROOT = home;
  // Tests that expect a live holder to refuse the write do not need the full
  // production wait to prove it; the wait itself is pinned below.
  setProfileStoreLockTimingForTests({ storeWaitMs: 250 });
});
afterEach(() => {
  setProfileStoreLockTimingForTests();
  if (previousHome === undefined) delete process.env.STATION_HOME;
  else process.env.STATION_HOME = previousHome;
  if (previousRoot === undefined) delete process.env.STATION_ROOT;
  else process.env.STATION_ROOT = previousRoot;
  rmSync(home, { recursive: true, force: true });
});

/** Lays a lock as Station does: on Windows with its protection. */
function layLock(path: string, contents: string): void {
  writeFileSync(path, contents, { mode: 0o600 });
  hardenWindowsPathsTrusted(runWindowsTrustCommand, [{ kind: 'file', path }]);
}

describe('shared saved Station store', () => {
  test('initializes and writes profiles when a fresh folder contains only regular OS metadata', () => {
    for (const name of ['.DS_Store', 'Thumbs.db', 'desktop.ini'])
      writeFileSync(join(home, name), 'OS metadata');
    ensureProfileStoreGenesis(home);
    upsertProfile(
      { name: 'local', endpoint: 'http://127.0.0.1:46411', now: 1 },
      home,
    );
    expect(
      readProfileStore(home).profiles.map((profile) => profile.name),
    ).toEqual(['local']);
    expect(readFileSync(join(home, '.DS_Store'), 'utf8')).toBe('OS metadata');
  });

  test('does not mistake a directory named like OS metadata for a regular metadata file', () => {
    mkdirSync(join(home, '.DS_Store'));
    expect(() => ensureProfileStoreGenesis(home)).toThrow(
      /restore profiles.json/,
    );
    expect(existsSync(profilesPath(home))).toBe(false);
  });

  test.skipIf(process.platform === 'win32')(
    'does not follow an OS metadata symlink during first profile genesis',
    () => {
      const target = join(home, 'state', 'outside.json');
      mkdirSync(dirname(target));
      writeFileSync(target, 'keep this file');
      symlinkSync(target, join(home, '.DS_Store'));
      expect(() => ensureProfileStoreGenesis(home)).toThrow(
        /restore profiles.json/,
      );
      expect(readFileSync(target, 'utf8')).toBe('keep this file');
      expect(existsSync(profilesPath(home))).toBe(false);
    },
  );
  test('is secret-free and versioned', () => {
    upsertProfile({
      name: 'kontour',
      endpoint: 'http://127.0.0.1:3141',
      makeDefault: true,
      now: 1,
    });
    expect(JSON.parse(readFileSync(profilesPath(), 'utf8'))).toEqual({
      schemaVersion: 1,
      revision: 1,
      defaultProfile: 'kontour',
      projectProfiles: {},
      profiles: [
        {
          schemaVersion: 1,
          name: 'kontour',
          endpoint: 'http://127.0.0.1:3141',
          setupSource: 'manual',
          configurationState: 'unconfigured',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    expect(readFileSync(profilesPath(), 'utf8')).not.toContain('credential');
  });

  test('writes atomically: a failed rename keeps the prior bytes and leaves no temp file', async () => {
    upsertProfile({ name: 'kontour', endpoint: 'http://127.0.0.1:3141' });
    const prior = readFileSync(profilesPath(), 'utf8');
    vi.resetModules();
    vi.doMock('node:fs', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:fs')>();
      return {
        ...actual,
        renameSync: (from: string, to: string) => {
          if (to === profilesPath())
            throw new Error('simulated rename failure');
          actual.renameSync(from, to);
        },
      };
    });
    try {
      const fresh = await import('../commands/profile-store.js');
      expect(() =>
        fresh.upsertProfile({
          name: 'other',
          endpoint: 'http://127.0.0.1:4141',
        }),
      ).toThrow('simulated rename failure');
    } finally {
      vi.doUnmock('node:fs');
      vi.resetModules();
    }
    expect(readFileSync(profilesPath(), 'utf8')).toBe(prior);
    expect(
      readdirSync(dirname(profilesPath())).filter((name) =>
        name.endsWith('.tmp'),
      ),
    ).toEqual([]);
  });

  test('does not select a default unless setup or use explicitly asks', () => {
    upsertProfile({ name: 'kontour', endpoint: 'http://127.0.0.1:3141' });
    expect(resolveDefaultProfile()).toBeUndefined();
    setDefaultProfile('kontour');
    expect(resolveDefaultProfile()?.name).toBe('kontour');
  });

  test('removal clears only a selected default', () => {
    upsertProfile({
      name: 'kontour',
      endpoint: 'http://127.0.0.1:3141',
      makeDefault: true,
    });
    expect(removeProfile('kontour').wasDefault).toBe(true);
    expect(readProfileStore()).toEqual({
      schemaVersion: 1,
      revision: 2,
      defaultProfile: null,
      projectProfiles: {},
      profiles: [],
    });
  });

  test('refuses a corrupt store instead of overwriting it', () => {
    upsertProfile({ name: 'kontour', endpoint: 'http://127.0.0.1:3141' });
    writeFileSync(profilesPath(), '{broken');
    expect(() => readProfileStore()).toThrow(/corrupt/);
  });

  test('never recreates a marker-backed shared store after profiles.json disappears', () => {
    upsertProfile({
      name: 'stable-local',
      endpoint: 'http://127.0.0.1:18141',
      makeDefault: true,
    });
    unlinkSync(profilesPath());
    expect(() =>
      upsertProfile({
        name: 'beta-local',
        endpoint: 'http://127.0.0.1:28141',
      }),
    ).toThrow(/missing from an initialized or in-progress shared root/);
  });

  test('admits a first saved Station beside installs and archive lifecycle state only', () => {
    // #2675: a prebuilt archive's first start records its instance under
    // <root>/state/<channel>/instances before anything is saved.
    mkdirSync(join(home, 'installs', 'stable'), { recursive: true });
    mkdirSync(join(home, 'state', 'stable', 'instances'), { recursive: true });
    upsertProfile({
      name: 'stable-local',
      endpoint: 'http://127.0.0.1:18141',
      makeDefault: true,
    });
    expect(readProfileStore().profiles.map((profile) => profile.name)).toEqual([
      'stable-local',
    ]);
  });

  describe('beside a home below instances/', () => {
    const identity = [
      'security/environment.json',
      'security/revision-evidence-1ee373a0-2f83-44c7-9db9-cf303f836287.key',
      'security/station-groups.json',
      'security/station-groups-activated.json',
    ];
    const save = () =>
      upsertProfile({
        name: 'stable-local',
        endpoint: 'http://127.0.0.1:18141',
      });
    const write = (files: string[]) => {
      for (const file of files) {
        const path = join(home, 'instances', 'dev', 'one', file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, '{}');
      }
    };

    test('admits a first saved Station when only an identity was written', () => {
      write(identity);
      save();
      expect(readProfileStore().profiles).toHaveLength(1);
    });

    test.each(['security/devices.json', 'environment.json', 'monitoring/a.db'])(
      'refuses it when the home was used (%s)',
      (used) => {
        write([...identity, used]);
        expect(save).toThrow(
          /missing from an initialized or in-progress shared root/,
        );
      },
    );
  });

  test('refuses a first saved Station beside a prior channel runtime', () => {
    mkdirSync(join(home, 'state', 'stable', 'instances'), { recursive: true });
    mkdirSync(join(home, 'instances', 'stable'), { recursive: true });
    expect(() =>
      upsertProfile({
        name: 'stable-local',
        endpoint: 'http://127.0.0.1:18141',
      }),
    ).toThrow(/missing from an initialized or in-progress shared root/);
  });

  test('refuses a revision-zero store moved after genesis and before the locked CAS', () => {
    ensureProfileStoreGenesis();
    const revisionZero = readProfileStore();
    expect(revisionZero.revision).toBe(0);

    expect(() =>
      writeProfileStore(revisionZero, home, 0, {
        afterGenesisAdmission: () => unlinkSync(profilesPath()),
      }),
    ).toThrow(/metadata disappeared during a write/);
    expect(() => readFileSync(profilesPath(), 'utf8')).toThrow();
  });

  test('refuses a genesis marker symlink before it can redirect a missing-store read', () => {
    const external = join(home, 'marker-target');
    writeFileSync(external, 'station-profile-store-v1\n', { mode: 0o600 });
    symlinkSync(external, join(home, '.station-profile-store-v1'));

    expect(() =>
      upsertProfile({
        name: 'stable-local',
        endpoint: 'http://127.0.0.1:18141',
      }),
    ).toThrow(/genesis marker is invalid/);
    expect(() => readFileSync(profilesPath(), 'utf8')).toThrow();
  });

  test('refuses missing metadata beside a prior channel runtime without minting a replacement', () => {
    mkdirSync(join(home, 'instances', 'stable'), {
      recursive: true,
      mode: 0o700,
    });
    expect(() =>
      upsertProfile({
        name: 'beta-local',
        endpoint: 'http://127.0.0.1:28141',
      }),
    ).toThrow(/missing from an initialized or in-progress shared root/);
    expect(() => readFileSync(profilesPath(), 'utf8')).toThrow();
  });

  test('publishes first-install metadata beneath a lexical macOS /tmp root', () => {
    // The lexical `/tmp` is this test's SUBJECT, not an oversight. Do not
    // convert it to `tmpdir()`: the discriminating property is that
    // `dirname(home)` is ITSELF a symlink, which only `/tmp` gives here.
    // `writeProfileStoreGenesisMarker` ends in
    // `fsyncDirectorySync(realpathSync(dirname(home)))` (`profile-store.ts:246`)
    // and `fsyncDirectorySync` opens `O_RDONLY | O_NOFOLLOW`
    // (`fs-windows-compat.ts:31-38`); `open('/tmp', O_NOFOLLOW)` is ELOOP, while
    // `/private/tmp` and `os.tmpdir()` both succeed. So this is the only test
    // that reds if that `realpathSync` is dropped, and a regression surfaces as
    // ELOOP from a durability fsync -- not as a home-admission refusal.
    //
    // "has a symlinked ancestor" is NOT the test to apply: `/var` is a symlink
    // too, so `tmpdir()` (`/var/folders/.../T`) passes it while exercising
    // nothing -- `O_NOFOLLOW` only refuses a symlink at the FINAL component.
    //
    // The pin is macOS-only, as the name says: on Linux `/tmp` is a real
    // directory, so `O_NOFOLLOW` succeeds and this test passes for another
    // reason. It cleans up after itself (`finally` below), and no lane runs this
    // file on Windows (`scripts/prepush-test-manifest.mjs`).
    const temporaryHome = mkdtempSync('/tmp/station-profile-genesis-');
    try {
      upsertProfile(
        {
          name: 'stable-local',
          endpoint: 'http://127.0.0.1:18141',
        },
        temporaryHome,
      );
      expect(readProfileStore(temporaryHome)).toMatchObject({
        revision: 1,
        profiles: [expect.objectContaining({ name: 'stable-local' })],
      });
    } finally {
      rmSync(temporaryHome, { recursive: true, force: true });
    }
  });

  test('does not let a stale ordinary profile lock authorize a missing shared store', () => {
    mkdirSync(join(home, 'instances', 'stable', 'data'), {
      recursive: true,
      mode: 0o700,
    });
    const staleLock = `${profilesPath()}.lock`;
    mkdirSync(dirname(staleLock), { recursive: true, mode: 0o700 });
    writeFileSync(
      staleLock,
      JSON.stringify({
        schemaVersion: 2,
        pid: process.pid,
        birth: `stale-${lookupProcessBirthFingerprint(process.pid)}`,
        createdAt: 0,
      }),
      { mode: 0o600 },
    );
    chmodSync(staleLock, 0o600);

    expect(() =>
      upsertProfile({
        name: 'beta-local',
        endpoint: 'http://127.0.0.1:28141',
      }),
    ).toThrow(/missing from an initialized or in-progress shared root/);
    expect(() => readFileSync(profilesPath(), 'utf8')).toThrow();
  });

  test('reclaims a conclusively stale shared genesis lock before first publication', () => {
    const genesisLock = join(
      dirname(home),
      `.${basename(home)}.station-profile-store-genesis.json.lock`,
    );
    const birth = lookupProcessBirthFingerprint(process.pid);
    expect(birth).not.toBeNull();
    layLock(
      genesisLock,
      JSON.stringify({
        schemaVersion: 2,
        pid: process.pid,
        birth: `stale-${birth}`,
        createdAt: 0,
      }),
    );

    upsertProfile({
      name: 'stable-local',
      endpoint: 'http://127.0.0.1:18141',
    });
    expect(readProfileStore().profiles.map((profile) => profile.name)).toEqual([
      'stable-local',
    ]);
  });

  test('three independent channel bootstraps converge on one shared revision chain', async () => {
    const moduleUrl = new URL('../commands/profile-store.ts', import.meta.url);
    const workers = [
      ['stable-local', '18141'],
      ['beta-local', '28141'],
      ['nightly-local', '38141'],
    ].map(([name, port]) => {
      const source = `
        import { upsertProfile } from ${JSON.stringify(moduleUrl.href)};
        const [name, port] = process.env.STATION_PROFILE_WORKER.split(':');
        let last;
        // Retry the store's documented retryable refusals until a wall-clock
        // deadline. An attempt count (this used to be 8 x 10ms) measures how
        // fast the runner is, not whether the store converges.
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
          try {
            upsertProfile({ name, endpoint: 'http://127.0.0.1:' + port, setupSource: 'local', configurationState: 'configured', localService: { instanceId: 'desktop-sidecar-' + name, baseDir: process.env.STATION_HOME + '/instances/' + name.replace('-local', ''), serverPort: Number(port), uiPort: Number(port) - 141 } });
            process.exit(0);
          } catch (error) {
            last = error;
            if (!String(error).includes('changed concurrently') && !String(error).includes('store is busy')) throw error;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
          }
        }
        throw last;
      `;
      return spawn(
        process.execPath,
        ['--import', 'tsx/esm', '--input-type=module', '--eval', source],
        {
          env: {
            ...process.env,
            STATION_HOME: home,
            STATION_ROOT: home,
            STATION_PROFILE_WORKER: `${name}:${port}`,
          },
          stdio: ['ignore', 'ignore', 'pipe'],
          windowsHide: true,
        },
      );
    });
    const stderr = workers.map(() => '');
    workers.forEach((worker, index) => {
      worker.stderr?.on('data', (chunk) => {
        stderr[index] += String(chunk);
      });
    });
    let statuses: (number | null)[];
    try {
      statuses = await Promise.all(
        workers.map(
          (worker) =>
            new Promise<number | null>((resolve, reject) => {
              worker.once('error', reject);
              worker.once('close', resolve);
            }),
        ),
      );
    } finally {
      for (const worker of workers)
        if (worker.exitCode === null && worker.signalCode === null)
          worker.kill();
    }
    expect(statuses, stderr.join('\n---\n')).toEqual([0, 0, 0]);
    const store = readProfileStore();
    expect(store.revision).toBe(3);
    expect(store.profiles.map((profile) => profile.name).sort()).toEqual([
      'beta-local',
      'nightly-local',
      'stable-local',
    ]);
    expect(JSON.stringify(store)).not.toContain('credentialRef');
  }, 60_000);

  test('a cold start waits for a live sibling genesis that outlasts the old attempt budget', async () => {
    // The genesis winner publishes with several fsyncs. On a loaded runner
    // that can outlast the loser's old wait (100 naps of 10ms), so
    // the loser failed with "genesis is busy" and a healthy three-channel
    // cold start went red. Hold a LIVE (not stale) genesis lock for 5s, the
    // way a slow winner would, and require the waiting channel to succeed.
    // 5s because the attempt budget's length depended on the host: each nap
    // also ran a stale-lock check, which is a /proc read on Linux (estimated
    // ~1s total) but a `ps` spawn on macOS (~3s measured). 5s outlasts both and leaves
    // 5s of the 10s wall-clock wait unused.
    const genesisLock = join(
      dirname(home),
      `.${basename(home)}.station-profile-store-genesis.json.lock`,
    );
    writeFileSync(
      genesisLock,
      JSON.stringify({
        schemaVersion: 2,
        pid: process.pid,
        birth: lookupProcessBirthFingerprint(process.pid),
        createdAt: Date.now(),
      }),
      { mode: 0o600 },
    );
    chmodSync(genesisLock, 0o600);
    // Beside the home, not in it: any entry inside an unpublished home makes
    // genesis read it as an in-progress root and refuse.
    const waiting = `${home}.worker-waiting`;
    const moduleUrl = new URL('../commands/profile-store.ts', import.meta.url);
    const worker = spawn(
      process.execPath,
      [
        '--import',
        'tsx/esm',
        '--input-type=module',
        '--eval',
        `import { upsertProfile } from ${JSON.stringify(moduleUrl.href)};
         import { writeFileSync } from 'node:fs';
         writeFileSync(process.env.STATION_PROFILE_WAITING, '');
         upsertProfile({ name: 'beta-local', endpoint: 'http://127.0.0.1:28141' });`,
      ],
      {
        env: {
          ...process.env,
          STATION_HOME: home,
          STATION_ROOT: home,
          STATION_PROFILE_WAITING: waiting,
        },
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      },
    );
    let stderr = '';
    worker.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    const exited = once(worker, 'close');
    // Start the hold only once the worker has loaded and is about to contend,
    // so its import time is not counted against the hold.
    await expect
      .poll(() => existsSync(waiting), { timeout: 30_000 })
      .toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    // Still waiting, and the live lock still ours: a waiter that stole the
    // lock or gave up would have finished by now.
    expect(worker.exitCode, stderr).toBeNull();
    expect(existsSync(genesisLock)).toBe(true);
    unlinkSync(genesisLock);
    const [status] = await exited;
    rmSync(waiting, { force: true });
    expect(status, stderr).toBe(0);
    expect(readProfileStore().profiles.map((profile) => profile.name)).toEqual([
      'beta-local',
    ]);
  }, 60_000);

  test.skipIf(process.platform === 'win32')(
    'rejects saved Station metadata that is symlinked or not owner-only',
    () => {
      mkdirSync(join(home, 'config'), { recursive: true, mode: 0o700 });
      const external = join(home, 'external.json');
      writeFileSync(external, JSON.stringify(readProfileStore()), {
        mode: 0o600,
      });
      symlinkSync(external, profilesPath());
      expect(() => readProfileStore()).toThrow(/not owner-controlled/);
      unlinkSync(profilesPath());
      writeFileSync(profilesPath(), JSON.stringify(readProfileStore()), {
        mode: 0o644,
      });
      expect(() => readProfileStore()).toThrow(/not owner-controlled/);
    },
  );

  test.skipIf(process.platform === 'win32')(
    'rejects a saved Station metadata directory writable by another principal',
    () => {
      mkdirSync(join(home, 'config'), { recursive: true, mode: 0o700 });
      writeFileSync(profilesPath(), JSON.stringify(readProfileStore()), {
        mode: 0o600,
      });
      chmodSync(join(home, 'config'), 0o755);
      expect(() => readProfileStore()).toThrow(
        /directory is not owner-controlled/,
      );
    },
  );

  test('clears stale credentials and configuration when an endpoint changes', () => {
    upsertProfile({
      name: 'work',
      endpoint: 'https://one.example.test',
      credentialRef: { kind: 'station-bearer', id: 'env-one' },
      environmentId: 'env-one',
      configurationState: 'configured',
      localService: {
        instanceId: 'one',
        baseDir: '/tmp/one',
        serverPort: 3141,
        uiPort: 3000,
      },
      force: true,
    });
    const updated = upsertProfile({
      name: 'work',
      endpoint: 'https://two.example.test',
      force: true,
    }).profile;
    expect(updated).toMatchObject({
      endpoint: 'https://two.example.test',
      configurationState: 'unconfigured',
    });
    expect(updated.credentialRef).toBeUndefined();
    expect(updated.environmentId).toBeUndefined();
    expect(updated.localService).toBeUndefined();
  });

  test('allows an uncredentialed HTTP profile but rejects a bearer bound to it', () => {
    upsertProfile({ name: 'plain-http', endpoint: 'http://host.example.test' });
    expect(() =>
      upsertProfile({
        name: 'plain-http',
        endpoint: 'http://host.example.test',
        credentialRef: { kind: 'station-bearer', id: 'unsafe' },
        force: true,
      }),
    ).toThrow(/bearer credentials require HTTPS/);
  });

  test('rejects a stale profile-store write instead of losing a concurrent update', () => {
    const stale = readProfileStore();
    upsertProfile({ name: 'work', endpoint: 'https://work.example.test' });
    expect(() => writeProfileStore(stale)).toThrow(/changed concurrently/);
  });

  // An earlier version that slept between making its lock and naming itself in
  // it removes whatever lock is there when it ends.
  test('begins again when its lock was lost before the list was published', () => {
    upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
    const lock = `${profilesPath()}.lock`;
    const store = readProfileStore();
    store.defaultProfile = 'seed';
    let publications = 0;
    writeProfileStore(store, home, store.revision, {
      beforePublish: () => {
        publications += 1;
        if (publications === 1) unlinkSync(lock);
      },
    });
    expect(publications).toBe(2);
    expect(readProfileStore()).toMatchObject({
      revision: store.revision + 1,
      defaultProfile: 'seed',
    });
    expect(existsSync(lock)).toBe(false);
  });

  test('keeps what another program saved while the lock was lost', () => {
    upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
    const lock = `${profilesPath()}.lock`;
    const store = readProfileStore();
    store.defaultProfile = 'seed';
    let publications = 0;
    expect(() =>
      writeProfileStore(store, home, store.revision, {
        beforePublish: () => {
          publications += 1;
          unlinkSync(lock);
          upsertProfile({
            name: 'theirs',
            endpoint: 'https://theirs.example.test',
          });
        },
      }),
    ).toThrow(/changed concurrently/);
    expect(publications).toBe(1);
    expect(readProfileStore().profiles.map(({ name }) => name)).toEqual([
      'seed',
      'theirs',
    ]);
    expect(
      readdirSync(dirname(profilesPath())).filter((name) =>
        /\.(lock|tmp)$/.test(name),
      ),
    ).toEqual([]);
  });

  test('never removes a lock that took the place of its own', () => {
    upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
    const lock = `${profilesPath()}.lock`;
    withProfileStoreLock((stillOurs) => {
      expect(stillOurs()).toBe(true);
      unlinkSync(lock);
      expect(stillOurs()).toBe(false);
      layLock(lock, '{"somebody":"else"}');
      expect(stillOurs()).toBe(false);
    });
    expect(readFileSync(lock, 'utf8')).toBe('{"somebody":"else"}');
  });

  // A computer that slept: any time has passed, but the owner is still there.
  test('respects a living owner whose lock is a day old', () => {
    upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
    const lock = `${profilesPath()}.lock`;
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1_000);
    layLock(
      lock,
      `${JSON.stringify({
        schemaVersion: 2,
        pid: process.pid,
        birth: lookupProcessBirthFingerprint(process.pid),
        createdAt: yesterday.getTime(),
      })}\n`,
    );
    utimesSync(lock, yesterday, yesterday);
    expect(() =>
      upsertProfile({ name: 'late', endpoint: 'https://late.example.test' }),
    ).toThrow(/store is busy/);
    expect(existsSync(lock)).toBe(true);
    expect(readProfileStore().profiles.map(({ name }) => name)).toEqual([
      'seed',
    ]);
  });

  test('reclaims an old lock only after its recorded owner is dead', () => {
    upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
    const path = `${profilesPath()}.lock`;
    mkdirSync(join(home, 'config'), { recursive: true, mode: 0o700 });
    layLock(
      path,
      `${JSON.stringify({
        schemaVersion: 1,
        pid: 999_999_999,
        createdAt: Date.now() - 5 * 60 * 1_000,
      })}\n`,
    );
    upsertProfile({
      name: 'recovered',
      endpoint: 'https://recovered.example.test',
    });
    expect(findProfile('recovered')?.endpoint).toBe(
      'https://recovered.example.test',
    );
  });

  test('reclaims a v2 lock immediately when its exact owner is gone', () => {
    upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
    const path = `${profilesPath()}.lock`;
    mkdirSync(join(home, 'config'), { recursive: true, mode: 0o700 });
    layLock(
      path,
      `${JSON.stringify({
        schemaVersion: 2,
        pid: 999_999_999,
        birth: 'dead-owner-birth',
        createdAt: Date.now(),
      })}\n`,
    );
    upsertProfile({
      name: 'v2-recovered',
      endpoint: 'https://recovered.example.test',
    });
    expect(findProfile('v2-recovered')).toBeDefined();
  });

  test('retains a v2 lock held by the exact live owner', () => {
    upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
    const birth = lookupProcessBirthFingerprint(process.pid);
    expect(birth).toBeTruthy();
    const path = `${profilesPath()}.lock`;
    mkdirSync(join(home, 'config'), { recursive: true, mode: 0o700 });
    layLock(
      path,
      `${JSON.stringify({
        schemaVersion: 2,
        pid: process.pid,
        birth,
        createdAt: Date.now(),
      })}\n`,
    );
    const started = performance.now();
    expect(() =>
      upsertProfile({
        name: 'live-owner',
        endpoint: 'https://live.example.test',
      }),
    ).toThrow(/store is busy/);
    // It refused only after waiting out the bound for the live owner.
    expect(performance.now() - started).toBeGreaterThanOrEqual(250);
  });

  // A lock record naming a real, live child process that releases it (by
  // unlinking, as a finished writer does) after `holdMs`. The record is the
  // exact v2 protocol shape, bound to the child's own pid and birth.
  function holdLiveLock(path: string, holdMs: number) {
    const holder = spawn(
      process.execPath,
      [
        '--eval',
        `setTimeout(() => { try { require('node:fs').unlinkSync(process.env.STATION_HELD_LOCK); } catch {} }, ${holdMs});`,
      ],
      {
        env: { ...process.env, STATION_HELD_LOCK: path },
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    const birth = lookupProcessBirthFingerprint(holder.pid!);
    expect(birth).toBeTruthy();
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(
      path,
      `${JSON.stringify({ schemaVersion: 2, pid: holder.pid, birth, createdAt: Date.now() })}\n`,
      { mode: 0o600 },
    );
    chmodSync(path, 0o600);
    return { holder, exited: once(holder, 'close') };
  }

  test('a write waits for a live store-lock holder instead of failing at once', async () => {
    upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
    const probes: string[] = [];
    // Production wait (10s); only the probe observer is added.
    setProfileStoreLockTimingForTests({
      onReclaimProbe: (path) => probes.push(path),
    });
    const lock = `${profilesPath()}.lock`;
    // Before the holder exists, so its release (1.5s after it starts) is at
    // least 1.5s after this by construction.
    const started = performance.now();
    const { holder, exited } = holdLiveLock(lock, 1_500);
    let elapsed: number;
    try {
      // A Desktop write holding the lock for 1.5s used to make this CLI write
      // exit with "store is busy" immediately.
      upsertProfile({
        name: 'waited',
        endpoint: 'https://waited.example.test',
      });
      elapsed = performance.now() - started;
    } finally {
      holder.kill();
      await exited;
    }
    expect(findProfile('waited')).toBeDefined();
    // It waited for the holder's release rather than reclaiming a live lock.
    expect(elapsed).toBeGreaterThanOrEqual(1_500);
    // The stale-lock probe backs off: once at once, then every 250ms, and
    // once at the end, so about one per 250ms of the wait (about 7 over
    // 1.5s). Probing on every 10ms nap measured 24-27 on macOS, where each
    // probe spawns `ps`, and is far more on Linux. The bound scales with the
    // measured wait so a slow holder start does not read as a regression.
    expect(probes.length).toBeGreaterThanOrEqual(2);
    expect(probes.length).toBeLessThanOrEqual(Math.ceil(elapsed / 250) + 2);
    expect(new Set(probes)).toEqual(new Set([lock]));
  }, 30_000);

  test.skipIf(process.platform === 'win32')(
    'a holder that dies late in the wait is still reclaimed before giving up',
    async () => {
      upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
      // The owner is a long-lived process killed right after the first
      // probe has seen it alive. With an interval longer than the wait, the
      // only later probe is the final one taken as the wait runs out, so a
      // waiter that gave up without it would report "busy" for a lock nobody
      // holds. The owner's parent is a shell blocked in `wait`, which reaps
      // it at once; a dead child of this (blocked) process would linger as a
      // zombie that still answers kill(pid, 0).
      const results: boolean[] = [];
      let owner = 0;
      setProfileStoreLockTimingForTests({
        storeWaitMs: 1_500,
        reclaimProbeIntervalMs: 60_000,
        onReclaimProbe: (_path, reclaimed) => {
          results.push(reclaimed);
          if (results.length === 1) process.kill(owner, 'SIGKILL');
        },
      });
      const parent = spawn(
        'sh',
        ['-c', 'sleep 30 </dev/null >/dev/null 2>&1 & echo $!; wait'],
        { stdio: ['ignore', 'pipe', 'ignore'] },
      );
      const parentExited = once(parent, 'close');
      try {
        const [line] = await once(parent.stdout!, 'data');
        owner = Number(String(line).trim());
        expect(owner).toBeGreaterThan(0);
        const birth = lookupProcessBirthFingerprint(owner);
        expect(birth).toBeTruthy();
        const lock = `${profilesPath()}.lock`;
        writeFileSync(
          lock,
          `${JSON.stringify({ schemaVersion: 2, pid: owner, birth, createdAt: Date.now() })}\n`,
          { mode: 0o600 },
        );
        chmodSync(lock, 0o600);
        upsertProfile({ name: 'late', endpoint: 'https://late.example.test' });
        expect(findProfile('late')).toBeDefined();
        // Exactly two probes: the first found a live owner, the final one
        // reclaimed the dead owner's lock.
        expect(results).toEqual([false, true]);
      } finally {
        try {
          if (owner > 0) process.kill(owner, 'SIGKILL');
        } catch {
          // Already dead: the expected case.
        }
        parent.kill('SIGKILL');
        await parentExited;
      }
    },
    30_000,
  );

  test('a cold start waits for a live genesis holder with a backed-off probe', async () => {
    const probes: string[] = [];
    setProfileStoreLockTimingForTests({
      onReclaimProbe: (path) => probes.push(path),
    });
    const genesisLock = join(
      dirname(home),
      `.${basename(home)}.station-profile-store-genesis.json.lock`,
    );
    const started = performance.now();
    const { holder, exited } = holdLiveLock(genesisLock, 1_500);
    let elapsed: number;
    try {
      ensureProfileStoreGenesis(home);
      elapsed = performance.now() - started;
    } finally {
      holder.kill();
      await exited;
    }
    expect(readProfileStore().revision).toBe(0);
    expect(elapsed).toBeGreaterThanOrEqual(1_500);
    expect(probes.length).toBeGreaterThanOrEqual(2);
    expect(probes.length).toBeLessThanOrEqual(Math.ceil(elapsed / 250) + 2);
    expect(new Set(probes)).toEqual(new Set([genesisLock]));
  }, 30_000);

  test('reclaims a v2 PID-reuse record without waiting five minutes', () => {
    upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
    const birth = lookupProcessBirthFingerprint(process.pid);
    expect(birth).toBeTruthy();
    const path = `${profilesPath()}.lock`;
    mkdirSync(join(home, 'config'), { recursive: true, mode: 0o700 });
    layLock(
      path,
      `${JSON.stringify({
        schemaVersion: 2,
        pid: process.pid,
        birth: `${birth}-reused`,
        createdAt: Date.now(),
      })}\n`,
    );
    upsertProfile({ name: 'reused', endpoint: 'https://reused.example.test' });
    expect(findProfile('reused')).toBeDefined();
  });

  test.skipIf(process.platform === 'win32')(
    'immediately reclaims a real process lock after its owner is killed',
    async () => {
      upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
      const moduleUrl = new URL(
        '../commands/profile-store.ts',
        import.meta.url,
      );
      const child = spawn(
        process.execPath,
        [
          '--import',
          'tsx/esm',
          '--input-type=module',
          '--eval',
          `import { withProfileStoreLock } from ${JSON.stringify(moduleUrl.href)}; withProfileStoreLock(() => { process.stdout.write('locked\\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000); }, process.env.STATION_LOCK_HOME);`,
        ],
        {
          env: { ...process.env, STATION_LOCK_HOME: home },
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
        },
      );
      await once(child.stdout!, 'data');
      child.kill('SIGKILL');
      await once(child, 'exit');

      upsertProfile({
        name: 'killed-owner',
        endpoint: 'https://recovered.example.test',
      });
      expect(findProfile('killed-owner')).toBeDefined();
    },
  );

  test('reclaims an owner-only partial lock only after its filesystem age expires', () => {
    upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
    const path = `${profilesPath()}.lock`;
    mkdirSync(join(home, 'config'), { recursive: true, mode: 0o700 });
    layLock(path, '{"schemaVersion":');
    const stale = new Date(Date.now() - 5 * 60 * 1_000);
    utimesSync(path, stale, stale);
    upsertProfile({
      name: 'partial',
      endpoint: 'https://partial.example.test',
    });
    expect(findProfile('partial')?.endpoint).toBe(
      'https://partial.example.test',
    );
  });

  test('reclaims an owner-only zero-byte lock only after its filesystem age expires', () => {
    upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
    const path = `${profilesPath()}.lock`;
    mkdirSync(join(home, 'config'), { recursive: true, mode: 0o700 });
    writeFileSync(path, '', { mode: 0o600 });
    const stale = new Date(Date.now() - 5 * 60 * 1_000);
    utimesSync(path, stale, stale);
    upsertProfile({ name: 'zero', endpoint: 'https://zero.example.test' });
    expect(findProfile('zero')?.endpoint).toBe('https://zero.example.test');
  });

  test('does not reclaim a fresh partial lock', () => {
    upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
    const path = `${profilesPath()}.lock`;
    mkdirSync(join(home, 'config'), { recursive: true, mode: 0o700 });
    layLock(path, '{');
    expect(() =>
      upsertProfile({ name: 'fresh', endpoint: 'https://fresh.example.test' }),
    ).toThrow(/store is busy/);
  });

  test('does not let a second reclaimer remove a lock while the reclaim guard is held', () => {
    upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
    const path = `${profilesPath()}.lock`;
    const guard = `${path}.reclaim`;
    mkdirSync(join(home, 'config'), { recursive: true, mode: 0o700 });
    layLock(
      path,
      `${JSON.stringify({
        schemaVersion: 1,
        pid: 999_999_999,
        createdAt: Date.now() - 5 * 60 * 1_000,
      })}\n`,
    );
    // This represents another process that won the exclusive reclaimer slot.
    layLock(
      guard,
      `${JSON.stringify({ schemaVersion: 1, pid: process.pid, createdAt: Date.now() })}\n`,
    );
    expect(() =>
      upsertProfile({
        name: 'blocked',
        endpoint: 'https://blocked.example.test',
      }),
    ).toThrow(/store is busy/);
    expect(readFileSync(path, 'utf8')).toContain('999999999');
    unlinkSync(guard);
    upsertProfile({
      name: 'reclaimed',
      endpoint: 'https://reclaimed.example.test',
    });
    expect(findProfile('reclaimed')?.endpoint).toBe(
      'https://reclaimed.example.test',
    );
  });

  test('recovers a stale reclaim guard left by a dead process', () => {
    upsertProfile({ name: 'seed', endpoint: 'https://seed.example.test' });
    const path = `${profilesPath()}.lock`;
    const guard = `${path}.reclaim`;
    mkdirSync(join(home, 'config'), { recursive: true, mode: 0o700 });
    for (const candidate of [path, guard]) {
      layLock(
        candidate,
        `${JSON.stringify({
          schemaVersion: 1,
          pid: 999_999_999,
          createdAt: Date.now() - 5 * 60 * 1_000,
        })}\n`,
      );
    }
    upsertProfile({
      name: 'guard-recovered',
      endpoint: 'https://guard-recovered.example.test',
    });
    expect(findProfile('guard-recovered')).toBeDefined();
  });
});

// Earlier versions protected a lock only after creating it, and could be ended
// in between.
describe.runIf(process.platform === 'win32')(
  'an empty lock left without its Windows protection',
  () => {
    const age = (path: string, minutes: number) => {
      const then = new Date(Date.now() - minutes * 60_000);
      utimesSync(path, then, then);
    };

    // Each step starts PowerShell, which takes a second or two every time.
    const SLOW = 180_000;

    test(
      'is cleared by the next ordinary first start',
      () => {
        const genesisLock = join(
          dirname(home),
          `.${basename(home)}.station-profile-store-genesis.json.lock`,
        );
        writeFileSync(genesisLock, '');
        age(genesisLock, 6);
        upsertProfile({ name: 'mine', endpoint: 'https://mine.example.test' });
        expect(findProfile('mine')?.endpoint).toBe('https://mine.example.test');
        expect(existsSync(genesisLock)).toBe(false);
      },
      SLOW,
    );

    test(
      'stays with contents, when it is young, and as a junction',
      () => {
        ensureProfileStoreGenesis(home);
        const path = `${profilesPath()}.lock`;
        const refuses = () =>
          expect(() => withProfileStoreLock(() => {}, home)).toThrow(/busy/);

        writeFileSync(path, '{"schemaVersion":');
        age(path, 6);
        refuses();
        expect(readFileSync(path, 'utf8')).toBe('{"schemaVersion":');

        writeFileSync(path, '');
        age(path, 4);
        refuses();
        expect(existsSync(path)).toBe(true);
        unlinkSync(path);

        const elsewhere = join(home, 'config', 'elsewhere');
        mkdirSync(elsewhere);
        symlinkSync(elsewhere, path, 'junction');
        refuses();
        expect(existsSync(path)).toBe(true);
        rmSync(path, { recursive: true });

        writeFileSync(path, '');
        age(path, 6);
        expect(withProfileStoreLock(() => 'free', home)).toBe('free');
      },
      SLOW,
    );

    test('stays when somebody else owns it', () => {
      const owned = (path: string) => () =>
        assertWindowsPathsTrusted(runWindowsTrustCommand, [
          { kind: 'file', path, policy: 'current-user-owned' },
        ]);
      const mine = join(home, 'mine');
      writeFileSync(mine, '');
      expect(owned(mine)).not.toThrow();
      // Windows itself owns this one; `mine` has the token's default owner.
      expect(owned(join(process.env.SystemRoot as string, 'win.ini'))).toThrow(
        /another owner/,
      );
    });
  },
);

test.runIf(process.platform !== 'win32')(
  'a lock that waiting cannot free is named, with what helps',
  () => {
    ensureProfileStoreGenesis(home);
    const path = `${profilesPath()}.lock`;
    writeFileSync(path, '', { mode: 0o600 });
    const then = new Date(Date.now() - 6 * 60_000);
    utimesSync(path, then, then);
    const uid = vi.spyOn(process, 'getuid');
    // Another account's from the moment the lock itself is judged.
    const real = process.getuid?.() as number;
    uid.mockImplementation(() =>
      new Error().stack?.includes('assertTrusted') ? real : real + 1,
    );
    try {
      expect(() => withProfileStoreLock(() => {}, home)).toThrow(
        `Station found an old empty lock that it may not clear: ${path}. Delete this one empty file.`,
      );
    } finally {
      uid.mockRestore();
    }
  },
);

describe('station stations command', () => {
  test('routes add/edit --pair and pair through the shared async pairing transaction', async () => {
    const paired: Array<{
      name?: string;
      endpoint: string;
      makeDefault?: boolean;
    }> = [];
    const pair = async (input: {
      name?: string;
      endpoint: string;
      makeDefault?: boolean;
    }) => {
      paired.push(input);
      const result = upsertProfile({
        name: input.name!,
        endpoint: input.endpoint,
        environmentId: 'env-paired',
        credentialRef: { kind: 'station-bearer', id: `ref-${paired.length}` },
        configurationState: 'configured',
        makeDefault: input.makeDefault,
        force: true,
        verifiedBinding: true,
      });
      return { profile: result.profile, alreadyPaired: false };
    };

    await runStationsCommand(
      ['add', 'media', 'https://media.example.test', '--pair', '--default'],
      { pair },
    );
    await runStationsCommand(['pair', 'media', '--force'], { pair });
    await runStationsCommand(
      ['edit', 'media', 'https://other.example.test', '--pair'],
      { pair },
    );

    expect(paired).toEqual([
      expect.objectContaining({
        name: 'media',
        endpoint: 'https://media.example.test',
        makeDefault: true,
        allowEndpointReplacement: false,
      }),
      expect.objectContaining({
        name: 'media',
        endpoint: 'https://media.example.test',
      }),
      expect.objectContaining({
        name: 'media',
        endpoint: 'https://other.example.test',
        allowEndpointReplacement: true,
      }),
    ]);
  });

  test('leaves metadata-only entries explicitly unauthenticated', async () => {
    const output: string[] = [];
    await runStationsCommand(['add', 'remote', 'https://remote.example.test'], {
      stdout: (line) => output.push(line),
    });
    expect(findProfile('remote')?.credentialRef).toBeUndefined();
    expect(output.join('\n')).toContain('Credential not configured');
    expect(output.join('\n')).toContain('station stations pair remote');
  });

  test('parses false boolean values, rejects duplicates, and refuses pairing-only flags without pairing', async () => {
    const pair = vi.fn();
    await runStationsCommand(
      [
        'add',
        'remote',
        'https://remote.example.test',
        '--pair=false',
        '--force=false',
        '--default=false',
      ],
      { pair },
    );
    expect(pair).not.toHaveBeenCalled();
    expect(readProfileStore().defaultProfile).toBeNull();
    expect(findProfile('remote')).toBeDefined();

    await expect(
      runStationsCommand(
        [
          'add',
          'duplicate',
          'https://duplicate.example.test',
          '--pair',
          '--pair=false',
        ],
        { pair },
      ),
    ).rejects.toThrow(/Duplicate option --pair/);
    await expect(
      runStationsCommand(
        [
          'add',
          'unpaired',
          'https://unpaired.example.test',
          '--device-name=device',
        ],
        { pair },
      ),
    ).rejects.toThrow(/require --pair/);
    expect(pair).not.toHaveBeenCalled();
    expect(findProfile('duplicate')).toBeUndefined();
    expect(findProfile('unpaired')).toBeUndefined();
  });

  test('rejects empty pairing values before invoking the actual Stations pairing action', async () => {
    const pair = vi.fn();
    upsertProfile({
      name: 'first',
      endpoint: 'https://first.example.test',
      makeDefault: true,
      force: true,
    });
    await expect(
      runStationsCommand(
        [
          'add',
          'media',
          'https://media.example.test',
          '--pair',
          '--default',
          '--timeout=',
        ],
        { pair },
      ),
    ).rejects.toThrow('--timeout requires a value');
    await expect(
      runStationsCommand(
        [
          'add',
          'media',
          'https://media.example.test',
          '--pair',
          '--device-name=',
        ],
        { pair },
      ),
    ).rejects.toThrow('--device-name requires a value');
    expect(pair).not.toHaveBeenCalled();
    expect(readProfileStore().defaultProfile).toBe('first');
    expect(findProfile('media')).toBeUndefined();
  });

  test('keeps an old default binding when a Stations pairing is denied', async () => {
    const oldRef = { kind: 'station-bearer' as const, id: 'old-ref' };
    upsertProfile({
      name: 'media',
      endpoint: 'https://media.example.test',
      credentialRef: oldRef,
      environmentId: 'old-environment',
      configurationState: 'configured',
      makeDefault: true,
      force: true,
    });
    await expect(
      runStationsCommand(['pair', 'media', '--force'], {
        pair: async () => {
          throw new Error('pairing denied');
        },
      }),
    ).rejects.toThrow('pairing denied');
    expect(readProfileStore().defaultProfile).toBe('media');
    expect(findProfile('media')?.credentialRef).toEqual(oldRef);
  });

  test('cleans only unreferenced keyring entries after profile mutations', async () => {
    const deleted: string[] = [];
    const credentialStore = {
      get: () => undefined,
      set: () => undefined,
      delete: (ref: { id: string }) => deleted.push(ref.id),
      status: () => 'available' as const,
    };
    const sharedRef = { kind: 'station-bearer' as const, id: 'shared-ref' };
    upsertProfile({
      name: 'first',
      endpoint: 'https://one.example.test',
      credentialRef: sharedRef,
    });
    upsertProfile({
      name: 'second',
      endpoint: 'https://two.example.test',
      credentialRef: sharedRef,
    });
    await runStationsCommand(['forget', 'first'], { credentialStore });
    expect(deleted).toEqual([]);
    await runStationsCommand(['edit', 'second', 'https://three.example.test'], {
      credentialStore,
    });
    expect(deleted).toEqual(['shared-ref']);
  });

  test('adds, lists, shows, uses, exports, and removes profiles without credentials', async () => {
    const output: string[] = [];
    const deps = { stdout: (value: string) => output.push(value) };
    await runStationsCommand(
      ['add', 'kontour', 'http://127.0.0.1:3141', '--default'],
      deps,
    );
    await runStationsCommand(['show', 'kontour'], deps);
    await runStationsCommand(['export'], deps);
    await runStationsCommand(['forget', 'kontour'], deps);
    expect(output.join('\n')).toContain('Added Station "kontour"');
    expect(output.join('\n')).toContain('"endpoint": "http://127.0.0.1:3141"');
    expect(output.join('\n')).not.toContain('bearer-token');
    expect(findProfile('kontour')).toBeUndefined();
  });

  test('stores project selection only in the shared owner-controlled saved Station store', async () => {
    const project = mkdtempSync(join(tmpdir(), 'station-profile-project-'));
    const previousCwd = process.env.STATION_INVOKED_CWD;
    try {
      const output: string[] = [];
      await runStationsCommand([
        'add',
        'remote',
        'https://remote.example.test',
      ]);
      process.env.STATION_INVOKED_CWD = project;
      await runStationsCommand(['project', 'use', 'remote'], {
        stdout: (value) => output.push(value),
      });
      await runStationsCommand(['project', 'show'], {
        stdout: (value) => output.push(value),
      });
      expect(readProfileStore().projectProfiles).toEqual({
        [realpathSync(project)]: 'remote',
      });
      expect(output.join('\n')).toContain('for this directory is "remote"');
      await runStationsCommand(['project', 'clear']);
      expect(readProfileStore().projectProfiles).toEqual({});
    } finally {
      if (previousCwd === undefined) delete process.env.STATION_INVOKED_CWD;
      else process.env.STATION_INVOKED_CWD = previousCwd;
      rmSync(project, { recursive: true, force: true });
    }
  });
});
