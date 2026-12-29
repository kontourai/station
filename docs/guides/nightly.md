# Station Nightly

Station Nightly is the main-edge dogfood channel. Its macOS, Windows, Linux, Android
and iOS builds consume one SHA from the shared Nightly test gate and use separate
platform delivery authorities while sharing one channel identifier:

| Platform | Artifact | Identifier | Built by | Delivered by |
| --- | --- | --- | --- | --- |
| macOS | notarized app, DMG, updater archive | `io.kontourai.station.nightly` | `.github/workflows/nightly-native-stage.yml#stage-macos` | rolling GitHub prerelease and shared signed Tauri feed |
| Windows | NSIS installer and Tauri updater signature | `io.kontourai.station.nightly` | `.github/workflows/nightly-native-stage.yml#stage-windows` | shared rolling GitHub prerelease and signed Tauri feed |
| Linux x64 | Ubuntu/Debian DEB, RPM, AppImage | `io.kontourai.station.nightly` | `.github/workflows/nightly-native-stage.yml#stage-linux` | shared rolling GitHub prerelease and signed AppImage updater |
| Android | signed arm64 AAB/APK | `io.kontourai.station.nightly` | `.github/workflows/nightly-native-stage.yml#stage-android` | Play internal testing track |
| iOS | signed App Store IPA | `io.kontourai.station.nightly` | reusable TestFlight delivery in build mode | TestFlight delivery in upload mode |

Distinct application identifiers support coexistence with Stable. That is an
identity contract, not proof of every installer, shared-resource or physical
update journey. This guide describes source wiring; inspect exact provider and
device receipts for current availability.

Nightly is due to become a channel of the one Station app, and the separate
Station Nightly app will then retire. That work has not shipped; this guide
describes how Nightly works now. See
[Nightly is a channel](../decisions/nightly-is-a-channel.md).

## Android nightly (Play internal testing)

`.github/workflows/nightly.yml` builds and publishes the Android nightly.

