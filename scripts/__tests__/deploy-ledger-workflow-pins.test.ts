import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GENERATED_LEDGER_SUBJECT } from '../normalize-deploy-ledger-head.mjs';

/**
 * The deploy ledger's workflow contract (station#4572), pinned the same way
 * nightly-build-identity.test.ts pins the nightly's: these workflows cannot
 * be exercised before merge, so the properties that would otherwise be
 * discovered only by an unrecorded ship are proven against their text.
 *
 * The pinned properties are the honesty invariants of the ledger:
 * - a ledger step exists per publish surface and runs AFTER that publish
 *   (publish-first-then-ledger: a ledger failure must never block a ship);
 * - the recorded sha is the workflow's own decided ship SHA, never
 *   re-derived by a git command inside the ledger step;
 * - the changesets action's published-packages output (a compact JSON
 *   array) is parsed by the unit-tested parse script, never text-split;
 * - a ledger failure fails the job (no continue-on-error on the recorder),
 *   while the belt-and-braces artifact upload may fail as infrastructure;
 * - the commit-back lives in scripts/lib/deploy-ledger-commit.mjs, whose
 *   retry and ancestry behaviour deploy-ledger-commit.test.ts runs against
 *   real git; only its ephemeral-auth shape and the retain-step name it
 *   reports are pinned here.
 */

const root = resolve(import.meta.dirname, '../..');
// Two reusable phases in run order (#1453): staging decides and builds, the
// cohort promotes and records. Ordering pins across the two read them joined.
const nightly = ['nightly-native-stage.yml', 'nightly-native-cohort.yml']
  .map((name) => readFileSync(resolve(root, '.github/workflows', name), 'utf8'))
  .join('\n');
const nightlyCaller = readFileSync(
  resolve(root, '.github/workflows/nightly.yml'),
  'utf8',
);
const publishRelease = readFileSync(
  resolve(root, '.github/workflows/publish-release.yml'),
  'utf8',
);
const publishPackages = readFileSync(
  resolve(root, '.github/workflows/publish-packages.yml'),
  'utf8',
);
const commitScript = readFileSync(
  resolve(root, 'scripts/lib/deploy-ledger-commit.mjs'),
  'utf8',
);

const NIGHTLY_ANDROID_LEDGER_STEP =
  'Record durable completion only after the verified final receipt';
const NIGHTLY_NPM_LEDGER_STEP =
  'Record the independent CLI ship in the deploy ledger';
const NIGHTLY_DESKTOP_LEDGER_STEP =
  'Record durable completion only after the verified final receipt';
const STABLE_LEDGER_STEP = 'Record the stable release in the deploy ledger';
const NPM_LEDGER_STEP = 'Record published npm packages in the deploy ledger';
const LEDGER_SCRIPT = 'node scripts/deploy-ledger.mjs';
const COMMIT_SCRIPT = 'node scripts/lib/deploy-ledger-commit.mjs';
const LEDGER_RETAIN_STEP = "Retain this run's deploy ledger files";
const OLD_INLINE_COMMIT_STEP = 'Commit the deploy ledger back to main';

/**
 * Slice from a step's `name:` line to the next same-indent step marker,
 * with comment lines stripped: a `#`-commented copy of a literal satisfies
 * (or violates) toContain while the real key was gutted — the delta-review
 * R2 lesson nightly-build-identity.test.ts already records.
 */
