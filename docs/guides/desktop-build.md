# Desktop build

Station's desktop app is a Tauri v2 application. A normal build consumes only
committed repository inputs: it must not require generating icons, schemas, or
a Cargo lockfile by hand.
This is a build contract, not a claim that this review built or launched every
platform. Keep compile, native interaction, signing and provider receipts separate.

## Release updates

The desktop shell owns its own updates (`src-desktop/src/desktop_update.rs`).
The native updater is registered only when the build carries usable
endpoint/key configuration; an ordinary development build has none and reports
no update channel. A configured app checks about 20 seconds after it starts and
then hourly by wall-clock time while it runs, including tray-only (after the
computer sleeps past a due check, it checks within about 30 seconds of
waking); there is no OS job. A machine's
[managed policy](managed-policy.md#update-control), read when the app starts,
can turn these checks off or send them to an approved mirror.

Stable RCs use the final product version and Stable update endpoint. Moving
between RCs at the same `X.Y.Z` requires a manual reinstall; the updater does
not treat another candidate at that version as newer. See
[RC acceptance](release-rings.md#publish-a-release-candidate).

Updating has three separate steps:

1. **Download.** Open **Updates** in the sidebar, including its collapsed
   rail or mobile drawer, to review app and connected-server updates in one
   panel. Its app row offers one button that follows the update (**Check
   now**, **Download**, **Restart to update**). You can also find these controls
   in **Settings → Advanced → System → Desktop app updates**.
   In **Updates**, set **Download updates** to **Never**, **After 24 hours**
   (the default) or **Automatically**. In Settings, the same preference is
   called **Automatic desktop app download**. The 24-hour clock starts when
   Station first sees that version and survives restarts. You can always
   start a download yourself. Downloading shows byte progress and never restarts
   anything. The download is written to the app's cache directory with its
   SHA-256 and release manifest; it is not kept in memory while it waits.
   During the download itself the updater plugin still buffers the whole
   package in memory.
2. **Confirm.** A downloaded update offers **Restart to update**, which only
   opens a confirmation. When the app's built-in server serves this window,
   the confirmation gives the number of running agent turns a restart interrupts.
   It lists titles you can read and shows only a count for private turns. An
   installed service or another server keeps running.

   A downloaded update survives quitting. Shortly after the next start (off
   the window's startup path; the state reads checking meanwhile, and a Check
   pressed then is refused) the app offers
   it again if the release is still newer than the app and the package passes
   the updater's signature check. That check requires the signature to name
   the package's version. macOS updater archives are signed that way only
   from the first release that includes #3851 (`tauri signer sign
   --app-version`); a package from an earlier macOS release is deleted at the
   next start and must be downloaded again. Nightly's Windows and Linux archives
   are signed by the Tauri bundler, which records the version. A tagged
   release's archives are all signed for their version by
   [one release job](native-releases.md#desktop-updater-keys). After restoring,
   the app asks the release feed once whether it still offers that version: a
   withdrawn or superseded release drops the package and shows the feed's
   current answer, and no answer keeps it. Otherwise a downloaded update is
   not re-checked against newer releases. A package that is damaged when
   **Restart now** reads it is deleted, and the state returns to idle with an
   install error; the next check offers the update again.
3. **Install and restart.** Only **Restart now** installs the download, after
   its digest and signature check, and restarts the app. **Restart now** waits
   for the built-in server’s running-turn check to finish. A failed install leaves the update
   downloaded and the app running. If the installer runs out of disk space,
   free space on the volume where Station is installed, then choose **Retry
   install**. **Copy details** copies the full diagnostic.

   On Windows the setup program runs from a new folder that no other account
   can replace. It lies beside the download, or in your user folder when others
   can change that place, and a later start removes it. When neither place is
   safe, nothing is installed, and the app names the folder and the steps that
   make it safe.

An app accepts only updates signed for its own channel. Station refuses any
other, including one with no signature, says so in plain words and keeps the
installed version.

The Updates panel and Settings show other check failures with the updater's own
text; the sidebar control does not announce routine check failures. The
desktop package includes the built-in Station server, so installing
this update replaces the app and its embedded server together. The webview
holds no updater or process plugin permission; it reads the native state and
asks the native shell to act.

The panel's server section, headed by the connection's name with the running
version and one status badge, reuses the Settings server controls and their
permission and identity checks. Its address, install facts and update history
fold into a collapsed **Details**. An established built-in server
explicitly uses the app update above, including its restart confirmation.
An installed service or a remote server has its own labelled actions; there
is no combined update request or requirement that app and server versions
match. Supported services download first, then offer a confirmed restart or
**When idle**. The existing server observer keeps following an accepted
request if the panel is closed. Browser and mobile devices can open this
server section, and mobile app release links appear in the same panel.
**Release notes** shows the installed and offered versions' changelogs. App and server
upgrades can each open a changelog once; server presentation is remembered per
endpoint and instance, and the app prompt takes precedence when both are pending.
The first observation of each server records its version without a popup.

**Update settings** takes you directly to the app or server update controls
in **System**. **Automatic server download** appears within the connected
server’s card when that server supports staging
updates from a release archive. Manual host guidance remains in the server
section, and source-installation details appear there with Developer tools on; see [update mechanisms](nightly.md#update-checks-in-settings-source-check-vs-release-check).

Updating a separately running server remains a separate operation. Its source
checkout/build-stamp provenance does not establish the installed desktop app's
update channel. A GitHub DMG must not require a local Git checkout or a fabricated
`station-nightly-source.json` stamp to check its signed release feed.

When changing update controls, test the native state machine's failure paths
(`cargo test desktop_update`), and the UI against the native-writer fixtures in
`src-desktop/src/fixtures/desktop-update-states.json`.
An HTTP-successful release feed or a fixture-driven test does not prove
download, installation and restart of a packaged app; retain that runtime
verification separately.

## Client-only build preview

For an installation that connects to another Station, apply the
[client overlay](../../src-desktop/tauri.client.conf.json) last. On macOS
you can build an unsigned development app with this command.

```sh
npm run tauri -- build --debug --bundles app --config tauri.client.conf.json
```

The overlay selects `build:native-client` and the Rust `remote-client`
feature together. The build rejects the Cargo feature alone and checks the
merged platform configuration for host resources. The preview disables
updates until a separate client update feed is available. The overlay removes the Node executable, server files, server
dependencies, examples and schemas. It also removes the AppImage host file
map and the Windows NSIS host cleanup hook. The normal desktop build below
still includes its local runtime.

The client initializes saved profiles and uses the usual connection and
pairing flow. It skips local home preparation, registry claims, sidecar
launch and tray service controls. Profile locking still shares the CLI's
PID and process start fingerprint format. The
[native lookup](../../src-desktop/src/profile_process_identity.rs) works
without a host installation. If a live owner's identity is uncertain the
lock remains protected.

This developer preview uses the selected channel's app identity. Test it
with an isolated Station root and instance. Keep existing installations
that start a local Station on the normal build. This preview has no local
host installer or background service setup. Packaging configuration tests
cover macOS, Windows and Linux. Exercise the built app on each platform
before making a release claim.

## App-only host download preview

To test local startup without putting a server in the app, apply the
[managed host overlay](../../src-desktop/tauri.managed.conf.json) last.
Use a separate Station home, instance and OS application data directory.
On macOS, build the development app with

```sh
npm run tauri -- build --debug --bundles app --config tauri.managed.conf.json
```

Choose one overlay. Both omit the updater, Node and the server. The
`managed-host` build embeds a small [installer](../../scripts/desktop-host/entry.ts).
With no local installation, the app opens as a client. On Nightly and
development builds, a person without saved Stations sees **Welcome to Station**.
They can set up this computer, connect with an address, link or pairing
code, or choose **Skip for now**. Opening the screen, connecting elsewhere
and skipping leave the local home unclaimed. Saved Stations and pending
pairing reviews keep their normal recovery paths.

To add a local Station later, open **Set up on this computer** from the tray
or Settings → General, or under **Your Stations** on the Settings overview.
The same action appears in **Manage Station → Stations you can open**.
With the preview enabled, the connection manager dialog also offers local
setup through **Connect a Station**. The [desktop-shell preview](feature-previews.md#desktop-shell-preview)
starts off on Stable. The switch lives in the setup dialog.

The [native launcher](../../src-desktop/src/managed_host.rs) asks for
confirmation before the first download. It gets Node from the distribution
in the [runtime pins](../../config/portable-server-node-runtime.json),
checks its SHA-256 and launches the installer with a clean environment.
Debug uses Nightly. Packaged builds follow their admitted release channel.

The [installer](../../scripts/desktop-host/installer.ts) checks the signed
rolling v2 manifest and the signed v3 companion beside the selected
archive. Both must have the same signing key and describe the same release.
The launcher range and minimum client protocol must allow this app.
Station checks the archive size and digest, inspects the extracted layout
and probes the host identity before making it active. Choose **Restart Station**
after saving your work, or **Later** to finish on the next launch. On restart
the app rechecks the installation and uses the usual home claim and sidecar
startup proof. Quitting the app stops its
own host. The preview cannot enroll an existing service.

The first download needs internet access and both published manifests.
If either is missing, retry when the release is available. A managed policy
that blocks public downloads or requires a mirror prevents this preview
from fetching a host. Subsequent launches can run offline with the cached
runtime and host under `managed-host/<channel>` in the app's local data
directory. Station rechecks the runtime digest, signed manifests, release
history, host file contents and identity. The local file digest detects
damage. A process with the user's full permissions can rewrite both the
files and their local receipt.

The embedded installer also has private `check` and `stage` operations for
[host updates](../decisions/desktop-host-lifecycle.md#l7-the-host-updates-on-its-own-train).
A check verifies the running installation and both signed manifests. If a
newer host requires a newer client, the result says **Update the Station app
first**. A download must match the exact signed offer from the check. The
installer publishes the verified files under `staged` and rechecks them
offline on subsequent checks. Staging leaves `active` and its accepted
version unchanged.

**Local server updates (preview)** is separate from setup and starts off.
While connected to the verified local server, open **Updates** or go to
**Settings → Advanced → System**. The default is **Restart when idle**
(L7). To approve each restart yourself, choose **Ask me** under **When an
update is ready** before turning on the switch. The app then sends only
that policy and never requests an idle restart. Confirm the selected
policy in the native dialog when you turn on the switch. The
[desktop supervisor](../../src-desktop/src/managed_update.rs)
stores this choice per installation. It checks at startup when the server
confirms the private restart protocol, on enable and on **Check now**.
Both policies download a compatible release in the background.

**Ask me** waits for you to choose a restart. The automatic option requests
an idle restart after staging. For an idle restart the old server waits for turns to
finish, closes admission and acknowledges shutdown on its private pipe.
Until shutdown begins you can cancel the request. Turning the switch off
cancels a pending reservation and prevents further checks and restarts. A download
already in progress can finish on disk. If the server cannot confirm the
protocol, update it manually. The app never signals an older host to force
an idle restart.

On desktops with a signed app update channel, **Station updates preview**
can combine an available app update with a staged server or a server held
for a newer app. **Update all** requires both native snapshots to match
when you confirm. The desktop records the target app version and the
verified server offer before invoking the app installer. The next launch
consumes that request once. Under **Ask me**, Station requests one idle
restart only if it verifies and stages that same compatible offer within
15 minutes of confirmation. A changed offer or an expired request needs a
new confirmation. **Restart when idle** still applies independently to
compatible updates. Neither policy automatically retries a failed trial
or applies a held release. The app-only preview has no signed app feed yet,
so it keeps the manual app-first instructions and never offers a bundled
desktop package.

A server that advertises restart review also offers **Restart Station
now** for a staged update. This replaces any pending idle request. New
turns pause while the app fetches a fresh list of running turns. The list
must account for the server's count, including private turns. If the count
changes, close and review again. The desktop requires native confirmation
for that exact review. Canceling or waiting 30 seconds releases the pause.
Neither action schedules a later restart.

The [private trial commands](../../scripts/desktop-host/activation.ts) run
under the desktop's installation lock. Before a trial, the previous host
must stop. Its own CLI backs up the home, and the installer records the
home, both releases and the signed offer before it moves any files. The
desktop keeps the lock until it quits so another app cannot roll back a
live trial.

Only the acknowledging child's clean exit permits a trial. The app starts
the new host under the same ownership claim, checks the new boot against
its profile and local startup proof, and commits while the child is alive.
If startup fails or runs past two minutes, the app must confirm the child
has stopped before restoring the previous installation. An interrupted
restart needs a person to retry it. The [server row](../../src-ui/src/components/updates/ManagedHostUpdate.tsx)
reports a rollback even if a subsequent check cannot reach the feed.

After an interruption the desktop checks for a pending trial even if the
active directory is missing. Recovery runs offline before the home schema
check. An unconfirmed trial restores the previous host and its home backup.
A recorded commit finishes accepting the new version and keeps the previous
host files. If the home differs, the backup is missing or the restore fails,
startup stops. Preserve the backup and restore record for repair.

### Developer host selection

[Decision L8](../decisions/desktop-host-lifecycle.md#l8-developer-controls-stay-out-of-the-normal-ui)
lets a developer pick the host separately from the app. With **Developer
tools** on, Settings → Advanced → Developer tools shows a **Developer host**
section with diagnostics and controls. With Developer tools off, the section, its
diagnostics and its request to the shell are absent. The
[native module](../../src-desktop/src/developer_host.rs) keeps its own gate:
nothing applies until you choose **Turn on developer host controls** and
confirm the native dialog. Each later change also needs native confirmation
and takes effect after a restart.

- **Host channel** runs the verified Stable or Nightly host in its own
  `managed-host/<channel>` root. It updates on that channel. A download
  follows the installed update policy for the host's channel, not the app's.
- **Host version** installs one signed version from its versioned release.
  The [installer](../../scripts/desktop-host/installer.ts) uses the same
  manifest pair, signature and compatibility checks as first run, and also
  requires the signed version to match. The pinned host lives in
  `managed-host/pinned-<channel>-<version>`, is downloaded only when you choose
  it, and never updates. Startup rechecks it offline.
- **Use a local checkout…** opens a native folder picker. The checkout needs
  the kept stage from
  `npm run build:portable-server -- --ref <tag> --allow-unverified-source --keep-stage`.
  The host is unverified code. Station runs it only because you chose it.
  While it runs, the tray and an app banner label it **Local checkout
  (unverified)**, even with Developer tools off. The banner is a label
  only. The stage must belong to you and be writable by no one else. On
  Windows its folders and files must belong to you, SYSTEM or
  Administrators, grant no write access to anyone else, and contain no
  reparse points.

The renderer sends a channel and a version string, never a path, URL or
executable. A selection that cannot start is never replaced by another host.
Station asks whether to reset to the verified host, or it stops. All roots
share one Station home. Changes are refused while any root has a pending or
interrupted update trial, while background mode is chosen, or while a
lifetime hand-over is pending. Background mode is not offered while a
pinned, local or other-channel host is selected or running. At startup, another root's interrupted trial is
recovered before the selected host runs. If that recovery fails, startup
stops. An older host still meets the home schema guard in its own registry
bridge. When it refuses, Station names the ADR 0020 choices: restore a backup,
start fresh in a new home, or reset the selection. Nothing bypasses the
guard.

Diagnostics show the running host version, its channel and the app's, the
source (verified channel pointer, pinned version or local checkout), the
supervisor, the host's signed launcher-protocol range beside the app's
launcher protocol, and the host's minimum client protocol beside the
protocol the app speaks. A local checkout reports no signed ranges. The tray
shows a disabled label whenever a developer selection is running. The
normal path adds nothing.

These controls are not a CLI or Station Control action, so
`scripts/cli-mcp-parity.json` is unchanged.

This build is for development only. Before changing release packaging,
verify clean installation, offline restart, refusal of incompatible hosts,
ownership conflicts and shutdown on signed builds with published releases.
An archive exercised with fixture signing keys cannot establish that evidence.

## Packaged runtime

Desktop releases include a private `station-node` executable beside the app
executable, declared through Tauri's `externalBin`. The builder reuses the
portable server's pinned Node distribution and verifies its digest from
`config/portable-server-node-runtime.json`; only Node and its license are
extracted. Core desktop startup does not require a system Node installation.
Development/debug shells continue to use the developer's Node.

The native registry bridge and desktop-owned backend use that absolute private
executable. Built-in tool servers and server restart children use
`process.execPath`. The user's PATH stays unchanged, including in terminals and
agent commands. Optional device tools use an explicitly resolved user-installed
Node.js 24 or later and npm from that same installation, because their external
native add-ons are outside the app's signed bundle. Missing prerequisites block
only device setup with guidance; see
[device setup](mobile-device-workspace.md#configure-a-device-host). On macOS, the
release signer seals `station-node` with Kontour's Developer ID and only the JIT
entitlement; the outer app stays entitlement-free.

The [local conversation server](../reference/cli.md#local-conversation-server)
ships as `dist-server/station-mcp.js`. The full desktop app resolves the
installed script and private Node executable for the setup panel. Pairing
runs this script against the active Station, sends the matching number to
the main window and saves the approved read-only credential in the OS keyring.
The MCP client launches the same script over stdio. Reconnecting after an
in-place update loads the new version. Debug shells, AppImage mounts and
builds without the bundled runtime offer CLI setup.

The frontend remains a production Vite build embedded in Tauri. The backend
ships compiled JavaScript plus its external runtime dependencies, native
libraries, schemas, skills, and licenses. Desktop staging omits backend source
maps while retaining them in the original build output for diagnostics. It also
removes reviewed SDK source/test trees and unused browser Cedar WASM variants.
The dependency planner places each conflicting version at the shallowest safe
ancestor, without changing any previously planned Node dependency resolution.
This reduces duplicate runtime trees while preserving required and peer versions,
including npm aliases. Windows staging rejects dependency paths that would exceed
Win32 file or directory limits beneath a 45-character installation root; shallow
WiX/NSIS source aliases alone do not protect installed paths. There is one alias
per `node_modules` directory: the Tauri CLI passes the whole list to WiX in the
`TAURI_CONFIG` environment variable. In tests with neutral packages the MSI check
failed with 32,766 characters and passed with 32,000. The Windows build therefore stops
when `TAURI_CONFIG` is longer than 16,000. The NSIS preinstall
hook enforces the maximum installation-root length computed from all staged
resource destinations before its runtime cleanup. Staging also refuses
a source path of more than 259 characters as Tauri passes it on, so a checkout in
a very deep directory has to move. Longer custom roots
must be shortened. This does not require changing the machine's long-path policy.
Windows Nightly uses Tauri's per-user NSIS installer. The in-app updater
passes `/UPDATE` to skip the uninstaller. The installer still downloads in
full and checks disk space for a complete replacement. Before it deletes
anything, it waits up to 40 seconds for Station's own server to end, because
Windows cannot replace a running program. If the server is still there, it says
"Station is still finishing its work. Wait a moment, then press Retry. Nothing
was changed." If somebody opened the app again, it says "Station is open again.
Close it, then press Retry. Nothing was changed." Cancel stops before anything
is deleted; a silent update does the same and exits with code 5. If the app's
updater started the installer, it then tries to open the installed version,
without the arguments the app had and without checking that it opened.

This is a check before the files are replaced, not a lock during it. Somebody
who opens the app after the check can still make the update stop half-way: the
bundler's own check for a running app comes after the hook has removed the old
server files. The check also can't tell a running program from one that Windows
doesn't let the installer write to. It covers only these two programs: another
program that holds a file in `node_modules` open is still noticed only while
files are being replaced.

After installing the
new private Node, it checks the previous build's dependency digest. A changed
or missing digest triggers replacement without a scan. For a matching digest,
the new Node verifies paths and contents against the installer's SHA-256 digest. A match leaves `node_modules`
in place. Missing, modified or extra files trigger replacement of the whole
tree. The server, schemas and examples are refreshed each time. Tagged MSI
packages keep their normal Windows Installer behavior.

Staging omits the Domino test suite and alternate bundler builds of reviewed
OpenTelemetry packages with an unchanged CommonJS entry point. It retains
their production code and license files.
RxJS keeps its Node CommonJS exports (also used by Node ESM imports), metadata
and license; its browser distributions and TypeScript sources are omitted.
The OTLP transformer likewise retains its Node `build/src` implementation,
metadata and license. Its alternate `build/esm` and `build/esnext` bundler
distributions are omitted; normal Node imports and `require` share the retained
implementation. Semantic conventions retains its stable and incubating Node
exports and license while omitting its `build/esm` and `build/esnext` bundler
copies. That rule applies only to the reviewed default Node export targets;
an added Node-specific condition or changed target keeps every distribution
until it is reviewed. Flow Agents ships its compiled `build/`, hooks, skills, kits,
schemas and context; since 9.14 it no longer publishes per-harness `dist/`
bundles, a TypeScript `src/` or its own `evals/` harness, and a portability
test fails if they return. It ships those bundles instead as one ~7 MB pack,
`bundles/flow-agents-bundles.pack`, which staging omits. Only Flow Agents' own
CLI expands it (`init`, `kit activate`, `workflow doctor` and the Codex home
installer), and the packaged server runs none of them. Its esbuild edge (used
only to rebuild those bundles) is still not followed.
npm alias dependencies, such as Flow Agents' `@kontourai/surface-knowledge`
(`npm:@kontourai/surface@…`), are staged under the alias name and verified
against the real package the declaring manifest names. The 640 MiB runtime
ceiling remains enforced; it was raised from 512 MiB when the Claude Agent
SDK's bundled binary grew (#5802).
node-pty keeps every architecture's prebuilds for the staging operating system
and omits prebuilds for other operating systems. Release packages use pinned
Node, but desktop debug builds select Node from the login PATH; its architecture
can differ from the staging Node (for example x64 Node under Rosetta on an
arm64 Mac). Keeping same-OS bindings preserves that debug launch path.
The pinned Windows backend uses ConPTY; its runtime assets are `conpty.node`,
`conpty_console_list.node`, `conpty.dll` and `OpenConsole.exe` for each supported
Windows architecture. Winpty assets are absent from the dependency and are not
required by the lifecycle inventory. Native process tests and artifact staging
checks remain separate from an installed Tauri-shell receipt.

koffi supplies the Windows managed policy's registry and permission reader
and the macOS Project Library's directory-relative file operations. Windows
and macOS staging keep its JavaScript loader and native binary. Linux staging
keeps the package metadata and license. All three omit the vendored build inputs
and documentation.
The stager and [pruning tests](../../scripts/__tests__/desktop-runtime-pruning.test.ts)
own these rules. File-count reductions are packaging evidence; they do not
measure Windows Defender scans or first-launch time.

### Claude executable trade-off

Keep the SDK's platform executable in the default package. The
[Claude adapter](../../src-server/providers/adapters/claude-adapter.ts) already
prefers a spawnable installed Claude when its version is suitable and otherwise
uses the SDK copy. Retaining that copy preserves executable availability on a
fresh offline install; provider authentication and model access are separate
prerequisites. Preferring an installed executable alone does not reduce bundle
or updater download size.

Fetching the fallback on first use could remove most of that binary's weight
from every full update, but introduces network availability, proxy, disk and
verification failures before an agent can start. A future opt-in distribution
would need a version/platform/architecture manifest with independently pinned
checksums, verification before atomic executable installation, interrupted
fetch recovery, explicit offline guidance, and platform signing/notarization
review. It must keep the bundled default until that journey and fallback are
qualified. This lane adds no downloader or reduced-function default.

A service and a desktop-owned backend use the same backend implementation but
have different process owners. Desktop starts a backend only after winning the
selected home's ownership claim. A live installed service owning that same home
prevents a second backend; a service for a different channel/home does not own it.
Installing a desktop update replaces its bundled runtime, not an independently
installed service's code or user data.

## Prerequisites

- Node 24, as declared by `.nvmrc` and `package.json`
- npm as the script interface and the pinned pnpm version in `package.json`
- the stable Rust toolchain
- Tauri's platform prerequisites for your operating system

On Ubuntu 24.04 (22.04 when CI is switched back to GitHub's runners), the
clean-checkout CI lane installs:

```sh
sudo apt-get install -y \
  libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf \
  libsoup-3.0-dev libjavascriptcoregtk-4.1-dev
```

See Tauri's
[prerequisites](https://v2.tauri.app/start/prerequisites/) for current
macOS, Windows, and Linux requirements.

## Verify a fresh checkout

For a slow or stalled context report, run
`node scripts/tauri-context.mjs --platform windows --json --trace-probes`.
The report stays JSON on stdout; stderr records each spawned probe's stable
id, start/end phase, elapsed milliseconds and running/checked/failed/skipped
status. If an outer timeout interrupts the report, starts without matching
ends identify its active probes. Probe command limits and report exit status
remain unchanged.

Independent command and generated-tree probes run concurrently through the
owned-process helper. Each retains its command deadline (10 seconds; the
node-spawning version probes — node, npm and tauri-cli — carry 30 seconds
because a cold Windows start can exceed the shorter bound while the tool is
healthy; Apple device discovery retains 15 seconds), bounded output and
process cleanup.
A stalled tool stays failed in the report and findings; it does not prevent
unrelated version probes from returning. The exported `buildContextReport`
builder returns a promise; its CLI caller awaits the completed report.
SIGINT and SIGTERM cancel active probes and await their process cleanup before
the CLI exits with status 130 or 143, without printing a partial report.

```sh
npm run dependencies:ci
npm run verify:desktop-clean-checkout
```

The supported root-checkout bootstrap installs dependencies inertly, then runs
only the reviewed lifecycle allowlist, Station's patch step, and Git-hook
setup. Do not substitute raw `npm ci` for this boundary.

The verifier checks that `src-desktop/tauri.conf.json`, `Cargo.toml`,
`Cargo.lock`, and every configured bundle icon are regular files tracked by
Git. It then runs the supported compile command verbatim:

```sh
npm run tauri -- build --debug --no-bundle
```

Finally, it compares NUL-delimited Git status entries from before and after
the build. A newly dirty path or unignored output fails with the affected path.
This is not a byte-preservation check: further changes to an already-dirty path
can keep the same status entry. Preserve and inspect intentional edits separately. Expected
caches and outputs such as `dist-*` and `src-desktop/target/` remain ignored.

The Ubuntu job in
[desktop-clean-checkout.yml](../../.github/workflows/desktop-clean-checkout.yml)
runs the same npm command. The shared
[delivery workflow](../../.github/workflows/delivery-validation.yml) selects it
for affected PR heads after required source checks and for scheduled main
qualification after the full corpus succeeds; manual dispatch remains available.
It no longer starts independently on each `main` push. Its separate Windows job
builds an unsigned diagnostic NSIS installer, then signs a copy with a
throwaway updater key for the [installation and signature checks](native-shell-verification.md#windows-updater-signature-and-installation).
Check the workflow run for the revision under review.

## Startup cost and Linux graphics

Desktop caches a successful login-shell PATH lookup for the app process.
In debug WebDriver builds on Unix, the shell test runner sets
`STATION_DISABLE_LOGIN_PATH_RESOLVE=1` to keep its filtered PATH for the
registry and server. This keeps the runner's Node first and host engines out.
A failed lookup uses the current inherited PATH and retries on the next call
after a 30-second floor, so a slow shell cannot run on every request. An explicit
built-in server restart clears both the cache and retry floor before the next launch; quitting
and reopening the app also picks up shell configuration changes. Schema
preparation returns the supervisor identity in the same helper call;
service ownership is checked inside the legacy-preparation helper. The macOS
native waiting cover is requested before those bridge calls for foreground
launches; `--tray-only` launches leave the window hidden. A failed supervisor
identity lookup has its own error, separate from home-folder validation. Main-window
admission still requires the existing identity and renderer readiness proof.

Non-sidecar ownership status is refreshed at most once per minute. That
reduces idle helper processes but means an external service change can take
up to a minute, plus the next status poll, to appear. Tray Start/Stop invalidates
the cache before each of its four convergence polls; a failed attached-service
probe also invalidates it for the next status read. Launch and restart
claims still use the registry's current atomic ownership check. The running
sidecar supervisor checks child exit every two seconds; restart and shutdown
messages wake it immediately, and startup retains its 150 ms exit check.

Neither the desktop sidecar nor `station start` gives the server a compile
cache; the sidecar removes any `NODE_COMPILE_CACHE` it inherits. Measured on
the supervised server, a warm cache left it larger at rest and did not make
startup measurably faster. Measured on the sidecar launch on one 64 GB Mac
(three alternating rounds, medians after a 45-second settle), the cache added
about 120 MiB to the idle server. Without the flag below, it started the
server sooner in every round (0.5 to 1.9 s); with the flag, it was faster in one
round of three. Memory at rest wins that trade. The server does not enable a cache after
loading its bundle either: that is too late to cache compilation of the entry
point.

The sidecar starts Node with `--max-semi-space-size=16`, the young-generation
cap the process supervisor gives each core it forks
([server memory at rest](../reference/station-weight.md#server-memory-at-rest)).
On the same measurement, the sidecar's idle process tree dropped from 663 MiB
to 425 MiB with both changes.

The server removes any inherited `NODE_COMPILE_CACHE` at boot, and
child-process environments still scrub it. User and third-party Node
programs, terminal PTYs and engine children never write into this cache.
[`station-compile-cache.ts`](../../src-server/runtime/bootstrap/station-compile-cache.ts)
gives the home's cache directory only to the built-in `station-control` and
`station-knowledge` bundles, through the same exact-binary check
(`withStationControlRuntimeEnv`), which no longer hands them any API
credential. That covers the copies an engine or the tool catalogue starts
from its MCP configuration. Measured, a warm cache starts those
bundles faster and leaves them smaller. Each removes the setting from its own
environment at startup and writes its cache straight away, because an engine
may end it with a signal, after which Node writes nothing. A cold cache, the
first start of a bundle in a home, holds its new entries in memory until that
child exits. Every server build stamps its bundles with a build time, so a
rebuild starts cold. `station-docs`, worker threads and the occasional helper
children get no cache: the docs server's delivered definition carries no
environment by design, and the rest were not measured as worth it.

Node never prunes the cache. One minute after boot, the server removes any
Node-version subdirectory that nothing has written to for 30 days, except the
one its own process uses when an operator started it with `NODE_COMPILE_CACHE`. It then removes the whole cache if that is still over
256 MiB. A subdirectory that is only read ages too, and costs one cold start
once it is removed. The prune never follows a link inside the cache: it ages
only real directories, counts only regular files, and removing a link removes
the link, not its target. These checks run before the prune, not atomically
with it: something that can write inside the home could swap `cache` or
`node-compile` for a link in between. The home is private to its user, so that
needs access the user already has over the target.

`cache` and `cache/node-compile` under the home must each be a real directory
or not exist yet, and the cache must resolve inside the home's real path. The
home itself may be a link. If either component is a symbolic link or anything
other than a directory, the server neither hands the cache to the built-in
children nor prunes it, and logs that once for the home. Otherwise Node and
the prune would write into, or delete from, the link's target, such as an
operator's shared directory.

No pre-generated cache ships with the desktop build. Node names each cache
subdirectory after the Node version, architecture, V8 flags and user id, and
keys each entry by the bundle's absolute path. A cache generated on the build
machine would miss for other users, and Node's portable mode removes only the
path dependency. Node's `NODE_DISABLE_COMPILE_CACHE=1` opt-out remains
supported, and the server then gives the built-in children no cache either.
Cache failure must not prevent startup.

Every static import in `dist-server/command-station.js` is loaded when the
server boots, whether or not its code runs. The Claude Agent SDK,
`@kontourai/console-server` and `@kontourai/veritas/engine` are loaded on first
use instead, because an idle server needs none of them and each costs memory
once loaded. The server build fails if the bundle statically imports any of
those packages, or any subpath of one, again
([deny list](../../scripts/lib/server-static-imports.mjs)).
The build also rejects static imports of `@kontourai/flow` and
`@kontourai/flow/gate-evaluation-reader`. Both load the Flow run engine.
Station loads them when a Flow operation needs them. Routes can still import
`@kontourai/flow/gate-evaluation-contract` at startup to validate references.
The same check rejects a static import of the `@kontourai/flow-agents` root,
which re-exports the whole package. Its narrow subpaths may still be imported
statically; the ones only async callers need are loaded on first use
([loaders](../../src-server/services/evidence/load-flow-agents.ts)).

Server bundles are minified with function/class names retained. The esbuild
`linked` source-map setting is equivalent to the previous `true`: both emit an
external map and a `sourceMappingURL` comment. Normal server launches do not
enable Node's automatic source-map stack rewriting. For a diagnostic launch,
`node --enable-source-maps dist-server/command-station.js` rewrites stack frames
when the exact matching map is beside the bundle; mapping repeated error
stacks can add cost, so this is opt-in.

For offline diagnosis, preserve the exact bundle and map from the same build.
Do not use a fresh checkout's map for a different released bundle. To map one
raw stack frame, pass its 1-based line and column to Node's built-in mapper:

```sh
node --input-type=module - dist-server/command-station.js.map <line> <column> <<'JS'
import { readFileSync } from 'node:fs';
import { SourceMap } from 'node:module';
const [mapPath, line, column] = process.argv.slice(2);
const entry = new SourceMap(JSON.parse(readFileSync(mapPath, 'utf8')))
  .findEntry(Number(line) - 1, Number(column) - 1);
if (entry.originalSource === undefined) throw new Error('No mapping for this frame');
console.log(`${entry.originalSource}:${entry.originalLine + 1}:${entry.originalColumn + 1}`);
JS
```

Map inclusion in an installed release is a separate packaging concern. If the
map is absent, obtain the matching build output before attempting symbolication.

The Linux AppImage keeps its bundled libraries for WebKitGTK. Before starting
the Node sidecar or registry bridge, Station removes the AppImage directories
from `LD_LIBRARY_PATH` and preserves host library paths in order. Otherwise a
provider CLI that starts through `/usr/bin/env` can load the bundle's older
`libsystemd` and fail even when its installation succeeded.

On Linux, before WebKitGTK starts, Station sets
`WEBKIT_DISABLE_DMABUF_RENDERER=1` only when a Wayland session and the loaded
proprietary NVIDIA kernel module (`/sys/module/nvidia`) are both detected.
This conservative fallback avoids known blank-window/compositing failures on
that combination. Any existing value, including `0` or an empty value, wins;
set the variable explicitly before launching to override the fallback.
X11, other drivers, and systems without that module retain WebKit's default.
Source policy and unit checks do not establish Linux hardware behavior.

## Startup readiness boundary

Packaged desktop startup has an explicit readiness and recovery boundary. Read
[Recover a desktop start](../user/native-recovery.md) for the user behavior,
logs, second-launch/tray distinction, and evidence limits. Read [Native shell
verification](native-shell-verification.md) for the exact source checks and
the physical-platform `NOT_VERIFIED` matrix. A readiness deadline never
restarts a still-booting sidecar; it offers Restart/Quit (in the macOS startup
cover, or a dialog elsewhere) while a late start can still reveal the window.
These build checks do not prove a native window, startup cover, dialog, tray,
or release package.

## Committed-input policy

`src-desktop/Cargo.lock` is committed because Station is an application and
needs the same resolved Rust graph across developer machines and CI. This
matches Tauri's
[configuration guidance](https://v2.tauri.app/develop/configuration-files/#cargotoml).

All icons referenced by `bundle.icon` are committed. Icon generation is a
deliberate asset-maintenance operation when source artwork changes—not a
normal build prerequisite. See `src-desktop/icons/README.md`.

## Reviewed Tauri versions

Check the requested Rust core, build tools and plugin versions in
[Cargo.toml](../../src-desktop/Cargo.toml) and the JavaScript API, CLI and
plugins in [package.json](../../package.json). For the versions a clean
build resolves, check [Cargo.lock](../../src-desktop/Cargo.lock) and
[pnpm-lock.yaml](../../pnpm-lock.yaml).

Keep the Rust core and JavaScript API on compatible minor releases.
Compare each Rust plugin with its JavaScript package when updating either
side. See [Tauri’s dependency update guide](https://v2.tauri.app/develop/updating-dependencies/).

Update the exact pins in each local plugin too. The test-only WDIO driver
uses 2.0.0-next.1 to match the GTK binding used by Wry. Keep `webdriver`
out of release builds.

Run `npm run tauri:context -- --platform all` to check the toolchain and
configuration. The report warns when the installed CLI and the pinned Rust
core differ in major or minor version. Follow
[native shell verification](native-shell-verification.md) to verify the
packaged app separately on each target platform.

On Windows, the main window and workspace pop-outs disable WebView2 browser
accelerators so the system browser shortcuts do not take over Station commands.
Check both Stable and Nightly window overrides and exercise copy, paste, undo,
reload and pane shortcuts in a packaged shell. Linux uses the StatusNotifierItem
tray backend. Test menu access with the preview off and on, including on a
desktop that does not expose activation events.

## Desktop Content Security Policy

Station uses an explicit Tauri `app.security.csp` map and deliberately omits
`devCsp`. Windows overrides only its script/style sources with Wry's exact
HTTP protocol alias; other platforms admit only the custom scheme. Packaged
assets receive the resolved policy through Tauri; the external Vite
development server imports the base map, sends it as an HTTP response header,
and adds one process-random script nonce to its transformed nonce marker.
Tauri asset-CSP mutation remains enabled, allowing its build to add the
hashes/nonces that bundled assets require. A
[custom frontend](development.md#use-a-custom-frontend-in-the-desktop-app)
is served through the same policy without the bundled build's hashes. Tauri
still fills its per-response nonce marker.

| Directive | Rationale |
| --- | --- |
| `default-src 'none'` | Fail closed for any resource class Station has not named explicitly. |
| `script-src 'self' 'wasm-unsafe-eval' station-plugin:` | Bundled UI/WebAssembly and the installed-plugin protocol. The Windows overlay replaces the scheme with `http://station-plugin.localhost`; that HTTP alias is never admitted on other platforms. No loopback wildcard, `blob:`, `unsafe-inline`, or `unsafe-eval`. |
| `style-src` | Existing runtime/plugin styles require inline styles; this exception does not apply to scripts. The same installed-plugin protocol sources admit Desktop plugin stylesheets. Fonts are self-hosted (#2648). |
| `connect-src` | Tauri's `ipc:`/`http://ipc.localhost` transports plus Station user-selected `http:`, `https:`, `ws:`, and `wss:` endpoints. |
| `font-src` | Bundled/data fonts only — UI faces are vendored under `src-ui/public/fonts/` (#2648); no remote font CDN. |
| `img-src`, `media-src`, `frame-src` | Tauri `asset:`/`http://asset.localhost` where applicable, plus existing `data:`, `blob:`, `http:`, and `https:` content. `frame-src` also admits the shell's `station-html-reply:` scheme for staged visual replies; Wry's `http://station-html-reply.localhost` alias on Windows and Android falls under `http:`. MCP frames retain their separate sandbox and policy. |
| `worker-src` | Bundled and blob-backed diff workers. |
| `manifest-src`, `form-action` | Same-origin application metadata and forms only. |
| `object-src`, `base-uri`, `frame-ancestors` | All denied to prevent object embedding, base replacement, and framing Station. |

For bundles admitted to the trusted in-process
[`PluginRegistry`](../../src-ui/src/core/PluginRegistry.ts), a same-origin
browser bundle is loaded by plain `<script src>`, which
`script-src 'self'` admits on its own, and the server no longer publishes the
response nonce as a page global at all (station#4287). Handing a nonce to
plugin code let it mint further nonce'd scripts, remote ones included, so the
policy constrained everything except the code it was written for.

In the **desktop shell**, the document is Tauri's asset origin while the
supervised server is `http://127.0.0.1:<port>`. The
[`station-plugin` handler](../../src-desktop/src/plugin_bundle_protocol.rs)
bridges only installed `bundle.js` and `bundle.css` assets. Its registration
closure requires an allowed webview label (`main` or
`workspace-pane-pop-out-<canonical-v4-UUID>`) **and** a per-launch capability
before scheduling blocking work or reading credentials. A label identifies a
webview, not a requesting frame. The capability is installed only in the top
shell realm at the exact app origin; an explicit top-frame guard also covers
WebView2's subframe injection of initialization scripts. Browser Preview and
unknown labels, or missing/wrong capabilities even inside an allowed webview,
receive an empty 403. A four-request limit **per label**, including queued work,
returns 429 when that window is full without consuming another window's
capacity. Each window's UI loads plugins sequentially.

The capability is a per-launch 256-bit secret checked in constant time, not
bound to label, path or port; those checks are separate. The UI loads
script/stylesheet URLs with the supervised port and capability query. For a
Station reached through the pinned local listener (a host-enrolled
credential at its enrolled origin `https://127.0.0.1:<port>`, or at the
unchanged `http://127.0.0.1:<port>` of this desktop's own local Station
after the local-host cutover), the query also carries `transport=pinned`; see the [plugin delivery boundary](plugins.md#bundle-origins-and-csp)
for how Rust binds each request to its transport and owner. These
loads do not navigate or store the URL in settings or routes. The URL can remain
in element `src`/`href`, `data-station-plugin` markers and resource timing
entries for the page's lifetime. Both elements and the protocol response use
no-referrer policy; responses also use no-store. Pane details, Home-role recovery
and reportable console capture redact native asset URLs through the shared redactor. Trusted
shell code and developer tools, including the unchanged developer console, can
still inspect the capability. No IPC command returns it. See the
[plugin delivery boundary](plugins.md) for the pinned Tauri source,
frame assumptions and remaining platform qualification. Rust
requires the current local owner and active native profile to agree (for a
pinned request, the host-enrolled active profile, its enrolled origin or
the owned local Station's plain origin with the requested port, and a
keychain binding that names this runtime's home, fetched over TLS pinned to
that binding's key), reads the
credential from native custody, disables redirects, caps decoded content at
16 MiB, and revalidates authority after reading. No renderer headers or
upstream response headers are forwarded. The installed endpoint checks its
recorded content digest and current artifact before delivery.

The [`station-html-reply` handler](../../src-desktop/src/html_reply_protocol.rs)
registers on every platform, including the phone. A visual reply without a
reachable frame origin renders in an opaque `sandbox="allow-scripts"` frame;
as a `srcdoc` child that frame would inherit this shell policy, whose
`script-src` refuses inline scripts, so script-built pages would stay blank.
The shell's own webview instead stages the composed page document with the
`station_html_reply_stage` command and frames it from this scheme, where the
page's own meta policy governs. The handler serves only staged bytes (16
slots, about 8 MiB each, oldest replaced first), never proxies the network or
reads credentials, and uses the same label set, per-launch capability, top-frame
guard and four-request limit as the plugin handler. A delivered page carries no
response CSP, so a header cannot re-create the inherited refusal; refusals are
empty and sandboxed. Browsers and older shells keep the `srcdoc` fallback.

The external Vite development header retains the base policy, so Windows
Vite-based plugin loading remains unavailable; packaged Windows assets use
the platform overlay. Real-shell behavior requires separate qualification.

Other paths, hosts, methods, encoded traversal and noncanonical port queries
are refused before credential access. Draft revisions are not installed
artifacts and remain refused on Desktop; use same-origin browser draft
previews. A safe extension requires a separate Project/revision-bound path
authorized by the draft contract, a server-side digest check, and the same
webview gate, preferably with an isolated frame. Other cross-origin in-process
scripts remain refused (#3001), and
fetched bytes are never inlined under the shell nonce. The marker
uses Tauri v2's `__TAURI_SCRIPT_NONCE__` build token, while the regression
ratchet prevents its silent removal. Untrusted MCP `srcdoc` content never
receives that shell nonce: interactive MCP Apps use the isolated frame origin,
and the opaque-origin fallback remains static so a resource cannot reuse
Station's nonce to bypass its own domain allowlist. The policy does not grant
remote scripts, extra native capabilities, a Tauri asset-CSP bypass, signing,
notarization, release publication, auto-update, or mobile packaging.

This trusted-registry path is distinct from isolated plugin frames. In-process
plugins are not handed the nonce, but they run in the shell realm
and can read DOM `.nonce` and reach Tauri internals. This is the existing
in-process authority model; CSP does not isolate that code.
Capabilities in `src-desktop/capabilities/` separately scope native IPC; do not
widen them to make a build or plugin test pass.

This contract does not prove code signing, notarization, installer
publication, auto-update delivery, or mobile packaging. Those require their
own release and real-device evidence.

## Desktop window chrome

Windows draws the caption in Station's toolbar or the open right dock header.
The main window and pop-outs retain native resize borders and a shadow. The main
window has a 440 logical-pixel minimum width to fit the toolbar and caption.
Startup and recovery screens use a shared drag strip until the toolbar mounts.
A transparent Win32 hit target over Maximize gives Windows 11 the native Snap
Layouts hover target. The renderer republishes its bounds when the window
resizes or changes display scale. Close follows Tauri's normal close request.
Windows and Linux have no application menu bar. Linux keeps its native window
frame and macOS keeps its overlay title bar and application menu.

On Windows and Linux, **Ctrl+Q** and the command palette's **Quit Station**
use the same companion shutdown path and error dialog as tray Quit.
Development and Nightly builds use WebView2’s **F12** shortcut on Windows.
On Linux, Station opens DevTools with **Ctrl+Shift+I**.

## Packaged Browser Preview fixture (macOS)

**Current limitation:** the checked-in fixture is not a working acceptance
recipe for today's home-admission contract. Its helper seeds the Project and
Coding layout under a temporary root, while the runner selects a nested
`instances/browser-preview` runtime home. The root has no saved-profile store
and already contains data, so Desktop's profile-store genesis check refuses
it before sidecar startup. The runner also writes evidence files into the
unversioned runtime home before schema admission; that independently causes
a schema refusal. Repair both initialization order and seed location before
using this fixture to claim packaged Browser Preview success.
The existing [fixture backlog](https://github.com/kontourai/station/issues/218)
was folded into the [packaged-platform epic](https://github.com/kontourai/station/issues/199);
its closed state is not a current successful-run receipt.

The owners are
[`browser-preview-packaged-fixture.mjs`](../../scripts/browser-preview-packaged-fixture.mjs),
its [filesystem helper](../../scripts/lib/browser-preview-packaged-fixture.mjs),
and Desktop home preparation in [`lib.rs`](../../src-desktop/src/lib.rs).
Activate Node 24 using your version manager. The command below identifies the
existing opt-in entry point, not a successful run or an instruction to bypass admission:

```sh
npm run fixture:browser-preview:macos
```

The intended fixture builds a package, owns one temporary root and numeric-loopback
preview target, then waits for the packaged service's identity before printing
its evidence paths. It does not substitute a browser for the native renderer.
After repairing and qualifying startup, the intended checklist is: in the
seeded Coding layout, open Browser Preview, use the printed loopback
target, then record discovery/grant use, input/focus, same-origin navigation,
remote-redirect, popup and download denial, resize/z-order, close, and
rediscovery/reopen. `Ctrl-C` stops the app and removes only a directory carrying
the fixture marker. Add `-- --keep` to retain the bounded evidence directory.

The loopback page also reports two bounded, browser-derived measurement sets to
the fixture event log: up to 24 initial `requestAnimationFrame` deltas and up
to 24 resize-event-to-next-frame deltas, plus a URL-free count of at most 12
resource initiator types. These are samples from the real Browser Preview page
only. They do not measure native-window CPU/memory, prove pane responsiveness,
or establish a performance threshold. Record the host, package identity,
sampling method, and `PASS`, `FAIL`, or `NOT_VERIFIED` verdict separately for
Browser Preview and each in-process pane; an unavailable GUI host remains
`NOT_VERIFIED` rather than a zero-valued measurement.

This is package/runtime evidence, not Developer ID, notarization, stapling, or
Gatekeeper evidence. Those checks remain separate release criteria.
