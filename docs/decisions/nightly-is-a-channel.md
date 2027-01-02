---
status: current
subject: Nightly is a channel of the one Station app and `station` command, not a separate app
decided: 2026-12-22
evidence:
  - kind: adr
    ref: docs/adr/0020-distribution-two-trains-channels-as-pointers.md
  - kind: doc
    ref: docs/decisions/rc-promotion-provenance.md
  - kind: doc
    ref: docs/decisions/desktop-host-lifecycle.md
  - kind: doc
    ref: docs/guides/release-channel-ports.md
  - kind: issue
    ref: https://github.com/kontourai/station/issues/4929
  - kind: issue
    ref: https://github.com/kontourai/station/issues/2962
  - kind: issue
    ref: https://github.com/kontourai/station/issues/6936
---

# Nightly is a channel, not a separate app

On 2026-12-22 the owner said:

> yea need to move fully to nightly as a channel.. not as an executable.. so it
> should be supported through the station cli itself..

The same day the owner approved the four choices marked _(owner decision)_
below. Points marked _(engineering addition)_ are proposals that fill in the
design; they are not owner decisions.

**None of this is shipped.** Everything under [Target](#target) describes
where Station is going. [What exists today](#what-exists-today) describes the
current behavior.

## What this replaces

- The Nightly part of the 2026-11-13 decision on
  [#4929](https://github.com/kontourai/station/issues/4929), which kept Nightly
  as a separate identity installed beside Stable. The rest of that decision
  stands: Beta is retired, and Stable is reached through release candidates.
- In [ADR 0020](../adr/0020-distribution-two-trains-channels-as-pointers.md),
  which stays frozen:
  - every mention of a `beta` or `preview` channel. There are two channels,
    Stable and Nightly;
  - D2's rule that a client's channel does not select the host's, for the app
    and the Station on the same computer;
  - the plan for a Nightly user's ports. They stay as they are, and do not move
    to the Stable block.

ADR 0020's other rules stand. This record returns to its choice of one desktop
identity.

## Target

### One app and one command

There is one Station app and one `station` command. Nightly is a channel a
person switches to and from. There is no Station Nightly app and no
`station-nightly` command.

**One switch changes both the app and the Station on that computer**
_(owner decision)_. A remote Station keeps its own channel. The per-component
channel control for developers in
[L8 of the desktop lifecycle decision](desktop-host-lifecycle.md#l8-developer-controls-stay-out-of-the-normal-ui)
is unaffected.

Station never moves to an older version by itself. ADR 0020's rule for
[switching to a slower channel](../adr/0020-distribution-two-trains-channels-as-pointers.md#switching-to-a-slower-channel)
applies: wait for Stable to pass the current version, restore a backup, or
start fresh in a new home.

### Existing Nightly users

A Nightly user's home and ports stay in place _(owner decision)_. The one app
opens that home where it is. Homes are never merged, and nothing moves without
the person's consent.

Side-by-side use remains available to developers as named instances, each with
its own home and ports.

### Phones

Phones move to one store listing with a test track, after both stores have
approved the first Stable release _(owner decision)_. People using the Nightly
phone app install Station and pair again.

### Which Station a command acts on

Today the command's name helps choose the Station: `station` and
`station-nightly` select different homes. One command loses that distinction,
so it needs a rule _(engineering addition)_:

1. An explicit `--instance` or `--home` wins, then `STATION_HOME`.
2. Otherwise, if the computer has one Station, the command uses it.
3. If it has more than one, commands that only read list them all. Commands
   that change something ask in a terminal, and refuse in a script.
4. A command that changes something first says which Station it will act on.
   Every command that Station prints as advice names the Station, and adds
   its folder with `--base` when that is not the CLI's default.

For a Station that the desktop app manages, the app stays the only updater.
`station upgrade` and a channel switch hand the request to the app, so its
signature checks, backup and rollback always apply _(engineering addition)_.

## What exists today

- Stable and Nightly are separate apps with their own identifiers, homes,
  ports, launchers and install folders. The
  [channel ports guide](../guides/release-channel-ports.md) and the
  [Nightly guide](../guides/nightly.md) describe them.
- `station upgrade` follows the channel already installed. It cannot change
  channel.
- Nightly uses its existing updater key. Tagged builds and publication
  require [separate reviewed keys](../guides/native-releases.md#desktop-updater-keys).
- The published desktop app contains no `station` command
  ([#6936](https://github.com/kontourai/station/issues/6936)). This was checked
  in one macOS Nightly build only.
- Android build numbers for Stable and Nightly come from different schemes.
  Nightly's are much higher, so they must be unified before both use one
  listing.

## Order

**Before the first Stable release** _(owner decision)_:

1. this record;
2. separate updater signing keys for Nightly and Stable, as ADR 0020 D6
   requires. While an app is on Stable, it must never accept an update signed
   for Nightly.

**Amendment to ADR 0020 D6 (2027-01-02).** No distribution of a Stable
desktop build with a working updater is known. This replaces D6's proposed
bootstrap update. Nightly keeps its current key. From its first release,
Stable carries both public keys and accepts only the Stable signature.

Private downloads of `v0.2.0-rc.1` through `v0.2.0-rc.4` cannot be ruled out.
Those candidates trust the shared key. Anyone using one needs to install
a verified fresh Stable build manually. Never promote those candidates.

**After it**, in this order _(engineering addition)_:

1. the channel command, the rule for choosing a Station, and one install
   folder;
2. the app's channel setting;
3. a desktop app that downloads its Station and provides the `station`
   command, following ADR 0020 D4;
4. moving existing Nightly users, with a last update for the separate app;
5. phones.

Each step changes its guides, tests and behavior together. Until then, the
guides keep describing separate apps.

## Still open

- Command names, output and refusals.
- Whether the step that moves Nightly users waits for the desktop app that
  provides the command.
- What macOS asks when the one app first reads credentials that the Nightly
  app saved.
- Whether paired phones keep working after the move. They should, because the
  address and Station identity do not change. This is untested.
- Current Apple and Google rules for moving testers between listings and for
  leaving a test track.
- What the npm client, which is also called `station` but cannot install or
  update a Station, says when asked to change channel.
