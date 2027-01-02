import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, test } from 'vitest';
import {
  readAcceptedRelease,
  recordAcceptedRelease,
} from '../../packages/shared/src/prebuilt-archive.js';
import { acquireStationHomeRuntimeLease } from '../../packages/shared/src/station-home-lifecycle.js';
import { readStationHomeRestoreMarker } from '../../packages/shared/src/station-home-restore-marker.js';
import { ensureStationHomeSchemaSync } from '../../packages/shared/src/station-home-schema.js';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { activateHost } from '../desktop-host/activation.js';
import { acquireHost, prepareHostUpdate } from '../desktop-host/installer.js';
import { buildPrebuiltArchive } from './fixtures/prebuilt-archive.js';
import {
  platformPayload,
  signEnvelope,
} from './fixtures/release-manifest-v2.js';
import { bundleLauncherFixtureCli } from './fixtures/service-launcher-harness.js';
import { buildWindowsArchive } from './fixtures/windows-archive.js';

const temp = trackTempDirs();
const signing = generateKeyPairSync('ed25519');
const keys = {
  keys: ['fixture', 'other'].map((keyId) => ({
    keyId,
    algorithm: 'ed25519',
    channels: ['nightly'],
    publicKeySpkiPem: signing.publicKey
      .export({ format: 'pem', type: 'spki' })
      .toString(),
  })),
};
const sign = (payload: unknown, key = 'fixture') =>
  signEnvelope(payload, key, signing.privateKey);
const version = '0.7.0-nightly.12';
const files = {
  'dist-server/command-station.js': '// server',
  'dist-server/instance-registry-bridge.js': '// bridge',
};
type Options = Parameters<typeof acquireHost>[0];
function fixture(
  platform: string,
  overrides: Record<string, unknown> = {},
  extraFiles: Record<string, string> = files,
  release = version,
  cli?: string,
) {
  const version = release;
  const root = temp('station-managed-host-');
  const dir = temp('station-managed-release-');
  const windows = platform === 'win32';
  const arch = windows ? 'x64' : process.arch;
  const binary = windows
    ? buildWindowsArchive(dir, version, {
        extraEntries: Object.entries(extraFiles).map(([name, data]) => ({
          name: `station/${name}`,
          data,
        })),
      })
    : buildPrebuiltArchive(dir, version, {
        extraFiles,
        cli,
      });
  const base = `https://github.com/kontourai/station/releases/download/v${version}/`;
  const artifact = {
    os: platform,
    arch,
    format: windows ? 'zip' : 'tar.gz',
    name: binary.name,
    url: base + binary.name,
    sha256: binary.sha256,
    size: binary.size,
  };
  const payload = platformPayload({
    version,
    releaseTag: `v${version}`,
    sourceSha: 'a'.repeat(40),
    nodeVersion: process.versions.node,
    artifacts: [artifact],
    ...overrides,
  });
  const client = { ...payload, schemaVersion: 3, minClientProtocol: 1 };
  const pair = { host: sign(payload), client: sign(client) };
  const calls: string[] = [];
  const options: Options = {
    channel: 'nightly',
    platform,
    arch,
    keys,
    root,
    allowDownload: true,
    download: async (url, path, limits) => {
      calls.push(url);
      expect(limits.allowTestUrls).toBe(false);
      if (
        url.endsWith('/portable-nightly/station-portable-nightly-manifest.json')
      )
        writeFileSync(path, JSON.stringify(pair.host));
      else if (url === `${base}station-server-client-manifest-v3.json`)
        writeFileSync(path, JSON.stringify(pair.client));
      else {
        expect(url).toBe(artifact.url);
        expect(limits.maxBytes).toBe(binary.size);
        copyFileSync(binary.archive, path);
      }
    },
  };
  return { options, calls, pair, client, root, binary };
}

