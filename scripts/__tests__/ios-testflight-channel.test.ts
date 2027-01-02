import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  createIosTestFlightConfig,
  IOS_TESTFLIGHT_CHANNELS,
} from '../ios-testflight-channel.mjs';

/** The app's declared iOS floor, read from the file that sets it. */
const IOS_APP_MINIMUM = JSON.parse(
  readFileSync(
    resolve(import.meta.dirname, '../../src-desktop/tauri.ios.conf.json'),
    'utf8',
  ),
).bundle.iOS.minimumSystemVersion;

describe('iOS TestFlight channel config', () => {
  test('binds TestFlight package, receipt, and What-to-Test to one artifact timestamp', () => {
    const workflow = readFileSync(
      resolve(
        import.meta.dirname,
        '../../.github/workflows/testflight-delivery.yml',
      ),
      'utf8',
    );
    expect(workflow).not.toContain('npm run build:native-client');
    expect(workflow).toContain(
      'test ! -e dist-ui && STATION_BUILD_BRANCH="$AUTHORITY_REF" node scripts/write-native-client-build-manifest.mjs',
    );
    expect(workflow).toContain('test -s dist-ui/index.html');
    expect(workflow).toContain('node scripts/write-ios-build-manifest.mjs');
    expect(workflow).toContain(
      'STATION_BUILD_BRANCH="$AUTHORITY_REF" STATION_CLIENT_BUILD_REUSE=1 npx tauri ios build',
    );
    // The upload job reads the manifest from the staged artifact it
    // downloaded, the same bytes the build job compared against the IPA.
    expect(workflow).toContain(
      '--artifact-manifest staged/src-desktop/station-client-build.json',
    );
    expect(workflow).toContain('cmp "src-desktop/station-client-build.json"');
    expect(workflow).toContain('artifact_built_at=$(node -p');
    expect(workflow).toContain(
      `whats_new="Built \${artifact_built_at:0:10} UTC`,
    );
    expect(workflow).toContain('if [ "$delivery_mode" = uploaded ]');
    expect(workflow).toContain('provider-artifact-provenance-unverified');
    expect(workflow).toContain('status:"skipped"');
    expect(workflow).not.toContain('workflow_date=$(node -e');
    expect(workflow).toContain(
      'iosTestFlightChannel(process.argv[1]).internalGroup',
    );
    expect(workflow).not.toContain('Station Stable Internal');
  });

  test('owns every TestFlight group name with the channel identity', () => {
    expect(IOS_TESTFLIGHT_CHANNELS.stable.internalGroup).toBe(
      'Internal Testers',
    );
    expect(IOS_TESTFLIGHT_CHANNELS.nightly.internalGroup).toBe(
      'Station Nightly Internal',
    );
  });
  test.each(['stable', 'nightly'] as const)(
    'creates an isolated %s identity with numeric store versions',
    (channel) => {
      const config = createIosTestFlightConfig({
        channel,
        marketingVersion: '0.1.4',
        bundleVersion: '243201',
      });
      const expected = IOS_TESTFLIGHT_CHANNELS[channel];
      expect((config.build?.features ?? []).includes('native-devtools')).toBe(
        channel === 'nightly',
      );
      expect(config).toMatchObject({
        identifier: expected.bundleId,
        productName: expected.productName,
        version: '0.1.4',
        bundle: {
          iOS: { minimumSystemVersion: '16.4', bundleVersion: '243201' },
          icon: [expected.icon],
        },
        plugins: { 'deep-link': { mobile: [{ scheme: [expected.scheme] }] } },
      });
      // A delivery build never declares less than the app's own floor.
      expect(config.bundle.iOS.minimumSystemVersion).toBe(IOS_APP_MINIMUM);
      expect(expected.appStoreName).toBe(
        `Station${channel === 'stable' ? '' : ` ${channel[0].toUpperCase()}${channel.slice(1)}`} by Kontour AI`,
      );
    },
  );

  test.each(['stable', 'nightly'] as const)(
    'names the committed %s iOS asset-catalog set the delivery copies over gen/apple',
    (channel) => {
      const identity = IOS_TESTFLIGHT_CHANNELS[channel];
      expect(identity.iosIconSet).toBe(`icons/${channel}/ios`);
      expect(identity.iosIconSet).not.toBe(identity.icon);
      expect(
        readFileSync(
          resolve(
            import.meta.dirname,
            '../../src-desktop',
            identity.iosIconSet,
            'AppIcon-512@2x.png',
          ),
        ).length,
      ).toBeGreaterThan(0);
    },
  );

  test('names reviewed extensions for all release channels, derived from the app', () => {
    for (const channel of ['stable', 'nightly'] as const) {
      const identity = IOS_TESTFLIGHT_CHANNELS[channel];
      expect(identity.agentActivityBundleId).toBe(
        `${identity.bundleId}.AgentActivity`,
      );
      expect(identity.notificationServiceBundleId).toBe(
        `${identity.bundleId}.NotificationService`,
      );
    }
  });

  test('refuses the retired Beta channel', () => {
    expect(() =>
      createIosTestFlightConfig({
        channel: 'beta',
        marketingVersion: '0.2.0',
        bundleVersion: '20001',
      }),
    ).toThrow(/unknown channel/);
  });

  test('rejects nonnumeric marketing and unsafe build versions', () => {
    expect(() =>
      createIosTestFlightConfig({
        channel: 'stable',
        marketingVersion: '0.1.4-rc.1',
        bundleVersion: '1',
      }),
    ).toThrow(/numeric X.Y.Z/);
    expect(() =>
      createIosTestFlightConfig({
        channel: 'nightly',
        marketingVersion: '0.1.4',
        bundleVersion: '9007199254740992',
      }),
    ).toThrow(/supported integer/);
  });
});
