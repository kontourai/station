import {
  createHash,
  generateKeyPairSync,
  type KeyObject,
  sign,
} from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { afterEach, describe, expect, it } from 'vitest';
import { PORTABLE_SERVER_TARGETS } from '../../packages/shared/src/portable-server-targets.mjs';
import { spawnSyncBounded } from '../lib/bounded-capture.mjs';
import {
  assertOnlyExpectedAssets,
  CLIENT_MANIFEST_ASSET,
  createReleaseInventory,
  HOST_MANIFEST_PAYLOAD_ASSET,
  releaseVariants,
  signedHostManifestAsset,
  validateReleaseInventory,
} from '../lib/release-artifacts.mjs';
import { generateReleaseSboms } from '../lib/release-sbom-generation.mjs';
import { verifyTauriUpdaterSignature } from '../lib/tauri-updater-signature.mjs';
import {
  createWindowsReleaseSigningReceipt,
  windowsSigningReceiptAsset,
} from '../lib/windows-release-signing.mjs';

const roots: string[] = [];
const TAG = 'v1.2.3';
const SHA = 'a'.repeat(40);
const GENERATED_AT = '2026-07-25T12:00:00.000Z';
const RUNTIME_LIFECYCLE_PURL = 'pkg:npm/runtime-native@1.0.0';
const DEPENDENCY_LIFECYCLE = {
  digest: 'd'.repeat(64),
  purlsByScope: {
    portable: [RUNTIME_LIFECYCLE_PURL],
    desktop: [RUNTIME_LIFECYCLE_PURL],
    mobile: [RUNTIME_LIFECYCLE_PURL],
    container: [RUNTIME_LIFECYCLE_PURL],
  },
};
// Produced by @tauri-apps/cli 2.11.4:
// `tauri signer generate --ci` then `tauri signer sign payload`.
const TAURI_PUBLIC_KEY =
  'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDI0RDZDMTZGRTRGQzdBOTIKUldTU2V2emtiOEhXSkh5cnlwdDRHNnZrL3gwYlM4SHhuYmh0dmNlME1nZmZ2UmFCdnJWaHpZVGYK';
const TAURI_SIGNATURE =
  'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTU2V2emtiOEhXSlB4MVAybHkxcHJvSVZ1dkxVTlpQYzdnZUtSYzVESit6WjNXdEpxNkU0YmpxcnZ1cE9KVFIzRDNOclpvRlRtMjErY3pwWmIrbVhGWEtBSTE0L0w0TkFVPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzg0OTg4MTI0CWZpbGU6cGF5bG9hZApsbjdBTFM3SlRuZnp5bC9BbjdCdkxuNDhHTGNHUCtHTkZ2c2hhc1FLYzIwV0VUa0E1bVM5c2xiMGpRS0lBQUpKYnB6Z0ROQzBuTlhXOGthTmk1VkhDQT09Cg==';

function minisignPublicKey(publicKey: KeyObject, keyId: Buffer) {
  const der = publicKey.export({ format: 'der', type: 'spki' });
  const packet = Buffer.concat([
    Buffer.from('Ed'),
    keyId,
    der.subarray(der.length - 32),
  ]);
  const text = `untrusted comment: minisign public key: TEST\n${packet.toString('base64')}\n`;
  return Buffer.from(text).toString('base64');
}

function minisignSignature(
  payload: Buffer,
  privateKey: KeyObject,
  keyId: Buffer,
) {
  const signature = sign(
    null,
    createHash('blake2b512').update(payload).digest(),
    privateKey,
  );
  const trustedComment = 'timestamp:1784988124\tfile:test\tprehashed';
  const globalSignature = sign(
    null,
    Buffer.concat([signature, Buffer.from(trustedComment)]),
    privateKey,
  );
  const text = [
    'untrusted comment: signature from tauri secret key',
    Buffer.concat([Buffer.from('ED'), keyId, signature]).toString('base64'),
    `trusted comment: ${trustedComment}`,
    globalSignature.toString('base64'),
    '',
  ].join('\n');
  return Buffer.from(text).toString('base64');
}

function tamperGlobalSignature(encodedSignature: string) {
  const lines = Buffer.from(encodedSignature, 'base64')
    .toString('utf8')
    .trimEnd()
    .split('\n');
  const globalSignature = Buffer.from(lines[3], 'base64');
  globalSignature[0] ^= 1;
  lines[3] = globalSignature.toString('base64');
  return Buffer.from(`${lines.join('\n')}\n`).toString('base64');
}