**Cadence: a configurable minimum interval, six hours by default.**
Nightly checks eligibility hourly at minute 47 UTC under its serialized delivery
lease. The default minimum publication spacing is six hours; unchanged or recent
ships skip before source tests and builds. Eligible candidates must pass lint,
all typecheck lanes, native boundary checks and real browser smoke on the exact
event SHA. Full qualification runs separately every six hours; Nightly's gate
does not produce that receipt. Manual dispatch retains the same source and
artifact gates for recovery. An ordinary manual dispatch uses the same early
cadence decision. Supplying `rebuild_index` retains the explicit rebuild path;
the publishers still enforce cadence and ancestry under the delivery lock.
Terminal-failure recovery may complete a partial ship of the same source inside
the interval; a recent ship of another source still blocks early admission.
The hourly qualification-health watchdog reports stale or missing qualification
and failed delivery; see [the release procedure](releasing.md#release-procedure).
The cohort decision compares its source
against the rolling `nightly` tag (the commit the last published nightly was
cut from) and builds nothing when they match and the deploy ledger records
that ship: a new version number over identical content is a version number
that lies. A quiet interval therefore produces no update on a tester's device,
by design. The tag alone is not the evidence — the macOS marker moves before
its publish is verified, so the decision also requires a ledger row per
platform at the tag's commit
(see [Native Nightly cohort](./native-releases.md#native-nightly-cohort)).
Admitted ships of new content take the next reserved version code. Manual `rebuild_index` remains the exception for rebuilding a
commit that already shipped, below.

**What a tester should expect.** Queueing, separate stage timeouts, signing and
provider processing determine delivery time. The eligibility schedule is not a
promise that a build reaches a phone within a few hours. Play auto-update and
tester eligibility are separate device/provider conditions. Read the final
per-platform receipt and Play state; a job exit alone is not installation proof.

**Identity.** Native versions show the UTC build date as
`X.Y.Z-nightly.YYYYMMDD` (for example `0.1.11-nightly.20261104`). Same-day
rebuilds append `.1` through `.99`. CLI npm versions append the immutable
GitHub run ID after the date, so separate publications cannot collide.
Android `versionCode` and macOS bundle numbers retain the monotonic counter
`days since 2020-01-01 × 100 + build`; calendar dates do not consume the
native platform's numeric range. Both identities come from
`scripts/lib/nightly-build-identity.mjs`. Since the reservation
ledger was introduced, every code is reserved before the build via an
immutable `nightly-version-code/<code>` tag, so a failed or repeated run can
never reuse a code that might already be installed somewhere (the one
pre-ledger published code is pinned as a permanent floor in the same module).
See [native-releases.md](./native-releases.md) for the ledger and its
[Manually dispatching Nightly](./native-releases.md#manually-dispatching-nightly)
section for an exceptional same-day rebuild (`rebuild_index`).

**CLI receipt recovery.** If npm accepted a publish but registry verification
failed, retrying the same workflow run can recover its provider receipt. The
retry derives the original version from the run's immutable creation time and
ID, refuses a different registry `gitHead`, and verifies an already-published
exact version without rebuilding or publishing it again. Skipping a build
does not arm the pnpm cache. A missing version still fails the existing bounded
read when a publish was attempted. Recovery does not shorten registry visibility
delays or accept publication output as provenance. Another run's version is not
a receipt for this run.

The root product base is the next development train (`0.2.0` initially).
After an immutable RC/final cut, the
[release-cut command](native-releases.md#product-version-and-release-cut)
advances main to the next minor through normal review. Nightly admission reads
public release history and refuses a base at or below the highest public
RC/final base. Unavailable, empty or malformed history does not count as
first-run bootstrap. This check runs at top-level decision, portable publication and
native cohort admission; it does not change CLI/library package versioning.

Update summaries display recognized Nightly allocations as
`Nightly · Nov 4 (build 249900)`, with the full exact version retained in the
value's title. The displayed date/build is presentation only: comparisons,
update authority and receipts continue to use the raw version. Unknown or
non-allocation version shapes remain visible unchanged.

A manual `source_sha` may only echo the current workflow event SHA. It cannot
select an older Stable/TestFlight candidate. Native staging needs the successful exact-SHA source usability gate; promotion
requires that gate and completed staging. Full regression runs independently.
The gate can reuse passing static checks and browser journeys from the same
CI attempt on the exact source SHA. Without that evidence it runs its own
checks. The notice and job summary name the accepted run (see
[testing](testing.md#default-implementation-loop)).

**Publication holds.** Before looking for a reusable source receipt, Nightly
checks the effective rules on main, the manual `STATION_INTEGRATION_PAUSED`
setting and open Guardian incidents. When the queue is active, Nightly can
use a successful merge group for the exact event commit on its first parent.
A failed or ambiguous queue result blocks publication. Without a queue run,
including after rollback, Nightly requires the main and Windows landing
verdicts and applicable iOS evidence for the event commit. The same evidence
is required while the queue is disabled. A record-only commit can inherit
verified evidence if no intervening change needs checks and no run failed,
was cancelled or remains unfinished. A missing verdict, an unreadable policy or a failed
check stops publication even if the static checks passed. An explicitly
deferred test plan stays visible as provisional. It can qualify for Nightly
only while the required checks pass and no hold is active. It cannot clear
an incident or qualify a release candidate or Stable.

Publishers check again after staging, including when resuming from retained
artifacts. A hold stops the next guarded write. It cannot undo a provider
upload that already started. GitHub supplies repository variables when a
run queues. For a manual pause, first apply a separate active update
restriction on `refs/heads/main` with no bypasses and confirm it in the
effective branch rules. Then set `STATION_INTEGRATION_PAUSED=true`. Keep
the restriction through rollback. Check the sources of in-flight runs and
verify recovery before an operator clears the variable and removes the
restriction. Leave any independent hold in place.

**Signing and upload.** `nightly-native-stage.yml` authenticates through Google
OIDC, fetches the upload key from Secret Manager, and checks the APK/AAB package,
provenance, upload-certificate fingerprint and ABI inventory. It retains required
14-day staged artifacts; missing signing inputs or required artifacts fail the
stage. `nightly-native-cohort.yml` separately admits those bytes and uploads to
Play internal testing. It does not silently skip missing credentials as success.

The Android and desktop jobs declare the protected `native-release` environment;
iOS uses `ios-nightly`. Whether those environments currently require manual
approval is live GitHub configuration, not determined by the schedule trigger.
Their provider credentials and permissions have distinct scopes.

After required TestFlight upload and internal delivery, Nightly attempts
external-group assignment and beta-review submission. This step is non-blocking:
failures appear in the workflow summary and external-distribution receipt.
Set `TESTFLIGHT_EXTERNAL_GROUP_ID` or the exact `TESTFLIGHT_EXTERNAL_GROUP_NAME`
in `ios-nightly` and complete Apple's beta
review information first. See [external TestFlight distribution](mobile-release.md#nightly-external-testflight-distribution)
for setup, review states and tester automatic updates.

The rolling `nightly` marker moves only after Android is verified and recorded.
Desktop has its own `nightly-desktop` publication marker. Partial or ambiguous
provider outcomes retain their own status; a failed overall run can already have
published a subset. See the [cohort and recovery contract](native-releases.md#native-nightly-cohort)
before retrying or changing a marker.

The desktop publisher, the TestFlight upload and the protected verifier run on
hosted Linux runners, because a hosted Mac is not always available and none of
them needs one. The Mac and iOS builds still do. When GitHub never gives the
verifier a runner, it cancels the job after about 15 minutes ("The job was not acquired by
Runner of type hosted even after multiple attempts"), with the cohort already
public. The same run then starts one second verifier attempt and records the
ledger and marker from it if it verifies. A run whose verifier never ran in
either attempt has a [manual finalize path](native-releases.md#when-the-verifier-gets-no-runner)
that is only safe within a day of staging.

### Retry after GitHub never started a job

The desktop macOS build asks GitHub for a hosted Mac up to three times in
the same Nightly. GitHub usually gives up after about 15 minutes per request,
so three misses take about 45 minutes plus the time to check the job records.
Before asking again, staging requires a cancelled job in this run attempt with
no runner and no steps. Signing and notarization run at most once. iOS waits
for the last request. A recovered build can publish only with the verified
plan for this run and successful platform builds and desktop assembly.

If those three requests go unanswered and the other builds succeeded, the
CLI ship in the ledger and What's new says “Command line only; no app this
time: GitHub had no Mac”. A build failure gets its own explanation. A later
app ship at the same commit clears the message in What's new. After a failed
Nightly with a passing source gate, the next schedule can try the same source
under the existing recovery limit (at most two failed producers), even when
the only new commit records the CLI. The old version stays reserved.

For other native jobs that GitHub never started, a Nightly with no other
failure can get one run-wide retry. A lost desktop Mac request rules this out
even when another request later succeeded. The last job of the run, **Decide
on a retry**, writes one line in the run's summary saying why it retries or not
([the rule](../../scripts/nightly-retry.mjs)); Main: Health then asks GitHub to
rerun the lost jobs of that same run. GitHub also repeats every job that depends
on them:

- The security scan runs again, so publishers get a decision for the new
  attempt. The check itself is unchanged.
- The server is not built again when the first attempt published it. The run
  first confirms that the published version has this source, a valid signature
  and the archives its manifest names, and stops with an error otherwise.

There is no run-wide retry after a job really failed, after a person cancelled
the run, or for a second attempt. A run whose source gate did not pass started no build,
so it makes no decision either. A lost server or publishing job alone is not retried
either; dispatch Nightly or wait for the next one.

**Decide on a retry** runs after every other Nightly on `main`, and a quiet one
reads `Not retried: no job was lost.` It decides from each job's own conclusion
in the jobs API, not from what the jobs that call other workflows report. For a
build GitHub never started, those can report neither a failure nor a
cancellation, as they did on 2026-12-25, so the summary records what they
concluded above the decision.

To pause these retries together with the
[merge queue's iOS retries](mobile-release.md#pre-release-ci-verification-unsigned-debug-only--not-this-docs-flow), set the
repository variable `STATION_RETRY_PAUSED` to any value, and delete it to
resume. To see how retries end, list the runs with a second attempt and open
their summaries:

```sh
gh run list --repo kontourai/station --workflow nightly.yml --limit 200 \
  --json attempt,conclusion,createdAt,url --jq '.[] | select(.attempt > 1)'
```

### When checkout stalls

Nightly allows 35 minutes for the full-history checkouts that build Android,
macOS, Linux and Windows. Successful checkouts have taken
[28 minutes 50 seconds on Android](https://github.com/kontourai/station/actions/runs/52029003497/job/160895217761)
and [24 minutes 30 seconds on Windows](https://github.com/kontourai/station/actions/runs/52041594201/job/160911332236).
Every other checkout gets five minutes. Git aborts an HTTP transfer that
stays below one byte per second for a minute so the action can retry within
the step limit. A trickling download can still exceed five minutes and
require a rerun, as the [397-second shallow fetch to read the reserved Nightly version](https://github.com/kontourai/station/actions/runs/51935722478/job/160591003860)
would under this limit.

On both the first attempt and a rerun, the native dependency scan fetches
the full default-branch history to verify the trusted policy revision. If
that checkout fails, the scan lacks a verified policy. Treat this as an
unfinished scan even if the candidate checkout succeeded.

### Blocked by a security decision

Nightly publishers check a [dependency security decision](dependency-security.md#nightly-publication)
for the exact source. By default a bad decision only adds a warning. When
`STATION_NIGHTLY_SECURITY_GATE` is `enforce`, it stops the publisher:

1. Open the `native-advisory` and `release-advisory` artifacts for the run to
   see whether a scan found something or could not finish.
2. Check which publishers already succeeded. A decision can expire partway
   through a slow run, and stopping one publisher does not undo another.
3. For a finding, land the dependency fix and let the next Nightly publish it,
   or request an [emergency exception](dependency-security.md#nightly-publication).
   Nightly stops retrying a source after three failed runs; from then on, add
   `rebuild_index` to the dispatch.
4. For an unfinished or expired scan, dispatch Nightly again. **Re-run failed
   jobs** scans again only when it repeats a native build. Otherwise it keeps the
   old decision, which the new attempt refuses.

Recovering an npm receipt for a CLI version that was already published does not
need a new decision.

## Portable server nightly

`.github/workflows/portable-nightly-publish.yml`, called by `nightly.yml` as
`portable-nightly` after source usability succeeds, builds the five
`station-server-<os>-<arch>` archives through the reusable
`portable-server-archives.yml` under version `X.Y.Z-nightly.YYYYMMDDNN`, where
`NN` is the zero-padded build index (`00`–`99`), for example
`0.1.11-nightly.2026110401`. The UTC date and build come from the native
Nightly's reserved version code (re-checked against the
`nightly-version-code/<code>` tag). The single numeric suffix preserves the
installer and signed-manifest grammar and sorts after legacy counter versions.
It assembles the schema v2 manifest from
the archive descriptors, signs it with a throwaway key, verifies it, and
confirms the pinned key table refuses that envelope. Publication is enabled:
the owner set `STATION_PORTABLE_NIGHTLY_PUBLISH=enabled`, and Nightlies
publish versioned `vX.Y.Z-nightly.YYYYMMDDNN` releases and replace the rolling
`portable-nightly` manifest (as read on 2026-10-12, the newest was
`v0.1.11-nightly.247504`). Without the gate, or on a direct dispatch, the run
stops after the dry run and uploads only short-lived run artifacts.

The caller reads the reserved version code from the plan artifact of the same
run (`nightly-cohort-plan-<run id>`), in its `native-reservation` job, and
checks that the plan names this source and run. It does not use the native
stage's outputs, because those can arrive empty when GitHub could not start one
of that stage's jobs, even though planning succeeded. So a macOS or iOS build
that failed, or that GitHub never gave a Mac, does not hold the server back.
Cancelling the run still does. The publish job checks the run's
[dependency security decision](dependency-security.md#nightly-publication)
as before.

This is the platform-array schema v2 manifest. On macOS and Linux, `install.sh`
selects the host's archive, verifies its signed size and digest, and installs
it under `versions/<version>` with its bundled Node.js and a forwarding
launcher. On Windows, `install.ps1` installs it the same way under a
`current` junction with a `station-nightly.cmd` launcher (see
[Windows archive installs](release-channel-ports.md#windows-archive-installs)).
`STATION_CHANNEL=nightly` alone installs from the rolling
`portable-nightly/station-portable-nightly-manifest.json`, which both
installers carry as a generated default; an explicit
`STATION_INSTALL_PUBLIC_MANIFEST_URL` overrides it, with the same pinned-key
verification:

```bash
curl -fsSL https://raw.githubusercontent.com/kontourai/station/main/install.sh | STATION_CHANNEL=nightly sh
```

```powershell
$env:STATION_CHANNEL = 'nightly'; irm https://raw.githubusercontent.com/kontourai/station/main/install.ps1 | iex
```

The installer is not otherwise part of the signed release. Each versioned
release also carries the `install.sh` and `install.ps1` of its source SHA,
which the publish job reads back byte for byte. See the
[archive install contract](release-channel-ports.md#prebuilt-archives).

The `publish` job is the only one with `contents: write` and the only one that
reads the Nightly signing secret. Planning uses the run's read-only GitHub
token to fetch release history for the product-base guard. The Nightly caller
passes `secrets: inherit`; the called
`publish` job separately names the protected `portable-nightly-signing`
environment. A retained earlier call without inheritance reported an empty
signing key. Keep that incident's receipt separate from the
[GitHub environment-secret contract](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows#using-inputs-and-secrets-in-a-reusable-workflow):
a called job's environment supplies its secrets independently of caller-passed
secrets. The job runs
only when the repository variable `STATION_PORTABLE_NIGHTLY_PUBLISH` is exactly
`enabled`, the run came from `nightly.yml` on `main`, and the version is a
reservation. A direct dispatch of the publication workflow is always a dry
run, on any branch:

```bash
gh workflow run portable-nightly-publish.yml --repo kontourai/station --ref <branch>
```

When enabled, it signs in the `portable-nightly-signing` environment with the
pinned `station-portable-nightly-2026-09` key, refuses a version that is not
newer than the rolling manifest, uploads the archives, the manifest,
`install.sh` and `install.ps1` to the immutable prerelease `v<version>`
(never marked latest), re-downloads them and compares digests (the archives
against the signed manifest, the installers against the checkout), replaces `station-portable-nightly-manifest.json` on the
rolling `portable-nightly` release last, and re-fetches and re-verifies it.
Unlike the Stable host pointer, Nightly checks "newer than the
rolling manifest" against the cacheable download URL only and does not plan
again against the release's own bytes before replacing, so a stale cached
copy can let an older Nightly replace a newer one. Nightly also has no
restore if the replace or re-verification fails.

While the gate is off, the dry run cannot turn Nightly red: its jobs are
`continue-on-error`, so a failed dry-run job shows red in the run but the run
(and main-health, which reads the run's conclusion) stays green. Publication
never relies on that: it requires the `verified` output that only the dry
run's last step sets. Once the gate is enabled, a failure fails Nightly.

Before publishing, the job refuses a payload whose ring, version, tag or
source SHA is not this run's, and refuses to reuse `v<version>`, including a
draft a failed run left behind (the error names the release id to delete).

To enable it (owner only):

- Plan retention first. Each publish adds a permanent prerelease and tag
  `vX.Y.Z-nightly.YYYYMMDDNN` (the versioned assets pinned and rollback manifests
  point at): one for each Nightly that builds. The default six-hour minimum permits
  about four publication opportunities a day; hourly decisions that skip add no
  release, and a shorter configured interval increases retention needs.
- Provision the `portable-nightly-signing` environment and its
  `STATION_PORTABLE_NIGHTLY_MANIFEST_SIGNING_KEY` secret, matching the public
  key pinned as `station-portable-nightly-2026-09` in
  `config/release-manifest-keys.json`. Review the environment's access,
  approval and deployment-branch policy before enabling publication. The
  workflow names the environment; its current policy and secret provisioning
  are live GitHub configuration and remain `NOT_VERIFIED` by this source review.
- Create the `portable-nightly` prerelease pointer, then set the variable, for
  example
  `gh variable set STATION_PORTABLE_NIGHTLY_PUBLISH --repo kontourai/station --body enabled`.
- Read the first enabled Nightly's step summary for "Assemble, dry-run sign and
  verify". It says whether the gate evaluated as enabled for that run. The gate
  relies on `github.workflow_ref` in a called workflow naming the top-level
  caller (`nightly.yml`), as GitHub documents. Historical qualification-driven
  identity remains admitted, but no current workflow calls Nightly that way.
  Actual enabled publication remains unverified until that provider run. If
  the summary says dry run, the publish job was skipped, which fails safe.

Deleting the variable returns every run to a dry run.

## macOS nightly (local install)

The macOS nightly is the local, main-edge macOS lane. It installs alongside
the stable application:

| Lane | Application | Bundle identifier | Source |
| --- | --- | --- | --- |
| Stable | `/Applications/Station.app` | `io.kontourai.station` | Signed release tag |
| Nightly | `/Applications/Station Nightly.app` | `io.kontourai.station.nightly` | Exact latest `origin/main` |

## Listener ownership

Installed targets and worktree development have separate, stable listener
reservations. Do not change one target's ports to recover another target.

| Target | Reserved listeners | Owner |
| --- | --- | --- |
| Station Dogfood | Server `3141-3143`; UI `3000` | Dogfood reconciler |
| Station Nightly | Server `38141-38143` | Nightly app bundle |
| `station dev` | Server bases `39141-39640`, with terminal/voice/consent at base +1/+2/+3; UI `40141-40640` | Per-worktree allocator |

Nightly's `Info.nightly.plist` is merged into its macOS app bundle through
Tauri's supported `bundle.macOS.infoPlist` configuration. Its app-specific
`LSEnvironment.STATION_DESKTOP_PORT=38141` owns the server base at launch;
the bundled runtime derives terminal and voice ports `38142` and `38143`.
This prevents an ambient `STATION_DESKTOP_PORT=3141` from selecting Dogfood's
reservation for Nightly. Stable Station continues to own its existing optional
`STATION_DESKTOP_PORT` behavior.

The local installer below and the hosted desktop publisher are separate paths.
The hosted cohort stages notarized macOS artifacts and publishes a rolling
GitHub prerelease with a signed updater feed. A locally certificate-signed build
does not acquire that publication or notarization receipt.

**The finished app's server is started once.** After the upload, the macOS
build unpacks its own updater archive and runs
[packaged-server-start.mjs](../../scripts/packaged-server-start.mjs): the
server alone, with the Node inside the app, an empty home and free ports. It
must answer its public handshake. A failure stops nothing that is being
published; the job **The Mac app's server starts** turns the Nightly red and
names the reason in the last step of the macOS build. When a later Mac took over,
GitHub may lose that report; the job then says so in a warning, and the step
itself has the answer. It does not open the app itself. To try it on an app you
have:

```bash
node scripts/packaged-server-start.mjs path/to/app.tar.gz
```

## Update checks in Settings: source check vs release check

The sidebar's **Updates** control opens one panel for the desktop app and the
connected server, also available from a collapsed rail or mobile drawer.
Browser and mobile devices can review server updates there; mobile app release
links use its app section. Settings retains the same update controls and owns
automatic-download policies and further details. The shared presentation
keeps two independent mechanisms and separately labelled actions:

- **Desktop release check.** Tauri's configured signed update feed owns
  desktop release availability and installation. The packaged server code
  updates with the desktop app.
- **Server source check** (`GET /api/system/core-update`). This reports
  source-comparison facts for the connected server: a git checkout's
  behind/ahead counts, or a stamped install's build hash versus its configured
  source ref. A stamped build hash that differs from the source ref is a
  build-stamp comparison only — it does **not** establish that an installable
  release is available, and the UI never renders it as "update available".
  A prebuilt release archive is the exception: the same route fetches the
  signed public manifest its install records, verifies it against the pinned
  keys for its ring, and reports the running and newest versions. A manifest
  older than the newest release that install already accepted is not offered
  (it would be a stale or replayed one). The panel and Settings can
  apply that update only when the service's fixed launcher runs the server.
  Such a server downloads and verifies the release without restarting (when
  asked, or by itself under the `serverUpdateDownloadPolicy` setting). Only
  a confirmed restart or **When idle** switches it to the new version; see the
  [CLI `service` reference](../reference/cli.md#service). Any other archive
  names `station upgrade` on the host, or a reinstall.

A machine's [managed policy](managed-policy.md#update-control) can turn both
checks off, make the nightly channel unavailable, or send them to a mirror.

In Updates, **Release notes** is the one fold for changelogs. Its **Version**
picker starts at the offered version, then the installed one, then earlier
releases, with **App** and **Server** tabs when both update separately. Nothing
loads until it opens. Release notes
come from the exact version’s GitHub Release, with the native updater’s notes
available as a fallback for desktop downloads. GitHub prose is informational;
it never determines whether an update is available or safe to install. Missing
archives remain an explicit, retryable state; notes from another version are
never substituted. Installed notes remain available without an offered
update. The
sidebar icon shows a circular download indicator using the updater’s byte
counts, or an indeterminate arc when the total size is unknown. An observed
server download can also drive the ring while the panel stays closed.

Desktop and server summaries share their badge, version, and last-check
layout in Updates and System settings; Updates uses a one-row form with the
version as a date and the check as a relative time. Their channels publish independently;
a newer app version alone does not mean a server update is available. The
sidebar indicator signals an available update or an update in progress,
not informational version differences or a failed background check.

Controlled component examples: [phone server card](../learn/media/updates-after-390-dark.png),
[desktop server card](../learn/media/updates-after-1440-light.png), and
[release picker](../learn/media/updates-history-after-390-dark.png). These
illustrate the web panel with fixture data; they do not show the desktop app
row and do not qualify an installed app or a provider delivery. The summaries
show a Nightly by its date and keep the exact version in the title;
[the release UI review](https://github.com/kontourai/station/blob/main/docs/reviews/release-candidates-20261115/README.md)
contains inspected before/after layouts at 390/1440 pixels in both themes.

Earlier releases in that picker list versioned releases from GitHub’s most recent 100 releases; **All
releases on GitHub** reaches older entries. Rolling release pointers are not
presented as a particular historical version. Missing notes, network errors,
and retry actions remain separate from the update controls.

After an installed app version increases, **Station updated to …** opens once
on that device. The first observed installation records a baseline without a
popup; downgrades and repeated launches do not show one. **Show changelog after
updates** is enabled by default and can be changed in that dialog, Updates, or
**Settings → Advanced → System**. It is a device preference.
Automatic presentation requires
working local storage and a release identity; an unstamped development UI
never triggers the app prompt. A connected server version increase can open
**Updated server …** separately, remembered per endpoint and instance. A newly
observed server only establishes its baseline. App and server prompts share the
preference; the app prompt appears first if both are pending. Browser clients
suppress the server popup when it shares the bundle version or origin.
In-app changelogs omit the Installation section and the legacy install-only
Nightly template; GitHub retains them. An install-only body shows **Release
notes unavailable**. In-app lists show the first 50 changes, with **See all
changes** linking to the versioned release.

Nightly desktop planning generates GitHub release notes from the previous
`nightly-desktop` source to the planned source. The generated notes travel
with the cohort into the assembled updater manifest. Desktop publication
archives the same notes in a `desktop-v<version>` GitHub prerelease before
advancing the rolling marker. Those changelog releases carry no installers and
do not become GitHub’s Latest release. Historical comparison links use commit
SHAs so advancing the rolling marker cannot change their range. Mobile Nightlies read the same cohort’s changelog. If desktop publication
did not produce an archive for a partial cohort, the notes remain unavailable.
Earlier Nightlies without a versioned changelog are not reconstructed.

Portable server Nightly publication and Stable/RC draft assembly generate
notes against a previous published server `v*` tag, keeping install instructions.
They select the highest older version in the same release channel. RC drafts compare against an older published RC when available; final Stable releases compare against the preceding Stable release, not their own RC. A new
channel falls back to the highest older version across preceding-base Releases
and plain stable git tags. Desktop and rolling tags are excluded. Moved tags
stop publication. Missing predecessors or source commits, identical source bounds,
and empty change notes are availability failures for Nightly: publication warns
with a fixed reason category (never GitHub response details or token scopes) and
retains installation instructions alone. Stable and RC
still refuse missing predecessors, but identical sources or empty changes produce
a clear “No changes since” line. Comparison links retain commit bounds.
Generated notes retain at most 100 entries and stay below 50,000 characters,
leaving room for installation instructions. Truncated bodies report the omitted
change count and keep a full comparison link.

Reads and note generation retry transient API failures once, honoring
Retry-After, or the rate-limit reset time once the quota is exhausted, up to 30
seconds (otherwise a short backoff). Configuration and invalid-history errors stop all channels.
Stable and RC also stop on API availability errors. This source wiring does
not qualify an end-to-end publication, and existing release bodies are not rewritten.

Archive publication checks the Git tag reference before resolving its commit:
GitHub's commit endpoint returns HTTP 422 for a missing tag. An existing tag
must resolve to the planned source, and an existing archive must retain the
same notes. Lookup failures stop publication.

A changelog failure can occur after the desktop assets and updater manifest
are live, before the rolling marker advances. Compare provider assets and the
live manifest with the admitted cohort before choosing a recovery action;
the failed promotion remains `NOT_VERIFIED`. Creating the missing changelog
alone does not complete or rewrite that cohort's recovery receipt.

A server packaged with the desktop app never runs the ordinary
source check at all; its update path is the desktop app itself, including the
built-in server in that app update and its restart confirmation. The server
section says so and keeps the advanced source disclosure reachable. An
installed local service or remote server updates separately. Opening the panel
never applies an update; there is no shared "Update both" operation, and app
and server versions need not be equal.

In the [app-only preview](desktop-build.md#app-only-host-download-preview),
the desktop downloads the server separately. This server has its own row
and an optional signed update check. It also skips the ordinary source
check. The app-only build has no desktop update feed, so an app-first
hold requires installing a compatible app.

For a staged service update, **Download server update** leaves the running
version in place. **Restart server** opens a confirmation that lists the
running agent turns the caller may see and counts hidden turns. It offers
**Restart now** or **When idle**; closing the confirmation changes nothing.
Older servers and source checkouts that expose a direct update action require
**Update and restart** confirmation. Closing the Updates panel keeps its
existing server observer mounted so it can follow an accepted restart and
recheck its outcome. The section shows the running version once in its
header, with one status badge and one primary action; address, channel,
install facts, finished-update history and the method explanation fold into a
collapsed **Details**, while errors, warnings and the restart confirmation stay
visible. In the Updates dialog that card is compact: address, instance and
install facts move to **Copy diagnostics** instead of a **Details** fold, and a
built-in server shows no card, only one line under the app. Manual host
instructions remain in the server section. **Source installation details**
appears only with Developer tools on, and for a built-in server a missing
source record is expected rather than a warning. **Update settings** opens
System settings.

### When the server is older than the app

A desktop or mobile app whose version a release pipeline stamped
(`STATION_BUILD_VERSION`) compares that version with the one a prebuilt
archive server reports on the same route, in Station's release order
([`release-version-order.ts`](../../packages/shared/src/release-version-order.ts)).
A native Nightly's `X.Y.Z-nightly.YYYYMMDD[.<build>]` is first written as the
portable `X.Y.Z-nightly.YYYYMMDDNN` that names the same nightly allocation.
The comparison bridge also retains legacy day-counter identities; #2962
tracks replacing the bridge with one identity. An iOS
build's Apple marketing version is the bare `X.Y.Z`, so its web bundle is
stamped with the cohort's full Nightly version instead. Stable RC/final
clients use the bare product version; RC is an acceptance step within Stable.
A bare `X.Y.Z` client never counts as newer than a prerelease of the same
`X.Y.Z`, preserving the existing comparison rule for retained legacy inputs. When the server is older, the Updates
panel says so in one line in its server section
([`ServerOlderLaunchCheck`](../../src-ui/src/components/ServerOlderLaunchCheck.tsx)),
whose header already shows the server version; the notice has no action of
its own. If the service's launcher runs the server and its verified manifest
names a newer release, the section's own controls own download, restart
confirmation, and progress;
the launch comparison never applies the update itself. Any other server keeps
its manual host guidance. This older-server notice never appears for a dev or
locally built app, equal versions, a server that
reports no version (source checkouts and desktop bundles), the server's own
web UI, or a built-in server.

The presentation owners are
[`UpdatesControl`](../../src-ui/src/components/updates/UpdatesControl.tsx) and
[`UpdatesPanel`](../../src-ui/src/components/updates/UpdatesPanel.tsx).
[`DesktopUpdateCheck`](../../src-ui/src/views/settings/DesktopUpdateCheck.tsx)
keeps the native updater adapter; the connected-server section reuses
[`ConnectedServerUpdates`](../../src-ui/src/views/settings/ConnectedServerUpdates.tsx),
[`CoreUpdateCheck`](../../src-ui/src/views/settings/CoreUpdateCheck.tsx), and
[`ServerUpdateStageApply`](../../src-ui/src/views/settings/ServerUpdateStageApply.tsx).

### Advanced source installer boundary

The checkout-backed bundle installer survives behind the **Source installation
details** disclosure on the server updates card (inside the card's **Details**
unless the server is built in), under the action
**Rebuild and reinstall desktop app from source…**. It is a distinct advanced
workflow, not the normal desktop update path: the source query behind it mounts
only while the disclosure is open, it names the affected host from the
correlated server identity, and the server-side eligibility revalidation on
apply remains authoritative. Coordination between a simultaneous source
rebuild and a signed-updater installation is an explicit, unsolved risk — do
not run both against the same install.

## Install or refresh

Activate Node 24 using your version manager, then use a clean checkout with the
intended `origin` remote:

```sh
./ops/nightly/install-macos.zsh
```

The installer fails closed when tracked files are dirty, Node is not version 24,
another nightly installation is running, the app bundle has the stable identifier,
or the completed signature does not verify. It fetches exact `origin/main`
into its machine-owned cache checkout without switching or cleaning the recorded
source checkout. Before it replaces the installed app, it reads the final built
app's `Contents/Info.plist` and requires
`LSEnvironment.STATION_DESKTOP_PORT` to be exactly `38141`.

An installed app invokes the installer recorded in its `sourceCheckout`; it
does not replace that checkout's installer merely by installing newer app code.
Before the first automatic update after this mechanism changes, update the
recorded checkout through its normal, user-controlled workflow to a revision
containing the new installer. The versioned machine-owned cache
`${STATION_ROOT:-$HOME/.station}/cache/nightly/build-checkout-v2` is created
fresh for this protocol. The legacy
`${STATION_ROOT:-$HOME/.station}/cache/nightly/build-checkout` is preserved and
never adopted or deleted automatically. These are updater-only disposable
caches; no runtime home, service state, installed app, or credentials move.
Never point either cache path at a personal checkout or worktree.

It builds the full embedded desktop runtime, copies it to a candidate under
`/Applications`, writes
`Contents/Resources/station-nightly-source.json` with the exact source SHA,
signs and verifies the complete candidate, and only then replaces Station
Nightly. If publishing the candidate fails after the prior app was renamed
aside, it attempts to restore that backup. This is a staged filesystem swap,
not a health-checked runtime rollback; retain and inspect any surviving backup
after failure. It never writes to `/Applications/Station.app`.

The `--relaunch` path asks the old app to quit, waits up to ten seconds, and
then calls `open`. It does not prove that the old process stopped or that the
new process reached readiness. Verify the running version separately.

## Build a local archive without installing

To retain the installed Nightly unchanged, use the same guarded installer in
build-only mode with a new, explicit output directory. It builds from exact
`origin/main`, signs and verifies the app, then writes a ZIP archive, SHA-256
file, and `station-nightly-build-receipt.json` to that directory. The command
does not quit, install, or launch an app.

```sh
./ops/nightly/install-macos.zsh --build-only \
  --output-dir /absolute/path/to/station-nightly-archive
```

The output directory must not already exist; this refuses accidental archive
or receipt replacement. Archive entry names are checked for user-home and
private-key paths before retention; this is not a scan of every file's content.
Its receipt records the exact source SHA, channel,
verified signing identity, archive checksum path, and notarization state.

An optional notarization request is available only with an existing named
Keychain profile—this command never creates, exports, or stores credentials:

```sh
./ops/nightly/install-macos.zsh --build-only \
  --output-dir /absolute/path/to/station-nightly-archive \
  --notary-profile ExistingNotaryProfile
```

The receipt says `not-requested`, `notarized`, or `failed`; a notarization
failure exits non-zero and is not represented as a notarized artifact.

## Verify

```sh
codesign --verify --deep --strict --verbose=2 \
  "/Applications/Station Nightly.app"

plutil -p \
  "/Applications/Station Nightly.app/Contents/Resources/station-nightly-source.json"

/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' \
  "/Applications/Station Nightly.app/Contents/Info.plist"
```

Compare the receipt with the exact source SHA selected for that build;
`origin/main` can advance afterward. The bundle identifier must be
`io.kontourai.station.nightly`.

To inspect the packaged listener profile directly:

```sh
/usr/libexec/PlistBuddy -c 'Print :LSEnvironment:STATION_DESKTOP_PORT' \
  "/Applications/Station Nightly.app/Contents/Info.plist"
```

It must print `38141`. If a Nightly update needs rollback, reinstall the prior
Nightly app bundle (or revert this Nightly-only packaging change and rebuild),
then relaunch it. Do not alter Dogfood's `3141-3143`/`3000` reservation or
unrelated Tailscale Serve handlers; Dogfood recovery remains the responsibility
of its supported reconciler.

## Distribution boundary (macOS)

Local build/install success is not permission or evidence for hosted
publication. A build-only archive can request notarization explicitly and its
receipt distinguishes not-requested, notarized and failed outcomes. The hosted
Nightly cohort already publishes notarized macOS downloads and a separate
signed updater channel. Preserve the Stable release trust contract; do not mix
local archives into that feed or infer store/device delivery from signing.

App Store-action custom feeds require attested Stable RC promotion authority.
Nightly keeps native TestFlight/App Store update authority; this gate does not
publish a Nightly App Store-action feed. See
[the publication scope](https://github.com/kontourai/station/blob/main/docs/guides/store-entry.md#app-store-review-and-a-held-update-feed).

## Windows desktop and the shared update feed

Windows Nightly uses Tauri's built-in NSIS installer and v2 updater artifacts.
The same `setup.exe` serves as the initial installer and update payload; its
`.sig` is generated and checked with the Tauri updater key. The app installs
per user and uses the separate `io.kontourai.station.nightly` identity and
`station-nightly.exe` process name, so NSIS does not close Stable during an update.
Desktop releases carry the pinned `station-node` executable; the installed app
does not require system Node. Development builds still use the developer's
Node. See [packaged runtime](desktop-build.md#packaged-runtime) for staging and
macOS signing requirements.

`nightly-native-stage.yml` builds Windows from the same source SHA and reserved
version as Linux, macOS and Android. `scripts/build-windows-nightly.ps1` uses
`npm run build:desktop`, including the Windows resource staging adapter, and
extracts the installer with 7-Zip to verify packaged build provenance and
the dependency digest. In-app updates still download the full installer.
When the previous runtime digest matches, the new private Node verifies
the files so the installer can reuse an unchanged dependency tree.
The pre-release desktop workflow also builds an unsigned NSIS package.

For local packaging in a clean Windows worktree with Node 24 and 7-Zip:

```powershell
npm run dependencies:ci
./scripts/build-windows-nightly.ps1 -SourceSha (git rev-parse HEAD) -BundleVersion 244399
```

That example number is a local test identity. Hosted releases consume the
reserved `plan-cohort.outputs.bundle_version`. Generated output from a prior
build must be retained separately before another build uses the same worktree.

**The installed app is started twice.** After the native builds, the job **The
installed Windows app** installs the setup file on a fresh GitHub machine and
runs a scene from
[desktop-scenes/windows](../../scripts/desktop-scenes/windows/start-twice.ps1):
start, wait until the server answers and the app is signed in to its own
Station, close the window, end Station, start again. Pictures, the app's log
and the red step's name are kept with the run. "Signed in" is what the app
writes to its log once it has proven the identity of its server; whether the
page then asks for anything else only the pictures show. A failure turns the
Nightly red and stops nothing that is being published. A further scene is one
more script and its name in the job's list.

Windows publisher signing is optional for Nightly. It can use Tauri's `signCommand` through the protected
`WINDOWS_SIGN_COMMAND` variable, with the signing tool and its credentials
configured in the runner environment. This supports cloud/HSM signing such as
Azure Artifact Signing. Existing exportable certificates can instead use
`WINDOWS_CERTIFICATE_BASE64` and `WINDOWS_CERTIFICATE_PASSWORD`. The builder
checks Authenticode independently of the Tauri updater signature.

Updater signing uses `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PUBLIC_KEY`,
and an optional `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. `-RequireSigning`
requires both publisher and updater signing. Hosted Nightly always uses
`-SignUpdater`; it additionally requires publisher signing when publisher
credentials are configured. Without those credentials, the installer records
`platformSigningState: NOT_SIGNED` and can publish with a verified Tauri updater
signature. Missing or invalid updater signatures always block publication;
configured publisher-signing failures also block instead of falling back.
This uses our own updater keys and GitHub Releases without a paid Windows
certificate subscription. Hosted Nightly configures no publisher credentials
today, so the published Windows installer has no Authenticode signature
(`station-0.1.11-nightly.2475.3-windows-x86_64-setup.exe` had an empty PE
certificate table on 2026-10-12). Running the downloaded installer,
Microsoft Defender SmartScreen shows "Windows protected your PC" with an
unknown publisher, and the user must choose **More info**, then **Run
anyway**; with Windows 11 Smart App Control on, Windows can block it with no
override. Updates through the
Tauri updater are verified with the updater key. Publisher signing is
[#3591](https://github.com/kontourai/station/issues/3591). Existing macOS
signing remains required.

One publisher owns `nightly-desktop/latest.json`. It waits for all three
desktop builds, verifies each updater signature and its cohort version,
and publishes nine versioned assets. These include the Linux x86_64
AppImage, its updater signature and the DEB and RPM packages. After
checking sizes and digests on GitHub, it replaces the fixed download names
`station-nightly-macos-aarch64.dmg`, `station-nightly-windows-x86_64-setup.exe`
and `station-nightly-linux-x86_64` with the `.deb`, `.rpm` and `.AppImage`
extensions. `SHA256SUMS` covers the fourteen versioned and fixed names.
Install a newer package to update DEB or RPM installations. The publisher
replaces `latest.json` last and reads every asset back. It refuses version
regression. Previous versioned downloads are not overwritten, so an upload
failure before the manifest write leaves the previous feed usable, although
the fixed names may already serve the new build. GitHub's asset replacement
is a delete then an upload, not a transaction: a download in between can
miss a fixed name, or pair it with the other build's `SHA256SUMS`, which then
fails the check. Interrupted provider writes remain unresolved until readback
verifies them. The older `station-nightly-desktop-*` assets on the release
come from builds before versioned names, and are not updated. Nothing current
reads them: `latest.json` names the versioned downloads.

GitHub refuses uploads to a release that holds 1,000 assets, and each cohort
adds nine. After the publication is read back and the provider claims are
recorded, a retention step in the same job
([`scripts/retain-nightly-desktop-assets.mjs`](../../scripts/retain-nightly-desktop-assets.mjs),
planning in [`scripts/lib/publish-nightly-desktop.mjs`](../../scripts/lib/publish-nightly-desktop.mjs))
keeps the versioned downloads of the newest 30 cohorts, ordered by parsed
Nightly version. Thirty cohorts is a floor, not a time span: about two weeks
at two cohorts a day, but every publishing run, including a manual dispatch
or a re-run, can remove up to 25 more assets. It always keeps the cohort just
published, every cohort the live `latest.json` names as its version or in a
download URL, and every asset whose name is not exactly one of the nine
versioned shapes with a canonical version: the fixed names, `SHA256SUMS`,
`latest.json` and the legacy assets. A cohort with any upload that is not
complete is kept whole, indefinitely, because it may be an upload in
progress; this includes two stale `starter` uploads from 2026-09-17
(`0.1.11-nightly.2451.1` and `.2451.2`), which GitHub's asset listing shows
but the release object hides. Older cohorts are removed whole, oldest first,
at most 25 assets per run; a larger backlog is worked off over
later runs. It plans nothing from a listing that is truncated, duplicated,
longer than 1,000 assets or changed between its reads; when the live
`latest.json` names a version older than this cohort or this cohort's nine
downloads are not all uploaded; or when a `latest.json` download URL is not
exactly one versioned asset of this release (a query, fragment, encoded or
dot segment, or other name refuses the plan). Each asset is re-read by ID
and must keep its exact name and download URL before it is deleted. Each
GitHub request is bounded to 15 seconds and no request starts after three
minutes, within the step's 5-minute timeout.

The step always prints its plan: how many assets, how many it would delete,
and the window it keeps. It deletes only when `vars.STATION_NIGHTLY_DESKTOP_PRUNE`
is exactly `enabled`; any other value, or none, reports only. The job runs in
the `native-release` environment, so a variable of that name at the
environment, repository or organization level controls deletion, and an
environment-level one takes precedence over the repository's (which takes
precedence over the organization's). The owner switch is the repository
variable
(`gh variable set STATION_NIGHTLY_DESKTOP_PRUNE --repo kontourai/station --body enabled`),
with no variable of that name in the environment. Deletion is permanent: once
enabled, builds cited as evidence elsewhere, such as ADR 0015's
`0.1.11-nightly.2463.2` downloads and the `0.1.11-nightly.2475.3` Windows
installer above, stop being downloadable; the citations remain as records.
A failure is a `::warning` and does not change the job's outcome or the
published cohort; a cohort left partly deleted is finished by the next run.

The final receipt records separate macOS, Windows and Linux claims for this shared
publication. Android retains its separate provider outcome. A build or release
receipt does not prove installation. Use
`scripts/verify-windows-installer-upgrade.ps1` on a host without an existing
Nightly install to compare an upgraded installation with both the packaged
payload and a clean installation, exercise Tauri's NSIS `/UPDATE` path, and
verify uninstall and preservation of the separate Station home. Native window
and in-app download/relaunch checks remain separate evidence. Use `-InstallRoot`
to select an unused installation directory independently of the proof directory.
Deep installation paths can exceed NSIS/Windows path limits and omit runtime
files; an inventory mismatch must not be waived simply because installation exited zero.
