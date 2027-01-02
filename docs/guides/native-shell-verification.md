# Native shell verification

This contributor and operator guide separates source inspection, browser
results, packaged-shell behavior, and physical-device evidence for native
startup, credential and transport boundaries, request queues, relay link intake,
and desktop recovery. It is intentionally not admitted to public Pages: it names
implementation seams and verification boundaries rather than providing an
end-user recovery path. Use [Recover a desktop start](../user/native-recovery.md)
for that public path.

## WebView inspection by build channel

Tauri 2.13.1 forwards its `devtools` Cargo feature to Wry 0.58. In a release
build that makes the default WebView inspectable: Android enables WebView
remote debugging, iOS enables Safari inspection, and desktop exposes its
platform inspector. Station's default Cargo dependency no longer enables this
feature. Stable RC/final release configurations therefore exclude release
inspection; ordinary development/debug builds retain it through Tauri's debug
configuration.

Nightly configurations opt into the `native-devtools` feature explicitly,
including generated Android, desktop and iOS channel overlays. This preserves
Chrome/Safari inspection for the mobile debugging workflow. A local diagnostic release
build can also request the feature explicitly while retaining the separate
Android development identity:

```sh
npm run tauri -- android build --apk --target aarch64 --features native-devtools --config tauri.android.dev.conf.json
```

The boundary reduces unintended inspection of shipped Stable WebViews by
someone with access to the OS/browser debugging connection. It does not defend
against a hostile device owner, root access, or a separately modified build.
Cargo/config checks establish feature selection; verify actual inspector
absence on installed Stable RC/final release artifacts and availability on an
installed Nightly or debug artifact before claiming packaged-platform proof.

## Verify native Feature Previews

Start with all three switches off. Confirm that the shared Browser works,
the tray menu opens and the app requests no extra notification permissions.
Enable one preview at a time in Settings → Advanced → Feature Previews.

- **Native Project browser** — Open the same HTTPS site twice from your own
  live session. Confirm that the separate site starts at its origin and the
  shared browser never receives its cookies. Check a second Project and a
  second account. Close the window, clear local site data and reopen. On Linux,
  resize the window, then close and reopen it to check the temporary store.
  Verify that popups, downloads, cross-origin navigation and Station commands
  are blocked. Change Stations during confirmation and while the site is open.
- **Native attention badge** — On iOS with badge permission, compare the icon
  and the bell while marking an item done, undoing, changing Stations and
  disabling the preview. Verify a zero count clears the icon.
- **Linux tray actions** — Verify that left activation opens Station and that
  the tooltip tracks pending local access requests. Right-click should retain
  the service menu. Disable the preview and repeat.

To check desktop storage, set `STATION_TAURI_E2E_SITE_ORIGIN` to a disposable
HTTPS origin that serves a page at `/` without redirecting or clearing storage.
Run `npm run test:tauri-shell:build -- --lane=native-shell-previews`. The test
writes short-lived marker cookies and local storage in two isolated profiles,
then reads them back after close and cleanup. It uses synthetic account IDs.
Without the variable, the lane checks only window lifecycle and origin rules.

Record the platform, WebView version, build, identity, interaction and outcome.
The [metadata test](../../src-desktop/src/ipc_contract.rs) checks command
names and argument keys. It cannot prove device behavior.

## Build a development iOS simulator app

On an Apple Silicon Mac with Xcode and an installed simulator runtime:

```sh
npm run dependencies:ci
npm run build:ios:simulator
```

The command initializes and builds with `tauri.ios.dev.conf.json`, giving the
app the separate `io.kontourai.station.dev.instance` identifier and matching
`station-dev-instance` pairing scheme. The additional development Info.plist
retains Station's privacy descriptions and its pairing association when the
Xcode project is regenerated. The native app build owner adds the separate
`station-relay-dev-instance` association to iOS; Android does not register that
relay-secret receiver.

XcodeGen can regenerate Info.plist without URL associations while Cargo reuses
the deep-link plugin's cached build script. Station's Rust build script reads
the active Tauri deep-link channel, restores its exact pairing scheme when
missing, rejects a mismatched or ambiguous association, then adds the matching
relay scheme. The hosted stable iOS build and each TestFlight channel must
verify the generated pairing and relay associations independently.

The build embeds the simulator's application and private keychain group in
the executable's `__TEXT,__entitlements` section using simulator-only linker
settings. These iOS rights must not be put in the macOS code signature of the
simulator process. The verifier reads the actual section bytes, checks the
app identity, exact pairing and relay schemes, and simulator platform, then seals resources
with an ordinary ad-hoc signature. It refuses device or non-development
artifacts. This requires no distribution certificate and does not produce a
device, TestFlight, or App Store package. The command prints the resulting
`.app` path. Archive that app only for a workspace or service that accepts iOS
simulator artifacts; it cannot be installed on a physical iPhone or iPad.

Post-init resource staging restores the amber Dev app-icon set from the
explicit Dev build configuration, even when init preserves a Stable project
specification. The completion command checks the input catalog
and compares the packaged iPhone @2x icon pixels with that set. This does not
prove every compiled asset rendition or an installed home-screen update.

## Qualify native relay link intake

The [iOS intake implementation](../../src-desktop/src/native_relay_ios_launch.rs)
wraps public application/scene delegate callbacks before generic URL parsing;
the [host custody owner](../../src-desktop/src/native_relay_link_intake.rs)
emits public metadata and opaque handles only. An iOS source check includes
those platform branches; a desktop Rust test does not compile the callback
module. Neither check proves installed delivery or OS storage.

Pinned Tao 0.37.1 registers its scene-configuration callback even when the
app has no scene manifest. The intake hook validates that callback's actual
class and ABI before wrapping it; manifest absence does not mean the method
is absent. Keep this contract aligned with the resolved Tao source when
upgrading Tauri. A source match does not replace the installed launch checks.

Qualification requires the same installed app identity, channel and actual
proof-key surface as the operator-approved native v2 invitation. Exercise
cold and warm launches, explicit cancel then return to the original invitation,
wrong channel/surface/scope, expiry and replay through the mounted intake.
Exercise pairing cold/warm parity and app-unavailable recovery separately.
Check a malformed relay carrier with a sentinel against app logs, renderer
events, telemetry, notifications and persistent route storage; do not infer
that OS-owned URL objects were erased.

The native grant backend uses the same
[maintained secure-entry adapter](../../src-desktop/src/native_secure_entry.rs)
as native proof custody. On the installed iOS client, observe grant status
before redemption, accepted grant write/readback, exact retirement/cleanup,
then status after deletion. Missing records and unavailable/locked storage must
remain distinct. Retain the artifact SHA, app identity and native evidence;
an in-memory backend or host typecheck cannot qualify mobile custody.
A warm invitation review uses a separate query client from **Your Stations**.
Qualification must confirm that Station confirmation, redemption and cleanup
refresh the existing card after dialog dismissal, including uncertain and late
replies, without remounting the application or changing its selected Station
and account session. The refresh hint is profile metadata only; visible status
still comes from a fresh validated native-host read. Mounted UI tests establish
this frontend boundary, not installed iOS qualification.
Before linked redemption, optional connection troubleshooting can classify a
refused grant-status response as shape, profile, route, ambiguous, scope,
metadata or cleanup. Unrecognized invoke failures report `unknown`; the existing
fixed host status refusal reports `unavailable`. These are closed diagnostic
codes, with no response bodies or raw error text. The adapter still rejects
multiple grants and foreign or malformed metadata; it never chooses a grant
to make qualification proceed.

Before linked redemption, even one saved grant blocks
redemption and keeps the invitation available for explicit cleanup. Multiple
saved grants and pending cleanup also expose recovery. **Review saved
connections** opens a management-only preview for the same saved route and
installation. **Remove saved connections** is the explicit confirmation.
Technical routing details stay collapsed until opened. Operational status still
refuses multiple grants. Confirmation first tries normal retirement at the
broker, then quarantines eligible local routing records under the profile
revision. It does not redeem the invitation or alter Station trust, Device
approval, account sign-in or shared Project access.