function stepBlock(workflow: string, stepName: string): string {
  const start = workflow.indexOf(`name: ${stepName}`);
  expect(start, `step must exist: ${stepName}`).toBeGreaterThanOrEqual(0);
  const nameLineStart = workflow.lastIndexOf('\n', start) + 1;
  const rest = workflow.slice(start + stepName.length);
  // A step may start with `- id:` (the cohort's ledger and marker steps do);
  // without that marker the block ran through the next step and a pin could
  // be satisfied by a neighbour's `if:` by accident.
  const nextIndex = rest.match(/\n\s+- (?:name:|uses:|run:|id:)/)?.index;
  const end =
    nextIndex === undefined ? undefined : start + stepName.length + nextIndex;
  const block = workflow.slice(nameLineStart, end);
  return block
    .split('\n')
    .filter((line: string) => !/^\s*#/.test(line))
    .join('\n');
}

describe('the nightly workflow records what it ships', () => {
  it('normalizes ledger-only commits before deciding whether an atomic cohort is needed', () => {
    const decision = stepBlock(
      nightly,
      'Decide one cohort rather than independent native ships',
    );
    expect(decision).toContain(
      'normalize-deploy-ledger-head.mjs --head-sha "$head_sha" --stop-sha "$android_sha"',
    );
    expect(decision).toContain(
      'normalize-deploy-ledger-head.mjs --head-sha "$head_sha" --stop-sha "$desktop_sha"',
    );
  });

  it('decides the cohort from the ledger at origin/main, not marker position alone (#1780)', () => {
    const decision = stepBlock(
      nightly,
      'Decide one cohort rather than independent native ships',
    );
    // A marker at HEAD without a ledger row is a served, unverified release
    // (macOS moves nightly-desktop before its claim step). The decision must
    // consult the ledger, and the ledger it consults must be main's: rows
    // land on main after the ship, so the checkout at the source SHA never
    // contains the row for its own marker.
    expect(decision).toContain('node scripts/nightly-cohort-decide.mjs');
    expect(decision).toContain('--android-candidate "$normalized_android_sha"');
    expect(decision).toContain('--desktop-candidate "$normalized_desktop_sha"');
    expect(decision).toContain('--ledger-ref origin/main');
    expect(decision).not.toContain(
      '[ "$normalized_android_sha" = "$android_sha" ]',
    );
    expect(decision).not.toContain("echo 'build=false'");
    // The ref the CLI reads was fetched by this job before the decision.
    const source = stepBlock(nightly, "Re-bind the caller's exact source");
    expect(source).toContain('git fetch --no-tags origin main');
    expect(nightly.indexOf("Re-bind the caller's exact source")).toBeLessThan(
      nightly.indexOf('Decide one cohort rather than independent native ships'),
    );
  });

  it('records the Android ship only after provider finality and before the final marker', () => {
    const playUpload = nightly.indexOf(
      'name: Upload the admitted AAB with its exact release name',
    );
    const androidLedger = nightly.indexOf(
      `name: ${NIGHTLY_ANDROID_LEDGER_STEP}`,
    );
    expect(playUpload).toBeGreaterThanOrEqual(0);
    expect(androidLedger).toBeGreaterThan(playUpload);
    const step = stepBlock(nightly, NIGHTLY_ANDROID_LEDGER_STEP);
    expect(step).toContain(COMMIT_SCRIPT);
    expect(step).toContain(LEDGER_SCRIPT);
    expect(step).toContain('--channel nightly-android');
    // The decided ship SHA — the same one the gate verdicted and the build
    // shipped — never a re-derivation.
    // The cohort receives the staged, decided SHA as a required input from the
    // caller (the same value plan-cohort bound), never a re-derivation.
    expect(step).toContain('inputs.source_sha');
    expect(step).toContain('--sha "$' + '{{ inputs.source_sha }}"');
    // LOW-2: the version is the identity step's derived version, not
    // github.ref or a re-derived one.
    expect(step).toContain('androidVersion=');
    // Mirrors the publish condition: no signing material, no ship, no row.
    expect(step).toContain('assert-final cohort/final-cohort-receipt.json');
    // The ledger timestamp/source binding must be extracted from the actual
    // Play AAB, never reconstructed from the checkout in this later job.
    expect(step).toContain(
      '--artifact-manifest cohort/cohort-android/station-client-build.json',
    );
    // The push credential is the release app's token — the require-green
    // ruleset's bypass actor, which GITHUB_TOKEN cannot be.
    expect(step).toContain('steps.ledger_token.outputs.token');
    expect(step).toContain(
      '--artifact-manifest cohort/cohort-macos/station-client-build.json',
    );
    // One commit per run: the subject is derived from the rows the commit
    // adds and refused unless the head normalizer would peel it.
    expect(step).toContain('--subject-run-id "$GITHUB_RUN_ID"');
    // iOS is delivered outside the atomic chain (#1774) and has no ledger
    // channel, so both cohort rows carry its job result as a note.
    expect(step).toContain(
      'IOS_DELIVERY_RESULT: $' + '{{ needs.deliver-ios.result }}',
    );
    expect(
      step.match(
        /--note "ios: TestFlight delivery \$IOS_DELIVERY_RESULT \(run \$GITHUB_RUN_ID\)"/g,
      ),
    ).toHaveLength(2);
    expect(
      nightly.indexOf(
        'name: Advance final Android marker with exact REST readback',
      ),
    ).toBeGreaterThan(androidLedger);
  });

  it('records the independent CLI ship only after its registry-verified publish, without pretending it orders the native cohort', () => {
    const npmPublish = nightlyCaller.indexOf(
      'name: Publish @kontourai/station-cli to npm nightly',
    );
    const npmLedger = nightlyCaller.indexOf(`name: ${NIGHTLY_NPM_LEDGER_STEP}`);
    expect(npmPublish).toBeGreaterThanOrEqual(0);
    expect(npmLedger).toBeGreaterThan(npmPublish);
    const step = stepBlock(nightlyCaller, NIGHTLY_NPM_LEDGER_STEP);
    expect(step).toContain(COMMIT_SCRIPT);
    expect(step).toContain(LEDGER_SCRIPT);
    expect(step).toContain('--channel nightly-npm');
    expect(step).toContain(
      'SOURCE_SHA: $' + '{{ needs.test-gate.outputs.source_sha }}',
    );
    expect(step).toContain('--sha "$SOURCE_SHA"');
    // LOW-2: the nightly CLI's OWN identity step, not the Android's.
    expect(step).toContain(
      'CLI_VERSION: $' + '{{ needs.nightly-cli.outputs.version }}',
    );
    expect(step).not.toMatch(/git rev-parse/);
    // A publish alone is insufficient: the registry receipt must bind that
    // version back to the exact source before a ledger mutation is
    // reachable. The recording job admits only that step's success.
    expect(nightlyCaller).toContain(
      'ledger_ready: $' + '{{ steps.cli_registry_provenance.outcome }}',
    );
    expect(nightlyCaller).toContain(
      "needs['nightly-cli'].outputs.ledger_ready == 'success'",
    );
    const verifier = stepBlock(
      nightlyCaller,
      'Bind the published CLI receipt to npm registry provenance',
    );
    expect(verifier).toContain('verify-npm-registry-provenance.mjs');
    // The push credential is the release app's token — the require-green
    // ruleset's bypass actor, which GITHUB_TOKEN cannot be.
    expect(step).toContain('steps.ledger_token.outputs.token');
    expect(step).toContain('--subject-run-id "$GITHUB_RUN_ID"');
    // The cohort may already have written this row in its one commit.
    expect(step).toContain('--if-absent');
  });

  it('lets a ledger failure redden the job without blocking any ship', () => {
    // The recorders themselves carry no continue-on-error; only the
    // belt-and-braces artifact upload does (infrastructure, station#2218).
    expect(stepBlock(nightly, NIGHTLY_ANDROID_LEDGER_STEP)).not.toContain(
      'continue-on-error',
    );
    expect(stepBlock(nightlyCaller, NIGHTLY_NPM_LEDGER_STEP)).not.toContain(
      'continue-on-error',
    );
    // Native recording is a final job after both provider receipts, so a
    // recorder failure cannot suppress either provider effect. It also waits
    // on the independent iOS delivery only to disclose its result (#1774),
    // and on the verifier's second attempt, which runs only when the first
    // never got a runner.
    expect(nightly).toContain(
      'needs: [protected-finalize, protected-finalize-retry, deliver-ios]',
    );
    expect(nightly).toContain("needs.protected-finalize.result == 'success'");
  });
});

describe('the desktop nightly workflow records what it ships (station#575)', () => {
  it('records desktop only after the desktop provider receipts and protected final receipt', () => {
    const publish = nightly.indexOf(
      'name: Upload all desktop packages, then publish latest.json last',
    );
    const providerReceipt = nightly.indexOf(
      'name: Record only a reported-success macOS provider state',
    );
    const ledger = nightly.indexOf(`name: ${NIGHTLY_DESKTOP_LEDGER_STEP}`);
    expect(publish).toBeGreaterThanOrEqual(0);
    expect(providerReceipt).toBeGreaterThan(publish);
    expect(ledger).toBeGreaterThan(providerReceipt);
    expect(
      stepBlock(
        nightly,
        'Upload all desktop packages, then publish latest.json last',
      ),
    ).toContain('node scripts/publish-nightly-desktop.mjs');
    const provider = stepBlock(
      nightly,
      'Record only a reported-success macOS provider state',
    );
    expect(provider).toContain('provider-claim macos-claim.json');
    expect(provider).toContain('provider-claim windows-claim.json');
    expect(provider).toContain('group-desktop-states');
    const step = stepBlock(nightly, NIGHTLY_DESKTOP_LEDGER_STEP);
    expect(step).toContain(COMMIT_SCRIPT);
    expect(step).toContain(LEDGER_SCRIPT);
    expect(step).toContain('--channel nightly-desktop');
    // The same decided ship SHA the gate verdicted and the build shipped —
    // this job's OWN decide step, never a re-derivation.
    // The cohort receives the staged, decided SHA as a required input from the
    // caller (the same value plan-cohort bound), never a re-derivation.
    expect(step).toContain('inputs.source_sha');
    expect(step).toContain('--sha "$' + '{{ inputs.source_sha }}"');
    expect(step).not.toMatch(/git rev-parse/);
    expect(step).toContain('desktopVersion=');
    expect(step).toContain('--subject-run-id "$GITHUB_RUN_ID"');
    // The push credential is the release app's token — the require-green
    // ruleset's bypass actor, which GITHUB_TOKEN cannot be.
    expect(step).toContain('steps.ledger_token.outputs.token');
  });

  it('records each platform only when the verified final receipt says it published (#1774)', () => {
    // A partial night writes a row for the platform that shipped and none
    // for the one that did not; the gate column carries the receipt state
    // rather than a hand-written `complete`, and the Android marker moves
    // only behind Android's own row.
    const step = stepBlock(nightly, NIGHTLY_ANDROID_LEDGER_STEP);
    expect(step).toContain('if [ "$android_state" = complete ]; then');
    expect(step).toContain('if [ "$macos_state" = complete ]; then');
    expect(step).toContain(
      '--gate-result "native cohort final receipt $final_state"',
    );
    expect(step).not.toContain("'native cohort final receipt complete'");
    // The ledger block ends at the marker's `- id:`; the marker's own block
    // carries its gate, so a revert of either guard fails its own pin.
    expect(step).not.toContain('git/refs/tags/nightly');
    const marker = stepBlock(
      nightly,
      'Advance final Android marker with exact REST readback',
    );
    expect(marker).toContain(
      'if: $' + "{{ steps.durable_ledger.outputs.android == 'complete' }}",
    );
    expect(marker).toContain('git/refs/tags/nightly');
    expect(step.indexOf('if [ "$android_state" = complete ]')).toBeLessThan(
      step.indexOf('--channel nightly-android'),
    );
    expect(step.indexOf('if [ "$macos_state" = complete ]')).toBeLessThan(
      step.indexOf('--channel nightly-desktop'),
    );
  });

  it('lets a ledger failure redden the job without blocking any ship', () => {
    expect(stepBlock(nightly, NIGHTLY_DESKTOP_LEDGER_STEP)).not.toContain(
      'continue-on-error',
    );
    expect(nightly).toContain(
      'name: nightly-cohort-final-$' + '{{ github.run_id }}',
    );
    expect(nightly).toContain(
      'name: Verify finalized receipt provenance before minting the ledger token',
    );
  });

  it('writes ledger commit subjects the normalizer will peel (#1802)', () => {
    // The cohort wrote `docs(ledger): record finalized <channel> <ver>` —
    // no `from run N` — so its commits never matched GENERATED_LEDGER_SUBJECT
    // and an idle main rebuilt the cohort every night. The two subjects are
    // pinned verbatim, and every `--commit-subject` in every workflow is
    // bound to the normalizer's regex after shell substitution, so a future
    // writer cannot drift from the peel contract without reddening this.
    // The Nightly's writers derive their subject from the rows they add
    // (--subject-run-id); the commit script refuses a derived subject the
    // normalizer would not peel, and deploy-ledger-nightly-batch.test.ts
    // runs the normalizer on the commits it actually makes.
    const step = stepBlock(nightly, NIGHTLY_DESKTOP_LEDGER_STEP);
    expect(step).toContain('--subject-run-id "$GITHUB_RUN_ID"');
    expect(stepBlock(nightlyCaller, NIGHTLY_NPM_LEDGER_STEP)).toContain(
      '--subject-run-id "$GITHUB_RUN_ID"',
    );
    expect(step).not.toContain('record finalized');
    expect(commitScript).toContain('GENERATED_LEDGER_SUBJECT.test(subject)');
    // Every commit-back names its subject one way or the other.
    for (const workflow of [
      nightly,
      nightlyCaller,
      publishRelease,
      publishPackages,
    ])
      for (const call of workflow.split(COMMIT_SCRIPT).slice(1))
        expect(call.slice(0, 300)).toMatch(
          /--commit-subject |--subject-run-id /,
        );

    const subjects = [
      nightly,
      nightlyCaller,
      publishRelease,
      publishPackages,
    ].flatMap((workflow) =>
      Array.from(workflow.matchAll(/--commit-subject "([^"]+)"/g), (m) => m[1]),
    );
    // publish-release, publish-packages, and the cohort's per-row fallback
    // (Android, desktop), which keeps the invocation main always used.
    expect(subjects).toHaveLength(4);
    for (const subject of subjects) {
      const substituted = subject
        .replace(/\$GITHUB_RUN_ID\b/g, '34252063142')
        .replace(/\$\{\{[^}]*\}\}/g, '0.6.0-nightly.2442.34252063142')
        .replace(/\$[A-Za-z_][A-Za-z0-9_]*/g, '0.1.11-nightly.2442.5');
      expect(substituted, subject).toMatch(GENERATED_LEDGER_SUBJECT);
    }
  });

  it('uses the DEPLOY_LEDGER_CHANNELS vocabulary, not a literal string only the workflow knows', () => {
    const ledgerScript = readFileSync(
      resolve(root, 'scripts/deploy-ledger.mjs'),
      'utf8',
    );
    expect(ledgerScript).toContain("'nightly-desktop'");
  });
});

