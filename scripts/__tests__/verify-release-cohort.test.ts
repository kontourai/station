import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { parse } from 'yaml';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { readBundleIdentity } from '../bundle-plist.mjs';
import {
  admitCohort,
  beginPromotion,
  canonicalJson,
  createCohortPlan,
  createStageReceipt,
  finalizeCohort,
  recordProviderPromotion,
} from '../release-cohort.mjs';
import {
  assertNightlyVersionRelationship,
  finalPlatformStates,
  ghAttestationArgs,
  observeGithubDesktopRelease,
  observeGooglePlayAdapter,
  parseAndroidManifestIdentity,
  parseGithubReleaseObservation,
  parseGithubTagReference,
  parseLatestUpdaterManifest,
  parseVerifiedAttestation,
  requiredArtifactPaths,
  shippedPlatforms,
  verifyAndroidAabIdentity,
  verifyMacosArchive,
} from '../verify-release-cohort.mjs';

type UploadStep = {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
};
const uploadJob = () =>
  (
    parse(
      readFileSync('.github/workflows/testflight-delivery.yml', 'utf8'),
    ) as { jobs: { upload: { steps: UploadStep[] } } }
  ).jobs.upload;

const sourceSha = 'a'.repeat(40);
const identity = {
  android: {
    packageName: 'io.kontourai.station.nightly',
    versionCode: 242800,
    versionName: '0.1.3-nightly.2428',
  },
  desktop: {
    bundleVersion: '242800',
    releaseTag: 'nightly-desktop',
    version: '0.1.3-nightly.2428',
  },
};
const macRecords = [
  { name: 'latest.json', sha256: '1'.repeat(64), size: 1 },
  {
    name: 'station-nightly-desktop-macos-aarch64.app.tar.gz',
    sha256: '2'.repeat(64),
    size: 2,
  },
  {
    name: 'station-nightly-desktop-macos-aarch64.app.tar.gz.sig',
    sha256: '3'.repeat(64),
    size: 3,
  },
  {
    name: 'station-nightly-desktop-macos-aarch64.dmg',
    sha256: '4'.repeat(64),
    size: 4,
  },
];
const certificate = {
  certificateIssuer: 'CN=Fulcio',
  issuer: 'https://token.actions.githubusercontent.com',
  subjectAlternativeName:
    'https://github.com/kontourai/station/.github/workflows/nightly-native-stage.yml@refs/heads/main',
  runInvocationURI:
    'https://github.com/kontourai/station/actions/runs/112061/attempts/1',
};
const attestation = (record: any) => [
  {
    attestation: { id: 'bundle' },
    verificationResult: {
      signature: { certificate },
      verifiedTimestamps: [
        {
          type: 'tlog',
          uri: 'https://rekor.sigstore.dev',
          timestamp: '2026-08-30T00:00:00.000Z',
        },
      ],
      statement: { subject: [{ digest: { sha256: record.sha256 } }] },
    },
  },
];

