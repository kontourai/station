#!/usr/bin/env node
/**
 * The desktop downloads with addresses that never change.
 *
 * A Stable release names its files after its candidate tag
 * (`station-v0.2.0-rc.3-macos-aarch64.dmg`), which no website or guide can
 * link to. publish-release.yml therefore puts a copy of each installer, under
 * the names below, on the rolling `stable-desktop` release, with a SHA256SUMS
 * beside them: the same way Nightly has its fixed names. The addresses do not depend on which release
 * GitHub calls "Latest".
 *
 *   node scripts/lib/stable-desktop-downloads.mjs stage \
 *     --tag <release tag> --assets <dir> --out <dir>
 *   node scripts/lib/stable-desktop-downloads.mjs addresses
 */
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { invokedDirectly } from './module-entry.mjs';
import { PUBLIC_RELEASE_BASE_URL } from './public-release-locations.mjs';

export const STABLE_DESKTOP_RELEASE = 'stable-desktop';

/** The end of each installer's name, the same in both spellings. */
const INSTALLERS = Object.freeze([
  'macos-aarch64.dmg',
  'macos-x86_64.dmg',
  'windows-x86_64.msi',
  'linux-x86_64.AppImage',
  'linux-x86_64.deb',
  'linux-x86_64.rpm',
]);

/** `{ name, source, url }` of every fixed download for release `tag`. */
export function stableDesktopDownloads(tag) {
  return INSTALLERS.map((installer) => {
    const name = `station-${installer}`;
    return {
      name,
      source: `station-${tag}-${installer}`,
      url: `${PUBLIC_RELEASE_BASE_URL}${STABLE_DESKTOP_RELEASE}/${name}`,
    };
  });
}

/** Copies each installer of `tag` to its fixed name; none may be missing. */
export function stageStableDesktopDownloads({ tag, assets, out }) {
  const downloads = stableDesktopDownloads(tag);
  for (const { source } of downloads)
    if (!(statSync(join(assets, source), { throwIfNoEntry: false })?.size > 0))
      throw new Error(`${source} is missing or empty in ${assets}`);
  mkdirSync(out, { recursive: true });
  for (const { name, source } of downloads)
    copyFileSync(join(assets, source), join(out, name));
  const names = downloads.map(({ name }) => name);
  writeFileSync(
    join(out, 'SHA256SUMS'),
    names
      .map((name) => {
        const digest = createHash('sha256')
          .update(readFileSync(join(out, name)))
          .digest('hex');
        return `${digest}  ${name}\n`;
      })
      .join(''),
  );
  return [...names, 'SHA256SUMS'];
}

if (invokedDirectly(import.meta.url)) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      tag: { type: 'string' },
      assets: { type: 'string' },
      out: { type: 'string' },
    },
  });
  if (positionals[0] === 'addresses') {
    for (const { url } of stableDesktopDownloads('v0.0.0')) console.log(url);
  } else if (
    positionals[0] === 'stage' &&
    values.tag &&
    values.assets &&
    values.out
  ) {
    for (const name of stageStableDesktopDownloads(values)) console.log(name);
  } else {
    throw new Error(
      'usage: stable-desktop-downloads.mjs addresses | stage --tag T --assets D --out D',
    );
  }
}