Cleanup first attempts normal individual retirement. For an older generation
only, the native host may authenticate a superseded-scope observation with the
unconsumed bound invitation and its installation proof key. The journal records
this distinct scope basis before exact local deletion. It does not claim that
an individual grant was found or revoked. Profile, pending-link, trust, key and
vault identity changes after the request refuse deletion. Unavailable or
unsupported brokers, failed storage and equal/future generations remain pending.
If device setup encounters ambiguity after redemption, its fixed diagnostic is
`native_enrollment_saved_connections_ambiguous`; it directs the user to a fresh
owner-issued invitation for review and cleanup. A consumed invitation cannot
be reused as cleanup authority. Same-generation custody is not automatically
removed. Qualify the single-old-grant turnover, preview, explicit confirmation,
pending status, restart recovery and replacement preservation in the installed
shell before claiming this journey.

## Native HTTP connection and IPC costs

The authenticated [HTTP owner](../../src-desktop/src/lib.rs) keeps one bounded
ureq connection pool per native authority instance. Reuse requires the exact
origin, authorization epoch, credential reference, saved-profile revision and
bearer digest. A changed key replaces the pool; a retired epoch cannot obtain
an agent. Android retains its system resolver. Redirects remain disabled, and
ureq negotiates and decodes gzip without treating its compressed length as the
length of the decoded response.

A network epoch change retires pooled connections at checkout. After the last
successful request write, a silent response wait registers its socket under the
network epoch lock and blocks until data or its real receive deadline. A network
change shuts down registered sockets and returns `network_changed`, without
periodic read-timeout wakeups. Registration and epoch publication share the same
lock so a change just before the read cannot be missed.
Transmission is not interrupted by epoch changes, and a written request is never
replayed by this transport. Once response bytes arrive, the existing receive
behavior applies. The WebView adapter preserves `network_changed` as a coded
`TypeError` through the SDK. The outbound queue records unanswered sends as
awaiting a delivery lookup under the same key, including attachments and sends
whose pre-request durable write failed. Fetch/proxy failures and native resets,
receive timeouts and ambiguous transport failures use the same fence. Only
Station's `not-received` lookup answer permits a resend; uncertainty does not
prove the request was unsent.

Each request still reads the OS credential store. There is no portable keyring
change notification covering external replacement, deletion and locked storage,
so a cached bearer could hide a refusal. The two request-path keyring reads are
mutually exclusive, one for ambient requests and one for scoped requests.

On Unix, profile reads validate the directory and file's owner/mode and
reject symlinks on every lookup. Parsed snapshots reuse only the same path,
device/inode, size, mtime and ctime, including nanoseconds. Settled high-resolution
metadata avoids opening the file. Recent, coarse or future timestamps require a
byte comparison to cover timestamp collisions. File I/O runs outside the global
cache mutex; a write generation prevents publishing a snapshot across invalidation.
Publication also compares the installed path and file version with the reader's
starting snapshot, so a late reader of an old inode cannot overwrite a newer
reader's publication within the same write generation.
Poisoned cache locks recover on reads as well as writes. Atomic
replacement and in-place edits invalidate the snapshot, including a same-size
edit that restores mtime. Errors never fall back to cached authority. Windows
retains the full trusted read/parse until an equivalent file-change identity is
available. Scoped responses still revalidate before headers, each chunk and end;
cache hits avoid reading and parsing the whole document for every chunk.
Initialized mobile reads skip the writer lock and its durable flush. First
initialization still takes the lock, and missing initialized metadata refuses
access instead of recreating the store.

The [WebView adapter](../../src-ui/src/platform/native/authenticatedTransport.ts)
receives response chunks as raw `ArrayBuffer` payloads on Tauri's channel,
with JSON control messages and reads of up to 64 KiB. Structured request bodies
use base64 because the command also carries request metadata; bytes no longer
cross that command as JSON number arrays. The host retains the 24 MiB decoded
upload bound, response size bound, cancellation, header allowlist and credential
custody. Small raw Tauri messages can still use its inline delivery path; large
ones use its binary channel fetch path. This is not zero-copy IPC.

Native boot uses the verified captured request scope to request `/api/boot`
through the host transport, then checks authority and destination-client liveness
before each cache seed. Native boot-critical hooks mount after that bounded
attempt, so their individual reads do not race the aggregate. The aggregate has
a 30-second request deadline and does not require the page's local session.
A refused aggregate releases ordinary query reads; native broker routes
keep their own route and account admission. Browser boot keeps its same-origin
local-session requirement.

Run the mechanism harness with:

```sh
npm run verify:desktop-rust -- --lib native_http -- --nocapture
npm run test:focused -- src-ui/src/platform/native/__tests__/authenticatedTransport.test.ts src-ui/src/__tests__/nativeBootBatch.test.tsx
```

The [Rust harness](../../src-desktop/src/native_http_performance_tests.rs) counts
accepted loopback connections for eight fresh-agent versus pooled requests and
compares serialized number-array bytes with the raw channel payload. It also
checks authority turnover, unsafe/changed files, mobile writer contention, gzip
and binary upload decoding. Mounted tests exercise scoped boot seeding and late
same-origin turnover through the SDK and native adapter. These checks do not
measure installed WebView latency, TLS handshake timing, physical mobile flash
writes or end-to-end startup speed. Retain exact-SHA receipts and qualify real
shell/device behavior separately.

## Native request queue pressure

The authenticated native HTTP bridge admits up to 8 ordinary requests and 12
requested event streams per origin, with 32 active requests across origins.
Ordinary requests wait in a bounded FIFO of 64 entries. The reserved identity
health probe has a separate allowance. Cancelling a response body shuts down
that request's registered socket read, including a stream that sent bytes and
then went silent. The interrupted exchange releases its admission slot; SSE
bodies retain no total lifetime limit. These are request counts, not CPU,
memory, provider usage, or rate-limit measurements.

A full ordinary queue rejects admission before sending HTTP bytes. That
`transport_capacity` error includes a validated `capacity` snapshot: waiting
and active counts and limits, ordinary and stream counts for the requested
origin, and a 250 ms retry hint. The same counts appear in its human-readable
diagnosis. The snapshot also lists active request methods, fixed route
categories, ages, phases (awaiting response or receiving a body/event stream),
and whether they target this Station, plus the FIFO head's age and category.
The summary prioritizes the oldest ordinary requests before long-lived event
streams. Up to three active entries and the queue head appear in the
human-readable error and a shell warning, emitted at most once per five
seconds. Categories
omit full URLs, query strings, credentials, request bodies, and resource IDs.
Counts describe the moment of refusal; request ages include admission wait.
They do not establish whether the server or client caused the backlog.

The renderer retains the request and automatically retries this pre-dispatch
queue refusal up to six times. Delays start at 250 ms, double to a 4-second
cap, and add up to 25% jitter (about 12–15 seconds total back-off). Each attempt
checks current admission under the host's queue lock. Cancellation stops
back-off, and the captured authority is checked again before each retry.
Request body, method, URL, and scoped binding remain the same.

Stream, reserved health-probe, duplicate-ID, legacy uncoded, and post-dispatch
channel failures do not use this retry path. This prevents a possibly sent
chat POST from being replayed. After exhaustion, the final error retains the
latest counts and explains that automatic retries could not find space.
React Query still does not retry `transport_capacity`, so it cannot start a
second automatic retry cycle after the transport's bounded attempt.

Rust admission tests cover the serialized snapshot and queue bound; the
native adapter tests cover recovery, exhaustion, cancellation, authority
changes, and non-replayable failures. Those tests do not establish real
WebView IPC, packaged-shell, mobile, or physical-device behavior.

## Resolver recovery and approval uncertainty

### iOS network path observation

The [iOS observer](../../src-desktop/src/ios_network_path.rs) starts one
Network.framework path monitor for the app process and cancels it at exit.
The first callback establishes a baseline and conservatively retires connections
opened before observation. Later changes to path satisfaction or the set of
interface types that can carry remote traffic (other, Wi-Fi, cellular and wired
Ethernet) advance the broker's network epoch. Loopback is excluded because it cannot carry traffic to
a remote Station: a loopback-only change must not abort active response waits.
The `other` type remains included because VPN/virtual interfaces can change
routing. Duplicate callbacks and cost-only changes leave the epoch unchanged.
This type-level identity detects an `other` interface appearing or disappearing,
but cannot distinguish Wi-Fi access points or VPN routes with the same
satisfaction and interface types. Existing in-flight requests retain the broker's
send/revalidation rules; observation does not authorize a retry or replacement
credential. The monitor sends only revision, constrained and expensive flags,
with a retained snapshot for a WebView that subscribes after the first callback.
On iOS `WindowEvent::Resumed` (tao 0.37.1's application/scene
`willEnterForeground`, rather than `didBecomeActive`), checkout-only retirement
prevents reuse of old pooled connections even when no path callback has arrived. It neither advances
the response-wait epoch nor shuts down active requests; uploads and response
waits can finish. Retirement also applies to previously cloned agents at their
next connection checkout. The C path-monitor API has no synchronous current-path
getter. After resume, cost and identity freshness depend on the next
Network.framework callback: the foreground command returns the last observed
snapshot. This accepted gap can temporarily retain an older optional-polling
cadence; it does not permit reuse of a pre-resume connection.