describe('protected release cohort verifier parsers', () => {
  test('uses exact non-shell attestation arguments accepted by gh before network', () => {
    const args = ghAttestationArgs('literal;not-a-shell.aab', sourceSha);
    expect(args).toEqual([
      'attestation',
      'verify',
      'literal;not-a-shell.aab',
      '--repo',
      'kontourai/station',
      '--source-ref',
      'refs/heads/main',
      '--source-digest',
      sourceSha,
      '--cert-identity',
      'https://github.com/kontourai/station/.github/workflows/nightly-native-stage.yml@refs/heads/main',
      '--cert-oidc-issuer',
      'https://token.actions.githubusercontent.com',
      '--deny-self-hosted-runners',
      '--format',
      'json',
    ]);
    const result = spawnSync('gh', args, {
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
      timeout: 30_000,
    });
    expect(`${result.stderr}${result.stdout}`).not.toMatch(
      /mutually exclusive|cannot be used with/i,
    );
  });

  test('accepts only authenticated certificate facts, verified timestamp, and staged subject', () => {
    const record = { name: 'asset', sha256: 'c'.repeat(64), size: 1 };
    expect(
      parseVerifiedAttestation(
        attestation(record),
        record,
        sourceSha,
        '112061',
        new Date('2026-08-30T00:01:00.000Z'),
      ),
    ).toMatchObject({
      subjectDigest: `sha256:${record.sha256}`,
      signerWorkflow:
        'kontourai/station/.github/workflows/nightly-native-stage.yml',
      authenticatedWorkflowRunId: '112061',
      verifiedTimestampDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
    });
    for (const mutate of [
      (value: any) =>
        (value[0].verificationResult.signature.certificate.issuer = 'other'),
      (value: any) =>
        (value[0].verificationResult.signature.certificate.subjectAlternativeName =
          'https://github.com/kontourai/station/.github/workflows/nightly.yml@refs/heads/main'),
      (value: any) => (value[0].verificationResult.verifiedTimestamps = []),
      (value: any) =>
        (value[0].verificationResult.statement.subject[0].digest.sha256 =
          'd'.repeat(64)),
    ]) {
      const value = structuredClone(attestation(record));
      mutate(value);
      expect(() =>
        parseVerifiedAttestation(
          value,
          record,
          sourceSha,
          '112061',
          new Date('2026-08-30T00:01:00.000Z'),
        ),
      ).toThrow('exactly one');
    }
  });

  test('requires one coherent Nightly Android/macOS identity and parses AAB manifest identity', () => {
    expect(assertNightlyVersionRelationship(identity)).toMatchObject({
      day: 2428,
    });
    expect(() =>
      assertNightlyVersionRelationship({
        ...identity,
        desktop: { ...identity.desktop, bundleVersion: '242801' },
      }),
    ).toThrow('one nightly-build identity');
    expect(
      assertNightlyVersionRelationship({
        android: {
          ...identity.android,
          versionCode: 242807,
          versionName: '0.1.3-nightly.2428.7',
        },
        desktop: {
          ...identity.desktop,
          bundleVersion: '242807',
          version: '0.1.3-nightly.2428.7',
        },
      }),
    ).toMatchObject({ day: 2428, build: 7 });
    expect(
      assertNightlyVersionRelationship({
        android: {
          ...identity.android,
          versionCode: 249901,
          versionName: '0.1.3-nightly.20261104.1',
        },
        desktop: {
          ...identity.desktop,
          bundleVersion: '249901',
          version: '0.1.3-nightly.20261104.1',
        },
      }),
    ).toMatchObject({ day: 2499, build: 1 });
    for (const [versionName, versionCode] of [
      ['0.1.3-nightly.20260230', 225100],
      ['0.1.3-nightly.20261104.1', 249902],
      ['0.1.3-nightly.20261104.0', 249900],
      ['0.1.3-nightly.2428.0', 242800],
      ['0.1.3-nightly.02428.7', 242807],
      ['0.1.3-nightly.2428.07', 242807],
      ['0.1.3-nightly.2428.100', 242900],
      ['0.1.3-nightly.2428.7', 242808],
    ] as const) {
      expect(() =>
        assertNightlyVersionRelationship({
          android: { ...identity.android, versionCode, versionName },
          desktop: {
            ...identity.desktop,
            bundleVersion: String(versionCode),
            version: versionName,
          },
        }),
      ).toThrow('one nightly-build identity');
    }
    expect(
      parseAndroidManifestIdentity(
        '<manifest package="io.kontourai.station.nightly" android:versionCode="242800" android:versionName="0.1.3-nightly.2428"/>',
      ),
    ).toEqual(identity.android);
  });

  test('requires exact mutable-release tag, delivery inventory, provider state, and updater manifest', () => {
    const tag = parseGithubTagReference(
      {
        ref: 'refs/tags/nightly-desktop',
        object: { type: 'commit', sha: sourceSha },
      },
      identity.desktop.releaseTag,
      sourceSha,
    );
    const release = {
      id: 9,
      url: 'https://api.github.test/releases/9',
      tag_name: 'nightly-desktop',
      target_commitish: 'main',
      draft: false,
      prerelease: true,
      published_at: '2026-08-30T00:00:00.000Z',
      assets: macRecords.map((record, index) => ({
        id: index + 1,
        ...record,
        digest: `sha256:${record.sha256}`,
        url: `https://api.github.test/assets/${index + 1}`,
        browser_download_url: `https://github.test/${record.name}`,
      })),
    };
    expect(
      parseGithubReleaseObservation(
        release,
        { ...identity.desktop, sourceSha },
        macRecords,
        tag,
        new Date('2026-08-30T00:01:00.000Z'),
      ),
    ).toMatchObject({
      provider: 'github-releases',
      observedAt: expect.any(String),
    });
    expect(() =>
      parseGithubTagReference(
        {
          ref: 'refs/tags/nightly-desktop',
          object: { type: 'commit', sha: 'b'.repeat(40) },
        },
        identity.desktop.releaseTag,
        sourceSha,
      ),
    ).toThrow('exact cohort source SHA');
    expect(() =>
      parseGithubReleaseObservation(
        { ...release, draft: true },
        { ...identity.desktop, sourceSha },
        macRecords,
        tag,
        new Date('2026-08-30T00:01:00.000Z'),
      ),
    ).toThrow('rolling tag');
    expect(
      parseLatestUpdaterManifest(
        Buffer.from(
          JSON.stringify({
            version: identity.desktop.version,
            platforms: {
              'darwin-aarch64': {
                url: 'https://github.com/kontourai/station/releases/download/nightly-desktop/station-nightly-desktop-macos-aarch64.app.tar.gz',
                signature: 'signature',
              },
            },
          }),
        ),
        identity.desktop,
        Buffer.from('signature\n'),
      ),
    ).toMatchObject({ version: identity.desktop.version });
  });

  test('keeps final receipt construction out of structural cohort code', () => {
    const structural = readFileSync(
      join(process.cwd(), 'scripts/release-cohort.mjs'),
      'utf8',
    );
    const verifier = readFileSync(
      join(process.cwd(), 'scripts/verify-release-cohort.mjs'),
      'utf8',
    );
    expect(structural).not.toContain('station.release-cohort-final/v1');
    expect(verifier).toMatch(
      /async function main[\s\S]*station\.release-cohort-final\/v1/,
    );
  });
});