describe('desktop managed host', () => {
  test.each([...new Set([process.platform, 'win32'])])(
    'installs %s atomically and checks the cached host offline',
    async (platform) => {
      const { options, calls, root } = fixture(platform);
      expect(await acquireHost(options)).toBe(version);
      expect(calls).toHaveLength(3);
      expect(await acquireHost({ ...options, allowDownload: false })).toBe(
        version,
      );
      expect(calls).toHaveLength(3);
      const server = join(
        root,
        'active/station/dist-server/command-station.js',
      );
      chmodSync(server, 0o600);
      appendFileSync(server, 'changed');
      await expect(acquireHost(options)).rejects.toThrow('has changed');
      expect(calls).toHaveLength(3);
    },
  );
  test.each([
    'unsigned',
    'other-key',
    'different-source',
    'different-artifact',
    'client-too-old',
    'wrong-schema',
    'unknown-minimum',
  ])('refuses %s before fetching the archive', async (fault) => {
    const { options, pair, client, root, calls } = fixture('win32');
    switch (fault) {
      case 'unsigned':
        pair.client.signature = 'AAAA';
        break;
      case 'other-key':
        pair.client = sign(client, 'other');
        break;
      case 'different-source':
        pair.client = sign({ ...client, sourceSha: 'f'.repeat(40) });
        break;
      case 'different-artifact':
        pair.client = sign({
          ...client,
          artifacts: platformPayload().artifacts,
        });
        break;
      case 'client-too-old':
        pair.client = sign({ ...client, minClientProtocol: 9999 });
        break;
      case 'wrong-schema':
        pair.client = pair.host;
        break;
      case 'unknown-minimum':
        pair.client = sign({ ...client, minClientProtocol: undefined });
        break;
    }
    await expect(acquireHost(options)).rejects.toThrow(
      fault === 'client-too-old'
        ? /Update the Station app/
        : /manifest|protocol/i,
    );
    expect(calls).toHaveLength(2);
    expect(readdirSync(root)).toEqual([]);
  });
  test('checks launcher range independently of the client protocol', async () => {
    const { options, calls } = fixture('win32', {
      launcherProtocol: { min: 2, max: 3 },
    });
    await expect(acquireHost(options)).rejects.toThrow('desktop launcher');
    expect(calls).toHaveLength(2);
  });
  test('a forged pointer is refused before following a signed URL', async () => {
    const { options, pair, calls } = fixture('win32');
    pair.host.signature = 'AAAA';
    await expect(acquireHost(options)).rejects.toThrow('signature');
    expect(calls).toHaveLength(1);
  });
  test('policy refusal makes no network request', async () => {
    const { options, calls } = fixture('win32');
    await expect(
      acquireHost({ ...options, allowDownload: false }),
    ).rejects.toThrow('policy');
    expect(calls).toEqual([]);
  });
  test('a stale release is refused before downloading its archive', async () => {
    const { options, calls, root } = fixture('win32');
    recordAcceptedRelease(root, 'nightly', '0.7.0-nightly.13');
    await expect(acquireHost(options)).rejects.toThrow('older');
    expect(calls).toHaveLength(2);
  });
  test('same-size archive corruption leaves no installation', async () => {
    const { options, binary, root } = fixture('win32');
    const bytes = readFileSync(binary.archive);
    bytes[10] ^= 1;
    writeFileSync(binary.archive, bytes);
    await expect(acquireHost(options)).rejects.toThrow('verification');
    expect(readdirSync(root)).toEqual([]);
  });
  test('a failed companion request never falls back to v2', async () => {
    const { options, root } = fixture('win32');
    const download = options.download!;
    await expect(
      acquireHost({
        ...options,
        download: async (url, ...rest) => {
          if (url.endsWith('v3.json')) throw new Error('missing companion');
          await download(url, ...rest);
        },
      }),
    ).rejects.toThrow('missing companion');
    expect(existsSync(join(root, 'active'))).toBe(false);
  });
  test.each(Object.keys(files))(
    'requires %s before publication',
    async (missing) => {
      const { options, root } = fixture(
        'win32',
        {},
        Object.fromEntries(
          Object.entries(files).filter(([name]) => name !== missing),
        ),
      );
      await expect(acquireHost(options)).rejects.toThrow(missing.split('/')[1]);
      expect(readdirSync(root)).toEqual([]);
    },
  );
  test('checks archive provenance against both signed envelopes', async () => {
    const { options, root } = fixture('win32', { sourceSha: 'f'.repeat(40) });
    await expect(acquireHost(options)).rejects.toThrow(
      'version does not match',
    );
    expect(readdirSync(root)).toEqual([]);
  });
  test('rechecks the signature of the cached companion without fetching a replacement', async () => {
    const { options, root, calls } = fixture('win32');
    await acquireHost(options);
    const path = join(root, 'active/receipt.json');
    const receipt = JSON.parse(readFileSync(path, 'utf8'));
    receipt.client.signature = 'AAAA';
    writeFileSync(path, JSON.stringify(receipt));
    await expect(acquireHost(options)).rejects.toThrow('signature');
    expect(calls).toHaveLength(3);
  });
});

