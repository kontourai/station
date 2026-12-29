# Mobile store distribution (Play + TestFlight)

This guide covers the store-delivery portion of [Native release
operations](./native-releases.md). Workflow success, a signed artifact, and a
provider receipt are separate facts: query Play Console or App Store Connect
for current delivery state rather than treating this document as a status
record. Read the native release guide first for the whole tag-triggered
pipeline (versioning, staging, the draft/publish split, and the full
desktop+mobile signing secret list). For the first-time Play / App Store
Connect / GitHub-secret checklist, use [store-entry.md](./store-entry.md).
Listing copy is in
[store-listing.md](./store-listing.md). This doc only covers what's specific to
getting a signed Android/iOS build from a GitHub release into Play's internal
testing track and TestFlight. The Android Nightly channel is a separate
pipeline with hourly eligibility checks and a six-hour default minimum
publication interval, under its own applicationId — see
[nightly.md](./nightly.md#android-nightly-play-internal-testing).

Station's Android release build (signed universal APK + AAB) and iOS device
release build (signed IPA, `--export-method app-store-connect`) already run inside `.github/workflows/release.yml`'s
`android` and `ios-device` jobs, triggered by an immutable annotated `vX.Y.Z-rc.N` or direct-final `vX.Y.Z`
tag — see [native-releases.md](./native-releases.md#stage-inspect-publish-and-roll-back)
and [release-rings.md](./release-rings.md#publish-a-release-candidate) for that flow.
Both jobs have a required final store-upload step. A tagged Stable release
fails closed when Play or App Store Connect credentials, signing material, or
provider acceptance is unavailable; it cannot attach artifacts and quietly
imply the declared mobile delivery happened. The iOS job additionally waits
for Apple processing and retains an App Store Connect receipt bound to the
candidate source SHA, IPA digest, app ID, build ID, and build number. A new
upload and an already-existing provider build have different provenance: see
the receipt boundary at the end of this guide.

## Mobile process lifetime

On iOS, Tauri's web-content termination callback requests a page reload after
WebKit loses its process. Background termination waits until the app becomes
active. At most three automatic recoveries run within a monotonic 60-second
window; exhaustion shows one native Reload/Close dialog until explicit Reload.
Android also defers renderer recovery until the Activity resumes; background
kills do not consume automatic reload attempts. Recovery uses the state the application already
persists; it does not promise recovery of unsaved text or resend an uncertain
write. [Finite native HTTP requests](../../src-desktop/src/lib.rs) hold a
[UIKit background assertion](../../src-desktop/src/ios_background_task.rs) until
completion or expiration, so an in-flight send can use the OS's discretionary
grace when the app leaves the foreground. UIKit can refuse or expire that
assertion; it does not establish background execution, provider acceptance or
completion after suspension. Streams do not hold an indefinite assertion.
Physical-device background-send, expiration and memory-pressure checks are
required independently of compilation and state-lifetime unit tests.

SDK stream backoff waits coalesce browser resume signals and spread early
reconnects by 100–999 ms, bounded by their existing retry deadline. Explicit
retry and cancellation remain immediate. Android metering, browser data-saving,
and iOS constrained or expensive path signals lengthen optional inbox polling.
The [iOS path observer](../../src-desktop/src/ios_network_path.rs) uses
Network.framework to report Low Data Mode and path cost through the
[shared polling policy](../../src-ui/src/platform/networkCost.ts), and retires
pooled native HTTP connections on path changes. Resume and the first observation
also retire old connections at checkout, without interrupting in-flight work.
After resume, cost and identity freshness depend on the next Network.framework
callback; foreground cost refresh returns the last observed snapshot. This
accepted gap affects optional polling cadence. It does not wait for connectivity
or activate cellular/on-demand VPN connections; HTTP still uses ureq and rustls.
See the [verification limits and physical checks](native-shell-verification.md#ios-network-path-observation).
The desktop-only notification feed pauses while the document is hidden and
polls once on return. Its constrained-network interval is 60 seconds, inside
the existing 90-second host lease; the native desktop consumer still owns
background delivery.

Stable RC/final release builds exclude WebView inspection by default; Nightly
opts into the diagnostic feature. See [inspection by
channel](native-shell-verification.md#webview-inspection-by-build-channel).
Feature selection is separate from installed inspector verification.

## Connection setup

Mobile artifacts contain no default Station backend address. Dev, Nightly
and Stable builds use runtime pairing or an explicitly configured saved
connection. CI does not need access to a personal Station or tailnet to build
the app, and a release variable must not supply a backend address.

The removed `STATION_MOBILE_DEFAULT_ENDPOINT` build setting and
`mobile_endpoint` workflow input are no longer supported. Existing installed
apps and retained artifacts keep their original bytes; this change applies
when a new app is built and installed. Saved runtime connections remain local
to the device.

## Native app update feed

**TestFlight/App Store is the authoritative iOS update path.** Stable and
Nightly TestFlight builds do not require a custom update feed; without its
configuration the launch component sends no feed request. This does not prevent
signing or upload. The
selected Station's Core update endpoint is intentionally not evidence for an
installed Play/TestFlight binary.

A custom feed is optional informational metadata. If none of
`VITE_NATIVE_APP_UPDATE_FEED_URL`, `VITE_NATIVE_APP_UPDATE_PROVIDER_ORIGIN`,
`NATIVE_APP_UPDATE_ACTION_URL`, `NATIVE_APP_UPDATE_ACTION_KIND`, or
`NATIVE_APP_UPDATE_ACTION_ORIGINS` is configured, the TestFlight receipt
records `TestFlight/App Store` as the update authority and `customFeed: null`.
If any one is configured, every one is required and the complete HTTPS,
provider-origin, immutable channel/version, action-kind, and action-origin
allowlist contract fails closed before signing. Do not substitute placeholders
or a desktop/Android artifact action for an iOS store build. An iOS custom
action must be a `store-page` URL on `https://apps.apple.com`, and that origin
must appear in the explicit action allowlist.

When present, the feed is provider-hosted JSON with `channel`, `version` and
`releaseUrl` fields. The [launch check](../../src-ui/src/components/CoreUpdateLaunchCheck.tsx)
loads the [feed reader](../../src-ui/src/lib/nativeUpdateFeed.ts) only on mobile
with a configured feed. The reader pins the request and response to the
configured provider origin and checks the
channel and version. It requires an HTTPS release URL but does not require that
link to use the feed's origin or apply the publisher's action-origin allowlist.
The `testflight-update-authority.json` provider
receipt records the optional feed metadata separately from the store update
authority.

When an optional custom feed is deliberately published, the protected publish
environment also requires `NATIVE_APP_UPDATE_PUBLISH_TOKEN`. Station supports
an HTTPS provider that atomically replaces the exact feed resource with
conditional `PUT` (`If-Match`/`If-None-Match`). After the GitHub draft is
published, the workflow uploads the generated bytes and fetches the endpoint
back byte-for-byte. Missing credentials, missing ETags, publication failures,
redirects, or a mismatched response fail that configured feed publication.
The action URL must lead to the intended installation/download destination.
`NATIVE_APP_UPDATE_ACTION_KIND` must be `artifact` or `store-page`. The
[publisher](../../scripts/native-update-feed.mjs) checks HTTP success and the
declared content type or attachment disposition before mutating the feed; it
does not inspect package bytes or prove that the HTML page offers installation.
Its action GET follows redirects, then checks the final URL against
`NATIVE_APP_UPDATE_ACTION_ORIGINS`, the comma-separated HTTPS origin allowlist.
It does not validate every intermediate redirect hop. Feed GET/PUT/DELETE
requests themselves refuse redirects.
If post-PUT verification fails, the publisher attempts conditional restoration
and verifies the retained prior bytes (or prior absence). An unresolved write,
missing usable ETag, or failed restore
is ambiguous: the release stays public and the job exits loudly for manual
provider recovery instead of claiming either feed state.

The [workflow wrapper](../../scripts/publish-mobile-feed-transaction.sh) verifies
whether GitHub publication committed. On a non-ambiguous feed failure it tries
to return the release to draft and verifies that state; an ambiguous feed or
publication result, or an interrupt, requires manual recovery. Feed publication
and GitHub visibility are separate provider operations, not one transaction.
Re-drafting does not undo container aliases promoted by an earlier workflow step.

## Pre-release CI verification (unsigned, debug-only — not this doc's flow)

`.github/workflows/build-android.yml` and `.github/workflows/build-ios.yml`
build unsigned debug/simulator artifacts to catch a Rust/Gradle/Xcode-breaking
change before it reaches a real release tag — they carry no store-upload step
and no signing secret, and are unrelated to everything else in this doc.
Android also runs on affected `main` pushes and `workflow_dispatch`. iOS runs
through the reviewed base-controlled `pull_request_target` topology, through
`merge_group`, through `main` pushes, and through `workflow_dispatch`.
Every pull request and queued merge candidate emits the stable
`build-ios-verification` check so the main ruleset can require it. A reviewed
hosted-Linux classifier runs the macOS 26 job before landing only when the
pull-request or merge-group diff changes native inputs: `src-desktop/`, Rust
and Cargo files, dependency manifests, the runtime smoke, the workflow,
`vite.config.ts` and every executed file named for iOS or the native client,
and the native-shell slice of `src-ui/` (`src/platform/`, `public/`, and the
boot entry). Everything else the app can contain or be built with is built
after it lands: every source root the UI bundle imports (`src-ui/`,
`src-shared/`, and the workspace packages it reaches) and the generic
tooling the job runs. Two of those files sit on the native path and still
build only after landing: `scripts/vite-ui-assets.ts` (its native
`precompress: false` branch) and `scripts/lib/desktop-build-manifest.mjs`
(imported by the native manifest writers). `scripts/classify-ci-change.mjs` owns both lists, and
its test derives them from the job's commands and the UI's imports; files
read only at run time are not derived. A `main` push builds when its range
has a post-merge change and no native input, since the merge queue
fast-forwards `main` to the candidate it already built whenever a native
input was present. Post-merge builds coalesce to one running and one
pending, and a red one opens a `main-health.yml` tracker. A commit pushed to
`main` without the merge queue is the gap: if it has a native input, no
build covers it until someone dispatches the workflow on `main`.
Test-only `__tests__/`, `*.test.*` and `*.spec.*` TypeScript files under
`src-ui/` and `src-shared/`, and a package's top-level `src/__tests__/`,
never count: the app's builds never compile them. Unrelated candidates, drafts and the automation
release PR receive a successful skipped job without consuming macOS capacity;
the merge group still builds a relevant candidate. The cancellation group
supersedes stale runs for the same candidate.

The iOS job stages the source and timestamp before initialization. Tauri
then runs the full native client build once, including Connect, SDK, Vite
and the bundle budget. The simulator job hashes the fresh UI files and
provenance into an asset name. Before starting that same app it checks the
executable for the matching Tauri asset key and the generated JavaScript
and CSS names, and compares the packaged provenance bytes. This checks
the simulator package. TestFlight and release Android also build the client
inside Tauri and retain their own signed archive provenance checks.

The required `build-ios-verification` check runs on Linux and follows the
Mac build. On a pull request it skips when the build skips. Otherwise, a
pull request gets a single attempt. For a merge group it reports the
result of up to three requests for a GitHub-hosted Mac in the same run.
Before another request, a Linux job checks that GitHub cancelled the previous
job, assigned no runner and recorded no steps. The build must also have left
no start marker. Cancelling the run stops further requests. The first build
that starts decides the result, including a failure or timeout. If all three
requests miss, or the evidence is incomplete, the required check fails.
The other checks keep their results throughout these requests. The queue
verdict also runs for an excluded change and checks that the classifier
succeeded and all three attempts skipped. On main, only a successful Mac
build and verdict from the same attempt can clear an iOS health issue.

In older runs where the required job itself requested the Mac, a different
recovery path applies. When GitHub drops a candidate for lack of a runner,
[landing automation](development.md#landing-a-pull-request) can requeue the
unchanged, human-enqueued PR head up to twice. It also does so while a required
summary check doesn't exist yet, because GitHub creates that only after the tests
it waits for. The new merge group still needs every required check, a passing
`build-ios-verification` included. A build or test failure leaves the
PR dequeued with its diagnostic report. App-armed (`station-autoland`) PRs
receive no automatic iOS retries. Make the PR a draft to stop a retry, also
while one is waiting. Another candidate's classifier can delay the retry by 90
seconds. If its iOS build is active, or classification stays unresolved, the
report on the PR says the retry is waiting. Each later departure from the queue
checks everything again, once and without a delay of its own, and requeues, keeps
waiting, or gives up. It gives up
two hours after the removal with one line on the PR, which appears at the next
departure. It also stops if anyone changes auto-merge or the PR's place in the
queue.

To pause every automatic iOS requeue, set the repository variable
`STATION_RETRY_PAUSED` to any value, and delete it to resume. A paused retry
keeps waiting within its two hours and uses no attempt. A job that has already
started keeps the value it started with.

The macOS job builds an unsigned iOS 26.5 simulator app, installs it on an
iPhone 17 Pro simulator, and uses native XCUITest against the packaged
WKWebView accessibility tree. A clean install must leave the startup surface
and expose the welcome's first card, **Scan the code on your computer with
your phone’s Camera app**, within the existing 90-second startup budget, while
protected workspace navigation is absent. The smoke checks that the inline
**Enter a pairing code** card follows it with the real **Pairing code** and
**Station address** fields, and that focusing the address keeps them and the
steps inside the viewport at the same scale. It then scrolls to the quieter
routes and checks that **Scan a QR code** (Station's own scanner) and **Find
nearby Stations** are hittable, at least 44 points tall and inside the
viewport, then follows **More ways to connect → Manage Stations → Connect a
Station**. The existing address/title horizontal containment and focus-scale
checks remain.
It submits no pairing request and does not prove camera capture, host approval,
credential persistence or physical-device behavior. Notification-sheet discovery
and dismissal share a two-second budget; the test reactivates Station only after a sheet was actually dismissed.
The same bounded post-welcome and post-tap checks handle late sheets. A later
activation failure does not qualify for the initial-launch-only retry policy.
Screenshot capture is registered before launch and runs before app termination.
The lane always
retains its screenshot, Station/unified logs, process snapshot, Xcode result
bundle, and machine-readable receipt bound to the tested pull-request head,
merge-group head, or push SHA. No Apple signing identity or developer account
is used.
`build-android.yml`'s successful main completion also triggers
`.github/workflows/android-test.yml` (`workflow_run`), which downloads its
artifact by the name `station-android-debug` — keep both names in sync if
either changes.

## Local iOS archive preparation

Before an operator creates a local App Store archive, run the read-only
preflight with the explicit release tag, supplied profile path, Apple team ID,
and expected public signing-identity label:

```sh
node scripts/ios-local-release-preflight.mjs --profile /absolute/path/to/station.mobileprovision \
  --tag vX.Y.Z \
  --team TEAMID \
  --identity 'Apple Distribution: Organization (TEAMID)'
```

It reuses the tagged marketing/build identity and validates the profile’s App
Store class, expiry, team, and application identifier. It only asks Keychain
for public signing-identity metadata; it does not import/export keys, sign,
log in to Apple services, or upload anything. A nonzero result names every
local blocker and is not a claim that TestFlight or App Store Connect is ready.

`ready: true` is local preflight evidence, not a complete archive recipe.
Channel delivery also needs the matching identity overlay, regenerated icon
catalog, native build provenance, privacy resources, signing configuration,
and (when push is enabled) the Live Activity and Notification Service extensions
and their separate profiles. The owning
sequence is [testflight-delivery.yml](../../.github/workflows/testflight-delivery.yml);
a bare `tauri ios init` plus `ios build` does not reproduce it.

Nightly and Release share the signing job on GitHub's `xcode-27` runner,
with Xcode 27.1 selected explicitly. The job requires iOS SDK 27 or later
before building and checks the exported app's `DTSDKName` before staging
the IPA. Apple announced this minimum for App Store Connect uploads
starting in April 2027.
The separate TestFlight upload job, for Stable and Nightly, runs on hosted
Linux: it sends the audited IPA retained by the build job through Apple's web
API and gets no signing material. When it fails, the run's summary says whether
the build reached TestFlight. Its steps also run on macOS, so its `runs-on` line
is all that has to change to go back to `xcode-27`.
The Rust setup includes `llvm-tools`: the pinned `swift-rs` uses its
`llvm-objcopy` to export Swift `@_cdecl` bridges on Xcode 27. Without it,
Tauri and plugin entry points can remain undefined at link time.

For a separately authorized local archive, preserve that channel's preparation
and validate the exported bytes. The profile checker accepts `--station`, not
`--profile`. From the repository root after unpacking the IPA into an owned
scratch directory, use:

```sh
node scripts/check-ios-store-profile.mjs --station /absolute/scratch/Payload/Station.app/embedded.mobileprovision --label exported-IPA-profile
node scripts/check-mobile-package.mjs ios --root /absolute/scratch/Payload
```

Add expected team/bundle/profile constraints from the selected channel. A profile
class check alone does not establish the full signed-app/extension contract.
Stable and Nightly have source-configured delivery routes; their actual protected
profiles, app records and provider acceptance must still be established.

## Channel app icon on iOS

`bundle.icon` in the channel overlay (`scripts/ios-testflight-channel.mjs`)
only feeds desktop bundling. The iOS icon is the asset catalog
`src-desktop/gen/apple/Assets.xcassets/AppIcon.appiconset`, and
`tauri ios init` regenerates that catalog from Tauri's template with Tauri's
own default PNGs — the yellow/cyan Tauri logo — whenever `gen/apple` is
absent, which `testflight-delivery.yml` guarantees by deleting it before both
inits (#1776 shipped exactly that icon to Nightly testers).

The delivery workflow therefore runs
`node scripts/ios-channel-icons.mjs apply <channel>` immediately after each
`tauri ios init`, copying the channel's committed set — for example
`src-desktop/icons/nightly/ios/`, named by `iosIconSet` in the channel
identity table in `scripts/ios-testflight-channel.mjs` and by `iosIconSource`
in `config/channel-platform-matrix.json` — over the catalog. It fails closed when
the set lacks a file the catalog's `Contents.json` references or its bytes differ
from `assets/brand/station-icon-manifest.json`. A valid set may be applied again
when init preserves an existing catalog. After the build,
`node scripts/ios-channel-icons.mjs verify <channel> --app <Payload/*.app> --receipt provider-receipts/channel-icon-receipt.json`
compares the generated input catalog to the set byte for byte and the loose
`AppIcon60x60@2x.png` inside the `.app` to the set pixel for pixel (Xcode
re-encodes it as CgBI, so it is reverted with `pngcrush` and decoded with
`sips` first). The receipt's `catalogMatchesChannelSet`,
`shippedIconPixelsMatchChannelSet`, and `iconSetSha256` are the outcome of
those comparisons; the upload job refuses a staged receipt without them. The
overlay step seeds that receipt with `channel`, `sourceSha`,
`desktopBundleIcon`, and `desktopBundleIconSha256`: the desktop master
`bundle.icon` named, which never reaches the IPA. The shipped icon's digest is
`shippedIconSha256`. The workflow also checks that `Assets.car` exists; it
does not compare every compiled catalog rendition to its source pixels.

The sets are generated, not hand-edited: `node scripts/generate-app-icons.mjs`
emits them from each channel's opaque square master (iOS rejects alpha; the
committed `gen/apple` catalog is the stable set). The Dev set is for local
simulator builds and does not enable store delivery. The common
`write-ios-build-manifest.mjs --config <overlay>` step selects the set from
the active Tauri configuration and restores it after init for every maintained
build route. Without an overlay it selects the base Stable identity. Tauri may
preserve a `project.yml` from another channel, so staging does not use its
identifier. CI and release simulator packaging verify the shipped icon against
their selected channel; local development completion verifies the Dev icon.
These comparisons cover the source catalog and the loose
iPhone @2x icon, not every rendition in `Assets.car` or the installed home-screen
appearance. See `src-desktop/icons/README.md`.

## Runtime privacy permissions

The signed mobile clients declare only the capabilities Station can explain to
an operator. `npm run mobile:permissions:gate` is part of static verification
and rejects both unreviewed additions and weakened rationale text. When Gradle
merged manifests exist, the gate audits those too. A release/package lane must
set `STATION_REQUIRE_PACKAGED_PERMISSION_AUDIT=1` and point
`STATION_ANDROID_PACKAGE_MANIFEST` at the manifest extracted from the signed
APK/AAB; absence then fails loudly rather than treating source declarations as
package evidence.

| Capability | Platform declarations | When Station uses it |
| --- | --- | --- |
| Network access | Android `INTERNET`; iOS local-network rationale | Connect to the selected Station host, including a LAN or tailnet address. |
| Network state | Android `ACCESS_NETWORK_STATE` | Observe the default network and metered status so native transport and polling can react to connection changes. Required in source, merged, and packaged manifests. |
| Nearby discovery | Android `ACCESS_LOCAL_NETWORK`, contributed by the `station-discovery` library manifest | Browse nearby Stations. Android 17 requires runtime permission admission before browsing; see [Nearby Station discovery](native-shell-verification.md#nearby-station-discovery) for the separate permission and scan lifetimes. |
| Camera | Android `CAMERA` plus optional camera hardware; iOS camera rationale | Scan a pairing QR code. |
| Microphone | Android `RECORD_AUDIO`/`MODIFY_AUDIO_SETTINGS` plus optional microphone hardware; iOS microphone rationale | Voice conversations with an agent. |
| Notifications | Android `POST_NOTIFICATIONS` | Show requested Station attention on supported Android releases. |
| Shared images | Android MainActivity `image/*` `SEND`/`SEND_MULTIPLE` intent filter; no permission | Receive images shared from another app into a conversation or a new chat. |

Android keyboard image insertion uses Wry's `WRY_RUSTWEBVIEW_CLASS_EXTENSION`
in `src-desktop/.cargo/config.toml`, not a hand edit to generated Kotlin.
`KeyboardImageIntake` wraps the Chromium input connection on API 25+ and
advertises PNG, JPEG, GIF and WebP for multiline editors. It requests a
keyboard URI grant when supplied and releases it after the bounded native
read, detach, or a 30-second deadline from grant creation (including capture
and queue delays). WebView state is checked on the UI thread after the IME
handoff. The
selection-menu callback offers **Paste** only for an image-capable focused
composer, and reuses Chromium's existing Paste item when present;
ordinary text paste keeps Chromium's callback. Each prepare removes Station's
item when the clipboard changes or Chromium supplies Paste. Station handles its
own item directly; native Paste detection uses IDs/resource names, not translated
menu labels. A receive-content listener alone
is insufficient to ensure Chromium's own input connection and selection menu
reach the app, so both entry points are explicitly wrapped.

The media-intake plugin applies the same external-provider URI admission,
image sniffing and count/byte limits as shared images. Its WebView bridge
captures the focused composer before reading and dispatches files to that
composer's existing paste handler. Blur, removal, disabling, navigation or a
changed reply identity drops the pending delivery. Query and hash changes alone
do not retarget a composer. The bridge runs only on the packaged app origin,
`http://tauri.localhost`; remote pages cannot capture or receive images.
The development server origin (`http://127.0.0.1:5173`) is deliberately outside
this gate, so keyboard/menu image insertion is unavailable in devUrl sessions.
Use a packaged-asset debug build for this acceptance sequence.
WebView attachment rebinds the process-lived plugin after activity recreation. A field without attachment
support does not accept the native payload. These paths do not submit a message.

Physical acceptance remains separate from JVM and DOM checks. On a connected
Android phone, build this checkout with `npm run build:android:arm64`, install
its debug APK with `adb install -r <apk>`, and record the APK hash, app identifier,
Android/WebView/Gboard versions and source SHA. In both a new-chat draft and an
existing reply, focus the composer and insert an image from Gboard's clipboard
and sticker picker. Confirm one attachment preview, no unsupported-paste toast,
and no automatic send; send it and confirm the intended conversation receives
it. Copy an image from another app and exercise long-press **Paste**, then test
ordinary text Paste. During a slow read, switch conversations or blur the field
and confirm no image attaches to the destination. Repeat with unsupported and
over-limit images, permission denial, and foreground/background transitions.
An APK build or a synthetic DOM paste does not establish these device outcomes.

The Android activity uses the maintained Android platform contract
`windowSoftInputMode="adjustResize"`.
That lets the native WebView resize for the software keyboard; the shared
Visual Viewport contract in `responsive-ui.md` then keeps Station's web
surfaces within that native resized region. Do not add a route-specific
keyboard-offset implementation or a permission without updating this table,
the reviewed platform rationale, and the audit test in the same change.

### Native credential and background-delivery boundaries

Android and iOS use `tauri-plugin-keyring-store` 0.2.0 only from Rust. The
WebView has no plugin permission or guest binding. Pairing exchange captures
the bearer into an opaque one-use handle, the host writes it before confirming
the profile, and every later authenticated request is a bounded host command.
Android Keystore protects the encrypted preference value and Station excludes
all app data from cloud backup and device transfer. iOS protected-keychain
writes use `AfterFirstUnlockThisDeviceOnly`; changing that policy is a security
ratchet change, not a compatibility fallback.

The plugin and Android backend are young dependencies and receive extra local
scrutiny. Station pins an auditable source patch of
`android-native-keyring-store` 1.0.0 under `patches/`: Android's
`SharedPreferences.Editor.commit()` can return `false` without throwing, and
the published crate discarded that result. The patch converts `false` into a
platform error, so pairing cannot acknowledge `KeyringWritten` unless Android
confirmed the synchronous durable commit. Remove the patch only after a
reviewed upstream release carries the same fail-loud contract; a read-after-
write probe is not equivalent durability evidence.

Closed-app delivery now has a native agent-activity implementation. Android
builds with a complete Firebase identity advertise `remote-push: enabled`;
iOS builds with the Live Activity half can advertise it too. Missing build
configuration remains unsupported. The report means registration is available,
not that a person opted in or a provider delivered a message. The public Settings
control and host publisher are the owning callers; see
[`remote_push_capability`](../../src-desktop/src/lib.rs) and
[`agent-activity-publisher.ts`](../../src-server/services/notifications/agent-activity-publisher.ts).
A local notification alone still cannot establish terminated-app
provider delivery; retain exact build, permission, registration and device proof.

The historical archive#2013 keyboard dependency search was repeated against crates.io, npm, the
official Tauri plugin workspace, and GitHub on 2026-08-09. At that time, it found no maintained Tauri
2 Android+iOS software-keyboard avoidance plugin; the similarly named
npm packages were absent, and repository search returned no viable plugin.
Station therefore keeps the supported OS/WebView contract above rather than a
fake adapter: Android `adjustResize`, iOS/WKWebView layout behavior, and the
shared Visual Viewport surface contract. A future dependency must demonstrate
active Tauri 2 Android+iOS maintenance before replacing that boundary.

## Secrets checklist

Apple signing and delivery inputs belong to the selected channel environment:
`native-release` for Stable RC/final and `ios-nightly` for Nightly.
Read the environment declarations and current GitHub protection settings;
this guide does not prove that reviewers, profiles or credentials are provisioned.
Google's keyless upload and Secret Manager path is separate, as described below.

| Secret | Platform | Used for | Workflow role |
| --- | --- | --- | --- |
| `APPLE_IOS_DISTRIBUTION_CERTIFICATE_BASE64`, `APPLE_IOS_DISTRIBUTION_CERTIFICATE_PASSWORD`, `APPLE_DEVELOPMENT_TEAM`, `APPLE_IOS_SIGNING_IDENTITY`, `APPLE_PROVISIONING_PROFILE_BASE64` | iOS | Code-signs the release IPA | Required by the iOS build/sign job — see native-releases.md |
| `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID`, `APPLE_API_PRIVATE_KEY` | iOS | Authenticates App Store Connect preflight, TestFlight upload, and processed-build receipt | Required; absence fails the Stable iOS release job before signing work |
| `APPLE_AGENT_ACTIVITY_PROVISIONING_PROFILE_BASE64` (push-enabled channel environments) | iOS | Signs the Live Activity widget extension | Required by push-enabled TestFlight builds; see [Live Activity in Stable and Nightly](#live-activity-in-stable-and-nightly) |
| `APPLE_NOTIFICATION_SERVICE_PROVISIONING_PROFILE_BASE64` (push-enabled channel environments) | iOS | Signs the Notification Service extension | Required separately from the app and Live Activity profiles |

Google Play authentication deliberately has no secret row. GitHub's OIDC token
is exchanged through Google Workload Identity Federation for a short-lived
credential file. Repository variables `GCP_PLAY_WORKLOAD_IDENTITY_PROVIDER`
and `GCP_PLAY_SERVICE_ACCOUNT` identify that trust configuration; neither is a
credential. Android upload-signing material also stays out of GitHub:
`station-android-upload-keystore-base64` and
`station-android-upload-keystore-password` live in Google Secret Manager and
are fetched through the same short-lived identity. `ANDROID_UPLOAD_KEY_ALIAS`
is a secret-free repository variable.

**A deliberate deviation from a common convention worth flagging:** the
TestFlight upload step does *not* use a separate `APPLE_TEAM_ID` secret. The
`apple-actions/upload-testflight-build` action's App Store Connect API-key
upload path only takes an issuer ID, key ID, and private key — no team ID
input — and the repo's existing iOS *build* job already carries
`APPLE_DEVELOPMENT_TEAM` for code signing. Adding a second, differently-named
team secret purely for the upload step would be redundant with no consumer.

Code signing itself (the certificate + provisioning profile pair) is not
something the App Store Connect API key replaces — Apple has no API-driven
path around it for a native binary. The API key *is* used, per the task's
preference, for the one place Tauri's own docs document an API-key path:
uploading the already-signed IPA (`altool`/App Store Connect API, which is
what `apple-actions/upload-testflight-build`'s default `appstore-api` backend
uses under the hood).

`APPLE_PROVISIONING_PROFILE_BASE64` must encode an **App Store distribution**
provisioning profile. The release job rejects the secret before building, and
then independently decodes `Payload/*.app/embedded.mobileprovision` from the
exported IPA with `security cms -D -i`. It rejects profiles with
`ProvisionedDevices` (ad-hoc/development), `get-task-allow` enabled
(development), or `ProvisionsAllDevices` enabled (enterprise). The second
check deliberately derives the effective distribution method from the IPA;
the Tauri export flag is not treated as evidence.

### iOS minimum version

The iOS app requires iOS 16.4 (`src-desktop/tauri.ios.conf.json`, and
`IPHONEOS_DEPLOYMENT_TARGET` in `src-desktop/gen/apple`). WebKit gained regex
lookbehind in 16.4, and the UI and its bundled dependencies use it; on an
earlier version each one throws when its module loads, so whole screens, not
just chat Markdown and diffs, fail (#3399). Lower the floor only
after removing every lookbehind from the built UI bundle, dependencies
included.

### iOS device distribution policy

Internal ad-hoc IPA distribution is intentionally retired from this release
workflow. The only iOS IPA attached to a release is an App Store export, for
TestFlight/App Store Connect; it is not internally installable on registered
devices. If internal device distribution becomes a product requirement again,
add a separately signed ad-hoc export and publish it as a distinct asset. Do
not replace the App Store export with it.

### Live Activity in Stable and Nightly

Nightly TestFlight builds declare both the Live Activity widget and
Notification Service extension. Stable can build the same pair, but defaults
to neither: the owner must set the **environment** variable
`STATION_IOS_STABLE_PUSH_ENABLED=true` in `native-release`. Empty or `false`
keeps Stable off; any other value fails Stable configuration. Nightly
ignores this switch. The reviewed identities and enablement resolver are in
[`ios-testflight-channel.mjs`](../../scripts/ios-testflight-channel.mjs).
Both extensions, the native plugin, signing and IPA audits follow that single
resolved answer. Missing profiles fail an enabled build; they never silently
disable push. This is build configuration, not provider or device-delivery proof.

This uses the existing iOS 18+ registration path, which currently requires
Live Activities to be supported and enabled before registering even for alerts
(`src-ui/src/platform/native/agentActivity.ts`). Enabling Stable does not add
push to iOS 16/17 or an alert-only opt-in with Live Activities disabled.

The exclusion originated in [#2664](https://github.com/kontourai/station/pull/2664)
(commit `923c4a4d7f0`, #2513): its delivery scope was Beta/Nightly, with
negative Stable package checks. Its owner report says Push/Broadcast had been
enabled for all three app IDs, but only Beta/Nightly profiles were prepared.
[#2740](https://github.com/kontourai/station/pull/2740) added the Notification
Service extension on those same channels. That history supports staged release
and signing preparation, not a separate Stable runtime incompatibility. Those
historical owner reports do not establish current Apple configuration.
Physical delivery remains tracked by [#2808](https://github.com/kontourai/station/issues/2808).

The [TestFlight workflow](../../.github/workflows/testflight-delivery.yml):

- Sets `STATION_IOS_LIVE_ACTIVITY=1` for the app's Swift Live Activity plugin.
- Adds `StationAgentActivity` and `StationNotificationService` to the generated
  Xcode project with `ensure-ios-agent-activity-extension.mjs --notification-service`
  after the final Tauri initialization.
- Calls `ios-store-signing-config.mjs agent-activity` with the app profile,
  widget profile, and `--notification-service-profile`, then regenerates the
  Xcode project. All three profiles must use the imported distribution
  certificate and their exact channel-owned bundle IDs.

The IPA is expected to contain these two extensions:

| Extension | Bundle ID | Purpose |
| --- | --- | --- |
| `StationAgentActivity.appex` | `<app id>.AgentActivity` | Live Activity presentation |
| `StationNotificationService.appex` | `<app id>.NotificationService` | Open and verify a sealed alert before replacing its fixed notification text |

The Notification Service keeps the original fixed text when opening or
verification fails, or its delivery budget expires. Its
[Swift entry point](../../src-desktop/ios/StationNotificationService/NotificationService.swift)
delegates to the shared delivery owner. That fallback is separate from whether
APNs delivered the push; an extension's presence is not remote-delivery proof.

The app's exported entitlements include production push and two keychain
groups, in order: its default group, then `<team>.<app id>.agentactivity`.
Both extensions share only that second group and do not receive the app's push
entitlement. In these builds each binary's exported entitlements are a closed
set: its application and team identifiers, its keychain groups,
`get-task-allow` set to false and, optionally, TestFlight's
`beta-reports-active`, plus push for the app. Any other key fails the
[check](../../scripts/ios-exported-entitlements.mjs). A Stable build with its
push switch off still uses the older open check for the app. The workflow audits the expected extension set, bundle IDs and
versions, profile UUIDs, and exported entitlements. It also checks the app's
Swift `AgentActivityPlugin` class with `otool -oV`; the stripped init symbol
cannot establish that the plugin shipped.

For these channels the app's generated `Info.plist` receives
`StationApsEnvironment=production` and `NSSupportsLiveActivities=true`.
The workflow preserves and restores the committed plist before applying these
channel-only additions. It leaves `NSSupportsLiveActivitiesFrequentUpdates`
unset: routine Live Activity updates use priority 5, while start/end/alerting
updates use priority 10. When the Stable switch is off, its package must not
contain either extension, the plugin class, or the Live Activity plist declaration. The ordinary
committed development project does not include these generated extensions.

The widget has no separate privacy manifest; its current shared sources use
Keychain, CryptoKit, ActivityKit and WidgetKit. Revisit required-reason API and
privacy declarations whenever those sources change. This build description is
not a legal review or physical privacy verification.

The workflow refuses `IOS_MOBILE_PROVISION` and `IOS_CERTIFICATE`: it owns the
manual signing/export configuration instead. Its temporary export options
name the app and both extensions. The exported IPA audit checks each embedded
profile UUID against the imported profile, so preparing export options alone
cannot count as successful signing.

Each current push-enabled environment (`ios-nightly` and opted-in
`native-release`) requires three provisioning-profile secrets. `<app id>` is
`io.kontourai.station` for Stable and `io.kontourai.station.nightly` for Nightly:

| Secret | Profile |
| --- | --- |
| `APPLE_PROVISIONING_PROFILE_BASE64` | App Store profile for `<app id>`, with production push enabled |
| `APPLE_AGENT_ACTIVITY_PROVISIONING_PROFILE_BASE64` | App Store profile for `<app id>.AgentActivity` |
| `APPLE_NOTIFICATION_SERVICE_PROVISIONING_PROFILE_BASE64` | App Store profile for `<app id>.NotificationService` |

When the distribution certificate changes, renew all three profiles for each
channel. Also renew an expired profile or one whose App ID changed. Inspect
an owner-held profile before replacing its corresponding secret:

```sh
node scripts/check-ios-store-profile.mjs --station /owner-only/profile.mobileprovision \
  --expected-team '<team id>' --expected-bundle-id '<exact app or extension bundle id>' \
  --expected-certificate-sha1 '<distribution certificate SHA-1>'
```

For the app profile, also supply `--expected-aps-environment production`.
Use the UUID and certificate from the actual profile and signing identity;
do not infer them from a filename. The next build rechecks these inputs and
the exported bytes. Current secret provisioning and provider acceptance must
still be established by the operator.

### Stable push owner checklist

Stable enablement is premature until the owner completes these steps. The
repository change does not modify Apple accounts, profiles, secrets or published
builds.

1. Inspect the existing `io.kontourai.station` App ID. Confirm Push Notifications
   and Broadcast are enabled and the APNs key can send production alerts and
   Live Activity traffic for it. Preserve the existing app ID and app record.
2. Register or confirm extension IDs `io.kontourai.station.AgentActivity` and
   `io.kontourai.station.NotificationService`. Prepare the app's default
   keychain group plus `<team>.io.kontourai.station.agentactivity`; each
   extension shares only the latter. The app alone carries production push.
3. Prepare three App Store distribution profiles bound to the same team and
   imported distribution certificate. Validate each with the profile command
   above and its exact bundle ID; require production APS on the app profile.
   In protected `native-release`, provision `APPLE_PROVISIONING_PROFILE_BASE64`,
   `APPLE_AGENT_ACTIVITY_PROVISIONING_PROFILE_BASE64`, and
   `APPLE_NOTIFICATION_SERVICE_PROVISIONING_PROFILE_BASE64`. Retain the existing
   certificate and App Store Connect authorization requirements.
4. Confirm the deployed gateway matches the source allowlist, holds usable APNs
   credentials and channel-auth material, and accepts Stable production requests.
   The server contract (`packages/contracts/src/native-push.ts`) and gateway
   (`deploy/push-gateway/wrangler.jsonc`) already allow `io.kontourai.station`.
   Server alert integration tests traverse the delivery router and real gateway
   to a fake Apple endpoint on the Stable app topic; Live Activity publisher
   tests also use Stable. These establish source behavior, not a live APNs receipt.
5. Set `STATION_IOS_STABLE_PUSH_ENABLED=true` as an environment variable in
   `native-release` only when signing/provider preparation is complete. For a
   separately authorized Stable build, inspect the signed IPA audits: exact two
   extensions and versions, all three imported/embedded profile UUIDs, production
   APS and ordered keychain groups, Live Activity plist and compiled plugin class.
   Store processing and any upload require their own authorization.
6. On a physical device running that exact Stable build, pair at runtime, opt in
   through Settings and verify token registration. Exercise closed-app completion
   and input-needed alerts, decrypted title/body, fixed-text fallback with a
   missing key, Live Activity start/update/end, and token rotation. Keep provider
   acceptance, device behavior and battery/data/latency measurements separate.
   Clear the switch or set it to `false` to exclude push from a future build;
   this does not alter an already installed binary.

For unsigned compile evidence without signing or publishing, dispatch
`build-ios.yml` on the exact branch with `push_extensions=true`. This diagnostic
input adds both Stable extensions and the native plugin, checks their packaged
presence, then runs the existing simulator startup smoke. The default build
retains its ordinary extension-free path. A green simulator run cannot qualify
production signing, App Store processing or physical push delivery.

## Getting each new credential

### Google Play through keyless GitHub OIDC

1. In a dedicated Google Cloud project, enable
   `androidpublisher.googleapis.com` and create a service account with no
   Google Cloud project roles.
2. Create a Workload Identity Pool/provider for
   `https://token.actions.githubusercontent.com`. Restrict its attribute
   condition to repository `kontourai/station` and only the trusted
   `nightly.yml@refs/heads/main` and `release.yml@refs/tags/v*` workflow refs.
   Scheduled and manual Nightly now run directly from `nightly.yml`; main
   qualification no longer calls Nightly. A historical admission for
   `main-qualification.yml@refs/heads/main` is not required by the current
   delivery graph. The live condition is `NOT_VERIFIED` by this source review.
3. Grant that provider's repository principal only
   `roles/iam.workloadIdentityUser` on the service account. Do not create a
   user-managed service-account key.
4. Store the base64 PKCS#12 upload keystore and its password in two dedicated
   Secret Manager secrets. Grant the service account
   `roles/secretmanager.secretAccessor` on those two resources only.
5. Set secret-free repository variables
   `GCP_PLAY_WORKLOAD_IDENTITY_PROVIDER` and `GCP_PLAY_SERVICE_ACCOUNT`.
   Set `ANDROID_UPLOAD_KEY_ALIAS` to the keystore alias.
6. In [Play Console](https://play.google.com/console/) → **Users and
   permissions** → Invite new user, invite the service account's email. Grant
   it **"Release apps to testing tracks"** for the Stable and Nightly
   apps. Do not grant production-release or account-administration permission.

The workflow pins `google-github-actions/auth` and
`google-github-actions/get-secretmanager-secrets`, requests `id-token: write`,
and passes the ephemeral credentials file to the pinned Play upload action.
The [pinned auth action](https://github.com/google-github-actions/auth/blob/9f7340860df7cdfaba9f643d21e26ff0024a5e77/action.yml)
enables post-job credential-file cleanup by default. Secret Manager values are
action outputs, passed to the signing step through environment variables; the
step writes a temporary runner keystore. Its completion alone does not prove
that all signing material has been removed from the runner.

### `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID`, `APPLE_API_PRIVATE_KEY`

1. In [App Store Connect](https://appstoreconnect.apple.com/) → **Users and
   Access** → **Integrations** → **Team Keys** → Generate
   API Key. Name it, choose an access role (App Manager is enough to upload
   builds; do not grant Admin unless something else needs it), and click
   Generate.
2. The **Issuer ID** is shown above the keys table on that same page (account-
   wide, one value for the whole team) → `APPLE_API_ISSUER_ID`.
3. The **Key ID** is the value in the Key ID column for the row you just
   created → `APPLE_API_KEY_ID`.
4. Download the private key (`AuthKey_<KEY ID>.p8`) — **this is only
   downloadable once**. Team and Individual keys are distinct options,
   not renamed versions of one another. Follow Apple's [current API-key instructions](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api). Store it somewhere durable before closing the tab; if lost,
   revoke the key and generate a new one, there is no recovery. Set
   `APPLE_API_PRIVATE_KEY` to the full contents of that `.p8` file (including
   the `-----BEGIN PRIVATE KEY-----`/`-----END PRIVATE KEY-----` lines).
5. A key's name and access level cannot be edited after creation — revoke and
   regenerate rather than trying to change scope in place.

## First-run manual steps that cannot be automated

This repository expects existing provider app records and an owned internal
tester group; it does not create them during delivery. Complete the provider's
first-app setup before an authorized upload.

- Google documents that the [Edits API](https://developers.google.com/android-publisher/edits)
  operates on an existing app with an initial Console upload. Create the
  package/listing and complete the required Console setup, then establish the
  first signed upload before expecting the automated update path to work.
- Create the matching Apple app record and internal group for each channel.
  Station preflights their exact IDs/names. Apple does expose a
  [beta-group creation API](https://developer.apple.com/documentation/appstoreconnectapi/post-v1-betagroups);
  Station's choice to require a pre-existing group is not an API limitation.

These steps are provider/account prerequisites, not a reason to infer
anti-abuse intent or claim that this review provisioned them.

## Nightly external TestFlight distribution

Ordinary Nightly publication opts into external testing after the required
upload, processing and internal-group readback succeed. Stable RC/final, staging,
and the dispatch-only internal TestFlight cohort do not opt in.

Create an external tester group for the Nightly app, invite its testers, and
set its ID as `TESTFLIGHT_EXTERNAL_GROUP_ID`, or its exact name as
`TESTFLIGHT_EXTERNAL_GROUP_NAME`, in the `ios-nightly` GitHub Environment.
Name lookup requires exactly one external group for that app; absent or
ambiguous matches warn without distributing. When both are set, the ID is
used and the name must match. The pipeline verifies that both the group and the exact uploaded
build belong to the expected app; it never selects an arbitrary latest build
or creates a group. Configure the app's beta description, feedback email,
review contact and any required reviewer access in App Store Connect first.
Apple validates these prerequisites when the build is submitted. See Apple's
[external tester instructions](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/).

The uploader's `distribute-external` command enables automatic tester
notifications and verifies the setting, submits a build that is ready for beta
submission, then adds it to the configured external group and reads membership
back. A repeat run preserves an existing pending or approved review. It only
adds access to the selected build; older builds are not expired or removed.
Apple controls review timing and approval. This is TestFlight beta review,
not submission of an App Store version for public release.

External distribution is **non-blocking**. Missing configuration, missing
review information, compliance holds, rejection or API failures produce a
workflow warning and summary without failing an otherwise successful Nightly.
The optional step has a five-minute timeout; interrupted attempts can retain
an incomplete checkpoint rather than a confirmed provider outcome.
The existing required upload and internal-group checks still fail delivery
when they fail. Inspect `testflight-external-distribution.json` in the normal
TestFlight artifact for the exact build/group, last attempted phase, observed
external state, submission state when returned, and any error. A submitted or
pending review is not approval; verified group membership is not installation.
The workflow does not wait for a review decision or automatically retry a
rejected build. After resolving a failure, inspect Apple state before rerunning;
the command reconciles current state before creating a submission.

Testers can enable **Automatic Updates** for Station Nightly in TestFlight.
That device setting is separate from the pipeline's automatic notification
setting and cannot be forced by CI. See [Apple's TestFlight instructions](https://testflight.apple.com/).

## Cutting a release and verifying store upload landed

Follow [release-rings.md](./release-rings.md#publish-a-release-candidate) to tag and
push an immutable RC at the qualified SHA, then:

1. Watch the `Release: Stage` run. The `android` and `ios-device` jobs
   use their declared environments: Android uses `native-release`; iOS uses
   the selected channel environment. Approval requirements depend on current
   GitHub environment protection; one approval is not a universal guarantee.
2. In the job logs for `android`, confirm "Upload to Play internal testing
   track" ran; its own logs report the Play Console edit ID and uploaded
   version code. A missing OIDC or signing prerequisite is a red release.
3. For `ios-device`, confirm "Upload to TestFlight" and "Record the processed
   TestFlight build receipt" both ran. Download the workflow artifact named
   `station-<channel>-ios-testflight-<bundle-version>` (for example,
   `station-nightly-ios-testflight-10542`) and require the receipt's
   candidate SHA, bundle version, processing state, delivery mode, and
   `testflight-update-authority.json` to match the release. With no custom
   feed, that authority receipt must state `TestFlight/App Store` and
   `customFeed: null`.
4. In [Play Console](https://play.google.com/console/) → your app → Testing →
   Internal testing, confirm the new version code and track state. Processing time is provider-controlled.
5. In App Store Connect → TestFlight, confirm the new build appears under
   "iOS Builds". Inspect processing state and the owned internal-group receipt;
   an upload response alone does not establish tester availability.
6. The draft assembler runs only after the required Android and selected iOS
   jobs succeed. Store credential or upload failure therefore prevents the
   draft rather than producing a release whose declared delivery cell is
   silently absent.

## Promote the accepted store builds

After RC acceptance, `Release: Publish` with `mode=promote` and the public RC
tag validates the attested `station-release-store-authority.json`. It keeps the
original Android version code and Apple build number, including RC slot N.
It does not rebuild at direct-final slot 99 or upload replacement binaries.

The protected `native-release-publish` environment needs separate
`GCP_PLAY_PROMOTION_WORKLOAD_IDENTITY_PROVIDER` /
`GCP_PLAY_PROMOTION_SERVICE_ACCOUNT` variables for main-branch
`publish-release.yml`, with the reviewed Stable production-track permission.
Keep Stage's existing tag-scoped signing/testing identity unchanged. Add the
three App Store Connect API-key secrets there as well. Variable/secret names
in source do not establish live trust configuration.

The workflow plans both providers before applying production operations. Play
binds the acknowledged AAB digest and completed source track, then promotes the
exact version code; the first production launch requires explicit
`android_rollout_fraction=1`. Later staged rollouts may increase but never
reduce an existing fraction. A completed rollout is a no-op; unrelated/newer
rollouts and country-targeted completion without a reviewed geography
disposition refuse. Planning and readback create bounded temporary Play edits
and clean them up; they are provider operations even without a track commit.

Apple requires the matching existing App Store version/listing and review
metadata with `MANUAL` release. It selects the exact uploaded build and submits
that version to App Review. Unknown or reconciled upload lineage cannot supply
same-build authority. An accepted submission is not Apple approval or public
availability; manual release after approval remains an owner operation.

Every attempted mutation is durably recorded before the request. Lost responses
retain unknown state; inspect the journal and provider readback before retry or
reconcile. GitHub visibility, container aliases, Play production and App Review
are separate effects. Re-drafting GitHub cannot undo store changes. See
[store-entry.md](store-entry.md#same-build-production-promotion) for provisioning
and [native recovery](native-releases.md#stage-inspect-publish-and-roll-back)
for retained receipt requirements.

An enabled App Store-action feed waits for authenticated readback of the exact
released version and linked RC build. Other Stable artifacts may publish while
that feed retains its older payload during review/manual-release waits. See
[the held-feed procedure](https://github.com/kontourai/station/blob/main/docs/guides/store-entry.md#app-store-review-and-a-held-update-feed)
for the explicit feed-only repair and the RC-authority scope. Store submission
acknowledgement alone never advances that feed.

## What's NOT verified by this pipeline

Per [native-releases.md](./native-releases.md#required-protected-environments-and-secrets):
The processed-build receipt establishes a provider build in `VALID` state.
For `deliveryMode: uploaded`, it records the candidate IPA/source association
with that run's upload. For `deliveryMode: reconciled`, provider bytes are not
retrievable through this API: `candidateIpaSha256` is local evidence,
`providerIpaSha256` is null and `providerSourceSha` is `NOT_VERIFIED`.
The separate internal-group receipt verifies membership; it still does not
prove that a tester installed the app, that push/background behavior worked,
or that App Store review passed. Play likewise owns track visibility and rollout.
Read exact provider/device state rather than generalizing across platforms.
