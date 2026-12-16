# Design: Unified multi-Station workspace

> **Reading status: agreed design direction (2026-12-16).** Delivery is tracked
> under [#6551](https://github.com/kontourai/station/issues/6551) (`#6552`–`#6558`),
> coordinating with [#3480](https://github.com/kontourai/station/issues/3480),
> [#593](https://github.com/kontourai/station/issues/593),
> [#546](https://github.com/kontourai/station/issues/546),
> [#1513](https://github.com/kontourai/station/issues/1513),
> [#106](https://github.com/kontourai/station/issues/106), and
> [#5386](https://github.com/kontourai/station/issues/5386).
> Grounded against `origin/main` at `f62fef8f4e`. This record changes no
> runtime, wire contract, persisted schema, or grant by itself; GitHub owns live
> delivery state and runtime/native qualification remains separate.

## Summary

Station should feel like **one cohesive Device workspace across multiple
independent Stations** — combining direct multi-Station ergonomics for human
interactive work with Station's server-to-server model for autonomous
delegation, automations, fleet inference, and shared Project authority.

The core product promise is simple:

- **Work lives on the Station that runs it.**
- **You can open any of your Stations from any of your Devices.**
- **Stations can send work to each other even when your Device is closed.**

Normal UI never asks a person to pick a network topology or a routing mode.
Diagnostic route inspection and a diagnostic-only route pin for new drafts
belong strictly inside the [Developer surface](developer-surface.md) (`/developer`).

## Problem and current gap

Station already moved part of the way toward multi-Station direct access in
[station-connection.md](station-connection.md):

- [resolve-station-connection.ts](../../src-ui/src/connections/resolve-station-connection.ts)
  resolves `routeKind: 'host' | 'direct' | 'relay'` and prefers a verified
  direct Device profile over a server relay for foreground chats.
- [station-connection.ts](../../src-ui/src/connections/station-connection.ts)
  partitions capabilities, React Query caches, SSE streams, and outbound queues
  by Station and authority.
- [remote-station-forwarder.ts](../../src-server/services/remote-stations/remote-station-forwarder.ts)
  and [peer-chat-routes.ts](../../src-server/routes/environments/peer-chat-routes.ts)
  keep server-to-server delegation, fleet inference, and bounded chat relay working.

Four structural gaps still make multi-machine use feel fragmented or brittle:

1. **Direct is direct in transport only, not in lifetime.**
   [StationConnectionsContext.tsx](../../src-ui/src/connections/StationConnectionsContext.tsx)
   builds its `StationConnectionSource` from `activeConnection`, and
   [resolve-station-connection.ts](../../src-ui/src/connections/resolve-station-connection.ts)
   binds each direct lease's `isCurrent()` and `stationKey` to
   `source.isCurrent()` and `source.authorityNamespace`. Switching or losing the
   active host retires every direct lease to unrelated Stations.
2. **The shell assumes one active host for everything.** Opening Station with
   zero reachable hosts or keeping work alive across two independent computers
   still hinges on a single selected Station.
3. **Relay and direct authenticate as different principals.** Over relay, the
   receiver sees the source Station's shared peer principal; over direct, it
   sees the Device's own principal ([station-connection.md](station-connection.md#failure-attribution-and-ownership-on-r)).
   Routes are therefore not silently interchangeable, and
   [remote-session-reader.ts](../../src-server/services/ssh/remote-session-reader.ts)
   adds a second server-side read-only mirror on Home that risks duplicate rows
   with mismatched controls once client aggregation exists.
4. **Too many connection concepts leak into the UI.** Users currently encounter
   device pairing, peer enrollment, SSH remote computers, broker routes, paired
   Station chats, and fleet inference as separate mental models
   ([machine-relationships.md](../guides/machine-relationships.md)).

## Architectural boundaries

### Ownership split: Device workspace vs. Station authority

The unified experience aggregates **work discovery and interaction** on the
Device without turning the Device into a distributed database or an execution
authority.

| Concern | Owner |
| --- | --- |
| Navigation layout, open Dock tabs, Inbox filters, `Show work from this Station` | Device (local only) |
| Saved Station connections, independent session lifecycles, credentials | Device (subject to each Station's grants and native custody) |
| Unified Home, Inbox, and lightweight sidebar Projects list | Device, assembled from independently authorized Station reads |
| Conversation history, delivery receipts, engine execution, local files | Owning Station |
| Agents, models, plugins, Knowledge stores, Station settings, Devices with access | Relevant Station |
| Shared Project membership, Rooms, and committed history | Project home Station ([station-topology.md](station-topology.md)) |
| Delegated execution and resource offers | Runner Station |
| Scheduled automations, webhooks, agent-to-agent delegation, fleet inference | Responsible Station (server-to-server, independent of open clients) |

### Transport and identity invariants

- **Independent direct lifetimes:** Each directly paired Station owns its own
  connection session, authority observation, lease generation, SSE stream, and
  outbound queue supervisor beneath a Device-level connection owner. Switching
  the active admin Station or shutting down one Station never retires leases to
  other directly connected Stations.
- **Zero-Station shell boot:** The application shell must mount cleanly with
  zero reachable Stations, presenting connection recovery and permitted retained
  data.
- **Relay is a first-class transport, not an afterthought:** On cellular mobile
  (reaching a LAN workstation through an always-on home Station) or intentional
  single-entry-point setups, relay may be the only reachable path. Relay
  connections remain supported, bound to their intermediary's lifetime, with
  explicit capability limits at affected controls.
- **No silent principal or route substitution:** Changing network path can
  change who the receiver believes the caller is. Never silently fail over a
  mutation across routes, never silently convert a relay conversation into a
  direct one, and never bypass Project context or authorization to attach
  directly to a delegated Runner.
- **Server-to-server stays authoritative for headless work:** Automations,
  agent delegation, fleet inference, and shared Project authority never route
  through a client UI.

## User mental model and copy

Teach three concepts in product copy:

| Concept | User-facing meaning |
| --- | --- |
| **Station** | A place you can open and work, with its own agents, files, and settings. |
| **Project** | A body of work you return to. |
| **Runs on** | The Station actually executing a chat or task. |

Demote plumbing into the specific action or details view that needs it:

| Internal or legacy concept | Product wording and location |
| --- | --- |
| Foreign foreground chat header | **On `<Station>`** (replaces **Via `<Station>`**, which implied a transport hop) |
| Start composer & execution target | **Runs on `<Station>`** |
| Delegated work where ownership differs from execution | **On `<Home>` · Runs on `<Runner>`** (never use **On** for the Runner alone) |
| Relay transport | **Connected through `<Station>`** (Connection Details and inline capability notices only) |
| Device pairing | **Open another Station** (“Use `<Station>` from this device”) |
| Peer enrollment | **Send work to another computer** (“Let `<Source>` send work to `<Target>`”) |
| SSH remote computer | Transport detail under advanced peer setup |
| Broker route | Connection Details line only |
| Fleet inference | Model provider under **Customize**, never a computer relationship |
| Project sharing | **People** |

### Station attribution rule

- In a **single-Station** setup, show no Station badges on chats, Inbox rows, or
  Projects.
- Once **more than one Station** appears in a surface (or whenever Project names
  collide), label **every** row — including the home Station — so home is never
  ambiguous.

### Visuals and simplicity over verbosity

Multi-Station chrome fails when every row turns into a paragraph explaining
routing, scope, or failure semantics. Prefer **scannable visual cues** over
explanatory prose:

- **Distinct per-Station visual marks:** Give each Station a quiet icon
  (laptop, desktop, server, cloud) and consistent color/shape status dot so
  people recognize where work lives at a glance without reading sentences.
- **No persistent explanatory paragraphs or warning walls:** Never add static
  helper banners explaining admin scope, offline caching, or relay rules in
  normal views. Put extended context behind tooltips, hover/focus details, or a
  closed **Details** disclosure.
- **One-line status and recovery:** Compact chips and single-line actions win:
  `Office PC · Offline · Retry`, `Limited · via Laptop`, `Check delivery`.
  Keep copy to the fewest concrete words that preserve honesty (e.g.,
  *“2 Stations clear · Office PC offline”* instead of multi-sentence notices).
- **Shape + color, never color alone:** Match Station's accessibility rules —
  pair every status dot with a concise state word or distinct icon shape.

## Concrete UX specification

### Navigation and surfaces

Align with the first-release consolidation in
[first-release-station.md](first-release-station.md) and
[first-release-automations-inbox.md](first-release-automations-inbox.md). Do not
add a separate fleet Activity dashboard.

- **Spanning work surfaces (Device-assembled across active Stations):**
  - **Home:** Start Composer, **Waiting on you**, and recent work.
  - **Chats / Dock:** Simultaneous tabs across multiple independent Stations in
    one shared `ConversationBody`.
  - **Inbox:** Unified **Needs you**, **Updates**, and **Snoozed** across active
    Stations, with a **Station filter** (`All Stations` is a viewing filter
    only, never a synthetic Station).
  - **Lightweight Projects list (sidebar):** Unified discovery across Stations
    with **Show work from this Station** enabled; heavy Project contents stay on
    their owning authority.
- **Station-scoped surfaces (anchored to the header Station chip):**
  - **Settings, Customize, Devices with access, People, Plugins, local
    Knowledge, and Automations configuration.**
  - Selecting another Station in the header chip changes the active admin
    context and default destination for unscoped new work without closing open
    Dock tabs or switching existing conversations.

### Projects directory and foreign Project navigation

- Never merge Projects across Stations by display name, local path, or Git
  remote URL. Multi-location portable Projects wait for verified
  `ProjectIdentity` in Step 3 ([#106](https://github.com/kontourai/station/issues/106)).
- Opening a foreign Project renders that Station's Project view under an
  **On `<Station>`** header **without** changing the header Station chip or the
  Station that admin surfaces are scoped to.
- Starting a chat inside a foreign Project defaults **Runs on** to that
  Project's Station; starting an unscoped chat elsewhere retains the previous
  default.
- Unreachable active Stations retain their last-known Project entries in the
  sidebar, clearly marked stale/unavailable with a reconnect action rather than
  vanishing.

### Onboarding, "Add a Station", and workspace visibility

- **Default to Device access only:** Opening another Station requests Device
  access (`Use <Station> from this device`) by default and does **not**
  pre-check server-to-server peer enrollment, keeping the two grants and actors
  independent.
- **Optional follow-up for peer delegation:** Immediately after connecting — and
  only when the caller can administer both Stations — offer a dismissible
  one-step follow-up reusing the verified destination: *“Want `<Source>` to send
  work to `<Target>`? Set up task access.”*
- **Device-local visibility toggle:** Each saved Station on this Device has a
  **Show work from this Station** toggle (Device-local, never synced; defaults
  **on** for newly added personal Stations). Turning it off removes that Station
  from aggregated Home, Inbox, and sidebar Projects discovery without revoking
  credentials or closing already-open Dock tabs.
- **Solving N×M pairing friction (Step 2):** Introduce a threat-modeled
  **Add to my other devices** ceremony
  ([#6557](https://github.com/kontourai/station/issues/6557)) that requires
  acceptance on the destination device and mints a fresh, independently
  revocable per-device grant. Never copy an existing Device credential.

### Starting and running work

- Retain the shared `StartComposer` and **Runs on** picker
  ([chat-composer.md](chat-composer.md)), listing eligible active Stations with
  plain explanations (*Project files available*, *Tasks only*, *Can't connect*,
  *Project isn't set up here*).
- **Destination defaults in order:**
  1. Existing chat or continuation retains its bound Station.
  2. A Project uses its explicit preferred eligible destination.
  3. An explicit draft selection overrides the Project default for that draft
     without mutating saved Project settings.
  4. Unscoped work uses the current Station context.
- Changing destination re-evaluates Agent, model, Project binding, attachments,
  and tools against the target catalog and explains incompatibilities while
  preserving the draft. Never silently reroute to another online Station if the
  selected destination is unreachable.
- Work that can only execute as a delegated Task stays **Run task** rather than
  impersonating an interactive chat.

### Deduplicating direct vs. server-mirrored views

Home already has a server-side read-only remote-session reader
([remote-session-reader.ts](../../src-server/services/ssh/remote-session-reader.ts)).
To prevent duplicate rows, principal confusion, and visual flapping:

- **One pinned route per Station per Device (Step 1):** Until cross-route
  verified person binding lands ([#546](https://github.com/kontourai/station/issues/546),
  Step 2), pin one active route per Station per Device so the same Station never
  appears twice under two principals. Relay-connected Stations participate in
  Step 1b aggregation under that pinned route.
- **Station-level mirror suppression for equivalent verified scope:** Once this
  Device holds a verified direct connection to `environmentId` with equivalent
  authorization scope, suppress the host's read-only mirror for that verified
  `environmentId` rather than unioning rows from two principals.
- **Preserve distinct authorization scopes:** Where a host/Project view
  represents a distinct authority (such as delegated shared-Project work), keep
  it separately attributed and never combine controls across principals.
  Consolidate parent and runner rows only via a durable shared work reference,
  never by title or timestamp.
- **No row flapping on disconnect:** When a direct connection drops, keep its
  rows in place degraded to *Last seen* (with an explicit read-only
  *Connected through `<Station>`* fallback only where authorized) instead of
  vanishing and reappearing as mirror rows.

### Mobile and background notifications

- Design **foreground multi-Station aggregation** first: unified **Needs you**,
  quick continuation of recent chats, permanent New chat action, bottom-sheet
  **Runs on** picker, and Station attribution on consequential approvals.
- **Background attention stays server-originated:** Sleeping phones hold zero
  SSE streams. Each active Station continues to publish its own push alerts
  ([notification-delivery.md](notification-delivery.md)), and opening the app
  merges them into the unified Inbox. Physical iOS/Android push and reconnect
  qualification belongs to Step 2
  ([#6558](https://github.com/kontourai/station/issues/6558)).

### Degraded states and truthful coverage

Surface three states only: **Reachable**, **Limited** (inline reason at the
affected control), and **Can't reach**.

- **Honest Inbox coverage:** Never show “Nothing needs you” globally while a
  Station failed to respond. Show exact coverage: *“You're caught up on 2
  Stations. Studio Mac couldn't be checked · Retry.”* The bell badge counts only
  verified `Needs you` items, with a separate incomplete-coverage indicator.
- **Distinguish visibility from execution:** *“I can't see this work”* is never
  presented as *“this work has stopped.”* Uncertain delivery retains the
  existing **Last message may not have arrived · Check** contract without blind
  retry.
- **Isolated failure domains:** One Station disconnecting degrades only its own
  tabs and rows; other Stations continue normally.

### Developer mode: connection and route inspector

Normal UI stays free of topology settings and manual route pickers. Inside the
lazy-loaded [Developer surface](developer-surface.md) (`/developer/system` or a
dedicated Developer › Connections section):

- **Read-only live diagnostics:** List every active Device-level Station session
  with `environmentId`, `stationName`, `routeKind` (`host` | `direct` |
  `relay`), intermediary Station (if relayed), `authorityNamespace`, resolved
  principal kind, active lease count, SSE status, last health check, and
  effective `ConversationCapabilities` ceiling. Never render raw bearer tokens
  or secret configuration.
- **Diagnostic-only route pin (new drafts / reads):** Allow developers and
  contributors to pin `Auto`, `Direct only`, or `Relay via <Station>` for new
  diagnostic requests/drafts.
- **Hard safety invariant:** A Developer route pin must never silently rebind or
  fail over an existing conversation, cross principals, or weaken server
  authorization.

## Explicit non-goals

- **No user-facing topology mode or manual route picker** outside `/developer`.
- **No automatic client-side load balancing** for arbitrary interactive chats
  (machines differ in checkouts, dirty working trees, tools, credentials, and
  cost; automatic placement waits for explicit, interchangeable Project Runners
  in Step 3).
- **No global replication** of Settings, Plugins, Knowledge, or Credentials
  across Stations.
- **No moving a live conversation between Stations** (continue-as-fork remains
  the contract).
- **No mandatory always-on primary Station** to open independent personal
  Stations.
- **No client-mediated headless execution or shared Project authority.**

## Phased delivery and acceptance

| Phase | Tracking issue(s) | Scope and primary acceptance bar |
| --- | --- | --- |
| **Step 1a — Lifetime decoupling** | [#6552](https://github.com/kontourai/station/issues/6552) | Device-owned independent Station sessions behind the `multi-station-workspace` Feature Preview (zero new surfaces); shell opens with 0 reachable Stations; truthful partial states. **Litmus test:** start chats on Laptop and Studio Mac, shut down Laptop, continue chatting/approving/starting new chats on Studio Mac with no profile switch or reload. |
| **Step 1b — Unified personal workspace** | [#6553](https://github.com/kontourai/station/issues/6553), [#6554](https://github.com/kontourai/station/issues/6554), [#6555](https://github.com/kontourai/station/issues/6555), [#6556](https://github.com/kontourai/station/issues/6556) | Spanning Dock & Start Composer (**On `<Station>`** / **Runs on**); deduplicated Home & Inbox (including relay participation pinned to 1 route per Station); lightweight Projects directory + **Show work from this Station** toggle; streamlined **Add a Station** defaults; `/developer` connection & route inspector. |
| **Step 2 — Identity & mobile completeness** | [#6557](https://github.com/kontourai/station/issues/6557), [#6558](https://github.com/kontourai/station/issues/6558) (coordinates with [#546](https://github.com/kontourai/station/issues/546), [#1513](https://github.com/kontourai/station/issues/1513)) | Threat-modeled per-device introduction ceremony; cross-route verified person binding; delegated-work consolidation via durable shared references & verified direct Runner attachment; physical mobile multi-Station push qualification. |
| **Step 3 — Shared Projects & compute** | [#106](https://github.com/kontourai/station/issues/106), [#593](https://github.com/kontourai/station/issues/593), [#580](https://github.com/kontourai/station/issues/580) | Verified portable `ProjectIdentity` across realizations, explicit Runner execution offers, and optional automatic placement among interchangeable Project Runners. |

Browser two-Station journeys qualify web behavior only; native desktop/mobile
shells, OS keyring custody, and physical-device push/reconnect remain explicitly
`NOT_VERIFIED` until qualified under
[native-shell-verification.md](../guides/native-shell-verification.md).