describe('developer host version (#6025)', () => {
  // The rolling pointer must never answer a pinned request. Any versioned
  // release serves this fixture's signed manifest, so a request for another
  // version meets a real signed release of the wrong version.
  function pinned(release: string) {
    const fx = fixture(process.platform, {}, files, release);
    const rolling = fx.options.download!;
    fx.options.download = async (url, path, limits) => {
      expect(url).not.toMatch(/portable-nightly\//);
      if (
        /\/releases\/download\/v[^/]+\/station-portable-nightly-manifest\.json$/.test(
          url,
        )
      ) {
        fx.calls.push(url);
        return writeFileSync(path, JSON.stringify(fx.pair.host));
      }
      return rolling(url, path, limits);
    };
    return fx;
  }
  const manifest = (release: string) =>
    `https://github.com/kontourai/station/releases/download/v${release}/station-portable-nightly-manifest.json`;

  test('installs the selected version from its versioned release and rechecks it offline', async () => {
    const { options, calls } = pinned(version);
    const selected = { ...options, version };
    expect(await acquireHost(selected)).toBe(version);
    expect(calls[0]).toBe(manifest(version));
    expect(calls).toHaveLength(3);
    expect(await acquireHost({ ...selected, allowDownload: false })).toBe(
      version,
    );
    expect(calls).toHaveLength(3);
  });

  test('refuses a signed release that is not the selected version', async () => {
    const { options, root, calls } = pinned(version);
    await expect(
      acquireHost({ ...options, version: '0.7.0-nightly.11' }),
    ).rejects.toThrow('not the selected version');
    // Refused on the signed manifest, before the companion or archive.
    expect(calls).toEqual([manifest('0.7.0-nightly.11')]);
    expect(existsSync(join(root, 'active'))).toBe(false);
  });

  test('an installed pin refuses another version offline and never offers an update', async () => {
    const { options } = pinned(version);
    expect(await acquireHost({ ...options, version })).toBe(version);
    await expect(
      acquireHost({
        ...options,
        allowDownload: false,
        version: '0.7.0-nightly.13',
      }),
    ).rejects.toThrow('not the selected version');
    await expect(
      prepareHostUpdate({ ...options, version }, { action: 'check' }),
    ).rejects.toThrow('does not update');
  });
});

describe('desktop host updates', () => {
  const next = '0.7.0-nightly.13';
  async function installed(platform = 'win32') {
    const live = fixture(platform);
    await acquireHost(live.options);
    const release = fixture(platform, {}, files, next);
    const options = { ...release.options, root: live.root };
    const unchanged = async () => {
      expect(readAcceptedRelease(live.root, 'nightly')).toEqual({
        state: 'recorded',
        version,
      });
      expect(await acquireHost({ ...live.options, allowDownload: false })).toBe(
        version,
      );
      expect(live.calls).toHaveLength(3);
      expect(
        readdirSync(live.root).some((name) => name.startsWith('.update-')),
      ).toBe(false);
    };
    return { live, release, options, unchanged };
  }

  test.each([...new Set([process.platform, 'win32'])])(
    'checks then stages %s without advancing the offline host',
    async (platform) => {
      const { options, release, unchanged } = await installed(platform);
      const result = await prepareHostUpdate(options, { action: 'check' });
      expect(result).toMatchObject({
        state: 'available',
        current: version,
        version: next,
      });
      if (result.state !== 'available') throw new Error('Expected update');
      expect(release.calls).toHaveLength(2);
      const stage = { action: 'stage' as const, offer: result.offer };
      const staged = await prepareHostUpdate(options, stage);
      expect(staged).toEqual({ ...result, state: 'staged' });
      expect(release.calls).toHaveLength(5);
      await unchanged();
      expect(await prepareHostUpdate(options, stage)).toEqual(staged);
      const offline = {
        ...options,
        download: async () => {
          throw new Error('offline');
        },
      };
      expect(await prepareHostUpdate(offline, { action: 'check' })).toEqual(
        staged,
      );
      await expect(
        prepareHostUpdate(offline, { ...stage, offer: '0'.repeat(64) }),
      ).rejects.toThrow('already staged');
      expect(release.calls).toHaveLength(5);
      const path = join(
        options.root,
        'staged/station/dist-server/command-station.js',
      );
      chmodSync(path, 0o600);
      appendFileSync(path, 'tampered');
      await expect(prepareHostUpdate(options, stage)).rejects.toThrow(
        'has changed',
      );
      await unchanged();
    },
  );

  test('a current host needs no archive, while a signed downgrade fails', async () => {
    const { live } = await installed();
    expect(await prepareHostUpdate(live.options, { action: 'check' })).toEqual({
      state: 'current',
      current: version,
    });
    expect(live.calls).toHaveLength(5);
    const stale = fixture('win32', {}, files, '0.7.0-nightly.11');
    await expect(
      prepareHostUpdate(
        { ...stale.options, root: live.root },
        { action: 'check' },
      ),
    ).rejects.toThrow('newer');
    expect(stale.calls).toHaveLength(2);
    expect(readAcceptedRelease(live.root, 'nightly')).toEqual({
      state: 'recorded',
      version,
    });
    expect(existsSync(join(live.root, 'staged'))).toBe(false);
  });

  test('holds a signed candidate requiring a newer app without downloading the archive', async () => {
    const { options, release, unchanged } = await installed();
    release.pair.client = sign({ ...release.client, minClientProtocol: 9999 });
    expect(await prepareHostUpdate(options, { action: 'check' })).toEqual({
      state: 'held',
      offer: expect.stringMatching(/^[a-f0-9]{64}$/),
      reason: 'app-first',
      message: 'Update the Station app first.',
      current: version,
      version: next,
    });
    expect(release.calls).toHaveLength(2);
    expect(existsSync(join(options.root, 'staged'))).toBe(false);
    await unchanged();
  });

  test('binds stage to the checked client requirement even when the version is republished', async () => {
    const { options, release, unchanged } = await installed();
    const result = await prepareHostUpdate(options, { action: 'check' });
    if (result.state !== 'available') throw new Error('Expected update');
    release.pair.client = sign({ ...release.client, minClientProtocol: 9999 });
    await expect(
      prepareHostUpdate(options, { action: 'stage', offer: result.offer }),
    ).rejects.toThrow('verified update changed');
    expect(release.calls).toHaveLength(4);
    expect(existsSync(join(options.root, 'staged'))).toBe(false);
    await unchanged();
  });

  test('never downloads a replacement for an unverified pair or denied policy', async () => {
    const { options, release, unchanged } = await installed();
    await expect(
      prepareHostUpdate(
        { ...options, allowDownload: false },
        { action: 'check' },
      ),
    ).rejects.toThrow('policy');
    expect(release.calls).toHaveLength(0);
    release.pair.client.signature = 'AAAA';
    await expect(
      prepareHostUpdate(options, { action: 'check' }),
    ).rejects.toThrow('signature');
    expect(release.calls).toHaveLength(2);
    await unchanged();
  });

  test('a partial or corrupt download leaves the existing installation available', async () => {
    const { options, release, unchanged } = await installed();
    const result = await prepareHostUpdate(options, { action: 'check' });
    if (result.state !== 'available') throw new Error('Expected update');
    writeFileSync(release.binary.archive, 'truncated');
    await expect(
      prepareHostUpdate(options, { action: 'stage', offer: result.offer }),
    ).rejects.toThrow('verification');
    expect(existsSync(join(options.root, 'staged'))).toBe(false);
    await unchanged();
  });
});

describe.skipIf(process.platform === 'win32')(
  'desktop host trial with the archive CLI',
  () => {
    const next = '0.7.0-nightly.14';
    async function staged() {
      const { root, options: current } = fixture(
        process.platform,
        {},
        files,
        version,
        await bundleLauncherFixtureCli(),
      );
      await acquireHost(current);
      const options = {
        ...fixture(process.platform, {}, files, next).options,
        root,
      };
      const found = await prepareHostUpdate(options, { action: 'check' });
      if (found.state !== 'available') throw new Error('Expected offer');
      const start = { action: 'begin' as const, offer: found.offer };
      await prepareHostUpdate(options, { action: 'stage', offer: found.offer });
      const home = temp('desktop-trial-home-');
      ensureStationHomeSchemaSync(home);
      mkdirSync(join(home, 'data'), { recursive: true });
      const dbPath = join(home, 'data', 'orchestration.sqlite');
      const db = new DatabaseSync(dbPath);
      db.exec(
        "CREATE TABLE facts(value TEXT); INSERT INTO facts VALUES('original')",
      );
      db.close();
      const mutate = () => {
        const trial = new DatabaseSync(dbPath);
        trial.exec("UPDATE facts SET value='trial'");
        trial.close();
        writeFileSync(join(home, '.station-home-schema.json'), '{"version":3}');
      };
      const value = () => {
        const store = new DatabaseSync(dbPath, { readOnly: true });
        try {
          return store.prepare('SELECT value FROM facts').get()?.value;
        } finally {
          store.close();
        }
      };
      const begin = async () => {
        const result = await activateHost(options, home, start);
        if (!('id' in result)) throw new Error('No trial');
        return result.id;
      };
      return { root, options, home, mutate, value, begin, start };
    }

    test('a stopped home is required and a changed offer cannot start a trial', async () => {
      const { root, options, home, begin, start } = await staged();
      await expect(
        activateHost(options, home, { ...start, offer: 'a'.repeat(64) }),
      ).rejects.toThrow(/changed/);
      const lease = acquireStationHomeRuntimeLease(home);
      try {
        await expect(begin()).rejects.toThrow(/inactive|stop every instance/);
      } finally {
        lease.release();
      }
      expect(readStationHomeRestoreMarker(home).kind).toBe('absent');
      expect(existsSync(join(root, 'trial.json'))).toBe(false);
      expect(await acquireHost(options)).toBe(version);
    });
    test('commits only the confirmed trial, keeps the previous host and advances the version floor', async () => {
      const { root, options, home, begin, mutate, value } = await staged();
      const id = await begin();
      expect(readStationHomeRestoreMarker(home)).toMatchObject({
        kind: 'present',
        marker: { fromRelease: { version }, targetRelease: { version: next } },
      });
      expect(readAcceptedRelease(root, 'nightly')).toMatchObject({ version });
      await expect(acquireHost(options)).rejects.toThrow(/pending/);
      await expect(
        activateHost(options, home, { action: 'commit', id: 'stale' }),
      ).rejects.toThrow(/Stale/);
      mutate();
      expect(
        await activateHost(options, home, { action: 'commit', id }),
      ).toMatchObject({ state: 'committed', current: next });
      expect(value()).toBe('trial');
      expect(readStationHomeRestoreMarker(home).kind).toBe('absent');
      expect(readAcceptedRelease(root, 'nightly')).toMatchObject({
        version: next,
      });
      expect(existsSync(join(root, 'previous/station/bin/station.mjs'))).toBe(
        true,
      );
      expect(await acquireHost(options)).toBe(next);
    });
    test('on interrupted startup restores the home schema and SQLite with the previous verified host', async () => {
      const { root, options, home, begin, mutate, value } = await staged();
      await begin();
      mutate();
      await expect(
        activateHost(options, temp('other-home-'), { action: 'recover' }),
      ).rejects.toThrow(/different/);
      expect(value()).toBe('trial');
      expect(
        await activateHost(options, home, { action: 'recover' }),
      ).toMatchObject({
        state: 'rolled-back',
        current: version,
        version: next,
      });
      expect(value()).toBe('original');
      expect(
        JSON.parse(
          readFileSync(join(home, '.station-home-schema.json'), 'utf8'),
        ),
      ).toEqual({ version: 2 });
      expect(readStationHomeRestoreMarker(home).kind).toBe('absent');
      expect(await acquireHost(options)).toBe(version);
      expect(readAcceptedRelease(root, 'nightly')).toMatchObject({ version });
      expect(await activateHost(options, home, { action: 'recover' })).toEqual({
        state: 'settled',
      });
    });
    test('finishes a rollback whose restore was done but not noted', async () => {
      const { root, options, home, begin, mutate, value } = await staged();
      const id = await begin();
      mutate();
      // What `recover` runs, ended before it could write its journal.
      const previous = join(root, 'previous', 'station');
      const restored = spawnSync(
        join(
          previous,
          'runtime',
          process.platform === 'win32' ? 'node.exe' : 'bin/node',
        ),
        [
          join(previous, 'bin', 'station.mjs'),
          'service',
          'update-home',
          'restore',
          `--backup-dir=${join(root, `.backup-${id}`)}`,
          `--base=${home}`,
        ],
        { encoding: 'utf8', windowsHide: true },
      );
      expect(restored.status, restored.stderr).toBe(0);
      expect(
        await activateHost(options, home, { action: 'recover' }),
      ).toMatchObject({ state: 'rolled-back', current: version });
      expect(value()).toBe('original');
      expect(readStationHomeRestoreMarker(home).kind).toBe('absent');
    });
    test('recovers a crash between directory renames without losing either signed host', async () => {
      const { root, options, home, begin, value } = await staged();
      await begin();
      const journal = join(root, 'trial.json');
      const record = JSON.parse(readFileSync(journal, 'utf8'));
      writeFileSync(journal, JSON.stringify({ ...record, phase: 'prepared' }));
      renameSync(join(root, 'active'), join(root, 'staged'));
      expect(
        await activateHost(options, home, { action: 'recover' }),
      ).toMatchObject({ state: 'rolled-back', current: version });
      expect(await acquireHost(options)).toBe(version);
      expect(value()).toBe('original');
      expect(
        await prepareHostUpdate(options, { action: 'check' }),
      ).toMatchObject({ state: 'staged', version: next });
    });
    test('an interrupted commit finishes forward and never restores over accepted data', async () => {
      const { root, options, home, begin, mutate, value } = await staged();
      await begin();
      mutate();
      const journal = join(root, 'trial.json');
      const record = JSON.parse(readFileSync(journal, 'utf8'));
      writeFileSync(journal, JSON.stringify({ ...record, phase: 'committed' }));
      expect(
        await activateHost(options, home, { action: 'recover' }),
      ).toMatchObject({ state: 'committed', current: next });
      expect(value()).toBe('trial');
      expect(await acquireHost(options)).toBe(next);
      expect(readAcceptedRelease(root, 'nightly')).toMatchObject({
        version: next,
      });
    });
    test('a missing backup keeps recovery closed, including the next boot', async () => {
      const { root, options, home, begin, mutate } = await staged();
      const id = await begin();
      mutate();
      renameSync(join(root, `.backup-${id}`), join(root, 'missing-backup'));
      await expect(
        activateHost(options, home, { action: 'recover' }),
      ).rejects.toThrow();
      expect(readStationHomeRestoreMarker(home)).toMatchObject({
        kind: 'present',
        marker: { restoreFailed: expect.anything() },
      });
      await expect(
        activateHost(options, home, { action: 'recover' }),
      ).rejects.toThrow(/needs attention/);
      await expect(acquireHost(options)).rejects.toThrow(/pending/);
    });
  },
);