describe('the stable release ledger record', () => {
  it('records at the publish moment in publish-release.yml, not the draft assembly', () => {
    // release.yml only assembles a DRAFT; a row recorded there would claim
    // a deploy that may never be published. The pin: the ledger step must
    // exist in publish-release.yml after the actual publish step.
    expect(publishRelease).toContain(`name: ${STABLE_LEDGER_STEP}`);
    expect(
      readFileSync(resolve(root, '.github/workflows/release.yml'), 'utf8'),
    ).not.toContain('deploy-ledger.mjs');
    const publishStep = publishRelease.indexOf(
      'name: Publish release and compensate to draft until feed verifies',
    );
    const ledgerStep = publishRelease.indexOf(`name: ${STABLE_LEDGER_STEP}`);
    expect(publishStep).toBeGreaterThanOrEqual(0);
    expect(ledgerStep).toBeGreaterThan(publishStep);
    const step = stepBlock(publishRelease, STABLE_LEDGER_STEP);
    // The stable ledger records from the default-branch policy checkout
    // (#2676): the ledger lives on main, and the tag's copies are frozen.
    // The helper spawns the record with that checkout as its cwd, so the
    // record path is absolute and the commit-back root is the checkout.
    expect(step).toContain(
      'node release-policy/scripts/lib/deploy-ledger-commit.mjs',
    );
    expect(step).toContain('--repo-root release-policy');
    expect(step).toContain(
      'record=(node "$PWD/release-policy/scripts/deploy-ledger.mjs"',
    );
    expect(step).not.toContain(COMMIT_SCRIPT);
    expect(step).not.toContain(LEDGER_SCRIPT);
    expect(step).toContain('--channel stable-desktop');
    // MED-1: the sha every producer built and every attestation names is
    // needs.resolve.outputs.sha — the reviewer's swap to github.sha went
    // uncaught by the previous pins. Scoped to the PUBLISH job's env block:
    // the release-availability job also defines RELEASE_SHA from
    // needs.resolve, so a whole-file toContain keeps passing after the
    // publish job's source is swapped (proven by re-running that injection
    // against this test).
    const publishJob = publishRelease.slice(
      publishRelease.indexOf('  publish:'),
      publishRelease.indexOf('  release-availability:'),
    );
    expect(publishJob.indexOf('  publish:')).toBeGreaterThanOrEqual(0);
    expect(publishJob).toContain(
      'RELEASE_SHA: $' + '{{ needs.resolve.outputs.sha }}',
    );
    expect(publishJob).not.toMatch(/RELEASE_SHA:[^\n]*github\.sha/);
    expect(step).toContain('--sha "$RELEASE_SHA"');
    expect(step).not.toContain('github.sha');
    expect(step).not.toMatch(/git rev-parse/);
    // Ledger pushes to main ride the release app's token: it is the
    // require-green ruleset's bypass actor, which GITHUB_TOKEN cannot be.
    expect(step).toContain('steps.ledger_token.outputs.token');
    // MED-4: the commit-back refuses before pushing anything when the
    // release SHA is not an ancestor of main — a tag cut off-main must
    // never have its commits pushed to main as a ledger side effect.
    expect(step).toContain('--require-ancestor "$RELEASE_SHA"');
    expect(publishRelease).toContain(
      'Derive the common frozen desktop provenance only after all package gates',
    );
    expect(step).toContain(
      '--artifact-manifest "$RUNNER_TEMP/station-desktop-common-client-build.json"',
    );
    // LOW-3: an empty release-assets download must refuse, not record a
    // literal glob string as an artifact.
    expect(step).toContain('shopt -s nullglob');
    expect(step).toMatch(/\$\{#assets\[@\]\}" -eq 0/);
  });

  it('retains with the same fail-loud shape, on failure too', () => {
    expect(stepBlock(publishRelease, STABLE_LEDGER_STEP)).not.toContain(
      'continue-on-error',
    );
    const retain = stepBlock(publishRelease, LEDGER_RETAIN_STEP);
    expect(retain).toContain('continue-on-error: true');
    // The record writes into the policy checkout, so that is what to retain.
    expect(retain).toContain(
      'release-policy/docs/reference/deploy-ledger.json',
    );
    expect(retain).toContain('release-policy/docs/reference/deploy-ledger.md');
    expect(retain).toContain('always()');
  });
});

describe('the npm stable ledger record', () => {
  it('parses the changesets JSON output with the tested script, never text-split', () => {
    const changesets = publishPackages.indexOf('id: changesets');
    const ledger = publishPackages.indexOf(`name: ${NPM_LEDGER_STEP}`);
    expect(changesets).toBeGreaterThanOrEqual(0);
    expect(ledger).toBeGreaterThan(changesets);
    const step = stepBlock(publishPackages, NPM_LEDGER_STEP);
    expect(step).toContain("steps.changesets.outputs.published == 'true'");
    expect(step).toContain('PUBLISHED_PACKAGES');
    // HIGH-2: the parse must go through the unit-tested script. The
    // reviewer's fabricated-parse injection (replacing the whole parse with
    // hardcoded values) kept 'PUBLISHED_PACKAGES' present and stayed green
    // against the old pin; requiring the parse script by name is what reds
    // that injection now.
    expect(step).toContain(
      'node scripts/lib/parse-published-packages.mjs "$PUBLISHED_PACKAGES"',
    );
    // The old text-splitting shapes are gone.
    expect(step).not.toContain('$' + '{spec%@*}');
    expect(step).not.toContain('$' + '{spec##*@}');
    expect(step).not.toMatch(/read -r spec/);
    expect(step).toContain(COMMIT_SCRIPT);
    expect(step).toContain(LEDGER_SCRIPT);
    expect(step).toContain('--channel stable-npm');
    expect(step).toContain('--sha "$GITHUB_SHA"');
    expect(step).not.toMatch(/git rev-parse/);
    expect(step).not.toContain('continue-on-error');
    expect(step).toMatch(/docs\(ledger\):/);
    // The push credential is the release app's token — the require-green
    // ruleset's bypass actor, which GITHUB_TOKEN cannot be.
    expect(step).toContain('steps.ledger_token.outputs.token');
    expect(step).toContain('npm view "$name@$version" gitHead --json');
    expect(step).toContain('verify-npm-registry-provenance.mjs');
    expect(step).toContain('"$GITHUB_SHA"');
    expect(step).toContain('artifactBuiltAt:null');
    expect(step).toContain('sourceSha:process.env.SOURCE_SHA');
    expect(step).toContain('sourceBinding:"npm registry gitHead"');
  });

  it('retains after the record step so a failed push still uploads the files', () => {
    const record = publishPackages.indexOf(`name: ${NPM_LEDGER_STEP}`);
    const retain = publishPackages.indexOf(`name: ${LEDGER_RETAIN_STEP}`);
    expect(retain).toBeGreaterThan(record);
    const retainStep = stepBlock(publishPackages, LEDGER_RETAIN_STEP);
    expect(retainStep).toContain('continue-on-error: true');
    expect(retainStep).toContain('always()');
  });
});

describe('the npm ledger loop records only registry-confirmed ships', () => {
  it('registry-confirms each package before recording (changesets lists tag-only private packages as published)', () => {
    expect(publishPackages).toContain('if ! npm view "$name@$version" version');
    expect(publishPackages).toContain(
      'not on the npm registry (tag-only or private publish) — no ledger row',
    );
  });

  it('passes the package name into the ledger identity', () => {
    expect(publishPackages).toContain('--package "$name"');
  });
});

describe('the shared commit-back script (MED-2)', () => {
  it('authenticates with the ephemeral token and never a persisted credential', () => {
    expect(commitScript).toContain("'http.https://github.com/.extraheader'");
    expect(commitScript).toContain('GIT_CONFIG_COUNT');
    expect(commitScript).toContain("'push', '--no-verify', REMOTE");
    expect(commitScript).toMatch(/HEAD:refs\/heads\/\$\{BRANCH\}/);
    // No credential is ever embedded in a URL (the rolling-tag advance's
    // shape); auth is an AUTHORIZATION header built in-process.
    expect(commitScript).not.toMatch(/https:\/\/x-access-token/);
    expect(commitScript).not.toMatch(/git\s+config\b.*(token|auth)/i);
    expect(commitScript).not.toMatch(/\bset\s+-x\b/);
  });

  // The retry, ancestry, and duplicate behaviour is proven against real git in
  // deploy-ledger-commit.test.ts. What only this file can see is that the
  // exhaustion message names a retain step the workflows actually have.
  it('points retry exhaustion at the retain step the workflows define', () => {
    expect(commitScript).toContain(`"${LEDGER_RETAIN_STEP}"`);
  });

  it('has replaced the per-workflow inline commit shells entirely', () => {
    for (const [name, workflow] of [
      ['nightly.yml', nightly],
      ['publish-release.yml', publishRelease],
      ['publish-packages.yml', publishPackages],
    ] as const) {
      expect(workflow, name).not.toContain(`name: ${OLD_INLINE_COMMIT_STEP}`);
      expect(workflow, name).not.toContain('ledger_git()');
      expect(workflow, name).not.toContain('unset -f ledger_git');
    }
  });
});