describe.skipIf(process.platform === 'win32')(
  'app identity read without Apple tools',
  () => {
    const expected = {
      CFBundleIdentifier: 'io.kontourai.station.nightly',
      CFBundleShortVersionString: identity.desktop.version,
      CFBundleVersion: identity.desktop.bundleVersion,
    };
    const plist = (value: object, format: 'XML' | 'BINARY') => {
      const made = spawnSync(
        'python3',
        [
          '-I',
          '-c',
          `import json, plistlib, sys; sys.stdout.buffer.write(plistlib.dumps(json.loads(sys.argv[1]), fmt=plistlib.FMT_${format}))`,
          JSON.stringify(value),
        ],
        { windowsHide: true },
      );
      expect(made.status).toBe(0);
      return made.stdout;
    };
    const temp = trackTempDirs();

    test.each(['XML', 'BINARY'] as const)(
      'verifies a real updater archive with a %s Info.plist, and refuses another build',
      (format) => {
        const root = temp('station-bundle-plist-');
        const contents = join(root, 'Station.app/Contents');
        mkdirSync(contents, { recursive: true });
        writeFileSync(join(contents, 'Info.plist'), plist(expected, format));
        const archive = join(root, 'app.tar.gz');
        expect(
          spawnSync('tar', ['-czf', archive, '-C', root, 'Station.app'], {
            windowsHide: true,
          }).status,
        ).toBe(0);
        expect(() =>
          verifyMacosArchive(archive, identity.desktop),
        ).not.toThrow();
        expect(() =>
          verifyMacosArchive(archive, {
            ...identity.desktop,
            bundleVersion: '242801',
          }),
        ).toThrow('does not match the candidate');
      },
    );

    test('refuses a damaged file and a missing or non-string field', () => {
      expect(() => readBundleIdentity(Buffer.from('<plist'))).toThrow(
        'Info.plist could not be read',
      );
      const { CFBundleVersion: _missing, ...rest } = expected;
      for (const value of [rest, { ...rest, CFBundleVersion: 242800 }])
        expect(() => readBundleIdentity(plist(value, 'XML'))).toThrow(
          'no CFBundleVersion string',
        );
    });

    test('the upload job checks id, build and version in that order', () => {
      const path = join(temp('station-bundle-plist-'), 'Info.plist');
      writeFileSync(path, plist(expected, 'BINARY'));
      const check = (...args: string[]) =>
        spawnSync(
          process.execPath,
          ['scripts/bundle-plist.mjs', 'check', path, ...args],
          { encoding: 'utf8', windowsHide: true },
        );
      const { version, bundleVersion } = identity.desktop;
      const id = expected.CFBundleIdentifier;
      expect(check(id, bundleVersion, version).status).toBe(0);
      expect(
        check('io.kontourai.station', bundleVersion, version),
      ).toMatchObject({
        status: 1,
        stderr: expect.stringContaining('CFBundleIdentifier is'),
      });
      expect(check(id, '1', version).stderr).toContain('CFBundleVersion is');
      expect(check(id, bundleVersion, '9').stderr).toContain(
        'CFBundleShortVersionString is',
      );
      expect(check(id, bundleVersion, '').status).toBe(1);
      expect(
        uploadJob()
          .steps.map((step) => step.run ?? '')
          .join('\n'),
      ).toContain(
        `node scripts/bundle-plist.mjs check "$info" "$bundle_id" '\${{ inputs.bundle_version }}' '\${{ inputs.marketing_version }}'`,
      );
    });

    test.each([
      [
        'failure',
        'false',
        'The upload of Nightly 7 to TestFlight failed on Linux',
      ],
      [
        'success',
        'false',
        'Nightly 7 reached TestFlight, but a later step failed',
      ],
      [
        'skipped',
        'true',
        'Nightly 7 reached TestFlight, but a later step failed',
      ],
      ['skipped', 'false', 'Nightly 7 was not uploaded to TestFlight'],
      ['', 'false', 'Nightly 7 was not uploaded to TestFlight'],
    ])(
      'a failed delivery says what happened to the build (upload %j, already there %s)',
      (upload, existing, message) => {
        const steps = uploadJob().steps;
        const step = steps.find(
          ({ name }) => name === 'Say that TestFlight delivery failed',
        );
        expect(step?.if).toBe('failure()');
        expect(step?.env?.UPLOAD).toBe('${{ steps.testflight.outcome }}');
        expect(steps.find(({ id }) => id === 'testflight')?.uses).toMatch(
          /^apple-actions\/upload-testflight-build@/,
        );
        const summary = join(temp('station-bundle-plist-'), 'summary.md');
        const said = spawnSync('bash', ['-e', '-c', step?.run ?? 'exit 9'], {
          encoding: 'utf8',
          windowsHide: true,
          env: {
            PATH: process.env.PATH,
            BUILD: 'Nightly 7',
            UPLOAD: upload,
            EXISTING: existing,
            RUNNER_OS: 'Linux',
            GITHUB_STEP_SUMMARY: summary,
          },
        });
        expect(said.status).toBe(0);
        expect(said.stdout).toContain(
          `::error title=TestFlight delivery failed::${message}`,
        );
        expect(readFileSync(summary, 'utf8')).toContain(message);
      },
    );
  },
);

