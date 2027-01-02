import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TELEMETRY_CHANNELS } from '@kontourai/station-contracts/product-telemetry';
import {
  mapRuntimeChannelToTelemetryChannel,
  renderLiteTelemetryInventory,
  renderUsageTelemetryEnvelopeInventory,
  renderUsageTelemetryInventory,
} from '@kontourai/station-shared/product-telemetry';
import { describe, expect, test } from 'vitest';
import type { PrivacyInventoryEntry } from '../privacy-inventory.js';
import {
  assertPrivacyInventoryCoversUsageTelemetry,
  assertPrivacyRenderedArtifacts,
  PRIVACY_RENDERED_ARTIFACTS,
  renderPlayDataSafety,
  renderPrivacyInfo,
  renderPrivacyPolicy,
} from '../privacy-inventory.js';

function syntheticEntry(
  linkedToIdentity: boolean,
  usedForTracking: boolean,
): PrivacyInventoryEntry {
  return {
    id: 'synthetic',
    storeDataType: 'Other User Content',
    play: { dataType: 'Synthetic Play type', collection: 'Optional' },
    linkedToIdentity,
    usedForTracking,
    purpose: 'App Functionality',
    collection: 'synthetic condition',
    destination: 'synthetic destination',
    evidence: ['synthetic source'],
  };
}

