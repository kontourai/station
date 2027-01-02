# Native platform capabilities

> **Reading status: native capability architecture with an August support survey.**
> The current [Rust capability report](../../src-desktop/src/lib.rs),
> [JavaScript permissions](../../src-desktop/capabilities/default.json), and
> [dependency manifest](../../src-desktop/Cargo.toml) own build enablement.
> A capability reported enabled means the build can expose it; it is not a
> delivery receipt for a physical device, provider, store, or packaged release.
> The upstream survey below is dated; current native build/release instructions
> live in the [desktop guide](../guides/desktop-build.md) and
> [mobile release guide](../guides/mobile-release.md).

Status: implemented foundation for #58; native release contract for #59 (2026-07-25)

Station is web/PWA-first. The React application talks to exactly one typed
platform boundary at `src-ui/src/platform/native/`; it never imports Tauri
directly or reads Tauri/native globals. The platform factory selects the adapter:
it checks Tauri's official `window.__TAURI_INTERNALS__` runtime marker,
asynchronously loads the Tauri-only adapter and SDK when present, and otherwise
selects the deterministic web adapter. The marker selects an adapter; it is not
an authorization boundary. User-agent inference is prohibited.

## Current Station surface

The boundary reports `enabled`, `disabled`, `unsupported`, or
`permission-required`, and command calls return a typed success, unsupported,
or error result. Tauri's `native_capability_report` command reports its actual
compile target and Station-enabled states. Before that report is read,
desktop-tray remains `disabled` rather than being guessed from the JavaScript
host. After the host reports Android or iOS, the adapter skips the desktop
tray subscription and replay commands. On desktop, subscribing before
draining still lets pending actions replay at the renderer's early mount. The adapter skips a capability id it does not know (a newer shell's),
but rejects the whole report for a malformed entry, a repeated id or a
missing required id; an id the shell omits stays at its initial state.
An older host may omit `channel`; an explicit retired, unknown or malformed
channel rejects the report. A rejected report leaves the profile without a
supported channel or startup mark. A failed refresh clears the cached target
and restores report-derived availability to its initial states; a fresh valid
report may enable those features again. Native host command authorization
remains separate from these availability states.