test('verifies an AAB through bundletool with literal argv and rejects a mismatched identity', () => {
  const run = vi.fn(() => ({
    status: 0,
    stdout:
      '<manifest package="io.kontourai.station.nightly" android:versionCode="242800" android:versionName="0.1.3-nightly.2428"/>',
    stderr: '',
  }));
  const tools = { bundletoolPath: '/fixture tools/bundletool.jar' };
  expect(
    verifyAndroidAabIdentity(
      '/fixture;literal.aab',
      identity.android,
      tools,
      run as unknown as typeof spawnSync,
    ),
  ).toEqual(identity.android);
  expect(run).toHaveBeenCalledWith(
    'java',
    [
      '-jar',
      tools.bundletoolPath,
      'dump',
      'manifest',
      '--bundle=/fixture;literal.aab',
    ],
    expect.objectContaining({
      shell: false,
      windowsHide: true,
      timeout: 60000,
    }),
  );
  expect(() =>
    verifyAndroidAabIdentity(
      '/fixture.aab',
      { ...identity.android, versionCode: 242801 },
      tools,
      run as unknown as typeof spawnSync,
    ),
  ).toThrow(/AAB manifest identity/);
  run.mockReturnValueOnce({ status: 1, stdout: '', stderr: 'invalid bundle' });
  expect(() =>
    verifyAndroidAabIdentity(
      '/invalid.aab',
      identity.android,
      tools,
      run as unknown as typeof spawnSync,
    ),
  ).toThrow(/bundletool Android identity verification/);
});