The [UI adapter](../../src-ui/src/platform/native/iosNetworkCost.ts) validates
these fields and ignores older snapshots. Either cost flag lengthens optional
polling through the existing browser/Android policy; absent observation keeps
the normal cadence. Essential sends remain available on expensive networks.

This is passive observation. Native HTTP still uses ureq/rustls and BSD sockets.
There is no radio-activation probe, `waitsForConnectivity`, or on-demand VPN
activation guarantee. A URLSession migration would additionally provide
OS-managed connection establishment, bounded connectivity waiting and per-request
constrained/expensive-network policy. It would require separate review of
ephemeral cookie/credential storage, redirects, streaming/cancellation, dispatch
uncertainty and authority revalidation before replacing the broker transport.

Rust tests cover startup/resume retirement over real pooled sockets, active
upload and response-wait preservation, loopback-only non-invalidation versus
`other` interface changes, material-change epoch publication, duplicate/cost-only
non-invalidation and retained cost; mounted inbox tests cover actual polling
cadence, validation and late-reply ordering. Neither
proves delivery from Network.framework through real iOS IPC. Physical-device
behavior is `NOT_VERIFIED`: install the exact candidate, toggle Low Data Mode
on Wi-Fi and cellular, verify optional polling slows and restores, then switch
Wi-Fi/cellular and VPN paths (including unchanged cost), background/resume, and
confirm requests reconnect without replaying sent writes. With all paths
unavailable, verify bounded request failure/cancellation; separately test a cold
cellular and on-demand VPN connection. Retain app identity, source/artifact SHA,
OS/device version and observations. Compilation and simulator startup do not
establish those outcomes.

### DNS recovery

Both native authenticated requests and the credential-free public handshake
retry a host-issued `transport_dns` failure twice, after 250 and 500 ms. The
native client disables redirects, so this resolver failure precedes HTTP
dispatch. Each authenticated retry preserves the scoped binding and rechecks
authority. Cancellation stops the wait; the reserved health probe is not
retried. HTTP 503, timeouts and lost responses do not authorize replay.

