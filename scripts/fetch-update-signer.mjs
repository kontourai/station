#!/usr/bin/env node
/**
 * Fetches the pinned Tauri CLI, and nothing else, for the job that holds the
 * Stable updater key. A full dependency install would run other packages'
 * scripts in that job, and any of them could replace the signer that is later
 * handed the key.
 *
 * Both packages come from the npm registry and must match the SHA-512 that
 * `pnpm-lock.yaml` records. Neither has an install script; none would run.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { invokedDirectly } from './lib/module-entry.mjs';

const LOCKFILE = fileURLToPath(new URL('../pnpm-lock.yaml', import.meta.url));

function fail(message) {
  throw new Error(`Refusing to fetch the update signer: ${message}`);
}

/** The CLI and its native half for `target`, exactly as the lockfile pins. */
export function lockedSignerPackages(lockfile, target = 'linux-x64-gnu') {
  const text = readFileSync(lockfile, 'utf8');
  return ['@tauri-apps/cli', `@tauri-apps/cli-${target}`].map((name) => {
    const entries = [
      ...text.matchAll(
        /^ {2}'(@tauri-apps\/cli[a-z0-9-]*)@([0-9][^'()]*)':\n {4}resolution: \{integrity: (sha512-[A-Za-z0-9+/]{86}==)\}$/gm,
      ),
    ].filter((entry) => entry[1] === name);
    if (entries.length !== 1)
      fail(`${name} is not locked to exactly one version`);
    const [, , version, integrity] = entries[0];
    return { name, version, integrity };
  });
}

async function download(url) {
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok) fail(`${url} answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Returns the path of the CLI entry point to run with Node.
 * @param {{
 *   outputDir?: string, lockfile?: string, target?: string,
 *   fetchPackage?: (url: string) => Promise<Buffer>
 * }} options
 */
export async function fetchUpdateSigner({
  outputDir,
  lockfile = LOCKFILE,
  target,
  fetchPackage = download,
}) {
  if (!outputDir) fail('--output-dir is required');
  if (existsSync(outputDir)) fail('the output directory already exists');
  const packages = lockedSignerPackages(lockfile, target);
  if (new Set(packages.map(({ version }) => version)).size !== 1)
    fail('the CLI and its native half are locked to different versions');
  const verified = [];
  for (const { name, version, integrity } of packages) {
    const file = `${name.split('/')[1]}-${version}.tgz`;
    const bytes = await fetchPackage(
      `https://registry.npmjs.org/${name}/-/${file}`,
    );
    const actual = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
    if (actual !== integrity)
      fail(`${name}@${version} does not match the lockfile`);
    verified.push({ name, bytes });
  }
  // Nothing is unpacked until every package has been verified.
  for (const { name, bytes } of verified) {
    const directory = join(outputDir, 'node_modules', ...name.split('/'));
    mkdirSync(directory, { recursive: true });
    const archive = join(outputDir, `${name.split('/')[1]}.tgz`);
    writeFileSync(archive, bytes);
    const unpacked = spawnSync(
      'tar',
      ['-xzf', archive, '-C', directory, '--strip-components=1'],
      { encoding: 'utf8', windowsHide: true },
    );
    if (unpacked.status !== 0) fail(`${name} could not be unpacked`);
  }
  const entry = join(outputDir, 'node_modules/@tauri-apps/cli/tauri.js');
  if (!existsSync(entry)) fail('the CLI entry point is missing');
  return entry;
}

if (invokedDirectly(import.meta.url)) {
  try {
    const [flag, outputDir, ...extra] = process.argv.slice(2);
    if (flag !== '--output-dir' || extra.length > 0)
      fail('usage: fetch-update-signer.mjs --output-dir <new directory>');
    console.log(await fetchUpdateSigner({ outputDir }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
