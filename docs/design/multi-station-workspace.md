# Unified multi-Station workspace

**Proposal for after the first Stable release.** [#6551](https://github.com/kontourai/station/issues/6551)
tracks the work. This design changes no behavior and closes none of the issues below.

Open a chat on Laptop and another on Studio Mac. Shut down Laptop. The goal
is to keep sending messages, answering questions and starting chats on Studio
Mac without switching Stations or reloading. When Laptop returns, its work
should reappear automatically.

**With one saved Station, nothing changes.** Hide the extra labels, filters,
destination choices and visibility setting. A [Station](station-topology.md)
is an instance. Two Stations can run on the same computer.

## What works today

The [Station menu](../../src-ui/src/components/header/StationSwitcherMenu.tsx)
lets a person switch between saved Stations and open **Manage Station**.
**Manage fleet** appears when the app has saved another Station or the
current device can see a paired Station.
The [chat dock](station-connection.md) already supports direct and relayed
conversations. The Device can reach Studio Mac directly, but the
[connection context](../../src-ui/src/connections/StationConnectionsContext.tsx)
creates its registry under the active Station. The
[resolver](../../src-ui/src/connections/resolve-station-connection.ts)
checks that the active connection is still current even for a direct chat.
The [registry tests](../../src-ui/src/connections/__tests__/station-connection-registry.test.tsx)
show that replacing the active connection can retire direct chats too.

## Proposed experience

| Surface | What the person sees and can do |
| --- | --- |
| Home and Inbox | Combine work from the visible Stations. In a list spanning Stations, mark each row with its Station icon and name. Send each answer, snooze or **Mark done** to the Station that owns the item. |
| Station menu | Choose a default for new work and manage that Station. Keep existing chats and drafts where they are. **Open another Station** stays separate from sending work between Stations. |
| Projects | Show the name and Station together. Keep two Projects named Atlas distinct even if they use the same repository. Load files, Rooms and history from the Project's home Station. |
| New chat | Show **Runs on** in the [composer](chat-composer.md). Use the draft's choice first, then the Project preference, then the current Station. Keep the text when the destination changes and check the Agent, model, tools, attachments and folder again. Offer **Run task** for a destination that only runs Tasks. |
| Existing work | Show **On Laptop** for a chat there. If a Task belongs to Laptop and runs elsewhere, show **On Laptop · Runs on Studio Mac**. An outage never moves work. |

**Show work from this Station** defaults to on for each Station on each
Device. Turning it off hides its rows from Home, Inbox, All work and sidebar
Projects on that Device. Open tabs, running work and other Devices stay as
they were. Turning it back on refreshes the lists. **All Stations** filters
the view and cannot be selected as a destination. Settings and Customize
always apply to one Station.

If Laptop goes offline, show **Laptop offline, last seen 14:05**. Omit the
time if unknown. Date any retained rows and make them read-only. Count only
current responses and name missing Stations beside partial counts. An empty
answer from Studio Mac alone cannot establish that everything is clear.
Use the same visible Stations for Home, All work and the Inbox badge.
Count a shared item once only when a durable reference identifies it across
views. Matching titles or times are insufficient.

## How to check the design

- [#6552](https://github.com/kontourai/station/issues/6552) — Give each direct
  connection an independent lifetime in the [registry](../../src-ui/src/connections/station-connection-registry.ts).
  Open the workspace with neither Station reachable, restore each separately,
  then repeat the shutdown example. Discard late replies from replaced connections. A
  relay still depends on its intermediary. Access works as today.
- [#6553](https://github.com/kontourai/station/issues/6553) — Switch the
  default with two chats open. Verify both drafts and their destinations.
  Keep **Check delivery** for an uncertain send. Reconnecting must never
  deliver the same message twice.
- [#6554](https://github.com/kontourai/station/issues/6554) — Compare lists
  and counts before, during and after an outage. Restore current rows and
  remove the notice automatically, without a manual retry.
- [#6555](https://github.com/kontourai/station/issues/6555) and
  [#6556](https://github.com/kontourai/station/issues/6556) — Add a Station,
  distinguish same-name Projects and hide one Station on one Device only.
  Keep diagnostics in [Developer](developer-surface.md).
- [#6557](https://github.com/kontourai/station/issues/6557) and
  [#6558](https://github.com/kontourai/station/issues/6558) — Check other
  Devices, delegated work and [notifications](notification-delivery.md)
  separately. Scheduled and delegated work must continue after the Device closes.

Repeat the single-Station journey on every surface. The existing
[browser tests](../../tests/station-connection-chat.spec.ts) cover the
connection foundation. Verify the [native shells](../guides/native-shell-verification.md)
and physical phone notification and reconnect behavior separately.