test('verifies archive listings beyond the child-process default buffer without relaxing archive safety', () => {
  const listing = `${'Station.app/Contents/Resources/a-long-but-safe-bundled-module-path.js\n'.repeat(20000)}Station.app/Contents/Info.plist\n`;
  const run = vi.fn((command, args, options) => {
    let stdout =
      args[0] === '-tzf'
        ? listing
        : args[0] === '-tvzf'
          ? `-rw-r--r-- ${listing}`
          : '<plist/>';
    if (command === 'python3')
      stdout = JSON.stringify({
        CFBundleIdentifier: 'io.kontourai.station.nightly',
        CFBundleShortVersionString: identity.desktop.version,
        CFBundleVersion: identity.desktop.bundleVersion,
      });
    if (Buffer.byteLength(stdout) > (options.maxBuffer ?? 1024 * 1024))
      return { status: null, error: new Error('ENOBUFS') };
    return { status: 0, stdout, stderr: '' };
  });
  expect(() =>
    verifyMacosArchive('/fixture.app.tar.gz', identity.desktop, {
      run: run as unknown as typeof spawnSync,
      platform: 'linux',
    }),
  ).not.toThrow();
  run.mockImplementationOnce(() => ({
    status: 0,
    stdout: '../escape\n',
    stderr: '',
  }));
  expect(() =>
    verifyMacosArchive('/unsafe.app.tar.gz', identity.desktop, {
      run: run as unknown as typeof spawnSync,
      platform: 'linux',
    }),
  ).toThrow(/unsafe/);
});

describe('rolling desktop release query', () => {
  const version = identity.desktop.version;
  const published = (name: string) =>
    name === 'latest.json'
      ? name
      : name.replace('station-nightly-desktop-', `station-${version}-`);
  const release = {
    id: 9,
    url: 'https://api.github.test/releases/9',
    tag_name: 'nightly-desktop',
    target_commitish: 'main',
    draft: false,
    prerelease: true,
    published_at: '2026-08-30T00:00:00.000Z',
    assets: macRecords.map((record, index) => ({
      id: index + 1,
      name: published(record.name),
      size: record.size,
      digest: `sha256:${record.sha256}`,
      url: `https://api.github.test/assets/${index + 1}`,
      browser_download_url: `https://github.test/${published(record.name)}`,
    })),
  };
  // Stands in for `gh api`: answers the tag query, or prints the release
  // with `older` earlier versioned assets ahead of the cohort's, each with
  // the fields GitHub returns for a release asset.
  const fakeGh = `
    const [endpoint, release, older, sourceSha] = process.argv.slice(1);
    const api = 'https://api.github.test/';
    const bot = api + 'users/github-actions%5Bbot%5D';
    const uploader = {
      login: 'github-actions[bot]', id: 1, node_id: 'MDM6Qm90MQ==',
      avatar_url: 'https://avatars.github.test/in/1?v=4', gravatar_id: '',
      url: bot, html_url: 'https://github.test/apps/github-actions',
      followers_url: bot + '/followers',
      following_url: bot + '/following{/other_user}',
      gists_url: bot + '/gists{/gist_id}',
      starred_url: bot + '/starred{/owner}{/repo}',
      subscriptions_url: bot + '/subscriptions',
      organizations_url: bot + '/orgs', repos_url: bot + '/repos',
      events_url: bot + '/events{/privacy}',
      received_events_url: bot + '/received_events',
      type: 'Bot', user_view_type: 'public', site_admin: false,
    };
    if (endpoint.includes('/git/ref/tags/')) {
      process.stdout.write(JSON.stringify({
        ref: 'refs/tags/nightly-desktop',
        object: { type: 'commit', sha: sourceSha },
      }));
    } else {
      const body = JSON.parse(release);
      const earlier = Array.from({ length: Number(older) }, (_, index) => {
        const name = 'station-0.1.2-nightly.' + (20260101 + index) + '-macos-aarch64.app.tar.gz';
        return {
          url: api + 'repos/kontourai/station/releases/assets/' + (1000 + index),
          id: 1000 + index, node_id: 'RA_' + String(index).padStart(16, '0'),
          name, label: '', uploader, content_type: 'application/gzip',
          state: 'uploaded', size: 1, digest: 'sha256:' + '0'.repeat(64),
          download_count: 0, created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
          browser_download_url: 'https://github.test/kontourai/station/releases/download/nightly-desktop/' + name,
        };
      });
      body.assets = [...earlier, ...body.assets];
      process.stdout.write(JSON.stringify(body));
    }
  `;
  const realChild = (older: number) => {
    const sizes: number[] = [];
    const run = ((command: string, args: string[], options: object) => {
      expect(command).toBe('gh');
      const result = spawnSync(
        process.execPath,
        [
          '-e',
          fakeGh,
          args[1],
          JSON.stringify(release),
          String(older),
          sourceSha,
        ],
        options,
      );
      sizes.push(Buffer.byteLength(String(result.stdout ?? '')));
      return result;
    }) as unknown as typeof spawnSync;
    return { run, sizes };
  };
  const observe = (run: typeof spawnSync) =>
    observeGithubDesktopRelease(
      { ...identity.desktop, sourceSha, windows: true },
      macRecords,
      { run, now: () => new Date('2026-08-30T00:01:00.000Z') },
    );

  test('reads a release whose response is larger than the child-process default buffer', () => {
    const { run, sizes } = realChild(800);
    const observation = observe(run);
    // The release response, as the real child wrote it, is past 1 MiB.
    expect(Math.max(...sizes)).toBeGreaterThan(1024 * 1024);
    expect(observation.observed.assets.map((asset) => asset.name)).toEqual(
      macRecords.map((record) => published(record.name)),
    );
    expect(observation.observed.tagReference.sourceSha).toBe(sourceSha);
  });

  test('refuses a response past the capture bound instead of parsing part of it', () => {
    // 45,000 earlier assets is about 70 MiB, past the 64 MiB bound.
    const { run } = realChild(45_000);
    expect(() => observe(run)).toThrow(
      /gh api release query could not start: gh api .* wrote more than 67108864 bytes/,
    );
  });
});

