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
  - kind: url
    ref: https://developer.apple.com/documentation/servicemanagement/smappservice
---

# Desktop app and local Station lifecycle

The owner decided this on 2026-12-08 for epic
[#2956](https://github.com/kontourai/station/issues/2956). The goal is the
most intuitive path for people installing the app and the most flexible one
for developers. Points marked _(engineering addition)_ are not owner
decisions.

It **supersedes in part** [ADR 0020](../adr/0020-distribution-two-trains-channels-as-pointers.md):

- **D5** said the durable service is "an explicit opt-in prompt, never on by
  default". The service becomes the recommended default at first-run local
  setup (L4).
- **D5** also said the desktop runs only the host's own
  `station service install`. On macOS 13 and later the app registers the OS
  backend itself (L5).

ADR 0020's other decisions stand: channels as pointers, the two trains and
their protocol ranges, the manifest-only installer, D4's verified host fetch
and its single `claimHostOwner` path. So does
[ADR 0015](../adr/0015-restore-desktop-owned-command-station-sidecar.md)'s
lifetime split and its removal of attach-to-existing. Both ADRs stay frozen.
This record agrees with the current
[process-supervisor decision](process-supervisor.md), which already makes the
per-user service the default and the app-owned child the declined mode.

No behavior changes with this record. The slices listed under
[Delivery](#delivery) implement it.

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

Once the app is connected, Station's own Home is the first-run surface, as the
[first-release design](../design/first-release-first-run.md) agreed. This
screen exists only while the app has no Station _(engineering addition)_.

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

First-run local setup preselects **Keep Station running**. #1618 failed
because the service was mandatory, not because it was the default. App-only
mode therefore stays first-class: it is always offered, it is the fallback
where a per-user service cannot be installed, and the app says that Station
stops when the app quits.

### L5. Operating-system supervisors

- **macOS 13 and later:** the app registers a LaunchAgent with `SMAppService`.
  The agent's program is a small launcher inside the app bundle. The launcher
  execs the host that the app acquired and verified under D4. The person
  manages the agent in System Settings' Login Items.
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

#3851's design never restarts the server automatically unless the person
chose **Update when idle**. Idle-point apply changes that default for a
desktop-managed local Station. #6023 confirms the scope with the owner.

When a new host needs a newer client protocol than the app speaks, the app
updates first, and the panel says which component to update. The signed
manifest carries only `launcherProtocol` today, so the host's client-API
minimum must be added to it, or otherwise read before the host is applied
_(engineering addition)_.

The Updates panel's target state has two rows, **Station app** and **Station
server**, and an **Update all** action.

### L8. Developer controls stay out of the normal UI

Developers can choose a channel per component, for example a stable app with
a nightly host. Developer mode adds a host version selector, a local-checkout
host option, and diagnostics. None of these appear in the normal UI.

A local-checkout host is unverified code. It runs only as an explicit
developer choice, never as a fallback, and the app labels it as such
_(engineering addition)_.

### L9. The app trusts only a service it installed

Attach-to-existing stays removed, for ADR 0015's reasons. The app trusts a
background service only through a credential provisioned during that
service's installation through the native host and kept in the OS keychain.
With it, the app authenticates like any other client. Being reachable on
loopback, or holding a file in the Station home, proves nothing.

**Open and blocking.** The provisioning and authentication protocol needs a
dedicated security design and review before any implementation. This record
does not define it. The design must also settle the process-supervisor
record's open question on how Desktop verifies its backend, and the prior
failed designs that #212 recorded under
[#566](https://github.com/kontourai/station/issues/566). Background mode
cannot connect the app until that design is approved.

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
- How macOS 12 and earlier get background mode. The desktop build declares no
  macOS minimum today.
- Whether the Tauri shell can call `SMAppService` without a separate native
  helper.
- All of the above on a signed, notarized build.

## Delivery

Each slice is an issue under #2956. A user-facing capability ships behind a
[Feature Preview](../guides/feature-previews.md), off by default. The
first-run screen runs before any Station exists, so a Station-wide preview
cannot gate it. Its gate is a slice decision.

- [#6019](https://github.com/kontourai/station/issues/6019): credential
  provisioning security design (L9). It blocks #6021's app connection and
  #6022.
- [#6020](https://github.com/kontourai/station/issues/6020): first-run
  connect flow and **Add Station → On this computer** (L1, L2).
- [#6021](https://github.com/kontourai/station/issues/6021): OS supervisor
  integration behind `claimHostOwner` (L5), after
  [#2961](https://github.com/kontourai/station/issues/2961).
- [#6022](https://github.com/kontourai/station/issues/6022): lifecycle-mode
  setting, tray persistence and the switch (L3, L4, L6).
- [#6023](https://github.com/kontourai/station/issues/6023): idle-point host
  updates, rollback and app-first ordering (L7), with #3851 and
  [#2962](https://github.com/kontourai/station/issues/2962).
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
