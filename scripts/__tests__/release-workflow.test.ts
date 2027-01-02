import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, relative, resolve } from 'node:path';
import { load } from 'js-yaml';
import ts from 'typescript-api';
import { describe, expect, it } from 'vitest';
import {
  createNativeReleaseConfig,
  NATIVE_UPDATER_ARTIFACT_MODE,
} from '../lib/native-release-config.mjs';
import { ANCHORE_SBOM_ACTION } from '../release-container-sbom-source.mjs';
import { cyclonedxComponents } from '../release-sbom-fragments.mjs';
import {
  FIXTURE_TEST_TIMEOUT_MS,
  runBoundedFixture,
} from './helpers/bounded-fixture-process.mjs';

const root = resolve(import.meta.dirname, '../..');
const release = readFileSync(
  resolve(root, '.github/workflows/release.yml'),
  'utf8',
);
const macosArtifacts = readFileSync(
  resolve(root, 'ops/release/macos-notarized-artifacts.mjs'),
  'utf8',
);
const publish = readFileSync(
  resolve(root, '.github/workflows/publish-release.yml'),
  'utf8',
);
const mobileFeedTransaction = readFileSync(
  resolve(root, 'scripts/publish-mobile-feed-transaction.sh'),
  'utf8',
);
const android = readFileSync(
  resolve(root, '.github/workflows/build-android.yml'),
  'utf8',
);
// Staged Tauri builds live in the staging phase of the native cohort (#1453).
const nativeCohort = readFileSync(
  resolve(root, '.github/workflows/nightly-native-stage.yml'),
  'utf8',
);
const testFlightDelivery = readFileSync(
  resolve(root, '.github/workflows/testflight-delivery.yml'),
  'utf8',
);
const mobileReleaseGuide = readFileSync(
  resolve(root, 'docs/guides/mobile-release.md'),
  'utf8',
);

describe('mobile release hardening contract', () => {
  it('builds every mobile channel without a baked-in Station endpoint', () => {
    const workflows = [
      'build-android.yml',
      'release.yml',
      'testflight-delivery.yml',
      'internal-testflight.yml',
      'nightly-native-stage.yml',
      'nightly-native-cohort.yml',
    ];
    for (const workflow of workflows) {
      const text = readFileSync(
        resolve(root, '.github/workflows', workflow),
        'utf8',
      );
      expect(text, workflow).not.toMatch(
        /STATION_MOBILE_DEFAULT_ENDPOINT|mobile_endpoint/,
      );
    }
  });

  it('permits a provider retry only after the immutable source authority verifies', () => {
    expect(testFlightDelivery).toContain('verify-ios-testflight-authority.mjs');
    expect(testFlightDelivery).toContain('--authority-ref "$AUTHORITY_REF"');
    expect(testFlightDelivery).not.toContain(
      'Existing provider build has no durable source/IPA binding',
    );
  });
  it('binds emitted native and web versions to the tag authority', () => {
    expect(release).toContain('node scripts/product-version.mjs --check');
    expect(release).toContain('android_version_code=');
    expect(release).toContain('ios_bundle_version=');
    expect(release).toContain('macos_bundle_version=');
    expect(release).toContain(
      `STATION_BUILD_VERSION: \${{ needs.preflight.outputs.version }}`,
    );
    expect(release).toContain("versionCode='$ANDROID_VERSION_CODE'");
    expect(release).toContain('Print :CFBundleVersion');
    expect(release).toContain(
      `MACOS_BUNDLE_VERSION: ${githubExpression('needs.preflight.outputs.macos_bundle_version')}`,
    );
    expect(release).toContain(')" = "$MACOS_BUNDLE_VERSION"');
    expect(testFlightDelivery).toContain("inputs.channel == 'stable'");
    expect(release).toContain(
      `marketing_version: ${githubExpression('needs.preflight.outputs.version')}`,
    );
  });

  it('fails closed on update configuration and audits packaged capabilities', () => {
    // The feed contract is optional-but-fail-closed, the same shape as the
    // store credentials: when configured it is enforced byte for byte; when
    // absent the job continues to the store upload rather than exiting eleven
    // steps before reaching it (#2211). Both halves are asserted, because an
    // "optional" gate that stopped enforcing when configured would be the
    // regression, and one that still exits 1 when absent re-blocks the store
    // track it was unblocked for.
    expect(release.match(/Resolve native update feed contract/g)).toHaveLength(
      1,
    );
    // Count, do not merely find: there are two mobile jobs, so a `toContain`
    // stays green after one of them stops validating.
    expect(
      release.match(/native-update-feed\.mjs validate-config/g),
    ).toHaveLength(1);
    expect(release.match(/configured=false/g)).toHaveLength(1);
    expect(testFlightDelivery).toContain(
      'native-update-feed.mjs write-authority-receipt',
    );
    expect(testFlightDelivery).toContain(
      'TestFlight/App Store owns delivered iOS updates',
    );
    expect(testFlightDelivery).toContain(
      'Missing required protected channel value',
    );
    expect(release).toContain('vars.NATIVE_APP_UPDATE_FEED_URL');
    expect(release).toContain('VITE_NATIVE_APP_VERSION');
    expect(release).toContain('Audit packaged Android capabilities');
    expect(release).toContain('station-aab-manifest.xml');
    expect(testFlightDelivery).toContain('check-mobile-package.mjs ios --root');
    expect(publish).toContain(
      'Publish release and compensate to draft until feed verifies',
    );
    expect(publish).toContain('NATIVE_APP_UPDATE_PUBLISH_TOKEN');
    expect(mobileFeedTransaction).toContain(
      'node "$script_dir/native-update-feed.mjs" deploy',
    );
    expect(publish).toContain(
      'release-policy/scripts/publish-mobile-feed-transaction.sh',
    );
    const publishStep = namedStep(
      workflowJob(publish, 'publish'),
      'Publish release and compensate to draft until feed verifies',
    );
    expect(publishStep.run).toContain('feed_args=()');
    expect(publishStep.run).not.toContain(
      'Missing native update provider credential',
    );
    expect(mobileFeedTransaction.indexOf('validate-config')).toBeLessThan(
      mobileFeedTransaction.indexOf('gh release edit'),
    );
    expect(mobileFeedTransaction).toContain('if [[ "$custom_feed" != true ]]');
    expect(mobileReleaseGuide).toContain(
      'station-<channel>-ios-testflight-<bundle-version>',
    );
  });
});

describe('frozen stable client-build provenance', () => {
  it('makes every desktop and Android producer reuse and byte-verify the one preflight manifest', () => {
    const preflight = workflowJob(release, 'preflight');
    const create = namedStep(
      preflight,
      'Create one immutable native client provenance artifact',
    );
    expect(create.run).toContain('release-client-build-provenance.mjs create');
    expect(create.run).toContain('--source-ref "refs/tags/$RELEASE_TAG"');

    for (const jobName of ['desktop-windows', 'desktop-linux', 'android']) {
      const job = workflowJob(release, jobName);
      const downloaded = job.steps?.filter(
        (step) =>
          step.uses?.startsWith('actions/download-artifact@') &&
          step.with?.name ===
            'station-release-client-build-provenance-$' + '{{ github.run_id }}',
      );
      expect(
        downloaded,
        `${jobName} must fetch the preflight artifact`,
      ).toHaveLength(1);
      expect(downloaded?.[0]?.with?.path).toBe(
        'release-client-build-provenance',
      );

      const staged = namedStep(
        job,
        'Stage the preflight-bound native client provenance bytes',
      );
      expect(staged.run).toContain('release-client-build-provenance.mjs stage');
      expect(staged.run).toContain('--source-sha "$RELEASE_SHA"');
      expect(stepIndex(job, staged.name as string)).toBeLessThan(
        stepIndex(
          job,
          jobName === 'android'
            ? 'Build signed universal APK and AAB'
            : 'Fail closed and create tag-bound updater configuration',
        ),
      );
    }

    const windows = workflowJob(release, 'desktop-windows');
    const windowsBuild = namedStep(
      windows,
      'Build signed Windows staging candidate',
    );
    expect(windowsBuild.run).toContain('npm run build:desktop --');
    expect(windowsBuild.env).toMatchObject({
      STATION_CLIENT_BUILD_REUSE: '1',
    });
    expect(
      namedStep(windows, 'Verify versioned MSI build provenance').run,
    ).toContain(
      'MSI build provenance does not byte-equal the preflight manifest',
    );

    const linux = workflowJob(release, 'desktop-linux');
    const linuxBuilds = linux.steps?.filter((step) =>
      step.uses?.startsWith('tauri-apps/tauri-action@'),
    );
    expect(linuxBuilds).toHaveLength(2);
    for (const build of linuxBuilds ?? []) {
      expect(build.env).toMatchObject({ STATION_CLIENT_BUILD_REUSE: '1' });
    }
    const linuxVerify = namedStep(
      linux,
      'Verify every Linux package carries the exact preflight provenance bytes',
    );
    expect(linuxVerify.run).toContain(
      `bash scripts/verify-linux-packages.sh stable '${githubExpression('needs.preflight.outputs.sha')}'`,
    );
    expect(linuxVerify.run).toContain(
      'release-client-build-provenance/station-client-build.json',
    );
    expect(linuxVerify.run).toContain(
      '"$bundle"/deb/*.deb "$bundle"/rpm/*.rpm "$bundle"/appimage/*.AppImage',
    );

    const androidJob = workflowJob(release, 'android');
    // apkanalyzer fails on a bundle (#2473); the AAB goes through a
    // checksum-verified bundletool, and the verification precedes its use.
    const packagedAudit = String(
      namedStep(androidJob, 'Audit packaged Android capabilities').run,
    );
    expect(packagedAudit).not.toMatch(/apkanalyzer[^\n]*"\$aab"/);
    const verifyJar = packagedAudit.indexOf('sha256sum --check --status');
    const dumpAab = packagedAudit.indexOf(
      'dump manifest --bundle "$aab" > "$RUNNER_TEMP/station-aab-manifest.xml"',
    );
    expect(verifyJar).toBeGreaterThan(-1);
    expect(dumpAab).toBeGreaterThan(verifyJar);
    const nativeBuild = namedStep(
      androidJob,
      'Build signed universal APK and AAB',
    );
    expect(nativeBuild.env).toMatchObject({ STATION_CLIENT_BUILD_REUSE: '1' });
    const androidVerify = namedStep(
      androidJob,
      'Verify Play-bound Android archives carry the exact preflight provenance bytes',
    );
    expect(
      androidVerify.run.match(
        /--expected src-desktop\/station-client-build\.json/g,
      ),
    ).toHaveLength(2);
    expect(stepIndex(androidJob, androidVerify.name as string)).toBeLessThan(
      stepIndex(androidJob, 'Upload to Play internal testing track'),
    );
  });

  it('retains a failed Play observation journal separately from promotion authority', () => {
    const android = workflowJob(release, 'android');
    expectStepOrder(android, [
      'Upload to Play internal testing track',
      'Authenticate for Play bundle observation',
      'Observe exact candidate Play bundle after upload',
      'Retain failed Play observation journal',
    ]);
    const observation = namedStep(
      android,
      'Observe exact candidate Play bundle after upload',
    );
    expect(observation.env?.GOOGLE_PLAY_ACCESS_TOKEN).toBe(
      '$' + '{{ steps.play_observation_auth.outputs.access_token }}',
    );
    const journal = namedStep(
      android,
      'Retain failed Play observation journal',
    );
    expect(journal.if).toContain("steps.play_observation.outcome == 'failure'");
    expect(journal.with).toMatchObject({
      path: 'provider-receipts/android-store-authority.json.observation.json',
    });
    expect(journal.with?.name).not.toEqual(
      'station-android-store-authority-$' +
        '{{ needs.preflight.outputs.android_version_code }}',
    );
  });

  it('binds TestFlight provenance to the ref authority checked before signing', () => {
    const delivery = workflowJob(testFlightDelivery, 'deliver');
    const source = namedStep(delivery, 'Reconfirm exact frozen source');
    const stage = namedStep(
      delivery,
      'Stage immutable iOS client provenance resource',
    );
    expect(source.run).toContain(
      'echo "AUTHORITY_REF=$source_ref" >> "$GITHUB_ENV"',
    );
    expect(stage.run).toBe(
      'STATION_BUILD_BRANCH="$AUTHORITY_REF" node scripts/write-ios-build-manifest.mjs --config "$RUNNER_TEMP/tauri.ios.channel.json"',
    );
  });

  it('regenerates the Xcode project with the signing template after import and restages provenance before the signed build', () => {
    const delivery = workflowJob(testFlightDelivery, 'deliver');
    expectStepOrder(delivery, [
      'Initialize the channel-specific Xcode project',
      'Stage immutable iOS client provenance resource',
      'Import protected signing material bound to this channel',
      'Regenerate the Xcode project with the manual signing template',
      'Build signed and channel-audited iOS package',
    ]);
    const initialize = namedStep(
      delivery,
      'Initialize the channel-specific Xcode project',
    );
    expect(initialize.run).toContain('station_iOS/Info.plist');
    expect(initialize.run).toContain('gen/apple/station_iOS/Info.plist');
    // The signing template is derived from this spec, and Tauri re-renders
    // that template on the second init before the preserved manifest exists
    // again, so the resource must NOT be registered here (Nightly
    // 33904147780: xcodegen failed on the missing path).
    expect(initialize.run).not.toContain(
      'ensure-ios-privacy-manifest-resource.mjs',
    );
    const regenerate = namedStep(
      delivery,
      'Regenerate the Xcode project with the manual signing template',
    );
    const run = regenerate.run as string;
    expect(regenerate['working-directory']).toBe('src-desktop');
    expect(run).toContain(
      'npx tauri ios init --ci --skip-targets-install --config "$RUNNER_TEMP/tauri.ios.channel.json" --config "$RUNNER_TEMP/station-ios-signing.json"',
    );
    expect(run).toContain(
      "grep -Fq 'CODE_SIGN_STYLE: Manual' gen/apple/project.yml",
    );
    expect(run).toContain(
      "grep -Fq 'PROVISIONING_PROFILE_SPECIFIER:' gen/apple/project.yml",
    );
    expect(run).toContain('station_iOS/Info.plist');
    expect(run).toContain('gen/apple/station_iOS/Info.plist');
    const ensure =
      'node ../scripts/ensure-ios-privacy-manifest-resource.mjs gen/apple/project.yml';
    const regen =
      'xcodegen generate --spec gen/apple/project.yml --project gen/apple';
    // The regeneration deletes gen/apple, so the gitignored provenance
    // resource must be staged again afterwards or IPA verification fails.
    const restage =
      '(cd .. && STATION_BUILD_BRANCH="$AUTHORITY_REF" node scripts/write-ios-build-manifest.mjs --config "$RUNNER_TEMP/tauri.ios.channel.json")';
    expect(run.indexOf('rm -rf gen/apple')).toBeGreaterThanOrEqual(0);
    expect(run.indexOf(restage)).toBeGreaterThan(
      run.indexOf('rm -rf gen/apple'),
    );
    expect(run).toContain('test -s gen/apple/assets/station-build.json');
    // The manifest is registered only after the preserved file is restored,
    // and the Xcode project is regenerated from the amended spec only after
    // every directory the spec names exists (init ran xcodegen without the
    // resource, and `tauri ios build` reuses the generated project).
    const secondInit = run.indexOf('npx tauri ios init');
    const restore = run.indexOf('ditto "$preserved/$item" "gen/apple/$item"');
    expect(restore).toBeGreaterThan(secondInit);
    expect(run.indexOf(ensure)).toBeGreaterThan(restore);
    expect(run.indexOf(regen)).toBeGreaterThan(run.indexOf(restage));
    expect(run.indexOf(regen)).toBeGreaterThan(run.indexOf(ensure));
    expect(run).toContain(
      "grep -Fq 'PrivacyInfo.xcprivacy' gen/apple/station.xcodeproj/project.pbxproj",
    );
    // xcodegen rewrites Info.plist from the spec, and the Tauri-rendered spec
    // has no usage descriptions: the preserved plist is restored after the
    // regeneration and the keys the package audit demands are asserted there.
    const restoreInfoPlist =
      'ditto "$preserved/station_iOS/Info.plist" gen/apple/station_iOS/Info.plist';
    expect(run.indexOf(restoreInfoPlist)).toBeGreaterThan(run.indexOf(regen));
    for (const key of [
      'NSCameraUsageDescription',
      'NSMicrophoneUsageDescription',
      'NSLocalNetworkUsageDescription',
    ]) {
      expect(run).toContain(key);
    }
    expect(
      run.indexOf(
        'grep -Fq "<key>$key</key>" gen/apple/station_iOS/Info.plist',
      ),
    ).toBeGreaterThan(run.indexOf(restoreInfoPlist));
    expect(
      run.indexOf(
        "grep -Fq 'PrivacyInfo.xcprivacy' gen/apple/station.xcodeproj",
      ),
    ).toBeGreaterThan(run.indexOf(regen));
  });

  it('records the stable desktop timestamp as a verified common manifest, not an architecture-specific proxy', () => {
    const publishJob = workflowJob(publish, 'publish');
    const common = namedStep(
      publishJob,
      'Derive the common frozen desktop provenance only after all package gates',
    );
    expect(common.run).toContain(
      'cmp "$RUNNER_TEMP/station-client-build-aarch64.json" "$RUNNER_TEMP/station-client-build-x86_64.json"',
    );
    expect(common.run).toContain('station-desktop-common-client-build.json');
    const record = namedStep(
      publishJob,
      'Record the stable release in the deploy ledger',
    );
    expect(record.run).toContain(
      '--artifact-manifest "$RUNNER_TEMP/station-desktop-common-client-build.json"',
    );
    expect(record.run).not.toContain('station-client-build-aarch64.json');
  });
});

