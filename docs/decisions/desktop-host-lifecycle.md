---
status: current
subject: The desktop app connects to a local or remote Station; a local Station's lifetime is a reversible setting, with the background service recommended
decided: 2026-12-08
evidence:
  - kind: adr
    ref: docs/adr/0020-distribution-two-trains-channels-as-pointers.md
  - kind: adr
    ref: docs/adr/0015-restore-desktop-owned-command-station-sidecar.md
  - kind: doc
    ref: docs/decisions/process-supervisor.md
  - kind: doc
    ref: docs/design/instance-registry.md
  - kind: issue
    ref: https://github.com/kontourai/station/issues/2956
  - kind: doc
    ref: docs/design/local-host-trust.md
  - kind: issue
    ref: https://github.com/kontourai/station/issues/6019
  - kind: url
    ref: https://developer.apple.com/documentation/servicemanagement/smappservice
---

# Desktop app and local Station lifecycle

The owner decided this on 2026-12-08 for epic
[#2956](https://github.com/kontourai/station/issues/2956). The goal is the
most intuitive path for people installing the app and the most flexible one
for developers. Later the same day the owner answered the questions this
record had left open. Those answers are marked _(owner decision)_ where they
sit beside other text. Points marked _(engineering addition)_ are not owner
decisions.

It **supersedes in part** [ADR 0020](../adr/0020-distribution-two-trains-channels-as-pointers.md):

- **D5** said the durable service is "an explicit opt-in prompt, never on by
  default". The service becomes the recommended default at first-run local
  setup (L4).
- **D5** also said the desktop runs only the host's own
  `station service install`. On macOS 13 and later the app registers the OS
  backend itself (L5).
- **D2**'s signed manifest gains the host's minimum client-API protocol
  (L7). This is an owner-level change under D4's one-verifier rule.

ADR 0020's other decisions stand: channels as pointers, the two trains and
their protocol ranges, the manifest-only installer, D4's verified host fetch
and its single `claimHostOwner` path. So does
[ADR 0015](../adr/0015-restore-desktop-owned-command-station-sidecar.md)'s
lifetime split. Its removal of attach-to-existing stands for any service the
app merely finds: L10 adds a narrower path that requires a fresh, explicit
mint. Both ADRs stay frozen. This record agrees with the current
[process-supervisor decision](process-supervisor.md), which already makes the
per-user service the default and the app-owned child the declined mode.

This record describes the intended lifecycle. For what you can use now,
see the [desktop build guide](../guides/desktop-build.md#app-only-host-download-preview).
The app-only preview can download and run a local host. The proposed
background service and lifetime switch below are separate work.

## Decision

### L1. Installing the app gets you connected to a Station

Installing the desktop app connects the person to a Station: one on this
computer, which most people will choose, or a remote one. A person who skips
local setup can add a local Station later through **Manage Stations → Add
Station → On this computer**, Settings, or the tray. Each entry point runs the
same flow as first run.

### L2. One first-run screen

When the app has no Station, it shows one screen with three choices:

- **Set up Station on this computer** (recommended);
- **Connect to a Station**: an address, a sign-in link, or pairing;
- skip.

Local setup asks one question: **Keep Station running when you close the
app?** The default answer is yes, the recommended choice. **Only while the
app is open** is an equal alternative, not a degraded one.

The screen ships before background mode _(owner decision)_. Until the L9
security design is approved, it offers **On this computer, only while the app
is open**, **Connect to a Station**, and skip. The **Keep running in the
background** option appears once that design is approved. On macOS 12 and
earlier it never appears (L5).

When a Station is already running on this computer for this user, the screen
offers to use it instead of setting up another one (L10).

The screen appears only while the app has no Station _(owner decision)_.
Once the app is connected, Station's own Home is the first-run surface, as the
[first-release design](../design/first-release-first-run.md) agreed.

A desktop-shell preview switch gates the screen _(owner decision)_. It is on
by default in Nightly and off in Stable. A Station-wide Feature Preview
cannot gate it, because the screen runs before any Station exists. See
[Delivery](#delivery) for how the switch relates to the existing preview
mechanisms.

### L3. Lifetime is a reversible setting

App-only and background are two lifecycle modes of one local Station. They
use the same host bytes, `STATION_HOME` and host channel. Only the supervisor
differs: the app (a sidecar) or the operating system (a service). Both claim
the home through ADR 0020 D4's `claimHostOwner`. Switching never reinstalls
the host and never moves or migrates data. Settings, the Updates panel and
the tray or menu bar offer the switch.

A switch is a hand-over between owners, never an overlap _(engineering
addition)_:

- the outgoing owner stops Station and releases its claim;
- the incoming owner claims through `claimHostOwner`, which still refuses
  while a live owner holds the home;
- a switch restarts Station, so it asks for confirmation while agent turns
  are running, using the same confirmation as a restart.

### L4. The background service is the recommended default (amends D5)

First-run local setup preselects **Keep Station running** wherever background
mode is available (L2, L5). #1618 failed because the service was mandatory,
not because it was the default. App-only mode therefore stays first-class: it
is always offered, it is the fallback where a per-user service cannot be
installed, and the app says that Station stops when the app quits.

### L5. Operating-system supervisors

- **macOS 13 and later:** the app registers a LaunchAgent with `SMAppService`.
  The agent's program is a small launcher inside the app bundle. The launcher
  execs the host that the app acquired and verified under D4. The person
  manages the agent in System Settings' Login Items.
- **macOS 12 and earlier** _(owner decision)_: the desktop offers app-only
  mode only, because background mode requires `SMAppService`. The CLI's
  `station service install` launchd backend remains the advanced fallback for
  people who want a background Station there.
- **Windows:** a per-user Task Scheduler task, as `station service install`
  uses today.
- **Linux:** a `systemd --user` unit, as `station service install` uses today.

`station service install` keeps the service policy: the registry claim,
policy write and rollback described in D4. Only the macOS OS registration
moves into the app _(engineering addition)_. Installs without the app keep
the CLI's existing launchd backend.

The bundled launcher applies D2's launcher-protocol range check and execs
only the host install that the app verified and recorded. It never runs a
`station` or `node` found on `PATH` _(engineering addition)_.

### L6. The tray or menu bar stays when the window closes

In background mode, closing the window leaves the tray or menu bar item. It
shows that Station is running and the number of active agents, and offers
**Open Station** and **Stop Station**. Closing the app and stopping Station
are separate actions. In app-only mode, quitting the app stops Station, and
the app says so before it quits _(engineering addition)_.

### L7. The host updates on its own train

The host updates independently of the app:

- it downloads in the background;
- it applies at an idle point, when no agent turns are running, or when the
  person chooses **Restart Station now**;
- the previous version is kept for rollback, using the #2675 machinery that
  [#3851](https://github.com/kontourai/station/issues/3851) now owns.

**Idle-point apply is the default** for a desktop-managed local Station, with
an **Ask me** alternative _(owner decision)_. This intentionally changes
#3851's rule that the server never restarts automatically unless the person
chose **Update when idle**, for this case only. Remote Stations and other
installs keep #3851's rule.

**No turn is cut off by an idle restart** _(owner decision)_. The
[update coordinator](../../src-server/services/server-update/server-update-coordinator.ts)
waits for session recovery and for turns and work being prepared to finish.
Orchestration checks for idle and closes admission in one step. A new
start or send then gets a retryable refusal, “Station is restarting for an
update. Try again after it reconnects.” Station does not queue the message.

The [desktop child protocol](../../src-server/services/server-update/desktop-restart.ts)
is private to one launch. The app must opt in for that boot and request a
reservation through the child's input pipe. After the host confirms the
reservation, the app has 30 seconds to request shutdown on the same pipe
with the same request number. Cancellation, a closed pipe or expiry before
shutdown releases the reservation. A late shutdown request cannot stop a
host that has resumed accepting work. Once shutdown begins, admission stays
closed through exit. The app must observe a clean exit before switching
hosts. A host that never confirms support cannot be restarted by this path.

**Restart Station now** requires a separate review request. Only a child
that advertises review support can pause new turns while existing turns
continue. If work is still being prepared, Station declines the request.
After the pause, the app fetches the running turns with the current
user's permissions. It shows titles the user can read and a count for
the others. Only explicit confirmation for that review can interrupt
turns. An idle shutdown request cannot confirm a review. Canceling or
letting the 30 seconds expire reopens admission without a restart.

The protocol alone does not turn on automatic updates. The app owns the
preview and restart preference. Turning the preview on selects idle
restarts. A person can choose **Ask me** before turning it on, so that
path never requests an idle restart. Service launcher requests and remote
update permissions are unchanged.

**App-first ordering.** When a new host needs a newer client protocol than the
app speaks, the app updates first, and the panel says which component to
update. The signed release manifest gains the host's minimum client-API
protocol, beside `launcherProtocol`, so the app can tell before applying a
host _(owner decision)_. Both verifier implementations, `release-manifest.mjs`
and `install.sh`'s inline copy, and their golden vectors change together. This
is an owner-level change under ADR 0020 D4's one-verifier rule: no third
verifier is added.

**Compatibility sequencing.** The rolling pointer remains schema v2.
Existing copies of `install.sh` and `install.ps1`, archive updaters and
desktop shells can continue to use it. The signed, versioned release also
carries `station-server-client-manifest-v3.json`. It signs all v2 fields
with the same key, changing only `schemaVersion` and adding
`minClientProtocol`. A desktop updater must verify both signatures and
require matching release, artifact and launcher fields. If the companion
is unavailable, mismatched or too new, hold the host update. Never infer a
minimum from the launcher version. A client can continue to connect to
a running Station using its normal handshake.

The Updates panel's target state has two rows, **Station app** and **Station
server**, and an **Update all** action.

### L8. Developer controls stay out of the normal UI

Developers can choose a channel per component, for example a stable app with
a nightly host. Developer mode adds a host version selector, a local-checkout
host option, and diagnostics. None of these appear in the normal UI.

A local-checkout host is unverified code. It runs only as an explicit
developer choice, never as a fallback, and the app labels it as such
_(engineering addition)_.

### L9. The app trusts a local service only through a credential it was given

Attach-to-existing stays removed, for ADR 0015's reasons. The app trusts a
background service only through a credential that the host issued to it and
that it keeps in the OS keychain. With it, the app authenticates like any
other client. Being reachable on loopback, or holding a file in the Station
home, proves nothing.

The credential reaches the app in one of two ways:

- during installation of a service the app installs, through the native host;
- through the explicit single-use mint in L10, for a service that is already
  running or that the app itself installed earlier.

**Local agent access (owner decision, 2026-12-14).** Require OS confinement
by default and protect Station credentials. The same rule applies when the
app owns the local host and when the OS runs it. If an engine cannot enforce
the boundary, stop that start and explain why. Only an explicit, informed
decision to trust that agent can permit an exception. A local connection,
an approval setting, prior use of an engine or a missing sandbox never grants
one. Keep Station usable for other work. The
[trust proposal](../design/local-host-trust.md#finding-3-unconfined-agents-are-inside-the-same-user-boundary)
describes the enforcement and evidence required for this decision.

**Decided, behind a preview (2026-12-19).** The provisioning and
authentication protocol is the [local host trust design](../design/local-host-trust.md),
proposed in #6063 and reviewed independently on
[#6019](https://github.com/kontourai/station/issues/6019). It covers both ways
above, including a service installed before the app _(owner decision)_. It
settles the process-supervisor record's open question on how the desktop app
verifies its backend: the app talks only to a TLS listener whose certificate
chains to an identity key in the owner-only Station home, which answers the
prior failed designs that #212 recorded under
[#566](https://github.com/kontourai/station/issues/566). The owner had it built
behind the `pinned-local-host` Feature Preview, which is off by default (since
2026-12-21 the default-off `pinnedLocalHost` setting): the host side in #6683, L10's connection in #6689, its sockets, uploads and
connection check in #6698, and the CLI in #6711.

**Still open.** The design is not approved as the default. That waits on the
evidence items S3, S4 and S7 of its plan and on independent security
confirmation. Background mode keeps waiting on #6021 and #6022. Retiring
`local-grant.secret` has no compatibility window _(owner decision,
2026-12-20)_: an older client updates at cutover, an explicit
step that is never the default. It requires a running private listener
([migration](../design/local-host-trust.md#migration-local-grantsecret-station-open-and-the-sidecar)).
Host-enrolled records keep their 90-day idle expiry _(owner decision,
2026-12-20)_. The app's own sidecar does not use the pinned listener yet.

### L10. No manual pairing for a Station already on this computer

A person who installed Station first and the desktop app second does not pair
them by hand _(owner decision)_. When the desktop finds a live local service for the same OS
user, through the instance registry with its owner PID and process birth
checked, it offers one click: **Use the Station already running on this
computer**. When that service is the only Station available, the app selects
it automatically. No code or URL is involved.

- The credential comes from an explicit, user-initiated, single-use mint
  through the host's own local mechanism, the same class as
  `station open --print`'s single-use sign-in link.
- It never comes from a standing secret that agent subprocesses can read.
- The app never trusts a loopback listener it has not verified. ADR 0015's
  reasons stand.
- The same path serves **Add Station → On this computer** when a service
  already exists, and a service the desktop itself installed.
- Remote Stations keep the normal sign-in and pairing path.

Today's `station open` mint does not meet these constraints as it stands
_(engineering addition)_. It reads the per-boot
`<home>/runtime/local-grant.secret` (mode 0600, readable by any process of the
same user) and posts it to the loopback port that the registry names
([`local-browser.ts`](../../packages/cli/src/commands/local-browser.ts),
[`local-grant-file.ts`](../../src-server/security/local-grant-file.ts)). The
desktop's own sidecar self-provisioning reads the same file. The L9 design
must decide whether to harden this mechanism for the app or replace it, and
how the app verifies the listener before it presents anything.

## Platform constraints

Verified against Apple's
[Service Management documentation](https://developer.apple.com/documentation/servicemanagement/smappservice)
on 2026-12-08:

- `SMAppService` is the macOS 13 and later interface for registering an
  app's LaunchAgents, replacing property lists installed in
  `~/Library/LaunchAgents`.
- `SMAppService.agent(plistName:)` reads a property list from the app's
  `Contents/Library/LaunchAgents` directory. The property list names its
  executable with `BundleProgram`, a path relative to the bundle.
- `register()` bootstraps a LaunchAgent immediately and on each later login,
  for the user who runs the app.
- The status can be `requiresApproval`: registered, but not eligible to run
  until the person approves it in System Settings. The same status reports a
  later revocation, so the app must detect and explain it.
- `unregister()` stops a running LaunchAgent.
  `openSystemSettingsLoginItems()` opens the Login Items settings.

## NOT_VERIFIED

- That deleting the app removes its registered LaunchAgent. This was an owner
  premise and Apple's API pages do not state it.
- That launchd accepts an in-bundle `BundleProgram` launcher which execs a
  host outside the bundle, and how Login Items attributes that process.
- Behavior when the app is moved or replaced by an update while its agent
  runs.
- That the app can detect macOS 12 and earlier at run time and hide the
  background option. The desktop build declares no macOS minimum today.
- Whether the Tauri shell can call `SMAppService` without a separate native
  helper.
- Whether agent subprocesses can read `runtime/local-grant.secret` under each
  engine's sandbox. Station runs them as the same OS user, so this record
  assumes they can.
- All of the above on a signed, notarized build.

## Delivery

Each slice is an issue under #2956. A user-facing capability ships behind a
[Feature Preview](../guides/feature-previews.md), off by default, except the
first-run screen's gate, which the owner set on by default for Nightly.

The [desktop-shell preview](../guides/feature-previews.md#desktop-shell-preview)
works before a Station is available. The shell stores the choice per channel.
Nightly and development builds offer setup on first run. Stable requires
opting in through Settings or the tray.

- [#6019](https://github.com/kontourai/station/issues/6019): credential
  provisioning security design (L9), including the single-use mint for a
  service already running (L10). Its design is built behind the default-off
  `pinnedLocalHost` setting (formerly the `pinned-local-host` preview), which
  unblocks L10. It still blocks the
  background option in #6020 and the app's connection in #6021 and #6022.
- [#6020](https://github.com/kontourai/station/issues/6020): first-run
  connect flow and **Add Station → On this computer** (L1, L2, L10's UX).
  Ships before #6019 with app-only local setup.
- [#6021](https://github.com/kontourai/station/issues/6021): OS supervisor
  integration behind `claimHostOwner` on macOS 13 and later, Windows and
  Linux (L5), after
  [#2961](https://github.com/kontourai/station/issues/2961).
- [#6022](https://github.com/kontourai/station/issues/6022): lifecycle-mode
  setting, tray persistence and the switch (L3, L4, L6), app-only on macOS 12
  and earlier.

The engineering for #6021 and #6022 exists but is not offered _(engineering
addition)_. `station service install --os-backend=smappservice` keeps the
claim, manifest and rollback in the CLI and hands only the registration to
the app's own executable, which it runs only from the caller's flag after
checking the file and the manifest's record. The bundled LaunchAgent runs
the app executable as a launcher that verifies the managed host offline and
accepts only the exact `service run` command the app recorded. The lifetime
setting journals each hand-over step, and recovery finishes or undoes it.
Recovery and registration check every gate again, and so does the
launcher before it starts the host.

Two separate desktop-shell switches apply. **Local setup preview on this
device** gates the first-run screen and app-only setup (L2), and Nightly
turns it on by default. **Background Station preview on this device**
gates the lifetime choice (L3), and it is off on every channel. Settings
and Updates read the lifetime setting through the native
`desktop_lifecycle` command, and the tray reads the same native state
directly. First-run local setup stays app-only and does not read it. While
the background preview is off, nothing new appears. With it on, background
mode is still never offered, because the app treats the #6019
qualification above as not given. The background service
has not run on a signed build. The NOT_VERIFIED items below still stand.
- [#6023](https://github.com/kontourai/station/issues/6023): idle-point host
  updates by default with **Ask me**, the pending-restart turn hold,
  rollback, and app-first ordering (L7), with #3851 and
  [#2962](https://github.com/kontourai/station/issues/2962).
- [#6027](https://github.com/kontourai/station/issues/6027): the host's
  minimum client-API protocol in the signed release manifest, in both
  verifiers and their golden vectors (L7). It feeds #6023's app-first hold.
- [#6024](https://github.com/kontourai/station/issues/6024): the Updates
  panel's two-row target state (L7).
- [#6025](https://github.com/kontourai/station/issues/6025): developer host
  selection and diagnostics (L8).

## Alternatives considered

- **The installer decides lifetime once.** Rejected by the owner: a choice
  made at install time is hard to find and to reverse, and two install shapes
  would double the update and recovery paths.
- **Keep the service opt-in (ADR 0020 D5).** Rejected by the owner: most
  people want Station to keep working after they close the window, and
  making the service the default is not what failed in #1618.
- **The service mandatory (#1618).** Rejected again: it breaks machines that
  cannot install a per-user service and removes a valid way to work.
- **Trust a local service the app finds on loopback.** Rejected for ADR
  0015's reasons.
- **Pair a same-computer Station by hand with a code or URL.** Rejected by the
  owner, who asked whether installing the server first and the app second
  would need a pairing step and decided it must not (L10).
- **Background mode on macOS 12 and earlier through a launchd plist the app
  writes.** Not chosen: the owner kept those versions on app-only mode in the
  desktop, with the CLI's launchd backend as the advanced fallback (L5).
- **Restart only when the person chose Update when idle (#3851).** Replaced by
  the owner as the default for a desktop-managed local Station. **Ask me**
  keeps a person-approved restart available (L7).