/**
 * The host stream exactly as release.yml's host-manifest job stages it: the
 * five station-server archives and the schema v2 payload
 * `ecosystem-manifest.mjs assemble` wrote from their descriptors.
 */
function hostPayload(assetsDir: string) {
  return {
    schemaVersion: 2,
    channel: 'stable',
    version: '1.2.3',
    releaseTag: TAG,
    sourceSha: SHA,
    publishedAt: GENERATED_AT,
    nodeVersion: '24.21.0',
    launcherProtocol: { min: 1, max: 1 },
    artifacts: PORTABLE_SERVER_TARGETS.map(({ os, arch, format }) => {
      const name = `station-server-${os}-${arch}.${format}`;
      const bytes = readFileSync(join(assetsDir, name));
      return {
        os,
        arch,
        name,
        url: `https://github.com/kontourai/station/releases/download/${TAG}/${name}`,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        size: bytes.length,
        format,
      };
    }),
  };
}

function writeHostStream(assetsDir: string) {
  for (const { os, arch, format } of PORTABLE_SERVER_TARGETS)
    writeFileSync(
      join(assetsDir, `station-server-${os}-${arch}.${format}`),
      `host archive ${os}-${arch}\n`,
    );
  writeFileSync(
    join(assetsDir, HOST_MANIFEST_PAYLOAD_ASSET),
    `${JSON.stringify(hostPayload(assetsDir), null, 2)}\n`,
  );
}

type WindowsSigningMode = 'certificate' | 'unsigned';

/** Stage the receipt exactly as release.yml's desktop-windows job writes it. */
function writeWindowsSigningReceipt(
  assetsDir: string,
  mode: WindowsSigningMode,
) {
  const installer = `station-${TAG}-windows-x86_64.msi`;
  const installerSha256 = createHash('sha256')
    .update(readFileSync(join(assetsDir, installer)))
    .digest('hex');
  const signer = mode === 'certificate' ? 'A1'.repeat(20) : null;
  const receipt = createWindowsReleaseSigningReceipt({
    tag: TAG,
    sourceSha: SHA,
    mode,
    // The record release.yml's Authenticode observation step writes.
    observation: {
      installer: `D:\\a\\station\\bundle\\msi\\Station_1.2.3_x64_en-US.msi`,
      installerSha256,
      authenticodeStatus: mode === 'certificate' ? 'Valid' : 'NotSigned',
      statusMessage: null,
      signerThumbprint: signer,
    },
    expectedThumbprint: signer,
    installer,
    installerSha256,
  });
  writeFileSync(
    join(assetsDir, windowsSigningReceiptAsset(TAG)),
    `${JSON.stringify(receipt, null, 2)}\n`,
  );
}