describe('nightly native product-version propagation', () => {
  it('passes the content-bound cohort version to each staged Tauri build', () => {
    const androidJob = workflowJob(nativeCohort, 'stage-android');
    const macosJob = workflowJob(nativeCohort, 'stage-macos');
    const tauriBuildSteps = [
      ...(androidJob.steps ?? []),
      ...(macosJob.steps ?? []),
    ].filter(
      (step) => !!step.run && /npx tauri(?: android)? build\b/.test(step.run),
    );
    expect(tauriBuildSteps).toHaveLength(2);
    expect(tauriBuildSteps[0].run).toContain('cohort-plan.json');
    expect(tauriBuildSteps[0].run).toContain('tauri android build --aab --apk');
    expect(tauriBuildSteps[1].run).toContain('cohort-plan.json');
    expect(tauriBuildSteps[1].run).toContain('tauri build --no-sign');
  });

  it('attests the staged Android, macOS, and Windows artifacts with one immutable action pin', () => {
    const expectedSubjects = {
      'stage-android': [
        'cohort-android/station-nightly-universal.aab',
        'cohort-android/station-nightly-universal.apk',
        'cohort-android/station-client-build.json',
        '',
      ].join('\n'),
      'stage-macos': [
        'cohort-macos/station-nightly-desktop-macos-aarch64.app.tar.gz',
        'cohort-macos/station-nightly-desktop-macos-aarch64.app.tar.gz.sig',
        'cohort-macos/station-nightly-desktop-macos-aarch64.dmg',
        'cohort-macos/station-client-build.json',
        '',
      ].join('\n'),
      'stage-windows': 'cohort-windows/*',
      'stage-linux': 'cohort-linux/*',
      'assemble-desktop': 'cohort/cohort-macos/latest.json',
    };
    const attestations = Object.entries(expectedSubjects).map(
      ([id, subjectPath]) => {
        const steps = workflowJob(nativeCohort, id).steps?.filter(({ uses }) =>
          uses?.startsWith('actions/attest-build-provenance@'),
        );
        expect(steps, id).toHaveLength(1);
        expect(steps?.[0]?.with).toEqual({ 'subject-path': subjectPath });
        const action = steps?.[0]?.uses;
        expect(action, id).toMatch(
          /^actions\/attest-build-provenance@[0-9a-f]{40}$/,
        );
        return action;
      },
    );
    expect(new Set(attestations).size).toBe(1);
  });

  it('reserves one macOS deadline before setup and carries the cohort bundle version through notarization', () => {
    const macosJob = workflowJob(nativeCohort, 'stage-macos');
    const deadline = namedStep(
      macosJob,
      'Reserve one fixed macOS cleanup deadline',
    );
    expect(deadline.id).toBe('macos_cohort_deadline');
    expect(deadline.run).toContain('(120 * 60) - cleanup_reserve_seconds');
    const setup = stepIndex(
      macosJob,
      'Fail closed and build/sign/notarize macOS staging artifacts',
    );
    expect(
      stepIndex(macosJob, 'Reserve one fixed macOS cleanup deadline'),
    ).toBeLessThan(setup);
    const staging = namedStep(
      macosJob,
      'Fail closed and build/sign/notarize macOS staging artifacts',
    );
    const deadlineExpression =
      '$' + '{{ steps.macos_cohort_deadline.outputs.epoch }}';
    expect(
      staging.run.match(
        new RegExp(deadlineExpression.replace(/[${}]/g, '\\$&'), 'g'),
      ),
    ).toHaveLength(3);
    expect(staging.run).toContain('--build "$build"');
    expect(staging.run).toContain('Print :CFBundleVersion');
    expect(staging.run).toContain(')" = "$bundle_version"');
  });
});

type WorkflowStep = {
  uses?: string;
  name?: string;
  run?: string;
  if?: string;
  'working-directory'?: string;
  shell?: string;
  with?: Record<string, unknown>;
  'continue-on-error'?: boolean | string;
  env?: Record<string, unknown>;
};
type WorkflowJob = {
  steps?: WorkflowStep[];
  defaults?: unknown;
  if?: string;
  needs?: string | string[];
  environment?: string;
  permissions?: Record<string, string>;
  env?: Record<string, unknown>;
  outputs?: Record<string, unknown>;
};
type Workflow = {
  on?: unknown;
  defaults?: unknown;
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
  permissions?: Record<string, string>;
  jobs?: Record<string, WorkflowJob>;
};

