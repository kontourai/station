import { expect, test } from 'vitest';
import clientOverlay from '../../src-desktop/tauri.client.conf.json' with {
  type: 'json',
};
import baseConfig from '../../src-desktop/tauri.conf.json' with {
  type: 'json',
};
import linux from '../../src-desktop/tauri.linux.conf.json' with {
  type: 'json',
};
import appImage from '../../src-desktop/tauri.linux-appimage.conf.json' with {
  type: 'json',
};
import macos from '../../src-desktop/tauri.macos.conf.json' with {
  type: 'json',
};
import managedOverlay from '../../src-desktop/tauri.managed.conf.json' with {
  type: 'json',
};
import nightly from '../../src-desktop/tauri.nightly.conf.json' with {
  type: 'json',
};
import windows from '../../src-desktop/tauri.windows.conf.json' with {
  type: 'json',
};
import { mergeJsonPatch } from '../tauri-context.mjs';

const platforms = { macos, linux, windows, 'linux-appimage': linux };

test.each(Object.entries(platforms))(
  'the %s client overlay removes the host from stable and Nightly packages',
  (platform, platformConfig) => {
    const base = mergeJsonPatch(baseConfig, platformConfig);
    for (const channel of ['stable', 'nightly']) {
      const channelConfig =
        channel === 'nightly' ? mergeJsonPatch(base, nightly) : base;
      const local =
        platform === 'linux-appimage'
          ? mergeJsonPatch(channelConfig, appImage)
          : channelConfig;
      expect(local.bundle.externalBin).toContain('binaries/station-node');
      expect(JSON.stringify(local.bundle)).toContain('dist-server');
      const release = mergeJsonPatch(local, {
        bundle: { createUpdaterArtifacts: true },
        plugins: {
          updater: { pubkey: 'fixture', endpoints: ['https://example.test'] },
        },
      });
      for (const [feature, overlay] of [
        ['remote-client', clientOverlay],
        ['managed-host', managedOverlay],
      ] as const) {
        const client = mergeJsonPatch(release, overlay);
        expect(client.plugins.updater).toBeUndefined();
        expect(client.bundle.createUpdaterArtifacts).toBe(false);
        expect(client.build.beforeBuildCommand).toBe(
          'npm run build:native-client',
        );
        expect(client.build.features).toEqual([feature]);
        expect(client.bundle.externalBin).toEqual([]);
        expect(client.bundle.resources).toBeUndefined();
        expect(client.bundle.linux?.appimage?.files).toBeUndefined();
        expect(client.bundle.windows?.nsis?.installerHooks).toBeUndefined();
        expect(client.build.frontendDist).toBe('../dist-ui');
        expect(client.app.security).toEqual(local.app.security);
        expect(client.identifier).toBe(local.identifier);
        expect(client.plugins['deep-link']).toEqual(local.plugins['deep-link']);
      }
    }
  },
);
