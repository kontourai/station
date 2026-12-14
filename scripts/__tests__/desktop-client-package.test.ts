import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { mergeJsonPatch } from '../tauri-context.mjs';

function config(name: string) {
  return JSON.parse(
    readFileSync(
      new URL(`../../src-desktop/tauri${name}.conf.json`, import.meta.url),
      'utf8',
    ),
  );
}

test.each(['macos', 'linux', 'windows', 'linux-appimage'])(
  'the %s client overlay removes the host from stable and Nightly packages',
  (platform) => {
    const base = mergeJsonPatch(
      config(''),
      config(`.${platform.split('-')[0]}`),
    );
    for (const channel of ['stable', 'nightly']) {
      const channelConfig =
        channel === 'nightly' ? mergeJsonPatch(base, config('.nightly')) : base;
      const local =
        platform === 'linux-appimage'
          ? mergeJsonPatch(channelConfig, config('.linux-appimage'))
          : channelConfig;
      expect(local.bundle.externalBin).toContain('binaries/station-node');
      expect(JSON.stringify(local.bundle)).toContain('dist-server');
      const release = mergeJsonPatch(local, {
        bundle: { createUpdaterArtifacts: true },
        plugins: {
          updater: { pubkey: 'fixture', endpoints: ['https://example.test'] },
        },
      });
      const client = mergeJsonPatch(release, config('.client'));
      expect(client.plugins.updater).toBeUndefined();
      expect(client.bundle.createUpdaterArtifacts).toBe(false);
      expect(client.build.beforeBuildCommand).toBe(
        'npm run build:native-client',
      );
      expect(client.build.features).toContain('remote-client');
      expect(client.bundle.externalBin).toEqual([]);
      expect(client.bundle.resources).toBeUndefined();
      expect(client.bundle.linux?.appimage?.files).toBeUndefined();
      expect(client.bundle.windows?.nsis?.installerHooks).toBeUndefined();
      expect(client.build.frontendDist).toBe('../dist-ui');
      expect(client.app.security).toEqual(local.app.security);
      expect(client.identifier).toBe(local.identifier);
      expect(client.plugins['deep-link']).toEqual(local.plugins['deep-link']);
    }
  },
);