const POLICY_INTERPRETER =
  /(?:^|[\s;&|(])(node|bash|sh|python3?)\s+("[^"]*"|\S+)/g;
const EXECUTABLE_PATH = /\.(?:mjs|cjs|js|ts|mts|sh|py)$/;
// No `..` segment: `release-policy/../scripts/x` would run the tag's copy.
const POLICY_PATH =
  /^(?:\$PWD\/)?release-policy\/((?:(?!\.\.(?:\/|$))[\w.-]+\/)*(?!\.\.$)[\w.-]+)$/;
// The only shell variables allowed to name a program; each step that uses
// one must assign it a release-policy path.
const POLICY_VARIABLES = ['policy_script'];
// The only run steps that execute tag code: installing the tag's own locked
// dependency tree, which the policy scripts import from.
const TAG_EXECUTED_RUNS = ['npm run dependencies:ci'];

/** Per job, every repo program publish-release.yml runs; each must be policy. */
function policyEntryScripts(): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const [jobName, job] of Object.entries(workflow(publish).jobs ?? {})) {
    const invoked = new Set<string>();
    for (const step of job.steps ?? []) {
      if (typeof step.run !== 'string') continue;
      if (TAG_EXECUTED_RUNS.includes(step.run)) continue;
      const where = `${jobName}: ${step.name}`;
      expect(step.run, where).not.toMatch(
        /(?:^|[\s;&|(])(?:npm|pnpm|npx|yarn|eval|source|\.)\s|\b(?:ba)?sh\s+-c\b/,
      );
      // Any token that looks like a program file must be a policy path.
      for (const raw of step.run.split(/[\s;|&()<>`]+/)) {
        const token = raw.replace(/^[A-Za-z_]\w*=/, '').replace(/["']/g, '');
        if (!EXECUTABLE_PATH.test(token)) continue;
        const match = token.match(POLICY_PATH);
        expect(match?.[1], `${where}: ${token}`).toBeDefined();
        if (match) invoked.add(match[1]);
      }
      // Any interpreter's program argument must be inline code, a policy
      // path, or a policy variable assigned in this step. This catches an
      // extensionless or variable-built path such as `node "$dir/tool"`.
      for (const [, interpreter, raw] of step.run.matchAll(
        POLICY_INTERPRETER,
      )) {
        const argument = raw.replace(/"/g, '');
        const variable = argument.match(/^\$\{?(\w+)\}?$/)?.[1];
        if (interpreter === 'node' && ['-e', '-p'].includes(argument)) continue;
        if (variable !== undefined && POLICY_VARIABLES.includes(variable)) {
          expect(step.run, where).toMatch(
            new RegExp(`(?:^|\\s)${variable}=release-policy/`),
          );
          continue;
        }
        expect(argument, `${where}: ${interpreter}`).toMatch(POLICY_PATH);
      }
    }
    result[jobName] = [...invoked].sort();
  }
  return result;
}

/** The node programs a policy shell script runs, resolved beside itself. */
function shellPolicyPrograms(script: string): string[] {
  const source = readFileSync(resolve(root, script), 'utf8');
  const programs = Array.from(
    source.matchAll(/\bnode\s+"\$script_dir\/([\w.-]+\.mjs)"/g),
    (match) => `scripts/${match[1]}`,
  );
  // Every node call goes through $script_dir; a cwd-relative one would run
  // the tag's copy.
  expect(source.match(/\bnode\s/g)?.length ?? 0, script).toBe(programs.length);
  return [...new Set(programs)];
}

function workflow(file: string): Workflow {
  return load(file) as Workflow;
}

function workflowJob(file: string, name: string): WorkflowJob {
  const job = workflow(file).jobs?.[name];
  if (!job) throw new Error(`Missing ${name} workflow job.`);
  return job;
}

function namedStep(job: WorkflowJob, name: string): WorkflowStep {
  const step = job.steps?.find((candidate) => candidate.name === name);
  if (!step) throw new Error(`Missing ${name} workflow step.`);
  return step;
}

function stepIndex(job: WorkflowJob, name: string): number {
  const index = job.steps?.findIndex((candidate) => candidate.name === name);
  if (index === undefined || index < 0)
    throw new Error(`Missing ${name} workflow step.`);
  return index;
}

function expectStepOrder(job: WorkflowJob, names: string[]) {
  const indices = names.map((name) => stepIndex(job, name));
  expect(indices).toEqual([...indices].sort((left, right) => left - right));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mergeTauriConfigs(
  ...configs: ReadonlyArray<Record<string, unknown>>
): Record<string, unknown> {
  return configs.reduce<Record<string, unknown>>((merged, config) => {
    for (const [key, value] of Object.entries(config)) {
      const existing = merged[key];
      merged[key] =
        isPlainObject(existing) && isPlainObject(value)
          ? mergeTauriConfigs(existing, value)
          : value;
    }
    return merged;
  }, {});
}

function tauriConfig(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(root, 'src-desktop', name), 'utf8'));
}

function githubExpression(expression: string): string {
  return `\${{ ${expression} }}`;
}

describe('native release workflow topology', () => {
  it('requires an updater endpoint beside every updater public key in every workflow invocation', () => {
    const workflowDirectory = resolve(root, '.github/workflows');
    let publicKeyInvocations = 0;
    for (const filename of readdirSync(workflowDirectory).filter((name) =>
      /\.ya?ml$/.test(name),
    )) {
      const lines = readFileSync(
        resolve(workflowDirectory, filename),
        'utf8',
      ).split('\n');
      for (let index = 0; index < lines.length; index += 1) {
        if (!lines[index].includes('scripts/lib/native-release-config.mjs'))
          continue;
        let invocation = lines[index].trim();
        while (invocation.endsWith('\\')) {
          index += 1;
          invocation += ` ${lines[index]?.trim() ?? ''}`;
        }
        // Keys come from reviewed source, never from a workflow argument.
        expect(invocation, filename).not.toContain('--updater-public-key-file');
        if (invocation.includes('--updater-endpoint'))
          publicKeyInvocations += 1;
      }
    }
    expect(publicKeyInvocations).toBe(3);
  });

  it('lets only the protected signing job read the Stable updater key', () => {
    const jobs = Object.entries(
      (load(release) as { jobs: Record<string, WorkflowJob> }).jobs,
    );
    // No job reads the key Nightly signs with; one reads Stable's.
    expect(release).not.toContain('secrets.TAURI_SIGNING_');
    expect(
      jobs
        .filter(([, job]) => JSON.stringify(job).includes('STABLE_UPDATER_'))
        .map(([name]) => name),
    ).toEqual(['sign-desktop-updates']);
    const job = workflowJob(release, 'sign-desktop-updates');
    expect(job.environment).toBe('desktop-stable-signing');
    // Reading the environment's protection needs this; omitted means none.
    expect(job.permissions).toEqual({
      actions: 'read',
      contents: 'read',
      'id-token': 'write',
      attestations: 'write',
    });
    const { permissions } = load(release) as Workflow;
    expect(permissions).toMatchObject({ actions: 'read' });
    expect(workflowJob(release, 'preflight').permissions).toBeUndefined();
    for (const other of [nativeCohort, publish])
      expect(other).not.toMatch(/desktop-stable-signing|STABLE_UPDATER_/);
    // The key reaches the signing step alone, not the dependency install.
    const readers = (job.steps ?? []).filter((step) =>
      JSON.stringify(step).includes('secrets.'),
    );
    expect(readers.map((step) => step.name)).toEqual([
      'Sign each archive and verify it against the reviewed Stable key',
    ]);
    expect(workflowJob(release, 'assemble-draft').needs).toContain(
      'sign-desktop-updates',
    );
    // No dependency install: another package could replace the signer. The
    // signer is fetched after the archives, so none of them can touch it.
    const text = JSON.stringify(job);
    expect(text).not.toMatch(/dependencies:ci|npm (ci|install|run)|pnpm|npx/);
    expectStepOrder(job, [
      'Require the protected signing environment',
      'Download the unsigned desktop archives',
      'Fetch only the signer the lockfile pins',
      'Sign each archive and verify it against the reviewed Stable key',
    ]);
    // Stop the whole tag before any producer can upload a mobile build.
    const preflight = workflowJob(release, 'preflight');
    for (const [name, command] of [
      [
        'Require the protected update signing environment',
        'node scripts/check-signing-environment.mjs',
      ],
      [
        'Require distinct desktop updater keys',
        'node scripts/lib/desktop-updater-keys.mjs --print stable > /dev/null',
      ],
    ] as const) {
      const check = namedStep(preflight, name);
      expect(check.run).toBe(command);
      expect(check.if).toBeUndefined();
      expect(check['continue-on-error']).toBeUndefined();
    }
  });

  it('publishes only a release that carries the reviewed Stable key', () => {
    const job = workflowJob(publish, 'publish');
    const check = namedStep(
      job,
      'Download and revalidate every staged release asset',
    );
    const run = String(check.run);
    // Every mode takes it, and nothing is published before it.
    expect(check.if).toBeUndefined();
    const checkIndex = stepIndex(job, check.name as string);
    for (const [index, step] of (job.steps ?? []).entries())
      if (
        /gh release (upload|edit|create)|--mode apply|release-promotion\.mjs (plan|apply)/.test(
          String(step.run),
        )
      )
        expect(index, step.name).toBeGreaterThan(checkIndex);
    expect(run).toContain('desktop-updater-keys.mjs --print stable');
    expect(run).toContain(
      '--updater-public-key "$RUNNER_TEMP/station-stable-updater.pub"',
    );
  });

  it('binds every desktop build to the preflight-selected rolling updater channel', () => {
    const preflight = workflowJob(release, 'preflight');
    const source = namedStep(
      preflight,
      'Bind tag, package version, and source commit',
    );
    const sharedMapping =
      'node scripts/lib/native-release-config.mjs --tag "$RELEASE_TAG" --print-desktop-updater-tag';
    expect(source.run).toContain(`desktop_updater_tag=$(${sharedMapping})`);
    expect(source.run).toContain(
      'desktop_updater_endpoint=https://github.com/$' +
        '{GITHUB_REPOSITORY}/releases/download/$' +
        '{desktop_updater_tag}/latest.json',
    );

    for (const jobName of [
      'desktop-macos',
      'desktop-windows',
      'desktop-linux',
    ]) {
      const config = namedStep(
        workflowJob(release, jobName),
        'Fail closed and create tag-bound updater configuration',
      );
      expect(config.run).toContain(
        `--updater-endpoint "${githubExpression('needs.preflight.outputs.desktop_updater_endpoint')}"`,
      );
    }

    const publishResolve = namedStep(
      workflowJob(publish, 'resolve'),
      'Resolve tag to one immutable commit',
    );
    expect(publishResolve.run).toContain(
      'desktop_updater_tag=$(node release-policy/scripts/lib/native-release-config.mjs --tag "$RELEASE_TAG" --print-desktop-updater-tag)',
    );
  });

  it('publishes only produced updater artifacts before the rolling manifest and verifies the remote result', () => {
    const promotion = workflowJob(publish, 'publish');
    const assembly = namedStep(
      promotion,
      'Assemble and validate the rolling desktop updater channel',
    );
    const publishStep = namedStep(
      promotion,
      'Publish and verify the rolling desktop updater channel',
    );
    expect(promotion.env?.DESKTOP_UPDATER_TAG).toBe(
      githubExpression('needs.resolve.outputs.desktop_updater_tag'),
    );
    expectStepOrder(promotion, [
      'Assemble and validate the rolling desktop updater channel',
      'Publish release and compensate to draft until feed verifies',
      'Publish and verify the rolling desktop updater channel',
      'Record the stable release in the deploy ledger',
    ]);

    for (const platform of [
      'darwin-aarch64',
      'darwin-x86_64',
      'windows-x86_64',
      'linux-x86_64',
    ])
      expect(assembly.run).toContain(`--platform ${platform}`);
    expect(assembly.run).not.toMatch(
      /--platform (?:windows|linux)-(?:aarch64|arm64)/,
    );
    expect(assembly.run).toContain('.app.tar.gz.sig');
    expect(assembly.run).toContain('.msi.zip.sig');
    expect(assembly.run).toContain('.AppImage.tar.gz.sig');
    expect(assembly.run).toContain('--asset-file');
    expect(assembly.run).toContain('--assert-not-regressing');
    expect(assembly.run).toMatch(
      /if \[\[ "\$ALLOW_UPDATER_POINTER_REGRESSION" == true \]\]; then\s+pointer_guard\+=\(--allow-regression\)\s+fi/,
    );
    expect(assembly.run.match(/--allow-regression/g)).toHaveLength(1);
    expect(assembly.run).toContain('mkdir -p updater-channel-assets');
    expect(assembly.run).toContain(
      'policy_script=release-policy/scripts/lib/tauri-updater-manifest.mjs',
    );
    expect(assembly.run).not.toContain(
      'node scripts/lib/tauri-updater-manifest.mjs',
    );
    expect(assembly.run).toContain('--verify');
    expect(publishStep.run).toContain('--verify');
    expect(publishStep.run).not.toContain(
      'node scripts/lib/tauri-updater-manifest.mjs',
    );
    expect(publishStep.run).toContain('cmp updater-channel-assets/latest.json');
    expect(publishStep.run).toContain('compensate_pointer');
    expect(publishStep.run).toContain('updater-channel-current/latest.json');
    expect(publishStep.run).toContain('gh release delete-asset');
    // The compensation window is the highest-risk sequence in the release
    // path, so pin it as an ordered CHAIN of line numbers rather than a pair
    // of `indexOf` offsets. `indexOf` returns -1 when a needle is absent and
    // -1 is less than any real offset, so a two-term `toBeLessThan` passes
    // when `trap - ERR` is DELETED — the exact bug it was written to catch —
    // and also when it is hoisted above `--verify`, which is strictly worse
    // (the pointer advances to an unverified manifest with no compensation).
    // Requiring every step to be found makes an absent line fail closed.
    const publishLines = publishStep.run.split('\n');
    const lineIndex = (needle: string) => {
      const index = publishLines.findIndex((line) => line.includes(needle));
      expect(index, `missing from the publish step: ${needle}`).toBeGreaterThan(
        -1,
      );
      return index;
    };
    const armed = lineIndex('trap compensate_pointer ERR');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell-array expansion asserted in the workflow source.
    const archives = lineIndex('"${updater_args[@]}"');
    const flagged = lineIndex('pointer_mutation_started=true');
    const pointerWrite = lineIndex('updater-channel-assets/latest.json');
    const verified = lineIndex('--verify');
    const disarmed = lineIndex('trap - ERR');
    const notes = lineIndex('gh release edit');
    // Arm before any upload; set the flag before the clobbering pointer write
    // so a death mid-`--clobber` is still compensable; verify before
    // disarming; and leave only the cosmetic notes edit outside the window.
    expect(armed).toBeLessThan(archives);
    expect(archives).toBeLessThan(flagged);
    expect(flagged).toBeLessThan(pointerWrite);
    expect(pointerWrite).toBeLessThan(verified);
    expect(verified).toBeLessThan(disarmed);
    expect(disarmed).toBeLessThan(notes);

    const uploadLines = publishStep.run
      .split('\n')
      .filter(
        (line) =>
          line.includes('gh release upload') &&
          !line.includes('updater-channel-current'),
      );
    expect(uploadLines).toHaveLength(2);
    expect(uploadLines[0]).toContain('"$' + '{updater_args[@]}"');
    expect(uploadLines[0]).not.toContain('latest.json');
    expect(uploadLines[1]).toContain('updater-channel-assets/latest.json');
  });

  it('probes the rolling release before public mutation and serializes all channel writers', () => {
    const parsed = workflow(publish);
    const resolve = workflowJob(publish, 'resolve');
    const promotion = workflowJob(publish, 'publish');
    const source = namedStep(resolve, 'Resolve tag to one immutable commit');
    expect(workflowJob(publish, 'qualification').uses).toBe(
      './.github/workflows/full-regression.yml',
    );
    expect(promotion.needs).toEqual(['resolve', 'qualification', 'advisory']);
    expect(parsed.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(source.run).toContain('gh release view "$desktop_updater_tag"');
    expect(source.run).not.toContain('2>/dev/null || true');
    expect(source.env?.ALLOW_PUBLISHED_POINTER_REPAIR).toBe(
      githubExpression('inputs.allow_published_pointer_repair'),
    );
    expect(source.run).toMatch(
      /tag_release_state" == false && "\$ALLOW_PUBLISHED_POINTER_REPAIR" == true/,
    );
    expect(source.run).toContain('ALLOW_EMPTY_UPDATER_CHANNEL_BOOTSTRAP');
    expect(source.run).toContain('has assets but no latest.json');
    expect(source.run).toContain('pointer_repair_only=true');
    expect(resolve.outputs?.pointer_repair_only).toBe(
      githubExpression('steps.source.outputs.pointer_repair_only'),
    );
    const pointerRepairGuard = githubExpression(
      "needs.resolve.outputs.mode != 'rc' && needs.resolve.outputs.pointer_repair_only != 'true' && steps.promotion.outputs.repair_only != 'true'",
    );
    for (const stepName of [
      'Authenticate to GHCR with the ephemeral workflow token',
      'Promote only the recorded immutable GHCR digest',
      'Mint the ledger push token',
      'Record the stable release in the deploy ledger',
    ])
      expect(namedStep(promotion, stepName).if).toBe(pointerRepairGuard);
    expect(
      namedStep(
        promotion,
        'Publish release and compensate to draft until feed verifies',
      ).if,
    ).toBe(
      githubExpression(
        "needs.resolve.outputs.pointer_repair_only != 'true' && steps.promotion.outputs.repair_only != 'true'",
      ),
    );
    expect(
      namedStep(
        promotion,
        'Publish and verify the rolling desktop updater channel',
      ).if,
    ).toBe(
      "needs.resolve.outputs.mode != 'rc' && !inputs.repair_app_store_feed_only",
    );
    expect(promotion.needs).toEqual(['resolve', 'qualification', 'advisory']);
    expect(parsed.concurrency).toEqual({
      group: 'station-release-publish',
      'cancel-in-progress': false,
    });
    for (const jobName of ['resolve', 'publish']) {
      const checkout = namedStep(
        workflowJob(publish, jobName),
        'Check out default-branch release policy',
      );
      expect(checkout.with).toMatchObject({
        ref: githubExpression(
          jobName === 'resolve'
            ? 'github.event.repository.default_branch'
            : 'needs.resolve.outputs.policy_sha',
        ),
        path: 'release-policy',
      });
    }
    expectStepOrder(promotion, [
      'Assemble and validate the rolling desktop updater channel',
      'Promote only the recorded immutable GHCR digest',
      'Publish release and compensate to draft until feed verifies',
    ]);
  });

  it('executes every publish-time policy script from the pinned default-branch checkout (#2676)', () => {
    // A tag's scripts are frozen forever, so the tag supplies release CONTENT
    // (release-assets/, manifests, git history) and every executed policy
    // script comes from release-policy/. This reads the PARSED run bodies, so
    // a folded scalar is seen. What a static scan CANNOT see: a program path
    // assembled at runtime without a script extension and run by something
    // other than an interpreter listed below (e.g. `./"$(cat f)"`), or tag
    // files a policy script itself chooses to load as code.
    const policyEntries = policyEntryScripts();
    expect(policyEntries).toEqual({
      resolve: [
        'scripts/lib/native-release-config.mjs',
        'scripts/release-promotion.mjs',
      ],
      qualification: [],
      advisory: [],
      publish: [
        'scripts/deploy-ledger.mjs',
        // #2959: the host-stream manifest signer and its publication checks.
        'scripts/ecosystem-manifest.mjs',
        'scripts/lib/deploy-ledger-commit.mjs',
        'scripts/lib/desktop-updater-keys.mjs',
        'scripts/lib/stable-desktop-downloads.mjs',
        'scripts/lib/tauri-updater-manifest.mjs',
        'scripts/native-update-feed.mjs',
        'scripts/portable-release-publication.mjs',
        'scripts/promote-store-release.mjs',
        'scripts/publish-mobile-feed-transaction.sh',
        'scripts/release-artifacts.mjs',
        'scripts/release-promotion.mjs',
        'scripts/release-sbom-predicates.mjs',
        'scripts/verify-release-checksums.sh',
      ],
      'host-pointer': ['scripts/portable-release-publication.mjs'],
      'release-availability': ['scripts/release-availability-driver.mjs'],
    });

    const parsed = workflow(publish);
    expect(parsed.defaults).toBeUndefined();
    for (const [jobName, job] of Object.entries(parsed.jobs ?? {})) {
      if (jobName === 'advisory') {
        expect(job.uses).toBe('./.github/workflows/release-advisory.yml');
        expect(job.with?.source_sha).toBe(
          githubExpression('needs.resolve.outputs.sha'),
        );
        expect(job.with?.policy_sha).toBe(
          githubExpression('needs.resolve.outputs.policy_sha'),
        );
        continue;
      }
      if (jobName === 'qualification') {
        expect(job.uses).toBe('./.github/workflows/full-regression.yml');
        expect(job.with?.source_sha).toBe(
          githubExpression('needs.resolve.outputs.sha'),
        );
        expect(job.if).toBe(
          "needs.resolve.outputs.pointer_repair_only != 'true'",
        );
        continue;
      }
      // A job-level default working directory would silently re-root every
      // relative path below, including `release-policy/...`.
      expect(job.defaults, jobName).toBeUndefined();
      for (const step of job.steps ?? []) {
        const where = `${jobName}: ${step.name ?? step.uses ?? step.run}`;
        expect(step['working-directory'], where).toBeUndefined();
        expect(step.shell, where).toBeUndefined();
        // Only SHA-pinned remote actions: `./...` would run the tag's action.
        if (step.uses !== undefined)
          expect(step.uses, where).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
      }
      const checkout = namedStep(
        job,
        'Check out default-branch release policy',
      );
      expect(checkout.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
      expect(checkout.with).toMatchObject({
        ref:
          jobName === 'resolve'
            ? githubExpression('github.event.repository.default_branch')
            : githubExpression('needs.resolve.outputs.policy_sha'),
        path: 'release-policy',
      });
    }
    // The ledger commit-back runs in the policy checkout: its ancestry guard
    // and changelog slice need main's full history, and its push authenticates
    // with the app token only.
    expect(
      namedStep(
        workflowJob(publish, 'publish'),
        'Check out default-branch release policy',
      ).with,
    ).toMatchObject({ 'fetch-depth': 0, 'persist-credentials': false });
  });

  it('runs one policy revision across every job (#2676)', () => {
    // Only resolve reads the moving default branch; later jobs check out the
    // exact commit it recorded, so the jobs cannot straddle a main push.
    const parsed = workflow(publish);
    for (const [jobName, job] of Object.entries(parsed.jobs)) {
      for (const step of job.steps ?? []) {
        if (!String(step.uses ?? '').startsWith('actions/checkout@')) continue;
        if (
          String(step.with?.ref ?? '').includes(
            'github.event.repository.default_branch',
          )
        )
          expect(jobName).toBe('resolve');
      }
    }
    const resolveJob = workflowJob(publish, 'resolve');
    expect(resolveJob.outputs?.policy_sha).toBe(
      githubExpression('steps.source.outputs.policy_sha'),
    );
    const source = namedStep(resolveJob, 'Resolve tag to one immutable commit');
    expect(source.run).toContain(
      'policy_sha=$(git -C release-policy rev-parse HEAD)',
    );
    expect(source.run).toContain('[[ "$policy_sha" =~ ^[0-9a-f]{40}$ ]]');
    expect(source.run).toContain('echo "policy_sha=$policy_sha"');
    for (const jobName of ['publish', 'release-availability']) {
      const job = workflowJob(publish, jobName);
      expect([job.needs].flat(), jobName).toContain('resolve');
    }
  });

  it('pins the bare packages policy scripts import from the tag install (#2676)', () => {
    // Policy scripts run from release-policy/ but resolve bare imports from
    // the TAG's node_modules (the only install in each job). An old tag can
    // only supply what its lockfile installed, so a new bare import in any
    // policy script can break publishing old tags. Adding one is a reviewed
    // decision: update this list and confirm old tags install it. Imports
    // are parsed with TypeScript's preProcessFile (static and dynamic
    // `import`), not substring-matched.
    const entries = new Set<string>();
    for (const scripts of Object.values(policyEntryScripts()))
      for (const script of scripts) {
        if (script.endsWith('.mjs')) entries.add(script);
        else
          for (const program of shellPolicyPrograms(script))
            entries.add(program);
      }
    // The shell entries' programs are part of the graph too.
    expect([...entries]).toContain('scripts/native-update-feed.mjs');
    const bare = new Map<string, Set<string>>();
    const seen = new Set<string>();
    const pending = [...entries].map((entry) => resolve(root, entry));
    while (pending.length > 0) {
      const file = pending.pop() as string;
      if (seen.has(file)) continue;
      seen.add(file);
      const { importedFiles } = ts.preProcessFile(
        readFileSync(file, 'utf8'),
        true,
        true,
      );
      for (const { fileName: specifier } of importedFiles) {
        if (specifier.startsWith('node:')) continue;
        if (specifier.startsWith('.')) {
          const target = resolve(dirname(file), specifier);
          expect(existsSync(target), `${file} -> ${specifier}`).toBe(true);
          pending.push(target);
          continue;
        }
        const importers = bare.get(specifier) ?? new Set<string>();
        importers.add(relative(root, file));
        bare.set(specifier, importers);
      }
    }
    expect(seen.size).toBeGreaterThan(entries.size);
    expect(
      Object.fromEntries(
        [...bare].map(([specifier, importers]) => [
          specifier,
          [...importers].sort(),
        ]),
      ),
    ).toEqual({
      'ajv/dist/2020.js': ['scripts/lib/release-artifacts.mjs'],
      semver: ['scripts/native-update-feed.mjs'],
    });
  });

  it('does not expose write or provider credentials to setup and install steps', () => {
    for (const [file, jobs] of [
      [release, ['assemble-draft']],
      [publish, ['resolve', 'publish', 'release-availability']],
    ] as const) {
      for (const name of jobs) {
        const job = workflowJob(file, name);
        expect(Object.keys(job.env ?? {}).join(',')).not.toMatch(
          /GH_TOKEN|GITHUB_TOKEN|NATIVE_APP_UPDATE_PUBLISH_TOKEN|TAURI_SIGNING_PUBLIC_KEY/,
        );
        for (const step of job.steps ?? []) {
          if (
            step.run === 'npm run dependencies:ci' ||
            step.uses?.includes('setup-node')
          )
            expect(Object.keys(step.env ?? {}).join(',')).not.toMatch(
              /GH_TOKEN|GITHUB_TOKEN|NATIVE_APP_UPDATE_PUBLISH_TOKEN|TAURI_SIGNING_PUBLIC_KEY/,
            );
        }
      }
    }
    // No publish-release checkout leaves the job token in .git/config, where
    // the tag-controlled `dependencies:ci` could read it. No exceptions: the
    // resolve tag fetch passes its token in process-scoped config, and the
    // ledger helper does the same with the app token.
    const checkouts = Object.entries(workflow(publish).jobs ?? {}).flatMap(
      ([jobName, job]) =>
        (job.steps ?? [])
          .filter((step) => step.uses?.startsWith('actions/checkout@'))
          .map((step) => [jobName, step] as const),
    );
    // #2959 adds the host-pointer job's policy checkout.
    expect(checkouts).toHaveLength(7);
    for (const [jobName, step] of checkouts)
      expect(step.with?.['persist-credentials'], jobName).toBe(false);
  });

  it('runs the pnpm production SBOM producer against the authoritative lock', () => {
    const directory = mkdtempSync(resolve(tmpdir(), 'station-npm-sbom-probe-'));
    try {
      const output = resolve(directory, 'npm.cdx.json');
      execFileSync(
        process.execPath,
        ['scripts/generate-pnpm-sbom.mjs', '--output-file', output],
        { cwd: root, stdio: 'pipe', timeout: 30_000, windowsHide: true },
      );
      const inventory = JSON.parse(readFileSync(output, 'utf8'));
      expect(inventory.specVersion).toBe('1.6');
      expect(inventory.components.length).toBeGreaterThan(0);
      expect(
        inventory.components.some(
          (entry: any) => entry.name === '@cyclonedx/cyclonedx-npm',
        ),
      ).toBe(false);
      const conduitVersion = JSON.parse(
        readFileSync(resolve(root, 'package.json'), 'utf8'),
      ).dependencies['@kontourai/conduit'] as string;
      expect(
        inventory.components.some(
          (entry: any) =>
            entry.purl === `pkg:npm/%40kontourai/conduit@${conduitVersion}`,
        ),
      ).toBe(true);
      // Read from the workspace manifest rather than restated: release-please
      // bumps this version on its own schedule, and a hardcoded copy makes
      // every release break a test that is really asserting "the SBOM lists
      // our workspace package", not "it is at 0.5.0".
      const sharedVersion = JSON.parse(
        readFileSync('packages/shared/package.json', 'utf8'),
      ).version as string;
      const sharedPurl = `pkg:npm/%40kontourai/station-shared@${sharedVersion}`;
      expect(inventory.components).toContainEqual(
        expect.objectContaining({
          name: '@kontourai/station-shared',
          purl: sharedPurl,
        }),
      );
      expect(cyclonedxComponents(inventory, 'npm')).toContainEqual(
        expect.objectContaining({
          name: '@kontourai/station-shared',
          purl: sharedPurl,
        }),
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('makes the tag workflow the sole draft owner and the manual workflow the sole publisher', () => {
    expect(workflow(release).on).toEqual({ push: { tags: ['v*'] } });
    // Persistent runners only execute reviewed manual dispatches or protected
    // main pushes. The Android verification lane must never gain tag/release
    // triggers — pin the full topology exactly.
    expect(workflow(android).on).toEqual({
      workflow_dispatch: {
        inputs: {
          isolated_onboarding: {
            description:
              'Build a separate onboarding Dev app; non-main refs only',
            type: 'boolean',
            default: false,
          },
        },
      },
      push: {
        branches: ['main'],
        paths: [
          '.github/workflows/build-android.yml',
          'src-desktop/**',
          'scripts/check-android-16kb-alignment.mjs',
          'scripts/read-android-build-provenance.mjs',
          'scripts/reclaim-android-runner-disk.sh',
          'scripts/resolve-android-build-run.mjs',
          'scripts/write-android-build-manifest.mjs',
          // #3175: desktop-build-manifest.mjs imports the bounded capture.
          'scripts/lib/bounded-capture.mjs',
          'scripts/lib/android-build-manifest.mjs',
          'scripts/lib/desktop-build-manifest.mjs',
          'package.json',
          'pnpm-lock.yaml',
          'pnpm-workspace.yaml',
          'patches/**',
        ],
      },
    });
    expect(release).toContain('assemble-draft:');
    expect(release).toContain('gh release create');
    expect(release).not.toContain('gh release edit');
    expect(release).not.toContain('softprops/action-gh-release');
    expect(publish).toContain('workflow_dispatch:');
    expect(publish).toContain('environment: native-release-publish');
    expect(mobileFeedTransaction).toContain('gh release edit');
    expect(publish).toContain('validate --assets-dir release-assets');
  });

  it('admits draft and promotion effects only after pinned SBOM generation and predicate validation', () => {
    const container = workflowJob(release, 'container');
    const assemble = workflowJob(release, 'assemble-draft');
    const promotion = workflowJob(publish, 'publish');
    expect(container.needs).toEqual([
      'preflight',
      'full-regression',
      'advisory',
    ]);
    expect(container.permissions).toMatchObject({
      attestations: 'write',
      'id-token': 'write',
      packages: 'write',
    });
    expect(
      namedStep(
        container,
        'Scan immutable linux/amd64 image digest with pinned Syft',
      ),
    ).toMatchObject({
      uses: ANCHORE_SBOM_ACTION,
      with: {
        format: 'cyclonedx-json@1.6',
        image:
          'ghcr.io/$' +
          '{{ github.repository }}@$' +
          '{{ steps.platforms.outputs.amd64 }}',
        'syft-version': 'v1.51.0',
        'upload-artifact': false,
        'upload-release-assets': false,
      },
    });
    expect(
      namedStep(
        container,
        'Scan immutable linux/arm64 image digest with pinned Syft',
      ),
    ).toMatchObject({
      uses: ANCHORE_SBOM_ACTION,
      with: {
        format: 'cyclonedx-json@1.6',
        image:
          'ghcr.io/$' +
          '{{ github.repository }}@$' +
          '{{ steps.platforms.outputs.arm64 }}',
      },
    });
    for (const name of [
      'Scan immutable linux/amd64 image digest with pinned Syft',
      'Scan immutable linux/arm64 image digest with pinned Syft',
    ])
      expect(Object.keys(namedStep(container, name).with ?? {}).sort()).toEqual(
        [
          'format',
          'image',
          'output-file',
          'syft-version',
          'upload-artifact',
          'upload-release-assets',
        ],
      );
    expect(release).toContain('syft-version: v1.51.0');
    expect(release).not.toContain('syft-version: 1.51.0');
    expectStepOrder(container, [
      'Create immutable container release descriptor',
      'Resolve exact immutable platform digests from the manifest list',
      'Scan immutable linux/amd64 image digest with pinned Syft',
      'Scan immutable linux/arm64 image digest with pinned Syft',
      'Bind the scanner inventory to the immutable release descriptor',
      'Transfer scanner inventory through scratch only',
    ]);
    expect(
      namedStep(
        container,
        'Bind the scanner inventory to the immutable release descriptor',
      ).run,
    ).toContain('release-container-sbom-source.mjs');
    expect(assemble.needs).toContain('container');
    expect(assemble.environment).toBe('native-release');
    expectStepOrder(assemble, [
      'Download producing release assets into scratch',
      'Admit only producer release assets, never scanner scratch',
      'Download the descriptor-bound scanner inventory into scratch',
      'Generate canonical SBOM fragments and assets',
      'Assemble and validate one deterministic inventory',
      'Attest the inventory and checksum protocol roots',
      'Create exactly one draft and upload validated assets',
    ]);
    expect(
      namedStep(assemble, 'Generate canonical SBOM fragments and assets').run,
    ).toContain('release-sbom-fragments.mjs');
    expect(
      namedStep(assemble, 'Generate canonical SBOM fragments and assets').run,
    ).toContain(
      '--container-source "$RUNNER_TEMP/station-container-sbom-source/station-container-source.json"',
    );
    expect(
      namedStep(assemble, 'Assemble and validate one deterministic inventory')
        .run,
    ).toContain('release-sbom-predicates.mjs --assets-dir release-assets');
    expect(
      namedStep(assemble, 'Assemble and validate one deterministic inventory')
        .run,
    ).toContain(
      '--sbom-context "$RUNNER_TEMP/station-release-sbom-fragments/context.json"',
    );
    expect(
      namedStep(
        assemble,
        'Create exactly one draft and upload validated assets',
      ).run,
    ).toContain('gh release create');
    expect(promotion.environment).toBe('native-release-publish');
    expectStepOrder(promotion, [
      'Download and revalidate every staged release asset',
      'Verify GitHub provenance for every downloaded asset',
      'Assemble and validate the rolling desktop updater channel',
      'Promote only the recorded immutable GHCR digest',
    ]);
    const installIndex = promotion.steps?.findIndex(
      (step) => step.run === 'npm run dependencies:ci',
    );
    expect(installIndex).toBeGreaterThanOrEqual(0);
    expect(installIndex).toBeLessThan(
      stepIndex(
        promotion,
        'Download and revalidate every staged release asset',
      ),
    );
    expect(
      namedStep(promotion, 'Download and revalidate every staged release asset')
        .run,
    ).toContain('release-sbom-predicates.mjs --assets-dir release-assets');
    expect(
      namedStep(
        promotion,
        'Verify GitHub provenance for every downloaded asset',
      ).run,
    ).toContain('gh attestation verify');
  });

  it('builds every desktop target through pinned tauri-action v1 without release mutation', () => {
    expect(release).toContain(
      'tauri-apps/tauri-action@2bdb93444bec41549fade7826d20ae1631b599eb',
    );
    expect(release).toContain('macos-15');
    expect(release).toContain('macos-15-intel');
    expect(release).toContain('windows-latest');
    expect(release).toContain('ubuntu-22.04');
    expect(release).toContain('desktop-macos:');
    expect(release).toContain('desktop-windows:');
    expect(release).toContain('desktop-linux:');
    expect(release).not.toContain('release-credentials:');
    expect(release).not.toContain('releaseDraft:');
    expect(release).not.toContain('releaseName:');
  });

  it('seals embedded macOS code before API-key notarization and derives every release asset afterwards', () => {
    const macos = workflowJob(release, 'desktop-macos');
    expectStepOrder(macos, [
      'Reserve macOS release cleanup window',
      'Build an unsigned macOS staging candidate',
      'Seal, notarize, and derive canonical macOS artifacts',
    ]);
    expect(macos['timeout-minutes']).toBe(120);
    expect(
      namedStep(macos, 'Reserve macOS release cleanup window').run,
    ).toContain('105 * 60');
    const gate = namedStep(
      macos,
      'Fail closed and create tag-bound updater configuration',
    );
    expect(gate.run).toContain(
      'APPLE_API_KEY_ID APPLE_API_ISSUER_ID APPLE_API_PRIVATE_KEY',
    );
    expect(gate.run).not.toContain('APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID');
    const seal = namedStep(
      macos,
      'Seal, notarize, and derive canonical macOS artifacts',
    );
    expect(seal.run).toContain('macos-notarized-artifacts.mjs');
    expect(seal.run).toContain('macos-signing-readiness.mjs unlock');
    expect(seal.run).toContain('macos-signing-readiness.mjs probe');
    expect(seal.run.indexOf('macos-signing-readiness.mjs unlock')).toBeLessThan(
      seal.run.indexOf('macos-notarized-artifacts.mjs'),
    );
    expect(seal.run).toContain('station-notary-api-key.p8');
    expect(seal.run).toContain('app_candidates=()');
    expect(seal.run).toContain(
      'done < <(find "src-desktop/target/$' +
        "{{ matrix.target }}/release/bundle/macos\" -maxdepth 1 -type d -name '*.app' -print0)",
    );
    expect(seal.run).toContain("while IFS= read -r -d '' app_candidate; do");
    expect(seal.run).toContain('app_candidates+=("$app_candidate")');
    expect(seal.run).toContain('test "$' + '{#app_candidates[@]}" -eq 1');
    expect(seal.run).toContain('app="$' + '{app_candidates[0]}"');
    expect(seal.run).not.toContain('-print -quit');
    expect(seal.run).toContain('macos-notarized-artifacts.mjs --app "$app"');
    expect(seal.run).toContain(
      `--deadline-epoch "\${{ steps.macos_release_deadline.outputs.epoch }}"`,
    );
    // Preview and stable keep the serial staple-then-package order, so an
    // application copied out of the disk image carries its own local ticket.
    // Only the Nightly cohort opts into the overlapped notarization waits.
    expect(seal.run).not.toContain('--overlap-notarization');
    expect(seal.env).toMatchObject({
      APPLE_API_KEY_ID: `\${{ secrets.APPLE_API_KEY_ID }}`,
      APPLE_API_ISSUER_ID: `\${{ secrets.APPLE_API_ISSUER_ID }}`,
      APPLE_API_PRIVATE_KEY: `\${{ secrets.APPLE_API_PRIVATE_KEY }}`,
    });
    expect(
      namedStep(macos, 'Build an unsigned macOS staging candidate').run,
    ).toContain('--no-sign --bundles app');
    expect(
      namedStep(macos, 'Build an unsigned macOS staging candidate').env,
    ).toMatchObject({ STATION_CLIENT_BUILD_REUSE: '1' });
    const stagedProvenance = namedStep(
      macos,
      'Stage the preflight-bound native client provenance bytes',
    );
    expect(stagedProvenance.run).toContain(
      'release-client-build-provenance.mjs stage',
    );
    expect(seal.run).toContain('release-client-build-provenance.mjs verify');
    expect(seal.run).toContain(
      '--expected src-desktop/station-client-build.json',
    );
    const embeddedSealing = macosArtifacts.indexOf(
      'await sealEmbeddedMacosMachOBounded(app, identity, {',
    );
    expect(embeddedSealing).toBeGreaterThan(-1);
    expect(embeddedSealing).toBeLessThan(
      macosArtifacts.indexOf('const outerSigningArgs = ['),
    );
    expect(embeddedSealing).toBeLessThan(
      macosArtifacts.indexOf(
        'appNotarization = submit(command, zip, key, keyId, issuer, logger);',
      ),
    );
    expect(macosArtifacts).toContain("receipt.status !== 'Accepted'");
    expect(macosArtifacts).toContain(
      'fs.rmSync(root, { recursive: true, force: true })',
    );
    expect(macosArtifacts).toContain("'DMG staple validation'");
    expect(macosArtifacts).toContain("'updater archive derivation'");
    expect(macosArtifacts).toContain('runBoundedCommand');
    expect(release).toContain('Cleanup macOS Developer ID keychain');
  });

  it('admits exactly one relative macOS app discovered by the release workflow', () => {
    const directory = mkdtempSync(
      resolve(tmpdir(), 'station-macos-discovery-'),
    );
    const bundleRoot = resolve(
      directory,
      'src-desktop/target/aarch64-apple-darwin/release/bundle/macos',
    );
    const macos = workflowJob(release, 'desktop-macos');
    const seal = namedStep(
      macos,
      'Seal, notarize, and derive canonical macOS artifacts',
    );
    const discovery = seal.run
      .slice(seal.run.indexOf('app_candidates=()'))
      .split('printf \'%s\' "$APPLE_API_PRIVATE_KEY"')[0]
      .replace('$' + '{{ matrix.target }}', 'aarch64-apple-darwin');
    const runDiscovery = () =>
      execFileSync(
        '/bin/bash',
        ['-e', '-c', `${discovery}\nprintf '%s' "$app"`],
        { cwd: directory, encoding: 'utf8', stdio: 'pipe', timeout: 10_000 },
      );
    try {
      mkdirSync(resolve(bundleRoot, 'Station.app'), { recursive: true });
      expect(runDiscovery()).toBe(
        'src-desktop/target/aarch64-apple-darwin/release/bundle/macos/Station.app',
      );
      mkdirSync(resolve(bundleRoot, 'Unexpected.app'));
      expect(runDiscovery).toThrow();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('installs the hash-pinned dmgbuild without secrets and hands its absolute path to both macOS packagers', () => {
    const install = 'Install the hash-pinned macOS DMG layout tool';
    const dmgbuild = '--dmgbuild "$RUNNER_TEMP/station-dmgbuild/bin/dmgbuild"';
    for (const [file, jobName, seal] of [
      [
        release,
        'desktop-macos',
        'Seal, notarize, and derive canonical macOS artifacts',
      ],
      [
        nativeCohort,
        'stage-macos',
        'Fail closed and build/sign/notarize macOS staging artifacts',
      ],
    ]) {
      const job = workflowJob(file, jobName);
      expect(stepIndex(job, install), jobName).toBeLessThan(
        stepIndex(job, seal),
      );
      const step = namedStep(job, install);
      // Installing reads no secret; the signing step's own env is unchanged.
      expect(step.env, jobName).toBeUndefined();
      expect(step.run, jobName).not.toContain('secrets.');
      expect(step.run, jobName).toContain('set -euo pipefail');
      expect(step.run, jobName).toContain(
        'python3 -m venv "$RUNNER_TEMP/station-dmgbuild"',
      );
      expect(step.run, jobName).toContain(
        '"$RUNNER_TEMP/station-dmgbuild/bin/python" -m pip install --disable-pip-version-check --no-input --no-cache-dir --require-hashes --only-binary :all: --no-deps -r ops/release/dmg/requirements.txt',
      );
      const invocations = namedStep(job, seal)
        .run.split('\n')
        .filter((line) => line.includes('macos-notarized-artifacts.mjs'));
      expect(invocations, jobName).toHaveLength(1);
      expect(invocations[0], jobName).toContain(dmgbuild);
    }
    // Every requirement is an exact version with a pinned wheel digest.
    const requirements = readFileSync(
      resolve(root, 'ops/release/dmg/requirements.txt'),
      'utf8',
    )
      .replace(/\\\n\s*/g, ' ')
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.startsWith('#'));
    expect(requirements.map((line) => line.split('==')[0]).sort()).toEqual([
      'dmgbuild',
      'ds-store',
      'mac-alias',
    ]);
    for (const line of requirements)
      expect(line).toMatch(
        /^[a-z-]+==\d+(?:\.\d+)+ +--hash=sha256:[0-9a-f]{64}$/,
      );
  });

  it('builds deb and rpm before the signed AppImage overlay without post-sign mutation', () => {
    const debAndRpm = `args: --target x86_64-unknown-linux-gnu --bundles deb,rpm --config ${githubExpression('runner.temp')}/tauri.version.conf.json`;
    const appImage = `args: --target x86_64-unknown-linux-gnu --bundles appimage --config ${githubExpression('github.workspace')}/src-desktop/tauri.linux-appimage.conf.json --config ${githubExpression('runner.temp')}/tauri.release.conf.json`;
    expect(release).toContain(
      'node scripts/lib/native-release-config.mjs --tag "$RELEASE_TAG" --channel-identity --output "$RUNNER_TEMP/tauri.version.conf.json"',
    );
    expect(release.indexOf(debAndRpm)).toBeGreaterThanOrEqual(0);
    expect(release.indexOf(appImage)).toBeGreaterThan(
      release.indexOf(debAndRpm),
    );
    expect(release).not.toContain('STATION_APPIMAGE_RUNTIME_STAGING');
    expect(release.indexOf('Stage canonical Linux artifacts')).toBeGreaterThan(
      release.indexOf(appImage),
    );
    expect(release).not.toContain('appimage-tool');
    expect(release).not.toContain('appimagetool');
  });

  it('ships native Linux packages alongside the AppImage in both release paths', () => {
    const job = workflowJob(nativeCohort, 'stage-linux');
    const verify = namedStep(job, 'Verify and stage Linux packages');
    expectStepOrder(job, [
      'Build the exact reserved Linux version',
      'Verify and stage Linux packages',
    ]);
    expect(verify.env ?? {}).not.toHaveProperty('TAURI_SIGNING_PRIVATE_KEY');
    for (const ext of ['rpm', 'deb', 'AppImage']) {
      expect(release).toContain(
        `release-assets/station-\${RELEASE_TAG}-linux-x86_64.${ext}"`,
      );
      expect(verify.run).toContain(`"$base.${ext}"`);
      expect(
        readFileSync(
          resolve(root, '.github/workflows/nightly-native-cohort.yml'),
          'utf8',
        ),
      ).toContain(
        `linux=station-nightly-desktop-linux-x86_64.${ext}=cohort/cohort-linux/`,
      );
    }
    expect(verify.run).toContain(
      'bash scripts/verify-linux-packages.sh nightly "$GITHUB_SHA" "$RUNNER_TEMP/linux-build.json"',
    );
    expect(verify.run).toContain('"$base.deb" "$base.rpm" "$base.AppImage"');
    expect(verify.run).toContain('"$base.AppImage.sig"');
  });

  it('installs the RPM digest and extraction tools for both Linux producers', () => {
    for (const job of [
      workflowJob(nativeCohort, 'stage-linux'),
      workflowJob(release, 'desktop-linux'),
    ]) {
      const install = job.steps?.find((step) =>
        step.run?.includes('sudo apt-get install -y'),
      );
      expect(install?.run).toContain('rpm libarchive-tools');
    }
    const verifier = readFileSync(
      resolve(root, 'scripts/verify-linux-packages.sh'),
      'utf8',
    );
    expect(verifier).toMatch(
      /rpm --checksig "\$package"\s+bsdtar -xf "\$package" -C "\$root"/,
    );
    expect(verifier).not.toMatch(/^\s*rpm2cpio\b/m);
    expect(verifier).toContain('release-client-build-provenance.mjs verify');
    expect(verifier).toContain(
      '--source-sha "$sha" --expected "$expected" --actual "$manifest"',
    );
  });

  it('keeps updater mode aligned with the archive assets staged for every desktop', () => {
    const effectiveReleaseConfig = createNativeReleaseConfig({
      tag: 'v0.1.0',
      updaterKeys: { stable: 'stable-key', nightly: 'nightly-key' },
      updaterEndpoint:
        'https://github.com/kontourai/station/releases/download/stable-desktop/latest.json',
    });
    expect(effectiveReleaseConfig.bundle?.createUpdaterArtifacts).toBe(
      NATIVE_UPDATER_ARTIFACT_MODE,
    );
    expect(NATIVE_UPDATER_ARTIFACT_MODE).toBe('v1Compatible');
    expect(effectiveReleaseConfig.plugins?.updater?.endpoints).toEqual([
      'https://github.com/kontourai/station/releases/download/stable-desktop/latest.json',
    ]);
    expect(macosArtifacts).toContain(
      'Tauri updater signer did not produce a signature',
    );
    // Build jobs stage no signature; sign-desktop-updates makes every one.
    expect(release).not.toContain('*.msi.zip.sig');
    expect(release).not.toContain('*.AppImage.tar.gz.sig');
    expect(release).not.toContain('*.AppImage.sig');
  });

  it('keeps unsigned builds as verification-only and gates every distributable signing path', () => {
    expect(android).not.toContain('refs/tags/');
    expect(android).not.toContain('gh release');
    expect(android).not.toContain('sed -i');
    expect(android).toContain('station-android-unsigned-verification');
    expect(release).toContain('desktop-updater-keys.mjs --print stable');
    expect(release).toContain('native-release-config.mjs');
    expect(release).toContain('environment: native-release');
    expect(release).toContain('ios-simulator:');
    expect(release).toContain('--no-sign');
    expect(workflowJob(release, 'ios-device')).toMatchObject({
      uses: './.github/workflows/testflight-delivery.yml',
      secrets: 'inherit',
    });
    expect(testFlightDelivery).toContain('APPLE_PROVISIONING_PROFILE_BASE64');
    expect(testFlightDelivery).toContain(
      'npx tauri ios build --export-method app-store-connect',
    );
    expect(release).not.toContain('--export-method release-testing');
    expect(testFlightDelivery).toContain(
      'node scripts/check-ios-store-profile.mjs --station "$profile" --label APPLE_PROVISIONING_PROFILE_BASE64',
    );
    expect(testFlightDelivery).toContain(
      'MobileDevice/Provisioning Profiles/$profile_uuid.mobileprovision',
    );
    expect(testFlightDelivery).not.toContain(
      'MobileDevice/Provisioning Profiles/station.mobileprovision',
    );
    expect(testFlightDelivery).toContain(
      'node scripts/check-ios-store-profile.mjs --station "$app/embedded.mobileprovision" --label \'exported IPA embedded.mobileprovision\'',
    );
    expect(release).toContain('APPLE_DEVELOPER_ID_CERTIFICATE_BASE64');
    expect(release).toContain('Get-AuthenticodeSignature');
    expect(release).toContain(
      '--config "$RUNNER_TEMP/tauri.windows.release.conf.json"',
    );
    expect(macosArtifacts).toContain(
      "['--verify', '--deep', '--strict', '--verbose=2', app]",
    );
    expect(release).toContain(
      'codesign -d --verbose=4 "$app" 2>&1 | grep -F \'flags=0x10000(runtime)\'',
    );
    const stableMacos = tauriConfig('tauri.conf.json').bundle as Record<
      string,
      Record<string, unknown>
    >;
    expect(stableMacos.macOS.hardenedRuntime).toBe(true);
    expect(testFlightDelivery).toContain('embedded.mobileprovision');
    expect(macosArtifacts).toContain("'DMG staple validation'");
    const stableAndroid = workflowJob(release, 'android');
    expect(stableAndroid.env).toMatchObject({
      ANDROID_UPLOAD_CERT_SHA256: githubExpression(
        'vars.ANDROID_UPLOAD_CERT_SHA256',
      ),
    });
    expectStepOrder(stableAndroid, [
      'Verify Android package version and platform signatures',
      'Stage canonical Android artifacts',
      'Upload to Play internal testing track',
    ]);
    const verification = namedStep(
      stableAndroid,
      'Verify Android package version and platform signatures',
    );
    expect(verification.if).toBeUndefined();
    expect(verification['continue-on-error']).toBeUndefined();
    const commands = verification.run?.split('\n').map((line) => line.trim());
    expect(commands).toContain(
      'node scripts/verify-android-apk-signature.mjs "$apk" "$ANDROID_UPLOAD_CERT_SHA256" "$apksigner"',
    );
    expect(commands).toContain(
      'node scripts/verify-android-aab-signature.mjs "$aab" "$ANDROID_UPLOAD_CERT_SHA256"',
    );
    expect(release).toContain('station-ios-simulator-verification');
  });

  it('uses checked-in mobile configs and removes the legacy post-publish manifest mutation', () => {
    expect(
      readFileSync(
        resolve(root, 'src-desktop/tauri.android.conf.json'),
        'utf8',
      ),
    ).toContain('minSdkVersion');
    expect(
      readFileSync(resolve(root, 'src-desktop/tauri.ios.conf.json'), 'utf8'),
    ).toContain('minimumSystemVersion');
    expect(() =>
      readFileSync(resolve(root, '.github/workflows/update-manifest.yml')),
    ).toThrow();
    expect(release).not.toContain('npm run build:native-client');
    for (const name of ['android', 'ios-simulator']) {
      const commands =
        workflowJob(release, name)
          .steps?.map((step) => step.run ?? '')
          .join('\n') ?? '';
      const build = `npx tauri ${name === 'android' ? 'android' : 'ios'} build`;
      expect(commands.split(build)).toHaveLength(2);
      expect(commands.indexOf('test ! -e dist-ui')).toBeGreaterThan(-1);
      expect(commands.indexOf('test ! -e dist-ui')).toBeLessThan(
        commands.indexOf(build),
      );
      expect(commands.indexOf('test -s dist-ui/index.html')).toBeGreaterThan(
        commands.indexOf(build),
      );
    }
    expect(release).not.toContain(
      'npm run build:sdk && npm run build:connect && npm run build:desktop:resources',
    );
  });

  it('preserves immutable container provenance and refuses release asset replacement', () => {
    expect(release).toContain('docker/setup-qemu-action@');
    expect(release).toContain(
      'labels: $' + '{{ steps.metadata.outputs.labels }}',
    );
    expect(release).toContain('STATION_RELEASE_SHA=');
    expect(release).toContain('subject-digest:');
    expect(release).not.toContain('--clobber');
    expect(publish).toContain('gh release download "$RELEASE_TAG"');
    expect(publish).toContain("--pattern '*'");
    expect(release).toContain('station-container-release.json');
    expect(publish).toContain('test "$resolved" = "$digest"');
    expect(publish).toContain('"$image@$digest"');
    expect(publish).toContain('group: station-release-publish');
  });

  it('binds every native build to the authoritative package version', () => {
    expect(release).toContain('--check-package-json package.json');
    expect(release).toContain('--tag "$RELEASE_TAG"');
    expect(release).toContain('Print :CFBundleShortVersionString');
    expect(release).toContain("versionName='$RELEASE_VERSION'");
    expect(release).toContain('MSI filename does not carry release version');
  });

  // #4929: Beta is retired. Every tagged release, candidate or final, builds
  // the Stable desktop, Android and iOS identity with no channel overlay.
  it('builds every tagged release with Stable identity and no Beta overlay', () => {
    expect(release).not.toContain('beta_desktop_config');
    expect(release).not.toContain('BETA_DESKTOP_CONFIG');
    expect(release).not.toContain('tauri.beta.conf.json');
    expect(release).not.toContain('io.kontourai.station.beta');
    expect(release).not.toContain('FIREBASE_APP_ID_BETA');
    expect(release).not.toMatch(/'preview'|-preview/);
    expect(release).toContain('android_package=io.kontourai.station');
    expect(release).toContain('android_product_name=Station');
    expect(release).toContain('--channel-identity');
    expect(release).toContain("package: name='$ANDROID_PACKAGE_NAME'");
    expect(release).toContain("application-label:'$ANDROID_PRODUCT_NAME'");
    expect(release).toContain(
      `packageName: ${githubExpression('needs.preflight.outputs.android_package')}`,
    );
    expect(release).not.toContain(
      'ios build --export-method app-store-connect --channel-identity',
    );
    expect(release).toContain(
      'node scripts/apply-android-channel-icons.mjs stable',
    );
    expect(release).toContain(
      'node scripts/ios-channel-icons.mjs verify stable',
    );
    expect(release.match(/STATION_CHANNEL: (.+)/g)).toEqual(
      Array(4).fill(
        `STATION_CHANNEL: ${githubExpression('needs.preflight.outputs.channel')}`,
      ),
    );
    const iosDevice = workflowJob(release, 'ios-device') as unknown as {
      with: Record<string, string>;
    };
    expect(iosDevice.with.channel).toBe(
      githubExpression('needs.preflight.outputs.channel'),
    );
    expect(workflowJob(release, 'ios-simulator').if).toBe(
      githubExpression("needs['full-regression'].result == 'success'"),
    );
  });

  describe('preflight tag binding (executed)', () => {
    const packageVersion = JSON.parse(
      readFileSync(resolve(root, 'package.json'), 'utf8'),
    ).version as string;
    const [major, minor, patch] = packageVersion.split('.').map(Number);
    const band = major * 10_000_000 + minor * 10_000 + patch * 100;

    // Runs the real preflight script up to the git tag lookup, which needs a
    // pushed tag, and reports the values it would emit.
    function preflightValues(tag: string): Record<string, string> {
      const source = namedStep(
        workflowJob(release, 'preflight'),
        'Bind tag, package version, and source commit',
      );
      const run = source.run ?? '';
      const stop = run.indexOf('release_sha=$(git rev-list');
      expect(stop).toBeGreaterThan(0);
      const names = [
        'release_version',
        'release_kind',
        'release_channel',
        'desktop_updater_tag',
        'android_package',
        'android_product_name',
        'android_version_code',
        'ios_bundle_version',
        'macos_bundle_version',
      ];
      const report = names
        .map((name) => `printf '%s=%s\\n' ${name} "$${name}"`)
        .join('\n');
      const output = execFileSync(
        'bash',
        ['-e', '-c', `${run.slice(0, stop)}\n${report}`],
        {
          cwd: root,
          encoding: 'utf8',
          env: { ...process.env, RELEASE_TAG: tag },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      return Object.fromEntries(
        output
          .trim()
          .split('\n')
          .map((line) => line.split(/=(.*)/s).slice(0, 2)),
      );
    }

    it('builds an rc tag as Stable with the bare base version and the rc store slot', () => {
      expect(preflightValues(`v${packageVersion}-rc.3`)).toEqual({
        release_version: packageVersion,
        release_kind: 'rc',
        release_channel: 'stable',
        desktop_updater_tag: 'stable-desktop',
        android_package: 'io.kontourai.station',
        android_product_name: 'Station',
        android_version_code: String(band + 3),
        ios_bundle_version: String(band + 3),
        macos_bundle_version: String(band + 3),
      });
    });

    it('builds a final tag in store slot 99', () => {
      expect(preflightValues(`v${packageVersion}`)).toMatchObject({
        release_version: packageVersion,
        release_kind: 'final',
        release_channel: 'stable',
        android_version_code: String(band + 99),
      });
    });

    it.each([
      `v${packageVersion}-preview.1`,
      `v${packageVersion}-rc.0`,
      `v${packageVersion}-rc.99`,
    ])('refuses %s', (tag) => {
      expect(() => preflightValues(tag)).toThrow();
    });
  });

  it.each([
    ['refs/tags/v0.2.0-rc.3', 0],
    ['refs/tags/v0.2.0', 0],
    ['refs/tags/v0.2.0-preview.1', 1],
    ['refs/tags/v0.2.0-rc.0', 1],
  ])('TestFlight source-ref policy (executed) for %s', (sourceRef, status) => {
    const guards = testFlightDelivery
      .split('\n')
      .filter((line) => line.includes('[[ "$source_ref" =~'))
      .map((line) => line.trim());
    expect(guards).toHaveLength(2);
    expect(new Set(guards).size).toBe(1);
    const result = spawnSync('bash', ['-e', '-c', guards[0]], {
      encoding: 'utf8',
      env: { ...process.env, source_ref: sourceRef },
      windowsHide: true,
    });
    expect(result.status).toBe(status);
  });

  it('authenticates Play uploads with short-lived GitHub OIDC credentials', () => {
    const android = release.slice(
      release.indexOf('\n  android:'),
      release.indexOf('\n  ios-simulator:'),
    );
    expect(android).toContain('id-token: write');
    expect(android).toContain(
      'google-github-actions/auth@9f7340860df7cdfaba9f643d21e26ff0024a5e77',
    );
    expect(android).toContain(
      'google-github-actions/get-secretmanager-secrets@bc9c54b29fdffb8a47776820a7d26e77b379d262',
    );
    expect(android).toContain(
      'serviceAccountJson: $' +
        '{{ steps.google_auth.outputs.credentials_file_path }}',
    );
    expect(android).not.toContain('PLAY_SERVICE_ACCOUNT_JSON');
    expect(android).not.toContain('serviceAccountJsonPlainText');
    expect(android).not.toContain('secrets.ANDROID_KEYSTORE');
  });

  it('keeps the base implicit and merges the tag overlay last', () => {
    const tagConfig = `${githubExpression('runner.temp')}/tauri.release.conf.json`;
    const versionConfig = `${githubExpression('runner.temp')}/tauri.version.conf.json`;

    expect(release).not.toContain('--config src-desktop/tauri.conf.json');
    expect(release).toContain(
      `npx tauri build --no-sign --bundles app --target ${githubExpression('matrix.target')} --config ${tagConfig}`,
    );
    expect(
      namedStep(
        workflowJob(release, 'desktop-windows'),
        'Build signed Windows staging candidate',
      ).run,
    ).toMatch(
      /--config "\$RUNNER_TEMP\/tauri\.windows\.release\.conf\.json"\s*\\\s*--config "\$RUNNER_TEMP\/tauri\.release\.conf\.json"/,
    );
    expect(release).toContain(
      `args: --target x86_64-unknown-linux-gnu --bundles deb,rpm --config ${versionConfig}`,
    );
    expect(release).toContain(
      `args: --target x86_64-unknown-linux-gnu --bundles appimage --config ${githubExpression('github.workspace')}/src-desktop/tauri.linux-appimage.conf.json --config ${tagConfig}`,
    );
    expect(release).toContain(
      'npx tauri android init --ci --skip-targets-install --config "$RUNNER_TEMP/tauri.release.conf.json"',
    );
    expect(release).toContain(
      'npx tauri android build --apk --aab --config "$RUNNER_TEMP/tauri.release.conf.json"',
    );

    const base = tauriConfig('tauri.conf.json');
    const appImage = tauriConfig('tauri.linux-appimage.conf.json');
    const stable = mergeTauriConfigs(
      base,
      createNativeReleaseConfig({ tag: 'v2.3.4', channelIdentity: true }),
    );
    // A release candidate merges to the same Stable app at the bare base
    // version; only its store build number differs (#4929).
    const candidateAppImage = mergeTauriConfigs(
      base,
      appImage,
      createNativeReleaseConfig({ tag: 'v2.3.4-rc.5', channelIdentity: true }),
    );

    expect(stable.version).toBe('2.3.4');
    expect(stable.identifier).toBe('io.kontourai.station');
    expect(stable.productName).toBe('Station');
    expect((stable.build as Record<string, unknown>).beforeBuildCommand).toBe(
      'npm run build:native-client',
    );
    expect(candidateAppImage.version).toBe('2.3.4');
    expect(candidateAppImage.identifier).toBe('io.kontourai.station');
    expect(candidateAppImage.productName).toBe('Station');
    expect(
      (candidateAppImage.bundle as Record<string, Record<string, unknown>>)
        .macOS.bundleVersion,
    ).toBe('20030405');
  });

  it('attests each producing lane and verifies all draft assets before publish', () => {
    expect(
      (
        (release + testFlightDelivery).match(
          /subject-path: release-assets\/\*/g,
        ) ?? []
      ).length,
    ).toBeGreaterThanOrEqual(7);
    expect(release).toContain(
      'Attest the inventory and checksum protocol roots',
    );
    expect(publish).toContain('for asset in release-assets/*');
    expect(publish).toContain('gh attestation verify "$asset"');
    expect(publish).toContain('--deny-self-hosted-runners');
  });

  it('executes checksum verification relative to the asset directory', () => {
    const directory = mkdtempSync(
      resolve(tmpdir(), 'station-release-checksums-'),
    );
    const archive = Buffer.from('portable');
    const payload = Buffer.from('payload');
    writeFileSync(resolve(directory, 'station-portable.tar.gz'), archive);
    writeFileSync(resolve(directory, 'payload.bin'), payload);
    const archiveDigest = createHash('sha256').update(archive).digest('hex');
    const payloadDigest = createHash('sha256').update(payload).digest('hex');
    writeFileSync(
      resolve(directory, 'station-portable.tar.gz.sha256'),
      `${archiveDigest}  station-portable.tar.gz\n`,
    );
    writeFileSync(
      resolve(directory, 'station-release-checksums.txt'),
      `${payloadDigest}  payload.bin\n`,
    );
    const verifier = resolve(root, 'scripts/verify-release-checksums.sh');
    chmodSync(verifier, 0o755);
    expect(() => execFileSync(verifier, [directory])).not.toThrow();
    writeFileSync(resolve(directory, 'payload.bin'), 'tampered');
    expect(() =>
      execFileSync(verifier, [directory], { stdio: 'pipe' }),
    ).toThrow();
  });
});

const reclaimScript = resolve(root, 'scripts/reclaim-android-runner-disk.sh');

// A reclaim step is identified by its run line invoking the script, not by
// fragile whole-file indexOf over raw YAML text.
const isReclaimStep = (s: WorkflowStep) =>
  !!s.run && s.run.includes('reclaim-android-runner-disk.sh');
const usesAction = (substr: string) => (s: WorkflowStep) =>
  !!s.uses && s.uses.includes(substr);

describe('android runner disk reclaim', () => {
  it('is wired into exactly the two Android build jobs, after all setup and immediately before the pre-build report', () => {
    // #1363: the four-target Android Rust build exhausted hosted-runner disk.
    // The reclaim step must run as late as safely possible — after every
    // setup/preparation step (Rust/Java toolchain, setup-android SDK/NDK
    // install, sdkmanager, npm build, and in the release lane the native
    // config + tauri android init) — and immediately before the pre-build
    // disk report / Android build. This makes the script's post-reclaim
    // 10 GiB threshold the actual pre-build gate instead of a check that can
    // pass early and drift below the floor by cargo time. Proven by walking
    // the parsed YAML step arrays, not raw-text indexOf.
    const androidParsed = workflow(android);
    const releaseParsed = workflow(release);

    // build-android.yml: the single job must carry exactly one reclaim step.
    const androidJob = androidParsed.jobs?.['build-android-verification'];
    expect(
      androidJob?.steps,
      'build-android-verification job has no steps',
    ).toBeDefined();
    for (const [jobName, job] of Object.entries(androidParsed.jobs ?? {})) {
      const reclaimCount = (job.steps ?? []).filter(isReclaimStep).length;
      const expected = jobName === 'build-android-verification' ? 1 : 0;
      expect(
        reclaimCount,
        `build-android.yml: expected exactly ${expected} reclaim step(s) in '${jobName}', found ${reclaimCount}`,
      ).toBe(expected);
    }

    // release.yml: reclaim must live in exactly one step of the `android` job
    // and nowhere else.
    for (const [jobName, job] of Object.entries(releaseParsed.jobs ?? {})) {
      const reclaimCount = (job.steps ?? []).filter(isReclaimStep).length;
      const expected = jobName === 'android' ? 1 : 0;
      expect(
        reclaimCount,
        `release.yml: expected exactly ${expected} reclaim step(s) in '${jobName}', found ${reclaimCount}`,
      ).toBe(expected);
    }

    // Ordering within each reclaim-bearing job: after every setup/preparation
    // step, immediately before the pre-build disk report and the Android build.
    const isPreBuildReport = (s: WorkflowStep) =>
      !!s.name && /disk headroom before/i.test(s.name);
    const isAndroidBuild = (s: WorkflowStep) =>
      !!s.run && s.run.includes('tauri android build');
    // The Android project must be initialized before reclaim: `tauri android
    // init` generates src-desktop/gen/android, and reclaim only frees unused
    // hosted toolchains — running init after reclaim needlessly risks ENOSPC
    // mid-init and hides the real pre-build headroom. Both Android jobs must
    // carry a dedicated init step (not an init folded into the build run).
    const isAndroidInit = (s: WorkflowStep) =>
      !!s.run && s.run.includes('tauri android init');
    const isSdkmanager = (s: WorkflowStep) =>
      !!s.run && s.run.includes('sdkmanager');
    const isNpmBuild = (s: WorkflowStep) =>
      !!s.run && /npm run dependencies:ci/.test(s.run);
    const preparationFinders: Array<[string, (s: WorkflowStep) => boolean]> = [
      ['rust-toolchain', usesAction('dtolnay/rust-toolchain@')],
      ['setup-java', usesAction('actions/setup-java@')],
      ['setup-android', usesAction('android-actions/setup-android@')],
      ['sdkmanager', isSdkmanager],
      ['npm build', isNpmBuild],
      ['tauri android init', isAndroidInit],
    ];
    for (const steps of [
      androidJob?.steps ?? [],
      releaseParsed.jobs?.android?.steps ?? [],
    ]) {
      const reclaimIdx = steps.findIndex(isReclaimStep);
      expect(
        reclaimIdx,
        'reclaim step missing from job',
      ).toBeGreaterThanOrEqual(0);

      // Reclaim must follow every setup/preparation step in the job.
      for (const [label, finder] of preparationFinders) {
        const idx = steps.findIndex(finder);
        expect(idx, `${label} step missing`).toBeGreaterThanOrEqual(0);
        expect(reclaimIdx, `reclaim must run after ${label}`).toBeGreaterThan(
          idx,
        );
      }

      // Reclaim is the step immediately before the pre-build disk report, so
      // its post-reclaim threshold is the actual pre-build gate.
      const preBuildReportIdx = steps.findIndex(isPreBuildReport);
      const buildIdx = steps.findIndex(isAndroidBuild);
      expect(
        preBuildReportIdx,
        'pre-build disk report missing',
      ).toBeGreaterThanOrEqual(0);
      expect(buildIdx, 'Android build step missing').toBeGreaterThanOrEqual(0);
      expect(
        reclaimIdx,
        'reclaim must be the step immediately before the pre-build report',
      ).toBe(preBuildReportIdx - 1);
      expect(
        preBuildReportIdx,
        'pre-build report must be the step immediately before the Android build',
      ).toBe(buildIdx - 1);
    }
  });

  it('reports disk headroom before and after the Android build in both jobs', () => {
    // #1363 telemetry: the authoritative hosted run must reveal after-reclaim
    // (printed by the reclaim script), pre-build, and post-build/failure
    // headroom. The pre/post-build reports bracket the build step in both the
    // verification (build-android.yml) and release (release.yml) Android jobs.
    const androidParsed = workflow(android);
    const releaseParsed = workflow(release);
    const isAndroidBuild = (s: WorkflowStep) =>
      !!s.run && s.run.includes('tauri android build');
    const isPreBuildReport = (s: WorkflowStep) =>
      !!s.name && /disk headroom before/i.test(s.name);
    const isPostBuildReport = (s: WorkflowStep) =>
      !!s.name && /disk headroom after/i.test(s.name);

    const cases: Array<[string, WorkflowStep[]]> = [
      [
        'build-android.yml',
        androidParsed.jobs?.['build-android-verification']?.steps ?? [],
      ],
      ['release.yml', releaseParsed.jobs?.android?.steps ?? []],
    ];

    for (const [wfName, steps] of cases) {
      const preReports = steps.filter(isPreBuildReport);
      const postReports = steps.filter(isPostBuildReport);
      expect(
        preReports,
        `${wfName}: expected exactly one pre-build disk report`,
      ).toHaveLength(1);
      expect(
        postReports,
        `${wfName}: expected exactly one post-build disk report`,
      ).toHaveLength(1);

      const preReportIdx = steps.findIndex(isPreBuildReport);
      const buildIdx = steps.findIndex(isAndroidBuild);
      const postReportIdx = steps.findIndex(isPostBuildReport);
      expect(
        buildIdx,
        `${wfName}: Android build step missing`,
      ).toBeGreaterThanOrEqual(0);
      // Ordering: pre-build report strictly before the build, post-build
      // report strictly after — so the hosted log brackets the build.
      expect(
        preReportIdx,
        `${wfName}: pre-build report must precede the build`,
      ).toBeLessThan(buildIdx);
      expect(
        postReportIdx,
        `${wfName}: post-build report must follow the build`,
      ).toBeGreaterThan(buildIdx);

      // The post-build report must run even when the build failed, without
      // weakening failure propagation (it is a pure df observation).
      expect(
        steps[postReportIdx]?.if,
        `${wfName}: post-build report must use if: always()`,
      ).toMatch(/always\(\)/);
      // It must be fully observational: continue-on-error keeps a df failure
      // from coloring the job red on the always() path, and the command is
      // exactly `df -h /` — anything richer could mutate runner state or mask
      // a real failure when it runs unconditionally.
      expect(
        String(steps[postReportIdx]?.['continue-on-error']),
        `${wfName}: post-build report must set continue-on-error: true`,
      ).toBe('true');
      expect(
        steps[postReportIdx]?.run,
        `${wfName}: post-build report must run exactly 'df -h /'`,
      ).toBe('df -h /');
      // The pre-build report must not carry if: always() — it should only run
      // when prior steps succeeded, so it cannot mask a setup failure.
      expect(
        steps[preReportIdx]?.if ?? '',
        `${wfName}: pre-build report must not be if: always()`,
      ).not.toMatch(/always\(\)/);
    }
  });

  it('has exactly one rm -rf whose only operands are the pinned unused_toolchains array', () => {
    const script = readFileSync(reclaimScript, 'utf8');
    // The four Android Rust targets must coexist: nothing under the Rust,
    // Android SDK/NDK, Java, or Node roots may ever be a removal target.
    const allowlist = [
      '/opt/ghc',
      '/opt/hostedtoolcache/CodeQL',
      '/usr/local/.ghcup',
      '/usr/local/share/boost',
      '/usr/share/dotnet',
    ];
    const block = script.match(/unused_toolchains=\(\s*([\s\S]*?)\)/);
    expect(
      block,
      'unused_toolchains array not found in reclaim script',
    ).not.toBeNull();
    const targets = [...block![1].matchAll(/(\/\S+)/g)].map((m) => m[1]);
    expect(targets).toEqual(allowlist);

    // Exactly one rm -rf call (counting command lines only, not comments),
    // and it must expand only the pinned array — no hardcoded paths can sneak
    // onto the removal line.
    const rmLines = script
      .split('\n')
      .filter((l) => !l.trimStart().startsWith('#') && /rm -rf/.test(l));
    expect(
      rmLines,
      'expected exactly one rm -rf call in the reclaim script',
    ).toHaveLength(1);
    // Pin the destructive command by exact equality: the only permitted form
    // is `sudo rm -rf -- "${unused_toolchains[@]}"` — any appended variable or
    // hardcoded path fails this assertion.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: bash array-expansion literal, not a JS template placeholder
    expect(rmLines[0].trim()).toBe('sudo rm -rf -- "${unused_toolchains[@]}"');

    // Belt-and-suspenders: the allowlist itself never touches a build root.
    for (const target of targets) {
      expect(target).not.toMatch(/\/usr\/local\/lib\/android/);
      expect(target).not.toMatch(/rustup|\.cargo/);
      expect(target).not.toMatch(/\/usr\/lib\/jvm|node/);
    }
  });

  it('pins a non-overridable minimum-free-space constant', () => {
    const script = readFileSync(reclaimScript, 'utf8');
    // No env override may exist: STATION_ANDROID_MIN_FREE_KIB must not appear
    // anywhere, so no value (including 0) can weaken the fail-closed floor.
    expect(
      script,
      'STATION_ANDROID_MIN_FREE_KIB env override must not exist',
    ).not.toMatch(/STATION_ANDROID_MIN_FREE_KIB/);
    const match = script.match(/min_free_kib=(\d+)/);
    expect(match, 'pinned min_free_kib constant not found').not.toBeNull();
    // Exactly 10 GiB (10485760 KiB) — provisional until the authoritative
    // hosted run reports the real post-reclaim figure.
    expect(Number(match![1])).toBe(10_485_760);
  });

  it('skips reclaim cleanly (exit 0, no report) without invoking sudo outside a GitHub-hosted Linux runner', async () => {
    // The guard must refuse foreign environments without failing the build:
    // reclamation is an optimization, not a correctness gate. Hermetic by
    // construction: fake sudo/df live first on a controlled PATH (real sudo is
    // shadowed, so a guard regression can never run `sudo rm`), and the fake
    // sudo records any invocation to a marker. df is faked too so a regression
    // flows all the way to the sudo marker (and is detected) instead of dying
    // early at a missing binary before reaching deletion. No skip case may
    // inherit the real PATH such that privileged deletion could run.
    const dir = mkdtempSync(resolve(tmpdir(), 'reclaim-guard-skip-'));
    const marker = resolve(dir, 'sudo.marker');
    try {
      writeFakeDf(dir, String(MIN_FREE_KIB + 5_000_000));
      writeFakeSudo(dir, marker, false);
      const hermeticPath = `${dir}:/usr/bin:/bin`;
      const cases: Array<{
        name: string;
        env: NodeJS.ProcessEnv;
        reason: string;
      }> = [
        {
          name: 'macOS',
          env: {
            PATH: hermeticPath,
            RUNNER_OS: 'macOS',
            RUNNER_ENVIRONMENT: 'github-hosted',
          },
          reason: 'RUNNER_OS=macOS',
        },
        {
          name: 'self-hosted Linux',
          env: {
            PATH: hermeticPath,
            RUNNER_OS: 'Linux',
            RUNNER_ENVIRONMENT: 'self-hosted',
          },
          reason: 'RUNNER_ENVIRONMENT=self-hosted',
        },
        {
          name: 'unset runner vars',
          env: { PATH: hermeticPath },
          reason: 'RUNNER_OS=<unset>',
        },
      ];
      for (const { name, env, reason } of cases) {
        const result = await runBoundedFixture(reclaimScript, [], { env });
        expect(
          result.status,
          `${name}: expected graceful skip, got exit ${result.status}`,
        ).toBe(0);
        expect(result.stderr, `${name}: expected skip message`).toContain(
          'Skipping disk reclaim',
        );
        expect(result.stderr).toContain(reason);
        expect(
          result.stdout,
          `${name}: skip path must not emit a reclaim report`,
        ).toBe('');
        expect(
          existsSync(marker),
          `${name}: skip path invoked sudo (guard regression would run privileged deletion)`,
        ).toBe(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Non-destructive hosted-path harness: inject fake df/sudo via a temp
  // directory on PATH so the GitHub-hosted Linux branch is exercised without
  // ever invoking real `sudo rm`. The threshold is the script's pinned,
  // non-overridable constant; fake-df values are computed relative to it so
  // the pass/fail cases stay deterministic. The fake sudo appends to a marker
  // file on every invocation, so a guard regression that reaches privileged
  // deletion is observed (the marker appears) instead of running silently.
  const MIN_FREE_KIB = 10_485_760; // matches the script's pinned 10 GiB floor

  function writeFakeDf(dir: string, availKib: string) {
    const path = resolve(dir, 'df');
    writeFileSync(
      path,
      `#!/usr/bin/env bash\nprintf 'Avail\\n${availKib}\\n'\n`,
    );
    chmodSync(path, 0o755);
  }

  function writeFakeSudo(dir: string, marker: string, fail: boolean) {
    const path = resolve(dir, 'sudo');
    writeFileSync(
      path,
      `#!/usr/bin/env bash\necho "sudo $*" >> "${marker}"\nexit ${fail ? 1 : 0}\n`,
    );
    chmodSync(path, 0o755);
  }

  function hostedEnv(fakeDir: string): NodeJS.ProcessEnv {
    return {
      ...process.env,
      PATH: `${fakeDir}:${process.env.PATH}`,
      RUNNER_OS: 'Linux',
      RUNNER_ENVIRONMENT: 'github-hosted',
    };
  }

  it(
    'succeeds on hosted Linux when post-reclaim free space clears the minimum',
    async () => {
      const dir = mkdtempSync(resolve(tmpdir(), 'reclaim-hosted-ok-'));
      const marker = resolve(dir, 'sudo.marker');
      try {
        writeFakeDf(dir, String(MIN_FREE_KIB + 5_000_000)); // clears the pinned floor
        writeFakeSudo(dir, marker, false);
        const result = await runBoundedFixture(reclaimScript, [], {
          env: hostedEnv(dir),
        });
        expect(
          result.status,
          `expected exit 0\nSTDOUT:${result.stdout}\nSTDERR:${result.stderr}`,
        ).toBe(0);
        expect(result.stdout).toContain('Reclaimed');
        expect(result.stdout).toContain('minimum');
        expect(
          existsSync(marker),
          'hosted success path must invoke the hermetic sudo',
        ).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    FIXTURE_TEST_TIMEOUT_MS,
  );

  it('fails closed on hosted Linux when post-reclaim free space is below the minimum', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'reclaim-hosted-low-'));
    const marker = resolve(dir, 'sudo.marker');
    try {
      writeFakeDf(dir, String(MIN_FREE_KIB - 5_000_000)); // under the pinned floor
      writeFakeSudo(dir, marker, false);
      const result = await runBoundedFixture(reclaimScript, [], {
        env: hostedEnv(dir),
      });
      expect(
        result.status,
        `expected non-zero exit\nSTDOUT:${result.stdout}\nSTDERR:${result.stderr}`,
      ).not.toBe(0);
      expect(result.stderr).toContain('Insufficient disk');
      // sudo runs before the threshold check, so the marker proves the hosted
      // path reached deletion before fail-closing on free space.
      expect(
        existsSync(marker),
        'hosted low-space path must invoke the hermetic sudo before fail-closing',
      ).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails closed on hosted Linux when the deletion itself errors', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'reclaim-hosted-rmfail-'));
    const marker = resolve(dir, 'sudo.marker');
    try {
      writeFakeDf(dir, String(MIN_FREE_KIB + 5_000_000));
      writeFakeSudo(dir, marker, true); // fake sudo exits 1 → set -e kills the script
      const result = await runBoundedFixture(reclaimScript, [], {
        env: hostedEnv(dir),
      });
      expect(
        result.status,
        `expected non-zero exit\nSTDOUT:${result.stdout}\nSTDERR:${result.stderr}`,
      ).not.toBe(0);
      expect(
        existsSync(marker),
        'hosted rm-fail path must invoke the hermetic sudo before failing',
      ).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
