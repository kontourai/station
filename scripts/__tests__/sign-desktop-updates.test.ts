import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { assertProtectedSigningEnvironment } from '../check-signing-environment.mjs';
import {
  fetchUpdateSigner,
  lockedSignerPackages,
} from '../fetch-update-signer.mjs';
import { loadDesktopUpdaterKeys } from '../lib/desktop-updater-keys.mjs';
import { createNativeReleaseConfig } from '../lib/native-release-config.mjs';
import { verifyTauriUpdaterSignature } from '../lib/tauri-updater-signature.mjs';
import {
  desktopUpdateArchives,
  signDesktopUpdates,
} from '../sign-desktop-updates.mjs';

const root = resolve(import.meta.dirname, '../..');
const TAG = 'v9.8.7-rc.1';

/** Throwaway keys from the real Tauri signer; deleted with the directory. */
describe('signing desktop updates for Stable', () => {
  // Both trackers remove their directories, keys included, if a test fails.
  const makeSharedDir = trackTempDirs({ lifetime: 'file' });
  const makeTempDir = trackTempDirs();
  let work: string;
  let keysFile: string;
  let artifactsRoot: string;
  let outputDir: string;
  const env = (channel: string, password = `${channel}-password`) => ({
    ...process.env,
    // The secret holds the key itself, as the signer requires: not a path.
    TAURI_SIGNING_PRIVATE_KEY: readFileSync(
      join(work, `${channel}.key`),
      'utf8',
    ).trim(),
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password,
  });
  const publicKey = (channel: string) =>
    readFileSync(join(work, `${channel}.key.pub`), 'utf8').trim();
  const writeKeys = (stable: unknown, nightly: unknown) =>
    writeFileSync(
      keysFile,
      JSON.stringify({
        schemaVersion: 1,
        channels: {
          stable: { publicKey: stable },
          nightly: { publicKey: nightly },
        },
      }),
    );

  beforeAll(() => {
    work = makeSharedDir('station-sign-updates-');
    keysFile = join(work, 'keys.json');
    for (const channel of ['stable', 'nightly']) {
      const made = spawnSync(
        process.platform === 'win32' ? 'npx.cmd' : 'npx',
        [
          '--no',
          'tauri',
          'signer',
          'generate',
          '--ci',
          '--password',
          `${channel}-password`,
          '--write-keys',
          join(work, `${channel}.key`),
        ],
        { cwd: root, encoding: 'utf8', windowsHide: true },
      );
      expect(made.status, made.stderr).toBe(0);
    }
  }, 60_000);
  beforeEach(() => {
    writeKeys(publicKey('stable'), publicKey('nightly'));
    artifactsRoot = makeTempDir('station-sign-updates-artifacts-');
    outputDir = makeTempDir('station-sign-updates-output-');
    for (const { artifact, archive } of desktopUpdateArchives(TAG)) {
      mkdirSync(join(artifactsRoot, artifact));
      writeFileSync(
        join(artifactsRoot, artifact, archive),
        `bytes of ${archive}`,
      );
    }
  });
  const run = (options: object = {}) =>
    signDesktopUpdates({
      artifactsRoot,
      outputDir,
      tag: TAG,
      signer: join(root, 'node_modules/@tauri-apps/cli/tauri.js'),
      keysFile,
      env: env('stable'),
      ...options,
    });

  test('signs every archive for its version with the Stable key only', () => {
    const names = run();
    expect(names).toEqual(
      desktopUpdateArchives(TAG).map(({ archive }) => `${archive}.sig`),
    );
    expect(readdirSync(outputDir).sort()).toEqual([...names].sort());
    for (const { artifact, archive } of desktopUpdateArchives(TAG)) {
      const pair = {
        updater: join(artifactsRoot, artifact, archive),
        signature: join(outputDir, `${archive}.sig`),
      };
      verifyTauriUpdaterSignature({
        ...pair,
        updaterPublicKey: publicKey('stable'),
      });
      expect(() =>
        verifyTauriUpdaterSignature({
          ...pair,
          updaterPublicKey: publicKey('nightly'),
        }),
      ).toThrow(/unexpected updater key/);
      expect(
        Buffer.from(readFileSync(pair.signature, 'utf8'), 'base64').toString(),
      ).toContain('9.8.7');
    }
  }, 60_000);

  test("refuses Nightly's key and writes nothing", () => {
    expect(() => run({ env: env('nightly') })).toThrow(
      /unexpected updater key/,
    );
    expect(readdirSync(outputDir)).toEqual([]);
  }, 60_000);

  test('refuses a wrong password without repeating the signer or the password', () => {
    let message = '';
    try {
      run({ env: env('stable', 'not-the-password') });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain('the Tauri signer failed');
    expect(message).not.toContain('not-the-password');
    expect(readdirSync(outputDir)).toEqual([]);
  }, 60_000);

  test.skipIf(process.platform === 'win32')(
    "each build job's throwaway key works with the signer that packages macOS",
    () => {
      const jobs = (
        load(
          readFileSync(join(root, '.github/workflows/release.yml'), 'utf8'),
        ) as {
          jobs: Record<string, { steps?: { name?: string; run?: string }[] }>;
        }
      ).jobs;
      for (const job of ['desktop-macos', 'desktop-windows', 'desktop-linux']) {
        const step = jobs[job].steps?.find(
          ({ name }) =>
            name === 'Fail closed and create tag-bound updater configuration',
        );
        const lines = (step?.run ?? '')
          .split('\n')
          .filter((line) => line.includes('throwaway-updater.key'));
        expect(lines, job).toHaveLength(2);
        const temp = makeTempDir('station-sign-updates-runner-');
        const githubEnv = join(temp, 'env');
        const made = spawnSync(
          'bash',
          ['-euo', 'pipefail', '-c', lines.join('\n')],
          {
            cwd: root,
            encoding: 'utf8',
            env: { ...process.env, RUNNER_TEMP: temp, GITHUB_ENV: githubEnv },
            windowsHide: true,
          },
        );
        expect(made.status, made.stderr).toBe(0);
        const exported = Object.fromEntries(
          readFileSync(githubEnv, 'utf8')
            .trimEnd()
            .split('\n')
            .map((line) => [
              line.slice(0, line.indexOf('=')),
              line.slice(line.indexOf('=') + 1),
            ]),
        );
        const archive = join(temp, 'archive.tar.gz');
        writeFileSync(archive, 'archive');
        const signed = spawnSync(
          'npx',
          [
            '--no',
            'tauri',
            'signer',
            'sign',
            '--app-version',
            '9.8.7',
            archive,
          ],
          {
            cwd: root,
            encoding: 'utf8',
            env: { ...process.env, ...exported },
            windowsHide: true,
          },
        );
        expect(signed.status, signed.stderr).toBe(0);
        expect(readdirSync(temp)).toContain('archive.tar.gz.sig');
      }
    },
    60_000,
  );

  test('refuses a missing archive, a leftover signature and a missing key', () => {
    const [{ artifact, archive }, second] = desktopUpdateArchives(TAG);
    const path = join(artifactsRoot, artifact, archive);
    const sign = () => {
      throw new Error('nothing may be signed');
    };
    writeFileSync(`${path}.sig`, 'throwaway');
    expect(() => run({ sign })).toThrow(/already has a signature/);
    rmSync(`${path}.sig`);
    rmSync(join(artifactsRoot, second.artifact, second.archive));
    expect(() => run({ sign })).toThrow(/is missing or not a regular file/);
    expect(() => run({ sign, env: {} })).toThrow(/signing key is missing/);
    expect(() => run({ sign, signer: join(root, 'no-signer.js') })).toThrow(
      /pinned signer is missing/,
    );
  });

  test('hands the signer nothing but its key, password, PATH and HOME', () => {
    const signer = join(outputDir, '../recording-signer.mjs');
    const record = `${signer}.json`;
    writeFileSync(
      signer,
      `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(record)}, JSON.stringify({ env: Object.keys(process.env), argv: process.argv.slice(2) }));
process.exit(1);`,
    );
    try {
      expect(() =>
        run({ signer, env: { ...env('stable'), GITHUB_TOKEN: 'token' } }),
      ).toThrow(/the Tauri signer failed/);
      const seen = JSON.parse(readFileSync(record, 'utf8'));
      expect(seen.env).not.toContain('GITHUB_TOKEN');
      expect(seen.env).toEqual(
        expect.arrayContaining(['TAURI_SIGNING_PRIVATE_KEY', 'PATH']),
      );
      expect(JSON.stringify(seen.argv)).not.toContain('stable-password');
    } finally {
      rmSync(signer, { force: true });
      rmSync(record, { force: true });
    }
  });

  describe('fetching the signer', () => {
    const integrity = (bytes: Buffer) =>
      `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
    const lock = (entries: [string, string, string][]) =>
      entries
        .map(
          ([name, version, hash]) =>
            `  '${name}@${version}':\n    resolution: {integrity: ${hash}}\n`,
        )
        .join('\n');
    const CLI = '@tauri-apps/cli';
    const NATIVE = '@tauri-apps/cli-linux-x64-gnu';
    const packed = () => {
      const directory = makeTempDir('station-signer-package-');
      mkdirSync(join(directory, 'package'));
      writeFileSync(join(directory, 'package/tauri.js'), '// signer');
      const made = spawnSync('tar', ['-czf', 'p.tgz', 'package'], {
        cwd: directory,
        windowsHide: true,
      });
      expect(made.status).toBe(0);
      return readFileSync(join(directory, 'p.tgz'));
    };
    const fetchWith = (lockText: string, served: (url: string) => Buffer) => {
      const directory = makeTempDir('station-signer-');
      const lockfile = join(directory, 'pnpm-lock.yaml');
      writeFileSync(lockfile, lockText);
      const target = join(directory, 'out');
      return {
        target,
        result: fetchUpdateSigner({
          outputDir: target,
          lockfile,
          fetchPackage: async (url: string) => served(url),
        }),
      };
    };

    test('unpacks exactly the two packages the lockfile pins', async () => {
      const bytes = packed();
      const urls: string[] = [];
      const { target, result } = fetchWith(
        lock([
          [CLI, '1.2.3', integrity(bytes)],
          [NATIVE, '1.2.3', integrity(bytes)],
        ]),
        (url) => {
          urls.push(url);
          return bytes;
        },
      );
      expect(await result).toBe(
        join(target, 'node_modules/@tauri-apps/cli/tauri.js'),
      );
      expect(urls).toEqual([
        `https://registry.npmjs.org/${CLI}/-/cli-1.2.3.tgz`,
        `https://registry.npmjs.org/${NATIVE}/-/cli-linux-x64-gnu-1.2.3.tgz`,
      ]);
    });

    test('unpacks nothing when either package differs from the lockfile', async () => {
      const bytes = packed();
      const { target, result } = fetchWith(
        lock([
          [CLI, '1.2.3', integrity(bytes)],
          [NATIVE, '1.2.3', integrity(bytes)],
        ]),
        (url) => (url.includes('linux') ? Buffer.from('replaced') : bytes),
      );
      await expect(result).rejects.toThrow(/does not match the lockfile/);
      expect(existsSync(target)).toBe(false);
    });

    test("pins both packages in this repository's own lockfile", () => {
      expect(
        lockedSignerPackages(join(root, 'pnpm-lock.yaml')).map(
          ({ name }) => name,
        ),
      ).toEqual([CLI, NATIVE]);
    });
  });

  test('accepts only a signing environment with a reviewer and v* tags alone', () => {
    const environment = {
      name: 'desktop-stable-signing',
      can_admins_bypass: false,
      protection_rules: [
        { type: 'branch_policy' },
        { type: 'required_reviewers', reviewers: [{ type: 'User' }] },
      ],
      deployment_branch_policy: { custom_branch_policies: true },
    };
    const policies = (...branch_policies: object[]) => ({
      total_count: branch_policies.length,
      branch_policies,
    });
    const tags = { name: 'v*', type: 'tag' };
    const check = assertProtectedSigningEnvironment;
    expect(() => check(environment, policies(tags))).not.toThrow();
    expect(() => check(undefined, undefined)).toThrow(/does not exist/);
    // What GitHub creates when a workflow names a missing environment.
    expect(() =>
      check(
        {
          ...environment,
          protection_rules: [],
          deployment_branch_policy: null,
        },
        policies(),
      ),
    ).toThrow(/requires no reviewer/);
    expect(() =>
      check({ ...environment, deployment_branch_policy: null }, policies()),
    ).toThrow(/does not restrict which refs/);
    // GitHub's default, and what an answer without the field means here.
    for (const can_admins_bypass of [true, undefined])
      expect(() =>
        check({ ...environment, can_admins_bypass }, policies(tags)),
      ).toThrow(/administrators may bypass/);
    for (const wrong of [
      policies(),
      policies(tags, { name: 'main', type: 'branch' }),
      policies({ name: 'v*', type: 'branch' }),
      policies({ name: '*', type: 'tag' }),
      { ...policies(tags), total_count: 2 },
    ])
      expect(() => check(environment, wrong)).toThrow(
        /v\* tags and nothing else/,
      );
  });

  test('refuses keys that are unrecorded, shared between channels or malformed', () => {
    writeKeys(null, publicKey('nightly'));
    expect(() => loadDesktopUpdaterKeys(keysFile)).toThrow(
      /stable public key is not recorded yet/,
    );
    writeKeys(publicKey('nightly'), publicKey('nightly'));
    expect(() => loadDesktopUpdaterKeys(keysFile)).toThrow(/different keys/);
    writeKeys('not a key', publicKey('nightly'));
    expect(() => loadDesktopUpdaterKeys(keysFile)).toThrow(/base64/);
  });

  test('a Stable build carries both keys, each with its own feed', () => {
    const feed = (name: string) =>
      `https://github.com/kontourai/station/releases/download/${name}/latest.json`;
    const config = createNativeReleaseConfig({
      tag: TAG,
      updaterKeys: loadDesktopUpdaterKeys(keysFile),
      updaterEndpoint: feed('stable-desktop'),
    }) as { plugins: Record<string, unknown> };
    expect(config.plugins.updater).toEqual({
      pubkey: publicKey('stable'),
      endpoints: [feed('stable-desktop')],
    });
    // The Rust reader's key: UPDATE_CHANNELS_KEY in desktop_update.rs.
    const reader = readFileSync(
      join(root, 'src-desktop/src/desktop_update.rs'),
      'utf8',
    ).match(/UPDATE_CHANNELS_KEY: &str = "([^"]+)"/)?.[1];
    expect(config.plugins[reader as string]).toEqual({
      stable: { pubkey: publicKey('stable'), endpoint: feed('stable-desktop') },
      nightly: {
        pubkey: publicKey('nightly'),
        endpoint: feed('nightly-desktop'),
      },
    });
  });
});