// Archive safety (zip-slip): the verifier lists the archive and reads the one
// Info.plist to stdout; it never extracts to disk.
test('reads the macOS updater archive only by listing and stdout extraction', () => {
  const plist = 'Station.app/Contents/Info.plist';
  const run = vi.fn((command: string, args: string[]) => {
    if (command === 'python3')
      return {
        status: 0,
        stdout: JSON.stringify({
          CFBundleIdentifier: 'io.kontourai.station.nightly',
          CFBundleShortVersionString: identity.desktop.version,
          CFBundleVersion: identity.desktop.bundleVersion,
        }),
        stderr: '',
      };
    const listing = `${plist}\n`;
    return {
      status: 0,
      stdout:
        args[0] === '-tvzf'
          ? `-rw-r--r-- ${listing}`
          : args[0] === '-tzf'
            ? listing
            : '<plist/>',
      stderr: '',
    };
  });
  verifyMacosArchive('/fixture.app.tar.gz', identity.desktop, {
    run: run as unknown as typeof spawnSync,
    platform: 'linux',
  });
  expect(
    run.mock.calls
      .filter(([command]) => command === 'tar')
      .map(([, args]) => args),
  ).toEqual([
    ['-tzf', '/fixture.app.tar.gz'],
    ['-tvzf', '/fixture.app.tar.gz'],
    ['-xOzf', '/fixture.app.tar.gz', '--', plist],
  ]);
});

/**
 * A real admitted cohort with the Nightly delivery inventory, so the
 * subset verification below runs against candidates the structural state
 * machine actually emits rather than hand-shaped objects.
 */