function fixture(windowsSigning: WindowsSigningMode = 'unsigned') {
  const root = mkdtempSync(join(tmpdir(), 'station-release-artifacts-'));
  roots.push(root);
  const assetsDir = join(root, 'assets');
  const fragmentsDir = join(root, 'fragments');
  mkdirSync(assetsDir);
  mkdirSync(fragmentsDir);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const keyId = Buffer.from('12345678');
  const updaterPublicKey = minisignPublicKey(publicKey, keyId);
  writeFileSync(
    join(assetsDir, 'station-updater-public-key.txt'),
    `${updaterPublicKey}\n`,
  );
  const variants = releaseVariants(TAG) as Array<{
    id: string;
    platform: string;
    files: string[];
  }>;
  for (const variant of variants) {
    for (const name of variant.files) {
      if (name.endsWith('.sig')) continue;
      const payload = Buffer.from(`${name}\n`);
      writeFileSync(join(assetsDir, name), payload);
      if (variant.files.includes(`${name}.sig`)) {
        writeFileSync(
          join(assetsDir, `${name}.sig`),
          minisignSignature(payload, privateKey, keyId),
        );
      }
    }
  }
  writeHostStream(assetsDir);
  writeWindowsSigningReceipt(assetsDir, windowsSigning);
  const portableSha = createHash('sha256')
    .update(readFileSync(join(assetsDir, 'station-portable.tar.gz')))
    .digest('hex');
  const portableChecksum = `${portableSha}  station-portable.tar.gz\n`;
  writeFileSync(
    join(assetsDir, 'station-portable.tar.gz.sha256'),
    portableChecksum,
  );
  writeFileSync(
    join(assetsDir, 'station-release-ring-stable.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      channel: 'stable',
      prerelease: false,
      ref: TAG,
      sha: SHA,
      createdAt: GENERATED_AT,
      archive: {
        name: 'station-portable.tar.gz',
        sha256: portableSha,
      },
      checksum: {
        name: 'station-portable.tar.gz.sha256',
        sha256: createHash('sha256').update(portableChecksum).digest('hex'),
      },
    })}\n`,
  );
  const container = {
    image: 'ghcr.io/kontourai/station',
    digest: `sha256:${'b'.repeat(64)}`,
    sha: SHA,
    tag: TAG,
    createdAt: GENERATED_AT,
    platforms: ['linux/amd64', 'linux/arm64'],
    tags: [TAG, '1.2.3', `sha-${SHA}`, 'latest'],
  };
  const containerDescriptor = join(assetsDir, 'station-container-release.json');
  writeFileSync(containerDescriptor, `${JSON.stringify(container)}\n`);
  const subjectsByScope = Object.fromEntries(
    ['portable', 'desktop', 'mobile'].map((scope) => [
      scope,
      variants
        .filter((variant) =>
          scope === 'portable'
            ? variant.id === 'portable-server'
            : scope === 'desktop'
              ? ['macos', 'windows', 'linux'].includes(variant.platform)
              : ['android', 'ios'].includes(variant.platform),
        )
        .flatMap((variant) =>
          variant.files.map((name) => ({
            name,
            variant: variant.id,
            sha256: createHash('sha256')
              .update(readFileSync(join(assetsDir, name)))
              .digest('hex'),
          })),
        ),
    ]),
  );
  const fragments = {
    npm: join(fragmentsDir, 'npm.fragment.json'),
    rust: join(fragmentsDir, 'rust.fragment.json'),
    container: join(fragmentsDir, 'container.fragment.json'),
  };
  writeFileSync(
    fragments.npm,
    '{"components":[{"name":"runtime-native","purl":"pkg:npm/runtime-native@1.0.0","version":"1.0.0"}],"predicate":"runtime","source":"npm"}',
  );
  writeFileSync(
    fragments.rust,
    '{"components":[],"predicate":"native","source":"rust"}',
  );
  writeFileSync(
    fragments.container,
    '{"components":[{"name":"bash","purl":"pkg:deb/debian/bash@5.2","version":"5.2"},{"name":"runtime-native","purl":"pkg:npm/runtime-native@1.0.0","version":"1.0.0"}],"predicate":"image","source":"container"}',
  );
  const context = {
    tag: TAG,
    version: '1.2.3',
    sourceSha: SHA,
    generatedAt: GENERATED_AT,
    channel: 'stable',
    dependencyLifecycle: DEPENDENCY_LIFECYCLE,
    container,
    subjectsByScope,
  };
  // release.yml hands this same file to both generate-release-sboms.mjs and
  // `release-artifacts.mjs assemble --sbom-context`.
  const sbomContext = join(fragmentsDir, 'context.json');
  writeFileSync(sbomContext, `${JSON.stringify(context)}\n`);
  generateReleaseSboms({ assetsDir, fragmentsDir, context, fragments });
  return { assetsDir, containerDescriptor, updaterPublicKey, sbomContext };
}

function createFixtureInventory(windowsSigning?: WindowsSigningMode) {
  const { sbomContext: _sbomContext, ...files } = fixture(windowsSigning);
  return {
    ...files,
    inventory: createReleaseInventory({
      tag: TAG,
      sourceSha: SHA,
      generatedAt: GENERATED_AT,
      dependencyLifecycle: DEPENDENCY_LIFECYCLE,
      ...files,
    }),
  };
}

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe('release artifact inventory', () => {
  it('assembles every required variant, sidecar, and immutable container', () => {
    const { assetsDir, inventory, updaterPublicKey } = createFixtureInventory();

    expect(inventory).toMatchObject({
      schemaVersion: 2,
      tag: TAG,
      version: '1.2.3',
      sourceSha: SHA,
      channel: 'stable',
      container: {
        image: 'ghcr.io/kontourai/station',
        digest: `sha256:${'b'.repeat(64)}`,
        platforms: ['linux/amd64', 'linux/arm64'],
      },
    });
    expect(inventory.variants.map((variant) => variant.id)).toEqual(
      releaseVariants(TAG).map((variant) => variant.id),
    );
    expect(inventory.assets).toHaveLength(34);
    for (const ext of ['deb', 'rpm']) {
      expect(inventory.assets).toContainEqual(
        expect.objectContaining({
          name: `station-${TAG}-linux-x86_64.${ext}`,
          role: 'primary',
          variantId: `linux-x86_64-${ext}`,
        }),
      );
    }
    expect(inventory.assets).toContainEqual(
      expect.objectContaining({
        name: 'station-updater-public-key.txt',
        role: 'updater-public-key',
      }),
    );
    expect((inventory as any).sboms.map((sbom: any) => sbom.scope)).toEqual([
      'portable',
      'desktop',
      'mobile',
      'container',
    ]);
    expect(inventory.dependencyLifecycle).toEqual(DEPENDENCY_LIFECYCLE);
    expect((inventory as any).sboms).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scope: 'portable',
          dependencyLifecycle: {
            digest: DEPENDENCY_LIFECYCLE.digest,
            purls: [RUNTIME_LIFECYCLE_PURL],
          },
        }),
      ]),
    );
    expect(inventory.assets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'portable-checksum' }),
        expect.objectContaining({ role: 'release-ring' }),
        expect.objectContaining({ role: 'container-descriptor' }),
      ]),
    );
    expect(() =>
      validateReleaseInventory(inventory, {
        assetsDir,
        updaterPublicKey,
      }),
    ).not.toThrow();
  });

  it.each([
    [
      'unknown top-level property',
      (inventory: any) => (inventory.extra = true),
    ],
    [
      'unknown nested property',
      (inventory: any) => (inventory.assets[0].extra = true),
    ],
    ['missing required variant', (inventory: any) => inventory.variants.pop()],
    [
      'duplicate variant',
      (inventory: any) => inventory.variants.push(inventory.variants[0]),
    ],
    [
      'mismatched source SHA',
      (inventory: any) => (inventory.sourceSha = 'short'),
    ],
    [
      'invalid checksum',
      (inventory: any) => (inventory.assets[0].sha256 = 'nope'),
    ],
    [
      'missing required lifecycle binding',
      (inventory: any) => delete inventory.dependencyLifecycle,
    ],
    [
      'false distributable signing claim',
      (inventory: any) => {
        inventory.variants.find(
          (variant: any) => variant.id === 'ios-device',
        ).platformSigning.state = 'unsigned';
      },
    ],
    [
      'missing updater signature',
      (inventory: any) => {
        inventory.assets = inventory.assets.filter(
          (asset: any) => asset.role !== 'updater-signature',
        );
      },
    ],
    [
      'container digest drift',
      (inventory: any) =>
        (inventory.container.digest = `sha256:${'c'.repeat(64)}`),
    ],
  ])('fails closed for %s', (_label, mutate) => {
    const { assetsDir, inventory, updaterPublicKey } = createFixtureInventory();
    mutate(inventory);
    expect(() =>
      validateReleaseInventory(inventory, { assetsDir, updaterPublicKey }),
    ).toThrow('Invalid release artifact inventory');
  });

  it('assembles and validates through the CLI exactly as release.yml invokes it (#2783)', () => {
    const { assetsDir, containerDescriptor, sbomContext } = fixture();
    const updaterKeyFile = join(assetsDir, 'station-updater-public-key.txt');
    const output = join(assetsDir, 'station-release-inventory.json');
    const cli = resolve(import.meta.dirname, '../release-artifacts.mjs');
    const run = (args: string[]) =>
      spawnSyncBounded(process.execPath, [cli, ...args], {
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, TAURI_SIGNING_PUBLIC_KEY: '' },
      });

    const assemble = run([
      'assemble',
      '--assets-dir',
      assetsDir,
      '--output',
      output,
      '--tag',
      TAG,
      '--sha',
      SHA,
      '--generated-at',
      GENERATED_AT,
      '--sbom-context',
      sbomContext,
      '--container-descriptor',
      containerDescriptor,
      '--updater-public-key',
      updaterKeyFile,
    ]);
    expect(assemble.stderr).toBe('');
    expect(assemble.status).toBe(0);
    const inventory = JSON.parse(readFileSync(output, 'utf8'));
    expect(inventory.dependencyLifecycle).toEqual(DEPENDENCY_LIFECYCLE);

    const validate = run([
      'validate',
      '--assets-dir',
      assetsDir,
      '--inventory',
      output,
      '--container-descriptor',
      containerDescriptor,
      '--updater-public-key',
      updaterKeyFile,
    ]);
    expect(validate.stderr).toBe('');
    expect(validate.status).toBe(0);
  });

  it('fails when uploaded bytes differ from the assembled checksum', () => {
    const { assetsDir, inventory, updaterPublicKey } = createFixtureInventory();
    writeFileSync(join(assetsDir, inventory.assets[0].name), 'tampered\n');
    expect(() =>
      validateReleaseInventory(inventory, { assetsDir, updaterPublicKey }),
    ).toThrow('checksum mismatch');
  });

  it('rejects unexpected upload extras', () => {
    const { assetsDir } = createFixtureInventory();
    writeFileSync(join(assetsDir, 'station-untracked.txt'), 'unexpected\n');
    expect(() => assertOnlyExpectedAssets(assetsDir, TAG)).toThrow(
      'unexpected asset station-untracked.txt',
    );
  });

  it('rejects symlinked release assets and cross-scope SBOM subjects', () => {
    const { assetsDir, inventory, updaterPublicKey } = createFixtureInventory();
    const target = join(assetsDir, 'payload-target');
    writeFileSync(
      target,
      readFileSync(join(assetsDir, 'station-portable.tar.gz')),
    );
    rmSync(join(assetsDir, 'station-portable.tar.gz'));
    symlinkSync(target, join(assetsDir, 'station-portable.tar.gz'));
    expect(() =>
      validateReleaseInventory(inventory, { assetsDir, updaterPublicKey }),
    ).toThrow('not a regular file');

    rmSync(join(assetsDir, 'station-portable.tar.gz'));
    writeFileSync(
      join(assetsDir, 'station-portable.tar.gz'),
      readFileSync(target),
    );
    (inventory as any).sboms[0].subjects = (inventory as any).sboms[1].subjects;
    expect(() =>
      validateReleaseInventory(inventory, { assetsDir, updaterPublicKey }),
    ).toThrow('SBOM artifact subjects do not match the release inventory');
  });
});

describe('release artifact inventory: Windows Authenticode state (#3591)', () => {
  const windowsVariant = (inventory: any) =>
    inventory.variants.find((variant: any) => variant.id === 'windows-x86_64');

  it('records an unsigned MSI as an explicit unsigned claim from its receipt', () => {
    const { assetsDir, inventory, updaterPublicKey } =
      createFixtureInventory('unsigned');
    expect(windowsVariant(inventory)).toMatchObject({
      distribution: 'distributable',
      platformSigning: { state: 'unsigned', proof: 'not-applicable' },
      updaterSigning: { state: 'signed', proof: 'tauri-updater-signature' },
    });
    expect(inventory.assets).toContainEqual(
      expect.objectContaining({
        name: windowsSigningReceiptAsset(TAG),
        role: 'platform-signing-receipt',
      }),
    );
    expect(() =>
      validateReleaseInventory(inventory, { assetsDir, updaterPublicKey }),
    ).not.toThrow();
  });

  it('records a verified Authenticode signature as the signed claim', () => {
    const { assetsDir, inventory, updaterPublicKey } =
      createFixtureInventory('certificate');
    expect(windowsVariant(inventory).platformSigning).toEqual({
      state: 'signed',
      proof: 'platform-signature',
    });
    expect(() =>
      validateReleaseInventory(inventory, { assetsDir, updaterPublicKey }),
    ).not.toThrow();
  });

  it.each([
    [
      'an unsigned MSI claimed as signed',
      'unsigned' as const,
      (inventory: any) =>
        (windowsVariant(inventory).platformSigning = {
          state: 'signed',
          proof: 'platform-signature',
        }),
    ],
    [
      'a signed MSI claimed as unsigned',
      'certificate' as const,
      (inventory: any) =>
        (windowsVariant(inventory).platformSigning = {
          state: 'unsigned',
          proof: 'not-applicable',
        }),
    ],
    [
      'an unsigned Windows updater',
      'unsigned' as const,
      (inventory: any) =>
        (windowsVariant(inventory).updaterSigning = {
          state: 'unsigned',
          proof: 'not-applicable',
        }),
    ],
    [
      'an unsigned claim with an invented proof',
      'unsigned' as const,
      (inventory: any) =>
        (windowsVariant(inventory).platformSigning = {
          state: 'unsigned',
          proof: 'platform-signature',
        }),
    ],
  ])('refuses %s', (_label, mode, mutate) => {
    const { assetsDir, inventory, updaterPublicKey } =
      createFixtureInventory(mode);
    mutate(inventory);
    expect(() =>
      validateReleaseInventory(inventory, { assetsDir, updaterPublicKey }),
    ).toThrow('Invalid release artifact inventory');
  });

  it('refuses a receipt that does not bind the shipped MSI bytes', () => {
    const { assetsDir, inventory, updaterPublicKey } =
      createFixtureInventory('unsigned');
    const receiptFile = join(assetsDir, windowsSigningReceiptAsset(TAG));
    const receipt = JSON.parse(readFileSync(receiptFile, 'utf8'));
    receipt.installerSha256 = 'f'.repeat(64);
    writeFileSync(receiptFile, `${JSON.stringify(receipt, null, 2)}\n`);
    const entry = inventory.assets.find(
      (asset: any) => asset.name === windowsSigningReceiptAsset(TAG),
    ) as { sha256: string };
    entry.sha256 = createHash('sha256')
      .update(readFileSync(receiptFile))
      .digest('hex');
    expect(() =>
      validateReleaseInventory(inventory, { assetsDir, updaterPublicKey }),
    ).toThrow('signing receipt does not bind this release installer');
  });

  it.each([
    ['unsigned' as const, true],
    ['certificate' as const, false],
  ])(
    'discloses a %s Windows MSI in the draft release notes through the CLI: %s',
    (mode, disclosed) => {
      const { assetsDir, containerDescriptor, sbomContext } = fixture(mode);
      const output = join(assetsDir, 'station-release-inventory.json');
      const notes = join(assetsDir, '..', 'notes.md');
      const cli = resolve(import.meta.dirname, '../release-artifacts.mjs');
      const run = (args: string[]) =>
        spawnSyncBounded(process.execPath, [cli, ...args], {
          encoding: 'utf8',
          windowsHide: true,
          env: { ...process.env, TAURI_SIGNING_PUBLIC_KEY: '' },
        });
      const assemble = run([
        'assemble',
        '--assets-dir',
        assetsDir,
        '--output',
        output,
        '--tag',
        TAG,
        '--sha',
        SHA,
        '--generated-at',
        GENERATED_AT,
        '--sbom-context',
        sbomContext,
        '--container-descriptor',
        containerDescriptor,
        '--updater-public-key',
        join(assetsDir, 'station-updater-public-key.txt'),
      ]);
      expect(assemble.status, assemble.stderr).toBe(0);
      const draft = run([
        'draft-notes',
        '--inventory',
        output,
        '--output',
        notes,
      ]);
      expect(draft.status, draft.stderr).toBe(0);
      const body = readFileSync(notes, 'utf8');
      expect(body.startsWith('Validated release inventory;')).toBe(true);
      expect(body.includes('is not Authenticode-signed yet (#3591)')).toBe(
        disclosed,
      );
      expect(body.includes(windowsSigningReceiptAsset(TAG))).toBe(disclosed);
    },
  );

  it('refuses to assemble without the Windows signing receipt', () => {
    const { sbomContext: _sbomContext, ...files } = fixture('unsigned');
    rmSync(join(files.assetsDir, windowsSigningReceiptAsset(TAG)));
    expect(() =>
      createReleaseInventory({
        tag: TAG,
        sourceSha: SHA,
        generatedAt: GENERATED_AT,
        dependencyLifecycle: DEPENDENCY_LIFECYCLE,
        ...files,
      }),
    ).toThrow(`missing ${windowsSigningReceiptAsset(TAG)}`);
  });
});

describe('release artifact inventory: the host stream (#2959)', () => {
  const RELEASE_KEY_ID = 'station-portable-release-2026-09';

  /** A key table pinning a test key under the release key id, and its signer. */
  function testKeys(root: string) {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const table = join(root, 'keys.json');
    writeFileSync(
      table,
      JSON.stringify({
        keys: [
          {
            keyId: RELEASE_KEY_ID,
            algorithm: 'ed25519',
            publicKeySpkiPem: publicKey.export({ type: 'spki', format: 'pem' }),
            channels: ['stable'],
          },
        ],
      }),
    );
    return { table, privateKey };
  }

  function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value && typeof value === 'object')
      return `{${Object.keys(value)
        .sort()
        .map(
          (key) =>
            `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
        )
        .join(',')}}`;
    return JSON.stringify(value);
  }

  function attachSignedManifest(
    assetsDir: string,
    privateKey: KeyObject,
    payload: unknown,
  ) {
    const name =
      (payload as { schemaVersion: number }).schemaVersion === 3
        ? CLIENT_MANIFEST_ASSET
        : signedHostManifestAsset(TAG);
    writeFileSync(
      join(assetsDir, name),
      JSON.stringify({
        schemaVersion: 1,
        algorithm: 'ed25519',
        keyId: RELEASE_KEY_ID,
        payload,
        signature: sign(
          null,
          Buffer.from(canonical(payload)),
          privateKey,
        ).toString('base64'),
      }),
    );
    return name;
  }

  it('inventories every host archive and the payload that signs their bytes', () => {
    const { inventory } = createFixtureInventory();
    const roles = inventory.assets
      .filter((asset) => asset.role.startsWith('host-'))
      .map(({ name, role }) => `${role}:${name}`);
    expect(roles.sort()).toEqual([
      'host-archive:station-server-darwin-arm64.tar.gz',
      'host-archive:station-server-darwin-x64.tar.gz',
      'host-archive:station-server-linux-arm64.tar.gz',
      'host-archive:station-server-linux-x64.tar.gz',
      'host-archive:station-server-win32-x64.zip',
      'host-manifest-payload:station-server-manifest-payload.json',
    ]);
  });

  it.each([
    [
      'names another release',
      (payload: any) => {
        payload.version = '1.2.4';
        payload.releaseTag = 'v1.2.4';
      },
      'host manifest payload does not name this release',
    ],
    [
      'signs other bytes for an archive',
      (payload: any) => (payload.artifacts[0].sha256 = 'e'.repeat(64)),
      'host manifest payload does not sign station-server-darwin-arm64.tar.gz',
    ],
    [
      'has the wrong size for an archive',
      (payload: any) => (payload.artifacts[4].size += 1),
      'host manifest payload has the wrong size for station-server-win32-x64.zip',
    ],
    [
      'points an archive outside this release',
      (payload: any) =>
        (payload.artifacts[1].url = payload.artifacts[1].url.replace(
          `/${TAG}/`,
          '/portable-stable/',
        )),
      'host manifest payload names station-server-darwin-x64.tar.gz outside v1.2.3',
    ],
    [
      'drops a target',
      (payload: any) => payload.artifacts.pop(),
      'host manifest payload does not cover every host archive',
    ],
  ])('refuses a payload that %s', (_label, mutate, message) => {
    const files = fixture();
    const path = join(files.assetsDir, HOST_MANIFEST_PAYLOAD_ASSET);
    const payload = JSON.parse(readFileSync(path, 'utf8'));
    mutate(payload);
    writeFileSync(path, JSON.stringify(payload));
    expect(() =>
      createReleaseInventory({
        tag: TAG,
        sourceSha: SHA,
        generatedAt: GENERATED_AT,
        dependencyLifecycle: DEPENDENCY_LIFECYCLE,
        ...files,
      }),
    ).toThrow(message);
  });

  it('refuses a corrupted host archive by its inventoried checksum', () => {
    const { assetsDir, inventory, updaterPublicKey } = createFixtureInventory();
    const archive = join(assetsDir, 'station-server-linux-x64.tar.gz');
    const bytes = readFileSync(archive);
    bytes[0] ^= 1;
    writeFileSync(archive, bytes);
    expect(() =>
      validateReleaseInventory(inventory, { assetsDir, updaterPublicKey }),
    ).toThrow('checksum mismatch: station-server-linux-x64.tar.gz');
  });

  it('binds the client manifest to the verified release and rejects a separately signed mismatch', () => {
    const { assetsDir, inventory, updaterPublicKey } = createFixtureInventory();
    const { table, privateKey } = testKeys(join(assetsDir, '..'));
    const payload = JSON.parse(
      readFileSync(join(assetsDir, HOST_MANIFEST_PAYLOAD_ASSET), 'utf8'),
    );
    const client = { ...payload, schemaVersion: 3, minClientProtocol: 1 };
    const check = () =>
      validateReleaseInventory(inventory, {
        assetsDir,
        updaterPublicKey,
        manifestKeys: table,
      });
    attachSignedManifest(assetsDir, privateKey, client);
    expect(check).toThrow('lacks its signed host manifest');
    attachSignedManifest(assetsDir, privateKey, payload);
    expect(check).not.toThrow();
    expect(() =>
      assertOnlyExpectedAssets(assetsDir, TAG, {
        allowSignedHostManifest: true,
      }),
    ).not.toThrow();
    attachSignedManifest(assetsDir, privateKey, {
      ...client,
      sourceSha: 'e'.repeat(40),
    });
    expect(check).toThrow('client manifest differs');
  });

  it('admits the signed manifest only when it verifies and signs the staged payload', () => {
    const { assetsDir, inventory, updaterPublicKey } = createFixtureInventory();
    const { table, privateKey } = testKeys(join(assetsDir, '..'));
    const payload = JSON.parse(
      readFileSync(join(assetsDir, HOST_MANIFEST_PAYLOAD_ASSET), 'utf8'),
    );
    const name = attachSignedManifest(assetsDir, privateKey, payload);
    expect(name).toBe('station-portable-stable-manifest.json');
    expect(() =>
      validateReleaseInventory(inventory, {
        assetsDir,
        updaterPublicKey,
        manifestKeys: table,
      }),
    ).not.toThrow();
    expect(() =>
      assertOnlyExpectedAssets(assetsDir, TAG, {
        allowSignedHostManifest: true,
      }),
    ).not.toThrow();
    // release.yml's own assembly never admits it: it must not exist yet.
    expect(() => assertOnlyExpectedAssets(assetsDir, TAG)).toThrow(
      `unexpected asset ${name}`,
    );
    // The same envelope against the real pinned table: the test key is not
    // the release key, so it does not verify.
    expect(() =>
      validateReleaseInventory(inventory, { assetsDir, updaterPublicKey }),
    ).toThrow(`${name} does not verify: manifest signature did not verify`);
    // A validly signed manifest for another payload is refused.
    attachSignedManifest(assetsDir, privateKey, {
      ...payload,
      publishedAt: '2026-07-26T12:00:00.000Z',
    });
    expect(() =>
      validateReleaseInventory(inventory, {
        assetsDir,
        updaterPublicKey,
        manifestKeys: table,
      }),
    ).toThrow(`${name} does not sign the staged host manifest payload`);
  });

  it("admits only this ring's signed manifest name", () => {
    const { assetsDir } = createFixtureInventory();
    writeFileSync(
      join(assetsDir, 'station-portable-preview-manifest.json'),
      '{}\n',
    );
    expect(() =>
      assertOnlyExpectedAssets(assetsDir, TAG, {
        allowSignedHostManifest: true,
      }),
    ).toThrow('unexpected asset station-portable-preview-manifest.json');
    // A candidate is the Stable ring, so it signs the Stable manifest name.
    expect(signedHostManifestAsset('v1.2.3-rc.4')).toBe(
      signedHostManifestAsset('v1.2.3'),
    );
    expect(() => signedHostManifestAsset('v1.2.3-preview.4')).toThrow(
      'is not a vX.Y.Z or vX.Y.Z-rc.N release tag',
    );
  });
});