Manual history Retry invalidates the cached capability observation before
loading again. Failed history or continuation observation displays Status
unavailable instead of asserting that a cached Working timer is current.
Approval delivery has a separate bounded send and inspection path; see
[tool-policy delivery](../conformance/tool-policy-delivery.md#answering-on-a-phone-and-recovering-delivery).
Adapter and browser tests are diagnostic evidence, separate from a real shell,
physical phone, notification lifecycle or release-provider journey.

## Mobile connection and renderer recovery

Native authenticated HTTP agents keep mobile connections idle for at most two
seconds. Android default-network availability/loss and iOS's Network.framework
path monitor invalidate pooled connections. Capability-only Android callbacks
still update metering without advancing the epoch. Android retains its resume
invalidation; iOS activation retires idle connections without advancing it.
Existing agent clones reject an earlier network epoch or idle generation at pool
checkout. An epoch change never interrupts an upload already underway.

A failed pooled exchange can retry once with a new agent only before any HTTP
write was attempted. There is no shortened stale-connection response probe;
slow GETs, long-polls and streams keep their configured budgets and are never
replayed after a write attempt. A failed write is treated as possibly sent
because ureq does not report partial-write counts. Cancellation and captured
profile authority are checked before any pre-send retry.

An unscoped request whose profile changes during dispatch reports the existing
`credential_binding_changed` recovery code to the renderer. Scoped requests
retain `request_binding_stale`; neither case silently adopts another profile.

Both mobile shells allow at most three automatic renderer recoveries within
60 seconds. Android stores the budget outside the recreated WebView client and
shows native error/Reload controls on exhaustion. iOS defers background
termination recovery until `UIApplicationDidBecomeActiveNotification`, then
uses a native Reload/Close dialog if the budget is exhausted. Explicit Reload
starts a new budget. These are source contracts; physical sleep/wake, network
handoff, repeated renderer death and background recovery require device proof.

## Native foreground dispatch deadlines

The native HTTP broker waits up to 60 seconds for response headers on
foreground chat POSTs: `/api/orchestration/chat`, its `delegated` and
`background` variants, and `/api/orchestration/chat/:conversationId/continue`.
These routes wait for provider-turn acceptance before responding. Ordinary
requests retain their 20-second header deadline; SSE response bodies remain
open-ended. Cancellation still fences late responses and uses the existing
bounded orphan allowances. SDK deadlines remain a separate boundary.

The explicit desktop proof uses the real WebView, IPC and native HTTP transport
against an authenticated fixture that delays the chat receipt for 26 seconds:

```sh
npm run test:tauri-shell -- --build --lane=native-chat-dispatch
```

The fixture uses the WebDriver credential store and a synthetic provider-turn
receipt. It proves transport timing on the exercised macOS debug shell, not
real provider dispatch, OS keyring custody, mobile behavior or release signing.
The Rust suite separately checks delayed foreground and ordinary exchanges.

## What can run today

The weekly macOS job checks the first step of relay setup. To repeat it,
run the following in a disposable worktree.

```sh
npm run test:tauri-shell -- --build --lane=native-relay-key-prepare
```

The shell runner creates and unlocks a real temporary Keychain inside
its isolated home before launching the WebView. The macOS relay and
Project proof lanes share this setup. Each run deletes its own Keychain
on exit and leaves the user's login Keychain alone.

The packaged WebView opens setup info twice with the same generated
identity and a fresh home each time. On a locked or asleep screen the
fixture records whether the window was hidden and reports it visible so
the connection probe can run. Both launches must show the same
public key and thumbprint while the route still needs confirmation.
The test checks that its Keychain account was absent before setup,
present after both launches and absent after cleanup. This covers local
key storage. Approval and connection require separate checks.

For the native relay-key approval ceremony on macOS, run the explicit shell
lane from a disposable worktree:

```sh
npm run test:tauri-shell -- --build --lane=native-relay-key-approval
```

The lane starts an isolated Desktop home and loopback broker, uses the real
WebView and macOS Keychain, receives a Station-signed candidate, enters the
operator's comparison code and full key ID, then approves and revokes the
public trust record. It removes only its generated Keychain accounts and
fixture home. The lane is opt-in. The default shell sweep
still runs its existing two lanes. A successful run
proves the pre-grant key ceremony on the exact macOS debug bundle exercised.
No such run is claimed by this documentation review. It does not prove a Pion
application route, account/Device continuation, a second person or machine,
release packaging, or hosted deployment.

Desktop and mobile also start a saved-route grant-renewal supervisor from
[`ApiBaseProvider`](../../src-ui/src/contexts/ApiBaseContext.tsx). It checks
host-owned grant status, renews existing grants while the app is visible, and
rechecks on focus, visibility and online events. It does not approve a new
route or make that route available for application work. More than 64 saved
routes pauses renewal for all routes; removing routes lets supervision resume.
The host persists the renewal intent before the broker request so a lost reply
can be recovered with the same renewal ID, and checks the saved profile revision
again before accepting the result.

The explicit `native-relay-diagnostic-echo` shell lane exercises that desktop
supervisor through a lost renewal reply, then checks stale-revision rejection
and the diagnostic transport. It uses a real main WebView and fixture-owned
Keychain accounts, plus loopback broker, coturn and Pion fixtures. The adapter
and supervisor unit tests use injected boundaries. Neither their passing result
nor the existence of the shell lane establishes a completed native run here.
Mobile background renewal and packaged-platform acceptance remain separate.

### The packaged app's start

The browser specs load the interface over HTTP. The app reads it from its own
bundle, so this lane opens the packaged macOS app:

```sh
npm run test:tauri-shell -- --build --lane=packaged-start
```

It waits for Home, opens Automations, Settings, a Project and its files, and
fails when a part says that it did not load. It then pauses the app's server
for eight seconds while a Project opens: the page must show something all along
and be complete afterwards without a press. Pictures and `result.json` land in
`.kontourai/tauri-shell-e2e/packaged-start/`. The times in it are a hint only.

`STATION_TAURI_E2E_OLDER_BINARY` names the packaged app of an older version. It
then runs first and shares what the WebView keeps, as before an update.

GitHub's Mac runs the lane when you start it by hand in the
[daily-driver workflow](../../.github/workflows/daily-driver.yml), with an older
version first if you want one:

```sh
gh workflow run daily-driver.yml --ref <branch> -f only_packaged_start=true -f older_ref=<full commit>
```

The app is an unsigned debug build. A signed release and the updater need their
own check.

### A Station already running on this computer

To watch the desktop app adopt a local Station over the pinned listener
([design](../design/local-host-trust.md)), run this manual lane from a
worktree with a built shell:

```sh
npm run test:tauri-shell -- --build --lane=native-local-service
```

The lane starts the production server in an isolated home with the
`pinned-local-host` preview on, registers it as a service and launches the
real shell. It checks that the app offers the Station before anything is
sent, that one click enrolls over TLS pinned to the home's identity key and
records one device, that the app's own connection probe then settles, that a
second click mints nothing new, and that the socket bridge refuses a path
outside its list. It writes `local-service-offer.png`,
`local-service-connected.png` and `local-service-page.txt` under
`.kontourai/tauri-shell-e2e/`.

The lane uses the mock credential store, so it proves the app's behavior and
not keychain custody. The app pauses its connection probe while its window
is hidden; on a locked or asleep screen the lane records that and reports
the window visible, as it is for a person using the app. A WebView on a
locked screen also runs no animation frames, so do not read its screenshots
as visual evidence unless the screen was unlocked. Terminals, voice and
uploads are not driven through the running app by this lane.

### The app's own sidecar after the local-host cutover

To watch the app start and keep its own sidecar on a home that took the
local-host cutover ([design](../design/local-host-trust.md)), run:

```sh
npm run test:tauri-shell -- --build --lane=native-sidecar-cutover
```

The lane writes the `pinned-local-host` preview and the server's cutover
record into an isolated home before the shell starts, so the home has no
per-boot secret and refuses the local-grant exchanges. It checks that the
app reaches Home, that the channel's own saved local Station now holds a
host-enrolled credential under the same name with no second entry, that the
home records one host-enrolled device and no secret, and that after a
sidecar restart the saved Station keeps its credential and client id and
nothing new is enrolled. It writes `sidecar-cutover-first-boot.png`,
`sidecar-cutover-after-restart.png` and the matching page text under
`.kontourai/tauri-shell-e2e/`. The same mock credential store and hidden
window limits as the lane above apply.

### Relay-management source integration

The Connections [operator panel](../../src-ui/src/views/connections-hub/RelayOperatorPanel.tsx)
is mounted in desktop and selected native relay views. It supports setup-link
copy, exact installation approval/revocation, single-use invitation issuance,
and pending account-bound Device approval/denial. Native Project access controls
are visible only with `manage-members`; writes also require management or
operate scope. `relay:manage` is explicitly operator-promoted, not a default or
preset grant, and never substitutes for Project IAM.

The [native account owner](../../src-desktop/src/native_account_operations.rs)
and [SDK continuation](../../packages/sdk/src/client/application-session-native.ts)
prepare management POSTs through a dedicated bounded host operation. The generic
read operation remains GET/HEAD only. The server route and authority owners
recheck the actual actor, provider currentness and target approval after awaits.
Full Project invitation links are accepted as token input without changing the
selected Station.

This records inspected source integration, not a completed native delivery.
The mounted server/account/native-proof composition suite at `07a7d02ff0`
has an executed 35/35 receipt and maintained fault/restoration controls. It uses
controlled peer transport and an external broker stub, with real account/proof
checks and surface-registry effects. Device approve/deny coverage is admission
only (`503 enrollment_unavailable`), not an enrollment-decision result. It does
not exercise Rust IPC, a native shell or physical delivery.
The account-bound gate now admits exact native relay-management leaves with
current Device/account proof and separate management scope; credential-only
account-bound Devices remain refused. This inspected source change does not
turn a composition keeper into native runtime qualification. Existing simulator
records for #3114, #3190 and #3199 remain evidence of their own earlier journeys;
they do not qualify these new operator controls. Released Nightly, physical
iOS/Android, process-lifecycle and two-human operator/recipient verification
remain **NOT_VERIFIED** for this delta.

### Native protected Project pilot

The explicit macOS development lane is:

```sh
npm run test:tauri-shell -- --build --lane=native-project-proof
```

The [shell selector](../../scripts/run-tauri-shell-e2e.mjs) uses the separate
WebDriver relay-grant app identity. The lane needs
Docker with the pinned coturn image, the pinned Go toolchain and cached Pion
modules, and OpenSSL. It is a manual lane; the default shell sweep does not run
it. Its debug build does not qualify a signed release artifact.

The [runtime fixture](../../tests/tauri-shell/native-project-runtime-fixture.ts)
starts the real StationRuntime, local account provider, broker, TURN and Pion
connector in private fixture homes on allocated non-default ports. It preserves
the same Station identity when restarting with one exact native client surface
and the explicit Device-proof pilot. Real account login and invitation
acceptance install an active Viewer membership, which the operator API verifies
before account-bound Device pairing. Registration alone does not install that
membership. The native host owns the pairing bearer, routing grant and distinct
Device/account keys; the WebView supplies no fabricated principal or Device
metadata.

The [driver](../../tests/tauri-shell/native-project-acceptance.e2e.ts) and
[main-WebView runner](../../tests/tauri-shell/native-project-acceptance-webview.ts)
check operator-approved Device binding and host self-receipt,
host-owned peer preparation and signing, native account challenge/exchange,
protected Project read and reconnect through the application channel, and
subsequent account and Device revocation. Selected relay pairs and a browser direct-Project
request counter distinguish the exercised transport. Direct loopback bootstrap
is still used for trust, pairing and the host receipt; this is not fresh
relay-only enrollment.

On September 30, 2026, the macOS debug lane completed against frozen harness
revision `d468df79564510e9df72e3b19da7d36a89ac41e0`. The retained
`tauri-shell-final-d468df795.txt` log records the current host self-receipt,
real Keychain Device key, active Viewer membership and native challenge/exchange
responses with status 200. The protected shared-Project read and reconnect
returned 200; account revocation returned 401; reauthentication restored a 200
read; revoking the paired Device returned 403 with no Project payload. The run
observed nine selected relay pairs, fresh request peer handles and zero browser
direct-Project requests, and completed its fixture-owned cleanup checks.

The exercised debug executable has SHA-256
`baa3dee2f882354be1f55f2ffbcaaaf8163eb75bd2872e3cdc507eaff67d767b`;
its embedded build/client revision is `d7f19eeda`. The harness revision is
recorded separately because its later changes were confined to the Node child
launcher and fixture/driver files; production Rust, SDK, UI and proof sources
were unchanged between those revisions.

This is executed real WebView/IPC/Keychain and local-provider evidence for that
development bundle and frozen harness. It does not establish signed release
provenance or all-platform qualification. Later binaries and source changes need
their own receipt.

After merging the updated server runtime, the same debug executable completed
the lane again at frozen Station/runtime and harness revision
`a612b6df46e494c7905cfcb2579d402922db9246`. The retained
`native-project-main-merge-tauri.log` ends with `TAURI_LANE_EXIT_CODE=0` and
records the same 200/200/401/200/403 read, reconnect, account revocation,
reauthentication and Device revocation sequence. It again observed nine selected
relay pairs, zero browser direct-Project requests, current host self-receipt and
successful fixture-owned cleanup. The binary/build identity above remains
separate from this later server/runtime revision; this rerun does not broaden
the platform, deployment or onboarding qualification.

Cleanup targets only generated fixture homes, owned processes/containers and
exact Keychain service/account owners. Device and account proof-key owner hashes
use raw UUID bytes; candidate-record and credential metadata hashes use their
string fields. Unverified cleanup is a failure, and retained artifacts
are not permission to delete unrelated Keychain entries.

This dated manual lane does not establish later ordinary native route/sign-in
UI, and does not qualify mobile,
Windows/Linux, packaged release use, remote internet connectivity, production
TURN/TLS, external identity providers or two-person collaboration.

The separate hostile-plugin lane also runs in a real Tauri WebView:

```sh
npm run test:tauri-shell -- --build --lane=plugin-host-security
```

[`scripts/run-tauri-shell-e2e.mjs`](../../scripts/run-tauri-shell-e2e.mjs)
selects [`tests/tauri-shell/plugin-host-security.e2e.ts`](../../tests/tauri-shell/plugin-host-security.e2e.ts).
Its isolated fixture waits for the bundled server, navigates the WebView and
awaits hydration of its seeded default remote Station. It does not reselect
that Station while startup is already activating it. The fixture releases the
hostile bundle only after its diagnostic observers are installed. The hostile plugin
cannot reach the parent's bridge, storage or DOM. Where the child has no
callable native bridge, the fixture observes its absence. WebView2 can inject
Tauri internals into child frames; there the fixture invokes a read-only native
command and requires an actual CSP violation for its native fetch transport,
not merely an unanswered promise. This does not independently qualify Tauri's
fallback message transport or every native command's origin authorization.
The fixture also checks blocked network/API destinations and navigation
containment. Unrelated, explicitly named services return unavailable errors;
unknown requests fail the proof instead of receiving empty success responses.
The default sweep runs this lane and `device-pane`;
the key-approval and grant-lifecycle lanes are explicit opt-ins. Harness
availability is source evidence, not an executed platform result. Record the
exact binary, revision, host and completed lane result when running it.

The desktop sidecar starts the server without a compile cache and removes
any inherited `NODE_COMPILE_CACHE`
([desktop build](desktop-build.md#startup-cost-and-linux-graphics)). The first
[server bootstrap import](../../src-server/runtime/bootstrap/server-compile-cache.ts)
loads `.env`, then removes `NODE_COMPILE_CACHE` from the server environment
after Node has consumed any startup setting, so dotenv cannot restore it for
generic child launchers. The server gives the home's cache directory only to
the built-in station-control and station-knowledge children.
Targeted child environment scrubs remain in place. The process supervisor keeps
the setting when launching replacement Station server generations; each enters
through the same server bootstrap. The
[process regression](../../src-server/runtime/bootstrap/__tests__/server-compile-cache.process.test.ts)
checks Node's active cache across two starts and executes real stdio MCP,
Strands, Flow Agents, Veritas and login-shell child paths. Through the real
stdio transport, the built-in station-control environment carries the home's
cache and a third-party server's does not. Its first-import
ordering assertion is a source-only wiring guard, separate from packaged-shell
startup evidence. A second regression builds the real server entry and runs it
from a working directory whose `.env` contains the cache setting. It verifies
that dotenv loaded, reaches a deliberate invalid-port refusal, and observes a
real child without that variable, both with and without a startup cache. It
then runs the built station-control bundle: its cache is on disk while it still
runs, before a signal ends it, and its own environment no longer carries the
setting. External ESM dependencies evaluate before the bundled bootstrap. The regression
observes no Node child-process launches during evaluation of the installed
dependency graph; this evidence is specific to those dependency versions.

Ownership refresh reserves a generation before the registry bridge runs and
publishes only while that generation remains current. Explicit invalidation
also advances the generation, so an older idle poll cannot replace a newer
service-convergence observation. Channel-controlled Rust tests exercise that
overlap; cover admission and service convergence have executable decision and
ordering tests. Labeled source-only guards retain the AppHandle/native wiring
checks. These checks do not establish a visible cover or installed service
behavior.

Run the changed selector first, then the exact focused checks it selects:

```sh
npm run test:changed -- --base=origin/main --explain
npm run test:focused -- scripts/__tests__/startup-readiness-static.test.ts
npm run verify:desktop-rust
```

The static test pins release-channel hidden-window configuration and the one
native reveal authority. The renderer does not commit startup readiness; the
native shell requests that commit itself. The Rust lane
proves pure readiness and sidecar-supervisor transitions, including stale
generation, a deadline that never restarts the sidecar, late-ticket reveal,
explicit retry, service recovery-surface recommit, and the four automatic
respawns before the fifth counted exit is terminal. Desktop crate tests also
drive the deadline, Restart/Quit and dialog routing through a recording host,
and on macOS the cover's pure key routing. None launches a packaged app or sees
the native cover or dialog; the macOS-only cover tests do not run on the Linux
Desktop Rust lane.

For the existing hostile-plugin browser test, use a distinct disposable home,
a unique instance, and an OS-allocated non-default port block. Keep allocation,
start, Playwright, and cleanup in the **same shell** so the identity variables
cannot be lost between terminals:

```sh
proof_instance="native-shell-proof-$(date +%s)-$$"
eval "$(node --input-type=module - <<'NODE'
import { findFreePortBlock, findFreePortOutside } from './scripts/lib/free-ports.mjs';
const serverPort = await findFreePortBlock(4);
const uiPort = await findFreePortOutside(serverPort, 4);
console.log(`proof_server_port=${serverPort}`);
console.log(`proof_ui_port=${uiPort}`);
NODE
)"
cleanup() {
  ./station stop --instance="$proof_instance" --port="$proof_server_port" --ui-port="$proof_ui_port" || true
}
trap cleanup EXIT HUP INT TERM
if ! ./station start --instance="$proof_instance" --temp-home --port="$proof_server_port" --ui-port="$proof_ui_port"; then
  exit 1
fi
PW_BASE_URL="http://localhost:$proof_ui_port" npx playwright test tests/plugin-host-security.spec.ts
```

The spec stages a hostile remote plugin that attempts parent storage/DOM,
parent globals, a Tauri bridge call, a blocked network call, over-scoped API,
and navigation. It verifies browser-frame containment and visible declaration
mismatch handling. It is a browser test: it cannot observe an invocation from
inside a real Tauri WebView, so it cannot prove native IPC denial. Do not
remove the native consent override on this evidence; the in-shell
harness is separate from the browser spec. Its historical absence was recorded
in [archive#2495](https://github.com/kontourai/station-archive/issues/2495);
the real-WebView lane above now exists. Neither its existence nor a browser
pass qualifies a release-shell sandbox or authorizes removing that override.

The allocation checks availability before the CLI binds, so rerun the
allocation if the targeted start reports that the block became contested. The
start command is the ownership preflight: it carries the unique instance and
both allocated ports. Playwright runs only after that command returns
successfully. The cleanup trap targets the same instance and both ports on
normal exit or interruption; it does not select another contributor's service.
Do not reuse default ports or reset a normal Station home for this proof.

`--temp-home` is deliberately incompatible with `station service` because a
service needs a durable home.

## Startup and sidecar interpretation

The startup state owner is
[`src-desktop/src/startup_readiness.rs`](../../src-desktop/src/startup_readiness.rs):
application content may reveal only after two independent prerequisites converge.
Tauri's native page-start callback observes the exact main WebView and permits
the host to begin its authenticated ticket proof; a post-React-layout mount
commit from that main WebView proves renderer liveness. Page start alone is not
renderer readiness. The ticket still binds the current generation, instance
ID, boot ID, and API base. Native bootstrap retains and replays page/mount facts
that arrive before desktop readiness state exists, so the eager mount is not a
browser retry loop. For an owned sidecar, the native host performs the
authenticated local identity proof and rechecks both the saved profile binding
and current ticket before committing it. Native page-start/ticket callbacks
request that proof; the renderer reports its mounted tree separately and does
not drive the startup identity check. For a service-owned or unowned
backend, a recovery-surface commit can admit the mounted shell without a
sidecar ticket. This establishes recovery UI readiness, not backend availability.

The native host arms a 30-second deadline for each epoch. If readiness is still
waiting, the epoch becomes overdue: the host offers Restart/Quit once and keeps
the sidecar running. The deadline never restarts, reprobes or signals the
sidecar, and an overdue epoch still admits the exact late ticket, identity
proof and mount, so a slow cold boot reveals the window on its own. (Before
this, the deadline restarted a still-booting sidecar; a 30-40 s cold boot then
looped indefinitely.) Restart is the only route to a process effect: an owned
sidecar with a current ticket gets one non-disruptive reprobe, and if that does
not settle and Restart is chosen again, or there is no current ticket, the host
requests an owned-sidecar restart. A non-owned backend re-runs the native
recovery commit (so a late renderer mount still reveals), never a
durable-service restart. Quit exits only
while the same epoch is still overdue. Activation never restarts. These effects
are routed by [`src-desktop/src/lib.rs`](../../src-desktop/src/lib.rs). The
sidecar supervisor itself has no boot or handshake timeout; it waits for the
generation-tagged handshake or child exit.

On macOS, pending activation may present a native-owned cover so the WebView
can render while the proof proceeds. It is drawn like the renderer startup
screen at rest (palette for the window's appearance, channel mark and Fraunces
wordmark, river track) with **Starting Station**; when the epoch becomes
overdue it switches in place to **Station is still starting**, the detail
**This can take a while on a slow computer or after an update. It opens by
itself when it's ready.**, and native **Restart** (default) and
**Quit** buttons, replacing the former modal alert. The read-only
`startup_window_admitted` observation waits for a visible window and, on macOS,
checks the main-thread view hierarchy for actual cover removal and restored
WebView opacity. The readiness phase alone can precede that cover task. The
WebView's launch animation counts time only after that observation, while
native identity proof and window reveal retain their own authority. A ready
app skips an unseen intro; it does not wait for the native cover to start a
brand animation. While the
cover is up, a window-scoped key monitor evicts the hidden WebView from first
responder (WebKit can retake it) and routes key-down/key-up events (modifier-only
`flagsChanged` events still reach the page): it lets
Tab/Space operate only the cover's buttons, swallows Return, Escape and typing, and
passes only app and window management Command shortcuts, identified by the
typed ASCII letter or, for a non-ASCII character, the US ANSI key position. A cover task that fails, including an early
return inside the WebView callback, falls back to a non-blocking dialog once
per epoch. Closing the covered window only hides it; recovery is deferred and
each cover change decides on the main thread when it applies whether to order
the window front, so neither a queued cover nor the late reveal brings it back
until the next activation. An overdue
background (tray-only) launch defers that cover until activation. Application
content remains covered until identity and mount readiness converge; reveal
removes the cover and its buttons. Other desktop platforms retain the
hidden-window behavior and show a native dialog with **Restart**, **Quit** and
**Keep Waiting**; dismissal keeps waiting and re-offers the choice after 30,
60, then every 120 seconds while still overdue. That dialog (and the macOS
fallback alert) can remain open after a late reveal, where its buttons are
inert. Interactive
second launch, accepted deep link, and macOS reopen use this authority;
explicit background/tray-only launches can suppress activation. Home/schema
preparation refusals before supervisor setup have a separate Exit-only dialog
and start no backend.

The sidecar supervisor in
[`src-desktop/src/bundled_server_state.rs`](../../src-desktop/src/bundled_server_state.rs)
uses 1 s, 2 s, 4 s, and 8 s crash backoff for its four automatic respawns. The
fifth counted exit is terminal; it does not schedule a fifth respawn. A manual
restart resets that attempt count.
`STATION_HOME_RESET_REQUIRED` is terminal for this loop: diagnose the selected
home; do not call it a retryable boot failure. `STATION_MANAGED_POLICY_INVALID`
is terminal too: the machine's [managed policy](managed-policy.md) cannot be
enforced, and only an administrator can change it.

Interpret evidence narrowly:

| Observation | It establishes | It does not establish |
| --- | --- | --- |
| Rust readiness/supervisor test passes | State-machine transition contract | Tauri window visibility, cover or dialog rendering, real process lifetime, or package behavior |
| Startup-readiness static test passes | Source wiring for native proof and renderer-mount separation | An executed authenticated Tauri IPC exchange, a visible window, or correct pixels |
| Browser hostile-plugin spec passes | Isolated browser-frame containment | Native plugin IPC denial or a release-shell sandbox |
| Sidecar status reaches `failed` after five attempts | Supervisor exhausted automatic sidecar restarts | Cause of the child failure or renderer recovery |
| `STATION_HOME_RESET_REQUIRED` is logged | An incompatible home blocked sidecar startup | Which files may safely be deleted; use backup/reset policy before acting |
| `STATION_MANAGED_POLICY_INVALID` is logged | The installed managed policy blocked server startup | That the policy is otherwise correct; run `station policy check` on the named file |

Window recreation exists, but this review establishes no automatic
renderer-process-death detection, kill-the-WebView command, or physically
proved bounded renderer-reload loop. There is no packaged startup/Restart/Quit
journey receipt here. A missing mount stays
behind the native cover and reaches the overdue Restart/Quit surface; it never
authorizes WebsiteData deletion or a CSP bypass.
Do not invent a `tauri-driver` command or claim that the browser test exercises those features.
The historical renderer/stdio work is
[archive#2006](https://github.com/kontourai/station-archive/issues/2006).

Server stdout EPIPE handling does exist. Before runtime initialization,
[`src-server/index.ts`](../../src-server/index.ts) installs the once-only guard
from [`readiness-handshake.ts`](../../src-server/runtime/bootstrap/readiness-handshake.ts),
then routes a broken supervising pipe to graceful shutdown without logging
recursively to that pipe. Synchronous handshake-write refusal and asynchronous
EPIPE have [focused tests](../../src-server/runtime/bootstrap/__tests__/readiness-handshake.test.ts).
They do not prove the packaged Desktop-parent disappearance/closed-stdio
journey. Native HTTP `BrokenPipe` classification is a different boundary.

## Logs and diagnosis boundary

For the Windows permission-helper regression, use an **unelevated** PowerShell
in the repository and a new proof directory:

```powershell
./scripts/verify-windows-path-trust.ps1 -ProofRoot (Join-Path $env:TEMP ('station-acl-proof-' + [guid]::NewGuid()))
```

This executes the native ACL program against current-user-owned directories
and files that initially grant Modify rather than FullControl. Their owner
can harden the DACL without requesting an unnecessary ownership change.
The check also verifies that unrelated access rules are rejected and file
contents are preserved. It refuses elevated execution so administrator
privileges cannot hide the regression. This is helper evidence; native GUI
startup and in-app installation/relaunch remain separate checks.

On Windows the ACL and profile-lock helpers run without allocating a console.
The desktop package stages the native process identity helper and its SHA-256
under `dist-server/third-party/windows`, relative to `station-node.exe`. The
shared process identity resolver verifies those bytes before using the helper;
it never discovers it through PATH or the working directory. Packaging checks
that its timestamp matches the PowerShell authority at microsecond precision.
Portable installs retain their separate `runtime/` layout.

When the native helper is unavailable, probes of the bridge's live desktop
parent use the shared bounded cold-start schedule. Only the three identity
bridge operations have a 35-second Windows watchdog to accommodate that schedule;
other bridge operations keep their 10-second watchdog. Foreign lock owners
keep the short probe budget and remain fenced when their identity is unavailable.
An identity failure does not establish that the backend stopped or that user
data needs resetting. Check the desktop log and service record before repair.

During packaged-shell verification, capture child process names and parent
PIDs along with visible-window events. Exercise a fresh profile and a second
launch with a profile lock. Capture process identities without command-line
arguments, which can contain credentials.

## Windows updater signature and installation

The Windows job in `desktop-clean-checkout.yml` runs
`scripts/verify-windows-updater-install.ps1` on a disposable hosted runner.
It signs a copy of the diagnostic Nightly NSIS package with a fresh Tauri
key and its build version. A test shell uses Station's cached-update path
and the locked updater plugin. Installation must reject a signature from a
different key and a one-byte change to the verified package. With the
original bytes restored, the plugin launches NSIS with `/UPDATE` and app
restart disabled. The parent checks the refusal record, the installed
runtime against the extracted package and the Windows registration.

This exercises a signed installer over a seeded runtime directory. A real
old-to-new upgrade, production signing, feed delivery, relaunch and retention
of user state still require separate evidence. The job uses no release
credentials and publishes no update.

## Windows update disk-space refusal

For in-app `/UPDATE` installs, the NSIS preinstall hook checks free space on the actual installation volume
before clearing the previous runtime. It requires the bundler's expanded
payload estimate plus 512 MiB of working space, without crediting files it
will remove. A failed space query or insufficient space exits with code 3
and leaves runtime files untouched. This is a preflight, not transactional
rollback: a later disk, permission, or extraction failure can still interrupt
installation. Preserve the installer dialog and compare the executable and
Windows registration versions before treating an interrupted update as usable.

The Windows Nightly builder runs `scripts/verify-windows-installer-space.ps1`
after NSIS is available. Its isolated native installers compile the actual
hook, refuse a payload larger than the volume's available space while keeping
the previous runtime sentinel byte-identical, and accept a small payload that
replaces that runtime. They also update while a program runs from the
installation, silently and with stand-ins for the bundler's app check and for
opening the app again. In one case the program ends after 5 seconds and the
update goes on; in the other it stays, and the installer exits with code 5
before the hook deletes the previous server file. They do not cover a reopened
app, Retry or Cancel in a window, really opening the app again, the length of
the 40-second wait, or a comparison of the whole folder. The proof directory retains scripts, installers, and a
receipt bound to the hook hash. This proves the hook's refusal and success
branches, not the signed release artifact or in-app update/relaunch journey.
Those still require an installed old-to-new update with retained connection
and credential state, a usable window, and matching release identity.

## Desktop log locations

The desktop host writes its own log through `tauri-plugin-log`. The configured
application identifier selects the shell log directory, so each release channel
has a distinct path:

| Channel | Tauri identifier | macOS | Linux | Windows |
| --- | --- | --- | --- | --- |
| Stable | `io.kontourai.station` | `~/Library/Logs/io.kontourai.station/station.log` | `$XDG_DATA_HOME/io.kontourai.station/logs/station.log`, or `~/.local/share/io.kontourai.station/logs/station.log` | `%LOCALAPPDATA%\io.kontourai.station\logs\station.log` |
| Nightly | `io.kontourai.station.nightly` | `~/Library/Logs/io.kontourai.station.nightly/station.log` | `$XDG_DATA_HOME/io.kontourai.station.nightly/logs/station.log`, or `~/.local/share/io.kontourai.station.nightly/logs/station.log` | `%LOCALAPPDATA%\io.kontourai.station.nightly\logs\station.log` |

These are separate from installed service output. macOS LaunchAgents write
`<STATION_HOME>/logs/<instance>-service.out.log` and
`<STATION_HOME>/logs/<instance>-service.err.log`; Windows writes the one
`<STATION_HOME>/logs/<instance>-service.log`; and Linux service output is only
`journalctl --user -u station-<instance>.service`, so it truthfully has no
service log-file path. The public recovery guide links here because this
operator detail is not admitted to Pages.
Set `STATION_DESKTOP_LOG_LEVEL=debug` or `trace` before launch when collecting
a reproduction, and restore the normal level afterward. Whatever the level, the updater plugin's own records are dropped and the HTTP
client's (`reqwest`) are capped at `info`, because they can contain an update
feed URL, which a [managed policy's](managed-policy.md#update-control) mirror
may carry a token in. Station logs every update outcome itself, with each URL
reduced to its scheme, host and port. The file target is
best effort: if its directory is not writable, the host continues with stdout
only. The pinned `tauri-plugin-log` 2.9.1 `KeepSome(5)` policy retains up to
five archived logs plus the active `station.log`. The 5 MiB setting is a
rotation threshold, not a hard file-size or 25 MiB total limit: a single
oversized buffered entry can exceed it. Rotation does not make an abrupt
native abort durable.

Use these commands for their separate scopes:

```sh
station doctor
station service status --json
```

Checkout Doctor reports local tool and runtime prerequisites. Packaged Doctor
uses the target command: it reports the selected endpoint, discovery reachability,
saved credential state and configured local service. Neither reports native-window state.
Service status checks a durable installed service, not a Desktop-owned sidecar.
The shell log can show an overdue-startup warning, the Restart/Quit choice, a
secondary-launch request, or an invalid desktop log level; it cannot prove
that the cover or a dialog was visible or that a window drew.

The shell's panic hook appends each Rust panic's message, source location,
thread and backtrace to `crash.log` beside `station.log`, synchronously and
before chaining to the default hook, so a panic that then aborts inside a macOS
Apple Event callback (`panic_cannot_unwind`) still leaves its payload when the
log directory is writable. It records the panic; it does not prevent the
abort. An Objective-C exception crossing into Rust (`__rust_foreign_exception`)
never reaches the hook. Only the hook's recording is unit-tested; a packaged
abort that produced a `crash.log` entry has not been observed.

For the macOS abort class, record separately whether launch used Finder/Dock
or a direct executable: [archive#3496](https://github.com/kontourai/station-archive/issues/3496)
reports the Apple Event path as the observed distinction. There is no current
reproducible trigger, so preserve the package, `crash.log`, system crash
report, timestamp, channel, and launch method.

## Current development simulator and public fixture receipts

On October 1, 2026, source
`99b6eec01dda1d7149816678f0d8e395725267f3` built, installed and opened as
`io.kontourai.station.dev.instance` on the `dev` channel in an iOS simulator.
The executable SHA-256 was
`c1d16b63032c3e47808191cef5a420462f3391d97d72fa28584dd1b5901cba3d`.
The retained `ios-first-run-build-install-receipt.json` limits its scope to that
simulator build/install. The actual Station manager's **Set up a broker route**
action opened real [relay profiles](../../src-ui/src/views/connections-hub/RelayRouteProfiles.tsx)
through [the Station manager entry](../../src-ui/src/components/OnboardingGate.tsx). That
observed UI entry still performed no fresh enrollment or public application
operation. It is not a physical iPhone, signed Nightly or release receipt.

An October 2, 2026 G8 simulator observation, retained privately outside this
repository, used source revision
`8353059dbd904be879c9cc3369e7f484188a1971`, app identifier
`io.kontourai.station.dev.instance`, iOS 26.5 and executable SHA-256
`62b580335a449b5481673924de1b4180190c8c8ae4174528e9b7e68486030fc3`. The
first bound invitation expired during preview and failed closed without a
cleanup claim. A second invitation showed two saved grants; after explicit
confirmation the host established the older-scope basis for generations 2 and
3, completed local cleanup, and then accepted that same invitation through to
the separate Device-approval step. The later request to access the Device
failed at peer-open with safe code `unknown`, before account sign-in, Device
approval or a Project-member read. This verifies the recovery and routing
handoff only on that exact simulator build. The UI wording has since changed,
so this receipt does not verify the current button copy. Physical iOS, Nightly,
Device peer-open, account continuation and Project access remain **NOT_VERIFIED**.

A later G9 run used published source `05288afd0c21857edf167ecdb318d2bab46de868`
and the installed development app executable SHA-256
`ca4c1156fa6f9ed517c4bb8964396bf0cd8652b3d79d850a6d3734385ac7e4dd`.
After a consumed invitation left two saved grants, a fresh bound invitation
explicitly removed generation 8 through superseded-scope observation and
generation 9 through individual retirement. The same invitation then redeemed;
**Request device access** opened a real peer and showed a public Device
candidate and Station account form. Registration did not create an account:
the five-minute challenge expired during form entry, and the saved expired
attempt could not resume. The G9 Project invitation remained unconsumed.
These are simulator observations, not proof that the newer proactive turnover
or expired-challenge recovery code works in an installed shell. Device approval,
account continuation, Project-member access, signed Nightly and physical iOS
remain **NOT_VERIFIED**.

The separate `public-fixture-registration-renewal-receipt.json` records normal
isolated Station source `d8dd1a41494a9ffbfe42d6f994b3f7f30cc132d4`, public broker
registration at lease revision 1, subsequent renewal at revision 15, and actual
fixed-text shared-work publication. Its cleanup receipt confirms owned process
settlement and native routing-grant cleanup. It records no native client or
application peer. The preserved earlier run expired its initial lease before
registration; a reachable local listener did not qualify that failed public path.

Use the [fresh fixture guide](../../tests/tauri-shell/native-fresh-relay-fixture.md)
and [normal runtime wrapper](../../scripts/native-fresh-relay-fixture.ts) for
artifact-first/provision-last preparation, real operator/provider owners,
private diagnostics and explicit cleanup. The
[default-host WebView harness](../../tests/tauri-shell/native-fresh-relay-acceptance-webview.ts)
is protocol support, not evidence that it ran or that normal user actions passed.
Record main-WebView ceremony, selected relay pair, fresh peer, typed membership,
actual shared document/history, account/Device retirement and physical second
person separately before claiming fresh relay-only acceptance.

## Physical evidence matrix

| Target or behavior | Current runnable evidence | Required physical evidence | Status |
| --- | --- | --- | --- |
| macOS packaged startup, overdue cover Restart/Quit, Finder/Dock/reopen | Rust/static/UI checks | Installed package, actual native window/cover, and launch-method record | **NOT_VERIFIED** |
| Windows packaged startup, second launch, tray | Rust/static/UI checks | Installed package, actual shell/tray and service-backend record | **NOT_VERIFIED** |
| Linux packaged startup and indicator behavior | Rust/static/UI checks | Installed package on a supported desktop shell, indicator result recorded | **NOT_VERIFIED** |
| Android/iOS startup recovery | Renderer tests stall saved-Station hydration and the pairing chunk. An installed iOS development simulator build reached the welcome and pairing routes. A simulator-only delay at the profile IPC showed the named stage and Reload started a new attempt. | Physical evidence for release builds and installed Android stall recovery | **NOT_VERIFIED** on physical devices |
| In-shell hostile plugin IPC denial | Separate browser spec and `plugin-host-security` Tauri-WebView lane | Completed exact-binary WebView lane; separate release-platform qualification | **NOT_VERIFIED** in this review (historical archive#2495) |
| Renderer death and bounded reload | Window recreation source; no automatic renderer-death recovery proof established here | Native kill/boot-crash evidence and bounded recovery assertions | **NOT_VERIFIED** (archive#2006) |
| EPIPE/closed stdio | Server stdout guard and synchronous/asynchronous fixture tests | Packaged Desktop-parent disappearance and closed-pipe recovery journey | **NOT_VERIFIED** on native shells (archive#2006) |


## Camera and microphone declarations

The QR scanner and voice input use WebView media capture. Android's post-init
bootstrap restores `CAMERA`, `RECORD_AUDIO`, and `MODIFY_AUDIO_SETTINGS`, with
camera and microphone hardware optional. Check the packaged APK permission
list; the tracked generated-project seed alone is not delivery evidence.

iOS release channels use `src-desktop/Info.ios.plist` for camera, microphone,
and local-network purpose strings; the Dev overlay retains equivalent strings.
macOS channel plists carry the same purpose strings, and `Entitlements.plist`
grants only camera and audio-input access under hardened runtime. The Nightly
installer passes that file to the final signature and verifies both entitlements
from the signed candidate before replacing the installed app.

Declarations enable the OS prompt; they do not grant consent. Physical camera
frames, microphone capture, and persistence still require runtime acceptance.


## Nearby Station discovery

Windows and macOS register the same `station-discovery` IPC provider and shared candidate
panel. Their shared Rust browser uses `mdns-sd` 0.22.0, with private/link-local IPv4
interfaces, a five-second foreground scan, exact scan-ID cancellation, bounded
results and confirmed daemon shutdown. The native host obtains `desktop-nearby`
preview admission only from the selected host-authorized Station's exact origin;
redirects are disabled and its credential never goes to an advertisement.
Both `prepare` and `discover` fail closed while the default-off preview is
disabled or unavailable. The UI asks `prepare` only to decide visibility, each
time Connect a Station or the Stations dialog opens; the journey checks that
Nearby Stations is absent before the preview is enabled and appears after the
dialog is reopened. Each operation rechecks it; turning it off does not
retroactively extend or authorize another scan. HTTPS TXT publication remains a
different preview and untrusted hints never authorize pairing or selection.

On macOS, its ignored `live_browse_finds_a_real_advertisement_and_confirms_shutdown`
test browses a real `dns-sd -R` advertisement on this LAN and confirms both a full-window
and a cancelled shutdown; it runs only on request, and the Local Network prompt
is attributed to the app (or terminal) that launches it. It also requires the
Local Network probe (one plain mDNS query sent before `ServiceDaemon::new()`) to
send cleanly; a denied permission maps that send's EHOSTUNREACH, EPERM or EACCES
to `permission-denied`, which a unit test covers with an injected send. A real
denied prompt has not been observed.

During a scan, the browser binds UDP 5353 with `SO_REUSEPORT` next to
mDNSResponder. Multicast replies reach both sockets, but a unicast reply to port
5353 (an answer to a question with the QU bit) is delivered to only one of them,
so a Bonjour lookup that starts during the five-second window could miss a
unicast answer and fall back to its next multicast query. On 2026-12-09, fresh
`dns-sd -B` browses for `_raop._tcp`, `_googlecast._tcp` and `_hap._tcp` started
1.5 seconds into a live scan found the same instances (2, 15 and 0) as the same
browses after the scan, and `dns-sd -B`/`-L` for `_services._dns-sd._udp` and the
test advertisement kept answering. That is one LAN with warm caches, not proof
that contention cannot occur.

Owners: [Windows and macOS browser and lifecycle](../../src-desktop/plugins/station-discovery/src/desktop.rs),
[selected-controller admission](../../src-desktop/src/desktop_discovery.rs), and
[manual Windows shell journey](../../tests/tauri-shell/native-nearby-discovery.e2e.ts).
The journey uses an owned same-interface multicast advertisement separately
from the remote host's supported Tailscale HTTPS ingress; a tailnet peer is not
evidence of multicast reachability. Its [remote fixture](../../tests/tauri-shell/nearby-remote-host.ts)
preserves existing Serve mappings and requires explicit operator approval.
For `--lane=native-nearby-discovery`, set `STATION_NEARBY_INTERFACE` to the
local IPv4 address and supply `STATION_NEARBY_REMOTE_ORIGIN`,
`STATION_NEARBY_REMOTE_PROJECT`, `STATION_NEARBY_REMOTE_TRAFFIC` and
`STATION_NEARBY_REMOTE_SSH` for the remote fixture. The last setting is the
SSH destination (`user@host`) used to read the traffic file. Batch SSH must
already work from the isolated Windows runner. It does not forward
`SSH_AUTH_SOCK` or copy a user's SSH files.
Send `{"action":"observe"}` first. Read the number in the requester's
`nearby-pending-access.png` capture. Omit the grouping space when approving
the observed request with
`{"action":"approve","requestId":"<observed requestId>","matchNumber":"<six digits>"}`.
The fixture restores its owned HTTPS listener on `stop`, stdin closure, SIGINT
or SIGTERM. Retain its exit status to verify cleanup.
This journey is an execution procedure, not a qualification receipt; record its
actual artifact, revision, interaction results and cleanup outcome separately.

The mobile `station-discovery` plugin uses iOS NWBrowser/NetService and Android
NsdManager for `_station._tcp.local.` services with TXT `v=1` and `transport`.
It returns resolved private host/port hints and optional TXT `appOrigin`, never
credentials or authenticated Station identity. With the default-off dynamic
publication preview, the adapter prefers a valid canonical HTTPS DNS app hint
while retaining private LAN endpoint validation and legacy LAN fallback. A
`transport=https` advertisement (a loopback-only host) is kept only with a valid
`appOrigin` and never falls back to its LAN address and port.
Android requires API 34 for resolver cancellation; earlier
versions report unavailable. iOS declares the exact Bonjour service and local
network usage description. A fixed declared service does not require the
multicast entitlement.

Android 17 first admits the runtime local-network permission without starting a
scan. The native permission callback returns to an explicit **Check again**;
`discover` refuses missing permission. Verify denial and return from that prompt
separately from active browsing: Android's implicit NSD picker pauses the app and
cannot share a foreground scan's lifetime. Earlier Android versions keep their
existing bounded NSD path. iOS `prepare` does not start browsing or request access.

Scans are bounded and cancelled on explicit cancellation, foreground loss and
provider disposal. The adapter validates every result before passing it to the
candidate registry. Selection enters the existing address review and host
approval path, with explicit unencrypted consent when selecting HTTP.
Discovery does not widen server binding or
enable publication; the host's local-operator toggle owns publication.

Unit checks cover adapter filtering, status mapping, late results and cancel
identity. Qualification additionally requires an installed shell to browse a
real host's actual bound listener, exercise local-network permission, cancel,
background and foreground recovery, and complete the intended pairing journey.
iOS simulator compilation and Android builds alone do not establish physical
LAN or permission behavior.

### Same-Station native route admission

The Rust host's `station_profile_refresh_routes` reads authenticated routes at
the saved canonical anchor and admits only published HTTPS app origins with a
matching fresh, credential-free public nonce proof. Nearby hints are not this
authority. Admission stays in host memory for at most ten minutes, bound to the
active binding epoch and profile revision; it does not rewrite the saved endpoint.
See the [route threat boundary](../design/station-routes.md#native-host-authorized-alternate-origins).
Rust fixtures and live host proof requests do not establish native IPC or
physical-shell failover: those remain NOT_VERIFIED until exercised in an
installed shell, including expiry, profile changes and unavailable-anchor recovery.
