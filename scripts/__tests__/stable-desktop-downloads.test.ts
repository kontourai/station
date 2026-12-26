import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  STABLE_DESKTOP_RELEASE,
  stableDesktopDownloads,
  stageStableDesktopDownloads,
} from '../lib/stable-desktop-downloads.mjs';

const root = resolve(import.meta.dirname, '../..');
const workflow = (name: string) =>
  readFileSync(join(root, '.github/workflows', name), 'utf8');

describe('fixed Stable desktop downloads', () => {
  const tempDir = trackTempDirs();

  it('keeps the addresses the website links to', () => {
    // Changing one breaks links outside this repository.
    const base =
      'https://github.com/kontourai/station/releases/download/stable-desktop';
    expect(stableDesktopDownloads('v1.2.3').map(({ url }) => url)).toEqual([
      `${base}/station-macos-aarch64.dmg`,
      `${base}/station-macos-x86_64.dmg`,
      `${base}/station-windows-x86_64.msi`,
      `${base}/station-linux-x86_64.AppImage`,
      `${base}/station-linux-x86_64.deb`,
      `${base}/station-linux-x86_64.rpm`,
    ]);
  });

  it('copies each installer of the release, and refuses when one is missing or empty', () => {
    const directory = tempDir('station-desktop-downloads-');
    const assets = join(directory, 'assets');
    const out = join(directory, 'out');
    mkdirSync(assets);
    const tag = 'v1.2.3-rc.4';
    const downloads = stableDesktopDownloads(tag);
    for (const { source } of downloads)
      writeFileSync(join(assets, source), `bytes of ${source}`);
    stageStableDesktopDownloads({ tag, assets, out });
    expect(readdirSync(out).sort()).toEqual(
      ['SHA256SUMS', ...downloads.map(({ name }) => name)].sort(),
    );
    const digest = createHash('sha256')
      .update(`bytes of ${downloads[0].source}`)
      .digest('hex');
    expect(readFileSync(join(out, 'SHA256SUMS'), 'utf8').split('\n')[0]).toBe(
      `${digest}  ${downloads[0].name}`,
    );
    for (const { name, source } of downloads)
      expect(readFileSync(join(out, name), 'utf8')).toBe(`bytes of ${source}`);

    writeFileSync(join(assets, downloads[2].source), '');
    expect(() =>
      stageStableDesktopDownloads({ tag, assets, out: join(directory, 'no') }),
    ).toThrow(`${downloads[2].source} is missing or empty`);
    expect(readdirSync(directory)).not.toContain('no');
  });

  it('names files the release build makes', () => {
    const release = workflow('release.yml');
    for (const { source } of stableDesktopDownloads('${RELEASE_TAG}')) {
      // The macOS disk image is named by macos-notarized-artifacts.mjs.
      if (!source.endsWith('.dmg')) expect(release).toContain(source);
    }
    const mac = readFileSync(
      join(root, 'ops/release/macos-notarized-artifacts.mjs'),
      'utf8',
    );
    expect(mac).toMatch(/station-\$\{[^}]+\}-macos-\$\{[^}]+\}(?:\.dmg)?/);
  });

  it('is refreshed by every Stable publication after the release is public, and by no candidate', () => {
    const { jobs } = load(workflow('publish-release.yml')) as {
      jobs: {
        publish: {
          steps: Array<{ name?: string; if?: string; run?: string }>;
        };
      };
    };
    const { steps } = jobs.publish;
    const at = (name: string) => steps.findIndex((step) => step.name === name);
    const refresh = at('Refresh the fixed desktop download names');
    expect(refresh).toBeGreaterThan(at('Record that the release is public'));
    expect(steps[refresh].if).toContain("mode != 'rc'");
    expect(steps[refresh].run).toContain(
      'gh release upload "$DESKTOP_UPDATER_TAG"',
    );
    expect(steps[refresh].run).toContain('cmp ');
    expect(STABLE_DESKTOP_RELEASE).toBe('stable-desktop');
  });
});
