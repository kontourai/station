#!/usr/bin/env node
/**
 * Signs a tagged release's desktop update archives with the Stable updater
 * key, in the one release job that may read it.
 *
 * The desktop build jobs also need credentials that live in another GitHub
 * environment, and a job can use only one. They upload unsigned archives; this
 * step signs exactly those, checks every signature against the reviewed public
 * key, and writes only the `.sig` files. It needs only Node and the signer that
 * `fetch-update-signer.mjs` verified; the job installs nothing else.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadDesktopUpdaterKeys } from './lib/desktop-updater-keys.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { repositoryVersionForTag } from './lib/native-release-config.mjs';
import { verifyTauriUpdaterSignature } from './lib/tauri-updater-signature.mjs';

function fail(message) {
  throw new Error(`Refusing to sign desktop updates: ${message}`);
}

/** The archive each desktop producer artifact must hold, by exact name. */
export function desktopUpdateArchives(tag) {
  repositoryVersionForTag(tag);
  return [
    [
      'station-desktop-macos-aarch64',
      `station-${tag}-macos-aarch64.app.tar.gz`,
    ],
    ['station-desktop-macos-x86_64', `station-${tag}-macos-x86_64.app.tar.gz`],
    ['station-desktop-windows-x86_64', `station-${tag}-windows-x86_64.msi.zip`],
    [
      'station-desktop-linux-x86_64',
      `station-${tag}-linux-x86_64.AppImage.tar.gz`,
    ],
  ].map(([artifact, archive]) => ({ artifact, archive }));
}

/**
 * Runs the pinned CLI's own entry point: no `npx`, so nothing is looked up. The
 * signer reads the key and password from its environment, which holds nothing
 * else it does not need, so neither appears in an argument list.
 * `--app-version` binds the version: an older genuine archive cannot be
 * announced as this release.
 */
function tauriSign(archive, version, env, signer) {
  const result = spawnSync(
    process.execPath,
    [signer, 'signer', 'sign', '--app-version', version, archive],
    {
      encoding: 'utf8',
      env: {
        PATH: env.PATH ?? '',
        HOME: env.HOME ?? '',
        TAURI_SIGNING_PRIVATE_KEY: env.TAURI_SIGNING_PRIVATE_KEY,
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD:
          env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  // The tool's own output is withheld: it is not needed, and a future version
  // could print more than it does today.
  if (result.status !== 0)
    fail('the Tauri signer failed; check the key and its password');
}

export function signDesktopUpdates({
  artifactsRoot,
  outputDir,
  tag,
  signer,
  keysFile,
  env = process.env,
  sign = tauriSign,
}) {
  if (!env.TAURI_SIGNING_PRIVATE_KEY?.trim())
    fail('the signing key is missing');
  if (!outputDir || !existsSync(outputDir))
    fail('the output directory is missing');
  if (readdirSync(outputDir).length > 0)
    fail('the output directory is not empty');
  if (!signer || !existsSync(signer)) fail('the pinned signer is missing');
  const updaterPublicKey = loadDesktopUpdaterKeys(keysFile).stable;
  const version = repositoryVersionForTag(tag);
  const sources = desktopUpdateArchives(tag).map(({ artifact, archive }) => {
    const path = join(artifactsRoot, artifact, archive);
    if (!existsSync(path) || !lstatSync(path).isFile())
      fail(`${artifact}/${archive} is missing or not a regular file`);
    // A build job's throwaway signature must never reach a release.
    if (existsSync(`${path}.sig`)) fail(`${archive} already has a signature`);
    return { path, archive };
  });
  const scratch = mkdtempSync(join(tmpdir(), 'station-update-signing-'));
  try {
    const signed = [];
    for (const { path, archive } of sources) {
      const copy = join(scratch, archive);
      copyFileSync(path, copy);
      sign(copy, version, env, signer);
      if (!existsSync(`${copy}.sig`)) fail(`${archive} was not signed`);
      // The producer's bytes, not the copy the signer could have touched.
      verifyTauriUpdaterSignature({
        updater: path,
        signature: `${copy}.sig`,
        updaterPublicKey,
      });
      signed.push({ from: `${copy}.sig`, name: `${archive}.sig` });
    }
    // All or nothing: no signature leaves unless every archive verified.
    for (const { from, name } of signed)
      copyFileSync(from, join(outputDir, name));
    return signed.map(({ name }) => name);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const options = {};
    for (let index = 0; index < args.length; index += 2) {
      const key = {
        '--artifacts-root': 'artifactsRoot',
        '--output-dir': 'outputDir',
        '--tag': 'tag',
        '--signer': 'signer',
      }[args[index]];
      if (!key || key in options || args[index + 1] === undefined)
        fail(
          `unknown, repeated or empty option ${JSON.stringify(args[index])}`,
        );
      options[key] = args[index + 1];
    }
    if (!options.artifactsRoot || !options.tag)
      fail('--artifacts-root, --output-dir and --tag are required');
    for (const name of signDesktopUpdates(options))
      console.log(`signed ${name}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