describe('Tauri updater signatures', () => {
  it('verifies a signature emitted by the current Tauri CLI', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-tauri-signature-'));
    roots.push(root);
    const updater = join(root, 'payload');
    const signature = join(root, 'payload.sig');
    writeFileSync(updater, 'payload\n');
    writeFileSync(signature, TAURI_SIGNATURE);

    expect(() =>
      verifyTauriUpdaterSignature({
        updater,
        signature,
        updaterPublicKey: TAURI_PUBLIC_KEY,
      }),
    ).not.toThrow();
  });

  it.each([
    ['empty signature', ''],
    ['arbitrary bytes', 'not-a-signature'],
    ['tampered global signature', tamperGlobalSignature(TAURI_SIGNATURE)],
  ])('rejects %s', (_label, signatureBytes) => {
    const root = mkdtempSync(join(tmpdir(), 'station-tauri-signature-'));
    roots.push(root);
    const updater = join(root, 'payload');
    const signature = join(root, 'payload.sig');
    writeFileSync(updater, 'payload\n');
    writeFileSync(signature, signatureBytes);
    expect(() =>
      verifyTauriUpdaterSignature({
        updater,
        signature,
        updaterPublicKey: TAURI_PUBLIC_KEY,
      }),
    ).toThrow('Invalid release artifact inventory');
  });

  it('rejects updater tampering and a wrong updater key', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-tauri-signature-'));
    roots.push(root);
    const updater = join(root, 'payload');
    const signature = join(root, 'payload.sig');
    writeFileSync(updater, 'tampered\n');
    writeFileSync(signature, TAURI_SIGNATURE);
    expect(() =>
      verifyTauriUpdaterSignature({
        updater,
        signature,
        updaterPublicKey: TAURI_PUBLIC_KEY,
      }),
    ).toThrow('does not verify');

    const { publicKey } = generateKeyPairSync('ed25519');
    expect(() =>
      verifyTauriUpdaterSignature({
        updater,
        signature,
        updaterPublicKey: minisignPublicKey(publicKey, Buffer.from('87654321')),
      }),
    ).toThrow('unexpected updater key');
  });
});

describe('release artifact schema', () => {
  it('accepts the runtime-generated inventory', () => {
    const { inventory } = createFixtureInventory();
    const schemaPath = resolve('schemas/release-artifact-manifest.schema.json');
    const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
    const validate = new Ajv2020({
      formats: { 'date-time': true },
    }).compile(schema);

    expect(validate(inventory), JSON.stringify(validate.errors)).toBe(true);
  });
});