const roots: string[] = [];
afterEach(() =>
  roots
    .splice(0)
    .forEach((root) => rmSync(root, { recursive: true, force: true })),
);
function cohortFixture() {
  const root = mkdtempSync(join(tmpdir(), 'station-verify-subset-'));
  roots.push(root);
  const files: Record<string, Record<string, Buffer>> = {
    android: { 'station-nightly-universal.aab': Buffer.from('aab bytes') },
    macos: Object.fromEntries(
      macRecords.map((record) => [record.name, Buffer.from(record.name)]),
    ),
  };
  const paths: Record<string, Record<string, string>> = {};
  for (const [platform, group] of Object.entries(files)) {
    paths[platform] = {};
    for (const [name, bytes] of Object.entries(group)) {
      const path = join(root, `${platform}-${name}`);
      writeFileSync(path, bytes);
      paths[platform][name] = path;
    }
  }
  const plan = createCohortPlan({
    channel: 'nightly',
    sourceSha,
    workflowRunId: '112061',
    versionIdentities: identity,
    availabilityPolicy: {
      releaseMode: 'per-platform',
      requiredReceipt: 'provider-backed',
      externalEvidenceAuthority: 'github-artifact-attestation',
    },
    requiredPlatforms: ['android', 'macos'],
  });
  const stage = (platform: 'android' | 'macos') => {
    const records = Object.entries(files[platform]).map(([name, bytes]) => ({
      name,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length,
    }));
    return createStageReceipt(plan, {
      platform,
      artifacts: Object.entries(files[platform]).map(([name, bytes]) => ({
        name,
        bytes,
      })),
      artifactAttestationClaim: {
        authority: 'github-artifact-attestation',
        repository: 'kontourai/station',
        workflowRef: `.github/workflows/nightly-native-stage.yml@${sourceSha}`,
        runId: '112061',
        subjectDigest: `sha256:${createHash('sha256').update(canonicalJson(records)).digest('hex')}`,
        verificationReference: `github:attestation:${platform}:112061`,
      },
    });
  };
  const admission = admitCohort(
    plan,
    [stage('android'), stage('macos')],
    files,
  );
  const claim = (
    platform: 'android' | 'macos',
    outcome: 'reported_success' | 'unknown' | 'not_attempted',
  ) =>
    recordProviderPromotion(beginPromotion(admission), {
      platform,
      outcome,
      providerEvidenceClaim: {
        provider: platform === 'android' ? 'google-play' : 'github-releases',
        immutableReference:
          outcome === 'reported_success'
            ? `${platform}:receipt:1`
            : `unresolved:run:112061:${platform}`,
        queryReceiptDigest: `sha256:${'b'.repeat(64)}`,
        cohortId: plan.cohortId,
        sourceSha,
      },
      ...(outcome === 'reported_success' ? {} : { recoveryAction: 'inspect' }),
    });
  return {
    root,
    paths,
    complete: finalizeCohort([
      claim('android', 'reported_success'),
      claim('macos', 'reported_success'),
    ]),
    macosOnly: finalizeCohort([
      claim('android', 'unknown'),
      claim('macos', 'reported_success'),
    ]),
    androidNeverRan: finalizeCohort([
      claim('android', 'not_attempted'),
      claim('macos', 'reported_success'),
    ]),
  };
}

