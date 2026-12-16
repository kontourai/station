import { generateKeyPairSync } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  readAcceptedRelease,
  recordAcceptedRelease,
} from '../../packages/shared/src/prebuilt-archive.js';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { acquireHost, prepareHostUpdate } from '../desktop-host/installer.js';
import { buildPrebuiltArchive } from './fixtures/prebuilt-archive.js';
import {
  platformPayload,
  signEnvelope,
} from './fixtures/release-manifest-v2.js';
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