describe('privacy inventory', () => {
  test('renders every store artifact from the single inventory', () => {
    expect(() =>
      assertPrivacyRenderedArtifacts((path) =>
        readFileSync(join(process.cwd(), path), 'utf8'),
      ),
    ).not.toThrow();
  });

  test('keeps default renderer output byte-identical to the committed artifacts', () => {
    for (const [path, rendered] of [
      ['src-desktop/gen/apple/PrivacyInfo.xcprivacy', renderPrivacyInfo()],
      ['docs/reference/play-data-safety.md', renderPlayDataSafety()],
      ['docs/privacy-policy.md', renderPrivacyPolicy()],
    ]) {
      expect(Buffer.from(rendered)).toEqual(
        readFileSync(join(process.cwd(), path)),
      );
    }
  });

  test('discloses exactly the Full channels the build mapping sends and omits retired beta (#5087)', () => {
    const match = renderPrivacyPolicy().match(
      /Full sends only an? ([a-z-]+(?:, [a-z-]+)* or [a-z-]+) channel and omits any other value, including the retired beta channel\./,
    );
    expect(match, 'Full channel disclosure sentence is missing').not.toBeNull();
    const disclosed = (match?.[1] ?? '').split(/, | or /);
    expect(disclosed).toEqual([...TELEMETRY_CHANNELS]);
    for (const channel of disclosed)
      expect(mapRuntimeChannelToTelemetryChannel(channel)).toBe(channel);
    for (const channel of ['beta', 'unknown', 'private-build-label'])
      expect(mapRuntimeChannelToTelemetryChannel(channel)).toBeUndefined();
    for (const rendered of [renderPrivacyPolicy(), renderPlayDataSafety()])
      expect(rendered).not.toMatch(/maps beta/i);
  });

  const flagPairs = [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ] as const;
  for (const [firstLinked, firstTracking] of flagPairs) {
    for (const [lastLinked, lastTracking] of flagPairs) {
      test(`aggregates duplicate Apple flags ${firstLinked}/${firstTracking} then ${lastLinked}/${lastTracking}`, () => {
        const first = syntheticEntry(firstLinked, firstTracking);
        const last = {
          ...syntheticEntry(lastLinked, lastTracking),
          id: 'second-synthetic',
        };
        const before = structuredClone([first, last]);
        const linked = firstLinked || lastLinked;
        const tracking = firstTracking || lastTracking;
        const rendered = renderPrivacyInfo([first, last]);
        expect(rendered).toBe(
          renderPrivacyInfo([syntheticEntry(linked, tracking)]),
        );
        expect(rendered).toBe(renderPrivacyInfo([last, first]));
        expect(rendered).toContain(
          `<key>NSPrivacyCollectedDataTypeLinked</key><${linked}/><key>NSPrivacyCollectedDataTypeTracking</key><${tracking}/>`,
        );
        expect(rendered).toContain(
          `<key>NSPrivacyTracking</key>\n  <${tracking}/>`,
        );
        expect([first, last]).toEqual(before);
      });
    }
  }

  test('keeps Apple category and purpose groups separate', () => {
    const rendered = renderPrivacyInfo([
      syntheticEntry(true, true),
      { ...syntheticEntry(false, false), purpose: 'Analytics' },
      { ...syntheticEntry(false, false), storeDataType: 'Audio Data' },
    ]);
    expect(rendered).toContain(
      '<string>NSPrivacyCollectedDataTypeOtherUserContent</string><key>NSPrivacyCollectedDataTypeLinked</key><false/><key>NSPrivacyCollectedDataTypeTracking</key><false/><key>NSPrivacyCollectedDataTypePurposes</key><array><string>NSPrivacyCollectedDataTypePurposeAnalytics</string>',
    );
    expect(rendered).toContain(
      '<string>NSPrivacyCollectedDataTypeAudioData</string><key>NSPrivacyCollectedDataTypeLinked</key><false/><key>NSPrivacyCollectedDataTypeTracking</key><false/>',
    );
  });

  test.each(flagPairs)(
    'uses only supplied Play inventory with linked=%s tracking=%s',
    (linked, tracking) => {
      const entry = syntheticEntry(linked, tracking);
      const rendered = renderPlayDataSafety([entry]);
      expect(rendered).toContain(
        `- **Does this inventory declare any data as used for tracking?** ${tracking ? 'Yes.' : 'No.'}`,
      );
      expect(rendered).toContain(
        `| \`synthetic\` | Synthetic Play type | Optional | synthetic destination | App Functionality | ${tracking ? 'Yes' : 'No'} |`,
      );
      const detail = rendered.split('## Conditions and evidence\n\n')[1];
      expect(detail).toContain(
        '| `synthetic` | synthetic condition | `synthetic source` |',
      );
      // Linkage is Apple's question: it must not change the Play answers.
      expect(rendered).toBe(
        renderPlayDataSafety([syntheticEntry(!linked, tracking)]),
      );
      expect(rendered).not.toContain('product-usage-telemetry');
      expect(entry).toEqual(syntheticEntry(linked, tracking));
    },
  );

  test('reports tracking for mixed Play entries in either order and none for empty input', () => {
    const tracked = syntheticEntry(false, true);
    const untracked = { ...syntheticEntry(false, false), id: 'untracked' };
    for (const inventory of [
      [tracked, untracked],
      [untracked, tracked],
    ]) {
      expect(renderPlayDataSafety(inventory)).toContain(
        '- **Does this inventory declare any data as used for tracking?** Yes.',
      );
    }
    expect(renderPlayDataSafety([])).toContain(
      '- **Does this inventory declare any data as used for tracking?** No.',
    );
    expect(renderPlayDataSafety([])).not.toContain('| `');
    expect(renderPrivacyInfo([])).toContain(
      '<key>NSPrivacyTracking</key>\n  <false/>',
    );
  });

  test('distinguishes the generated policy from approved and published disclosures', () => {
    const policy = renderPrivacyPolicy();
    expect(policy).toContain(
      'Regeneration does not publish the page or update a store listing.',
    );
    expect(policy).not.toContain('this repository is private');
  });

  test('names the agent destination with the product noun Provider, not the retired Model connection (#5821)', () => {
    for (const rendered of [renderPrivacyPolicy(), renderPlayDataSafety()])
      expect(rendered).not.toMatch(/model connection/i);
    expect(renderPrivacyPolicy()).toContain(
      'selected context to the chosen Provider or engine.',
    );
  });

  test('declares private memory ownership, retention and pending exclusions', () => {
    const policy = renderPrivacyPolicy();
    expect(policy).toContain(
      '| `private-memory` | Other User Content | true | false | App Functionality |',
    );
    expect(policy).toContain(
      'Pending proposals are excluded from ordinary record lists and index rebuilds.',
    );
    expect(policy).toContain(
      'Rejecting a proposal keeps its text in Decided until the owner deletes it.',
    );
    expect(policy).toContain(
      'Turning off Private memory stops collection and new chat briefs while retaining proposals and decisions.',
    );
  });

  test('keeps the usage telemetry reference aligned with the Lite, Full and envelope inventories', () => {
    const reference = readFileSync(
      join(process.cwd(), 'docs/reference/usage-telemetry.md'),
      'utf8',
    );
    const sections = reference
      .split(/\n(?=## )/)
      .map((section) => section.trim());
    for (const render of [
      renderLiteTelemetryInventory,
      renderUsageTelemetryEnvelopeInventory,
    ]) {
      expect(sections, render.name).toContain(render());
    }
    expect(reference).toContain(renderUsageTelemetryInventory());
  });

  test('declares opt-in installation continuity as linked usage in each draft', () => {
    expect(renderPrivacyPolicy()).toContain(
      '| `opt-in-installation-analytics` | Other Usage Data | true | false | Analytics |',
    );
    expect(renderPlayDataSafety()).toMatch(
      /opt-in-installation-analytics[^\n]+Analytics \| No \|/,
    );
    expect(renderPrivacyInfo()).toContain(
      '<string>NSPrivacyCollectedDataTypeOtherUsageData</string><key>NSPrivacyCollectedDataTypeLinked</key><true/>',
    );
  });

  test('declares attached files and photos as linked and says how long they stay', () => {
    const policy = renderPrivacyPolicy();
    for (const row of [
      '| `attached-files` | Other User Content | true | false | App Functionality |',
      '| `attached-photos-and-videos` | Photos or Videos | true | false | App Functionality |',
    ])
      expect(policy).toContain(row);
    expect(policy).toContain(
      'Attachments stay as long as the chat, Task or channel message they belong to.',
    );
    expect(policy).toContain(
      'Deleting a Project deletes its channels with their messages and files, and keeps its Tasks and chats with theirs.',
    );
    expect(renderPrivacyInfo()).toContain(
      '<string>NSPrivacyCollectedDataTypePhotosorVideos</string><key>NSPrivacyCollectedDataTypeLinked</key><true/><key>NSPrivacyCollectedDataTypeTracking</key><false/>',
    );
  });

  test('declares everything a person sends to their Station as linked, never for tracking', () => {
    const manifest = renderPrivacyInfo();
    for (const type of [
      'OtherUserContent',
      'EmailsOrTextMessages',
      'PhotosorVideos',
      'UserID',
      'Name',
      'EmailAddress',
      'DeviceID',
      'OtherDiagnosticData',
    ])
      expect(manifest, type).toContain(
        `<string>NSPrivacyCollectedDataType${type}</string><key>NSPrivacyCollectedDataTypeLinked</key><true/><key>NSPrivacyCollectedDataTypeTracking</key><false/>`,
      );
    expect(manifest).toContain('<key>NSPrivacyTracking</key>\n  <false/>');
  });

  test('says what the push gateway keeps, with the limits its source sets', () => {
    const policy = renderPrivacyPolicy();
    expect(policy).toContain(
      '| `push-gateway-records` | Device ID | true | false | App Functionality |',
    );
    const read = (path: string) =>
      readFileSync(join(process.cwd(), 'deploy/push-gateway', path), 'utf8');
    expect(policy).toContain('for 12 hours');
    expect(read('src/channel-ledger.ts')).toContain(
      'CHANNEL_LIFETIME_SECONDS = 12 * 60 * 60;',
    );
    expect(policy).toContain('for that day and the next');
    expect(read('src/channel-ledger.ts')).toContain(
      'DELETE FROM starts WHERE day < ?`, utcDay(nowSeconds) - 1',
    );
    expect(policy).toContain('A cleanup runs every three minutes.');
    expect(read('wrangler.jsonc')).toContain('"crons": ["*/3 * * * *"]');
    expect(policy).toContain('request logs are off');
    expect(read('wrangler.jsonc')).toContain('"invocation_logs": false');
  });

  test('answers the Play encryption question with No while plain HTTP is allowed', () => {
    expect(renderPlayDataSafety()).toContain(
      '- **Is all of it encrypted in transit?** No.',
    );
    expect(
      readFileSync(
        join(process.cwd(), 'src-desktop/gen/android/app/build.gradle.kts'),
        'utf8',
      ),
    ).toContain('manifestPlaceholders["usesCleartextTraffic"] = "true"');
  });

  test('says that a usage report arrives from a network address, and what is kept of it', () => {
    for (const rendered of [renderPrivacyPolicy(), renderPlayDataSafety()]) {
      expect(rendered).toContain(
        'the Kontour receiver in operation stores only a keyed hash of it',
      );
      expect(rendered).not.toMatch(/anonymous report/i);
    }
    expect(renderPrivacyPolicy()).toContain(
      'Nothing is preselected and nothing is sent until somebody chooses.',
    );
  });

  test('covers the real telemetry inventory', () => {
    expect(() => assertPrivacyInventoryCoversUsageTelemetry()).not.toThrow();
  });

  test('DRIFT DEFECT: a new telemetry property names the unreviewed collection', () => {
    expect(() =>
      assertPrivacyInventoryCoversUsageTelemetry({
        station_started: {
          properties: { version: {}, platform: {}, arch: {}, prompt: {} },
        },
      }),
    ).toThrow(
      'Privacy inventory drift: telemetry property "station_started.prompt" is not declared.',
    );
  });

  test('DRIFT DEFECT: an edited rendered declaration names the artifact', () => {
    expect(() =>
      assertPrivacyRenderedArtifacts((path) =>
        path === 'src-desktop/gen/apple/PrivacyInfo.xcprivacy'
          ? 'PrivacyInfo.xcprivacy edited outside the inventory'
          : PRIVACY_RENDERED_ARTIFACTS[path],
      ),
    ).toThrow(
      'Privacy inventory drift: rendered artifact "src-desktop/gen/apple/PrivacyInfo.xcprivacy" does not match the inventory.',
    );
  });

  /**
   * The renderer originally hardcoded `<false/>` for both Apple flags and typed
   * the inventory fields as the literal `false`, so an honest "this is linked"
   * declaration was unrepresentable AND unreachable — the iOS manifest would
   * have claimed unlinked regardless of what the inventory said. That is the
   * defect this inventory exists to prevent, sitting inside the renderer.
   * archive#2484 is the entry that needs it.
   */
  test('propagates linkage and tracking from the inventory into the Apple manifest', () => {
    const entry = (
      linkedToIdentity: boolean,
      usedForTracking: boolean,
    ): PrivacyInventoryEntry => ({
      id: 'synthetic',
      storeDataType: 'Other Usage Data',
      play: { dataType: 'Synthetic Play type', collection: 'Optional' },
      linkedToIdentity,
      usedForTracking,
      purpose: 'Analytics',
      collection: 'synthetic',
      destination: 'synthetic',
      evidence: ['synthetic'],
    });

    expect(
      renderPrivacyInfo([entry(true, false)]),
      'a linked inventory entry did not render NSPrivacyCollectedDataTypeLinked true — the Apple manifest would declare unlinked whatever the inventory says',
    ).toContain('<key>NSPrivacyCollectedDataTypeLinked</key><true/>');
    expect(
      renderPrivacyInfo([entry(false, false)]),
      'an unlinked inventory entry did not render NSPrivacyCollectedDataTypeLinked false',
    ).toContain('<key>NSPrivacyCollectedDataTypeLinked</key><false/>');
    expect(
      renderPrivacyInfo([entry(false, true)]),
      'a tracking inventory entry did not render NSPrivacyCollectedDataTypeTracking true',
    ).toContain('<key>NSPrivacyCollectedDataTypeTracking</key><true/>');
  });
});

test('privacy disclosure scopes throughput to Station conversations and states the cumulative-reset undercount', () => {
  const policy = renderPrivacyPolicy();
  expect(policy).toContain('conversations run in Station');
  expect(policy).toContain('outside CLI use is excluded');
});

test('privacy disclosure retains the conservative dated-usage limit on cumulative resets', () => {
  expect(renderPrivacyPolicy()).toContain(
    'Cumulative resets or corrections can undercount daily tokens',
  );
});

test.each([
  ['privacy policy', renderPrivacyPolicy],
  ['Play data safety', renderPlayDataSafety],
])(
  '%s discloses repeated-start and adoption baselines without understating the undercount',
  (_name, render) => {
    const disclosure = render();
    expect(disclosure).toContain(
      'Every repeated cumulative-engine session start',
    );
    expect(disclosure).toContain(
      'including a fresh start after a lost native session',
    );
    expect(disclosure).toContain(
      'native resume withholds the whole first reported figure of each token component',
    );
    // Adopted outside Codex sessions never report usage, so they add nothing.
    expect(disclosure).toContain(
      'Conversations taken over from an outside Codex CLI session currently contribute no tokens',
    );
    expect(disclosure).not.toContain('resume or adoption withholds');
    expect(disclosure).toContain(
      'the whole first turn when the engine reports once per turn, or part of it when it reports more often',
    );
  },
);