describe('protected verifier verifies only the platforms that published (#1774)', () => {
  test("reads the shipped subset from each platform's own claim and refuses a candidate with nothing to verify", () => {
    const { complete, macosOnly } = cohortFixture();
    expect(shippedPlatforms(complete)).toEqual(['android', 'macos']);
    expect(shippedPlatforms(macosOnly)).toEqual(['macos']);
    expect(() =>
      shippedPlatforms({
        providerClaims: [{ platform: 'android', outcome: 'unknown' }],
      }),
    ).toThrow('no reported-success provider claim');
  });

  test('derives complete or partial from the observed providers and refuses an unobserved or over-observed platform', () => {
    const { complete, macosOnly, androidNeverRan } = cohortFixture();
    const play = { provider: 'google-play' };
    const github = { provider: 'github-releases' };
    expect(finalPlatformStates(complete, [play, github])).toMatchObject({
      state: 'complete',
      platforms: {
        android: { state: 'complete', provider: 'google-play' },
        macos: { state: 'complete', provider: 'github-releases' },
      },
    });
    // An `unknown` claim means the Android job ran and its outcome is
    // unresolved: the Play upload precedes the claim step, so the build may
    // already be live. That is NOT_VERIFIED, never "not published".
    const partial = finalPlatformStates(macosOnly, [github]);
    expect(partial).toMatchObject({
      state: 'partial',
      platforms: {
        android: {
          state: 'NOT_VERIFIED',
          outcome: 'unknown',
          reason:
            'android provider outcome unknown: unresolved:run:112061:android (the provider effect may already be live)',
        },
        macos: { state: 'complete', provider: 'github-releases' },
      },
    });
    // Only a job that never ran attempted no provider effect.
    expect(
      finalPlatformStates(androidNeverRan, [github]).platforms.android,
    ).toMatchObject({
      state: 'NOT_PUBLISHED',
      outcome: 'not_attempted',
      reason:
        'android provider outcome not_attempted: unresolved:run:112061:android',
    });
    // The claim digest binds the disclosure to the platform's own recorded
    // claim, so a reader can match it to that job's state artifact.
    const androidClaim = macosOnly.providerClaims.find(
      (claim: any) => claim.platform === 'android',
    );
    expect(partial.platforms.android.claimDigest).toBe(
      `sha256:${createHash('sha256').update(canonicalJson(androidClaim)).digest('hex')}`,
    );
    // A shipped platform without its observation, or an unshipped one with
    // an observation, is a receipt claiming what was not verified.
    expect(() => finalPlatformStates(macosOnly, [])).toThrow(
      'macos reported success but github-releases was not observed',
    );
    expect(() => finalPlatformStates(macosOnly, [play, github])).toThrow(
      'android did not report success but google-play was observed',
    );
    expect(() => finalPlatformStates(complete, [play])).toThrow(
      'macos reported success but github-releases was not observed',
    );
  });

  test("byte-verifies only the shipped platforms' staged artifacts and refuses an unadmitted group", () => {
    const { root, paths, complete, macosOnly } = cohortFixture();
    // The input is the real `artifact-input` writer's output, so this pins
    // the verifier to the shape the workflow actually hands it (the finalize
    // step on main never parsed it: the reader wanted `{artifacts:{…:"path"}}`
    // while the writer emits the admission shape `{…:{path}}`).
    const written = join(root, 'final-artifacts.json');
    const writer = spawnSync(
      process.execPath,
      [
        join(process.cwd(), 'scripts/release-cohort-workflow.mjs'),
        'artifact-input',
        written,
        ...Object.entries(paths).flatMap(([platform, group]) =>
          Object.entries(group).map(
            ([name, path]) => `${platform}=${name}=${path}`,
          ),
        ),
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(writer.status, writer.stderr).toBe(0);
    const input = () => JSON.parse(readFileSync(written, 'utf8'));
    expect(Object.keys(input()).sort()).toEqual(['android', 'macos']);
    expect(() =>
      requiredArtifactPaths(complete, { artifacts: input() }, [
        'android',
        'macos',
      ]),
    ).toThrow('unadmitted platform artifacts');
    const both = requiredArtifactPaths(complete, input(), ['android', 'macos']);
    expect(both.map((entry) => entry.platform)).toEqual([
      'android',
      'macos',
      'macos',
      'macos',
      'macos',
    ]);
    // The macOS-only night still receives the Android group from the
    // workflow; it is neither verified nor listed.
    const drifted = join(root, 'drifted.aab');
    writeFileSync(drifted, 'not the admitted bytes');
    const withDriftedAndroid = input();
    withDriftedAndroid.android['station-nightly-universal.aab'] = {
      path: drifted,
    };
    expect(
      requiredArtifactPaths(macosOnly, withDriftedAndroid, ['macos']).map(
        (entry) => entry.platform,
      ),
    ).toEqual(['macos', 'macos', 'macos', 'macos']);
    const withoutAndroid = input();
    delete withoutAndroid.android;
    expect(
      requiredArtifactPaths(macosOnly, withoutAndroid, ['macos']),
    ).toHaveLength(4);
    // The same drift is refused the moment Android is in the shipped set.
    expect(() =>
      requiredArtifactPaths(complete, withDriftedAndroid, ['android', 'macos']),
    ).toThrow(
      'artifact bytes drifted for android/station-nightly-universal.aab',
    );
    expect(() =>
      requiredArtifactPaths(complete, withoutAndroid, ['android', 'macos']),
    ).toThrow('artifact input has no android group');
    const unadmitted = input();
    unadmitted.ios = { 'app.ipa': { path: drifted } };
    expect(() =>
      requiredArtifactPaths(macosOnly, unadmitted, ['macos']),
    ).toThrow('unadmitted platform ios');
  });
});

describe('Google Play adapter run under the verifier limit', () => {
  const android = {
    packageName: 'io.kontourai.station.nightly',
    versionCode: 242800,
    versionName: '0.1.3-nightly.2428',
  };

  test('a child that outlives the limit is reported as unfinished with its stderr lines', () => {
    const retryLine =
      'Google Play cohort verification failed: read-track local deadline elapsed (attempt 1 of 3); retrying in 2000 ms from a new edit';
    const code = `process.stderr.write(${JSON.stringify(`${retryLine}\n`)}); setTimeout(() => {}, 30000);`;
    const run = ((command: string, _args: string[], options: object) =>
      spawnSync(command, ['-e', code], options)) as unknown as typeof spawnSync;
    let message = '';
    try {
      observeGooglePlayAdapter(android, run, { limitMs: 1_500 });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(
      'Google Play observation adapter did not finish within 1500 ms',
    );
    expect(message).toContain(retryLine);
    expect(message).not.toContain('could not start');
  });

  test('a child that cannot start keeps the could-not-start message', () => {
    const run = (() => ({
      error: new Error('spawn node ENOENT'),
      status: null,
      stderr: 'ignored',
    })) as unknown as typeof spawnSync;
    expect(() => observeGooglePlayAdapter(android, run)).toThrow(
      'release cohort verification failed: Google Play observation adapter could not start: spawn node ENOENT',
    );
  });
});