| Capability | Web/PWA | Current Tauri host | Notes |
| --- | --- | --- | --- |
| PWA share URL intake (`share-intake`) | enabled | disabled: no native host receives shared text | Preserves `share`, `text`, `url`, and `title` query parameters and removes them after delivery. |
| Native host-event bridge | unsupported | enabled | Share intake uses `station://share-received`; separate typed subscriptions handle tray navigation and bundled-server status. |
| Native image share receiver (`image-share-intake`) | unsupported | Android enabled; iOS and desktop disabled | `station-media-intake` receives `image/*` `ACTION_SEND`/`ACTION_SEND_MULTIPLE` and opens the conversation picker. iOS needs a Share Extension that is not built. See [Clipboard images and the share target](#clipboard-images-and-the-share-target). |
| Clipboard images (`clipboard-image`) | unsupported (the room composer uses `navigator.clipboard.read()` on a touch browser) | enabled on mobile; unsupported on desktop | `station-media-intake` reads the system clipboard for the room composer’s **Paste image** action. Reply and start composers use Attach or textarea paste events. |
| Pairing deep link | unsupported | enabled | Release schemes are `station-stable` and `station-nightly`; isolated development configuration uses a generated `station-dev-<suffix>` scheme. The pairing route accepts only `pair?linkVersion=1&clientChannel=<channel>&payload=station-pairing:v1:...`, opens Join for explicit confirmation, and never navigates or fetches a supplied URL. |
| Native relay link delivery | unsupported | iOS source path; other targets unsupported | Separate `station-relay-<channel>` associations deliver public routing metadata and an opaque pending handle. Build enablement and compilation do not qualify installed cold/warm delivery. |
| Nearby Station discovery | unsupported | iOS and Android 14+; Windows and macOS desktop behind the default-off `desktopNearbyDiscovery` setting | Fixed `_station._tcp.local.` DNS-SD browsing returns untrusted private host/port hints. Earlier Android versions and Linux desktop retain QR/manual entry. Bounded foreground scans require the existing access review; compilation and physical behavior require separate verification. |
| Fold geometry | CSS Viewport Segments where the engine has them | iOS 27.1+ (`station-fold`); Android and desktop use the web path | Read-only hinge geometry and posture for foldable displays. Safari 27.1 gates viewport segments and posture behind experimental flags. The iOS shell reads the hinge directly. See [Fold geometry](#fold-geometry). |
| Compile-target report | unsupported | enabled | Rust reports target and Station-enabled state. |
| Haptics | unsupported | enabled on mobile compile targets; unsupported on desktop | Official `tauri-plugin-haptics` (#178). Selection/impact/notification kinds only; preference `hapticsEnabled` (default on). |
| Remote push wakeup | unsupported | build-dependent | Enabled for Android builds carrying all four Firebase values or iOS builds carrying the Live Activity plugin. iOS also checks push signing before offering registration. User opt-in, server registration and provider delivery remain separate. |
| Station service tray | unsupported | report-authoritative | Desktop implementation remains Rust-owned. The renderer may request native menu reveal through one typed command but receives no opener permission, URL, port, or menu mutation authority. |

Desktop startup readiness is also Rust-owned. A sidecar status may carry the
secret-free exact `(generation, instanceId, bootId, apiBase)` observation that
the native host must match after an authenticated identity read; it is not a
credential and does not authorize arbitrary loopback traffic. The pure epoch
authority has overdue-without-restart timeout, late-ticket reveal,
stale-receipt, loss, explicit retry, activation-deferral, and dev bypass
semantics. OS window reveal, startup cover/dialog wiring and physical
packaged-channel proof remain **NOT_VERIFIED**. Readiness does not depend on a window-state
plugin; conditional desktop updater registration is a separate owner below.

Only a native shell loads the [saved Station startup code](../../src-ui/src/platform/native/profileBootstrap.ts).
It restores the device’s selection before the first connection probe. The
browser skips this step.

Native mobile startup uses a 30-second renderer deadline shared by the
[platform bootstrap](../../src-ui/src/platform/PlatformProfileContext.tsx) and
the [pairing controls](../../src-ui/src/components/NativeConnectionStartup.tsx).
The local app name is optional. If the lookup fails or takes more than one
second, the shell uses **Station** for that launch. The capability report,
saved Station list and authorization still share the original deadline.
If a required stage stalls, Station explains the delay and offers **Reload
Station**. A late response cannot open the workspace. Reload starts a fresh
attempt with the existing saved profiles and pairing data. An unpaired device
reaches the welcome screen after the pairing controls load.

The current host does not emit inbound text share events
(`station://share-received`) yet. That event name is a future-compatible
boundary; shared images use the separate plugin path below. PWA share URLs keep
their existing behavior. Pairing deep links are deliberately separate from both
share boundaries.

Both adapters enforce the same 256 KiB text limit before shared content reaches
React state. Rejected native events and host-listener registration failures are
reported through the typed adapter error callback and surfaced to the user.

### Clipboard images and the share target

The [media-intake plugin](../../src-desktop/plugins/media-intake/src/lib.rs) is
registered on Android and iOS only, with one capability file per platform. Both
of its reads return the share payload `{ files: [{ name, mimeType, dataUrl }] }`
defined in [`share-image.ts`](../../src-ui/src/platform/native/share-image.ts).

- **Bounds.** The native code copies the chat-attachment contract: at most
  five images, 5 MiB each, 15 MiB together. Past any bound it refuses the
  whole read with a sentence the web layer shows; it never truncates. The
  type is sniffed from the bytes (PNG, JPEG, GIF, WebP); other types, HEIC
  included, are refused, not transcoded. An unsafe or overlong display name is
  replaced with a generated `pasted-image-<n>` or `shared-image-<n>` name;
  unsafe includes path separators and Unicode control, format (bidi overrides,
  zero-width) and line or paragraph separators. The web adapter validates every
  reply again with `parseNativeSharedImagePayload`, which refuses such a name,
  before it becomes a `File`.
- **Sources.** Android opens a URI only when it is `content://` from another
  app's provider. `file://` URIs and Station's own provider authorities (its
  FileProvider exposes the cache directory) are refused before anything is
  opened, because Station reads them with its own permissions. When Station
  cannot list its own provider authorities, every source is refused.
- **Clipboard (`clipboard-image`).** Android reads the primary clip's image
  URIs through `ContentResolver`, judging each item by its own type, so a clip
  that mixes an image with a PDF pastes the image; iOS reads admitted
  pasteboard representations. An empty clipboard is an empty list. The room
  composer's **Paste image** action calls the native read where
  `clipboard-image` is enabled and `navigator.clipboard.read()` on a touch
  browser, then hands the files to the room's own Attach path.
- **Android keyboard images.** Wry's configured `RustWebView` extension wraps
  the input connection on API 25+ and the system selection-menu callback.
  The media-intake plugin reads the received URI through the same admission
  and image bounds above, then delivers files to the captured reply/start
  composer's paste handler. It drops delivery when that field loses focus or
  changes identity. This does not add an adapter command or automatically send.
  JVM/DOM tests are separate from physical Gboard and image-only system Paste
  acceptance; see [the device sequence](../guides/mobile-release.md).
- **Share target (`image-share-intake`).** Android's generated MainActivity
  carries an `image/*` filter for `ACTION_SEND` and `ACTION_SEND_MULTIPLE`; the
  channel bootstrap (`scripts/apply-android-native-bootstrap.mjs`) restores it
  after `tauri android init`, and gives MainActivity an `onNewIntent` that
  records the intent (`setIntent`) and offers it to the plugin's buffer
  before Tauri forwards it: Tauri forwards a new intent only to plugins
  already loaded, and after process death a share can arrive first. The
  buffer keeps image shares only, and an intent `load` already drained is not
  adopted again when Tauri delivers it. The
  plugin adopts, in `load`, a buffered share as a fresh share or else the
  launch intent's share, and a share delivered to `onNewIntent` (running),
  which alone triggers `sharedImages`; it keeps only the URIs, and
  `take_shared_images` returns the share once, read through the same URI path
  as the clipboard. The action and type are checked before any extra is
  unpacked, and extras that fail to unpack are not a share. A share relaunched
  from Recents is ignored. Taking a share records a hash of the boot count,
  its task and its URIs (the last 16, in app preferences), and a launch
  intent whose share was
  already taken is ignored: Android recreates the activity with the original
  share after process death, and removing the extra only changes one
  process's copy. Sharing the same images again while Station runs is a new
  share. The web layer subscribes first and then takes, as for agent-activity
  launch routes, and opens the picker: an existing conversation, or **New
  chat** in a chosen project through the dock's New chat intent. A share that
  arrives while a picker is open waits for that picker to close. iOS
  `take_shared_images` answers an empty list until a Share Extension exists.

`share-intake` names text shares: the web adapter's PWA share URLs above. It
is disabled on native hosts, which receive no shared text, and it never gates
image intake; the web adapter reports `image-share-intake` unsupported, so
`takeSharedImages` is `unsupported` there.

### Text-selection Cite

The media-intake plugin also adds a **Cite** item to the system
text-selection menu: first in Android's floating selection toolbar and first
in the iOS edit menu. The page owns every decision about what is citable,
and what the item says, through
[`cite-menu.ts`](../../src-ui/src/platform/native/cite-menu.ts):

- **Availability.** The page reports whether its current selection is citable
  with the plugin's `set_cite_available` command (`{ available, label }`).
  The command is in the
  plugin's default permission, which the per-platform capability files grant
  to the bundled app origin only. The native side offers Cite only while the
  last report is true, the webview is on the app origin and the selection is
  read-only: the system offers Copy but neither Cut nor Paste. An editable
  field or a bare caret never shows it, whatever the page reports. A changed
  report rebuilds an open menu (Android invalidates the action mode; iOS
  reloads the visible edit menu). Android forgets the report when the WebView
  detaches. The page withdraws Cite while the selection is changing and
  reports again once it has been still for 350 ms. It does not wait for the
  finger to lift: after a selection-handle drag iOS WebKit delivers a
  `touchstart` but no `touchend` or `touchcancel`, and the menu shown after
  the drag lacked Cite until the next tap.
- **Label.** The same report carries the item's label from the page's locale
  catalog, and a new label is sent even when availability did not change.
  Both shells use it only when it is one non-empty line (no control
  characters or line or paragraph separators) of at most 40 Unicode code
  points after trimming, and otherwise show "Cite".
- **Order on Android.** The framework's floating toolbar always sorts the item
  with id `android.R.id.textAssist` (the text classifier's smart action, such
  as Translate) first, whatever its menu order. While Cite is shown, that item
  is replaced by a copy under another id with the same group, order, title,
  icon and intent, placed after Cite. A tap on the copy is passed to Chromium
  as its original item. When Cite goes away, the original id comes back. The
  smart action keeps working; a smart action that is not first shows no icon.
- **Tap.** The shell evaluates an origin-guarded script that dispatches
  `station:native-cite` on `window`. Android finishes its action mode only
  after that script returns, because Chromium clears the DOM selection when the
  mode is destroyed; WebKit keeps the selection when its menu closes. The page
  reads `window.getSelection()` in its listener.
- **Keyboard on Android.** The page then puts the caret after the new anchor
  in the composer, but Chromium raises the soft keyboard only for a focus that
  follows a touch on the page, and a native menu tap is not one. So a Cite tap
  that dispatched arms the WebView for two seconds: the first editable field
  the page focuses in that window, seen as the input connection Wry's
  generated `onCreateInputConnection` override opens, gets
  `InputMethodManager.showSoftInput`. The window is used once, and is
  forgotten when the WebView detaches or after a stale tap that dispatched
  nothing. No page command is involved.
- **Keyboard on iOS.** WebKit likewise starts an input session for a
  programmatic focus only while the person is interacting with the page, so
  the composer was focused with no keyboard. WKWebView has no public setting
  for this. The plugin becomes the webview's input delegate (the
  `_WKInputDelegate` SPI, set through `_setInputDelegate:`) and answers
  WebKit's `_webView:decidePolicyForFocusedElement:`: Allow for the first
  focus within two seconds of a Cite tap while the webview is on the app
  origin, and Auto (WebKit's own rule) for every other focus. The window is
  used once. Nothing is installed when the SPI is missing or another input
  delegate is already set; Cite then still focuses the composer, without the
  keyboard. No page command is involved. This is private API: App Review
  may reject a build that carries it, in which case this hook is reverted
  and the keyboard again waits for a tap.
- **Detection.** The plugin's init script defines a read-only
  `__STATION_NATIVE_CITE_MENU__` marker so the page can tell synchronously that
  this shell carries the hook. The marker selects UI and authorizes nothing.
- **Mechanism.** Android composes the item into the same `startActionMode`
  wrapper Wry's generated `RustWebView` override already calls for image
  paste. iOS adds it in `buildMenu(with:)` for the `UIMenuSystem.context`
  builder, installed on the Tauri webview's own class only.

JVM tests cover the Android placement, label, availability, dispatch and
keyboard-window rules. The iOS plugin has no test target (its Swift package
builds only inside the generated Xcode project). They do not prove the
rendered toolbar, the keyboard appearing, or the iOS edit menu; those need
device evidence. On an iOS 27.2 simulator (2026-12-21) the edit menu showed
Cite after a long-press and after a handle drag, a Cite tap raised the
keyboard with the caret after the new anchor, and a timer focus on a fresh
launch still raised no keyboard.

### Nearby Station discovery

The [native adapter](../../src-ui/src/platform/native/connectionDiscovery.ts)
registers only after the trusted platform profile establishes a mobile, Windows
or macOS Tauri host. Desktop independently checks the selected authorized controller's
default-off `desktopNearbyDiscovery` setting (formerly the `desktop-nearby`
preview) before preparing or browsing; the entry
point is offered only after a visibility check (native `prepare`, which opens no
sockets) admits it when the hosting surface opens or the selected Station changes. Its shared
Windows/macOS [native browser](../../src-desktop/plugins/station-discovery/src/desktop.rs)
uses `mdns-sd` with a five-second browse window, up to 1.5 seconds for shutdown
confirmation, and at most 32 private/link-local IPv4 hints. Unconfirmed shutdown
blocks another scan until restart. The [station-discovery plugin](../../src-desktop/plugins/station-discovery/src/lib.rs)
uses iOS NWBrowser/NetService and Android NsdManager on mobile, accepts TXT `v=1` and an
HTTP(S) transport, and returns validated private host/port hints. Cancellation,
backgrounding and provider disposal cancel the exact scan; the registry ignores
late or replaced-provider results. The outer deadline is 18 seconds. iOS declares
the exact Bonjour service and local-network usage description; this fixed service
does not require a multicast entitlement. Android resolver cancellation requires
API 34, while the application's earlier supported versions keep QR/manual paths. Android 17's local-network permission is admitted by a separate
`prepare` command before a scan is owned. The permission prompt may pause the
Activity; after returning, the user checks again. `discover` refuses ungranted
permission, and active scans still cancel on hide or pause.

Host publication is separately opt-in and currently private-IPv4-only. Discovery
creates no trust, credentials, saved profile, browser navigation or Tailscale
inventory. Selecting a LAN HTTP result enters exact-origin unencrypted consent
and host approval. QR invitation creation still requires reachable HTTPS.
See [native shell verification](../guides/native-shell-verification.md#nearby-station-discovery)
for installed-shell and physical-network evidence requirements. The source and
unit checks do not qualify permission prompts, real mobile discovery or background
recovery.

With the default-off [dynamic publication setting](station-routes.md#dynamic-https-publications-preview),
the native adapter may offer a canonical HTTPS DNS `appOrigin` TXT hint after
validating the resolved private LAN endpoint. This is still untrusted discovery:
it neither admits a saved credential to that origin nor changes host approval.
The [native host route-admission command](station-routes.md#native-host-authorized-alternate-origins)
uses authenticated canonical-anchor publications, normal TLS and fresh proof
comparison separately. Its temporary admission does not alter the canonical
profile endpoint or confer new Device permissions.

### Fold geometry

The [station-fold plugin](../../src-desktop/plugins/station-fold/src/lib.rs)
reports where a foldable iPhone's display divides, for layouts that keep text
off the crease. Its [Swift half](../../src-desktop/plugins/station-fold/ios/Sources/StationFoldPlugin/StationFoldPlugin.swift)
reads two iOS 27.1 seams: `UIView.reservedRegionsOfKind:` with
`UIViewReservedRegionKind.divisionRegionKind` (the crease, in the WebView's
coordinates, including the system's interactive margins), and
`UIHingeInteraction` (hinge status and angle, and the one callback that fires
when Book becomes Open flat at an unchanged size). Both are looked up through
the Objective-C runtime because the hosted iOS builds use an SDK that predates
them; where they are absent the plugin reports `supported: false`.

`plugin:station-fold|state` answers `{ revision, supported, hinge?, regions,
viewport }`; the `change` event is a nudge to read it again. It controls
nothing and carries no identifiers.

A cold launch on a device that is already folded is the case to protect. The
plugin's first reading precedes UIKit's first hinge update, so it carries no
hinge and no region, and the posture never changes afterwards. Therefore
`state` always answers a fresh reading, never a cached one; the plugin also
re-reads on scene activation and trait changes and 0.25, 1 and 3 seconds after
install, emitting `change` when the reading moved. The page, for its part,
asks again 0.25, 1, 3 and 8 seconds after install (and on every resize) until
a reply carries a hinge reading, so a missed or unregistered subscription
cannot leave it on the launch answer. The crease is matched against the
WebView bounds the plugin reported, not the page's possibly unsettled
`innerHeight`. That decision lives in the UIKit-free
[`StationFoldCore`](../../src-desktop/plugins/station-fold/ios/Sources/StationFoldCore/FoldReading.swift),
whose host tests run with `STATION_FOLD_HOST_TESTS=1 swift test` in
`src-desktop/plugins/station-fold/ios`; no hosted lane runs them yet. The WebView side is one store,
[`foldStore`](../../src-ui/src/platform/fold/foldStore.ts), fed by
[`foldSources`](../../src-ui/src/platform/fold/foldSources.ts). It asks the
plugin only once the page's own platform resolution (the profile's one
capability report) names iOS, so desktop and Android are never asked and no
second report is requested; reads coalesce to one in flight plus one trailing
read. The native reply then wins whenever the shell answers, and otherwise CSS
Viewport Segments (with the Device Posture API's `continuous` read as flat)
decide. The shell loads the reader at startup. A browser loads it when it
reports two segments, including after resize, posture change or returning
to the page. With [Safari 27.1](https://webkit.org/blog/18486/webkit-features-for-safari-27-1/)
at its default settings, Station uses the window size and touch input.
The store publishes
`data-fold-posture` and `data-fold-axis` on `<html>` and the
`--station-hinge-x|y|width|height` properties; [responsive UI](../guides/responsive-ui.md#foldable-displays)
owns how layouts use them.

The iPhone Duo simulator (iOS 27.1, 2026-11-04) reported a 40pt vertical
division at x 455.5 in Book (hinge `partially-open`, 90°), the same region with
`fully-open` at 180° when open flat, a horizontal one in Laptop, and no region
on the cover display (Closed, Tent). Those replies are the
[test fixtures](../../src-ui/src/platform/fold/__tests__/nativeFoldFixtures.ts).
A physical device remains **NOT_VERIFIED**.

### Requester consent for analytics and Project sharing

[The analytics requester adapter](../../src-ui/src/platform/native/requesterConsent.ts)
and [the sharing adapter](../../src-ui/src/platform/native/accountSharingConsent.ts)
select the browser popup or native requester-session path. Sharing presentation
stays private to the lazy Settings feature, avoiding a shared Home preload
with analytics; both use the same native platform adapter. Browser review opens
from the user's action, detaches its opener, and uses the separate consent
origin. Native review uses the host's existing consent-dialog capability; that
capability alone grants no decision authority.

[The native requester owner](../../src-desktop/src/native_requester_consent.rs)
captures a transaction cookie only from the known analytics approval creators
and the Project sharing setting's `PUT /api/operator/account-sharing` response
(`202 Accepted`). The sharing confirmation's browser URL can name the default
HTTP consent listener, which is normally bound to loopback. Native review never
navigates to that URL: it sends the captured transaction secret only to the
active authenticated API origin's native consent routes and displays the
canonical review in OS chrome. A different review hostname is still refused.
Pending custody is bounded, expiring and bound to the active profile, API origin
and request ID. The secret and render nonce remain in the host. Generic native
HTTP cannot relay consent routes or supply the requester-secret header, and the
requester flow cannot fall back to operator consent. The server rechecks the
exact transaction's requester session and unchanged target. Profile switching,
expiry or revoked authority must refuse the decision rather than substitute a
new identity. The host reports `consent_decision_uncertain` when a sent decision
has no clear answer. Settings shows only the codes it knows mean nothing was
decided, and reconciles for any other failure.

Route and adapter controls do not qualify Rust compilation, OS dialogs, physical
mobile behavior or installed releases. See [source approval](../guides/monitoring.md#source-approval-review)
and the separate native-shell evidence requirements.

### iOS relay URL intake

The [native intake owner](../../src-desktop/src/native_relay_link_intake.rs)
admits only the closed `station-native-relay-link/v1` envelope in
`station-relay-<channel>://relay#relay-link=<base64url JSON>`. Decoded JSON is
bounded to 16 KiB. Production origins must be canonical HTTPS; an actual
debug/development receiver also admits exact numeric loopback HTTP. The link
either carries public route intent or wraps the existing installation-bound
native v2 invitation. Application origin remains an untrusted routing hint.
Opening a link does not save or select a route, approve a surface or Station
key, authenticate a person, approve a Device, or grant Project/compute access.

The [iOS public delegate owner](../../src-desktop/src/native_relay_ios_launch.rs)
captures cold launch options and consumes relay URLs before Tao's warm parser.
It forwards pairing and unrelated URLs to their original callbacks. The generic
deep-link runtime plugin is not initialized on iOS; its build-time generator
still owns pairing configuration. [The app build owner](../../src-desktop/build.rs)
adds the separate relay association only to iOS. Android retains pairing and
does not register a relay-secret association.

These commands are registered in both host dispatch tables, with main-app
origin checks on operations. Registration does not enable link intake on other
platforms:

| Command | Input | Public result |
| --- | --- | --- |
| `station_native_link_delivery_mode` | None | `station-owned` on iOS; `plugin` elsewhere |
| `station_native_pairing_link_take` | None | Pending pairing URLs for the separate pairing parser |
| `station_native_relay_link_take` | None | Public delivery or rejection metadata; no invitation secret |
| `station_native_relay_link_cancel` | Pending handle | Clears pending custody and fences continuation |
| `station_native_relay_link_begin` | Pending handle, saved profile name and exact update timestamp | Existing independently unapproved Station-key candidate |
| `station_native_relay_link_redeem` | Pending handle, saved profile name, exact profile revision and update timestamp | Existing structured routing-grant result |

`station://native-relay-link` carries the same secret-free delivery DTO. A
subscriber registers before draining launch delivery; `take` can recover public
metadata for the same still-pending handle after an interrupted consumer.
Cancellation and expiry remove that handle. Expiry clears host custody; it does
not emit a separate expiry event. Consumers use the published deadline and host
currentness checks rather than treating stale displayed metadata as admission.

The host keeps invitation bytes in bounded zeroizing memory until explicit
redemption, cancellation, supersession or expiry. New link mutation arguments
carry only opaque handles. The secret is not placed in renderer events, saved
profiles or notifications; this does not promise erasure of OS-owned transient
URL objects. A bound invite still needs the existing public-proof/operator
surface approval and independent full Station key/code comparison. Cancellation
before trust precommit prevents a new trust write; cancelling routing does not
revoke a Station key already explicitly committed by the user. Late routing
grant results retain the existing exact-grant retirement/quarantine path.
Compilation and focused host tests do not establish installed iOS delivery,
mobile storage behavior or a completed collaborator journey.

## Desktop input activity

The optional `audio-input-activity` report entry advertises `permission-required`
when the host can query local metadata. Missing entries disable the SDK feature.
The [desktop activation adapter](../../src-ui/src/platform/native/tauriPluginActivation.ts)
supplies the ports only to locally installed in-process bundles. Web, mobile,
remote profiles, frames and drafts receive no activity port. In-process code
shares the main window's trust domain. The native dialog therefore names Station
and loaded apps together. An asserted plugin ID cannot isolate that code.

The [native command](../../src-desktop/src/audio_activity.rs) checks the main
window and requires an affirmative dialog for each new watch. The opaque grant
expires after 90 seconds without a sample. The [SDK adapter](../../src-ui/src/platform/native/audioActivity.ts)
requests a snapshot about every two seconds, releases the grant on cancellation
and forwards only browser and communication input flags. It opens no audio
stream and sends no device, process, tab or meeting identifiers to the plugin.
Recording and device notifications require their own choices.

- [macOS](../../src-desktop/src/audio_activity/macos.rs) uses Core Audio process
  input activity where that property exists.
- [Windows](../../src-desktop/src/audio_activity/windows.rs) reads active shared
  capture sessions. Unattributed and shared WebView processes are omitted.
- [Linux](../../src-desktop/src/audio_activity/linux.rs) checks the user's local
  [PipeWire graph](../../src-desktop/src/audio_activity/linux/pipewire.rs) with
  `/usr/bin/pw-dump` or uses `/usr/bin/pactl` with JSON support on PulseAudio.
  Only running device sources count. Filtered or virtual inputs can be missed.

The flags are hints. App names can be spoofed, unknown apps are ignored and
muting can interrupt the signal. No access decision may depend on this data.

## Least privilege and threat boundary

`src-desktop/capabilities/default.json` grants the typed event bridge plus the
listed app-name, window-drag/maximize, notification, haptics, and deep-link
operations. The [source gate](../../scripts/native-platform-boundary.mjs)
checks explicit updater and process grant declarations in the desktop
capability manifests, the desktop root's Tauri configuration files, and its
optional `permissions` subtree when present.
Files it scans for these declarations must be JSON. Resolved Tauri ACL
coverage, including plugin permission sets and generated packaging overlays,
is tracked in #3864.
Application commands registered by the Rust host remain outside
the plugin permission surface. The manifest no longer grants `core:default`,
`shell:allow-open`, or `shell:allow-execute`. The Rust host opens the
tray's validated local Station UI or the API docs launcher on the verified
loopback server. The launcher redeems a single-use sign-in capability, then
opens authenticated Swagger UI at `/ui` or the OpenAPI document at `/doc` in
production. A separate `open_external_link` command admits user-clicked HTTPS
URLs without embedded credentials through the OS opener. The renderer's menu-reveal request carries no URL. The
plugin's default JavaScript link interception is disabled, and that Rust-owned
behavior is not a reason to expose generic shell or opener commands to the
webview.

Under Chat workspace, the desktop main window can ask
[`station_checkout_open`](../../src-desktop/src/checkout_open.rs) for file
managers and editors at known install paths. The
[adapter](../../src-ui/src/platform/native/checkoutOpen.ts) receives names
and IDs. The host requires a running local Station matching the active native
origin and asks the person to confirm the absolute folder and destination.
It checks the origin again and verifies the directory before passing the
folder as one argument to the selected application. The prompt authorizes
that folder. The host does not independently verify Project membership.
Web, mobile and remote connections keep the in-app Files action.

The former external-auth command and research-window command were removed. In
particular, Station no longer combines a user PIN and `AUTH_COMMAND` into a
shell-interpolated command. The native host now owns a credential broker: platform keyrings retain Station
bearers and Rust performs bounded authenticated requests without returning
bearer values to the WebView. That source boundary is not physical-device
qualification of every platform store.

Native broker grants have a host renewal command and a saved-route supervisor
composed by [ApiBaseProvider](../../src-ui/src/contexts/ApiBaseContext.tsx) on
desktop and mobile. They maintain already approved, redeemed routing grants
while the renderer is visible; renewal grants no application, Device, account
or Project authority. The separate [selected-route owner](../../src-ui/src/platform/native/nativeRelayConnectionOwner.ts)
and [fresh enrollment ceremony](native-relay-enrollment.md) supply those distinct
source paths. See the [broker lifecycle contract](../guides/self-hosted-broker.md#native-routing-grant-foundation-v2).

The static `native-platform:ratchet` checks native adapter access and
credential-hydration references in tracked TypeScript and TSX under
`src-ui/src`, excluding `__tests__`. It separately checks the named Connect
connection-list component for the manual credential guard. The gate reports
the source roots and file counts it inspected.

<a id="desktop-application-signaling-commands"></a>

### Native application signaling commands

Desktop and mobile hosts register main-window-only commands for public binding metadata and
the separate host-owned native application peer. The existing
`station_native_relay_application_binding` command remains the source of the
saved profile's public scope, client surface and approved Station trust view.
The peer commands in the [native peer owner](../../src-desktop/src/native_application_peer.rs)
are:

| Command | Caller input | Result |
| --- | --- | --- |
| `station_native_application_peer_prepare` | Saved profile name and exact profile revision | Versioned opaque peer handle, host nonce, client connection ID and expiry |
| `station_native_application_peer_open` | Peer handle and bounded offer SDP | Peer expiry |
| `station_native_application_peer_read` | Peer handle | Versioned answer, Station proof and expiry after host transcript verification |
| `station_native_application_peer_sign` | Peer handle and exact method, path and bounded body bytes | Versioned native Device request proof |
| `station_native_application_peer_close` | Peer handle | No result |

The host derives authority from the selected profile, approved Station trust,
current Device receipt and existing routing custody. The renderer supplies no
broker URL, bearer, key, nonce, Project authority, proof claims or audience.
Uncertain `open` results are recovered by reading the same handle; the client
does not open a second peer. The adapter is separate from diagnostic signaling.
Connect verifies the Station proof before applying the answer, then uses the
host signer for bounded per-request Device proof. Station composes this in its
[application runtime](../../src-ui/src/platform/native/nativeRelayApplicationRuntime.ts)
for an explicitly selected native saved route. Its read surface is limited to
Station health, authority and member Project/shared-work reads; fixed account
challenge/exchange/revoke and invitation acceptance are separate control leaves.
The separate closed management inventory adds relay setup/invitation/Device
decisions and Project access administration without granting terminal, Agent
or Task publication writes. For relay management, the account-bound gate admits
only exact native leaves with current Device/account proof and separate
`relay:manage`; credential-only account-bound Devices remain refused on those leaves.
The independent [personal analytics leaves](../guides/monitoring.md#connect-a-personal-source-in-insights)
require a person-bound Device, matching current account session and
`orchestration:read`; this exception does not qualify native analytics transport.
Capabilities are neutral false without management authority. Account
continuation and Project membership remain independent. A mounted
consumer is not proof of a completed fresh native or physical Project journey.

Rust verifies the exact Station-signed nonce, connection identity, offer/answer
digests and both DTLS fingerprints. It owns transcript state and one proof per
handle, not browser RTC connectivity. The handle/nonce exist before network open;
owner/epoch changes, replay and expiry refuse. Read deadlines can shorten but
cannot extend prior polling deadlines, and the adapter retires expired handles.

The source adapter and focused tests do not establish executed Tauri IPC,
packaged-platform behavior, physical-device qualification or a completed
authenticated Project journey. The account proof-key vault below also remains
separate from account sign-in and enrollment.

<a id="desktop-account-proof-key-foundation"></a>

### Native account proof-key foundation

The [account proof-key vault](../../src-desktop/src/native_account_proof_key.rs)
is included in desktop and mobile builds. The vault remains Rust-internal; the
[account operation owner](../../src-desktop/src/native_account_operations.rs)
reaches it through six main-window commands, with no raw signing IPC. The
[production account bridge](../../src-ui/src/platform/native/nativeAccountSessionBridge.ts)
composes those commands with the selected encrypted native application owner;
the [account panel](../../src-ui/src/views/connections-hub/RelayRouteProfiles.tsx)
is its ordinary UI caller. This source composition does not qualify fresh
onboarding or a physical device.

The vault uses a separate OS-keyring service and account namespace from the
broker routing proof key. Its owner binds the app identifier, channel, client
instance, Station and approved Device IDs. Restore and signing require an exact
owner match and rederive the public JWK and thumbprint from the stored private
key. Missing, corrupt or unavailable keys refuse those operations; there is no
plaintext fallback.
Create, restore, replace, revoke and ES256 signing remain explicit Rust methods.
This is software-key custody: Rust holds decoded private bytes while signing.
Owner construction validates identifiers; it does not establish Device approval
or account authority, and the signer itself does not validate a request protocol.

`station_native_account_challenge_prepare` restores or creates the independent
account key for the reconciled host Device owner and returns its public key,
fixed challenge body and opaque handle. `station_native_account_exchange_prepare`
accepts closed opaque challenge data and local username/password credentials;
Rust derives identity, hashes, JTI and time and returns the complete exchange
body and matching proof header. `station_native_account_request_headers` accepts
opaque native continuation data and only the canonical GET/HEAD health and
member-read inventory. `station_native_account_management_headers` prepares
GET/HEAD/POST proofs only for the closed relay-management and Project access
management leaves; it does not widen the generic read operation.
`station_native_account_accept_invitation_prepare`
accepts one canonical invitation token for its fixed POST leaf;
`station_native_account_revoke_prepare` prepares only the empty-body native
revoke leaf. No caller-supplied audience, Device, surface, hash or signing bytes
reach these operations.

Sixteen process-local contexts are bounded to fifteen minutes and the current
grant lifetime. Preparation exposes its actual `contextExpiresAtMs`; the SDK
captures it once and clamps the continuation/public scope to the earlier
host/server expiry. A delayed sign-in cannot extend that host context. One exchange consumes a context before signing; challenge IDs
remain consumed for the full host challenge window independently of shorter
untrusted expiry hints. Current profile, Device/epoch, trust, grant and binding
are checked through the shared live-owner callback. Effective challenge or
continuation expiry and the actual account key are checked again after key/sign
waits before a result returns. Refusal preserves the key. An existing account-bound
paired Device and approved native Device binding are server prerequisites;
that Device can come from existing pairing or the separately acknowledged
[native enrollment ceremony](native-relay-enrollment.md). The account operation
does not itself bootstrap a Device or an unsupported provider.

The source includes memory-backend tests and an opt-in macOS Keychain test.
Unit checks do not establish IPC, account continuation, mobile custody or
packaged/device behavior; those require separate integration and platform evidence.

<a id="desktop-device-proof-key-foundation"></a>

### Native Device proof-key foundation

The [Device proof-key vault](../../src-desktop/src/native_device_proof_key.rs)
is also shared across native targets and remains Rust-internal. Its keyring service and record prefix
are separate from the account and routing vaults. Its exact owner adds a random
Device binding UUID to the app, channel, client instance, Station and Device
IDs. A shared [private custody core](../../src-desktop/src/native_proof_key_core.rs)
preserves the account record format and implements both vaults' storage and
ES256 operations.

The vault remains Rust-internal. A main-window-guarded
`station_native_device_binding_candidate` command in the
[native relay owner](../../src-desktop/src/native_relay_redemption.rs) returns
only the public candidate descriptor. Under one locked profile-store snapshot,
the selected relay-route profile supplies Station, trust, grant and surface;
the separately host-authorized profile supplies the active paired Device. They
must share the same store revision, client instance and exact Station origin.
The [candidate manager](../../src-desktop/src/native_device_binding_candidate.rs)
persists that owner snapshot and a provisional binding ID in a private
Keychain namespace before creating the Device proof key, then returns only the
public JWK and thumbprint. It retains the initial Device-authorization epoch
for provenance and resumes the same key after reauthorization, while keeping
the profile revision, Station, Device, trust, route and surface exact. No
renderer caller currently uses this command. It does not submit operator
approval, reconcile a server receipt, bind a peer session or sign a request. A
key and owner tuple do not establish operator approval. Server-side Device
authorization exists in the opt-in pilot; the separate native peer owner now
supplies fixed request-signing IPC for a reconciled approved Device. A fresh
packaged or physical Project journey remains a qualification requirement. The software key is decoded
inside Rust for signing; this is not hardware-backed non-exportability.

The separate main-window command `station_native_device_binding_self_receipt`
loads an existing candidate and reads its fixed Station receipt URL through the
native HTTP owner. It accepts only the saved profile and expected revision;
the bearer stays in Rust. One process-wide nonblocking guard prevents overlapping
reads from overwriting newer observations. The HTTP exchange has a 45-second
deadline, including capacity wait, and a 4 KiB response limit. Receipt-only
global and body budgets leave ordinary HTTP and open-ended SSE behavior unchanged.

After HTTP, profile and authority locks cover owner revalidation, receipt
validation, the Keychain observation write and result construction. The current
host authorization epoch is separate from the Device proof binding UUID. A
matching receipt reports `current` or `not-current`; only the closed versioned
404 response records `not-found`. Transport failure or the versioned unavailable
response may return a prior observation with `source: cached-observation` and
its original timestamp. A prior positive observation is labeled
`previously-confirmed-current`, never fresh `current`. Missing, malformed,
mismatched or unavailable readback preserves the candidate and key. The peer and
account operation owners require a positive observation bound to the current
owner/epoch; ordinary route-selection UI does not automatically invoke this command.
Source and Rust/HTTP fixtures do not establish an executed native IPC or packaged journey.

<a id="desktop-paired-device-identity-custody"></a>

### Native paired-Device identity custody

The [Device custody owner](../../src-desktop/src/native_device_custody.rs) keeps
a versioned companion beside the existing bearer in a separate OS-keyring
namespace. The authenticated pairing exchange captures the Device ID and kind
in host-held pending state. The companion binds the native app and channel,
credential reference, bearer digest, exact origin, Station and client instance.
Neither the bearer nor its digest is returned to the renderer.

The Rust-internal resolver holds the profile-file lock and checks the current
authorized profile, revision and epoch against the bearer and companion.
Missing, malformed or mismatched metadata refuses Device identity resolution;
ordinary legacy HTTP credential use remains independent. This establishes no
Device-key approval, account or Project authority and exposes no signing IPC.

Credential retirement records durable, profile-scoped intent before a profile
removal or replacement. Public and cold-start retries permit cleanup only,
check the original credential digest and refuse an intervening replacement or
reauthorization. An unreadable legacy entry without a trustworthy digest stays
quarantined for manual removal. Its journal entry can be released only after
both owned keyring entries are confirmed absent, without attempting deletion.

Pending pairing handles remain process-memory state; they do not survive a
crash. Cold observation of a completed profile and retirement recovery are
separate from unfinished pairing recovery. Mobile pairing commit, selection,
deletion, profile removal and cold cleanup use the same custody and retirement
owners as desktop. Mobile metadata stays in the application's private config
directory and retains its existing mobile lock protocol; desktop process-birth
ownership is not substituted. A compound Device capture receives the already
locked profile path, so it does not retake mobile's genesis lock.

The shared [secret entry](../../src-desktop/src/native_secure_entry.rs) selects
the OS-backed mobile store separately for each namespace. iOS writes use
`AfterFirstUnlockThisDeviceOnly`. Foreground reads distinguish a missing item
from locked or unavailable storage; a background convenience read cannot turn
those failures into absence. These settings and software-key custody do not
establish hardware non-exportability or physical background/lock behavior.

On September 30, 2026, source
`c8f4f46d043674770b67cf26f41f541433a74de9` compiled, packaged, installed and ran
as the isolated `io.kontourai.station.dev.instance` application on an iOS 26.5
simulator. Its executable SHA-256 was
`e74a0cd8f345c51b80e7fd2f47646b56e5194e6e393c1b6671bf109dcd38bdbe`.
Actual main-WebView IPC observed `tauri://localhost`, iOS and the development
channel. It completed independently compared Station-key approval, host-held
routing-grant redemption, a real account-bound Device pairing exchange, the
requires-auth → bearer-and-companion → configured transaction, and host active
selection. Device candidate capture matched the pairing Device and completed in
414 milliseconds; exact operator approval and the authenticated Station
self-receipt returned `current`. No bearer was returned to the renderer.
The stale profile revision refused, and local credential deletion completed.

The first receipt qualifies paired bootstrap and custody using a synthetic local
account and the real source runtime. A later revocation attempt reached an
expired five-minute fixture process, and the prepared full Project run then
failed its startup prerequisite under host resource exhaustion. Neither failure
is counted as a passed application scenario.

A separately recorded full run reused that same installed iOS simulator
executable and the existing native account/RTC acceptance helper. Its isolated
Linux Station/Pion/TURN runtime used clean source
`f5eda517106a4547d1934e841f0fca25e4785655`; explicit SSH TCP forwards exposed
only fixture-owned loopback endpoints to the simulator. Real Keychain/IPC and
the account provider completed protected Project read (200), fresh-peer
reconnect (200), account revocation (401), reauthentication (200) and Device
revocation (403). Every read recorded a fresh host peer, a selected relay pair,
relay candidates in the offer and zero direct Project HTTP attempts. Successful
reads contained the expected Project; revoked reads contained no Project payload.
Both account challenge/exchange pairs returned 200 and passed their closed
version, target, Device and surface checks. Owned profile/grant cleanup returned
an empty profile store; the runtime stopped, its TURN container disappeared,
and the three owned SSH forwarders closed.

This qualifies the development iOS simulator and that SSH fixture topology.
It does not qualify ordinary native onboarding, fresh relay-only enrollment,
signed or physical iOS Nightly, public TLS/TURN/NAT reachability, a hosted service,
or physical two-human use. No timeout increase or CSP relaxation was used.

A newer development iOS simulator build/install receipt names source
`99b6eec01dda1d7149816678f0d8e395725267f3`, application
`io.kontourai.station.dev.instance` on the `dev` channel, and executable SHA-256
`c1d16b63032c3e47808191cef5a420462f3391d97d72fa28584dd1b5901cba3d`.
It built, installed and opened on October 1, 2026. The actual Station manager
now renders **Set up a broker route**, whose click opens the real
[relay profiles](../../src-ui/src/views/connections-hub/RelayRouteProfiles.tsx)
through [the Station manager entry](../../src-ui/src/components/OnboardingGate.tsx). This
proves that entry was reachable on the exercised simulator build; it proves no
fresh enrollment, public application traffic or physical Nightly operation.
See the [shell verification evidence](../guides/native-shell-verification.md).

Source tests and the macOS Keychain roundtrip do not establish
physical-device Project access.

### Pairing deep-link threat review (archive#1957)

The `tauri-plugin-deep-link` association uses the custom channel-specific scheme
configured for a native build. On its `pair` route, the adapter accepts exactly
one each of `linkVersion`, `clientChannel`, and `payload`: no credentials, URLs to open, arbitrary paths,
fragments, duplicate fields, user info, or ports are accepted. The value must
pass the same `station-pairing:v1:` decoder used by the QR scanner, including
offer expiry, scope, and HTTPS/loopback endpoint validation. The link merely
prefills a Join review screen; the user must explicitly choose **Connect** before
Station sends any network request. It does not enable generic share intake,
webview navigation, opener permission, or a new credential transport.

The same scheme also has a separate Rust-owned `open-browser` route. Its
optional `origin` must be a credential-free
HTTP loopback origin at the owned UI port, without a path beyond `/`, query or
fragment. The check admits the listed loopback aliases at that port; it does
not require the original hostname spelling. The host obtains the
launcher bootstrap through its local consent boundary: host enrollment's
`browser` purpose over the pinned listener for a home with a host identity,
with no fallback, or the per-boot secret's mint for a home without one; this route is not a
pairing payload and the pairing adapter excludes it.

## Upstream support versus Station enablement

This matrix is a planning input, not a promise to users. “Upstream” means the
official Tauri v2 support table; “Station” means the code and manifest in this
repository today. A supported upstream plugin is not enabled merely because it
exists.

| Upstream Tauri capability | Official support boundary | Station state |
| --- | --- | --- |
| Deep linking | Schemes are build-time configuration, not runtime registration. | The pinned `tauri-plugin-deep-link` admits the reviewed pairing and owned-local-browser routes above; generic share intake remains disabled. |
| Local notifications | Supported across listed Tauri targets. | enabled, but cannot wake a frozen or closed mobile app. |
| Single instance | Desktop only (Windows mutex, Linux session D-Bus, macOS `/tmp` Unix socket keyed on the app identifier). | the pinned `tauri-plugin-single-instance` with the `deep-link` feature, registered as the first plugin so a second launch exits before any other plugin or setup side effect (one benign pre-builder log-dir write probe still runs) and its argv (a pairing URL on Windows/Linux) is forwarded to the running app; a foreground second launch requests activation of its existing window, while a background launch does not (archive#2904). Best-effort, not a hard mutex — the home-scoped sidecar claim remains the cross-surface guard. Known limits, accepted: a squatted macOS socket is an availability-only concern — the squatter also sees the launching process's argv/cwd, but no pairing secret transits argv on macOS (Apple Events); an unisolated `tauri dev` using the installed app’s identifier can activate that app instead of starting a separate one; isolated development configuration uses its own identifier. |
| Remote push | Platform support requires FCM on Android and APNs on iOS. | Build-dependent enablement as above. See [notification delivery](notification-delivery.md) for payload, opt-in and recorded qualification scope. |
| Updater | Desktop only; mobile is unsupported. | Rust registers it only when the desktop build has usable updater configuration, and the native shell owns check, download, install and restart (`src-desktop/src/desktop_update.rs`, #3851). No capability grants the webview updater permissions; it reads the native state and calls the desktop-update commands. This is not proof an update feed or signed release is available. |
| Dialog | The original survey recorded partial mobile support. | Enabled for Rust-owned consent dialogs; this does not expose a generic JavaScript file picker. |
| File system | Mobile is partial/sandboxed. | disabled. |
| Opener / shell | Platform behavior remains target-specific. | Rust-owned tray and reviewed external-link commands use the opener on desktop/mobile; JavaScript link interception and generic opener permissions remain disabled. |
| Process | Desktop only. | Registered by the desktop host, but no capability manifest grants the webview its permissions (#3851); the native updater restarts through the Rust app handle. |
| Credential storage | Platform-specific OS stores. | Host-owned pairing capture, credential persistence and request brokering are implemented. No fallback to a plaintext store is implied; runtime/device qualification remains separate. |
| Clipboard | Mobile supports plain text only. | The official plugin is not used. Station's own `station-media-intake` plugin reads clipboard images on mobile (`clipboard-image`); it never writes the clipboard. |
| Autostart | Desktop only. | disabled. |
| Biometric / barcode scanner | Mobile only. | disabled. |

## Plugin selection rule

Do not add a community plugin as an implementation shortcut. Before enabling
any plugin, record a target-specific threat model, maintenance/ownership review,
permissions/capability manifest change, typed adapter operation, and native
device verification. A plugin must be explicitly enabled in Station separately
from its upstream support status. In particular, background agent execution remains
unselected, and the only native inbound share target is the Android image
receiver above; text, file and iOS share targets remain unselected. The
implemented credential broker has its own authority boundary. The narrow
pairing association above is not a general inbound-share capability.

## Version and source record

Use the [JavaScript manifest](../../package.json), [Rust manifest](../../src-desktop/Cargo.toml),
and lockfiles for exact installed versions. The following external-source survey
was reviewed on 2026-08-08; it is not a current dependency inventory:

- [Tauri 2 plugin support table](https://v2.tauri.app/plugin/) — platform metadata and plugin support boundaries.
- [Deep Linking](https://v2.tauri.app/plugin/deep-linking/), [Dialog](https://v2.tauri.app/plugin/dialog/), [File System](https://v2.tauri.app/plugin/file-system/), [Opener](https://v2.tauri.app/plugin/opener/), and [Process](https://v2.tauri.app/plugin/process/).
- [Notification](https://v2.tauri.app/plugin/notification/), [Updater](https://v2.tauri.app/plugin/updater/), [Stronghold](https://v2.tauri.app/plugin/stronghold/), [Store](https://v2.tauri.app/plugin/store/), [Clipboard](https://v2.tauri.app/plugin/clipboard/), [Autostart](https://v2.tauri.app/plugin/autostart/), [Biometric](https://v2.tauri.app/plugin/biometric/), and [Barcode Scanner](https://v2.tauri.app/plugin/barcode-scanner/).
- [Tauri crate 2.11.5](https://crates.io/crates/tauri/2.11.5).

## Explicitly unverified

Physical release distribution, signing/store delivery, real-device credential
lifecycle, inbound native image shares and native clipboard image reads,
remote-push delivery and background mobile agents remain **NOT_VERIFIED** by the
receipts on this page. Media intake is covered by Kotlin unit tests and
web-layer tests, not by a device receipt. Development
simulator build/install and the older paired simulator IPC journey are narrower
observed results, not physical Nightly acceptance. #59 adds source-controlled Android/iOS Tauri configuration and
a fail-closed GitHub workflow contract, not credential-backed distribution
proof. The only secretless mobile output is an unsigned iOS simulator archive
marked verification-only; it is never a distributable asset. The 2026-07-25
arm64 simulator probe compiled, packaged, installed, launched, and visibly
rendered Station's branded connection UI. Its fresh-client “Can't reach server”
state is expected without a configured Station server, so simulator operational
smoke is **PASS**; it remains neither a signed distribution nor a device/store
readiness claim. A device IPA,
signed Android APK/AAB, signed desktop packages, notarization, Windows trust,
Play upload, and App Store upload require protected-environment credentials and
provider receipts before they can be claimed. The validated opener boundary is
unit-tested and compiled on macOS; actual tray endpoint clicks and renderer-led
menu reveal remain NOT_VERIFIED on macOS, Linux, and Windows until native shell
smoke coverage exists.

Mobile packages are remote clients. Their Tauri configs inherit only the shared
native-client UI build and cannot bundle the desktop server, Node runtime, seed
data, or server schemas. macOS, Windows, and Linux retain those resources in
platform-specific desktop overrides.
