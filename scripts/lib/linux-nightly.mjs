import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { invokedDirectly } from './module-entry.mjs';
import { updaterPluginConfig } from './native-release-config.mjs';

export const LINUX_IMAGE = 'station-nightly-desktop-linux-x86_64.AppImage';
export const LINUX_DOWNLOADS = Object.freeze([
  LINUX_IMAGE,
  `${LINUX_IMAGE}.sig`,
  'station-nightly-desktop-linux-x86_64.deb',
  'station-nightly-desktop-linux-x86_64.rpm',
]);

if (invokedDirectly(import.meta.url)) {
  const [planFile, output] = process.argv.slice(2);
  const plan = JSON.parse(readFileSync(planFile, 'utf8'));
  const { version, releaseTag } = plan.versionIdentities.desktop;
  if (
    plan.sourceSha !== process.env.GITHUB_SHA ||
    releaseTag !== 'nightly-desktop' ||
    !/^\d+\.\d+\.\d+-nightly\.\d+(?:\.\d+)?$/.test(version)
  ) {
    throw new Error('Invalid Nightly Linux plan');
  }
  const { plugins } = updaterPluginConfig(
    process.env.TAURI_SIGNING_PUBLIC_KEY,
    'https://github.com/kontourai/station/releases/download/nightly-desktop/latest.json',
  );
  const identity = { version, mainBinaryName: 'station-nightly' };
  writeFileSync(join(output, 'packages.json'), JSON.stringify(identity));
  writeFileSync(
    join(output, 'appimage.json'),
    JSON.stringify({
      ...identity,
      plugins,
      build: {
        beforeBuildCommand: '',
        features: ['native-devtools', 'appimage-runtime'],
      },
      bundle: { createUpdaterArtifacts: true },
    }),
  );
}
